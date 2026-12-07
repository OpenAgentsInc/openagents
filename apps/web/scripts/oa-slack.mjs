#!/usr/bin/env node
// Firm reason: 4 (CLI utility in apps/web/scripts enabling Slack App Manifest generation, static plugin/skill validation, Slack-free local chat harness, sandbox snapshot warmup, and live Socket Mode listening).
import path from "node:path"
import readline from "node:readline"
import { buildOpenAgentsSlackAppManifest } from "@openagentsinc/shared/slack-agent.ts"
import { validateSlackAppDirectory, loadPersonaBundleFromDir } from "../src/server/slack/SlackJitSteering.ts"
import { makeSlackSocketModeManager } from "../src/server/slack/SlackSocketModeManager.ts"
import {
  probeAgentQSidecarStatus,
  readDesktopAgentQManifest
} from "../src/server/slack/SlackTurnBridge.ts"
import { makeSlackWebApiClient } from "../src/server/slack/SlackWebApiClient.ts"
import { makeSlackWorkspaceSnapshotsAndCacheService } from "../src/server/slack/SlackWorkspaceSnapshotsAndCache.ts"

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

const runCheck = () => {
  const rawTarget = process.argv[3]
  const targetDir = rawTarget ? path.resolve(process.cwd(), rawTarget) : process.cwd()
  console.log(`Checking ${targetDir}`)
  const res = validateSlackAppDirectory(targetDir)
  for (const w of res.warnings) {
    console.warn(`warning: ${w}`)
  }
  if (!res.valid) {
    for (const err of res.errors) {
      console.error(`✖ error: ${err}`)
    }
    console.error(
      `oa:slack check failed: Validation failed (${res.errors.length} error(s), ${res.pluginCount} plugin manifest(s), ${res.skillCount} skill directorie(s) checked).`
    )
    process.exit(1)
  }
  console.log(
    `✓ Validation passed (${res.pluginCount} plugin manifest(s), ${res.skillCount} skill directorie(s) checked).`
  )
}

const runSnapshotCreate = () => {
  if (process.env["OA_SKIP_SNAPSHOT"] === "1") {
    console.log("Skipping sandbox snapshot warmup (OA_SKIP_SNAPSHOT=1).")
    return
  }
  const snapSvc = makeSlackWorkspaceSnapshotsAndCacheService()
  const res = snapSvc.createOrReuseSnapshot({
    plugins: [
      {
        pluginName: "agent-browser",
        systemDependencies: ["gtk3"],
        npmDependencies: [{ package: "agent-browser", version: "1.0.0" }],
        postinstallCommands: ["agent-browser install"]
      }
    ],
    rebuildEpoch: process.env["SANDBOX_SNAPSHOT_REBUILD_EPOCH"]
  })
  console.log(
    `Sandbox snapshot create complete: runtime=${res.runtime} resolve_outcome=${res.resolveOutcome} cache_hit=${res.cacheHit} dependency_count=${res.dependencyCount} profile_hash=${res.profileHash} snapshot_id=${res.snapshotId}`
  )
}

const runDirectReply = async (prompt, actorLabel, historyLines = [], opts = {}) => {
  const persona = loadPersonaBundleFromDir(process.cwd())
  const personaPrefix = [persona.soulMd, persona.worldMd].filter(Boolean).join("\n")
  const contextText =
    historyLines.length > 0
      ? `${personaPrefix ? `${personaPrefix}\n\n` : ""}Prior conversation:\n${historyLines.join("\n")}\n\n[${actorLabel}]: ${prompt}`
      : `${personaPrefix ? `${personaPrefix}\n\n` : ""}[${actorLabel}]: ${prompt}`

  const qManifest = opts.localOnly ? null : readDesktopAgentQManifest()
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
              prompt: contextText,
              stream: false,
              syncUi: false
            }),
            signal: AbortSignal.timeout(
              Number(process.env["OA_SLACK_CHAT_TIMEOUT_MS"] ?? "60000")
            )
          }
        )
        if (tRes.ok) {
          const data = await tRes.json()
          return (data.reply ?? data.text ?? "").trim() || "_Done (Agent Q)._"
        }
      }
    } catch {
      // Fall through to Gemini / deterministic local CLI echo if offline
    }
  }

  const geminiKey = opts.localOnly
    ? ""
    : (process.env["GEMINI_API_KEY"] ?? process.env["GOOGLE_API_KEY"] ?? "").trim()
  if (geminiKey) {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: contextText }] }]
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

  return `[OpenAgents local-cli]: Received "${prompt}" (${historyLines.length} prior turn(s) in local session).`
}

const runChat = async () => {
  const localOnly = process.argv.includes("--local")
  const pIdx = process.argv.indexOf("-p")
  if (pIdx !== -1) {
    const oneShotPrompt = (process.argv[pIdx + 1] ?? "").trim()
    if (!oneShotPrompt) {
      console.error('Usage: pnpm --dir apps/web oa:slack chat -p "<message>" [--local]')
      process.exit(1)
    }
    const reply = await runDirectReply(oneShotPrompt, "local-cli", [], { localOnly })
    console.log(reply)
    process.exit(0)
  }

  const history = []
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: "oa-slack> "
  })
  console.log("Interactive OpenAgents local validation session started (type /exit to quit).")
  rl.prompt()
  for await (const line of rl) {
    const trimmed = line.trim()
    if (trimmed === "/exit" || trimmed === "exit" || trimmed === "quit") {
      rl.close()
      break
    }
    if (trimmed.length > 0) {
      const reply = await runDirectReply(trimmed, "local-cli", history)
      history.push(`User: ${trimmed}`, `Assistant: ${reply}`)
      console.log(reply)
    }
    rl.prompt()
  }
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
} else if (cmd === "check") {
  runCheck()
} else if (cmd === "chat") {
  await runChat()
} else if (cmd === "snapshot" && (process.argv[3] ?? "").trim().toLowerCase() === "create") {
  runSnapshotCreate()
} else if (cmd === "listen") {
  await runListen()
} else {
  console.log(
    [
      "Usage: pnpm --dir apps/web oa:slack <command>",
      "",
      "Commands:",
      "  manifest [--http]     Print ready-to-import Slack App Manifest YAML (Socket Mode default)",
      "  check [dir]           Validate SOUL/WORLD/DESCRIPTION, plugin manifests, and SKILL.md files",
      '  chat [-p "<prompt>"]  Run Slack-free interactive or one-shot local agent validation',
      "  snapshot create       Resolve and warm content-addressed sandbox runtime snapshot",
      "  listen                Connect live via Slack Socket Mode (SLACK_BOT_TOKEN + SLACK_APP_TOKEN)"
    ].join("\n")
  )
}
