import { describe, expect, it } from "vitest"
import {
  ACP_EMPTY_OPTION_SENTINEL,
  buildElicitationResponseFromAnswer,
  classifyProviderUsageLimit,
  decodeAcpChoiceValue,
  detectAntigravitySoftQuotaStop,
  encodeAcpChoiceValue,
  isDefaultAcpModelSentinel,
  normalizeAcpModelSelection,
  normalizeAntigravityPlanUpdate,
  normalizeAntigravityToolInvocation,
  parseAntigravityConfigOptions,
  parseAntigravityQuotaErrorReset,
  parseElicitationCreateQuestion,
  parseProviderDurationMs
} from "../src/provider-adapter-core.ts"

describe("Wave T3-N1 shared ACP elicitation, model sentinel, update_steps, and quota helpers (#14416)", () => {
  it("folds single-underscore <id>_other companion free-text fields into parent choice (#43233)", () => {
    const parsed = parseElicitationCreateQuestion({
      message: "Choose a deployment strategy",
      requestedSchema: {
        type: "object",
        properties: {
          q10: { title: "Region", type: "string", enum: ["us-east", "eu-west", "Other"] },
          q10_other: { title: "Custom region", type: "string" },
          q2: { title: "Strategy", type: "string", enum: ["canary", "blue-green"] },
          q2_other: { title: "Custom strategy", type: "string" }
        },
        required: ["q10"]
      }
    })

    // Numeric qN ordering (`q2` before `q10`) and `<id>_other` folded into parent
    expect(parsed.fields.map((f) => f.key)).toEqual(["q2", "q10"])
    expect(parsed.fields[0]?.companionKey).toBe("q2_other")
    expect(parsed.fields[1]?.companionKey).toBe("q10_other")

    // Custom free-text on optional `q2` routes to `q2_other` without invalid enum value on `q2`,
    // while custom free-text on `q10` (which has an `"Other"` option) sets `q10: "Other"` + `q10_other`!
    const res = buildElicitationResponseFromAnswer(parsed, {
      approved: true,
      answersByField: {
        q2: "rolling-shadow",
        q10: "ap-northeast-1"
      }
    })
    expect(res).toEqual({
      action: "accept",
      content: {
        q2_other: "rolling-shadow",
        q10: "Other",
        q10_other: "ap-northeast-1"
      }
    })
  })

  it("omits skipped optional boolean, choice, number, integer, and minLength>=1 text fields instead of sending empty string (#43380, #43251, #46667)", () => {
    const parsed = parseElicitationCreateQuestion({
      message: "Configure optional runtime flags",
      requestedSchema: {
        type: "object",
        properties: {
          confirm: { type: "boolean", title: "Enable telemetry" },
          env: { type: "string", enum: ["dev", "prod"], title: "Environment" },
          retries: { type: "integer", title: "Retries" },
          ratio: { type: "number", title: "Sample ratio" },
          nonEmptyNote: { type: "string", minLength: 1, title: "Non-empty note" },
          allowsBlankNote: { type: "string", title: "Optional blankable note" },
          requiredName: { type: "string", minLength: 1, title: "Service name" }
        },
        required: ["requiredName"]
      }
    })

    const accepted = buildElicitationResponseFromAnswer(parsed, {
      approved: true,
      answersByField: {
        confirm: "",
        env: "",
        retries: "",
        ratio: "",
        nonEmptyNote: "",
        allowsBlankNote: "",
        requiredName: "billing-api"
      }
    })

    expect(accepted).toEqual({
      action: "accept",
      content: {
        allowsBlankNote: "",
        requiredName: "billing-api"
      }
    })

    // Typed coercion for non-skipped values + cancel when integer receives float
    const typed = buildElicitationResponseFromAnswer(parsed, {
      approved: true,
      answersByField: {
        confirm: "false",
        env: "prod",
        retries: "3",
        ratio: "0.25",
        nonEmptyNote: "ship it",
        requiredName: "billing-api"
      }
    })
    expect(typed).toEqual({
      action: "accept",
      content: {
        confirm: false,
        env: "prod",
        retries: 3,
        ratio: 0.25,
        nonEmptyNote: "ship it",
        requiredName: "billing-api"
      }
    })

    const badInt = buildElicitationResponseFromAnswer(parsed, {
      approved: true,
      answersByField: {
        retries: "1.5",
        requiredName: "billing-api"
      }
    })
    expect(badInt).toEqual({ action: "cancel" })

    const missingRequired = buildElicitationResponseFromAnswer(parsed, {
      approved: true,
      answersByField: {
        requiredName: ""
      }
    })
    expect(missingRequired).toEqual({ action: "cancel" })
  })

  it("distinguishes literal empty string from _empty and _t3/empty sentinels (#46727, #46733)", () => {
    const encodedEmpty = encodeAcpChoiceValue("")
    const encodedLiteralUnderscore = encodeAcpChoiceValue("_empty")
    const encodedLiteralT3 = encodeAcpChoiceValue("_t3/empty")

    expect(encodedEmpty).toBe(ACP_EMPTY_OPTION_SENTINEL)
    expect(encodedLiteralUnderscore).not.toBe(encodedEmpty)
    expect(encodedLiteralT3).not.toBe(encodedEmpty)

    expect(decodeAcpChoiceValue(encodedEmpty, { hasLiteralUnderscoreEmpty: true })).toBe("")
    expect(decodeAcpChoiceValue("_t3/empty", { hasLiteralUnderscoreEmpty: true })).toBe("")
    expect(
      decodeAcpChoiceValue(encodedLiteralUnderscore, { hasLiteralUnderscoreEmpty: true })
    ).toBe("_empty")
    expect(decodeAcpChoiceValue("_empty", { hasLiteralUnderscoreEmpty: true })).toBe("_empty")
    expect(decodeAcpChoiceValue("_empty", { hasLiteralUnderscoreEmpty: false })).toBe("")

    const parsed = parseElicitationCreateQuestion({
      message: "Select sentinel",
      requestedSchema: {
        type: "object",
        properties: {
          token: {
            type: "string",
            oneOf: [
              { const: "", title: "Blank" },
              { const: "_empty", title: "Underscore empty" }
            ]
          }
        },
        required: ["token"]
      }
    })

    expect(
      buildElicitationResponseFromAnswer(parsed, {
        approved: true,
        selectedOption: encodedEmpty
      })
    ).toEqual({ action: "accept", content: { token: "" } })

    expect(
      buildElicitationResponseFromAnswer(parsed, {
        approved: true,
        selectedOption: encodedLiteralUnderscore
      })
    ).toEqual({ action: "accept", content: { token: "_empty" } })
  })

  it("validates minItems and maxItems on multi-select elicitation fields and disambiguates duplicate choice titles (#48334, #48427)", () => {
    const parsed = parseElicitationCreateQuestion({
      message: "Select 2 to 3 targets",
      requestedSchema: {
        type: "object",
        properties: {
          targets: {
            type: "array",
            minItems: 2,
            maxItems: 3,
            items: {
              anyOf: [
                { const: "aws_prod", title: "Production" },
                { const: "gcp_prod", title: "Production" },
                { const: "staging", title: "Staging" },
                { const: "dev", title: "Dev" }
              ]
            }
          }
        },
        required: ["targets"]
      }
    })

    expect(parsed.fields[0]?.multiSelect).toBe(true)
    expect(parsed.fields[0]?.options).toEqual([
      "Production [aws_prod]",
      "Production [gcp_prod]",
      "Staging",
      "Dev"
    ])

    // Too few (< minItems 2) -> cancel
    expect(
      buildElicitationResponseFromAnswer(parsed, {
        approved: true,
        selectedOptions: ["Production [aws_prod]"]
      })
    ).toEqual({ action: "cancel" })

    // Too many (> maxItems 3) -> cancel
    expect(
      buildElicitationResponseFromAnswer(parsed, {
        approved: true,
        selectedOptions: [
          "Production [aws_prod]",
          "Production [gcp_prod]",
          "Staging",
          "Dev"
        ]
      })
    ).toEqual({ action: "cancel" })

    // Valid disambiguated selection resolves back to underlying `const` values
    expect(
      buildElicitationResponseFromAnswer(parsed, {
        approved: true,
        selectedOptions: ["Production [gcp_prod]", "Staging"]
      })
    ).toEqual({
      action: "accept",
      content: { targets: ["gcp_prod", "staging"] }
    })
  })

  it("normalizes case-insensitive Default model sentinel to undefined (#48754)", () => {
    expect(isDefaultAcpModelSentinel("Default")).toBe(true)
    expect(isDefaultAcpModelSentinel(" default ")).toBe(true)
    expect(isDefaultAcpModelSentinel("")).toBe(true)
    expect(isDefaultAcpModelSentinel("gemini-3.1-pro")).toBe(false)

    expect(normalizeAcpModelSelection("Default")).toBeUndefined()
    expect(normalizeAcpModelSelection("DEFAULT")).toBeUndefined()
    expect(normalizeAcpModelSelection("  gemini-3.1-pro  ")).toBe("gemini-3.1-pro")

    const cfg = parseAntigravityConfigOptions([
      {
        id: "model",
        currentValue: "Default",
        options: [
          { value: "Default", name: "Default" },
          { value: "gemini-3.1-pro", name: "Gemini 3.1 Pro" }
        ]
      }
    ])
    expect(cfg.currentModel).toBeNull()
    expect(cfg.models.map((m) => m.id)).toEqual(["gemini-3.1-pro"])
  })

  it("maps Antigravity update_steps tool calls into normalized plan checklist entries and recognizes swarm add (#41923, #42649)", () => {
    const plan = normalizeAntigravityPlanUpdate({
      sessionUpdate: "tool_call",
      title: "Run update_steps",
      rawInput: {
        steps: [
          { title: "Inspect upstream schema", status: "done" },
          { title: "Implement lifecycle fixes", status: "in_progress" },
          { title: "Run verification gates", status: "pending" }
        ]
      }
    })
    expect(plan).not.toBeNull()
    expect(plan?.entries).toEqual([
      { content: "Inspect upstream schema", status: "completed" },
      { content: "Implement lifecycle fixes", status: "in_progress" },
      { content: "Run verification gates", status: "pending" }
    ])

    const swarmTask = normalizeAntigravityToolInvocation({
      rawTitle: "Run swarm",
      rawInput: {
        action: "add",
        name: "reviewer",
        n: 3,
        model: "gemini-3.1-pro",
        brief: "Audit auth boundaries"
      }
    })
    expect(swarmTask.isSubagentTask).toBe(true)
    expect(swarmTask.toolName).toBe("Task")
    expect(swarmTask.title).toBe("Swarm @reviewer-1..3")
    expect(swarmTask.input["worker_count"]).toBe(3)
    expect(swarmTask.input["model"]).toBe("gemini-3.1-pro")
  })

  it("parses JSON-structured quotaResetTimeStamp, Go quotaResetDelay, and multi-line Resets in strings (#47723, #42339)", () => {
    const nowMs = Date.parse("2026-12-07T08:00:00Z")
    expect(parseProviderDurationMs("500µs")).toBe(1)
    expect(parseProviderDurationMs("4m42s")).toBe(282_000)

    const jsonLimit = classifyProviderUsageLimit({
      provider: "google",
      nowMs,
      body: {
        error: {
          code: 429,
          status: "RESOURCE_EXHAUSTED",
          message: "You have exhausted your capacity on this model.",
          details: [
            {
              "@type": "type.googleapis.com/google.rpc.ErrorInfo",
              reason: "QUOTA_EXHAUSTED",
              metadata: {
                model: "gemini-3.1-pro",
                quotaResetDelay: "4m42s",
                quotaResetTimeStamp: "2026-12-07T08:04:42Z"
              }
            }
          ]
        }
      }
    })
    expect(jsonLimit).not.toBeNull()
    expect(jsonLimit?.scope).toBe("quota_exhausted")
    expect(jsonLimit?.resetAtMs).toBe(Date.parse("2026-12-07T08:04:42Z"))
    expect(jsonLimit?.retryAfterMs).toBe(282_000)

    const softMultiLine = detectAntigravitySoftQuotaStop(
      "⚠️ You have exhausted your quota on this model.\nResets in 2h 15m.",
      nowMs
    )
    expect(softMultiLine).not.toBeNull()
    expect(softMultiLine?.retryAfterMs).toBe((2 * 3600 + 15 * 60) * 1000)
    expect(softMultiLine?.resetAtMs).toBe(nowMs + (2 * 3600 + 15 * 60) * 1000)

    const goMapReset = parseAntigravityQuotaErrorReset({
      text: "rpc error: code = ResourceExhausted desc = map[model:gemini-3.1-pro quotaResetDelay:1m30s reason:MODEL_CAPACITY_EXHAUSTED]",
      nowMs
    })
    expect(goMapReset?.scope).toBe("capacity")
    expect(goMapReset?.retryAfterMs).toBe(90_000)
    expect(goMapReset?.resetAtMs).toBe(nowMs + 90_000)
  })
})
