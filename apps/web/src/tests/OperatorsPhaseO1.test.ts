import { describe, expect, it } from "@effect/vitest"
import {
  Clock,
  ConfigProvider,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Ref
} from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { TestClock } from "effect/testing"
import { makeTestApiHttpClientLayer } from "@openagentsinc/shared/effect-http-client.ts"
import { Auth } from "../server/Auth.ts"
import {
  OperatorInboxService,
  signOperatorEmailWebhook
} from "../server/OperatorInboxService.ts"
import { OperatorRoleService } from "../server/OperatorRoleService.ts"
import { PromiseLedgerService } from "../server/PromiseLedgerService.ts"
import { makeProviderVaultKeyRing } from "../server/ProviderVaultCrypto.ts"
import {
  operatorServerEnvConfig,
  type OperatorServerEnvConfig
} from "../server/ServerEnvConfig.ts"
import {
  HOST_MANAGED_CREDENTIAL_PLACEHOLDER,
  makeSlackCredentialProxy
} from "../server/slack/SlackCredentialProxy.ts"
import { OperatorInboxRoutes } from "../server/routes/operatorInboxRoutes.ts"
import { OperatorRolesRoutes } from "../server/routes/operatorRolesRoutes.ts"

const makeBaseOperatorLayers = (opts?: {
  readonly inboxConfig?: OperatorServerEnvConfig | undefined
  readonly closureVerifier?: (promise: { readonly promiseId: string }) => Effect.Effect<{
    readonly verified: boolean
    readonly evidenceRef?: string | undefined
  }>
  readonly httpHandler?: Parameters<typeof makeTestApiHttpClientLayer>[0]
}) => {
  const promiseLayer = PromiseLedgerService.makeLayer(
    opts?.closureVerifier ? { closureVerifier: opts.closureVerifier } : {}
  )
  const roleLayer = OperatorRoleService.Live.pipe(Layer.provideMerge(promiseLayer))
  const httpLayer = makeTestApiHttpClientLayer(
    opts?.httpHandler ??
      (() => ({
        status: 200,
        body: { id: "resend_msg_default" }
      }))
  )
  const inboxLayer = OperatorInboxService.makeLayer(
    opts?.inboxConfig ? { config: opts.inboxConfig } : undefined
  ).pipe(Layer.provideMerge(Layer.mergeAll(roleLayer, httpLayer)))
  return inboxLayer
}

describe("Company-Aligned Operators Phase O1 (#14563)", () => {
  describe("1. Dual-Identity #authority Enforcement in SlackCredentialProxy (I1-I5)", () => {
    it("hard-denies personal OAuth on ambient/email/cron/handoff turns with immutable audit receipt and allows untainted owner explicit request", async () => {
      const keyRing = makeProviderVaultKeyRing({
        activeVersion: "v1",
        keys: { v1: "test-vault-secret-for-operators-phase-o1-32bytes" }
      })
      const proxy = makeSlackCredentialProxy({
        keyRing,
        signingSecret: "test-signing-secret"
      })
      proxy.registerProviderManifest({
        pluginName: "github",
        domains: ["api.github.com"],
        userOAuthEnabled: true,
        serviceAccountAllowedOperations: ["list_prs", "open_pr"]
      })
      proxy.connectServiceAccount({
        teamId: "team_1",
        pluginName: "github",
        connectedByAdminEmail: "admin@acme.com",
        accessToken: "svc_tok_github_123"
      })
      proxy.connectActorOAuthToken({
        teamId: "team_1",
        accountId: "acct_alice",
        pluginName: "github",
        accessToken: "alice_personal_oauth_secret"
      })

      // Ambient turn attempting personal OAuth -> HARD DENY + immutable audit receipt
      const ambientDenied = await proxy.evaluateAndInjectEgress({
        teamId: "team_1",
        accountId: "acct_alice",
        slackUserId: "U_ALICE",
        conversationKey: "C01:ambient",
        publicOrigin: "https://openagents.com",
        targetUrl: "https://api.github.com/repos/acme/app/pulls",
        method: "GET",
        headers: { Authorization: `Bearer ${HOST_MANAGED_CREDENTIAL_PLACEHOLDER}` },
        operationName: "list_prs",
        operatorContext: {
          triggerKind: "ambient_channel",
          requesterAccountId: "acct_alice",
          tokenOwnerAccountId: "acct_alice",
          requestedPrincipal: "requester_personal_oauth",
          sessionTainted: false,
          allowPersonalConn: true,
          toolPreviouslyApprovedForOperator: true,
          actionBlastRadius: "read_only"
        }
      })
      expect(ambientDenied.decision).toBe("deny")
      if (ambientDenied.decision === "deny") {
        expect(ambientDenied.code).toBe("personal_oauth_forbidden_for_trigger_or_taint")
        expect(ambientDenied.auditEvent?.policyDecision).toBe("deny")
        expect(ambientDenied.auditEvent?.policyReason).toBe(
          "personal_oauth_forbidden_for_trigger_or_taint"
        )
      }

      // Inbound email turn with service account -> ADMIT service_account (never injects Alice's personal token!)
      const emailSvc = await proxy.evaluateAndInjectEgress({
        teamId: "team_1",
        accountId: "acct_alice",
        slackUserId: "U_ALICE",
        conversationKey: "email:1",
        publicOrigin: "https://openagents.com",
        targetUrl: "https://api.github.com/repos/acme/app/pulls",
        method: "GET",
        headers: { Authorization: `Bearer ${HOST_MANAGED_CREDENTIAL_PLACEHOLDER}` },
        operationName: "list_prs",
        operatorContext: {
          triggerKind: "inbound_email",
          requesterAccountId: null,
          tokenOwnerAccountId: null,
          requestedPrincipal: "service_account",
          sessionTainted: true,
          allowPersonalConn: false,
          toolPreviouslyApprovedForOperator: true,
          actionBlastRadius: "read_only"
        }
      })
      expect(emailSvc.decision).toBe("inject")
      if (emailSvc.decision === "inject") {
        expect(emailSvc.accountKind).toBe("service_account")
        expect(emailSvc.injectedHeaders["Authorization"]).toBe("Bearer svc_tok_github_123")
      }

      // Explicit untainted request by token owner -> ADMIT actor personal OAuth
      const explicitOk = await proxy.evaluateAndInjectEgress({
        teamId: "team_1",
        accountId: "acct_alice",
        slackUserId: "U_ALICE",
        conversationKey: "DM:alice",
        publicOrigin: "https://openagents.com",
        targetUrl: "https://api.github.com/repos/acme/app/pulls",
        method: "POST",
        headers: { Authorization: `Bearer ${HOST_MANAGED_CREDENTIAL_PLACEHOLDER}` },
        operationName: "open_pr",
        operatorContext: {
          triggerKind: "explicit_user_request",
          requesterAccountId: "acct_alice",
          tokenOwnerAccountId: "acct_alice",
          requestedPrincipal: "requester_personal_oauth",
          sessionTainted: false,
          allowPersonalConn: true,
          toolPreviouslyApprovedForOperator: true,
          actionBlastRadius: "internal_write"
        }
      })
      expect(explicitOk.decision).toBe("inject")
      if (explicitOk.decision === "inject") {
        expect(explicitOk.accountKind).toBe("actor")
        expect(explicitOk.injectedHeaders["Authorization"]).toBe(
          "Bearer alice_personal_oauth_secret"
        )
      }

      // I2 first-use tool consent gate on unapproved write
      const firstUse = await proxy.evaluateAndInjectEgress({
        teamId: "team_1",
        accountId: "acct_alice",
        slackUserId: "U_ALICE",
        conversationKey: "C01:firstuse",
        publicOrigin: "https://openagents.com",
        targetUrl: "https://api.github.com/repos/acme/app/pulls",
        method: "POST",
        headers: { Authorization: `Bearer ${HOST_MANAGED_CREDENTIAL_PLACEHOLDER}` },
        operationName: "open_pr",
        operatorContext: {
          triggerKind: "ambient_channel",
          sessionTainted: false,
          allowPersonalConn: false,
          toolPreviouslyApprovedForOperator: false,
          actionBlastRadius: "internal_write"
        }
      })
      expect(firstUse.decision).toBe("deny")
      if (firstUse.decision === "deny") {
        expect(firstUse.code).toBe("first_use_tool_consent")
      }

      // I3 tainted write strip & I4 high-stakes gate
      const taintedWrite = await proxy.evaluateAndInjectEgress({
        teamId: "team_1",
        accountId: "acct_alice",
        slackUserId: "U_ALICE",
        conversationKey: "C01:tainted",
        publicOrigin: "https://openagents.com",
        targetUrl: "https://api.github.com/repos/acme/app/pulls",
        method: "POST",
        headers: { Authorization: `Bearer ${HOST_MANAGED_CREDENTIAL_PLACEHOLDER}` },
        operationName: "open_pr",
        operatorContext: {
          triggerKind: "inbound_email",
          sessionTainted: true,
          allowPersonalConn: false,
          toolPreviouslyApprovedForOperator: true,
          actionBlastRadius: "external_world_write"
        }
      })
      expect(taintedWrite.decision).toBe("deny")
      if (taintedWrite.decision === "deny") {
        expect(taintedWrite.code).toBe("tainted_session_requires_internal_human_signoff")
      }

      const highStakes = await proxy.evaluateAndInjectEgress({
        teamId: "team_1",
        accountId: "acct_alice",
        slackUserId: "U_ALICE",
        conversationKey: "C01:infra",
        publicOrigin: "https://openagents.com",
        targetUrl: "https://api.github.com/repos/acme/app/pulls",
        method: "DELETE",
        headers: { Authorization: `Bearer ${HOST_MANAGED_CREDENTIAL_PLACEHOLDER}` },
        operationName: "open_pr",
        operatorContext: {
          triggerKind: "explicit_user_request",
          requesterAccountId: "acct_alice",
          tokenOwnerAccountId: "acct_alice",
          requestedPrincipal: "service_account",
          sessionTainted: false,
          allowPersonalConn: false,
          toolPreviouslyApprovedForOperator: true,
          actionBlastRadius: "high_stakes_people_or_infra"
        }
      })
      expect(highStakes.decision).toBe("deny")
      if (highStakes.decision === "deny") {
        expect(highStakes.code).toBe("mandatory_authorized_human_review")
      }

      expect(proxy.listMcpToolAuditEvents(20).length).toBeGreaterThanOrEqual(6)
    })
  })

  describe("2. OperatorRoleService & Multi-Operator Handoff Invariants", () => {
    it.effect("instantiates templates, runs discovery, enforces handoff depth<=3 / cycle / monotonic taint, and closes correlated promises", () =>
      Effect.gen(function*() {
        const roles = yield* OperatorRoleService
        const promises = yield* PromiseLedgerService

        const csHired = yield* roles.hireOperator("team_acme", "acct_founder", {
          templateId: "customer_success",
          runOnboardingDiscovery: true
        })
        expect(csHired.operator.operatorId.startsWith("opr_")).toBe(true)
        expect(csHired.operator.managedAgentId.startsWith("agent_")).toBe(true)
        expect(csHired.discovery).not.toBeNull()
        expect(csHired.discovery!.createdPromiseIds.length).toBeGreaterThanOrEqual(1)

        const engHired = yield* roles.hireOperator("team_acme", "acct_founder", {
          templateId: "product_engineering"
        })
        const docsHired = yield* roles.hireOperator("team_acme", "acct_founder", {
          templateId: "devrel_docs"
        })
        const infraHired = yield* roles.hireOperator("team_acme", "acct_founder", {
          templateId: "compute_infra"
        })

        // Hop 1 (tainted external CS input -> Eng) -> awaits human approval, monotonic taint=true
        const hop1 = yield* roles.dispatchHandoff("team_acme", {
          fromOperatorId: csHired.operator.operatorId,
          toOperatorId: engHired.operator.operatorId,
          title: "Fix customer OAuth redirect bug",
          evidenceLinks: ["https://slack.com/archives/C_CS/p1"],
          scopedProblemStatement: "Redirect fails on subdomain",
          acceptanceCriteria: ["Regression test added"],
          tainted: true
        })
        expect(hop1.depth).toBe(1)
        expect(hop1.tainted).toBe(true)
        expect(hop1.status).toBe("awaiting_human_approval")

        // Cycle attempt (Eng -> CS with parentHandoffId = hop1) -> rejected!
        const cycleErr = yield* roles
          .dispatchHandoff("team_acme", {
            fromOperatorId: engHired.operator.operatorId,
            toOperatorId: csHired.operator.operatorId,
            parentHandoffId: hop1.handoffId,
            title: "Bounce back to CS",
            evidenceLinks: [],
            scopedProblemStatement: "Cycle test",
            acceptanceCriteria: [],
            tainted: false
          })
          .pipe(Effect.flip)
        expect(cycleErr.code).toBe("handoff_cycle_detected")

        // Hop 2 (Eng -> Docs, req.tainted = false, inherits tainted=true monotonically from hop1!)
        const hop2 = yield* roles.dispatchHandoff("team_acme", {
          fromOperatorId: engHired.operator.operatorId,
          toOperatorId: docsHired.operator.operatorId,
          parentHandoffId: hop1.handoffId,
          title: "Update OAuth redirect docs",
          evidenceLinks: [],
          scopedProblemStatement: "Document subdomain config",
          acceptanceCriteria: ["Docs updated"],
          tainted: false
        })
        expect(hop2.depth).toBe(2)
        expect(hop2.tainted).toBe(true)

        // Hop 3 (Docs -> Infra) succeeds at exact cap depth=3
        const hop3 = yield* roles.dispatchHandoff("team_acme", {
          fromOperatorId: docsHired.operator.operatorId,
          toOperatorId: infraHired.operator.operatorId,
          parentHandoffId: hop2.handoffId,
          title: "Verify edge proxy headers",
          evidenceLinks: [],
          scopedProblemStatement: "Check proxy headers",
          acceptanceCriteria: ["Proxy verified"],
          tainted: false
        })
        expect(hop3.depth).toBe(3)
        expect(hop3.tainted).toBe(true)

        // Hop 4 exceeds MAX_OPERATOR_HANDOFF_DEPTH (3) -> rejected!
        const depthErr = yield* roles
          .dispatchHandoff("team_acme", {
            fromOperatorId: infraHired.operator.operatorId,
            toOperatorId: engHired.operator.operatorId,
            parentHandoffId: hop3.handoffId,
            title: "Too deep",
            evidenceLinks: [],
            scopedProblemStatement: "Exceeds max depth",
            acceptanceCriteria: [],
            tainted: false
          })
          .pipe(Effect.flip)
        expect(depthErr.code).toBe("handoff_depth_exceeded")

        // Closed-loop completion verifies sender's correlated promise
        const completed = yield* roles.completeHandoff(
          "team_acme",
          hop1.handoffId,
          "https://github.com/OpenAgentsInc/openagents/pull/14563"
        )
        expect(completed.status).toBe("completed")
        const correlatedPromise = yield* promises.getPromise(
          "team_acme",
          hop1.correlationPromiseId
        )
        expect(correlatedPromise.status).toBe("verified_done")
        expect(correlatedPromise.closedEvidenceRef).toBe(
          "https://github.com/OpenAgentsInc/openagents/pull/14563"
        )
      }).pipe(Effect.provide(makeBaseOperatorLayers()))
    )
  })

  describe("3. PromiseLedgerService Exponential Backoff (4h -> 24h -> 72h) & GoalVerifier under TestClock", () => {
    it.effect("enforces 4h -> 24h -> 72h backoff under TestClock and escalates to missed after maxFollowUps", () =>
      Effect.gen(function*() {
        const ledger = yield* PromiseLedgerService
        const t0 = yield* Clock.currentTimeMillis
        const prm = yield* ledger.createPromise("team_acme", {
          operatorId: "opr_eng",
          title: "Merge CI fix PR",
          outcomeDefinition: "PR merged to main",
          sourceSurface: "slack",
          sourceThreadRef: "C_ENG:1001",
          promisedToLabel: "Alice",
          dueAtMs: t0 + 60_000,
          maxFollowUps: 3
        })

        // Before dueAt: nothing due
        const s0 = yield* ledger.sweepDuePromises("team_acme")
        expect(s0.scanned).toBe(0)

        // Advance to dueAt -> 1st nudge, next scheduled +4h
        yield* TestClock.adjust(Duration.minutes(1))
        const s1 = yield* ledger.sweepDuePromises("team_acme")
        expect(s1.nudged).toBe(1)
        expect(s1.receipts[0]?.interactionId.startsWith("ixn_")).toBe(true)
        const after1 = yield* ledger.getPromise("team_acme", prm.promiseId)
        expect(after1.followUpCount).toBe(1)
        expect(after1.nextFollowUpAtMs - after1.updatedMs).toBe(4 * 60 * 60 * 1_000)

        // Advance 3h59m -> not yet due
        yield* TestClock.adjust(Duration.minutes(239))
        expect((yield* ledger.sweepDuePromises("team_acme")).scanned).toBe(0)

        // Advance 1m (total +4h) -> 2nd nudge, next scheduled +24h
        yield* TestClock.adjust(Duration.minutes(1))
        const s2 = yield* ledger.sweepDuePromises("team_acme")
        expect(s2.nudged).toBe(1)
        const after2 = yield* ledger.getPromise("team_acme", prm.promiseId)
        expect(after2.followUpCount).toBe(2)
        expect(after2.nextFollowUpAtMs - after2.updatedMs).toBe(24 * 60 * 60 * 1_000)

        // Advance +24h -> 3rd nudge, next scheduled +72h
        yield* TestClock.adjust(Duration.hours(24))
        const s3 = yield* ledger.sweepDuePromises("team_acme")
        expect(s3.nudged).toBe(1)
        const after3 = yield* ledger.getPromise("team_acme", prm.promiseId)
        expect(after3.followUpCount).toBe(3)
        expect(after3.nextFollowUpAtMs - after3.updatedMs).toBe(72 * 60 * 60 * 1_000)

        // Advance +72h -> hits maxFollowUps (3), emits missed_escalation once & transitions to missed
        yield* TestClock.adjust(Duration.hours(72))
        const s4 = yield* ledger.sweepDuePromises("team_acme")
        expect(s4.escalatedMissed).toBe(1)
        expect(s4.receipts[0]?.kind).toBe("missed_escalation")
        const after4 = yield* ledger.getPromise("team_acme", prm.promiseId)
        expect(after4.status).toBe("missed")

        // Subsequent sweep never nags again
        yield* TestClock.adjust(Duration.hours(24))
        expect((yield* ledger.sweepDuePromises("team_acme")).scanned).toBe(0)
      }).pipe(Effect.provide(makeBaseOperatorLayers()))
    )

    it.effect("auto-verifies promise via closure verifier hook before nudging and stops FiberMap loop cleanly", () =>
      Effect.scoped(
        Effect.gen(function*() {
          const verifiedFlag = yield* Ref.make(true)
          const layer = makeBaseOperatorLayers({
            closureVerifier: (p) =>
              Ref.get(verifiedFlag).pipe(
                Effect.map((ok) =>
                  ok
                    ? { verified: true, evidenceRef: `pr_merged:${p.promiseId}` }
                    : { verified: false }
                )
              )
          })
          yield* Effect.gen(function*() {
            const ledger = yield* PromiseLedgerService
            const now = yield* Clock.currentTimeMillis
            const prm = yield* ledger.createPromise("team_acme", {
              operatorId: "opr_docs",
              title: "Sync docs for PR #14563",
              outcomeDefinition: "Docs PR merged",
              sourceSurface: "github",
              sourceThreadRef: "pr#14563",
              promisedToLabel: "Chris",
              dueAtMs: now + 60_000
            })

            yield* ledger.startFollowUpLoop("team_acme")
            yield* TestClock.adjust(Duration.minutes(5))

            const updated = yield* ledger.getPromise("team_acme", prm.promiseId)
            expect(updated.status).toBe("verified_done")
            expect(updated.closedEvidenceRef).toBe(`pr_merged:${prm.promiseId}`)
            const receipts = yield* ledger.listFollowUpReceipts("team_acme", prm.promiseId)
            expect(receipts).toHaveLength(0)

            yield* ledger.stopFollowUpLoop("team_acme")
          }).pipe(Effect.provide(layer))
        })
      )
    )
  })

  describe("4. OperatorInboxService: HMAC, SPF/DKIM Taint, Cache.make Dedup, Outbound Approval & Config.Redacted", () => {
    it.effect("verifies HMAC fail-closed, deduplicates RFC Message-ID via Cache.make with TTL, tags SPF/DKIM taint, threads sessions, and gates external outbound email", () =>
      Effect.gen(function*() {
        const sentRequests: Array<{ url: string; auth: string; body: string | null }> = []
        const webhookSecret = "whsec_operator_phase_o1_secret"
        const resendKey = "re_live_operator_secret_key"
        const layer = makeBaseOperatorLayers({
          inboxConfig: {
            resendApiKey: Option.some(Redacted.make(resendKey)),
            resendApiUrl: "https://api.resend.com/emails",
            inboundWebhookSecret: Option.some(Redacted.make(webhookSecret)),
            geminiDecisionsApiKey: Option.none(),
            defaultEmailDomain: "openagents.email",
            defaultAmbientThreshold: 0.78,
            criticTimeoutMs: 1_500
          },
          httpHandler: (req) => {
            sentRequests.push({
              url: req.url.toString(),
              auth: req.headers["authorization"] ?? req.headers["Authorization"] ?? "",
              body: req.bodyText
            })
            return { status: 200, body: { id: "resend_email_987" } }
          }
        })

        yield* Effect.gen(function*() {
          const roles = yield* OperatorRoleService
          const inbox = yield* OperatorInboxService

          const { operator } = yield* roles.hireOperator("team_acme", "acct_admin", {
            templateId: "customer_success",
            inbox: {
              enabled: true,
              emailAddress: "cs@acme.openagents.email",
              displayName: "Nova CS",
              allowedInboundPolicy: "any_verified_spf_dkim",
              allowedOutboundPolicy: "approval_for_external",
              allowlistedDomains: []
            }
          })

          // 1. Invalid HMAC signature -> fail-closed 401
          const rawInbound1 = JSON.stringify({
            messageId: "<msg-001@customer.io>",
            from: "buyer@customer.io",
            to: ["cs@acme.openagents.email"],
            subject: "Onboarding issue",
            text: "Need help with SSO setup.",
            spf: "fail",
            dkim: "pass"
          })
          const badSigErr = yield* inbox
            .ingestInboundWebhook({
              rawBody: rawInbound1,
              signatureHeader: "v1=0000000000000000000000000000000000000000000000000000000000000000",
              timestampHeader: "1700000000"
            })
            .pipe(Effect.flip)
          expect(badSigErr.code).toBe("invalid_webhook_signature")

          // 2. Valid HMAC -> ingested, SPF fail + external -> tainted=true
          const validSig1 = signOperatorEmailWebhook(webhookSecret, rawInbound1, "1700000000")
          const ingested1 = yield* inbox.ingestInboundWebhook({
            rawBody: rawInbound1,
            signatureHeader: validSig1,
            timestampHeader: "1700000000"
          })
          expect(ingested1.duplicate).toBe(false)
          expect(ingested1.message?.tainted).toBe(true)
          expect(ingested1.message?.spfResult).toBe("fail")
          expect(ingested1.message?.linkedSessionId.startsWith("sesn_")).toBe(true)

          // 3. Duplicate RFC Message-ID -> deduplicated by Cache.make!
          const dup1 = yield* inbox.ingestInboundWebhook({
            rawBody: rawInbound1,
            signatureHeader: validSig1,
            timestampHeader: "1700000000"
          })
          expect(dup1.duplicate).toBe(true)
          expect(dup1.message).toBeNull()

          // 4. Reply email with In-Reply-To maps to the exact same ManagedSession (sesn_)
          const rawInbound2 = JSON.stringify({
            messageId: "<msg-002@acme.openagents.email>",
            from: "eng@acme.openagents.email",
            to: ["cs@acme.openagents.email"],
            subject: "Re: Onboarding issue",
            text: "Internal verified context",
            inReplyTo: "<msg-001@customer.io>",
            spf: "pass",
            dkim: "pass"
          })
          const validSig2 = signOperatorEmailWebhook(webhookSecret, rawInbound2, "1700000100")
          const ingested2 = yield* inbox.ingestInboundWebhook({
            rawBody: rawInbound2,
            signatureHeader: validSig2,
            timestampHeader: "1700000100"
          })
          expect(ingested2.message?.tainted).toBe(false)
          expect(ingested2.message?.linkedSessionId).toBe(ingested1.message?.linkedSessionId)

          // 5. Outbound external email queues for human approval (never sent directly!)
          const queued = yield* inbox.sendOrQueueOutboundEmail("team_acme", operator.operatorId, {
            toAddresses: ["buyer@customer.io"],
            subject: "Re: Onboarding issue",
            textBody: "Draft response for review",
            inReplyTo: "<msg-001@customer.io>"
          })
          expect(queued.mode).toBe("pending_approval")
          expect(queued.approval?.approvalId.startsWith("oap_")).toBe(true)
          expect(sentRequests).toHaveLength(0)

          // 6. Approving with human edit dispatches via ApiHttpClient to Resend
          const approved = yield* inbox.approveOutboundEmail(
            "team_acme",
            operator.operatorId,
            queued.approval!.approvalId,
            { textBody: "Concise edited reply from team" }
          )
          expect(approved.approval.editedByHuman).toBe(true)
          expect(approved.message.deliveryMode).toBe("live")
          expect(approved.message.providerMessageId).toBe("resend_email_987")
          expect(sentRequests).toHaveLength(1)
          expect(sentRequests[0]?.url).toBe("https://api.resend.com/emails")
          expect(sentRequests[0]?.auth).toBe(`Bearer ${resendKey}`)
          expect(sentRequests[0]?.body).toContain("Concise edited reply from team")

          // 7. Cache.make TTL expiration under TestClock (after 25h, dedup entry evicted)
          yield* TestClock.adjust(Duration.hours(25))
          const afterTtl = yield* inbox.ingestInboundWebhook({
            rawBody: rawInbound1,
            signatureHeader: validSig1,
            timestampHeader: "1700000000"
          })
          expect(afterTtl.duplicate).toBe(false)
        }).pipe(Effect.provide(layer))
      })
    )

    it.effect("masks Config.Redacted secrets so raw keys never leak via String() or JSON.stringify()", () =>
      Effect.gen(function*() {
        const provider = ConfigProvider.fromEnv({
          env: {
            RESEND_API_KEY: "re_secret_do_not_leak_999",
            OA_OPERATOR_EMAIL_WEBHOOK_SECRET: "whsec_do_not_leak_888",
            OA_GEMINI_DECISIONS_KEY: "gem_do_not_leak_777",
            OA_OPERATOR_AMBIENT_THRESHOLD: "0.82",
            OA_OPERATOR_CRITIC_TIMEOUT_MS: "1200"
          }
        })
        const cfg = yield* operatorServerEnvConfig.parse(provider)
        expect(Option.isSome(cfg.resendApiKey)).toBe(true)
        expect(Option.isSome(cfg.inboundWebhookSecret)).toBe(true)
        expect(Option.isSome(cfg.geminiDecisionsApiKey)).toBe(true)
        expect(cfg.defaultAmbientThreshold).toBe(0.82)
        expect(cfg.criticTimeoutMs).toBe(1200)

        const serialized = JSON.stringify(cfg)
        const stringified = `${String(Option.getOrThrow(cfg.resendApiKey))} ${String(Option.getOrThrow(cfg.inboundWebhookSecret))} ${String(Option.getOrThrow(cfg.geminiDecisionsApiKey))}`
        expect(serialized).not.toContain("re_secret_do_not_leak_999")
        expect(serialized).not.toContain("whsec_do_not_leak_888")
        expect(serialized).not.toContain("gem_do_not_leak_777")
        expect(stringified).not.toContain("re_secret_do_not_leak_999")
        expect(stringified).not.toContain("whsec_do_not_leak_888")
        expect(stringified).not.toContain("gem_do_not_leak_777")
        expect(Redacted.value(Option.getOrThrow(cfg.resendApiKey))).toBe(
          "re_secret_do_not_leak_999"
        )
      })
    )
  })

  describe("5. HTTP Route Handlers (OperatorRolesRoutes & OperatorInboxRoutes)", () => {
    it("serves CRUD, promises, handoffs, and HMAC-verified email webhook over HTTP", async () => {
      const webhookSecret = "whsec_route_test_secret"
      const servicesLayer = makeBaseOperatorLayers({
        inboxConfig: {
          resendApiKey: Option.none(),
          resendApiUrl: "https://api.resend.com/emails",
          inboundWebhookSecret: Option.some(Redacted.make(webhookSecret)),
          geminiDecisionsApiKey: Option.none(),
          defaultEmailDomain: "openagents.email",
          defaultAmbientThreshold: 0.78,
          criticTimeoutMs: 1_500
        }
      })
      const appLayer = Layer.mergeAll(
        OperatorRolesRoutes,
        OperatorInboxRoutes,
        HttpServer.layerServices
      ).pipe(Layer.provide(Layer.mergeAll(Auth.layerDev(), servicesLayer)))

      const { handler, dispose } = HttpRouter.toWebHandler(appLayer)
      try {
        // 1. Hire DevRel Operator
        const hireRes = await handler(
          new Request("http://localhost/api/teams/team_oa/operators", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              templateId: "devrel_docs",
              inbox: {
                enabled: true,
                emailAddress: "docs@oa.openagents.email",
                displayName: "Quill Docs",
                allowedInboundPolicy: "any_verified_spf_dkim",
                allowedOutboundPolicy: "approval_for_external",
                allowlistedDomains: []
              },
              runOnboardingDiscovery: true
            })
          })
        )
        expect(hireRes.status).toBe(201)
        const hiredJson = (await hireRes.json()) as {
          operator: { operatorId: string }
          discovery: { createdPromiseIds: Array<string> }
        }
        expect(hiredJson.operator.operatorId.startsWith("opr_")).toBe(true)
        expect(hiredJson.discovery.createdPromiseIds.length).toBeGreaterThanOrEqual(1)

        // 2. List team operators overview
        const listRes = await handler(
          new Request("http://localhost/api/teams/team_oa/operators", { method: "GET" })
        )
        expect(listRes.status).toBe(200)
        const listJson = (await listRes.json()) as {
          operators: Array<unknown>
          templates: Array<unknown>
          promises: Array<unknown>
        }
        expect(listJson.operators).toHaveLength(1)
        expect(listJson.templates).toHaveLength(10)
        expect(listJson.promises.length).toBeGreaterThanOrEqual(1)

        // 3. Inbound webhook with invalid signature returns 401
        const inboundBody = JSON.stringify({
          messageId: "<route-msg-1@ext.com>",
          from: "user@ext.com",
          to: ["docs@oa.openagents.email"],
          subject: "Broken quickstart link",
          text: "Link 404s on page 2",
          spf: "pass",
          dkim: "pass"
        })
        const badWebhookRes = await handler(
          new Request("http://localhost/api/webhooks/operator-email", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-oa-email-signature": "v1=deadbeef"
            },
            body: inboundBody
          })
        )
        expect(badWebhookRes.status).toBe(401)

        // 4. Inbound webhook with valid signature returns 201 and populates inbox
        const validSig = signOperatorEmailWebhook(webhookSecret, inboundBody, "1700000500")
        const okWebhookRes = await handler(
          new Request("http://localhost/api/webhooks/operator-email", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-oa-email-signature": validSig,
              "x-oa-email-timestamp": "1700000500"
            },
            body: inboundBody
          })
        )
        expect(okWebhookRes.status).toBe(201)

        const inboxRes = await handler(
          new Request(
            `http://localhost/api/teams/team_oa/operators/${hiredJson.operator.operatorId}/inbox`,
            { method: "GET" }
          )
        )
        expect(inboxRes.status).toBe(200)
        const inboxJson = (await inboxRes.json()) as {
          messages: Array<{ tainted: boolean; rfcMessageId: string }>
        }
        expect(inboxJson.messages).toHaveLength(1)
        expect(inboxJson.messages[0]?.tainted).toBe(true)
      } finally {
        await dispose()
      }
    })
  })
})
