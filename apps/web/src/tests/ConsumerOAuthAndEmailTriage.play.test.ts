// @vitest-environment happy-dom
import { Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, expect, it } from "@effect/vitest"
import { afterEach, beforeEach } from "vitest"
import { setWebExtendedWorkspaceUiForTests } from "@openagentsinc/shared/workspace-flags.ts"
import { Effect, Layer, Result, Schema, Stream } from "effect"
import { McpProtocol, McpServer, McpTest } from "effect/ai"
import { HttpRouter, HttpServer } from "effect/http"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { BrowserSessionsQuery } from "../client/queries/BrowserSessionQueries.ts"
import {
  ConsumerAppsQuery,
  DisconnectConsumerAppAck,
  DisconnectConsumerAppCommand
} from "../client/queries/ConsumerAppQueries.ts"
import { ProviderAccountsQuery } from "../client/queries/ProviderAccountQueries.ts"
import { RuntimesQuery } from "../client/queries/RuntimeQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  WorkspaceQueriesSsr
} from "../client/queries/WorkspaceQueries.ts"
import {
  ALL_MCP_SCOPES,
  makeMcpAuthMiddleware,
  type McpAccountContext
} from "../mcp/OAuthServer.ts"
import { validateOutputAgainstSchema } from "../mcp/OutputSchemaValidator.ts"
import {
  makePersonalConnectorsToolkitHandlers,
  PERSONAL_CONNECTORS_MCP_TOOL_NAMES,
  PERSONAL_CONNECTORS_MCP_WRITE_TOOLS,
  PersonalConnectorsMcpToolkit
} from "../mcp/PersonalConnectorsControlPlane.ts"
import {
  OPENAGENTS_NAMESPACES,
  OPENAGENTS_TOOL_PATHS,
  ProgressiveGateway
} from "../mcp/ProgressiveGateway.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import {
  buildConsumerOAuthAad,
  computePkceChallengeS256,
  ConsumerOAuthError,
  ConsumerOAuthService,
  decryptConsumerOAuthTokenBundle,
  encryptConsumerOAuthTokenBundle
} from "../server/ConsumerOAuthService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { MobilePushService } from "../server/MobilePushService.ts"
import { ConsumerOAuthRoutes } from "../server/routes/consumerOAuthRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import {
  CONSUMER_OAUTH_PROVIDERS,
  EmailDraftRecord,
  type ConsumerAppConnectionRecord,
  type EmailMessageSummary
} from "@openagentsinc/shared/consumer-oauth.ts"
import { makeManagedProviderAccount } from "@openagentsinc/shared/provider-accounts.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { DraftApprovalCard } from "@openagentsinc/ui/ai"

const SESSION_SECRET = "test-ade3-consumer-oauth-session-secret-0123456789"

const makeAuth = () =>
  Auth.make({
    mode: "required",
    sessionSecret: SESSION_SECRET,
    apiTokens: new Map(),
    defaultDevAccount: "dev"
  })

const makeAuthHeader = (accountId: string, email = "alice@openagents.com") => ({
  authorization: `Bearer ${signSessionToken(
    {
      accountId,
      kind: "person",
      label: "Alice Founder",
      email,
      sessionId: `sess_${accountId}`
    },
    SESSION_SECRET
  )}`
})

const makeAccountCtx = (
  accountId: string,
  scopes: ReadonlyArray<string> = ALL_MCP_SCOPES
): McpAccountContext => ({
  accountId,
  kind: "person",
  label: "Alice Founder",
  email: "alice@openagents.com",
  sessionId: `mcp_${accountId}`,
  scopes,
  origin: "https://openagents.com"
})

/**
 * Deterministic mock OAuth 2.1 Token + Revocation + Gmail fetch harness.
 * Verifies PKCE `S256` (`SHA256(code_verifier) === code_challenge`) on token exchange!
 */
const makeMockOAuthFetch = (opts?: {
  readonly expectedChallengeByCode?: ReadonlyMap<string, string>
  readonly revokedTokens?: Array<string>
  readonly sentGmailRequests?: Array<{ readonly auth: string; readonly raw: string }>
}): typeof globalThis.fetch =>
  (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    const method = (init?.method ?? "GET").toUpperCase()
    const bodyText = typeof init?.body === "string" ? init.body : ""

    // OAuth token endpoints (Google, Slack, Notion)
    if (
      url === CONSUMER_OAUTH_PROVIDERS.google_workspace.tokenEndpoint ||
      url === CONSUMER_OAUTH_PROVIDERS.slack.tokenEndpoint ||
      url === CONSUMER_OAUTH_PROVIDERS.notion.tokenEndpoint
    ) {
      const form = new URLSearchParams(bodyText)
      const grantType = form.get("grant_type")
      const code = form.get("code") ?? ""
      const codeVerifier = form.get("code_verifier") ?? ""
      if (grantType !== "authorization_code" || code.length === 0 || codeVerifier.length < 32) {
        return new Response(JSON.stringify({ error: "invalid_grant" }), {
          status: 400,
          headers: { "content-type": "application/json" }
        })
      }
      const expectedChallenge = opts?.expectedChallengeByCode?.get(code)
      if (expectedChallenge !== undefined) {
        const computed = computePkceChallengeS256(codeVerifier)
        if (computed !== expectedChallenge) {
          return new Response(
            JSON.stringify({ error: "invalid_grant", error_description: "PKCE mismatch" }),
            { status: 400, headers: { "content-type": "application/json" } }
          )
        }
      }

      if (url === CONSUMER_OAUTH_PROVIDERS.google_workspace.tokenEndpoint) {
        return new Response(
          JSON.stringify({
            access_token: `ya29.secret_google_access_${code}`,
            refresh_token: `1//secret_google_refresh_${code}`,
            token_type: "Bearer",
            expires_in: 3600,
            scope: CONSUMER_OAUTH_PROVIDERS.google_workspace.defaultScopes.join(" "),
            email: "alice@acme.com"
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === CONSUMER_OAUTH_PROVIDERS.slack.tokenEndpoint) {
        return new Response(
          JSON.stringify({
            access_token: `xoxb-secret-slack-token-${code}`,
            token_type: "Bearer",
            scope: CONSUMER_OAUTH_PROVIDERS.slack.defaultScopes.join(","),
            team: { name: "Acme HQ" }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response(
        JSON.stringify({
          access_token: `ntn_secret_notion_token_${code}`,
          token_type: "Bearer",
          scope: CONSUMER_OAUTH_PROVIDERS.notion.defaultScopes.join(" "),
          workspace_name: "Acme Wiki"
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    // OAuth revoke endpoints
    if (
      url === CONSUMER_OAUTH_PROVIDERS.google_workspace.revokeEndpoint ||
      url === CONSUMER_OAUTH_PROVIDERS.slack.revokeEndpoint ||
      url === CONSUMER_OAUTH_PROVIDERS.notion.revokeEndpoint
    ) {
      const form = new URLSearchParams(bodyText)
      const tok = form.get("token")
      if (tok && opts?.revokedTokens) opts.revokedTokens.push(tok)
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    // Gmail send endpoint
    if (method === "POST" && url === "https://gmail.googleapis.com/gmail/v1/users/me/messages/send") {
      const headers = new Headers(init?.headers)
      const parsed = JSON.parse(bodyText) as { readonly raw?: string }
      opts?.sentGmailRequests?.push({
        auth: headers.get("authorization") ?? "",
        raw: parsed.raw ?? ""
      })
      return new Response(JSON.stringify({ id: "gmail_live_sent_001" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    return new Response(JSON.stringify({ error: `Unhandled mock URL ${url}` }), {
      status: 404,
      headers: { "content-type": "application/json" }
    })
  }) as typeof globalThis.fetch

const SEEDED_INBOX_MESSAGES: ReadonlyArray<EmailMessageSummary> = [
  {
    messageId: "msg_vip_1",
    threadId: "thr_vip_1",
    from: "Elena Vance <ceo@acme.com>",
    fromName: "Elena",
    to: ["alice@acme.com"],
    subject: "Board deck numbers for tomorrow morning",
    snippet: "Can you share the updated Q4 ARR and runway slide before 9am?",
    receivedAtMs: 1_800_000_300_000,
    unread: true,
    labels: ["INBOX", "IMPORTANT"]
  },
  {
    messageId: "msg_action_1",
    threadId: "thr_action_1",
    from: "Marcus Lin <marcus@partner.io>",
    fromName: "Marcus",
    to: ["alice@acme.com"],
    subject: "Contract redline review?",
    snippet: "Could you please review section 4 of the enterprise MSA today?",
    receivedAtMs: 1_800_000_200_000,
    unread: true,
    labels: ["INBOX"]
  },
  {
    messageId: "msg_slop_1",
    threadId: "thr_slop_1",
    from: "Weekly SaaS Digest <noreply@newsletter.example>",
    fromName: "Weekly SaaS Digest",
    to: ["alice@acme.com"],
    subject: "Weekly digest: 15 limited-time offers inside!",
    snippet: "Flash sale! Click to view in browser or unsubscribe at any time.",
    receivedAtMs: 1_800_000_150_000,
    unread: true,
    labels: ["INBOX", "CATEGORY_PROMOTIONS"]
  },
  {
    messageId: "msg_fyi_1",
    threadId: "thr_fyi_1",
    from: "ops-status@acme.com",
    fromName: "Ops Status",
    to: ["alice@acme.com"],
    subject: "Scheduled weekend maintenance window completed",
    snippet: "All regions completed maintenance cleanly with zero customer impact.",
    receivedAtMs: 1_800_000_100_000,
    unread: false,
    labels: ["INBOX"]
  }
]

// ---- 1. OAuth 2.1 + PKCE S256 + AES-256-GCM AAD Vault Security Tests ----

describe("ADE-3 Security: 1-Click OAuth 2.1 PKCE S256, AES-256-GCM AAD & Permanent Revoke (#51)", () => {
  it.effect(
    "completes PKCE S256 OAuth flow, rejects state mismatch/replay, leaks zero tokens in DTOs, and permanently wipes ciphertext on revoke",
    () =>
      Effect.gen(function*() {
        const expectedChallenges = new Map<string, string>()
        const revokedTokens: Array<string> = []
        let clockMs = 1_800_000_000_000

        const svc = ConsumerOAuthService.makeMemory({
          keyRing: ConsumerOAuthService.makeKeyRingForTests("ade3-vault-test-key-0123456789abcdef"),
          fetchImpl: makeMockOAuthFetch({
            expectedChallengeByCode: expectedChallenges,
            revokedTokens
          }),
          now: () => clockMs
        })

        // 1. Start 1-click Google Workspace connect -> safe https:// URL, PKCE S256, ACP URL elicitation
        const started = yield* svc.startOAuthConnect("acct_alice", "google_workspace", {
          accountHint: "alice@acme.com"
        })
        expect(started.provider).toBe("google_workspace")
        expect(started.codeChallengeMethod).toBe("S256")
        expect(started.authorizeUrl.startsWith("https://accounts.google.com/")).toBe(true)
        expect(started.elicitation.mode).toBe("url")
        expect(started.elicitation.url).toBe(started.authorizeUrl)
        expect(started.elicitation.host).toBe("accounts.google.com")
        // NEVER leak PKCE codeVerifier in start result
        expect(JSON.stringify(started)).not.toContain("codeVerifier")
        expect(JSON.stringify(started)).not.toContain("code_verifier")

        const authUrl = new URL(started.authorizeUrl)
        const challenge = authUrl.searchParams.get("code_challenge")
        expect(challenge).toBeTruthy()
        expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256")
        expect(authUrl.searchParams.get("state")).toBe(started.state)

        // Bind expected PKCE S256 challenge in mock token server so it cryptographically checks code_verifier
        expectedChallenges.set("auth_code_gws_1", challenge!)

        // 2. Wrong account attempting to hijack callback state FAILS CLOSED (403 oauth_state_mismatch)
        const startedForHijack = yield* svc.startOAuthConnect("acct_alice", "slack")
        const hijackErr = yield* Effect.flip(
          svc.completeOAuthCallback("acct_mallory", {
            provider: "slack",
            state: startedForHijack.state,
            code: "code_hijack"
          })
        )
        expect(hijackErr).toBeInstanceOf(ConsumerOAuthError)
        expect(hijackErr.status).toBe(403)
        expect(hijackErr.code).toBe("oauth_state_mismatch")

        // State was single-use consumed even on hijack attempt -> replay by Alice also rejected
        const replayAfterHijack = yield* Effect.flip(
          svc.completeOAuthCallback("acct_alice", {
            provider: "slack",
            state: startedForHijack.state,
            code: "code_hijack"
          })
        )
        expect(replayAfterHijack.code).toBe("oauth_state_mismatch")

        // 3. Unknown / tampered state rejected
        const bogusStateErr = yield* Effect.flip(
          svc.completeOAuthCallback("acct_alice", {
            provider: "google_workspace",
            state: "totally-forged-state",
            code: "auth_code_gws_1"
          })
        )
        expect(bogusStateErr.status).toBe(403)
        expect(bogusStateErr.code).toBe("oauth_state_mismatch")

        // 4. Legitimate callback succeeds, verifies PKCE S256, encrypts tokens, returns ZERO secrets
        const conn = yield* svc.completeOAuthCallback("acct_alice", {
          provider: "google_workspace",
          state: started.state,
          code: "auth_code_gws_1"
        })
        expect(conn.status).toBe("connected")
        expect(conn.provider).toBe("google_workspace")
        expect(conn.accountId).toBe("acct_alice")
        expect(conn.accountLabel).toBe("alice@acme.com")
        expect(conn.grantedScopes).toContain("https://www.googleapis.com/auth/gmail.readonly")
        const connJson = JSON.stringify(conn)
        expect(connJson).not.toContain("ya29.secret_google_access_auth_code_gws_1")
        expect(connJson).not.toContain("1//secret_google_refresh_auth_code_gws_1")
        expect(connJson).not.toContain("ciphertextEnc")

        // 5. Replaying same state after successful callback fails closed
        const replayErr = yield* Effect.flip(
          svc.completeOAuthCallback("acct_alice", {
            provider: "google_workspace",
            state: started.state,
            code: "auth_code_gws_1"
          })
        )
        expect(replayErr.code).toBe("oauth_state_mismatch")

        // 6. Ciphertext exists while connected; listConnections returns non-secret metadata only
        expect(yield* svc.hasEncryptedTokenCiphertext("acct_alice", "google_workspace")).toBe(true)
        const listed = yield* svc.listConnections("acct_alice")
        expect(listed).toHaveLength(1)
        expect(JSON.stringify(listed)).not.toContain("ya29.secret")
        expect(yield* svc.listConnections("acct_bob")).toHaveLength(0)

        // 7. Revoke permanently wipes ciphertext and calls upstream revoke endpoint
        const revoked = yield* svc.revokeConnection("acct_alice", "google_workspace")
        expect(revoked).toEqual({ provider: "google_workspace", revoked: true })
        expect(revokedTokens).toEqual(["ya29.secret_google_access_auth_code_gws_1"])
        expect(yield* svc.hasEncryptedTokenCiphertext("acct_alice", "google_workspace")).toBe(false)
        expect(yield* svc.listConnections("acct_alice")).toHaveLength(0)

        // Subsequent mail access fails closed with 403 not_connected
        const afterRevokeErr = yield* Effect.flip(svc.listInbox("acct_alice"))
        expect(afterRevokeErr.status).toBe(403)
        expect(afterRevokeErr.code).toBe("not_connected")
      })
  )

  it("enforces strict AES-256-GCM AAD binding (oa-consumer-oauth:v1:accountId:provider) — cross-account & cross-provider decryption MUST fail", () => {
    const ring = ConsumerOAuthService.makeKeyRingForTests("ade3-aad-strict-key-9876543210")
    const aadAlice = { accountId: "acct_alice", provider: "google_workspace" as const }
    expect(buildConsumerOAuthAad(aadAlice).toString("utf8")).toBe(
      "oa-consumer-oauth:v1:acct_alice:google_workspace"
    )

    const bundle = {
      version: 1 as const,
      accessToken: "ya29.ultra_secret_token",
      refreshToken: "1//ultra_secret_refresh",
      tokenType: "Bearer",
      scope: "gmail.readonly gmail.compose",
      obtainedAtMs: 1_800_000_000_000,
      expiresAtMs: 1_800_003_600_000
    }

    const encrypted = encryptConsumerOAuthTokenBundle(ring, aadAlice, bundle)
    expect(encrypted.ciphertextEnc).not.toContain("ya29.ultra_secret_token")
    expect(encrypted.ciphertextEnc).not.toContain("ultra_secret_refresh")

    // Exact AAD decrypts cleanly
    const decrypted = decryptConsumerOAuthTokenBundle(ring, aadAlice, encrypted.ciphertextEnc)
    expect(decrypted.accessToken).toBe("ya29.ultra_secret_token")
    expect(decrypted.refreshToken).toBe("1//ultra_secret_refresh")

    // Cross-account decryption MUST fail authentication
    expect(() =>
      decryptConsumerOAuthTokenBundle(
        ring,
        { accountId: "acct_bob", provider: "google_workspace" },
        encrypted.ciphertextEnc
      )
    ).toThrow(/decrypt|authenticate/i)

    // Cross-provider decryption for the same account MUST fail authentication
    expect(() =>
      decryptConsumerOAuthTokenBundle(
        ring,
        { accountId: "acct_alice", provider: "slack" },
        encrypted.ciphertextEnc
      )
    ).toThrow(/decrypt|authenticate/i)
  })
})

// ---- 2. IRONCLAD Fail-Closed Approval & End-to-End Email Triage + Mobile Push ----

describe("ADE-3 Email Triage, Mobile Push & Ironclad Single-Use Draft Approval Loop (#51)", () => {
  it.effect(
    "filters slop/newsletters, generates VIP/actionable pending drafts, dispatches Mobile Push for VIP drafts, blocks unauthorized/replayed sends, and sends only with single-use user approval token",
    () =>
      Effect.gen(function*() {
        const push = MobilePushService.makeMemory()
        yield* push.registerDevice("acct_founder", {
          deviceId: "iphone_founder_1",
          platform: "ios",
          deviceName: "Alice iPhone",
          pushToken: "apns_tok_founder_ade3_001"
        })

        const svc = ConsumerOAuthService.makeMemory({
          keyRing: ConsumerOAuthService.makeKeyRingForTests("ade3-triage-vault-key-012345"),
          mobilePush: push,
          fetchImpl: makeMockOAuthFetch(),
          now: () => 1_800_000_500_000
        })

        // Connect Google Workspace via 1-click OAuth
        const start = yield* svc.startOAuthConnect("acct_founder", "google_workspace")
        yield* svc.completeOAuthCallback("acct_founder", {
          provider: "google_workspace",
          state: start.state,
          code: "code_founder_gws"
        })
        yield* svc.seedWorkspaceData("acct_founder", {
          messages: SEEDED_INBOX_MESSAGES,
          calendarEvents: [
            {
              eventId: "cal_1",
              calendarId: "primary",
              title: "Weekly Founder Sync",
              startIso: "2026-12-01T16:00:00Z",
              endIso: "2026-12-01T16:30:00Z",
              attendees: ["ceo@acme.com"],
              status: "confirmed"
            }
          ],
          notes: [
            {
              noteId: "note_board_q4",
              provider: "google_workspace",
              title: "Q4 Board Prep",
              content: "Initial ARR notes.",
              updatedAtMs: 1_800_000_100_000
            }
          ]
        })

        // 1. Run conversational morning email triage
        const triage = yield* svc.runEmailTriage("acct_founder", {
          vipSenders: ["ceo@acme.com"],
          priorityKeywords: ["contract", "MSA"],
          conversationId: "conv_morning_triage"
        })

        expect(triage.scannedCount).toBe(4)
        expect(triage.filteredSlopCount).toBe(1)
        expect(triage.vipCount).toBe(1)
        expect(triage.actionableCount).toBe(1)
        expect(triage.fyiCount).toBe(1)
        expect(triage.drafts).toHaveLength(2)

        const vipDraft = triage.drafts.find((d) => d.priority === "vip")!
        const actionDraft = triage.drafts.find((d) => d.priority === "actionable")!
        expect(vipDraft).toBeDefined()
        expect(actionDraft).toBeDefined()
        expect(vipDraft.to).toBe("ceo@acme.com")
        expect(vipDraft.status).toBe("pending_approval")
        expect(vipDraft.approvalTokenHash).toMatch(/^[a-f0-9]{64}$/)
        // Slop newsletter got NO draft
        expect(triage.drafts.some((d) => d.to.includes("newsletter.example"))).toBe(false)

        // 2. Verify Mobile Push notification was dispatched for the VIP draft!
        expect(triage.pushDispatches).toHaveLength(1)
        expect(triage.pushDispatches[0]?.draftId).toBe(vipDraft.draftId)
        expect(triage.pushDispatches[0]?.action).toBe("queued")
        const recordedPushes = yield* push.listRecordedTransitions("acct_founder")
        expect(recordedPushes).toHaveLength(1)
        expect(recordedPushes[0]?.triggerKind).toBe("approval_pending")
        expect(recordedPushes[0]?.threadTitle).toContain("Board deck numbers")

        // 3. IRONCLAD SAFETY PROOF: sending without a valid single-use user token MUST FAIL CLOSED
        const emptyErr = yield* Effect.flip(
          svc.approveAndSendDraft("acct_founder", vipDraft.draftId, "")
        )
        expect(emptyErr.status).toBe(403)
        expect(emptyErr.code).toBe("approval_required")

        const forgedErr = yield* Effect.flip(
          svc.approveAndSendDraft("acct_founder", vipDraft.draftId, "oa_appr1.forged.token")
        )
        expect(forgedErr.status).toBe(403)
        expect(forgedErr.code).toBe("approval_invalid")

        // Passing the public approvalTokenHash instead of a user-minted token MUST FAIL CLOSED
        const hashAttemptErr = yield* Effect.flip(
          svc.approveAndSendDraft("acct_founder", vipDraft.draftId, vipDraft.approvalTokenHash)
        )
        expect(hashAttemptErr.status).toBe(403)
        expect(hashAttemptErr.code).toBe("approval_invalid")

        // 4. User mints approval token for actionDraft -> using it on vipDraft MUST FAIL CLOSED!
        const wrongDraftIssued = yield* svc.issueDraftApprovalToken(
          "acct_founder",
          actionDraft.draftId
        )
        const crossDraftErr = yield* Effect.flip(
          svc.approveAndSendDraft(
            "acct_founder",
            vipDraft.draftId,
            wrongDraftIssued.approvalToken
          )
        )
        expect(crossDraftErr.status).toBe(403)
        expect(crossDraftErr.code).toBe("approval_invalid")

        // 5. Editing draft body invalidates previously issued approval token
        const firstVipToken = yield* svc.issueDraftApprovalToken("acct_founder", vipDraft.draftId)
        const editedVip = yield* svc.updateDraftBody(
          "acct_founder",
          vipDraft.draftId,
          "Hi Elena, updated Q4 ARR is $4.8M and runway is 32 months. Deck attached by 8:30am."
        )
        expect(editedVip.body).toContain("$4.8M")
        const staleTokenErr = yield* Effect.flip(
          svc.approveAndSendDraft("acct_founder", vipDraft.draftId, firstVipToken.approvalToken)
        )
        expect(staleTokenErr.status).toBe(403)
        expect(staleTokenErr.code).toBe("approval_invalid")

        // 6. User approves edited draft -> single-use token succeeds ONCE, replay FAILS CLOSED!
        const freshVipToken = yield* svc.issueDraftApprovalToken("acct_founder", vipDraft.draftId)
        const sent = yield* svc.approveAndSendDraft(
          "acct_founder",
          vipDraft.draftId,
          freshVipToken.approvalToken
        )
        expect(sent.sent).toBe(true)
        expect(sent.draft.status).toBe("approved_sent")
        expect(sent.draft.sentAtMs).toBe(1_800_000_500_000)

        const replayErr = yield* Effect.flip(
          svc.approveAndSendDraft("acct_founder", vipDraft.draftId, freshVipToken.approvalToken)
        )
        expect(replayErr.status).toBe(403)
        expect(replayErr.code).toBe("approval_replayed")

        // 7. Approval-gated Calendar Create & Notes Append fail closed until user approves
        const calPaused = yield* svc.createCalendarEvent("acct_founder", {
          title: "Board Deck Dry Run",
          startIso: "2026-12-02T15:00:00Z",
          endIso: "2026-12-02T15:30:00Z"
        })
        expect(calPaused.status).toBe("approval_required")
        expect(calPaused.executed).toBe(false)
        if (calPaused.status !== "approval_required") return

        const calApproved = yield* svc.approvePendingMutation("acct_founder", calPaused.approvalId)
        const calCreated = yield* svc.createCalendarEvent("acct_founder", {
          title: "Board Deck Dry Run",
          startIso: "2026-12-02T15:00:00Z",
          endIso: "2026-12-02T15:30:00Z",
          approvalToken: calApproved.approvalToken
        })
        expect(calCreated.status).toBe("created")
        expect(calCreated.executed).toBe(true)

        const notePaused = yield* svc.appendNote("acct_founder", {
          noteId: "note_board_q4",
          content: "- Confirmed Q4 ARR: $4.8M"
        })
        expect(notePaused.status).toBe("approval_required")
        expect(notePaused.executed).toBe(false)
        if (notePaused.status !== "approval_required") return

        const noteApproved = yield* svc.approvePendingMutation("acct_founder", notePaused.approvalId)
        const noteAppended = yield* svc.appendNote("acct_founder", {
          noteId: "note_board_q4",
          content: "- Confirmed Q4 ARR: $4.8M",
          approvalToken: noteApproved.approvalToken
        })
        expect(noteAppended.status).toBe("appended")
        expect(noteAppended.executed).toBe(true)
        if (noteAppended.status === "appended") {
          expect(noteAppended.note.content).toContain("Confirmed Q4 ARR: $4.8M")
        }
      })
  )
})

// ---- 3. Authenticated HTTP Routes & MCP Personal Connectors Control Plane ----

describe("ADE-3 HTTP Routes (/api/consumer-apps/*) & MCP Control Plane (openagents.{mail,calendar,notes}.*) (#51)", () => {
  it.effect(
    "serves authenticated /api/consumer-apps/* routes end-to-end with zero token leakage and fail-closed draft decisions",
    () =>
      Effect.gen(function*() {
        const auth = makeAuth()
        const consumerOAuth = ConsumerOAuthService.makeMemory({
          keyRing: ConsumerOAuthService.makeKeyRingForTests("ade3-http-vault-key-0123456789"),
          fetchImpl: makeMockOAuthFetch()
        })
        yield* consumerOAuth.seedWorkspaceData("acct_http_ade3", {
          messages: SEEDED_INBOX_MESSAGES
        })

        const routerLayer = ConsumerOAuthRoutes.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(Auth, auth),
              Layer.succeed(ConsumerOAuthService, consumerOAuth),
              HttpServer.layerServices
            )
          )
        )
        const web = HttpRouter.toWebHandler(routerLayer)
        const headers = {
          "content-type": "application/json",
          ...makeAuthHeader("acct_http_ade3")
        }

        try {
          // 1. Unauthenticated request is rejected with 401
          const unauthRes = yield* Effect.promise(() =>
            web.handler(new Request("http://localhost/api/consumer-apps", { method: "GET" }))
          )
          expect(unauthRes.status).toBe(401)

          // 2. Start & complete Google Workspace OAuth via HTTP
          const connectRes = yield* Effect.promise(() =>
            web.handler(
              new Request("http://localhost/api/consumer-apps/google_workspace/connect", {
                method: "POST",
                headers,
                body: JSON.stringify({})
              })
            )
          )
          expect(connectRes.status).toBe(201)
          const connectJson = (yield* Effect.promise(() => connectRes.json())) as {
            readonly state: string
            readonly authorizeUrl: string
          }
          expect(connectJson.authorizeUrl.startsWith("https://accounts.google.com/")).toBe(true)

          const callbackRes = yield* Effect.promise(() =>
            web.handler(
              new Request("http://localhost/api/consumer-apps/google_workspace/callback", {
                method: "POST",
                headers,
                body: JSON.stringify({
                  state: connectJson.state,
                  code: "http_gws_code_1"
                })
              })
            )
          )
          expect(callbackRes.status).toBe(200)
          const callbackText = yield* Effect.promise(() => callbackRes.text())
          expect(callbackText).not.toContain("ya29.secret")
          expect(callbackText).not.toContain("refresh_token")

          // 3. GET /api/consumer-apps lists non-secret metadata
          const listRes = yield* Effect.promise(() =>
            web.handler(
              new Request("http://localhost/api/consumer-apps", { method: "GET", headers })
            )
          )
          expect(listRes.status).toBe(200)
          const listJson = (yield* Effect.promise(() => listRes.json())) as {
            readonly connections: ReadonlyArray<ConsumerAppConnectionRecord>
          }
          expect(listJson.connections).toHaveLength(1)
          expect(listJson.connections[0]?.provider).toBe("google_workspace")

          // 4. POST /api/consumer-apps/triage -> generates pending drafts
          const triageRes = yield* Effect.promise(() =>
            web.handler(
              new Request("http://localhost/api/consumer-apps/triage", {
                method: "POST",
                headers,
                body: JSON.stringify({ vipSenders: ["ceo@acme.com"] })
              })
            )
          )
          expect(triageRes.status).toBe(200)

          // 5. GET /api/consumer-apps/drafts
          const draftsRes = yield* Effect.promise(() =>
            web.handler(
              new Request("http://localhost/api/consumer-apps/drafts?status=pending_approval", {
                method: "GET",
                headers
              })
            )
          )
          expect(draftsRes.status).toBe(200)
          const draftsJson = (yield* Effect.promise(() => draftsRes.json())) as {
            readonly drafts: ReadonlyArray<EmailDraftRecord>
          }
          expect(draftsJson.drafts).toHaveLength(2)
          const [firstDraft, secondDraft] = draftsJson.drafts as [EmailDraftRecord, EmailDraftRecord]

          // 6. Decision: forged explicit approvalToken fails closed (403)
          const forgedDecRes = yield* Effect.promise(() =>
            web.handler(
              new Request(
                `http://localhost/api/consumer-apps/drafts/${encodeURIComponent(firstDraft.draftId)}/decision`,
                {
                  method: "POST",
                  headers,
                  body: JSON.stringify({
                    decision: "approve_send",
                    approvalToken: "oa_appr1.bogus.sig"
                  })
                }
              )
            )
          )
          expect(forgedDecRes.status).toBe(403)

          // 7. Decision: edit -> approve_send succeeds
          const editRes = yield* Effect.promise(() =>
            web.handler(
              new Request(
                `http://localhost/api/consumer-apps/drafts/${encodeURIComponent(firstDraft.draftId)}/decision`,
                {
                  method: "POST",
                  headers,
                  body: JSON.stringify({
                    decision: "edit",
                    body: "Edited reply ready to send."
                  })
                }
              )
            )
          )
          expect(editRes.status).toBe(200)

          const approveRes = yield* Effect.promise(() =>
            web.handler(
              new Request(
                `http://localhost/api/consumer-apps/drafts/${encodeURIComponent(firstDraft.draftId)}/decision`,
                {
                  method: "POST",
                  headers,
                  body: JSON.stringify({ decision: "approve_send" })
                }
              )
            )
          )
          expect(approveRes.status).toBe(200)
          const approveJson = (yield* Effect.promise(() => approveRes.json())) as {
            readonly sent: boolean
            readonly draft: EmailDraftRecord
          }
          expect(approveJson.sent).toBe(true)
          expect(approveJson.draft.status).toBe("approved_sent")

          // 8. Decision: snooze -> archive on secondDraft
          const snoozeRes = yield* Effect.promise(() =>
            web.handler(
              new Request(
                `http://localhost/api/consumer-apps/drafts/${encodeURIComponent(secondDraft.draftId)}/decision`,
                {
                  method: "POST",
                  headers,
                  body: JSON.stringify({ decision: "snooze" })
                }
              )
            )
          )
          expect(snoozeRes.status).toBe(200)
          const archiveRes = yield* Effect.promise(() =>
            web.handler(
              new Request(
                `http://localhost/api/consumer-apps/drafts/${encodeURIComponent(secondDraft.draftId)}/decision`,
                {
                  method: "POST",
                  headers,
                  body: JSON.stringify({ decision: "archive" })
                }
              )
            )
          )
          expect(archiveRes.status).toBe(200)

          // 9. DELETE /api/consumer-apps/google_workspace permanently wipes tokens
          const delRes = yield* Effect.promise(() =>
            web.handler(
              new Request("http://localhost/api/consumer-apps/google_workspace", {
                method: "DELETE",
                headers
              })
            )
          )
          expect(delRes.status).toBe(200)
          expect(
            yield* consumerOAuth.hasEncryptedTokenCiphertext("acct_http_ade3", "google_workspace")
          ).toBe(false)
        } finally {
          yield* Effect.promise(() => web.dispose())
        }
      })
  )

  it.effect(
    "validates all 9 personal connector MCP tools against OutputSchemaValidator, OAuth scopes, fail-closed mail_send_draft, and ProgressiveGateway search",
    () =>
      Effect.gen(function*() {
        expect(OPENAGENTS_NAMESPACES).toContain("openagents.mail")
        expect(OPENAGENTS_NAMESPACES).toContain("openagents.calendar")
        expect(OPENAGENTS_NAMESPACES).toContain("openagents.notes")
        for (const name of PERSONAL_CONNECTORS_MCP_TOOL_NAMES) {
          expect(OPENAGENTS_TOOL_PATHS[name]).toBeDefined()
        }

        const auth = makeAuth()
        const consumerOAuth = ConsumerOAuthService.makeMemory({
          keyRing: ConsumerOAuthService.makeKeyRingForTests("ade3-mcp-vault-key-0123456789"),
          fetchImpl: makeMockOAuthFetch()
        })

        // Connect Google Workspace & Notion for MCP account
        const gwsStart = yield* consumerOAuth.startOAuthConnect("acct_mcp_ade3", "google_workspace")
        yield* consumerOAuth.completeOAuthCallback("acct_mcp_ade3", {
          provider: "google_workspace",
          state: gwsStart.state,
          code: "mcp_gws_code"
        })
        const notionStart = yield* consumerOAuth.startOAuthConnect("acct_mcp_ade3", "notion")
        yield* consumerOAuth.completeOAuthCallback("acct_mcp_ade3", {
          provider: "notion",
          state: notionStart.state,
          code: "mcp_notion_code"
        })
        yield* consumerOAuth.seedWorkspaceData("acct_mcp_ade3", {
          messages: SEEDED_INBOX_MESSAGES,
          calendarEvents: [
            {
              eventId: "cal_mcp_1",
              calendarId: "primary",
              title: "Design Review",
              startIso: "2026-12-03T17:00:00Z",
              endIso: "2026-12-03T17:45:00Z",
              attendees: ["alice@acme.com"],
              status: "confirmed"
            }
          ],
          notes: [
            {
              noteId: "note_mcp_1",
              provider: "notion",
              title: "Product Roadmap 2026",
              content: "Milestone 1: Consumer OAuth connectors.",
              url: "https://notion.so/roadmap-2026",
              updatedAtMs: 1_800_000_000_000
            }
          ]
        })

        const handlers = makePersonalConnectorsToolkitHandlers({ consumerOAuth })

        // A. Full-scope MCP client validates ALL 9 tools against OutputSchemaValidator
        const fullMw = makeMcpAuthMiddleware(auth, {
          fallbackAccount: makeAccountCtx("acct_mcp_ade3", ALL_MCP_SCOPES)
        })
        const fullReg = McpServer.toolkit(PersonalConnectorsMcpToolkit).pipe(
          Layer.provide(handlers),
          Layer.provide(fullMw.layer)
        )
        const fullClient = yield* McpTest.makeClient(fullReg, {
          protocols: [McpProtocol.v2026_07_28],
          name: "openagents-personal-connectors-test",
          version: "1.0.0"
        })

        const listedTools = yield* fullClient.listTools()
        const toolByName = new Map(listedTools.tools.map((t) => [t.name, t]))
        expect(toolByName.size).toBe(PERSONAL_CONNECTORS_MCP_TOOL_NAMES.length)
        for (const name of PERSONAL_CONNECTORS_MCP_TOOL_NAMES) {
          const t = toolByName.get(name)
          expect(t).toBeDefined()
          expect(t?.outputSchema).toBeDefined()
        }
        expect(toolByName.get("mail_list_inbox")?.annotations?.readOnlyHint).toBe(true)
        expect(toolByName.get("mail_send_draft")?.annotations?.destructiveHint).toBe(true)

        const callAndValidate = (name: string, args: Record<string, unknown>) =>
          Effect.gen(function*() {
            const res = yield* fullClient.callTool({ name, arguments: args })
            expect(res.isError).not.toBe(true)
            const schema = toolByName.get(name)?.outputSchema
            const errors = validateOutputAgainstSchema(res.structuredContent, schema)
            expect(errors).toEqual([])
            return res.structuredContent as Record<string, unknown>
          })

        // 1. mail_list_inbox
        const inboxOut = yield* callAndValidate("mail_list_inbox", { limit: 10 })
        expect(inboxOut["count"]).toBe(4)
        expect(JSON.stringify(inboxOut)).not.toContain("ya29.secret")

        // 2. mail_read_thread
        const threadOut = yield* callAndValidate("mail_read_thread", { thread_id: "thr_vip_1" })
        expect((threadOut["thread"] as { threadId: string }).threadId).toBe("thr_vip_1")

        // 3. mail_create_draft
        const draftOut = yield* callAndValidate("mail_create_draft", {
          to: "ceo@acme.com",
          subject: "Re: Board deck numbers",
          body: "Sending the updated ARR slide right now.",
          in_reply_to_thread_id: "thr_vip_1",
          priority: "vip"
        })
        expect(draftOut["requiresUserApproval"]).toBe(true)
        const createdDraft = draftOut["draft"] as EmailDraftRecord
        expect(createdDraft.status).toBe("pending_approval")

        // 4. mail_send_draft MUST FAIL CLOSED without valid single-use user approval_token!
        const blockedSend = yield* fullClient.callTool({
          name: "mail_send_draft",
          arguments: { draft_id: createdDraft.draftId, approval_token: "forged_agent_token" }
        })
        expect(blockedSend.isError).toBe(true)

        // Issue single-use token (simulating user clicking Approve & Send on DraftApprovalCard)
        const issued = yield* consumerOAuth.issueDraftApprovalToken(
          "acct_mcp_ade3",
          createdDraft.draftId
        )
        const sendOut = yield* callAndValidate("mail_send_draft", {
          draft_id: createdDraft.draftId,
          approval_token: issued.approvalToken
        })
        expect(sendOut["sent"]).toBe(true)

        // Token replay over MCP MUST FAIL CLOSED!
        const replaySend = yield* fullClient.callTool({
          name: "mail_send_draft",
          arguments: { draft_id: createdDraft.draftId, approval_token: issued.approvalToken }
        })
        expect(replaySend.isError).toBe(true)

        // 5. calendar_list_events & 6. calendar_create_event (approval-gated)
        const calListOut = yield* callAndValidate("calendar_list_events", {})
        expect(calListOut["count"]).toBe(1)

        const calPausedOut = yield* callAndValidate("calendar_create_event", {
          title: "Customer Demo",
          start_iso: "2026-12-04T18:00:00Z",
          end_iso: "2026-12-04T18:30:00Z"
        })
        expect(calPausedOut["status"]).toBe("approval_required")
        expect(calPausedOut["executed"]).toBe(false)
        const calTok = yield* consumerOAuth.approvePendingMutation(
          "acct_mcp_ade3",
          String(calPausedOut["approvalId"])
        )
        const calCreatedOut = yield* callAndValidate("calendar_create_event", {
          title: "Customer Demo",
          start_iso: "2026-12-04T18:00:00Z",
          end_iso: "2026-12-04T18:30:00Z",
          approval_token: calTok.approvalToken
        })
        expect(calCreatedOut["status"]).toBe("created")
        expect(calCreatedOut["executed"]).toBe(true)

        // 7. notes_search, 8. notes_read & 9. notes_append (approval-gated)
        const searchOut = yield* callAndValidate("notes_search", { query: "Roadmap" })
        expect(searchOut["count"]).toBe(1)
        const readNoteOut = yield* callAndValidate("notes_read", { note_id: "note_mcp_1" })
        expect((readNoteOut["note"] as { title: string }).title).toBe("Product Roadmap 2026")

        const appendPausedOut = yield* callAndValidate("notes_append", {
          note_id: "note_mcp_1",
          content: "Milestone 2: Inbox triage."
        })
        expect(appendPausedOut["status"]).toBe("approval_required")
        const noteTok = yield* consumerOAuth.approvePendingMutation(
          "acct_mcp_ade3",
          String(appendPausedOut["approvalId"])
        )
        const appendDoneOut = yield* callAndValidate("notes_append", {
          note_id: "note_mcp_1",
          content: "Milestone 2: Inbox triage.",
          approval_token: noteTok.approvalToken
        })
        expect(appendDoneOut["status"]).toBe("appended")
        expect(appendDoneOut["executed"]).toBe(true)

        // B. Read-only OAuth client (`mcp:read` only) can read mail/calendar/notes but CANNOT call write tools!
        const readOnlyMw = makeMcpAuthMiddleware(auth, {
          fallbackAccount: makeAccountCtx("acct_mcp_ade3", ["mcp:read"])
        })
        const readOnlyReg = McpServer.toolkit(PersonalConnectorsMcpToolkit).pipe(
          Layer.provide(handlers),
          Layer.provide(readOnlyMw.layer)
        )
        const readOnlyClient = yield* McpTest.makeClient(readOnlyReg, {
          protocols: [McpProtocol.v2026_07_28],
          name: "openagents-personal-connectors-readonly",
          version: "1.0.0"
        })

        const readOk = yield* readOnlyClient.callTool({ name: "mail_list_inbox", arguments: {} })
        expect(readOk.isError).not.toBe(true)

        for (const writeName of PERSONAL_CONNECTORS_MCP_WRITE_TOOLS) {
          const blocked = yield* Effect.result(
            readOnlyClient.callTool({
              name: writeName,
              arguments:
                writeName === "mail_create_draft"
                  ? { to: "a@b.com", subject: "Hi", body: "Hello" }
                  : writeName === "mail_send_draft"
                    ? { draft_id: createdDraft.draftId, approval_token: "x" }
                    : writeName === "calendar_create_event"
                      ? { title: "X", start_iso: "2026-12-05T10:00:00Z", end_iso: "2026-12-05T10:30:00Z" }
                      : { note_id: "note_mcp_1", content: "Hi" }
            })
          )
          assert(Result.isFailure(blocked), `Expected ${writeName} to fail for mcp:read scope`)
        }

        // C. Searchable in ProgressiveGateway under openagents.mail / calendar / notes
        const baseLayer = Layer.mergeAll(
          SessionEventStore.layerMemory,
          GoalVerifier.layerFromEnv,
          WorkerBackend.layerUnattached(),
          DesktopHostHub.layerMemory,
          Layer.succeed(ConsumerOAuthService, consumerOAuth)
        )
        const hubLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
        const gwLayer = ProgressiveGateway.layer.pipe(Layer.provide(hubLayer))
        const gwSearch = yield* Effect.gen(function*() {
          const gw = yield* ProgressiveGateway
          const mailRes = yield* gw.search(makeAccountCtx("acct_mcp_ade3"), {
            namespace: "openagents.mail"
          })
          const calRes = yield* gw.search(makeAccountCtx("acct_mcp_ade3"), {
            namespace: "openagents.calendar"
          })
          const notesRes = yield* gw.search(makeAccountCtx("acct_mcp_ade3"), {
            namespace: "openagents.notes"
          })
          return { mailRes, calRes, notesRes }
        }).pipe(Effect.provide(gwLayer))

        expect(gwSearch.mailRes.items.map((i) => i.path)).toEqual([
          "openagents.mail.create_draft",
          "openagents.mail.list_inbox",
          "openagents.mail.read_thread",
          "openagents.mail.send_draft"
        ])
        expect(gwSearch.calRes.items.map((i) => i.path)).toEqual([
          "openagents.calendar.create_event",
          "openagents.calendar.list_events"
        ])
        expect(gwSearch.notesRes.items.map((i) => i.path)).toEqual([
          "openagents.notes.append",
          "openagents.notes.read",
          "openagents.notes.search"
        ])
      })
  )
})

// ---- 4. @effect/ui HtmlPlay UI Tests (DraftApprovalCard & ConnectedConsumerAppsSection) ----

describe("ADE-3 Minimal Monochrome UI: DraftApprovalCard & /settings/accounts Rows (#51)", () => {
  beforeEach(() => setWebExtendedWorkspaceUiForTests(true))
  afterEach(() => setWebExtendedWorkspaceUiForTests(null))
  it.effect(
    "drives DraftApprovalCard inline Edit draft -> Approve & Send, plus Snooze and Archive flows",
    () =>
      Effect.gen(function*() {
        const eventsLog: Array<string> = []

        const makeSampleDraft = (
          draftId: string,
          priority: "vip" | "actionable" = "vip"
        ): EmailDraftRecord => ({
          draftId,
          accountId: "acct_ui_ade3",
          connectionId: "capp_gws_1",
          to: "ceo@acme.com",
          subject: "Re: Board deck numbers",
          body: "Hi Elena, sharing the Q4 ARR slide shortly.",
          inReplyToThreadId: "thr_vip_1",
          priority,
          status: "pending_approval",
          approvalTokenHash: "a".repeat(64),
          createdAtMs: 1_800_000_000_000
        })

        const HarnessModel = Schema.Struct({
          draftA: EmailDraftRecord,
          draftB: EmailDraftRecord,
          draftC: EmailDraftRecord
        })
        const HarnessMessage = UiSchema.TaggedEnum({
          Approved: { key: Schema.Literals(["A", "B", "C"]), draftId: Schema.String, body: Schema.String },
          SavedEdit: { key: Schema.Literals(["A", "B", "C"]), draftId: Schema.String, body: Schema.String },
          Snoozed: { key: Schema.Literals(["A", "B", "C"]), draftId: Schema.String },
          Archived: { key: Schema.Literals(["A", "B", "C"]), draftId: Schema.String }
        })

        const CardHarness = Html.component({
          name: "DraftApprovalCardHarness",
          model: HarnessModel,
          message: HarnessMessage
        }).make({
          init: () => ({
            draftA: makeSampleDraft("edraft_ui_a", "vip"),
            draftB: makeSampleDraft("edraft_ui_b", "actionable"),
            draftC: makeSampleDraft("edraft_ui_c", "actionable")
          }),
          update: {
            Approved: ($, { key, draftId, body }) => {
              eventsLog.push(`approve_send:${draftId}:${body}`)
              if (key === "A") {
                return $.evolve({
                  draftA: { ...$.model.draftA, body, status: "approved_sent" as const, sentAtMs: 1_800_000_100_000 }
                })
              }
              return $.model
            },
            SavedEdit: ($, { key, draftId, body }) => {
              eventsLog.push(`edit:${draftId}:${body}`)
              if (key === "A") {
                return $.evolve({ draftA: { ...$.model.draftA, body } })
              }
              return $.model
            },
            Snoozed: ($, { key, draftId }) => {
              eventsLog.push(`snooze:${draftId}`)
              if (key === "B") {
                return $.evolve({
                  draftB: { ...$.model.draftB, status: "snoozed" as const }
                })
              }
              return $.model
            },
            Archived: ($, { key, draftId }) => {
              eventsLog.push(`archive:${draftId}`)
              if (key === "C") {
                return $.evolve({
                  draftC: { ...$.model.draftC, status: "archived" as const }
                })
              }
              return $.model
            }
          },
          view: (h, model) =>
            h.div.class("flex flex-col gap-3").children(
              DraftApprovalCard(h, {
                key: "draft-a",
                props: { draft: model.draftA, testId: "draft-card-a" },
                onEmit: {
                  RequestedApproveAndSend: ({ draftId, body }) =>
                    HarnessMessage.Approved({ key: "A", draftId, body }),
                  RequestedSaveEdit: ({ draftId, body }) =>
                    HarnessMessage.SavedEdit({ key: "A", draftId, body }),
                  RequestedSnooze: ({ draftId }) =>
                    HarnessMessage.Snoozed({ key: "A", draftId }),
                  RequestedArchive: ({ draftId }) =>
                    HarnessMessage.Archived({ key: "A", draftId })
                }
              }),
              DraftApprovalCard(h, {
                key: "draft-b",
                props: { draft: model.draftB, testId: "draft-card-b" },
                onEmit: {
                  RequestedApproveAndSend: ({ draftId, body }) =>
                    HarnessMessage.Approved({ key: "B", draftId, body }),
                  RequestedSaveEdit: ({ draftId, body }) =>
                    HarnessMessage.SavedEdit({ key: "B", draftId, body }),
                  RequestedSnooze: ({ draftId }) =>
                    HarnessMessage.Snoozed({ key: "B", draftId }),
                  RequestedArchive: ({ draftId }) =>
                    HarnessMessage.Archived({ key: "B", draftId })
                }
              }),
              DraftApprovalCard(h, {
                key: "draft-c",
                props: { draft: model.draftC, testId: "draft-card-c" },
                onEmit: {
                  RequestedApproveAndSend: ({ draftId, body }) =>
                    HarnessMessage.Approved({ key: "C", draftId, body }),
                  RequestedSaveEdit: ({ draftId, body }) =>
                    HarnessMessage.SavedEdit({ key: "C", draftId, body }),
                  RequestedSnooze: ({ draftId }) =>
                    HarnessMessage.Snoozed({ key: "C", draftId }),
                  RequestedArchive: ({ draftId }) =>
                    HarnessMessage.Archived({ key: "C", draftId })
                }
              })
            )
        })

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(CardHarness, {})
          yield* TestClock.adjust("20 millis")

          // Card A renders recipient, subject, VIP badge, and 4 actions
          const cardA = Locator.testId("draft-card-a")
          yield* play.expect(cardA).toExist()
          yield* play.expect(Locator.inside(cardA, Locator.testId("draft-approval-priority-badge"))).toHaveText("VIP")
          yield* play.expect(Locator.inside(cardA, Locator.testId("draft-approval-subject"))).toHaveText("Re: Board deck numbers")
          yield* play.expect(Locator.inside(cardA, Locator.testId("draft-approval-textarea"))).toBeAbsent()

          // Toggle "Edit draft" -> update text in Textarea -> click "Approve & Send"
          yield* play.click(Locator.inside(cardA, Locator.testId("draft-edit-btn")))
          yield* TestClock.adjust("20 millis")
          const textarea = Locator.inside(cardA, Locator.testId("draft-approval-textarea"))
          yield* play.expect(textarea).toExist()
          yield* play.type(textarea, "Hi Elena, final ARR is $4.8M — attached!")
          yield* TestClock.adjust("20 millis")

          yield* play.click(Locator.inside(cardA, Locator.testId("draft-approve-send-btn")))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(cardA).toHaveAttribute("data-draft-status", "approved_sent")

          // Card B: click "Snooze"
          const cardB = Locator.testId("draft-card-b")
          yield* play.click(Locator.inside(cardB, Locator.testId("draft-snooze-btn")))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(cardB).toHaveAttribute("data-draft-status", "snoozed")

          // Card C: click "Archive"
          const cardC = Locator.testId("draft-card-c")
          yield* play.click(Locator.inside(cardC, Locator.testId("draft-archive-btn")))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(cardC).toHaveAttribute("data-draft-status", "archived")

          expect(eventsLog).toEqual([
            "approve_send:edraft_ui_a:Hi Elena, final ARR is $4.8M — attached!",
            "snooze:edraft_ui_b",
            "archive:edraft_ui_c"
          ])
        }).pipe(Effect.provide(TestHost.layer()))
      })
  )

  it.effect(
    "renders whisper-quiet Connected Consumer Apps inside existing /settings/accounts with 1-click Disconnect and ZERO extra settings tabs",
    () =>
      Effect.gen(function*() {
        let connections: Array<ConsumerAppConnectionRecord> = [
          {
            connectionId: "capp_gws_ui",
            accountId: "acct_ui_ade3",
            provider: "google_workspace",
            displayName: CONSUMER_OAUTH_PROVIDERS.google_workspace.displayName,
            accountLabel: "alice@acme.com",
            grantedScopes: [...CONSUMER_OAUTH_PROVIDERS.google_workspace.defaultScopes],
            status: "connected",
            connectedAtMs: 1_800_000_000_000,
            expiresAtMs: 1_800_003_600_000
          },
          {
            connectionId: "capp_slack_ui",
            accountId: "acct_ui_ade3",
            provider: "slack",
            displayName: CONSUMER_OAUTH_PROVIDERS.slack.displayName,
            accountLabel: "Acme HQ",
            grantedScopes: [...CONSUMER_OAUTH_PROVIDERS.slack.defaultScopes],
            status: "connected",
            connectedAtMs: 1_800_000_000_000,
            expiresAtMs: null
          },
          {
            connectionId: "capp_notion_ui",
            accountId: "acct_ui_ade3",
            provider: "notion",
            displayName: CONSUMER_OAUTH_PROVIDERS.notion.displayName,
            accountLabel: "Acme Wiki",
            grantedScopes: [...CONSUMER_OAUTH_PROVIDERS.notion.defaultScopes],
            status: "connected",
            connectedAtMs: 1_800_000_000_000,
            expiresAtMs: null
          }
        ]
        const disconnectedProviders: Array<string> = []

        const testLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/settings/accounts" }),
          TestHost.layer(),
          SessionCommandsNoop,
          SessionStream.layerSsr,
          WorkspaceQueriesSsr,
          AuthStatusQuery.toLayer(() =>
            Effect.succeed({
              checked: true,
              authenticated: true,
              signedIn: true,
              isAdmin: false,
              authRequired: false,
              workosEnabled: true,
              label: "Alice Founder",
              email: "alice@openagents.com",
              githubConnected: true,
              githubNeedsReauth: false,
              githubLogin: "alice-founder",
              githubScopes: ["repo"]
            })
          ),
          AccountBalancesQuery.toLayer(() =>
            Stream.succeed({
              balance: {
                accountId: "acct_ui_ade3",
                paidMsat: 0,
                promoMicros: 10_000_000,
                promoNearestExpiryMs: null,
                updatedAtMs: 1_800_000_000_000
              }
            })
          ),
          ProviderAccountsQuery.toLayer(() =>
            Stream.succeed({
              accounts: [makeManagedProviderAccount("acct_ui_ade3", 1_800_000_000_000)],
              checkedAtMs: 1_800_000_000_000
            })
          ),
          RuntimesQuery.toLayer(() =>
            Effect.succeed({
              runtimes: [],
              policy: {
                managed: false,
                allowedRuntimes: null,
                allowCustomLocalAcp: true
              },
              checkedAtMs: 1_800_000_000_000
            })
          ),
          BrowserSessionsQuery.toLayer(() =>
            Effect.succeed({
              sessions: [],
              policy: {
                managed: false,
                allowExternalBrowserSessions: true,
                allowedBrowserOrigins: null
              },
              checkedAtMs: 1_800_000_000_000
            })
          ),
          ConsumerAppsQuery.toLayer(() =>
            Effect.succeed({
              connections: [...connections],
              providers: [
                CONSUMER_OAUTH_PROVIDERS.google_workspace,
                CONSUMER_OAUTH_PROVIDERS.slack,
                CONSUMER_OAUTH_PROVIDERS.notion
              ],
              checkedAtMs: 1_800_000_000_500
            })
          ),
          DisconnectConsumerAppCommand.toLayer(({ provider }) => {
            disconnectedProviders.push(provider)
            connections = connections.filter((c) => c.provider !== provider)
            return Effect.succeed(DisconnectConsumerAppAck.Disconnected({ provider }))
          })
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          // Zero extra settings tabs! Strictly the exact same 7 sections.
          for (const section of [
            "general",
            "keybindings",
            "accounts",
            "notifications",
            "voice",
            "usage",
            "diagnostics"
          ]) {
            yield* play.expect(Locator.testId(`settings-nav-${section}`)).toExist()
          }
          yield* play.expect(Locator.testId("settings-nav-apps")).toBeAbsent()
          yield* play.expect(Locator.testId("settings-nav-connectors")).toBeAbsent()
          yield* play.expect(Locator.testId("settings-nav-email")).toBeAbsent()

          // Zero OAuth JSON forms or raw inputs inside ConnectedConsumerAppsSection
          const section = Locator.testId("connected-consumer-apps-section")
          yield* play.expect(section).toExist()
          yield* play.expect(Locator.inside(section, Locator.tag("input"))).toBeAbsent()
          yield* play.expect(Locator.inside(section, Locator.tag("textarea"))).toBeAbsent()

          // Renders single-line monochrome rows for Google Workspace, Slack, and Notion
          yield* play.expect(Locator.testId("consumer-app-row-google_workspace")).toExist()
          yield* play
            .expect(Locator.text("Google Workspace (Gmail · Calendar · Drive)"))
            .toExist()
          yield* play.expect(Locator.testId("consumer-app-row-slack")).toExist()
          yield* play.expect(Locator.testId("consumer-app-row-notion")).toExist()

          // Click "Disconnect" on Google Workspace -> removes row cleanly and shows notice
          yield* play.click(Locator.testId("consumer-app-disconnect-btn-google_workspace"))
          yield* TestClock.adjust("50 millis")

          expect(disconnectedProviders).toEqual(["google_workspace"])
          yield* play.expect(Locator.testId("connected-consumer-apps-notice")).toExist()
          yield* play.expect(Locator.testId("consumer-app-row-google_workspace")).toBeAbsent()
          yield* play.expect(Locator.testId("consumer-app-row-slack")).toExist()
          yield* play.expect(Locator.testId("consumer-app-row-notion")).toExist()
        }).pipe(Effect.provide(testLayer))
      })
  )
})
