// Firm reason: 1 (Outbound Slack Socket Mode WebSocket connection supervisor enabling zero-tunnel local, Desktop, and firewalled self-hosted Slack Agent operation).
import type { SlackWebApiClient } from "./SlackWebApiClient.ts"

export interface MinimalWebSocket {
  onopen: ((ev: unknown) => void) | null
  onmessage: ((ev: { readonly data: unknown }) => void) | null
  onerror: ((ev: unknown) => void) | null
  onclose: ((ev: { readonly code?: number; readonly reason?: string }) => void) | null
  send: (data: string) => void
  close: (code?: number, reason?: string) => void
  readonly readyState: number
}

export type WebSocketFactory = (url: string) => MinimalWebSocket

export interface SocketModeEnvelopeHandlers {
  readonly onEventsApi: (
    teamId: string,
    payload: Record<string, unknown>
  ) => Promise<void>
  readonly onInteractive: (
    teamId: string,
    payload: Record<string, unknown>
  ) => Promise<void>
  readonly onSlashCommand: (
    teamId: string,
    params: URLSearchParams
  ) => Promise<Record<string, unknown> | null>
}

interface ActiveSocketEntry {
  readonly teamId: string
  appToken: string
  ws: MinimalWebSocket | null
  connected: boolean
  stopped: boolean
  lastError: string | null
  reconnectTimer: ReturnType<typeof setTimeout> | null
  reconnectAttempts: number
}

const defaultWebSocketFactory: WebSocketFactory = (url) => {
  const GlobalWs = (globalThis as unknown as { WebSocket?: new (u: string) => MinimalWebSocket })
    .WebSocket
  if (!GlobalWs) {
    throw new Error("Global WebSocket is unavailable in this Node runtime (Node >= 22 required)")
  }
  return new GlobalWs(url)
}

export interface SlackSocketModeManager {
  readonly startForTeam: (teamId: string, appToken: string) => Promise<{
    readonly connected: boolean
    readonly error: string | null
  }>
  readonly stopForTeam: (teamId: string) => void
  readonly stopAll: () => void
  readonly getStatus: (teamId: string) => {
    readonly connected: boolean
    readonly lastError: string | null
  }
}

export const makeSlackSocketModeManager = (deps: {
  readonly slackApi: SlackWebApiClient
  readonly handlers: SocketModeEnvelopeHandlers
  readonly webSocketFactory?: WebSocketFactory | undefined
  readonly autoReconnect?: boolean | undefined
}): SlackSocketModeManager => {
  const wsFactory = deps.webSocketFactory ?? defaultWebSocketFactory
  const autoReconnect = deps.autoReconnect ?? true
  const entries = new Map<string, ActiveSocketEntry>()

  const clearTimer = (entry: ActiveSocketEntry) => {
    if (entry.reconnectTimer !== null) {
      clearTimeout(entry.reconnectTimer)
      entry.reconnectTimer = null
    }
  }

  const scheduleReconnect = (entry: ActiveSocketEntry) => {
    if (!autoReconnect || entry.stopped) return
    clearTimer(entry)
    const delayMs = Math.min(15_000, 1_000 * Math.pow(2, Math.min(4, entry.reconnectAttempts)))
    entry.reconnectAttempts += 1
    entry.reconnectTimer = setTimeout(() => {
      entry.reconnectTimer = null
      if (!entry.stopped) {
        void connectEntry(entry)
      }
    }, delayMs)
  }

  const handleRawFrame = async (entry: ActiveSocketEntry, rawData: string) => {
    let frame: Record<string, unknown>
    try {
      frame = JSON.parse(rawData) as Record<string, unknown>
    } catch {
      return
    }

    const type = String(frame["type"] ?? "")
    if (type === "hello") {
      entry.connected = true
      entry.lastError = null
      entry.reconnectAttempts = 0
      return
    }

    if (type === "disconnect") {
      entry.connected = false
      if (entry.ws) {
        try {
          entry.ws.close()
        } catch {
          // ignore
        }
      }
      scheduleReconnect(entry)
      return
    }

    const envelopeId = typeof frame["envelope_id"] === "string" ? frame["envelope_id"] : ""
    const payload =
      frame["payload"] && typeof frame["payload"] === "object"
        ? (frame["payload"] as Record<string, unknown>)
        : {}

    if (type === "slash_commands") {
      const params = new URLSearchParams()
      for (const [k, v] of Object.entries(payload)) {
        if (typeof v === "string") params.set(k, v)
      }
      let responseBody: Record<string, unknown> | null = null
      try {
        responseBody = await deps.handlers.onSlashCommand(entry.teamId, params)
      } catch (err) {
        entry.lastError = err instanceof Error ? err.message : String(err)
      }
      if (envelopeId && entry.ws && entry.ws.readyState === 1) {
        entry.ws.send(
          JSON.stringify(
            responseBody ? { envelope_id: envelopeId, payload: responseBody } : { envelope_id: envelopeId }
          )
        )
      }
      return
    }

    // Immediately ACK envelope_id within milliseconds so Slack never times out or retries
    if (envelopeId && entry.ws && entry.ws.readyState === 1) {
      entry.ws.send(JSON.stringify({ envelope_id: envelopeId }))
    }

    if (type === "events_api") {
      await deps.handlers.onEventsApi(entry.teamId, payload).catch((err) => {
        entry.lastError = err instanceof Error ? err.message : String(err)
      })
    } else if (type === "interactive") {
      await deps.handlers.onInteractive(entry.teamId, payload).catch((err) => {
        entry.lastError = err instanceof Error ? err.message : String(err)
      })
    }
  }

  const connectEntry = async (
    entry: ActiveSocketEntry
  ): Promise<{ readonly connected: boolean; readonly error: string | null }> => {
    try {
      const wsUrl = await deps.slackApi.openSocketConnection(entry.appToken)
      if (entry.stopped) {
        return { connected: false, error: "Stopped" }
      }
      const ws = wsFactory(wsUrl)
      entry.ws = ws

      return await new Promise((resolve) => {
        let settled = false
        const settle = (connected: boolean, error: string | null) => {
          if (settled) return
          settled = true
          resolve({ connected, error })
        }

        const openTimeout = setTimeout(() => {
          settle(entry.connected, entry.lastError)
        }, 4_000)

        ws.onopen = () => {
          entry.connected = true
          entry.lastError = null
          entry.reconnectAttempts = 0
          clearTimeout(openTimeout)
          settle(true, null)
        }

        ws.onmessage = (ev) => {
          const text =
            typeof ev.data === "string"
              ? ev.data
              : Buffer.isBuffer(ev.data)
                ? ev.data.toString("utf8")
                : String(ev.data ?? "")
          void handleRawFrame(entry, text)
        }

        ws.onerror = () => {
          entry.lastError = "Socket Mode WebSocket error"
          clearTimeout(openTimeout)
          settle(false, entry.lastError)
        }

        ws.onclose = () => {
          entry.connected = false
          clearTimeout(openTimeout)
          settle(false, entry.lastError)
          if (!entry.stopped) {
            scheduleReconnect(entry)
          }
        }
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      entry.connected = false
      entry.lastError = msg
      scheduleReconnect(entry)
      return { connected: false, error: msg }
    }
  }

  return {
    startForTeam: async (teamId, appToken) => {
      const cleanToken = appToken.trim()
      if (!cleanToken.startsWith("xapp-")) {
        return {
          connected: false,
          error: "Socket Mode requires a Slack App-Level Token starting with xapp-"
        }
      }
      const prev = entries.get(teamId)
      if (prev) {
        prev.stopped = true
        clearTimer(prev)
        try {
          prev.ws?.close()
        } catch {
          // ignore
        }
      }
      const entry: ActiveSocketEntry = {
        teamId,
        appToken: cleanToken,
        ws: null,
        connected: false,
        stopped: false,
        lastError: null,
        reconnectTimer: null,
        reconnectAttempts: 0
      }
      entries.set(teamId, entry)
      return connectEntry(entry)
    },

    stopForTeam: (teamId) => {
      const entry = entries.get(teamId)
      if (!entry) return
      entry.stopped = true
      entry.connected = false
      clearTimer(entry)
      try {
        entry.ws?.close()
      } catch {
        // ignore
      }
      entries.delete(teamId)
    },

    stopAll: () => {
      for (const teamId of [...entries.keys()]) {
        const entry = entries.get(teamId)
        if (!entry) continue
        entry.stopped = true
        clearTimer(entry)
        try {
          entry.ws?.close()
        } catch {
          // ignore
        }
      }
      entries.clear()
    },

    getStatus: (teamId) => {
      const entry = entries.get(teamId)
      return {
        connected: Boolean(entry?.connected),
        lastError: entry?.lastError ?? null
      }
    }
  }
}
