/**
 * The names of the Darklit tokens the library reads (docs/design/DESIGN-BIBLE.md
 * §3). Names and roles only: the values come from the live stylesheet, so a
 * foundations page can't drift from what ships.
 */
export interface TokenEntry {
  readonly name: string
  /** What the token is for, in at most three words. */
  readonly role: string
}

export const surfaceTokens: ReadonlyArray<TokenEntry> = [
  { name: "--oa-void", role: "Ground" },
  { name: "--oa-surface-0", role: "Sidebar, panels" },
  { name: "--oa-surface-1", role: "Cards, menus" },
  { name: "--oa-surface-2", role: "Hover, tooltip" },
  { name: "--oa-surface-3", role: "Pressed" }
]

export const hairlineTokens: ReadonlyArray<TokenEntry> = [
  { name: "--oa-hairline-subtle", role: "Row divider" },
  { name: "--oa-hairline", role: "Border" },
  { name: "--oa-hairline-strong", role: "Focus" }
]

export const inkTokens: ReadonlyArray<TokenEntry> = [
  { name: "--oa-ink-primary", role: "Titles, active" },
  { name: "--oa-ink-body", role: "Body" },
  { name: "--oa-ink-muted", role: "Values, hints" },
  { name: "--oa-ink-faint", role: "Idle, disabled" }
]

export const semanticTokens: ReadonlyArray<TokenEntry> = [
  { name: "--oa-sem-ok", role: "Done, connected" },
  { name: "--oa-sem-alert", role: "Error" },
  { name: "--oa-sem-info", role: "Subagent" },
  { name: "--oa-sem-warn", role: "Waiting" }
]

export interface TypeStep extends TokenEntry {
  /** The step's name, which is also its sample. */
  readonly step: string
  /** Size and line height in px, from DESIGN-BIBLE.md §3.2. */
  readonly size: number
  readonly line: number
  readonly weight: number
}

export const typeTokens: ReadonlyArray<TypeStep> = [
  { name: "--text-display", step: "Display", role: "Website hero", size: 32, line: 38, weight: 500 },
  { name: "--text-title", step: "Title", role: "Page title", size: 20, line: 26, weight: 500 },
  { name: "--text-heading", step: "Heading", role: "Section title", size: 15, line: 21, weight: 500 },
  { name: "--text-body", step: "Body", role: "Messages", size: 14, line: 22, weight: 400 },
  { name: "--text-ui", step: "Control", role: "Rows, navigation", size: 13, line: 18, weight: 400 },
  { name: "--text-micro", step: "Micro", role: "Hints", size: 12, line: 16, weight: 400 },
  { name: "--text-code", step: "Code", role: "Code only", size: 12.5, line: 20, weight: 400 }
]

export interface RadiusStep extends TokenEntry {
  /** The radius in px, from DESIGN-BIBLE.md §3.3. */
  readonly px: number
}

export const radiusTokens: ReadonlyArray<RadiusStep> = [
  { name: "0", role: "Rails, dividers", px: 0 },
  { name: "--oa-radius-control", role: "Controls, rows", px: 8 },
  { name: "--oa-radius-card", role: "Cards, menus", px: 12 },
  { name: "--oa-radius-composer", role: "Composer", px: 18 },
  { name: "--oa-radius-full", role: "Rings", px: 9999 }
]

/** Steps of the 4 px grid, in px. */
export const spaceSteps: ReadonlyArray<number> = [4, 8, 12, 16, 24, 32, 48]

export interface MotionStep extends TokenEntry {
  /** The duration in ms, from DESIGN-BIBLE.md §3.3. */
  readonly ms: number
}

export const motionTokens: ReadonlyArray<MotionStep> = [
  { name: "--oa-dur-fast", role: "Hover, fades", ms: 140 },
  { name: "--oa-dur-base", role: "Panels, dimming", ms: 220 },
  { name: "--oa-dur-ring", role: "One rotation", ms: 1100 }
]

export const easeToken: TokenEntry = { name: "--oa-ease", role: "The curve" }

/** Every token name the shell resolves and hands to stories as `ctx.tokens`. */
export const libraryTokenNames: ReadonlyArray<string> = [
  ...surfaceTokens,
  ...hairlineTokens,
  ...inkTokens,
  ...semanticTokens,
  ...typeTokens,
  ...radiusTokens,
  ...motionTokens,
  easeToken
].map((entry) => entry.name).filter((name) => name.startsWith("--"))
