# Ten Architectural Insights Both Claude and ChatGPT Converged On

> *Notes from inspecting late-2026 builds of Claude Desktop (`v18.57950.1`), Claude Code (`v2.1.352`), ChatGPT / Codex Desktop (`v26.1215.41732`), and the open-source `openai/codex` Rust workspace.*

When two competing engineering teams with zero shared code—and wildly different tech stacks—quietly arrive at the **exact same ten architectural decisions**, you are no longer looking at company style. You are looking at the underlying physics of building fast, safe, production AI software.

On paper, Anthropic and OpenAI could hardly have built more different stacks:
- **Anthropic** leaned into **stock Electron 45**, **TypeScript**, and ahead-of-time compiled **Bun** (`claude`), pairing a consumer/enterprise workspace with a local Linux micro-VM (`Cowork`).
- **OpenAI** built a **2.68-million-line Rust** engine (`codex-rs`), maintained a custom **Chromium 159 C++ fork (`Owl`)**, and fused its coding workbench (`com.openai.codex`) with native Swift/Metal macOS companions (`Spot.app` and `Skydive.app`).

Yet beneath those surface differences, both teams ran into the exact same walls—runaway API bills, sluggish Electron cold starts, UI jank during tool bursts, prompt-injected iframes, and context-window stalls—and solved ten of them in remarkably similar ways. Here is what any developer building with LLMs or desktop web tech can steal from how they work under the hood.

---

## 1. Treat the Prompt Prefix Like an Append-Only Ledger

When you build your first AI agent, it feels natural to regenerate the system prompt whenever something changes. Did the user `cd` into a subfolder? Update the system prompt. Toggle "plan mode" on? Edit the system prompt. Connect a new MCP server with 30 tools? Splice them alphabetically into the `tools` array.

At production scale, **every one of those edits is an expensive disaster**. Modern LLM serving relies heavily on prefix KV-caching: as long as the first 100,000 tokens of a conversation are *byte-for-byte identical* to the previous turn, the model skips recomputing them, cutting latency and input cost by up to 80–90%. Changing a single character near the top of the prompt invalidates every token that comes after it.

Both teams redesigned their harnesses around one strict rule: **the top of the prompt is frozen at turn zero**.
- **Claude Code** splits instructions across an explicit boundary marker (`__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__`) and keeps built-in tools in a fixed, contiguous block separate from external tools so adding a plugin never shifts earlier bytes. It even saves the exact rendered prompt bytes to the session log so `--resume` replays a 100% cache-compatible prefix.
- **Codex** models dynamic state (permissions, working directory, active terminals, skills) as state machines (`WorldStateSection`) that emit their baseline *once* at the start of a window and append any mid-session changes as small delta notes at the **tail** of the chat.

Both also stopped stuffing hundreds of third-party MCP tool schemas into the prompt upfront. Instead, extra tools stay hidden behind a lightweight **tool-search** meta-tool (`ToolSearch` in Claude Code; BM25 `tool_search` in Codex) and load on demand.

**The takeaway:** Never mutate `system` or re-sort `tools[]` mid-conversation. Freeze your prefix, append state changes at the tail, and lazy-load rare tool schemas.

---

## 2. Stop Playing Twenty Questions—Let the Model Write a Tiny Script

Watch a reasoning model do a multi-step investigation with traditional tool calling and you will notice an awkward rhythm: *think -> read file A -> think -> read file B -> think -> grep for X -> think -> summarize*. Because frontier models spend thousands of hidden reasoning tokens on *every* turn, ten trivial lookups mean paying the reasoning latency and token tax ten separate times—while dumping intermediate JSON clutter permanently into the chat history.

Both teams converged on **"Code Mode"** (often called Programmatic Tool Calling): instead of calling one tool per turn, the model writes a short `async` JavaScript snippet that calls multiple tools in loops or `Promise.all`, filters the output in code, and returns only the final distilled result to the model's context window.

- **Claude Desktop** ships a tiny **`1.53 MB` Rust + QuickJS binary** (`Helpers/alt-tool-runner`, alongside Claude Code's `REPL` tool) locked inside a no-network macOS Seatbelt sandbox with a `256 MiB` memory ceiling and automatic unsettled-Promise deadlock detection.
- **ChatGPT / Codex** ships **`codex-code-mode-host`**, an out-of-process V8 isolate (`v8_enable_sandbox`, stripped of `WebAssembly`, `SharedArrayBuffer`, and I/O) where the model calls TypeScript-typed `await tools.<name>(args)` functions—including a `CodeModeOnly` mode where the model's entire visible tool belt shrinks to just `exec` and `wait`.

Crucially, neither sandbox bypasses safety: whenever the guest JS script invokes a tool, it yields over a pipe back to the host, running the exact same permission prompts and enterprise hooks as a normal tool call (Claude's runner even automatically falls back out of batch mode if an admin policy hook needs to inspect individual calls).

**The takeaway:** Give agents a tiny, network-isolated JS sandbox to compose read/search tools in a single turn, while routing every inner tool call back through your normal permission gate.

---

## 3. Goodbye Monaco: Fast Diff Review Beat the Embedded IDE

For nearly a decade, there was an unspoken law in developer desktop apps: if your app shows code, you bundle Microsoft's **Monaco** editor (the engine inside VS Code). The catch is that Monaco weighs `15+ MB`, spins up heavy language workers, and struggles when you try to mount 25 separate inline diff blocks inside a scrolling chat thread.

If you unpack the December 2026 builds of both Claude Desktop (`v18.57950.1`) and ChatGPT / Codex Desktop (`v26.1215.41732`), **Monaco is completely gone from both**.

Even more remarkably, both teams independently landed on the **exact same replacement**: **`@pierre/diffs` paired with Shiki syntax highlighting** (plus a lightweight, Monaco-free 7-language LSP client in ChatGPT/Codex for jump-to-definition hovers).

Why? Because how developers interact with code inside an agent app fundamentally changed. You rarely sit inside an agent chat typing 300 lines by hand—you spend 90% of your time **scanning, reviewing, and commenting on diffs** across a dozen files, and when you *do* want to edit deeply, you click "Open in Cursor / Zed / VS Code / Xcode" (ChatGPT Desktop ships 29 one-click IDE handoff targets). Dropping Monaco made diff rendering virtually instantaneous and slashed renderer memory usage.

**The takeaway:** Optimize agent UIs for high-density diff reading (`@pierre/diffs` + Shiki), not full-blown text editing, and make jumping out to the user's real editor effortless.

---

## 4. Cheat Cold Start Before the Window Even Exists

Electron has a reputation for sluggish startups—a bouncing dock icon followed by an empty white rectangle while Node and Chromium parse megabytes of bundled JavaScript. Both Claude and ChatGPT feel nearly native on launch because neither app actually parses raw JS on the critical path anymore.

- **Claude Desktop** precompiles **`18.36 MB` of ARM64 V8 bytecode snapshots (`.jsc`)** across its boot and launch chunks, hooking Node's module loader in a 6 KB `launcher.js` shim *before* `app.whenReady()`. On the frontend (`ion-dist.asar`, `8,183` chunks), its build pipeline enforces **zero circular chunk dependencies (`multiChunkSccs: 0` in `scc.json`)** so the module graph never stalls on cascading import cycles.
- **ChatGPT Desktop (`Owl`)** precompiles `49` main/worker bundles into `.owl-cjs-cache` V8 `CachedData` blobs (verified by dual SHA-256 hashes in C++) and splits its `29 MB` host `app.asar` from its `448 MB` `webview.asar`, serving UI assets straight from C++ (`protocol.handleWithAssets`) without hopping through the Node main thread at all.
- **Both apps** flip on Electron's FuseV1 hardening bits (`RunAsNode` disabled, CLI `--inspect` disabled, ASAR SHA-256 integrity verified at launch) and spawn their `BrowserWindow` hidden (`opacity: 0`) painted to the exact dark/light theme background, revealing the window atomically on first paint so you never see a white flash.

**The takeaway:** Precompile V8 bytecode caches, eliminate circular bundle imports, lock down Electron fuses, and never show a window before its first themed frame commits.

---

## 5. Keep the UI Thread Sacred—Everything Real Lives in Workers

Nothing makes a desktop app feel broken faster than typing into a prompt box and watching your letters lag by 200ms because an agent is indexing a monorepo or streaming 80-column terminal output in the background.

Both apps treat Electron's main process and primary UI thread as **pure traffic cops**, pushing every I/O-heavy or CPU-heavy job into isolated worker processes:
- **Claude Desktop** offloads its `Code` tab across **5 dedicated Node utility workers** (`ptyHostWorker`, `fileIndexWorker`, `transcriptSearchWorker`, `shellPathWorker`, and an iOS Simulator gRPC worker) alongside **23 browser Web Workers** for markdown, diffs, and syntax highlighting.
- **ChatGPT / Codex Desktop** runs its Rust `codex app-server` daemon supervisor inside a dedicated Electron **`utilityProcess`** (`app-server-host.js`, built on `Effect`) and hands **direct `MessagePort` channels** straight to the renderer window—meaning high-frequency streaming deltas flow directly between the daemon worker and the UI tab without bouncing through the Electron main process at all.

**The takeaway:** Never run PTYs, `git`, file search, or SQLite writes on the Electron main or renderer thread—and use transferred `MessagePort`s so live agent streams bypass the main process completely.

---

## 6. Zero-Trust Sandboxes for Inline Agent UIs ("Zero Preload" + `SIGKILL`)

Modern agents don't just output markdown anymore—they render live interactive HTML charts, React/SVG artifacts, and third-party **MCP Apps** right inside the conversation. That creates a terrifying security surface: if an agent summarizes an untrusted webpage or GitHub issue containing a hidden prompt injection, malicious HTML/JS inside an inline widget could try to read local files, exfiltrate data over `fetch()`, or draw a fake password box.

A plain `<iframe sandbox="allow-scripts">` is surprisingly easy to get wrong if it shares origins, preloads, or broad `postMessage` listeners with the host app. Both teams built multi-layer containment rings instead:
- **Custom `'null'`-origin schemes & narrow bridges:** ChatGPT isolates widgets on `codex-sandbox://` over typed `Skybridge` `MessagePort` channels; Claude serves Artifacts through a Rust `lol-html` WASM rewriter (`cowork-artifact://`) that injects per-render cryptographic CSP nonces, and poisons its "Share" button (`[data-share-edit]`) the instant an artifact mounts `<input type="password">` or API-key fields so users aren't tricked into publishing secrets.
- **Zero-preload + OS `SIGKILL` watchdogs:** In `v18.57950.1`, Claude Desktop deleted its MCP App preload script altogether (`mcpAppView.js`) so untrusted MCP widgets run inside a **3-layer nested `'null'`-origin iframe ring with zero preload globals**, `Connection-Allowlist: ()` blocking network egress, a `256 KiB` plain-string RPC cap, and a host-level watchdog that immediately **`SIGKILL`s the renderer OS process** if a guest widget attempts a second navigation or receives more than 4 keystrokes without an explicit user click.

**The takeaway:** Assume any agent-rendered HTML or third-party MCP widget will eventually be prompt-injected. Give guest frames zero preload privileges, `'null'` origins, `connect-src 'none'`, bounded string-only `MessageChannel`s, and hard process-kill tripwires.

---

## 7. Compact Context *While the User Is Getting Coffee*, Not at 95% Full

Every long coding session eventually hits the context-window ceiling. Early agents handled this the naive way: wait until the prompt is 95% full, freeze the UI with a `"Compacting conversation..."` spinner for 25 seconds, and summarize everything synchronously right when the developer is trying to ship. Worse, if you leave a massive 200K-token session idle for an hour and come back, your provider's prompt cache has expired—meaning that first summarization call has to re-prefill all 200K tokens at full uncached price.

Both teams turned compaction into a **background, cache-aware lifecycle**:
- **Speculative background compaction:** Codex runs `AsyncCompactionState` in the background *before* you hit the wall, tagging the summary with a `history_version` counter so it swaps in with zero perceived wait time as long as the chat hasn't branched (and retains the newest `64,000` tokens plus critical tool outputs verbatim via `ResponsesCompactionV2`). Claude Code similarly added `precomputeCompactionEnabled`.
- **Beat-the-TTL idle compaction:** Claude Code (`v2.1.299+`) runs a **54-minute idle timer** on large sessions. Because Anthropic's prompt cache expires at 60 minutes, compacting quietly at minute 54 reads the 200K-token history while it is **still warm in cache**—saving both money and a cold stall when you sit back down from lunch.

**The takeaway:** Pre-compute context summaries speculatively in the background, and compact idle heavy sessions *just before* your provider's KV-cache TTL expires.

---

## 8. Treat Persistent Memory Like a Curated Index, Not a Junk Drawer

Early "agent memory" systems threw every past conversation chunk into a vector database and stuffed the top-5 cosine-similarity hits into every prompt. In practice, developers hated it: stale architectural facts from three refactors ago kept haunting new sessions, and nobody could tell *why* the agent suddenly insisted on using a deleted helper.

Both Claude and ChatGPT converged on **bounded, two-phase memory**:
1. **Phase 1 — A strict, inspectable index:** Claude Code pairs project instructions (`CLAUDE.md` / `AGENTS.md`) with a local `memdir` whose entrypoint (`MEMORY.md`) is hard-capped at **200 lines / `25 KB`** and linted on write (`memdir_write_lint`), loading detailed topic files only in a second step when relevant. Codex isolates `memories` into its own dedicated SQLite migration track alongside `AGENTS.md`.
2. **Phase 2 — Asynchronous "sleep" consolidation:** Rather than asking the model to tidy its own notes mid-task, both run background consolidation *after* work finishes—Claude Code's **`autoDream` (`DreamTask`)** and ChatGPT Desktop's **`Skysight`** consolidator scan completed trajectories to merge duplicates, prune contradicted notes, and even propose turning repeated manual workflows into reusable skills or scheduled automations.

**The takeaway:** Cap always-loaded memory to a tiny, human-editable index, and run memory cleanup/skill extraction asynchronously after the session is idle.

---

## 9. Sign Plugins Like OS Binaries—and Broker Secrets Outside the Sandbox

Once agents gained skills, hooks, and local MCP servers, "extensibility" quickly started looking like npm circa 2016: unverified zip files, plaintext API keys in `.env` configs, and shell scripts with full access to `~/.ssh`.

Both platforms locked down their extension ecosystems using classic operating-system supply-chain patterns:
- **Cryptographic bundle verification:** ChatGPT Desktop verifies detached **`RSA-SHA256` `receipt.json` archive signatures** plus inner per-file SHA-256 `integrity.json` manifests across bundled plugins (downloading updates with bounded `<= 8` concurrency caps). Claude Desktop verifies **PKCS#7 `MCPB_SIG_V1` signatures** on `.mcpb` v0.4 extension bundles, strips Unicode homoglyphs/tag characters from skills (`SkillScan`), and runs third-party JS Mods inside hardened worker contexts monitored by a lock-free `SharedArrayBuffer` watchdog that attributes CPU hangs to the exact offending plugin.
- **Credential brokering (`id-jag` & MITM proxies):** Both adopted enterprise OAuth token exchange (`SEP-990` / EMA `id-jag`) and host-side credential brokering (`CredentialBroker` in Codex's network proxy; `/opt/cowork/cli-wrapper` shims in Claude Desktop) so sandboxed agent processes can call authenticated APIs **without ever holding the raw secret or OAuth refresh token in their own environment variables**.

**The takeaway:** Sign plugin archives end-to-end, attribute plugin hangs out-of-thread, and inject auth headers at a host proxy boundary so the sandboxed agent never sees raw credentials.

---

## 10. Voice and Mobile Are Built for *Triage*, Not Typing Code on Glass

Finally, it is revealing to look at what both companies *didn't* build on mobile and voice. Neither tried to cram a tiny multi-pane code editor onto an iPhone screen, and neither relied on naive browser `SpeechRecognition` for voice coding.

- **Echo-cancelled native WebRTC voice:** If an agent speaks aloud while listening for your interruption ("Wait, check `auth.ts` instead"), browser audio without hardware-grade acoustic echo cancellation feeds the agent's own voice right back into its microphone. Both teams shipped dedicated native WebRTC/Opus sidecars—Claude Code's `2.18 MB` Rust `voice-call.node` with full-duplex **`AEC3` echo cancellation**, and Codex's `codex-voice-host` (GStreamer/Opus) + `Skydive.app` (`LiveKitWebRTC` + Silero VAD v6).
- **Mobile as an asynchronous triage inbox:** Both Claude iOS (`v1.261113.19`) and ChatGPT's paired mobile flow (`/codex-mobile` with hardware P-256 device keys and zstd-compressed `RemoteWebSocket`s) organize coding threads around **attention states**: *Needs input*, *Working*, and *Ready for review*. You pair your laptop or cloud environment once, kick off a high-autonomy run, and use your phone purely to unblock permission prompts, answer a clarifying question, or skim the finished diff summary from the coffee line.

**The takeaway:** Design mobile agent companions around a 5-second **triage inbox** (*Needs you / Working / Ready*), and run voice through a real full-duplex `AEC3`/WebRTC pipeline if you want hands-free barge-in to actually work.

---

## Summary Cheat Sheet

| # | Problem | Naive Approach | What Both Claude & ChatGPT Converged On |
| --- | --- | --- | --- |
| **1** | Mid-chat state changes | Edit the system prompt / `tools[]` | **Freeze the prefix**; append tail deltas & lazy-load tools via search |
| **2** | 10-step read/search chains | 10 separate LLM tool-call turns | **Sandboxed JS "Code Mode"** composing tools in one script turn |
| **3** | Showing code & patches | Bundle `15+ MB` Monaco editor | **`@pierre/diffs` + Shiki** for instant review + 1-click IDE handoff |
| **4** | Slow Electron startup | Parse JS bundles on launch | **Precompiled V8 bytecode** (`.jsc` / `.owl-cjs-cache`) + `opacity: 0` gate |
| **5** | UI freezes during tool bursts | Run PTY/git/SQLite on main/UI | **Dedicated utility workers** + direct renderer `MessagePort` streams |
| **6** | Inline HTML / MCP widgets | `<iframe sandbox="allow-scripts">` | **Zero-preload `'null'`-origin rings**, `connect-src 'none'`, & `SIGKILL` guards |
| **7** | Context window full at 95% | Block user for 25s to summarize | **Speculative background compaction** + **54m pre-TTL idle compaction** |
| **8** | Long-term agent memory | Unbounded vector RAG dump | **Size-capped index (`<=200` lines)** + async post-turn "dream" cleanup |
| **9** | Plugins & API credentials | Unsigned scripts + `.env` secrets | **Signed bundles** (`PKCS#7` / `RSA`) + **host-side credential brokering** |
| **10** | Mobile & voice coding | Tiny phone IDE + browser mic | **`Needs-you` triage inbox** + native **WebRTC `AEC3` full-duplex sidecars** |
