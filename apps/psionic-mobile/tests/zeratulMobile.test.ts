import { describe, expect, it } from "vitest"
import { foldLogEntriesIntoTranscript } from "../src/App.ts"
import { formatModelEffortLabel } from "../src/composerBar.ts"
import { filterOnePickerModels, resolveModelContextWindow } from "../src/productionUx.ts"
import {
  buildMobileModelOptions,
  isLocalOrZeratulModel,
  MOBILE_SLASH_COMMANDS,
  PSIONIC_ZERATUL_MODEL_ID
} from "../src/workspaceControls.ts"
import { classifyTargetModels, formatTargetModelChipLabel } from "../src/zeratulDemo.ts"

describe("Zeratul first-class mobile wiring", () => {
  it("exposes psionic/zeratul at the top of the canonical mobile catalog and normalizes aliases", () => {
    const opts = buildMobileModelOptions(["zeratul", "agent/zeratul", "psionic/zeratul"], "")
    expect(opts[0]?.id).toBe(PSIONIC_ZERATUL_MODEL_ID)
    expect(opts[0]?.name).toBe("Zeratul")
    expect(opts[0]?.shortLabel).toBe("Zeratul")
    expect(opts[0]?.local).toBe(true)
    expect(opts.filter((o) => o.id === PSIONIC_ZERATUL_MODEL_ID)).toHaveLength(1)

    expect(isLocalOrZeratulModel("psionic/zeratul")).toBe(true)
    expect(isLocalOrZeratulModel("zeratul")).toBe(true)
    expect(isLocalOrZeratulModel("local/pq4a")).toBe(true)
    expect(isLocalOrZeratulModel("google/gemini-4-carbon")).toBe(false)
    expect(MOBILE_SLASH_COMMANDS.some((c) => c.command === "/zeratul")).toBe(true)
  })

  it("keeps Zeratul prominent in OnePicker, composer label, context ring, and Gym target chips", () => {
    const opts = buildMobileModelOptions([], "google/gemini-4-carbon")
    const ranked = filterOnePickerModels(opts, "", [], [], "google/gemini-4-carbon")
    expect(ranked[0]?.id).toBe("google/gemini-4-carbon")
    expect(ranked[1]?.id).toBe(PSIONIC_ZERATUL_MODEL_ID)

    expect(formatModelEffortLabel(PSIONIC_ZERATUL_MODEL_ID, "high")).toBe("Zeratul · High")
    expect(resolveModelContextWindow(PSIONIC_ZERATUL_MODEL_ID)).toBe(131_072)
    expect(resolveModelContextWindow("google/gemini-helium")).toBe(1_000_000)

    const grouped = classifyTargetModels(opts)
    expect(grouped.localModels[0]?.id).toBe(PSIONIC_ZERATUL_MODEL_ID)
    expect(grouped.localModels.some((m) => m.id === "local/pq4a")).toBe(true)
    expect(formatTargetModelChipLabel(grouped.localModels[0]!)).toBe("Zeratul")
    const helium = grouped.cloudModels.find((m) => m.id === "google/gemini-helium")
    expect(helium).toBeDefined()
    expect(formatTargetModelChipLabel(helium!)).toBe("Helium")
  })

  it("folds SystemOneNotice zeratul:status and zeratul:escalate SSE entries", () => {
    const folded = foldLogEntriesIntoTranscript([], [], 0, [
      {
        seq: 1,
        type: "turn_start",
        turnNumber: 1,
        prompt: "Fix the OAuth refresh race"
      },
      {
        seq: 2,
        type: "turn_event",
        turnNumber: 1,
        event: {
          _tag: "SystemOneNotice",
          component: "zeratul:status",
          summary: "S1 1.4ms, 2.3K ctx",
          latencyMs: 1.4,
          fallback: false
        }
      },
      {
        seq: 3,
        type: "turn_event",
        turnNumber: 1,
        event: {
          _tag: "SystemOneNotice",
          component: "zeratul:escalate",
          summary: "DEEP_FRONTIER: cross-file auth invariant",
          latencyMs: 2.1,
          fallback: false
        }
      },
      {
        seq: 4,
        type: "turn_event",
        turnNumber: 1,
        event: {
          _tag: "Delta",
          text: "Applied surgical fix.",
          turnId: "t1"
        }
      }
    ])

    expect(folded.latestZeratulStatus).toBe("S1 1.4ms, 2.3K ctx")
    const escalationItem = folded.items.find(
      (it) => it.kind === "system" && it.text === "Zeratul → System-Two"
    )
    expect(escalationItem).toBeDefined()
    expect(escalationItem?.detailText).toBe("DEEP_FRONTIER: cross-file auth invariant")
  })

  it("never duplicates assistant replies when Delta omits turnId and Done includes turnId, and tracks live turn activity", () => {
    const mid = foldLogEntriesIntoTranscript([], [], 0, [
      { seq: 1, type: "turn_start", turnNumber: 1, prompt: "Hi" },
      {
        seq: 2,
        type: "turn_event",
        turnNumber: 1,
        event: {
          _tag: "SystemOneNotice",
          component: "zeratul:status",
          summary: "S1 142ms, 567 ctx",
          latencyMs: 142,
          fallback: false
        }
      },
      {
        seq: 3,
        type: "turn_event",
        turnNumber: 1,
        event: { _tag: "ReasoningDelta", text: "Greeting the user." }
      }
    ])
    expect(mid.latestStatus).toBe("running")
    expect(mid.latestTurnActivity).toBe("Thinking · S1 142ms, 567 ctx")

    const afterDelta = foldLogEntriesIntoTranscript(mid.items, mid.approvals, mid.lastSeq, [
      {
        seq: 4,
        type: "turn_event",
        turnNumber: 1,
        event: { _tag: "Delta", text: "Hi! " }
      },
      {
        seq: 5,
        type: "turn_event",
        turnNumber: 1,
        event: { _tag: "Delta", text: "How can I help?" }
      }
    ])
    expect(afterDelta.items.filter((i) => i.kind === "assistant")).toHaveLength(1)
    expect(afterDelta.items.find((i) => i.kind === "assistant")?.text).toBe("Hi! How can I help?")

    const settled = foldLogEntriesIntoTranscript(
      afterDelta.items,
      afterDelta.approvals,
      afterDelta.lastSeq,
      [
        {
          seq: 6,
          type: "turn_event",
          turnNumber: 1,
          event: {
            _tag: "Done",
            turnId: "turn_01JXYZ_UNIQUE",
            text: "Hi! How can I help?"
          }
        },
        { seq: 7, type: "turn_complete", turnNumber: 1, status: "idle" }
      ]
    )
    const assistantItems = settled.items.filter((i) => i.kind === "assistant")
    expect(assistantItems).toHaveLength(1)
    expect(assistantItems[0]?.text).toBe("Hi! How can I help?")
    expect(assistantItems[0]?.streaming).toBe(false)
    expect(settled.latestTurnActivity).toBe("")
  })
})
