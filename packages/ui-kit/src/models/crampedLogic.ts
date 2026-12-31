export const DEFAULT_CRAMPED_MIN_TITLE_WIDTH = 72;
export const DEFAULT_CRAMPED_GAP = 8;

export interface CrampedRowInput {
  readonly containerWidth: number;
  readonly titleWidth: number;
  readonly trailingWidth: number;
  readonly minTitleWidth?: number | undefined;
  readonly gap?: number | undefined;
}

/**
 * Pure width-budget evaluator for progressive row masking (`data-cramped="true"`).
 *
 * Returns `true` when the row container is too narrow to display the title at its
 * natural width alongside trailing badges/actions, or when the remaining title
 * space drops below `minTitleWidth` (default `72px`).
 */
export function computeIsCrampedRow({
  containerWidth,
  titleWidth,
  trailingWidth,
  minTitleWidth = DEFAULT_CRAMPED_MIN_TITLE_WIDTH,
  gap = DEFAULT_CRAMPED_GAP,
}: CrampedRowInput): boolean {
  if (
    !Number.isFinite(containerWidth) ||
    !Number.isFinite(titleWidth) ||
    !Number.isFinite(trailingWidth) ||
    !Number.isFinite(minTitleWidth) ||
    !Number.isFinite(gap) ||
    containerWidth <= 0
  ) {
    return false;
  }

  const safeTitle = Math.max(0, titleWidth);
  const safeTrailing = Math.max(0, trailingWidth);
  const safeMinTitle = Math.max(0, minTitleWidth);
  const safeGap = Math.max(0, gap);
  const effectiveGap = safeTrailing > 0 ? safeGap : 0;
  const availableTitleWidth = containerWidth - safeTrailing - effectiveGap;

  return availableTitleWidth < safeMinTitle || safeTitle > availableTitleWidth;
}
