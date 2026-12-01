# Spec: Public Teams, Public Follow-Along Projects, and the Psionic Ergo 1.1T Public Project

**Date:** 2026-12-01  
**Status:** Phase 1 & 3D Observatory Implemented  
**Target Area:** `web/` (Confect schema, server routes, public UI + `@openagentsinc/effect-3d` project tree), `psionic/` (Ergo 1.1T project seed)  
**Tracking Issues:** [#14246](https://github.com/OpenAgentsInc/openagents/issues/14246), [#14243](https://github.com/OpenAgentsInc/openagents/issues/14243), [#14242](https://github.com/OpenAgentsInc/openagents/issues/14242), [#14244](https://github.com/OpenAgentsInc/openagents/issues/14244), [#14247](https://github.com/OpenAgentsInc/openagents/issues/14247), [#14245](https://github.com/OpenAgentsInc/openagents/issues/14245)

---

## 1. Goal & Product Vision

OpenAgents now has private/team **Teams** and **Projects** wired into `web/` (Convex/Confect + Effect server + workspace UI). What we do not have yet is a way to **build in public** inside that same system:

1. **An `OpenAgents` Public Team (`slug: "openagents"`, `visibility: "public"`)** where OpenAgents' open-source initiatives live, readable by anyone on the internet without signing in, while keeping write/execution controls restricted to team members.
2. **A Public Follow-Along Project for Psionic Ergo 1.1T Support (`psionic-ergo`)** under that team, so anyone can follow along as we integrate Amazon Ergo (1.1T total / 55B active MoE, 1M context) into Psionic — seeing the milestone tree, open GitHub issues, live code/PRs, parity benchmarks, and **curated agent runs** as work happens.
3. **A Modernized Project Tree & 3D Graph Explorer** inspired by our earlier Coax website (`apps/openagents-web/projects.coax` and `graph.coax`), giving visitors a spatial overview of all public projects, sub-projects, milestones, and cross-project dependencies, alongside a clean list view and agent-readable `index.md` mirrors.
4. **Safe External Contribution Paths** so visitors can follow progress and contribute (via GitHub issues/PRs, and optionally signed-in read-only comments/proposals) without ever gaining team workspace mutation, secret access, or compute spend permissions.

---

## 2. Audit: What Exists Today vs. What Is Missing

### 2.1 Current `web/` Teams & Projects Implementation

| Area | What Exists Today | Gap for Public Follow-Along |
| --- | --- | --- |
| **Teams schema** (`web/confect/tables/teams.ts`, `web/confect/teams.impl.ts`) | `slug`, `name`, `description`, `plan`, `status`, `settings.allowGuestAccess` (unused, defaults to `false`), roles `owner \| admin \| member \| viewer`. | **No `visibility: "private" \| "public"`** on teams. Every Confect query uses `RequireAccount` and enforces `teamMembers` membership. No public team lookup by `slug`. |
| **Projects schema** (`web/confect/tables/projects.ts`, `web/confect/projects.impl.ts`) | `visibility: "private" \| "team" \| "public"` **already exists in the schema**, plus `teamId`, `repo`, `defaultBranch`, `status`, `archived`. | **`visibility: "public"` is not enforced anywhere at runtime.** `projects.impl.ts` and `TeamProjectStore.ts` require an authenticated `accountId` and check owner/team membership. No public URL `slug`, no parent/child project hierarchy (`parentProjectId`), and no `trackedPaths` for repo commit filtering. |
| **Auth Guard & Routing** (`web/src/server/chatAuthGuard.ts`) | `/projects/*` and `/teams/*` are gated behind authenticated session cookies; `/api/projects/*` requires a logged-in user. | No unauthenticated public routes (`/projects`, `/openagents`, `/openagents/:projectSlug`, `/api/public/*`). |
| **Project Workspace** (`web/confect/projectWorkspace.impl.ts`, `web/src/client/pages/ProjectWorkspacePage.ts`) | Rich workspace with threads, PRs, issues, library artifacts, routines, workflows, MCP connectors, memory, activity feed. | Workspace payload mixes public-safe data with **sensitive private data** (MCP connector tokens/OAuth state, private threads, internal coordinator prompts, billing/spend, user emails, webhook secrets). Needs a strict **public projection + redaction layer**. |
| **Conversations & Agent Runs** (`web/confect/tables/conversations.ts`, `web/src/server/SessionEventStore.ts`) | `conversations` has `isShared?: boolean` (used for team-wide sharing) and ATIF traces/tool logs. | No opt-in `publicVisibility: "private" \| "team" \| "public"` or frozen/scrubbed public run snapshot. Publishing an agent run must be explicit per-thread/run and scrubbed of secrets, env vars, and private paths. |
| **Live Convex Data Note** | `web/` did not have `CONVEX_DEPLOYMENT` configured in this local shell during spec drafting. | Before seeding, inspect existing personal teams/projects in production Convex and decide whether to promote an existing `OpenAgents` team to `visibility: "public"` or create a dedicated `openagents` public team and move public projects into it. |

### 2.2 What to Bring Forward from the Previous Coax Website

Our previous Coax public projects system (`apps/openagents-web/projects.coax`, `graph.coax`, `project-intro.coax`, `projects/index.md`, `projects/psionic/`, `docs/projects/new-project.md`) nailed several things we should preserve and adapt:

1. **Interactive 3D Project Graph (`graph.coax`):** A WebGL/GPU node-and-edge graph (up to 1,024 nodes) showing projects, milestones, and cross-project links with live pulsing activity along edges whenever commits, issues, or agent runs fire.
2. **Structured Work Tree (`work/*.json`):** Initiatives -> Milestones -> Tasks with explicit acceptance checks, affected files, sizes, `blocked_by`, and cross-project `needs: ["pylon:..."]` links so visitors see both *what is next* and *what is waiting on another project*.
3. **Editorial Project Header (`project-intro.coax`):** Concise human-written intro, status chip (`IN DEVELOPMENT`, `LIVE`), license chip (`Apache-2.0`), repo path, and quick links to design docs / changelog.
4. **Live Repo Commit Feed Scoped by Path:** Filtering repository commits by `trackedPaths` (e.g., `psionic/lib/ergo/`, `psionic/docs/targets/ergo.md`) so the project page automatically reflects real code landing on `main`.
5. **Agent-Readable Markdown Mirrors (`/projects/<slug>/index.md`):** Every public project page also serves a clean Markdown summary for LLMs, crawlers, and CLI tools.

---

## 3. Recommended Team & Project Structure

### 3.1 Team Layout: Dedicated Public `OpenAgents` Team

Create (or promote) a dedicated public team rather than mixing private internal ops into a public team:

- **Team Name:** `OpenAgents`
- **Team Slug:** `openagents`
- **Visibility:** `public` (all non-private projects inside this team are publicly readable by default; individual projects can still override to `team` or `private` if needed for drafts).
- **Default Public Role:** Anonymous visitors and non-member signed-in users get an implicit **`public_viewer`** capability (read-only on public projections; zero access to private threads, MCP connectors, compute execution, or billing).
- **Keep Internal Ops Separate:** Any private company operations, private customer engagements, or unannounced R&D stay in a separate private team (e.g., `OpenAgents Internal`).

### 3.2 Project Hierarchy (Tree)

Support parent/child project grouping (`parentProjectId`) so OpenAgents can grow cleanly as a navigable tree:

```text
OpenAgents (Public Team: /openagents)
├── Psionic (Parent Project: /openagents/psionic)
│   └── Ergo 1.1T Support (Sub-Project: /openagents/psionic-ergo)  <-- Flagship launch project
│       ├── Milestone A: Model Pin, Config, MXFP4/BF16 Layer Executor & 1-Layer Parity (#14243 — Completed in 356ab5d560)
│       ├── Milestone B: Live Multi-Instance Pipeline-Stage Transport (#14242 — Completed in c4671e3a54)
│       ├── Milestone C: Full 64-Layer 1.1T Live GCP Bring-Up (#14244 — Completed in 35d14b0342; 0.51 tok/s CPU verified)
│       ├── Milestone D: 16-GPU Native CUDA Inference Engine (#14247 — Completed in c275b28d0f)
│       └── Follow-up: Sub-4-bit GGUF IQ2/IQ3 & Ergo-dspark Speculative Decoding (#14245 — Active now)
├── Coax (Project: /openagents/coax)
├── Pylon (Project: /openagents/pylon)  <-- Linked via cross-project dependency from Ergo Milestone D
└── OpenAgents Web & Desktop (Project: /openagents/openagents-app)
```

---

## 4. Data Model & Backend Spec (`web/confect/` & `web/src/server/`)

### 4.1 Schema Additions

1. **`teams` (`web/confect/tables/teams.ts`):**
   - `visibility: Schema.optional(Schema.Literals("private", "public"))` (default `"private"`).
   - `publicDescription: Schema.optional(Schema.String)` (editorial blurb for `/openagents`).
   - `publicLinks: Schema.optional(Schema.Array(Schema.Struct({ label: Schema.String, url: Schema.String })))` (e.g., GitHub org, Discord/Nostr, docs).
   - Index `by_public_slug` on `["visibility", "slug"]`.

2. **`projects` (`web/confect/tables/projects.ts`):**
   - Reuse existing `visibility: "private" | "team" | "public"`.
   - `slug: Schema.optional(Schema.String)` — URL-safe lowercase slug unique within a team (e.g. `psionic-ergo`).
   - `parentProjectId: Schema.optional(Schema.String)` — enables the Project Tree (`Psionic` -> `Ergo 1.1T Support`).
   - `trackedPaths: Schema.optional(Schema.Array(Schema.String))` — repo directories/files used to stream relevant commits (e.g. `["psionic/lib/ergo/", "psionic/docs/targets/ergo.md"]`).
   - `publicSummary: Schema.optional(Schema.String)` — concise editorial intro (like `COAX_INTRO`).
   - `license: Schema.optional(Schema.String)` — e.g. `"Apache-2.0"`.
   - `issueQuery: Schema.optional(Schema.Struct({ repo: Schema.String, trackingIssueNumber: Schema.optional(Schema.Number), labels: Schema.optional(Schema.Array(Schema.String)), issueNumbers: Schema.optional(Schema.Array(Schema.Number)) }))` — binds GitHub issues/milestones into the live work tree.
   - `dependencies: Schema.optional(Schema.Array(Schema.Struct({ targetProjectSlug: Schema.String, targetLabel: Schema.String, milestoneKey: Schema.optional(Schema.String), reason: Schema.String })))` — cross-project `needs` links (e.g., Milestone C -> `pylon`).
   - Index `by_team_slug` on `["teamId", "slug"]` and `by_visibility` on `["visibility", "updatedAt"]`.

3. **Curated Public Agent Runs (`conversations` + `publicRunSnapshots`):**
   - Add `publicVisibility: Schema.optional(Schema.Literals("private", "team", "public"))` and `publicSummary: Schema.optional(Schema.String)` to `conversations` (default `"private"`).
   - Add a dedicated **`publicRunSnapshots`** table (or strictly projected view) created when a team member clicks **"Publish Run to Project"**:
     - `projectId`, `conversationId`, `title`, `summary`, `publishedByDisplayName`, `publishedAt`
     - `linkedIssueNumbers`, `linkedPrNumbers`, `linkedCommits`
     - `scrubbedTurns` / `scrubbedTraceRef` (ATIF trace & tool calls passed through a secret/PII redactor before storage)
     - `metrics`: `{ durationMs, toolCallCount, filesTouched, checksPassed }`
   - **Why snapshot/publish explicitly?** Never auto-expose raw developer chats. A team member explicitly marks a relevant agent run (e.g., *"Implementing Ergo MoE router & 1-layer parity check"*) as public, previews the scrubbed transcript/diff, and publishes it to the project feed.

### 4.2 Public Read-Only API Surface

All public routes live under `/api/public/*`, require **no authentication**, set `Cache-Control: public, max-age=30, stale-while-revalidate=120`, and bypass `RequireAccount` by calling dedicated read-only Confect queries that verify `team.visibility === "public"` and `project.visibility === "public"`:

| Endpoint | Purpose |
| --- | --- |
| `GET /api/public/graph` | Returns the full public project tree (teams, projects, parent/child edges, milestones, cross-project `dependencies`, recent activity pulse timestamps) for the 3D Graph & Directory. |
| `GET /api/public/teams/:teamSlug` | Public team profile + list of its public projects. |
| `GET /api/public/teams/:teamSlug/projects/:projectSlug` | Strict public projection of a project workspace: header, editorial summary, milestones & linked GitHub issues, recent commits (filtered by `trackedPaths`), public PRs, published agent runs, public library artifacts, and activity timeline. |
| `GET /api/public/teams/:teamSlug/projects/:projectSlug/runs/:runId` | Read-only scrubbed replay of a published agent run (prompt, reasoning/plan summary, tool calls, file diffs, verification output). |
| `GET /projects/:projectSlug/index.md` & `GET /:teamSlug/:projectSlug/index.md` | Agent-readable Markdown mirror of the project (matching the legacy Coax `/projects/<slug>/index.md` convention). |
| `GET /:teamSlug/:projectSlug/feed.xml` (or `.json`) | RSS / JSON Feed of milestone completions, merged PRs, and newly published agent runs so followers can subscribe without an account. |

### 4.3 Security & Redaction Invariants (Non-Negotiable)

1. **Allowlist-only projection:** Public endpoints MUST construct responses from an explicit allowlist schema, never by spreading raw `projects`, `conversations`, or `projectWorkspace` documents.
2. **Zero secret/credential leakage:** Never include MCP connectors, OAuth tokens, webhook secrets, environment variables, API keys, billing/spend amounts, private repo tokens, or member email addresses.
3. **Secret scrubber on published agent runs:** Before a run is saved to `publicRunSnapshots`, run a deterministic redactor over prompts, tool arguments, stdout/stderr, and diffs (stripping bearer tokens, API key prefixes, `.env` values, private hostnames, and local home-directory paths).
4. **Strict read-only enforcement:** Public routes accept only `GET`/`HEAD`. Every mutating route (`/api/projects/*`, `/api/teams/*`, terminal, workflows, coordinator) continues to enforce authenticated team membership and role checks (`canWriteTeamRole`).
5. **Default-private safety:** Creating a new thread or agent run inside a public project defaults to `publicVisibility: "private"` unless explicitly published by a team member.

---

## 5. Frontend & 3D Project Tree Experience

### 5.1 Public Routes & Auth Guard Updates

Update `web/src/server/chatAuthGuard.ts` and the client router so the following routes render cleanly for signed-out visitors (with SSR OpenGraph metadata for link previews):

- `/projects` (when signed out, or via a **"Public Showcase"** tab when signed in): Global public projects directory + 3D Tree Graph.
- `/:teamSlug` (e.g., `/openagents`): Public Team page showing the OpenAgents mission, project tree, and live cross-project activity.
- `/:teamSlug/:projectSlug` (e.g., `/openagents/psionic-ergo`): Public Project Follow-Along page.
- `/:teamSlug/:projectSlug/runs/:runId`: Public read-only Agent Run viewer.

*(Signed-in team members viewing a public project see a subtle **"Open Workspace / Manage"** switch to jump into the full interactive workspace, plus **"Publish to Public"** actions on threads and library items.)*

### 5.2 The 3D Project Tree & Graph View (Modernized from `graph.coax`)

Inspired by `apps/openagents-web/graph.coax` and `projects.coax`:

- **Canvas / WebGL 3D Graph:**
  - **Root node:** `OpenAgents` team.
  - **Branch nodes:** Projects (`Psionic`, `Coax`, `Pylon`, ...) and sub-projects (`Ergo 1.1T Support`).
  - **Leaf / Orbit nodes:** Milestones (A, B, C, Follow-up) and active PRs / published agent runs.
  - **Cross-project dependency edges:** Dashed glowing links (e.g., `psionic-ergo:milestone-c` -> `pylon`).
  - **Live Activity Pulses:** Commits, PR merges, and published agent runs send a light pulse along the edge from the leaf node to the project root, with color-coded status (open, in-progress, verified/merged, blocked).
  - **Click-to-focus:** Clicking any node zooms the camera smoothly and opens a side drawer with the node's summary, status, and "Open Project ->" link.
- **Accessible 2D Tree / List Toggle:** A single toggle switches between **3D Graph** and **Structured Tree List** (and automatically falls back to 2D on reduced-motion or low-GPU devices).

### 5.3 Public Project Follow-Along Page (`/openagents/psionic-ergo`)

Organized into five crisp sections:

1. **Editorial Header:**
   - Breadcrumb (`OPENAGENTS / PSIONIC / ERGO 1.1T SUPPORT`), status chip (`IN DEVELOPMENT`), license (`Apache-2.0`), GitHub repo link, **`index.md`** link, and **Follow (RSS / Copy Feed)** button.
   - 2–3 sentence overview of the goal (native Coax/Psionic inference & distributed pipeline execution for Amazon Ergo 1.1T MoE).
2. **Roadmap & Milestone Tree:**
   - Visual milestone cards (Milestones A, B, C, Follow-up) synced with GitHub issues (#14246 umbrella + #14243, #14242, #14244, #14245).
   - Progress bars, acceptance criteria checklist, `blocked_by` relationships, and cross-project dependency pills (e.g., `Needs: Pylon`).
3. **Live Code & PR Stream:**
   - Recent commits touching `psionic/lib/ergo/` and `psionic/docs/targets/ergo.md`, with direct GitHub commit/diff links.
   - Linked open and recently merged PRs with CI / parity status badges.
4. **Curated Agent Runs (Live Build Log):**
   - Feed of published agent runs showing what OpenAgents agents actually built, tested, and verified (e.g., *"Drafted Ergo MoE router in Coax"*, *"Verified 1-layer BF16/MXFP4 parity against HuggingFace reference"*).
   - Clicking a run opens the read-only scrubbed transcript, tool calls, file diffs, and benchmark/parity tables.
5. **Artifacts & Contribute Panel:**
   - Public design docs (`psionic/docs/targets/ergo.md`), benchmark charts, and architecture diagrams.
   - **Contribute CTA:** Links to open "good first issue" / milestone tasks on GitHub, contribution guidelines (`CONTRIBUTING.md`), and (Phase 2) signed-in read-only discussion/proposal submissions.

---

## 6. Seed Definition: `Psionic: Ergo 1.1T Support` Public Project

Once the public team/project plumbing is in place, seed the flagship project with these exact fields:

- **Team:** `openagents` (`visibility: "public"`)
- **Project Slug:** `psionic-ergo`
- **Parent Project:** `psionic`
- **Name:** `Psionic: Amazon Ergo 1.1T Support`
- **Visibility:** `public`
- **License:** `Apache-2.0`
- **Repo:** `OpenAgentsInc/openagents`
- **Tracked Paths:**
  - `psionic/docs/targets/ergo.md`
  - `psionic/lib/ergo/`
  - `psionic/platform/stage-host.c`
  - `psionic/tests/ergo_parity.py`
  - `psionic/tests/ergo_stage_parity.py`
- **Editorial Summary:**
  > Adding native inference and distributed pipeline-parallel execution for Amazon Ergo (1.1T total / 55B active MoE, 1M context window) to Psionic, written in Coax. Follow along as we build MXFP4/BF16 layer parity, multi-instance pipeline transport, and full 1.1T 8-GPU deployment.
- **Milestones (mapped 1:1 to GitHub tracking issues):**
  - **Umbrella:** [#14246](https://github.com/OpenAgentsInc/openagents/issues/14246) — *Psionic: Add Amazon Ergo (1.1T MoE, 55B active) inference & distributed pipeline support* (`open`)
  - **Milestone A:** [#14243](https://github.com/OpenAgentsInc/openagents/issues/14243) — *Model pin, config, MXFP4/BF16 layer executor & 1-layer parity* (`completed` in commit `356ab5d560`)
    - Landed on `main`: `psionic/docs/targets/ergo.md`, `psionic/lib/ergo/{types,router,attention,ffn,layer,tokenizer,device-kernels}.coax`, and `psionic/tests/ergo_parity.py`.
  - **Milestone B:** [#14242](https://github.com/OpenAgentsInc/openagents/issues/14242) — *Live multi-instance pipeline-stage transport (PP over TCP/Unix socket)* (`completed` in commit `c4671e3a54`)
    - Landed on `main`: `psionic/lib/ergo/{stage-wire,stage-run}.coax`, `psionic/platform/stage-host.c`, and `psionic/tests/ergo_stage_parity.py`.
  - **Milestone C:** [#14244](https://github.com/OpenAgentsInc/openagents/issues/14244) — *Full 64-layer 1.1T live GCP bring-up* (`completed` in commit `35d14b0342`; 0.51 tok/s native CPU end-to-end verified on `n2-highmem-128`)
    - Landed on `main`: `psionic/platform/ergo-infer.c`, `psionic/tools/ergo_chat.py`, and updated `psionic/docs/targets/ergo.md`.
  - **Milestone D:** [#14247](https://github.com/OpenAgentsInc/openagents/issues/14247) — *16-GPU native CUDA inference engine (`psionic/platform/ergo-cuda.cu`, fused BF16 + MXFP4 GEMV, NVLink P2P layer sharding)* (`completed` in commit `c275b28d0f`)
  - **Follow-up:** [#14245](https://github.com/OpenAgentsInc/openagents/issues/14245) — *Sub-4-bit quantization (GGUF IQ2/IQ3 dynamic) & Ergo-dspark speculative decoding* (`open`, active next)

---

## 7. Phased Implementation Plan

### Phase 1: Public Teams, Public Projects & Read-Only API (MVP)
- Add `visibility` to `teams`, plus `slug`, `parentProjectId`, `trackedPaths`, `publicSummary`, `license`, `issueQuery`, and `dependencies` to `projects` in `web/confect/tables/`.
- Implement unauthenticated, allowlist-projected Confect queries and `/api/public/*` routes in `web/src/server/`.
- Update `chatAuthGuard.ts` to allow unauthenticated GET access to `/projects`, `/:teamSlug`, and `/:teamSlug/:projectSlug`.
- Create the `openagents` public team and seed `psionic` + `psionic-ergo` linked to GitHub issues #14246 / #14243 / #14242 / #14244 / #14245.
- Ship the `/openagents/psionic-ergo` follow-along page with Header, Milestone/Issue Tree, Live Code/PR Stream, and `/index.md` mirror.

### Phase 2: Curated Public Agent Runs & Secret Scrubber
- Add `publicRunSnapshots` table and deterministic secret/PII scrubber.
- Add **"Publish Run to Public Project"** button (with scrubbed preview modal) in the authenticated project workspace.
- Render published agent runs on `/openagents/psionic-ergo` with read-only transcript, tool-call timeline, diffs, and parity check results.
- Publish the initial Psionic Ergo Milestone A & B design, Coax kernel, pipeline transport, and parity runs as the first live entries.

### Phase 3: 3D Project Tree Graph & Contributor Loop
- Build the interactive 3D Project Tree & Dependency Graph at `/projects` and `/openagents` (adapting the visual language and pulse mechanics of `apps/openagents-web/graph.coax`) with 2D tree fallback.
- Add RSS / JSON Feed (`/openagents/psionic-ergo/feed.xml`) and optional email/Nostr follow notifications.
- Add signed-in external contributor flows (bookmark/follow project, link external GitHub PRs, submit read-only proposals/comments moderated by team members).

---

## 8. Verification Criteria

- **Security & Isolation:** Unauthenticated requests to `/api/public/*` never return private teams, private projects, MCP connectors, OAuth tokens, env vars, emails, or unpublished threads; all mutating endpoints return `401`/`403` for non-members.
- **Public Follow-Along E2E:** An incognito browser can load `/openagents`, explore the project tree, open `/openagents/psionic-ergo`, inspect Milestones A/B/C (#14246, #14243, #14242, #14244, #14245), view recent commits touching `psionic/lib/ergo/`, and replay a published scrubbed agent run without logging in.
- **Agent-Readable Mirror:** `curl https://openagents.com/openagents/psionic-ergo/index.md` returns valid Markdown with live milestone status, repo paths, and links.
- **Scrubber Tests:** Unit tests verify API keys, bearer tokens, `.env` secrets, and local absolute paths are stripped from `publicRunSnapshots` before persistence.
