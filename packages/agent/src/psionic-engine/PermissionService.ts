/**
 * Unified Effect v4 `PermissionService` for `PsionicEngine` (`#14899`).
 *
 * Enforces:
 * 1. Explicit `deny` rules ALWAYS win (even under `bypassPermissions`).
 * 2. Hard protected config/hook write-denies (`.git/hooks`, `.git/config`, `.agents/`,
 *    `.openagents/`, `.claude/`, `.cursor/`, `AGENTS.md`).
 * 3. Symlink-safe workspace + `additionalDirs` confinement (`confineWorkspace`).
 * 4. Permission modes (`auto`, `ask`/`manual`, `acceptEdits`, `dontAsk`, `bypassPermissions`)
 *    and child permission-floor inheritance (`enforcePermissionFloor`).
 * 5. Effect-native `authorizeToolCall` bridging `"ask"` verdicts to `Deferred`-backed
 *    single-winner `409` approval settlement.
 *
 * Pure local core — zero cloud imports, zero interior `Effect.runPromise`, zero `new Promise`.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { makeLocationNode } from "@openagentsinc/shared/effect"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Schema from "effect/Schema"
import {
  repinHostBinaryEffect,
  type BinaryPinDriftError,
  type HostBinaryPinRecord,
  type PinnedHostBinaryName
} from "../sandbox/binaryPins.ts"
import { PsionicToolPermissionError } from "./errors.ts"
import { SessionEventBus, SessionEventBusNode } from "./SessionEventBus.ts"

export const HostSandboxPolicy = Schema.Literals(["enforced", "audited_off"])
export type HostSandboxPolicy = typeof HostSandboxPolicy.Type

export const SandboxNetworkPolicy = Schema.Literals(["default", "isolated"])
export type SandboxNetworkPolicy = typeof SandboxNetworkPolicy.Type

export const HOST_SANDBOX_AUDITED_OFF_EVENT = "security.host_sandbox_audited_off" as const
export const HOST_BINARY_REPINNED_EVENT = "security.host_binary_repinned" as const

export const EngineSecurityAuditEventKind = Schema.Literals([
  HOST_SANDBOX_AUDITED_OFF_EVENT,
  HOST_BINARY_REPINNED_EVENT
])
export type EngineSecurityAuditEventKind = typeof EngineSecurityAuditEventKind.Type

export const EngineSecurityAuditActor = Schema.Literals(["owner", "cli", "policy"])
export type EngineSecurityAuditActor = typeof EngineSecurityAuditActor.Type

export interface EngineSecurityAuditEvent {
  readonly event: EngineSecurityAuditEventKind
  readonly recordedAt: string
  readonly sessionId: string
  readonly actor: EngineSecurityAuditActor
  readonly reason: string
  readonly hostSandboxPolicy?: HostSandboxPolicy | undefined
  readonly sandboxNetworkPolicy?: SandboxNetworkPolicy | undefined
  readonly binaryName?: PinnedHostBinaryName | undefined
  readonly binaryRealpath?: string | undefined
  readonly binarySha256?: string | undefined
  readonly prevDigest?: `urn:sha256:${string}` | undefined
  readonly digest: `urn:sha256:${string}`
}

export function computeSecurityAuditEventDigest(
  payload: Omit<EngineSecurityAuditEvent, "digest">
): `urn:sha256:${string}` {
  const canonical = JSON.stringify({
    actor: payload.actor,
    binaryName: payload.binaryName ?? null,
    binaryRealpath: payload.binaryRealpath ?? null,
    binarySha256: payload.binarySha256 ?? null,
    event: payload.event,
    hostSandboxPolicy: payload.hostSandboxPolicy ?? null,
    prevDigest: payload.prevDigest ?? null,
    reason: payload.reason,
    recordedAt: payload.recordedAt,
    sandboxNetworkPolicy: payload.sandboxNetworkPolicy ?? null,
    sessionId: payload.sessionId
  })
  return `urn:sha256:${crypto.createHash("sha256").update(canonical).digest("hex")}`
}

export const EnginePermissionMode = Schema.Literals([
  "auto",
  "ask",
  "manual",
  "acceptEdits",
  "dontAsk",
  "bypassPermissions"
])
export type EnginePermissionMode = typeof EnginePermissionMode.Type

export const EnginePermissionBehavior = Schema.Literals(["allow", "deny", "ask"])
export type EnginePermissionBehavior = typeof EnginePermissionBehavior.Type

export const EnginePermissionRuleSource = Schema.Literals([
  "policy",
  "cli",
  "localSettings",
  "projectSettings",
  "userSettings",
  "session"
])
export type EnginePermissionRuleSource = typeof EnginePermissionRuleSource.Type

export interface EnginePermissionRule {
  readonly toolName: string
  readonly behavior: EnginePermissionBehavior
  readonly source: EnginePermissionRuleSource
  readonly pattern?: string | undefined
}

export interface EnginePermissionVerdict {
  readonly behavior: EnginePermissionBehavior
  readonly reason: string
  readonly matchedRule?: EnginePermissionRule | undefined
}

export interface EngineApprovalRequest {
  readonly toolName: string
  readonly summary: string
  readonly rawArgs: string
  readonly reason?: string | undefined
  readonly kind?: "permission" | "question" | "plan" | undefined
}

export interface EngineApprovalDecision {
  readonly kind: "allow" | "allow-session" | "deny"
  readonly feedback?: string | undefined
  readonly updatedInput?: Readonly<Record<string, unknown>> | undefined
  readonly switchToMode?: EnginePermissionMode | undefined
}

export function parseEnginePermissionMode(raw: string): EnginePermissionMode | undefined {
  const lower = raw.trim().toLowerCase()
  switch (lower) {
    case "auto":
      return "auto"
    case "ask":
      return "ask"
    case "manual":
      return "manual"
    case "acceptedits":
    case "accept-edits":
    case "accept_edits":
      return "acceptEdits"
    case "dontask":
    case "dont-ask":
    case "dont_ask":
      return "dontAsk"
    case "bypasspermissions":
    case "bypass-permissions":
    case "bypass_permissions":
      return "bypassPermissions"
    default:
      return undefined
  }
}

export function enginePermissionModeRank(mode: EnginePermissionMode): number {
  return Match.value(mode).pipe(
    Match.when("bypassPermissions", () => -1),
    Match.when("auto", () => 0),
    Match.when("acceptEdits", () => 1),
    Match.when("ask", () => 2),
    Match.when("manual", () => 2),
    Match.when("dontAsk", () => 3),
    Match.exhaustive
  )
}

export function enforceEnginePermissionFloor(
  floor: EnginePermissionMode,
  requested?: EnginePermissionMode
): EnginePermissionMode {
  if (requested === undefined) return floor
  return enginePermissionModeRank(requested) >= enginePermissionModeRank(floor)
    ? requested
    : floor
}

const PROTECTED_SEGMENTS = [
  ".git/hooks",
  ".git/config",
  ".agents",
  ".openagents",
  ".claude",
  ".cursor"
] as const

export function isProtectedEngineWritePath(candidatePath: string, cwd?: string): boolean {
  const resolved = path.resolve(cwd ?? process.cwd(), candidatePath)
  const normalized = resolved.replaceAll("\\", "/")
  const base = path.basename(normalized).toLowerCase()
  if (base === "agents.md") return true
  for (const seg of PROTECTED_SEGMENTS) {
    if (normalized.endsWith(`/${seg}`) || normalized.includes(`/${seg}/`)) {
      return true
    }
  }
  return false
}

export function isEnginePathWithinRoots(
  candidatePath: string,
  cwd: string,
  additionalDirs?: ReadonlyArray<string>
): boolean {
  const roots = [cwd, ...(additionalDirs ?? [])].map((dir) => {
    try {
      return fs.realpathSync(path.resolve(dir))
    } catch {
      return path.resolve(dir)
    }
  })
  const absCandidate = path.resolve(cwd, candidatePath)
  let realCandidate = absCandidate
  try {
    realCandidate = fs.realpathSync(absCandidate)
  } catch {
    try {
      realCandidate = path.join(
        fs.realpathSync(path.dirname(absCandidate)),
        path.basename(absCandidate)
      )
    } catch {
      realCandidate = absCandidate
    }
  }
  return roots.some(
    (root) => realCandidate === root || realCandidate.startsWith(`${root}${path.sep}`)
  )
}

function globLikeMatch(pattern: string, text: string): boolean {
  const trimmed = pattern.trim()
  if (trimmed === "*" || trimmed.length === 0) return true
  const escaped = trimmed.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")
  return new RegExp(`^${escaped}$`, "i").test(text)
}

function extractPrimaryArg(rawArgs: string): string {
  try {
    const parsed: unknown = JSON.parse(rawArgs)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>
      for (const key of ["command", "filePath", "file_path", "path", "url", "pattern", "query"]) {
        const val = rec[key]
        if (typeof val === "string" && val.trim().length > 0) return val.trim()
      }
    }
  } catch {
    // Fall back to rawArgs
  }
  return rawArgs.trim()
}

function extractTargetFilePath(rawArgs: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(rawArgs)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>
      for (const key of ["filePath", "file_path", "path", "notebook_path", "notebookPath"]) {
        const val = rec[key]
        if (typeof val === "string" && val.trim().length > 0) return val.trim()
      }
    }
  } catch {
    // Ignore
  }
  return undefined
}

function extractBashDangerouslyDisableSandbox(rawArgs: string): boolean {
  try {
    const parsed: unknown = JSON.parse(rawArgs)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return (parsed as Record<string, unknown>)["dangerouslyDisableSandbox"] === true
    }
  } catch {
    // Ignore invalid JSON
  }
  return false
}

export interface SetHostSandboxPolicyOptions {
  readonly reason?: string | undefined
  readonly actor?: EngineSecurityAuditActor | undefined
}

export interface RepinHostBinaryInput {
  readonly binaryName: PinnedHostBinaryName
  readonly overridePath?: string | undefined
  readonly pinsFilePath?: string | undefined
  readonly homeDir?: string | undefined
  readonly pathEnv?: string | undefined
  readonly excludeDirs?: ReadonlyArray<string> | undefined
  readonly reason?: string | undefined
  readonly actor?: EngineSecurityAuditActor | undefined
  readonly requestApproval?:
    | ((req: EngineApprovalRequest) => Effect.Effect<EngineApprovalDecision>)
    | undefined
}

export interface EvaluateEngineToolInput {
  readonly toolName: string
  readonly isReadOnly: boolean
  readonly isFileEdit?: boolean | undefined
  readonly rawArgs: string
  readonly cwd: string
  readonly additionalDirs?: ReadonlyArray<string> | undefined
  readonly confineWorkspace?: boolean | undefined
}

export interface AuthorizeEngineToolInput extends EvaluateEngineToolInput {
  readonly summary: string
  readonly requestApproval?:
    | ((req: EngineApprovalRequest) => Effect.Effect<EngineApprovalDecision>)
    | undefined
}

export type AuthorizeEngineToolResult =
  | {
      readonly allowed: true
      readonly effectiveRawArgs: string
      readonly feedbackNote?: string | undefined
    }
  | {
      readonly allowed: false
      readonly reason: string
      readonly feedbackNote?: string | undefined
    }

export interface PermissionServiceShape {
  readonly getMode: () => EnginePermissionMode
  readonly setMode: (mode: EnginePermissionMode) => void
  readonly getHostSandboxPolicy: () => HostSandboxPolicy
  readonly setHostSandboxPolicy: (
    policy: HostSandboxPolicy,
    options?: SetHostSandboxPolicyOptions
  ) => EngineSecurityAuditEvent | undefined
  readonly setHostSandboxPolicyEffect: (
    policy: HostSandboxPolicy,
    options?: SetHostSandboxPolicyOptions
  ) => Effect.Effect<EngineSecurityAuditEvent | undefined>
  readonly getSandboxNetworkPolicy: () => SandboxNetworkPolicy
  readonly setSandboxNetworkPolicy: (policy: SandboxNetworkPolicy) => void
  readonly getSecurityAuditEvents: () => ReadonlyArray<EngineSecurityAuditEvent>
  readonly repinHostBinary: (
    input: RepinHostBinaryInput
  ) => Effect.Effect<HostBinaryPinRecord, BinaryPinDriftError | PsionicToolPermissionError>
  readonly getRules: () => ReadonlyArray<EnginePermissionRule>
  readonly addRule: (rule: EnginePermissionRule) => void
  readonly removeRule: (predicate: (rule: EnginePermissionRule) => boolean) => number
  readonly addSessionAllow: (toolName: string, pattern?: string) => void
  readonly evaluate: (input: EvaluateEngineToolInput) => EnginePermissionVerdict
  readonly authorizeToolCall: (
    input: AuthorizeEngineToolInput
  ) => Effect.Effect<AuthorizeEngineToolResult>
}

export class PermissionService extends Context.Service<
  PermissionService,
  PermissionServiceShape
>()("@openagentsinc/agent/psionic-engine/PermissionService") {}

export interface PermissionServiceOptions {
  readonly initialMode?: EnginePermissionMode | undefined
  readonly initialRules?: ReadonlyArray<EnginePermissionRule> | undefined
  readonly initialHostSandboxPolicy?: HostSandboxPolicy | undefined
  readonly initialHostSandboxOffReason?: string | undefined
  readonly initialSandboxNetworkPolicy?: SandboxNetworkPolicy | undefined
  readonly pinsFilePath?: string | undefined
  readonly homeDir?: string | undefined
}

export const makePermissionService = Effect.fn("PsionicEngine.PermissionService.make")(
  function* (options: PermissionServiceOptions = {}) {
    const bus = yield* SessionEventBus

    let currentMode: EnginePermissionMode = options.initialMode ?? "bypassPermissions"
    let currentHostSandboxPolicy: HostSandboxPolicy =
      options.initialHostSandboxPolicy ?? "enforced"
    let currentSandboxNetworkPolicy: SandboxNetworkPolicy =
      options.initialSandboxNetworkPolicy ?? "default"
    const rules: Array<EnginePermissionRule> = [...(options.initialRules ?? [])]
    const securityAuditEvents: Array<EngineSecurityAuditEvent> = []

    const buildAuditEvent = (
      params: Omit<EngineSecurityAuditEvent, "digest" | "prevDigest" | "sessionId">
    ): EngineSecurityAuditEvent => {
      const prevDigest =
        securityAuditEvents.length > 0
          ? securityAuditEvents[securityAuditEvents.length - 1]!.digest
          : undefined
      const base: Omit<EngineSecurityAuditEvent, "digest"> = {
        ...params,
        sessionId: bus.sessionId,
        ...(prevDigest !== undefined ? { prevDigest } : {})
      }
      const eventRecord: EngineSecurityAuditEvent = {
        ...base,
        digest: computeSecurityAuditEventDigest(base)
      }
      securityAuditEvents.push(eventRecord)
      return eventRecord
    }

    if (currentHostSandboxPolicy === "audited_off") {
      const initNowMs = yield* Clock.currentTimeMillis
      const initialEvent = buildAuditEvent({
        event: HOST_SANDBOX_AUDITED_OFF_EVENT,
        recordedAt: new Date(initNowMs).toISOString(),
        actor: "policy",
        reason:
          options.initialHostSandboxOffReason?.trim() ||
          "Host OS shell sandbox disabled via initial PermissionService policy (audited_off)",
        hostSandboxPolicy: "audited_off",
        sandboxNetworkPolicy: currentSandboxNetworkPolicy
      })
      yield* bus.publish({
        sessionId: bus.sessionId,
        kind: "state.updated",
        payload: initialEvent
      })
    }

    const setHostSandboxPolicy = (
      policy: HostSandboxPolicy,
      meta?: SetHostSandboxPolicyOptions
    ): EngineSecurityAuditEvent | undefined => {
      currentHostSandboxPolicy = policy
      if (policy !== "audited_off") {
        return undefined
      }
      const nowMs = Date.now()
      const auditEvent = buildAuditEvent({
        event: HOST_SANDBOX_AUDITED_OFF_EVENT,
        recordedAt: new Date(nowMs).toISOString(),
        actor: meta?.actor ?? "owner",
        reason:
          meta?.reason?.trim() ||
          "Host OS shell sandbox disabled via explicit PermissionService policy (audited_off)",
        hostSandboxPolicy: "audited_off",
        sandboxNetworkPolicy: currentSandboxNetworkPolicy
      })
      bus.publishSync(
        {
          sessionId: bus.sessionId,
          kind: "state.updated",
          payload: auditEvent
        },
        nowMs
      )
      return auditEvent
    }

    const setHostSandboxPolicyEffect = Effect.fn(
      "PsionicEngine.PermissionService.setHostSandboxPolicy"
    )(function* (policy: HostSandboxPolicy, meta?: SetHostSandboxPolicyOptions) {
      currentHostSandboxPolicy = policy
      if (policy !== "audited_off") {
        return undefined
      }
      const nowMs = yield* Clock.currentTimeMillis
      const auditEvent = buildAuditEvent({
        event: HOST_SANDBOX_AUDITED_OFF_EVENT,
        recordedAt: new Date(nowMs).toISOString(),
        actor: meta?.actor ?? "owner",
        reason:
          meta?.reason?.trim() ||
          "Host OS shell sandbox disabled via explicit PermissionService policy (audited_off)",
        hostSandboxPolicy: "audited_off",
        sandboxNetworkPolicy: currentSandboxNetworkPolicy
      })
      yield* bus.publish({
        sessionId: bus.sessionId,
        kind: "state.updated",
        payload: auditEvent
      })
      return auditEvent
    })

    const repinHostBinary = Effect.fn("PsionicEngine.PermissionService.repinHostBinary")(
      function* (input: RepinHostBinaryInput) {
        const summary = `Re-pin host binary '${input.binaryName}'${input.overridePath ? ` (${input.overridePath})` : ""}`
        if (input.requestApproval) {
          const decision = yield* input.requestApproval({
            toolName: "repin_host_binary",
            summary,
            rawArgs: JSON.stringify({
              binaryName: input.binaryName,
              ...(input.overridePath ? { overridePath: input.overridePath } : {}),
              ...(input.reason ? { reason: input.reason } : {})
            }),
            reason:
              input.reason ??
              `Host binary '${input.binaryName}' drifted from its TOFU SHA-256 pin and requires explicit owner re-trust`,
            kind: "permission"
          })
          if (decision.kind === "deny") {
            return yield* new PsionicToolPermissionError({
              toolName: "repin_host_binary",
              behavior: "deny",
              preview: summary,
              message:
                decision.feedback?.trim() ||
                `Owner denied re-pinning host binary '${input.binaryName}'`
            })
          }
        }

        const nowMs = yield* Clock.currentTimeMillis
        const nowIso = new Date(nowMs).toISOString()
        const record = yield* repinHostBinaryEffect(input.binaryName, {
          overridePath: input.overridePath,
          pinsFilePath: input.pinsFilePath ?? options.pinsFilePath,
          homeDir: input.homeDir ?? options.homeDir,
          pathEnv: input.pathEnv,
          excludeDirs: input.excludeDirs,
          nowIso
        })

        const auditEvent = buildAuditEvent({
          event: HOST_BINARY_REPINNED_EVENT,
          recordedAt: nowIso,
          actor: input.actor ?? "owner",
          reason:
            input.reason?.trim() ||
            `Owner re-pinned host binary '${input.binaryName}' (${record.realpath})`,
          hostSandboxPolicy: currentHostSandboxPolicy,
          sandboxNetworkPolicy: currentSandboxNetworkPolicy,
          binaryName: input.binaryName,
          binaryRealpath: record.realpath,
          binarySha256: record.sha256
        })
        yield* bus.publish({
          sessionId: bus.sessionId,
          kind: "state.updated",
          payload: auditEvent
        })
        return record
      }
    )

    const matchesRule = (
      rule: EnginePermissionRule,
      toolName: string,
      primaryArg: string,
      rawArgs: string
    ): boolean => {
      if (rule.toolName !== "*" && !globLikeMatch(rule.toolName, toolName)) {
        return false
      }
      if (!rule.pattern || rule.pattern.trim().length === 0) {
        return true
      }
      return globLikeMatch(rule.pattern, primaryArg) || globLikeMatch(rule.pattern, rawArgs)
    }

    const evaluate = (input: EvaluateEngineToolInput): EnginePermissionVerdict => {
      const primaryArg = extractPrimaryArg(input.rawArgs)
      const targetPath = extractTargetFilePath(input.rawArgs)
      const isEdit =
        input.isFileEdit ??
        (input.toolName === "write" ||
          input.toolName === "edit" ||
          input.toolName === "patch" ||
          input.toolName === "notebook_edit")

      // 1. Explicit deny rules ALWAYS win, even in bypassPermissions
      for (const rule of rules) {
        if (rule.behavior === "deny" && matchesRule(rule, input.toolName, primaryArg, input.rawArgs)) {
          return {
            behavior: "deny",
            reason: `Denied by ${rule.source} permission rule (${rule.toolName}${rule.pattern ? `:${rule.pattern}` : ""})`,
            matchedRule: rule
          }
        }
      }

      // 2. Workspace confinement check
      if (
        input.confineWorkspace &&
        targetPath &&
        !isEnginePathWithinRoots(targetPath, input.cwd, input.additionalDirs)
      ) {
        return {
          behavior: "deny",
          reason: `Path '${targetPath}' escapes confined workspace '${input.cwd}'`
        }
      }

      // 3. Protected config/hook write safety floor (requires explicit ask in interactive modes or deny in dontAsk)
      if (!input.isReadOnly && targetPath && isProtectedEngineWritePath(targetPath, input.cwd)) {
        if (currentMode === "dontAsk") {
          return {
            behavior: "deny",
            reason: `Protected path '${targetPath}' cannot be modified in dontAsk mode`
          }
        }
        return {
          behavior: "ask",
          reason: `Modifying protected configuration/hook path '${targetPath}' requires explicit approval`
        }
      }

      // 3b. Host OS shell sandbox bypass floor: `dangerouslyDisableSandbox: true` is never
      // silently permitted when `hostSandboxPolicy === "enforced"` (even in bypassPermissions).
      if (
        input.toolName === "bash" &&
        currentHostSandboxPolicy !== "audited_off" &&
        extractBashDangerouslyDisableSandbox(input.rawArgs)
      ) {
        if (currentMode === "dontAsk") {
          return {
            behavior: "deny",
            reason:
              "bash dangerouslyDisableSandbox=true is forbidden in dontAsk mode when hostSandboxPolicy is 'enforced'"
          }
        }
        return {
          behavior: "ask",
          reason:
            "Disabling host OS shell sandbox (dangerouslyDisableSandbox=true) requires explicit owner approval"
        }
      }

      // 4. Explicit ask rules
      for (const rule of rules) {
        if (rule.behavior === "ask" && matchesRule(rule, input.toolName, primaryArg, input.rawArgs)) {
          if (currentMode === "dontAsk") {
            return {
              behavior: "deny",
              reason: `Tool '${input.toolName}' requires approval and dontAsk mode is active`,
              matchedRule: rule
            }
          }
          return {
            behavior: "ask",
            reason: `Rule requires approval for '${input.toolName}'`,
            matchedRule: rule
          }
        }
      }

      // 5. Explicit allow rules (including session-approved rules)
      for (const rule of rules) {
        if (rule.behavior === "allow" && matchesRule(rule, input.toolName, primaryArg, input.rawArgs)) {
          return {
            behavior: "allow",
            reason: `Allowed by ${rule.source} rule`,
            matchedRule: rule
          }
        }
      }

      // 6. Mode defaults
      if (input.isReadOnly) {
        return { behavior: "allow", reason: "Read-only tool allowed" }
      }
      if (currentMode === "bypassPermissions" || currentMode === "auto") {
        return { behavior: "allow", reason: `Allowed by ${currentMode} permission mode` }
      }
      if (currentMode === "acceptEdits" && isEdit) {
        return { behavior: "allow", reason: "File edit allowed in acceptEdits mode" }
      }
      if (currentMode === "dontAsk") {
        return {
          behavior: "deny",
          reason: `Unapproved mutating tool '${input.toolName}' denied in dontAsk mode`
        }
      }
      return {
        behavior: "ask",
        reason: `Mutating tool '${input.toolName}' requires approval in ${currentMode} mode`
      }
    }

    const authorizeToolCall = Effect.fn("PsionicEngine.PermissionService.authorizeToolCall")(
      function* (input: AuthorizeEngineToolInput) {
        const verdict = evaluate(input)
        if (verdict.behavior === "allow") {
          return {
            allowed: true as const,
            effectiveRawArgs: input.rawArgs
          }
        }
        if (verdict.behavior === "deny") {
          return {
            allowed: false as const,
            reason: verdict.reason
          }
        }

        // verdict.behavior === "ask"
        if (!input.requestApproval) {
          return {
            allowed: false as const,
            reason: `${verdict.reason} (no interactive approval handler available)`
          }
        }

        const decision = yield* input.requestApproval({
          toolName: input.toolName,
          summary: input.summary,
          rawArgs: input.rawArgs,
          reason: verdict.reason,
          kind: "permission"
        })

        if (decision.switchToMode) {
          currentMode = decision.switchToMode
        }

        if (decision.kind === "deny") {
          const feedbackNote = decision.feedback?.trim()
            ? `User denied ${input.toolName} with feedback: ${decision.feedback.trim()}`
            : undefined
          return {
            allowed: false as const,
            reason: feedbackNote ?? `User denied permission for '${input.toolName}'`,
            ...(feedbackNote !== undefined ? { feedbackNote } : {})
          }
        }

        if (decision.kind === "allow-session") {
          rules.push({
            toolName: input.toolName,
            behavior: "allow",
            source: "session"
          })
        }

        const effectiveRawArgs =
          decision.updatedInput !== undefined
            ? JSON.stringify(decision.updatedInput)
            : input.rawArgs
        const feedbackNote = decision.feedback?.trim()
          ? `User approved ${input.toolName} with guidance: ${decision.feedback.trim()}`
          : undefined

        if (
          input.toolName === "bash" &&
          currentHostSandboxPolicy !== "audited_off" &&
          extractBashDangerouslyDisableSandbox(effectiveRawArgs)
        ) {
          const nowMs = yield* Clock.currentTimeMillis
          const auditEvent = buildAuditEvent({
            event: HOST_SANDBOX_AUDITED_OFF_EVENT,
            recordedAt: new Date(nowMs).toISOString(),
            actor: "owner",
            reason: `Owner approved one-shot bash dangerouslyDisableSandbox=true (${input.summary})`,
            hostSandboxPolicy: "audited_off",
            sandboxNetworkPolicy: currentSandboxNetworkPolicy
          })
          yield* bus.publish({
            sessionId: bus.sessionId,
            kind: "state.updated",
            payload: auditEvent
          })
        }

        return {
          allowed: true as const,
          effectiveRawArgs,
          ...(feedbackNote !== undefined ? { feedbackNote } : {})
        }
      }
    )

    return PermissionService.of({
      getMode: () => currentMode,
      setMode: (next) => {
        currentMode = next
      },
      getHostSandboxPolicy: () => currentHostSandboxPolicy,
      setHostSandboxPolicy,
      setHostSandboxPolicyEffect,
      getSandboxNetworkPolicy: () => currentSandboxNetworkPolicy,
      setSandboxNetworkPolicy: (next) => {
        currentSandboxNetworkPolicy = next
      },
      getSecurityAuditEvents: () => [...securityAuditEvents],
      repinHostBinary,
      getRules: () => [...rules],
      addRule: (rule) => {
        rules.push(rule)
      },
      removeRule: (predicate) => {
        let removed = 0
        for (let i = rules.length - 1; i >= 0; i -= 1) {
          if (predicate(rules[i]!)) {
            rules.splice(i, 1)
            removed += 1
          }
        }
        return removed
      },
      addSessionAllow: (toolName, pattern) => {
        rules.push({
          toolName,
          behavior: "allow",
          source: "session",
          ...(pattern !== undefined ? { pattern } : {})
        })
      },
      evaluate,
      authorizeToolCall
    })
  }
)

export const PermissionServiceDefaultLayer = Layer.effect(
  PermissionService,
  makePermissionService()
)

export const PermissionServiceNode = makeLocationNode({
  service: PermissionService,
  layer: PermissionServiceDefaultLayer,
  deps: [SessionEventBusNode]
})
