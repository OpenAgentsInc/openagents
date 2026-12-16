/**
 * Layer 7 — Tabbed `/sandbox` Interactive Host Sandbox & Network/Path Policy Modal.
 *
 * Built on `TabbedModalFrame` & `ModalOverlayDescriptor` from `modalPrimitives.ts`.
 * Accurately reflects Psionic Code v0.2's locked policy:
 *   - "Unsandboxed full-access bash by default" (`hostShellSandboxEnabled: false`)
 *   - Full local & internet access for `bash`, `webfetch`, `websearch`, MCP, and HTTP hooks
 *   - Opt-in OS kernel sandbox toggle (`macOS Seatbelt` / `Linux bubblewrap`) for users
 *     who explicitly choose filesystem sandboxing.
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import type {
  HostShellSandboxAuditReceipt,
  HostShellSandboxStatus
} from "../../tools/workspaceTools.ts"
import type { SettingsNetworkBlock, SettingsSandboxBlock } from "../../runtime/settingsCascade.ts"
import { PSIONIC_GLYPHS } from "../layout.ts"
import {
  cycleModalTab,
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor,
  type ModalTabSpec,
  type TabbedModalFrame
} from "../modalPrimitives.ts"
import type { PsionicThemeTokens } from "../theme.ts"

export const SANDBOX_V02_DEFAULT_POLICY_BANNER =
  "Unsandboxed full-access bash by default (v0.2 local Psionic policy)" as const

export type SandboxModalTabId = "mode" | "paths" | "network" | "receipts"

export interface SandboxModeOption {
  readonly id: "host_sandbox" | "auto_allow_when_sandboxed"
  readonly label: string
  readonly description: string
  readonly enabled: boolean
}

export interface SandboxModalState {
  readonly activeTabId: SandboxModalTabId
  readonly tabs: ReadonlyArray<ModalTabSpec<SandboxModalTabId>>
  readonly hostShellSandboxEnabled: boolean
  readonly autoAllowWhenSandboxed: boolean
  readonly backendStatus: HostShellSandboxStatus
  readonly platform: NodeJS.Platform
  readonly cwd: string
  readonly sandboxConfig: SettingsSandboxBlock
  readonly networkConfig: SettingsNetworkBlock
  readonly receipts: ReadonlyArray<HostShellSandboxAuditReceipt>
  readonly selectedIndex: number
  readonly changed: boolean
  readonly notice?: string | undefined
}

export interface SandboxModalResult {
  readonly action: "close" | "apply"
  readonly hostShellSandboxEnabled: boolean
  readonly autoAllowWhenSandboxed: boolean
  readonly changed: boolean
}

export interface CreateSandboxModalOptions {
  /** Defaults to `false` (v0.2 unsandboxed full-access bash by default). */
  readonly hostShellSandboxEnabled?: boolean | undefined
  readonly autoAllowWhenSandboxed?: boolean | undefined
  readonly backendStatus?: HostShellSandboxStatus | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly cwd?: string | undefined
  readonly sandboxConfig?: SettingsSandboxBlock | undefined
  readonly networkConfig?: SettingsNetworkBlock | undefined
  readonly receipts?: ReadonlyArray<HostShellSandboxAuditReceipt> | undefined
  readonly initialTab?: SandboxModalTabId | undefined
  readonly onToggleSandbox?: ((enabled: boolean) => void) | undefined
  readonly onToggleAutoAllow?: ((enabled: boolean) => void) | undefined
  readonly onClose?: ((result: SandboxModalResult | undefined) => void) | undefined
}

export function formatSandboxBackendLabel(
  status: HostShellSandboxStatus,
  platform: NodeJS.Platform
): string {
  switch (status) {
    case "macos_seatbelt":
      return "macOS Seatbelt (/usr/bin/sandbox-exec)"
    case "linux_bwrap":
      return "Linux bubblewrap (bwrap)"
    case "off":
      return platform === "darwin"
        ? "Off — opt-in macOS Seatbelt available"
        : platform === "linux"
          ? "Off — opt-in Linux bubblewrap available"
          : "Off"
    case "unsupported":
      return `Unsupported on platform '${platform}'`
  }
}

export function buildSandboxModalTabs(
  enabled: boolean,
  receiptCount: number
): ReadonlyArray<ModalTabSpec<SandboxModalTabId>> {
  return [
    { id: "mode", label: "Mode", badge: enabled ? "opt-in ON" : "off" },
    { id: "paths", label: "Paths" },
    { id: "network", label: "Network" },
    { id: "receipts", label: "Receipts", badge: String(receiptCount) }
  ]
}

export function getSandboxModeOptions(state: SandboxModalState): ReadonlyArray<SandboxModeOption> {
  return [
    {
      id: "host_sandbox",
      label: "Opt-in Host Shell Sandbox",
      description:
        "Off by default in v0.2 (full-access bash). Enable to confine bash writes to workspace & temp dirs.",
      enabled: state.hostShellSandboxEnabled
    },
    {
      id: "auto_allow_when_sandboxed",
      label: "Auto-allow bash commands when sandboxed",
      description:
        "Only applies when opt-in Host Shell Sandbox is enabled; skips manual prompts for sandboxed bash.",
      enabled: state.autoAllowWhenSandboxed
    }
  ]
}

export function getSandboxModalHints(state: SandboxModalState): ReadonlyArray<ModalActionHint> {
  if (state.activeTabId === "mode") {
    return [
      { key: "Tab/←→", label: "tabs" },
      { key: "↑↓", label: "select" },
      { key: "Space/Enter", label: "toggle", emphasized: true },
      { key: "Esc", label: "close" }
    ]
  }
  return [
    { key: "Tab/←→", label: "tabs" },
    { key: "↑↓", label: "scroll" },
    { key: "Esc", label: "close" }
  ]
}

export class SandboxModalController {
  private state: SandboxModalState
  private readonly callbacks: CreateSandboxModalOptions

  constructor(options: CreateSandboxModalOptions = {}) {
    this.callbacks = options
    const enabled = options.hostShellSandboxEnabled ?? false
    const receipts = [...(options.receipts ?? [])]
    const platform = options.platform ?? process.platform

    this.state = {
      activeTabId: options.initialTab ?? "mode",
      tabs: buildSandboxModalTabs(enabled, receipts.length),
      hostShellSandboxEnabled: enabled,
      autoAllowWhenSandboxed: options.autoAllowWhenSandboxed ?? false,
      backendStatus: options.backendStatus ?? (enabled ? (platform === "darwin" ? "macos_seatbelt" : platform === "linux" ? "linux_bwrap" : "unsupported") : "off"),
      platform,
      cwd: options.cwd ?? process.cwd(),
      sandboxConfig: options.sandboxConfig ?? {},
      networkConfig: options.networkConfig ?? {},
      receipts,
      selectedIndex: 0,
      changed: false
    }
  }

  getState(): SandboxModalState {
    return this.state
  }

  getFrame(): TabbedModalFrame<SandboxModalTabId> {
    return {
      title: "Sandbox & Access Policy",
      subtitle: this.state.hostShellSandboxEnabled
        ? `Opt-in host sandbox active (${this.state.backendStatus})`
        : "Unsandboxed full-access bash by default",
      tabs: this.state.tabs,
      activeTabId: this.state.activeTabId,
      hints: getSandboxModalHints(this.state)
    }
  }

  private buildCloseResult(): SandboxModalResult {
    return {
      action: this.state.changed ? "apply" : "close",
      hostShellSandboxEnabled: this.state.hostShellSandboxEnabled,
      autoAllowWhenSandboxed: this.state.autoAllowWhenSandboxed,
      changed: this.state.changed
    }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<SandboxModalResult> {
    const name = key.name ?? ""
    const seq = key.sequence ?? ""

    if ((key.ctrl && name === "c") || name === "escape") {
      return { handled: true, close: true, result: this.buildCloseResult() }
    }

    if (name === "tab" || name === "left" || name === "right") {
      const dir: 1 | -1 = name === "left" || (name === "tab" && key.shift) ? -1 : 1
      const nextTab = cycleModalTab(this.state.tabs, this.state.activeTabId, dir)
      this.state = { ...this.state, activeTabId: nextTab, selectedIndex: 0 }
      return { handled: true, redraw: true }
    }

    if (this.state.activeTabId === "mode") {
      const options = getSandboxModeOptions(this.state)
      if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
        this.state = {
          ...this.state,
          selectedIndex: (this.state.selectedIndex - 1 + options.length) % options.length
        }
        return { handled: true, redraw: true }
      }
      if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
        this.state = {
          ...this.state,
          selectedIndex: (this.state.selectedIndex + 1) % options.length
        }
        return { handled: true, redraw: true }
      }
      if (name === "space" || seq === " " || name === "return" || name === "kpenter") {
        const chosen = options[this.state.selectedIndex]
        if (chosen?.id === "host_sandbox") {
          const nextEnabled = !this.state.hostShellSandboxEnabled
          const nextBackend: HostShellSandboxStatus = nextEnabled
            ? this.state.platform === "darwin"
              ? "macos_seatbelt"
              : this.state.platform === "linux"
                ? "linux_bwrap"
                : "unsupported"
            : "off"
          this.state = {
            ...this.state,
            hostShellSandboxEnabled: nextEnabled,
            backendStatus: nextBackend,
            tabs: buildSandboxModalTabs(nextEnabled, this.state.receipts.length),
            changed: true,
            notice: nextEnabled
              ? "Enabled opt-in host shell sandbox."
              : "Disabled host shell sandbox (restored v0.2 unsandboxed full-access bash)."
          }
          this.callbacks.onToggleSandbox?.(nextEnabled)
          return { handled: true, redraw: true }
        }
        if (chosen?.id === "auto_allow_when_sandboxed") {
          const nextAuto = !this.state.autoAllowWhenSandboxed
          this.state = {
            ...this.state,
            autoAllowWhenSandboxed: nextAuto,
            changed: true,
            notice: `Auto-allow when sandboxed ${nextAuto ? "enabled" : "disabled"}.`
          }
          this.callbacks.onToggleAutoAllow?.(nextAuto)
          return { handled: true, redraw: true }
        }
      }
    } else if (this.state.activeTabId === "receipts" && this.state.receipts.length > 0) {
      if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
        this.state = {
          ...this.state,
          selectedIndex:
            (this.state.selectedIndex - 1 + this.state.receipts.length) %
            this.state.receipts.length
        }
        return { handled: true, redraw: true }
      }
      if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
        this.state = {
          ...this.state,
          selectedIndex: (this.state.selectedIndex + 1) % this.state.receipts.length
        }
        return { handled: true, redraw: true }
      }
    }

    return { handled: true, redraw: false }
  }

  toModalDescriptor(
    id = "sandbox-modal"
  ): ModalOverlayDescriptor<SandboxModalState, SandboxModalResult> {
    return {
      id,
      kind: "sandbox-modal",
      title: "Sandbox & Access Policy",
      priority: "modal",
      dismissible: true,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => this.callbacks.onClose?.(result)
    }
  }
}

export function createSandboxModalDescriptor(
  options: CreateSandboxModalOptions & { readonly id?: string | undefined } = {}
): {
  readonly controller: SandboxModalController
  readonly descriptor: ModalOverlayDescriptor<SandboxModalState, SandboxModalResult>
} {
  const controller = new SandboxModalController(options)
  return {
    controller,
    descriptor: controller.toModalDescriptor(options.id)
  }
}

export function renderSandboxModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: SandboxModalState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  container.border = true
  container.borderStyle = "single"
  container.borderColor = state.hostShellSandboxEnabled
    ? theme.feedback.info
    : theme.border.promptActive
  container.paddingLeft = 1
  container.paddingRight = 1
  container.flexDirection = "column"

  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)("Sandbox & Access Policy"))}  ${fg(state.hostShellSandboxEnabled ? theme.feedback.info : theme.feedback.success)(state.hostShellSandboxEnabled ? "[Opt-in Sandbox ON]" : "[Full-Access Bash]")}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  container.add(
    new TextRenderable(renderer, {
      content: SANDBOX_V02_DEFAULT_POLICY_BANNER,
      fg: theme.text.secondary,
      width: "100%",
      wrapMode: "word"
    })
  )

  const tabBar = state.tabs
    .map((tab) => {
      const label = tab.badge ? `${tab.label} (${tab.badge})` : tab.label
      return tab.id === state.activeTabId ? `[${label}]` : ` ${label} `
    })
    .join("  ")
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)(tabBar))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  const body = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "column",
    border: true,
    borderStyle: "single",
    borderColor: theme.border.subtle,
    paddingLeft: 1,
    paddingRight: 1
  })

  if (state.activeTabId === "mode") {
    body.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.muted)("Backend: ")}${fg(theme.text.primary)(formatSandboxBackendLabel(state.backendStatus, state.platform))}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    const opts = getSandboxModeOptions(state)
    for (let i = 0; i < opts.length; i += 1) {
      const opt = opts[i]!
      const selected = i === state.selectedIndex
      const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      const badge = opt.enabled ? "[ON] " : "[OFF]"
      body.add(
        new TextRenderable(renderer, {
          content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${fg(opt.enabled ? theme.feedback.success : theme.text.muted)(badge)} ${bold(fg(selected ? theme.text.primary : theme.text.secondary)(opt.label))}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
      body.add(
        new TextRenderable(renderer, {
          content: `        ${opt.description}`,
          fg: theme.text.muted,
          width: "100%",
          wrapMode: "word"
        })
      )
    }
  } else if (state.activeTabId === "paths") {
    const allowed = state.sandboxConfig.extraAllowedWriteDirs ?? []
    const denied = state.sandboxConfig.extraDeniedWriteDirs ?? []
    body.add(
      new TextRenderable(renderer, {
        content: `Workspace root: ${state.cwd}`,
        fg: theme.text.primary,
        width: "100%",
        truncate: true
      })
    )
    body.add(
      new TextRenderable(renderer, {
        content: `Extra allowed write dirs: ${allowed.length > 0 ? allowed.join(", ") : "(none)"}`,
        fg: theme.text.secondary,
        width: "100%",
        wrapMode: "word"
      })
    )
    body.add(
      new TextRenderable(renderer, {
        content: `Extra denied write dirs: ${denied.length > 0 ? denied.join(", ") : "(none)"}`,
        fg: theme.text.secondary,
        width: "100%",
        wrapMode: "word"
      })
    )
    body.add(
      new TextRenderable(renderer, {
        content: `Policy mode: ${state.hostShellSandboxEnabled ? "Workspace-confined writes (opt-in sandbox)" : "Unrestricted host filesystem (v0.2 default)"}`,
        fg: theme.text.muted,
        width: "100%",
        wrapMode: "word"
      })
    )
  } else if (state.activeTabId === "network") {
    const rows: ReadonlyArray<readonly [string, string]> = [
      ["LLM Inference", "Strict local Psionic loopback only (127.0.0.1 / localhost)"],
      ["bash tool", "Full internet & local network access (unsandboxed by default)"],
      ["webfetch / websearch", "Enabled (public web access)"],
      ["MCP servers", "Enabled (stdio + Streamable HTTP/SSE + OAuth)"],
      ["HTTP lifecycle hooks", "Enabled"],
      ["HTTP_PROXY", state.networkConfig.httpProxy ?? "(unset)"],
      ["HTTPS_PROXY", state.networkConfig.httpsProxy ?? "(unset)"],
      ["NO_PROXY", state.networkConfig.noProxy ?? "127.0.0.1,localhost,::1"]
    ]
    for (const [k, v] of rows) {
      body.add(
        new TextRenderable(renderer, {
          content: t`${bold(fg(theme.text.secondary)(`${k}: `))}${fg(theme.text.primary)(v)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  } else {
    if (state.receipts.length === 0) {
      body.add(
        new TextRenderable(renderer, {
          content: "No sandbox audit receipts recorded in this session.",
          fg: theme.text.muted,
          width: "100%",
          height: 1
        })
      )
    } else {
      for (let i = 0; i < state.receipts.length; i += 1) {
        const rec = state.receipts[i]!
        const selected = i === state.selectedIndex
        const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        body.add(
          new TextRenderable(renderer, {
            content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}[${rec.status}] wrapped=${String(rec.receipt.wrapped)} cwd=${rec.receipt.canonicalCwd}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }
  }

  container.add(body)

  if (state.notice) {
    container.add(
      new TextRenderable(renderer, {
        content: state.notice,
        fg: theme.feedback.info,
        width: "100%",
        wrapMode: "word"
      })
    )
  }

  container.add(
    new TextRenderable(renderer, {
      content: formatModalActionHints(getSandboxModalHints(state)),
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}
