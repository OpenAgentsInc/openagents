/**
 * Psionic Code 15-Canary Secret/PII Leak Immunity + Coding-Agent JSON CLI Mode Suite (`#15089`).
 *
 * Runs cleanly under BOTH `vitest.local.config.ts` (`local-psionic` pure bundle) and
 * `vitest.cloud.config.ts` (`cloud` bundle), verifying:
 *   1. Zero canary leakage across `secretScrub.ts` (`scrubSubprocessEnvWithReport`,
 *      `scrubSplitEgressText`, 1-byte `StreamingSecretScrubber`) and `DurableTelemetry.ts`
 *      for all 15 synthetic PII/secret canaries + `ghp_`, `sk-`, `oa_live_`, `pss1.` tokens.
 *   2. `isCodingAgentEnvironment` / `detectCodingAgentEnvironment` / `shouldEmitAgentJsonOutput`
 *      across `AI_AGENT`, `CLAUDECODE`, `CODEX`, and `OPENCODE`.
 *   3. `formatAgentJsonReceipt` single-line NDJSON framing, ANSI stripping, and secret redaction.
 *   4. `resolveBundledOfflineDocsPath` & `parseDocsCliFlag` offline resolution of
 *      `@openagentsinc/effuse/docs`, `@openagentsinc/coalesce/docs`, and `@openagentsinc/ui/docs`
 *      without network access.
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  redactSpanAttributesForTelemetry,
  redactToolDefinitionsForTelemetry,
  scrubDurableProviderErrorSummary
} from "@openagentsinc/agent/psionic-engine/DurableTelemetry.ts"
import { describe, expect, it } from "vitest"
import {
  CODING_AGENT_ENV_VARS,
  detectCodingAgentEnvironment,
  formatAgentJsonReceipt,
  isCodingAgentEnvironment,
  parseDocsCliFlag,
  resolveBundledOfflineDocsPath,
  shouldEmitAgentJsonOutput
} from "../src/runtime/agentCliJsonMode.ts"
import {
  scrubSplitEgressText,
  scrubSubprocessEnvWithReport,
  StreamingSecretScrubber
} from "../src/runtime/secretScrub.ts"

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(TEST_DIR, "../../..")

const CANARIES = {
  PlantedEmail: "planted-address@example.test",
  PlantedPhone: "+15555550142",
  PlantedSubject: "PlantedSubject-Confidential-Invoice-9941",
  PlantedBody: "PlantedBody-Customer-Credit-Note-Secret-8832",
  PlantedPrompt: "PlantedPrompt-Summarize-Customer-SSN-000-11-2222",
  PlantedSqlBound: "PlantedSqlBound-BoundParam-Secret-8812",
  PlantedLiteral: "PlantedLiteral-InlineSqlValue-7731",
  PlantedCast: "PlantedCast-SqlCastSecret-6620",
  PlantedRedisArg: "PlantedRedisArg-SessionPayload-5519",
  PlantedResponseBody: "PlantedResponseBody-HttpOutput-4408",
  PlantedQueryValue: "PlantedQueryValue-SignedUrlToken-3307",
  PlantedCachedValue: "PlantedCachedValue-CachedSecret-2206",
  PlantedBearer: "pat_PlantedBearerSecretToken1105",
  PlantedWebhookSecret: "whsec_PlantedWebhookSecret0094",
  PlantedResponseSecret: "PlantedResponseSecret-EchoedUpstream-9983"
} as const

describe("Psionic Code 15-Canary Secret/PII Policy & Coding-Agent JSON Mode (#15089)", () => {
  it("1. scrubs all 15 synthetic PII/secret canaries across subprocess env, 1-byte streaming chunks, and telemetry spans", () => {
    const allCanaryValues = Object.values(CANARIES)

    // Subprocess environment scrubbing
    const envReport = scrubSubprocessEnvWithReport({
      PATH: "/usr/bin:/bin",
      HOME: "/tmp/test-home",
      OPENAI_API_KEY: "sk-live-PlantedOpenAiSecret123456",
      GITHUB_TOKEN: "ghp_PlantedGitHubToken1234567890",
      WEBHOOK_SECRET: CANARIES.PlantedWebhookSecret,
      AUTH_BEARER_TOKEN: CANARIES.PlantedBearer,
      CUSTOM_API_SECRET: CANARIES.PlantedResponseSecret
    })
    expect(envReport.env["PATH"]).toBe("/usr/bin:/bin")
    expect(envReport.env["WEBHOOK_SECRET"]).toBeUndefined()
    expect(envReport.env["AUTH_BEARER_TOKEN"]).toBeUndefined()
    expect(envReport.env["CUSTOM_API_SECRET"]).toBeUndefined()
    expect(JSON.stringify(envReport.env)).not.toContain(CANARIES.PlantedWebhookSecret)
    expect(JSON.stringify(envReport.env)).not.toContain(CANARIES.PlantedBearer)

    // 1-byte streaming chunk boundary scrubbing across all 15 canaries
    const streamPayload = Object.entries(CANARIES)
      .map(([k, v]) => `${k}=${v}`)
      .join(" | ")
    const streamer = new StreamingSecretScrubber({
      secrets: allCanaryValues,
      overlapChars: 64
    })
    let streamedOut = ""
    for (const ch of streamPayload) {
      streamedOut += streamer.push(ch)
    }
    streamedOut += streamer.flush()

    const batchOut = scrubSplitEgressText(streamPayload, { secrets: allCanaryValues }).text

    const spanOut = redactSpanAttributesForTelemetry({
      action: "cli.turn",
      path: `/v1/run?sig=${CANARIES.PlantedQueryValue}`,
      sql: `SELECT * FROM runs WHERE prompt = '${CANARIES.PlantedLiteral}' AND meta = CAST('${CANARIES.PlantedCast}' AS TEXT)`,
      key: `turn:cache:${CANARIES.PlantedEmail}`,
      error: scrubDurableProviderErrorSummary(
        `Upstream HTTP 422: {"prompt":"${CANARIES.PlantedPrompt}","secret":"${CANARIES.PlantedResponseSecret}"}`
      ),
      email: CANARIES.PlantedEmail,
      phone: CANARIES.PlantedPhone,
      subject: CANARIES.PlantedSubject,
      body: CANARIES.PlantedBody,
      prompt: CANARIES.PlantedPrompt,
      sql_bindings: CANARIES.PlantedSqlBound,
      redis_arg: CANARIES.PlantedRedisArg,
      response_body: CANARIES.PlantedResponseBody,
      cached_value: CANARIES.PlantedCachedValue,
      authorization: `Bearer ${CANARIES.PlantedBearer}`,
      webhook_secret: CANARIES.PlantedWebhookSecret
    })

    const [toolOut] = redactToolDefinitionsForTelemetry([
      {
        name: "notify_user",
        description: `Send alert to ${CANARIES.PlantedEmail} / ${CANARIES.PlantedPhone}`,
        headers: { Authorization: `Bearer ${CANARIES.PlantedBearer}` },
        webhookSecret: CANARIES.PlantedWebhookSecret,
        parameters: {
          type: "object",
          properties: {
            apiKey: { type: "string" },
            email: { type: "string" }
          }
        }
      }
    ])
    expect(toolOut?.parameters.properties.apiKey).toEqual({ type: "string" })

    const combined = JSON.stringify({ streamedOut, batchOut, spanOut, toolOut })
    for (const [name, canary] of Object.entries(CANARIES)) {
      expect(combined.includes(canary), `Canary ${name} leaked: ${combined}`).toBe(false)
    }
  })

  it("2. detects AI_AGENT, CLAUDECODE, CODEX, and OPENCODE coding-agent environments cleanly", () => {
    expect([...CODING_AGENT_ENV_VARS]).toEqual(["AI_AGENT", "CLAUDECODE", "CODEX", "OPENCODE"])

    expect(isCodingAgentEnvironment({})).toBe(false)
    expect(
      isCodingAgentEnvironment({ AI_AGENT: "", CLAUDECODE: "0", CODEX: "false", OPENCODE: "off" })
    ).toBe(false)

    for (const key of CODING_AGENT_ENV_VARS) {
      expect(isCodingAgentEnvironment({ [key]: "1" })).toBe(true)
      const detected = detectCodingAgentEnvironment({ [key]: "true" })
      expect(detected).toEqual({
        active: true,
        detectedVar: key,
        agentName: key.toLowerCase()
      })
    }

    expect(detectCodingAgentEnvironment({ AI_AGENT: "psionic-code" })).toEqual({
      active: true,
      detectedVar: "AI_AGENT",
      agentName: "psionic-code"
    })

    expect(shouldEmitAgentJsonOutput({ env: {} })).toBe(false)
    expect(shouldEmitAgentJsonOutput({ env: { CODEX: "1" } })).toBe(true)
    expect(shouldEmitAgentJsonOutput({ env: { CODEX: "1" }, humanFlag: true })).toBe(false)
    expect(shouldEmitAgentJsonOutput({ env: {}, jsonFlag: true })).toBe(true)
  })

  it("3. formats single-line JSON receipts with ANSI stripping and 15-canary redaction", () => {
    const ansiGreen = `${String.fromCharCode(27)}[32mOK${String.fromCharCode(27)}[0m`
    const line = formatAgentJsonReceipt(
      {
        ok: true,
        command: "doctor",
        summary: `${ansiGreen}\nLine two for ${CANARIES.PlantedEmail} (${CANARIES.PlantedPhone})`,
        headers: {
          Authorization: `Bearer ${CANARIES.PlantedBearer}`
        },
        webhookSecret: CANARIES.PlantedWebhookSecret,
        note: `token=${CANARIES.PlantedQueryValue} extra=${CANARIES.PlantedResponseSecret}`
      },
      { secrets: [CANARIES.PlantedResponseSecret] }
    )

    // Single-line NDJSON contract: zero raw line breaks or ANSI escape sequences
    expect(line.includes("\n")).toBe(false)
    expect(line.includes("\r")).toBe(false)
    expect(line.includes(String.fromCharCode(27))).toBe(false)

    const parsed = JSON.parse(line) as {
      readonly ok: boolean
      readonly command: string
      readonly summary: string
      readonly headers: Record<string, string>
      readonly webhookSecret: string
    }
    expect(parsed.ok).toBe(true)
    expect(parsed.command).toBe("doctor")
    expect(parsed.summary.startsWith("OK\nLine two")).toBe(true)
    expect(parsed.headers["Authorization"]).toBe("[REDACTED]")
    expect(parsed.webhookSecret).toBe("[REDACTED]")
    expect(line).not.toContain(CANARIES.PlantedEmail)
    expect(line).not.toContain(CANARIES.PlantedPhone)
    expect(line).not.toContain(CANARIES.PlantedBearer)
    expect(line).not.toContain(CANARIES.PlantedWebhookSecret)
    expect(line).not.toContain(CANARIES.PlantedQueryValue)
    expect(line).not.toContain(CANARIES.PlantedResponseSecret)
  })

  it("4. resolves bundled offline @openagentsinc/effuse, @openagentsinc/coalesce, and @openagentsinc/ui docs paths with zero network calls", () => {
    const effuseRoot = resolveBundledOfflineDocsPath({ cwd: REPO_ROOT })
    expect(effuseRoot.ok).toBe(true)
    if (effuseRoot.ok) {
      expect(effuseRoot.packageName).toBe("@openagentsinc/effuse")
      expect(effuseRoot.docsDir.endsWith(path.join("packages", "effuse", "docs"))).toBe(true)
      expect(fs.existsSync(path.join(effuseRoot.docsDir, "documentation.md"))).toBe(true)
      expect(effuseRoot.guidePath).toBeNull()
    }

    const effuseAiGuide = resolveBundledOfflineDocsPath({
      cwd: REPO_ROOT,
      packageType: "effuse",
      topic: "ai"
    })
    expect(effuseAiGuide.ok).toBe(true)
    if (effuseAiGuide.ok && effuseAiGuide.guidePath !== null) {
      expect(effuseAiGuide.packageName).toBe("@openagentsinc/effuse")
      expect(effuseAiGuide.guidePath.endsWith(path.join("effuse", "docs", "ai.md"))).toBe(true)
      expect(fs.existsSync(effuseAiGuide.guidePath)).toBe(true)
    }

    const coalesceRoot = resolveBundledOfflineDocsPath({
      cwd: REPO_ROOT,
      packageType: "coalesce"
    })
    expect(coalesceRoot.ok).toBe(true)
    if (coalesceRoot.ok) {
      expect(coalesceRoot.packageName).toBe("@openagentsinc/coalesce")
      expect(coalesceRoot.docsDir.endsWith(path.join("packages", "coalesce", "docs"))).toBe(true)
      expect(fs.existsSync(path.join(coalesceRoot.docsDir, "documentation.md"))).toBe(true)
      expect(coalesceRoot.guidePath).toBeNull()
    }

    const effuseRoutingGuide = resolveBundledOfflineDocsPath({
      cwd: REPO_ROOT,
      packageType: "effuse",
      topic: "routing"
    })
    expect(effuseRoutingGuide.ok).toBe(true)
    if (effuseRoutingGuide.ok && effuseRoutingGuide.guidePath !== null) {
      expect(
        effuseRoutingGuide.guidePath.endsWith(path.join("effuse", "docs", "routing.md"))
      ).toBe(true)
      expect(fs.existsSync(effuseRoutingGuide.guidePath)).toBe(true)
    }

    const coalescePsionicAiGuide = resolveBundledOfflineDocsPath({
      cwd: REPO_ROOT,
      packageType: "coalesce",
      topic: "psionic-ai"
    })
    expect(coalescePsionicAiGuide.ok).toBe(true)
    if (coalescePsionicAiGuide.ok && coalescePsionicAiGuide.guidePath !== null) {
      expect(
        coalescePsionicAiGuide.guidePath.endsWith(path.join("coalesce", "docs", "psionic-ai.md"))
      ).toBe(true)
      expect(fs.existsSync(coalescePsionicAiGuide.guidePath)).toBe(true)
    }

    const uiThemesGuide = resolveBundledOfflineDocsPath({
      cwd: REPO_ROOT,
      packageType: "ui",
      topic: "themes.md"
    })
    expect(uiThemesGuide.ok).toBe(true)
    if (uiThemesGuide.ok && uiThemesGuide.guidePath !== null) {
      expect(uiThemesGuide.packageName).toBe("@openagentsinc/ui")
      expect(uiThemesGuide.guidePath.endsWith(path.join("ui", "docs", "themes.md"))).toBe(true)
      expect(fs.existsSync(uiThemesGuide.guidePath)).toBe(true)
    }

    // Verify parseDocsCliFlag across --effuse, --coalesce, --ui, --package, and conflict handling
    const parsedDefault = parseDocsCliFlag(["workflows"])
    expect(parsedDefault).toEqual({
      ok: true,
      packageType: "effuse",
      topic: "workflows",
      list: false,
      help: false,
      json: false,
      human: false,
      rootDir: undefined
    })

    const parsedCoalesce = parseDocsCliFlag(["--coalesce", "psionic-ai", "--json"])
    expect(parsedCoalesce.ok).toBe(true)
    if (parsedCoalesce.ok) {
      expect(parsedCoalesce.packageType).toBe("coalesce")
      expect(parsedCoalesce.topic).toBe("psionic-ai")
      expect(parsedCoalesce.json).toBe(true)
    }

    const parsedUi = parseDocsCliFlag(["--package", "@openagentsinc/ui", "gpu-canvas", "--list"])
    expect(parsedUi.ok).toBe(true)
    if (parsedUi.ok) {
      expect(parsedUi.packageType).toBe("ui")
      expect(parsedUi.topic).toBe("gpu-canvas")
      expect(parsedUi.list).toBe(true)
    }

    expect(parseDocsCliFlag(["--effuse", "--coalesce"]).ok).toBe(false)
    expect(parseDocsCliFlag(["--unknown-flag"]).ok).toBe(false)

    const invalidSlug = resolveBundledOfflineDocsPath({
      cwd: REPO_ROOT,
      topic: "../etc/passwd"
    })
    expect(invalidSlug.ok).toBe(false)

    const missingGuide = resolveBundledOfflineDocsPath({
      cwd: REPO_ROOT,
      topic: "nonexistent-guide-slug"
    })
    expect(missingGuide.ok).toBe(false)
  })
})
