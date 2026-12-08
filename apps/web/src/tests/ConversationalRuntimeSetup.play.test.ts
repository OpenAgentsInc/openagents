// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Result, Stream } from "effect"
import { McpProtocol, McpServer, McpTest } from "effect/ai"
import { HttpRouter, HttpServer } from "effect/http"
import { TestClock } from "effect/testing"
import { afterEach, beforeEach } from "vitest"
import { setWebExtendedWorkspaceUiForTests } from "@openagentsinc/shared/workspace-flags.ts"
import { App } from "../client/App.ts"
import {
  DisconnectRuntimeAck,
  DisconnectRuntimeCommand,
  TestRuntimeAck,
  TestRuntimeCommand
} from "../client/commands/RuntimeCommands.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { ProviderAccountsQuery } from "../client/queries/ProviderAccountQueries.ts"
import { RuntimesQuery } from "../client/queries/RuntimeQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  WorkspaceQueriesSsr
} from "../client/queries/WorkspaceQueries.ts"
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
import { AcpRegistryService } from "../server/AcpRegistryService.ts"
import { AgentRuntimeStore } from "../server/AgentRuntimeStore.ts"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { loadManagedPolicyFromEnv } from "../server/ManagedPolicy.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { RuntimeRoutes } from "../server/routes/runtimeRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { makeSecretProviderRegistry, SecretProviderRegistry } from "../server/secrets/SecretProvider.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import {
  DEFAULT_CONNECT_RUNTIME_PROMPT,
  defaultCapabilitiesForRuntimeKind,
  NATIVE_OPENAGENTS_RUNTIME_ID,
  type AgentRuntimeRecord
} from "@openagentsinc/shared/agent-runtimes.ts"
import {
  detectRuntimeSetupIntent,
  makeFallbackCoordinatorDecision
} from "@openagentsinc/shared/coordinator-decision.ts"
import { makeManagedProviderAccount } from "@openagentsinc/shared/provider-accounts.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"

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
    sessionSecret: "acp4-test-auth-secret-0123456789abcdef",
    apiTokens: new Map(),
    defaultDevAccount: "acct_acp4_dev"
  })

const sampleCustomRuntimes = (): ReadonlyArray<AgentRuntimeRecord> => [
  {
    runtimeId: NATIVE_OPENAGENTS_RUNTIME_ID,
    accountId: "acct_ui_acp4",
    displayName: "OpenAgents Managed",
    kind: "native",
    transportConfig: {
      kind: "native",
      provider: "openagents",
      providerAccountId: "managed_openagents_default",
      harness: "oa-worker"
    },
    hostScope: "cloud",
    capabilities: defaultCapabilitiesForRuntimeKind("native", "cloud"),
    status: "connected",
    managedPolicyLocked: false,
    createdAtMs: 1_795_900_000_000,
    updatedAtMs: 1_795_900_000_000
  },
  {
    runtimeId: "rt_grok_build",
    accountId: "acct_ui_acp4",
    displayName: "Grok Build",
    kind: "acp_registry",
    registryAgentId: "grok-build",
    transportConfig: {
      kind: "acp_registry",
      registryAgentId: "grok-build",
      distributionKind: "npx",
      envSecretKeys: ["XAI_API_KEY"]
    },
    hostScope: "cloud",
    capabilities: defaultCapabilitiesForRuntimeKind("acp_registry", "cloud"),
    status: "connected",
    version: "0.2.0",
    managedPolicyLocked: false,
    createdAtMs: 1_795_900_000_100,
    updatedAtMs: 1_795_900_000_100
  },
  {
    runtimeId: "rt_hermes_research",
    accountId: "acct_ui_acp4",
    displayName: "Hermes Research",
    kind: "acp_local",
    registryAgentId: "hermes",
    transportConfig: {
      kind: "acp_stdio",
      command: "hermes",
      args: ["acp", "-p", "research"]
    },
    hostScope: "desktop",
    desktopHostId: "host_mbp_1",
    capabilities: defaultCapabilitiesForRuntimeKind("acp_local", "desktop"),
    status: "degraded",
    managedPolicyLocked: false,
    createdAtMs: 1_795_900_000_200,
    updatedAtMs: 1_795_900_000_200
  }
]

afterEach(() => {
  if (typeof window !== "undefined") {
    window.history.replaceState(null, "", "/")
  }
})

// ---- 1. MCP Tools, OAuth Scope Enforcement, OutputSchemaValidator & ProgressiveGateway ----

describe("ACP-4 MCP RuntimesControlPlane: OAuth scopes, OutputSchemaValidator & ProgressiveGateway (#45)", () => {
  it.effect(
    "exposes all 9 runtimes.* tools, enforces read vs write OAuth scopes, validates every outputSchema, and is discoverable via ProgressiveGateway",
    () =>
      Effect.gen(function*() {
        const auth = makeTestAuth()
        const acpRegistry = AcpRegistryService.make({ offlineOnly: true })
        const runtimeStore = AgentRuntimeStore.makeMemory({ registry: acpRegistry })
        const secretRegistry = makeSecretProviderRegistry()

        const handlers = makeRuntimesToolkitHandlers({
          runtimeStore,
          acpRegistry,
          secretRegistry,
          probeHostHook: ({ hostScope }) =>
            Effect.succeed({
              hostScope,
              hostId: hostScope === "desktop" ? "host_mbp_1" : null,
              hostLabel: hostScope === "desktop" ? "MacBook Pro" : "Cloud Sandbox",
              platform: "darwin-aarch64",
              online: true,
              installedCount: 2,
              clis: [
                {
                  id: "grok-build",
                  command: "grok",
                  installed: false,
                  resolvedPath: null,
                  source: "custom_probe",
                  registryAgentId: "grok-build"
                },
                {
                  id: "hermes",
                  command: "hermes",
                  installed: true,
                  resolvedPath: "/usr/local/bin/hermes",
                  source: "custom_probe",
                  presetId: "hermes"
                },
                {
                  id: "npx",
                  command: "npx",
                  installed: true,
                  resolvedPath: "/usr/local/bin/npx",
                  source: "custom_probe"
                }
              ],
              notes: []
            }),
          healthProbeHook: ({ runtime }) =>
            Effect.succeed({
              ok: true,
              status: "connected",
              detail: `ACP initialize probe succeeded for ${runtime.displayName}.`,
              diagnostics: ["ACP initialize v1 ok"]
            }),
          installDistributionHook: (agent) =>
            Effect.succeed({
              agentId: agent.id,
              version: agent.version,
              distributionKind: "npx",
              command: "npx",
              args: ["-y", `@mock/${agent.id}`, "acp"],
              env: {},
              installedPath: null,
              verifiedSha256: null,
              fromCache: false
            }),
          sessionImporter: ({ runtime }) =>
            Effect.succeed({
              status: "imported",
              runtimeId: runtime.runtimeId,
              syncEndpoint: `/api/runtimes/${encodeURIComponent(runtime.runtimeId)}/sync-sessions`,
              discoveredCount: 1,
              importedCount: 1,
              sessions: [
                {
                  externalSessionId: "ext_sess_1",
                  title: "Imported research thread",
                  updatedAtMs: 1_795_900_000_000,
                  importedConversationId: "conv_imported_1"
                }
              ],
              message: "Imported 1 session."
            })
        })

        // A. Full-scope MCP client validates ALL 9 tools + OutputSchemaValidator
        const fullMw = makeMcpAuthMiddleware(auth, {
          fallbackAccount: makeAccountCtx("acct_acp4_full", ALL_MCP_SCOPES)
        })
        const fullReg = McpServer.toolkit(RuntimesMcpToolkit).pipe(
          Layer.provide(handlers),
          Layer.provide(fullMw.layer)
        )
        const fullClient = yield* McpTest.makeClient(fullReg, {
          protocols: [McpProtocol.v2026_07_28],
          name: "openagents-runtimes-test",
          version: "1.0.0"
        })

        const listedTools = yield* fullClient.listTools()
        const toolByName = new Map(listedTools.tools.map((t) => [t.name, t]))
        expect(toolByName.size).toBe(RUNTIMES_MCP_TOOL_NAMES.length)
        for (const name of RUNTIMES_MCP_TOOL_NAMES) {
          const t = toolByName.get(name)
          expect(t).toBeDefined()
          expect(t?.outputSchema).toBeDefined()
        }
        expect(toolByName.get("runtimes_search_registry")?.annotations?.readOnlyHint).toBe(true)
        expect(toolByName.get("runtimes_list")?.annotations?.readOnlyHint).toBe(true)
        expect(toolByName.get("runtimes_probe_host")?.annotations?.readOnlyHint).toBe(true)
        expect(toolByName.get("runtimes_health_check")?.annotations?.readOnlyHint).toBe(true)
        expect(toolByName.get("runtimes_disconnect")?.annotations?.destructiveHint).toBe(true)

        const callAndValidate = (name: string, args: Record<string, unknown>) =>
          Effect.gen(function*() {
            const res = yield* fullClient.callTool({ name, arguments: args })
            expect(res.isError).not.toBe(true)
            const schema = toolByName.get(name)?.outputSchema
            const errors = validateOutputAgainstSchema(res.structuredContent, schema)
            expect(errors).toEqual([])
            return res.structuredContent as Record<string, unknown>
          })

        const searchOut = yield* callAndValidate("runtimes_search_registry", { query: "grok" })
        expect((searchOut["agents"] as Array<{ id: string }>).some((a) => a.id === "grok-build")).toBe(
          true
        )

        const probeOut = yield* callAndValidate("runtimes_probe_host", { host_scope: "desktop" })
        expect(probeOut["installedCount"]).toBe(2)

        const installOut = yield* callAndValidate("runtimes_install", {
          registry_agent_id: "grok-build",
          confirmed: true
        })
        expect(installOut["status"]).toBe("installed")
        const grokRuntimeId = (installOut["runtime"] as { runtimeId: string }).runtimeId

        const regOut = yield* callAndValidate("runtimes_register", {
          display_name: "Hermes Research",
          kind: "acp_local",
          registry_agent_id: "hermes",
          profile: "research",
          host_scope: "desktop",
          confirmed: true
        })
        expect(regOut["status"]).toBe("registered")
        const hermesRuntimeId = (regOut["runtime"] as { runtimeId: string }).runtimeId

        const authOut = yield* callAndValidate("runtimes_authenticate", {
          runtime_id: grokRuntimeId,
          mode: "secret_request",
          session_id: "ses_mcp_1"
        })
        expect(authOut["kind"]).toBe("secret_request")

        const healthOut = yield* callAndValidate("runtimes_health_check", {
          runtime_id: grokRuntimeId
        })
        expect((healthOut["result"] as { ok: boolean; status: string }).ok).toBe(true)

        const importOut = yield* callAndValidate("runtimes_import_sessions", {
          runtime_id: grokRuntimeId
        })
        expect(importOut["status"]).toBe("imported")
        expect(importOut["importedCount"]).toBe(1)

        const listOut = yield* callAndValidate("runtimes_list", {})
        expect(listOut["count"]).toBe(2)

        const discOut = yield* callAndValidate("runtimes_disconnect", {
          runtime_id: hermesRuntimeId
        })
        expect(discOut["removed"]).toBe(true)

        // B. Read-only OAuth scope (`mcp:read`) allows the 4 read tools and blocks all 5 write tools!
        const readOnlyMw = makeMcpAuthMiddleware(auth, {
          fallbackAccount: makeAccountCtx("acct_acp4_full", ["mcp:read"])
        })
        const readOnlyReg = McpServer.toolkit(RuntimesMcpToolkit).pipe(
          Layer.provide(handlers),
          Layer.provide(readOnlyMw.layer)
        )
        const readClient = yield* McpTest.makeClient(readOnlyReg, {
          protocols: [McpProtocol.v2026_07_28],
          name: "openagents-runtimes-readonly",
          version: "1.0.0"
        })

        for (const readTool of [
          { name: "runtimes_search_registry", args: { query: "devin" } },
          { name: "runtimes_list", args: {} },
          { name: "runtimes_probe_host", args: { host_scope: "cloud" } },
          { name: "runtimes_health_check", args: { runtime_id: grokRuntimeId } }
        ]) {
          const okRes = yield* readClient.callTool({
            name: readTool.name,
            arguments: readTool.args
          })
          expect(okRes.isError).not.toBe(true)
        }

        for (const writeName of RUNTIMES_MCP_WRITE_TOOLS) {
          const denied = yield* Effect.result(
            readClient.callTool({
              name: writeName,
              arguments:
                writeName === "runtimes_register"
                  ? { display_name: "Blocked", kind: "acp_local", command: "hermes" }
                  : writeName === "runtimes_install"
                    ? { registry_agent_id: "devin" }
                    : writeName === "runtimes_attach_model_endpoint"
                      ? { preset: "openrouter", model_id: "deepseek/deepseek-r2" }
                      : { runtime_id: grokRuntimeId }
            })
          )
          assert(Result.isFailure(denied))
          expect(String(denied.failure)).toContain("mcp:write")
        }

        // C. ProgressiveGateway discovers all 9 tools under `openagents.runtimes.*` and enforces scopes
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
          const fullAcct = makeAccountCtx("acct_acp4_full", ALL_MCP_SCOPES)
          const readAcct = makeAccountCtx("acct_acp4_full", ["mcp:read"])

          const search = yield* gw.search(fullAcct, { query: "runtimes", limit: 20 })
          const paths = search.items.map((i) => i.path)
          expect(paths).toEqual(
            expect.arrayContaining([
              "openagents.runtimes.search_registry",
              "openagents.runtimes.list",
              "openagents.runtimes.probe_host",
              "openagents.runtimes.register",
              "openagents.runtimes.install",
              "openagents.runtimes.authenticate",
              "openagents.runtimes.health_check",
              "openagents.runtimes.disconnect",
              "openagents.runtimes.import_sessions"
            ])
          )
          expect(search.namespaces.some((n) => n.namespace === "openagents.runtimes")).toBe(true)

          // Read call works for read-only token
          const readCall = yield* gw.call(readAcct, {
            calls: { path: "openagents.runtimes.list", input: {} }
          })
          expect(readCall.results[0]?.ok).toBe(true)

          // Write call denied with `insufficient_scope` for read-only token
          const deniedCall = yield* gw.call(readAcct, {
            calls: {
              path: "openagents.runtimes.disconnect",
              input: { runtime_id: grokRuntimeId }
            }
          })
          expect(deniedCall.results[0]?.ok).toBe(false)
          expect(deniedCall.results[0]?.error?.code).toBe("insufficient_scope")
        }).pipe(Effect.provide(gwLayer))
      })
  )
})

// ---- 2. Confirmation Gate, ManagedPolicy & Secret-Safe Auth Invariants ----

describe("ACP-4 Safety Gates: confirmation required, ManagedPolicy & zero-secret auth (#45)", () => {
  it.effect(
    "blocks register/install until confirmed=true, enforces ManagedPolicy, and rejects raw secrets in runtimes_authenticate",
    () =>
      Effect.gen(function*() {
        const auth = makeTestAuth()
        const acpRegistry = AcpRegistryService.make({ offlineOnly: true })
        const policy = yield* loadManagedPolicyFromEnv({
          OA_POLICY_ORGANIZATION: "StrictOrg",
          OA_POLICY_ALLOWED_RUNTIMES: "native:*,devin",
          OA_POLICY_ALLOW_CUSTOM_LOCAL_ACP: "false"
        })
        const runtimeStore = AgentRuntimeStore.makeMemory({
          registry: acpRegistry,
          policy
        })
        const secretRegistry = makeSecretProviderRegistry()

        let installExecutions = 0
        const handlers = makeRuntimesToolkitHandlers({
          runtimeStore,
          acpRegistry,
          policy,
          secretRegistry,
          installDistributionHook: (agent) =>
            Effect.sync(() => {
              installExecutions += 1
              return {
                agentId: agent.id,
                version: agent.version,
                distributionKind: "binary" as const,
                command: `/cache/${agent.id}/bin/${agent.id}`,
                args: ["acp"],
                env: {},
                installedPath: `/cache/${agent.id}`,
                verifiedSha256: "a".repeat(64),
                fromCache: false
              }
            })
        })
        const mw = makeMcpAuthMiddleware(auth, {
          fallbackAccount: makeAccountCtx("acct_safety", ALL_MCP_SCOPES)
        })
        const client = yield* McpTest.makeClient(
          McpServer.toolkit(RuntimesMcpToolkit).pipe(
            Layer.provide(handlers),
            Layer.provide(mw.layer)
          ),
          { protocols: [McpProtocol.v2026_07_28], name: "safety-test", version: "1.0.0" }
        )

        // 1. Policy blocks disallowed registry agent (`grok-build`) & custom local ACP (`hermes`) immediately
        const blockedGrok = yield* client.callTool({
          name: "runtimes_install",
          arguments: { registry_agent_id: "grok-build", confirmed: true }
        })
        expect(blockedGrok.isError).toBe(true)
        expect(JSON.stringify(blockedGrok)).toContain("policy_blocked")

        const blockedLocal = yield* client.callTool({
          name: "runtimes_register",
          arguments: {
            display_name: "Hermes Local",
            kind: "acp_local",
            command: "hermes",
            args: ["acp"],
            confirmed: true
          }
        })
        expect(blockedLocal.isError).toBe(true)
        expect(JSON.stringify(blockedLocal)).toContain("policy_blocked")

        // 2. Allowed runtime (`devin`) MUST return `approval_required` when confirmed is omitted or false
        const unconfirmedInstall = yield* client.callTool({
          name: "runtimes_install",
          arguments: { registry_agent_id: "devin" }
        })
        expect(unconfirmedInstall.isError).not.toBe(true)
        const unconfirmedBody = unconfirmedInstall.structuredContent as {
          status: string
          approvalPrompt?: string
          installPlan: { registryAgentId?: string }
        }
        expect(unconfirmedBody.status).toBe("approval_required")
        expect(unconfirmedBody.approvalPrompt).toContain("Devin")
        expect(unconfirmedBody.installPlan.registryAgentId).toBe("devin")
        expect(installExecutions).toBe(0)

        const listBeforeConfirm = yield* client.callTool({ name: "runtimes_list", arguments: {} })
        expect((listBeforeConfirm.structuredContent as { count: number }).count).toBe(0)

        // 3. Explicit confirmed=true executes install and persists Devin
        const confirmedInstall = yield* client.callTool({
          name: "runtimes_install",
          arguments: { registry_agent_id: "devin", confirmed: true }
        })
        expect(confirmedInstall.isError).not.toBe(true)
        const confirmedBody = confirmedInstall.structuredContent as {
          status: string
          runtime: { runtimeId: string }
        }
        expect(confirmedBody.status).toBe("installed")
        expect(installExecutions).toBe(1)
        const devinRuntimeId = confirmedBody.runtime.runtimeId

        // 4. Secret-safe `runtimes_authenticate`:
        // 4a. Rejects raw secret string WITHOUT echoing it
        const leakedSecret = "sk-ant-api03-NEVERLEAKTHISSECRET99999"
        const rawReject = yield* client.callTool({
          name: "runtimes_authenticate",
          arguments: {
            runtime_id: devinRuntimeId,
            secret_reference: leakedSecret
          }
        })
        expect(rawReject.isError).toBe(true)
        expect(JSON.stringify(rawReject)).not.toContain(leakedSecret)

        // 4b. SecretRequestCard channel (RAM-only)
        const secReqRes = yield* client.callTool({
          name: "runtimes_authenticate",
          arguments: {
            runtime_id: devinRuntimeId,
            mode: "secret_request",
            session_id: "ses_safe_1"
          }
        })
        expect(secReqRes.isError).not.toBe(true)
        const secCard = secReqRes.structuredContent as {
          kind: string
          requestId?: string
          delivery?: string
          envKeys?: ReadonlyArray<string>
          supportsOnePasswordRef?: boolean
        }
        expect(secCard.kind).toBe("secret_request")
        expect(secCard.requestId).toBeTruthy()
        expect(secCard.delivery).toBe("memory")
        expect(secCard.envKeys).toContain("DEVIN_API_KEY")
        expect(secCard.supportsOnePasswordRef).toBe(true)

        // 4c. OAuth URL mode (rejects non-HTTPS, accepts HTTPS)
        const badOAuth = yield* client.callTool({
          name: "runtimes_authenticate",
          arguments: {
            runtime_id: devinRuntimeId,
            mode: "oauth_url",
            auth_url: "javascript:alert(1)"
          }
        })
        expect(badOAuth.isError).toBe(true)

        const goodOAuth = yield* client.callTool({
          name: "runtimes_authenticate",
          arguments: {
            runtime_id: devinRuntimeId,
            mode: "oauth_url",
            auth_url: "https://app.devin.ai/oauth/authorize"
          }
        })
        expect(goodOAuth.isError).not.toBe(true)
        expect((goodOAuth.structuredContent as { kind: string; url: string }).kind).toBe("oauth_url")

        // 4d. Terminal Auth mode
        const termAuth = yield* client.callTool({
          name: "runtimes_authenticate",
          arguments: {
            runtime_id: devinRuntimeId,
            mode: "terminal_auth"
          }
        })
        expect(termAuth.isError).not.toBe(true)
        expect((termAuth.structuredContent as { kind: string; command: string }).kind).toBe(
          "terminal_auth"
        )
        expect((termAuth.structuredContent as { command: string }).command).toBe("devin")

        // 4e. 1Password `op://` reference binding
        const opRef = yield* client.callTool({
          name: "runtimes_authenticate",
          arguments: {
            runtime_id: devinRuntimeId,
            secret_reference: "op://Engineering/Devin/api_key"
          }
        })
        expect(opRef.isError).not.toBe(true)
        expect((opRef.structuredContent as { kind: string; providerId: string }).kind).toBe(
          "secret_ref_bound"
        )
      })
  )
})

// ---- 3. End-to-End Conversational Setup + Coordinator Intent Routing + HTTP Health Check ----

describe("ACP-4 End-to-End Conversational Runtime Setup, Coordinator Routing & Health Check Route (#45)", () => {
  it("detects natural-language runtime setup intents cleanly without false positives on coding tasks", () => {
    const multi = detectRuntimeSetupIntent("Connect Grok Build, Muse, and Devin for me")
    expect(multi).not.toBeNull()
    expect(multi?.action).toBe("connect")
    expect(multi?.mentionedRuntimes).toEqual(["grok-build", "muse-code", "devin"])
    expect(multi?.suggestedTools).toContain("openagents.runtimes.search_registry")
    expect(multi?.suggestedTools).toContain("openagents.runtimes.register")

    const hermesMac = detectRuntimeSetupIntent("Set up my Hermes research profile on my MacBook")
    expect(hermesMac).not.toBeNull()
    expect(hermesMac?.action).toBe("connect")
    expect(hermesMac?.mentionedRuntimes).toEqual(["hermes"])
    expect(hermesMac?.hostHint).toBe("desktop")
    expect(hermesMac?.profileHint).toBe("research")

    const openclawGw = detectRuntimeSetupIntent("Hook up my OpenClaw gateway")
    expect(openclawGw).not.toBeNull()
    expect(openclawGw?.action).toBe("connect")
    expect(openclawGw?.mentionedRuntimes).toEqual(["openclaw-gateway"])
    expect(openclawGw?.hostHint).toBe("remote")

    const opencodeReg = detectRuntimeSetupIntent("Install opencode from ACP registry")
    expect(opencodeReg).not.toBeNull()
    expect(opencodeReg?.action).toBe("connect")
    expect(opencodeReg?.mentionedRuntimes).toEqual(["opencode"])
    expect(opencodeReg?.suggestedTools).toContain("openagents.runtimes.install")

    const devinDiag = detectRuntimeSetupIntent("Check why Devin isn't responding and re-auth it")
    expect(devinDiag).not.toBeNull()
    expect(devinDiag?.action).toBe("diagnose")
    expect(devinDiag?.mentionedRuntimes).toEqual(["devin"])
    expect(devinDiag?.suggestedTools).toEqual([
      "openagents.runtimes.list",
      "openagents.runtimes.health_check",
      "openagents.runtimes.authenticate"
    ])

    const disconnect = detectRuntimeSetupIntent("Disconnect Hermes")
    expect(disconnect?.action).toBe("disconnect")
    expect(disconnect?.mentionedRuntimes).toEqual(["hermes"])

    // Normal coding / project tasks MUST NOT match runtime setup!
    expect(detectRuntimeSetupIntent("Fix WorkOS auth redirect")).toBeNull()
    expect(detectRuntimeSetupIntent("Connect GitHub to this repo")).toBeNull()
    expect(
      detectRuntimeSetupIntent(
        "have Codex refactor the backend in the cloud, Gemini audit the UI locally on my Mac, and Claude write the spec"
      )
    ).toBeNull()

    // Fallback coordinator routes runtime setup to direct_reply (never spawns a coding branch!)
    const fb = makeFallbackCoordinatorDecision(
      {
        message: "Connect Grok Build and Hermes",
        activeThreads: [],
        openPrs: []
      },
      1,
      "offline_test"
    )
    expect(fb.action).toBe("direct_reply")
  })

  it.effect(
    "drives end-to-end conversational setup ('Connect Grok Build and Hermes') through Coordinator + MCP tools + POST /api/runtimes/:id/health-check",
    () =>
      Effect.gen(function*() {
        const prompt = "Connect Grok Build and Hermes"
        const intent = detectRuntimeSetupIntent(prompt)
        expect(intent?.action).toBe("connect")
        expect(intent?.mentionedRuntimes).toEqual(["grok-build", "hermes"])

        // 1. ProjectCoordinator dispatches directly to Agent Q without pre-routing hijack (zero coding threads spawned)
        const dispatched: Array<{ prompt: string }> = []
        const mockWorker = Layer.succeed(
          WorkerBackend,
          WorkerBackend.of({
            mode: "remote_sandbox",
            health: () =>
              Effect.succeed({
                mode: "remote_sandbox" as const,
                controlPlaneOk: true,
                worker: {
                  binary: "mock-sandbox",
                  source: "remote_sandbox",
                  ready: true,
                  label: "Mock sandbox"
                }
              }),
            direct: {
              sendTask: (_sessionId, req) =>
                Effect.sync(() => {
                  dispatched.push({ prompt: req.task })
                }),
              sendAnswer: () => Effect.void,
              sendSteer: () => Effect.void,
              sendStop: () => Effect.void
            },
            attach: (attachOpts) =>
              Effect.succeed({
                mode: "remote_sandbox" as const,
                pid: null,
                sandboxId: `sbx_${attachOpts.sessionId}`,
                persistEvents: false,
                bridgePersists: false,
                sendTask: (req) =>
                  Effect.sync(() => {
                    dispatched.push({ prompt: req.task })
                  }),
                sendAnswer: () => Effect.void,
                sendSteer: () => Effect.void,
                sendStop: () => Effect.void
              })
          })
        )
        const baseStores = Layer.mergeAll(
          SessionEventStore.layerMemory,
          EnvironmentStore.layerMemory,
          mockWorker,
          DesktopHostHub.layerMemory,
          ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory))
        )
        const coordLayer = ProjectCoordinator.layer.pipe(
          Layer.provideMerge(SessionHub.layer.pipe(Layer.provideMerge(baseStores)))
        )

        yield* Effect.gen(function*() {
          const teamStore = yield* TeamProjectStore
          const coordinator = yield* ProjectCoordinator
          const project = yield* teamStore.upsertProject("acct_e2e", {
            name: "ACP Conversational Setup"
          })
          const coordResp = yield* coordinator.handleMessage("acct_e2e", project.id, {
            text: prompt
          })
          expect(coordResp.action).toBe("replied_coordinator")
          expect(coordResp.spawnedThreadIds).toEqual([])
          expect(dispatched).toHaveLength(1)
          expect(dispatched[0]!.prompt).toBe(prompt)
          expect(dispatched[0]!.prompt).not.toContain("[OpenAgents Project Coordinator")
        }).pipe(Effect.provide(coordLayer))

        // 2. Full MCP conversational setup sequence for Grok Build + Hermes
        const auth = makeTestAuth()
        const acpRegistry = AcpRegistryService.make({ offlineOnly: true })
        const runtimeStore = AgentRuntimeStore.makeMemory({ registry: acpRegistry })
        const secretRegistry = makeSecretProviderRegistry()

        const handlers = makeRuntimesToolkitHandlers({
          runtimeStore,
          acpRegistry,
          secretRegistry,
          probeHostHook: ({ hostScope }) =>
            Effect.succeed({
              hostScope,
              hostId: hostScope === "desktop" ? "host_mbp_e2e" : null,
              hostLabel: hostScope === "desktop" ? "MacBook Pro" : "Cloud Sandbox",
              platform: "darwin-aarch64",
              online: true,
              installedCount: 2,
              clis: [
                {
                  id: "hermes",
                  command: "hermes",
                  installed: true,
                  resolvedPath: "/opt/homebrew/bin/hermes",
                  source: "custom_probe",
                  presetId: "hermes"
                },
                {
                  id: "npx",
                  command: "npx",
                  installed: true,
                  resolvedPath: "/opt/homebrew/bin/npx",
                  source: "custom_probe"
                }
              ],
              notes: []
            }),
          healthProbeHook: ({ runtime }) =>
            Effect.succeed({
              ok: true,
              status: "connected",
              detail: `${runtime.displayName} responded to ACP initialize.`,
              diagnostics: ["ACP initialize OK"]
            })
        })
        const mw = makeMcpAuthMiddleware(auth, {
          fallbackAccount: makeAccountCtx("acct_e2e", ALL_MCP_SCOPES)
        })
        const client = yield* McpTest.makeClient(
          McpServer.toolkit(RuntimesMcpToolkit).pipe(
            Layer.provide(handlers),
            Layer.provide(mw.layer)
          ),
          { protocols: [McpProtocol.v2026_07_28], name: "e2e-setup", version: "1.0.0" }
        )

        // Step 1: Search registry & presets
        const sGrok = yield* client.callTool({
          name: "runtimes_search_registry",
          arguments: { query: "grok" }
        })
        expect(
          (sGrok.structuredContent as { agents: Array<{ id: string }> }).agents.some(
            (a) => a.id === "grok-build"
          )
        ).toBe(true)

        const sHermes = yield* client.callTool({
          name: "runtimes_search_registry",
          arguments: { query: "hermes" }
        })
        expect(
          (sHermes.structuredContent as { presets: Array<{ id: string }> }).presets.some(
            (p) => p.id === "hermes"
          )
        ).toBe(true)

        // Step 2: Probe host
        const probe = yield* client.callTool({
          name: "runtimes_probe_host",
          arguments: { host_scope: "desktop" }
        })
        expect((probe.structuredContent as { installedCount: number }).installedCount).toBe(2)

        // Step 3: Register Grok Build (first unconfirmed -> approval_required, then confirmed=true)
        const grokGate = yield* client.callTool({
          name: "runtimes_register",
          arguments: {
            display_name: "Grok Build",
            kind: "acp_registry",
            registry_agent_id: "grok-build",
            host_scope: "cloud"
          }
        })
        expect((grokGate.structuredContent as { status: string }).status).toBe("approval_required")

        const grokReg = yield* client.callTool({
          name: "runtimes_register",
          arguments: {
            display_name: "Grok Build",
            kind: "acp_registry",
            registry_agent_id: "grok-build",
            host_scope: "cloud",
            confirmed: true
          }
        })
        const grokId = (grokReg.structuredContent as { runtime: { runtimeId: string } }).runtime
          .runtimeId

        // Step 4: Register Hermes local profile (first unconfirmed -> approval_required, then confirmed=true)
        const hermesGate = yield* client.callTool({
          name: "runtimes_register",
          arguments: {
            display_name: "Hermes Research",
            kind: "acp_local",
            registry_agent_id: "hermes",
            profile: "research",
            host_scope: "desktop"
          }
        })
        expect((hermesGate.structuredContent as { status: string }).status).toBe("approval_required")

        const hermesReg = yield* client.callTool({
          name: "runtimes_register",
          arguments: {
            display_name: "Hermes Research",
            kind: "acp_local",
            registry_agent_id: "hermes",
            profile: "research",
            host_scope: "desktop",
            confirmed: true
          }
        })
        const hermesId = (hermesReg.structuredContent as { runtime: { runtimeId: string } }).runtime
          .runtimeId

        // Step 5: Authenticate via SecretRequestCard (Grok) and 1Password op:// (Hermes)
        const grokAuth = yield* client.callTool({
          name: "runtimes_authenticate",
          arguments: { runtime_id: grokId, mode: "secret_request", session_id: "ses_e2e_1" }
        })
        expect((grokAuth.structuredContent as { kind: string }).kind).toBe("secret_request")

        const hermesAuth = yield* client.callTool({
          name: "runtimes_authenticate",
          arguments: {
            runtime_id: hermesId,
            secret_reference: "op://Personal/Hermes/api_key"
          }
        })
        expect((hermesAuth.structuredContent as { kind: string }).kind).toBe("secret_ref_bound")

        // Step 6: Health checks -> both connected & healthy
        const grokHealth = yield* client.callTool({
          name: "runtimes_health_check",
          arguments: { runtime_id: grokId }
        })
        expect((grokHealth.structuredContent as { result: { ok: boolean; status: string } }).result).toMatchObject({
          ok: true,
          status: "connected"
        })

        const hermesHealth = yield* client.callTool({
          name: "runtimes_health_check",
          arguments: { runtime_id: hermesId }
        })
        expect((hermesHealth.structuredContent as { result: { ok: boolean; status: string } }).result).toMatchObject({
          ok: true,
          status: "connected"
        })

        // Step 7: Both appear connected & healthy in `runtimes_list`
        const listed = yield* client.callTool({ name: "runtimes_list", arguments: {} })
        const listBody = listed.structuredContent as {
          runtimes: ReadonlyArray<{ runtimeId: string; status: string; displayName: string }>
        }
        expect(listBody.runtimes).toHaveLength(2)
        expect(listBody.runtimes.every((r) => r.status === "connected")).toBe(true)
        expect(listBody.runtimes.map((r) => r.displayName).sort()).toEqual([
          "Grok Build",
          "Hermes Research"
        ])

        // Step 8: HTTP route `POST /api/runtimes/:id/health-check` enforces auth & returns live health result
        const httpLayer = Layer.mergeAll(RuntimeRoutes, HttpServer.layerServices).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(Auth, auth),
              Layer.succeed(AgentRuntimeStore, runtimeStore),
              Layer.succeed(AcpRegistryService, acpRegistry),
              DesktopHostHub.layerMemory
            )
          ),
          Layer.provide(HttpServer.layerServices)
        )
        const web = HttpRouter.toWebHandler(httpLayer)
        try {
          const unauthRes = yield* Effect.promise(() =>
            web.handler(
              new Request(`http://localhost/api/runtimes/${encodeURIComponent(grokId)}/health-check`, {
                method: "POST"
              })
            )
          )
          expect(unauthRes.status).toBe(401)

          const token = signNativeAccessToken(
            { accountId: "acct_e2e", kind: "person", label: "E2E User" },
            auth.sessionSecret
          )
          const authRes = yield* Effect.promise(() =>
            web.handler(
              new Request(`http://localhost/api/runtimes/${encodeURIComponent(grokId)}/health-check`, {
                method: "POST",
                headers: { authorization: `Bearer ${token}` }
              })
            )
          )
          expect(authRes.status).toBe(200)
          const healthJson = (yield* Effect.promise(() => authRes.json())) as {
            result: { runtimeId: string; status: string }
          }
          expect(healthJson.result.runtimeId).toBe(grokId)
        } finally {
          yield* Effect.promise(() => web.dispose())
        }
      })
  )
})

// ---- 4. Whisper-Quiet Monochrome `/settings/accounts` @effect/ui HtmlPlay Test ----

describe("ACP-4 Settings → Connected Accounts: whisper-quiet runtime rows & conversational CTA (#45)", () => {
  beforeEach(() => setWebExtendedWorkspaceUiForTests(true))
  afterEach(() => setWebExtendedWorkspaceUiForTests(null))
  it.effect(
    "renders single-line monochrome runtime rows (Test & Disconnect), adds ZERO new settings tabs/forms, and launches chat with prefilled prompt",
    () =>
      Effect.gen(function*() {
        let runtimes = [...sampleCustomRuntimes()]
        let testedRuntimeIds: Array<string> = []
        let disconnectedRuntimeIds: Array<string> = []

        const testLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/settings/accounts" }),
          TestHost.layer(),
          SessionCommandsNoop,
          SessionStream.layerSsr,
          WorkspaceQueriesSsr,
          AuthStatusQuery.toLayer(() =>
            Effect.succeed({
              checked: true,
              authenticated: true,
              signedIn: true,
              isAdmin: false,
              authRequired: false,
              workosEnabled: true,
              label: "Alice Dev",
              email: "alice@openagents.com",
              githubConnected: true,
              githubNeedsReauth: false,
              githubLogin: "alice-dev",
              githubScopes: ["repo"]
            })
          ),
          AccountBalancesQuery.toLayer(() =>
            Stream.succeed({
              balance: {
                accountId: "acct_ui_acp4",
                paidMsat: 0,
                promoMicros: 10_000_000,
                promoNearestExpiryMs: null,
                updatedAtMs: 1_795_900_000_000
              }
            })
          ),
          ProviderAccountsQuery.toLayer(() =>
            Stream.succeed({
              accounts: [makeManagedProviderAccount("acct_ui_acp4", 1_795_900_000_000)],
              checkedAtMs: 1_795_900_000_000
            })
          ),
          RuntimesQuery.toLayer(() =>
            Effect.succeed({
              runtimes: [...runtimes],
              policy: {
                managed: false,
                allowedRuntimes: null,
                allowCustomLocalAcp: true
              },
              checkedAtMs: 1_795_900_000_500
            })
          ),
          TestRuntimeCommand.toLayer(({ runtimeId }) => {
            testedRuntimeIds.push(runtimeId)
            runtimes = runtimes.map((r) =>
              r.runtimeId === runtimeId ? { ...r, status: "connected" } : r
            )
            const target = runtimes.find((r) => r.runtimeId === runtimeId)
            return Effect.succeed(
              TestRuntimeAck.Tested({
                result: {
                  runtimeId,
                  displayName: target?.displayName ?? runtimeId,
                  ok: true,
                  status: "connected",
                  latencyMs: 12,
                  checkedAtMs: 1_795_900_001_000,
                  transportKind: target?.transportConfig.kind ?? "acp_registry",
                  hostScope: target?.hostScope ?? "cloud",
                  detail: "Runtime is reachable and healthy.",
                  diagnostics: ["OK"]
                }
              })
            )
          }),
          DisconnectRuntimeCommand.toLayer(({ runtimeId }) => {
            disconnectedRuntimeIds.push(runtimeId)
            runtimes = runtimes.filter((r) => r.runtimeId !== runtimeId)
            return Effect.succeed(DisconnectRuntimeAck.Disconnected({ runtimeId }))
          })
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          // 1. ZERO new settings tabs added (strictly the 7 existing sections)
          for (const section of [
            "general",
            "keybindings",
            "accounts",
            "notifications",
            "voice",
            "usage",
            "diagnostics"
          ]) {
            yield* play.expect(Locator.testId(`settings-nav-${section}`)).toExist()
          }
          yield* play.expect(Locator.testId("settings-nav-runtimes")).toBeAbsent()

          // 2. Quiet monochrome Connected Runtimes section renders custom ACP/remote rows (omitting projected native)
          yield* play.expect(Locator.testId("connected-runtimes-section")).toExist()
          yield* play.expect(Locator.testId("runtime-row-rt_grok_build")).toExist()
          yield* play.expect(Locator.testId("runtime-row-rt_hermes_research")).toExist()
          yield* play
            .expect(Locator.testId(`runtime-row-${NATIVE_OPENAGENTS_RUNTIME_ID}`))
            .toBeAbsent()

          // 3. Test button runs TestRuntimeCommand and shows quiet notice
          yield* play.click(Locator.testId("runtime-menu-rt_grok_build"))
          yield* TestClock.adjust("10 millis")
          yield* play.click(Locator.testId("runtime-test-btn-rt_grok_build"))
          yield* TestClock.adjust("30 millis")
          expect(testedRuntimeIds).toEqual(["rt_grok_build"])
          yield* play.expect(Locator.testId("connected-runtimes-notice")).toExist()

          // 4. Disconnect button runs DisconnectRuntimeCommand and removes row cleanly
          yield* play.click(Locator.testId("runtime-menu-rt_hermes_research"))
          yield* TestClock.adjust("10 millis")
          yield* play.click(Locator.testId("runtime-disconnect-btn-rt_hermes_research"))
          yield* TestClock.adjust("30 millis")
          expect(disconnectedRuntimeIds).toEqual(["rt_hermes_research"])
          yield* play.expect(Locator.testId("runtime-row-rt_hermes_research")).toBeAbsent()

          // 5. Clicking "Ask agent to connect a runtime →" navigates to chat with prefilled conversational prompt!
          const ctaLocator = Locator.testId("ask-agent-connect-runtime-btn")
          yield* play.expect(ctaLocator).toExist()
          yield* play.click(ctaLocator)
          yield* TestClock.adjust("50 millis")

          // We have left /settings/accounts and landed on /chat with composer input pre-filled!
          yield* play.expect(Locator.testId("settings-page")).toBeAbsent()
          const composerInput = Locator.testId("composer-input")
          yield* play.expect(composerInput).toExist()
          yield* play.expect(composerInput).toHaveValue(DEFAULT_CONNECT_RUNTIME_PROMPT)
        }).pipe(Effect.provide(testLayer))
      })
  )
})
