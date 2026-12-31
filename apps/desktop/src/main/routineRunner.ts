import { execFile } from "node:child_process";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import type {
  RoutineRecord,
  RoutineRunRecord,
  RoutineRunStatus,
} from "@openagentsinc/app-contracts";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import type { DesktopSessionDb } from "./sessionDb.ts";

/**
 * Local Cron & Zero-Token `gateCommand` Routine Runner for OpenAgents Desktop
 * backed by Effect `4.2.0` (`Schedule`, `Scope`, `Semaphore`, typed `Data.TaggedError`).
 *
 * Evaluates enabled local (`paired-desktop` / `auto-hybrid`) routines on a 30-second
 * `Schedule.spaced` loop plus sleep/wake catch-up (`handleSystemResume`). When a routine
 * defines a `gateCommand`, the pre-check runs locally in a sanitized environment with a
 * strict timeout; if it exits non-zero or produces empty stdout, the run is recorded as
 * `skipped-gate` at zero LLM cost.
 */

export const DEFAULT_TICK_INTERVAL_MS = 30_000;
export const DEFAULT_GATE_TIMEOUT_MS = 15_000;
export const DEFAULT_GATE_MAX_BUFFER_BYTES = 256 * 1024;
export const DEFAULT_CATCHUP_WINDOW_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_EXECUTION_TIMEOUT_MS = 10 * 60 * 1000;
export const DEFAULT_MAX_CONCURRENT_ROUTINES = 3;

export class CronParseError extends Data.TaggedError("CronParseError")<{
  readonly expression: string;
  readonly reason: string;
}> {
  override get message(): string {
    return this.reason;
  }
}

export class RoutineExecutionError extends Data.TaggedError("RoutineExecutionError")<{
  readonly routineId: string;
  readonly reason: string;
  readonly cause?: unknown;
}> {
  override get message(): string {
    return this.reason;
  }
}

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
  expression: string,
  normalizeValue?: (n: number) => number,
): ParsedCronField {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new CronParseError({ expression, reason: "Empty cron field" });
  }
  const wildcard = trimmed === "*";
  const values = new Set<number>();

  for (const part of trimmed.split(",")) {
    const token = part.trim();
    if (!token) {
      throw new CronParseError({ expression, reason: `Invalid cron segment in "${raw}"` });
    }

    const [rangePart, stepPart, extra] = token.split("/");
    if (extra !== undefined || !rangePart) {
      throw new CronParseError({ expression, reason: `Invalid cron step syntax "${token}"` });
    }

    const step = stepPart !== undefined ? Number.parseInt(stepPart, 10) : 1;
    if (
      !Number.isInteger(step) ||
      step <= 0 ||
      (stepPart !== undefined && !/^\d+$/.test(stepPart))
    ) {
      throw new CronParseError({ expression, reason: `Invalid cron step "${stepPart}"` });
    }

    let start: number;
    let end: number;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const [sRaw, eRaw, extraDash] = rangePart.split("-");
      if (
        extraDash !== undefined ||
        !sRaw ||
        !eRaw ||
        !/^\d+$/.test(sRaw) ||
        !/^\d+$/.test(eRaw)
      ) {
        throw new CronParseError({ expression, reason: `Invalid cron range "${rangePart}"` });
      }
      start = Number.parseInt(sRaw, 10);
      end = Number.parseInt(eRaw, 10);
      if (start < min || end > max || start > end) {
        throw new CronParseError({
          expression,
          reason: `Cron range "${rangePart}" out of bounds [${min}, ${max}]`,
        });
      }
    } else {
      if (!/^\d+$/.test(rangePart)) {
        throw new CronParseError({ expression, reason: `Invalid cron value "${rangePart}"` });
      }
      start = Number.parseInt(rangePart, 10);
      end = stepPart !== undefined ? max : start;
      if (start < min || start > max) {
        throw new CronParseError({
          expression,
          reason: `Cron value "${rangePart}" out of bounds [${min}, ${max}]`,
        });
      }
    }

    for (let v = start; v <= end; v += step) {
      values.add(normalizeValue ? normalizeValue(v) : v);
    }
  }

  if (values.size === 0) {
    throw new CronParseError({ expression, reason: `Cron field "${raw}" matched no values` });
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
    throw new CronParseError({
      expression,
      reason: `Expected 5-field cron expression, got ${parts.length} fields: "${expression}"`,
    });
  }
  return {
    minute: parseCronField(parts[0]!, 0, 59, expression),
    hour: parseCronField(parts[1]!, 0, 23, expression),
    dayOfMonth: parseCronField(parts[2]!, 1, 31, expression),
    month: parseCronField(parts[3]!, 1, 12, expression),
    dayOfWeek: parseCronField(parts[4]!, 0, 7, expression, (n) => (n === 7 ? 0 : n)),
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
  let candidate = Math.floor(afterMs / 60_000) * 60_000 + 60_000;
  const maxMs = candidate + 366 * 24 * 60 * 60 * 1000;

  while (candidate <= maxMs) {
    const parts = getZonedParts(candidate, timezone);
    if (!parsed.month.values.has(parts.month)) {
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

export interface RunGateCommandOptions {
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly maxBufferBytes?: number;
  readonly env?: NodeJS.ProcessEnv;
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
 * Effect-native zero-token `gateCommand` pre-check with fiber-interruptible process cleanup
 * and strict Effect `timeoutOption` enforcement.
 */
export function runGateCommandEffect(
  command: string,
  options?: RunGateCommandOptions,
): Effect.Effect<GateCommandResult> {
  const timeoutMs = Math.max(1, options?.timeoutMs ?? DEFAULT_GATE_TIMEOUT_MS);
  const maxBuffer = options?.maxBufferBytes ?? DEFAULT_GATE_MAX_BUFFER_BYTES;
  const env = options?.env ?? buildSanitizedGateEnv();

  const execEffect = Effect.callback<GateCommandResult>((resume) => {
    const child = execFile(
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
          resume(
            Effect.succeed({
              shouldTrigger: cleanStdout.length > 0,
              exitCode: 0,
              stdout: cleanStdout,
              stderr: cleanStderr,
              timedOut: false,
            }),
          );
          return;
        }
        const execErr = err as NodeJS.ErrnoException & {
          killed?: boolean;
          signal?: NodeJS.Signals | null;
          code?: number | string;
        };
        const timedOut = Boolean(execErr.killed && execErr.signal === "SIGTERM");
        const exitCode = typeof execErr.code === "number" ? execErr.code : null;
        resume(
          Effect.succeed({
            shouldTrigger: false,
            exitCode,
            stdout: cleanStdout,
            stderr: cleanStderr || execErr.message,
            timedOut,
          }),
        );
      },
    );
    return Effect.sync(() => {
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore already exited child.
      }
    });
  });

  return execEffect.pipe(
    Effect.timeoutOption(Duration.millis(timeoutMs + 250)),
    Effect.map((opt) =>
      Option.isSome(opt)
        ? opt.value
        : {
            shouldTrigger: false,
            exitCode: null,
            stdout: "",
            stderr: `Gate command timed out after ${timeoutMs}ms`,
            timedOut: true,
          },
    ),
  );
}

/**
 * Executes a zero-token `gateCommand` pre-check locally.
 * Triggers the routine (`shouldTrigger: true`) only when exit code === 0 AND trimmed stdout is non-empty.
 */
export function runGateCommand(
  command: string,
  options?: RunGateCommandOptions,
): Promise<GateCommandResult> {
  return Effect.runPromise(runGateCommandEffect(command, options));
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
  readonly executeRoutineEffect?: (
    routine: RoutineRecord,
    context: RoutineExecutionContext,
  ) => Effect.Effect<RoutineExecutionOutcome, RoutineExecutionError>;
  readonly runGate?: typeof runGateCommand;
  readonly runGateEffect?: typeof runGateCommandEffect;
  readonly now?: () => number;
  readonly tickIntervalMs?: number;
  readonly gateTimeoutMs?: number;
  readonly executionTimeoutMs?: number;
  readonly maxConcurrentRoutines?: number;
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
  readonly #executeRoutineEffect: (
    routine: RoutineRecord,
    context: RoutineExecutionContext,
  ) => Effect.Effect<RoutineExecutionOutcome, RoutineExecutionError>;
  readonly #runGateEffect: (
    command: string,
    options?: RunGateCommandOptions,
  ) => Effect.Effect<GateCommandResult>;
  readonly #now: () => number;
  readonly #tickIntervalMs: number;
  readonly #gateTimeoutMs: number;
  readonly #executionTimeoutMs: number;
  readonly #maxConcurrentRoutines: number;
  readonly #catchUpWindowMs: number;
  readonly #onRunRecorded?: DesktopRoutineRunnerOptions["onRunRecorded"];
  readonly #inFlight = new Set<string>();
  readonly #routineLocks = new Map<string, Semaphore.Semaphore>();
  readonly #runtime = ManagedRuntime.make(Layer.empty);
  #schedulerScope: Scope.Closeable | null = null;

  constructor(options: DesktopRoutineRunnerOptions) {
    this.#db = options.db;
    this.#executeRoutineEffect =
      options.executeRoutineEffect ??
      ((routine, context) =>
        Effect.tryPromise({
          try: () => options.executeRoutine(routine, context),
          catch: (cause) =>
            new RoutineExecutionError({
              routineId: routine.id,
              reason: cause instanceof Error ? cause.message : "Routine execution failed",
              cause,
            }),
        }));
    this.#runGateEffect =
      options.runGateEffect ??
      (options.runGate
        ? (cmd, opts) =>
            Effect.promise(() => options.runGate!(cmd, opts))
        : runGateCommandEffect);
    this.#now = options.now ?? (() => Date.now());
    this.#tickIntervalMs = Math.max(10, options.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS);
    this.#gateTimeoutMs = options.gateTimeoutMs ?? DEFAULT_GATE_TIMEOUT_MS;
    this.#executionTimeoutMs = Math.max(1, options.executionTimeoutMs ?? DEFAULT_EXECUTION_TIMEOUT_MS);
    this.#maxConcurrentRoutines = Math.max(
      1,
      Math.floor(options.maxConcurrentRoutines ?? DEFAULT_MAX_CONCURRENT_ROUTINES),
    );
    this.#catchUpWindowMs = options.catchUpWindowMs ?? DEFAULT_CATCHUP_WINDOW_MS;
    this.#onRunRecorded = options.onRunRecorded;
  }

  #getLock(routineId: string): Semaphore.Semaphore {
    let lock = this.#routineLocks.get(routineId);
    if (!lock) {
      lock = Semaphore.makeUnsafe(1);
      this.#routineLocks.set(routineId, lock);
    }
    return lock;
  }

  /**
   * Starts the periodic cron evaluation fiber managed by an Effect `Scope` and `Schedule.spaced`.
   */
  startEffect(): Effect.Effect<void, never, Scope.Scope> {
    const loop = Effect.sleep(Duration.millis(this.#tickIntervalMs)).pipe(
      Effect.andThen(this.tickEffect().pipe(Effect.asVoid)),
      Effect.repeat(Schedule.forever),
      Effect.asVoid,
    );
    return Effect.forkScoped(loop).pipe(Effect.asVoid);
  }

  start(): void {
    if (this.#schedulerScope) return;
    this.recoverInterruptedRuns();
    const scope = Scope.makeUnsafe();
    this.#schedulerScope = scope;
    this.#runtime.runFork(this.startEffect().pipe(Scope.provide(scope)));
  }

  recoverInterruptedRuns(nowOverrideMs?: number): readonly RoutineRunRecord[] {
    return this.#db.recoverInterruptedRoutineRuns(nowOverrideMs ?? this.#now());
  }

  stop(): void {
    const scope = this.#schedulerScope;
    this.#schedulerScope = null;
    if (scope) {
      this.#runtime.runFork(Scope.close(scope, Exit.void));
    }
  }

  isRunning(routineId: string): boolean {
    return this.#inFlight.has(routineId);
  }

  tickEffect(nowOverrideMs?: number): Effect.Effect<readonly RoutineRunRecord[]> {
    return Effect.suspend(() =>
      this.#evaluateDueRoutinesEffect(nowOverrideMs ?? this.#now(), "schedule"),
    );
  }

  /**
   * Evaluates all enabled local routines and executes any whose `nextRunAt <= now`.
   * Routines missing a `nextRunAt` are initialized cleanly without firing immediately.
   */
  async tick(nowOverrideMs?: number): Promise<readonly RoutineRunRecord[]> {
    return this.#runtime.runPromise(this.tickEffect(nowOverrideMs));
  }

  handleSystemResumeEffect(nowOverrideMs?: number): Effect.Effect<readonly RoutineRunRecord[]> {
    return Effect.suspend(() =>
      this.#evaluateDueRoutinesEffect(nowOverrideMs ?? this.#now(), "resume-catchup"),
    );
  }

  /**
   * Called on macOS/Linux sleep/wake (`powerMonitor.on("resume")`) to catch up any routines
   * whose scheduled time elapsed while the machine was asleep (within `catchUpWindowMs`).
   */
  async handleSystemResume(nowOverrideMs?: number): Promise<readonly RoutineRunRecord[]> {
    return this.#runtime.runPromise(this.handleSystemResumeEffect(nowOverrideMs));
  }

  runNowEffect(
    routineId: string,
    options?: { readonly bypassGate?: boolean },
  ): Effect.Effect<RoutineRunRecord | null> {
    return Effect.suspend(() => {
      const routine = this.#db.getRoutine(routineId);
      if (!routine || routine.deletedAt) return Effect.succeed(null);
      if (this.#inFlight.has(routine.id)) return Effect.succeed(null);
      return this.#executeSingleEffect(
        routine,
        this.#now(),
        "manual",
        Boolean(options?.bypassGate),
      );
    });
  }

  /**
   * Immediately executes a routine by ID (e.g. from UI "Run now" or `POST /api/routines/:id/run`).
   */
  runNow(
    routineId: string,
    options?: { readonly bypassGate?: boolean },
  ): Promise<RoutineRunRecord | null> {
    const routine = this.#db.getRoutine(routineId);
    if (!routine || routine.deletedAt) return Promise.resolve(null);
    if (this.#inFlight.has(routine.id)) return Promise.resolve(null);
    // Reserve in-flight synchronously before returning Promise so immediate `isRunning()` checks see true.
    this.#inFlight.add(routine.id);
    return this.#runtime.runPromise(
      this.#executeSingleEffect(
        routine,
        this.#now(),
        "manual",
        Boolean(options?.bypassGate),
        true,
      ),
    );
  }

  #evaluateDueRoutinesEffect(
    nowMs: number,
    reason: "schedule" | "resume-catchup",
  ): Effect.Effect<readonly RoutineRunRecord[]> {
    const self = this;
    return Effect.gen(function* () {
      const routines = self.#db.listRoutines();
      const due: RoutineRecord[] = [];

      for (const routine of routines) {
        if (!routine.enabled || routine.deletedAt || !isLocallyExecutable(routine)) {
          continue;
        }
        if (self.#inFlight.has(routine.id)) {
          continue;
        }

        if (typeof routine.nextRunAt !== "number") {
          try {
            const nextRunAt = computeNextRunAt(routine.cronExpression, nowMs, routine.timezone);
            if (nextRunAt !== null) {
              self.#db.upsertRoutine({ ...routine, nextRunAt, updatedAt: nowMs });
            }
          } catch {
            // Invalid cron expression; skip without crashing scheduler.
          }
          continue;
        }

        if (routine.nextRunAt <= nowMs) {
          const overdueMs = nowMs - routine.nextRunAt;
          if (overdueMs > self.#catchUpWindowMs) {
            try {
              const nextRunAt = computeNextRunAt(routine.cronExpression, nowMs, routine.timezone);
              self.#db.upsertRoutine({
                ...routine,
                nextRunAt: nextRunAt ?? undefined,
                updatedAt: nowMs,
              });
            } catch {
              // Ignore malformed cron.
            }
            continue;
          }
          due.push(routine);
        }
      }

      const settled = yield* Effect.forEach(
        due,
        (routine) => self.#executeSingleEffect(routine, nowMs, reason, false),
        { concurrency: self.#maxConcurrentRoutines },
      );
      return settled.filter((run): run is RoutineRunRecord => run !== null);
    });
  }

  #executeSingleEffect(
    routine: RoutineRecord,
    startedAt: number,
    triggerReason: RoutineTriggerReason,
    bypassGate: boolean,
    alreadyReserved = false,
  ): Effect.Effect<RoutineRunRecord | null> {
    const self = this;
    const lock = this.#getLock(routine.id);

    const body = Effect.gen(function* () {
      const runId = `run_${crypto.randomUUID()}`;
      let gateOutput: string | undefined;

      if (routine.gateCommand && routine.gateCommand.trim() && !bypassGate) {
        const gate = yield* self.#runGateEffect(routine.gateCommand, {
          cwd: resolveRoutineCwd(routine),
          timeoutMs: self.#gateTimeoutMs,
        });
        if (!gate.shouldTrigger) {
          const finishedAt = self.#now();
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
          self.#persistRunAndAdvance(routine, skippedRun, finishedAt);
          return skippedRun;
        }
        gateOutput = gate.stdout;
      }

      self.#db.recordInFlightRoutineRun(runId, routine.id, startedAt);
      const outcome = yield* self
        .#executeRoutineEffect(routine, { triggerReason, gateOutput })
        .pipe(
          Effect.timeoutOption(Duration.millis(self.#executionTimeoutMs)),
          Effect.map((opt) =>
            Option.isSome(opt)
              ? opt.value
              : {
                  status: "failed" as const,
                  summary: `Routine execution timed out after ${self.#executionTimeoutMs}ms.`,
                },
          ),
          Effect.catchTag("RoutineExecutionError", (err) =>
            Effect.succeed<RoutineExecutionOutcome>({
              status: "failed",
              summary: err.reason || "Routine execution failed",
            }),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              self.#db.clearInFlightRoutineRun(runId);
            }),
          ),
        );

      const finishedAt = self.#now();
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
      self.#persistRunAndAdvance(routine, completedRun, finishedAt);
      return completedRun;
    });

    return Effect.suspend(() => {
      if (!alreadyReserved) {
        if (self.#inFlight.has(routine.id)) {
          return Effect.succeed<RoutineRunRecord | null>(null);
        }
        self.#inFlight.add(routine.id);
      }
      return lock
        .withPermits(1)(body)
        .pipe(
          Effect.ensuring(
            Effect.sync(() => {
              self.#inFlight.delete(routine.id);
            }),
          ),
        );
    });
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

/**
 * Scope-managed constructor for `DesktopRoutineRunner` that automatically starts its
 * `Schedule.spaced` loop and guarantees leak-free shutdown when the `Scope` closes.
 */
export function makeRoutineRunnerScoped(
  options: DesktopRoutineRunnerOptions,
): Effect.Effect<DesktopRoutineRunner, never, Scope.Scope> {
  return Effect.acquireRelease(
    Effect.sync(() => new DesktopRoutineRunner(options)),
    (runner) =>
      Effect.sync(() => {
        runner.stop();
      }),
  ).pipe(Effect.tap((runner) => runner.startEffect()));
}
