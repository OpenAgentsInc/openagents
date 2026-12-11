# Sarah Research Dossier: Memory, Personality, and Voice Presence (2025–2026)

Date: 2026-12-10
Scope: `https://openagents.com/sarah`, `packages/voice/`, `apps/web/src/server/`, Desktop/iOS voice surfaces, and local Psionic inference.

## Thesis: Why Sarah Still Feels Flat Today

Right now Sarah can hold a low-latency Gemini Live voice call, open syntax-highlighted files, run real cloud coding turns via `SessionHub`, and push commits with green/red unified diffs. Yet she still feels like a **stateless tool operator** instead of a **sharp, continuous partner** for three concrete architectural reasons:

1. **Zero durable memory loop.** Sarah only injects the last 8 turns of the current browser session into `contextSummary`. She is **not** wired into OpenAgents' existing bi-temporal, hash-chained `MemoryLedgerStore`, `ImplicitFeedbackHarvesterService`, or `BriefingService`. Every new day she forgets your preferences, coding style, active projects, inside jokes, and what annoyed you yesterday.
2. **Static prompt instead of a living identity.** Her personality lives in one hardcoded string (`SARAH_EP289_SYSTEM_INSTRUCTION` in `packages/voice/src/sarahGeneral.ts`). There is no separation between core persona (`SOUL.md`), user model (`USER.md`), shared history/lore (`LORE.md`), and rolling conversational stance/mood — and no background consolidation ("sleep-time compute" / "Auto Dream") to distill raw transcripts into sharper taste over time.
3. **Reactive turn-taking only.** Sarah waits passively for VAD silence (`700ms`), never sees what's on your screen, never checks in when a background coding run finishes or a PR breaks CI, and lacks an eval harness to catch personality regressions (wordiness, sycophancy, robotic phrasing, or memory misses) before shipping.

## The Hidden Advantage Already in This Repo

Before pulling in any external memory vendor, OpenAgents **already has ~70% of a frontier memory & reflection substrate built and tested in `apps/web/src/server/`**:

| Existing OpenAgents Subsystem | File | What It Already Does | Sarah Status Today |
|---|---|---|---|
| **Bi-Temporal Fact Ledger** | `apps/web/src/server/MemoryLedgerStore.ts` | Convex-backed, hash-chained (`digest` / `previousDigest`), bi-temporal (`validFromMs` / `validUntilMs`), versioned (`rememberFact`, `reviseFact`, `forgetFact`, `searchScoped`) | **Not wired to Sarah** |
| **Implicit Feedback Harvester** | `apps/web/src/server/ImplicitFeedbackHarvester.ts` | Captures draft edit diffs, human takeovers, ambient interjection outcomes + channel backoff, gold preference pairs, and `consolidateWeeklyLearnings` | **Not wired to Sarah** |
| **Proactive Briefings** | `apps/web/src/server/BriefingService.ts` | Subscribed sources, muted topics, notification thresholds | **Not wired to Sarah** |
| **Background Scheduler** | `apps/web/src/server/SubstrateSchedulerDaemon.ts` | Scheduled autonomous background ticks | **Not running Sarah dreams** |
| **Ambient Voice Controller** | `packages/voice/src/ambientController.ts` | Always-on ambient wake / calibration (`ambientWakeCalibration.ts`) | **Not wired to `/sarah`** |
| **Local Alignment / LoRA** | `apps/web/src/server/CompanyAlignmentLoraService.ts` + `vendor/psionic` | Local model alignment & Psionic ML runtime | **Not wired to Sarah persona** |

## Documents in This Dossier

1. **[01-memory-architectures.md](./01-memory-architectures.md)** — Survey of 2025–2026 frontier agent memory systems (**Letta / MemGPT Sleep-Time Compute**, **Zep / Graphiti** bi-temporal graphs, **Honcho** dialectic user modeling, **Mem0**, **A-MEM** Zettelkasten, **HippoRAG 2**, **OpenClaw / Claude Code** `SOUL.md` / `MEMORY.md` / Auto Dream, **LongMemEval**) mapped directly onto OpenAgents' existing `MemoryLedgerStore` and Convex stack.
2. **[02-personality-and-voice-presence.md](./02-personality-and-voice-presence.md)** — Survey of what creates genuine *presence* and non-robotic personality (**Sesame CSM-1B / Maya**, **Kyutai Moshi** full-duplex & inner monologue, **Hume EVI 3/4**, **Tolan**, **Gemini Live** affective dialog & proactivity, **Pipecat Smart Turn / LiveKit**, **Calibrated Empathy** anti-sycophancy, and **Persona Vectors / Activation Steering**).
3. **[03-proposals-new-capabilities.md](./03-proposals-new-capabilities.md)** — Eight concrete, ranked product & engineering proposals ("new shit") ready to build, complete with target files, UX flows, and verification plans.
4. **[04-maya-level-voice-training.md](./04-maya-level-voice-training.md)** — Deep technical breakdown of **Sesame Maya** vs. open-weight `csm-1b` (the 7-part gap) **and Block's [Dessa](https://block.xyz/dessa)** (zero-text full-duplex dual-track audio model running locally on M4 Max), folding both into OpenAgents' hybrid **System 1 Full-Duplex Audio Reflex + System 2 Coding Brain** blueprint (multi-turn acoustic context, streaming Mimi, user prosody→persona-vector modulation, 4-way local bake-off with `Maya1`/`Orpheus-3B`/`Moshi`, sample-locked dual-track studio SFT, Iterative Prosody DPO avoiding GRPO collapse, and acoustic persona vectors).
5. **[05-maya-voice-mvp-behavioral-surgery-spec.md](./05-maya-voice-mvp-behavioral-surgery-spec.md)** — Concrete 7-day **Maya-Class Local Voice MVP Spec** using OpenAgents' existing `behavioral-surgery-v1` / abliteration / Upgrades pipeline (`zerosft-voice-prosody-ipo-nullspace-v1` + `sarah-brain-surgery-v1`, speech null-space projection `var_keep=0.85`, AI-announcer directional abliteration, 2-round Bounded-IPO with Parakeet WER floor, `NIP-EVAL 3189` Voice Gates `V1–V6`, and acoustic residual-stream persona vectors).
6. **[06-gcp-hosting-and-training-plan.md](./06-gcp-hosting-and-training-plan.md)** — Live audit of our `openagentsgemini` GCP inventory/quotas, exact GPU sizing for **50 concurrent live Sarah voice users** (`2× g4` RTX PRO 6000 96 GB Reserved vs `H100`/`H200`), non-preemptible training strategy (`v6e-8`/`v6e-32` US DWS Flex-Start + `8× H200`/`8× B200` DWS bursts + `v7x` Ironwood allowlist), and copy-paste **Google Cloud Rep Meeting Playbook**.
7. **[07-psionic-csm-serve-m5max-receipt.md](./07-psionic-csm-serve-m5max-receipt.md)** — Live Apple M5 Max hardware & ASan/UBSan verification receipt for native zero-Python Coax/Metal **`psionic-csm-serve`** (`#14638`) + `@openagentsinc/voice/psionic-csm` (`144.8 ms` mean `TTFA`, `0.455` `RTF`, `0.0000` Parakeet round-trip `WER`, `2.21 ms` `POLLHUP` barge-in cancel, `21.8 ms` Smart Turn v3.2, `0` surviving `#authority` mutants).

## Recommended Build Sequence

| Phase | Horizon | What Ships |
|---|---|---|
| **Phase 0 (1–2 days)** | Immediate | Wire Sarah to `MemoryLedgerStore` (`remember_fact`, `revise_fact`, `forget_fact`, `recall_memory`) + inject pinned Core Memory (`USER` + `SOUL` + `LORE` blocks) into `connectVoice()`. |
| **Phase 1 (3–5 days)** | Short term | Living Git-backed `SOUL.md` / `USER.md` / `LORE.md` editable by voice (with live green/red diffs in the sidebar) + Nightly **Auto Dream** sleep-time consolidation on `SubstrateSchedulerDaemon` + Barge-in/swearing implicit feedback hooked into `ImplicitFeedbackHarvesterService`. |
| **Phase 2 (1–2 weeks)** | Medium term | **Morning Pickup** (1-line continuity opener), **Live Shared Screen/Tab Vision** (1 FPS frames into Gemini Live + `run_coding_agent`), **Proactive Completion Check-Ins** (`ambientController` + `BriefingService` with backoff), and **Banter & Memory Eval Harness** (`LongMemEval`-style CI gate). |
| **Phase 3 (R&D)** | Frontier | **100% Local Psionic Voice Presence** (Sesame CSM-1B / Mimi audio codec + Qwen4/Agent Q + **residual-stream persona vectors** for continuous wit/warmth/bluntness sliders at \$0.00 offline). |

## Implementation Status (2026-12-10)

| Issue | Scope | Status & Verification Receipt |
|---|---|---|
| `#14629`–`#14634`, `#14636` | MemoryLedgerStore + Memory drawer, living `docs/sarah/SOUL.md`, Auto Dream + 24h Morning Pickup, barge-in/frustration feedback + 4-axis stance, 1 FPS screen share vision, ambient coding-run watcher, Banter/Honesty/Memory Bench | **Shipped & live** (`86a7dcbd24`, `33/33` voice, `35/35` web, `check:ui`, `check:arch`, `12/12` shots) |
| `#14635` | 100% Local Apple Silicon Voice Runtime + Residual-Stream Persona Vectors (`scripts/sarah-local-voice/`) | **Working locally on Apple M5 Max Metal (\$0.00)** — weights downloaded (`csm-1b` 5.8G, `qwen3-4b-4bit` 2.1G, `mimi` 367M, `smart-turn-v3` 39M), 4 contrast-pair persona vectors extracted in 2.22s (`layers [15,17,19,21,23]`, SNR `5.58–11.01`), Smart Turn v3.2 verified (`0.914` complete vs `0.0103` mid-phrase in 21ms), live steering sweep verified (`211ms`), Sesame CSM-1B + Mimi 24kHz synthesis verified (`RTF=0.703`, faster than real time) round-tripped through `~/.openagents/bin/psionic-parakeet --gpu`. |
| `#14638` | Native Zero-Python Coax/Metal `psionic-csm-serve` + `@openagentsinc/voice/psionic-csm` | **Shipped & verified on Apple M5 Max** ([07-psionic-csm-serve-m5max-receipt.md](./07-psionic-csm-serve-m5max-receipt.md)) — `#authority` `csm-policy.coax` (`0` surviving mutants), `144.8 ms` mean streaming `TTFA` (`<= 350 ms`), `0.455` mean `RTF` (`<= 0.80`), `0.0000` round-trip `psionic-parakeet --gpu` `WER` (`0/55` errors), `2.21 ms` `POLLHUP` barge-in cancel (`<= 5 ms`), `21.8 ms` Smart Turn v3.2, multi-turn `Segment[]` ring eviction, and live `/v1/lora` hot-swap (`[0.0, 2.0]` zero-NaN guard). |
