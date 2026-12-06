// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q2 QBootstrapSpine, policy gate & detached QuitScope)
/**
 * Agent Q Minimal Bootstrap Spine (~300 LOC) & Detached `QuitScope` Lifecycle
 * (`packages/agent/src/q/spine.ts`, `MASTER_SPEC.md` §4.2 & Q9).
 *
 * Owns strictly the four minimal spine invariants:
 * 1. Profile, Patch & Ablation Resolution (`resolveQProfileComposition`, `--dump-composition`).
 * 2. Scoped LIFO Lifecycle Runner (root + per-session child scopes with deterministic `dispose()`).
 * 3. Unbypassable Policy Gate (`deny > ask > allow`, workspace CWD confinement, `clean` vs `tainted`
 *    grant narrowing, global macOS TCC scan block) — no plugin can disable or reorder this wall.
 * 4. Detached Host `QuitScope` (`"restart"` keeps detached `openagents-runner-daemon` sessions
 *    alive across Electron hot-reloads/updates; `"quit"` drains and terminates cleanly).
 */
import path from "node:path"
import type { QuitScope } from "../runner/runnerTypes.ts"
import { QEventBus, type QSessionEvent } from "./events.ts"
import {
  formatQCompositionDump,
  resolveQProfileComposition,
  type QPatchOverlay,
  type QProfileId,
  type QResolvedComposition
} from "./schema.ts"
import { makeLocalHostExecutionWorld, type QExecutionWorldApi } from "./seams.ts"

export type QSessionTaintState = "clean" | "tainted"
export type QPolicyDecision = "allow" | "ask" | "deny"
export type QCapabilityClass = "read" | "write" | "critical" | "send"

export interface QPolicyEvaluationInput {
  readonly sessionId: string
  readonly toolName: string
  readonly capability: QCapabilityClass
  readonly targetPathOrCommand?: string | undefined
  readonly configuredGrant?: QPolicyDecision | undefined
}

export interface QPolicyVerdict {
  readonly decision: QPolicyDecision
  readonly taintState: QSessionTaintState
  readonly reason: string
}

const FORBIDDEN_GLOBAL_TCC_SCAN_PATTERNS = [
  /(?:^|\s)(?:find|rg|ls\s+-R|du|mdfind)\s+(?:\/|~|\$HOME|\/Users|\/Volumes|~\/Library)(?:\s|$)/,
  /\/Users\/[^/\s]+\/(?:Desktop|Documents|Downloads|Photos)(?:\/|\s|$)/
]

export interface QSessionScopeHandle {
  readonly sessionId: string
  readonly appendEvent: (ev: QSessionEvent) => void
  readonly getEvents: () => ReadonlyArray<QSessionEvent>
  readonly getTaintState: () => QSessionTaintState
  readonly markTainted: (source: string) => void
  readonly registerCleanup: (cleanup: () => Promise<void> | void) => void
  readonly dispose: () => Promise<void>
}

export interface QDetachedHostController {
  readonly detachForRestart: () => Promise<{ readonly preservedSessions: number }>
  readonly shutdownForQuit: () => Promise<{ readonly stoppedSessions: number }>
}

export interface QBootstrapSpineOptions {
  readonly profileId: QProfileId
  readonly rootCwd: string
  readonly patches?: ReadonlyArray<QPatchOverlay> | undefined
  readonly disablePluginIds?: ReadonlyArray<string> | undefined
  readonly executionWorld?: QExecutionWorldApi | undefined
  readonly detachedHost?: QDetachedHostController | undefined
}

export class QBootstrapSpine {
  readonly composition: QResolvedComposition
  readonly world: QExecutionWorldApi
  readonly eventBus = new QEventBus()
  private readonly rootCleanups: Array<() => Promise<void> | void> = []
  private readonly sessions = new Map<
    string,
    {
      taint: QSessionTaintState
      taintReasons: Array<string>
      events: Array<QSessionEvent>
      cleanups: Array<() => Promise<void> | void>
      disposed: boolean
    }
  >()
  private readonly detachedHost?: QDetachedHostController | undefined
  private disposed = false

  constructor(options: QBootstrapSpineOptions) {
    this.composition = resolveQProfileComposition(options.profileId, {
      patches: options.patches,
      disablePluginIds: options.disablePluginIds
    })
    if (this.composition.unknownReferencedTools.length > 0) {
      throw new Error(
        `[QBootstrapSpine] Refusing boot with UNKNOWN_TOOL references: ${this.composition.unknownReferencedTools.join(", ")}`
      )
    }
    this.world = options.executionWorld ?? makeLocalHostExecutionWorld(options.rootCwd)
    this.detachedHost = options.detachedHost
  }

  dumpComposition(): string {
    return formatQCompositionDump(this.composition)
  }

  registerRootCleanup(cleanup: () => Promise<void> | void): () => void {
    this.rootCleanups.push(cleanup)
    return () => {
      const idx = this.rootCleanups.indexOf(cleanup)
      if (idx >= 0) this.rootCleanups.splice(idx, 1)
    }
  }

  createSessionScope(sessionId: string): QSessionScopeHandle {
    if (this.disposed) {
      throw new Error("Cannot create session on disposed QBootstrapSpine")
    }
    const state = {
      taint: "clean" as QSessionTaintState,
      taintReasons: [] as Array<string>,
      events: [] as Array<QSessionEvent>,
      cleanups: [] as Array<() => Promise<void> | void>,
      disposed: false
    }
    this.sessions.set(sessionId, state)

    return {
      sessionId,
      appendEvent: (ev) => {
        if (state.disposed) return
        state.events.push(ev)
        this.eventBus.emit("session/event", { sessionId, event: ev })
      },
      getEvents: () => [...state.events],
      getTaintState: () => state.taint,
      markTainted: (source) => {
        state.taint = "tainted"
        state.taintReasons.push(source)
        this.eventBus.emit("session/tainted", { sessionId, source })
      },
      registerCleanup: (fn) => {
        state.cleanups.push(fn)
      },
      dispose: async () => {
        if (state.disposed) return
        state.disposed = true
        // LIFO structured teardown (`Effect.Scope` law)
        for (let i = state.cleanups.length - 1; i >= 0; i -= 1) {
          await state.cleanups[i]!()
        }
        state.cleanups.length = 0
        this.sessions.delete(sessionId)
      }
    }
  }

  /**
   * Unbypassable `#authority` policy wall (`inc-4788` + `pine` taint narrowing law):
   * - `deny > ask > allow`
   * - Blocks global filesystem / macOS TCC scans unconditionally
   * - Confines file writes inside `world.rootCwd`
   * - Narrows `"allow"` (`Always Allow`) grants on `critical` and `send` capabilities back to
   *   `"ask"` whenever the session is `tainted`!
   */
  evaluatePolicyGate(input: QPolicyEvaluationInput): QPolicyVerdict {
    const sess = this.sessions.get(input.sessionId)
    const taintState: QSessionTaintState = sess?.taint ?? "clean"
    const baseGrant: QPolicyDecision = input.configuredGrant ?? "allow"

    if (baseGrant === "deny") {
      return { decision: "deny", taintState, reason: "explicit_deny_rule" }
    }

    const target = input.targetPathOrCommand?.trim() ?? ""
    if (target.length > 0) {
      for (const re of FORBIDDEN_GLOBAL_TCC_SCAN_PATTERNS) {
        if (re.test(target)) {
          return {
            decision: "deny",
            taintState,
            reason: "global_filesystem_or_tcc_scan_blocked"
          }
        }
      }

      if (
        (input.capability === "write" || input.toolName === "edit" || input.toolName === "write") &&
        (target.startsWith("/") || target.startsWith(".."))
      ) {
        const resolved = path.isAbsolute(target)
          ? path.resolve(target)
          : path.resolve(this.world.rootCwd, target)
        const rel = path.relative(this.world.rootCwd, resolved)
        if (rel.startsWith("..") || path.isAbsolute(rel)) {
          return {
            decision: "deny",
            taintState,
            reason: "workspace_cwd_confinement_violation"
          }
        }
      }
    }

    if (
      taintState === "tainted" &&
      baseGrant === "allow" &&
      (input.capability === "critical" || input.capability === "send")
    ) {
      return {
        decision: "ask",
        taintState,
        reason: "tainted_session_narrowed_always_allow_to_ask"
      }
    }

    return {
      decision: baseGrant,
      taintState,
      reason: baseGrant === "ask" ? "interactive_approval_required" : "policy_admitted"
    }
  }

  async shutdownWithQuitScope(
    quitScope: QuitScope
  ): Promise<{ readonly quitScope: QuitScope; readonly detachedPreserved: number; readonly stopped: number }> {
    if (quitScope === "restart" && this.detachedHost) {
      const { preservedSessions } = await this.detachedHost.detachForRestart()
      // Dispose only UI/local observers while leaving detached runner daemon sessions untouched!
      this.disposed = true
      for (let i = this.rootCleanups.length - 1; i >= 0; i -= 1) {
        await this.rootCleanups[i]!()
      }
      this.rootCleanups.length = 0
      return { quitScope, detachedPreserved: preservedSessions, stopped: 0 }
    }

    let stopped = 0
    for (const sessId of [...this.sessions.keys()]) {
      const st = this.sessions.get(sessId)
      if (st && !st.disposed) {
        st.disposed = true
        for (let i = st.cleanups.length - 1; i >= 0; i -= 1) {
          await st.cleanups[i]!()
        }
        stopped += 1
      }
      this.sessions.delete(sessId)
    }

    if (this.detachedHost) {
      const res = await this.detachedHost.shutdownForQuit()
      stopped += res.stoppedSessions
    }

    this.disposed = true
    for (let i = this.rootCleanups.length - 1; i >= 0; i -= 1) {
      await this.rootCleanups[i]!()
    }
    this.rootCleanups.length = 0
    return { quitScope, detachedPreserved: 0, stopped }
  }
}
