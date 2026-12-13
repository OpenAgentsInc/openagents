# OpenAgents Component Library

**Date:** 2026-12-07
**Status:** Decision and specification. The library isn't built yet. It is phase 2 of the [transition roadmap](2026-12-07-TRANSITION-ROADMAP.md).
**Companion:** [DESIGN-BIBLE.md](DESIGN-BIBLE.md) holds the rules. This document holds the tool, the catalog, and the specification of every component.

## 1. Decision: build our own library, not Storybook

**We extend the existing in-repo showcase into a full component library. We don't adopt Storybook.**

### 1.1 What exists today

- `packages/ui/src/showcase/` holds five pages (3,970 lines): `UiShowcase`, `UiComposerPage`, `UiDesktopKitPage`, `UiSidebarShowcase`, `UiMultiplayerRoomShowcase`.
- The web app routes to them (`SettingsAndOverlaysSlice.ts:33-36,360-371`), so they run inside the real shell with the real theme code.
- Two test files already drive them: `apps/web/src/tests/UiDesignSystem.test.ts` and `DesktopKitUi.play.test.ts`, using `HtmlPlay`, `HtmlLocator` and `ssr` from `effect/ui/html/testing`.
- Every primitive is either a function `(h, options) => node` (for example `Badge`) or an `Html.component` with a typed props schema, model and messages (for example `UiShowcase`).

The gaps: one page mixes about 40 components, there is no page per component, no control panel, no state matrix, no written spec beside the example, no visual snapshot, and no public URL.

### 1.2 Comparison

| Criterion | Storybook | Our own library |
|---|---|---|
| Renders our components | No renderer exists for `effect/ui`. The HTML renderer accepts a DOM node, so each story needs a wrapper that starts an Effect runtime and mounts the component. | Native. Stories are `effect/ui` views. |
| Controls | Generated from React props or written by hand as `argTypes`. Our `Schema` props and option interfaces don't map across. | Generated from `Schema` for components. A small control spec for function primitives. |
| Interaction tests | Its own `play` functions and test runner. We would keep two harnesses. | `HtmlPlay`, which we already use. |
| Theme, tokens, fonts | Loaded a second time in a preview frame. The frame can drift from the app. | The app's own theme code and CSS. What the library shows is what ships. |
| Dependencies | A second toolchain beside ours, with its own manager UI, builder and addon versions to keep current. | None new. Vite and Vitest are already here. |
| The library's own look | Storybook's chrome. It can be themed, not rebuilt. | Built from our primitives on `#000000`. The library is the first product surface that is 100% compliant, and a test of the system. |
| Docs beside examples | MDX docs pages. Good. | Markdown spec blocks rendered by our `Markdown` primitive. |
| Accessibility checks, viewport and theme switches | Mature addons. This is Storybook's real advantage. | We build three small things: a viewport frame, a theme switch, and an axe run in tests. |
| Visual regression | Through a paid service or a separate runner. | A headless screenshot per story, compared in CI. We already capture screens headlessly. |
| Agents writing stories | A separate format to learn. | The same view code agents already write. |
| Cost to start | Low for a React project. High here, because of the adapter. | About one week on top of the existing showcase. |

**Why this is firm.** The usual reason to pick Storybook is that it already understands your component model. It doesn't understand ours. We would pay for an adapter, a second runtime and a second test harness to get a shell we would then want to restyle. The showcase, the routes and the play tests already exist.

**What would change the decision.** If the kit moved to a framework Storybook supports natively, or if outside contributors needed a familiar tool more than we need fidelity, revisit it.

*Note: this comparison rests on general knowledge of Storybook's HTML and web-component renderers and wasn't checked against its current release. The decisive facts are in our repository: the component model, the existing showcase, and the existing test harness.*

### 1.3 What we take from Storybook

- **One story file per component**, beside the component, with named stories.
- **Args and controls**: every story is a function of args, and a panel edits them live.
- **A state matrix**: every variant, size and state on one page.
- **Docs with the example**: the spec renders above the stories.
- **A static build** published at a public URL.
- **Stories are tests**: each story renders in CI, runs its play function, and has a snapshot.

## 2. Architecture

### 2.1 Layout

```
packages/ui/src/
  RingGlyph.ts
  RingGlyph.stories.ts        one per component
  library/
    story.ts                  defineStories, control types
    registry.ts               collects *.stories.ts (import.meta.glob)
    LibraryShell.ts           tree nav, canvas, controls, spec
    Controls.ts               panel generated from args
    Canvas.ts                 theme, viewport, ground, grid, reduced motion
    pages/                    foundations: color, type, radii, motion, icons, copy
apps/web/src/client/          route /library and /library/:group/:component/:story
docs/design/                  the rules the pages cite
```

### 2.2 Story format

A sketch of the intended API. Final names are settled when it's built.

```ts
// packages/ui/src/RingGlyph.stories.ts
import { defineStories, control } from "./library/story.ts"
import { RingGlyph } from "./RingGlyph.ts"

export default defineStories({
  group: "Primitives",
  title: "RingGlyph",
  spec: "DESIGN-SYSTEM.md#32-the-universal-ring-component-ringglyph-",
  status: "stable",
  args: {
    state: control.select(["idle", "working", "active", "semantic", "person", "phase"], "idle"),
    tone: control.select(["ok", "alert", "info", "warn"], "ok"),
    size: control.select([10, 12, 14], 10)
  },
  render: (h, args) => RingGlyph(h, args),
  stories: {
    Idle: {},
    Working: { args: { state: "working" } },
    Connected: { args: { state: "semantic", tone: "ok" } },
    Matrix: { matrix: { state: "*", size: "*" } }
  },
  budget: { words: 0 },
  play: (play) => play.expectAccessibleName("Working")
})
```

- `args` drives the control panel. For an `Html.component`, pass its props `Schema` and the controls are derived.
- `matrix` renders every combination of the listed args in a grid.
- `budget.words` is checked against the rendered text. A story that exceeds its slot budget fails.
- `spec` links to the rule. The library renders that section above the stories.
- `status` is `draft`, `stable` or `deprecated`.

### 2.3 The library shell

The shell follows the design system it documents.

- **Left:** a `ConnectorTree` of groups and components. The Ring at the top left toggles it.
- **Center:** the canvas on `#000000`. One story at a time, or the matrix.
- **Right:** an `InspectorCard` with controls, the tokens the component reads, and its word count.
- **Top right:** `ValueChip`s for viewport (`390`, `768`, `1440`), ground (`void`, `surface-0`, `surface-1`), and reduced motion.
- **Below the canvas:** the spec section, then do and don't pairs.
- **Words at rest:** the component name and nothing else.

### 2.4 Routes and publishing

- In the app: `/library`, behind the same route check the showcase uses today.
- Static: a Vite build of the library entry, published at `openagents.com/library`. It ships no private data. Stories use fixtures.
- Deep links: `/library/primitives/ring-glyph/working?viewport=390`.

### 2.5 Tests

| Check | How | Fails when |
|---|---|---|
| Every exported component has stories | Registry test compares `src/index.ts` exports with the registry | A component ships without a story |
| Every story renders | `ssr` each story | A story throws |
| Interaction | `HtmlPlay` on stories with `play` | Behavior breaks |
| Word budget | Count rendered text per story | A story exceeds its slot budget |
| Design lint | Computed styles per story: no drop shadow, radius on scale, font size at least 12 px, Inter on non-code | A component leaves the system |
| Visual | Headless screenshot per story, compared with the baseline | Pixels change without an approved update |
| Accessibility | An axe run per story, plus name checks on icon-only controls | A violation appears |

### 2.6 Rules for adding a component

1. Check the catalog in §3. Extend an existing component before adding one.
2. Write the spec entry in §4 first: purpose, anatomy, states, tokens, words.
3. Write the stories: default, every state, the matrix, 390 px.
4. No CSS outside `packages/ui/styles`. No hex values. Tokens only.
5. A surface team asks the Kit owner for a primitive. It doesn't add one locally.

## 3. Catalog

Status: **new** (doesn't exist), **rework** (exists, fails `v2`), **ok** (minor token changes only), **delete**.

### 3.1 Foundations (library pages, not components)

| Page | Shows |
|---|---|
| Color | Surface ladder, hairlines, ink ladder, semantic hues, contrast ratios |
| Type | The 7 steps, two-tone pair, tabular numbers, mono boundary |
| Space and radius | 4 px grid, the 5 radii |
| Motion | The curve, the 3 durations, dim, skeleton fill, reduced motion |
| Icons | All glyphs at 14, 16, 20; the feature glyph vocabulary |
| Ring | Every `RingGlyph` state and where it's used |
| Copy | Slot budgets with bad and good pairs, screen budgets |
| Blueprints | The 11 screen blueprints as live frames |

### 3.2 Primitives

| Component | Status | Replaces or note |
|---|---|---|
| `RingGlyph` | new | `LoadingIndicator`, `LoadingDots`, `CircularProgress`, `StatusDot`, row avatars |
| `InlinePair` | new | title plus description stacks |
| `GlyphTile` | new | icon buttons in docks and hints |
| `ValueChip` | new | labeled selects whose value explains itself |
| `WordSwitcher` | new | 2 or 3 mode tabs on one surface |
| `HintTriad` | new | `ItemDescription`, long tooltips |
| `PanelHeader` | new | ad hoc panel titles |
| `EdgeFade` | new | hard scroll clips (a `ScrollArea` option) |
| `Row` (flat `Item`) | rework | bordered `Item` |
| `Advanced` | new | always-open technical fields (built on `Collapsible`) |
| `Button`, `ButtonLink`, `CopyButton` | rework | remove semantic fills; 36 px default |
| `Badge` | rework | no fill by default; one per header |
| `Alert`, `ErrorBanner` | rework | ring plus one line |
| `Input`, `Textarea`, `TagInput` | ok | focus border, 13 px |
| `Select`, `SelectControl`, `Menu`, `ContextMenu`, `Popover` | rework | no shadow, 8 px items |
| `Checkbox`, `RadioGroup`, `Switch`, `Slider`, `SegmentedControl` | ok | radius, thumb shadows, curve |
| `Tabs` | rework | 1 px tick, no mono count pill |
| `Dialog`, `AlertDialog`, `Drawer` | rework | no shadow; dim, don't cover |
| `Tooltip` | rework | `--oa-surface-2`; one line |
| `Toast`, `UndoToast` | rework | no shadow; fix transparent background |
| `Card`, `Surface` | rework | no elevation variants |
| `InspectorCard` | new | the 260 px Layer-1 card |
| `EmptyMessage` | rework | `○` plus 2 words plus `+` |
| `Avatar`, `AvatarGroup` | rework | profile only; rows use `RingGlyph` |
| `Kbd`, `CodeBlock`, `Markdown`, `RedactedText`, `TextLink`, `Image`, `FileDrop`, `ScrollArea`, `Transition`, `Collapsible` | ok | tokens |
| `DatePicker`, `DateRangePicker` | ok | no shadow |
| `ShimmerText` | delete | the Ring shows work |
| `Icon` | rework | stroke 1.5, sizes, 5 new glyphs |
| `OpenAgentsMark` | ok | the power symbol; geometry from [MARK.md](MARK.md) |

### 3.3 Patterns

| Component | Status | Blueprint |
|---|---|---|
| `Sidebar` | rework | §5.1 |
| `ConnectorTree` | new | §5.7 |
| `ThreadHeader` | rework | §5.3 |
| `Message` | rework | §5.3 |
| `ExecutionRail` | new (from `ActivityGroup`) | §5.3, §5.9 |
| `Composer` | rework | §5.3 |
| `PresenceOrb` | new (from `VoiceStageOrb`) | §5.2 |
| `ViewDock` | new | §5.9 |
| `SuggestionCard` | new | §5.11 |
| `SplineGraph` | new (from `EnvironmentsTopologyMap`) | §5.4 |
| `SettingsSection` | rework | §5.5 |
| `ApprovalCard`, `QuestionCard` | rework | §5.4 |
| `CommandPalette` | rework | §5.7 |
| `DiffView`, `FileEditor`, `PreviewPane`, `GitActionsBar` | rework | code surfaces: mono allowed in content, not chrome |
| `ModelPicker` | rework | `ValueChip` plus a menu |
| `KeybindingsEditor` | rework | hints on focus |
| `ThemePicker` | rework | swatches and names only |

### 3.4 Screens

The library also holds full-screen frames with fixture data, at 390 px and 1440 px: Sidebar open, Voice, Empty chat, Active thread, Structure view, Canvas view, Settings, Connected Accounts, Environments graph, Teams graph, Swarm, Project triage, Login, Claim credits, Home, Pricing. These are the 20 key screens the roadmap gates on (some have two states).

## 4. Component specifications

Each entry gives the purpose, anatomy, states, tokens, word budget and rules. Values come from [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md). An entry here is the acceptance test for the component's stories.

### 4.1 `RingGlyph`
- **Purpose:** Show an agent, a thread, a step or a state. The one status primitive.
- **Anatomy:** A circle, 10 px (12 or 14 on request), 1.25 px stroke.
- **States:** `idle` (hollow, `--oa-ink-faint`). `working` (270° arc, `--oa-ink-primary`, 1.1 s linear rotation). `active` (solid dot or bright ring). `semantic` (hollow, stroke `--oa-sem-ok`, `-alert`, `-info` or `-warn`). `person` (8 px filled dot). `phase` (up to 3 concentric rings). `mark` (the brand ring).
- **Rules:** Never filled with a semantic color. Reduced motion: `working` stops rotating and brightens its top arc. Each state also differs in shape, so color is never the only signal. Carries an accessible name (`Working`, `Connected`).
- **Words:** 0.

### 4.2 `InlinePair`
- **Purpose:** State a thing and its value on one line.
- **Anatomy:** Primary text in `--oa-ink-primary` at weight 450, then muted text in `--oa-ink-muted`. One line. Truncates the muted part first.
- **Rules:** At most one separator. Numbers use `tabular-nums`. Never wraps to a second line. If it needs to, the muted part is a hint.
- **Words:** primary at most 3, muted at most 6.

### 4.3 `Row`
- **Purpose:** One item in a list or one setting.
- **Anatomy:** Optional `RingGlyph` or 16 px icon. An `InlinePair` or a label. One interactive control or one ghost action on the right. A 1 px `--oa-hairline-subtle` line between rows.
- **States:** rest, hover (`--oa-surface-1` wash, 8 px radius), focus (hairline-strong), selected (label in `--oa-ink-primary`), disabled.
- **Sizes:** 32 px in navigation, 44 px in settings and on touch. Settings/row sections cap at `max-width: 640px`.
- **Rules:** No border, no fill at rest, no description. Explanation is a `HintTriad`. At most one control on the right; more actions go in `···`. Never stretch a label on the far left edge of a wide pane with static info stranded on the far right edge — keep label and value close together (via `pair: InlinePair`, or inside a compact container `≤ ~480 px`).
- **Fold:** A row with `expanded` opens a fold under it. The label side is the button, with a chevron that turns when open.
- **Words:** at most 4.

### 4.4 `GlyphTile`
- **Anatomy:** 36 px square, 8 px radius, 1 px `--oa-hairline`, 16 px glyph. 44 px hit area on coarse pointers.
- **States:** rest (`--oa-ink-body`), hover (`--oa-ink-primary`), active (inverted: `--oa-ink-primary` fill, `--oa-ink-inverse` glyph), disabled.
- **Rules:** Icon only, with an `aria-label` and a hint. The active tile is the view's one inverted element.

### 4.5 `HintTriad`
- **Anatomy:** `GlyphTile`, name in `--oa-ink-primary`, one sentence in `--oa-ink-muted`, 12 px, at most 20 characters wide per line and 3 lines.
- **Behavior:** Appears after 300 ms hover, on keyboard focus, or on long press. Fades in 140 ms. One at a time. Also exposed as `aria-describedby`.
- **Words:** name at most 2, sentence at most 12.

### 4.6 `ValueChip`
- **Anatomy:** Value text, then a 12 px chevron. 24 px high, 8 px radius, 1 px hairline, 13 px text.
- **Rules:** No label and no color. Opens a menu. Use it when the value names itself (`Opus`, `main`, `Weekly`). Otherwise use a labeled `Row`.
- **Words:** at most 2.

### 4.7 `WordSwitcher`
- **Anatomy:** 2 or 3 words in a row, 20 px apart. Active `--oa-ink-primary`, others `--oa-ink-muted`.
- **Rules:** For modes of one surface only. Never a global mode switch. Uses `role="tablist"`.
- **Words:** 1 each.

### 4.8 `Button`
- **Variants:** `primary` (inverted, at most one per view), `neutral` (hairline, `--oa-ink-primary` text), `ghost` (no border), `danger` (ghost with coral text, only inside a confirm).
- **Sizes:** 28, 32, 36 px. Icon buttons default to 36. Radius 8.
- **States:** rest, hover, press (`scale(.98)`, no bounce), focus (hairline-strong), disabled, busy (a `RingGlyph` replaces the icon and the label stays).
- **Words:** at most 3. A verb, or a verb and a noun.

### 4.9 `Badge`
- **Anatomy:** 12 px text in `--oa-ink-body`, 1 px hairline, 8 px radius, no fill.
- **Rules:** One per header at most. Never for status: use `RingGlyph`. Never colored. Counts use `tabular-nums`.
- **Words:** at most 2.

### 4.10 `Alert`
- **Anatomy:** A semantic `RingGlyph`, one line in `--oa-ink-body`, optionally one ghost button. No box and no fill.
- **Words:** at most 10. One sentence.

### 4.11 `Input` and `Textarea`
- **Anatomy:** `--oa-surface-1`, 1 px hairline, 8 px radius, 13 px text, 32 or 36 px high.
- **States:** rest, focus (hairline-strong), invalid (coral ring at the right and a line of at most 10 words below), disabled.
- **Rules:** The placeholder is an example, not an instruction. The label sits to the left in a `Row` or above in a sheet.
- **Words:** placeholder at most 5, label at most 3.

### 4.12 `Menu`, `Select`, `Popover`
- **Anatomy:** `--oa-surface-1`, 1 px hairline, 12 px radius, no shadow. Items 32 px with 8 px radius.
- **Behavior:** Opening dims the content behind to 15%. Closes on escape, outside press and selection.
- **Rules:** At most 7 items before grouping. Item labels at most 3 words. Destructive items are last, in coral text.

### 4.13 `Dialog`, `Drawer`, sheet
- **Anatomy:** `--oa-surface-1`, hairline, 12 px radius, no shadow, no blur. A `PanelHeader` with a title of at most 3 words and `×`.
- **Behavior:** Dims the content behind. Enters in 220 ms. Focus is trapped and returns to the trigger.
- **Rules:** No description under the title. At most 3 fields before `Advanced`. One primary button.

### 4.14 `Tooltip`
- **Anatomy:** `--oa-surface-2`, hairline, 8 px radius, 12 px text.
- **Rules:** One line, at most 5 words, plus an optional `Kbd`. For anything longer, use `HintTriad`.

### 4.15 `Toast`
- **Anatomy:** `--oa-surface-1`, hairline, 12 px radius, a `RingGlyph`, one line, optionally one ghost action (`Undo`).
- **Words:** at most 8. No exclamation marks.

### 4.16 `Tabs`
- **Anatomy:** Words in a row, 12.5 to 13 px. The active tab is `--oa-ink-primary` with a 1 px tick. No count pills.
- **Rules:** At most 5 tabs. More than 5 means the surface needs the connector tree or a `ViewDock`.

### 4.17 `InspectorCard`
- **Anatomy:** 260 px wide, `--oa-surface-1`, hairline, 12 px radius, 16 px padding. `○ Name`, a divider, at most 4 bullets of at most 5 words, one summary line of at most 12 words, one full-width state button.
- **Behavior:** Layer 1. Appears on selection, never by default.
- **Words:** at most 35.

### 4.18 `EmptyMessage`
- **Anatomy:** An idle `RingGlyph`, 2 words (`No threads`), and a `+` if something can be created.
- **Rules:** No description, no illustration, no second sentence.

### 4.19 `Sidebar`
- **Anatomy:** Top row `+ New` and `<`. A flat list of `Row`s with a `RingGlyph` and a title. Footer: `Profile`, `Settings`, `Credits` with a tabular amount.
- **Rules:** No timestamps, groups, counts, badges or dividers. The running state is the ring's `working` arc. Width 260 px. Edge fade at the bottom.

### 4.20 `ConnectorTree`
- **Anatomy:** See DESIGN-SYSTEM §5.7. Row 22 px, indent 20 px, 1 px connector with an 8 px elbow.
- **States:** rest (`--oa-ink-muted`), focus (`--oa-ink-primary`), open branch, disabled.
- **Behavior:** One branch open at a time. Siblings slide in 220 ms. Arrow keys move, right opens, left closes. `role="tree"`.
- **Words:** 1 or 2 per label.

### 4.21 `Message`
- **Anatomy:** Text only, 14/22. User in `--oa-ink-primary`. Assistant in `--oa-ink-body`. 24 px between turns.
- **Rules:** No bubble, avatar, role label or timestamp. Actions (copy, retry, fork) appear in a hover `···`. In shared threads the author name sits inline in `--oa-ink-muted` before the text.

### 4.22 `ExecutionRail`
- **Anatomy:** A 1 px `--oa-hairline` vertical rail. Each step: a `RingGlyph` on the rail and a 2-word title. Typed rows in the Structure view add a `GlyphTile`, a type word and one line of content.
- **States per step:** pending (`idle`), running (`working`), done (`idle` in `--oa-ink-muted`), failed (coral ring), waiting on the user (amber ring).
- **Forms:** linear, branch (sub-nodes `●` chosen and `○` not chosen), gap (dotted segment).
- **Behavior:** A step expands in place to show tool output, diffs or logs. Mono is allowed inside the expansion only.
- **Words:** 2 per step title.

### 4.23 `Composer`
- **Anatomy:** One row, 48 px, `--oa-surface-1`, hairline, 18 px radius. Left: `audio-lines`. Center: text, placeholder "Ask anything". Right: `↑`, which becomes `■` while a turn runs.
- **Rules:** Model, folder, permissions and attachments live behind one `···` or as `ValueChip`s inside it. Grows to at most 8 lines. No shadow.
- **Words:** 2.

### 4.24 `PresenceOrb`
- **Anatomy:** A liquid obsidian form in `#000000` space, 160 to 240 px. No icon inside, no caption.
- **States:** idle (slow breathing), listening (responds to input level), thinking (inward motion), speaking (responds to output level), muted (still, dim).
- **Rules:** State is motion only. Reduced motion: a still brushed ring whose brightness carries the state. Dims to 15% when a menu opens. Announces state changes to screen readers.
- **Words:** 0.

### 4.25 `ViewDock` and `PanelHeader`
- **Dock:** At most 6 `GlyphTile`s, 8 px apart. The active tile is inverted.
- **Header:** Glyph, one word, `×`.

### 4.26 `SuggestionCard`
- **Anatomy:** `×`, a title of at most 8 words, `>`, one line of at most 16 words. `--oa-surface-1`, 12 px radius, no border.
- **Rules:** Dismissable and sourced. At most 4 visible. Arrives as a skeleton.

### 4.27 `SplineGraph`
- **Anatomy:** A `#000000` canvas, an optional `#0D0D0F` halo, a central Ring, 1 px Bezier splines, and `RingGlyph` nodes with labels at 12 to 13 px.
- **Behavior:** Select a node to open an `InspectorCard`. Above 7 nodes, labels hide while work runs and show on focus. A dot grid appears only when the canvas pans. Above 12 nodes, offer a list with a filter field. With `fitWidth`, the map fits that width (320px and up) and never pans sideways.
- **Accessibility:** Arrow keys move between connected nodes. The same data is exposed as a list for screen readers.
- **Rules:** Selection by luminance, not color. No glow, no 3D.

### 4.28 `SettingsSection`
- **Anatomy:** A title at `--text-heading`, then `Row`s. An `Advanced` fold at the end when needed.
- **Rules:** No subtitle. No card around the section. Technical fields (URLs, env vars, ciphers, protocol names, limits) go in `Advanced`.
- **Spacing:** Every group has a title. 32 px above it, 12 px below it.
- **Row actions:** The row's one primary action is a ghost text button. Rare or destructive actions go in the row's `···` menu. Text actions, menus and switches end on one right edge.
- **Row folds:** When several rows each have their own technical fields, each row opens its own `SettingsFold`. Don't repeat an `Advanced` line under every row.
- **Failures:** A failed row shows a coral ring and one muted reason in plain words, with a `Retry` action. The raw message stays in the row's fold.

### 4.29 Code surfaces: `CodeBlock`, `DiffView`, `FileEditor`
- **Rules:** Mono at 12.5/20 inside the content. Chrome around it (tabs, toolbars, counters) is Inter. Diff additions and removals use a 2 px semantic bar at the left and tabular `+N −N` counts, not filled rows or badges. `#000000` or `--oa-surface-0` ground, 8 px radius, hairline.

### 4.30 `DataflowGraph`
- **Anatomy:** A `#000000` canvas with deterministic left-to-right layered MIMO units (`--oa-surface-1`, 8 px radius, 1 px hairline), optional nested composite containers (`--oa-surface-0`, 12 px radius), edge-mounted typed pins (radius 4.5 px), `RingGlyph` states, and cubic Bezier conduits + feedback arcs.
- **Behavior:** Select any unit or container to dim unrelated paths to 15% and open a Layer-1 `DataflowGraphInspector` (`InspectorCard` <= 35 words + closed `Details` fold). Conduits light only from dereferenceable receipts or live positive `flowRate` ("no receipt, no light"); flow animation stops when `flowRate <= 0` or under `prefers-reduced-motion: reduce`.
- **Accessibility:** Arrow keys traverse connected and neighboring units (`dataflowGraphKey`); `Graph | List` toggle with search filter above 12 units; screen-reader outline mirrors every unit and link.
- **Rules:** Clean-room Unit-inspired grammar (zero `@_unit/unit` dependency). Pure deterministic layout (no physics). Tokens only, no shadows, no glows.

## 5. Build order

| Step | Deliverable |
|---|---|
| 1 | `library/story.ts`, registry, shell with tree, canvas and theme switch. Port `UiShowcase` into per-component stories. |
| 2 | Controls panel, matrix, viewport and ground switches. |
| 3 | Foundations pages. |
| 4 | New primitives with stories as they land (roadmap phase 2). |
| 5 | Tests: registry coverage, `ssr`, word budget, design lint. |
| 6 | Visual snapshots and the axe run. |
| 7 | Static build and the public URL. |
| 8 | Pattern and screen stories (roadmap phases 4 to 6). |
