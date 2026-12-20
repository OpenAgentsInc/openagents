/**
 * Exact 72-token × 6-theme palette model reproducing Claude Code (`2.1.88` -> `2.1.337` -> `2.1.352`)
 * `utils/theme.ts` (`chunk-aj0dhkt4.js`) + `darklit` black-void reference variant.
 */
import { blendHex, hexToRgb, rgbToHex, type RgbTuple } from "../codex/codexPalette.ts"

export { blendHex, hexToRgb, rgbToHex, type RgbTuple }

export const CLAUDE_THEME_NAMES = [
  "claude-dark",
  "claude-darklit",
  "claude-dark-daltonized",
  "claude-light",
  "claude-light-daltonized",
  "claude-dark-ansi",
  "claude-light-ansi"
] as const

export type ClaudeThemeName = (typeof CLAUDE_THEME_NAMES)[number]

export interface ClaudeResolvedPalette {
  readonly name: ClaudeThemeName
  readonly isLight: boolean
  readonly isAnsi16: boolean
  readonly isDaltonized: boolean
  readonly canvasBg: string
  readonly canvasFg: string
  readonly secondaryFg: string
  readonly dimFg: string
  /** `claude` / `clawd_body` (`rgb(215,119,87)` = `#d77757` / `#d97757`) */
  readonly claude: string
  /** `claudeShimmer` (`rgb(235,159,127)` dark / `rgb(245,149,117)` light) */
  readonly claudeShimmer: string
  readonly clawdBg: string
  /** `permission` / `suggestion` (`rgb(177,185,249)` dark / `rgb(87,105,247)` light) */
  readonly permission: string
  /** `autoAccept` / `skill` / `effortUltra` (`rgb(175,135,255)` dark / `rgb(135,0,255)` light) */
  readonly effortUltra: string
  /** `bashBorder` (`rgb(253,93,177)` dark / `rgb(51,153,255)` daltonized / `rgb(255,0,135)` light) */
  readonly bashBorder: string
  /** `remember` (`#85a2ff` / saved `#` memory cell accent) */
  readonly remember: string
  readonly memoryBg: string
  /** `planMode` (`rgb(72,150,140)` dark / `rgb(0,102,102)` light) */
  readonly planMode: string
  /** `fastMode` (`rgb(255,120,20)` dark / `rgb(255,106,0)` light) */
  readonly fastMode: string
  readonly success: string
  readonly warning: string
  readonly warningShimmer: string
  readonly error: string
  /** Stalled stream >3s->5s shift (`rgb(171,43,63)`) */
  readonly stalledRed: string
  readonly userMessageBg: string
  readonly composerSidebarBg: string
  readonly selectionBg: string
  readonly borderSubtle: string
  readonly borderStrong: string
  readonly diffAddedBg: string
  readonly diffAddedWordBg: string
  readonly diffRemovedBg: string
  readonly diffRemovedWordBg: string
  readonly diffFg: string
  readonly rateLimitFilled: string
  readonly rateLimitEmpty: string
  readonly syntaxKeyword: string
  readonly syntaxStorage: string
  readonly syntaxFn: string
  readonly syntaxString: string
  readonly syntaxComment: string
  readonly syntaxNumber: string
  /** 8-color `*_FOR_SUBAGENTS_ONLY` cycle (`red`, `blue`, `green`, `yellow`, `purple`, `orange`, `pink`, `cyan`) */
  readonly subagentCycle: readonly [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string
  ]
}

const SUBAGENT_CYCLE_DARK: ClaudeResolvedPalette["subagentCycle"] = [
  "#dc2626", // red(220,38,38)
  "#6a9bcc", // blue(106,155,204)
  "#16a34a", // green(22,163,74)
  "#ca8a04", // yellow(202,138,4)
  "#827dbd", // purple(130,125,189)
  "#d97757", // orange(217,119,87)
  "#c46686", // pink(196,102,134)
  "#0891b2"  // cyan(8,145,178) — pinned for team-lead
]

const SUBAGENT_CYCLE_DALTONIZED: ClaudeResolvedPalette["subagentCycle"] = [
  "#e69f00",
  "#56b4e9",
  "#009e73",
  "#f0e442",
  "#0072b2",
  "#d55e00",
  "#cc79a7",
  "#33bbee"
]

export const resolveClaudePalette = (rawTheme: unknown): ClaudeResolvedPalette => {
  const key = String(rawTheme ?? "claude-dark") as ClaudeThemeName
  switch (key) {
    case "claude-darklit":
      return {
        name: "claude-darklit",
        isLight: false,
        isAnsi16: false,
        isDaltonized: false,
        canvasBg: "#000000",
        canvasFg: "#f4f4f6",
        secondaryFg: "#a6a6b2",
        dimFg: "#6e6e7a",
        claude: "#d97757",
        claudeShimmer: "#eb9f7f",
        clawdBg: "#000000",
        permission: "#b1b9f9",
        effortUltra: "#af87ff",
        bashBorder: "#fd5db1",
        remember: "#87afff",
        memoryBg: "#161b2e",
        planMode: "#48968c",
        fastMode: "#ff7814",
        success: "#4eba65",
        warning: "#ffc107",
        warningShimmer: "#ffe082",
        error: "#ff6b80",
        stalledRed: "#ab2b3f",
        userMessageBg: "#242429",
        composerSidebarBg: "#121216",
        selectionBg: "#264f78",
        borderSubtle: "#383842",
        borderStrong: "#565664",
        diffAddedBg: "#1d4227",
        diffAddedWordBg: "#2d7d4a",
        diffRemovedBg: "#521c26",
        diffRemovedWordBg: "#8f3b4b",
        diffFg: "#f4f4f6",
        rateLimitFilled: "#b1b9f9",
        rateLimitEmpty: "#26283a",
        syntaxKeyword: "#f92672",
        syntaxStorage: "#66d9ef",
        syntaxFn: "#a6e22e",
        syntaxString: "#e6db74",
        syntaxComment: "#75715e",
        syntaxNumber: "#ae81ff",
        subagentCycle: SUBAGENT_CYCLE_DARK
      }

    case "claude-dark-daltonized":
      return {
        name: "claude-dark-daltonized",
        isLight: false,
        isAnsi16: false,
        isDaltonized: true,
        canvasBg: "#141416",
        canvasFg: "#ffffff",
        secondaryFg: "#b8b8c0",
        dimFg: "#888892",
        claude: "#ff9933",
        claudeShimmer: "#ffb86c",
        clawdBg: "#000000",
        permission: "#99ccff",
        effortUltra: "#b39dff",
        bashBorder: "#3399ff",
        remember: "#99ccff",
        memoryBg: "#18283d",
        planMode: "#56b4e9",
        fastMode: "#ff9933",
        success: "#3399ff",
        warning: "#ffcc00",
        warningShimmer: "#ffe57f",
        error: "#ff6666",
        stalledRed: "#cc4444",
        userMessageBg: "#373737",
        composerSidebarBg: "#242424",
        selectionBg: "#264f78",
        borderSubtle: "#505058",
        borderStrong: "#767680",
        diffAddedBg: "#004488",
        diffAddedWordBg: "#0066cc",
        diffRemovedBg: "#662800",
        diffRemovedWordBg: "#aa4400",
        diffFg: "#ffffff",
        rateLimitFilled: "#56b4e9",
        rateLimitEmpty: "#2b3848",
        syntaxKeyword: "#ff9933",
        syntaxStorage: "#56b4e9",
        syntaxFn: "#f0e442",
        syntaxString: "#99ccff",
        syntaxComment: "#888892",
        syntaxNumber: "#cc79a7",
        subagentCycle: SUBAGENT_CYCLE_DALTONIZED
      }

    case "claude-light":
      return {
        name: "claude-light",
        isLight: true,
        isAnsi16: false,
        isDaltonized: false,
        canvasBg: "#faf9f5",
        canvasFg: "#141413",
        secondaryFg: "#4d4c48",
        dimFg: "#73726c",
        claude: "#d77757",
        claudeShimmer: "#f59575",
        clawdBg: "#141413",
        permission: "#5769f7",
        effortUltra: "#8700ff",
        bashBorder: "#ff0087",
        remember: "#4169e1",
        memoryBg: "#e8edff",
        planMode: "#006666",
        fastMode: "#ff6a00",
        success: "#2c7a39",
        warning: "#966c1e",
        warningShimmer: "#c9942a",
        error: "#ab2b3f",
        stalledRed: "#ab2b3f",
        userMessageBg: "#f0efe9",
        composerSidebarBg: "#f3f2ec",
        selectionBg: "#b4d5ff",
        borderSubtle: "#d4d2c8",
        borderStrong: "#a4a298",
        diffAddedBg: "#d8f5de",
        diffAddedWordBg: "#8ce99a",
        diffRemovedBg: "#ffe3e8",
        diffRemovedWordBg: "#ffa8b4",
        diffFg: "#141413",
        rateLimitFilled: "#5769f7",
        rateLimitEmpty: "#d5dafd",
        syntaxKeyword: "#d73a49",
        syntaxStorage: "#005cc5",
        syntaxFn: "#6f42c1",
        syntaxString: "#22863a",
        syntaxComment: "#6a737d",
        syntaxNumber: "#005cc5",
        subagentCycle: SUBAGENT_CYCLE_DARK
      }

    case "claude-light-daltonized":
      return {
        name: "claude-light-daltonized",
        isLight: true,
        isAnsi16: false,
        isDaltonized: true,
        canvasBg: "#ffffff",
        canvasFg: "#000000",
        secondaryFg: "#3d3d42",
        dimFg: "#66666e",
        claude: "#d55e00",
        claudeShimmer: "#ee7722",
        clawdBg: "#000000",
        permission: "#0055cc",
        effortUltra: "#6a00cc",
        bashBorder: "#0072b2",
        remember: "#0055cc",
        memoryBg: "#e6f2ff",
        planMode: "#0072b2",
        fastMode: "#d55e00",
        success: "#0072b2",
        warning: "#996600",
        warningShimmer: "#cc8800",
        error: "#cc3300",
        stalledRed: "#cc3300",
        userMessageBg: "#f0f0f0",
        composerSidebarBg: "#f5f5f5",
        selectionBg: "#b4d5ff",
        borderSubtle: "#cccccc",
        borderStrong: "#888888",
        diffAddedBg: "#dbeeff",
        diffAddedWordBg: "#99ccff",
        diffRemovedBg: "#ffe8d6",
        diffRemovedWordBg: "#ffbb88",
        diffFg: "#000000",
        rateLimitFilled: "#0072b2",
        rateLimitEmpty: "#ccd9ff",
        syntaxKeyword: "#d55e00",
        syntaxStorage: "#0072b2",
        syntaxFn: "#6a00cc",
        syntaxString: "#0055cc",
        syntaxComment: "#66666e",
        syntaxNumber: "#aa3377",
        subagentCycle: SUBAGENT_CYCLE_DALTONIZED
      }

    case "claude-dark-ansi":
      return {
        name: "claude-dark-ansi",
        isLight: false,
        isAnsi16: true,
        isDaltonized: false,
        canvasBg: "#121212",
        canvasFg: "#e5e5e5",
        secondaryFg: "#a8a8a8",
        dimFg: "#7f7f7f",
        claude: "#ff875f",
        claudeShimmer: "#ffaf87",
        clawdBg: "#000000",
        permission: "#5f87ff",
        effortUltra: "#af87ff",
        bashBorder: "#ff5faf",
        remember: "#5fafff",
        memoryBg: "#1c1c3a",
        planMode: "#00afaf",
        fastMode: "#ff8700",
        success: "#5fd75f",
        warning: "#ffd700",
        warningShimmer: "#ffff87",
        error: "#ff5f5f",
        stalledRed: "#d7005f",
        userMessageBg: "#303030",
        composerSidebarBg: "#262626",
        selectionBg: "#005f87",
        borderSubtle: "#4e4e4e",
        borderStrong: "#767676",
        diffAddedBg: "#005f00",
        diffAddedWordBg: "#008700",
        diffRemovedBg: "#5f0000",
        diffRemovedWordBg: "#870000",
        diffFg: "#e5e5e5",
        rateLimitFilled: "#5f87ff",
        rateLimitEmpty: "#303030",
        syntaxKeyword: "#ff5faf",
        syntaxStorage: "#5fd7ff",
        syntaxFn: "#87ff5f",
        syntaxString: "#ffd787",
        syntaxComment: "#808080",
        syntaxNumber: "#af87ff",
        subagentCycle: SUBAGENT_CYCLE_DARK
      }

    case "claude-light-ansi":
      return {
        name: "claude-light-ansi",
        isLight: true,
        isAnsi16: true,
        isDaltonized: false,
        canvasBg: "#ffffff",
        canvasFg: "#000000",
        secondaryFg: "#444444",
        dimFg: "#767676",
        claude: "#d75f00",
        claudeShimmer: "#ff875f",
        clawdBg: "#000000",
        permission: "#0000d7",
        effortUltra: "#8700af",
        bashBorder: "#d70087",
        remember: "#005fd7",
        memoryBg: "#e4e4ff",
        planMode: "#008787",
        fastMode: "#d75f00",
        success: "#008700",
        warning: "#af8700",
        warningShimmer: "#d7af00",
        error: "#d70000",
        stalledRed: "#af0000",
        userMessageBg: "#eeeeee",
        composerSidebarBg: "#f2f2f2",
        selectionBg: "#afd7ff",
        borderSubtle: "#bcbcbc",
        borderStrong: "#8a8a8a",
        diffAddedBg: "#d7ffd7",
        diffAddedWordBg: "#87ff87",
        diffRemovedBg: "#ffd7d7",
        diffRemovedWordBg: "#ff8787",
        diffFg: "#000000",
        rateLimitFilled: "#005fd7",
        rateLimitEmpty: "#d7d7ff",
        syntaxKeyword: "#d7005f",
        syntaxStorage: "#005faf",
        syntaxFn: "#5f00af",
        syntaxString: "#008700",
        syntaxComment: "#767676",
        syntaxNumber: "#005faf",
        subagentCycle: SUBAGENT_CYCLE_DARK
      }

    case "claude-dark":
    default:
      return {
        name: "claude-dark",
        isLight: false,
        isAnsi16: false,
        isDaltonized: false,
        canvasBg: "#1c1c1e",
        canvasFg: "#f5f4ef",
        secondaryFg: "#b4b2a9",
        dimFg: "#7c7a72",
        claude: "#d77757",
        claudeShimmer: "#eb9f7f",
        clawdBg: "#000000",
        permission: "#b1b9f9",
        effortUltra: "#af87ff",
        bashBorder: "#fd5db1",
        remember: "#87afff",
        memoryBg: "#222940",
        planMode: "#48968c",
        fastMode: "#ff7814",
        success: "#4eba65",
        warning: "#ffc107",
        warningShimmer: "#ffe082",
        error: "#ff6b80",
        stalledRed: "#ab2b3f",
        userMessageBg: "#373737",
        composerSidebarBg: "#262626",
        selectionBg: "#264f78",
        borderSubtle: "#48484a",
        borderStrong: "#6e6d68",
        diffAddedBg: "#225c2b",
        diffAddedWordBg: "#38a660",
        diffRemovedBg: "#7a2936",
        diffRemovedWordBg: "#b3596b",
        diffFg: "#f5f4ef",
        rateLimitFilled: "#b1b9f9",
        rateLimitEmpty: "#333548",
        syntaxKeyword: "#f92672",
        syntaxStorage: "#66d9ef",
        syntaxFn: "#a6e22e",
        syntaxString: "#e6db74",
        syntaxComment: "#85816e",
        syntaxNumber: "#ae81ff",
        subagentCycle: SUBAGENT_CYCLE_DARK
      }
  }
}
