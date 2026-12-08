# Company Agent Bench (`evals/company-agent-bench/`)

Open, local-first **Company-Understanding Replay & Colleague Communication Evaluation Harness** specified in [COMPANY_ALIGNED_OPERATORS_SPEC.md](../../docs/pro/COMPANY_ALIGNED_OPERATORS_SPEC.md) (§9, §12, §14 Phase O4).

## Why This Benchmark Exists

Before layering custom memory, RAG, or summary pipelines on top of team chat history, every memory/retrieval change must prove it **equals or beats a simple chronological search baseline** (`SimpleChronologicalSearchHarness`) under strict temporal cutoffs (`ts < target_ts`)—and every colleague communication model or sovereign LoRA must prove genuine colleague judgment rather than RLHF assistant habits or casual style-hacking.

## Directory Layout

```text
evals/company-agent-bench/
├── README.md
├── run.sh                              # Single entrypoint: mine | replay | elo | gate
├── tsconfig.json                       # Strict Effect v4.2.0 + @effect/language-service config
├── vitest.config.ts                    # @effect/vitest zero-disk test runner config
├── schema/
│   ├── replay-question.schema.json     # Suite A: Authorship / Mentions / ReplyMatching
│   ├── context-bank.schema.json        # Suite B: 30–40 atomic facts (ts < target_ts) + real_message
│   └── scorecard.schema.json           # Unified Suite A + Suite B scorecard & bootstrap CIs
├── tools/
│   ├── types.ts                        # Effect v4 Schema mirrors, CompanyBenchError, fail-closed sanitizer
│   ├── normalize-surface.ts            # Pure deterministic casing/punctuation/spelling equalizer
│   ├── bradley-terry.ts                # Pure deterministic Elo (Real=1000) + 95% bootstrap CIs + Pareto
│   ├── mine-replay.ts                  # Effect-native Suite A chronological replay miner
│   ├── mine-context-bank.ts            # Effect-native Suite B context-bank miner (30–40 facts)
│   ├── simple-search-harness.ts        # Canonical baseline (chronological search + read only)
│   ├── openagents-memory-harness.ts    # Subject under test (MemoryLedgerStore + predicate retrieval)
│   ├── blind-behavior-grader.ts        # Assistant habits, colleague behaviors, context-bank selection & ablations
│   └── cli.ts                          # Effect ManagedRuntime CLI for mine | replay | elo | gate
├── tests/
│   └── company-agent-bench.test.ts     # @effect/vitest + makeMemoryFileSystem suite (zero disk leaks)
└── fixtures/
    └── synthetic-acme-workspace/       # Safe, non-PII 8-teammate / 6-channel CI fixture
        └── workspace.json
```

## Quick Start

Run the full regression gate on the bundled non-PII synthetic fixture (zero external API keys, runs in `< 5s`):

```sh
evals/company-agent-bench/run.sh gate --fixture synthetic-acme-workspace
```

### Subcommands

- **`mine`**: Sanitizes a workspace export (fail-closed via `@openagentsinc/shared`'s `scanMemoryWriteForSecrets` + email/token scrubbers) and mines Suite A replay questions + Suite B Context-Bank snapshots (`30–40` atomic facts each, strictly `ts < target_ts`):
  ```sh
  evals/company-agent-bench/run.sh mine --fixture synthetic-acme-workspace --out /tmp/cab-mined
  ```
- **`replay`**: Runs Suite A (`Authorship`, `Mentions` across `ownership_expertise`, `current_involvement`, `perspective_collaboration`, and `ReplyMatching`) comparing `SimpleChronologicalSearchHarness` vs `OpenAgentsMemoryHarness`:
  ```sh
  evals/company-agent-bench/run.sh replay --fixture synthetic-acme-workspace
  ```
- **`elo`**: Runs Suite B Context-Bank Colleague Elo (`Real = 1000`), 95% question-level bootstrap CIs, USD-per-1k-replies Pareto frontier, Surface-Form Equalization ablation (flagging style-hacking if win rate drops `> 5 pp`), Stripped-Prompt ablation, and Independent Blind Behavior Grading:
  ```sh
  evals/company-agent-bench/run.sh elo --fixture synthetic-acme-workspace
  ```
- **`gate`**: Runs the full end-to-end pipeline (`mine` + `replay` + `elo` + sanitization audit) and writes an optional JSON scorecard (`--out <path>` or `--json`):
  ```sh
  evals/company-agent-bench/run.sh gate --fixture synthetic-acme-workspace --json
  ```

## Mandatory Retrieval Regression Gate Contract

`run.sh gate` exits **non-zero** if any of the following fail:

1. `openagents_memory_overall_acc < simple_search_overall_acc`
2. `perspective_collaboration_acc < simple_search_perspective_acc - 0.02` (configurable via `--perspective-tolerance`)
3. `future_leakage_violations > 0` (hard physical temporal cutoff `ts < target_ts`)
4. `sanitization_audit.passed === false` (`0` leaked secrets, emails, or tokens allowed)

## Running Tests & Diagnostics

```sh
pnpm exec vitest run --config evals/company-agent-bench/vitest.config.ts
pnpm exec tsc --noEmit -p evals/company-agent-bench/tsconfig.json
pnpm exec effect-language-service diagnostics --project evals/company-agent-bench/tsconfig.json --severity warning,error
```
