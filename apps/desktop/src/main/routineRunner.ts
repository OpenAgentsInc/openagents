import { execFile } from "node:child_process";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import type {
  RoutineRecord,
  RoutineRunRecord,
  RoutineRunStatus,
} from "@openagentsinc/app-contracts";
import type { DesktopSessionDb } from "./sessionDb.ts";

/**
 * Local Cron & Zero-Token `gateCommand` Routine Runner for OpenAgents Desktop
 * (`docs/long-lived-assistants-plan.md` Phase L3, `docs/autopilot-mode-spec.md` Phase AP-2).
 *
 * Evaluates enabled local (`paired-desktop` / `auto-hybrid`) routines on a 30-second tick
 * plus sleep/wake catch-up (`handleSystemResume`). When a routine defines a `gateCommand`,
 * the pre-check runs locally in a sanitized environment with a strict timeout; if it exits
 * non-zero or produces empty stdout, the run is recorded as `skipped-gate` at $0 LLM cost.
 */

export const DEFAULT_TICK_INTERVAL_MS = 30_000;
export const DEFAULT_GATE_TIMEOUT_MS = 15_000;
export const DEFAULT_GATE_MAX_BUFFER_BYTES = 256 * 1024;
export const DEFAULT_CATCHUP_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface ParsedCronField {
  readonly values: ReadonlySet<number>;
  readonly wildcard: boolean;
}

export interface ParsedCronExpression {
  readonly minute: ParsedCronField;
  readonly hour: ParsedCronField;
  readonly dayOfMonth: ParsedCronField;
  readonly month: ParsedCronField;
  readonly dayOfWeek: ParsedCronField;
}

function parseCronField(
  raw: string,
  min: number,
  max: number,
  normalizeValue?: (n: number) => number,
): ParsedCronField {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Empty cron field");
  }
  const wildcard = trimmed === "*";
  const values = new Set<number>();

  for (const part of trimmed.split(",")) {
    const token = part.trim();
    if (!token) throw new Error(`Invalid cron segment in "${raw}"`);

    const [rangePart, stepPart, extra] = token.split("/");
    if (extra !== undefined || !rangePart) {
      throw new Error(`Invalid cron step syntax "${token}"`);
    }

    const step = stepPart !== undefined ? Number.parseInt(stepPart, 10) : 1;
    if (!Number.isInteger(step) || step <= 0 || (stepPart !== undefined && !/^\d+$/.test(stepPart))) {
      throw new Error(`Invalid cron step "${stepPart}"`);
    }

    let start: number;
    let end: number;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const [sRaw, eRaw, extraDash] = rangePart.split("-");
      if (extraDash !== undefined || !sRaw || !eRaw || !/^\d+$/.test(sRaw) || !/^\d+$/.test(eRaw)) {
        throw new Error(`Invalid cron range "${rangePart}"`);
      }
      start = Number.parseInt(sRaw, 10);
      end = Number.parseInt(eRaw, 10);
      if (start < min || end > max || start > end) {
        throw new Error(`Cron range "${rangePart}" out of bounds [${min}, ${max}]`);
      }
    } else {
      if (!/^\d+$/.test(rangePart)) {
        throw new Error(`Invalid cron value "${rangePart}"`);
      }
      start = Number.parseInt(rangePart, 10);
      end = stepPart !== undefined ? max : start;
      if (start < min || start > max) {
        throw new Error(`Cron value "${rangePart}" out of bounds [${min}, ${max}]`);
      }
    }

    for (let v = start; v <= end; v += step) {
      values.add(normalizeValue ? normalizeValue(v) : v);
    }
  }

  if (values.size === 0) {
    throw new Error(`Cron field "${raw}" matched no values`);
  }
  return { values, wildcard };
}

/**
 * Parses a standard 5-field cron expression: `minute hour dayOfMonth month dayOfWeek`.
 * Day-of-week accepts `0`–`7` where both `0` and `7` represent Sunday.
 */
export function parseCronExpression(expression: string): ParsedCronExpression {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new Error(`Expected 5-field cron expression, got ${parts.length} fields: "${expression}"`);
  }
  return {
    minute: parseCronField(parts[0]!, 0, 59),
    hour: parseCronField(parts[1]!, 0, 23),
    dayOfMonth: parseCronField(parts[2]!, 1, 31),
    month: parseCronField(parts[3]!, 1, 12),
    dayOfWeek: parseCronField(parts[4]!, 0, 7, (n) => (n === 7 ? 0 : n)),
  };
}

interface ZonedDateParts {
  readonly month: number;
  readonly dayOfMonth: number;
  readonly dayOfWeek: number;
  readonly hour: number;
  readonly minute: number;
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getZonedFormatter(timezone: string): Intl.DateTimeFormat {
  const key = timezone || "UTC";
  const cached = formatterCache.get(key);
  if (cached) return cached;
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: key,
      weekday: "short",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    });
  } catch {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      weekday: "short",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    });
  }
  formatterCache.set(key, fmt);
  return fmt;
}

function getZonedParts(epochMs: number, timezone: string): ZonedDateParts {
  const parts = getZonedFormatter(timezone).formatToParts(new Date(epochMs));
  let month = 1;
  let dayOfMonth = 1;
  let dayOfWeek = 0;
  let hour = 0;
  let minute = 0;
  for (const p of parts) {
    if (p.type === "month") month = Number.parseInt(p.value, 10);
    else if (p.type === "day") dayOfMonth = Number.parseInt(p.value, 10);
    else if (p.type === "weekday") dayOfWeek = WEEKDAY_INDEX[p.value] ?? 0;
    else if (p.type === "hour") hour = Number.parseInt(p.value, 10) % 24;
    else if (p.type === "minute") minute = Number.parseInt(p.value, 10);
  }
  return { month, dayOfMonth, dayOfWeek, hour, minute };
}

export function matchesCronParts(parsed: ParsedCronExpression, parts: ZonedDateParts): boolean {
  if (!parsed.month.values.has(parts.month)) return false;
  if (!parsed.hour.values.has(parts.hour)) return false;
  if (!parsed.minute.values.has(parts.minute)) return false;

  const domMatch = parsed.dayOfMonth.values.has(parts.dayOfMonth);
  const dowMatch = parsed.dayOfWeek.values.has(parts.dayOfWeek);
  // Standard Vixie cron semantics: when both DOM and DOW are restricted, match if either matches.
  if (!parsed.dayOfMonth.wildcard && !parsed.dayOfWeek.wildcard) {
    return domMatch || dowMatch;
  }
  return domMatch && dowMatch;
}

/**
 * Computes the next epoch timestamp (ms) strictly after `afterMs` matching `cronExpression`
 * in the given IANA `timezone`. Searches up to 366 days ahead; returns `null` if none found.
 */
export function computeNextRunAt(
  cronExpression: string,
  afterMs: number,
  timezone = "UTC",
): number | null {
  const parsed = parseCronExpression(cronExpression);
  // Start at the next whole minute boundary strictly after `afterMs`.
  let candidate = Math.floor(afterMs / 60_000) * 60_000 + 60_000;
  const maxMs = candidate + 366 * 24 * 60 * 60 * 1000;

  while (candidate <= maxMs) {
    const parts = getZonedParts(candidate, timezone);
    if (!parsed.month.values.has(parts.month)) {
      // Skip ahead by 1 day (minus current hour/minute) when month doesn't match.
      candidate += Math.max(60_000, (24 - parts.hour) * 3_600_000 - parts.minute * 60_000);
      continue;
    }
    const domMatch = parsed.dayOfMonth.values.has(parts.dayOfMonth);
    const dowMatch = parsed.dayOfWeek.values.has(parts.dayOfWeek);
    const dayMatches =
      !parsed.dayOfMonth.wildcard && !parsed.dayOfWeek.wildcard
        ? domMatch || dowMatch
        : domMatch && dowMatch;
    if (!dayMatches) {
      candidate += Math.max(60_000, (24 - parts.hour) * 3_600_000 - parts.minute * 60_000);
      continue;
    }
    if (!parsed.hour.values.has(parts.hour)) {
      candidate += Math.max(60_000, (60 - parts.minute) * 60_000);
      continue;
    }
    if (parsed.minute.values.has(parts.minute)) {
      return candidate;
    }
    candidate += 60_000;
  }

  return null;
}

export interface GateCommandResult {
  readonly shouldTrigger: boolean;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

/**
 * Builds a minimal sanitized environment for `gateCommand` pre-checks so arbitrary shell
 * checks cannot accidentally read secret API keys or tokens from the main process env.
 */
export function buildSanitizedGateEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const defaultPath = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(os.homedir(), ".local", "bin"),
    "/usr/bin",
    "/bin",
  ].join(":");
  const env: NodeJS.ProcessEnv = {
    PATH: baseEnv.PATH ? `${defaultPath}:${baseEnv.PATH}` : defaultPath,
    HOME: baseEnv.HOME ?? os.homedir(),
    LANG: baseEnv.LANG ?? "en_US.UTF-8",
    TERM: "dumb",
    OPENAGENTS_ROUTINE_GATE: "1",
  };
  if (baseEnv.USER) env.USER = baseEnv.USER;
  if (baseEnv.TMPDIR) env.TMPDIR = baseEnv.TMPDIR;
  if (baseEnv.SHELL) env.SHELL = baseEnv.SHELL;
  return env;
}

/**
 * Executes a zero-token `gateCommand` pre-check locally.
 * Triggers the routine (`shouldTrigger: true`) only when exit code === 0 AND trimmed stdout is non-empty.
 */
export function runGateCommand(
  command: string,
  options?: {
    readonly cwd?: string;
    readonly timeoutMs?: number;
    readonly maxBufferBytes?: number;
    readonly env?: NodeJS.ProcessEnv;
  },
): Promise<GateCommandResult> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_GATE_TIMEOUT_MS;
  const maxBuffer = options?.maxBufferBytes ?? DEFAULT_GATE_MAX_BUFFER_BYTES;
  const env = options?.env ?? buildSanitizedGateEnv();

  return new Promise((resolve) => {
    execFile(
      "/bin/sh",
      ["-c", command],
      {
        cwd: options?.cwd,
        timeout: timeoutMs,
        maxBuffer,
        env,
        encoding: "utf8",
      },
      (err, stdout, stderr) => {
        const cleanStdout = (stdout ?? "").trim();
        const cleanStderr = (stderr ?? "").trim();
        if (!err) {
          resolve({
            shouldTrigger: cleanStdout.length > 0,
            exitCode: 0,
            stdout: cleanStdout,
            stderr: cleanStderr,
            timedOut: false,
          });
          return;
        }
        const execErr = err as NodeJS.ErrnoException & {
          killed?: boolean;
          signal?: NodeJS.Signals | null;
          code?: number | string;
        };
        const timedOut = Boolean(execErr.killed && execErr.signal === "SIGTERM");
        const exitCode = typeof execErr.code === "number" ? execErr.code : null;
        resolve({
          shouldTrigger: false,
          exitCode,
          stdout: cleanStdout,
          stderr: cleanStderr || execErr.message,
          timedOut,
        });
      },
    );
  });
}

export type RoutineTriggerReason = "schedule" | "resume-catchup" | "manual";

export interface RoutineExecutionContext {
  readonly triggerReason: RoutineTriggerReason;
  readonly gateOutput?: string;
}

export interface RoutineExecutionOutcome {
  readonly status: Exclude<RoutineRunStatus, "skipped-gate">;
  readonly threadId?: string;
  readonly summary?: string;
  readonly tokenCostUsd?: number;
}

export interface DesktopRoutineRunnerOptions {
  readonly db: DesktopSessionDb;
  readonly executeRoutine: (
    routine: RoutineRecord,
    context: RoutineExecutionContext,
  ) => Promise<RoutineExecutionOutcome>;
  readonly runGate?: typeof runGateCommand;
  readonly now?: () => number;
  readonly tickIntervalMs?: number;
  readonly gateTimeoutMs?: number;
  readonly catchUpWindowMs?: number;
  readonly onRunRecorded?: (run: RoutineRunRecord, routine: RoutineRecord) => void;
}

function isLocallyExecutable(routine: RoutineRecord): boolean {
  return routine.target.kind === "paired-desktop" || routine.target.kind === "auto-hybrid";
}

function resolveRoutineCwd(routine: RoutineRecord): string | undefined {
  if (routine.target.kind === "paired-desktop" && routine.target.cwd) {
    return routine.target.cwd;
  }
  return undefined;
}

export class DesktopRoutineRunner {
  readonly #db: DesktopSessionDb;
  readonly #executeRoutine: DesktopRoutineRunnerOptions["executeRoutine"];
  readonly #runGate: typeof runGateCommand;
  readonly #now: () => number;
  readonly #tickIntervalMs: number;
  readonly #gateTimeoutMs: number;
  readonly #catchUpWindowMs: number;
  readonly #onRunRecorded?: DesktopRoutineRunnerOptions["onRunRecorded"];
  readonly #inFlight = new Set<string>();
  #timer: NodeJS.Timeout | null = null;

  constructor(options: DesktopRoutineRunnerOptions) {
    this.#db = options.db;
    this.#executeRoutine = options.executeRoutine;
    this.#runGate = options.runGate ?? runGateCommand;
    this.#now = options.now ?? (() => Date.now());
    this.#tickIntervalMs = options.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
    this.#gateTimeoutMs = options.gateTimeoutMs ?? DEFAULT_GATE_TIMEOUT_MS;
    this.#catchUpWindowMs = options.catchUpWindowMs ?? DEFAULT_CATCHUP_WINDOW_MS;
    this.#onRunRecorded = options.onRunRecorded;
  }

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => {
      void this.tick();
    }, this.#tickIntervalMs);
    this.#timer.unref?.();
  }

  stop(): void {
    if (this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  isRunning(routineId: string): boolean {
    return this.#inFlight.has(routineId);
  }

  /**
   * Evaluates all enabled local routines and executes any whose `nextRunAt <= now`.
   * Routines missing a `nextRunAt` are initialized cleanly without firing immediately.
   */
  async tick(nowOverrideMs?: number): Promise<readonly RoutineRunRecord[]> {
    return this.#evaluateDueRoutines(nowOverrideMs ?? this.#now(), "schedule");
  }

  /**
   * Called on macOS/Linux sleep/wake (`powerMonitor.on("resume")`) to catch up any routines
   * whose scheduled time elapsed while the machine was asleep (within `catchUpWindowMs`).
   */
  async handleSystemResume(nowOverrideMs?: number): Promise<readonly RoutineRunRecord[]> {
    return this.#evaluateDueRoutines(nowOverrideMs ?? this.#now(), "resume-catchup");
  }

  /**
   * Immediately executes a routine by ID (e.g. from UI "Run now" or `POST /api/routines/:id/run`).
   */
  async runNow(
    routineId: string,
    options?: { readonly bypassGate?: boolean },
  ): Promise<RoutineRunRecord | null> {
    const routine = this.#db.getRoutine(routineId);
    if (!routine || routine.deletedAt) return null;
    if (this.#inFlight.has(routine.id)) return null;
    return this.#executeSingle(routine, this.#now(), "manual", Boolean(options?.bypassGate));
  }

  async #evaluateDueRoutines(
    nowMs: number,
    reason: "schedule" | "resume-catchup",
  ): Promise<readonly RoutineRunRecord[]> {
    const routines = this.#db.listRoutines();
    const due: RoutineRecord[] = [];

    for (const routine of routines) {
      if (!routine.enabled || routine.deletedAt || !isLocallyExecutable(routine)) {
        continue;
      }
      if (this.#inFlight.has(routine.id)) {
        continue;
      }

      if (typeof routine.nextRunAt !== "number") {
        // First-time schedule hydration: compute next future tick without spurious immediate fire.
        try {
          const nextRunAt = computeNextRunAt(routine.cronExpression, nowMs, routine.timezone);
          if (nextRunAt !== null) {
            this.#db.upsertRoutine({ ...routine, nextRunAt, updatedAt: nowMs });
          }
        } catch {
          // Invalid cron expression; skip without crashing scheduler.
        }
        continue;
      }

      if (routine.nextRunAt <= nowMs) {
        const overdueMs = nowMs - routine.nextRunAt;
        if (overdueMs > this.#catchUpWindowMs) {
          // Stale overdue schedule outside catch-up window: advance cleanly without firing.
          try {
            const nextRunAt = computeNextRunAt(routine.cronExpression, nowMs, routine.timezone);
            this.#db.upsertRoutine({ ...routine, nextRunAt: nextRunAt ?? undefined, updatedAt: nowMs });
          } catch {
            // Ignore malformed cron.
          }
          continue;
        }
        due.push(routine);
      }
    }

    const runs: RoutineRunRecord[] = [];
    for (const routine of due) {
      const run = await this.#executeSingle(routine, nowMs, reason, false);
      if (run) runs.push(run);
    }
    return runs;
  }

  async #executeSingle(
    routine: RoutineRecord,
    startedAt: number,
    triggerReason: RoutineTriggerReason,
    bypassGate: boolean,
  ): Promise<RoutineRunRecord | null> {
    if (this.#inFlight.has(routine.id)) return null;
    this.#inFlight.add(routine.id);

    const runId = `run_${crypto.randomUUID()}`;
    try {
      let gateOutput: string | undefined;

      if (routine.gateCommand && routine.gateCommand.trim() && !bypassGate) {
        const gate = await this.#runGate(routine.gateCommand, {
          cwd: resolveRoutineCwd(routine),
          timeoutMs: this.#gateTimeoutMs,
        });
        if (!gate.shouldTrigger) {
          const finishedAt = this.#now();
          const skippedRun: RoutineRunRecord = {
            id: runId,
            routineId: routine.id,
            startedAt,
            finishedAt,
            status: "skipped-gate",
            gateOutput: gate.stdout || undefined,
            summary: gate.timedOut
              ? "Gate command timed out (skipped at $0 token cost)."
              : "Gate command reported no changes (skipped at $0 token cost).",
            tokenCostUsd: 0,
          };
          this.#persistRunAndAdvance(routine, skippedRun, finishedAt);
          return skippedRun;
        }
        gateOutput = gate.stdout;
      }

      let outcome: RoutineExecutionOutcome;
      try {
        outcome = await this.#executeRoutine(routine, { triggerReason, gateOutput });
      } catch (err) {
        outcome = {
          status: "failed",
          summary: err instanceof Error ? err.message : "Routine execution failed",
        };
      }

      const finishedAt = this.#now();
      const completedRun: RoutineRunRecord = {
        id: runId,
        routineId: routine.id,
        startedAt,
        finishedAt,
        status: outcome.status,
        gateOutput,
        threadId: outcome.threadId,
        summary: outcome.summary,
        tokenCostUsd: outcome.tokenCostUsd,
      };
      this.#persistRunAndAdvance(routine, completedRun, finishedAt);
      return completedRun;
    } finally {
      this.#inFlight.delete(routine.id);
    }
  }

  #persistRunAndAdvance(
    routine: RoutineRecord,
    run: RoutineRunRecord,
    finishedAt: number,
  ): void {
    this.#db.recordRoutineRun(run);
    let nextRunAt = routine.nextRunAt;
    try {
      const computed = computeNextRunAt(routine.cronExpression, finishedAt, routine.timezone);
      nextRunAt = computed ?? undefined;
    } catch {
      // Preserve previous nextRunAt if expression is malformed.
    }
    const updatedRoutine: RoutineRecord = {
      ...routine,
      lastRunAt: finishedAt,
      lastRunStatus: run.status,
      nextRunAt,
      updatedAt: finishedAt,
    };
    this.#db.upsertRoutine(updatedRoutine);
    this.#onRunRecorded?.(run, updatedRoutine);
  }
}
