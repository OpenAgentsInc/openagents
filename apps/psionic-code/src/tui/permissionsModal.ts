/**
 * Layer 7 — 5-Tab Interactive `/permissions` Modal (`Allow | Ask | Deny | Workspace | Mode`).
 *
 * Built on `src/tui/modalPrimitives.ts` (`TabbedModalFrame`, `ModalOverlayDescriptor`).
 *
 * Features:
 * - 5 tabs: `Allow` | `Ask` | `Deny` | `Workspace` | `Mode`
 * - Rule Add (`a`/`+`), Edit (`e`/`Enter`), and Delete (`d`/`x`/`Delete` with confirmation)
 *   across all editable scopes (`session`, `localSettings`, `projectSettings`, `userSettings`)
 * - Read-only protection for enterprise/managed `policy` rules
 * - Atomic settings JSON persistence helpers for rule additions/removals and workspace dirs
 * - Workspace directory management (`--add-dir` / `/add-dir`) alongside read-only primary `cwd`
 * - Live permission mode switching (`auto`, `plan`, `ask`, `manual`, `acceptEdits`, `dontAsk`, `bypassPermissions`)
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  BoxRenderable,
  StyledText,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import type { PermissionBehavior, PermissionRule, PermissionRuleSource } from "../contracts/permission.ts"
import {
  formatPermissionModeLabel,
  formatPermissionRuleSpec,
  parsePermissionRuleSpec,
  persistPermissionRuleToSettings,
  resolvePermissionSettingsFilePath,
  type AgentPermissionMode,
  type PermissionUpdateScope
} from "../chat/permissions.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
import {
  cycleModalTab,
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor,
  type ModalTabSpec,
  type TabbedModalFrame
} from "./modalPrimitives.ts"
import { computeResumeWindow } from "./resumePicker.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export type PermissionsModalTabId = "allow" | "ask" | "deny" | "workspace" | "mode"

export type PermissionsScopeFilter = "all" | PermissionRuleSource

export const EDITABLE_PERMISSION_SCOPES: ReadonlyArray<PermissionUpdateScope> = [
  "session",
  "localSettings",
  "projectSettings",
  "userSettings"
]

export const PERMISSION_SCOPE_FILTERS: ReadonlyArray<PermissionsScopeFilter> = [
  "all",
  "session",
  "localSettings",
  "projectSettings",
  "userSettings",
  "policy"
]

export const ALL_AGENT_PERMISSION_MODES: ReadonlyArray<AgentPermissionMode> = [
  "auto",
  "ask",
  "manual",
  "acceptEdits",
  "dontAsk",
  "plan",
  "bypassPermissions"
]

export interface WorkspaceDirectoryEntry {
  readonly path: string
  readonly scope: PermissionUpdateScope
  readonly readonly?: boolean | undefined
}

export interface PermissionsModalRuleEntry {
  readonly id: string
  readonly rule: PermissionRule
  readonly spec: string
  readonly scope: PermissionRuleSource
  readonly readonly: boolean
}

export interface PermissionsModalMutation {
  readonly kind:
    | "add-rule"
    | "edit-rule"
    | "delete-rule"
    | "add-dir"
    | "remove-dir"
    | "set-mode"
  readonly scope?: PermissionUpdateScope | undefined
  readonly rule?: PermissionRule | undefined
  readonly previousRule?: PermissionRule | undefined
  readonly directory?: string | undefined
  readonly mode?: AgentPermissionMode | undefined
  readonly persistedPath?: string | undefined
}

export interface PermissionsModalResult {
  readonly closedBy: "escape" | "confirm"
  readonly mode: AgentPermissionMode
  readonly rules: ReadonlyArray<PermissionRule>
  readonly additionalDirectories: ReadonlyArray<string>
  readonly mutations: ReadonlyArray<PermissionsModalMutation>
}

export type PermissionsModalInputMode =
  | { readonly kind: "browse" }
  | {
      readonly kind: "rule-form"
      readonly mode: "add" | "edit"
      readonly behavior: PermissionBehavior
      readonly targetRuleId?: string | undefined
      readonly specBuffer: string
      readonly scope: PermissionUpdateScope
    }
  | {
      readonly kind: "confirm-delete-rule"
      readonly entry: PermissionsModalRuleEntry
    }
  | {
      readonly kind: "add-dir-form"
      readonly pathBuffer: string
      readonly scope: PermissionUpdateScope
    }
  | {
      readonly kind: "confirm-remove-dir"
      readonly entry: WorkspaceDirectoryEntry
    }
  | {
      readonly kind: "search"
    }

export interface PermissionsModalState {
  readonly activeTab: PermissionsModalTabId
  readonly tabs: ReadonlyArray<ModalTabSpec<PermissionsModalTabId>>
  readonly cwd: string
  readonly homeDir: string
  readonly currentMode: AgentPermissionMode
  readonly rules: ReadonlyArray<PermissionsModalRuleEntry>
  readonly workspaceDirs: ReadonlyArray<WorkspaceDirectoryEntry>
  readonly scopeFilter: PermissionsScopeFilter
  readonly searchQuery: string
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly maxVisibleRows: number
  readonly inputMode: PermissionsModalInputMode
  readonly mutations: ReadonlyArray<PermissionsModalMutation>
  readonly notice?: string | undefined
}

export interface CreatePermissionsModalOptions {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly initialTab?: PermissionsModalTabId | undefined
  readonly currentMode: AgentPermissionMode
  readonly rules: ReadonlyArray<PermissionRule>
  readonly additionalDirectories?: ReadonlyArray<string | WorkspaceDirectoryEntry> | undefined
  readonly persistToDisk?: boolean | undefined
  readonly maxVisibleRows?: number | undefined
  readonly onMutation?: ((mutation: PermissionsModalMutation) => void) | undefined
  readonly onChange?: (() => void) | undefined
  readonly onResolve?: ((result: PermissionsModalResult) => void) | undefined
}

function isPersistedScope(
  scope: PermissionsScopeFilter | PermissionRuleSource | PermissionUpdateScope
): scope is Exclude<PermissionUpdateScope, "session"> {
  return scope === "localSettings" || scope === "projectSettings" || scope === "userSettings"
}

function scopeToRuleSource(scope: PermissionUpdateScope): PermissionRuleSource {
  return scope === "session" ? "cli" : scope
}

function ruleSourceToUpdateScope(source: PermissionRuleSource): PermissionUpdateScope {
  if (isPersistedScope(source)) return source
  return "session"
}

function isRuleReadonly(source: PermissionRuleSource): boolean {
  return source === "policy"
}

let nextRuleEntrySeq = 1
function makeRuleEntry(rule: PermissionRule): PermissionsModalRuleEntry {
  const id = `rule_${nextRuleEntrySeq++}`
  return {
    id,
    rule,
    spec: formatPermissionRuleSpec(rule),
    scope: rule.source,
    readonly: isRuleReadonly(rule.source)
  }
}

export function resolveWorkspaceDirInput(
  rawInput: string,
  cwd: string,
  homeDir: string = os.homedir()
): string | undefined {
  const trimmed = rawInput.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed === "~") return path.resolve(homeDir)
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.resolve(homeDir, trimmed.slice(2))
  }
  return path.resolve(cwd, trimmed)
}

function readSettingsJsonObject(filePath: string): Record<string, unknown> {
  if (!fs.existsSync(filePath)) return {}
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return { ...(parsed as Record<string, unknown>) }
    }
  } catch {
    // Fallback to clean object if malformed
  }
  return {}
}

function writeSettingsJsonObjectAtomic(filePath: string, rootObj: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(rootObj, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  fs.renameSync(tmpPath, filePath)
}

/**
 * Atomically remove a permission rule from the target settings JSON file
 * (`localSettings`, `projectSettings`, or `userSettings`), removing matching
 * shorthand entries (`permissions.allow|ask|deny`) and object entries (`permissions.rules`).
 */
export function removePermissionRuleFromSettings(options: {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly scope: Exclude<PermissionUpdateScope, "session">
  readonly rule: PermissionRule
}): { readonly filePath: string; readonly removed: boolean } {
  const filePath = resolvePermissionSettingsFilePath({
    cwd: options.cwd,
    homeDir: options.homeDir,
    scope: options.scope
  })
  if (!fs.existsSync(filePath)) {
    return { filePath, removed: false }
  }
  const spec = formatPermissionRuleSpec(options.rule)
  const bucket = options.rule.behavior
  const rootObj = readSettingsJsonObject(filePath)
  const permsRaw = rootObj["permissions"]
  if (typeof permsRaw !== "object" || permsRaw === null || Array.isArray(permsRaw)) {
    return { filePath, removed: false }
  }
  const perms: Record<string, unknown> = { ...(permsRaw as Record<string, unknown>) }
  let removed = false

  if (Array.isArray(perms[bucket])) {
    const before = (perms[bucket] as Array<unknown>).filter(
      (item): item is string => typeof item === "string"
    )
    const after = before.filter((item) => {
      if (item === spec) return false
      const parsed = parsePermissionRuleSpec(item, bucket, options.scope)
      if (!parsed) return true
      return formatPermissionRuleSpec(parsed) !== spec
    })
    if (after.length !== before.length) {
      perms[bucket] = after
      removed = true
    }
  }

  if (Array.isArray(perms["rules"])) {
    const before = perms["rules"] as Array<unknown>
    const after = before.filter((item) => {
      if (typeof item !== "object" || item === null) return true
      const rec = item as Record<string, unknown>
      const sameTool = rec["toolName"] === options.rule.toolName
      const sameBehavior = rec["behavior"] === options.rule.behavior
      const samePattern = (rec["pattern"] ?? undefined) === (options.rule.pattern ?? undefined)
      return !(sameTool && sameBehavior && samePattern)
    })
    if (after.length !== before.length) {
      perms["rules"] = after
      removed = true
    }
  }

  if (removed) {
    rootObj["permissions"] = perms
    writeSettingsJsonObjectAtomic(filePath, rootObj)
  }
  return { filePath, removed }
}

/**
 * Atomically add or remove an additional workspace directory inside the target
 * settings JSON file (`permissions.additionalDirectories`).
 */
export function persistWorkspaceDirectoryToSettings(options: {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly scope: Exclude<PermissionUpdateScope, "session">
  readonly directory: string
  readonly action: "add" | "remove"
}): { readonly filePath: string; readonly changed: boolean } {
  const filePath = resolvePermissionSettingsFilePath({
    cwd: options.cwd,
    homeDir: options.homeDir,
    scope: options.scope
  })
  const rootObj = readSettingsJsonObject(filePath)
  const existingPerms =
    typeof rootObj["permissions"] === "object" &&
    rootObj["permissions"] !== null &&
    !Array.isArray(rootObj["permissions"])
      ? { ...(rootObj["permissions"] as Record<string, unknown>) }
      : {}
  const existingDirs = Array.isArray(existingPerms["additionalDirectories"])
    ? (existingPerms["additionalDirectories"] as Array<unknown>).filter(
        (d): d is string => typeof d === "string"
      )
    : []

  const normalizedTarget = path.resolve(options.directory)
  let nextDirs = existingDirs
  let changed = false

  if (options.action === "add") {
    if (!existingDirs.some((d) => path.resolve(d) === normalizedTarget)) {
      nextDirs = [...existingDirs, normalizedTarget]
      changed = true
    }
  } else {
    nextDirs = existingDirs.filter((d) => path.resolve(d) !== normalizedTarget)
    changed = nextDirs.length !== existingDirs.length
  }

  if (changed) {
    existingPerms["additionalDirectories"] = nextDirs
    rootObj["permissions"] = existingPerms
    writeSettingsJsonObjectAtomic(filePath, rootObj)
  }
  return { filePath, changed }
}

function buildPermissionsTabs(
  rules: ReadonlyArray<PermissionsModalRuleEntry>,
  workspaceDirs: ReadonlyArray<WorkspaceDirectoryEntry>,
  currentMode: AgentPermissionMode
): ReadonlyArray<ModalTabSpec<PermissionsModalTabId>> {
  const allowCount = rules.filter((r) => r.rule.behavior === "allow").length
  const askCount = rules.filter((r) => r.rule.behavior === "ask").length
  const denyCount = rules.filter((r) => r.rule.behavior === "deny").length
  return [
    { id: "allow", label: "Allow", badge: String(allowCount) },
    { id: "ask", label: "Ask", badge: String(askCount) },
    { id: "deny", label: "Deny", badge: String(denyCount) },
    { id: "workspace", label: "Workspace", badge: String(workspaceDirs.length) },
    { id: "mode", label: "Mode", badge: currentMode }
  ]
}

export function createPermissionsModalState(
  options: CreatePermissionsModalOptions
): PermissionsModalState {
  const homeDir = options.homeDir ?? os.homedir()
  const resolvedCwd = path.resolve(options.cwd)
  const rules = options.rules.map(makeRuleEntry)

  const seenPaths = new Set<string>([resolvedCwd])
  const workspaceDirs: Array<WorkspaceDirectoryEntry> = [
    { path: resolvedCwd, scope: "session", readonly: true }
  ]
  for (const item of options.additionalDirectories ?? []) {
    const entry: WorkspaceDirectoryEntry =
      typeof item === "string"
        ? { path: path.resolve(options.cwd, item), scope: "session" }
        : { ...item, path: path.resolve(options.cwd, item.path) }
    if (!seenPaths.has(entry.path)) {
      seenPaths.add(entry.path)
      workspaceDirs.push(entry)
    }
  }

  return {
    activeTab: options.initialTab ?? "allow",
    tabs: buildPermissionsTabs(rules, workspaceDirs, options.currentMode),
    cwd: resolvedCwd,
    homeDir,
    currentMode: options.currentMode,
    rules,
    workspaceDirs,
    scopeFilter: "all",
    searchQuery: "",
    selectedIndex: 0,
    scrollOffset: 0,
    maxVisibleRows: Math.max(4, options.maxVisibleRows ?? 10),
    inputMode: { kind: "browse" },
    mutations: [],
    notice: undefined
  }
}

function extractKeyChar(key: ModalKeyInput): string | undefined {
  if (key.ctrl || key.meta) return undefined
  if (key.name === "space") return " "
  if (typeof key.sequence === "string" && key.sequence.length === 1) {
    const code = key.sequence.charCodeAt(0)
    if (code >= 0x20 && code !== 0x7f) return key.sequence
  }
  if (typeof key.name === "string" && key.name.length === 1) {
    const code = key.name.charCodeAt(0)
    if (code >= 0x20 && code !== 0x7f) {
      return key.shift ? key.name.toUpperCase() : key.name
    }
  }
  return undefined
}

const PERMISSION_MODE_DESCRIPTIONS: Readonly<Record<AgentPermissionMode, string>> = {
  auto: "Balanced default — auto-approves safe reads and asks for mutating actions.",
  ask: "Ask before every mutating edit or shell command.",
  manual: "Explicit manual approval before edits and shell commands.",
  acceptEdits: "Auto-approve file edits and writes while asking before shell commands.",
  dontAsk: "Non-interactive strict mode — denies unapproved tools unless matched by allow rules.",
  plan: "Read-only plan mode — allows read-only tools and blocks all mutating edits and shell writes.",
  bypassPermissions: "CAUTION: Bypasses interactive prompts (explicit deny/policy rules still apply)."
}

const PERMISSIONS_MODAL_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "Tab", label: "switch tab" },
  { key: "a", label: "add" },
  { key: "e", label: "edit" },
  { key: "d", label: "delete" },
  { key: "s", label: "scope" },
  { key: "Esc", label: "close" }
]

export class PermissionsModalController {
  private state: PermissionsModalState
  private readonly persistToDisk: boolean
  private readonly onMutation?: ((mutation: PermissionsModalMutation) => void) | undefined
  private readonly onChange?: (() => void) | undefined
  private readonly onResolve?: ((result: PermissionsModalResult) => void) | undefined

  constructor(options: CreatePermissionsModalOptions) {
    this.state = createPermissionsModalState(options)
    this.persistToDisk = options.persistToDisk ?? true
    this.onMutation = options.onMutation
    this.onChange = options.onChange
    this.onResolve = options.onResolve
  }

  getState(): PermissionsModalState {
    return this.state
  }

  getTabbedFrame(): TabbedModalFrame<PermissionsModalTabId> {
    return {
      title: "Permissions",
      subtitle:
        this.state.activeTab === "workspace"
          ? `${this.state.workspaceDirs.length} authorized director${this.state.workspaceDirs.length === 1 ? "y" : "ies"}`
          : this.state.activeTab === "mode"
            ? `Active mode: ${this.state.currentMode}`
            : `Scope filter: ${this.state.scopeFilter}`,
      tabs: this.state.tabs,
      activeTabId: this.state.activeTab,
      hints: PERMISSIONS_MODAL_HINTS,
      scrollOffset: this.state.scrollOffset
    }
  }

  setMaxVisibleRows(rows: number): void {
    this.state = { ...this.state, maxVisibleRows: Math.max(4, rows) }
  }

  getVisibleRulesForTab(
    tab: "allow" | "ask" | "deny" = this.state.activeTab === "allow" ||
    this.state.activeTab === "ask" ||
    this.state.activeTab === "deny"
      ? this.state.activeTab
      : "allow"
  ): ReadonlyArray<PermissionsModalRuleEntry> {
    const q = this.state.searchQuery.trim().toLowerCase()
    return this.state.rules.filter((entry) => {
      if (entry.rule.behavior !== tab) return false
      if (this.state.scopeFilter !== "all" && entry.scope !== this.state.scopeFilter) {
        if (!(this.state.scopeFilter === "cli" && entry.scope === "cli")) {
          return false
        }
      }
      if (q.length > 0) {
        const hay = `${entry.spec} ${entry.rule.toolName} ${entry.rule.pattern ?? ""} ${entry.scope}`.toLowerCase()
        return hay.includes(q)
      }
      return true
    })
  }

  private getActiveListLength(): number {
    if (
      this.state.activeTab === "allow" ||
      this.state.activeTab === "ask" ||
      this.state.activeTab === "deny"
    ) {
      return this.getVisibleRulesForTab(this.state.activeTab).length
    }
    if (this.state.activeTab === "workspace") {
      return this.state.workspaceDirs.length
    }
    return ALL_AGENT_PERMISSION_MODES.length
  }

  private moveSelection(targetIndex: number): void {
    const total = this.getActiveListLength()
    const win = computeResumeWindow(
      total,
      targetIndex,
      this.state.scrollOffset,
      this.state.maxVisibleRows
    )
    this.state = {
      ...this.state,
      selectedIndex: win.selectedIndex,
      scrollOffset: win.scrollOffset,
      notice: undefined
    }
    this.onChange?.()
  }

  private recordMutation(mutation: PermissionsModalMutation): void {
    this.state = {
      ...this.state,
      mutations: [...this.state.mutations, mutation]
    }
    this.onMutation?.(mutation)
  }

  private switchTab(nextTab: PermissionsModalTabId): void {
    const initialIndex =
      nextTab === "mode"
        ? Math.max(0, ALL_AGENT_PERMISSION_MODES.indexOf(this.state.currentMode))
        : 0
    this.state = {
      ...this.state,
      activeTab: nextTab,
      selectedIndex: initialIndex,
      scrollOffset: 0,
      inputMode: { kind: "browse" },
      notice: undefined
    }
    this.onChange?.()
  }

  private close(closedBy: "escape" | "confirm"): ModalKeyResult<PermissionsModalResult> {
    const result: PermissionsModalResult = {
      closedBy,
      mode: this.state.currentMode,
      rules: this.state.rules.map((r) => r.rule),
      additionalDirectories: this.state.workspaceDirs
        .filter((d) => !d.readonly)
        .map((d) => d.path),
      mutations: this.state.mutations
    }
    this.onResolve?.(result)
    return { handled: true, close: true, result }
  }

  private commitRuleForm(form: Extract<PermissionsModalInputMode, { kind: "rule-form" }>): void {
    const source = scopeToRuleSource(form.scope)
    const parsed = parsePermissionRuleSpec(form.specBuffer, form.behavior, source)
    if (!parsed) {
      this.state = {
        ...this.state,
        notice: "Enter a valid rule spec (e.g. bash:git status* or edit)"
      }
      this.onChange?.()
      return
    }

    let persistedPath: string | undefined
    if (form.mode === "add") {
      if (this.persistToDisk && isPersistedScope(form.scope)) {
        const res = persistPermissionRuleToSettings({
          cwd: this.state.cwd,
          homeDir: this.state.homeDir,
          scope: form.scope,
          rule: parsed
        })
        persistedPath = res.filePath
      }
      const nextRules = [...this.state.rules, makeRuleEntry(parsed)]
      this.state = {
        ...this.state,
        rules: nextRules,
        tabs: buildPermissionsTabs(nextRules, this.state.workspaceDirs, this.state.currentMode),
        inputMode: { kind: "browse" },
        notice: `Added ${form.behavior} rule "${formatPermissionRuleSpec(parsed)}" (${form.scope})`
      }
      this.recordMutation({
        kind: "add-rule",
        scope: form.scope,
        rule: parsed,
        ...(persistedPath !== undefined ? { persistedPath } : {})
      })
      this.onChange?.()
      return
    }

    // Edit existing rule
    const prevEntry = this.state.rules.find((r) => r.id === form.targetRuleId)
    if (!prevEntry || prevEntry.readonly) {
      this.state = {
        ...this.state,
        inputMode: { kind: "browse" },
        notice: "Policy-managed rules cannot be modified."
      }
      this.onChange?.()
      return
    }

    if (this.persistToDisk && isPersistedScope(prevEntry.scope)) {
      removePermissionRuleFromSettings({
        cwd: this.state.cwd,
        homeDir: this.state.homeDir,
        scope: prevEntry.scope,
        rule: prevEntry.rule
      })
    }
    if (this.persistToDisk && isPersistedScope(form.scope)) {
      const res = persistPermissionRuleToSettings({
        cwd: this.state.cwd,
        homeDir: this.state.homeDir,
        scope: form.scope,
        rule: parsed
      })
      persistedPath = res.filePath
    }

    const updatedEntry: PermissionsModalRuleEntry = {
      id: prevEntry.id,
      rule: parsed,
      spec: formatPermissionRuleSpec(parsed),
      scope: parsed.source,
      readonly: false
    }
    const nextRules = this.state.rules.map((r) => (r.id === prevEntry.id ? updatedEntry : r))
    this.state = {
      ...this.state,
      rules: nextRules,
      tabs: buildPermissionsTabs(nextRules, this.state.workspaceDirs, this.state.currentMode),
      inputMode: { kind: "browse" },
      notice: `Updated rule to "${updatedEntry.spec}" (${form.scope})`
    }
    this.recordMutation({
      kind: "edit-rule",
      scope: form.scope,
      rule: parsed,
      previousRule: prevEntry.rule,
      ...(persistedPath !== undefined ? { persistedPath } : {})
    })
    this.onChange?.()
  }

  private commitDeleteRule(entry: PermissionsModalRuleEntry): void {
    if (entry.readonly) {
      this.state = {
        ...this.state,
        inputMode: { kind: "browse" },
        notice: "Policy-managed rules cannot be deleted."
      }
      this.onChange?.()
      return
    }
    let persistedPath: string | undefined
    if (this.persistToDisk && isPersistedScope(entry.scope)) {
      const res = removePermissionRuleFromSettings({
        cwd: this.state.cwd,
        homeDir: this.state.homeDir,
        scope: entry.scope,
        rule: entry.rule
      })
      persistedPath = res.filePath
    }
    const nextRules = this.state.rules.filter((r) => r.id !== entry.id)
    const nextSelected = Math.max(0, this.state.selectedIndex - 1)
    this.state = {
      ...this.state,
      rules: nextRules,
      tabs: buildPermissionsTabs(nextRules, this.state.workspaceDirs, this.state.currentMode),
      selectedIndex: nextSelected,
      inputMode: { kind: "browse" },
      notice: `Deleted rule "${entry.spec}"`
    }
    this.recordMutation({
      kind: "delete-rule",
      scope: ruleSourceToUpdateScope(entry.scope),
      rule: entry.rule,
      ...(persistedPath !== undefined ? { persistedPath } : {})
    })
    this.onChange?.()
  }

  private commitAddDir(form: Extract<PermissionsModalInputMode, { kind: "add-dir-form" }>): void {
    const resolved = resolveWorkspaceDirInput(form.pathBuffer, this.state.cwd, this.state.homeDir)
    if (!resolved) {
      this.state = { ...this.state, notice: "Enter a directory path to authorize." }
      this.onChange?.()
      return
    }
    if (this.state.workspaceDirs.some((d) => path.resolve(d.path) === resolved)) {
      this.state = {
        ...this.state,
        inputMode: { kind: "browse" },
        notice: `Directory already authorized: ${resolved}`
      }
      this.onChange?.()
      return
    }
    let persistedPath: string | undefined
    if (this.persistToDisk && isPersistedScope(form.scope)) {
      const res = persistWorkspaceDirectoryToSettings({
        cwd: this.state.cwd,
        homeDir: this.state.homeDir,
        scope: form.scope,
        directory: resolved,
        action: "add"
      })
      persistedPath = res.filePath
    }
    const nextDirs: ReadonlyArray<WorkspaceDirectoryEntry> = [
      ...this.state.workspaceDirs,
      { path: resolved, scope: form.scope }
    ]
    this.state = {
      ...this.state,
      workspaceDirs: nextDirs,
      tabs: buildPermissionsTabs(this.state.rules, nextDirs, this.state.currentMode),
      selectedIndex: nextDirs.length - 1,
      inputMode: { kind: "browse" },
      notice: `Added workspace directory: ${resolved} (${form.scope})`
    }
    this.recordMutation({
      kind: "add-dir",
      scope: form.scope,
      directory: resolved,
      ...(persistedPath !== undefined ? { persistedPath } : {})
    })
    this.onChange?.()
  }

  private commitRemoveDir(entry: WorkspaceDirectoryEntry): void {
    if (entry.readonly) {
      this.state = {
        ...this.state,
        inputMode: { kind: "browse" },
        notice: "Primary workspace directory cannot be removed."
      }
      this.onChange?.()
      return
    }
    let persistedPath: string | undefined
    if (this.persistToDisk && isPersistedScope(entry.scope)) {
      const res = persistWorkspaceDirectoryToSettings({
        cwd: this.state.cwd,
        homeDir: this.state.homeDir,
        scope: entry.scope,
        directory: entry.path,
        action: "remove"
      })
      persistedPath = res.filePath
    }
    const nextDirs = this.state.workspaceDirs.filter((d) => d.path !== entry.path)
    this.state = {
      ...this.state,
      workspaceDirs: nextDirs,
      tabs: buildPermissionsTabs(this.state.rules, nextDirs, this.state.currentMode),
      selectedIndex: Math.max(0, Math.min(this.state.selectedIndex, nextDirs.length - 1)),
      inputMode: { kind: "browse" },
      notice: `Removed workspace directory: ${entry.path}`
    }
    this.recordMutation({
      kind: "remove-dir",
      scope: entry.scope,
      directory: entry.path,
      ...(persistedPath !== undefined ? { persistedPath } : {})
    })
    this.onChange?.()
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<PermissionsModalResult> {
    const name = key.name ?? ""

    if (key.ctrl && name === "c") {
      return this.close("escape")
    }

    // --- 1. Confirm Delete Rule ---
    if (this.state.inputMode.kind === "confirm-delete-rule") {
      if (name === "return" || name === "kpenter" || (!key.ctrl && !key.meta && key.sequence?.toLowerCase() === "y")) {
        this.commitDeleteRule(this.state.inputMode.entry)
        return { handled: true, redraw: true }
      }
      if (name === "escape" || (!key.ctrl && !key.meta && key.sequence?.toLowerCase() === "n")) {
        this.state = { ...this.state, inputMode: { kind: "browse" }, notice: "Delete cancelled" }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // --- 2. Confirm Remove Workspace Dir ---
    if (this.state.inputMode.kind === "confirm-remove-dir") {
      if (name === "return" || name === "kpenter" || (!key.ctrl && !key.meta && key.sequence?.toLowerCase() === "y")) {
        this.commitRemoveDir(this.state.inputMode.entry)
        return { handled: true, redraw: true }
      }
      if (name === "escape" || (!key.ctrl && !key.meta && key.sequence?.toLowerCase() === "n")) {
        this.state = { ...this.state, inputMode: { kind: "browse" }, notice: "Remove cancelled" }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // --- 3. Rule Add/Edit Form ---
    if (this.state.inputMode.kind === "rule-form") {
      const form = this.state.inputMode
      if (name === "escape") {
        this.state = { ...this.state, inputMode: { kind: "browse" }, notice: "Cancelled" }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        this.commitRuleForm(form)
        return { handled: true, redraw: true }
      }
      if (name === "tab" || (key.ctrl && name === "s")) {
        const idx = EDITABLE_PERMISSION_SCOPES.indexOf(form.scope)
        const dir = key.shift ? -1 : 1
        const nextScope =
          EDITABLE_PERMISSION_SCOPES[
            (idx + dir + EDITABLE_PERMISSION_SCOPES.length) % EDITABLE_PERMISSION_SCOPES.length
          ]!
        this.state = {
          ...this.state,
          inputMode: { ...form, scope: nextScope },
          notice: `Rule scope: ${nextScope}`
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "backspace" || name === "delete") {
        this.state = {
          ...this.state,
          inputMode: { ...form, specBuffer: form.specBuffer.slice(0, -1) }
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (key.ctrl && name === "u") {
        this.state = { ...this.state, inputMode: { ...form, specBuffer: "" } }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      const ch = extractKeyChar(key)
      if (ch !== undefined) {
        this.state = {
          ...this.state,
          inputMode: { ...form, specBuffer: form.specBuffer + ch }
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // --- 4. Add Workspace Directory Form ---
    if (this.state.inputMode.kind === "add-dir-form") {
      const form = this.state.inputMode
      if (name === "escape") {
        this.state = { ...this.state, inputMode: { kind: "browse" }, notice: "Cancelled" }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        this.commitAddDir(form)
        return { handled: true, redraw: true }
      }
      if (name === "tab" || (key.ctrl && name === "s")) {
        const idx = EDITABLE_PERMISSION_SCOPES.indexOf(form.scope)
        const dir = key.shift ? -1 : 1
        const nextScope =
          EDITABLE_PERMISSION_SCOPES[
            (idx + dir + EDITABLE_PERMISSION_SCOPES.length) % EDITABLE_PERMISSION_SCOPES.length
          ]!
        this.state = {
          ...this.state,
          inputMode: { ...form, scope: nextScope },
          notice: `Directory scope: ${nextScope}`
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "backspace" || name === "delete") {
        this.state = {
          ...this.state,
          inputMode: { ...form, pathBuffer: form.pathBuffer.slice(0, -1) }
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (key.ctrl && name === "u") {
        this.state = { ...this.state, inputMode: { ...form, pathBuffer: "" } }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      const ch = extractKeyChar(key)
      if (ch !== undefined) {
        this.state = {
          ...this.state,
          inputMode: { ...form, pathBuffer: form.pathBuffer + ch }
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // --- 5. Search Mode ---
    if (this.state.inputMode.kind === "search") {
      if (name === "escape") {
        this.state = {
          ...this.state,
          inputMode: { kind: "browse" },
          searchQuery: "",
          selectedIndex: 0,
          scrollOffset: 0
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        this.state = { ...this.state, inputMode: { kind: "browse" } }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "backspace" || name === "delete") {
        this.state = {
          ...this.state,
          searchQuery: this.state.searchQuery.slice(0, -1),
          selectedIndex: 0,
          scrollOffset: 0
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      const ch = extractKeyChar(key)
      if (ch !== undefined) {
        this.state = {
          ...this.state,
          searchQuery: this.state.searchQuery + ch,
          selectedIndex: 0,
          scrollOffset: 0
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // --- 6. Browse Mode ---
    if (name === "escape") {
      if (this.state.searchQuery.length > 0) {
        this.state = { ...this.state, searchQuery: "", selectedIndex: 0, scrollOffset: 0 }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return this.close("escape")
    }

    // Tab switching
    if (name === "tab" || name === "left" || name === "right") {
      const dir = name === "left" || (name === "tab" && key.shift) ? -1 : 1
      this.switchTab(cycleModalTab(this.state.tabs, this.state.activeTab, dir))
      return { handled: true, redraw: true }
    }
    if (!key.ctrl && !key.meta && key.sequence && "12345".includes(key.sequence)) {
      const map: Record<string, PermissionsModalTabId> = {
        "1": "allow",
        "2": "ask",
        "3": "deny",
        "4": "workspace",
        "5": "mode"
      }
      const tab = map[key.sequence]
      if (tab) {
        this.switchTab(tab)
        return { handled: true, redraw: true }
      }
    }

    // List navigation
    if (name === "down" || (key.ctrl && name === "n") || (!key.ctrl && !key.meta && key.sequence === "j")) {
      this.moveSelection(this.state.selectedIndex + 1)
      return { handled: true, redraw: true }
    }
    if (name === "up" || (key.ctrl && name === "p") || (!key.ctrl && !key.meta && key.sequence === "k")) {
      this.moveSelection(this.state.selectedIndex - 1)
      return { handled: true, redraw: true }
    }
    if (name === "home") {
      this.moveSelection(0)
      return { handled: true, redraw: true }
    }
    if (name === "end") {
      this.moveSelection(Math.max(0, this.getActiveListLength() - 1))
      return { handled: true, redraw: true }
    }

    // Mode tab actions
    if (this.state.activeTab === "mode") {
      if (name === "return" || name === "kpenter" || name === "space") {
        const chosen = ALL_AGENT_PERMISSION_MODES[this.state.selectedIndex]
        if (chosen && chosen !== this.state.currentMode) {
          this.state = {
            ...this.state,
            currentMode: chosen,
            tabs: buildPermissionsTabs(this.state.rules, this.state.workspaceDirs, chosen),
            notice: `Permission mode set to ${chosen}`
          }
          this.recordMutation({ kind: "set-mode", mode: chosen })
          this.onChange?.()
        }
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // Workspace tab actions
    if (this.state.activeTab === "workspace") {
      if (!key.ctrl && !key.meta && (key.sequence === "a" || key.sequence === "+")) {
        this.state = {
          ...this.state,
          inputMode: { kind: "add-dir-form", pathBuffer: "", scope: "localSettings" },
          notice: "Enter directory path (Tab changes scope · Enter adds)"
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (
        name === "delete" ||
        name === "backspace" ||
        (!key.ctrl && !key.meta && (key.sequence === "d" || key.sequence === "x"))
      ) {
        const focused = this.state.workspaceDirs[this.state.selectedIndex]
        if (!focused) return { handled: true, redraw: false }
        if (focused.readonly) {
          this.state = {
            ...this.state,
            notice: "Primary workspace directory cannot be removed."
          }
          this.onChange?.()
          return { handled: true, redraw: true }
        }
        this.state = {
          ...this.state,
          inputMode: { kind: "confirm-remove-dir", entry: focused },
          notice: `Remove directory "${focused.path}"? [y/Enter confirm · n/Esc cancel]`
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // Allow / Ask / Deny rule tabs
    const behavior: PermissionBehavior = this.state.activeTab
    const visibleRules = this.getVisibleRulesForTab(behavior)
    const focused = visibleRules[this.state.selectedIndex]

    if (!key.ctrl && !key.meta && key.sequence === "/") {
      this.state = { ...this.state, inputMode: { kind: "search" }, notice: undefined }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && key.sequence === "s") {
      const idx = PERMISSION_SCOPE_FILTERS.indexOf(this.state.scopeFilter)
      const nextFilter =
        PERMISSION_SCOPE_FILTERS[(idx + 1) % PERMISSION_SCOPE_FILTERS.length]!
      this.state = {
        ...this.state,
        scopeFilter: nextFilter,
        selectedIndex: 0,
        scrollOffset: 0,
        notice: `Scope filter: ${nextFilter}`
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && (key.sequence === "a" || key.sequence === "+")) {
      const defaultScope: PermissionUpdateScope =
        isPersistedScope(this.state.scopeFilter)
          ? this.state.scopeFilter
          : "localSettings"
      this.state = {
        ...this.state,
        inputMode: {
          kind: "rule-form",
          mode: "add",
          behavior,
          specBuffer: "",
          scope: defaultScope
        },
        notice: `Add ${behavior} rule (e.g. bash:git status*) · Tab changes scope`
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (
      (name === "return" || name === "kpenter" || (!key.ctrl && !key.meta && key.sequence === "e")) &&
      focused
    ) {
      if (focused.readonly) {
        this.state = { ...this.state, notice: "Policy-managed rules are read-only." }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      this.state = {
        ...this.state,
        inputMode: {
          kind: "rule-form",
          mode: "edit",
          behavior,
          targetRuleId: focused.id,
          specBuffer: focused.spec,
          scope: ruleSourceToUpdateScope(focused.scope)
        },
        notice: "Edit rule spec · Tab changes scope · Enter saves"
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (
      (name === "delete" ||
        name === "backspace" ||
        (!key.ctrl && !key.meta && (key.sequence === "d" || key.sequence === "x"))) &&
      focused
    ) {
      if (focused.readonly) {
        this.state = { ...this.state, notice: "Policy-managed rules cannot be deleted." }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      this.state = {
        ...this.state,
        inputMode: { kind: "confirm-delete-rule", entry: focused },
        notice: `Delete "${focused.spec}" (${focused.scope})? [y/Enter confirm · n/Esc cancel]`
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    return { handled: true, redraw: false }
  }
}

export function createPermissionsModalDescriptor(
  options: CreatePermissionsModalOptions
): {
  readonly controller: PermissionsModalController
  readonly descriptor: ModalOverlayDescriptor<PermissionsModalState, PermissionsModalResult>
} {
  const controller = new PermissionsModalController(options)
  const descriptor: ModalOverlayDescriptor<PermissionsModalState, PermissionsModalResult> = {
    id: "permissions-modal",
    kind: "permissions",
    title: "Permissions",
    priority: "modal",
    dismissible: true,
    getState: () => controller.getState(),
    handleKey: (key) => controller.handleKey(key),
    onResize: (_cols, rows) => {
      controller.setMaxVisibleRows(Math.max(4, rows - 12))
    }
  }
  return { controller, descriptor }
}

function clearChildren(box: BoxRenderable): void {
  for (const child of [...box.getChildren()]) {
    box.remove(child)
  }
}

export interface RenderPermissionsModalOptions {
  readonly controller: PermissionsModalController
  readonly viewportWidth: number
  readonly viewportHeight: number
}

export function renderPermissionsModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  options: RenderPermissionsModalOptions
): void {
  clearChildren(container)
  const state = options.controller.getState()
  const frame = options.controller.getTabbedFrame()

  container.add(
    new BoxRenderable(renderer, {
      width: "100%",
      height: 1,
      flexShrink: 0,
      border: ["top"],
      borderStyle: "single",
      borderColor: theme.border.subtle
    })
  )

  const tabPieces = frame.tabs.map((tab) => {
    const label = tab.badge ? `${tab.label} (${tab.badge})` : tab.label
    return tab.id === frame.activeTabId
      ? bold(fg(theme.text.accent)(`[ ${label} ]`))
      : fg(theme.text.muted)(` ${label} `)
  })
  container.add(
    new TextRenderable(renderer, {
      content: new StyledText([bold(fg(theme.text.primary)("Permissions  ")), ...tabPieces]),
      width: "100%",
      height: 1,
      flexShrink: 0,
      truncate: true
    })
  )

  const body = new BoxRenderable(renderer, {
    width: "100%",
    flexGrow: 1,
    flexDirection: "column",
    marginTop: 1,
    paddingLeft: 1,
    paddingRight: 1
  })

  if (state.inputMode.kind === "rule-form") {
    const form = state.inputMode
    body.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.accent)(`${form.mode === "add" ? "Add" : "Edit"} ${form.behavior} rule`))}${fg(theme.text.muted)(`  [scope: ${form.scope}]`)}`,
        width: "100%",
        height: 1
      })
    )
    body.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.muted)("Spec: ")}${fg(theme.text.primary)(form.specBuffer)}${fg(theme.text.accent)("▏")}`,
        width: "100%",
        height: 1,
        marginTop: 1
      })
    )
  } else if (state.inputMode.kind === "add-dir-form") {
    const form = state.inputMode
    body.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.accent)("Add Workspace Directory"))}${fg(theme.text.muted)(`  [scope: ${form.scope}]`)}`,
        width: "100%",
        height: 1
      })
    )
    body.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.muted)("Path: ")}${fg(theme.text.primary)(form.pathBuffer)}${fg(theme.text.accent)("▏")}`,
        width: "100%",
        height: 1,
        marginTop: 1
      })
    )
  } else if (state.activeTab === "mode") {
    for (let i = 0; i < ALL_AGENT_PERMISSION_MODES.length; i += 1) {
      const m = ALL_AGENT_PERMISSION_MODES[i]!
      const isSel = i === state.selectedIndex
      const isActive = m === state.currentMode
      const prefix = isSel ? `${PSIONIC_GLYPHS.pointer} ` : isActive ? "* " : "  "
      const isDanger = m === "bypassPermissions"
      const labelColor = isDanger
        ? theme.feedback.error
        : isActive
          ? theme.feedback.success
          : isSel
            ? theme.text.primary
            : theme.text.secondary
      body.add(
        new TextRenderable(renderer, {
          content: t`${fg(isSel ? theme.text.accent : theme.text.muted)(prefix)}${isSel ? bold(fg(labelColor)(formatPermissionModeLabel(m))) : fg(labelColor)(formatPermissionModeLabel(m))}${isActive ? fg(theme.feedback.success)(" [active]") : ""}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
      body.add(
        new TextRenderable(renderer, {
          content: `    ${PERMISSION_MODE_DESCRIPTIONS[m]}`,
          fg: theme.text.muted,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  } else if (state.activeTab === "workspace") {
    const win = computeResumeWindow(
      state.workspaceDirs.length,
      state.selectedIndex,
      state.scrollOffset,
      Math.max(4, options.viewportHeight - 10)
    )
    const end = Math.min(state.workspaceDirs.length, win.scrollOffset + Math.max(4, options.viewportHeight - 10))
    for (let i = win.scrollOffset; i < end; i += 1) {
      const dir = state.workspaceDirs[i]!
      const isSel = i === win.selectedIndex
      const prefix = isSel ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      const tag = dir.readonly ? "[primary · read-only]" : `[${dir.scope}]`
      body.add(
        new TextRenderable(renderer, {
          content: t`${fg(isSel ? theme.text.accent : theme.text.muted)(prefix)}${isSel ? bold(fg(theme.text.primary)(dir.path)) : fg(theme.text.secondary)(dir.path)} ${fg(theme.text.subtle)(tag)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  } else {
    const visibleRules = options.controller.getVisibleRulesForTab(state.activeTab)
    if (visibleRules.length === 0) {
      body.add(
        new TextRenderable(renderer, {
          content: `  No ${state.activeTab} rules configured. Press 'a' to add a rule.`,
          fg: theme.text.muted,
          width: "100%",
          height: 1
        })
      )
    } else {
      const maxRows = Math.max(4, options.viewportHeight - 10)
      const win = computeResumeWindow(
        visibleRules.length,
        state.selectedIndex,
        state.scrollOffset,
        maxRows
      )
      const end = Math.min(visibleRules.length, win.scrollOffset + maxRows)
      for (let i = win.scrollOffset; i < end; i += 1) {
        const entry = visibleRules[i]!
        const isSel = i === win.selectedIndex
        const prefix = isSel ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        const badge = entry.readonly ? "[policy · read-only]" : `[${entry.scope}]`
        body.add(
          new TextRenderable(renderer, {
            content: t`${fg(isSel ? theme.text.accent : theme.text.muted)(prefix)}${isSel ? bold(fg(theme.text.primary)(entry.spec)) : fg(theme.text.secondary)(entry.spec)} ${fg(theme.text.subtle)(badge)}`,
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
        content: `  ${state.notice}`,
        fg: theme.feedback.warning,
        width: "100%",
        height: 1,
        flexShrink: 0,
        truncate: true
      })
    )
  }

  container.add(
    new TextRenderable(renderer, {
      content: `  ${formatModalActionHints(frame.hints)}`,
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      flexShrink: 0,
      marginTop: 1,
      truncate: true
    })
  )
}
