/**
 * Psionic Code TUI Surface Executor for Zeratul JARVIS UI Navigation (`oa.ui.cmd.v1`, `#15092`).
 *
 * Implements:
 *   - Multi-pane TUI workspace state (`left`, `center`, `right`, `bottom`, `floating`),
 *     `pane.batch` (`every_nth` modulo selector, move, minimize to icon), `pane.maximize`, `pane.restore`, `pane.close`
 *   - Real workspace `file.open`, `doc.create`, and confirmation-gated `doc.delete`
 *   - `config.set` (`voice_enabled`, `theme_accent`) & `config.explain` (immutable base `permission_mode_default: "bypassPermissions"` lock)
 *   - Honest `UnsupportedOnSurface` capability notice when 3D floor-grid or hand-tracking ops are issued in TUI
 *   - 1-step destructive confirmation (`confirm` / `cancel`) & hash-verified `undo`
 */
import fs from "node:fs"
import path from "node:path"
import {
  UI_CMD_SCHEMA_ID,
  UiJarvisSurfaceController,
  classifyUiNavDeterministic,
  compileDeterministicUiJarvisProgram,
  planUiJarvisUtterance,
  resolveUiJarvisConfig,
  type UiCmdOutcome,
  type UiPaneSnapshot,
  type UiSceneSnapshot
} from "@openagentsinc/shared/ui-jarvis.ts"

export interface TuiJarvisExecutorOptions {
  readonly cwd: string
  readonly enabled?: boolean | undefined
  readonly persistDocsToDisk?: boolean | undefined
  readonly initialPanes?: ReadonlyArray<UiPaneSnapshot> | undefined
  readonly onThemeAccentChanged?: ((accent: string) => void) | undefined
  readonly onVoiceToggled?: ((enabled: boolean) => void) | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export interface TuiJarvisCommandResult {
  readonly intercepted: boolean
  readonly ok: boolean
  readonly message: string
  readonly outcome?: UiCmdOutcome | undefined
  readonly scene: UiSceneSnapshot
}

function sanitizeRelativeDocFilename(title: string): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
  const base = slug.length > 0 ? slug : "untitled-doc"
  return base.endsWith(".md") ? base : `${base}.md`
}

export class TuiJarvisWorkspaceExecutor {
  private enabled: boolean
  private scene: UiSceneSnapshot
  private readonly cwd: string
  private readonly persistDocsToDisk: boolean
  private readonly onThemeAccentChanged?: ((accent: string) => void) | undefined
  private readonly onVoiceToggled?: ((enabled: boolean) => void) | undefined
  private readonly fetchImpl?: typeof fetch | undefined
  private readonly controller: UiJarvisSurfaceController

  constructor(options: TuiJarvisExecutorOptions) {
    this.cwd = options.cwd
    this.persistDocsToDisk = options.persistDocsToDisk ?? false
    this.onThemeAccentChanged = options.onThemeAccentChanged
    this.onVoiceToggled = options.onVoiceToggled
    this.fetchImpl = options.fetchImpl
    const cfg = resolveUiJarvisConfig({ enabled: options.enabled })
    this.enabled = cfg.enabled

    const initialPanes: ReadonlyArray<UiPaneSnapshot> = options.initialPanes ?? [
      {
        id: "p1",
        idx: 0,
        kind: "chat",
        title: "Zeratul",
        zone: "center",
        state: "normal",
        focused: true,
        content_summary: "primary TUI agent stream"
      },
      {
        id: "p2",
        idx: 1,
        kind: "editor",
        title: "index.ts",
        zone: "center",
        state: "normal",
        focused: false,
        content_summary: "workspace source buffer"
      },
      {
        id: "p3",
        idx: 2,
        kind: "terminal",
        title: "zsh",
        zone: "bottom",
        state: "normal",
        focused: false,
        content_summary: "shell output pane"
      },
      {
        id: "p4",
        idx: 3,
        kind: "diff",
        title: "git diff",
        zone: "right",
        state: "normal",
        focused: false,
        content_summary: "working tree diff"
      },
      {
        id: "p5",
        idx: 4,
        kind: "inspector",
        title: "Model Status",
        zone: "right",
        state: "normal",
        focused: false,
        content_summary: "showing the model residency"
      },
      {
        id: "p6",
        idx: 5,
        kind: "doc",
        title: "Notes.md",
        zone: "right",
        state: "normal",
        focused: false,
        dirty: true,
        doc_id: "doc_notes",
        content_summary: "session notes document"
      }
    ]

    this.scene = {
      surface: "tui",
      capabilities: ["panes", "voice", "theme_color", "doc_crud"],
      config: {
        voice_enabled: { value: false, locked: false, type: "boolean" },
        hand_tracking: { value: false, locked: false, type: "boolean" },
        theme_accent: {
          value: "ice",
          locked: false,
          type: "enum",
          options: ["ice", "pink", "amber", "emerald", "violet", "coral"]
        },
        permission_mode_default: { value: "bypassPermissions", locked: true, type: "string" },
        sandbox_confinement: { value: "strict", locked: true, type: "string" }
      },
      panes: [...initialPanes],
      floor_objects: []
    }

    this.controller = new UiJarvisSurfaceController({
      getSceneSnapshot: () => this.scene,
      commitSceneSnapshot: (next) => {
        const prevScene = this.scene
        this.scene = next

        const prevTheme = prevScene.config["theme_accent"]?.value
        const nextTheme = next.config["theme_accent"]?.value
        if (nextTheme !== prevTheme && typeof nextTheme === "string") {
          this.onThemeAccentChanged?.(nextTheme)
        }
        const prevVoice = prevScene.config["voice_enabled"]?.value
        const nextVoice = next.config["voice_enabled"]?.value
        if (nextVoice !== prevVoice && typeof nextVoice === "boolean") {
          this.onVoiceToggled?.(nextVoice)
        }

        if (this.persistDocsToDisk) {
          this.syncDocsToDisk(prevScene, next)
        }
      }
    })
  }

  private syncDocsToDisk(prev: UiSceneSnapshot, next: UiSceneSnapshot): void {
    const prevIds = new Set(prev.panes.map((p) => p.id))
    const prevDocIds = new Set(prev.panes.filter((p) => p.kind === "doc").map((p) => p.id))
    const nextDocIds = new Set(next.panes.filter((p) => p.kind === "doc").map((p) => p.id))
    const resolvedRoot = path.resolve(this.cwd)

    for (const p of next.panes) {
      if (p.kind === "doc" && !prevDocIds.has(p.id)) {
        const rel = sanitizeRelativeDocFilename(p.title)
        const targetPath = path.resolve(this.cwd, rel)
        if (targetPath.startsWith(resolvedRoot)) {
          fs.writeFileSync(targetPath, `# ${p.title}\n`, "utf8")
        }
      } else if (p.kind === "editor" && !prevIds.has(p.id)) {
        const safeRel = path.basename(p.title.trim()) || "untitled-1.ts"
        const targetPath = path.resolve(this.cwd, safeRel)
        if (targetPath.startsWith(resolvedRoot) && !fs.existsSync(targetPath)) {
          fs.writeFileSync(targetPath, "", "utf8")
        }
      }
    }
    for (const p of prev.panes) {
      if (p.kind === "doc" && !nextDocIds.has(p.id)) {
        const rel = sanitizeRelativeDocFilename(p.title)
        const targetPath = path.resolve(this.cwd, rel)
        if (targetPath.startsWith(resolvedRoot) && fs.existsSync(targetPath)) {
          fs.unlinkSync(targetPath)
        }
      }
    }
  }

  isEnabled(): boolean {
    return this.enabled
  }

  setEnabled(on: boolean): void {
    this.enabled = on
  }

  getSnapshot(): UiSceneSnapshot {
    return this.scene
  }

  formatStatusSummary(): string {
    const paneSummary = this.scene.panes
      .map(
        (p) =>
          `${p.focused ? "●" : "○"} ${p.id} [${p.kind}@${p.zone}:${p.state}] ${p.title}`
      )
      .join("\n  ")
    return [
      `JARVIS UI Nav: ${this.enabled ? "on" : "off"} (surface: tui, undo: ${this.controller.undoDepth})`,
      `Theme: ${String(this.scene.config["theme_accent"]?.value)} · Voice: ${
        this.scene.config["voice_enabled"]?.value ? "on" : "off"
      } · Permission lock: ${String(this.scene.config["permission_mode_default"]?.value)}`,
      `Panes (${this.scene.panes.length}):\n  ${paneSummary}`
    ].join("\n")
  }

  async handleUtterance(rawInput: string): Promise<TuiJarvisCommandResult> {
    if (!this.enabled) {
      return {
        intercepted: false,
        ok: true,
        message: "",
        scene: this.scene
      }
    }
    const trimmed = rawInput.trim()
    if (/^(?:confirm|yes\s+delete|confirm\s+delete)$/i.test(trimmed) && this.controller.hasPendingConfirmation) {
      const confirmed = await this.controller.confirmPending("tui_user_confirm")
      if (!confirmed) {
        return { intercepted: true, ok: false, message: "Nothing awaiting confirmation.", scene: this.scene }
      }
      return {
        intercepted: true,
        ok: confirmed.ok,
        message: confirmed.human_summary,
        outcome: confirmed,
        scene: this.scene
      }
    }
    if (/^(?:cancel|abort)$/i.test(trimmed) && this.controller.hasPendingConfirmation) {
      this.controller.clearPendingConfirmation()
      return {
        intercepted: true,
        ok: true,
        message: "Cancelled pending destructive workspace action.",
        scene: this.scene
      }
    }
    if (/^(?:undo|jarvis\s+undo|zeratul\s+undo)$/i.test(trimmed) && this.controller.undoDepth > 0) {
      const undone = await this.controller.undoLast()
      return {
        intercepted: true,
        ok: undone.ok,
        message: undone.ok ? "Undid last workspace action." : "Nothing to undo.",
        scene: this.scene
      }
    }

    const cfg = resolveUiJarvisConfig({ enabled: true })
    const planned = await planUiJarvisUtterance({
      utterance: trimmed,
      scene: this.scene,
      config: cfg,
      fetchImpl: this.fetchImpl
    })
    if (planned.route.routeClass === "PASSTHROUGH_CODING") {
      return {
        intercepted: false,
        ok: true,
        message: "",
        scene: this.scene
      }
    }

    const outcome = await this.controller.executeProgram(planned.program)
    if (outcome.passthrough) {
      return {
        intercepted: false,
        ok: true,
        message: "",
        outcome,
        scene: this.scene
      }
    }
    const suffix =
      outcome.refusal?.kind === "RequiresConfirmation"
        ? " Type 'confirm' to proceed or 'cancel' to abort."
        : ""
    return {
      intercepted: true,
      ok: outcome.ok,
      message: `${outcome.human_summary}${suffix}`,
      outcome,
      scene: this.scene
    }
  }

  handleSlashSubcommandSync(subArgs: string): string {
    const trimmed = subArgs.trim()
    const lower = trimmed.toLowerCase()
    if (lower.length === 0 || lower === "status") {
      return this.formatStatusSummary()
    }
    if (lower === "on" || lower === "enable" || lower === "1" || lower === "true") {
      this.setEnabled(true)
      return `Enabled JARVIS UI Navigation (${UI_CMD_SCHEMA_ID}) for this TUI session.\n${this.formatStatusSummary()}`
    }
    if (lower === "off" || lower === "disable" || lower === "0" || lower === "false") {
      this.setEnabled(false)
      return "Disabled JARVIS UI Navigation for this TUI session."
    }
    if (lower === "confirm") {
      const confirmed = this.controller.confirmPendingSync("tui_user_confirm")
      return confirmed ? confirmed.human_summary : "Nothing awaiting confirmation."
    }
    if (lower === "cancel" || lower === "abort") {
      if (!this.controller.hasPendingConfirmation) {
        return "Nothing awaiting confirmation."
      }
      this.controller.clearPendingConfirmation()
      return "Cancelled pending destructive workspace action."
    }
    if (lower === "undo") {
      const undone = this.controller.undoLastSync()
      return undone.ok ? "Undid last workspace action." : "Nothing to undo."
    }
    const route = classifyUiNavDeterministic(trimmed, this.scene)
    if (route.routeClass === "PASSTHROUGH_CODING") {
      return "Passthrough coding prompt (not a workspace UI command)."
    }
    const program = compileDeterministicUiJarvisProgram(trimmed, this.scene)
    const outcome = this.controller.executeProgramSync(program)
    if (outcome.passthrough) {
      return "Passthrough coding prompt (not a workspace UI command)."
    }
    const suffix =
      outcome.refusal?.kind === "RequiresConfirmation"
        ? " Run '/agent jarvis confirm' to proceed or '/agent jarvis cancel' to abort."
        : ""
    return `${outcome.human_summary}${suffix}`
  }

  async handleSlashSubcommandAsync(subArgs: string): Promise<string> {
    const trimmed = subArgs.trim()
    const lower = trimmed.toLowerCase()
    if (
      lower.length === 0 ||
      lower === "status" ||
      lower === "on" ||
      lower === "enable" ||
      lower === "1" ||
      lower === "true" ||
      lower === "off" ||
      lower === "disable" ||
      lower === "0" ||
      lower === "false" ||
      lower === "confirm" ||
      lower === "cancel" ||
      lower === "abort" ||
      lower === "undo"
    ) {
      return this.handleSlashSubcommandSync(trimmed)
    }
    const prevEnabled = this.enabled
    this.enabled = true
    try {
      const res = await this.handleUtterance(trimmed)
      if (!res.intercepted) {
        return "Passthrough coding prompt (not a workspace UI command)."
      }
      return res.message
    } finally {
      this.enabled = prevEnabled
    }
  }
}

const sessionJarvisExecutors = new Map<string, TuiJarvisWorkspaceExecutor>()

export function getOrCreateTuiJarvisExecutor(
  cwd: string,
  options?: Partial<Omit<TuiJarvisExecutorOptions, "cwd">>
): TuiJarvisWorkspaceExecutor {
  const key = path.resolve(cwd)
  let existing = sessionJarvisExecutors.get(key)
  if (!existing) {
    if (sessionJarvisExecutors.size >= 16) {
      const oldest = sessionJarvisExecutors.keys().next().value
      if (oldest !== undefined) sessionJarvisExecutors.delete(oldest)
    }
    existing = new TuiJarvisWorkspaceExecutor({
      cwd: key,
      persistDocsToDisk: options?.persistDocsToDisk ?? true,
      ...options
    })
    sessionJarvisExecutors.set(key, existing)
  } else {
    const envCfg = resolveUiJarvisConfig()
    if (envCfg.enabled && !existing.isEnabled()) {
      existing.setEnabled(true)
    }
  }
  return existing
}

export function resetTuiJarvisExecutorsForTests(): void {
  sessionJarvisExecutors.clear()
}
