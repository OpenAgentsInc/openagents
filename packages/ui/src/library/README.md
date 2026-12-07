# Component library: how to write stories

The library at `/library` is built from `*.stories.ts` files. Put one beside each component. The registry finds it, the shell shows it, and the tests render every story.

Spec: [docs/design/COMPONENT-LIBRARY.md](../../../../docs/design/COMPONENT-LIBRARY.md) §2.

## A stories file

```ts
// packages/ui/src/Badge.stories.ts
import { Badge } from "./Badge.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",              // Foundations | Primitives | Patterns | Screens
  title: "Badge",                   // the export name; the only word the shell shows
  spec: "COMPONENT-LIBRARY.md#49-badge",
  status: "draft",                  // draft | stable | deprecated
  tokens: ["--oa-ink-body", "--oa-hairline"],
  args: {
    label: control.text("Beta"),
    variant: control.select(["outline", "soft", "solid"], "outline"),
    size: control.select(["sm", "md", "lg"], "sm"),
    pill: control.boolean(false)
  },
  render: (h, args) =>
    Badge(h, { variant: args.variant, size: args.size, pill: args.pill, children: args.label }),
  stories: {
    Default: { play: ({ play, Locator }) => play.expect(Locator.text("Beta")).toExist() },
    Count: { args: { label: "12" } },
    Matrix: { matrix: { variant: "*", size: "*" } }
  },
  budget: { words: 2 }
})
```

Rules:

- The file name ends in `.stories.ts` and the default export is `defineStories({...})`.
- `title` is the component's export name. If the file also shows other exports, list them in `covers` (for example `covers: ["ButtonLink", "CopyButton"]`). The coverage test reads `title` and `covers`.
- Every story is a function of `args`. Don't read anything else: no clock, no network, no `window`. Use fixtures.
- Don't add a new control kind for arrays or objects. Write those as constants inside `render`.

## Controls

| Helper | Arg type | Panel |
|---|---|---|
| `control.select(options, initial)` | one of `options` (strings or numbers) | chips up to 4 options, then a menu |
| `control.boolean(initial)` | `boolean` | a switch |
| `control.text(initial)` | `string` | a text field |
| `control.number(initial, { min, max, step })` | `number` | a number field |
| `control.fromSchema(Props, defaults)` | every string, number, boolean and literal field of a props `Schema.Struct` | one control per field |

## Function primitives and components

A function primitive, `(h, options) => node`, is called directly:

```ts
render: (h, args) => Badge(h, { size: args.size, children: args.label })
```

An `Html.component` is mounted as a child. Derive its controls from its props schema, and give it `ctx.key` so each matrix cell gets its own instance:

```ts
args: control.fromSchema(TooltipProps, { triggerLabel: "Hover", content: "Copy link", side: "top" }),
render: (h, args, ctx) => Tooltip(h, { key: ctx.key, props: args })
```

## State and events

A story holds no state of its own. Its state is its args. Wire a change handler to `ctx.set` and the component and the controls panel stay in step:

```ts
args: { checked: control.boolean(true), label: control.text("Notify me") },
render: (h, args, ctx) =>
  Checkbox(h, {
    checked: args.checked,
    label: args.label,
    onCheckedChange: (checked) => ctx.set("checked", checked)
  })
```

For an event that changes no arg, send `ctx.action("Picked", value)`. The harness records it in `data-last-action`, which a `play` can assert on.

`ctx` also carries `viewport` (390, 768 or 1440), `ground`, `reducedMotion` and `story`.

## Stories

| Field | Does |
|---|---|
| `args` | Overrides the file-level defaults for this story. |
| `matrix` | Renders every combination of the listed args in a grid. `"*"` is every option of a select or both values of a boolean. You can also list values: `{ size: [10, 14] }`. The first key is the rows. |
| `render` | Replaces the file-level `render` for this story. |
| `budget` | Replaces the file-level word budget. |
| `play` | An interaction test. Receives `{ play, Locator, HtmlLocator }` from `effect/ui/testing` and returns an Effect. |

Write at least: `Default`, one story per state, and a `Matrix`.

## Word budget

`budget.words` is the most words a story may render. The test counts rendered text and fails when a story goes over. For a matrix, it checks the fullest cell.

Not counted: markup, inline SVG, glyphs such as `+` and `○`, `.sr-only` text, and anything inside `data-words="skip"`. Budgets per slot are in [DESIGN-BIBLE.md](../../../../docs/design/DESIGN-BIBLE.md) §4.2.

## Tests

```
pnpm --filter @openagentsinc/ui test -- library
```

- `tests/library-stories.test.ts` renders every story on the server, checks its budget and runs its `play`.
- `tests/library-coverage.test.ts` compares the exports of `src/index.ts` with the registry. A component without stories must be on the allow-list beside it (`library-coverage.allow.json`), and the list can only shrink. When your stories cover a listed component, delete its name from the list and lower `allowCeiling`.

## Open the library

Run the web app and open `/library`. A deep link is `/library/:group/:component/:story`, for example `/library/primitives/badge/matrix`.
