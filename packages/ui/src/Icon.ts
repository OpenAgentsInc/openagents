import type { Html } from "effect/ui/html"
import { Schema } from "effect"
import { markIconPaths } from "./icons/openagents-mark.ts"

export const IconName = Schema.Literals([
  "check",
  "copy",
  "chevron-down",
  "chevron-up",
  "chevron-left",
  "chevron-right",
  "chevrons-up-down",
  "x",
  "plus",
  "minus",
  "sun",
  "moon",
  "info",
  "warning",
  "check-circle",
  "alert-circle",
  "terminal",
  "sparkles",
  "send",
  "stop",
  "shield",
  "code",
  "search",
  "filter",
  "calendar",
  "sliders",
  "layers",
  "palette",
  "external-link",
  "menu",
  "settings",
  "user",
  "bot",
  "file-text",
  "trash",
  "refresh",
  "inbox",
  "arrow-left",
  "panel-left",
  "panel-right",
  "folder",
  "git-branch",
  "git-diff",
  "pin",
  "archive",
  "command",
  "activity",
  "message-square",
  "clock",
  "database",
  "cloud",
  "arrow-up",
  "arrow-up-right",
  "loader",
  "brain",
  "globe",
  "circle",
  "list-checks",
  "home",
  "square-pen",
  "more-horizontal",
  "log-in",
  "log-out",
  "arrow-down",
  "paperclip",
  "image",
  "rotate-ccw",
  "users",
  "user-plus",
  "briefcase",
  "folder-plus",
  "credit-card",
  "mic",
  "mic-off",
  "volume-2",
  "volume-x",
  "radio",
  "key",
  "laptop",
  "lock",
  "maximize-2",
  "minimize-2",
  "bell",
  "quote",
  "bookmark",
  "git-commit",
  "git-pull-request",
  "file-spreadsheet",
  "file-code",
  "corner-down-left",
  "zap",
  "columns",
  "rows",
  "eye",
  "eye-off",
  "save",
  "upload",
  "download",
  "table",
  "monitor",
  "tablet",
  "smartphone",
  "rotate-cw",
  "crosshair",
  "pencil",
  "camera",
  "hand",
  "mouse-pointer",
  "arrow-right",
  "picture-in-picture",
  "square",
  "git-fork",
  "keyboard",
  "undo-2",
  "bell-off",
  "box",
  "openagents",
  // Feature glyphs (docs/design/DESIGN-SYSTEM.md §3.3 and §3.4).
  "audio-lines",
  "gauge",
  "rings",
  "rail",
  "grid-dots",
  "cpu",
  "plug",
  "wrench",
  "repeat",
  "diff",
  "play",
  // Task list boxes (Markdown).
  "square-check"
])
export type IconName = typeof IconName.Type

/**
 * The documented icon sizes in px (docs/design/DESIGN-SYSTEM.md §3.1).
 * `inline` 14: inline and compact. `standard` 16: navigation and controls.
 * `touch` 20: mobile touch targets and primary triggers.
 */
export const ICON_SIZES = Object.freeze({
  inline: 14,
  standard: 16,
  touch: 20
} as const)

/** One of the documented sizes: 14, 16 or 20. */
export type IconSize = (typeof ICON_SIZES)[keyof typeof ICON_SIZES]

/** The size an icon renders at when none is given. */
export const DEFAULT_ICON_SIZE: IconSize = ICON_SIZES.standard

/** Stroke width on the 24 viewBox. Round caps and joins. */
export const ICON_STROKE_WIDTH = 1.5

/** The icon grid: every path is drawn in a 24 by 24 box. */
export const ICON_VIEW_BOX = 24

export const isIconSize = (size: number): size is IconSize =>
  size === ICON_SIZES.inline || size === ICON_SIZES.standard || size === ICON_SIZES.touch

export interface IconOptions {
  readonly name: IconName
  /**
   * Rendered width and height in px. Use `ICON_SIZES`: 14, 16 or 20. Other
   * numbers still type-check so existing call sites keep working, but they
   * are off the documented scale.
   */
  readonly size?: IconSize | (number & {}) | undefined
  readonly className?: string | undefined
  readonly label?: string | undefined
}

const iconPaths: Record<IconName, ReadonlyArray<string>> = {
  check: ["M5 13l4 4L19 7"],
  copy: [
    "M8 8m0 2a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2z",
    "M16 8v-2a2 2 0 0 0 -2 -2h-8a2 2 0 0 0 -2 2v8a2 2 0 0 0 2 2h2"
  ],
  "chevron-down": ["M6 9l6 6l6 -6"],
  "chevron-up": ["M6 15l6 -6l6 6"],
  "chevron-left": ["M15 6l-6 6l6 6"],
  "chevron-right": ["M9 6l6 6l-6 6"],
  "chevrons-up-down": ["M8 9l4 -4l4 4", "M16 15l-4 4l-4 -4"],
  x: ["M18 6l-12 12", "M6 6l12 12"],
  plus: ["M12 5v14", "M5 12h14"],
  minus: ["M5 12h14"],
  sun: [
    "M12 12m-4 0a4 4 0 1 0 8 0a4 4 0 1 0 -8 0",
    "M12 2v2",
    "M12 20v2",
    "M4.93 4.93l1.41 1.41",
    "M17.66 17.66l1.41 1.41",
    "M2 12h2",
    "M20 12h2",
    "M6.34 17.66l-1.41 1.41",
    "M19.07 4.93l-1.41 1.41"
  ],
  moon: ["M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"],
  info: [
    "M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0",
    "M12 16v-4",
    "M12 8h.01"
  ],
  warning: [
    "M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71 -3L13.71 3.86a2 2 0 0 0 -3.42 0z",
    "M12 9v4",
    "M12 17h.01"
  ],
  "check-circle": [
    "M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0",
    "M9 12l2 2l4 -4"
  ],
  "alert-circle": [
    "M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0",
    "M12 8v4",
    "M12 16h.01"
  ],
  terminal: ["M4 17l6 -6l-6 -6", "M12 19h8"],
  sparkles: [
    "M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0 -1.3 1.3L12 21l-1.9 -5.8a2 2 0 0 0 -1.3 -1.3L3 12l5.8 -1.9a2 2 0 0 0 1.3 -1.3z"
  ],
  send: ["M22 2L11 13", "M22 2l-7 20l-4 -9l-9 -4z"],
  stop: ["M6 6h12v12H6z"],
  shield: ["M12 22s8 -4 8 -10V5l-8 -3l-8 3v7c0 6 8 10 8 10z"],
  code: ["M16 18l6 -6l-6 -6", "M8 6l-6 6l6 6"],
  search: [
    "M11 11m-7 0a7 7 0 1 0 14 0a7 7 0 1 0 -14 0",
    "M21 21l-4.35 -4.35"
  ],
  filter: ["M22 3H2l8 9.46V19l4 2v-8.54L22 3z"],
  calendar: [
    "M4 7a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2H6a2 2 0 0 1 -2 -2z",
    "M16 3v4",
    "M8 3v4",
    "M4 11h16"
  ],
  sliders: [
    "M4 21v-7",
    "M4 10V3",
    "M12 21v-9",
    "M12 8V3",
    "M20 21v-5",
    "M20 12V3",
    "M1 14h6",
    "M9 8h6",
    "M17 16h6"
  ],
  layers: ["M12 2L2 7l10 5l10 -5z", "M2 17l10 5l10 -5", "M2 12l10 5l10 -5"],
  palette: [
    "M12 21a9 9 0 0 1 0 -18c4.97 0 9 3.582 9 8c0 1.06 -.474 2.078 -1.318 2.828c-.844 .75 -1.989 1.172 -3.182 1.172h-2.5a2 2 0 0 0 -1 3.75a1.3 1.3 0 0 1 -1 2.25",
    "M8.5 10.5m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0",
    "M12.5 7.5m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0",
    "M16.5 10.5m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"
  ],
  "external-link": [
    "M18 13v6a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2V8a2 2 0 0 1 2 -2h6",
    "M15 3h6v6",
    "M10 14L21 3"
  ],
  menu: ["M4 6h16", "M4 12h16", "M4 18h16"],
  settings: [
    "M12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0",
    "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06 .06a2 2 0 1 1 -2.83 2.83l-.06 -.06a1.65 1.65 0 0 0 -1.82 -.33a1.65 1.65 0 0 0 -1 1.51V21a2 2 0 1 1 -4 0v-.09a1.65 1.65 0 0 0 -1 -1.51a1.65 1.65 0 0 0 -1.82 .33l-.06 .06a2 2 0 1 1 -2.83 -2.83l.06 -.06a1.65 1.65 0 0 0 .33 -1.82a1.65 1.65 0 0 0 -1.51 -1H3a2 2 0 1 1 0 -4h.09a1.65 1.65 0 0 0 1.51 -1a1.65 1.65 0 0 0 -.33 -1.82l-.06 -.06a2 2 0 1 1 2.83 -2.83l.06 .06a1.65 1.65 0 0 0 1.82 .33H9a1.65 1.65 0 0 0 1 -1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51a1.65 1.65 0 0 0 1.82 -.33l.06 -.06a2 2 0 1 1 2.83 2.83l-.06 .06a1.65 1.65 0 0 0 -.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0 -1.51 1z"
  ],
  user: [
    "M20 21v-2a4 4 0 0 0 -4 -4H8a4 4 0 0 0 -4 4v2",
    "M12 7m-4 0a4 4 0 1 0 8 0a4 4 0 1 0 -8 0"
  ],
  bot: [
    "M12 8V4H8",
    "M4 10a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2H6a2 2 0 0 1 -2 -2z",
    "M2 14h2",
    "M20 14h2",
    "M9 13v2",
    "M15 13v2"
  ],
  "file-text": [
    "M14 2H6a2 2 0 0 0 -2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2V8z",
    "M14 2v6h6",
    "M16 13H8",
    "M16 17H8",
    "M10 9H8"
  ],
  trash: [
    "M3 6h18",
    "M19 6v14a2 2 0 0 1 -2 2H7a2 2 0 0 1 -2 -2V6",
    "M8 6V4a2 2 0 0 1 2 -2h4a2 2 0 0 1 2 2v2"
  ],
  refresh: [
    "M23 4v6h-6",
    "M1 20v-6h6",
    "M3.51 9a9 9 0 0 1 14.85 -3.36L23 10",
    "M1 14l4.64 4.36A9 9 0 0 0 20.49 15"
  ],
  inbox: [
    "M22 12h-6l-2 3h-4l-2 -3H2",
    "M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2 -2v-6l-3.45 -6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0 -1.79 1.11z"
  ],
  "arrow-left": ["M19 12H5", "M12 19l-7 -7l7 -7"],
  "panel-left": [
    "M3 5a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2z",
    "M9 3v18"
  ],
  "panel-right": [
    "M3 5a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2z",
    "M15 3v18"
  ],
  folder: ["M3 7a2 2 0 0 1 2 -2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2z"],
  "git-branch": [
    "M6 3v12",
    "M18 6a3 3 0 1 0 0 6a3 3 0 1 0 0 -6",
    "M6 15a3 3 0 1 0 0 6a3 3 0 1 0 0 -6",
    "M18 12a9 9 0 0 1 -9 9"
  ],
  "git-diff": [
    "M5 6h6",
    "M8 3v6",
    "M5 18h6",
    "M14 5h5",
    "M14 12h5",
    "M14 19h5"
  ],
  pin: ["M12 17v5", "M9 10.76a2 2 0 0 1 -1.11 1.79l-1.78 .9A2 2 0 0 0 5 15.24V17h14v-1.76a2 2 0 0 0 -1.11 -1.79l-1.78 -.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0 -4H8a2 2 0 0 0 0 4h1z"],
  archive: [
    "M3 4h18v4H3z",
    "M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2V8",
    "M10 12h4"
  ],
  command: [
    "M18 3a3 3 0 0 0 -3 3v12a3 3 0 0 0 3 3a3 3 0 0 0 3 -3a3 3 0 0 0 -3 -3H6a3 3 0 0 0 -3 3a3 3 0 0 0 3 3a3 3 0 0 0 3 -3V6a3 3 0 0 0 -3 -3a3 3 0 0 0 -3 3a3 3 0 0 0 3 3h12a3 3 0 0 0 3 -3a3 3 0 0 0 -3 -3z"
  ],
  activity: ["M22 12h-4l-3 9L9 3l-3 9H2"],
  "message-square": [
    "M21 15a2 2 0 0 1 -2 2H7l-4 4V5a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2z"
  ],
  clock: [
    "M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0",
    "M12 7v5l3 3"
  ],
  database: [
    "M12 6m-8 0a8 3 0 1 0 16 0a8 3 0 1 0 -16 0",
    "M4 6v6a8 3 0 0 0 16 0V6",
    "M4 12v6a8 3 0 0 0 16 0v-6"
  ],
  cloud: [
    "M17.5 19H9a7 7 0 1 1 6.71 -9h1.79a4.5 4.5 0 1 1 0 9z"
  ],
  "arrow-up": ["M12 19V5", "M5 12l7 -7l7 7"],
  "arrow-up-right": ["M7 17L17 7", "M7 7h10v10"],
  loader: ["M21 12a9 9 0 1 1 -6.219 -8.56"],
  brain: [
    "M12 5a3 3 0 1 0 -5.997 .125a4 4 0 0 0 -2.526 5.77a4 4 0 0 0 .556 6.588a4 4 0 1 0 7.967 .517z",
    "M12 5a3 3 0 1 1 5.997 .125a4 4 0 0 1 2.526 5.77a4 4 0 0 1 -.556 6.588a4 4 0 1 1 -7.967 .517z"
  ],
  globe: [
    "M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0",
    "M3.6 9h16.8",
    "M3.6 15h16.8",
    "M11.5 3a17 17 0 0 0 0 18",
    "M12.5 3a17 17 0 0 1 0 18"
  ],
  circle: ["M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0"],
  "list-checks": [
    "M3 17l2 2l4 -4",
    "M3 7l2 2l4 -4",
    "M13 6h8",
    "M13 12h8",
    "M13 18h8"
  ],
  home: [
    "M3 10l9 -7l9 7v9a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2z",
    "M9 21v-9h6v9"
  ],
  "square-pen": [
    "M12 3H5a2 2 0 0 0 -2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2 -2v-7",
    "M18.375 2.625a2.121 2.121 0 1 1 3 3L12 15l-4 1l1 -4z"
  ],
  "more-horizontal": [
    "M5 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0",
    "M12 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0",
    "M19 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"
  ],
  "log-in": [
    "M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-4",
    "M10 17l5 -5l-5 -5",
    "M15 12H3"
  ],
  "log-out": [
    "M9 21H5a2 2 0 0 1 -2 -2V5a2 2 0 0 1 2 -2h4",
    "M16 17l5 -5l-5 -5",
    "M21 12H9"
  ],
  "arrow-down": [
    "M12 5v14",
    "M19 12l-7 7l-7 -7"
  ],
  paperclip: [
    "M21.44 11.05l-9.19 9.19a6 6 0 0 1 -8.49 -8.49l9.19 -9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1 -2.83 -2.83l8.49 -8.48"
  ],
  image: [
    "M3 5a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2z",
    "M8.5 8.5m-1.5 0a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0",
    "M21 15l-5 -5L5 21"
  ],
  "rotate-ccw": [
    "M3 12a9 9 0 1 0 3 -6.7L3 8",
    "M3 3v5h5"
  ],
  users: [
    "M17 21v-2a4 4 0 0 0 -4 -4H5a4 4 0 0 0 -4 4v2",
    "M9 7m-4 0a4 4 0 1 0 8 0a4 4 0 1 0 -8 0",
    "M23 21v-2a4 4 0 0 0 -3 -3.87",
    "M16 3.13a4 4 0 0 1 0 7.75"
  ],
  "user-plus": [
    "M16 21v-2a4 4 0 0 0 -4 -4H5a4 4 0 0 0 -4 4v2",
    "M8.5 7m-4 0a4 4 0 1 0 8 0a4 4 0 1 0 -8 0",
    "M20 8v6",
    "M23 11h-6"
  ],
  briefcase: [
    "M3 7a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v11a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2z",
    "M8 5V4a2 2 0 0 1 2 -2h4a2 2 0 0 1 2 2v1",
    "M3 12h18"
  ],
  "folder-plus": [
    "M3 7a2 2 0 0 1 2 -2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2z",
    "M12 11v6",
    "M9 14h6"
  ],
  "credit-card": [
    "M2 7a2 2 0 0 1 2 -2h16a2 2 0 0 1 2 2v10a2 2 0 0 1 -2 2H4a2 2 0 0 1 -2 -2z",
    "M2 10h20",
    "M6 15h4"
  ],
  mic: [
    "M12 2a3 3 0 0 0 -3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0 -3 -3z",
    "M19 10v2a7 7 0 0 1 -14 0v-2",
    "M12 19v3",
    "M8 22h8"
  ],
  "mic-off": [
    "M2 2l20 20",
    "M18.89 13.23A7.12 7.12 0 0 0 19 12v-2",
    "M5 10v2a7 7 0 0 0 12 5",
    "M15 9.34V5a3 3 0 0 0 -5.68 -1.33",
    "M9 9v3a3 3 0 0 0 5.12 2.12",
    "M12 19v3",
    "M8 22h8"
  ],
  "volume-2": [
    "M11 5L6 9H2v6h4l5 4V5z",
    "M15.54 8.46a5 5 0 0 1 0 7.07",
    "M19.07 4.93a10 10 0 0 1 0 14.14"
  ],
  "volume-x": [
    "M11 5L6 9H2v6h4l5 4V5z",
    "M22 9l-6 6",
    "M16 9l6 6"
  ],
  radio: [
    "M4.9 19.1C1 15.2 1 8.8 4.9 4.9",
    "M7.8 16.2c-2.3 -2.3 -2.3 -6.1 0 -8.5",
    "M12 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0",
    "M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5",
    "M19.1 4.9C23 8.8 23 15.1 19.1 19"
  ],
  key: [
    "M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1 -7.778 7.778a5.5 5.5 0 0 1 7.777 -7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3 -3m-3.5 3.5L19 4"
  ],
  laptop: [
    "M20 16V7a2 2 0 0 0 -2 -2H6a2 2 0 0 0 -2 2v9m16 0H4m16 0l1.28 2.55a1 1 0 0 1 -.9 1.45H3.62a1 1 0 0 1 -.9 -1.45L4 16"
  ],
  lock: [
    "M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2v-7a2 2 0 0 1 2 -2z",
    "M7 11V7a5 5 0 0 1 10 0v4"
  ],
  monitor: [
    "M3 4h18a1 1 0 0 1 1 1v10a1 1 0 0 1 -1 1H3a1 1 0 0 1 -1 -1V5a1 1 0 0 1 1 -1z",
    "M8 20h8",
    "M12 16v4"
  ],
  tablet: [
    "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2V5a2 2 0 0 1 2 -2z",
    "M12 17h.01"
  ],
  smartphone: [
    "M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1 -2 2H7a2 2 0 0 1 -2 -2V4a2 2 0 0 1 2 -2z",
    "M12 18h.01"
  ],
  "rotate-cw": [
    "M21 12a9 9 0 1 1 -3 -6.7L21 8",
    "M21 3v5h-5"
  ],
  crosshair: [
    "M12 12m-8 0a8 8 0 1 0 16 0a8 8 0 1 0 -16 0",
    "M22 12h-4",
    "M6 12H2",
    "M12 6V2",
    "M12 22v-4"
  ],
  pencil: [
    "M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5 -5.5z"
  ],
  camera: [
    "M23 19a2 2 0 0 1 -2 2H3a2 2 0 0 1 -2 -2V8a2 2 0 0 1 2 -2h4l2 -3h6l2 3h4a2 2 0 0 1 2 2z",
    "M12 13m-4 0a4 4 0 1 0 8 0a4 4 0 1 0 -8 0"
  ],
  "maximize-2": [
    "M15 3h6v6",
    "M9 21H3v-6",
    "M21 3l-7 7",
    "M3 21l7 -7"
  ],
  "minimize-2": [
    "M4 14h6v6",
    "M20 10h-6V4",
    "M14 10l7 -7",
    "M3 21l7 -7"
  ],
  bell: [
    "M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9",
    "M13.73 21a2 2 0 0 1-3.46 0"
  ],
  quote: [
    "M3 21c3 0 7 -1 7 -8V5c0 -1.25 -.756 -2.017 -2 -2H4c-1.25 0 -2 .75 -2 1.972V11c0 1.25 .75 2 2 2c1 0 1 0 1 1v1c0 1 -1 2 -2 2s-1 .008 -1 1.031V20c0 1 0 1 1 1z",
    "M15 21c3 0 7 -1 7 -8V5c0 -1.25 -.757 -2.017 -2 -2h-4c-1.25 0 -2 .75 -2 1.972V11c0 1.25 .75 2 2 2h.75c0 2.25 .25 4 -2.75 4v3c0 1 0 1 1 1z"
  ],
  bookmark: [
    "M19 21l-7 -4l-7 4V5a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v16z"
  ],
  "git-commit": [
    "M12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0",
    "M3 12h6",
    "M15 12h6"
  ],
  "git-pull-request": [
    "M18 18m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0",
    "M6 6m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0",
    "M13 6h3a2 2 0 0 1 2 2v7",
    "M6 9v12"
  ],
  "file-spreadsheet": [
    "M14 2H6a2 2 0 0 0 -2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2V8z",
    "M14 2v6h6",
    "M8 13h2",
    "M14 13h2",
    "M8 17h2",
    "M14 17h2"
  ],
  columns: [
    "M3 5a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2z",
    "M12 3v18"
  ],
  rows: [
    "M3 5a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2z",
    "M3 12h18"
  ],
  eye: [
    "M1 12s4 -8 11 -8s11 8 11 8s-4 8 -11 8s-11 -8 -11 -8z",
    "M12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"
  ],
  "eye-off": [
    "M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0 -11 -8 -11 -8a18.45 18.45 0 0 1 5.06 -5.94",
    "M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1 -2.16 3.19",
    "M1 1l22 22"
  ],
  save: [
    "M19 21H5a2 2 0 0 1 -2 -2V5a2 2 0 0 1 2 -2h11l5 5v11a2 2 0 0 1 -2 2z",
    "M17 21v-8H7v8",
    "M7 3v5h8"
  ],
  upload: [
    "M21 15v4a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2v-4",
    "M17 8l-5 -5l-5 5",
    "M12 3v12"
  ],
  download: [
    "M21 15v4a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2v-4",
    "M7 10l5 5l5 -5",
    "M12 15V3"
  ],
  table: [
    "M3 5a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2z",
    "M3 10h18",
    "M3 15h18",
    "M9 3v18"
  ],
  "file-code": [
    "M14 2H6a2 2 0 0 0 -2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2V8z",
    "M14 2v6h6",
    "M10 13l-2 2l2 2",
    "M14 17l2 -2l-2 -2"
  ],
  "corner-down-left": [
    "M9 10l-5 5l5 5",
    "M20 4v7a4 4 0 0 1 -4 4H4"
  ],
  zap: [
    "M13 2L3 14h9l-1 8l10 -12h-9l1 -8z"
  ],
  hand: [
    "M18 11V6a2 2 0 0 0 -4 0v4",
    "M14 10V4a2 2 0 0 0 -4 0v6",
    "M10 10.5V6a2 2 0 0 0 -4 0v8",
    "M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1 -8 8h-2c-2.8 0 -4.5 -.86 -5.99 -2.34l-3.6 -3.6a2 2 0 0 1 2.83 -2.82L7 15"
  ],
  "mouse-pointer": [
    "M3 3l7.07 16.97 2.51 -7.39 7.39 -2.51L3 3z",
    "M13 13l6 6"
  ],
  "arrow-right": [
    "M5 12h14",
    "M12 5l7 7l-7 7"
  ],
  "picture-in-picture": [
    "M3 5a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2z",
    "M12 13h7v5h-7z"
  ],
  square: [
    "M4 4h16v16H4z"
  ],
  "git-fork": [
    "M6 3v12",
    "M18 9a3 3 0 1 0 0 -6a3 3 0 0 0 0 6z",
    "M6 21a3 3 0 1 0 0 -6a3 3 0 0 0 0 6z",
    "M18 9a9 9 0 0 1 -9 9"
  ],
  keyboard: [
    "M2 6a2 2 0 0 1 2 -2h16a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2H4a2 2 0 0 1 -2 -2V6z",
    "M6 10h.01",
    "M10 10h.01",
    "M14 10h.01",
    "M18 10h.01",
    "M6 14h.01",
    "M18 14h.01",
    "M10 14h4"
  ],
  "undo-2": [
    "M9 14L4 9l5 -5",
    "M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v0a5.5 5.5 0 0 1 -5.5 5.5H11"
  ],
  "bell-off": [
    "M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5",
    "M17 17H3s3 -2 3 -9a4.67 4.67 0 0 1 .3 -1.7",
    "M10.3 21a1.94 1.94 0 0 0 3.4 0",
    "M2 2l20 20"
  ],
  box: [
    "M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z",
    "M3.27 6.96L12 12.01l8.73-5.05",
    "M12 22.08V12"
  ],
  // The power symbol, from the one geometry module (docs/design/MARK.md).
  openagents: markIconPaths(),
  // Voice: a waveform of six bars.
  "audio-lines": ["M2 10v3", "M6 6v11", "M10 3v18", "M14 8v7", "M18 5v13", "M22 10v3"],
  // Credits: a dial open at the bottom with a needle.
  gauge: ["M3.34 19a10 10 0 1 1 17.32 0", "M12 14l4 -4"],
  // Team: two linked rings.
  rings: [
    "M3 12a5.5 5.5 0 1 0 11 0a5.5 5.5 0 1 0 -11 0",
    "M10 12a5.5 5.5 0 1 0 11 0a5.5 5.5 0 1 0 -11 0"
  ],
  // Structure: the thread as a vertical rail with one branch.
  rail: ["M7 3v18", "M7 7v1a5 5 0 0 0 5 5a5 5 0 0 1 5 5v3"],
  // Canvas: three by three dots, each a small ring.
  "grid-dots": [
    "M4 5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0",
    "M11 5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0",
    "M18 5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0",
    "M4 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0",
    "M11 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0",
    "M18 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0",
    "M4 19a1 1 0 1 0 2 0a1 1 0 1 0 -2 0",
    "M11 19a1 1 0 1 0 2 0a1 1 0 1 0 -2 0",
    "M18 19a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"
  ],
  // Model.
  cpu: [
    "M8 6h8a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2v-8a2 2 0 0 1 2 -2z",
    "M10 10h4v4h-4z",
    "M9 2v4",
    "M15 2v4",
    "M9 18v4",
    "M15 18v4",
    "M2 9h4",
    "M2 15h4",
    "M18 9h4",
    "M18 15h4"
  ],
  // Connector.
  plug: [
    "M12 22v-5",
    "M9 8V2",
    "M15 8V2",
    "M6 8h12v5a4 4 0 0 1 -4 4h-4a4 4 0 0 1 -4 -4z"
  ],
  wrench: [
    "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77 -3.77a6 6 0 0 1 -7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1 -3 -3l6.91 -6.91a6 6 0 0 1 7.94 -7.94l-3.76 3.76z"
  ],
  // Routine.
  repeat: [
    "M17 2l4 4l-4 4",
    "M3 11v-1a4 4 0 0 1 4 -4h14",
    "M7 22l-4 -4l4 -4",
    "M21 13v1a4 4 0 0 1 -4 4H3"
  ],
  // Changes.
  diff: ["M12 3v14", "M5 10h14", "M5 21h14"],
  // Preview.
  play: ["M6 3l14 9l-14 9z"],
  "square-check": [
    "M4 4h16v16H4z",
    "M8 12.5l3 3l5 -6"
  ]
}

/** The path data of an icon, for hosts that build the SVG outside `effect/ui`. */
export const iconPathData = (name: IconName): ReadonlyArray<string> => iconPaths[name]

export const Icon = <Msg>(h: Html.H<Msg>, options: IconOptions) => {
  const size = String(options.size ?? DEFAULT_ICON_SIZE)
  const paths = iconPaths[options.name]
  const svg = h.svg
    .attrs({
      viewBox: `0 0 ${ICON_VIEW_BOX} ${ICON_VIEW_BOX}`,
      width: size,
      height: size,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": String(ICON_STROKE_WIDTH),
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": options.label ? undefined : "true",
      role: options.label ? "img" : undefined,
      "aria-label": options.label
    })
    .children(...paths.map((d) => h.path.attr("d", d)))
  return options.className ? svg.class(options.className) : svg
}
