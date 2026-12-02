// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Result, Stream } from "effect"
import { McpProtocol, McpServer, McpTest } from "effect/ai"
import { HttpRouter, HttpServer } from "effect/http"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { BriefingsQueriesSsr } from "../client/queries/BriefingQueries.ts"
import { BrowserSessionQueriesSsr } from "../client/queries/BrowserSessionQueries.ts"
import { ConsumerAppsQueriesSsr } from "../client/queries/ConsumerAppQueries.ts"
import { SovereignIdentityQueriesSsr } from "../client/queries/SovereignIdentityQueries.ts"
import { DesktopQueriesWeb } from "../client/queries/DesktopQueries.ts"
import { DiagnosticsQueriesSsr } from "../client/queries/DiagnosticsQueries.ts"
import { MobilePushQueriesSsr } from "../client/queries/MobilePushQueries.ts"
import { ProviderAccountQueriesSsr } from "../client/queries/ProviderAccountQueries.ts"
import { RuntimeQueriesSsr } from "../client/queries/RuntimeQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { SourceControlQueriesSsr } from "../client/queries/SourceControlQueries.ts"
import { PublicProjectQueriesSsr } from "../client/queries/PublicProjectQueries.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  ConversationsStreamQuery,
  DesktopHostsQuery,
  EnvironmentsQuery,
  HealthQuery,
  IntrospectQuery,
  ProjectMcpStateQuery,
  ProjectWorkflowsQuery,
  ProjectsQuery,
  ProjectWorkspaceQuery,
  TeamDetailsQuery,
  TeamsQuery,
  UsageSummaryQuery,
  WorkspaceDiffQuery,
  WorkspaceFileQuery,
  WorkspaceTreeQuery
} from "../client/queries/WorkspaceQueries.ts"
import { PlatformCapabilitiesQuery } from "../client/services/PlatformCapabilities.ts"
import {
  ALL_MCP_SCOPES,
  makeMcpAuthMiddleware,
  RUNTIMES_MCP_WRITE_TOOLS,
  type McpAccountContext
} from "../mcp/OAuthServer.ts"
import { validateOutputAgainstSchema } from "../mcp/OutputSchemaValidator.ts"
import { ProgressiveGateway } from "../mcp/ProgressiveGateway.ts"
import {
  makeRuntimesToolkitHandlers,
  RUNTIMES_MCP_TOOL_NAMES,
  RuntimesMcpToolkit
} from "../mcp/RuntimesControlPlane.ts"
import { AcpRegistryService, BUNDLED_ACP_REGISTRY_CATALOG } from "../server/AcpRegistryService.ts"
import { AgentRuntimeStore } from "../server/AgentRuntimeStore.ts"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { DAY0_RUNTIME_ROUTE_SPECS, RuntimeRoutes } from "../server/routes/runtimeRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import {
  makeSecretProviderRegistry,
  SecretProviderRegistry
} from "../server/secrets/SecretProvider.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import {
  MODEL_ENDPOINT_PRESETS,
  type AcpRegistryCatalog,
  type AcpRegistryWhatsNewResult,
  type AttachModelEndpointResponse
} from "@openagentsinc/shared/agent-runtimes.ts"
import {
  DEFAULT_KEYBINDING_DESCRIPTORS,
  KEYBINDING_COMMANDS,
  recordMruThread,
  resolveKeybindings
} from "@openagentsinc/shared/keybindings.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { agentRuntimeToComposerOption } from "@openagentsinc/ui/ai/OAComposer.ts"

const makeAccountCtx = (
  accountId: string,
  scopes: ReadonlyArray<string> = ALL_MCP_SCOPES
): McpAccountContext => ({
  accountId,
  kind: "person",
  label: accountId,
  sessionId: `mcp_${accountId}`,
  scopes,
  origin: "https://openagents.com"
})

const makeTestAuth = () =>
  Auth.make({
    mode: "required",
    sessionSecret: "ade8-test-auth-secret-0123456789abcdef",
    apiTokens: new Map(),
    defaultDevAccount: "acct_ade8_dev"
  })

const THREAD_SNAPSHOTS: Readonly<Record<string, SessionSnapshot>> = {
  thread_pinned: {
    sessionId: "thread_pinned",
    seq: 2,
    status: "ready",
    activeTurn: 1,
    title: "Pinned Architecture Spec",
    cwd: "/workspace/repo",
    model: "google/gemini-4-neon",
    messages: [
      {
        id: "p-1",
        role: "user",
        turn: 1,
        thinking: "",
        text: "Keep the architecture spec pinned.",
        tools: [],
        activity: [],
        ending: null,
        streaming: false
      },
      {
        id: "p-2",
        role: "assistant",
        turn: 1,
        thinking: "",
        text: "Architecture spec locked and verified.",
        tools: [],
        activity: [],
        ending: "finished",
        streaming: false
      }
    ],
    pendingPermit: null,
    todos: [],
    stats: null,
    lastError: null,
    workerPid: null
  },
  thread_alpha: {
    sessionId: "thread_alpha",
    seq: 2,
    status: "ready",
    activeTurn: 1,
    title: "Alpha Implementation",
    cwd: "/workspace/repo",
    model: "google/gemini-4-neon",
    messages: [
      {
        id: "a-1",
        role: "user",
        turn: 1,
        thinking: "",
        text: "Build Alpha module.",
        tools: [],
        activity: [],
        ending: null,
        streaming: false
      },
      {
        id: "a-2",
        role: "assistant",
        turn: 1,
        thinking: "",
        text: "Alpha implementation is green.",
        tools: [],
        activity: [],
        ending: "finished",
        streaming: false
      }
    ],
    pendingPermit: null,
    todos: [],
    stats: null,
    lastError: null,
    workerPid: null
  },
  thread_beta: {
    sessionId: "thread_beta",
    seq: 2,
    status: "ready",
    activeTurn: 1,
    title: "Beta Engineering",
    cwd: "/workspace/repo",
    model: "google/gemini-4-neon",
    messages: [
      {
        id: "b-1",
        role: "user",
        turn: 1,
        thinking: "",
        text: "Review Beta runtime endpoints.",
        tools: [],
        activity: [],
        ending: null,
        streaming: false
      },
      {
        id: "b-2",
        role: "assistant",
        turn: 1,
        thinking: "",
        text: "Beta runtime endpoints passed SSRF audit.",
        tools: [],
        activity: [],
        ending: "finished",
        streaming: false
      }
    ],
    pendingPermit: null,
    todos: [],
    stats: null,
    lastError: null,
    workerPid: null
  },
  thread_gamma: {
    sessionId: "thread_gamma",
    seq: 2,
    status: "ready",
    activeTurn: 1,
    title: "Gamma Research",
    cwd: "/workspace/knowledge",
    model: "google/gemini-4-neon",
    messages: [
      {
        id: "g-1",
        role: "user",
        turn: 1,
        thinking: "",
        text: "Analyze [Scaling Sparse Reasoning](https://arxiv.org/abs/2604.01234).",
        tools: [],
        activity: [],
        ending: null,
        streaming: false
      },
      {
        id: "g-2",
        role: "assistant",
        turn: 1,
        thinking: "",
        text: "Key findings from [Scaling Sparse Reasoning](https://arxiv.org/abs/2604.01234) summarized.",
        tools: [],
        activity: [],
        ending: "finished",
        streaming: false
      }
    ],
    pendingPermit: null,
    todos: [],
    stats: null,
    lastError: null,
    workerPid: null
  }
}

const SAMPLE_CONVERSATIONS = [
  {
    id: "thread_alpha",
    account: "acct_ade8",
    revision: 1,
    title: "Alpha Implementation",
    sourceDevice: "web",
    workspace: "/workspace/repo",
    pinned: false,
    archived: false,
    unread: false,
    lastEventId: 2,
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_004_000
  },
  {
    id: "thread_beta",
    account: "acct_ade8",
    revision: 1,
    title: "Beta Engineering",
    sourceDevice: "web",
    workspace: "/workspace/repo",
    pinned: false,
    archived: false,
    unread: false,
    lastEventId: 2,
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_003_000
  },
  {
    id: "thread_gamma",
    account: "acct_ade8",
    revision: 1,
    title: "Gamma Research",
    sourceDevice: "web",
    workspace: "/workspace/knowledge",
    pinned: false,
    archived: false,
    unread: false,
    lastEventId: 2,
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_002_000
  },
  {
    id: "thread_pinned",
    account: "acct_ade8",
    revision: 1,
    title: "Pinned Architecture Spec",
    sourceDevice: "web",
    workspace: "/workspace/repo",
    pinned: true,
    archived: false,
    unread: false,
    lastEventId: 2,
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_001_000
  }
] as const

const makeAppPlayLayer = (url = "/chat/thread_alpha") =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    TestHost.layer(),
    SessionCommandsNoop,
    SessionStream.toLayer(({ sessionId }) =>
      Stream.succeed(THREAD_SNAPSHOTS[sessionId] ?? THREAD_SNAPSHOTS["thread_alpha"]!)
    ),
    ConversationsStreamQuery.toLayer(() =>
      Stream.succeed({
        conversations: [...SAMPLE_CONVERSATIONS],
        confirmed: true
      })
    ),
    AuthStatusQuery.layerSsr,
    HealthQuery.layerSsr,
    EnvironmentsQuery.toLayer(() =>
      Effect.succeed({
        environments: [
          {
            id: "env_empty_default",
            name: "Knowledge Workspace",
            image: "openagents/sandbox:latest",
            description: "Repo-less knowledge and research workspace",
            repos: [],
            setupCommand: "",
            isDefault: true,
            builtIn: true,
            updatedAtMs: 1_700_000_000_000
          }
        ],
        cachedRepos: []
      })
    ),
    TeamsQuery.layerSsr,
    TeamDetailsQuery.layerSsr,
    ProjectsQuery.layerSsr,
    ProjectWorkspaceQuery.layerSsr,
    ProjectMcpStateQuery.layerSsr,
    ProjectWorkflowsQuery.layerSsr,
    AccountBalancesQuery.layerSsr,
    UsageSummaryQuery.layerSsr,
    IntrospectQuery.layerSsr,
    DesktopHostsQuery.layerSsr,
    WorkspaceDiffQuery.toLayer(({ sessionId }) =>
      Effect.succeed({
        cwd: THREAD_SNAPSHOTS[sessionId]?.cwd ?? "/workspace/repo",
        isGitRepo: sessionId !== "thread_gamma",
        branch: "main",
        clean: true,
        files: [],
        rawDiff: ""
      })
    ),
    WorkspaceTreeQuery.toLayer(({ sessionId }) =>
      Effect.succeed({
        cwd: THREAD_SNAPSHOTS[sessionId]?.cwd ?? "/workspace/repo",
        dir: "",
        entries: []
      })
    ),
    WorkspaceFileQuery.toLayer(({ path }) =>
      Effect.succeed({
        path,
        language: "text",
        bytes: 0,
        truncated: false,
        content: ""
      })
    ),
    DesktopQueriesWeb,
    DiagnosticsQueriesSsr,
    ProviderAccountQueriesSsr,
    RuntimeQueriesSsr,
    BrowserSessionQueriesSsr,
    ConsumerAppsQueriesSsr,
    SovereignIdentityQueriesSsr,
    BriefingsQueriesSsr,
    MobilePushQueriesSsr,
    SourceControlQueriesSsr,
    PublicProjectQueriesSsr,
    PlatformCapabilitiesQuery.layerWeb
  )

const setViewportWidth = (width: number) => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width
  })
  window.dispatchEvent(new Event("resize"))
}

// ---- 1. Browser-Grade Tab Ergonomics (`HtmlPlay`) ----

describe("ADE-8 Browser-Grade Tab Ergonomics (HtmlPlay)", () => {
  it("registers MRU switcher, ⌘1-9 direct jump, and split-compare commands in keybindings engine", () => {
    expect(DEFAULT_KEYBINDING_DESCRIPTORS.length).toBe(KEYBINDING_COMMANDS.length)
    expect(recordMruThread(["a", "b", "c"], "b")).toEqual(["b", "a", "c"])
    const resolved = resolveKeybindings()
    expect(resolved.some((r) => r.command === "thread.mruNext" && r.rawKey === "ctrl+tab")).toBe(true)
    expect(
      resolved.some((r) => r.command === "thread.mruPrevious" && r.rawKey === "ctrl+shift+tab")
    ).toBe(true)
    expect(resolved.some((r) => r.command === "thread.jump1" && r.rawKey === "meta+1")).toBe(true)
    expect(resolved.some((r) => r.command === "thread.jump9" && r.rawKey === "alt+9")).toBe(true)
    expect(resolved.some((r) => r.command === "thread.toggleSplitCompare")).toBe(true)
  })

  it.effect(
    "cycles MRU thread history via Ctrl+Tab / Ctrl+Shift+Tab, commits on Enter or Ctrl release, and cancels on Escape",
    () =>
      Effect.gen(function*() {
        window.localStorage.clear()
        setViewportWidth(1280)
        const play = yield* HtmlPlay.make(App, {
          route: AppRoute.Conversation({ params: { id: "thread_alpha" } })
        })
        yield* TestClock.adjust("80 millis")

        // Switch Alpha -> Beta -> Gamma to build exact MRU history [gamma, beta, alpha]
        yield* play.click(Locator.testId("sidebar-conv-thread_beta-hit"))
        yield* TestClock.adjust("40 millis")
        yield* play.expect(Locator.testId("workspace-header-title")).toHaveText("Beta Engineering")

        yield* play.click(Locator.testId("sidebar-conv-thread_gamma-hit"))
        yield* TestClock.adjust("40 millis")
        yield* play.expect(Locator.testId("workspace-header-title")).toHaveText("Gamma Research")

        // Ctrl+Tab opens MruThreadSwitcher in exact MRU order and highlights previous thread (Beta)
        yield* play.press("Tab", { ctrl: true })
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("mru-thread-switcher")).toExist()
        yield* play
          .expect(Locator.testId("mru-thread-item-thread_gamma"))
          .toHaveAttribute("data-mru-index", "0")
        yield* play
          .expect(Locator.testId("mru-thread-item-thread_beta"))
          .toHaveAttribute("data-mru-index", "1")
        yield* play
          .expect(Locator.testId("mru-thread-item-thread_beta"))
          .toHaveAttribute("data-highlighted", "true")
        yield* play
          .expect(Locator.testId("mru-thread-item-thread_alpha"))
          .toHaveAttribute("data-mru-index", "2")

        // Another Ctrl+Tab advances highlight to Alpha; Ctrl+Shift+Tab retreats to Beta
        yield* play.press("Tab", { ctrl: true })
        yield* TestClock.adjust("20 millis")
        yield* play
          .expect(Locator.testId("mru-thread-item-thread_alpha"))
          .toHaveAttribute("data-highlighted", "true")

        yield* play.press("Tab", { ctrl: true, shift: true })
        yield* TestClock.adjust("20 millis")
        yield* play
          .expect(Locator.testId("mru-thread-item-thread_beta"))
          .toHaveAttribute("data-highlighted", "true")

        // Escape cancels cleanly without switching away from Gamma
        yield* play.press("Escape")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("mru-thread-switcher")).toBeAbsent()
        yield* play.expect(Locator.testId("workspace-header-title")).toHaveText("Gamma Research")

        // Ctrl+Tab then Enter commits immediately to Beta
        yield* play.press("Tab", { ctrl: true })
        yield* TestClock.adjust("20 millis")
        yield* play.press("Enter")
        yield* TestClock.adjust("40 millis")
        yield* play.expect(Locator.testId("mru-thread-switcher")).toBeAbsent()
        yield* play.expect(Locator.testId("workspace-header-title")).toHaveText("Beta Engineering")

        // Ctrl+Tab then releasing Ctrl commits back to Gamma (now index 1 in MRU)
        yield* play.press("Tab", { ctrl: true })
        yield* TestClock.adjust("20 millis")
        yield* play
          .expect(Locator.testId("mru-thread-item-thread_gamma"))
          .toHaveAttribute("data-highlighted", "true")
        document.dispatchEvent(new KeyboardEvent("keyup", { key: "Control", bubbles: true }))
        yield* TestClock.adjust("40 millis")
        yield* play.expect(Locator.testId("mru-thread-switcher")).toBeAbsent()
        yield* play.expect(Locator.testId("workspace-header-title")).toHaveText("Gamma Research")
      }).pipe(Effect.provide(makeAppPlayLayer("/chat/thread_alpha")))
  )

  it.effect("jumps directly to 1st-9th top/pinned threads via ⌘1-9 and Alt+1-9 fallback", () =>
    Effect.gen(function*() {
      window.localStorage.clear()
      setViewportWidth(1280)
      const play = yield* HtmlPlay.make(App, {
        route: AppRoute.Conversation({ params: { id: "thread_alpha" } })
      })
      yield* TestClock.adjust("80 millis")

      // Sidebar direct-jump order: [1: thread_pinned (pinned), 2: thread_alpha, 3: thread_beta, 4: thread_gamma]
      yield* play.press("1", { meta: true })
      yield* TestClock.adjust("40 millis")
      yield* play
        .expect(Locator.testId("workspace-header-title"))
        .toHaveText("Pinned Architecture Spec")

      yield* play.press("3", { meta: true })
      yield* TestClock.adjust("40 millis")
      yield* play.expect(Locator.testId("workspace-header-title")).toHaveText("Beta Engineering")

      yield* play.press("4", { meta: true })
      yield* TestClock.adjust("40 millis")
      yield* play.expect(Locator.testId("workspace-header-title")).toHaveText("Gamma Research")

      // Alt+2 cross-platform fallback jumps to Alpha
      yield* play.press("2", { alt: true })
      yield* TestClock.adjust("40 millis")
      yield* play.expect(Locator.testId("workspace-header-title")).toHaveText("Alpha Implementation")
    }).pipe(Effect.provide(makeAppPlayLayer("/chat/thread_alpha")))
  )

  it.effect(
    "pins a Right Panel tab across conversation switches and unpins cleanly in 1 click",
    () =>
      Effect.gen(function*() {
        window.localStorage.clear()
        setViewportWidth(1280)
        const play = yield* HtmlPlay.make(App, {
          route: AppRoute.Conversation({ params: { id: "thread_gamma" } })
        })
        yield* TestClock.adjust("80 millis")

        // Open Right Panel on Knowledge thread Gamma -> Sources tab shows ingested arXiv paper
        yield* play.click(Locator.testId("toggle-inspector-btn"))
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.testId("inspector-pane")).toExist()
        yield* play.expect(Locator.testId("inspector-source-item-1")).toExist()
        yield* play.expect(Locator.testId("inspector-pin-tab-btn")).toExist()

        // Pin Sources tab
        yield* play.click(Locator.testId("inspector-pin-tab-btn"))
        yield* TestClock.adjust("30 millis")
        yield* play
          .expect(Locator.testId("inspector-pin-tab-btn"))
          .toHaveAttribute("aria-pressed", "true")
        yield* play.expect(Locator.testId("pinned-reference-tab-thread_gamma::sources")).toExist()

        // Switch to completely different thread (Beta) -> Pinned Reference Tab stays in tab strip!
        yield* play.click(Locator.testId("sidebar-conv-thread_beta-hit"))
        yield* TestClock.adjust("60 millis")
        yield* play.expect(Locator.testId("workspace-header-title")).toHaveText("Beta Engineering")
        yield* play.expect(Locator.testId("pinned-reference-tab-thread_gamma::sources")).toExist()

        // Click pinned reference tab in Beta -> renders Gamma's pinned Sources reference & source thread hint
        yield* play.click(Locator.testId("pinned-reference-tab-btn-thread_gamma::sources"))
        yield* TestClock.adjust("30 millis")
        yield* play.expect(Locator.testId("pinned-reference-banner")).toHaveText(/Gamma Research/)
        yield* play
          .expect(Locator.testId("pinned-reference-source-1"))
          .toHaveText(/Scaling Sparse Reasoning/)

        // 1-click unpin removes it cleanly
        yield* play.click(Locator.testId("unpin-reference-tab-thread_gamma::sources"))
        yield* TestClock.adjust("30 millis")
        yield* play
          .expect(Locator.testId("pinned-reference-tab-thread_gamma::sources"))
          .toBeAbsent()
        yield* play.expect(Locator.testId("pinned-reference-banner")).toBeAbsent()
      }).pipe(Effect.provide(makeAppPlayLayer("/chat/thread_gamma")))
  )

  it.effect(
    "renders ultrawide split-thread compare (>= 1600px) with zero extra collapsed chrome on narrow viewports",
    () =>
      Effect.gen(function*() {
        window.localStorage.clear()
        // Standard viewport (< 1600px): ZERO extra split-compare chrome!
        setViewportWidth(1280)
        const play = yield* HtmlPlay.make(App, {
          route: AppRoute.Conversation({ params: { id: "thread_alpha" } })
        })
        yield* TestClock.adjust("80 millis")
        yield* play.expect(Locator.testId("toggle-split-thread-btn")).toBeAbsent()
        yield* play.expect(Locator.testId("split-thread-pane")).toBeAbsent()

        // Resize to ultrawide (>= 1600px): quiet split button appears
        setViewportWidth(1680)
        yield* TestClock.adjust("40 millis")
        yield* play.expect(Locator.testId("toggle-split-thread-btn")).toExist()

        // Open side-by-side split-thread compare (selects first other sidebar thread: thread_pinned)
        yield* play.click(Locator.testId("toggle-split-thread-btn"))
        yield* TestClock.adjust("60 millis")
        yield* play.expect(Locator.testId("split-thread-pane")).toExist()
        yield* play
          .expect(Locator.testId("split-thread-pane"))
          .toHaveAttribute("data-split-thread-id", "thread_pinned")
        yield* play.expect(Locator.testId("split-thread-select")).toExist()
        yield* play.expect(Locator.testId("split-thread-message-1")).toExist()

        // Swap primary (thread_alpha) and secondary (thread_pinned) threads
        yield* play.click(Locator.testId("split-thread-swap-btn"))
        yield* TestClock.adjust("60 millis")
        yield* play
          .expect(Locator.testId("split-thread-pane"))
          .toHaveAttribute("data-split-thread-id", "thread_alpha")
        yield* play
          .expect(Locator.testId("workspace-header-title"))
          .toHaveText("Pinned Architecture Spec")

        // Close split-thread compare -> zero leftover split pane
        yield* play.click(Locator.testId("split-thread-close-btn"))
        yield* TestClock.adjust("30 millis")
        yield* play.expect(Locator.testId("split-thread-pane")).toBeAbsent()
      }).pipe(Effect.provide(makeAppPlayLayer("/chat/thread_alpha")))
  )
})

// ---- 2. Day-0 `attach_model_endpoint` & `registry_whats_new` Integration & Security ----

describe("ADE-8 Day-0 Model-of-the-Week Attach & ACP Registry Diff", () => {
  it.effect(
    "attaches OpenRouter, xAI, Fireworks, Together, Ollama, and custom HTTPS endpoints with SSRF rejection, zero secret leakage, SecretRequestCard, and OAComposer picker visibility",
    () =>
      Effect.gen(function*() {
        const secretRegistry = makeSecretProviderRegistry()
        const store = AgentRuntimeStore.makeMemory({ secretRegistry })
        const accountId = "acct_day0_presets"

        // 1. OpenRouter without API key -> auth_required + ephemeral SecretRequestCard descriptor
        const openRouterRes = yield* store.attachModelEndpoint(accountId, {
          preset: "openrouter",
          modelId: "deepseek/deepseek-r2",
          sessionId: "sess_day0_1"
        })
        expect(openRouterRes.ok).toBe(true)
        expect(openRouterRes.baseUrl).toBe(MODEL_ENDPOINT_PRESETS.openrouter.baseUrl)
        expect(openRouterRes.runtime.kind).toBe("openai_compat")
        expect(openRouterRes.runtime.status).toBe("auth_required")
        expect(openRouterRes.requiresAuth).toBe(true)
        assert(openRouterRes.secretRequest !== null)
        expect(openRouterRes.secretRequest.kind).toBe("secret_request")
        expect(openRouterRes.secretRequest.cardKind).toBe("SecretRequestCard")
        expect(openRouterRes.secretRequest.secretEnvVar).toBe("OPENROUTER_API_KEY")
        expect(openRouterRes.secretRequest.providerLabel).toBe("OpenRouter")
        expect(openRouterRes.secretRequest.runtimeId).toBe(openRouterRes.runtime.runtimeId)
        expect(openRouterRes.secretRequest.requestId).toBeTruthy()

        // 2. xAI with 1Password op:// reference -> connected immediately, zero secretRequest
        const xaiRes = yield* store.attachModelEndpoint(accountId, {
          preset: "xai",
          modelId: "x-ai/grok-next",
          secretReference: "op://Engineering/xAI/api_key"
        })
        expect(xaiRes.baseUrl).toBe("https://api.x.ai/v1")
        expect(xaiRes.runtime.status).toBe("connected")
        expect(xaiRes.requiresAuth).toBe(false)
        expect(xaiRes.secretRequest).toBeNull()

        // 3. Fireworks & Together presets
        const fireworksRes = yield* store.attachModelEndpoint(accountId, {
          preset: "fireworks",
          modelId: "accounts/fireworks/models/deepseek-v3"
        })
        expect(fireworksRes.baseUrl).toBe("https://api.fireworks.ai/inference/v1")
        expect(fireworksRes.secretRequest?.secretEnvVar).toBe("FIREWORKS_API_KEY")

        const togetherRes = yield* store.attachModelEndpoint(accountId, {
          preset: "together",
          modelId: "deepseek-ai/DeepSeek-R1"
        })
        expect(togetherRes.baseUrl).toBe("https://api.together.xyz/v1")
        expect(togetherRes.secretRequest?.secretEnvVar).toBe("TOGETHER_API_KEY")

        // 4. Ollama local loopback -> connected without API key, hostScope="desktop"
        const ollamaRes = yield* store.attachModelEndpoint(accountId, {
          preset: "ollama",
          modelId: "qwen3-coder:32b",
          displayName: "Local Qwen3 Coder"
        })
        expect(ollamaRes.baseUrl).toBe("http://127.0.0.1:11434/v1")
        expect(ollamaRes.runtime.hostScope).toBe("desktop")
        expect(ollamaRes.runtime.status).toBe("connected")
        expect(ollamaRes.requiresAuth).toBe(false)
        expect(ollamaRes.secretRequest).toBeNull()

        // 5. Custom HTTPS with API key over HTTP path -> encrypted at rest, NEVER echoed in DTO or listRuntimes
        const secretFixture = "sk-day0-super-secret-value-never-echo-99999"
        const customRes = yield* store.attachModelEndpoint(
          accountId,
          {
            preset: "custom",
            baseUrl: "https://models.example.com/v1",
            modelId: "google/gemini-4-neon",
            displayName: "Gemini 4 Neon Gateway",
            apiKey: secretFixture
          },
          { allowRawApiKey: true }
        )
        expect(customRes.runtime.status).toBe("connected")
        expect(customRes.secretRequest).toBeNull()
        expect(JSON.stringify(customRes)).not.toContain(secretFixture)

        // Immediately visible in listRuntimes and selectable in OAComposer runtime picker!
        const listed = yield* store.listRuntimes(accountId)
        expect(listed.length).toBe(6)
        expect(JSON.stringify(listed)).not.toContain(secretFixture)
        const composerOptions = listed.map(agentRuntimeToComposerOption)
        expect(
          composerOptions.some(
            (opt) =>
              opt.runtimeId === openRouterRes.runtime.runtimeId &&
              opt.model === "deepseek/deepseek-r2"
          )
        ).toBe(true)
        expect(
          composerOptions.some(
            (opt) =>
              opt.runtimeId === customRes.runtime.runtimeId &&
              opt.model === "google/gemini-4-neon"
          )
        ).toBe(true)

        // 6. SSRF rejection across private/loopback/link-local/metadata/HTTP URLs
        const forbiddenUrls = [
          { preset: "custom" as const, baseUrl: "http://models.example.com/v1" },
          { preset: "custom" as const, baseUrl: "https://127.0.0.1:8080/v1" },
          { preset: "custom" as const, baseUrl: "https://169.254.169.254/latest/meta-data/" },
          { preset: "custom" as const, baseUrl: "https://10.0.0.12/v1" },
          { preset: "custom" as const, baseUrl: "https://metadata.google.internal/computeMetadata/v1" },
          { preset: "ollama" as const, baseUrl: "http://169.254.169.254/latest/meta-data/" }
        ]
        for (const bad of forbiddenUrls) {
          const failed = yield* Effect.result(
            store.attachModelEndpoint(accountId, {
              preset: bad.preset,
              baseUrl: bad.baseUrl,
              modelId: "probe-model"
            })
          )
          assert(Result.isFailure(failed))
          expect(failed.failure.status).toBe(400)
        }
      })
  )

  it.effect(
    "computes deterministic ACP Registry diffs (added, updated, removed) and tracks per-account seen snapshots",
    () =>
      Effect.gen(function*() {
        const bundled = BUNDLED_ACP_REGISTRY_CATALOG
        expect(bundled.agents.length).toBeGreaterThan(5)
        const targetToBump = bundled.agents[0]!
        const targetToRemove = bundled.agents[1]!

        const liveCatalog: AcpRegistryCatalog = {
          version: "1.0.1",
          agents: [
            { ...targetToBump, version: "9.9.9" },
            ...bundled.agents.slice(2),
            {
              id: "neon-day0-agent",
              name: "Neon Day-0 Agent",
              version: "1.0.0",
              description: "Day-0 experimental ACP runtime.",
              license_url: "https://openagents.com/LICENSE",
              distribution: {
                npx: { package: "@openagentsinc/neon-day0-acp@1.0.0" }
              }
            }
          ]
        }

        const registry = AcpRegistryService.make({
          offlineOnly: false,
          fetchImpl: async () =>
            new Response(JSON.stringify(liveCatalog), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
        })

        // First check for Alice computes exact added / updated / removed deltas
        const firstAlice = yield* registry.checkWhatsNew({
          accountId: "acct_alice",
          forceRefresh: true
        })
        expect(firstAlice.upToDate).toBe(false)
        expect(firstAlice.source).toBe("cdn")
        expect(firstAlice.totalCount).toBe(liveCatalog.agents.length)
        expect(firstAlice.checkedAtMs).toBeGreaterThan(0)
        expect(firstAlice.addedAgents.map((a) => a.id)).toEqual(["neon-day0-agent"])
        expect(firstAlice.updatedVersions).toEqual([
          {
            id: targetToBump.id,
            name: targetToBump.name,
            previousVersion: targetToBump.version,
            nextVersion: "9.9.9"
          }
        ])
        expect(firstAlice.removedAgents.map((a) => a.id)).toEqual([targetToRemove.id])

        // Second check for Alice against the same catalog is cleanly up-to-date
        const secondAlice = yield* registry.checkWhatsNew({
          accountId: "acct_alice",
          forceRefresh: true
        })
        expect(secondAlice.upToDate).toBe(true)
        expect(secondAlice.addedAgents).toEqual([])
        expect(secondAlice.updatedVersions).toEqual([])
        expect(secondAlice.removedAgents).toEqual([])
        expect(secondAlice.summary).toContain("up to date")

        // Separate account Bob still sees the delta against the bundled baseline!
        const firstBob = yield* registry.checkWhatsNew({
          accountId: "acct_bob",
          forceRefresh: true
        })
        expect(firstBob.upToDate).toBe(false)
        expect(firstBob.addedAgents.map((a) => a.id)).toEqual(["neon-day0-agent"])
      })
  )

  it.effect(
    "serves authenticated HTTP routes, passes MCP OutputSchemaValidator, enforces mcp:write vs mcp:read scopes, and exposes ProgressiveGateway paths",
    () =>
      Effect.gen(function*() {
        expect(DAY0_RUNTIME_ROUTE_SPECS).toHaveLength(2)
        expect(RUNTIMES_MCP_TOOL_NAMES).toContain("runtimes_attach_model_endpoint")
        expect(RUNTIMES_MCP_TOOL_NAMES).toContain("runtimes_registry_whats_new")
        expect(RUNTIMES_MCP_WRITE_TOOLS.has("runtimes_attach_model_endpoint")).toBe(true)
        expect(RUNTIMES_MCP_WRITE_TOOLS.has("runtimes_registry_whats_new")).toBe(false)

        const auth = makeTestAuth()
        const secretRegistry = makeSecretProviderRegistry()
        const bundled = BUNDLED_ACP_REGISTRY_CATALOG
        const bumped = bundled.agents[0]!
        const liveCatalog: AcpRegistryCatalog = {
          version: "1.0.2",
          agents: [
            { ...bumped, version: "9.8.7" },
            ...bundled.agents.slice(1),
            {
              id: "grok-day0-preview",
              name: "Grok Day-0 Preview",
              version: "0.9.0",
              description: "Day-0 preview ACP agent.",
              license_url: "https://x.ai/LICENSE",
              distribution: { npx: { package: "@xai/grok-day0-acp@0.9.0" } }
            }
          ]
        }
        const acpRegistry = AcpRegistryService.make({
          offlineOnly: false,
          fetchImpl: async () =>
            new Response(JSON.stringify(liveCatalog), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
        })
        const runtimeStore = AgentRuntimeStore.makeMemory({
          registry: acpRegistry,
          secretRegistry
        })

        // A. HTTP routes: 401 when unauthenticated, 201 / 200 when authenticated
        const httpLayer = Layer.mergeAll(
          Layer.succeed(Auth, auth),
          Layer.succeed(AgentRuntimeStore, runtimeStore),
          Layer.succeed(AcpRegistryService, acpRegistry),
          Layer.succeed(SecretProviderRegistry, secretRegistry),
          DesktopHostHub.layerMemory
        )
        const { handler, dispose } = HttpRouter.toWebHandler(
          RuntimeRoutes.pipe(Layer.provideMerge(HttpServer.layerServices), Layer.provide(httpLayer))
        )
        try {
          const unauthAttach = yield* Effect.promise(() =>
            handler(
              new Request("http://localhost/api/runtimes/attach-model-endpoint", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ preset: "openrouter", modelId: "deepseek/deepseek-r2" })
              })
            )
          )
          expect(unauthAttach.status).toBe(401)

          const unauthWhatsNew = yield* Effect.promise(() =>
            handler(new Request("http://localhost/api/runtimes/registry/whats-new"))
          )
          expect(unauthWhatsNew.status).toBe(401)

          const token = signNativeAccessToken(
            { accountId: "acct_http_day0", kind: "person", label: "HTTP Day-0" },
            "ade8-test-auth-secret-0123456789abcdef"
          )

          const attachHttpRes = yield* Effect.promise(() =>
            handler(
              new Request("http://localhost/api/runtimes/attach-model-endpoint", {
                method: "POST",
                headers: {
                  authorization: `Bearer ${token}`,
                  "content-type": "application/json"
                },
                body: JSON.stringify({
                  preset: "openrouter",
                  modelId: "deepseek/deepseek-r2",
                  sessionId: "sess_http_1"
                })
              })
            )
          )
          expect(attachHttpRes.status).toBe(201)
          const attachJson = (yield* Effect.promise(() =>
            attachHttpRes.json()
          )) as AttachModelEndpointResponse
          expect(attachJson.ok).toBe(true)
          expect(attachJson.secretRequest?.cardKind).toBe("SecretRequestCard")

          const whatsNewHttpRes = yield* Effect.promise(() =>
            handler(
              new Request("http://localhost/api/runtimes/registry/whats-new", {
                headers: { authorization: `Bearer ${token}` }
              })
            )
          )
          expect(whatsNewHttpRes.status).toBe(200)
          const whatsNewJson = (yield* Effect.promise(() =>
            whatsNewHttpRes.json()
          )) as AcpRegistryWhatsNewResult
          expect(whatsNewJson.addedAgents.map((a) => a.id)).toContain("grok-day0-preview")
        } finally {
          yield* Effect.promise(() => dispose())
        }

        // B. MCP Tool OutputSchemaValidator + OAuth scopes + Raw Secret Rejection
        const handlers = makeRuntimesToolkitHandlers({
          runtimeStore,
          acpRegistry,
          secretRegistry
        })
        const fullMiddleware = makeMcpAuthMiddleware(auth, {
          fallbackAccount: makeAccountCtx("acct_mcp_day0", ALL_MCP_SCOPES)
        })
        const fullClient = yield* McpTest.makeClient(
          McpServer.toolkit(RuntimesMcpToolkit).pipe(
            Layer.provide(handlers),
            Layer.provide(fullMiddleware.layer)
          ),
          { protocols: [McpProtocol.v2026_07_28] }
        )
        const tools = (yield* fullClient.listTools()).tools
        const attachTool = tools.find((t) => t.name === "runtimes_attach_model_endpoint")
        const whatsNewTool = tools.find((t) => t.name === "runtimes_registry_whats_new")
        assert(attachTool?.outputSchema !== undefined)
        assert(whatsNewTool?.outputSchema !== undefined)

        // Reject raw API key pasted into MCP tool call without echoing it
        const secretLeakAttempt = "sk-or-v1-leaked-secret-token-abcdef123456"
        const rejectedSecret = yield* fullClient.callTool({
          name: "runtimes_attach_model_endpoint",
          arguments: {
            preset: "openrouter",
            model_id: "deepseek/deepseek-r2",
            secret_reference: secretLeakAttempt
          }
        })
        expect(rejectedSecret.isError).toBe(true)
        expect(JSON.stringify(rejectedSecret)).not.toContain(secretLeakAttempt)

        // Valid MCP attach_model_endpoint passes OutputSchemaValidator
        const mcpAttachRes = yield* fullClient.callTool({
          name: "runtimes_attach_model_endpoint",
          arguments: {
            preset: "xai",
            model_id: "x-ai/grok-next",
            session_id: "sess_mcp_day0"
          }
        })
        expect(mcpAttachRes.isError).not.toBe(true)
        const attachValidation = validateOutputAgainstSchema(
          mcpAttachRes.structuredContent,
          attachTool.outputSchema
        )
        expect(attachValidation).toEqual([])
        const mcpAttachBody = mcpAttachRes.structuredContent as AttachModelEndpointResponse
        expect(mcpAttachBody.secretRequest?.cardKind).toBe("SecretRequestCard")
        expect(mcpAttachBody.secretRequest?.secretEnvVar).toBe("XAI_API_KEY")

        // Valid MCP registry_whats_new passes OutputSchemaValidator
        const mcpWhatsNewRes = yield* fullClient.callTool({
          name: "runtimes_registry_whats_new",
          arguments: { force_refresh: true }
        })
        expect(mcpWhatsNewRes.isError).not.toBe(true)
        const whatsNewValidation = validateOutputAgainstSchema(
          mcpWhatsNewRes.structuredContent,
          whatsNewTool.outputSchema
        )
        expect(whatsNewValidation).toEqual([])

        // OAuth scope check: mcp:read allows registry_whats_new, denies attach_model_endpoint
        const readMiddleware = makeMcpAuthMiddleware(auth, {
          fallbackAccount: makeAccountCtx("acct_mcp_read", ["mcp:read"])
        })
        const readClient = yield* McpTest.makeClient(
          McpServer.toolkit(RuntimesMcpToolkit).pipe(
            Layer.provide(handlers),
            Layer.provide(readMiddleware.layer)
          ),
          { protocols: [McpProtocol.v2026_07_28] }
        )
        const readWhatsNew = yield* readClient.callTool({
          name: "runtimes_registry_whats_new",
          arguments: {}
        })
        expect(readWhatsNew.isError).not.toBe(true)

        const deniedAttach = yield* Effect.result(
          readClient.callTool({
            name: "runtimes_attach_model_endpoint",
            arguments: { preset: "openrouter", model_id: "deepseek/deepseek-r2" }
          })
        )
        assert(Result.isFailure(deniedAttach))
        expect(String(deniedAttach.failure)).toContain("mcp:write")

        // C. ProgressiveGateway discovery & execution
        const gwBase = Layer.mergeAll(
          Layer.succeed(Auth, auth),
          SessionEventStore.layerMemory,
          WorkerBackend.layerUnattached(),
          DesktopHostHub.layerMemory,
          Layer.succeed(AgentRuntimeStore, runtimeStore),
          Layer.succeed(AcpRegistryService, acpRegistry),
          Layer.succeed(SecretProviderRegistry, secretRegistry)
        )
        const gwLayer = ProgressiveGateway.layer.pipe(
          Layer.provide(SessionHub.layer.pipe(Layer.provideMerge(gwBase)))
        )
        yield* Effect.gen(function*() {
          const gw = yield* ProgressiveGateway
          const gwAcc = makeAccountCtx("acct_gw_day0", ALL_MCP_SCOPES)
          const searchRes = yield* gw.search(gwAcc, { namespace: "openagents.runtimes", limit: 20 })
          const paths = searchRes.items.map((m) => m.path)
          expect(paths).toContain("openagents.runtimes.attach_model_endpoint")
          expect(paths).toContain("openagents.runtimes.registry_whats_new")

          const callRes = yield* gw.call(gwAcc, {
            calls: [
              {
                path: "openagents.runtimes.attach_model_endpoint",
                input: { preset: "ollama", model_id: "llama3.3" }
              },
              {
                path: "openagents.runtimes.registry_whats_new",
                input: { force_refresh: true }
              }
            ]
          })
          expect(callRes.results).toHaveLength(2)
          expect(callRes.results[0]?.ok).toBe(true)
          expect(callRes.results[1]?.ok).toBe(true)
        }).pipe(Effect.provide(gwLayer))
      })
  )
})
