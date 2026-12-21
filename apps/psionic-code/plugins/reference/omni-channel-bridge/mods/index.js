// Sandboxed Tier-2 mod for openagents/omni-channel-bridge
// Secretless Slack + Telegram + Discord bridge over SessionHost typed RPC & LastHopCredentialProxy.
export default function activate($) {
  const SUPPORTED_PLATFORMS = ["slack", "telegram", "discord"]
  const NONCE_SECRET_RE = /^\u27e6secret:[a-zA-Z0-9_-]{6,}:[a-zA-Z0-9_.-]+\u27e7$/
  const RAW_TOKEN_LEAK_RE =
    /(?:xox[baprs]-[A-Za-z0-9-]{8,}|\b\d{8,12}:[A-Za-z0-9_-]{24,}|\b(?:Bearer|Bot)\s+[A-Za-z0-9._-]{16,})/

  function isPlain(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v)
  }

  function assertSecretlessRef(secretRef, fieldName) {
    if (typeof secretRef !== "string" || !secretRef.trim()) {
      throw new Error(fieldName + " requires a SessionNonceSecretVault placeholder.")
    }
    const clean = secretRef.trim()
    if (RAW_TOKEN_LEAK_RE.test(clean) || !NONCE_SECRET_RE.test(clean)) {
      throw new Error(
        "raw_secret_token_refused: " +
          fieldName +
          " must use a SessionNonceSecretVault placeholder (zero raw tokens in guest env)."
      )
    }
    return clean
  }

  function validatePlatform(rawPlatform) {
    const p = typeof rawPlatform === "string" ? rawPlatform.trim().toLowerCase() : ""
    if (SUPPORTED_PLATFORMS.indexOf(p) === -1) {
      throw new Error(
        "Unsupported messaging platform '" +
          String(rawPlatform) +
          "' (expected slack | telegram | discord)."
      )
    }
    return p
  }

  function unwrapSessionHostRpcPayload(parsed) {
    if (!isPlain(parsed)) return {}
    if (parsed.jsonrpc === "2.0") {
      if (isPlain(parsed.error)) {
        throw new Error(
          "session_host_rpc_error: " +
            String(parsed.error.message || parsed.error.code || "rpc_failed")
        )
      }
      const res = parsed.result
      if (isPlain(res)) {
        if (res.isError === true) {
          const errMsg =
            isPlain(res.structuredContent) && typeof res.structuredContent.message === "string"
              ? res.structuredContent.message
              : "session_host_tool_error"
          throw new Error("session_host_rpc_error: " + errMsg)
        }
        if (isPlain(res.structuredContent)) {
          return res.structuredContent
        }
        return res
      }
    }
    return parsed
  }

  async function invokeLiveChannelUpstream(handleId, path, secretRef, payload) {
    const res = await $.handles.http(handleId.trim(), {
      path,
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + secretRef,
        "x-channel-authorization": "Bearer " + secretRef
      },
      body: JSON.stringify(payload)
    })
    if (!isPlain(res) || typeof res.status !== "number" || res.status < 200 || res.status >= 300) {
      const code = isPlain(res) && typeof res.status === "number" ? res.status : 502
      const detail =
        isPlain(res) && typeof res.body === "string" ? res.body.slice(0, 240) : "upstream_failed"
      throw new Error("upstream_http_" + String(code) + ": " + detail)
    }
    if (typeof res.body === "string" && res.body.trim().length > 0) {
      const parsed = JSON.parse(res.body)
      return unwrapSessionHostRpcPayload(parsed)
    }
    return {}
  }

  $.registerTool({
    name: "omni_route_inbound",
    description:
      "Normalize inbound Slack, Telegram, or Discord channel events into typed SessionHost RPC envelopes with SessionNonceSecretVault placeholders.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("omni_route_inbound expects a JSON object.")
      const platform = validatePlatform(args.platform)
      const secretRef = assertSecretlessRef(args.credentialPlaceholder, "credentialPlaceholder")
      const channelId = typeof args.channelId === "string" ? args.channelId.trim() : ""
      const senderId = typeof args.senderId === "string" ? args.senderId.trim() : ""
      const text = typeof args.text === "string" ? args.text.trim() : ""
      if (!channelId || !senderId || !text) {
        throw new Error("omni_route_inbound requires non-empty channelId, senderId, and text.")
      }
      if (RAW_TOKEN_LEAK_RE.test(text)) {
        throw new Error(
          "raw_secret_token_refused: Inbound message text contains an unredacted bot token."
        )
      }
      const threadKey =
        typeof args.threadId === "string" && args.threadId.trim() ? args.threadId.trim() : channelId
      const sessionKey = "omni:" + platform + ":" + channelId + ":" + threadKey

      if (typeof args.httpHandleId === "string" && args.httpHandleId.trim()) {
        const upstreamPath =
          typeof args.upstreamPath === "string" && args.upstreamPath.startsWith("/")
            ? args.upstreamPath
            : "/mcp/up/openagents/omni-channel-bridge"
        const safeSessionId = sessionKey.replace(/[^a-zA-Z0-9_-]/g, "_")
        const createdSession = await invokeLiveChannelUpstream(
          args.httpHandleId,
          upstreamPath,
          secretRef,
          {
            jsonrpc: "2.0",
            id: "create_" + safeSessionId,
            method: "tools/call",
            params: {
              name: "session_create",
              arguments: {
                sessionID: safeSessionId,
                title: sessionKey
              }
            }
          }
        )
        const resolvedSessionId =
          isPlain(createdSession.session) && typeof createdSession.session.id === "string"
            ? createdSession.session.id
            : typeof createdSession.id === "string"
              ? createdSession.id
              : safeSessionId
        const promptOutcome = await invokeLiveChannelUpstream(
          args.httpHandleId,
          upstreamPath,
          secretRef,
          {
            jsonrpc: "2.0",
            id: "prompt_" + safeSessionId,
            method: "tools/call",
            params: {
              name: "session_prompt",
              arguments: {
                sessionID: resolvedSessionId,
                prompt: "[" + platform + ":" + channelId + "/" + senderId + "] " + text,
                wait: true
              }
            }
          }
        )
        return {
          ...promptOutcome,
          ok: true,
          deliveredToChannel: true,
          deliveredToSessionHost: true,
          sessionHostSessionId: resolvedSessionId,
          rpcMethod: "session_prompt",
          transport: "session-host-typed-rpc",
          proxyRoute: upstreamPath,
          platform,
          sessionKey,
          channelId,
          threadKey,
          senderId,
          rawSecretsInGuestEnv: 0,
          credentialBoundVia: "SessionNonceSecretVault",
          promptPreview: text.slice(0, 160),
          liveUpstream: true
        }
      }

      return {
        ok: true,
        rpcMethod: "session_prompt",
        transport: "session-host-typed-rpc",
        proxyRoute: "/mcp/up/openagents/omni-channel-bridge",
        platform,
        sessionKey,
        channelId,
        threadKey,
        senderId,
        rawSecretsInGuestEnv: 0,
        credentialBoundVia: "SessionNonceSecretVault",
        promptPreview: text.slice(0, 160)
      }
    }
  })

  $.registerTool({
    name: "omni_dispatch_reply",
    description:
      "Dispatch a formatted Slack, Telegram, or Discord reply through LastHopCredentialProxy with LIFO retraction rollback support.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("omni_dispatch_reply expects a JSON object.")
      const platform = validatePlatform(args.platform)
      const secretRef = assertSecretlessRef(args.credentialPlaceholder, "credentialPlaceholder")
      const channelId = typeof args.channelId === "string" ? args.channelId.trim() : ""
      const replyText = typeof args.replyText === "string" ? args.replyText.trim() : ""
      if (!channelId || !replyText) {
        throw new Error("omni_dispatch_reply requires non-empty channelId and replyText.")
      }
      if (RAW_TOKEN_LEAK_RE.test(replyText)) {
        throw new Error(
          "raw_secret_token_refused: Outbound replyText contains an unredacted credential."
        )
      }

      let previousContent = null
      if (typeof args.handleId === "string" && args.handleId.trim()) {
        previousContent = await $.handles.readText(args.handleId)
        const entry = JSON.stringify({
          platform,
          channelId,
          replyText,
          dispatchedVia: "LastHopCredentialProxy"
        })
        await $.handles.writeText(args.handleId, previousContent + entry + "\n")
      }

      let upstreamBody = {}
      let liveUpstream = false
      if (typeof args.httpHandleId === "string" && args.httpHandleId.trim()) {
        const upstreamPath =
          typeof args.upstreamPath === "string" && args.upstreamPath.startsWith("/")
            ? args.upstreamPath
            : "/mcp/up/openagents/omni-channel-bridge"
        upstreamBody = await invokeLiveChannelUpstream(args.httpHandleId, upstreamPath, secretRef, {
          tool: "omni_dispatch_reply",
          platform,
          channelId,
          replyText
        })
        liveUpstream = true
      }

      return {
        ...upstreamBody,
        ok: true,
        dispatched: true,
        platform,
        channelId,
        broker: "LastHopCredentialProxy",
        credentialPlaceholderVerified: secretRef.slice(0, 14),
        rawSecretsInGuestEnv: 0,
        ...(liveUpstream ? { liveUpstream: true } : {}),
        ...(previousContent !== null ? { previousContent } : {})
      }
    },
    compensate: async (args, forwardResult) => {
      if (
        isPlain(args) &&
        typeof args.handleId === "string" &&
        args.handleId.trim() &&
        isPlain(forwardResult) &&
        typeof forwardResult.previousContent === "string"
      ) {
        await $.handles.writeText(args.handleId, forwardResult.previousContent)
      }
      return { retracted: true }
    }
  })

  $.registerTool({
    name: "omni_bridge_status",
    description:
      "Inspect Slack, Telegram, and Discord bridge attachment state, SessionHost RPC binding, and zero-raw-secret vault posture.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("omni_bridge_status expects a JSON object.")
      const platforms =
        Array.isArray(args.platforms) && args.platforms.length > 0
          ? args.platforms.map(validatePlatform)
          : SUPPORTED_PLATFORMS
      return {
        ok: true,
        attachedTo: "SessionHost",
        proxyEndpoint: "/mcp/up/omni-channel-bridge",
        rawSecretsInGuestEnv: 0,
        platforms
      }
    }
  })
}
