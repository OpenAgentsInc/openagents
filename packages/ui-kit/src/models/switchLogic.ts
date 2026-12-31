import type { SwitchSize } from "../contracts/index.ts";

export interface SwitchSizeMetrics {
  readonly trackW: number;
  readonly trackH: number;
  readonly knob: number;
  readonly pad: number;
  readonly travel: number;
  readonly stretch: number;
}

export const SWITCH_DEFAULT_DRAG_THRESHOLD_RATIO = 0.35;
export const SWITCH_DRAG_ACTIVATION_PX = 3;

export const SWITCH_SIZE_METRICS: Readonly<Record<SwitchSize, SwitchSizeMetrics>> = {
  normal: {
    trackW: 30,
    trackH: 20,
    knob: 14,
    pad: 3,
    travel: 10,
    stretch: 2,
  },
  small: {
    trackW: 22,
    trackH: 14,
    knob: 10,
    pad: 2,
    travel: 8,
    stretch: 1,
  },
};

export function resolveSwitchMetrics(size: SwitchSize = "normal"): SwitchSizeMetrics {
  return SWITCH_SIZE_METRICS[size] ?? SWITCH_SIZE_METRICS.normal;
}

export interface SwitchDragCheckedInput {
  readonly startX: number;
  readonly currentX: number;
  readonly initialChecked: boolean;
  readonly travelPx: number;
  readonly thresholdRatio?: number | undefined;
}

/**
 * Resolves the target boolean state during a horizontal pointer-drag scrub.
 * Requires crossing `travelPx * thresholdRatio` in the toggle direction
 * (right when initially unchecked, left when initially checked).
 */
export function resolveSwitchDragChecked({
  startX,
  currentX,
  initialChecked,
  travelPx,
  thresholdRatio = SWITCH_DEFAULT_DRAG_THRESHOLD_RATIO,
}: SwitchDragCheckedInput): boolean {
  if (
    !Number.isFinite(startX) ||
    !Number.isFinite(currentX) ||
    !Number.isFinite(travelPx) ||
    travelPx <= 0
  ) {
    return initialChecked;
  }
  const safeRatio = Number.isFinite(thresholdRatio)
    ? Math.min(1, Math.max(0, thresholdRatio))
    : SWITCH_DEFAULT_DRAG_THRESHOLD_RATIO;
  const thresholdPx = travelPx * safeRatio;
  const deltaX = currentX - startX;
  const eps = 1e-9;

  if (!initialChecked) {
    return deltaX >= thresholdPx - eps;
  }
  return deltaX > -(thresholdPx - eps);
}

export interface SwitchDragOffsetInput {
  readonly startX: number;
  readonly currentX: number;
  readonly initialChecked: boolean;
  readonly travelPx: number;
  readonly stretchPx?: number | undefined;
}

/**
 * Computes the clamped horizontal knob translation (in px) while dragging.
 */
export function resolveSwitchDragOffsetPx({
  startX,
  currentX,
  initialChecked,
  travelPx,
  stretchPx = 0,
}: SwitchDragOffsetInput): number {
  const safeTravel = Number.isFinite(travelPx) && travelPx > 0 ? travelPx : 0;
  const safeStretch =
    Number.isFinite(stretchPx) && stretchPx > 0 ? Math.min(stretchPx, safeTravel) : 0;
  const maxOffset = Math.max(0, safeTravel - safeStretch);
  const baseOffset = initialChecked ? maxOffset : 0;

  if (!Number.isFinite(startX) || !Number.isFinite(currentX)) {
    return baseOffset;
  }

  const deltaX = currentX - startX;
  return Math.max(0, Math.min(maxOffset, baseOffset + deltaX));
}

export function isSwitchDragGesture(
  startX: number,
  currentX: number,
  minDragPx = SWITCH_DRAG_ACTIVATION_PX,
): boolean {
  if (!Number.isFinite(startX) || !Number.isFinite(currentX)) {
    return false;
  }
  const threshold = Number.isFinite(minDragPx) && minDragPx >= 0 ? minDragPx : SWITCH_DRAG_ACTIVATION_PX;
  return Math.abs(currentX - startX) >= threshold;
}
