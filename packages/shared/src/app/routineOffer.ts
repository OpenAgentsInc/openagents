import type { RoutineExecutionTarget, RoutineRecord } from "@openagentsinc/app-contracts";
import { detectSecrets } from "./secretMasking.ts";

/**
 * Inline 1-Tap Routine Offer Directive Parser & Builder (`RoutineOffer`).
 *
 * Pure TypeScript, zero React/DOM/Electron/Nitro imports — shared across
 * OpenAgents Desktop and OpenAgents Mobile so Autopilot can propose
 * repeatable workflows as inline 1-tap cards (` ```openagents-routine-offer `).
 */

export const ROUTINE_OFFER_BLOCK_LANG = "openagents-routine-offer";

export const MAX_ROUTINE_OFFER_NAME_LENGTH = 120;
export const MAX_ROUTINE_OFFER_PROMPT_LENGTH = 4_000;
export const MAX_ROUTINE_OFFER_GATE_COMMAND_LENGTH = 500;
export const MAX_ROUTINE_OFFER_DESCRIPTION_LENGTH = 400;
export const MAX_ROUTINE_OFFER_TIMEZONE_LENGTH = 64;

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;
const MULTILINE_CONTROL_CHARS_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const COLLAPSE_WHITESPACE_RE = /\s+/g;
const TIMEZONE_RE = /^[A-Za-z0-9_/+:-]{1,64}$/;

const CRON_BOUNDS: readonly (readonly [number, number])[] = [
  [0, 59], // minute
  [0, 23], // hour
  [1, 31], // day of month
  [1, 12], // month
  [0, 7], // day of week (0 and 7 both Sunday)
];

export interface RoutineOfferDirective {
  readonly name: string;
  readonly cron: string;
  readonly prompt: string;
  readonly gateCommand?: string;
  readonly description?: string;
  readonly timezone?: string;
  readonly target?: RoutineExecutionTarget;
}

export interface BuildRoutineFromOfferOptions {
  readonly id?: string;
  readonly timezone?: string;
  readonly nowMs?: number;
}

/**
 * Checks whether a Markdown fenced code block language tag targets the
 * structured `openagents-routine-offer` directive.
 */
export function isRoutineOfferFenceLanguage(language: string): boolean {
  return language.trim().toLowerCase() === ROUTINE_OFFER_BLOCK_LANG;
}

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
      if (
        bounds.length !== 2 ||
        !/^\d+$/.test(bounds[0]!) ||
        !/^\d+$/.test(bounds[1]!)
      ) {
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

/**
 * Strictly validates a standard 5-field cron expression (`min hour dom month dow`).
 */
export function isValidFiveFieldCron(cron: unknown): cron is string {
  if (typeof cron !== "string") return false;
  const trimmed = cron.trim();
  if (!trimmed || trimmed.length > 120) return false;
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) return false;
  for (let i = 0; i < 5; i += 1) {
    const [min, max] = CRON_BOUNDS[i]!;
    if (!isValidCronField(fields[i]!, min, max)) {
      return false;
    }
  }
  return true;
}

function normalizeSingleLine(raw: unknown, maxLength: number): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .replace(CONTROL_CHARS_RE, " ")
    .replace(COLLAPSE_WHITESPACE_RE, " ")
    .trim();
  if (!cleaned || cleaned.length > maxLength) return null;
  return cleaned;
}

function normalizeOptionalTarget(
  raw: unknown,
):
  | { readonly ok: true; readonly target?: RoutineExecutionTarget | undefined }
  | { readonly ok: false } {
  if (raw === undefined || raw === null) {
    return { ok: true };
  }
  const kind =
    typeof raw === "string"
      ? raw.trim()
      : typeof raw === "object" && !Array.isArray(raw) && typeof (raw as { kind?: unknown }).kind === "string"
        ? ((raw as { kind: string }).kind).trim()
        : "";
  if (kind === "paired-desktop") return { ok: true, target: { kind: "paired-desktop" } };
  if (kind === "cloud-eve") return { ok: true, target: { kind: "cloud-eve" } };
  if (kind === "auto-hybrid") return { ok: true, target: { kind: "auto-hybrid" } };
  return { ok: false };
}

/**
 * Parses the JSON body of an ` ```openagents-routine-offer ` fenced block.
 * Returns `null` if the JSON is malformed, fails 5-field cron or safe bounds validation,
 * or contains any embedded secret detected by `detectSecrets`.
 */
export function parseRoutineOfferBlock(raw: string): RoutineOfferDirective | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 16_384) return null;

  // Reject any embedded secret in the raw payload up front.
  if (detectSecrets(trimmed).length > 0) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  const record = parsed as Record<string, unknown>;

  const name = normalizeSingleLine(record.name, MAX_ROUTINE_OFFER_NAME_LENGTH);
  if (!name) return null;

  if (!isValidFiveFieldCron(record.cron)) return null;
  const cron = record.cron.trim().replace(COLLAPSE_WHITESPACE_RE, " ");

  if (typeof record.prompt !== "string") return null;
  if (MULTILINE_CONTROL_CHARS_RE.test(record.prompt)) return null;
  const prompt = record.prompt.trim();
  if (!prompt || prompt.length > MAX_ROUTINE_OFFER_PROMPT_LENGTH) return null;

  let gateCommand: string | undefined;
  if (record.gateCommand !== undefined && record.gateCommand !== null) {
    if (typeof record.gateCommand !== "string") return null;
    if (/[\r\n\u0000-\u001f\u007f]/.test(record.gateCommand)) return null;
    const trimmedGate = record.gateCommand.trim();
    if (trimmedGate.length > MAX_ROUTINE_OFFER_GATE_COMMAND_LENGTH) return null;
    if (trimmedGate) gateCommand = trimmedGate;
  }

  let description: string | undefined;
  if (record.description !== undefined && record.description !== null) {
    if (typeof record.description !== "string") return null;
    const cleanedDesc = record.description
      .replace(CONTROL_CHARS_RE, " ")
      .replace(COLLAPSE_WHITESPACE_RE, " ")
      .trim();
    if (cleanedDesc.length > MAX_ROUTINE_OFFER_DESCRIPTION_LENGTH) return null;
    if (cleanedDesc) description = cleanedDesc;
  }

  let timezone: string | undefined;
  if (record.timezone !== undefined && record.timezone !== null) {
    if (typeof record.timezone !== "string") return null;
    const trimmedTz = record.timezone.trim();
    if (trimmedTz) {
      if (
        trimmedTz.length > MAX_ROUTINE_OFFER_TIMEZONE_LENGTH ||
        !TIMEZONE_RE.test(trimmedTz)
      ) {
        return null;
      }
      timezone = trimmedTz;
    }
  }

  const targetResult = normalizeOptionalTarget(record.target);
  if (!targetResult.ok) return null;

  // Re-check decoded fields so JSON-escaped secrets (e.g. \u0073k-ant-...) are also rejected.
  const fieldsToScan = [name, prompt, gateCommand ?? "", description ?? ""];
  for (const field of fieldsToScan) {
    if (field && detectSecrets(field).length > 0) {
      return null;
    }
  }

  return {
    name,
    cron,
    prompt,
    ...(gateCommand ? { gateCommand } : {}),
    ...(description ? { description } : {}),
    ...(timezone ? { timezone } : {}),
    ...(targetResult.target ? { target: targetResult.target } : {}),
  };
}

function resolveDefaultTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && tz.trim().length > 0 ? tz.trim() : "UTC";
  } catch {
    return "UTC";
  }
}

function buildDeterministicOfferId(offer: RoutineOfferDirective): string {
  const slug = offer.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
  const seed = `${offer.name}|${offer.cron}|${offer.prompt}|${offer.gateCommand ?? ""}`;
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const suffix = (hash >>> 0).toString(36).slice(0, 6);
  return `routine-offer-${slug || "task"}-${suffix}`;
}

/**
 * Converts a validated `RoutineOfferDirective` into a ready-to-persist `RoutineRecord`
 * suitable for `window.openAgentsDesktop.upsertRoutine(...)`.
 */
export function buildRoutineRecordFromOffer(
  offer: RoutineOfferDirective,
  options: BuildRoutineFromOfferOptions = {},
): RoutineRecord {
  const timezone =
    options.timezone?.trim() || offer.timezone?.trim() || resolveDefaultTimezone();
  const nowMs = options.nowMs ?? Date.now();
  return {
    id: options.id?.trim() || buildDeterministicOfferId(offer),
    title: offer.name,
    target: offer.target ? { ...offer.target } : { kind: "paired-desktop" },
    cronExpression: offer.cron,
    timezone,
    prompt: offer.prompt,
    ...(offer.gateCommand ? { gateCommand: offer.gateCommand } : {}),
    enabled: true,
    approvalPolicy: "auto",
    updatedAt: nowMs,
  };
}
