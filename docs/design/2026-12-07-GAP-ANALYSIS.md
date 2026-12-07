# Gap Analysis: Current UI versus 100% Darklit (`v2`)

**Date:** 2026-12-07
**Audited commit:** `ee068874ff` (`origin/main`)
**Spec:** [DESIGN-THEORY.md](DESIGN-THEORY.md), [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md), [COPY-AND-ICON-PLAYBOOK.md](COPY-AND-ICON-PLAYBOOK.md), [tokens.limit.css](tokens.limit.css), plus the extensions in [REFERENCE-INTERFACE-STUDY.md](REFERENCE-INTERFACE-STUDY.md)
**Plan:** [2026-12-07-TRANSITION-ROADMAP.md](2026-12-07-TRANSITION-ROADMAP.md)

This document lists every user-facing surface in the repository, says how far each one is from the `v2` design system, and names what full compliance requires. The roadmap turns these findings into ordered work.

## 1. Summary

- **The product is about 25% compliant.** No surface is fully compliant. Scores run from 10% (voice screen, Swarm inspector, Slack agent panel) to 90% (one file picker).
- **The system doesn't exist in code yet.** `docs/design/` describes `v2`, but none of it has landed: 0 `--oa-*` `v2` tokens, Inter isn't loaded, the default ground is `#0a0a0c` and not `#000000`, and none of the four required primitives exists.
- **Words haven't moved.** `pnpm audit:wordiness` reports 17,372 visible words against a target of 8,686. Progress since the baseline is 0.0%. Root `verify` now runs the gate (`pnpm audit:wordiness:check`) and fails when the total rises.
- **Most violations come from eight shared causes.** Fixing them in `packages/ui` raises every surface before any screen is redesigned. See §4.
- **About 160 surfaces were audited** across 12 areas. 31 need a large or extra-large rebuild. The rest are small or medium once the shared pieces exist.
- **All eight decisions are settled.** The owner decided three: the theme is named Darklit, no light mode ships, and the mark stays the power symbol. The coordinator decided the other five on 2026-12-07, and the owner may revise them. See §8.

| Area | Surfaces | Compliance | Largest gaps |
|---|---:|---:|---|
| Foundations (`packages/ui`) | 45 primitives | 20% | No tokens, no Inter, no Ring, filled badges, drop shadows |
| Website and public pages | 19 | 30% | Stale copy, prose tables, off-palette cyan, 631-word voice funnel |
| App shell and thread | 24 | 28% | Two shells, user bubbles, 8-control headers, 3-row composer stack |
| Settings and configuration | 22 | 27% | Bordered rows, mandatory subtitles, internals on the surface |
| Projects, Teams, Environments | 29 | 28% | Card grids with 4 to 8 badges, three duplicated panes |
| Swarm and Qwen4 | 7 | 22% | 9-column tables, protocol names, 7 stacked bands |
| Workbench and IDE | 12 | 45% | Badge rows, toolbars, dead CSS |
| Desktop kit | 6 | 35% | Showcase-only code on the old look |
| Gamebuilder | 10 | 22% | Own palette, filled pills, hosting and protocol names |
| Native shells | 18 | 55% | `#09090A` everywhere, white launch flash, long permission strings |
| CLI | 1 | 40% to 75% | 2,150-word help, retired terms |
| Outbound (email, Slack, push, OG) | 8 | 35% | Light-only email, filled pills, raw IDs |
| Brand mark and icons | 6 | 60% | Android and the `openagents` icon use different marks |

## 2. Method

- **Scope.** Everything a person can see: `apps/web` (website, web app, server-rendered pages, emails), `apps/desktop`, `apps/ios`, `apps/android`, `apps/cli`, `apps/daemon`, `apps/gamebuilder`, and `packages/ui`.
- **Evidence.** Each finding cites a file and line read at `ee068874ff`. Six parallel read-only audits covered the areas. A separate script measured the CSS and TypeScript totals in §3.
- **Scores.** A score is the share of the applicable `v2` rules that a surface already meets. It's a judgment, good to about 10 points.
- **Effort.** S is under a day. M is 1 to 3 days. L is about a week. XL is more than a week or needs new design work. Effort assumes the shared primitives in §4 already exist.
- **Words.** Counts come from `scripts/wordiness-audit.mjs`. They sum every string branch in a file, so they overstate what one screen shows at once. Three surfaces are under-counted because their strings live in `packages/shared` (Diagnostics, Keybindings, Connected Accounts badges).
- **Flag-gated code.** `ENABLE_WEB_EXTENDED_WORKSPACE_UI` is `false` (`packages/shared/src/workspace-flags.ts:15`). Surfaces behind it are marked "flag off". They still need fixing before the flag turns on.

## 3. What 100% means

A surface is compliant when all of these hold.

| # | Rule | Source |
|---|---|---|
| C1 | Ground is `#000000`. Planes are `--oa-surface-0..3`. No nested boxes. | Theory Axiom 1, System §2.1 |
| C2 | Borders are rgba hairlines (0.05, 0.08, 0.16). No drop shadows. | §2.2 |
| C3 | Text uses the four-step ink ladder. Hierarchy comes from luminance. | §2.3 |
| C4 | Semantic colour appears only on ring strokes, dots and icon strokes. No filled pills, alerts or buttons. | §2.4 |
| C5 | Inter is the UI face. Monospace appears only in code, diffs, terminals and raw values. | §1 |
| C6 | Type uses the 7-step scale. Nothing is smaller than 12 px. | §1 |
| C7 | Radii are 0, 8, 12, 18 to 20, or 9999. | §4.1 |
| C8 | Motion uses `cubic-bezier(0.22,1,0.36,1)` at 140, 220 or 1100 ms. No bounce. Reduced motion is honoured. | §4.2 |
| C9 | Icons are 1.5 stroke on a 24 viewBox at 14, 16 or 20 px. No emoji. | §3.1 |
| C10 | State is a `RingGlyph`. No spinners, avatars in rows, or status pills. | §3.2 |
| C11 | Each slot meets its word budget. | Playbook §2 |
| C12 | No internals on the surface: protocol names, env vars, IDs, flags, engine names, hosting names. | Playbook §1.4 |
| C13 | Secondary controls sit behind `···` or `Advanced`. | Axiom 6 |
| C14 | At most one badge per header. Mid-dots: at most one per row. | §6.4 |
| C15 | Touch targets are 36 px on desktop and 44 px on coarse pointers. | §3.1 |
| C16 | The surface follows its blueprint (§5.1 to §5.11). | §5 |
| C17 | No retired terms in product UI (Wallet, sats, Bitcoin, Lightning). | Playbook §4 |
| C18 | "Log in", never "Sign in". | Owner rule |

## 4. Foundation gaps

These gaps live in shared code. Each one lowers the score of every surface.

### 4.1 Measured totals

31 CSS files (24,174 lines) and 345 TypeScript UI files.

| Measure | Now | Target | Rule |
|---|---:|---:|---|
| `--oa-*` `v2` tokens defined | 0 | all of `tokens.limit.css` | C1 to C3 |
| Inter loaded | no | yes, first in `--font-sans` | C5 |
| `font-family` declarations using monospace | 135 of 166 | code surfaces only (about 30) | C5 |
| `font-mono` class uses in TypeScript | 298 in 75 files | code surfaces only | C5 |
| Drop `box-shadow` declarations | 157 | 0 | C2 |
| Hex colour literals in CSS | 1,302 (501 in `color-themes.css`) | tokens only | C1 to C4 |
| `text-transform: uppercase` plus `uppercase` class | 21 + 47 | 0 on chrome | C5 |
| Gradients | 33 | Orb and specular rim only | C2 |
| Uses of the spec easing curve | 6 | all transitions | C8 |
| Bounce easings | 2 curves, 3 uses (`desktop-kit.css`) | 0 | C8 |
| `prefers-reduced-motion` rules in `components.css` | 0 | every animation | C8 |
| Font sizes under 12 px | 11 px ×50, 11.5 px ×31, 10.5 px ×20, 10 px ×14, 9.5 px ×10 | 0 | C6 |
| Off-scale radii | 6 px ×31, 10 px ×19, 4 px ×17, 5 px ×12, 14 px ×7, 7 px ×7 | 0 | C7 |
| `Badge(` calls | 285 in 66 files | about 30 | C4, C14 |
| `ItemDescription` calls | 99 in 14 files | about 10 | C11 |
| Spinner uses | 19 direct, 30+ with CSS loaders | 0 | C10 |
| Emoji in UI | 15 in 5 files | 0 | C9 |
| Icon stroke width | 2 | 1.5 | C9 |
| Icon sizes used | 12 (167×), 13 (109×), 11 (69×), 14 (59×), 15 (23×), 10 (12×) | 14, 16, 20 | C9 |
| Retired terms in client UI | 0 | 0 | C17 |
| Visible words | 17,372 | 8,686 | C11 |
| Wordiness gate in `verify` or CI | yes (`pnpm audit:wordiness:check`) | yes | §6.4 |

`pnpm design:lint` counts the code measures in this table. Its counting rules are stricter in places (for example, it skips inset and ring shadows), so its baseline in `docs/audits/design-lint-baseline.json` differs from the audit counts above. Root `verify` runs `pnpm design:lint:check`, which fails when any measure rises above that baseline.

### 4.2 The eight shared causes

| # | Cause | Evidence | Fix |
|---|---|---|---|
| F1 | **No token layer.** The default theme is `institute-noir` with ground `#0a0a0c`, a darker sidebar `#020203` (inverted against `v2`), and opaque `#222`/`#333` borders. An LCH runtime stylesheet overrides the same values. | `packages/ui/src/Theme.ts:15,54`; `styles/color-themes.css:26-27,44-45`; `src/tokens/lchTheme.ts:37-41,267` | Add the `--oa-*` tokens. Add an `darklit` theme and make it the default. Reseed or retire the LCH override. |
| F2 | **Inter isn't bundled.** No font package, `@font-face` or font file exists. `--font-sans` is a system stack. | `styles/variables-semantic.css:17-20`; `styles/tokens-standalone.css:7`; `src/tokens/htmlShell.ts:55` | Bundle Inter Variable. Put it first. Add `cv02 cv03 cv04 cv11` and negative tracking tokens. |
| F3 | **Monospace on chrome.** About 27 chrome selectors in the kit and 298 class uses in app code. | `ai-elements.css:154,459,872,949,1362,1403`; `app-shell.css:1045…2451` (16); `components.css:2310,3415,4141,4487` | Remove from chrome. Keep on code, diffs, terminals, raw keys. |
| F4 | **The four primitives don't exist.** `RingGlyph`, `ExecutionRail`, `PresenceOrb`, `InlinePair`. Nearest: `.oa-spinner`, the 8 px filled `StatusDot`, `VoiceStageOrb` (which ships a caption), and the tree rail in `ActivityGroup`. | `src/Indicator.ts:11`; `src/Surface.ts:34`; `src/voice/VoiceStagePrimitives.ts:42-68`; `ai-elements.css:1190-1228` | Build them with tests and showcase pages. |
| F5 | **`Badge` and `Alert` are filled by default.** `soft` is a tinted fill. `solid` is a full semantic fill. Semantic solid buttons exist. | `src/Badge.ts:21-23`; `components.css:500-567,109-195,979-1115` | Default to no fill. Route status to `RingGlyph`. Remove solid semantic variants. |
| F6 | **Every row is a bordered card, and every section needs a subtitle.** `Item` draws a border, a radius and a fill. `SettingsSectionHeader.description` is a required prop. | `ai-elements.css:487-504`; `app-shell.css:1690-1700`; `src/workbench/SettingsViews.ts:22,27` | Add a flat hairline row variant. Make `description` optional. |
| F7 | **Drop shadows on every floating surface.** 13 rules and 2 tokens in the kit. | `components.css:68,84,1499,2227,2334,2538,2715,2876,2962,3235,3474,4836,5017`; `variables-semantic.css:616` | Replace with `--oa-surface-1` plus a hairline. |
| F8 | **Icons are heavy and scattered.** Stroke 2. Most call sites use 11 to 13 px. `waveform` and `gauge` are missing. | `src/Icon.ts:614,623` | Stroke 1.5. Add the two icons and the feature glyph set. Normalise sizes. |

### 4.3 Other foundation gaps

| Gap | Evidence | Fix | Effort |
|---|---|---|---|
| Type scale | Headings use weight 600 and 0 tracking. 15, 13 and 12.5 px steps are missing. Controls use 14 px. | `variables-semantic.css:273-336,368` | Add the 7 `--text-*` steps. | M |
| Ink ladder | `#f3f2ee`, 56%, 38%, 35% white | `color-themes.css:36-39` | `#F5F5F7`, `#A1A1A6`, `#78787E`, `#48484D` | S |
| Semantic hues | `#34d399`, `#ef4444`, `#79c0ff`, `#f97316`/`#eab308` | `color-themes.css:65-71` | `#4ADE80`, `#F06458`, `#7AA2C4`, `#F59E0B` | S |
| Focus ring | 2 px at 0.35, white, or blue by theme. Emerald `--oa-ring` in the Tailwind bridge. | `color-themes.css:41,422`; `theme-bridge.css:96,169` | 1 px `--oa-hairline-strong` | S |
| Motion | Base is `150ms ease`. Spinner is 0.8 s. | `variables-semantic.css:380-385`; `components.css:1716` | Spec curve, 140/220/1100 | S |
| Touch targets | Default icon button is 32 px. Close buttons are 22 to 26 px. No coarse-pointer rule. | `Button.ts:42`; `components.css:5071` | 36 px default, 44 px on coarse pointers | S–M |
| Light mode | Light themes exist, with a blue ring, accent and links. `v2` has no light mode. | `color-themes.css:406-480`; `variables-components.css:191` | Delete the light themes and every `prefers-color-scheme` branch. | S |
| Eight themes | Seven alternates, several with blue accents, each with a hex-heavy description | `Theme.ts:52-233` | Owner decision D3 | M |
| `UndoToast` bug | Background is `--oa-surface-elevated`, which is defined nowhere, so the toast is transparent | `UndoToast.ts:69` | Use `--oa-surface-1` | S |
| Tooltip | Inverted bright fill with a shadow | `components.css:3228-3245` | `--oa-surface-2`, hairline | S |
| Showcase | No `v2` primitives or token page | `src/showcase/UiShowcase.ts` | Add a `v2` page | M |
| Old docs | `packages/ui/DESIGN.md` and the Institute Noir spec contradict `v2` | `DESIGN.md:58-195`; `docs/web/2026-11-27-institute-noir-theme-spec.md` | Rewrite the first, mark the second superseded | S |
| Wordiness gate | Script and baseline exist. Not in `verify`. No `.github/` workflows. Its test isn't in `test:packages`. | `package.json:30-31` | Add to `verify` with a ratchet | S |
| Two settings shells, two app shells | `renderAppSettingsPane` and `SettingsPage`; `mainShellView` and `App.ts` | `mainShellView.ts:378-383`; `SettingsAndOverlaysSlice.ts:733-737` | Merge before redesign | L |

### 4.4 Primitive-by-primitive status

| Primitive | Status | Main gap | Effort |
|---|---|---|---|
| Surface, Card | partial | Elevated variants use drop shadows; opaque border | S |
| Alert | fails | Soft and solid semantic fills; 18 px icon | M |
| Dialog, AlertDialog | partial | `0 24px 64px` shadow; 26 px close | S |
| Avatar | partial | Rows should use rings | S |
| Badge | fails | Filled variants; weight 600; 4 px radius | M |
| Button | partial | Semantic solid and soft; 6 px small radius; 32 px default | M |
| Checkbox, Radio | partial | 4 px radius; `150ms ease` | S |
| CodeBlock | partial | 0.85em, should be 12.5/20 | S |
| Collapsible | partial | 8 px radius; `mono` prop | S |
| Menu, ContextMenu, Popover, Select, Calendar | partial | Shadows; 6 px item radius | S |
| Drawer | partial | Shadow; 260 ms | S |
| EmptyMessage | partial | Semantic-filled icon tile; invites long text | S |
| Input, Textarea | partial | Focus border 0.40; 32 px default | S |
| Markdown | partial | Blue links in light mode; `☐ ☑` glyphs | S |
| SegmentedControl, Switch, Slider | partial | Thumb drop shadows; weight 600 | S |
| ShimmerText | fails | No reduced-motion fallback; spec removes shimmer | S |
| Tabs | partial | 2 px indicator; mono count pill | S |
| Toast, UndoToast | partial, broken | Shadow; 10 px radius; transparent background bug | S |
| Tooltip | partial | Inverted fill | S |
| Indicator | fails | Spinner, dots, circular progress | folds into `RingGlyph` |
| Icon | partial | Stroke 2; sizes; missing glyphs | M |
| RingGlyph, ExecutionRail, PresenceOrb, InlinePair | missing | Don't exist | L |

## 5. Surface inventory

Each table lists the surface, its score, what is wrong with evidence, and what compliance needs. "Needs" names the shared piece that blocks it: **R** `RingGlyph`, **P** `InlinePair`, **E** `ExecutionRail`, **O** `PresenceOrb`, **F** flat row, **A** `Advanced` disclosure, **G** spline graph, **I** inspector card, **T** connector tree and hint.

### 5.1 Website and public pages (`apps/web`)

| Surface | Score | Gaps (evidence) | Needs for 100% | Effort |
|---|---:|---|---|---|
| Shell HTML | 25% | `data-color-theme="institute-noir"`; `theme-color` `#050506`/`#09090a`; stale "Nov 30" meta; PreOrder JSON-LD (`index.html:2,9,27,37,109`) | `#000000`, current meta | S |
| Home `/` | 35% | Ground `#0a0a0b`; hero 68 px/600; 23-word subtitle (`HomePage.ts:524`); 5-tab OS switcher; five 3-column feature sections; icon strokes 1.9 and 2; stale `rc11` version (`:8`) and TestFlight build 1459 (`:141`); dead countdown code; 301 words against a 180 budget | Ring mark, 4 to 6 word headline, 1 line, one download row, radial spline features (§5.6) | L · G |
| `/download`, `/changelog` | 0% | Linked from Home, no route handler | Build or remove the links | S |
| Login | 55% | 37 to 44-word disclosure (`LoginPage.ts:822-823`); coloured alerts; solid `#2c2c2c` borders; "Sign in with Nostr (NIP-98)"; "Sign in" at `:812` | Ring, 2 buttons, "Log in" | M |
| Claim credits page | 30% | 40-word paragraph (`ClaimCreditsPage.ts:467`); unstyled `.lw-card`; amber alerts; "Connect GitHub to claim $100" (`:609`); "Sign in" (`:516`) | 16 words total (Theory §3 #3) | M · R |
| Sarah voice funnel | 15% | `border-radius: 0 !important` (`voice-funnel.css:432-441`); 17 mono declarations; coloured squares; 4 to 5 tag header (`SarahPage.ts:604-621`); worded orb states; about 631 words | §5.2: Orb, 0 words | XL · O |
| Public projects `/p…` | 30% | Ground `#07080b`; cyan `#38d9f5` glows; 23 mono declarations; badge stacks (`public-projects.css`) | §5.4 radial graph and inspector | L · G I |
| Public project graph 3D | 35% | 3D pylons, glowing edges, mono labels, filled `TEAM` tag (`PublicProjectGraph3d.ts:406-467`) | 2D radial splines | L–XL · G |
| Server page template | 45% | `buildPublicPageHtml` on old tokens (`AgentReadyData.ts:624-725`) | `v2` tokens, static SVG Ring | S |
| `/pricing` | 15% | 4-column prose table (`AgentReadyData.ts:317-321`); says MIT, repo is Apache-2.0 (`:306,319,326`); stale launch date | Radial two-tone statements (§5.6) | L · G P |
| `/about` | 20% | 58-word mission (`:351`); stale repo link (`:356`) | 16-word block | M |
| `/contact` | 55% | Old tokens | Tokens | S |
| `/docs`, `/docs/mcp`, `/docs/api` | 30–35% | 409 words on API; old tokens | Docs are reading content: tokens and type only | M |
| `/privacy`, `/terms` | 50% | Old tokens (legal text is excluded from word cuts) | Tokens | S |
| `index.md` and `buildHomeMarkdown` | 30% | They contradict each other: "Now Live" against "Coming Soon" (`AgentReadyData.ts:52`) | One source | S |
| 404 | 45% | `SettingsAndOverlaysSlice.ts:400-519` | `○ Not found` plus one link | S |
| Favicon, OG image, landing screenshots | 20% | OG says "Mac & iOS for Antigravity / Direct over Tailscale"; shots show the old UI and a $50 grant | Re-shoot after the app migrates | M |
| Local-only desktop home | 35% | Numbered rail, 2 badges (`authAndHomeViews.ts:437-964`) | See 5.2 | M |

### 5.2 App shell and thread

Two shells render these surfaces. Desktop and mobile use `mainShellView.ts` and `sidebarView.ts`. Web uses `App.ts`, `components/Sidebar.ts` and `components/Composer.ts`. Each of Sidebar, Header and Composer exists twice.

| Surface | Score | Gaps (evidence) | Needs for 100% | Effort |
|---|---:|---|---|---|
| Sidebar (desktop, mobile) | 25% | Team switcher and 4 nav rows with mono counts (`sidebarView.ts:76-158`); group headers; two-line 44 px rows with age and workspace (`Sidebar.ts:300`); blue glowing 6 px running dot (`sidebar.css:682-689`); footer is a bordered credits box or a solid "Claim $100 of credits" button; Settings buried in the account menu | §5.1: `+ New`, `<`, flat `○` rows, 3-item footer | L · R |
| Sidebar (web) | 15% | Five groups (Working, Projects, Pinned, Recent, TUI); row meta, status tags, "ro" badge; solid Attention badge (`Sidebar.ts:1169-1192`); lifecycle shelf of 5 counted buttons; 2-sentence empty states | Same as above; merge with the desktop sidebar | L · R |
| App header (desktop, mobile) | 30% | No thread title; `panel-left` and mic; up to 8 controls including text pills with spinners (`mainShellView.ts:204-357`) | `>` plus title plus one `···` | M |
| Workspace header (web) | 35% | Team and project breadcrumb; 13 px title; up to 6 right controls; "Connect GitHub" pill (`SessionViewSlice.ts:657-1036`) | Same | M |
| Empty chat | 55% | No Orb; placeholder "Ask OpenAgents"; ground not `#000` | Orb, "Ask anything" | M · O |
| Local-only setup widget | 10% | 3-step rail; 18-word subtitles (`authAndHomeViews.ts:538`); 8-word placeholder (`mainShellView.ts:1007`) | `Inkling 2 Mini · Local $0`, one ring, one button | M · P R |
| Claim credits gate | 20% | 39-word paragraph (`authAndHomeViews.ts:52`); 6-word button (`:140`); 18-word alerts | 16 words | S |
| Login gate | 70% | "Skip sign-in and use local only" (`:429`); "Sign in" (`:429,827,959`) | `Use local`, "Log in" | S |
| Voice screen | 10% | 5 pill badges, "Saved (N)", 2 selects, "API Key" (`AppVoiceScreen.ts:752-865`); 15-word key-storage sentence (`:875`); 76 px grey circle with an icon inside and a drop shadow (`voice-funnel.css:136-148`); heading and 13-word subtitle; transcript, chips and 4 text buttons | §5.2: 0 words | XL · O R |
| Messages (desktop) | 50% | User bubble with border and fill (`app-shell.css:201-215`); filled error box; always-on metrics text | No bubbles; coral ring error line | M |
| Messages (web) | 40% | Bubble (`ai-elements.css:168-205`); avatars and author labels in shared threads (`MessageRow.ts:296-324`); "Orchestrator" badge in rooms; 5-action footer lane; minimap on by default | Same; actions behind hover `···` | M |
| Execution rail and tools | 40% | Rail exists but uses tool icons and a loader; mid-dot summary "Worked for 12s · ran 3 commands · …" (`ActivityGroup.ts:464-528`); mono targets; blue `#51a2ff` spinner on web (`ai-elements.css:916-925`); shimmer label | `ExecutionRail` with 2-word titles | L · E R |
| Subagent and job strips | 20% | Card stack with spinners, mono chips, stats, "Inspect" (`subagentsAndJobsViews.ts:110-281`) | Fold into the rail | M · E |
| Composer (desktop) | 35% | 12 px two-row card with a drop shadow (`oa-composer.css:14,68-70`); model label pill; empty left slot; "Queue" and "Steer" text buttons; folder picker below; 6-word running placeholders | §5.3: one 48 px row, 18 px radius | L |
| Composer stack (web) | 25% | Adds a subbar (environment, branch, target, permissions), Brain and Tools pills with green `$0.00` badges, a 17-word failover line, a 21-word zero-credits banner with 3 buttons (`SessionChatViewSlice.ts:473-516`) | Same; context behind one `···` | L · P R |
| Composer (mobile) | 65% | Image icon instead of waveform; drop shadow; "Ask OpenAgents" | Waveform, "Ask anything" | S |
| Provider banners | 15% | 14 to 17-word sentences as headings, 2 buttons each (`composerProviderBannersView.ts:35,70,116,162`) | Amber ring, 4-word heading, 1 button | S · R |
| Command palette | 35% | 30+ long labels; 8-word placeholder (`CommandPalette.ts:471`); 2 badges per hit; mono counts; footer hints | "Search"; labels of 3 words; connector tree for nav (§5.7) | M · R T |
| Approval and question cards | 60% | Status badge; "(#ticket)" (`ai/ApprovalCard.ts:61-69`) | Amber ring | S · R |
| `/btw` dialog | 35% | 15-word description; 9-word placeholder (`SettingsAndOverlaysSlice.ts:877-886`) | Title only | S |
| MRU switcher | 60% | Detail line; "Current" badge | Ring plus title | S |
| Global Attention Inbox | 15% | 20-word subtitle; 4 counted tabs; rule form with 10-word placeholders; mono IDs (`GlobalAttentionInboxPanel.ts:366-688`) | Inspector pattern | M · I P |
| External session, project thread, thread details | 25–30% | Badges, mono, 16-word empty state, 7-button right panel (`ThreadDetailsCard.ts:353-455`) | View dock (§5.9) replaces the 7 buttons | M |
| Find bar, minimap, queue, stash, chips | 55% | Mono counters; 13-word stash hint; spinner | Small trims | S |
| Library-only AI components | n/a | `Tool`, `Task`, `Reasoning`, `ChainOfThought`, `Trace`, `UsageStrip`, `SideChatPane`, `Suggestion`, `Confirmation`, `PromptInput`, `WorkspaceBanner`, `RightPanelTabs` aren't mounted by any app view | Delete, or align when the rail lands | S |

### 5.3 Settings and configuration

Total: about 4,000 words now against about 1,170 at compliance. Every surface fails on the same four counts: bordered rows, mandatory subtitles, filled pills, and no `Advanced` fold.

| Surface | Words now → target | Score | Gaps (evidence) | Effort |
|---|---|---:|---|---|
| App pane core | 200 → 60 | 25% | 18 to 20-word credit descriptions in 5 variants, one with a raw URL (`settingsPaneView.ts:106-116`); 6-word login button (`:157`); Swarm line with 4 mid-dots (`:221,240`) | M · F P R |
| Appearance | 45 → 12 | 40% | 2-sentence subtitle; developer specimen with a hex value (`Theme.ts:627,752-774`) | S |
| Fireworks, Ergo, SubQ | 90 → 25 | 20% | CLI flags, URLs and env var names (`settingsPaneView.ts:405,478,533`); 8-word placeholders | M · R A |
| Claude Code delegate | 70 → 8 | 15% | 23-word description naming internal tools (`:612`); 11 controls always open | M · A |
| Antigravity | 85 → 10 | 10% | 2 header badges; `--process-per-session` (`antigravityAndMcpSettingsView.ts:77`); 11-word placeholder (`:177`); full form always open | M · A |
| MCP servers | 30 → 15 | 35% | 23-word description (`:476`); form always open | S |
| Local models and swarm | 523 → 120 | 25% | "Local Models (Psionic)"; DSpark, QSA, PLE, BEP 52 names (`localModelsView.ts:637,653,806,1119`); 20-word VRAM alert (`:332`); swarm section outside the existing Advanced fold | L · R P |
| Tailnet sharing | 88 → 20 | 15% | 7-word heading; 5 filled badges per host row (`TailnetInferenceSharingCard.ts:334,454-488`) | M |
| Web nav and headers | 108 → 15 | 35% | 7 required descriptions of 12 to 22 words (`SettingsPage.ts:747-879`) | S |
| General | 170 → 45 | 30% | 9 descriptions up to 21 words (`:1630`); "aria-live" in visible text (`:1736`) | M · F |
| Keybindings | 4 (+485) → 0 | 60% | Raw command IDs in mono; 55 row descriptions (`packages/shared/src/keybindings.ts:134+`) | S |
| Connected Accounts | 509 → 130 | 20% | 31-word essay (`ConnectedAccountsPanel.ts:597`); "PKCE S256 · Cloud + Local" badge (`:719`); 3-badge header (`:905-924`); boxes three deep; "AES-256-GCM" footnote | L · R A |
| Runtimes, browser sessions, consumer apps | 193 → 45 | 40% | 18 to 25-word empty states; 2 to 3 mid-dots; env var name in an error | S |
| Notifications | 158 → 50 | 35% | "APNs and FCM" (`NotificationsSettingsPanel.ts:306,524`); 3 badges per device | S |
| Voice | 140 → 40 | 30% | 9 descriptions up to 20 words (`SettingsViews.ts:474`) | M |
| Usage and Credits | 110 → 60 | 35% | "USD" badge; 8 filter pills; 2 badges per quota card | M |
| Diagnostics and Policy | 175 → 50 | 25% | OTLP form always open (`DiagnosticsSettingsPanel.ts:621-660`); "Convex Sync" | M · A |
| Sovereign Identity | 65 → 15 | 15% | NIP-98, NIP-ATIF, AES names in the default view | S · A |
| Project Settings modal | 263 → 120 | 30% | 20, 15 and 15-word placeholders (`ProjectSettingsModal.ts:699,945,1020`); 8 model selects open; Debug tab with raw JSON | M · A |
| Project and team connectors | 308 → 70 | 30% | 4 badges per row; boxes three deep; 22-word description (`ScopedConnectorsSection.ts:376-397,472`) | M |
| Team Slack agent | 416 → 110 | 10% | 36-word hero (`TeamSlackAgentPanel.ts:445`); "Step 2 — Pair Workspace Tokens (AES-256-GCM Encrypted, Write-Only)" (`:538`); 5 step boxes; "Agent Q Sidecar Offline (Cloud Fallback)" badge | XL |
| `DesktopMcpPanel` | 22 → 15 | 70% | Showcase only | S |

Three different GitHub rows exist (`settingsPaneView.ts:286-325`, `SettingsPage.ts:1757-1809`, `ConnectedAccountsPanel.ts:790-876`). `SettingsLocalHardwareCard` is exported and never used.

### 5.4 Projects, Teams, Environments

`AppTeamsProjects.ts` and `AppEnvironments.ts` duplicate `TeamsPage.ts`, `ProjectsPage.ts` and `EnvironmentsPage.ts` with different copy. Merge each pair before redesigning it.

| Surface | Score | Gaps (evidence) | Needs for 100% | Effort |
|---|---:|---|---|---|
| Projects list | 25% | 2-column card grid; up to 5 status badges plus a mono badge per repo (`ProjectsPage.ts:999-1053`); `MEMORY.md` in a subtitle (`:520`); 19 and 21-word empty states | Flat `○` rows or a radial graph | M · R P |
| Project create and edit | 30% | 10-field inline form; 14 to 16-word placeholders (`:688,800`); parentheticals | 3-field sheet, rest in Advanced | M · A |
| Coordinator pane | 45% | Boxed empty hero; coloured pill strip (`ProjectWorkspacePage.ts:2078-2130`); up to 3 stacked error banners | 0-word empty state, rail | M · E R |
| Threads triage and card | 25% | 6 counted tabs; 5 coloured sections; up to 7 badges per card (`ProjectTriageCard.ts:406-476`) | Hairline rows, inspector | L · R I |
| Room sidebar | 55% | Boxed rows, filled dots | Flat rows | S–M |
| PRs tab (flag off) | 30% | Status pills; 3 buttons and 2 switches per card | Ring rows | M |
| Library tab (flag off) | 35% | Boxed cards; 18-word empty state | Flat rows | S–M |
| Workflows tab (flag off) | 30% | "Durable Workflows"; solid badge; 3 long placeholders | Rail or graph | M · E |
| Asks and Decisions | 25% | "[ASK]", "confirm taint", raw delivery status (`ProjectInteractionsPanel.ts:291-404`) | One ring per ask | M |
| Scope and Capacity | 20% | Named a graph, renders a card list (`ProjectWorkGraphPanel.ts:233`); `r${revision}` labels | Real spline tree | L · G I |
| Decision Canvas | 45% | Raw revision ID at 10 px | Revisions behind `···` | S |
| Artifact viewer | 55% | Raw MIME type | Title only | S |
| Workspace gates | 30% | 22-word login copy (`:1407-1409`); spinner | Ring, 2 words, 1 button | S |
| Briefings | 30% | Boxed cards; 4 labelled actions; 10 px mono chips | Two-tone rows | M |
| Teams shell | 20% | "Teams & Collaboration" with a 15-word subtitle ending "creator-agnostically" (`TeamsPage.ts:1186-1188`); 20 to 22-word login copy | "Teams", no subtitle | S |
| Teams list | 15% | Up to 4 badges and 4 actions per row (`:808-884`) | Radial graph: Personal at the centre | L · G I |
| Team form | 30% | Inline; parenthetical options; plan select | 2-field sheet | M |
| Members | 20% | Avatars; role pills; 14-word helper | Ring nodes: filled dot for a person (§3.2) | L · R |
| Invitations | 45% | Role pill; "Accept & Join" | `Accept` | S |
| Slack and Connectors gates | 10% | "Socket Mode", "$0.00 Agent Q" | Hide until a team exists | S |
| App Teams pane | 25% | Duplicate | Merge | L |
| Environments page | 25% | List on the surface; "Cloud Run", "PTY" (`EnvironmentsPage.ts:534-541`) | Map only | M |
| Environment editor | 55% | Inline boxed form | Sheet | S |
| Machines and GitHub | 30% | Filled pills; "Sign in & Connect" | Ring nodes; "Log in" | M |
| `EnvironmentsTopologyMap` | 45% | Has Bezier edges but two columns; card nodes with pills; shadow | Radial; this is the base for the shared graph | M · G |
| App Environments pane | 15% | Duplicate; 10 to 19-word copy | Merge | L |
| App Projects pane | 20% | 3 pills and 4 buttons per row | Merge | L |
| App Project Workspace pane | 15% | 4-tile stat grid; boxed coordinator form; raw enum pills (`AppTeamsProjects.ts:1572-1789`) | §5.3 composer and stream | XL |

### 5.5 Swarm and Qwen4

| Surface | Score | Gaps (evidence) | Needs for 100% | Effort |
|---|---:|---|---|---|
| Swarm client | 15% | 9-column table (`swarmClientView.ts:797-805`); 7 header pills including "BEP 52 v1+v2", `DHT (n)`, `NIP-PYLON (n)` (`:525-623`); "Re-verify BEP 52 Merkle roots on disk (O_RDONLY)" | §5.4 graph with a 3-item mode rail | XL · G I R |
| Swarm inspector | 10% | Always open; 9, 9 and 6-column tables; 17-word title; purple piece map (`swarm-client.css:226-287`) | 260 px on-demand card | L · I |
| Swarm modals | 20% | 15 to 16-word subtitles with paths and flags (`swarmModalsView.ts:62,275,426`); shadow and blur | Shadowless 12 px sheet | M |
| Swarm monitor (web, mobile) | 30% | 21-word empty state; 4 stat cards; up to 5 pills | Flat rows | M |
| Qwen4 header pill | 35% | "🛡️ Confidential Cloud GPU", "☁ Cloud GPU · E2EE Scrubbed" (`qwen4VizPaneView.ts:63-69`) | Ghost icon with a ring | S |
| Qwen4 3D pane | 25% | Seven stacked bands; 31% of strings over budget; "10×(3 GDN → 1 QSA) + nextn"; cyan `#37d9d9` | Canvas, mode rail, inspector | L · I |
| Qwen4 HUD overlay | 75% | Cyan theme option | Monochrome | S |

### 5.6 Workbench and IDE primitives

| Surface | Reach | Score | Gaps | Effort |
|---|---|---:|---|---|
| IssuesInboxPane | flag off | 30% | Badge rows; 5 nested boxes; "ADF" in placeholders | L |
| PullRequestReviewPane | flag off | 25% | 6-control header; filled-badge grid; 19 badges; 20-word guide | XL |
| WorkflowRunsPanel | flag off | 40% | 2 px rail; 5 badges per step; "HMAC-SHA256 (x-hub-signature-256…)" | L · E |
| GitActionsBar | tests only | 55% | Mono branch; shadow; spinner | M |
| FileEditor | tests only | 65% | 2 badges; mono hints | S |
| DiffView, DiffPanel | live | 60% | 3 filled badges per file; text toggles | M |
| PreviewPane | tests only | 35% | About 13 toolbar controls; shadows | L |
| TerminalWorkspace | live | 75% | Mono tab labels; spinner | S |
| ArtifactPreviewCard | tests only | 70% | Its classes have no CSS | S |
| CoordinatorPlanCard | live | 40% | 2 selects per task row; 4 to 5-word buttons | M |
| LibraryFilePicker | flag off | 90% | Icon stroke only | S |
| `ide-workbench.css` | global | 20% | 39 of 40 classes unused | S (delete) |

### 5.7 Desktop kit (`packages/ui/src/desktop-kit`)

Only the three Swarm telemetry primitives ship. The rest renders only in the showcase.

| Surface | Score | Gaps | Effort |
|---|---:|---|---|
| DesktopFrame and starter | 20% | Chat/Cowork/Code mode switch (`DesktopFrame.ts:42-45`), which also breaks the owner's "no modes" rule; date groups; shadows; blue accent; "SF Mono" first | S (delete) |
| DesktopOverlays | 35% | 6 to 8-word placeholders; mode badge; 3-button approval dock | S |
| DesktopMessages, ArtifactPane | 40% | Tinted status badges; shimmer | S |
| DesktopMcpPanel | 50% | Count badge; inline form | S |
| SwarmTelemetryPrimitives | ships | Hard-coded green and blue | with Swarm |
| `desktop-chrome.css` | 100% | None | — |

### 5.8 Gamebuilder (`apps/gamebuilder`)

The app keeps its own theme: `data-color-theme="institute-noir"`, ground `#090b11`, a private cyan, amber, green and red palette (`styles.css:9-13`), a blue-to-cyan gradient primary button (`:169`), filled mono pills, drop shadows and blur, and radii of 10, 14 and 16 px. The page title names the framework ("Effect-3D Worlds").

| Surface | Score | Gaps (evidence) | Effort |
|---|---:|---|---|
| Topbar HUD | 15% | Up to 5 pills including `WEBGPU · BOT GLB n△` and `CLOUD UNREACHABLE · OFFLINE MIRROR` (`HudApp.ts:290-297,783-795`); 6 text buttons | M · R |
| Worlds drawer | 25% | "Worlds, Seeds & Backups"; "Download .e3dworld.zip" | M |
| Share drawer | 15% | 28-word pitch naming "Cloud Run (min=0)" (`:480`); developer test button (`:497`); "Lock World Now (Kick Non-Owners)" | M |
| Inspect drawer | 25% | "Inspect — Who Did What (Audit Log)"; mono log | M · E |
| Chest drawer | 45% | "LOCKED (owner)" pills | S |
| Mods and Stream drawer | 15% | "Twitch IRC + Demo Stream Triggers"; "Copyright-Safe 4-Bus Audio"; 8-word test button | M · A |
| Join modal | 15% | "Ed25519 guest key"; 21-word explainer naming "SSE"; 8-word toggle | M |
| Parent approval | 40% | 12-word description | S |
| Disconnected modal, drop overlay, toasts | 20% | "auto-rejoining with ResumeToken..."; exclamation marks; shadows (`client-session.ts:296-906`) | S |
| Hotbar, target chip, touch controls | 30% | Mono cyan chip with 3 mid-dots; filled coloured buttons | M |

### 5.9 Native shells

| Surface | Score | Gaps (evidence) | Effort |
|---|---:|---|---|
| Desktop window chrome | 55% | Background `#09090a` (`Theme.ts:54`, `windows/defaults.ts:16-17`); symbol `#f3f2ee`; `app.html` `theme-color` `#050506`; Linux isn't frameless | S–M |
| Desktop menu | 85% | "Toggle Qwen4 3D Inference HUD" (`menu.ts:153`); "Export Diagnostics…" twice; "Sign Out" | S |
| Desktop dialogs | 65% | 19-word folder-switch detail (`workingDirSwitcher.ts:179-182`); 2-sentence update dialog | S |
| Desktop errors sent to the renderer | 55% | 24-word string, twice (`desktopMessageRouter.ts:290,368`); PID, GiB and engine names | S |
| Desktop notifications | 75% | 180-character bodies; "OpenAgents" repeated in titles | S |
| Desktop HTML pages (OAuth done, artifact, MCP frames) | 50% | `htmlShell.ts` uses `#09090a`, Inter fourth, no mark; mono Mermaid labels | S |
| Desktop icons | 20% | Power symbol on a full-bleed square with no macOS shape | M |
| Linux metadata, installer, DMG | 60% | Metainfo names "Gemini 4 Neon, @effect/ui, WorkOS, and Convex" | S |
| iOS shell | 60% | Default `#09090A`; a hand-copied table of 8 themes (`OpenAgentsApp.swift:24-51`) | S |
| iOS launch screen | 30% | No launch colour: white flash in light mode (`project.yml:51`) | S |
| iOS permission strings | 50% | 14 to 18 words each (`project.yml:46-49`) | S |
| iOS notifications | 70% | `notifyBackgroundEvent` has no callers; no remote registration | S |
| iOS native copy | 85% | One 13-word string; dead `sidebarLabel` | S |
| iOS icon | 20% | Power symbol | M |
| Android bars and theme | 45% | `#09090A`; bar icon colour hard-coded dark; `setColorTheme` never updates native colours (`MobileBridgeHost.kt:288-297`) | S |
| Android copy | 80% | Raw HTTP and error codes in messages | S |
| Android permissions | bug | `RECORD_AUDIO` is declared and never requested at run time | S |
| Android launcher icon | 40% | A flat ring with a centre dot: a third, different mark; no monochrome layer | M |
| Daemon | n/a | No user-facing surface | — |

### 5.10 CLI (`apps/cli`)

Output is terse `key value` lines, which is fine. `openagents help` chains 25 help blocks: about 221 lines and 2,150 words. Help uses retired terms ("Bitcoin & Lightning wallet", `--amount SATS`, `wallet.coax:7-11`) and protocol detail ("30210 -> Ch 234 -> 30211", `pylon.coax:13`). The playbook's retired-terms rule covers product UI. Whether the CLI counts is decision D5. Score: 40% as product, 75% as a developer tool. Effort M.

### 5.11 Outbound: email, Slack, push, shared pages

| Surface | Score | Gaps (evidence) | Effort |
|---|---:|---|---|
| Team invite email | 35% | Light only; no Inter; no mark; uppercase eyebrow; 25-word footer; "Sign in" (`TeamEmailService.ts:121-199`) | S |
| Ask digest email | 35% | Filled "ASK" and "Recommended" pills; 19-word instruction; raw `Ref:` (`interactions.ts:959-1086`) | S |
| Slack manifest and messages | 45% | `#09090b`; "Run Step-0 probes on the latest error…"; 2-sentence replies with raw IDs (`slack-agent.ts:456-491`; `SlackEventProcessor.ts:218,1039,1122`) | S |
| Push copy (server) | 70% | Bodies up to 160 to 240 characters. Neither mobile app registers to receive pushes. | S–M |
| One-click reply page | 30% | Light inline HTML; uppercase eyebrow; raw ref (`interactionsRoutes.ts:514-529`) | S |
| GitHub return page | 50% | Inherits `htmlShell`; 0 radius; 2 sentences | S |
| Service worker | n/a | No offline page, no push handler | — |
| OG image and landing screenshots | 15% | See 5.1 | M |

### 5.12 Brand mark

`OpenAgentsMark` is a flat power symbol on a black rounded square (`packages/ui/src/icons/brand-marks.ts:8-40`). `favicon.svg`, the desktop icons and the iOS icon use the same drawing. Android uses a ring with a centre dot. The `openagents` icon in `Icon.ts:609-612` is a diamond with a dot. That is three marks. The power symbol is the mark (decision D1), so the other two are wrong. The reference files `OA-Device.png` and `OpenAgents-Deck.pdf` aren't in the repository. Score 15%. Effort M to L. See decision D1.

## 6. Defects found during the audit

These aren't design gaps. They are bugs or false copy and should be fixed regardless of the transition.

| # | Defect | Evidence |
|---|---|---|
| B1 | `/pricing` says the licence is MIT. The repository is Apache-2.0. | `AgentReadyData.ts:306,319,326` |
| B2 | Home links to `/download` and `/changelog`, which have no handler. | `HomePage.ts` |
| B3 | `index.md` says "Now Live". `buildHomeMarkdown` says "Coming Soon". | `AgentReadyData.ts:52` |
| B4 | Home shows a stale version (`rc11`) and TestFlight build (1459). OG image and meta text are stale. | `HomePage.ts:8,141`; `index.html:9,27,37` |
| B5 | `UndoToast` has a transparent background. | `UndoToast.ts:69` |
| B6 | Android never requests the microphone permission, so dictation likely fails on Android 6 and later. | `AndroidManifest.xml:6` |
| B7 | The server sends mobile pushes. Neither app registers to receive them. | `notifications.impl.ts:675-781` |
| B8 | iOS shows a white launch flash in light mode. | `project.yml:51` |
| B9 | `ArtifactPreviewCard` has no CSS. | `packages/ui/src/workbench` |
| B10 | Android light themes show light bar icons on a light background. | `MainActivity.kt:70-71` |
| B11 | "Sign in" appears in at least 12 places. The owner rule is "Log in". | `HomePage.ts:507`; `LoginPage.ts:812`; `menu.ts:50,107`; `TeamEmailService.ts:148,188`; others above |
| B12 | The Linux metainfo names a stale model and the internal stack. | `com.openagents.desktop.metainfo.xml:9` |

## 7. Conflicts inside the spec

The audit found seven places where the `v2` documents disagreed with each other. This change resolves them in favour of `DESIGN-SYSTEM.md`, which the theory document names as the source for exact values.

| Topic | Was | Now |
|---|---|---|
| Radii | Theory §4 said 10, 14, 20 | 8, 12, 18 to 20 everywhere |
| Idle ring colour | Theory Axiom 2 said `rgba(255,255,255,.32)` | `--oa-ink-faint` everywhere |
| Numbers | Theory Axiom 4 put `tabular-nums` values in monospace | Inter with `tabular-nums` |
| Light hairline | `tokens.limit.css` had 0.09 | 0.08 |
| Composer height | `tokens.limit.css` had 46 px | 48 px |
| Rim token | System §2.2 said `--oa-specular-top` | `--oa-specular-rim` |
| Shell radius | `--oa-radius-shell: 24px` wasn't in the system document | Listed in §4.1 for the device frame only |

## 8. Decisions

All eight are decided. D1, D3 and D7 are owner decisions. D2, D4, D5, D6 and D8 are marked "Decided 2026-12-07 (coordinator, owner may revise)".

| # | Decision | Status | Outcome |
|---|---|---|---|
| D1 | **The mark.** | **Decided 2026-12-07.** | The mark is the power symbol, unchanged. It isn't a circle or a torus. [MARK.md](MARK.md) fixes its geometry and `scripts/generate-mark.mjs` generates every asset. Remaining work: replace the Android ring-and-dot icon and the diamond `openagents` icon in `Icon.ts:609-612` with it. |
| D2 | **The Ring as menu.** The reference study makes the top-left Ring open navigation. | **Decided 2026-12-07 (coordinator, owner may revise).** | The mark opens navigation on phone and in focus mode only. Everywhere else the sidebar is the navigation and the mark is just the mark. |
| D3 | **Themes.** Eight themes exist. | **Decided 2026-12-07.** | One theme, named **Darklit**. No light mode ships. Delete the other seven themes, the "system" mode and the theme picker. |
| D4 | **Linux titlebar.** The spec names macOS and Windows as frameless. | **Decided 2026-12-07 (coordinator, owner may revise).** | Linux keeps the native titlebar. macOS and Windows are frameless. |
| D5 | **CLI.** Does CLI help count as product UI for word budgets and retired terms? | **Decided 2026-12-07 (coordinator, owner may revise).** | Word budgets apply to top-level CLI help only: one line per command. Subcommand help is outside the budgets. |
| D6 | **Flag-off surfaces.** Issues, PRs, Library and Workflows are hidden. | **Decided 2026-12-07 (coordinator, owner may revise).** | Flag-off surfaces are redesigned when the flag turns on. The flag can't turn on before they pass. |
| D7 | **Email.** Emails are light only. | **Decided 2026-12-07** (follows D3). | Darklit only. Set `color-scheme: dark` so mail clients don't invert it. |
| D8 | **Muted ink contrast.** The first `--oa-ink-muted` was about 4.1:1 on `#000000`. WCAG AA asks 4.5:1 for text under 18 px. `--oa-ink-faint` `#48484D` is about 2.3:1. | **Decided 2026-12-07 (coordinator, owner may revise).** | `--oa-ink-muted` is `#78787E` (4.8:1). `--oa-ink-faint` is never used for text a person must read. It is for decoration, idle rings and disabled states. |

## 9. Where to start

The roadmap orders the work. The short version:

1. Land tokens, Inter and the Darklit default. Every surface improves the same day.
2. Build `RingGlyph`, `InlinePair`, a flat row, `Advanced`, `ExecutionRail`, `PresenceOrb`.
3. Change `Badge`, `Alert`, shadows, icon stroke and the section header in the kit.
4. Merge the duplicated shells and panes.
5. Rebuild the shell: sidebar, header, composer, messages, rail, voice.
6. Flatten settings.
7. Rebuild the graph surfaces on one shared graph.
8. Website, Gamebuilder, native, outbound, mark.
9. Turn the gates on and delete the old themes.

## 10. Phase 9 Lock Re-Run (2026-12-07)

All transition phases (#14427–#14435, #14438, #14439, #14466) and Phase 9 lock (#14436) are complete and enforced by `pnpm design:lint:check`, `pnpm audit:wordiness:check`, `packages/ui` tests (`darklit-a11y.test.ts`, `darklit-visual-snapshots.test.ts`), and `apps/web` tests (`DarklitKeyScreens.test.ts`, `FlagOffSurfaceGate.test.ts`).

### 10.1 Locked design-lint & wordiness scorecard

| Measure | Start (2026-12-07) | Phase 9 Lock | Target | Gate |
|---|---:|---:|---:|---|
| Drop box-shadow declarations (CSS) | 56 | **0** | 0 | Fail |
| `shadow-*` class uses (TS) | 19 | **0** | 0 | Fail |
| Hex literals outside token files (CSS) | 180 | **0** | 0 | Fail |
| Monospace `font-family` declarations (CSS) | 96 | **28** | <= 30 | Fail on rise |
| Font sizes under 12 px | 67 | **0** | 0 | Fail |
| Off-scale radii | 23 | **0** | 0 | Fail |
| `text-transform: uppercase` (CSS) | 38 | **0** | 0 | Fail |
| `uppercase` class uses (TS) | 38 | **0** | 0 | Fail |
| Spinner classes | 27 | **0** | 0 | Fail |
| Emoji & symbol glyphs in UI strings | 16 | **0** | 0 | Fail |
| `"Sign in"` strings | 12 | **0** | 0 | Fail |
| Bounce easings | 5 | **0** | 0 | Fail |
| Icon sizes off 14, 16, 20 px | 635 | **0** | 0 | Fail |
| More than one badge in a header | — | **0** | 0 | Fail |
| Two or more mid-dots in one UI string | — | **0** | 0 | Fail |
| Retired theme or kit terms in UI strings | — | **0** | 0 | Fail |
| `ItemDescription(` calls | 41 | **2** | <= 10 | Fail on rise |
| Wordiness total (headline visible copy) | 17,372 | **8,672** (-50.1%) | <= 8,686 | Fail |
| Wordiness per-slot bloat words | 2,100+ | **144** (1.7%) | <= 150 | Fail |

### 10.2 Active surface conformance re-run

| Surface group | Re-run score | Evidence |
|---|---:|---|
| Core shells (Web + Desktop unified `Sidebar`, `ShellHeader`, `OAComposer`, `CommandPalette`, focus exit, zero orb) | **98%** | Unified shells, `darklit-shell.test.ts`, live headless Chrome + QA Electron checks |
| Graph surfaces & thread views (`SplineGraph`, `InspectorCard`, `ViewDock`, Environments, Teams, Projects, Scope, Swarm, `/p`) | **97%** | `SplineGraph` radial/tree layouts, keyboard + `oa-graph-sr-list` fallback, `/p` verified visually |
| Settings (`SettingsShell`, `SettingsRow`, `SettingsAdvanced`, `VoiceSettingsPanel` provider key row, Local models) | **97%** | Single shared shell, zero `"$0"` badges on installed local models |
| Website, Docs, Legal & `openagents.com` (`/`, `/docs`, `/pricing`, `/about`, `/download`, `/changelog`, `/p`) | **98%** | Shared `siteHeaderHtml` + power mark, `"Log in"` everywhere, `-50.1%` copy |
| Component library (`/library`, 8 Foundations pages incl. Ring & Blueprints, 570+ stories) | **97%** | `library-stories.test.ts`, `darklit-visual-snapshots.test.ts`, `darklit-a11y.test.ts` |
| Gamebuilder (`apps/gamebuilder`) | **96%** | Darklit tokens, 390 px no-wrap topbar, plain active server copy |
| Native shells (Desktop, iOS, Android) & outbound (Email, Slack, Push) | **96%** | Generated Darklit token tables, MARK.md rasters, 80-char desktop notifications; post-deploy email/APNs/FCM checks in `NEEDS_OWNER.md` |
| Flag-off surfaces (`IssuesInboxPane`, `PullRequestReviewPane`, `WorkflowRunsPanel`) | **96%** (gated off) | Enforced by `FlagOffSurfaceGate.test.ts` (`ENABLE_WEB_EXTENDED_WORKSPACE_UI === false`) |
