import { Effect, Layer, Option, Schema } from "effect"
import { McpServer, Tool, Toolkit } from "effect/ai"
import {
  BrowserSessionVault,
  type BrowserSessionVaultApi
} from "../server/BrowserSessionVault.ts"
import {
  WorkspaceBrowserCdpRunner,
  type WorkspaceBrowserCdpRunnerApi
} from "../server/WorkspaceBrowserCdpRunner.ts"
import { ManagedPolicy } from "../server/ManagedPolicy.ts"
import {
  BrowserApprovalCardMetadataSchema,
  BrowserHostKindSchema,
  BrowserSessionPolicySummarySchema,
  BrowserSessionRecordSchema,
  BrowserSignInCardMetadataSchema,
  BrowserStorageModeSchema
} from "@openagentsinc/shared/browser-policy-schema.ts"
import { BROWSER_MCP_WRITE_TOOLS, McpCurrentAccount } from "./OAuthServer.ts"
import { withMcpSpan } from "./Telemetry.ts"

export { BROWSER_MCP_WRITE_TOOLS }

/**
 * Authenticated Browser Session Vault MCP Control-Plane Surface (#50 / ADE-2):
 *  - `browser_open_signin`    (`openagents.browser.open_signin`)    — write (`mcp:write`); emits inline BrowserSignInCard (ZERO password inputs!)
 *  - `browser_sessions_list`  (`openagents.browser.sessions_list`)  — read  (`mcp:read`); strictly non-secret metadata only
 *  - `browser_revoke_session` (`openagents.browser.revoke_session`) — write (`mcp:write`, destructive); permanently wipes encrypted ciphertext
 *  - `browser_navigate`       (`openagents.browser.navigate`)       — write (`mcp:write`); strictly enforces granted https:// origins & SSRF guard
 *  - `browser_act`            (`openagents.browser.act`)            — write (`mcp:write`); read actions succeed, write actions pause for ApprovalCard confirmation!
 */

export const BROWSER_MCP_TOOL_NAMES = [
  "browser_open_signin",
  "browser_sessions_list",
  "browser_revoke_session",
  "browser_navigate",
  "browser_act"
] as const

const BrowserActionRiskClassificationSchema = Schema.Struct({
  risk: Schema.Literals(["read", "write"]),
  requiresApproval: Schema.Boolean,
  normalizedKind: Schema.String,
  category: Schema.Literals([
    "navigation",
    "observation",
    "form_mutation",
    "state_mutation",
    "sensitive_input",
    "destructive_or_financial",
    "file_transfer",
    "cross_origin"
  ]),
  summary: Schema.String,
  reason: Schema.String
})

const BrowserOpenSignInTool = Tool.make("browser_open_signin", {
  description:
    "Open a Human-Supremacy login flow for an external public https:// origin (e.g. https://notion.so). Returns an inline BrowserSignInCard prompt so the user logs in via Take Control (passkey/SSO/1Password) and hands control back. NEVER asks for or captures passwords.",
  parameters: Schema.Struct({
    url: Schema.String,
    label: Schema.optional(Schema.String),
    host_kind: Schema.optional(BrowserHostKindSchema),
    storage_mode: Schema.optional(BrowserStorageModeSchema),
    preview_session_id: Schema.optional(Schema.String),
    ttl_ms: Schema.optional(Schema.Number)
  }),
  success: Schema.Struct({
    session: BrowserSessionRecordSchema,
    signInUrl: Schema.String,
    instructions: Schema.String,
    card: BrowserSignInCardMetadataSchema
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

const BrowserSessionsListTool = Tool.make("browser_sessions_list", {
  description:
    "List authenticated external browser sessions for the current account (non-secret metadata only: origin, status, cookieCount, lastUsedAtMs — zero cookies, passwords, or ciphertext) plus active enterprise ManagedPolicy constraints.",
  parameters: Schema.Struct({
    status: Schema.optional(Schema.Literals(["awaiting_signin", "active", "revoked", "expired"]))
  }),
  success: Schema.Struct({
    sessions: Schema.Array(BrowserSessionRecordSchema),
    policy: BrowserSessionPolicySummarySchema,
    count: Schema.Number
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const BrowserRevokeSessionTool = Tool.make("browser_revoke_session", {
  description:
    "Immediately revoke an authenticated browser session and permanently wipe its AES-256-GCM encrypted cookies and storage snapshot.",
  parameters: Schema.Struct({
    session_id: Schema.String
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    sessionId: Schema.String,
    revoked: Schema.Boolean
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const BrowserNavigateTool = Tool.make("browser_navigate", {
  description:
    "Navigate an active authenticated browser session to an explicit user-granted public https:// URL. Strictly blocks loopback, RFC1918 private IPs, IPv6 ULA, cloud metadata, non-HTTPS schemes, and ungranted origins. Cross-origin navigation within granted origins requires ApprovalCard confirmation.",
  parameters: Schema.Struct({
    session_id: Schema.String,
    url: Schema.String,
    approval_token: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    status: Schema.Literals(["allowed", "approval_required"]),
    executed: Schema.Boolean,
    risk: Schema.Literals(["read", "write"]),
    requiresApproval: Schema.Boolean,
    approved: Schema.Boolean,
    targetUrl: Schema.String,
    session: BrowserSessionRecordSchema,
    classification: BrowserActionRiskClassificationSchema,
    approvalId: Schema.optional(Schema.String),
    approvalCard: Schema.optional(BrowserApprovalCardMetadataSchema)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

const BrowserActTool = Tool.make("browser_act", {
  description:
    "Perform a policy-classified action inside an active authenticated browser session. Read actions (navigate_granted, scroll, screenshot, extract_dom) run immediately; ANY state-changing write action (click_submit, type_sensitive, fill_form, form_submit, submit, http_mutation, mutate, send, delete, purchase, download, cross_origin_nav) pauses with status='approval_required' and an ApprovalCard payload unless a valid single-use approval_token is provided.",
  parameters: Schema.Struct({
    session_id: Schema.String,
    kind: Schema.String,
    summary: Schema.optional(Schema.String),
    target_url: Schema.optional(Schema.String),
    selector: Schema.optional(Schema.String),
    label: Schema.optional(Schema.String),
    method: Schema.optional(Schema.String),
    is_submit: Schema.optional(Schema.Boolean),
    field_type: Schema.optional(Schema.String),
    screenshot_data_url: Schema.optional(Schema.String),
    approval_token: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    status: Schema.Literals(["allowed", "approval_required"]),
    executed: Schema.Boolean,
    risk: Schema.Literals(["read", "write"]),
    requiresApproval: Schema.Boolean,
    approved: Schema.Boolean,
    session: BrowserSessionRecordSchema,
    classification: BrowserActionRiskClassificationSchema,
    targetUrl: Schema.optional(Schema.String),
    approvalId: Schema.optional(Schema.String),
    approvalCard: Schema.optional(BrowserApprovalCardMetadataSchema)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

export const BrowserMcpToolkit = Toolkit.make(
  BrowserOpenSignInTool,
  BrowserSessionsListTool,
  BrowserRevokeSessionTool,
  BrowserNavigateTool,
  BrowserActTool
)

export interface BrowserToolkitDeps {
  readonly vault: BrowserSessionVaultApi
  readonly cdpRunner?: WorkspaceBrowserCdpRunnerApi | undefined
}

export const makeBrowserToolkitHandlers = (deps: BrowserToolkitDeps) =>
  BrowserMcpToolkit.toLayer({
    browser_open_signin: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        return yield* deps.vault
          .startSignIn(account.accountId, {
            url: params.url,
            ...(params.label !== undefined ? { label: params.label } : {}),
            ...(params.host_kind !== undefined ? { hostKind: params.host_kind } : {}),
            ...(params.storage_mode !== undefined ? { storageMode: params.storage_mode } : {}),
            ...(params.preview_session_id !== undefined
              ? { previewSessionId: params.preview_session_id }
              : {}),
            ...(params.ttl_ms !== undefined ? { ttlMs: params.ttl_ms } : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
      }).pipe(withMcpSpan({ method: "tools/call", target: "browser_open_signin" })),

    browser_sessions_list: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const all = yield* deps.vault
          .listSessions(account.accountId)
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        const filtered =
          params.status !== undefined ? all.filter((s) => s.status === params.status) : all
        return {
          sessions: [...filtered],
          policy: deps.vault.policySummary(),
          count: filtered.length
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "browser_sessions_list" })),

    browser_revoke_session: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const sid = params.session_id.trim()
        if (sid.length === 0) {
          return yield* Effect.fail("invalid_input: session_id is required.")
        }
        const res = yield* deps.vault
          .revokeSession(account.accountId, sid)
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return {
          ok: true,
          sessionId: sid,
          revoked: res.revoked
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "browser_revoke_session" })),

    browser_navigate: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const sid = params.session_id.trim()
        if (sid.length === 0) {
          return yield* Effect.fail("invalid_input: session_id is required.")
        }
        const evaluated = yield* deps.vault
          .evaluateAction(account.accountId, sid, {
            kind: "navigate_granted",
            targetUrl: params.url,
            ...(params.approval_token !== undefined
              ? { approvalToken: params.approval_token }
              : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        if (
          evaluated.status === "allowed" &&
          deps.cdpRunner &&
          (yield* deps.cdpRunner.isAvailable())
        ) {
          const restored = yield* deps.vault
            .restoreSnapshotForOrigin(account.accountId, sid, evaluated.session.origin)
            .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
          yield* deps.cdpRunner
            .withIsolatedSession((liveSession) =>
              Effect.gen(function*() {
                yield* liveSession.injectHostOnlyCookies(
                  evaluated.session.origin,
                  restored.snapshot.cookies
                )
                yield* liveSession.executeStep({
                  index: 0,
                  step: { op: "navigate", url: evaluated.targetUrl ?? params.url },
                  expectedOrigin: evaluated.session.origin,
                  grantedOrigins: evaluated.session.grantedOrigins ?? [evaluated.session.origin],
                  risk: evaluated.risk
                })
              })
            )
            .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        }
        return {
          status: evaluated.status,
          executed: evaluated.executed,
          risk: evaluated.risk,
          requiresApproval: evaluated.requiresApproval,
          approved: evaluated.approved,
          targetUrl: evaluated.targetUrl ?? params.url,
          session: evaluated.session,
          classification: evaluated.classification,
          ...(evaluated.status === "approval_required"
            ? {
                approvalId: evaluated.approvalId,
                approvalCard: evaluated.approvalCard
              }
            : {})
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "browser_navigate" })),

    browser_act: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const sid = params.session_id.trim()
        if (sid.length === 0) {
          return yield* Effect.fail("invalid_input: session_id is required.")
        }
        const evaluated = yield* deps.vault
          .evaluateAction(account.accountId, sid, {
            kind: params.kind,
            ...(params.summary !== undefined ? { summary: params.summary } : {}),
            ...(params.target_url !== undefined ? { targetUrl: params.target_url } : {}),
            ...(params.selector !== undefined ? { selector: params.selector } : {}),
            ...(params.label !== undefined ? { label: params.label } : {}),
            ...(params.method !== undefined ? { method: params.method } : {}),
            ...(params.is_submit !== undefined ? { isSubmit: params.is_submit } : {}),
            ...(params.field_type !== undefined ? { fieldType: params.field_type } : {}),
            ...(params.screenshot_data_url !== undefined
              ? { screenshotDataUrl: params.screenshot_data_url }
              : {}),
            ...(params.approval_token !== undefined
              ? { approvalToken: params.approval_token }
              : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return {
          status: evaluated.status,
          executed: evaluated.executed,
          risk: evaluated.risk,
          requiresApproval: evaluated.requiresApproval,
          approved: evaluated.approved,
          session: evaluated.session,
          classification: evaluated.classification,
          ...(evaluated.targetUrl !== undefined ? { targetUrl: evaluated.targetUrl } : {}),
          ...(evaluated.status === "approval_required"
            ? {
                approvalId: evaluated.approvalId,
                approvalCard: evaluated.approvalCard
              }
            : {})
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "browser_act" }))
  })

export const makeBrowserControlPlaneRegistrations = () =>
  Layer.unwrap(
    Effect.gen(function*() {
      const vaultOpt = yield* Effect.serviceOption(BrowserSessionVault)
      const policyOpt = yield* Effect.serviceOption(ManagedPolicy)
      const cdpRunnerOpt = yield* Effect.serviceOption(WorkspaceBrowserCdpRunner)
      const vault =
        vaultOpt._tag === "Some"
          ? vaultOpt.value
          : BrowserSessionVault.makeMemory({
              policy: Option.getOrUndefined(policyOpt)
            })
      const handlers = makeBrowserToolkitHandlers({
        vault,
        cdpRunner: Option.getOrUndefined(cdpRunnerOpt)
      })
      return McpServer.toolkit(BrowserMcpToolkit).pipe(Layer.provide(handlers))
    })
  )
