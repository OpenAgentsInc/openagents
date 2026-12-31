/**
 * Tear Stateful Model-Based Test (`@anomaly/tear/mbt`) for ACP chronological
 * timeline interleaving (`applyAgyStreamEvent`) and restart interruption
 * auto-resume (`reconcileInterruptedThreads`).
 *
 * Harness-only planted bug (`--plant-bug`): `drop-parts-on-error` (strictly
 * inside this test harness, never in shipped code) mimics the historical bug
 * that cleared interleaved `parts` when a mid-turn error arrived.
 */
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import {
  type AcpStreamState,
  appendOptimisticTurn,
  applyAgyStreamEvent,
  AUTO_RESUME_WINDOW_MS,
  createThread,
  reconcileInterruptedThreads,
} from "./acpThreadState.ts";

const BUG_ID = "drop-parts-on-error";
const THREAD_CWD = "/Users/dev/app";

type StreamAction =
  | { readonly op: "startTurn" }
  | { readonly op: "thought"; readonly chunk: string }
  | { readonly op: "toolStart"; readonly toolId: string }
  | { readonly op: "toolComplete"; readonly toolId: string }
  | { readonly op: "delta"; readonly chunk: string }
  | { readonly op: "error"; readonly message: string }
  | { readonly op: "done" }
  | { readonly op: "restart"; readonly delayMs: number };

interface StreamReply {
  readonly op: StreamAction["op"];
  readonly partsCount: number;
}

interface StreamSnapshot {
  readonly activeRun: boolean;
  readonly partsCount: number;
  readonly partKinds: readonly string[];
  readonly stuckInProgressTools: number;
  readonly lostPartsOnError: boolean;
  readonly missedAutoResume: boolean;
  readonly errorPollutedProse: boolean;
}

interface ModelState {
  step: number;
}

class AcpTimelineHarness {
  private readonly plantBug: boolean;
  private state: AcpStreamState;
  private threadId: string;
  private runSeq = 0;
  private currentRunId: string | null = null;
  private nowMs = 1_700_000_000_000;
  private partsCountBeforeError = 0;
  private lostPartsOnError = false;
  private missedAutoResume = false;
  private errorPollutedProse = false;

  constructor(plantBug: boolean) {
    this.plantBug = plantBug;
    const base = createThread(THREAD_CWD, "antigravity");
    this.threadId = base.id;
    this.state = {
      threads: [base],
      activeRunByThread: {},
    };
  }

  private getLastAssistant() {
    const t = this.state.threads[0];
    if (!t) return undefined;
    return [...t.messages].reverse().find((m) => m.role === "assistant");
  }

  observe(): StreamSnapshot {
    const last = this.getLastAssistant();
    const parts = last?.parts ?? [];
    let stuckInProgressTools = 0;
    if (last && !last.streaming) {
      for (const tc of last.toolCalls ?? []) {
        if (tc.status === "in_progress" || tc.status === "pending") {
          stuckInProgressTools += 1;
        }
      }
      for (const p of parts) {
        if (p.kind === "work") {
          for (const tc of p.toolCalls) {
            if (tc.status === "in_progress" || tc.status === "pending") {
              stuckInProgressTools += 1;
            }
          }
        }
      }
    }
    return {
      activeRun: this.currentRunId !== null,
      partsCount: parts.length,
      partKinds: parts.map((p) => p.kind),
      stuckInProgressTools,
      lostPartsOnError: this.lostPartsOnError,
      missedAutoResume: this.missedAutoResume,
      errorPollutedProse: this.errorPollutedProse,
    };
  }

  act(action: StreamAction): StreamReply {
    this.nowMs += 1_000;
    switch (action.op) {
      case "startTurn": {
        if (this.currentRunId) break;
        this.runSeq += 1;
        const runId = `run-${this.runSeq}`;
        this.currentRunId = runId;
        this.state = {
          threads: appendOptimisticTurn(this.state.threads, {
            threadId: this.threadId,
            runId,
            prompt: `Step ${this.runSeq}`,
            modelLabel: "Autopilot",
          }),
          activeRunByThread: { ...this.state.activeRunByThread, [this.threadId]: runId },
        };
        break;
      }
      case "thought": {
        if (!this.currentRunId) break;
        this.state = applyAgyStreamEvent(this.state, {
          type: "thought",
          runId: this.currentRunId,
          threadId: this.threadId,
          text: action.chunk,
        });
        break;
      }
      case "toolStart": {
        if (!this.currentRunId) break;
        this.state = applyAgyStreamEvent(this.state, {
          type: "tool_call",
          runId: this.currentRunId,
          threadId: this.threadId,
          toolCall: {
            id: action.toolId,
            name: "run_command",
            kind: "execute",
            title: `Run ${action.toolId}`,
            status: "in_progress",
          },
        });
        break;
      }
      case "toolComplete": {
        if (!this.currentRunId) break;
        this.state = applyAgyStreamEvent(this.state, {
          type: "tool_call",
          runId: this.currentRunId,
          threadId: this.threadId,
          toolCall: {
            id: action.toolId,
            name: "run_command",
            kind: "execute",
            title: `Run ${action.toolId}`,
            status: "completed",
            outputPreview: "ok",
          },
        });
        break;
      }
      case "delta": {
        if (!this.currentRunId) break;
        this.state = applyAgyStreamEvent(this.state, {
          type: "delta",
          runId: this.currentRunId,
          threadId: this.threadId,
          text: action.chunk,
        });
        break;
      }
      case "error": {
        if (!this.currentRunId) break;
        const before = this.getLastAssistant();
        this.partsCountBeforeError = before?.parts?.length ?? 0;
        const hadProseBefore = Boolean(before?.text && before.text.trim().length > 0);
        this.state = applyAgyStreamEvent(this.state, {
          type: "error",
          runId: this.currentRunId,
          threadId: this.threadId,
          message: action.message,
        });
        if (this.plantBug && this.partsCountBeforeError > 0) {
          // Harness-only planted bug: simulates discarding interleaved parts on error.
          this.state = {
            ...this.state,
            threads: this.state.threads.map((t) => ({
              ...t,
              messages: t.messages.map((m) =>
                m.runId === this.currentRunId ? { ...m, parts: undefined } : m,
              ),
            })),
          };
        }
        const after = this.getLastAssistant();
        if (this.partsCountBeforeError > 0 && (after?.parts?.length ?? 0) < this.partsCountBeforeError) {
          this.lostPartsOnError = true;
        }
        if (hadProseBefore && after?.text.includes("[error]")) {
          this.errorPollutedProse = true;
        }
        this.currentRunId = null;
        break;
      }
      case "done": {
        if (!this.currentRunId) break;
        this.state = applyAgyStreamEvent(this.state, {
          type: "done",
          runId: this.currentRunId,
          threadId: this.threadId,
          exitCode: 0,
        });
        this.currentRunId = null;
        break;
      }
      case "restart": {
        const wasStreaming = this.currentRunId !== null;
        const threadUpdatedAt = this.state.threads[0]?.updatedAt ?? this.nowMs;
        const restartAt = threadUpdatedAt + action.delayMs;
        const reconciled = reconcileInterruptedThreads(this.state.threads, restartAt);
        this.state = {
          threads: [...reconciled.threads],
          activeRunByThread: {},
        };
        this.currentRunId = null;
        if (wasStreaming && action.delayMs <= AUTO_RESUME_WINDOW_MS) {
          const entry = reconciled.interruptedThreads.find((i) => i.threadId === this.threadId);
          if (!entry || !entry.shouldAutoResume) {
            this.missedAutoResume = true;
          }
        }
        break;
      }
    }
    return {
      op: action.op,
      partsCount: this.getLastAssistant()?.parts?.length ?? 0,
    };
  }
}

const timelineHost = host<AcpTimelineHarness, StreamAction, StreamReply, StreamSnapshot>({
  open: (ctx) => new AcpTimelineHarness(ctx.bug === BUG_ID),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
});

export default test<StreamAction, ModelState, { timeline: typeof timelineHost }>({
  id: "acp-timeline-interleaving-and-recovery",
  description:
    "Chronological work/prose interleaving across stream events, mid-turn errors, and 24h restart auto-resume reconciliation",
  bug: BUG_ID,
  maxSteps: 18,
  hosts: { timeline: timelineHost },

  state: () => ({ step: 0 }),

  choices(w): Choice<StreamAction>[] {
    const active = w.snapshots.timeline.activeRun;
    if (!active) {
      return [choice({ op: "startTurn" }, 4)];
    }
    return [
      choice({ op: "thought", chunk: "Checking repo..." }, 2),
      choice({ op: "toolStart", toolId: "tc-1" }, 3),
      choice({ op: "toolComplete", toolId: "tc-1" }, 3),
      choice({ op: "toolStart", toolId: "tc-2" }, 2),
      choice({ op: "toolComplete", toolId: "tc-2" }, 2),
      choice({ op: "delta", chunk: "Check-in complete." }, 4),
      choice({ op: "error", message: "ACP process exited unexpectedly" }, 2),
      choice({ op: "done" }, 2),
      choice({ op: "restart", delayMs: 15 * 60 * 1000 }, 2),
    ];
  },

  act(w, action) {
    w.state.step += 1;
    w.hosts.timeline.send(action);
  },

  check(w) {
    const snap = w.snapshots.timeline;
    assert(!snap.lostPartsOnError, "interleaved-parts-preserved-on-error");
    assert(!snap.errorPollutedProse, "error-does-not-pollute-streamed-prose");
    assert(!snap.missedAutoResume, "delayed-restart-within-24h-auto-resumes");
    expect(snap.stuckInProgressTools, "zero-stuck-in-progress-tools-after-settlement").toEqual(0);
  },
});
