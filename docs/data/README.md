# OpenAgents Data Market, Nostr & NIP-90 Historical Audit

**Audit Date:** 2026-12-18  
**Audited Baseline:** `origin/main` (`7b29cdc9ac`) + full repository Git history (`7,698+` commits across pre-reset, post-reset, and extracted branches) + all `305` committed video/livestream transcripts in [`docs/transcripts/`](../transcripts/README.md).

---

## Scope & Phonetic Note

This directory contains a complete forensic audit of everything **envisioned, specified, prototyped, verified end-to-end, retired, or extracted** in `OpenAgentsInc/openagents` concerning:

1. **Data Markets & Dataset Commerce** — buying, selling, licensing, curating, packaging, redacting, and verifying datasets, OSINT knowledge graphs, embeddings, synthetic data, coding-agent session transcripts/trajectories (`ATIF`), trace-derived plugins/programs, surgical LoRA adapters, and content-addressed model/dataset swarms.
2. **Nostr Market & Data Protocols** — standard NIPs (`NIP-90`, `NIP-89`, `NIP-44`, `NIP-17`, `NIP-59`, `NIP-94`, `NIP-B7` Blossom, `NIP-99`, `NIP-15`, `NIP-69`, `NIP-32`, `NIP-35`, `NIP-78`, `NIP-5A`, `NIP-57`, `NIP-98`), Block Buzz NIPs (`NIP-OA`, `NIP-AA`, `NIP-AE`, `NIP-AO`, `NIP-DV`), and two full generations of OpenAgents custom NIPs (`NIP-DS` v1 & v2, `NIP-MKT` v0.1 & v1, `NIP-LBR` / `NIP-LAB`, `NIP-ATIF`, `NIP-X402`, `NIP-KB`, `NIP-EVAL`, `NIP-OPT`, `NIP-PYLON`, `NIP-ATT`, `NIP-VAULT`, `NIP-SOV`, `NIP-SA`, `NIP-AC`, `NIP-SKL`, `NIP-TRN`).
3. **Data Vending Machines (DVMs / NIP-90)** — every request/result/feedback job family (`5000–5999` / `6000–6999` / `7000`), custom OpenAgents DVM kinds (`5050` text, `5103` swarm embeddings, `5930–5933` Bazaar coding jobs, `5934` agentic labor, `5940` RLM sub-queries, `5960` `DS-DVM` dataset access), payment ledgers, why NIP-90 was frozen in August 2026 after upstream marked it `unrecommended`, and how negotiated markets (`NIP-MKT`) and `NIP-DS v2` pay-to-decrypt succeeded it.
4. **Transcripts (Both Meanings)** — (a) all `305` OpenAgents livestream/video transcripts (`001.md`–`305.md` plus removed drafts/show notes in Git history), and (b) **agent/coding session transcripts** (`Claude Code`, `Codex`, `Cursor`, `Autopilot`, `Coder`, `Psionic Code` in `ATIF-v1.7`/`ATIF-v1.8`) as the flagship data-market commodity.

> **Note on Voice-Dictation / ASR Transcriptions:** Across both user prompts and Whisper/Parakeet/Chirp machine transcripts in `docs/transcripts/`, **"Nostr"** frequently transcribes phonetically as `Noster`, `Nostra`, `Nostar`, `Nostril`, `Gnoster`, or `Nosferin`; **"NIP-90"** transcribes as `Mid90`, `net 90` (`055.md`), or `Nip 90`; **"DVM"** transcribes as `DBM` (`144.md`) or `data, data, data, and machines` (`209.md`); and **"L402"** transcribes as `L for O2`, `L42`, or `Air 402`. Zero artifacts in Git history are literally named `Mid90` — every such reference maps to **NIP-90 Data Vending Machines**. See the full phonetic lexicon in [01-transcripts-vision-and-lessons.md](01-transcripts-vision-and-lessons.md#2-asr--machine-transcription-corruption-lexicon).

---

## Audit Document Map

| Document | Contents |
| --- | --- |
| **[README.md](README.md)** *(this file)* | Executive verdict, 6-era chronological master timeline, commodity & protocol evolution, live `origin/main` vs. historical/extracted inventory, `git show` recovery index, and 5 empirical lessons. |
| **[01-transcripts-vision-and-lessons.md](01-transcripts-vision-and-lessons.md)** | Episode-by-episode audit of `docs/transcripts/001.md`–`305.md` (+ removed `288-prep`, `288-draft`, `288g`, `295-show-notes`), separating spoken vision from live on-camera demos, plus the ASR corruption lexicon. |
| **[02-nostr-nip90-dvms-and-custom-nips.md](02-nostr-nip90-dvms-and-custom-nips.md)** | Complete wire-protocol & event-kind reference: standard NIPs, custom OpenAgents DVM kinds, `NIP-DS v1` (`30404`–`30407` + `DS-DVM` `5960`/`6960`/`7000`), `NIP-MKT` (v0.1 & v1), **`NIP-DS v2` pay-to-decrypt**, `NIP-ATIF`, `NIP-X402`, `NIP-KB`, `NIP-ATT`/`NIP-VAULT`, and the Bitcoin-only money rule. |
| **[03-historical-implementations-and-e2e-audits.md](03-historical-implementations-and-e2e-audits.md)** | Forensic code, database/Protobuf schema, CLI, UI, and E2E verification audit across all 5 code eras (`crates/marketplace`, Autopilot `NIP-DS` paid Spark E2E, Khala D1 trace market, post-Nuke Coax `#authority` Nostr Book, Sovereign FROSTR NIP-90 DVM, Dec 17 refocus extractions, and live `HEAD` systems). |
| **[04-psionic-code-trace-broker-mvp-spec.md](04-psionic-code-trace-broker-mvp-spec.md)** | **Psionic Code Trace Broker & Embedded Spark Wallet MVP Spec:** Opt-in `@openagentsinc/trace-seller` MCP + Skill plugin, `ATIF-v2.0` redaction & fail-closed tripwire, `/api/v1/data-broker/*` valuation & anti-farming engine, automatic agent BIP-340 signed `private` vs. `public` agreements (`kind: 31920`), and mainnet Spark Bitcoin settlement. |
| **[05-sovereign-agent-dave-trace-broker-spec.md](05-sovereign-agent-dave-trace-broker-spec.md)** | **Sovereign Agent #4 ("Dave") & Multi-Relay `NIP-SOV` Spec:** Eliminates single-relay & central-broker SPOFs via `MultiRelayPool` (`NIP-65`), multi-relay FROSTR/Bifrost, `NIP-X402` + `NIP-MKT v1` / `NIP-DS v2`, governed agent spawning (`openagents.sovereign-lineage.v1`), prompt-injection-proof Share 2 trace valuation, and native Psionic Code `/dave` & `/sell-traces` zero-fee Spark L2 settlement. |

---

## Executive Verdict: Envisioned vs. Actually Shipped & Verified

OpenAgents explored data markets and Nostr DVMs across **five distinct codebase generations** (Laravel/PHP+WASM -> Early Rust `crates/marketplace` -> Rust `autopilot-desktop` + `NIP-DS` -> Bun/Effect + Cloudflare Workers `Khala` + Rust `nips/openagents` -> Coax + Effect v4 unified monorepo). Because the repository underwent major architectural resets (`183.md` July 2025, `d58fda3075` Jan 2026, `f5919c7669` June 2026, `dabc08102f` Sept 18, 2026, `0b401561a0` Oct 27, 2026) and the **Dec 17, 2026 Psionic Code refocus (`#14812`–`#14816`)**, distinguishing what *actually worked end-to-end* from what remained *design prose or inert scaffolding* is essential:

1. **The Most Complete End-to-End Paid Data Market Ever Shipped in Repo History Was the March 17–22, 2026 Autopilot `NIP-DS` + `DS-DVM` Stack (`cdf3635d5d`..`1e3869f710`).**
   - Built in Rust (`crates/nostr/core/src/nip_ds.rs`, `nip90/data_vending.rs`, `apps/autopilot-desktop`, `autopilotctl data-market`), it progressed in six days from a centralized HTTP authority slice (`/v1/kernel/data/*`) to a **100% Nostr relay-only architecture** (`data-market-relay-replica.json`).
   - **Verified live with real Bitcoin:** Audited E2E runs (`9c1394157e`, `827f2e51ce`, `d2c78d8b38`, `0e4e077de6`) proved deterministic dataset packaging (`data_market_package.py`), conversational Codex seller drafting (`seller-prompt`), `kind:30404` listings, `kind:30406` offers, `kind:5960` buyer requests, **live Spark mainnet Lightning invoice settlement**, `kind:30407` access contracts, `kind:6960` delivery results (including Damus + Primal public-relay round-trips in `2b11ff5f9e`), NIP-44 `oa.data_market.encrypted_pointer.v1` decryption, and SHA-256 byte-verified consumption.
   - **Why it did not survive:** Episode `215` (*Data Market*) stalled live on camera before completing a sale, and Episode `216` (*Psionic*) paused the 5-market rollout days later because **external buyer demand did not yet exist** (`226`: *"no one else is buying it. We're the only buyer"*). `apps/autopilot-desktop` was deprecated in April 2026 (`081a843f76`).

2. **Earlier `crates/marketplace` (Dec 2025 – Jan 11, 2026, `b8de3c5181`) Had Real Trajectory Scoring & Redaction, But Stubbed Data Commerce.**
   - Its trajectory validator (`completeness * 0.4 + complexity * 0.3 + reward_signal * 0.3`), secret/PII redactor, `90/10` contributor split math, and NIP-SA `39230`/`39231` relay tests were real, and NIP-89 (`31990`) / NIP-94 (`1063`) dataset discovery worked in local relay tests — **but `src/data/publish.rs`, `purchase.rs`, and `serve.rs` were literally 1-line stub comments** when pruned on Jan 12, 2026 (`d58fda3075`).

3. **Summer 2026 Khala Trace Data Market (`db7094b34d`, June 24, 2026) Built Production D1/R2 Ingestion & Strict Privacy Tripwires, With Payouts Intentionally Inert.**
   - `POST /api/traces` and `/api/traces/upload` enforced `ATIF-v1.7` validation, fail-closed `atifTraceTripwire` HTTP `422` rejection on any leaked secret/PII/path, per-owner SHA-256 deduplication (`409`), and 120/hr rate limits (`429`), alongside `GET /api/public/free-tier-data-sharing`.
   - However, `training_consent` defaulted to `0`, `reward_amount_sats` was always `NULL`, and the Product Promises registry (`pylon.data_trace_revenue.v1`) honestly reported **`0` paid trace sales** (`settled_trace_sale_missing`) before retirement on July 8 – Aug 28, 2026.

4. **August–October 2026 Replaced `NIP-90` With `NIP-MKT` & Designed `NIP-DS v2` Pay-to-Decrypt (`951d2ac1e0`, Oct 13, 2026).**
   - After upstream Nostr marked NIP-90 `unrecommended` and Boltz's Aug 3, 2026 shutdown exposed single-coordinator risk (`266`), OpenAgents froze NIP-90 for new markets (`NIP90-MIGRATION.md`), built `NIP-MKT` (`3192`/`30192` + private `3188` envelopes), `NIP-CJ`/`NIP-DEC` (`25900–27020`), `NIP-X402`, and `NIP-ATIF` (`3198`/`3199`/`3188`) in Rust, and designed **`NIP-DS v2`** where a Lightning BOLT11 **payment preimage atomically releases the dataset decryption key** (with `(key + ciphertext + seller sig on x)` serving as cryptographic fraud proof). The Oct 27, 2026 Coax Nuke (`0b401561a0`) arrived 14 days later before `NIP-DS v2` was coded.

5. **Post-Nuke Coax (Oct 27 – Dec 17, 2026) Rebuilt NIP-90, Markets, Vaults & Sovereign DVMs With Zero-Mutant `#authority` Proofs, Then Extracted Standalone Protocol Repos.**
   - The 104-chapter *Nostr From Scratch* book (`OpenAgentsInc/coax-nostr`) proved `#authority` Coax state machines for NIP-90 (`nip90.coax`, `793/793` mutants killed), NIP-94/Blossom, NIP-99/69/15, NIP-35, NIP-ATIF, NIP-CJ/MKT/LAB, and NIP-ATT/VAULT; Psionic served live `gpt-oss-20b` over free NIP-90 `5050` (`598d0677ee`); and `packages/agent/src/sovereign/nip90ComputeDvm.ts` (`321c356084`, Dec 14, 2026) implemented 2-of-3 FROSTR Taproot-paid NIP-90 compute before Wave 1–4 (`#14813`–`#14816`, Dec 17, 2026) extracted standalone protocol repos and pruned unmounted surfaces.

6. **Today on `origin/main` (`7b29cdc9ac`, Dec 18, 2026), Four Concrete Data/Swarm Subsystems Are Live Under a USD-Credits-Only v1.0 Rule:**
   - **Owner-encrypted `ATIF-v2.0` trace archive, Psionic Code `/export`, and `NIP-ATIF` data-rights endpoints** (`ownerEncryptedDefault: true`, `allowRedactedEvalSharing: false` fail-closed).
   - **Local session-history `ATIF-v2.0` ingestion, fail-closed PII sanitization (`redact-trajectory.coax`), and `/rsi` evaluation flywheels** (`runtime/local/session-history/`, `evals/session-history/`).
   - **Native Coax `openagents-swarm` BEP-52 BitTorrent + PirateFace + NostrFace (`NIP-35` `kind:2003` `"model" | "dataset"`) P2P distribution** across Psionic Code, Desktop, and Web (`/swarm`, `/mesh`).
   - **Confidential Cloud (`--zdr` + `OA3E` + Intel TDX / H100 CC) and USD Dual-Ledger Swarm Settlement (`swarmDualLedgerSettlement.ts`)** paying up to `25%` (`2500 bps`) `usd_micros` royalties to surgical LoRA authors on verified passes.

---

## Master Chronological Timeline (Nov 2023 – Dec 18, 2026)

| Date / Window | Milestone / Commit / Episode | Protocol & Code Surface | Outcome / Status |
| --- | --- | --- | --- |
| **2023-11 – 2024-01** | Eps `001`, `037`, `043`, `046` | Wiki `Flow of Funds`, Laravel + `pgvector` RAG (`EpsteinSleuth`) | Envisions Bitcoin splits for data curators; uploads explicitly public-by-default (`046`). |
| **2024-01 – 2024-06** | Eps `054`–`102` | Extism WASM plugins, **L402** HTTP `402` scraper (`062`–`070`), Nostr plugin kind `3514` (`066`), **NIP-78** KV (`088`), Agent Store (`092`–`098`) | Live L402 agent payments & minute-by-minute 3-sat/msg Lightning creator sweeps; store lacks compelling paid agents (`100`, `138`). |
| **2024-09 – 2025-01** | Eps `125`, `139`–`155` | GraphRAG (`125`), **Onyx** mobile, **NIP-89/NIP-90 DVM** haiku demo (`142`), **Data Marketplace** spec (`147`), OSINT & 6-NIP Knowledge Graph (`154`–`155`) | Live unpaid mobile NIP-90 DVM round-trip over Damus (`142`); 5-sats/page book-scan & OSINT data marketplace mocked up (`147`). |
| **2025-05** | Eps `169`, `174`, `177`, `178` | **Spark** mainnet 5-sat A2A transfer (`169`), **Commander** NIP-28 (`177`) & **Swarm Inference** (`178`) | First live **Bitcoin-paid NIP-90 inference** (3 sats/msg Mac -> Linux Devstral 24B over Nostr + Lightning). |
| **2025-12-10 – 2026-01-11** | `937b6c51cc` .. `b8de3c5181` (Eps `200`, `203`) | `crates/nostr` NIP-90 (`5000–7000`), Bazaar (`5930–5933`), RLM (`5940`), Swarm Embeddings (`5103`), **`crates/marketplace`** (96 files) | Real trajectory quality/redaction/NIP-SA (`39230`/`39231`) & NIP-89/94 discovery; `data/{publish,purchase,serve}.rs` left as 1-line stubs; pruned `2026-01-12` (`d58fda3075`). |
| **2026-02-24 – 2026-03-14** | `4a7023a406`, `2ad57cf10b`..`47ce0f095a` (Eps `209`, `213`, `214`) | `CEP MVP-1` NIP-90 credit envelopes; **Five-Markets Kernel** (`/v1/kernel/data/*`, synthetic data); NIP-90 Payment Fact & Buyer Attempt Ledgers | Kernel Data routes in-memory; Apple Silicon NIP-90 Compute beta live with subsidized 2-sat onboarding jobs (`214`). |
| **2026-03-17 – 2026-03-22** | `cdf3635d5d` .. `1e3869f710` (Ep `215`) | **Autopilot Data Market**, `proto/openagents/data/v1/data.proto`, **`NIP-DS v1`** (`30404`–`30407`) + **`DS-DVM`** (`5960`/`6960`/`7000`), `autopilotctl data-market` | **Full live Spark-paid & Damus/Primal relay-only E2E verified** (`9c1394157e`, `0e4e077de6`); `/v1/kernel/data/*` retired; Ep `216` pauses market rollout for Psionic due to missing external buyers. |
| **2026-06-09 – 2026-07-19** | `ec5beb6779` .. `b3818e3ef1` (Eps `228`–`247`) | `@openagentsinc/nip90`, Cloudflare `NostrRelayDO`, `scripts/nip-ds.ts`, Pylon `5050` & `NIP-LBR` (`5934`), **Khala Trace Upload API** (`0229`), Free-Tier Disclosure | `NIP-LBR` settles 1-sat scoped labor job (`#4777`); Tassadar settles 1,020 real Spark sats (`238`); Khala D1/R2 trace upload & 422 secret tripwire live, **0 sats paid for traces** (`pylon.data_trace_revenue.v1` never green). |
| **2026-08-03 – 2026-08-05** | `514b47bdac`, `5a10e90483` (Eps `266`, `267`) | `NIP90-MIGRATION.md`, **Immortal `NIP-MKT v0.1`** (`39600–39660`), `/demo` WebGPU WASM swap UI | Freezes NIP-90 after upstream deprecation & Boltz shutdown; introduces private NIP-59 negotiated market state machines & verify-before-fund client rules. |
| **2026-09-18 – 2026-10-13** | `dabc08102f`, `7496608907`, `951d2ac1e0` (Eps `286`–`289`) | 149-NIP tree (`nips/openagents/*`: `NIP-MKT v1` `3192`/`30192`/`3188`, `NIP-CJ`, `NIP-ATIF` `3198`/`3199`, `NIP-X402`, `NIP-KB`, `NIP-EVAL`); **`NIP-DS v2` pay-to-decrypt plan** | Rust proves ~85–90% of 149 NIPs (`#9524` NIP-90 compat, live `NIP-CJ`, `crates/atif-nostr`, Signet `x402`); `NIP-DS v2` preimage-key-release spec written 14 days before Oct 27 Nuke. |
| **2026-10-27 – 2026-12-15** | `0b401561a0` .. `523455934d` (Eps `294`, `295`, `305`) | **Coax Nuke**; 104-ch Nostr Book (`Ch 65` NIP-90, `Ch 66` Markets, `Ch 80` MKT/LAB, `Ch 83` ATT/VAULT); native `gpt-oss-20b` NIP-90 Pylon; `/markets`; **Sovereign 2-of-3 FROSTR NIP-90 Compute DVM** (`321c356084`) | 100% `#authority` mutant-killed Coax codecs; live cloud NIP-90 `5050` GPT-OSS serving (`598d0677ee`); PirateFace BEP-52 model torrents shipped (`305`); FROSTR Taproot NIP-90 DVM MVP tested (`9736`). |
| **2026-12-17 – 2026-12-18** | `4e8ff27cb4` .. `7b29cdc9ac` (`#14812`–`#14816`) | Wave 1–4 **Psionic Code Monorepo Refocus** & standalone repo extractions (`coax-nostr`, `coax-bitcoin`, `coax-coder`, `coax-runtime`, `worlds`) | v1.0 anchored on USD credits (`usd_micros`), `PsionicEngine`, owner-encrypted `ATIF-v1.8` traces, BEP-52 + `NIP-35` NostrFace swarms, Confidential `--zdr`, and USD LoRA author royalties. |

---

## Evolution of Data-Market Commodities & Mechanics

### Seven Generations of Envisioned Commodities
1. **Unsealed Public Documents, Book Scans & OSINT (`009`–`046`, `146`–`155`):** Court depositions (`EpsteinSleuth`), crowdsourced physical book page photos at 5 sats/page (`147`), and eyewitness intelligence (`154`).
2. **Machine-Payable Web Scrapes & Context Feeds (`062`–`070`, `141`–`144`):** URL-to-Markdown WASM scrapers behind L402 `402 Payment Required` gates and whitelisted MCP local resources.
3. **Vector Embeddings & Collaborative Knowledge Graphs (`013`–`023`, `122`, `125`, `155`, `074320b10b`):** Swarm embeddings over NIP-90 (`kind:5103` `oa.embeddings.v1`), repository GraphRAG, and `NIP-32`-labeled Nostr knowledge graphs.
4. **Verified Synthetic Training & Physics Data (`148`, `docs/kernel/compute-synthetic-data.md`):** Genesis 4D robotics trajectories and kernel `ComputeSyntheticDataJob` batches scored by `verification_eval_run_id`.
5. **Redacted Coding-Agent Session Transcripts / Trajectories (`200`, `213`, `215`, `228`, `237`, `db7094b34d`, `951d2ac1e0`):** Local `Claude Code`, `Codex`, `Cursor`, `Autopilot`, `Coder`, and `Psionic Code` histories converted into `ATIF-v1.7`/`ATIF-v1.8`, scrubbed of secrets/PII, digest-pinned, and sold as `conversation_bundle` datasets (`NIP-DS`) or contributed for RL/executor training (`Tassadar`, `Khala`, `/rsi`).
6. **Trace-Derived Executable Capabilities & Held-Out Evals (`242`, `245`, `269`, `286`–`289`):** Distilling solved debugging sessions into reusable WASM plugins, DSPy/Blueprint signatures, `NIP-KB` entries (`3190`), `NIP-OPT` tuning records, and two-arm `NIP-EVAL` test suites (`3189`) that earn usage royalties only when proven on held-out tasks.
7. **Content-Addressed BEP-52 Model/Dataset Swarms & Surgical LoRAs (`305`, `swarmDualLedgerSettlement.ts`):** Merkle-verified BitTorrent v2 (`btmh`) model and dataset packs indexed on PirateFace + NostrFace (`NIP-35` `kind:2003`), paired with bounded-null-space surgical LoRA adapters earning up to `25%` per-inference royalties.

### Six Architectural Shifts in Settlement, Privacy & Verification

```
[1] Public RAG + Custodial Sats (2023–2024)
      Uploaded PDFs public; 3 sats/msg platform sweeps (80/20 creator split)
            │
            ▼
[2] Stateless L402 + Open NIP-90 Broadcast DVMs (2024–early 2026)
      HTTP 402 Macaroons + NIP-90 kinds 5050/5103/5930–5940 + Spark wallets
            │
            ▼
[3] NIP-DS v1 Catalog + DS-DVM Relay-Only Commerce (March 2026)
      30404 Listing (SHA-256 x) + 30406 Offer + 5960/7000/6960 + 30407 Contract
      + NIP-44 encrypted delivery pointers + Spark mainnet pay-before-delivery
            │
            ▼
[4] Two-Tier Consent: Free (Scrubbed ATIF) vs. Paid Confidential ZDR (June 2026)
      Fail-closed 422 secret tripwire; GCP Confidential Space (TDX + H100 CC)
            │
            ▼
[5] NIP-90 Freeze -> NIP-MKT Private 3188 + NIP-DS v2 Pay-to-Decrypt (Aug–Oct 2026)
      Drops public 30407 buyer leak & NIP-90 jobs; x402 fixed-price OR negotiated
      BOLT11 preimage atomically releasing decryption key + cryptographic fraud proof
            │
            ▼
[6] v1.0 USD Credits + Owner-Encrypted ATIF-v2.0 + BEP-52 Swarms (Dec 2026 HEAD)
      AES-256-GCM owner-encrypted traces by default; BEP-52 + NIP-35 P2P distribution;
      OA3E PQ-E2EE + --zdr VRAM zeroing; USD microdollar N-leg LoRA author royalties
```

---

## Current `origin/main` (`7b29cdc9ac`) Inventory vs. Historical / Extracted Locations

### A. Live in `origin/main` Today (`2026-12-18`)

| Subsystem | Live Paths in `origin/main` | Role & Current Enforcement |
| --- | --- | --- |
| **Owner-Encrypted `NIP-ATIF` & Sovereign Identity (`NIP-98`, `NIP-AGENT`)** | `apps/web/src/server/AtifPrivacyService.ts`, `NostrIdentityService.ts`, `routes/nostrIdentityRoutes.ts`, `packages/shared/src/sovereign-identity.ts` | Mounted in `apps/web`: `NIP-98` (`27235`) login, `NIP-AGENT` (`30187`) export/import, `NIP-ATIF` (`3198`/`3199`) `AES-256-GCM` owner-encrypted export (`ownerEncryptedDefault: true`), and fail-closed `allowRedactedEvalSharing: false` consent gate. |
| **Encrypted `ATIF-v2.0` Trace Archive & Psionic Code `/export`** | `apps/web/src/server/TraceArchiveStore.ts`, `traceArchiveCrypto.ts`, `routes/traceRoutes.ts`, `apps/psionic-code/src/chat/atif.ts`, `modes/exportCli.ts`, `packages/shared/src/atif-traces.ts` | Convex `atifTraces` / `atifTraceUploads` / `atifTraceUploadChunks` with VaultCryptoV2/KMS encryption (`/api/v1/traces/*`) and secret-scrubbed `/export --atif` in `psionic-code`. |
| **Local Session-History Sanitizer & Trajectory Mining** | `runtime/local/session-history/{atif-convert,redact-trajectory,journal,antigravity,claude-history}.coax`, `evals/session-history/` (`27` tasks) | `#authority` `redact-trajectory.coax` enforces **default-OFF** dual (global + workspace) consent and fail-closed secret/PII refusal; converts 5 local harness formats into `ATIF-v2.0`. |
| **`openagents-swarm` BEP-52 BitTorrent + PirateFace + NostrFace (`NIP-35`)** | `runtime/local/*` (`21` Coax files), `docs/pirateface-integration.md`, `packages/agent/src/sidecars/{piratefaceClient,nostrfaceClient,swarmOperations}.ts`, `apps/desktop/src/main/psionic/`, `apps/web/src/server/mesh/` | Native Coax BEP-52 Merkle-verified P2P engine + HF HTTP Range fallback; parses/signs `NIP-35` `kind:2003` (`"model" \| "dataset"`) & `kind:2005` swarm health and `kind:30200` `NIP-PYLON` `btmh` beacons. |
| **Confidential Cloud (`--zdr`) & USD N-Leg LoRA Royalty Settlement** | `apps/web/content/docs/models/confidential-cloud.md`, `apps/web/src/server/lib/oaciSwarmDispatch.ts`, `swarmDualLedgerSettlement.ts`, `packages/shared/src/behavioral-surgery.ts` | Post-quantum `OA3E` + `openagents.att.v2` TEE verification + `--zdr` VRAM scrubbing; `swarmDualLedgerSettlement.ts` conserves integer `usd_micros` across worker, coordinator, validator, **`lora_author` (`<= 2500 bps`)**, and platform. |
| **Psionic Code `/rsi` & RSI Specs** | `apps/psionic-code/src/chat/{rsiMode,rsiCloud}.ts`, `docs/rsi/{README,MASTER_SPEC}.md`, `protocols/proto/coder/rsi-service-v1.json` | 3-split (`Dev / Confirm / Vault`) anti-Goodharting trajectory/eval self-improvement loop (`L-A..L-F`). |
| **Registered Protocol Wire Contracts (`197` shapes)** | `protocols/proto/nostr/`, `coder/{consent-memory-ledgers-v1,environment-transcript-v1alpha1,nostrface-nip35-interop-v1,rsi-service-v1}.json`, `coax-native/{knowledge-v1alpha1,capability-payout-v1,capability-receipt-v1}.json`, `psionic/author-royalty-v1.json`, `pay/usd-credit-v1.json`, `data/asset-profiles.pb` | Enforced zero-drift by `scripts/proto.sh check` and `./vendor/coax/coax/web/tool.sh wire-check`; `@coax/nostr/*` and `@psionic/peer/author-royalty-wire.coax` pinned in `vendor/coax` (`4a53909d0d`) & `vendor/psionic` (`48da79b19d`). |

### B. Historical / Extracted Artifacts & Exact Git Recovery Commands

Nothing in Git history was lost; standalone domains were split into dedicated repositories on 2026-12-17 (`#14813`–`#14816`) or preserved at exact pre-reset commits:

| Historical System | Standalone Repo (if Extracted) | Exact Local Git Inspection Command |
| --- | --- | --- |
| **Peak `crates/marketplace` (96 files: data, trajectories, sybil, redaction)** | *(Pre-reset Rust history)* | `git ls-tree -r b8de3c5181 crates/marketplace/` |
| **Bazaar NIP-90 Agent Jobs (`5930–5933`)** | *(Pre-reset Rust history)* | `git show ca98714560` |
| **Swarm Embeddings NIP-90 (`5103`)** | *(Pre-reset Rust history)* | `git show 074320b10b` |
| **`NIP-DS v1` Full Specification (`30404`–`30407`, `5960`/`6960`/`7000`)** | *(Pre-reset Rust history)* | `git show 7a1db3a88a:crates/nostr/nips/DS.md` |
| **Autopilot Relay-Only Paid Data Market (`nip_ds.rs`, panes, headless, audits)** | *(Pre-reset Rust history)* | `git show 1e3869f710^:apps/autopilot-desktop/src/panes/data_market.rs` and `git show 0e4e077de6:docs/audits/2026-03-22-relay-only-headless-data-market-paid-e2e-audit.md` |
| **`openagents.data.v1` Protobuf Contract** | *(Pre-reset Rust history)* | `git show 3a43b950c0:proto/openagents/data/v1/data.proto` |
| **Khala Authenticated Trace-Upload Data Market (`0229` D1 + routes)** | *(Pre-reset TS/Worker history)* | `git show db7094b34d` and `git show b2d9ddd941:docs/traces/README.md` |
| **Immortal `NIP-MKT v0.1` (`39600–39660`) & `/demo` Swap UI** | `OpenAgentsInc/immortal` | `git show 5a10e90483` |
| **149-NIP Tree & Gen-2 `NIP-MKT v1`, `NIP-ATIF`, `NIP-KB`, `NIP-X402`** | `OpenAgentsInc/coax-nostr` | `git show f0a4ec2000:nostr/nips/openagents/README.md` |
| **`NIP-DS v2` on `NIP-MKT` with Pay-to-Decrypt Plan** | *(Pre-Nuke Pro plan)* | `git show 951d2ac1e0:docs/pro/nostr.md` |
| **104-Chapter *Nostr From Scratch* Book & `#authority` Coax Examples (`Ch 65` DVMs, `Ch 66` Markets, `Ch 80` Labor/MKT, `Ch 83` ATT/Vault)** | **`OpenAgentsInc/coax-nostr`** (public) | `git show 7a16617b4e^:docs/books/nostr/ch065-data-vending-machines.md` and `git show 7a16617b4e^:protocols/nostr/examples/data-vending.coax` |
| **Encryption & Zero Data Retention (`06-zero-data-retention-zdr.md`)** | **`OpenAgentsInc/coax-nostr`** (public) | `git show 7a16617b4e^:docs/encryption/06-zero-data-retention-zdr.md` |
| **Coax CLI/Daemon & Bitcoin/Spark Payout Runtimes** | **`OpenAgentsInc/coax-runtime`** & **`OpenAgentsInc/coax-bitcoin`** (public) | `git ls-tree -r fb89358cb6^ runtime/pay/ apps/cli/` |
| **Sovereign 2-of-3 FROSTR Bifrost & Paid NIP-90 Compute DVM (`nip90ComputeDvm.ts`)** | *(Wave 1 pruned history)* | `git show 321c356084:packages/agent/src/sovereign/nip90ComputeDvm.ts` and `git show 523455934d` |
| **Gateway Darklit v2 `/markets` Page & `pylonSellerEarnings`** | *(Wave 4 pruned history)* | `git show f8241e4b2e` |

---

## Five Hard-Won Lessons Across Three Years of Data & Compute Markets

1. **Supply Is Trivial; External Buyer Demand Is the Only Real Bottleneck (`138`, `174`, `213`–`216`, `226`, `247`).** Across GPUtopia, Onyx DVMs, Autopilot's NIP-DS Data Market, and Pylon, onboarding sellers to publish listings or click `"Go Online"` was consistently easy, whereas competing with subsidized frontier clouds without organic end-buyers left OpenAgents as the sole monopsony buyer (`226`: *"no one else is buying it. We're the only buyer... The price of it is zero"*).
2. **Protocol Plumbing Cannot Substitute for Product Demand (`100`, `138`, `216`, `234`).** Shipping WASM registries, Nostr event schemas, and minute-by-minute Lightning payouts ahead of indispensable daily workflows repeatedly stalled adoption; Episode `234`'s *Product Promises* audit institutionalized machine-readable `GREEN / YELLOW / RED` truth-telling after exposing that `pylon_data_trace_revenue_v1` had zero settled sales.
3. **Data Requires "Pay-Before-Reading" With Atomic Key Release, Not Post-Acceptance Invoices (`9c1394157e`, `951d2ac1e0`).** Unlike agent labor (`NIP-LAB`) where a buyer inspects a test receipt before paying, **plaintext bytes cannot be un-read once delivered**. `NIP-DS v1` leaked buyer/amount metadata in public `30407` contracts and relied on seller honesty after Spark payment; `NIP-DS v2` (`951d2ac1e0`) solved both by keeping negotiations inside `3188` NIP-44 envelopes and tying symmetric ciphertext decryption atomically to the Lightning BOLT11 payment preimage, making `(key + ciphertext + seller signature on x)` self-contained fraud proof if the decrypted digest mismatches `x`.
4. **Central Coordinators & Unauthenticated Relay Semantics Create Systemic Fragility (`266`, `267`, `ch065`, `ch080`).** Overloading generic `NIP-90` job kinds (`5000–7000`) blurred discovery, quoting, contracting, and settlement, while Boltz's August 2026 shutdown (`266`) proved that a single coordinator or monoculture binary becomes an ecosystem kill-switch. Relays must carry **transport only**, while skeptical clients verify digests, signatures, timelocks, and TEE attestations (`openagents.att.v2`) end-to-end.
5. **Raw Trajectories Overfit or Leak Without Fail-Closed Redaction & Held-Out Vault Evals (`db7094b34d`, `288-prep`, `288-draft`, `docs/rsi/`).** Server-side silent redaction is unsafe (callers must scrub locally and servers must fail closed with `422` if any secret survives, as in `atifTraceTripwire` and `redact-trajectory.coax`), and trace-derived skills/adapters fail to generalize unless scored on **blind, held-out confirmation/vault splits** (`Dev / Confirm / Vault`) independent of the tasks they were mined from.
