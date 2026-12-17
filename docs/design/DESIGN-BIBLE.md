# OpenAgents Design Bible

**System:** Darklit (`v2`): Psionic Sans on `#000000`
**Date:** 2026-12-07
**Applies to:** Web, Desktop, iOS, Android, `openagents.com`, Gamebuilder, email, Slack, push, CLI help, and `@openagentsinc/ui`.

This is the one document to read before you design or build any OpenAgents surface. It states every rule once, in order, and links to the document that holds the exact values. If two documents disagree, this order decides: `DESIGN-SYSTEM.md` for values, this bible for rules, `DESIGN-THEORY.md` for reasons.

| Document | Holds |
|---|---|
| **DESIGN-BIBLE.md** (this) | Every rule, in one place |
| [DESIGN-THEORY.md](DESIGN-THEORY.md) | Why: 7 axioms and 5 corollaries |
| [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md) | Exact tokens, scales, blueprints, contracts |
| [COPY-AND-ICON-PLAYBOOK.md](COPY-AND-ICON-PLAYBOOK.md) | Word budgets and review rules |
| [COMPONENT-LIBRARY.md](COMPONENT-LIBRARY.md) | The library tool, catalog and component specs |
| [tokens.limit.css](tokens.limit.css) | Reference CSS |
| [MARK.md](MARK.md) | The power symbol: exact geometry, generator, usage |
| [REFERENCE-INTERFACE-STUDY.md](REFERENCE-INTERFACE-STUDY.md) | Study of 13 concept videos |
| [2026-12-07-GAP-ANALYSIS.md](2026-12-07-GAP-ANALYSIS.md) | Where the product is today |
| [2026-12-07-TRANSITION-ROADMAP.md](2026-12-07-TRANSITION-ROADMAP.md) | How we get there |

---

## Part 1: The idea

**The interface in the limit is a black void, one ring, and almost no words.**

An agent does the work. The interface has three jobs: let the person say what they want, show that work is happening, and show the result. Everything else is depth that appears when asked for.

Three tests apply to anything on screen:

1. **The deletion test.** Remove it for 5 seconds. If the screen still works, it stays removed.
2. **The glyph test.** Can a ring, an icon or position say this instead of words?
3. **The depth test.** Does a person need this now, or only when they look for it? If the second, it goes behind `···`, `Advanced` or a hint.

## Part 2: The twelve principles

| # | Principle | In practice |
|---|---|---|
| 1 | **Void is the material.** | The ground is `#000000`. Don't fill it. No boxes inside boxes. |
| 2 | **The Ring is the primitive.** | `○` is an agent, a thread, a step, a node. `◠` is working. `●` is a person or the current item. |
| 3 | **Icons and topology replace prose.** | A rail, a spline or a glyph says what a sentence would. |
| 4 | **Two tones of Psionic Sans.** | Bright for the thing, gray for its value. Luminance is the hierarchy. |
| 5 | **Presence is motion.** | The Orb moves when the agent listens, thinks or speaks. No text says so. |
| 6 | **Two layers.** | Layer 0 is what you need now. Layer 1 is one action away. |
| 7 | **Draw relationships.** | Teams, machines, projects and swarms are graphs, not tables. |
| 8 | **Navigation grows from the Ring.** | One destination list, three densities. |
| 9 | **Explain on focus.** | Help appears for the item you point at, in at most 12 words. |
| 10 | **One feature, one glyph, one word.** | And one sentence. Registered once, used everywhere. |
| 11 | **One conversation, several views.** | Stream, structure, canvas, changes. |
| 12 | **Focus dims the rest.** | Emphasis by lowering everything else, never by adding a surface. |

Reasons and evidence: [DESIGN-THEORY.md](DESIGN-THEORY.md).

## Part 3: Foundations

Exact values: [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md) §1 to §4.

### 3.1 Color

| Role | Token | Value |
|---|---|---|
| Ground | `--oa-void` | `#000000` |
| Sidebar, panels | `--oa-surface-0` | `#09090B` |
| Cards, composer, menus | `--oa-surface-1` | `#0E0E11` |
| Hover, skeleton, tooltip | `--oa-surface-2` | `#141418` |
| Pressed | `--oa-surface-3` | `#1C1C21` |
| Divider between rows | `--oa-hairline-subtle` | white 5% |
| Border | `--oa-hairline` | white 8% |
| Focus, strong border | `--oa-hairline-strong` | white 16% |
| Titles, user text, active | `--oa-ink-primary` | `#F5F5F7` |
| Body, assistant text | `--oa-ink-body` | `#A1A1A6` |
| Values, hints | `--oa-ink-muted` | `#78787E` |
| Idle rings, disabled | `--oa-ink-faint` | `#48484D` |
| Done, connected | `--oa-sem-ok` | `#4ADE80` |
| Error, destructive | `--oa-sem-alert` | `#F06458` |
| Subagent, info | `--oa-sem-info` | `#7AA2C4` |
| Waiting, low credits | `--oa-sem-warn` | `#F59E0B` |

The theme is named **Darklit**. It is the only theme. There is no light mode.

**Rules**
- Color appears only as a ring stroke, a 6 px dot, or an icon stroke. Never as a fill, a pill, a button, a link or a background.
- One inverted element per view: `--oa-ink-primary` fill with `--oa-ink-inverse` text.
- No drop shadows. No glows. No gradients, except the Orb and the specular rim.
- No blue chrome. Links are `--oa-ink-primary` with a hairline underline.
- Every color in code is a token. No hex values outside the token files.
- Contrast: text a person must read uses primary or body ink. Muted ink is for values and hints at 12 px and above. Muted ink is `#78787E`, 4.8:1 on `#000000`, which passes WCAG AA (decision D8). Faint ink is never used for text a person must read. It is for decoration, idle rings and disabled states.

### 3.2 Type

- **Psionic Sans** (`PsionicSans-Variable.woff2`) is the only interface typeface, with `"kern" 1`.
- **Psionic Mono** (`PsionicMono-Variable.woff2`) appears only inside code blocks, diffs, terminals and raw values a person copies. Never on labels, tabs, counters, badges or headings.
- **Numbers** use Psionic Sans with `tabular-nums`.

| Step | Size / line | Weight | Use |
|---|---|---|---|
| `--text-display` | 32 / 38 | 500 | Website hero |
| `--text-title` | 20 / 26 | 500 | Page title |
| `--text-heading` | 15 / 21 | 500 | Thread title, section title |
| `--text-body` | 14 / 22 | 400 | Messages, statements |
| `--text-ui` | 13 / 18 | 400–450 | Controls, rows, navigation |
| `--text-micro` | 12 / 16 | 400 | Hints, meta |
| `--text-code` | 12.5 / 20 | 400 | Code |

**Rules**
- Nothing is smaller than 12 px.
- No uppercase labels. No letter-spaced eyebrows. No bold above 500.
- Hierarchy comes from ink, not size. A screen uses at most 3 type steps.

### 3.3 Space, shape, motion

- **Grid:** 4 px. Outer margins 24 px on phone, 32 to 48 px on desktop.
- **Radii:** 0 (rails, dividers), 8 (controls, rows, tiles), 12 (cards, menus, sheets), 18 to 20 (composer), 9999 (rings, Orb). 24 for the device frame only.
- **Borders:** 1 px hairlines. A surface has a border or a fill difference, not both, unless it floats.
- **Targets:** 36 px on desktop, 44 px on touch, whatever the glyph size.
- **Motion:** `cubic-bezier(0.22, 1, 0.36, 1)`. 140 ms for hover and fades. 220 ms for panels, trees and dimming. 1100 ms for one ring rotation. No bounce, no spring, no shimmer.
- **Dim, don't cover:** an open menu lowers the content behind it to 15%.
- **Skeleton fill:** new content arrives as a `--oa-surface-2` block that fades in. No spinners.
- **Edge fade:** scroll areas fade their last 24 px.
- **No page bounce:** the page itself never scrolls or rubber-bands. A fixed full-height container scrolls instead, so the browser background never shows.
- **Reduced motion:** every animation has a still form that carries the same state.

### 3.4 Icons

- Outline only. 1.5 stroke on a 24 viewBox, round caps and joins. 14, 16 or 20 px.
- No emoji. No filled icons. No text characters standing in for icons.
- Every product noun has one glyph, listed in DESIGN-SYSTEM §3.4.
- Icon-only controls always carry an `aria-label` and a hint.

### 3.5 The Ring grammar

| Glyph | Meaning |
|---|---|
| `○` dim | Idle thread, ready agent, pending step |
| `◠` bright, rotating | Working |
| `○` bright or `●` | Current, selected |
| `○` green | Done, connected |
| `○` coral | Failed, needs attention now |
| `○` amber | Waiting on you, paused, low |
| `○` ice blue | Subagent, branch |
| `●` small | A person |
| `◎` nested | Phases completed |

A ring replaces every spinner, status pill, status badge, colored dot and row avatar.

## Part 4: Words

Budgets and examples: [COPY-AND-ICON-PLAYBOOK.md](COPY-AND-ICON-PLAYBOOK.md).

### 4.1 Voice

- OpenAgents the product says "we". An agent says "I".
- Plain, active, present tense. Address the person as "you".
- No exclamation marks. No "please". No "successfully". No "simply".
- "Log in" and "Log out". Never "Sign in".
- Amounts are US dollars: `$48.72`. Product UI doesn't say Wallet, sats, Bitcoin or Lightning.

### 4.2 Budgets

| Slot | Words |
|---|---:|
| Button | ≤ 3 |
| Navigation label | ≤ 2 |
| Panel header | 1 |
| Heading | ≤ 4 |
| Label, tab, badge | ≤ 4 |
| Value chip | ≤ 2 |
| Placeholder (an example) | ≤ 5 |
| Tooltip | ≤ 5 |
| Status, alert, toast | ≤ 10, one sentence |
| Hint on focus | ≤ 12 |
| Feature sentence | ≤ 12 |
| Suggestion title / body | ≤ 8 / ≤ 16 |
| Marketing block | ≤ 16 |
| Description at rest | 0 |

### 4.3 Never on the surface

- A description under a heading or a row.
- Two sentences in one piece of chrome.
- A parenthetical of 5 or more words.
- Two or more mid-dots in one line.
- More than one badge in a header.
- **Screen-wide split rows (`Label ...................... Value`)** that strand a label on the far left edge of a wide pane and push its value/info across an empty void to the far right edge. Compact label-left / value-right rows are fine when they stay close together (e.g. a narrow inspector or compact column); on wider surfaces, pair them directly beside each other with `InlinePair` or constrain the layout to a balanced `max-width: 640px` column / multi-column grid.
- Internals: protocol names, ciphers, environment variables, flags, IDs, hashes, engine names, hosting names, file paths.
- Step numbers in headings ("Step 2 —").
- A second name for a place that already has one.

### 4.4 The system names things

Threads, agents, projects and routines get a generated name of 1 to 3 words. Never ask for a name before work starts.

## Part 5: Screens

Full blueprints: [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md) §5.

| Screen | At rest it shows | Words |
|---|---|---:|
| **Sidebar** | `+ New`, `<`, a flat list of `○` titles, a 3-item footer | titles only |
| **Voice** | The Ring, the Orb, two tiles | 0 |
| **Empty chat** | The Orb and the composer | ≤ 5 |
| **Thread** | `>` and a title, bubble-free text, a 1 px rail of rings with 2-word steps, the composer | content |
| **Composer** | One 48 px row: waveform, "Ask anything", `↑` | 2 |
| **Navigation open** | A connector tree from the mark, content dimmed. The mark opens navigation on phone and in focus mode only (decision D2). | ≤ 20 |
| **Thread views** | A dock of glyph tiles: Thread, Structure, Canvas, Changes, Files, Terminal | 0 |
| **Graph** | A central Ring, splines, ring nodes. An inspector on selection. | node names |
| **Inspector** | `○ Name`, ≤ 4 bullets, one line, one button | ≤ 35 |
| **Settings** | A title and flat rows: label left, control right. `Advanced` at the end. | ≤ 4 per row |
| **Website hero** | The mark, a 4 to 6 word headline, one line, one download row | ≤ 25 |
| **Empty state** | `○`, 2 words, `+` | 2 |
| **Error** | A coral ring and one line | ≤ 10 |

### 5.1 Layer 0 and Layer 1

| Layer 0 (always) | Layer 1 (on demand) |
|---|---|
| The thing's name | Its ID, path, hash, version |
| Its state, as a ring | The log, the reason, the timing |
| The one action | Every other action, in `···` |
| The value | How it's computed |
| The switch | Technical fields, in `Advanced` |
| — | Explanation, as a hint on focus |

### 5.2 Patterns to use

- **Status:** a ring. Never a pill.
- **Progress:** the working arc, or nested rings for phases. Never a percentage bar in chrome.
- **A list:** flat rows with hairlines, constrained to a balanced readable measure (`max-width: 640px` centered or balanced multi-column grid). Never a grid of cards and never full-width 1100 px rows stranding labels on one side of the screen and info/controls on the other.
- **A label and its value:** keep them visually close — either adjacent via a two-tone `InlinePair` (`primary` `#F5F5F7` beside `muted` `#78787E`), or label-left / value-right inside a tight column/card (`≤ ~480 px`). Never stretch label-left / info-right across a full desktop pane.
- **A relationship:** a graph. Never a table with more than 4 columns.
- **A choice of mode on one surface:** a word switcher. Never a global mode.
- **A value you can change:** a value chip. Never a label plus a select when the value explains itself.
- **A form:** a sheet with at most 3 fields, then `Advanced`. Never an inline form on Layer 0.
- **Help:** a hint on focus. Never a subtitle.
- **A suggestion:** a dismissable, sourced card. Never an unprompted banner.
- **An overlay:** dim the rest. Never a shadow, a blur or a scrim color.

## Part 6: Components

The catalog and every component's specification are in [COMPONENT-LIBRARY.md](COMPONENT-LIBRARY.md) §3 and §4. The live library runs at `/library` once phase 2 of the roadmap lands.

**Rules for components**
- Use a kit component. If it doesn't fit, extend it in the kit. Don't build a local copy.
- No CSS outside `packages/ui/styles`. Tokens only.
- Every component has stories for each state,, at 390 px and 1440 px.
- A component's stories must pass its word budget.

## Part 7: Accessibility

- **Names:** every icon-only control, ring and graph node has an accessible name. Screen-reader text is protected from word cuts.
- **Color is never the only signal.** Ring states differ in shape or motion as well as hue.
- **Keyboard:** everything works from the keyboard. Trees use arrow keys. Graphs move along edges. Focus is visible as a strong hairline.
- **Hints** are exposed with `aria-describedby`, so removing visible descriptions removes nothing for assistive technology.
- **Graphs and canvases** expose the same data as a list.
- **Presence** announces state changes ("Listening", "Speaking") to screen readers even though the screen shows no words.
- **Motion:** reduced motion is honoured everywhere.
- **Targets:** 44 px on touch.
- **Contrast:** 4.5:1 for text a person must read.

## Part 8: Platforms

| Platform | Rules beyond the shared renderer |
|---|---|
| **Web** | `theme-color` `#000000`. The website and the app share one token file. |
| **Desktop** | Window background `#000000`. Frameless titlebar on macOS and Windows. Linux keeps the native titlebar (decision D4). Native menus and dialogs follow the word budgets. Notification bodies under 10 words. |
| **iOS** | Launch screen `#000000`. Status bar follows the theme. Permission strings under 10 words. Native controls only where the system requires them. |
| **Android** | Status and navigation bars `#000000`. Adaptive icon with a monochrome layer. |
| **Email** | One Darklit template. The mark, one line, one button. No pills, no raw references. |
| **Slack and push** | One sentence. No IDs. A push body under 10 words. |
| **Gamebuilder** | The same tokens. The HUD is a name and one ring. |
| **CLI** | Top-level help is one line per command. Word budgets apply to top-level help only, not to subcommand help (decision D5). |

Native color values are generated from `packages/ui/src/Theme.ts`. They are never typed by hand.

**Flag-off surfaces.** A surface behind a feature flag is redesigned when the flag turns on. The flag can't turn on before the surface passes this bible (decision D6).

Decisions D2, D4, D5, D6 and D8 are recorded in [gap analysis §8](2026-12-07-GAP-ANALYSIS.md): decided 2026-12-07 (coordinator, owner may revise).

## Part 9: The mark

The OpenAgents mark is the **power symbol**: a ring open at the top with a vertical bar through the gap. It is unchanged from the mark that already ships (owner decision, 2026-12-07). It isn't a plain circle, and the Ring glyph is never used as the logo.

- Exact geometry and usage rules: [MARK.md](MARK.md).
- Every asset is generated by `node scripts/generate-mark.mjs`. Don't draw or trace the mark by hand.
- The Ring (`○`) is the in-product state glyph. The power symbol is the brand. They are different shapes with different jobs.

## Part 10: Review checklist

Before you merge a change to any surface:

- [ ] Ground is `#000000` and nothing is boxed inside a box.
- [ ] The page doesn't bounce. Only the inner container scrolls.
- [ ] No drop shadow, glow, gradient or filled color.
- [ ] Psionic Sans everywhere except code content (`Psionic Mono`).
- [ ] Nothing under 12 px. No uppercase labels.
- [ ] Radii are 0, 8, 12, 18 to 20 or 9999.
- [ ] State is a ring. No spinner, pill or status badge.
- [ ] Every slot is within its word budget. No description at rest.
- [ ] No screen-wide label-left / info-right chasms (keep label and value close together — `InlinePair`, tight column/card, or balanced `max-width: 640px` measure).
- [ ] No internals on the surface.
- [ ] Secondary actions are behind `···`. Technical fields are in `Advanced`.
- [ ] At most one badge, one mid-dot, one inverted element.
- [ ] Icon-only controls have a name and a hint. Targets are 36 or 44 px.
- [ ] It works from the keyboard and with reduced motion.
- [ ] It's built from kit components, with stories.
- [ ] `pnpm audit:wordiness` didn't go up.

## Part 11: Governance

- **Changing a rule.** Change it here and in the document that holds its value, in the same commit. Say why in `DESIGN-THEORY.md` if it's a principle.
- **Adding a product noun.** Add its glyph and name to DESIGN-SYSTEM §3.4 first.
- **Adding a component.** Follow COMPONENT-LIBRARY §2.6.
- **Owner.** One person or agent owns `packages/ui` and these documents. Surface teams ask for changes. They don't fork.
- **Gates.** The word ceiling and the design lint run in `pnpm verify`. They only move down.
- **Audit.** Re-run the gap analysis at the end of roadmap phases 3, 6 and 9.
