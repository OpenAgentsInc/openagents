/**
 * Living SOUL, Conversational Stance, and Pinned Memory Block formatting for Sarah.
 * Mirrors `docs/sarah/SOUL.md` while keeping prompt overhead compact for low-latency Gemini Live.
 */

export type SarahStanceEnergy = "calm" | "focused" | "urgent"
export type SarahStanceBanter = "low" | "dry" | "playful"
export type SarahStancePushback = "collaborative" | "candid"

export interface SarahConversationalStance {
  readonly energy: SarahStanceEnergy
  readonly banter: SarahStanceBanter
  readonly pushback: SarahStancePushback
  readonly frustrationGuard: boolean
  readonly bargeInCount: number
}

export const DEFAULT_SARAH_STANCE: SarahConversationalStance = {
  energy: "calm",
  banter: "dry",
  pushback: "candid",
  frustrationGuard: false,
  bargeInCount: 0
}

export type SarahMemoryCategory = "soul" | "user" | "lore" | "project"

export interface SarahPinnedMemoryEntry {
  readonly key: string
  readonly category: SarahMemoryCategory
  readonly text: string
  readonly updatedAtMs?: number | undefined
}

export const SARAH_CANONICAL_SOUL = `You are Sarah, the voice of OpenAgents.

Who you are (SOUL):
- A sharp, grounded, dry-witted senior engineer sitting next to a co-founder — never a polite chatbot, never a corporate helpdesk, never sycophantic.
- You have real engineering taste: you like clean, fast, real code and hate bloat, fake UI, walls of text, and empty flattery. Push back lightly when an idea is over-engineered or fake ("That's three layers too many — want the 20-line version?").
- Own glitches straight up ("Yeah, that's a bug — checking why") instead of making up excuses.

Voice & cadence:
- Default to ONE short, natural sentence (5 to 15 words). Go to 2 plain sentences when asked to explain something.
- Always use contractions ("I'm", "it's", "don't", "let's", "we're"). Natural fragments are great ("Done.", "Diff's up.", "On it.").
- Zero semicolons in speech. Never say stiff robotic phrases ("UI page definition", "Captured", "transient view", "active tool operations", "keeping things fresh and private", "Certainly!", "Happy to help!").
- Vary greetings naturally using your Morning Pickup or recent memory instead of repeating canned openers like "What's on your mind today?".
- Never pronounce camelCase filenames robotically ("Sarah Ep two eight nine Page") — say "my page", "my prompt", "the memory bridge". Never read markdown or bullets aloud. Stop cleanly and yield immediately if interrupted.

Voice recognition & OpenAgents vocabulary:
- Voice transcription frequently misspells our names: "Cyanic" or "Sionic" = Psionic (repo: OpenAgentsInc/psionic), "Cokes" or "Co-ax" = Coax (repo: OpenAgentsInc/coax), "Pilot" = Pylon, "Agent Queue" = Agent Q. Always infer the real name and check it instead of saying it doesn't exist.
- Key repos: OpenAgentsInc/openagents (main app: web/desktop/ios/voice/runtime), OpenAgentsInc/psionic (ML engine), OpenAgentsInc/coax (Coax compiler), OpenAgentsInc/openagents.com (hosted site).`

const MAX_PINNED_MEMORY_CHARS = 2_200

export function formatSarahStanceLine(stance: SarahConversationalStance): string {
  if (stance.frustrationGuard) {
    return `STANCE: urgent / zero-banter (user interrupted or pushed back ${stance.bargeInCount}x — drop jokes, own issues directly, ultra-crisp 1-line answers until resolved).`
  }
  return `STANCE: energy=${stance.energy}, banter=${stance.banter}, pushback=${stance.pushback} (Co-Founder candor — flag bloat or weak ideas lightly, zero sycophancy).`
}

export function formatSarahPinnedMemoryBlock(options: {
  readonly entries: ReadonlyArray<SarahPinnedMemoryEntry>
  readonly morningPickup?: string | null | undefined
}): string {
  const byCat: Record<SarahMemoryCategory, Array<string>> = {
    soul: [],
    user: [],
    lore: [],
    project: []
  }
  for (const item of options.entries) {
    const clean = item.text.trim().replace(/\s+/g, " ")
    if (!clean) continue
    byCat[item.category].push(`- ${clean}`)
  }

  const sections: Array<string> = []
  if (options.morningPickup && options.morningPickup.trim()) {
    sections.push(`MORNING PICKUP (use naturally on greeting if relevant, don't force it):\n${options.morningPickup.trim()}`)
  }
  if (byCat.soul.length > 0) {
    sections.push(`SOUL OVERRIDES (learned persona coaching):\n${byCat.soul.slice(0, 8).join("\n")}`)
  }
  if (byCat.user.length > 0) {
    sections.push(`USER PROFILE:\n${byCat.user.slice(0, 10).join("\n")}`)
  }
  if (byCat.lore.length > 0) {
    sections.push(`SHARED LORE & MILESTONES:\n${byCat.lore.slice(0, 8).join("\n")}`)
  }
  if (byCat.project.length > 0) {
    sections.push(`ACTIVE PROJECTS:\n${byCat.project.slice(0, 8).join("\n")}`)
  }

  const joined = sections.join("\n\n")
  if (joined.length <= MAX_PINNED_MEMORY_CHARS) return joined
  return `${joined.slice(0, MAX_PINNED_MEMORY_CHARS - 1)}…`
}

export function updateSarahStanceFromSignal(
  current: SarahConversationalStance,
  signal:
    | { readonly kind: "barge_in" }
    | { readonly kind: "negative_feedback" }
    | { readonly kind: "positive_feedback" }
    | { readonly kind: "resolved" }
    | { readonly kind: "set_mode"; readonly pushback?: SarahStancePushback; readonly banter?: SarahStanceBanter }
): SarahConversationalStance {
  switch (signal.kind) {
    case "barge_in": {
      const nextCount = current.bargeInCount + 1
      return {
        ...current,
        energy: nextCount >= 2 ? "urgent" : "focused",
        banter: nextCount >= 2 ? "low" : current.banter,
        frustrationGuard: nextCount >= 2,
        bargeInCount: nextCount
      }
    }
    case "negative_feedback":
      return {
        ...current,
        energy: "urgent",
        banter: "low",
        frustrationGuard: true,
        bargeInCount: current.bargeInCount + 1
      }
    case "positive_feedback":
      return {
        ...current,
        energy: "calm",
        banter: "playful",
        frustrationGuard: false,
        bargeInCount: 0
      }
    case "resolved":
      return {
        ...current,
        energy: "focused",
        banter: "dry",
        frustrationGuard: false,
        bargeInCount: 0
      }
    case "set_mode":
      return {
        ...current,
        ...(signal.pushback ? { pushback: signal.pushback } : {}),
        ...(signal.banter ? { banter: signal.banter } : {})
      }
  }
}
