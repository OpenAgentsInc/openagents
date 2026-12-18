---
name: tear
description: Add tear tests to OpenAgents and read their failures. Property-based tests (@anomaly/tear/pbt/vitest in Vitest) check a rule for every generated input. Model tests (tear test) drive a real Effect 4 service, app, or multi-host system through seeded sequences of actions, including concurrent rounds and Effect fiber schedules, to find state, concurrency, and protocol bugs. Failures shrink to a minimal case and replay exactly from a tpbt1_ token. Use when asked to write a property or model test, when testing parsers, reducers, data structures, or stateful/concurrent Effect code, hunting races or flaky failures, or reproducing a tear replay token.
---

# tear

tear finds bugs by generating inputs (property tests) or sequences of actions (model tests) against **your real code**, then **shrinks** any failure to a minimal case and prints a **replay token** (`tpbt2_…` for property tests, `tpbt1_…` for model tests) that reproduces it exactly. Nothing is mocked except external services, which tear stands in for at the network boundary.

## OpenAgents Workspace Conventions

- `@anomaly/tear` (`0.4.0`) and `@anomaly/tear-browser` (`0.4.0`) are pinned in `pnpm-workspace.yaml` (`catalog:`) and wired into workspace `devDependencies`.
- **Property-based tests** (`@anomaly/tear/pbt` + `@anomaly/tear/pbt/vitest`) live beside existing Vitest tests (`*.pbt.test.ts` / `*.test.ts`) and run inside `pnpm test:packages` / `pnpm --dir <pkg> test` with no Bun dependency.
- **Model & system tests** (`*.tear.ts`, `*.system.ts`) are registered in `scripts/tear-runner.mjs` and run via `pnpm test:tear` (requires `bun` on `PATH`). Use `@anomaly/tear/host/effect` (`EffectHostScheduler`, `effectHost`, `effect`) for Effect 4 services.
- **Browser UI state-tree tests** (`*.tear.tsx` via `browser()` from `@anomaly/tear-browser`) run via `pnpm test:tear:ui` and support `--record <DIR>` + `pnpm exec tear view <DIR>` (`createFrameSeriesRecorder` / `createTerminalSpanRecorder` from `@anomaly/tear/host/record`).
- **Regression pinning & DST gate**: Pin shrunk counterexamples into `tear.pins.json` with `pnpm exec tear pin <file> <token>`, export static Vitest tests with `pnpm exec tear export --pins --runner vitest`, and keep `pnpm test:tear:pins:check` + `pnpm test:tear:dst` green (both gated in `pnpm verify`).
- **Planted-bug & determinism gates**: Run `pnpm test:tear:planted` (verifies every registered model catches its `bug:` variant), `pnpm test:tear:determinism` (verifies `--replay <token> --twice`), and `pnpm test:tear:soak` (`--schedule random`, `PBT_PROFILE=nightly`).
- **Coax boundary**: keep pure Coax invariants (`runtime/`, `protocols/`, `apps/cli/`) in Coax `#forall` + `#authority` (`coax mutate --changed`). Use Tear for TypeScript / Effect 4 / Web / Desktop / Swift concurrency and protocol testing.
- `.tear-failures/` is gitignored at the repo root.

## Work in passes

Don't write an exhaustive test first. Start small, see it work, and go deeper only when the small one finds nothing.

- **Pass 1, a simple test.** One target, one host, two to four actions, one or two invariants, `maxSteps` around 10. For a property: one generator and one rule. Run it, plant a bug to prove it fails, replay the token, revert.
- **Stop and report.** Tell the user what the test covers, that it passed (N runs), the planted bug it caught, and the replay command. Then ask whether to go deeper and what to add. If the user only asked you to write a test or a model, stop here: don't keep growing it on your own.
- **Later passes, when asked** (or when the user asked you to hunt for bugs and pass 1 found nothing): add actions (edge operations, errors, cancellation, the next feature), add invariants, raise `maxSteps` and `--runs`, turn on `concurrency` and `--schedule random|pct`, stand in for an external service, or split the app into a system of hosts. One addition per pass, each run and reported.

## The loop (each pass)

1. **Read the package first.** Its `tsconfig.json`, `vitest.config.ts`, Effect 4 layers, and existing tests. Add tear *inside* that setup, not next to it.
2. **Pick one small, high-value target** and the lightest layer that reaches its risk (table below).
3. **Wire dependency** with `"@anomaly/tear": "catalog:"` in the package's `devDependencies` if not already present.
4. **Write the test** beside the package's existing tests, following its conventions. If the code can run **concurrently** in production (async functions or Effect fibers that yield between reading and writing, several workers, request handlers), even pass 1 lets calls overlap: `concurrency: 2` (see Concurrency and rounds).
5. **Run it and see it pass.** That's the baseline. If it already fails, you may have found a real bug: replay its token to confirm, report it, and don't silently hide it. Mark a filed real bug with `knownBug("name", { issue })` only when continuing exploration past it.
6. **Prove it can fail**: plant a bug (below) and run again. A test you haven't seen fail proves nothing.
7. **Read the failure**: the minimal counterexample or shrunk steps, and the printed replay command. Replay the token once (with `--twice` for model tests), then remove any temporary planted bug and check the test passes again.
8. **Wire it into workspace commands**: property tests run automatically in `pnpm test:packages`; model/system tests run in `pnpm test:tear`.
9. **Report only what you ran and saw**: the file, its assertion names as written, the commands and their actual output.

## Pick the layer

| The risk | Use | Runs in |
|---|---|---|
| One example, validation, sequential CRUD | existing Vitest unit tests (no tear) | `pnpm --dir <pkg> test` |
| A rule that holds for **every input** to one function or data structure: round-trips, invariants, relations | **property test** (`@anomaly/tear/pbt/vitest`) | `pnpm --dir <pkg> test` |
| **Sequences of actions** against something stateful (Effect service, RPC connection, wallet ledger, queue, cache), or **calls overlapping** (check-then-act, lost updates, double claims) | **model test**: `*.tear.ts` with `test({...})` and a host (plus `EffectHostScheduler` for Effect 4 fibers) | `pnpm exec tear test` (needs `bun` on `PATH`) |
| Several processes talking (host hub & client, UI & backend, streaming SSE & fake LLM) | a **system**: `*.system.ts` over process hosts (`effectHost()`, `js()`, `browser()`) | `pnpm exec tear test` |

If you can say what's right **for one input without knowing any history**, write a property. If the right answer depends on what happened before, write a model test. Never re-implement the logic under test as a "shadow model": assert facts the real code shows (round-trips, invariants, what a reply must be given what the test already saw).

## Property tests (Vitest)

Use `@anomaly/tear/pbt/vitest` inside `*.pbt.test.ts` or `*.test.ts`:

```ts
import { expect } from "vitest";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";

propTest(
  "parseDuration(formatDuration(ms)) round-trips",
  property(gen.int({ min: 0, max: 10 * 24 * 3600 * 1000 }), (ms, cx) => {
    cx.collect(ms < 1000 ? "sub-second" : "seconds+");
    expect(parseDuration(formatDuration(ms))).toBe(ms);
  }),
);
```

- `property(gen1, gen2, …, (a, b, …, cx) => …)`; `propTest(name, options?, prop)` runs pinned examples, saved failures, 100 random cases, and the shrinker.
- Generators: `gen.int({min,max})`, `gen.float64()`, `gen.bool()`, `gen.string({ maxLength, charset })`, `gen.stringOf(gen.char(), …)`, `gen.constantFrom(…)`, `gen.oneOf(…)`, `gen.array(g, { minLength, maxLength })`, `gen.uniqueArray`, `gen.tuple(…)`, `gen.record({ … })`, `gen.option(g)`, `g.map(f)`, `g.filter(p)`, `gen.recursive`. `assume(cond)` discards an input; `cx.collect(label)` reports the input mix.
- Keep inputs **small** so collisions and boundaries happen often: integers in `0..10`, a handful of distinct keys, short lists.
- Check the function's **whole contract**, not one symptom.

### Reading a property failure

Vitest prints `Verdict`, the seed, `Minimal counterexample`, `Saved to: .tear-failures/<test>.jsonl`, and `Replay natively: PBT_REPLAY=tpbt1_… vitest run ... -t '<name>$'`. Once a bug is fixed, pin its minimal input with `.example([...])`. `PBT_PROFILE=nightly` runs 1,000 cases.

## Hosts

A model test talks to **hosts** (`open`, `act`, `observe`, `close`, plus optional `round` and `scheduler`):

| Host | What it runs |
|---|---|
| `host({...})` from `@anomaly/tear/mbt` | A local host: your app/service in the test's own process. Start here. |
| `EffectHostScheduler` / `EffectRuntime` from `@anomaly/tear/host/effect` | Schedules Effect 4 fibers deterministically inside a local host (`--schedule random|pct`). |
| `effectHost()` from `@anomaly/tear/host/effect` | An Effect 4 app as a process host inside `*.system.ts`, its fibers, clock, and HTTP/SSE scheduled by tear. |
| `js()` from `@anomaly/tear/host/js` | A JS/TS app in its own Bun/Node process, its network and timers through tear. |
| `browser()` from `@anomaly/tear-browser` | A UI component or page in headless Chromium (`*.tear.tsx`). |
| Fake services (`services: ["llm"]`) | Stand-ins for external HTTP/SSE APIs answered by the test via `reply.*`. |

## Model tests (TypeScript)

```ts
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";

const svcHost = host<App, Act, Reply, Snap>({
  open: (ctx) => createApp({ buggy: ctx.bug === "race" }),
  act: (app, a) => app.apply(a),
  observe: (app) => app.snapshot(),
});

export default test<Act, State, { app: typeof svcHost }>({
  id: "my-service",
  bug: "race",
  maxSteps: 12,
  concurrency: 2,
  hosts: { app: svcHost },
  state: () => ({ /* only what the real app can't tell you */ }),
  choices(w): Choice<Act>[] { return [choice(/* ... */)]; },
  act(w, a) { w.hosts.app.send(a); },
  reply(w, sent, reply) { /* check reply invariants */ },
  check(w) { /* check global quiet invariants */ },
});
```

### Concurrency, schedules, and planting bugs

- With `concurrency: 2` (or `3`), Tear runs rounds of overlapping actions (`[a | b]`) in the same tick.
- With an Effect host scheduler (`EffectHostScheduler`), `--schedule random` or `--schedule pct` lets Tear choose which runnable Effect fiber executes next. Every choice is recorded in the `tpbt1_` token.
- Declare `bug: "name"` in `test({...})` and wire the buggy path only inside the test host harness (never in shipped production code!) when `ctx.bug === "name"`, so `pnpm exec tear test FILE --plant-bug` always proves the test catches the bug and `--fixed` tests the real code.

## Rules that matter

- **Name every assertion**: `expect(x, "name")`, `assert(cond, "name")`. The name is the failure's identity; tear shrinks and groups by it.
- **`choices`, `observe`, and `check` are read-only**, and `choices` is synchronous.
- **State is optional and JSON-only.** Change it only in `act` and `reply`.
- **Determinism**: no wall clock, `Math.random`, or real network in test code; verify with `--twice`.
- **Pending sends** at trial end fail as `pending-act:<host>:<tag>` unless `allowPending: true`.

## CLI essentials

```sh
pnpm exec tear test [FILE] [--test ID] [--runs N] [--seed S] [--max-steps N] [--time 5m --progress]
                    [--schedule random|pct] [--concurrency N] [--plant-bug | --fixed]
                    [--replay TOKEN [--twice]] [--record DIR] [--json]
pnpm exec tear view DIR | pnpm exec tear view --explore FILE
pnpm exec tear pin FILE TOKEN --id <ID> [--plant-bug] [--pin-out PATH]
pnpm exec tear export --pins --runner vitest [--check]
pnpm test:tear && pnpm test:tear:dst && pnpm test:tear:pins:check
pnpm test:tear:planted && pnpm test:tear:determinism && pnpm test:tear:soak
pnpm exec tear doctor
```
