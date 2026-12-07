# Transition Roadmap: Institute Noir to Darklit (`v2`)

**Date:** 2026-12-07
**Inputs:** [2026-12-07-GAP-ANALYSIS.md](2026-12-07-GAP-ANALYSIS.md), [DESIGN-BIBLE.md](DESIGN-BIBLE.md), [COMPONENT-LIBRARY.md](COMPONENT-LIBRARY.md)

This roadmap takes the product from about 25% to 100% compliance with the `v2` design system. It has ten phases. Each phase lists its work items, the files they touch, how to tell it's done, and the word ceiling the build enforces afterwards.

## 1. How the plan is ordered

1. **Shared code first.** Eight shared causes produce most violations (gap analysis §4.2). Fixing them once is cheaper than fixing 160 screens.
2. **Merge before redesign.** Sidebar, header, composer, settings, Teams, Projects and Environments each exist twice. Redesign one copy, not two.
3. **Ratchets, not a big switch.** Every phase lowers a ceiling that `pnpm verify` enforces. Nothing regresses between phases.
4. **One owner for `packages/ui`.** One agent or person owns the shared kit for the whole transition. Surface work goes to others in parallel once phase 3 ends.
5. **Decisions first.** Phase 0 records all eight decisions (gap analysis §8). None is open.

## 2. Phases at a glance

Durations are estimates for one stream of work. Phases 4 to 8 can run in parallel after phase 3, which shortens the calendar to about 7 to 9 weeks with several agents.

| Phase | Name | Estimate | Compliance after | Word ceiling after |
|---|---|---|---:|---:|
| 0 | Decisions, guardrails, defects | 3 days | 25% | 17,372 |
| 1 | Tokens, Inter, Darklit ground | 1 week | 35% | 17,372 |
| 2 | Component library and core primitives | 2 weeks | 45% | 17,000 |
| 3 | Consolidation and deletion | 1.5 weeks | 50% | 15,900 |
| 4 | Core shell: sidebar, thread, composer, voice | 3 weeks | 65% | 14,300 |
| 5 | Settings and configuration | 2 weeks | 75% | 11,500 |
| 6 | Graph surfaces and thread views | 3.5 weeks | 85% | 10,600 |
| 7 | Website and public pages | 2 weeks | 92% | 9,100 |
| 8 | Gamebuilder, native, outbound, CLI, mark | 2 weeks | 98% | 8,686 |
| 9 | Lock: hard gates, delete the old system | 1 week | 100% | 8,686 |

Word ceiling by surface at the end:

| Surface | Baseline | Target |
|---|---:|---:|
| `web-app` | 8,568 | 4,086 |
| `ui-kit` | 4,081 | 1,900 |
| `website-marketing` | 2,694 | 1,300 |
| `website-docs` | 925 | 700 |
| `desktop-native` | 559 | 400 |
| `gamebuilder` | 426 | 200 |
| `mobile-native` | 119 | 100 |
| **Total** | **17,372** | **8,686** |

Legal text (523 words) and accessibility strings (2,185 words) are excluded and protected.

---

## Phase 0: Decisions, guardrails, defects

**Goal:** Stop the gap from growing, fix what is simply wrong, and settle the open questions.

| # | Work item | Where |
|---|---|---|
| 0.1 | **Done.** All eight decisions are recorded in gap analysis §8. D1, D3 and D7 are owner decisions: the power symbol stays, one theme named Darklit, no light mode. D2, D4, D5, D6 and D8 are "Decided 2026-12-07 (coordinator, owner may revise)": the mark opens navigation on phone and in focus mode only, Linux keeps the native titlebar, word budgets apply to top-level CLI help only, flag-off surfaces are redesigned when the flag turns on, and `--oa-ink-muted` is `#78787E`. | `docs/design/` |
| 0.2 | **Done.** Root `verify` runs `pnpm audit:wordiness:check`, which fails when visible words rise above the ceiling in `package.json` (`--max-words`). Lower that number as words fall. `test:packages` runs `pnpm test:scripts`. | `package.json` |
| 0.3 | **Done.** `pnpm design:lint` counts the measures in gap analysis §4.1 and prints a table. `pnpm design:lint:check` runs in `verify` and fails when any measure rises above `docs/audits/design-lint-baseline.json`. After a change lowers a count, run `pnpm design:lint --update` and commit the baseline. | `scripts/` |
| 0.4 | Fix defects B1 to B12: MIT to Apache-2.0, dead `/download` and `/changelog` links, "Now Live" against "Coming Soon", stale version and build, transparent `UndoToast`, Android microphone request, iOS launch colour, Android bar icons, "Sign in" to "Log in" (12 places), Linux metainfo. | gap analysis §6 |
| 0.5 | Mark `docs/web/2026-11-27-institute-noir-theme-spec.md` superseded. Replace `packages/ui/DESIGN.md` with a pointer to `docs/design/`. | docs |
| 0.6 | Add `OA-Device.png` and the deck pages as reference images under `docs/design/reference/`, if the owner wants them in the repository. | docs |

**Done when:** `pnpm verify` fails on a word increase. The lint baseline exists. All 12 defects are closed.

## Phase 1: Tokens, Inter, Darklit ground

**Goal:** Every surface sits on `#000000` in Inter with the new ink ladder, without touching any screen's layout.

| # | Work item | Where |
|---|---|---|
| 1.1 | Add the full `--oa-*` token set from `tokens.limit.css` to the kit. Resolve the existing `--oa-ring` and `--oa-border` name clashes. | `packages/ui/styles/variables-semantic.css`, `theme-bridge.css:96,169` |
| 1.2 | Bundle Inter Variable (self-hosted `woff2`, `font-display: swap`). Put it first in `--font-sans`. Add `cv02 cv03 cv04 cv11` on `html`. Add the mono stack. | `variables-semantic.css:17-20`, `tokens-standalone.css:7`, `src/tokens/htmlShell.ts:55` |
| 1.3 | Add an `darklit` theme: void `#000000`, surfaces `#09090B` to `#1C1C21`, rgba hairlines, the four inks, the four semantic hues. Map the old `--color-*` names onto the new tokens so existing CSS follows. | `styles/color-themes.css`, `src/Theme.ts` |
| 1.4 | Make `darklit` the default. Reseed the LCH runtime override to L\* 0 or remove it. Fix the "system" fallback. | `Theme.ts:15,417`, `src/tokens/lchTheme.ts` |
| 1.5 | Add the 7 `--text-*` steps and tracking tokens. Point heading and control fonts at them: weight 500, controls 13 px. | `variables-semantic.css:273-368` |
| 1.6 | Motion tokens: `--oa-ease`, 140, 220, 1100 ms. Replace `150ms ease` as the base. | `variables-semantic.css:380-385` |
| 1.7 | Focus ring: 1 px `--oa-hairline-strong`. Remove emerald and blue rings. | `color-themes.css:41,422` |
| 1.8 | Delete the light themes, the theme picker's light options, the "system" mode and every `prefers-color-scheme` branch. Darklit is the only theme. | `color-themes.css:406-480`, `variables-components.css:191` |
| 1.9 | Native grounds from one source: generate the Swift and Kotlin colour tables from `Theme.ts`. Set `#000000` in Electron, iOS, Android, `app.html`, `index.html`, `mobile.html`. Add the iOS launch colour. Make Android `setColorTheme` update native bars. | `apps/desktop/src/main/windows/defaults.ts`, `apps/ios/Sources/OpenAgentsApp.swift:24-51`, `apps/android/.../colors.xml`, `MainActivity.kt:416`, `MobileBridgeHost.kt:288-297` |
| 1.11 | Fixed viewport on every page: `html` and `body` don't scroll, one inner container does, `overscroll-behavior: none`. Covers the app shell, website, docs pages, server templates and `htmlShell`. | `apps/web/index.html`, `app.html`, `mobile.html`, `htmlShell.ts`, server page template |
| 1.10 | `htmlShell.ts` on `v2` tokens: fixes the OAuth done page, artifact frames, MCP frames and the GitHub return page together. | `packages/ui/src/tokens/htmlShell.ts` |

**Done when:** The default ground is `#000000` on web, desktop, iOS and Android. Inter renders on all four. `design-lint` reports 0 theme-level hex literals outside `color-themes.css`. No layout changed. Screenshots of the 20 key screens are captured as the new baseline.

**Risk:** One renderer serves three platforms, so the theme flips everywhere at once. Ship `darklit` as an opt-in theme for two days, then make it the default.

## Phase 2: Component library and core primitives

**Goal:** The pieces every screen needs exist, are documented, and the old defaults are gone.

| # | Work item | Where |
|---|---|---|
| 2.1 | Build the in-repo component library (decision and design in [COMPONENT-LIBRARY.md](COMPONENT-LIBRARY.md)): story registry, shell, controls from `Schema`, theme and viewport switches, a route at `/library`. Migrate the five existing showcase pages into stories. | `packages/ui/src/library/`, `packages/ui/src/showcase/` |
| 2.2 | `RingGlyph` (idle, working, active, semantic, person, phase, mark). Replace `LoadingIndicator`, `LoadingDots`, `CircularProgress` and `StatusDot` with it. | `packages/ui/src/RingGlyph.ts`, `Indicator.ts`, `Surface.ts:34` |
| 2.3 | `InlinePair`, `GlyphTile`, `PanelHeader`, `ValueChip`, `HintTriad`. | `packages/ui/src/` |
| 2.4 | Flat row: an `Item` variant with no border, radius or fill, and a hairline between rows. Make it the default. | `ai-elements.css:487-504`, `app-shell.css:1690-1700` |
| 2.5 | `Advanced` disclosure on top of `Collapsible`. | `Collapsible.ts` |
| 2.6 | `SettingsSectionHeader.description` optional and off by default. Title to `--text-heading`. | `workbench/SettingsViews.ts:22-27` |
| 2.7 | `Badge`: default to no fill, hairline, ink text. Remove `solid` and semantic `soft`. Add a lint rule for more than one badge in a header. | `Badge.ts:21-23`, `components.css:500-567` |
| 2.8 | `Alert`: a ring plus one line. Remove filled variants. `Button`: remove semantic solid and soft, keep neutral, ghost and one inverted primary. | `components.css:109-195,979-1115` |
| 2.9 | Remove the 13 drop shadows and 2 shadow tokens. Floating surfaces use `--oa-surface-1` plus a hairline. Tooltip to `--oa-surface-2`. | `components.css` (list in gap analysis §4.4) |
| 2.10 | Radii: map 4, 5, 6, 7 and 10 px to 8. Map 14 to 12. Composer to 18. | `variables-semantic.css:38-44`, `variables-components.css` |
| 2.11 | Icons: stroke 1.5. Add `audio-lines`, `gauge`, `rings`, `rail`, `grid-dots`. Default sizes 14, 16, 20. Replace emoji and text glyphs. | `Icon.ts:614-623` |
| 2.12 | Touch targets: default icon button 36 px, `@media (pointer: coarse)` 44 px. | `Button.ts:42`, `components.css` |
| 2.13 | `prefers-reduced-motion` rules for every animation in the kit. Remove `ShimmerText` use. Remove bounce easings. | `components.css`, `desktop-kit.css:248-249` |
| 2.14 | `EdgeFade` option on `ScrollArea`. Dim-don't-cover overlay behaviour for `Dialog`, `Menu`, `Drawer`. | `ScrollArea.ts`, `Dialog.ts` |

**Done when:** Every primitive in the kit has stories for all states. `design-lint` shows 0 drop shadows, 0 bounce curves and 0 filled semantic variants in `packages/ui/styles/components.css`. Visual snapshots of all stories are the baseline.

## Phase 3: Consolidation and deletion

**Goal:** One implementation of each surface. No dead code on the old look.

| # | Work item | Where |
|---|---|---|
| 3.1 | One sidebar: merge `sidebarView.ts` and `components/Sidebar.ts` behind one view with a data adapter per shell. | `apps/web/src/client` |
| 3.2 | One header. One composer: register the rich composer on mobile or retire `ComposerBar`. | `mainShellView.ts`, `SessionViewSlice.ts`, `composerHost.ts` |
| 3.3 | One settings shell: fold `renderAppSettingsPane` and `SettingsPage` into one section list. One GitHub row instead of three. | `settingsPaneView.ts`, `SettingsPage.ts`, `ConnectedAccountsPanel.ts` |
| 3.4 | Merge `AppTeamsProjects.ts` into `TeamsPage.ts` and `ProjectsPage.ts`. Merge `AppEnvironments.ts` into `EnvironmentsPage.ts`. | `components/`, `pages/` |
| 3.5 | Delete: the 12 unmounted AI components, 39 unused `.oa-ide-*` rules, the desktop-kit frame, overlays and messages (keep Swarm telemetry), `SettingsLocalHardwareCard`, `DesktopMcpPanel`, dead countdown code, dead iOS `sidebarLabel` and `notifyBackgroundEvent` (or wire them). | gap analysis §5.2, §5.6, §5.7 |
| 3.6 | Remove monospace from chrome: 27 kit selectors and the `font-mono` classes on non-code text. | gap analysis §4.2 F3 |

**Done when:** `design-lint` shows monospace only on the allow-listed code surfaces. Each of Sidebar, Header, Composer, Settings, Teams, Projects and Environments has one source file. The word total is at or under 15,900.

## Phase 4: Core shell

**Goal:** The three screens in `OA-Device.png` are real: navigation, voice, and the active thread.

| # | Work item | Blueprint |
|---|---|---|
| 4.1 | Sidebar: `+ New` and `<`, flat `○` rows at 32 px, no meta, no groups, no counts, 3-item footer (`Profile`, `Settings`, `Credits $48.72`). | §5.1 |
| 4.2 | `ConnectorTree` navigation on phone and in focus mode. The command palette becomes the same tree with a search row and labels of at most 3 words. | §5.7 |
| 4.3 | Header: `>`, title at 15 px, one `···`. Jobs, subagents, voice and Qwen4 move into the rail or the menu. | §5.3 |
| 4.4 | Composer: one 48 px row, `audio-lines`, "Ask anything", `↑`. Model, folder, permissions, stash and attach behind `···` or as `ValueChip`s inside it. Queue and Steer fold into `↑`. | §5.3, §5.10 |
| 4.5 | Messages: no bubbles, avatars, role labels or badges. Assistant `--oa-ink-body`, user `--oa-ink-primary`, 14/22. Actions behind a hover `···`. Errors are a coral ring and one line. | §5.3 |
| 4.6 | `ExecutionRail`: 1 px rail, `RingGlyph`, 2-word titles, details on click. Subagent and job strips become rail nodes. Remove the mid-dot summary, the mono targets and the shimmer. | §5.3, §5.9 |
| 4.7 | `PresenceOrb`. Empty chat: Orb and composer, at most 5 words. | §5.2 |
| 4.8 | Voice screen: 0 words. Ring at the top left, Orb, `···` and waveform tiles. Presets, thinking level, key and transcript behind `···`. Key entry moves to Settings. | §5.2 |
| 4.9 | Gates and banners: claim (16 words), login, local-only setup (`InlinePair`, one ring, one button), provider banners (ring, 4 words, one button), zero-credits and archived banners (one line). | Playbook §2 |
| 4.10 | Overlays: `/btw`, MRU switcher, Attention Inbox as an inspector, approval and question cards with an amber ring. | §5.4 |
| 4.11 | Focus mode: one shortcut hides both sidebars. | §5.3 |

**Done when:** The 20 key screens match their blueprints at 390 px and 1440 px. Voice shows 0 words. Empty chat shows at most 5. No spinner renders anywhere in the shell. `web-app` words are at or under 6,900.

## Phase 5: Settings and configuration

**Goal:** Every settings surface is flat rows with at most 4 words each, and technical fields are folded away.

| # | Work item | Words now → target |
|---|---|---|
| 5.1 | Section list and headers: titles only. | 108 → 15 |
| 5.2 | Account, credits, model, approvals, about: `InlinePair` rows. | 200 → 60 |
| 5.3 | General, Appearance, Voice, Notifications: label left, control right, hints on focus. | 513 → 147 |
| 5.4 | Providers (Fireworks, Ergo, SubQ, Claude Code, Antigravity, MCP): one row each, the rest in `Advanced`. | 275 → 58 |
| 5.5 | Local models, swarm and tailnet: one row per model, existing `Advanced` fold takes the rest. | 611 → 140 |
| 5.6 | Connected Accounts, runtimes, sessions, apps: ring rail and one input (Theory §3 #4). | 702 → 175 |
| 5.7 | Keybindings: hide command IDs, move descriptions to hints. | 489 → 4 |
| 5.8 | Usage and Credits, Diagnostics, Sovereign Identity. | 350 → 125 |
| 5.9 | Project Settings modal, project and team connectors. | 571 → 190 |
| 5.10 | Team Slack agent (Theory §3 #5). | 416 → 110 |

**Done when:** `ItemDescription` calls drop from 99 to about 10. No settings row shows a protocol name, cipher, env var, flag or URL outside `Advanced`. Settings words are at or under 1,170.

## Phase 6: Graph surfaces and thread views

**Goal:** Relationships are drawn, not tabulated. A thread has views.

| # | Work item | Blueprint |
|---|---|---|
| 6.1 | `SplineGraph` and `InspectorCard`, extracted from `EnvironmentsTopologyMap` (it already has Bezier edges). Radial layout, mode rail, labels on demand, dot grid when pannable, keyboard navigation, a list fallback for screen readers. | §5.4 |
| 6.2 | Environments map on `SplineGraph`. Machines as ring nodes. | §5.4 |
| 6.3 | Teams: Personal at the centre, teams as rings, members as dots. | §5.4 |
| 6.4 | Projects list and workspace: flat rows or the graph, triage as ring rows with an inspector. | §5.1, §5.4 |
| 6.5 | Scope and Capacity as a real tree. | §5.4 |
| 6.6 | Swarm client, inspector, modals and monitor. Protocol names leave the surface. | §5.4 |
| 6.7 | Public project graph in 2D. Qwen4 pane: canvas, mode rail, inspector. | §5.4 |
| 6.8 | Thread views: `ViewDock`, `Structure` (typed rail with branches), `Canvas`, `Changes`, `Files`, `Terminal`. Replaces the 7-button right panel. | §5.9 |
| 6.9 | `SuggestionCard` on the empty chat, sourced and dismissable. | §5.11 |
| 6.10 | Flag-off surfaces (Issues, PR review, Library, Workflows), if D6 says now. | §5.3, §5.4 |

**Done when:** No admin table with more than 4 columns remains outside diffs and logs. Every graph has a keyboard path and a list fallback. Every right-side panel is a view or an inspector.

## Phase 7: Website and public pages

| # | Work item | Blueprint |
|---|---|---|
| 7.1 | Home: the mark, a 4 to 6 word headline, one line, one download row. Features as a radial spline of two-tone statements. At most 180 words. | §5.6 |
| 7.2 | `/pricing` and `/about`: radial two-tone statements, no prose tables. | §5.6 |
| 7.3 | Login and claim pages. | Theory §3 |
| 7.4 | Sarah voice funnel on `PresenceOrb`: 0 words at rest. | §5.2 |
| 7.5 | Public projects on `SplineGraph`. | §5.4 |
| 7.6 | Server page template, docs pages, legal pages, 404: tokens and type. | §1, §2 |
| 7.7 | One source for `index.md` and the home markdown. | — |
| 7.8 | New OG image and landing screenshots, taken from the migrated app. | — |

**Done when:** `website-marketing` words are at or under 1,300. No stale copy. The website uses the same tokens file as the app.

## Phase 8: Gamebuilder, native, outbound, CLI, mark

| # | Work item |
|---|---|
| 8.1 | Gamebuilder on `tokens.limit.css`: delete the private palette, pills, gradients and shadows. HUD as a name and one ring. Drawers as inspectors. No hosting or protocol names. |
| 8.2 | Desktop: menu labels, dialogs, notification bodies under 10 words, errors without PID, GiB or engine names. |
| 8.3 | iOS and Android: permission strings under 10 words, notification copy, push registration or removal. |
| 8.4 | Email: one Darklit template on `htmlShell`. Ring header, no pills, no raw refs. Slack manifest and messages: one sentence, no IDs. |
| 8.5 | CLI: top-level help at one line per command (if D5 says yes). |
| 8.6 | Mark: generate every asset with `scripts/generate-mark.mjs` (favicon, `.icns`, `.ico`, iOS, Android adaptive and monochrome layers, OG). Replace the Android ring-and-dot icon and the diamond `openagents` icon with the power symbol. `OpenAgentsMark` reads the geometry from one module. |

**Done when:** All seven word surfaces are at target. One mark ships everywhere.

## Phase 9: Lock

| # | Work item |
|---|---|
| 9.1 | Turn `design-lint` from report to fail for: drop shadows, hex literals outside the token files, monospace outside the allow-list, font sizes under 12 px, off-scale radii, icon sizes off 14, 16, 20, spinner classes, emoji, more than one badge in a header, two or more mid-dots, "Sign in", retired terms. |
| 9.2 | Set `--max-words 8686` and per-slot budgets to fail. |
| 9.3 | Delete `institute-noir` and every other theme. Only `darklit` remains. Delete the old `--color-*` aliases once nothing reads them. |
| 9.4 | Visual snapshot test for every library story and the 20 key screens,, at 390 px and 1440 px. |
| 9.5 | Accessibility pass: contrast for every ink on every surface, focus order, reduced motion, screen-reader names for every icon-only control and every graph. |
| 9.6 | Rule: a flag-off surface can't turn on until it passes the same gates. |

**Done when:** `pnpm verify` enforces the system. The gap analysis re-run reports no surface under 95%.

---

## 3. Parallel work after phase 3

| Stream | Phases | Owns |
|---|---|---|
| Kit | 1, 2, 9 | `packages/ui/styles`, primitives, the library, lint |
| Shell | 3, 4 | sidebar, header, composer, thread, voice |
| Settings | 5 | all settings surfaces |
| Graph | 6 | `SplineGraph`, Environments, Teams, Projects, Swarm, thread views |
| Public | 7 | website, server templates, OG |
| Periphery | 8 | Gamebuilder, native shells, email, Slack, CLI, mark |

A new rule goes to the Kit stream, not to every stream. Surface streams don't add CSS to the kit. They ask for a primitive.

## 4. Gates

| Gate | Tool | From phase |
|---|---|---|
| Word total can't rise | `pnpm audit:wordiness --max-words N` | 0 |
| Design measures can't rise | `scripts/design-lint.mjs --baseline` | 0 (report), 9 (fail) |
| Every primitive has stories | library registry test | 2 |
| Stories don't change by accident | visual snapshots | 2 |
| Key screens match | screenshot set of 20 screens | 1 |
| Play tests pass | existing `HtmlPlay` tests | always |

## 5. Risks

| Risk | Mitigation |
|---|---|
| The theme flips on three platforms at once. | Ship `darklit` opt-in first. Generate native colours from `Theme.ts`. |
| The first muted ink was about 4.1:1 on `#000000`, under the 4.5:1 that WCAG AA asks for body-size text. `--oa-ink-faint` is about 2.3:1. | Decision D8: `--oa-ink-muted` is `#78787E` (4.8:1), and faint is never used for text a person must read. |
| Removing words removes meaning for new users. | Hints on focus carry the explanation. Accessibility labels are protected. Test the 20 key screens with someone who hasn't seen the product. |
| Icon-only controls hurt discoverability. | Every icon-only control has an `aria-label`, a hint, and a 36 or 44 px target. Navigation keeps words. |
| Graphs are slower to scan than lists for large sets. | Above 12 nodes, the graph offers a list view with a filter. Screen readers always get the list. |
| Flag-off surfaces drift. | Gate 9.6. |
| Parallel streams conflict in `packages/ui`. | One Kit owner. |

## 6. Tracking

Each numbered work item above is one issue. Phases 0 to 3 are 36 items. Phases 4 to 9 are 51. Re-run this audit at the end of phases 3, 6 and 9 and update the scores in the gap analysis.
