/**
 * Pure zoom-aware window chrome math, synchronous desktop boot-state codec,
 * and tactile haptic rate limiter.
 *
 * Intentionally zero Node/Electron imports so both the Electron main process
 * and the sandboxed preload bundle can import this module directly.
 */

export const DESKTOP_BOOT_STATE_ARG_PREFIX = "--oa-desktop-state=" as const;
export const MAX_DESKTOP_BOOT_STATE_ENCODED_LENGTH = 2048;
export const MAX_DESKTOP_BOOT_STATE_JSON_BYTES = 1536;

export const DEFAULT_TRAFFIC_LIGHT_X = 14;
export const DEFAULT_HEADER_HEIGHT = 40;
export const DEFAULT_TRAFFIC_LIGHT_CLUSTER_WIDTH = 52;
export const DEFAULT_TRAFFIC_LIGHT_GUTTER = 12;

export const DEFAULT_DESKTOP_BACKGROUND_COLOR = "#050505" as const;
export const DEFAULT_DESKTOP_THEME_PRESET = "obsidian" as const;

export const MIN_HAPTIC_COOLDOWN_MS = 50;

export const TRAFFIC_LIGHT_BOUNDS = Object.freeze({
  minX: 0,
  maxX: 200,
  minHeaderHeight: 16,
  maxHeaderHeight: 240,
  minMarginTop: 0,
  maxMarginTop: 200,
  minZoomFactor: 0.25,
  maxZoomFactor: 5,
  maxSafeZoneX: 512,
});

export const DESKTOP_CHROME_IPC_CHANNELS = Object.freeze({
  updateTrafficLightPosition: "window:updateTrafficLightPosition",
  titlebarDoubleClick: "window:titlebarDoubleClick",
  nativeThemeChanged: "desktop:nativeThemeChanged",
} as const);

export interface TrafficLightYInput {
  readonly headerHeight: number;
  readonly marginTop?: number | undefined;
  readonly zoomFactor?: number | undefined;
}

export interface TrafficLightSafeZoneXInput {
  readonly x: number;
  readonly zoomFactor?: number | undefined;
  readonly buttonClusterWidth?: number | undefined;
  readonly gutter?: number | undefined;
}

export interface TrafficLightPositionUpdateInput {
  readonly x: number;
  readonly headerHeight: number;
  readonly marginTop?: number | undefined;
  readonly zoomFactor?: number | undefined;
}

export interface ValidatedTrafficLightPositionInput {
  readonly x: number;
  readonly headerHeight: number;
  readonly marginTop: number;
  readonly zoomFactor: number;
}

export interface TrafficLightPositionUpdateResult {
  readonly y: number;
  readonly safeZoneX: number;
}

export type TitlebarDoubleClickAction = "minimize" | "maximize" | "unmaximize" | "none";

export interface TitlebarDoubleClickResult {
  readonly action: TitlebarDoubleClickAction;
}

export interface DesktopNativeThemeSnapshot {
  readonly shouldUseHighContrastColors: boolean;
  readonly shouldDifferentiateWithoutColor: boolean;
  readonly shouldUseDarkColors: boolean;
}

export interface DesktopBootState extends DesktopNativeThemeSnapshot {
  readonly backgroundColor: string;
  readonly themePreset: string;
  readonly trafficLightSafeZoneX: number;
}

export interface DesktopWindowChromeApi {
  readonly bootState: Readonly<DesktopBootState>;
  updateTrafficLightPosition(
    input: TrafficLightPositionUpdateInput,
  ): Promise<TrafficLightPositionUpdateResult>;
  titlebarDoubleClick(): Promise<TitlebarDoubleClickResult>;
  onNativeThemeChanged(listener: (snapshot: DesktopNativeThemeSnapshot) => void): () => void;
}

export interface HapticRateLimiter {
  readonly cooldownMs: number;
  tryAcquire(nowMs?: number): boolean;
  run(fn: () => void, nowMs?: number): boolean;
  reset(): void;
}

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const THEME_PRESET_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

const ALLOWED_BOOT_STATE_KEYS = new Set<string>([
  "shouldUseHighContrastColors",
  "shouldDifferentiateWithoutColor",
  "shouldUseDarkColors",
  "backgroundColor",
  "themePreset",
  "trafficLightSafeZoneX",
]);

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Computes the zoom-compensated macOS native window button Y coordinate so
 * traffic lights remain vertically centered inside the custom header across
 * Chromium zoom levels (80% - 150%+).
 */
export function computeTrafficLightY(input: TrafficLightYInput): number {
  const headerHeight = isFiniteNumber(input.headerHeight)
    ? input.headerHeight
    : DEFAULT_HEADER_HEIGHT;
  const marginTop = isFiniteNumber(input.marginTop) ? input.marginTop : 0;
  const zoomFactor =
    isFiniteNumber(input.zoomFactor) && input.zoomFactor > 0 ? input.zoomFactor : 1;

  const baseY = marginTop + Math.floor((headerHeight - 16) / 2);
  const yNative = Math.round((baseY + 8) * zoomFactor - 8) + 1;
  return Math.max(1, yNative);
}

/**
 * Computes the horizontal CSS safe-zone width (in CSS pixels) required to clear
 * the native macOS traffic-light button cluster at the active Chromium zoom level.
 */
export function computeTrafficLightSafeZoneX(input: TrafficLightSafeZoneXInput): number {
  const x = isFiniteNumber(input.x) && input.x >= 0 ? input.x : DEFAULT_TRAFFIC_LIGHT_X;
  const zoomFactor =
    isFiniteNumber(input.zoomFactor) && input.zoomFactor > 0 ? input.zoomFactor : 1;
  const buttonClusterWidth =
    isFiniteNumber(input.buttonClusterWidth) && input.buttonClusterWidth >= 0
      ? input.buttonClusterWidth
      : DEFAULT_TRAFFIC_LIGHT_CLUSTER_WIDTH;
  const gutter =
    isFiniteNumber(input.gutter) && input.gutter >= 0
      ? input.gutter
      : DEFAULT_TRAFFIC_LIGHT_GUTTER;

  return (x + buttonClusterWidth + gutter) / zoomFactor;
}

/**
 * Strictly validates IPC input for `window:updateTrafficLightPosition`.
 * Returns a normalized payload or `null` if any field is non-finite or out of bounds.
 */
export function validateTrafficLightPositionInput(
  raw: unknown,
  fallbackZoomFactor = 1,
): ValidatedTrafficLightPositionInput | null {
  if (!isPlainObject(raw)) {
    return null;
  }

  const { x, headerHeight, marginTop, zoomFactor } = raw;

  if (
    !isFiniteNumber(x) ||
    x < TRAFFIC_LIGHT_BOUNDS.minX ||
    x > TRAFFIC_LIGHT_BOUNDS.maxX
  ) {
    return null;
  }

  if (
    !isFiniteNumber(headerHeight) ||
    headerHeight < TRAFFIC_LIGHT_BOUNDS.minHeaderHeight ||
    headerHeight > TRAFFIC_LIGHT_BOUNDS.maxHeaderHeight
  ) {
    return null;
  }

  const resolvedMarginTop = marginTop === undefined ? 0 : marginTop;
  if (
    !isFiniteNumber(resolvedMarginTop) ||
    resolvedMarginTop < TRAFFIC_LIGHT_BOUNDS.minMarginTop ||
    resolvedMarginTop > TRAFFIC_LIGHT_BOUNDS.maxMarginTop
  ) {
    return null;
  }

  const safeFallbackZoom =
    isFiniteNumber(fallbackZoomFactor) &&
    fallbackZoomFactor >= TRAFFIC_LIGHT_BOUNDS.minZoomFactor &&
    fallbackZoomFactor <= TRAFFIC_LIGHT_BOUNDS.maxZoomFactor
      ? fallbackZoomFactor
      : 1;
  const resolvedZoomFactor = zoomFactor === undefined ? safeFallbackZoom : zoomFactor;
  if (
    !isFiniteNumber(resolvedZoomFactor) ||
    resolvedZoomFactor < TRAFFIC_LIGHT_BOUNDS.minZoomFactor ||
    resolvedZoomFactor > TRAFFIC_LIGHT_BOUNDS.maxZoomFactor
  ) {
    return null;
  }

  return {
    x,
    headerHeight,
    marginTop: resolvedMarginTop,
    zoomFactor: resolvedZoomFactor,
  };
}

/**
 * Validates and normalizes a `DesktopBootState` object against the strict schema.
 */
export function validateDesktopBootState(raw: unknown): DesktopBootState | null {
  if (!isPlainObject(raw)) {
    return null;
  }

  const keys = Object.keys(raw);
  if (keys.length !== ALLOWED_BOOT_STATE_KEYS.size) {
    return null;
  }
  for (const key of keys) {
    if (!ALLOWED_BOOT_STATE_KEYS.has(key)) {
      return null;
    }
  }

  const shouldUseHighContrastColors = raw.shouldUseHighContrastColors;
  const shouldDifferentiateWithoutColor = raw.shouldDifferentiateWithoutColor;
  const shouldUseDarkColors = raw.shouldUseDarkColors;
  const backgroundColor = raw.backgroundColor;
  const themePreset = raw.themePreset;
  const trafficLightSafeZoneX = raw.trafficLightSafeZoneX;

  if (
    typeof shouldUseHighContrastColors !== "boolean" ||
    typeof shouldDifferentiateWithoutColor !== "boolean" ||
    typeof shouldUseDarkColors !== "boolean"
  ) {
    return null;
  }

  if (typeof backgroundColor !== "string" || !HEX_COLOR_RE.test(backgroundColor)) {
    return null;
  }

  if (typeof themePreset !== "string" || !THEME_PRESET_RE.test(themePreset)) {
    return null;
  }

  if (
    !isFiniteNumber(trafficLightSafeZoneX) ||
    trafficLightSafeZoneX < 0 ||
    trafficLightSafeZoneX > TRAFFIC_LIGHT_BOUNDS.maxSafeZoneX
  ) {
    return null;
  }

  return Object.freeze({
    shouldUseHighContrastColors,
    shouldDifferentiateWithoutColor,
    shouldUseDarkColors,
    backgroundColor,
    themePreset,
    trafficLightSafeZoneX,
  });
}

export const DEFAULT_DESKTOP_BOOT_STATE: Readonly<DesktopBootState> = Object.freeze({
  shouldUseHighContrastColors: false,
  shouldDifferentiateWithoutColor: false,
  shouldUseDarkColors: true,
  backgroundColor: DEFAULT_DESKTOP_BACKGROUND_COLOR,
  themePreset: DEFAULT_DESKTOP_THEME_PRESET,
  trafficLightSafeZoneX: computeTrafficLightSafeZoneX({
    x: DEFAULT_TRAFFIC_LIGHT_X,
    zoomFactor: 1,
  }),
});

/**
 * Serializes a validated `DesktopBootState` into a `--oa-desktop-state=<base64url>`
 * Chromium `additionalArguments` switch string.
 */
export function serializeDesktopBootState(state: DesktopBootState): string {
  const validated = validateDesktopBootState(state);
  if (!validated) {
    throw new RangeError("Invalid DesktopBootState payload.");
  }

  const json = JSON.stringify(validated);
  const jsonBytes = Buffer.byteLength(json, "utf8");
  if (jsonBytes > MAX_DESKTOP_BOOT_STATE_JSON_BYTES) {
    throw new RangeError(
      `DesktopBootState JSON exceeds limit (${jsonBytes} > ${MAX_DESKTOP_BOOT_STATE_JSON_BYTES} bytes).`,
    );
  }

  const encoded = Buffer.from(json, "utf8").toString("base64url");
  if (encoded.length > MAX_DESKTOP_BOOT_STATE_ENCODED_LENGTH) {
    throw new RangeError(
      `DesktopBootState encoded payload exceeds limit (${encoded.length} > ${MAX_DESKTOP_BOOT_STATE_ENCODED_LENGTH} chars).`,
    );
  }

  return `${DESKTOP_BOOT_STATE_ARG_PREFIX}${encoded}`;
}

/**
 * Synchronously parses `--oa-desktop-state=<base64url>` from `process.argv` with strict
 * size, encoding, and schema validation. Returns `null` when absent or malformed.
 */
export function parseDesktopBootStateArgv(
  argv: readonly string[] | null | undefined,
): Readonly<DesktopBootState> | null {
  if (!Array.isArray(argv) || argv.length === 0) {
    return null;
  }

  let encodedPayload: string | null = null;
  for (let i = argv.length - 1; i >= 0; i -= 1) {
    const entry = argv[i];
    if (typeof entry === "string" && entry.startsWith(DESKTOP_BOOT_STATE_ARG_PREFIX)) {
      encodedPayload = entry.slice(DESKTOP_BOOT_STATE_ARG_PREFIX.length);
      break;
    }
  }

  if (
    !encodedPayload ||
    encodedPayload.length === 0 ||
    encodedPayload.length > MAX_DESKTOP_BOOT_STATE_ENCODED_LENGTH ||
    encodedPayload.length % 4 === 1 ||
    !BASE64URL_RE.test(encodedPayload)
  ) {
    return null;
  }

  let decodedBytes: Buffer;
  try {
    decodedBytes = Buffer.from(encodedPayload, "base64url");
  } catch {
    return null;
  }

  if (
    decodedBytes.length === 0 ||
    decodedBytes.length > MAX_DESKTOP_BOOT_STATE_JSON_BYTES
  ) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(decodedBytes.toString("utf8"));
  } catch {
    return null;
  }

  return validateDesktopBootState(parsed);
}

/**
 * Creates a rate limiter enforcing at least `50ms` cooldown between tactile haptic
 * feedback calls to prevent rapid gesture spam.
 */
export function createHapticRateLimiter(
  cooldownMs = MIN_HAPTIC_COOLDOWN_MS,
  now: () => number = () => Date.now(),
): HapticRateLimiter {
  const effectiveCooldownMs = Math.max(
    MIN_HAPTIC_COOLDOWN_MS,
    isFiniteNumber(cooldownMs) ? Math.floor(cooldownMs) : MIN_HAPTIC_COOLDOWN_MS,
  );

  let lastTriggeredAt: number | null = null;

  const tryAcquire = (nowMs?: number): boolean => {
    const current = isFiniteNumber(nowMs) ? nowMs : now();
    if (!isFiniteNumber(current)) {
      return false;
    }
    if (
      lastTriggeredAt !== null &&
      current >= lastTriggeredAt &&
      current - lastTriggeredAt < effectiveCooldownMs
    ) {
      return false;
    }
    lastTriggeredAt = current;
    return true;
  };

  return {
    cooldownMs: effectiveCooldownMs,
    tryAcquire,
    run(fn: () => void, nowMs?: number): boolean {
      if (!tryAcquire(nowMs)) {
        return false;
      }
      fn();
      return true;
    },
    reset(): void {
      lastTriggeredAt = null;
    },
  };
}
