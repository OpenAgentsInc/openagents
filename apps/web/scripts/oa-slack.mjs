#!/usr/bin/env node
// Firm reason: 4 (CLI utility in apps/web/scripts enabling 1-command headless Slack App Manifest generation and live Socket Mode + Agent Q / Cloud listening for instant workspace testing).
import { buildOpenAgentsSlackAppManifest } from "@openagentsinc/shared/slack-agent.ts"
import { makeSlackSocketModeManager } from "../src/server/slack/SlackSocketModeManager.ts"
import {
  probeAgentQSidecarStatus,
  readDesktopAgentQManifest
} from "../src/server/slack/SlackTurnBridge.ts"
import { makeSlackWebApiClient } from "../src/server/slack/SlackWebApiClient.ts"

const cmd = (process.argv[2] ?? "help").trim().toLowerCase()

const runManifest = () => {
  const origin = (process.env["OA_PUBLIC_ORIGIN"] ?? "https://openagents.com").trim()
  const manifest = buildOpenAgentsSlackAppManifest({
    publicOrigin: origin,
    appName: "OpenAgents",
    botDisplayName: "OpenAgents"
  })
  const mode = process.argv.includes("--http") ? "http" : "socket"
  process.stdout.write(mode === "http" ? manifest.httpWebhookYaml : manifest.socketModeYaml)
}

const runDirectReply = async (prompt, actorLabel) => {
  const qManifest = readDesktopAgentQManifest()
  if (qManifest) {
    try {
      const sRes = await fetch(`${qManifest.baseUrl}/v1/agent-q/sessions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${qManifest.bearerToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          ...(qManifest.activeCwd ? { cwd: qManifest.activeCwd } : {}),
          syncUi: false
        }),
        signal: AbortSignal.timeout(5_000)
      })
      if (sRes.ok) {
        const { sessionId } = await sRes.json()
        const tRes = await fetch(
          `${qManifest.baseUrl}/v1/agent-q/sessions/${encodeURIComponent(sessionId)}/turns`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${qManifest.bearerToken}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              prompt: `[Slack ${actorLabel}]: ${prompt}`,
              stream: false,
              syncUi: false
            }),
            signal: AbortSignal.timeout(180_000)
          }
        )
        if (tRes.ok) {
          const data = await tRes.json()
          return (data.reply ?? data.text ?? "").trim() || "_Done (Agent Q)._"
        }
      }
    } catch {
      // Fall through to Gemini / OpenRouter if configured
    }
  }

  const geminiKey = (process.env["GEMINI_API_KEY"] ?? process.env["GOOGLE_API_KEY"] ?? "").trim()
  if (geminiKey) {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: `[Slack ${actorLabel}]: ${prompt}` }] }]
        }),
        signal: AbortSignal.timeout(30_000)
      }
    )
    if (res.ok) {
      const json = await res.json()
      const text = json.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? ""
      if (text.trim()) return text.trim()
    }
  }

  return "OpenAgents Slack Agent is connected! Start OpenAgents Desktop (for $0.00 local Agent Q) or run `pnpm --dir apps/web dev` for full Project & Cloud execution."
}

const runListen = async () => {
  const botToken = (process.env["OA_SLACK_BOT_TOKEN"] ?? process.env["SLACK_BOT_TOKEN"] ?? "").trim()
  const appToken = (process.env["OA_SLACK_APP_TOKEN"] ?? process.env["SLACK_APP_TOKEN"] ?? "").trim()
  if (!botToken || !appToken) {
    console.error(
      "Missing tokens. Run with:\n  SLACK_BOT_TOKEN=xoxb-... SLACK_APP_TOKEN=xapp-... pnpm --dir apps/web oa:slack listen\nOr generate your Slack App Manifest first with:\n  pnpm --dir apps/web oa:slack manifest"
    )
    process.exit(1)
  }

  const slackApi = makeSlackWebApiClient()
  const identity = await slackApi.authTest(botToken)
  const sidecar = await probeAgentQSidecarStatus()
  console.log(
    `[oa-slack] Authenticated as @${identity.botUserName} (${identity.botUserId}) in Slack workspace "${identity.slackTeamName}" (${identity.slackTeamId})`
  )
  console.log(
    `[oa-slack] Execution backend: ${sidecar.available ? `Local Agent Q (${sidecar.baseUrl}, $0.00)` : "Cloud / Direct"}`
  )

  const activeThreads = new Set()
  const sock = makeSlackSocketModeManager({
    slackApi,
    handlers: {
      onEventsApi: async (_teamId, payload) => {
        const ev = payload["event"] ?? {}
        if (ev["bot_id"] || ev["subtype"]) return
        const userId = String(ev["user"] ?? "")
        if (!userId || userId === identity.botUserId) return
        const channelId = String(ev["channel"] ?? "")
        const ts = String(ev["ts"] ?? "")
        const threadTs = typeof ev["thread_ts"] === "string" ? ev["thread_ts"] : ts
        const text = String(ev["text"] ?? "")
        const isDm = ev["channel_type"] === "im" || channelId.startsWith("D")
        const mentioned = ev["type"] === "app_mention" || text.includes(`<@${identity.botUserId}>`)
        const threadKey = `${channelId}:${threadTs}`

        if (ev["type"] === "message" && mentioned && !isDm) return
        if (!mentioned && !isDm && !activeThreads.has(threadKey)) return

        activeThreads.add(threadKey)
        const cleanPrompt = text
          .replace(new RegExp(`<@${identity.botUserId}>`, "gi"), "")
          .trim()
        const user = await slackApi.getUserInfo(botToken, userId)
        const actor = user?.displayName ?? userId
        console.log(`[oa-slack] ${actor} in ${channelId}: ${cleanPrompt}`)

        const working = await slackApi.postMessage(botToken, {
          channel: channelId,
          threadTs,
          text: `_@${identity.botUserName} is working…_`
        })
        const reply = await runDirectReply(cleanPrompt || "Hello", actor)
        await slackApi.updateMessage(botToken, {
          channel: channelId,
          ts: working.ts,
          text: reply
        })
      },
      onInteractive: async () => undefined,
      onSlashCommand: async (_teamId, params) => ({
        response_type: "ephemeral",
        text: `*OpenAgents (@${identity.botUserName})* is connected via Socket Mode in *${identity.slackTeamName}* (${sidecar.available ? "Agent Q $0.00 online" : "ready"}). Command: \`${params.get("text") || "status"}\``
      })
    }
  })

  const status = await sock.startForTeam(identity.slackTeamId, appToken)
  if (!status.connected) {
    console.error(`[oa-slack] Failed to open Socket Mode WebSocket: ${status.error}`)
    process.exit(1)
  }
  console.log(`[oa-slack] Live Socket Mode connected! Tag @${identity.botUserName} in Slack (Ctrl+C to stop).`)
  process.on("SIGINT", () => {
    sock.stopAll()
    process.exit(0)
  })
}

if (cmd === "manifest") {
  runManifest()
} else if (cmd === "listen") {
  await runListen()
} else {
  console.log(
    [
      "Usage: pnpm --dir apps/web oa:slack <command>",
      "",
      "Commands:",
      "  manifest [--http]   Print ready-to-import Slack App Manifest YAML (Socket Mode default)",
      "  listen              Connect live via Slack Socket Mode (SLACK_BOT_TOKEN + SLACK_APP_TOKEN)"
    ].join("\n")
  )
}
