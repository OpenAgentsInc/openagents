/**
 * Unified `/models` Screen (`src/tui/modals/modelsManagerModal.ts`).
 *
 * All-in-one Darklit v2 (`#000000` ground) OpenTUI Local Models Manager:
 * - Auto-discovers loaded servers (`:8093`, `:8095`), installed weights, partial
 *   `.part` downloads, active background transfers, free disk space, and
 *   checkpoint upgrades (`PQ4A 1214 -> PQ4A 1217 · v35_L11_24`).
 * - Supports Load & Switch (`Enter`/`l`), Unload RAM (`u`), Download / Resume
 *   partial (`Enter`/`d`), Pause (`p`), Upgrade checkpoint in background (`g`),
 *   Ignore/unignore update (`i`), Re-download/verify (`r`), and Delete (`x` -> `y/n`).
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import { formatGiB } from "@openagentsinc/agent/sidecars/modelPacks.ts"
import type {
  LocalModelsCatalogSnapshot,
  ManagedLocalModelEntry,
  ManagedModelId
} from "../../chat/modelManager.ts"
import { PSIONIC_GLYPHS } from "../layout.ts"
import {
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor
} from "../modalPrimitives.ts"
import type { PsionicThemeTokens } from "../theme.ts"

export type ModelsManagerCommandType =
  | "load-and-switch"
  | "unload"
  | "download-or-resume"
  | "pause-download"
  | "upgrade-checkpoint"
  | "toggle-ignore-upgrade"
  | "redownload-verify"
  | "redownload-clean"
  | "delete-model"
  | "refresh"
  | "close"

export interface ModelsManagerCommand {
  readonly type: ModelsManagerCommandType
  readonly modelId: ManagedModelId
}

export interface ModelsManagerActionChip {
  readonly keyLabel: string
  readonly label: string
  readonly command: ModelsManagerCommandType
  readonly primary?: boolean | undefined
  readonly destructive?: boolean | undefined
}

export interface ModelsManagerModalState {
  readonly catalog: LocalModelsCatalogSnapshot
  readonly selectedIndex: number
  readonly confirmDeleteModelId?: ManagedModelId | undefined
  readonly busyMessage?: string | undefined
  readonly statusMessage?: string | undefined
  readonly statusTone?: "info" | "success" | "warning" | "error" | undefined
}

export function buildActionsForModel(
  entry: ManagedLocalModelEntry
): ReadonlyArray<ModelsManagerActionChip> {
  const chips: Array<ModelsManagerActionChip> = []
  switch (entry.state) {
    case "loaded": {
      if (!entry.isActiveInSession) {
        chips.push({
          keyLabel: "Enter/l",
          label: "Use in session",
          command: "load-and-switch",
          primary: true
        })
      }
      if (entry.checkpoint?.upgradeAvailable) {
        chips.push({
          keyLabel: "g",
          label: `Upgrade ${entry.checkpoint.latestLabel} (86 MB)`,
          command: "upgrade-checkpoint",
          primary: entry.isActiveInSession
        })
      }
      chips.push({
        keyLabel: "u",
        label: `Unload (:${entry.port})`,
        command: "unload"
      })
      chips.push({
        keyLabel: "r",
        label: "Re-verify",
        command: "redownload-verify"
      })
      if (entry.checkpoint?.upgradeAvailable) {
        chips.push({
          keyLabel: "i",
          label: entry.checkpoint.ignored ? "Unignore" : "Ignore",
          command: "toggle-ignore-upgrade"
        })
      }
      chips.push({
        keyLabel: "x",
        label: "Delete",
        command: "delete-model",
        destructive: true
      })
      return chips
    }
    case "installed": {
      chips.push({
        keyLabel: "Enter/l",
        label: `Load & use (:${entry.port})`,
        command: "load-and-switch",
        primary: true
      })
      if (entry.checkpoint?.upgradeAvailable) {
        chips.push({
          keyLabel: "g",
          label: `Upgrade → ${entry.checkpoint.latestLabel} (86.3 MB bg)`,
          command: "upgrade-checkpoint"
        })
        chips.push({
          keyLabel: "i",
          label: entry.checkpoint.ignored ? "Unignore update" : "Ignore update",
          command: "toggle-ignore-upgrade"
        })
      }
      chips.push({
        keyLabel: "r",
        label: "Re-download/verify",
        command: "redownload-verify"
      })
      chips.push({
        keyLabel: "x",
        label: `Delete (${formatGiB(entry.disk.onDiskBytes)})`,
        command: "delete-model",
        destructive: true
      })
      return chips
    }
    case "partial": {
      const remaining = Math.max(0, entry.disk.expectedBytes - entry.disk.partialBytes)
      chips.push({
        keyLabel: "Enter/d",
        label: `Resume download (${formatGiB(remaining)} left)`,
        command: "download-or-resume",
        primary: true
      })
      chips.push({
        keyLabel: "r",
        label: "Clean re-download",
        command: "redownload-clean"
      })
      chips.push({
        keyLabel: "x",
        label: `Delete partial (${formatGiB(entry.disk.onDiskBytes)})`,
        command: "delete-model",
        destructive: true
      })
      return chips
    }
    case "downloading": {
      chips.push({
        keyLabel: "Esc",
        label: "Keep downloading in background",
        command: "close",
        primary: true
      })
      chips.push({
        keyLabel: "p",
        label: "Pause (.part saved)",
        command: "pause-download"
      })
      chips.push({
        keyLabel: "x",
        label: "Cancel & delete",
        command: "delete-model",
        destructive: true
      })
      return chips
    }
    case "not-installed": {
      chips.push({
        keyLabel: "Enter/d",
        label: `Download in background (${formatGiB(entry.disk.expectedBytes)})`,
        command: "download-or-resume",
        primary: true
      })
      return chips
    }
  }
}

export interface CreateModelsManagerModalOptions {
  readonly catalog: LocalModelsCatalogSnapshot
  readonly initialModelId?: ManagedModelId | undefined
  readonly statusMessage?: string | undefined
  readonly statusTone?: ModelsManagerModalState["statusTone"]
  readonly onCommand?:
    | ((cmd: ModelsManagerCommand, controller: ModelsManagerModalController) => void | Promise<void>)
    | undefined
}

export class ModelsManagerModalController {
  private state: ModelsManagerModalState
  private readonly onCommand?:
    | ((cmd: ModelsManagerCommand, controller: ModelsManagerModalController) => void | Promise<void>)
    | undefined

  constructor(options: CreateModelsManagerModalOptions) {
    this.onCommand = options.onCommand
    const foundIdx = options.initialModelId
      ? options.catalog.models.findIndex((m) => m.id === options.initialModelId)
      : options.catalog.models.findIndex((m) => m.isActiveInSession)
    this.state = {
      catalog: options.catalog,
      selectedIndex: foundIdx >= 0 ? foundIdx : 0,
      statusMessage: options.statusMessage,
      statusTone: options.statusTone
    }
  }

  getState(): ModelsManagerModalState {
    return this.state
  }

  getSelectedModel(): ManagedLocalModelEntry | undefined {
    return this.state.catalog.models[this.state.selectedIndex]
  }

  updateCatalog(
    catalog: LocalModelsCatalogSnapshot,
    patch?: {
      readonly busyMessage?: string | undefined
      readonly statusMessage?: string | undefined
      readonly statusTone?: ModelsManagerModalState["statusTone"]
    }
  ): void {
    const prevId = this.getSelectedModel()?.id
    const nextIdx = prevId
      ? catalog.models.findIndex((m) => m.id === prevId)
      : this.state.selectedIndex
    this.state = {
      ...this.state,
      catalog,
      selectedIndex:
        nextIdx >= 0
          ? nextIdx
          : Math.min(this.state.selectedIndex, Math.max(0, catalog.models.length - 1)),
      ...(patch !== undefined
        ? {
            busyMessage: patch.busyMessage,
            ...(patch.statusMessage !== undefined ? { statusMessage: patch.statusMessage } : {}),
            ...(patch.statusTone !== undefined ? { statusTone: patch.statusTone } : {})
          }
        : {})
    }
  }

  setStatus(
    statusMessage: string | undefined,
    statusTone: ModelsManagerModalState["statusTone"] = "info",
    busyMessage?: string | undefined
  ): void {
    this.state = {
      ...this.state,
      statusMessage,
      statusTone,
      busyMessage
    }
  }

  private emitCommand(type: ModelsManagerCommandType, modelId: ManagedModelId): ModalKeyResult<ModelsManagerCommand> {
    const cmd: ModelsManagerCommand = { type, modelId }
    if (type === "close") {
      void this.onCommand?.(cmd, this)
      return { handled: true, close: true, result: cmd }
    }
    void this.onCommand?.(cmd, this)
    return { handled: true, redraw: true }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<ModelsManagerCommand> {
    const name = key.name ?? ""
    const seq = (key.sequence ?? "").toLowerCase()
    const selected = this.getSelectedModel()

    // Inline delete confirmation guard
    if (this.state.confirmDeleteModelId) {
      const targetId = this.state.confirmDeleteModelId
      if (seq === "y") {
        this.state = { ...this.state, confirmDeleteModelId: undefined }
        return this.emitCommand("delete-model", targetId)
      }
      if (seq === "n" || name === "escape" || (key.ctrl && name === "c")) {
        this.state = {
          ...this.state,
          confirmDeleteModelId: undefined,
          statusMessage: "Delete cancelled.",
          statusTone: "info"
        }
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if ((key.ctrl && name === "c") || name === "escape" || (!key.ctrl && !key.meta && seq === "q")) {
      return this.emitCommand("close", selected?.id ?? "local/pq4a")
    }

    const count = this.state.catalog.models.length
    if (count > 0 && (name === "up" || (!key.ctrl && !key.meta && seq === "k"))) {
      this.state = {
        ...this.state,
        selectedIndex: (this.state.selectedIndex - 1 + count) % count,
        statusMessage: undefined
      }
      return { handled: true, redraw: true }
    }
    if (count > 0 && (name === "down" || (!key.ctrl && !key.meta && seq === "j"))) {
      this.state = {
        ...this.state,
        selectedIndex: (this.state.selectedIndex + 1) % count,
        statusMessage: undefined
      }
      return { handled: true, redraw: true }
    }

    if (!selected) {
      return { handled: true, redraw: false }
    }

    if (!key.ctrl && !key.meta) {
      if (seq === "1" || seq === "2") {
        const idx = Number(seq) - 1
        if (idx >= 0 && idx < count) {
          this.state = { ...this.state, selectedIndex: idx, statusMessage: undefined }
          return { handled: true, redraw: true }
        }
      }
      if (seq === "l") {
        if (selected.state === "installed" || selected.state === "loaded") {
          return this.emitCommand("load-and-switch", selected.id)
        }
      }
      if (seq === "u" && selected.state === "loaded") {
        return this.emitCommand("unload", selected.id)
      }
      if (seq === "d") {
        if (selected.state === "not-installed" || selected.state === "partial") {
          return this.emitCommand("download-or-resume", selected.id)
        }
      }
      if (seq === "p" && selected.state === "downloading") {
        return this.emitCommand("pause-download", selected.id)
      }
      if (seq === "g" && selected.checkpoint?.upgradeAvailable) {
        return this.emitCommand("upgrade-checkpoint", selected.id)
      }
      if (seq === "i" && selected.checkpoint?.upgradeAvailable) {
        return this.emitCommand("toggle-ignore-upgrade", selected.id)
      }
      if (seq === "r" && selected.state !== "downloading") {
        const cmdType: ModelsManagerCommandType =
          selected.state === "partial" ? "redownload-clean" : "redownload-verify"
        return this.emitCommand(cmdType, selected.id)
      }
      if ((seq === "x" || name === "backspace" || name === "delete") && selected.state !== "not-installed") {
        this.state = {
          ...this.state,
          confirmDeleteModelId: selected.id
        }
        return { handled: true, redraw: true }
      }
      if (seq === "f") {
        return this.emitCommand("refresh", selected.id)
      }
    }

    if (name === "return" || name === "kpenter") {
      if (selected.state === "installed" || (selected.state === "loaded" && !selected.isActiveInSession)) {
        return this.emitCommand("load-and-switch", selected.id)
      }
      if (selected.state === "loaded" && selected.checkpoint?.upgradeAvailable) {
        return this.emitCommand("upgrade-checkpoint", selected.id)
      }
      if (selected.state === "not-installed" || selected.state === "partial") {
        return this.emitCommand("download-or-resume", selected.id)
      }
      if (selected.state === "downloading") {
        return this.emitCommand("close", selected.id)
      }
    }

    return { handled: true, redraw: false }
  }

  toModalDescriptor(
    id = "models-manager"
  ): ModalOverlayDescriptor<ModelsManagerModalState, ModelsManagerCommand> {
    return {
      id,
      kind: "models-manager",
      title: "Local Models Manager (/models)",
      priority: "modal",
      dismissible: true,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key)
    }
  }
}

export function createModelsManagerModalDescriptor(
  options: CreateModelsManagerModalOptions & { readonly id?: string | undefined }
): {
  readonly controller: ModelsManagerModalController
  readonly descriptor: ModalOverlayDescriptor<ModelsManagerModalState, ModelsManagerCommand>
} {
  const controller = new ModelsManagerModalController(options)
  return { controller, descriptor: controller.toModalDescriptor(options.id) }
}

function renderProgressBar(pct: number, width: number): { readonly filled: string; readonly empty: string } {
  const clamped = Math.min(100, Math.max(0, pct))
  const filledLen = Math.round((clamped / 100) * width)
  return {
    filled: "█".repeat(filledLen),
    empty: "░".repeat(Math.max(0, width - filledLen))
  }
}

function formatStateBadge(entry: ManagedLocalModelEntry): {
  readonly glyph: string
  readonly badge: string
  readonly tone: "success" | "accent" | "warning" | "info" | "muted"
} {
  switch (entry.state) {
    case "loaded":
      return {
        glyph: PSIONIC_GLYPHS.bullet,
        badge: entry.isActiveInSession
          ? `[Loaded · Active · :${entry.port}]`
          : `[Loaded · :${entry.port}]`,
        tone: "success"
      }
    case "installed":
      return {
        glyph: PSIONIC_GLYPHS.circle,
        badge: `[On disk · Unloaded · ${formatGiB(entry.disk.onDiskBytes)}]`,
        tone: "accent"
      }
    case "partial": {
      const pct =
        entry.disk.expectedBytes > 0
          ? Math.min(99, Math.round((entry.disk.partialBytes / entry.disk.expectedBytes) * 100))
          : 0
      return {
        glyph: "◐",
        badge: `[Partial · ${pct}% · ${formatGiB(entry.disk.partialBytes)}/${formatGiB(entry.disk.expectedBytes)}]`,
        tone: "warning"
      }
    }
    case "downloading": {
      const dl = entry.activeDownload
      const pct =
        dl && dl.totalBytes > 0
          ? Math.min(100, Math.round((dl.downloadedBytes / dl.totalBytes) * 100))
          : 0
      return {
        glyph: PSIONIC_GLYPHS.arrowDown,
        badge:
          dl?.phase === "verifying"
            ? "[Verifying SHA-256…]"
            : `[Downloading · ${pct}%]`,
        tone: "info"
      }
    }
    case "not-installed":
      return {
        glyph: "◌",
        badge: `[Not downloaded · ${formatGiB(entry.disk.expectedBytes)}]`,
        tone: "muted"
      }
  }
}

export function renderModelsManagerModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: ModelsManagerModalState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  container.border = false
  container.backgroundColor = theme.surface.ground
  container.flexDirection = "column"

  const card = new BoxRenderable(renderer, {
    border: true,
    borderStyle: "single",
    borderColor: state.confirmDeleteModelId ? theme.feedback.error : theme.text.accent,
    backgroundColor: theme.surface.ground,
    paddingLeft: 1,
    paddingRight: 1,
    width: "100%",
    flexDirection: "column",
    flexGrow: 0
  })
  container.add(card)

  // 1. Header
  card.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)(`${PSIONIC_GLYPHS.coordinator} Local Models Manager (/models)`))}  ${fg(theme.text.muted)(state.catalog.hardwareSummary)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  // 2. Model rows
  for (let i = 0; i < state.catalog.models.length; i += 1) {
    const entry = state.catalog.models[i]!
    const selected = i === state.selectedIndex
    const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
    const { glyph, badge, tone } = formatStateBadge(entry)
    const badgeColor =
      tone === "success"
        ? theme.feedback.success
        : tone === "warning"
          ? theme.feedback.warning
          : tone === "info"
            ? theme.feedback.info
            : tone === "accent"
              ? theme.text.accent
              : theme.text.muted
    const updatePill = entry.checkpoint?.upgradeAvailable
      ? `  [Update → ${entry.checkpoint.latestLabel} · +86.3 MB]`
      : ""

    card.add(
      new TextRenderable(renderer, {
        content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${fg(badgeColor)(`${glyph} `)}${bold(fg(selected ? theme.text.primary : theme.text.secondary)(`[${i + 1}] ${entry.displayName}`))}  ${fg(badgeColor)(badge)}${updatePill ? fg(theme.feedback.warning)(updatePill) : ""}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    card.add(
      new TextRenderable(renderer, {
        content: `      ${entry.architectureSummary}`,
        fg: theme.text.muted,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }

  // 3. Selected model inspector box
  const selected = state.catalog.models[state.selectedIndex]
  if (selected) {
    const inspector = new BoxRenderable(renderer, {
      border: true,
      borderStyle: "single",
      borderColor: theme.border.subtle,
      backgroundColor: theme.surface.ground,
      paddingLeft: 1,
      paddingRight: 1,
      width: "100%",
      flexDirection: "column",
      flexGrow: 0
    })

    const memSummary =
      selected.state === "loaded"
        ? `Loaded on 127.0.0.1:${selected.port}${selected.loadedProps?.dflashReady ? " · DFlash2 B=8" : ""}${selected.loadedProps?.contextWindowTokens ? ` · ${Math.round(selected.loadedProps.contextWindowTokens / 1024)}K ctx` : ""}`
        : selected.state === "installed"
          ? `Unloaded (0 GB RAM in use · ready to boot on :${selected.port})`
          : selected.hardwareFit.summary

    inspector.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.muted)("Runtime    ")}${fg(selected.state === "loaded" ? theme.feedback.success : theme.text.secondary)(memSummary)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )

    inspector.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.muted)("Storage    ")}${fg(theme.text.secondary)(selected.disk.shardSummary)}${selected.disk.companionSummary ? fg(theme.text.muted)(` · ${selected.disk.companionSummary}`) : ""}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )

    inspector.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.muted)("Location   ")}${fg(theme.text.muted)(selected.disk.dirPath)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )

    if (selected.checkpoint) {
      const ck = selected.checkpoint
      if (ck.upgradeAvailable) {
        inspector.add(
          new TextRenderable(renderer, {
            content: t`${fg(theme.text.muted)("Checkpoint ")}${bold(fg(theme.text.primary)(`${ck.installedLabel} (${ck.installedTag} · ${ck.supportNote})`))}${fg(theme.feedback.warning)(` → ${ck.latestLabel} (${ck.latestTag} · #1 on 7/7 Qwen4 benchmarks)`)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
        inspector.add(
          new TextRenderable(renderer, {
            content: t`${fg(theme.text.muted)("PQ4A 1217  ")}${fg(theme.text.secondary)("AdvBench ")}${bold(fg(theme.feedback.success)("97.5%"))}${fg(theme.text.muted)(" · Refusals ")}${bold(fg(theme.feedback.success)("0.2%"))}${fg(theme.text.muted)(" · GPQA ")}${bold(fg(theme.feedback.success)("88.9%"))}${fg(theme.text.muted)(" · Halluc. ")}${bold(fg(theme.feedback.success)("3.6%"))}${fg(theme.text.muted)(" · ReasonParity ")}${bold(fg(theme.feedback.success)("99.2%"))}${fg(theme.text.muted)(" · Voice ")}${bold(fg(theme.feedback.success)("Pass"))}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      } else if (selected.state === "loaded" || selected.state === "installed") {
        inspector.add(
          new TextRenderable(renderer, {
            content: t`${fg(theme.text.muted)("Checkpoint ")}${bold(fg(theme.feedback.success)(`${ck.installedLabel} (${ck.installedTag})`))}${fg(theme.text.muted)(` · ${ck.supportNote}${ck.installedShaPrefix ? ` · sha256:${ck.installedShaPrefix}` : ""}`)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }

    // Live or partial progress bar
    if (selected.state === "downloading" && selected.activeDownload) {
      const dl = selected.activeDownload
      const pct = dl.totalBytes > 0 ? Math.min(100, Math.round((dl.downloadedBytes / dl.totalBytes) * 100)) : 0
      const { filled, empty } = renderProgressBar(pct, 26)
      const speed =
        dl.bytesPerSec > 0 ? ` · ${(dl.bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s` : ""
      inspector.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.feedback.success)(filled)}${fg(theme.text.subtle)(empty)}  ${bold(fg(theme.text.primary)(`${pct}%`))} ${fg(theme.text.secondary)(`${dl.itemLabel} (${formatGiB(dl.downloadedBytes)} / ${formatGiB(dl.totalBytes)}${speed})`)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    } else if (selected.state === "partial") {
      const pct =
        selected.disk.expectedBytes > 0
          ? Math.min(99, Math.round((selected.disk.partialBytes / selected.disk.expectedBytes) * 100))
          : 0
      const { filled, empty } = renderProgressBar(pct, 26)
      inspector.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.feedback.warning)(filled)}${fg(theme.text.subtle)(empty)}  ${bold(fg(theme.feedback.warning)(`${pct}%`))} ${fg(theme.text.secondary)(`Paused / incomplete (${formatGiB(selected.disk.partialBytes)} saved — HTTP Range resume ready)`)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }

    // Contextual action chips for selected model
    const actions = buildActionsForModel(selected)
    const chipsLine = actions
      .map((a) => `[${a.keyLabel}] ${a.label}`)
      .join("  ")
    inspector.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.accent)("Actions    "))}${fg(theme.text.primary)(chipsLine)}`,
        width: "100%",
        wrapMode: "word"
      })
    )

    card.add(inspector)
  }

  // 4. Delete confirmation guard OR live status toast
  if (state.confirmDeleteModelId) {
    const target = state.catalog.models.find((m) => m.id === state.confirmDeleteModelId)
    const sizeText = target ? formatGiB(target.disk.onDiskBytes) : ""
    card.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.feedback.error)(`⚠ Confirm delete ${target?.shortName ?? state.confirmDeleteModelId} (${sizeText}) from disk?`))}  ${bold(fg(theme.text.primary)("[y] Yes, delete"))}  ${fg(theme.text.secondary)("[n / Esc] Cancel")}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  } else if (state.busyMessage || state.statusMessage) {
    const msg = state.busyMessage ?? state.statusMessage ?? ""
    const toneColor =
      state.statusTone === "error"
        ? theme.feedback.error
        : state.statusTone === "success"
          ? theme.feedback.success
          : state.statusTone === "warning"
            ? theme.feedback.warning
            : theme.feedback.info
    card.add(
      new TextRenderable(renderer, {
        content: msg,
        fg: toneColor,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }

  // 5. Footer hints
  const hints: ReadonlyArray<ModalActionHint> = [
    { key: "↑↓", label: "model" },
    { key: "Enter/l", label: "load/resume", emphasized: true },
    { key: "u", label: "unload" },
    { key: "g", label: "upgrade" },
    { key: "p", label: "pause" },
    { key: "r", label: "re-download" },
    { key: "x", label: "delete" },
    { key: "Esc", label: "close" }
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
