/**
 * Curated bundled skill: `loop` — Iterative measure-change-verify improvement loop.
 */
import type { DiscoveredSkillEntry } from "../discovery.ts"

export const LOOP_SKILL_NAME = "loop" as const
export const LOOP_SKILL_PATH = "<bundled>:loop/SKILL.md" as const
export const LOOP_SKILL_DESCRIPTION =
  "Run a disciplined measure-change-verify iteration loop with explicit baseline metrics, bounded rounds, and regression guards."

export const LOOP_SKILL_ENTRY: DiscoveredSkillEntry = {
  name: LOOP_SKILL_NAME,
  description: LOOP_SKILL_DESCRIPTION,
  skillPath: LOOP_SKILL_PATH,
  realPath: LOOP_SKILL_PATH,
  scope: "global",
  source: "bundled",
  sourceDir: "<bundled>",
  whenToUse:
    "When iteratively improving a metric (test pass rate, latency, bundle size, lint count) or polling a bounded fix-verify cycle.",
  argumentHint: "<goal metric and verification command>",
  context: "inline",
  userInvocable: true
}

export const LOOP_SKILL_CONTENT = `---
name: loop
description: ${LOOP_SKILL_DESCRIPTION}
when_to_use: When iteratively improving a metric (test pass rate, latency, bundle size, lint count) or polling a bounded fix-verify cycle.
argument-hint: "<goal metric and verification command>"
user-invocable: true
---

# Disciplined Iteration Loop

Drive a measurable target to completion through bounded, evidence-backed iterations.

## Rules
1. **Capture the baseline first:** Run the exact verification/measurement command before making any edits and record the numeric baseline.
2. **One cohesive hypothesis per round:** Make a focused change aimed at the highest-leverage bottleneck or failure cluster.
3. **Measure with hard timeouts:** Re-run the exact same measurement command after each round with a strict timeout.
4. **Keep or revert honestly:** Retain changes that strictly improve the metric without breaking invariants; revert regressions immediately rather than stacking workarounds.
5. **Respect stop conditions:** Stop as soon as the goal is met, when 3 consecutive rounds yield no improvement, or when the round budget is reached — summarizing baseline, final metric, and each round's delta.
`
