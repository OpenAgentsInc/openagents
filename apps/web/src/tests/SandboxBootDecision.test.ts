import { assert, describe, it } from "@effect/vitest"
import { createRequire } from "node:module"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, Layer } from "effect"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { foldCloudEventsToSnapshot, type CloudChatEvent } from "@openagentsinc/shared/cloud-wire.ts"
import {
  buildSandboxBootDecisionRequest,
  decideSandboxBoot,
  GEMINI_DECISIONS_MODEL,
  parseSandboxBootDecisionResponse
} from "@openagentsinc/shared/sandbox-boot-decision.ts"
import { formatWorkspaceManifest } from "@openagentsinc/shared/workspace-manifest.ts"
import { shouldSyncCachedRepoSynchronously } from "../sandbox/bridge-git-hydration.ts"

const makeDecisionJson = (opts: {
  readonly ws: number
  readonly dk: number
  readonly kind:
    | "direct_chat"
    | "prior_conversation"
    | "workspace_code"
    | "shell_or_build"
    | "desktop_delegation"
  readonly inputTokens?: number
}) => ({
  answers: {
    needs_workspace: {
      type: "noul",
      noul: opts.ws,
      confidence: Math.max(opts.ws, 1 - opts.ws)
    },
    needs_desktop: {
      type: "noul",
      noul: opts.dk,
      confidence: Math.max(opts.dk, 1 - opts.dk)
    },
    work_kind: {
      type: "choice",
      choice: opts.kind,
      probabilities: { [opts.kind]: 0.96 },
      confidence: 0.96
    }
  },
  usage: {
    total_input_tokens: opts.inputTokens ?? 420,
    total_output_tokens: 0
  }
})

const makeCloudEvent = (
  eventId: number,
  sequence: number,
  kind: CloudChatEvent["kind"],
  overrides: Partial<CloudChatEvent> = {}
): CloudChatEvent => ({
  eventId,
  conversation: "conv-decision",
  turn: "trn_00000000000000000000000000000001",
  sequence,
  kind,
  text: "",
  toolId: "",
  toolName: "",
  toolArgs: "",
  diff: "",
  failed: false,
  approvalStatus: "",
  compute: "sandbox",
  model: "google/gemini-4-neon",
  costMsat: 0,
  sourceDevice: "web",
  workspace: "/workspace",
  usage: null,
  stopReason: "",
  createdAtMs: 1_700_000_000_000 + sequence * 1000,
  ...overrides
})

describe("Gemini Decision 1 Sandbox Boot Router", () => {
  it("builds valid google.decisions.v1beta payloads and parses every routing outcome", () => {
    const req = buildSandboxBootDecisionRequest({
      message: "hey how are you?",
      environmentRepos: ["OpenAgentsInc/openagents", "OpenAgentsInc/openagents.com"],
      hasSetupCommand: false,
      hasConnectedDesktops: true,
      priorTurns: 1,
      recentExchange: { user: "hello", assistant: "Hi! How can I help?" }
    })
    assert.strictEqual(req["model"], GEMINI_DECISIONS_MODEL)
    const inputs = req["input"] as ReadonlyArray<{ type: string; text: string }>
    assert.strictEqual(inputs.length, 1)
    assert.strictEqual(inputs[0]!.type, "text")
    const parsedInput = JSON.parse(inputs[0]!.text) as Record<string, unknown>
    assert.strictEqual(parsedInput["message"], "hey how are you?")
    assert.strictEqual(parsedInput["prior_turns"], 1)
    assert.deepStrictEqual(parsedInput["environment_repos"], [
      "OpenAgentsInc/openagents",
      "OpenAgentsInc/openagents.com"
    ])

    // 1. Direct greeting -> skip sandbox & desktop lookup
    const chat = parseSandboxBootDecisionResponse(
      makeDecisionJson({ ws: 0.01, dk: 0.03, kind: "direct_chat" }),
      280
    )
    assert.isNotNull(chat)
    assert.strictEqual(chat!.bootSandbox, false)
    assert.strictEqual(chat!.loadDesktopHosts, false)
    assert.strictEqual(chat!.loadPriorConversations, false)
    assert.strictEqual(chat!.source, "gemini-decision-1")
    assert.strictEqual(chat!.inputTokens, 420)

    // 2. Prior conversation question -> skip sandbox, load recent conversation context
    const prior = parseSandboxBootDecisionResponse(
      makeDecisionJson({ ws: 0.01, dk: 0.05, kind: "prior_conversation" }),
      260
    )
    assert.isNotNull(prior)
    assert.strictEqual(prior!.bootSandbox, false)
    assert.strictEqual(prior!.loadDesktopHosts, false)
    assert.strictEqual(prior!.loadPriorConversations, true)

    // 3. Desktop-only delegation -> skip 15s repo clone, load live desktop hosts
    const desktopOnly = parseSandboxBootDecisionResponse(
      makeDecisionJson({ ws: 0.02, dk: 0.97, kind: "desktop_delegation" }),
      290
    )
    assert.isNotNull(desktopOnly)
    assert.strictEqual(desktopOnly!.bootSandbox, false)
    assert.strictEqual(desktopOnly!.loadDesktopHosts, true)
    assert.strictEqual(desktopOnly!.loadPriorConversations, false)

    // 4. Desktop + workspace codebase comparison -> boot BOTH sandbox repos & desktop hosts
    const hybrid = parseSandboxBootDecisionResponse(
      makeDecisionJson({ ws: 0.94, dk: 0.96, kind: "desktop_delegation" }),
      275
    )
    assert.isNotNull(hybrid)
    assert.strictEqual(hybrid!.bootSandbox, true)
    assert.strictEqual(hybrid!.loadDesktopHosts, true)

    // 5. Workspace code / git / tests -> boot sandbox
    const code = parseSandboxBootDecisionResponse(
      makeDecisionJson({ ws: 0.97, dk: 0.11, kind: "workspace_code" }),
      305
    )
    assert.isNotNull(code)
    assert.strictEqual(code!.bootSandbox, true)
    assert.strictEqual(code!.loadDesktopHosts, true)
  })

  it("calls Gemini Decisions API with x-goog-api-key and fails safe to bootSandbox: true on errors", async () => {
    const seenHeaders: Array<Record<string, string>> = []
    const okDecision = await decideSandboxBoot({
      message: "hello!",
      environmentRepos: ["OpenAgentsInc/openagents"],
      apiKey: "test-gemini-key",
      url: "https://decisions.example/v1beta/decisions",
      fetchImpl: (async (_url, init) => {
        const hdrs = new Headers(init?.headers)
        seenHeaders.push({
          "x-goog-api-key": hdrs.get("x-goog-api-key") ?? "",
          "content-type": hdrs.get("content-type") ?? ""
        })
        return new Response(
          JSON.stringify(makeDecisionJson({ ws: 0.02, dk: 0.01, kind: "direct_chat" })),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }) as typeof fetch
    })
    assert.strictEqual(okDecision.bootSandbox, false)
    assert.strictEqual(okDecision.source, "gemini-decision-1")
    assert.strictEqual(seenHeaders[0]!["x-goog-api-key"], "test-gemini-key")

    // Missing API key -> fail-safe bootSandbox: true
    const noKey = await decideSandboxBoot({
      message: "hello!",
      apiKey: ""
    })
    assert.strictEqual(noKey.bootSandbox, true)
    assert.strictEqual(noKey.source, "fallback")
    assert.strictEqual(noKey.reason, "no_api_key")

    // Upstream 503 -> fail-safe bootSandbox: true
    const err503 = await decideSandboxBoot({
      message: "hello!",
      apiKey: "test-key",
      fetchImpl: (async () => new Response("rate limited", { status: 503 })) as typeof fetch
    })
    assert.strictEqual(err503.bootSandbox, true)
    assert.strictEqual(err503.source, "fallback")
    assert.strictEqual(err503.reason, "http_503")
  })

  it("folds chat_only and desktop_only user_message phases truthfully without flashing Starting sandbox…", () => {
    const chatSnap = foldCloudEventsToSnapshot("conv-chat", null, [
      makeCloudEvent(1, 1, "user_message", {
        text: "hello",
        stopReason: "chat_only",
        model: "google/gemini-4-neon"
      }),
      makeCloudEvent(2, 2, "started", { text: "hello", stopReason: "" })
    ])
    assert.strictEqual(chatSnap.phase, "Waiting for model…")
    assert.strictEqual(chatSnap.phaseDetail, "gemini-4-neon")

    const deskSnap = foldCloudEventsToSnapshot("conv-desk", null, [
      makeCloudEvent(1, 1, "user_message", {
        text: "what computers are connected?",
        stopReason: "desktop_only"
      }),
      makeCloudEvent(2, 2, "started", { text: "what computers are connected?", stopReason: "" })
    ])
    assert.strictEqual(deskSnap.phase, "Checking connected computers…")
    assert.strictEqual(deskSnap.phaseDetail, null)

    const deferredManifest = formatWorkspaceManifest("/workspace/s1", [], undefined, {
      deferredRepos: ["OpenAgentsInc/openagents", "OpenAgentsInc/openagents.com"]
    })
    assert.include(deferredManifest, "oa-workspace boot")
    assert.include(deferredManifest, "OpenAgentsInc/openagents")
    assert.include(deferredManifest, "NEVER")
    assert.notInclude(deferredManifest, "Checked-out Git repositories")
    assert.notInclude(deferredManifest, "reply with the specific repo/file task to boot")
  })

  it.effect("SessionHub routes Turn 1 chat without booting sandbox, injects prior convos on recall, and lazily boots on Turn 2 coding", () =>
    Effect.gen(function*() {
      const dispatched: Array<{
        readonly sessionId: string
        readonly task: string
        readonly bootSandbox?: boolean | undefined
        readonly loadDesktopHosts?: boolean | undefined
        readonly recall?: ReadonlyArray<{ readonly task: string; readonly reply: string }> | undefined
      }> = []

      const origKey = process.env["OA_GEMINI_DECISIONS_KEY"]
      const origFetch = globalThis.fetch
      process.env["OA_GEMINI_DECISIONS_KEY"] = "unit-test-decision-key"
      globalThis.fetch = (async (input, init) => {
        const url = typeof input === "string" ? input : input.toString()
        if (url.includes("/v1beta/decisions")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            input?: Array<{ text?: string }>
          }
          const inner = JSON.parse(body.input?.[0]?.text ?? "{}") as { message?: string }
          const msg = (inner.message ?? "").toLowerCase()
          if (msg.includes("earlier") || msg.includes("last conversation")) {
            return new Response(
              JSON.stringify(makeDecisionJson({ ws: 0.01, dk: 0.04, kind: "prior_conversation" })),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (msg.includes("commits") || msg.includes("fix")) {
            return new Response(
              JSON.stringify(makeDecisionJson({ ws: 0.97, dk: 0.1, kind: "workspace_code" })),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          return new Response(
            JSON.stringify(makeDecisionJson({ ws: 0.01, dk: 0.02, kind: "direct_chat" })),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return origFetch(input, init)
      }) as typeof fetch

      try {
        const mockBackend = Layer.succeed(
          WorkerBackend,
          WorkerBackend.of({
            mode: "remote_sandbox",
            direct: {
              sendTask: (sessionId, req) =>
                Effect.sync(() => {
                  dispatched.push({
                    sessionId,
                    task: req.task,
                    bootSandbox: req.bootSandbox,
                    loadDesktopHosts: req.loadDesktopHosts,
                    recall: req.recall
                  })
                }),
              sendAnswer: () => Effect.void,
              sendSteer: () => Effect.void,
              sendStop: () => Effect.void
            },
            health: () =>
              Effect.succeed({
                mode: "remote_sandbox",
                controlPlaneOk: true,
                worker: { binary: "mock", source: "remote_sandbox", ready: true, label: "mock" }
              }),
            attach: () =>
              Effect.succeed({
                mode: "remote_sandbox",
                pid: null,
                sandboxId: "mock",
                bridgePersists: true,
                sendTask: (req) =>
                  Effect.sync(() => {
                    dispatched.push({
                      sessionId: req.session,
                      task: req.task,
                      bootSandbox: req.bootSandbox,
                      loadDesktopHosts: req.loadDesktopHosts,
                      recall: req.recall
                    })
                  }),
                sendAnswer: () => Effect.void,
                sendSteer: () => Effect.void,
                sendStop: () => Effect.void
              })
          })
        )

        const storeLayer = SessionEventStore.layerMemory
        const envLayer = EnvironmentStore.layerMemory
        const hubLayer = SessionHub.layer.pipe(
          Layer.provide(Layer.mergeAll(storeLayer, mockBackend, envLayer))
        )

        yield* Effect.gen(function*() {
          const store = yield* SessionEventStore
          const envStore = yield* EnvironmentStore
          const hub = yield* SessionHub
          const acct = "acct_decision_test"
          yield* envStore.upsert(acct, {
            id: "env_oa_repo",
            name: "OpenAgents Repo",
            repos: [{ slug: "OpenAgentsInc/openagents" }],
            isDefault: false
          })
          const ctx = {
            accountId: acct,
            accountKind: "person" as const,
            callbackUrl: "https://openagents.com/api/internal/sandbox/events"
          }

          // Seed a prior conversation so prior-conversation recall has real data to load
          yield* store.ensureConversation(acct, "conv-earlier-1", {
            title: "Tinygrad 4080 Benchmarks",
            workspace: "/workspace"
          })
          yield* store.appendEvent(acct, {
            conversation: "conv-earlier-1",
            turn: "trn_prev_1",
            event: { kind: "user_message", text: "Benchmark tinygrad on RTX 4080" },
            compute: "sandbox",
            model: "google/gemini-4-neon",
            costMsat: 0
          })
          yield* store.appendEvent(acct, {
            conversation: "conv-earlier-1",
            turn: "trn_prev_1",
            event: { kind: "completed", text: "Measured 68 TFLOPS FP16 GEMM on coderos-4080." },
            compute: "sandbox",
            model: "google/gemini-4-neon",
            costMsat: 0
          })

          // 1. Fresh chat with simple greeting -> bootSandbox: false, phase: Waiting for model…
          const snapHello = yield* hub.startTurn(
            "conv-chat-1",
            { task: "hello there!" },
            ctx
          )
          assert.strictEqual(snapHello.phase, "Waiting for model…")
          assert.strictEqual(snapHello.phaseDetail, "gemini-4-neon")
          assert.strictEqual(dispatched[0]!.bootSandbox, false)
          assert.strictEqual(dispatched[0]!.loadDesktopHosts, false)

          // 2. Follow-up Turn 2 in SAME chat asks to review commits -> lazy boot upgrades to bootSandbox: true!
          const snapCode = yield* hub.startTurn(
            "conv-chat-1",
            { task: "now review recent commits in openagents", environmentId: "env_oa_repo" },
            ctx
          )
          assert.strictEqual(snapCode.phase, "Starting sandbox…")
          assert.strictEqual(dispatched[1]!.bootSandbox, true)
          assert.strictEqual(dispatched[1]!.loadDesktopHosts, true)

          // 3. Brand-new chat asking about earlier conversation -> bootSandbox: false + loads prior convos into recall!
          const snapPrior = yield* hub.startTurn(
            "conv-prior-1",
            { task: "what did we talk about in my last conversation?" },
            ctx
          )
          assert.strictEqual(snapPrior.phase, "Recalling recent chats…")
          assert.strictEqual(dispatched[2]!.bootSandbox, false)
          assert.isTrue((dispatched[2]!.recall?.length ?? 0) > 0)
          assert.include(dispatched[2]!.recall![0]!.task, "Tinygrad 4080 Benchmarks")
          assert.include(dispatched[2]!.recall![0]!.task, "68 TFLOPS FP16 GEMM")
        }).pipe(Effect.provide(Layer.mergeAll(storeLayer, envLayer, hubLayer)))
      } finally {
        globalThis.fetch = origFetch
        if (origKey === undefined) delete process.env["OA_GEMINI_DECISIONS_KEY"]
        else process.env["OA_GEMINI_DECISIONS_KEY"] = origKey
      }
    }))

  it("includes project name/goal in decision request and oa-workspace CLI hydrates via loopback /local/workspace/boot", async () => {
    const req = buildSandboxBootDecisionRequest({
      message: "So no work has been done on any of those? Are you sure?",
      environmentRepos: ["OpenAgentsInc/openagents"],
      projectName: "Psionic",
      projectGoal: "Build Psionic compiler IR (#14153-#14166)",
      priorTurns: 1,
      recentExchange: {
        user: "tell me about the tinygrad comparisons and issues we did so far",
        assistant: "0 PRs tracked."
      }
    })
    const payload = JSON.parse(
      ((req["input"] as ReadonlyArray<{ text: string }>)[0]!).text
    ) as Record<string, unknown>
    assert.deepStrictEqual(payload["project"], {
      name: "Psionic",
      goal: "Build Psionic compiler IR (#14153-#14166)"
    })

    // Verify oa-workspace.cjs CLI transport & boot command
    const reqCjs = createRequire(import.meta.url)
    const oaWorkspace = reqCjs("../sandbox/oa-workspace.cjs") as {
      runCli: (
        argv: ReadonlyArray<string>,
        deps: {
          env: Record<string, string>
          stdout: (s: string) => void
          stderr: (s: string) => void
          fetchImpl: typeof fetch
        }
      ) => Promise<number>
    }
    const tmpAuth = path.join(os.tmpdir(), `oa-ws-test-${Date.now()}.json`)
    fs.writeFileSync(
      tmpAuth,
      JSON.stringify({ baseUrl: "http://127.0.0.1:8080", secret: "sess-secret-123" })
    )
    try {
      let calledUrl = ""
      let calledSecret = ""
      let calledBody: Record<string, unknown> = {}
      let out = ""
      let err = ""
      const code = await oaWorkspace.runCli(["boot", "--repo", "OpenAgentsInc/openagents"], {
        env: { OA_DESKTOP_AUTH_FILE: tmpAuth },
        stdout: (s) => {
          out += s
        },
        stderr: (s) => {
          err += s
        },
        fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
          calledUrl = String(url)
          calledSecret = String((init?.headers as Record<string, string>)["x-oa-session-secret"] || "")
          calledBody = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>
          return new Response(
            JSON.stringify({
              ok: true,
              cwd: "/workspace/s1",
              hydratedRepos: [
                {
                  dir: "openagents",
                  slug: "OpenAgentsInc/openagents",
                  branch: "main",
                  head: "abc1234 feat: psionic"
                }
              ],
              configuredRepos: [{ dir: "openagents", slug: "OpenAgentsInc/openagents", ref: "main" }],
              githubAuthenticated: true
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }) as typeof fetch
      })
      assert.strictEqual(code, 0)
      assert.strictEqual(err, "")
      assert.strictEqual(calledUrl, "http://127.0.0.1:8080/local/workspace/boot")
      assert.strictEqual(calledSecret, "sess-secret-123")
      assert.deepStrictEqual(calledBody, { repos: ["OpenAgentsInc/openagents"] })
      assert.include(out, "openagents/")
      assert.include(out, "GitHub CLI auth: authenticated")
    } finally {
      fs.rmSync(tmpAuth, { force: true })
    }
  })

  it("never blocks synchronously on git fetch when warm cache already has main or requested branch", () => {
    const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cache-sync-test-"))
    try {
      const headsDir = path.join(tmpCache, ".git", "refs", "heads")
      fs.mkdirSync(headsDir, { recursive: true })
      fs.writeFileSync(path.join(headsDir, "main"), "deadbeef\n")
      fs.writeFileSync(path.join(headsDir, "feat-cached"), "cafebabe\n")

      // Default `main` and already-cached non-default branches refresh in the background
      assert.strictEqual(shouldSyncCachedRepoSynchronously(tmpCache, "main"), false)
      assert.strictEqual(shouldSyncCachedRepoSynchronously(tmpCache, ""), false)
      assert.strictEqual(shouldSyncCachedRepoSynchronously(tmpCache, "feat-cached"), false)

      // Only an explicit non-default branch missing from local cache blocks synchronously
      assert.strictEqual(shouldSyncCachedRepoSynchronously(tmpCache, "feat-not-cached-yet"), true)
    } finally {
      fs.rmSync(tmpCache, { recursive: true, force: true })
    }
  })
})
