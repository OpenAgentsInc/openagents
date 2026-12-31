import * as stylex from "@stylexjs/stylex";

/**
 * Canonical StyleX `defineVars` groups for OpenAgents **Coder Noir**.
 *
 * Palette source: `openagents` commit `5f806e672d` (`components/skin/noir.coax`).
 */

export const noirColors = stylex.defineVars({
  shell: "#050505",
  bg: "#0A0A0A",
  card: "#0E0E0E",
  composerFrame: "#0C0C0C",
  composerBg: "#111111",
  composerBgFocus: "#131313",
  raised: "#191919",
  input: "#1E1E1E",
  popover: "#191919",

  ink: "#EDEDED",
  inkSecondary: "#818181",
  inkMuted: "#656565",
  inkInverse: "#0A0A0A",
  inkDisabled: "rgba(237, 237, 237, 0.28)",

  borderSubtle: "#1B1B1B",
  border: "#2C2C2C",
  borderStrong: "#404040",
  cardEdge: "rgba(237, 237, 237, 0.11)",
  cardEdgeStrong: "rgba(237, 237, 237, 0.2)",
  specular: "rgba(237, 237, 237, 0.065)",

  hover: "rgba(237, 237, 237, 0.08)",
  rowSelected: "#191919",
  wash: "rgba(237, 237, 237, 0.22)",
  selection: "rgba(237, 237, 237, 0.35)",
  focusRing: "rgba(237, 237, 237, 0.6)",

  accent: "#EDEDED",
  accentHover: "#F5F5F5",
  accentActive: "#C2C2C2",
  onAccent: "#0A0A0A",

  success: "#9FD08A",
  successBg: "#101E12",
  successBorder: "#1F3D24",
  danger: "#FF4D42",
  dangerBg: "#241010",
  dangerBorder: "#4D1D1A",
  warning: "#E6C15C",
  warningBg: "#231D0C",
  warningBorder: "#4A3C16",
  blue: "#7FB2E8",
  cyan: "#74CFD1",
  magenta: "#D093D0",
  punctuation: "#C9C9C9",
});

export const noirRadii = stylex.defineVars({
  xs: "6px",
  sm: "8px",
  md: "10px",
  lg: "12px",
  xl: "16px",
  composerFrame: "21px",
  composerInner: "17px",
  pill: "9999px",
});

export const noirSpace = stylex.defineVars({
  none: "0px",
  xs: "4px",
  sm: "8px",
  md: "12px",
  lg: "16px",
  xl: "24px",
  xxl: "32px",
  xxxl: "48px",
  hero: "64px",
});

export const noirType = stylex.defineVars({
  sans: '"Psionic Sans", "PsionicSans", sans-serif',
  mono: '"Psionic Mono", "PsionicMono", monospace',
  xs: "11px",
  sm: "12px",
  md: "13px",
  base: "14px",
  prose: "15px",
  title: "20px",
});

export const noirMotion = stylex.defineVars({
  expoOut: "cubic-bezier(0.16, 1, 0.3, 1)",
  fastOut: "cubic-bezier(0.215, 0.61, 0.355, 1)",
  fast: "110ms",
  regular: "180ms",
  slow: "320ms",
  weld: "500ms",
});
