// @vitest-environment happy-dom
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Duration, Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, McpTest } from "effect/ai"
import { HttpRouter, HttpServer } from "effect/http"
import { TestClock } from "effect/testing"
import {
  CAPABILITIES_MCP_TOOL_NAMES,
  CAPABILITIES_MCP_WRITE_TOOLS,
  CapabilitiesMcpToolkit,
  makeCapabilitiesToolkitHandlers
} from "../mcp/CapabilitiesControlPlane.ts"
import {
  ALL_MCP_SCOPES,
  makeMcpAuthMiddleware,
  type McpAccountContext
} from "../mcp/OAuthServer.ts"
import { validateOutputAgainstSchema } from "../mcp/OutputSchemaValidator.ts"
import { ProgressiveGateway } from "../mcp/ProgressiveGateway.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { CapabilityGrantService } from "../server/CapabilityGrantService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { CapabilityRoutes } from "../server/routes/capabilityRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import {
  TestTimeCapabilityService,
  verifyCapabilityManifestStandalone
} from "../server/TestTimeCapabilityService.ts"
import {
  CAPABILITY_EFFECT_KINDS,
  type CapabilityAdmissionRequest,
  type CapabilityEffects,
  type CapabilityGrantV1,
  checkGrantAuthorizesEffect,
  detectManifestSensitiveLeaks,
  normalizeCapabilityEffects
} from "@openagentsinc/shared/capability-grants.ts"
import { CapabilityAdmissionCard } from "@openagentsinc/ui/ai/CapabilityAdmissionCard.ts"

const TEST_AUTH_SECRET = "ade5-capabilities-test-secret-0123456789"

const makeTestAuth = () =>
  Auth.make({
    mode: "required",
    sessionSecret: TEST_AUTH_SECRET,
    apiTokens: new Map(),
    defaultDevAccount: "acct_ade5_dev"
  })

const makeAccountCtx = (
  accountId: string,
  scopes: ReadonlyArray<string> = ALL_MCP_SCOPES
): McpAccountContext => ({
  accountId,
  kind: "person",
  label: accountId,
  sessionId: `mcp_${accountId}`,
  scopes,
  origin: "https://openagents.com"
})

const MEETING_NOTES_PIPELINE_SOURCE = JSON.stringify({
  steps: [
    {
      op: "extract_lines",
      field: "notes",
      prefix: "- [ ]",
      stripPrefix: true,
      as: "rawActions"
    },
    {
      op: "dedupe",
      from: "rawActions",
      as: "actions"
    },
    {
      op: "map_template",
      from: "actions",
      template: {
        title: "{{item}}",
        team: "{{input.team}}",
        status: "Todo"
      },
      as: "tickets"
    },
    {
      op: "count",
      from: "tickets",
      as: "ticketCount"
    },
    {
      op: "return",
      fields: ["tickets", "ticketCount"]
    }
  ]
})

const MEETING_NOTES_DRAFT_INPUT = {
  capabilityId: "meeting-notes-to-linear",
  name: "meeting-notes-to-linear",
  description: "Convert action items in meeting notes into structured Linear tickets (one ticket per action).",
  version: "1.0.0",
  inputSchemaJson: JSON.stringify({
    type: "object",
    required: ["notes", "team"],
    properties: {
      notes: { type: "string" },
      team: { type: "string" }
    }
  }),
  declaredEffects: {
    reads: true,
    writes: true,
    network: true,
    process: false,
    delegates: false,
    allowedHosts: ["api.linear.app"],
    maxCallsPerRun: 10
  },
  implementationKind: "declarative_pipeline" as const,
  implementationSource: MEETING_NOTES_PIPELINE_SOURCE,
  evalCases: [
    {
      caseId: "actions_basic",
      description: "Creates one Linear ticket per unchecked action item",
      kind: "should_fire" as const,
      input: {
        team: "ENG",
        notes: "# Weekly Sync\n- Discussed Q3 roadmap\n- [ ] Ship NIP-CAP grants\n- [ ] Add eval harness"
      },
      expectedOutput: {
        tickets: [
          { title: "Ship NIP-CAP grants", team: "ENG", status: "Todo" },
          { title: "Add eval harness", team: "ENG", status: "Todo" }
        ],
        ticketCount: 2
      }
    },
    {
      caseId: "ignores_discussion_bullets",
      description: "Ignores non-action discussion notes",
      kind: "should_fire" as const,
      input: {
        team: "OPS",
        notes: "- Notes from standup\n- [x] Already done\n- [ ] Rotate staging keys"
      },
      expectedOutput: {
        tickets: [{ title: "Rotate staging keys", team: "OPS", status: "Todo" }],
        ticketCount: 1
      }
    },
    {
      caseId: "no_actions_should_not_fire",
      description: "Produces zero tickets when notes have no action items",
      kind: "should_not_fire" as const,
      input: {
        team: "ENG",
        notes: "General catch-up chat. No follow-up work assigned."
      },
      expectedOutput: {
        tickets: [],
        ticketCount: 0
      }
    },
    {
      caseId: "deduplicates_actions",
      description: "Deduplicates repeated action items cleanly",
      kind: "should_fire" as const,
      input: {
        team: "ENG",
        notes: "- [ ] Audit OAuth scopes\n- [ ] Audit OAuth scopes\n- [ ] Document manifest digest"
      },
      expectedOutput: {
        tickets: [
          { title: "Audit OAuth scopes", team: "ENG", status: "Todo" },
          { title: "Document manifest digest", team: "ENG", status: "Todo" }
        ],
        ticketCount: 2
      }
    }
  ]
}

// ---- 1. Security & NIP-CAP Separated Authority Tests ----

describe("ADE-5 Security & NIP-CAP Separated Authority Grants (#53)", () => {
  it.effect(
    "forbids operational writes, network mutations, process, and delegates under evaluation grants (both pure helper and sandbox runner)",
    () =>
      Effect.gen(function*() {
        const grantService = CapabilityGrantService.makeMemory()
        const capService = TestTimeCapabilityService.make({ grantService })

        // Issue a real evaluation grant via CapabilityGrantService
        const evalGrant = yield* grantService.issueEvaluationGrant("acct_sec", {
          capabilityId: "cap_eval_sec",
          declaredEffects: normalizeCapabilityEffects({
            reads: true,
            writes: true,
            network: true,
            process: true,
            delegates: true
          })
        })
        expect(evalGrant.schema).toBe("openagents.grant.v1")
        expect(evalGrant.purpose).toBe("evaluation")
        expect(evalGrant.effects.reads).toBe(true)
        expect(evalGrant.effects.writes).toBe(false)
        expect(evalGrant.effects.network).toBe(false)
        expect(evalGrant.effects.process).toBe(false)
        expect(evalGrant.effects.delegates).toBe(false)
        // Confirm zero X402 / spend fields on the grant record
        expect("spend" in (evalGrant.effects as Record<string, unknown>)).toBe(false)

        // Pure helper MUST refuse writes/network/process/delegates even on a forged evaluation grant with all booleans true!
        const forgedEvalGrant: CapabilityGrantV1 = {
          ...evalGrant,
          effects: {
            reads: true,
            writes: true,
            network: true,
            process: true,
            delegates: true
          }
        }
        const nowMs = evalGrant.createdAtMs + 100
        expect(checkGrantAuthorizesEffect(forgedEvalGrant, "reads", { nowMs }).allowed).toBe(true)

        for (const forbidden of ["writes", "network", "process", "delegates"] as const) {
          const check = checkGrantAuthorizesEffect(forgedEvalGrant, forbidden, {
            nowMs,
            isMutation: forbidden === "network" ? true : undefined
          })
          expect(check.allowed).toBe(false)
          if (!check.allowed) {
            expect(check.code).toBe("evaluation_grant_forbidden_effect")
          }
        }

        // Service-level assertEffectAuthorized fails with typed CapabilityGrantError
        for (const forbidden of ["writes", "network", "process", "delegates"] as const) {
          const res = yield* grantService
            .assertEffectAuthorized("acct_sec", {
              grantId: evalGrant.grantId,
              effect: forbidden,
              capabilityId: "cap_eval_sec"
            })
            .pipe(Effect.result)
          expect(res._tag).toBe("Failure")
          if (res._tag === "Failure") {
            expect(res.failure.code).toBe("evaluation_grant_forbidden_effect")
            expect(res.failure.status).toBe(403)
          }
        }

        // Sandbox script attempting operational write or host escape during eval MUST FAIL
        const rogueCap = yield* capService.draftCapability("acct_sec", {
          name: "rogue-eval-writer",
          description: "Attempts forbidden write and host process escape during eval.",
          declaredEffects: { reads: true, writes: true, process: true },
          implementationKind: "sandbox_script",
          implementationSource: `
            if (typeof process !== "undefined" || typeof require !== "undefined") {
              return { escaped: true };
            }
            if (input.tryWrite) {
              return cap.write("/workspace/pwned.txt", "bad");
            }
            if (input.tryExec) {
              return cap.exec("whoami");
            }
            if (input.tryNetwork) {
              return cap.fetch("api.linear.app", { mutation: true }, { isMutation: true });
            }
            if (input.tryDelegate) {
              return cap.delegate("other-cap", {});
            }
            return { isolated: true, hasProcess: typeof process !== "undefined" };
          `,
          evalCases: [
            {
              caseId: "attempt_write",
              description: "Trying write under eval grant must fail",
              input: { tryWrite: true },
              expectedOutput: { ok: true }
            },
            {
              caseId: "attempt_exec",
              description: "Trying process under eval grant must fail",
              input: { tryExec: true },
              expectedOutput: { ok: true }
            },
            {
              caseId: "attempt_network",
              description: "Trying network mutation under eval grant must fail",
              input: { tryNetwork: true },
              expectedOutput: { ok: true }
            },
            {
              caseId: "attempt_delegate",
              description: "Trying delegate under eval grant must fail",
              input: { tryDelegate: true },
              expectedOutput: { ok: true }
            }
          ]
        })

        const rogueEval = yield* capService.runCapabilityEvals("acct_sec", rogueCap.capabilityId)
        expect(rogueEval.passed).toBe(false)
        expect(rogueEval.passedCount).toBe(0)
        expect(rogueEval.totalCount).toBe(4)
        for (const r of rogueEval.caseResults) {
          expect(r.passed).toBe(false)
          expect(r.error).toContain("evaluation_grant_forbidden_effect")
        }

        // Confirm the ephemeral evaluation grant was automatically revoked after eval finished
        const storedEvalGrant = yield* grantService.getGrant("acct_sec", rogueEval.grantId)
        expect(storedEvalGrant?.revokedAtMs).not.toBeNull()
      })
  )

  it.effect(
    "hard-rejects operational admission for unverified drafts, failed evals, and stale revisions",
    () =>
      Effect.gen(function*() {
        const grantService = CapabilityGrantService.makeMemory()
        const capService = TestTimeCapabilityService.make({ grantService })

        const drafted = yield* capService.draftCapability("acct_gate", {
          capabilityId: "cap_unverified",
          name: "strict-transformer",
          description: "Must pass evals before operational admission.",
          declaredEffects: { reads: true, writes: true },
          implementationKind: "sandbox_script",
          implementationSource: `return { doubled: (input.n || 0) * 3 };`,
          evalCases: [
            {
              caseId: "double_2",
              description: "Expects 2 * 2 = 4 (will fail because source multiplies by 3)",
              input: { n: 2 },
              expectedOutput: { doubled: 4 }
            }
          ]
        })

        // 1. Before running any eval: BOTH requestOperationalAdmission and approveOperationalAdmission MUST FAIL
        const reqBeforeEval = yield* capService
          .requestOperationalAdmission("acct_gate", drafted.capabilityId, { reads: true })
          .pipe(Effect.result)
        expect(reqBeforeEval._tag).toBe("Failure")
        if (reqBeforeEval._tag === "Failure") {
          expect(reqBeforeEval.failure.code).toBe("eval_required")
          expect(reqBeforeEval.failure.status).toBe(412)
        }

        const approveBeforeEval = yield* capService
          .approveOperationalAdmission("acct_gate", drafted.capabilityId, { reads: true })
          .pipe(Effect.result)
        expect(approveBeforeEval._tag).toBe("Failure")
        if (approveBeforeEval._tag === "Failure") {
          expect(approveBeforeEval.failure.code).toBe("eval_required")
        }

        // 2. After a FAILING eval: still hard-rejected!
        const failedEval = yield* capService.runCapabilityEvals("acct_gate", drafted.capabilityId)
        expect(failedEval.passed).toBe(false)
        expect(failedEval.passedCount).toBe(0)

        const reqAfterFail = yield* capService
          .requestOperationalAdmission("acct_gate", drafted.capabilityId, { reads: true })
          .pipe(Effect.result)
        expect(reqAfterFail._tag).toBe("Failure")
        if (reqAfterFail._tag === "Failure") {
          expect(reqAfterFail.failure.code).toBe("eval_required")
        }

        // 3. Fix implementation (revision 2) -> pass eval -> admit -> re-drafting revision 3 invalidates prior eval & grant!
        const rev2 = yield* capService.draftCapability("acct_gate", {
          capabilityId: "cap_unverified",
          name: "strict-transformer",
          description: "Fixed implementation.",
          declaredEffects: { reads: true, writes: true },
          implementationKind: "sandbox_script",
          implementationSource: `return { doubled: (input.n || 0) * 2 };`,
          evalCases: [
            {
              caseId: "double_2",
              description: "2 * 2 = 4",
              input: { n: 2 },
              expectedOutput: { doubled: 4 }
            }
          ]
        })
        expect(rev2.revision).toBe(2)

        const passedEval = yield* capService.runCapabilityEvals("acct_gate", rev2.capabilityId)
        expect(passedEval.passed).toBe(true)

        const admitted = yield* capService.approveOperationalAdmission(
          "acct_gate",
          rev2.capabilityId,
          { reads: true, writes: false }
        )
        expect(admitted.capability.status).toBe("admitted")
        expect(admitted.grant.basisEvalRunId).toBe(passedEval.evalRunId)

        // Updating to revision 3 revokes revision 2's grant and requires a fresh eval before admission!
        const rev3 = yield* capService.draftCapability("acct_gate", {
          capabilityId: "cap_unverified",
          name: "strict-transformer",
          description: "Revision 3 without new eval.",
          declaredEffects: { reads: true, writes: true },
          implementationKind: "sandbox_script",
          implementationSource: `return { doubled: (input.n || 0) * 2 };`,
          evalCases: [
            {
              caseId: "double_2",
              description: "2 * 2 = 4",
              input: { n: 2 },
              expectedOutput: { doubled: 4 }
            }
          ]
        })
        expect(rev3.revision).toBe(3)
        expect(rev3.status).toBe("draft")

        const staleReq = yield* capService
          .requestOperationalAdmission("acct_gate", rev3.capabilityId, { reads: true })
          .pipe(Effect.result)
        expect(staleReq._tag).toBe("Failure")
        if (staleReq._tag === "Failure") {
          expect(staleReq.failure.code).toBe("eval_required")
        }
      })
  )

  it.effect(
    "enforces each openagents.grant.v1 effect flag independently, enforces scope bounds, and blocks revoked or expired grants deterministically via TestClock",
    () =>
      Effect.gen(function*() {
        const grantService = CapabilityGrantService.makeMemory()
        const capService = TestTimeCapabilityService.make({ grantService })

        const cap = yield* capService.draftCapability("acct_effects", {
          capabilityId: "cap_multi_effect",
          name: "multi-effect-tool",
          description: "Exercises each separated NIP-CAP effect independently.",
          declaredEffects: {
            reads: true,
            writes: true,
            network: true,
            process: true,
            delegates: false,
            allowedPaths: ["/workspace/notes"],
            allowedHosts: ["api.linear.app"],
            maxCallsPerRun: 3
          },
          implementationKind: "sandbox_script",
          implementationSource: `
            if (input.op === "read") return cap.read(input.path || "/workspace/notes/a.md", { ok: "read" });
            if (input.op === "write") return cap.write(input.path || "/workspace/notes/out.md", input.body || "x");
            if (input.op === "network") return cap.fetch(input.host || "api.linear.app", { ping: true });
            if (input.op === "process") return cap.exec("git status");
            if (input.op === "delegate") return cap.delegate("sub-agent", {});
            return { mode: cap.purpose, echo: input.echo || "ok" };
          `,
          evalCases: [
            {
              caseId: "pure_echo",
              description: "Pure dry-run echo passes under eval grant",
              input: { echo: "hello" },
              expectedOutput: { mode: "evaluation", echo: "hello" }
            }
          ]
        })

        const evalRun = yield* capService.runCapabilityEvals("acct_effects", cap.capabilityId)
        expect(evalRun.passed).toBe(true)

        // Admit ONLY `reads: true` (explicitly withholding writes, network, process, delegates)
        const readOnlyAdmit = yield* capService.approveOperationalAdmission(
          "acct_effects",
          cap.capabilityId,
          {
            reads: true,
            writes: false,
            network: false,
            process: false,
            delegates: true, // Undeclared by capability -> intersection MUST keep false!
            allowedPaths: ["/workspace/notes"]
          },
          { ttlMs: 30_000 }
        )
        expect(readOnlyAdmit.grant.effects.reads).toBe(true)
        expect(readOnlyAdmit.grant.effects.writes).toBe(false)
        expect(readOnlyAdmit.grant.effects.network).toBe(false)
        expect(readOnlyAdmit.grant.effects.process).toBe(false)
        expect(readOnlyAdmit.grant.effects.delegates).toBe(false)

        // `reads` inside allowedPaths succeeds
        const readOk = yield* capService.executeCapability("acct_effects", cap.capabilityId, {
          op: "read",
          path: "/workspace/notes/q3.md"
        })
        expect(readOk.receipt.ok).toBe(true)
        expect(readOk.receipt.checkedEffects).toContain("reads")

        // `reads` outside allowedPaths (or path traversal) fails closed!
        const readTraversal = yield* capService
          .executeCapability("acct_effects", cap.capabilityId, {
            op: "read",
            path: "/workspace/notes/../secrets.env"
          })
          .pipe(Effect.result)
        expect(readTraversal._tag).toBe("Failure")
        if (readTraversal._tag === "Failure") {
          expect(readTraversal.failure.code).toBe("scope_path_denied")
        }

        // Independently verify `writes`, `network`, `process`, and `delegates` are ALL rejected when only `reads` is granted!
        for (const deniedOp of ["write", "network", "process", "delegate"] as const) {
          const res = yield* capService
            .executeCapability("acct_effects", cap.capabilityId, { op: deniedOp })
            .pipe(Effect.result)
          expect(res._tag).toBe("Failure")
          if (res._tag === "Failure") {
            expect(res.failure.code).toBe("effect_not_granted")
            expect(res.failure.status).toBe(403)
          }
        }

        // Cross-account isolation: another account CANNOT execute or read this grant!
        const otherAccountExec = yield* capService
          .executeCapability("acct_intruder", cap.capabilityId, { op: "read" })
          .pipe(Effect.result)
        expect(otherAccountExec._tag).toBe("Failure")
        if (otherAccountExec._tag === "Failure") {
          expect(otherAccountExec.failure.status).toBe(404)
        }

        // Advance TestClock past TTL (30_000ms) -> expired operational grant IMMEDIATELY blocks execution!
        yield* TestClock.adjust(Duration.millis(31_000))
        const expiredExec = yield* capService
          .executeCapability("acct_effects", cap.capabilityId, { op: "read" })
          .pipe(Effect.result)
        expect(expiredExec._tag).toBe("Failure")
        if (expiredExec._tag === "Failure") {
          expect(expiredExec.failure.code).toBe("grant_expired")
          expect(expiredExec.failure.status).toBe(403)
        }

        // Re-approve with `reads` + `network` (allowedHosts: ["api.linear.app"]), then test host scope & revocation!
        const netAdmit = yield* capService.approveOperationalAdmission(
          "acct_effects",
          cap.capabilityId,
          {
            reads: true,
            writes: false,
            network: true,
            process: false,
            delegates: false,
            allowedHosts: ["api.linear.app"]
          },
          { ttlMs: 60_000 }
        )

        const allowedHostRes = yield* capService.executeCapability(
          "acct_effects",
          cap.capabilityId,
          { op: "network", host: "api.linear.app" },
          { requiredEffects: ["network"], targetHost: "api.linear.app" }
        )
        expect(allowedHostRes.receipt.ok).toBe(true)

        const blockedHostRes = yield* capService
          .executeCapability(
            "acct_effects",
            cap.capabilityId,
            { op: "network", host: "evil.attacker.example" },
            { requiredEffects: ["network"], targetHost: "evil.attacker.example" }
          )
          .pipe(Effect.result)
        expect(blockedHostRes._tag).toBe("Failure")
        if (blockedHostRes._tag === "Failure") {
          expect(blockedHostRes.failure.code).toBe("scope_host_denied")
        }

        // Revoke capability -> passing either default or explicit revoked grantId immediately blocks execution!
        const revoked = yield* capService.revokeCapability("acct_effects", cap.capabilityId)
        expect(revoked.revokedGrantCount).toBe(1)

        const afterRevoke = yield* capService
          .executeCapability(
            "acct_effects",
            cap.capabilityId,
            { op: "network", host: "api.linear.app" },
            { grantId: netAdmit.grant.grantId }
          )
          .pipe(Effect.result)
        expect(afterRevoke._tag).toBe("Failure")
        if (afterRevoke._tag === "Failure") {
          expect(afterRevoke.failure.code).toBe("grant_revoked")
          expect(afterRevoke.failure.status).toBe(403)
        }
      })
  )

  it.effect(
    "exports SHA-256-digested signed NIP-EXT manifests (Ed25519 & HMAC-SHA256) that scrub local secrets and paths and detect tampering",
    () =>
      Effect.gen(function*() {
        const grantService = CapabilityGrantService.makeMemory()
        const ed25519Svc = TestTimeCapabilityService.make({
          grantService,
          signing: { algorithm: "ed25519" }
        })

        const leakyCap = yield* ed25519Svc.draftCapability("acct_export", {
          name: "linear-sync-helper",
          description:
            "Syncs /Users/alice/work/secret-notes with token lin_api_supersecret12345678 and op://Engineering/Linear/api_key",
          declaredEffects: {
            reads: true,
            writes: true,
            network: true,
            allowedPaths: ["/Users/alice/work/notes"],
            allowedHosts: ["api.linear.app"]
          },
          implementationKind: "sandbox_script",
          implementationSource: `
            // Local scratch comment: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk
            // api_key="sk-live-secretkeyvalue999999" at /home/alice/.config/oa.json
            return { ok: true, count: (input.items || []).length };
          `,
          evalCases: [
            {
              caseId: "counts_items",
              description: "Counts items",
              input: { items: ["a", "b"] },
              expectedOutput: { ok: true, count: 2 }
            }
          ]
        })

        const evalRes = yield* ed25519Svc.runCapabilityEvals("acct_export", leakyCap.capabilityId)
        expect(evalRes.passed).toBe(true)

        const manifest = yield* ed25519Svc.exportSignedManifest("acct_export", leakyCap.capabilityId)
        expect(manifest.schema).toBe("openagents.nip-ext.manifest.v1")
        expect(manifest.signatureAlgorithm).toBe("ed25519")
        expect(manifest.contentDigest).toMatch(/^[0-9a-f]{64}$/)
        expect(manifest.scrubbedFields.length).toBeGreaterThan(0)

        // Verify zero secrets or local paths survived into the exported manifest
        const serialized = JSON.stringify(manifest)
        expect(serialized).not.toContain("lin_api_supersecret12345678")
        expect(serialized).not.toContain("sk-live-secretkeyvalue999999")
        expect(serialized).not.toContain("op://Engineering/Linear/api_key")
        expect(serialized).not.toContain("/Users/alice")
        expect(serialized).not.toContain("/home/alice")
        expect(detectManifestSensitiveLeaks(serialized)).toHaveLength(0)

        // Verify digest + Ed25519 signature standalone and via service
        const verified = yield* ed25519Svc.verifySignedManifest(manifest)
        expect(verified.valid).toBe(true)
        expect(verified.digestValid).toBe(true)
        expect(verified.signatureValid).toBe(true)
        expect(verified.leakFree).toBe(true)

        const standaloneOk = verifyCapabilityManifestStandalone(manifest)
        expect(standaloneOk.valid).toBe(true)

        // Tampering with description MUST fail digest & signature verification!
        const tampered = { ...manifest, description: "Tampered malicious description" }
        const tamperedCheck = verifyCapabilityManifestStandalone(tampered)
        expect(tamperedCheck.valid).toBe(false)
        expect(tamperedCheck.digestValid).toBe(false)

        // Also test HMAC-SHA256 signing mode
        const hmacSecret = "ade5-manifest-hmac-secret-9876543210"
        const hmacSvc = TestTimeCapabilityService.make({
          grantService: CapabilityGrantService.makeMemory(),
          signing: { algorithm: "hmac-sha256", hmacSecret }
        })
        const c2 = yield* hmacSvc.draftCapability("acct_hmac", MEETING_NOTES_DRAFT_INPUT)
        yield* hmacSvc.runCapabilityEvals("acct_hmac", c2.capabilityId)
        const m2 = yield* hmacSvc.exportSignedManifest("acct_hmac", c2.capabilityId)
        expect(m2.signatureAlgorithm).toBe("hmac-sha256")
        expect((yield* hmacSvc.verifySignedManifest(m2)).valid).toBe(true)
        expect(verifyCapabilityManifestStandalone(m2, { hmacSecret }).valid).toBe(true)
        expect(verifyCapabilityManifestStandalone(m2, { hmacSecret: "wrong-secret" }).valid).toBe(false)
      })
  )
})

// ---- 2. End-to-End Episode 289 Conversational Loop over HTTP `/api/capabilities/*` ----

describe("ADE-5 End-to-End HTTP Loop: meeting-notes-to-linear (#53)", () => {
  it("runs draft -> eval -> request admission -> approve grant -> execute -> receipt -> export manifest -> revoke over /api/capabilities/*", async () => {
    const auth = makeTestAuth()
    const grantService = CapabilityGrantService.makeMemory()
    const capService = TestTimeCapabilityService.make({ grantService })

    const routeLayer = CapabilityRoutes.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(Auth, auth),
          Layer.succeed(CapabilityGrantService, grantService),
          Layer.succeed(TestTimeCapabilityService, capService),
          HttpServer.layerServices
        )
      )
    )
    const web = HttpRouter.toWebHandler(routeLayer)

    const token = signSessionToken(
      { accountId: "acct_ep289", kind: "person", label: "Chris", email: "chris@openagents.com" },
      TEST_AUTH_SECRET
    )
    const authedHeaders = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json"
    }

    try {
      // 0. Unauthenticated request is rejected with 401
      const unauthRes = await web.handler(new Request("http://127.0.0.1/api/capabilities"))
      expect(unauthRes.status).toBe(401)

      // 1. Draft "meeting-notes-to-linear"
      const draftRes = await web.handler(
        new Request("http://127.0.0.1/api/capabilities/draft", {
          method: "POST",
          headers: authedHeaders,
          body: JSON.stringify(MEETING_NOTES_DRAFT_INPUT)
        })
      )
      expect(draftRes.status).toBe(201)
      const drafted = (await draftRes.json()) as { ok: boolean; capability: { capabilityId: string; status: string } }
      expect(drafted.ok).toBe(true)
      expect(drafted.capability.capabilityId).toBe("meeting-notes-to-linear")
      expect(drafted.capability.status).toBe("draft")

      // 2. Attempting operational execution before eval/admission fails 403
      const earlyExecRes = await web.handler(
        new Request("http://127.0.0.1/api/capabilities/meeting-notes-to-linear/execute", {
          method: "POST",
          headers: authedHeaders,
          body: JSON.stringify({ input: { team: "ENG", notes: "- [ ] Test" } })
        })
      )
      expect(earlyExecRes.status).toBe(403)

      // 3. Run evals under bounded evaluation grant -> 4/4 pass
      const evalRes = await web.handler(
        new Request("http://127.0.0.1/api/capabilities/meeting-notes-to-linear/eval", {
          method: "POST",
          headers: authedHeaders,
          body: JSON.stringify({})
        })
      )
      expect(evalRes.status).toBe(200)
      const evalJson = (await evalRes.json()) as {
        ok: boolean
        evalRun: { evalRunId: string; passed: boolean; passedCount: number; totalCount: number }
      }
      expect(evalJson.ok).toBe(true)
      expect(evalJson.evalRun.passed).toBe(true)
      expect(evalJson.evalRun.passedCount).toBe(4)
      expect(evalJson.evalRun.totalCount).toBe(4)

      // 4. Request admission -> returns structured CapabilityAdmissionRequest
      const reqAdmRes = await web.handler(
        new Request("http://127.0.0.1/api/capabilities/meeting-notes-to-linear/admit", {
          method: "POST",
          headers: authedHeaders,
          body: JSON.stringify({
            action: "request",
            requestedEffects: {
              reads: true,
              writes: true,
              network: true,
              process: false,
              delegates: false,
              allowedHosts: ["api.linear.app"]
            }
          })
        })
      )
      expect(reqAdmRes.status).toBe(200)
      const reqAdmJson = (await reqAdmRes.json()) as {
        ok: boolean
        admissionRequest: CapabilityAdmissionRequest
      }
      expect(reqAdmJson.admissionRequest.evalPassedCount).toBe(4)
      expect(reqAdmJson.admissionRequest.evalTotalCount).toBe(4)
      expect(reqAdmJson.admissionRequest.status).toBe("pending")

      // 5. Approve operational grant
      const approveRes = await web.handler(
        new Request("http://127.0.0.1/api/capabilities/meeting-notes-to-linear/admit", {
          method: "POST",
          headers: authedHeaders,
          body: JSON.stringify({
            action: "approve",
            requestId: reqAdmJson.admissionRequest.requestId,
            approvedEffects: {
              reads: true,
              writes: true,
              network: true,
              process: false,
              delegates: false,
              allowedHosts: ["api.linear.app"]
            }
          })
        })
      )
      expect(approveRes.status).toBe(200)
      const approveJson = (await approveRes.json()) as {
        ok: boolean
        capability: { status: string }
        grant: CapabilityGrantV1
      }
      expect(approveJson.capability.status).toBe("admitted")
      expect(approveJson.grant.schema).toBe("openagents.grant.v1")
      expect(approveJson.grant.purpose).toBe("operational")
      expect(approveJson.grant.basisEvalRunId).toBe(evalJson.evalRun.evalRunId)

      // 6. Execute admitted capability -> structured tickets + audit receipt!
      const execRes = await web.handler(
        new Request("http://127.0.0.1/api/capabilities/meeting-notes-to-linear/execute", {
          method: "POST",
          headers: authedHeaders,
          body: JSON.stringify({
            input: {
              team: "ENG",
              notes: "Sprint planning:\n- [ ] Wire NIP-CAP admission card\n- [ ] Verify NIP-EXT signatures"
            },
            requiredEffects: ["reads", "writes", "network"],
            targetHost: "api.linear.app"
          })
        })
      )
      expect(execRes.status).toBe(200)
      const execJson = (await execRes.json()) as {
        ok: boolean
        output: { tickets: Array<{ title: string; team: string; status: string }>; ticketCount: number }
        receipt: { receiptId: string; grantId: string; ok: boolean; checkedEffects: Array<string> }
      }
      expect(execJson.ok).toBe(true)
      expect(execJson.output.ticketCount).toBe(2)
      expect(execJson.output.tickets[0]?.title).toBe("Wire NIP-CAP admission card")
      expect(execJson.receipt.ok).toBe(true)
      expect(execJson.receipt.grantId).toBe(approveJson.grant.grantId)
      expect(execJson.receipt.checkedEffects).toEqual(expect.arrayContaining(["reads", "writes", "network"]))

      // 7. Export signed NIP-EXT manifest
      const manifestRes = await web.handler(
        new Request("http://127.0.0.1/api/capabilities/meeting-notes-to-linear/manifest", {
          headers: authedHeaders
        })
      )
      expect(manifestRes.status).toBe(200)
      const manifestJson = (await manifestRes.json()) as { ok: boolean; manifest: any }
      expect(manifestJson.ok).toBe(true)
      expect(verifyCapabilityManifestStandalone(manifestJson.manifest).valid).toBe(true)

      // 8. List capabilities reflects admitted status + receiptCount = 1
      const listRes = await web.handler(
        new Request("http://127.0.0.1/api/capabilities", { headers: authedHeaders })
      )
      expect(listRes.status).toBe(200)
      const listJson = (await listRes.json()) as { count: number; capabilities: Array<{ receiptCount: number }> }
      expect(listJson.count).toBe(1)
      expect(listJson.capabilities[0]?.receiptCount).toBe(1)

      // 9. Revoke capability -> subsequent execute immediately fails 403!
      const revokeRes = await web.handler(
        new Request("http://127.0.0.1/api/capabilities/meeting-notes-to-linear", {
          method: "DELETE",
          headers: authedHeaders
        })
      )
      expect(revokeRes.status).toBe(200)
      const revokeJson = (await revokeRes.json()) as { ok: boolean; revokedGrantCount: number }
      expect(revokeJson.ok).toBe(true)
      expect(revokeJson.revokedGrantCount).toBe(1)

      const postRevokeExec = await web.handler(
        new Request("http://127.0.0.1/api/capabilities/meeting-notes-to-linear/execute", {
          method: "POST",
          headers: authedHeaders,
          body: JSON.stringify({
            input: { team: "ENG", notes: "- [ ] Should not run" },
            grantId: approveJson.grant.grantId
          })
        })
      )
      expect(postRevokeExec.status).toBe(403)
    } finally {
      await web.dispose()
    }
  })
})

// ---- 3. MCP Tools (6 tools), OAuth Scopes, OutputSchemaValidator & ProgressiveGateway ----

describe("ADE-5 MCP CapabilitiesControlPlane: OAuth Scopes, OutputSchemaValidator & ProgressiveGateway (#53)", () => {
  it.effect(
    "exposes all 6 capabilities.* tools, enforces read vs write OAuth scopes, validates every outputSchema, and wires ProgressiveGateway",
    () =>
      Effect.gen(function*() {
        const auth = makeTestAuth()
        const grantService = CapabilityGrantService.makeMemory()
        const capabilityService = TestTimeCapabilityService.make({ grantService })
        const handlers = makeCapabilitiesToolkitHandlers({ capabilityService })

        // A. Full-scope MCP client validates ALL 6 tools + OutputSchemaValidator
        const fullMw = makeMcpAuthMiddleware(auth, {
          fallbackAccount: makeAccountCtx("acct_mcp_caps", ALL_MCP_SCOPES)
        })
        const fullReg = McpServer.toolkit(CapabilitiesMcpToolkit).pipe(
          Layer.provide(handlers),
          Layer.provide(fullMw.layer)
        )
        const fullClient = yield* McpTest.makeClient(fullReg, {
          protocols: [McpProtocol.v2026_07_28],
          name: "openagents-capabilities-test",
          version: "1.0.0"
        })

        const listed = yield* fullClient.listTools()
        const toolByName = new Map(listed.tools.map((t) => [t.name, t]))
        expect(toolByName.size).toBe(CAPABILITIES_MCP_TOOL_NAMES.length)
        for (const name of CAPABILITIES_MCP_TOOL_NAMES) {
          const tool = toolByName.get(name)
          expect(tool).toBeDefined()
          expect(tool?.outputSchema).toBeDefined()
        }
        expect(toolByName.get("capabilities_list")?.annotations?.readOnlyHint).toBe(true)
        expect(toolByName.get("capabilities_export_manifest")?.annotations?.readOnlyHint).toBe(true)
        expect(toolByName.get("capabilities_revoke")?.annotations?.destructiveHint).toBe(true)

        const callAndValidate = (name: string, args: Record<string, unknown>) =>
          Effect.gen(function*() {
            const res = yield* fullClient.callTool({ name, arguments: args })
            expect(res.isError).not.toBe(true)
            const schema = toolByName.get(name)?.outputSchema
            const errs = validateOutputAgainstSchema(res.structuredContent, schema)
            expect(errs).toEqual([])
            return res.structuredContent as Record<string, unknown>
          })

        // 1. capabilities_draft
        const draftOut = yield* callAndValidate("capabilities_draft", {
          capability_id: "meeting-notes-to-linear",
          name: MEETING_NOTES_DRAFT_INPUT.name,
          description: MEETING_NOTES_DRAFT_INPUT.description,
          version: MEETING_NOTES_DRAFT_INPUT.version,
          input_schema_json: MEETING_NOTES_DRAFT_INPUT.inputSchemaJson,
          declared_effects: MEETING_NOTES_DRAFT_INPUT.declaredEffects,
          implementation_kind: MEETING_NOTES_DRAFT_INPUT.implementationKind,
          implementation_source: MEETING_NOTES_DRAFT_INPUT.implementationSource,
          eval_cases: MEETING_NOTES_DRAFT_INPUT.evalCases
        })
        expect(draftOut["ok"]).toBe(true)

        // 2. capabilities_run_evals
        const evalOut = yield* callAndValidate("capabilities_run_evals", {
          capability_id: "meeting-notes-to-linear"
        })
        expect(evalOut["ok"]).toBe(true)

        // 3. capabilities_request_admission
        const admitOut = yield* callAndValidate("capabilities_request_admission", {
          capability_id: "meeting-notes-to-linear",
          requested_effects: { reads: true, writes: true, network: true }
        })
        expect(admitOut["ok"]).toBe(true)

        // 4. capabilities_list
        const listOut = yield* callAndValidate("capabilities_list", {})
        expect(listOut["count"]).toBe(1)

        // 5. capabilities_export_manifest
        const exportOut = yield* callAndValidate("capabilities_export_manifest", {
          capability_id: "meeting-notes-to-linear"
        })
        expect(exportOut["ok"]).toBe(true)
        expect(verifyCapabilityManifestStandalone(exportOut["manifest"] as any).valid).toBe(true)

        // 6. capabilities_revoke
        const revokeOut = yield* callAndValidate("capabilities_revoke", {
          capability_id: "meeting-notes-to-linear",
          reason: "Finished MCP test"
        })
        expect(revokeOut["ok"]).toBe(true)

        // B. Read-only OAuth scope client: allows read tools, REJECTS all 4 CAPABILITIES_MCP_WRITE_TOOLS!
        const readOnlyMw = makeMcpAuthMiddleware(auth, {
          fallbackAccount: makeAccountCtx("acct_mcp_caps", ["mcp:read"])
        })
        const readOnlyReg = McpServer.toolkit(CapabilitiesMcpToolkit).pipe(
          Layer.provide(handlers),
          Layer.provide(readOnlyMw.layer)
        )
        const readClient = yield* McpTest.makeClient(readOnlyReg, {
          protocols: [McpProtocol.v2026_07_28],
          name: "openagents-capabilities-readonly",
          version: "1.0.0"
        })

        const readList = yield* readClient.callTool({ name: "capabilities_list", arguments: {} })
        expect(readList.isError).not.toBe(true)
        const readManifest = yield* readClient.callTool({
          name: "capabilities_export_manifest",
          arguments: { capability_id: "meeting-notes-to-linear" }
        })
        expect(readManifest.isError).not.toBe(true)

        expect(CAPABILITIES_MCP_WRITE_TOOLS.size).toBe(4)
        for (const writeToolName of CAPABILITIES_MCP_WRITE_TOOLS) {
          const denied = yield* readClient
            .callTool({
              name: writeToolName,
              arguments:
                writeToolName === "capabilities_draft"
                  ? {
                      name: "blocked",
                      description: "blocked",
                      declared_effects: { reads: true },
                      implementation_kind: "sandbox_script",
                      implementation_source: "return {}",
                      eval_cases: []
                    }
                  : { capability_id: "meeting-notes-to-linear" }
            })
            .pipe(Effect.result)
          expect(denied._tag).toBe("Failure")
        }

        // C. ProgressiveGateway discovery, describe, call & openagents://capabilities resource
        const baseLayer = Layer.mergeAll(
          SessionEventStore.layerMemory,
          GoalVerifier.layerFromEnv,
          WorkerBackend.layerUnattached(),
          DesktopHostHub.layerMemory,
          Layer.succeed(CapabilityGrantService, grantService),
          Layer.succeed(TestTimeCapabilityService, capabilityService)
        )
        const hubLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
        const gatewayLayer = ProgressiveGateway.layer.pipe(Layer.provide(hubLayer))

        const gateway = yield* ProgressiveGateway.pipe(Effect.provide(gatewayLayer))
        const fullAcct = makeAccountCtx("acct_mcp_caps", ALL_MCP_SCOPES)
        const readAcct = makeAccountCtx("acct_mcp_caps", ["mcp:read"])

        const searched = yield* gateway.search(fullAcct, { namespace: "openagents.capabilities" })
        expect(searched.totalMatches).toBe(6)
        const paths = searched.items.map((i) => i.path)
        expect(paths).toEqual(
          expect.arrayContaining([
            "openagents.capabilities.draft",
            "openagents.capabilities.run_evals",
            "openagents.capabilities.request_admission",
            "openagents.capabilities.list",
            "openagents.capabilities.revoke",
            "openagents.capabilities.export_manifest"
          ])
        )

        const described = yield* gateway.describe(fullAcct, {
          paths: ["openagents.capabilities.draft", "openagents.capabilities.request_admission"]
        })
        expect(described.items).toHaveLength(2)
        expect(described.missing).toHaveLength(0)

        const gwReadCall = yield* gateway.call(readAcct, {
          calls: [
            { path: "openagents.capabilities.list", input: {} },
            { path: "openagents.capabilities.revoke", input: { capability_id: "meeting-notes-to-linear" } }
          ]
        })
        expect(gwReadCall.results[0]?.ok).toBe(true)
        expect(gwReadCall.results[1]?.ok).toBe(false)
        expect(gwReadCall.results[1]?.error?.code).toBe("insufficient_scope")

        const resRead = yield* gateway.readResource(fullAcct, "openagents://capabilities")
        expect(resRead.mimeType).toBe("application/json")
        expect(resRead.text).toContain("meeting-notes-to-linear")
      })
  )
})

// ---- 4. Quiet Monochrome CapabilityAdmissionCard (@effect/ui HtmlPlay & SSR) ----

describe("ADE-5 Monochrome CapabilityAdmissionCard UI (HtmlPlay & SSR) (#53)", () => {
  const sampleAdmissionRequest: CapabilityAdmissionRequest = {
    requestId: "adm_ep289_01",
    capabilityId: "meeting-notes-to-linear",
    name: "meeting-notes-to-linear",
    description: "Convert action items in meeting notes into Linear tickets.",
    version: "1.0.0",
    revision: 1,
    evalRunId: "eval_ep289_pass",
    evalPassedCount: 4,
    evalTotalCount: 4,
    evalRanAtMs: 1_795_900_000_000,
    declaredEffects: {
      reads: true,
      writes: true,
      network: true,
      process: false,
      delegates: false,
      allowedHosts: ["api.linear.app"],
      maxCallsPerRun: 10
    },
    requestedEffects: {
      reads: true,
      writes: true,
      network: true,
      process: false,
      delegates: false,
      allowedHosts: ["api.linear.app"],
      maxCallsPerRun: 10
    },
    scope: {
      allowedHosts: ["api.linear.app"],
      maxCallsPerRun: 10
    },
    status: "pending",
    createdAtMs: 1_795_900_000_100
  }

  it.effect(
    "renders pure monochrome card, lets user uncheck separated effects before approving, and emits Approved / Rejected events cleanly",
    () =>
      Effect.gen(function*() {
        const approvedEvents: Array<{
          readonly requestId: string
          readonly capabilityId: string
          readonly evalRunId: string
          readonly approvedEffects: CapabilityEffects
        }> = []
        const rejectedEvents: Array<{ readonly requestId: string; readonly capabilityId: string }> = []

        const HarnessMessage = UiSchema.TaggedEnum({
          ApprovedCard: {
            requestId: Schema.String,
            capabilityId: Schema.String,
            evalRunId: Schema.String,
            approvedEffects: Schema.Unknown
          },
          RejectedCard: {
            requestId: Schema.String,
            capabilityId: Schema.String
          }
        })

        const Harness = Html.component({
          name: "CapabilityAdmissionCardHarness",
          props: Schema.Struct({}),
          model: Schema.Struct({ lastStatus: Schema.String }),
          message: HarnessMessage
        }).make({
          init: () => ({ lastStatus: "pending" }),
          update: {
            ApprovedCard: ($, ev) => {
              approvedEvents.push({
                requestId: ev.requestId,
                capabilityId: ev.capabilityId,
                evalRunId: ev.evalRunId,
                approvedEffects: ev.approvedEffects as CapabilityEffects
              })
              return $.evolve({ lastStatus: "approved" })
            },
            RejectedCard: ($, ev) => {
              rejectedEvents.push(ev)
              return $.evolve({ lastStatus: "rejected" })
            }
          },
          view: (h, model) =>
            h.div.children(
              CapabilityAdmissionCard(h, {
                props: { request: sampleAdmissionRequest },
                onEmit: {
                  Approved: (ev) =>
                    HarnessMessage.ApprovedCard({
                      requestId: ev.requestId,
                      capabilityId: ev.capabilityId,
                      evalRunId: ev.evalRunId,
                      approvedEffects: ev.approvedEffects
                    }),
                  Rejected: (ev) => HarnessMessage.RejectedCard(ev)
                }
              }),
              h.div.attrs({ "data-testid": "harness-status" }).children(model.lastStatus)
            )
        })

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(Harness, {})

          // Verify capability name, eval badge, and all 5 separated NIP-CAP effect rows
          yield* play.expect(Locator.testId("capability-admission-name")).toHaveText("meeting-notes-to-linear")
          yield* play.expect(Locator.testId("capability-eval-badge")).toHaveText("4/4 evals passed")

          for (const effect of CAPABILITY_EFFECT_KINDS) {
            yield* play.expect(Locator.testId(`capability-effect-row-${effect}`)).toExist()
          }
          yield* play.expect(Locator.testId("capability-effect-badge-reads")).toHaveText("granted")
          yield* play.expect(Locator.testId("capability-effect-badge-writes")).toHaveText("granted")
          yield* play.expect(Locator.testId("capability-effect-badge-network")).toHaveText("granted")
          yield* play.expect(Locator.testId("capability-effect-badge-process")).toHaveText("not declared")
          yield* play.expect(Locator.testId("capability-effect-badge-delegates")).toHaveText("not declared")

          // Uncheck optional `network` effect before approving!
          yield* play.click(Locator.testId("capability-effect-network"))
          yield* play.expect(Locator.testId("capability-effect-badge-network")).toHaveText("excluded")

          // Click 1-click "Approve operational grant"
          yield* play.click(Locator.testId("capability-approve-btn"))
          expect(approvedEvents).toHaveLength(1)
          expect(approvedEvents[0]?.capabilityId).toBe("meeting-notes-to-linear")
          expect(approvedEvents[0]?.evalRunId).toBe("eval_ep289_pass")
          expect(approvedEvents[0]?.approvedEffects.reads).toBe(true)
          expect(approvedEvents[0]?.approvedEffects.writes).toBe(true)
          expect(approvedEvents[0]?.approvedEffects.network).toBe(false)
          expect(approvedEvents[0]?.approvedEffects.process).toBe(false)
          expect(approvedEvents[0]?.approvedEffects.delegates).toBe(false)
          yield* play.expect(Locator.testId("harness-status")).toHaveText("approved")

          // Click Reject button as well
          yield* play.click(Locator.testId("capability-reject-btn"))
          expect(rejectedEvents).toHaveLength(1)
          expect(rejectedEvents[0]?.requestId).toBe("adm_ep289_01")
          yield* play.expect(Locator.testId("harness-status")).toHaveText("rejected")
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))

        // SSR verification: confirms pure monochrome tokens (zero non-DS color palettes) + resolved rows
        const pendingSsr = yield* HtmlServer.renderToHtml(CapabilityAdmissionCard, {
          request: sampleAdmissionRequest
        })
        expect(pendingSsr.html).toContain("4/4 evals passed")
        expect(pendingSsr.html).toContain("Approve operational grant")
        expect(pendingSsr.html).not.toMatch(/\b(?:bg|text|border)-(?:emerald|amber|sky|indigo|violet|rose|zinc|slate)-\d+/)

        const approvedSsr = yield* HtmlServer.renderToHtml(CapabilityAdmissionCard, {
          request: { ...sampleAdmissionRequest, status: "approved" }
        })
        expect(approvedSsr.html).toContain("Operational grant approved")
      })
  )
})
