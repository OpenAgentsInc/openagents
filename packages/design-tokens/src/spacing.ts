/**
 * Canonical 9-step spacing scale and geometry tokens from `docs/DESIGN_GUIDE.md` (§2).
 *
 * Shared across Nitro Mobile (pt) and Electron Desktop (px).
 */
export const SPACING = {
  none: 0,
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 48,
  xxxl: 64,
} as const;

export const SCREEN_MARGIN = {
  feed: SPACING.md, // 16
  sheet: SPACING.lg, // 24
  entry: SPACING.xl, // 32
  hero: SPACING.xxl, // 48
} as const;

export const RADIUS = {
  flat: 0,
  container: 12,
  sheet: 16,
  pill: 999,
} as const;

export const HIT_TARGET = 44 as const;
