// @vitest-environment happy-dom
import { Effect } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import {
  ModelPicker,
  buildModelPickerSections,
  formatComposerModelLabel,
  type ModelPickerOption
} from "@openagentsinc/ui/ai"

const SAMPLE_MODELS: ReadonlyArray<ModelPickerOption> = [
  {
    id: "agent-q/agent-q",
    name: "Agent Q",
    providerId: "agent-q",
    providerName: "OpenAgents",
    contextLimit: 262_144,
    outputLimit: 32_768,
    local: true,
    ready: true,
    disabled: false
  },
  {
    id: "google/gemini-4-neon",
    name: "Gemini 4 Neon",
    providerId: "google",
    providerName: "OpenAgents Cloud",
    contextLimit: 1_000_000,
    outputLimit: 65_536,
    disabled: true,
    disabledReason: "Agent Q only"
  },
  {
    id: "psionic/qwen4-35b-a3b",
    name: "Qwen4 35B-A3B",
    providerId: "psionic",
    providerName: "Local · Psionic",
    contextLimit: 262_144,
    outputLimit: 32_768,
    local: true,
    ready: false,
    disabled: true,
    disabledReason: "Agent Q only"
  }
]

describe("ModelPicker Agent Q lock (#14457)", () => {
  it("formats Agent Q composer label without redundant provider prefix", () => {
    expect(formatComposerModelLabel(SAMPLE_MODELS[0], "agent-q/agent-q")).toEqual({
      model: "Agent Q"
    })
    expect(formatComposerModelLabel(null, "agent-q/agent-q")).toEqual({
      model: "Agent Q"
    })
  })

  it("excludes disabled models from Favorites and Recent sections while keeping them visible in provider sections", () => {
    const sections = buildModelPickerSections({
      models: SAMPLE_MODELS,
      favorites: ["agent-q/agent-q", "google/gemini-4-neon"],
      recent: ["google/gemini-4-neon", "psionic/qwen4-35b-a3b"],
      query: ""
    })
    const favSection = sections.find((s) => s.key === "favorite")
    expect(favSection?.items.map((m) => m.id)).toEqual(["agent-q/agent-q"])
    expect(sections.find((s) => s.key === "recent")).toBeUndefined()
    expect(sections.find((s) => s.key === "provider:google")?.items[0]?.disabled).toBe(true)
    expect(sections.find((s) => s.key === "provider:psionic")?.items[0]?.disabled).toBe(true)
  })

  it("renders disabled rows with aria-disabled/data-disabled, hides fav/download buttons, and keeps only Agent Q selectable", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(ModelPicker, {
            open: true,
            selectedModel: "agent-q/agent-q",
            models: SAMPLE_MODELS,
            favoriteModels: [],
            recentModels: [],
            testId: "lock-model-picker"
          })
          yield* TestHost.settle

          yield* play
            .expect(Locator.testId("model-picker-row-agent-q/agent-q"))
            .toHaveAttribute("aria-selected", "true")
          yield* play
            .expect(Locator.testId("model-picker-row-google/gemini-4-neon"))
            .toHaveAttribute("aria-disabled", "true")
          yield* play
            .expect(Locator.testId("model-picker-row-google/gemini-4-neon"))
            .toHaveAttribute("disabled", "")
          yield* play
            .expect(Locator.testId("model-picker-row-psionic/qwen4-35b-a3b"))
            .toHaveAttribute("disabled", "")
          yield* play.expect(Locator.testId("model-picker-fav-google/gemini-4-neon")).toBeAbsent()
          yield* play.expect(Locator.testId("model-picker-fav-psionic/qwen4-35b-a3b")).toBeAbsent()
          yield* play.expect(Locator.testId("model-picker-fav-agent-q/agent-q")).toExist()
          yield* play.expect(Locator.testId("model-picker-download-local-btn")).toBeAbsent()

          // ArrowDown skips disabled rows and keeps Agent Q active
          yield* play.keydown(Locator.testId("model-picker-search"), "ArrowDown")
          yield* TestHost.settle
          yield* play
            .expect(Locator.testId("model-picker-row-agent-q/agent-q"))
            .toHaveAttribute("aria-selected", "true")
          yield* play
            .expect(Locator.testId("model-picker-row-google/gemini-4-neon"))
            .toHaveAttribute("aria-selected", "false")
        })
      ).pipe(Effect.provide(TestHost.layer()))
    )
  })
})
