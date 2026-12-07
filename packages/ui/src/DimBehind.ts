import { Mount } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Stream } from "effect"
import { dimBehind } from "./dom/dimBehind.ts"

const AttachDimBehind = Mount.makeStream(
  "oa/DimBehind",
  {},
  (node: HTMLElement) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => dimBehind(node.parentElement ?? node)),
        (release) => Effect.sync(release)
      ).pipe(Effect.asVoid)
    )
)

/**
 * Dim, don't cover (docs/design/DESIGN-SYSTEM.md §4.2). Put this inside the
 * wrapper of a menu or popover. While `open` is true it lowers everything
 * behind that wrapper to `--oa-dim`, and restores it when the surface closes.
 */
export const DimBehind = <Msg>(h: Html.H<Msg>, open: boolean) =>
  open
    ? h.span
      .key("oa-dim-behind")
      .onMount(AttachDimBehind())
      .attrs({ hidden: "", "aria-hidden": "true", "data-slot": "dim-behind" })
    : null
