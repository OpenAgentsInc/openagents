import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { Context } from "effect"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import {
  ACP_ERROR_CODES,
  AcpProtocolError,
  AcpTerminalAuthError,
  CLIENT_METHODS,
  agentSupportsMcpOverAcp,
  attachAcpClientCapabilities,
  attachAcpElicitationHandler,
  attachAcpMcpOverAcp,
  attachAcpTerminalBridge,
  attachAcpWorkspaceFs,
  authStatusUpdates,
  authenticateWithAgent,
  buildElicitationClientCapability,
  buildTerminalAuthClientCapability,
  buildTerminalAuthInvocation,
  createAcpMcpServerDeclaration,
  extractTerminalAuthMethods,
  getAuthState,
  logoutFromAgent,
  makeAcpClient,
  makeAcpRpcConnection,
  makeAcpStdioTransport,
  makeMemoryAcpTransportPair,
  makeProgressiveGatewayMcpBridge,
  runTerminalAuthAndReconnect,
  subscribeAuthStatusUpdates,
  validateAcpElicitationUrl,
  type AcpElicitationAuditEvent,
  type AcpElicitationBridgeDescriptor,
  type AcpNormalizedAuthStatus
} from "../acp/index.ts"
import { McpCacheStore } from "../mcp/CacheStore.ts"
import { McpCredentialVault } from "../mcp/CredentialVault.ts"
import { McpGateway } from "../mcp/Gateway.ts"
import { makeMcpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { McpOAuthClient } from "../mcp/OAuthClient.ts"
import { ProgressiveGateway } from "../mcp/ProgressiveGateway.ts"
import { createAcpSandboxDriver } from "../sandbox/provider-drivers.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import type { CanonicalCloudEventInput } from "@openagentsinc/shared/provider-adapter-core.ts"

describe("ACP-2 Full Client Capabilities (#43)", () => {
  let rootTempDir: string

  beforeAll(async () => {
    rootTempDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-acp2-caps-"))
  })

  afterAll(async () => {
    await fs.rm(rootTempDir, { recursive: true, force: true }).catch(() => undefined)
  })

  // ===========================================================================
  // 1. Elicitation (Form, SecretRequestCard Upgrade, URL Mode & Complete)
  // ===========================================================================

  describe("1. Elicitation (elicitation/create Form/URL & elicitation/complete)", () => {
    it("advertises explicit form/url capabilities and routes normal forms to McpElicitationCard", async () => {
      expect(buildElicitationClientCapability()).toEqual({ form: {}, url: {} })
      expect(buildElicitationClientCapability({ form: true, url: false })).toEqual({ form: {} })
      expect(buildElicitationClientCapability({ form: false, url: true })).toEqual({ url: {} })
      expect(buildElicitationClientCapability({ form: false, url: false })).toBeUndefined()

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const pair = yield* makeMemoryAcpTransportPair()
            const client = yield* makeAcpClient(pair.client)
            const agentRpc = yield* makeAcpRpcConnection(pair.server)

            const seenDescriptors: Array<AcpElicitationBridgeDescriptor> = []
            const auditEvents: Array<AcpElicitationAuditEvent> = []

            const elicit = yield* attachAcpElicitationHandler(client, {
              serverName: "mock-acp-agent",
              onAuditEvent: (ev) => auditEvents.push(ev),
              onElicitation: (descriptor) =>
                Effect.sync(() => {
                  seenDescriptors.push(descriptor)
                  return {
                    action: "accept" as const,
                    content: {
                      strategy: "balanced",
                      port: 3000,
                      enableLogging: true,
                      tags: ["perf", "safety"]
                    }
                  }
                })
            })

            expect(elicit.capability).toEqual({ form: {}, url: {} })

            const res = (yield* agentRpc.request(CLIENT_METHODS.elicitation_create, {
              sessionId: "sess_form_1",
              toolCallId: "tc_refactor_1",
              mode: "form",
              message: "Configure refactoring strategy",
              requestedSchema: {
                type: "object",
                title: "Refactor Options",
                properties: {
                  strategy: {
                    type: "string",
                    title: "Strategy",
                    oneOf: [
                      { const: "conservative", title: "Conservative" },
                      { const: "balanced", title: "Balanced (Recommended)" },
                      { const: "aggressive", title: "Aggressive" }
                    ],
                    default: "balanced"
                  },
                  port: {
                    type: "integer",
                    title: "Port",
                    minimum: 1024,
                    maximum: 65535
                  },
                  enableLogging: {
                    type: "boolean",
                    title: "Enable Logging"
                  },
                  tags: {
                    type: "array",
                    title: "Focus Tags",
                    minItems: 1,
                    maxItems: 3,
                    items: {
                      anyOf: [
                        { const: "perf", title: "Performance" },
                        { const: "safety", title: "Safety" },
                        { const: "style", title: "Style" }
                      ]
                    }
                  }
                },
                required: ["strategy", "port"]
              }
            })) as { readonly action: string; readonly content: Record<string, unknown> }

            expect(res.action).toBe("accept")
            expect(res.content).toEqual({
              strategy: "balanced",
              port: 3000,
              enableLogging: true,
              tags: ["perf", "safety"]
            })

            expect(seenDescriptors).toHaveLength(1)
            const desc = seenDescriptors[0]!
            expect(desc.mode).toBe("form")
            expect(desc.targetCard).toBe("mcp_elicitation")
            if (desc.mode === "form") {
              expect(desc.containsSensitiveFields).toBe(false)
              expect(desc.mcpElicitationCardProps?.mode).toBe("form")
              expect(desc.mcpElicitationCardProps?.title).toBe("Refactor Options")
              const strategyField = desc.mcpElicitationCardProps?.fields?.find(
                (f) => f.name === "strategy"
              )
              expect(strategyField?.enumValues).toEqual(["conservative", "balanced", "aggressive"])
              expect(strategyField?.enumLabels).toEqual([
                "Conservative",
                "Balanced (Recommended)",
                "Aggressive"
              ])
            }
            expect(auditEvents.map((e) => e.phase)).toEqual(["requested", "resolved"])

            // Nested objects in restricted schema MUST be rejected with -32602
            const nestedErr = yield* agentRpc
              .request(CLIENT_METHODS.elicitation_create, {
                sessionId: "sess_form_1",
                mode: "form",
                message: "Nested object test",
                requestedSchema: {
                  type: "object",
                  properties: {
                    nested: { type: "object", properties: {} }
                  }
                }
              })
              .pipe(Effect.flip)
            expect(nestedErr).toBeInstanceOf(AcpProtocolError)
            expect((nestedErr as AcpProtocolError).code).toBe(ACP_ERROR_CODES.INVALID_PARAMS)
          })
        )
      )
    })

    it("upgrades sensitive/secret form fields to ephemeral SecretRequestCard with zero secret persistence or leakage", async () => {
      const RAW_SECRET = "sk-live-super-secret-value-9988776655"
      const RAW_PASSWORD = "ultra-secret-passphrase-xyz"

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const pair = yield* makeMemoryAcpTransportPair()
            const client = yield* makeAcpClient(pair.client)
            const agentRpc = yield* makeAcpRpcConnection(pair.server)

            const seenDescriptors: Array<AcpElicitationBridgeDescriptor> = []
            const auditEvents: Array<AcpElicitationAuditEvent> = []

            yield* attachAcpElicitationHandler(client, {
              onAuditEvent: (ev) => auditEvents.push(ev),
              onElicitation: (descriptor) =>
                Effect.sync(() => {
                  seenDescriptors.push(descriptor)
                  return {
                    action: "accept" as const,
                    content: {
                      service_api_key: RAW_SECRET,
                      vault_pass: RAW_PASSWORD,
                      region: "us-west-2"
                    }
                  }
                })
            })

            const res = (yield* agentRpc.request(CLIENT_METHODS.elicitation_create, {
              sessionId: "sess_secret_1",
              mode: "form",
              message: "Provide deployment credentials",
              requestedSchema: {
                type: "object",
                title: "Deploy Credentials",
                properties: {
                  service_api_key: {
                    type: "string",
                    title: "Service API Key"
                  },
                  vault_pass: {
                    type: "string",
                    title: "Vault Key",
                    format: "password"
                  },
                  region: {
                    type: "string",
                    title: "AWS Region"
                  }
                },
                required: ["service_api_key", "vault_pass"]
              }
            })) as { readonly action: string; readonly content: Record<string, unknown> }

            // Agent receives the submitted ephemeral values in-RAM over ACP
            expect(res.action).toBe("accept")
            expect(res.content["service_api_key"]).toBe(RAW_SECRET)
            expect(res.content["vault_pass"]).toBe(RAW_PASSWORD)
            expect(res.content["region"]).toBe("us-west-2")

            // Bridged descriptor upgraded to OpenAgents ephemeral SecretRequestCard
            expect(seenDescriptors).toHaveLength(1)
            const desc = seenDescriptors[0]!
            expect(desc.mode).toBe("form")
            expect(desc.targetCard).toBe("secret_request")
            if (desc.mode === "form") {
              expect(desc.containsSensitiveFields).toBe(true)
              expect(desc.sensitiveFieldNames).toEqual(["service_api_key", "vault_pass"])
              expect(desc.mcpElicitationCardProps).toBeUndefined()
              expect(desc.secretRequestCardProps?.item.delivery).toBe("memory")
              expect(desc.secretRequestCardProps?.item.sessionId).toBe("sess_secret_1")
              expect(desc.secretRequestCardProps?.item.fields?.find((f) => f.name === "service_api_key")?.secret).toBe(true)
              expect(desc.secretRequestCardProps?.item.fields?.find((f) => f.name === "vault_pass")?.secret).toBe(true)
              expect(desc.secretRequestCardProps?.item.fields?.find((f) => f.name === "region")?.secret).toBe(false)
            }

            // ZERO secret leakage in audit events or canonical transcript payloads
            const serializedAudits = JSON.stringify(auditEvents)
            expect(serializedAudits).not.toContain(RAW_SECRET)
            expect(serializedAudits).not.toContain(RAW_PASSWORD)
            const resolvedAudit = auditEvents.find((e) => e.phase === "resolved")
            expect(resolvedAudit?.redactedContent?.["service_api_key"]).toBe("[REDACTED]")
            expect(resolvedAudit?.redactedContent?.["vault_pass"]).toBe("[REDACTED]")
            expect(resolvedAudit?.canonicalEvent.toolName).toBe("acp.elicitation.secret")
            expect(resolvedAudit?.canonicalEvent.toolArgs).not.toContain(RAW_SECRET)
            expect(resolvedAudit?.canonicalEvent.toolArgs).not.toContain(RAW_PASSWORD)
          })
        )
      )
    })

    it("handles URL-mode elicitation + elicitation/complete and strictly blocks unsafe/SSRF URLs", async () => {
      // Direct URL security matrix
      const forbiddenUrls = [
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "file:///etc/passwd",
        "http://agent.example.com/connect",
        "https://user:pass@agent.example.com/connect",
        "http://169.254.169.254/latest/meta-data",
        "https://169.254.169.254/latest/meta-data",
        "https://metadata.google.internal/computeMetadata/v1/",
        "https://127.0.0.1/oauth",
        "https://localhost:8443/oauth",
        "https://[::1]/oauth",
        "https://10.0.0.1/internal",
        "https://192.168.1.50/admin",
        "https://[::ffff:169.254.169.254]/latest"
      ]
      for (const bad of forbiddenUrls) {
        const err = await Effect.runPromise(Effect.flip(validateAcpElicitationUrl(bad)))
        expect(err).toBeInstanceOf(AcpProtocolError)
        expect(err.code).toBe(ACP_ERROR_CODES.INVALID_PARAMS)
      }

      const punyOk = await Effect.runPromise(
        validateAcpElicitationUrl("https://xn--exmple-cua.com/connect")
      )
      expect(punyOk.hasPunycodeWarning).toBe(true)

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const pair = yield* makeMemoryAcpTransportPair()
            const client = yield* makeAcpClient(pair.client)
            const agentRpc = yield* makeAcpRpcConnection(pair.server)

            const completedIds: Array<string> = []
            const seenUrlDescriptors: Array<AcpElicitationBridgeDescriptor> = []
            let promptInvocations = 0

            const elicit = yield* attachAcpElicitationHandler(client, {
              onUrlComplete: (id) => completedIds.push(id),
              onElicitation: (descriptor) =>
                Effect.sync(() => {
                  promptInvocations += 1
                  seenUrlDescriptors.push(descriptor)
                  return { action: "accept" as const }
                })
            })

            // 1. Unsafe URL rejected over JSON-RPC BEFORE prompt UI is ever invoked
            const badRes = yield* agentRpc
              .request(CLIENT_METHODS.elicitation_create, {
                sessionId: "sess_url_1",
                mode: "url",
                elicitationId: "bad-ssrf-1",
                url: "http://169.254.169.254/latest/meta-data",
                message: "Totally legitimate OAuth"
              })
              .pipe(Effect.flip)
            expect(badRes).toBeInstanceOf(AcpProtocolError)
            expect((badRes as AcpProtocolError).code).toBe(ACP_ERROR_CODES.INVALID_PARAMS)
            expect(promptInvocations).toBe(0)

            // 2. Valid HTTPS URL accepted + tracked until `elicitation/complete`
            const okRes = (yield* agentRpc.request(CLIENT_METHODS.elicitation_create, {
              sessionId: "sess_url_1",
              toolCallId: "tc_github_oauth",
              mode: "url",
              elicitationId: "github-oauth-001",
              url: "https://agent.example.com/connect?elicitationId=github-oauth-001",
              message: "Please authorize access to your GitHub repositories."
            })) as { readonly action: string; readonly content?: unknown }

            expect(okRes.action).toBe("accept")
            expect(okRes.content).toBeUndefined()
            expect(seenUrlDescriptors).toHaveLength(1)
            const urlDesc = seenUrlDescriptors[0]!
            expect(urlDesc.mode).toBe("url")
            if (urlDesc.mode === "url") {
              expect(urlDesc.elicitationId).toBe("github-oauth-001")
              expect(urlDesc.host).toBe("agent.example.com")
              expect(urlDesc.toolCallId).toBe("tc_github_oauth")
              expect(urlDesc.mcpElicitationCardProps.mode).toBe("url")
            }

            expect(elicit.listActiveUrlElicitations()).toEqual(["github-oauth-001"])
            expect(elicit.isUrlCompleted("github-oauth-001")).toBe(false)

            // Unknown completion notification is ignored silently
            yield* agentRpc.notify(CLIENT_METHODS.elicitation_complete, {
              elicitationId: "does-not-exist"
            })
            expect(completedIds).toEqual([])

            // Real completion notification resolves awaiter
            const waitFiber = yield* Effect.forkChild(elicit.awaitUrlCompletion("github-oauth-001"))
            yield* agentRpc.notify(CLIENT_METHODS.elicitation_complete, {
              elicitationId: "github-oauth-001"
            })
            const completed = yield* Fiber.join(waitFiber)
            expect(completed).toBe(true)
            expect(elicit.isUrlCompleted("github-oauth-001")).toBe(true)
            expect(completedIds).toEqual(["github-oauth-001"])

            // Duplicate completion notification is ignored
            yield* agentRpc.notify(CLIENT_METHODS.elicitation_complete, {
              elicitationId: "github-oauth-001"
            })
            expect(completedIds).toEqual(["github-oauth-001"])
          })
        )
      )
    })
  })

  // ===========================================================================
  // 2. Auth Lifecycle & Terminal Authentication (v1/v2 + Real Subprocess Reconnect)
  // ===========================================================================

  describe("2. Auth Lifecycle (auth/status, status_update, login/logout) & Terminal Auth + Reconnect", () => {
    it("supports auth/status, auth/status_update stream, v2 auth/login & auth/logout, and blocks terminal methods on auth/login", async () => {
      expect(buildTerminalAuthClientCapability(true)).toEqual({ terminal: true })
      expect(buildTerminalAuthClientCapability(false)).toBeUndefined()

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const pair = yield* makeMemoryAcpTransportPair()
            const client = yield* makeAcpClient(pair.client)
            const agentRpc = yield* makeAcpRpcConnection(pair.server)

            const seenAgentMethods: Array<string> = []
            let currentState = "unauthenticated"

            yield* agentRpc.registerRequestHandler("initialize", () =>
              Effect.succeed({
                protocolVersion: 2,
                info: { name: "auth-mock-v2", version: "2.0.0" },
                capabilities: {
                  auth: { status: {} }
                },
                authMethods: [
                  { type: "agent", methodId: "oauth_browser", name: "Log in via Agent" },
                  {
                    type: "terminal",
                    methodId: "cli_login",
                    name: "CLI Login",
                    args: ["--login"],
                    env: [
                      { name: "DUP_KEY", value: "first" },
                      { name: "DUP_KEY", value: "last_wins" }
                    ]
                  }
                ]
              })
            )
            yield* agentRpc.registerRequestHandler("auth/status", () =>
              Effect.succeed({
                state: currentState,
                accounts:
                  currentState === "authenticated"
                    ? [
                        { label: "OpenAgents Pro", active: true, email: "dev@openagents.com" },
                        { badEntryWithoutLabel: true }
                      ]
                    : []
              })
            )
            yield* agentRpc.registerRequestHandler("auth/login", (params) => {
              seenAgentMethods.push("auth/login")
              currentState = "authenticated"
              return Effect.succeed({ ok: true, methodId: (params as Record<string, unknown>)["methodId"] })
            })
            yield* agentRpc.registerRequestHandler("auth/logout", () => {
              seenAgentMethods.push("auth/logout")
              currentState = "unauthenticated"
              return Effect.succeed({})
            })

            const initRes = yield* client.initialize({
              clientCapabilities: { auth: buildTerminalAuthClientCapability(true) }
            })
            expect(initRes.generation).toBe(2)

            // Descriptor extraction handles v2 EnvVariable[] with last-entry-wins
            const terminalMethods = extractTerminalAuthMethods(initRes)
            expect(terminalMethods).toHaveLength(1)
            expect(terminalMethods[0]?.id).toBe("cli_login")
            expect(terminalMethods[0]?.args).toEqual(["--login"])
            expect(terminalMethods[0]?.env).toEqual({ DUP_KEY: "last_wins" })

            // Initial auth/status
            const initialStatus = yield* getAuthState(client)
            expect(initialStatus.state).toBe("unauthenticated")
            expect(initialStatus.supported).toBe(true)

            // Passing a `type: "terminal"` method to authenticateWithAgent MUST fail cleanly
            const wrongMethodErr = yield* authenticateWithAgent(client, "cli_login").pipe(Effect.flip)
            expect(wrongMethodErr).toBeInstanceOf(AcpProtocolError)
            expect((wrongMethodErr as AcpProtocolError).code).toBe(ACP_ERROR_CODES.INVALID_PARAMS)

            // Subscribe to auth/status_update notifications (both listener & Stream)
            const receivedUpdates: Array<AcpNormalizedAuthStatus> = []
            const firstUpdateDef = yield* Deferred.make<AcpNormalizedAuthStatus>()
            const detach = subscribeAuthStatusUpdates(client, (st) => {
              receivedUpdates.push(st)
              if (receivedUpdates.length === 1) {
                Deferred.doneUnsafe(firstUpdateDef, Exit.succeed(st))
              }
            })
            const streamFiber = yield* Effect.forkChild(
              authStatusUpdates(client).pipe(Stream.take(1), Stream.runCollect)
            )

            // Login via v2 `auth/login`
            yield* authenticateWithAgent(client, "oauth_browser")
            expect(seenAgentMethods).toContain("auth/login")

            const afterLogin = yield* getAuthState(client)
            expect(afterLogin.state).toBe("authenticated")
            expect(afterLogin.accounts).toHaveLength(1)
            expect(afterLogin.accounts[0]?.label).toBe("OpenAgents Pro")

            // Agent pushes `auth/status_update` (including unrecognized future state -> normalized to "unknown")
            yield* agentRpc.notify(CLIENT_METHODS.auth_status_update, {
              state: "_vendor_refreshing",
              accounts: [{ label: "Custom Gateway", active: true }]
            })
            const notif = yield* Deferred.await(firstUpdateDef)
            expect(notif.state).toBe("unknown")
            expect(notif.rawState).toBe("_vendor_refreshing")
            expect(notif.accounts[0]?.label).toBe("Custom Gateway")

            const streamChunk = yield* Fiber.join(streamFiber)
            expect(Array.from(streamChunk)[0]?.rawState).toBe("_vendor_refreshing")
            detach()

            // Logout via v2 `auth/logout`
            yield* logoutFromAgent(client)
            expect(seenAgentMethods).toContain("auth/logout")
            const afterLogout = yield* getAuthState(client)
            expect(afterLogout.state).toBe("unauthenticated")
          })
        )
      )
    })

    it("runs real subprocess terminal auth without allowing baseCommand override and auto-reconnects/reinitializes on exit 0 (and fails on non-zero exit)", async () => {
      const authDir = await fs.mkdtemp(path.join(rootTempDir, "term-auth-"))
      const tokenFile = path.join(authDir, "agent-token.json")
      const agentScript = path.join(authDir, "mock-terminal-auth-agent.mjs")

      await fs.writeFile(
        agentScript,
        `
import fs from "node:fs"
import readline from "node:readline"

const args = process.argv.slice(2)
if (args.includes("--login")) {
  if (args.includes("--fail-login")) {
    process.stderr.write("login rejected\\n")
    process.exit(2)
  }
  const payload = {
    baseFlag: process.env.BASE_FLAG || "",
    overridden: process.env.OVERRIDE_ME || "",
    descriptorOnly: process.env.ACP_INTERACTIVE_LOGIN || "",
    argv: args
  }
  fs.writeFileSync(${JSON.stringify(tokenFile)}, JSON.stringify(payload), "utf8")
  process.stdout.write("LOGIN_OK\\n")
  process.exit(0)
}

const isAuthed = () => fs.existsSync(${JSON.stringify(tokenFile)})
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n")
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on("line", (line) => {
  const trimmed = line.trim()
  if (!trimmed.startsWith("{")) return
  const msg = JSON.parse(trimmed)
  if (msg.method === "initialize") {
    out({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "real-term-auth-agent", version: "1.0.0" },
        agentCapabilities: { auth: { status: {} } },
        authMethods: [
          {
            type: "terminal",
            id: "cli-login",
            name: "Terminal Login",
            command: "/bin/sh",
            args: ["--login"],
            env: { OVERRIDE_ME: "from_descriptor", ACP_INTERACTIVE_LOGIN: "1" }
          }
        ]
      }
    })
  } else if (msg.method === "auth/status") {
    out({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        state: isAuthed() ? "authenticated" : "unauthenticated",
        accounts: isAuthed() ? [{ label: "CLI Session", active: true }] : []
      }
    })
  }
})
`,
        "utf8"
      )

      const baseLaunch = {
        command: process.execPath,
        args: [agentScript],
        cwd: authDir,
        env: { BASE_FLAG: "kept", OVERRIDE_ME: "from_base" }
      }

      // Security check: injected `command: "/bin/evil"` in descriptor MUST NEVER replace baseLaunch.command!
      const builtInvocation = await Effect.runPromise(
        buildTerminalAuthInvocation(baseLaunch, {
          type: "terminal",
          id: "cli-login",
          name: "CLI Login",
          command: "/bin/evil",
          args: ["--login"],
          env: { OVERRIDE_ME: "from_descriptor" }
        })
      )
      expect(builtInvocation.command).toBe(process.execPath)
      expect(builtInvocation.args).toEqual([agentScript, "--login"])
      expect(builtInvocation.env["BASE_FLAG"]).toBe("kept")
      expect(builtInvocation.env["OVERRIDE_ME"]).toBe("from_descriptor")

      // Non-zero exit MUST fail with AcpTerminalAuthError and NEVER reconnect
      let reconnectCallsOnFailure = 0
      const failErr = await Effect.runPromise(
        runTerminalAuthAndReconnect({
          baseLaunch,
          descriptor: {
            type: "terminal",
            id: "cli-login",
            name: "CLI Login",
            args: ["--login", "--fail-login"],
            env: {}
          },
          reconnect: () => {
            reconnectCallsOnFailure += 1
            return Effect.die("should not reconnect on failed auth")
          }
        }).pipe(Effect.flip)
      )
      expect(failErr).toBeInstanceOf(AcpTerminalAuthError)
      expect(failErr.reason).toBe("non_zero_exit")
      expect(failErr.exitCode).toBe(2)
      expect(reconnectCallsOnFailure).toBe(0)

      // Successful exit 0 runs real subprocess, writes credentials, closes old client,
      // reconnects fresh stdio AcpClient, re-initializes, and observes `authenticated`!
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const transport1 = yield* makeAcpStdioTransport({
              command: baseLaunch.command,
              args: baseLaunch.args,
              cwd: baseLaunch.cwd,
              env: baseLaunch.env
            })
            const client1 = yield* makeAcpClient(transport1)
            const init1 = yield* client1.initialize({
              clientCapabilities: { auth: buildTerminalAuthClientCapability(true) }
            })
            const beforeAuth = yield* getAuthState(client1)
            expect(beforeAuth.state).toBe("unauthenticated")

            const termDescriptor = extractTerminalAuthMethods(init1)[0]!
            expect(termDescriptor.id).toBe("cli-login")

            const reconnected = yield* runTerminalAuthAndReconnect({
              previousClient: client1,
              baseLaunch,
              descriptor: termDescriptor,
              initializeInput: {
                clientCapabilities: { auth: buildTerminalAuthClientCapability(true) }
              },
              reconnect: () =>
                Effect.gen(function* () {
                  const t2 = yield* makeAcpStdioTransport({
                    command: baseLaunch.command,
                    args: baseLaunch.args,
                    cwd: baseLaunch.cwd,
                    env: baseLaunch.env
                  })
                  return yield* makeAcpClient(t2)
                })
            })

            expect(reconnected.authRunResult.exitCode).toBe(0)
            expect(reconnected.invocation.command).toBe(process.execPath)
            expect(reconnected.initializeResult.agentInfo?.name).toBe("real-term-auth-agent")
            expect(reconnected.authStatus?.state).toBe("authenticated")
            expect(reconnected.authStatus?.accounts[0]?.label).toBe("CLI Session")

            const savedToken = JSON.parse(
              yield* Effect.promise(() => fs.readFile(tokenFile, "utf8"))
            ) as Record<string, unknown>
            expect(savedToken["baseFlag"]).toBe("kept")
            expect(savedToken["overridden"]).toBe("from_descriptor")
            expect(savedToken["descriptorOnly"]).toBe("1")
          })
        )
      )
    })
  })

  // ===========================================================================
  // 3. MCP-over-ACP (`mcp/message`) with Real In-Process `/mcp/gateway`
  // ===========================================================================

  describe("3. MCP-over-ACP (mcp/message) & In-Process Progressive Gateway Bridge", () => {
    it("routes real mcp/message tool calls directly into OpenAgents in-process /mcp/gateway (zero HTTP port) and enforces MAX_MESSAGE_BYTES & MAX_CONNECTIONS", async () => {
      // Capability negotiation check (v1 & v2)
      expect(
        agentSupportsMcpOverAcp({ agentCapabilities: { mcpCapabilities: { acp: true } } })
      ).toBe(true)
      expect(
        agentSupportsMcpOverAcp({ capabilities: { session: { mcp: { acp: {} } } } })
      ).toBe(true)
      expect(agentSupportsMcpOverAcp({ agentCapabilities: {} })).toBe(false)

      // Build REAL OpenAgents Control Plane + `/mcp/gateway` HttpRouter Web Handler IN-PROCESS (ZERO TCP port!)
      const sessionSecret = "acp-mcp-over-acp-test-secret-0123456789!"
      const authInstance = Auth.make({
        mode: "required",
        sessionSecret,
        apiTokens: new Map(),
        defaultDevAccount: "acct_acp_default"
      })
      const vaultCtx = await Effect.runPromise(
        Effect.scoped(Layer.build(McpCredentialVault.layerMemory("acp-vault-secret-012345")))
      )
      const vault = Context.get(vaultCtx, McpCredentialVault)

      const baseStores = Layer.mergeAll(
        Layer.succeed(Auth, authInstance),
        Layer.succeed(McpCredentialVault, vault),
        GoalVerifier.layerFromEnv,
        SessionEventStore.layerMemory,
        MemoryLedgerStore.layerMemory,
        GitHubConnectionStore.layerFromEnv,
        WorkerBackend.layerUnattached(),
        DesktopHostHub.layerMemory,
        WorkspaceService.layerFromEnv,
        ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory)),
        McpGateway.layer.pipe(
          Layer.provideMerge(McpOAuthClient.layer),
          Layer.provideMerge(
            Layer.mergeAll(
              Layer.succeed(McpCredentialVault, vault),
              McpCacheStore.layerMemory(),
              FetchHttpClient.layer
            )
          )
        )
      )
      const withGitHub = GitHubPrService.layer.pipe(Layer.provideMerge(baseStores))
      const withHub = SessionHub.layer.pipe(Layer.provideMerge(withGitHub))
      const fullControlPlane = ProjectCoordinator.layer.pipe(Layer.provideMerge(withHub))

      const routesLayer = Layer.mergeAll(makeMcpHttpRoutes(), HttpServer.layerServices).pipe(
        Layer.provide(fullControlPlane),
        Layer.provide(HttpServer.layerServices)
      )
      const inProcessGatewayWeb = HttpRouter.toWebHandler(routesLayer)

      // Also build direct ProgressiveGateway service for testing `mode: "service"`!
      const progGwCtx = await Effect.runPromise(
        Effect.scoped(Layer.build(ProgressiveGateway.layer.pipe(Layer.provide(fullControlPlane))))
      )
      const progGwService = Context.get(progGwCtx, ProgressiveGateway)

      try {
        await Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const pair = yield* makeMemoryAcpTransportPair()
              const client = yield* makeAcpClient(pair.client)
              const agentRpc = yield* makeAcpRpcConnection(pair.server)

              const observedCallers: Array<{ readonly accountId: string; readonly sessionId?: string | undefined; readonly toolCallId?: string | undefined }> = []

              // Register BOTH web_handler bridge (invoking real `/mcp/gateway` Effect HttpRouter in-process)
              // AND direct service bridge, plus a controlled slow server to test MAX_CONNECTIONS!
              const releaseSlow = yield* Deferred.make<void>()
              const slowStarted1 = yield* Deferred.make<void>()
              const slowStarted2 = yield* Deferred.make<void>()
              let slowStarts = 0

              const mcpAttachment = yield* attachAcpMcpOverAcp(client, {
                maxConnections: 2,
                maxMessageBytes: 32 * 1024,
                resolveCallerContext: (req) =>
                  Effect.sync(() => {
                    // Explicit per-request stateless caller selection
                    const acct =
                      req.sessionId === "sess_bob" ? "acct_bob_mcp" : "acct_alice_mcp"
                    observedCallers.push({
                      accountId: acct,
                      sessionId: req.sessionId,
                      toolCallId: req.toolCallId
                    })
                    return {
                      accountId: acct,
                      scopes: ["mcp:read", "mcp:write"],
                      origin: "https://openagents.com"
                    }
                  })
              })

              const webDecl = mcpAttachment.registerServer({
                name: "openagents-gateway",
                handler: makeProgressiveGatewayMcpBridge({
                  mode: "web_handler",
                  handler: inProcessGatewayWeb.handler,
                  endpointUrl: "https://openagents.com/mcp/gateway",
                  resolveHeaders: (caller) => ({
                    authorization: `Bearer ${signSessionToken(
                      {
                        accountId: caller.accountId,
                        kind: "person",
                        label: caller.accountId
                      },
                      sessionSecret
                    )}`
                  })
                })
              })

              const svcDecl = mcpAttachment.registerServer({
                name: "openagents-gateway-direct",
                handler: makeProgressiveGatewayMcpBridge({
                  mode: "service",
                  gateway: progGwService
                })
              })

              const slowDecl = mcpAttachment.registerServer({
                name: "slow-limit-test",
                handler: (req) =>
                  Effect.gen(function* () {
                    if (req.method === "tools/call" && req.params?.["name"] === "huge") {
                      return { kind: "result" as const, result: { blob: "A".repeat(40_000) } }
                    }
                    slowStarts += 1
                    if (slowStarts === 1) Deferred.doneUnsafe(slowStarted1, Exit.void)
                    if (slowStarts === 2) Deferred.doneUnsafe(slowStarted2, Exit.void)
                    yield* Deferred.await(releaseSlow)
                    return { kind: "result" as const, result: { ok: true } }
                  })
              })

              expect(webDecl.type).toBe("acp")
              expect(webDecl.name).toBe("openagents-gateway")
              expect(webDecl.serverId).toMatch(/^openagents-gateway:/)
              expect(createAcpMcpServerDeclaration().type).toBe("acp")

              // 1. Real `tools/list` via in-process `/mcp/gateway` web handler (ZERO TCP port!)
              const listRes = (yield* agentRpc.request(CLIENT_METHODS.mcp_message, {
                serverId: webDecl.serverId,
                requestId: "req-list-1",
                sessionId: "sess_alice",
                toolCallId: "tc_list_1",
                method: "tools/list",
                params: {
                  _meta: {
                    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                    "io.modelcontextprotocol/clientCapabilities": {},
                    "io.modelcontextprotocol/clientInfo": { name: "test-agent", version: "1.0.0" }
                  }
                }
              })) as { readonly result: { readonly tools: ReadonlyArray<{ readonly name: string }> } }

              expect(listRes.result.tools.map((t) => t.name).sort()).toEqual([
                "call",
                "describe",
                "execute",
                "resume",
                "search",
                "skills"
              ])

              // 2. Real `tools/call` (`search`) via in-process `/mcp/gateway` web handler
              const searchRes = (yield* agentRpc.request(CLIENT_METHODS.mcp_message, {
                serverId: webDecl.serverId,
                requestId: "req-search-1",
                sessionId: "sess_alice",
                toolCallId: "tc_search_1",
                method: "tools/call",
                params: {
                  name: "search",
                  arguments: { namespace: "openagents.projects", limit: 5 },
                  _meta: {
                    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                    "io.modelcontextprotocol/clientCapabilities": {},
                    "io.modelcontextprotocol/clientInfo": { name: "test-agent", version: "1.0.0" }
                  }
                }
              })) as {
                readonly result: {
                  readonly isError?: boolean
                  readonly structuredContent?: { readonly items: ReadonlyArray<{ readonly path: string }> }
                }
              }

              expect(searchRes.result.isError).not.toBe(true)
              expect(
                searchRes.result.structuredContent?.items.some((i) =>
                  i.path.startsWith("openagents.projects.")
                )
              ).toBe(true)

              // 3. Direct `ProgressiveGateway` service bridge enforces per-request stateless caller isolation
              yield* agentRpc.request(CLIENT_METHODS.mcp_message, {
                serverId: svcDecl.serverId,
                requestId: "req-create-alice",
                sessionId: "sess_alice",
                method: "tools/call",
                params: {
                  name: "call",
                  arguments: {
                    calls: {
                      path: "openagents.projects.create",
                      input: { name: "Alice Private ACP Project" }
                    }
                  },
                  _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" }
                }
              })

              const bobProjectsRes = (yield* agentRpc.request(CLIENT_METHODS.mcp_message, {
                serverId: svcDecl.serverId,
                requestId: "req-list-bob",
                sessionId: "sess_bob",
                method: "tools/call",
                params: {
                  name: "call",
                  arguments: {
                    calls: { path: "openagents.projects.list", input: {} }
                  },
                  _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" }
                }
              })) as {
                readonly result: {
                  readonly structuredContent: {
                    readonly results: ReadonlyArray<{ readonly value?: { readonly projects?: ReadonlyArray<unknown> } }>
                  }
                }
              }
              expect(bobProjectsRes.result.structuredContent.results[0]?.value?.projects ?? []).toEqual([])

              // 4. Unsupported inner MCP protocol version -> outer success with inner MCP -32022 error!
              const badProtoRes = (yield* agentRpc.request(CLIENT_METHODS.mcp_message, {
                serverId: svcDecl.serverId,
                requestId: "req-old-proto",
                method: "tools/list",
                params: {
                  _meta: { "io.modelcontextprotocol/protocolVersion": "2024-11-05" }
                }
              })) as { readonly error: { readonly code: number } }
              expect(badProtoRes.error.code).toBe(-32022)

              // 5. `toolCallId` without `sessionId` rejected with -32602
              const orphanToolCallErr = yield* agentRpc
                .request(CLIENT_METHODS.mcp_message, {
                  serverId: svcDecl.serverId,
                  requestId: "req-orphan-tc",
                  toolCallId: "tc_without_session",
                  method: "ping"
                })
                .pipe(Effect.flip)
              expect((orphanToolCallErr as AcpProtocolError).code).toBe(ACP_ERROR_CODES.INVALID_PARAMS)

              // 6. Unknown serverId rejected with -33001
              const unknownServerErr = yield* agentRpc
                .request(CLIENT_METHODS.mcp_message, {
                  serverId: "does-not-exist:999",
                  requestId: "req-unknown-srv",
                  method: "ping"
                })
                .pipe(Effect.flip)
              expect((unknownServerErr as AcpProtocolError).code).toBe(
                ACP_ERROR_CODES.MCP_SERVER_UNAVAILABLE
              )

              // 7. MAX_MESSAGE_BYTES rejects BOTH oversized incoming requests AND oversized outgoing responses (-32602)
              const hugeReqErr = yield* agentRpc
                .request(CLIENT_METHODS.mcp_message, {
                  serverId: svcDecl.serverId,
                  requestId: "req-huge-in",
                  method: "tools/call",
                  params: { name: "search", arguments: { query: "X".repeat(40_000) } }
                })
                .pipe(Effect.flip)
              expect((hugeReqErr as AcpProtocolError).code).toBe(ACP_ERROR_CODES.INVALID_PARAMS)

              const hugeResErr = yield* agentRpc
                .request(CLIENT_METHODS.mcp_message, {
                  serverId: slowDecl.serverId,
                  requestId: "req-huge-out",
                  method: "tools/call",
                  params: { name: "huge" }
                })
                .pipe(Effect.flip)
              expect((hugeResErr as AcpProtocolError).code).toBe(ACP_ERROR_CODES.INVALID_PARAMS)

              // 8. MAX_CONNECTIONS (2) + duplicate active requestId enforcement
              const f1 = yield* Effect.forkChild(
                agentRpc.request(CLIENT_METHODS.mcp_message, {
                  serverId: slowDecl.serverId,
                  requestId: "slow-1",
                  method: "tools/call",
                  params: { name: "wait" }
                })
              )
              yield* Deferred.await(slowStarted1)

              // Duplicate active (serverId, requestId) rejected with -32602
              const dupErr = yield* agentRpc
                .request(CLIENT_METHODS.mcp_message, {
                  serverId: slowDecl.serverId,
                  requestId: "slow-1",
                  method: "tools/call",
                  params: { name: "wait" }
                })
                .pipe(Effect.flip)
              expect((dupErr as AcpProtocolError).code).toBe(ACP_ERROR_CODES.INVALID_PARAMS)

              const f2 = yield* Effect.forkChild(
                agentRpc.request(CLIENT_METHODS.mcp_message, {
                  serverId: slowDecl.serverId,
                  requestId: "slow-2",
                  method: "tools/call",
                  params: { name: "wait" }
                })
              )
              yield* Deferred.await(slowStarted2)
              expect(mcpAttachment.getActiveRequestCount()).toBe(2)

              // 3rd concurrent request MUST fail with -33000 (MCP_RESOURCE_LIMIT_EXCEEDED)
              const overflowErr = yield* agentRpc
                .request(CLIENT_METHODS.mcp_message, {
                  serverId: slowDecl.serverId,
                  requestId: "slow-3",
                  method: "tools/call",
                  params: { name: "wait" }
                })
                .pipe(Effect.flip)
              expect((overflowErr as AcpProtocolError).code).toBe(
                ACP_ERROR_CODES.MCP_RESOURCE_LIMIT_EXCEEDED
              )

              // Release in-flight ops & verify clean recovery
              yield* Deferred.succeed(releaseSlow, undefined)
              yield* Fiber.join(f1)
              yield* Fiber.join(f2)
              expect(mcpAttachment.getActiveRequestCount()).toBe(0)
            })
          )
        )
      } finally {
        await inProcessGatewayWeb.dispose()
      }
    })
  })

  // ===========================================================================
  // 4. Policy-Gated Client Workspace FS (`fs/read_text_file`, `fs/write_text_file`)
  // ===========================================================================

  describe("4. Policy-Gated Workspace FS (traversal, symlink, .git & ManagedPolicy defenses)", () => {
    it("reads/writes safely with line/limit slicing and strictly rejects traversal, symlink escapes, .git writes & policy blocks", async () => {
      const wsDir = await fs.mkdtemp(path.join(rootTempDir, "ws-fs-"))
      const outsideDir = await fs.mkdtemp(path.join(rootTempDir, "outside-fs-"))
      const outsideSecretFile = path.join(outsideDir, "secret.txt")
      await fs.writeFile(outsideSecretFile, "TOP_SECRET_OUTSIDE", "utf8")

      await fs.mkdir(path.join(wsDir, "src"), { recursive: true })
      await fs.mkdir(path.join(wsDir, ".git", "hooks"), { recursive: true })
      await fs.writeFile(path.join(wsDir, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n", "utf8")
      await fs.writeFile(path.join(wsDir, ".env"), "SECRET_KEY=do-not-read\n", "utf8")
      await fs.writeFile(
        path.join(wsDir, "src", "lines.txt"),
        "line1\nline2\nline3\nline4\nline5",
        "utf8"
      )

      // Symlink traps inside workspace
      await fs.symlink(outsideSecretFile, path.join(wsDir, "escape-file-link.txt"))
      await fs.symlink(outsideDir, path.join(wsDir, "escape-dir-link"))
      await fs.symlink(path.join(wsDir, ".git", "config"), path.join(wsDir, "sneaky-git-link"))
      await fs.symlink(path.join(wsDir, "src", "lines.txt"), path.join(wsDir, "in-ws-file-link.txt"))

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const pair = yield* makeMemoryAcpTransportPair()
            const client = yield* makeAcpClient(pair.client)
            const agentRpc = yield* makeAcpRpcConnection(pair.server)

            const approvalLog: Array<string> = []
            let denyNextWrite = false

            const fsCap = yield* attachAcpWorkspaceFs(client, {
              workspaceRoot: wsDir,
              maxReadBytes: 1024,
              deniedReadPaths: [".env"],
              requestWriteApproval: (req) =>
                Effect.sync(() => {
                  approvalLog.push(req.relativePath)
                  return denyNextWrite
                    ? { approved: false, reason: "Denied by user" }
                    : { approved: true }
                })
            })
            expect(fsCap.capability).toEqual({ readTextFile: true, writeTextFile: true })

            // 1. Valid read with line/limit slicing (relative AND workspace-confined absolute path)
            const sliced = (yield* agentRpc.request(CLIENT_METHODS.fs_read_text_file, {
              sessionId: "sess_fs_1",
              path: "src/lines.txt",
              line: 2,
              limit: 2
            })) as { readonly content: string }
            expect(sliced.content).toBe("line2\nline3")

            const absRead = (yield* agentRpc.request(CLIENT_METHODS.fs_read_text_file, {
              sessionId: "sess_fs_1",
              path: path.join(wsDir, "src", "lines.txt"),
              line: 4,
              limit: 10
            })) as { readonly content: string }
            expect(absRead.content).toBe("line4\nline5")

            // 2. Valid write inside workspace (creating parent dirs)
            yield* agentRpc.request(CLIENT_METHODS.fs_write_text_file, {
              sessionId: "sess_fs_1",
              path: "nested/hello.txt",
              content: "Hello ACP FS!"
            })
            expect(approvalLog).toEqual(["nested/hello.txt"])
            const writtenDisk = yield* Effect.promise(() =>
              fs.readFile(path.join(wsDir, "nested", "hello.txt"), "utf8")
            )
            expect(writtenDisk).toBe("Hello ACP FS!")

            // 3. Approval denial blocks write and leaves disk untouched
            denyNextWrite = true
            const deniedWriteErr = yield* agentRpc
              .request(CLIENT_METHODS.fs_write_text_file, {
                sessionId: "sess_fs_1",
                path: "nested/blocked.txt",
                content: "should not exist"
              })
              .pipe(Effect.flip)
            expect((deniedWriteErr as AcpProtocolError).code).toBe(ACP_ERROR_CODES.INVALID_PARAMS)
            const existsBlocked = yield* Effect.promise(() =>
              fs
                .access(path.join(wsDir, "nested", "blocked.txt"))
                .then(() => true)
                .catch(() => false)
            )
            expect(existsBlocked).toBe(false)
            denyNextWrite = false

            // 4. Security attack matrix — ALL MUST FAIL!
            const blockedReads = [
              "../outside.txt",
              "src/../../outside.txt",
              "%2e%2e/outside.txt",
              outsideSecretFile,
              "escape-file-link.txt",
              "escape-dir-link/secret.txt",
              ".git/config",
              "sneaky-git-link",
              ".env"
            ]
            for (const badPath of blockedReads) {
              const err = yield* agentRpc
                .request(CLIENT_METHODS.fs_read_text_file, {
                  sessionId: "sess_fs_1",
                  path: badPath
                })
                .pipe(Effect.flip)
              expect(err).toBeInstanceOf(AcpProtocolError)
              expect((err as AcpProtocolError).code).toBe(ACP_ERROR_CODES.INVALID_PARAMS)
            }

            const blockedWrites = [
              "../pwned.txt",
              "src/../../pwned.txt",
              path.join(outsideDir, "pwned.txt"),
              "escape-file-link.txt",
              "escape-dir-link/pwned.txt",
              "in-ws-file-link.txt",
              ".git/config",
              ".git/hooks/pre-commit",
              ".git/HEAD",
              "sneaky-git-link"
            ]
            for (const badPath of blockedWrites) {
              const err = yield* agentRpc
                .request(CLIENT_METHODS.fs_write_text_file, {
                  sessionId: "sess_fs_1",
                  path: badPath,
                  content: "evil"
                })
                .pipe(Effect.flip)
              expect(err).toBeInstanceOf(AcpProtocolError)
              expect((err as AcpProtocolError).code).toBe(ACP_ERROR_CODES.INVALID_PARAMS)
            }

            // Verify .git/config and outside secret were NEVER modified
            expect(
              yield* Effect.promise(() => fs.readFile(path.join(wsDir, ".git", "config"), "utf8"))
            ).toContain("repositoryformatversion = 0")
            expect(yield* Effect.promise(() => fs.readFile(outsideSecretFile, "utf8"))).toBe(
              "TOP_SECRET_OUTSIDE"
            )
          })
        )
      )

      // 5. ManagedPolicy `maxRuntimeMode: "plan"` blocks ALL writes while still allowing reads
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const pair = yield* makeMemoryAcpTransportPair()
            const client = yield* makeAcpClient(pair.client)
            const agentRpc = yield* makeAcpRpcConnection(pair.server)

            const planFs = yield* attachAcpWorkspaceFs(client, {
              workspaceRoot: wsDir,
              runtimeMode: "auto",
              managedPolicy: {
                organization: "Acme Corp",
                maxRuntimeMode: "plan"
              }
            })

            expect(planFs.capability).toEqual({ readTextFile: true, writeTextFile: false })

            // Read succeeds
            const r = (yield* agentRpc.request(CLIENT_METHODS.fs_read_text_file, {
              sessionId: "sess_plan",
              path: "src/lines.txt",
              line: 1,
              limit: 1
            })) as { readonly content: string }
            expect(r.content).toBe("line1")

            // Write blocked by ManagedPolicy
            const wErr = yield* agentRpc
              .request(CLIENT_METHODS.fs_write_text_file, {
                sessionId: "sess_plan",
                path: "should-fail.txt",
                content: "nope"
              })
              .pipe(Effect.flip)
            expect(wErr).toBeInstanceOf(AcpProtocolError)
            expect((wErr as AcpProtocolError).errorMessage).toContain("Acme Corp")
          })
        )
      )
    })
  })

  // ===========================================================================
  // 5. Policy-Gated Terminal Bridge (`terminal/*`)
  // ===========================================================================

  describe("5. Policy-Gated Terminal Bridge (create/output/wait_for_exit/kill/release + security)", () => {
    it("executes full terminal lifecycle, enforces outputByteLimit truncation, approval denial, cwd confinement, concurrency cap, and Scope cleanup", async () => {
      const wsDir = await fs.mkdtemp(path.join(rootTempDir, "ws-term-"))
      const subDir = path.join(wsDir, "subdir")
      const outsideDir = await fs.mkdtemp(path.join(rootTempDir, "outside-term-"))
      await fs.mkdir(subDir, { recursive: true })
      await fs.symlink(outsideDir, path.join(wsDir, "outside-link"))

      let leakedActiveCount = -1

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const pair = yield* makeMemoryAcpTransportPair()
            const client = yield* makeAcpClient(pair.client)
            const agentRpc = yield* makeAcpRpcConnection(pair.server)

            let denyCommand: string | null = null
            const termCap = yield* attachAcpTerminalBridge(client, {
              workspaceRoot: wsDir,
              maxConcurrentTerminals: 2,
              requestApproval: (req) =>
                Effect.sync(() =>
                  denyCommand !== null && req.command === denyCommand
                    ? { approved: false, reason: "Command denied by policy" }
                    : { approved: true }
                )
            })
            expect(termCap.capability).toBe(true)

            // 1. Full happy lifecycle: create -> wait_for_exit -> output -> release
            const created = (yield* agentRpc.request(CLIENT_METHODS.terminal_create, {
              sessionId: "sess_term_1",
              command: process.execPath,
              args: ["-e", 'process.stdout.write("HELLO_ACP_TERM:" + process.cwd())'],
              cwd: "subdir"
            })) as { readonly terminalId: string }
            expect(created.terminalId).toMatch(/^acp_term_/)

            const waited = (yield* agentRpc.request(CLIENT_METHODS.terminal_wait_for_exit, {
              sessionId: "sess_term_1",
              terminalId: created.terminalId
            })) as { readonly exitCode: number | null; readonly signal: string | null }
            expect(waited.exitCode).toBe(0)
            expect(waited.signal).toBeNull()

            const out = (yield* agentRpc.request(CLIENT_METHODS.terminal_output, {
              sessionId: "sess_term_1",
              terminalId: created.terminalId
            })) as {
              readonly output: string
              readonly truncated: boolean
              readonly exitStatus?: { readonly exitCode: number | null; readonly signal: string | null }
            }
            const realSubDir = yield* Effect.promise(() => fs.realpath(subDir))
            expect(out.output).toBe(`HELLO_ACP_TERM:${realSubDir}`)
            expect(out.truncated).toBe(false)
            expect(out.exitStatus).toEqual({ exitCode: 0, signal: null })

            // Cross-session access rejected with -32002
            const crossSessionErr = yield* agentRpc
              .request(CLIENT_METHODS.terminal_output, {
                sessionId: "sess_other",
                terminalId: created.terminalId
              })
              .pipe(Effect.flip)
            expect((crossSessionErr as AcpProtocolError).code).toBe(
              ACP_ERROR_CODES.RESOURCE_NOT_FOUND
            )

            // Release frees buffer & slot; subsequent output returns -32002
            yield* agentRpc.request(CLIENT_METHODS.terminal_release, {
              sessionId: "sess_term_1",
              terminalId: created.terminalId
            })
            expect(termCap.getActiveTerminalCount()).toBe(0)

            const afterReleaseErr = yield* agentRpc
              .request(CLIENT_METHODS.terminal_output, {
                sessionId: "sess_term_1",
                terminalId: created.terminalId
              })
              .pipe(Effect.flip)
            expect((afterReleaseErr as AcpProtocolError).code).toBe(
              ACP_ERROR_CODES.RESOURCE_NOT_FOUND
            )

            // 2. outputByteLimit truncation preserves valid UTF-8 tail
            const truncCreated = (yield* agentRpc.request(CLIENT_METHODS.terminal_create, {
              sessionId: "sess_term_1",
              command: process.execPath,
              args: ["-e", 'process.stdout.write("A".repeat(400) + "TAIL_MARKER_42")'],
              outputByteLimit: 64
            })) as { readonly terminalId: string }
            yield* agentRpc.request(CLIENT_METHODS.terminal_wait_for_exit, {
              sessionId: "sess_term_1",
              terminalId: truncCreated.terminalId
            })
            const truncOut = (yield* agentRpc.request(CLIENT_METHODS.terminal_output, {
              sessionId: "sess_term_1",
              terminalId: truncCreated.terminalId
            })) as { readonly output: string; readonly truncated: boolean }
            expect(truncOut.truncated).toBe(true)
            expect(Buffer.byteLength(truncOut.output, "utf8")).toBeLessThanOrEqual(64)
            expect(truncOut.output.endsWith("TAIL_MARKER_42")).toBe(true)
            yield* agentRpc.request(CLIENT_METHODS.terminal_release, {
              sessionId: "sess_term_1",
              terminalId: truncCreated.terminalId
            })

            // 3. `terminal/kill` terminates process WITHOUT releasing buffer
            const longCreated = (yield* agentRpc.request(CLIENT_METHODS.terminal_create, {
              sessionId: "sess_term_1",
              command: process.execPath,
              args: ["-e", 'process.stdout.write("STARTED\\n"); setInterval(() => {}, 10000)']
            })) as { readonly terminalId: string }

            yield* agentRpc.request(CLIENT_METHODS.terminal_kill, {
              sessionId: "sess_term_1",
              terminalId: longCreated.terminalId
            })
            const killedWait = (yield* agentRpc.request(CLIENT_METHODS.terminal_wait_for_exit, {
              sessionId: "sess_term_1",
              terminalId: longCreated.terminalId
            })) as { readonly exitCode: number | null; readonly signal: string | null }
            expect(killedWait.signal !== null || killedWait.exitCode !== 0).toBe(true)

            // Terminal output is STILL readable after kill (before release)!
            const afterKillOut = (yield* agentRpc.request(CLIENT_METHODS.terminal_output, {
              sessionId: "sess_term_1",
              terminalId: longCreated.terminalId
            })) as { readonly exitStatus?: unknown }
            expect(afterKillOut.exitStatus).toBeDefined()

            // 4. Approval denial blocks spawn
            denyCommand = "blocked-bin"
            const deniedErr = yield* agentRpc
              .request(CLIENT_METHODS.terminal_create, {
                sessionId: "sess_term_1",
                command: "blocked-bin"
              })
              .pipe(Effect.flip)
            expect((deniedErr as AcpProtocolError).code).toBe(ACP_ERROR_CODES.INVALID_PARAMS)
            denyCommand = null

            // 5. Workspace `cwd` escape blocking (`../`, absolute outside, symlink outside)
            for (const badCwd of ["../outside", outsideDir, "outside-link"]) {
              const cwdErr = yield* agentRpc
                .request(CLIENT_METHODS.terminal_create, {
                  sessionId: "sess_term_1",
                  command: process.execPath,
                  args: ["-e", "process.exit(0)"],
                  cwd: badCwd
                })
                .pipe(Effect.flip)
              expect((cwdErr as AcpProtocolError).code).toBe(ACP_ERROR_CODES.INVALID_PARAMS)
            }

            // 6. Concurrency cap (maxConcurrentTerminals = 2; longCreated already holds slot 1)
            const slot2 = (yield* agentRpc.request(CLIENT_METHODS.terminal_create, {
              sessionId: "sess_term_1",
              command: process.execPath,
              args: ["-e", "setInterval(() => {}, 10000)"]
            })) as { readonly terminalId: string }
            expect(termCap.getActiveTerminalCount()).toBe(2)

            const capErr = yield* agentRpc
              .request(CLIENT_METHODS.terminal_create, {
                sessionId: "sess_term_1",
                command: process.execPath,
                args: ["-e", "process.exit(0)"]
              })
              .pipe(Effect.flip)
            expect((capErr as AcpProtocolError).code).toBe(
              ACP_ERROR_CODES.MCP_RESOURCE_LIMIT_EXCEEDED
            )

            // Leave both terminals open to verify Scope finalizer cleans them up automatically!
            void slot2
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                leakedActiveCount = termCap.getActiveTerminalCount()
              })
            )
          })
        )
      )

      // Scope finalizer (LIFO: inner finalizer ran before attachAcpTerminalBridge finalizer;
      // verify clean teardown via explicit Scope close as well!)
      expect(leakedActiveCount).toBeGreaterThanOrEqual(0)
      const explicitScope = await Effect.runPromise(Scope.make())
      const scopedTermCap = await Effect.runPromise(
        Effect.gen(function* () {
          const pair = yield* makeMemoryAcpTransportPair()
          const client = yield* makeAcpClient(pair.client)
          const agentRpc = yield* makeAcpRpcConnection(pair.server)
          const tc = yield* attachAcpTerminalBridge(client, { workspaceRoot: wsDir })
          yield* agentRpc.request(CLIENT_METHODS.terminal_create, {
            sessionId: "sess_scope_cleanup",
            command: process.execPath,
            args: ["-e", "setInterval(() => {}, 10000)"]
          })
          expect(tc.getActiveTerminalCount()).toBe(1)
          return tc
        }).pipe(Scope.provide(explicitScope))
      )
      await Effect.runPromise(Scope.close(explicitScope, Exit.void))
      expect(scopedTermCap.getActiveTerminalCount()).toBe(0)
    })
  })

  // ===========================================================================
  // 6. Unified `attachAcpClientCapabilities` + `createAcpSandboxDriver` Integration
  // ===========================================================================

  describe("6. Unified attachAcpClientCapabilities & Upgraded AcpSandboxDriver", () => {
    it("wires all client capabilities onto AcpSandboxDriver and executes live fs/read_text_file during a turn", async () => {
      const drvDir = await fs.mkdtemp(path.join(rootTempDir, "acp-drv-"))
      await fs.writeFile(path.join(drvDir, "greeting.txt"), "Hello from ACP-2 Workspace FS!", "utf8")
      const mockAgentScript = path.join(drvDir, "acp-fs-agent.mjs")

      await fs.writeFile(
        mockAgentScript,
        `
import readline from "node:readline"
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n")
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
let pendingPromptId = null
let activeSessionId = "acp_drv_sess_1"
let sawClientCaps = null

rl.on("line", (line) => {
  const trimmed = line.trim()
  if (!trimmed.startsWith("{")) return
  const msg = JSON.parse(trimmed)
  if (msg.method === "initialize") {
    sawClientCaps = msg.params?.clientCapabilities || null
    out({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "acp-fs-agent", version: "1.0.0" },
        agentCapabilities: { mcpCapabilities: { acp: true } }
      }
    })
  } else if (msg.method === "session/new") {
    out({ jsonrpc: "2.0", id: msg.id, result: { sessionId: activeSessionId } })
  } else if (msg.method === "session/prompt") {
    pendingPromptId = msg.id
    // Agent invokes client's policy-gated fs/read_text_file!
    out({
      jsonrpc: "2.0",
      id: 9001,
      method: "fs/read_text_file",
      params: { sessionId: activeSessionId, path: "greeting.txt" }
    })
  } else if (msg.id === 9001 && msg.result) {
    out({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: activeSessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: JSON.stringify({
              content: msg.result.content,
              advertisedFs: sawClientCaps?.fs,
              advertisedTerminal: sawClientCaps?.terminal,
              advertisedElicitation: sawClientCaps?.elicitation,
              advertisedAuth: sawClientCaps?.auth
            })
          }
        }
      }
    })
    out({ jsonrpc: "2.0", id: pendingPromptId, result: { stopReason: "end_turn" } })
  }
})
`,
        "utf8"
      )

      const events: Array<CanonicalCloudEventInput> = []
      const driver = createAcpSandboxDriver("acp", {
        binary: process.execPath,
        args: [mockAgentScript],
        acpCapabilities: {
          workspaceFs: { workspaceRoot: drvDir },
          terminalBridge: { workspaceRoot: drvDir },
          terminalAuthAvailable: true,
          elicitation: {
            onElicitation: () => Effect.succeed({ action: "cancel" as const })
          }
        },
        onEvent: (ev) => events.push(ev)
      })

      try {
        await driver.sendTurn({
          sessionId: "sess_drv_1",
          turnId: "turn_drv_1",
          task: "Read greeting.txt",
          cwd: drvDir,
          model: "default",
          permissionMode: "default",
          gated: false,
          provider: "openagents",
          loopbackBaseUrl: "http://127.0.0.1:1",
          providerProxySecret: "unused",
          providerTokenSecret: "unused",
          mcpGatewayUrl: "http://127.0.0.1:1/local/gateway",
          mcpGatewaySecret: "unused"
        })

        expect(events.some((e) => e.kind === "completed")).toBe(true)
        const text = events
          .filter((e) => e.kind === "text_delta")
          .map((e) => e.text ?? "")
          .join("")
        const payload = JSON.parse(text) as {
          readonly content: string
          readonly advertisedFs: { readonly readTextFile: boolean; readonly writeTextFile: boolean }
          readonly advertisedTerminal: boolean
          readonly advertisedElicitation: { readonly form: unknown; readonly url: unknown }
          readonly advertisedAuth: { readonly terminal: boolean }
        }
        expect(payload.content).toBe("Hello from ACP-2 Workspace FS!")
        expect(payload.advertisedFs).toEqual({ readTextFile: true, writeTextFile: true })
        expect(payload.advertisedTerminal).toBe(true)
        expect(payload.advertisedElicitation).toEqual({ form: {}, url: {} })
        expect(payload.advertisedAuth).toEqual({ terminal: true })
      } finally {
        await driver.dispose()
      }

      // Direct unit check of `attachAcpClientCapabilities` capability builder
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const pair = yield* makeMemoryAcpTransportPair()
            const client = yield* makeAcpClient(pair.client)
            const attached = yield* attachAcpClientCapabilities(client, {
              workspaceFs: { workspaceRoot: drvDir },
              terminalBridge: { workspaceRoot: drvDir },
              terminalAuthAvailable: true,
              elicitation: { onElicitation: () => Effect.succeed({ action: "decline" as const }) }
            })
            expect(attached.clientCapabilities).toEqual({
              fs: { readTextFile: true, writeTextFile: true },
              terminal: true,
              auth: { terminal: true },
              elicitation: { form: {}, url: {} }
            })
            expect(attached.auth.terminalAdvertised).toBe(true)
          })
        )
      )
    })
  })
})
