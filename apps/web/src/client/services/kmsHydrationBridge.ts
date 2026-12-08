/**
 * Client-side KMS Hydration Bridge (`pro_cloud_cmek`).
 *
 * When `SessionEventStore` envelope-encrypts Pro Cloud conversations/events at rest in
 * Convex as `oa_v2:` ciphertexts (`OA_KMS_KEY_RESOURCE` / Team CMEK), direct browser
 * Convex reads (`conversations:list`, `events:listEvents`, `snapshots:getSessionSnapshot`)
 * observe opaque `oa_v2:` strings because Cloud KMS credentials stay strictly server-side.
 *
 * These helpers detect `oa_v2:` envelopes and hydrate decrypted payloads over TLS 1.3
 * (`X25519MLKEM768`) from the authenticated control-plane endpoints (`/api/v1/conversations*`,
 * `/api/sessions/:id/snapshot`).
 */

const OA_V2_PREFIX = "oa_v2:"

export const isVaultV2CiphertextString = (value: unknown): value is string =>
  typeof value === "string" && value.startsWith(OA_V2_PREFIX)

export const conversationDocHasVaultV2Ciphertext = (doc: {
  readonly title?: unknown
  readonly triageSummary?: unknown
  readonly blockedQuestion?: unknown
}): boolean =>
  isVaultV2CiphertextString(doc.title) ||
  isVaultV2CiphertextString(doc.triageSummary) ||
  isVaultV2CiphertextString(doc.blockedQuestion)

export const conversationsListHasVaultV2Ciphertext = (
  docs: ReadonlyArray<{
    readonly title?: unknown
    readonly triageSummary?: unknown
    readonly blockedQuestion?: unknown
  }>
): boolean => Array.isArray(docs) && docs.some(conversationDocHasVaultV2Ciphertext)

export const projectWorkspaceDocHasVaultV2Ciphertext = (
  doc:
    | {
        readonly threads?:
          | ReadonlyArray<{
              readonly title?: unknown
              readonly triageSummary?: unknown
              readonly blockedQuestion?: unknown
            }>
          | undefined
      }
    | null
    | undefined
): boolean =>
  doc != null &&
  Array.isArray(doc.threads) &&
  doc.threads.some(conversationDocHasVaultV2Ciphertext)

export const eventHasVaultV2Ciphertext = (ev: {
  readonly text?: unknown
  readonly toolArgs?: unknown
  readonly diff?: unknown
}): boolean =>
  isVaultV2CiphertextString(ev.text) ||
  isVaultV2CiphertextString(ev.toolArgs) ||
  isVaultV2CiphertextString(ev.diff)

export const snapshotPayloadHasVaultV2Ciphertext = (payload: {
  readonly conversation?:
    | {
        readonly title?: unknown
        readonly triageSummary?: unknown
        readonly blockedQuestion?: unknown
      }
    | null
    | undefined
  readonly events?: ReadonlyArray<{
    readonly text?: unknown
    readonly toolArgs?: unknown
    readonly diff?: unknown
  }> | undefined
}): boolean =>
  (payload.conversation != null && conversationDocHasVaultV2Ciphertext(payload.conversation)) ||
  (Array.isArray(payload.events) && payload.events.some(eventHasVaultV2Ciphertext))

export interface DecryptedConversationMetaStrings {
  readonly title: string
  readonly triageSummary?: string | undefined
  readonly blockedQuestion?: string | undefined
}

export async function fetchDecryptedConversationMetaMap(
  limit: number,
  teamId?: string | undefined
): Promise<ReadonlyMap<string, DecryptedConversationMetaStrings>> {
  if (typeof fetch !== "function") return new Map()
  try {
    const teamParam =
      teamId && teamId.trim().length > 0
        ? `&teamId=${encodeURIComponent(teamId.trim())}`
        : ""
    const res = await fetch(
      `/api/v1/conversations?limit=${Math.max(1, Math.min(limit, 500))}${teamParam}`,
      {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: { accept: "application/json" }
      }
    )
    if (!res.ok) return new Map()
    const body = (await res.json()) as {
      readonly conversations?: ReadonlyArray<{
        readonly id?: unknown
        readonly title?: unknown
        readonly triageSummary?: unknown
        readonly blockedQuestion?: unknown
      }>
    }
    const map = new Map<string, DecryptedConversationMetaStrings>()
    for (const c of body.conversations ?? []) {
      if (typeof c.id === "string" && typeof c.title === "string") {
        map.set(c.id, {
          title: c.title,
          ...(typeof c.triageSummary === "string" ? { triageSummary: c.triageSummary } : {}),
          ...(typeof c.blockedQuestion === "string" ? { blockedQuestion: c.blockedQuestion } : {})
        })
      }
    }
    return map
  } catch {
    return new Map()
  }
}

export async function fetchDecryptedConversationTitlesMap(
  limit: number
): Promise<ReadonlyMap<string, string>> {
  const meta = await fetchDecryptedConversationMetaMap(limit)
  const out = new Map<string, string>()
  for (const [id, m] of meta.entries()) {
    out.set(id, m.title)
  }
  return out
}

export interface DecryptedConversationDetailWire {
  readonly conversation?: {
    readonly id?: string
    readonly title?: string
    readonly triageSummary?: string
    readonly blockedQuestion?: string
  } | null
  readonly events?: ReadonlyArray<Record<string, unknown>>
}

export async function fetchDecryptedConversationDetail(
  conversationId: string
): Promise<DecryptedConversationDetailWire | null> {
  if (typeof fetch !== "function") return null
  const id = conversationId.trim()
  if (id.length === 0) return null
  try {
    const res = await fetch(`/api/v1/conversations/${encodeURIComponent(id)}`, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json" }
    })
    if (!res.ok) return null
    return (await res.json()) as DecryptedConversationDetailWire
  } catch {
    return null
  }
}

export async function hydrateConvexConversationsIfEncrypted<
  T extends {
    readonly externalId?: string | undefined
    readonly teamId?: string | undefined
    readonly title?: string | undefined
    readonly triageSummary?: string | undefined
    readonly blockedQuestion?: string | undefined
  }
>(list: ReadonlyArray<T>, limit: number): Promise<ReadonlyArray<T>> {
  if (!conversationsListHasVaultV2Ciphertext(list)) return list
  const distinctTeams = new Set<string>()
  let hasPersonal = false
  for (const item of list) {
    if (!conversationDocHasVaultV2Ciphertext(item)) continue
    const tid = (item.teamId ?? "").trim()
    if (tid.length > 0) distinctTeams.add(tid)
    else hasPersonal = true
  }
  const fetches: Array<Promise<ReadonlyMap<string, DecryptedConversationMetaStrings>>> = []
  if (hasPersonal || distinctTeams.size === 0) {
    fetches.push(fetchDecryptedConversationMetaMap(limit))
  }
  for (const tid of distinctTeams) {
    fetches.push(fetchDecryptedConversationMetaMap(limit, tid))
  }
  const maps = await Promise.all(fetches)
  const metaMap = new Map<string, DecryptedConversationMetaStrings>()
  for (const m of maps) {
    for (const [k, v] of m.entries()) metaMap.set(k, v)
  }
  if (metaMap.size === 0) return list
  return list.map((c) => {
    const dec = c.externalId ? metaMap.get(c.externalId) : undefined
    if (!dec) return c
    return {
      ...c,
      title: dec.title,
      ...(dec.triageSummary !== undefined ? { triageSummary: dec.triageSummary } : {}),
      ...(dec.blockedQuestion !== undefined ? { blockedQuestion: dec.blockedQuestion } : {})
    }
  })
}

export async function hydrateConvexEventsIfEncrypted<
  T extends {
    readonly sequence?: number | undefined
    readonly text?: string | undefined
    readonly toolArgs?: string | undefined
    readonly diff?: string | undefined
  }
>(conversationId: string, events: ReadonlyArray<T>): Promise<ReadonlyArray<T>> {
  if (!events.some(eventHasVaultV2Ciphertext)) return events
  const detail = await fetchDecryptedConversationDetail(conversationId)
  if (!detail?.events) return events
  const bySeq = new Map<number, Record<string, unknown>>()
  for (const de of detail.events) {
    if (typeof de["sequence"] === "number") bySeq.set(de["sequence"], de)
  }
  return events.map((ev) => {
    const hit = typeof ev.sequence === "number" ? bySeq.get(ev.sequence) : undefined
    if (!hit) return ev
    return {
      ...ev,
      ...(typeof hit["text"] === "string" ? { text: hit["text"] } : {}),
      ...(typeof hit["toolArgs"] === "string" ? { toolArgs: hit["toolArgs"] } : {}),
      ...(typeof hit["diff"] === "string" ? { diff: hit["diff"] } : {})
    }
  })
}

export async function hydrateConvexSnapshotIfEncrypted<
  TConv extends { readonly title?: string | undefined } | null | undefined,
  TEv extends {
    readonly sequence?: number | undefined
    readonly text?: string | undefined
    readonly toolArgs?: string | undefined
    readonly diff?: string | undefined
  }
>(
  conversationId: string,
  conversation: TConv,
  events: ReadonlyArray<TEv>
): Promise<{ readonly conversation: TConv; readonly events: ReadonlyArray<TEv> }> {
  if (!snapshotPayloadHasVaultV2Ciphertext({ conversation, events })) {
    return { conversation, events }
  }
  const detail = await fetchDecryptedConversationDetail(conversationId)
  if (!detail) return { conversation, events }
  const bySeq = new Map<number, Record<string, unknown>>()
  for (const de of detail.events ?? []) {
    if (typeof de["sequence"] === "number") bySeq.set(de["sequence"], de)
  }
  const mergedEvents = events.map((ev) => {
    const hit = typeof ev.sequence === "number" ? bySeq.get(ev.sequence) : undefined
    if (!hit) return ev
    return {
      ...ev,
      ...(typeof hit["text"] === "string" ? { text: hit["text"] } : {}),
      ...(typeof hit["toolArgs"] === "string" ? { toolArgs: hit["toolArgs"] } : {}),
      ...(typeof hit["diff"] === "string" ? { diff: hit["diff"] } : {})
    }
  })
  const mergedConv =
    conversation && typeof detail.conversation?.title === "string"
      ? ({ ...conversation, title: detail.conversation.title } as TConv)
      : conversation
  return { conversation: mergedConv, events: mergedEvents }
}
