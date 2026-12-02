# 06 — OpenDesktop Clean-Room Prototype (`~/work/opendesktop`) Audit

This document summarizes and audits everything built in **`/Users/christopherdavid/work/opendesktop`** during the **2026-12-01** OpenAgents Desktop build session, including its origin transcripts, full codebase inventory, `@openagentsinc/sdk` design, Electron/React implementation, and an honest accounting of what is real vs. mocked.

---

## 1. Provenance & Session Timeline

The prototype was built inside **OpenAgents Desktop** (stored in `~/.config/openagents/opencode.db`, NOT Antigravity):

- **Primary Build Conversation:**
  - **OpenAgents Conversation ID:** `5682732c-2730-4995-bb41-88797e5a06bb`
  - **OpenCode Session ID:** `ses_dcd248d45ffe3J22lqNjxHiXRr` (slug: `jolly-otter`, DB title: `OpenAgents 5682732c-273`)
  - **Window:** `2026-12-01 12:26:12` → `2026-12-01 16:27:26` CST (`14` user turns, `452,591` input / `117,017` output / `4,810,441` cache-read tokens, Gemini 4 Neon, `idle_outcome: succeeded`)
  - **Sidebar quirk:** Turn 1 was `"say something controverssial"`, so its sidebar label does not mention OpenDesktop or Claude 2.
- **Concurrent Claude Desktop Inspection Session:**
  - **OpenAgents Conversation ID:** `0401224a-bd85-493b-965e-019dbeaa150d` (`ses_dcc4af752ffeNIIOC5jP6CmiWx`, `2026-12-01 16:23:51` → `16:27:08` CST)
  - Unpacked `/Applications/Claude.app/Contents/Resources/app.asar` into `/tmp/claude-app-extract`, inspected `package.json`, `launcher.js`, `bundled-skills`, `frame/`, `ion-dist.asar`, and began mapping IPC/workers.

### Milestone Progression in `ses_dcd248d45ffe3J22lqNjxHiXRr`

| Time (CST) | Stage | What Happened |
| --- | --- | --- |
| `12:26–12:29` | Origin ("Claude 2 Electric Boogaloo") | User asked to reverse-engineer `/Applications/Claude.app` and joked about a pixel-perfect clone called *"Claude 2 Electric Boogaloo"* with renamed proprietary fonts (*"OpenAnthropic SuperClaude Sans"*); agent drew the clean-room IP boundary (analyze structure/metrics, never copy copyrighted fonts/assets). |
| `13:31–13:34` | Clean-room pivot | User pivoted to a clean-room Electron recreation in a standalone repo named **`opendesktop`** consuming OpenAgents infrastructure via a new **`@openagentsinc/sdk`**. |
| `13:35–16:11` | **Milestone 1** | Scaffolded monorepo (`packages/openagents-sdk` + `apps/desktop`), initial `@openagentsinc/sdk` + `MockTransport` + `HttpTransport`, Electron 35 shell, React 19 UI, Quick Launch overlay, initial launch. |
| `16:11–16:16` | **Milestone 2** | Renamed SDK to **`@openagentsinc/sdk`**, added workspace file browser (`WorkspacePane`), Git status pill, MCP Servers modal (`McpModal`), Project creation modal (`ProjectModal`), and live artifact preview. |
| `16:16–16:19` | **Milestone 3** | Added `localStorage` persistence to `MockTransport`, `client.threads.exportMarkdown()` + native save dialog (`dialog:save-markdown`), and keyboard-first Command Palette (`Cmd+K`). |
| `16:19–16:22` | **Milestone 4** | Added collapsible bottom `TerminalPane` (`Cmd+J`, backed by `workspace:exec`), live unstaged Git diff viewer (`workspace:git-diff` → Unified Diff Artifact), and message hover actions. |
| `16:22–16:27` | **Full Parity Pass** | Added macOS menu bar tray icon, `window-state.json` persistence, multi-window (`Cmd+Shift+N`), native `webContents.findInPage` (`Cmd+F` + `FindBar`), `dialog:save-file` for artifacts, image paste/drag-and-drop/lightbox, Edit & Resend + Regenerate (`client.threads.truncate`), Extended Thinking toggle + 4 Response Styles, multi-artifact version switcher, and 4-tab `SettingsModal`. |

> [!WARNING]
> **Git status on disk (`2026-12-02`):** `git init` was run on branch `main` inside `/Users/christopherdavid/work/opendesktop`, but **zero commits have been made yet**—all `39` source files (`7,491` LOC) are currently untracked on disk.

---

## 2. Complete Codebase Inventory (`7,491` Source LOC)

NPM workspaces monorepo (`package.json`: `"name": "opendesktop"`, `"version": "0.1.0"`):

| Package / Directory | Files | Source LOC | Tech Stack & Key Files |
| --- | --: | --: | --- |
| Root configs & docs | 4 | `80` | `README.md` (`41`), `package.json` (`18`), `tsconfig.base.json` (`13`), `.gitignore` (`8`) |
| **`packages/openagents-sdk/`** (`@openagentsinc/sdk`) | 9 | `1,528` | Zero-dep TypeScript 5.8 ESM: `types.ts` (`188`), `transport.ts` (`36`), `client.ts` (`124`), `http-transport.ts` (`230`), `mock-transport.ts` (`768`), `sdk.test.ts` (`149`), `index.ts` (`31`) |
| **`apps/desktop/electron/`** | 2 | `645` | Electron `35.0.0`: `main.ts` (`545`), `preload.ts` (`100`) |
| **`apps/desktop/src/`** (`@opendesktop/desktop`) | 18 | `5,141` | React `19.0.0` + Vite `6.2.0`: `App.tsx` (`853`), `quick.tsx` (`95`), `styles/app.css` (`1,750`), `ChatView.tsx` (`398`), `Composer.tsx` (`316`), `SettingsModal.tsx` (`283`), `McpModal.tsx` (`197`), `Sidebar.tsx` (`187`), `TerminalPane.tsx` (`146`), `ArtifactPane.tsx` (`143`), `Markdown.tsx` (`138`), `Icons.tsx` (`132`), `CommandPalette.tsx` (`115`), `ProjectModal.tsx` (`106`), `WorkspacePane.tsx` (`95`), `FindBar.tsx` (`82`), `env.d.ts` (`65`), `main.tsx` (`10`) |
| `apps/desktop/` configs & HTML | 6 | `97` | `package.json`, `vite.config.ts`, `index.html`, `quick.html`, `tsconfig*.json` |
| **Total** | **39** | **`7,491`** | Builds cleanly (`tsc` + `vite build`); `node --test dist/sdk.test.js` (`2/2` passing) |

---

## 3. `@openagentsinc/sdk` Architecture (`packages/openagents-sdk/`)

The cleanest architectural artifact in `~/work/opendesktop` is its framework-agnostic TypeScript SDK (`packages/openagents-sdk/src/`):

### 3.1 Core Data Model (`types.ts`)
- **Modes & Styles:** `AgentMode = "chat" | "code"`, `ResponseStyle = "normal" | "concise" | "explanatory" | "formal"`.
- **Structured Content Blocks (`ContentBlock`):**
  - `TextBlock` (`{ type: "text", id, text }`)
  - `ThinkingBlock` (`{ type: "thinking", id, text, durationMs?, done? }`)
  - `ToolUseBlock` (`{ type: "tool_use", id, toolName, input, status: "running" | "succeeded" | "failed", output?, durationMs? }`)
  - `ArtifactBlock` (`{ type: "artifact", id, title, kind: "code" | "html" | "markdown" | "diff", language?, filePath?, additions?, deletions?, content }`)
- **Domain Entities:** `Thread`, `ThreadSummary`, `Message` (with `attachments?: Attachment[]` and `status: "streaming" | "done" | "error" | "aborted"`), `Project` (`name`, `description`, `instructions`, `color`), `Environment` (`local | remote | container`), `McpServer` (`stdio | sse`, `tools[]`, `status`), `ModelInfo` (`supportsThinking`, `supportsCodingAgent`, `contextWindow`).
- **Turn Streaming:** `sendMessage(input: SendMessageInput): AsyncGenerator<StreamEvent>` yielding `turn_started`, `block_start`, `block_delta`, `block_update`, `turn_completed`, etc.

### 3.2 `OpenAgentsClient` & Dual Transports
- **`OpenAgentsClient` namespaces:** `health()`, `models.list()`, `projects.{list, create}`, `environments.list()`, `mcp.{list, add, toggle, remove}`, `threads.{list, get, create, update, truncate, delete, exportMarkdown}`, `turns.send()`.
- **`MockTransport` (`768` LOC):** Local offline demo engine with optional `{ storage, storageKey }` persistence (`localStorage`), generating realistic streamed `thinking`, `tool_use`, `artifact` (code/HTML/diff), and `text` blocks honoring `thinkingEnabled` and `style`.
- **`HttpTransport` (`230` LOC):** Connects to any OpenAgents-compatible HTTP + SSE server with Bearer auth (`Authorization: Bearer <token>`), mapping directly to REST endpoints:
  - `GET /api/health`
  - `GET /api/models`, `GET /api/projects`, `POST /api/projects`, `GET /api/environments`
  - `GET /api/mcp/servers`, `POST /api/mcp/servers`, `PATCH /api/mcp/servers/:id`, `DELETE /api/mcp/servers/:id`
  - `GET /api/threads`, `GET /api/threads/:id`, `POST /api/threads`, `PATCH /api/threads/:id`, `POST /api/threads/:id/truncate`, `DELETE /api/threads/:id`
  - `POST /api/threads/:id/turns` → `text/event-stream` SSE (`data: <StreamEvent JSON>\n\n`, terminated by `data: [DONE]`).
- **Unit Tests (`sdk.test.ts`):** `2/2` tests covering `MockTransport` persistence/rehydration, `exportMarkdown`, `truncate`, `thinkingEnabled: false`, and `HttpTransport` Bearer auth + SSE chunk decoding.

---

## 4. Electron Shell & UI (`apps/desktop/`)

### 4.1 Electron Main & Preload (`electron/main.ts` + `electron/preload.ts`)
- **Windows:**
  - Main window (`1240×820`, `titleBarStyle: "hiddenInset"`, persisted in `userData/window-state.json`, supports `File → New Window` `Cmd+Shift+N`).
  - Floating Quick Launch overlay (`640×148`, transparent frameless, bound to `globalShortcut.register("CommandOrControl+Shift+Space")`).
  - macOS Menu Bar Tray icon (Show OpenDesktop, Quick Launch, New Chat, Quit).
- **17 `ipcMain` handlers exposed via `window.openDesktop`:**
  - App & shell: `app:versions`, `shell:open-external`
  - Dialogs: `dialog:pick-directory`, `dialog:save-markdown`, `dialog:save-file`
  - Find-in-page: `find:start`, `find:stop` (wired to Electron `webContents.findInPage` + `find:result` event)
  - Quick Launch: `quick:toggle`, `quick:submit`, `quick:hide`
  - Local Workspace (real host execution): `workspace:git-status`, `workspace:git-diff`, `workspace:list-files`, `workspace:read-file`, `workspace:exec`
  - MCP config file persistence: `mcp:load-config`, `mcp:save-config`
- **7 Main→Renderer push events:** `menu:new-chat`, `menu:toggle-sidebar`, `menu:open-settings`, `menu:find`, `find:result`, `quick:incoming-prompt`, `quick:focus`.

### 4.2 React 19 UI & Theme Tokens (`src/styles/app.css`)
- **Theme:** Warm Light (`--bg-app: #faf9f5`, `--bg-sidebar: #f3f1ea`, `--bg-user-bubble: #efeae0`, `--accent: #c45d3b`) and Warm Charcoal Dark (`--bg-app: #1c1b19`, `--bg-sidebar: #161513`, `--bg-surface: #252421`, `--accent: #d97757`), using system/open fonts (`-apple-system`, `Inter`, `Iowan Old Style`, `SF Mono`)—zero proprietary Anthropic font files.
- **13 React Components:** `Sidebar` (`264px` width, pinned/recents, projects, search), `ChatView` (message list, thinking disclosures, tool cards, hover edit/regenerate, image lightbox), `Composer` (image paste/drop, Think pill, style selector, model picker, workspace picker), `ArtifactPane` (Preview/Diff/Raw toggle, version switcher `v1..vN`, Copy, Save to disk), `TerminalPane` (collapsible bottom drawer, command history, quick `git status` / `npm test`), `WorkspacePane` (directory browser opening files into ArtifactPane), `CommandPalette` (`Cmd+K`), `FindBar` (`Cmd+F` live `active/total`), `McpModal`, `ProjectModal`, `SettingsModal` (4 tabs: General, OpenAgents SDK, Shortcuts, About), `Markdown`, `Icons`.

---

## 5. Honest Reality Check: What's Real vs. What's Mocked or Missing

| Capability | Status in `~/work/opendesktop` | Gap vs. Real Claude Desktop (`18.19841.1`) & Canonical OpenAgents |
| --- | --- | --- |
| Window chrome, Tray, Quick Launch, `window-state.json`, Multi-window, `findInPage` | **Real Electron IPC** | Uses Electron `35` (vs `45.4.1`), no `opacity: 0` anti-flash gate, no V8 `.jsc` compile-cache, no native `sidebarGlass` vibrancy, FindBar is in-DOM React instead of transparent child `WebContentsView` |
| Local Git status/diff, file listing/reading, save dialogs | **Real host Node/Git calls** | Runs directly in main process instead of isolated `file-index-worker` |
| Integrated Terminal (`TerminalPane.tsx`) | **One-shot `workspace:exec`** (`child_process`) | Not an interactive PTY (`node-pty` + `ptyHostWorker`); cannot run interactive TUIs, colored ANSI streams, or Ctrl+C sessions |
| AI Turns / Streaming / Models / Coding Agent | **Defaults to `MockTransport`** | `HttpTransport` expects `/api/threads/:id/turns` SSE—**not yet wired** to OpenAgents' real `@opencode/sdk/effect` / Convex / `/api/v1/inference` backend |
| MCP Servers (`McpModal.tsx`) | **JSON file save only** (`mcp:save-config`) | Does **not** actually spawn stdio/SSE MCP servers or invoke real MCP tools (no `nodeHost` / `directMcpHost`) |
| Preload & Artifact Security | **Single monolithic `preload.ts`** (`window.openDesktop`) | Every view shares full `workspace:exec` authority; HTML artifacts lack `lol-html` WASM rewriter / `claude-mcp-app://` / tiered preload sandboxing |
| Cowork VM, Computer Use, iOS Sim, `.dxt` Extensions | **Not implemented** | Zero VM, Computer Use, Simulator, or Extension runtime |
| Git & Repo Hygiene | **Uncommitted** | `0` commits in `~/work/opendesktop`; separate from canonical `openagents` `apps/desktop/` + `web/` (`@effect/ui`) workspace |
