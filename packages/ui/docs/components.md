# Components & Word Budgets

`@openagentsinc/ui` replaces noisy dashboard boxes, stacked title-plus-subtitle cards, and colored status pills with a compact set of Effect v4 (`Html.H<Msg>`) primitives governed by mechanical word budgets (`packages/ui/src/WordBudget.ts`).

## Word Budget Rules

Every primitive enforces concise, high-signal copy during test runs (`NODE_ENV=test` / `VITEST`) and via `pnpm audit:wordiness:check`:

| Surface / Slot | Maximum Words | Enforcement & Copy Rule |
| --- | --- | --- |
| `Button` label | `<= 3` words | Sentence case (`"Log in"`, `"Create token"`, `"Add $10.00"`). One primary button per view. |
| `Heading` / `Row.label` / `Tab` | `<= 4` words | Sentence case, zero ALL-CAPS, zero `■` square bullets. |
| `Placeholder` | `<= 5` words | Short example or object (`"Filter workflows..."`). |
| `InlinePair.primary` / `muted` | `<= 3`w / `<= 6`w | Single-line `Thing · Value`; `< 2` mid-dots per string; `muted` truncates first. |
| `WordSwitcher` option | `1` word (`2`–`3` items) | Local view switch (`"Text"` / `"Voice"`), built on roving ARIA `Tabs`. |
| `Advanced.label` | `1` word | Defaults to `"Advanced"`; hides technical URLs, env vars, and protocol knobs at rest. |
| `InspectorCard` total | `<= 35` words | `name <= 3w`, up to `4` bullets of `<= 5w` each, `summary <= 12w`, `action <= 3w`. |
| `Row` rest description | `0` words | Rows have zero rest descriptions; attach a hover/focus `RowHint` (`<= 12w`) via `hint`. |

All billing and usage copy displays USD credits only (for example `"$10.00"` or `"$24.50 remaining"`).

## Core Structural Primitives

### `RingGlyph`
The universal status indicator (`size: 10 | 12 | 14`) replacing spinners, colored dots, and badge fills:
- `state`: `"idle" | "working" | "active" | "semantic" | "person" | "phase" | "mark"`
- `tone` (when `state: "semantic"`): `"ok" | "alert" | "info" | "warn"` (stroke hue only, never filled)
- `phases` (when `state: "phase"`): `1 | 2 | 3` concentric progress rings

### `InlinePair`, `Row`, and `RowList`
`InlinePair` states an entity and its value on a single line. `Row` combines an optional `RingGlyph` (or `16px` `Icon`), `label` or `pair`, at most one right-aligned `control`, and an optional `hint` (`aria-describedby` `HintTriad` revealed after `300ms` hover or keyboard focus). `RowList` groups rows with accessible `role="list"` and `1px` hairlines.

```ts
import type { Html } from "effect/ui/html"
import { Button, InlinePair, Row, RowList } from "@openagentsinc/ui"

export type EndpointMsg =
  | { readonly _tag: "SelectEndpoint"; readonly id: string }
  | { readonly _tag: "RotateKey"; readonly id: string }

export const renderEndpointRows = (h: Html.H<EndpointMsg>) =>
  RowList(h, {
    label: "Configured endpoints",
    dividers: true,
    children: [
      Row(h, {
        key: "ep-prod",
        size: "settings",
        ring: { state: "semantic", tone: "ok" },
        pair: {
          primary: "Cloud gateway",
          separator: "·",
          muted: "Active · $10.00 credit"
        },
        hint: {
          id: "hint-ep-prod",
          sentence: "Routes inference calls through OpenAgents Cloud over HTTPS."
        },
        onSelect: { _tag: "SelectEndpoint", id: "ep-prod" },
        control: Button(h, {
          label: "Rotate key",
          look: "neutral",
          size: "sm",
          onClick: { _tag: "RotateKey", id: "ep-prod" }
        })
      }),
      Row(h, {
        key: "ep-pair",
        size: "settings",
        ring: { state: "phase", phases: 2 },
        label: "Paired workstation",
        control: InlinePair(h, { primary: "LAN", muted: "2.1 ms" })
      })
    ]
  })
```

### `InspectorCard` and `Advanced`
`InspectorCard` renders a `260px` Layer-1 detail card for a selected graph node, workflow run, or queue worker. Technical configuration fields stay tucked behind `Advanced`.

```ts
import type { Html } from "effect/ui/html"
import { Advanced, CodeBlock, InspectorCard, SciFiFrame, WordSwitcher } from "@openagentsinc/ui"

export type NodePaneMsg =
  | { readonly _tag: "SetMode"; readonly mode: "logs" | "trace" }
  | { readonly _tag: "ToggleAdvanced"; readonly open: boolean }
  | { readonly _tag: "RetryStep" }

export interface NodePaneState {
  readonly mode: "logs" | "trace"
  readonly advancedOpen: boolean
}

export const renderNodeInspector = (h: Html.H<NodePaneMsg>, state: NodePaneState) =>
  h.div.style({ position: "relative" }).children(
    SciFiFrame(h, { variant: "corners", testId: "inspector-frame" }),
    InspectorCard(h, {
      name: "Verify invoice",
      ring: { state: "semantic", tone: "warn" },
      bullets: [
        "Attempt 2 of 3",
        "Duration 184 ms",
        "Queue billing",
        "Amount $10.00"
      ],
      summary: "Awaiting signed webhook token before settling invoice charge.",
      action: {
        label: "Retry step",
        onPress: { _tag: "RetryStep" }
      }
    }),
    WordSwitcher(h, {
      label: "Diagnostic view",
      value: state.mode,
      words: [
        { value: "logs", word: "Logs" },
        { value: "trace", word: "Trace" }
      ],
      onSelect: (mode) => ({ _tag: "SetMode", mode })
    }),
    Advanced(h, {
      open: state.advancedOpen,
      onOpenChange: (open) => ({ _tag: "ToggleAdvanced", open }),
      children: CodeBlock(h, {
        language: "sql",
        code: "SELECT id, status FROM workflow_runs WHERE id = $1"
      })
    })
  )
```

### `SciFiFrame` and `CodeBlock`
- **`SciFiFrame`:** Mounts an `aria-hidden="true"` live-resizing SVG geometry overlay (`variant: "kranox" | "octagon" | "nefrex" | "nero" | "corners" | "lines"`) inside any `position: relative` container, styled via `--oa-frame-*` tokens.
- **`CodeBlock`:** Renders `Psionic Mono` syntax-highlighted source with one-click copy (`CopyButton`) and zero runtime WASM dependencies.

### Programmatic Word Budget Checks

Use `countWords`, `withinWordBudget`, and `checkWordBudget` when authoring custom application composites:

```ts
import { checkWordBudget, countWords, withinWordBudget } from "@openagentsinc/ui"

const label = "Deploy staging"
const words = countWords(label) // 2
const ok = withinWordBudget(label, 3) // true
checkWordBudget("DeployButton", "label", label, 3)
void words
void ok
```

See [Themes & Typography](./themes.md) for `--oa-*` token semantics and [Tier 1 & Tier 2 `<GpuCanvas>`](./gpu-canvas.md) for pairing `InspectorCard` and `SciFiFrame` overlays with GPU surfaces.
