import type { AvatarSize } from "../contracts/index.ts";

export type AvatarKerningColumn = "one" | "two" | "twoWide" | "threePlus";

export const AVATAR_DESKTOP_SIZE_PX: Readonly<Record<AvatarSize, number>> = {
  micro: 14,
  tiny: 16,
  small: 18,
  regular: 24,
  large: 32,
  xlarge: 44,
  huge: 54,
};

export const AVATAR_TOUCH_SIZE_PX: Readonly<Record<AvatarSize, number>> = {
  micro: 18,
  tiny: 20,
  small: 18,
  regular: 24,
  large: 32,
  xlarge: 44,
  huge: 54,
};

/**
 * 4-column optical initial kerning matrix (in px) across all 7 avatar diameters:
 * - `one`: single character ("A")
 * - `two`: standard two-character initials ("CD")
 * - `twoWide`: wide two-character glyphs ("WW", "MW", "WM", "MM")
 * - `threePlus`: 3+ character abbreviations ("OPS")
 */
export const AVATAR_INITIAL_FONT_TABLE: Readonly<
  Record<AvatarSize, Readonly<Record<AvatarKerningColumn, number>>>
> = {
  micro: { one: 9, two: 7.5, twoWide: 6.5, threePlus: 5.5 },
  tiny: { one: 10, two: 8.5, twoWide: 7, threePlus: 6 },
  small: { one: 11, two: 9.5, twoWide: 8, threePlus: 7 },
  regular: { one: 13, two: 11, twoWide: 9.5, threePlus: 8.5 },
  large: { one: 16, two: 13.5, twoWide: 11.5, threePlus: 10 },
  xlarge: { one: 20, two: 17, twoWide: 14.5, threePlus: 12.5 },
  huge: { one: 24, two: 20, twoWide: 17, threePlus: 14.5 },
};

const WIDE_PAIR_RE = /^[WM]{2}$/i;

export function resolveAvatarDiameterPx(
  size: AvatarSize,
  touch: boolean = false,
): number {
  return touch ? AVATAR_TOUCH_SIZE_PX[size] : AVATAR_DESKTOP_SIZE_PX[size];
}

export function extractAvatarInitials(
  name: string,
  maxChars: number = 2,
): string {
  const cleaned = name.trim();
  if (!cleaned) return "?";
  const parts = cleaned.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return parts
      .slice(0, maxChars)
      .map((part) => part[0] ?? "")
      .join("")
      .toUpperCase();
  }
  return cleaned.slice(0, Math.max(1, maxChars)).toUpperCase();
}

export function classifyAvatarInitials(initials: string): AvatarKerningColumn {
  const normalized = initials.trim();
  if (normalized.length <= 1) {
    return "one";
  }
  if (normalized.length === 2) {
    if (WIDE_PAIR_RE.test(normalized)) {
      return "twoWide";
    }
    return "two";
  }
  return "threePlus";
}

export function resolveAvatarInitialFontSize(
  size: AvatarSize,
  initials: string,
): number {
  const column = classifyAvatarInitials(initials);
  return AVATAR_INITIAL_FONT_TABLE[size][column];
}
