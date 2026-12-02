import { Schema } from "effect"
import {
  BROWSER_ACTION_KINDS,
  BROWSER_HOST_KINDS,
  BROWSER_SESSION_STATUSES,
  BROWSER_STORAGE_MODES
} from "./browser-policy.ts"

/**
 * Effect `Schema` wrappers matching `src/shared/browser-policy.ts` for use across
 * `@effect/ui` components, HTTP routes, MCP Control Plane tools, and Client Queries.
 */

export const BrowserSessionStatusSchema = Schema.Literals(BROWSER_SESSION_STATUSES)
export const BrowserStorageModeSchema = Schema.Literals(BROWSER_STORAGE_MODES)
export const BrowserHostKindSchema = Schema.Literals(BROWSER_HOST_KINDS)
export const BrowserActionKindSchema = Schema.Literals(BROWSER_ACTION_KINDS)

export const BrowserSessionOriginGrantSchema = Schema.Struct({
  origin: Schema.String,
  grantedAtMs: Schema.Number,
  grantedBy: Schema.String,
  allowSubdomains: Schema.optional(Schema.Boolean),
  note: Schema.optional(Schema.String)
})

export const BrowserSessionRecordSchema = Schema.Struct({
  sessionId: Schema.String,
  accountId: Schema.String,
  origin: Schema.String,
  label: Schema.String,
  status: BrowserSessionStatusSchema,
  storageMode: BrowserStorageModeSchema,
  hostKind: BrowserHostKindSchema,
  lastUsedAtMs: Schema.Number,
  createdAtMs: Schema.Number,
  expiresAtMs: Schema.NullOr(Schema.Number),
  cookieCount: Schema.Number,
  grantedOrigins: Schema.optional(Schema.Array(Schema.String)),
  previewSessionId: Schema.optional(Schema.String)
})

export const BrowserSessionPolicySummarySchema = Schema.Struct({
  managed: Schema.Boolean,
  allowExternalBrowserSessions: Schema.Boolean,
  allowedBrowserOrigins: Schema.NullOr(Schema.Array(Schema.String))
})

export const BrowserSessionsListResponseSchema = Schema.Struct({
  sessions: Schema.Array(BrowserSessionRecordSchema),
  policy: BrowserSessionPolicySummarySchema,
  checkedAtMs: Schema.Number
})

export const BrowserSessionCookieSchema = Schema.Struct({
  name: Schema.String,
  value: Schema.String,
  domain: Schema.String,
  path: Schema.String,
  secure: Schema.optional(Schema.Boolean),
  httpOnly: Schema.optional(Schema.Boolean),
  sameSite: Schema.optional(Schema.Literals(["Strict", "Lax", "None"])),
  expires: Schema.optional(Schema.Number)
})

export const BrowserSignInCardMetadataSchema = Schema.Struct({
  sessionId: Schema.String,
  origin: Schema.String,
  label: Schema.String,
  status: BrowserSessionStatusSchema,
  hostKind: BrowserHostKindSchema,
  signInUrl: Schema.String,
  prompt: Schema.String
})

export const BrowserApprovalCardMetadataSchema = Schema.Struct({
  approvalId: Schema.String,
  sessionId: Schema.String,
  origin: Schema.String,
  actionKind: Schema.String,
  summary: Schema.String,
  reason: Schema.String,
  targetUrl: Schema.optional(Schema.String),
  selector: Schema.optional(Schema.String),
  screenshotDataUrl: Schema.optional(Schema.String),
  expiresAtMs: Schema.Number
})
export type BrowserApprovalCardMetadata = typeof BrowserApprovalCardMetadataSchema.Type

export const StartBrowserSignInRequestSchema = Schema.Struct({
  url: Schema.String,
  label: Schema.optional(Schema.String),
  hostKind: Schema.optional(BrowserHostKindSchema),
  storageMode: Schema.optional(BrowserStorageModeSchema),
  previewSessionId: Schema.optional(Schema.String),
  ttlMs: Schema.optional(Schema.Number)
})

export const CompleteBrowserSignInRequestSchema = Schema.Struct({
  cookies: Schema.Array(BrowserSessionCookieSchema),
  localStorage: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  grantedOrigins: Schema.optional(Schema.Array(Schema.String)),
  label: Schema.optional(Schema.String),
  expiresAtMs: Schema.optional(Schema.Number)
})

export const BrowserActionRequestSchema = Schema.Struct({
  kind: Schema.String,
  summary: Schema.optional(Schema.String),
  targetUrl: Schema.optional(Schema.String),
  selector: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String),
  method: Schema.optional(Schema.String),
  isSubmit: Schema.optional(Schema.Boolean),
  fieldType: Schema.optional(Schema.String),
  screenshotDataUrl: Schema.optional(Schema.String),
  approvalToken: Schema.optional(Schema.String)
})

export const ApproveBrowserActionRequestSchema = Schema.Struct({
  approvalId: Schema.String
})
