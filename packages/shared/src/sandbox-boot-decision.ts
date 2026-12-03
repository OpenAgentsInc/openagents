/**
 * Google Gemini Decision 1 (`gemini-decision-1`) capacity-aware turn router for OpenAgents Cloud.
 *
 * Evaluates a user's message TOGETHER WITH live execution context in a single
 * non-autoregressive prefill pass (0 output tokens, ~$0.00005/turn, ~250-350ms):
 *   - Live connected personal computers (OS/arch, GPU, CPU/load, free RAM, tools,
 *     locally checked-out git repos, active runs, and real-time spare capacity)
 *   - Other currently active runs across the account (cloud sandboxes vs connected devices)
 *   - Configured environment metadata (repos, setup command, warm session state)
 *   - Recent conversation turns
 *
 * Chooses the best execution strategy per turn (#14169):
 *   1. `simple_chat`             — instant lightweight answer, 0 container clone, 0 device RPC
 *   2. `prior_conversation`      — inject prior conversation summaries, 0 container clone
 *   3. `connected_device`        — delegate directly to a chosen connected computer with spare
 *                                  capacity (`targetHostId`), skipping cloud repo cloning!
 *   4. `cloud_sandbox`           — boot/hydrate an isolated Cloud Run container workspace
 *   5. `hybrid_cloud_and_device` — boot cloud sandbox AND attach live connected computer access
 *
 * Zero external runtime dependencies so this module runs identically on:
 *   - Vercel serverless (`src/server/SessionHub.ts`)
 *   - Cloud Run Node 24 `--experimental-strip-types` (`src/sandbox/bridge-server.ts`)
 *   - Standalone eval scripts (`scripts/eval-turn-routing.mjs`)
 *
 * Wire contract matches `openagents/coax/lib/systemone/google.coax` (`google.decisions.v1beta`):
 *   POST https://generativelanguage.googleapis.com/v1beta/decisions
 *   Header: x-goog-api-key: <OA_GEMINI_DECISIONS_KEY | GEMINI_API_KEY>
 */

export const GEMINI_DECISIONS_URL =
  "https://generativelanguage.googleapis.com/v1beta/decisions"
export const GEMINI_DECISIONS_MODEL = "gemini-decision-1"
export const SANDBOX_BOOT_THRESHOLD = 0.45
export const DESKTOP_DELEGATION_THRESHOLD = 0.45
export const SIMPLE_CHAT_MIN_CONFIDENCE = 0.7
export const SIMPLE_CHAT_MAX_WORK_PROB = 0.25
export const DEFAULT_DECISION_TIMEOUT_MS = 3_500

export type TurnWorkKind =
  | "direct_chat"
  | "prior_conversation"
  | "workspace_code"
  | "shell_or_build"
  | "desktop_delegation"

export type TurnExecutionRoute =
  | "simple_chat"
  | "prior_conversation"
  | "connected_device"
  | "cloud_sandbox"
  | "hybrid_cloud_and_device"

export type SandboxBootDecisionSource =
  | "gemini-decision-1"
  | "no_repos"
  | "already_warm"
  | "fallback"

export interface RoutingDesktopHostContext {
  readonly id: string
  readonly label: string
  readonly hostname: string
  readonly platform: string
  readonly arch: string
  readonly online: boolean
  readonly hasTerminalGrant: boolean
  readonly workspaceRoots: ReadonlyArray<string>
  readonly localRepos: ReadonlyArray<{ readonly slug: string; readonly path: string }>
  readonly activeRuns: number
  readonly maxRuns: number
  readonly spareCapacity: number
  readonly cpus?: number | undefined
  readonly load1m?: number | undefined
  readonly memFreeGb?: number | undefined
  readonly memTotalGb?: number | undefined
  readonly gpu?: string | undefined
  readonly tools?: ReadonlyArray<string> | undefined
}

export interface ActiveRunSummary {
  readonly sessionId: string
  readonly title?: string | undefined
  readonly route: TurnExecutionRoute | "unknown"
  readonly targetHostLabel?: string | undefined
  readonly ageSeconds?: number | undefined
}

export interface RoutingActiveRunsContext {
  readonly totalActive: number
  readonly cloudSandboxActive: number
  readonly cloudSandboxLimit: number
  readonly delegatedByHost: Readonly<Record<string, number>>
  readonly runs?: ReadonlyArray<ActiveRunSummary> | undefined
}

export interface SandboxBootDecision {
  readonly route: TurnExecutionRoute
  readonly bootSandbox: boolean
  readonly loadDesktopHosts: boolean
  readonly loadPriorConversations: boolean
  readonly targetHostId: string | null
  readonly targetHostLabel: string | null
  readonly workKind: TurnWorkKind
  readonly workspaceProbability: number
  readonly desktopProbability: number
  readonly cloudContainerProbability: number
  readonly connectedDeviceProbability: number
  readonly confidence: number
  readonly source: SandboxBootDecisionSource
  readonly latencyMs: number
  readonly inputTokens: number
  readonly reason?: string | undefined
}

export interface SandboxBootDecisionInput {
  readonly message: string
  readonly environmentId?: string | undefined
  readonly environmentName?: string | undefined
  readonly environmentRepos?: ReadonlyArray<string> | undefined
  readonly projectName?: string | undefined
  readonly projectGoal?: string | undefined
  readonly hasSetupCommand?: boolean | undefined
  readonly sessionSandboxWarm?: boolean | undefined
  readonly hasConnectedDesktops?: boolean | undefined
  readonly connectedHosts?: ReadonlyArray<RoutingDesktopHostContext> | undefined
  readonly activeRuns?: RoutingActiveRunsContext | undefined
  readonly priorTurns?: number | undefined
  readonly recentExchange?: { readonly user: string; readonly assistant: string } | undefined
  readonly apiKey?: string | undefined
  readonly url?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

const VALID_WORK_KINDS = new Set<TurnWorkKind>([
  "direct_chat",
  "prior_conversation",
  "workspace_code",
  "shell_or_build",
  "desktop_delegation"
])

const VALID_ROUTES = new Set<TurnExecutionRoute>([
  "simple_chat",
  "prior_conversation",
  "connected_device",
  "cloud_sandbox",
  "hybrid_cloud_and_device"
])

export const resolveGeminiDecisionsApiKey = (
  env: Record<string, string | undefined> = process.env
): string =>
  (env["OA_GEMINI_DECISIONS_KEY"] ?? env["GEMINI_API_KEY"] ?? "").trim()

export const resolveGeminiDecisionsUrl = (
  env: Record<string, string | undefined> = process.env
): string =>
  (env["OA_GEMINI_DECISIONS_URL"] ?? GEMINI_DECISIONS_URL).trim() || GEMINI_DECISIONS_URL

const truncateText = (value: string, maxChars: number): string => {
  const trimmed = value.trim()
  if (trimmed.length <= maxChars) return trimmed
  return `${trimmed.slice(0, maxChars)}…`
}

const trimOptionDescription = (value: string, maxBytes = 460): string => {
  const clean = value.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim()
  if (Buffer.byteLength(clean, "utf8") <= maxBytes) return clean
  let out = clean.slice(0, maxBytes)
  while (Buffer.byteLength(out, "utf8") > maxBytes - 3 && out.length > 0) {
    out = out.slice(0, -1)
  }
  return `${out}…`
}

export interface HostOptionBinding {
  readonly key: string
  readonly host: RoutingDesktopHostContext
}

/**
 * Builds stable, API-safe `gemini-decision-1` option keys (`host_0`, `host_1`, ...)
 * for every online connected host with a valid terminal grant (capped at 16).
 */
export const buildConnectedHostOptionBindings = (
  connectedHosts: ReadonlyArray<RoutingDesktopHostContext> | undefined
): ReadonlyArray<HostOptionBinding> => {
  if (!connectedHosts || connectedHosts.length === 0) return []
  return connectedHosts
    .filter((h) => h.online && h.hasTerminalGrant)
    .slice(0, 16)
    .map((host, idx) => ({
      key: `host_${idx}`,
      host
    }))
}

const describeHostForChoice = (
  host: RoutingDesktopHostContext,
  envRepos?: ReadonlyArray<string> | undefined
): string => {
  const name = host.label || host.hostname || host.id.slice(0, 12)
  const plat = [host.platform, host.arch].filter(Boolean).join("/") || "unknown"
  const wanted = new Set((envRepos ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean))
  const matchedCount =
    wanted.size > 0
      ? host.localRepos.filter((r) => wanted.has(r.slug.toLowerCase())).length
      : 0
  const parts: Array<string> = [
    `${name} (${plat})`,
    `active=${host.activeRuns}/${host.maxRuns}`,
    `spare_slots=${host.spareCapacity}`
  ]
  if (wanted.size > 0) {
    parts.push(`has_env_repo=${matchedCount > 0 ? "yes" : "no"}`)
  }
  if (host.gpu) parts.push(`gpu=${host.gpu}`)
  if (host.cpus !== undefined) {
    const loadPart = host.load1m !== undefined ? ` load1m=${host.load1m.toFixed(1)}` : ""
    parts.push(`cpu=${host.cpus}c${loadPart}`)
  }
  if (host.memFreeGb !== undefined && host.memTotalGb !== undefined) {
    parts.push(`ram=${host.memFreeGb.toFixed(0)}/${host.memTotalGb.toFixed(0)}GB_free`)
  }
  if (host.tools && host.tools.length > 0) {
    parts.push(`tools=${host.tools.slice(0, 8).join(",")}`)
  }
  if (host.localRepos.length > 0) {
    parts.push(`repos=${host.localRepos.map((r) => r.slug).slice(0, 5).join(",")}`)
  } else if (host.workspaceRoots.length > 0) {
    parts.push(`roots=${host.workspaceRoots.slice(0, 3).join(",")}`)
  }
  return trimOptionDescription(parts.join(" | "))
}

const buildRoutingQuestions = (
  bindings: ReadonlyArray<HostOptionBinding>,
  envRepos?: ReadonlyArray<string> | undefined
): Record<string, unknown> => {
  const questions: Record<string, unknown> = {
    route: {
      type: "choice",
      instructions:
        "Choose the best execution route for this turn given the user message, active project/environment repos, live connected personal computers (with spare capacity, OS/GPU, tools, and local repo checkouts), recent exchange, and active runs. Choose simple_chat for greetings, thanks, small talk, general trivia, AND pure in-conversation follow-ups that can be answered directly from the conversation already in context without reading repository files, running commands, or checking git/GitHub (e.g. 'the questions above that you wanted me to answer, give me the first few now', 'summarize what you just said', 'explain option 2', 'rephrase that', 'let us talk through the design questions'). By contrast, ANY request to inspect/edit repo files, run builds/tests/commands, check project progress/git history/commits/branches/GitHub issues/PRs, or skeptical verification follow-ups ('are you sure?', 'so no work has been done on those?', 'really?') MUST route to connected_device (when an online connected computer has spare_capacity > 0 and has the repo or requested hardware/OS) or cloud_sandbox — NEVER simple_chat! Choose cloud_sandbox when all connected computers are offline/saturated, when NO connected computer has the needed repo locally, when the user asks for a cloud container, or when a container setup_command is required.",
      criteria: {
        simple_chat:
          "Pure greeting, thanks, small talk, general trivia, OR a pure in-conversation follow-up answerable solely from the existing conversation messages (e.g. answering/listing/prioritizing questions already discussed above, summarizing/rephrasing/explaining prior assistant messages) with no need to read repo files, run tools, or check git/GitHub",
        prior_conversation:
          "Explicitly recalling or summarizing earlier OpenAgents chat conversations (e.g. 'what did we talk about in our last chat?') without needing repository files, git history, or GitHub issue/PR verification",
        connected_device:
          "Inspecting/editing repos, checking project work/progress/git history/GitHub issues/PRs, verifying claims about code/issues, running builds/tests/shell commands, macOS/Xcode/iOS or GPU/CUDA work on an online connected computer with spare_capacity > 0 and matching repo/hardware",
        cloud_sandbox:
          "Inspecting/editing repos, checking project work/progress/git history/GitHub issues/PRs, verifying claims about code/issues, or running builds/tests in a cloud Linux sandbox when connected computers are offline/saturated, lack the needed repo, or user requests cloud",
        hybrid_cloud_and_device:
          "Explicitly requires BOTH a cloud sandbox repository checkout AND delegating commands to a connected computer in the same turn (e.g. comparing cloud repo vs local machine)"
      }
    },
    needs_cloud_container: {
      type: "noul",
      instructions:
        "Does this turn require a cloud Linux sandbox container (including checking repo code/git/GitHub issues/PRs/progress when no spare connected computer has the repo)? Answer NO for pure simple chat, pure in-conversation follow-ups answerable directly from the thread above, pure prior conversation recall, or when an online spare connected computer already has the needed repo/hardware.",
      criteria: {
        true_description:
          "Yes — requires cloud sandbox container for repo/git/GitHub/code inspection, verification, or execution (no spare connected computer has the repo, user asked for cloud container, or hybrid)",
        false_description:
          "No — pure simple chat, in-conversation follow-up answerable from the messages above, or prior chat recall needing no repo/GitHub/computer, OR can run directly on an online connected computer with spare capacity and the needed repo/hardware"
      }
    },
    can_use_connected_device: {
      type: "noul",
      instructions:
        "Can and should this turn run on one of the user's online connected personal computers with spare_capacity > 0 (including inspecting repos, checking git history/issues/work done, verifying claims, coding, builds/tests, or Mac/GPU work)?",
      criteria: {
        true_description:
          "Yes — an online connected computer with spare_capacity > 0 has the needed repository or hardware/OS and should handle this inspection/verification/coding work directly",
        false_description:
          "No — pure simple chat/prior chat recall needing no computer, no online computer has spare capacity or the requested repository, or user explicitly requested a cloud container"
      }
    }
  }

  if (bindings.length > 0) {
    const deviceCriteria: Record<string, string> = {
      none: "No personal computer selected (use for simple_chat, prior_conversation, or cloud_sandbox when no connected computer is suitable or all are saturated)"
    }
    for (const binding of bindings) {
      deviceCriteria[binding.key] = describeHostForChoice(binding.host, envRepos)
    }
    questions["target_device"] = {
      type: "choice",
      instructions:
        "Select WHICH online connected computer should execute this turn, or 'none' if no connected computer should be used. Always prefer a computer with spare_capacity > 0 (avoid computers with spare_capacity == 0 / active == max), matching hardware/OS (e.g. NVIDIA GPU/CUDA for GPU/PyTorch/tinygrad/Psionic CUDA work; macOS/Xcode for iOS/TestFlight/Swift/Mac work), and has_env_repo=yes / matching local_repos.",
      criteria: deviceCriteria
    }
  }

  return questions
}

export const buildSandboxBootDecisionRequest = (
  input: Pick<
    SandboxBootDecisionInput,
    | "message"
    | "environmentId"
    | "environmentName"
    | "environmentRepos"
    | "projectName"
    | "projectGoal"
    | "hasSetupCommand"
    | "sessionSandboxWarm"
    | "hasConnectedDesktops"
    | "connectedHosts"
    | "activeRuns"
    | "priorTurns"
    | "recentExchange"
  >
): Record<string, unknown> => {
  const bindings = buildConnectedHostOptionBindings(input.connectedHosts)
  const hasConnected =
    input.connectedHosts !== undefined
      ? bindings.length > 0
      : input.hasConnectedDesktops !== false

  const payload: Record<string, unknown> = {
    message: truncateText(input.message, 4_000),
    environment_repos: (input.environmentRepos ?? []).slice(0, 8),
    has_setup_command: Boolean(input.hasSetupCommand),
    has_connected_desktops: hasConnected,
    prior_turns: Math.max(0, Math.floor(input.priorTurns ?? 0))
  }

  if (input.environmentId || input.environmentName || input.sessionSandboxWarm !== undefined) {
    payload["environment"] = {
      ...(input.environmentId ? { id: input.environmentId } : {}),
      ...(input.environmentName ? { name: input.environmentName } : {}),
      repos: (input.environmentRepos ?? []).slice(0, 8),
      has_setup_command: Boolean(input.hasSetupCommand),
      session_sandbox_warm: Boolean(input.sessionSandboxWarm)
    }
  }

  if (
    (input.projectName && input.projectName.trim().length > 0) ||
    (input.projectGoal && input.projectGoal.trim().length > 0)
  ) {
    payload["project"] = {
      ...(input.projectName && input.projectName.trim().length > 0
        ? { name: truncateText(input.projectName, 120) }
        : {}),
      ...(input.projectGoal && input.projectGoal.trim().length > 0
        ? { goal: truncateText(input.projectGoal, 360) }
        : {})
    }
  }

  if (input.connectedHosts !== undefined) {
    const keyById = new Map(bindings.map((b) => [b.host.id, b.key]))
    const wantedRepos = new Set(
      (input.environmentRepos ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean)
    )
    payload["connected_computers"] = input.connectedHosts.slice(0, 16).map((h) => {
      const matched =
        wantedRepos.size > 0
          ? h.localRepos.filter((r) => wantedRepos.has(r.slug.toLowerCase()))
          : h.localRepos
      return {
        option_key: keyById.get(h.id) ?? "unavailable",
        label: h.label || h.hostname || h.id.slice(0, 12),
        platform: h.platform,
        arch: h.arch,
        online: h.online,
        has_terminal_grant: h.hasTerminalGrant,
        active_runs: h.activeRuns,
        max_runs: h.maxRuns,
        spare_capacity: h.spareCapacity,
        ...(wantedRepos.size > 0 ? { matches_env_repos: matched.length > 0 } : {}),
        ...(h.cpus !== undefined ? { cpus: h.cpus } : {}),
        ...(h.load1m !== undefined ? { load_1m: Number(h.load1m.toFixed(2)) } : {}),
        ...(h.memFreeGb !== undefined ? { mem_free_gb: Number(h.memFreeGb.toFixed(1)) } : {}),
        ...(h.memTotalGb !== undefined ? { mem_total_gb: Number(h.memTotalGb.toFixed(1)) } : {}),
        ...(h.gpu ? { gpu: h.gpu } : {}),
        ...(h.tools && h.tools.length > 0 ? { tools: h.tools.slice(0, 12) } : {}),
        workspace_roots: h.workspaceRoots.slice(0, 6),
        local_repos: h.localRepos.slice(0, 8).map((r) => ({ slug: r.slug, path: r.path }))
      }
    })
  }

  if (input.activeRuns !== undefined) {
    payload["active_runs"] = {
      total_active: input.activeRuns.totalActive,
      cloud_sandbox_active: input.activeRuns.cloudSandboxActive,
      cloud_sandbox_limit: input.activeRuns.cloudSandboxLimit,
      delegated_by_host: input.activeRuns.delegatedByHost,
      ...(input.activeRuns.runs && input.activeRuns.runs.length > 0
        ? {
          recent_active: input.activeRuns.runs.slice(0, 8).map((r) => ({
            session: r.sessionId.slice(0, 8),
            ...(r.title ? { title: truncateText(r.title, 60) } : {}),
            route: r.route,
            ...(r.targetHostLabel ? { target_host: r.targetHostLabel } : {}),
            ...(r.ageSeconds !== undefined ? { age_sec: Math.max(0, Math.round(r.ageSeconds)) } : {})
          }))
        }
        : {})
    }
  }

  if (input.recentExchange) {
    payload["recent_exchange"] = {
      user: truncateText(input.recentExchange.user, 400),
      assistant: truncateText(input.recentExchange.assistant, 400)
    }
  }

  return {
    model: GEMINI_DECISIONS_MODEL,
    input: [{ type: "text", text: JSON.stringify(payload) }],
    questions: buildRoutingQuestions(bindings, input.environmentRepos)
  }
}

const asUnitProbability = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null

const routeToWorkKind = (route: TurnExecutionRoute): TurnWorkKind => {
  switch (route) {
    case "simple_chat":
      return "direct_chat"
    case "prior_conversation":
      return "prior_conversation"
    case "connected_device":
    case "hybrid_cloud_and_device":
      return "desktop_delegation"
    case "cloud_sandbox":
      return "workspace_code"
  }
}

/**
 * Picks the best spare connected host when the model chooses `connected_device`
 * without naming a specific host (or named a host that became saturated).
 */
const pickBestSpareHost = (
  hosts: ReadonlyArray<RoutingDesktopHostContext>,
  envRepos: ReadonlyArray<string> | undefined
): RoutingDesktopHostContext | null => {
  const eligible = hosts.filter((h) => h.online && h.hasTerminalGrant && h.spareCapacity > 0)
  if (eligible.length === 0) return null
  const wanted = new Set((envRepos ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean))
  const score = (h: RoutingDesktopHostContext): number => {
    const repoMatches =
      wanted.size > 0
        ? h.localRepos.filter((r) => wanted.has(r.slug.toLowerCase())).length
        : h.localRepos.length > 0
          ? 1
          : 0
    const loadPenalty =
      h.cpus && h.cpus > 0 && h.load1m !== undefined ? Math.min(2, h.load1m / h.cpus) : 0
    return repoMatches * 10 + h.spareCapacity * 3 - h.activeRuns * 2 - loadPenalty
  }
  return [...eligible].sort((a, b) => score(b) - score(a))[0] ?? null
}

export interface ParseDecisionContext {
  readonly connectedHosts?: ReadonlyArray<RoutingDesktopHostContext> | undefined
  readonly environmentRepos?: ReadonlyArray<string> | undefined
  readonly hasConnectedDesktops?: boolean | undefined
}

export const parseSandboxBootDecisionResponse = (
  raw: unknown,
  latencyMs: number,
  ctx?: ParseDecisionContext
): SandboxBootDecision | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const answers = rec["answers"]
  if (typeof answers !== "object" || answers === null || Array.isArray(answers)) return null
  const ans = answers as Record<string, unknown>

  const usage = rec["usage"] as Record<string, unknown> | undefined
  const inputTokens =
    typeof usage?.["total_input_tokens"] === "number" && Number.isFinite(usage["total_input_tokens"])
      ? usage["total_input_tokens"]
      : 0

  // --- Path A: New capacity-aware multi-route decision schema (#14169) ---
  const routeObj = ans["route"] as Record<string, unknown> | undefined
  const rawRoute = typeof routeObj?.["choice"] === "string" ? routeObj["choice"] : ""
  if (VALID_ROUTES.has(rawRoute as TurnExecutionRoute)) {
    const modelRoute = rawRoute as TurnExecutionRoute
    const cloudObj = ans["needs_cloud_container"] as Record<string, unknown> | undefined
    const deviceObj = ans["can_use_connected_device"] as Record<string, unknown> | undefined
    const targetObj = ans["target_device"] as Record<string, unknown> | undefined

    const pCloud =
      asUnitProbability(cloudObj?.["noul"]) ??
      (modelRoute === "cloud_sandbox" || modelRoute === "hybrid_cloud_and_device" ? 0.9 : 0.1)
    const pDevice =
      asUnitProbability(deviceObj?.["noul"]) ??
      (modelRoute === "connected_device" || modelRoute === "hybrid_cloud_and_device" ? 0.9 : 0.1)

    const routeConf = asUnitProbability(routeObj?.["confidence"]) ?? Math.max(pCloud, 1 - pCloud)
    const targetConf = asUnitProbability(targetObj?.["confidence"]) ?? routeConf

    const bindings = buildConnectedHostOptionBindings(ctx?.connectedHosts)
    const bindingByKey = new Map(bindings.map((b) => [b.key, b.host]))
    const rawTargetKey = typeof targetObj?.["choice"] === "string" ? targetObj["choice"] : "none"
    const chosenBindingHost = rawTargetKey !== "none" ? bindingByKey.get(rawTargetKey) ?? null : null

    const knownHosts = ctx?.connectedHosts
    const hasExplicitHostList = knownHosts !== undefined
    const eligibleHosts = (knownHosts ?? []).filter(
      (h) => h.online && h.hasTerminalGrant && h.spareCapacity > 0
    )

    let finalRoute: TurnExecutionRoute = modelRoute
    let targetHost: RoutingDesktopHostContext | null = null
    let reason: string | undefined

    // High-certainty guardrail: in a repo-backed workspace/project, ONLY stay in `simple_chat`
    // when the router is genuinely certain no repo/device access is needed. Otherwise upgrade
    // to an available connected computer with the repo or to `cloud_sandbox` so the agent
    // never strands the user with "lightweight mode / not mounted" excuses.
    const hasEnvRepos = (ctx?.environmentRepos?.length ?? 0) > 0
    if (
      finalRoute === "simple_chat" &&
      hasEnvRepos &&
      (routeConf < SIMPLE_CHAT_MIN_CONFIDENCE ||
        pCloud >= SIMPLE_CHAT_MAX_WORK_PROB ||
        pDevice >= SIMPLE_CHAT_MAX_WORK_PROB)
    ) {
      const wanted = new Set(
        (ctx?.environmentRepos ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean)
      )
      const spareWithRepo = hasExplicitHostList
        ? pickBestSpareHost(
          knownHosts.filter((h) => h.localRepos.some((r) => wanted.has(r.slug.toLowerCase()))),
          ctx?.environmentRepos
        )
        : null
      if (spareWithRepo && pDevice >= pCloud) {
        finalRoute = "connected_device"
        targetHost = spareWithRepo
        reason = "upgraded_uncertain_simple_chat_to_device"
      } else {
        finalRoute = "cloud_sandbox"
        reason = "upgraded_uncertain_simple_chat_to_sandbox"
      }
    }

    if (finalRoute === "connected_device" || finalRoute === "hybrid_cloud_and_device") {
      if (hasExplicitHostList && targetHost === null) {
        if (
          chosenBindingHost &&
          chosenBindingHost.online &&
          chosenBindingHost.hasTerminalGrant &&
          chosenBindingHost.spareCapacity > 0
        ) {
          targetHost = chosenBindingHost
        } else {
          const fallbackHost = pickBestSpareHost(knownHosts, ctx?.environmentRepos)
          if (fallbackHost) {
            targetHost = fallbackHost
            if (chosenBindingHost && chosenBindingHost.spareCapacity <= 0) {
              reason = `spilled_from_busy_host:${chosenBindingHost.label}`
            }
          } else if (finalRoute === "connected_device") {
            // Deterministic capacity safety guardrail: never route to a saturated/offline host.
            finalRoute = "cloud_sandbox"
            reason = "no_connected_host_spare_capacity"
          } else {
            finalRoute = "cloud_sandbox"
            reason = "hybrid_downgraded_no_spare_host"
          }
        }
      }
    }

    // Calibrated probability guardrail: if the model picked connected_device with low
    // `can_use_connected_device` probability (< 0.45) and the chosen host lacks the
    // requested environment repo, prefer cloud_sandbox rather than running blind.
    if (
      finalRoute === "connected_device" &&
      pDevice < DESKTOP_DELEGATION_THRESHOLD &&
      targetHost !== null &&
      (ctx?.environmentRepos?.length ?? 0) > 0
    ) {
      const wanted = new Set(
        (ctx?.environmentRepos ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean)
      )
      const hasEnvRepo = targetHost.localRepos.some((r) => wanted.has(r.slug.toLowerCase()))
      if (!hasEnvRepo) {
        finalRoute = "cloud_sandbox"
        targetHost = null
        reason = "missing_repo_and_low_device_prob"
      }
    }

    const bootSandbox =
      finalRoute === "cloud_sandbox" || finalRoute === "hybrid_cloud_and_device"
    const loadDesktopHosts =
      finalRoute === "connected_device" ||
      finalRoute === "hybrid_cloud_and_device" ||
      (bootSandbox && (eligibleHosts.length > 0 || (!hasExplicitHostList && ctx?.hasConnectedDesktops !== false)))
    const loadPriorConversations = finalRoute === "prior_conversation"

    return {
      route: finalRoute,
      bootSandbox,
      loadDesktopHosts,
      loadPriorConversations,
      targetHostId: targetHost ? targetHost.id : null,
      targetHostLabel: targetHost ? (targetHost.label || targetHost.hostname || targetHost.id.slice(0, 12)) : null,
      workKind: routeToWorkKind(finalRoute),
      workspaceProbability: pCloud,
      desktopProbability: pDevice,
      cloudContainerProbability: pCloud,
      connectedDeviceProbability: pDevice,
      confidence: Math.min(routeConf, targetConf),
      source: "gemini-decision-1",
      latencyMs,
      inputTokens,
      ...(reason ? { reason } : {})
    }
  }

  // --- Path B: Legacy 3-question schema compatibility (`needs_workspace` / `needs_desktop` / `work_kind`) ---
  const wsObj = ans["needs_workspace"] as Record<string, unknown> | undefined
  const dkObj = ans["needs_desktop"] as Record<string, unknown> | undefined
  const kindObj = ans["work_kind"] as Record<string, unknown> | undefined

  const pWs = asUnitProbability(wsObj?.["noul"])
  const pDesk = asUnitProbability(dkObj?.["noul"]) ?? 0
  const rawKind = typeof kindObj?.["choice"] === "string" ? kindObj["choice"] : ""
  if (pWs === null || !VALID_WORK_KINDS.has(rawKind as TurnWorkKind)) {
    return null
  }
  const workKind = rawKind as TurnWorkKind
  const wsConf = asUnitProbability(wsObj?.["confidence"]) ?? Math.max(pWs, 1 - pWs)
  const kindConf = asUnitProbability(kindObj?.["confidence"]) ?? wsConf

  const bootSandbox =
    pWs >= SANDBOX_BOOT_THRESHOLD ||
    workKind === "workspace_code" ||
    workKind === "shell_or_build"
  const loadDesktopHosts =
    bootSandbox ||
    pDesk >= DESKTOP_DELEGATION_THRESHOLD ||
    workKind === "desktop_delegation"
  const loadPriorConversations =
    !bootSandbox && workKind === "prior_conversation"

  const route: TurnExecutionRoute = bootSandbox
    ? workKind === "desktop_delegation"
      ? "hybrid_cloud_and_device"
      : "cloud_sandbox"
    : workKind === "prior_conversation"
      ? "prior_conversation"
      : loadDesktopHosts
        ? "connected_device"
        : "simple_chat"

  return {
    route,
    bootSandbox,
    loadDesktopHosts,
    loadPriorConversations,
    targetHostId: null,
    targetHostLabel: null,
    workKind,
    workspaceProbability: pWs,
    desktopProbability: pDesk,
    cloudContainerProbability: pWs,
    connectedDeviceProbability: pDesk,
    confidence: Math.min(wsConf, kindConf),
    source: "gemini-decision-1",
    latencyMs,
    inputTokens
  }
}

export const makeFallbackBootDecision = (
  latencyMs: number,
  reason: string
): SandboxBootDecision => ({
  route: "cloud_sandbox",
  bootSandbox: true,
  loadDesktopHosts: true,
  loadPriorConversations: false,
  targetHostId: null,
  targetHostLabel: null,
  workKind: "workspace_code",
  workspaceProbability: 1,
  desktopProbability: 0,
  cloudContainerProbability: 1,
  connectedDeviceProbability: 0,
  confidence: 0,
  source: "fallback",
  latencyMs,
  inputTokens: 0,
  reason
})

export const decideSandboxBoot = async (
  input: SandboxBootDecisionInput
): Promise<SandboxBootDecision> => {
  const startedAt = Date.now()
  const message = input.message.trim()
  if (message.length === 0) {
    return makeFallbackBootDecision(0, "empty_message")
  }

  const apiKey = (input.apiKey ?? resolveGeminiDecisionsApiKey()).trim()
  if (apiKey.length === 0) {
    return makeFallbackBootDecision(Date.now() - startedAt, "no_api_key")
  }

  const endpoint = (input.url ?? resolveGeminiDecisionsUrl()).trim()
  const timeoutMs =
    typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs) && input.timeoutMs > 0
      ? input.timeoutMs
      : DEFAULT_DECISION_TIMEOUT_MS
  const fetchFn = input.fetchImpl ?? fetch

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify(buildSandboxBootDecisionRequest(input)),
      signal: controller.signal
    })
    const latencyMs = Date.now() - startedAt
    if (!res.ok) {
      return makeFallbackBootDecision(latencyMs, `http_${res.status}`)
    }
    const json = (await res.json()) as unknown
    const parsed = parseSandboxBootDecisionResponse(json, latencyMs, {
      connectedHosts: input.connectedHosts,
      environmentRepos: input.environmentRepos,
      hasConnectedDesktops: input.hasConnectedDesktops
    })
    if (!parsed) {
      return makeFallbackBootDecision(latencyMs, "malformed_response")
    }
    return parsed
  } catch (err) {
    const latencyMs = Date.now() - startedAt
    const msg = err instanceof Error ? err.message : String(err)
    return makeFallbackBootDecision(latencyMs, msg.slice(0, 120))
  } finally {
    clearTimeout(timer)
  }
}
