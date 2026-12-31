/**
 * Zero-dependency perceptual CIE LCH / OKLCH color science engine for
 * `@openagentsinc/design-tokens`.
 *
 * Implements:
 * - CIE LCH <-> CIE Lab <-> CIE XYZ (D50) <-> Bradford D50/D65 <-> sRGB & Display-P3
 * - OKLCH <-> OKLab <-> CIE XYZ (D65) <-> CIE LCH
 * - CSS Color 4 parsing (`#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()`,
 *   `lch()`, `oklch()`, `color(display-p3 ...)`) and gamut-aware formatting
 * - Linear-XYZ perceptual mixing & sRGB Porter-Duff alpha compositing
 * - Chroma-compensated ink polarity selection (`getTextColor`)
 * - APCA-W3 contrast calculation & binary-search background solver
 * - WCAG 2.1 contrast calculation, gamut chroma clamping, & background solver
 * - CIEDE2000 (Sharma, Wu & Dalal 2005) perceptual color difference
 * - Color Vision Deficiency simulation (Machado, Oliveira & Fernandes 2009)
 */

/** Perceptual CIE LCH color tuple: `[L (0..100), C (0..132), H (0..360), A? (0..1)]`. */
export type LchColor = readonly [L: number, C: number, H: number, A?: number];

/** Perceptual OKLCH color tuple: `[L (0..1), C (0..0.4), H (0..360), A? (0..1)]`. */
export type OklchColor = readonly [L: number, C: number, H: number, A?: number];

/** Output CSS gamut / syntax format. */
export type ColorFormat = "LCH" | "P3" | "RGB";

/** Supported dichromatic Color Vision Deficiency simulation modes. */
export type ColorVisionDeficiency = "protanopia" | "deuteranopia" | "tritanopia";

/** Partial channel patch for `adjust()` and `adjustTo()`. */
export interface LchChannelPatch {
  readonly l?: number | undefined;
  readonly c?: number | undefined;
  readonly h?: number | undefined;
  readonly a?: number | undefined;
}

/** Accepts either a named channel patch or a positional `[L?, C?, H?, A?]` tuple. */
export type LchAdjustment =
  | LchChannelPatch
  | readonly [
      L?: number | undefined,
      C?: number | undefined,
      H?: number | undefined,
      A?: number | undefined,
    ];

export interface ApcaSolveOptions {
  /** Starting chroma before stepping `[1, 0.75, 0.5, 0.25, 0]` (default `48`). */
  readonly targetChroma?: number | undefined;
  /** Optional desired lightness anchor; kept if it already satisfies `minApca`. */
  readonly targetL?: number | undefined;
  /** Force dark-side (`true`) or light-side (`false`) search; defaults to opposite of `fg`. */
  readonly preferDark?: boolean | undefined;
}

type Vec3 = readonly [number, number, number];
type Mat3 = readonly [Vec3, Vec3, Vec3];

// ---------------------------------------------------------------------------
// Reference constants & matrices (CSS Color Module Level 4 exact rationals)
// ---------------------------------------------------------------------------

const D50_WHITE: Vec3 = [
  0.3457 / 0.3585,
  1.0,
  (1.0 - 0.3457 - 0.3585) / 0.3585,
];

const LAB_EPSILON = 216 / 24389;
const LAB_KAPPA = 24389 / 27;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const POW_25_7 = 6_103_515_625; // 25^7 for CIEDE2000

const BRADFORD_D50_TO_D65: Mat3 = [
  [0.9554734527042182, -0.023098536874261423, 0.0632593086610217],
  [-0.028369706963208136, 1.0099954580058226, 0.021041398966943008],
  [0.012314001688319899, -0.020507696433477912, 1.3303659366080753],
];

const BRADFORD_D65_TO_D50: Mat3 = [
  [1.0479298208405488, 0.022946793341019088, -0.05019222954313557],
  [0.029627815688159344, 0.990434484573249, -0.01707382502938514],
  [-0.009243058152591178, 0.015055144896577895, 0.7518742899580008],
];

const XYZ_D65_TO_LINEAR_SRGB: Mat3 = [
  [3.2409699419045226, -1.537383177570094, -0.4986107602930034],
  [-0.9692436362808796, 1.8759675015077202, 0.04155505740717559],
  [0.05563007969699366, -0.20397695888897652, 1.0569715142428786],
];

const LINEAR_SRGB_TO_XYZ_D65: Mat3 = [
  [0.41239079926595934, 0.357584339383878, 0.1804807884018343],
  [0.21263900587151027, 0.715168678767756, 0.07219231536073371],
  [0.01933081871559182, 0.11919477979462598, 0.9505321522496607],
];

const XYZ_D65_TO_LINEAR_P3: Mat3 = [
  [2.493496911941425, -0.9313836179191239, -0.40271078445071684],
  [-0.8294889695615747, 1.7626640603183463, 0.023624685841943577],
  [0.03584583024378447, -0.07617238926804182, 0.9568845240076872],
];

const LINEAR_P3_TO_XYZ_D65: Mat3 = [
  [0.4865709486482162, 0.26566769316909306, 0.1982172852343625],
  [0.2289745640697488, 0.6917385218365064, 0.079286914093745],
  [0.0, 0.04511338185890264, 1.043944368900976],
];

const XYZ_D65_TO_OKLMS: Mat3 = [
  [0.819022437996703, 0.3619062600528904, -0.1288737815209879],
  [0.0329836539323885, 0.9292868615863434, 0.0361446663506424],
  [0.0481771893596242, 0.2642395317527308, 0.6335478284694309],
];

const OKLMS_PRIME_TO_OKLAB: Mat3 = [
  [0.210454268309314, 0.7936177747023054, -0.0040720430116193],
  [1.9779985324311684, -2.4285922420485799, 0.450593709617411],
  [0.0259040424655478, 0.7827717124575296, -0.8086757549230774],
];

const OKLAB_TO_OKLMS_PRIME: Mat3 = [
  [1.0, 0.3963377773761749, 0.2158037573099136],
  [1.0, -0.1055613458156586, -0.0638541728258133],
  [1.0, -0.0894841775298119, -1.2914855480194092],
];

const OKLMS_TO_XYZ_D65: Mat3 = [
  [1.2268798758459243, -0.5578149944602171, 0.2813910456659647],
  [-0.0405757452148008, 1.112286803280317, -0.0717110580655164],
  [-0.0763729366746601, -0.4214933324022432, 1.5869240198367816],
];

// Machado, Oliveira & Fernandes (2009) severity 1.0 linear sRGB CVD matrices
const CVD_MATRICES: Readonly<Record<ColorVisionDeficiency, Mat3>> = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

// ---------------------------------------------------------------------------
// Low-level math helpers
// ---------------------------------------------------------------------------

function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  return value < min ? min : value > max ? max : value;
}

function wrapHue(hue: number): number {
  if (!Number.isFinite(hue)) return 0;
  const wrapped = ((hue % 360) + 360) % 360;
  return wrapped === 360 ? 0 : wrapped;
}

function mulMat3(m: Mat3, v: Vec3): Vec3 {
  const [x, y, z] = v;
  return [
    m[0][0] * x + m[0][1] * y + m[0][2] * z,
    m[1][0] * x + m[1][1] * y + m[1][2] * z,
    m[2][0] * x + m[2][1] * y + m[2][2] * z,
  ];
}

function linearToSrgbChannel(c: number): number {
  const sign = c < 0 ? -1 : 1;
  const abs = Math.abs(c);
  return abs <= 0.0031308
    ? c * 12.92
    : sign * (1.055 * Math.pow(abs, 1 / 2.4) - 0.055);
}

function srgbChannelToLinear(c: number): number {
  const sign = c < 0 ? -1 : 1;
  const abs = Math.abs(c);
  return abs <= 0.04045
    ? c / 12.92
    : sign * Math.pow((abs + 0.055) / 1.055, 2.4);
}

function makeLch(L: number, C: number, H: number, A?: number): LchColor {
  const cL = clamp(L, 0, 100);
  const cC = clamp(C, 0, 132);
  const cH = wrapHue(H);
  if (A === undefined) {
    return [cL, cC, cH];
  }
  return [cL, cC, cH, clamp(A, 0, 1)];
}

function formatNumber(n: number, decimals = 4): string {
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(n * factor) / factor;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

// ---------------------------------------------------------------------------
// CIE LCH <-> Lab <-> XYZ (D50) <-> D65 <-> sRGB / Display-P3 / OKLCH
// ---------------------------------------------------------------------------

/** Convert CIE LCH to CIE Lab `[L, a, b]`. */
export function lchToLab(lch: LchColor): Vec3 {
  const [L, C, H] = lch;
  const rad = H * DEG_TO_RAD;
  return [L, C * Math.cos(rad), C * Math.sin(rad)];
}

/** Convert CIE Lab `[L, a, b]` to CIE LCH. */
export function labToLch(lab: Vec3, alpha?: number): LchColor {
  const [L, a, b] = lab;
  const C = Math.hypot(a, b);
  const H = C < 1e-7 ? 0 : wrapHue(Math.atan2(b, a) * RAD_TO_DEG);
  return makeLch(L, C, H, alpha);
}

/** Convert CIE Lab `[L, a, b]` to CIE XYZ (D50). */
export function labToXyzD50(lab: Vec3): Vec3 {
  const [L, a, b] = lab;
  const fy = (L + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;

  const fx3 = fx * fx * fx;
  const fz3 = fz * fz * fz;

  const xr = fx3 > LAB_EPSILON ? fx3 : (116 * fx - 16) / LAB_KAPPA;
  const yr = L > 8 ? fy * fy * fy : L / LAB_KAPPA;
  const zr = fz3 > LAB_EPSILON ? fz3 : (116 * fz - 16) / LAB_KAPPA;

  return [xr * D50_WHITE[0], yr * D50_WHITE[1], zr * D50_WHITE[2]];
}

/** Convert CIE XYZ (D50) to CIE Lab `[L, a, b]`. */
export function xyzD50ToLab(xyz: Vec3): Vec3 {
  const xr = xyz[0] / D50_WHITE[0];
  const yr = xyz[1] / D50_WHITE[1];
  const zr = xyz[2] / D50_WHITE[2];

  const fx = xr > LAB_EPSILON ? Math.cbrt(xr) : (LAB_KAPPA * xr + 16) / 116;
  const fy = yr > LAB_EPSILON ? Math.cbrt(yr) : (LAB_KAPPA * yr + 16) / 116;
  const fz = zr > LAB_EPSILON ? Math.cbrt(zr) : (LAB_KAPPA * zr + 16) / 116;

  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** Bradford chromatic adaptation from CIE XYZ (D50) to CIE XYZ (D65). */
export function xyzD50ToD65(xyz: Vec3): Vec3 {
  return mulMat3(BRADFORD_D50_TO_D65, xyz);
}

/** Bradford chromatic adaptation from CIE XYZ (D65) to CIE XYZ (D50). */
export function xyzD65ToD50(xyz: Vec3): Vec3 {
  return mulMat3(BRADFORD_D65_TO_D50, xyz);
}

/** Convert CIE LCH to CIE XYZ (D50). */
export function lchToXyzD50(lch: LchColor): Vec3 {
  return labToXyzD50(lchToLab(lch));
}

/** Convert CIE XYZ (D50) to CIE LCH. */
export function xyzD50ToLch(xyz: Vec3, alpha?: number): LchColor {
  return labToLch(xyzD50ToLab(xyz), alpha);
}

/** Convert CIE LCH to linear sRGB `[r, g, b]` (unclamped; may lie outside `[0, 1]`). */
export function lchToLinearSrgb(lch: LchColor): Vec3 {
  return mulMat3(XYZ_D65_TO_LINEAR_SRGB, xyzD50ToD65(lchToXyzD50(lch)));
}

/** Convert linear sRGB `[r, g, b]` to CIE LCH. */
export function linearSrgbToLch(rgb: Vec3, alpha?: number): LchColor {
  const xyzD65 = mulMat3(LINEAR_SRGB_TO_XYZ_D65, rgb);
  return xyzD50ToLch(xyzD65ToD50(xyzD65), alpha);
}

/** Convert CIE LCH to gamma-encoded sRGB `[r, g, b]` in `[0, 1]` (gamut-clamped). */
export function lchToSrgb(lch: LchColor): Vec3 {
  const inGamut = clampChroma(lch, "RGB");
  const [r, g, b] = lchToLinearSrgb(inGamut);
  return [
    clamp(linearToSrgbChannel(r), 0, 1),
    clamp(linearToSrgbChannel(g), 0, 1),
    clamp(linearToSrgbChannel(b), 0, 1),
  ];
}

/** Convert gamma-encoded sRGB `[r, g, b]` in `[0, 1]` to CIE LCH. */
export function srgbToLch(rgb: Vec3, alpha?: number): LchColor {
  return linearSrgbToLch(
    [
      srgbChannelToLinear(rgb[0]),
      srgbChannelToLinear(rgb[1]),
      srgbChannelToLinear(rgb[2]),
    ],
    alpha,
  );
}

/** Convert CIE LCH to linear Display-P3 `[r, g, b]` (unclamped). */
export function lchToLinearP3(lch: LchColor): Vec3 {
  return mulMat3(XYZ_D65_TO_LINEAR_P3, xyzD50ToD65(lchToXyzD50(lch)));
}

/** Convert linear Display-P3 `[r, g, b]` to CIE LCH. */
export function linearP3ToLch(p3: Vec3, alpha?: number): LchColor {
  const xyzD65 = mulMat3(LINEAR_P3_TO_XYZ_D65, p3);
  return xyzD50ToLch(xyzD65ToD50(xyzD65), alpha);
}

/** Convert gamma-encoded Display-P3 `[r, g, b]` in `[0, 1]` to CIE LCH. */
export function displayP3ToLch(p3: Vec3, alpha?: number): LchColor {
  return linearP3ToLch(
    [
      srgbChannelToLinear(p3[0]),
      srgbChannelToLinear(p3[1]),
      srgbChannelToLinear(p3[2]),
    ],
    alpha,
  );
}

/** Convert CIE LCH to OKLCH `[L (0..1), C, H, A?]`. */
export function lchToOklch(lch: LchColor): OklchColor {
  const xyzD65 = xyzD50ToD65(lchToXyzD50(lch));
  const [l, m, s] = mulMat3(XYZ_D65_TO_OKLMS, xyzD65);
  const [L, a, b] = mulMat3(OKLMS_PRIME_TO_OKLAB, [
    Math.cbrt(l),
    Math.cbrt(m),
    Math.cbrt(s),
  ]);
  const C = Math.hypot(a, b);
  const H = C < 1e-7 ? 0 : wrapHue(Math.atan2(b, a) * RAD_TO_DEG);
  const cL = clamp(L, 0, 1);
  return lch[3] === undefined ? [cL, C, H] : [cL, C, H, clamp(lch[3], 0, 1)];
}

/** Convert OKLCH `[L (0..1), C, H, A?]` to CIE LCH. */
export function oklchToLch(oklch: OklchColor): LchColor {
  const [L, C, H, A] = oklch;
  const rad = H * DEG_TO_RAD;
  const [lp, mp, sp] = mulMat3(OKLAB_TO_OKLMS_PRIME, [
    L,
    C * Math.cos(rad),
    C * Math.sin(rad),
  ]);
  const xyzD65 = mulMat3(OKLMS_TO_XYZ_D65, [
    lp * lp * lp,
    mp * mp * mp,
    sp * sp * sp,
  ]);
  return xyzD50ToLch(xyzD65ToD50(xyzD65), A);
}

// ---------------------------------------------------------------------------
// Gamut checking & chroma clamping
// ---------------------------------------------------------------------------

function isInGamut(lch: LchColor, gamut: "RGB" | "P3"): boolean {
  const [r, g, b] = gamut === "P3" ? lchToLinearP3(lch) : lchToLinearSrgb(lch);
  const eps = 1e-6;
  return (
    r >= -eps &&
    r <= 1 + eps &&
    g >= -eps &&
    g <= 1 + eps &&
    b >= -eps &&
    b <= 1 + eps
  );
}

/**
 * Binary-search chroma clamping preserving lightness `L` and hue `H` so the
 * color lies cleanly inside the target gamut (`"RGB"` sRGB or `"P3"` Display-P3).
 */
export function clampChroma(
  lch: LchColor,
  gamut: "RGB" | "P3" = "RGB",
): LchColor {
  const L = clamp(lch[0], 0, 100);
  const C = clamp(lch[1], 0, 132);
  const H = wrapHue(lch[2]);
  const A = lch[3];

  if (C <= 0 || L <= 0 || L >= 100) {
    return makeLch(L, 0, H, A);
  }

  const normalized = makeLch(L, C, H, A);
  if (isInGamut(normalized, gamut)) {
    return normalized;
  }

  let lo = 0;
  let hi = C;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) * 0.5;
    if (isInGamut([L, mid, H], gamut)) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return makeLch(L, lo, H, A);
}

// ---------------------------------------------------------------------------
// CSS parsing, serialization & runtime gamut detection
// ---------------------------------------------------------------------------

function parseAngle(token: string): number {
  const trimmed = token.trim().toLowerCase();
  if (trimmed.endsWith("deg")) return Number.parseFloat(trimmed.slice(0, -3));
  if (trimmed.endsWith("grad")) {
    return Number.parseFloat(trimmed.slice(0, -4)) * 0.9;
  }
  if (trimmed.endsWith("rad")) {
    return Number.parseFloat(trimmed.slice(0, -3)) * RAD_TO_DEG;
  }
  if (trimmed.endsWith("turn")) {
    return Number.parseFloat(trimmed.slice(0, -4)) * 360;
  }
  return Number.parseFloat(trimmed);
}

function parseAlphaToken(token: string): number {
  const trimmed = token.trim();
  if (trimmed.endsWith("%")) {
    return clamp(Number.parseFloat(trimmed.slice(0, -1)) / 100, 0, 1);
  }
  return clamp(Number.parseFloat(trimmed), 0, 1);
}

function parseRgbChannel(token: string): number {
  const trimmed = token.trim();
  if (trimmed.endsWith("%")) {
    return clamp(Number.parseFloat(trimmed.slice(0, -1)) / 100, 0, 1);
  }
  return clamp(Number.parseFloat(trimmed) / 255, 0, 1);
}

function splitFunctionalArgs(body: string): {
  readonly channels: readonly string[];
  readonly alpha: string | undefined;
} {
  const slashParts = body.split("/");
  if (slashParts.length > 2) {
    throw new Error(`Invalid CSS color syntax: "${body}"`);
  }
  const channelPart = slashParts[0]?.trim() ?? "";
  const alphaPart = slashParts[1]?.trim();

  if (channelPart.includes(",")) {
    const parts = channelPart
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (alphaPart !== undefined) {
      return { channels: parts, alpha: alphaPart };
    }
    if (parts.length === 4) {
      return { channels: parts.slice(0, 3), alpha: parts[3] };
    }
    return { channels: parts, alpha: undefined };
  }

  const parts = channelPart.split(/\s+/).filter((s) => s.length > 0);
  return { channels: parts, alpha: alphaPart };
}

/**
 * Parse a CSS color string (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`,
 * `rgb()`, `rgba()`, `lch()`, `oklch()`, `color(display-p3 ...)`) into `LchColor`.
 */
export function fromCss(css: string): LchColor {
  const raw = css.trim();
  if (!raw) {
    throw new Error("Empty CSS color string");
  }

  if (raw.startsWith("#")) {
    const hex = raw.slice(1);
    if (!/^[0-9a-fA-F]+$/.test(hex)) {
      throw new Error(`Invalid hex color: "${css}"`);
    }
    if (hex.length === 3 || hex.length === 4) {
      const r = Number.parseInt(hex[0]! + hex[0]!, 16) / 255;
      const g = Number.parseInt(hex[1]! + hex[1]!, 16) / 255;
      const b = Number.parseInt(hex[2]! + hex[2]!, 16) / 255;
      const a =
        hex.length === 4
          ? Number.parseInt(hex[3]! + hex[3]!, 16) / 255
          : undefined;
      return srgbToLch([r, g, b], a);
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = Number.parseInt(hex.slice(0, 2), 16) / 255;
      const g = Number.parseInt(hex.slice(2, 4), 16) / 255;
      const b = Number.parseInt(hex.slice(4, 6), 16) / 255;
      const a =
        hex.length === 8
          ? Number.parseInt(hex.slice(6, 8), 16) / 255
          : undefined;
      return srgbToLch([r, g, b], a);
    }
    throw new Error(`Unsupported hex color length: "${css}"`);
  }

  const fnMatch = /^([a-zA-Z0-9-]+)\(([^)]+)\)$/.exec(raw);
  if (!fnMatch) {
    throw new Error(`Unsupported CSS color format: "${css}"`);
  }

  const fnName = fnMatch[1]!.toLowerCase();
  const body = fnMatch[2]!.trim();

  if (fnName === "rgb" || fnName === "rgba") {
    const { channels, alpha } = splitFunctionalArgs(body);
    if (channels.length !== 3) {
      throw new Error(`Invalid ${fnName}() channel count: "${css}"`);
    }
    const r = parseRgbChannel(channels[0]!);
    const g = parseRgbChannel(channels[1]!);
    const b = parseRgbChannel(channels[2]!);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
      throw new Error(`Invalid ${fnName}() numeric channel: "${css}"`);
    }
    const a = alpha !== undefined ? parseAlphaToken(alpha) : undefined;
    if (a !== undefined && Number.isNaN(a)) {
      throw new Error(`Invalid ${fnName}() alpha: "${css}"`);
    }
    return srgbToLch([r, g, b], a);
  }

  if (fnName === "lch") {
    const { channels, alpha } = splitFunctionalArgs(body);
    if (channels.length !== 3) {
      throw new Error(`Invalid lch() channel count: "${css}"`);
    }
    const lRaw = channels[0]!;
    const cRaw = channels[1]!;
    const L = lRaw.endsWith("%")
      ? Number.parseFloat(lRaw.slice(0, -1))
      : Number.parseFloat(lRaw);
    const C = cRaw.endsWith("%")
      ? (Number.parseFloat(cRaw.slice(0, -1)) / 100) * 150
      : Number.parseFloat(cRaw);
    const H = parseAngle(channels[2]!);
    if (Number.isNaN(L) || Number.isNaN(C) || Number.isNaN(H)) {
      throw new Error(`Invalid lch() numeric channel: "${css}"`);
    }
    const a = alpha !== undefined ? parseAlphaToken(alpha) : undefined;
    if (a !== undefined && Number.isNaN(a)) {
      throw new Error(`Invalid lch() alpha: "${css}"`);
    }
    return makeLch(L, C, H, a);
  }

  if (fnName === "oklch") {
    const { channels, alpha } = splitFunctionalArgs(body);
    if (channels.length !== 3) {
      throw new Error(`Invalid oklch() channel count: "${css}"`);
    }
    const lRaw = channels[0]!;
    const cRaw = channels[1]!;
    const L = lRaw.endsWith("%")
      ? Number.parseFloat(lRaw.slice(0, -1)) / 100
      : Number.parseFloat(lRaw);
    const C = cRaw.endsWith("%")
      ? (Number.parseFloat(cRaw.slice(0, -1)) / 100) * 0.4
      : Number.parseFloat(cRaw);
    const H = parseAngle(channels[2]!);
    if (Number.isNaN(L) || Number.isNaN(C) || Number.isNaN(H)) {
      throw new Error(`Invalid oklch() numeric channel: "${css}"`);
    }
    const a = alpha !== undefined ? parseAlphaToken(alpha) : undefined;
    return oklchToLch(a === undefined ? [L, C, H] : [L, C, H, a]);
  }

  if (fnName === "color") {
    const { channels, alpha } = splitFunctionalArgs(body);
    if (channels.length !== 4 || channels[0]!.toLowerCase() !== "display-p3") {
      throw new Error(`Unsupported color() space: "${css}"`);
    }
    const parseP3 = (token: string): number =>
      token.endsWith("%")
        ? clamp(Number.parseFloat(token.slice(0, -1)) / 100, 0, 1)
        : clamp(Number.parseFloat(token), 0, 1);
    const r = parseP3(channels[1]!);
    const g = parseP3(channels[2]!);
    const b = parseP3(channels[3]!);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
      throw new Error(`Invalid color(display-p3) channel: "${css}"`);
    }
    const a = alpha !== undefined ? parseAlphaToken(alpha) : undefined;
    return displayP3ToLch([r, g, b], a);
  }

  throw new Error(`Unsupported CSS color function "${fnName}": "${css}"`);
}

/** Convert an `LchColor` to an sRGB hex string (`#rrggbb` or `#rrggbbaa`). */
export function lchToRgbHex(lch: LchColor): string {
  const [r, g, b] = lchToSrgb(lch);
  const toHex = (v: number): string =>
    clamp(Math.round(v * 255), 0, 255)
      .toString(16)
      .padStart(2, "0");

  const base = `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  const alpha = lch[3];
  if (alpha !== undefined && alpha < 1 - 1e-4) {
    return `${base}${toHex(clamp(alpha, 0, 1))}`;
  }
  return base;
}

/** Convert an `LchColor` to a CSS `color(display-p3 r g b [/ a])` string. */
export function lchToDisplayP3(lch: LchColor): string {
  const clamped = clampChroma(lch, "P3");
  const [lr, lg, lb] = lchToLinearP3(clamped);
  const r = clamp(linearToSrgbChannel(lr), 0, 1);
  const g = clamp(linearToSrgbChannel(lg), 0, 1);
  const b = clamp(linearToSrgbChannel(lb), 0, 1);
  const alpha = clamped[3];
  const rgbPart = `${formatNumber(r, 4)} ${formatNumber(g, 4)} ${formatNumber(b, 4)}`;
  if (alpha !== undefined && alpha < 1 - 1e-4) {
    return `color(display-p3 ${rgbPart} / ${formatNumber(clamp(alpha, 0, 1), 4)})`;
  }
  return `color(display-p3 ${rgbPart})`;
}

/** Format an `LchColor` in the requested CSS `ColorFormat` (`"LCH"`, `"P3"`, or `"RGB"`). */
export function toCss(format: ColorFormat, lch: LchColor): string {
  if (format === "LCH") {
    const L = clamp(lch[0], 0, 100);
    const C = clamp(lch[1], 0, 132);
    const H = wrapHue(lch[2]);
    const alpha = lch[3];
    const core = `${formatNumber(L, 3)} ${formatNumber(C, 3)} ${formatNumber(H, 3)}`;
    if (alpha !== undefined && alpha < 1 - 1e-4) {
      return `lch(${core} / ${formatNumber(clamp(alpha, 0, 1), 4)})`;
    }
    return `lch(${core})`;
  }
  if (format === "P3") {
    return lchToDisplayP3(lch);
  }
  const alpha = lch[3];
  if (alpha !== undefined && alpha < 1 - 1e-4) {
    const [r, g, b] = lchToSrgb(lch);
    return `rgba(${clamp(Math.round(r * 255), 0, 255)}, ${clamp(Math.round(g * 255), 0, 255)}, ${clamp(Math.round(b * 255), 0, 255)}, ${formatNumber(clamp(alpha, 0, 1), 4)})`;
  }
  return lchToRgbHex(lch);
}

/**
 * SSR-safe runtime detection of the highest-fidelity CSS color format supported
 * by the current environment (`"LCH"` > `"P3"` > `"RGB"`).
 */
export function detectColorFormat(): ColorFormat {
  const cssApi = (
    globalThis as {
      readonly CSS?: {
        readonly supports?: (property: string, value: string) => boolean;
      };
    }
  ).CSS;

  if (typeof cssApi?.supports !== "function") {
    return "RGB";
  }
  try {
    if (cssApi.supports("color", "lch(50 50 180)")) {
      return "LCH";
    }
    if (cssApi.supports("color", "color(display-p3 1 0 0)")) {
      return "P3";
    }
  } catch {
    return "RGB";
  }
  return "RGB";
}

// ---------------------------------------------------------------------------
// Perceptual manipulation: adjust, adjustTo, mix, composite, getTextColor
// ---------------------------------------------------------------------------

function unpackAdjustment(patch: LchAdjustment): LchChannelPatch {
  if (Array.isArray(patch)) {
    return { l: patch[0], c: patch[1], h: patch[2], a: patch[3] };
  }
  return patch as LchChannelPatch;
}

/**
 * Relative channel adjustment with clamped bounds
 * (`L ∈ [0, 100]`, `C ∈ [0, 132]`, `H ∈ [0, 360]`, `A ∈ [0, 1]`).
 */
export function adjust(lch: LchColor, delta: LchAdjustment): LchColor {
  const d = unpackAdjustment(delta);
  const L = clamp(lch[0] + (d.l ?? 0), 0, 100);
  const C = clamp(lch[1] + (d.c ?? 0), 0, 132);
  const H = wrapHue(lch[2] + (d.h ?? 0));

  if (d.a !== undefined) {
    const baseA = lch[3] ?? 1;
    return [L, C, H, clamp(baseA + d.a, 0, 1)];
  }
  return lch[3] === undefined ? [L, C, H] : [L, C, H, clamp(lch[3], 0, 1)];
}

/**
 * Absolute channel override with clamped bounds
 * (`L ∈ [0, 100]`, `C ∈ [0, 132]`, `H ∈ [0, 360]`, `A ∈ [0, 1]`).
 */
export function adjustTo(lch: LchColor, target: LchAdjustment): LchColor {
  const t = unpackAdjustment(target);
  const L = clamp(t.l ?? lch[0], 0, 100);
  const C = clamp(t.c ?? lch[1], 0, 132);
  const H = wrapHue(t.h ?? lch[2]);

  if (t.a !== undefined) {
    return [L, C, H, clamp(t.a, 0, 1)];
  }
  return lch[3] === undefined ? [L, C, H] : [L, C, H, clamp(lch[3], 0, 1)];
}

/**
 * Perceptual linear interpolation in CIE XYZ (D50) space with linear alpha.
 * `t = 0` returns `a`; `t = 1` returns `b`.
 */
export function mix(a: LchColor, b: LchColor, t: number): LchColor {
  const w = clamp(t, 0, 1);
  const [ax, ay, az] = lchToXyzD50(a);
  const [bx, by, bz] = lchToXyzD50(b);
  const xyz: Vec3 = [
    ax + (bx - ax) * w,
    ay + (by - ay) * w,
    az + (bz - az) * w,
  ];

  const hasAlpha = a[3] !== undefined || b[3] !== undefined;
  const alpha = hasAlpha
    ? clamp((a[3] ?? 1) + ((b[3] ?? 1) - (a[3] ?? 1)) * w, 0, 1)
    : undefined;

  return xyzD50ToLch(xyz, alpha);
}

/**
 * Porter-Duff `source-over` alpha compositing in sRGB, returning the baked LCH color.
 */
export function composite(fg: LchColor, bg: LchColor): LchColor {
  const fa = clamp(fg[3] ?? 1, 0, 1);
  const ba = clamp(bg[3] ?? 1, 0, 1);
  const outA = fa + ba * (1 - fa);
  if (outA <= 1e-7) {
    return [0, 0, 0, 0];
  }

  const [fr, fgG, fb] = lchToSrgb(fg);
  const [br, bgG, bb] = lchToSrgb(bg);

  const outR = (fr * fa + br * ba * (1 - fa)) / outA;
  const outG = (fgG * fa + bgG * ba * (1 - fa)) / outA;
  const outB = (fb * fa + bb * ba * (1 - fa)) / outA;

  return srgbToLch([outR, outG, outB], outA >= 1 - 1e-6 ? undefined : outA);
}

/**
 * Chroma-compensated ink polarity flip:
 * `L - C * 0.075 > 65 ? 0 : 100`, with halved chroma and preserved hue.
 */
export function getTextColor(lch: LchColor): LchColor {
  const [L, C, H] = lch;
  const outL = L - C * 0.075 > 65 ? 0 : 100;
  const outC = clamp(Math.min(C / 2, C), 0, 132);
  return [outL, outC, wrapHue(H)];
}

// ---------------------------------------------------------------------------
// APCA-W3 contrast & solver
// ---------------------------------------------------------------------------

function apcaLuminance(lch: LchColor): number {
  const [r, g, b] = lchToSrgb(lch);
  return (
    0.2126729 * Math.pow(r, 2.4) +
    0.7151522 * Math.pow(g, 2.4) +
    0.072175 * Math.pow(b, 2.4)
  );
}

function apcaSoftClamp(y: number): number {
  return y > 0.022 ? y : y + Math.pow(0.022 - y, 1.414);
}

/**
 * Signed APCA-W3 (`0.0.98G-4g`) perceptual lightness contrast `Lc`.
 * Positive values indicate dark text on light background; negative values
 * indicate light text on dark background.
 */
export function apcaContrastSigned(fg: LchColor, bg: LchColor): number {
  const effectiveFg =
    fg[3] !== undefined && fg[3] < 1 - 1e-6 ? composite(fg, bg) : fg;
  const yTxt = apcaSoftClamp(apcaLuminance(effectiveFg));
  const yBg = apcaSoftClamp(apcaLuminance(bg));

  if (Math.abs(yBg - yTxt) < 0.0005) {
    return 0;
  }

  if (yBg > yTxt) {
    // Dark text on light background
    const sapc = (Math.pow(yBg, 0.56) - Math.pow(yTxt, 0.57)) * 1.14;
    if (sapc < 0.1) return 0;
    return (sapc - 0.027) * 100;
  }

  // Light text on dark background
  const sapc = (Math.pow(yBg, 0.65) - Math.pow(yTxt, 0.62)) * 1.14;
  if (sapc > -0.1) return 0;
  return (sapc + 0.027) * 100;
}

/**
 * Non-negative APCA-W3 perceptual contrast magnitude (`|Lc|`, range `0..~108`).
 */
export function apcaContrast(fg: LchColor, bg: LchColor): number {
  return Math.abs(apcaContrastSigned(fg, bg));
}

const CHROMA_STEPS: readonly number[] = [1, 0.75, 0.5, 0.25, 0];

/**
 * Solve for an in-gamut background color at the given `hue` that achieves at
 * least `minApca` APCA contrast against `fg`. Binary-searches `L ∈ [0, 100]`,
 * stepping chroma multipliers `[1, 0.75, 0.5, 0.25, 0]` if needed.
 */
export function solveApcaBackground(
  hue: number,
  fg: LchColor,
  minApca = 38,
  options?: ApcaSolveOptions,
): LchColor {
  const h = wrapHue(hue);
  const baseChroma = clamp(options?.targetChroma ?? 48, 0, 132);
  const preferDark = options?.preferDark ?? fg[0] > 50;
  const targetL = options?.targetL;
  const required = minApca + 0.25; // tiny margin so hex quantization stays > minApca

  const searchSide = (darkSide: boolean, chroma: number): LchColor | null => {
    if (targetL !== undefined) {
      const anchor = clampChroma([clamp(targetL, 0, 100), chroma, h], "RGB");
      if (apcaContrast(fg, anchor) >= required) {
        return anchor;
      }
    }

    const extremeL = darkSide ? 0 : 100;
    const extreme = clampChroma([extremeL, chroma, h], "RGB");
    if (apcaContrast(fg, extreme) < required) {
      return null;
    }

    // Binary search between the extreme (guaranteed >= required) and the
    // starting point (targetL or fg[0]) to stay as close as possible to targetL
    // while maintaining >= required APCA contrast.
    let good = extremeL;
    let bad =
      targetL !== undefined
        ? clamp(targetL, 0, 100)
        : clamp(fg[0], 0, 100);

    // Ensure `bad` actually lies on the opposite side of `good`
    if (darkSide && bad < good) bad = clamp(fg[0], 0, 100);
    if (!darkSide && bad > good) bad = clamp(fg[0], 0, 100);

    let best = extreme;
    for (let i = 0; i < 28; i++) {
      const mid = (good + bad) * 0.5;
      const candidate = clampChroma([mid, chroma, h], "RGB");
      if (apcaContrast(fg, candidate) >= required) {
        good = mid;
        best = candidate;
      } else {
        bad = mid;
      }
    }
    return best;
  };

  const sides: readonly boolean[] = [preferDark, !preferDark];
  for (const darkSide of sides) {
    for (const mult of CHROMA_STEPS) {
      const found = searchSide(darkSide, baseChroma * mult);
      if (found !== null) {
        return found;
      }
    }
  }

  // Fallback to pure black or pure white, whichever maximizes contrast
  const black: LchColor = [0, 0, h];
  const white: LchColor = [100, 0, h];
  return apcaContrast(fg, black) >= apcaContrast(fg, white) ? black : white;
}

// ---------------------------------------------------------------------------
// WCAG 2.1 contrast & solver
// ---------------------------------------------------------------------------

/** WCAG 2.1 relative luminance in `[0, 1]`. */
export function relativeLuminance(lch: LchColor): number {
  const [r, g, b] = lchToSrgb(lch);
  const rl = srgbChannelToLinear(r);
  const gl = srgbChannelToLinear(g);
  const bl = srgbChannelToLinear(b);
  return 0.2126 * rl + 0.7152 * gl + 0.0722 * bl;
}

/** WCAG 2.1 contrast ratio in `[1, 21]`. */
export function wcagContrast(fg: LchColor, bg: LchColor): number {
  const effectiveFg =
    fg[3] !== undefined && fg[3] < 1 - 1e-6 ? composite(fg, bg) : fg;
  const l1 = relativeLuminance(effectiveFg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Adjusts `bg` lightness (and steps chroma `[1, 0.75, 0.5, 0.25, 0]` if needed)
 * via binary search to guarantee `wcagContrast(fg, result) >= minRatio`.
 */
export function solveWcagBackground(
  bg: LchColor,
  fg: LchColor,
  minRatio = 4.5,
): LchColor {
  const initial = clampChroma(bg, "RGB");
  const required = minRatio + 0.05;
  if (wcagContrast(fg, initial) >= minRatio) {
    return initial;
  }

  const h = wrapHue(bg[2]);
  const baseC = clamp(bg[1], 0, 132);
  const preferDark = bg[0] < fg[0] || (bg[0] === fg[0] && fg[0] > 50);

  const searchSide = (darkSide: boolean, chroma: number): LchColor | null => {
    const extremeL = darkSide ? 0 : 100;
    const extreme = clampChroma([extremeL, chroma, h], "RGB");
    if (wcagContrast(fg, extreme) < required) {
      return null;
    }

    let good = extremeL;
    let bad = clamp(bg[0], 0, 100);
    let best = extreme;
    for (let i = 0; i < 28; i++) {
      const mid = (good + bad) * 0.5;
      const candidate = clampChroma([mid, chroma, h], "RGB");
      if (wcagContrast(fg, candidate) >= required) {
        good = mid;
        best = candidate;
      } else {
        bad = mid;
      }
    }
    return best;
  };

  for (const darkSide of [preferDark, !preferDark]) {
    for (const mult of CHROMA_STEPS) {
      const found = searchSide(darkSide, baseC * mult);
      if (found !== null) {
        return bg[3] === undefined ? found : [found[0], found[1], found[2], bg[3]];
      }
    }
  }

  const black: LchColor = [0, 0, h];
  const white: LchColor = [100, 0, h];
  const fallback =
    wcagContrast(fg, black) >= wcagContrast(fg, white) ? black : white;
  return bg[3] === undefined
    ? fallback
    : [fallback[0], fallback[1], fallback[2], bg[3]];
}

// ---------------------------------------------------------------------------
// CIEDE2000 perceptual color difference (Sharma, Wu & Dalal 2005)
// ---------------------------------------------------------------------------

/** Complete CIEDE2000 perceptual color distance (`kL = kC = kH = 1`). */
export function deltaE2000(a: LchColor, b: LchColor): number {
  const [L1, a1, b1] = lchToLab(a);
  const [L2, a2, b2] = lchToLab(b);

  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cbar = (C1 + C2) * 0.5;
  const Cbar7 = Math.pow(Cbar, 7);
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + POW_25_7)));

  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);

  const h1p = C1p < 1e-10 ? 0 : wrapHue(Math.atan2(b1, a1p) * RAD_TO_DEG);
  const h2p = C2p < 1e-10 ? 0 : wrapHue(Math.atan2(b2, a2p) * RAD_TO_DEG);

  const dLp = L2 - L1;
  const dCp = C2p - C1p;

  const cProd = C1p * C2p;
  let dhp: number;
  if (cProd === 0) {
    dhp = 0;
  } else {
    const diff = h2p - h1p;
    if (Math.abs(diff) <= 180) {
      dhp = diff;
    } else if (diff > 180) {
      dhp = diff - 360;
    } else {
      dhp = diff + 360;
    }
  }

  const dHp = 2 * Math.sqrt(cProd) * Math.sin(dhp * 0.5 * DEG_TO_RAD);

  const Lbarp = (L1 + L2) * 0.5;
  const Cbarp = (C1p + C2p) * 0.5;

  let Hbarp: number;
  if (cProd === 0) {
    Hbarp = h1p + h2p;
  } else if (Math.abs(h1p - h2p) <= 180) {
    Hbarp = (h1p + h2p) * 0.5;
  } else if (h1p + h2p < 360) {
    Hbarp = (h1p + h2p + 360) * 0.5;
  } else {
    Hbarp = (h1p + h2p - 360) * 0.5;
  }

  const T =
    1 -
    0.17 * Math.cos((Hbarp - 30) * DEG_TO_RAD) +
    0.24 * Math.cos(2 * Hbarp * DEG_TO_RAD) +
    0.32 * Math.cos((3 * Hbarp + 6) * DEG_TO_RAD) -
    0.2 * Math.cos((4 * Hbarp - 63) * DEG_TO_RAD);

  const dTheta = 30 * Math.exp(-Math.pow((Hbarp - 275) / 25, 2));
  const Cbarp7 = Math.pow(Cbarp, 7);
  const RC = 2 * Math.sqrt(Cbarp7 / (Cbarp7 + POW_25_7));

  const lTerm = (Lbarp - 50) * (Lbarp - 50);
  const SL = 1 + (0.015 * lTerm) / Math.sqrt(20 + lTerm);
  const SC = 1 + 0.045 * Cbarp;
  const SH = 1 + 0.015 * Cbarp * T;
  const RT = -Math.sin(2 * dTheta * DEG_TO_RAD) * RC;

  const tL = dLp / SL;
  const tC = dCp / SC;
  const tH = dHp / SH;

  return Math.sqrt(Math.max(0, tL * tL + tC * tC + tH * tH + RT * tC * tH));
}

// ---------------------------------------------------------------------------
// Color Vision Deficiency simulation (Machado et al. 2009)
// ---------------------------------------------------------------------------

/**
 * Simulates complete dichromatic Color Vision Deficiency (`protanopia`,
 * `deuteranopia`, or `tritanopia`) in linear sRGB space and converts back to LCH.
 */
export function simulateColorVisionDeficiency(
  lch: LchColor,
  type: ColorVisionDeficiency,
): LchColor {
  const [lr, lg, lb] = lchToLinearSrgb(clampChroma(lch, "RGB"));
  const clampedLin: Vec3 = [
    clamp(lr, 0, 1),
    clamp(lg, 0, 1),
    clamp(lb, 0, 1),
  ];
  const [sr, sg, sb] = mulMat3(CVD_MATRICES[type], clampedLin);
  return linearSrgbToLch(
    [clamp(sr, 0, 1), clamp(sg, 0, 1), clamp(sb, 0, 1)],
    lch[3],
  );
}
