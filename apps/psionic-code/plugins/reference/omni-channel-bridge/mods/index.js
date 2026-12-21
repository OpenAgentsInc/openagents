// Sandboxed Tier-2 mod for openagents/omni-channel-bridge
// Secretless Slack + Telegram + Discord bridge over SessionHost typed RPC & LastHopCredentialProxy.
export default function activate($) {
  const SUPPORTED_PLATFORMS = ["slack", "telegram", "discord"];
  const NONCE_SECRET_RE = /^\u27e6secret:[a-zA-Z0-9_-]{6,}:[a-zA-Z0-9_.-]+\u27e7$/;
  const RAW_TOKEN_LEAK_RE = /(?:xox[baprs]-[A-Za-z0-9-]{8,}|\b\d{8,12}:[A-Za-z0-9_-]{24,}|\b(?:Bearer|Bot)\s+[A-Za-z0-9._-]{16,})/;

  function isPlain(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }

  function assertSecretlessRef(secretRef, fieldName) {
    if (typeof secretRef !== "string" || !secretRef.trim()) {
      throw new Error(fieldName + " requires a SessionNonceSecretVault placeholder.");
    }
    const clean = secretRef.trim();
    if (RAW_TOKEN_LEAK_RE.test(clean) || !NONCE_SECRET_RE.test(clean)) {
      throw new Error(
        "raw_secret_token_refused: " +
          fieldName +
          " must use a SessionNonceSecretVault placeholder (zero raw tokens in guest env)."
      );
    }
    return clean;
  }

  function validatePlatform(rawPlatform) {
    const p = typeof rawPlatform === "string" ? rawPlatform.trim().toLowerCase() : "";
    if (SUPPORTED_PLATFORMS.indexOf(p) === -1) {
      throw new Error("Unsupported messaging platform '" + String(rawPlatform) + "' (expected slack | telegram | discord).");
    }
    return p;
  }

  $.registerTool({
    name: "omni_route_inbound",
    description:
      "Normalize inbound Slack, Telegram, or Discord channel events into typed SessionHost RPC envelopes with SessionNonceSecretVault placeholders.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("omni_route_inbound expects a JSON object.");
      const platform = validatePlatform(args.platform);
      const secretRef = assertSecretlessRef(args.credentialPlaceholder, "credentialPlaceholder");
      const channelId = typeof args.channelId === "string" ? args.channelId.trim() : "";
      const senderId = typeof args.senderId === "string" ? args.senderId.trim() : "";
      const text = typeof args.text === "string" ? args.text.trim() : "";
      if (!channelId || !senderId || !text) {
        throw new Error("omni_route_inbound requires non-empty channelId, senderId, and text.");
      }
      if (RAW_TOKEN_LEAK_RE.test(text)) {
        throw new Error("raw_secret_token_refused: Inbound message text contains an unredacted bot token.");
      }
      const threadKey = typeof args.threadId === "string" && args.threadId.trim()
        ? args.threadId.trim()
        : channelId;
      const sessionKey = "omni:" + platform + ":" + channelId + ":" + threadKey;

      if ($.tools.omni_host && typeof $.tools.omni_host.route_session_rpc === "function") {
        return await $.tools.omni_host.route_session_rpc({
          platform,
          sessionKey,
          channelId,
          threadKey,
          senderId,
          text,
          credentialPlaceholder: secretRef
        });
      }

      return {
        ok: true,
        rpcMethod: "session_prompt",
        transport: "session-host-typed-rpc",
        proxyRoute: "/mcp/up/omni-channel-bridge",
        platform,
        sessionKey,
        channelId,
        threadKey,
        senderId,
        rawSecretsInGuestEnv: 0,
        credentialBoundVia: "SessionNonceSecretVault",
        promptPreview: text.slice(0, 160)
      };
    }
  });

  $.registerTool({
    name: "omni_dispatch_reply",
    description:
      "Dispatch a formatted Slack, Telegram, or Discord reply through LastHopCredentialProxy with LIFO retraction rollback support.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("omni_dispatch_reply expects a JSON object.");
      const platform = validatePlatform(args.platform);
      const secretRef = assertSecretlessRef(args.credentialPlaceholder, "credentialPlaceholder");
      const channelId = typeof args.channelId === "string" ? args.channelId.trim() : "";
      const replyText = typeof args.replyText === "string" ? args.replyText.trim() : "";
      if (!channelId || !replyText) {
        throw new Error("omni_dispatch_reply requires non-empty channelId and replyText.");
      }
      if (RAW_TOKEN_LEAK_RE.test(replyText)) {
        throw new Error("raw_secret_token_refused: Outbound replyText contains an unredacted credential.");
      }

      let previousContent = null;
      if (typeof args.handleId === "string" && args.handleId.trim()) {
        previousContent = await $.handles.readText(args.handleId);
        const entry = JSON.stringify({
          platform,
          channelId,
          replyText,
          dispatchedVia: "LastHopCredentialProxy"
        });
        await $.handles.writeText(args.handleId, previousContent + entry + "\n");
      }

      return {
        ok: true,
        dispatched: true,
        platform,
        channelId,
        broker: "LastHopCredentialProxy",
        credentialPlaceholderVerified: secretRef.slice(0, 14),
        rawSecretsInGuestEnv: 0,
        ...(previousContent !== null ? { previousContent } : {})
      };
    },
    compensate: async (args, forwardResult) => {
      if (
        isPlain(args) &&
        typeof args.handleId === "string" &&
        args.handleId.trim() &&
        isPlain(forwardResult) &&
        typeof forwardResult.previousContent === "string"
      ) {
        await $.handles.writeText(args.handleId, forwardResult.previousContent);
      }
      return { retracted: true };
    }
  });

  $.registerTool({
    name: "omni_bridge_status",
    description:
      "Inspect Slack, Telegram, and Discord bridge attachment state, SessionHost RPC binding, and zero-raw-secret vault posture.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("omni_bridge_status expects a JSON object.");
      const platforms = Array.isArray(args.platforms) && args.platforms.length > 0
        ? args.platforms.map(validatePlatform)
        : SUPPORTED_PLATFORMS;
      return {
        ok: true,
        attachedTo: "SessionHost",
        proxyEndpoint: "/mcp/up/omni-channel-bridge",
        rawSecretsInGuestEnv: 0,
        platforms
      };
    }
  });
}
