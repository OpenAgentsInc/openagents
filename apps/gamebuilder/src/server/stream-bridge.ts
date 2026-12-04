/**
 * Live Twitch IRC read-only WebSocket bridge (`wss://irc-ws.chat.twitch.tv:443`)
 * forwarding cooldown-protected stream chat triggers into an active world.
 */

import WebSocket from "ws"
import type { StreamTrigger } from "@openagentsinc/worlds"

export interface ParsedStreamChat {
  readonly source: "twitch" | "demo" | "system"
  readonly channel: string
  readonly sender: string
  readonly badge?: string | undefined
  readonly text: string
  readonly trigger?: StreamTrigger | undefined
}

const VALID_TRIGGERS: ReadonlyArray<StreamTrigger> = ["!drop", "!lowgrav", "!night", "!solar"]

export const detectStreamTrigger = (text: string): StreamTrigger | undefined => {
  const trimmed = text.trim().toLowerCase()
  for (const t of VALID_TRIGGERS) {
    if (trimmed === t || trimmed.startsWith(`${t} `)) return t
  }
  return undefined
}

export class TwitchBridgeManager {
  private readonly connections = new Map<string, { channel: string; ws: WebSocket }>()

  getConnectedChannel(worldId: string): string | null {
    return this.connections.get(worldId)?.channel ?? null
  }

  disconnect(worldId: string): void {
    const existing = this.connections.get(worldId)
    if (!existing) return
    this.connections.delete(worldId)
    try {
      existing.ws.close()
    } catch {
      // ignore
    }
  }

  disconnectAll(): void {
    for (const worldId of Array.from(this.connections.keys())) {
      this.disconnect(worldId)
    }
  }

  connect(
    worldId: string,
    rawChannel: string,
    onChat: (msg: ParsedStreamChat) => void
  ): { readonly channel: string } {
    this.disconnect(worldId)
    const channel = rawChannel.trim().toLowerCase().replace(/^#/, "").replace(/[^a-z0-9_]/g, "")
    if (!channel) {
      throw new Error("Invalid Twitch channel name")
    }

    const ws = new WebSocket("wss://irc-ws.chat.twitch.tv:443")
    this.connections.set(worldId, { channel, ws })

    ws.on("open", () => {
      const anonNick = `justinfan${10000 + Math.floor(Math.random() * 89999)}`
      ws.send("CAP REQ :twitch.tv/tags")
      ws.send("PASS SCHMOOPIIE")
      ws.send(`NICK ${anonNick}`)
      ws.send(`JOIN #${channel}`)
    })

    ws.on("message", (buf) => {
      const text = buf.toString("utf8")
      for (const line of text.split("\r\n")) {
        if (!line) continue
        if (line.startsWith("PING")) {
          ws.send(line.replace("PING", "PONG"))
          continue
        }
        const privIdx = line.indexOf(" PRIVMSG #")
        if (privIdx < 0) continue
        const msgStart = line.indexOf(" :", privIdx)
        if (msgStart < 0) continue
        const chatText = line.slice(msgStart + 2).trim()
        let sender = "TwitchViewer"
        let badge: string | undefined
        const displayMatch = /display-name=([^; ]+)/.exec(line)
        if (displayMatch?.[1]) {
          sender = displayMatch[1]
        } else {
          const userMatch = /:([^!]+)!\S+ PRIVMSG/.exec(line)
          if (userMatch?.[1]) sender = userMatch[1]
        }
        if (line.includes("subscriber=1")) badge = "SUB"
        else if (line.includes("mod=1")) badge = "MOD"

        const trigger = detectStreamTrigger(chatText)
        onChat({
          source: "twitch",
          channel,
          sender,
          ...(badge !== undefined ? { badge } : {}),
          text: chatText.slice(0, 200),
          ...(trigger !== undefined ? { trigger } : {})
        })
      }
    })

    ws.on("error", () => {
      // Non-fatal
    })

    ws.on("close", () => {
      const cur = this.connections.get(worldId)
      if (cur?.ws === ws) {
        this.connections.delete(worldId)
      }
    })

    return { channel }
  }
}
