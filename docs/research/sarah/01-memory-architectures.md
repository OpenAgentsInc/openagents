# 01 — Frontier Agent Memory Architectures & OpenAgents Mapping

Date: 2026-12-10

## 1. The 2025–2026 Shift: From Flat Vector RAG to Cognitive Memory OS

Across 2025 and 2026, agent memory converged on a clear lesson: **flat vector search over raw chat chunks fails at personal continuity.** Vector RAG retrieves outdated facts alongside current ones, misses implicit user preferences, bloats live turn latency if summarization runs synchronously, and has no sense of *when* something was true or *how* the relationship evolved.

Eight production and research systems define the current frontier:

| System | Core Paradigm | Key Mechanism to Steal | Weakness to Avoid |
|---|---|---|---|
| **Letta (MemGPT)** | Agent-as-OS memory hierarchy + **Sleep-Time Compute** | Pinned **Core Memory** blocks always in prompt (`human`, `persona`, `active_projects`), self-edited via tool calls (`core_memory_replace`), plus **asynchronous background "dream" agents** that reorganize Git-backed memory (`MemFS`) during idle time. | Heavy separate server runtime if adopted wholesale; synchronous memory edits add latency during voice turns unless kept tiny or deferred. |
| **Zep / Graphiti** | **Bi-Temporal Knowledge Graph** | Every edge/fact tracks two timelines: *valid time* (`valid_at` / `invalid_at` — when true in the world) and *transaction time* (`created_at` / `expired_at` — when recorded). Enables contradiction handling ("Chris moved away from Coax UI to `@effect/ui`") and time-travel queries without LLM calls at read time. | Full Neo4j/graph infra is overkill when our Convex `MemoryLedgerStore` already has `validFromMs` / `validUntilMs` and `supersededBySeq`. |
| **Honcho (Plastic Labs)** | **Dialectic User/Agent Theory-of-Mind** | Dual-peer model: models **both** the user and the agent as evolving peers. A background "deriver" reads raw turns and writes *conclusions* (implicit taste, communication allergies, recurring patterns) rather than only facts the user explicitly stated. | External hosted dependency; we can build the exact dialectic deriver loop on top of `ImplicitFeedbackHarvester` + `MemoryLedgerStore`. |
| **Mem0** | Lightweight Fact-Extraction API | Multi-signal atomic fact extraction + entity scoping (`user` / `team` / `session`) with automatic ADD / UPDATE / DELETE conflict resolution. | Lossy write-time compression if raw transcripts aren't kept alongside extracted facts. |
| **A-MEM (NeurIPS)** | **Zettelkasten Agentic Memory** | Schema-free atomic notes with contextual summary, tags, and dynamic bidirectional links; adding a new note can trigger updates to older linked notes as understanding deepens. | Unbounded graph growth without periodic pruning during sleep-time consolidation. |
| **HippoRAG 2** | **Personalized PageRank Graph Retrieval** | Multi-hop retrieval across entity-linked passages ("what was that thing Chris hated about the drawer last week?"), outperforming dense vector search on multi-session associative recall. | Indexing cost; best reserved for archival search, not hot-path voice boot. |
| **OpenClaw & Claude Code Auto Memory / Auto Dream** | **Plain-Markdown Workspace Memory + Strict Index Caps** | Modular human-readable files (`SOUL.md`, `USER.md`, `MEMORY.md`, `HEARTBEAT.md`) with a hard ~200-line cap on the hot index so context never bloats, plus **Auto Dream** idle consolidation that merges daily logs (`YYYY-MM-DD.md`), drops contradicted facts, and keeps memory transparent and user-editable. | Local-disk-only unless synced; OpenAgents can sync the exact same Markdown/structured blocks via Convex + Git across Web, Desktop, and iOS. |
| **OpenAI Dots / Tolan** | **Cross-Channel Notes + Nightly Compression** | Independent working notes carried seamlessly across voice, text, and async cloud tasks, paired with nightly compression jobs so long-running companions evolve without context drift. | Closed/proprietary; our `SessionEventStore` + Convex already unifies Web, Desktop, and iOS. |

### Evaluation Standard: `LongMemEval`
Modern memory systems are benchmarked on **LongMemEval** across five capabilities that map directly to Sarah's failure modes:
1. **Information extraction** (recalling a specific detail from 20 sessions ago),
2. **Multi-session reasoning** (synthesizing facts spread across separate calls),
3. **Knowledge updates** (overwriting old preferences when the user changes their mind),
4. **Temporal reasoning** ("what did we ship last Tuesday?"),
5. **Abstention** (knowing when you *don't* know instead of hallucinating — critical for Sarah!).

---

## 2. What OpenAgents Already Built (And Isn't Using for Sarah Yet)

A codebase audit of `apps/web/src/server/` revealed that OpenAgents already has a production-grade bi-temporal memory ledger and feedback pipeline:

1. **`MemoryLedgerStore` (`apps/web/src/server/MemoryLedgerStore.ts`)**
   - Already supports `rememberFact`, `reviseFact`, `forgetFact`, `searchFacts`, `searchScoped`, and `verifyChain`.
   - Already implements **Zep-style bi-temporality** (`validFromMs`, `validUntilMs`, `supersededBySeq`, `supersededByMemoryId`) and **cryptographic provenance** (`contentDigest`, `previousDigest`, `digest`, `sourceConversationId`, `sourceTurnId`).
   - Already supports scoped retrieval (`MemoryApplicabilityPredicate`) and runs on **Convex** in production (solving cross-Lambda statelessness on Vercel!).
2. **`ImplicitFeedbackHarvesterService` (`apps/web/src/server/ImplicitFeedbackHarvester.ts`)**
   - Already records `recordDraftEditDiff`, `recordActionCardFeedback`, `recordHumanTakeover`, `recordAmbientInterjectionOutcome` (with per-channel backoff!), `listGoldPreferencePairs`, and `consolidateWeeklyLearnings`.
3. **`SubstrateSchedulerDaemon` (`apps/web/src/server/SubstrateSchedulerDaemon.ts`)**
   - Already runs periodic background jobs — the natural home for **Letta-style Sleep-Time Compute / Auto Dream**.

---

## 3. Recommended 4-Tier Memory Architecture for Sarah

```
┌───────────────────────────────────────────────────────────────────────────┐
│ TIER 1: PINNED WORKING BLOCKS (Always in Voice Setup Prompt, <= 800 tok)  │
│  • SOUL block      — Sarah's voice, wit, boundaries, taste                │
│  • USER block      — Who you are, pet peeves, communication style, repos  │
│  • LORE block      — Shared milestones, running jokes, recent commits     │
│  • ACTIVE block    — Open threads, running SessionHub tasks, open PRs     │
├───────────────────────────────────────────────────────────────────────────┤
│ TIER 2: BI-TEMPORAL FACT & PREFERENCE LEDGER (MemoryLedgerStore / Convex) │
│  • Atomic versioned facts with validFromMs / validUntilMs / supersede     │
│  • Self-editable by Sarah via remember_fact / revise_fact / forget_fact   │
│  • Hybrid search via recall_memory(query) during live voice turns         │
├───────────────────────────────────────────────────────────────────────────┤
│ TIER 3: EPISODIC TIMELINE (SessionEventStore + Voice Turn Archive)        │
│  • Immutable append-only turns across /sarah, /chat, Desktop, and iOS     │
│  • Indexed with timestamps, emotional valence, and repo/file anchors      │
├───────────────────────────────────────────────────────────────────────────┤
│ TIER 4: SLEEP-TIME "AUTO DREAM" CONSOLIDATOR (Background Worker)          │
│  • Runs off the hot path (idle > 20m or nightly via SubstrateScheduler)   │
│  • Honcho-style dialectic pass: infers implicit preferences & allergies   │
│  • Resolves contradictions (reviseFact), prunes stale items, updates      │
│    Pinned Blocks, and drafts a 1-sentence "Morning Pickup" hook           │
└───────────────────────────────────────────────────────────────────────────┘
```

### Key Design Rules (Why This Beats Raw RAG)
- **Zero write-time latency on voice:** During a live voice call, Sarah only does lightweight `remember_fact` / `recall_memory` calls when explicitly warranted. Heavy reflection, Honcho-style user modeling, and `LORE` compression happen asynchronously in **Sleep-Time Compute** after the call ends.
- **Hard token budget on Tier 1 (~800 tokens total):** Following Claude Code's 200-line `MEMORY.md` discipline, pinned blocks stay tight so Gemini Live keeps sub-second TTFA and never suffers prompt dilution.
- **Full transparency & editability:** Every memory fact and pinned block is inspectable and forgettable by voice (*"forget that I use X"*, *"never mention Y again"*) or in the right drawer — zero black-box creepiness.
- **Cross-surface continuity:** Because Tier 1–3 live in Convex (`MemoryLedgerStore` + `SessionEventStore`), anything you tell Sarah on `openagents.com/sarah` is immediately known in `/chat`, Desktop, and iOS — and vice versa.
