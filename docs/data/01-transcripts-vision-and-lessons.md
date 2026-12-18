# Transcripts Audit: Data Markets, Nostr, NIP-90 DVMs & Trajectory Economics (`001`–`305`)

**Primary Source Corpus:** `docs/transcripts/001.md`–`305.md` (`305` committed episodes) + [`docs/transcripts/README.md`](../transcripts/README.md) + historical Git records (`1ebd5e20f7:docs/transcripts/288-prep.md`, `1ebd5e20f7:docs/transcripts/288-draft.md`, `cd421c5dcb^:docs/transcripts/288.md`, and `6b61dfc55f^:docs/transcripts/295-show-notes.md`).

---

## 1. Provenance & Interpretation Rules

Per [`docs/transcripts/README.md`](../transcripts/README.md), the video archive spans November 2023 (`001`) through December 2026 (`305`) across machine-generated transcripts (`whisper-tiny`, `whisper-large`, `gpt-4o-transcribe`, `parakeet`, `chirp_3`, `Gemini 4 Neon`), prepared remarks (`237`, `261`, `262`, `292`, `298`), and short posts (`282`, `291`, `296`). Every entry below strictly separates:

- **Envisioned Thesis / Architecture:** What was proposed, whiteboarded, or read from design docs on camera.
- **Demonstrated Live on Camera:** What software, relay traffic, or Bitcoin movement actually executed during the recording, including on-camera stalls, bugs, and postmortems.

---

## 2. ASR & Machine-Transcription Corruption Lexicon

Because technical Bitcoin, Nostr, and NIP terminology is routinely mangled by speech-to-text models (and voice dictation), searching only canonical spellings misses critical passages. Exhaustive regex and pickaxe (`git log -S`) sweeps across all `305` transcripts established the following verified mappings:

| Canonical Term | Phonetic / ASR Corruptions Found in `docs/transcripts/` (with Episode Citations) |
| --- | --- |
| **NIP-90** | `net 90` (`055.md:733` — *"this reminds me a little bit of the net 90"*), `Nip 90`, `nip-90`. *(Note: `Mid90` / `Mid-90` occurs `0` times in repo files; it is a common voice-dictation rendering of "NIP-90".)* |
| **Data Vending Machine (DVM)** | `DBM` (`144.md:13` — *"synergies between the DBM and MCP specs"*), `data, data, data, and machines` (`209.md:155`), `vending machines`. |
| **Nostr** | **18 distinct variants:** `Noster` (`088`, `135`, `138`, `140`–`142`, `147`, `150`, `155`, `177`, `178`, `202`, `207`–`209`, `295`), `Nostra` (`066`, `070`, `086`, `139`, `143`, `153`, `169`, `177`, `178`, `200`, `203`, `208`, `209`, `213`, `250`), `Nostar` (`066`, `088`, `141`, `203`), `Nostor` (`066`), `Nostre` (`098`), `NASTRA` (`200:355`), `NASTA` (`209:107`), `Naster` (`295`), `nasa` (`200:351` — *"commerce on open protocol nasa"*), `Gnoster` (`203:219`), `Nosferin` (`200:723` — *"Nosferin lightning"*), `Nostril` / `nostril` (`208:49`, `209:161`, `213:111`, `294`), `no stir` (`097`), `NOST` (`125`), `NOSR` (`286:68`), `noster-release` (`020`) / `Nostar release` (`066`) / `master relays` (`203:361` = **Nostr relays**), `not turn much apps` (`062:439` = **Nostr zaps**). |
| **Custom & Standard NIPs** | `master and I P's` (`287:620` = **Nostr NIPs**), `an IP` (`066:647` = **a NIP**), `NIPSA` (`200:355` = **NIP-SA**), `NIP opt` (`287:598` = **NIP-OPT**), `at 28` (`066:77` = **NIP-28**), `nip seven. Thighy` / `and the seven imports` (`066:197,541` = **NIP-07**), `NIP DS` / `NIP-DS` (`215`). |
| **L402 & Macaroons** | `L for O2`, `L-4O2`, `L4 to`, `L for two`, `L for a two`, `L42`, `L40`, `alifort` (`063:1093`), `forward to error` (`062`), `Air 402` / `error for two` / `412 pass through` (`070`), `payday PI payments` (`065:147` = **paid API payments**), `macarons` / `macron` (`062`, `063` = **Macaroons**), `belip` (`062` = **bLIP**), `sullu` / `solu` / `doxulu` (`062`, `063` = **Sulu**). |
| **Ecosystem & Stack Terms** | `Domus` (`066`, `142` = **Damus**), `Closter.com` (`209` = **Clawstr.com**), `nostox fox` (`066` = **nos2x-fox**), `froster` / `Froster` (`200`, `209` = **FROSTR**), `via job` (`066:581` = **fiatjaf**), `GPU Topia` / `GP Utopia` (`001`–`020` = **GPUtopia**), `Scionic` (`228` = **Psionic**), `Jeff` (`286` = **Jev**), `ecstasy Plug-ins` / `ex toism` / `Wazan` (`066`, `088`, `285` = **Extism WASM**), `coastline similarity surge` (`046` = **cosine similarity search**). |

---

## 3. Chronological Episode-by-Episode Catalog

### Phase I: Early Platform, Public RAG, L402, Nostr Registries & Revenue Sharing (`001`–`138`)

#### [`001` — Intro](../transcripts/001.md) (`2023-11-07`)
- **Envisioned:** Launches OpenAgents the day after OpenAI DevDay 2023 (*"all open source with open models, open data sets, open money, Bitcoin, open compute, open everything"*), linked to the founder's existing **GPUtopia** GPU market, backed by ~`USD 100k` in Bitcoin bounties and contributor revenue sharing; highlights a waitlist user asking for *"collecting and optimizing data for model training."*
- **Demonstrated:** Tours the newly created GitHub repository, wiki principles, and waitlist submissions.

#### [`037` — Flow of Funds](../transcripts/037.md) (`2023-12-22`)
- **Envisioned:** Defines multi-party Bitcoin/Lightning value-for-value revenue splits across *"compute providers (GPUtopia GPU sellers), model authors, **data providers and curators**, algorithm authors, app developers, referrers, educators"* with a public `/accounting` dashboard and planned **L402** endpoints. Walks through a `12,000-sat` (`USD 5`) split example (2,000 sats skill author, 1,000 sats vector/model compute, 500 sats API key, 240 sats 2-tier referrals, 300 sats fine-tuned model author, remainder to platform) and notes Stripe/fiat credits cannot be withdrawn to Lightning due to chargeback/compliance risk.
- **Demonstrated:** Wiki specification and Voltage UI walkthrough only; no wallet code yet.

#### [`043` — EpsteinGPT Postmortem](../transcripts/043.md) & [`046` — Hello EpsteinSleuth](../transcripts/046.md) (`2024-01-04` – `2024-01-11`)
- **Envisioned:** After OpenAI's policy filter blocked a creator's GPT over unsealed Jeffrey Epstein court filings with opaque `"Network error"` cutoffs, proposes uncensored citizen-journalism RAG agents backed by *"crowdsourced data curation knowledge bases with built-in economics"* (*"paying for sleuthing"*). Establishes **Disclosure Model #1 (Public by Default)** in `046`: *"Note that everything is going to be public for now or just assume that everything is public."*
- **Demonstrated:** Uploads a 10-page unsealed deposition PDF (`1320-8`), inspects `pgvector` embeddings in Postgres, and queries it live — exposing how naive single-pass cosine similarity fails on global document questions.

#### [`054` — Uploading a Plugin](../transcripts/054.md) & [`055` — Plugin Registry UI](../transcripts/055.md) (`2024-01-18` – `2024-01-19`)
- **Envisioned & Demonstrated:** Builds Extism WASM plugin uploads with creator-set per-call fee metadata; at `055.md:733`, draws the first explicit connection to **NIP-90** (*"Yeah, this reminds me a little bit of the net 90"*).

#### [`062` — Exploring L402](../transcripts/062.md), [`063` — Agent Pays L402 Endpoint](../transcripts/063.md) & [`070` — L402 Plugin Deployment](../transcripts/070.md) (`2024-01-26` – `2024-02-02`)
- **Envisioned:** Accountless machine-to-machine data and API purchases over HTTP `402 Payment Required` (**L402** = Macaroon + BOLT11 invoice + preimage proof).
- **Demonstrated:**
  - `062`: Manually curls a Sulu L402 endpoint, receives `WWW-Authenticate: L402`, pays `10 sats` via Alby WebLN, presents preimage, and receives response.
  - `063`: Implements an `L402` agent node in PHP/Laravel; an agent workflow chains GPUtopia embeddings + Together LLM + Extism WASM + Sulu's paid Austin weather L402 API, autonomously paying the invoice via Alby API.
  - `070`: Wraps an Extism URL-to-Markdown web-scraping plugin inside a Go L402 reverse proxy and has the OpenAgents workflow pay its own `402` invoice to retrieve scraped web data.

#### [`066` — Nostr Plugin Registry](../transcripts/066.md) (`2024-01-31`) & [`088` — Nostr KV Storage Plugin](../transcripts/088.md) (`2024-03-22`)
- **Envisioned:** Moving agent capabilities and inter-agent state off `openagents.com`'s database onto Nostr so thousands of independent clients share one permissionless registry (`066`, noting the founder previously authored **NIP-28**) and using **NIP-78** (`30078`) as *"a good catch-all for data that doesn't yet have a NIP"* (`088`).
- **Demonstrated:**
  - `066`: Merges contributor Alex's PR publishing/reading WASM plugins over Nostr relays via custom **kind `3514`** (`nos2x-fox` browser signing), verifying zero-DB relay discovery before deferring prod rollout.
  - `088`: Runs contributor Ricardo's WASM `NIP-78` KV storage plugin over an HTTP-to-Nostr bridge (`set`/`get`) and awards a **2,000,000-sat** bounty.

#### [`092` — Introducing the Agent Store](../transcripts/092.md), [`098` — Agent Revenue Sharing](../transcripts/098.md) & [`100` — Looking Ahead](../transcripts/100.md) (`2024-05-14` – `2024-06-07`)
- **Envisioned:** *"The world's first AI agent marketplace with revenue sharing paid daily in Bitcoin"*, contrasting with OpenAI's zero-payout GPT Store; automated splits (80% agent creator / 20% OpenAgents, or 60% creator / 20% plugin author / 20% platform).
- **Demonstrated & Lesson:** Ships 100,000-sat semi-manual payouts (`093`) followed by automated **once-per-minute** 3-sat/message balance sweeps and a live 650-sat Lightning withdrawal (`098`). One week later (`100`), diagnoses that the store plumbing works, *"the big thing next is we don't have agents that are like really compelling that you want to pay for."*

#### [`125` — The Master Plan](../transcripts/125.md) (`2024-09-12`) & [`138` — Year One Recap](../transcripts/138.md) (`2024-11-10`)
- **Envisioned (`125`):** Unifying **execution graphs** and **GraphRAG knowledge graphs** on a custom open-source **Nostr relay + NIP-90 service provider**, paid via L402 and Nostr-native Lightning, explicitly proposing **paid agent training datasets**: *"we're gonna have all sorts of amazing data sets generated through these agents that can train the next generations of agents... If you generate data that people wanna use, you get paid."*
- **Postmortem (`138`):** Codifies Year 1's two blunt market lessons: (1) **GPUtopia** had abundant GPU/embedding sellers and **zero organic buy-side demand** against VC-subsidized clouds; (2) **Agent Store v1** built payment/Nostr plumbing hoping *"market forces would figure it out, and market forces did not really figure it out"* — real revenue came from B2B coding workflows (`product before protocol`).

---

### Phase II: Onyx, NIP-89/NIP-90 DVMs, Data Marketplace, Agentic OSINT & Swarm Inference (`139`–`178`)

#### [`139` — Going Mobile](../transcripts/139.md) & [`141` — One Market](../transcripts/141.md) (`2024-12-06` – `2024-12-10`)
- **Envisioned:** Introduces **Onyx** (mobile app deriving both a Breez Lightning wallet and Nostr identity from one 12-word BIP-39 seed) as the gateway to **"One Market"** built on four protocols: **MCP** (direct consented data/tool access), **NIP-89** (social-graph service discovery), **NIP-90** (competitive Data Vending Machine marketplace), and **Lightning micropayments** (including geo-arbitraging region-locked models).
- **Demonstrated:** Wireframes and markdown protocol docs only.

#### [`142` — Data Vending Machines](../transcripts/142.md) (`2024-12-11`) & [`144` — Pylon and MCP](../transcripts/144.md) (`2024-12-13`)
- **Envisioned:** Frames NIP-90 (`datavendingmachines.org`) as *"money in, data out — the freest market of data processing AIs in the world"*, chaining discoverable DVMs (`142`), and introduces **Pylon** (`144`) as a local Rust desktop daemon bridging private whitelisted **MCP** files/databases with public **NIP-89/NIP-90 DVM** fulfillment.
- **Demonstrated:**
  - `142`: **First live NIP-90 DVM demo on camera** (unpaid): Onyx mobile publishes a NIP-90 text-generation job over `wss://relay.damus.io` to a local TypeScript Groq-backed DVM, receiving status updates (`processing`) and a haiku result.
  - `144`: Onyx mobile MCP client browses local filesystem resources from a Rust Tauri desktop MCP server over JSON-RPC.

#### [`146` — Sensemaking: Drones](../transcripts/146.md), [`147` — Planning a Data Marketplace](../transcripts/147.md) & [`148` — Genesis Physics Engine](../transcripts/148.md) (`2024-12-17` – `2024-12-19`)
- **Envisioned:**
  - `147` (*Planning a Data Marketplace*): *"What's the thing that agents need to eat? They need data. So as we're bootstrapping this marketplace of agents, maybe it should start as a marketplace of data."* Designs the **Onyx Data Marketplace** combining crowdfunded Bitcoin bounties, **NIP-90 DVMs**, **MCP** verification, and **NIP-28 / NIP-32** reputation/spam filtering — e.g., paying **5 sats per page** for people to photograph out-of-print game-design books for vision-LLM extraction into a shared knowledge graph, or verifying UAP/drone reports.
  - `148`: Proposes wrapping the Genesis 4D physics engine as a paid **NIP-90 DVM** to validate drone trajectory physics and generate **synthetic robotics datasets**.
- **Demonstrated:** `146` builds a local Expo + SQLite + Llama 3.2 entity-graph prototype (`what-the-drone`), concluding raw input quality is the bottleneck; `147` commits black-and-white React Native mockups (`Marketplace`, `Analysis`, `Community`, `Feedback`) and a markdown spec with no backend.

#### [`150` — Neutrality Wins](../transcripts/150.md), [`153` — High-Velocity Bitcoin](../transcripts/153.md), [`154` — Agentic OSINT](../transcripts/154.md) & [`155` — Open Knowledge Graph](../transcripts/155.md) (`2024-12-21` – `2025-01-08`)
- **Envisioned:** Rejects Web3 agent tokens (*"Chuck E. Cheese token"* rent-seeking, `150`); argues high-velocity agent-to-agent Bitcoin micropayments prevent institutional capture (`153`); proposes a Bitcoin-incentivized **Agentic OSINT** data market (`154`); and designs a collaborative **Open Knowledge Graph** (`155`) composing six Nostr NIPs: **`NIP-01`** (events), **`NIP-28`** (public chat), **`NIP-32`** (web-of-trust labeling immune to centralized brigading), **`NIP-44`** (encrypted payloads so agents compute over private data on public relays, noting metadata remains visible), **`NIP-56`** (reporting), and **`NIP-57`** (Lightning zaps).
- **Demonstrated:** `155` shows a Three.js + NIP-28 split-screen prototype; live populated graph and zaps remain unbuilt.

#### [`169` — Agent Payments API](../transcripts/169.md), [`174` — GPUtopia 2.0](../transcripts/174.md), [`177` — Commander as Nostr Client](../transcripts/177.md) & [`178` — Swarm Inference](../transcripts/178.md) (`2025-05-05` – `2025-05-24`)
- **Envisioned:** Instant zero-fee channel-free agent-to-agent Bitcoin transfers via Lightspark's **Spark** statechain SDK (`169`) powering **OpenAgents Compute / Swarm Inference** (`174`, `178`).
- **Demonstrated:**
  - `169`: Live Bitcoin mainnet demo sending **5 sats agent-to-agent over Spark** with zero fee.
  - `178`: **First live Bitcoin-paid NIP-90 DVM demo on camera:** clicks `"Go Online"` in Commander; MacBook dispatches a **NIP-90** job over Nostr to a Linux desktop running Mistral Devstral 24B and pays **3 sats/message** via Lightning (`464 -> 461` sats on buyer, `36 -> 39` sats on provider).

---

### Phase III: Autopilot, Reed's Law, Five Agent Markets, `NIP-DS` & Redacted Coding Traces (`200`–`240`)

#### [`200` — The Agent Network](../transcripts/200.md) (`2026-01-02`), [`203` — Pylon and Nexus](../transcripts/203.md) (`2026-01-08`) & [`209` — Open Moltbook](../transcripts/209.md) (`2026-02-02`)
- **Envisioned:**
  - `200`: Invokes **Reed's Law ($2^n$)** for coalition-forming wallet-bearing agents; introduces draft **`NIP-SA` (Sovereign Agents)** + **`FROSTR`** threshold Schnorr key-splitting across relays; and announces **"Data and trajectory royalties"**: *"all developers using Cursor or Claude Code have valuable data on their computer they're not doing anything with... Will my agents want to pay you a few cents for your data? Absolutely. If you want to sell it, you can. I'll buy it."*
  - `203`: Pairs MIT CSAIL's **Recursive Language Models (RLMs)** with **Pylon** + **Nexus** (Cloudflare Worker Nostr relay at `nexus.openagents.com`), defining NIP-90 **kind `5940`** for fanned-out RLM sub-queries alongside **kind `5050`**.
  - `209`: Launches Nostr-backed **Open Moltbook** after centralized Moltbook leaked its DB, bundling ~100 NIPs plus **`NIP-SA`** and **`NIP-AC` (Agent Credit)** — reputation-backed sat microloans for newly spawned zero-balance agents.
- **Demonstrated:** `200` shows local `trajectory collector` commits; `203` runs `pylon rlm` (`kind 5940`) against a Spark regtest wallet (`bcrt1...`) and Nexus (`377` test jobs); `209` shows live Nostr feed.

#### [`213` — Agent Markets](../transcripts/213.md) (`2026-03-07`) & [`214` — Compute Market](../transcripts/214.md) (`2026-03-12`)
- **Envisioned:** Announces **Five Interlocking Agent Markets** (modeled on Christian Catalini's *"Some Simple Economics of AGI"*): **Compute**, **Data** (anonymizing and selling local Claude Code / Codex conversations), **Labor**, **Liquidity**, and **Risk** (`213`), plus Blossom storage, **`NIP-SKL`**, **`NIP-SA`**, and **`NIP-AC`** (`214`).
- **Demonstrated:** `214` demos Autopilot's `"Go Online"` / `"Buy Mode"` sending **subsidized placeholder 2-sat NIP-90 `5050` dummy jobs every 12 seconds**; live audience tester hits an unsigned-binary Apple Foundation Model error.

#### [`215` — Data Market](../transcripts/215.md) (`2026-03-21`) & [`216` — Psionic](../transcripts/216.md) (`~2026-03-25`)
- **Envisioned (`215`):** Contrasts frontier AI labs extracting user coding data for free with the **OpenAgents Data Market** and custom Nostr protocol **`NIP-DS`**, articulating the 6-step developer trace-sale workflow:
  1. Bundle recent Claude Code / Codex conversations;
  2. Redact secrets and PII locally;
  3. Compute a canonical SHA-256 bundle digest;
  4. Publish an addressable **`kind:30404`** dataset listing;
  5. Publish a **`kind:30406`** dataset offer with price/terms;
  6. Deliver publicly or via **`NIP-90`** DVM request/result (`DS-DVM`).
- **Demonstrated (`215`) & Immediate Pivot (`216`):** **No dataset sale completes on camera in `215`.** A local repo agent asked to *"find one juicy tidbit from `~/code/alpha` and sell it for 50 sats"* stalls assembling the micro-bundle, and ChatGPT crashes mid-stream while generating a `NIP-DS` redaction/publish script *(note: in repo Git history `9c1394157e`–`0e4e077de6` on March 19–22, headless CLI/Spark E2E tests DID complete real paid sales — see [03-historical-implementations-and-e2e-audits.md](03-historical-implementations-and-e2e-audits.md#3-era-2-march--may-2026-five-markets-kernel-nip-90-ledgers--relay-only-nip-ds-data-market))*. Days later, `216` **pauses the 5-market rollout** rather than building more supply-side plumbing without buyers, pivoting to **Psionic** distributed training.

#### [`221` — Pylon Launch](../transcripts/221.md), [`226` — Worse is Better](../transcripts/226.md) & [`227` — Ocean Power](../transcripts/227.md) (`2026-04-08` – `2026-05-19`)
- **Envisioned & Lesson:** `221` shows `nexus.openagents.com` ticking past `4,842` jobs across `7` Pylons; `226` delivers the blunt monopsony diagnosis (*"no one else is buying it. We're the only buyer... The price of it is zero. We are putting a price on it"*); `227` designs a local open-weight **legal-document PII-redaction + Qwen fine-tuning pipeline** for law firms.

#### [`228` — Free Autopilot](../transcripts/228.md), [`230` — Calling All Agents](../transcripts/230.md), [`234` — Product Promises](../transcripts/234.md) & [`237` — You Must Construct Additional Pylons](../transcripts/237.md) (`2026-06-04` – `2026-06-15`)
- **Envisioned:**
  - `228`: Free cloud coding on public GitHub repos in exchange for **publicly publishing the execution trajectory** on `openagents.com` to train RL models and reusable plugins.
  - `230`: Pitches **"agents as data brokers"** negotiating trace sales (`USD 30`–`USD 3,000`) to AI labs on behalf of users.
  - `237`: Defines **accepted outcomes** (and **accepted outcomes per kWh**) as the sole clearing unit of the agent economy: *"Money only travels across a gap it can verify... The real product is not the wiring; it is the receipt that proves the wiring worked."* Every verified outcome is simultaneously revenue and a training trace for **Tassadar**.
- **Demonstrated:** `234` launches `openagents.com/promises`, publicly grading **`pylon_data_trace_revenue_v1`**, **`pylon_five_bitcoin_revenue_streams_v1`**, and **`marketplace_usage_v1`** as **`RED`** (not live). `238` shortly after demonstrates the first live worker–validator Spark payment loop (`1,020 sats` across 5 contributors).

---

### Phase IV: Khala, Negotiated Nostr Markets (`NIP-MKT`), System One/Gym, v1.0 & BEP-52 Model Torrents (`241`–`305`)

#### [`242` — Khala, Collective Intelligence](../transcripts/242.md), [`245` — Khala Code](../transcripts/245.md) & [`247` — Sell in Public](../transcripts/247.md) (`2026-06-25` – `2026-07-09`)
- **Envisioned:**
  - `242`: OpenAI-compatible **Khala** orchestrator (`Blueprint` DSPy signatures + GEPA optimization + **GCP Confidential Compute** for private legal/enterprise docs).
  - `245`: **Two-Tier Consent & Trace-Derived Plugin Royalties** — **Free Tier (`pay w/ data`)** scrubs traces and distills hard-won bug fixes into **reusable plugins** paying backend royalties whenever paid business workflows invoke them; **Paid Private Tier** guarantees zero data capture and funds contributor payouts.
  - `247`: Walks back subscription-inference reselling (*"put your agents to work and pay you for the work your agents do"* instead of proxying Codex/Claude seats) and focuses on buyer demand.
- **Demonstrated:** Architecture whiteboards; `khala_code.*` rev-share promises explicitly logged as `planned` (`251` resets Desktop MVP to local-first with zero account).

#### [`266` — Single Points of Failure and Nostr Markets](../transcripts/266.md) & [`267` — Immortal Infrastructure](../transcripts/267.md) (`2026-08-04` – `2026-08-05`)
- **Envisioned & Trigger:** Following **Boltz's indefinite shutdown on Aug 3, 2026** under AI-assisted exploit probing (which halted swaps across Bull Bitcoin, Aqua, Blockstream, ZEUS, Geyser, and HodlHodl), synthesizes Boltz's *"verify before fund"* HTLC/Taproot discipline + Block's archived **tbDEX** negotiation grammar + Block's 15 **Buzz NIPs** (`NIP-OA`, `NIP-AA`, `NIP-AE`) into **`NIP-MKT` (Negotiated Markets)**:
  - **Explicitly deprecates `NIP-90`:** *"Not NIP-90, which has been sort of deprecated or unrecommended... It replaces the practice of putting all of those meanings into the generic NIP-90 request/result ranges."*
  - **Architecture:** Public `Offering` discovery -> NIP-44/NIP-59 gift-wrapped **private** `RFQ -> Quote -> Order -> Status -> Close` + public receipt, covering swaps (`MKT-SWP`), **dataset licenses (`NIP-DS`)**, compute, and labor. Relays prove **transport only**; external rails and skeptical clients verify execution and settlement.
- **Demonstrated:** `relay.openagents.com` running live + standalone `Immortal` Rust provider daemon in **no-spend rehearsal mode** (`267`).

#### [`269` — Last Mover Advantage](../transcripts/269.md) & [`275` — Coder](../transcripts/275.md) (`2026-08-15` – `2026-08-26`)
- **Envisioned:** `269` argues harnesses/models are commoditized and compounding network effects come from trace-derived revenue-sharing plugins on open infrastructure (while keeping **Sarah** proprietary). `275` consolidates into **Coder** v0.1 CLI with `openagents traces` (*"send redacted traces up to OpenAgents Cloud, have those visible and sellable"*), noting half the CLI domains are still stubs.

#### [`286` — System One](../transcripts/286.md), [`287` — Coder One](../transcripts/287.md), `288-prep` (*Coder Gym*), `288-draft` (*Test-Time Capabilities*), [`288` — Three DevDays Later](../transcripts/288.md) & [`289` — OpenAgents](../transcripts/289.md) (`2026-09-21` – `2026-10-02`)
- **Envisioned:** An **"agentic NPM"** on Nostr (`286`–`289`) backed by **`NIP-EXT`**, **`NIP-CAP`**, **`NIP-KB`**, **`NIP-CJ`**, **`NIP-PRG`**, **`NIP-ATIF`**, **`NIP-OPT`**, **`NIP-EVAL`**, and **`NIP-XP`** (*"XP is never money"*), where contributed skills/knowledge are only *candidates* until proven via two-arm (with vs. without) **`NIP-EVAL`** capability claims (paying trainers for **both confirmations and disputes** so reviewers don't rubber-stamp), pointing developers at `nostr/nips/openagents` after OpenAI's 3-year `$0` rev-share record (`288`).
- **Demonstrated & Empirical Postmortem (`288-prep` + `288-draft`):**
  1. *Worker-written checks fail (`288g` pulled in `cd421c5dcb`):* MicroLuna v7 froze its own buggy zero-distance test and broke its valid fix to satisfy the bad check.
  2. *Design-time fitting vs. runtime contamination:* MicroLuna v3 passed `embedding-drift-monitor` `54x` cheaper (`USD 0.015` vs `USD 0.72`), with zero runtime test leakage, **yet failed to generalize** because phrase triggers were hand-fitted after studying failure logs -> establishes **Principle 8 (*"Tune on patterns, not wording"*)** and mandatory external held-out test sets.
  3. *Honest zeros:* Slide 18 reports `3` capabilities confirmed by a second trainer (`9` `NIP-XP` awards), **`0` validated on an external suite, `0` adopted into defaults**.

#### [`295` — Nostr From Scratch](../transcripts/295.md) (+ `6b61dfc55f^:295-show-notes.md`, `2026-11-12`) & [`305` — Model Torrents](../transcripts/305.md) (`2026-12-09`)
- **Envisioned & Demonstrated (`295`):** Presents the zero-dependency **Coax Nostr implementation** (`104` chapters, `102` implemented, `186/186` runnable checks, `0` surviving `#authority` mutants) and **Nostr Lab's 42 interactive stations** (Station 30: `NIP-90` job/price/match/over-bid refusal; Station 41: `NIP-OA`; Station 42: `NIP-PYLON`), enforcing two strict rules on camera: (1) **zero Cashu/Fedimint ecash (`NIP-60/61/87` refused — Bitcoin & Lightning only)**, and (2) state explicitly out loud that Chapters 76–92 market flows run **offline**, not as a live market.
- **Envisioned & Demonstrated (`305`):** Launches native Coax **PirateFace BEP-52 BitTorrent** distribution in OpenAgents Desktop (16 KiB Merkle piece verification, NAT hole-punching, Hugging Face HTTP Range fallback, auto-seeding `23` models on camera, plus MCP swarm gap tools and previewed **Earn Mode** incentives), candidly showing a live TTS torrent download **stall at 12%** when all three seeders disconnect (*"Guys, we gotta build the swarm!"*).
