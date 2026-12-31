export const TOOLTIP_CORRIDOR_THROTTLE_MS = 50;
export const TOOLTIP_CORRIDOR_GRACE_MS = 150;
export const TOOLTIP_CORRIDOR_PADDING_PX = 6;

export interface TooltipPoint {
  readonly x: number;
  readonly y: number;
}

export interface TooltipRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export function isPointInRect(
  point: TooltipPoint,
  rect: TooltipRect,
  padding: number = 0,
): boolean {
  return (
    point.x >= rect.left - padding &&
    point.x <= rect.right + padding &&
    point.y >= rect.top - padding &&
    point.y <= rect.bottom + padding
  );
}

function cross2d(o: TooltipPoint, a: TooltipPoint, b: TooltipPoint): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

export function isPointInTriangle(
  point: TooltipPoint,
  a: TooltipPoint,
  b: TooltipPoint,
  c: TooltipPoint,
): boolean {
  const d1 = cross2d(point, a, b);
  const d2 = cross2d(point, b, c);
  const d3 = cross2d(point, c, a);

  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

/**
 * Evaluates whether `point` lies inside the safe corridor bridging `anchorPoint`
 * (the pointer position leaving the trigger) and `tooltipRect` (expanded by
 * `padding`). Because the union of triangles formed by `anchorPoint` and each
 * edge of the padded rectangle equals the exact convex hull of
 * `{anchorPoint} U paddedRect`, diagonal pointer travel toward an interactive
 * tooltip never accidentally dismisses it regardless of placement.
 */
export function isPointInSafeCorridor(
  point: TooltipPoint,
  anchorPoint: TooltipPoint,
  tooltipRect: TooltipRect,
  padding: number = TOOLTIP_CORRIDOR_PADDING_PX,
): boolean {
  if (isPointInRect(point, tooltipRect, padding)) {
    return true;
  }

  const tl: TooltipPoint = {
    x: tooltipRect.left - padding,
    y: tooltipRect.top - padding,
  };
  const tr: TooltipPoint = {
    x: tooltipRect.right + padding,
    y: tooltipRect.top - padding,
  };
  const br: TooltipPoint = {
    x: tooltipRect.right + padding,
    y: tooltipRect.bottom + padding,
  };
  const bl: TooltipPoint = {
    x: tooltipRect.left - padding,
    y: tooltipRect.bottom + padding,
  };

  return (
    isPointInTriangle(point, anchorPoint, tl, tr) ||
    isPointInTriangle(point, anchorPoint, tr, br) ||
    isPointInTriangle(point, anchorPoint, br, bl) ||
    isPointInTriangle(point, anchorPoint, bl, tl)
  );
}

/**
 * Returns `true` when at least `throttleMs` (default `50ms`) has elapsed since
 * the previous safe-corridor pointer sample.
 */
export function shouldAcceptCorridorSample(
  lastSampleAtMs: number,
  nowMs: number,
  throttleMs: number = TOOLTIP_CORRIDOR_THROTTLE_MS,
): boolean {
  return nowMs - lastSampleAtMs >= throttleMs;
}
