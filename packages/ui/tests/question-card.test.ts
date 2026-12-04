// Firm reason: 6 (Unit tests for @openagentsinc/ui QuestionCard conditional visibility and field helpers)
import { describe, expect, it } from "vitest"
import {
  evaluateQuestionFieldVisible,
  type QuestionFieldProp
} from "@openagentsinc/ui/ai"

describe("QuestionCard conditional visibility (evaluateQuestionFieldVisible)", () => {
  it("hides fields marked hidden: true regardless of answers", () => {
    const field: QuestionFieldProp = {
      key: "secret_default",
      type: "string",
      hidden: true
    }
    expect(evaluateQuestionFieldVisible(field, {})).toBe(false)
    expect(evaluateQuestionFieldVisible(field, { mode: "advanced" })).toBe(false)
  })

  it("evaluates AND conditions across string, boolean, number, and multiselect values", () => {
    const field: QuestionFieldProp = {
      key: "custom_host",
      type: "string",
      when: [
        { key: "mode", op: "eq", value: "self_hosted" },
        { key: "features", op: "eq", value: "tls" },
        { key: "skip_verify", op: "neq", value: true }
      ]
    }

    // Unanswered referenced fields evaluate to false for both eq and neq
    expect(evaluateQuestionFieldVisible(field, {})).toBe(false)
    expect(
      evaluateQuestionFieldVisible(field, { mode: "self_hosted", features: ["tls"] })
    ).toBe(false)

    // Matching all three conditions shows the field
    expect(
      evaluateQuestionFieldVisible(field, {
        mode: "self_hosted",
        features: ["auth", "tls"],
        skip_verify: false
      })
    ).toBe(true)

    // Failing neq hides the field
    expect(
      evaluateQuestionFieldVisible(field, {
        mode: "self_hosted",
        features: ["tls"],
        skip_verify: true
      })
    ).toBe(false)

    // Failing multiselect eq hides the field
    expect(
      evaluateQuestionFieldVisible(field, {
        mode: "self_hosted",
        features: ["auth"],
        skip_verify: false
      })
    ).toBe(false)
  })

  it("evaluates neq against multiselect arrays", () => {
    const field: QuestionFieldProp = {
      key: "fallback_note",
      type: "string",
      when: [{ key: "targets", op: "neq", value: "ios" }]
    }

    expect(evaluateQuestionFieldVisible(field, { targets: [] })).toBe(false)
    expect(evaluateQuestionFieldVisible(field, { targets: ["desktop", "web"] })).toBe(true)
    expect(evaluateQuestionFieldVisible(field, { targets: ["desktop", "ios"] })).toBe(false)
  })
})
