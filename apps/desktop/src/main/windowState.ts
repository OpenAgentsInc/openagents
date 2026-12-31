import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const DEFAULT_WINDOW_WIDTH = 1220;
export const DEFAULT_WINDOW_HEIGHT = 820;
export const MIN_WINDOW_WIDTH = 820;
export const MIN_WINDOW_HEIGHT = 560;
export const MIN_VISIBLE_WIDTH = 100;
export const MIN_VISIBLE_HEIGHT = 60;
export const DEFAULT_WINDOW_STATE_DEBOUNCE_MS = 250;

export interface DisplayRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SavedWindowState {
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
  readonly isMaximized?: boolean;
}

export interface ResolvedWindowBounds {
  readonly x?: number;
  readonly y?: number;
  readonly width: number;
  readonly height: number;
  readonly isMaximized: boolean;
}

export interface ResolveWindowBoundsOptions {
  readonly displays: readonly DisplayRect[];
  readonly primaryDisplay?: DisplayRect;
  readonly defaultWidth?: number;
  readonly defaultHeight?: number;
  readonly minWidth?: number;
  readonly minHeight?: number;
  readonly minVisibleWidth?: number;
  readonly minVisibleHeight?: number;
  readonly offset?: { readonly x: number; readonly y: number };
}

export interface WindowStateStoreOptions {
  readonly filePath: string;
  readonly debounceMs?: number;
}

export interface PersistableWindow {
  isDestroyed(): boolean;
  isMaximized(): boolean;
  getNormalBounds(): DisplayRect;
  on(
    event: "resize" | "move" | "maximize" | "unmaximize" | "close" | "closed",
    listener: () => void,
  ): unknown;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function sanitizePositiveInt(value: unknown, fallback: number): number {
  if (!isFiniteNumber(value) || value <= 0) {
    return fallback;
  }
  return Math.max(1, Math.round(value));
}

function isValidDisplayRect(rect: unknown): rect is DisplayRect {
  if (!rect || typeof rect !== "object") return false;
  const r = rect as Record<string, unknown>;
  return (
    isFiniteNumber(r.x) &&
    isFiniteNumber(r.y) &&
    isFiniteNumber(r.width) &&
    isFiniteNumber(r.height) &&
    r.width > 0 &&
    r.height > 0
  );
}

function clampDimension(value: number, min: number, max: number): number {
  const safeMax = Math.max(1, Math.floor(max));
  if (safeMax <= min) {
    return safeMax;
  }
  return Math.min(Math.max(Math.round(value), min), safeMax);
}

function intersectionMetrics(
  rect: DisplayRect,
  display: DisplayRect,
): { readonly width: number; readonly height: number; readonly area: number } {
  const left = Math.max(rect.x, display.x);
  const right = Math.min(rect.x + rect.width, display.x + display.width);
  const top = Math.max(rect.y, display.y);
  const bottom = Math.min(rect.y + rect.height, display.y + display.height);
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  return { width, height, area: width * height };
}

function centerOnDisplay(
  display: DisplayRect,
  width: number,
  height: number,
  offset?: { readonly x: number; readonly y: number },
): { readonly x: number; readonly y: number } {
  const offsetX = offset && isFiniteNumber(offset.x) ? Math.round(offset.x) : 0;
  const offsetY = offset && isFiniteNumber(offset.y) ? Math.round(offset.y) : 0;
  const centeredX = Math.round(display.x + (display.width - width) / 2);
  const centeredY = Math.round(display.y + (display.height - height) / 2);
  const maxX = display.x + Math.max(0, display.width - width);
  const maxY = display.y + Math.max(0, display.height - height);
  return {
    x: Math.min(Math.max(centeredX + offsetX, Math.round(display.x)), Math.round(maxX)),
    y: Math.min(Math.max(centeredY + offsetY, Math.round(display.y)), Math.round(maxY)),
  };
}

/**
 * Pure multi-monitor window bounds validator.
 *
 * - Enforces minimum width/height and clamps dimensions to fit the target display's workArea.
 * - Verifies that a meaningful intersection (at least `minVisibleWidth` x `minVisibleHeight` px)
 *   and the window titlebar are visible on at least one connected display.
 * - Falls back cleanly to centered bounds on the primary display when saved bounds are missing,
 *   corrupt, or off-screen (e.g. after disconnecting an external monitor).
 */
export function resolveWindowBounds(
  saved: SavedWindowState | null | undefined,
  options: ResolveWindowBoundsOptions,
): ResolvedWindowBounds {
  const defaultWidth = sanitizePositiveInt(options.defaultWidth, DEFAULT_WINDOW_WIDTH);
  const defaultHeight = sanitizePositiveInt(options.defaultHeight, DEFAULT_WINDOW_HEIGHT);
  const minWidth = sanitizePositiveInt(options.minWidth, MIN_WINDOW_WIDTH);
  const minHeight = sanitizePositiveInt(options.minHeight, MIN_WINDOW_HEIGHT);
  const minVisibleWidth = sanitizePositiveInt(options.minVisibleWidth, MIN_VISIBLE_WIDTH);
  const minVisibleHeight = sanitizePositiveInt(options.minVisibleHeight, MIN_VISIBLE_HEIGHT);

  const safeSaved: Record<string, unknown> =
    saved && typeof saved === "object" ? (saved as Record<string, unknown>) : {};
  const isMaximized = safeSaved.isMaximized === true;

  const rawWidth =
    isFiniteNumber(safeSaved.width) && safeSaved.width > 0
      ? Math.round(safeSaved.width)
      : defaultWidth;
  const rawHeight =
    isFiniteNumber(safeSaved.height) && safeSaved.height > 0
      ? Math.round(safeSaved.height)
      : defaultHeight;

  const validDisplays: DisplayRect[] = Array.isArray(options.displays)
    ? options.displays.filter(isValidDisplayRect)
    : [];
  const primaryDisplay = isValidDisplayRect(options.primaryDisplay)
    ? options.primaryDisplay
    : validDisplays[0];

  const allDisplays: DisplayRect[] =
    primaryDisplay &&
    !validDisplays.some(
      (d) =>
        d.x === primaryDisplay.x &&
        d.y === primaryDisplay.y &&
        d.width === primaryDisplay.width &&
        d.height === primaryDisplay.height,
    )
      ? [primaryDisplay, ...validDisplays]
      : validDisplays;

  if (!primaryDisplay || allDisplays.length === 0) {
    return {
      width: Math.max(minWidth, rawWidth),
      height: Math.max(minHeight, rawHeight),
      isMaximized,
    };
  }

  const offsetX =
    options.offset && isFiniteNumber(options.offset.x) ? Math.round(options.offset.x) : 0;
  const offsetY =
    options.offset && isFiniteNumber(options.offset.y) ? Math.round(options.offset.y) : 0;

  if (isFiniteNumber(safeSaved.x) && isFiniteNumber(safeSaved.y)) {
    const candidateX = Math.round(safeSaved.x) + offsetX;
    const candidateY = Math.round(safeSaved.y) + offsetY;

    let bestMatch: {
      readonly width: number;
      readonly height: number;
      readonly area: number;
    } | null = null;

    for (const display of allDisplays) {
      const clampedW = clampDimension(rawWidth, minWidth, display.width);
      const clampedH = clampDimension(rawHeight, minHeight, display.height);

      // Ensure the window titlebar isn't stuck above the top edge of the display workArea
      // (allowing 1px edge-snap tolerance).
      if (candidateY < display.y - 1) {
        continue;
      }

      const overlap = intersectionMetrics(
        { x: candidateX, y: candidateY, width: clampedW, height: clampedH },
        display,
      );
      const requiredW = Math.min(minVisibleWidth, display.width, clampedW);
      const requiredH = Math.min(minVisibleHeight, display.height, clampedH);

      if (overlap.width >= requiredW && overlap.height >= requiredH) {
        if (!bestMatch || overlap.area > bestMatch.area) {
          bestMatch = { width: clampedW, height: clampedH, area: overlap.area };
        }
      }
    }

    if (bestMatch) {
      return {
        x: candidateX,
        y: candidateY,
        width: bestMatch.width,
        height: bestMatch.height,
        isMaximized,
      };
    }
  }

  // Fallback: center on the primary display with dimensions clamped to its workArea.
  const fallbackWidth = clampDimension(rawWidth, minWidth, primaryDisplay.width);
  const fallbackHeight = clampDimension(rawHeight, minHeight, primaryDisplay.height);
  const centered = centerOnDisplay(primaryDisplay, fallbackWidth, fallbackHeight, options.offset);

  return {
    x: centered.x,
    y: centered.y,
    width: fallbackWidth,
    height: fallbackHeight,
    isMaximized,
  };
}

/**
 * Parse raw JSON into a sanitized `SavedWindowState`, returning `null` for corrupt or invalid data.
 */
export function parseSavedWindowState(raw: string): SavedWindowState | null {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  const x = isFiniteNumber(obj.x) ? Math.round(obj.x) : undefined;
  const y = isFiniteNumber(obj.y) ? Math.round(obj.y) : undefined;
  const width =
    isFiniteNumber(obj.width) && obj.width > 0 ? Math.round(obj.width) : undefined;
  const height =
    isFiniteNumber(obj.height) && obj.height > 0 ? Math.round(obj.height) : undefined;
  const isMaximized = typeof obj.isMaximized === "boolean" ? obj.isMaximized : undefined;

  if (
    x === undefined &&
    y === undefined &&
    width === undefined &&
    height === undefined &&
    isMaximized === undefined
  ) {
    return null;
  }

  return {
    ...(x !== undefined ? { x } : {}),
    ...(y !== undefined ? { y } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(isMaximized !== undefined ? { isMaximized } : {}),
  };
}

/**
 * Crash-safe atomic persistence for desktop window bounds (`<userData>/window-state.json`).
 */
export class WindowStateStore {
  readonly filePath: string;
  readonly debounceMs: number;

  constructor(options: WindowStateStoreOptions) {
    this.filePath = path.resolve(options.filePath);
    this.debounceMs =
      options.debounceMs !== undefined && isFiniteNumber(options.debounceMs) && options.debounceMs >= 0
        ? Math.round(options.debounceMs)
        : DEFAULT_WINDOW_STATE_DEBOUNCE_MS;
  }

  load(): SavedWindowState | null {
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      return parseSavedWindowState(raw);
    } catch {
      return null;
    }
  }

  resolve(options: ResolveWindowBoundsOptions): ResolvedWindowBounds {
    return resolveWindowBounds(this.load(), options);
  }

  save(state: SavedWindowState): boolean {
    const payload: Record<string, number | boolean> = {};
    if (isFiniteNumber(state.x)) payload.x = Math.round(state.x);
    if (isFiniteNumber(state.y)) payload.y = Math.round(state.y);
    if (isFiniteNumber(state.width) && state.width > 0) {
      payload.width = Math.round(state.width);
    }
    if (isFiniteNumber(state.height) && state.height > 0) {
      payload.height = Math.round(state.height);
    }
    payload.isMaximized = state.isMaximized === true;

    const dir = path.dirname(this.filePath);
    let tmp: string | null = null;
    let fd: number | null = null;

    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      tmp = path.join(
        dir,
        `.${path.basename(this.filePath)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
      );
      fd = fs.openSync(
        tmp,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
        0o600,
      );
      fs.writeFileSync(fd, JSON.stringify(payload, null, 2), { encoding: "utf8" });
      try {
        fs.fsyncSync(fd);
      } catch (fsyncErr) {
        const code = (fsyncErr as NodeJS.ErrnoException | null)?.code;
        if (code !== "EINVAL" && code !== "ENOTSUP" && code !== "EROFS") {
          throw fsyncErr;
        }
      }
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(tmp, this.filePath);
      return true;
    } catch {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // Ignore secondary close failure.
        }
      }
      if (tmp !== null) {
        try {
          fs.rmSync(tmp, { force: true });
        } catch {
          // Ignore secondary cleanup failure.
        }
      }
      return false;
    }
  }

  captureWindowState(win: PersistableWindow): SavedWindowState | null {
    try {
      if (win.isDestroyed()) {
        return null;
      }
      const isMaximized = Boolean(win.isMaximized());
      const normalBounds = win.getNormalBounds();
      if (
        !normalBounds ||
        !isFiniteNumber(normalBounds.width) ||
        !isFiniteNumber(normalBounds.height) ||
        normalBounds.width <= 0 ||
        normalBounds.height <= 0
      ) {
        return null;
      }
      return {
        ...(isFiniteNumber(normalBounds.x) ? { x: Math.round(normalBounds.x) } : {}),
        ...(isFiniteNumber(normalBounds.y) ? { y: Math.round(normalBounds.y) } : {}),
        width: Math.round(normalBounds.width),
        height: Math.round(normalBounds.height),
        isMaximized,
      };
    } catch {
      return null;
    }
  }

  /**
   * Attach debounced `resize`/`move`/`maximize`/`unmaximize` persistence and `close` flush
   * to an Electron `BrowserWindow`, cleaning up pending timers on `closed`.
   */
  attachWindow(win: PersistableWindow): () => void {
    let timer: ReturnType<typeof setTimeout> | null = null;

    const clearPending = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const flush = (): void => {
      clearPending();
      const snapshot = this.captureWindowState(win);
      if (snapshot) {
        this.save(snapshot);
      }
    };

    const scheduleSave = (): void => {
      clearPending();
      timer = setTimeout(() => {
        timer = null;
        const snapshot = this.captureWindowState(win);
        if (snapshot) {
          this.save(snapshot);
        }
      }, this.debounceMs);
    };

    win.on("resize", scheduleSave);
    win.on("move", scheduleSave);
    win.on("maximize", scheduleSave);
    win.on("unmaximize", scheduleSave);
    win.on("close", flush);
    win.on("closed", clearPending);

    return clearPending;
  }
}
