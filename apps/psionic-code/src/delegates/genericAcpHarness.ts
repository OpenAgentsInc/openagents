/**
 * Layer 2 — Extensible Generic ACP Harness Template (Psionic Code v0.3+ ONLY).
 *
 * Strictly behind `#capabilities/delegates` (`apps/psionic-code/src/delegates/`,
 * 0 bytes in v0.2 `local-psionic` builds).
 *
 * Lets any external ACP v1/v2 stdio coding agent (e.g. Claude Code ACP, Codex ACP,
 * OpenCode ACP, or custom enterprise agents) plug into `SubagentHarnessRegistry`,
 * `DelegationRouter`, `CoordinatorTaskPanel`, sidechain JSONL, and Git worktree
 * confinement via a declarative config entry in
 * `~/.openagents/psionic-code/delegation-harnesses.json` with zero changes to
 * `subagent.ts` or `subagentView.ts`.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { ReasoningEffortProfile } from "../chat/preferences.ts"
import {
  SubagentBillingSource,
  SubagentHarnessError,
  type SubagentHarnessAdapter,
  type SubagentHarnessAvailability,
  type SubagentHarnessDispatchInput
} from "../chat/subagentHarnesses.ts"
import { AcpWarmProcessPool } from "./antigravityPool.ts"
import { createAcpSubagentSession } from "./antigravityHarnessAdapter.ts"

export const GenericAcpModelEntry = Schema.Struct({
  id: Schema.NonEmptyString,
  label: Schema.NonEmptyString,
  aliases: Schema.optionalKey(Schema.Array(Schema.String))
})
export type GenericAcpModelEntry = typeof GenericAcpModelEntry.Type

export const GenericAcpHarnessConfig = Schema.Struct({
  id: Schema.NonEmptyString,
  displayName: Schema.NonEmptyString,
  command: Schema.NonEmptyString,
  args: Schema.optionalKey(Schema.Array(Schema.String)),
  billingSource: Schema.optionalKey(SubagentBillingSource),
  defaultModel: Schema.optionalKey(Schema.String),
  models: Schema.optionalKey(Schema.Array(GenericAcpModelEntry)),
  env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String))
})
export type GenericAcpHarnessConfig = typeof GenericAcpHarnessConfig.Type

export const DelegationHarnessesFile = Schema.Struct({
  version: Schema.Literal(1),
  harnesses: Schema.Array(GenericAcpHarnessConfig)
})
export type DelegationHarnessesFile = typeof DelegationHarnessesFile.Type

const DelegationHarnessesFileJson = Schema.fromJsonString(DelegationHarnessesFile)

export function resolveDelegationHarnessesFilePath(homeDir: string = os.homedir()): string {
  return path.join(path.resolve(homeDir), ".openagents", "psionic-code", "delegation-harnesses.json")
}

function isCommandResolvable(
  command: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0) return false
  if (path.isAbsolute(trimmed) || trimmed.includes(path.sep)) {
    try {
      fs.accessSync(trimmed, fs.constants.X_OK)
      return true
    } catch {
      return false
    }
  }
  const pathVar = env["PATH"] ?? ""
  for (const dir of pathVar.split(path.delimiter)) {
    if (!dir) continue
    const full = path.join(dir, trimmed)
    try {
      fs.accessSync(full, fs.constants.X_OK)
      return true
    } catch {
      // continue searching PATH
    }
  }
  return false
}

export function createGenericAcpHarnessAdapter(
  config: GenericAcpHarnessConfig,
  options: {
    readonly pool?: AcpWarmProcessPool | undefined
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
  } = {}
): SubagentHarnessAdapter {
  const pool = options.pool ?? new AcpWarmProcessPool()
  const billingSource: SubagentBillingSource = config.billingSource ?? "byok"
  const models = (config.models ?? []).map((m) => ({
    id: m.id,
    label: m.label,
    aliases: [...(m.aliases ?? [])]
  }))

  return {
    id: config.id,
    displayName: config.displayName,
    billingSource,

    probeAvailability: () =>
      Effect.sync(() => {
        const baseEnv = options.env ?? process.env
        const ok = isCommandResolvable(config.command, baseEnv)
        return {
          harness: config.id,
          displayName: config.displayName,
          ready: ok,
          billingSource,
          models,
          statusSummary: ok ? `ACP ready (${config.command})` : `Command not found: ${config.command}`,
          ...(ok ? {} : { unavailableReason: `Executable '${config.command}' was not found on PATH.` })
        } satisfies SubagentHarnessAvailability
      }),

    createSession: (input: SubagentHarnessDispatchInput) =>
      Effect.gen(function* () {
        const baseEnv = options.env ?? process.env
        if (!isCommandResolvable(config.command, baseEnv)) {
          return yield* Effect.fail(
            new SubagentHarnessError({
              harness: config.id,
              code: "unavailable",
              message: `External ACP harness '${config.id}' executable '${config.command}' is not available.`
            })
          )
        }

        const resolvedModel =
          input.target.model?.trim() || config.defaultModel?.trim() || models[0]?.id || config.id
        const resolvedEffort: ReasoningEffortProfile = input.target.effort ?? "high"
        const readOnly =
          input.subagentType === "explore" ||
          input.subagentType === "plan" ||
          input.subagentType === "past_chat"

        let latestSessionId: string | undefined
        const launchEnv: Record<string, string | undefined> = {
          ...baseEnv,
          ...(config.env ?? {}),
          SSH_CONNECTION: "1",
          GIT_TERMINAL_PROMPT: "0"
        }

        const session = createAcpSubagentSession({
          pool,
          launchSpec: {
            command: config.command,
            args: config.args ?? [],
            cwd: input.worktreePath ?? input.cwd,
            env: launchEnv
          },
          harnessId: config.id,
          model: resolvedModel,
          effort: resolvedEffort,
          cwd: input.cwd,
          worktreeRoot: input.worktreePath,
          permissionMode: input.permissionMode,
          readOnly,
          resumeSessionId: input.resumeExternalSessionId,
          onSessionId: (sid) => {
            latestSessionId = sid
          }
        })

        return {
          session,
          resolvedHarness: config.id,
          resolvedModel,
          resolvedEffort,
          billingSource,
          getExternalSessionId: () => latestSessionId,
          getEstimatedUsd: () => 0
        }
      })
  }
}

export function loadConfiguredGenericAcpHarnesses(options: {
  readonly homeDir?: string | undefined
  readonly pool?: AcpWarmProcessPool | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
} = {}): ReadonlyArray<SubagentHarnessAdapter> {
  const filePath = resolveDelegationHarnessesFilePath(options.homeDir)
  try {
    if (!fs.existsSync(filePath)) return []
    const raw = fs.readFileSync(filePath, "utf8")
    const decoded = Schema.decodeOption(DelegationHarnessesFileJson)(raw)
    if (Option.isNone(decoded)) return []
    const pool = options.pool ?? new AcpWarmProcessPool()
    return decoded.value.harnesses.map((cfg) =>
      createGenericAcpHarnessAdapter(cfg, { pool, env: options.env })
    )
  } catch {
    return []
  }
}
