# OpenAgents Design Theory — UI in the Limit

> **Thesis:** Traditional software UI is a cockpit of forms, cards, and explanatory paragraphs built for humans executing every step manually. As agent intelligence approaches abundance, the interface converges to a **quiet obsidian instrument**: pure void, living presence, hairline geometry, `Inter` typography, and symbols that replace prose.

- **Visual Canon:** `OA-Device.png` (3-screen mobile instrument: Sidebar, Presence Orb, Active Thread) and `OpenAgents-Deck.pdf` (Slides 1–8: Machined Ring mark, Obsidian surfaces, Two-Tone inline typography, Radial Bezier Graph, On-Demand Inspector Card).
- **Typographic Base:** `Inter` Variable (`300–600`) across Desktop, Web, Mobile, and Website. Monospace strictly for code, diffs, and terminal output. Numbers use `Inter` with `tabular-nums`.
- **Quantitative Floor:** Coupled directly to [docs/audits/2026-12-07-ui-wordiness-audit.md](../audits/2026-12-07-ui-wordiness-audit.md) (`pnpm audit:wordiness` — target ≥ 50% visible word cut: `17,372 → ≤ 8,686`).

---

## 1. What UI Converges To in the Limit

When an agent can read your repo, open PRs, configure integrations, and run across devices, **chrome stops being a manual**. Every extra card border, status badge, and 25-word subtitle is friction left over from pre-agentic SaaS.

In the asymptotic limit ($I_{\text{agent}} \to \infty$), an interface retains only **four irreducible jobs**:

| Job | Old SaaS Pattern (Wordy) | Limit-State Pattern (Icon-Centric) |
|---|---|---|
| **1. Orient** | Multi-column sidebars, nested folders, counts, timestamps, group headers | `+ New`, `<` / `>`, flat list of `○` + 2-word names |
| **2. Sense Presence** | Welcome banners, starter-credit paragraphs, "Ready to help" cards | Pure `#000000` void + kinetic liquid-chrome **Orb** + ring trigger (`0` words) |
| **3. Observe Work** | Expanding JSON tool cards, stacked pills, walls of status prose | Bubble-free `Inter` stream + `1px` hairline vertical rail (`◠ Coding..` → `○ Running..`) |
| **4. Steer & Inspect** | Dense settings forms, 6-badge headers, 20-word placeholders | 3-element composer pill (`waveform`, `Ask anything`, `↑`) + on-demand `···` inspector card (`≤ 25` words) |

**The Conservation Law of Pixels:**
$$\text{Clarity} \propto \frac{\text{Signal (Glyphs + Content)}}{\text{Chrome (Boxes + Badges + Prose)}}$$
Adding a helper sentence below a heading almost always *lowers* clarity. Removing the sentence and letting a `14px` hairline icon or luminance contrast carry the meaning *raises* it.

---

## 2. The Seven Axioms (Extracted from `OA-Device.png` & `OpenAgents-Deck.pdf`)

### Axiom 1 — Void Is the Primary Material (`#000000`)
- **Reference:** Every slide of `OpenAgents-Deck.pdf` (Slides 1–8) and the outer frame of `OA-Device.png`.
- **Rule:** True OLED `#000000` is the resting ground. 60–85% of an idle or marketing viewport should be calm black space.
- **Depth without noise:** Never stack grey boxes inside grey boxes. Separate layers with a **1–3% luminance step** (`#000000 → #09090B → #101013`) and a **1px specular hairline** (`rgba(255,255,255,0.08)`, slightly brighter along the top edge like anodized obsidian glass). Zero drop shadows.

### Axiom 2 — The Ring (`○`) Is the Universal Agent Primitive
- **Reference:** The machined brushed-metal torus mark (Deck Slides 1, 2, 5, 6, 8), every sidebar row in `OA-Device.png`, every graph node on Slide 4, and the section kickers on Slides 5–6.
- **Rule:** One geometric glyph — a `10–14px` hollow circle (`1.25px` stroke) — unifies agents, threads, timeline steps, and graph nodes:
  - `○` (dim hairline `--oa-ink-faint`, `#48484D`): idle thread / ready agent / pending step.
  - `◠` (bright `#F5F5F7`, rotating open arc): active execution (`Coding..`, `Running..`, `Thinking..`).
  - `●` (soft filled node): active selection or terminal branch point (Slide 4).
  - **Colored `1.25px` ring stroke** (emerald `#4ADE80`, coral `#F06458`, ice-blue `#7AA2C4`): semantic domain or status — replacing filled colored pill badges across the entire product.

### Axiom 3 — Icons and Topology Replace Chrome Prose
- **Reference:** `OA-Device.png` left/center/right screens + Deck Slide 4 & 5–6 spline trees.
- **Rule:** Never write a sentence when a `1.25px` hairline icon or a `1px` connector conveys the exact state:
  - Navigation: `<`, `>`, `+`, `···`
  - Input: `waveform` (voice), `↑` (send)
  - Utility: `○` (Profile), `sliders` (Settings), `credit/gauge` (Credits — *v1.0 USD credits only; replaces the legacy `Wallet` label in `OA-Device.png`*)
  - Relationships: `1px` vertical rails for sequential steps (`OA-Device.png` right); `1px` Bezier splines for branching agents/dependencies (Deck Slides 4–6).
- **Hard test:** If a chrome label needs more than **3 words** (action) or **4 words** (heading), the hierarchy is broken — split it, replace it with an icon, or move detail behind `···`.

### Axiom 4 — Two-Tone `Inter` (Luminance *Is* Hierarchy)
- **Reference:** `OpenAgents-Deck.pdf` Slides 5 & 6 (`Bitcoin's applied AI Lab` in bright white + `based in Austin, Texas` in muted grey on **one single line**), and Slide 3 (`New conversation` muted above `Would you like to learn about what I can do?` bright).
- **Rule:** `Inter` Variable (`300–600`) is the base typeface everywhere. Instead of bold `18px` headings stacked over `12px` multi-sentence grey descriptions, pair a **bright lead phrase (`#F5F5F7`)** with a **muted inline qualifier (`#78787E`)** on a single calm line.
- **Monospace discipline:** Monospace appears *only* in code blocks, diffs, and terminal output. Numeric values (`$48.72`, `12/50`, `42ms`) use `Inter` with `tabular-nums`. Never use monospace for general UI prose or marketing.

### Axiom 5 — Kinetic Presence Over Text Status
- **Reference:** `OA-Device.png` center screen & Deck Slide 3.
- **Rule:** Idle, listening, and speaking states belong to the **liquid chrome/obsidian Orb** floating in `#000000` void — **zero words on screen**. The orb breathes when idle, ripples on voice input, and tightens while thinking. Users shouldn't read `"Listening for microphone input..."` when motion tells them in 50ms.

### Axiom 6 — Two-Layer Progressive Disclosure (Surface vs. Depth)
- **Reference:** Deck Slide 4 (`Marketplace Dashboard`: sparse radial canvas on the left/center; single restrained `Payroll Agent` card on the right only when inspected).
- **Rule:** Every screen has strictly **two layers**:
  - **Layer 0 (Default Canvas):** Quiet, monochrome, icon-centric. Zero paragraphs, zero inline forms, zero badge parades.
  - **Layer 1 (On-Demand Inspector / Drawer):** Opens only on click or `···`. Even Layer 1 is austere — hairline border, `○ Title`, ≤ 4 crisp fragments (≤ 5 words each), 1 concise action button (`✓ Added`, `Connect`, `Save`).

### Axiom 7 — Spatial Graphs Over Admin Tables
- **Reference:** Deck Slide 4 (radial search/dependency graph) and Slides 5–6 (central OpenAgents Ring branching via smooth Bezier hairlines into 6 clean single-line statements).
- **Rule:** Multi-repo projects, subagent swarms, connected runtimes, and pricing/feature breakdowns should read as **clean hairline trees or spatial nodes** — never dense 4-column enterprise tables stuffed with 40-word paragraphs.

---

## 3. Applying the Theory to Our 5 Worst Offenders

Mapping the 5 screens captured in [2026-12-07-ui-wordiness-audit.md](../audits/2026-12-07-ui-wordiness-audit.md) directly to the Limit State:

| Offending Panel | Current Reality | Limit-State Collapse | Word Cut |
|---|---|---|---|
| **1. Website `/pricing`** (`AgentReadyData.ts`) | 263w across 4-column prose table + 4 multi-line bullets + stale launch dates | Deck Slide 5 layout: central Ring branching via hairline Bezier curves into 3 single-line two-tone tiers (`Local` `$0 · BYOK` · `Cloud` `USD credits` · `Teams` `Shared workspaces`) | `263w → ~55w` (**−79%**) |
| **2. App Settings** (`settingsPaneView.ts`) | 478w; every row has a mandatory subtitle + hex theme essay + 5× repeated 20w local-model credit disclaimers | Flat hairline rows (`OA-Device.png` style): icon + 1–2 word title on left, value/control on right (`Credits` `$48.72`, `Model` `Inkling · $0`, `Theme` swatch dots). Zero mandatory subtitles. | `478w → ~110w` (**−77%**) |
| **3. Claim Credits Gate** (`authAndHomeViews.ts`) | 39w nested-parenthetical legal wall + 6w CTA + 5w refresh button | Centered mark + `$100 starter credits` + muted 1-line `Connect GitHub · 12/50 left · 30d` + single button `Connect GitHub` + quiet `Skip` link | `64w → 16w` (**−75%**) |
| **4. Connected Accounts** (`ConnectedAccountsPanel.ts`) | 374w; 19w header subtitle + 3 stacked badges + 27w provider essays | Left rail of `○` provider icons + 1-word names (`OpenAgents`, `GitHub`, `Claude`, `OpenAI`, `Google`). Right pane: `$48.72` or single `API key` input + `Connect`. Zero essays. | `374w → ~95w` (**−75%**) |
| **5. Team Slack Agent** (`TeamSlackAgentPanel.ts`) | 360w; 36w hero paragraph, crypto specs in headings (`AES-256-GCM`), truncated dropdowns | Slide 4 inspector aesthetic: `○ @OpenAgents` + status dot + 2 compact icon actions (`Manifest`, `Tokens`) + quiet 3-field connect sheet. Technical specs hidden behind `···`. | `360w → ~90w` (**−75%**) |

---

## 4. Relationship to Prior Theme Specs

OpenAgents previously drafted [Institute Noir](../web/2026-11-27-institute-noir-theme-spec.md) (`Commit Mono` everywhere, `0px` sharp grid boxes). This Design Theory evolves Institute Noir into OpenAgents' **canonical Limit-State System** (`v2`):

- **Kept:** True `#000000` obsidian ground, monochrome restraint, hairline `1px` borders, zero blue brand chrome, emerald/semantic restraint, critically damped (`bounce: 0`) motion.
- **Upgraded:**
  - `Commit Mono` everywhere → **`Inter` Variable as the base UI typeface** (monospace strictly for code/diffs/terminal/numbers).
  - `0px` rigid boxed grids → **sculptural obsidian planes with subtle radii** (`8px` controls, `12px` inspectors, `18–20px` composer pill, `9999px` rings/orbs) matching `OA-Device.png` and `OpenAgents-Deck.pdf`.
  - Boxed text-heavy sections → **icon-centric chrome, Ring glyphs (`○`/`◠`), hairline rails/splines, and the Presence Orb**.
  - Mandatory subtitles → **two-tone inline typography & progressive disclosure (`···`)**.

For exact tokens, typography scale, icon grammar, component contracts, and CSS implementation, see [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md), [COPY-AND-ICON-PLAYBOOK.md](COPY-AND-ICON-PLAYBOOK.md), and [tokens.limit.css](tokens.limit.css).


---

## 5. Extensions from the Reference Interface Study

A frame-by-frame study of 13 concept videos ([REFERENCE-INTERFACE-STUDY.md](REFERENCE-INTERFACE-STUDY.md)) confirms the seven axioms and adds five corollaries. Each corollary extends an axiom. None replaces one.

> **The mark is not the Ring.** The deck shows a torus as brand imagery. The OpenAgents mark is the power symbol, unchanged, specified in [MARK.md](MARK.md). The Ring is the in-product glyph for agents, threads and state. Where a blueprint puts "the Ring" at the top left as a menu trigger, draw the mark there.

### Corollary 8: Navigation grows from the Ring (extends Axiom 2)
- **Observation:** In the references, the brand ring is the menu. A text tree with curved `1px` connectors grows out of it. The same destinations also appear as an icon rail with labels and as icons only.
- **Rule:** One destination list drives three densities: connector tree, labelled rail, icon rail. A level holds at most 6 items. A label is 1 or 2 words. One branch is open at a time.
- **Anti-pattern:** A second navigation system (a command list with 30 long labels, a tab bar, a settings sidebar) that names the same places differently.

### Corollary 9: Explain on focus, never by default (extends Axiom 6)
- **Observation:** The references explain every item, but only the one being pointed at: glyph tile, name, one sentence.
- **Rule:** Explanation is Layer 1. It appears on hover, keyboard focus or long press, as a `HintTriad` of at most 12 words. A surface never shows two hints at once.
- **Anti-pattern:** A description under every row. 99 `ItemDescription` calls exist today.

### Corollary 10: One feature, one glyph, one word, one sentence (extends Axiom 3)
- **Observation:** Each feature in the references has a single glyph, a one-word name and a sentence of 8 to 11 words. The glyph is the same in the menu, the dock, the panel header, the history row and the hint.
- **Rule:** Every product noun gets exactly one glyph and one name, registered in DESIGN-SYSTEM §3.4. If a feature can't be described in 12 words, it's two features.
- **Anti-pattern:** "External Delegates — Claude Code (Agent SDK)".

### Corollary 11: One conversation, several views (extends Axiom 7)
- **Observation:** The references show the same conversation as a stream, a branching rail, a canvas of linked cards and a radial graph, behind one row of glyphs.
- **Rule:** A thread has views, not side panels. The view dock switches the whole content area. A view has a one-word name and the same header: glyph, word, close.
- **Anti-pattern:** Seven labelled buttons in a right sidebar, each opening a different pane.

### Corollary 12: Focus dims the rest (extends Axiom 1)
- **Observation:** When a menu opens in the references, the content behind it drops to about 15% brightness. No panel or coloured scrim appears. When agents work, their labels fade and return on hover.
- **Rule:** Emphasis comes from dimming what isn't in focus, not from adding surfaces, borders or colour. At most one element on a view is inverted (ink fill).
- **Anti-pattern:** A modal with a drop shadow and a blur over a grey scrim.

### What we decline
The references use a photoreal face for presence, tinted control chips, and coloured graph selection. OpenAgents keeps the abstract Orb (Axiom 5), monochrome chips, and luminance for selection (§2.4).
