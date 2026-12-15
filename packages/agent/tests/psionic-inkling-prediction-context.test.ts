import { describe, expect, it } from "vitest"
import {
  buildPsionicCoaxSymbols,
  buildPsionicSpecContextSnippets,
  createQwen4WorkspaceContextTracker,
  normalizeOpenAiPredictionField,
  normalizePsionicQwen4RequestBody,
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

  it("extracts bounded coax_symbols from .coax workspace snippets and attaches them to Qwen4/PQ4A requests (psionic#1262)", () => {
    const coaxSnippets = [
      {
        path: "runtime/pay/fee_mod.coax",
        action: "read" as const,
        content: [
          '#module "fee_mod";',
          "#export FeeBand, sat_clamp_i64, band_bps;",
          "FeeBand :: enum u8 { tier_zero; tier_std; tier_vip; }",
          "Vec2 :: struct { x: int = 0; y: f32 = 1.0f32; }"
        ].join("\n"),
        updatedAtMs: 100
      },
      {
        path: "runtime/pay/quote.coax",
        action: "edit" as const,
        content: '#load "fee_mod.coax" as fm;\nquote :: () -> int { return 0; }\n',
        updatedAtMs: 200
      },
      {
        path: "src/ignore.ts",
        action: "read" as const,
        content: "export interface Ignored { a: number }",
        updatedAtMs: 300
      }
    ]

    expect(buildPsionicCoaxSymbols([coaxSnippets[2]!])).toBeUndefined()
    expect(buildPsionicCoaxSymbols(coaxSnippets)).toEqual({
      structs: { Vec2: ["x", "y"] },
      enums: { FeeBand: ["tier_zero", "tier_std", "tier_vip"] },
      modules: { fm: ["FeeBand", "sat_clamp_i64", "band_bps"] }
    })

    const req = normalizePsionicQwen4RequestBody(
      {
        model: "qwen4-35b-a3b",
        messages: [{ role: "user", content: "Write quote_fee_bps" }],
        response_format: { type: "grammar", grammar: "coax-v1" }
      },
      {
        deterministic: true,
        workspaceSnippets: coaxSnippets
      }
    )
    expect(req["coax_symbols"]).toEqual({
      structs: { Vec2: ["x", "y"] },
      enums: { FeeBand: ["tier_zero", "tier_std", "tier_vip"] },
      modules: { fm: ["FeeBand", "sat_clamp_i64", "band_bps"] }
    })

    // Preserves explicit caller-provided coax_symbols without overwriting
    const explicit = normalizePsionicQwen4RequestBody(
      {
        model: "qwen4-35b-a3b",
        messages: [{ role: "user", content: "hi" }],
        coax_symbols: { modules: { custom: ["only_me"] } }
      },
      { deterministic: true, workspaceSnippets: coaxSnippets }
    )
    expect(explicit["coax_symbols"]).toEqual({ modules: { custom: ["only_me"] } })
  })
})
