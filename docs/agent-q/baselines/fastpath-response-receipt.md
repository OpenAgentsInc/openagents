# Agent Q Fast-Path & Reflex Response Empirical Receipt (Waves F0–F5)

- **Recorded At:** `2026-12-07T16:40:00Z`
- **Specification:** [`docs/agent-q/FAST_PATH_RESPONSE_SPEC.md`](../FAST_PATH_RESPONSE_SPEC.md)
- **Issues:** `#14447` (F0), `#14448` (F1), `#14449` (F2), `#14450` (F3), `#14451` (F4), `#14452` (F5), `#14453` (Master)
- **Packaged App:** `apps/desktop/build/OpenAgents.app` (`1.0.0-rc11`, `isPackaged: true`, Apple M5 Max `128 GB`)
- **JSON Receipt:** [`fastpath-response-receipt.json`](fastpath-response-receipt.json)

## 1. Before vs. After (`"hi are you tehre"`)

| Metric | Before (DSpark cold LLM) | After (Packaged `OpenAgents.app` R0 Fast-Path) | Delta |
| :--- | ---: | ---: | :--- |
| Engine Latency (`elapsedMs`) | `17,700 ms` (`17.7s TTFT`) | **`0.62 ms`** | **`28,548×` faster** |
| Real Electron UI Click-to-DOM Wall Time | `17,700+ ms` | **`13.1 ms`** | **`1,351×` faster** |
| Reply Text | `Hi! Yes, I'm here. How can I help you today?` | **`Yeah, I'm ready — let's go.`** | Crisp, typo-tolerant (`tehre` → `there`) |
| Footer Telemetry | `Agent Q · 29.6 tok/s · 17.7s TTFT · DSpark` | **`Agent Q · Instant · 1ms · $0.00`** | Honest; zero fake `tok/s` |
| Fake `Thought` Disclosure | Shown | **None (`false`)** | Eliminated |
| 1-Click `Run full model` Escalation | N/A | **Rendered (`true`)** | Immediate R3 escape hatch |

## 2. `#authority` Policy Gate & Wire Contract Verification (Wave F0)

| Check | Command | Result |
| :--- | :--- | :--- |
| `#authority` Tests + `#forall` | `./vendor/coax/coax/bin/coax test runtime/agent/q_fastpath.coax --library` | **4/4 passed** (`400` `#forall` cases) |
| `#authority` Mutation Audit | `./vendor/coax/coax/bin/coax mutate runtime/agent/q_fastpath.coax --changed origin/main --library` | **87 mutants · 83 killed · 4 equivalent · `0` survived** |
| Wire Registry Contract | `./vendor/coax/coax/web/tool.sh wire-check` | **204 registry rows · `0` failed** (`openagents.agent-q.fastpath.v1`) |

## 3. Packaged `OpenAgents.app` Live E2E Verification (`OA_SMOKE_EXIT=1 OA_SMOKE_FASTPATH=1`)

### 3.1 Live R1 Deterministic Read-Only Lookups (`< 150 ms` budget)

| Prompt | Tier | Lookup Provider | Latency (ms) | Live Reply |
| :--- | :--- | :--- | ---: | :--- |
| `what branch am i on?` | `lookup_template` | `git_readonly` | **`21.63`** | `You're on \`fastpath-e2e-branch\` in \`oa-fastpath-e2e-ws-1iy5r5\` (\`652064f\`, 0 staged, 1 modified, 0 untracked).` |
| `git status` | `lookup_template` | `git_readonly` | **`23.67`** | `Branch \`fastpath-e2e-branch\` — 0 staged, 1 modified, 0 untracked: - \` M fp-target.txt\`` |
| `which gpu are you on?` | `lookup_template` | `split_routing_status` | **`0.21`** | `Running **Agent Q** (\`agent-q/agent-q\`) on **This computer** (Metal 4 · Apple Silicon · local loopback · $0.00). Tools run on **This computer** (\`oa-fastpath-e2e-ws-1iy5r5\`).` |
| `how much credit do i have?` | `lookup_template` | `credits_usd` | **`0.23`** | `Local Agent Q runs at **$0.00**. Hosted credit balance: **$0.00**.` (`bannedCryptoTermsPresent: false`) |

### 3.2 Programmatic Control Parity & Anti-Hijack Verification (CLI, REST, OpenAI, MCP)

| Surface / Operation | Measured Result |
| :--- | :--- |
| `oa-desktop agent-q fastpath list --json` | **`15`** built-in R0/R1 rules loaded |
| `oa-desktop agent-q fastpath verify --json` | **`105/105`** anti-hijack cases passed (**`0`** false positives) |
| `oa-desktop agent-q fastpath test "hi are you there? fix auth.ts" --expect-fallthrough` | **PASS** (`fallthrough`, zero compound-prompt hijacks) |
| `oa-desktop agent-q fastpath add --file custom-e2e-rule.json` | **PASS** (`custom.e2e.standup_time` registered; attempted unsafe `"deploy"` rule rejected fail-closed by `#authority`) |
| OpenAI `POST /v1/chat/completions` hitting newly registered rule | **PASS** in **`0.06 ms`** (`x_openagents_q.fastPath.ruleId = "custom.e2e.standup_time"`) |
| MCP `/mcp/openagents` (`ListFastPathRules`, `TestFastPathPrompt`, `GetFastPathTelemetry`) | **PASS** (`16` rules, `matched: true`, `21` total hits) |
| `oa-desktop agent-q fastpath stats --json` & `remove custom.e2e.standup_time` | **PASS** (`21` hits recorded, rule cleanly removed) |

### 3.3 Turn-2 Live Coding Follow-Up (Step-0 Preservation after R0 Turn 1)

- **Conversation:** Same Electron UI thread immediately following Turn-1 R0 `"hi are you tehre"`.
- **Prompt:** `"Read fp-target.txt and reply with the exact value of FP_SECRET only."`
- **Result:** **`amber-4291`** (`secretMatched: true`) in **`10,719 ms`** via local `psionic-qwen4-serve` (`$0.00`).

## 4. Workspace Verification Suites

- `pnpm check:packages`: **7/7 packages passed**
- `pnpm test:packages`: **all packages passed** (including `packages/shared` 78/78, `packages/ui` 38 files incl. `fastpath-message-footer.test.ts`, `packages/agent` 45 files incl. `agent-q-fastpath.test.ts` 5/5 & `mcp-and-host-tools.test.ts` 33 tools)
- `pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test`: **28/28 test files passed**
- `pnpm --dir apps/web check && check:public-boundary && check:native-bridges && build && build:mobile`: **all passed**; `check:ui` and `check:arch` reported **0 violations** on touched files
- `pnpm audit:wordiness`: **passed**
- `./apps/desktop/build.sh --pack`: **passed** (`OpenAgents.app` `1.0.0-rc11`)
