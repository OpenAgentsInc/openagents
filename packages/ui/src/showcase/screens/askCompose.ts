import { OAComposer } from "../../ai/OAComposer.ts"
import { Button } from "../../Button.ts"
import { ExecutionRail } from "../../ExecutionRail.ts"
import type { StoryH, StoryMessage } from "../../library/story.ts"
import { Row, RowList } from "../../Row.ts"
import { SegmentedControl } from "../../SegmentedControl.ts"
import { ValueChip } from "../../ValueChip.ts"
import { ScreenFrame, type ScreenHost, ScreenLabel, ScreenPane, ScreenSide, ScreenText } from "./frame.ts"

export const askChannels = ["email", "slack"] as const
export type AskChannel = typeof askChannels[number]

const questions = [
  "Should the export include refunded invoices?",
  "Which date decides the month: issued or paid?",
  "Do finance leads see every team, or only their own?"
]

const models = [{ id: "opus", label: "Opus", provider: "Anthropic", providerIcon: "sparkles" as const }]

export interface AskComposeScreenOptions {
  readonly channel: AskChannel
  readonly onChannel: (channel: string) => StoryMessage | undefined
}

/** A thread that is blocked on a person, and the sheet that sends them the questions. */
export const AskComposeScreen = (h: StoryH, host: ScreenHost, options: AskComposeScreenOptions) =>
  ScreenFrame(h, host, {
    name: "ask-compose",
    title: "Invoice export",
    ring: { state: "semantic", tone: "warn", label: "Waiting on a person" },
    thread: "invoice-export",
    children: [
      ScreenPane(h, {
        narrow: true,
        children: [
          ScreenText(h, "Add a monthly invoice export for finance.", { lead: true }),
          ScreenText(
            h,
            "The export job and its tests are in place. Three choices are not mine to make, so I stopped before the report format."
          ),
          ExecutionRail(h, {
            label: "Steps",
            testId: "ask-rail",
            items: [
              { id: "read", title: "Reading code", state: "done" },
              { id: "job", title: "Export job", state: "done" },
              { id: "tests", title: "Running tests", state: "done" },
              { id: "wait", title: "Waiting on Mara", state: "waiting" },
              { id: "format", title: "Report format", state: "pending" }
            ]
          }),
          h.div.attrs({ "data-grow": "" }).style({ flex: "1 1 0" }),
          OAComposer(h, {
            key: `${host.key}-composer`,
            props: {
              editorEngine: "textarea",
              models,
              model: "opus",
              running: false,
              initialPrompt: "",
              environmentLabel: "ledger",
              branchLabel: "main",
              runtimeMode: "approval-required",
              allowMultiModel: false
            },
            onEmit: {
              Submitted: ({ prompt }) => host.action("Sent", prompt),
              SubmittedMultiModel: () => undefined,
              RequestedTargetHandoff: () => undefined,
              ChangedDraft: () => undefined,
              Stopped: () => undefined,
              ChangedModel: () => undefined,
              ChangedEffort: () => undefined,
              ChangedRuntimeMode: () => undefined,
              ChangedOpenAgentsMode: () => undefined,
              ChangedDispatchMode: () => undefined,
              RequestedSendQueuedNow: () => undefined,
              RequestedRemoveQueued: () => undefined,
              SavedQueuedEdit: () => undefined,
              ExecutedSlashCommand: () => undefined,
              UpdatedStashEntries: () => undefined,
              RequestedOpenEnvironments: () => undefined,
              RequestedIngestUrl: () => undefined,
              ToggledDictation: () => undefined,
              ToggledLiveVoice: () => undefined,
              StoppedVoice: () => undefined
            }
          })
        ]
      }),
      ScreenSide(h, {
        title: "Ask",
        icon: "send",
        onClose: host.action("Closed"),
        children: [
          RowList(h, {
            label: "Send",
            className: "oa-screen-rows",
            children: [
              Row(h, {
                key: "to",
                label: "To",
                size: "settings",
                control: ValueChip(h, {
                  value: "Mara Lindqvist",
                  named: true,
                  label: "To",
                  onPress: host.action("Recipient")
                })
              }),
              Row(h, {
                key: "channel",
                label: "Channel",
                size: "settings",
                control: SegmentedControl(h, {
                  key: `${host.key}-channel`,
                  value: options.channel,
                  size: "sm",
                  ariaLabel: "Channel",
                  testId: "ask-channel",
                  options: [
                    { value: "email", label: "Email" },
                    { value: "slack", label: "Slack" }
                  ],
                  onChange: options.onChannel
                })
              })
            ]
          }),
          h.div.class("oa-screen-block").children(
            ScreenLabel(h, "3 questions"),
            h.ol.class("oa-screen-questions").children(
              ...questions.map((question, index) => h.li.key(`q${index}`).children(h.span(String(index + 1)), ScreenText(h, question, { lead: true })))
            )
          ),
          ScreenText(h, "The reply comes back to this session.", { quiet: true })
        ],
        foot: [
          Button(h, {
            variant: "ghost",
            color: "secondary",
            size: "md",
            onClick: host.action("Edit"),
            children: "Edit"
          }),
          Button(h, {
            variant: "solid",
            color: "primary",
            size: "md",
            onClick: host.action("Sent", options.channel),
            attrs: { "data-testid": "ask-send" },
            children: "Send"
          })
        ]
      })
    ]
  })
