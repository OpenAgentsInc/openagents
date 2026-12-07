import { Button } from "../../Button.ts"
import { InlinePair } from "../../InlinePair.ts"
import type { StoryH, StoryMessage } from "../../library/story.ts"
import { RadioGroup } from "../../RadioGroup.ts"
import { RingGlyph, type RingGlyphOptions } from "../../RingGlyph.ts"
import { Textarea } from "../../Textarea.ts"
import { ScreenFrame, type ScreenHost, ScreenPane, ScreenText } from "./frame.ts"

interface Decision {
  readonly id: string
  readonly question: string
  readonly options: ReadonlyArray<readonly [value: string, label: string]>
  /** The option the agent recommends. */
  readonly pick: string
}

export const decisions: ReadonlyArray<Decision> = [
  {
    id: "refunded",
    question: "Include refunded invoices?",
    options: [["yes", "Yes, marked"], ["no", "Leave out"], ["sheet", "Separate sheet"]],
    pick: "yes"
  },
  {
    id: "month",
    question: "Which date decides the month?",
    options: [["issued", "Issued"], ["paid", "Paid"]],
    pick: "issued"
  },
  {
    id: "access",
    question: "Who can run the export?",
    options: [["admins", "Admins"], ["leads", "Finance leads"], ["team", "Whole finance team"], ["anyone", "Anyone"]],
    pick: "leads"
  },
  {
    id: "format",
    question: "File format?",
    options: [["csv", "CSV"], ["sheet", "Spreadsheet"], ["both", "Both"]],
    pick: "csv"
  },
  {
    id: "schedule",
    question: "Run it on a schedule?",
    options: [["manual", "On request"], ["monthly", "Monthly"], ["weekly", "Weekly"]],
    pick: "monthly"
  }
]

/** The mark on the option the agent recommends. */
export const recommendedRing: RingGlyphOptions = { state: "semantic", tone: "info", label: "Recommended" }

export interface DecisionsScreenOptions {
  /** The answer picked for each decision, by id. An empty string is not answered. */
  readonly answers: Readonly<Record<string, string>>
  readonly note: string
  readonly onAnswer: (id: string, value: string) => StoryMessage | undefined
  readonly onNote: (note: string) => StoryMessage | undefined
}

/** One session's open decisions, on a page a teammate can open and answer too. */
export const DecisionsScreen = (h: StoryH, host: ScreenHost, options: DecisionsScreenOptions) => {
  const answered = decisions.filter((decision) => (options.answers[decision.id] ?? "") !== "").length
  return ScreenFrame(h, host, {
    name: "decisions",
    title: "Decisions",
    thread: "invoice-export",
    dock: h.span.class("oa-screen-presence").children(
      RingGlyph(h, { state: "person", label: "You" }),
      RingGlyph(h, { state: "person", label: "Theo has this open", testId: "decisions-presence" }),
      h.span("Theo")
    ),
    children: [
      ScreenPane(h, {
        narrow: true,
        children: [
          h.div.class("oa-screen-bar").children(
            h.span.attrs({ "data-grow": "" }).children(
              InlinePair(h, { primary: "Invoice export", muted: "needs 5 answers", size: "body" })
            ),
            h.span.class("oa-screen-presence").children(RingGlyph(h, { ...recommendedRing, decorative: true }), h.span("Agent's pick"))
          ),
          h.div.class("oa-screen-decisions").children(
            ...decisions.map((decision) =>
              h.section.key(decision.id).class("oa-screen-block").children(
                ScreenText(h, decision.question, { lead: true }),
                RadioGroup(h, {
                  key: `${host.key}-${decision.id}`,
                  value: (options.answers[decision.id] ?? "") === "" ? null : options.answers[decision.id] ?? null,
                  ariaLabel: decision.question,
                  testId: `decision-${decision.id}`,
                  options: decision.options.map(([value, label]) => ({
                    value,
                    label,
                    ...(value === decision.pick ? { ring: recommendedRing } : {})
                  })),
                  onChange: (value) => options.onAnswer(decision.id, value)
                })
              )
            )
          ),
          Textarea(h, {
            value: options.note,
            placeholder: "Add a note",
            rows: 2,
            attrs: { "aria-label": "Note", "data-testid": "decisions-note" },
            onInput: options.onNote
          }),
          h.div.class("oa-screen-bar").children(
            h.span.attrs({ "data-grow": "", "data-testid": "decisions-count" }).children(
              InlinePair(h, { primary: `${answered} of ${decisions.length}`, muted: "answered" })
            ),
            Button(h, {
              variant: "solid",
              color: "primary",
              size: "md",
              disabled: answered === 0,
              onClick: host.action("Sent", `${answered} answers`),
              attrs: { "data-testid": "decisions-send" },
              children: "Send to agent"
            })
          )
        ]
      })
    ]
  })
}
