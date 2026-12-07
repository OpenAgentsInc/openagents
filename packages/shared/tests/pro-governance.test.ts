// Firm reason: 1 (Unit tests for Wave 3 DisclosurePolicy PII redaction, separated-authority grant & write-approval gating, and /consult parser).
import { describe, expect, it } from "vitest"
import {
  applyDisclosureRedaction,
  evaluateCapabilityInvocationPolicy,
  parseConsultSlashCommand,
  type ScopedCapabilityGrantRecord,
  type ScopedCapabilityRecord
} from "../src/pro-governance.ts"

describe("pro-governance (Wave 3)", () => {
  it("strips DisclosurePolicy redactedFields recursively and bounds maxRows", () => {
    const raw = {
      rows: [
        { id: "acct_1", name: "Alice", tax_id: "999-00-1111", billingSecret: "tok_abc" },
        { id: "acct_2", name: "Bob", tax_id: "888-00-2222", billingSecret: "tok_def" },
        { id: "acct_3", name: "Carol", tax_id: "777-00-3333", billingSecret: "tok_ghi" }
      ]
    }
    const res = applyDisclosureRedaction(raw, ["taxId", "billing_secret"], 2)
    expect(res.rowCount).toBe(2)
    expect(res.redactedFieldCount).toBe(4)
    expect(res.redacted).toEqual({
      rows: [
        { id: "acct_1", name: "Alice", tax_id: "[REDACTED]", billingSecret: "[REDACTED]" },
        { id: "acct_2", name: "Bob", tax_id: "[REDACTED]", billingSecret: "[REDACTED]" }
      ]
    })
  })

  it("suspends mutations on conditional/always writeApprovalPolicy until Interaction is approved", () => {
    const cap: ScopedCapabilityRecord = {
      capabilityId: "cap_ops_1",
      ownerScope: "project",
      ownerId: "prj_1",
      name: "update_onboarding_tier",
      version: "1.0.0",
      profile: "service",
      transport: "mcp",
      summary: "Update customer onboarding tier",
      inputSchemaJson: "{}",
      declaredEffects: {
        reads: true,
        writes: true,
        network: true,
        process: false,
        delegates: false,
        maxRows: 25
      },
      redactedFields: ["tax_id"],
      writeApprovalPolicy: "always",
      implementationKind: "declarative_pipeline",
      implementationSource: "{}",
      status: "admitted",
      createdMs: 1_000,
      updatedMs: 1_000
    }
    const grant: ScopedCapabilityGrantRecord = {
      grantId: "grnt_1",
      issuerAccountId: "acct_admin",
      scope: "project",
      scopeId: "prj_1",
      principalKind: "project",
      principalId: "prj_1",
      capabilityId: "cap_ops_1",
      purpose: "operational",
      effects: cap.declaredEffects,
      expiresAtMs: 99_000,
      createdMs: 1_000
    }

    const unapproved = evaluateCapabilityInvocationPolicy({
      capability: cap,
      grants: [grant],
      callerAccountId: "acct_sales",
      callerTeamIds: new Set(),
      callerProjectIds: new Set(["prj_1"]),
      isMutation: true,
      hasApprovedInteraction: false,
      nowMs: 5_000
    })
    expect(unapproved.decision).toBe("suspend_for_approval")

    const approved = evaluateCapabilityInvocationPolicy({
      capability: cap,
      grants: [grant],
      callerAccountId: "acct_sales",
      callerTeamIds: new Set(),
      callerProjectIds: new Set(["prj_1"]),
      isMutation: true,
      hasApprovedInteraction: true,
      nowMs: 5_000
    })
    expect(approved.decision).toBe("allow")
  })

  it("parses /consult @teammate slash commands cleanly", () => {
    expect(
      parseConsultSlashCommand("/consult @acct_lead What are the webhook retry constraints?")
    ).toEqual({
      targetAccountId: "acct_lead",
      question: "What are the webhook retry constraints?"
    })
  })
})
