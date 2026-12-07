# 02 — Decoded Blueprint of `EX 05`: How Zo Runs Zo (`20 Systems · 152 Stages`)

This document decodes Zo's internal vendor-neutral exploded operating blueprint (**`EX 05 — COMPLETE EXPLODED SYSTEM ARCHITECTURE • VENDOR-NEUTRAL (20 SYSTEMS • 152 STAGES)`**, dated **2026-12-07**, [`ex-05-zo-exploded-architecture.jpg`](./ex-05-zo-exploded-architecture.jpg)).

![EX 05 — Complete Exploded System Architecture](./ex-05-zo-exploded-architecture.jpg)

> **Verbatim Blueprint Caption (`EX 05`):**
> *"Vendor-neutral exploded blueprint of all 20 systems (152 semantic stages, 150 flows, 17 inter-system handoffs) across all five operating areas as of December 7, 2026. Infrastructure and third-party tool names are replaced with generic roles (backend & frontend, bare-metal fleet, cloud fallback, telemetry store, traces & DB, CI pipeline, issue tracker, help desk). Vermilion stripes mark AI agents making judgments; dashed lines show reads, shared stores, dry-run paths, or halt branches. Repetitive fan-out edges for Slack platform, daily Documentation maintenance scans, and broad Skills & sync reads are omitted. Internal version (FIG-05-A) →."*

---

## 1. Schematic Grammar & Live Workspace Inventory

### 1.1 Node & Edge Primitives (`SCHEMATIC KEY & SNAPSHOT • 2026-12-07`)

| Visual Primitive | Schematic Role | Subtitle on Key | Zo Cloud Implementation |
| --- | --- | --- | --- |
| **Rounded Pill** | `Actor / trigger` | `people · ext. tools` | Teammates in Slack/Web/CLI, webhooks, cron clocks (`zo.schedule`), or external SaaS inputs |
| **Plain Rectangle** | `Deterministic` | `job · fn · workflow` | Zero-LLM `zo.function` handlers (Python/Node), `zo.workflow` steps, or CI scripts |
| **Vermilion-Striped Box** | `AI agent / gate` | `reason & judge` | Scoped `zo.agent` (`zo.native`) or `zo.model.decide` step performing bounded judgment |
| **Hexagon** | `Decision gate` | `yes / no rule` | Deterministic branch (`when` predicate or confidence/clarity gate) |
| **Black-Top-Bar Box** | `Durable store` | `DB · KB · archive` | `zo.database` (Postgres 18), `zo.file`/`zo.folder` (Knowledge), `zo.task`, or `zo.website` |
| **Solid Arrow (`-->`)** | `Primary flow` | Event/control push | Event subscription trigger, workflow transition, or write |
| **Dashed Arrow (`-.->`)** | `Read / halt` | Context read, dry-run, or line halt | Read-only query, `halt` rejection branch, or paused dry-run path |
| **Dotted Line (`...`)** | `Shared store` | Cross-system state link | Shared Knowledge folder, shared trace store, or unlisted embed |

### 1.2 Live Production Footprint

- **Blueprint Totals:** `20 SYSTEMS • 152 STAGES • 150 FLOWS` (`19` active systems in live registry vs. `20` in blueprint; `02.4 Production Watch` is currently paused).
- **Live Workspace Resource Counts:** `23 AGENTS • 15 WORKFLOWS • 67 SCHEDULES (39 ACTIVE / 28 PAUSED) • 24 SITES • 186 FUNCTIONS • 9 DATABASES`.
- **AI vs. Deterministic Ratio:** Only **`22–23` of the `152` stages (`~15%`)** carry the vermilion AI Agent stripe; the remaining **`~85%`** are deterministic Functions, Workflows, Decision Gates, Actors/Triggers, and Durable Stores.

---

## 2. Macro Inter-System Handoff Topology (`17` Cross-System Flows)

```mermaid
flowchart TD
    subgraph A01["01 — Customers & Community (2 Systems)"]
        S01_2["01.2 Product Feedback\n(6 stages)"]
        S01_1["01.1 Support\n(12 stages)"]
    end

    subgraph A02["02 — Building & Shipping the Product (7 Systems)"]
        S02_2["02.2 Coding Agents\n(6 stages)"]
        S02_6["02.6 Personal Coders\n(6 stages)"]
        S02_1["02.1 Change & Release\nSoftware Factory (16 stages)"]
        S02_3["02.3 Bare-Metal CI\n(9 stages)"]
        S02_4["02.4 Production Watch\n(7 stages · PAUSED)"]
        S02_5["02.5 System API Reliability\n(4 stages)"]
        S02_7["02.7 Zo Cloud Systems Health\n(6 stages)"]
    end

    subgraph A04["04 — Marketing, Design & Planning (3 Systems)"]
        S04_1["04.1 Marketing\n(12 stages)"]
        S04_3["04.3 Planning\n(6 stages)"]
        S04_2["04.2 Design\n(7 stages)"]
    end

    subgraph A03["03 — Understanding the Business (1 System)"]
        S03_1["03.1 Data\n(16 stages)"]
    end

    subgraph A05["05 — Workspace Commons & Shared Plumbing (7 Systems)"]
        S05_1["05.1 Slack Platform (6)"]
        S05_2["05.2 Workspace Bot (4)"]
        S05_3["05.3 Integrations (4)"]
        S05_4["05.4 ZOOT Research (5)"]
        S05_5["05.5 Documentation Maint. (9)"]
        S05_6["05.6 Skills & Sync (7)"]
        S05_7["05.7 Diagram Studio & Assets (6)"]
    end

    S01_2 -.->|"shared context"| S01_1
    S01_1 -->|"bugs & requests"| S02_1
    S02_1 -->|"what shipped"| S01_1
    S02_2 -->|"PRs"| S02_1
    S02_6 -->|"personal PRs"| S02_1
    S04_3 -->|"plans & specs"| S02_1
    S04_3 -.->|"UI tracking"| S04_2
    S02_1 -->|"deploys"| S02_3
    S02_1 -.->|"changes to watch"| S02_4
    S02_1 -->|"merged PRs"| S03_1
    S02_3 -->|"prod deploy"| S05_5
    S02_5 -.->|"shared traces"| S02_7
    S02_7 -.->|"usage & metrics"| S03_1
    S05_6 -.->|"diagram skills"| S05_7
    S05_7 -.->|"unlisted embeds"| S05_5
    S05_5 <-->|"keeps INDEX current"| S05_4
```

---

## 3. Complete Stage-by-Stage Decoding of All 20 Systems (`152` Stages)

### Operating Area `01` — Customers & Community (`2 Systems`, `18 Stages`)

#### `01.1 — SUPPORT` (`12` stages)
Triages inbound customer emails and Discord reports, auto-replies to routine questions in brand voice, escalates non-routine cases into human tasks that feed a weekly learning loop, and answers internal support questions in Slack.

1. **`Customer email`** (`Actor/trigger`: `support desk`) — inbound help-desk tickets.
2. **`Inbox & macros`** (`Deterministic`: `every 5–10 min`) — scheduled Function polling help desk, splitting `triage` threads vs. confirmed `bugs`.
3. **`Support ops`** (**`AI agent`**: `triages threads`) — reads `Monday learning` rules and classifies/drafts responses.
4. **`Routine?`** (`Decision gate`) — routes `yes` to direct reply, `no` to human escalation.
5. **`Customer reply`** (`Actor/trigger`: `in brand voice`) — sends bounded reply when routine.
6. **`Task for John`** (`Durable store`: `summary + draft`) — Zo Task created on non-routine edge cases (`Human handoff` pattern).
7. **`Monday learning`** (`Deterministic`: `summary packet`) — weekly codification of human-resolved tasks back into `Support ops` instructions (`Living playbook` pattern).
8. **`Discord posts`** (`Actor/trigger`: `bugs & questions`) — community slash/intake trigger.
9. **`Bug/req intake`** (`Deterministic`: `files + surveys`) — normalizes Discord + email bugs.
10. **`Issue tracker`** (`Durable store`: `tracked bugs`) — durable backlog feeding `bugs & requests` into `02.1 Change & Release` and sharing context with `01.2`.
11. **`Team digests`** (`Deterministic`: `daily & weekly`) — combines `Issue tracker` + `what shipped` (from `02.1`) and posts to **`Team Slack`** (`Actor`: `status digests`) [12]; meanwhile **`Teammates`** (`ask in Slack`) query **`Slack support bot`** (**`AI agent`**: `answers team`) *(2 stages on right sub-branch; 12–14 total nodes in box depending on actor grouping)*.

#### `01.2 — PRODUCT FEEDBACK` (`6` stages)
Continuously clusters alpha-tester Slack feedback into curated theme pages without an always-on agent.

1. **`Alpha testers`** (`Actor/trigger`: `Slack threads`) -> `threads`
2. **`Feedback job`** (`Deterministic`: `every 15 min`) -> `groups`
3. **`Feedback tables`** (`Durable store`: `grouped themes` in Postgres)
4. **`Human curation`** (`Actor/trigger`: `fixes groupings`) -.-> `edits` `Feedback tables`
5. **`Feedback pages`** (`Durable store`: `distilled themes` Knowledge/Website)
6. **`The team`** (`Actor`: `reads themes`) + dotted `shared context` link into `01.1 Issue tracker`.

---

### Operating Area `02` — Building & Shipping the Product (`7 Systems`, `54 Stages`)

```mermaid
flowchart LR
    TASK["Change task\n(moved to Ready)"] -->|"Ready"| APP["Approve (AI)\nspec review gate"]
    PR["Pull request\n(person or coder)"] -->|"opened"| CHK["Check PR (AI)\nspec + CI + review"]
    APP -->|"OK"| CHK
    APP -.->|"halt"| REJ["Back to Backlog"]
    CHK -->|"green"| LAND["Land\nrebase + gates"]
    CHK -.->|"halt"| BLK["PR blocked"]
    LAND -->|"merge"| REL["Release\nstaging -> prod"]
    LAND -.->|"halt"| NOM["No merge"]
    REL -->|"shipped"| AFT["After-deploy (AI)\ntelemetry probe"]
    REL -.->|"halt"| HLT["Line halts"]
    AFT -->|"verdict"| VER[("Ship verdict\nDone or Failed")]
    LAND -.->|"state"| DB[("change-lifecycle\ntasks & gates DB")]
    DB -.->|"sync"| CAC[("Factory cache\n2m cache + API")]
    CAC -->|"serves"| UI["Code factory UI\nlive pipeline site"]
```

#### `02.1 — CHANGE & RELEASE` (`16` stages — Zo's Software Factory)
The central nervous system of Zo's engineering org: every spec, human PR, and cloud-coder PR flows through three independent AI gates (`Approve`, `Check PR`, `After-deploy`) and two deterministic release stages (`Land`, `Release`), backed by explicit line-halt branches and a live `zo.site` pipeline UI.

- **Inputs & Pipeline Stores (5):** `Change task` (`moved to Ready`, fed from `01.1` & `04.3`), `Pull request` (`person or coder`, fed from `02.2` & `02.6`), `change-lifecycle` (`tasks & gates DB`), `Factory cache` (`2m cache + API`), `Code factory UI` (`live pipeline site`).
- **Active Gate & Release Line (5):**
  1. **`Approve`** (**`AI agent`**: `spec review gate`) — checks task spec readiness before coding/PR acceptance.
  2. **`Check PR`** (**`AI agent`**: `spec + CI + review`) — independent cold-session diff reviewer verifying spec conformance + green CI.
  3. **`Land`** (`Deterministic`: `rebase + gates`) — rebases and enforces merge invariants, recording state in `change-lifecycle`.
  4. **`Release`** (`Deterministic`: `staging -> prod`) — promotes build and triggers `02.3 Bare-Metal CI` (`deploys`), `01.1` (`what shipped`), and `03.1` (`merged PRs`).
  5. **`After-deploy`** (**`AI agent`**: `telemetry probe`) — inspects post-deploy traces and writes to **`Ship verdict`** (`Durable store`: `Done or Failed`), feeding `changes to watch` to `02.4`.
- **Halt / Rejection Terminals (5):** `Back to Backlog` (`rejected`), `PR blocked` (`mismatch`), `No merge` (`gate moved`), `Line halts` (`until cleared`), plus `Ship verdict` (`Done or Failed`).

#### `02.2 — CODING AGENTS` (`6` stages)
One-chat-per-job cloud coding workers (`Cloud coding agent` pattern).
1. **`Teammate`** (`Actor`: `zo chat or slack`) --[`task`]-->
2. **`Coder`** (**`AI agent`**: `one chat per job`) --[`starts`]-->
3. **`Cloud machine`** (`Deterministic`: `prepared image`), injected by **`Setup step`** (`creds + SSH keys`) [4] --[`test/CI`]-->
5. **`Push & PR`** (`Deterministic`: `sync devbranch` -> emits `PRs` into `02.1`) --[`stops`]-->
6. **`Machine stops`** (`Deterministic`: `idle or done`).

#### `02.3 — BARE-METAL CI` (`9` stages)
Hybrid bare-metal + cloud-fallback CI/CD runner fleet operated with an AI fleet helper.
1. **`CI pipeline`** (`Actor/trigger`: `guard + deploy`, triggered by `02.1 deploys`) --[`jobs`]-->
2. **`Bare-metal fleet`** (`Deterministic`: `dedicated nodes`) --[`ships`]-->
3. **`Backend & frontend`** (`Deterministic`: `cutover + deploy` -> triggers `05.5 Prod deploy`).
4. **`Cloud fallback`** (`Actor`: `hosted runners`) — overflow/fallback path from `CI pipeline`.
5. **`Host health`** (`Deterministic`: `every 15 min`) — periodic node check on `Bare-metal fleet`.
6. **`Alert webhook`** (`Deterministic`: `health alerts`) -> **`Eng channel`** (`Actor`: `Slack alert`) [7].
8. **`/workspace/ci`** (`Durable store`: `runbook + nodes` Knowledge folder) -.-[`runbook`]-> **`CI Helper`** (**`AI agent`**: `fleet operator`, inspects `Host health`) [9].

#### `02.4 — PRODUCTION WATCH (PAUSED)` (`7` stages)
Scheduled post-deploy regression watcher (`30m` cadence; explicitly shown as `PAUSED` in `EX 05`, demonstrating first-class schedule lifecycle visibility).
1. **`Logs, DB, UI`** (`Actor/trigger`: `live telemetry`) --[`reads`]-->
2. **`Run watcher`** (`Deterministic`: `30m tick · paused`, reads `changes to watch` from `02.1` and **`prod-watch DB`** [`watch records`] [3]) --[`results`]-->
4. **`Build digest`** (`Deterministic`: `results + history`, renders **`Dashboard`** [`live picture`] [5]) --[`digest`]-->
6. **`Judge agent`** (**`AI agent`**: `noise vs issue`) -> alerts **`Slack alert`** (`only regressions`) [7] and records **`Findings`** (`Durable store`: `open / resolved`) *(8 visual boxes, 7–8 stages)*.

#### `02.5 — SYSTEM API RELIABILITY` (`4` stages)
Daily `7:30am ET` API reliability regression report archived as HTML + JSON.
1. **`Collect evidence`** (`Deterministic`: `prod traces`, shares trace store with `02.7`) --[`spans`]-->
2. **`Reliability agent`** (**`AI agent`**: `compares days`) --[`report`]-->
3. **`Report publisher`** (`Deterministic`: `daily 7:30am ET`) --[`writes`]-->
4. **`Signed-in archive`** (`Durable store`: `HTML + JSON` authenticated Website/Knowledge).

#### `02.6 — PERSONAL CODERS` (`6` stages)
Cloned cloud developer workstations for human engineers using local/remote CLIs (`Claude Code`, `Codex`, `Cursor`) with proxy-isolated Git tokens.
1. **`Engineer`** (`Actor`: `CLI · web · IDE`) --[`wakes`]-->
2. **`Personal VM`** (`Deterministic`: `cloned workstation`) <-[`clone`]-- **`Saved snapshot`** (`Durable store`: `golden env`) [3]
4. **`Git auth proxy`** (`Durable store`/sealed cred: `scoped bot token`) -.-[`inject`]-> **`CLIs / agents`** (`Deterministic`: `+ remote agent`) [5] --[`commits`]-->
6. **`Branch & PR`** (`Deterministic`: `main protected`, sends `personal PRs` to `02.1`).

#### `02.7 — ZO CLOUD SYSTEMS HEALTH` (`6` stages — detailed in [`EXT 05`](./05-atlas-reference-architectures-and-build-specs.md))
Read-only internal observability portal + on-demand SRE triage agent. (`EXT 05` on `atlas-zo-company.zo.site/ext/` reveals that `Telemetry store` is **Pydantic Logfire** folded every 5m + 15m late-span sweep into **24-bin log-scale mergeable Postgres histograms** for `<5 ms` `1h–90d` P90s!)
1. **`Telemetry store`** (`Durable store`: `90-day logs/spans`) & **`Traces & DB`** (`Durable store`: `spans + metrics`) [2] -.->
3. **`Health data API`** (`Deterministic`: `read-only gateway`) --[`JSON`]-->
4. **`Health web app`** (`Deterministic`: `live UI + proxy`) --[`serves`]--> **`Health dashboard`** (`Actor`: `org-wide UI`) [5].
6. **`Engineer`** (`on-demand ask`) -> **`Health triage`** (**`AI agent`**: `read-only agent` querying `Health data API`).

---

### Operating Area `03` — Understanding the Business (`1 System`, `16 Stages`)

#### `03.1 — DATA` (`16` stages — `Data science team` pattern)
Self-updating analytics warehouse, metric-definition mirror, Slack data analyst, and monthly cost/drift auditor.
- **Schema & Metric Governance Row (4):**
  1. **`Repo PR sync`** (**`AI agent`**: `schema + logic`, triggered by `merged PRs` from `02.1`) -> emits `PRs` to **`Data knowledge`** (`& Slack`) [2].
  3. **`Def. proposals`** (`Deterministic`: `every push`) -.-[`verify`]-> **`KB mirror`** (`Durable store`: `metric defs + SQL`) [4].
- **Interactive Analysis & Audit Row (4):**
  5. **`Data analyst`** (**`AI agent`**: `Q&A · Python`, reads `KB mirror` & `Warehouse`) -> **`Answers`** (`Actor`: `Slack · live report`) [6].
  7. **`Mon/Thu audit`** (`Deterministic`: `& draft review`) -> **`Analyses site`** (`Durable store`: `approved charts` `zo.site`) [8].
- **Daily ELT & Alerting Row (4):**
  9. **`Product & usage`** (`Actor`: `live sources` from `02.7`) --[`5:30am`]--> **`Daily data run`** (`Deterministic`: `ELT + dbt`) [10] --[`builds`]--> **`Warehouse`** (`Durable store`: `daily tables`) [11] --[`checks`]--> **`Checks & Dash`** (`SQL + UI`) [12] -.-[`fail`]-> **`Slack alerts`** (`check failure`) [13].
- **Monthly Hygiene Row (3):**
  14. **`Monthly check`** (`Actor`: `1st · 9am ET`) -> **`Data Hygiene`** (**`AI agent`**: `cost + drift fix`) [15] -> **`Cost & drift`** (`Durable store`: `monthly reports`) [16].

---

### Operating Area `04` — Marketing, Design & Planning (`3 Systems`, `25 Stages`)

#### `04.1 — MARKETING` (`12` stages)
1. **`Marketer`** (`asks in Slack`) -> **`Marketing bot`** (**`AI agent`**: `copy · analytics`) [2] -> **`Thread reply`** (`Slack thread`) [3].
4. **`Writer`** (`drafts copy`) -> **`Draft room`** (`Deterministic`: `editing app`) [5] -> **`Draft room editor`** (**`AI agent`**: `fresh-eye critique`, `Critique and revise` pattern) [6].
7. **`Visitor & usage`** (`CRM · webhooks`) -> **`Note onboarding`** (`Deterministic`: `daily 9am cohort`) [8] -.-[`dry-run`]-> **`Dry-run nudges`** (`sends paused`) [9].
10. **`Live features`** (`release notes`) --[`11am`]--> **`Outbound email`** (`queued · dry-run`) [11] | **`Public sites`** (`Durable store`: `product + docs`) [12].

#### `04.2 — DESIGN` (`7` stages)
Generates 5 live interactive UI mocks per design request on a `zo.site` preview URL while tracking UI inventory.
1. **`Thomas`** (`Actor`: `Slack thread`) --[`asks`]--> **`Design bot`** (**`AI agent`**: `critique + explorations`) [2], reading **`Reading material`** (`Durable store`: `taste + refs`) [3].
4. **`Design ask?`** (`Decision gate`) --[`yes`]--> **`Plan, 5 mocks`** (`Deterministic`: `on preview site`) [5] --[`publishes`]--> **`Design reviews`** (`Actor`: `live zo.site`) [6].
7. `Design ask?` --[`logs`]--> **`Data UI task`** (`Durable store`: `per-project`), alongside **`UI catalog`** (`Durable store`: `inventory + diff`, linked via `UI tracking` to `04.3`).

#### `04.3 — PLANNING` (`6` stages)
1. **`External docs`** (`planning docs`) -> **`12h sync`** (`Deterministic`: `copies to KB`) [2] -> **`/workspace/plans`** (`Durable store`: `plans & specs` -> feeds `02.1 Change task`) [3].
4. **`Issues & PRs`** (`UI changes`) -> **`UX digests`** (**`AI agent`**: `Tue & Fri 9am ET`) [5] -> **`Thomas's Slack`** (`twice-weekly`) [6].

---

### Operating Area `05` — Workspace Commons & Shared Plumbing (`7 Systems`, `39 Stages`)

#### `05.1 — SLACK PLATFORM` (`6` stages — `Threaded chat bridge` pattern)
Shared ingress/egress fabric powering every Slack bot in the company (`Support`, `Coder`, `Marketing`, `Design`, `Data`, `Workspace bot`) without per-bot webhook boilerplate.
1. **`Teammate`** (`Slack thread`) --[`event`]--> **`Signed webhook`** (`Deterministic`: `verify + dedupe`) [2] --[`route`]--> **`Thread router`** (`Deterministic`: `map to session`) [3] <--> **`Slack system DB`** (`Durable store`: `apps & threads`, populated by **`Create app`** [`one-step script`] [4, 5]) -> **`App's agent`** (**`AI agent`**: `handles turn`) -> **`Reply & receipt`** (`Deterministic`: `post to thread`) [6].

#### `05.2 — WORKSPACE BOT` (`4` stages)
Read-only conversational operator for spend, quotas, and workspace status.
1. **`Teammate`** (`mentions or DM`) -> **`Workspace bot`** (**`AI agent`**: `read-only tools`, reading **`Spend & quotas`** [`activity · tasks`] [3]) -> **`Thread reply`** (`status + spend`) [4].

#### `05.3 — INTEGRATIONS` (`4` stages)
Synchronizes external SaaS issue/project providers (e.g. Linear) into workspace Postgres + Knowledge.
1. **`Provider`** (`sends package` / webhook) -> **`Linear sync`** (`Deterministic`: `Linear API`, reading **`Knowledge doc`** [`rules · mapping`] [3]) -> **`Mirrored DB`** (`Durable store`: `issues · read-only`) [4].

#### `05.4 — ZOOT` (`5` stages)
Autonomous internal/public research synthesis agent publishing essays and briefs to `zo.site`.
1. **`Operator / cron`** (`asks or scheduled`) -> **`ZOOT`** (**`AI agent`**: `research agent`) [2] -> **`Briefs & essays`** (`Slack or email`) [3], reading **`INDEX & records`** (`Durable store`: `read-only KB`) [4] and publishing to **`Public research`** (`Durable store`: `web / zo.site`) [5].

#### `05.5 — DOCUMENTATION MAINTENANCE` (`9` stages — `Self-maintaining documentation` pattern; live at `atlas-zo-company.zo.site`)
Keeps Zo's 24-chapter internal **Field Guide** and **INDEX & Atlas** `zo.site` (`atlas-zo-company.zo.site`) continuously accurate in place. See [`05 — Zo Company Atlas`](./05-atlas-reference-architectures-and-build-specs.md) (`EXT 06`) for the exact split-route (`/`, `/figures/`, `/int/` authenticated vs. `/ext/` public unlisted `noindex`) architecture.
1. **`Prod deploy`** (`any repo deploy` from `02.3`) --[`webhook`]--> **`PR/commit`** (`Deterministic`: `scope + diff`) [2] -> **`Zo Docs`** (**`AI agent`**: `runbooks + docs`) [3].
4. **`9am ET daily`** (`metadata + drift`) -> also triggers `Zo Docs`.
5. **`Clear enough?`** (`Decision gate`) — if `yes`: **`Updates pages`** (`Deterministic`: `in-place edit`) [6] -> updates **`Field Guide`** (`Durable store`: `24 live chapters`) [7] and **`INDEX & Atlas`** (`Durable store`: `live zo.site`, syncing `05.4 INDEX & records`) [8].
9. If `Clear enough?` is `no`: **`Asks in Slack`** (`waits for answer`) -> **`Maintainers`** (`clarifies` back to `Zo Docs`).

#### `05.6 — SKILLS & SYNC` (`6` stages)
Single canonical skill repository (`SKILL.md` + config) in Zo Knowledge feeding both cloud `zo.native` agents live (`up to 32` `skill_files` per Agent) and local IDE/CLI harnesses via mirror sync.
1. **`Teammate/host`** (`SKILL.md + config`) --[`edits`]--> **`Zo workspace Skills`** (`Durable store`: `canonical source`) [2].
3. `Zo workspace Skills` --[`live`]--> **`Zo native agents`** (**`AI agent`**: `read skills live`).
4. **`On-demand sync`** (`Deterministic`: `script + CLI sync`) -> writes **`Local mirror`** (`Durable store`: `~/.zo/skills/`) [5] and syncs **`Local clients`** (`IDE & CLI agents`) -> invokes **`ENG skills`** (`plan · review · ops`) [6].

#### `05.7 — DIAGRAM STUDIO & ASSETS` (`6` stages — *the system that generated `EX 05` and [`atlas-zo-company.zo.site/ext/`](./05-atlas-reference-architectures-and-build-specs.md)*)
Introspects the live Zo workspace, diffs architecture specs against live resources, and deterministically compiles semantic graphs into SVG/HTML schematics + `"Copy prompt for agent"` sheets hosted on `atlas-zo-company.zo.site` behind an unbypassable `atlas-publish` ID/secret leak gate.
1. **`Operator / skill`** (`text or spec`, fed `diagram skills` from `05.6`) --[`spec`]--> **`Diagram studio`** (**`AI agent`**: `semantic graph`) [2] --[`JSON`]--> **`render-schematic`** (`Deterministic`: `deterministic SVG`) [3] --[`SVG + HTML`]--> **`Figures / gallery`** (`Durable store`: `unlisted zo.site`, feeding `unlisted embeds` to `05.5 INDEX & Atlas`) [4].
5. **`zo-sys-describe`** (`Deterministic`: `writes spec` from live workspace API) --[`audits`]--> **`Audit & diff`** (`Durable store`: `drift vs live` — explaining how the legend knows `19 SYSTEMS IN NOW DB` vs `20` in the blueprint!) [6].
