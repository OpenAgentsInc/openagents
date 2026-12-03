import { describe, expect, it } from "vitest"
import {
  buildMultiplayerPinnedContext,
  buildRecallHistory,
  collectMessageParticipants,
  foldCloudEventsToSnapshot,
  formatMultiplayerSpeakerTask,
  hasMultipleMessageAuthors,
  type CloudChatEvent
} from "../src/cloud-wire.ts"
import {
  COMPOSER_CONTEXT_TOOL_NAME,
  decodeComposerContextToolArgs,
  encodeComposerContextToolArgs
} from "../src/composer.ts"
import type { MessageAuthor } from "../src/wire.ts"

const CHRIS: MessageAuthor = {
  accountId: "wos_chris",
  name: "Christopher David",
  email: "chris@openagents.com"
}

const KIKI: MessageAuthor = {
  accountId: "wos_kiki",
  name: "Kiki",
  email: "kiki@splicebots.dev"
}

const makeEvent = (overrides: Partial<CloudChatEvent> & { eventId: number; kind: CloudChatEvent["kind"] }): CloudChatEvent => ({
  conversation: "conv_mp_1",
  turn: "turn_1",
  sequence: overrides.eventId,
  text: "",
  toolId: "",
  toolName: "",
  toolArgs: "",
  diff: "",
  failed: false,
  approvalStatus: "",
  compute: "cloud",
  model: "gemini-4-neon",
  costMsat: 0,
  sourceDevice: "web",
  workspace: "",
  usage: null,
  stopReason: "",
  createdAtMs: 1_796_339_000_000 + overrides.eventId * 1000,
  ...overrides
})

describe("Multiplayer Chat Speaker Attribution (#14335)", () => {
  it("round-trips MessageAuthor through __oa_composer_context__ toolArgs", () => {
    const encoded = encodeComposerContextToolArgs({ author: CHRIS })
    expect(encoded).toBeTruthy()
    const decoded = decodeComposerContextToolArgs(COMPOSER_CONTEXT_TOOL_NAME, encoded!)
    expect(decoded?.author).toEqual(CHRIS)
  })

  it("folds multi-user user_message and steer events with authors and attributes recall history", () => {
    const events: Array<CloudChatEvent> = [
      makeEvent({
        eventId: 1,
        turn: "turn_1",
        kind: "user_message",
        text: "Let's align on Splicebots world ownership.",
        toolName: COMPOSER_CONTEXT_TOOL_NAME,
        toolArgs: encodeComposerContextToolArgs({ author: CHRIS })!
      }),
      makeEvent({ eventId: 2, turn: "turn_1", kind: "started" }),
      makeEvent({ eventId: 3, turn: "turn_1", kind: "text_delta", text: "Sure — what should players own?" }),
      makeEvent({ eventId: 4, turn: "turn_1", kind: "completed", stopReason: "end_turn" }),
      makeEvent({
        eventId: 5,
        turn: "turn_2",
        kind: "user_message",
        text: "Players should be able to export a .e3dworld.zip and play offline.",
        toolName: COMPOSER_CONTEXT_TOOL_NAME,
        toolArgs: encodeComposerContextToolArgs({ author: KIKI })!
      }),
      makeEvent({ eventId: 6, turn: "turn_2", kind: "started" }),
      makeEvent({ eventId: 7, turn: "turn_2", kind: "text_delta", text: "Got it, Kiki!" }),
      makeEvent({ eventId: 8, turn: "turn_2", kind: "completed", stopReason: "end_turn" })
    ]

    const snap = foldCloudEventsToSnapshot("conv_mp_1", null, events)
    expect(snap.messages.length).toBe(4)
    expect(snap.messages[0]!.author).toEqual(CHRIS)
    expect(snap.messages[2]!.author).toEqual(KIKI)
    expect(hasMultipleMessageAuthors(snap.messages)).toBe(true)

    const participants = collectMessageParticipants(snap.messages)
    expect(participants.map((p) => p.name)).toEqual(["Christopher David", "Kiki"])

    // Multiplayer recall includes speaker names
    const mpRecall = buildRecallHistory(snap.messages, { includeAuthors: true })
    expect(mpRecall).toEqual([
      {
        task: "[Christopher David]: Let's align on Splicebots world ownership.",
        reply: "Sure — what should players own?"
      },
      {
        task: "[Kiki]: Players should be able to export a .e3dworld.zip and play offline.",
        reply: "Got it, Kiki!"
      }
    ])

    // Solo recall remains unprefixed
    const soloRecall = buildRecallHistory(snap.messages)
    expect(soloRecall[0]!.task).toBe("Let's align on Splicebots world ownership.")

    // Current-turn speaker formatting and pinned roster
    expect(formatMultiplayerSpeakerTask("What do you think?", KIKI)).toBe(
      "[Speaker: Kiki <kiki@splicebots.dev>]\nWhat do you think?"
    )
    const pinned = buildMultiplayerPinnedContext(participants, KIKI)
    expect(pinned).toContain("## Multiplayer Conversation")
    expect(pinned).toContain("Christopher David (chris@openagents.com), Kiki (kiki@splicebots.dev)")
    expect(pinned).toContain("Current speaker: Kiki")
  })
})
