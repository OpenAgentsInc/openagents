/**
 * Zero-dependency deterministic side-effect idempotency outbox model.
 *
 * Shared across the Vercel control plane (`SessionHub`, `McpGatewayRoutes`,
 * `GitHubPrService`, `DesktopHostHub`, `apiRoutes`), the standalone Node 24
 * Linux Sandbox Bridge (`src/sandbox/bridge-server.ts`), and browser-safe
 * `src/shared/turn-recovery.ts` re-exports.
 *
 * Zero external runtime dependencies and zero Node-only imports (pure FIPS 180-4
 * SHA-256) so it runs identically under Node 24 `--experimental-strip-types`,
 * Vite browser bundles, Vitest, and edge/serverless runtimes.
 */

export const SIDE_EFFECT_INTENT_KIND = "side_effect_intent" as const
export const SIDE_EFFECT_RECEIPT_KIND = "side_effect_receipt" as const

export type SideEffectTarget = "mcp" | "github" | "gitlab" | "desktop_exec" | "webhook"
export type SideEffectReceiptStatus = "committed" | "failed"
export type SideEffectEntryState = "committed" | "failed" | "unknown_in_flight"

export interface SideEffectIntentEvent {
  readonly kind: typeof SIDE_EFFECT_INTENT_KIND
  readonly idempotencyKey: string
  readonly turnId: string
  readonly toolCallId: string
  readonly target: SideEffectTarget
  readonly toolName: string
  readonly argsHash: string
  readonly mutating: true
  readonly summary?: string | undefined
  readonly createdAt: number
}

export interface SideEffectReceiptEvent {
  readonly kind: typeof SIDE_EFFECT_RECEIPT_KIND
  readonly idempotencyKey: string
  readonly turnId: string
  readonly toolCallId: string
  readonly status: SideEffectReceiptStatus
  readonly externalId?: string | undefined
  readonly commitSha?: string | undefined
  readonly httpStatus?: number | undefined
  readonly error?: string | undefined
  readonly completedAt: number
}

export type SideEffectOutboxEvent = SideEffectIntentEvent | SideEffectReceiptEvent

export interface SideEffectLedgerEntry {
  readonly idempotencyKey: string
  readonly turnId: string
  readonly toolCallId: string
  readonly target: SideEffectTarget
  readonly toolName: string
  readonly argsHash: string
  readonly mutating: true
  readonly summary?: string | undefined
  readonly createdAt: number
  readonly state: SideEffectEntryState
  readonly receipt?: SideEffectReceiptEvent | undefined
}

export interface SideEffectLedger {
  readonly entries: ReadonlyArray<SideEffectLedgerEntry>
  readonly committed: ReadonlyArray<SideEffectLedgerEntry>
  readonly unknownInFlight: ReadonlyArray<SideEffectLedgerEntry>
  readonly failed: ReadonlyArray<SideEffectLedgerEntry>
}

export interface SideEffectDuplicateCheckInput {
  readonly idempotencyKey?: string | undefined
  readonly target?: SideEffectTarget | undefined
  readonly toolName: string
  readonly argsHash: string
  readonly verifiedRetry?: boolean | undefined
  readonly confirmationToken?: string | undefined
}

export type SideEffectDuplicateDecision =
  | {
      readonly allowed: true
      readonly reason: "new" | "prior_failed" | "verified_retry" | "confirmed"
      readonly priorEntry?: SideEffectLedgerEntry | undefined
    }
  | {
      readonly allowed: false
      readonly code: "side_effect_already_committed" | "side_effect_unknown_in_flight"
      readonly state: "committed" | "unknown_in_flight"
      readonly message: string
      readonly entry: SideEffectLedgerEntry
      readonly receipt?: SideEffectReceiptEvent | undefined
    }

/**
 * Schema-compatible `turnEvents` row payload for persisting structured side-effect
 * intent and receipt events into Convex / `SessionEventStore` without modifying
 * `confect/` table schemas or injecting UI chrome into `foldCloudEventsToSnapshot`.
 */
export interface SideEffectTurnEventEnvelope {
  readonly kind: "unknown"
  readonly stopReason: typeof SIDE_EFFECT_INTENT_KIND | typeof SIDE_EFFECT_RECEIPT_KIND
  readonly toolId: string
  readonly toolName: string
  readonly toolArgs: string
  readonly text: string
  readonly failed: boolean
  readonly createdAtMs: number
}

// ---- Pure synchronous FIPS 180-4 SHA-256 (zero Node/external deps) ----

const textEncoder = new TextEncoder()

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
])

export const sha256Hex = (input: string): string => {
  const bytes = textEncoder.encode(input)
  const bitLen = bytes.length * 8
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLen)
  padded.set(bytes)
  padded[bytes.length] = 0x80

  const view = new DataView(padded.buffer)
  const hi = Math.floor(bitLen / 0x100000000)
  const lo = bitLen >>> 0
  view.setUint32(paddedLen - 8, hi, false)
  view.setUint32(paddedLen - 4, lo, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19

  const w = new Uint32Array(64)

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15]!
      const w2 = w[i - 2]!
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3)
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7

    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0

      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("")
}

// ---- Canonical JSON & deterministic identifiers ----

const serializeCanonicalValue = (value: unknown, ancestors: Set<object>): string => {
  if (value === null || value === undefined) return "null"
  const t = typeof value
  if (t === "boolean") return value ? "true" : "false"
  if (t === "number") {
    const n = value as number
    if (!Number.isFinite(n)) return "null"
    return Object.is(n, -0) ? "0" : JSON.stringify(n)
  }
  if (t === "string") return JSON.stringify(value)
  if (t === "bigint") return JSON.stringify((value as bigint).toString())
  if (t === "function" || t === "symbol") return "null"

  if (value instanceof Date) {
    return JSON.stringify(value.toJSON())
  }

  const obj = value as object
  if (ancestors.has(obj)) {
    return JSON.stringify("[Circular]")
  }
  ancestors.add(obj)
  try {
    if (Array.isArray(value)) {
      const items = value.map((item) => serializeCanonicalValue(item, ancestors))
      return `[${items.join(",")}]`
    }
    const rec = value as Record<string, unknown>
    const keys = Object.keys(rec).sort()
    const pairs: Array<string> = []
    for (const key of keys) {
      const v = rec[key]
      if (v === undefined || typeof v === "function" || typeof v === "symbol") continue
      pairs.push(`${JSON.stringify(key)}:${serializeCanonicalValue(v, ancestors)}`)
    }
    return `{${pairs.join(",")}}`
  } finally {
    ancestors.delete(obj)
  }
}

/**
 * Deterministic canonical JSON serialization (lexicographically sorted object keys,
 * `undefined` object properties omitted, `-0` normalized to `0`).
 */
export const canonicalJson = (value: unknown): string =>
  serializeCanonicalValue(value, new Set<object>())

/**
 * Deterministic SHA-256 hex digest of normalized call arguments.
 */
export const computeSideEffectArgsHash = (args: unknown): string =>
  sha256Hex(canonicalJson(args === undefined ? {} : args))

/**
 * Deterministic SHA-256 idempotency key for a turn's side-effect invocation:
 * `sha256(turnId + ":" + toolCallId)`.
 */
export const computeSideEffectIdempotencyKey = (
  turnId: string,
  toolCallId: string
): string => sha256Hex(`${turnId.trim()}:${toolCallId.trim()}`)

/**
 * Deterministic fallback `toolCallId` when an upstream caller does not pass an
 * explicit tool-call identifier.
 */
export const makeDeterministicToolCallId = (
  target: SideEffectTarget,
  toolName: string,
  argsHash: string
): string => `${target}:${toolName.trim() || "call"}:${argsHash.slice(0, 24)}`

/**
 * Returns `true` when an MCP tool should be treated as mutating (defaults to `true`
 * unless `annotations.readOnlyHint === true` is explicitly declared).
 */
export const isMcpToolMutating = (annotations?: unknown): boolean => {
  if (typeof annotations !== "object" || annotations === null || Array.isArray(annotations)) {
    return true
  }
  const rec = annotations as Record<string, unknown>
  return rec["readOnlyHint"] !== true
}

const isValidTarget = (raw: unknown): raw is SideEffectTarget =>
  raw === "mcp" || raw === "github" || raw === "gitlab" || raw === "desktop_exec" || raw === "webhook"

const isValidReceiptStatus = (raw: unknown): raw is SideEffectReceiptStatus =>
  raw === "committed" || raw === "failed"

const clampSummary = (raw: string | undefined): string | undefined => {
  if (typeof raw !== "string") return undefined
  const clean = raw.replace(/\s+/g, " ").trim().slice(0, 240)
  return clean.length > 0 ? clean : undefined
}

const clampShort = (raw: string | undefined, maxLen = 256): string | undefined => {
  if (typeof raw !== "string") return undefined
  const clean = raw.trim().slice(0, maxLen)
  return clean.length > 0 ? clean : undefined
}

// ---- Constructors & turnEvents envelope codecs ----

export const createSideEffectIntent = (input: {
  readonly turnId: string
  readonly toolCallId?: string | undefined
  readonly idempotencyKey?: string | undefined
  readonly target: SideEffectTarget
  readonly toolName: string
  readonly args?: unknown
  readonly argsHash?: string | undefined
  readonly summary?: string | undefined
  readonly createdAt?: number | undefined
}): SideEffectIntentEvent => {
  const turnId = input.turnId.trim()
  const toolName = input.toolName.trim() || input.target
  const argsHash =
    typeof input.argsHash === "string" && input.argsHash.trim().length > 0
      ? input.argsHash.trim()
      : computeSideEffectArgsHash(input.args)
  const toolCallId =
    typeof input.toolCallId === "string" && input.toolCallId.trim().length > 0
      ? input.toolCallId.trim()
      : makeDeterministicToolCallId(input.target, toolName, argsHash)
  const idempotencyKey =
    typeof input.idempotencyKey === "string" && input.idempotencyKey.trim().length > 0
      ? input.idempotencyKey.trim()
      : computeSideEffectIdempotencyKey(turnId, toolCallId)
  const summary = clampSummary(input.summary)
  const createdAt =
    typeof input.createdAt === "number" && Number.isFinite(input.createdAt)
      ? input.createdAt
      : Date.now()

  return {
    kind: SIDE_EFFECT_INTENT_KIND,
    idempotencyKey,
    turnId,
    toolCallId,
    target: input.target,
    toolName,
    argsHash,
    mutating: true,
    ...(summary !== undefined ? { summary } : {}),
    createdAt
  }
}

export const createSideEffectReceipt = (input: {
  readonly idempotencyKey: string
  readonly turnId: string
  readonly toolCallId: string
  readonly status: SideEffectReceiptStatus
  readonly externalId?: string | undefined
  readonly commitSha?: string | undefined
  readonly httpStatus?: number | undefined
  readonly error?: string | undefined
  readonly completedAt?: number | undefined
}): SideEffectReceiptEvent => {
  const externalId = clampShort(input.externalId, 256)
  const commitSha = clampShort(input.commitSha, 128)
  const error = clampShort(input.error, 512)
  const httpStatus =
    typeof input.httpStatus === "number" && Number.isFinite(input.httpStatus)
      ? Math.floor(input.httpStatus)
      : undefined
  const completedAt =
    typeof input.completedAt === "number" && Number.isFinite(input.completedAt)
      ? input.completedAt
      : Date.now()

  return {
    kind: SIDE_EFFECT_RECEIPT_KIND,
    idempotencyKey: input.idempotencyKey.trim(),
    turnId: input.turnId.trim(),
    toolCallId: input.toolCallId.trim(),
    status: input.status,
    ...(externalId !== undefined ? { externalId } : {}),
    ...(commitSha !== undefined ? { commitSha } : {}),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(error !== undefined ? { error } : {}),
    completedAt
  }
}

export const encodeSideEffectIntentForTurnEvent = (
  intent: SideEffectIntentEvent
): SideEffectTurnEventEnvelope => ({
  kind: "unknown",
  stopReason: SIDE_EFFECT_INTENT_KIND,
  toolId: intent.idempotencyKey,
  toolName: intent.toolName,
  toolArgs: intent.argsHash,
  text: JSON.stringify(intent),
  failed: false,
  createdAtMs: intent.createdAt
})

export const encodeSideEffectReceiptForTurnEvent = (
  receipt: SideEffectReceiptEvent
): SideEffectTurnEventEnvelope => ({
  kind: "unknown",
  stopReason: SIDE_EFFECT_RECEIPT_KIND,
  toolId: receipt.idempotencyKey,
  toolName: "",
  toolArgs: receipt.toolCallId,
  text: JSON.stringify(receipt),
  failed: receipt.status === "failed",
  createdAtMs: receipt.completedAt
})

const parseStructuredSideEffectObject = (
  rec: Record<string, unknown>,
  fallbackTurnId?: string
): SideEffectOutboxEvent | null => {
  const kind = rec["kind"]
  if (kind === SIDE_EFFECT_INTENT_KIND) {
    const idempotencyKey =
      typeof rec["idempotencyKey"] === "string" ? rec["idempotencyKey"].trim() : ""
    const turnId =
      typeof rec["turnId"] === "string" && rec["turnId"].trim().length > 0
        ? rec["turnId"].trim()
        : (fallbackTurnId ?? "").trim()
    const toolCallId =
      typeof rec["toolCallId"] === "string" ? rec["toolCallId"].trim() : ""
    const target = rec["target"]
    const toolName =
      typeof rec["toolName"] === "string" ? rec["toolName"].trim() : ""
    const argsHash =
      typeof rec["argsHash"] === "string" ? rec["argsHash"].trim() : ""
    if (
      idempotencyKey.length === 0 ||
      turnId.length === 0 ||
      !isValidTarget(target) ||
      toolName.length === 0 ||
      argsHash.length === 0
    ) {
      return null
    }
    const summary = clampSummary(typeof rec["summary"] === "string" ? rec["summary"] : undefined)
    const createdAt =
      typeof rec["createdAt"] === "number" && Number.isFinite(rec["createdAt"])
        ? rec["createdAt"]
        : 0
    return {
      kind: SIDE_EFFECT_INTENT_KIND,
      idempotencyKey,
      turnId,
      toolCallId: toolCallId || makeDeterministicToolCallId(target, toolName, argsHash),
      target,
      toolName,
      argsHash,
      mutating: true,
      ...(summary !== undefined ? { summary } : {}),
      createdAt
    }
  }

  if (kind === SIDE_EFFECT_RECEIPT_KIND) {
    const idempotencyKey =
      typeof rec["idempotencyKey"] === "string" ? rec["idempotencyKey"].trim() : ""
    const turnId =
      typeof rec["turnId"] === "string" && rec["turnId"].trim().length > 0
        ? rec["turnId"].trim()
        : (fallbackTurnId ?? "").trim()
    const toolCallId =
      typeof rec["toolCallId"] === "string" ? rec["toolCallId"].trim() : ""
    const status = rec["status"]
    if (idempotencyKey.length === 0 || turnId.length === 0 || !isValidReceiptStatus(status)) {
      return null
    }
    const externalId = clampShort(
      typeof rec["externalId"] === "string" ? rec["externalId"] : undefined,
      256
    )
    const commitSha = clampShort(
      typeof rec["commitSha"] === "string" ? rec["commitSha"] : undefined,
      128
    )
    const error = clampShort(
      typeof rec["error"] === "string" ? rec["error"] : undefined,
      512
    )
    const httpStatus =
      typeof rec["httpStatus"] === "number" && Number.isFinite(rec["httpStatus"])
        ? Math.floor(rec["httpStatus"])
        : undefined
    const completedAt =
      typeof rec["completedAt"] === "number" && Number.isFinite(rec["completedAt"])
        ? rec["completedAt"]
        : 0
    return {
      kind: SIDE_EFFECT_RECEIPT_KIND,
      idempotencyKey,
      turnId,
      toolCallId,
      status,
      ...(externalId !== undefined ? { externalId } : {}),
      ...(commitSha !== undefined ? { commitSha } : {}),
      ...(httpStatus !== undefined ? { httpStatus } : {}),
      ...(error !== undefined ? { error } : {}),
      completedAt
    }
  }

  return null
}

/**
 * Parses either a direct `SideEffectIntentEvent`/`SideEffectReceiptEvent` object
 * or a `turnEvents` row carrying its JSON payload in `text`.
 */
export const parseSideEffectEvent = (raw: unknown): SideEffectOutboxEvent | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>

  // 1. Direct structured event object
  if (rec["kind"] === SIDE_EFFECT_INTENT_KIND || rec["kind"] === SIDE_EFFECT_RECEIPT_KIND) {
    const direct = parseStructuredSideEffectObject(rec)
    if (direct !== null) return direct
  }

  // 2. Envelope inside a `turnEvents` row (`kind: "unknown"` or matching `stopReason` + JSON in `text`)
  const stopReason = typeof rec["stopReason"] === "string" ? rec["stopReason"] : ""
  const kind = typeof rec["kind"] === "string" ? rec["kind"] : ""
  const isCandidate =
    stopReason === SIDE_EFFECT_INTENT_KIND ||
    stopReason === SIDE_EFFECT_RECEIPT_KIND ||
    kind === "unknown" ||
    kind === SIDE_EFFECT_INTENT_KIND ||
    kind === SIDE_EFFECT_RECEIPT_KIND
  if (!isCandidate) return null

  const text = typeof rec["text"] === "string" ? rec["text"].trim() : ""
  if (text.length === 0 || text[0] !== "{") return null

  const fallbackTurnId =
    typeof rec["turn"] === "string" && rec["turn"].trim().length > 0
      ? rec["turn"].trim()
      : typeof rec["turnId"] === "string" && rec["turnId"].trim().length > 0
        ? rec["turnId"].trim()
        : undefined

  try {
    const parsed = JSON.parse(text) as unknown
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null
    return parseStructuredSideEffectObject(parsed as Record<string, unknown>, fallbackTurnId)
  } catch {
    return null
  }
}

// ---- Pure Ledger Builder & Reconciliation ----

export const emptySideEffectLedger = (): SideEffectLedger => ({
  entries: [],
  committed: [],
  unknownInFlight: [],
  failed: []
})

export const buildSideEffectLedger = (
  entries: ReadonlyArray<SideEffectLedgerEntry>
): SideEffectLedger => {
  const list = [...entries]
  const committed: Array<SideEffectLedgerEntry> = []
  const unknownInFlight: Array<SideEffectLedgerEntry> = []
  const failed: Array<SideEffectLedgerEntry> = []
  for (const entry of list) {
    if (entry.state === "committed") committed.push(entry)
    else if (entry.state === "failed") failed.push(entry)
    else unknownInFlight.push(entry)
  }
  return { entries: list, committed, unknownInFlight, failed }
}

const applyEventToMap = (
  map: Map<string, SideEffectLedgerEntry>,
  ev: SideEffectOutboxEvent
): void => {
  if (ev.kind === SIDE_EFFECT_INTENT_KIND) {
    const prev = map.get(ev.idempotencyKey)
    if (!prev) {
      map.set(ev.idempotencyKey, {
        idempotencyKey: ev.idempotencyKey,
        turnId: ev.turnId,
        toolCallId: ev.toolCallId,
        target: ev.target,
        toolName: ev.toolName,
        argsHash: ev.argsHash,
        mutating: true,
        ...(ev.summary !== undefined ? { summary: ev.summary } : {}),
        createdAt: ev.createdAt,
        state: "unknown_in_flight"
      })
      return
    }
    // Never downgrade an already-committed side effect back to unknown_in_flight.
    if (prev.state === "committed") return
    // A new retry intent after a prior failure puts this key back in flight until its receipt arrives.
    if (prev.state === "failed") {
      map.set(ev.idempotencyKey, {
        idempotencyKey: prev.idempotencyKey,
        turnId: prev.turnId,
        toolCallId: ev.toolCallId || prev.toolCallId,
        target: ev.target,
        toolName: ev.toolName,
        argsHash: ev.argsHash,
        mutating: true,
        ...(ev.summary !== undefined
          ? { summary: ev.summary }
          : prev.summary !== undefined
            ? { summary: prev.summary }
            : {}),
        createdAt: ev.createdAt > 0 ? ev.createdAt : prev.createdAt,
        state: "unknown_in_flight"
      })
    }
    return
  }

  // Receipt event
  const prev = map.get(ev.idempotencyKey)
  if (!prev) return
  if (ev.status === "committed") {
    map.set(ev.idempotencyKey, {
      ...prev,
      state: "committed",
      receipt: ev
    })
  } else if (prev.state !== "committed") {
    map.set(ev.idempotencyKey, {
      ...prev,
      state: "failed",
      receipt: ev
    })
  }
}

export const applySideEffectEventToEntries = (
  entries: ReadonlyArray<SideEffectLedgerEntry>,
  event: SideEffectOutboxEvent
): Array<SideEffectLedgerEntry> => {
  const map = new Map<string, SideEffectLedgerEntry>()
  for (const entry of entries) {
    map.set(entry.idempotencyKey, entry)
  }
  applyEventToMap(map, event)
  return Array.from(map.values())
}

/**
 * Pure ledger builder classifying every recorded side-effect intent as:
 *   - `committed`: matching receipt with `status === "committed"`
 *   - `failed`: matching receipt with `status === "failed"` (safe to retry)
 *   - `unknown_in_flight`: intent recorded with no matching receipt (e.g. crash mid-call)
 */
export const reconcileSideEffects = (
  events: ReadonlyArray<unknown>,
  opts?: { readonly turnId?: string | undefined }
): SideEffectLedger => {
  const filterTurnId = opts?.turnId?.trim() || ""
  const byKey = new Map<string, SideEffectLedgerEntry>()

  for (const raw of events) {
    if (filterTurnId.length > 0 && typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
      const rec = raw as Record<string, unknown>
      const outerTurn =
        typeof rec["turn"] === "string" && rec["turn"].trim().length > 0
          ? rec["turn"].trim()
          : typeof rec["turnId"] === "string" && rec["turnId"].trim().length > 0
            ? rec["turnId"].trim()
            : ""
      if (outerTurn.length > 0 && outerTurn !== filterTurnId) continue
    }
    const parsed = parseSideEffectEvent(raw)
    if (parsed === null) continue
    if (filterTurnId.length > 0 && parsed.turnId !== filterTurnId) continue
    applyEventToMap(byKey, parsed)
  }

  return buildSideEffectLedger(Array.from(byKey.values()))
}

const parseLedgerEntry = (raw: unknown): SideEffectLedgerEntry | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const idempotencyKey =
    typeof rec["idempotencyKey"] === "string" ? rec["idempotencyKey"].trim() : ""
  const turnId = typeof rec["turnId"] === "string" ? rec["turnId"].trim() : ""
  const toolCallId = typeof rec["toolCallId"] === "string" ? rec["toolCallId"].trim() : ""
  const target = rec["target"]
  const toolName = typeof rec["toolName"] === "string" ? rec["toolName"].trim() : ""
  const argsHash = typeof rec["argsHash"] === "string" ? rec["argsHash"].trim() : ""
  const state = rec["state"]
  if (
    idempotencyKey.length === 0 ||
    turnId.length === 0 ||
    !isValidTarget(target) ||
    toolName.length === 0 ||
    argsHash.length === 0 ||
    (state !== "committed" && state !== "failed" && state !== "unknown_in_flight")
  ) {
    return null
  }
  const summary = clampSummary(typeof rec["summary"] === "string" ? rec["summary"] : undefined)
  const createdAt =
    typeof rec["createdAt"] === "number" && Number.isFinite(rec["createdAt"])
      ? rec["createdAt"]
      : 0
  const parsedReceipt =
    rec["receipt"] !== undefined ? parseSideEffectEvent(rec["receipt"]) : null
  const receipt =
    parsedReceipt !== null && parsedReceipt.kind === SIDE_EFFECT_RECEIPT_KIND
      ? parsedReceipt
      : undefined
  return {
    idempotencyKey,
    turnId,
    toolCallId: toolCallId || makeDeterministicToolCallId(target, toolName, argsHash),
    target,
    toolName,
    argsHash,
    mutating: true,
    ...(summary !== undefined ? { summary } : {}),
    createdAt,
    state,
    ...(receipt !== undefined ? { receipt } : {})
  }
}

/**
 * Safely parses a serialized side-effect ledger (either a `SideEffectLedger` object
 * or an array of `SideEffectLedgerEntry` items) received across HTTP boundaries.
 */
export const parseSideEffectLedger = (raw: unknown): SideEffectLedger => {
  let list: ReadonlyArray<unknown> = []
  if (Array.isArray(raw)) {
    list = raw
  } else if (typeof raw === "object" && raw !== null) {
    const rec = raw as Record<string, unknown>
    if (Array.isArray(rec["entries"])) {
      list = rec["entries"]
    }
  }
  const entries: Array<SideEffectLedgerEntry> = []
  const seen = new Set<string>()
  for (const item of list.slice(0, 256)) {
    const parsed = parseLedgerEntry(item)
    if (parsed !== null && !seen.has(parsed.idempotencyKey)) {
      seen.add(parsed.idempotencyKey)
      entries.push(parsed)
    }
  }
  return buildSideEffectLedger(entries)
}

// ---- Pure Duplicate-Dispatch Guard ----

const formatReceiptDetails = (receipt: SideEffectReceiptEvent | undefined): string => {
  if (!receipt) return ""
  const parts: Array<string> = []
  if (receipt.externalId) parts.push(`externalId=${receipt.externalId}`)
  if (receipt.commitSha) parts.push(`commitSha=${receipt.commitSha}`)
  if (receipt.httpStatus !== undefined) parts.push(`httpStatus=${receipt.httpStatus}`)
  if (receipt.error) parts.push(`error=${receipt.error}`)
  return parts.length > 0 ? ` (${parts.join(", ")})` : ""
}

/**
 * Pure duplicate-dispatch guard:
 *   - Refuses re-execution of already `committed` mutations (returning cached receipt info).
 *   - Refuses blind re-execution of `unknown_in_flight` mutations unless `verifiedRetry: true`
 *     or a non-empty `confirmationToken` is explicitly supplied.
 *   - Allows `failed` mutations to be retried cleanly.
 */
export const checkSideEffectDuplicate = (
  ledgerOrEntries: SideEffectLedger | ReadonlyArray<SideEffectLedgerEntry>,
  input: SideEffectDuplicateCheckInput
): SideEffectDuplicateDecision => {
  const entries = Array.isArray(ledgerOrEntries)
    ? ledgerOrEntries
    : (ledgerOrEntries as SideEffectLedger).entries

  const key = input.idempotencyKey?.trim() ?? ""
  const toolName = input.toolName.trim()
  const argsHash = input.argsHash.trim()
  const hasConfirmation =
    typeof input.confirmationToken === "string" && input.confirmationToken.trim().length > 0
  const hasVerifiedRetry = input.verifiedRetry === true

  const exactKeyMatch = key.length > 0 ? entries.find((e) => e.idempotencyKey === key) : undefined
  const semanticMatches = entries.filter(
    (e) =>
      e.toolName === toolName &&
      e.argsHash === argsHash &&
      (input.target === undefined || e.target === input.target)
  )

  const candidates: Array<{ readonly entry: SideEffectLedgerEntry; readonly exactKey: boolean }> = []
  if (exactKeyMatch) {
    candidates.push({ entry: exactKeyMatch, exactKey: true })
  }
  for (const m of semanticMatches) {
    if (!exactKeyMatch || m.idempotencyKey !== exactKeyMatch.idempotencyKey) {
      candidates.push({ entry: m, exactKey: false })
    }
  }

  if (candidates.length === 0) {
    return { allowed: true, reason: "new" }
  }

  // 1. Committed entries ALWAYS block blind re-execution (and exact idempotencyKey ALWAYS blocks).
  const committedMatch = candidates.find((c) => c.entry.state === "committed")
  if (committedMatch) {
    if (!committedMatch.exactKey && hasConfirmation) {
      return {
        allowed: true,
        reason: "confirmed",
        priorEntry: committedMatch.entry
      }
    }
    const details = formatReceiptDetails(committedMatch.entry.receipt)
    return {
      allowed: false,
      code: "side_effect_already_committed",
      state: "committed",
      message:
        `Side effect '${committedMatch.entry.toolName}' (idempotencyKey=${committedMatch.entry.idempotencyKey}) ` +
        `already committed in this turn${details}. Do not re-execute.`,
      entry: committedMatch.entry,
      ...(committedMatch.entry.receipt !== undefined ? { receipt: committedMatch.entry.receipt } : {})
    }
  }

  // 2. Unknown in-flight entries block blind retry unless explicitly verified or user-confirmed.
  const inFlightMatch = candidates.find((c) => c.entry.state === "unknown_in_flight")
  if (inFlightMatch) {
    if (hasVerifiedRetry || hasConfirmation) {
      return {
        allowed: true,
        reason: hasVerifiedRetry ? "verified_retry" : "confirmed",
        priorEntry: inFlightMatch.entry
      }
    }
    return {
      allowed: false,
      code: "side_effect_unknown_in_flight",
      state: "unknown_in_flight",
      message:
        `Side effect '${inFlightMatch.entry.toolName}' (idempotencyKey=${inFlightMatch.entry.idempotencyKey}, ` +
        `argsHash=${inFlightMatch.entry.argsHash.slice(0, 12)}) was dispatched before the crash and has no ` +
        `persisted receipt (status=unknown_in_flight). Verify external state or obtain explicit user confirmation ` +
        `(pass verifiedRetry: true or confirmationToken) before retrying.`,
      entry: inFlightMatch.entry
    }
  }

  // 3. Only prior failed entries exist -> safe to retry.
  const failedMatch = candidates.find((c) => c.entry.state === "failed")
  return {
    allowed: true,
    reason: "prior_failed",
    ...(failedMatch !== undefined ? { priorEntry: failedMatch.entry } : {})
  }
}

// ---- Continuation Prompt Ledger Formatter ----

export const formatSideEffectLedgerSection = (
  ledger: SideEffectLedger
): ReadonlyArray<string> => {
  if (ledger.entries.length === 0) return []
  const lines: Array<string> = []
  lines.push("## Side-Effect Outbox Ledger")
  lines.push(
    "The following mutating external side effects were recorded in `turnEvents` for this turn before the sandbox restart:"
  )

  if (ledger.committed.length > 0) {
    lines.push("")
    lines.push("### Committed Side Effects (`committed` — DO NOT re-execute)")
    for (const entry of ledger.committed) {
      const details = formatReceiptDetails(entry.receipt)
      const summaryNote = entry.summary ? ` — ${entry.summary}` : ""
      lines.push(
        `- \`${entry.toolName}\` [target=${entry.target}, idempotencyKey=\`${entry.idempotencyKey}\`, argsHash=\`${entry.argsHash.slice(0, 16)}\`] — status=\`committed\`${details}${summaryNote}. DO NOT re-execute.`
      )
    }
  }

  if (ledger.unknownInFlight.length > 0) {
    lines.push("")
    lines.push(
      "### Unknown In-Flight Side Effects (`unknown_in_flight` — DO NOT blindly re-execute)"
    )
    for (const entry of ledger.unknownInFlight) {
      const summaryNote = entry.summary ? ` — ${entry.summary}` : ""
      lines.push(
        `- \`${entry.toolName}\` [target=${entry.target}, idempotencyKey=\`${entry.idempotencyKey}\`, argsHash=\`${entry.argsHash.slice(0, 16)}\`] — status=\`unknown_in_flight\` (process crashed after dispatch before receipt was recorded${summaryNote}). DO NOT blindly re-execute without first querying/verifying external state or getting explicit user confirmation.`
      )
    }
  }

  if (ledger.failed.length > 0) {
    lines.push("")
    lines.push("### Failed Side Effects (`failed` — safe to retry after addressing the error)")
    for (const entry of ledger.failed) {
      const details = formatReceiptDetails(entry.receipt)
      lines.push(
        `- \`${entry.toolName}\` [target=${entry.target}, idempotencyKey=\`${entry.idempotencyKey}\`, argsHash=\`${entry.argsHash.slice(0, 16)}\`] — status=\`failed\`${details}. Safe to retry after addressing the error.`
      )
    }
  }

  if (ledger.committed.length > 0 || ledger.unknownInFlight.length > 0) {
    lines.push("")
    lines.push(
      "Enforced guard: the sandbox bridge outbox will reject blind duplicate dispatches for `committed` and `unknown_in_flight` mutations unless external state has been verified or explicit user confirmation is supplied."
    )
  }

  return lines
}
