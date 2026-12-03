# OpenAgents Design System (`@openagentsinc/ui`)

This document defines the visual parity contract for OpenAgents across
`@openagentsinc/ui`, OpenAgents Web (`apps/web`), OpenAgents Desktop
(`apps/desktop`), OpenAgents Mobile (`apps/ios`, `apps/android`), and
`openagents.com` (Marketing, Docs, Blog, and API Reference).

Follow these rules everywhere. Do not redefine colors, typography, or surface
recipes on individual pages.

The design system is built on three layers:

- `@openagentsinc/ui/styles/index.css` — core `@layer oa.tokens` semantic tokens,
  8 workspace color themes (`styles/color-themes.css`), and component stylesheets.
- `@openagentsinc/ui/styles/theme-bridge.css` — Tailwind v4 `@theme inline`
  semantic utility bridge, `.prose-oa` / `.blog-article` editorial typography,
  `.table-scroll`, `.heading-permalink`, and `docs-tabs` rules.
- `@openagentsinc/ui` (`@effect/ui`) — pure Effect v4 UI primitives
  (`@openagentsinc/ui/primitives`, `@openagentsinc/ui/ai`,
  `@openagentsinc/ui/composer`, `@openagentsinc/ui/workbench`,
  `@openagentsinc/ui/desktop-kit`).

## Rules

- **Use semantic tokens. Never use hard-coded colors.** Use `bg-background`,
  `text-foreground`, `border-border`, `bg-card`, `text-muted-foreground`, etc.
  Never use raw `zinc-*` / `slate-*` / `neutral-*` / `stone-*` palette classes,
  inline hex colors, or ad-hoc `bg-white dark:bg-zinc-950` pairs. In `apps/web`,
  `pnpm --dir apps/web check:ui` statically enforces zero forbidden Tailwind
  palette classes across `src/client/`.
- **Use one theme-aware token per semantic role.** Every token resolves cleanly
  across OpenAgents Institute Noir (default dark), OpenAgents Light, and all 8
  workspace color themes in `styles/color-themes.css`. One token class replaces
  every `light-color dark:dark-color` pair. Do not attach `dark:` color variants
  when a semantic token already represents the role.
- **Use `@effect/ui` components for repeated UI.** Put shared layout, chrome,
  controls, and utility strings inside `@openagentsinc/ui/primitives` or a
  dedicated shared component rather than inventing ad-hoc CSS utility classes or
  `@apply` wrappers. The sole CSS class exceptions are `.prose-oa` and
  `.blog-article`, which style rendered Markdown/MDX HTML that component authors
  do not emit directly.
- **Use token opacity modifiers for translucent surfaces.** Write `bg-card/40` or
  `bg-muted/60` instead of literal `rgb(...)` or `zinc-*/40` values. See
  [Translucent surfaces](#translucent-surfaces).
- **Never leak third-party branding or non-USD crypto rails in v1 UI.** All
  OpenAgents v1.0 account/billing surfaces display USD credits only.

## Color tokens

Semantic tokens are exposed to Tailwind v4 via `@theme inline` in
`packages/ui/styles/theme-bridge.css` and automatically source their values from
OpenAgents' `@layer oa.tokens` / `styles/color-themes.css` variables
(`--color-surface`, `--color-text`, `--color-border`, etc.) with standalone
fallbacks for both **Institute Noir (Default Dark)** and **OpenAgents Light**.

| Token | Bridge source (`color-themes.css`) | Use for | Institute Noir (Dark) | OpenAgents Light |
| --- | --- | --- | --- | --- |
| `background` | `--color-surface` | page and canvas background | `#09090a` | `#ffffff` |
| `foreground` | `--color-text` | headings, strong text, active labels | `#f3f2ee` | `#1c1c1c` |
| `prose-foreground` | `--oa-prose-fg` | rendered prose body copy | `#d4d3ce` | `#3b3b3b` |
| `navigation-foreground` | `--color-text-secondary` | sidebar and TOC links | `rgb(255 255 255 / 56%)` | `#1c1c1cbd` |
| `navigation-heading` | `--color-text` | sidebar and TOC section labels | `#f3f2ee` | `#1c1c1c` |
| `muted-foreground` | `--color-text-secondary` | secondary copy, metadata, captions | `rgb(255 255 255 / 56%)` | `#1c1c1cbd` |
| `subtle-foreground` | `--color-text-tertiary` | faint metadata, timestamps, inactive icons | `rgb(255 255 255 / 38%)` | `#1c1c1c99` |
| `card` | `--color-surface-tertiary` / `--color-surface-secondary` | cards, elevated panels, callouts | `#111113` | `#fcfcfc` |
| `card-foreground` | `--color-text` | text on cards | `#f3f2ee` | `#1c1c1c` |
| `popover` | `--color-surface-elevated` | floating menus, popovers, dialogs | `#111113` | `#ffffff` |
| `popover-foreground` | `--color-text` | text inside popovers | `#f3f2ee` | `#1c1c1c` |
| `muted` | `--color-background-primary-soft` / `--color-surface-tertiary` | hover fill, inline code chips, subtle tint | `#141414` | `#f2f2f2` |
| `accent` | `--color-background-primary-soft-hover` | selected or active row/item fill | `#1c1c1c` | `#e8e8e8` |
| `accent-foreground` | `--color-text` | text on accent surface | `#f3f2ee` | `#1c1c1c` |
| `secondary` | `--color-surface-secondary` | rails, chips, segmented controls | `#0b0b0c` | `#fcfcfc` |
| `secondary-foreground` | `--color-text` | text on secondary surface | `#f3f2ee` | `#1c1c1c` |
| `primary` | `--color-background-primary-solid` | solid inverted CTA button | `#f1efe8` | `#1c1c1c` |
| `primary-foreground` | `--color-text-primary-solid` | text on primary CTA | `#09090a` | `#ffffff` |
| `destructive` | `--color-text-danger` | error, danger, destructive actions | `#ef4444` | `#ad1f2a` |
| `destructive-foreground` | — | text on destructive surface | `#ffffff` | `#ffffff` |
| `border` | `--color-border` | structural hairline dividers and rails | `#222222` | `#1c1c1c1f` |
| `border-strong` | `--color-border-strong` | hover borders, emphasized rules | `#333333` | `#1c1c1c33` |
| `input` | `--input-outline-border-color` | form input borders | `#333333` | `#1c1c1c33` |
| `ring` | `--oa-brand-accent` | keyboard focus rings | `#34d399` | `#10b981` |
| `brand` | `--oa-brand-accent` | OpenAgents emerald brand highlight | `#34d399` | `#10b981` |
| `featured` | — | recessed featured card surface | `#141315` | `#f7f7f8` |
| `featured-hover` | — | featured card hover state | `#111113` | `#f2f2f2` |

### Theme selectors supported

`theme-bridge.css` responds cleanly to all OpenAgents and web theme attributes:

- **Institute Noir (Dark):** `:root[data-theme="dark"]`,
  `:root[data-color-theme="institute-noir"]`, `:root[data-color-theme^="dark"]`,
  `.dark`, and `[data-theme="dark"]`.
- **OpenAgents Light:** `:root`, `:root[data-theme="light"]`,
  `:root[data-color-theme="light"]`, `:root[data-color-theme^="light"]`,
  and `[data-theme="light"]`.
- **All 8 workspace themes:** When `styles/color-themes.css` is loaded, every
  bridged token inherits live values for `institute-noir`, `dark`,
  `dark-midnight`, `dark-high-contrast`, `dark-colorblind`, `light`,
  `light-high-contrast`, and `light-colorblind`.

### Text hierarchy

Use three neutral text levels ordered from highest to lowest emphasis:

`text-foreground` → `text-muted-foreground` → `text-subtle-foreground`.

### Interactive states (navigation, TOC, breadcrumbs, and links)

- Use `text-muted-foreground` for resting interactive text. Sidebar and TOC
  links use `text-navigation-foreground` for denser, high-contrast scanning.
- Use `text-foreground` for hover and active states.
- Use `bg-muted` for resting hover fills and `bg-accent` for selected/active
  fills.
- Drive active states declaratively via ARIA attributes — e.g.
  `aria-[current=page]:bg-accent aria-[current=page]:text-foreground` for
  navigation and `aria-[current=location]:text-foreground` for "On this page"
  table-of-contents links. Do not toggle active classes imperatively in JS.

### Surfaces and structural hairline rails

- Use `bg-background` (`#09090a` dark / `#ffffff` light) for the root page canvas.
- Use `bg-secondary` (`#0b0b0c` dark / `#fcfcfc` light) for sidebars, navigation
  rails, and recessed strips.
- Use `bg-card` (`#111113` dark / `#fcfcfc` light) for cards, panels, and
  inset containers.
- Use `border-border` (`#222222` dark / `#1c1c1c1f` light) for 1px structural
  hairline rails separating sidebar, canvas, TOC, and workbench panes.
- Use `border-border-strong` (`#333333` dark / `#1c1c1c33` light) for hover
  borders, active input outlines, and emphasized card boundaries.
- Use `bg-primary text-primary-foreground` for solid high-contrast CTAs.
- Use `ring-ring` / `text-brand` (`#34d399` dark / `#10b981` light) sparingly
  for keyboard focus rings, live status dots, and brand accents.

### Translucent surfaces

Apply an opacity modifier to a semantic token rather than hard-coding a second
base color:

- `bg-card/40` when the same surface base works in both themes.
- `bg-card/40 dark:bg-card/30` when only opacity differs between themes.
- `bg-muted/40 dark:bg-card/40` when light and dark require different base roles.

## Typography

- **Shared rendered prose (`.prose-oa`):** Apply `class="prose prose-oa"` to
  rendered Markdown/MDX across Docs, API Reference, Changelog, and inline agent
  documentation. `.prose-oa` sets every `--tw-prose-*` custom property unlayered
  from semantic tokens so one class works in both dark and light themes without
  `dark:prose-invert`. Do not stack per-page overrides like `prose-sm` or
  `prose-p:text-[…]` — update `.prose-oa` in `styles/theme-bridge.css` when
  shared prose styling changes.
- **Editorial articles (`.blog-article`):** Long-form essays and announcements
  add `blog-article` alongside `.prose-oa` (`class="prose prose-oa blog-article"`)
  for larger body copy (`1.0625rem` / `1.6`), generous vertical rhythm, and
  pull-quote treatment.
- **Links inside prose:** Prose links use `text-foreground` (higher contrast
  than `prose-foreground`), `font-weight: 500`, default underline with `4px`
  offset, and remove the underline on hover. Long URLs wrap cleanly with
  `overflow-wrap: break-word`.
- **Eyebrow and kicker labels:** Section kickers use monospace uppercase styling
  with tracking (`font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground`)
  encapsulated in a shared `Eyebrow` component — never duplicated inline as
  divergent utility strings.
- **Headings:** Headings use `text-foreground`, `font-weight: 600`, and tight
  tracking (`-0.025em`):
  - `h1`: `text-3xl` (`md:text-4xl`)
  - `h2`: `text-2xl`
  - `h3`: `text-xl`
  - `h4`: `text-lg`
  - API symbol headings (modules, exports, types) add `font-mono` and wrap long
    identifiers cleanly on narrow viewports.
- **Tables and heading permalinks:** Wrap Markdown tables in `.table-scroll` for
  horizontal overflow inside narrow containers; attach `.heading-permalink`
  anchors on headings with `id` attributes for hover/focus-visible gutter links.

### Type scale (`text-*`)

| Token | Size | Line height |
| --- | --- | --- |
| `xs` | `0.7rem` | `1.5` |
| `sm` | `0.875rem` | `1.5` |
| `base` | `1rem` | `1.5` |
| `lg` | `1.25rem` | `1.375` |
| `xl` | `1.563rem` | `1.375` |
| `2xl` | `1.953rem` | `1.375` |
| `3xl` | `2.441rem` | `1.25` |
| `4xl` | `3.052rem` | `1.25` |
| `5xl` | `3.815rem` | `1.15` |
| `6xl` | `4.768rem` | `1.15` |

### Radius scale

`rounded-2xs` `2px` · `rounded-xs` `4px` · `rounded-sm` `6px` · `rounded-md` `8px` ·
`rounded-lg` `10px` · `rounded-xl` `12px` · `rounded-2xl` `16px` · `rounded-3xl` `20px` ·
`rounded-4xl` `24px`.

## Reuse and component boundaries

- **Primitives (`@openagentsinc/ui/primitives`):** `Button`, `Input`, `Textarea`,
  `Select`, `Checkbox`, `Switch`, `Dialog`, `Tabs`, `Tooltip`, `Menu`, etc.
  Extend these primitives; never emit raw `h.button`, `h.input`, `h.textarea`,
  or `h.select` in application code (`apps/web/src/client/` or non-primitive
  package layers).
- **Agent & Workbench surfaces (`@openagentsinc/ui/ai`, `workbench`, `desktop-kit`):**
  Share the exact same semantic tokens and hairline rail structure across Web,
  Desktop, and Mobile.
- **Documentation tabs (`docs-tabs`):** Multi-variant docs snippets (e.g. npm /
  pnpm / bun or SDK tabs) use the `docs-tabs`, `.docs-tabs-list`, and
  `.docs-tab-panel` styles provided in `styles/theme-bridge.css`.

## Do not

- Do not write `bg-white dark:bg-zinc-950` — write `bg-background`.
- Do not write `text-zinc-900 dark:text-zinc-50` — write `text-foreground`.
- Do not write `border-zinc-200 dark:border-zinc-800` — write `border-border`.
- Do not write inline hex colors or raw `zinc-*` classes for surfaces or text.
  Use an existing semantic token, or propose a new semantic token in
  `styles/theme-bridge.css`.
- Do not write `prose dark:prose-invert` — write `prose prose-oa`.
- Do not invent `.my-panel {}` CSS classes for repeated layouts — build a shared
  `@effect/ui` component instead.

### Intentional non-neutral status tokens

Diff indicators (`--oa-diff-added-*`, `--oa-diff-removed-*`), syntax
highlighting tokens (`--codeblock-syntax-1..5`), and semantic status banners
(`--color-text-info`, `--color-text-success`, `--color-text-warning`,
`--color-text-caution`, `--color-text-danger`) intentionally use chromatic
palettes defined per theme in `styles/color-themes.css` (including
colorblind-safe palettes).
