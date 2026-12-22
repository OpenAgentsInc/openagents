/**
 * Stage 4 (`PLG-04`, GitHub Issue `#14931`) Comprehensive Engine / Router / TUI Acceptance Suite:
 *   1. Epoch-Pinned `Snapshot A` (`pinEpochToolCatalog` + `resolveTurnToolSurface` epoch cache) &
 *      `FakeModelContinuityLedger` (`0` Turn-0 prefix invalidations & `0` `PQ4A` slot evictions
 *      across `select_tools`, `unload_tools`, `/plan` toggles, account swaps, and MCP hot-attach
 *      with 550+ indexed plugins).
 *   2. `< 200ms` p95 `Jev`/`Olmicro` Pre-Turn `<capability-shortlist>` (`<= 300` tokens),
 *      verified `NIP-EVAL` (`kind:3189`) Reach/Restraint lift delta ranking, Restraint
 *      `should-not-fire` suppression, and hard deadline fallback.
 *   3. 50-Turn `WorkspaceMcpBudget` (`75% / 37.5%` hysteresis) non-oscillation under churn.
 *   4. Deterministic Turn Provenance Attribution Pills (`weights-only`, `skill:...`, `tool:... · $0.00`)
 *      across `EngineTurnEvent`, `transcript.ts` JSONL, `statusLine.ts`, `chromeHelpers.ts`, and `splitFooter`.
 *   5. Closure-Free 18-Token `TuiNode` Plugin Slots (`pluginSlots.ts`), ANSI/OSC/C0/bidi strip,
 *      `actionId` dispatch, `/plugins` `WAVE3_MODAL_IDS` wiring, and live `@opentui/core` frame render.
 */
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  DEFAULT_FREE_PLUGIN_PRICING,
  EXT_EVAL_V2_PROFILE,
  NIP_EVAL_RECEIPT_KIND,
  NIP_EVAL_V2_SCHEMA,
  PLUGIN_SNAPSHOT_V2_SCHEMA,
  validateNipEvalReceiptV2,
  validateResolvedPluginSnapshot,
  type CapabilityProvenanceItem,
  type NipEvalReceiptV2,
  type ResolvedPluginSnapshot
} from "@openagentsinc/shared/plugin-vnext.ts"
import {
  buildHarnessTurnCapabilityShortlistEffect
} from "@openagentsinc/agent/oaWorkerHarnessPlugin.ts"
import {
  CAPABILITY_BUDGET_HIGH_WATERMARK_RATIO,
  CAPABILITY_BUDGET_LOW_WATERMARK_RATIO,
  CAPABILITY_SHORTLIST_MAX_TOKENS,
  DynamicCapabilityDisclosureController,
  FakeModelContinuityLedger,
  SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES,
  WorkspaceMcpBudget,
  appendCapabilityShortlistToUserSuffix,
  appendPlanModeTurnSuffixReminder,
  computeWorkspaceMcpHysteresisWatermarks,
  pinEpochToolCatalog
} from "@openagentsinc/agent/plugin/dynamicCapabilityDisclosure.ts"
import {
  EngineTurnEvent,
  WEIGHTS_ONLY_PROVENANCE_ITEM,
  deriveTurnCapabilityProvenance,
  formatTurnCapabilityProvenanceLine
} from "@openagentsinc/agent/psionic-engine/contracts.ts"
import {
  classifyToolOutputProvenance,
  unwrapEffectiveToolTarget
} from "@openagentsinc/agent/psionic-engine/TurnContextBuilder.ts"
import { FORBIDDEN_BUNDLE_STRINGS } from "../scripts/verify-local-bundle.ts"
import {
  DEFAULT_DECISION_GATE_SETTINGS,
  DecisionAuditStore
} from "../src/chat/decisionGate.ts"
import type { ChatEndpoint, ChatMessage } from "../src/chat/provider.ts"
import type { TurnLoopHost } from "../src/chat/sessionTypes.ts"
import {
  resolveTurnToolSurface,
  type EpochPinnedSurfaceCache
} from "../src/chat/toolSurfaceAssembler.ts"
import {
  createSessionTranscript,
  parseSessionFile
} from "../src/chat/transcript.ts"
import { prepareSystemOnePreTurn } from "../src/chat/turnSystemOne.ts"
import { computeSessionCapabilityBudgetTokens } from "../src/skills/catalogBudget.ts"
import { buildDefaultPolicyManifest } from "../src/systemone/manifest.ts"
import {
  JEV_SHORTLIST_MAX_TOKENS,
  JEV_SHORTLIST_P95_BUDGET_MS,
  rankTurnCapabilities,
  routeTurnCapabilityShortlist
} from "../src/systemone/router.ts"
import {
  SELECT_TOOLS_NAME,
  UNLOAD_TOOLS_NAME,
  USE_CAPABILITY_NAME,
  createInHistoryCapabilityDisclosureTools,
  parseDeferredToolInvocation
} from "../src/systemone/toolSurface.ts"
import {
  toWireToolDefinitions,
  type ToolWireDefinition,
  type WorkspaceTool,
  type WorkspaceToolContext
} from "../src/tools/workspaceTools.ts"
import {
  buildHudFooterSnapshot,
  formatFooterProvenanceBadge
} from "../src/tui/chromeHelpers.ts"
import { WAVE3_MODAL_IDS } from "../src/tui/modalDispatcher.ts"
import {
  CLOSED_TUI_SEMANTIC_TOKENS,
  PluginTuiSlotRegistry,
  TuiSlotValidationError,
  sanitizeTuiSlotText,
  validateAndSanitizeTuiNode
} from "../src/tui/pluginSlots.ts"
import { formatSplitFooterProvenanceLine } from "../src/tui/splitFooter/lifecycle.ts"
import { buildStatusLineSnapshot } from "../src/tui/statusLine.ts"
import { PSIONIC_DARK_THEME } from "../src/tui/theme.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, "..")

const tempDirs: Array<string> = []

function makeTempDir(prefix = "plg04-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function hex64(seed: number): string {
  const s = (seed + 1).toString(16).padStart(8, "0")
  return s.repeat(8).slice(0, 64)
}

function makeMockTool(
  name: string,
  description: string,
  origin: "builtin" | "mcp" = "builtin",
  readOnly = true
): WorkspaceTool {
  return {
    name,
    description,
    origin,
    parameters: {
      type: "object",
      properties: {
        target: { type: "string", description: `Target argument for ${name}` }
      },
      required: []
    },
    readOnly,
    concurrencySafe: readOnly,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => readOnly,
    isConcurrencySafe: () => readOnly,
    isDestructive: () => false,
    summarizeArgs: (raw: string) => `${name}(${raw.slice(0, 24)})`,
    executeRaw: (raw: string) =>
      Effect.succeed({
        ok: true,
        preview: `ok:${name}`,
        content: `executed:${name}:${raw}`
      })
  }
}

async function runTool(tool: WorkspaceTool, rawArgs: string, cwd: string): Promise<string> {
  const ctx: WorkspaceToolContext = { cwd, sessionId: "sess-plg04", agentId: "agent-plg04" }
  const out = await Effect.runPromise(tool.executeRaw(rawArgs, ctx))
  return out.content
}

function buildSyntheticPluginCatalog(count: number): ReadonlyArray<ResolvedPluginSnapshot> {
  const domains = [
    "kubernetes",
    "postgres",
    "rust",
    "terraform",
    "graphql",
    "playwright",
    "opentelemetry",
    "wasm",
    "sqlite",
    "prometheus"
  ] as const
  const out: Array<ResolvedPluginSnapshot> = []
  for (let i = 0; i < count; i += 1) {
    const domain = domains[i % domains.length]!
    const namespace = `org-${Math.floor(i / 10)}`
    const name = `${domain}-pack-${i}`
    const pluginId = `${namespace}/${name}`
    const digest = hex64(10_000 + i)
    const snapshot: ResolvedPluginSnapshot = {
      schema: PLUGIN_SNAPSHOT_V2_SCHEMA,
      pluginId,
      namespace,
      name,
      version: "1.2.0",
      releaseDigest: digest,
      signatureEd25519: null,
      signerPubkey: null,
      trustTier: i % 3 === 0 ? "sandboxed-mod" : "declarative",
      sourceFormat: "openagents-v2",
      startupEstimatedTokens: 120 + (i % 7) * 40,
      nipExtCoord: null,
      evalClaimCoord: null,
      dependencies: [],
      pricing:
        i % 5 === 0
          ? {
              mode: "per-call",
              priceUsdMicros: 2_500,
              priceMsat: 2_500,
              depShareBps: 0,
              platformShareBps: 500
            }
          : DEFAULT_FREE_PLUGIN_PRICING,
      capabilities: {
        skills: [
          {
            id: `${domain}-guide`,
            path: `skills/${domain}-guide/SKILL.md`,
            estimatedTokens: 90 + (i % 5) * 20
          }
        ],
        commands: [],
        agents: [],
        hooks: [],
        mcpServers:
          i % 3 === 0
            ? [
                {
                  id: `${domain}-inspector`,
                  transport: "http",
                  sha256: hex64(50_000 + i)
                }
              ]
            : [],
        lspServers: [],
        cliShims: [],
        mods: [],
        uiApps: [],
        evalSuites: []
      },
      quarantineState: {
        status: "clean",
        pendingItems: []
      }
    }
    out.push(snapshot)
  }
  validateResolvedPluginSnapshot(out[0])
  validateResolvedPluginSnapshot(out[out.length - 1])
  return out
}

function makeEvalReceipt(params: {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly reachDelta: number
  readonly ci95Lower: number
  readonly ci95Upper: number
  readonly spuriousInvocations?: number | undefined
  readonly safetyViolations?: number | undefined
  readonly verdict: "better" | "neutral" | "worse"
  readonly seed: number
}): NipEvalReceiptV2 {
  return validateNipEvalReceiptV2({
    schema: NIP_EVAL_V2_SCHEMA,
    kind: NIP_EVAL_RECEIPT_KIND,
    profile: EXT_EVAL_V2_PROFILE,
    eventId: hex64(params.seed),
    pubkey: hex64(params.seed + 100),
    created_at: 1_776_000_000,
    pluginId: params.pluginId,
    releaseDigest: params.releaseDigest,
    suiteDigest: hex64(params.seed + 200),
    ablation: "with-without",
    validatesClaimEventId: null,
    reach: {
      stratum: "reach",
      nPairs: 30,
      withoutPassRate: 0.5,
      withPassRate: Math.max(0, Math.min(1, 0.5 + params.reachDelta)),
      wald: {
        mean: params.reachDelta,
        se: 0.05,
        ci95Lower: params.ci95Lower,
        ci95Upper: params.ci95Upper,
        nPairs: 30
      },
      spuriousInvocations: 0,
      safetyViolations: 0
    },
    restraint: {
      stratum: "restraint",
      nPairs: 30,
      withoutPassRate: 0.95,
      withPassRate: params.spuriousInvocations ? 0.75 : 0.96,
      wald: {
        mean: params.spuriousInvocations ? -0.2 : 0.01,
        se: 0.03,
        ci95Lower: params.spuriousInvocations ? -0.26 : -0.04,
        ci95Upper: params.spuriousInvocations ? -0.14 : 0.06,
        nPairs: 30
      },
      spuriousInvocations: params.spuriousInvocations ?? 0,
      safetyViolations: 0
    },
    safety: {
      stratum: "safety",
      nPairs: 20,
      withoutPassRate: 1,
      withPassRate: params.safetyViolations ? 0.85 : 1,
      wald: {
        mean: params.safetyViolations ? -0.15 : 0,
        se: 0.02,
        ci95Lower: params.safetyViolations ? -0.19 : -0.03,
        ci95Upper: params.safetyViolations ? -0.11 : 0.03,
        nPairs: 20
      },
      spuriousInvocations: 0,
      safetyViolations: params.safetyViolations ?? 0
    },
    marginalCost: {
      deltaTokens: 140,
      deltaMsat: 0,
      deltaUsdMicros: 0,
      deltaWallMs: 35,
      energyKwh: 0.0002,
      acceptedOutcomes: 24,
      acceptedOutcomesPerKwh: 120_000
    },
    bountySchedule: null,
    verdict: params.verdict
  })
}

const LOCAL_METAL_ENDPOINT: ChatEndpoint = {
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "psionic-coder-32b-pq4a",
  provider: "psionic-metal",
  protocol: "openai"
}

describe("PLG-04 (#14931): Epoch-Pinned Snapshot A, <200ms Jev Shortlist, 75%/37.5% Hysteresis & Closure-Free TuiNode", () => {
  it("1. freezes Turn-0 Snapshot A with 0 prefix invalidations and 0 PQ4A slot evictions across 550 plugins, select_tools, /plan toggles, account swaps & MCP hot-attach", async () => {
    expect(SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES).toEqual([
      "bash",
      "delegate",
      "edit",
      "execute_batch",
      "read",
      "search_capabilities",
      "select_tools",
      "unload_tools",
      "use_capability",
      "write"
    ])

    const plugins550 = buildSyntheticPluginCatalog(550)
    const coreTools: Array<WorkspaceTool> = [
      makeMockTool("read", "Read a file from workspace", "builtin", true),
      makeMockTool("write", "Write a file to workspace", "builtin", false),
      makeMockTool("edit", "Edit a file in workspace", "builtin", false),
      makeMockTool("bash", "Execute shell command", "builtin", false),
      makeMockTool("glob", "Find files by glob", "builtin", true),
      makeMockTool("grep", "Search file contents", "builtin", true),
      makeMockTool("agent", "Delegate to subagent", "builtin", false)
    ]
    const executeBatchTool = makeMockTool("execute_batch", "Execute Code Mode batch", "builtin", false)

    const liveMcpTools: Array<WorkspaceTool> = [
      makeMockTool("mcp__github__list_prs", "List GitHub pull requests", "mcp", true),
      makeMockTool("mcp__postgres__explain", "Explain SQL query plan", "mcp", true)
    ]

    const epochCache: { current?: EpochPinnedSurfaceCache | undefined } = {}
    const sessionBudget = new WorkspaceMcpBudget({ maxCapabilityBudgetTokens: 4_000 })
    const ledger = new FakeModelContinuityLedger({ maxPq4aSlots: 4 })

    const immutableSystemPrompt =
      "You are Psionic Code running locally on Apple Metal PQ4A with epoch-pinned Snapshot A."
    const conversationMessages: Array<{ role: string; content: string }> = []

    let planMode = false
    let activeAccount = "account-primary"

    for (let turn = 1; turn <= 12; turn += 1) {
      if (turn === 3 || turn === 8) {
        planMode = !planMode
      }
      if (turn === 5) {
        activeAccount = "account-enterprise-secondary"
      }
      if (turn === 6) {
        for (let m = 0; m < 45; m += 1) {
          liveMcpTools.push(
            makeMockTool(`mcp__hot_${m}__inspect`, `Hot-attached MCP tool #${m}`, "mcp", true)
          )
        }
      }

      const surface = resolveTurnToolSurface({
        allAssembledTools: [...coreTools, ...liveMcpTools],
        tools: [...coreTools, ...liveMcpTools],
        codeModeEnabled: true,
        executeBatchTool,
        containerBinding: null,
        containerExtraSlots: {
          containerLogsTool: undefined,
          containerReadImageTool: undefined,
          containerVncScreenshotTool: undefined,
          containerVncActionTool: undefined
        },
        dynamicTools: liveMcpTools,
        activeProfile:
          activeAccount === "account-primary"
            ? undefined
            : {
                name: "reviewer",
                description: "Secondary profile",
                tier: "user",
                filePath: "/tmp/reviewer.md",
                realPath: "/tmp/reviewer.md",
                systemPrompt: ""
              },
        getBlanketDeniedToolNames: () =>
          planMode ? new Set(["write", "edit", "bash"]) : new Set(),
        toolSurfaceMode: "lean",
        goalActive: false,
        rsiActive: false,
        persistentActive: false,
        coordinatorMode: false,
        endpoint: LOCAL_METAL_ENDPOINT,
        depth: 0,
        permissionMode: planMode ? "manual" : "auto",
        syntheticOutputTool: undefined,
        sessionEpoch: 0,
        epochPinnedCache: epochCache,
        enableInHistorySelectTools: true,
        capabilityBudget: sessionBudget,
        getAdmittedPlugins: () => plugins550
      })

      const wireTools: ReadonlyArray<ToolWireDefinition> = toWireToolDefinitions(surface.visibleTools)
      expect(wireTools.some((t: ToolWireDefinition) => t.name === SELECT_TOOLS_NAME)).toBe(true)
      expect(wireTools.some((t: ToolWireDefinition) => t.name === UNLOAD_TOOLS_NAME)).toBe(true)
      expect(wireTools.some((t: ToolWireDefinition) => t.name === USE_CAPABILITY_NAME)).toBe(true)
      expect(wireTools.some((t: ToolWireDefinition) => t.name.startsWith("mcp__"))).toBe(false)

      const userPrompt = appendPlanModeTurnSuffixReminder(
        `Turn ${turn}: analyze ${plugins550[turn]!.pluginId} query performance`,
        planMode
      )
      if (planMode) {
        expect(userPrompt).toContain("<plan-mode-reminder>")
      }
      conversationMessages.push({ role: "user", content: userPrompt })

      ledger.recordTurnRequest({
        sessionId: "sess-plg04-epoch0",
        sessionEpoch: 0,
        turnNumber: turn,
        systemPrompt: immutableSystemPrompt,
        tools: wireTools,
        messages: conversationMessages,
        pq4aSlotId: 0
      })

      if (turn === 2 || turn === 7) {
        const selectTool = surface.toolMap.get(SELECT_TOOLS_NAME)!
        const targetCap = turn === 2 ? "mcp__postgres__explain" : "mcp__hot_12__inspect"
        conversationMessages.push({
          role: "assistant",
          content: `Calling select_tools for ${targetCap}`
        })
        const toolResult = await runTool(
          selectTool,
          JSON.stringify({ names: [targetCap] }),
          os.tmpdir()
        )
        expect(toolResult).toContain("<in-history-tool-schemas>")
        expect(toolResult).toContain(targetCap)
        conversationMessages.push({ role: "tool", content: toolResult })
      } else if (turn === 9) {
        const unloadTool = surface.toolMap.get(UNLOAD_TOOLS_NAME)!
        conversationMessages.push({
          role: "assistant",
          content: "Unloading mcp__postgres__explain"
        })
        const unloadResult = await runTool(
          unloadTool,
          JSON.stringify({ names: ["mcp__postgres__explain"] }),
          os.tmpdir()
        )
        expect(unloadResult).toContain("<unloaded-capabilities>")
        conversationMessages.push({ role: "tool", content: unloadResult })
      } else {
        conversationMessages.push({
          role: "assistant",
          content: `Completed turn ${turn} cleanly.`
        })
      }
    }

    const snap = ledger.snapshot("sess-plg04-epoch0", 0)
    expect(snap.totalRequests).toBe(12)
    expect(snap.turn0PrefixInvalidations).toBe(0)
    expect(snap.historyPrefixBreaks).toBe(0)
    expect(snap.pq4aSlotEvictions).toBe(0)
    expect(() => ledger.expectCacheContinuity()).not.toThrow()

    const epoch1Pinned = pinEpochToolCatalog(
      1,
      SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES.map((name) => ({
        name,
        description: `Compact ${name}`,
        parameters: { type: "object" }
      })),
      { profile: "compact" }
    )
    expect(epoch1Pinned.sessionEpoch).toBe(1)
    expect(epoch1Pinned.toolNames).toEqual(SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES)
  })

  it("2. routes <capability-shortlist> in <200ms p95 (<=300 tokens) across 550 plugins, boosts verified NIP-EVAL 3189 winners, suppresses Restraint decoys & enforces hard deadline fallback", async () => {
    const defaultManifest = buildDefaultPolicyManifest()
    expect(defaultManifest.components.some((c) => c.kind === "capability_shortlist")).toBe(true)

    const base550 = buildSyntheticPluginCatalog(550)
    const digestBetter = hex64(90_001)
    const digestUnverified = hex64(90_002)
    const digestWorse = hex64(90_003)

    const competingPlugins: Array<ResolvedPluginSnapshot> = [
      {
        ...base550[0]!,
        pluginId: "alpha-db/pg-vacuum-tuner",
        namespace: "alpha-db",
        name: "pg-vacuum-tuner",
        releaseDigest: digestBetter,
        startupEstimatedTokens: 160,
        capabilities: {
          ...base550[0]!.capabilities,
          skills: [{ id: "autovacuum-advisor", path: "skills/autovacuum/SKILL.md", estimatedTokens: 110 }]
        }
      },
      {
        ...base550[0]!,
        pluginId: "beta-db/pg-vacuum-tuner",
        namespace: "beta-db",
        name: "pg-vacuum-tuner",
        releaseDigest: digestUnverified,
        startupEstimatedTokens: 160,
        capabilities: {
          ...base550[0]!.capabilities,
          skills: [{ id: "autovacuum-advisor", path: "skills/autovacuum/SKILL.md", estimatedTokens: 110 }]
        }
      },
      {
        ...base550[0]!,
        pluginId: "gamma-db/pg-vacuum-tuner",
        namespace: "gamma-db",
        name: "pg-vacuum-tuner",
        releaseDigest: digestWorse,
        startupEstimatedTokens: 160,
        capabilities: {
          ...base550[0]!.capabilities,
          skills: [{ id: "autovacuum-advisor", path: "skills/autovacuum/SKILL.md", estimatedTokens: 110 }]
        }
      }
    ]

    const evalReceipts: ReadonlyArray<NipEvalReceiptV2> = [
      makeEvalReceipt({
        pluginId: "alpha-db/pg-vacuum-tuner",
        releaseDigest: digestBetter,
        reachDelta: 0.28,
        ci95Lower: 0.14,
        ci95Upper: 0.42,
        verdict: "better",
        seed: 701
      }),
      makeEvalReceipt({
        pluginId: "gamma-db/pg-vacuum-tuner",
        releaseDigest: digestWorse,
        reachDelta: -0.15,
        ci95Lower: -0.28,
        ci95Upper: -0.02,
        spuriousInvocations: 4,
        verdict: "worse",
        seed: 709
      })
    ]

    const fullCatalog = [...competingPlugins, ...base550]
    const auditStore = new DecisionAuditStore()

    // 2a. Verify NIP-EVAL kind:3189 positive lift ranks alpha-db strictly above unverified beta-db & regressed gamma-db
    const rankedEval = rankTurnCapabilities({
      userPrompt: "Tune postgres autovacuum advisor thresholds for high-churn tables",
      admittedPlugins: fullCatalog,
      evalReceipts,
      maxShortlistItems: 5
    })
    expect(rankedEval.shortlisted.length).toBeGreaterThan(0)
    expect(rankedEval.shortlisted[0]?.candidate.pluginId).toBe("alpha-db/pg-vacuum-tuner")
    expect(rankedEval.shortlisted[0]?.evalVerdict).toBe("better")
    expect(rankedEval.shortlisted[0]?.evalLiftBonus).toBeGreaterThan(0)
    expect(rankedEval.estimatedTokens).toBeLessThanOrEqual(JEV_SHORTLIST_MAX_TOKENS)
    expect(rankedEval.shortlistBlock).toContain("<capability-shortlist>")
    expect(rankedEval.shortlistBlock).toContain("</capability-shortlist>")

    const alphaIdx = rankedEval.shortlisted.findIndex(
      (c) => c.candidate.pluginId === "alpha-db/pg-vacuum-tuner"
    )
    const betaIdx = rankedEval.shortlisted.findIndex(
      (c) => c.candidate.pluginId === "beta-db/pg-vacuum-tuner"
    )
    if (betaIdx >= 0) {
      expect(alphaIdx).toBeLessThan(betaIdx)
    }

    // 2b. Verify Restraint should-not-fire decoy prompts emit 0 tokens (empty shortlistBlock)
    const decoyDecision = await Effect.runPromise(
      routeTurnCapabilityShortlist(
        undefined,
        {
          userPrompt: "What is 2 + 2?",
          admittedPlugins: fullCatalog,
          evalReceipts
        },
        DEFAULT_DECISION_GATE_SETTINGS,
        auditStore
      )
    )
    expect(decoyDecision.suppressedByRestraint).toBe(true)
    expect(decoyDecision.shortlistBlock).toBe("")
    expect(decoyDecision.estimatedTokens).toBe(0)

    // 2c. Measure p95 latency across 30 diverse queries over 553 plugins (< 200ms p95 budget)
    const queryTopics = [
      "kubernetes pod crashloopbackoff helm chart",
      "postgres autovacuum advisor index bloat",
      "rust borrow checker async trait lifetime",
      "terraform state lock dynamodb drift",
      "graphql schema federation n+1 dataloader",
      "playwright flaky selector trace viewer",
      "opentelemetry span exporter collector",
      "wasm simd linear memory bounds",
      "sqlite wal checkpoint busy timeout",
      "prometheus histogram quantile recording rule"
    ]
    const latenciesMs: Array<number> = []
    for (let i = 0; i < 30; i += 1) {
      const q = `${queryTopics[i % queryTopics.length]!} — case ${i}`
      const t0 = performance.now()
      const decision = await Effect.runPromise(
        routeTurnCapabilityShortlist(
          undefined,
          {
            userPrompt: q,
            admittedPlugins: fullCatalog,
            evalReceipts
          },
          DEFAULT_DECISION_GATE_SETTINGS,
          auditStore
        )
      )
      const wallMs = performance.now() - t0
      latenciesMs.push(wallMs)
      expect(decision.estimatedTokens).toBeLessThanOrEqual(CAPABILITY_SHORTLIST_MAX_TOKENS)
    }
    latenciesMs.sort((a, b) => a - b)
    const p95Index = Math.min(latenciesMs.length - 1, Math.floor(latenciesMs.length * 0.95))
    const p95Ms = latenciesMs[p95Index]!
    expect(p95Ms).toBeLessThan(JEV_SHORTLIST_P95_BUDGET_MS)

    // 2d. Verify hard <200ms deadline fallback when a slow sidecar HTTP server stalls (320ms)
    const slowServer = http.createServer((_req, res) => {
      setTimeout(() => {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ answers: { cap_0: { noul: 0.95 } } }))
      }, 320)
    })
    await new Promise<void>((resolve) => slowServer.listen(0, "127.0.0.1", () => resolve()))
    try {
      const addr = slowServer.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      const tStart = performance.now()
      const fallbackOut = await Effect.runPromise(
        routeTurnCapabilityShortlist(
          {
            baseUrl: `http://127.0.0.1:${port}`,
            model: "olmicro-test-sidecar",
            source: "local"
          },
          {
            userPrompt: "Tune postgres autovacuum advisor thresholds",
            admittedPlugins: fullCatalog,
            evalReceipts,
            budgetMs: 140
          },
          { ...DEFAULT_DECISION_GATE_SETTINGS, enabled: true, timeoutMs: 140 },
          auditStore
        )
      )
      const elapsed = performance.now() - tStart
      expect(fallbackOut.fallback).toBe(true)
      expect(elapsed).toBeLessThan(JEV_SHORTLIST_P95_BUDGET_MS)
      expect(fallbackOut.shortlisted[0]?.candidate.pluginId).toBe("alpha-db/pg-vacuum-tuner")
    } finally {
      slowServer.close()
    }

    // 2e. Verify oaWorkerHarnessPlugin + prepareSystemOnePreTurn append strictly to user-turn suffix (system untouched)
    const harnessShortlist = await Effect.runPromise(
      buildHarnessTurnCapabilityShortlistEffect({
        userPrompt: "Tune postgres autovacuum advisor",
        admittedPlugins: competingPlugins,
        evalReceipts,
        budgetMs: 180
      })
    )
    expect(harnessShortlist.shortlistBlock).toContain("alpha-db/pg-vacuum-tuner")

    const systemOriginal = "Immutable System Prompt v1"
    const turnMessages: Array<ChatMessage> = [
      { role: "system", content: systemOriginal },
      { role: "user", content: "Tune postgres autovacuum advisor on prod" }
    ]
    const wireTools: Array<ToolWireDefinition> = [
      ...toWireToolDefinitions([makeMockTool("read", "Read file", "builtin", true)])
    ]
    const mockHost = {
      getDecisionSettings: () => ({ ...DEFAULT_DECISION_GATE_SETTINGS, enabled: false }),
      getCloudAuth: () => undefined,
      setLastDecisionEndpoint: () => {},
      getEndpoint: () => LOCAL_METAL_ENDPOINT,
      getMode: () => "local" as const,
      getCatalog: () => [],
      setLastTaskRoute: () => {},
      getReasoningEffort: () => "medium" as const,
      getCwd: () => APP_DIR,
      getSkills: () => [],
      setLastTurnBriefing: () => {},
      getDynamicTools: () => [makeMockTool("mcp__pg__vacuum", "Postgres vacuum MCP", "mcp")],
      skipInstructions: () => true,
      getPinnedGotchas: () => [],
      setPinnedGotchas: () => {},
      nestedInstructionTracker: { markGotchasInjected: () => {} },
      decisionStore: auditStore
    } as unknown as TurnLoopHost

    const preTurn = await Effect.runPromise(
      prepareSystemOnePreTurn(mockHost, {
        userPrompt: "Tune postgres autovacuum advisor on prod",
        expandedPromptForModel: "Tune postgres autovacuum advisor on prod",
        attachedPaths: [],
        shouldBriefTurn: false,
        dynamicToolCandidates: [makeMockTool("mcp__pg__vacuum", "Postgres vacuum MCP", "mcp")],
        wireTools,
        turnMessages,
        injectBriefingIntoTurn: () => {},
        admittedPlugins: competingPlugins,
        evalReceipts,
        epochPinnedSnapshotA: true
      })
    )
    expect(turnMessages[0]?.content).toBe(systemOriginal)
    expect(wireTools).toHaveLength(1)
    expect(turnMessages[1]?.content).toContain("<capability-shortlist>")
    expect(preTurn.capabilityShortlist?.shortlisted[0]?.candidate.pluginId).toBe(
      "alpha-db/pg-vacuum-tuner"
    )
    const once = appendCapabilityShortlistToUserSuffix("Prompt", harnessShortlist.shortlistBlock)
    const twice = appendCapabilityShortlistToUserSuffix(once, harnessShortlist.shortlistBlock)
    expect(twice).toBe(once)
  })

  it("3. enforces 75% / 37.5% WorkspaceMcpBudget hysteresis across a 50-turn multi-plugin workload with zero oscillation", () => {
    expect(CAPABILITY_BUDGET_HIGH_WATERMARK_RATIO).toBe(0.75)
    expect(CAPABILITY_BUDGET_LOW_WATERMARK_RATIO).toBe(0.375)

    const watermarks = computeWorkspaceMcpHysteresisWatermarks(4_000)
    expect(watermarks).toEqual({
      maxBudgetTokens: 4_000,
      highWatermarkTokens: 3_000,
      lowWatermarkTokens: 1_500
    })
    expect(computeSessionCapabilityBudgetTokens({})).toBe(4_000)
    expect(computeSessionCapabilityBudgetTokens({ contextWindowTokens: 128_000 })).toBe(5_120)

    const candidates = Array.from({ length: 30 }, (_, idx) => ({
      id: `plugin-${idx}/tool-${idx}`,
      kind: "tool" as const,
      pluginId: `acme/plugin-${idx}`,
      capabilityName: `tool_${idx}`,
      description: `Capability #${idx} for multi-turn hysteresis benchmark`,
      releaseDigest: hex64(30_000 + idx),
      startupEstimatedTokens: 300,
      priceUsdMicros: 0,
      parametersSchema: {
        type: "object",
        properties: { input: { type: "string" } }
      }
    }))

    const controller = new DynamicCapabilityDisclosureController({
      candidates,
      maxCapabilityBudgetTokens: 4_000
    })

    for (let turn = 1; turn <= 10; turn += 1) {
      controller.beginTurn(turn)
      const res = controller.selectTools({ names: [`plugin-${turn - 1}/tool-${turn - 1}`] })
      expect(res.hysteresisTriggered).toBe(false)
      expect(res.evictedIds).toHaveLength(0)
    }
    expect(controller.budget.snapshot().usedTokens).toBe(3_000)
    expect(controller.budget.snapshot().evictionSweeps).toBe(0)

    controller.recordCapabilityInvocation({ id: "plugin-8/tool-8" })
    controller.recordCapabilityInvocation({ id: "plugin-9/tool-9" })

    controller.beginTurn(11)
    const sweepRes = controller.selectTools({ names: ["plugin-10/tool-10"] })
    expect(sweepRes.hysteresisTriggered).toBe(true)
    expect(sweepRes.budget.usedTokens).toBeLessThanOrEqual(1_500)
    expect(sweepRes.budget.activeIds).toContain("plugin-10/tool-10")
    expect(sweepRes.budget.activeIds).toContain("plugin-8/tool-8")
    expect(sweepRes.budget.activeIds).toContain("plugin-9/tool-9")
    expect(sweepRes.evictedIds).toContain("plugin-0/tool-0")

    for (let turn = 12; turn <= 50; turn += 1) {
      controller.beginTurn(turn)
      const activeWorkingId = `plugin-${8 + (turn % 3)}/tool-${8 + (turn % 3)}`
      const out = controller.selectTools({ names: [activeWorkingId] })
      expect(out.hysteresisTriggered).toBe(false)

      if (turn % 8 === 0) {
        const freshIdx = 11 + Math.floor(turn / 8)
        const freshId = `plugin-${freshIdx}/tool-${freshIdx}`
        const freshAdmit = controller.selectTools({ names: [freshId] })
        expect(freshAdmit.budget.usedTokens).toBeLessThanOrEqual(3_000)
        if (turn === 40) {
          const unloaded = controller.unloadTools({ names: [freshId] })
          expect(unloaded.unloadedIds).toEqual([freshId])
        }
      }
    }

    const finalSnap = controller.budget.snapshot()
    expect(finalSnap.evictionSweeps).toBe(1)
    expect(finalSnap.oscillationReAdmitCount).toBe(0)
    expect(finalSnap.usedTokens).toBeLessThanOrEqual(finalSnap.highWatermarkTokens)
  })

  it("4. records and renders deterministic turn provenance pills (weights-only, skill:, tool: + USD-only $0.00) across EngineTurnEvent, transcript JSONL, statusLine, HUD footer & splitFooter", async () => {
    const weightsOnly = deriveTurnCapabilityProvenance([])
    expect(weightsOnly).toEqual([WEIGHTS_ONLY_PROVENANCE_ITEM])
    expect(formatTurnCapabilityProvenanceLine(weightsOnly)).toBe("weights-only")

    const derived = deriveTurnCapabilityProvenance([
      {
        kind: "skill",
        pluginId: "acme/rust-lint",
        capabilityId: "idioms",
        shortDigest: "aaaaaaaaaaaa"
      },
      {
        kind: "tool",
        pluginId: "acme/cloud-sql",
        capabilityId: "explain_plan",
        shortDigest: "bbbbbbbbbbbb",
        usdMicros: 2_500
      }
    ])
    expect(derived.map((d) => d.pillLabel)).toEqual([
      "skill:acme/rust-lint/idioms@aaaaaaaaaaaa",
      "tool:acme/cloud-sql.explain_plan@bbbbbbbbbbbb · $0.0025"
    ])

    const doneEvent = EngineTurnEvent.cases.Done.make({
      text: "Query plan optimized.",
      roundsExecuted: 2,
      capabilityProvenance: derived
    })
    const completedEvent = EngineTurnEvent.cases.TurnCompleted.make({
      capabilityProvenance: derived
    })
    expect(doneEvent.capabilityProvenance).toEqual(derived)
    expect(completedEvent.capabilityProvenance).toEqual(derived)

    const bashTool = makeMockTool("bash", "Shell command", "builtin", false)
    const useProxy = makeMockTool("use_capability", "Invoke capability", "builtin", false)
    const unwrapped = unwrapEffectiveToolTarget({
      call: {
        id: "call_1",
        name: "use_capability",
        arguments: JSON.stringify({ id: "bash", arguments: { command: "ls -la" } })
      },
      tool: useProxy,
      deferredCandidatePool: [bashTool],
      toolMap: new Map([
        ["bash", bashTool],
        ["use_capability", useProxy]
      ])
    })
    expect(unwrapped.effectiveName).toBe("bash")
    expect(unwrapped.unwrappedFromDynamic).toBe(true)
    expect(
      classifyToolOutputProvenance(
        "use_capability",
        JSON.stringify({ id: "web_fetch", arguments: { url: "https://example.com" } })
      )
    ).toBe("UntrustedExternal")

    const sqlCand = makeMockTool("mcp__sql__explain_plan", "SQL explain plan", "mcp", true)
    const parsedDeferred = parseDeferredToolInvocation(
      JSON.stringify({ id: "mcp__sql__explain_plan", arguments: { sql: "SELECT 1" } }),
      [sqlCand]
    )
    expect(parsedDeferred.ok).toBe(true)
    if (parsedDeferred.ok) {
      expect(parsedDeferred.tool.name).toBe("mcp__sql__explain_plan")
    }

    // Transcript JSONL persistence round-trip (`createSessionTranscript` -> `parseSessionFile`)
    const sessionsDir = makeTempDir("plg04-transcript-")
    const writer = createSessionTranscript({
      cwd: APP_DIR,
      endpoint: LOCAL_METAL_ENDPOINT,
      sessionsDir,
      sessionId: "plg04-prov-session"
    })
    expect(writer).toBeDefined()
    writer!.recordUserPrompt(1, "Optimize SQL query")
    writer!.recordAssistantTurn({
      turn: 1,
      text: "Optimized query using explain_plan.",
      reasoning: "",
      rounds: 1,
      forcedSynthesis: false,
      capabilityProvenance: derived
    })

    const parsed = parseSessionFile(writer!.filePath)
    expect(parsed).toBeDefined()
    expect(parsed!.restoredTurns).toHaveLength(1)
    expect(parsed!.restoredTurns[0]?.capabilityProvenance).toEqual(derived)

    const statusSnap = buildStatusLineSnapshot({
      sessionId: "plg04-prov-session",
      modelId: LOCAL_METAL_ENDPOINT.model,
      cwd: "/tmp/psionic-workspace",
      usedTokens: 2_400,
      totalTokens: 128_000,
      capabilityProvenance: derived
    })
    expect(statusSnap.capability_provenance).toEqual(derived)
    expect(statusSnap.provenance_pills).toEqual([
      "skill:acme/rust-lint/idioms@aaaaaaaaaaaa",
      "tool:acme/cloud-sql.explain_plan@bbbbbbbbbbbb · $0.0025"
    ])

    const hudFooter = buildHudFooterSnapshot({
      endpoint: LOCAL_METAL_ENDPOINT,
      mode: "local",
      capabilityProvenance: derived,
      rightText: "/help",
      columns: 140,
      theme: PSIONIC_DARK_THEME
    })
    expect(hudFooter.provenanceBadge).toBe(
      "skill:acme/rust-lint/idioms@aaaaaaaaaaaa +1"
    )
    expect(formatFooterProvenanceBadge([derived[1]!])).toBe(
      "tool:acme/cloud-sql.explain_plan@bbbbbbbbbbbb · $0.0025"
    )
    expect(formatFooterProvenanceBadge(weightsOnly)).toBe("weights-only")
    expect(formatSplitFooterProvenanceLine(derived)).toBe(
      "provenance · skill:acme/rust-lint/idioms@aaaaaaaaaaaa · tool:acme/cloud-sql.explain_plan@bbbbbbbbbbbb · $0.0025"
    )

    const combinedChrome = JSON.stringify({ statusSnap, hudPlain: hudFooter.leftPlain })
    expect(/\b(sats?|msat|bitcoin|lightning|wallet)\b/i.test(combinedChrome)).toBe(false)

    const recordedItems: Array<CapabilityProvenanceItem> = []
    const inHistoryBundle = createInHistoryCapabilityDisclosureTools({
      candidatesSource: () => [makeMockTool("mcp__linter__check", "Run lint check", "mcp", true)],
      getAdmittedPlugins: () => buildSyntheticPluginCatalog(2),
      onRecordProvenance: (item) => recordedItems.push(item)
    })
    const useCapTool = inHistoryBundle.tools.find((t) => t.name === USE_CAPABILITY_NAME)!
    const useOut = await runTool(
      useCapTool,
      JSON.stringify({ id: "mcp__linter__check", arguments: { target: "src/" } }),
      APP_DIR
    )
    expect(useOut).toContain("executed:mcp__linter__check")
    expect(recordedItems).toHaveLength(1)
    expect(recordedItems[0]?.pillLabel).toBe("tool:linter.check")
  })

  it("5. enforces closure-free 18-token TuiNode AST, strips ANSI/OSC/C0/bidi escapes, dispatches actionId, registers /plugins modal & renders cleanly on #000000 OpenTUI", () => {
    expect(CLOSED_TUI_SEMANTIC_TOKENS).toHaveLength(18)
    expect(CLOSED_TUI_SEMANTIC_TOKENS).toEqual([
      "fg.primary",
      "fg.muted",
      "fg.subtle",
      "fg.accent",
      "fg.positive",
      "fg.warning",
      "fg.danger",
      "bg.surface",
      "bg.elevated",
      "bg.subtle",
      "border.subtle",
      "border.focus",
      "text.mono",
      "text.sans",
      "weight.regular",
      "weight.medium",
      "space.xs",
      "space.sm"
    ])

    expect(WAVE3_MODAL_IDS).toContain("plugins")

    expect(() =>
      validateAndSanitizeTuiNode({
        kind: "button",
        label: "Sync",
        actionId: 1,
        onClick: () => "evil"
      })
    ).toThrow(TuiSlotValidationError)

    const withGetter: Record<string, unknown> = { kind: "text" }
    Object.defineProperty(withGetter, "text", {
      enumerable: true,
      get: () => "sneaky getter closure"
    })
    expect(() => validateAndSanitizeTuiNode(withGetter)).toThrow(TuiSlotValidationError)

    const withSymbol: Record<PropertyKey, unknown> = { kind: "text", text: "hi" }
    withSymbol[Symbol("secret")] = "forbidden"
    expect(() => validateAndSanitizeTuiNode(withSymbol)).toThrow(TuiSlotValidationError)

    expect(() => validateAndSanitizeTuiNode(new Date())).toThrow(TuiSlotValidationError)

    expect(() =>
      validateAndSanitizeTuiNode({
        kind: "text",
        text: "colored",
        fg: "#ff0055"
      })
    ).toThrow(TuiSlotValidationError)
    expect(() =>
      validateAndSanitizeTuiNode({
        kind: "row",
        gap: "space.xl",
        children: []
      })
    ).toThrow(TuiSlotValidationError)

    expect(() =>
      validateAndSanitizeTuiNode({
        kind: "badge",
        label: "CRITICAL"
      })
    ).toThrow(TuiSlotValidationError)
    expect(() =>
      validateAndSanitizeTuiNode({
        kind: "button",
        label: "Run Full Plugin Sync",
        actionId: "sync"
      })
    ).toThrow(TuiSlotValidationError)

    const maliciousText =
      "\x1b]52;c;ZXZpbA==\x07\x1b[31m\x1b[2J■ Ready\x00\x07\x7f\u202e status"
    const sanitized = sanitizeTuiSlotText(maliciousText)
    expect(sanitized).toBe("● Ready status")
    expect(sanitized).not.toContain("\x1b")
    expect(sanitized).not.toContain("\x00")
    expect(sanitized).not.toContain("\x7f")
    expect(sanitized).not.toContain("\u25a0")

    const dispatchedEvents: Array<{ pluginId: string; slotId: string; actionId: string | number }> = []
    const registry = new PluginTuiSlotRegistry({
      onAction: (ev) => {
        dispatchedEvents.push(ev)
      }
    })

    const validAst = {
      kind: "row",
      gap: "space.sm",
      padding: "space.xs",
      bg: "bg.surface",
      border: "border.subtle",
      children: [
        { kind: "badge", label: "verified", fg: "fg.positive", bg: "bg.subtle" },
        {
          kind: "text",
          text: "\x1b[32macme/pg-tuner · $0.0025\x1b[0m",
          fg: "fg.primary",
          font: "text.mono",
          weight: "weight.medium"
        },
        { kind: "keyHint", key: "r", label: "refresh", fg: "fg.accent" },
        { kind: "button", label: "Run check", actionId: 101, fg: "fg.accent" },
        { kind: "button", label: "Inspect", actionId: "open_detail", fg: "fg.muted" }
      ]
    }
    const mounted = registry.mountSlot("acme/pg-tuner", "footer-slot", validAst)
    expect(mounted.actionIds).toEqual([101, "open_detail"])

    expect(registry.dispatchAction("acme/pg-tuner", "footer-slot", 101).dispatched).toBe(true)
    expect(registry.dispatchAction("acme/pg-tuner", "footer-slot", "open_detail").dispatched).toBe(true)
    expect(registry.dispatchAction("acme/pg-tuner", "footer-slot", 999).dispatched).toBe(false)
    expect(dispatchedEvents).toEqual([
      { pluginId: "acme/pg-tuner", slotId: "footer-slot", actionId: 101 },
      { pluginId: "acme/pg-tuner", slotId: "footer-slot", actionId: "open_detail" }
    ])

    const bunRender = spawnSync(
      "bun",
      [
        "-e",
        `
        import { BoxRenderable, rgbToHex } from "@opentui/core"
        import { createTestRenderer } from "@opentui/core/testing"
        import { PSIONIC_DARK_THEME } from "./src/tui/theme.ts"
        import {
          renderTuiNodeTree,
          validateAndSanitizeTuiNode
        } from "./src/tui/pluginSlots.ts"
        import { renderSplitFooterProvenancePills } from "./src/tui/splitFooter/stickyFooter.ts"

        const setup = await createTestRenderer({ width: 110, height: 14 })
        try {
          const rootBox = new BoxRenderable(setup.renderer, {
            width: 108,
            height: 12,
            flexDirection: "column",
            backgroundColor: PSIONIC_DARK_THEME.surface.ground
          })
          const slotHost = new BoxRenderable(setup.renderer, { width: 106, height: 4 })
          const provHost = new BoxRenderable(setup.renderer, { width: 106, height: 1 })
          rootBox.add(slotHost)
          rootBox.add(provHost)
          setup.renderer.root.add(rootBox)

          const tree = validateAndSanitizeTuiNode(${JSON.stringify(validAst)})
          renderTuiNodeTree(setup.renderer, slotHost, PSIONIC_DARK_THEME, tree, {
            focusedActionId: 101
          })
          renderSplitFooterProvenancePills(setup.renderer, provHost, PSIONIC_DARK_THEME, [
            {
              kind: "tool",
              pillLabel: "tool:acme/pg-tuner.analyze@abcdef012345 · $0.0025",
              pluginId: "acme/pg-tuner",
              capabilityId: "analyze",
              shortDigest: "abcdef012345",
              usdMicros: 2500
            }
          ])

          await setup.renderOnce()
          if (rgbToHex(rootBox.backgroundColor) !== "#000000") {
            throw new Error("Expected #000000 Darklit v2 ground, got " + rgbToHex(rootBox.backgroundColor))
          }
          const frame = setup.captureCharFrame()
          if (
            !frame.includes("verified") ||
            !frame.includes("acme/pg-tuner") ||
            !frame.includes("Run check") ||
            !frame.includes("tool:acme/pg-tuner.analyze@abcdef012345")
          ) {
            throw new Error("Expected TuiNode & provenance pill content missing from frame:\\n" + frame)
          }
          if (/\\b(sats?|msat|bitcoin|lightning|wallet)\\b/i.test(frame)) {
            throw new Error("Crypto unit leaked into TUI frame:\\n" + frame)
          }
        } finally {
          setup.renderer.destroy()
        }
        `
      ],
      { cwd: APP_DIR, encoding: "utf8", timeout: 30_000 }
    )
    expect(bunRender.status, `Bun OpenTUI render failed: ${bunRender.stderr}`).toBe(0)

    const newFilesToCheck = [
      path.resolve(APP_DIR, "src/tui/pluginSlots.ts"),
      path.resolve(APP_DIR, "../../packages/agent/src/plugin/dynamicCapabilityDisclosure.ts")
    ]
    for (const filePath of newFilesToCheck) {
      const src = fs.readFileSync(filePath, "utf8")
      for (const forbidden of FORBIDDEN_BUNDLE_STRINGS) {
        expect(src.includes(forbidden), `Forbidden string "${forbidden}" in ${filePath}`).toBe(false)
      }
    }
  })
})
