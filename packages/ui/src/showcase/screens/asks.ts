import { Button } from "../../Button.ts"
import type { StoryH, StoryMessage } from "../../library/story.ts"
import type { RingGlyphOptions } from "../../RingGlyph.ts"
import { Row, RowList } from "../../Row.ts"
import { Switch } from "../../Switch.ts"
import { ValueChip } from "../../ValueChip.ts"
import { ScreenFrame, type ScreenHost, ScreenLabel, ScreenMeta, ScreenPane, ScreenSide, ScreenText } from "./frame.ts"

type AskState = "working" | "waiting" | "replied" | "done"

interface Ask {
  readonly id: string
  readonly session: string
  readonly state: AskState
  /** Who it waits on, or who replied. */
  readonly person?: string | undefined
  readonly age?: string | undefined
}

/** One ring per state: an arc, an amber ring, a bright dot, a settled ring. */
export const askRing = (state: AskState): RingGlyphOptions => {
  switch (state) {
    case "working":
      return { state: "working", label: "Working" }
    case "waiting":
      return { state: "semantic", tone: "warn", label: "Waiting on a person" }
    case "replied":
      return { state: "active", label: "Reply arrived" }
    case "done":
      return { state: "idle", settled: true, label: "Done" }
  }
}

const askLine = (ask: Ask): string => {
  switch (ask.state) {
    case "working":
      return "Working"
    case "waiting":
      return `Waiting on ${ask.person}`
    case "replied":
      return `${ask.person} replied`
    case "done":
      return "Done"
  }
}

const sent: ReadonlyArray<Ask> = [
  { id: "refund-rules", session: "Refund rules", state: "replied", person: "Mara", age: "4 min" },
  { id: "price-rounding", session: "Price rounding", state: "replied", person: "Ines", age: "1 hr" },
  { id: "signup-flow", session: "Signup flow", state: "waiting", person: "Theo", age: "5 hr" },
  { id: "invoice-export", session: "Invoice export", state: "waiting", person: "Mara", age: "2 days" },
  { id: "rate-limits", session: "Rate limits", state: "waiting", person: "Mara", age: "6 days" },
  { id: "search-index", session: "Search index", state: "working" },
  { id: "audit-log", session: "Audit log", state: "working" },
  { id: "seat-map", session: "Seat map", state: "done" },
  { id: "email-digest", session: "Email digest", state: "done" }
]

export const askIds = sent.map((ask) => ask.id)

export interface AsksScreenOptions {
  /** The ask whose question and reply show at the right. */
  readonly selected: string
  /** Replies go back to their session without a click. */
  readonly auto: boolean
  readonly onSelect: (id: string) => StoryMessage
  readonly onAuto: (auto: boolean) => StoryMessage
}

/** Asks: which sessions wait on whom, and the replies that came back. */
export const AsksScreen = (h: StoryH, host: ScreenHost, options: AsksScreenOptions) => {
  const selected = sent.find((ask) => ask.id === options.selected && ask.state === "replied")
  return ScreenFrame(h, host, {
    name: "asks",
    title: "Asks",
    place: "asks",
    children: [
      ScreenPane(h, {
        children: [
          h.div.class("oa-screen-block").children(
            ScreenLabel(h, "Sent"),
            RowList(h, {
              label: "Sent",
              className: "oa-screen-rows",
              testId: "asks-sent",
              children: sent.map((ask) =>
                Row(h, {
                  key: ask.id,
                  ring: askRing(ask.state),
                  pair: { primary: ask.session, muted: askLine(ask) },
                  selected: ask.id === selected?.id,
                  onSelect: options.onSelect(ask.id),
                  control: ask.age !== undefined ? ScreenMeta(h, ask.age) : undefined,
                  size: "settings",
                  testId: `ask-${ask.id}`
                })
              )
            })
          ),
          h.div.class("oa-screen-block").children(
            ScreenLabel(h, "Received"),
            RowList(h, {
              label: "Received",
              className: "oa-screen-rows",
              children: [
                Row(h, {
                  key: "theo",
                  ring: { state: "person", label: "Theo" },
                  pair: { primary: "Theo", muted: "Which plans get nightly backups?" },
                  size: "settings",
                  control: Button(h, {
                    variant: "ghost",
                    color: "secondary",
                    size: "sm",
                    onClick: host.action("Route", "theo"),
                    children: "Route"
                  })
                }),
                Row(h, {
                  key: "ines",
                  ring: { state: "person", label: "Ines" },
                  pair: { primary: "Ines", muted: "Can support see audit entries?" },
                  size: "settings",
                  control: ValueChip(h, {
                    value: "Audit log",
                    named: true,
                    label: "Always routes to",
                    onPress: host.action("Route", "ines")
                  })
                })
              ]
            })
          )
        ]
      }),
      selected !== undefined
        ? ScreenSide(h, {
          title: "Reply",
          ring: askRing("replied"),
          onClose: host.action("Closed"),
          children: [
            h.div.class("oa-screen-block").children(
              ScreenLabel(h, `You asked ${selected.person}`),
              ScreenText(h, "After the cutoff, do we refund in full or give credit?", { lead: true })
            ),
            h.div.class("oa-screen-block").children(
              ScreenLabel(h, `${selected.person} replied`),
              ScreenText(h, "Credit only after the cutoff. Full refund if we cancelled. Keep the fee off both.")
            ),
            RowList(h, {
              label: "Details",
              className: "oa-screen-rows",
              children: [
                Row(h, { key: "session", pair: { primary: "Session", muted: selected.session }, size: "settings" }),
                Row(h, { key: "channel", pair: { primary: "Channel", muted: "Email" }, size: "settings" }),
                Row(h, {
                  key: "auto",
                  label: "Send replies automatically",
                  size: "settings",
                  control: Switch(h, {
                    checked: options.auto,
                    ariaLabel: "Send replies automatically",
                    testId: "asks-auto",
                    onCheckedChange: options.onAuto
                  })
                })
              ]
            })
          ],
          foot: [
            Button(h, {
              variant: "solid",
              color: "primary",
              size: "md",
              block: true,
              onClick: host.action("Sent", selected.id),
              attrs: { "data-testid": "asks-send" },
              children: "Send to session"
            })
          ]
        })
        : null
    ]
  })
}
