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
import type { PriorConversationHandoffTurn } from "../capabilities/delegates.types.ts"
import type { ReasoningEffortProfile } from "../chat/preferences.ts"
import {
  SubagentBillingSource,
  SubagentHarnessError,
  type SubagentHarnessAdapter,
  type SubagentHarnessAvailability,
  type SubagentHarnessDispatchInput,
  type SubagentHarnessSessionHandle
} from "../chat/subagentHarnesses.ts"
import { AcpWarmProcessPool } from "./antigravityPool.ts"
import {
  createAcpSubagentSession,
  isWithinAllowedWorkspaceRoots,
  rememberAcpSessionTurn,
  type AcpExtendedDispatchInput,
  type AcpExtendedSessionHandle,
  type AcpHandoffFallbackInfo
} from "./antigravityHarnessAdapter.ts"

export { isWithinAllowedWorkspaceRoots }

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
  env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  accountSlots: Schema.optionalKey(Schema.Array(Schema.String))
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
    readonly homeDir?: string | undefined
    readonly nowMs?: (() => number) | undefined
  } = {}
): SubagentHarnessAdapter {
  const nowMs = options.nowMs ?? (() => Date.now())
  const pool = options.pool ?? new AcpWarmProcessPool({ nowMs })
  const billingSource: SubagentBillingSource = config.billingSource ?? "byok"
  const models = (config.models ?? []).map((m) => ({
    id: m.id,
    label: m.label,
    aliases: [...(m.aliases ?? [])]
  }))
  const configuredSlots = (config.accountSlots ?? [])
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  const sessionTurnHistory = new Map<string, Array<PriorConversationHandoffTurn>>()
  let quotaCooldownUntilMs: number | null = null

  const getEffectiveCooldownUntilMs = (): number | null => {
    const now = nowMs()
    if (configuredSlots.length > 0) {
      let earliestReset: number | null = null
      for (const slot of configuredSlots) {
        if (!pool.isSlotInCooldown(slot, now)) {
          return null
        }
        const slotUntil = pool.getSlotCooldownUntilMs(slot, now)
        if (slotUntil !== null && (earliestReset === null || slotUntil < earliestReset)) {
          earliestReset = slotUntil
        }
      }
      return earliestReset
    }
    if (quotaCooldownUntilMs !== null && now < quotaCooldownUntilMs) {
      return quotaCooldownUntilMs
    }
    return null
  }

  return {
    id: config.id,
    displayName: config.displayName,
    billingSource,

    probeAvailability: () =>
      Effect.sync(() => {
        const baseEnv = options.env ?? process.env
        const ok = isCommandResolvable(config.command, baseEnv)
        if (!ok) {
          return {
            harness: config.id,
            displayName: config.displayName,
            ready: false,
            billingSource,
            models,
            statusSummary: `Command not found: ${config.command}`,
            unavailableReason: `Executable '${config.command}' was not found on PATH.`
          } satisfies SubagentHarnessAvailability
        }
        const activeCooldownUntil = getEffectiveCooldownUntilMs()
        if (activeCooldownUntil !== null) {
          return {
            harness: config.id,
            displayName: config.displayName,
            ready: false,
            billingSource,
            models,
            statusSummary: "Quota exhausted",
            quotaRemainingFraction: 0,
            quotaResetsAtMs: activeCooldownUntil,
            unavailableReason: `${config.displayName} quota exhausted until ${new Date(activeCooldownUntil).toISOString()}.`
          } satisfies SubagentHarnessAvailability
        }
        return {
          harness: config.id,
          displayName: config.displayName,
          ready: true,
          billingSource,
          models,
          statusSummary: `ACP ready (${config.command})`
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
        const activeCooldownUntil = getEffectiveCooldownUntilMs()
        if (activeCooldownUntil !== null) {
          return yield* Effect.fail(
            new SubagentHarnessError({
              harness: config.id,
              code: "quota_exhausted",
              message: `${config.displayName} usage quota exhausted.`,
              resetsAtMs: activeCooldownUntil
            })
          )
        }

        const extInput = input as AcpExtendedDispatchInput
        const resolvedModel =
          input.target.model?.trim() || config.defaultModel?.trim() || models[0]?.id || config.id
        const resolvedEffort: ReasoningEffortProfile = input.target.effort ?? "high"
        const readOnly =
          input.subagentType === "explore" ||
          input.subagentType === "plan" ||
          input.subagentType === "past_chat"

        let latestSessionId: string | undefined
        let handoffInfo: AcpHandoffFallbackInfo | undefined
        const launchEnv: Record<string, string | undefined> = {
          ...baseEnv,
          ...(config.env ?? {}),
          SSH_CONNECTION: "1",
          GIT_TERMINAL_PROMPT: "0"
        }
        const rememberedTurns = input.resumeExternalSessionId
          ? sessionTurnHistory.get(input.resumeExternalSessionId)
          : undefined

        const session = createAcpSubagentSession({
          pool,
          launchSpec: {
            command: config.command,
            args: config.args ?? [],
            cwd: input.worktreePath ?? input.cwd,
            env: launchEnv,
            ...(configuredSlots.length > 0 ? { accountSlots: configuredSlots } : {})
          },
          harnessId: config.id,
          model: resolvedModel,
          effort: resolvedEffort,
          cwd: input.cwd,
          homeDir: options.homeDir,
          worktreeRoot: input.worktreePath,
          permissionMode: input.permissionMode,
          readOnly,
          mcpServers: extInput.mcpServers,
          mcpManager: extInput.mcpManager,
          allowedMcpServerNames: extInput.allowedMcpServerNames,
          onAskUserQuestion: extInput.onAskUserQuestion,
          resumeSessionId: input.resumeExternalSessionId,
          fallbackHandoffContext: extInput.fallbackHandoffContext,
          priorTurns: extInput.priorTurns ?? rememberedTurns,
          parentForkSnapshot: input.parentForkSnapshot,
          forkTurns: input.forkTurns,
          evidenceBriefing: input.evidenceBriefing,
          modifiedFiles: extInput.modifiedFiles,
          maxHandoffChars: extInput.maxHandoffChars,
          nowMs,
          onSessionId: (sid) => {
            latestSessionId = sid
          },
          onQuotaError: (resetsAtMs) => {
            if (configuredSlots.length === 0) {
              quotaCooldownUntilMs = resetsAtMs ?? nowMs() + 15 * 60 * 1000
            }
          },
          onHandoffFallback: (info) => {
            handoffInfo = info
          },
          onTurnCompleted: (summary) => {
            rememberAcpSessionTurn(sessionTurnHistory, summary.sessionId, summary)
          }
        })

        const handle: SubagentHarnessSessionHandle & AcpExtendedSessionHandle = {
          session,
          resolvedHarness: config.id,
          resolvedModel,
          resolvedEffort,
          billingSource,
          getExternalSessionId: () => latestSessionId,
          getEstimatedUsd: () => 0,
          getResumedViaHandoffFallback: () => Boolean(handoffInfo?.resumedViaHandoffFallback),
          getHandoffFallbackWarning: () => handoffInfo?.warning,
          getLastHandoffInfo: () => handoffInfo
        }
        return handle
      })
  }
}

export function resolveMapleAgentBinaryPath(options: {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly homeDir?: string | undefined
} = {}): string | null {
  const env = options.env ?? process.env
  const home = path.resolve(options.homeDir ?? os.homedir())
  const explicit = env["MAPLE_AGENT_BIN"]?.trim() ?? ""
  const candidates: Array<string> = [
    ...(explicit ? [explicit] : []),
    ...((env["PATH"] ?? "")
      .split(path.delimiter)
      .filter((dir) => dir.length > 0)
      .map((dir) => path.join(dir, "maple-agent"))),
    path.join(home, ".local", "bin", "maple-agent"),
    "/opt/homebrew/bin/maple-agent",
    "/usr/local/bin/maple-agent",
    "/Applications/Maple Work.app/Contents/MacOS/maple-agent",
    path.join(home, "Applications", "Maple Work.app", "Contents", "MacOS", "maple-agent"),
    "/Applications/Maple Work Dev.app/Contents/MacOS/maple-agent",
    "/Applications/Maple Agent.app/Contents/MacOS/maple-agent",
    path.join(home, ".local", "maple-agent.app", "AppRun")
  ]
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      return candidate
    } catch {
      // try next candidate
    }
  }
  return null
}

export function createMapleAcpHarnessConfig(binaryPath = "maple-agent"): GenericAcpHarnessConfig {
  return {
    id: "maple-acp",
    displayName: "Maple",
    command: binaryPath,
    args: ["acp"],
    billingSource: "maple-subscription"
  }
}

export function loadConfiguredGenericAcpHarnesses(options: {
  readonly homeDir?: string | undefined
  readonly pool?: AcpWarmProcessPool | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly nowMs?: (() => number) | undefined
} = {}): ReadonlyArray<SubagentHarnessAdapter> {
  const filePath = resolveDelegationHarnessesFilePath(options.homeDir)
  try {
    if (!fs.existsSync(filePath)) return []
    const raw = fs.readFileSync(filePath, "utf8")
    const decoded = Schema.decodeOption(DelegationHarnessesFileJson)(raw)
    if (Option.isNone(decoded)) return []
    const pool = options.pool ?? new AcpWarmProcessPool({ nowMs: options.nowMs })
    return decoded.value.harnesses.map((cfg) =>
      createGenericAcpHarnessAdapter(cfg, {
        pool,
        env: options.env,
        homeDir: options.homeDir,
        nowMs: options.nowMs
      })
    )
  } catch {
    return []
  }
}
