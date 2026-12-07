// Firm reason: 6 (Desktop main Vitest suite verifying ProInteractionResumeBridge SessionStart hydration, auto-inject resume, and one-click confirm-and-feed, #14383).
import { describe, expect, it } from "vitest"
import type { DesktopAuthSession } from "./auth.ts"
import { ProInteractionResumeBridge } from "./mcp/proInteractionResumeBridge.ts"

describe("ProInteractionResumeBridge (#14383)", () => {
  it("hydrates SessionStart context, auto-injects resolved auto-mode Interactions, and confirms pending replies in one call", async () => {
    const injectedTurns: Array<{
      conversationId: string
      cwd: string
      prompt: string
      constraintRule: string
    }> = []
    const ideEvents: Array<Record<string, unknown>> = []
    const ackedCalls: Array<{ interactionId: string; body: Record<string, unknown> }> = []

    const fakeSession: DesktopAuthSession = {
      origin: "http://desktop-pro.local",
      accountId: "acct_desktop_1",
      email: "dev@openagents.com",
      label: "Desktop Dev",
      accessToken: "tok_desktop_test",
      refreshToken: "ref_desktop_test",
      expiresAtMs: Date.now() + 3_600_000
    }

    const fetchImpl: typeof fetch = async (input, init) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      const url = new URL(rawUrl)

      if (url.pathname === "/api/context/session-start") {
        return new Response(
          JSON.stringify({
            matchedProject: { id: "proj_desk_1", name: "Core App", slug: "core-app", teamId: "team_1", githubRepo: "org/core-app" },
            userFacts: [{ key: "style", value: "Monochrome semantic tokens only" }],
            projectFacts: [{ key: "db", value: "Use Confect specs" }],
            teamFacts: [],
            renderedContextMarkdown: "## OpenAgents Pro Session Context\n- **style**: Monochrome semantic tokens only",
            resumeQueue: { items: [], autoInjectCount: 0, confirmReadyCount: 0 }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }

      if (url.pathname === "/api/interactions/resume-queue") {
        return new Response(
          JSON.stringify({
            autoInjectCount: 1,
            confirmReadyCount: 1,
            items: [
              {
                deliveryMode: "auto_inject",
                respondentLabel: "lead@example.com",
                resumePrompt: "Decision received from lead@example.com: Use standard webhook signature.",
                appliedConstraintRule: "[Decision ixn_auto_1] Use standard webhook signature",
                interaction: {
                  interactionId: "ixn_auto_1",
                  accountId: "acct_desktop_1",
                  projectId: "proj_desk_1",
                  targetKind: "conversation",
                  targetId: "conv_desk_auto",
                  kind: "question",
                  state: "resolved",
                  title: "Webhook auth",
                  prompt: "Which signature scheme?",
                  choices: [],
                  allowFreeform: true,
                  resumeMode: "auto",
                  localSessionBinding: {
                    harness: "openagents-desktop",
                    localSessionId: "conv_desk_auto",
                    cwd: "/work/core-app"
                  },
                  externalBindings: [],
                  hasPendingExternalReply: false,
                  createdMs: 1_000,
                  updatedMs: 2_000
                }
              },
              {
                deliveryMode: "confirm_ready",
                respondentLabel: "ops@example.com",
                resumePrompt: "Decision received from ops@example.com: Defer POS sync to phase 2.",
                appliedConstraintRule: "[Decision ixn_conf_1] Defer POS sync to phase 2",
                interaction: {
                  interactionId: "ixn_conf_1",
                  accountId: "acct_desktop_1",
                  projectId: "proj_desk_1",
                  targetKind: "conversation",
                  targetId: "conv_desk_confirm",
                  kind: "question",
                  state: "viewed",
                  title: "POS scope",
                  prompt: "Ship POS sync now or phase 2?",
                  choices: [],
                  allowFreeform: true,
                  resumeMode: "confirm",
                  localSessionBinding: {
                    harness: "openagents-desktop",
                    localSessionId: "conv_desk_confirm",
                    cwd: "/work/core-app"
                  },
                  externalBindings: [],
                  hasPendingExternalReply: true,
                  createdMs: 1_000,
                  updatedMs: 2_500
                }
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }

      const ackMatch = /^\/api\/interactions\/([^/]+)\/ack-resume$/.exec(url.pathname)
      if (ackMatch?.[1]) {
        const id = decodeURIComponent(ackMatch[1])
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
        ackedCalls.push({ interactionId: id, body })
        return new Response(
          JSON.stringify({
            ackedAtMs: 3_000,
            resumePrompt: `Confirmed resume for ${id}: Defer POS sync to phase 2.`,
            appliedConstraintRule: `[Decision ${id}] Defer POS sync to phase 2`,
            interaction: {
              interactionId: id,
              localSessionBinding: {
                harness: "openagents-desktop",
                localSessionId: id === "ixn_auto_1" ? "conv_desk_auto" : "conv_desk_confirm",
                cwd: "/work/core-app",
                resumeAckedAtMs: 3_000
              }
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }

      return new Response(JSON.stringify({ error: "Not found" }), { status: 404 })
    }

    const bridge = new ProInteractionResumeBridge({
      getAuthSession: () => fakeSession,
      getActiveCwd: () => "/work/core-app",
      getActiveConversationId: () => "conv_desk_auto",
      injectPromptIntoSession: async (turn) => {
        injectedTurns.push(turn)
        return true
      },
      emitIdeEvent: (ev) => ideEvents.push(ev),
      fetchImpl
    })

    const hydrated = await bridge.hydrateSessionContext()
    expect(hydrated.ok).toBe(true)
    expect(hydrated.matchedProjectId).toBe("proj_desk_1")
    expect(hydrated.userFactCount).toBe(1)
    expect(hydrated.projectFactCount).toBe(1)
    expect(hydrated.renderedContextMarkdown).toContain("Monochrome semantic tokens")

    const synced = await bridge.syncResumeQueueOnce()
    expect(synced.ok).toBe(true)
    expect(synced.autoInjectedIds).toEqual(["ixn_auto_1"])
    expect(synced.confirmReadyItems).toHaveLength(1)
    expect(injectedTurns).toHaveLength(1)
    expect(injectedTurns[0]?.conversationId).toBe("conv_desk_auto")
    expect(ackedCalls).toEqual([{ interactionId: "ixn_auto_1", body: {} }])
    expect(ideEvents.some((e) => e["kind"] === "pro_interaction_confirm_ready")).toBe(true)

    const confirmed = await bridge.confirmAndFeedSession({ interactionId: "ixn_conf_1" })
    expect(confirmed.ok).toBe(true)
    expect(confirmed.injected).toBe(true)
    expect(injectedTurns).toHaveLength(2)
    expect(injectedTurns[1]?.conversationId).toBe("conv_desk_confirm")
    expect(ackedCalls[1]?.body["confirmPending"]).toBe(true)
    expect(
      ideEvents.some(
        (e) => e["kind"] === "pro_interaction_resumed" && e["interactionId"] === "ixn_conf_1"
      )
    ).toBe(true)
  })
})
