import { NOIR_Z_INDEX } from "@openagentsinc/design-tokens";

export const MENU_OPEN_DEADZONE_MS = 500;
export const MENU_OPEN_DEADZONE_PX = 5;
export const MENU_DEFAULT_MIN_WIDTH_PX = 180;
export const MENU_MIN_WIDTH_WITH_DESCRIPTIONS_PX = 320;
export const MENU_MAX_WIDTH_PX = 400;
export const MENU_DEFAULT_CHROME_PADDING_PX = 12;

export interface MenuPointerPoint {
  readonly x: number;
  readonly y: number;
}

export interface MenuOpenDeadzoneState {
  readonly openedAtMs: number;
  readonly origin: MenuPointerPoint | null;
}

export interface MenuRowWidthSample {
  readonly rectWidth: number;
  readonly scrollWidth: number;
}

export interface MonotonicMenuWidthOptions {
  readonly hasDescriptions?: boolean | undefined;
  readonly minWidthPx?: number | undefined;
  readonly maxWidthPx?: number | undefined;
  readonly chromePaddingPx?: number | undefined;
}

/**
 * Returns `true` when pointer activity after opening a menu is still inside
 * the accidental click-through deadzone (`500ms` AND `< 5px` pointer travel).
 * Once either elapsed time reaches `deadzoneMs` or pointer displacement reaches
 * `deadzonePx`, the guard disarms and returns `false`.
 */
export function isWithinMenuOpenDeadzone(
  state: MenuOpenDeadzoneState | null,
  currentPoint: MenuPointerPoint | null,
  nowMs: number,
  deadzoneMs: number = MENU_OPEN_DEADZONE_MS,
  deadzonePx: number = MENU_OPEN_DEADZONE_PX,
): boolean {
  if (!state) return false;
  const elapsed = nowMs - state.openedAtMs;
  if (elapsed >= deadzoneMs) {
    return false;
  }
  if (!state.origin || !currentPoint) {
    return true;
  }
  const distance = Math.hypot(
    currentPoint.x - state.origin.x,
    currentPoint.y - state.origin.y,
  );
  return distance < deadzonePx;
}

/**
 * Computes a monotonically non-decreasing menu panel width from measured
 * `[data-list-row="true"]` rows so scrolling virtualized or dynamic lists
 * never causes horizontal jitter.
 */
export function computeMonotonicMenuWidth(
  currentWidthPx: number,
  rowSamples: readonly MenuRowWidthSample[],
  options: MonotonicMenuWidthOptions = {},
): number {
  const {
    hasDescriptions = false,
    minWidthPx = MENU_DEFAULT_MIN_WIDTH_PX,
    maxWidthPx = MENU_MAX_WIDTH_PX,
    chromePaddingPx = MENU_DEFAULT_CHROME_PADDING_PX,
  } = options;

  const floorWidth = hasDescriptions
    ? Math.max(minWidthPx, MENU_MIN_WIDTH_WITH_DESCRIPTIONS_PX)
    : minWidthPx;

  let widestRow = 0;
  for (const sample of rowSamples) {
    const measured = Math.ceil(Math.max(sample.rectWidth, sample.scrollWidth));
    if (Number.isFinite(measured) && measured > widestRow) {
      widestRow = measured;
    }
  }

  const candidate = widestRow > 0 ? widestRow + chromePaddingPx : floorWidth;
  const next = Math.max(currentWidthPx, floorWidth, candidate);
  return Math.min(maxWidthPx, Math.ceil(next));
}

export function resolveMenuZIndex(inDialog: boolean): number {
  return inDialog ? NOIR_Z_INDEX.popoverInDialog : NOIR_Z_INDEX.popover;
}

export function resolveMenuBackdropZIndex(inDialog: boolean): number {
  return inDialog
    ? NOIR_Z_INDEX.popoverBackdropInDialog
    : NOIR_Z_INDEX.popoverBackdrop;
}
