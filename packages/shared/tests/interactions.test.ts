// Firm reason: 6 (Approved packages/shared unit test suite for OpenAgents Protocol v1 Interaction primitives).
import { describe, expect, it } from "vitest"
import {
  applyInteractionResolutionToSymbolicLedger,
  formatInteractionResumePrompt,
  parseInboundInteractionReply,
  parseInteractionSlashCommand,
  redactInteractionSecrets,
  renderInteractionEmailDigest,
  renderInteractionSlackPayload,
  synthesizeInteractionFromSymbolicLedger,
  type SymbolicLedgerSnapshotInput
} from "../src/interactions.ts"
import {
  hashInteractionReplyToken,
  mintInteractionReplyToken,
  verifyInteractionReplyToken
} from "../src/node/interaction-tokens.ts"

describe("OpenAgents Protocol v1 Interaction Primitives (@openagentsinc/shared)", () => {
  it("parses /ask, /email, and /slack slash commands with recipients and flags", () => {
    const emailCmd = parseInteractionSlashCommand(
      `/email stakeholder@example.org --subject "Schema migration" Should we use lazy backfill or dual-write?`
    )
    expect(emailCmd).toEqual({
      command: "email",
      channel: "email",
      recipientRef: "stakeholder@example.org",
      subject: "Schema migration",
      guidance: "Should we use lazy backfill or dual-write?",
      resumeMode: "confirm",
      confirmTaintedSend: false
    })

    const slackAutoCmd = parseInteractionSlashCommand(
      `/slack #platform-eng --auto --confirm-taint\n1. Ship v1 behind read-only view (recommended)\n2. Defer until next sprint`
    )
    expect(slackAutoCmd).toEqual({
      command: "slack",
      channel: "slack",
      recipientRef: "#platform-eng",
      guidance: "1. Ship v1 behind read-only view (recommended)\n2. Defer until next sprint",
      resumeMode: "auto",
      confirmTaintedSend: true
    })

    const askCmd = parseInteractionSlashCommand("/ask @lead Confirm rate limit window?")
    expect(askCmd).toEqual({
      command: "ask",
      channel: "in_app",
      recipientRef: "@lead",
      guidance: "Confirm rate limit window?",
      resumeMode: "auto",
      confirmTaintedSend: false
    })

    expect(parseInteractionSlashCommand("/plan refactor auth")).toBeNull()
  })

  it("synthesizes pointed choices and redacted supporting context from QSymbolicStateLedger", () => {
    const sampleLedger: SymbolicLedgerSnapshotInput = {
      goalContract: {
        verbatimPrompt:
          "Migrate session token store using postgres://admin:supersecretpw@db.internal:5432/app",
        acceptanceChecks: ["pnpm test"]
      },
      compactionImmuneConstraints: [],
      confirmedInvariants: [
        {
          id: "inv_1",
          fact: "Existing sessions use Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.secretpayload",
          witnessSeq: 4
        }
      ],
      activeHypotheses: [
        {
          id: "h_dual_write",
          claim: "Dual-write to v1 and v2 tables for 7 days",
          distinguishingProbe: "Measure write p99 overhead on staging"
        },
        {
          id: "h_cutover",
          claim: "Maintenance-window cutover with sk-proj-1234567890abcdefghijklmno"
        }
      ],
      falsifiedDeadEnds: [
        {
          approachSignature: "sync-backfill-on-login",
          counterexampleSummary: "Causes 450ms login spike under cold cache",
          witnessSeq: 9
        }
      ],
      subgoals: [
        {
          id: "sg_schema",
          title: "Add v2 token schema",
          verifyCommand: "pnpm check",
          status: "verified_locked",
          lockedAtSeq: 6
        }
      ]
    }

    const draft = synthesizeInteractionFromSymbolicLedger({
      ledger: sampleLedger,
      sessionTitle: "Session Token Migration"
    })

    expect(draft.choices).toHaveLength(2)
    expect(draft.choices[0]?.id).toBe("hyp_h_dual_write")
    expect(draft.choices[0]?.recommended).toBe(true)
    expect(draft.choices[1]?.label).toContain("[REDACTED_SECRET]")
    expect(draft.choices[1]?.label).not.toContain("sk-proj-")
    expect(draft.supportingContext).not.toContain("supersecretpw")
    expect(draft.supportingContext).toContain("postgres://[REDACTED_SECRET]@db.internal:5432/app")
    expect(draft.supportingContext).toContain("Bearer [REDACTED_SECRET]")
    expect(draft.supportingContext).toContain("sync-backfill-on-login")
  })

  it("renders [ASK] HTML digest and Slack Block Kit payloads with signed 1-click links", () => {
    const secret = "test-hmac-secret-key-for-interactions"
    const minted = mintInteractionReplyToken({
      interactionId: "ixn_demo_01",
      channel: "email",
      secret,
      nowMs: 1_700_000_000_000
    })

    const digest = renderInteractionEmailDigest({
      interactionId: "ixn_demo_01",
      projectName: "Core Platform",
      senderLabel: "Builder",
      title: "Select migration rollout strategy",
      prompt: "Which rollout strategy should we lock in before cutting the release?",
      supportingContext: "### Confirmed Facts\n- Zero downtime required",
      choices: [
        { id: "opt_dual", label: "Dual-write for 7 days", recommended: true },
        { id: "opt_lazy", label: "Lazy read-through migration" }
      ],
      workspaceUrl: "https://openagents.com/projects/proj_1",
      oneClickBaseUrl: "https://openagents.com/api/webhooks/interactions/one-click",
      replyToken: minted.token
    })

    expect(digest.subject).toBe("[ASK] Core Platform: Select migration rollout strategy")
    expect(digest.html).toContain('title="Recommended"')
    expect(digest.html).toContain("choice=opt_dual")
    expect(digest.html).toContain("Zero downtime required")
    expect(digest.html).toContain('<meta name="color-scheme" content="dark">')
    expect(digest.html).toContain("https://openagents.com/email/mark.png")
    expect(digest.html).not.toContain("text-transform")
    expect(digest.html).not.toContain("ixn_demo_01")
    expect(digest.text).not.toContain("ixn_demo_01")
    expect(digest.text).toContain("1. Dual-write for 7 days (Recommended)")

    const slack = renderInteractionSlackPayload({
      interactionId: "ixn_demo_01",
      projectName: "Core Platform",
      senderLabel: "Builder",
      title: "Select migration rollout strategy",
      prompt: "Which rollout strategy should we lock in?",
      choices: [
        { id: "opt_dual", label: "Dual-write for 7 days", recommended: true },
        { id: "opt_lazy", label: "Lazy read-through migration" }
      ],
      workspaceUrl: "https://openagents.com/projects/proj_1",
      oneClickBaseUrl: "https://openagents.com/api/webhooks/interactions/one-click",
      replyToken: minted.token
    })

    expect(slack.text).toContain("[ASK] Core Platform: Select migration rollout strategy")
    expect(slack.blocks.some((b) => b["type"] === "actions")).toBe(true)
    // The record ID stays in button values, never in visible text.
    const visibleSlack = JSON.stringify(slack.blocks.filter((b) => b["type"] !== "actions"))
    expect(visibleSlack).not.toContain("ixn_demo_01")
    expect(visibleSlack).not.toContain("Ref ")
  })

  it("mints and verifies HMAC reply tokens and parses quoted email/Slack replies", () => {
    const secret = "unit-test-reply-secret-32-bytes!!"
    const minted = mintInteractionReplyToken({
      interactionId: "ixn_tok_99",
      channel: "email",
      secret,
      nowMs: 10_000,
      ttlMs: 120_000
    })

    expect(minted.tokenDigest).toBe(hashInteractionReplyToken(minted.token))

    const verified = verifyInteractionReplyToken({
      token: minted.token,
      secret,
      nowMs: 50_000
    })
    expect(verified.ok).toBe(true)
    if (verified.ok) {
      expect(verified.claims.interactionId).toBe("ixn_tok_99")
      expect(verified.tokenDigest).toBe(minted.tokenDigest)
    }

    expect(
      verifyInteractionReplyToken({
        token: `${minted.token}tamper`,
        secret,
        nowMs: 50_000
      })
    ).toEqual({ ok: false, reason: "invalid_signature" })

    expect(
      verifyInteractionReplyToken({
        token: minted.token,
        secret,
        nowMs: 200_000
      })
    ).toEqual({ ok: false, reason: "expired" })

    const choices = [
      { id: "opt_1", label: "Dual-write", recommended: true },
      { id: "opt_2", label: "Lazy backfill" }
    ]

    const parsedNumeric = parseInboundInteractionReply({
      rawText: [
        "2 - keep batch size under 500 rows",
        "",
        "Sent from my iPhone",
        "",
        "On Mon, Dec 6, 2026 at 3:12 PM OpenAgents <no-reply@openagents.com> wrote:",
        "> [ASK] Core Platform: Select migration rollout strategy"
      ].join("\n"),
      choices
    })
    expect(parsedNumeric).toEqual({
      choiceId: "opt_2",
      choiceLabel: "Lazy backfill",
      freeformText: "keep batch size under 500 rows",
      cleanedText: "2 - keep batch size under 500 rows"
    })
  })

  it("folds resolved Interaction into compactionImmuneConstraints and prunes resolved hypothesis", () => {
    const initial: SymbolicLedgerSnapshotInput = {
      goalContract: {
        verbatimPrompt: "Implement billing webhook",
        acceptanceChecks: []
      },
      compactionImmuneConstraints: [
        { scopePath: "INVARIANTS.md", rule: "Idempotent webhook replay check" }
      ],
      confirmedInvariants: [],
      activeHypotheses: [
        { id: "h1", claim: "Store dedupe keys in Convex" },
        { id: "h2", claim: "Store dedupe keys in memory only" }
      ],
      falsifiedDeadEnds: [],
      subgoals: []
    }

    const updated = applyInteractionResolutionToSymbolicLedger(
      initial,
      {
        interactionId: "ixn_42",
        title: "Dedupe storage backend",
        prompt: "Where should webhook dedupe keys live?",
        choices: [
          { id: "hyp_h1", label: "Store dedupe keys in Convex", recommended: true },
          { id: "hyp_h2", label: "Store dedupe keys in memory only" }
        ]
      },
      {
        channel: "email",
        respondentLabel: "reviewer@example.org",
        choiceId: "hyp_h1",
        choiceLabel: "Store dedupe keys in Convex",
        freeformText: "Use 7-day TTL index"
      }
    )

    expect(updated.resolvedHypothesisId).toBe("h1")
    expect(updated.ledger.activeHypotheses.map((h) => h.id)).toEqual(["h2"])
    expect(updated.ledger.compactionImmuneConstraints).toHaveLength(2)
    expect(updated.ledger.compactionImmuneConstraints[1]).toEqual({
      scopePath: "interaction:ixn_42",
      rule: updated.appliedRule
    })

    const resumePrompt = formatInteractionResumePrompt(
      {
        interactionId: "ixn_42",
        title: "Dedupe storage backend",
        prompt: "Where should webhook dedupe keys live?"
      },
      {
        channel: "email",
        respondentLabel: "reviewer@example.org",
        choiceLabel: "Store dedupe keys in Convex",
        freeformText: "Use 7-day TTL index"
      }
    )
    expect(resumePrompt).toContain("[Resolved Ask ixn_42 · reviewer@example.org via email]")
    expect(resumePrompt).toContain("Selected Option: Store dedupe keys in Convex")
    expect(redactInteractionSecrets("ghp_1234567890abcdefghijklmnopqrstuv")).toBe(
      "[REDACTED_SECRET]"
    )
  })
})
