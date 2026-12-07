# Reference Interface Study: 13 Concept Videos

**Date:** 2026-12-07
**Status:** Reference. The rules this study produces live in [DESIGN-THEORY.md](DESIGN-THEORY.md) §5, [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md) §3.4, §5.7–5.11 and §6.5, and [COPY-AND-ICON-PLAYBOOK.md](COPY-AND-ICON-PLAYBOOK.md) §2.1.

This document records a frame-by-frame study of 13 short interface concept videos that the owner collected as reference for the Darklit (`v2`) system. It lists what each video shows, the patterns that repeat, and what OpenAgents adopts, adapts or declines.

## How to read this document

- **Method.** Each video was sampled at one frame every 2 seconds (347 frames in total) and read as contact sheets, with full-resolution crops where text was small. None of the videos has narration.
- **Source.** The videos are third-party concept work by an outside designer. They are not OpenAgents designs. We study the ideas. Don't copy the glyph drawings, the portrait, the layouts pixel for pixel, or the product names. The videos and frames are not stored in this repository.
- **Why they matter.** They reach the same limit state as `OA-Device.png` and the deck (black ground, one ring, almost no words) but go further in four areas the `v2` spec doesn't cover yet: navigation, explanation on demand, multiple views of one conversation, and graph-based input.

| # | Video | Length | Format | Subject |
|---|---|---|---|---|
| 1 | `aiui` | 43 s | Desktop 16:9 | Full desktop assistant: tree nav, presence, card stack |
| 2 | `desktopaiui` | 29 s | Desktop 16:9 | Same desktop, nav densities and card stack scrolling |
| 3 | `aiui2` | 171 s | Square | Complete walk through the tree menu and every panel |
| 4 | `aiui-mobile` | 177 s | Phone 9:18 | The same product on a phone |
| 5 | `alignment` | 55 s | Phone | Onboarding expressed as a ring |
| 6 | `assistance` | 42 s | Phone | Create a scheduled agent from one sentence |
| 7 | `discourse` | 49 s | Phone | One news feed in three modalities |
| 8 | `perspectives` | 38 s | Phone | Ranked rows for a topic |
| 9 | `structure` | 33 s | Phone | One data set as Tree, Timeline and Canvas |
| 10 | `suggestions` | 41 s | Phone | Dismissable suggestion cards |
| 11 | `infoarchitecture` | 63 s | Phone | Navigation as named roots with one-word leaves |
| 12 | `xredesign` | 81 s | Desktop 16:9 | A social app rebuilt on the same grammar |
| 13 | `thinkstring` | 77 s | Square | Multi-agent discussion as a graph |

---

## 1. What each video shows

### 1.1 `aiui`, `desktopaiui`, `aiui2`, `aiui-mobile`: one assistant, four framings

These four videos show the same product. Together they define a complete shell.

**Start state.** The screen is black. It holds five things: a pin glyph with `New chat` at the top left, a ring with one greeting line (`Good morning, Oliver.`), a row of ten small glyphs, and a one-row composer with the placeholder `Message` and three icons (camera frame, paperclip, waveform). That is 5 words.

**Voice state.** Tapping the waveform replaces everything with a monochrome portrait. The only chrome is the ring at the top left and two 36 px tiles at the bottom right (`···` and waveform). There are 0 words. This matches DESIGN-SYSTEM §5.2 exactly.

**The ring is the menu.** Tapping the ring grows a text tree out of it, joined by curved 1 px connectors:

```
○  People
   ├ Oliver (me)
   └ Add person ⊕
   Agents
   ├ Model o1
   └ Add agent ⊕
   Chat
   ├ New chat
   ├ Goals
   ├ Guidance ─ Alignment · Suggestions · Connections
   ├ Functions ─ Art Generation · Video Generation · Vision
   ├ Modes ─ Text · Avatars · Perspectives · Timeline · Canvas
   └ Configure ─ Memory · Preferences · Avatar
```

- There are 3 roots and at most 6 children per level. Every label is 1 or 2 words.
- Only one branch is open at a time. Opening a branch slides its siblings down. Closing it slides them back.
- While the tree is open the portrait dims to about 15% brightness. The tree doesn't sit on a panel or a scrim. The content behind it just gets quiet.
- The pointed-at item turns white. Everything else stays grey. On the phone a soft glow follows the finger.

**Explain on demand.** Pointing at any tree item shows a hint at the top right: a glyph in a 36 px rounded tile, the item name, and one grey sentence. Examples: `New chat: You can start another chat window.` `Goals: You can set both immediate and long term goals.` `Vision: Let AI see through your device camera and respond to your environment.` Hints run 4 to 13 words. They appear only for the item in focus and nowhere else on screen.

**Nav densities (desktop).** The same destinations appear in three forms: the text tree, an icon rail with one-word labels, and an icon-only rail. The rail fades to nothing at its top and bottom edges instead of showing a scrollbar.

**Participants.** The bottom left of the desktop lists who is in the conversation: `● You +` with a filled green dot, and `○ Model o1 ⇅` with a coral ring. A person is a filled dot. An agent is a ring. Each row has one small control.

**View dock.** The ten glyphs above the composer open ten views of the current conversation. The active glyph inverts to a white tile. Each glyph is the same one used in the tree and in the hints, so the user learns it once.

**Panels.** Every view opens with the same header: glyph, one word, and `×` on the right.

- **Suggestions.** One lead-in sentence, then a stack of cards. Each card has `×` on the left, a question in white (5 to 8 words), `>` on the right, and two grey lines that preview the answer (10 to 16 words). New cards arrive as a skeleton that fills in.
- **Structure.** The conversation as a vertical rail. Each event is a row: glyph tile on the rail, a grey type word, then the content in white, then `>`. Example: `Prompt  What are my potential career progressions?` Where the assistant offered options, the rail curves into a short branch of sub-nodes: `●` for the chosen option and `○` for the others. A dotted rail segment marks a gap in time. The selected row inverts to white with black text.
- **Canvas.** The same events as cards on a dotted grid, joined by rounded hairline elbows. Long answers are tall cards that fade out at the bottom. The user pans in any direction.
- **Perspectives.** A radial graph: 6 to 8 hairline spokes from a centre, a few with labels. The selected spoke points up and ends in a white dot with a white pill label. Choosing another label rotates the whole graph. An `Add perspectives` search row sits below.

**Card stack (desktop).** On a wide screen the same panels appear as a column of small cards on the right (Chats, Perspectives, Timeline, Vision, Canvas). The column scrolls as one. A `Create tangent` action at the end of the timeline card starts a branch.

**Presence.** The portrait changes expression when the assistant speaks. No text says "Listening" or "Thinking".

### 1.2 Feature shorts: `alignment`, `assistance`, `discourse`, `perspectives`, `structure`, `suggestions`

All six open the same way: one glyph in a rounded tile, then one word, then one centred sentence of 8 to 11 words. Examples: `Generate agents from text, for assistance with any digital task`. `Dynamic interfaces for organising conversation data`. One feature has one glyph, one name and one sentence.

- **`alignment`.** The whole screen is a thin rotating ring, a skip tile, and a two-word switcher at the bottom (`Discovery` `Goals`). The active word is bright and centred. When a phase completes, a green ring wraps the first ring and one label appears (`Self-Identity ✓`). Progress is ring state plus one word.
- **`assistance`.** A list of agents as flat hairline rows: name on the left, a schedule chip (`9am ⌄`, `Weekly ⌄`) and a `Run` chip on the right. The selected row expands in place to one grey line. Creating an agent takes one typed sentence and one `Validate` step. The system then names the agent itself (`Job Search`) and shows `✓ Assessed as viable`. The last row of the list fades out instead of ending at a scrollbar.
- **`discourse`.** One card: a title, a filter chip, a thin-bar waveform, a `Topic:` line, and a three-word switcher (`Text` `Voice` `Avatar`). Switching to Avatar removes the card and leaves a face, the switcher and a skip icon.
- **`perspectives`.** Ranked one-line rows: index, a 1 to 3 word label, `>`, and a right-aligned change value with an arrow (`↑ 217%`). Numbers use tabular figures.
- **`structure`.** The same data in three views, chosen with a three-word switcher (`Canvas` `Tree` `Timeline`). Tree shows inline counts (`Projects 12`). Timeline is a dotted line with one bright dot for now. Canvas sizes circles by weight. The switcher rotates so the active word stays in the centre.
- **`suggestions`.** A stack of cards under a source line (`Based on Alignment`). Each card has a 2 to 3 word title, `×`, and one sentence phrased as an offer. Dismissing a card slides it away and the stack closes up.

### 1.3 `infoarchitecture` and `xredesign`: the grammar applied to a large app

- **Five roots.** A whole social app fits under five named roots (Feed, Activity, Chat, Account, Post), each with 4 to 7 one-word leaves. A red ring marks the root that needs attention.
- **Three nav densities.** The left rail switches between a labelled list, a 4-column icon grid of every destination with one-word captions, and an icon-only rail. Primary destinations are bright. Secondary ones are dim.
- **One filled element.** The whole screen has one filled accent control (`Post`).
- **Focus mode.** Side columns collapse so content runs edge to edge. In the final frame only the icon rail and the composer remain over a full-screen image.
- **Chat without a transcript.** In the chat view the question and the answer each appear as one centred line under an orb. There are no bubbles and no scrollback on that screen.

### 1.4 `thinkstring`: a discussion as a graph

- **A bare line is the input.** The first screen is a wordmark and an underlined placeholder (`Start a discussion`). There is no box. The typed question stays on screen as an underlined line.
- **The system names the topic.** After the user submits `How can we make AI more useful?`, a 2-word pill appears at the top (`AI Usefulness`).
- **Agents fan out from one origin.** Each participant is a white dot at the end of a curved hairline that leaves a single point on the left edge. `⊕ Add agent` adds one. Pointing at an agent shows `⊗` to remove it. Roles are one word (`Philosopher`, `Designer`, `Futurist`).
- **Labels leave when the work starts.** When the discussion runs, the names fade and only dots remain. Arcs grow between the dots as agents respond to each other. Small ring nodes appear on the arcs where an idea forms.
- **Labels return on demand.** Pointing at a dot or an arc node shows a small pill (`Philosopher`, `Idea`).
- **Drill in, then back.** Selecting an agent zooms to that agent's own radial tree of concepts. A `<` chevron returns.
- **The graph writes the text.** Under the tree is an underlined `Add context` line. Tapping tree nodes fills it in (`Truth-Seeking, Societal, Trust`). The user builds the input by selecting nodes instead of typing.
- **A dot grid means space.** The faint dot grid shows that the surface can pan and that position has meaning.
- **One line of output.** The result arrives as one typed sentence in the centre of the screen.

---

## 2. Patterns that repeat across the videos

| # | Pattern | Seen in |
|---|---|---|
| P1 | The brand ring is the menu. A text tree with curved connectors grows from it. | 1, 3, 4, 11 |
| P2 | Navigation has three densities: text tree, icons with labels, icons only. | 1, 2, 12 |
| P3 | Explanation appears only for the item in focus, as glyph tile + name + one sentence. | 1, 3, 4 |
| P4 | One feature has one glyph, one word and one sentence, and the glyph is reused everywhere. | 3–11 |
| P5 | Opening a menu dims the content. It doesn't add a panel or a scrim. | 3, 4 |
| P6 | One conversation has several views (rail, canvas, radial, cards) behind one dock. | 1–4, 9 |
| P7 | A history row reads `[glyph] type content >` and the rail shows branches. | 1–4 |
| P8 | A person is a filled dot. An agent is a ring. | 1, 2, 13 |
| P9 | A list fades out at its edge instead of showing a scrollbar. | 1, 2, 6, 8, 10 |
| P10 | A value with a chevron is the control (`Weekly ⌄`). There is no separate label. | 6, 7, 8, 12 |
| P11 | A word switcher with 2 or 3 words changes mode. The active word is bright. | 5, 7, 9 |
| P12 | Suggestions are cards with a title, one sentence, a source and `×`. | 1, 3, 4, 10, 12 |
| P13 | The system names things (agents, topics) so the user doesn't have to. | 6, 13 |
| P14 | One inverted (white) element marks the selection on a screen. | 3, 4, 12 |
| P15 | Labels fade while work runs and return when pointed at. | 13 |
| P16 | Selecting nodes in a graph composes text input. | 13 |
| P17 | Nested rings show phases completing. | 5 |
| P18 | Focus mode removes side chrome and leaves the rail and the composer. | 12 |
| P19 | New content arrives as a skeleton that fills in, not as a spinner. | 3, 4 |
| P20 | A dotted line marks a gap in time. A dot grid marks a pannable surface. | 3, 4, 9, 13 |

---

## 3. What OpenAgents does with each pattern

**Adopt** means the pattern becomes a rule in the `v2` documents. **Adapt** means we take the idea and change the form. **Decline** means it conflicts with a `v2` rule or an owner rule.

| Pattern | Decision | Rule in OpenAgents |
|---|---|---|
| P1 Ring is the menu | Adopt | The Ring at the top left opens the connector tree on phone and in focus mode. DESIGN-SYSTEM §5.7. |
| P2 Three densities | Adopt | Tree, rail with labels, rail. One destination list drives all three. §5.7. |
| P3 Hint on focus | Adopt | `HintTriad`: glyph tile, name, at most 12 words. It replaces persistent descriptions in settings and menus. §5.8. |
| P4 One glyph per feature | Adopt | Each product noun gets one glyph, used in nav, dock, panel header, history rows and hints. §3.4. |
| P5 Dim, don't cover | Adopt | Open menus and the tree dim content to 15% with no scrim colour. §4.2. |
| P6 Several views, one dock | Adopt | A thread has four views: Thread, Structure, Canvas, Changes. §5.9. |
| P7 Typed history rows | Adopt | `ExecutionRail` rows gain a type word and a branch form. §5.9. |
| P8 Dot is a person, ring is an agent | Adopt | Extends the Ring grammar. `RingGlyph` gains a `person` state. §3.2. |
| P9 Edge fade | Adopt | Scroll areas mask their last 24 px. Scrollbars show only while scrolling. §4.1. |
| P10 Value chip | Adapt | Monochrome only: hairline, value, chevron. The references tint chips orange, blue and green. We don't, because §2.4 allows semantic colour only on rings, dots and icon strokes. |
| P11 Word switcher | Adapt | Allowed for 2 or 3 modes of one surface. It must not become a global Chat/Code mode switch, which is an owner rule. §5.10. |
| P12 Suggestion cards | Adapt | Title at most 8 words, body at most 16, always dismissable, always sourced. No lead-in sentence. §5.11. |
| P13 System names things | Adopt | Threads, agents, projects and routines get a generated 1 to 3 word name. Never ask for a name before work can start. Playbook §2.1. |
| P14 One inverted element | Adopt | At most one ink-filled element per view: the primary action or the selection, not both. §2.4. |
| P15 Labels on demand | Adapt | Graphs with more than 7 nodes hide labels while running. Lists and nav keep labels. §5.4. |
| P16 Graph composes input | Adapt | Selecting graph nodes adds context chips to the composer. §5.4. |
| P17 Nested rings | Adopt | Multi-phase progress is concentric rings, one per finished phase, at most 3. §3.2. |
| P18 Focus mode | Adopt | One shortcut hides both sidebars. The Ring and the composer stay. §5.3. |
| P19 Skeleton fill | Adopt | Cards arrive as a `--oa-surface-2` block that fades to content in 220 ms. §4.2. |
| P20 Dotted means gap or space | Adopt | Dotted rail segment for elapsed time. Dot grid for pannable canvases only. §5.9. |
| Photoreal avatar as presence | Decline | Presence stays the abstract Orb (Axiom 5). We keep the behaviour: it brightens when it speaks and dims when a menu is open. |
| Lead-in sentences in panels | Decline | `Here are some suggested prompts based on your current goals:` is 10 words that the header already says. |
| Inline counts in nav | Decline in nav | §5.1 keeps counts out of the sidebar. Counts are allowed in the Structure tree view of data, in faint tabular figures. |
| Coloured selection in graphs | Decline | `thinkstring` marks selected nodes amber. We mark selection with `--oa-ink-primary` against `--oa-ink-faint`. |
| Second wordmark typeface | Decline | Inter only. |

---

## 4. Measurements taken from the frames

These are estimates from 720 px and 1280 px frames. Treat them as starting points for the tokens in [tokens.limit.css](tokens.limit.css).

| Element | Observed | Token or rule |
|---|---|---|
| Tree row pitch | 22 px, 13 px text | `--oa-tree-row: 22px` |
| Tree indent per level | 20 px | `--oa-tree-indent: 20px` |
| Connector | 1 px, about 30% white, 8 px corner radius | `--oa-tree-line`, `--oa-tree-elbow: 8px` |
| Glyph tile | 36 px square, 10 px radius, hairline, 16 px glyph | `--oa-tile: 36px` |
| Hint text block | 150 px wide, 3 lines at most | `max-width: 20ch` |
| View dock tile | 32 px on a 44 px pitch on phone | `--oa-dock-tile: 32px` |
| Content dim under menu | about 15% | `--oa-dim: 0.15` |
| Edge fade | last 24 to 32 px | `--oa-fade: 24px` |
| Card | 12 px radius, `#141418`-like fill, no border | matches `--oa-radius-card`, `--oa-surface-2` |
| History row | 44 px high, 8 px gap | touch target rule in §3.1 |
| Dot grid | 1 px dots on a 24 px pitch, about 8% white | `--oa-grid-dot`, `--oa-grid-pitch: 24px` |
| Words on screen | 0 (voice), 5 (start), 12 to 20 (tree open with hint) | Playbook screen budgets |

---

## 5. Word counts: reference versus current OpenAgents

| Moment | Reference | OpenAgents today | Source |
|---|---|---|---|
| Empty chat | 5 words | 2 words plus sidebar (about 40) | Gap analysis §4 |
| Voice | 0 words | 5 badges, 2 selects, a heading and a 13-word subtitle | Gap analysis §4.6 |
| Full navigation open | 12 words | 30+ command labels, 5 sidebar groups | Gap analysis §4.2 |
| Create an agent | 1 sentence typed, 2 taps | 8 model selects and 3 long placeholders in Project Settings | Gap analysis §5 |
| Explain a setting | 4 to 13 words, on focus | 12 to 23 words, always visible, on every row | Gap analysis §5 |

See [2026-12-07-GAP-ANALYSIS.md](2026-12-07-GAP-ANALYSIS.md) for the full audit.
