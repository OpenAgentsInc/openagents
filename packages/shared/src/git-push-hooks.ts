import { Schema } from "effect"
import { type SupportedLocale, t } from "./i18n.ts"

/**
 * Git push-hook inspection, digest elicitation, and approval display contracts
 * shared between the server guard (`src/server/GitPushHookGuard.ts`), worker
 * wire events (`src/shared/wire.ts`), and monochrome UI (`src/ui/ai/PushHooksApprovalDetails.ts`).
 */
export const PUSH_HOOK_NAMES = ["pre-push", "reference-transaction"] as const
export type PushHookName = (typeof PUSH_HOOK_NAMES)[number]

/** Husky v9 / Vite+ shim format that delegates to sibling `h` and `../<hookName>`. */
export const HUSKY_V9_SHIM_CONTENT = '#!/usr/bin/env sh\n. "$(dirname "$0")/h"'

export const PushHookConfiguredCommand = Schema.Struct({
  name: Schema.String,
  command: Schema.String,
  events: Schema.optional(Schema.Array(Schema.String))
})
export type PushHookConfiguredCommand = typeof PushHookConfiguredCommand.Type

export const PushHooksApprovalDetailsData = Schema.Struct({
  branch: Schema.String,
  remote: Schema.optional(Schema.String),
  files: Schema.Array(Schema.String),
  commands: Schema.Array(PushHookConfiguredCommand),
  digest: Schema.String
})
export type PushHooksApprovalDetailsData = typeof PushHooksApprovalDetailsData.Type

export interface PushHooksApprovalRow {
  readonly label: string
  readonly name?: string | undefined
  readonly code: string
}

/**
 * Builds the ordered definition-list rows for `PushHooksApprovalDetails`:
 * Branch, optional Remote, every covered hook file, every Git-configured push hook,
 * and the truncated SHA-256 fingerprint.
 */
export const pushHooksApprovalRows = (
  pushHooks: PushHooksApprovalDetailsData,
  locale?: SupportedLocale
): ReadonlyArray<PushHooksApprovalRow> => {
  const rows: Array<PushHooksApprovalRow> = [
    { label: t("pushHooks.branch", undefined, locale), code: pushHooks.branch }
  ]
  if (pushHooks.remote && pushHooks.remote.trim().length > 0) {
    rows.push({
      label: t("pushHooks.remote", undefined, locale),
      code: pushHooks.remote.trim()
    })
  }
  for (const file of pushHooks.files) {
    rows.push({ label: t("pushHooks.hookFile", undefined, locale), code: file })
  }
  for (const cmd of pushHooks.commands) {
    rows.push({
      label: t("pushHooks.configuredHook", undefined, locale),
      name: cmd.name,
      code: cmd.command
    })
  }
  if (pushHooks.digest.trim().length > 0) {
    rows.push({
      label: t("pushHooks.digest", undefined, locale),
      code:
        pushHooks.digest.length > 16
          ? `${pushHooks.digest.slice(0, 16)}…`
          : pushHooks.digest
    })
  }
  return rows
}

/**
 * Normalizes raw unknown permit `pushHooks` payloads from wire JSON cleanly.
 */
export const parsePushHooksApprovalDetails = (
  raw: unknown
): PushHooksApprovalDetailsData | undefined => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  const branch = typeof rec["branch"] === "string" ? rec["branch"].trim() : ""
  const digest = typeof rec["digest"] === "string" ? rec["digest"].trim() : ""
  if (branch.length === 0 || digest.length === 0) return undefined
  const remote =
    typeof rec["remote"] === "string" && rec["remote"].trim().length > 0
      ? rec["remote"].trim()
      : undefined
  const files = Array.isArray(rec["files"])
    ? rec["files"].filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : []
  const commands: Array<PushHookConfiguredCommand> = []
  if (Array.isArray(rec["commands"])) {
    for (const entry of rec["commands"]) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue
      const item = entry as Record<string, unknown>
      const name = typeof item["name"] === "string" ? item["name"].trim() : ""
      const command = typeof item["command"] === "string" ? item["command"].trim() : ""
      if (name.length === 0 && command.length === 0) continue
      const events = Array.isArray(item["events"])
        ? item["events"].filter((e): e is string => typeof e === "string" && e.trim().length > 0)
        : undefined
      commands.push({
        name,
        command,
        ...(events !== undefined && events.length > 0 ? { events } : {})
      })
    }
  }
  return {
    branch,
    ...(remote !== undefined ? { remote } : {}),
    files,
    commands,
    digest
  }
}

export const formatPushHooksElicitationCommand = (
  pushHooks: PushHooksApprovalDetailsData
): string => {
  const remotePart = pushHooks.remote ? `${pushHooks.remote} ` : ""
  const hookCount = pushHooks.files.length + pushHooks.commands.length
  return `git push ${remotePart}${pushHooks.branch} (${hookCount} hook${hookCount === 1 ? "" : "s"}, sha256:${pushHooks.digest.slice(0, 12)})`
}
