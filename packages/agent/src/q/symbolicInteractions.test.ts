// Firm reason: 6 (Approved packages/agent test suite verifying Agent Q QSymbolicStateLedger <-> Interaction synthesis, taint safety, epoch resolution, loopback HTTP, and MCP tools).
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  dispatchHostControlMcpTool,
  HOST_CONTROL_MCP_TOOLS,
  type HostControlMcpBackend
} from "../mcp/hostControlMcpTools.ts"
import {
  createLiveSymbolicSessionRuntime,
  persistSessionSymbolicLedger,
  resolveSessionSymbolicLedgerPath,
  syncSymbolicLedgerFromSession
} from "./liveSymbolicHarness.ts"
import {
  dispatchProgrammaticHttpRequest,
  type ProgrammaticControlHttpSurface
} from "./programmaticHttpRouter.ts"
import {
  applyInteractionResolutionToPersistedSession,
  synthesizeAgentQSessionInteraction
} from "./symbolicInteractions.ts"

const tempDirs: Array<string> = []
const makeTempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-agentq-ixn-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Agent Q QSymbolicStateLedger <-> OpenAgents Interaction Bridge", () => {
  it("enforces #authority dynamic session taint narrowing on outbound external channels", () => {
    const ledger = {
      goalContract: {
        verbatimPrompt: "Refactor webhook signature middleware",
        acceptanceChecks: ["pnpm test"]
      },
      compactionImmuneConstraints: [],
      confirmedInvariants: [],
      activeHypotheses: [
        { id: "h_ed25519", claim: "Verify Ed25519 headers first", distinguishingProbe: "check RFC" },
        { id: "h_hmac", claim: "Support legacy HMAC-SHA256 fallback" }
      ],
      falsifiedDeadEnds: [],
      subgoals: []
    }

    const cleanOut = synthesizeAgentQSessionInteraction({
      ledger,
      channel: "email",
      sessionTainted: false
    })
    expect(cleanOut.recommendedState).toBe("open")
    expect(cleanOut.heldForTaintConfirmation).toBe(false)
    expect(cleanOut.taintReason).toBeNull()

    const taintedHeld = synthesizeAgentQSessionInteraction({
      ledger,
      channel: "email",
      sessionTainted: true
    })
    expect(taintedHeld.recommendedState).toBe("draft")
    expect(taintedHeld.heldForTaintConfirmation).toBe(true)
    expect(taintedHeld.taintReason).toBe("tainted_session_narrowed_always_allow_to_ask")

    const taintedConfirmed = synthesizeAgentQSessionInteraction({
      ledger,
      channel: "email",
      sessionTainted: true,
      confirmTaintedSend: true
    })
    expect(taintedConfirmed.recommendedState).toBe("open")
    expect(taintedConfirmed.heldForTaintConfirmation).toBe(false)
  })

  it("unblocks competing hypotheses and schedules an Epoch boundary recompile on resolution", () => {
    const sessionsRoot = makeTempDir()
    const cwd = makeTempDir()
    const sessionId = "ses_q_test_01"

    const runtime = createLiveSymbolicSessionRuntime({
      sessionsRoot,
      sessionID: sessionId,
      cwd,
      initialPromptText: "Implement rate-limit storage",
      userSecurityConstraints: []
    })
    runtime.hypothesisTracker.addHypothesis("h_redis", "Use Redis token bucket")
    runtime.hypothesisTracker.addHypothesis("h_convex", "Use Convex durable window")
    runtime.ranDistinguishingProbeSinceHypotheses = false
    syncSymbolicLedgerFromSession({
      runtime,
      cwd,
      sessionsRoot,
      sessionID: sessionId,
      originalUserGoal: "Implement rate-limit storage",
      latestUserTurnText: "Implement rate-limit storage",
      userSecurityConstraints: [],
      trackedFiles: [],
      trackedCmds: [],
      seq: 2
    })

    // Before stakeholder resolution: 2 competing hypotheses block production source mutation
    expect(
      runtime.hypothesisTracker.checkActionAdmissible({
        approachSignature: "edit:src/rateLimit.ts",
        isProductionSourceMutation: true,
        ranDistinguishingProbe: runtime.ranDistinguishingProbeSinceHypotheses
      }).allowed
    ).toBe(false)

    const synthesized = synthesizeAgentQSessionInteraction({
      ledger: runtime.ledger,
      channel: "slack"
    })
    expect(synthesized.draft.choices).toHaveLength(2)

    const resolved = applyInteractionResolutionToPersistedSession({
      sessionsRoot,
      sessionId,
      runtime,
      interaction: {
        interactionId: "ixn_q_01",
        title: synthesized.draft.title,
        prompt: synthesized.draft.prompt,
        choices: synthesized.draft.choices
      },
      resolution: {
        channel: "slack",
        respondentLabel: "architect@example.org",
        choiceId: "hyp_h_convex",
        choiceLabel: "Use Convex durable window",
        freeformText: "Keep burst cap at 60 req/min"
      }
    })

    expect(resolved.resolvedHypothesisId).toBe("h_convex")
    expect(runtime.pendingEpochBoundaryReason).toBe("subgoal_locked")
    expect(
      runtime.hypothesisTracker.checkActionAdmissible({
        approachSignature: "edit:src/rateLimit.ts",
        isProductionSourceMutation: true,
        ranDistinguishingProbe: runtime.ranDistinguishingProbeSinceHypotheses
      }).allowed
    ).toBe(true)
    expect(resolved.epochLedgerXml).toContain("interaction:ixn_q_01")
    expect(resolved.epochLedgerXml).toContain("Keep burst cap at 60 req/min")
  })

  it("merges disk-persisted interaction constraints into an existing runtime on next turn sync", () => {
    const sessionsRoot = makeTempDir()
    const cwd = makeTempDir()
    const sessionId = "ses_q_disk_sync"

    const runtime = createLiveSymbolicSessionRuntime({
      sessionsRoot,
      sessionID: sessionId,
      cwd,
      initialPromptText: "Ship API pagination",
      userSecurityConstraints: []
    })

    // Simulate out-of-band webhook writing resolution to disk while session was idle
    const ledgerPath = resolveSessionSymbolicLedgerPath(sessionsRoot, sessionId)
    persistSessionSymbolicLedger(ledgerPath, {
      ...runtime.ledger,
      compactionImmuneConstraints: [
        ...runtime.ledger.compactionImmuneConstraints,
        {
          scopePath: "interaction:ixn_disk_9",
          rule: "[Decision ixn_disk_9 by lead@example.org via email] Use opaque cursor pagination"
        }
      ]
    })

    const synced = syncSymbolicLedgerFromSession({
      runtime,
      cwd,
      sessionsRoot,
      sessionID: sessionId,
      originalUserGoal: "Ship API pagination",
      latestUserTurnText: "Continue",
      userSecurityConstraints: [],
      trackedFiles: [],
      trackedCmds: [],
      seq: 3
    })

    expect(runtime.pendingEpochBoundaryReason).toBe("subgoal_locked")
    expect(
      synced.compactionImmuneConstraints.some((c) => c.scopePath === "interaction:ixn_disk_9")
    ).toBe(true)
  })

  it("serves loopback HTTP /v1/agent-q/sessions/:id/interactions/* and Host Control MCP tools", async () => {
    let resolvedCalledWith: unknown = null
    const surface: ProgrammaticControlHttpSurface = {
      getStatus: () => ({
        ok: true,
        pid: process.pid,
        hostMode: "headless",
        mode: "local" as const,
        activeCwd: "/tmp",
        selectedModel: "agent-q/agent-q-local",
        activeConversationId: "conv_1",
        activeSessionId: "ses_1",
        turnActive: false,
        sessionCount: 1,
        engineDiagnostics: {} as never,
        harness: {} as never
      }),
      listModels: async () => [],
      uiControl: async () => ({ ok: true }),
      listSessions: () => [],
      createSession: () => ({
        id: "conv_1",
        sessionId: "ses_1",
        origin: "programmatic",
        model: "agent-q/agent-q-local",
        cwd: "/tmp",
        title: "Test",
        status: "idle",
        messageCount: 0,
        createdAtMs: 1,
        updatedAtMs: 1
      }),
      getSession: () => null,
      getLedger: () => ({
        sessionId: "ses_1",
        conversationId: "conv_1",
        ledgerPath: null,
        ledger: null,
        epochLedgerXml: null
      }),
      subscribeSessionEvents: () => () => undefined,
      runTurn: async () => ({}) as never,
      steer: async () => ({ ok: true, conversationId: "conv_1" }),
      interrupt: async () => ({ ok: true, conversationId: "conv_1" }),
      replyPermission: async () => true,
      replyQuestion: async () => true,
      synthesizeInteraction: (input) =>
        synthesizeAgentQSessionInteraction({
          guidance: input.guidance ?? "Choose rollout mode: canary or full",
          channel: input.channel ?? "email"
        }),
      resolveInteraction: async (input) => {
        resolvedCalledWith = input
        return {
          ok: true,
          appliedRule: `[Decision ${input.interaction.interactionId}]`,
          resumed: Boolean(input.resumeNow)
        }
      }
    }

    const server = http.createServer((req, res) => {
      void dispatchProgrammaticHttpRequest(surface, req, res).then((handled) => {
        if (!handled && !res.writableEnded) {
          res.writeHead(404).end()
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}`

    try {
      const synthRes = await fetch(
        `${baseUrl}/v1/agent-q/sessions/conv_1/interactions/synthesize`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            guidance: "Should we prefer canary or blue-green?",
            channel: "email"
          })
        }
      )
      expect(synthRes.status).toBe(200)
      const synthJson = (await synthRes.json()) as {
        ok: boolean
        draft: { choices: Array<{ label: string }> }
      }
      expect(synthJson.ok).toBe(true)
      expect(synthJson.draft.choices.length).toBeGreaterThanOrEqual(2)

      const resolveRes = await fetch(
        `${baseUrl}/v1/agent-q/sessions/conv_1/interactions/resolve`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            interaction: {
              interactionId: "ixn_loop_1",
              title: "Rollout mode",
              prompt: "Should we prefer canary or blue-green?",
              choices: [{ id: "opt_1", label: "Canary" }]
            },
            resolution: {
              channel: "email",
              respondentLabel: "ops@example.org",
              choiceId: "opt_1",
              choiceLabel: "Canary"
            },
            resumeNow: true
          })
        }
      )
      expect(resolveRes.status).toBe(200)
      const resolveJson = (await resolveRes.json()) as { ok: boolean; resumed: boolean }
      expect(resolveJson).toEqual({
        ok: true,
        appliedRule: "[Decision ixn_loop_1]",
        resumed: true
      })
      expect(resolvedCalledWith).toBeTruthy()
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }

    // Verify Host Control MCP tool specs & dispatch
    expect(
      HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "SynthesizeSessionInteraction")
    ).toBe(true)
    expect(
      HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "ResolveSessionInteraction")
    ).toBe(true)

    const mockBackend = {
      synthesizeSessionInteraction: async (input: { guidance?: string | undefined }) => ({
        ok: true,
        title: input.guidance ?? "Default"
      }),
      resolveSessionInteraction: async (input: { interactionId: string }) => ({
        ok: true,
        interactionId: input.interactionId
      })
    } as unknown as HostControlMcpBackend

    const mcpSynth = await dispatchHostControlMcpTool(
      mockBackend,
      "SynthesizeSessionInteraction",
      { sessionId: "ses_1", guidance: "Confirm DB index" },
      "/tmp"
    )
    expect(mcpSynth).toEqual({ ok: true, title: "Confirm DB index" })

    const mcpResolve = await dispatchHostControlMcpTool(
      mockBackend,
      "ResolveSessionInteraction",
      {
        sessionId: "ses_1",
        interactionId: "ixn_mcp_1",
        title: "Confirm DB index",
        prompt: "Add composite index?",
        channel: "slack",
        respondentLabel: "dba@example.org",
        choiceLabel: "Approve"
      },
      "/tmp"
    )
    expect(mcpResolve).toEqual({ ok: true, interactionId: "ixn_mcp_1" })
  })
})
