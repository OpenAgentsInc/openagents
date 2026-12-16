/**
 * Curated bundled skill: `verify` — End-to-end build, typecheck, and test verification.
 */
import type { DiscoveredSkillEntry } from "../discovery.ts"

export const VERIFY_SKILL_NAME = "verify" as const
export const VERIFY_SKILL_PATH = "<bundled>:verify/SKILL.md" as const
export const VERIFY_SKILL_DESCRIPTION =
  "Run build, typecheck, lint, and targeted tests after edits and report exact observed verification results."

export const VERIFY_SKILL_ENTRY: DiscoveredSkillEntry = {
  name: VERIFY_SKILL_NAME,
  description: VERIFY_SKILL_DESCRIPTION,
  skillPath: VERIFY_SKILL_PATH,
  realPath: VERIFY_SKILL_PATH,
  scope: "global",
  source: "bundled",
  sourceDir: "<bundled>",
  whenToUse:
    "After implementing a feature or bugfix, before claiming completion, or when validating a diff.",
  argumentHint: "[scope or test command]",
  context: "inline",
  userInvocable: true
}

export const VERIFY_SKILL_CONTENT = `---
name: verify
description: ${VERIFY_SKILL_DESCRIPTION}
when_to_use: After implementing a feature or bugfix, before claiming completion, or when validating a diff.
argument-hint: "[scope or test command]"
user-invocable: true
---

# Verify Changes End-to-End

Run real verification checks against the modified code before reporting completion.

## Protocol
1. **Inspect the diff first:** Run \`git status --short\` and \`git diff --stat\` to identify every modified package, module, and public interface.
2. **Run static checks:** Execute the workspace typecheck and lint commands covering all touched packages (never skip type errors).
3. **Run targeted unit and integration tests:** Execute the exact test suites covering modified files and sibling callers. If a test fails, read the full failure output, fix the root cause, and re-run until green.
4. **Verify runtime behavior:** When changes touch a CLI, server, or interactive workflow, run a real smoke command or live check with an explicit timeout.
5. **Report truthfully:** Cite every exact command executed and its real exit status and counts. Explicitly name anything skipped, timed out, or unverified — never claim a check passed without running it.
`
