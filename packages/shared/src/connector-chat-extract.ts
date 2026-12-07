import { Schema } from "effect"
import {
  ConnectorAccessMode,
  isScopedOAuthProviderKind,
  SCOPED_OAUTH_PROVIDERS,
  type ScopedOAuthProviderKind
} from "./scoped-connectors.ts"
import type { ChatMessage } from "./wire.ts"

/**
 * Pure, browser-safe schemas and extractors for inline Connector Action Cards
 * rendered inside chat messages whenever a turn hits a connector OAuth/setup
 * blocker (expired token, disconnected provider, disabled/read-only mount, or
 * an explicit ```oa-connector-action``` block).
 */

export const ConnectorActionKind = Schema.Literals([
  "reconnect",
  "connect",
  "enable_mount",
  "configure"
])
export type ConnectorActionKind = typeof ConnectorActionKind.Type

export const ConnectorActionCardData = Schema.Struct({
  key: Schema.String,
  provider: Schema.Literals([
    "google_drive",
    "google_workspace",
    "slack",
    "notion",
    "github",
    "linear",
    "figma",
    "jira",
    "custom_mcp"
  ]),
  providerLabel: Schema.String,
  actionKind: ConnectorActionKind,
  title: Schema.String,
  detail: Schema.String,
  statusLabel: Schema.String,
  mountId: Schema.optional(Schema.String),
  mountLabel: Schema.optional(Schema.String),
  accountHint: Schema.optional(Schema.String),
  destinationHref: Schema.String,
  destinationLabel: Schema.String,
  destinationPathHint: Schema.String,
  accessMode: Schema.optional(ConnectorAccessMode),
  canStartOAuth: Schema.Boolean
})
export type ConnectorActionCardData = typeof ConnectorActionCardData.Type

export interface ExtractedMessageConnectorActions {
  readonly actions: ReadonlyArray<ConnectorActionCardData>
  readonly textWithoutBlocks: string
}

const PROVIDER_MATCHERS: ReadonlyArray<{
  readonly provider: ScopedOAuthProviderKind
  readonly pattern: RegExp
}> = [
  { provider: "google_workspace", pattern: /\bgoogle\s+workspace\b/i },
  { provider: "google_drive", pattern: /\b(?:google\s+drive|gdrive)\b/i },
  { provider: "slack", pattern: /\bslack\b/i },
  { provider: "notion", pattern: /\bnotion\b/i },
  { provider: "linear", pattern: /\blinear\b/i },
  { provider: "figma", pattern: /\bfigma\b/i },
  { provider: "jira", pattern: /\bjira\b/i },
  { provider: "github", pattern: /\bgithub\b/i },
  { provider: "custom_mcp", pattern: /\bcustom\s+mcp\b/i }
]

const AUTH_EXPIRED_RE =
  /oauth\s+token\s+refresh\s+failed|invalid_grant|invalid_rapt|token\s+(?:has\s+been\s+)?(?:expired|revoked)|refresh\s+token\s+(?:failed|expired|revoked)|reauth(?:enticate)?|reconnect\s+(?:google\s+drive|google\s+workspace|slack|notion|github|linear|figma|jira)/i

const AUTH_REQUIRED_RE =
  /oauth_exchange_failed|not_connected|is\s+not\s+connected|live\s+auth\s+error|drive\s+oauth|oauth\s+(?:is\s+)?(?:reconnected|expired|required|failed)|connect\s+(?:google\s+drive|google\s+workspace|slack|notion|linear|figma|jira)\s+(?:in\s+(?:openagents\s+)?settings|connector|oauth)/i

const MOUNT_BLOCKED_RE =
  /connector\s+mount\s+["'`]?([a-z0-9_-]+)["'`]?\s+not\s+found\s+or\s+disabled|read_only_mount|configured\s+as\s+read_only/i

const FENCED_CONNECTOR_BLOCK_RE = /```oa-connector-action\s*\n([\s\S]*?)```/gi

const normalizeProvider = (raw: unknown): ScopedOAuthProviderKind | null => {
  if (typeof raw !== "string") return null
  const clean = raw.trim().toLowerCase().replace(/[\s-]+/g, "_")
  if (isScopedOAuthProviderKind(clean)) return clean
  if (clean === "gdrive" || clean === "drive") return "google_drive"
  if (clean === "gworkspace") return "google_workspace"
  return null
}

const normalizeActionKind = (raw: unknown): ConnectorActionKind => {
  if (typeof raw !== "string") return "reconnect"
  const clean = raw.trim().toLowerCase()
  if (clean === "connect" || clean === "enable_mount" || clean === "configure") {
    return clean
  }
  return "reconnect"
}

const defaultDestination = (
  projectId?: string | null | undefined
): {
  readonly destinationHref: string
  readonly destinationLabel: string
  readonly destinationPathHint: string
} =>
  projectId && projectId.trim().length > 0
    ? {
        destinationHref: "/teams?tab=connectors",
        destinationLabel: "Open Connectors",
        destinationPathHint: "Teams → Connectors"
      }
    : {
        destinationHref: "/teams?tab=connectors",
        destinationLabel: "Open Connectors",
        destinationPathHint: "Teams → Connectors"
      }

const buildCard = (input: {
  readonly provider: ScopedOAuthProviderKind
  readonly actionKind: ConnectorActionKind
  readonly detail: string
  readonly title?: string | undefined
  readonly statusLabel?: string | undefined
  readonly mountId?: string | undefined
  readonly mountLabel?: string | undefined
  readonly accountHint?: string | undefined
  readonly destinationHref?: string | undefined
  readonly destinationLabel?: string | undefined
  readonly destinationPathHint?: string | undefined
  readonly accessMode?: ConnectorAccessMode | undefined
  readonly projectId?: string | null | undefined
}): ConnectorActionCardData => {
  const desc = SCOPED_OAUTH_PROVIDERS[input.provider]
  const dest = defaultDestination(input.projectId)
  const canStartOAuth = desc.authorizeEndpoint.length > 0 && input.actionKind !== "enable_mount"
  const defaultTitle =
    input.actionKind === "reconnect"
      ? `Reconnect ${desc.shortLabel}`
      : input.actionKind === "connect"
        ? `Connect ${desc.shortLabel}`
        : input.actionKind === "enable_mount"
          ? `Enable ${desc.shortLabel} mount`
          : `Configure ${desc.shortLabel}`
  const defaultStatus =
    input.actionKind === "reconnect"
      ? "Auth expired"
      : input.actionKind === "connect"
        ? "Not connected"
        : input.actionKind === "enable_mount"
          ? "Mount disabled"
          : "Action needed"
  const mountSuffix = input.mountId ? `:${input.mountId}` : ""
  return {
    key: `${input.provider}:${input.actionKind}${mountSuffix}`,
    provider: input.provider,
    providerLabel: desc.shortLabel,
    actionKind: input.actionKind,
    title: input.title?.trim() || defaultTitle,
    detail: input.detail.trim(),
    statusLabel: input.statusLabel?.trim() || defaultStatus,
    ...(input.mountId ? { mountId: input.mountId } : {}),
    ...(input.mountLabel ? { mountLabel: input.mountLabel } : {}),
    ...(input.accountHint ? { accountHint: input.accountHint } : {}),
    destinationHref: input.destinationHref?.trim() || dest.destinationHref,
    destinationLabel: input.destinationLabel?.trim() || dest.destinationLabel,
    destinationPathHint: input.destinationPathHint?.trim() || dest.destinationPathHint,
    ...(input.accessMode !== undefined ? { accessMode: input.accessMode } : {}),
    canStartOAuth
  }
}

const extractMountContext = (
  text: string
): {
  readonly mountId?: string | undefined
  readonly mountLabel?: string | undefined
  readonly accountHint?: string | undefined
} => {
  const mountIdMatch = text.match(/\b(mnt_[a-zA-Z0-9_-]{6,})\b/)
  const mountId = mountIdMatch?.[1]

  let mountLabel: string | undefined
  if (mountId) {
    const labeledMatch = text.match(
      new RegExp(`\\(\`?([A-Za-z0-9 _.-]{2,40})\`?\\s*,\\s*\`?${mountId}\`?\\)`)
    )
    if (labeledMatch?.[1]) {
      mountLabel = labeledMatch[1].trim()
    } else {
      const mountBeforeMatch = text.match(
        new RegExp(`\`?([A-Za-z0-9_.-]{2,40})\`?\\s+Google\\s+Drive\\s+mount\\s*\\(\`?${mountId}\`?\\)`, "i")
      )
      if (mountBeforeMatch?.[1]) {
        mountLabel = mountBeforeMatch[1].trim()
      }
    }
  }

  let accountHint: string | undefined
  const oauthEmailMatch = text.match(
    /(?:oauth|reconnect|connect|refresh|drive|account)[^.\n]{0,80}?([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i
  )
  if (oauthEmailMatch?.[1]) {
    accountHint = oauthEmailMatch[1].trim()
  }

  return {
    ...(mountId ? { mountId } : {}),
    ...(mountLabel ? { mountLabel } : {}),
    ...(accountHint ? { accountHint } : {})
  }
}

const extractRefreshDetailLine = (text: string, providerLabel: string): string => {
  const exactRefresh = text.match(
    /OAuth token refresh failed for [^\n.`]+(?:\(HTTP \d{3}[^)]*\))?\.?/i
  )
  if (exactRefresh?.[0]) {
    return exactRefresh[0].trim()
  }
  const notConn = text.match(/Connection ["'`]?[^"'`\n]+["'`]? is not connected(?:\s*\([^)]*\))?\.?/i)
  if (notConn?.[0]) {
    return notConn[0].trim()
  }
  const readOnly = text.match(/Mount ["'`]?[^"'`\n]+["'`]? is configured as read_only\.?/i)
  if (readOnly?.[0]) {
    return readOnly[0].trim()
  }
  return `${providerLabel} needs authorization before OpenAgents can access it.`
}

const detectProvidersInText = (text: string): ReadonlyArray<ScopedOAuthProviderKind> => {
  const found: Array<ScopedOAuthProviderKind> = []
  for (const matcher of PROVIDER_MATCHERS) {
    if (matcher.pattern.test(text)) {
      found.push(matcher.provider)
    }
  }
  return found
}

const collectToolOutputs = (msg: ChatMessage): ReadonlyArray<string> => {
  const outputs: Array<string> = []
  for (const tool of msg.tools) {
    if (typeof tool.output === "string" && tool.output.trim().length > 0) {
      outputs.push(tool.output)
    }
  }
  if (Array.isArray(msg.activity)) {
    for (const item of msg.activity) {
      if (item.kind === "command" && typeof item.output === "string" && item.output.trim().length > 0) {
        outputs.push(item.output)
      }
    }
  }
  return outputs
}

export const extractMessageConnectorActions = (
  msg: ChatMessage,
  options?: { readonly projectId?: string | null | undefined }
): ExtractedMessageConnectorActions => {
  const rawText = msg.text ?? ""
  if (msg.role !== "assistant") {
    return { actions: [], textWithoutBlocks: rawText }
  }

  const actionsByKey = new Map<string, ConnectorActionCardData>()
  const addAction = (card: ConnectorActionCardData) => {
    if (!actionsByKey.has(card.key)) {
      actionsByKey.set(card.key, card)
    }
  }

  // 1. Explicit fenced ```oa-connector-action``` JSON blocks (stripped from visible prose)
  const textWithoutBlocks = rawText
    .replace(FENCED_CONNECTOR_BLOCK_RE, (_full, inner: string) => {
      try {
        const parsed = JSON.parse(inner.trim()) as Record<string, unknown>
        const provider = normalizeProvider(parsed["provider"])
        if (!provider) return ""
        const actionKind = normalizeActionKind(parsed["action"] ?? parsed["actionKind"])
        const detail =
          typeof parsed["detail"] === "string" && parsed["detail"].trim().length > 0
            ? parsed["detail"].trim()
            : extractRefreshDetailLine(rawText, SCOPED_OAUTH_PROVIDERS[provider].shortLabel)
        const accessModeRaw = parsed["accessMode"]
        const accessMode: ConnectorAccessMode | undefined =
          accessModeRaw === "read_only" ||
          accessModeRaw === "approval_gated_write" ||
          accessModeRaw === "read_write"
            ? accessModeRaw
            : undefined
        addAction(
          buildCard({
            provider,
            actionKind,
            detail,
            title: typeof parsed["title"] === "string" ? parsed["title"] : undefined,
            statusLabel: typeof parsed["statusLabel"] === "string" ? parsed["statusLabel"] : undefined,
            mountId: typeof parsed["mountId"] === "string" ? parsed["mountId"] : undefined,
            mountLabel: typeof parsed["mountLabel"] === "string" ? parsed["mountLabel"] : undefined,
            accountHint: typeof parsed["accountHint"] === "string" ? parsed["accountHint"] : undefined,
            destinationHref:
              typeof parsed["destinationHref"] === "string" ? parsed["destinationHref"] : undefined,
            destinationLabel:
              typeof parsed["destinationLabel"] === "string" ? parsed["destinationLabel"] : undefined,
            destinationPathHint:
              typeof parsed["destinationPathHint"] === "string"
                ? parsed["destinationPathHint"]
                : undefined,
            accessMode,
            projectId: options?.projectId
          })
        )
      } catch {
        // Ignore malformed directive JSON; keep prose clean
      }
      return ""
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim()

  // 2. Structured tool / activity error outputs
  const toolOutputs = collectToolOutputs(msg)
  const combinedTextContext = `${textWithoutBlocks}\n${toolOutputs.join("\n")}`
  const ctxMeta = extractMountContext(combinedTextContext)

  for (const out of toolOutputs) {
    const isExpired = AUTH_EXPIRED_RE.test(out)
    const isAuthReq = AUTH_REQUIRED_RE.test(out)
    const isMountBlocked = MOUNT_BLOCKED_RE.test(out)
    if (!isExpired && !isAuthReq && !isMountBlocked) continue

    const providers = detectProvidersInText(out)
    const resolvedProviders: ReadonlyArray<ScopedOAuthProviderKind> =
      providers.length > 0
        ? providers
        : out.includes("openagents.drive") || out.includes("mnt_")
          ? ["google_drive"]
          : []
    const outMeta = extractMountContext(out)

    for (const provider of resolvedProviders) {
      const actionKind: ConnectorActionKind = isExpired
        ? "reconnect"
        : isMountBlocked
          ? /read_only/i.test(out)
            ? "configure"
            : "enable_mount"
          : "connect"
      addAction(
        buildCard({
          provider,
          actionKind,
          detail: extractRefreshDetailLine(out, SCOPED_OAUTH_PROVIDERS[provider].shortLabel),
          mountId: outMeta.mountId ?? ctxMeta.mountId,
          mountLabel: outMeta.mountLabel ?? ctxMeta.mountLabel,
          accountHint: outMeta.accountHint ?? ctxMeta.accountHint,
          accessMode: "read_write",
          projectId: options?.projectId
        })
      )
    }
  }

  // 3. Assistant prose fallback detection (so existing chats render inline cards immediately)
  if (actionsByKey.size === 0 && textWithoutBlocks.length > 0) {
    const isExpired = AUTH_EXPIRED_RE.test(textWithoutBlocks)
    const isAuthReq = AUTH_REQUIRED_RE.test(textWithoutBlocks)
    const isMountBlocked = MOUNT_BLOCKED_RE.test(textWithoutBlocks)
    if (isExpired || isAuthReq || isMountBlocked) {
      const providers = detectProvidersInText(textWithoutBlocks)
      // Prioritize providers explicitly paired with reconnect/refresh/oauth cues
      const targetedProviders = providers.filter((p) => {
        const label = SCOPED_OAUTH_PROVIDERS[p].shortLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        const nearCue = new RegExp(
          `(?:reconnect|connect|oauth|refresh|expired|revoked|mount|401|400)[^\\n]{0,60}${label}|${label}[^\\n]{0,60}(?:oauth|refresh|expired|revoked|reconnect|mount|401|400)`,
          "i"
        )
        return nearCue.test(textWithoutBlocks)
      })
      const finalProviders = targetedProviders.length > 0 ? targetedProviders : providers.slice(0, 1)
      for (const provider of finalProviders) {
        const actionKind: ConnectorActionKind = isExpired
          ? "reconnect"
          : isMountBlocked
            ? /read_only/i.test(textWithoutBlocks)
              ? "configure"
              : "enable_mount"
            : "connect"
        addAction(
          buildCard({
            provider,
            actionKind,
            detail: extractRefreshDetailLine(
              textWithoutBlocks,
              SCOPED_OAUTH_PROVIDERS[provider].shortLabel
            ),
            mountId: ctxMeta.mountId,
            mountLabel: ctxMeta.mountLabel,
            accountHint: ctxMeta.accountHint,
            accessMode: "read_write",
            projectId: options?.projectId
          })
        )
      }
    }
  }

  return {
    actions: Array.from(actionsByKey.values()),
    textWithoutBlocks
  }
}
