/**
 * Layer 3 — Curated Bundled Skills Pack (`verify`, `simplify`, `debug`, `batch`, `loop`).
 *
 * Registered automatically via `discoverSkills` with `source: "bundled"` and
 * `sourceDir: "<bundled>"` (lower precedence than workspace, global, and plugin skills
 * so user/workspace skills cleanly override any bundled skill of the same name).
 */
import type { DiscoveredSkillEntry } from "../discovery.ts"
import { BATCH_SKILL_CONTENT, BATCH_SKILL_ENTRY, BATCH_SKILL_NAME, BATCH_SKILL_PATH } from "./batch.ts"
import { DEBUG_SKILL_CONTENT, DEBUG_SKILL_ENTRY, DEBUG_SKILL_NAME, DEBUG_SKILL_PATH } from "./debug.ts"
import { LOOP_SKILL_CONTENT, LOOP_SKILL_ENTRY, LOOP_SKILL_NAME, LOOP_SKILL_PATH } from "./loop.ts"
import {
  SIMPLIFY_SKILL_CONTENT,
  SIMPLIFY_SKILL_ENTRY,
  SIMPLIFY_SKILL_NAME,
  SIMPLIFY_SKILL_PATH
} from "./simplify.ts"
import {
  VERIFY_SKILL_CONTENT,
  VERIFY_SKILL_ENTRY,
  VERIFY_SKILL_NAME,
  VERIFY_SKILL_PATH
} from "./verify.ts"

export const BUNDLED_SKILL_NAMES = [
  VERIFY_SKILL_NAME,
  SIMPLIFY_SKILL_NAME,
  DEBUG_SKILL_NAME,
  BATCH_SKILL_NAME,
  LOOP_SKILL_NAME
] as const

export type BundledSkillName = (typeof BUNDLED_SKILL_NAMES)[number]

export interface CuratedBundledSkillDefinition {
  readonly entry: DiscoveredSkillEntry
  readonly content: string
}

export const CURATED_BUNDLED_SKILLS: ReadonlyArray<CuratedBundledSkillDefinition> = [
  { entry: VERIFY_SKILL_ENTRY, content: VERIFY_SKILL_CONTENT },
  { entry: SIMPLIFY_SKILL_ENTRY, content: SIMPLIFY_SKILL_CONTENT },
  { entry: DEBUG_SKILL_ENTRY, content: DEBUG_SKILL_CONTENT },
  { entry: BATCH_SKILL_ENTRY, content: BATCH_SKILL_CONTENT },
  { entry: LOOP_SKILL_ENTRY, content: LOOP_SKILL_CONTENT }
]

const CONTENT_BY_KEY = new Map<string, string>([
  [VERIFY_SKILL_NAME, VERIFY_SKILL_CONTENT],
  [VERIFY_SKILL_PATH.toLowerCase(), VERIFY_SKILL_CONTENT],
  [SIMPLIFY_SKILL_NAME, SIMPLIFY_SKILL_CONTENT],
  [SIMPLIFY_SKILL_PATH.toLowerCase(), SIMPLIFY_SKILL_CONTENT],
  [DEBUG_SKILL_NAME, DEBUG_SKILL_CONTENT],
  [DEBUG_SKILL_PATH.toLowerCase(), DEBUG_SKILL_CONTENT],
  [BATCH_SKILL_NAME, BATCH_SKILL_CONTENT],
  [BATCH_SKILL_PATH.toLowerCase(), BATCH_SKILL_CONTENT],
  [LOOP_SKILL_NAME, LOOP_SKILL_CONTENT],
  [LOOP_SKILL_PATH.toLowerCase(), LOOP_SKILL_CONTENT]
])

export function getCuratedBundledSkills(): ReadonlyArray<DiscoveredSkillEntry> {
  return CURATED_BUNDLED_SKILLS.map((item) => item.entry)
}

export function getCuratedBundledSkillContent(nameOrPath: string): string | undefined {
  const normalized = nameOrPath.trim().toLowerCase()
  if (normalized.length === 0) return undefined
  return CONTENT_BY_KEY.get(normalized)
}

export {
  BATCH_SKILL_CONTENT,
  BATCH_SKILL_ENTRY,
  BATCH_SKILL_NAME,
  BATCH_SKILL_PATH,
  DEBUG_SKILL_CONTENT,
  DEBUG_SKILL_ENTRY,
  DEBUG_SKILL_NAME,
  DEBUG_SKILL_PATH,
  LOOP_SKILL_CONTENT,
  LOOP_SKILL_ENTRY,
  LOOP_SKILL_NAME,
  LOOP_SKILL_PATH,
  SIMPLIFY_SKILL_CONTENT,
  SIMPLIFY_SKILL_ENTRY,
  SIMPLIFY_SKILL_NAME,
  SIMPLIFY_SKILL_PATH,
  VERIFY_SKILL_CONTENT,
  VERIFY_SKILL_ENTRY,
  VERIFY_SKILL_NAME,
  VERIFY_SKILL_PATH
}
