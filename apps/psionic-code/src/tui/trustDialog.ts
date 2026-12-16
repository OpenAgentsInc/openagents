/**
 * Layer 7 — Blocking OpenTUI Workspace Trust Dialog (`TrustDialog`).
 *
 * Shown before entering an untrusted workspace when repo-local `.mcp.json`,
 * `.psionic`/`.openagents`/`.claude` settings, or hooks are detected (or on
 * first open of an untrusted directory). Built on `modalPrimitives.ts` with
 * `priority: "blocking"` and `dismissible: false`.
 */
import fs from "node:fs"
import path from "node:path"
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import {
  canonicalizeWorkspacePath,
  inspectWorkspaceUntrustedArtifacts,
  type WorkspaceTrustPromptRequest,
  type WorkspaceUntrustedArtifacts
} from "../runtime/trust.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
import {
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor
} from "./modalPrimitives.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export type TrustDialogAction = "trust" | "safe-mode" | "exit"

export type TrustRiskCategory = "mcp" | "settings" | "hooks" | "skills"

export interface TrustRiskItem {
  readonly category: TrustRiskCategory
  readonly label: string
  readonly relativePath: string
  readonly absolutePath: string
  readonly detail?: string | undefined
}

export interface TrustDialogInspection {
  readonly canonicalPath: string
  readonly artifacts: WorkspaceUntrustedArtifacts
  readonly mcpServers: ReadonlyArray<string>
  readonly items: ReadonlyArray<TrustRiskItem>
}

export interface TrustDialogOption {
  readonly index: number
  readonly action: TrustDialogAction
  readonly label: string
  readonly description: string
}

export interface TrustDialogResult {
  readonly trusted: boolean
  readonly action: TrustDialogAction
  readonly persist: boolean
  readonly canonicalPath: string
}

export interface TrustDialogState {
  readonly cwd: string
  readonly canonicalPath: string
  readonly inspection: TrustDialogInspection
  readonly options: ReadonlyArray<TrustDialogOption>
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly maxVisibleRiskItems: number
}

export interface CreateTrustDialogOptions {
  readonly cwd: string
  readonly canonicalPath?: string | undefined
  readonly artifacts?: WorkspaceUntrustedArtifacts | undefined
  readonly allowSafeMode?: boolean | undefined
  readonly maxVisibleRiskItems?: number | undefined
  readonly onResolve?: ((result: TrustDialogResult) => void) | undefined
}

function readJsonRecordSafe(filePath: string): Record<string, unknown> | undefined {
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Ignore invalid JSON during risk inspection
  }
  return undefined
}

function extractMcpServerNamesFromFile(filePath: string): ReadonlyArray<string> {
  const rec = readJsonRecordSafe(filePath)
  if (!rec) return []
  const servers = rec["mcpServers"]
  if (typeof servers === "object" && servers !== null && !Array.isArray(servers)) {
    return Object.keys(servers as Record<string, unknown>).sort()
  }
  return []
}

function summarizeSettingsRiskDetail(filePath: string): string | undefined {
  const rec = readJsonRecordSafe(filePath)
  if (!rec) return undefined
  const parts: Array<string> = []
  const perms = rec["permissions"]
  if (typeof perms === "object" && perms !== null && !Array.isArray(perms)) {
    const pObj = perms as Record<string, unknown>
    const allowCount = Array.isArray(pObj["allow"]) ? pObj["allow"].length : 0
    const rulesCount = Array.isArray(pObj["rules"]) ? pObj["rules"].length : 0
    if (allowCount > 0) parts.push(`${allowCount} allow rule${allowCount === 1 ? "" : "s"}`)
    if (rulesCount > 0) parts.push(`${rulesCount} explicit rule${rulesCount === 1 ? "" : "s"}`)
  }
  if (typeof rec["hooks"] === "object" && rec["hooks"] !== null) {
    const hookKeys = Object.keys(rec["hooks"] as Record<string, unknown>)
    if (hookKeys.length > 0) {
      parts.push(`hooks (${hookKeys.slice(0, 3).join(", ")}${hookKeys.length > 3 ? ", …" : ""})`)
    }
  }
  if (typeof rec["env"] === "object" && rec["env"] !== null) {
    const envCount = Object.keys(rec["env"] as Record<string, unknown>).length
    if (envCount > 0) parts.push(`${envCount} env override${envCount === 1 ? "" : "s"}`)
  }
  return parts.length > 0 ? parts.join(" · ") : undefined
}

function toRelativeDisplay(root: string, absPath: string): string {
  const rel = path.relative(root, absPath).replace(/\\/g, "/")
  return rel.length > 0 && !rel.startsWith("..") ? rel : absPath
}

/**
 * Inspect an untrusted workspace root for repo-local `.mcp.json`,
 * `.psionic`/`.openagents`/`.claude` settings, hooks, and project skills.
 */
export function inspectTrustDialogRisks(
  cwd: string,
  precomputedArtifacts?: WorkspaceUntrustedArtifacts
): TrustDialogInspection {
  const canonicalPath = canonicalizeWorkspacePath(cwd)
  const baseArtifacts = precomputedArtifacts ?? inspectWorkspaceUntrustedArtifacts(canonicalPath)

  const items: Array<TrustRiskItem> = []
  const seenPaths = new Set<string>()
  const mcpServerSet = new Set<string>()

  const addItem = (
    category: TrustRiskCategory,
    label: string,
    absPath: string,
    detail?: string
  ): void => {
    const normalized = path.resolve(absPath)
    if (seenPaths.has(normalized)) return
    seenPaths.add(normalized)
    items.push({
      category,
      label,
      relativePath: toRelativeDisplay(canonicalPath, normalized),
      absolutePath: normalized,
      ...(detail ? { detail } : {})
    })
  }

  const mcpCandidates = [
    path.join(canonicalPath, ".mcp.json"),
    path.join(canonicalPath, ".cursor", "mcp.json")
  ]
  for (const p of mcpCandidates) {
    if (fs.existsSync(p)) {
      const serverNames = extractMcpServerNamesFromFile(p)
      for (const s of serverNames) mcpServerSet.add(s)
      const detail =
        serverNames.length > 0
          ? `${serverNames.length} MCP server${serverNames.length === 1 ? "" : "s"}: ${serverNames.slice(0, 4).join(", ")}${serverNames.length > 4 ? ", …" : ""}`
          : "MCP server definitions"
      addItem("mcp", "MCP configuration", p, detail)
    }
  }

  const settingsCandidates: ReadonlyArray<{ readonly filePath: string; readonly label: string }> = [
    { filePath: path.join(canonicalPath, ".psionic", "settings.json"), label: "Psionic settings" },
    {
      filePath: path.join(canonicalPath, ".psionic", "settings.local.json"),
      label: "Psionic local settings"
    },
    {
      filePath: path.join(canonicalPath, ".openagents", "settings.json"),
      label: "OpenAgents settings"
    },
    {
      filePath: path.join(canonicalPath, ".openagents", "settings.local.json"),
      label: "OpenAgents local settings"
    },
    { filePath: path.join(canonicalPath, ".claude", "settings.json"), label: "Claude settings" },
    {
      filePath: path.join(canonicalPath, ".claude", "settings.local.json"),
      label: "Claude local settings"
    }
  ]
  for (const cand of settingsCandidates) {
    if (fs.existsSync(cand.filePath)) {
      addItem(
        "settings",
        cand.label,
        cand.filePath,
        summarizeSettingsRiskDetail(cand.filePath)
      )
    }
  }

  const hookCandidates: ReadonlyArray<{ readonly filePath: string; readonly label: string }> = [
    { filePath: path.join(canonicalPath, ".psionic", "hooks.json"), label: "Psionic hooks" },
    { filePath: path.join(canonicalPath, ".psionic", "hooks"), label: "Psionic hooks directory" },
    { filePath: path.join(canonicalPath, ".openagents", "hooks.json"), label: "OpenAgents hooks" },
    {
      filePath: path.join(canonicalPath, ".openagents", "hooks"),
      label: "OpenAgents hooks directory"
    },
    { filePath: path.join(canonicalPath, ".claude", "hooks.json"), label: "Claude hooks" },
    { filePath: path.join(canonicalPath, ".claude", "hooks"), label: "Claude hooks directory" }
  ]
  for (const cand of hookCandidates) {
    if (fs.existsSync(cand.filePath)) {
      addItem("hooks", cand.label, cand.filePath, "Lifecycle shell/prompt/HTTP hooks")
    }
  }

  const skillCandidates: ReadonlyArray<{ readonly filePath: string; readonly label: string }> = [
    { filePath: path.join(canonicalPath, ".psionic", "skills"), label: "Project skills (.psionic)" },
    { filePath: path.join(canonicalPath, ".claude", "skills"), label: "Project skills (.claude)" },
    {
      filePath: path.join(canonicalPath, ".openagents", "skills"),
      label: "Project skills (.openagents)"
    }
  ]
  for (const cand of skillCandidates) {
    if (fs.existsSync(cand.filePath)) {
      addItem("skills", cand.label, cand.filePath, "Custom slash skills / instructions")
    }
  }

  // Ensure any precomputed detected paths not already covered are surfaced with accurate categories
  for (const detected of baseArtifacts.detectedPaths) {
    const normalized = path.resolve(detected)
    if (!seenPaths.has(normalized)) {
      const lower = normalized.toLowerCase()
      const baseName = path.basename(lower)
      if (baseName.includes("mcp")) {
        addItem("mcp", "MCP configuration", normalized, "Project MCP server configuration")
      } else if (baseName.includes("hook")) {
        addItem("hooks", "Lifecycle hooks", normalized, "Project lifecycle hooks configuration")
      } else if (lower.includes("/skills/") || lower.includes("/commands/") || baseName === "skill.md") {
        addItem("skills", "Workspace skills", normalized, "Custom slash skills / instructions")
      } else {
        addItem("settings", "Workspace config", normalized)
      }
    }
  }

  const hasRepoMcpConfig =
    baseArtifacts.hasRepoMcpConfig || items.some((i) => i.category === "mcp")
  const hasRepoSettings =
    baseArtifacts.hasRepoSettings || items.some((i) => i.category === "settings")
  const hasRepoHooks =
    baseArtifacts.hasRepoHooks || items.some((i) => i.category === "hooks")

  return {
    canonicalPath,
    artifacts: {
      hasRepoMcpConfig,
      hasRepoSettings,
      hasRepoHooks,
      detectedPaths: items.map((i) => i.absolutePath)
    },
    mcpServers: [...mcpServerSet].sort(),
    items
  }
}

export function buildTrustDialogOptions(allowSafeMode = true): ReadonlyArray<TrustDialogOption> {
  const list: Array<TrustDialogOption> = [
    {
      index: 1,
      action: "trust",
      label: "Yes, I trust this folder",
      description: "Enable repo .mcp.json, project settings, and hooks; remember this workspace"
    }
  ]
  if (allowSafeMode) {
    list.push({
      index: 2,
      action: "safe-mode",
      label: "Continue without trusting (safe mode)",
      description: "Phase 1 safe env only; skip repo .mcp.json, project settings, and hooks"
    })
  }
  list.push({
    index: allowSafeMode ? 3 : 2,
    action: "exit",
    label: "No, exit",
    description: "Leave Psionic Code without opening this workspace"
  })
  return list
}

export function createTrustDialogState(options: CreateTrustDialogOptions): TrustDialogState {
  const canonicalPath = options.canonicalPath
    ? canonicalizeWorkspacePath(options.canonicalPath)
    : canonicalizeWorkspacePath(options.cwd)
  const inspection = inspectTrustDialogRisks(canonicalPath, options.artifacts)
  const choices = buildTrustDialogOptions(options.allowSafeMode ?? true)
  return {
    cwd: options.cwd,
    canonicalPath,
    inspection,
    options: choices,
    selectedIndex: 0,
    scrollOffset: 0,
    maxVisibleRiskItems: Math.max(3, options.maxVisibleRiskItems ?? 8)
  }
}

export class TrustDialogController {
  private state: TrustDialogState
  private readonly onResolve?: ((result: TrustDialogResult) => void) | undefined

  constructor(options: CreateTrustDialogOptions) {
    this.state = createTrustDialogState(options)
    this.onResolve = options.onResolve
  }

  getState(): TrustDialogState {
    return this.state
  }

  private buildResult(action: TrustDialogAction): TrustDialogResult {
    return {
      trusted: action === "trust",
      action,
      persist: action === "trust",
      canonicalPath: this.state.canonicalPath
    }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<TrustDialogResult> {
    if (key.ctrl && key.name === "c") {
      const result = this.buildResult("exit")
      this.onResolve?.(result)
      return { handled: true, close: true, result }
    }

    const name = key.name ?? ""
    const seq = key.sequence ?? ""
    const count = this.state.options.length

    if ((name === "up" || (!key.ctrl && !key.meta && seq === "k")) && count > 0) {
      this.state = {
        ...this.state,
        selectedIndex: (this.state.selectedIndex - 1 + count) % count
      }
      return { handled: true, redraw: true }
    }

    if ((name === "down" || (!key.ctrl && !key.meta && seq === "j")) && count > 0) {
      this.state = {
        ...this.state,
        selectedIndex: (this.state.selectedIndex + 1) % count
      }
      return { handled: true, redraw: true }
    }

    const maxScroll = Math.max(
      0,
      this.state.inspection.items.length - this.state.maxVisibleRiskItems
    )
    if (name === "pageup" && maxScroll > 0) {
      this.state = {
        ...this.state,
        scrollOffset: Math.max(0, this.state.scrollOffset - this.state.maxVisibleRiskItems)
      }
      return { handled: true, redraw: true }
    }
    if (name === "pagedown" && maxScroll > 0) {
      this.state = {
        ...this.state,
        scrollOffset: Math.min(maxScroll, this.state.scrollOffset + this.state.maxVisibleRiskItems)
      }
      return { handled: true, redraw: true }
    }

    // Explicit digit selection (`1`, `2`, `3`)
    const digit = !key.ctrl && !key.meta ? seq || name : ""
    if (/^[1-9]$/.test(digit)) {
      const idx = Number.parseInt(digit, 10) - 1
      const opt = this.state.options[idx]
      if (opt) {
        this.state = { ...this.state, selectedIndex: idx }
        const result = this.buildResult(opt.action)
        this.onResolve?.(result)
        return { handled: true, close: true, result }
      }
    }

    if (name === "return" || name === "kpenter") {
      const opt = this.state.options[this.state.selectedIndex] ?? this.state.options[0]
      const result = this.buildResult(opt ? opt.action : "exit")
      this.onResolve?.(result)
      return { handled: true, close: true, result }
    }

    if (name === "escape") {
      const result = this.buildResult("exit")
      this.onResolve?.(result)
      return { handled: true, close: true, result }
    }

    // Swallow all other keys while blocking trust dialog is active
    return { handled: true, redraw: false }
  }

  toModalDescriptor(id = "workspace-trust-dialog"): ModalOverlayDescriptor<
    TrustDialogState,
    TrustDialogResult
  > {
    return {
      id,
      kind: "trust-dialog",
      title: "Workspace Trust Required",
      priority: "blocking",
      dismissible: false,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => {
        if (result) {
          this.onResolve?.(result)
        }
      }
    }
  }
}

export function createTrustDialogDescriptor(
  options: CreateTrustDialogOptions & { readonly id?: string | undefined }
): {
  readonly controller: TrustDialogController
  readonly descriptor: ModalOverlayDescriptor<TrustDialogState, TrustDialogResult>
} {
  const controller = new TrustDialogController(options)
  return {
    controller,
    descriptor: controller.toModalDescriptor(options.id)
  }
}

/**
 * Adapter bridging `TrustDialog` into `resolveWorkspaceTrustGate`'s
 * `promptForTrust: (request: WorkspaceTrustPromptRequest) => Promise<boolean>` callback.
 */
export function createWorkspaceTrustPrompter(
  presentDialog: (
    descriptor: ModalOverlayDescriptor<TrustDialogState, TrustDialogResult>,
    controller: TrustDialogController
  ) => Promise<TrustDialogResult | undefined>,
  options?: { readonly allowSafeMode?: boolean | undefined }
): (request: WorkspaceTrustPromptRequest) => Promise<boolean> {
  return async (request: WorkspaceTrustPromptRequest): Promise<boolean> => {
    const { controller, descriptor } = createTrustDialogDescriptor({
      cwd: request.cwd,
      canonicalPath: request.canonicalPath,
      artifacts: request.artifacts,
      allowSafeMode: options?.allowSafeMode
    })
    const result = await presentDialog(descriptor, controller)
    return result?.trusted === true
  }
}

const TRUST_CATEGORY_BADGES: Readonly<Record<TrustRiskCategory, string>> = {
  mcp: "MCP",
  settings: "Settings",
  hooks: "Hooks",
  skills: "Skills"
}

export const TRUST_DIALOG_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "↑↓", label: "select" },
  { key: "Enter", label: "confirm", emphasized: true },
  { key: "1-3", label: "quick pick" },
  { key: "Esc", label: "exit" }
]

/**
 * Render the blocking OpenTUI `<TrustDialog>` overlay inside `container`.
 */
export function renderTrustDialog(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: TrustDialogState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  container.border = true
  container.borderStyle = "single"
  container.borderColor = theme.feedback.warning
  container.paddingLeft = 1
  container.paddingRight = 1
  container.flexDirection = "column"

  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.feedback.warning)("Do you trust the files in this folder?"))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  container.add(
    new TextRenderable(renderer, {
      content: t`${fg(theme.text.muted)("Workspace: ")}${bold(fg(theme.text.primary)(state.canonicalPath))}`,
      width: "100%",
      wrapMode: "word"
    })
  )

  container.add(
    new TextRenderable(renderer, {
      content:
        "Psionic Code detected workspace configuration that can execute commands, load MCP servers, or run hooks.",
      fg: theme.text.secondary,
      width: "100%",
      wrapMode: "word"
    })
  )

  const items = state.inspection.items
  if (items.length > 0) {
    const visible = items.slice(
      state.scrollOffset,
      state.scrollOffset + state.maxVisibleRiskItems
    )
    const listBox = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column",
      border: true,
      borderStyle: "single",
      borderColor: theme.border.subtle,
      paddingLeft: 1,
      paddingRight: 1
    })
    listBox.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.primary)(`Detected workspace items (${items.length})`))}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    for (const item of visible) {
      const badge = `[${TRUST_CATEGORY_BADGES[item.category]}]`
      const detailSuffix = item.detail ? ` — ${item.detail}` : ""
      listBox.add(
        new TextRenderable(renderer, {
          content: t`${bold(fg(theme.feedback.warning)(badge))} ${fg(theme.text.primary)(item.relativePath)}${fg(theme.text.muted)(detailSuffix)}`,
          width: "100%",
          wrapMode: "word"
        })
      )
    }
    if (items.length > state.maxVisibleRiskItems) {
      listBox.add(
        new TextRenderable(renderer, {
          content: `Showing ${state.scrollOffset + 1}-${Math.min(items.length, state.scrollOffset + visible.length)} of ${items.length} (PgUp/PgDn to scroll)`,
          fg: theme.text.muted,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
    container.add(listBox)
  } else {
    container.add(
      new TextRenderable(renderer, {
        content: "No .mcp.json, repo settings, or hooks detected in this directory.",
        fg: theme.text.muted,
        width: "100%",
        wrapMode: "word"
      })
    )
  }

  for (let i = 0; i < state.options.length; i += 1) {
    const opt = state.options[i]!
    const isSelected = i === state.selectedIndex
    const pointer = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
    const keyPart = `[${opt.index}] `
    container.add(
      new TextRenderable(renderer, {
        content: isSelected
          ? t`${fg(theme.text.accent)(pointer)}${bold(fg(theme.text.accent)(keyPart))}${bold(fg(theme.text.primary)(opt.label))}`
          : t`${fg(theme.text.muted)(pointer)}${fg(theme.text.muted)(keyPart)}${fg(theme.text.secondary)(opt.label)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    container.add(
      new TextRenderable(renderer, {
        content: `      ${opt.description}`,
        fg: theme.text.muted,
        width: "100%",
        wrapMode: "word"
      })
    )
  }

  container.add(
    new TextRenderable(renderer, {
      content: formatModalActionHints(TRUST_DIALOG_HINTS),
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}
