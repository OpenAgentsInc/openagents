import { Button } from "../../Button.ts"
import { Icon } from "../../Icon.ts"
import { Input } from "../../Input.ts"
import type { StoryH, StoryMessage } from "../../library/story.ts"
import { Row, RowList } from "../../Row.ts"
import { SegmentedControl } from "../../SegmentedControl.ts"
import { ScreenFrame, type ScreenHost, ScreenLabel, ScreenMeta, ScreenPane, ScreenSide, ScreenText } from "./frame.ts"

export const memoryScopes = ["mine", "team"] as const
export type MemoryScope = typeof memoryScopes[number]

interface Memory {
  readonly id: string
  readonly name: string
  readonly source: string
  readonly age: string
  readonly text: string
}

const team: ReadonlyArray<Memory> = [
  {
    id: "cutoff",
    name: "Refunds after cutoff",
    source: "Mara · Billing notes",
    age: "3 wk",
    text: "After the cutoff a customer gets credit, not money back. If we cancel, they get a full refund. The booking fee is never charged twice."
  },
  { id: "credit", name: "Credit expires", source: "Decision · Refund rules", age: "2 days", text: "Credit lasts 12 months from the day it is given." },
  { id: "chargeback", name: "Chargeback steps", source: "Ines · Support handbook", age: "2 mo", text: "Reply to the bank within 5 days with the booking and the policy the customer accepted." },
  { id: "late-fee", name: "Late cancel fee", source: "Thread · Price rounding", age: "5 days", text: "The late fee rounds down to the nearest whole unit." },
  { id: "partial", name: "Partial refunds", source: "Theo · Finance notes", age: "4 mo", text: "A partial refund always goes back to the card that paid." },
  { id: "wording", name: "Refund email wording", source: "Ines · Support handbook", age: "6 wk", text: "Say when the money arrives, in days, in the first line." }
]

const mine: ReadonlyArray<Memory> = [
  { id: "tests", name: "Run tests first", source: "You · Every codebase", age: "2 wk", text: "Run the touched package's tests before every commit, in any codebase." },
  { id: "money", name: "Money is integers", source: "You · Every codebase", age: "5 wk", text: "Keep amounts as whole minor units. Never use floats for money." },
  { id: "names", name: "Plain commit titles", source: "You · Every codebase", age: "3 mo", text: "Commit titles say what changed, in the present tense, under 60 characters." }
]

export interface MemoryScreenOptions {
  readonly scope: MemoryScope
  readonly query: string
  readonly selected: string
  readonly onScope: (scope: string) => StoryMessage | undefined
  readonly onQuery: (query: string) => StoryMessage | undefined
  readonly onSelect: (id: string) => StoryMessage
}

export const memoryIds = [...team, ...mine].map((memory) => memory.id)

/** Memory: what one person told the agent to keep, and what the team knows. */
export const MemoryScreen = (h: StoryH, host: ScreenHost, options: MemoryScreenOptions) => {
  const results = options.scope === "team" ? team : mine
  const selected = results.find((memory) => memory.id === options.selected)
  return ScreenFrame(h, host, {
    name: "memory",
    title: "Memory",
    place: "memory",
    children: [
      ScreenPane(h, {
        children: [
          h.div.class("oa-screen-bar").children(
            SegmentedControl(h, {
              key: `${host.key}-scope`,
              value: options.scope,
              size: "sm",
              ariaLabel: "Scope",
              testId: "memory-scope",
              options: [
                { value: "mine", label: "Mine" },
                { value: "team", label: "Team" }
              ],
              onChange: options.onScope
            }),
            h.span.attrs({ "data-grow": "" }).children(
              Input(h, {
                value: options.query,
                placeholder: "What do we do when…",
                ariaLabel: "Search by meaning",
                testId: "memory-search",
                startAdornment: Icon(h, { name: "search", size: 14 }),
                onInput: options.onQuery
              })
            )
          ),
          RowList(h, {
            label: "Memories",
            className: "oa-screen-rows",
            children: [
              Row(h, {
                key: "remember",
                icon: "plus",
                label: "Remember",
                size: "settings",
                onSelect: host.action("Remember"),
                testId: "memory-remember"
              }),
              ...results.map((memory) =>
                Row(h, {
                  key: memory.id,
                  ring: memory.id === selected?.id ? { state: "active", activeForm: "ring" } : { state: "idle" },
                  pair: { primary: memory.name, muted: memory.source },
                  selected: memory.id === selected?.id,
                  size: "settings",
                  onSelect: options.onSelect(memory.id),
                  control: ScreenMeta(h, memory.age),
                  testId: `memory-${memory.id}`
                })
              )
            ]
          })
        ]
      }),
      selected !== undefined
        ? ScreenSide(h, {
          title: "Memory",
          ring: { state: "active", activeForm: "ring" },
          onClose: host.action("Closed"),
          children: [
            h.div.class("oa-screen-block").children(
              ScreenLabel(h, selected.name),
              ScreenText(h, selected.text, { lead: true })
            ),
            RowList(h, {
              label: "Details",
              className: "oa-screen-rows",
              children: [
                Row(h, { key: "source", pair: { primary: "Source", muted: selected.source }, size: "settings" }),
                Row(h, { key: "saved", pair: { primary: "Saved", muted: `${selected.age} ago` }, size: "settings" }),
                Row(h, {
                  key: "scope",
                  pair: { primary: "Seen by", muted: options.scope === "team" ? "Everyone on the team" : "Only you" },
                  size: "settings"
                })
              ]
            })
          ],
          foot: [
            Button(h, {
              variant: "ghost",
              color: "secondary",
              size: "md",
              onClick: host.action("Forget", selected.id),
              children: "Forget"
            }),
            Button(h, {
              variant: "outline",
              color: "secondary",
              size: "md",
              onClick: host.action("Edit", selected.id),
              children: "Edit"
            })
          ]
        })
        : null
    ]
  })
}
