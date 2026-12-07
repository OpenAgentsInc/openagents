# OpenAgents UI & Website Wordiness Audit

- **Date:** 2026-12-07
- **Commit baseline:** `c8fbb7c398` (`origin/main`)
- **Tooling:** `scripts/wordiness-audit.mjs` (`pnpm audit:wordiness`) · Tests: `node --test scripts/tests/wordiness-audit.test.mjs`
- **Machine-readable baseline:** `docs/audits/2026-12-07-ui-wordiness-baseline.json`
- **Goal:** Establish a reproducible measure of copy wordiness across Desktop, Web, Mobile, Shared UI Kit, Gamebuilder, and Website, expose the worst offenders, and drive a **≥ 50% reduction in visible UI & website word count**.

---

## 1. Executive Summary

OpenAgents currently ships **17,372 visible UI & website words** across **4,423 strings** in **187 UI source files** (excluding 523 legal words on `/privacy` & `/terms`, and excluding 2,185 screen-reader `aria-label`/`alt` words which are protected from cuts).

- **50% Cut Target:** `17,372` → **`≤ 8,686` visible words** (−8,686 words).
- **The smoking gun:** **54.9% of all visible words (9,535 words)** are explanatory prose (`description`, `marketing`, `status`) rather than labels, headings, or buttons. Cutting explanatory prose by ~75% and trimming over-budget placeholders/headers cuts the entire product & website in half without removing a single control.
- **Extreme Pareto concentration:** Just **25 files** (13% of UI files) account for **45.0% of all words (7,812w)**, **66.2% of all over-budget bloat words (1,391w)**, and **73.7% of all multi-sentence walls-of-text (129 of 175)**.
- **Shared-surface multiplier:** Because Desktop (`apps/desktop/` Electron renderer) and Mobile (`apps/ios/` & `apps/android/` WKWebView) render `apps/web/src/client/` + `packages/ui/src/`, cutting `web-app` + `ui-kit` (12,649 words combined) cuts wordiness simultaneously across **Web, Desktop, iOS, and Android** — with the biggest relief on 390px mobile viewports.

### Re-run & Track Progress Anytime

```sh
# Full human-readable report
pnpm audit:wordiness

# Track % progress toward the -50% goal against this baseline
pnpm audit:wordiness --baseline docs/audits/2026-12-07-ui-wordiness-baseline.json

# Filter to one surface (website, website-marketing, website-docs, web-app, ui-kit, desktop-native, mobile-native, gamebuilder)
pnpm audit:wordiness --surface website --top 20

# Enforce a ratchet ceiling in CI / local verification
pnpm audit:wordiness --max-words 13500
```

---

## 2. Measurement System

### 2.1 Deterministic Extraction

`scripts/wordiness-audit.mjs` extracts user-facing copy directly from source code (in ~0.4s across the monorepo):

- **TypeScript AST (`typescript` compiler API):** Extracts `.children(...)`, `h.<tag>(...)`, `ItemTitle`/`ItemDescription`, `Button`/`Alert`/`Badge`/`EmptyMessage`, UI copy props (`title`, `description`, `subtitle`, `label`, `placeholder`, `copy`, `detail`, `message`, `error`, `notice`, `ctaLabel`, etc.), `EN_MESSAGES` in `packages/shared/src/i18n.ts`, and user-facing Electron menus/dialogs in `apps/desktop/src/main/`. Automatically ignores imports, comments, CSS/Tailwind classes, URLs, SVG paths, `data-testid`s, `Schema.Literals`, logs, LLM/MCP tool schemas (`apps/web/src/client/services/`), XML prompt hints, tests, and `showcase/` demos.
- **Template literals:** `${...}` interpolations collapse to a single token so rendered word counts are accurate.
- **Public website assets:** Parses `apps/web/index.html`, `apps/web/public/index.md`, and human-facing pages in `apps/web/src/server/AgentReadyData.ts` (`PUBLIC_PAGES` only; excludes OpenAPI 3.1 JSON / machine catalogs). Splits `/privacy` and `/terms` into `website-legal`.
- **Native mobile:** Parses SwiftUI / `UNMutableNotificationContent` / alert/status strings in `apps/ios/Sources/**/*.swift`.

### 2.2 Per-Slot Crisp Word Budgets

Every extracted string is classified into a UI slot with a crisp ceiling and hard-bloat limit:

| Slot | Crisp Budget | Hard Limit | What Belongs Here |
|---|---:|---:|---|
| `action` | **≤ 3 words** | > 4 words | Buttons, CTAs, links, menu items (`Connect GitHub`, not `Connect GitHub to claim $100`) |
| `heading` | **≤ 4 words** | > 6 words | Page/card/section/dialog titles (`Local Models`, not `Configure your Psionic Ergo 1.1T server URL...`) |
| `label` | **≤ 4 words** | > 6 words | Nav items, tabs, badges, select options, field labels |
| `placeholder` | **≤ 5 words** | > 8 words | Example value, never multi-sentence instructions |
| `status` | **≤ 10 words** | > 14 words | Alerts, toasts, banners, empty states |
| `description` | **≤ 12 words** | > 15 words | Subtitles & helper copy — **prefer 0 words** when the title is self-explanatory |
| `marketing` | **≤ 16 words** | > 20 words | Public website hero/feature/pricing/docs prose blocks |
| `a11y` *(protected)* | ≤ 10 words | > 16 words | `aria-label`, `alt`, tooltips — tracked separately; **excluded** from the −50% target |

### 2.3 Core Metrics

1. **Visible UI Word Count (`totalWords`)** — Headline North Star. **Goal: ≥ 50% reduction** (`17,372 → ≤ 8,686`).
2. **Prose Share (`proseSharePct`)** — % of visible words in `description` + `marketing` + `status`. Currently **54.9%**; target **≤ 35%**.
3. **Bloat Words (`bloatWords` / `bloatPct`)** — Total words strictly exceeding each string's slot budget: $\sum \max(0, w(s) - B(\text{slot}(s)))$. Currently **2,102 words (12.1%)** across **550 over-budget strings**.
4. **Walls-of-Text (`wallCount`)** — Visible strings with ≥ 2 sentences or ≥ 18 words. Currently **175**. Target **≤ 20** (0 in product chrome).
5. **Filler & Jargon Tax (`fillerCount`)** — Automated count of throat-clearing (`Click here`, `Allows you to`), hedging (`is currently`, `will appear once`, `recorded yet`), buzzword padding (`seamlessly`, `automatically`, `unified`, `real-time`, `isolated cloud`), long parentheticals (`(...)` ≥ 5 words), and mid-dot cramming (≥ 2 `·` separators in one string). Currently **146 hits**.
6. **Wordiness Offender Score (`wordinessScore`)** — Ranks worst strings and files:
   - Per string: `excess × 2 + (words ≥ 18 ? 8 : 0) + max(0, sentences - 1) × 6 + fillerHits × 3`
   - Per file: `Σ stringScore + floor(proseWords / 10)`

### 2.4 Complementary Runtime Viewport Check

Static AST counts catch every hidden modal, error, and route in < 1s. When verifying key screens live after copy cuts, pair it with a headless rendered-DOM density check via `vendor/coax/coax/web/tool.sh shot --eval`:

```js
// Visible word count on initial render (run at 1440x900 desktop and 390x844 mobile)
document.body.innerText.trim().split(/\s+/).filter(Boolean).length
```

Target live-screen budgets: **Landing `/` ≤ 180 words**, **Login `/login` ≤ 45 words**, **Empty Chat ≤ 35 words**, **Settings General ≤ 160 words** (mobile 390px: no paragraph wrapping past 2 lines).

---

## 3. Baseline Results

### 3.1 By Surface

| Surface | Files | Strings | Visible Words | −50% Target | Prose Share | Bloat Words (% of words) | Walls | Fillers | Mean / P90 | Score |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|
| `web-app` *(Web + Desktop + Mobile UI)* | 83 | 2,324 | **8,568** | ≤ 4,284 | 51.8% | 910 (10.6%) | 72 | 68 | 3.7 / p90=8 | **3,142** |
| `website-marketing` *(Home, Login, Claim, Pricing, About, Sarah)* | 12 | 467 | **2,694** | ≤ 1,347 | 65.4% | 458 (17.0%) | 48 | 27 | 5.8 / p90=15 | **1,613** |
| `ui-kit` *(`@openagentsinc/ui` shared)* | 73 | 1,310 | **4,081** | ≤ 2,040 | 43.0% | 364 (8.9%) | 21 | 30 | 3.1 / p90=6 | **1,197** |
| `website-docs` *(`/docs`, `/docs/mcp`, `/docs/api`)* | 3 | 76 | **925** | ≤ 462 | 90.2% | 244 (26.4%) | 22 | 13 | 12.2 / p90=27 | **804** |
| `desktop-native` *(Electron menus, dialogs, errors)* | 21 | 98 | **559** | ≤ 279 | 82.3% | 66 (11.8%) | 7 | 5 | 5.7 / p90=13 | **241** |
| `gamebuilder` *(`apps/gamebuilder` HUD)* | 2 | 125 | **426** | ≤ 213 | 34.3% | 57 (13.4%) | 4 | 3 | 3.4 / p90=6 | **177** |
| `mobile-native` *(iOS Swift alerts/notifs; UI is `web-app`)* | 6 | 23 | **119** | ≤ 59 | 97.5% | 3 (2.5%) | 1 | 0 | 5.2 / p90=8 | **23** |
| **Total (Product + Website)** | **187** | **4,423** | **17,372** | **≤ 8,686** | **54.9%** | **2,102 (12.1%)** | **175** | **146** | **3.9 / p90=9** | **7,199** |
| *`website-legal` (`/privacy`, `/terms`, tracked separately)* | *2* | *34* | *523* | *n/a* | *89.9%* | *186 (35.6%)* | *16* | *1* | *15.4 / p90=31* | *578* |
| *`a11y` (`aria-label`/`alt`, protected)* | *—* | *712* | *2,185* | *keep* | *—* | *21 (1.0%)* | *0* | *—* | *3.1* | *0* |

### 3.2 By UI Slot

| Slot | Budget | Strings | Total Words | % of All Words | Bloat Words | Over-Budget Strings | Mean Words |
|---|---:|---:|---:|---:|---:|---:|---:|
| `description` | ≤ 12 | 778 | **5,612** | **32.3%** | **728** | 138 (17.7%) | 7.2 |
| `label` | ≤ 4 | 1,771 | **3,882** | 22.3% | 184 | 113 (6.4%) | 2.2 |
| `marketing` | ≤ 16 | 174 | **2,446** | **14.1%** | **593** | 61 (35.1%) | 14.1 |
| `heading` | ≤ 4 | 493 | **1,582** | 9.1% | 205 | 95 (19.3%) | 3.2 |
| `status` | ≤ 10 | 271 | **1,477** | 8.5% | 73 | 17 (6.3%) | 5.5 |
| `action` | ≤ 3 | 720 | **1,350** | 7.8% | 90 | 51 (7.1%) | 1.9 |
| `placeholder` | ≤ 5 | 216 | **1,023** | 5.9% | **229** | **75 (34.7%)** | 4.7 |

### 3.3 Filler & Anti-Pattern Tax (146 Hits)

| Smell | Hits | Signature Pattern in OpenAgents |
|---|---:|---|
| `long-parenthetical` | **51** | Legalistic/spec parentheticals stuffed mid-sentence: `(limited to the first 50 open beta testers)`, `(accounts must be at least 30 days old)`, `(0.84 GiB on-demand, 0 MiB steady VRAM)` |
| `buzzword-padding` | **41** | `isolated cloud`, `real-time`, `automatically`, `unified`, `directly via`, `verifiable`, `comprehensive` |
| `middot-cram` | **33** | 3–4 facts chained with `·` in one row/subtitle: `Version 1.0.0-rc11 · Apple Silicon (M1–M5), macOS 14+ · Notarized` |
| `hedge-currently` | **9** | `is currently occupied`, `currently remaining on this account`, `will appear once`, `apply only to` |
| `redundant-state` | **7** | `No recent traces recorded yet.`, `No consumer apps connected yet.` |
| `throat-click` | **4** | `click Re-probe Hardware`, `click Send Test Ping`, `click element to attach` |
| `conditional-lecture` | **1** | `Consider closing idle sandboxes or terminals.` |

---

## 4. Six Structural Root Causes of Wordiness

1. **Mandatory description props baked into UI primitives:** `SettingsSectionHeader` (`packages/ui/src/workbench/SettingsViews.ts:18`) requires `readonly description: string`. Because the prop is non-optional, every settings tab and card fabricates a 12–20 word summary listing every sub-control already visible 16px below it (e.g., `General`: *"Manage your account, workspace appearance, thread hygiene, timeline display, and connected GitHub integration."*).
2. **Copy-pasted fine-print paragraphs repeated across 4+ entry screens:** The exact same 39–44 word starter-credits eligibility paragraph (`Connect your GitHub account... first 50 testers... 30 days old... expires after...`) is duplicated in `authAndHomeViews.ts:52`, `ClaimCreditsPage.ts:467`, `LoginPage.ts:822-823`, `HomePage.ts:176,229,524,626`, and `SessionChatViewSlice.ts:486` — **> 250 words** repeating one policy.
3. **Paragraph-length input placeholders:** **34.7% of all placeholders (75/216)** exceed 5 words — peaking at 20 words (`"What are you building or shipping in this project? The coordinator and all threads use this goal to stay aligned."`). Placeholders vanish on typing and truncate badly on mobile.
4. **Lecturing empty states & banners:** Every empty section writes a 20–25 word mini-manual (`"No saved browser sessions. When an agent needs an authenticated web app, you will sign in once via Take control and approve every write action."`) instead of a 3–5 word state + action button.
5. **Implementation internals leaked into user copy:** UI strings cite internal class/protocol names users don't care about: `BEP 52 Merkle-verified peers`, `SessionEventStore / JSONL`, `PCM16 RIFF .wav (16 kHz + 24 kHz in Convex File Storage)`, `RFC 8594 Deprecation`, `RFC 9457 application/problem+json`, `delegate_claude`, `Cloud Run (min=0)`, `live SSE`.
6. **Stale & bloated website pages in `AgentReadyData.ts`:** `/about`, `/pricing`, `/docs`, `/docs/mcp`, `/docs/api`, `index.md`, and `index.html` average **12–23 words per block** with 58-word mission paragraphs — plus stale pre-launch copy (`"Launching Monday, November 30 at 1:00 PM CT"`, `"MIT-licensed"` instead of Apache-2.0).

---

## 5. Worst Offenders — Top 25 Files

These 25 files hold **7,812 words (45.0% of the entire repo)** and **129 walls-of-text (73.7%)**:

| # | Surface | File | Strings | Words | Prose | Bloat (%) | Walls | Fillers | Score | −50% Target |
|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | `website-docs` | `apps/web/src/server/AgentReadyData.ts (/docs/api)` | 28 | 409 | 381 | 118 (28.9%) | 11 | 3 | **383** | ≤ 204w |
| 2 | `web-app` | `apps/web/src/client/app/views/settingsPaneView.ts` | 99 | 478 | 332 | 79 (16.5%) | 5 | 13 | **294** | ≤ 239w |
| 3 | `website-marketing` | `apps/web/src/server/AgentReadyData.ts (/pricing)` | 15 | 263 | 250 | 90 (34.2%) | 9 | 4 | **289** | ≤ 131w |
| 4 | `web-app` | `apps/web/src/client/app/views/authAndHomeViews.ts` | 99 | 435 | 217 | 73 (16.8%) | 6 | 4 | **247** | ≤ 217w |
| 5 | `web-app` | `apps/web/src/client/components/ConnectedAccountsPanel.ts` | 83 | 374 | 265 | 61 (16.3%) | 10 | 2 | **244** | ≤ 187w |
| 6 | `website-docs` | `apps/web/src/server/AgentReadyData.ts (/docs/mcp)` | 25 | 287 | 252 | 73 (25.4%) | 6 | 7 | **240** | ≤ 143w |
| 7 | `website-marketing` | `apps/web/src/server/AgentReadyData.ts (/about)` | 16 | 204 | 193 | 79 (38.7%) | 6 | 2 | **237** | ≤ 102w |
| 8 | `ui-kit` | `packages/ui/src/workbench/TeamSlackAgentPanel.ts` | 72 | 360 | 164 | 78 (21.7%) | 5 | 4 | **226** | ≤ 180w |
| 9 | `website-marketing` | `apps/web/src/client/pages/LoginPage.ts` | 49 | 268 | 197 | 53 (19.8%) | 9 | 2 | **207** | ≤ 134w |
| 10 | `website-marketing` | `apps/web/src/client/pages/ClaimCreditsPage.ts` | 45 | 299 | 193 | 55 (18.4%) | 5 | 2 | **195** | ≤ 149w |
| 11 | `website-marketing` | `apps/web/src/client/pages/HomePage.ts` | 64 | 301 | 217 | 37 (12.3%) | 7 | 5 | **188** | ≤ 150w |
| 12 | `website-marketing` | `apps/web/public/index.md` | 26 | 289 | 271 | 45 (15.6%) | 5 | 6 | **181** | ≤ 144w |
| 13 | `website-docs` | `apps/web/src/server/AgentReadyData.ts (/docs)` | 23 | 229 | 201 | 53 (23.1%) | 5 | 3 | **181** | ≤ 114w |
| 14 | `gamebuilder` | `apps/gamebuilder/src/web/ui/HudApp.ts` | 124 | 422 | 146 | 57 (13.5%) | 4 | 3 | **177** | ≤ 211w |
| 15 | `web-app` | `apps/web/src/client/pages/SettingsPage.ts` | 133 | **517** | **386** | 40 (7.7%) | 4 | 6 | **172** | ≤ 258w |
| 16 | `web-app` | `apps/web/src/client/pages/TeamsPage.ts` | 86 | 365 | 252 | 45 (12.3%) | 6 | 1 | **172** | ≤ 182w |
| 17 | `web-app` | `apps/web/src/client/pages/ProjectWorkspacePage.ts` | 117 | 413 | 226 | 41 (9.9%) | 6 | 3 | **167** | ≤ 206w |
| 18 | `website-marketing` | `packages/ui/src/voice/SarahRepoAuditView.ts` | 46 | 263 | 112 | 59 (22.4%) | 3 | 1 | **156** | ≤ 131w |
| 19 | `web-app` | `apps/web/src/client/pages/ProjectsPage.ts` | 73 | 316 | 176 | 47 (14.9%) | 4 | 3 | **154** | ≤ 158w |
| 20 | `web-app` | `apps/web/src/client/app/views/localModelsView.ts` | 129 | 453 | 210 | 42 (9.3%) | 4 | 2 | **143** | ≤ 226w |
| 21 | `web-app` | `apps/web/src/client/components/ProjectSettingsModal.ts` | 85 | 314 | 146 | 49 (15.6%) | 2 | 1 | **143** | ≤ 157w |
| 22 | `ui-kit` | `packages/ui/src/workbench/SettingsViews.ts` | 62 | 245 | 152 | 26 (10.6%) | 3 | 2 | **103** | ≤ 122w |
| 23 | `web-app` | `apps/web/src/client/app/views/composerProviderBannersView.ts` | 21 | 102 | 17 | 44 (43.1%) | 0 | 0 | **89** | ≤ 51w |
| 24 | `web-app` | `apps/web/src/client/app/views/localModelsSwarmView.ts` | 24 | 123 | 61 | 22 (17.9%) | 2 | 3 | **87** | ≤ 61w |
| 25 | `ui-kit` | `packages/ui/src/ai/BrowserSignInCard.ts` | 11 | 83 | 70 | 25 (30.1%) | 2 | 0 | **85** | ≤ 41w |

*(Also notable just outside Top 25: `packages/shared/src/i18n.ts` [290w], `apps/web/src/client/components/NotificationsSettingsPanel.ts` [189w], `apps/web/src/client/app/views/antigravityAndMcpSettingsView.ts` [177w], `apps/desktop/src/main/ipc/desktopMessageRouter.ts` [48w, 58% bloat], `packages/ui/src/PullRequestReviewPane.ts` [297w], `packages/ui/src/workbench/ScopedConnectorsSection.ts` [198w].)*

---

## 6. Worst Offending Strings & Concrete −50%+ Rewrites

### 6.1 Website (`website-marketing` & `website-docs`)

| Location | Words | Current Copy | Crisp Cut (≥ 50% shorter) | Cut |
|---|---:|---|---|---:|
| `apps/web/src/server/AgentReadyData.ts` (`/about`, L351) | **58w** | *"Software engineering agents should not be trapped inside a single browser tab or tied to a single laptop session. OpenAgents gives developers and teams one continuous workspace where coding agents plan, edit, verify, open pull requests, and coordinate across both isolated cloud Linux sandboxes and personal workstations — with full real-time continuity from web, iOS, and macOS/Linux desktop."* | *"One coding workspace across cloud sandboxes and your own machine — synced live on web, desktop, and mobile."* | **−69%** (18w) |
| `apps/web/src/client/pages/LoginPage.ts:823` | **44w** | *"Open beta hosted cloud credits ($100, expires after 30 days, first 50 testers) require connecting a GitHub account at least 30 days old after signing in. No GitHub? Bring your own provider API keys in Settings or run locally for free on Desktop."* | *"Free locally or with your own API keys. Connect GitHub for $100 cloud credits."* | **−68%** (14w) |
| `apps/web/src/client/pages/ClaimCreditsPage.ts:467` | **40w** | *"Connect your GitHub account to receive $100 in OpenAgents credits (limited to the first 50 open beta testers). One $100 batch per GitHub account (GitHub accounts must be at least 30 days old). Credits expire after 30 days."* | *"Connect GitHub to claim $100 in credits. Expires in 30 days."* *(put eligibility rules in a 1-line footnote)* | **−73%** (11w) |
| `apps/web/src/server/AgentReadyData.ts` (`/pricing`, L320) | **39w** | *"Cloud Workspace · $0 base + pay-as-you-go USD credits · Developers running cloud sandboxes across web, mobile & desktop · Starter USD credit allowance on launch, metered cloud Linux sandboxes, real-time web/mobile/desktop sync, Desktop Host Relay, and hosted MCP 2026-07-28 control plane."* | *"Cloud · Pay-as-you-go USD credits · Cloud sandboxes, live multi-device sync, Desktop Relay, hosted MCP."* | **−64%** (14w) |
| `packages/ui/src/voice/SarahRepoAuditView.ts:573` | **36w** | *"Every voice and text turn on /sarah is persisted durably as structured text events (SessionEventStore / JSONL) and raw playable PCM16 RIFF .wav audio recordings (16 kHz user mic + 24 kHz Sarah voice in Convex File Storage)."* | *"Transcripts and audio recordings are saved to your session."* | **−75%** (9w) |
| `apps/web/public/index.md:14` | **32w** | *"OpenAgents unifies cloud coding sandboxes, local desktop host delegation, multi-repo project coordination, and a typed Model Context Protocol (2026-07-28) control plane in a single workspace shared across web, mobile, and desktop clients."* | *"Cloud sandboxes, local desktop tools, multi-repo projects, and MCP in one workspace."* | **−63%** (12w) |
| `apps/web/src/client/pages/HomePage.ts:524` | **24w** | *"OpenAgents is a minimal coding workspace for Desktop, Web, iOS, and Android. Connect GitHub for $100 in starter credits (first 50 beta testers)."* | *"Coding workspace for Desktop, Web, iOS, and Android. $100 starter credits with GitHub."* | **−46%** (13w) |
| `apps/web/src/client/pages/HomePage.ts:229` | **24w** | *"Connect GitHub to claim $100 in starter credits (first 50 testers). Track real-time USD balance and per-model token spend right inside the app."* | *"See live USD balance and per-model spend in the app."* | **−58%** (10w) |

### 6.2 Shared Product App (`web-app` — Web, Desktop Renderer, iOS/Android WKWebView)

| Location | Words | Current Copy | Crisp Cut | Cut |
|---|---:|---|---|---:|
| `apps/web/src/client/app/views/authAndHomeViews.ts:52` | **39w** | *"Connect your GitHub account to claim $100 in OpenAgents credits (limited to the first 50 open beta testers). One $100 batch per GitHub account (accounts must be at least 30 days old). Credits expire after 30 days."* | *"Connect GitHub for $100 in credits (expires in 30 days)."* | **−74%** (10w) |
| `apps/web/src/client/components/ConnectedAccountsPanel.ts:597` | **27w** | *"Connect an Anthropic API key, Claude setup-token, Amazon Bedrock, or Vertex AI for Cloud + Local execution. Local `claude auth login` CLI sessions appear automatically as Local only."* | *"Add an API key, Bedrock, or Vertex AI. Local `claude` CLI is auto-detected."* | **−52%** (13w) |
| `apps/web/src/client/components/ConnectedBrowserSessionsSection.ts:227` | **25w** | *"No saved browser sessions. When an agent needs an authenticated web app, you will sign in once via Take control and approve every write action."* | *"No saved sessions. Sign in via Take control when prompted."* | **−60%** (10w) |
| `apps/web/src/client/app/views/settingsPaneView.ts:612` | **23w** | *"Opt-in local delegation via your installed `claude` CLI using the Claude Agent SDK. Invocable by OpenAgents (`delegate_claude`) or directly via `/claude` and `@claude`."* | *"Delegate to your local `claude` CLI via `/claude` or `@claude`."* | **−57%** (10w) |
| `apps/web/src/client/app/views/localModelsSwarmView.ts:76` | **22w** | *"Downloads prioritize BEP 52 Merkle-verified peers & LAN nodes with automatic Hugging Face fallback. Verified checkpoints seed read-only with zero extra disk usage."* | *"Downloads from verified peers with Hugging Face fallback. Read-only seeding."* | **−55%** (10w) |
| `apps/web/src/client/pages/ProjectWorkspacePage.ts:1409` | **22w** | *"Sign in to OpenAgents Cloud to access project workspaces, Coordinator streams, PRs, Library artifacts, Routines, and Connectors. Local chat stays available offline."* | *"Sign in to open cloud projects. Local chat works offline."* | **−55%** (10w) |
| `apps/web/src/client/app/views/localModelsView.ts:332` | **20w** | *"Your GPU has enough total capacity, but free VRAM is currently occupied. Close other GPU apps and click Re-probe Hardware."* | *"Free VRAM is low. Close other GPU apps and re-probe."* | **−50%** (10w) |
| `apps/web/src/client/app/views/settingsPaneView.ts:106–116` *(5× repeat)* | **20w ×5** | *"Local Inkling 2 Mini runs on your GPU at $0.00 per turn. Cloud credits apply only to OpenAgents Cloud models."* | *"Runs locally ($0/turn)."* / *"Uses your Fireworks key ($0 cloud)."* | **−80%** (3–5w) |
| `apps/web/src/client/components/ConnectedConsumerAppsSection.ts:292` | **20w** | *"No consumer apps connected yet. Ask your agent in chat to connect Google Workspace (Gmail · Calendar · Drive), Slack, or Notion."* | *"No apps connected. Ask in chat to connect Gmail, Slack, or Notion."* | **−40%** (12w) |
| `packages/shared/src/i18n.ts:49` | **20w** | *"Inspect Convex, Sandbox, and Desktop connection health, recent traces, host resource pressure, OTLP export, enterprise policy, and display language."* | *"Connection health, traces, telemetry, and policy."* *(or delete subtitle)* | **−70%** (6w) |

### 6.3 Shared UI Kit (`packages/ui/src`)

| Location | Words | Current Copy | Crisp Cut | Cut |
|---|---:|---|---|---:|
| `packages/ui/src/workbench/TeamSlackAgentPanel.ts:445` | **36w** | *"Multiplayer team agent for Slack channels, threads, DMs, and Slack's split-view AI Assistant. Tag @OpenAgents to delegate coding, analytics, or ops work, or reply in any active thread without re-tagging to steer in < 5 ms."* | *"Tag `@OpenAgents` in Slack to delegate tasks; reply in-thread to steer."* | **−69%** (11w) |
| `packages/ui/src/ai/BrowserSignInCard.ts:172` | **25w** | *"Complete sign-in on {host} using your passkey, SSO, or 1Password in the live browser viewport, then hand control back. Write actions still require your approval."* | *"Sign in to {host} below, then hand control back."* | **−64%** (9w) |
| `packages/ui/src/ai/McpElicitationCard.ts:422` | **24w** | *"Approve access in your browser. If it redirects to a page that cannot load here, copy that page's address and paste it below."* | *"Approve in browser. If redirect fails, paste the URL below."* | **−58%** (10w) |
| `packages/ui/src/workbench/ScopedConnectorsSection.ts:472` | **21w** | *"Connect a Google Drive folder to this team. Every project in this team automatically inherits read-write MCP access and synced files."* | *"Shared with every project in this team."* | **−67%** (7w) |
| `packages/ui/src/workbench/SettingsViews.ts:474` | **21w** | *"Record up to 10 seconds locally to check input level and play back on this device. Audio never leaves your browser."* | *"10s local mic test. Never uploaded."* | **−71%** (6w) |
| `packages/ui/src/ai/SideChatPane.ts:164` | **20w** | *"Ask a tangential question with /side or /btw without interrupting the main thread. Promote it to a full thread anytime."* | *"Quick side question (`/side`). Promote to a thread anytime."* | **−55%** (9w) |

### 6.4 Desktop Native, Mobile Native, & Gamebuilder

| Surface & Location | Words | Current Copy | Crisp Cut | Cut |
|---|---:|---|---|---:|
| `desktop-native` `apps/desktop/src/main/ipc/desktopMessageRouter.ts:290,368` *(2×)* | **24w** | *"Sign in to run OpenAgents Cloud models, or switch to Agent Q (Local · $0), Inkling 2 Mini (Local · $0), Fireworks AI, or SubQ Savant."* | *"Sign in for Cloud models, or pick a local/BYOK model."* | **−58%** (10w) |
| `desktop-native` `apps/desktop/src/main/workspace/workingDirSwitcher.ts:179` | **19w** | *"OpenAgents was asked to change the active working directory to: {dir} Only allow this if you recognize this folder."* | *"Switch working folder to {dir}?"* | **−74%** (5w) |
| `mobile-native` `apps/ios/Sources/MobileAccountController.swift:393` | **13w** | *"{provider} login is temporarily unavailable. Use Personal or work email to log in."* | *"{provider} login unavailable. Sign in with email."* | **−46%** (7w) |
| `gamebuilder` `apps/gamebuilder/src/web/ui/HudApp.ts:480` | **28w** | *"Publish your offline world to Cloud Run (min=0). Friends join via 1 link or QR with zero signup — and can keep playing even when you close your tab!"* | *"Publish online. Friends join by link or QR — no signup."* | **−64%** (10w) |
| `gamebuilder` `apps/gamebuilder/src/web/ui/HudApp.ts:341` | **21w** | *"Open this 1-tap parent link in another tab or phone. This waiting screen unlocks automatically in <1 second via live SSE!"* | *"Open on a parent's device to unlock instantly."* | **−62%** (8w) |

### 6.5 Worst Placeholders, Buttons, & Headings

| Slot & Location | Words (Budget) | Current Copy | Crisp Cut |
|---|---:|---|---|
| `placeholder` `ProjectSettingsModal.ts:699` | **20w** (≤ 5) | *"What are you building or shipping in this project? The coordinator and all threads use this goal to stay aligned."* | *"Project goal (e.g. Ship v1.1 checkout)"* (6w) |
| `placeholder` `ProjectsPage.ts:688` | **16w** (≤ 5) | *"What are you trying to build or accomplish? Shared across the Coordinator and every spawned thread."* | *"What are you building?"* (4w) |
| `placeholder` `ProjectSettingsModal.ts:945` | **15w** (≤ 5) | *"Standing rules, conventions, verification gates, and architectural constraints shared by the coordinator and every thread…"* | *"Coding rules & test commands…"* (4w) |
| `heading` `composerProviderBannersView.ts:70` | **15w** (≤ 4) | *"Add your Fireworks AI API key in Settings to chat with DeepSeek V4.1 Flash Ultra-fast."* | *"Add Fireworks API key"* (4w) |
| `heading` `composerProviderBannersView.ts:116` | **14w** (≤ 4) | *"Configure your Psionic Ergo 1.1T server URL (e.g. http://127.0.0.1:8091/v1) to chat with Ergo 1.1T."* | *"Set Ergo server URL"* (4w) |
| `action` `HudApp.ts:378` | **8w** (≤ 3) | *"[x] Child Account Mode (Requires 1-Tap Parent Approval)"* | *"Child Mode"* (2w) |
| `action` `authAndHomeViews.ts:429` | **6w** (≤ 3) | *"Skip sign-in and use local only"* | *"Use locally"* (2w) |
| `action` `settingsPaneView.ts:157` | **6w** (≤ 3) | *"Sign in for Cloud Models & Sync"* | *"Sign in"* (2w) |

---

## 7. Four-Wave Plan to Cut Copy in Half (`17,372 → ≤ 8,686`)

Each wave ends with a verified ratchet (`pnpm audit:wordiness --baseline docs/audits/2026-12-07-ui-wordiness-baseline.json --max-words <ceiling>`):

| Wave | Scope | Expected Cut | New Ceiling |
|---|---|---:|---:|
| **Wave 1: Website & Onboarding** | `AgentReadyData.ts` (`/about`, `/pricing`, `/docs*` + remove stale Nov 30/MIT copy), `HomePage.ts`, `LoginPage.ts`, `ClaimCreditsPage.ts`, `index.md`, `index.html`, `SarahRepoAuditView.ts`. Deduplicate starter-credit fine print into one shared short helper. | **−2,100w** | `≤ 15,270` |
| **Wave 2: Settings & Connections Chrome** | Make `SettingsSectionHeader.description` optional in `SettingsViews.ts` and drop redundant section subtitles; trim `settingsPaneView.ts`, `SettingsPage.ts`, `authAndHomeViews.ts`, `ConnectedAccountsPanel.ts`, `localModelsView.ts`, `localModelsSwarmView.ts`, `composerProviderBannersView.ts`, `i18n.ts`. | **−2,800w** | `≤ 12,470` |
| **Wave 3: Projects, Teams & Shared UI Kit** | Trim `TeamSlackAgentPanel.ts`, `ProjectsPage.ts`, `ProjectWorkspacePage.ts`, `TeamsPage.ts`, `ProjectSettingsModal.ts` (all 75 over-budget placeholders → ≤ 5w), `PullRequestReviewPane.ts`, `BrowserSignInCard.ts`, `McpElicitationCard.ts`, `ScopedConnectorsSection.ts`, `GlobalAttentionInboxPanel.ts`. | **−2,400w** | `≤ 10,070` |
| **Wave 4: Long-Tail + Native + Final Ratchet** | Trim remaining 130 UI files, `desktop-native`, `mobile-native`, `gamebuilder`, and enforce `--max-words 8686` + zero multi-sentence walls in product chrome. | **−1,400w+** | **`≤ 8,686` (−50%)** |
