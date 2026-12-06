# Phase Q7 — Agent Q Programmatic Control Benchmark Receipt

- **Recorded At:** `2026-12-06T17:19:35.347Z`
- **Backend:** Local `psionic-qwen4-serve` (`qwen4-35b-a3b`, `$0.00`)
- **Platform:** `darwin/arm64` (`v24.13.1`)
- **Prefix Invalidations Across All Surfaces:** `0`

## 1. Control-Plane Loopback Overhead (`N = 50`)

| Operation | p50 (ms) | p95 (ms) | Mean (ms) | Min (ms) |
| :--- | ---: | ---: | ---: | ---: |
| `desktop-control.json` Discovery + PID Verify | `0.05` | `0.1` | `0.06` | `0.034084000000802916` |
| `GET /v1/status` (Bearer Auth) | `0.45` | `3.12` | `1.09` | `0.303250000000844` |
| `POST /v1/ui/control` (Live UI Sync) | `0.56` | `2.12` | `1.01` | `0.3907500000004802` |
| `GET /v1/agent-q/sessions/:id/ledger` | `0.24` | `0.6` | `0.3` | `0.18095800000446616` |

## 2. Live End-to-End Surface Benchmarks (`psionic-qwen4-serve`)

| Control Surface | Task | Pass | Wall Time (ms) | Throughput / Cache |
| :--- | :--- | :---: | ---: | :--- |
| In-Process `AgentQControlCoordinator.runTurn` | Edit `discount.py` + `python3` assert | `true` | `19596.65` | `8.6 tok/s` (`4` tool actions) |
| `AgentQClient.streamTurn` SSE Turn 1 (`syncUi: true`) | Read `config.env` `SERVICE_PORT` | `true` | `13153.73` | `9.1 tok/s`, `17` SSE frames |
| `AgentQClient.streamTurn` SSE Turn 2 (`Snapshot B`) | Recall `BUILD_TAG` from prefix | `true` | `1063.99` | `cachedTokens=0`, `9.4 tok/s` |
| OpenAI `POST /v1/chat/completions` (`stream: true`) | `37 * 19 = 703` | `true` | `11882` | `7` OpenAI SSE chunks |
| MCP `POST /mcp/openagents` (`harness: "agent-q"`) | `CreateSession` + `WaitForSessions` + `GetAgentQLedger` | `true` | `11646.4` | `2` messages + ledger verified |
| CLI `oa-desktop.cjs agent-q` Subprocess | `status` + `run --headless --json` | `true` | `11748.64` | `status` cold CLI = `41.37 ms` |
| Mid-Turn `POST /v1/agent-q/sessions/:id/steer` | Preempt active generation stream | `true` | `28.86` | `steerPreemptions=1` |
