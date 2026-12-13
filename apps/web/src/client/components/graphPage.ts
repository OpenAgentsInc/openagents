// The frame every graph page shares: at most one line of status above the
// map, then the map, then its sheets. Environments and Teams both draw it.
import type { Html } from "effect/ui/html"
import type { UiSlot } from "@openagentsinc/ui"
import { Alert, Select } from "@openagentsinc/ui/primitives"

export const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** A phone-sized window gets the tighter map. */
export const narrowViewport = (): boolean =>
  typeof window !== "undefined" && typeof window.innerWidth === "number" && window.innerWidth <= 560

/** The width a phone's map must fit: the window less the page's side margins. */
export const graphFitWidth = (inset = 0): number | undefined =>
  narrowViewport() ? Math.max(288, window.innerWidth - inset) : undefined

/** The page: at most one line of status above the map, and the sheets. */
export const mapPage = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly testId: string
    readonly view: "graph" | "dataflow" | "list"
    readonly status: ReadonlyArray<UiSlot<Msg> | null>
    readonly map: UiSlot<Msg>
    readonly sheets: ReadonlyArray<UiSlot<Msg> | null>
  }
) =>
  h.main
    .key(options.testId)
    .attrs({
      "data-testid": options.testId,
      "data-view-mode": options.view === "list" ? "list" : options.view === "dataflow" ? "dataflow" : "map"
    })
    .class("relative flex min-h-0 min-w-0 flex-1 flex-col")
    .children(
      h.div.class("flex flex-col gap-2 px-4 empty:hidden sm:px-6").children(...options.status),
      h.div.class("min-h-0 flex-1").children(options.map),
      ...options.sheets
    )

/** A labeled choice in a sheet. */
export interface SheetSelect<Msg> {
  readonly label: string
  readonly value: string
  readonly items: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly onPick: (value: string) => Msg
  readonly testId: string
}

export const sheetSelect = <Msg>(h: Html.H<Msg>, key: string, field: SheetSelect<Msg>) =>
  h.div.key(field.testId).class("flex flex-col gap-1.5").children(
    h.span.class("text-xs text-secondary").children(field.label),
    Select(h, {
      key,
      props: {
        value: field.value,
        items: [...field.items],
        size: "sm",
        block: true,
        ariaLabel: field.label,
        testId: field.testId
      },
      onEmit: { Picked: ({ value }) => field.onPick(value) }
    })
  )

/** The one line a sheet shows when its action fails. */
export const sheetError = <Msg>(h: Html.H<Msg>, error: string | null, testId: string) =>
  error !== null
    ? Alert(h, { color: "danger", variant: "soft", description: error, attrs: { "data-testid": testId } })
    : null

/** One line of status above the map. */
export const statusAlert = <Msg>(
  h: Html.H<Msg>,
  color: "danger" | "success",
  text: string | null,
  testId: string
) =>
  text !== null
    ? Alert(h, { color, variant: "soft", description: text, attrs: { "data-testid": testId } })
    : null
