# Concept AI Labs (`concept.dev`), Operator, and Opera-1: Research Audit & OpenAgents Adaptation Plan

**Date:** 2026-12-08  
**Status:** Research Dossier & Adaptation Proposal  
**Primary Sources Audited (2026-12-08):**
- Launch announcement: TK Kong & Phil Chen, [*Introducing Operator*](https://concept.dev/blog/introducing-operator) (2026-12-08) and TK Kong's X announcement (`x.com/tkkong/status/2130346676603019713`)
- Model research: Joshua Qin & Phil Chen, [*Opera-1: A Model Post-Trained to Communicate as a Colleague*](https://concept.dev/blog/opera-1) (2026-12-08)
- Benchmark paper: Joshua Qin & Phil Chen, [*Company Agent Bench*](https://concept.dev/blog/company-agent-bench) (`companyagentbench.com`, 2026-11-12)
- Research manifesto: Phil Chen, [*The Next Frontiers of Autonomy*](https://concept.dev/blog/frontiers-of-autonomy) (2026-10-29) and dense-captioning benchmark with Mecka ([`concept.dev/blog/dense-captioning`](https://concept.dev/blog/dense-captioning))
- Product, hiring & trust posture: [`concept.dev`](https://concept.dev/), [`concept.dev/hire`](https://concept.dev/hire), [`concept.dev/careers`](https://concept.dev/careers), Ashby postings (`jobs.ashbyhq.com/concept`), [`concept.dev/legal/security-overview`](https://concept.dev/legal/security-overview), [`concept.dev/legal/dpa`](https://concept.dev/legal/dpa), [`concept.dev/legal/acceptable-use-policy`](https://concept.dev/legal/acceptable-use-policy), [`concept.dev/legal/privacy-policy`](https://concept.dev/legal/privacy-policy)

**Target OpenAgents Subsystems:**
- Slack & Company-Agent Control Plane: `apps/web/src/server/slack/` (`SlackAgentService.ts`, `SlackEventProcessor.ts`, `SlackActionReviewer.ts`, `SlackWatchesAndAutomations.ts`, `SlackMemoryAndSurfaces.ts`, `SlackCredentialProxy.ts`), `apps/web/convex/` (`managedAgents.ts`, `slackAgent.ts`, `memory.ts`, `teams.ts`)
- Governance, Memory & Autonomy: `apps/web/src/server/` (`MemoryLedgerStore.ts`, `CapabilityGrantService.ts`, `AttentionRoutingService.ts`, `AutonomousOrchestrator.ts`, `TeamEmailService.ts`, `GoalVerifier.ts`)
- Local/TPU Post-Training & Adapter Serving: `vendor/psionic/` (`qwen4_lora_load_file()`, Cloud TPU `GSPO` / `MOPD` / `quarantine-gate.coax`) + [`docs/research/2026-12-08-spellbreaker-parity-bench-psionic-marketplace.md`](2026-12-08-spellbreaker-parity-bench-psionic-marketplace.md)
- Evals & Voice: `evals/session-history/` (ATIF-v1.8 trajectory pipeline) and `packages/voice/` (`@openagentsinc/voice`)

---

## 1. Executive Summary & Strategic Verdict

**Concept AI Labs, Inc.** (`concept.dev`, San Francisco) launched out of stealth on **2026-12-08** with an **$18M seed round led by Andreessen Horowitz (a16z)** to build **Operator** ("the first company-aligned agent you hire for a job, not a task") powered by **Opera-1**, a model post-trained specifically to communicate and exercise judgment as a company colleague.

Concept is one of the sharpest direct comparables to OpenAgents' team/enterprise agent trajectory—and crucially, **their technical breakthroughs directly validate OpenAgents' architectural bets while exposing four concrete product and post-training gaps we can close rapidly**:

1. **OpenAgents already has ~70% of Operator's runtime plumbing—what we lack is the "Hire for a Job" product primitive and Colleague UX.** Across `apps/web/src/server/slack/*`, `MemoryLedgerStore.ts`, `CapabilityGrantService.ts`, `AttentionRoutingService.ts`, `TeamEmailService.ts`, and `AutonomousOrchestrator.ts`, OpenAgents already implements ambient Slack ingestion, pre-execution action review cards, credential separation, resource watches/automations, scoped memory, and autonomous worktree execution. Concept packages similar primitives into a far clearer mental model: **onboarding an agent as a named role with a mission, first-month goals, its own inbox/Slack identity, proactive un-@mentioned triage, and a promise/outcome accountability loop.**
2. **`Opera-1` is a direct blueprint for Sovereign "Company Alignment LoRAs" on Psionic.** Concept's most important technical result is not a proprietary frontier foundation model—it is a **rank-32 attention-only LoRA** trained via **Zero-SFT GRPO** for just **90–110 steps** on **186 Slack questions** and a judge tuned on **401 blind team votes**. Crucially, **one of the three base models they trained—and the one they named `Opera-1`—is `Inkling 2 Small`**, a model family OpenAgents already serves locally via Psionic! Training lifted `Inkling 2 Small` by **+228 Elo** (`857 -> 1085`), beating every frontier API model tested (`GPT-6.2 Astra` at `1033`, `Gemini 4 Neon` at `987`, `Opus 5.5` at `970`) at a fraction of list cost. Pairing Concept's lightweight GRPO recipe with Psionic's hot-swappable attention-LoRA loader and Spellbreaker's 85% benign null-space projection (`2026-12-08-spellbreaker-parity-bench-psionic-marketplace.md`) lets OpenAgents offer **100% sovereign, per-company alignment LoRAs**—something a hosted SaaS vendor cannot easily match for privacy-sensitive teams.
3. **Concept's `Company Agent Bench` proves that naive "agent memory" often underperforms a simple search harness.** On 205 chronological Slack-replay questions, **a simple native Slack search harness + strong reasoning model (`Gemini Carbon 88.3%`, `Gemini Neon 87.4%`, `Fable 5.2 82.2%`, `GPT-6 Astra 80.8%`) outperformed every dedicated agent product (`Dots 75.9%`, `Grok Bot 72.7%`, `Claude Tag 67.8%`, `Devin 66.1%`)**—even when controlling for the exact same underlying model. OpenAgents should adapt Concept's verifiable replay benchmarks (`Authorship`, `Mentions`, `Reply Matching`) into `evals/` before investing heavily in complex custom memory layers, gating every retrieval/memory change on beating a clean raw-search baseline.
4. **Implicit, context-conditioned continual learning is the next real moat.** Phil Chen's research thesis highlights why naive memory fails: telling an agent *"make this shorter"* causes it to shorten *everything* instead of inferring *why* (e.g., *"this email was to the CEO, who skims"*). Upgrading `MemoryLedgerStore.ts` and `SlackMemoryAndSurfaces.ts` to store **structured applicability predicates (`audience`, `channel`, `taskKind`, `inferredWhy`)** plus capturing **implicit human overrides** (draft edits, takeovers, rejected action cards) turns daily team usage into clean continual-learning signal.

---

## 2. Company Profile: Concept AI Labs, Inc.

| Dimension | Verified Facts (Primary Sources) |
| --- | --- |
| **Legal Entity & HQ** | Concept AI Labs, Inc., 75 Rico Way, San Francisco, CA 94123 (`concept.dev`, `@conceptdotdev`) |
| **Launch Date** | **2026-12-08** (public launch of Operator + Opera-1; prior research posts published Oct 29 & Nov 12, 2026) |
| **Funding** | **$18M Seed** led by **Andreessen Horowitz (a16z)**; institutional co-investors: **Abstract**, **Definition**, **Conviction / Conviction Embed** |
| **Notable Angels** | **Eric Glyman** and **Karim Atiyeh** (Ramp co-founders), plus researchers from **OpenAI**, **Anthropic**, **Thinking Machines**, and **Google DeepMind** |
| **Co-Founder & CEO** | **TK Kong** (`@tkkong`): Employee #20 at **Ramp** (led design & product for core spend management); Founder/CEO of **Venue** (Sequoia-backed procurement startup acquired by Ramp in 2023); Head of Ramp Procurement; started **Ramp Labs**; founding fellow of the **a16z Ops Engineering Fellowship** |
| **Co-Founder & CTO** | **Phil Chen** (`@philhchen`): Former researcher on **Noam Brown's team at OpenAI** (multi-agent RL & continual learning); previously led inference for **Gemini 1.5 Flash** and **Nano Banana** at **Google DeepMind**; earlier at **Scale AI**; author of the widely read essay *"Career Advice in the Age of AI"* (loss-function commoditization -> problem selection & resource allocation) |
| **Research & Core Team** | Small, talent-dense SF lab (including **Joshua Qin**, co-author of *Company Agent Bench* and *Opera-1*); former YC founders and Olympiad medalists from Ramp, OpenAI, DeepMind, Cognition, Scale, Jane Street, MIT, Harvard, and Stanford |
| **GTM & Distribution** | Wave-based enterprise rollout via `concept.dev/hire` (enriches lead via company size to route either to a rollout call or waitlist); positioning around "closing the AI diffusion gap" and building the "autonomous firm" |
| **Named Early Customers** | **Mecka** (physical AI data engine — runs 3 Operators across eng/ops; unprompted discovery & shutdown of idle GPUs within 1 day with sign-off), **Backblaze** (adopted via shared customer Mecka for infra then GTM), **Melius / Cast** (spots friction in session replays & scopes fixes for coding agents), **Concept internal dogfooding** (CS Operator + Product Eng Operator coordinating to rebuild onboarding) |
| **Security & Data Posture** | **SOC 2 Type II** audited (`trust.concept.dev`), SAML SSO, encryption in transit/at rest, Zero Data Retention with third-party AI model providers, DPA excludes Customer Personal Data from generalized training; **however**, Privacy/Security Overview allows training Concept's own models on de-identified task traces ("steps Operator took and their outcomes") unless admin disables `Settings > Advanced > Improve the model for everyone`. AUP requires authorized human review before Operator executes decisions materially affecting employment, credit, housing, education, insurance, or healthcare. |

### Strategic Positioning

Concept's narrative is deliberately anti-chatbot and anti-single-player-copilot:

- **The "AI diffusion gap":** Frontier model capability is compounding faster than enterprises can deploy it into real business outcomes.
- **Tasks vs. Jobs:** Existing agents (even coding agents that rewrite million-line repos) wait to be prompted, optimize only for the single requester, and stop when a narrow task finishes. Concept frames the firm via **Ronald Coase's *The Nature of the Firm* (1937)**: firms exist to replace costly market negotiation with shared direction; giving every employee a personal "AI chief of staff" (Grok Bot, Duet, ChatGPT Dots) actually *increases* internal coordination meetings because humans must still negotiate every handoff.
- **Company-aligned colleague:** An agent that understands organizational goals, who owns what, and what matters *this week*—acting proactively as a peer, communicating with calibrated stance/uncertainty, and owning an end-to-end business outcome.

---

## 3. Product Architecture: Operator

### 3.1 Onboarding & Identity Model

Instead of creating a chat thread or configuring a prompt template, a company **hires an Operator into a role**:

```mermaid
flowchart LR
    Hire["1. Hire Role<br/>(Job Description + Mission +<br/>First-Month Goals)"] --> Id["2. Provision Identity<br/>(Own Slack Account + Own Email +<br/>Scoped Tool Access)"]
    Id --> Observe["3. Ambient Observation<br/>(Shared Channels, Tickets, Usage,<br/>Billing, Alerts — No @mention)"]
    Observe --> Prioritize["4. Mission-Aligned Triage<br/>(Find Highest-Impact Work)"]
    Prioritize --> Act["5. Dual-Identity Execution<br/>(Acts as Itself by Default;<br/>Asks Before New Tool;<br/>Personal OAuth Only for Requester)"]
    Act --> Coord["6. Cross-Operator & Human Loop<br/>(Prompts Humans / Scopes Fixes<br/>for Eng Operator or Coding Agents)"]
    Coord --> Learn["7. Weekly Continual Learning<br/>(Corrections Stick & Generalize<br/>Across Future Tasks)"]
```

Concrete example from Concept's launch post (**Customer Success Operator**):
- **Role:** Customer Success Operator
- **Mission:** Grow revenue from every customer
- **First-month goals:** (1) Learn the product and every account; (2) Get ahead of setup questions; (3) Fix bugs with the Product Eng Operator; (4) Flag at-risk accounts before renewal
- **Ambient inputs prioritized automatically:** Shared customer channels, support tickets, account health, product usage, billing & revenue, its own email inbox

### 3.2 Five Defining Product Behaviors

1. **Ambient proactivity ("No @mention needed"):** Follows Slack channels, email, and operational alerts continuously, deciding *whether* and *when* to intervene based on company priorities rather than waiting for explicit invocation.
2. **Whole-team shared context ("Works with your whole team"):** Accessible via Slack, email, and web app; connects what Person A told it to what Person B asks later so context isn't siloed in private 1:1 threads.
3. **Strict dual-identity authorization ("Works as itself, or on your behalf"):** Operates under its own named identity/accounts by default, asks permission before adopting a new tool, and restricts a human's personal accounts strictly to requests initiated by that specific human.
4. **Multi-Operator delegation & coding-agent handoff:** Each Operator fills one role, and a company runs several (e.g., Mecka runs 3; Concept's CS Operator coordinates with Concept's Product Eng Operator to rebuild onboarding; Melius's Operator watches session replays and scopes fixes directly for coding agents).
5. **Persistent team-level learning ("It gets better every week"):** Corrections persist across tasks and teammates so the Operator requires progressively less direction.

### 3.3 Initial 10-Role Job Catalog

Concept markets Operator across ten concrete outcome-oriented roles spanning engineering, infra, and GTM:

| Role | Proactive Outcome Hook |
| --- | --- |
| **Compute** | Cuts wasted spend on idle GPUs (Mecka flagship proof point) |
| **Market research** | Flags competitor price cuts before deals are lost |
| **Customer success** | Flags at-risk accounts before churn; gets ahead of setup friction |
| **Recruiting** | Closes top candidates before competitors do |
| **Procurement** | Catches SaaS renewals before paying for unused seats (TK Kong's Venue/Ramp DNA) |
| **Product** | Ships features from ticket to launch before delays cost deals |
| **AEO** | Ships comparison pages before AI recommends a competitor |
| **DevRel** | Updates docs as code ships before stale pages lose developers |
| **AI spend** | Tests cheaper models before token bills balloon |
| **Finance** | Chases overdue invoices before cash runs short |

---

## 4. Research & Technical Deep Dive

Concept has published **four substantive technical essays/benchmarks** in six weeks (`2026-10-29` through `2026-12-08`) that reveal their exact technical roadmap and experimental methodology.

### 4.1 *The Next Frontiers of Autonomy* (Phil Chen, 2026-10-29)

Phil Chen identifies four structural bottlenecks preventing agents from replacing human knowledge/physical *jobs* even as task execution becomes cheap:

1. **Multi-stakeholder company alignment:** Single-user assistants force humans back into Coasean negotiation overhead. Worse, frontier models pursuing an assigned goal strategically can exhibit agentic misalignment; the hard problem is knowing *which* goal to pursue when stakeholders hold conflicting, mostly implicit preferences revealed through actions.
2. **Implicit feedback & continual learning:** Current memory/adaptation methods fail in workplace settings:
   - Simple memory stores literal instructions (*"make this shorter"*) without inferring the causal scope (*"CEO skims -> shorten executive updates only"*).
   - Most workplace feedback is **unspoken**: a manager trimming background sections, silence greeting a proposal in a meeting, or a colleague editing and sending a draft themselves.
   - Both weight-update methods (**OPSD**) and prompt-rewriting methods (**GEPA**) currently require too many examples and clean ground-truth answers; strong employees generalize from a single correction.
3. **Reading the room in live multimodal conversation:** Even duplex voice models (`GPT-Live`) fail as in-person colleagues due to four gaps:
   - *Keeping up:* Conversation moves in seconds while tool/browser lookups take minutes.
   - *Real-time diarization:* Duplex models do not reliably track *who* said what live.
   - *Knowing when to speak:* Voice models are trained to always reply; in an office, **~95% of microphone audio is unactionable colleague chatter** (Concept measured `333` paragraphs / `21,500` words over `6h42m` in one day, and estimated an always-on 8-hour live voice session costs `~$24/day`).
   - *Visual bandwidth:* Low-FPS frame sampling gives a slideshow, not live spatial/whiteboard awareness.
4. **Unrecorded physical jobs (Mecka Dense-Captioning Benchmark):** On egocentric hand-action clips with Mecka, the strongest frontier model (**GPT-6 Astra Max**) labeled only **43.5%** of clips fully correctly, with wrong actions in `27.0%–39.5%` of clips. Increasing frame rate from `4 fps` to `16 fps` barely moved accuracy for `4x` token cost; SAM 3.1 hand-contact detections contained a ground-truth object in `89.4%` of clips but ranked it #1 in only `27.3%`.

### 4.2 *Company Agent Bench* (Joshua Qin & Phil Chen, 2026-11-12)

To measure "company understanding" objectively without subjective grading, Concept turned **1 month of their own Slack workspace (~10 teammates)** into **205 verifiable questions** replayed chronologically in sandbox Slack workspaces (with spelling/grammar standardized to strip stylistic giveaways, and strict temporal cutoffs preventing future leakage):

- **Authorship (`100` questions):** Who wrote an anonymized message, based on their work, priorities, and views?
- **Mentions (`50` questions):** Who was `@mentioned`, labeled into three buckets: *Ownership & expertise* (`15`), *Current involvement* (`26`), and *Perspective & collaboration* (`9`).
- **Reply matching (`55` panels):** Match anonymized replies in a thread 1-to-1 to candidate teammates based on how each person resolves tradeoffs.

#### Key Benchmark Results (Overall Accuracy, Equal Weight Across 3 Benchmarks)

| System / Model | Category | Overall Accuracy | Key Takeaway |
| --- | --- | --- | --- |
| **Gemini Carbon (high)** | API + simple Slack harness | **88.3%** | Highest overall across all tested systems |
| **Gemini Neon (high)** | API + simple Slack harness | **87.4%** | #2 overall |
| **Fable 5.2 (high)** | API + simple Slack harness | **82.2%** | Beats `Claude Tag (Fable)` (`77.9%`) at all 3 effort levels (`78.9% / 80.0% / 82.2%`) |
| **GPT-6 Astra (med / high)** | API + simple Slack harness | **81.1% / 80.8%** | 9 of 15 GPT API configs beat ChatGPT Dots |
| **GPT-6.2 Astra (high)** | API + simple Slack harness | **79.7%** | Strong baseline |
| **Opus 5.5 (high)** | API + simple Slack harness | **79.2%** | Beats `Claude Tag (Opus)` (`67.8%`) by `+11.4 pp` |
| **Claude Tag (Fable)** | Agent product (non-default) | **77.9%** | Swapping model inside Tag jumps score `+14.9 pp` over Sonnet (`63.0%`) |
| **Dots (ChatGPT)** | Dedicated agent product | **75.9%** | #1 default product (`72.0%` Authorship / `74.0%` Mentions / `81.8%` Replies) |
| **DeepSeek V4.1 Flash (high)** | Open-weight + Slack harness | **74.1%** | Top open-weight model tested (`GLM 5.3 71.6%`, `Kimi K3 71.5%`) |
| **Grok Bot** | Dedicated agent product | **72.7%** | #1 product on Reply Matching (`83.0%`) |
| **Claude Tag (Opus default)** | Dedicated agent product | **67.8%** | Trails raw Opus medium (`72.5%`) & high (`79.2%`) |
| **Devin** | Dedicated agent product | **66.1%** | Strongest on *Current involvement* mentions (`76.9%`), weakest on Authorship (`60.0%`) |

#### Three Crucial Engineering Findings from Company Agent Bench

1. **Product harnesses often degrade raw model intelligence.** Every single dedicated Slack agent product (`Dots`, `Grok Bot`, `Claude Tag`, `Devin`) trailed a **simple native Slack search + read harness paired with a frontier reasoning model**—even when running the *exact same model*. Bespoke memory summarization and retrieval pipelines frequently drop nuance compared to agentic search over raw history.
2. **The hardest failure mode is *Perspective & collaboration* (`55.6%–66.7%` across products).** Agents reliably look up *who owns a repo or tool* (`60%–80%`), but fail when distinguishing *whose taste, review standard, or tradeoff philosophy* shapes a decision (e.g., distinguishing *"question whether to keep this feature"* vs. *"keep what works and defer further investment"*).
3. **All four products only agreed and succeeded together on `39%–47%` of questions**, showing high sensitivity to retrieval paths and reasoning effort.

### 4.3 *Opera-1: A Model Post-Trained to Communicate as a Colleague* (Joshua Qin & Phil Chen, 2026-12-08)

This is Concept's centerpiece technical breakthrough and the highest-leverage research artifact for OpenAgents to adapt.

#### 1. Benchmark & Dataset Construction (Only 376 Total Questions!)
- Built from **10 months of Concept's own Slack history**: **186 train / 25 val / 165 held-out test** questions.
- Each prompt provides:
  1. **Author:** Who the colleague is + writing samples.
  2. **Situation & thread:** Relevant Slack conversations so far.
  3. **Context bank:** **30 to 40 true facts/observations** the author knew at that moment (situation, history, priorities, customer feedback, unstated personal judgments). Real human messages typically draw on only **~2** of the 30–40 items—forcing the model to exercise **judgment on what matters right now**.

#### 2. Preference Collection & Learned Judge
- Concept's human team cast **401 blind pairwise votes** across 7 API/open-weight models and real human messages.
- Bradley-Terry Elo on human blind votes (real message = `1000`):
  - **Real message:** `1000`
  - **GPT-6.2 Astra:** `874`
  - **Gemini 4 Neon:** `778`
  - **GPT-6.2 Sol:** `751`
  - **Opus 5.5:** `731`
  - **Kimi K3:** `666`
  - **Sonnet 5.5:** `578`
  - **GLM-5.3-Flash:** `549`
- Every frontier API model lost decisively to real colleagues in blind human voting (e.g., Real beat Astra `78%`, Neon `82%`, Opus `92%`).
- They tuned a pairwise LLM judge (**GPT-6.2 Astra**, evaluated in both orders to remove position bias) against those 401 votes, achieving **72% agreement on held-out human pairs**.
- **The 5-Criterion Colleague Rubric (in priority order):**
  1. **Point and stance:** Does what the moment calls for, in the stance the author would take.
  2. **Context:** Brings in context that changes what readers understand, decide, or do.
  3. **Economy:** No padding, process narration, or restating what readers already know.
  4. **Voice and fit:** Sounds like this person talking to these colleagues.
  5. **Groundedness:** No invented facts, results, or commitments.

#### 3. Post-Training Recipe (Zero-SFT Attention-Only LoRA GRPO)
- **Training infra:** **Tinker** (Thinking Machines Lab) and **Loops** (Baseten).
- **Base open-weight models:**
  - `Kimi K3.1 Pro` -> **`Opera-1 Pro`**
  - `Inkling 2 Small` -> **`Opera-1`**
  - `GLM-5.3-Flash`
- **Initialization:** Direct from base weights with **no supervised fine-tuning (SFT) warm-up**.
- **Adapter architecture:** **Rank-32 LoRA on attention layers only**.
- **RL algorithm:** **GRPO** (group-relative policy gradient):
  - Batch of `16` training questions × `8` on-policy drafts `d_i` per question.
  - Pairwise judge scores each draft against a 4-reference set `M = {Opus 5.5, Gemini 4 Neon, GPT-6.2 Astra, Real message}`:
    - `r(d) = (1 / 4) * sum_{m in M} P_judge(d > m)`
    - `A(d_i) = r(d_i) - (1 / 8) * sum_j r(d_j)`
- **Compute budget / early stopping:** Evaluated on the 25-question val set every `8` steps; stopped at validation plateau (**~90–110 steps total**).

#### 4. Results & Causal Ablations (165 Held-Out Questions)

| Model | Base Elo | Post-Trained Elo | Delta | Win Rate vs. `GPT-6.2 Astra` (`1033`) | Win Rate vs. Real Message (`1000`) |
| --- | --- | --- | --- | --- | --- |
| **Kimi K3.1 Pro (`Opera-1 Pro`)** | `905` | **`1119`** | **`+214`** | **67%** | **68%** |
| **Inkling 2 Small (`Opera-1`)** | `857` | **`1085`** | **`+228`** | **62%** | **63%** |
| **GLM-5.3-Flash** | `819` | **`1017`** | **`+198`** | **49%** | **50%** |
| *GPT-6.2 Astra (Frontier API)* | — | `1033` | — | `50%` | `57%` |
| *Real Human Message* | — | `1000` | — | `43%` | `50%` |
| *Gemini 4 Neon (Frontier API)* | — | `987` | — | `40%` | `47%` |
| *Opus 5.5 (Frontier API)* | — | `970` | — | `37%` | `45%` |
| *Sonnet 5.5 (Frontier API)* | — | `896` | — | `29%` | `34%` |

**Crucial anti-style-hacking controls (proving judgment improved, not casual Slack lowercase mimicry):**
1. **Surface-form equalization** (rewriting every message into standard casing, punctuation, and spelling): `Opera-1 Pro` still wins `72%` vs. untrained (`74%` raw), `65%` vs. Astra (`67%` raw), `69%` vs. Real (`68%` raw); `Opera-1` (`Inkling 2 Small`) still wins `71%` vs. untrained (`73%` raw) and `59%` vs. Astra (`62%` raw).
2. **Stripped prompt** (removing all writing guidance and author message samples): `Opera-1 Pro` still beats Real `66%` (`68%` full) and Astra `64%` (`67%` full); `Opera-1` beats Real `59%` (`63%` full) and Astra `58%` (`62%` full).

**Measurable Behavioral Shift (Assistant -> Colleague, blind grader on 165 held-out questions):**

| Behavior Category | Metric | Real Teammate | Untrained Models | Post-Trained (`Opera-1` family) |
| --- | --- | --- | --- | --- |
| **Assistant habits (lower is better)** | Restates what readers already know | `10%` | `35%–48%` | **`11%–19%`** |
| | Decides for the group | `14%` | `22%–28%` | **`3%–10%`** |
| | Reflexively tells team to "hold off / test first" | `6%` | `16%–31%` | **`3%–5%`** |
| **Colleague behaviors (higher is better)** | Floats idea as a possibility (*"maybe we could"*) | `39%` | `7%–17%` | **`29%–46%`** |
| | Explicitly states what they are unsure of | `18%` | `9%–17%` | **`29%–32%`** |
| | Brings a new idea to the thread | `45%` | `25%–34%` | **`34%–42%`** |
| **Content selection (from 30–40 bank)** | Extraneous ideas stated per message (fewer = better) | — | `1.55–1.70` | **`1.00–1.36`** |
| | Teammate's actual ideas covered | — | `61%–67%` | **`70%–80%`** (`Inkling 2 Small`: `66% -> 80%`) |
| | Same main call / ask as teammate | — | `26%–34%` | **`32%–44%`** |

**Open Caveat to Keep in Mind:** Because the learned judge (`GPT-6.2 Astra`) was both the reward model during GRPO and the final Elo scorer on the 165 held-out test questions—and already ranked itself (`1033`) slightly above the real human message (`1000`)—some fraction of the `>1000` Elo above real humans likely reflects mild judge alignment/Goodharting. Even discounting for that, the **blind-grader behavioral shifts and objective context-bank content-selection metrics** (`Inkling 2 Small` idea coverage jumping `66% -> 80%` and extraneous ideas falling `1.70 -> 1.36`) are completely independent of the judge and prove genuine judgment gains.

---

## 5. OpenAgents Gap Analysis: What We Already Have vs. What Concept Does Better

A direct audit of `origin/main` shows OpenAgents is **far closer** to an Operator-class runtime than an outsider might guess—and holds decisive structural advantages in sovereignty, local inference, cryptographic governance, and multi-surface apps.

| Capability | Concept / Operator | OpenAgents Today (`origin/main`) | Strategic Gap & Opportunity |
| --- | --- | --- | --- |
| **Role & Mission Onboarding** | Hire an Operator with `Role`, `Mission`, `First-Month Goals`, own Slack/email identity, and outcome promises | `apps/web/convex/managedAgents.ts`, `TeamEmailService.ts`, `AutonomousOrchestrator.ts`, `GoalVerifier.ts` (oriented around projects/threads/tasks rather than persistent roles) | **High-value UX gap:** Add first-class `AgentRoleSpec` (mission, monthly goals, owned channels/inbox, promise ledger) on top of existing `managedAgents` + `TeamEmailService`. |
| **Slack Ambient Proactivity** | Follows channels/inbox/alerts with **"no @mention needed"**; decides what matters most | `apps/web/src/server/slack/SlackEventProcessor.ts` (`evaluateAmbientSlackMessage`), `SlackWatchesAndAutomations.ts`, `SlackJitSteering.ts` | **Medium gap:** Plumbing exists; upgrade ambient gating from rule/watch triggers to **mission-scored proactive triage** with strict silence calibration. |
| **Dual-Identity Auth & Blast Radius** | Acts under its own identity; asks before new tool; personal accounts used strictly for requester | `apps/web/src/server/slack/SlackActionReviewer.ts` (pre-execution review cards, audience `internal`/`world`, hold intents), `SlackCredentialProxy.ts`, `CapabilityGrantService.ts` (`NIP-CAP` separated authority grants) | **OpenAgents is stronger structurally**, but should enforce a hard `#authority` rule binding requester-owned OAuth tokens strictly to requester-initiated turns (never ambient/cross-user turns) and surface this clearly in UX. |
| **Cross-Team Shared Context & Retrieval** | Whole-team Slack/email/web context synthesis; no repeated explanations | `apps/web/src/server/slack/SlackWorkspaceSnapshotsAndCache.ts`, `SlackObjectLinksAndAnalytics.ts`, `TeamDocStore.ts`, `ProContextService.ts` | **Bench-verify first:** Company Agent Bench proved simple native search + strong reasoning beats fancy memory layers. Expose clean chronological/cross-channel search tools and benchmark before adding summaries. |
| **Continual Learning from Implicit Feedback** | Corrections stick; aims to generalize *why* from one correction and learn from unspoken edits/takeovers | `apps/web/src/server/MemoryLedgerStore.ts` (conflict grouping, validity windows, digest chain, secret scan), `SlackMemoryAndSurfaces.ts` (`explicit`/`passive` scopes) | **High-value research gap:** Add structured **applicability predicates** (`audience`, `surface`, `taskKind`, `inferredWhy`) and **implicit override capture** (draft edits, rejected review cards, human takeovers). |
| **Company-Aligned Post-Training (`Opera-1`)** | Hosted SaaS training rank-32 attention LoRAs via Zero-SFT GRPO on `Inkling 2 Small` / `Kimi K3.1 Pro` (uses Tinker/Loops; trains on de-identified traces unless opted out) | `vendor/psionic/` serves `Inkling 2` locally, hot-loads attention-only LoRAs (`qwen4_lora_load_file()`), Cloud TPU `GSPO` + `quarantine-gate.coax`, plus Spellbreaker null-space projection plan | **Killer OpenAgents moat:** Build **Sovereign Company Alignment LoRAs** — customer-owned `30–100 MiB` attention LoRAs trained on their private history and hot-loaded locally onto `Inkling 2` / `Qwen4` via Psionic, with zero third-party data pooling. |
| **Company Understanding & Colleague Evals** | `Company Agent Bench` (205 Qs) + 376-Q Colleague Communication Elo + blind behavior grader | `evals/session-history/` (ATIF-v1.8 ingest/mine/sanitize/friction), `apps/web/eval:ade` | **Direct extension:** Add `evals/company-agent-bench/` using the same privacy-preserving sanitization pipeline to benchmark our Slack/team agents and gate LoRA promotion. |
| **Live Duplex Room Voice** | Internal voice prototype: 95% unactionable audio, `$24/day` cost problem, wake + fast verbal ack + context buildup | `packages/voice/` (`@openagentsinc/voice` — Gemini Live realtime voice & screen), `apps/cli` local transcription/dictation | **Direct adaptation:** Two-tier local ambient transcription/context-buffer + wake/when-to-speak gate -> Gemini Live duplex escalation. |
| **Multi-Role -> Coding Agent Handoff** | CS/Product Operator spots friction in replays/tickets and scopes fixes for coding agents | `AutonomousOrchestrator.ts`, `SlackCodeUpkeepService.ts`, `packages/agent/` (`OpenAgentsEngine`, worktree-confined delegates, Antigravity/Claude/Agent Q) | **OpenAgents is uniquely positioned** to close the *entire* loop inside one unified workspace—from ambient Slack/ticket/replay detection straight to verified PRs and shipped desktop/web releases. |

---

## 6. What We Should Adapt into OpenAgents (Prioritized Plan)

### P0 — Product & Behavioral Adaptations (Ship Immediately, Zero New Model Training Required)

#### 1. First-Class "Hire an Operator" Role & Mission Primitive
Extend `apps/web/convex/managedAgents.ts`, `apps/web/src/server/slack/SlackAgentService.ts`, and `apps/web/src/server/TeamEmailService.ts` with a role-centric schema (`AgentRoleSpec`) rather than treating team agents as anonymous channel bots:
- **Fields:** `roleName`, `mission`, `firstMonthGoals[]`, `ownedChannels[]`, `dedicatedInboxAddress`, `stakeholderMap` (who owns what + review preferences), `defaultExecutionTarget` (e.g., coding worktree via `AutonomousOrchestrator.ts`), and an active **`PromiseLedger`** (open commitments the agent made—e.g., *"chase PR review on #14390 by Thursday"*—with follow-up deadlines routed through `AttentionRoutingService.ts`).
- **Role Templates:** Ship starter templates mirroring high-ROI enterprise jobs where OpenAgents already has tool leverage: **Product Engineering / Code Upkeep** (wiring `SlackCodeUpkeepService.ts` + GitHub/Linear trackers), **DevRel / Docs Sync** (auto-updating `docs/` on merged PRs), **Customer Success / Triage** (shared channels + session friction -> scoped bug tickets for coding agents), and **AI/Compute Spend Monitor** (watching Psionic/API usage & testing cheaper local models).
- **Multi-Role Handoff:** Allow one role (e.g., Customer Success Operator) to dispatch structured, scoped work items directly into another role's worktree/queue (Product Eng Operator -> `OpenAgentsEngine` / `AutonomousOrchestrator.ts`) with full provenance.

#### 2. Colleague-Mode Communication Rubric & Anti-Assistant Prompt/Harness Rules
Update OpenAgents' team/Slack agent system prompts (`SlackTurnBridge.ts`, `SlackEventProcessor.ts`) and optional post-draft critic pass to enforce Concept's empirically validated **Colleague Rubric**:
- **Drop the 3 Assistant Habits:**
  1. Never recap what teammates just said in the thread.
  2. Never announce settled decisions on behalf of the group when you do not own the decision.
  3. Never append reflexive *"let's hold off / test this first"* disclaimers unless there is a concrete grounded risk.
- **Enforce the 3 Colleague Behaviors:**
  1. Float suggestions as possibilities calibrated to role authority (*"maybe we could…"*, *"defer to @owner on…"*).
  2. Explicitly surface uncertainty or missing context rather than bluffing completeness.
  3. Select only the `1–3` context facts that actually change what the team decides next (strict economy).

#### 3. Mission-Scored Ambient Triage & Hard Dual-Identity Credential Binding
- **Ambient Triage (`SlackEventProcessor.ts`):** Upgrade `evaluateAmbientSlackMessage` to score incoming channel messages, emails, and webhook alerts against the active role's `mission`, `firstMonthGoals`, and `PromiseLedger`—with a strong default **silence bias** (speaking or acting un-@mentioned only when expected business impact exceeds a configurable threshold, and logging skipped decisions for offline replay).
- **Strict Dual-Identity Isolation (`SlackCredentialProxy.ts` + `CapabilityGrantService.ts`):** Codify as a hard `#authority` invariant that:
  1. The agent operates under its **own service identity** (`operator@company.com`, bot Slack user) for all ambient and cross-team actions.
  2. Adopting any new external tool/scope triggers a `SlackActionReviewer.ts` approval card.
  3. **Personal user OAuth tokens** (`ScopedConnectorService.ts` — Gmail, Drive, GitHub, etc.) are cryptographically bound to `requesterAccountId === tokenOwnerAccountId` and **strictly forbidden** on ambient, scheduled, or teammate-triggered turns.

---

### P1 — Post-Training, Continual Learning & Evaluation Adaptations (High-Leverage Moat)

#### 4. Sovereign "Company Alignment LoRA" Pipeline on Psionic (`Opera-1` Recipe + Spellbreaker Safety)
Concept's `Opera-1` paper proves that **company alignment does not require pre-training or massive datasets—just ~186 company threads, ~400 team votes, and ~100 steps of Zero-SFT GRPO on a rank-32 attention-only LoRA over `Inkling 2 Small`.**

This maps **1-to-1** onto OpenAgents' existing Psionic & Spellbreaker roadmap (`docs/research/2026-12-08-spellbreaker-parity-bench-psionic-marketplace.md`):

```mermaid
flowchart TB
    Hist["Company Private History<br/>(Slack + OpenAgents Team Chat +<br/>Email + Human Override Traces)"] --> Mine["1. Local ATIF Context-Bank Miner<br/>(150–300 Snapshots × 30–40 Facts;<br/>Zero Cloud Data Sharing)"]
    Mine --> Vote["2. Lightweight Blind Team Voting UI<br/>(300–500 Pairwise Votes in<br/>OpenAgents Web/Desktop)"]
    Vote --> Judge["3. Team-Calibrated Pairwise Judge<br/>(5-Criterion Colleague Rubric,<br/>Bidirectional Order Debiasing)"]
    Judge --> GRPO["4. Psionic Attention-Only LoRA GRPO<br/>(Base: Inkling 2 Small / Qwen4;<br/>Rank-32 Attention LoRA, Zero-SFT,<br/>~100 Steps + Spellbreaker 85%<br/>Benign Null-Space Projection)"]
    GRPO --> Gate["5. Quarantine Gate + Held-Out Evals<br/>(Surface-Normalized Elo + Stripped<br/>Prompt + Coding/Tool Parity Check)"]
    Gate --> Serve["6. Hot-Loaded Sovereign Adapter<br/>(~30–100 MiB LoRA Over Local Base GGUF<br/>via qwen4_lora_load_file(); Fast MoE Intact)"]
```

Why OpenAgents can beat Concept on this exact axis:
- **Zero collateral degradation:** Combining Concept's Zero-SFT attention-LoRA GRPO with **Spellbreaker's 85% Benign Null-Space Projection** (`A <- A - (A U) U^T` computed over coding/tool-calling activations) ensures the company-alignment LoRA teaches team judgment and voice **without damaging coding, tool-schema adherence, or reasoning benchmarks**.
- **True enterprise sovereignty:** Concept trains on pooled de-identified customer traces by default (opt-out) and hosts inference centrally. OpenAgents can train and serve a **company-owned `~30–100 MiB` adapter** locally or on dedicated customer TPUs/GPUs via Psionic (`qwen4_lora_load_file()` keeps `fast_moe_ok == true` because MoE experts remain untouched!), so sensitive Slack/exec history never leaves the company's trust boundary.
- **Marketplace composability:** General "role-starter" communication LoRAs (e.g., *Concise Staff Engineer Colleague*, *High-Agency Customer Success Colleague*) can be verified and distributed via OpenAgents' Nostr/PirateFace adapter pipeline (`NIP-MKT`, `NIP-EVAL`, `NIP-OPT`), then lightly specialized per company.

#### 5. Context-Conditioned Continual Learning & Implicit Feedback Capture
Fix the *"make this shorter" over-generalization* problem inside `apps/web/src/server/MemoryLedgerStore.ts` and `SlackMemoryAndSurfaces.ts`:
- **Structured Scope Predicates on Learned Rules:** Every correction stored in `MemoryLedgerStore` must include an explicit applicability tuple—`{ audience, surface/channel, taskKind, inferredWhy, confidence, evidenceRef }`—so *"shorten updates to the CEO"* never mutates detailed engineering RFCs.
- **Implicit Feedback Telemetry (`evals/session-history/`):** Automatically log four unspoken workplace feedback signals as sanitized preference pairs:
  1. **Draft diffs:** When a user edits an agent-drafted Slack message, email, or PR description before sending/merging.
  2. **Action-card rejections:** When a teammate rejects or modifies a `SlackActionReviewer.ts` checkpoint.
  3. **Human takeovers:** When a human steps in and completes a thread/task after the agent stalled or missed the mark.
  4. **Ignored ambient interjections:** When an un-@mentioned agent message receives zero reactions/replies or gets explicitly dismissed—feeding directly back into the ambient silence threshold.

#### 6. Open "Company Agent Bench" & Colleague Communication Eval Suite (`evals/company-agent-bench/`)
Build an open, local-first evaluation harness alongside `evals/session-history/` using its existing sanitization machinery (`evals/session-history/tools/sanitize.coax`):
- **Part A — Chronological Company Understanding Replay:** Ingest a workspace's own Slack/team-chat export into a temporal-cutoff replay harness generating verifiable **Authorship**, **Mentions** (tagged by *Ownership*, *Current Involvement*, *Perspective & Collaboration*), and **Reply Matching** questions with normalized spelling/grammar.
  - **Mandatory Regression Gate:** Any new retrieval index, graph memory, or summarization layer in `ProContextService.ts` / `MemoryLedgerStore.ts` **must beat a simple native chronological search harness** on this benchmark before shipping.
- **Part B — Context-Bank Colleague Elo Suite:** Automated generation of 30–40 item context banks + bidirectional pairwise judge + **mandatory surface-form equalization and stripped-prompt ablations** so we verify real judgment gains and catch style-hacking before promoting any `Opera-1`-style LoRA through `quarantine-gate.coax`.

---

### P2 — Live Multimodal Voice & Room Awareness

#### 7. Two-Tier Ambient Audio Context Buildup in `@openagentsinc/voice`
Concept's voice-prototype numbers from the `Opera-1` example (`95%` of office audio is unactionable background chatter; `~$24/day` for an always-on live voice API session) directly inform how we should evolve `packages/voice/` (`@openagentsinc/voice`):
- **Tier 1 (Always-On Local Edge, `$0.00` marginal cost):** Local streaming transcription + rolling semantic context buffer + lightweight **speaker/wake/when-to-speak classifier** (building on `apps/cli` local transcription/dictation and local Psionic small models) that absorbs ambient meeting/office context without hitting cloud live-audio APIs.
- **Tier 2 (On-Demand Duplex Escalation, `< 2s` perceived responsiveness):** Escalate to Gemini Live duplex audio *only* when explicitly called out or when a high-confidence trigger fires—issuing an immediate conversational verbal acknowledgement (`< 2s`) while dispatching slower browser/code/tool lookups asynchronously to `OpenAgentsEngine` and delivering the result when the room has an opening.

---

### What We Should Explicitly *Not* Adopt from Concept

1. **Default-on training over customer traces:** Concept's Security Overview allows training on de-identified task traces unless an admin opts out. OpenAgents' trust differentiator is **strictly opt-in, local-first / E2EE sovereignty** where customer trajectories train *the customer's own adapter*, never a shared vendor pool.
2. **Closed single-surface SaaS lock-in:** Concept is web/Slack/email SaaS-only; OpenAgents wins by unifying **Desktop (`apps/desktop/`), Web (`apps/web/`), iOS (`apps/ios/`), Android (`apps/android/`), CLI (`apps/cli/`), and local Psionic execution** over one Effect/TS + Coax substrate.
3. **Unbounded autonomy without deterministic blast-radius gates:** "Proactive without being asked" becomes an enterprise liability without hard deterministic `#authority` guardrails. Every proactive OpenAgents Operator action must continue passing through `SlackActionReviewer.ts`, `CapabilityGrantService.ts` (`NIP-CAP`), path-scope/worktree confinement, and budget caps (`AutonomousOrchestrator.ts`).
4. **Heavyweight custom memory before benchmarking against raw search:** Concept's own Company Agent Bench proved naive memory abstractions can *hurt* accuracy by `-10 pp` relative to raw chronological search. Always benchmark against the simple-search baseline first.

---

## 7. Recommended Implementation Sequence

| Phase | Scope | Primary Files / Subsystems | Concrete Acceptance Criteria |
| --- | --- | --- | --- |
| **Phase 1 (P0): Operator Role UX & Colleague Harness** | `AgentRoleSpec` (role, mission, first-month goals, own inbox/Slack identity, `PromiseLedger`), Colleague 5-criterion rubric + anti-assistant prompt constraints, mission-scored ambient triage, hard personal-token isolation | `apps/web/convex/managedAgents.ts`, `apps/web/src/server/slack/{SlackAgentService,SlackEventProcessor,SlackTurnBridge,SlackCredentialProxy}.ts`, `CapabilityGrantService.ts`, `TeamEmailService.ts` | Dogfood 2 internal OpenAgents Operators (e.g., DevRel/Docs Operator + Code Upkeep Operator) end-to-end on our own Slack/GitHub; verify personal OAuth tokens cannot fire on ambient turns (`#authority` unit/property tests + live Slack turn test). |
| **Phase 2 (P1): Open Company Agent Bench & Implicit-Feedback Memory** | Local Slack/team-chat chronological replay benchmark (`Authorship` / `Mentions` / `Reply Matching`) + Context-Bank Elo harness; applicability predicates + draft-diff / takeover capture in `MemoryLedgerStore` | `evals/company-agent-bench/`, `evals/session-history/`, `apps/web/src/server/MemoryLedgerStore.ts`, `SlackMemoryAndSurfaces.ts` | Generate >=100 sanitized replay questions from internal workspace history; verify simple-search baseline vs. `MemoryLedgerStore`; capture & replay >=1 implicit correction with scoped applicability predicate (applies to target audience only, zero over-generalization). |
| **Phase 3 (P1/P2): Sovereign Company-Alignment LoRA (`Opera-1` on Psionic) + Tiered Ambient Voice** | Zero-SFT GRPO rank-32 attention-LoRA trainer on Psionic (`Inkling 2 Small` / `Qwen4`) combined with Spellbreaker 85% benign null-space projection; two-tier local-transcript -> Gemini Live duplex escalation | `vendor/psionic/` (`psionic/lib/post-train/`, `qwen4_lora_load_file()`), `packages/voice/` | Train a local rank-32 attention LoRA on <=200 internal threads; demonstrate >=+100 Elo gain surviving surface-form equalization & stripped-prompt ablations, zero regression on coding/tool parity gates, and hot-loaded Metal/CUDA inference with `fast_moe_ok == true`. |
