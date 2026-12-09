// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Agent Q Fast-Path turn router & background Snapshot A warmup coordinator, #14448-#14452)
/**
 * `QFastPathRouter` (`packages/agent/src/q/fastpath/router.ts`,
 * `FAST_PATH_RESPONSE_SPEC.md` §2–§9).
 *
 * Single unified fast-path execution engine shared across Desktop UI, Web, Mobile,
 * CLI, SDK, Loopback REST, OpenAI `/v1/chat/completions`, and MCP.
 */
import {
  Q_FASTPATH_R2_MIN_CONFIDENCE_BPS,
  type QFastPathMineCandidate,
  type QFastPathReceipt,
  type QFastPathRule,
  type QFastPathTelemetrySnapshot,
  type QFastPathTestResult,
  type QFastPathVerdict
} from "@openagentsinc/shared/agent-q-fastpath.ts"
import { admitFastPath, QFP_CONFIDENCE_MAX_BPS } from "./authorityGate.ts"
import {
  executeLookupWithTimeout,
  type FastPathRuntimeLookupContext
} from "./lookups.ts"
import { evaluateFastPathMatcher, renderFastPathTemplate } from "./matcher.ts"
import {
  mineFastPathCandidates,
  type FastPathMinableTurn,
  type MineFastPathOptions
} from "./miner.ts"
import { hasUnwhitelistedActionVerb, normalizeFastPathPrompt } from "./normalizer.ts"
import type { QFastPathR2Classifier } from "./r2Classifier.ts"
import { QFastPathRegistry, type QFastPathRegistryOptions } from "./registry.ts"
import { QFastPathTelemetryStore } from "./telemetryStore.ts"

export interface FastPathTurnRequest {
  readonly prompt: string
  readonly conversationId?: string | undefined
  readonly turnIndex?: number | undefined
  readonly hasAttachments?: boolean | undefined
  readonly hasActiveSubgoals?: boolean | undefined
  readonly hasPendingQuestionOrApproval?: boolean | undefined
  readonly sessionTainted?: boolean | undefined
  readonly evalOrTbenchProfile?: boolean | undefined
  readonly userBypassRequested?: boolean | undefined
  readonly lookupContext: FastPathRuntimeLookupContext
  readonly dryRun?: boolean | undefined
}

export interface FastPathTurnOutcome {
  readonly intercepted: boolean
  readonly verdict: QFastPathVerdict
  readonly replyText?: string | undefined
  readonly receipt?: QFastPathReceipt | undefined
  readonly shadowMatchRuleId?: string | undefined
  readonly shadowPredictedReply?: string | undefined
  readonly vetoReasons: ReadonlyArray<string>
  readonly normalizedPrompt: string
  readonly normalizedTokens: ReadonlyArray<string>
  readonly elapsedMs: number
  readonly shouldPrewarmSnapshotA: boolean
  /** Stripped prompt when user explicitly invoked `/full <prompt>`. */
  readonly effectivePromptForLlm: string
}

export interface QFastPathRouterOptions {
  readonly registry?: QFastPathRegistry | undefined
  readonly registryOptions?: QFastPathRegistryOptions | undefined
  readonly telemetry?: QFastPathTelemetryStore | undefined
  readonly telemetryFilePath?: string | null | undefined
  readonly enabled?: boolean | undefined
  readonly backgroundPrewarmEnabled?: boolean | undefined
  readonly r2Classifier?: QFastPathR2Classifier | null | undefined
}

const FULL_BYPASS_PREFIX_RE = /^\s*\/full(?:\s+([\s\S]+))?$/i

export const parseFastPathBypassPrefix = (
  prompt: string
): { readonly bypass: boolean; readonly strippedPrompt: string } => {
  const m = FULL_BYPASS_PREFIX_RE.exec(prompt)
  if (!m) return { bypass: false, strippedPrompt: prompt }
  return { bypass: true, strippedPrompt: (m[1] ?? "").trim() }
}

export class QFastPathRouter {
  readonly registry: QFastPathRegistry
  readonly telemetry: QFastPathTelemetryStore
  private enabled: boolean
  private backgroundPrewarmEnabled: boolean
  private r2Classifier: QFastPathR2Classifier | null
  private readonly invocationCountByRule = new Map<string, number>()

  constructor(opts?: QFastPathRouterOptions) {
    this.registry = opts?.registry ?? new QFastPathRegistry(opts?.registryOptions)
    this.telemetry =
      opts?.telemetry ?? new QFastPathTelemetryStore({ filePath: opts?.telemetryFilePath })
    this.enabled = opts?.enabled ?? true
    this.backgroundPrewarmEnabled = opts?.backgroundPrewarmEnabled ?? true
    this.r2Classifier = opts?.r2Classifier ?? null
  }

  isEnabled(): boolean {
    return this.enabled
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
  }

  isBackgroundPrewarmEnabled(): boolean {
    return this.backgroundPrewarmEnabled
  }

  setBackgroundPrewarmEnabled(enabled: boolean): void {
    this.backgroundPrewarmEnabled = enabled
  }

  setR2Classifier(classifier: QFastPathR2Classifier | null): void {
    this.r2Classifier = classifier
  }

  /**
   * Records a 1-click `[Run full model]` escalation and runs the `#authority`
   * auto-demotion circuit breaker (`> 5%` overrides over `>= 10` hits -> `shadow`).
   */
  recordExplicitEscalation(ruleId: string): { readonly demoted: boolean } {
    const rule = this.registry.getRule(ruleId)
    const demoted = this.telemetry.recordExplicitEscalation({
      ruleId,
      isPinned: Boolean(rule?.pinned)
    })
    if (demoted && rule && rule.mode === "active") {
      this.registry.setRuleMode(ruleId, "shadow")
    }
    return { demoted }
  }

  getTelemetry(): QFastPathTelemetrySnapshot {
    return this.telemetry.snapshot()
  }

  mineCandidates(
    turns: ReadonlyArray<FastPathMinableTurn>,
    opts?: Omit<MineFastPathOptions, "existingRules">
  ): ReadonlyArray<QFastPathMineCandidate> {
    return mineFastPathCandidates(turns, {
      ...opts,
      existingRules: this.registry.listRules()
    })
  }

  async testPrompt(
    prompt: string,
    lookupContext: FastPathRuntimeLookupContext,
    opts?: {
      readonly hasActiveSubgoals?: boolean | undefined
      readonly evalOrTbenchProfile?: boolean | undefined
      readonly hasAttachments?: boolean | undefined
      readonly sessionTainted?: boolean | undefined
      readonly turnIndex?: number | undefined
    }
  ): Promise<QFastPathTestResult> {
    const outcome = await this.evaluate({
      prompt,
      lookupContext,
      dryRun: true,
      hasActiveSubgoals: opts?.hasActiveSubgoals,
      evalOrTbenchProfile: opts?.evalOrTbenchProfile,
      hasAttachments: opts?.hasAttachments,
      sessionTainted: opts?.sessionTainted,
      turnIndex: opts?.turnIndex
    })
    return {
      matched: outcome.intercepted || outcome.shadowMatchRuleId !== undefined,
      verdict: outcome.verdict,
      ...(outcome.receipt ? { tier: outcome.receipt.tier, ruleId: outcome.receipt.ruleId } : {}),
      ...(!outcome.receipt && outcome.shadowMatchRuleId
        ? { ruleId: outcome.shadowMatchRuleId }
        : {}),
      ...(outcome.receipt?.lookupProvider ? { lookupProvider: outcome.receipt.lookupProvider } : {}),
      ...(outcome.replyText !== undefined
        ? { predictedReply: outcome.replyText }
        : outcome.shadowPredictedReply !== undefined
          ? { predictedReply: outcome.shadowPredictedReply }
          : {}),
      normalizedPrompt: outcome.normalizedPrompt,
      normalizedTokens: [...outcome.normalizedTokens],
      vetoReasons: [...outcome.vetoReasons],
      elapsedMs: Number(outcome.elapsedMs.toFixed(2)),
      wouldPrewarmSnapshotA: outcome.shouldPrewarmSnapshotA
    }
  }

  async evaluate(req: FastPathTurnRequest): Promise<FastPathTurnOutcome> {
    const t0 = performance.now()
    const parsedBypass = parseFastPathBypassPrefix(req.prompt)
    const effectivePrompt = parsedBypass.bypass ? parsedBypass.strippedPrompt : req.prompt
    const userBypass = Boolean(req.userBypassRequested) || parsedBypass.bypass

    // Check implicit user correction on the previous fast-path reply in this conversation
    if (!req.dryRun && req.conversationId) {
      const correction = this.telemetry.checkImplicitCorrection({
        conversationId: req.conversationId,
        prompt: effectivePrompt
      })
      if (correction?.demoted) {
        this.registry.setRuleMode(correction.ruleId, "shadow")
      }
    }

    const normalized = normalizeFastPathPrompt(effectivePrompt)
    const vetoReasons: Array<string> = []

    if (!this.enabled) {
      vetoReasons.push("fastpath_disabled")
    }
    if (req.evalOrTbenchProfile) {
      vetoReasons.push("eval_or_tbench_profile")
    }
    if (userBypass) {
      vetoReasons.push("user_bypass_requested")
    }
    if (req.hasAttachments) {
      vetoReasons.push("has_attachments")
    }
    if (normalized.hasCodeOrPathSignal) {
      vetoReasons.push("has_code_or_path_signal")
    }
    if (req.hasPendingQuestionOrApproval) {
      vetoReasons.push("pending_question_or_approval")
    }

    const fallthrough = (extraReasons?: ReadonlyArray<string>): FastPathTurnOutcome => ({
      intercepted: false,
      verdict: "fallthrough",
      vetoReasons: extraReasons ? [...vetoReasons, ...extraReasons] : vetoReasons,
      normalizedPrompt: normalized.normalizedText,
      normalizedTokens: normalized.canonicalTokens,
      elapsedMs: Math.max(0.05, performance.now() - t0),
      shouldPrewarmSnapshotA: false,
      effectivePromptForLlm: effectivePrompt
    })

    if (
      !this.enabled ||
      req.evalOrTbenchProfile ||
      userBypass ||
      req.hasAttachments ||
      normalized.hasCodeOrPathSignal ||
      req.hasPendingQuestionOrApproval ||
      normalized.canonicalTokens.length === 0
    ) {
      return fallthrough()
    }

    const rules = this.registry.listRules()
    const turnIndex = req.turnIndex ?? 0
    const activeSubgoals = Boolean(req.hasActiveSubgoals)
    let shadowCandidate: { readonly rule: QFastPathRule; readonly reply: string } | null = null

    // Pass 1: Deterministic R0 / R1 rules ordered by priority
    for (const rule of rules) {
      if (rule.mode === "disabled") continue
      if (rule.tier === "micro_classified") continue
      if (normalized.wordCount > rule.preconditions.maxWords) continue
      if (rule.preconditions.turnScope === "first_turn_only" && turnIndex > 0) continue

      const matches = evaluateFastPathMatcher(rule.matcher, normalized)
      if (!matches) continue

      const outcome = await this.admitAndExecuteRule(rule, req, normalized, QFP_CONFIDENCE_MAX_BPS, t0, activeSubgoals)
      if (outcome === null) continue
      if (outcome.intercepted) {
        return outcome
      }
      if (outcome.verdict === "shadow_log" && !shadowCandidate && outcome.shadowPredictedReply) {
        shadowCandidate = { rule, reply: outcome.shadowPredictedReply }
      }
    }

    // Pass 2: Opt-In R2 Judgment micro-classifier (only if configured and deterministic pass missed)
    if (this.r2Classifier !== null && normalized.rawCharCount <= 120 && normalized.wordCount <= 14) {
      const r2Candidates = rules.filter(
        (r) =>
          r.mode !== "disabled" &&
          (r.tier === "micro_classified" || r.tier === "reflex_canned" || r.tier === "lookup_template") &&
          !(r.preconditions.turnScope === "first_turn_only" && turnIndex > 0)
      )
      const pred = await this.r2Classifier.classify(effectivePrompt, r2Candidates, 350)
      if (pred) {
        const matchedRule = r2Candidates.find((r) => r.id === pred.ruleId)
        if (matchedRule) {
          const perRuleMinBps = this.r2Classifier.resolveRuleMinConfidenceBps?.(matchedRule.id)
          const r2Rule: QFastPathRule = {
            ...matchedRule,
            tier: "micro_classified",
            preconditions: {
              ...matchedRule.preconditions,
              ...(perRuleMinBps !== undefined
                ? {
                    minConfidenceBps: Math.max(
                      matchedRule.preconditions.minConfidenceBps ?? Q_FASTPATH_R2_MIN_CONFIDENCE_BPS,
                      perRuleMinBps
                    )
                  }
                : {})
            }
          }
          const outcome = await this.admitAndExecuteRule(
            r2Rule,
            req,
            normalized,
            pred.confidenceBps,
            t0,
            activeSubgoals
          )
          if (outcome?.intercepted) {
            return outcome
          }
          if (outcome?.verdict === "shadow_log" && !shadowCandidate && outcome.shadowPredictedReply) {
            shadowCandidate = { rule: r2Rule, reply: outcome.shadowPredictedReply }
          }
        }
      }
    }

    if (shadowCandidate) {
      return {
        intercepted: false,
        verdict: "shadow_log",
        shadowMatchRuleId: shadowCandidate.rule.id,
        shadowPredictedReply: shadowCandidate.reply,
        vetoReasons: [...vetoReasons, "shadow_mode_only"],
        normalizedPrompt: normalized.normalizedText,
        normalizedTokens: normalized.canonicalTokens,
        elapsedMs: Math.max(0.05, performance.now() - t0),
        shouldPrewarmSnapshotA: false,
        effectivePromptForLlm: effectivePrompt
      }
    }

    return fallthrough(["no_rule_matched"])
  }

  private async admitAndExecuteRule(
    rule: QFastPathRule,
    req: FastPathTurnRequest,
    normalized: ReturnType<typeof normalizeFastPathPrompt>,
    confidenceBps: number,
    t0: number,
    activeSubgoals: boolean
  ): Promise<FastPathTurnOutcome | null> {
    const provider =
      rule.lookup.providerId === "none"
        ? null
        : this.registry.getLookupProvider(rule.lookup.providerId) ?? null

    if (rule.lookup.providerId !== "none" && !provider) {
      return null
    }

    const hasSubgoalRisk = activeSubgoals && !rule.preconditions.allowWhenActiveSubgoals
    const hasActionVeto = hasUnwhitelistedActionVerb(
      normalized,
      rule.preconditions.whitelistedActionVerbs
    )

    const verdict = admitFastPath({
      tier: rule.tier,
      ruleMode: rule.mode,
      lookupMutates: provider ? provider.mutates !== false : false,
      executesArbitraryShell: provider ? provider.executesArbitraryShell !== false : false,
      lookupOutsideWorkspace: provider ? provider.workspaceConfined !== true : false,
      evalOrTbenchProfile: Boolean(req.evalOrTbenchProfile),
      userBypassRequested: Boolean(req.userBypassRequested),
      hasAttachments: Boolean(req.hasAttachments),
      hasCodeOrPathSignal: normalized.hasCodeOrPathSignal,
      hasActionVerbVeto: hasActionVeto,
      hasActiveSubgoalContinuationRisk: hasSubgoalRisk,
      promptChars: normalized.rawCharCount,
      ruleMaxChars: rule.preconditions.maxChars,
      confidenceBps,
      ruleMinConfidenceBps:
        rule.preconditions.minConfidenceBps ??
        (rule.tier === "micro_classified" ? Q_FASTPATH_R2_MIN_CONFIDENCE_BPS : QFP_CONFIDENCE_MAX_BPS),
      sessionTainted: Boolean(req.sessionTainted),
      ruleAllowsTainted: rule.preconditions.allowWhenTainted
    })

    if (verdict === "fallthrough" || verdict === "deny_unsafe") {
      return null
    }

    let variables: Readonly<Record<string, string>> = {}
    if (provider) {
      const lookupRes = await executeLookupWithTimeout(
        provider,
        req.lookupContext,
        rule.lookup.timeoutMs
      )
      if (!lookupRes.ok) {
        if (rule.lookup.fallbackBehavior === "fallthrough_llm") {
          return null
        }
      } else {
        variables = lookupRes.variables
      }
    }

    const prevCount = this.invocationCountByRule.get(rule.id) ?? 0
    const seed = req.dryRun ? 0 : prevCount
    if (!req.dryRun && verdict === "intercept") {
      this.invocationCountByRule.set(rule.id, prevCount + 1)
    }
    const rendered = renderFastPathTemplate(rule.render, variables, seed)
    if (!rendered.text) {
      return null
    }
    if (
      rendered.missingVariables.length > 0 &&
      rule.lookup.fallbackBehavior === "fallthrough_llm"
    ) {
      return null
    }

    const elapsedMs = Math.max(0.05, performance.now() - t0)
    const shouldPrewarm =
      this.backgroundPrewarmEnabled && rule.postReplyHint === "prewarm_snapshot_a"

    if (verdict === "shadow_log") {
      if (!req.dryRun) {
        this.telemetry.recordShadowHit({
          ruleId: rule.id,
          elapsedMs
        })
      }
      return {
        intercepted: false,
        verdict: "shadow_log",
        shadowMatchRuleId: rule.id,
        shadowPredictedReply: rendered.text,
        vetoReasons: ["shadow_mode_only"],
        normalizedPrompt: normalized.normalizedText,
        normalizedTokens: normalized.canonicalTokens,
        elapsedMs,
        shouldPrewarmSnapshotA: false,
        effectivePromptForLlm: req.prompt
      }
    }

    if (!req.dryRun) {
      this.telemetry.recordHit({
        ruleId: rule.id,
        isPinned: Boolean(rule.pinned),
        conversationId: req.conversationId,
        elapsedMs
      })
    }

    const receipt: QFastPathReceipt = {
      ruleId: rule.id,
      tier: rule.tier,
      ...(provider ? { lookupProvider: provider.id } : {}),
      elapsedMs: Number(elapsedMs.toFixed(2)),
      prewarmTriggered: shouldPrewarm,
      ...(rule.tier === "micro_classified" ? { confidenceBps } : {}),
      elideFromEpochZero: rule.tier === "reflex_canned"
    }

    return {
      intercepted: true,
      verdict: "intercept",
      replyText: rendered.text,
      receipt,
      vetoReasons: [],
      normalizedPrompt: normalized.normalizedText,
      normalizedTokens: normalized.canonicalTokens,
      elapsedMs,
      shouldPrewarmSnapshotA: shouldPrewarm,
      effectivePromptForLlm: req.prompt
    }
  }
}
