import * as stylex from "@stylexjs/stylex";

/**
 * Canonical StyleX `defineVars` and `defineConsts` token contracts for OpenAgents
 * **Coder Noir**.
 *
 * Palette source: `openagents` commit `5f806e672d` (`components/skin/noir.coax`).
 */

const RETINA_MEDIA = "@media (min-device-pixel-ratio: 2), (min-resolution: 192dpi)";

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
  hoverSubtle: "rgba(237, 237, 237, 0.06)",
  hoverStrong: "rgba(237, 237, 237, 0.16)",
  rowSelected: "#191919",
  wash: "rgba(237, 237, 237, 0.22)",
  selection: "rgba(237, 237, 237, 0.35)",
  focusRing: "rgba(237, 237, 237, 0.6)",

  backdrop: "rgba(5, 5, 5, 0.72)",
  backdropStrong: "rgba(5, 5, 5, 0.86)",
  shadowTint: "rgba(0, 0, 0, 0.72)",
  surfaceTintFaint: "rgba(237, 237, 237, 0.025)",
  surfaceTintSubtle: "rgba(237, 237, 237, 0.045)",
  surfaceTintSoft: "rgba(237, 237, 237, 0.055)",
  surfaceTint: "rgba(237, 237, 237, 0.065)",
  surfaceActive: "rgba(237, 237, 237, 0.12)",
  chipBorder: "rgba(237, 237, 237, 0.25)",
  chipBorderHover: "rgba(237, 237, 237, 0.45)",

  accent: "#EDEDED",
  accentHover: "#F5F5F5",
  accentActive: "#C2C2C2",
  onAccent: "#0A0A0A",

  success: "#9FD08A",
  successBg: "#101E12",
  successBorder: "#1F3D24",
  danger: "#FF4D42",
  dangerBg: "#241010",
  dangerBgHover: "rgba(255, 77, 66, 0.25)",
  dangerBorder: "#4D1D1A",
  warning: "#E6C15C",
  warningBg: "#231D0C",
  warningBorder: "#4A3C16",
  warningTint: "rgba(230, 193, 92, 0.14)",
  warningTintHover: "rgba(230, 193, 92, 0.24)",
  blue: "#7FB2E8",
  blueBg: "#101924",
  blueBorder: "#1E334D",
  cyan: "#74CFD1",
  magenta: "#D093D0",
  punctuation: "#C9C9C9",
});

export const noirElevation = stylex.defineVars({
  shadowFocus: "0 0 0 1px rgba(237, 237, 237, 0.6)",
  shadowBorder: {
    default: "0 0 0 1px #2C2C2C",
    [RETINA_MEDIA]: "0 0 0 0.5px #424242",
  },
  shadowLow: "0px 0.5px 1px 1px rgba(0, 0, 0, 0.30)",
  shadowMedium:
    "0 3px 8px rgba(0, 0, 0, 0.50), 0 2px 5px rgba(0, 0, 0, 0.40), 0 1px 1px rgba(0, 0, 0, 0.30)",
  shadowHigh:
    "0 4px 40px rgba(0, 0, 0, 0.65), 0 3px 20px rgba(0, 0, 0, 0.55), 0 3px 12px rgba(0, 0, 0, 0.45), 0 2px 8px rgba(0, 0, 0, 0.38), 0 1px 1px rgba(0, 0, 0, 0.30)",
  shadowInset:
    "inset 0 1px 3px rgba(0, 0, 0, 0.55), inset 0 1px 1px rgba(0, 0, 0, 0.40), inset 0 0 0 1px rgba(237, 237, 237, 0.06)",
});

export const noirZIndex = stylex.defineConsts({
  base: 0,
  elevated: 10,
  stickyBar: 30,
  detailsPaneBackdrop: 80,
  detailsPane: 90,
  detailsPaneHandle: 91,
  sidebarBackdrop: 95,
  sidebar: 96,
  sidebarHandle: 97,
  agentToolbar: 99,
  modalBackdrop: 100,
  proTip: 200,
  slideOverBackdrop: 249,
  slideOver: 250,
  fullscreenReview: 275,
  fastCreate: 300,
  slideOverAboveModalsBackdrop: 349,
  slideOverAboveModals: 350,
  popoverBackdrop: 400,
  popover: 500,
  devToolbar: 550,
  toast: 580,
  commandMenuBackdrop: 599,
  commandMenu: 600,
  peek: 650,
  dialog: 700,
  lightbox: 701,
  toastAboveDialog: 702,
  popoverBackdropInDialog: 705,
  popoverInDialog: 706,
  dndDragLayer: 1000,
  tooltip: 1100,
  skipToContent: 1200,
  fullWindow: 1300,
});

export const noirBorder = stylex.defineVars({
  thinPixel: {
    default: "1px",
    [RETINA_MEDIA]: "0.5px",
  },
  borderFaintThin: {
    default: "#1B1B1B",
    [RETINA_MEDIA]: "#2A2A2A",
  },
  borderThin: {
    default: "#2C2C2C",
    [RETINA_MEDIA]: "#424242",
  },
  borderSolidThin: {
    default: "#363636",
    [RETINA_MEDIA]: "#525252",
  },
  borderStrongThin: {
    default: "#404040",
    [RETINA_MEDIA]: "#606060",
  },
  borderFaintAlphaThin: {
    default: "rgba(237, 237, 237, 0.08)",
    [RETINA_MEDIA]: "rgba(237, 237, 237, 0.14)",
  },
  borderAlphaThin: {
    default: "rgba(237, 237, 237, 0.11)",
    [RETINA_MEDIA]: "rgba(237, 237, 237, 0.19)",
  },
  borderSolidAlphaThin: {
    default: "rgba(237, 237, 237, 0.16)",
    [RETINA_MEDIA]: "rgba(237, 237, 237, 0.26)",
  },
  borderStrongAlphaThin: {
    default: "rgba(237, 237, 237, 0.22)",
    [RETINA_MEDIA]: "rgba(237, 237, 237, 0.36)",
  },
});

export const noirLayout = stylex.defineVars({
  headerHeight: {
    default: "calc(44px - 1px)",
    [RETINA_MEDIA]: "calc(44px - 0.5px)",
  },
  subHeaderHeight: "36px",
  sidebarItemHeight: "28px",
  sidebarItemTouchHeight: "36px",
  modalTopOffset: "13vh",
});

export const noirCursor = stylex.defineVars({
  control: "default",
  external: "pointer",
  resizeCol: "col-resize",
  resizeRow: "row-resize",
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
  sans: '"Psionic Sans", "PsionicSans", "OpenAgents Upright Emoji", sans-serif',
  mono: '"Psionic Mono", "PsionicMono", "OpenAgents Upright Emoji", monospace',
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
  spring:
    "linear(0, 0.232, 0.453, 0.611, 0.723, 0.804, 0.861, 0.902, 0.932, 0.953, 0.968, 0.978, 0.986, 0.991, 0.995, 0.998, 1)",
  springOpen: "200ms",
  springClose: "150ms",
  hoverIn: "0s",
  hoverOut: "150ms",
  fast: "110ms",
  regular: "180ms",
  slow: "320ms",
  weld: "500ms",
});

export const noirDiff = stylex.defineVars({
  addedBg: "#1a2018",
  addedInlineBg: "#242e21",
  addedGutterBg: "#0f1f02",
  addedGutterFg: "#a1d08d",
  removedBg: "#241615",
  removedInlineBg: "#341c1a",
  removedGutterBg: "#33110d",
  removedGutterFg: "#ff685e",
  hunkBg: "#001e31",
  hunkFg: "#69b9f6",
  contextBg: "#0d0d0d",
  blankBg: "#0a0a0a",
  movedBg: "#1c1824",
  findMatchBg: "#574823",
  findMatchActiveBg: "#f5b02f",
  findMatchBorder: "#f5b02f",
  hatchPattern:
    "repeating-linear-gradient(-45deg, transparent 0 1.75px, rgba(255, 104, 94, 0.22) 1.75px 2px)",
  inlinePaddingBlock: "2px",
});
