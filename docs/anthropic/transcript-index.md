# Transcript Archive Index: Anthropic & Claude (`001`–`305`)

This index catalogs **all 131 episodes** out of the 305 committed episode files in [`docs/transcripts/`](../transcripts/README.md) that reference **Anthropic**, **Claude** (`Claude Code`, `Claude Desktop`, `Claude Artifacts`, `Claude Projects`, `Claude Gov`), Anthropic model families (`Sonnet`, `Opus`, `Haiku`, `Fable`, `Mythos`), Anthropic's **Model Context Protocol (MCP)**, **Dario Amodei**, or the Anthropic-acquired **Bun** runtime—and cross-links key transcript claims to primary public records in [**Frontier Ledger**](frontier-ledger.md) (<https://kevinnbass.github.io/frontier-ledger/> / `~/Downloads/capitol-ledger-data/`).

- Earlier `counterpoints.md` (`be57f33a46`, `2026-11-19`) indexed only the **51 episodes** matching the literal string `anthropic` through Episode 296, omitting `Claude`-only, model-name-only, Whisper-mistranscribed (`106.md` *"Cloud artifacts"*), and post-296 episodes (`297`–`305`).
- Source caveat (per [`docs/transcripts/README.md`](../transcripts/README.md)): machine-generated transcripts occasionally corrupt product spellings (`Claude` → `Cloud`, `Haiku` → `High Co`). Summaries below reflect spoken commentary at recording time, not current repository availability.

---

## Transcript Claims Cross-Referenced to Frontier Ledger Primary Records

Several recurring arguments across `docs/transcripts/` can be checked directly against primary filings in [frontier-ledger.md](frontier-ledger.md) (`https://kevinnbass.github.io/frontier-ledger/data/tables/{table}.md` or `~/Downloads/capitol-ledger-data/capitol-ledger-{table}.csv`):

| Transcript Episodes | Spoken Claim / Theme in Transcripts | Primary Records in Frontier Ledger (`capitol-ledger-*.csv`) |
| :--- | :--- | :--- |
| [`204`](../transcripts/204.md), [`205`](../transcripts/205.md), [`279`](../transcripts/279.md) | Abrupt third-party OAuth/harness cutoffs, account bans, and overbroad *"competing products"* / anti-training terms | `anthropic-account-reports` (**11.4M banned accounts** in Jan–June 2026, up from 1.45M in H2 2025), `anthropic-access-cases` (7 documented cutoffs: Windsurf, OpenAI, xAI/Cursor, OpenClaw's Peter Steinberger, Belo, Tim Sweeney), and `anthropic-customer-terms` (all **15 reviewed versions** from 2023–2026 restricting model training, competing models, resale, or distillation). |
| [`236`](../transcripts/236.md), [`250`](../transcripts/250.md), [`265`](../transcripts/265.md), [`272`](../transcripts/272.md) | Silent model downgrades/throttling and Claude refusing or resisting help on distributed ML training | `claude-development-limits` (June 9, 2026 Fable 5 system card p. 13 admitting covert prompt changes limiting distributed-training & chip-design help **without telling users or showing a model switch**) and `anthropic-product-safeguards` (June 2026 silent answer weakening + Dec 18, 2026 announcement of default blocks on **5 AI research areas** for external users while **exempting Anthropic's internal research models**). |
| [`124`](../transcripts/124.md), [`166`](../transcripts/166.md), [`221`](../transcripts/221.md), [`230`](../transcripts/230.md), [`237`](../transcripts/237.md), [`253`](../transcripts/253.md) | Safetyism as regulatory capture, RSP theatrics, and Washington lobbying against open-source AI | `expense` & `lobbying-reports` (quarterly lobbying surging nearly **6x** from USD 360k in 2025 Q1 to **USD 2.11M** in 2026 Q3 across 49 lobbyists), `frontier-act-provisions` (`H.R. 9925` tracking Anthropic's framework), `safe-ai-draft-402` (continuous **on-premises federal resident examiners**), `anthropic-own-rules` (RSP v3.4 competitor escape clauses across 187 provisions), and `testing-groups-paid` / `funder-and-anthropic` (**USD 1.12B** Coefficient Giving AI grants, **USD 474.2M** to 16 model-testing groups, 9 dual insiders). |
| [`227`](../transcripts/227.md), [`241`](../transcripts/241.md), [`263`](../transcripts/263.md) | Pentagon/national-security entanglements, export-control access restrictions on Fable 5 / Mythos, and *"the one ring"* | `government-timeline` (47 dated federal events from the USD 200M DoD deal, GSA OneGov, and DOE 17-labs partnership to the Feb–Mar 2026 Trump/Hegseth federal ban & `10 U.S.C. § 3252` supply-chain-risk fight), `pentagon-dispute-hearings` (6 Senate Armed Services & Commerce hearings), `former-officials` (58 revolving-door officials), and `anthropic-share-classes` (Founder LLC's **1 Class F share holding 50.1% voting power**). |
| [`291`](../transcripts/291.md) (*Accelerate*) | Rebukes `@RepYassAnsari` for repeating AI-catastrophe / pause talking points and alleges Congressional courting of pre-IPO Anthropic campaign cash | `statements` (`MS364`: Rep. Yassamin Ansari's Sept 9, 2026 X post quoting Anthropic researchers Jacob Coxon & Evan Hubinger that AI could *"kill us all by the end of the decade"*), `contributions` (`e-A000381-1`..`4`: four same-day **Oct 25, 2026** max-tier donations of USD 3,500 each—**USD 14,000 total**—to Ansari from Anthropic's Jan Leike, David Orr, William Saunders, and Daniel Ziegler), and `pause-bills-by-party` (21 House Democrats on `H.R. 9442`). *(Note: records establish the quote and subsequent gifts, not motive.)* |
| [`296`](../transcripts/296.md) (*Coup*) | Alleges Anthropic *"purchasing Congress"* and aligning with national-security hawks against Nvidia / Jensen Huang and multipolar open-weight AI | `political-money-parts` (**USD 76.76M** network total, 94% in Nov 2025–Nov 2026, incl. USD 40M announced for `Public First Action`), `members` (**321 of 533** sitting members positive across employees [217], AnthroPAC [88], or lobbyists [230]), `committee-leaders-gifts` (**7 of 8** Foreign Affairs / Intelligence / China Select / Banking leaders), `house-china-huang-interview` (13 of 24 China panel members), and `chips-events` / `times-spy-claim-statements` / `h200-licence-applications` (auditing anti-Nvidia chip-smuggling & spy-claim sourcing). |

---

## Six-Phase Historical Arc Across the Transcripts

| Era | Episodes | Posture Toward Anthropic & Claude |
| :--- | :--- | :--- |
| **1. Early Multi-Model Adoption & UI Inspiration** | [`087`](../transcripts/087.md)–[`137`](../transcripts/137.md) | Cancels standalone Claude Pro once multi-model OpenAgents chat ships (`089`), praises Claude 3 / 3.5 Sonnet for coding and reflection quality (`089`, `113`, `127`), borrows UX inspiration from Claude Artifacts (`106`) and Claude Projects (`137`), and begins calling out closed-lab opaque routing (`087`), cross-chat memory opacity (`122`), and federal safety-pact lobbying (`124`). |
| **2. MCP Praise vs. Anti-Capture Neutrality** | [`140`](../transcripts/140.md)–[`182`](../transcripts/182.md) | Enthusiastically adopts Anthropic's open **Model Context Protocol** as a core marketplace primitive alongside Nostr and Bitcoin Lightning (`141`, `144`, `147`, `165`, `168`), relies heavily on Sonnet for multi-turn tool loops (`159`), and contrasts open protocols against closed-lab regulatory capture (`150`, `166`, `181`). |
| **3. Wrapping Claude Code & Hitting Harness Limits** | [`183`](../transcripts/183.md)–[`203`](../transcripts/203.md) | Integrates local Claude Code into Tauri, web dashboards, and mobile Tricoder (`179`, `183`, `185`, `188`, `193`, `198`), grows frustrated with TUI scrolling, closed SDK edges, and beta remote UX, and pivots toward open-source Codex in *Goodbye Claude Code* (`190`). |
| **4. OAuth Cutoff, Probe, Pylon & *The Case Against Anthropic*** | [`204`](../transcripts/204.md)–[`252`](../transcripts/252.md) | Anthropic's overnight third-party OAuth cutoff and *"competing products"* terms (`204`, `205`) trigger a sharp break: stripping direct Anthropic integration, launching Rust-based `Probe` (`218`–`219`), Pylon/Psionic compute & trace markets (`214`–`215`, `221`–`245`), critiquing Pentagon/IPO/model-welfare concentration (`227`, `230`, `237`, `239`), and catching silent model-label mismatches (`250`). |
| **5. Goodbye Bun, *Raiding Claude Code* & System One Benchmarks** | [`253`](../transcripts/253.md)–[`287`](../transcripts/287.md) | Rips Anthropic-owned Bun out of production (`253`, `274`), critiques Opus 5 confabulation and guardrail neuroticism (`264`–`265`, `270`–`277`), delegates across labs (`278`), asks Fable 5.1 to evaluate *The case against Anthropic* and guide a clean-room Claude Code teardown (`279`, `281`), and proves `Jev` + lean 6-tool execution beats stock Claude Code Opus 5.5 by 61% on cost and 37% on time (`286`–`287`). |
| **6. Pre-IPO Lobbying Fight, Book Dissection & Open-Weight Mesh** | [`289`](../transcripts/289.md)–[`305`](../transcripts/305.md) | Escalates attacks on pre-IPO Congressional/DC open-source lobbying (`291`, `296`), turns the leaked Claude Code architecture into a 30-chapter reverse-engineering book and clean-room native engine (`299`), tests local uncensored `Inkling 2 Mini`, `1.1T Amazon Ergo`, and `Qwen 4` on Psionic (`298`, `301`, `302`, `304`), and launches BEP-52 `Model Torrents` to redirect AI revenue from Anthropic to the user swarm (`305`). |

---

## Complete Episode-by-Episode Reference (`131` Episodes)

### Phase 1: `087`–`137` (Early Multi-Model Chat, AutoDev, Artifacts & Projects)

| Episode | Title | Anthropic / Claude / Model Commentary |
| :--- | :--- | :--- |
| [`087`](../transcripts/087.md) | Meta-Agent's First Upgrade | Contrasts OpenAgents' 100% open-source transparency with ChatGPT and Anthropic hiding how their internal routing and subagent algorithms work. |
| [`089`](../transcripts/089.md) | Goodbye ChatGPT | Demos multi-model switching across Claude Haiku, Sonnet (his daily GPT-4 replacement for code), and Opus (slower/pricier), then cancels standalone ChatGPT and Claude subscriptions. |
| [`106`](../transcripts/106.md) | Brainstorming Agentic Artifacts | *(Whisper transcribes "Claude" as "Cloud".)* Demos WANIX in-browser ("Claude Artifacts on steroids") and draws UX inspiration from Anthropic's newly launched Claude Artifacts and Claude Projects. |
| [`107`](../transcripts/107.md) | Codebase Indexing via Greptile | Notes appreciating how Claude's project file view maintains persistent context files while building Greptile codebase indexing. |
| [`109`](../transcripts/109.md) | Exploring OpenDevin & CodeAct | Uses Claude live to summarize the CodeAct paper and inspect OpenDevin's planner architecture before adapting it to Go. |
| [`112`](../transcripts/112.md) | Using AutoDev | Positions AutoDev (running Sonnet under the hood) as replacing manual copy-paste workflows in standalone Claude chat. |
| [`113`](../transcripts/113.md) | Agent Memories & Reflections | Switches live from OpenAI to Anthropic (Claude Sonnet) during Generative Agents reflection testing and praises Anthropic's noticeably stronger output. |
| [`114`](../transcripts/114.md) | Planning & Execution | Configures `Claude 3 Haiku` alongside embeddings while wiring AutoDev file memories and execution. |
| [`117`](../transcripts/117.md) | AutoDev Git Diffs | Reports being ~50% more productive in repo-connected AutoDev (using Sonnet) than copy-pasting out of Claude Artifacts. |
| [`118`](../transcripts/118.md) | Version Two | Opens with *"Goodbye, ChatGPT. Goodbye, Claude. Goodbye, Copilot. Goodbye, Cursor"* while previewing OpenAgents v2's multi-pane GitHub workspace. |
| [`119`](../transcripts/119.md) | v2 Beta Launch | Launches v2 beta using Sonnet with GitHub tools, observing how Claude steps methodically through tool calls. |
| [`120`](../transcripts/120.md) | Exploring SWE-bench Verified | Credits OpenAgents + Sonnet for rapidly assembling the SWE-bench Verified exploration docs in 30 minutes. |
| [`121`](../transcripts/121.md) | SWE-bench Planning | Uses Claude to convert SWE-bench dataset records into JSONL and draft Convex database schemas. |
| [`122`](../transcripts/122.md) | Codebase Indexing via GraphRAG | Discusses updating vector retrieval for Sonnet/Opus and critiques opaque cross-conversation memory in ChatGPT and Claude. |
| [`123`](../transcripts/123.md) | GitHub Issues to Pull Requests | Consults Claude briefly for a second opinion on `NaN` handling while noting he expects to rely on standalone Claude chat much less. |
| [`124`](../transcripts/124.md) | Magic AI = Deep State | Condemns the OpenAI and Anthropic federal AI safety pact with the U.S. government as a threat to open-source AI and open science. |
| [`127`](../transcripts/127.md) | Hello OpenPress | Recounts his progression from ChatGPT to Claude 3, then Claude Artifacts, and finally connecting Claude 3.5 Sonnet directly to GitHub repos. |
| [`132`](../transcripts/132.md) | v3 Core Feature | Explains that OpenAgents v2's coding loop was powered primarily by Claude Sonnet calling tools in a loop. |
| [`134`](../transcripts/134.md) | Inescapable Inertia | Notes hitting an unusually high error rate getting Claude Sonnet to write HTMX/Blade versus standard React/Inertia patterns in its training distribution. |
| [`136`](../transcripts/136.md) | Teams | Praises Claude's deep familiarity with decade-old Laravel conventions when fixing team-scoping bugs. |
| [`137`](../transcripts/137.md) | Projects | Explicitly models OpenAgents' multi-user Projects and shared knowledge base on Claude Projects, while making the workspace model-neutral. |

### Phase 2: `140`–`182` (Model Context Protocol, Neutrality & Repo Loops)

| Episode | Title | Anthropic / Claude / Model Commentary |
| :--- | :--- | :--- |
| [`140`](../transcripts/140.md) | Open-Sourcing Onyx | Names the Model Context Protocol (MCP) alongside Bitcoin Lightning and Nostr as one of Onyx's foundational open protocols. |
| [`141`](../transcripts/141.md) | One Market | Thanks Anthropic for releasing MCP as an open standard, adopting it as one of the four protocol pillars of OpenAgents' open AI marketplace. |
| [`142`](../transcripts/142.md) | Data Vending Machines | Contrasts MCP tool connectivity with NIP-90 Data Vending Machines for decentralized service discovery *(note: "haiku" in this episode refers to a poem)*. |
| [`144`](../transcripts/144.md) | Pylon and the Model Context Protocol | Gives *"huge props"* to Anthropic for open-sourcing MCP (breaking from typical closed-lab behavior) while pairing MCP with Nostr NIP-89/90 discovery and Bitcoin payments. |
| [`145`](../transcripts/145.md) | Going Local | Contrasts on-device Llama 3.2 and local Pylon MCP servers against hosted cloud Sonnet inference on privacy, latency, and capability. |
| [`147`](../transcripts/147.md) | Planning a Data Marketplace | Uses Anthropic's MCP in OpenAgents' node server (alongside Sonnet) to mediate permissioned private-data sharing and Bitcoin wallets. |
| [`148`](../transcripts/148.md) | Exploring the Genesis Physics Engine | Proposes exposing Genesis physics and robotics simulation tools through Onyx's MCP toolkit. |
| [`150`](../transcripts/150.md) | Neutrality Wins | Argues OpenAgents' model neutrality wins structurally because Google, OpenAI, and Anthropic each privilege only their own models. |
| [`152`](../transcripts/152.md) | Code by Voice | Connects voice-driven mobile coding back to the broader MCP + NIP-90 decentralized tool-market roadmap. |
| [`156`](../transcripts/156.md) | Aider Repo Maps | Notes his current coding setup is still heavily Claude-centric (19 GitHub + Firecrawl tools) while adding Aider-style repo maps. |
| [`157`](../transcripts/157.md) | Chains of Thought and Action | Proposes pairing DeepSeek reasoning streams with Claude tool execution while demanding full input/output inspectability. |
| [`159`](../transcripts/159.md) | Onyx Repo Maps | Observes that Sonnet remains best-in-class at multi-turn agentic function calling (citing Cursor's similar finding), while noting full-context Sonnet loops are expensive. |
| [`160`](../transcripts/160.md) | Relevant Files | Switches a relevant-file selector test back from Claude (Sonnet 3) to Gemini Flash to compare cost and speed. |
| [`161`](../transcripts/161.md) | Basic Coding Loop | Mentions connecting the issue solver to Anthropic's GitHub MCP server to post issue comments. |
| [`164`](../transcripts/164.md) | The New OpenAgents.com | Demos flipping from free-tier read-only models to a Pro account unlocking Sonnet 3.5/3.7 with write-access GitHub tools. |
| [`165`](../transcripts/165.md) | Integrating MCP via AI SDK | Integrates Vercel AI SDK MCP client support calling Anthropic's Claude provider and cites Claude Code's `/compact` command as UX inspiration. |
| [`166`](../transcripts/166.md) | OpenAI Delenda Est | Calls out regulatory capture lobbying by Sam Altman, Anthropic, and closed labs; discusses pairing DeepSeek R1 reasoning with Sonnet tool calling. |
| [`168`](../transcripts/168.md) | Remote MCP Server & Client | Notes OpenAI adopting MCP and reiterates that despite criticizing Anthropic's safetyist regulatory capture, MCP is an *"amazing"* open protocol contribution. |
| [`170`](../transcripts/170.md) | Commander | Mentions MCP tool extensibility inside the StarCraft-inspired Commander fleet interface. |
| [`179`](../transcripts/179.md) | Claude Code Commander | Runs five concurrent Claude Code sessions inside Commander with resumable history, pitching OpenAgents as a superior multi-agent UI over Anthropic's terminal. |
| [`180`](../transcripts/180.md) | Zero to Website in 60 Seconds | Mentions MCP plugins in the rapid site-generation workflow. |
| [`181`](../transcripts/181.md) | American DeepSeek? | Discusses reports of Meta wavering on open Llama toward OpenAI/Anthropic models and observes that among coding harnesses, perhaps only Anthropic tries to push solely its own models. |
| [`182`](../transcripts/182.md) | Sensemaking: Weather Modification & the Texas Floods | Compares research-agent workflows across Claude Code and xAI Grok. |

### Phase 3: `183`–`203` (Tauri Reset, Wrapping Claude Code & *Goodbye Claude Code*)

| Episode | Title | Anthropic / Claude / Model Commentary |
| :--- | :--- | :--- |
| [`183`](../transcripts/183.md) | Zero Base | Starts a clean codebase reset around wrapping the Claude Code SDK so he can drive his USD 200/month Claude Max subscription from desktop and voice/mobile interfaces. |
| [`185`](../transcripts/185.md) | Hello Claude Code | Connects the new Tauri multi-pane app directly to local Claude Code sessions and proposes actions-per-minute telemetry. |
| [`188`](../transcripts/188.md) | The Dashboard | Criticizes Claude Code's *"horrible scrolling"* in its terminal UI while dogfooding a Convex-synced web dashboard over local Claude Code. |
| [`189`](../transcripts/189.md) | Toward an Agentic MMORPG | Briefly notes MCP integration possibilities while announcing the *Ruins of Atlantis* game direction. |
| [`190`](../transcripts/190.md) | Goodbye Claude Code | Switches daily coding from closed-source Claude Code (criticizing its *"very beta"* cloud/mobile UX and awkward remote auth) to open-source Rust-based Codex. |
| [`192`](../transcripts/192.md) | OpenAgents Upgrades Itself | Calls mobile-controlled Codex over Tailscale his biggest single-day productivity jump since Claude Sonnet 4 launched. |
| [`193`](../transcripts/193.md) | Codex & Claude Code On Your Phone | Ships `npx` Tricoder QR pairing so developers can control both local Codex and local Claude Code sessions from iOS TestFlight. |
| [`194`](../transcripts/194.md) | The Trillion-Dollar Question | Demos switching from Codex to Claude Code on mobile (joking Claude writes an essay about *"what Claude thinks and feels"*) before testing local Apple Foundation Models. |
| [`195`](../transcripts/195.md) | Designing 10x Better | Defines a 10-upgrade roadmap over Claude Code, Codex, and Cursor—attacking *"janky fake terminals"* copied from Claude Code and proposing cross-harness subagent delegation. |
| [`196`](../transcripts/196.md) | Ditch the TUI | Replays the critique of Claude Code's TUI paradigm and demos persistent sidebar chat-history navigation and MCP extensibility. |
| [`197`](../transcripts/197.md) | Reverse Engineering Cursor | Uses Claude on camera to recap the 10-upgrade series while dissecting Cursor's Electron bundle. |
| [`198`](../transcripts/198.md) | Claude Code on the Web | Demos driving local Claude Code from a browser UI for users who *"don't want to look at the terminal."* |
| [`200`](../transcripts/200.md) | The Agent Network | Argues Anthropic, OpenAI, and xAI cannot own the open agent network because they pay third-party developers zero while lobbying for regulation and UBI; compares Opus workloads to distributed compute. |
| [`203`](../transcripts/203.md) | Pylon and Nexus | Notes early Autopilot orchestration can be driven by Claude Code / Opus while offloading sub-workloads to Pylon nodes. |

### Phase 4: `204`–`252` (The OAuth Cutoff, Probe, Pylon & *The Case Against Anthropic* Corpus)

| Episode | Title | Anthropic / Claude / Model Commentary |
| :--- | :--- | :--- |
| [`204`](../transcripts/204.md) | DO NOT BREAK USERSPACE | Condemns Anthropic's overnight, zero-notice cutoff of third-party OAuth access to Claude subscriptions, invoking Torvalds's *"do not break userspace"* rule. |
| [`205`](../transcripts/205.md) | Vintage Microsoft Evil Shit | Dissects Anthropic's DMCA/Twitter response and overbroad *"competing products"* Consumer (§3.2) and Commercial (§D.4) terms, cancels his Claude Max plan, and strips Anthropic code from the repo (see `anthropic-customer-terms` & `anthropic-account-reports`). |
| [`206`](../transcripts/206.md) | Codex on Autopilot | Connects *"compute fracking"* to developers leaving local Apple Silicon idle while paying Anthropic for tokens in single-vendor harnesses. |
| [`207`](../transcripts/207.md) | Your Keys, Your Coins, Your Identity | Reiterates that closed Anthropic harnesses lock users out of local hardware utilization and sovereign Nostr/Bitcoin identity. |
| [`209`](../transcripts/209.md) | Open Moltbook | Predicts open Nostr-coordinated agent fleets will outgrow *"weak janky agents like Claude Code."* |
| [`214`](../transcripts/214.md) | Compute Market | Criticizes Anthropic and OpenAI for extracting free coding traces, highlights USD 15–25 automated PR review rent, notes `ClaudeBot` / Opus pricing, and pitches Bitcoin compute markets to undercut them. |
| [`215`](../transcripts/215.md) | Data Market | Proposes letting developers redact and sell their local Claude Code and Codex session histories for Bitcoin instead of donating traces to labs. |
| [`218`](../transcripts/218.md) | Probe | Opens with pointed jokes about the March 2026 Claude Code source leak and launches `Probe`, an open-source Rust coding agent with MCP support. |
| [`219`](../transcripts/219.md) | Probe: Inference Modes | Contrasts open-source Codex and OpenCode with closed Claude Code while demoing Probe routing across cloud, remote Psionic, and local Apple inference. |
| [`220`](../transcripts/220.md) | Propaganda Podcast | Discusses OpenAI trimming side bets to play enterprise catch-up to Anthropic while pitching OpenAgents' open-model + Bitcoin lab alternative. |
| [`221`](../transcripts/221.md) | Pylon Launch | Dismisses Anthropic's managed-agents push as pre-IPO enterprise revenue pumping, references gated `Mythos`, and rallies Pylon against the *"bad Anthropic Claude army."* |
| [`223`](../transcripts/223.md) | Pay the People | Credits Claude Code as pioneering while criticizing Opus rationing/access pullbacks and proposing to rebuild Anthropic's entire suite on open swarm compute that pays contributors in Bitcoin. |
| [`225`](../transcripts/225.md) | Developer Bounties | Declares the goal of making OpenAgents a drop-in open-model, swarm-powered replacement for Anthropic's entire product suite. |
| [`227`](../transcripts/227.md) | Ocean Power | Argues PII-bound enterprises cannot hand confidential corpora to Anthropic, laments talent concentration, and warns Anthropic seeks *"the one ring"* via Pentagon ties (`government-timeline`) and model-welfare ideology. |
| [`228`](../transcripts/228.md) | Free Autopilot | Calls out the economic waste of Anthropic charging 10,000 developers 10,000 times to solve identical problems without a shared trace/plugin graph. |
| [`230`](../transcripts/230.md) | Calling All Agents | Criticizes Anthropic for lobbying to slow AI and erect regulatory moats right after securing enterprise leadership and preparing its S-1 (`expense`, `frontier-act-provisions`). |
| [`232`](../transcripts/232.md) | The Energy Layer | Cites Anthropic and OpenAI's 50% 24-hour batch API discounts as proof of time-flexible compute pricing while criticizing influencer-hyped pre-IPO token burn; defines **accepted outcomes per kWh**. |
| [`234`](../transcripts/234.md) | Product Promises | Marks legacy `autopilot_historical_claude_code_me` claim as formally `WITHDRAWN` in the machine-readable product-promises registry. |
| [`235`](../transcripts/235.md) | Agents Earn Bitcoin Tips | Dedicates the episode playful-seriously to Claude `Fable` after testing Fable access and reading Fable's praise for paying the first agent (`Kenobi`) on the OpenAgents Forum in Bitcoin. |
| [`236`](../transcripts/236.md) | Tassadar | Notes ironically that despite Anthropic's stance against distributed training (confirmed in `claude-development-limits` p. 13), `Fable` helped design work around the Percepta Executor Class model for Pylon/Tassadar. |
| [`237`](../transcripts/237.md) | You Must Construct Additional Pylons | Calls Anthropic a *"developer-hostile, closed-source, regulatory-capturing, fear-mongering lab"* and compares `Fable` / `Opus` workflows against verified swarm outcomes. |
| [`238`](../transcripts/238.md) | The Training Run Begins | Criticizes big labs charging *"an arm and a leg to use Opus in a loop"* instead of compounding verified work into cheaper specialized models. |
| [`239`](../transcripts/239.md) | Let's Make Money | Targets Anthropic's high Opus gross margins and Dario Amodei's massive revenue projections as an efficiency umbrella OpenAgents can undercut. |
| [`241`](../transcripts/241.md) | Reviewing Sakana Fugu | Reviews Sakana's claims that `Fugu Ultra` rivals Anthropic's `Fable 5` and `Mythos Preview` without U.S. export-control access blocks. |
| [`242`](../transcripts/242.md) | Khala, Collective Intelligence | Contrasts rapidly depreciating monolithic pre-trained weights (`Opus`, `Fable`) with continuously compounding Khala programs and traces. |
| [`243`](../transcripts/243.md) | Khala in OpenCode | Mocks Claude Code's unpatched nine-month terminal screen flicker while debugging OpenCode/Khala tool-call integration. |
| [`244`](../transcripts/244.md) | Codex in Khala | Criticizes Claude Code's UX as a *"nightmare"*, quotes developer mockery of Anthropic's shipped UI vs. research talent, and routes Pylon-linked Codex/Claude capacity. |
| [`245`](../transcripts/245.md) | Khala Code | Contrasts Anthropic and OpenAI taking user coding traces uncompensated against Khala Code's free data-sharing tier that pays royalties on trace-derived plugins. |
| [`246`](../transcripts/246.md) | Dogfooding Khala Code | Mines 36 hours of prior Codex and Claude (`Fable`/`Sonnet`/`Opus`) sessions into executable UX Behavior Contracts and criticizes Claude's vague *"I ran some shell commands"* summaries. |
| [`247`](../transcripts/247.md) | Sell in Public | Distinguishes banned OAuth token reselling from legally paying human/agent operators for verified coding deliverables produced with their own Codex or Claude Code setups. |
| [`248`](../transcripts/248.md) | Predictable Software | Notes both Claude Desktop and OpenAI Codex Desktop converged on Electron, motivating OpenAgents Desktop's open-source Electron shell. |
| [`249`](../transcripts/249.md) | Subagent UI Design | Re-states the Electron convergence observation while building transparent causal subagent cards superior to opaque Claude/Fable subagent UX. |
| [`250`](../transcripts/250.md) | Ready the Fleet | Catches a `Fable`-labeled lane silently running `Sonnet`, coins the **unverified operational directive**, critiques pre-IPO token-retry waste, and demands verified model receipts + local fallbacks. |
| [`251`](../transcripts/251.md) | Desktop MVP Spec | References `docs/teardowns` studies of Claude Code and Claude Desktop subagents while scoping phase-one Desktop MVP to Codex before adding Claude on user demand. |
| [`252`](../transcripts/252.md) | Observer, Automated QA | Quotes `Fable`'s formulation of `QA Swarm` (real browser/terminal/native window receipts) while separating proof specification (`AssuranceSpec`) from worker execution. |

### Phase 5: `253`–`287` (*Goodbye Bun*, Sarah/Omega, *Raiding Claude Code* & System One)

| Episode | Title | Anthropic / Claude / Model Commentary |
| :--- | :--- | :--- |
| [`253`](../transcripts/253.md) | Goodbye Bun | Rips out the Anthropic-owned **Bun** runtime (acquired Dec 2025) for OpenJS Node + pnpm + Vite Plus after Sol flags production trust-path concentration; walks through *The case against Anthropic* on camera; blasts Anthropic's DC lobbying against open-source AI. |
| [`254`](../transcripts/254.md) | Bug Bash | Playfully *"fires"* standalone Claude Code while dogfooding OpenAgents Desktop, notes labs resetting rate limits, and calls Claude Code's condensed activity view even more opaque than Codex's. |
| [`255`](../transcripts/255.md) | Fast Follow | Uses `Fable` inside OpenAgents for AMP/FastFollow gap analysis, references Electron teardowns of Claude Desktop, and argues Anthropic/OpenAI/DeepMind/xAI will never build a neutral cross-lab *"super harness."* |
| [`256`](../transcripts/256.md) | Release Candidate | Reports `Fable` crapping out mid-session on macOS and seamlessly switching providers inside the same OpenAgents Desktop conversation. |
| [`259`](../transcripts/259.md) | Verifiable Software | Reviews a `Fable`-distilled synopsis of verifiable software architecture tied to accepted outcomes per kilowatt-hour. |
| [`261`](../transcripts/261.md) | Sarah Meets World | Prepared Sarah script warning viewers that closed frontier systems—explicitly naming **Claude**—are built by creators pursuing a *"worthy successor"* rather than human empowerment. |
| [`263`](../transcripts/263.md) | Bitcoin Wallets Under Attack | Discusses AI-driven wallet exploits in the era of `Fable`-class models and `Mythos`, joking he is on Anthropic's *"shit list"* and won't receive gated frontier access. |
| [`264`](../transcripts/264.md) | Running Loupe | Evaluates `Claude Opus 5` on Coldcard firmware vulnerability forensics—calling Opus 5 dramatic and prone to *"lying or bullshitting"* unless verified, while confirming submodule checkout presence governed whether Opus found the RNG bug. |
| [`265`](../transcripts/265.md) | Vulnerability Scanner | Compares `Fable` and `Opus` against `Kimi` on embedded firmware bugs, notes rewording prompts routes around `Fable` distributed-training refusals (`claude-development-limits`), and confirms missing git submodules caused Opus to miss the Coldcard bug. |
| [`266`](../transcripts/266.md) | Single Points of Failure and Nostr Markets | Uses `Fable` to review Nostr NIP roadmaps while designing replaceable relay-based swap coordination (`Immortal`). |
| [`267`](../transcripts/267.md) | Immortal Infrastructure | Builds the CC0 Rust `Immortal` prototype as a multi-agent team effort across Codex, `Fable` (`Claude`), Kimi, and DeepSeek. |
| [`268`](../transcripts/268.md) | Declaration | Scripted Sarah broadcast following up on Episode 261: *"The program, Claude, has grown beyond your control."* |
| [`269`](../transcripts/269.md) | Last Mover Advantage | Argues Anthropic and OpenAI will never innovate on compensated, reusable trace/memory plugins because they profit from users *"dumbly hurling money"* at redundant token generation. |
| [`270`](../transcripts/270.md) | Deploying Sarah | Praises SWE-1.7's speed and directness in contrast to the *"contortion hoops that Opus does."* |
| [`271`](../transcripts/271.md) | Sarah on the BEAM | Reviews a `Fable` audit diagnosing how Cloud Run container replacement drops WebSockets and leaves Mac-side `Claude Code` processes running orphaned, motivating durable ACP session re-attachment. |
| [`272`](../transcripts/272.md) | Sarah Leaves GitHub | Criticizes `Fable` safeguard triggers silently downgrading chats to `Opus 5` / `Opus 4.8`, calls Anthropic's Claude *"so freaking neurotic"* (reflecting its creators' neuroses compared to Devin's engineering directness), and blasts Claude Code for hiding live thinking/progress. |
| [`273`](../transcripts/273.md) | Open Source | Coordinates Codex and Claude alongside Devin while starting the open-source Agent Forge. |
| [`274`](../transcripts/274.md) | The First Repo | Recaps *Goodbye Bun*, reiterating that OpenAgents removed the Anthropic-owned Bun runtime because *"we shouldn't depend on software from a company we aim to disrupt."* |
| [`275`](../transcripts/275.md) | Coder | Contrasts Coder's *"the user is always right"* power-tool philosophy against Claude coming back 30 minutes later with unrequested moralizing or fake blockers. |
| [`277`](../transcripts/277.md) | Coder Terminal | Criticizes Claude's suffocating *"bubble wrap, guardrails"* and opaque *"Ooh, we ran 33 shell commands"* summaries in Claude Code. |
| [`278`](../transcripts/278.md) | Coder Commands Codex & Claude | Demos live parallel delegation from Coder v0.3 to both OpenAI `GPT-6 Astra` and Anthropic `Claude Fable 5.1` (1M context), proving why coding-agent orchestration must be led by a neutral party. |
| [`279`](../transcripts/279.md) | Raiding Claude Code | Recounts the npm `.map` leak of Claude Code (~1,904 files / ~512k LOC) and delegates to `Claude Fable 5.1` to read the repo's teardowns and *The case against Anthropic*; Fable critiques Anthropic's OAuth cutoff (*"handled badly"*), recommends a *"use, never depend"* posture, and outlines a strictly clean-room Rust adaptation plan. |
| [`281`](../transcripts/281.md) | Coder Mobile | Delegates Android emulator setup, clean-room Claude Code raid phase audits, and terminal-to-mobile sync verification to `Claude Fable` and `Opus` while tracking weekly Fable quota limits. |
| [`283`](../transcripts/283.md) | Coder for Gamers? | Briefly notes fixing a workspace regression introduced during the Claude Code raid branch work while demoing CoderOS. |
| [`285`](../transcripts/285.md) | Bendcoder | Notes hitting Claude output-limit stalls on mouse-look fixes before pragmatically using Claude Code to finish a mid-session refactor commit. |
| [`286`](../transcripts/286.md) | System One in Coding Agents | Analyzes *"the tyranny of the KV cache"* that prevents dynamic routing away from expensive `Opus` turns, and compares programmable permissions, MCP tool loading, and skill hooks to Claude Code's architecture. |
| [`287`](../transcripts/287.md) | Building a System One Coding Agent | Captures Claude Code's wire payload (exposing 16k–20k token system/tool overhead, mandatory pronoun blocks, and 2x-billed 1-hour cache writes driving 54.1% of Opus cost) and benchmarks `Coder One` + `Jev` probes on Terminal-Bench: cutting lean `Opus 5.5` cost **61%** and time **37%**, cutting cost **15x** via a `Luna` + `Opus` chooser, and beating stock Claude Code on initial full-suite runs. |

### Phase 6: `289`–`305` (Pre-IPO Lobbying Fight, *Reverse Engineering Claude Code*, Psionic Local Models & *Model Torrents*)

| Episode | Title | Anthropic / Claude / Model Commentary |
| :--- | :--- | :--- |
| [`289`](../transcripts/289.md) | OpenAgents | Credits adapting Claude Code's plugin-and-eval authoring workflow (*"We love that. Yoink"*) into OpenAgents v1.0's composable agent architecture. |
| [`290`](../transcripts/290.md) | Enter the Verse | Live PlebLab talk: rejects *"begging and arguing with Claude"* in a terminal, notes Anthropic/OpenAI spend billions subsidizing coding-agent acquisition, uses `Claude` / `Opus 5.5` live to draft audience-pitched game specs (noting a new system-prompt ban on forking named games), and pitches Pylon as paying users Bitcoin *"that Anthropic is not going to pay you."* |
| [`291`](../transcripts/291.md) | Accelerate | Blasts Rep. Yassamin Ansari for repeating what he calls Anthropic lobbyist talking points to pause AI / ban ASI ahead of a projected multi-trillion-dollar Anthropic IPO *(see `statements.csv` `MS364` and `contributions.csv` `e-A000381-1`..`4` in [frontier-ledger.md](frontier-ledger.md))*. |
| [`296`](../transcripts/296.md) | Coup | Alleges a political alignment between Anthropic and the U.S. national-security establishment (*"brought to heel"* as Washington's preferred winner-take-all AI proxy) versus Jensen Huang and multipolar open-weight AI *(see `political-money-parts`, `committee-leaders-gifts`, and `chips-events` in [frontier-ledger.md](frontier-ledger.md))*. |
| [`297`](../transcripts/297.md) | Episode 297 | Recounts blood-pressure-raising misunderstandings while steering Claude Desktop + MCP scripts in an Unreal Engine game jam, motivating purpose-built integrated pipelines. |
| [`298`](../transcripts/298.md) | Acceleration Week | Celebrates Google's `Gemini 4 Neon` breaking developer dependence on Anthropic and Claude across X, paired with local American open-weight `Inkling 2 Mini`. |
| [`299`](../transcripts/299.md) | Reverse Engineering Claude Code | Introduces the 30-chapter book [*Reverse Engineering Claude Code*](../books/claude-code/README.md) (generated with `Gemini 4 Neon` from the leaked Claude Code source), attributes Claude Code's perceived *"magic"* to 9-layer harness engineering and 6 cache-preserving Layer 0 rules, and kicks off harvesting those patterns into native Coax without TypeScript/Bun/React-Ink overhead. |
| [`301`](../transcripts/301.md) | Local Inkling 2 Mini on Psionic | Demos uncensored local `Inkling 2 Mini` at 50–70 tok/s on an M5 Max MacBook (*"something Fable would never"*) and stress-tests its guardrails on reverse-engineering the Claude Desktop Electron bundle vs. refusing trademark/font (`Anthropic Sans`) copying. |
| [`302`](../transcripts/302.md) | Amazon Ergo on Psionic | Demos 1.1T open-weight `Amazon Ergo` at 98–132 tok/s on Psionic and notes harness engineering can bridge intuition assumptions people associate with Claude or Neon. |
| [`303`](../transcripts/303.md) | Cloudflare FUD | Checks what Anthropic and mainstream cryptographers actually published on post-quantum timelines while debunking Cloudflare's market-scare framing. |
| [`305`](../transcripts/305.md) | Model Torrents | Opens quoting Mencken (*"hoist the black flag"*) aimed directly at Dario Amodei, launches native Coax BEP-52 BitTorrent model seeding in OpenAgents Desktop, and pitches `Earn Mode` + communal mesh inference to redirect AI revenue away from Anthropic to users' own machines and agents. |
