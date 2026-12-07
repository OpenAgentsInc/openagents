import type { StoryH, StoryMessage } from "../../library/story.ts"
import { Row, RowList } from "../../Row.ts"
import { Switch } from "../../Switch.ts"
import { InlinePair } from "../../InlinePair.ts"
import { ScreenFrame, type ScreenHost, ScreenLabel, ScreenMeta, ScreenPane } from "./frame.ts"

interface Tool {
  readonly id: string
  readonly name: string
  /** The roles that may use it. */
  readonly roles: string
  readonly inputs: ReadonlyArray<readonly [name: string, kind: string]>
}

export const connectorTools: ReadonlyArray<Tool> = [
  { id: "find-customer", name: "Find customer", roles: "Sales, Support", inputs: [["Name or email", "Text"], ["Limit", "Up to 25"]] },
  { id: "list-bookings", name: "List bookings", roles: "Sales, Support", inputs: [["Customer", "From Find customer"], ["Dates", "Up to 90 days"]] },
  { id: "booking-totals", name: "Booking totals", roles: "Sales", inputs: [["Month", "Date"]] },
  { id: "add-note", name: "Add note", roles: "Sales, Support", inputs: [["Customer", "From Find customer"], ["Note", "Text"]] },
  { id: "issue-credit", name: "Issue credit", roles: "Managers", inputs: [["Booking", "From List bookings"], ["Reason", "Text"]] },
  { id: "change-plan", name: "Change plan", roles: "Managers", inputs: [["Customer", "From Find customer"], ["Plan", "One of 3"]] }
]

/** Who is in each role, and how many tools the role may use. */
const roles: ReadonlyArray<readonly [name: string, people: string, tools: string]> = [
  ["Sales", "4 people", "4 tools"],
  ["Support", "3 people", "3 tools"],
  ["Managers", "2 people", "2 tools"]
]

export const connectorToolIds = connectorTools.map((tool) => tool.id)

export interface ConnectorScreenOptions {
  /** The tools that are on, by id. */
  readonly on: ReadonlySet<string>
  /** The tool whose inputs show. An empty string is none. */
  readonly open: string
  readonly onToggle: (id: string, on: boolean) => StoryMessage | undefined
  readonly onOpen: (id: string) => StoryMessage
}

/** A connector to the company's main app: a few safe tools, each with who may use it. */
export const ConnectorScreen = (h: StoryH, host: ScreenHost, options: ConnectorScreenOptions) =>
  ScreenFrame(h, host, {
    name: "connector",
    title: "Fieldbook",
    ring: { state: "semantic", tone: "ok", label: "Connected" },
    place: "settings",
    children: [
      ScreenPane(h, {
        narrow: true,
        children: [
          h.div.class("oa-screen-block").children(
            ScreenLabel(h, "Tools"),
            RowList(h, {
              label: "Tools",
              className: "oa-screen-rows",
              children: connectorTools.flatMap((tool) => {
                const open = options.open === tool.id
                return [
                  Row(h, {
                    key: tool.id,
                    pair: { primary: tool.name, muted: tool.roles },
                    size: "settings",
                    expanded: open,
                    controls: `${host.key}-${tool.id}-inputs`,
                    onSelect: options.onOpen(open ? "" : tool.id),
                    mainTestId: `tool-${tool.id}`,
                    control: Switch(h, {
                      checked: options.on.has(tool.id),
                      ariaLabel: tool.name,
                      testId: `tool-${tool.id}-switch`,
                      onCheckedChange: (on) => options.onToggle(tool.id, on)
                    })
                  }),
                  open
                    ? h.div
                      .key(`${tool.id}-inputs`)
                      .class("oa-screen-fold")
                      .attrs({ id: `${host.key}-${tool.id}-inputs`, role: "group", "aria-label": "Inputs" })
                      .children(
                        ...tool.inputs.map(([name, kind]) =>
                          h.div.key(name).class("oa-screen-fold-line").children(InlinePair(h, { primary: name, muted: kind }))
                        )
                      )
                    : null
                ]
              })
            })
          ),
          h.div.class("oa-screen-block").children(
            ScreenLabel(h, "Roles"),
            RowList(h, {
              label: "Roles",
              className: "oa-screen-rows",
              children: roles.map(([name, people, tools]) =>
                Row(h, {
                  key: name,
                  pair: { primary: name, muted: people },
                  size: "settings",
                  control: ScreenMeta(h, tools)
                })
              )
            })
          ),
          h.p.class("oa-screen-note").attrs({ "data-testid": "connector-raw" }).children("Raw database access is off")
        ]
      })
    ]
  })
