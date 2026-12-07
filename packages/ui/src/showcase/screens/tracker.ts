import { InlinePair } from "../../InlinePair.ts"
import type { StoryH, StoryMessage } from "../../library/story.ts"
import { Row, RowList } from "../../Row.ts"
import { SegmentedControl } from "../../SegmentedControl.ts"
import { ScreenFrame, type ScreenHost, ScreenMeta, ScreenPane } from "./frame.ts"

export const trackerCalls = ["keep", "reduce", "defer", "cut"] as const
export type TrackerCall = typeof trackerCalls[number]

const callNames: Record<TrackerCall, string> = { keep: "Keep", reduce: "Reduce", defer: "Defer", cut: "Cut" }

/** A line of work: its name, who owns it, its size in days and the call made on it. */
type Line = readonly [name: string, owner: string, days: number, call: TrackerCall]

const lines: ReadonlyArray<Line> = [
  ["Account setup", "Theo", 3, "keep"],
  ["Card payments", "You", 5, "keep"],
  ["Invoices", "You", 2, "keep"],
  ["Booking calendar", "Noor", 4, "keep"],
  ["Email receipts", "Ines", 2, "keep"],
  ["Admin roles", "Theo", 2, "keep"],
  ["Audit log", "You", 2, "keep"],
  ["Data import", "Kai", 3, "keep"],
  ["Search", "Kai", 2, "keep"],
  ["Help pages", "Ines", 2, "keep"],
  ["Status page", "Jun", 1, "keep"],
  ["Phone layout", "Noor", 3, "keep"],
  ["Usage limits", "You", 2, "keep"],
  ["Backups", "Jun", 2, "keep"],
  ["Error reports", "Jun", 1, "keep"],
  ["Load test", "Kai", 2, "keep"],
  ["Security review", "Theo", 2, "keep"],
  ["Staff inbox", "Ines", 2, "keep"],
  ["Welcome email", "Ines", 1, "keep"],
  ["Reports", "You", 2, "reduce"],
  ["Notifications", "Noor", 2, "reduce"],
  ["Calendar sync", "Kai", 2, "reduce"],
  ["Team billing", "Theo", 2, "reduce"],
  ["First-run tour", "Noor", 1, "reduce"],
  ["Text messages", "Kai", 5, "defer"],
  ["Waitlist", "Noor", 3, "defer"],
  ["Gift credit", "Theo", 3, "defer"],
  ["Partner logins", "Jun", 4, "defer"],
  ["Custom themes", "Noor", 4, "cut"],
  ["Referral codes", "Ines", 3, "cut"],
  ["Desktop app", "Kai", 8, "cut"]
]

const WEEKS = 12
const DAYS_PER_WEEK = 5

const days = (count: number): string => (count === 1 ? "1 day" : `${count} days`)

export interface TrackerScreenOptions {
  readonly call: TrackerCall
  readonly onCall: (call: string) => StoryMessage | undefined
}

/** The launch tracker: every line of work, the call made on it, and what fits. */
export const TrackerScreen = (h: StoryH, host: ScreenHost, options: TrackerScreenOptions) => {
  const kept = lines.filter(([, , , call]) => call === "keep").length
  // Kept and reduced lines are built before the date. Deferred and cut ones are not.
  const planned = lines.filter(([, , , call]) => call === "keep" || call === "reduce")
  const used = planned.reduce((sum, [, , size]) => sum + size, 0)
  const capacity = WEEKS * DAYS_PER_WEEK
  const shown = lines.filter(([, , , call]) => call === options.call)
  return ScreenFrame(h, host, {
    name: "tracker",
    title: "Opening",
    place: "projects",
    children: [
      ScreenPane(h, {
        narrow: true,
        children: [
          h.div.class("oa-screen-block").children(
            h.div.class("oa-screen-bar").children(
              h.span.attrs({ "data-grow": "", "data-testid": "tracker-line" }).children(
                InlinePair(h, {
                  primary: `${WEEKS} weeks`,
                  muted: `· ${lines.length} lines · ${kept} kept`,
                  size: "body"
                })
              ),
              ScreenMeta(h, `${used} of ${capacity} days`)
            ),
            h.div
              .class("oa-screen-capacity")
              .attrs({
                role: "progressbar",
                "aria-label": "Capacity used",
                "aria-valuemin": "0",
                "aria-valuemax": String(capacity),
                "aria-valuenow": String(used),
                "data-testid": "tracker-capacity"
              })
              .children(h.span.style({ width: `${Math.min(100, Math.round((used / capacity) * 100))}%` }))
          ),
          h.div.class("oa-screen-bar").children(
            SegmentedControl(h, {
              key: `${host.key}-call`,
              value: options.call,
              size: "sm",
              ariaLabel: "Call",
              testId: "tracker-call",
              options: trackerCalls.map((call) => ({ value: call, label: callNames[call] })),
              onChange: options.onCall
            })
          ),
          RowList(h, {
            label: callNames[options.call],
            className: "oa-screen-rows",
            testId: "tracker-lines",
            children: shown.map(([name, owner, size]) =>
              Row(h, {
                key: name,
                ring: { state: "person", label: owner },
                pair: { primary: name, muted: owner },
                control: ScreenMeta(h, days(size))
              })
            )
          })
        ]
      })
    ]
  })
}
