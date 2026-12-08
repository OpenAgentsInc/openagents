import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  evaluateOperatorHandoffPolicy,
  evaluateOperatorIdentityPolicy,
  propagateOperatorHandoffTaint,
  resolveOperatorPrincipal
} from "./operator-identity-policy.ts"
import {
  BUILTIN_OPERATOR_TEMPLATE_IDS,
  formatOperatorUsdMicros,
  getOperatorRoleTemplate,
  instantiateStarterGoalsFromTemplate,
  MAX_OPERATOR_HANDOFF_DEPTH,
  OPERATOR_ROLE_TEMPLATES,
  OperatorHandoffEnvelope,
  OperatorPromiseRecord,
  OperatorRoleSpec
} from "./operator-roles.ts"

describe("Operator Roles & Built-In Templates (Phase O1)", () => {
  it("exposes all 10 built-in Role Templates with non-empty missions, starter goals, and USD budgets", () => {
    expect(OPERATOR_ROLE_TEMPLATES).toHaveLength(10)
    expect(OPERATOR_ROLE_TEMPLATES.map((t) => t.templateId)).toEqual([...BUILTIN_OPERATOR_TEMPLATE_IDS])
    for (const id of BUILTIN_OPERATOR_TEMPLATE_IDS) {
      const tpl = getOperatorRoleTemplate(id)
      expect(tpl).toBeDefined()
      expect(tpl!.defaultMission.length).toBeGreaterThan(10)
      expect(tpl!.starterGoals.length).toBeGreaterThanOrEqual(3)
      expect(tpl!.mandatoryHumanApprovalGates.length).toBeGreaterThanOrEqual(1)
      expect(tpl!.defaultMonthlyBudgetUsdMicros).toBeGreaterThan(0)
      const goals = instantiateStarterGoalsFromTemplate(tpl!, 1_700_000_000_000)
      expect(goals).toHaveLength(tpl!.starterGoals.length)
      expect(goals[0]?.status).toBe("not_started")
    }
    expect(formatOperatorUsdMicros(50_000_000)).toBe("$50.00")
    expect(formatOperatorUsdMicros(12_340_000)).toBe("$12.34")
    expect(MAX_OPERATOR_HANDOFF_DEPTH).toBe(3)
  })

  it("round-trips OperatorRoleSpec, OperatorPromiseRecord, and OperatorHandoffEnvelope via Effect Schema", () => {
    const role = Schema.decodeUnknownSync(OperatorRoleSpec)({
      operatorId: "opr_01",
      teamId: "team_acme",
      managedAgentId: "agent_01",
      templateId: "customer_success",
      displayName: "Nova (Customer Success Operator)",
      roleTitle: "Customer Success Operator",
      mission: "Grow net retention by unblocking onboarding.",
      jobDescriptionMarkdown: "Monitors shared channels and inbox.",
      firstMonthGoals: [
        {
          goalId: "goal_1",
          title: "Learn top 25 accounts",
          successCriteria: "Document contacts and onboarding status",
          priority: "p0",
          status: "in_progress",
          updatedMs: 1_700_000_000_000
        }
      ],
      stakeholderMap: [],
      boundProjectIds: ["prj_1"],
      ownedSlackChannelIds: ["C01CS"],
      inbox: {
        enabled: true,
        emailAddress: "cs@acme.openagents.email",
        displayName: "Nova CS",
        allowedInboundPolicy: "any_verified_spf_dkim",
        allowedOutboundPolicy: "approval_for_external",
        allowlistedDomains: ["acme.com"]
      },
      delegationRoutes: [],
      executionTarget: "cloud",
      baseModel: "gemini-4-neon",
      companyLoraAdapterId: null,
      companyLoraSha256: null,
      ambientInterjectThreshold: 0.78,
      monthlyBudgetUsdMicros: 50_000_000,
      spentMonthUsdMicros: 1_250_000,
      status: "active",
      hiredByAccountId: "acct_owner",
      createdMs: 1_700_000_000_000,
      updatedMs: 1_700_000_000_000
    })
    expect(role.operatorId).toBe("opr_01")

    const promise = Schema.decodeUnknownSync(OperatorPromiseRecord)({
      promiseId: "prm_01",
      operatorId: "opr_01",
      teamId: "team_acme",
      title: "Fix onboarding timeout",
      outcomeDefinition: "Merged PR with passing tests",
      sourceSurface: "slack",
      sourceThreadRef: "C01CS:1700000000.000100",
      promisedToLabel: "Alice",
      status: "open",
      dueAtMs: 1_700_000_100_000,
      nextFollowUpAtMs: 1_700_000_100_000,
      followUpCount: 0,
      maxFollowUps: 3,
      createdMs: 1_700_000_000_000,
      updatedMs: 1_700_000_000_000
    })
    expect(promise.promiseId).toBe("prm_01")

    const handoff = Schema.decodeUnknownSync(OperatorHandoffEnvelope)({
      handoffId: "hnd_01",
      fromOperatorId: "opr_cs",
      toOperatorId: "opr_eng",
      teamId: "team_acme",
      depth: 1,
      ancestryIds: ["opr_cs"],
      correlationPromiseId: "prm_01",
      title: "Fix onboarding modal crash",
      evidenceLinks: ["https://slack.com/archives/C01CS/p1"],
      scopedProblemStatement: "Modal throws when workspace slug has hyphen.",
      acceptanceCriteria: ["Unit test covers hyphenated slug"],
      tainted: true,
      status: "awaiting_human_approval",
      createdMs: 1_700_000_000_000,
      updatedMs: 1_700_000_000_000
    })
    expect(handoff.tainted).toBe(true)
  })
})

describe("Operator Dual-Identity #authority Policy Mirror (I1-I5)", () => {
  it("enforces I1 & I5: hard personal-OAuth isolation across triggers, taint, ownership, and default service account", () => {
    // Explicit untainted request by matching owner -> ADMIT personal OAuth
    const ok = evaluateOperatorIdentityPolicy({
      triggerKind: "explicit_user_request",
      requesterAccountId: "acct_alice",
      tokenOwnerAccountId: "acct_alice",
      requestedPrincipal: "requester_personal_oauth",
      sessionTainted: false,
      allowPersonalConn: true,
      toolPreviouslyApprovedForOperator: true,
      actionBlastRadius: "internal_write"
    })
    expect(ok).toEqual({
      decision: "admit",
      reason: "admitted",
      effectivePrincipal: "requester_personal_oauth"
    })

    // Non-explicit triggers NEVER admit personal OAuth
    for (const triggerKind of [
      "ambient_channel",
      "scheduled_cron",
      "inbound_email",
      "operator_handoff"
    ] as const) {
      const denied = evaluateOperatorIdentityPolicy({
        triggerKind,
        requesterAccountId: "acct_alice",
        tokenOwnerAccountId: "acct_alice",
        requestedPrincipal: "requester_personal_oauth",
        sessionTainted: false,
        allowPersonalConn: true,
        toolPreviouslyApprovedForOperator: true,
        actionBlastRadius: "read_only"
      })
      expect(denied).toEqual({
        decision: "deny",
        reason: "personal_oauth_forbidden_for_trigger_or_taint",
        effectivePrincipal: "service_account"
      })
      expect(
        resolveOperatorPrincipal({
          triggerKind,
          requesterAccountId: "acct_alice",
          tokenOwnerAccountId: "acct_alice",
          requestedPrincipal: "requester_personal_oauth",
          sessionTainted: false,
          allowPersonalConn: true
        })
      ).toBe("service_account")
    }

    // Tainted explicit turn, mismatched token owner, or disabled personal conn -> DENY
    expect(
      evaluateOperatorIdentityPolicy({
        triggerKind: "explicit_user_request",
        requesterAccountId: "acct_alice",
        tokenOwnerAccountId: "acct_bob",
        requestedPrincipal: "requester_personal_oauth",
        sessionTainted: false,
        allowPersonalConn: true,
        toolPreviouslyApprovedForOperator: true,
        actionBlastRadius: "read_only"
      }).decision
    ).toBe("deny")

    expect(
      evaluateOperatorIdentityPolicy({
        triggerKind: "explicit_user_request",
        requesterAccountId: "acct_alice",
        tokenOwnerAccountId: "acct_alice",
        requestedPrincipal: "requester_personal_oauth",
        sessionTainted: true,
        allowPersonalConn: true,
        toolPreviouslyApprovedForOperator: true,
        actionBlastRadius: "read_only"
      }).decision
    ).toBe("deny")
  })

  it("enforces I2 first-use tool consent, I3 tainted write strip, and I4 high-stakes human gate", () => {
    // I2: unapproved write -> require_approval; unapproved read_only -> admit
    expect(
      evaluateOperatorIdentityPolicy({
        triggerKind: "ambient_channel",
        requesterAccountId: null,
        tokenOwnerAccountId: null,
        requestedPrincipal: "service_account",
        sessionTainted: false,
        allowPersonalConn: false,
        toolPreviouslyApprovedForOperator: false,
        actionBlastRadius: "read_only"
      })
    ).toEqual({ decision: "admit", reason: "admitted", effectivePrincipal: "service_account" })

    expect(
      evaluateOperatorIdentityPolicy({
        triggerKind: "ambient_channel",
        requesterAccountId: null,
        tokenOwnerAccountId: null,
        requestedPrincipal: "service_account",
        sessionTainted: false,
        allowPersonalConn: false,
        toolPreviouslyApprovedForOperator: false,
        actionBlastRadius: "internal_write"
      })
    ).toEqual({
      decision: "require_approval",
      reason: "first_use_tool_consent",
      effectivePrincipal: "service_account"
    })

    // I3: tainted write -> require_approval even when tool previously approved
    expect(
      evaluateOperatorIdentityPolicy({
        triggerKind: "inbound_email",
        requesterAccountId: null,
        tokenOwnerAccountId: null,
        requestedPrincipal: "service_account",
        sessionTainted: true,
        allowPersonalConn: false,
        toolPreviouslyApprovedForOperator: true,
        actionBlastRadius: "external_world_write"
      })
    ).toEqual({
      decision: "require_approval",
      reason: "tainted_session_requires_internal_human_signoff",
      effectivePrincipal: "service_account"
    })

    // I4: high-stakes people / destructive infra ALWAYS requires approval
    expect(
      evaluateOperatorIdentityPolicy({
        triggerKind: "explicit_user_request",
        requesterAccountId: "acct_alice",
        tokenOwnerAccountId: "acct_alice",
        requestedPrincipal: "requester_personal_oauth",
        sessionTainted: false,
        allowPersonalConn: true,
        toolPreviouslyApprovedForOperator: true,
        actionBlastRadius: "high_stakes_people_or_infra"
      })
    ).toEqual({
      decision: "require_approval",
      reason: "mandatory_authorized_human_review",
      effectivePrincipal: "requester_personal_oauth"
    })
  })

  it("enforces I5 handoff depth cap (<=3), cycle prevention, and monotonic taint propagation", () => {
    expect(propagateOperatorHandoffTaint(false, false)).toBe(false)
    expect(propagateOperatorHandoffTaint(true, false)).toBe(true)
    expect(propagateOperatorHandoffTaint(false, true)).toBe(true)

    expect(
      evaluateOperatorHandoffPolicy({
        fromOperatorId: "opr_cs",
        toOperatorId: "opr_eng",
        depth: 3,
        ancestryIds: ["opr_triage", "opr_cs"],
        senderTainted: true,
        externalInput: false
      })
    ).toEqual({ admitted: true, reason: "admitted", propagatedTainted: true })

    expect(
      evaluateOperatorHandoffPolicy({
        fromOperatorId: "opr_cs",
        toOperatorId: "opr_eng",
        depth: 4,
        ancestryIds: ["opr_a", "opr_b", "opr_cs"],
        senderTainted: false,
        externalInput: false
      }).reason
    ).toBe("handoff_depth_exceeded")

    expect(
      evaluateOperatorHandoffPolicy({
        fromOperatorId: "opr_cs",
        toOperatorId: "opr_cs",
        depth: 1,
        ancestryIds: ["opr_cs"],
        senderTainted: false,
        externalInput: false
      }).reason
    ).toBe("handoff_self_loop")

    expect(
      evaluateOperatorHandoffPolicy({
        fromOperatorId: "opr_eng",
        toOperatorId: "opr_cs",
        depth: 2,
        ancestryIds: ["opr_cs", "opr_eng"],
        senderTainted: false,
        externalInput: false
      }).reason
    ).toBe("handoff_cycle_detected")
  })
})
