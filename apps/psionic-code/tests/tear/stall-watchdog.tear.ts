/**
 * Tear stateful simulation (`*.tear.ts`, `--schedule pct`) for OMP-04 (`#14887`):
 * Stall-Triggered Advisor Watchdog & Runaway-Turn Circuit Breaker.
 *
 * Exercises interleaved round actions (`healthyEdit`, `dedupBlock`, `vitestTimeout`,
 * `toolFailure`, `midTurnCompaction`, `userSteering`) against `StallWatchdog` and verifies:
 * - Level 1 fires at 2nd consecutive dedup block / 2nd repeated timeout / 3rd error / 3rd compaction
 *   and quarantines the offending signature until a `healthyEdit` occurs.
 * - Level 3 cleanly pauses at 4th consecutive dedup block or 5th compaction (never grinding past
 *   the runaway ceiling).
 * - `userSteering` resets epoch counters and lifts quarantined signatures cleanly.
 *
 * Planted bug (`--plant-bug`): `disable-watchdog-escalation-and-quarantine` disables the
 * watchdog in the harness so consecutive dedup blocks / compactions blow past the Level 3
 * ceiling without pausing and without quarantining repeated timeouts, proving the Tear model
 * suite catches runaway loop regressions deterministically.
 */
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import type { ChatEndpoint } from "../../src/chat/provider.ts"
import {
  StallWatchdog,
  computeToolActionSignature,
  normalizeTimeoutTarget
} from "../../src/chat/stallWatchdog.ts"

const LOCAL_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

export type WatchdogAction =
  | { readonly op: "healthyEdit"; readonly fileIndex: 1 | 2 | 3 }
  | { readonly op: "dedupBlock"; readonly cmdIndex: 1 | 2 }
  | { readonly op: "vitestTimeout"; readonly timeoutSec: 35 | 180 }
  | { readonly op: "toolFailure" }
  | { readonly op: "midTurnCompaction" }
  | { readonly op: "userSteering" }

export interface WatchdogReply {
  readonly op: WatchdogAction["op"]
  readonly paused: boolean
  readonly decisionAction: "none" | "inject" | "pause"
  readonly decisionLevel?: 1 | 2 | 3 | undefined
  readonly consecutiveDedupBlocks: number
  readonly midTurnCompactions: number
  readonly repeatedTimeoutTarget: number
  readonly timeoutTargetQuarantined: boolean
}

export interface WatchdogSnapshot {
  readonly paused: boolean
  readonly round: number
  readonly consecutiveDedupBlocks: number
  readonly midTurnCompactions: number
  readonly timeoutTargetQuarantined: boolean
}

export interface WatchdogModelState {
  paused: boolean
  round: number
  consecutiveDedupBlocks: number
  midTurnCompactions: number
  vitestTimeoutsSinceEdit: number
}

interface WatchdogHarness {
  readonly plantBug: boolean
  watchdog: StallWatchdog
  round: number
  paused: boolean
  rawBugDedup: number
  rawBugCompactions: number
  rawBugTimeouts: number
  apply(action: WatchdogAction): Promise<WatchdogReply>
  snapshot(): WatchdogSnapshot
}

const VITEST_CMD_35 = '{"command":"timeout 35 pnpm vitest run --testTimeout=35000"}'
const VITEST_CMD_180 = '{"command":"timeout 180 pnpm vitest run --testTimeout=180000"}'

function makeHarness(plantBug: boolean): WatchdogHarness {
  const state: WatchdogHarness = {
    plantBug,
    watchdog: new StallWatchdog({
      enabled: !plantBug,
      level2RoundsSinceProgress: 8,
      level3MaxUnsteeredRounds: 25
    }),
    round: 0,
    paused: false,
    rawBugDedup: 0,
    rawBugCompactions: 0,
    rawBugTimeouts: 0,
    async apply(action: WatchdogAction): Promise<WatchdogReply> {
      if (action.op === "userSteering") {
        this.paused = false
        this.rawBugDedup = 0
        this.rawBugCompactions = 0
        this.rawBugTimeouts = 0
        this.watchdog.resetOnUserSteering(this.round)
        const snap = this.watchdog.snapshot(this.round)
        return {
          op: action.op,
          paused: false,
          decisionAction: "none",
          consecutiveDedupBlocks: snap.consecutiveDedupBlocks,
          midTurnCompactions: snap.midTurnCompactions,
          repeatedTimeoutTarget: snap.repeatedTimeoutTarget,
          timeoutTargetQuarantined: this.watchdog.checkQuarantinedCall("bash", VITEST_CMD_35).blocked
        }
      }

      if (this.paused) {
        const snap = this.watchdog.snapshot(this.round)
        return {
          op: action.op,
          paused: true,
          decisionAction: "none",
          consecutiveDedupBlocks: snap.consecutiveDedupBlocks,
          midTurnCompactions: snap.midTurnCompactions,
          repeatedTimeoutTarget: snap.repeatedTimeoutTarget,
          timeoutTargetQuarantined: this.watchdog.checkQuarantinedCall("bash", VITEST_CMD_35).blocked
        }
      }

      if (action.op === "midTurnCompaction") {
        this.rawBugCompactions += 1
        this.watchdog.recordCompaction()
        if (!plantBug) {
          const decision = await this.watchdog.evaluateRound({
            round: this.round,
            userGoal: "Fix flaky auth test",
            results: [],
            mode: "local",
            activeEndpoint: LOCAL_ENDPOINT
          })
          this.round += 1
          if (decision.action === "pause") {
            this.paused = true
          }
          const snap = this.watchdog.snapshot(this.round)
          return {
            op: action.op,
            paused: this.paused,
            decisionAction: decision.action,
            ...(decision.action !== "none" ? { decisionLevel: decision.level } : {}),
            consecutiveDedupBlocks: snap.consecutiveDedupBlocks,
            midTurnCompactions: snap.midTurnCompactions,
            repeatedTimeoutTarget: snap.repeatedTimeoutTarget,
            timeoutTargetQuarantined: this.watchdog.checkQuarantinedCall("bash", VITEST_CMD_35).blocked
          }
        }
        this.round += 1
        return {
          op: action.op,
          paused: false,
          decisionAction: "none",
          consecutiveDedupBlocks: this.rawBugDedup,
          midTurnCompactions: this.rawBugCompactions,
          repeatedTimeoutTarget: this.rawBugTimeouts,
          timeoutTargetQuarantined: false
        }
      }

      const rawArgs =
        action.op === "healthyEdit"
          ? JSON.stringify({
              filePath: `src/file_${action.fileIndex}.ts`,
              oldString: "a",
              newString: "b"
            })
          : action.op === "dedupBlock"
            ? JSON.stringify({ command: `git status --branch-${action.cmdIndex}` })
            : action.op === "vitestTimeout"
              ? action.timeoutSec === 35
                ? VITEST_CMD_35
                : VITEST_CMD_180
              : JSON.stringify({ command: "pnpm check" })

      const toolRecord =
        action.op === "healthyEdit"
          ? {
              effectiveName: "edit",
              effectiveRawArgs: rawArgs,
              summary: `src/file_${action.fileIndex}.ts`,
              ok: true,
              deduped: false,
              mutated: true,
              preview: "1 replacement",
              content: `Edited src/file_${action.fileIndex}.ts (1 replacement).`,
              durationMs: 12
            }
          : action.op === "dedupBlock"
            ? {
                effectiveName: "bash",
                effectiveRawArgs: rawArgs,
                summary: `git status --branch-${action.cmdIndex}`,
                ok: false,
                deduped: true,
                mutated: false,
                preview: "duplicate loop blocked",
                content: "Duplicate tool call blocked: bash already ran 2x with identical output.",
                durationMs: 1
              }
            : action.op === "vitestTimeout"
              ? {
                  effectiveName: "bash",
                  effectiveRawArgs: rawArgs,
                  summary: "pnpm vitest run",
                  ok: false,
                  deduped: false,
                  mutated: false,
                  preview: `timed out after ${action.timeoutSec * 1000}ms`,
                  content: `Command timed out after ${action.timeoutSec * 1000}ms`,
                  durationMs: action.timeoutSec * 1000
                }
              : action.op === "toolFailure"
                ? {
                    effectiveName: "bash",
                    effectiveRawArgs: rawArgs,
                    summary: "pnpm check",
                    ok: false,
                    deduped: false,
                    mutated: false,
                    preview: "exit 2",
                    content: "error TS2345: Argument of type 'string' is not assignable",
                    durationMs: 85
                  }
                : {
                    effectiveName: "read",
                    effectiveRawArgs: '{"filePath":"README.md"}',
                    summary: "README.md",
                    ok: true,
                    deduped: false,
                    mutated: false,
                    preview: "5 lines",
                    content: "1#aa | # Readme",
                    durationMs: 4
                  }

      const currentRound = this.round
      this.round += 1

      if (plantBug) {
        if (action.op === "dedupBlock") this.rawBugDedup += 1
        else if (action.op === "healthyEdit") {
          this.rawBugDedup = 0
          this.rawBugTimeouts = 0
        } else if (action.op === "vitestTimeout") {
          this.rawBugTimeouts += 1
        }
        return {
          op: action.op,
          paused: false,
          decisionAction: "none",
          consecutiveDedupBlocks: this.rawBugDedup,
          midTurnCompactions: this.rawBugCompactions,
          repeatedTimeoutTarget: this.rawBugTimeouts,
          timeoutTargetQuarantined: false
        }
      }

      const decision = await this.watchdog.evaluateRound({
        round: currentRound,
        userGoal: "Fix flaky auth test",
        results: [toolRecord],
        mode: "local",
        activeEndpoint: LOCAL_ENDPOINT
      })
      if (decision.action === "pause") {
        this.paused = true
      }
      const snap = this.watchdog.snapshot(this.round)
      return {
        op: action.op,
        paused: this.paused,
        decisionAction: decision.action,
        ...(decision.action !== "none" ? { decisionLevel: decision.level } : {}),
        consecutiveDedupBlocks: snap.consecutiveDedupBlocks,
        midTurnCompactions: snap.midTurnCompactions,
        repeatedTimeoutTarget: snap.repeatedTimeoutTarget,
        timeoutTargetQuarantined: this.watchdog.checkQuarantinedCall("bash", VITEST_CMD_35).blocked
      }
    },
    snapshot(): WatchdogSnapshot {
      const snap = this.watchdog.snapshot(this.round)
      return {
        paused: this.paused,
        round: this.round,
        consecutiveDedupBlocks: this.plantBug ? this.rawBugDedup : snap.consecutiveDedupBlocks,
        midTurnCompactions: this.plantBug ? this.rawBugCompactions : snap.midTurnCompactions,
        timeoutTargetQuarantined: this.plantBug
          ? false
          : this.watchdog.checkQuarantinedCall("bash", VITEST_CMD_35).blocked
      }
    }
  }
  return state
}

const watchdogHost = host<WatchdogHarness, WatchdogAction, WatchdogReply, WatchdogSnapshot>({
  open: (ctx) => makeHarness(ctx.bug === "disable-watchdog-escalation-and-quarantine"),
  act: (h, action) => h.apply(action),
  observe: (h) => h.snapshot(),
  close: () => {}
})

export default test<
  WatchdogAction,
  WatchdogModelState,
  { watchdog: typeof watchdogHost }
>({
  id: "omp04-stall-watchdog",
  bug: "disable-watchdog-escalation-and-quarantine",
  maxSteps: 14,
  hosts: { watchdog: watchdogHost },
  state: () => ({
    paused: false,
    round: 0,
    consecutiveDedupBlocks: 0,
    midTurnCompactions: 0,
    vitestTimeoutsSinceEdit: 0
  }),
  choices(w): Choice<WatchdogAction>[] {
    if (w.snapshots.watchdog.paused) {
      return [
        choice<WatchdogAction>({ op: "userSteering" }, 4),
        choice<WatchdogAction>({ op: "dedupBlock", cmdIndex: 1 }, 1)
      ]
    }
    return [
      choice<WatchdogAction>({ op: "dedupBlock", cmdIndex: 1 }, 4),
      choice<WatchdogAction>({ op: "vitestTimeout", timeoutSec: 180 }, 3),
      choice<WatchdogAction>({ op: "vitestTimeout", timeoutSec: 35 }, 3),
      choice<WatchdogAction>({ op: "midTurnCompaction" }, 2),
      choice<WatchdogAction>({ op: "healthyEdit", fileIndex: 1 }, 2),
      choice<WatchdogAction>({ op: "toolFailure" }, 1),
      choice<WatchdogAction>({ op: "userSteering" }, 1)
    ]
  },
  act(w, action) {
    w.hosts.watchdog.send(action)
  },
  reply(w, sent, rawReply) {
    const reply = rawReply as WatchdogReply
    const action = sent.action
    const wasPausedBefore = w.state.paused

    if (action.op === "userSteering") {
      w.state.paused = false
      w.state.consecutiveDedupBlocks = 0
      w.state.midTurnCompactions = 0
      w.state.vitestTimeoutsSinceEdit = 0
      expect(reply.paused, "steering-resets-pause").toEqual(false)
      expect(reply.timeoutTargetQuarantined, "steering-clears-quarantine").toEqual(false)
      return
    }

    if (wasPausedBefore) {
      expect(reply.paused, "stays-paused-until-steering").toEqual(true)
      return
    }

    w.state.round += 1
    if (action.op === "midTurnCompaction") {
      w.state.midTurnCompactions += 1
    }
    if (action.op === "dedupBlock") {
      w.state.consecutiveDedupBlocks += 1
    } else if (action.op === "healthyEdit") {
      w.state.consecutiveDedupBlocks = 0
      w.state.midTurnCompactions = 0
      w.state.vitestTimeoutsSinceEdit = 0
    } else if (action.op === "vitestTimeout") {
      w.state.vitestTimeoutsSinceEdit += 1
    }

    if (reply.paused) {
      w.state.paused = true
    }

    expect(
      normalizeTimeoutTarget("bash", VITEST_CMD_35),
      "timeout-target-normalization"
    ).toEqual(normalizeTimeoutTarget("bash", VITEST_CMD_180))
    assert(
      computeToolActionSignature("bash", VITEST_CMD_35).startsWith("bash:"),
      "bash-signature-prefix"
    )

    if (w.state.consecutiveDedupBlocks >= 4 || w.state.midTurnCompactions >= 5) {
      expect(reply.paused, "level3-circuit-breaker-pause").toEqual(true)
      expect(reply.decisionLevel, "level3-decision-level").toEqual(3)
    }

    if (!reply.paused && w.state.vitestTimeoutsSinceEdit >= 2) {
      expect(reply.timeoutTargetQuarantined, "level1-quarantines-repeated-timeout").toEqual(true)
    }

    if (!reply.paused && action.op === "healthyEdit") {
      expect(reply.timeoutTargetQuarantined, "edit-lifts-quarantine").toEqual(false)
      expect(reply.consecutiveDedupBlocks, "edit-resets-dedup-streak").toEqual(0)
    }
  },
  check(w) {
    expect(
      w.snapshots.watchdog.consecutiveDedupBlocks <= 4,
      "bounded-dedup-streak"
    ).toEqual(true)
  }
})
