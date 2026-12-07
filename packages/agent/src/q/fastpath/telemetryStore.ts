// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Agent Q Fast-Path persistent telemetry & auto-demotion circuit breaker, #14451 Wave F4)
/**
 * Fast-Path Telemetry Store & Self-Healing Auto-Demotion Circuit Breaker
 * (`packages/agent/src/q/fastpath/telemetryStore.ts`, `FAST_PATH_RESPONSE_SPEC.md` §6.2).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type {
  QFastPathRuleTelemetry,
  QFastPathTelemetrySnapshot
} from "@openagentsinc/shared/agent-q-fastpath.ts"
import { shouldAutoDemoteRule } from "./authorityGate.ts"

const DEFAULT_COLD_TTFT_BASELINE_MS = 12_000
const IMPLICIT_CORRECTION_WINDOW_MS = 30_000

const IMPLICIT_CORRECTION_RE =
  /^\s*(?:no[,.]?\s+i\s+meant|actually[,.]?\s+|not\s+that|that'?s\s+not\s+what\s+i\s+meant|i\s+meant\s+)/i

export interface RecentFastPathHit {
  readonly ruleId: string
  readonly isPinned: boolean
  readonly atMs: number
}

export class QFastPathTelemetryStore {
  private readonly filePath: string | null
  private totalHits = 0
  private totalShadowHits = 0
  private totalEstimatedSavedMs = 0
  private totalExplicitEscalations = 0
  private totalImplicitCorrections = 0
  private readonly byRule = new Map<string, QFastPathRuleTelemetry>()
  private readonly lastHitByConv = new Map<string, RecentFastPathHit>()
  private updatedAtMs = Date.now()

  constructor(opts?: { readonly filePath?: string | null | undefined }) {
    this.filePath =
      opts?.filePath === undefined
        ? path.join(os.homedir(), ".openagents", "agent-q", "fastpath-telemetry.json")
        : opts.filePath
    this.loadFromDisk()
  }

  private getOrCreate(ruleId: string): {
    ruleId: string
    hits: number
    shadowHits: number
    estimatedSavedMs: number
    explicitEscalations: number
    implicitCorrections: number
    autoDemotedAtMs?: number | undefined
    lastHitAtMs?: number | undefined
  } {
    const existing = this.byRule.get(ruleId)
    if (existing) {
      return { ...existing }
    }
    return {
      ruleId,
      hits: 0,
      shadowHits: 0,
      estimatedSavedMs: 0,
      explicitEscalations: 0,
      implicitCorrections: 0
    }
  }

  recordHit(input: {
    readonly ruleId: string
    readonly isPinned: boolean
    readonly conversationId?: string | undefined
    readonly elapsedMs: number
    readonly baselineTtftMs?: number | undefined
    readonly nowMs?: number | undefined
  }): void {
    const nowMs = input.nowMs ?? Date.now()
    const saved = Math.max(0, (input.baselineTtftMs ?? DEFAULT_COLD_TTFT_BASELINE_MS) - input.elapsedMs)
    const entry = this.getOrCreate(input.ruleId)
    entry.hits += 1
    entry.estimatedSavedMs += Math.round(saved)
    entry.lastHitAtMs = nowMs
    this.byRule.set(input.ruleId, entry)
    this.totalHits += 1
    this.totalEstimatedSavedMs += Math.round(saved)
    this.updatedAtMs = nowMs
    if (input.conversationId) {
      this.lastHitByConv.set(input.conversationId, {
        ruleId: input.ruleId,
        isPinned: input.isPinned,
        atMs: nowMs
      })
    }
    this.persist()
  }

  recordShadowHit(input: {
    readonly ruleId: string
    readonly elapsedMs: number
    readonly baselineTtftMs?: number | undefined
    readonly nowMs?: number | undefined
  }): void {
    const nowMs = input.nowMs ?? Date.now()
    const entry = this.getOrCreate(input.ruleId)
    entry.shadowHits += 1
    entry.lastHitAtMs = nowMs
    this.byRule.set(input.ruleId, entry)
    this.totalShadowHits += 1
    this.updatedAtMs = nowMs
    this.persist()
  }

  /**
   * Records a user clicking `[Run full model]` on a fast-path reply.
   * Returns `true` if `#authority` `shouldAutoDemoteRule` triggered demotion to `shadow`.
   */
  recordExplicitEscalation(input: {
    readonly ruleId: string
    readonly isPinned: boolean
    readonly nowMs?: number | undefined
  }): boolean {
    const nowMs = input.nowMs ?? Date.now()
    const entry = this.getOrCreate(input.ruleId)
    entry.explicitEscalations += 1
    const overrides = entry.explicitEscalations + entry.implicitCorrections
    const demote = shouldAutoDemoteRule(entry.hits, overrides, input.isPinned)
    if (demote && entry.autoDemotedAtMs === undefined) {
      entry.autoDemotedAtMs = nowMs
    }
    this.byRule.set(input.ruleId, entry)
    this.totalExplicitEscalations += 1
    this.updatedAtMs = nowMs
    this.persist()
    return demote
  }

  /**
   * Detects an implicit user correction within `30 s` of a fast-path reply
   * (e.g. `"no, I meant fix auth.ts"`). Returns `{ ruleId, demoted }` if detected.
   */
  checkImplicitCorrection(input: {
    readonly conversationId?: string | undefined
    readonly prompt: string
    readonly nowMs?: number | undefined
  }): { readonly ruleId: string; readonly demoted: boolean } | null {
    if (!input.conversationId) return null
    const recent = this.lastHitByConv.get(input.conversationId)
    if (!recent) return null
    const nowMs = input.nowMs ?? Date.now()
    if (nowMs - recent.atMs > IMPLICIT_CORRECTION_WINDOW_MS) {
      this.lastHitByConv.delete(input.conversationId)
      return null
    }
    if (!IMPLICIT_CORRECTION_RE.test(input.prompt)) {
      return null
    }
    this.lastHitByConv.delete(input.conversationId)
    const entry = this.getOrCreate(recent.ruleId)
    entry.implicitCorrections += 1
    const overrides = entry.explicitEscalations + entry.implicitCorrections
    const demoted = shouldAutoDemoteRule(entry.hits, overrides, recent.isPinned)
    if (demoted && entry.autoDemotedAtMs === undefined) {
      entry.autoDemotedAtMs = nowMs
    }
    this.byRule.set(recent.ruleId, entry)
    this.totalImplicitCorrections += 1
    this.updatedAtMs = nowMs
    this.persist()
    return { ruleId: recent.ruleId, demoted }
  }

  snapshot(): QFastPathTelemetrySnapshot {
    const byRuleObj: Record<string, QFastPathRuleTelemetry> = {}
    const autoDemotedRuleIds: Array<string> = []
    for (const [id, rec] of this.byRule.entries()) {
      byRuleObj[id] = rec
      if (rec.autoDemotedAtMs !== undefined) {
        autoDemotedRuleIds.push(id)
      }
    }
    return {
      version: 1,
      totalHits: this.totalHits,
      totalShadowHits: this.totalShadowHits,
      totalEstimatedSavedMs: this.totalEstimatedSavedMs,
      totalExplicitEscalations: this.totalExplicitEscalations,
      totalImplicitCorrections: this.totalImplicitCorrections,
      autoDemotedRuleIds: autoDemotedRuleIds.sort(),
      byRule: byRuleObj,
      updatedAtMs: this.updatedAtMs
    }
  }

  private loadFromDisk(): void {
    if (!this.filePath) return
    try {
      if (!fs.existsSync(this.filePath)) return
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Partial<QFastPathTelemetrySnapshot>
      if (raw && raw.version === 1) {
        this.totalHits = typeof raw.totalHits === "number" ? raw.totalHits : 0
        this.totalShadowHits = typeof raw.totalShadowHits === "number" ? raw.totalShadowHits : 0
        this.totalEstimatedSavedMs =
          typeof raw.totalEstimatedSavedMs === "number" ? raw.totalEstimatedSavedMs : 0
        this.totalExplicitEscalations =
          typeof raw.totalExplicitEscalations === "number" ? raw.totalExplicitEscalations : 0
        this.totalImplicitCorrections =
          typeof raw.totalImplicitCorrections === "number" ? raw.totalImplicitCorrections : 0
        this.updatedAtMs = typeof raw.updatedAtMs === "number" ? raw.updatedAtMs : Date.now()
        if (raw.byRule && typeof raw.byRule === "object") {
          for (const [id, rec] of Object.entries(raw.byRule)) {
            if (rec && typeof rec.ruleId === "string") {
              this.byRule.set(id, rec)
            }
          }
        }
      }
    } catch {
      // Ignore corrupt telemetry file; start fresh cleanly
    }
  }

  private persist(): void {
    if (!this.filePath) return
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
      const tmp = `${this.filePath}.tmp.${process.pid}`
      fs.writeFileSync(tmp, `${JSON.stringify(this.snapshot(), null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600
      })
      fs.renameSync(tmp, this.filePath)
    } catch {
      // Non-fatal telemetry write error
    }
  }
}
