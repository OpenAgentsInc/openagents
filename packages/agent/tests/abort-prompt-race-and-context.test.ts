import { describe, expect, it } from "vitest"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import { ServerConnection } from "../src/client/index.ts"
import type { PsionicSessionDriver } from "../src/server/index.ts"
import {
  buildEngineAbortedTurnHistoryCommit,
  ZeratulTurnController,
  ZeratulWorkingMemory
} from "../src/psionic-engine/index.ts"

describe("Stop -> immediate prompt race & aborted-turn prior context", () => {
  it("SessionHost.promptSession awaits an already-aborting turn instead of throwing 409 SessionBusyError", async () => {
    const promptsReceived: Array<string> = []
    let turn1Started!: () => void
    const turn1StartedPromise = new Promise<void>((r) => {
      turn1Started = r
    })

    const slowAbortDriver: PsionicSessionDriver = {
      createSession: (ctx) =>
        Effect.succeed({
          getModel: () => ctx.request.model ?? "psionic/zeratul",
          getProvider: () => "psionic-local",
          getBaseUrl: () => "http://127.0.0.1:8093/v1",
          getPermissionMode: () => ctx.request.permissionMode ?? "bypassPermissions",
          runTurn: (turnInput) =>
            Effect.promise(async () => {
              promptsReceived.push(turnInput.prompt)
              if (turnInput.turnNumber === 1) {
                turn1Started()
                // Wait until aborted, then simulate slow local PQ4A prefill teardown (250ms)
                await new Promise<void>((resolve) => {
                  if (turnInput.signal.aborted) {
                    resolve()
                    return
                  }
                  turnInput.signal.addEventListener("abort", () => resolve(), { once: true })
                })
                await new Promise((r) => setTimeout(r, 250))
                return { text: "" }
              }
              return { text: `Handled: ${turnInput.prompt}` }
            })
        })
    }

    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const resolved = yield* ServerConnection.resolve({
            standalone: true,
            directory: process.cwd(),
            serverOptions: {
              version: "0.2.0-test",
              driver: slowAbortDriver
            }
          })
          const client = resolved.client
          const created = yield* client.createSession({ permissionMode: "bypassPermissions" })

          // Start Turn 1
          yield* client.prompt(created.id, {
            prompt: "First message that user stops immediately"
          })
          yield* Effect.promise(() => turn1StartedPromise)

          // Fire abort (slow 250ms unwind) AND concurrently send Turn 2 right away
          const abortFiber = yield* Effect.forkChild(
            client.abort(created.id, { stopSession: false })
          )
          // Small 30ms tick so abortSession marks abortingTurnDone and interrupts Turn 1
          yield* Effect.promise(() => new Promise((r) => setTimeout(r, 30)))

          const secondRes = yield* client.prompt(created.id, {
            prompt: "Second message immediately after Stop",
            wait: true
          })
          yield* Fiber.join(abortFiber)
          return secondRes
        })
      )
    )

    expect(result.accepted).toBe(true)
    expect(result.turnNumber).toBe(2)
    expect(promptsReceived).toEqual([
      "First message that user stops immediately",
      "Second message immediately after Stop"
    ])
  })

  it("buildEngineAbortedTurnHistoryCommit preserves pre-TTFT user prompt with interrupt note when requested", () => {
    const preserved = buildEngineAbortedTurnHistoryCommit({
      newHistoryEntries: [{ role: "user", content: "evaluate this run and write an audit file" }],
      partialText: "",
      includeUserInterruptNote: true
    })
    expect(preserved.committedMessages).toEqual([
      { role: "user", content: "evaluate this run and write an audit file" },
      { role: "assistant", content: "[Request interrupted by user]" }
    ])

    const defaultRollback = buildEngineAbortedTurnHistoryCommit({
      newHistoryEntries: [{ role: "user", content: "already aborted before start" }],
      partialText: ""
    })
    expect(defaultRollback.committedMessages).toEqual([])
  })

  it("ZeratulTurnController strips Fenix sandbox prefix and preserves long interrupted user instructions for follow-up 'go'", async () => {
    const longTask =
      "evaluate this terminal bench run of yours and find in your own code ways to improve it, make no changes except an audit file explaining what fixes the failures, commit and push to main"
    const wrappedPriorUser =
      "[Active Fenix Repo Sandbox: OpenAgentsInc/openagents (main @ de4872eca3, 5508 files, materialized cwd: /Users/christopherdavid/.openagents/desktop/workspaces/openagentsinc_openagents/materialized, CoW overlay: 0M 1A 0D)]\n\nUser request: " +
      longTask
    const wrappedGo =
      "[Active Fenix Repo Sandbox: OpenAgentsInc/openagents (main @ de4872eca3, 5508 files, materialized cwd: /Users/christopherdavid/.openagents/desktop/workspaces/openagentsinc_openagents/materialized, CoW overlay: 0M 1A 0D)]\n\nUser request: go"

    const memory = new ZeratulWorkingMemory()
    const controller = new ZeratulTurnController({
      sessionId: "ses_test_prior_ctx",
      turnId: "ses_test_prior_ctx:turn_3",
      turnNumber: 3,
      cwd: process.cwd(),
      prompt: wrappedGo,
      memory,
      autoBootZealot: false
    })

    const prepared = await Effect.runPromise(
      controller.prepareRoundEffect({
        roundIndex: 0,
        baseSystemInstruction: "You are Zeratul.",
        availableTools: [],
        appendEquivalentMessages: [
          { role: "user", content: wrappedPriorUser },
          { role: "assistant", content: "[Request interrupted by user]" },
          { role: "user", content: wrappedGo }
        ]
      })
    )

    const userContextMsg = prepared.compiled.messages.find((m) => m.role === "user")?.content ?? ""
    expect(userContextMsg).toContain("PriorSessionContext:")
    expect(userContextMsg).toContain("make no changes except an audit file")
    expect(userContextMsg).toContain("[Request interrupted by user]")
    expect(userContextMsg).not.toContain("PriorSessionContext: User: [Active Fenix Repo Sandbox:")
  })
})
