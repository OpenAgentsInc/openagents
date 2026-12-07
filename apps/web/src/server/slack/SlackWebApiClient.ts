// Firm reason: 1 (Typed Slack Web API, OAuth v2, Assistant Split-View, and Socket Mode connection client with bounded HTTP timeouts for @openagentsinc/web).
import type { SlackChannelVisibility } from "@openagentsinc/shared/slack-agent.ts"

const DEFAULT_SLACK_API_BASE = "https://slack.com/api"
const SLACK_HTTP_TIMEOUT_MS = 10_000

export class SlackApiError extends Error {
  readonly _tag = "SlackApiError"
  readonly method: string
  readonly slackError: string
  readonly status: number

  constructor(method: string, slackError: string, status = 502) {
    super(`Slack API ${method} failed: ${slackError}`)
    this.name = "SlackApiError"
    this.method = method
    this.slackError = slackError
    this.status = status
  }
}

export interface SlackAuthIdentity {
  readonly slackTeamId: string
  readonly slackTeamName: string
  readonly botUserId: string
  readonly botUserName: string
  readonly botAppId?: string | undefined
}

export interface SlackRemoteChannelInfo {
  readonly channelId: string
  readonly name: string
  readonly visibility: SlackChannelVisibility
  readonly isMember: boolean
}

export interface SlackRemoteUserInfo {
  readonly userId: string
  readonly displayName: string
  readonly email?: string | undefined
  readonly isGuest: boolean
  readonly isBot: boolean
}

export interface SlackPostMessageResult {
  readonly channel: string
  readonly ts: string
}

export interface SlackWebApiClientOptions {
  readonly apiBaseUrl?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export interface SlackWebApiClient {
  readonly authTest: (botToken: string) => Promise<SlackAuthIdentity>
  readonly openSocketConnection: (appToken: string) => Promise<string>
  readonly exchangeOAuthV2Code: (opts: {
    readonly clientId: string
    readonly clientSecret: string
    readonly code: string
    readonly redirectUri: string
  }) => Promise<{
    readonly botToken: string
    readonly slackTeamId: string
    readonly slackTeamName: string
    readonly botUserId: string
    readonly appId?: string | undefined
  }>
  readonly listConversations: (botToken: string) => Promise<ReadonlyArray<SlackRemoteChannelInfo>>
  readonly getConversationInfo: (
    botToken: string,
    channelId: string
  ) => Promise<SlackRemoteChannelInfo | null>
  readonly getUserInfo: (botToken: string, userId: string) => Promise<SlackRemoteUserInfo | null>
  readonly postMessage: (
    botToken: string,
    payload: {
      readonly channel: string
      readonly text: string
      readonly threadTs?: string | undefined
      readonly blocks?: ReadonlyArray<Record<string, unknown>> | undefined
    }
  ) => Promise<SlackPostMessageResult>
  readonly updateMessage: (
    botToken: string,
    payload: {
      readonly channel: string
      readonly ts: string
      readonly text: string
      readonly blocks?: ReadonlyArray<Record<string, unknown>> | undefined
    }
  ) => Promise<SlackPostMessageResult>
  readonly postEphemeral: (
    botToken: string,
    payload: {
      readonly channel: string
      readonly user: string
      readonly text: string
      readonly threadTs?: string | undefined
      readonly blocks?: ReadonlyArray<Record<string, unknown>> | undefined
    }
  ) => Promise<void>
  readonly setAssistantThreadStatus: (
    botToken: string,
    payload: {
      readonly channelId: string
      readonly threadTs: string
      readonly status: string
    }
  ) => Promise<void>
  readonly setAssistantSuggestedPrompts: (
    botToken: string,
    payload: {
      readonly channelId: string
      readonly threadTs: string
      readonly title: string
      readonly prompts: ReadonlyArray<{ readonly title: string; readonly message: string }>
    }
  ) => Promise<void>
  readonly publishAppHomeView: (
    botToken: string,
    payload: {
      readonly userId: string
      readonly view: Record<string, unknown>
    }
  ) => Promise<void>
  readonly unfurlSharedLinks: (
    botToken: string,
    payload: {
      readonly channel: string
      readonly ts: string
      readonly unfurls: Record<string, unknown>
    }
  ) => Promise<void>
  readonly joinPublicChannel: (botToken: string, channelId: string) => Promise<boolean>
  readonly getUserDndInfo: (
    botToken: string,
    userId: string
  ) => Promise<{ readonly snoozeEnabled: boolean; readonly dndEnabled: boolean; readonly nextDndEndTs?: number | undefined } | null>
}

const classifyChannelVisibility = (ch: Record<string, unknown>): SlackChannelVisibility => {
  if (ch["is_im"] === true) return "dm"
  if (ch["is_ext_shared"] === true || ch["is_org_shared"] === true) return "slack_connect"
  if (ch["is_private"] === true || ch["is_group"] === true || ch["is_mpim"] === true) {
    return "private"
  }
  return "public"
}

export const makeSlackWebApiClient = (opts?: SlackWebApiClientOptions): SlackWebApiClient => {
  const baseUrl = (opts?.apiBaseUrl ?? process.env["OA_SLACK_API_BASE_URL"] ?? DEFAULT_SLACK_API_BASE)
    .trim()
    .replace(/\/+$/, "")
  const fetchFn = opts?.fetchImpl ?? fetch

  const callJson = async (
    method: string,
    token: string,
    body?: Record<string, unknown> | undefined,
    query?: Record<string, string> | undefined
  ): Promise<Record<string, unknown>> => {
    const qs = query ? `?${new URLSearchParams(query).toString()}` : ""
    const url = `${baseUrl}/${method}${qs}`
    const isGet = body === undefined
    const res = await fetchFn(url, {
      method: isGet ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${token.trim()}`,
        ...(isGet ? {} : { "Content-Type": "application/json; charset=utf-8" })
      },
      ...(isGet ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(SLACK_HTTP_TIMEOUT_MS)
    })
    const json = (await res.json().catch(() => ({ ok: false, error: `http_${res.status}` }))) as Record<
      string,
      unknown
    >
    if (!res.ok || json["ok"] !== true) {
      const errCode = typeof json["error"] === "string" ? json["error"] : `http_${res.status}`
      throw new SlackApiError(method, errCode, res.status >= 400 ? res.status : 400)
    }
    return json
  }

  return {
    authTest: async (botToken) => {
      const data = await callJson("auth.test", botToken)
      const slackTeamId = String(data["team_id"] ?? "").trim()
      const slackTeamName = String(data["team"] ?? slackTeamId).trim()
      const botUserId = String(data["user_id"] ?? "").trim()
      const botUserName = String(data["user"] ?? "OpenAgents").trim()
      const appId = typeof data["app_id"] === "string" ? data["app_id"].trim() : undefined
      if (!slackTeamId || !botUserId) {
        throw new SlackApiError("auth.test", "invalid_auth_payload", 400)
      }
      return {
        slackTeamId,
        slackTeamName,
        botUserId,
        botUserName,
        ...(appId ? { botAppId: appId } : {})
      }
    },

    openSocketConnection: async (appToken) => {
      const data = await callJson("apps.connections.open", appToken, {})
      const wsUrl = String(data["url"] ?? "").trim()
      if (!wsUrl.startsWith("ws://") && !wsUrl.startsWith("wss://")) {
        throw new SlackApiError("apps.connections.open", "missing_socket_url", 502)
      }
      return wsUrl
    },

    exchangeOAuthV2Code: async ({ clientId, clientSecret, code, redirectUri }) => {
      const params = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri
      })
      const res = await fetchFn(`${baseUrl}/oauth.v2.access`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: params.toString(),
        signal: AbortSignal.timeout(SLACK_HTTP_TIMEOUT_MS)
      })
      const data = (await res.json().catch(() => ({ ok: false }))) as Record<string, unknown>
      if (!res.ok || data["ok"] !== true) {
        const errCode = typeof data["error"] === "string" ? data["error"] : `http_${res.status}`
        throw new SlackApiError("oauth.v2.access", errCode, 400)
      }
      const teamObj = (data["team"] ?? {}) as Record<string, unknown>
      const botToken = String(data["access_token"] ?? "").trim()
      const slackTeamId = String(teamObj["id"] ?? "").trim()
      const slackTeamName = String(teamObj["name"] ?? slackTeamId).trim()
      const botUserId = String(data["bot_user_id"] ?? "").trim()
      const appId = typeof data["app_id"] === "string" ? data["app_id"].trim() : undefined
      if (!botToken || !slackTeamId || !botUserId) {
        throw new SlackApiError("oauth.v2.access", "incomplete_oauth_response", 400)
      }
      return {
        botToken,
        slackTeamId,
        slackTeamName,
        botUserId,
        ...(appId ? { appId } : {})
      }
    },

    listConversations: async (botToken) => {
      const data = await callJson("conversations.list", botToken, undefined, {
        types: "public_channel,private_channel",
        exclude_archived: "true",
        limit: "200"
      })
      const rawList = Array.isArray(data["channels"]) ? data["channels"] : []
      const out: Array<SlackRemoteChannelInfo> = []
      for (const item of rawList) {
        if (!item || typeof item !== "object") continue
        const rec = item as Record<string, unknown>
        const channelId = String(rec["id"] ?? "").trim()
        const name = String(rec["name"] ?? channelId).trim()
        if (!channelId) continue
        out.push({
          channelId,
          name,
          visibility: classifyChannelVisibility(rec),
          isMember: Boolean(rec["is_member"])
        })
      }
      return out
    },

    getConversationInfo: async (botToken, channelId) => {
      try {
        const data = await callJson("conversations.info", botToken, undefined, {
          channel: channelId
        })
        const ch = data["channel"] as Record<string, unknown> | undefined
        if (!ch || typeof ch !== "object") return null
        return {
          channelId: String(ch["id"] ?? channelId).trim(),
          name: String(ch["name"] ?? channelId).trim(),
          visibility: classifyChannelVisibility(ch),
          isMember: Boolean(ch["is_member"])
        }
      } catch {
        return null
      }
    },

    getUserInfo: async (botToken, userId) => {
      try {
        const data = await callJson("users.info", botToken, undefined, { user: userId })
        const user = data["user"] as Record<string, unknown> | undefined
        if (!user || typeof user !== "object") return null
        const profile = (user["profile"] ?? {}) as Record<string, unknown>
        const displayName =
          String(
            profile["display_name"] ||
              profile["real_name"] ||
              user["real_name"] ||
              user["name"] ||
              userId
          ).trim() || userId
        const emailRaw = typeof profile["email"] === "string" ? profile["email"].trim() : ""
        return {
          userId,
          displayName,
          ...(emailRaw.length > 0 ? { email: emailRaw.toLowerCase() } : {}),
          isGuest:
            user["is_restricted"] === true ||
            user["is_ultra_restricted"] === true ||
            user["is_stranger"] === true,
          isBot: user["is_bot"] === true || user["id"] === "USLACKBOT"
        }
      } catch {
        return null
      }
    },

    postMessage: async (botToken, payload) => {
      const data = await callJson("chat.postMessage", botToken, {
        channel: payload.channel,
        text: payload.text,
        ...(payload.threadTs ? { thread_ts: payload.threadTs } : {}),
        ...(payload.blocks ? { blocks: payload.blocks } : {}),
        unfurl_links: false,
        unfurl_media: false
      })
      return {
        channel: String(data["channel"] ?? payload.channel),
        ts: String(data["ts"] ?? "")
      }
    },

    updateMessage: async (botToken, payload) => {
      const data = await callJson("chat.update", botToken, {
        channel: payload.channel,
        ts: payload.ts,
        text: payload.text,
        ...(payload.blocks ? { blocks: payload.blocks } : {})
      })
      return {
        channel: String(data["channel"] ?? payload.channel),
        ts: String(data["ts"] ?? payload.ts)
      }
    },

    postEphemeral: async (botToken, payload) => {
      await callJson("chat.postEphemeral", botToken, {
        channel: payload.channel,
        user: payload.user,
        text: payload.text,
        ...(payload.threadTs ? { thread_ts: payload.threadTs } : {}),
        ...(payload.blocks ? { blocks: payload.blocks } : {})
      }).catch(() => undefined)
    },

    setAssistantThreadStatus: async (botToken, payload) => {
      await callJson("assistant.threads.setStatus", botToken, {
        channel_id: payload.channelId,
        thread_ts: payload.threadTs,
        status: payload.status
      }).catch(() => undefined)
    },

    setAssistantSuggestedPrompts: async (botToken, payload) => {
      await callJson("assistant.threads.setSuggestedPrompts", botToken, {
        channel_id: payload.channelId,
        thread_ts: payload.threadTs,
        title: payload.title,
        prompts: payload.prompts
      }).catch(() => undefined)
    },

    publishAppHomeView: async (botToken, payload) => {
      await callJson("views.publish", botToken, {
        user_id: payload.userId,
        view: payload.view
      }).catch(() => undefined)
    },

    unfurlSharedLinks: async (botToken, payload) => {
      await callJson("chat.unfurl", botToken, {
        channel: payload.channel,
        ts: payload.ts,
        unfurls: payload.unfurls
      }).catch(() => undefined)
    },

    joinPublicChannel: async (botToken, channelId) => {
      try {
        await callJson("conversations.join", botToken, { channel: channelId })
        return true
      } catch {
        return false
      }
    },

    getUserDndInfo: async (botToken, userId) => {
      try {
        const data = await callJson("dnd.info", botToken, undefined, { user: userId })
        return {
          snoozeEnabled: data["snooze_enabled"] === true,
          dndEnabled: data["dnd_enabled"] === true,
          ...(typeof data["next_dnd_end_ts"] === "number"
            ? { nextDndEndTs: data["next_dnd_end_ts"] }
            : {})
        }
      } catch {
        return null
      }
    }
  }
}
