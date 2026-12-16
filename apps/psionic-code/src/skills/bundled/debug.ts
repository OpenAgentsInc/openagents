/**
 * Curated bundled skill: `debug` — Evidence-driven root-cause debugging.
 */
import type { DiscoveredSkillEntry } from "../discovery.ts"

export const DEBUG_SKILL_NAME = "debug" as const
export const DEBUG_SKILL_PATH = "<bundled>:debug/SKILL.md" as const
export const DEBUG_SKILL_DESCRIPTION =
  "Systematically reproduce a failure, isolate its root cause with concrete evidence, apply a minimal fix, and add a regression test."

export const DEBUG_SKILL_ENTRY: DiscoveredSkillEntry = {
  name: DEBUG_SKILL_NAME,
  description: DEBUG_SKILL_DESCRIPTION,
  skillPath: DEBUG_SKILL_PATH,
  realPath: DEBUG_SKILL_PATH,
  scope: "global",
  source: "bundled",
  sourceDir: "<bundled>",
  whenToUse:
    "When investigating a bug, flaky test, crash, unexpected output, or performance regression.",
  argumentHint: "<symptom, error message, or failing test>",
  context: "inline",
  userInvocable: true
}

export const DEBUG_SKILL_CONTENT = `---
name: debug
description: ${DEBUG_SKILL_DESCRIPTION}
when_to_use: When investigating a bug, flaky test, crash, unexpected output, or performance regression.
argument-hint: "<symptom, error message, or failing test>"
user-invocable: true
---

# Root-Cause Debugging Workflow

Diagnose failures from observed runtime evidence before editing production code.

## Steps
1. **Reproduce deterministically:** Run the smallest command or test that reproduces the exact error. Capture the verbatim error message and stack trace.
2. **Form falsifiable hypotheses:** List 2–3 concrete mechanisms that could explain the symptom and rank them by likelihood.
3. **Trace the real call path:** Read the actual invoked functions and state transitions — never assume from filenames or stale comments.
4. **Fix the underlying defect class:** Patch the root cause (and any sibling paths sharing the same bug) rather than papering over one input.
5. **Lock in a regression test:** Add a focused test that fails before the fix and passes after it, then run the surrounding suite to confirm no collateral breakage.
`
