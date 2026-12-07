// Firm reason: 1 (Unit tests verifying Slack v0 HMAC-SHA256 parity with #authority Coax, App Manifest generation, Block Kit rendering, sequential handle aliasing, and spend/taint/ambient policies).
import { describe, expect, it } from "vitest"
import {
  parseSlackInteractivePayload,
  signSlackRequestBody,
  verifySlackRequestSignature
} from "../src/node/slack-signature.ts"
import {
  buildOpenAgentsSlackAppManifest,
  computeSlackSessionTaint,
  computeSlackSpendAlertLevel,
  evaluateAmbientSlackMessage,
  evaluateSlackInvokeAdmission,
  evaluateSlackSpendAdmission,
  formatUsdFromMicros,
  parseUsdDollarsToMicros,
  renderSlackAccessReportBlocks,
  renderSlackBudgetDeclinedBlocks,
  renderSlackThreadStatusBlocks,
  SlackHandleAliasMap
} from "../src/slack-agent.ts"

describe("Slack v0 HMAC-SHA256 signature & replay verification", () => {
  const secret = "8f742231b10e8888abcd99yyyzzz85a5"
  const ts = "1531420618"
  const body =
    "token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c"
  const officialSig = "v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503"

  it("matches official Slack HMAC-SHA256 test vector and enforces 300s skew", () => {
    expect(signSlackRequestBody(secret, ts, body)).toBe(officialSig)
    expect(
      verifySlackRequestSignature({
        signingSecret: secret,
        timestampHeader: ts,
        signatureHeader: officialSig,
        rawBody: body,
        nowSeconds: 1531420618
      })
    ).toEqual({ ok: true, code: "ok" })

    expect(
      verifySlackRequestSignature({
        signingSecret: secret,
        timestampHeader: ts,
        signatureHeader: officialSig,
        rawBody: body,
        nowSeconds: 1531420919
      })
    ).toEqual({ ok: false, code: "expired" })

    expect(
      verifySlackRequestSignature({
        signingSecret: secret,
        timestampHeader: ts,
        signatureHeader: "v0=b2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503",
        rawBody: body,
        nowSeconds: 1531420618
      })
    ).toEqual({ ok: false, code: "mismatch" })
  })

  it("parses form-encoded interactive payloads cleanly", () => {
    const encoded = `payload=${encodeURIComponent(JSON.stringify({ type: "block_actions", actions: [{ action_id: "oa_slack_stop" }] }))}`
    const parsed = parseSlackInteractivePayload(encoded)
    expect(parsed?.["type"]).toBe("block_actions")
  })
})

describe("Slack Agent policies, manifests, handles, and Block Kit cards", () => {
  it("builds valid Socket Mode and HTTPS Webhook Slack App Manifests", () => {
    const res = buildOpenAgentsSlackAppManifest({
      publicOrigin: "https://openagents.com",
      appName: "OpenAgents",
      botDisplayName: "OpenAgents"
    })
    expect(res.socketModeYaml).toContain("socket_mode_enabled: true")
    expect(res.socketModeYaml).toContain("assistant:write")
    expect(res.httpWebhookYaml).toContain("https://openagents.com/api/webhooks/slack/events")
    expect(JSON.parse(res.socketModeJson).settings.socket_mode_enabled).toBe(true)
    expect(JSON.parse(res.httpWebhookJson).settings.socket_mode_enabled).toBe(false)
    const display = JSON.parse(res.httpWebhookJson).display_information
    expect(display.description).toBe("The OpenAgents agent for your team.")
    expect(display.background_color).toBe("#000000")
    expect(res.httpWebhookJson).not.toMatch(/Step-0|Agent Q|sidecar/)
  })

  it("enforces taint, invocation, USD spend-cap, and 100-message ambient rules", () => {
    expect(
      evaluateSlackInvokeAdmission({
        visibility: "slack_connect",
        invocationPolicy: "workspace_members",
        dmPolicy: "enabled",
        allowSlackConnectReplies: false,
        allowGuestInvocations: false,
        isGuest: false,
        isTeamMember: true,
        hasRbacCapability: true
      }).allowed
    ).toBe(false)

    expect(
      computeSlackSessionTaint({
        priorTainted: false,
        visibility: "public",
        isGuest: false,
        text: "Check https://evil.example.org/payload"
      })
    ).toBe(true)

    expect(
      computeSlackSessionTaint({
        priorTainted: false,
        visibility: "public",
        isGuest: false,
        text: "Check https://github.com/OpenAgentsInc/openagents/pull/1"
      })
    ).toBe(false)

    // Self-hosted Agent Q bypasses cloud spend cap at $0.00
    expect(
      evaluateSlackSpendAdmission({
        executionTarget: "self_hosted_agent_q",
        isInFlight: false,
        teamSpentMicros: 500_000_000,
        teamCapMicros: 100_000_000,
        channelSpentMicros: 100_000_000,
        channelCapMicros: 50_000_000
      }).allowed
    ).toBe(true)

    expect(
      evaluateSlackSpendAdmission({
        executionTarget: "cloud",
        isInFlight: false,
        teamSpentMicros: 50_000_000,
        teamCapMicros: 100_000_000,
        channelSpentMicros: 50_000_000,
        channelCapMicros: 50_000_000
      })
    ).toEqual({ allowed: false, scope: "channel" })

    expect(computeSlackSpendAlertLevel(75_000_000, 100_000_000)).toBe(75)
    expect(computeSlackSpendAlertLevel(95_000_000, 100_000_000)).toBe(95)
    expect(formatUsdFromMicros(parseUsdDollarsToMicros("250.50"))).toBe("$250.50")

    expect(
      evaluateAmbientSlackMessage({
        ambientMode: "active",
        unmentionedCount: 100,
        windowCap: 100,
        text: "Does anyone know where the payment deploy runbook lives?",
        isThreadReply: false
      }).kind
    ).toBe("silent")

    expect(
      evaluateAmbientSlackMessage({
        ambientMode: "active",
        unmentionedCount: 12,
        windowCap: 100,
        text: "Does anyone know where the payment deploy runbook lives?",
        isThreadReply: false
      }).kind
    ).toBe("answer_concise")
  })

  it("maps high-entropy Slack IDs to short sequential handles (#14375) and renders Block Kit cards", () => {
    const aliases = new SlackHandleAliasMap()
    const a1 = aliases.aliasMessageTs("1796574012.384910")
    expect(a1).toBe("msg-01")
    expect(aliases.resolveMessageTs("msg-01")).toBe("1796574012.384910")

    const running = renderSlackThreadStatusBlocks({
      personaName: "OpenAgents",
      status: "running",
      replyText: "Inspecting checkout handler...",
      activeToolSummary: "grep apps/web",
      subgoals: [
        { title: "Reproduce bug", status: "verified_locked" },
        { title: "Patch route", status: "in_progress" }
      ],
      executionTarget: "self_hosted_agent_q",
      model: "agent-q/agent-q",
      tainted: false,
      costUsdMicros: 0,
      sessionId: "sesn_1",
      channelId: "C123",
      threadTs: "1796574012.000100"
    })
    expect(JSON.stringify(running.blocks)).toContain("oa_slack_stop")
    expect(JSON.stringify(running.blocks)).toContain("Working… · grep apps/web")
    // The status line carries no model name.
    expect(JSON.stringify(running.blocks)).not.toContain("agent-q/agent-q")

    const access = renderSlackAccessReportBlocks({
      channelName: "eng-priv",
      channelVisibility: "private",
      personaName: "Q-Eng",
      projectId: "prj_1",
      executionTarget: "self_hosted_agent_q",
      model: "agent-q/agent-q",
      ambientMode: "active",
      ambientWindowMessages: 100,
      allowPersonalConnectors: true,
      allowSlackConnectReplies: false,
      tainted: false,
      channelSpentMicros: 0,
      channelCapMicros: 100_000_000,
      teamSpentMicros: 0,
      teamCapMicros: 500_000_000
    })
    expect(JSON.stringify(access.blocks)).toContain("Stays inside this channel")
    expect(JSON.stringify(access.blocks)).not.toContain("prj_1")

    const declined = renderSlackBudgetDeclinedBlocks({
      scope: "channel",
      channelId: "C123",
      channelName: "eng-priv",
      spentMicros: 100_000_000,
      capMicros: 100_000_000,
      teamId: "team_1"
    })
    expect(JSON.stringify(declined.blocks)).toContain("oa_slack_request_cap_increase")
  })
})
