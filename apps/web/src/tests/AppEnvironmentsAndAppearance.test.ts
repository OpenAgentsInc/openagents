// @vitest-environment happy-dom
// Firm reason: 6 (Vitest UI parity tests for OpenAgentsApp Environments & Machines, Appearance, and Settings).
import { BrowserHost } from "effect/ui/html"
import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer } from "effect"
import {
  ApplyAppUpdate,
  OpenAgentsApp,
  AppMsg,
  CheckAppUpdate,
  dispatchAppOpenEnvironments,
  dispatchAppOpenSettings,
  dispatchAppWorkerEvent,
  HydrateAppConvex,
  InterruptAppTurn,
  LoadAppConversation,
  PickAppCwd,
  ProcessAppImages,
  resetAppNativeBridgeForTests,
  SaveAppAssistantTurn,
  SaveAppUserMessage,
  ScheduleAppFadeSettle,
  ScheduleAppStreamFlush,
  SetAppConversation,
  SetAppCwd,
  StartAppMagicAuth,
  StartAppOAuth,
  SubmitAppPrompt,
  VerifyAppMagicAuth
} from "../client/OpenAgentsApp.ts"
import { APP_ENV_PREFS_STORAGE_KEY } from "../client/app/environmentsState.ts"


const flushUi = async (ticks = 6) => {
  // arch-allow-timer: bounded 15ms happy-dom macrotask drain for OpenAgentsApp fiber dispatch
  for (let i = 0; i < ticks; i++) {
    await new Promise((r) => setTimeout(r, 15))
  }
}

const makeAppTestLayer = () =>
  Layer.mergeAll(
    StartAppMagicAuth.toLayer(() => Effect.succeed(AppMsg.LoginMagicStartSettled({ result: { ok: true } }))),
    VerifyAppMagicAuth.toLayer(() => Effect.succeed(AppMsg.LoginAuthSettled({ result: { ok: true } }))),
    StartAppOAuth.toLayer(() => Effect.succeed(AppMsg.LoginAuthSettled({ result: { ok: true } }))),
    HydrateAppConvex.toLayer(({ accountId }) =>
      Effect.succeed(
        AppMsg.ConvexHydrated({
          result: { accountId, conversationId: "", conversations: [], messages: [] }
        })
      )
    ),
    LoadAppConversation.toLayer(({ accountId, conversationId, gen }) =>
      Effect.succeed(
        AppMsg.ConversationLoaded({
          result: { accountId, conversationId, gen, ok: true, lastEventSeq: 0, messages: [] }
        })
      )
    ),
    SetAppConversation.toLayer(() => Effect.void),
    SaveAppUserMessage.toLayer(() => Effect.void),
    SaveAppAssistantTurn.toLayer(() => Effect.void),
    SubmitAppPrompt.toLayer(() => Effect.succeed(AppMsg.SubmitAck({ accepted: true }))),
    InterruptAppTurn.toLayer(() => Effect.void),
    PickAppCwd.toLayer(() => Effect.void),
    ProcessAppImages.toLayer(({ gen }) =>
      Effect.succeed(AppMsg.ProcessedImages({ gen, attachments: [], error: null }))
    ),
    SetAppCwd.toLayer(() => Effect.void),
    CheckAppUpdate.toLayer(() => Effect.void),
    ApplyAppUpdate.toLayer(() => Effect.void),
    ScheduleAppStreamFlush.toLayer(({ gen, wakeAt }) =>
      Effect.succeed(AppMsg.IdleFlushElapsed({ gen, at: wakeAt }))
    ),
    ScheduleAppFadeSettle.toLayer(({ messageId }) =>
      Effect.succeed(AppMsg.FadeSettled({ messageId }))
    )
  )

describe("OpenAgentsApp iOS & macOS parity: Environments & Machines, Appearance, and Settings", () => {
  it("renders Environments & Machines, supports CRUD & machine connect/select, and applies Darklit with no theme picker", async () => {
    resetAppNativeBridgeForTests()
    window.localStorage.clear()
    document.documentElement.removeAttribute("data-color-theme")
    document.documentElement.removeAttribute("data-theme")
    document.documentElement.setAttribute("data-desktop-os", "ios")
    document.documentElement.setAttribute("data-mobile-os", "ios")

    const nativeMessages: Array<Record<string, unknown>> = []
    let envsList: Array<Record<string, unknown>> = [
      {
        id: "env_empty",
        name: "Empty Workspace",
        description: "Clean sandbox",
        image: "oa-sandbox:trixie-coax",
        repos: [],
        setupCommand: "",
        isDefault: true,
        builtIn: true,
        updatedAtMs: 1
      },
      {
        id: "env_repo_1",
        name: "OpenAgents Core",
        description: "Monorepo",
        image: "oa-sandbox:trixie-coax",
        repos: [{ slug: "OpenAgentsInc/openagents", ref: "main" }],
        setupCommand: "pnpm install",
        isDefault: false,
        builtIn: false,
        updatedAtMs: 2
      }
    ]
    let hostsList: Array<Record<string, unknown>> = [
      {
        id: "host_mac_1",
        label: "Chris MacBook Pro",
        hostname: "chris-mbp.local",
        platform: "darwin",
        arch: "arm64",
        online: true,
        lastSeenMs: Date.now(),
        workspaceRoots: ["/Users/chris/work/openagents"],
        capabilities: ["exec", "pty"],
        activeGrants: [{ id: "grant_1" }]
      }
    ]

    const win = window as unknown as Record<string, unknown>
    win["__oaDesktopPostMessage"] = (raw: unknown) => {
      if (typeof raw !== "object" || raw === null) return
      const msg = raw as Record<string, unknown>
      nativeMessages.push(msg)
      const id = typeof msg["id"] === "string" ? msg["id"] : ""
      const method = typeof msg["method"] === "string" ? msg["method"] : ""
      const rpcReply = win["__oaAppRpc"] as ((rid: string, res: unknown) => void) | undefined
      if (!rpcReply || !id) return
      if (method === "creditsStatus") {
        queueMicrotask(() =>
          rpcReply(id, {
            ok: true,
            credits: {
              balanceUsdMicros: 10_000_000,
              starterClaimed: true,
              starterCapReached: false,
              githubConnected: true,
              githubLogin: "octocat"
            }
          })
        )
        return
      }
      if (method === "cloudApi") {
        const httpMethod = String(msg["httpMethod"] ?? "GET")
        const path = String(msg["path"] ?? "")
        queueMicrotask(() => {
          if (httpMethod === "GET" && path.startsWith("/api/teams")) {
            rpcReply(id, { ok: true, status: 200, data: { teams: [], pendingInvitations: [] } })
          } else if (httpMethod === "GET" && path.startsWith("/api/projects")) {
            rpcReply(id, { ok: true, status: 200, data: { projects: [] } })
          } else if (httpMethod === "GET" && path.startsWith("/api/environments")) {
            rpcReply(id, {
              ok: true,
              status: 200,
              data: { environments: envsList, cachedRepos: ["OpenAgentsInc/openagents"] }
            })
          } else if (httpMethod === "POST" && path === "/api/environments") {
            const payload = (msg["payload"] as Record<string, unknown>) ?? {}
            const created = {
              id: "env_created_1",
              name: String(payload["name"] ?? "Custom"),
              description: "",
              image: "oa-sandbox:trixie-coax",
              repos: Array.isArray(payload["repos"]) ? payload["repos"] : [],
              setupCommand: String(payload["setupCommand"] ?? ""),
              isDefault: false,
              builtIn: false,
              updatedAtMs: Date.now()
            }
            envsList = [...envsList, created]
            rpcReply(id, { ok: true, status: 200, data: { environment: created } })
          } else if (httpMethod === "GET" && path.startsWith("/api/desktop/hosts")) {
            rpcReply(id, { ok: true, status: 200, data: { hosts: hostsList } })
          } else if (httpMethod === "POST" && path === "/api/desktop/token") {
            rpcReply(id, {
              ok: true,
              status: 200,
              data: { command: "curl -fsSL https://openagents.com/bridge | sh" }
            })
          } else if (httpMethod === "POST" && path.includes("/revoke")) {
            hostsList = []
            rpcReply(id, { ok: true, status: 200, data: { ok: true } })
          } else {
            rpcReply(id, { ok: true, status: 200, data: {} })
          }
        })
      }
    }

    const rootEl = document.createElement("div")
    document.body.appendChild(rootEl)

    const fiber = Layer.launch(
      Layer.effectDiscard(BrowserHost.mountEffect(OpenAgentsApp, {}, rootEl)).pipe(
        Layer.provide(makeAppTestLayer())
      )
    ).pipe(Effect.runFork)

    try {
      await flushUi()
      dispatchAppWorkerEvent({
        kind: "auth",
        state: "signed_in",
        accountId: "acct_ios_test",
        email: "chris@openagents.com",
        label: "Chris"
      })
      await flushUi(10)

      // 1. Open Environments directly via bridge dispatcher (used by mobile.openEnvironments)
      dispatchAppOpenEnvironments()
      await flushUi(10)

      const envView = rootEl.querySelector('[data-testid="app-environments-view"]')
      assert.ok(envView, "Expected the Environments map to render")
      const nodeOf = (id: string) =>
        document.querySelector<HTMLElement>(`[data-testid="app-env-map-node-${id}"]`)
      const stateButton = () =>
        document.querySelector<HTMLButtonElement>(
          '[data-testid="app-env-map-inspector"] .oa-inspector-card-action'
        )
      expect(nodeOf("env:env_repo_1")?.getAttribute("aria-label")).toContain("OpenAgents Core")

      // 2. Select a sandbox on the map, then press its one state button -> setEnvironment & persists
      const sandboxNode = nodeOf("env:env_repo_1")
      assert.ok(sandboxNode, "Expected a map node for OpenAgents Core")
      sandboxNode.click()
      await flushUi()
      const useSandboxBtn = stateButton()
      assert.ok(useSandboxBtn, "Expected the Use button for OpenAgents Core")
      expect(useSandboxBtn.textContent).toContain("Use")
      useSandboxBtn.click()
      await flushUi()

      expect(nativeMessages).toContainEqual({
        method: "setEnvironment",
        environmentId: "env_repo_1",
        executionTarget: "cloud",
        desktopHostId: "",
        desktopCwd: ""
      })
      expect(window.localStorage.getItem(APP_ENV_PREFS_STORAGE_KEY)).toContain("env_repo_1")

      // 3. Select the online machine, use it, then ask for a connect command from `+`
      const machineNode = nodeOf("host:host_mac_1")
      assert.ok(machineNode, "Expected a map node for the machine")
      expect(machineNode.getAttribute("aria-label")).toContain("Chris MacBook Pro")
      machineNode.click()
      await flushUi()
      const useMachineBtn = stateButton()
      assert.ok(useMachineBtn, "Expected the Use button for the online machine")
      useMachineBtn.click()
      await flushUi()

      expect(nativeMessages).toContainEqual({
        method: "setEnvironment",
        environmentId: "env_repo_1",
        executionTarget: "desktop",
        desktopHostId: "host_mac_1",
        desktopCwd: "/Users/chris/work/openagents"
      })

      const addBtn = document.querySelector<HTMLButtonElement>('[data-testid="app-env-add"]')
      assert.ok(addBtn, "Expected the + menu")
      addBtn.click()
      await flushUi()
      const mintBtn = document.querySelector<HTMLElement>(
        '[data-testid="app-env-mint-token-btn"]'
      )
      assert.ok(mintBtn, "Expected the Machine item")
      mintBtn.click()
      await flushUi(8)
      expect(document.querySelector('[data-testid="app-env-connect-cmd"]')?.textContent).toContain(
        "https://openagents.com/bridge"
      )

      // 4. Open Settings directly via bridge dispatcher (used by mobile.openSettings)
      dispatchAppOpenSettings()
      await flushUi(8)

      const settingsView = rootEl.querySelector('[data-testid="app-settings-view"]')
      assert.ok(settingsView, "Expected Settings view to render")
      assert.strictEqual(
        rootEl.querySelector('[data-testid="app-settings-appearance"]'),
        null,
        "Darklit is the only theme: Settings has no Appearance picker"
      )
      assert.ok(
        rootEl.querySelector('[data-testid="app-settings-environments-btn"]'),
        "Expected Environments & Machines card in Settings"
      )
      assert.ok(
        rootEl.querySelector('[data-testid="app-settings-github"]'),
        "Expected GitHub connection card in Settings"
      )
      assert.ok(
        rootEl.querySelector('[data-testid="app-settings-about"]'),
        "Expected About OpenAgents card in Settings"
      )

      // 5. Darklit is applied on boot and there is no theme card to pick
      expect(rootEl.querySelector('[data-testid^="appearance-theme-card-"]')).toBeNull()
      expect(document.documentElement.getAttribute("data-color-theme")).toBe("darklit")
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark")
      expect(
        nativeMessages.some((m) => m["method"] === "setColorTheme" && m["colorTheme"] !== "darklit")
      ).toBe(false)
    } finally {
      Effect.runFork(Fiber.interrupt(fiber))
      rootEl.remove()
      delete win["__oaDesktopPostMessage"]
      document.documentElement.removeAttribute("data-desktop-os")
      document.documentElement.removeAttribute("data-mobile-os")
    }
  })
})
