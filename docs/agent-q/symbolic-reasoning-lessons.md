# Lessons from symbolic reasoning for Agent Q

**Date:** 2026-12-06
**Status:** Design input for [`MASTER_SPEC.md`](MASTER_SPEC.md). Nothing here is shipped or measured on Agent Q yet.

This document lists what Agent Q should take from symbolic reasoning work on interactive puzzle benchmarks, and what it should leave behind. Each lesson states the evidence, what Agent Q does about it, and how to check that it helped.

## Sources

- **Public ARC-AGI-3 results in 2026.** The benchmark drops an agent into a turn-based game with no rules and no stated goal, and scores it on how few actions it needs compared with first-time human players.
- **Our own deterministic symbolic solver work on the same class of games.** That work induces a causal model of each game from observations, with no model calls, and plans against it.
- **[Episode 286](../transcripts/286.md) and [Episode 287](../transcripts/287.md).** They cover the "System One" coding agent design and the Coder One experiments, which are our closest evidence on moving work out of the model and into code.

## The evidence in brief

**ARC-AGI-3.** Frontier scores went from about 0.5% at launch to above 97% in about five months. Three findings matter here:

- The same model weights scored 62.7% in a harness that discards reasoning between moves and 98.6% in one that keeps reasoning and compacts context. Memory across turns was the bottleneck, not reasoning ability.
- Every winning system builds an explicit symbolic model of the game: a private shorthand for objects and rules, an emulator it writes and tests plans in, or a program it revises when a prediction fails.
- Outcomes are close to binary. Once a system understands the mechanics, it executes within the human efficiency range. Failure mostly means it never worked out the rules.

**Our symbolic solver work.** A model of the world that explains every observed transition lets a plain search solve a level in milliseconds, often in fewer actions than a human. The cost is that each new mechanic takes engineering to induce, and progress arrives one mechanic at a time.

**Coder One (Episode 287).** A small judgment model and a deterministic loop were put in front of a strong coding model. Results came from eight Terminal-Bench tasks at three trials each, which is a development signal and not a benchmark result.

- Deterministic read-only probes plus cheap judgments built a briefing in one to five seconds. The strong model then made zero exploratory commands and started on the fix.
- With the same model and the same pass rate, cost fell 61% and agent time fell 37%.
- Feeding judgments to the model as hints barely helped. Choosing what evidence the model sees first changed outcomes.
- The gains came from structure (removing an explorer, running probes, cutting the tool list), not from prompt wording.

## Lessons

### 1. Treat memory across turns as the first lever

A 36-point gain from the harness alone, with unchanged weights, is the strongest outside evidence for Agent Q's bet that a co-designed harness can close much of the gap between a local model and a frontier one.

**For Agent Q:** Measure reasoning retention and compaction quality before anything else in phases Q1 and Q2. Run every benchmark with retention on and off, and report both.

### 2. Compact into a state ledger, not a prose summary

The systems that won kept a compact symbolic record: confirmed facts, rules, and unfinished plans. Episode 286 makes the matching point that generic compaction solves a hard compression problem and will be worse than compression that knows what to look for.

**For Agent Q:** `q.compaction.three-stage` writes a typed ledger with fixed sections:

- **Confirmed:** facts about the repo and task that an observation supports.
- **Hypotheses:** what Q believes but has not checked.
- **Plan:** remaining steps and the check that ends each one.
- **Never repeat:** approaches that failed, and why.

The ledger survives every compaction verbatim. A prose summary can sit beside it but does not replace it.

### 3. Hold an explicit, checkable model of the task

A symbolic solver tracks what fraction of observed transitions its model explains. When that number is below 100%, it knows it does not understand the world yet, and it knows which observation to study.

The coding analog is prediction. Before Q runs a command, it states what it expects: which test fails, what the command prints, which file changes. A wrong prediction means the model of the repo is wrong, and that is the moment to stop editing and re-orient.

**For Agent Q:** Record prediction and outcome for each verification step in the session log. Report prediction accuracy per session. A falling rate is a stall signal that does not depend on test counts.

### 4. Finish discovery before execution

ARC failures are mostly failures to work out the rules. Our own earlier agents failed the same way with blind edits at step zero. Coder One shows the fix: do the looking around deterministically, then hand the model the evidence.

**For Agent Q:** Add a step-zero probe battery.

1. Code runs read-only probes in parallel: file tree, README, test layout, toolchain versions, git status and recent history, and every path the task names.
2. A small local judgment model picks which outputs and files matter. In Agent Q that is the `q.sidecar.olmicro` role.
3. Code assembles the briefing and places it in the frozen prefix.

This matters more locally than in the cloud. Probes cost nothing, and each model turn on local hardware costs seconds.

### 5. Code owns control

Episode 287 states the rule: code owns control, the small model judges, and the executor generates. A probability informs a decision that code makes. It never grants authority, runs a command, or declares a task done.

Symbolic solvers work the same way. Once the model of the world is right, a deterministic planner executes it and nothing stochastic sits in the control path.

**For Agent Q:** This matches the `#authority` gate and the deterministic guards in the spec. Make it explicit that each step in a turn is one of four kinds:

| Kind | Performed by | Examples |
| :--- | :--- | :--- |
| Operation | Deterministic code | Probes, packing, pruning, exact checks |
| Judgment | Small local model | Relevance, progress, drift |
| Session | Main model | Design, edits, repair |
| Controller | Policy in code | Choosing the next step, stopping, escalating |

### 6. Use deterministic code where the problem is exact, but not instead of the model

The pattern that wins is a model that proposes a program and a deterministic checker that verifies it. A deterministic system alone can execute a known model perfectly, but it is slow to discover new ones. The public leaders pair a model with a verifier, and our symbolic solver work confirms why: without a synthesizer, every new mechanic is hand engineering.

**For Agent Q:** Read the spec's deterministic-first rules as "the model never does work that code can do exactly". Do not read them as "avoid the model". The model writes the candidate, and compiled exact cores, tools, and tests accept or reject it.

### 7. Refine on counterexamples, and do not commit on one observation

Two habits from program synthesis carry over directly:

- **One counterexample changes the model.** When an observation contradicts the current hypothesis, update the hypothesis. Do not retry the same action.
- **Ambiguous evidence needs a distinguishing probe.** In our solver work, a single observation often fit two different rules, and committing early produced errors later. The fix was to record both candidates and wait for the observation that separates them.

**For Agent Q:** When a failure has more than one plausible cause, Q names the candidates and runs the cheapest check that tells them apart before it edits. The stall guard treats a repeated identical action after a failure as a fault.

### 8. Break long work into subgoals with a progress measure that only moves one way

Symbolic planners make long horizons tractable by cutting them into short hops between landmarks, using a signal that only increases as subgoals lock in.

**For Agent Q:** Acceptance criteria and failing-test count are the landmarks. The plan in the ledger lists subgoals with the check that completes each one. The spec's stall gate already uses unchanged failing-test count; extend it to "no subgoal completed in N steps".

### 9. Probe reversibly before acting irreversibly

A good solver tests whether a move can be undone, and defers moves that shrink its options until reversible probes run out.

**For Agent Q:** Most coding actions are reversible through git, so this applies to the exceptions: deletes outside the worktree, migrations, pushes, deploys, and anything that spends money. Q simulates or dry-runs these first. This fits the existing `#authority` and worktree rules.

### 10. Keep a sub-minute deterministic loop for harness work

The symbolic solver work ran on a loop under a minute with bit-identical replay, a written experiment ledger, mutation testing, and a holdout gate that every change had to keep green. Episode 287 reached the same conclusion from the other side: test each component alone in seconds, pin everything, change one thing at a time, and state the noise.

**For Agent Q:**

- Build a replay loop on recorded sessions through `q.inference.replay-fixture` that runs in under a minute and gives identical output on repeat runs.
- Keep an experiment ledger: hypothesis, change, result, and verdict for every attempt, including the ones that failed.
- Count setup time. In Episode 287, setup averaged 273 seconds against 52 seconds of agent work.
- Run Terminal-Bench in containers to confirm a result, not to find one.

### 11. Score completion and efficiency separately

The main outside criticism of the ARC-AGI-3 score is that it blends finishing with finishing quickly, so one number cannot be interpreted. The same review notes that models were never told that efficiency mattered.

**For Agent Q:** Report pass rate, turns, tokens, and wall time as separate columns. When one number is needed for a decision, use the objective from Episode 287: cost, plus a weight on time, plus the probability of failure times the cost of finishing the task another way. Tell Q in its prompt when efficiency is being measured.

### 12. Change structure before wording

On ARC-AGI-3 the jump came from a harness change. In Coder One the gains came from removing a component, adding probes, and cutting the tool list. The one prompt change with a clear effect fixed one model and slowed another by 50%.

**For Agent Q:** Prompt text is a tunable surface that is measured like everything else, but it is not the first lever. This supports the spec's rule of fixing a thinking spiral in the sampler and not in the prompt.

## A tension to resolve

Episode 286 asks how you would design an agent if the model had no KV cache, and argues that context should be rebuilt per query. The spec does the opposite: it keeps the prefix byte-immutable to protect cache reuse.

Both are right for their setting. On local hardware with recurrent state, changing an early token forces a re-prefill that costs wall time, so the cache constraint is physical. The synthesis is:

1. Spend deterministic work up front so the prefix you freeze is worth freezing (lesson 4).
2. Keep the prefix immutable between checkpoints.
3. Rebuild context from the ledger at compaction boundaries, where the re-prefill is paid once (lesson 2).

Open research question Q8 in the spec should measure this directly.

## What does not transfer

- **Perception and physics induction.** Segmenting a pixel grid and inducing game mechanics has no coding analog.
- **Learning the simulator.** A game agent must write its own emulator because real actions cost score. A coding agent already has the real one: the compiler and the tests are cheap and exact. Writing a model of them only pays where actions are slow or irreversible.
- **Minimal priors.** The benchmark removes language and convention on purpose. A repository is full of both, and Q should use them.
- **Puzzle solvers as compiled weight cores.** Search and constraint solvers run far faster as native code, as the spec's own honesty rule says.

## Proposed changes to the spec

| Lesson | Where it lands | Check |
| :--- | :--- | :--- |
| 1 | Benchmark battery, Q1 and Q2 | Pass rate with reasoning retention on and off |
| 2 | `q.compaction.three-stage` | Recall of ledger facts after compaction on long sessions |
| 3 | `q.loop.driver`, session log | Prediction accuracy per session |
| 4 | New step-zero probe plugin, `q.sidecar.olmicro` | Exploratory commands before the first edit; turns to first passing check |
| 5 | Plugin taxonomy | Every plugin declares one of the four kinds |
| 7 | `q.guard.stream-and-loop` | Repeated identical actions after a failure |
| 8 | Stall gate | Steps since the last completed subgoal |
| 10 | `q.inference.replay-fixture`, eval tooling | Loop time under one minute; identical output on repeat |
| 11 | Eval reports | Completion and efficiency in separate columns |

## Caveats

- The Coder One numbers come from eight tasks at three trials each. They show direction, not size.
- The ARC-AGI-3 reading that memory was the bottleneck is an interpretation of public results, not a controlled finding on our stack.
- A further benchmark axis is worth considering: run Agent Q on ARC-AGI-3 in the minimal harness. It tests exploration, modeling, and memory with no training contamination and has deterministic scoring.
