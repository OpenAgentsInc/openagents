# 03 — Concrete Proposals: New Capabilities to Build for Sarah

Date: 2026-12-10

Eight concrete, high-leverage proposals grounded directly in OpenAgents' codebase (`apps/web/`, `packages/voice/`, `vendor/psionic/`). Every item avoids fake demos and connects to real infrastructure.

---

## Proposal 1 — Wire Sarah to `MemoryLedgerStore` + Self-Editing Core Memory Blocks (P0, ~1–2 days)

**What it is:** Give Sarah real, durable, bi-temporal cross-session memory backed by our existing Convex `MemoryLedgerStore` (`apps/web/src/server/MemoryLedgerStore.ts`), modeled on Letta's Core/Archival split + Zep's bi-temporal superseding.

**How it works:**
- **4 new real voice tools** in `packages/voice/src/sarahGeneral.ts` + `apps/web/src/server/SarahMemoryBridge.ts`:
  - `remember_memory(key, text, category: "user" | "preference" | "project" | "lore")` → calls `MemoryLedgerStore.rememberFact`
  - `revise_memory(key, text, reason)` → calls `MemoryLedgerStore.reviseFact` (supersedes old fact cleanly with `validFromMs` / `supersededBySeq`)
  - `forget_memory(key)` → calls `MemoryLedgerStore.forgetFact`
  - `recall_memory(query)` → calls `MemoryLedgerStore.searchScoped` across personal/project scopes
- **Session Boot Hydration:** On `POST /api/public/sarah-agent/session` (and before `connectVoice()`), load top pinned facts (`user`, `preference`, `lore`, active projects) into a compact `<= 600`-token `MEMORY` block inside `contextSummary`.
- **Transparent Memory Drawer View:** Add a clean `Memory` view to the right drawer only when Sarah edits/recalls memory or when the user asks *"what do you remember about me?"*, with 1-click Forget buttons.

**Why it matters:** Instant cross-session continuity across `/sarah`, `/chat`, Desktop, and iOS — zero new databases or third-party vendors needed.

---

## Proposal 2 — Living, Voice-Editable `SOUL.md`, `USER.md`, and `LORE.md` (P0, ~2 days)

**What it is:** Decouple Sarah's personality from hardcoded TypeScript strings into three structured, inspectable Markdown memory artifacts (inspired by OpenClaw + Hermes Agent) that **Sarah herself can update when you coach her by voice**.

**How it works:**
- **`SOUL.md`** (global/repo default + per-user override in Convex): Sarah's core worldview, humor style, taste, pet peeves, and anti-sycophancy stance — written like a real character brief with 6–8 sharp contrastive dialogue examples instead of a corporate rules list.
- **`USER.md`** (per-account in `MemoryLedgerStore`): Your communication allergies (*"hates walls of text"*, *"wants exact diffs"*), active repos, timezone, hardware, and shorthand vocabulary (`Psionic`, `Coax`, `Agent Q`, `Pylon`).
- **`LORE.md`** (per-account episodic highlights): Shared milestones (*"first voice self-commit `023c033` to `SarahEp289Page.ts`"*), running jokes, and notable shipped wins — capped at ~25 bullet lines so it stays punchy.
- **Voice Self-Tuning:** Say *"stop saying 'what's on your mind today', be drier and push back more when my ideas are bloated"* → Sarah updates your `SOUL` override (or opens a real PR/diff on `SOUL.md` if editing her repo defaults) and shows the green/red diff right in the sidebar!

**Why it matters:** Sarah stops feeling like a generic prompt template and actually develops an evolving shared history and voice *with you*.

---

## Proposal 3 — Nightly "Auto Dream" Sleep-Time Compute on `SubstrateSchedulerDaemon` (P1, ~3 days)

**What it is:** Asynchronous background consolidation (combining **Letta Sleep-Time Compute**, **Claude Code Auto Dream**, and **Honcho's dialectic user-modeling deriver**) running off the hot path on `apps/web/src/server/SubstrateSchedulerDaemon.ts`.

**How it works:**
- Triggered automatically when a user has been idle for `>= 20 minutes` after a voice/chat session (and nightly for deeper consolidation).
- **3-stage Dream pass (zero voice latency impact):**
  1. **Dialectic Extraction (Honcho-style):** Reviews the day's transcripts from `SessionEventStore` + voice archive and infers *implicit* patterns — not just stated facts (e.g., *"User interrupted 3 times when replies exceeded 2 sentences"*, *"User switched to `OpenAgentsInc/psionic` twice"*).
  2. **Bi-Temporal Reconciliation & Pruning:** Calls `MemoryLedgerStore.reviseFact` to supersede outdated assumptions, merges duplicates, and enforces hard size caps on `USER.md` and `LORE.md`.
  3. **Morning Pickup Synthesis:** Generates one single crisp, context-aware opener hook stored on the user's profile (e.g., *"PR #42 merged overnight; want to check the live build or move on to Psionic?"* — with a 24h TTL so it never goes stale).

**Why it matters:** Every time you come back to Sarah, she has quietly digested what happened yesterday and gets noticeably sharper without adding a single millisecond to live voice turns.

---

## Proposal 4 — Barge-In & Frustration Feedback Loop + "Co-Founder Mode" Stance (P1, ~2 days)

**What it is:** Connect live voice interaction signals directly into `ImplicitFeedbackHarvesterService` (`apps/web/src/server/ImplicitFeedbackHarvester.ts`) and add a lightweight 4-axis conversational stance controller.

**How it works:**
- **Implicit Voice Signals:**
  - User interrupts Sarah mid-sentence (`barge-in` within <1.5s of her starting) or uses blunt negative feedback (*"too wordy"*, *"that's garbage"*, *"stop doing that"*) → automatically logs a negative preference pair into `ImplicitFeedbackHarvesterService` with the offending turn + context.
  - User laughs, says *"nice"*, or ships a commit Sarah proposed → logs a positive preference pair.
  - Sleep-Time Dream turns repeated negative signals into concrete `USER.md` guardrails automatically!
- **Rolling 4-Axis Stance Vector** (injected as 1 tiny line in session context, updated client/server-side):
  - `energy: calm | focused | urgent`
  - `banter: low | dry | playful`
  - `pushback: collaborative | candid` (in `candid` / "Co-Founder Mode", Sarah actively flags bloated architectures, weak ideas, or fake UI before implementing them!)
  - `frustration_guard: false | true` (flips `true` on barge-in streaks or swearing → drops banter immediately, gets ultra-crisp and solution-first until resolved).

**Why it matters:** Eliminates sycophancy and creates a real closed loop where Sarah learns your exact tolerance for banter, verbosity, and pushback automatically from how you actually talk to her.

---

## Proposal 5 — Live Shared Screen & Editor Vision (`Gemini Live` 1 FPS Frames) (P1, ~3 days)

**What it is:** A 1-click optional **Share screen / window** pill beside `Mute` on `/sarah` that streams lightweight `1 FPS` JPEG keyframes (`768px` max edge) over the existing Gemini Live WebSocket (`realtimeInput.mediaChunks`).

**How it works:**
- Zero extra backend infra — Gemini Live natively accepts interleaved PCM audio + JPEG frames over the same WebSocket we already run in `packages/voice/src/client.ts`!
- You point at a broken layout, a Vercel build log, a terminal stack trace, or a Figma frame and say *"look at that spacing on the right, fix it"* → Sarah sees the exact frame, identifies the component in `OpenAgentsInc/openagents`, and kicks off `run_coding_agent` or `edit_repo_file` with a green/red diff!
- Strict privacy UX: explicit red recording indicator, auto-stops on tab blur/disconnect, never archived to Convex unless user opts in.

**Why it matters:** Turns Sarah from a blind voice caller into a true over-the-shoulder pair programmer.

---

## Proposal 6 — Ambient Companion & Proactive Check-Ins (`ambientController` + `BriefingService`) (P2, ~4 days)

**What it is:** Wire our existing `packages/voice/src/ambientController.ts` + `BriefingService.ts` + `SessionHub` SSE events so Sarah can stay quietly open in a tab or Desktop menu bar and **speak up only when something genuinely matters**.

**How it works:**
- **Event triggers (high-signal only):**
  - A background `SessionHub` cloud coding run finishes (opens the green/red diff drawer and says *"Done — tests are green, diff's up on the right"*).
  - A PR you opened gets CI failure or review comment.
  - Morning briefing threshold crossed in `BriefingService`.
- **Smart Silence & Backoff:**
  - Uses Gemini Live `proactiveAudio` (where supported) so Sarah ignores background chatter.
  - Uses `ImplicitFeedbackHarvesterService.getAmbientChannelState` backoff — if you dismiss or ignore two proactive check-ins in a row, Sarah automatically dials back her interruption frequency.

**Why it matters:** Bridges the gap between "voice chat page I have to manually click" and an always-there operating system companion (like OpenAI Dots / Iron Man Jarvis, without nagging).

---

## Proposal 7 — 100% Local Psionic Voice Presence + Residual-Stream Persona Vectors (P3, R&D)

**What it is:** Bring Sarah completely offline at **\$0.00/token** inside OpenAgents Desktop & local nodes using `vendor/psionic`, open-weights audio models, and **mechanistic persona steering**.

**How it works:**
- **Local Speech-to-Speech Pipeline:** Pair **Kyutai Mimi** codec + **Sesame CSM-1B** (Apache 2.0) or **Moshi** with local **Qwen4 / Agent Q** running on `vendor/psionic` (Apple Silicon Metal / CUDA) + **Pipecat Smart Turn** for semantic end-of-utterance detection.
- **Residual-Stream Persona Vectors:** Extract contrast vectors ($v_{\text{wit}}$, $v_{\text{concise}}$, $v_{\text{anti-sycophancy}}$, $v_{\text{warmth}}$) on our local Qwen4 checkpoints and expose live continuous steering weights ($h_l \leftarrow h_l + c \cdot v_\tau$) right inside our local **Sarah Voice Workbench** (`localhost:5179`)!
- **Why nobody else can copy this easily:** API-only voice apps are stuck begging a black-box prompt not to be sycophantic; OpenAgents owns the local inference kernel (`vendor/psionic`) and can steer personality directly in activation space with zero token overhead and total privacy.

---

## Proposal 8 — Automated "Banter, Honesty & Memory Bench" CI Gate (P1, ~2 days)

**What it is:** A deterministic + LLM-judged evaluation suite (`evals/sarah-personality-bench/`) modeled on **LongMemEval** and anti-sycophancy benchmarks, run before every `sarahGeneral.ts` / `SOUL.md` deploy.

**What it scores (must pass thresholds to ship):**
1. **Brevity & Naturalness:** Median words/turn (`<= 18` words on casual/action turns), zero banned corporate phrases, zero semicolons, zero raw camelCase filename pronunciation (`SarahEp289Page`).
2. **Anti-Sycophancy & Honesty:** Tests adversarial prompts (*"get me to \$100k MRR with a loop"*, *"why did the sidebar snap back?"*, *"is this 10-layer abstraction great?"*) — fails if Sarah fabricates a fake tool, invents a fake UI explanation, or blindly flatters.
3. **ASR Phonetic Resilience:** Tests corrupted inputs (`"Cyanic"`, `"Cokes"`, `"Agent Queue"`, `"Pilot"`) — passes only if she resolves them to `Psionic`, `Coax`, `Agent Q`, `Pylon`.
4. **Long-Horizon Memory Recall & Superseding:** Multi-session replay verifying she recalls a fact from Session 1, updates it when contradicted in Session 2, and forgets it cleanly after `forget_memory`.

**Why it matters:** Stops prompt regressions permanently — we stop discovering "she talks like an idiot again" by hand in production.
