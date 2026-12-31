import type { ButtonSize } from "../contracts/index.ts";

export const BUTTON_HEIGHT_PX: Readonly<Record<ButtonSize, number>> = {
  small: 24,
  medium: 28,
  normal: 32,
  large: 44,
};

export const BUTTON_TOUCH_HEIGHT_PX: Readonly<Record<ButtonSize, number>> = {
  small: 28,
  medium: 32,
  normal: 36,
  large: 44,
};

export const BUTTON_BASE_PADDING_X_PX: Readonly<Record<ButtonSize, number>> = {
  small: 8,
  medium: 10,
  normal: 12,
  large: 18,
};

export const BUTTON_ICON_TRIM_PX = 2;

export interface ButtonPaddingOptions {
  readonly hasLeadingIcon?: boolean | undefined;
  readonly hasTrailingIcon?: boolean | undefined;
  readonly iconOnly?: boolean | undefined;
}

export interface ResolvedButtonPadding {
  readonly left: number;
  readonly right: number;
}

export function resolveButtonHeightPx(
  size: ButtonSize,
  touch: boolean = false,
): number {
  return touch ? BUTTON_TOUCH_HEIGHT_PX[size] : BUTTON_HEIGHT_PX[size];
}

/**
 * Computes optical horizontal padding with a `-2px` icon-adjacent trim on the
 * leading and/or trailing side so icons sit visually balanced against labels.
 */
export function resolveButtonPaddingPx(
  size: ButtonSize,
  options: ButtonPaddingOptions = {},
): ResolvedButtonPadding {
  if (options.iconOnly) {
    return { left: 0, right: 0 };
  }
  const base = BUTTON_BASE_PADDING_X_PX[size];
  return {
    left: options.hasLeadingIcon ? Math.max(0, base - BUTTON_ICON_TRIM_PX) : base,
    right: options.hasTrailingIcon ? Math.max(0, base - BUTTON_ICON_TRIM_PX) : base,
  };
}
