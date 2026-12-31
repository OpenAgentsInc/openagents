/**
 * Canonical **Coder Noir** palette for OpenAgents Desktop (Electron + StyleX)
 * and OpenAgents Mobile (Nitro UI), ported faithfully from `openagents` commit
 * `5f806e672d` (`components/skin/noir.coax` & `components/skin/noir-phone.coax`).
 *
 * Pure neutral obsidian — zero slate/blue cast:
 * - Sidebar / outer shell (`surface0`): `#050505` (darker than main area)
 * - Main content area (`bg`): `#0A0A0A`
 * - Cards / code blocks (`card`): `#0E0E0E`
 * - Raised surfaces, bubbles, dialogs, menus (`surface1`): `#191919`
 * - Text inputs / composer (`surface2`): `#1E1E1E`
 * - Ink ramp: `#EDEDED` / `#818181` / `#656565`
 * - Borders: `#1B1B1B` (subtle) / `#2C2C2C` (hairline) / `#404040` (strong)
 * - Monochrome primary accent: `#EDEDED` on `#0A0A0A`
 */
export const CODER_NOIR = {
  shell: "#050505",
  background: "#0A0A0A",
  card: "#0E0E0E",
  raised: "#191919",
  input: "#1E1E1E",

  text: "#EDEDED",
  muted: "#818181",
  faint: "#656565",
  disabled: "rgba(237, 237, 237, 0.28)",

  borderSubtle: "#1B1B1B",
  border: "#2C2C2C",
  borderStrong: "#404040",
  cardEdge: "rgba(237, 237, 237, 0.11)",
  cardEdgeStrong: "rgba(237, 237, 237, 0.2)",
  specular: "rgba(237, 237, 237, 0.065)",

  solid: "#EDEDED",
  solidHover: "#F5F5F5",
  solidActive: "#C2C2C2",
  onSolid: "#0A0A0A",

  hover: "rgba(237, 237, 237, 0.08)",
  hoverStrong: "rgba(237, 237, 237, 0.16)",
  wash: "rgba(237, 237, 237, 0.22)",
  rowSelected: "#191919",
  selection: "rgba(237, 237, 237, 0.35)",
  focusRing: "rgba(237, 237, 237, 0.6)",
  backdrop: "rgba(5, 5, 5, 0.72)",
  backdropStrong: "rgba(5, 5, 5, 0.86)",

  danger: "#FF4D42",
  warning: "#E6C15C",
  success: "#9FD08A",
  blue: "#7FB2E8",
  cyan: "#74CFD1",
  magenta: "#D093D0",
  brightYellow: "#F2D47C",
  punctuation: "#C9C9C9",
} as const;

export const CODER_NOIR_SYNTAX = {
  comment: CODER_NOIR.muted,
  keyword: CODER_NOIR.magenta,
  string: CODER_NOIR.success,
  number: CODER_NOIR.warning,
  type: CODER_NOIR.cyan,
  function: CODER_NOIR.blue,
  operator: CODER_NOIR.punctuation,
  property: CODER_NOIR.brightYellow,
  plain: CODER_NOIR.text,
} as const;

export const THEME = {
  bg: CODER_NOIR.background,
  surface0: CODER_NOIR.shell,
  surface1: CODER_NOIR.raised,
  surface2: CODER_NOIR.input,
  card: CODER_NOIR.card,
  surfaceUser: CODER_NOIR.raised,
  glassFallback: "#191919E6",
  border: CODER_NOIR.border,
  borderStrong: CODER_NOIR.borderStrong,
  separator: CODER_NOIR.borderSubtle,
  cardEdge: CODER_NOIR.cardEdge,
  cardEdgeStrong: CODER_NOIR.cardEdgeStrong,
  specular: CODER_NOIR.specular,
  hover: CODER_NOIR.hover,
  rowSelected: CODER_NOIR.rowSelected,
  focusRing: CODER_NOIR.focusRing,
  backdrop: CODER_NOIR.backdrop,
  backdropStrong: CODER_NOIR.backdropStrong,

  inkPrimary: CODER_NOIR.text,
  inkSecondary: CODER_NOIR.muted,
  inkMuted: CODER_NOIR.faint,
  inkDisabled: CODER_NOIR.disabled,
  inkInverse: CODER_NOIR.onSolid,

  accent: CODER_NOIR.solid,
  accentBg: CODER_NOIR.raised,
  accentBorder: CODER_NOIR.borderStrong,

  verified: CODER_NOIR.blue,
  ok: CODER_NOIR.success,
  okBg: "#101E12",
  okBorder: "#1F3D24",

  danger: CODER_NOIR.danger,
  dangerBg: "#241010",
  dangerBorder: "#4D1D1A",

  warn: CODER_NOIR.warning,
  warnBg: "#231D0C",
  warnBorder: "#4A3C16",

  diffAddBg: "#101E12",
  diffAddInk: CODER_NOIR.success,
  diffAddGutter: CODER_NOIR.success,
  diffDelBg: "#241010",
  diffDelInk: CODER_NOIR.danger,
  diffDelGutter: CODER_NOIR.danger,
  diffHunkBg: "#141A22",
  diffHunkInk: CODER_NOIR.blue,
} as const;

export type ThemeTokenKey = keyof typeof THEME;

/**
 * Projects `THEME` into CSS custom properties (`--oa-bg`, `--oa-surface-0`, etc.)
 * for base stylesheets and non-StyleX web primitives.
 */
export function themeToCssVariables(): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const [key, value] of Object.entries(THEME)) {
    const kebab = key.replace(/([A-Z0-9])/g, "-$1").toLowerCase();
    vars[`--oa-${kebab}`] = value;
  }
  return vars;
}
