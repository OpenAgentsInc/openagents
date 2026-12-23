# `psionic-code-blood` (`psi-blood` `v0.2.0`) — Hybrid Blood Native Client

Experimental pure-**Blood (`v0.0.19`)** native client for **Psionic Code**: interactive Darklit v2 `pkg/tui` terminal UI, `PsionicEngine` loopback daemon (`service.json`) HTTP/SSE attachment, direct `--local` Psionic sidecar SSE streaming (`$0.00` local), pure-Blood `pkg/bsqlite` WAL `.session-catalog.sqlite` reader/writer, Harbor RFC 0004 `ATIF-v2.0` exporter, `@file` `pkg/fuzzy` picker, and `pkg/verify` finite-state model proofs (`#15051`).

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
blood check && blood lint *.blood
blood build psionic_code_blood.main --release --opt=z --lto=full --strip-blame -o ./psi-blood
```

## CLI Usage

```sh
# Launch a fresh interactive Darklit v2 TUI (reads ~/.openagents/psionic-code/preferences.json & service.json)
./psi-blood

# Resume most recent workspace session (`-c`) or a specific session (`-r <id>`)
./psi-blood -c
./psi-blood -r <session-id>

# Stream a $0.00 local turn directly against a loopback Psionic sidecar (e.g. psionic-glimmer-serve :8096)
./psi-blood --local --base-url http://127.0.0.1:8096 -p "Summarize Fenwick tree prefix sums"

# Drive PsionicEngine loopback daemon (0600 service.json): health, ps, create, prompt, steer, approve, deny, logs
./psi-blood daemon health --json
./psi-blood daemon create --provider openagents -m google/gemini-3.8-flash --permission-mode ask
./psi-blood daemon prompt --session-id <id> -p "Read package.blood and run tests"
./psi-blood daemon logs --session-id <id> --until-approval --json
./psi-blood daemon steer --session-id <id> -p "Include version summary"
./psi-blood daemon approve --session-id <id> --approval-id <aid>

# List & search saved sessions via pure-Blood pkg/bsqlite (.session-catalog.sqlite WAL + punctuation-safe search)
./psi-blood sessions --limit 10
./psi-blood sessions --search "c++" --json

# Open a session (by ID, path, or 'latest') and render its Darklit v2 TUI frame or export ATIF-v2.0 / Markdown
./psi-blood open latest --cols 120 --rows 36 --plain
./psi-blood export latest -f atif -o /tmp/session.atif.jsonl

# Rank workspace @file candidates with pkg/fuzzy & run built-in benchmarks
./psi-blood fuzzy "tui/transcript" --limit 10
./psi-blood bench --turns 500 --iters 25 --json
```

## Measured Highlights (`v0.2.0` Hybrid Client, Apple M5 Max, macOS 26.4)

| Metric | Psionic Code (Bun + `libopentui.dylib`) | `psi-blood` `v0.2.0` (with `pkg/bsqlite` + `pkg/tui`) | Improvement / Budget |
| --- | ---: | ---: | --- |
| **Release Binary Size (`--opt=z --lto=full --strip-blame`)** | `195.08 MB` (`188.16 MB` + `6.91 MB`) | **`3.11 MB`** (`3,112,272 B`, `2.97 MiB`, `0` `.dylib` sidecars) | **`62.7x` smaller** (`<= 4 MB` budget) |
| **External Dynamic Libraries (`otool -L`)** | `libopentui.dylib` + system libs | **`/usr/lib/libSystem.B.dylib` only** | **`0` external `.dylib`s** |
| **`500`-Turn Cold Session Open + 120×36 TUI Render** | `263.31 ms` (`187.56 MB` RSS) | **`4.15 ms`–`5.07 ms`** (`4.08 MiB` RSS) | **`51.9x` faster · `43.8x` less RSS** |
| **Warm Darklit v2 Frame Heap Allocations (`@budget`)** | GC-managed | **`0` heap allocations** (`warmFrameAllocDelta: 0`) | Compile-time `@budget(max_heap_allocs: 0)` |
| **Protocol Model Checker (`pkg/verify`)** | — | **`6/6` planted mutants caught** | Exhaustive BFS state-machine proof |
