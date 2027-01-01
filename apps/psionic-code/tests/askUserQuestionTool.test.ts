import { describe, expect, it } from "vitest"
import { validateAskUserQuestionInput } from "../src/tools/askUserQuestionTool.ts"

describe("validateAskUserQuestionInput", () => {
  it("accepts canonical structured questions payload", () => {
    const res = validateAskUserQuestionInput({
      questions: [
        {
          question: "Which backend?",
          header: "Backend",
          options: [{ label: "Local Metal" }, { label: "Cloud" }]
        }
      ]
    })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.value.questions).toHaveLength(1)
      expect(res.value.questions[0]?.options.map((o) => o.label)).toEqual(["Local Metal", "Cloud"])
    }
  })

  it("normalizes flat shorthand { question, options: string[] } emitted by local models", () => {
    const res = validateAskUserQuestionInput({
      question: "Yes — I'm here. What would you like me to do?",
      options: [
        "Fetch/read an arXiv paper",
        "Make a code change",
        "Answer a question",
        "Something else"
      ]
    })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.value.questions).toHaveLength(1)
      expect(res.value.questions[0]?.header).toBe("Question")
      expect(res.value.questions[0]?.options).toHaveLength(4)
      expect(res.value.questions[0]?.options[0]?.label).toBe("Fetch/read an arXiv paper")
    }
  })

  it("still rejects fewer than 2 options, duplicate labels, and explicit empty header", () => {
    expect(
      validateAskUserQuestionInput({
        question: "Only one?",
        options: ["Yes"]
      }).ok
    ).toBe(false)

    expect(
      validateAskUserQuestionInput({
        questions: [
          {
            question: "Empty header?",
            header: "",
            options: [{ label: "A" }, { label: "B" }]
          }
        ]
      }).ok
    ).toBe(false)

    expect(
      validateAskUserQuestionInput({
        question: "Dupes?",
        options: ["Same", "same"]
      }).ok
    ).toBe(false)
  })
})
