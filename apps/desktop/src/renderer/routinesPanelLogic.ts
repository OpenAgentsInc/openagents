import type { RoutineExecutionTarget, RoutineRunStatus } from "@openagentsinc/app-contracts";

export type DisplayRoutineStatus = RoutineRunStatus | "completed" | "running";

export interface FormattedRoutineStatus {
  readonly label: string;
  readonly tone: "ok" | "muted" | "error" | "active" | "warn";
}

export type RoutineTargetKind = RoutineExecutionTarget["kind"];

export interface NewRoutineFormInput {
  readonly title: string;
  readonly cronExpression: string;
  readonly prompt: string;
  readonly gateCommand?: string;
  readonly targetKind: RoutineTargetKind;
  readonly timezone?: string;
}

export type NewRoutineValidationResult =
  | {
      readonly ok: true;
      readonly value: {
        readonly title: string;
        readonly cronExpression: string;
        readonly prompt: string;
        readonly gateCommand?: string;
        readonly target: RoutineExecutionTarget;
        readonly timezone: string;
      };
    }
  | { readonly ok: false; readonly error: string };

const CRON_BOUNDS: readonly (readonly [number, number])[] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];

function isValidCronField(raw: string, min: number, max: number): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  for (const part of trimmed.split(",")) {
    const token = part.trim();
    if (!token) return false;
    const segments = token.split("/");
    if (segments.length > 2 || !segments[0]) return false;
    const [rangePart, stepPart] = segments;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart)) return false;
      const step = Number.parseInt(stepPart, 10);
      if (!Number.isInteger(step) || step <= 0) return false;
    }
    if (rangePart === "*") continue;
    if (rangePart.includes("-")) {
      const bounds = rangePart.split("-");
      if (bounds.length !== 2 || !/^\d+$/.test(bounds[0]!) || !/^\d+$/.test(bounds[1]!)) {
        return false;
      }
      const start = Number.parseInt(bounds[0]!, 10);
      const end = Number.parseInt(bounds[1]!, 10);
      if (start < min || end > max || start > end) return false;
    } else {
      if (!/^\d+$/.test(rangePart)) return false;
      const val = Number.parseInt(rangePart, 10);
      if (val < min || val > max) return false;
    }
  }
  return true;
}

export function formatRoutineStatus(
  status: DisplayRoutineStatus | undefined,
): FormattedRoutineStatus {
  switch (status) {
    case "succeeded":
    case "completed":
      return { label: "Completed", tone: "ok" };
    case "skipped-gate":
      return { label: "Skipped ($0 gate)", tone: "muted" };
    case "failed":
      return { label: "Failed", tone: "error" };
    case "running":
      return { label: "Running…", tone: "active" };
    case "awaiting-approval":
      return { label: "Awaiting decision", tone: "warn" };
    default:
      return { label: "Idle", tone: "muted" };
  }
}

export function formatRoutineSchedule(cronExpression: string, timezone?: string): string {
  const cron = cronExpression.trim();
  const tz = timezone?.trim();
  return tz ? `${cron} · ${tz}` : cron;
}

export function formatRoutineNextRun(
  nextRunAt: number | undefined,
  enabled: boolean,
  nowMs: number = Date.now(),
): string {
  if (!enabled) return "Paused";
  if (typeof nextRunAt !== "number" || !Number.isFinite(nextRunAt)) return "Unscheduled";
  const deltaMs = nextRunAt - nowMs;
  if (deltaMs <= 0) return "Due now";
  const mins = Math.ceil(deltaMs / 60_000);
  if (mins < 60) return `In ${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    const remMins = mins % 60;
    return remMins > 0 ? `In ${hours}h ${remMins}m` : `In ${hours}h`;
  }
  return new Date(nextRunAt).toLocaleString(undefined, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function formatRunDuration(startedAt: number, finishedAt?: number): string {
  if (typeof finishedAt !== "number" || !Number.isFinite(finishedAt)) return "running";
  const ms = Math.max(0, finishedAt - startedAt);
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const mins = Math.floor(ms / 60_000);
  const secs = Math.round((ms % 60_000) / 1000);
  return `${mins}m ${secs}s`;
}

export function formatTargetLabel(target: RoutineExecutionTarget): string {
  switch (target.kind) {
    case "auto-hybrid":
      return "Auto";
    case "paired-desktop":
      return "Local Mac";
    case "cloud-eve":
      return "Cloud";
  }
}

export function validateNewRoutineForm(input: NewRoutineFormInput): NewRoutineValidationResult {
  const title = input.title.trim();
  if (!title) return { ok: false, error: "Routine name is required." };
  if (title.length > 200) {
    return { ok: false, error: "Routine name must be 200 characters or fewer." };
  }

  const cronExpression = input.cronExpression.trim();
  const fields = cronExpression.split(/\s+/);
  if (fields.length !== 5) {
    return { ok: false, error: "Cron schedule must have 5 fields (e.g. 0 8 * * 1-5)." };
  }
  for (let i = 0; i < 5; i += 1) {
    const [min, max] = CRON_BOUNDS[i]!;
    if (!isValidCronField(fields[i]!, min, max)) {
      return { ok: false, error: `Invalid cron field "${fields[i]}".` };
    }
  }

  const prompt = input.prompt.trim();
  if (!prompt) return { ok: false, error: "Prompt is required." };

  let target: RoutineExecutionTarget;
  if (input.targetKind === "auto-hybrid") {
    target = { kind: "auto-hybrid" };
  } else if (input.targetKind === "paired-desktop") {
    target = { kind: "paired-desktop" };
  } else if (input.targetKind === "cloud-eve") {
    target = { kind: "cloud-eve" };
  } else {
    return { ok: false, error: "Invalid execution target." };
  }

  const gateCommand = input.gateCommand?.trim() || undefined;
  let timezone = input.timezone?.trim() || "";
  if (!timezone) {
    try {
      timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      timezone = "UTC";
    }
  }

  return {
    ok: true,
    value: { title, cronExpression: fields.join(" "), prompt, gateCommand, target, timezone },
  };
}
