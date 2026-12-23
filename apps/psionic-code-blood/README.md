# `psionic-code-blood` (`psi-blood`) — Experimental Blood Client

Experimental pure-**Blood (`v0.0.19`)** native client, session DAG viewer, Darklit v2 `pkg/tui` frame renderer, `ATIF-v2.0` exporter, and `@file` fuzzy matcher for **Psionic Code**.

See the full engineering specification and benchmark receipts in [docs/psionic/2026-12-22-psionic-code-blood-experimental-spec.md](../../docs/psionic/2026-12-22-psionic-code-blood-experimental-spec.md).

## Toolchain Setup

```sh
curl -fsSLO https://github.com/anomalyco/blood/raw/HEAD/tools/install/install.sh && sh install.sh
export PATH="$HOME/.blood/bin:$PATH"
```

## Verify, Test & Build

```sh
cd apps/psionic-code-blood
blood pkg fetch
blood test
blood check && blood lint
blood build psionic_code_blood.main -o ./psi-blood
```

## CLI Usage

```sh
# List saved Psionic Code sessions (~/.openagents/psionic-code/sessions/*.jsonl)
./psi-blood sessions --limit 10

# Open a session (by ID, path, or 'latest') and render its Darklit v2 TUI frame
./psi-blood open latest --cols 120 --rows 36 --plain
./psi-blood open latest --json

# Export a saved session to ATIF-v2.0 JSONL or Markdown
./psi-blood export latest -f atif -o /tmp/session.atif.jsonl
./psi-blood export latest -f md -o /tmp/session.md

# Rank workspace @file candidates with pkg/fuzzy
./psi-blood fuzzy "tui/transcript" --limit 10

# Run built-in session-open, Darklit TUI render, ATIF-v2.0, and 10K-path fuzzy benchmarks
./psi-blood bench --turns 500 --iters 50
```

## Measured Highlights (Apple M5 Max, macOS 26.4)

| Benchmark | Psionic Code (Bun + `libopentui.dylib`) | `psi-blood` (Blood `v0.0.19`) | Improvement |
| --- | ---: | ---: | --- |
| **Client + TUI Binary Size** | `195.08 MB` (`188.16 MB` + `6.91 MB`) | **`1.06 MB`** (`0` `.dylib` sidecars) | **`183.7x` smaller** |
| **Cold `--version` Startup** | `69.59 ms` (`194.56 MB` RSS) | **`2.00 ms`** (`1.87 MB` RSS) | **`34.8x` faster · `104.2x` less RSS** |
| **`500`-Turn Cold Session Open + 120×36 TUI Render** | `263.31 ms` (`187.56 MB` RSS) | **`6.65 ms`** (`4.85 MB` RSS) | **`39.6x` faster · `38.7x` less RSS** |
| **`500`-Turn `ATIF-v2.0` Export (`export -f atif`)** | `115.50 ms` (`242.96 MB` RSS) | **`14.98 ms`** (`4.47 MB` RSS) | **`7.7x` faster · `54.3x` less RSS** |
| **Warm 120×36 Darklit v2 `pkg/tui` Frame Render** | — | **`80.5 µs`** (`500` turns) | **`>12,000` fps** |
| **10,000-Path `@file` `pkg/fuzzy` Ranking** | — | **`105.8 µs`** | **`0.11 ms`** |
| **Incremental `blood check`** | — | **`23.44 ms`** | Sub-`25 ms` full package check |
