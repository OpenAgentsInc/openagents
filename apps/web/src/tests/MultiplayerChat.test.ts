import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub, SessionHubError } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"

const getFreePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })

const waitForBridgeReady = async (
  baseUrl: string,
  token: string,
  timeoutMs = 15_000
): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  // arch-allow-timer: real child-process HTTP server startup readiness probe
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/health`, {
        headers: { "x-oa-sandbox-token": token }
      })
      if (res.status === 200) return
    } catch {
      // still booting
    }
    // arch-allow-timer: bounded 100ms backoff while waiting for real HTTP child process to bind
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`Sandbox bridge failed to start within ${timeoutMs}ms`)
}

describe("Multiplayer Chat Server Attribution & AI Speaker Context (#14335)", () => {
  it.effect("persists distinct user authors in team chats and passes speaker-attributed task, recall, roster, and canonical owner accountId to worker", () =>
    Effect.gen(function*() {
      const dispatched: Array<{
        readonly accountId?: string | undefined
        readonly task: string
        readonly pinned?: string | undefined
        readonly recall?: ReadonlyArray<{ readonly task: string; readonly reply: string }> | undefined
      }> = []

      const mockBackend = Layer.succeed(
        WorkerBackend,
        WorkerBackend.of({
          mode: "remote_sandbox",
          direct: {
            sendTask: (_sessionId, req) =>
              Effect.sync(() => {
                dispatched.push({
                  accountId: req.accountId,
                  task: req.task,
                  pinned: req.pinned,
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
                    accountId: req.accountId,
                    task: req.task,
                    pinned: req.pinned,
                    recall: req.recall
                  })
                }),
              sendAnswer: () => Effect.void,
              sendSteer: () => Effect.void,
              sendStop: () => Effect.void,
              kill: () => Effect.void
            })
        })
      )

      const envLayer = EnvironmentStore.layerMemory
      const storeLayer = SessionEventStore.layerMemory
      const hubLayer = SessionHub.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(storeLayer, mockBackend, envLayer))
      )

      yield* Effect.gen(function*() {
        const store = yield* SessionEventStore
        const hub = yield* SessionHub

        const conv = yield* store.createConversation("wos_chris", {
          title: "SPLICEBOTS Worlds",
          teamId: "team_graphene_grotto",
          isShared: true
        })

        // Turn 1: Christopher David speaks
        const snap1 = yield* hub.startTurn(
          conv.id,
          { task: "Give us the top 3 architecture questions.", model: "google/gemini-4-neon" },
          {
            accountId: "wos_chris",
            accountKind: "person",
            label: "Christopher David",
            email: "chris@openagents.com"
          }
        )
        assert.strictEqual(snap1.messages[0]!.text, "Give us the top 3 architecture questions.")
        assert.deepStrictEqual(snap1.messages[0]!.author, {
          accountId: "wos_chris",
          name: "Christopher David",
          email: "chris@openagents.com"
        })
        assert.strictEqual(dispatched.length, 1)
        assert.include(dispatched[0]!.task, "[Speaker: Christopher David <chris@openagents.com>]")
        assert.include(dispatched[0]!.pinned ?? "", "## Multiplayer Conversation")
        assert.include(dispatched[0]!.pinned ?? "", "Current speaker: Christopher David")

        // Now create a second shared conversation with Turn 1 already persisted in Convex/store
        // (simulating cold hydration when Kiki joins and replies to Christopher David's turn)
        const conv2 = yield* store.createConversation("wos_chris", {
          title: "SPLICEBOTS Worlds Continuation",
          teamId: "team_graphene_grotto",
          isShared: true
        })
        const t1Events = yield* store.listEvents("wos_chris", conv.id)
        const chrisUserEv = t1Events[0]!
        yield* store.appendEvent("wos_chris", {
          conversation: conv2.id,
          turn: "turn_1",
          event: {
            kind: "user_message",
            text: chrisUserEv.text,
            toolName: chrisUserEv.toolName,
            toolArgs: chrisUserEv.toolArgs
          },
          compute: "sandbox",
          model: "google/gemini-4-neon"
        })
        yield* store.appendEvent("wos_chris", {
          conversation: conv2.id,
          turn: "turn_1",
          event: { kind: "started", text: "" },
          compute: "sandbox",
          model: "google/gemini-4-neon"
        })
        yield* store.appendEvent("wos_chris", {
          conversation: conv2.id,
          turn: "turn_1",
          event: { kind: "text_delta", text: "Question 1: What should players own?" },
          compute: "sandbox",
          model: "google/gemini-4-neon"
        })
        yield* store.appendEvent("wos_chris", {
          conversation: conv2.id,
          turn: "turn_1",
          event: { kind: "completed", text: "", stopReason: "end_turn" },
          compute: "sandbox",
          model: "google/gemini-4-neon"
        })

        // Turn 2: Kiki replies in the same shared thread
        const snap2 = yield* hub.startTurn(
          conv2.id,
          { task: "Players should own their world files offline.", model: "google/gemini-4-neon" },
          {
            accountId: "wos_kiki",
            accountKind: "person",
            label: "Kiki",
            email: "kiki@splicebots.dev"
          }
        )
        const kikiMsg = snap2.messages[snap2.messages.length - 1]!
        assert.strictEqual(kikiMsg.text, "Players should own their world files offline.")
        assert.deepStrictEqual(kikiMsg.author, {
          accountId: "wos_kiki",
          name: "Kiki",
          email: "kiki@splicebots.dev"
        })
        assert.strictEqual(dispatched.length, 2)
        // Sandbox isolation owner MUST remain the conversation owner (`wos_chris`),
        // even while speaker attribution identifies Kiki (`wos_kiki`).
        assert.strictEqual(dispatched[0]!.accountId, "wos_chris")
        assert.strictEqual(dispatched[1]!.accountId, "wos_chris")
        assert.include(dispatched[1]!.task, "[Speaker: Kiki <kiki@splicebots.dev>]")
        assert.include(dispatched[1]!.pinned ?? "", "Christopher David (chris@openagents.com)")
        assert.include(dispatched[1]!.pinned ?? "", "Kiki (kiki@splicebots.dev)")
        assert.include(dispatched[1]!.pinned ?? "", "Current speaker: Kiki")
        assert.deepStrictEqual(dispatched[1]!.recall, [
          {
            task: "[Christopher David]: Give us the top 3 architecture questions.",
            reply: "Question 1: What should players own?"
          }
        ])
      }).pipe(Effect.provide(hubLayer))
    })
  )

  it("allows authorized team writers to run turns/steer/approve/stop against live sandbox bridge without 403 tenant conflict while blocking viewers, outsiders, and read-only links", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "oa-multiplayer-bridge-"))
    const wsRoot = path.join(root, "workspace")
    const homesRoot = path.join(root, "homes")
    const tmpRoot = path.join(root, "tmp")
    const metaRoot = path.join(root, "meta")
    const fakeWorkerPath = path.join(root, "fake-oa-worker.mjs")
    fs.writeFileSync(
      fakeWorkerPath,
      [
        `#!${process.execPath}`,
        'process.stdout.write(JSON.stringify({ kind: "ready" }) + "\\n");',
        'let buf = "";',
        'process.stdin.setEncoding("utf8");',
        'process.stdin.on("data", (chunk) => {',
        '  buf += chunk;',
        '  let nl = buf.indexOf("\\n");',
        '  while (nl !== -1) {',
        '    const line = buf.slice(0, nl).trim();',
        '    buf = buf.slice(nl + 1);',
        '    if (line.length > 0) {',
        '      try {',
        '        const msg = JSON.parse(line);',
        '        if (msg.kind === "task") {',
        '          process.stdout.write(JSON.stringify({ kind: "turn", text: msg.task || "" }) + "\\n");',
        '          process.stdout.write(JSON.stringify({ kind: "reply", text: "ok" }) + "\\n");',
        '          process.stdout.write(JSON.stringify({ kind: "ended", ending: "finished", text: "ok" }) + "\\n");',
        '        }',
        '      } catch {}',
        '    }',
        '    nl = buf.indexOf("\\n");',
        '  }',
        '});'
      ].join("\n"),
      { mode: 0o755 }
    )

    const token = "test-multiplayer-bridge-secret-123456"
    const port = await getFreePort()
    const baseUrl = `http://127.0.0.1:${port}`
    const bridgeScript = path.resolve(import.meta.dirname, "../sandbox/bridge-server.ts")

    let child: ChildProcessWithoutNullStreams | null = null
    try {
      child = spawn(process.execPath, ["--experimental-strip-types", bridgeScript], {
        env: {
          ...process.env,
          PORT: String(port),
          OA_SANDBOX_BRIDGE_HOST: "127.0.0.1",
          OA_SANDBOX_BRIDGE_TOKEN: token,
          OA_SANDBOX_WORKSPACE: wsRoot,
          OA_SANDBOX_HOMES_ROOT: homesRoot,
          OA_SANDBOX_TMP_ROOT: tmpRoot,
          OA_SANDBOX_META_ROOT: metaRoot,
          OA_WORKER_BIN: fakeWorkerPath,
          OA_DEFAULT_REPOS: "",
          CONVEX_URL: "",
          CONVEX_DEPLOY_KEY: ""
        },
        stdio: ["pipe", "pipe", "pipe"]
      })

      await waitForBridgeReady(baseUrl, token)

      const remoteBackend = WorkerBackend.makeRemote({ baseUrl, token })
      const backendLayer = Layer.succeed(WorkerBackend, remoteBackend)
      const teamLayer = TeamProjectStore.layerMemory
      const storeLayer = SessionEventStore.layerMemory
      const envLayer = EnvironmentStore.layerMemory
      const hubLayer = SessionHub.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(storeLayer, backendLayer, envLayer, teamLayer))
      )

      await Effect.runPromise(
        Effect.gen(function*() {
          const store = yield* SessionEventStore
          const teams = yield* TeamProjectStore
          const hub = yield* SessionHub

          const team = yield* teams.createTeam(
            "wos_chris",
            { name: "Graphene Grotto" },
            { email: "chris@openagents.com", displayName: "Christopher David" }
          )
          yield* teams.inviteMember(
            "wos_chris",
            team.id,
            { email: "kikidesignsfun@gmail.com", role: "member" },
            { accountId: "wos_kiki", displayName: "Kiki" }
          )
          yield* teams.inviteMember(
            "wos_chris",
            team.id,
            { email: "viewer@openagents.com", role: "viewer" },
            { accountId: "wos_viewer", displayName: "Read Only Viewer" }
          )

          // Scenario A: Chris creates & binds the shared team session on the live sandbox bridge,
          // then Kiki (authorized team writer) replies from iOS/Web.
          const convA = yield* store.createConversation("wos_chris", {
            title: "Graphene Grotto Drive & Emails",
            teamId: team.id,
            isShared: true
          })

          // Chris runs Turn 1 (binds sandbox sessionIsolation immutably to wos_chris)
          yield* hub.startTurn(
            convA.id,
            { task: "Kick off the email handoff work.", model: "google/gemini-4-neon", repos: [] },
            {
              accountId: "wos_chris",
              accountKind: "person",
              label: "Christopher David",
              email: "chris@openagents.com",
              callbackUrl: "http://127.0.0.1:1/api/internal/sandbox/events"
            }
          )

          // Kiki replies in the SAME shared conversation — must succeed (no 403 tenant conflict!)
          const kikiSnap = yield* hub.startTurn(
            convA.id,
            {
              task: "Please update the email tech request doc in the Graphene Grotto drive folder.",
              model: "google/gemini-4-neon",
              repos: []
            },
            {
              accountId: "wos_kiki",
              accountKind: "person",
              label: "Kiki",
              email: "kikidesignsfun@gmail.com",
              callbackUrl: "http://127.0.0.1:1/api/internal/sandbox/events"
            }
          )
          const kikiMsg = kikiSnap.messages[kikiSnap.messages.length - 1]!
          assert.strictEqual(kikiMsg.author?.accountId, "wos_kiki")
          assert.strictEqual(kikiSnap.lastError, null)

          // Kiki can also steer, approve, and stop on the shared session using canonical owner header
          yield* hub.steer(
            convA.id,
            { steer: "Also link the V1 slice doc.", turn: kikiSnap.activeTurn },
            {
              accountId: "wos_kiki",
              accountKind: "person",
              label: "Kiki",
              email: "kikidesignsfun@gmail.com"
            }
          )
          yield* hub.approve(
            convA.id,
            { answer: true, ticket: 1 },
            { accountId: "wos_kiki", accountKind: "person" }
          )
          yield* hub.stop(convA.id, { interrupt: false }, { accountId: "wos_kiki", accountKind: "person" })

          // Scenario B (reverse order): Kiki sends the VERY FIRST direct turn on Chris's shared
          // conversation before any /stream attached; sandbox MUST bind to canonical owner `wos_chris`
          // so Chris's subsequent /stream & turn never hit 403.
          const convB = yield* store.createConversation("wos_chris", {
            title: "Graphene Grotto Worlds",
            teamId: team.id,
            isShared: true
          })
          yield* hub.startTurn(
            convB.id,
            { task: "Start worlds architecture discussion.", model: "google/gemini-4-neon", repos: [] },
            {
              accountId: "wos_kiki",
              accountKind: "person",
              label: "Kiki",
              email: "kikidesignsfun@gmail.com",
              callbackUrl: "http://127.0.0.1:1/api/internal/sandbox/events"
            }
          )
          // Owner Chris now opens GET /stream directly and sends a turn — both must succeed!
          const ownerStream = yield* Effect.promise(() =>
            fetch(`${baseUrl}/sessions/${convB.id}/stream`, {
              headers: {
                "x-oa-sandbox-token": token,
                "x-oa-account-id": "wos_chris"
              }
            })
          )
          assert.strictEqual(ownerStream.status, 200)
          yield* Effect.promise(() => ownerStream.body?.cancel().catch(() => undefined) ?? Promise.resolve())

          yield* hub.startTurn(
            convB.id,
            { task: "Adding follow-up notes from Chris.", model: "google/gemini-4-neon", repos: [] },
            {
              accountId: "wos_chris",
              accountKind: "person",
              label: "Christopher David",
              email: "chris@openagents.com",
              callbackUrl: "http://127.0.0.1:1/api/internal/sandbox/events"
            }
          )

          // Scenario B2: Project-scoped team conversation (teamId inherited via projectId,
          // and attached worker stream already open on the session).
          const project = yield* teams.upsertProject("wos_chris", {
            teamId: team.id,
            name: "Graphene Grotto",
            slug: "graphene-grotto"
          })
          const convProj = yield* store.createConversation("wos_chris", {
            title: "Project Thread Without Explicit teamId",
            projectId: project.id,
            isShared: true
          })
          // Chris starts a turn WITHOUT callbackUrl so SessionHub attaches a live /stream worker
          yield* hub.startTurn(
            convProj.id,
            { task: "Initial project thread prompt.", model: "google/gemini-4-neon", repos: [] },
            {
              accountId: "wos_chris",
              accountKind: "person",
              label: "Christopher David",
              email: "chris@openagents.com"
            }
          )
          // Kiki replies through the SAME attached worker stream — must succeed without 403!
          const projReply = yield* hub.startTurn(
            convProj.id,
            { task: "Kiki follow-up on project thread.", model: "google/gemini-4-neon", repos: [] },
            {
              accountId: "wos_kiki",
              accountKind: "person",
              label: "Kiki",
              email: "kikidesignsfun@gmail.com"
            }
          )
          assert.strictEqual(projReply.lastError, null)
          const lastProjUserMsg = [...projReply.messages]
            .reverse()
            .find((m) => m.role === "user")
          assert.strictEqual(lastProjUserMsg?.author?.accountId, "wos_kiki")
          assert.strictEqual(lastProjUserMsg?.text, "Kiki follow-up on project thread.")

          // Scenario C: Team viewer, outsider, and read-only `isShared` link visitor MUST be blocked with 403
          const viewerTurn = yield* hub
            .startTurn(
              convA.id,
              { task: "viewer should not run tools", model: "google/gemini-4-neon" },
              { accountId: "wos_viewer", accountKind: "person", label: "Viewer" }
            )
            .pipe(Effect.result)
          assert.strictEqual(viewerTurn._tag, "Failure")
          if (viewerTurn._tag === "Failure") {
            assert.instanceOf(viewerTurn.failure, SessionHubError)
            assert.strictEqual(viewerTurn.failure.status, 403)
          }

          const viewerSteer = yield* hub
            .steer(
              convA.id,
              { steer: "viewer steer", turn: 1 },
              { accountId: "wos_viewer", accountKind: "person" }
            )
            .pipe(Effect.result)
          assert.strictEqual(viewerSteer._tag, "Failure")
          if (viewerSteer._tag === "Failure") {
            assert.strictEqual(viewerSteer.failure.status, 403)
          }

          const viewerQueue = yield* hub
            .enqueueTurn(
              convA.id,
              { task: "viewer queue" },
              { accountId: "wos_viewer", accountKind: "person" }
            )
            .pipe(Effect.result)
          assert.strictEqual(viewerQueue._tag, "Failure")
          if (viewerQueue._tag === "Failure") {
            assert.strictEqual(viewerQueue.failure.status, 403)
          }

          const outsiderTurn = yield* hub
            .startTurn(
              convA.id,
              { task: "outsider hijack attempt", model: "google/gemini-4-neon" },
              { accountId: "wos_outsider", accountKind: "person" }
            )
            .pipe(Effect.result)
          assert.strictEqual(outsiderTurn._tag, "Failure")
          if (outsiderTurn._tag === "Failure") {
            assert.strictEqual(outsiderTurn.failure.status, 403)
          }

          // Read-only `isShared: true` conversation with NO teamId: teammate cannot write
          const readOnlyShared = yield* store.createConversation("wos_chris", {
            title: "Public Read-Only Share Link",
            isShared: true
          })
          const readOnlyWrite = yield* hub
            .startTurn(
              readOnlyShared.id,
              { task: "attempt write on read-only share", model: "google/gemini-4-neon" },
              { accountId: "wos_kiki", accountKind: "person" }
            )
            .pipe(Effect.result)
          assert.strictEqual(readOnlyWrite._tag, "Failure")
          if (readOnlyWrite._tag === "Failure") {
            assert.strictEqual(readOnlyWrite.failure.status, 403)
          }

          // Scenario D: Direct bridge error body JSON is unwrapped cleanly (never raw `{"error":"..."}`)
          const spoofRes = yield* remoteBackend.direct!
            .sendTask(convA.id, {
              session: convA.id,
              cwd: "/workspace",
              task: "spoof direct bridge request",
              accountId: "wos_outsider"
            })
            .pipe(Effect.result)
          assert.strictEqual(spoofRes._tag, "Failure")
          if (spoofRes._tag === "Failure") {
            assert.strictEqual(spoofRes.failure.status, 403)
            assert.strictEqual(spoofRes.failure.message, "Session belongs to a different account")
          }
        }).pipe(Effect.provide(hubLayer))
      )
    } finally {
      if (child && child.exitCode === null && !child.killed) {
        child.kill("SIGKILL")
      }
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 30_000)
})
