/**
 * Client-side KMS Hydration Bridge (`pro_cloud_cmek`).
 *
 * When `SessionEventStore` envelope-encrypts Pro Cloud conversations/events at rest in
 * Convex as `oa_v2:` ciphertexts (`OA_KMS_KEY_RESOURCE` / Team CMEK), direct client
 * Convex reads (`conversations:list`, `events:listEvents`, `snapshots:getSessionSnapshot`,
 * `projectWorkspace:getWorkspace`) observe opaque `oa_v2:` strings because Cloud KMS
 * credentials stay strictly server-side.
 *
 * These helpers detect `oa_v2:` envelopes and hydrate decrypted payloads over TLS 1.3
 * (`X25519MLKEM768`) from the authenticated control-plane endpoints (`/api/v1/conversations*`,
 * `/api/sessions/:id/snapshot`). On Desktop (Electron), iOS, and Android, callers supply
 * a `KmsCloudJsonGetter` backed by the native `cloudApi` RPC bridge (which attaches the
 * WorkOS Bearer token and targets `https://openagents.com`), falling back to same-origin
 * `fetch` on web.
 *
 * Defense in depth: if decryption temporarily cannot reach the control plane (e.g. offline),
 * any leftover `oa_v2:` ciphertexts are sanitized so raw ciphertext envelopes never render
 * in visible UI titles or chat bubbles.
 */

const OA_V2_PREFIX = "oa_v2:"
export const ENCRYPTED_CONVERSATION_FALLBACK_TITLE = "Encrypted conversation"

export type KmsCloudJsonGetter = (path: string) => Promise<Record<string, unknown> | null>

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

export const streamDeltaHasVaultV2Ciphertext = (delta: {
  readonly text?: unknown
}): boolean => isVaultV2CiphertextString(delta.text)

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
  readonly streamDeltas?: ReadonlyArray<{
    readonly text?: unknown
  }> | undefined
}): boolean =>
  (payload.conversation != null && conversationDocHasVaultV2Ciphertext(payload.conversation)) ||
  (Array.isArray(payload.events) && payload.events.some(eventHasVaultV2Ciphertext)) ||
  (Array.isArray(payload.streamDeltas) && payload.streamDeltas.some(streamDeltaHasVaultV2Ciphertext))

export interface DecryptedConversationMetaStrings {
  readonly title: string
  readonly triageSummary?: string | undefined
  readonly blockedQuestion?: string | undefined
}

const MAX_CACHED_META_ENTRIES = 500
const decryptedMetaCache = new Map<string, DecryptedConversationMetaStrings>()

const rememberDecryptedMeta = (id: string, meta: DecryptedConversationMetaStrings): void => {
  if (!id || isVaultV2CiphertextString(meta.title)) return
  if (decryptedMetaCache.size >= MAX_CACHED_META_ENTRIES && !decryptedMetaCache.has(id)) {
    const oldest = decryptedMetaCache.keys().next().value
    if (oldest !== undefined) decryptedMetaCache.delete(oldest)
  }
  decryptedMetaCache.set(id, meta)
}

export const clearKmsHydrationCache = (): void => {
  decryptedMetaCache.clear()
}

const fetchJsonSameOrigin = async (path: string): Promise<Record<string, unknown> | null> => {
  if (typeof fetch !== "function") return null
  try {
    const res = await fetch(path, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json" }
    })
    if (!res.ok) return null
    const body = (await res.json()) as unknown
    if (typeof body !== "object" || body === null || Array.isArray(body)) return null
    return body as Record<string, unknown>
  } catch {
    return null
  }
}

const fetchKmsControlPlaneJson = async (
  path: string,
  getJson?: KmsCloudJsonGetter | undefined
): Promise<Record<string, unknown> | null> => {
  if (getJson) {
    try {
      const viaGetter = await getJson(path)
      if (viaGetter !== null) return viaGetter
    } catch {
      // Fall through to null; caller sanitizes any remaining oa_v2: ciphertext.
    }
    return null
  }
  return fetchJsonSameOrigin(path)
}

const sanitizeConversationDoc = <
  T extends {
    readonly title?: string | undefined
    readonly triageSummary?: string | undefined
    readonly blockedQuestion?: string | undefined
  }
>(
  doc: T,
  cached?: DecryptedConversationMetaStrings | undefined
): T => {
  if (!conversationDocHasVaultV2Ciphertext(doc)) return doc
  const nextTitle = isVaultV2CiphertextString(doc.title)
    ? (cached?.title ?? ENCRYPTED_CONVERSATION_FALLBACK_TITLE)
    : doc.title
  const nextTriage = isVaultV2CiphertextString(doc.triageSummary)
    ? cached?.triageSummary
    : doc.triageSummary
  const nextBlocked = isVaultV2CiphertextString(doc.blockedQuestion)
    ? cached?.blockedQuestion
    : doc.blockedQuestion
  return {
    ...doc,
    ...(nextTitle !== undefined ? { title: nextTitle } : {}),
    ...(doc.triageSummary !== undefined ? { triageSummary: nextTriage } : {}),
    ...(doc.blockedQuestion !== undefined ? { blockedQuestion: nextBlocked } : {})
  }
}

const sanitizeEventDoc = <
  T extends {
    readonly text?: string | undefined
    readonly toolArgs?: string | undefined
    readonly diff?: string | undefined
  }
>(
  ev: T
): T => {
  if (!eventHasVaultV2Ciphertext(ev)) return ev
  return {
    ...ev,
    ...(isVaultV2CiphertextString(ev.text) ? { text: "" } : {}),
    ...(isVaultV2CiphertextString(ev.toolArgs) ? { toolArgs: "" } : {}),
    ...(isVaultV2CiphertextString(ev.diff) ? { diff: "" } : {})
  }
}

const extractDecryptedEventSeq = (ev: Record<string, unknown>): number | null => {
  if (typeof ev["sequence"] === "number" && Number.isFinite(ev["sequence"])) {
    return ev["sequence"]
  }
  if (typeof ev["eventId"] === "number" && Number.isFinite(ev["eventId"])) {
    return ev["eventId"]
  }
  return null
}

export async function fetchDecryptedConversationMetaMap(
  limit: number,
  teamId?: string | undefined,
  getJson?: KmsCloudJsonGetter | undefined
): Promise<ReadonlyMap<string, DecryptedConversationMetaStrings>> {
  const teamParam =
    teamId && teamId.trim().length > 0
      ? `&teamId=${encodeURIComponent(teamId.trim())}`
      : ""
  const path = `/api/v1/conversations?limit=${Math.max(1, Math.min(limit, 500))}${teamParam}`
  const body = (await fetchKmsControlPlaneJson(path, getJson)) as {
    readonly conversations?: ReadonlyArray<{
      readonly id?: unknown
      readonly title?: unknown
      readonly triageSummary?: unknown
      readonly blockedQuestion?: unknown
    }>
  } | null
  if (!body) return new Map()
  const map = new Map<string, DecryptedConversationMetaStrings>()
  for (const c of body.conversations ?? []) {
    if (typeof c.id === "string" && typeof c.title === "string") {
      const entry: DecryptedConversationMetaStrings = {
        title: c.title,
        ...(typeof c.triageSummary === "string" ? { triageSummary: c.triageSummary } : {}),
        ...(typeof c.blockedQuestion === "string" ? { blockedQuestion: c.blockedQuestion } : {})
      }
      map.set(c.id, entry)
      rememberDecryptedMeta(c.id, entry)
    }
  }
  return map
}

export async function fetchDecryptedConversationTitlesMap(
  limit: number,
  getJson?: KmsCloudJsonGetter | undefined
): Promise<ReadonlyMap<string, string>> {
  const meta = await fetchDecryptedConversationMetaMap(limit, undefined, getJson)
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
  conversationId: string,
  getJson?: KmsCloudJsonGetter | undefined
): Promise<DecryptedConversationDetailWire | null> {
  const id = conversationId.trim()
  if (id.length === 0) return null
  const body = await fetchKmsControlPlaneJson(`/api/v1/conversations/${encodeURIComponent(id)}`, getJson)
  if (!body) return null
  const detail = body as DecryptedConversationDetailWire
  if (detail.conversation && typeof detail.conversation.title === "string") {
    rememberDecryptedMeta(id, {
      title: detail.conversation.title,
      ...(typeof detail.conversation.triageSummary === "string"
        ? { triageSummary: detail.conversation.triageSummary }
        : {}),
      ...(typeof detail.conversation.blockedQuestion === "string"
        ? { blockedQuestion: detail.conversation.blockedQuestion }
        : {})
    })
  }
  return detail
}

export async function hydrateConvexConversationsIfEncrypted<
  T extends {
    readonly externalId?: string | undefined
    readonly id?: string | undefined
    readonly teamId?: string | undefined
    readonly title?: string | undefined
    readonly triageSummary?: string | undefined
    readonly blockedQuestion?: string | undefined
  }
>(
  list: ReadonlyArray<T>,
  limit: number,
  getJson?: KmsCloudJsonGetter | undefined
): Promise<ReadonlyArray<T>> {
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
    fetches.push(fetchDecryptedConversationMetaMap(limit, undefined, getJson))
  }
  for (const tid of distinctTeams) {
    fetches.push(fetchDecryptedConversationMetaMap(limit, tid, getJson))
  }
  const maps = await Promise.all(fetches)
  const metaMap = new Map<string, DecryptedConversationMetaStrings>()
  for (const m of maps) {
    for (const [k, v] of m.entries()) metaMap.set(k, v)
  }
  return list.map((c) => {
    const convId = c.externalId ?? c.id
    const dec = convId ? metaMap.get(convId) : undefined
    if (dec) {
      return sanitizeConversationDoc(
        {
          ...c,
          title: dec.title,
          ...(dec.triageSummary !== undefined ? { triageSummary: dec.triageSummary } : {}),
          ...(dec.blockedQuestion !== undefined ? { blockedQuestion: dec.blockedQuestion } : {})
        },
        dec
      )
    }
    const cached = convId ? decryptedMetaCache.get(convId) : undefined
    return sanitizeConversationDoc(c, cached)
  })
}

export async function hydrateConvexProjectWorkspaceIfEncrypted<
  T extends {
    readonly threads?:
      | ReadonlyArray<{
          readonly externalId?: string | undefined
          readonly id?: string | undefined
          readonly teamId?: string | undefined
          readonly title?: string | undefined
          readonly triageSummary?: string | undefined
          readonly blockedQuestion?: string | undefined
        }>
      | undefined
  }
>(
  workspace: T | null | undefined,
  limit = 100,
  getJson?: KmsCloudJsonGetter | undefined
): Promise<T | null | undefined> {
  if (!workspace || !projectWorkspaceDocHasVaultV2Ciphertext(workspace) || !Array.isArray(workspace.threads)) {
    return workspace
  }
  const hydratedThreads = await hydrateConvexConversationsIfEncrypted(
    workspace.threads,
    limit,
    getJson
  )
  return {
    ...workspace,
    threads: hydratedThreads
  }
}

export async function hydrateConvexEventsIfEncrypted<
  T extends {
    readonly sequence?: number | undefined
    readonly text?: string | undefined
    readonly toolArgs?: string | undefined
    readonly diff?: string | undefined
  }
>(
  conversationId: string,
  events: ReadonlyArray<T>,
  getJson?: KmsCloudJsonGetter | undefined
): Promise<ReadonlyArray<T>> {
  if (!events.some(eventHasVaultV2Ciphertext)) return events
  const detail = await fetchDecryptedConversationDetail(conversationId, getJson)
  if (!detail?.events) return events.map(sanitizeEventDoc)
  const bySeq = new Map<number, Record<string, unknown>>()
  for (const de of detail.events) {
    const seq = extractDecryptedEventSeq(de)
    if (seq !== null) bySeq.set(seq, de)
  }
  return events.map((ev) => {
    const hit = typeof ev.sequence === "number" ? bySeq.get(ev.sequence) : undefined
    if (!hit) return sanitizeEventDoc(ev)
    return sanitizeEventDoc({
      ...ev,
      ...(typeof hit["text"] === "string" ? { text: hit["text"] } : {}),
      ...(typeof hit["toolArgs"] === "string" ? { toolArgs: hit["toolArgs"] } : {}),
      ...(typeof hit["diff"] === "string" ? { diff: hit["diff"] } : {})
    })
  })
}

export async function hydrateConvexSnapshotIfEncrypted<
  TConv extends {
    readonly title?: string | undefined
    readonly triageSummary?: string | undefined
    readonly blockedQuestion?: string | undefined
  } | null | undefined,
  TEv extends {
    readonly sequence?: number | undefined
    readonly text?: string | undefined
    readonly toolArgs?: string | undefined
    readonly diff?: string | undefined
  }
>(
  conversationId: string,
  conversation: TConv,
  events: ReadonlyArray<TEv>,
  getJson?: KmsCloudJsonGetter | undefined
): Promise<{
  readonly conversation: TConv
  readonly events: ReadonlyArray<TEv>
  readonly hydrationFailed: boolean
}> {
  if (!snapshotPayloadHasVaultV2Ciphertext({ conversation, events })) {
    return { conversation, events, hydrationFailed: false }
  }
  const detail = await fetchDecryptedConversationDetail(conversationId, getJson)
  if (!detail) {
    const cached = decryptedMetaCache.get(conversationId.trim())
    const safeConv = conversation ? (sanitizeConversationDoc(conversation, cached) as TConv) : conversation
    return {
      conversation: safeConv,
      events: events.map(sanitizeEventDoc),
      hydrationFailed: true
    }
  }
  const bySeq = new Map<number, Record<string, unknown>>()
  for (const de of detail.events ?? []) {
    const seq = extractDecryptedEventSeq(de)
    if (seq !== null) bySeq.set(seq, de)
  }
  const mergedEvents = events.map((ev) => {
    const hit = typeof ev.sequence === "number" ? bySeq.get(ev.sequence) : undefined
    if (!hit) return sanitizeEventDoc(ev)
    return sanitizeEventDoc({
      ...ev,
      ...(typeof hit["text"] === "string" ? { text: hit["text"] } : {}),
      ...(typeof hit["toolArgs"] === "string" ? { toolArgs: hit["toolArgs"] } : {}),
      ...(typeof hit["diff"] === "string" ? { diff: hit["diff"] } : {})
    })
  })
  const mergedConv =
    conversation && detail.conversation
      ? (sanitizeConversationDoc({
          ...conversation,
          ...(typeof detail.conversation.title === "string"
            ? { title: detail.conversation.title }
            : {}),
          ...(typeof detail.conversation.triageSummary === "string"
            ? { triageSummary: detail.conversation.triageSummary }
            : {}),
          ...(typeof detail.conversation.blockedQuestion === "string"
            ? { blockedQuestion: detail.conversation.blockedQuestion }
            : {})
        }) as TConv)
      : conversation
        ? (sanitizeConversationDoc(conversation, decryptedMetaCache.get(conversationId.trim())) as TConv)
        : conversation
  return { conversation: mergedConv, events: mergedEvents, hydrationFailed: false }
}
