// Firm reason: 6 (Focused runtime authentication metadata leaf extracted from RuntimesControlPlane.ts #14344).
import type { AgentRuntimeRecord } from "@openagentsinc/shared/agent-runtimes.ts"
import { isValidOnePasswordReference } from "@openagentsinc/shared/secrets.ts"

const RAW_SECRET_VALUE_RE =
  /(?:sk-(?:proj|ant|live|test|svcacct|or)-[A-Za-z0-9._~+/=-]{6,}|sk-[A-Za-z0-9_-]{16,}|xai-[A-Za-z0-9_-]{12,}|devin_[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|AIza[0-9A-Za-z_-]{12,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)/i

export const ENV_KEY_NAME_RE = /^[A-Z][A-Z0-9_]{1,95}$/

export const looksLikeRawSecret = (value: string): boolean => {
  const trimmed = value.trim()
  if (trimmed.length === 0) return false
  if (isValidOnePasswordReference(trimmed)) return false
  return RAW_SECRET_VALUE_RE.test(trimmed)
}

export interface DefaultRuntimeAuthMeta {
  readonly envKeys: ReadonlyArray<string>
  readonly terminalCommand?: string | undefined
  readonly terminalArgs?: ReadonlyArray<string> | undefined
  readonly docsUrl?: string | undefined
  readonly reason: string
}

export const DEFAULT_AUTH_META_BY_RUNTIME: Readonly<Record<string, DefaultRuntimeAuthMeta>> = {
  "grok-build": {
    envKeys: ["XAI_API_KEY"],
    docsUrl: "https://console.x.ai/",
    reason: "Authenticate Grok Build with your xAI API key (stored ephemerally in RAM or via 1Password op:// reference)."
  },
  devin: {
    envKeys: ["DEVIN_API_KEY"],
    terminalCommand: "devin",
    terminalArgs: ["auth", "login"],
    docsUrl: "https://app.devin.ai/settings/api-keys",
    reason: "Authenticate Devin CLI via ephemeral API key or interactive terminal login."
  },
  "devin-cloud": {
    envKeys: ["DEVIN_API_KEY"],
    docsUrl: "https://app.devin.ai/settings/api-keys",
    reason: "Authenticate Devin Cloud API using an ephemeral API key or 1Password op:// reference."
  },
  "muse-code": {
    envKeys: ["MUSE_API_KEY"],
    terminalCommand: "muse",
    terminalArgs: ["auth", "login"],
    reason: "Authenticate Muse Code via API key or interactive terminal auth."
  },
  hermes: {
    envKeys: ["HERMES_API_KEY"],
    terminalCommand: "hermes",
    terminalArgs: ["auth", "login"],
    reason: "Authenticate your local Hermes ACP profile via SecretRequestCard, 1Password op://, or terminal login."
  },
  "hermes-http": {
    envKeys: ["HERMES_API_KEY"],
    reason: "Authenticate your remote Hermes ACP HTTP/SSE endpoint via ephemeral token or 1Password op:// reference."
  },
  openclaw: {
    envKeys: ["OPENCLAW_TOKEN"],
    terminalCommand: "openclaw",
    terminalArgs: ["auth", "login"],
    reason: "Authenticate your local OpenClaw ACP agent."
  },
  "openclaw-gateway": {
    envKeys: ["OPENCLAW_GATEWAY_TOKEN"],
    reason: "Authenticate your remote OpenClaw Gateway WebSocket connection via ephemeral token or 1Password op:// reference."
  },
  "claude-acp": {
    envKeys: ["ANTHROPIC_API_KEY"],
    terminalCommand: "claude",
    terminalArgs: ["login"],
    reason: "Authenticate Claude ACP via Anthropic API key or terminal login."
  },
  "codex-acp": {
    envKeys: ["OPENAI_API_KEY"],
    terminalCommand: "codex",
    terminalArgs: ["login"],
    reason: "Authenticate Codex ACP via OpenAI API key or terminal login."
  },
  gemini: {
    envKeys: ["GEMINI_API_KEY"],
    terminalCommand: "gemini",
    terminalArgs: ["auth", "login"],
    reason: "Authenticate Gemini CLI via Google AI API key or terminal login."
  },
  antigravity: {
    envKeys: ["GEMINI_API_KEY"],
    terminalCommand: "agy",
    terminalArgs: ["acp", "--login"],
    reason: "Authenticate Google Antigravity via Google OAuth (`agy acp --login`) or Gemini API key."
  },
  opencode: {
    envKeys: ["OPENAI_API_KEY"],
    terminalCommand: "opencode",
    terminalArgs: ["auth", "login"],
    reason: "Authenticate OpenCode ACP runtime."
  },
  maple: {
    envKeys: [],
    terminalCommand: "maple-agent",
    terminalArgs: ["login"],
    docsUrl: "https://maple.ai",
    reason: "Sign in to Maple (`maple-agent login` or the Maple Work app) to use your Maple consumer subscription."
  }
}

export const inferAuthMetaForRuntime = (runtime: AgentRuntimeRecord): DefaultRuntimeAuthMeta => {
  const key = (runtime.registryAgentId ?? runtime.displayName ?? "").trim().toLowerCase()
  const direct = DEFAULT_AUTH_META_BY_RUNTIME[key]
  if (direct) return direct
  for (const [knownKey, meta] of Object.entries(DEFAULT_AUTH_META_BY_RUNTIME)) {
    if (key.includes(knownKey)) return meta
  }
  const existingKeys =
    runtime.transportConfig.kind === "acp_stdio" || runtime.transportConfig.kind === "acp_registry"
      ? (runtime.transportConfig.envSecretKeys ?? [])
      : []
  return {
    envKeys: existingKeys.length > 0 ? existingKeys : ["RUNTIME_API_KEY"],
    reason: `Provide credentials for "${runtime.displayName}" safely via SecretRequestCard (RAM-only) or 1Password op:// reference.`
  }
}
