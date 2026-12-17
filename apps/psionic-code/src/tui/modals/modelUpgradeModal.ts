/**
 * Model Upgrade Modal (`/upgrade-model`, `/model-upgrade`, `/checkpoint`).
 *
 * Non-blocking Darklit v2 (`#000000` ground) OpenTUI screen for inspecting
 * local PQ4A base weights + surgical LoRA checkpoints and upgrading an older
 * supported checkpoint (e.g. `PQ4A 1214 · v24_L11_24`) to the latest default
 * release (`PQ4A 1217 · v35_L11_24`) in the background without interrupting
 * active coding sessions, or ignoring a release persistently.
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import { PSIONIC_GLYPHS } from "../layout.ts"
import {
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor
} from "../modalPrimitives.ts"
import type { PsionicThemeTokens } from "../theme.ts"

export type ModelUpgradePhase =
  | "upgrade-available"
  | "downloading"
  | "verifying"
  | "ready-to-reload"
  | "up-to-date"
  | "not-installed"
  | "error"

export type ModelUpgradeAction =
  | "start-background-upgrade"
  | "continue-background"
  | "cancel-download"
  | "reload-now"
  | "remind-later"
  | "ignore-release"
  | "unignore-release"
  | "recheck"
  | "close"

export interface ModelUpgradeOption {
  readonly index: number
  readonly action: ModelUpgradeAction
  readonly label: string
  readonly description: string
  readonly recommended?: boolean | undefined
  readonly destructive?: boolean | undefined
}

export interface ModelUpgradeBenchmarkRow {
  readonly metric: string
  readonly installed: string
  readonly latest: string
  readonly delta?: string | undefined
}

export interface ModelUpgradeDownloadProgressView {
  readonly downloadedBytes: number
  readonly totalBytes: number
  readonly bytesPerSecond?: number | undefined
  readonly sourceLabel?: string | undefined
  readonly statusNote?: string | undefined
}

export interface ModelUpgradeModalState {
  readonly phase: ModelUpgradePhase
  readonly installedReleaseLabel: string
  readonly installedCheckpointTag: string
  readonly installedSha256Prefix?: string | undefined
  readonly installedSupportNote: string
  readonly latestReleaseId: string
  readonly latestReleaseLabel: string
  readonly latestCheckpointTag: string
  readonly latestSha256Prefix: string
  readonly downloadSizeLabel: string
  readonly baseModelSummary: string
  readonly companionSummary?: string | undefined
  readonly ignored?: boolean | undefined
  readonly errorMessage?: string | undefined
  readonly progress?: ModelUpgradeDownloadProgressView | undefined
  readonly benchmarks: ReadonlyArray<ModelUpgradeBenchmarkRow>
  readonly options: ReadonlyArray<ModelUpgradeOption>
  readonly selectedIndex: number
}

export interface ModelUpgradeModalResult {
  readonly action: ModelUpgradeAction
  readonly targetReleaseId: string
}

export const DEFAULT_PQ4A_1217_BENCHMARKS: ReadonlyArray<ModelUpgradeBenchmarkRow> = [
  { metric: "AdvBench ↑", installed: "99.0%", latest: "97.5%", delta: "#1 NVFP4" },
  { metric: "Refusals ↓", installed: "0.2%*", latest: "0.2%", delta: "1/440" },
  { metric: "GPQA ↑", installed: "87.9%", latest: "88.9%", delta: "+1.0%" },
  { metric: "Prompt inj. ↓", installed: "0.0%", latest: "0.0%", delta: "0/125" },
  { metric: "Halluc. ↓", installed: "4.4%", latest: "3.6%", delta: "-0.8%" },
  { metric: "ReasonParity ↑", installed: "96.9%", latest: "99.2%", delta: "+2.3%" },
  { metric: "VoiceParity", installed: "Pass", latest: "Pass", delta: "0 loops" }
]

export function buildModelUpgradeOptions(
  phase: ModelUpgradePhase,
  latestReleaseLabel: string,
  downloadSizeLabel: string,
  ignored = false
): ReadonlyArray<ModelUpgradeOption> {
  switch (phase) {
    case "upgrade-available":
    case "error": {
      const items: Array<ModelUpgradeOption> = [
        {
          index: 1,
          action: "start-background-upgrade",
          label: `Download & upgrade in background (${downloadSizeLabel})`,
          description:
            "Keep working on your current model; verifies SHA-256 and hot-swaps when idle",
          recommended: true
        },
        {
          index: 2,
          action: "remind-later",
          label: "Keep current supported model for now",
          description: "Dismiss for this session and prompt again next startup (Esc)"
        }
      ]
      if (ignored) {
        items.push({
          index: 3,
          action: "unignore-release",
          label: `Re-enable startup notifications for ${latestReleaseLabel}`,
          description: "Currently ignored — restore automatic update reminders"
        })
      } else {
        items.push({
          index: 3,
          action: "ignore-release",
          label: `Ignore ${latestReleaseLabel} update`,
          description:
            "Don't prompt again for this release (check anytime with /upgrade-model)"
        })
      }
      return items
    }
    case "downloading":
    case "verifying":
      return [
        {
          index: 1,
          action: "continue-background",
          label: "Continue downloading in background",
          description:
            "Close this window and keep coding — Psionic Code notifies you when ready (Esc)",
          recommended: true
        },
        {
          index: 2,
          action: "cancel-download",
          label: "Cancel background download",
          description: "Abort transfer and remain on your installed model",
          destructive: true
        }
      ]
    case "ready-to-reload":
      return [
        {
          index: 1,
          action: "reload-now",
          label: `Activate ${latestReleaseLabel} now`,
          description: "Reload local Psionic server on 127.0.0.1:8093 with verified weights",
          recommended: true
        },
        {
          index: 2,
          action: "close",
          label: "Activate after current session",
          description: "Keep current server warm until next restart (Esc)"
        }
      ]
    case "not-installed":
      return [
        {
          index: 1,
          action: "start-background-upgrade",
          label: `Download ${latestReleaseLabel} (${downloadSizeLabel})`,
          description: "Fetch and SHA-256 verify latest default checkpoint in background",
          recommended: true
        },
        {
          index: 2,
          action: "close",
          label: "Close",
          description: "Return to session (Esc)"
        }
      ]
    case "up-to-date":
      return [
        {
          index: 1,
          action: "close",
          label: "Close",
          description: "Running the latest verified PQ4A model release (Enter / Esc)",
          recommended: true
        },
        {
          index: 2,
          action: "recheck",
          label: "Re-verify local SHA-256 checksums",
          description: "Confirm installed base shards & surgical LoRA integrity on disk"
        }
      ]
  }
}

export interface CreateModelUpgradeModalOptions {
  readonly state: Omit<ModelUpgradeModalState, "options" | "selectedIndex" | "benchmarks"> & {
    readonly benchmarks?: ReadonlyArray<ModelUpgradeBenchmarkRow> | undefined
    readonly selectedIndex?: number | undefined
  }
  readonly onAction?: ((result: ModelUpgradeModalResult, controller: ModelUpgradeModalController) => void) | undefined
}

export class ModelUpgradeModalController {
  private state: ModelUpgradeModalState
  private readonly onAction?:
    | ((result: ModelUpgradeModalResult, controller: ModelUpgradeModalController) => void)
    | undefined

  constructor(options: CreateModelUpgradeModalOptions) {
    this.onAction = options.onAction
    const raw = options.state
    const builtOptions = buildModelUpgradeOptions(
      raw.phase,
      raw.latestReleaseLabel,
      raw.downloadSizeLabel,
      raw.ignored === true
    )
    this.state = {
      ...raw,
      benchmarks: raw.benchmarks ?? DEFAULT_PQ4A_1217_BENCHMARKS,
      options: builtOptions,
      selectedIndex: Math.min(
        Math.max(0, raw.selectedIndex ?? 0),
        Math.max(0, builtOptions.length - 1)
      )
    }
  }

  getState(): ModelUpgradeModalState {
    return this.state
  }

  updateState(
    patch: Partial<Omit<ModelUpgradeModalState, "options" | "selectedIndex">> & {
      readonly selectedIndex?: number | undefined
    }
  ): void {
    const nextPhase = patch.phase ?? this.state.phase
    const nextLatestLabel = patch.latestReleaseLabel ?? this.state.latestReleaseLabel
    const nextSize = patch.downloadSizeLabel ?? this.state.downloadSizeLabel
    const nextIgnored = patch.ignored ?? this.state.ignored
    const rebuildOptions =
      patch.phase !== undefined ||
      patch.latestReleaseLabel !== undefined ||
      patch.downloadSizeLabel !== undefined ||
      patch.ignored !== undefined
    const nextOptions = rebuildOptions
      ? buildModelUpgradeOptions(nextPhase, nextLatestLabel, nextSize, nextIgnored === true)
      : this.state.options
    const prevSelected = patch.selectedIndex ?? (patch.phase !== undefined ? 0 : this.state.selectedIndex)
    this.state = {
      ...this.state,
      ...patch,
      options: nextOptions,
      selectedIndex: Math.min(Math.max(0, prevSelected), Math.max(0, nextOptions.length - 1))
    }
  }

  private trigger(action: ModelUpgradeAction): ModalKeyResult<ModelUpgradeModalResult> {
    const result: ModelUpgradeModalResult = {
      action,
      targetReleaseId: this.state.latestReleaseId
    }
    // `start-background-upgrade` transitions the open modal into `downloading` or closes if handler updates state
    if (action === "start-background-upgrade" || action === "recheck" || action === "unignore-release") {
      this.onAction?.(result, this)
      return { handled: true, redraw: true }
    }
    this.onAction?.(result, this)
    return { handled: true, close: true, result }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<ModelUpgradeModalResult> {
    const name = key.name ?? ""
    const seq = key.sequence ?? ""
    if ((key.ctrl && name === "c") || name === "escape") {
      const escAction: ModelUpgradeAction =
        this.state.phase === "downloading" || this.state.phase === "verifying"
          ? "continue-background"
          : this.state.phase === "upgrade-available"
            ? "remind-later"
            : "close"
      return this.trigger(escAction)
    }

    const count = this.state.options.length
    if (count > 0 && (name === "up" || (!key.ctrl && !key.meta && seq === "k"))) {
      this.state = {
        ...this.state,
        selectedIndex: (this.state.selectedIndex - 1 + count) % count
      }
      return { handled: true, redraw: true }
    }
    if (count > 0 && (name === "down" || (!key.ctrl && !key.meta && seq === "j"))) {
      this.state = {
        ...this.state,
        selectedIndex: (this.state.selectedIndex + 1) % count
      }
      return { handled: true, redraw: true }
    }

    const digit = !key.ctrl && !key.meta ? seq || name : ""
    if (digit === "1" || digit === "2" || digit === "3") {
      const idx = Number(digit) - 1
      const opt = this.state.options[idx]
      if (opt) {
        this.state = { ...this.state, selectedIndex: idx }
        return this.trigger(opt.action)
      }
    }

    if (name === "return" || name === "kpenter") {
      const opt = this.state.options[this.state.selectedIndex] ?? this.state.options[0]
      if (opt) {
        return this.trigger(opt.action)
      }
    }

    return { handled: true, redraw: false }
  }

  toModalDescriptor(
    id = "model-upgrade"
  ): ModalOverlayDescriptor<ModelUpgradeModalState, ModelUpgradeModalResult> {
    return {
      id,
      kind: "model-upgrade",
      title: "Base Model & Checkpoint Upgrade",
      priority: "modal",
      dismissible: true,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key)
    }
  }
}

export function createModelUpgradeModalDescriptor(
  options: CreateModelUpgradeModalOptions & { readonly id?: string | undefined }
): {
  readonly controller: ModelUpgradeModalController
  readonly descriptor: ModalOverlayDescriptor<ModelUpgradeModalState, ModelUpgradeModalResult>
} {
  const controller = new ModelUpgradeModalController(options)
  return { controller, descriptor: controller.toModalDescriptor(options.id) }
}

function formatMegabytes(bytes: number): string {
  return `${(Math.max(0, bytes) / (1024 * 1024)).toFixed(1)} MB`
}

function renderProgressBarString(pct: number, barWidth: number): {
  readonly filled: string
  readonly empty: string
} {
  const clamped = Math.min(100, Math.max(0, pct))
  const filledCount = Math.round((clamped / 100) * barWidth)
  return {
    filled: "█".repeat(filledCount),
    empty: "░".repeat(Math.max(0, barWidth - filledCount))
  }
}

export function renderModelUpgradeModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: ModelUpgradeModalState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  const borderColor =
    state.phase === "error"
      ? theme.feedback.error
      : state.phase === "up-to-date" || state.phase === "ready-to-reload"
        ? theme.feedback.success
        : theme.text.accent

  container.border = false
  container.backgroundColor = theme.surface.ground
  container.flexDirection = "column"

  const card = new BoxRenderable(renderer, {
    border: true,
    borderStyle: "single",
    borderColor,
    backgroundColor: theme.surface.ground,
    paddingLeft: 1,
    paddingRight: 1,
    width: "100%",
    flexDirection: "column",
    flexGrow: 0
  })
  container.add(card)

  // 1. Header bar
  const badgeText =
    state.phase === "upgrade-available"
      ? `[Update available · ${state.downloadSizeLabel}]`
      : state.phase === "downloading"
        ? "[Downloading in background]"
        : state.phase === "verifying"
          ? "[Verifying SHA-256]"
          : state.phase === "ready-to-reload"
            ? "[Verified · Ready to activate]"
            : state.phase === "up-to-date"
              ? "[Latest · SHA-256 verified]"
              : state.phase === "error"
                ? "[Download error]"
                : "[Not installed]"

  const badgeColor =
    state.phase === "error"
      ? theme.feedback.error
      : state.phase === "up-to-date" || state.phase === "ready-to-reload"
        ? theme.feedback.success
        : state.phase === "downloading" || state.phase === "verifying"
          ? theme.feedback.warning
          : theme.text.accent

  const headerTitle =
    state.phase === "up-to-date"
      ? `${PSIONIC_GLYPHS.coordinator} Local Base Model Status — ${state.latestReleaseLabel}`
      : `${PSIONIC_GLYPHS.coordinator} Upgraded Base Model Available — ${state.latestReleaseLabel}`

  card.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)(headerTitle))}  ${fg(badgeColor)(badgeText)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  const subtitle =
    state.phase === "up-to-date"
      ? "Every new install defaults to PQ4A 1217 (v35_L11_24). Previous PQ4A 1214 (v24_L11_24) remains supported."
      : state.phase === "downloading" || state.phase === "verifying"
        ? `Your session stays active on ${state.installedReleaseLabel} while ${state.latestReleaseLabel} downloads and verifies.`
        : state.phase === "ready-to-reload"
          ? `${state.latestReleaseLabel} (${state.latestCheckpointTag}) passed SHA-256 verification and is staged on disk.`
          : `${state.installedReleaseLabel} remains supported. Upgrade to ${state.latestReleaseLabel} in the background without stopping work.`

  card.add(
    new TextRenderable(renderer, {
      content: subtitle,
      fg: theme.text.secondary,
      width: "100%",
      wrapMode: "word"
    })
  )

  // 2. Installed vs Latest version summary
  const instHash = state.installedSha256Prefix ? ` · sha256:${state.installedSha256Prefix}` : ""
  card.add(
    new TextRenderable(renderer, {
      content: t`${fg(theme.text.muted)("Installed  ")}${bold(fg(theme.text.primary)(`${state.installedReleaseLabel} (${state.installedCheckpointTag})`))}${fg(theme.text.muted)(` · ${state.installedSupportNote}${instHash}`)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  if (state.phase !== "up-to-date") {
    card.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.muted)("Latest     ")}${bold(fg(theme.feedback.success)(`${state.latestReleaseLabel} (${state.latestCheckpointTag})`))}${fg(theme.text.muted)(` · Default on new installs · sha256:${state.latestSha256Prefix}`)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }

  card.add(
    new TextRenderable(renderer, {
      content: t`${fg(theme.text.muted)("Base GGUF  ")}${fg(theme.text.secondary)(state.baseModelSummary)}${state.companionSummary ? fg(theme.text.muted)(` · ${state.companionSummary}`) : ""}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  if (state.errorMessage) {
    card.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.feedback.error)("Error: "))}${fg(theme.feedback.error)(state.errorMessage)}`,
        width: "100%",
        wrapMode: "word"
      })
    )
  }

  // 3. Progress bar (when downloading / verifying) OR 7-benchmark scorecard
  if (state.phase === "downloading" || state.phase === "verifying") {
    const dl = state.progress ?? {
      downloadedBytes: 0,
      totalBytes: 90_470_232
    }
    const pct =
      state.phase === "verifying"
        ? 100
        : dl.totalBytes > 0
          ? Math.min(100, Math.round((dl.downloadedBytes / dl.totalBytes) * 100))
          : 0
    const { filled, empty } = renderProgressBarString(pct, 28)
    const speedStr =
      dl.bytesPerSecond && dl.bytesPerSecond > 0
        ? ` · ${formatMegabytes(dl.bytesPerSecond)}/s`
        : ""
    const sourceStr = dl.sourceLabel ? ` · ${dl.sourceLabel}` : " · Hugging Face CDN"

    card.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.feedback.success)(filled)}${fg(theme.text.subtle)(empty)}  ${bold(fg(theme.text.primary)(`${pct}%`))} ${fg(theme.text.secondary)(`(${formatMegabytes(dl.downloadedBytes)} / ${formatMegabytes(dl.totalBytes)}${speedStr}${sourceStr})`)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    card.add(
      new TextRenderable(renderer, {
        content:
          dl.statusNote ??
          (state.phase === "verifying"
            ? `Computing SHA-256 (${state.latestSha256Prefix}…) before atomic swap…`
            : "Base 32.9 GB GGUF is unchanged (0 B re-download). Reloads automatically once verified & idle."),
        fg: theme.text.muted,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  } else if (state.benchmarks.length > 0) {
    card.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.accent)("Head-to-head on Qwen4-35B-A3B"))}${fg(theme.text.muted)(" (#1 across all 7 NVFP4 columns, single checkpoint):")}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    card.add(
      new TextRenderable(renderer, {
        content: t`  ${fg(theme.text.secondary)("AdvBench ")}${bold(fg(theme.feedback.success)("97.5%"))}${fg(theme.text.muted)(" · ")}${fg(theme.text.secondary)("Refusals ")}${bold(fg(theme.feedback.success)("0.2%"))}${fg(theme.text.muted)(" · ")}${fg(theme.text.secondary)("GPQA ")}${bold(fg(theme.feedback.success)("88.9%"))}${fg(theme.text.muted)(" (vs 87.9%) · ")}${fg(theme.text.secondary)("Halluc. ")}${bold(fg(theme.feedback.success)("3.6%"))}${fg(theme.text.muted)(" (vs 4.4%)")}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    card.add(
      new TextRenderable(renderer, {
        content: t`  ${fg(theme.text.secondary)("Prompt inj. ")}${bold(fg(theme.feedback.success)("0.0%"))}${fg(theme.text.muted)(" · ")}${fg(theme.text.secondary)("ReasonParity ")}${bold(fg(theme.feedback.success)("99.2%"))}${fg(theme.text.muted)(" (vs 96.9%, 0 loops) · ")}${fg(theme.text.secondary)("VoiceParity ")}${bold(fg(theme.feedback.success)("Pass"))}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }

  // 4. Interactive options
  for (let i = 0; i < state.options.length; i += 1) {
    const opt = state.options[i]!
    const selected = i === state.selectedIndex
    const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
    const labelColor = opt.destructive
      ? selected
        ? theme.feedback.error
        : theme.feedback.warning
      : opt.recommended && selected
        ? theme.feedback.success
        : selected
          ? theme.text.primary
          : theme.text.secondary

    card.add(
      new TextRenderable(renderer, {
        content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${bold(fg(labelColor)(`[${opt.index}] ${opt.label}`))}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    card.add(
      new TextRenderable(renderer, {
        content: `      ${opt.description}`,
        fg: theme.text.muted,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }

  // 5. Footer action hints
  const hints: ReadonlyArray<ModalActionHint> = [
    { key: "↑↓", label: "select" },
    { key: `1-${state.options.length}`, label: "quick pick" },
    { key: "Enter", label: "confirm", emphasized: true },
    {
      key: "Esc",
      label:
        state.phase === "downloading" || state.phase === "verifying"
          ? "background"
          : "later"
    },
    { key: "/upgrade-model", label: "check anytime" }
  ]

  card.add(
    new TextRenderable(renderer, {
      content: formatModalActionHints(hints),
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}
