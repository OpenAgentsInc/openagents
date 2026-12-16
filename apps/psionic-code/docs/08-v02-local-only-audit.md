# 08 — Psionic Code v0.2 Local-Psionic-Only Audit & Feature-Flag Architecture

> **Canonical Baseline Audited:** `origin/main` @ `ac8e56b9f7` (`apps/psionic-code/`: 127 source files, 48 test files + transitive import closure of 98 files in `@openagentsinc/agent` & `@openagentsinc/shared` and 11 files in `@openagentsinc/effect-acp`)
> **Bundler Verified Against:** Bun `1.4.0` (`bun build --compile`)
> **Audit Date:** 2026-12-16
> **Release Mandate** *(v0.1.x already shipped with cloud code; **v0.2** is the local-Psionic-only inference release, with cloud features preserved in-tree for **v0.3+** and Terminal-Bench preserved for dev builds)*:
> 1. **Zero cloud / third-party LLM code shipped in v0.2:** the compiled v0.2 binary / npm artifact physically contains **0 bytes** of OpenAgents Cloud auth/WorkOS/credits/gateway, third-party cloud BYOK LLM APIs (Anthropic/OpenAI/OpenRouter/Fireworks/OpenCode), third-party local model servers (Ollama/LM Studio), remote-control bridge, self-hosted runner, OTLP telemetry, remote managed policy, self-updater, or dev-only Terminal-Bench code — dead-code eliminated at build time and verified by an automated 4-layer purity gate.
> 2. **Psionic-only local model inference, full internet access for everything else:** the **model runs 100% locally on Psionic**, while normal agent internet workflows stay fully open and enabled — **no bash sandboxes**, full-access `bash`, `webfetch`, `websearch`, MCP (stdio + HTTP/SSE + OAuth), HTTP hooks, and Hugging Face / PirateFace / NostrFace / BitTorrent / Swarm / GitHub Release local Psionic model & sidecar downloads all continue working out of the box.
> 3. **Preserve 100% of v0.3+ cloud & dev-only tbench code in-tree:** do **not** delete cloud, auth, remote, OTLP, updater, or `tbench` source files from the repository — isolate them cleanly behind compile-time feature flags + `#capabilities/cloud` / `#capabilities/tbench` subpath imports so `tsc --noEmit`, `test:cloud`, and dev `tbench` hillclimbing stay green while `build:npm` and `test:local` ship and verify clean v0.2 binaries.

---

## 1. Locked v0.2 Product Decisions

| # | Decision Area | Locked v0.2 Policy |
| ---: | :--- | :--- |
| **1** | **Model & Sidecar Downloads (`NET-28..33`)** | **NOT air-gapped — KEEP ENABLED.** Users download local Psionic weights, LoRAs, and sidecar binaries from Hugging Face, PirateFace, NostrFace, BitTorrent/Swarm (`openagents-swarm`), and GitHub Releases via `setup`, `models install`, `ensureLoraFileOnDisk`, and `ensurePsionicReleaseBinaries` exactly as today. *(Strip ONLY the OpenAgents Cloud login/skip branch from `setupCli.ts`.)* |
| **2** | **`bash` & Agent Internet Access** | **NO SANDBOXES — FULL ACCESS `bash` + FULL INTERNET FOR TOOLS.** The model runs locally on Psionic, and all normal agent internet access works freely: `bash` runs unsandboxed with full local + network access (`hostShellSandboxEnabled` stays `false`, no Seatbelt `(deny network*)`, no `bwrap --unshare-net`); `webfetch`, `websearch`, HTTP/SSE MCP + OAuth, and `type: "http"` hooks all stay **enabled**. |
| **3** | **Inference Backends** | **PSIONIC ONLY.** Keep ONLY native local Psionic servers (`:8093` Qwen4/PQ4A, `:18794` Inkling, `:8091` Ergo, `:8090` Local, `:8081` Serve, `:18197` Pylon, `:8094` Decision-8B) + installed on-disk Psionic packs (`~/.openagents/models/`). **Remove** OpenAgents Cloud, BYOK cloud keys, `/provider` custom providers, AND third-party local probes (`:11434` Ollama, `:1234` LM Studio; do NOT add llama.cpp or vLLM). Pin `--base-url` / `PSIONIC_BASE_URL` / `/decision url` to loopback local Psionic endpoints only. |
| **4** | **Terminal-Bench (`/bench`, `tbench`)** | **DEV-ONLY — DO NOT SHIP in v0.2.** Gate `src/chat/tbench.ts`, `src/tools/containerTools.ts`, `src/systemone/containerTactics.ts`, `/bench` (`/tbench`, `/tb`, `/terminal-bench`), and `packages/agent/src/q/tbench/*` behind `__PSIONIC_FEATURE_DEV_TBENCH__ = false` in shipped v0.2 npm builds (`true` in local dev/eval builds). |

---

## 2. Executive Summary & v0.2 Scorecard

| Audited Dimension | Total | Keep As-Is in v0.2 | Modify / Pin to Local Psionic | Gate / Exclude from Shipped v0.2 |
| :--- | ---: | ---: | ---: | ---: |
| **Network, Socket & Subprocess Surfaces** (`NET-01..44`) | **44** | **19** *(local Psionic IPC, model downloads, web tools, MCP, HTTP hooks)* | **6** *(loopback-pin `--base-url`/`decision`/`daemon`/prompt hooks/summarizer; strip Ollama & LM Studio from probes)* | **19** *(14 OpenAgents Cloud/OTLP/Updater + 3 BYOK/Proxy/Dead-GitHub + 2 Dev-Only TBench/Container)* |
| **Built-in Slash Commands** (`contracts/command.ts`) | **51** | **35** | **10** *(strip Cloud/BYOK/USD copy; keep `/mcp` full!)* | **6** (`/login`, `/logout`, `/whoami`, `/provider`, `/remote-control`, `/bench` [dev-only]) |
| **CLI Subcommands & Entry Modes** (`src/cli.ts`) | **22** | **12** | **4** | **6** (`login`, `logout`, `whoami`, `provider`, `update`, `self-hosted-runner`) |
| **CLI Flags** (`src/cli.ts`) | **64** | **40** | **5** | **19** *(18 cloud/remote/auth/updater + `--rsi-bench` if tbench-gated)* |
| **Environment Variables** (`src/**/*.ts`) | **70** | **44** *(local + web/proxy/download vars)* | **6** *(loopback-pin `PSIONIC_BASE_URL` / `OA_PSIONIC_*_URL`)* | **20** *(ignored in v0.2: Cloud auth, BYOK keys, runner, updater, remote policy, OTLP)* |
| **TUI Chrome, Pickers, Onboarding & Defaults** | **14** | **5** *(incl. full `/mcp` picker)* | **8** | **1** *(auth/cloud action handlers)* |
| **Core Runtime, Tool & Service Modules** | **82** | **51** *(incl. `webfetch`, `websearch`, HTTP MCP, HTTP hooks, Swarm/HF model downloads)* | **17** | **14** *(auth, `customProviders`, `remote/*`, `proxy/*`, `otel`, `authCli`, `updateCli`, `tbench`, `containerTools`, `containerTactics`)* |

### 2.1 Eleven Cloud / Non-Psionic Leakage Traps Found in `origin/main`

> [!CAUTION]
> Every leak below exists in `origin/main` (`ac8e56b9f7`) and would cause v0.2 to silently hit OpenAgents Cloud, third-party LLM servers, OTLP collectors, or non-Psionic runtimes unless explicitly fixed.

1. **Boot-Time OpenAgents Cloud Refresh & Model Catalog Probe (`NET-01`, `NET-07`):** `cli.ts:273`, `chatApp.ts:336`, and `provider.ts:742, 1112` default `executionMode` to `"auto"`. If `~/.openagents/psionic-code/auth.json`, `~/.openagents/cli/tokens/default`, or `OPENAGENTS_TOKEN` exists on disk, **every boot** silently calls `POST https://openagents.com/api/auth/refresh` and `GET https://openagents.com/api/v1/models`.
2. **Boot-Time BYOK Cloud & Custom Provider Probes (`NET-15`, `NET-16`):** Any `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `FIREWORKS_API_KEY`, or `OPENCODE_API_KEY` in the shell, or any entry in `~/.openagents/psionic-code/providers.json`, is automatically discovered and probed on boot in `"auto"` mode.
3. **Boot-Time Third-Party Local Server Probes (`NET-34`):** `provider.ts:350-356` (`OTHER_LOCAL_PROBES`) automatically probes Ollama (`127.0.0.1:11434`) and LM Studio (`127.0.0.1:1234`) — must be removed in v0.2 so inference is **Psionic-only**.
4. **Silent End-of-Turn OTLP Telemetry Export (`NET-12`):** `LazyOtlpExporter` (`telemetry/otel.ts:251, 261-268`) activates automatically whenever `OTEL_EXPORTER_OTLP_ENDPOINT` is set in the user's shell and the workspace is trusted (`optedIn !== false` defaults `undefined` to `true`), silently POSTing traces & metrics after every turn (`session.ts:5975`).
5. **Tier-1 Remote Managed Policy Fetch (`NET-13`):** `policy/managedPolicy.ts:511-662` issues an outbound HTTP `GET` if `PSIONIC_MANAGED_POLICY_URL` is present in the environment.
6. **Three Loopback Remote-Redirect Bypasses (`NET-35`, `NET-38`, `NET-39`):**
   - `--base-url`, `PSIONIC_BASE_URL`, `OA_PSIONIC_QWEN4_URL`, `OA_PSIONIC_ERGO_LOCAL_URL`, and `OA_PSIONIC_ERGO_URL` have **zero loopback validation** (`provider.ts:1114-1157`), letting an env var or flag route prompts to a remote cloud server.
   - `/decision url <URL>`, `OA_PSIONIC_DECISION_URL`, and `PSIONIC_DECISION_URL` accept arbitrary remote `http(s)://` URLs (`decisionGate.ts:649-666`, `systemOneDecision.ts:272-296`).
   - `PsionicDaemonClient` connects to `options.url` (`daemon/client.ts:50, 80, 273`) without verifying `isStrictLoopbackUrl(options.url)`.
7. **Hardcoded `openagents.com` Fallback URL (`chatApp.ts:2705, 2887`):** Unconnected fallback `ChatSession` hardcodes `baseUrl: "https://openagents.com/api/v1"`.
8. **Silent Cloud Model Escalation & Prompt Advertisements (`session.ts`, `subagent.ts`):**
   - `session.ts:6124-6143, 7087, 7395-7416` escalate stalled turns to `google/gemini-4-neon` (`hybrid-delegate`), and `subagentSummary.ts:235-262` falls back to Cloud Carbon.
   - `session.ts:1611-1627` & `subagent.ts:1785` inject `Available OpenAgents Cloud models: google/gemini-4-neon, google/gemini-4-carbon` into the system prompt and `agent` tool schema.
9. **Stale Cloud Preferences Break Subagents (`preferences.ts`, `subagent.ts:752-787`):** If an existing v0.1.x user's `~/.openagents/psionic-code/preferences.json` has `mode: "cloud"` or `subagentModel: "neon"`, `resolveSubagentEndpoint` hard-fails every `agent(...)` call unless coerced back to `"local"` / `"inherit"`.
10. **Bogus Cloud USD Pricing on Local Psionic Turns (`costLedger.ts:29-37`, `interactivePickers.ts:1203-1235`):** `LOCAL_PROVIDERS` omits `psionic-pq4a`, `psionic-qwen4`, `psionic-inkling`, `psionic-ergo`, `psionic-serve`, and `psionic-pylon`, causing local turns to display bogus `$1.00/$4.00` cloud cost estimates in the footer and `/usage`.
11. **Dev-Only `tbench` & Dead `githubTools.ts` Shipped in Consumer Binary (`NET-25`, `NET-26`, `NET-44`):** `src/cli.ts` bundles Terminal-Bench (`tbench.ts`, `containerTools.ts`, `containerTactics.ts`) and transitively imports `packages/agent/src/tools/githubTools.ts` via `systemone/toolSurface.ts:14` (only for 2 string constants!).

---

## 3. Exhaustive Outbound Network & Server Call Forensics (`NET-01` .. `NET-44`)

### 3.1 EXCLUDE / DCE-GATE from Shipped v0.2 — Cloud Inference, Auth, Remote, OTLP, Updater & Dev-Only TBench (19 Surfaces)

| ID | File & Line(s) | Call / Hostname / Mechanism | Trigger | v0.2 Action | Exact Guard |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `NET-01` | `src/auth/openagentsAuth.ts:25, 120-132, 236-253, 315-352` | `POST https://openagents.com/api/auth/refresh` | Boot / auto / 401 | **DCE-exclude** | Exclude `openagentsAuth.ts` via `#capabilities/cloud` |
| `NET-02` | `src/auth/openagentsAuth.ts:370-427` | `GET https://openagents.com/api/auth/me` (account & credits) | `whoami` / `/whoami` | **DCE-exclude** | Gate command & module |
| `NET-03` | `src/auth/openagentsAuth.ts:18, 26, 200-218, 444-618` | `GET .../workos/config`, browser `open` to `https://api.workos.com/user_management/authorize`, `POST .../workos/exchange` | `login` / `/login` / `setup` | **DCE-exclude** | Gate command & module |
| `NET-04` | `src/auth/openagentsAuth.ts:623-703` | `POST .../workos/magic/start` & `.../magic/verify` | `login --email` / `/login email` | **DCE-exclude** | Gate command & module |
| `NET-05` | `src/auth/openagentsAuth.ts:708-787` | `GET .../api/auth/me` & `POST .../api/auth/revoke` | `login --api-key` / `logout` | **DCE-exclude** | Gate command & module |
| `NET-06` | `src/modes/authCli.ts:23-148`, `src/cli.ts:1571-1587`, `src/tui/chatApp.ts:2261-2364, 2451` | CLI/TUI login/logout/whoami wrappers | User command | **DCE-exclude** | Guard dynamic `import()` under `__PSIONIC_FEATURE_CLOUD__` |
| `NET-07` | `src/chat/provider.ts:408-425, 799-841, 2841-2871`; `src/tui/chatApp.ts:2705, 2887` | `GET https://openagents.com/api/v1/models`, `POST .../chat/completions`, 401 token refresh, hardcoded fallback `baseUrl` | Boot / auto / turn | **DCE-exclude** | Lock `mode = "local"`, move cloud discovery to `cloud.live.ts`, replace `chatApp.ts` fallback URL with `127.0.0.1:8093/v1` |
| `NET-08` | `src/chat/rsiMode.ts:904-1006, 1490-1590`; `src/chat/session.ts:1321`; `src/tui/chatApp.ts:2805, 3331` | `POST https://openagents.com/api/v1/invoke` (`rsi_cloud` tool, `--rsi-cloud`, `/rsi cloud`) | Built-in tool / cmd | **DCE-exclude** | Split into `src/chat/rsiCloud.ts`; do not register `rsi_cloud` |
| `NET-09` | `src/remote/{transport.ts,remoteControl.ts}`; `src/chat/session.ts:3879-3915`; `src/chat/commandRegistry.ts:1743-1771` | `POST uploadUrl` (`ResilientRemoteBridge` / `RemoteControlBridge`) | `/remote-control` | **DCE-exclude** | Gate `src/remote/*` behind `__PSIONIC_FEATURE_REMOTE__` |
| `NET-10` | `src/remote/runner.ts:135-445`; `src/cli.ts:1715-1726` | `POST ${coordinatorUrl}/v1/runners/{poll,events,complete}` | `self-hosted-runner` | **DCE-exclude** | Gate subcommand behind `__PSIONIC_FEATURE_REMOTE__` |
| `NET-11` | `src/modes/updateCli.ts:35-36, 194-336`; `src/cli.ts:1553-1566` | `GET https://releases.openagents.com/psionic-code/latest.json` + asset download | `update` | **DCE-exclude** | Gate behind `__PSIONIC_FEATURE_UPDATER__` (upgrades via npm) |
| `NET-12` | `src/telemetry/otel.ts:233-364`; `src/chat/session.ts:1098-1105, 5943-5975` | `POST ${OTEL_EXPORTER_OTLP_ENDPOINT}/v1/{traces,metrics}` | **Auto (every turn)** if env var set | **DCE-exclude** | Return no-op exporter from `cloud.disabled.ts`; ignore `OTEL_EXPORTER_OTLP_ENDPOINT` |
| `NET-13` | `src/policy/managedPolicy.ts:499-600` | Tier-1 Remote Managed Policy `GET ${PSIONIC_MANAGED_POLICY_URL}` | Auto / env | **Flag-disable** | Disable Tier-1 HTTP fetch when `!__PSIONIC_FEATURE_CLOUD__` (keep Tiers 2–4 local MDM/files) |
| `NET-14` | `packages/agent/src/providers/systemOneDecision.ts:315-327`; `src/chat/decisionGate.ts:80-87, 658-665` | `POST ${cloudOrigin}/api/v1/systemone` cloud fallback | Config | **Flag-disable** | Hard-pin `allowCloudFallback = false`; never pass `cloudOrigin`/`cloudApiKey` |
| `NET-15` | `src/chat/provider.ts:843-895, 988-1006, 2788` | BYOK cloud LLM env keys: `api.anthropic.com`, `api.openai.com`, `openrouter.ai`, `api.fireworks.ai`, `opencode.ai/inference` | Boot / auto if env key set | **DCE-exclude** | Move into `cloud.live.ts`; ignore cloud LLM API key env vars |
| `NET-16` | `src/chat/customProviders.ts:50-146, 224-545`; `src/chat/provider.ts:897-986`; `src/cli.ts:1659-1665` | Custom BYOK/third-party providers (`providers.json`, `/provider`, `opencode`/`fireworks` presets) | Boot / `/provider` | **DCE-exclude** | Gate `/provider` and `customProviders.ts` behind `__PSIONIC_FEATURE_CLOUD__` (Psionic-only inference!) |
| `NET-23` | `src/proxy/egressProxy.ts:487-774` | `ZeroSecretEgressProxy` (credential-injecting upstream API proxy) | Library / opt-in | **DCE-exclude** | Gate `src/proxy/` behind `__PSIONIC_FEATURE_REMOTE__` |
| `NET-25` & `NET-44` | `src/chat/tbench.ts`, `src/tools/containerTools.ts`, `src/systemone/containerTactics.ts`, `packages/agent/src/q/tbench/*` | Dev-only Terminal-Bench (`/bench`, `git clone/fetch`, `docker pull`, container/VNC tools) | `/bench` | **DCE-exclude (Dev-Only)** | Gate behind `__PSIONIC_FEATURE_DEV_TBENCH__` (`false` in shipped v0.2 npm binaries; `true` in dev/eval builds) |
| `NET-26` | `packages/agent/src/tools/githubTools.ts` *(transitive via `systemone/toolSurface.ts:14` → `dynamicTools.ts`)* | Dead transitive `fetch("https://api.github.com/...")` (only 2 string constants imported!) | Unreachable import | **DCE-exclude** | Inline `GET_DYNAMIC_TOOLS_NAME` / `CALL_DYNAMIC_TOOL_NAME` in `toolSurface.ts` to drop `githubTools.ts` |

### 3.2 KEEP ENABLED in v0.2 — Local Psionic Inference, Model Downloads & Full-Internet Agent Tools (25 Surfaces)

| ID | File & Line(s) | Mechanism / Hostname | Trigger | v0.2 Action | Exact Guard / Change |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `NET-17` | `src/tools/extraTools.ts:518-664`; `src/chat/session.ts:1283-1285` | Built-in `webfetch` tool (public HTTP/HTTPS `GET`, SSRF-checked) | Built-in tool | **KEEP ENABLED** | Full internet access for agent; optionally trim `(+https://openagents.com)` from `User-Agent` to `"PsionicCode/0.2"` |
| `NET-18` | `src/tools/webSearchTool.ts`; `src/chat/session.ts:1295-1297` | Built-in `websearch` tool (Exa API / keyless Exa MCP, Tavily, Parallel, Firecrawl) | Built-in tool | **KEEP ENABLED** | Full web search works out of the box with local Psionic model |
| `NET-19` | `src/mcp/client.ts`; `packages/agent/src/mcp/*` | Local stdio MCP + remote Streamable HTTP/SSE MCP + OAuth 2.1 PKCE/DCR | `/mcp`, `--mcp`, plugins | **KEEP ENABLED** | Full MCP ecosystem (local & remote) works out of the box |
| `NET-20` | `src/hooks/runner.ts:490-624` | Lifecycle HTTP webhook hooks (`type: "http"`) | User/project hooks | **KEEP ENABLED** | Keep enabled; optionally trim `openagents.com` from `User-Agent` |
| `NET-21` | `src/hooks/runner.ts:670-760` | Lifecycle Prompt hooks (`type: "prompt"`) | User/project hooks | **Loopback-pin** | Assert `isStrictLoopbackUrl(endpoint.baseUrl)` (runs on local Psionic) |
| `NET-22` | `src/chat/subagentSummary.ts:224-269, 380-490` | Subagent summary inference | Subagent execution | **Loopback-pin** | Remove Cloud Carbon fallback (`L235-262`); run strictly on local Psionic loopback |
| `NET-24` | `src/runtime/network.ts` | `ensureLoopbackNoProxy()` + corporate `HTTP_PROXY`/`HTTPS_PROXY`/mTLS helpers | Boot / web tools | **KEEP ENABLED** | Keeps local Psionic servers bypassing corporate proxies while web tools & downloads honor proxies |
| `NET-27` | `packages/effect-acp/src/transports/{http,ws}.ts` | Unused ACP client HTTP/WS transports (tree-shaken) | Unreachable | **Allow / Tree-shake** | `acp.ts` uses stdio only |
| `NET-28..33` | `src/chat/localPsionic.ts`, `src/modes/setupCli.ts`, `packages/agent/src/sidecars/{binaryResolver,store,storeIo,ggufInspector,catalog,piratefaceClient,nostrfaceClient,swarmSeedManager,swarmOperations}.ts` | **Local Psionic Model, LoRA & Sidecar Downloads:** Hugging Face, PirateFace (`pirateface.co`), NostrFace (`wss://relay[2].nostrface.co`), BitTorrent trackers, `openagents-swarm` BEP 52 P2P, GitHub Releases (`OpenAgentsInc/psionic`) | `setup`, `models install`, `ensureLocalPsionicServer` | **KEEP ENABLED** | Keep the full download & P2P swarm pipeline intact! Strip **only** the OpenAgents Cloud login/skip branch from `setupCli.ts` and persist `mode: "local"` |
| `NET-34` | `src/chat/provider.ts:325-356, 750-797, 1009-1088` | Local loopback inference probes | Boot / auto | **Pin to Psionic Ports Only** | **KEEP** native Psionic ports (`:8093` Qwen4/PQ4A, `:18794` Inkling, `:8091` Ergo, `:8090`, `:8081`, `:18197` Pylon). **REMOVE** `OTHER_LOCAL_PROBES` (`:11434` Ollama, `:1234` LM Studio)! |
| `NET-35` | `src/chat/provider.ts:1114-1157, 1320-1326, 2788`; `src/cli.ts:1217` | `--base-url`, `PSIONIC_BASE_URL`, `OA_PSIONIC_QWEN4_URL`, `OA_PSIONIC_ERGO_*_URL` | Boot / CLI / env | **Loopback-pin (CRITICAL)** | Enforce `isStrictLoopbackUrl(url)` (`http://` + `127.0.0.1`/`localhost`/`::1`, no userinfo) so no flag/env var can redirect inference off-device |
| `NET-36` | `src/chat/localPsionic.ts:360-413, 613-850, 959-1020` | Spawns local `psionic-qwen4-serve` (`:8093`), `psionic-inkling-serve` (`:18794`), `psionic-decision-serve` (`:8094`) on `127.0.0.1` | Boot / auto | **KEEP ENABLED** | Validate `OA_PSIONIC_DECISION_PORT` is `1..65535` |
| `NET-37` | `src/chat/provider.ts:3433-3525`; `packages/agent/src/providers/qwen4WorkspaceContext.ts` | Local Qwen4 `/v1/prefix-prewarm` & `/v1/workspace-context` (`allowRemote: false`) | Auto | **KEEP ENABLED** | Already strict loopback |
| `NET-38` | `src/chat/decisionGate.ts:649-666, 1244`; `packages/agent/src/providers/systemOneDecision.ts` | `/decision url`, `OA_PSIONIC_DECISION_URL`, `PSIONIC_DECISION_URL` | Boot / cmd / env | **Loopback-pin (CRITICAL)** | Enforce `isStrictLoopbackUrl()` before calling `resolveDecisionEndpoint()` |
| `NET-39` | `src/daemon/{server,client}.ts` | Loopback `127.0.0.1` session daemon with `0o600` bearer token | `daemon`, `ps`, `attach`, `logs`, `stop`, `rm` | **Loopback-pin** | Enforce `isStrictLoopbackUrl()` in `readDaemonStateFile()` & `PsionicDaemonClient`; lock `server.ts:432` default mode to `"local"` |
| `NET-40..43` | `mcp/client.ts` (stdio), `modes/mcpServer.ts`, `modes/acp.ts`, `tools/lspTools.ts`, `inspector/*` | Local stdio MCP/ACP/LSP and `127.0.0.1:4389` dev inspector | User cmd / tool | **KEEP ENABLED** | Force `mode = "local"` & `cloudAuth = undefined` in `acp.ts` |

---

## 4. User-Facing Surfaces v0.2 Action Matrix (Commands, CLI, Env Vars & TUI)

### 4.1 Built-In Slash Commands (All 51 Commands in `src/contracts/command.ts`)

Because `CommandRegistry.formatHelp()` and `src/tui/autocomplete.ts` derive dynamically from registered descriptors, excluding gated commands automatically hides them from `/help`, `/` autocomplete, and `parseSlashCommand`.

| Action | Count | Exact Commands & Required v0.2 Changes |
| :--- | ---: | :--- |
| **Gate / Disable in Shipped v0.2** | **6** | **`/login`**, **`/logout`**, **`/whoami`**, **`/provider`** (`/providers`), **`/remote-control`** (all `__PSIONIC_FEATURE_CLOUD__` / `__PSIONIC_FEATURE_REMOTE__`), plus **`/bench`** (`/tbench`, `/tb`, `/terminal-bench` — dev-only `__PSIONIC_FEATURE_DEV_TBENCH__`). Also remove from `promptQueue.ts` immediate allowlists and `chatApp.ts` action handlers. |
| **Modify / Localize** | **10** | **`/model`** (Psionic local models only — strip Cloud & Custom BYOK sections, `resolveKnownCloudModel`, and `/login` copy); **`/mode`** (lock execution mode to `local`; scope `/mode` strictly to permission modes); **`/config`** (remove `executionMode: auto\|cloud\|local` toggle; localize `reasoningEffort` description); **`/status`** (remove `Account:` row & `account` description; show `Mode: local (Psionic)`); **`/usage`** (remove `Estimated USD` / `$0.00` columns; show token, prompt-cache & local throughput breakdown); **`/agents`** (remove `neon\|carbon` cloud subagent lines, system-prompt cloud advertisement `session.ts:1611`, and `agent` tool schema cloud examples `subagent.ts:1785`); **`/rsi`** (strip `--cloud`, `--cap`, `cap` subcommand, `rsi_cloud` tool, and USD reserve-floor copy; keep local `--budget <tokens>` & 3-split Dev/Confirm/Vault loop); **`/decision`** (pin `/decision url` to loopback; hard-lock `allowCloudFallback = false`); **`/effort`** (change description to `"local Psionic models"`); **`/sandbox`** (keep opt-in command for users who explicitly want filesystem sandboxing, while **defaulting `hostShellSandboxEnabled` to `false` — full unrestricted `bash`**). |
| **Keep Pure As-Is** | **35** | `/help`, `/resume`, `/sessions`, `/fork`, `/compact`, `/find`, `/diff`, `/export`, `/theme`, `/vim`, `/tui`, `/harness`, `/memory`, `/codemode`, `/tools`, `/coordinator`, **`/mcp`** *(full stdio + HTTP/SSE + OAuth kept!)*, `/skills`, `/reload-plugins`, `/output-style`, `/goal`, `/persistent`, `/todos`, `/tasks`, `/cron`, `/workflows`, `/permissions`, `/hooks` *(command + prompt + http kept!)*, `/trust`, `/checkpoint`, `/checkpoints`, `/rewind`, `/log`, `/clear`, `/exit`. |

### 4.2 CLI Subcommands, Flags & Environment Variables (`src/cli.ts`)

- **CLI Subcommands — Gate / Disable in v0.2 (6):** `login`, `logout`, `whoami`, `provider` (`providers`), `update`, `self-hosted-runner` (remove from `formatHelp()`; exit code `2` with `"<cmd> is not included in Psionic Code v0.2 (local Psionic build)."`).
- **CLI Subcommands — Modify / Localize (4):** default TUI (`mode = "local"`), `-p`/`--print` (`mode = "local"`, gate `--rsi-cloud`/`--rsi-cap`/`--max-budget-usd`), `acp` (`mode = "local"`, `cloudAuth = undefined`), `setup` / `models` (keep full HF/PirateFace/NostrFace/Swarm/GitHub downloads, strip ONLY the OpenAgents Cloud skip/login option and persist `mode: "local"`).
- **CLI Subcommands — Keep As-Is (12):** `resume`, `export`, `replay-policy`, `mcp serve`, `daemon`, `ps`, `attach`, `logs`, `stop`, `respawn`, `rm`, `--version`/`--help`.
- **CLI Flags — Gate / Disable in v0.2 (19):** `--cloud`, `--mode` (reject `cloud`/`auto`; optionally allow `--mode local` as no-op), `--rsi-cap`, `--rsi-cloud`, `--rsi-bench` *(dev-only tbench)*, `--max-budget-usd`, `--email`, `--provider`, `--api-key`, `--no-browser`, `--url`/`--coordinator-url`, `--token`, `--runner-mode`, `--poll-ms`, `--once`, and `update`-scoped `--check`/`--version V`/`--release-url`.
- **CLI Flags — Modify / Localize (5):** `--local` (no-op default), `-m`/`--model` (`--help` examples: `local/pq4a, local/psionic-inkling-2-mini`), `--subagent-model` (`local/pq4a, inherit`), `--base-url` (enforce `isStrictLoopbackUrl()` — local Psionic loopback URL only), `--effort` (drop `"cloud &"`).
- **CLI Flags — Keep As-Is (40):** `--mcp` *(full stdio + HTTP MCP!)*, `--server`, `--standalone`, `--daemon-dir`, `--daemon-port`, `--since-seq`, `--limit`, `--harness`, `--subagent-effort`, `--theme`, `--fullscreen`, `--classic`/`--split-footer`, `--goal`, `--goal-budget`, `--rsi`, `--max-continuations`, `--persistent`, `--coordinator`, `--policy`, `--trust-workspace`, `--system`, `-p`/`--print`/`--headless`, `--output-format`, `--json`, `--json-schema`, `--max-turns`, `--cwd`, `--perm`/`--permission-mode`, `--resume`, `-o`/`--output`, `-f`/`--format`, `--atif`, `--jsonl`, `--md`, `--no-redact`, `--force`, `--traces`, `--export-lora`, `--export-nip-opt`, `--bare`, `-v`/`-h`.
- **Environment Variables — Ignored in v0.2 (20):** `OPENAGENTS_TOKEN`, `OPENAGENTS_API_KEY`, `OPENAGENTS_API_ORIGIN`, `OPENAGENTS_BASE_URL`, `OA_CONTROL_PLANE_ORIGIN`, `OA_API_ORIGIN`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `FIREWORKS_API_KEY`, `OPENCODE_API_KEY`, `PSIONIC_API_KEY`, `OA_PSIONIC_ERGO_API_KEY`, `PSIONIC_RUNNER_URL`, `PSIONIC_RUNNER_TOKEN`, `PSIONIC_UPDATE_MANIFEST_URL`, `PSIONIC_MANAGED_POLICY_URL`, `PSIONIC_MANAGED_POLICY_TOKEN`, `PSIONIC_FORCE_REMOTE_SETTINGS_REFRESH`, `OTEL_EXPORTER_OTLP_ENDPOINT` (+ `OTEL_EXPORTER_OTLP_HEADERS`/`OTEL_SERVICE_NAME`).
- **Environment Variables — Loopback-Pinned in v0.2 (6):** `PSIONIC_BASE_URL`, `OA_PSIONIC_QWEN4_URL`, `OA_PSIONIC_ERGO_LOCAL_URL`, `OA_PSIONIC_ERGO_URL`, `OA_PSIONIC_DECISION_URL`, `PSIONIC_DECISION_URL`. *(Web search provider keys like `EXA_API_KEY` / `TAVILY_API_KEY`, proxy vars `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY`, and local Psionic env vars all stay enabled!)*

### 4.3 TUI Chrome, HUD, Pickers & Preferences Defaults

| Surface | Exact File & Line(s) | v0.2 Local-Psionic Fix |
| :--- | :--- | :--- |
| **Unconnected fallback `ChatSession`** | `src/tui/chatApp.ts:2702-2707, 2884-2889` | Replace hardcoded `"https://openagents.com/api/v1"` with `"http://127.0.0.1:8093/v1"`. |
| **Header & connection error prompts** | `chatApp.ts:2242-2246, 2925-2928`; `provider.ts:1299` | Replace `"Run /login for OpenAgents Cloud..."` with `"No local Psionic server found. Run 'psionic-code setup' or 'psionic-code models install pq4a'."` |
| **Footer HUD & Cost Ledger** | `interactivePickers.ts:1192-1278`; `telemetry/costLedger.ts:29-49, 302-318` | Add `p.startsWith("psionic-")` to `LOCAL_PROVIDERS`; in v0.2 omit `~$Y.YY` / `Estimated USD` and show `PQ4A · local · cache 84% · ~48.2 tok/s`. |
| **`/model` & `/config` pickers** | `interactivePickers.ts:293-576`; `autocomplete.ts:291-356` | Filter `/model` & `/model ` popover strictly to local Psionic models (zero Cloud, zero BYOK, zero Ollama/LM Studio); remove `executionMode` row from `/config`. Keep `/mcp` picker at full capability (stdio + HTTP/SSE + OAuth). |
| **First-run onboarding (`setupCli.ts`)** | `modes/setupCli.ts:63-72, 210-258, 356, 414-549, 619-622` | Banner → `"Psionic Local Coding Agent"`; keep full PQ4A / Compact local download options (HF + PirateFace + NostrFace + Swarm + GitHub Releases); strip ONLY `[3]`/`s=skip to cloud`, `runCloudSetupStep`, and `hasByokEnvKey`; persist `mode: "local"` (never `"auto"`); skip wizard whenever a local Psionic server is already running. |
| **Stale `preferences.json` coercion** | `chat/preferences.ts:20, 53`; `chat/subagent.ts:752-787` | Coerce saved `mode: "auto"\|"cloud"` → `"local"`, ignore saved non-Psionic `baseUrl`/`provider`, and sanitize stale cloud `subagentModel` (e.g. `"neon"`) back to `"inherit"` with a non-fatal warning. |

---

## 5. Core Runtime, Tools & Psionic-Only Inference Behavior

### 5.1 Built-In Tools in v0.2
- **Kept Full-Access & Enabled:** `read`, `list`, `glob`, `grep`, `env_info`, `write`, `edit`, **unrestricted `bash` (NO sandbox by default — full local + internet access)**, **`webfetch`**, **`websearch`**, `todowrite`, `todoread`, `read_pdf`, `lsp`, `agent` (local Psionic only), `send_message`, `list_agents`, `task_stop`, `cron_create`/`list`/`delete`, `sleep`, `workflow`, `execute_batch`, `skill`, `get_dynamic_tools`/`call_dynamic_tool`, `get_goal`/`create_goal`/`update_goal`, and local RSI tools (`rsi_loop_state`, `rsi_record_experiment`, `rsi_update_loop`).
- **Excluded from Shipped v0.2:** `rsi_cloud` (cloud-only, `__PSIONIC_FEATURE_CLOUD__`) and `container_logs`/`read_image`/`vnc_screenshot`/`vnc_action` (dev-only Terminal-Bench, `__PSIONIC_FEATURE_DEV_TBENCH__`).

### 5.2 Psionic-Only Local Discovery & System One
1. **Strict Psionic-Only Loopback Discovery (`provider.ts`):**
   - Probe ONLY native Psionic loopback ports (`:8093` Qwen4/PQ4A, `:18794` Inkling, `:8091` Ergo, `:8090`, `:8081`, `:18197` Pylon) and installed on-disk Psionic packs (`~/.openagents/models/`).
   - **Remove `OTHER_LOCAL_PROBES`** (`11434` Ollama, `1234` LM Studio) and `readCustomProviders` (`providers.json`) from v0.2 discovery.
   - Keep `ensureLocalPsionicServer()` auto-boot + `ensureLoraFileOnDisk()` + `ensurePsionicReleaseBinaries()` working smoothly so fresh machines download & boot PQ4A seamlessly.
2. **System One (`src/systemone/*` + `decisionGate.ts`):**
   - Runs locally against `psionic-decision-serve` (`127.0.0.1:8094`) with deterministic local fallback if not installed; `allowCloudFallback` hard-pinned to `false`.
   - Strip `cloud_standard`/`cloud_frontier` tiers from `router.ts` (keeping `detectSecretsOrPii` + `local_fast`/`local_deep` profiling).
   - Gate `containerTactics.ts` (including `hybrid-delegate` Neon escalation) behind `__PSIONIC_FEATURE_DEV_TBENCH__`.

---

## 6. Compile-Time DCE, Feature-Flag & Runtime Inference Guard Architecture

### 6.1 Empirically Verified Bun `1.4.0` DCE Rules
Controlled `Bun.build()` tests against the workspace's Bun `1.4.0` proved that indirect exported booleans (`export const FEATURE_CLOUD = false`), dotted `--define` flags, and static `import` statements of Effect-Schema modules all **fail DCE**. Two patterns achieve **verified 0-byte, 0-`metafile.inputs` DCE**:
- **Pattern A (Async seams — CLI subcommands, TUI handlers, onboarding):** Direct global ambient `--define` wrapping dynamic `import()`:
  ```ts
  if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
    const { runLoginCli } = await import("./modes/authCli.ts")
    return await runLoginCli(parsed)
  }
  ```
- **Pattern B (Synchronous seams — `ChatSession`, `CommandRegistry`, `provider.ts`):** Package subpath `"imports"` + `--conditions`:
  ```json
  // apps/psionic-code/package.json
  "imports": {
    "#capabilities/cloud": {
      "psionic-cloud": "./src/capabilities/cloud.live.ts",
      "default": "./src/capabilities/cloud.disabled.ts"
    },
    "#capabilities/tbench": {
      "psionic-dev-tbench": "./src/capabilities/tbench.live.ts",
      "default": "./src/capabilities/tbench.disabled.ts"
    }
  }
  ```
  Works identically across **Bun `1.4.0`**, **Node 24**, **Vitest (`resolve.conditions`)**, and **TypeScript (`moduleResolution: "Bundler"`)**. Disabled modules use `import type` ONLY (zero runtime imports of any cloud or tbench file).

### 6.2 Ambient Feature Flags (`src/features.d.ts` + `src/features.ts`) & Module Splits
```ts
// apps/psionic-code/src/features.d.ts
declare const __PSIONIC_BUILD_PROFILE__: "local-psionic" | "dev" | "cloud" | undefined
declare const __PSIONIC_FEATURE_CLOUD__: boolean | undefined      // OpenAgents Auth/WorkOS/Gateway, BYOK cloud LLMs, /provider, Cloud RSI, Remote Managed Policy
declare const __PSIONIC_FEATURE_REMOTE__: boolean | undefined     // /remote-control bridge, self-hosted-runner, egress proxy
declare const __PSIONIC_FEATURE_OTEL__: boolean | undefined       // OTLP HTTP telemetry export
declare const __PSIONIC_FEATURE_UPDATER__: boolean | undefined    // releases.openagents.com self-updater
declare const __PSIONIC_FEATURE_DEV_TBENCH__: boolean | undefined // Dev-only Terminal-Bench (/bench, tbench.ts, containerTools.ts, containerTactics.ts)
```
All five flags default to **`false` (`local-psionic`)** when undefined (fail-closed!). Notice there is **no** web-tools gate — `webfetch`, `websearch`, MCP HTTP/OAuth, HTTP hooks, and HF/PirateFace/NostrFace/Swarm downloads are always enabled in v0.2.

**Four surgical module splits (zero v0.3+ or dev code deleted):**
1. `src/runtime/loopback.ts` — extract `isStrictLoopbackHost()` / `isStrictLoopbackUrl()` out of `src/chat/customProviders.ts`.
2. `src/chat/rsiCloud.ts` — extract `invokeOpenAgentsRsiAction()` + `rsi_cloud` tool out of `src/chat/rsiMode.ts` (severing `openagentsAuth.ts` from local RSI).
3. `src/index.ts` (pure shipped v0.2 exports) vs `src/index.cloud.ts` (exported as `"./cloud"` in `package.json`, re-exporting `src/index.ts` + all v0.3+ cloud/remote/otel/updater/dev-tbench modules for `test:cloud` & dev tests).
4. Inline `GET_DYNAMIC_TOOLS_NAME` / `CALL_DYNAMIC_TOOL_NAME` in `src/systemone/toolSurface.ts` to sever dead transitive `packages/agent/src/tools/githubTools.ts`.

### 6.3 Build & Test Profile Matrix

| Profile | Command | Flags / Conditions | Result |
| :--- | :--- | :--- | :--- |
| **`local-psionic` (DEFAULT v0.2 ship)** | `pnpm --dir apps/psionic-code build:npm` / `test:local` | All 5 `__PSIONIC_FEATURE_*__=false`, default conditions (`cloud.disabled.ts`, `tbench.disabled.ts`) | Ships **0-byte cloud-free, tbench-free, Psionic-only v0.2 binaries** with full internet tools & model downloads; runs local tests + 4-layer purity gate |
| **`dev` (local hillclimbing)** | `pnpm --dir apps/psionic-code test:dev` | `__PSIONIC_FEATURE_DEV_TBENCH__=true`, `--conditions=psionic-dev-tbench` (cloud flags `false`) | Enables `/bench` & Terminal-Bench container/VNC tools locally while keeping Psionic-only inference |
| **`cloud` (v0.3+ preserved)** | `pnpm --dir apps/psionic-code test:cloud` *(or `build:npm --profile cloud`)* | All 5 flags `true`, `--conditions=psionic-cloud --conditions=psionic-dev-tbench` | Keeps all 48 test files (including all cloud/auth/remote/otel/updater/tbench tests) continuously green |
| **Typecheck (All Profiles)** | `pnpm --dir apps/psionic-code check` | `tsc --noEmit` | Typechecks both `.disabled.ts` and `.live.ts` adapters + every preserved v0.3+ & dev file |

### 6.4 Surgical Runtime Inference & Zero-Cloud Guard (`src/runtime/localInferenceGuard.ts`)
Because `bash`, `webfetch`, `websearch`, MCP HTTP/OAuth, HTTP hooks, and HF/PirateFace/NostrFace/Swarm model downloads all use the internet freely in v0.2, we do **NOT** install an air-gap global `fetch`/`net` firewall. Instead, we install a surgical **Local-Psionic Inference & Zero-Cloud Guard**:
1. **Strict Local-Psionic Endpoint Assertion (`assertLocalPsionicEndpointUrl(url)`):** Called on every LLM request (`provider.ts` `resolveChatSelection`/`resolveChatEndpoint`/`iterateSseEvents`, `subagent.ts`, `subagentSummary.ts`, `hooks/runner.ts` prompt hooks), every System One decision call (`decisionGate.ts`), and `PsionicDaemonClient` (`daemon/client.ts`). Canonicalizes via `new URL()` and allows **ONLY** `http://` on `localhost`, `::1`, `::ffff:127.0.0.1`, or dotted-quad `127.0.0.0/8` (rejecting `0.0.0.0`, octal/hex tricks, userinfo, and all remote/cloud hosts).
2. **Forbidden Cloud-Host Denylist on App `fetch` (Defense-in-Depth):** A lightweight wrapper checking ONLY known forbidden cloud/telemetry origins (`openagents.com/api/*`, `staging.openagents.com/api/*`, `api.workos.com`, `releases.openagents.com`, `api.anthropic.com`, `api.openai.com`, `openrouter.ai`, `api.fireworks.ai`, `opencode.ai/inference`) throws `CloudEndpointBlockedError` if any app bug ever attempts to dial them — while allowing **all other internet hosts** (`huggingface.co`, `pirateface.co`, `nostrface.co`, `github.com`, `exa.ai`, `tavily.com`, arbitrary `webfetch`/MCP/HTTP-hook targets) untouched!
3. **No Forced `bash` Sandbox:** `hostShellSandboxEnabled` stays `false` by default — `bash` commands execute directly with full local filesystem and internet access.

### 6.5 Four-Layer Automated Bundle Purity Gate (`scripts/verify-local-bundle.ts`)
Wired directly into `scripts/build-npm.ts` (fails build non-zero on any leak; writes `dist/npm/purity-receipt.json`) and enforced by `scripts/publish-npm.ts` (refuses publish without a passing receipt matching `package.json` version):
1. **Layer 1 — Bun Metafile Graph Audit (`v02-metafile.json`):** Asserts **0** forbidden files in `metafile.inputs`: `src/auth/openagentsAuth.ts`, `src/modes/authCli.ts`, `src/modes/updateCli.ts`, `src/remote/`, `src/proxy/`, `src/telemetry/otel.ts`, `src/chat/customProviders.ts`, `src/chat/rsiCloud.ts`, `src/chat/tbench.ts`, `src/tools/containerTools.ts`, `src/systemone/containerTactics.ts`, `src/capabilities/cloud.live.ts`, `src/capabilities/tbench.live.ts`, `packages/agent/src/q/tbench/`, `packages/agent/src/tools/githubTools.ts`. *(Allows `extraTools.ts`/`webfetch`, `webSearchTool.ts`, `mcpGatewayHelpers.ts`, and `sidecars/store.ts`!)*
2. **Layer 2 — Plain-JS Bundle String Scan (`v02-inspect.js`):** Asserts **0** case-insensitive occurrences of:
   - OpenAgents Cloud / Auth / Updater: `api.openagents.com`, `openagents.com/api`, `staging.openagents.com`, `releases.openagents.com`, `api.workos.com`, `workos`, `openagentsAuth`, `runLoginCli`, `runLogoutCli`, `runWhoamiCli`, `updateCli`, `runUpdateCli`
   - Remote / Runner / Proxy / OTLP: `RemoteControlBridge`, `self-hosted-runner`, `runSelfHostedRunnerCli`, `egressProxy`, `LazyOtlpExporter`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`
   - Cloud & Non-Psionic LLM Providers: `api.anthropic.com`, `api.openai.com`, `openrouter.ai`, `api.fireworks.ai`, `opencode.ai/inference`, `127.0.0.1:11434`, `127.0.0.1:1234`
   - Dev-Only Terminal-Bench: `terminal-bench.git`, `ensureTBenchCatalogSynced`, `vnc_screenshot`
3. **Layer 3 — Compiled Native Binary Byte Scan (`dist/npm/psionic-code-*/bin/psionic-code[.exe]`):** Scans raw executable `Buffer` for the exact same forbidden literals to prove `--compile` matched JS DCE.
4. **Layer 4 — Compiled Host Binary Live Smoke Test:** Runs the compiled binary confirming `--version` exits `0`, `--help` has 0 mentions of `login`/`--cloud`/`update`/`self-hosted-runner`/`provider`/`tbench`, `login` and `--cloud` exit `2`, and `-p "hi" --base-url https://api.openai.com/v1` fails closed with zero packets sent.

---

## 7. Re-Scoping the Round-2 Parity Roadmap (`07-round-2-parity-gap-analysis.md`) for v0.2

Because v0.2 keeps **full internet tools** (`webfetch`, `websearch`, MCP HTTP/OAuth, HTTP hooks, unrestricted `bash`, and HF/Swarm model downloads) while locking inference to **local Psionic only** and keeping **`tbench` dev-only**, almost the entire Round-2 UX roadmap ships cleanly in v0.2!

| v0.2 Disposition | Count | Round-2 Issue IDs & Exact Adjustments |
| :--- | ---: | :--- |
| **NEW P0 Prerequisite (`R2-00`)** | **1** | **`R2-00` [P0] — v0.2 Local-Psionic-Only Feature-Flag Boundary, Bun DCE Split (Cloud + Dev-Only `tbench`), Psionic-Only Discovery (Drop Ollama/LM Studio/BYOK/Cloud), Inference Isolation Guard & 4-Layer Bundle Purity Gate** |
| **Keep Full Scope in v0.2** | **26** | `R2-02` (Persistent Bash/AST/Host Image Read/Grep — keeping bash unsandboxed by default), `R2-03` (Real Myers+Word Inline Diffs), `R2-05` (Full `mcp add/list/remove` & `--mcp-config`), `R2-06` (Bidirectional NDJSON/Auto-Print/Headless Slash), `R2-07` (Composer/Vim/`!bash`), `R2-08` (Terminal Shell/Selection/OSC 0/9/9;4/Context Meter), `R2-09` (Streaming Bash/Collapsed Read-Search/`Ctrl+O`/Toasts), `R2-10` (Modal Stack/Approval Feedback/Trust/Rewind/Plan/`AskUserQuestion`), `R2-11` (`/context`/`/doctor`/`/init` — `/doctor` checks local Psionic/Decision/ripgrep/MCP), `R2-12` (3-tab `/config`, `/model` effort slider, `/permissions` 5-tab), `R2-13` (`/tasks`, `/diff`, `/copy`, `/resume`), `R2-14` (`?` overlay, `/help`, `/keybindings`), `R2-15` (`/btw`, `/cost` [local tokens/cache/duration/LOC], `/files`, `/rename`, `/add-dir`, `/review`, `/security-review`, `statusLine`), `R2-16` (HUD badges, Sticky Header, `Ctrl+Z`, OSC 8 links), `R2-17` (Stdio JSON-RPC LSP + plugin `lspServers`), `R2-18` (Full MCP resources/prompts/elicitation + OAuth `/mcp` manager), `R2-19` (`enter_worktree`/`exit_worktree`, `task_output`, `WebFetch` extraction+cache, `WebSearch` domain filters), `R2-20` (Microcompact, mid-turn attachments, `agent`/async/HTTP hooks + 12 events), `R2-21` (Full Vim/Kill-Ring/Atomic Pills/Drag-and-Drop/JSONL History), `R2-24` (Local Metal `/voice` push-to-talk via `@openagentsinc/voice` + `runtime/dictation/`), `R2-25` (IDE companion bridge), `R2-26` (Themes/OSC 11/Responsive Layout), `R2-27` (Ghost Text/Global Search/History Modal), `R2-28` (Task DAG/Teams/NotebookEdit/Glob/SyntheticOutput), `R2-29` (LLM Auto-Memory, Skill Hot-Reload, Full Per-Tool Renderers incl. `WebFetch`/`WebSearch`), `R2-32` (Long-tail local tools & visual polish — omit `remote_trigger`) |
| **Adapt / Trim Cloud Bits for v0.2** | **6** | **`R2-01`:** overload failover targets secondary **local Psionic** loopback server (e.g. `:8093` → `:18794`).<br>**`R2-04`:** pin `--base-url` to local Psionic loopback; keep all other CLI flags (`-c`, `-r`, `--permission-mode`, `--allowedTools`, `--append-system-prompt`, `--add-dir`, `-w`, `-d`).<br>**`R2-22`:** keep local `--plugin-dir`, `plugin` CLI, `--bare`, env overrides & OpenTUI onboarding (Psionic-only local setup w/ HF/Swarm downloads, zero Cloud login step).<br>**`R2-23`:** keep all local modals (`/plugins`, `/hooks`, `/agents`, `/skills`, `/memory`, `/sandbox`, `/team`, `/export`, safety guards); **defer `/login` & `/remote-control` QR modals to v0.3+**.<br>**`R2-30`:** keep `/stats`, `/tag`, `/branch`, `/clear`, `/effort`, `/pr-comments`, `/terminal-setup`, `completion`, `--bg`, `--tmux`; **defer `auth status`, `remote-control` CLI, `install`, `--sdk-url` to v0.3+**.<br>**`R2-31`:** keep `/version`, `/release-notes`, `/feedback`, `/color`, `/heapdump`, `/insights`, `/output-style`, `/statusline`, `peers`, CJK IME/a11y; **defer `/session` QR & cloud handoff to v0.3+**. |
| **Preserved In-Tree for v0.3+ / Dev** | — | OpenAgents Cloud Auth/WorkOS/Gateway/Credits, BYOK cloud LLMs, `/provider`, Cloud RSI, Remote Control Bridge, Self-Hosted Runner, Egress Proxy, OTLP Telemetry, Self-Updater (under `--conditions=psionic-cloud`), and Terminal-Bench `/bench` + container/VNC tools (under `--conditions=psionic-dev-tbench`). |
