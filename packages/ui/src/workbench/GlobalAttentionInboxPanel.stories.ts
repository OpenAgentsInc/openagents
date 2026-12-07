import type { AttentionRoutingRule, InteractionRecord } from "@openagentsinc/shared/interactions.ts"
import { control, defineStories } from "../library/story.ts"
import { GlobalAttentionInboxPanel } from "./GlobalAttentionInboxPanel.ts"

const interactions: ReadonlyArray<InteractionRecord> = [
  {
    interactionId: "ixn_1",
    projectId: "proj_alpha",
    accountId: "acct_me",
    recipientRef: "dana@example.com",
    targetKind: "conversation",
    targetId: "conv_1",
    kind: "question",
    state: "viewed",
    title: "Booking cutline",
    prompt: "Ship the webhook now?",
    choices: [
      { id: "webhook", label: "Webhook", recommended: true },
      { id: "sync", label: "Full sync" }
    ],
    allowFreeform: false,
    resumeMode: "confirm",
    externalBindings: [],
    hasPendingExternalReply: true,
    pendingExternalReply: {
      channel: "email",
      respondentLabel: "dana@example.com",
      choiceId: "webhook",
      choiceLabel: "Webhook",
      rawText: "1",
      receivedAtMs: 10_000
    },
    createdMs: 5_000,
    updatedMs: 10_000
  },
  {
    interactionId: "ixn_2",
    projectId: "proj_alpha",
    accountId: "acct_teammate",
    recipientAccountId: "acct_me",
    targetKind: "conversation",
    targetId: "conv_2",
    kind: "approval",
    state: "open",
    title: "Read member count",
    prompt: "Approve read-only access?",
    choices: [{ id: "approve", label: "Approve", recommended: true }],
    allowFreeform: false,
    resumeMode: "auto",
    externalBindings: [],
    hasPendingExternalReply: false,
    createdMs: 6_000,
    updatedMs: 9_000
  }
]

const rules: ReadonlyArray<AttentionRoutingRule> = [
  {
    ruleId: "rule_1",
    accountId: "acct_me",
    senderPattern: "ops@example.com",
    targetProjectId: "proj_beta",
    autoInject: true,
    enabled: true,
    hitCount: 3,
    createdMs: 1_000,
    updatedMs: 2_000
  }
]

/** Everything waiting on you: one amber ring per ask, its line and its choices. */
export default defineStories({
  group: "Screens",
  title: "GlobalAttentionInboxPanel",
  spec: "COMPONENT-LIBRARY.md#417-inspectorcard",
  status: "stable",
  tokens: ["--oa-sem-warn", "--oa-hairline-subtle", "--oa-ink-primary", "--oa-ink-muted"],
  args: {
    asks: control.select([0, 2], 2),
    rules: control.select([0, 1], 1)
  },
  render: (h, args, ctx) =>
    GlobalAttentionInboxPanel(h, {
      key: ctx.key,
      props: {
        interactions: interactions.slice(0, args.asks),
        rules: rules.slice(0, args.rules),
        projects: [
          { id: "proj_alpha", name: "Alpha" },
          { id: "proj_beta", name: "Beta" }
        ],
        sessions: [{ id: "conv_1", title: "Booking spec", projectId: "proj_alpha" }],
        currentAccountId: "acct_me"
      },
      onEmit: {
        RequestedResolveInteraction: () => ctx.action("Resolved"),
        RequestedRouteInteraction: () => ctx.action("Routed"),
        RequestedCreateRule: () => ctx.action("Created rule"),
        RequestedDeleteRule: () => ctx.action("Deleted rule"),
        RequestedOpenSession: () => ctx.action("Opened")
      }
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("attention-card-ixn_1")).toExist()
    },
    Rules: {
      play: ({ play, Locator }) =>
        play.click(Locator.testId("attention-tab-rules"))
    },
    Empty: { args: { asks: 0, rules: 0 } }
  },
  // The header word, four tab words, and two asks with their lines and choices.
  budget: { words: 40 }
})
