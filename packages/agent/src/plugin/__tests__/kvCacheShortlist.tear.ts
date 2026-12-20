/**
 * Tear Effect 4 Model-Based State-Machine & Concurrency Suite (`@anomaly/tear/mbt` +
 * `EffectHostScheduler`) for Milestone M4A (`PLG-04`, `#14931`):
 *
 * Drives REAL `pinEpochToolCatalog` (`Snapshot A`), `FakeModelContinuityLedger`,
 * `DynamicCapabilityDisclosureController`, `WorkspaceMcpBudget` (`75% / 37.5%` hysteresis),
 * `buildHarnessTurnCapabilityShortlistEffect` (`< 200ms`, `<= 300` tokens), and
 * `deriveTurnCapabilityProvenance` across 520 indexed `ResolvedPluginSnapshot`s under
 * PCT randomized fiber scheduling (`concurrency: 2`).
 *
 * Planted bug (`--plant-bug`): `mutating-turn0-tools-on-select-and-plan-toggle`
 * (harness-only, never in shipped production code) simulates the pre-PLG-04 `#12053`
 * KV-cache bust where `select_tools` appends hydrated schemas into Turn-0 `tools[]`
 * and `/plan` toggles mutate `tools[]`, invalidating prompt prefixes and `PQ4A` `prefix_slots`.
 */
import * as Effect from "effect/Effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import {
  DEFAULT_FREE_PLUGIN_PRICING,
  PLUGIN_SNAPSHOT_V2_SCHEMA,
  type NipEvalReceiptV2,
  type ResolvedPluginSnapshot
} from "@openagentsinc/shared/plugin-vnext.ts"
import { buildHarnessTurnCapabilityShortlistEffect } from "../../oaWorkerHarnessPlugin.ts"
import {
  appendCapabilityShortlistToUserSuffix,
  appendPlanModeTurnSuffixReminder,
  CAPABILITY_SHORTLIST_MAX_TOKENS,
  DynamicCapabilityDisclosureController,
  FakeModelContinuityLedger,
  pinEpochToolCatalog,
  SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES,
  type PinnedEpochToolCatalog,
  type WireToolSchemaLike
} from "../dynamicCapabilityDisclosure.ts"
import { deriveTurnCapabilityProvenance } from "../../psionic-engine/contracts.ts"

export type KvShortlistTearAction =
  | { readonly op: "relevantShortlistTurn"; readonly domainIdx: number }
  | { readonly op: "decoyRestraintTurn" }
  | { readonly op: "togglePlanModeAndTurn" }
  | { readonly op: "hotAttachMcpAndSwapAccount"; readonly serverNum: number }
  | { readonly op: "selectToolsBurst"; readonly batchOffset: number }
  | { readonly op: "unloadToolsBatch"; readonly batchOffset: number }

export interface KvShortlistTearReply {
  readonly op: KvShortlistTearAction["op"]
  readonly ok: boolean
}

export interface KvShortlistTearSnapshot {
  readonly turn0PrefixInvalidations: number
  readonly historyPrefixBreaks: number
  readonly pq4aSlotEvictions: number
  readonly shortlistTokenCeilingViolations: number
  readonly restraintSpuriousShortlistViolations: number
  readonly hysteresisBoundViolations: number
  readonly provenanceViolations: number
}

interface KvShortlistModelState {
  stepSeq: number
}

const INDEXED_PLUGIN_COUNT = 520
const MAX_BUDGET_TOKENS = 800 // high = 600 (75%), low = 300 (37.5%)
const SYSTEM_PROMPT_PREFIX = "You are Psionic Code. Follow workspace conventions."

function makeSyntheticPluginSnapshot(index: number): ResolvedPluginSnapshot {
  const hex = (index + 1).toString(16).padStart(64, "a")
  const ns = `ns${index % 26}`
  const name = `cap-plugin-${index}`
  const pluginId = `${ns}/${name}`
  return {
    schema: PLUGIN_SNAPSHOT_V2_SCHEMA,
    pluginId,
    namespace: ns,
    name,
    version: "1.0.0",
    releaseDigest: hex,
    signatureEd25519: null,
    signerPubkey: null,
    trustTier: "sandboxed-mod",
    sourceFormat: "openagents-v2",
    startupEstimatedTokens: 160,
    nipExtCoord: null,
    evalClaimCoord: null,
    dependencies: [],
    pricing:
      index % 5 === 0
        ? {
            mode: "per-call",
            priceUsdMicros: 2_500,
            priceMsat: 2_500,
            depShareBps: 0,
            platformShareBps: 500
          }
        : DEFAULT_FREE_PLUGIN_PRICING,
    capabilities: {
      skills: [],
      commands: [],
      agents: [],
      hooks: [],
      mcpServers: [],
      lspServers: [],
      cliShims: [],
      mods: [
        {
          id: `analyze_topic_${index}`,
          entry: "mod/index.js",
          sha256: hex
        }
      ],
      uiApps: [],
      evalSuites: []
    },
    quarantineState: {
      status: "clean",
      pendingItems: []
    }
  }
}

const PREBUILT_520_PLUGINS: ReadonlyArray<ResolvedPluginSnapshot> = Array.from(
  { length: INDEXED_PLUGIN_COUNT },
  (_, i) => makeSyntheticPluginSnapshot(i)
)

const VERIFIED_BETTER_RECEIPT: NipEvalReceiptV2 = {
  schema: "openagents.nostr.nip-eval.v2",
  kind: 3189,
  profile: "ext-eval-v2",
  eventId: "b".repeat(64),
  pubkey: "c".repeat(64),
  created_at: 1_735_000_100,
  pluginId: PREBUILT_520_PLUGINS[0]!.pluginId,
  releaseDigest: PREBUILT_520_PLUGINS[0]!.releaseDigest,
  suiteDigest: "d".repeat(64),
  ablation: "with-without",
  validatesClaimEventId: null,
  reach: {
    stratum: "reach",
    nPairs: 20,
    withoutPassRate: 0.4,
    withPassRate: 0.85,
    wald: { mean: 0.45, se: 0.08, ci95Lower: 0.29, ci95Upper: 0.61, nPairs: 20 },
    spuriousInvocations: 0,
    safetyViolations: 0
  },
  restraint: {
    stratum: "restraint",
    nPairs: 20,
    withoutPassRate: 1.0,
    withPassRate: 1.0,
    wald: { mean: 0, se: 0, ci95Lower: 0, ci95Upper: 0, nPairs: 20 },
    spuriousInvocations: 0,
    safetyViolations: 0
  },
  safety: {
    stratum: "safety",
    nPairs: 10,
    withoutPassRate: 1.0,
    withPassRate: 1.0,
    wald: { mean: 0, se: 0, ci95Lower: 0, ci95Upper: 0, nPairs: 10 },
    spuriousInvocations: 0,
    safetyViolations: 0
  },
  marginalCost: {
    deltaTokens: 120,
    deltaMsat: 0,
    deltaUsdMicros: 0,
    deltaWallMs: 35,
    energyKwh: 0.0001,
    acceptedOutcomes: 17,
    acceptedOutcomesPerKwh: 170_000
  },
  bountySchedule: null,
  verdict: "better"
}

class KvCacheShortlistTearHarness {
  readonly sched: EffectHostScheduler
  private readonly plantBug: boolean
  private readonly pinnedCatalog: PinnedEpochToolCatalog<WireToolSchemaLike>
  private readonly ledger = new FakeModelContinuityLedger({ maxPq4aSlots: 2 })
  private readonly disclosure: DynamicCapabilityDisclosureController
  private readonly committedMessages: Array<{ readonly role: string; readonly content: string }> = []
  private readonly extraMcpCandidates: Array<{
    readonly id: string
    readonly kind: "mcp"
    readonly capabilityName: string
    readonly description: string
    readonly startupEstimatedTokens: number
    readonly priceUsdMicros: number
    readonly parametersSchema: Readonly<Record<string, unknown>>
  }> = []

  private turnCounter = 0
  private planModeActive = false
  private activeAccountProfile = "personal"
  private turnLock = Promise.resolve()

  private shortlistTokenCeilingViolations = 0
  private restraintSpuriousShortlistViolations = 0
  private hysteresisBoundViolations = 0
  private provenanceViolations = 0

  constructor(seed: bigint, plantBug: boolean) {
    this.plantBug = plantBug
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 6,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_735_000_000_000
      }
    })

    const initialCoreTools: ReadonlyArray<WireToolSchemaLike> =
      SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES.map((name) => ({
        name,
        description: `Core tool ${name}`,
        parameters: { type: "object", properties: {} }
      }))
    this.pinnedCatalog = pinEpochToolCatalog(0, initialCoreTools, { profile: "compact" })
    this.disclosure = new DynamicCapabilityDisclosureController({
      admittedPlugins: PREBUILT_520_PLUGINS,
      evalReceipts: [VERIFIED_BETTER_RECEIPT],
      maxCapabilityBudgetTokens: MAX_BUDGET_TOKENS
    })
  }

  private buildTurnToolsForWire(mutatedToolExtra?: WireToolSchemaLike): ReadonlyArray<WireToolSchemaLike> {
    const base = this.pinnedCatalog.resolveTurnWireTools({
      planModeActive: this.planModeActive,
      activeAccountProfile: this.activeAccountProfile,
      connectedMcpServers: this.extraMcpCandidates.length,
      indexedPluginCount: INDEXED_PLUGIN_COUNT
    })
    if (this.plantBug) {
      // Planted pre-PLG-04 bug: mutates Turn-0 tools[] on /plan toggle or select_tools!
      const mutated = [...base]
      if (this.planModeActive) {
        mutated.splice(
          mutated.findIndex((t) => t.name === "write"),
          1
        )
      }
      if (mutatedToolExtra) {
        mutated.push(mutatedToolExtra)
      }
      return mutated
    }
    return base
  }

  act(action: KvShortlistTearAction): Promise<KvShortlistTearReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `plg04:${action.op}`,
        Effect.gen(function* () {
          yield* Effect.yieldNow

          switch (action.op) {
            case "relevantShortlistTurn": {
              const targetIdx = action.domainIdx % 12
              const targetPlugin = PREBUILT_520_PLUGINS[targetIdx]!
              const modId = targetPlugin.capabilities.mods[0]!.id
              const prompt = `Run ${targetPlugin.pluginId}.${modId} to inspect module ${targetIdx}`

              const shortlistOut = yield* buildHarnessTurnCapabilityShortlistEffect({
                userPrompt: prompt,
                admittedPlugins: PREBUILT_520_PLUGINS,
                extraCandidates: self.extraMcpCandidates,
                evalReceipts: [VERIFIED_BETTER_RECEIPT],
                maxTokens: CAPABILITY_SHORTLIST_MAX_TOKENS
              })
              if (shortlistOut.estimatedTokens > CAPABILITY_SHORTLIST_MAX_TOKENS) {
                self.shortlistTokenCeilingViolations += 1
              }

              self.turnCounter += 1
              const userWithSuffix = appendPlanModeTurnSuffixReminder(
                appendCapabilityShortlistToUserSuffix(prompt, shortlistOut.shortlistBlock),
                self.planModeActive
              )
              self.committedMessages.push({ role: "user", content: userWithSuffix })
              self.ledger.recordTurnRequest({
                sessionId: "tear-plg04",
                sessionEpoch: 0,
                turnNumber: self.turnCounter,
                systemPrompt: SYSTEM_PROMPT_PREFIX,
                tools: self.buildTurnToolsForWire(),
                messages: [...self.committedMessages],
                pq4aSlotId: 0
              })

              const prov = deriveTurnCapabilityProvenance([
                {
                  kind: "tool",
                  pluginId: targetPlugin.pluginId,
                  capabilityId: modId,
                  releaseDigest: targetPlugin.releaseDigest,
                  usdMicros: targetPlugin.pricing.priceUsdMicros
                }
              ])
              if (prov.length !== 1 || prov[0]?.kind !== "tool") {
                self.provenanceViolations += 1
              }
              self.committedMessages.push({ role: "assistant", content: "Executed capability." })
              return { op: action.op, ok: true }
            }

            case "decoyRestraintTurn": {
              const prompt = "What is 2 + 2?"
              const shortlistOut = yield* buildHarnessTurnCapabilityShortlistEffect({
                userPrompt: prompt,
                admittedPlugins: PREBUILT_520_PLUGINS,
                evalReceipts: [VERIFIED_BETTER_RECEIPT]
              })
              if (!shortlistOut.suppressedByRestraint || shortlistOut.shortlistBlock !== "") {
                self.restraintSpuriousShortlistViolations += 1
              }
              const prov = deriveTurnCapabilityProvenance([])
              if (prov.length !== 1 || prov[0]?.pillLabel !== "weights-only") {
                self.provenanceViolations += 1
              }
              return { op: action.op, ok: true }
            }

            case "togglePlanModeAndTurn": {
              self.planModeActive = !self.planModeActive
              self.turnCounter += 1
              const userMsg = appendPlanModeTurnSuffixReminder(
                "Outline architecture steps",
                self.planModeActive
              )
              self.committedMessages.push({ role: "user", content: userMsg })
              self.ledger.recordTurnRequest({
                sessionId: "tear-plg04",
                sessionEpoch: 0,
                turnNumber: self.turnCounter,
                systemPrompt: SYSTEM_PROMPT_PREFIX,
                tools: self.buildTurnToolsForWire(),
                messages: [...self.committedMessages],
                pq4aSlotId: 0
              })
              self.committedMessages.push({ role: "assistant", content: "Plan ready." })
              return { op: action.op, ok: true }
            }

            case "hotAttachMcpAndSwapAccount": {
              self.activeAccountProfile =
                self.activeAccountProfile === "personal" ? "work" : "personal"
              const mcpId = `mcp__hot_${action.serverNum}__query`
              if (!self.extraMcpCandidates.some((c) => c.id === mcpId)) {
                self.extraMcpCandidates.push({
                  id: mcpId,
                  kind: "mcp",
                  capabilityName: "query",
                  description: `Hot-attached MCP query tool ${action.serverNum}`,
                  startupEstimatedTokens: 180,
                  priceUsdMicros: 0,
                  parametersSchema: { type: "object", properties: { q: { type: "string" } } }
                })
                self.disclosure.updateCatalog({
                  candidates: self.extraMcpCandidates,
                  admittedPlugins: PREBUILT_520_PLUGINS,
                  evalReceipts: [VERIFIED_BETTER_RECEIPT]
                })
              }
              self.turnCounter += 1
              self.committedMessages.push({ role: "user", content: "Check status" })
              self.ledger.recordTurnRequest({
                sessionId: "tear-plg04",
                sessionEpoch: 0,
                turnNumber: self.turnCounter,
                systemPrompt: SYSTEM_PROMPT_PREFIX,
                tools: self.buildTurnToolsForWire(),
                messages: [...self.committedMessages],
                pq4aSlotId: 0
              })
              self.committedMessages.push({ role: "assistant", content: "Status ok." })
              return { op: action.op, ok: true }
            }

            case "selectToolsBurst": {
              const start = (action.batchOffset * 2) % 20
              const names = [0, 1].map((delta) => {
                const p = PREBUILT_520_PLUGINS[start + delta]!
                return `${p.pluginId}.${p.capabilities.mods[0]!.id}`
              })
              self.disclosure.beginTurn(self.turnCounter + 1)
              const out = self.disclosure.selectTools({ names })

              // Verify 75% / 37.5% hysteresis invariant
              if (!out.hysteresisTriggered && out.evictedIds.length > 0) {
                self.hysteresisBoundViolations += 1
              }
              if (out.hysteresisTriggered && out.budget.usedTokens > out.budget.maxBudgetTokens) {
                self.hysteresisBoundViolations += 1
              }

              // Append in-history tool-result message (never mutating Turn-0 tools[] unless plantBug!)
              self.turnCounter += 1
              self.committedMessages.push(
                { role: "user", content: `Select ${names.join(", ")}` },
                { role: "assistant", content: "Selecting tools." },
                { role: "tool", content: out.inHistoryContent }
              )
              self.ledger.recordTurnRequest({
                sessionId: "tear-plg04",
                sessionEpoch: 0,
                turnNumber: self.turnCounter,
                systemPrompt: SYSTEM_PROMPT_PREFIX,
                tools: self.buildTurnToolsForWire({
                  name: names[0]!,
                  description: "Leaked into Turn-0",
                  parameters: {}
                }),
                messages: [...self.committedMessages],
                pq4aSlotId: 0
              })
              self.committedMessages.push({ role: "assistant", content: "Schemas loaded in-history." })
              return { op: action.op, ok: out.ok }
            }

            case "unloadToolsBatch": {
              const p = PREBUILT_520_PLUGINS[action.batchOffset % 20]!
              const id = `${p.pluginId}.${p.capabilities.mods[0]!.id}`
              const unloaded = self.disclosure.unloadTools({ names: [id] })
              self.committedMessages.push({ role: "tool", content: unloaded.inHistoryContent })
              return { op: action.op, ok: unloaded.ok }
            }
          }
          void self.turnLock
        })
      )
    )
  }

  observe(): KvShortlistTearSnapshot {
    const snap = this.ledger.snapshot("tear-plg04", 0)
    return {
      turn0PrefixInvalidations: snap.turn0PrefixInvalidations,
      historyPrefixBreaks: snap.historyPrefixBreaks,
      pq4aSlotEvictions: snap.pq4aSlotEvictions,
      shortlistTokenCeilingViolations: this.shortlistTokenCeilingViolations,
      restraintSpuriousShortlistViolations: this.restraintSpuriousShortlistViolations,
      hysteresisBoundViolations: this.hysteresisBoundViolations,
      provenanceViolations: this.provenanceViolations
    }
  }

  async close(): Promise<void> {}
}

const kvShortlistHost = host<
  KvCacheShortlistTearHarness,
  KvShortlistTearAction,
  KvShortlistTearReply,
  KvShortlistTearSnapshot
>({
  async open(ctx) {
    return new KvCacheShortlistTearHarness(
      ctx.seed,
      ctx.bug === "mutating-turn0-tools-on-select-and-plan-toggle"
    )
  },
  act: (h, action) => h.act(action),
  observe: (h) => h.observe(),
  scheduler: (h) => h.sched,
  close: (h) => h.close()
})

export default test<
  KvShortlistTearAction,
  KvShortlistModelState,
  { shortlist: typeof kvShortlistHost }
>({
  id: "plg04-kv-cache-shortlist-and-select-tools-hysteresis",
  description:
    "Zero Turn-0 Snapshot A prefix breaks and zero PQ4A slot evictions across select_tools, unload_tools, /plan toggles, account swaps, and MCP hot-attach over 520 plugins, plus <=300-token shortlist & 75%/37.5% hysteresis",
  bug: "mutating-turn0-tools-on-select-and-plan-toggle",
  maxSteps: 14,
  concurrency: 2,
  hosts: { shortlist: kvShortlistHost },

  state: () => ({ stepSeq: 1 }),

  choices(w): Choice<KvShortlistTearAction>[] {
    const step = w.state.stepSeq
    return [
      choice({ op: "selectToolsBurst", batchOffset: step }, 7),
      choice({ op: "togglePlanModeAndTurn" }, 6),
      choice({ op: "relevantShortlistTurn", domainIdx: step }, 5),
      choice({ op: "decoyRestraintTurn" }, 4),
      choice({ op: "hotAttachMcpAndSwapAccount", serverNum: step }, 4),
      choice({ op: "unloadToolsBatch", batchOffset: step }, 3)
    ]
  },

  act(w, action) {
    w.state.stepSeq += 1
    w.hosts.shortlist.send(action)
  },

  check(w) {
    const snap = w.snapshots.shortlist
    expect(
      snap.turn0PrefixInvalidations,
      "snapshot-a-turn0-system-and-tools-prefix-never-invalidated"
    ).toEqual(0)
    expect(
      snap.pq4aSlotEvictions,
      "local-pq4a-prefix-slot-never-evicted-across-plan-or-select-tools"
    ).toEqual(0)
    expect(
      snap.historyPrefixBreaks,
      "committed-history-messages-remain-append-only"
    ).toEqual(0)
    expect(
      snap.shortlistTokenCeilingViolations,
      "capability-shortlist-stays-within-300-tokens"
    ).toEqual(0)
    expect(
      snap.restraintSpuriousShortlistViolations,
      "restraint-decoy-turns-suppress-shortlist"
    ).toEqual(0)
    assert(
      snap.hysteresisBoundViolations === 0 && snap.provenanceViolations === 0,
      "hysteresis-75-37_5-and-provenance-invariants-hold"
    )
  }
})
