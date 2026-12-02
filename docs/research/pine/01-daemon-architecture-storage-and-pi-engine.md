# 01 — Daemon Architecture, Storage, Pi Engine & Local KV-Cache Engineering

Pine (`@pmndre/pine`, MIT) is a single-process Node `>= 24` multi-agent daemon that embeds `@earendil-works/pi-coding-agent` (`^1.6.1`) directly via its SDK (`AgentSessionRuntime`), stores all operational state in one WAL-mode `node:sqlite` database (`data/pine.db`), exposes a loopback-only authenticated HTTP/SSE Control API, and layers sophisticated **prompt-prefix freezing**, **typed tool-family compression**, **`llama.cpp` KV-cache slot paging**, and **BM25 self-documentation search** over the underlying Pi loop.

---

## 1. Runtime Stack & Boot Sequence (`src/pine.ts`)

Pine runs raw TypeScript directly in development using Node 24+'s built-in type-stripping (zero bundler, erasable syntax only: no `enum`, no `namespace`, no constructor parameter properties, explicit `.ts` imports and `import type`), compiling only when publishing to npm (`npm run build` → `build/`, using `EXT` from `src/config.ts` to switch `.ts`/`.js` at runtime).

### `startPine()` Initialization Order (`src/pine.ts:64-212`)

1. **Config & pre-sandbox tool discovery:** Calls `loadConfig(opts.home)` (reading `~/.pine/pine.json`, `models.json`, `auth.json`, `.env`, and `agents/*/agent.json`), and kicks off `void findTools()` outside any sandbox so macOS system binaries (`git`, etc.) are cached once.
2. **Secret redaction & Pi isolation:** Builds `Redactor` seeded with `cfg.secrets` plus the control token (`data/http-token`, 24 random bytes base64url, mode `0o600`), then pins Pi away from any user `~/.pi` install:
   ```ts
   process.env.PI_CODING_AGENT_DIR = path.join(cfg.dataDir, "pi");
   process.env.PI_SKIP_VERSION_CHECK = "1";
   process.env.PI_TELEMETRY = "0";
   process.env.PI_OFFLINE ??= "1";
   ```
3. **Directory permissions & seeding:** Creates `cfg.home`, `cfg.dataDir` (`0o700`), and `sandbox/` (`0o700`); seeds shared prompt files (`AGENTS.md`, `TOOLS.md`, `USER.md` with `0o600`), VS Code themes (`seedThemes()`), programmable Views (`seedViews()`), and Chrome native-messaging launcher (`refreshChrome()`).
4. **Undici per-origin model timeouts (`installModelTimeouts()`, `src/pine.ts:46-53`):** Installs a global `undici` `Agent` whose `factory` attaches `headersTimeout` (`limits.modelHeadersTimeoutMs`) and `bodyTimeout` (`limits.modelStreamIdleMs`) specifically to origins in `modelOrigins`, fixing a critical Pi SDK hang where an inference stream goes silent after HTTP headers.
5. **SQLite store & cross-table secret scrubbing (`src/pine.ts:114-131`):** Opens `data/pine.db`, constructs `Bus`, `State`, `Kv`, `Notices`, `TaskStore`, `Boards`, `Approvals`, and `AgentManager`, and chains `bus.scrub` with `boards.scrub` so retroactively redacting a pasted secret scrubs `events`, `tasks`, `kv` (`undone:*`), and `board_items` simultaneously.
6. **Subsystems & retention:** Starts `AgentManager.init()`, `Router.start()`, `SourceHost.start()`, `Scheduler.start()`, initial + 6-hourly retention pruner (`eventRetentionDays`, `conversationDays`), optional `HttpServer.start()` (`127.0.0.1` loopback), non-blocking `settleModel()`, `audit(cfg)` security warnings, `pine/started` event, and `timers.started()` (firing startup schedules).
7. **Graceful shutdown (`stop()`, `src/pine.ts:199-210`):** Stops pruner → timers → sources → router → HTTP server → agents → `bus.drain()` → `db.close()`.

---

## 2. Embedding `@earendil-works/pi-coding-agent` & The 59-Check Baseline

Before building the daemon, Pine's authors wrote a 10-suite, 59-check behavioral harness (`baseline/run-all.mjs`, `baseline/RESULTS.md`) against `@earendil-works/pi-coding-agent` on a scripted mock OpenAI server (`baseline/tests/mock.mjs`).

### Measured Runtime Characteristics (`baseline/RESULTS.md`)
| Metric / Behavior | Measured Result | Architectural Consequence in Pine |
| --- | --- | --- |
| **In-process session cost** | `50` sessions created in `54 ms`, **`~8 MB` RSS total**; `50` concurrent prompts finished in 1 round-trip | Single Node process; no worker/subprocess per agent |
| **Subprocess `pi` cost** | `~120 MB` RSS idle, `~200 ms` startup | Rejected subprocess-per-agent model |
| **Multi-`cwd` / multi-`agentDir`** | Isolated per session without mutating `process.cwd()`; `3` concurrent runs → `3` concurrent requests | Multiple agents & workspaces coexist safely in `AgentManager` |
| **Long session endurance** | `300` turns with compaction grew heap by only `2.6 MB` (`1 MB` JSONL session file) | Safe for long-lived reactive sessions |
| **Tool parallelism** | `3 × sleep 1` in one assistant message finished in `1.0 s` | Model limiter (`src/limiter.ts`) lends slots per waiting call, not per run |
| **Malformed tool calls** | Broken JSON, unknown tool, double-encoded args all return readable errors to the model | Makes small/quantized local models viable without bespoke JSON repair |

### All 9 Pi SDK Gotchas Caught & Mitigated by Pine (`baseline/RESULTS.md:22-50`)
1. **`projectTrusted` defaults to `true`:** Without passing `{ projectTrusted: false }`, any `.pi/extensions/*.ts` inside an agent-writable repo executes in the daemon process on next load. Pine forces `projectTrusted: false`.
2. **Post-header silent stream hangs:** `httpIdleTimeoutMs` covers headers only; Pine installs a global `undici` `Agent` with per-origin `bodyTimeout`.
3. **`session.dispose()` leaks MCP stdio children:** Pine always tears down via `AgentSessionRuntime.dispose()` (which emits `session_shutdown`).
4. **Global `mcp.json` ignores session `agentDir`:** Pine passes a no-op `loadConfig` to Pi's MCP extension and registers per-agent MCP servers dynamically via `pi.registerMcpServer()` inside `coreExtension()`.
5. **`SessionManager.create(cwd)` ignores `agentDir`:** Pine always passes an explicit `sessionDir` under `agents/<id>/sessions/<key>/` (and `<key>~u` for untrusted runs).
6. **No default `bash` timeout:** Pine caps `event.input.timeout` inside its `tool_call` gate (`defaults.bashTimeoutSec`).
7. **`pi -p` hangs on open stdin pipe:** Spawned helpers ignore stdin when unused.
8. **`AGENTS.md` loaded once per session:** Pine detects workspace file changes and either injects tail notes (`MEMORY.md`) or calls `session.reload()` (`retakes()`).
9. **`prompt()` never throws on model error:** Pine explicitly inspects the trailing message's `stopReason` (`error` / `aborted`) and `errorMessage`.

---

## 3. Storage Architecture (`data/pine.db` & `~/.pine/` Layout)

Pine avoids dual-store drift by keeping operational state in **one WAL-mode SQLite file** (`data/pine.db`, `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;`) and conversation transcripts in Pi's append-only JSONL files under `agents/<id>/sessions/<key>/`.

### Complete SQLite Schema (`src/store.ts:7-23` + `src/boards.ts:16-28`)

```sql
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, topic TEXT NOT NULL, source TEXT NOT NULL,
  payload TEXT, cause INTEGER, hops INTEGER NOT NULL DEFAULT 0, reply TEXT, trust TEXT NOT NULL DEFAULT 'untrusted'
);
CREATE INDEX IF NOT EXISTS events_topic ON events(topic, id);
CREATE INDEX IF NOT EXISTS events_ts ON events(ts);

CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT, ts INTEGER NOT NULL, source TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL, session TEXT NOT NULL, kind TEXT NOT NULL, prompt TEXT NOT NULL,
  status TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, started INTEGER, finished INTEGER,
  result TEXT, error TEXT, event INTEGER, hops INTEGER NOT NULL DEFAULT 0, parent INTEGER, depth INTEGER NOT NULL DEFAULT 0,
  reply TEXT, meta TEXT
);
CREATE INDEX IF NOT EXISTS tasks_status ON tasks(status, id);

CREATE TABLE IF NOT EXISTS boards (
  id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, agent TEXT NOT NULL DEFAULT '', session TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, UNIQUE(scope, agent, session, name)
);
CREATE TABLE IF NOT EXISTS board_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT, board INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, data TEXT,
  state TEXT NOT NULL DEFAULT '', by TEXT NOT NULL, trust TEXT NOT NULL DEFAULT 'owner', tainted TEXT,
  holder TEXT, run INTEGER, result TEXT, after TEXT, about INTEGER, created INTEGER NOT NULL, updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS board_items_board ON board_items(board, id);
CREATE INDEX IF NOT EXISTS board_items_run ON board_items(run);
```

### Notable Store Mechanics (`src/store.ts`)
- **Single-source recursive task lifecycle:** `TaskStore.forget()`, `clear()`, `forgetAgent()`, and `take()` use SQLite `WITH RECURSIVE gone(id)` CTEs over `parent -> id` to cascade deletions cleanly while preserving persistent delegated conversations (only ephemeral `_t*` child sessions are swept on `clear()`/`take()`).
- **Retroactive secret scrubbing (`Bus.scrub(secret)`, `src/store.ts:55-61`):** If an owner accidentally pastes a bot token or API key (`>= 8` chars) into chat before Pine knows it is a secret, registering it later runs SQL `replace(..., secret, '[redacted]')` across `events.payload`, `tasks.{prompt,result,error,meta}`, `kv.value` (`undone:*`), and `board_items`.
- **State-as-events (`State.set`, `src/store.ts:165-171`):** Writing any changed value to `state/<key>` automatically publishes an event on `Bus` with `topic = "state/<key>"`, `{ value, previous }`, and `hop = Boolean(cause)`.
- **Live-only UI event topics (`persist: false`):** Streaming telemetry (`agent/<id>/delta`, `/thinking`, `/message`, `/todos`, `/steered`, `/read`, `/undone`, `/redone`) and lightweight invalidation signals (`pine/board`, `pine/settings`, `pine/automations`, `pine/skills`, `pine/conversation`) bypass SQLite disk writes while still reaching `/events/stream` SSE clients.

### `~/.pine` On-Disk Directory Layout
```text
~/.pine/
├── pine.json              # Agents, sources, routes, schedules, decisions, limits, security, ui
├── models.json            # Custom OpenAI-compatible servers & model compat flags
├── auth.json              # OAuth/subscription credentials from `pine login` (mode 0600)
├── .env                   # Secrets interpolated via ${NAME} (never exported to agents)
├── AGENTS.md / TOOLS.md / USER.md   # Shared prompt files (writable by main agent only)
├── themes/                # VS Code color themes (*.json, 13 seeded from examples/home/themes)
├── views/                 # Programmable UI views (*.ts, .pine/view.ts, tsconfig.json, AGENTS.md)
├── skills/                # Global immutable skills managed via add_skill
├── packages/              # Installed pi extensions/packages
├── agents/<id>/
│   ├── agent.json         # Agent config (model, level, tools, delegates, schedules, sources)
│   ├── workspace/         # Agent-writable workspace (AGENTS.md, SOUL.md, TOOLS.md, MEMORY.md)
│   ├── sessions/<key>/    # Pi JSONL transcripts (<key>~u for untrusted, <name>~<level> for clamped)
│   └── skills/            # Agent-scoped immutable skills
├── sandbox/<id>/          # Private sandbox HOME & TMPDIR per agent (mode 0700)
└── data/                  # Daemon-private state (mode 0700, closed to agents except data/sources/<k>)
    ├── pine.db            # WAL SQLite database
    ├── http-token         # Control API bearer token (mode 0600)
    ├── pi/                # Isolated PI_CODING_AGENT_DIR
    └── sources/           # Source-received media/attachments (read-only mount to subscribers)
```

---

## 4. Typed Tool Families (`src/catalogue.ts`) & Prompt-Prefix Stability (`steady()`)

Pine independently converged on the same KV-cache laws observed in Cursor `3.31` ([`../cursor/05-caching-and-compaction.md`](../cursor/05-caching-and-compaction.md)), tailored specifically to **both frontier cloud models and constrained-decoding local models (`llama.cpp`)**.

### 4.1 Tool Family Compression (`src/catalogue.ts:1-78`)
An agent with browser, media, and admin capabilities registers **81 individual tools** (`~21,000`–`25,000` prompt tokens if declared flat). Pine compresses them to **25 static declarations** (`~11,500` tokens):
- **14 standalone core tools (`DECLARED`):** `read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`, `delegate`, `subagent`, `todo`, `question`, `manual`, `download`, `find_tools` — plus bundled `web` MCP server tools (`DECLARED_SERVERS = ["web"]`).
- **11 typed router families (`GROUPS`):** `pine_list`, `pine_sources`, `pine_schedules`, `pine_mcp`, `pine_skills`, `pine_extensions`, `pine_agents`, `pine_settings`, `pine_board`, `pine_other`, `pine_conversations` (plus one family per non-core MCP server).
- **Why typed family schemas beat untyped dynamic callers on local models:** Each family declares `action` (enum) plus **every member tool's typed parameters and enums** so `llama.cpp` grammar-constrained decoding cannot hallucinate keys. Pine measured **0/74 schema-rejected calls** with typed families vs. **~10% failure rate** behind a generic untyped `call_tool(name, json)` wrapper (`src/catalogue.ts:11-13`).
- **Why `pine_list` is split from mutating families:** When list actions lived inside mutating families, models sent *"add X and show list"* as two calls to the same tool across **two separate turns** ~50% of the time; separating `pine_list` (which accepts multiple list names in `what`) restores single-turn parallel calling (`src/catalogue.ts:39-43`).
- **Forgiving normalization + progressive help (`ease()`, `fit()`, `helpOf()`):** Automatically repairs minor local-model slips (case/spaces in names, stringified numbers/arrays, `path` instead of `dir`, wrong-family action routing) and returns the action's full documentation **only** on invalid calls so verbose docs stay out of the prompt prefix.
- **Zero security bypass:** `classify()` treats router families as `look`, while the nested `ctx.executeTool()` invocation re-enters `coreExtension()`'s `tool_call` gate under the real underlying tool name.

### 4.2 Frozen Prefix Invariants (`steady()` in `src/agents.ts`, `docs/dev/agents.md:23-37`)
| Request Component | Prefix-Preservation Rule |
| --- | --- |
| **Tools** | Fixed canonical order (`shortDeclarations`), fixed wording, zero runtime state (no agent/source lists in descriptions). **Sub-agents receive the exact same tool declarations** (calling forbidden ones returns `NOT_A_SUBAGENTS`) so they inherit the hot KV prefix! |
| **System Prompt** | `SHORT_PROMPT` only — identical across conversations and restarts. |
| **Instruction Files (`AGENTS.md`, `SOUL.md`, `TOOLS.md`, `MEMORY.md`)** | Frozen into turn-0 `<instructions>` (`kv` key `prefix:<agent>:<key>`). Appended `MEMORY.md` lines emit once in a tail note (`"New in your MEMORY.md since this conversation began"`); full `MEMORY.md` rewrites `<= 8,000` chars (`REWRITTEN_IN_NOTE`) also go in the tail note. Only deleted/modified rule lines or larger rewrites trigger `retakes()` (re-reading instructions once while keeping tools + system prompt cached). |
| **Dynamic Context** | `contextNote()` prepended to the newest user message **only** when something other than wall-clock time changed. |

---

## 5. `SlotBook`: `llama.cpp` Slot Pinning, Pre-Warming & Disk Slot Paging (`src/slots.ts`)

Left to itself, `llama-server` assigns incoming requests to whichever KV-cache slot matches the longest prefix. Because every conversation of the same agent shares the exact same tools + instructions prefix, a new chat or sub-agent routinely **evicts the owner's active long conversation** (`src/slots.ts:3-12`).

Pine solves this explicitly with `SlotBook` (`src/slots.ts:48-261`), keyed by `"origin|model"`:

1. **Deterministic slot affinity (`takeFrom()`, lines 83–107):** Passes explicit `id_slot` on requests using strict priority:
   1. `mine` — the slot already holding `"agent:conversation"`.
   2. `warm` — a slot pre-filled in the background with `WARM` (`"~warm"`) matching this agent's prefix.
   3. `empty` — an unused slot.
   4. `cheapest` — the non-busy slot holding the fewest tokens (tie-breaking on oldest `at`), never stealing a busy slot.
2. **External client reconciliation (`lookAtSlots()` → `seen()`, lines 190–206):** Polls `GET /slots` (at most every 2s when `/props` reports the model loaded), marks slots occupied by other clients as `OTHER` (`"~other"`), detects silent server restarts (when a slot expected to hold a long chat reports `0` cached tokens → `lost()`), and binds unslotted startup requests (`loose`) within `max(64, 3%)` token tolerance.
3. **Background idle slot pre-warming (`warm()`, `toFill()`):** After `limits.warmAfterMs` of server quiet (`quiet(server)`), pre-fills empty or stale `WARM` slots with the last agent's `tools + instructions` prefix (throttling tool-change refills to `old = 600,000 ms` so two chats with different tools don't thrash).
4. **Disk KV-cache paging (`pageFor()` / `pageOf()` / `restored()`, lines 209–240):** Before evicting a conversation holding `>= 2,048` tokens, Pine saves its slot via `POST /slots/<n>?action=save` into rotating fixed-name page files (`pine-<server-hash>-<n>.bin`) and restores it via `?action=restore` when the conversation returns (skipping `WARM`, `OTHER`, and sub-agents, and caching server-side `501` / missing `--slot-save-path` so it never retries). Goal judges (`src/goals.ts`) reserve their own dedicated slot.

---

## 6. Self-Documenting BM25 Manual (`src/manual.ts`) & Control API (`src/http.ts`)

### 6.1 `manual` Tool: Zero-Bloat Documentation (`src/manual.ts`)
Rather than stuffing ~200 KB of Pine manuals into system prompts, `src/manual.ts` chunks `docs/references/*.md` into `section` parts (per heading) and `row` parts (per table row documenting a config key, tool, or command), indexed with **4-field BM25** (title, heading path, inline code terms, body text):
- **`150+` curated synonym groups (`SYNONYMS`, lines 36–195)** at half weight bridging everyday user/model vocabulary (`"cron job"`, `"yolo"`, `"kanban"`, `"overlord/swarm"`, `"rollback"`, `"tailnet"`) to Pine's exact nouns (`schedule`, `bypass`, `board`, `swarm`, `undo`, `vpn`).
- **Phrase rewrites (`PHRASES`, lines 201–206)** rescuing stopword-stripped queries like `"getting started"` → `"onboarding"` before stopword removal.
- **Coverage penalty:** Parts matching only a fraction of query terms scale linearly by matched-term share.
- **Live installation boost (`boost`):** Parts matching actually-installed source types outrank generic manual examples.
- The Desktop app's **Manual tab** (`desktop/src/Manual.tsx`) renders the exact same index via `GET /manual`.

### 6.2 Control API Surface (`src/http.ts` & `src/owner.ts`)
All UI clients (Electron Desktop, TUI, Web Client, iOS/Android Remote, CLI) are strictly clients of `127.0.0.1` (`Rule 10`):
- **Unauthenticated endpoints:** `GET /health`, `POST /hook/<name>` (webhook event sources), `POST /open/<word>` (sandboxed link opener via random conversation token, refusing `Origin` headers).
- **Bearer-authenticated owner endpoints (`Authorization: Bearer <token>`):**
  - **System & observability:** `GET /status`, `GET /events`, `GET /events/stream?topic=#` (SSE), `POST /events`, `GET /state`, `POST /state`, `GET /notices`, `POST /notices/<id>`, `GET /manual`, `GET /themes`, `GET /views`, `GET /chrome`.
  - **Agents, tasks & orchestration:** `GET/POST /agents`, `/agents/<id>/*` (messages, steer, cancel, undo, redo, branch, worktree, files, diffs, terminal notices, browser viewport/embedded, goal, swarm), `GET /tasks`, `GET /boards`, `GET /worktrees`, `GET /approvals`.
  - **Configuration & assets:** `GET/POST /models`, `/models/refresh`, `GET/POST /mcp`, `/mcp/refresh`, `GET /sources`, `POST /subscribe`, `POST /unsubscribe`, `GET/POST /ui/tabs`, `POST /images/fetch`, `POST /home/write`, `GET /home/media`, `GET /media/tool/<id>`.
- **Single-path validation (`src/owner.ts`):** Owner UI actions invoke the exact same check-and-apply functions used by the main agent's setup tools (`src/tools.ts`, `src/admin.ts`), skipping only the approval prompt because the bearer token proves owner authority.
