/**
 * The words of the public home page. The page (`apps/web` `HomePage.ts`) and
 * its Markdown twin (`/index.md`) both read them here, so they can't disagree.
 *
 * Budgets (docs/design/DESIGN-BIBLE.md §4.2): a headline of 4 to 6 words, one
 * line of at most 14, and one two-tone statement of at most 12 per feature.
 */
export const HOME_HEADLINE = "One coding agent. Every device."

export const HOME_SUBTITLE = "A coding workspace for desktop, web, iOS and Android."

export interface HomeFeature {
  /** The thing. Bright. */
  readonly thing: string
  /** Its value. Muted. */
  readonly value: string
}

export const HOME_FEATURES: ReadonlyArray<HomeFeature> = [
  { thing: "Chat", value: "reasoning and tools, streamed live" },
  { thing: "Every device", value: "one session, synced live" },
  { thing: "Local or cloud", value: "your folders or cloud sandboxes" },
  { thing: "Usage", value: "credit balance and per-model spend" },
  { thing: "Source available", value: "MITNC-1.0, on GitHub" }
]
