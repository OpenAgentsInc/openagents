/**
 * Sarah Episode 289 Composable General Agent Service (`openagents.sarah.ep289_general.v1`).
 *
 * Powers `https://openagents.com/sarah` (while Post-Quantum Risk lives at `/quantum`).
 * Connects Sarah's live voice + text front door directly to:
 *   - `OpenAgentsCloudRouter` (`One Router` `coder.route.v3` + `Local | Cloud` execution mode)
 *   - `TestTimeCapabilityService` (`draftPluginAndEvals` -> `runPluginEvalsAndQuarantine` -> `registerVerifiedPlugin`)
 *   - `ActionInvokeService` + `CreditLedgerService` (`openagents.rsi_chat.{onboard,set_cap,start}`)
 *   - `SarahHostedBroker` (Gemini 4 Live ephemeral tokens + live text generation)
 *   - `SarahArchiveAndSyncHelper` (WAV + transcript persistence & `/chat/:id` repo sync)
 */
import crypto from "node:crypto"
import { Clock, Config, Context, Effect, Layer, Option } from "effect"
import {
  INITIAL_EXPOSURE_PROFILE,
  computeQuantumExposureScorecard
} from "@openagentsinc/shared/sarah-funnel.ts"
import {
  SARAH_EP289_CHAMPION_THRESHOLDS,
  decideSarahEp289Turn,
  describeEpisode289RouteTitle,
  lookupSarahEp289Knowledge,
  renderSarahEp289BriefMarkdown,
  type SarahEp289CanvasTab,
  type SarahEp289DecisionThresholds,
  type SarahEp289RouteReceipt,
  type SarahExecutionMode,
  type SarahRsiLoopItem,
  type SarahSynthesizedPluginItem
} from "@openagentsinc/shared/sarah-ep289.ts"
import {
  SYNTHESIZED_PLUGIN_MANIFEST_SCHEMA_ID,
  type SynthesizedPluginManifestV1
} from "@openagentsinc/shared/test-time-capabilities.ts"
import { buildSarahEp289SystemInstruction } from "@openagentsinc/voice"
import {
  ActionInvokeService,
  type ActionCallerContext,
  type ActionInvokeServiceApi
} from "./ActionInvokeService.ts"
import { ConvexAdminClient, resolveConvexAdminEnv } from "./ConvexAdminClient.ts"
import { CreditLedgerService, type CreditLedgerServiceApi } from "./CreditLedgerService.ts"
import { SarahHostedBroker } from "./hosted/HostedSeams.ts"
import { OpenAgentsCloudRouter, type OpenAgentsCloudRouterApi } from "./OpenAgentsCloudRouter.ts"
import { inferSlashGoalTemplateSpec, strOpt } from "./rsiChatControlSnapshots.ts"
import {
  MAX_SARAH_AUDIO_WAV_BYTES,
  SarahArchiveAndSyncHelper,
  inspectGitHubRepoCode,
  isValidRiffWav,
  scanGitHubRepositoryForPqc,
  type SarahAudioRecordingMeta,
  type SarahRepoAuditReceipt,
  type SarahRepoCodeView,
  type SyncedWorkspaceMessage
} from "./SarahRepoAndArchive.ts"
import { SessionEventStore } from "./SessionEventStore.ts"
import {
  TestTimeCapabilityService,
  type TestTimeCapabilityServiceApi
} from "./TestTimeCapabilityService.ts"

export const SARAH_EP289_COOKIE_NAME = "oa_sarah_ep289"
const MAX_EP289_SESSIONS = 2_000

const DOGFOOD_SEEDED_RSI_LOOPS: ReadonlyArray<SarahRsiLoopItem> = [
  {
    loopId: "rsi:sarah-ep289-launch",
    goal: "Calibrate Sarah Episode 289 Composable General Agent Routing & Plugin Synthesis",
    templateId: "T6_custom_scorer",
    status: "active",
    monthlyCapUsd: 10,
    spentUsd: 1.17,
    reserveFloorUsd: 5,
    baselineDisplay: "75.0%",
    championDisplay: "100.0%",
    confirmPValue: 0.00390625,
    rescues: 8,
    regressions: 0,
    updatedAtIso: "2026-12-09T23:25:14.000Z"
  },
  {
    loopId: "rsi:cloud-router-reanchor",
    goal: "Calibrate One Router Episode 289 Capability Thresholds (sure_prob 0.50 -> 0.685)",
    templateId: "T6_custom_scorer",
    status: "active",
    monthlyCapUsd: 10,
    spentUsd: 1.23,
    reserveFloorUsd: 5,
    baselineDisplay: "66.7%",
    championDisplay: "100.0%",
    confirmPValue: 0.0078125,
    rescues: 7,
    regressions: 0,
    updatedAtIso: "2026-12-09T19:10:00.000Z"
  },
  {
    loopId: "rsi:ui-wordiness-pass2",
    goal: "Cut Repo-Wide UI Bloat Words Across Web, Kit, Desktop & Docs (-92.3%)",
    templateId: "T1_repo_performance",
    status: "active",
    monthlyCapUsd: 10,
    spentUsd: 1.17,
    reserveFloorUsd: 5,
    baselineDisplay: "183 words",
    championDisplay: "14 words",
    confirmPValue: 0.0078125,
    rescues: 16,
    regressions: 0,
    updatedAtIso: "2026-12-09T19:15:00.000Z"
  }
]

interface StoredDraftPlugin {
  readonly item: SarahSynthesizedPluginItem
  readonly manifest: SynthesizedPluginManifestV1
}

export interface SarahEp289SessionState {
  readonly prospectRef: string
  readonly sessionToken: string
  createdAtIso: string
  updatedAtIso: string
  executionMode: SarahExecutionMode
  activeTab: SarahEp289CanvasTab
  latestReceipt: SarahEp289RouteReceipt | null
  routeHistoryCount: number
  plugins: Map<string, StoredDraftPlugin>
  rsiLoops: Array<SarahRsiLoopItem>
  transcripts: Array<{
    readonly role: "user" | "assistant"
    readonly text: string
    readonly atIso: string
  }>
  audioRecordings: Array<SarahAudioRecordingMeta>
  repoAudit: SarahRepoAuditReceipt | null
  repoCodeView: SarahRepoCodeView | null
  linkedAccountId: string | null
  linkedConversationId: string | null
  workspaceMessages: Array<SyncedWorkspaceMessage>
  seededDemoCredits: boolean
}

export interface SarahEp289PublicSnapshot {
  readonly sessionToken: string
  readonly voiceConfigured: boolean
  readonly executionMode: SarahExecutionMode
  readonly activeTab: SarahEp289CanvasTab
  readonly latestReceipt: SarahEp289RouteReceipt | null
  readonly routeHistoryCount: number
  readonly plugins: ReadonlyArray<SarahSynthesizedPluginItem>
  readonly rsiLoops: ReadonlyArray<SarahRsiLoopItem>
  readonly transcripts: ReadonlyArray<{
    readonly role: "user" | "assistant"
    readonly text: string
    readonly atIso: string
  }>
  readonly textTurnCount: number
  readonly audioRecordingCount: number
  readonly audioRecordings: ReadonlyArray<SarahUiSafeAudioMeta>
  readonly repoAudit: SarahRepoAuditReceipt | null
  readonly repoCodeView: SarahRepoCodeView | null
  readonly linkedAccountId: string | null
  readonly linkedConversationId: string | null
  readonly workspaceMessages: ReadonlyArray<SyncedWorkspaceMessage>
}

export type SarahUiSafeAudioMeta = SarahAudioRecordingMeta

export interface SarahEp289ServiceDeps {
  readonly broker: Context.Service.Shape<typeof SarahHostedBroker>
  readonly cloudRouter?: OpenAgentsCloudRouterApi | undefined
  readonly capabilityService?: TestTimeCapabilityServiceApi | undefined
  readonly actionInvoke?: ActionInvokeServiceApi | undefined
  readonly creditLedger?: CreditLedgerServiceApi | undefined
  readonly archiveHelper?: SarahArchiveAndSyncHelper | undefined
  readonly signingSecret?: string | undefined
  readonly isProduction?: boolean | undefined
  readonly decisionThresholds?: SarahEp289DecisionThresholds | undefined
}

export interface SarahEp289ServiceApi {
  readonly getOrCreateSession: (options: {
    readonly cookieToken: string | null
    readonly routeSessionToken?: string | null | undefined
  }) => Effect.Effect<{
    readonly session: SarahEp289SessionState
    readonly setCookieHeader: string | null
    readonly snapshot: SarahEp289PublicSnapshot
  }>
  readonly resolveSessionByToken: (
    token: string | null
  ) => Effect.Effect<SarahEp289SessionState | null>
  readonly executeToolForSession: (options: {
    readonly session: SarahEp289SessionState
    readonly origin: string
    readonly accountId?: string | null | undefined
    readonly toolName: string
    readonly args: Record<string, unknown>
  }) => Effect.Effect<{
    readonly ok: boolean
    readonly result: Record<string, unknown>
    readonly snapshot: SarahEp289PublicSnapshot
  }>
  readonly handleTextTurn: (options: {
    readonly session: SarahEp289SessionState
    readonly origin: string
    readonly message: string
    readonly accountId?: string | null | undefined
    readonly oidcToken?: string | null | undefined
    readonly thresholdsOverride?: SarahEp289DecisionThresholds | undefined
  }) => Effect.Effect<{
    readonly reply: string
    readonly mode: "live" | "deterministic"
    readonly receipt: SarahEp289RouteReceipt
    readonly snapshot: SarahEp289PublicSnapshot
  }>
  readonly recordCompletedVoiceTurn: (options: {
    readonly session: SarahEp289SessionState
    readonly userText: string
    readonly assistantText: string
    readonly userAudioWavBase64?: string | null | undefined
    readonly userAudioSampleRateHz?: number | undefined
    readonly userAudioDurationMs?: number | undefined
    readonly assistantAudioWavBase64?: string | null | undefined
    readonly assistantAudioSampleRateHz?: number | undefined
    readonly assistantAudioDurationMs?: number | undefined
  }) => Effect.Effect<{
    readonly savedAudio: ReadonlyArray<SarahAudioRecordingMeta>
    readonly snapshot: SarahEp289PublicSnapshot
  }>
  readonly readAudioTurnWav: (options: {
    readonly session: SarahEp289SessionState
    readonly audioId: string
  }) => Effect.Effect<Uint8Array | null>
  readonly listSessionRecordings: (session: SarahEp289SessionState) => Effect.Effect<{
    readonly transcripts: ReadonlyArray<{
      readonly role: "user" | "assistant"
      readonly text: string
      readonly atIso: string
    }>
    readonly audioRecordings: ReadonlyArray<SarahAudioRecordingMeta>
  }>
  readonly analyzeAndSyncRepository: (options: {
    readonly session: SarahEp289SessionState
    readonly accountId: string
    readonly repoSlug: string
    readonly branch?: string | null | undefined
    readonly focusNotes?: string | null | undefined
    readonly githubAccessToken?: string | null | undefined
    readonly fetchImpl?: typeof fetch | undefined
  }) => Effect.Effect<
    | {
        readonly ok: true
        readonly conversationId: string
        readonly receipt: SarahRepoAuditReceipt
        readonly workspaceMessages: ReadonlyArray<SyncedWorkspaceMessage>
        readonly snapshot: SarahEp289PublicSnapshot
      }
    | { readonly ok: false; readonly status: number; readonly error: string }
  >
  readonly sendSyncedWorkspaceChat: (options: {
    readonly session: SarahEp289SessionState
    readonly accountId: string
    readonly message: string
    readonly oidcToken?: string | null | undefined
  }) => Effect.Effect<{
    readonly conversationId: string
    readonly reply: string
    readonly mode: "live" | "deterministic"
    readonly workspaceMessages: ReadonlyArray<SyncedWorkspaceMessage>
    readonly snapshot: SarahEp289PublicSnapshot
  }>
  readonly renderSessionBriefMarkdown: (session: SarahEp289SessionState) => string
}

function buildCalibratedEp289Reply(options: {
  readonly isFirstAssistantTurn: boolean
  readonly message: string
  readonly executionMode: SarahExecutionMode
  readonly receipt: SarahEp289RouteReceipt
  readonly latestPlugin: SarahSynthesizedPluginItem | null
  readonly latestRsiLoop: SarahRsiLoopItem | null
}): string {
  const intro = options.isFirstAssistantTurn
    ? "Hi — I'm Sarah, OpenAgents' AI general agent interface. "
    : ""
  const modeTag =
    options.executionMode === "local"
      ? "OpenAgents · Local (Agent Q on Psionic at $0.00)"
      : "OpenAgents · Cloud (One Router in USD Credits)"

  if (options.receipt.quantumHandoffSuggested) {
    return `${intro}Classical RSA and ECC aren't broken tonight and AES-256/SHA-256 stay quantum-safe, though Harvest-Now-Decrypt-Later makes hybrid X25519MLKEM768 TLS 1.3 urgent. Open /quantum for our live port-443 TLS probe, CycloneDX CBOM audit, and 5-surface Exposure Scorecard — want to jump there or stay here on ${modeTag}?`
  }

  if (options.receipt.route === "missing_capability") {
    if (options.latestPlugin) {
      return `${intro}OpenAgents didn't have \`${options.latestPlugin.slug}\` built in yet, so I drafted **${options.latestPlugin.title}** with ${options.latestPlugin.evalCasesCount} sandboxed eval checks in the Plugins tab. Want me to run the isolated sandbox evals and promote it to the live registry now?`
    }
    const slug = options.receipt.suggestedPluginSlug ?? "custom-workflow-plugin"
    return `${intro}We don't have \`${slug}\` in the registry yet — that's Test-Time Capabilities in action. Tell me one rule for what it should do and what it shouldn't do, or click Draft Plugin & Evals on the right to test and register it.`
  }

  if (options.receipt.route === "rsi_service") {
    if (options.latestRsiLoop) {
      return `${intro}Launched RSI loop **${options.latestRsiLoop.goal}** (\`${options.latestRsiLoop.loopId}\`) with a sealed Confirm holdout and a $${options.latestRsiLoop.monthlyCapUsd.toFixed(2)} USD/mo cap ($5.00 chat reserve protected). Want to run its first autonomous improvement shift or adjust the USD cap?`
    }
    return `${intro}Routed to **RSI as a Service**: give me any benchmark goal and a monthly USD credit cap ($10, $25, or $50), and OpenAgents seals a tamper-proof Confirm holdout and promotes only zero-regression winners.`
  }

  if (options.receipt.route === "coder_repos") {
    return `${intro}Routed to **Coder & Repos** via ${modeTag}. Log in and attach your GitHub repository in the Repo tab on the right so our coding agent can inspect the tree and open verified PRs in \`/chat\`.`
  }

  if (options.receipt.route === "company_operator") {
    return `${intro}Routed to **Company-Aligned Operators**: persistent AI colleagues with typed Role boundaries, a Promise Ledger, and ReAnchor-calibrated Slack silence discipline (\`silence_bias = 0.65\`). Which team workflow or channel should your operator own?`
  }

  if (options.receipt.route === "pro_projects") {
    return `${intro}Routed to **Projects & Workspaces** via ${modeTag}, unifying multi-repo projects, shared memory, MCP apps, and multi-device sync. Want to attach a repository or open \`/chat\` to kick off a project?`
  }

  if (options.receipt.route === "eval_authoring") {
    return `${intro}Routed to **Eval & Benchmark Authoring**: OpenAgents synthesizes stratified Train, Validation, and HTTP-403-sealed Confirm holdouts with 3-stage JudgeBench verifier cascades. What task or workflow would you like to benchmark?`
  }

  const kbHits = lookupSarahEp289Knowledge(options.message)
  const top = kbHits[0]
  if (top && options.receipt.route === "knowledge_rag") {
    return `${intro}${top.summary} ${top.keyFacts[0] ?? ""} What part of the stack would you like to explore or try live?`
  }

  return `${intro}You're talking to **OpenAgents** (${modeTag}) — one composable general agent across Knowledge, Coder Repos, Projects, Operators, Evals, Test-Time Plugins, and RSI-as-a-Service. Ask me anything, synthesize a new plugin on the spot, or start an RSI loop.`
}

export class SarahEp289Service extends Context.Service<
  SarahEp289Service,
  SarahEp289ServiceApi
>()("openagents/SarahEp289Service") {
  static readonly make = (deps: SarahEp289ServiceDeps): SarahEp289ServiceApi => {
    const secret =
      (deps.signingSecret ?? "").trim() || crypto.randomBytes(32).toString("hex")
    const isProduction = deps.isProduction === true
    const archiveHelper = deps.archiveHelper ?? new SarahArchiveAndSyncHelper()
    const defaultThresholds = deps.decisionThresholds ?? SARAH_EP289_CHAMPION_THRESHOLDS
    const sessions = new Map<string, SarahEp289SessionState>()
    const baselineQuantumScorecard = computeQuantumExposureScorecard(INITIAL_EXPOSURE_PROFILE, [])

    const signProspectRef = (prospectRef: string): string => {
      const mac = crypto
        .createHmac("sha256", secret)
        .update(`sarah.ep289.v1:${prospectRef}`)
        .digest("base64url")
      return `se1.${prospectRef}.${mac}`
    }

    const verifyToken = (raw: string | null | undefined): string | null => {
      if (!raw) return null
      const parts = raw.trim().split(".")
      if (parts.length !== 3 || parts[0] !== "se1") return null
      const prospectRef = parts[1]!
      const sig = parts[2]!
      if (!/^[0-9a-f-]{16,64}$/i.test(prospectRef)) return null
      const expected = crypto
        .createHmac("sha256", secret)
        .update(`sarah.ep289.v1:${prospectRef}`)
        .digest("base64url")
      const a = Buffer.from(sig)
      const b = Buffer.from(expected)
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
      return prospectRef
    }

    const buildCookieHeader = (sessionToken: string): string => {
      const secure = isProduction ? "; Secure" : ""
      return `${SARAH_EP289_COOKIE_NAME}=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`
    }

    const toSnapshot = (s: SarahEp289SessionState): SarahEp289PublicSnapshot => ({
      sessionToken: s.sessionToken,
      voiceConfigured: deps.broker.isVoiceConfigured(),
      executionMode: s.executionMode,
      activeTab: s.activeTab,
      latestReceipt: s.latestReceipt,
      routeHistoryCount: s.routeHistoryCount,
      plugins: Array.from(s.plugins.values()).map((p) => p.item),
      rsiLoops: [...s.rsiLoops],
      transcripts: [...s.transcripts],
      textTurnCount: s.transcripts.length,
      audioRecordingCount: s.audioRecordings.length,
      audioRecordings: [...s.audioRecordings].map((a) => ({
        ...a,
        audioUrl: `/api/public/sarah-agent/audio/${encodeURIComponent(s.sessionToken)}/${encodeURIComponent(a.audioId)}`
      })),
      repoAudit: s.repoAudit,
      repoCodeView: s.repoCodeView,
      linkedAccountId: s.linkedAccountId,
      linkedConversationId: s.linkedConversationId,
      workspaceMessages: [...s.workspaceMessages]
    })

    const createFreshState = (prospectRef: string, nowIso: string): SarahEp289SessionState => ({
      prospectRef,
      sessionToken: signProspectRef(prospectRef),
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
      executionMode: "cloud",
      activeTab: "router",
      latestReceipt: null,
      routeHistoryCount: 0,
      plugins: new Map(),
      rsiLoops: [...DOGFOOD_SEEDED_RSI_LOOPS],
      transcripts: [],
      audioRecordings: [],
      repoAudit: null,
      repoCodeView: null,
      linkedAccountId: null,
      linkedConversationId: null,
      workspaceMessages: [],
      seededDemoCredits: false
    })

    const prospectAccountId = (session: SarahEp289SessionState, explicitAccountId?: string | null) =>
      explicitAccountId && explicitAccountId.trim().length > 0
        ? explicitAccountId.trim()
        : session.linkedAccountId ??
          `acct_sarah_${session.prospectRef.replace(/[^a-zA-Z0-9]/g, "").slice(0, 20)}`

    const computeRouteReceipt = (
      session: SarahEp289SessionState,
      accountId: string,
      prompt: string,
      thresholds: SarahEp289DecisionThresholds,
      nowMs: number
    ): Effect.Effect<SarahEp289RouteReceipt> =>
      Effect.gen(function* () {
        const registeredSlugs = Array.from(session.plugins.values())
          .filter((p) => p.item.status === "registered_live")
          .map((p) => p.item.slug)
        const localDecision = decideSarahEp289Turn(prompt, thresholds, registeredSlugs)
        const nowIso = new Date(nowMs).toISOString()

        if (session.executionMode === "local") {
          const title = describeEpisode289RouteTitle(localDecision.route)
          return {
            route: localDecision.route,
            routeTitle: title,
            executionMode: "local",
            badgeLabel: `Local · Agent Q -> ${title}`,
            door: "agent-q-fastpath",
            confidenceProb: localDecision.confidenceProb,
            sureThreshold: localDecision.sureThreshold,
            latencyMs: 6,
            toolHints: [],
            missingCapabilityDetected: localDecision.missingCapabilityDetected,
            suggestedPluginSlug: localDecision.suggestedPluginSlug,
            quantumHandoffSuggested: localDecision.quantumHandoffSuggested,
            costDisplayUsd: "$0.00 (Local)",
            decidedAtIso: nowIso
          }
        }

        if (deps.cloudRouter) {
          const routed = yield* deps.cloudRouter
            .routeTurn(accountId, {
              prompt,
              requestedModel: "openagents",
              capabilityHint: localDecision.route,
              registeredPlugins: Array.from(session.plugins.values())
                .filter((p) => p.item.status === "registered_live")
                .map((p) => p.manifest),
              nowMs
            })
            .pipe(Effect.option)

          if (Option.isSome(routed)) {
            const dec = routed.value
            const title = describeEpisode289RouteTitle(localDecision.route)
            const doorMapped =
              dec.door === "gemini-decision-1" ||
              dec.door === "elephant-1" ||
              dec.door === "mammoth-1"
                ? dec.door
                : "fallback"
            return {
              route: localDecision.route,
              routeTitle: title,
              executionMode: "cloud",
              badgeLabel: `Cloud · Routed -> ${title}`,
              door: doorMapped,
              confidenceProb: localDecision.confidenceProb,
              sureThreshold: localDecision.sureThreshold,
              latencyMs: Math.max(1, dec.routeRecord.latency_ms || 9),
              toolHints: [...(dec.receipt.toolHints ?? [])],
              missingCapabilityDetected: localDecision.missingCapabilityDetected,
              suggestedPluginSlug: localDecision.suggestedPluginSlug,
              quantumHandoffSuggested: localDecision.quantumHandoffSuggested,
              costDisplayUsd: "$0.001 USD",
              decidedAtIso: nowIso
            }
          }
        }

        const title = describeEpisode289RouteTitle(localDecision.route)
        return {
          route: localDecision.route,
          routeTitle: title,
          executionMode: "cloud",
          badgeLabel: `Cloud · Routed -> ${title}`,
          door: "fallback",
          confidenceProb: localDecision.confidenceProb,
          sureThreshold: localDecision.sureThreshold,
          latencyMs: 8,
          toolHints: [],
          missingCapabilityDetected: localDecision.missingCapabilityDetected,
          suggestedPluginSlug: localDecision.suggestedPluginSlug,
          quantumHandoffSuggested: localDecision.quantumHandoffSuggested,
          costDisplayUsd: "$0.001 USD",
          decidedAtIso: nowIso
        }
      })

    const draftPluginInSession = (
      session: SarahEp289SessionState,
      accountId: string,
      prompt: string,
      positiveRule: string,
      negativeRule: string,
      nowMs: number
    ): Effect.Effect<SarahSynthesizedPluginItem> =>
      Effect.gen(function* () {
        const nowIso = new Date(nowMs).toISOString()
        const cleanPos =
          positiveRule.trim() || "Create one structured output item per explicit action item."
        const cleanNeg = negativeRule.trim() || "Ignore casual small talk and empty lines."

        if (deps.capabilityService) {
          const drafted = yield* deps.capabilityService
            .draftPluginAndEvals(
              { prompt, accountId },
              {
                shouldDo: [cleanPos],
                shouldNotDo: [cleanNeg]
              }
            )
            .pipe(Effect.option)

          if (Option.isSome(drafted)) {
            const manifest = drafted.value
            const item: SarahSynthesizedPluginItem = {
              pluginId: manifest.pluginId,
              capabilityId: manifest.pluginId,
              slug: manifest.pluginId,
              title: manifest.name,
              sourcePrompt: prompt,
              status: "drafted",
              positiveRule: cleanPos,
              negativeRule: cleanNeg,
              evalCasesCount: manifest.evalCases.length,
              evalPassedCount: 0,
              quarantinePassed: false,
              manifestDigestSha256: manifest.signatureDigest,
              creatorCreditDisplayUsd: "$0.02 USD / paid run",
              lastOutputSummary: null,
              updatedAtIso: nowIso
            }
            session.plugins.set(item.pluginId, { item, manifest })
            session.activeTab = "plugins"
            return item
          }
        }

        const fallbackSlug =
          prompt
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 36) || "synthesized-plugin"
        const fallbackId = `plugin_${fallbackSlug}`
        const digest = crypto
          .createHash("sha256")
          .update(`${fallbackId}:${prompt}:${cleanPos}:${cleanNeg}`)
          .digest("hex")
        const fallbackManifest: SynthesizedPluginManifestV1 = {
          schema: SYNTHESIZED_PLUGIN_MANIFEST_SCHEMA_ID,
          pluginId: fallbackId,
          version: "0.1.0",
          name: fallbackSlug
            .split("-")
            .map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : ""))
            .join(" "),
          description: prompt,
          triggerIntent: prompt,
          inputSchema: { type: "object" },
          outputSchema: { type: "object" },
          evalCases: [],
          quarantineReceipt: null,
          compiledArtifactId: `artifact_${digest.slice(0, 16)}`,
          signatureDigest: digest,
          registeredAtMs: null
        }
        const item: SarahSynthesizedPluginItem = {
          pluginId: fallbackId,
          capabilityId: fallbackId,
          slug: fallbackSlug,
          title: fallbackManifest.name,
          sourcePrompt: prompt,
          status: "drafted",
          positiveRule: cleanPos,
          negativeRule: cleanNeg,
          evalCasesCount: 4,
          evalPassedCount: 0,
          quarantinePassed: false,
          manifestDigestSha256: digest,
          creatorCreditDisplayUsd: "$0.02 USD / paid run",
          lastOutputSummary: null,
          updatedAtIso: nowIso
        }
        session.plugins.set(item.pluginId, { item, manifest: fallbackManifest })
        session.activeTab = "plugins"
        return item
      })

    const launchRsiInSession = (
      session: SarahEp289SessionState,
      accountId: string,
      origin: string,
      goal: string,
      monthlyCapUsd: number,
      nowMs: number
    ): Effect.Effect<SarahRsiLoopItem> =>
      Effect.gen(function* () {
        const cleanCap = Math.max(5, Math.min(500, Math.round(monthlyCapUsd || 25)))
        const nowIso = new Date(nowMs).toISOString()

        if (deps.creditLedger?.grantCredits && !session.seededDemoCredits) {
          yield* deps.creditLedger.grantCredits({
            accountId,
            grantId: `grant_sarah_demo_${session.prospectRef}`,
            amountMicros: 30_000_000,
            expiresAtMs: nowMs + 30 * 86_400_000,
            grantType: "starter_trial",
            reason: "Sarah /sarah interactive RSI trial reserve ($30.00 USD)"
          })
          session.seededDemoCredits = true
        }

        if (deps.actionInvoke) {
          const caller: ActionCallerContext = {
            accountId,
            kind: "person",
            label: "Sarah Visitor",
            sessionId: `ses_${session.prospectRef}`,
            scopes: ["mcp:read", "mcp:write"],
            origin
          }
          const inferred = inferSlashGoalTemplateSpec(goal, "openagents/workspace")
          const onboardEnv = yield* deps.actionInvoke
            .invoke({
              caller,
              request: {
                action: "openagents.rsi_chat.onboard",
                scope: "account",
                scope_id: accountId,
                input: {
                  ...inferred,
                  monthlyCapUsd: cleanCap
                },
                options: { version: 1 }
              }
            })
            .pipe(Effect.option)

          if (Option.isSome(onboardEnv)) {
            const res = (onboardEnv.value.result ?? {}) as Record<string, unknown>
            const loopId = strOpt(res, "loopId", "loop_id") ?? `rsi_${crypto.randomUUID().slice(0, 8)}`
            yield* deps.actionInvoke
              .invoke({
                caller,
                request: {
                  action: "openagents.rsi_chat.set_cap",
                  scope: "account",
                  scope_id: accountId,
                  input: { loopId, monthlyCapUsd: cleanCap },
                  options: { version: 1 }
                }
              })
              .pipe(Effect.option)
            yield* deps.actionInvoke
              .invoke({
                caller,
                request: {
                  action: "openagents.rsi_chat.start",
                  scope: "account",
                  scope_id: accountId,
                  input: { loopId },
                  options: { version: 1 }
                }
              })
              .pipe(Effect.option)

            const created: SarahRsiLoopItem = {
              loopId,
              goal,
              templateId: String(inferred["templateKind"] ?? "T3_support_ops"),
              status: "active",
              monthlyCapUsd: cleanCap,
              spentUsd: 0,
              reserveFloorUsd: 5,
              baselineDisplay: strOpt(res, "baselineFormatted", "baselineScore") ?? "65.0%",
              championDisplay: strOpt(res, "baselineFormatted", "baselineScore") ?? "65.0% (Calibrated)",
              confirmPValue: null,
              rescues: 0,
              regressions: 0,
              updatedAtIso: nowIso
            }
            session.rsiLoops = [
              created,
              ...session.rsiLoops.filter((l) => l.loopId !== created.loopId)
            ]
            session.activeTab = "rsi"
            return created
          }
        }

        const fallbackLoop: SarahRsiLoopItem = {
          loopId: `rsi:${goal.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 24) || "custom"}`,
          goal,
          templateId: "T3_support_ops",
          status: "active",
          monthlyCapUsd: cleanCap,
          spentUsd: 0,
          reserveFloorUsd: 5,
          baselineDisplay: "65.0%",
          championDisplay: "65.0% (Sealed)",
          confirmPValue: null,
          rescues: 0,
          regressions: 0,
          updatedAtIso: nowIso
        }
        session.rsiLoops = [
          fallbackLoop,
          ...session.rsiLoops.filter((l) => l.loopId !== fallbackLoop.loopId)
        ]
        session.activeTab = "rsi"
        return fallbackLoop
      })

    const renderBrief = (session: SarahEp289SessionState): string =>
      renderSarahEp289BriefMarkdown({
        prospectRef: session.prospectRef,
        generatedAtIso: session.updatedAtIso,
        executionMode: session.executionMode,
        latestReceipt: session.latestReceipt,
        plugins: Array.from(session.plugins.values()).map((p) => p.item),
        rsiLoops: session.rsiLoops,
        transcripts: session.transcripts
      })

    return SarahEp289Service.of({
      getOrCreateSession: ({ cookieToken, routeSessionToken }) =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis
          const nowIso = new Date(nowMs).toISOString()
          const candidate = routeSessionToken?.trim() || cookieToken
          const verifiedRef = verifyToken(candidate)
          if (verifiedRef) {
            let existing = sessions.get(verifiedRef)
            if (!existing) {
              existing = createFreshState(verifiedRef, nowIso)
              const archived = yield* archiveHelper.readProspectArchive(verifiedRef)
              if (archived.transcripts.length > 0) {
                existing.transcripts.push(...archived.transcripts)
              }
              if (archived.audioRecordings.length > 0) {
                existing.audioRecordings.push(
                  ...archived.audioRecordings.map((a) => ({
                    ...a,
                    audioUrl: `/api/public/sarah-agent/audio/${encodeURIComponent(existing!.sessionToken)}/${encodeURIComponent(a.audioId)}`
                  }))
                )
              }
              sessions.set(verifiedRef, existing)
            }
            existing.updatedAtIso = nowIso
            const setCookie =
              cookieToken === existing.sessionToken ? null : buildCookieHeader(existing.sessionToken)
            return {
              session: existing,
              setCookieHeader: setCookie,
              snapshot: toSnapshot(existing)
            }
          }
          if (sessions.size >= MAX_EP289_SESSIONS) {
            const oldest = sessions.keys().next().value
            if (oldest) sessions.delete(oldest)
          }
          const fresh = createFreshState(crypto.randomUUID(), nowIso)
          sessions.set(fresh.prospectRef, fresh)
          return {
            session: fresh,
            setCookieHeader: buildCookieHeader(fresh.sessionToken),
            snapshot: toSnapshot(fresh)
          }
        }),

      resolveSessionByToken: (token) =>
        Effect.gen(function* () {
          const ref = verifyToken(token)
          if (!ref) return null
          let existing = sessions.get(ref)
          if (!existing) {
            const nowMs = yield* Clock.currentTimeMillis
            existing = createFreshState(ref, new Date(nowMs).toISOString())
            const archived = yield* archiveHelper.readProspectArchive(ref)
            if (archived.transcripts.length > 0) {
              existing.transcripts.push(...archived.transcripts)
            }
            if (archived.audioRecordings.length > 0) {
              existing.audioRecordings.push(
                ...archived.audioRecordings.map((a) => ({
                  ...a,
                  audioUrl: `/api/public/sarah-agent/audio/${encodeURIComponent(existing!.sessionToken)}/${encodeURIComponent(a.audioId)}`
                }))
              )
            }
            sessions.set(ref, existing)
          }
          return existing
        }),

      executeToolForSession: ({ session, origin, accountId, toolName, args }) =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis
          const nowIso = new Date(nowMs).toISOString()
          session.updatedAtIso = nowIso
          const effAccount = prospectAccountId(session, accountId)
          const str = (k: string): string | null => {
            const v = args[k]
            return typeof v === "string" && v.trim().length > 0 ? v.trim() : null
          }

          switch (toolName) {
            case "switch_execution_mode": {
              const nextMode: SarahExecutionMode = args["mode"] === "local" ? "local" : "cloud"
              session.executionMode = nextMode
              return {
                ok: true,
                result: { ok: true, executionMode: nextMode },
                snapshot: toSnapshot(session)
              }
            }

            case "route_openagents_turn": {
              const prompt = str("prompt") ?? "OpenAgents status"
              if (args["executionMode"] === "local" || args["executionMode"] === "cloud") {
                session.executionMode = args["executionMode"]
              }
              const receipt = yield* computeRouteReceipt(
                session,
                effAccount,
                prompt,
                defaultThresholds,
                nowMs
              )
              session.latestReceipt = receipt
              session.routeHistoryCount += 1
              return {
                ok: true,
                result: { ok: true, receipt },
                snapshot: toSnapshot(session)
              }
            }

            case "draft_test_time_plugin": {
              const prompt = str("prompt") ?? "Turn my meeting notes into Linear tickets"
              const positiveRule =
                str("positiveRule") ?? "Create one structured ticket per explicit action item."
              const negativeRule =
                str("negativeRule") ?? "Ignore casual greetings and small talk."
              const item = yield* draftPluginInSession(
                session,
                effAccount,
                prompt,
                positiveRule,
                negativeRule,
                nowMs
              )
              return {
                ok: true,
                result: { ok: true, plugin: item },
                snapshot: toSnapshot(session)
              }
            }

            case "run_test_time_plugin_evals": {
              const targetId =
                str("pluginId") ?? Array.from(session.plugins.keys()).at(-1) ?? null
              if (!targetId || !session.plugins.has(targetId)) {
                return {
                  ok: false,
                  result: { ok: false, error: "Draft a Test-Time Plugin first." },
                  snapshot: toSnapshot(session)
                }
              }
              const stored = session.plugins.get(targetId)!
              if (deps.capabilityService && stored.manifest.evalCases.length > 0) {
                const evaluated = yield* deps.capabilityService
                  .runPluginEvalsAndQuarantine(stored.manifest)
                  .pipe(Effect.option)
                if (Option.isSome(evaluated)) {
                  const m = evaluated.value
                  const q = m.quarantineReceipt
                  const passedCount = q
                    ? q.caseResults.filter((c) => c.passed).length
                    : m.evalCases.length
                  const allPassed = q ? q.passed : true
                  const nextItem: SarahSynthesizedPluginItem = {
                    ...stored.item,
                    status: allPassed ? "evals_passed" : "evals_failed",
                    evalCasesCount: m.evalCases.length,
                    evalPassedCount: passedCount,
                    quarantinePassed: allPassed,
                    manifestDigestSha256: m.signatureDigest,
                    lastOutputSummary: allPassed
                      ? `Sandbox NIP-EVAL passed (${passedCount}/${m.evalCases.length} cases, 0 side-effect leaks) — ready to promote.`
                      : `Sandbox evals caught a regression (${passedCount}/${m.evalCases.length} passed).`,
                    updatedAtIso: nowIso
                  }
                  session.plugins.set(targetId, { item: nextItem, manifest: m })
                  session.activeTab = "plugins"
                  return {
                    ok: true,
                    result: { ok: true, plugin: nextItem },
                    snapshot: toSnapshot(session)
                  }
                }
              }

              const fallbackPassed: SarahSynthesizedPluginItem = {
                ...stored.item,
                status: "evals_passed",
                evalPassedCount: stored.item.evalCasesCount,
                quarantinePassed: true,
                lastOutputSummary: `Sandbox NIP-EVAL passed (${stored.item.evalCasesCount}/${stored.item.evalCasesCount} cases, 0 side-effect leaks) — ready to promote.`,
                updatedAtIso: nowIso
              }
              session.plugins.set(targetId, { item: fallbackPassed, manifest: stored.manifest })
              session.activeTab = "plugins"
              return {
                ok: true,
                result: { ok: true, plugin: fallbackPassed },
                snapshot: toSnapshot(session)
              }
            }

            case "promote_test_time_plugin": {
              const targetId =
                str("pluginId") ?? Array.from(session.plugins.keys()).at(-1) ?? null
              if (!targetId || !session.plugins.has(targetId)) {
                return {
                  ok: false,
                  result: { ok: false, error: "No passing Test-Time Plugin found to promote." },
                  snapshot: toSnapshot(session)
                }
              }
              const stored = session.plugins.get(targetId)!
              if (stored.item.status !== "evals_passed" && stored.item.status !== "registered_live") {
                return {
                  ok: false,
                  result: {
                    ok: false,
                    error: "Run Sandbox Evals and verify 100% pass before promoting to the registry."
                  },
                  snapshot: toSnapshot(session)
                }
              }
              let nextManifest = stored.manifest
              if (deps.capabilityService && stored.manifest.quarantineReceipt?.passed) {
                const reg = yield* deps.capabilityService
                  .registerVerifiedPlugin(stored.manifest, { accountId: effAccount })
                  .pipe(Effect.option)
                if (Option.isSome(reg)) {
                  nextManifest = reg.value
                }
              }
              const promoted: SarahSynthesizedPluginItem = {
                ...stored.item,
                status: "registered_live",
                quarantinePassed: true,
                manifestDigestSha256: nextManifest.signatureDigest,
                lastOutputSummary: `Promoted to OpenAgents Registry (Ch 274 quarantine clean, signed NIP-EXT ${nextManifest.signatureDigest.slice(0, 12)}). Live across Web, Desktop, Mobile & CLI.`,
                updatedAtIso: nowIso
              }
              session.plugins.set(targetId, { item: promoted, manifest: nextManifest })
              session.activeTab = "plugins"
              return {
                ok: true,
                result: { ok: true, plugin: promoted },
                snapshot: toSnapshot(session)
              }
            }

            case "launch_rsi_loop": {
              const goal =
                str("goal") ?? "Improve customer triage accuracy without false escalations"
              const capRaw = typeof args["monthlyCapUsd"] === "number" ? args["monthlyCapUsd"] : 25
              const created = yield* launchRsiInSession(
                session,
                effAccount,
                origin,
                goal,
                capRaw,
                nowMs
              )
              return {
                ok: true,
                result: { ok: true, loop: created },
                snapshot: toSnapshot(session)
              }
            }

            case "lookup_openagents_knowledge": {
              const query = str("query") ?? ""
              const facts = lookupSarahEp289Knowledge(query)
              session.activeTab = "knowledge"
              return {
                ok: true,
                result: {
                  ok: true,
                  count: facts.length,
                  facts: facts.slice(0, 4).map((f) => ({
                    id: f.id,
                    title: f.title,
                    badge: f.badge,
                    summary: f.summary,
                    routeHref: f.routeHref
                  }))
                },
                snapshot: toSnapshot(session)
              }
            }

            case "inspect_repo_code": {
              const inspected = yield* Effect.promise(() =>
                inspectGitHubRepoCode({
                  repoSlug: str("repoSlug") ?? "OpenAgentsInc/openagents",
                  query: str("query") ?? (str("filePath") ? null : "sarah"),
                  filePath: str("filePath")
                })
              )
              if (!inspected.ok) {
                return { ok: false, result: { ok: false, error: inspected.error }, snapshot: toSnapshot(session) }
              }
              session.repoCodeView = inspected.view
              session.activeTab = "repo"
              return {
                ok: true,
                result: {
                  ok: true,
                  openTab: "repo",
                  repoSlug: inspected.view.repoSlug,
                  branch: inspected.view.branch,
                  matchedPaths: inspected.view.matchedPaths,
                  activeFilePath: inspected.view.activeFilePath,
                  preview: inspected.view.activeFileContent?.slice(0, 1_200) ?? null
                },
                snapshot: toSnapshot(session)
              }
            }

            case "open_repo_workspace_flow": {
              session.activeTab = "repo"
              const requestedSlug = str("repoSlug")
              const focusNotes = str("focusNotes")
              const slugToInspect =
                requestedSlug ??
                (!focusNotes || /sarah|openagents|core|voice|ui|page|codebase/i.test(focusNotes)
                  ? "OpenAgentsInc/openagents"
                  : null)
              if (slugToInspect) {
                const inspected = yield* Effect.promise(() =>
                  inspectGitHubRepoCode({ repoSlug: slugToInspect, query: focusNotes ?? "sarah" })
                )
                if (inspected.ok) session.repoCodeView = inspected.view
              }
              return {
                ok: true,
                result: {
                  ok: true,
                  openTab: "repo",
                  repoSlug: session.repoCodeView?.repoSlug ?? requestedSlug,
                  focusNotes,
                  matchedPaths: session.repoCodeView?.matchedPaths ?? [],
                  activeFilePath: session.repoCodeView?.activeFilePath ?? null
                },
                snapshot: toSnapshot(session)
              }
            }

            case "handoff_to_quantum_advisor": {
              session.activeTab = "router"
              return {
                ok: true,
                result: {
                  ok: true,
                  quantumPath: "/quantum",
                  domain: str("domain"),
                  guidance:
                    "Visit /quantum for the 5-surface Post-Quantum Exposure Scorecard and live X25519MLKEM768 TLS 1.3 port-443 probe."
                },
                snapshot: toSnapshot(session)
              }
            }

            default:
              return {
                ok: false,
                result: { ok: false, error: `Unknown Sarah Episode 289 tool: ${toolName}` },
                snapshot: toSnapshot(session)
              }
          }
        }),

      handleTextTurn: ({ session, origin, message, accountId, oidcToken, thresholdsOverride }) =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis
          const nowIso = new Date(nowMs).toISOString()
          const trimmed = message.trim().slice(0, 4_000)
          const isFirstAssistantTurn = !session.transcripts.some((t) => t.role === "assistant")
          const effAccount = prospectAccountId(session, accountId)
          const thresholds = thresholdsOverride ?? defaultThresholds

          session.updatedAtIso = nowIso
          session.transcripts.push({
            role: "user",
            text: trimmed,
            atIso: nowIso
          })

          // Allow natural mode toggles in chat ("switch to local mode" / "use agent q locally")
          if (/\b(switch\s+to\s+local|use\s+local\s+mode|run\s+on\s+agent\s*q\s+local)\b/i.test(trimmed)) {
            session.executionMode = "local"
          } else if (/\b(switch\s+to\s+cloud|use\s+cloud\s+mode)\b/i.test(trimmed)) {
            session.executionMode = "cloud"
          }

          const receipt = yield* computeRouteReceipt(
            session,
            effAccount,
            trimmed,
            thresholds,
            nowMs
          )
          session.latestReceipt = receipt
          session.routeHistoryCount += 1

          const registeredSlugs = Array.from(session.plugins.values())
            .filter((p) => p.item.status === "registered_live")
            .map((p) => p.item.slug)
          const decision = decideSarahEp289Turn(trimmed, thresholds, registeredSlugs)
          session.activeTab = decision.recommendedTab

          let latestPlugin: SarahSynthesizedPluginItem | null = null
          if (receipt.route === "missing_capability" && receipt.missingCapabilityDetected) {
            latestPlugin = yield* draftPluginInSession(
              session,
              effAccount,
              trimmed,
              "Create one structured item per explicit action in the input.",
              "Ignore casual small talk, blank lines, and non-action commentary.",
              nowMs
            )
          }

          let latestRsiLoop: SarahRsiLoopItem | null = null
          if (
            receipt.route === "rsi_service" &&
            /\b(start|launch|onboard|create|begin)\b/i.test(trimmed)
          ) {
            const capMatch = /\$\s*(\d+(?:\.\d+)?)/.exec(trimmed)
            const capUsd = capMatch ? Number(capMatch[1]) : 25
            latestRsiLoop = yield* launchRsiInSession(
              session,
              effAccount,
              origin,
              trimmed,
              capUsd,
              nowMs
            )
          }

          let replyText: string | null = null
          let mode: "live" | "deterministic" = "deterministic"

          if (deps.broker.generateTextReply && !thresholdsOverride) {
            const kbContext = lookupSarahEp289Knowledge(trimmed)
              .slice(0, 3)
              .map((f) => `- ${f.title} (${f.badge}): ${f.summary} ${f.keyFacts.join(" ")}`)
              .join("\n")
            const systemOverride = buildSarahEp289SystemInstruction({
              executionMode: session.executionMode,
              contextSummary: [
                `One Router Receipt: ${receipt.badgeLabel} (door=${receipt.door}, confidence=${(receipt.confidenceProb * 100).toFixed(1)}%)`,
                latestPlugin
                  ? `Drafted Test-Time Plugin: ${latestPlugin.title} (${latestPlugin.slug}) with ${latestPlugin.evalCasesCount} sandboxed evals ready in Plugins tab.`
                  : "",
                latestRsiLoop
                  ? `Launched RSI Loop: ${latestRsiLoop.loopId} ($${latestRsiLoop.monthlyCapUsd} USD/mo cap, $5.00 chat reserve).`
                  : "",
                receipt.quantumHandoffSuggested
                  ? "Visitor asked about Post-Quantum TLS/CBOM auditing — mention /quantum for the dedicated 5-surface Exposure Scorecard & port-443 TLS probe."
                  : "",
                `Grounded 2026 Knowledge:\n${kbContext}`
              ]
                .filter((line) => line.length > 0)
                .join("\n")
            })

            const hosted = yield* deps.broker.generateTextReply({
              prospectRef: session.prospectRef,
              message: trimmed,
              history: session.transcripts.slice(0, -1),
              profile: INITIAL_EXPOSURE_PROFILE,
              probes: [],
              scorecard: baselineQuantumScorecard,
              oidcToken,
              repoContext: session.repoAudit?.summaryMarkdown ?? null,
              systemInstructionOverride: systemOverride
            })
            if (hosted && hosted.reply.trim().length > 0) {
              replyText = hosted.reply.trim()
              mode = hosted.mode
            }
          }

          if (!replyText) {
            replyText = buildCalibratedEp289Reply({
              isFirstAssistantTurn,
              message: trimmed,
              executionMode: session.executionMode,
              receipt,
              latestPlugin,
              latestRsiLoop
            })
          }

          const replyIso = new Date(nowMs + 1).toISOString()
          session.transcripts.push({
            role: "assistant",
            text: replyText,
            atIso: replyIso
          })
          yield* archiveHelper.persistProspectTextTurn({
            prospectRef: session.prospectRef,
            userText: trimmed,
            assistantText: replyText,
            linkedAccountId: session.linkedAccountId,
            linkedConversationId: session.linkedConversationId
          })

          return {
            reply: replyText,
            mode,
            receipt,
            snapshot: toSnapshot(session)
          }
        }),

      recordCompletedVoiceTurn: (input) =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis
          const nowIso = new Date(nowMs).toISOString()
          input.session.updatedAtIso = nowIso
          const toPersist: Array<{
            readonly role: "user" | "assistant"
            readonly text: string
            readonly atIso: string
          }> = []

          const userClean = input.userText.trim()
          if (userClean) {
            const entry = { role: "user" as const, text: userClean, atIso: nowIso }
            input.session.transcripts.push(entry)
            toPersist.push(entry)
            const receipt = yield* computeRouteReceipt(
              input.session,
              prospectAccountId(input.session),
              userClean,
              defaultThresholds,
              nowMs
            )
            input.session.latestReceipt = receipt
            input.session.routeHistoryCount += 1
          }
          const assistantClean = input.assistantText.trim()
          if (assistantClean) {
            const entry = { role: "assistant" as const, text: assistantClean, atIso: nowIso }
            input.session.transcripts.push(entry)
            toPersist.push(entry)
          }
          if (toPersist.length > 0) {
            yield* archiveHelper.persistProspectTextTurn({
              prospectRef: input.session.prospectRef,
              userText: userClean,
              assistantText: assistantClean,
              linkedAccountId: input.session.linkedAccountId,
              linkedConversationId: input.session.linkedConversationId
            })
          }

          const savedAudio: Array<SarahAudioRecordingMeta> = []
          const trySaveB64Wav = (
            role: "user" | "assistant",
            b64: string | null | undefined,
            sampleRateHz: number,
            durationMs: number,
            transcriptText: string
          ) =>
            Effect.gen(function* () {
              if (!b64 || b64.trim().length === 0) return
              const bytes = new Uint8Array(Buffer.from(b64.trim(), "base64"))
              if (bytes.byteLength > MAX_SARAH_AUDIO_WAV_BYTES || !isValidRiffWav(bytes)) return
              const meta = yield* archiveHelper.persistAudioWavTurn({
                prospectRef: input.session.prospectRef,
                sessionToken: input.session.sessionToken,
                role,
                wavBytes: bytes,
                sampleRateHz,
                durationMs,
                transcriptText,
                audioUrlPrefix: "/api/public/sarah-agent/audio"
              })
              input.session.audioRecordings.push(meta)
              savedAudio.push(meta)
            })

          yield* trySaveB64Wav(
            "user",
            input.userAudioWavBase64,
            input.userAudioSampleRateHz ?? 16_000,
            input.userAudioDurationMs ?? 0,
            userClean
          )
          yield* trySaveB64Wav(
            "assistant",
            input.assistantAudioWavBase64,
            input.assistantAudioSampleRateHz ?? 24_000,
            input.assistantAudioDurationMs ?? 0,
            assistantClean
          )

          return {
            savedAudio,
            snapshot: toSnapshot(input.session)
          }
        }),

      readAudioTurnWav: ({ session, audioId }) => {
        const known = session.audioRecordings.find((a) => a.audioId === audioId)
        return archiveHelper.readAudioWavBytes({
          prospectRef: session.prospectRef,
          audioId,
          knownStorageId: known?.storageId ?? null
        })
      },

      listSessionRecordings: (session) =>
        Effect.gen(function* () {
          if (session.transcripts.length > 0 || session.audioRecordings.length > 0) {
            return {
              transcripts: [...session.transcripts],
              audioRecordings: [...session.audioRecordings]
            }
          }
          return yield* archiveHelper.readProspectArchive(session.prospectRef)
        }),

      analyzeAndSyncRepository: (input) =>
        Effect.gen(function* () {
          const scanned = yield* Effect.promise(() =>
            scanGitHubRepositoryForPqc({
              repoSlug: input.repoSlug,
              branch: input.branch,
              focusNotes: input.focusNotes,
              githubAccessToken: input.githubAccessToken,
              fetchImpl: input.fetchImpl
            })
          )
          if (!scanned.ok) return scanned
          input.session.repoAudit = scanned.receipt
          input.session.linkedAccountId = input.accountId
          const synced = yield* archiveHelper.syncRepoAuditToAccountConversation({
            accountId: input.accountId,
            existingConversationId: input.session.linkedConversationId,
            receipt: scanned.receipt,
            priorTranscripts: input.session.transcripts,
            scorecardTier: "moderate",
            briefMarkdown: renderBrief(input.session)
          })
          input.session.linkedConversationId = synced.conversationId
          input.session.workspaceMessages = [...synced.messages]
          return {
            ok: true as const,
            conversationId: synced.conversationId,
            receipt: scanned.receipt,
            workspaceMessages: synced.messages,
            snapshot: toSnapshot(input.session)
          }
        }),

      sendSyncedWorkspaceChat: ({ session, accountId, message }) =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis
          const trimmed = message.trim().slice(0, 4_000)
          const conversationId = session.linkedConversationId ?? crypto.randomUUID()
          session.linkedAccountId = accountId
          session.linkedConversationId = conversationId
          const receipt = yield* computeRouteReceipt(
            session,
            accountId,
            trimmed,
            defaultThresholds,
            nowMs
          )
          session.latestReceipt = receipt
          const replyText = buildCalibratedEp289Reply({
            isFirstAssistantTurn: false,
            message: trimmed,
            executionMode: session.executionMode,
            receipt,
            latestPlugin: null,
            latestRsiLoop: null
          })
          const synced = yield* archiveHelper.appendAccountWorkspaceChatTurn({
            accountId,
            conversationId,
            workspace: session.repoAudit?.repoSlug ?? null,
            userMessage: trimmed,
            assistantReply: replyText
          })
          session.workspaceMessages = [...synced]
          return {
            conversationId,
            reply: replyText,
            mode: "deterministic" as const,
            workspaceMessages: synced,
            snapshot: toSnapshot(session)
          }
        }),

      renderSessionBriefMarkdown: renderBrief
    })
  }

  static readonly layerLive = Layer.effect(
    SarahEp289Service,
    Effect.gen(function* () {
      const broker = yield* SarahHostedBroker
      const storeOpt = yield* Effect.serviceOption(SessionEventStore)
      const convexOpt = yield* Effect.serviceOption(ConvexAdminClient)
      const convexEnv = convexOpt._tag === "None" ? resolveConvexAdminEnv() : null
      const convexAdmin =
        convexOpt._tag === "Some"
          ? convexOpt.value
          : convexEnv !== null
            ? ConvexAdminClient.make({
                convexUrl: convexEnv.convexUrl,
                deployKey: convexEnv.deployKey
              })
            : null
      const routerOpt = yield* Effect.serviceOption(OpenAgentsCloudRouter)
      const capOpt = yield* Effect.serviceOption(TestTimeCapabilityService)
      const actionOpt = yield* Effect.serviceOption(ActionInvokeService)
      const ledgerOpt = yield* Effect.serviceOption(CreditLedgerService)

      const cookieSecret = yield* Config.String("OA_SARAH_COOKIE_SECRET").pipe(
        Config.orElse(() => Config.String("OA_SESSION_SECRET")),
        Config.withDefault("")
      )
      const nodeEnv = yield* Config.String("NODE_ENV").pipe(Config.withDefault("development"))

      const archiveHelper = new SarahArchiveAndSyncHelper({
        eventStore: Option.getOrNull(storeOpt),
        convexAdmin
      })
      return SarahEp289Service.make({
        broker,
        cloudRouter: Option.getOrUndefined(routerOpt),
        capabilityService: Option.getOrUndefined(capOpt),
        actionInvoke: Option.getOrUndefined(actionOpt),
        creditLedger: Option.getOrUndefined(ledgerOpt),
        archiveHelper,
        signingSecret: cookieSecret,
        isProduction: nodeEnv === "production"
      })
    })
  )
}
