/**
 * Stage 4 (`PLG-04`, `#14931`) — Epoch-Pinned Core Tool Catalog (`Snapshot A`),
 * `< 200ms` BM25 + `NIP-EVAL` (`kind:3189`) `<capability-shortlist>` Scorer,
 * In-History `select_tools` / `unload_tools` Disclosure, `WorkspaceMcpBudget`
 * (`75% / 37.5%` Hysteresis), and `FakeModelContinuityLedger`.
 *
 * Pure Effect v4 module:
 * - Zero `extends Error` / `extends EventEmitter` (`Schema.TaggedError` only)
 * - Zero blocking `fs.*Sync`, raw `fetch`, `new Promise`, raw timers, `console.*`, or `process.env`
 * - Zero cloud/provider/payment URLs (`verify:purity` clean)
 */
import crypto from "node:crypto"
import {
  canonicalizeJcs,
  formatCapabilityProvenancePill,
  type CapabilityProvenanceItem,
  type NipEvalReceiptV2,
  type PluginTrustTier,
  type ResolvedPluginSnapshot
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

// ---------------------------------------------------------------------------
// Constants & Watermarks
// ---------------------------------------------------------------------------

export const SELECT_TOOLS_TOOL_NAME = "select_tools" as const
export const UNLOAD_TOOLS_TOOL_NAME = "unload_tools" as const
export const SEARCH_CAPABILITIES_TOOL_NAME = "search_capabilities" as const
export const USE_CAPABILITY_TOOL_NAME = "use_capability" as const

export const SNAPSHOT_A_META_TOOL_NAMES = [
  SEARCH_CAPABILITIES_TOOL_NAME,
  SELECT_TOOLS_TOOL_NAME,
  UNLOAD_TOOLS_TOOL_NAME,
  USE_CAPABILITY_TOOL_NAME
] as const

/**
 * Compact 8-primitive + `select_tools`/`unload_tools` `Snapshot A` static core
 * (`SPEC.md` §2.5 & `#14931` Deliverable 1), sorted alphabetically on the wire.
 */
export const SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES = [
  "bash", "delegate", "edit", "execute_batch", "read",
  SEARCH_CAPABILITIES_TOOL_NAME, SELECT_TOOLS_TOOL_NAME,
  UNLOAD_TOOLS_TOOL_NAME, USE_CAPABILITY_TOOL_NAME, "write"
] as const

export const CAPABILITY_SHORTLIST_OPEN_TAG = "<capability-shortlist>" as const
export const CAPABILITY_SHORTLIST_CLOSE_TAG = "</capability-shortlist>" as const
export const CAPABILITY_SHORTLIST_MAX_TOKENS = 300 as const
export const CAPABILITY_SHORTLIST_P95_BUDGET_MS = 200 as const
export const DEFAULT_SHORTLIST_RESTRAINT_THRESHOLD = 0.32 as const

export const DEFAULT_MAX_CAPABILITY_BUDGET_TOKENS = 4_000 as const
export const CAPABILITY_BUDGET_HIGH_WATERMARK_RATIO = 0.75 as const
export const CAPABILITY_BUDGET_LOW_WATERMARK_RATIO = 0.375 as const

const CHARS_PER_TOKEN_ESTIMATE = 4

const SHORTLIST_STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "have", "will", "should",
  "could", "would", "about", "there", "their", "where", "which", "when", "what", "please",
  "make", "update", "change", "check", "look", "find", "help", "show", "file", "files",
  "repo", "work", "need", "want", "also", "then", "than", "only", "just", "does", "using", "used"
])

// ---------------------------------------------------------------------------
// Typed Effect v4 Errors
// ---------------------------------------------------------------------------

export class CapabilityDisclosureError extends Schema.TaggedError<CapabilityDisclosureError>()(
  "CapabilityDisclosureError",
  {
    reason: Schema.String,
    capabilityId: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

// ---------------------------------------------------------------------------
// Token & Digest Utilities
// ---------------------------------------------------------------------------

export function estimateCapabilityTokens(text: string): number {
  if (text.length === 0) return 0
  return Math.max(1, Math.ceil(text.length / CHARS_PER_TOKEN_ESTIMATE))
}

function sha256HexString(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex")
}

function deepFreezePlain<T>(value: T): T {
  if (value === null || typeof value !== "object") return value
  if (Array.isArray(value)) {
    const cloned = value.map((item) => deepFreezePlain(item))
    return Object.freeze(cloned) as unknown as T
  }
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const v = (value as Record<string, unknown>)[key]
    if (v !== undefined) {
      out[key] = deepFreezePlain(v)
    }
  }
  return Object.freeze(out) as unknown as T
}

function canonicalDigestUnknown(value: unknown): string {
  const normalized = JSON.parse(JSON.stringify(value ?? null)) as unknown
  return sha256HexString(canonicalizeJcs(normalized))
}

// ---------------------------------------------------------------------------
// 1. Epoch-Pinned Core Tool Catalog (`Snapshot A`) & Continuity Ledger
// ---------------------------------------------------------------------------

export interface WireToolSchemaLike {
  readonly name: string
  readonly description?: string | undefined
  readonly parameters?: object | undefined
}

export type SnapshotAPinProfile = "compact" | "pq4a-extended" | "preserve-supplied"

export interface PinEpochToolCatalogOptions {
  readonly profile?: SnapshotAPinProfile | undefined
  readonly additionalAllowedStaticNames?: ReadonlyArray<string> | undefined
}

export interface PinnedEpochToolCatalog<TTool extends WireToolSchemaLike = WireToolSchemaLike> {
  readonly sessionEpoch: number
  readonly profile: SnapshotAPinProfile
  readonly tools: ReadonlyArray<TTool>
  readonly toolNames: ReadonlyArray<string>
  readonly catalogDigest: string
  /**
   * Resolves the wire `tools[]` array for any turn within `sessionEpoch`.
   * Ignores `/plan` toggles, MCP hot-attach, multi-account swaps, and dynamic plugin counts
   * so Turn-0 `Snapshot A` remains 100% byte-identical across the entire epoch.
   */
  readonly resolveTurnWireTools: (turnContext?: {
    readonly planModeActive?: boolean | undefined
    readonly activeAccountProfile?: string | undefined
    readonly connectedMcpServers?: number | undefined
    readonly indexedPluginCount?: number | undefined
  }) => ReadonlyArray<TTool>
}

const PQ4A_BASE_CORE_SET = new Set<string>([
  "agent", "bash", "call_dynamic_tool", "delegate", "edit", "execute_batch", "get_dynamic_tools",
  "glob", "grep", "list", "read", SEARCH_CAPABILITIES_TOOL_NAME, SELECT_TOOLS_TOOL_NAME,
  "todoread", "todowrite", UNLOAD_TOOLS_TOOL_NAME, USE_CAPABILITY_TOOL_NAME, "webfetch", "websearch", "write"
])

const COMPACT_CORE_SET = new Set<string>(SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES)

/**
 * Pins and deep-freezes Turn-0 `Snapshot A` `tools[]` for `sessionEpoch` (`SPEC.md` §2.5).
 * Canonically sorts tools by ASCII `name` and computes a SHA-256 `catalogDigest` over RFC 8785 JCS.
 */
export function pinEpochToolCatalog<TTool extends WireToolSchemaLike>(
  sessionEpoch: number,
  candidateTools: ReadonlyArray<TTool>,
  options: PinEpochToolCatalogOptions = {}
): PinnedEpochToolCatalog<TTool> {
  const safeEpoch = Number.isFinite(sessionEpoch) ? Math.max(0, Math.floor(sessionEpoch)) : 0
  const profile: SnapshotAPinProfile = options.profile ?? "pq4a-extended"
  const extraAllowed = new Set(options.additionalAllowedStaticNames ?? [])

  const seen = new Set<string>()
  const filtered: Array<TTool> = []

  for (const tool of candidateTools) {
    const cleanName = tool.name.trim()
    if (!cleanName || seen.has(cleanName)) continue
    const allowed =
      profile === "preserve-supplied"
        ? true
        : profile === "compact"
          ? COMPACT_CORE_SET.has(cleanName) || extraAllowed.has(cleanName)
          : PQ4A_BASE_CORE_SET.has(cleanName) || extraAllowed.has(cleanName)
    if (!allowed) continue
    seen.add(cleanName)
    filtered.push(tool)
  }

  filtered.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const frozenTools = Object.freeze(filtered.map((tool) => deepFreezePlain(tool)))
  const toolNames = Object.freeze(frozenTools.map((t) => t.name))
  const catalogDigest = canonicalDigestUnknown(
    frozenTools.map((t) => ({
      name: t.name,
      description: t.description ?? "",
      parameters: t.parameters ?? {}
    }))
  )

  return Object.freeze({
    sessionEpoch: safeEpoch,
    profile,
    tools: frozenTools,
    toolNames,
    catalogDigest,
    resolveTurnWireTools: () => frozenTools
  })
}

/**
 * Appends a `/plan` mode read-only enforcement reminder strictly to the turn user suffix,
 * leaving Turn-0 `system` and `Snapshot A` `tools[]` byte-identical (`#12053` KV-cache fix).
 */
export function appendPlanModeTurnSuffixReminder(
  userPromptText: string,
  planModeActive: boolean
): string {
  if (!planModeActive) return userPromptText
  const reminder =
    "<plan-mode-reminder>Plan mode is active for this turn: inspect and design only; mutating tools are gated by PermissionService.</plan-mode-reminder>"
  if (userPromptText.includes("<plan-mode-reminder>")) return userPromptText
  return userPromptText.trim().length > 0 ? `${userPromptText}\n\n${reminder}` : reminder
}

export interface ContinuityTurnRequest {
  readonly sessionId?: string | undefined
  readonly sessionEpoch?: number | undefined
  readonly turnNumber: number
  readonly systemPrompt: string
  readonly tools: ReadonlyArray<WireToolSchemaLike>
  readonly messages: ReadonlyArray<{
    readonly role: string
    readonly content: string
  }>
  readonly pq4aSlotId?: number | undefined
}

export interface ContinuityLedgerSnapshot {
  readonly totalRequests: number
  readonly turn0PrefixInvalidations: number
  readonly historyPrefixBreaks: number
  readonly pq4aSlotEvictions: number
  readonly baselineSystemDigest: string | null
  readonly baselineToolsDigest: string | null
}

interface Pq4aSlotEntry {
  readonly slotId: number
  readonly sessionKey: string
  readonly prefixDigest: string
  lastUsedSeq: number
}

/**
 * CI & Tear `FakeModel` Continuity Ledger (`#14931` Exit Criterion 1):
 * Verifies `0` Turn-0 prefix invalidations (`systemPrompt` + `Snapshot A` `tools[]`),
 * `0` historical message prefix mutations, and `0` local `PQ4A` `prefix_slots` evictions
 * across mid-session `select_tools`, `unload_tools`, `/plan` switches, account swaps,
 * and MCP hot-attach with 500+ indexed plugins.
 */
export class FakeModelContinuityLedger {
  private readonly maxPq4aSlots: number
  private seq = 0
  private totalRequests = 0
  private turn0PrefixInvalidations = 0
  private historyPrefixBreaks = 0
  private pq4aSlotEvictions = 0

  private readonly sessionBaselines = new Map<
    string,
    {
      readonly epoch: number
      readonly systemDigest: string
      readonly toolsDigest: string
      priorMessageDigests: ReadonlyArray<string>
    }
  >()

  private readonly pq4aSlots = new Map<number, Pq4aSlotEntry>()

  constructor(options: { readonly maxPq4aSlots?: number | undefined } = {}) {
    this.maxPq4aSlots = Math.max(1, Math.floor(options.maxPq4aSlots ?? 4))
  }

  recordTurnRequest(req: ContinuityTurnRequest): ContinuityLedgerSnapshot {
    this.seq += 1
    this.totalRequests += 1
    const sessionId = req.sessionId?.trim() || "default-session"
    const epoch = req.sessionEpoch ?? 0
    const sessionKey = `${sessionId}::epoch:${epoch}`

    const systemDigest = sha256HexString(req.systemPrompt)
    const toolsDigest = canonicalDigestUnknown(
      req.tools.map((t) => ({
        name: t.name,
        description: t.description ?? "",
        parameters: t.parameters ?? {}
      }))
    )
    const msgDigests = req.messages.map((m) => sha256HexString(`${m.role}\u0000${m.content}`))

    const existing = this.sessionBaselines.get(sessionKey)
    if (!existing) {
      this.sessionBaselines.set(sessionKey, {
        epoch,
        systemDigest,
        toolsDigest,
        priorMessageDigests: msgDigests
      })
    } else {
      if (existing.systemDigest !== systemDigest || existing.toolsDigest !== toolsDigest) {
        this.turn0PrefixInvalidations += 1
      }
      // Verify all committed prior messages remain immutable prefix entries
      if (msgDigests.length < existing.priorMessageDigests.length) {
        this.historyPrefixBreaks += 1
      } else {
        for (let i = 0; i < existing.priorMessageDigests.length; i += 1) {
          if (msgDigests[i] !== existing.priorMessageDigests[i]) {
            this.historyPrefixBreaks += 1
            break
          }
        }
      }
      existing.priorMessageDigests = msgDigests
    }

    const slotId = req.pq4aSlotId ?? 0
    const combinedTurn0Digest = `${systemDigest}:${toolsDigest}`
    const prevSlot = this.pq4aSlots.get(slotId)
    if (prevSlot) {
      if (prevSlot.sessionKey === sessionKey && prevSlot.prefixDigest !== combinedTurn0Digest) {
        this.pq4aSlotEvictions += 1
      }
      this.pq4aSlots.set(slotId, {
        slotId,
        sessionKey,
        prefixDigest: combinedTurn0Digest,
        lastUsedSeq: this.seq
      })
    } else {
      if (this.pq4aSlots.size >= this.maxPq4aSlots) {
        let oldestKey: number | undefined
        let oldestSeq = Number.POSITIVE_INFINITY
        for (const [k, v] of this.pq4aSlots.entries()) {
          if (v.lastUsedSeq < oldestSeq) {
            oldestSeq = v.lastUsedSeq
            oldestKey = k
          }
        }
        if (oldestKey !== undefined) {
          this.pq4aSlots.delete(oldestKey)
          this.pq4aSlotEvictions += 1
        }
      }
      this.pq4aSlots.set(slotId, {
        slotId,
        sessionKey,
        prefixDigest: combinedTurn0Digest,
        lastUsedSeq: this.seq
      })
    }

    return this.snapshot(sessionId, epoch)
  }

  snapshot(sessionId = "default-session", epoch = 0): ContinuityLedgerSnapshot {
    const base = this.sessionBaselines.get(`${sessionId}::epoch:${epoch}`)
    return {
      totalRequests: this.totalRequests,
      turn0PrefixInvalidations: this.turn0PrefixInvalidations,
      historyPrefixBreaks: this.historyPrefixBreaks,
      pq4aSlotEvictions: this.pq4aSlotEvictions,
      baselineSystemDigest: base?.systemDigest ?? null,
      baselineToolsDigest: base?.toolsDigest ?? null
    }
  }

  expectCacheContinuity(): void {
    if (
      this.turn0PrefixInvalidations > 0 ||
      this.historyPrefixBreaks > 0 ||
      this.pq4aSlotEvictions > 0
    ) {
      throw new CapabilityDisclosureError({
        reason: "kv_prefix_continuity_broken",
        message: `Continuity violation: turn0Invalidations=${this.turn0PrefixInvalidations}, historyBreaks=${this.historyPrefixBreaks}, pq4aEvictions=${this.pq4aSlotEvictions}.`
      })
    }
  }
}

// ---------------------------------------------------------------------------
// 2. `WorkspaceMcpBudget` (`75% / 37.5%` Hysteresis Evictor)
// ---------------------------------------------------------------------------

export interface HysteresisWatermarks {
  readonly maxBudgetTokens: number
  readonly highWatermarkTokens: number
  readonly lowWatermarkTokens: number
}

export function computeWorkspaceMcpHysteresisWatermarks(
  maxCapabilityBudgetTokens: number = DEFAULT_MAX_CAPABILITY_BUDGET_TOKENS
): HysteresisWatermarks {
  const maxBudgetTokens = Math.max(64, Math.floor(maxCapabilityBudgetTokens))
  const highWatermarkTokens = Math.max(
    2,
    Math.floor(maxBudgetTokens * CAPABILITY_BUDGET_HIGH_WATERMARK_RATIO)
  )
  const lowWatermarkTokens = Math.max(
    1,
    Math.min(
      highWatermarkTokens - 1,
      Math.floor(maxBudgetTokens * CAPABILITY_BUDGET_LOW_WATERMARK_RATIO)
    )
  )
  return { maxBudgetTokens, highWatermarkTokens, lowWatermarkTokens }
}

export interface DisclosedCapabilitySchemaEntry {
  readonly id: string
  readonly pluginId?: string | undefined
  readonly kind: "tool" | "skill" | "mcp"
  readonly description: string
  readonly parametersSchema: object
  readonly estimatedTokens?: number | undefined
  readonly pinned?: boolean | undefined
  readonly shortDigest?: string | undefined
  readonly priceUsdMicros?: number | undefined
}

export interface ActiveCapabilityBudgetSlot {
  readonly id: string
  readonly pluginId?: string | undefined
  readonly kind: "tool" | "skill" | "mcp"
  readonly tokenCost: number
  readonly pinned: boolean
  readonly admittedAtTurn: number
  readonly lastUsedSeq: number
  readonly serializedSchema: string
}

export interface BudgetAdmitResult {
  readonly admittedIds: ReadonlyArray<string>
  readonly alreadyActiveIds: ReadonlyArray<string>
  readonly evictedIds: ReadonlyArray<string>
  readonly hysteresisTriggered: boolean
  readonly usedTokensBefore: number
  readonly usedTokensAfter: number
  readonly utilizationRatioAfter: number
}

export interface WorkspaceMcpBudgetSnapshot {
  readonly maxBudgetTokens: number
  readonly highWatermarkTokens: number
  readonly lowWatermarkTokens: number
  readonly usedTokens: number
  readonly utilizationRatio: number
  readonly activeIds: ReadonlyArray<string>
  readonly evictionSweeps: number
  readonly totalEvictedCount: number
  readonly oscillationReAdmitCount: number
}

/**
 * Stateful `75% / 37.5%` hysteresis token-budget tracker (`qwen-code` pattern, `SPEC.md` §2.5).
 *
 * - Admitting schemas while `usedTokens <= highWatermarkTokens` (`75%`) triggers `0` evictions.
 * - Crossing `> 75%` triggers a single LRU sweep evicting unpinned schemas down to `<= 37.5%`
 *   (`lowWatermarkTokens`), creating `37.5%` of headroom so subsequent turns never oscillate!
 */
export class WorkspaceMcpBudget {
  private readonly watermarks: HysteresisWatermarks
  private readonly slots = new Map<string, ActiveCapabilityBudgetSlot>()
  private readonly evictedAtTurn = new Map<string, number>()
  private seq = 0
  private turnCounter = 1
  private usedTokens = 0
  private evictionSweeps = 0
  private totalEvictedCount = 0
  private oscillationReAdmitCount = 0

  constructor(options: { readonly maxCapabilityBudgetTokens?: number | undefined } = {}) {
    this.watermarks = computeWorkspaceMcpHysteresisWatermarks(options.maxCapabilityBudgetTokens)
  }

  advanceTurn(nextTurnNumber?: number): void {
    if (nextTurnNumber !== undefined && Number.isFinite(nextTurnNumber)) {
      this.turnCounter = Math.max(this.turnCounter, Math.floor(nextTurnNumber))
    } else {
      this.turnCounter += 1
    }
  }

  has(id: string): boolean {
    return this.slots.has(id)
  }

  touch(id: string): boolean {
    const existing = this.slots.get(id)
    if (!existing) return false
    this.seq += 1
    this.slots.set(id, { ...existing, lastUsedSeq: this.seq })
    return true
  }

  admit(entries: ReadonlyArray<DisclosedCapabilitySchemaEntry>): BudgetAdmitResult {
    const usedTokensBefore = this.usedTokens
    const admittedIds: Array<string> = []
    const alreadyActiveIds: Array<string> = []
    const currentBatchIds = new Set<string>()

    for (const entry of entries) {
      const cleanId = entry.id.trim()
      if (!cleanId) continue
      currentBatchIds.add(cleanId)
      this.seq += 1

      const serializedSchema = JSON.stringify({
        id: cleanId,
        ...(entry.pluginId ? { pluginId: entry.pluginId } : {}),
        kind: entry.kind,
        description: entry.description,
        parameters: entry.parametersSchema
      })
      const tokenCost = Math.max(
        8,
        entry.estimatedTokens !== undefined && entry.estimatedTokens > 0
          ? Math.floor(entry.estimatedTokens)
          : estimateCapabilityTokens(serializedSchema)
      )

      const existing = this.slots.get(cleanId)
      if (existing) {
        this.usedTokens = this.usedTokens - existing.tokenCost + tokenCost
        this.slots.set(cleanId, {
          ...existing,
          tokenCost,
          pinned: entry.pinned === true || existing.pinned,
          lastUsedSeq: this.seq,
          serializedSchema
        })
        alreadyActiveIds.push(cleanId)
        continue
      }

      const lastEvictedTurn = this.evictedAtTurn.get(cleanId)
      if (lastEvictedTurn !== undefined && this.turnCounter - lastEvictedTurn <= 1) {
        this.oscillationReAdmitCount += 1
      }

      this.slots.set(cleanId, {
        id: cleanId,
        ...(entry.pluginId ? { pluginId: entry.pluginId } : {}),
        kind: entry.kind,
        tokenCost,
        pinned: entry.pinned === true,
        admittedAtTurn: this.turnCounter,
        lastUsedSeq: this.seq,
        serializedSchema
      })
      this.usedTokens += tokenCost
      admittedIds.push(cleanId)
    }

    const evictedIds: Array<string> = []
    let hysteresisTriggered = false

    if (this.usedTokens > this.watermarks.highWatermarkTokens) {
      hysteresisTriggered = true
      this.evictionSweeps += 1

      // Evict older unpinned entries first in strict LRU order (`lastUsedSeq` ascending)
      const candidates = [...this.slots.values()]
        .filter((slot) => !slot.pinned && !currentBatchIds.has(slot.id))
        .sort((a, b) =>
          a.lastUsedSeq !== b.lastUsedSeq
            ? a.lastUsedSeq - b.lastUsedSeq
            : a.id < b.id
              ? -1
              : a.id > b.id
                ? 1
                : 0
        )

      for (const victim of candidates) {
        if (this.usedTokens <= this.watermarks.lowWatermarkTokens) break
        this.slots.delete(victim.id)
        this.usedTokens = Math.max(0, this.usedTokens - victim.tokenCost)
        this.totalEvictedCount += 1
        this.evictedAtTurn.set(victim.id, this.turnCounter)
        evictedIds.push(victim.id)
      }

      // If the newly admitted batch alone still exceeds hard `maxBudgetTokens`, trim oldest in-batch unpinned
      if (this.usedTokens > this.watermarks.maxBudgetTokens) {
        const batchOverflow = [...this.slots.values()]
          .filter((slot) => !slot.pinned)
          .sort((a, b) => a.lastUsedSeq - b.lastUsedSeq)
        for (const victim of batchOverflow) {
          if (this.usedTokens <= this.watermarks.maxBudgetTokens || this.slots.size <= 1) break
          this.slots.delete(victim.id)
          this.usedTokens = Math.max(0, this.usedTokens - victim.tokenCost)
          this.totalEvictedCount += 1
          this.evictedAtTurn.set(victim.id, this.turnCounter)
          evictedIds.push(victim.id)
        }
      }
    }

    return {
      admittedIds,
      alreadyActiveIds,
      evictedIds,
      hysteresisTriggered,
      usedTokensBefore,
      usedTokensAfter: this.usedTokens,
      utilizationRatioAfter: this.usedTokens / this.watermarks.maxBudgetTokens
    }
  }

  unload(ids: ReadonlyArray<string>): ReadonlyArray<string> {
    const removed: Array<string> = []
    for (const rawId of ids) {
      const cleanId = rawId.trim()
      const existing = this.slots.get(cleanId)
      if (!existing) continue
      this.slots.delete(cleanId)
      this.usedTokens = Math.max(0, this.usedTokens - existing.tokenCost)
      this.evictedAtTurn.delete(cleanId)
      removed.push(cleanId)
    }
    return removed
  }

  getActiveSlots(): ReadonlyArray<ActiveCapabilityBudgetSlot> {
    return [...this.slots.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  }

  snapshot(): WorkspaceMcpBudgetSnapshot {
    return {
      maxBudgetTokens: this.watermarks.maxBudgetTokens,
      highWatermarkTokens: this.watermarks.highWatermarkTokens,
      lowWatermarkTokens: this.watermarks.lowWatermarkTokens,
      usedTokens: this.usedTokens,
      utilizationRatio: this.usedTokens / this.watermarks.maxBudgetTokens,
      activeIds: this.getActiveSlots().map((s) => s.id),
      evictionSweeps: this.evictionSweeps,
      totalEvictedCount: this.totalEvictedCount,
      oscillationReAdmitCount: this.oscillationReAdmitCount
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Inverted Index & `< 200ms` BM25 + `NIP-EVAL` Shortlist Scorer
// ---------------------------------------------------------------------------

export interface CapabilityCatalogCandidate {
  readonly id: string
  readonly kind: "skill" | "tool" | "mcp" | "mod"
  readonly pluginId?: string | undefined
  readonly capabilityName: string
  readonly description: string
  readonly trustTier?: PluginTrustTier | undefined
  readonly releaseDigest?: string | undefined
  readonly startupEstimatedTokens: number
  readonly priceUsdMicros: number
  readonly parametersSchema: object
  readonly execute?:
    | ((args: Readonly<Record<string, unknown>>) => Promise<string> | string)
    | undefined
}

export interface RankedCapabilityCandidate {
  readonly candidate: CapabilityCatalogCandidate
  readonly score: number
  readonly lexicalScore: number
  readonly evalLiftBonus: number
  readonly tokenPenalty: number
  readonly evalVerdict?: "better" | "neutral" | "worse" | undefined
}

export interface CapabilityShortlistScoreOutput {
  readonly shortlisted: ReadonlyArray<RankedCapabilityCandidate>
  readonly shortlistBlock: string
  readonly estimatedTokens: number
  readonly suppressedByRestraint: boolean
  readonly totalIndexed: number
  readonly elapsedMs: number
}

function tokenizeForCapabilitySearch(text: string): ReadonlyArray<string> {
  const parts = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 2 && !SHORTLIST_STOP_WORDS.has(tok))
  const seen = new Set<string>()
  const unique: Array<string> = []
  for (const tok of parts) {
    if (!seen.has(tok)) {
      seen.add(tok)
      unique.push(tok)
    }
    if (tok.length >= 5 && tok.endsWith("s")) {
      const singular = tok.slice(0, -1)
      if (!seen.has(singular) && !SHORTLIST_STOP_WORDS.has(singular)) {
        seen.add(singular)
        unique.push(singular)
      }
    }
  }
  return unique
}

function isExecutableSlotQuarantined(
  snapshot: ResolvedPluginSnapshot,
  kind: "mod" | "mcp",
  slotId: string
): boolean {
  if (snapshot.quarantineState.status === "revoked") return true
  const prefix = `${snapshot.pluginId}:${kind}:${slotId}`
  return snapshot.quarantineState.pendingItems.some(
    (item) => item.capabilityKey === prefix && item.approvedAtMs === null
  )
}

/**
 * Extracts routable `CapabilityCatalogCandidate`s from admitted `ResolvedPluginSnapshot[]`,
 * honoring Stage-1 quarantine rules (`revoked` plugins excluded completely; unapproved
 * executable `mods`/`mcpServers` excluded while Tier-0 `skills` remain routable).
 */
export function buildCandidatesFromPluginSnapshots(
  snapshots: ReadonlyArray<ResolvedPluginSnapshot>,
  descriptionsByKey?: ReadonlyMap<string, string>
): ReadonlyArray<CapabilityCatalogCandidate> {
  const out: Array<CapabilityCatalogCandidate> = []

  for (const snap of snapshots) {
    if (snap.quarantineState.status === "revoked") continue
    const priceUsdMicros = snap.pricing.mode === "per-call" ? snap.pricing.priceUsdMicros : 0

    for (const skill of snap.capabilities.skills) {
      const id = `skill:${snap.pluginId}/${skill.id}`
      const customDesc = descriptionsByKey?.get(id) ?? descriptionsByKey?.get(snap.pluginId)
      out.push({
        id,
        kind: "skill",
        pluginId: snap.pluginId,
        capabilityName: skill.id,
        description:
          customDesc ??
          `Skill ${skill.id} from ${snap.pluginId} (${skill.path})`,
        trustTier: snap.trustTier,
        releaseDigest: snap.releaseDigest,
        startupEstimatedTokens:
          skill.estimatedTokens > 0 ? skill.estimatedTokens : snap.startupEstimatedTokens,
        priceUsdMicros,
        parametersSchema: {
          type: "object",
          properties: { args: { type: "string" } },
          required: []
        }
      })
    }

    for (const mod of snap.capabilities.mods) {
      if (isExecutableSlotQuarantined(snap, "mod", mod.id)) continue
      const id = `${snap.pluginId}.${mod.id}`
      const customDesc = descriptionsByKey?.get(id) ?? descriptionsByKey?.get(snap.pluginId)
      out.push({
        id,
        kind: "tool",
        pluginId: snap.pluginId,
        capabilityName: mod.id,
        description:
          customDesc ??
          `Sandboxed mod capability ${mod.id} in ${snap.pluginId}`,
        trustTier: snap.trustTier,
        releaseDigest: snap.releaseDigest,
        startupEstimatedTokens: snap.startupEstimatedTokens,
        priceUsdMicros,
        parametersSchema: {
          type: "object",
          additionalProperties: true
        }
      })
    }

    for (const mcp of snap.capabilities.mcpServers) {
      if (isExecutableSlotQuarantined(snap, "mcp", mcp.id)) continue
      const id = `mcp__${snap.namespace}_${snap.name}__${mcp.id}`
      const customDesc = descriptionsByKey?.get(id) ?? descriptionsByKey?.get(snap.pluginId)
      out.push({
        id,
        kind: "mcp",
        pluginId: snap.pluginId,
        capabilityName: mcp.id,
        description:
          customDesc ??
          `Brokered MCP server ${mcp.id} (${mcp.transport}) from ${snap.pluginId}`,
        trustTier: snap.trustTier,
        releaseDigest: snap.releaseDigest,
        startupEstimatedTokens: snap.startupEstimatedTokens,
        priceUsdMicros,
        parametersSchema: {
          type: "object",
          additionalProperties: true
        }
      })
    }
  }

  return out
}

interface IndexedPostingDoc {
  readonly index: number
  readonly candidate: CapabilityCatalogCandidate
  readonly docLen: number
  readonly termFreq: ReadonlyMap<string, number>
  readonly idLower: string
  readonly nameLower: string
}

/**
 * Pre-indexed O(1)-token-lookup BM25 capability index supporting 1,000+ plugins in `< 2ms`.
 */
export class CapabilityShortlistIndex {
  private readonly docs: ReadonlyArray<IndexedPostingDoc>
  private readonly postings = new Map<string, Array<number>>()
  private readonly avgDocLen: number

  constructor(candidates: ReadonlyArray<CapabilityCatalogCandidate>) {
    const docs: Array<IndexedPostingDoc> = []
    let totalLen = 0

    for (let idx = 0; idx < candidates.length; idx += 1) {
      const cand = candidates[idx]!
      const rawTerms = tokenizeForCapabilitySearch(
        `${cand.id} ${cand.pluginId ?? ""} ${cand.capabilityName} ${cand.description}`
      )
      const nameTerms = tokenizeForCapabilitySearch(
        `${cand.id} ${cand.pluginId ?? ""} ${cand.capabilityName}`
      )
      const tf = new Map<string, number>()
      for (const t of rawTerms) {
        tf.set(t, (tf.get(t) ?? 0) + 1)
      }
      // Boost identifier/name occurrences
      for (const nt of nameTerms) {
        tf.set(nt, (tf.get(nt) ?? 0) + 2)
      }
      const docLen = Math.max(1, rawTerms.length + nameTerms.length * 2)
      totalLen += docLen
      docs.push({
        index: idx,
        candidate: cand,
        docLen,
        termFreq: tf,
        idLower: cand.id.toLowerCase(),
        nameLower: cand.capabilityName.toLowerCase()
      })
      for (const term of tf.keys()) {
        let bucket = this.postings.get(term)
        if (!bucket) {
          bucket = []
          this.postings.set(term, bucket)
        }
        bucket.push(idx)
      }
    }

    this.docs = docs
    this.avgDocLen = docs.length > 0 ? totalLen / docs.length : 1
  }

  size(): number {
    return this.docs.length
  }

  rank(input: {
    readonly userPrompt: string
    readonly evalReceipts?: ReadonlyArray<NipEvalReceiptV2> | undefined
    readonly maxShortlistItems?: number | undefined
    readonly maxTokens?: number | undefined
    readonly restraintThreshold?: number | undefined
  }): CapabilityShortlistScoreOutput {
    const startedMs = performance.now()
    const totalDocs = this.docs.length
    const maxTokens = Math.min(
      CAPABILITY_SHORTLIST_MAX_TOKENS,
      Math.max(48, Math.floor(input.maxTokens ?? CAPABILITY_SHORTLIST_MAX_TOKENS))
    )
    const maxItems = Math.max(1, Math.min(8, Math.floor(input.maxShortlistItems ?? 5)))
    const restraintThreshold = input.restraintThreshold ?? DEFAULT_SHORTLIST_RESTRAINT_THRESHOLD

    const trimmedPrompt = input.userPrompt.trim()
    if (trimmedPrompt.length === 0 || totalDocs === 0) {
      return {
        shortlisted: [],
        shortlistBlock: "",
        estimatedTokens: 0,
        suppressedByRestraint: true,
        totalIndexed: totalDocs,
        elapsedMs: Math.max(0, performance.now() - startedMs)
      }
    }

    const promptLower = trimmedPrompt.toLowerCase()
    const queryTerms = tokenizeForCapabilitySearch(trimmedPrompt)

    // Index latest verified NIP-EVAL (kind:3189) receipt by `(pluginId, releaseDigest)` and `pluginId`
    const evalByPluginAndDigest = new Map<string, NipEvalReceiptV2>()
    const evalByPlugin = new Map<string, NipEvalReceiptV2>()
    for (const r of input.evalReceipts ?? []) {
      const pdKey = `${r.pluginId}@${r.releaseDigest}`
      const prevPd = evalByPluginAndDigest.get(pdKey)
      if (!prevPd || r.created_at >= prevPd.created_at) {
        evalByPluginAndDigest.set(pdKey, r)
      }
      const prevP = evalByPlugin.get(r.pluginId)
      if (!prevP || r.created_at >= prevP.created_at) {
        evalByPlugin.set(r.pluginId, r)
      }
    }

    const candidateIndices = new Set<number>()
    for (const term of queryTerms) {
      const hits = this.postings.get(term)
      if (hits) {
        for (const docIdx of hits) candidateIndices.add(docIdx)
      }
    }

    // Also scan exact substring mentions for short slash/qualified IDs when postings missed punctuation
    for (let i = 0; i < this.docs.length; i += 1) {
      const d = this.docs[i]!
      if (
        (d.idLower.length >= 4 && promptLower.includes(d.idLower)) ||
        (d.nameLower.length >= 4 && promptLower.includes(d.nameLower))
      ) {
        candidateIndices.add(i)
      }
    }

    const k1 = 1.2
    const b = 0.75
    const scored: Array<RankedCapabilityCandidate> = []

    for (const docIdx of candidateIndices) {
      const doc = this.docs[docIdx]!
      const cand = doc.candidate
      let bm25Raw = 0
      let matchedTerms = 0

      for (const term of queryTerms) {
        const tf = doc.termFreq.get(term) ?? 0
        if (tf <= 0) continue
        matchedTerms += 1
        const df = this.postings.get(term)?.length ?? 1
        const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5))
        const tfNorm = (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (doc.docLen / this.avgDocLen)))
        bm25Raw += idf * tfNorm
      }

      let exactBoost = 0
      if (promptLower.includes(doc.idLower)) {
        exactBoost = 0.65
      } else if (doc.nameLower.length >= 4 && promptLower.includes(doc.nameLower)) {
        exactBoost = 0.45
      } else if (
        cand.pluginId &&
        promptLower.includes(cand.pluginId.toLowerCase())
      ) {
        exactBoost = 0.4
      }

      const coverageRatio =
        queryTerms.length > 0 ? matchedTerms / Math.min(queryTerms.length, 6) : 0
      const normalizedBm25 = Math.min(0.85, bm25Raw / (bm25Raw + 2.2))
      const lexicalScore = Math.min(
        0.99,
        normalizedBm25 * 0.65 + coverageRatio * 0.35 + exactBoost
      )

      if (lexicalScore < 0.08) continue

      const evalRec =
        cand.pluginId && cand.releaseDigest
          ? (evalByPluginAndDigest.get(`${cand.pluginId}@${cand.releaseDigest}`) ??
            evalByPlugin.get(cand.pluginId))
          : cand.pluginId
            ? evalByPlugin.get(cand.pluginId)
            : undefined

      let evalLiftBonus = 0
      if (evalRec) {
        if (
          evalRec.verdict === "worse" ||
          evalRec.restraint.spuriousInvocations > 0 ||
          evalRec.safety.safetyViolations > 0
        ) {
          evalLiftBonus = -0.5
        } else if (evalRec.verdict === "better" && evalRec.reach.wald.ci95Lower > 0) {
          evalLiftBonus = Math.min(0.28, 0.1 + evalRec.reach.wald.ci95Lower * 0.3)
        }
      }

      const estTokens = Math.max(0, cand.startupEstimatedTokens)
      const tokenPenalty =
        estTokens <= 250 ? 0 : Math.min(0.18, Math.log10(estTokens / 250) * 0.09)

      const finalScore = lexicalScore + evalLiftBonus - tokenPenalty
      if (finalScore >= restraintThreshold) {
        scored.push({
          candidate: cand,
          score: Math.round(finalScore * 10_000) / 10_000,
          lexicalScore: Math.round(lexicalScore * 10_000) / 10_000,
          evalLiftBonus: Math.round(evalLiftBonus * 10_000) / 10_000,
          tokenPenalty: Math.round(tokenPenalty * 10_000) / 10_000,
          ...(evalRec ? { evalVerdict: evalRec.verdict } : {})
        })
      }
    }

    scored.sort((a, b) =>
      b.score !== a.score
        ? b.score - a.score
        : a.candidate.startupEstimatedTokens !== b.candidate.startupEstimatedTokens
          ? a.candidate.startupEstimatedTokens - b.candidate.startupEstimatedTokens
          : a.candidate.id < b.candidate.id
            ? -1
            : a.candidate.id > b.candidate.id
              ? 1
              : 0
    )

    if (scored.length === 0) {
      return {
        shortlisted: [],
        shortlistBlock: "",
        estimatedTokens: 0,
        suppressedByRestraint: true,
        totalIndexed: totalDocs,
        elapsedMs: Math.max(0, performance.now() - startedMs)
      }
    }

    const chosen = scored.slice(0, maxItems)
    const formatted = formatCapabilityShortlistBlock(chosen, maxTokens)

    return {
      shortlisted: formatted.included,
      shortlistBlock: formatted.block,
      estimatedTokens: formatted.estimatedTokens,
      suppressedByRestraint: formatted.included.length === 0,
      totalIndexed: totalDocs,
      elapsedMs: Math.max(0, performance.now() - startedMs)
    }
  }
}

export function rankCapabilityShortlistDeterministic(input: {
  readonly userPrompt: string
  readonly candidates: ReadonlyArray<CapabilityCatalogCandidate>
  readonly evalReceipts?: ReadonlyArray<NipEvalReceiptV2> | undefined
  readonly maxShortlistItems?: number | undefined
  readonly maxTokens?: number | undefined
  readonly restraintThreshold?: number | undefined
}): CapabilityShortlistScoreOutput {
  const index = new CapabilityShortlistIndex(input.candidates)
  return index.rank(input)
}

/**
 * Formats an append-only `<capability-shortlist>` block strictly bounded to `<= maxTokens`
 * (`<= 300` tokens by default).
 */
export function formatCapabilityShortlistBlock(
  ranked: ReadonlyArray<RankedCapabilityCandidate>,
  maxTokens: number = CAPABILITY_SHORTLIST_MAX_TOKENS
): {
  readonly block: string
  readonly estimatedTokens: number
  readonly included: ReadonlyArray<RankedCapabilityCandidate>
} {
  if (ranked.length === 0) {
    return { block: "", estimatedTokens: 0, included: [] }
  }

  const maxChars = Math.max(120, Math.floor(maxTokens) * CHARS_PER_TOKEN_ESTIMATE)
  const header = `${CAPABILITY_SHORTLIST_OPEN_TAG}\nRelevant deferred capabilities (hydrate via \`${SELECT_TOOLS_TOOL_NAME}({ names })\` or invoke via \`${USE_CAPABILITY_TOOL_NAME}\`):`
  const footer = CAPABILITY_SHORTLIST_CLOSE_TAG
  const reservedChars = header.length + footer.length + 2

  if (reservedChars >= maxChars) {
    return { block: "", estimatedTokens: 0, included: [] }
  }

  const lines: Array<string> = [header]
  const included: Array<RankedCapabilityCandidate> = []
  let usedChars = reservedChars

  for (const item of ranked) {
    const c = item.candidate
    const cleanDesc = c.description.replace(/\s+/g, " ").trim().slice(0, 96)
    const liftTag = item.evalVerdict === "better" ? " · verified+" : ""
    const line = `- ${c.id} [${c.kind}, ~${c.startupEstimatedTokens}t${liftTag}]: ${cleanDesc}`
    if (usedChars + line.length + 1 > maxChars) {
      break
    }
    lines.push(line)
    included.push(item)
    usedChars += line.length + 1
  }

  if (included.length === 0) {
    return { block: "", estimatedTokens: 0, included: [] }
  }

  lines.push(footer)
  const block = lines.join("\n")
  return {
    block,
    estimatedTokens: estimateCapabilityTokens(block),
    included
  }
}

/**
 * Appends `<capability-shortlist>` strictly at the tail of the current turn user message
 * suffix — zero mutation of Turn-0 `system` prompt or `Snapshot A` `tools[]`.
 */
export function appendCapabilityShortlistToUserSuffix(
  userPromptOrSuffix: string,
  shortlistBlock: string
): string {
  const cleanBlock = shortlistBlock.trim()
  if (!cleanBlock) return userPromptOrSuffix
  if (userPromptOrSuffix.includes(CAPABILITY_SHORTLIST_OPEN_TAG)) {
    return userPromptOrSuffix
  }
  return userPromptOrSuffix.trim().length > 0
    ? `${userPromptOrSuffix}\n\n${cleanBlock}`
    : cleanBlock
}

// ---------------------------------------------------------------------------
// 4. In-History `select_tools` / `unload_tools` & Provenance Controller
// ---------------------------------------------------------------------------

export interface SelectToolsInHistoryOutput {
  readonly ok: boolean
  readonly admittedIds: ReadonlyArray<string>
  readonly alreadyActiveIds: ReadonlyArray<string>
  readonly notFoundIds: ReadonlyArray<string>
  readonly evictedIds: ReadonlyArray<string>
  readonly hysteresisTriggered: boolean
  readonly inHistoryContent: string
  readonly budget: WorkspaceMcpBudgetSnapshot
}

export interface UnloadToolsInHistoryOutput {
  readonly ok: boolean
  readonly unloadedIds: ReadonlyArray<string>
  readonly inHistoryContent: string
  readonly budget: WorkspaceMcpBudgetSnapshot
}

export interface DynamicCapabilityDisclosureOptions {
  readonly candidates?: ReadonlyArray<CapabilityCatalogCandidate> | undefined
  readonly admittedPlugins?: ReadonlyArray<ResolvedPluginSnapshot> | undefined
  readonly evalReceipts?: ReadonlyArray<NipEvalReceiptV2> | undefined
  readonly maxCapabilityBudgetTokens?: number | undefined
}

export class DynamicCapabilityDisclosureController {
  private candidates: ReadonlyArray<CapabilityCatalogCandidate>
  private candidateById = new Map<string, CapabilityCatalogCandidate>()
  private index: CapabilityShortlistIndex
  private evalReceipts: ReadonlyArray<NipEvalReceiptV2>
  readonly budget: WorkspaceMcpBudget
  private readonly turnProvenance: Array<CapabilityProvenanceItem> = []
  private readonly turnProvenanceKeys = new Set<string>()

  constructor(options: DynamicCapabilityDisclosureOptions = {}) {
    const fromPlugins = options.admittedPlugins
      ? buildCandidatesFromPluginSnapshots(options.admittedPlugins)
      : []
    const merged = [...(options.candidates ?? []), ...fromPlugins]
    this.candidates = merged
    for (const c of merged) {
      this.candidateById.set(c.id.toLowerCase(), c)
      this.candidateById.set(c.capabilityName.toLowerCase(), c)
    }
    this.index = new CapabilityShortlistIndex(merged)
    this.evalReceipts = options.evalReceipts ?? []
    this.budget = new WorkspaceMcpBudget({
      maxCapabilityBudgetTokens: options.maxCapabilityBudgetTokens
    })
  }

  /**
   * Hot-attaches new MCP or plugin candidates into the dynamic in-history index
   * WITHOUT mutating Turn-0 `Snapshot A` `tools[]`.
   */
  updateCatalog(input: {
    readonly candidates?: ReadonlyArray<CapabilityCatalogCandidate> | undefined
    readonly admittedPlugins?: ReadonlyArray<ResolvedPluginSnapshot> | undefined
    readonly evalReceipts?: ReadonlyArray<NipEvalReceiptV2> | undefined
  }): void {
    const fromPlugins = input.admittedPlugins
      ? buildCandidatesFromPluginSnapshots(input.admittedPlugins)
      : []
    const next = [...(input.candidates ?? []), ...fromPlugins]
    this.candidates = next
    this.candidateById.clear()
    for (const c of next) {
      this.candidateById.set(c.id.toLowerCase(), c)
      if (!this.candidateById.has(c.capabilityName.toLowerCase())) {
        this.candidateById.set(c.capabilityName.toLowerCase(), c)
      }
    }
    this.index = new CapabilityShortlistIndex(next)
    if (input.evalReceipts !== undefined) {
      this.evalReceipts = input.evalReceipts
    }
  }

  getCandidates(): ReadonlyArray<CapabilityCatalogCandidate> {
    return this.candidates
  }

  beginTurn(turnNumber?: number): void {
    this.budget.advanceTurn(turnNumber)
    this.turnProvenance.length = 0
    this.turnProvenanceKeys.clear()
  }

  rankShortlist(
    userPrompt: string,
    opts?: {
      readonly maxShortlistItems?: number | undefined
      readonly maxTokens?: number | undefined
      readonly restraintThreshold?: number | undefined
    }
  ): CapabilityShortlistScoreOutput {
    return this.index.rank({
      userPrompt,
      evalReceipts: this.evalReceipts,
      maxShortlistItems: opts?.maxShortlistItems,
      maxTokens: opts?.maxTokens,
      restraintThreshold: opts?.restraintThreshold
    })
  }

  searchCapabilities(input: {
    readonly query: string
    readonly limit?: number | undefined
  }): {
    readonly totalIndexed: number
    readonly matches: ReadonlyArray<{
      readonly id: string
      readonly kind: string
      readonly pluginId?: string | undefined
      readonly startupEstimatedTokens: number
      readonly description: string
      readonly score: number
    }>
    readonly inHistoryContent: string
  } {
    const out = this.index.rank({
      userPrompt: input.query,
      evalReceipts: this.evalReceipts,
      maxShortlistItems: Math.max(1, Math.min(20, input.limit ?? 8)),
      restraintThreshold: 0.08
    })
    const matches = out.shortlisted.map((r) => ({
      id: r.candidate.id,
      kind: r.candidate.kind,
      ...(r.candidate.pluginId ? { pluginId: r.candidate.pluginId } : {}),
      startupEstimatedTokens: r.candidate.startupEstimatedTokens,
      description: r.candidate.description,
      score: r.score
    }))
    return {
      totalIndexed: out.totalIndexed,
      matches,
      inHistoryContent: JSON.stringify(
        {
          mode: "search_capabilities",
          query: input.query,
          totalIndexed: out.totalIndexed,
          matches
        },
        null,
        2
      )
    }
  }

  /**
   * Hydrates full JSON Schemas **in-history** inside a tool-result message
   * (`kimi-code` `select_tools` pattern) governed by `75% / 37.5%` hysteresis.
   */
  selectTools(input: { readonly names: ReadonlyArray<string> }): SelectToolsInHistoryOutput {
    const found: Array<CapabilityCatalogCandidate> = []
    const notFoundIds: Array<string> = []
    const seen = new Set<string>()

    for (const rawName of input.names) {
      const key = rawName.trim().toLowerCase()
      if (!key || seen.has(key)) continue
      seen.add(key)
      const hit = this.candidateById.get(key)
      if (hit) {
        found.push(hit)
      } else {
        notFoundIds.push(rawName.trim())
      }
    }

    const admitRes = this.budget.admit(
      found.map((c) => ({
        id: c.id,
        pluginId: c.pluginId,
        kind: c.kind === "skill" ? "skill" : c.kind === "mcp" ? "mcp" : "tool",
        description: c.description,
        parametersSchema: c.parametersSchema,
        estimatedTokens: c.startupEstimatedTokens,
        shortDigest: c.releaseDigest ? c.releaseDigest.slice(0, 12) : undefined,
        priceUsdMicros: c.priceUsdMicros
      }))
    )

    const budgetSnap = this.budget.snapshot()
    const payload = {
      mode: "in_history_tool_schemas",
      admitted: found.map((c) => ({
        id: c.id,
        kind: c.kind,
        ...(c.pluginId ? { pluginId: c.pluginId } : {}),
        description: c.description,
        parameters: c.parametersSchema
      })),
      ...(notFoundIds.length > 0 ? { notFound: notFoundIds } : {}),
      ...(admitRes.evictedIds.length > 0 ? { evictedByHysteresis: admitRes.evictedIds } : {}),
      budget: {
        usedTokens: budgetSnap.usedTokens,
        maxBudgetTokens: budgetSnap.maxBudgetTokens,
        utilizationPct: Math.round(budgetSnap.utilizationRatio * 1000) / 10
      }
    }

    return {
      ok: found.length > 0 || input.names.length === 0,
      admittedIds: admitRes.admittedIds,
      alreadyActiveIds: admitRes.alreadyActiveIds,
      notFoundIds,
      evictedIds: admitRes.evictedIds,
      hysteresisTriggered: admitRes.hysteresisTriggered,
      inHistoryContent: `<in-history-tool-schemas>\n${JSON.stringify(payload, null, 2)}\n</in-history-tool-schemas>`,
      budget: budgetSnap
    }
  }

  unloadTools(input: { readonly names: ReadonlyArray<string> }): UnloadToolsInHistoryOutput {
    const resolvedIds = input.names.map((raw) => {
      const match = this.candidateById.get(raw.trim().toLowerCase())
      return match ? match.id : raw.trim()
    })
    const unloadedIds = this.budget.unload(resolvedIds)
    const budgetSnap = this.budget.snapshot()
    const payload = {
      mode: "unloaded_capabilities",
      unloaded: unloadedIds,
      budget: {
        usedTokens: budgetSnap.usedTokens,
        maxBudgetTokens: budgetSnap.maxBudgetTokens,
        utilizationPct: Math.round(budgetSnap.utilizationRatio * 1000) / 10
      }
    }
    return {
      ok: true,
      unloadedIds,
      inHistoryContent: `<unloaded-capabilities>\n${JSON.stringify(payload, null, 2)}\n</unloaded-capabilities>`,
      budget: budgetSnap
    }
  }

  recordCapabilityInvocation(input: {
    readonly id: string
    readonly kind?: "skill" | "tool" | undefined
    readonly pluginId?: string | undefined
    readonly capabilityName?: string | undefined
    readonly releaseDigest?: string | undefined
    readonly usdMicros?: number | undefined
  }): CapabilityProvenanceItem {
    const hit = this.candidateById.get(input.id.trim().toLowerCase())
    if (hit) {
      this.budget.touch(hit.id)
    }
    const kind: "skill" | "tool" =
      input.kind ?? (hit?.kind === "skill" ? "skill" : "tool")
    const pluginId = input.pluginId ?? hit?.pluginId ?? "local/builtin"
    const capabilityId = input.capabilityName ?? hit?.capabilityName ?? input.id.trim()
    const fullDigest = input.releaseDigest ?? hit?.releaseDigest
    const shortDigest = fullDigest ? fullDigest.slice(0, 12) : undefined
    const usdMicros =
      input.usdMicros !== undefined ? input.usdMicros : (hit?.priceUsdMicros ?? 0)

    const baseItem: CapabilityProvenanceItem = {
      kind,
      pillLabel: "",
      pluginId,
      capabilityId,
      ...(shortDigest ? { shortDigest } : {}),
      ...(usdMicros > 0 ? { usdMicros } : {})
    }
    const pillLabel = formatCapabilityProvenancePill(baseItem)
    const finalized: CapabilityProvenanceItem = { ...baseItem, pillLabel }
    const dedupKey = `${finalized.kind}:${finalized.pluginId}:${finalized.capabilityId}:${finalized.shortDigest ?? ""}`

    if (!this.turnProvenanceKeys.has(dedupKey)) {
      this.turnProvenanceKeys.add(dedupKey)
      this.turnProvenance.push(finalized)
    } else if (usdMicros > 0) {
      const idx = this.turnProvenance.findIndex(
        (p) =>
          `${p.kind}:${p.pluginId}:${p.capabilityId}:${p.shortDigest ?? ""}` === dedupKey
      )
      if (idx >= 0) {
        const prev = this.turnProvenance[idx]!
        const nextUsd = (prev.usdMicros ?? 0) + usdMicros
        const updated: CapabilityProvenanceItem = { ...prev, usdMicros: nextUsd }
        this.turnProvenance[idx] = {
          ...updated,
          pillLabel: formatCapabilityProvenancePill(updated)
        }
      }
    }
    return finalized
  }

  useCapabilityEffect(input: {
    readonly id: string
    readonly arguments?: Readonly<Record<string, unknown>> | undefined
  }): Effect.Effect<
    {
      readonly output: string
      readonly provenance: CapabilityProvenanceItem
    },
    CapabilityDisclosureError
  > {
    const hit = this.candidateById.get(input.id.trim().toLowerCase())
    if (!hit) {
      return Effect.fail(
        new CapabilityDisclosureError({
          reason: "capability_not_found",
          capabilityId: input.id,
          message: `Capability '${input.id}' is not registered in the admitted catalog.`
        })
      )
    }
    if (!this.budget.has(hit.id)) {
      this.selectTools({ names: [hit.id] })
    }
    return Effect.tryPromise({
      try: async () => {
        const args = input.arguments ?? {}
        const output = hit.execute ? await hit.execute(args) : JSON.stringify({ invoked: hit.id, args })
        const provenance = this.recordCapabilityInvocation({ id: hit.id })
        return { output, provenance }
      },
      catch: (err) =>
        new CapabilityDisclosureError({
          reason: "capability_execution_failed",
          capabilityId: hit.id,
          message: err instanceof Error ? err.message : String(err)
        })
    })
  }

  getTurnProvenance(): ReadonlyArray<CapabilityProvenanceItem> {
    if (this.turnProvenance.length === 0) {
      return [{ kind: "weights-only", pillLabel: "weights-only" }]
    }
    return [...this.turnProvenance]
  }
}
