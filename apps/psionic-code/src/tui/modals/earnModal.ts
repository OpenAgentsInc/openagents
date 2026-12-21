/**
 * Interactive `/earn` Zero-Cost Gemini Helium Concierge TUI Modal (`psionic/oa-earn`, `#14978`).
 *
 * Opened via `/earn` or by clicking the `⚡ /earn` footer rail pill.
 * Keeps the user's active coding `ChatSession` 100% untouched while guiding them through:
 *   1. Selling Agent Traces (`ATIF-v2.0` -> `#authority` Coax Wasm scrub -> Dave `NIP-44 v2` -> `0`-fee Spark sats)
 *   2. Previewing & pre-opting into Spare Compute, GitHub Issues, Bug Reports & Psionic Optimization
 *   3. Reviewing settled Spark L2 payout receipts
 */
import type * as Effect from "effect/Effect"
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import { formatSatsNumber } from "@openagentsinc/wallet"
import { loginWithBrowserOAuth, readStoredOpenAgentsAuth } from "../../auth/openagentsAuth.ts"
import {
  EarnConciergeSession,
  type EarnConciergeSessionOptions,
  type EarnTurnDisplayMessage
} from "../../earn/earnConciergeAgent.ts"
import {
  notifyEarnStateChanged,
  readEarnModeStateSync,
  updateEarnModeStateSync
} from "../../earn/earnState.ts"
import type { EarnLocalOverview, PendingEarnSaleOffer } from "../../earn/earnTools.ts"
import { getPsionicWalletRuntime } from "../../wallet/walletRuntime.ts"
import { PSIONIC_GLYPHS } from "../layout.ts"
import {
  cycleModalTab,
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor
} from "../modalPrimitives.ts"
import type { PsionicThemeTokens } from "../theme.ts"

export type EarnModalTabId = "chat" | "lanes" | "history"

export const EARN_MODAL_TABS: ReadonlyArray<{
  readonly id: EarnModalTabId
  readonly label: string
}> = [
  { id: "chat", label: "Chat (Helium · $0)" },
  { id: "lanes", label: "5 Lanes" },
  { id: "history", label: "History" }
]

export type UpcomingEarnLaneKey =
  | "compute"
  | "githubIssues"
  | "bugReports"
  | "psionicOptimization"

export interface EarnModalState {
  readonly activeTab: EarnModalTabId
  readonly overview: EarnLocalOverview
  readonly messages: ReadonlyArray<EarnTurnDisplayMessage>
  readonly streamingDraft: string
  readonly activeToolName?: string | undefined
  readonly pendingOffer: PendingEarnSaleOffer | null
  readonly inputActive: boolean
  readonly inputDraft: string
  readonly scrollOffset: number
  readonly busyMessage?: string | undefined
  readonly statusMessage?: string | undefined
  readonly errorMessage?: string | undefined
}

export type EarnModalAction =
  | { readonly type: "send_message"; readonly text: string }
  | { readonly type: "quick_scan_negotiate" }
  | { readonly type: "approve_offer" }
  | { readonly type: "decline_offer" }
  | { readonly type: "toggle_earn_mode" }
  | { readonly type: "toggle_default_visibility" }
  | { readonly type: "toggle_lane_opt_in"; readonly lane: UpcomingEarnLaneKey }
  | { readonly type: "toggle_only_on_ac" }
  | { readonly type: "refresh_overview" }
  | { readonly type: "trigger_login" }

export interface EarnModalKeyReduction {
  readonly state: EarnModalState
  readonly result: ModalKeyResult<void>
  readonly action?: EarnModalAction | undefined
}

export function createInitialEarnModalState(
  overview: EarnLocalOverview,
  initialTab: EarnModalTabId = "chat"
): EarnModalState {
  return {
    activeTab: initialTab,
    overview,
    messages: [],
    streamingDraft: "",
    pendingOffer: null,
    inputActive: false,
    inputDraft: "",
    scrollOffset: 0
  }
}

export interface EarnModalDescriptorOptions {
  readonly initialState: EarnModalState
  readonly onChange: () => void
  readonly onAction: (
    action: EarnModalAction,
    updateState: (updater: (prev: EarnModalState) => EarnModalState) => void
  ) => void
  readonly onClose?: (() => void) | undefined
}

export type EarnModalDescriptor = ModalOverlayDescriptor<EarnModalState, void> & {
  readonly handlePaste: (text: string) => ModalKeyResult<void>
}

export function createEarnModalDescriptor(options: EarnModalDescriptorOptions): {
  readonly descriptor: EarnModalDescriptor
  readonly updateState: (updater: (prev: EarnModalState) => EarnModalState) => void
} {
  let current = options.initialState
  const updateState = (updater: (prev: EarnModalState) => EarnModalState): void => {
    current = updater(current)
    options.onChange()
  }

  const descriptor: EarnModalDescriptor = {
    id: "earn-modal",
    kind: "earn-modal",
    title: "Earn Mode (Gemini Helium · Free)",
    priority: "modal",
    dismissible: true,
    getState: () => current,
    handleKey: (key: ModalKeyInput): ModalKeyResult<void> => {
      const reduced = reduceEarnModalKey(current, key)
      current = reduced.state
      if (reduced.action) {
        options.onAction(reduced.action, updateState)
      }
      return reduced.result
    },
    handlePaste: (text: string): ModalKeyResult<void> => {
      const reduced = reduceEarnModalPaste(current, text)
      current = reduced.state
      return reduced.result
    },
    onClose: () => {
      options.onClose?.()
    }
  }

  return { descriptor, updateState }
}

const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g

function sanitizeEarnPromptInput(raw: string): string {
  return raw
    .replace(ANSI_RE, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\x00-\x1f\x7f]/g, "")
}

export function reduceEarnModalPaste(
  state: EarnModalState,
  rawText: string
): EarnModalKeyReduction {
  const sanitized = sanitizeEarnPromptInput(rawText)
  if (!sanitized) {
    return {
      state,
      result: state.inputActive ? { handled: true, redraw: false } : { handled: false }
    }
  }
  return {
    state: {
      ...state,
      activeTab: "chat",
      inputActive: true,
      inputDraft: `${state.inputDraft}${sanitized}`.slice(0, 600),
      errorMessage: undefined
    },
    result: { handled: true, redraw: true }
  }
}

export function reduceEarnModalKey(
  state: EarnModalState,
  key: ModalKeyInput
): EarnModalKeyReduction {
  const name = (key.name ?? "").toLowerCase()

  if (state.inputActive) {
    if (name === "escape") {
      return {
        state: { ...state, inputActive: false, errorMessage: undefined },
        result: { handled: true, redraw: true }
      }
    }
    if (name === "return" || name === "enter") {
      const trimmed = state.inputDraft.trim()
      if (!trimmed) {
        return {
          state: { ...state, inputActive: false },
          result: { handled: true, redraw: true }
        }
      }
      return {
        state: {
          ...state,
          inputActive: false,
          inputDraft: "",
          scrollOffset: 0,
          busyMessage: "Asking Gemini Helium (free)…",
          errorMessage: undefined
        },
        result: { handled: true, redraw: true },
        action: { type: "send_message", text: trimmed }
      }
    }
    if (name === "backspace") {
      return {
        state: { ...state, inputDraft: state.inputDraft.slice(0, -1) },
        result: { handled: true, redraw: true }
      }
    }
    if (name === "space") {
      return {
        state: { ...state, inputDraft: `${state.inputDraft} `.slice(0, 600) },
        result: { handled: true, redraw: true }
      }
    }
    const ch = key.sequence ?? (name.length === 1 ? name : "")
    if (ch && !key.ctrl && !key.meta && ch !== "\r" && ch !== "\n" && ch !== "\t") {
      const clean = sanitizeEarnPromptInput(ch)
      if (clean) {
        return {
          state: { ...state, inputDraft: `${state.inputDraft}${clean}`.slice(0, 600) },
          result: { handled: true, redraw: true }
        }
      }
    }
    return { state, result: { handled: true, redraw: false } }
  }

  if (name === "escape" || name === "q") {
    return { state, result: { handled: true, close: true } }
  }
  if (name === "tab") {
    const nextTab = cycleModalTab(EARN_MODAL_TABS, state.activeTab, key.shift ? -1 : 1)
    return {
      state: { ...state, activeTab: nextTab, scrollOffset: 0, errorMessage: undefined },
      result: { handled: true, redraw: true }
    }
  }
  if (name === "m") {
    return {
      state: { ...state, errorMessage: undefined },
      result: { handled: true, redraw: true },
      action: { type: "toggle_earn_mode" }
    }
  }
  if (name === "r") {
    return {
      state: { ...state, busyMessage: "Refreshing local Earn readiness…", errorMessage: undefined },
      result: { handled: true, redraw: true },
      action: { type: "refresh_overview" }
    }
  }

  if (state.activeTab === "chat") {
    if (state.pendingOffer && name === "y") {
      return {
        state: {
          ...state,
          busyMessage: `Confirming ${formatSatsNumber(state.pendingOffer.totalPayoutSats)} sats sale with Dave…`,
          errorMessage: undefined
        },
        result: { handled: true, redraw: true },
        action: { type: "approve_offer" }
      }
    }
    if (state.pendingOffer && name === "n") {
      return {
        state: {
          ...state,
          pendingOffer: null,
          statusMessage: "Declined staged trace-sale offer (0 bytes uploaded).",
          errorMessage: undefined
        },
        result: { handled: true, redraw: true },
        action: { type: "decline_offer" }
      }
    }
    if (name === "i" || name === "return" || name === "enter") {
      return {
        state: { ...state, inputActive: true, errorMessage: undefined },
        result: { handled: true, redraw: true }
      }
    }
    if (name === "s") {
      return {
        state: {
          ...state,
          busyMessage: "Scanning local traces & negotiating quote with Dave…",
          errorMessage: undefined
        },
        result: { handled: true, redraw: true },
        action: { type: "quick_scan_negotiate" }
      }
    }
    if (name === "v") {
      return {
        state: { ...state, errorMessage: undefined },
        result: { handled: true, redraw: true },
        action: { type: "toggle_default_visibility" }
      }
    }
    if (name === "l" && !state.overview.cloudAuthenticated) {
      return {
        state: {
          ...state,
          busyMessage: "Opening OpenAgents Cloud login…",
          errorMessage: undefined
        },
        result: { handled: true, redraw: true },
        action: { type: "trigger_login" }
      }
    }
    if (name === "up" || name === "k") {
      return {
        state: { ...state, scrollOffset: state.scrollOffset + 2 },
        result: { handled: true, redraw: true }
      }
    }
    if (name === "down" || name === "j") {
      return {
        state: { ...state, scrollOffset: Math.max(0, state.scrollOffset - 2) },
        result: { handled: true, redraw: true }
      }
    }
    return { state, result: { handled: true, redraw: false } }
  }

  if (state.activeTab === "lanes") {
    const laneKeyMap: Readonly<Record<string, UpcomingEarnLaneKey>> = {
      "1": "compute",
      "2": "githubIssues",
      "3": "bugReports",
      "4": "psionicOptimization"
    }
    const matchedLane = laneKeyMap[name]
    if (matchedLane) {
      return {
        state,
        result: { handled: true, redraw: true },
        action: { type: "toggle_lane_opt_in", lane: matchedLane }
      }
    }
    if (name === "a") {
      return {
        state,
        result: { handled: true, redraw: true },
        action: { type: "toggle_only_on_ac" }
      }
    }
    if (name === "v") {
      return {
        state,
        result: { handled: true, redraw: true },
        action: { type: "toggle_default_visibility" }
      }
    }
    return { state, result: { handled: true, redraw: false } }
  }

  // History tab
  if (name === "up" || name === "k") {
    return {
      state: { ...state, scrollOffset: Math.max(0, state.scrollOffset - 1) },
      result: { handled: true, redraw: true }
    }
  }
  if (name === "down" || name === "j") {
    return {
      state: { ...state, scrollOffset: state.scrollOffset + 1 },
      result: { handled: true, redraw: true }
    }
  }
  return { state, result: { handled: true, redraw: false } }
}

function wrapPlainTextLines(text: string, maxCols: number): Array<string> {
  const safeWidth = Math.max(36, maxCols)
  const out: Array<string> = []
  for (const rawPara of text.split("\n")) {
    const para = rawPara.trimEnd()
    if (para.length <= safeWidth) {
      out.push(para)
      continue
    }
    const words = para.split(/\s+/)
    let line = ""
    for (const w of words) {
      if (!line) {
        line = w.slice(0, safeWidth)
      } else if (line.length + 1 + w.length <= safeWidth) {
        line = `${line} ${w}`
      } else {
        out.push(line)
        line = w.slice(0, safeWidth)
      }
    }
    if (line) out.push(line)
  }
  return out
}

function getEarnFooterHints(state: EarnModalState): ReadonlyArray<ModalActionHint> {
  if (state.inputActive) {
    return [
      { key: "Enter", label: "send to Helium ($0)" },
      { key: "Esc", label: "cancel input" }
    ]
  }
  const hints: Array<ModalActionHint> = [{ key: "Tab", label: "switch tab" }]
  if (state.activeTab === "chat") {
    if (state.pendingOffer) {
      hints.push({ key: "y", label: "confirm & settle sats" }, { key: "n", label: "decline" })
    }
    hints.push(
      { key: "i/Enter", label: "ask Helium" },
      { key: "s", label: "scan & quote" },
      { key: "v", label: `vis:${state.overview.state.defaultTraceVisibility}` },
      { key: "m", label: state.overview.state.enabled ? "pause" : "enable" }
    )
    if (!state.overview.cloudAuthenticated) {
      hints.push({ key: "l", label: "log in" })
    }
  } else if (state.activeTab === "lanes") {
    hints.push(
      { key: "1-4", label: "opt-in lane" },
      { key: "a", label: "AC-only" },
      { key: "v", label: "trace vis" },
      { key: "m", label: "on/off" }
    )
  } else {
    hints.push({ key: "↑/↓", label: "scroll" }, { key: "r", label: "refresh" })
  }
  hints.push({ key: "Esc", label: "close" })
  return hints
}

export function renderEarnModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: EarnModalState
): BoxRenderable {
  const cols = typeof renderer.width === "number" && renderer.width > 40 ? renderer.width - 10 : 84
  const root = new BoxRenderable(renderer, {
    id: "psionic-earn-modal",
    width: "100%",
    flexDirection: "column",
    border: true,
    borderStyle: "rounded",
    borderColor: theme.border.promptActive,
    backgroundColor: theme.dialog.surface,
    paddingLeft: 2,
    paddingRight: 2,
    paddingTop: 1,
    paddingBottom: 1,
    gap: 1
  })

  const ov = state.overview
  const statusPill = ov.state.enabled ? "ON" : "PAUSED"
  const unsoldLabel =
    ov.unsoldEligibleCount > 0
      ? `${ov.unsoldEligibleCount} unsold trace(s)`
      : "0 unsold traces"
  const estimateLine =
    ov.unsoldEligibleCount > 0
      ? `Estimate (unquoted): ~₿ ${formatSatsNumber(ov.estimatedPrivateTotalSats)}–${formatSatsNumber(ov.estimatedPublicTotalSats)} sats across ${ov.unsoldEligibleCount} trace(s) · final payout set on offer`
      : "Estimate (unquoted): 0 eligible local traces found yet"
  root.add(
    new TextRenderable(renderer, {
      id: "psionic-earn-header",
      content: t`${bold(fg(theme.text.primary)(`⚡ Earn Mode [${statusPill}]`))}  ${bold(fg(theme.text.accent)(`₿ ${formatSatsNumber(ov.walletBalanceSats)} sats`))}  ${fg(theme.text.muted)(`${unsoldLabel} · Gemini Helium ($0.00)`)}`,
      width: "100%",
      height: 1,
      flexShrink: 0,
      truncate: true
    })
  )
  root.add(
    new TextRenderable(renderer, {
      id: "psionic-earn-estimate",
      content: t`${fg(theme.text.secondary)(estimateLine)}`,
      width: "100%",
      height: 1,
      flexShrink: 0,
      truncate: true
    })
  )

  const tabStrip = EARN_MODAL_TABS.map((tab) =>
    tab.id === state.activeTab ? `[${tab.label}]` : ` ${tab.label} `
  ).join("  ")
  root.add(
    new TextRenderable(renderer, {
      id: "psionic-earn-tabs",
      content: t`${fg(theme.text.accent)(tabStrip)}`,
      width: "100%",
      height: 1,
      flexShrink: 0,
      truncate: true
    })
  )

  const body = new BoxRenderable(renderer, {
    id: "psionic-earn-body",
    width: "100%",
    flexDirection: "column",
    flexShrink: 1,
    gap: 0
  })

  const addLine = (id: string, text: string, color: string = theme.text.primary) => {
    body.add(
      new TextRenderable(renderer, {
        id,
        content: t`${fg(color)(text)}`,
        width: "100%",
        height: 1,
        flexShrink: 0,
        truncate: true
      })
    )
  }

  if (state.activeTab === "chat") {
    if (!ov.cloudAuthenticated) {
      addLine(
        "earn-unauth-1",
        "Log in to OpenAgents Cloud (free, $0.00 balance required) to chat with the Gemini Helium Earn Concierge.",
        theme.feedback.warning
      )
      addLine(
        "earn-unauth-2",
        "Press [l] to log in now, or review local readiness & lane toggles via [Tab].",
        theme.text.secondary
      )
      addLine("earn-unauth-sp", "")
    }

    const renderedLines: Array<{ readonly text: string; readonly color: string }> = []
    if (state.messages.length === 0 && !state.streamingDraft) {
      renderedLines.push({
        text: "Helium Concierge guides you to monetize scrubbed coding traces today (0-fee Spark sats) and pre-configure upcoming Compute, GitHub Issues, Bug Reports & Psionic Optimization lanes.",
        color: theme.text.muted
      })
      renderedLines.push({
        text: "Press [s] to scan & quote unsold traces with Sovereign Agent #4 (Dave), or [i] to ask anything.",
        color: theme.text.secondary
      })
    } else {
      for (const msg of state.messages) {
        if (msg.role === "tool") {
          renderedLines.push({
            text: `  ✓ ${msg.toolName ?? "earn_tool"}`,
            color: theme.text.muted
          })
          continue
        }
        const prefix = msg.role === "user" ? "You: " : "Helium: "
        const color = msg.role === "user" ? theme.text.accent : theme.text.primary
        const wrapped = wrapPlainTextLines(`${prefix}${msg.text}`, cols)
        for (const l of wrapped) {
          renderedLines.push({ text: l, color })
        }
      }
      if (state.streamingDraft) {
        const wrapped = wrapPlainTextLines(`Helium: ${state.streamingDraft}▌`, cols)
        for (const l of wrapped) {
          renderedLines.push({ text: l, color: theme.text.primary })
        }
      }
    }

    if (state.activeToolName) {
      renderedLines.push({
        text: `  ${PSIONIC_GLYPHS.play} running ${state.activeToolName}…`,
        color: theme.text.accent
      })
    }

    const maxViewport = state.pendingOffer ? 8 : 12
    const total = renderedLines.length
    const end = Math.max(1, total - Math.min(state.scrollOffset, Math.max(0, total - 1)))
    const start = Math.max(0, end - maxViewport)
    renderedLines.slice(start, end).forEach((entry, idx) => {
      addLine(`earn-chat-ln-${idx}`, entry.text, entry.color)
    })

    if (state.pendingOffer) {
      const po = state.pendingOffer
      addLine("earn-offer-sp", "")
      addLine(
        "earn-offer-hdr",
        `┌─ Dave NIP-44 v2 Offer Card · +₿ ${formatSatsNumber(po.totalPayoutSats)} sats (0-fee Spark L2)`,
        theme.feedback.success
      )
      addLine(
        "earn-offer-det",
        `│ Traces: ${po.traceCount} · Visibility: ${po.visibility} · Wasm redactions: ${po.redactionsApplied} · Buyer reserve: ₿ ${formatSatsNumber(po.daveVerifiedBalanceSats)} sats`,
        theme.text.primary
      )
      addLine(
        "earn-offer-cta",
        `└─ Press [y] to sign kind:31920 agreement & receive ₿ ${formatSatsNumber(po.totalPayoutSats)} sats, or [n] to decline.`,
        theme.text.accent
      )
    }

    addLine("earn-in-sp", "")
    if (state.inputActive) {
      addLine("earn-input-row", `Ask Helium > ${state.inputDraft}▌`, theme.text.accent)
    } else {
      addLine(
        "earn-input-idle",
        "Press [i] or [Enter] to message Gemini Helium ($0.00 sponsored · 0 coding context used)",
        theme.text.muted
      )
    }
  } else if (state.activeTab === "lanes") {
    const lanesCfg = ov.state.lanes
    addLine(
      "earn-lane-live",
      `[LIVE]  Agent Traces (ATIF-v2.0) · [v] default=${ov.state.defaultTraceVisibility} · Coax Wasm secret-scrub -> Dave NIP-44 v2 -> 0-fee Spark sats`,
      theme.feedback.success
    )
    addLine("earn-lane-sp", "")
    addLine(
      "earn-lane-1",
      `[1] Spare Compute [SOON]       opt-in=${lanesCfg.compute.optInWhenLive ? "ON " : "OFF"} · [a] AC-only=${lanesCfg.compute.onlyOnAc ? "yes" : "no"} · OACI PQ2 & BEP-52 swarm`,
      lanesCfg.compute.optInWhenLive ? theme.text.accent : theme.text.secondary
    )
    addLine(
      "earn-lane-2",
      `[2] GitHub Issues [SOON]       opt-in=${lanesCfg.githubIssues.optInWhenLive ? "ON " : "OFF"} · Reproducible minimal-repro & NIP-MKT Spark bounties`,
      lanesCfg.githubIssues.optInWhenLive ? theme.text.accent : theme.text.secondary
    )
    addLine(
      "earn-lane-3",
      `[3] Bug Reports [SOON]         opt-in=${lanesCfg.bugReports.optInWhenLive ? "ON " : "OFF"} · Wasm-scrubbed ATIF-v2.0 harness/model fault slices`,
      lanesCfg.bugReports.optInWhenLive ? theme.text.accent : theme.text.secondary
    )
    addLine(
      "earn-lane-4",
      `[4] Psionic Optimization [SOON] opt-in=${lanesCfg.psionicOptimization.optInWhenLive ? "ON " : "OFF"} · /rsi Vault & kernel Pareto bounties + PLG-06 70/20/10 royalties`,
      lanesCfg.psionicOptimization.optInWhenLive ? theme.text.accent : theme.text.secondary
    )
  } else {
    const receipts = ov.state.receipts
    addLine(
      "earn-hist-sum",
      `Lifetime Earned: ₿ ${formatSatsNumber(ov.state.stats.totalEarnedSats)} sats across ${ov.state.stats.settledTraceCount} trace(s)`,
      theme.text.accent
    )
    if (receipts.length === 0) {
      addLine(
        "earn-hist-empty",
        "No settled sales yet. Switch to [Chat] and press [s] to scan & quote your local traces.",
        theme.text.muted
      )
    } else {
      const start = Math.min(state.scrollOffset, Math.max(0, receipts.length - 1))
      receipts.slice(start, start + 8).forEach((r, idx) => {
        const ts = new Date(r.settledAtMs).toISOString().slice(0, 16).replace("T", " ")
        addLine(
          `earn-hist-${idx}`,
          `  • +₿ ${formatSatsNumber(r.settledSats)} sats · ${r.acceptedCount} trace(s) [${r.visibility}] · ${r.buyerLabel} · ${ts}`,
          theme.text.primary
        )
      })
    }
  }

  root.add(body)

  if (state.busyMessage) {
    root.add(
      new TextRenderable(renderer, {
        id: "psionic-earn-busy",
        content: t`${fg(theme.text.accent)(`${PSIONIC_GLYPHS.play} ${state.busyMessage}`)}`,
        width: "100%",
        height: 1,
        flexShrink: 0,
        truncate: true
      })
    )
  } else if (state.errorMessage) {
    root.add(
      new TextRenderable(renderer, {
        id: "psionic-earn-err",
        content: t`${fg(theme.feedback.error)(state.errorMessage)}`,
        width: "100%",
        height: 1,
        flexShrink: 0,
        truncate: true
      })
    )
  } else if (state.statusMessage) {
    root.add(
      new TextRenderable(renderer, {
        id: "psionic-earn-status",
        content: t`${fg(theme.feedback.success)(state.statusMessage)}`,
        width: "100%",
        height: 1,
        flexShrink: 0,
        truncate: true
      })
    )
  }

  root.add(
    new TextRenderable(renderer, {
      id: "psionic-earn-footer",
      content: t`${fg(theme.text.muted)(formatModalActionHints(getEarnFooterHints(state)))}`,
      width: "100%",
      height: 1,
      flexShrink: 0,
      truncate: true
    })
  )

  container.add(root)
  return root
}

export function createSyncEarnOverviewSnapshot(homeDir?: string): EarnLocalOverview {
  const state = readEarnModeStateSync(homeDir)
  const auth = readStoredOpenAgentsAuth(homeDir)
  let walletInitialized = false
  let walletBalanceSats = 0
  let walletSparkAddress: string | null = null
  let agentNpub: string | null = null
  try {
    const snap = getPsionicWalletRuntime().getSnapshot()
    walletInitialized = snap.initialized
    walletBalanceSats = snap.balanceSats
    walletSparkAddress = snap.sparkAddress ?? null
    agentNpub = snap.npub ?? null
  } catch {
    // Wallet snapshot is optional when uninitialized.
  }
  return {
    state,
    cloudAuthenticated: Boolean(auth?.accessToken?.trim()),
    cloudEmail: auth?.email ?? null,
    walletInitialized,
    walletBalanceSats,
    walletSparkAddress,
    agentNpub,
    unsoldEligibleCount: 0,
    estimatedPrivateTotalSats: 0,
    estimatedPublicTotalSats: 0,
    lanes: [
      { id: "agent_traces", label: "Agent Traces (ATIF-v2.0)", availability: "live", summary: "0-fee Spark sats via Sovereign Agent #4 (Dave)" },
      { id: "spare_compute", label: "Spare Compute", availability: "coming_soon", summary: "Owner-first OACI PQ2 & BEP-52 swarm" },
      { id: "github_issues", label: "GitHub Issues", availability: "coming_soon", summary: "Reproducible triage & NIP-MKT Spark bounties" },
      { id: "bug_reports", label: "Bug Reports", availability: "coming_soon", summary: "Wasm-scrubbed ATIF-v2.0 fault slices" },
      { id: "psionic_optimization", label: "Psionic Optimization", availability: "coming_soon", summary: "/rsi Vault & kernel Pareto bounties + PLG-06 royalties" }
    ]
  }
}

export interface ConnectedEarnModalOptions extends EarnConciergeSessionOptions {
  readonly initialTab?: EarnModalTabId | undefined
  readonly initialPrompt?: string | undefined
  readonly autoStartGreeting?: boolean | undefined
  readonly runEffect?: (<A, E>(eff: Effect.Effect<A, E>) => Promise<A>) | undefined
  readonly onChange: () => void
  readonly onNotice?: ((text: string) => void) | undefined
  readonly onClose?: (() => void) | undefined
}

export function createConnectedEarnModalDescriptor(options: ConnectedEarnModalOptions): {
  readonly descriptor: EarnModalDescriptor
  readonly session: EarnConciergeSession
  readonly waitForIdle: () => Promise<void>
} {
  const concierge = new EarnConciergeSession(options)
  const abortController = new AbortController()
  let closed = false
  let activeTurnPromise: Promise<void> = Promise.resolve()

  const initialOverview = createSyncEarnOverviewSnapshot(options.homeDir)
  const initialState = createInitialEarnModalState(initialOverview, options.initialTab ?? "chat")

  const runConciergeOp = (op: (setState: typeof updateState) => Promise<void>) => {
    const next = activeTurnPromise.then(async () => {
      if (closed) return
      try {
        await op(updateState)
      } catch (err) {
        if (closed) return
        const msg = err instanceof Error ? err.message : String(err)
        updateState((prev) => ({
          ...prev,
          streamingDraft: "",
          activeToolName: undefined,
          busyMessage: undefined,
          errorMessage: msg
        }))
      }
    })
    activeTurnPromise = next
  }

  const syncFromConcierge = async (setState: typeof updateState, statusMessage?: string) => {
    const overview = await concierge.getLocalOverview()
    if (closed) return
    setState((prev) => ({
      ...prev,
      overview,
      messages: [...concierge.getDisplayHistory()],
      pendingOffer: concierge.getPendingOffer(),
      streamingDraft: "",
      activeToolName: undefined,
      busyMessage: undefined,
      ...(statusMessage !== undefined ? { statusMessage } : {}),
      errorMessage: undefined
    }))
  }

  const streamCallbacks = (setState: typeof updateState) => ({
    signal: abortController.signal,
    onTextDelta: (delta: string) => {
      if (closed) return
      setState((prev) => ({
        ...prev,
        streamingDraft: `${prev.streamingDraft}${delta}`
      }))
    },
    onToolActivity: (toolName: string, status: "running" | "done") => {
      if (closed) return
      setState((prev) => ({
        ...prev,
        activeToolName: status === "running" ? toolName : undefined
      }))
    },
    onPendingOffer: (offer: PendingEarnSaleOffer | null) => {
      if (closed) return
      setState((prev) => ({
        ...prev,
        pendingOffer: offer
      }))
    }
  })

  const { descriptor, updateState } = createEarnModalDescriptor({
    initialState,
    onChange: options.onChange,
    onClose: () => {
      closed = true
      abortController.abort()
      options.onClose?.()
    },
    onAction: (action) => {
      if (action.type === "decline_offer") {
        concierge.getToolController().clearPendingOffer()
        return
      }
      if (action.type === "toggle_earn_mode") {
        const cur = readEarnModeStateSync(options.homeDir)
        const next = updateEarnModeStateSync({ enabled: !cur.enabled }, options.homeDir)
        notifyEarnStateChanged()
        runConciergeOp(async (s) => {
          await syncFromConcierge(
            s,
            next.enabled ? "Earn Mode enabled." : "Earn Mode paused."
          )
        })
        return
      }
      if (action.type === "toggle_default_visibility") {
        const cur = readEarnModeStateSync(options.homeDir)
        const nextVis = cur.defaultTraceVisibility === "private" ? "public" : "private"
        updateEarnModeStateSync({ defaultTraceVisibility: nextVis }, options.homeDir)
        notifyEarnStateChanged()
        runConciergeOp(async (s) => {
          await syncFromConcierge(s, `Default trace visibility set to ${nextVis}.`)
        })
        return
      }
      if (action.type === "toggle_lane_opt_in") {
        const cur = readEarnModeStateSync(options.homeDir)
        const nextVal = !cur.lanes[action.lane].optInWhenLive
        const patch =
          action.lane === "compute"
            ? { computeOptInWhenLive: nextVal }
            : action.lane === "githubIssues"
              ? { githubIssuesOptInWhenLive: nextVal }
              : action.lane === "bugReports"
                ? { bugReportsOptInWhenLive: nextVal }
                : { psionicOptimizationOptInWhenLive: nextVal }
        updateEarnModeStateSync(patch, options.homeDir)
        notifyEarnStateChanged()
        runConciergeOp(async (s) => {
          await syncFromConcierge(
            s,
            `Updated ${action.lane} opt-in when live -> ${String(nextVal)}.`
          )
        })
        return
      }
      if (action.type === "toggle_only_on_ac") {
        const cur = readEarnModeStateSync(options.homeDir)
        const nextAc = !cur.lanes.compute.onlyOnAc
        updateEarnModeStateSync({ computeOnlyOnAc: nextAc }, options.homeDir)
        notifyEarnStateChanged()
        runConciergeOp(async (s) => {
          await syncFromConcierge(s, `Spare Compute AC-power-only set to ${String(nextAc)}.`)
        })
        return
      }
      if (action.type === "refresh_overview") {
        runConciergeOp(async (s) => {
          await syncFromConcierge(s, "Refreshed local Earn overview.")
        })
        return
      }
      if (action.type === "trigger_login") {
        runConciergeOp(async (s) => {
          if (!options.runEffect) {
            throw new Error("Run `/login` in Psionic Code to authenticate with OpenAgents Cloud.")
          }
          await options.runEffect(
            loginWithBrowserOAuth({
              openBrowser: process.env["SSH_CONNECTION"] !== "1",
              onUrlReady: (url) => {
                options.onNotice?.(`OpenAgents Cloud login URL: ${url}`)
              }
            })
          )
          await syncFromConcierge(s, "Logged in to OpenAgents Cloud! Starting Gemini Helium…")
          await concierge.startSession(undefined, streamCallbacks(s))
          await syncFromConcierge(s)
        })
        return
      }
      if (action.type === "quick_scan_negotiate") {
        runConciergeOp(async (s) => {
          const vis = readEarnModeStateSync(options.homeDir).defaultTraceVisibility
          await concierge.sendUserMessage(
            `Scan my unsold local traces, scrub secrets for ${vis} sale, and negotiate a binding quote with Sovereign Agent #4 (Dave) so I can review the Offer Card.`,
            streamCallbacks(s)
          )
          await syncFromConcierge(s)
        })
        return
      }
      if (action.type === "approve_offer") {
        runConciergeOp(async (s) => {
          await concierge.approveAndSettlePendingOffer(streamCallbacks(s))
          notifyEarnStateChanged()
          await syncFromConcierge(s, "Trace sale settled into your Spark L2 wallet!")
        })
        return
      }
      if (action.type === "send_message") {
        runConciergeOp(async (s) => {
          await concierge.sendUserMessage(action.text, streamCallbacks(s))
          await syncFromConcierge(s)
        })
      }
    }
  })

  // Hydrate async overview + optional auto-greeting on open
  runConciergeOp(async (s) => {
    const overview = await concierge.getLocalOverview()
    if (closed) return
    s((prev) => ({ ...prev, overview }))
    const shouldGreet =
      options.autoStartGreeting !== false &&
      (overview.cloudAuthenticated || Boolean(options.loadAuth)) &&
      (options.initialTab ?? "chat") === "chat"
    if (shouldGreet) {
      s((prev) => ({
        ...prev,
        busyMessage: "Connecting to Gemini Helium Earn Concierge ($0.00)…"
      }))
      await concierge.startSession(options.initialPrompt, streamCallbacks(s))
      await syncFromConcierge(s)
    }
  })

  return {
    descriptor,
    session: concierge,
    waitForIdle: () => activeTurnPromise
  }
}
