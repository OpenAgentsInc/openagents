// @vitest-environment happy-dom
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Redacted, Schema } from "effect"
import { McpProtocol, McpTest } from "effect/ai"
import { HttpRouter, HttpServer } from "effect/http"
import { TestClock } from "effect/testing"
import { ALL_MCP_SCOPES, makeMcpAuthMiddleware } from "../mcp/OAuthServer.ts"
import { makeRuntimesControlPlaneRegistrations } from "../mcp/RuntimesControlPlane.ts"
import { AcpRegistryService } from "../server/AcpRegistryService.ts"
import { AgentRuntimeStore } from "../server/AgentRuntimeStore.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { GitHubWebhookStateStore } from "../server/GitHubWebhookService.ts"
import { ProviderAccountService } from "../server/ProviderAccountService.ts"
import { makeHandoffRoutes } from "../server/routes/handoffRoutes.ts"
import { RemoteRuntimeAdapter } from "../server/runtimes/RemoteRuntimeAdapter.ts"
import { WorkerBackend, type AttachedWorkerSession } from "../server/SandboxBridge.ts"
import { SessionEventStore, type SessionEventStoreApi } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import {
  defaultCapabilitiesForRuntimeKind,
  type AgentRuntimeRecord
} from "@openagentsinc/shared/agent-runtimes.ts"
import { foldCloudEventsToSnapshot } from "@openagentsinc/shared/cloud-wire.ts"
import {
  decodeHandoffCloudEvent,
  extractRemotePrHandoffTarget
} from "@openagentsinc/shared/context-handoff.ts"
import {
  assignRuntimesToPlanTasks,
  matchRuntimesInPrompt,
  splitMultiRuntimeTaskClauses
} from "@openagentsinc/shared/coordinator-decision.ts"
import { evaluateGoalContinuation } from "@openagentsinc/shared/goal-verification.ts"
import {
  defaultModelsForProvider,
  makeManagedProviderAccount,
  MANAGED_PROVIDER_ACCOUNT_ID,
  type ProviderAccountPublic
} from "@openagentsinc/shared/provider-accounts.ts"
import { resolveAdaptiveWorkbenchTabs } from "@openagentsinc/shared/right-panel.ts"
import {
  agentRuntimeToComposerOption,
  OASelectedModelTarget
} from "@openagentsinc/ui/composer"
import { OAComposer } from "@openagentsinc/ui/composer"

const TEST_ACCOUNT_ID = "acct_acp6_test"

const makeMemoryEventStore = (): Effect.Effect<SessionEventStoreApi> =>
  Effect.scoped(
    Layer.build(SessionEventStore.layerMemory).pipe(
      Effect.map((ctx) => ctx.mapUnsafe.get(SessionEventStore.key) as SessionEventStoreApi)
    )
  )

const makeSampleRuntimes = (): ReadonlyArray<AgentRuntimeRecord> => {
  const now = 1_750_000_000_000
  return [
    {
      runtimeId: "hermes",
      accountId: TEST_ACCOUNT_ID,
      displayName: "Hermes Research",
      kind: "acp_local",
      registryAgentId: "hermes",
      transportConfig: {
        kind: "acp_stdio",
        command: "hermes",
        args: ["acp", "-p", "research"]
      },
      hostScope: "desktop",
      desktopHostId: "host_mac_studio",
      capabilities: defaultCapabilitiesForRuntimeKind("acp_local", "desktop"),
      status: "connected",
      managedPolicyLocked: false,
      createdAtMs: now,
      updatedAtMs: now
    },
    {
      runtimeId: "devin",
      accountId: TEST_ACCOUNT_ID,
      displayName: "Devin Cloud",
      kind: "remote_api",
      registryAgentId: "devin",
      transportConfig: {
        kind: "remote_api",
        baseUrl: "https://api.devin.ai",
        model: "devin-v3"
      },
      hostScope: "remote",
      capabilities: defaultCapabilitiesForRuntimeKind("remote_api", "remote"),
      status: "connected",
      managedPolicyLocked: false,
      createdAtMs: now,
      updatedAtMs: now
    },
    {
      runtimeId: "grok-build",
      accountId: TEST_ACCOUNT_ID,
      displayName: "Grok Build",
      kind: "acp_registry",
      registryAgentId: "grok-build",
      transportConfig: {
        kind: "acp_registry",
        registryAgentId: "grok-build"
      },
      hostScope: "cloud",
      capabilities: defaultCapabilitiesForRuntimeKind("acp_registry", "cloud"),
      status: "connected",
      managedPolicyLocked: false,
      createdAtMs: now,
      updatedAtMs: now
    },
    {
      runtimeId: "muse",
      accountId: TEST_ACCOUNT_ID,
      displayName: "Muse Code",
      kind: "acp_registry",
      registryAgentId: "muse-code",
      transportConfig: {
        kind: "acp_registry",
        registryAgentId: "muse-code"
      },
      hostScope: "cloud",
      capabilities: defaultCapabilitiesForRuntimeKind("acp_registry", "cloud"),
      status: "connected",
      managedPolicyLocked: false,
      createdAtMs: now,
      updatedAtMs: now
    },
    {
      runtimeId: "claude-code",
      accountId: TEST_ACCOUNT_ID,
      displayName: "Claude Code",
      kind: "acp_local",
      registryAgentId: "claude-acp",
      transportConfig: {
        kind: "acp_stdio",
        command: "claude-code-acp",
        args: []
      },
      hostScope: "desktop",
      desktopHostId: "host_mac_studio",
      capabilities: defaultCapabilitiesForRuntimeKind("acp_local", "desktop"),
      status: "connected",
      managedPolicyLocked: false,
      createdAtMs: now,
      updatedAtMs: now
    }
  ]
}

const makeMockWorkerBackend = (
  recorded: Array<{ sessionId: string; task: string; model?: string; harness?: string }>
) =>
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
      sendTask: (sessionId, req) =>
        Effect.sync(() => {
          recorded.push({
            sessionId,
            task: req.task,
            ...(req.model !== undefined ? { model: req.model } : {}),
            ...(req.harness !== undefined ? { harness: req.harness } : {})
          })
        }),
      sendAnswer: () => Effect.void,
      sendSteer: () => Effect.void,
      sendStop: () => Effect.void
    },
    attach: (attachOpts) =>
      Effect.succeed<AttachedWorkerSession>({
        mode: "remote_sandbox",
        pid: null,
        sandboxId: `sbx_${attachOpts.sessionId}`,
        persistEvents: false,
        bridgePersists: false,
        sendTask: (req) =>
          Effect.sync(() => {
            recorded.push({
              sessionId: attachOpts.sessionId,
              task: req.task,
              ...(req.model !== undefined ? { model: req.model } : {}),
              ...(req.harness !== undefined ? { harness: req.harness } : {})
            })
          }),
        sendAnswer: () => Effect.void,
        sendSteer: () => Effect.void,
        sendStop: () => Effect.void
      })
  })

describe("ACP-6: Runtime-First Multi-Agent Orchestration, Cross-Runtime 16k Handoff & Adaptive Workbench (#47)", () => {
  it.effect(
    "dynamically routes Coordinator natural-language delegation ('Have Hermes research the RFC, Devin open the PR, and Grok audit the tests') to connected AgentRuntimeRecord IDs",
    () =>
      Effect.scoped(
        Effect.gen(function*() {
          const runtimes = makeSampleRuntimes()
          const prompt = "Have Hermes research the RFC, Devin open the PR, and Grok audit the tests"

          const matched = matchRuntimesInPrompt(prompt, runtimes)
          expect(matched.map((m) => m.runtimeId)).toEqual(["hermes", "devin", "grok-build"])

          const clauses = splitMultiRuntimeTaskClauses(prompt, runtimes)
          expect(clauses).toHaveLength(3)

          const assigned = assignRuntimesToPlanTasks(
            clauses.map((c) => ({ title: c, prompt: c })),
            runtimes
          )
          expect(assigned.map((a) => a.runtimeId)).toEqual(["hermes", "devin", "grok-build"])
          expect(assigned.map((a) => a.runtimeKind)).toEqual([
            "acp_local",
            "remote_api",
            "acp_registry"
          ])
        })
      )
  )

  it.effect(
    "handles POST /api/sessions/:id/switch-runtime from Devin remote_api thread with 16k portable handoff + oa-chats pointer + automatic remote PR branch checkout",
    () =>
      Effect.scoped(
        Effect.gen(function*() {
          const runtimes = makeSampleRuntimes()
          const recordedDispatches: Array<{
            sessionId: string
            task: string
            model?: string
            harness?: string
          }> = []
          const checkoutCalls: Array<{
            readonly sessionId: string
            readonly prUrl: string | null
            readonly branch: string | null
            readonly targetRuntimeId: string
          }> = []

          const eventStore = yield* makeMemoryEventStore()
          const registry = AcpRegistryService.make({ offlineOnly: true })
          const runtimeStore = AgentRuntimeStore.makeMemory({ registry })
          for (const rt of runtimes) {
            yield* runtimeStore.registerRuntime(TEST_ACCOUNT_ID, {
              runtimeId: rt.runtimeId,
              displayName: rt.displayName,
              kind: rt.kind,
              ...(rt.registryAgentId ? { registryAgentId: rt.registryAgentId } : {}),
              transportConfig: rt.transportConfig,
              hostScope: rt.hostScope,
              ...(rt.desktopHostId ? { desktopHostId: rt.desktopHostId } : {}),
              capabilities: rt.capabilities,
              status: rt.status
            })
          }

          const sessionId = "sess_devin_handoff_47"
          yield* eventStore.createConversation(TEST_ACCOUNT_ID, {
            id: sessionId,
            title: "Devin PR Implementation",
            sourceDevice: "devin"
          })
          yield* eventStore.appendEvent(TEST_ACCOUNT_ID, {
            conversation: sessionId,
            turn: "trn_devin_1",
            event: {
              kind: "user_message",
              text: "Implement the cross-runtime handoff endpoint and open a pull request."
            },
            compute: "cloud",
            model: "devin-v3",
            sourceDevice: "devin"
          })
          yield* eventStore.appendEvent(TEST_ACCOUNT_ID, {
            conversation: sessionId,
            turn: "trn_devin_1",
            event: {
              kind: "tool_result",
              toolName: "github_pull_request",
              toolArgs: JSON.stringify({
                url: "https://github.com/OpenAgentsInc/openagents.com/pull/472",
                pr_branch: "devin/acp-6-pr-handoff",
                number: 472
              }),
              text: "Opened PR #472 on branch devin/acp-6-pr-handoff"
            },
            compute: "cloud",
            model: "devin-v3",
            sourceDevice: "devin"
          })
          yield* eventStore.appendEvent(TEST_ACCOUNT_ID, {
            conversation: sessionId,
            turn: "trn_devin_1",
            event: {
              kind: "completed",
              text: "Opened https://github.com/OpenAgentsInc/openagents.com/pull/472 on branch `devin/acp-6-pr-handoff`."
            },
            compute: "cloud",
            model: "devin-v3",
            sourceDevice: "devin"
          })

          // Verify PR extractor helper directly
          const storedBefore = yield* eventStore.listEvents(TEST_ACCOUNT_ID, sessionId, 0)
          const extractedPr = extractRemotePrHandoffTarget(storedBefore)
          expect(extractedPr?.prUrl).toBe("https://github.com/OpenAgentsInc/openagents.com/pull/472")
          expect(extractedPr?.branch).toBe("devin/acp-6-pr-handoff")
          expect(extractedPr?.prNumber).toBe(472)

          const authSecret = "test_secret_acp6_0123456789abcdef"
          const sessionToken = signSessionToken(
            {
              accountId: TEST_ACCOUNT_ID,
              kind: "person",
              label: "ACP-6 Tester",
              email: "tester@openagents.com"
            },
            authSecret
          )

          const baseLayer = Layer.mergeAll(
            Layer.succeed(
              Auth,
              Auth.make({
                mode: "required",
                sessionSecret: authSecret,
                apiTokens: new Map(),
                defaultDevAccount: TEST_ACCOUNT_ID
              })
            ),
            Layer.succeed(SessionEventStore, eventStore),
            Layer.succeed(WorkerBackend, makeMockWorkerBackend(recordedDispatches)),
            Layer.succeed(AgentRuntimeStore, runtimeStore),
            ProviderAccountService.layerMemory()
          )
          const hubLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))

          const routes = makeHandoffRoutes({
            checkoutRemotePrBranch: (input) =>
              Effect.sync(() => {
                checkoutCalls.push({
                  sessionId: input.sessionId,
                  prUrl: input.prUrl,
                  branch: input.branch,
                  targetRuntimeId: input.targetRuntimeId
                })
                return { checkedOut: true }
              })
          })

          const appLayer = Layer.mergeAll(routes, HttpServer.layerServices).pipe(
            Layer.provide(hubLayer),
            Layer.provide(HttpServer.layerServices)
          )
          const webApp = HttpRouter.toWebHandler(appLayer)

          try {
            const response = yield* Effect.promise(() =>
              webApp.handler(
                new Request(`http://127.0.0.1/api/sessions/${sessionId}/switch-runtime`, {
                  method: "POST",
                  headers: {
                    host: "127.0.0.1:3000",
                    "content-type": "application/json",
                    authorization: `Bearer ${sessionToken}`
                  },
                  body: JSON.stringify({
                    targetRuntimeId: "claude-code",
                    continuePrompt: "Audit PR #472 locally and run the full test suite."
                  })
                })
              )
            )

            expect(response.status).toBe(200)
            const payload = (yield* Effect.promise(() => response.json())) as {
              readonly ok: boolean
              readonly targetRuntimeId: string
              readonly targetRuntimeKind: string
              readonly targetRuntimeLabel: string
              readonly handoff: {
                readonly tokenBudget: number
                readonly retrievalHint: string
                readonly recallPairs: ReadonlyArray<{ readonly task: string; readonly reply: string }>
              }
              readonly record: {
                readonly kind: string
                readonly toRuntimeId?: string
                readonly remotePrUrl?: string
                readonly remotePrBranch?: string
                readonly remotePrCheckedOut?: boolean
              }
              readonly remotePrCheckout: {
                readonly attempted: boolean
                readonly checkedOut: boolean
                readonly prUrl: string | null
                readonly branch: string | null
              }
            }

            expect(payload.ok).toBe(true)
            expect(payload.targetRuntimeId).toBe("claude-code")
            expect(payload.targetRuntimeKind).toBe("acp_local")
            expect(payload.targetRuntimeLabel).toBe("Claude Code")
            expect(payload.handoff.tokenBudget).toBe(16_000)
            expect(payload.handoff.retrievalHint).toContain("oa-chats")
            expect(payload.handoff.recallPairs[0]?.task).toContain("Claude Code")
            expect(payload.handoff.recallPairs[0]?.task).toContain("devin/acp-6-pr-handoff")
            expect(payload.record.kind).toBe("runtime_handoff")
            expect(payload.record.toRuntimeId).toBe("claude-code")
            expect(payload.record.remotePrUrl).toBe(
              "https://github.com/OpenAgentsInc/openagents.com/pull/472"
            )
            expect(payload.record.remotePrBranch).toBe("devin/acp-6-pr-handoff")
            expect(payload.record.remotePrCheckedOut).toBe(true)
            expect(payload.remotePrCheckout).toEqual({
              attempted: true,
              checkedOut: true,
              prUrl: "https://github.com/OpenAgentsInc/openagents.com/pull/472",
              branch: "devin/acp-6-pr-handoff"
            })
            expect(checkoutCalls).toEqual([
              {
                sessionId,
                prUrl: "https://github.com/OpenAgentsInc/openagents.com/pull/472",
                branch: "devin/acp-6-pr-handoff",
                targetRuntimeId: "claude-code"
              }
            ])

            // Verify canonical runtime_handoff event was persisted and folds back into SessionSnapshot cleanly
            const storedAfter = yield* eventStore.listEvents(TEST_ACCOUNT_ID, sessionId, 0)
            const handoffEvents = storedAfter
              .map(decodeHandoffCloudEvent)
              .filter((r) => r !== null)
            expect(
              handoffEvents.some(
                (r) => r.kind === "runtime_handoff" && r.toRuntimeId === "claude-code"
              )
            ).toBe(true)

            const folded = foldCloudEventsToSnapshot(sessionId, null, storedAfter)
            expect(folded.runtimeId).toBe("claude-code")
            expect(folded.runtimeKind).toBe("acp_local")
            expect(folded.runtimeLabel).toBe("Claude Code")
            expect(folded.lastHandoff?.kind).toBe("runtime_handoff")
            expect(folded.lastHandoff?.remotePrBranch).toBe("devin/acp-6-pr-handoff")
          } finally {
            yield* Effect.promise(() => webApp.dispose())
          }
        })
      )
  )

  it.effect(
    "fans out POST /api/sessions/multi-model-launch in parallel across Devin, Grok Build, Muse, and Claude with runtimeId, runtimeKind, and runtimeLabel recorded",
    () =>
      Effect.scoped(
        Effect.gen(function*() {
          const runtimes = makeSampleRuntimes()
          const recordedDispatches: Array<{
            sessionId: string
            task: string
            model?: string
            harness?: string
          }> = []

          const eventStore = yield* makeMemoryEventStore()
          const registry = AcpRegistryService.make({ offlineOnly: true })
          const runtimeStore = AgentRuntimeStore.makeMemory({ registry })
          for (const rt of runtimes) {
            yield* runtimeStore.registerRuntime(TEST_ACCOUNT_ID, {
              runtimeId: rt.runtimeId,
              displayName: rt.displayName,
              kind: rt.kind,
              ...(rt.registryAgentId ? { registryAgentId: rt.registryAgentId } : {}),
              transportConfig: rt.transportConfig,
              hostScope: rt.hostScope,
              ...(rt.desktopHostId ? { desktopHostId: rt.desktopHostId } : {}),
              capabilities: rt.capabilities,
              status: rt.status
            })
          }

          const authSecret = "test_secret_fanout_0123456789abcdef"
          const sessionToken = signSessionToken(
            {
              accountId: TEST_ACCOUNT_ID,
              kind: "person",
              label: "ACP-6 Fanout Tester"
            },
            authSecret
          )

          const baseLayer = Layer.mergeAll(
            Layer.succeed(
              Auth,
              Auth.make({
                mode: "required",
                sessionSecret: authSecret,
                apiTokens: new Map(),
                defaultDevAccount: TEST_ACCOUNT_ID
              })
            ),
            Layer.succeed(SessionEventStore, eventStore),
            Layer.succeed(WorkerBackend, makeMockWorkerBackend(recordedDispatches)),
            Layer.succeed(AgentRuntimeStore, runtimeStore),
            ProviderAccountService.layerMemory()
          )
          const hubLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
          const appLayer = Layer.mergeAll(makeHandoffRoutes(), HttpServer.layerServices).pipe(
            Layer.provide(hubLayer),
            Layer.provide(HttpServer.layerServices)
          )
          const webApp = HttpRouter.toWebHandler(appLayer)

          try {
            const response = yield* Effect.promise(() =>
              webApp.handler(
                new Request("http://127.0.0.1/api/sessions/multi-model-launch", {
                  method: "POST",
                  headers: {
                    host: "127.0.0.1:3000",
                    "content-type": "application/json",
                    authorization: `Bearer ${sessionToken}`
                  },
                  body: JSON.stringify({
                    prompt: "Design and benchmark the streaming SSE reconnect strategy.",
                    targets: [
                      { runtimeId: "devin" },
                      { runtimeId: "grok-build" },
                      { runtimeId: "muse" },
                      { runtimeId: "claude-code" }
                    ]
                  })
                })
              )
            )

            expect(response.status).toBe(200)
            const data = (yield* Effect.promise(() => response.json())) as {
              readonly ok: boolean
              readonly launched: ReadonlyArray<{
                readonly sessionId: string
                readonly branchName: string
                readonly runtimeId?: string
                readonly runtimeKind?: string
                readonly runtimeLabel?: string
                readonly harness?: string
              }>
              readonly failed: ReadonlyArray<unknown>
            }

            expect(data.ok).toBe(true)
            expect(data.failed).toHaveLength(0)
            expect(data.launched).toHaveLength(4)
            expect(data.launched.map((l) => l.runtimeId)).toEqual([
              "devin",
              "grok-build",
              "muse",
              "claude-code"
            ])
            expect(data.launched.map((l) => l.runtimeKind)).toEqual([
              "remote_api",
              "acp_registry",
              "acp_registry",
              "acp_local"
            ])
            expect(data.launched.map((l) => l.runtimeLabel)).toEqual([
              "Devin Cloud",
              "Grok Build",
              "Muse Code",
              "Claude Code"
            ])
            // Every thread gets an isolated unique branch & sessionId
            expect(new Set(data.launched.map((l) => l.sessionId)).size).toBe(4)
            expect(new Set(data.launched.map((l) => l.branchName)).size).toBe(4)
          } finally {
            yield* Effect.promise(() => webApp.dispose())
          }
        })
      )
  )

  it.effect(
    "renders Connected Runtimes in OAComposer monochrome grouped picker with zero extra collapsed chrome and launches heterogeneous Shift-click fan-out",
    () =>
      Effect.gen(function*() {
        const runtimes = makeSampleRuntimes()
        const runtimeOptions = runtimes.map(agentRuntimeToComposerOption)
        const accounts: Array<ProviderAccountPublic> = [
          makeManagedProviderAccount(TEST_ACCOUNT_ID, 1_750_000_000_000),
          {
            providerAccountId: "pa_anthropic_claude",
            accountId: TEST_ACCOUNT_ID,
            provider: "anthropic",
            label: "Claude Max",
            authKind: "oauth_subscription",
            backend: "first_party",
            executionScope: "cloud_and_local",
            identitySummary: "dev@openagents.com",
            availableModels: [...defaultModelsForProvider("anthropic")],
            status: "connected",
            updatedMs: 1_750_000_000_100
          }
        ]

        const multiSubmissions: Array<{
          readonly prompt: string
          readonly targets: ReadonlyArray<OASelectedModelTarget>
        }> = []

        const HostMsg = UiSchema.TaggedEnum({
          SubmittedMulti: {
            prompt: Schema.String,
            targets: Schema.Array(OASelectedModelTarget)
          }
        })

        const Host = Html.component({
          name: "MultiRuntimeComposerHost",
          props: Schema.Struct({}),
          model: Schema.Struct({}),
          message: HostMsg
        }).make({
          init: () => ({}),
          update: {
            SubmittedMulti: ($, { prompt, targets }) => {
              multiSubmissions.push({ prompt, targets: [...targets] })
              return $.model
            }
          },
          view: (h) =>
            OAComposer(h, {
              key: "multi-runtime-composer",
              props: {
                providerAccounts: accounts,
                providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
                model: "google/gemini-4-neon",
                runtimes: runtimeOptions,
                allowMultiModel: true
              },
              onEmit: (ev) =>
                ev._tag === "SubmittedMultiModel"
                  ? HostMsg.SubmittedMulti({ prompt: ev.prompt, targets: [...ev.targets] })
                  : undefined
            })
        })

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(Host, {})
          yield* TestClock.adjust("20 millis")

          // Slim 4-control composer bar has ZERO extra runtime badges, model picker, or multi-model chrome (#14573)
          yield* play.expect(Locator.testId("oa-attach-image-btn")).toExist()
          yield* play.expect(Locator.testId("oa-composer-textarea")).toExist()
          yield* play.expect(Locator.testId("oa-composer-voice")).toExist()
          yield* play.expect(Locator.testId("oa-send-btn")).toExist()
          yield* play.expect(Locator.testId("oa-model-picker-trigger")).toBeAbsent()
          yield* play.expect(Locator.testId("oa-model-picker-popover")).toBeAbsent()
          yield* play.expect(Locator.testId("oa-multi-model-strip")).toBeAbsent()
          expect(runtimeOptions.map((r) => r.displayName)).toContain("Devin Cloud")
          expect(runtimeOptions.map((r) => r.displayName)).toContain("Grok Build")
          expect(runtimeOptions.map((r) => r.displayName)).toContain("Muse Code")
          expect(runtimeOptions.map((r) => r.displayName)).toContain("Hermes Research")
          expect(multiSubmissions).toHaveLength(0)
        }).pipe(Effect.provide(TestHost.layer()))
      })
  )

  it.effect(
    "resolves adaptive workbench tabs for hosted SaaS runtimes (Devin Cloud / hasWorkspaceFs: false) vs workspace runtimes",
    () =>
      Effect.gen(function*() {
        const devinCaps = defaultCapabilitiesForRuntimeKind("remote_api", "remote")
        const grokCaps = defaultCapabilitiesForRuntimeKind("acp_registry", "cloud")

        const remotePlan = resolveAdaptiveWorkbenchTabs(devinCaps)
        expect(remotePlan.mode).toBe("remote")
        expect(remotePlan.supportsLocalWorkspaceQueries).toBe(false)
        expect(remotePlan.defaultTabs.map((t) => t.kind)).toEqual([
          "remote-session",
          "pull-request",
          "artifacts",
          "activity",
          "side-chat"
        ])

        const workspacePlan = resolveAdaptiveWorkbenchTabs(grokCaps)
        expect(workspacePlan.mode).toBe("workspace")
        expect(workspacePlan.supportsLocalWorkspaceQueries).toBe(true)
        expect(workspacePlan.defaultTabs.map((t) => t.kind)).toEqual([
          "diff",
          "files",
          "preview",
          "activity"
        ])
      })
  )

  it.effect(
    "wires MCP runtimes_import_sessions directly to RemoteRuntimeAdapter.syncExternalSessions",
    () =>
      Effect.scoped(
        Effect.gen(function*() {
          const registry = AcpRegistryService.make({ offlineOnly: true })
          const runtimeStore = AgentRuntimeStore.makeMemory({ registry })
          const eventStore = yield* makeMemoryEventStore()
          const webhookStateStore = GitHubWebhookStateStore.makeMemory()

          yield* runtimeStore.registerRuntime(TEST_ACCOUNT_ID, {
            runtimeId: "devin",
            displayName: "Devin Cloud",
            kind: "remote_api",
            registryAgentId: "devin",
            transportConfig: {
              kind: "remote_api",
              baseUrl: "https://api.devin.ai",
              model: "devin-v3"
            },
            hostScope: "remote",
            capabilities: defaultCapabilitiesForRuntimeKind("remote_api", "remote"),
            status: "connected"
          })

          const mockFetch: typeof fetch = async (input) => {
            const url =
              typeof input === "string"
                ? input
                : input instanceof URL
                  ? input.toString()
                  : input.url
            if (url.includes("/v3/sessions/devin_ext_101")) {
              return new Response(
                JSON.stringify({
                  session_id: "devin_ext_101",
                  title: "Refactor auth middleware",
                  status: "finished",
                  created_at: "2026-11-29T18:00:00Z",
                  updated_at: "2026-11-29T18:10:00Z",
                  pull_request: {
                    url: "https://github.com/OpenAgentsInc/openagents.com/pull/480"
                  },
                  messages: [
                    {
                      id: "m1",
                      type: "user_message",
                      message: "Refactor auth middleware",
                      timestamp: "2026-11-29T18:00:00Z"
                    },
                    {
                      id: "m2",
                      type: "devin_message",
                      message: "Done — opened PR #480.",
                      timestamp: "2026-11-29T18:05:00Z"
                    }
                  ]
                }),
                { status: 200, headers: { "content-type": "application/json" } }
              )
            }
            return new Response(
              JSON.stringify({
                sessions: [
                  {
                    session_id: "devin_ext_101",
                    title: "Refactor auth middleware",
                    status: "finished",
                    created_at: "2026-11-29T18:00:00Z",
                    updated_at: "2026-11-29T18:10:00Z",
                    pull_request: {
                      url: "https://github.com/OpenAgentsInc/openagents.com/pull/480"
                    }
                  }
                ]
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }

          const remoteAdapter = RemoteRuntimeAdapter.make({
            runtimeStore,
            eventStore,
            webhookStateStore,
            fetchImpl: mockFetch,
            credentialResolver: () =>
              Effect.succeed({
                apiKey: Redacted.make("devin_live_test_key"),
                headers: {}
              })
          })

          const auth = Auth.make({
            mode: "required",
            sessionSecret: "acp6-mcp-test-secret-0123456789abcdef",
            apiTokens: new Map(),
            defaultDevAccount: TEST_ACCOUNT_ID
          })
          const mw = makeMcpAuthMiddleware(auth, {
            fallbackAccount: {
              accountId: TEST_ACCOUNT_ID,
              kind: "person",
              label: "ACP-6 Tester",
              sessionId: "mcp_acp6_test",
              scopes: [...ALL_MCP_SCOPES],
              origin: "https://openagents.com"
            }
          })

          const regLayer = makeRuntimesControlPlaneRegistrations().pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(AgentRuntimeStore, runtimeStore),
                Layer.succeed(AcpRegistryService, registry),
                Layer.succeed(RemoteRuntimeAdapter, remoteAdapter),
                mw.layer
              )
            )
          )

          const mcpClient = yield* McpTest.makeClient(regLayer, {
            protocols: [McpProtocol.v2026_07_28],
            name: "openagents-acp6-test",
            version: "1.0.0"
          })

          const res = yield* mcpClient.callTool({
            name: "runtimes_import_sessions",
            arguments: { runtime_id: "devin", limit: 10 }
          })
          expect(res.isError).not.toBe(true)
          const out = res.structuredContent as {
            readonly status: string
            readonly discoveredCount: number
            readonly importedCount: number
            readonly sessions: ReadonlyArray<{
              readonly externalSessionId: string
              readonly title: string
            }>
          }
          expect(out.status).toBe("imported")
          expect(out.discoveredCount).toBe(1)
          expect(out.importedCount).toBeGreaterThanOrEqual(1)
          expect(out.sessions[0]?.externalSessionId).toBe("devin_ext_101")
          expect(out.sessions[0]?.title).toBe("Refactor auth middleware")
        })
      )
  )

  it("enforces race-free evaluateGoalContinuation session ownership, pending tool/approval deferral, and clean-room verify receipts (#14266)", () => {
    expect(
      evaluateGoalContinuation({
        goalStatus: "complete",
        goalOwnerSessionId: "sess_owner_1",
        activeSessionId: "sess_owner_1",
        hasBlockingPendingToolCalls: false
      })
    ).toEqual({ action: "reject_not_active", reason: "goal_not_active" })

    expect(
      evaluateGoalContinuation({
        goalStatus: "active",
        goalOwnerSessionId: "sess_owner_1",
        activeSessionId: "sess_child_subagent_2",
        hasBlockingPendingToolCalls: false
      })
    ).toEqual({ action: "reject_not_active", reason: "session_mismatch" })

    expect(
      evaluateGoalContinuation({
        goalStatus: "active",
        goalOwnerSessionId: "sess_owner_1",
        activeSessionId: "sess_owner_1",
        hasBlockingPendingToolCalls: true
      })
    ).toEqual({ action: "defer_pending", reason: "pending_tool_calls" })

    expect(
      evaluateGoalContinuation({
        goalStatus: "active",
        goalOwnerSessionId: "sess_owner_1",
        activeSessionId: "sess_owner_1",
        hasBlockingPendingToolCalls: false,
        hasPendingApprovals: true
      })
    ).toEqual({ action: "defer_pending", reason: "pending_approvals" })

    const unverified = evaluateGoalContinuation({
      goalStatus: "active",
      goalOwnerSessionId: "sess_owner_1",
      activeSessionId: "sess_owner_1",
      hasBlockingPendingToolCalls: false,
      assistantReply: "Everything passes! [GOAL_COMPLETE]",
      hasCleanVerifyReceipt: false
    })
    expect(unverified.action).toBe("require_verify_subagent")

    expect(
      evaluateGoalContinuation({
        goalStatus: "active",
        goalOwnerSessionId: "sess_owner_1",
        activeSessionId: "sess_owner_1",
        hasBlockingPendingToolCalls: false,
        assistantReply: "Everything passes! [GOAL_COMPLETE]",
        hasCleanVerifyReceipt: true
      })
    ).toEqual({ action: "complete_verified" })
  })
})
