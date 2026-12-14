import { describe, expect, it } from "vitest"
import {
  buildPsionicSpecContextSnippets,
  createQwen4WorkspaceContextTracker,
  normalizeOpenAiPredictionField,
  normalizePsionicRequestBody
} from "../src/index.ts"

describe("Psionic Inkling RC-10F prediction & spec_context_snippets wiring (psionic#1260)", () => {
  it("normalizes OpenAI prediction from string, object, and content-part array without prompt inflation", () => {
    expect(normalizeOpenAiPredictionField("export const x = 1;\n")).toEqual({
      type: "content",
      content: "export const x = 1;\n"
    })

    expect(
      normalizeOpenAiPredictionField({
        type: "content",
        content: [
          { type: "text", text: "function add(a: number, b: number) {\n" },
          { type: "text", text: "  return a + b;\n}\n" }
        ]
      })
    ).toEqual({
      type: "content",
      content: [
        { type: "text", text: "function add(a: number, b: number) {\n" },
        { type: "text", text: "  return a + b;\n}\n" }
      ]
    })

    expect(normalizeOpenAiPredictionField("")).toBeUndefined()
    expect(normalizeOpenAiPredictionField({ type: "content", content: [] })).toBeUndefined()
  })

  it("tracks read/edit/write tool completions per session and injects bounded spec_context_snippets into Inkling requests", () => {
    const tracker = createQwen4WorkspaceContextTracker()
    expect(
      tracker.recordToolCompletion("sess-ink-1", {
        tool: "read_file",
        input: { path: "src/engine.ts" },
        result: "   1 | export function runEngine(step: number): number {\n   2 |   return step * 2\n   3 | }\n"
      })
    ).toBe(true)

    expect(
      tracker.recordToolCompletion("sess-ink-2", {
        tool: "write_file",
        input: { path: "src/other-session.ts", content: "const SECRET_OTHER_SESSION = 999\n" },
        result: "ok"
      })
    ).toBe(true)

    const s1 = tracker.getSnippets("sess-ink-1")
    expect(s1).toHaveLength(1)
    expect(s1[0]?.path).toBe("src/engine.ts")
    expect(s1[0]?.content).toContain("export function runEngine")

    const normalized = normalizePsionicRequestBody(
      {
        model: "inkling-2-mini",
        messages: [{ role: "user", content: "Refactor runEngine to add 1" }],
        prediction: {
          type: "content",
          content: "export function runEngine(step: number): number {\n  return step * 2 + 1\n}\n"
        }
      },
      {
        reasoningEffort: "medium",
        deterministic: true,
        workspaceSnippets: s1
      }
    )

    expect(normalized["messages"]).toEqual([{ role: "user", content: "Refactor runEngine to add 1" }])
    expect(normalized["prediction"]).toEqual({
      type: "content",
      content: "export function runEngine(step: number): number {\n  return step * 2 + 1\n}\n"
    })
    expect(normalized["spec_context_snippets"]).toEqual([
      {
        path: "src/engine.ts",
        content: "export function runEngine(step: number): number {\n  return step * 2\n}"
      }
    ])

    tracker.clearSession("sess-ink-1")
    expect(tracker.getSnippets("sess-ink-1")).toEqual([])
  })

  it("caps packed spec_context_snippets strictly within the byte budget", () => {
    const huge = "x".repeat(40 * 1024)
    const packed = buildPsionicSpecContextSnippets(
      [
        { path: "a.ts", action: "read", content: huge, updatedAtMs: 20 },
        { path: "b.ts", action: "edit", content: huge, updatedAtMs: 10 }
      ],
      16 * 1024
    )
    const totalBytes = Buffer.byteLength(JSON.stringify(packed), "utf8")
    expect(packed.length).toBeGreaterThanOrEqual(1)
    expect(totalBytes).toBeLessThanOrEqual(16 * 1024 + 64)
  })
})
