import { execFile } from "node:child_process";

/**
 * Autopilot Ambient Presence, Quiet-Hours & Screen-Share Notification Guardrail.
 *
 * Evaluates local presence (screen-sharing, active call/mic, quiet hours, idle/away)
 * using pluggable, strictly timeout-bounded macOS probes with crash-safe fallback to
 * `"at-desk"`, and gates proactive Autopilot notifications via a bounded, deduplicated
 * deferred queue with privacy-safe body masking during screen-sharing.
 */

export const DEFAULT_QUIET_HOURS_START = "22:00";
export const DEFAULT_QUIET_HOURS_END = "07:30";
export const DEFAULT_AWAY_THRESHOLD_SECONDS = 300;
export const DEFAULT_PROBE_TIMEOUT_MS = 1200;
export const DEFAULT_MAX_DEFERRED_NOTIFICATIONS = 50;
export const MASKED_NOTIFICATION_BODY = "Hidden while sharing screen";

export type AutopilotPresenceState =
  | "at-desk"
  | "in-call"
  | "screen-sharing"
  | "quiet-hours"
  | "away";

export interface AutopilotPresenceSnapshot {
  readonly state: AutopilotPresenceState;
  readonly allowProactiveNotification: boolean;
  readonly suppressVisualPreview: boolean;
  readonly reason?: string;
  readonly checkedAt: string;
}

export interface AutopilotQuietHoursConfig {
  readonly enabled?: boolean;
  readonly startHHMM: string;
  readonly endHHMM: string;
  readonly timezone?: string;
}

export interface AutopilotPresenceProbes {
  readonly detectInCall?: (timeoutMs: number) => Promise<boolean>;
  readonly detectScreenSharing?: (timeoutMs: number) => Promise<boolean>;
  readonly getIdleSeconds?: (timeoutMs: number) => Promise<number | null>;
}

export interface EvaluateAutopilotPresenceOptions {
  readonly now?: Date | number;
  readonly platform?: NodeJS.Platform;
  readonly quietHours?: AutopilotQuietHoursConfig | null;
  readonly maskNotificationsDuringScreenShare?: boolean;
  readonly awayThresholdSeconds?: number;
  readonly probeTimeoutMs?: number;
  readonly probes?: AutopilotPresenceProbes;
}

export type AutopilotNotificationUrgency = "urgent" | "normal";

export interface AutopilotNotification {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly urgency: AutopilotNotificationUrgency;
  readonly routineId?: string;
  readonly createdAt?: string;
}

export interface AutopilotNotificationGateOptions {
  readonly maxQueueSize?: number;
  readonly maskedBody?: string;
}

export interface AutopilotNotificationDecision {
  readonly action: "deliver" | "defer";
  readonly notification: AutopilotNotification;
  readonly masked: boolean;
  readonly presence: AutopilotPresenceSnapshot;
  readonly queuedCount: number;
}

function parseHHMM(hhmm: string): number | null {
  if (typeof hhmm !== "string") return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return null;
  const hour = Number.parseInt(match[1]!, 10);
  const minute = Number.parseInt(match[2]!, 10);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

function resolveMinutesOfDay(date: Date, timezone?: string): number {
  const cleanTz = typeof timezone === "string" ? timezone.trim() : "";
  if (!cleanTz) {
    return date.getHours() * 60 + date.getMinutes();
  }
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: cleanTz,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(date);
    const hourPart = parts.find((p) => p.type === "hour")?.value;
    const minutePart = parts.find((p) => p.type === "minute")?.value;
    if (hourPart !== undefined && minutePart !== undefined) {
      const rawHour = Number.parseInt(hourPart, 10);
      const minute = Number.parseInt(minutePart, 10);
      if (Number.isInteger(rawHour) && Number.isInteger(minute)) {
        const hour = rawHour === 24 ? 0 : rawHour;
        return hour * 60 + minute;
      }
    }
  } catch {
    // Invalid IANA timezone; fall back safely to UTC.
  }
  return date.getUTCHours() * 60 + date.getUTCMinutes();
}

/**
 * Pure quiet-hours evaluation supporting both same-day windows (e.g. `13:00` → `14:30`)
 * and midnight wrap-around windows (e.g. `22:00` → `07:30`) in any IANA timezone.
 * Window semantics are half-open `[startHHMM, endHHMM)`.
 */
export function isWithinQuietHours(
  now: Date | number,
  startHHMM: string,
  endHHMM: string,
  timezone?: string,
): boolean {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) return false;

  const startMinutes = parseHHMM(startHHMM);
  const endMinutes = parseHHMM(endHHMM);
  if (startMinutes === null || endMinutes === null || startMinutes === endMinutes) {
    return false;
  }

  const currentMinutes = resolveMinutesOfDay(date, timezone);
  if (startMinutes < endMinutes) {
    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  }
  // Midnight wrap-around (e.g. 22:00 -> 07:30)
  return currentMinutes >= startMinutes || currentMinutes < endMinutes;
}

function execFileWithTimeout(
  bin: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      [...args],
      {
        encoding: "utf8",
        timeout: timeoutMs,
        killSignal: "SIGKILL",
        maxBuffer: 256 * 1024,
      },
      (err, stdout) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(typeof stdout === "string" ? stdout : "");
      },
    );
  });
}

async function runProbeWithTimeout<T>(
  probe: (timeoutMs: number) => Promise<T>,
  timeoutMs: number,
  fallback: T,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeoutPromise = new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), timeoutMs);
      timer.unref?.();
    });
    const probePromise = Promise.resolve()
      .then(() => probe(timeoutMs))
      .catch(() => fallback);
    return await Promise.race([probePromise, timeoutPromise]);
  } catch {
    return fallback;
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

/**
 * Parses macOS `ioreg -c IOHIDSystem` output for `HIDIdleTime` (nanoseconds -> seconds).
 */
export function parseMacIdleSeconds(ioregOutput: string): number | null {
  if (!ioregOutput) return null;
  const match = /"HIDIdleTime"\s*=\s*(\d+)/.exec(ioregOutput);
  if (!match?.[1]) return null;
  const ns = Number(match[1]);
  if (!Number.isFinite(ns) || ns < 0) return null;
  return ns / 1_000_000_000;
}

/**
 * Parses macOS `pmset -g assertions` / `ioreg -r -c IOAudioEngine` output to detect
 * active microphone or call assertions.
 */
export function parseMacInCallOutput(
  pmsetOutput: string,
  audioIoregOutput = "",
): boolean {
  if (pmsetOutput) {
    // Active CoreAudio input / call assertions in pmset output
    if (
      /coreaudiod.*(?:audio-in|com\.apple\.audio\.|AppleHDAEngineInput|BuiltInMicrophone)/i.test(
        pmsetOutput,
      )
    ) {
      return true;
    }
    if (
      /(?:zoom\.us|FaceTime|avconferenced|Microsoft Teams|Slack|Webex|Discord|Google Chrome).*?(?:PreventUserIdleDisplaySleep|PreventUserIdleSystemSleep).*?(?:call|meeting|audio|video|conference|webrtc|capture)/i.test(
        pmsetOutput,
      )
    ) {
      return true;
    }
  }
  if (audioIoregOutput) {
    // Active audio input engine state in IORegistry
    const hasInputEngine =
      /IOAudioEngineInputChannelLayout|AppleHDAEngineInput|BuiltInMicrophone/i.test(
        audioIoregOutput,
      );
    const isRunning = /"IOAudioEngineState"\s*=\s*1\b/.test(audioIoregOutput);
    if (hasInputEngine && isRunning) {
      return true;
    }
  }
  return false;
}

/**
 * Parses macOS `pmset -g assertions` / process list output to detect active screen
 * sharing or screen recording sessions.
 */
export function parseMacScreenSharingOutput(
  pmsetOutput: string,
  pgrepOutput = "",
): boolean {
  if (pgrepOutput && pgrepOutput.trim().length > 0) {
    return true;
  }
  if (pmsetOutput) {
    if (
      /(?:screensharingd|ScreenSharingAgent|screencapture|replayd|ScreenCaptureKit|DisplayStream|screen\s*shar|screen\s*record)/i.test(
        pmsetOutput,
      )
    ) {
      return true;
    }
  }
  return false;
}

async function defaultMacDetectInCall(timeoutMs: number): Promise<boolean> {
  const pmsetOut = await execFileWithTimeout("pmset", ["-g", "assertions"], timeoutMs).catch(
    () => "",
  );
  if (parseMacInCallOutput(pmsetOut)) return true;
  const audioOut = await execFileWithTimeout(
    "ioreg",
    ["-r", "-c", "IOAudioEngine", "-d", "2"],
    timeoutMs,
  ).catch(() => "");
  return parseMacInCallOutput(pmsetOut, audioOut);
}

async function defaultMacDetectScreenSharing(timeoutMs: number): Promise<boolean> {
  const [pmsetOut, pgrepOut] = await Promise.all([
    execFileWithTimeout("pmset", ["-g", "assertions"], timeoutMs).catch(() => ""),
    execFileWithTimeout("pgrep", ["-x", "screensharingd|ScreenSharingAgent|screencapture"], timeoutMs).catch(
      () => "",
    ),
  ]);
  return parseMacScreenSharingOutput(pmsetOut, pgrepOut);
}

async function defaultMacGetIdleSeconds(timeoutMs: number): Promise<number | null> {
  const ioregOut = await execFileWithTimeout("ioreg", ["-c", "IOHIDSystem", "-d", "4"], timeoutMs);
  return parseMacIdleSeconds(ioregOut);
}

/**
 * Evaluates ambient user presence, quiet hours, active call, screen-sharing, and system idle state.
 * Crash-safe: any probe failure or timeout degrades gracefully to `"at-desk"` (or `"quiet-hours"`).
 */
export async function evaluateAutopilotPresence(
  options: EvaluateAutopilotPresenceOptions = {},
): Promise<AutopilotPresenceSnapshot> {
  const rawNow = options.now ?? Date.now();
  const nowDate = rawNow instanceof Date ? rawNow : new Date(rawNow);
  const safeNow = Number.isNaN(nowDate.getTime()) ? new Date() : nowDate;
  const checkedAt = safeNow.toISOString();

  const platform = options.platform ?? process.platform;
  const probeTimeoutMs =
    typeof options.probeTimeoutMs === "number" &&
    Number.isFinite(options.probeTimeoutMs) &&
    options.probeTimeoutMs > 0
      ? Math.min(options.probeTimeoutMs, 10_000)
      : DEFAULT_PROBE_TIMEOUT_MS;
  const awayThresholdSeconds =
    typeof options.awayThresholdSeconds === "number" &&
    Number.isFinite(options.awayThresholdSeconds) &&
    options.awayThresholdSeconds > 0
      ? options.awayThresholdSeconds
      : DEFAULT_AWAY_THRESHOLD_SECONDS;

  const quietHours = options.quietHours;
  const withinQuietHours =
    Boolean(quietHours) &&
    quietHours!.enabled !== false &&
    isWithinQuietHours(safeNow, quietHours!.startHHMM, quietHours!.endHHMM, quietHours!.timezone);

  const shouldRunProbes =
    platform === "darwin" || (options.platform === undefined && Boolean(options.probes));

  let screenSharing = false;
  let inCall = false;
  let idleSeconds: number | null = null;

  if (shouldRunProbes) {
    const screenProbe =
      options.probes?.detectScreenSharing ??
      (platform === "darwin" ? defaultMacDetectScreenSharing : undefined);
    const callProbe =
      options.probes?.detectInCall ?? (platform === "darwin" ? defaultMacDetectInCall : undefined);
    const idleProbe =
      options.probes?.getIdleSeconds ??
      (platform === "darwin" ? defaultMacGetIdleSeconds : undefined);

    [screenSharing, inCall, idleSeconds] = await Promise.all([
      screenProbe ? runProbeWithTimeout(screenProbe, probeTimeoutMs, false) : Promise.resolve(false),
      callProbe ? runProbeWithTimeout(callProbe, probeTimeoutMs, false) : Promise.resolve(false),
      idleProbe ? runProbeWithTimeout(idleProbe, probeTimeoutMs, null) : Promise.resolve(null),
    ]);
  }

  if (screenSharing) {
    return {
      state: "screen-sharing",
      allowProactiveNotification: false,
      suppressVisualPreview: options.maskNotificationsDuringScreenShare !== false,
      reason: "Screen sharing or recording is active",
      checkedAt,
    };
  }

  if (inCall) {
    return {
      state: "in-call",
      allowProactiveNotification: false,
      suppressVisualPreview: false,
      reason: "Active call or microphone in use",
      checkedAt,
    };
  }

  if (withinQuietHours && quietHours) {
    return {
      state: "quiet-hours",
      allowProactiveNotification: false,
      suppressVisualPreview: false,
      reason: `Within quiet hours (${quietHours.startHHMM}–${quietHours.endHHMM})`,
      checkedAt,
    };
  }

  if (
    typeof idleSeconds === "number" &&
    Number.isFinite(idleSeconds) &&
    idleSeconds >= awayThresholdSeconds
  ) {
    return {
      state: "away",
      allowProactiveNotification: false,
      suppressVisualPreview: false,
      reason: `System idle for ${Math.floor(idleSeconds)}s`,
      checkedAt,
    };
  }

  return {
    state: "at-desk",
    allowProactiveNotification: true,
    suppressVisualPreview: false,
    checkedAt,
  };
}

/**
 * Bounded, deduplicated deferred notification queue gated by `AutopilotPresenceSnapshot`.
 *
 * - `"urgent"` notifications always pass immediately, with `body` masked when
 *   `presence.suppressVisualPreview` is `true` (e.g. during screen-sharing).
 * - `"normal"` proactive notifications are queued when `presence.allowProactiveNotification`
 *   is `false`, deduplicated by `id` or `routineId`, and flushed once presence returns
 *   to `"at-desk"`.
 */
export class AutopilotNotificationGate {
  readonly #maxQueueSize: number;
  readonly #maskedBody: string;
  readonly #queue: AutopilotNotification[] = [];

  constructor(options: AutopilotNotificationGateOptions = {}) {
    this.#maxQueueSize =
      typeof options.maxQueueSize === "number" &&
      Number.isFinite(options.maxQueueSize) &&
      options.maxQueueSize >= 1
        ? Math.floor(options.maxQueueSize)
        : DEFAULT_MAX_DEFERRED_NOTIFICATIONS;
    this.#maskedBody =
      typeof options.maskedBody === "string" && options.maskedBody.trim().length > 0
        ? options.maskedBody
        : MASKED_NOTIFICATION_BODY;
  }

  private applyMasking(
    notification: AutopilotNotification,
    suppressVisualPreview: boolean,
  ): { readonly notification: AutopilotNotification; readonly masked: boolean } {
    if (!suppressVisualPreview) {
      return { notification, masked: false };
    }
    return {
      notification: {
        ...notification,
        body: this.#maskedBody,
      },
      masked: true,
    };
  }

  private enqueue(notification: AutopilotNotification): void {
    const cleanId = notification.id.trim();
    const cleanRoutineId = notification.routineId?.trim() || undefined;

    for (let i = this.#queue.length - 1; i >= 0; i--) {
      const existing = this.#queue[i]!;
      const sameId = cleanId.length > 0 && existing.id.trim() === cleanId;
      const sameRoutine =
        cleanRoutineId !== undefined &&
        existing.routineId !== undefined &&
        existing.routineId.trim() === cleanRoutineId;
      if (sameId || sameRoutine) {
        this.#queue.splice(i, 1);
      }
    }

    this.#queue.push(notification);
    while (this.#queue.length > this.#maxQueueSize) {
      this.#queue.shift();
    }
  }

  evaluate(
    notification: AutopilotNotification,
    presence: AutopilotPresenceSnapshot,
  ): AutopilotNotificationDecision {
    if (notification.urgency === "urgent" || presence.allowProactiveNotification) {
      const { notification: outbound, masked } = this.applyMasking(
        notification,
        presence.suppressVisualPreview,
      );
      return {
        action: "deliver",
        notification: outbound,
        masked,
        presence,
        queuedCount: this.#queue.length,
      };
    }

    this.enqueue(notification);
    return {
      action: "defer",
      notification,
      masked: false,
      presence,
      queuedCount: this.#queue.length,
    };
  }

  /**
   * Flushes and returns all deferred notifications when `presence.allowProactiveNotification`
   * is `true`. Returns an empty array without modifying the queue otherwise.
   */
  flush(presence: AutopilotPresenceSnapshot): readonly AutopilotNotification[] {
    if (!presence.allowProactiveNotification || this.#queue.length === 0) {
      return [];
    }
    const drained = this.#queue.splice(0, this.#queue.length);
    if (!presence.suppressVisualPreview) {
      return drained;
    }
    return drained.map((n) => this.applyMasking(n, true).notification);
  }

  getPendingCount(): number {
    return this.#queue.length;
  }

  peekPending(): readonly AutopilotNotification[] {
    return [...this.#queue];
  }

  clear(): void {
    this.#queue.length = 0;
  }
}
