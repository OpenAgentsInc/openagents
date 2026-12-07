/**
 * The controls panel, generated from a stories file's args. One row per arg:
 * the name on the left and one control on the right.
 */
import type { Html } from "effect/ui/html"
import { Input } from "../Input.ts"
import { Select } from "../Select.ts"
import { Switch } from "../Switch.ts"
import type { ArgValue, Control, StoryArgs, StoryFile } from "./story.ts"

export interface ControlsPanelOptions<Msg> {
  readonly file: StoryFile
  readonly args: StoryArgs
  /** Args the open matrix varies. Their controls are hidden: the grid shows every value. */
  readonly locked?: ReadonlyArray<string> | undefined
  readonly onChange: (name: string, value: ArgValue) => Msg
}

/** Up to this many options render as chips. More render as a menu. */
const chipLimit = 4

const selectControl = <Msg>(
  h: Html.H<Msg>,
  file: StoryFile,
  name: string,
  entry: Control,
  value: ArgValue,
  onChange: (name: string, value: ArgValue) => Msg
) => {
  const options = entry.options ?? []
  if (options.length <= chipLimit) {
    return h.div.class("oa-lib-control-chips").attrs({ role: "group", "aria-label": name }).children(
      options.map((option) =>
        h.button
          .key(String(option))
          .class("oa-lib-chip")
          .attrs({
            type: "button",
            "aria-pressed": option === value ? "true" : "false",
            "data-testid": `library-control-${name}-${String(option)}`
          })
          .on("click", onChange(name, option))
          .children(String(option))
      )
    )
  }
  return Select(h, {
    key: `library-control/${file.id}/${name}`,
    props: {
      value: String(value),
      items: options.map((option) => ({ value: String(option), label: String(option) })),
      size: "sm",
      block: true,
      ariaLabel: name,
      testId: `library-control-${name}`
    },
    onEmit: {
      Picked: ({ value: picked }) => {
        const match = options.find((option) => String(option) === picked)
        return match === undefined ? undefined : onChange(name, match)
      }
    }
  })
}

const controlFor = <Msg>(
  h: Html.H<Msg>,
  file: StoryFile,
  name: string,
  entry: Control,
  value: ArgValue,
  onChange: (name: string, value: ArgValue) => Msg
) => {
  switch (entry.kind) {
    case "select":
      return selectControl(h, file, name, entry, value, onChange)
    case "boolean":
      return Switch(h, {
        checked: value === true,
        ariaLabel: name,
        testId: `library-control-${name}`,
        onCheckedChange: (checked) => onChange(name, checked)
      })
    case "number":
      return Input(h, {
        value: String(value),
        type: "number",
        size: "sm",
        ariaLabel: name,
        testId: `library-control-${name}`,
        attrs: {
          min: entry.min === undefined ? undefined : String(entry.min),
          max: entry.max === undefined ? undefined : String(entry.max),
          step: entry.step === undefined ? undefined : String(entry.step)
        },
        onInput: (raw) => {
          const parsed = Number(raw)
          return raw.trim() === "" || Number.isNaN(parsed) ? undefined : onChange(name, parsed)
        }
      })
    case "text":
      return Input(h, {
        value: String(value),
        size: "sm",
        ariaLabel: name,
        testId: `library-control-${name}`,
        onInput: (raw) => onChange(name, raw)
      })
  }
}

const rowKind = (entry: Control): string =>
  entry.kind === "select" && (entry.options?.length ?? 0) > chipLimit
    ? "select-many"
    : entry.kind

export const ControlsPanel = <Msg>(h: Html.H<Msg>, options: ControlsPanelOptions<Msg>) => {
  const locked = new Set(options.locked ?? [])
  const names = Object.keys(options.file.controls).filter((name) => !locked.has(name))
  if (names.length === 0) return null
  return h.div.class("oa-lib-controls").attrs({ "data-testid": "library-controls" }).children(
    names.map((name) => {
      const entry = options.file.controls[name] as Control
      const value = options.args[name] ?? entry.default
      return h.div.key(name).class("oa-lib-control").attrs({ "data-kind": rowKind(entry) }).children(
        h.span.class("oa-lib-control-name").children(name),
        controlFor(h, options.file, name, entry, value, options.onChange)
      )
    })
  )
}
