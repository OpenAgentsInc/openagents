import { describe, expect, it } from "vitest"
import { shouldExtractMemoriesForTurn } from "../src/memory/extraction.ts"

describe("Verified Memory extraction guards", () => {
  it("never scrapes # zeratul.handoff.v1 briefs or embedded JSDoc comments", () => {
    const handoffPrompt = [
      "# zeratul.handoff.v1 -> PQ4A",
      "source: Live ZCT1",
      "",
      "## Task",
      "Fix OAuth token refresh race.",
      "",
      "## Top Ranked Files",
      "### apps/web/confect/tables/providerAccountSecrets.ts (L1-L24)",
      "/**",
      " * NEVER exposed via any public Convex query or mutation.",
      " */",
      "// Never run this in production code."
    ].join("\n")

    expect(
      shouldExtractMemoriesForTurn({
        sessionId: "ses_zeratul_1",
        turnNumber: 1,
        userPrompt: handoffPrompt,
        assistantResponse: "Done."
      })
    ).toBe(false)
  })

  it("never extracts fenced code blocks or JSDoc/inline comments as user memory", () => {
    const promptWithCode = [
      "Please inspect this snippet:",
      "```ts",
      "/* NEVER expose this key in public queries */",
      "// Do not edit this generated file directly",
      "export const SECRET = 'x'",
      "```",
      "* NEVER exposed via any public endpoint."
    ].join("\n")

    expect(
      shouldExtractMemoriesForTurn({
        sessionId: "ses_code_1",
        turnNumber: 1,
        userPrompt: promptWithCode,
        assistantResponse: "Checked."
      })
    ).toBe(false)
  })

  it("never saves one-off eval tool/file-disabling constraints into global user memory", () => {
    for (const prompt of [
      "Do not run tools. Just explain the algorithm.",
      "Don't edit files or run commands for this question.",
      "Do not read the files yourself — use the snippet below."
    ]) {
      expect(
        shouldExtractMemoriesForTurn({
          sessionId: "ses_eval_1",
          turnNumber: 1,
          userPrompt: prompt,
          assistantResponse: "Explained."
        })
      ).toBe(false)
    }
  })

  it("still extracts genuine standing user workflow preferences", () => {
    expect(
      shouldExtractMemoriesForTurn({
        sessionId: "ses_pref_1",
        turnNumber: 1,
        userPrompt: "Always use bun instead of npm in my workflows.",
        assistantResponse: "Noted."
      })
    ).toBe(true)
  })
})
