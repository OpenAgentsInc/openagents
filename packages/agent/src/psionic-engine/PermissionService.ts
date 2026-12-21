/**
 * Unified Effect v4 5-Tier `PermissionService` for `PsionicEngine` (`#14899`, `#14926`, `#14929`).
 *
 * Enforces:
 * 1. Strict 5-tier policy precedence (`Tier 5 Admin > Tier 4 User > Tier 3 Workspace > Tier 2 Plugin > Tier 1 Default`).
 * 2. Strict Tier-2 (`plugin`) policy clamp: plugin rules may ONLY emit `"ask"` or `"deny"`
 *    scoped to their own `<namespace>/*` tools — any `"allow"` or rule targeting `bash`,
 *    `write`, `edit`, `delegate`, or another namespace is rejected/clamped with an audit event.
 * 3. Subagent authority meet lattice (`Principal ⊓ Workspace ⊓ Session`) + `inheritMcpConfig`
 *    rejecting uninherited `mcpServers` or ungranted plugins.
 * 4. Hard mid-session protected config/hook write-denies (`hook_write_deny`) on `.psionic/`,
 *    `.openagents/`, `.claude/`, `.agents/`, `.cursor/`, `.git/hooks`, and `.git/config`.
 * 5. `shadow()` dry-run policy evaluation emitting `PolicyShadowDiff` + `EngineShadowPolicyEvent`.
 */
import { makeLocationNode } from "@openagentsinc/shared/effect"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import {
  repinHostBinaryEffect,
  type BinaryPinDriftError,
  type HostBinaryPinRecord,
  type PinnedHostBinaryName
} from "../sandbox/binaryPins.ts"
import { PsionicToolPermissionError } from "./errors.ts"
import {
  HOST_BINARY_REPINNED_EVENT,
  HOST_SANDBOX_AUDITED_OFF_EVENT,
  PLUGIN_POLICY_CLAMPED_EVENT,
  SUBAGENT_UNINHERITED_MCP_REJECTED_EVENT,
  clampTier2PluginRule,
  computeSecurityAuditEventDigest,
  computeSubagentMeetMode,
  evaluateFiveTierRulesAndDefaults,
  extractBashDangerouslyDisableSandbox,
  extractPrimaryArg,
  inheritMcpConfig,
  matchesPermissionRule,
  resolveRulePolicyTier,
  type EngineApprovalDecision,
  type EngineApprovalRequest,
  type EnginePermissionBehavior,
  type EnginePermissionMode,
  type EnginePermissionRule,
  type EnginePermissionVerdict,
  type EngineSecurityAuditActor,
  type EngineSecurityAuditEvent,
  type EvaluateEngineToolInput,
  type HostSandboxPolicy,
  type ParentMcpInheritanceSnapshot,
  type PinnedMcpServerGrant,
  type PluginPolicyClampResult,
  type PluginRuleClampOutcome,
  type PolicyTier,
  type RequestedSubagentSpawnConfig,
  type SandboxNetworkPolicy
} from "./permissionRuleEngine.ts"
import { SessionEventBus, SessionEventBusNode } from "./SessionEventBus.ts"
import { TelemetrySink, TelemetrySinkNode, type TelemetrySinkShape } from "./SessionRunner.ts"

export * from "./permissionRuleEngine.ts"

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

export interface AuthorizeSubagentSpawnInput {
  readonly principalMode?: EnginePermissionMode | undefined
  readonly workspaceMode?: EnginePermissionMode | undefined
  readonly parentSnapshot: ParentMcpInheritanceSnapshot
  readonly requested: RequestedSubagentSpawnConfig
}

export type AuthorizeSubagentSpawnResult =
  | {
      readonly allowed: true
      readonly effectiveMode: EnginePermissionMode
      readonly inheritedMcpServers: ReadonlyArray<PinnedMcpServerGrant>
      readonly inheritedPlugins: ReadonlyArray<string>
    }
  | {
      readonly allowed: false
      readonly code: string
      readonly reason: string
      readonly rejectedMcpServers: ReadonlyArray<string>
      readonly rejectedPlugins: ReadonlyArray<string>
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
  readonly addPluginRules: (
    pluginIdOrNamespace: string,
    candidateRules: ReadonlyArray<EnginePermissionRule>
  ) => PluginPolicyClampResult
  readonly removeRule: (predicate: (rule: EnginePermissionRule) => boolean) => number
  readonly addSessionAllow: (toolName: string, pattern?: string) => void
  readonly evaluate: (input: EvaluateEngineToolInput) => EnginePermissionVerdict
  readonly authorizeToolCall: (
    input: AuthorizeEngineToolInput
  ) => Effect.Effect<AuthorizeEngineToolResult>
  readonly authorizeSubagentSpawn: (
    input: AuthorizeSubagentSpawnInput
  ) => AuthorizeSubagentSpawnResult
  readonly shadow: (options: ShadowPermissionPolicyOptions) => PermissionServiceShape
}

export class PermissionService extends Context.Service<PermissionService, PermissionServiceShape>()(
  "@openagentsinc/agent/psionic-engine/PermissionService"
) {}

export interface PermissionServiceOptions {
  readonly initialMode?: EnginePermissionMode | undefined
  readonly initialRules?: ReadonlyArray<EnginePermissionRule> | undefined
  readonly initialHostSandboxPolicy?: HostSandboxPolicy | undefined
  readonly initialHostSandboxOffReason?: string | undefined
  readonly initialSandboxNetworkPolicy?: SandboxNetworkPolicy | undefined
  readonly allowHostProtectedMaintenance?: boolean | undefined
  readonly pinsFilePath?: string | undefined
  readonly homeDir?: string | undefined
}

export const makePermissionService = Effect.fn("PsionicEngine.PermissionService.make")(function* (
  options: PermissionServiceOptions = {}
) {
  const bus = yield* SessionEventBus

  let currentMode: EnginePermissionMode = options.initialMode ?? "bypassPermissions"
  let currentHostSandboxPolicy: HostSandboxPolicy = options.initialHostSandboxPolicy ?? "enforced"
  let currentSandboxNetworkPolicy: SandboxNetworkPolicy =
    options.initialSandboxNetworkPolicy ?? "default"
  const allowHostMaintenanceDefault = options.allowHostProtectedMaintenance === true
  const rules: Array<EnginePermissionRule> = []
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

  const emitSyncAuditEvent = (
    params: Omit<EngineSecurityAuditEvent, "digest" | "prevDigest" | "sessionId" | "recordedAt">
  ): EngineSecurityAuditEvent => {
    const nowMs = Date.now()
    const ev = buildAuditEvent({ ...params, recordedAt: new Date(nowMs).toISOString() })
    bus.publishSync({ sessionId: bus.sessionId, kind: "state.updated", payload: ev }, nowMs)
    return ev
  }

  const admitSingleRule = (
    candidate: EnginePermissionRule,
    pluginIdOrNamespace?: string | undefined
  ): PluginRuleClampOutcome => {
    const tier = resolveRulePolicyTier(candidate)
    if (tier === "plugin" || pluginIdOrNamespace !== undefined) {
      const clamped = clampTier2PluginRule(candidate, pluginIdOrNamespace)
      if (!clamped.ok) {
        emitSyncAuditEvent({
          event: PLUGIN_POLICY_CLAMPED_EVENT,
          actor: "plugin",
          reason: clamped.reason,
          hostSandboxPolicy: currentHostSandboxPolicy,
          sandboxNetworkPolicy: currentSandboxNetworkPolicy,
          ...(pluginIdOrNamespace !== undefined
            ? { pluginId: pluginIdOrNamespace }
            : candidate.pluginId !== undefined
              ? { pluginId: candidate.pluginId }
              : {}),
          rejectedToolName: candidate.toolName
        })
        return clamped
      }
      rules.push(clamped.rule)
      return clamped
    }
    rules.push(candidate)
    return { ok: true, rule: candidate }
  }

  for (const initRule of options.initialRules ?? []) admitSingleRule(initRule)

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
    yield* bus.publish({ sessionId: bus.sessionId, kind: "state.updated", payload: initialEvent })
  }

  const setHostSandboxPolicy = (
    policy: HostSandboxPolicy,
    meta?: SetHostSandboxPolicyOptions
  ): EngineSecurityAuditEvent | undefined => {
    currentHostSandboxPolicy = policy
    if (policy !== "audited_off") return undefined
    return emitSyncAuditEvent({
      event: HOST_SANDBOX_AUDITED_OFF_EVENT,
      actor: meta?.actor ?? "owner",
      reason:
        meta?.reason?.trim() ||
        "Host OS shell sandbox disabled via explicit PermissionService policy (audited_off)",
      hostSandboxPolicy: "audited_off",
      sandboxNetworkPolicy: currentSandboxNetworkPolicy
    })
  }

  const setHostSandboxPolicyEffect = Effect.fn(
    "PsionicEngine.PermissionService.setHostSandboxPolicy"
  )(function* (policy: HostSandboxPolicy, meta?: SetHostSandboxPolicyOptions) {
    currentHostSandboxPolicy = policy
    if (policy !== "audited_off") return undefined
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
    yield* bus.publish({ sessionId: bus.sessionId, kind: "state.updated", payload: auditEvent })
    return auditEvent
  })

  const repinHostBinary = Effect.fn("PsionicEngine.PermissionService.repinHostBinary")(function* (
    input: RepinHostBinaryInput
  ) {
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
            decision.feedback?.trim() || `Owner denied re-pinning host binary '${input.binaryName}'`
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
    yield* bus.publish({ sessionId: bus.sessionId, kind: "state.updated", payload: auditEvent })
    return record
  })

  const evaluate = (input: EvaluateEngineToolInput): EnginePermissionVerdict =>
    evaluateFiveTierRulesAndDefaults(
      rules,
      currentMode,
      currentHostSandboxPolicy,
      allowHostMaintenanceDefault,
      input
    )

  const authorizeToolCall = Effect.fn("PsionicEngine.PermissionService.authorizeToolCall")(
    function* (input: AuthorizeEngineToolInput) {
      const verdict = evaluate(input)
      if (verdict.behavior === "allow") {
        return { allowed: true as const, effectiveRawArgs: input.rawArgs }
      }
      if (verdict.behavior === "deny") {
        return { allowed: false as const, reason: verdict.reason }
      }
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

      if (decision.switchToMode) currentMode = decision.switchToMode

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
          source: "session",
          tier: "workspace"
        })
      }

      const effectiveRawArgs =
        decision.updatedInput !== undefined ? JSON.stringify(decision.updatedInput) : input.rawArgs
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

  const authorizeSubagentSpawn = (
    input: AuthorizeSubagentSpawnInput
  ): AuthorizeSubagentSpawnResult => {
    const effectiveMode = computeSubagentMeetMode({
      principalMode: input.principalMode ?? currentMode,
      workspaceMode: input.workspaceMode ?? currentMode,
      sessionMode: currentMode,
      requestedMode: input.requested.requestedMode
    })
    const mcpCheck = inheritMcpConfig(input.parentSnapshot, input.requested, {
      parentAllowsBypass: effectiveMode === "bypassPermissions"
    })
    if (!mcpCheck.allowed) {
      emitSyncAuditEvent({
        event: SUBAGENT_UNINHERITED_MCP_REJECTED_EVENT,
        actor: "plugin",
        reason: mcpCheck.reason,
        hostSandboxPolicy: currentHostSandboxPolicy,
        sandboxNetworkPolicy: currentSandboxNetworkPolicy,
        ...(input.requested.subagentId !== undefined
          ? { pluginId: input.requested.subagentId }
          : {}),
        rejectedToolName:
          mcpCheck.rejectedMcpServers[0] ?? mcpCheck.rejectedPlugins[0] ?? "subagent"
      })
      return {
        allowed: false,
        code: mcpCheck.code,
        reason: mcpCheck.reason,
        rejectedMcpServers: mcpCheck.rejectedMcpServers,
        rejectedPlugins: mcpCheck.rejectedPlugins
      }
    }
    return {
      allowed: true,
      effectiveMode,
      inheritedMcpServers: mcpCheck.inheritedMcpServers,
      inheritedPlugins: mcpCheck.inheritedPlugins
    }
  }

  const serviceShape: PermissionServiceShape = {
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
      admitSingleRule(rule)
    },
    addPluginRules: (pluginIdOrNamespace, candidateRules) => {
      const acceptedRules: Array<EnginePermissionRule> = []
      const rejectedRules: Array<{
        readonly rule: EnginePermissionRule
        readonly code: string
        readonly reason: string
      }> = []
      for (const cand of candidateRules) {
        const outcome = admitSingleRule(cand, pluginIdOrNamespace)
        if (outcome.ok) acceptedRules.push(outcome.rule)
        else rejectedRules.push({ rule: cand, code: outcome.code, reason: outcome.reason })
      }
      return { acceptedRules, rejectedRules }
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
        tier: "workspace",
        ...(pattern !== undefined ? { pattern } : {})
      })
    },
    evaluate,
    authorizeToolCall,
    authorizeSubagentSpawn,
    shadow: (shadowOptions) => wrapPermissionServiceWithShadowPolicy(serviceShape, shadowOptions)
  }
  shadowClampAuditSink.set(serviceShape, (rejectedRule, reason) => {
    emitSyncAuditEvent({
      event: PLUGIN_POLICY_CLAMPED_EVENT,
      actor: "plugin",
      reason,
      hostSandboxPolicy: currentHostSandboxPolicy,
      sandboxNetworkPolicy: currentSandboxNetworkPolicy,
      ...(rejectedRule.pluginId !== undefined
        ? { pluginId: rejectedRule.pluginId }
        : rejectedRule.pluginNamespace !== undefined
          ? { pluginId: rejectedRule.pluginNamespace }
          : {}),
      rejectedToolName: rejectedRule.toolName
    })
  })

  return PermissionService.of(serviceShape)
})

export const PermissionServiceDefaultLayer = Layer.effect(
  PermissionService,
  makePermissionService()
)

export const PermissionServiceNode = makeLocationNode({
  service: PermissionService,
  layer: PermissionServiceDefaultLayer,
  deps: [SessionEventBusNode]
})

// ---------------------------------------------------------------------------
// Shadow-Mode Permission Policy Wrapper (`#14926` `VAI-06` + `#14929` `PLG-02`)
// ---------------------------------------------------------------------------

export interface PolicyShadowDiff {
  readonly toolName: string
  readonly liveDecision: EnginePermissionBehavior
  readonly shadowDecision: EnginePermissionBehavior
  readonly matchedTier: PolicyTier
  readonly ruleId: string | null
  readonly wouldHaveBlocked: boolean
  readonly violationReason?: string | undefined
  readonly recordedAtMs: number
}

export interface EngineShadowPolicyEvent {
  readonly toolName: string
  readonly rawArgs: string
  readonly summary?: string | undefined
  readonly shadowVerdict: EnginePermissionVerdict
  readonly enforcedAllowed: boolean
  readonly wouldHaveBlocked: boolean
  readonly diff?: PolicyShadowDiff | undefined
  readonly recordedAtMs: number
}

export interface ShadowPermissionPolicyOptions {
  readonly shadowMode?: EnginePermissionMode | undefined
  readonly shadowRules?: ReadonlyArray<EnginePermissionRule> | undefined
  readonly shadowParentSnapshot?: ParentMcpInheritanceSnapshot | undefined
  readonly perToolBehavior?: Readonly<Record<string, EnginePermissionBehavior>> | undefined
  readonly enforce?: boolean | undefined
  readonly onDecision?: ((event: EngineShadowPolicyEvent) => Effect.Effect<void> | void) | undefined
  readonly onShadowDiff?: ((diff: PolicyShadowDiff) => Effect.Effect<void> | void) | undefined
}

function evaluateStaticShadowCandidate(
  input: EvaluateEngineToolInput,
  options: ShadowPermissionPolicyOptions,
  hostSandboxPolicy: HostSandboxPolicy
): EnginePermissionVerdict {
  if (
    options.perToolBehavior !== undefined &&
    Object.hasOwn(options.perToolBehavior, input.toolName)
  ) {
    const behavior = options.perToolBehavior[input.toolName]!
    return {
      behavior,
      matchedTier: "admin",
      reason: `Shadow perToolBehavior mapped '${input.toolName}' -> '${behavior}'`
    }
  }

  return evaluateFiveTierRulesAndDefaults(
    options.shadowRules ?? [],
    options.shadowMode ?? "dontAsk",
    hostSandboxPolicy,
    false,
    input
  )
}

function notifyShadowCallbackSafe<T>(
  cb: ((payload: T) => Effect.Effect<void> | void) | undefined,
  payload: T
): Effect.Effect<void> {
  if (cb === undefined) return Effect.void
  return Effect.suspend(() => {
    try {
      const maybeEff = cb(payload)
      return Effect.isEffect(maybeEff)
        ? Effect.ignore(Effect.catchDefect(maybeEff, () => Effect.void))
        : Effect.void
    } catch {
      return Effect.void
    }
  })
}

function notifyShadowCallbackSyncSafe<T>(
  cb: ((payload: T) => Effect.Effect<void> | void) | undefined,
  payload: T
): void {
  if (cb === undefined) return
  try {
    cb(payload)
  } catch {
    // Never break live execution from a shadow telemetry observer
  }
}

const shadowClampAuditSink = new WeakMap<
  PermissionServiceShape,
  (rejectedRule: EnginePermissionRule, reason: string) => void
>()

export function wrapPermissionServiceWithShadowPolicy(
  base: PermissionServiceShape,
  options: ShadowPermissionPolicyOptions,
  deps?: { readonly telemetry?: TelemetrySinkShape | undefined }
): PermissionServiceShape {
  const enforce = options.enforce === true
  const clampAuditFn = shadowClampAuditSink.get(base)
  const clampedShadowViolations: Array<{
    readonly rule: EnginePermissionRule
    readonly reason: string
  }> = []

  for (const cand of options.shadowRules ?? []) {
    if (resolveRulePolicyTier(cand) === "plugin") {
      const clamped = clampTier2PluginRule(cand, cand.pluginId ?? cand.pluginNamespace)
      if (!clamped.ok) {
        clampedShadowViolations.push({ rule: cand, reason: clamped.reason })
        clampAuditFn?.(cand, clamped.reason)
      }
    }
  }

  const findClampedShadowReasonForTool = (
    toolName: string,
    rawArgs: string
  ): string | undefined => {
    const primaryArg = extractPrimaryArg(rawArgs)
    for (const v of clampedShadowViolations) {
      if (matchesPermissionRule(v.rule, toolName, primaryArg, rawArgs)) {
        return v.reason
      }
    }
    return undefined
  }

  const wrapped: PermissionServiceShape = {
    ...base,
    evaluate: (input) => {
      const liveVerdict = base.evaluate(input)
      const shadowVerdict = evaluateStaticShadowCandidate(
        input,
        options,
        base.getHostSandboxPolicy()
      )
      const clampedReason = findClampedShadowReasonForTool(input.toolName, input.rawArgs)
      const violationReason =
        liveVerdict.behavior !== shadowVerdict.behavior
          ? (clampedReason ?? shadowVerdict.reason)
          : clampedReason
      const nowMs = Date.now()
      const wouldHaveBlocked =
        liveVerdict.behavior === "allow" &&
        (shadowVerdict.behavior === "deny" || shadowVerdict.behavior === "ask")
      notifyShadowCallbackSyncSafe(options.onShadowDiff, {
        toolName: input.toolName,
        liveDecision: liveVerdict.behavior,
        shadowDecision: shadowVerdict.behavior,
        matchedTier: clampedReason ? "plugin" : (shadowVerdict.matchedTier ?? "default"),
        ruleId: shadowVerdict.matchedRule?.ruleId ?? null,
        wouldHaveBlocked,
        ...(violationReason !== undefined ? { violationReason } : {}),
        recordedAtMs: nowMs
      })
      return enforce && shadowVerdict.behavior === "deny" ? shadowVerdict : liveVerdict
    },
    addPluginRules: (pluginIdOrNamespace, candidateRules) => {
      const nowMs = Date.now()
      for (const cand of candidateRules) {
        const clamped = clampTier2PluginRule(cand, pluginIdOrNamespace)
        if (!clamped.ok) {
          clampAuditFn?.(
            { ...cand, pluginId: cand.pluginId ?? pluginIdOrNamespace },
            clamped.reason
          )
          notifyShadowCallbackSyncSafe(options.onShadowDiff, {
            toolName: cand.toolName,
            liveDecision: "deny",
            shadowDecision: "deny",
            matchedTier: "plugin",
            ruleId: cand.ruleId ?? null,
            wouldHaveBlocked: true,
            violationReason: clamped.reason,
            recordedAtMs: nowMs
          })
        }
      }
      if (!enforce) {
        const acceptedRules: Array<EnginePermissionRule> = []
        const rejectedRules: Array<{
          readonly rule: EnginePermissionRule
          readonly code: string
          readonly reason: string
        }> = []
        for (const cand of candidateRules) {
          const clamped = clampTier2PluginRule(cand, pluginIdOrNamespace)
          if (clamped.ok) acceptedRules.push(clamped.rule)
          else rejectedRules.push({ rule: cand, code: clamped.code, reason: clamped.reason })
        }
        return { acceptedRules, rejectedRules }
      }
      return base.addPluginRules(pluginIdOrNamespace, candidateRules)
    },
    authorizeSubagentSpawn: (input) => {
      const candidateSnapshot = options.shadowParentSnapshot ?? input.parentSnapshot
      const shadowSessionMode = options.shadowMode ?? "dontAsk"
      const shadowEffectiveMode = computeSubagentMeetMode({
        principalMode: input.principalMode ?? shadowSessionMode,
        workspaceMode: input.workspaceMode ?? shadowSessionMode,
        sessionMode: shadowSessionMode,
        requestedMode: input.requested.requestedMode
      })
      const shadowCheck = inheritMcpConfig(candidateSnapshot, input.requested, {
        parentAllowsBypass: shadowEffectiveMode === "bypassPermissions"
      })
      if (!shadowCheck.allowed) {
        notifyShadowCallbackSyncSafe(options.onShadowDiff, {
          toolName: "subagent_spawn",
          liveDecision: enforce ? "deny" : "allow",
          shadowDecision: "deny",
          matchedTier: "plugin",
          ruleId: shadowCheck.code,
          wouldHaveBlocked: true,
          violationReason: shadowCheck.reason,
          recordedAtMs: Date.now()
        })
        if (enforce) {
          return base.authorizeSubagentSpawn({ ...input, parentSnapshot: candidateSnapshot })
        }
      }
      return base.authorizeSubagentSpawn(input)
    },
    authorizeToolCall: (input) =>
      Effect.gen(function* () {
        const liveEvalPreview = base.evaluate(input)
        const shadowVerdict = evaluateStaticShadowCandidate(
          input,
          options,
          base.getHostSandboxPolicy()
        )
        const clampedReason = findClampedShadowReasonForTool(input.toolName, input.rawArgs)
        const nowMs = yield* Clock.currentTimeMillis

        if (enforce && shadowVerdict.behavior === "deny") {
          const diff: PolicyShadowDiff = {
            toolName: input.toolName,
            liveDecision: "deny",
            shadowDecision: shadowVerdict.behavior,
            matchedTier: shadowVerdict.matchedTier ?? "default",
            ruleId: shadowVerdict.matchedRule?.ruleId ?? null,
            wouldHaveBlocked: true,
            violationReason: clampedReason ?? shadowVerdict.reason,
            recordedAtMs: nowMs
          }
          const event: EngineShadowPolicyEvent = {
            toolName: input.toolName,
            rawArgs: input.rawArgs,
            summary: input.summary,
            shadowVerdict,
            enforcedAllowed: false,
            wouldHaveBlocked: true,
            diff,
            recordedAtMs: nowMs
          }
          if (deps?.telemetry) {
            yield* Effect.ignore(
              deps.telemetry.recordMetric({
                name: "psionic.permission.shadow_enforced_block",
                value: 1,
                attributes: { tool: input.toolName, shadowBehavior: shadowVerdict.behavior }
              })
            )
          }
          yield* notifyShadowCallbackSafe(options.onShadowDiff, diff)
          yield* notifyShadowCallbackSafe(options.onDecision, event)
          return { allowed: false as const, reason: shadowVerdict.reason }
        }

        const liveResult = yield* base.authorizeToolCall(input)
        const liveDecision: EnginePermissionBehavior = liveResult.allowed ? "allow" : "deny"
        const wouldHaveBlocked =
          liveResult.allowed &&
          (shadowVerdict.behavior === "deny" || shadowVerdict.behavior === "ask")

        if (wouldHaveBlocked && deps?.telemetry) {
          yield* Effect.ignore(
            deps.telemetry.recordMetric({
              name: "psionic.permission.shadow_would_block",
              value: 1,
              attributes: { tool: input.toolName, shadowBehavior: shadowVerdict.behavior }
            })
          )
        }

        const violationReason =
          liveDecision !== shadowVerdict.behavior
            ? (clampedReason ?? shadowVerdict.reason)
            : clampedReason
        const diff: PolicyShadowDiff = {
          toolName: input.toolName,
          liveDecision,
          shadowDecision: shadowVerdict.behavior,
          matchedTier: clampedReason
            ? "plugin"
            : (shadowVerdict.matchedTier ?? liveEvalPreview.matchedTier ?? "default"),
          ruleId: shadowVerdict.matchedRule?.ruleId ?? null,
          wouldHaveBlocked,
          ...(violationReason !== undefined ? { violationReason } : {}),
          recordedAtMs: nowMs
        }
        const event: EngineShadowPolicyEvent = {
          toolName: input.toolName,
          rawArgs: input.rawArgs,
          summary: input.summary,
          shadowVerdict,
          enforcedAllowed: liveResult.allowed,
          wouldHaveBlocked,
          diff,
          recordedAtMs: nowMs
        }
        yield* notifyShadowCallbackSafe(options.onShadowDiff, diff)
        yield* notifyShadowCallbackSafe(options.onDecision, event)
        return liveResult
      }),
    shadow: (nestedOptions) => wrapPermissionServiceWithShadowPolicy(wrapped, nestedOptions, deps)
  }
  if (clampAuditFn) shadowClampAuditSink.set(wrapped, clampAuditFn)
  return wrapped
}

export function layerWithShadowPermissionPolicy(
  options: ShadowPermissionPolicyOptions
): Layer.Layer<PermissionService, never, PermissionService | TelemetrySink> {
  return Layer.effect(
    PermissionService,
    Effect.gen(function* () {
      const base = yield* PermissionService
      const telemetry = yield* TelemetrySink
      return PermissionService.of(
        wrapPermissionServiceWithShadowPolicy(base, options, { telemetry })
      )
    })
  )
}

export function makeShadowPermissionNode(options: {
  readonly baseOptions?: PermissionServiceOptions | undefined
  readonly shadow: ShadowPermissionPolicyOptions
}) {
  return makeLocationNode({
    service: PermissionService,
    layer: Layer.effect(
      PermissionService,
      Effect.gen(function* () {
        const base = yield* makePermissionService(options.baseOptions)
        const telemetry = yield* TelemetrySink
        return PermissionService.of(
          wrapPermissionServiceWithShadowPolicy(base, options.shadow, { telemetry })
        )
      })
    ),
    deps: [SessionEventBusNode, TelemetrySinkNode]
  })
}
