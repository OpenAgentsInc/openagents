/**
 * Curated bundled skill: `batch` — Structured large-scale mechanical edits across files.
 */
import type { DiscoveredSkillEntry } from "../discovery.ts"

export const BATCH_SKILL_NAME = "batch" as const
export const BATCH_SKILL_PATH = "<bundled>:batch/SKILL.md" as const
export const BATCH_SKILL_DESCRIPTION =
  "Plan and execute consistent multi-file refactors or migrations with inventory tracking, chunked verification, and diff auditing."

export const BATCH_SKILL_ENTRY: DiscoveredSkillEntry = {
  name: BATCH_SKILL_NAME,
  description: BATCH_SKILL_DESCRIPTION,
  skillPath: BATCH_SKILL_PATH,
  realPath: BATCH_SKILL_PATH,
  scope: "global",
  source: "bundled",
  sourceDir: "<bundled>",
  whenToUse:
    "When applying a uniform rename, API migration, lint fix, or structural transformation across many files.",
  argumentHint: "<transformation description and target glob>",
  context: "inline",
  userInvocable: true
}

export const BATCH_SKILL_CONTENT = `---
name: batch
description: ${BATCH_SKILL_DESCRIPTION}
when_to_use: When applying a uniform rename, API migration, lint fix, or structural transformation across many files.
argument-hint: "<transformation description and target glob>"
user-invocable: true
---

# Batch Multi-File Transformation

Execute wide mechanical changes safely and predictably without leaving half-migrated call sites.

## Steps
1. **Build an exact inventory:** Use \`grep\` / \`glob\` to enumerate every matching file and occurrence before editing. Record the initial count.
2. **Validate the pattern on 1–2 representative files:** Apply the transformation to a small sample, check edge cases (re-exports, tests, dynamic references), and run typecheck.
3. **Apply in bounded batches:** Process remaining files in logical groups (or delegate independent shards via subagents/worktrees when safe). Keep edits minimal and avoid unrelated formatting churn.
4. **Confirm zero stragglers:** Re-run the original search pattern to verify all intended targets were migrated (and list any intentional exceptions).
5. **Run full verification:** Execute typecheck, lint, and affected tests, then inspect \`git diff --stat\`.
`
