import { TestConfect as TestConfect_ } from "@confect/test"
import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { ProviderAccountService } from "../server/ProviderAccountService.ts"
import {
  WorkerBackend,
  type AttachedWorkerSession
} from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import {
  buildCoordinatorDecisionRequest,
  parseCoordinatorDecisionResponse,
  resolveTaskProviderAndPlacement,
  splitMultiProviderTaskClauses,
  type RoutingDesktopHostContext,
  type RoutingProviderAccountContext
} from "@openagentsinc/shared/coordinator-decision.ts"
import {
  buildHarnessMcpGatewayConfig,
  getProviderCapabilities
} from "@openagentsinc/shared/provider-adapter.ts"
import {
  defaultModelsForProvider,
  MANAGED_PROVIDER_ACCOUNT_ID
} from "@openagentsinc/shared/provider-accounts.ts"

type DispatchedTaskPayload = Parameters<AttachedWorkerSession["sendTask"]>[0]

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const modules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeConfectTestLayer = () => TestConfect_.layer(confectSchema, convexSchema, modules)

const aliceIdentity = {
  subject: "acct_alice_mp29",
  issuer: "https://openagents.com",
  email: "alice@openagents.com",
  sid: "sid_alice_mp29",
  trust: "L2"
}

const sampleMacHost = (online = true): RoutingDesktopHostContext => ({
  id: "host_mac_studio",
  label: "Mac Studio",
  hostname: "mac-studio.local",
  platform: "darwin",
  arch: "arm64",
  online,
  hasTerminalGrant: online,
  workspaceRoots: ["/Users/alice/work/openagents.com"],
  localRepos: [{ slug: "OpenAgentsInc/openagents.com", path: "/Users/alice/work/openagents.com" }],
  activeRuns: 0,
  maxRuns: 4,
  spareCapacity: online ? 4 : 0,
  cpus: 16,
  load1m: 1.1,
  memFreeGb: 48,
  memTotalGb: 64,
  gpu: "Apple Silicon Metal (64GB)",
  tools: ["node", "git", "claude", "codex", "gemini"]
})

const sampleRoutingAccounts = (
  macOnline = true
): ReadonlyArray<RoutingProviderAccountContext> => [
  {
    providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
    provider: "openagents",
    label: "OpenAgents Managed",
    authKind: "managed_credits",
    executionScope: "cloud_and_local",
    status: "connected",
    availableModels: [
      { id: "google/gemini-4-neon", label: "Gemini 4 Neon" },
      { id: "openai/gpt-5.4", label: "GPT-5.4" }
    ]
  },
  {
    providerAccountId: "pa_openai_oauth",
    provider: "openai",
    label: "ChatGPT Plus",
    authKind: "oauth_subscription",
    executionScope: "cloud_and_local",
    status: "connected",
    availableModels: [
      { id: "gpt-5.3-codex", label: "GPT-5.3 Codex" },
      { id: "gpt-5.4", label: "GPT-5.4" }
    ]
  },
  {
    providerAccountId: "pa_google_oauth",
    provider: "google",
    label: "Google AI Pro",
    authKind: "oauth_subscription",
    executionScope: "cloud_and_local",
    status: "connected",
    availableModels: [
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" }
    ]
  },
  {
    providerAccountId: "pa_claude_cli_mac",
    provider: "anthropic",
    label: "Claude CLI (Mac Studio)",
    authKind: "local_cli_discovered",
    executionScope: "local_only",
    desktopHostId: "host_mac_studio",
    desktopHostLabel: "Mac Studio",
    hostOnline: macOnline,
    status: "connected",
    availableModels: [
      { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
      { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" }
    ]
  }
]

describe("Multi-Provider Projects v2 Coordinator, Confect Schema & Shared Context (#29)", () => {
  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "persists multi-provider project defaults and per-thread providerAccountId/harness/providerCapabilities in Confect",
    (test) => {
      test.effect(
        "round-trips project provider settings and per-thread provider overrides cleanly",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const authed = c.withIdentity(aliceIdentity)

            const project = yield* authed.mutation(refs.public.projects.upsert, {
              name: "Multi-Provider Platform",
              description: "Projects v2 across Codex, Gemini, and Claude",
              goal: "Ship concurrent multi-provider orchestration",
              coordinatorModel: "gpt-5.4",
              coordinatorEffort: "max",
              coordinatorProviderAccountId: "pa_openai_oauth",
              coordinatorHarness: "codex-app-server",
              threadModel: "claude-opus-5-5",
              threadEffort: "high",
              threadProviderAccountId: "pa_claude_byok",
              threadHarness: "claude-code",
              defaultExecutionTarget: "cloud"
            })

            expect(project.coordinatorProviderAccountId).toBe("pa_openai_oauth")
            expect(project.coordinatorHarness).toBe("codex-app-server")
            expect(project.coordinatorEffort).toBe("max")
            expect(project.threadProviderAccountId).toBe("pa_claude_byok")
            expect(project.threadHarness).toBe("claude-code")
            expect(project.threadEffort).toBe("high")
            expect(project.defaultExecutionTarget).toBe("cloud")

            const listedProjects = yield* authed.query(refs.public.projects.list, {})
            const fetched = listedProjects.find((p) => p.projectId === project.projectId)
            assert.isDefined(fetched)
            expect(fetched.coordinatorProviderAccountId).toBe("pa_openai_oauth")
            expect(fetched.threadProviderAccountId).toBe("pa_claude_byok")
            expect(fetched.defaultExecutionTarget).toBe("cloud")

            // Thread 1 inherits project thread defaults
            const t1 = yield* authed.mutation(refs.public.projectWorkspace.spawnThread, {
              projectId: project.projectId,
              title: "Claude spec writer",
              branchName: "oa/claude-spec",
              executionTarget: "cloud"
            })
            expect(t1.providerAccountId).toBe("pa_claude_byok")
            expect(t1.harness).toBe("claude-code")
            expect(t1.threadModel).toBe("claude-opus-5-5")
            expect(t1.threadEffort).toBe("high")

            // Thread 2 explicitly overrides to Codex Cloud with codex-app-server capabilities
            const codexCaps = getProviderCapabilities("codex-app-server")
            const t2 = yield* authed.mutation(refs.public.projectWorkspace.spawnThread, {
              projectId: project.projectId,
              title: "Codex backend refactor",
              branchName: "oa/codex-backend",
              executionTarget: "cloud",
              threadModel: "gpt-5.3-codex",
              threadEffort: "max",
              providerAccountId: "pa_openai_oauth",
              harness: "codex-app-server",
              providerCapabilities: {
                ...codexCaps,
                permissionModes: [...codexCaps.permissionModes]
              }
            })
            expect(t2.providerAccountId).toBe("pa_openai_oauth")
            expect(t2.harness).toBe("codex-app-server")
            expect(t2.providerCapabilities?.nativeRollback).toBe(true)

            // Thread 3 explicitly overrides to Gemini Local on Mac Studio
            const geminiCaps = getProviderCapabilities("gemini-acp")
            const t3 = yield* authed.mutation(refs.public.projectWorkspace.spawnThread, {
              projectId: project.projectId,
              title: "Gemini UI audit",
              branchName: "oa/gemini-ui",
              executionTarget: "desktop",
              desktopHostId: "host_mac_studio",
              threadModel: "gemini-2.5-pro",
              threadEffort: "medium",
              providerAccountId: "pa_google_oauth",
              harness: "gemini-acp",
              providerCapabilities: {
                ...geminiCaps,
                permissionModes: [...geminiCaps.permissionModes]
              }
            })
            expect(t3.providerAccountId).toBe("pa_google_oauth")
            expect(t3.harness).toBe("gemini-acp")
            expect(t3.executionTarget).toBe("desktop")
            expect(t3.desktopHostId).toBe("host_mac_studio")
            expect(t3.providerCapabilities?.midTurnSteer).toBe(false)

            // Verify workspace bundle returns all 3 threads with persisted provider metadata
            const ws = yield* authed.query(refs.public.projectWorkspace.getWorkspace, {
              projectId: project.projectId
            })
            assert.isNotNull(ws)
            expect(ws.threads).toHaveLength(3)
            const byId = new Map(ws.threads.map((t) => [t.externalId, t]))
            expect(byId.get(t1.externalId)?.harness).toBe("claude-code")
            expect(byId.get(t2.externalId)?.providerAccountId).toBe("pa_openai_oauth")
            expect(byId.get(t3.externalId)?.providerAccountId).toBe("pa_google_oauth")

            // Update thread state to move Thread 1 to local desktop and verify persistence
            yield* authed.mutation(refs.public.projectWorkspace.updateThreadState, {
              projectId: project.projectId,
              conversationId: t1.externalId,
              executionTarget: "desktop",
              desktopHostId: "host_mac_studio",
              providerAccountId: "pa_claude_cli_mac",
              harness: "claude-code"
            })
            const wsAfter = yield* authed.query(refs.public.projectWorkspace.getWorkspace, {
              projectId: project.projectId
            })
            const updatedT1 = wsAfter?.threads.find((t) => t.externalId === t1.externalId)
            expect(updatedT1?.executionTarget).toBe("desktop")
            expect(updatedT1?.desktopHostId).toBe("host_mac_studio")
            expect(updatedT1?.providerAccountId).toBe("pa_claude_cli_mac")

            // Clearing coordinatorProviderAccountId with "" resets it to undefined
            const patched = yield* authed.mutation(refs.public.projects.upsert, {
              projectId: project.projectId,
              name: "Multi-Provider Platform",
              coordinatorProviderAccountId: "",
              defaultExecutionTarget: "auto"
            })
            expect(patched.coordinatorProviderAccountId).toBeUndefined()
            expect(patched.defaultExecutionTarget).toBe("auto")
          })
      )
    }
  )

  it("splits natural-language multi-provider delegation and enforces local_only executionScope truthfully", () => {
    const prompt =
      "have Codex refactor the backend in the cloud, Gemini audit the UI locally on my Mac, and Claude write the spec"
    const clauses = splitMultiProviderTaskClauses(prompt)
    expect(clauses).toHaveLength(3)
    expect(clauses[0]).toMatch(/Codex/i)
    expect(clauses[1]).toMatch(/Gemini/i)
    expect(clauses[2]).toMatch(/Claude/i)

    // Online Mac Studio: Codex -> Cloud, Gemini -> Desktop (Mac), Claude local_only -> auto-routed to Mac!
    const onlineHosts = [sampleMacHost(true)]
    const onlineAccounts = sampleRoutingAccounts(true)

    const codexRes = resolveTaskProviderAndPlacement({
      title: clauses[0]!,
      prompt: clauses[0]!,
      connectedProviderAccounts: onlineAccounts,
      connectedHosts: onlineHosts,
      defaultExecutionTarget: "auto"
    })
    expect(codexRes.providerAccountId).toBe("pa_openai_oauth")
    expect(codexRes.harness).toBe("codex-app-server")
    expect(codexRes.executionTarget).toBe("cloud")
    expect(codexRes.desktopHostId).toBeNull()
    expect(codexRes.localOnlyBlocked).toBe(false)

    const geminiRes = resolveTaskProviderAndPlacement({
      title: clauses[1]!,
      prompt: clauses[1]!,
      connectedProviderAccounts: onlineAccounts,
      connectedHosts: onlineHosts,
      defaultExecutionTarget: "auto"
    })
    expect(geminiRes.providerAccountId).toBe("pa_google_oauth")
    expect(geminiRes.harness).toBe("gemini-acp")
    expect(geminiRes.executionTarget).toBe("desktop")
    expect(geminiRes.desktopHostId).toBe("host_mac_studio")
    expect(geminiRes.localOnlyBlocked).toBe(false)

    const claudeOnlineRes = resolveTaskProviderAndPlacement({
      title: clauses[2]!,
      prompt: clauses[2]!,
      connectedProviderAccounts: onlineAccounts,
      connectedHosts: onlineHosts,
      defaultExecutionTarget: "auto"
    })
    expect(claudeOnlineRes.providerAccountId).toBe("pa_claude_cli_mac")
    expect(claudeOnlineRes.harness).toBe("claude-code")
    expect(claudeOnlineRes.executionScope).toBe("local_only")
    expect(claudeOnlineRes.executionTarget).toBe("desktop")
    expect(claudeOnlineRes.desktopHostId).toBe("host_mac_studio")
    expect(claudeOnlineRes.localOnlyBlocked).toBe(false)

    // Offline Mac Studio: local_only Claude CLI MUST NOT silently fall back to Cloud!
    const claudeOfflineRes = resolveTaskProviderAndPlacement({
      title: clauses[2]!,
      prompt: clauses[2]!,
      connectedProviderAccounts: sampleRoutingAccounts(false),
      connectedHosts: [sampleMacHost(false)],
      defaultExecutionTarget: "cloud"
    })
    expect(claudeOfflineRes.providerAccountId).toBe("pa_claude_cli_mac")
    expect(claudeOfflineRes.executionScope).toBe("local_only")
    expect(claudeOfflineRes.executionTarget).toBe("desktop")
    expect(claudeOfflineRes.desktopHostId).toBe("host_mac_studio")
    expect(claudeOfflineRes.localOnlyBlocked).toBe(true)
    expect(claudeOfflineRes.executionWarning).toMatch(/local-only|offline/i)

    // Decision request embeds connected provider accounts + target_provider_account + multi_provider_plan
    const decisionReq = buildCoordinatorDecisionRequest({
      projectName: "Multi-Provider Platform",
      projectRepos: ["OpenAgentsInc/openagents.com"],
      message: prompt,
      activeThreads: [],
      openPrs: [],
      connectedHosts: onlineHosts,
      connectedProviderAccounts: onlineAccounts,
      defaultExecutionTarget: "auto"
    })
    const reqInput = decisionReq["input"] as ReadonlyArray<{ readonly text?: string }>
    const reqText = reqInput[0]?.text ?? ""
    expect(reqText).toContain("connected_accounts")
    expect(reqText).toContain("pa_openai_oauth")
    expect(reqText).toContain("pa_claude_cli_mac")
    const questions = decisionReq["questions"] as Record<
      string,
      { readonly type?: string; readonly criteria?: Record<string, string> }
    >
    const providerQuestion = questions["target_provider_account"]
    assert.isDefined(providerQuestion)
    expect(questions["multi_provider_plan"]).toBeDefined()
    const openaiChoiceKey = Object.entries(providerQuestion.criteria ?? {}).find(([, desc]) =>
      desc.includes("ChatGPT Plus")
    )?.[0]
    assert.isDefined(openaiChoiceKey)

    const parsed = parseCoordinatorDecisionResponse(
      {
        answers: {
          action: { choice: "spawn_threads", confidence: 0.96 },
          multi_task_fanout: { noul: 0.95 },
          needs_plan_first: { noul: 0.92 },
          multi_provider_plan: { noul: 0.96 },
          target_provider_account: { choice: openaiChoiceKey, confidence: 0.94 }
        },
        usage: { total_input_tokens: 420 }
      },
      22,
      {
        message: prompt,
        projectRepos: ["OpenAgentsInc/openagents.com"],
        activeThreads: [],
        openPrs: [],
        connectedHosts: onlineHosts,
        connectedProviderAccounts: onlineAccounts,
        defaultExecutionTarget: "auto"
      }
    )
    assert.isNotNull(parsed)
    expect(parsed.action).toBe("spawn_threads")
    expect(parsed.multiProviderPlan).toBe(true)
    expect(parsed.targetProviderAccountId).toBe("pa_openai_oauth")
  })

  it.effect(
    "E2E: single Coordinator plan launches 3 concurrent multi-provider threads (Codex Cloud, Gemini Local, Claude BYOK) sharing MEMORY.md, .library/, and /mcp/gateway, and blocks offline local_only accounts truthfully",
    () =>
      Effect.gen(function*() {
        const acct = "acct_e2e_mp29"
        const capturedDispatches: Array<{
          readonly sessionId: string
          readonly payload: DispatchedTaskPayload
        }> = []

        const spyWorkerBackend = Layer.succeed(WorkerBackend, {
          mode: "remote_sandbox",
          health: () =>
            Effect.succeed({
              mode: "remote_sandbox",
              controlPlaneOk: true,
              worker: {
                binary: "oa-worker",
                source: "test-spy",
                ready: true,
                label: "Spy Worker"
              }
            }),
          attach: (opts) =>
            Effect.succeed<AttachedWorkerSession>({
              mode: "remote_sandbox",
              pid: 4242,
              sandboxId: "sb_e2e_test",
              bridgePersists: false,
              sendTask: (payload) =>
                Effect.sync(() => {
                  capturedDispatches.push({ sessionId: opts.sessionId, payload })
                }),
              sendSteer: () => Effect.void,
              sendStop: () => Effect.void,
              sendAnswer: () => Effect.void
            })
        })

        const providerService = ProviderAccountService.makeMemory({
          verifyLiveCredentialsOnSave: false
        })
        const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
        const desktopHubLayer = DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer))
        const teamProjectLayer = TeamProjectStore.layerMemory
        const projectWsLayer = ProjectWorkspaceStore.layerMemory.pipe(
          Layer.provideMerge(teamProjectLayer)
        )
        const baseLayer = Layer.mergeAll(
          SessionEventStore.layerMemory,
          EnvironmentStore.layerMemory,
          GitHubConnectionStore.layerMemory,
          spyWorkerBackend,
          Layer.succeed(ProviderAccountService, providerService),
          teamProjectLayer,
          projectWsLayer,
          desktopHubLayer
        )
        const hubLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
        const fullLayer = ProjectCoordinator.layer.pipe(Layer.provideMerge(hubLayer))

        yield* Effect.gen(function*() {
          const teamsProjects = yield* TeamProjectStore
          const wsStore = yield* ProjectWorkspaceStore
          const desktopHub = yield* DesktopHostHub
          const coordinator = yield* ProjectCoordinator
          const hub = yield* SessionHub

          // 1. Register online Mac Studio with active terminal grant
          const macHost = yield* desktopHub.registerHost(acct, {
            hostId: "host_mac_studio",
            label: "Mac Studio",
            hostname: "mac-studio.local",
            platform: "darwin",
            arch: "arm64",
            workspaceRoots: ["/Users/alice/work/openagents.com"],
            capabilities: ["terminal"]
          })
          yield* desktopHub.issueGrant(acct, macHost.id, {
            rights: ["terminal"],
            ttlSeconds: 3600
          })

          // 2. Connect 3 distinct provider accounts (OpenAI Codex, Google Gemini, Anthropic Claude BYOK)
          const openaiAcc = yield* providerService.saveCredential(acct, {
            provider: "openai",
            authKind: "api_key",
            label: "Codex Cloud Key",
            apiKey: "sk-openai-e2e-secret-999999"
          })
          const googleAcc = yield* providerService.saveCredential(acct, {
            provider: "google",
            authKind: "api_key",
            label: "Gemini Pro Key",
            apiKey: "AIzaSyE2ETestGoogleKey999999"
          })
          const claudeAcc = yield* providerService.saveCredential(acct, {
            provider: "anthropic",
            authKind: "api_key",
            label: "Claude BYOK Key",
            apiKey: "sk-ant-api03-e2e-secret-999999"
          })

          // 3. Create project with shared MEMORY.md, .library/ spec, and enabled MCP connector
          const project = yield* teamsProjects.upsertProject(acct, {
            name: "Multi-Provider Core",
            goal: "Coordinate Codex, Gemini, and Claude across Cloud and Mac Studio",
            repos: [{ slug: "OpenAgentsInc/openagents.com", ref: "main" }],
            instructions: "Always share MEMORY.md and .library/ specs across threads.",
            planBeforeStart: true,
            maxConcurrentThreads: 5,
            defaultExecutionTarget: "auto",
            memoryDoc: "# Project Memory\n- Canonical spec lives in .library/specs/arch.md\n- Use monochrome semantic tokens only"
          })

          yield* wsStore.upsertLibraryItem(acct, project.id, {
            kind: "artifact",
            folder: "specs",
            title: "Architecture Spec",
            content: "# Architecture Spec\nShared across Codex, Gemini, and Claude threads."
          })
          yield* wsStore.toggleConnector(acct, project.id, "linear", { enabled: true })

          // 4. Ask Coordinator to fan out across Codex (Cloud), Gemini (Local Mac), and Claude (BYOK)
          const planResp = yield* coordinator.handleMessage(acct, project.id, {
            text: "have Codex refactor the backend in the cloud, Gemini audit the UI locally on my Mac, and Claude write the spec"
          })
          expect(planResp.action).toBe("replied_coordinator")
          assert.isDefined(planResp.proposedPlan)
          const proposed = planResp.proposedPlan!
          expect(proposed.tasks).toHaveLength(3)

          const codexTask = proposed.tasks.find((t) => /codex/i.test(t.prompt))
          const geminiTask = proposed.tasks.find((t) => /gemini/i.test(t.prompt))
          const claudeTask = proposed.tasks.find((t) => /claude/i.test(t.prompt))
          assert.isDefined(codexTask)
          assert.isDefined(geminiTask)
          assert.isDefined(claudeTask)

          expect(codexTask.providerAccountId).toBe(openaiAcc.providerAccountId)
          expect(codexTask.harness).toBe("codex-app-server")
          expect(codexTask.executionTarget).toBe("cloud")

          expect(geminiTask.providerAccountId).toBe(googleAcc.providerAccountId)
          expect(geminiTask.harness).toBe("gemini-acp")
          expect(geminiTask.executionTarget).toBe("desktop")
          expect(geminiTask.desktopHostId).toBe("host_mac_studio")

          expect(claudeTask.providerAccountId).toBe(claudeAcc.providerAccountId)
          expect(claudeTask.harness).toBe("claude-code")

          // 5. Approve & launch all 3 threads concurrently from the single Coordinator plan
          const launchResp = yield* coordinator.launchProposedPlan(
            acct,
            project.id,
            proposed.tasks
          )
          expect(launchResp.action).toBe("spawned_threads")
          expect(launchResp.spawnedThreadIds).toHaveLength(3)

          // Verify all 3 concurrent threads persisted in ProjectWorkspaceStore Overview Hub
          const ws = yield* wsStore.getWorkspace(acct, project.id)
          assert.isNotNull(ws)
          expect(ws.threads).toHaveLength(3)
          expect(new Set(ws.threads.map((t) => t.providerAccountId))).toEqual(
            new Set([
              openaiAcc.providerAccountId,
              googleAcc.providerAccountId,
              claudeAcc.providerAccountId
            ])
          )
          expect(new Set(ws.threads.map((t) => t.harness))).toEqual(
            new Set(["codex-app-server", "gemini-acp", "claude-code"])
          )

          // Verify all 3 WorkerBackend dispatches received distinct providers + IDENTICAL shared MEMORY.md, .library/, and MCP context!
          expect(capturedDispatches).toHaveLength(3)
          const byHarness = new Map(
            capturedDispatches.map((d) => [d.payload.harness ?? "oa-worker", d.payload])
          )
          const codexPayload = byHarness.get("codex-app-server")
          const geminiPayload = byHarness.get("gemini-acp")
          const claudePayload = byHarness.get("claude-code")
          assert.isDefined(codexPayload)
          assert.isDefined(geminiPayload)
          assert.isDefined(claudePayload)

          expect(codexPayload.providerAccountId).toBe(openaiAcc.providerAccountId)
          expect(codexPayload.providerExecution?.provider).toBe("openai")
          expect(codexPayload.executionRoute).toBe("cloud_sandbox")

          expect(geminiPayload.providerAccountId).toBe(googleAcc.providerAccountId)
          expect(geminiPayload.providerExecution?.provider).toBe("google")
          expect(geminiPayload.executionRoute).toBe("connected_device")
          expect(geminiPayload.targetHostId).toBe("host_mac_studio")

          expect(claudePayload.providerAccountId).toBe(claudeAcc.providerAccountId)
          expect(claudePayload.providerExecution?.provider).toBe("anthropic")

          for (const payload of [codexPayload, geminiPayload, claudePayload]) {
            expect(payload.memoryDoc).toContain("Canonical spec lives in .library/specs/arch.md")
            expect(
              payload.libraryFiles?.some((f) => f.relativePath.includes("architecture-spec"))
            ).toBe(true)
            expect(payload.pinned).toContain("Canonical spec lives in .library/specs/arch.md")
            expect(payload.pinned).toContain("Architecture Spec")

            // Verify shared /mcp/gateway config is valid for Claude, Codex, and ACP harnesses
            const mcpCfg = buildHarnessMcpGatewayConfig({
              gatewayUrl: "https://openagents.com/mcp/gateway",
              sessionSecret: "tok_shared_gateway"
            })
            expect(JSON.stringify(mcpCfg.claudeMcpConfig)).toContain(
              "https://openagents.com/mcp/gateway"
            )
            expect(JSON.stringify(mcpCfg.codexMcpServers)).toContain(
              "https://openagents.com/mcp/gateway"
            )
            expect(JSON.stringify(mcpCfg.acpMcpServers)).toContain(
              "https://openagents.com/mcp/gateway"
            )
          }

          // 6. Verify local_only Claude CLI with offline host NEVER silently falls back to Cloud!
          const acctOffline = "acct_offline_local_only"
          const localOnlyList = yield* providerService.upsertLocalDiscoveredAccounts(acctOffline, {
            desktopHostId: "host_offline_mac",
            hostLabel: "Offline MacBook",
            accounts: [
              {
                providerAccountId: "pa_local_offline_claude",
                provider: "anthropic",
                label: "Claude CLI (Offline MacBook)",
                identitySummary: "offline@openagents.com",
                availableModels: [...defaultModelsForProvider("anthropic")],
                status: "connected"
              }
            ]
          })
          const localOnlyAcc = localOnlyList[0]!
          expect(localOnlyAcc.executionScope).toBe("local_only")

          const offlineProject = yield* teamsProjects.upsertProject(acctOffline, {
            name: "Local Only Guard Project",
            planBeforeStart: false,
            defaultExecutionTarget: "cloud"
          })

          const countBeforeOffline = capturedDispatches.length
          const blockedResp = yield* coordinator.handleMessage(acctOffline, offlineProject.id, {
            text: "have Claude write the offline guard spec"
          })
          expect(blockedResp.action).toBe("replied_coordinator")
          assert.isDefined(blockedResp.proposedPlan)
          expect(blockedResp.spawnedThreadIds).toHaveLength(0)
          expect(capturedDispatches.length).toBe(countBeforeOffline)
          expect(blockedResp.summary).toMatch(/local-only|workstation/i)
          expect(blockedResp.proposedPlan?.tasks[0]?.executionTarget).toBe("desktop")
          expect(blockedResp.proposedPlan?.tasks[0]?.executionWarning).toMatch(/local-only|offline/i)

          // Direct SessionHub cloud turn with a local_only account MUST fail cleanly (HTTP 400)
          const directCloudRes = yield* hub
            .startTurn(
              "sess_direct_local_only_cloud",
              {
                task: "Try running local_only Claude in cloud",
                providerAccountId: localOnlyAcc.providerAccountId,
                harness: "claude-code",
                executionTarget: "cloud"
              },
              { accountId: acctOffline, accountKind: "person" }
            )
            .pipe(Effect.result)
          expect(directCloudRes._tag).toBe("Failure")
          if (directCloudRes._tag === "Failure") {
            expect(directCloudRes.failure.status).toBe(400)
          }
        }).pipe(Effect.provide(fullLayer))
      })
  )
})
