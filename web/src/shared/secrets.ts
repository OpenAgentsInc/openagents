import { Schema } from "effect"
import { type SupportedLocale, t } from "./i18n.ts"

/**
 * Shared client/server contracts for 1Password secret providers and in-thread
 * ephemeral Secret Request cards.
 *
 * Security invariant: Secret values are NEVER embedded in `SecretRequestItem`
 * or persisted in Convex `turnEvents` / chat transcripts.
 */
export const SecretProviderKind = Schema.Literals([
  "one_password_cli",
  "one_password_service_account",
  "one_password_connect"
])
export type SecretProviderKind = typeof SecretProviderKind.Type

export const SecretSourceSummary = Schema.Struct({
  id: Schema.String,
  kind: SecretProviderKind,
  label: Schema.String,
  referencePlaceholder: Schema.String,
  invalidReferenceMessage: Schema.String
})
export type SecretSourceSummary = typeof SecretSourceSummary.Type

export const SecretRequestDelivery = Schema.Literals(["memory", "loopback_proxy", "file"])
export type SecretRequestDelivery = typeof SecretRequestDelivery.Type

export const SecretRequestStatus = Schema.Literals([
  "pending",
  "saved",
  "declined",
  "cancelled"
])
export type SecretRequestStatus = typeof SecretRequestStatus.Type

export const SecretRequestField = Schema.Struct({
  name: Schema.String,
  label: Schema.String,
  placeholder: Schema.optional(Schema.String),
  secret: Schema.optional(Schema.Boolean)
})
export type SecretRequestField = typeof SecretRequestField.Type

/**
 * Metadata-only secret request item safe to render in UI and project without
 * ever containing secret values.
 */
export const SecretRequestItem = Schema.Struct({
  id: Schema.String,
  sessionId: Schema.String,
  label: Schema.String,
  reason: Schema.String,
  url: Schema.optional(Schema.String),
  placeholder: Schema.optional(Schema.String),
  delivery: Schema.optional(SecretRequestDelivery),
  fields: Schema.optional(Schema.Array(SecretRequestField)),
  status: SecretRequestStatus,
  createdAtMs: Schema.Number
})
export type SecretRequestItem = typeof SecretRequestItem.Type

// 1Password secret reference syntax: keeps `{{`, `}}`, control characters, and
// line breaks strictly out of `op inject` templates.
const OP_SEGMENT = String.raw`[A-Za-z0-9._-](?:[A-Za-z0-9 ._-]*[A-Za-z0-9._-])?`
const OP_REFERENCE_RE = new RegExp(
  String.raw`^op://${OP_SEGMENT}(?:/${OP_SEGMENT}){2,3}(?:\?[a-z-]+=[A-Za-z0-9_-]+)?$`
)
export const MAX_ONE_PASSWORD_REFERENCE_LENGTH = 1024

export const isValidOnePasswordReference = (reference: string): boolean => {
  const trimmed = reference.trim()
  return (
    trimmed.length > 0 &&
    trimmed.length <= MAX_ONE_PASSWORD_REFERENCE_LENGTH &&
    OP_REFERENCE_RE.test(trimmed)
  )
}

export interface ParsedOnePasswordReference {
  readonly vault: string
  readonly item: string
  readonly section?: string | undefined
  readonly field: string
}

export const parseOnePasswordReference = (
  reference: string
): ParsedOnePasswordReference | null => {
  const trimmed = reference.trim()
  if (!isValidOnePasswordReference(trimmed)) return null
  const withoutScheme = trimmed.slice("op://".length).split("?")[0] ?? ""
  const parts = withoutScheme.split("/")
  if (parts.length === 3) {
    return { vault: parts[0]!, item: parts[1]!, field: parts[2]! }
  }
  if (parts.length === 4) {
    return {
      vault: parts[0]!,
      item: parts[1]!,
      section: parts[2]!,
      field: parts[3]!
    }
  }
  return null
}

// `op --account` shorthand / sign-in address / ID; never starts with `-` to prevent flag injection.
const OP_ACCOUNT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/

export const isValidOnePasswordAccount = (account: string): boolean =>
  OP_ACCOUNT_RE.test(account.trim())

export const ONE_PASSWORD_PLACEHOLDER = "op://vault/item/field"
export const ONE_PASSWORD_INVALID_REFERENCE_MESSAGE =
  "Use a 1Password reference like op://vault/item/field."

/**
 * Parses an optional safe `http(s)` documentation/token URL from the request
 * `url` field or single inline link in `reason`. Non-http(s) schemes are rejected.
 */
export const extractSecretRequestLink = (
  item: Pick<SecretRequestItem, "url" | "reason">
): { readonly href: string; readonly host: string } | null => {
  const candidate = item.url?.trim() || extractSingleReasonUrl(item.reason)
  if (!candidate) return null
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null
    return { href: parsed.href, host: parsed.host }
  } catch {
    return null
  }
}

const extractSingleReasonUrl = (reason: string): string | null => {
  const matches = Array.from(reason.matchAll(/https?:\/\/[^\s<>"'`)}\]]+/gi), (m) =>
    m[0].replace(/[.,;:!?]+$/, "")
  )
  const unique = new Set(matches)
  return unique.size === 1 ? ([...unique][0] ?? null) : null
}

export const secretRequestPrivacyText = (
  delivery: SecretRequestDelivery | undefined,
  locale?: SupportedLocale
): string =>
  delivery === "file"
    ? t("secretRequest.privacyFile", undefined, locale)
    : t("secretRequest.privacyMemory", undefined, locale)

export const secretRequestStatusLabel = (
  status: Exclude<SecretRequestStatus, "pending">,
  locale?: SupportedLocale
): string => {
  switch (status) {
    case "saved":
      return t("secretRequest.statusSaved", undefined, locale)
    case "declined":
      return t("secretRequest.statusDeclined", undefined, locale)
    case "cancelled":
      return t("secretRequest.statusCancelled", undefined, locale)
  }
}
