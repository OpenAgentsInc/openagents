# Agent Q Programmatic & Live Desktop UI Control (`docs/agent-q/PROGRAMMATIC_CONTROL.md`)

Agent Q supports **unified two-way control** across the **OpenAgents Desktop UI** and **five programmatic interfaces**—all sharing the same `OpenAgentsEngine`, `QSymbolicStateLedger`, Step-0 probe battery, `#authority` landmark/taint guards, and `exec-vm-v1` Class-E exact cores on local `psionic-qwen4-serve` (`$0.00`, zero cloud auth required).

---

## 1. Architecture & Discovery (`desktop-control.json`)

When **OpenAgents Desktop** starts, `SessionMcpHost` binds a loopback listener on `127.0.0.1:<ephemeral>` protected by a constant-time (`timingSafeEqual`) 256-bit `Bearer` secret and atomically writes a `0600` discovery manifest to:

- `~/.openagents/desktop-control.json` (primary running Desktop instance)
- `<OA_USER_DATA_DIR>/desktop-control.json` (isolated profile / smoke instances)
- `$OPENAGENTS_DESKTOP_CONTROL_FILE` (explicit override)

```json
{
  "version": 1,
  "pid": 48210,
  "baseUrl": "http://127.0.0.1:54192",
  "mcpUrl": "http://127.0.0.1:54192/mcp/openagents",
  "openAiBaseUrl": "http://127.0.0.1:54192/v1",
  "bearerToken": "<64-hex-char-secret>",
  "startedAtMs": 1796574000000,
  "activeCwd": "/Users/you/project",
  "selectedModel": "agent-q/agent-q",
  "appVersion": "1.0.0"
}
```

Stale manifests from crashed processes are automatically ignored via `kill(pid, 0)` liveness checks, and clean Desktop shutdown unlinks only manifests owned by `process.pid`.

---

## 2. Five Programmatic Control Surfaces

### 2.1 TypeScript SDK (`@openagentsinc/agent`)

**Attach to a running OpenAgents Desktop app (with live two-way UI sync):**

```ts
import { AgentQClient } from "@openagentsinc/agent"

const q = AgentQClient.connectDesktop()

// Inspect live Desktop + Qwen4 sidecar + Q6 symbolic diagnostics
const status = await q.status()

// Stream a turn and watch it execute live inside the Desktop window (`syncUi: true`)
for await (const ev of q.streamTurn({
  prompt: "Fix discount.py and verify with pytest",
  cwd: "/path/to/repo",
  syncUi: true
})) {
  if (ev.type === "engine_event" && ev.event.kind === "reply") {
    process.stdout.write(ev.event.text)
  }
}

// Or run a background headless session on the warm Desktop sidecar without touching foreground UI
const bg = await q.runTurn({
  prompt: "Audit config.env invariants",
  syncUi: false
})
console.log(bg.ledger?.confirmedInvariants)
```

**Run standalone in Node / CI / Docker without Electron:**

```ts
import { createProgrammaticAgentQ } from "@openagentsinc/agent"

const handle = await createProgrammaticAgentQ({ cwd: process.cwd() })
try {
  const res = await handle.client.runTurn({ prompt: "Run unit tests and summarize failures" })
  console.log(res.reply, res.epochLedgerXml)
} finally {
  await handle.close()
}
```

### 2.2 Standalone CLI (`oa-desktop agent-q`)

Zero cloud credentials or Convex tokens required—auto-discovers `~/.openagents/desktop-control.json`:

```sh
# Check live Desktop + Agent Q status
oa-desktop agent-q status [--json]

# Switch the live Desktop UI model / workspace / chat
oa-desktop agent-q ui select-model agent-q/agent-q
oa-desktop agent-q ui set-cwd /path/to/repo

# Run a turn synced live into the Desktop window, or --headless in the background
oa-desktop agent-q run "Fix parser.ts and run vitest" --stream --sync-ui
oa-desktop agent-q run "Check git status" --headless --json

# Inspect UI-started or programmatic sessions, steer mid-turn (< 5 ms), or dump <epoch_ledger>
oa-desktop agent-q sessions
oa-desktop agent-q steer "Focus on edge-case empty arrays first" --session <id>
oa-desktop agent-q interrupt --session <id>
oa-desktop agent-q ledger --session <id>
```

### 2.3 Loopback REST + SSE Control API (`/v1/*`)

| Endpoint | Method | Description |
| :--- | :---: | :--- |
| `/v1/status` | `GET` | Live Desktop/headless PID, CWD, model, Qwen4 server snapshot, and `OaHarnessDiagnostics` |
| `/v1/models` | `GET` | Available models (`agent-q/agent-q`, local Psionic, cloud, BYOK) |
| `/v1/ui/control` | `POST` | `{ action: "select_model" \| "select_conversation" \| "set_cwd" \| "new_chat" \| "focus_window" }` |
| `/v1/agent-q/sessions` | `GET` / `POST` | List all UI + programmatic sessions or create/start a session |
| `/v1/agent-q/sessions/:id` | `GET` | Full transcript (`user` + `assistant`), tool activities, pending approvals, and `QSymbolicStateLedger` |
| `/v1/agent-q/sessions/:id/turns` | `POST` | Run a turn (`stream: false` JSON await or `stream: true` / `Accept: text/event-stream` live SSE) |
| `/v1/agent-q/sessions/:id/events` | `GET` | Live SSE tap onto any running UI or programmatic session |
| `/v1/agent-q/sessions/:id/steer` | `POST` | Mid-turn `< 5 ms` stream cancellation + steer prompt injection |
| `/v1/agent-q/sessions/:id/interrupt` | `POST` | Cancel in-flight turn |
| `/v1/agent-q/sessions/:id/ledger` | `GET` | Structured `QSymbolicStateLedger` JSON + compiled `<epoch_ledger>` XML |
| `/v1/agent-q/permissions/:id` | `POST` | Approve (`once` / `always`) or `reject` pending tool permissions |

### 2.4 OpenAI-Compatible Endpoint (`POST /v1/chat/completions`)

Any standard OpenAI SDK (`openai` in TypeScript/Python, `curl`, evaluation harnesses) can point `baseURL` at `manifest.openAiBaseUrl` and `apiKey` at `manifest.bearerToken` with `model: "agent-q"`:

- Supports both `stream: true` (`chat.completion.chunk` + `reasoning_content` + `[DONE]`) and `stream: false` (`chat.completion`).
- Executes the full Agent Q harness loop (tools, Step-0 probes, `QSymbolicStateLedger`, Class-E `<exec_call>`) and returns `x_openagents_q` metadata (`conversationId`, `sessionId`, `activities`, `ledger`, `diagnostics`, `durationMs`).

### 2.5 MCP Host Control (`POST /mcp/openagents`)

External coding harnesses (Google Antigravity, Claude Code, Cursor) connected to `manifest.mcpUrl` can invoke:

- `ListModels` (includes `agent-q/agent-q` under harness `"agent-q"`)
- `CreateSession` (`harness: "agent-q"`, `workspacePath`, `prompt`, `syncUi`)
- `SendSessionMessage` (`mode: "steer" | "queue"`)
- `WaitForSessions`, `ListSessionMessages`, `CancelSessions`
- `GetAgentQLedger` (`sessionId`)

---

## 3. Bidirectional UI <-> Programmatic Synchronization

- **Programmatic → Desktop UI (`syncUi: true`):** Emits `programmatic_prompt` over `DesktopWindowBus`. If Desktop is on the signed-out login gate, selecting a `$0` local model (`agent-q/agent-q`) automatically transitions the shell into `local_only` mode, upserts the conversation in the sidebar, renders the user prompt bubble, and streams Agent Q's live thoughts, tool executions, and markdown reply in real time.
- **Programmatic Headless (`syncUi: false`):** Isolates the session inside `backgroundThreads` on its own `conversationId` and per-session `cwd`, sharing the warm GPU-resident `psionic-qwen4-serve` sidecar without disturbing the user's active foreground chat.
- **Desktop UI → Programmatic:** Every UI `submit` and `steer` in `desktopMessageRouter.ts` registers with `AgentQControlCoordinator`, so external scripts can list, SSE-watch (`/events`), inspect `<epoch_ledger>`, or mid-turn `steer` conversations started manually in the app.

---

## 4. `/tbench` — Live Terminal-Bench Container Practice in Desktop & CLI

OpenAgents Desktop includes a built-in `/tbench` (`/tb`, `/terminal-bench`) slash command that automatically syncs the upstream Harbor Terminal-Bench catalog (`TB 4.1` and `TB 2.0` from `https://github.com/harbor-framework/terminal-bench.git`) into `~/.openagents/tbench/terminal-bench` on first use (or via `/tbench sync`), discovers any local Docker-compatible runtime (Docker Desktop, OrbStack, Rancher Desktop, `/var/run/docker.sock`, or any Colima/Lima profile), streams live container startup progress into the chat transcript, routes all Agent Q tools (`shell`, `read`, `write`, `edit`, `glob`, `grep`) inside the container, and runs the official Terminal-Bench verifier (`tests/test.sh` or separate `tests/Dockerfile`) against a clean snapshot so `/tests` and `/solution` never contaminate Agent Q's workspace:

```text
/tbench                              # List TB 4.1 & TB 2.0 tasks (auto-syncs ~/.openagents/tbench on first run)
/tbench sync                         # Sync or update ~/.openagents/tbench/terminal-bench & refresh autocomplete
/tbench fix-git                      # Load container + run Agent Q + run official verifier
/tbench random tb2                   # Pick a random TB 2.0 task and start a practice run
/tbench load db-wal-recovery         # Boot & bind container without auto-submitting prompt
/tbench verify                       # Re-run official verifier against a clean snapshot
/tbench status                       # Inspect active container, image, uptime, and last reward
/tbench reset                        # Reset active task to a fresh /app container
/tbench stop                         # Stop and remove active Terminal-Bench container
```

Custom tasks placed under `~/.openagents/tbench/tasks/<my-task>/` (`task.toml` + `instruction.md`) or pointed to via `$TBENCH_DIR` / `$TB41_TASKS_DIR` / `$TB2_TASKS_DIR` are discovered automatically alongside the managed catalog.

Programmatic CLI & HTTP equivalents:

```bash
node apps/web/public/oa-desktop.cjs agent-q tbench fix-git --stream --sync-ui
curl -H "Authorization: Bearer $TOK" "$BASE_URL/v1/agent-q/tbench/tasks?suite=tb2"
curl -H "Authorization: Bearer $TOK" "$BASE_URL/v1/agent-q/tbench/sessions"
```

---

## 5. Verification & Live Benchmark Receipts

See [`baselines/q7-programmatic-control-receipt.md`](baselines/q7-programmatic-control-receipt.md) (`evals/symbolic-grid-ood/bench-agent-q-programmatic.mjs`) and the packaged Electron E2E suites (`apps/desktop/src/main/smoke/agentQProgrammaticSmokeE2E.ts`, `OA_SMOKE_EXIT=1 OA_SMOKE_AGENT_Q=1`, and `apps/desktop/src/main/smoke/agentQTBenchSmokeE2E.ts`, `OA_SMOKE_EXIT=1 OA_SMOKE_TBENCH=1`, with optional full-UI MP4 video capture via `OA_SMOKE_TBENCH_VIDEO_PATH=/path/to/run.mp4` and `OA_SMOKE_TBENCH_TASK=<slug>`).
