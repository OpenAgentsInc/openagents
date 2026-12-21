---
name: omni-channel-gateway
description: Route Slack, Telegram, and Discord messaging threads into Psionic SessionHost over typed RPC using SessionNonceSecretVault and LastHopCredentialProxy with zero raw tokens in guest environments.
---

# Omni-Channel SessionHost Bridge

Use `openagents/omni-channel-bridge` when connecting Slack workspaces, Telegram chats, or Discord guild threads to `SessionHost` without adding chat-platform SDKs to core:

1. **Zero Raw Credentials in Guest Heap**: Always pass `SessionNonceSecretVault` placeholders (`⟦secret:<nonce>:<name>⟧`) via `credentialPlaceholder`. Raw Slack `xoxb-`, Telegram bot tokens, and Discord `Bot` headers are rejected (`raw_secret_token_refused`).
2. **Deterministic Thread Affinity**: `omni_route_inbound` maps `(platform, channelId, threadId)` onto stable `omni:<platform>:<channel>:<thread>` session keys routed over typed `session_prompt` RPC.
3. **Compensating Retractions**: `omni_dispatch_reply` supports `RollbackToolRegistry` LIFO undo so aborted `execute_batch` workflows roll back staged channel outbox entries cleanly.
