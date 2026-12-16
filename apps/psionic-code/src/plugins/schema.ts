/**
 * Layer 3 — Declarative Plugin Manifest Effect Schemas, Unicode Homograph /
 * Path-Traversal Name Guard, Managed Policy Schema, and Sandboxed Function-Hook Seam.
 */
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import {
  HookDefinitionSchema,
  type HookEventPayload,
  type HookExecutionResult
} from "../hooks/schema.ts"

export const PLUGIN_MANIFEST_SCHEMA_VERSION = 1 as const
export const MAX_PLUGIN_NAME_LENGTH = 64

export const PluginLayerName = Schema.Literals(["user", "project", "managed"])
export type PluginLayerName = typeof PluginLayerName.Type

export type PluginNameRejectionCode =
  | "empty"
  | "too_long"
  | "path_traversal"
  | "invisible_chars"
  | "homograph_or_confusable"
  | "invalid_format"

export type PluginNameValidationResult =
  | { readonly ok: true; readonly canonicalName: string }
  | {
      readonly ok: false
      readonly code: PluginNameRejectionCode
      readonly reason: string
    }

const INVISIBLE_OR_BIDI_RE =
  /[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0]/
const NON_ASCII_RE = /[^\x20-\x7E]/
const CANONICAL_PLUGIN_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/

/**
 * Guard against Unicode homograph/confusable spoofing (e.g. Cyrillic `а` U+0430
 * mixed with Latin `a`, fullwidth characters, non-NFKC forms), invisible/zero-width/bidi
 * control characters, and path-traversal payloads (`..`, `/`, `\`, leading `.`).
 */
export function validatePluginName(rawName: string): PluginNameValidationResult {
  if (typeof rawName !== "string" || rawName.length === 0) {
    return { ok: false, code: "empty", reason: "Plugin name must be non-empty." }
  }
  if (INVISIBLE_OR_BIDI_RE.test(rawName)) {
    return {
      ok: false,
      code: "invisible_chars",
      reason: `Plugin name contains invisible, control, or bidi-override characters.`
    }
  }
  if (
    rawName.includes("..") ||
    rawName.includes("/") ||
    rawName.includes("\\") ||
    rawName.startsWith(".") ||
    rawName.endsWith(".")
  ) {
    return {
      ok: false,
      code: "path_traversal",
      reason: `Plugin name '${rawName}' contains forbidden path-traversal or separator characters.`
    }
  }
  if (NON_ASCII_RE.test(rawName) || rawName.normalize("NFKC") !== rawName) {
    return {
      ok: false,
      code: "homograph_or_confusable",
      reason: `Plugin name '${rawName}' contains non-ASCII or confusable Unicode characters (ASCII lowercase identifiers only).`
    }
  }
  const trimmed = rawName.trim()
  if (trimmed !== rawName) {
    return {
      ok: false,
      code: "invalid_format",
      reason: `Plugin name '${rawName}' must not have leading or trailing whitespace.`
    }
  }
  if (trimmed.length > MAX_PLUGIN_NAME_LENGTH) {
    return {
      ok: false,
      code: "too_long",
      reason: `Plugin name '${trimmed}' exceeds maximum length (${MAX_PLUGIN_NAME_LENGTH}).`
    }
  }
  const lower = trimmed.toLowerCase()
  if (!CANONICAL_PLUGIN_NAME_RE.test(lower)) {
    return {
      ok: false,
      code: "invalid_format",
      reason: `Plugin name '${rawName}' must match /^[a-z0-9][a-z0-9._-]{0,63}$/.`
    }
  }
  return { ok: true, canonicalName: lower }
}

// ---------------------------------------------------------------------------
// Declarative Plugin Manifest Effect Schemas
// ---------------------------------------------------------------------------

export const PluginCommandSpecSchema = Schema.Struct({
  name: Schema.NonEmptyString,
  description: Schema.NonEmptyString,
  file: Schema.optionalKey(Schema.NonEmptyString),
  prompt: Schema.optionalKey(Schema.NonEmptyString),
  argumentHint: Schema.optionalKey(Schema.String)
})
export type PluginCommandSpec = typeof PluginCommandSpecSchema.Type

export const PluginMcpTransportSchema = Schema.Literals(["stdio", "http"])
export type PluginMcpTransport = typeof PluginMcpTransportSchema.Type

export const PluginMcpServerSpecSchema = Schema.Struct({
  name: Schema.NonEmptyString,
  transport: Schema.optionalKey(PluginMcpTransportSchema),
  command: Schema.optionalKey(Schema.NonEmptyString),
  args: Schema.optionalKey(Schema.Array(Schema.String)),
  env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  url: Schema.optionalKey(Schema.NonEmptyString),
  headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  disabled: Schema.optionalKey(Schema.Boolean)
})
export type PluginMcpServerSpec = typeof PluginMcpServerSpecSchema.Type

export const PluginLspServerSpecSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  command: Schema.NonEmptyString,
  args: Schema.optionalKey(Schema.Array(Schema.String)),
  extensions: Schema.Array(Schema.NonEmptyString),
  env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  initializationOptions: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown))
})
export type PluginLspServerSpec = typeof PluginLspServerSpecSchema.Type

export const PluginManifestSchema = Schema.Struct({
  schemaVersion: Schema.optionalKey(Schema.Number),
  name: Schema.NonEmptyString,
  version: Schema.NonEmptyString,
  description: Schema.optionalKey(Schema.String),
  commands: Schema.optionalKey(
    Schema.Array(Schema.Union([Schema.NonEmptyString, PluginCommandSpecSchema]))
  ),
  skills: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  agents: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  hooks: Schema.optionalKey(
    Schema.Union([
      Schema.Array(HookDefinitionSchema),
      Schema.Record(Schema.String, Schema.Array(Schema.Unknown))
    ])
  ),
  mcpServers: Schema.optionalKey(
    Schema.Union([
      Schema.Array(PluginMcpServerSpecSchema),
      Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Unknown))
    ])
  ),
  lspServers: Schema.optionalKey(Schema.Array(PluginLspServerSpecSchema)),
  outputStyles: Schema.optionalKey(Schema.Array(Schema.NonEmptyString))
})
export type PluginManifest = typeof PluginManifestSchema.Type

export const PluginManifestFromJson = Schema.fromJsonString(PluginManifestSchema)

export const PluginManagedPolicySchema = Schema.Struct({
  allowlist: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  denylist: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  disabled: Schema.optionalKey(Schema.Boolean)
})
export type PluginManagedPolicy = typeof PluginManagedPolicySchema.Type

// ---------------------------------------------------------------------------
// Sandboxed JS Function-Hook Worker Seam
// ---------------------------------------------------------------------------

export interface PluginFunctionHookRequest {
  readonly pluginName: string
  readonly hookName: string
  readonly modulePath: string
  readonly payload: HookEventPayload
  readonly timeoutMs: number
}

/**
 * Clean extension seam for executing programmable JS function hooks inside an
 * isolated worker/VM sandbox rather than the main Psionic Code runtime process.
 */
export interface PluginFunctionHookAdapter {
  readonly id: string
  readonly execute: (request: PluginFunctionHookRequest) => Effect.Effect<HookExecutionResult>
  readonly dispose?: (() => Effect.Effect<void>) | undefined
}

export function createDisabledFunctionHookAdapter(): PluginFunctionHookAdapter {
  return {
    id: "disabled-function-hook-adapter",
    execute: (request) =>
      Effect.succeed({
        hookName: `${request.pluginName}:${request.hookName}`,
        event: request.payload.event,
        backend: "command",
        ok: false,
        durationMs: 0,
        error:
          "Programmable JS function hooks require an explicit sandboxed PluginFunctionHookAdapter worker."
      })
  }
}
