// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Agent Q Fast-Path extensible rule & lookup registry, #14448/#14450)
/**
 * Extensible `QFastPathRegistry` (`packages/agent/src/q/fastpath/registry.ts`,
 * `FAST_PATH_RESPONSE_SPEC.md` §5.2).
 *
 * Supports:
 * - Built-in starter catalog (`BUILTIN_FASTPATH_RULES`)
 * - Scoped plugin registrations (`registerRuleScoped` / `registerLookupScoped` via `Effect.acquireRelease`)
 * - Runtime programmatic registration / mode toggles / removal (optionally persisted to `~/.openagents/agent-q/fastpath.d/programmatic.json`)
 * - Hot-reloaded disk rulepacks (`~/.openagents/agent-q/fastpath.d/*.json`) with anti-hijack quarantine
 */
import { Effect, type Scope } from "effect"
import {
  decodeQFastPathRuleSync,
  type QFastPathRule,
  type QFastPathRuleMode
} from "@openagentsinc/shared/agent-q-fastpath.ts"
import { verifyFastPathRuleSet, type FastPathRuleVerificationResult } from "./antiHijackCorpus.ts"
import { BUILTIN_FASTPATH_RULES } from "./builtinRules.ts"
import {
  createBuiltinFastPathLookupProviders,
  type QFastPathLookupProvider
} from "./lookups.ts"
import {
  loadFastPathRulePacksFromDisk,
  persistProgrammaticRulePack,
  type QuarantinedRulePack
} from "./rulePackLoader.ts"

export interface QFastPathRegistryOptions {
  readonly includeBuiltins?: boolean | undefined
  readonly loadDiskPacks?: boolean | undefined
  readonly packsDir?: string | undefined
  readonly workspaceCwd?: string | undefined
  readonly persistProgrammaticRules?: boolean | undefined
}

export class QFastPathRegistry {
  private readonly rules = new Map<string, QFastPathRule>()
  private readonly lookups = new Map<string, QFastPathLookupProvider>()
  private readonly packsDir: string | undefined
  private readonly workspaceCwd: string | undefined
  private readonly persistProgrammatic: boolean
  private lastQuarantined: ReadonlyArray<QuarantinedRulePack> = []

  constructor(opts?: QFastPathRegistryOptions) {
    this.packsDir = opts?.packsDir
    this.workspaceCwd = opts?.workspaceCwd
    this.persistProgrammatic = opts?.persistProgrammaticRules ?? false

    for (const provider of createBuiltinFastPathLookupProviders()) {
      this.lookups.set(provider.id, provider)
    }

    if (opts?.includeBuiltins !== false) {
      for (const rule of BUILTIN_FASTPATH_RULES) {
        this.rules.set(rule.id, rule)
      }
    }

    if (opts?.loadDiskPacks === true) {
      this.reloadDiskPacks()
    }
  }

  listRules(): ReadonlyArray<QFastPathRule> {
    return [...this.rules.values()].sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority
      return a.id.localeCompare(b.id)
    })
  }

  getRule(id: string): QFastPathRule | undefined {
    return this.rules.get(id)
  }

  getLookupProvider(providerId: string): QFastPathLookupProvider | undefined {
    return this.lookups.get(providerId)
  }

  listLookupProviderIds(): ReadonlyArray<string> {
    return [...this.lookups.keys()].sort()
  }

  getQuarantinedPacks(): ReadonlyArray<QuarantinedRulePack> {
    return this.lastQuarantined
  }

  registerLookup(provider: QFastPathLookupProvider): void {
    if (
      provider.mutates !== false ||
      provider.executesArbitraryShell !== false ||
      provider.workspaceConfined !== true
    ) {
      throw new Error(
        `[QFastPathRegistry] Refused unsafe lookup provider "${provider.id}": must be read-only, zero-shell, and workspace-confined.`
      )
    }
    this.lookups.set(provider.id, provider)
  }

  unregisterLookup(providerId: string): boolean {
    return this.lookups.delete(providerId)
  }

  registerLookupScoped(
    provider: QFastPathLookupProvider
  ): Effect.Effect<void, never, Scope.Scope> {
    return Effect.acquireRelease(
      Effect.sync(() => {
        this.registerLookup(provider)
      }),
      () =>
        Effect.sync(() => {
          this.unregisterLookup(provider.id)
        })
    )
  }

  /**
   * Schema-validates and anti-hijack-verifies a rule before admitting it into the registry.
   */
  registerRule(
    rawRule: QFastPathRule | unknown,
    opts?: { readonly skipPersist?: boolean | undefined; readonly skipAntiHijack?: boolean | undefined }
  ): QFastPathRule {
    const rule = decodeQFastPathRuleSync(rawRule)
    if (
      rule.lookup.providerId !== "none" &&
      !this.lookups.has(rule.lookup.providerId)
    ) {
      throw new Error(
        `[QFastPathRegistry] Unknown lookup provider "${rule.lookup.providerId}" referenced by rule "${rule.id}".`
      )
    }
    if (!opts?.skipAntiHijack) {
      const check = verifyFastPathRuleSet([rule], { includeShadowAsActive: true })
      if (!check.ok) {
        throw new Error(
          `[QFastPathRegistry] Rule "${rule.id}" failed anti-hijack qualification: ${check.failures.slice(0, 3).join("; ")}`
        )
      }
    }
    this.rules.set(rule.id, rule)
    if (this.persistProgrammatic && !opts?.skipPersist && rule.source !== "builtin") {
      this.persistProgrammaticRulesToDisk()
    }
    return rule
  }

  registerRuleScoped(
    rawRule: QFastPathRule
  ): Effect.Effect<QFastPathRule, never, Scope.Scope> {
    return Effect.acquireRelease(
      Effect.sync(() => this.registerRule(rawRule, { skipPersist: true })),
      (registered) =>
        Effect.sync(() => {
          this.unregisterRule(registered.id, { skipPersist: true })
        })
    )
  }

  setRuleMode(id: string, mode: QFastPathRuleMode): QFastPathRule | null {
    const existing = this.rules.get(id)
    if (!existing) return null
    const updated: QFastPathRule = { ...existing, mode }
    this.rules.set(id, updated)
    if (this.persistProgrammatic && updated.source !== "builtin") {
      this.persistProgrammaticRulesToDisk()
    }
    return updated
  }

  setRulePriority(id: string, priority: number): QFastPathRule | null {
    const existing = this.rules.get(id)
    if (!existing) return null
    const clamped = Math.max(0, Math.min(1000, Math.floor(priority)))
    const updated: QFastPathRule = { ...existing, priority: clamped }
    this.rules.set(id, updated)
    if (this.persistProgrammatic && updated.source !== "builtin") {
      this.persistProgrammaticRulesToDisk()
    }
    return updated
  }

  unregisterRule(id: string, opts?: { readonly skipPersist?: boolean | undefined }): boolean {
    const existing = this.rules.get(id)
    if (!existing) return false
    if (existing.source === "builtin") {
      throw new Error(
        `[QFastPathRegistry] Built-in rule "${id}" cannot be deleted; disable it via setRuleMode("${id}", "disabled").`
      )
    }
    const deleted = this.rules.delete(id)
    if (deleted && this.persistProgrammatic && !opts?.skipPersist) {
      this.persistProgrammaticRulesToDisk()
    }
    return deleted
  }

  reloadDiskPacks(workspaceCwd?: string | undefined): {
    readonly loadedCount: number
    readonly quarantined: ReadonlyArray<QuarantinedRulePack>
  } {
    // Clear previously loaded disk-pack rules before reloading cleanly
    for (const [id, r] of this.rules.entries()) {
      if (r.source === "user_pack") {
        this.rules.delete(id)
      }
    }
    const loaded = loadFastPathRulePacksFromDisk({
      packsDir: this.packsDir,
      workspaceCwd: workspaceCwd ?? this.workspaceCwd
    })
    this.lastQuarantined = loaded.quarantined
    let loadedCount = 0
    for (const rule of loaded.rules) {
      if (rule.lookup.providerId !== "none" && !this.lookups.has(rule.lookup.providerId)) {
        this.lastQuarantined = [
          ...this.lastQuarantined,
          {
            filePath: rule.id,
            reason: `unknown_lookup_provider: ${rule.lookup.providerId}`
          }
        ]
        continue
      }
      this.rules.set(rule.id, rule)
      loadedCount += 1
    }
    return { loadedCount, quarantined: this.lastQuarantined }
  }

  verifyAll(opts?: { readonly includeShadowAsActive?: boolean | undefined }): FastPathRuleVerificationResult {
    return verifyFastPathRuleSet(this.listRules(), opts)
  }

  private persistProgrammaticRulesToDisk(): void {
    const programmatic = this.listRules().filter(
      (r) => r.source === "programmatic" || r.source === "mined"
    )
    try {
      persistProgrammaticRulePack(programmatic, { packsDir: this.packsDir })
    } catch {
      // Non-fatal persistence failure
    }
  }
}
