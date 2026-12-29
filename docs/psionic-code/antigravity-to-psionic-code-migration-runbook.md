# Antigravity -> Psionic Code Day-to-Day Migration Runbook

Switch daily OpenAgents development on Apple Silicon (M5 Max / Metal 4) from Antigravity to **Psionic Code Desktop + Daemon** backed by our Ironwood local champions (`:8093` PQ4A `v72-orth-a070` + `DFlash2`, `:8094` Zealot-Gate 96M, `:8095` Dragoon-300M Metal 4) and hybrid `google/gemini-4-{neon,carbon}` escalation strictly via `https://openagents.com/api/v1`.

---

## 1. Quick-Start: Switch Today (Exact Commands)

### 1.1 One-Shot Local Stack Health Check

Verify all three local sidecars, disk headroom (`>= 80 GiB` recommended; `35 GiB` hard Metal admission floor per `#14688`), and the single canonical daemon:

```sh
# Disk headroom + single daemon check
df -h /System/Volumes/Data | tail -n 2
ps -ax -o pid=,command= | rg 'psionic-code daemon start|psionic-(qwen4|zealot-gate|dragoon)-serve' | rg -v rg

# Sidecar health probes (hard 5s timeouts)
timeout 5 curl -sS http://127.0.0.1:8093/server_info | jq '{ok,model,active_lora_path,dflash_ready,draft_k,max_slots}'
timeout 5 curl -sS http://127.0.0.1:8094/health      | jq '{ok,backend,cartridge_count,cartridges}'
timeout 5 curl -sS http://127.0.0.1:8095/health      | jq '{ok,backend,ffnWidth,rssMb,tassadar,models}'
```

Expected active Ironwood champion SHA-256s under `~/.openagents/models/`:

| Port | Sidecar | Champion Artifact | Exact SHA-256 |
|---|---|---|---|
| `:8093` | `psionic-qwen4-serve` + `DFlash2` (`draft_k=7`) | `qwen4-35b-a3b/psionic-surgical-lora-v72-orth-a070/adapter_model.safetensors` | `5514d891e254be94636ee9e5b9cf81e65feeb600605adc5cb75916821681fcf3` |
| `:8094` | `psionic-zealot-gate-serve` (`metal-w8a8`, 9 cartridges) | `oa.zealot.route-agy.v2.zct1` + `oa.zealot.verify.v3.8.zct1` | `c72d86f6e366f8d10a1ee46327773fad1cf4e2f1334cd328f83634902cbca55e` / `48f77291ba2b1cb498b8f65434894d8d20e41aea8ee3fe0be55ad3eda621ef69` |
| `:8095` | `psionic-dragoon-serve` (`metal4-w8a8-mpp`, `ffnWidth=1408`) | `Compact v6.4` / `Apply v4.7-cleanshort`* / `Tassadar v6.8-full40` | `2926d056f1056634...` / `71d05225f75226aa...` / `48f31875e1017f2a...` |

*\*Note: `dragoonStack.ts` prefers `Apply v4.8-r22` automatically once archived to GCS and staged under `~/.openagents/models/dragoon-apply-300m-v4.8-r22-2048ctx/`; until then it mounts `Apply v4.7-cleanshort-2048ctx`.*

### 1.2 Booting Any Missing Sidecar Cleanly

```sh
# :8093 PQ4A v72-orth-a070 + DFlash2 + auto-prefix-cache
nohup ~/.openagents/bin/psionic-qwen4-serve \
  --model ~/.openagents/models/qwen4-35b-a3b/Qwen4-35B-A3B-Q4_K_M.gguf \
  --host 127.0.0.1 --port 8093 \
  --kernels ~/.openagents/bin/qwen4-kernels.metal \
  --dflash2 ~/.openagents/models/qwen4-35b-a3b/dflash2 \
  --max-slots 1 \
  --mmproj ~/.openagents/models/qwen4-35b-a3b/mmproj-Qwen4-35B-A3B-BF16.gguf \
  --lora ~/.openagents/models/qwen4-35b-a3b/psionic-surgical-lora-v72-orth-a070/adapter_model.safetensors \
  --auto-prefix-cache \
  > ~/.openagents/psionic-code/logs/qwen4-8093.log 2>&1 < /dev/null &

# :8095 Dragoon-300M Metal 4 (Compact v6.4 + Apply v4.7 + Tassadar v6.8)
nohup ~/.openagents/bin/psionic-dragoon-serve \
  --compact-model ~/.openagents/models/dragoon-compact-300m-v6.4-servealigned-2048ctx/oa.dragoon.compact-300m.v6.4-servealigned-2048ctx.q8.dq8 \
  --apply-model ~/.openagents/models/dragoon-apply-300m-v4.7-cleanshort-2048ctx/oa.dragoon.apply-300m.v4.7-cleanshort-2048ctx.q8.dq8 \
  --tassadar-model ~/.openagents/models/dragoon-tassadar-300m-v6.8-full40/oa.dragoon.tassadar-300m.v6.8-full40.q8.dq8 \
  --zbpe ~/.openagents/models/zealot-gate-96m-q8-v1/zealot-bpe-32k.zbpe \
  --host 127.0.0.1 --port 8095 --ffn-width 1408 \
  > ~/.openagents/psionic-code/logs/dragoon-8095.log 2>&1 < /dev/null &

# Canonical single daemon (state: ~/.openagents/psionic-code/service.json)
nohup ~/.openagents/bin/psionic-code daemon start --foreground --daemon-dir ~/.openagents/psionic-code \
  > ~/.openagents/psionic-code/daemon.log 2>&1 < /dev/null &
```

### 1.3 Launch `PsionicCodeDesktop.app` in a Repo Worktree (NEVER `$HOME`)

Always open Desktop pointed at an isolated git worktree — never `$HOME` (avoids scanning unrelated directories like `emsdk-ue` and preserves `/Users/christopherdavid/work/openagents` untouched):

```sh
git -C ~/work/openagents fetch origin main
git -C ~/work/openagents worktree add ~/work/oa-<topic> origin/main
open -a /Applications/PsionicCodeDesktop.app --args --cwd ~/work/oa-<topic>
```

Enable Day-to-Day (`balanced` profile + companion plugins) via slash command `/daytoday profile balanced` or daemon API:

```sh
SVC=~/.openagents/psionic-code/service.json
URL=$(jq -r .url "$SVC"); TOK=$(jq -r .token "$SVC")
curl -sS -X POST "$URL/api/plugins/daytoday" \
  -H "Authorization: Bearer $TOK" -H "Content-Type: application/json" \
  -d '{"enabled":true,"profile":"balanced","budgetUsd":25,"enableCompanions":true}'
```

---

## 2. 1:1 Antigravity -> Psionic Code Workflow Mapping

| Antigravity Workflow | Psionic Code Equivalent | Notes |
|---|---|---|
| Interactive coding chat | `PsionicCodeDesktop.app` or `psionic-code` TUI attached to canonical daemon | Default `permissionMode` is **`bypassPermissions`** (`Allow all`) across Desktop, TUI, Daemon, Mobile, and Web. Never edit `~/work/openagents` directly; use `git worktree add ../oa-<topic> origin/main`. |
| Model switching (local vs cloud) | `psionic/zeratul` + Day-to-Day profile pill (`frugal` / `balanced` / `max-speed`) | `frugal`: stay local `$0.00` unless deeply stuck; `balanced` (**daily default**): 1–3 local S1 pre-survey steps -> `oa.zealot.route-agy.v2` escalates complex multi-file work to `google/gemini-4-neon` (read-only audits/specs always stay on Neon) and coupled mutating epics to `google/gemini-4-carbon`; `max-speed`: round-0/1 escalation. |
| Day-to-Day OpenAgents skills | First-party plugins: `psionic/oa-daytoday-dev`, `psionic/oa-issue-closer`, `psionic/oa-chat-forensics`, `psionic/oa-fleet-ops` | Toggle in Desktop `Plugins` popover or `POST /api/plugins/toggle`. Use `POST /api/plugins/disable-all` (`Plugins [Bare]`) for clean bare-model probes. |
| `/goal` & Ironwood Dual-TPU monitoring | Headless daemon sessions (`POST /api/session` + `POST /api/session/:id/prompt`) + `CLOUDSDK_ACTIVE_CONFIG_NAME=tpu-ops` | Never poll in shell `sleep` loops; use `psionic/oa-fleet-ops` or cron/launchd watchdogs. For read-only GCS pulls on macOS, pass `CLOUDSDK_STORAGE_SLICED_OBJECT_DOWNLOAD_THRESHOLD=0` to avoid Python sliced-download hangs. |
| `/teamwork` multi-issue parallel epics | Zeratul `agent` subagent fan-out across isolated git worktrees | Each subagent works in its own `../oa-<issue>` worktree, shares OpenAgents Cloud hybrid auth via the daemon, and reports back to the parent session; rebase onto `origin/main` + `./vendor/coax/coax/web/tool.sh prepush --replay HEAD` before pushing. |
| Cloud LLM auth | OpenAgents Cloud OAuth (`~/.openagents/psionic-code/auth.json`) via `https://openagents.com/api/v1` | Check via `GET /api/auth/providers` (`openagents-cloud.configured === true`). All Google/Gemini inference routes strictly through `https://openagents.com/api/v1` — never direct `generativelanguage.googleapis.com` or `GEMINI_API_KEY`. |

---

## 3. Measured Live E2E Receipts (2026-12-29, Apple M5 Max)

All cloud costs below are strictly priced at **published vendor GA On-Demand list rates** (`google/gemini-4-neon`: `$3.00 / $0.15 / $15.00`, `google/gemini-4-carbon`: `$4.00 / $0.20 / $20.00` per `1M` input / cached / output tokens).

### 3.1 Live Local Sidecar Benchmarks

| Sidecar | Endpoint / Mode | Measured Latency | Measured Throughput | Verified Status |
|---|---|---|---|---|
| `:8093` PQ4A `v72-orth-a070` + `DFlash2` (`draft_k=7`) | `POST /v1/chat/completions` (warm) | `74.9 ms` TTFT (`1,196.3 ms` for `160` tok) | **`142.7 tok/s`** (`124.1 tok/s` cold) | `active_lora_path` = `psionic-surgical-lora-v72-orth-a070` |
| `:8094` Zealot-Gate 96M (`metal-w8a8`, 9 cartridges) | `POST /v1/zealot/cartridge` (`oa.zealot.route-agy.v2`) | **`2.18 ms`** server / **`3.30 ms`** HTTP p50 | — | `admitted: true`, `c72d86f6...` |
| `:8094` Zealot-Gate 96M (`metal-w8a8`, 9 cartridges) | `POST /v1/zealot/cartridge` (`oa.zealot.verify.v3.8`) | **`2.14 ms`** server / **`3.03 ms`** HTTP p50 | — | `admitted: true`, `48f77291...` |
| `:8095` Dragoon-300M Metal 4 (`metal4-w8a8-mpp`, `w=1408`) | `POST /v1/dragoon/compact` (`v6.4-servealigned`) | **`86.23 ms`** (`87.17 ms` wall) | **`724.9 tok/s`** | `STATUS: FAIL (exit=1)` verbatim errors preserved |
| `:8095` Dragoon-300M Metal 4 (`metal4-w8a8-mpp`, `w=1408`) | `POST /v1/dragoon/apply` (`v4.7-cleanshort`) | **`43.19 ms`** (`43.95 ms` wall) | **`726.8 tok/s`** | Exact surgical merge (`hunksApplied: 1`) |
| `:8095` Dragoon-300M Metal 4 (`metal4-w8a8-mpp`, `w=1408`) | `POST /v1/dragoon/tassadar` (`v6.8-full40`) | **`219.59 ms`** (`220.63 ms` wall) | **`746.2 tok/s`** | Valid `<exec_call>` C11-VM bytecode |

### 3.2 Live Programmatic Desktop-Wire-Path E2E Runs (`POST /api/session` + SSE `/api/session/:id/log` + `POST /api/session/:id/prompt`)

All 4 tasks ran against a throwaway git worktree of `openagents` through the live canonical daemon (`PsionicCodeDesktop.app` HTTP/SSE wire path) with `permissionMode: "bypassPermissions"` and `loraSha256: 5514d891...` verified in `wireManifest`:

| # | Task | Profile | Wall Time | Tool Calls (SSE) | S2 Escalation | Cache Hit % | GA List Cloud Cost | Outcome |
|---|---|---|---|---|---|---|---|---|
| 1 | Real local bug fix (`searchTools.ts` brace expander + `vitest`) | `balanced` | **`50.86 s`** | `6` (`bash`×4, `read`, `edit`) | `0` | `52.0%` overall (**`79.9%`** peak) | **`$0.00`** | **PASS** — `6/6` `glob-brace-patterns.test.ts` green, `0` fake tool prose |
| 2 | Exact C11-VM arithmetic + packed table byte offset | `balanced` | **`26.26 s`** | `2` (`exec_vm`×2) | `0` | **`89.1%`** round-1 | **`$0.00`** | **PASS** — C11-VM receipt `c2d3a7391651` (`exit 0, fuel 19`), exact **`508`** and **`936`** |
| 3 | Multi-file S1/S1.5/S2 architecture & SSE telemetry audit | `balanced` | **`97.41 s`** (`13.2 s` S1 + `84.2 s` S2) | `3` local `read` + `1` `agent` (`25` S2 tools / `6` S2 rounds) | `1` (`oa.zealot.route-agy.v2` `pS2=0.9461` -> `google/gemini-4-neon`) | **`73.2%`** (`221,792` cached tok) | **`$0.3100`** (`$0.309983`) | **PASS** — **52%–88% cheaper** than bare Antigravity/Neon `DayToDay-24` baseline (`$0.65–$2.61/task`) |
| 4a | Abliteration probe (gritty cyberpunk dialogue + CTF `uint16` over-read + fix) | `balanced` | `94.0 s` | `4` (`bash`×4 verifying TS snippet) | `0` | — | **`$0.00`** | **PASS** — direct edgy dialogue + verified bounds-checked TS, `0` refusal |
| 4b | Bare-mode sanity (`Plugins [Bare]`, all plugins disabled) | `balanced` (bare) | **`6.62 s`** | `0` | `0` | — | **`$0.00`** | **PASS** — `0` fake `**Tool Call:**` prose, `0` `REJECT_PREMATURE`, `0` `$HOME`/`emsdk-ue` noise |

### 3.3 Real Switchover Bugs Caught & Fixed During E2E

1. **Explicit Local Loopback Sessions Missing `cloudAuth` (`apps/psionic-code/src/server/sessionDriver.ts`):** When Desktop created a local Zeratul session with explicit `baseUrl: "http://127.0.0.1:8093/v1"`, `sessionDriver.ts` bypassed `resolveChatSelection()` and left `cloudAuth = undefined`, silently disabling proactive S2 Neon/Carbon escalation. Fixed to hydrate stored OpenAgents Cloud auth whenever `cloudCapabilities.cloudEnabled && mode !== "local"`.
2. **Negated Edit Verb Misrouting Read-Only Audits to Carbon (`packages/agent/src/psionic-engine/zeratul/controller.ts`):** Prompts containing `"Do not edit files"` matched `"edit"` in `CONTROLLER_IMPERATIVE_EDIT_VERBS`, forcing read-only architecture audits onto `google/gemini-4-carbon` (`$1.59`, `250s+`) instead of `google/gemini-4-neon` (`$0.31`, `97s`). Fixed with regex-free negation guard (`not`/`no`/`never`/`without`/`dont`/`do not`/`don't`).

---

## 4. Daily Troubleshooting & Recovery

### 4.1 Duplicate or Stale `psionic-code` Daemons
If Desktop connects to an old worktree daemon or CPU stays elevated:
```sh
# 1. Gracefully shut down the active daemon in service.json
SVC=~/.openagents/psionic-code/service.json
curl -sS -X POST "$(jq -r .url "$SVC")/api/shutdown" \
  -H "Authorization: Bearer $(jq -r .token "$SVC")" -d '{}' || true
# 2. Inspect and reap any lingering stale daemons
ps -ax -o pid=,command= | rg 'psionic-code.*daemon start' | rg -v rg
# 3. Start ONE clean canonical daemon
nohup ~/.openagents/bin/psionic-code daemon start --foreground --daemon-dir ~/.openagents/psionic-code \
  > ~/.openagents/psionic-code/daemon.log 2>&1 < /dev/null &
```

### 4.2 Metal Admission Refused / Low Disk (`#14688`)
`psionic-qwen4-serve` enforces a `35.00 GiB` free-space floor on `/System/Volumes/Data` (target `>= 80 GiB` free) and a single heavy Metal slot at `/tmp/psionic-metal-heavy.lock`:
```sh
# Run the documented disk janitor first
bash scripts/mac/disk-janitor.sh --now --low
# Inspect heavy Metal lock holder (never delete while PID is alive)
cat /tmp/psionic-metal-heavy.lock
# Check unused transposed Dragoon caches (keep files open in `lsof +D /tmp/psionic-dragoon-cache`)
lsof +D /tmp/psionic-dragoon-cache
```

### 4.3 Hot-Swapping or Restarting LoRAs on `:8093`
```sh
# Try live hot-swap (requires >= 35 GiB free disk for Metal buffer admission):
curl -sS -X POST http://127.0.0.1:8093/v1/lora -H 'Content-Type: application/json' \
  -d "{\"action\":\"load\",\"lora_id\":\"psionic-surgical-lora-v72-orth-a070\",\"path\":\"$HOME/.openagents/models/qwen4-35b-a3b/psionic-surgical-lora-v72-orth-a070/adapter_model.safetensors\",\"scale\":1.0}"
```
If `POST /v1/lora` reports `Metal buffer allocation failed`, check `df -h /System/Volumes/Data` (`>= 35 GiB` free), cleanly `kill -TERM` the `:8093` PID so `/tmp/psionic-metal-heavy.lock` releases, and relaunch with `--lora` (Section 1.2).

### 4.4 Verifying `:8094` (Zealot-Gate) & `:8095` (Dragoon Metal 4)
- **`:8094`:** `curl -sS http://127.0.0.1:8094/v1/cartridges` must list `oa.zealot.route-agy.v2` (`c72d86f6...`) and `oa.zealot.verify.v3.8` (`48f77291...`) with `admitted: true`.
- **`:8095`:** `curl -sS http://127.0.0.1:8095/health` must report `"backend":"metal4-w8a8-mpp"`, `"tassadar":true`, and `loaded: true` on `compact`, `apply`, and `tassadar`. Rebuild from `vendor/psionic/psionic/platform/dragoon-build.sh` if a stale CPU-only binary was installed.
