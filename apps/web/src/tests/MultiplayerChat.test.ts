import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"

describe("Multiplayer Chat Server Attribution & AI Speaker Context (#14335)", () => {
  it.effect("persists distinct user authors in team chats and passes speaker-attributed task, recall, and roster to worker", () =>
    Effect.gen(function*() {
      const dispatched: Array<{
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
})
