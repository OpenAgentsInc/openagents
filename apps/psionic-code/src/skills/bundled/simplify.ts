/**
 * Curated bundled skill: `simplify` — Review and simplify recent changes without changing behavior.
 */
import type { DiscoveredSkillEntry } from "../discovery.ts"

export const SIMPLIFY_SKILL_NAME = "simplify" as const
export const SIMPLIFY_SKILL_PATH = "<bundled>:simplify/SKILL.md" as const
export const SIMPLIFY_SKILL_DESCRIPTION =
  "Audit recent edits for unnecessary complexity, duplication, dead code, and readability while preserving exact behavior."

export const SIMPLIFY_SKILL_ENTRY: DiscoveredSkillEntry = {
  name: SIMPLIFY_SKILL_NAME,
  description: SIMPLIFY_SKILL_DESCRIPTION,
  skillPath: SIMPLIFY_SKILL_PATH,
  realPath: SIMPLIFY_SKILL_PATH,
  scope: "global",
  source: "bundled",
  sourceDir: "<bundled>",
  whenToUse:
    "After a working implementation lands and you want to tighten readability, remove duplication, and eliminate dead paths.",
  argumentHint: "[file or git range]",
  context: "inline",
  userInvocable: true
}

export const SIMPLIFY_SKILL_CONTENT = `---
name: simplify
description: ${SIMPLIFY_SKILL_DESCRIPTION}
when_to_use: After a working implementation lands and you want to tighten readability, remove duplication, and eliminate dead paths.
argument-hint: "[file or git range]"
user-invocable: true
---

# Simplify Without Behavior Drift

Review the target files or current \`git diff\` and reduce accidental complexity while preserving every externally observable behavior and public contract.

## Checklist
1. **Reuse existing helpers:** Replace hand-rolled logic when a shared utility already exists in the workspace.
2. **Eliminate duplication & dead branches:** Collapse repeated conditionals, unused variables, redundant wrappers, and unreachable fallbacks.
3. **Flatten control flow:** Prefer early returns and small, clearly named pure helpers over deeply nested blocks.
4. **Tighten types & invariants:** Narrow loose \`any\`/optional types where invariants already guarantee a concrete shape, without breaking callers.
5. **Re-verify:** After every simplification pass, run typecheck and tests to confirm zero regressions.
`
