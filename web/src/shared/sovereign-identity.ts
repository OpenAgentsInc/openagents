import { Schema } from "effect"

/**
 * Sovereign Portable Identity (NIP-98 / NIP-AGENT `kind: 30187`) and
 * Owner-Encrypted `NIP-ATIF` (`kind: 3198` / `3199`) wire & domain schemas (#55 / ADE-7).
 *
 * Strictly browser + Node safe (zero `node:crypto` imports).
 * Strictly excludes all payment / spend / X402 / Lightning fields.
 */

export const NIP98_EVENT_KIND = 27235 as const
export const NIP_AGENT_EVENT_KIND = 30187 as const
export const NIP_ATIF_SESSION_EVENT_KIND = 3198 as const
export const NIP_ATIF_TRAJECTORY_EVENT_KIND = 3199 as const

export const NIP_AGENT_SCHEMA_VERSION = "openagents.nip-agent.v1" as const
export const NIP_ATIF_ENCRYPTED_FORMAT = "nip-atif-encrypted.v1" as const
export const NIP_ATIF_REDACTED_EVAL_FORMAT = "nip-atif-redacted-eval.v1" as const

export const NostrTagSchema = Schema.Array(Schema.String)
export type NostrTag = typeof NostrTagSchema.Type

export const SignedNostrEventSchema = Schema.Struct({
  id: Schema.String,
  pubkey: Schema.String,
  created_at: Schema.Number,
  kind: Schema.Number,
  tags: Schema.Array(NostrTagSchema),
  content: Schema.String,
  sig: Schema.String
})
export type SignedNostrEventPayload = typeof SignedNostrEventSchema.Type

export const Nip98VerificationResult = Schema.Struct({
  valid: Schema.Boolean,
  pubkeyHex: Schema.String,
  npub: Schema.String,
  eventId: Schema.String,
  method: Schema.String,
  url: Schema.String,
  createdAt: Schema.Number,
  reason: Schema.optional(Schema.String)
})
export type Nip98VerificationResult = typeof Nip98VerificationResult.Type

export const NipAgentRuntimeEntry = Schema.Struct({
  slug: Schema.String,
  displayName: Schema.String,
  kind: Schema.String,
  transportKind: Schema.String,
  hostScope: Schema.String,
  model: Schema.optional(Schema.String),
  capabilities: Schema.Array(Schema.String)
})
export type NipAgentRuntimeEntry = typeof NipAgentRuntimeEntry.Type

export const NipAgentDefinition = Schema.Struct({
  schemaVersion: Schema.Literal(NIP_AGENT_SCHEMA_VERSION),
  kind: Schema.Literal(NIP_AGENT_EVENT_KIND),
  dTag: Schema.String,
  name: Schema.String,
  description: Schema.String,
  authorPubkey: Schema.String,
  authorNpub: Schema.String,
  createdAt: Schema.Number,
  defaultModel: Schema.String,
  executionMode: Schema.Literals(["auto", "ask", "plan"]),
  systemPromptSummary: Schema.String,
  runtimes: Schema.Array(NipAgentRuntimeEntry),
  tags: Schema.Array(Schema.String),
  scrubbedFields: Schema.Array(Schema.String),
  digestSha256: Schema.String,
  nostrEvent: SignedNostrEventSchema
})
export type NipAgentDefinition = typeof NipAgentDefinition.Type

export const DataRightsPreferences = Schema.Struct({
  ownerEncryptedDefault: Schema.Boolean,
  allowRedactedEvalSharing: Schema.Boolean,
  linkedNpub: Schema.NullOr(Schema.String),
  linkedPubkeyHex: Schema.optional(Schema.NullOr(Schema.String)),
  updatedAtMs: Schema.Number
})
export type DataRightsPreferences = typeof DataRightsPreferences.Type

export const DEFAULT_DATA_RIGHTS_PREFERENCES: DataRightsPreferences = {
  ownerEncryptedDefault: true,
  allowRedactedEvalSharing: false,
  linkedNpub: null,
  linkedPubkeyHex: null,
  updatedAtMs: 0
}

export const NipAtifBundleKind = Schema.Literals([
  NIP_ATIF_SESSION_EVENT_KIND,
  NIP_ATIF_TRAJECTORY_EVENT_KIND
])
export type NipAtifBundleKind = typeof NipAtifBundleKind.Type

export const AtifKdfKind = Schema.Literals(["scrypt", "hkdf-sha256"])
export type AtifKdfKind = typeof AtifKdfKind.Type

export const EncryptedAtifBundle = Schema.Struct({
  format: Schema.Literal(NIP_ATIF_ENCRYPTED_FORMAT),
  bundleKind: NipAtifBundleKind,
  accountId: Schema.String,
  traceCount: Schema.Number,
  canonicalDigestSha256: Schema.String,
  algorithm: Schema.Literal("aes-256-gcm"),
  kdf: AtifKdfKind,
  kdfSaltBase64: Schema.String,
  ivBase64: Schema.String,
  authTagBase64: Schema.String,
  ciphertextBase64: Schema.String,
  aad: Schema.String,
  exportedAtMs: Schema.Number,
  ownerNpub: Schema.NullOr(Schema.String)
})
export type EncryptedAtifBundle = typeof EncryptedAtifBundle.Type

export const AtifRedactionSummary = Schema.Struct({
  secretsScrubbed: Schema.Number,
  emailsScrubbed: Schema.Number,
  headersScrubbed: Schema.Number,
  tokensScrubbed: Schema.Number,
  pathsScrubbed: Schema.Number
})
export type AtifRedactionSummary = typeof AtifRedactionSummary.Type

export const RedactedAtifExport = Schema.Struct({
  format: Schema.Literal(NIP_ATIF_REDACTED_EVAL_FORMAT),
  bundleKind: NipAtifBundleKind,
  consentVerified: Schema.Literal(true),
  traceCount: Schema.Number,
  canonicalDigestSha256: Schema.String,
  redactionSummary: AtifRedactionSummary,
  redactedAtifJsonl: Schema.String,
  exportedAtMs: Schema.Number
})
export type RedactedAtifExport = typeof RedactedAtifExport.Type

export const SovereignExportSummary = Schema.Struct({
  traceCount: Schema.Number,
  runtimeCount: Schema.Number,
  ownerEncryptedDefault: Schema.Boolean,
  allowRedactedEvalSharing: Schema.Boolean,
  lastExportedAtMs: Schema.NullOr(Schema.Number)
})
export type SovereignExportSummary = typeof SovereignExportSummary.Type

export const SovereignIdentityStatus = Schema.Struct({
  accountId: Schema.String,
  linkedNpub: Schema.NullOr(Schema.String),
  linkedPubkeyHex: Schema.NullOr(Schema.String),
  dataRights: DataRightsPreferences,
  exportSummary: SovereignExportSummary,
  checkedAtMs: Schema.Number
})
export type SovereignIdentityStatus = typeof SovereignIdentityStatus.Type

export const EMPTY_SOVEREIGN_IDENTITY_STATUS: SovereignIdentityStatus = {
  accountId: "",
  linkedNpub: null,
  linkedPubkeyHex: null,
  dataRights: DEFAULT_DATA_RIGHTS_PREFERENCES,
  exportSummary: {
    traceCount: 0,
    runtimeCount: 0,
    ownerEncryptedDefault: true,
    allowRedactedEvalSharing: false,
    lastExportedAtMs: null
  },
  checkedAtMs: 0
}

// ---- HTTP Request Schemas ----

export const Nip98AuthRequestSchema = Schema.Struct({
  event: Schema.optional(SignedNostrEventSchema),
  mode: Schema.optional(Schema.Literals(["signin", "link", "unlink"])),
  linkToCurrentAccount: Schema.optional(Schema.Boolean)
})
export type Nip98AuthRequest = typeof Nip98AuthRequestSchema.Type

export const UpdateDataRightsRequestSchema = Schema.Struct({
  ownerEncryptedDefault: Schema.optional(Schema.Boolean),
  allowRedactedEvalSharing: Schema.optional(Schema.Boolean)
})
export type UpdateDataRightsRequest = typeof UpdateDataRightsRequestSchema.Type

export const ExportNipAgentRuntimeInputSchema = Schema.Struct({
  slug: Schema.optional(Schema.String),
  displayName: Schema.String,
  kind: Schema.String,
  transportKind: Schema.optional(Schema.String),
  hostScope: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  endpointUrl: Schema.optional(Schema.String),
  desktopHostId: Schema.optional(Schema.String),
  hostname: Schema.optional(Schema.String),
  capabilities: Schema.optional(Schema.Array(Schema.String)),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String))
})
export type ExportNipAgentRuntimeInput = typeof ExportNipAgentRuntimeInputSchema.Type

export const ExportNipAgentRequestSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  dTag: Schema.optional(Schema.String),
  defaultModel: Schema.optional(Schema.String),
  executionMode: Schema.optional(Schema.Literals(["auto", "ask", "plan"])),
  systemPromptSummary: Schema.optional(Schema.String),
  tags: Schema.optional(Schema.Array(Schema.String)),
  runtimes: Schema.optional(Schema.Array(ExportNipAgentRuntimeInputSchema)),
  extraEnv: Schema.optional(Schema.Record(Schema.String, Schema.String))
})
export type ExportNipAgentRequest = typeof ExportNipAgentRequestSchema.Type

export const ImportNipAgentRequestSchema = Schema.Struct({
  definition: Schema.optional(Schema.Unknown),
  nostrEvent: Schema.optional(SignedNostrEventSchema)
})
export type ImportNipAgentRequest = typeof ImportNipAgentRequestSchema.Type

export const ExportAtifRequestSchema = Schema.Struct({
  mode: Schema.optional(Schema.Literals(["encrypted", "redacted_eval"])),
  traceIds: Schema.optional(Schema.Array(Schema.String)),
  rawAtif: Schema.optional(Schema.String),
  bundleKind: Schema.optional(NipAtifBundleKind),
  passphrase: Schema.optional(Schema.String),
  kdf: Schema.optional(AtifKdfKind)
})
export type ExportAtifRequest = typeof ExportAtifRequestSchema.Type

// ---- Pure Display Helpers ----

export const formatShortNpub = (npub: string | null | undefined): string => {
  if (!npub) return "Not linked"
  const clean = npub.trim()
  if (clean.length <= 22) return clean
  return `${clean.slice(0, 12)}…${clean.slice(-8)}`
}
