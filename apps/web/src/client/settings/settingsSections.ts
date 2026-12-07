import type { Html } from "effect/ui/html"
import { Icon, type IconName } from "@openagentsinc/ui/icons"
import { Button, ButtonLink } from "@openagentsinc/ui/primitives"
import type { RingGlyphOptions } from "@openagentsinc/ui/primitives"
import { SettingsRow, type SettingsShellSection } from "@openagentsinc/ui/workbench"

/**
 * The one settings section list (roadmap 3.3). The web page and the app pane
 * both render it through `SettingsShell`. A shell shows the sections it has
 * data for. Only the layout differs between them.
 */
export type SettingsSectionId =
  | "general"
  | "models"
  | "accounts"
  | "keybindings"
  | "notifications"
  | "voice"
  | "usage"
  | "diagnostics"

export interface SettingsSectionEntry extends SettingsShellSection {
  readonly id: SettingsSectionId
  /** Words a search matches. Never shown. */
  readonly keywords: ReadonlyArray<string>
}

export const SETTINGS_SECTIONS: ReadonlyArray<SettingsSectionEntry> = [
  {
    id: "general",
    label: "General",
    icon: "settings",
    keywords: [
      "account",
      "execution",
      "approvals",
      "auto",
      "activity",
      "minimap",
      "auto-settle",
      "screen reader",
      "environments",
      "teams",
      "nostr",
      "sovereign",
      "identity",
      "privacy",
      "export",
      "about",
      "version",
      "update"
    ]
  },
  {
    id: "models",
    label: "Models",
    icon: "cpu",
    keywords: ["model", "local", "gpu", "provider", "api key", "mcp", "delegate", "swarm"]
  },
  {
    id: "accounts",
    label: "Accounts",
    icon: "layers",
    keywords: [
      "connected",
      "providers",
      "claude",
      "anthropic",
      "openai",
      "codex",
      "gemini",
      "google",
      "api key",
      "oauth",
      "browser",
      "sessions",
      "cookies",
      "gmail",
      "calendar",
      "slack",
      "notion",
      "bedrock",
      "vertex",
      "github",
      "runtimes",
      "acp",
      "hermes",
      "openclaw",
      "devin",
      "grok",
      "muse"
    ]
  },
  {
    id: "keybindings",
    label: "Keybindings",
    icon: "keyboard",
    keywords: ["shortcuts", "hotkeys", "chords", "keyboard", "f6", "focus"]
  },
  {
    id: "notifications",
    label: "Notifications",
    icon: "bell",
    keywords: ["push", "mobile", "ios", "quiet hours", "live activities", "alerts", "devices"]
  },
  {
    id: "voice",
    label: "Voice",
    icon: "mic",
    keywords: [
      "microphone",
      "mic",
      "loopback",
      "duplex",
      "dictation",
      "speech",
      "auto-speak",
      "silence",
      "filler",
      "dictionary",
      "audio"
    ]
  },
  {
    id: "usage",
    label: "Usage",
    icon: "activity",
    keywords: [
      "cost",
      "tokens",
      "limits",
      "quotas",
      "credits",
      "balance",
      "spend",
      "billing",
      "models",
      "context"
    ]
  },
  {
    id: "diagnostics",
    label: "Diagnostics",
    icon: "sliders",
    keywords: [
      "health",
      "sync",
      "sandbox",
      "desktop",
      "cpu",
      "ram",
      "memory",
      "otlp",
      "telemetry",
      "traces",
      "policy",
      "language",
      "locale"
    ]
  }
]

export const settingsSection = (id: SettingsSectionId): SettingsSectionEntry =>
  SETTINGS_SECTIONS.find((section) => section.id === id) ?? SETTINGS_SECTIONS[0]!

export const filterSettingsSections = (
  sections: ReadonlyArray<SettingsSectionEntry>,
  query: string
): ReadonlyArray<SettingsSectionEntry> => {
  const q = query.trim().toLowerCase()
  if (q.length === 0) return sections
  return sections.filter((section) =>
    [section.label, ...section.keywords].join(" ").toLowerCase().includes(q)
  )
}

// ---------------------------------------------------------------------------
// Rows both shells share. One row per thing, wherever it shows.
// ---------------------------------------------------------------------------

const ghost = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly label: string
    readonly onClick: Msg
    readonly testId?: string | undefined
    readonly disabled?: boolean | undefined
    readonly icon?: IconName | undefined
    readonly ariaLabel?: string | undefined
  }
) =>
  Button(h, {
    color: "secondary",
    variant: "ghost",
    size: "xs",
    ...(options.disabled !== undefined ? { disabled: options.disabled } : {}),
    attrs: {
      "data-testid": options.testId,
      ...(options.ariaLabel !== undefined ? { "aria-label": options.ariaLabel } : {})
    },
    onClick: options.onClick,
    children: options.icon !== undefined
      ? [Icon(h, { name: options.icon, size: 14 })]
      : options.label
  })

/** A quiet text action at the right of a settings row. */
export const SettingsRowAction = ghost

export interface AccountRowOptions<Msg> {
  readonly label: string
  readonly email: string | null
  readonly signedIn: boolean
  /** False hides Log in, for a build with no hosted login. */
  readonly canSignIn?: boolean | undefined
  readonly onSignIn?: Msg | undefined
  readonly onSignOut?: Msg | undefined
  readonly signInTestId?: string | undefined
  readonly signOutTestId?: string | undefined
  readonly testId?: string | undefined
}

/** The account: a person ring, the name, the email, and Log in or Log out. */
export const AccountRow = <Msg>(h: Html.H<Msg>, options: AccountRowOptions<Msg>) =>
  SettingsRow(h, {
    key: "settings-row-account",
    ring: { state: "person", size: 12 },
    pair: options.email !== null && options.email !== options.label
      ? { primary: options.label, muted: options.email }
      : { primary: options.label },
    testId: options.testId,
    control: options.signedIn
      ? options.onSignOut !== undefined
        ? Button(h, {
          color: "secondary",
          variant: "outline",
          size: "xs",
          attrs: { "data-testid": options.signOutTestId },
          onClick: options.onSignOut,
          children: "Log out"
        })
        : undefined
      : options.canSignIn !== false && options.onSignIn !== undefined
      ? Button(h, {
        color: "primary",
        variant: "solid",
        size: "xs",
        attrs: { "data-testid": options.signInTestId },
        onClick: options.onSignIn,
        children: "Log in"
      })
      : undefined
  })

export interface GitHubRowOptions<Msg> {
  readonly connected: boolean
  readonly needsReauth?: boolean | undefined
  readonly login?: string | null | undefined
  readonly busy?: boolean | undefined
  /** Starts the connect flow with a message. */
  readonly onConnect?: Msg | undefined
  /** Starts the connect flow with a link. Used when `onConnect` is not set. */
  readonly connectHref?: string | undefined
  readonly onDisconnect?: Msg | undefined
  readonly hintId: string
  readonly testId?: string | undefined
  readonly valueTestId?: string | undefined
  readonly connectTestId?: string | undefined
  readonly disconnectTestId?: string | undefined
}

export interface GitHubState {
  readonly ring: RingGlyphOptions
  /** `@login` when connected. */
  readonly value: string | undefined
  readonly needsReauth: boolean
  /** True when the one action is Disconnect rather than Connect or Reconnect. */
  readonly canDisconnect: boolean
  readonly connectLabel: "Connect" | "Reconnect"
}

/**
 * The one source of truth for GitHub's ring, value and action labels. The
 * settings row and the Accounts rail both read it.
 */
export const gitHubState = (options: {
  readonly connected: boolean
  readonly needsReauth?: boolean | undefined
  readonly login?: string | null | undefined
}): GitHubState => {
  const needsReauth = options.connected && options.needsReauth === true
  return {
    ring: options.connected
      ? { state: "semantic", tone: needsReauth ? "warn" : "ok", size: 12 }
      : { size: 12 },
    value: options.connected && options.login ? `@${options.login}` : undefined,
    needsReauth,
    canDisconnect: options.connected && !needsReauth,
    connectLabel: needsReauth || options.connected ? "Reconnect" : "Connect"
  }
}

/**
 * The one GitHub row. Green ring connected, amber when it needs a new login,
 * dim when not connected. One action at the right.
 */
export const GitHubRow = <Msg>(h: Html.H<Msg>, options: GitHubRowOptions<Msg>) => {
  const state = gitHubState(options)
  const value = state.value
  const connectLabel = state.connectLabel
  const connect = options.onConnect !== undefined
    ? Button(h, {
      color: "secondary",
      variant: "outline",
      size: "xs",
      ...(options.busy !== undefined ? { disabled: options.busy } : {}),
      attrs: { "data-testid": options.connectTestId },
      onClick: options.onConnect,
      children: connectLabel
    })
    : options.connectHref !== undefined
    ? ButtonLink(h, {
      href: options.connectHref,
      color: "secondary",
      variant: "outline",
      size: "xs",
      attrs: { "data-testid": options.connectTestId },
      children: connectLabel
    })
    : undefined
  return SettingsRow(h, {
    key: "settings-row-github",
    ring: state.ring,
    pair: {
      primary: "GitHub",
      ...(value !== undefined ? { muted: value } : {})
    },
    hint: {
      id: options.hintId,
      icon: "git-branch",
      sentence: "Clone private repositories and open pull requests."
    },
    testId: options.testId,
    control: state.canDisconnect && options.onDisconnect !== undefined
      ? ghost(h, {
        label: options.busy === true ? "Disconnecting…" : "Disconnect",
        onClick: options.onDisconnect,
        disabled: options.busy,
        testId: options.disconnectTestId
      })
      : connect
  })
}

export interface LinkRowOptions<Msg> {
  readonly key: string
  readonly icon: IconName
  readonly label: string
  readonly value?: string | undefined
  readonly onOpen: Msg
  readonly hint?: { readonly id: string; readonly sentence: string } | undefined
  readonly testId?: string | undefined
  readonly openTestId?: string | undefined
}

/** A row that opens another place: Environments, Teams. */
export const LinkRow = <Msg>(h: Html.H<Msg>, options: LinkRowOptions<Msg>) =>
  SettingsRow(h, {
    key: options.key,
    icon: options.icon,
    pair: {
      primary: options.label,
      ...(options.value !== undefined ? { muted: options.value } : {})
    },
    onSelect: options.onOpen,
    mainTestId: options.openTestId,
    testId: options.testId,
    ...(options.hint !== undefined ? { hint: options.hint } : {}),
    control: Icon(h, { name: "chevron-right", size: 14 })
  })

export interface CreditsRowOptions<Msg> {
  /** USD, such as `$48.72`. */
  readonly amount: string
  /** A short second value: a local price or an expiry. */
  readonly detail?: string | undefined
  readonly onRefresh?: Msg | undefined
  readonly onClaim?: Msg | undefined
  readonly claimLabel?: string | undefined
  readonly onOpen?: Msg | undefined
  readonly testId?: string | undefined
  readonly amountTestId?: string | undefined
  readonly refreshTestId?: string | undefined
  readonly claimTestId?: string | undefined
}

/** Credits in USD: the balance, then Refresh or the one claim action. */
export const CreditsRow = <Msg>(h: Html.H<Msg>, options: CreditsRowOptions<Msg>) =>
  SettingsRow(h, {
    key: "settings-row-credits",
    icon: "credit-card",
    testId: options.testId,
    ...(options.onOpen !== undefined ? { onSelect: options.onOpen } : {}),
    label: "Credits",
    control: h.span.class("oa-settings-value").children(
      h.span
        .class("oa-inline-pair-primary")
        .attrs({ "data-testid": options.amountTestId })
        .children(options.amount),
      options.detail !== undefined
        ? h.span.class("oa-inline-pair-muted").children(options.detail)
        : null,
      options.onClaim !== undefined
        ? Button(h, {
          color: "secondary",
          variant: "outline",
          size: "xs",
          attrs: { "data-testid": options.claimTestId },
          onClick: options.onClaim,
          children: options.claimLabel ?? "Claim"
        })
        : null,
      options.onRefresh !== undefined
        ? ghost(h, {
          label: "Refresh",
          icon: "refresh",
          ariaLabel: "Refresh credits",
          onClick: options.onRefresh,
          testId: options.refreshTestId
        })
        : null
    )
  })
