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

export const eventHasVaultV2Ciphertext = (ev: {
  readonly text?: unknown
  readonly toolArgs?: unknown
  readonly diff?: unknown
}): boolean =>
  isVaultV2CiphertextString(ev.text) ||
  isVaultV2CiphertextString(ev.toolArgs) ||
  isVaultV2CiphertextString(ev.diff)

export const snapshotPayloadHasVaultV2Ciphertext = (payload: {
  readonly conversation?: { readonly title?: unknown } | null | undefined
  readonly events?: ReadonlyArray<{
    readonly text?: unknown
    readonly toolArgs?: unknown
    readonly diff?: unknown
  }> | undefined
}): boolean =>
  isVaultV2CiphertextString(payload.conversation?.title) ||
  (Array.isArray(payload.events) && payload.events.some(eventHasVaultV2Ciphertext))

export async function fetchDecryptedConversationTitlesMap(
  limit: number
): Promise<ReadonlyMap<string, string>> {
  if (typeof fetch !== "function") return new Map()
  try {
    const res = await fetch(`/api/v1/conversations?limit=${Math.max(1, Math.min(limit, 500))}`, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json" }
    })
    if (!res.ok) return new Map()
    const body = (await res.json()) as {
      readonly conversations?: ReadonlyArray<{ readonly id?: unknown; readonly title?: unknown }>
    }
    const map = new Map<string, string>()
    for (const c of body.conversations ?? []) {
      if (typeof c.id === "string" && typeof c.title === "string") {
        map.set(c.id, c.title)
      }
    }
    return map
  } catch {
    return new Map()
  }
}

export interface DecryptedConversationDetailWire {
  readonly conversation?: {
    readonly id?: string
    readonly title?: string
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
  T extends { readonly externalId?: string | undefined; readonly title?: string | undefined }
>(list: ReadonlyArray<T>, limit: number): Promise<ReadonlyArray<T>> {
  if (!list.some((c) => isVaultV2CiphertextString(c.title))) return list
  const titles = await fetchDecryptedConversationTitlesMap(limit)
  if (titles.size === 0) return list
  return list.map((c) => {
    const dec = c.externalId ? titles.get(c.externalId) : undefined
    return dec !== undefined ? { ...c, title: dec } : c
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
