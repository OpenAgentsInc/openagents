/**
 * Pure helpers and Arcade/Darklit sheet views for workspace/worktree selection,
 * confined file browsing, git status, PTY terminal execution, ModelPicker,
 * and focus-preserving '/' + '@file' composer autocomplete.
 */
import { Effect, Queue, Stream } from "effect"
import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import {
  ArcadeArwesButton,
  ArcadeButton,
  CodeBlock,
  Drawer,
  InlinePair,
  RingGlyph,
  Row,
  RowList,
  SciFiFrame,
  Switch,
  WordSwitcher
} from "@openagentsinc/ui"
import { ModelPicker, type ModelPickerOption } from "@openagentsinc/ui/ai"
import type { PairedHostSummary } from "./bridge.ts"

export type MobileThreadPanel = "config" | "files" | "git" | "terminal"
export type MobileReasoningEffort = "low" | "medium" | "high"
export type MobileUiPermissionMode = "allow-all" | "auto-edit" | "plan" | "ask"
export type MobileWirePermissionMode = "bypassPermissions" | "acceptEdits" | "plan" | "ask"
export const DEFAULT_MOBILE_PERMISSION_MODE: MobileUiPermissionMode = "allow-all"

export interface MobileWorkspaceSummary {
  readonly path: string
  readonly name: string
  readonly branch?: string | undefined
  readonly isWorktree: boolean
  readonly updatedAt: string
}

export interface MobileFsItem {
  readonly name: string
  readonly path: string
  readonly kind: "file" | "dir"
  readonly size?: number | undefined
}

export interface MobileFileReadPreview {
  readonly path: string
  readonly content: string
  readonly byteLength: number
  readonly totalBytes: number
  readonly truncated: boolean
}

export interface MobileGitStatusItem {
  readonly path: string
  readonly indexStatus: string
  readonly worktreeStatus: string
}

export interface MobileGitStatusView {
  readonly isRepo: boolean
  readonly branch: string
  readonly ahead: number
  readonly behind: number
  readonly entries: ReadonlyArray<MobileGitStatusItem>
}

export interface ComposerAutocompleteItem {
  readonly kind: "slash" | "file"
  readonly value: string
  readonly label: string
  readonly muted: string
}

export interface ComposerTriggerToken {
  readonly kind: "slash" | "file"
  readonly query: string
  readonly replaceStart: number
  readonly replaceEnd: number
}

export const DEFAULT_MOBILE_MODEL_ID = "google/gemini-4-carbon"
export const PSIONIC_ZERATUL_MODEL_ID = "psionic/zeratul"
export const OPENAGENTS_PQ4A_CLOUD_MODEL_ID = "openagents/pq4a"
export const OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID = "openagents/pq4a-confidential"

export function isLocalOrZeratulModel(modelId: string | undefined): boolean {
  const lower = (modelId ?? "").trim().toLowerCase()
  if (lower.startsWith("openagents/") || lower.startsWith("confidential/")) {
    return false
  }
  return (
    lower === PSIONIC_ZERATUL_MODEL_ID ||
    lower === "zeratul" ||
    lower === "agent/zeratul" ||
    lower.startsWith("local/") ||
    lower.startsWith("psionic/") ||
    lower === "pq4a" ||
    lower === "pq4a-local"
  )
}

const LOCAL_MODEL_FAILURE_MARKERS: ReadonlyArray<string> = [
  "local metal gpu busy",
  "heavy metal lock",
  "psionic-metal-heavy.lock",
  "no local psionic model",
  "gpu queue wedged",
  "failed to launch",
  "insufficient gpu vram",
  "cuda_error_out_of_memory",
  "out of memory",
  "econnrefused",
  "connection refused",
  "127.0.0.1:8093",
  "localhost:8093",
  "fetch failed",
  "timed out",
  "timeout",
  "local psionic server",
  "psionic-qwen4-serve"
]

export function shouldFallbackLocalToCloudPq4a(
  requestedModel: string | undefined,
  status: number,
  detail: string | undefined
): boolean {
  const trimmedModel = (requestedModel ?? "").trim()
  if (trimmedModel.length > 0 && !isLocalOrZeratulModel(trimmedModel)) {
    return false
  }
  if (status === 401 || status === 403 || status === 409) {
    return false
  }
  const lower = (detail ?? "").trim().toLowerCase()
  if (
    lower.includes("unauthorized") ||
    lower.includes("invalid bearer") ||
    lower.includes("already exists") ||
    lower.includes("servershuttingdown")
  ) {
    return false
  }
  if (status === 400 || status === 408 || status === 429 || status >= 500 || status === 0) {
    if (lower.length === 0) {
      return status >= 500 || status === 408 || status === 0
    }
    if (LOCAL_MODEL_FAILURE_MARKERS.some((m) => lower.includes(m))) {
      return true
    }
    if (status === 502 || status === 503 || status === 504) {
      return true
    }
  }
  return false
}

export function buildCloudPq4aFallbackBody(
  originalBody: Readonly<Record<string, unknown>>,
  requestedModel?: string | undefined
): Record<string, unknown> {
  const lower = (requestedModel ?? String(originalBody["model"] ?? "")).trim().toLowerCase()
  const isZeratul =
    lower.length === 0 ||
    lower === PSIONIC_ZERATUL_MODEL_ID ||
    lower === "zeratul" ||
    lower === "agent/zeratul"
  return {
    ...originalBody,
    model: OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID,
    provider: "openagents",
    ...(isZeratul ? { executionStrategy: "zeratul-crafted" } : {})
  }
}

export const MOBILE_SLASH_COMMANDS: ReadonlyArray<{
  readonly command: string
  readonly summary: string
}> = [
  { command: "/zeratul", summary: "Switch thread to Zeratul" },
  { command: "/compact", summary: "Summarize context" },
  { command: "/clear", summary: "Reset conversation" },
  { command: "/diff", summary: "Open changes" },
  { command: "/rewind", summary: "Undo last turn" },
  { command: "/files", summary: "Browse files" },
  { command: "/git", summary: "Git status" },
  { command: "/terminal", summary: "Run command" }
]

const CANONICAL_MODEL_CATALOG: ReadonlyArray<ModelPickerOption> = [
  {
    id: PSIONIC_ZERATUL_MODEL_ID,
    name: "Zeratul",
    shortLabel: "Zeratul",
    providerId: "psionic-local",
    providerName: "Local · PQ4A + Zealot",
    local: true,
    supportsReasoning: true,
    supportsImages: true,
    supportsTools: true,
    ready: true,
    supported: true
  },
  {
    id: OPENAGENTS_PQ4A_CLOUD_MODEL_ID,
    name: "PQ4A Cloud",
    shortLabel: "PQ4A Cloud",
    providerId: "openagents",
    providerName: "OpenAgents Cloud · TPU",
    local: false,
    supportsReasoning: true,
    supportsImages: false,
    supportsTools: true,
    ready: true,
    supported: true
  },
  {
    id: "openagents/pq4a-confidential",
    name: "PQ4A Confidential",
    shortLabel: "PQ4A TEE",
    providerId: "openagents",
    providerName: "Confidential Cloud",
    local: false,
    supportsReasoning: true,
    supportsImages: false,
    supportsTools: true,
    ready: true,
    supported: true
  },
  {
    id: "google/gemini-4-carbon",
    name: "Gemini 4 Carbon",
    providerId: "google",
    providerName: "OpenAgents Cloud",
    supportsReasoning: true,
    supportsImages: true,
    supportsTools: true,
    ready: true,
    supported: true
  },
  {
    id: "google/gemini-4-neon",
    name: "Gemini 4 Neon",
    providerId: "google",
    providerName: "OpenAgents Cloud",
    supportsReasoning: true,
    supportsImages: true,
    supportsTools: true,
    ready: true,
    supported: true
  },
  {
    id: "google/gemini-helium",
    name: "Gemini Helium",
    providerId: "google",
    providerName: "OpenAgents Cloud",
    supportsReasoning: true,
    supportsImages: true,
    supportsTools: true,
    ready: true,
    supported: true
  },
  {
    id: "local/pq4a",
    name: "PQ4A",
    shortLabel: "PQ4A",
    providerId: "psionic-pq4a",
    providerName: "Local",
    local: true,
    supportsReasoning: true,
    supportsImages: true,
    supportsTools: true,
    ready: true,
    supported: true
  }
]

export function buildMobileModelOptions(
  daemonModels: ReadonlyArray<string>,
  selectedModel: string
): ReadonlyArray<ModelPickerOption> {
  const byId = new Map<string, ModelPickerOption>()
  for (const item of CANONICAL_MODEL_CATALOG) {
    byId.set(item.id, item)
  }
  const extras = [...daemonModels, selectedModel]
  for (const rawId of extras) {
    const trimmed = rawId.trim()
    if (!trimmed) continue
    const lowerTrimmed = trimmed.toLowerCase()
    const id =
      lowerTrimmed === "zeratul" ||
      lowerTrimmed === "agent/zeratul" ||
      lowerTrimmed === PSIONIC_ZERATUL_MODEL_ID
        ? PSIONIC_ZERATUL_MODEL_ID
        : lowerTrimmed === "pq4a-confidential" || lowerTrimmed === "confidential/pq4a"
          ? "openagents/pq4a-confidential"
          : lowerTrimmed === "psionic/qwen4-35b-a3b" || lowerTrimmed === "qwen4-35b-a3b"
            ? "local/pq4a"
            : trimmed
    if (byId.has(id)) continue
    const lowerId = id.toLowerCase()
    const isCloudNamespace =
      lowerId.startsWith("openagents/") || lowerId.startsWith("confidential/")
    const slashIdx = id.indexOf("/")
    const rawShortName = slashIdx >= 0 ? id.slice(slashIdx + 1) : id
    const isPq4aAlias =
      rawShortName.toLowerCase().includes("qwen4") ||
      rawShortName.toLowerCase().includes("pq4a")
    const shortName = isPq4aAlias
      ? lowerId.includes("confidential")
        ? "PQ4A Confidential"
        : "PQ4A"
      : rawShortName
    const local =
      !isCloudNamespace &&
      (id.startsWith("local/") || id.startsWith("psionic/") || isPq4aAlias)
    byId.set(id, {
      id,
      name: shortName,
      ...(isPq4aAlias ? { shortLabel: lowerId.includes("confidential") ? "PQ4A TEE" : "PQ4A" } : {}),
      local,
      supportsReasoning: true,
      supportsTools: true,
      ready: true,
      supported: true
    })
  }
  return [...byId.values()]
}

export function uiPermissionToWire(
  mode: MobileUiPermissionMode
): MobileWirePermissionMode {
  switch (mode) {
    case "allow-all":
      return "bypassPermissions"
    case "auto-edit":
      return "acceptEdits"
    case "plan":
      return "plan"
    case "ask":
      return "ask"
  }
}

export function wirePermissionToUi(raw: string | undefined): MobileUiPermissionMode {
  const normalized = (raw ?? "bypassPermissions").trim().toLowerCase()
  if (
    normalized === "acceptedits" ||
    normalized === "accept-edits" ||
    normalized === "accept_edits" ||
    normalized === "auto-edit" ||
    normalized === "auto"
  ) {
    return "auto-edit"
  }
  if (normalized === "plan") {
    return "plan"
  }
  if (normalized === "ask" || normalized === "manual") {
    return "ask"
  }
  // Default (including undefined, "", "bypassPermissions", "allow-all", "default", "dontAsk")
  // is ALWAYS allow-all so mobile never prompts for bash/tool permissions out of the box.
  return "allow-all"
}

export function normalizeReasoningEffort(raw: string | undefined): MobileReasoningEffort {
  const lower = (raw ?? "medium").trim().toLowerCase()
  if (lower === "low" || lower === "minimal") return "low"
  if (lower === "high" || lower === "max" || lower === "xhigh") return "high"
  return "medium"
}

export function extractComposerTrigger(
  text: string,
  cursorOffset: number
): ComposerTriggerToken | undefined {
  const clampedCursor = Math.max(0, Math.min(text.length, cursorOffset))
  const prefix = text.slice(0, clampedCursor)

  if (prefix.startsWith("/") && !/\s/.test(prefix)) {
    let end = clampedCursor
    while (end < text.length && !/\s/.test(text[end] ?? "")) {
      end += 1
    }
    return {
      kind: "slash",
      query: prefix.slice(1),
      replaceStart: 0,
      replaceEnd: end
    }
  }

  let atIdx = -1
  for (let i = clampedCursor - 1; i >= 0; i -= 1) {
    const ch = prefix[i] ?? ""
    if (/\s/.test(ch)) break
    if (ch === "@") {
      const prevCh = i > 0 ? (prefix[i - 1] ?? "") : " "
      if (i === 0 || /\s/.test(prevCh)) {
        atIdx = i
      }
      break
    }
  }
  if (atIdx >= 0) {
    let end = clampedCursor
    while (end < text.length && !/\s/.test(text[end] ?? "")) {
      end += 1
    }
    return {
      kind: "file",
      query: prefix.slice(atIdx + 1),
      replaceStart: atIdx,
      replaceEnd: end
    }
  }

  return undefined
}

export function applyAutocompleteToTextareaSync(
  textarea: HTMLTextAreaElement,
  item: ComposerAutocompleteItem
): void {
  const tokenText = item.kind === "slash" ? `${item.value} ` : `@${item.value} `
  if (textarea.value.endsWith(tokenText)) {
    textarea.focus()
    return
  }
  const caret =
    typeof textarea.selectionStart === "number" ? textarea.selectionStart : textarea.value.length
  const trigger = extractComposerTrigger(textarea.value, caret)
  if (trigger) {
    const before = textarea.value.slice(0, trigger.replaceStart)
    const after = textarea.value.slice(trigger.replaceEnd).replace(/^ /, "")
    textarea.value = `${before}${tokenText}${after}`
    const nextPos = before.length + tokenText.length
    textarea.focus()
    try {
      textarea.setSelectionRange(nextPos, nextPos)
    } catch {
      // Ignore synthetic environments without selection range support
    }
    return
  }
  const sep = textarea.value.length > 0 && !textarea.value.endsWith(" ") ? " " : ""
  textarea.value = `${textarea.value}${sep}${tokenText}`
  const endPos = textarea.value.length
  textarea.focus()
  try {
    textarea.setSelectionRange(endPos, endPos)
  } catch {
    // Ignore
  }
}

export function insertFileMentionIntoComposerSync(relPath: string): void {
  if (typeof document === "undefined") return
  const ta = document.getElementById("pm-composer-input") as HTMLTextAreaElement | null
  if (!ta) return
  const mention = `@${relPath} `
  const prefix = ta.value.length > 0 && !ta.value.endsWith(" ") ? `${ta.value} ` : ta.value
  ta.value = `${prefix}${mention}`
  ta.focus()
  try {
    ta.setSelectionRange(ta.value.length, ta.value.length)
  } catch {
    // Ignore
  }
}

export function inferCodeLanguageFromPath(filePath: string): string {
  const dotIdx = filePath.lastIndexOf(".")
  const ext = dotIdx >= 0 ? filePath.slice(dotIdx + 1).toLowerCase() : ""
  switch (ext) {
    case "ts":
    case "tsx":
      return "ts"
    case "js":
    case "mjs":
    case "cjs":
      return "js"
    case "json":
      return "json"
    case "md":
      return "markdown"
    case "css":
      return "css"
    case "swift":
      return "swift"
    case "kt":
      return "kotlin"
    case "c":
    case "h":
      return "c"
    case "sh":
      return "sh"
    case "sql":
      return "sql"
    default:
      return "txt"
  }
}

export function formatCompactBytes(size: number | undefined): string {
  if (size === undefined || size < 0) return "File"
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

export function formatGitStatusMuted(indexStatus: string, worktreeStatus: string): string {
  if (indexStatus === "?" || worktreeStatus === "?") return "Untracked"
  if (indexStatus !== "." && worktreeStatus !== ".") return "Staged + modified"
  if (indexStatus === "A") return "Added"
  if (indexStatus === "D" || worktreeStatus === "D") return "Deleted"
  if (indexStatus !== ".") return "Staged"
  return "Modified"
}

export function parentRelativeDir(relPath: string): string {
  const trimmed = relPath.replace(/\/+$/, "")
  const idx = trimmed.lastIndexOf("/")
  return idx > 0 ? trimmed.slice(0, idx) : ""
}

const renderSheetActionBtn = <Msg>(
  h: Html.H<Msg>,
  opts: {
    readonly primary?: boolean | undefined
    readonly block?: boolean | undefined
    readonly key?: string | undefined
    readonly size?: "xs" | "sm" | "md" | undefined
    readonly loading?: boolean | undefined
    readonly selected?: boolean | undefined
    readonly disabled?: boolean | undefined
    readonly onClick?: Msg | undefined
    readonly ariaLabel?: string | undefined
    readonly testId?: string | undefined
    readonly attrs?: Readonly<Record<string, string>> | undefined
    readonly label: string
  }
) =>
  opts.primary
    ? ArcadeArwesButton(h, {
        key: opts.key,
        size: opts.size === "xs" || opts.size === "sm" ? "sm" : opts.size,
        block: opts.block,
        loading: opts.loading,
        disabled: opts.disabled,
        onClick: opts.onClick,
        ariaLabel: opts.ariaLabel,
        testId: opts.testId,
        internalSquareSize: opts.size === "sm" || opts.size === "xs" ? 8 : 10,
        attrs: { "data-variant": "solid", ...(opts.attrs ?? {}) },
        label: opts.label
      })
    : ArcadeButton(h, {
        key: opts.key,
        preset: "hud",
        size: opts.size,
        block: opts.block,
        loading: opts.loading,
        selected: opts.selected,
        disabled: opts.disabled,
        onClick: opts.onClick,
        ariaLabel: opts.ariaLabel,
        testId: opts.testId,
        attrs: { "data-variant": "ghost", ...(opts.attrs ?? {}) },
        text: opts.label
      })

export interface NewThreadDraftAttachment {
  readonly id: string
  readonly name: string
  readonly kind?: string | undefined
}

export interface RenderNewThreadDrawerOptions<Msg> {
  readonly open: boolean
  readonly loading: boolean
  readonly creating: boolean
  readonly hosts: ReadonlyArray<PairedHostSummary>
  readonly selectedHostId: string
  readonly workspaces: ReadonlyArray<MobileWorkspaceSummary>
  readonly selectedWorkspacePath: string
  readonly workspaceFilter?: string | undefined
  readonly useWorktree: boolean
  readonly baseBranch?: string | undefined
  readonly availableBranches?: ReadonlyArray<string> | undefined
  readonly branchesLoading?: boolean | undefined
  readonly onSelectBaseBranch?: ((branch: string) => Msg) | undefined
  readonly draftPrompt?: string | undefined
  readonly onChangeDraftPrompt?: ((value: string) => Msg) | undefined
  readonly draftAttachments?: ReadonlyArray<NewThreadDraftAttachment> | undefined
  readonly onAddDraftAttachment?: Msg | undefined
  readonly onRemoveDraftAttachment?: ((id: string) => Msg) | undefined
  readonly selectedModel: string
  readonly modelOptions: ReadonlyArray<ModelPickerOption>
  readonly favoriteModels: ReadonlyArray<string>
  readonly recentModels: ReadonlyArray<string>
  readonly modelPickerOpen: boolean
  readonly onClose: Msg
  readonly onSelectHost: (hostId: string) => Msg
  readonly onSelectWorkspace: (workspacePath: string) => Msg
  readonly onWorkspaceFilterChange?: ((query: string) => Msg) | undefined
  readonly onToggleWorktree: (checked: boolean) => Msg
  readonly onOpenModelPicker: Msg
  readonly onCloseModelPicker: Msg
  readonly onSelectModel: (modelId: string) => Msg
  readonly onToggleFavoriteModel: (modelId: string) => Msg
  readonly onStartThread: Msg
}

export function filterMobileWorkspaces(
  workspaces: ReadonlyArray<MobileWorkspaceSummary>,
  rawQuery: string | undefined
): ReadonlyArray<{ readonly workspace: MobileWorkspaceSummary; readonly originalIndex: number }> {
  const query = (rawQuery ?? "").trim().toLowerCase()
  const indexed = workspaces.map((workspace, originalIndex) => ({ workspace, originalIndex }))
  if (!query) return indexed
  return indexed.filter(({ workspace }) => {
    const haystack = `${workspace.name} ${workspace.branch ?? ""} ${workspace.path}`.toLowerCase()
    return haystack.includes(query)
  })
}

export const renderNewThreadDrawer = <Msg>(
  h: Html.H<Msg>,
  opts: RenderNewThreadDrawerOptions<Msg>
) => {
  const activeHost =
    opts.hosts.find((item) => item.hostId === opts.selectedHostId) ?? opts.hosts[0]
  const workspaceFilter = opts.workspaceFilter ?? ""
  const filteredWorkspaces = filterMobileWorkspaces(opts.workspaces, workspaceFilter)
  const showWorkspaceFilter =
    opts.onWorkspaceFilterChange !== undefined &&
    (opts.workspaces.length >= 6 || workspaceFilter.length > 0)

  return Drawer(h, {
    key: "mobile-new-thread-drawer",
    open: opts.open,
    onClose: opts.onClose,
    title: "New thread",
    swipeDirection: "down",
    className: "pm-diff-drawer pm-new-thread-drawer",
    testId: "new-thread-drawer",
    children: h.div.class("pm-new-thread-shell").children(
      h.div.class("pm-new-thread-body").children(
        opts.hosts.length > 1
          ? h.div
              .class("pm-actions-row")
              .attrs({ "data-testid": "new-thread-host-switcher" })
              .children(
                ...opts.hosts.map((host) =>
                  renderSheetActionBtn(h, {
                    key: `nt-host-${host.hostId}`,
                    size: "xs",
                    selected: host.hostId === activeHost?.hostId,
                    onClick: opts.onSelectHost(host.hostId),
                    label: host.displayName.split(" ").slice(0, 2).join(" ")
                  })
                )
              )
          : activeHost
            ? InlinePair(h, {
                primary: "Host",
                muted: activeHost.displayName
              })
            : null,
        h.div.class("pm-sheet-row-between").children(
          InlinePair(h, { primary: "Model", muted: "" }),
          ModelPicker(h, {
            key: "new-thread-model-picker",
            props: {
              open: opts.open && opts.modelPickerOpen,
              selectedModel: opts.selectedModel,
              models: [...opts.modelOptions],
              favoriteModels: [...opts.favoriteModels],
              recentModels: [...opts.recentModels],
              testId: "new-thread-model-trigger"
            },
            onEmit: {
              RequestedOpen: () => opts.onOpenModelPicker,
              RequestedClose: () => opts.onCloseModelPicker,
              SelectedModel: ({ modelId }) => opts.onSelectModel(modelId),
              ToggledFavorite: ({ modelId }) => opts.onToggleFavoriteModel(modelId),
              RequestedManage: () => opts.onCloseModelPicker,
              RequestedDownloadLocal: () => undefined
            }
          })
        ),
        Switch(h, {
          checked: opts.useWorktree,
          label: "New worktree",
          testId: "new-thread-worktree-switch",
          onCheckedChange: opts.onToggleWorktree
        }),
        opts.useWorktree && (opts.branchesLoading || (opts.availableBranches && opts.availableBranches.length > 0))
          ? h.div
              .class("pm-sheet-section")
              .attrs({ "data-testid": "new-thread-base-branch-picker" })
              .children(
                InlinePair(h, {
                  primary: "Base branch",
                  muted: opts.baseBranch || opts.availableBranches?.[0] || "main"
                }),
                opts.branchesLoading && (!opts.availableBranches || opts.availableBranches.length === 0)
                  ? h.div.class("pm-status-line").children(
                      RingGlyph(h, { state: "working", size: 10, decorative: true }),
                      h.span("Loading")
                    )
                  : h.div.class("pm-actions-row").children(
                      ...(opts.availableBranches ?? []).slice(0, 6).map((branch) => {
                        const activeBranch = opts.baseBranch || opts.availableBranches?.[0]
                        return renderSheetActionBtn(h, {
                          key: `nt-branch-${branch}`,
                          size: "xs",
                          selected: branch === activeBranch,
                          onClick: opts.onSelectBaseBranch ? opts.onSelectBaseBranch(branch) : undefined,
                          testId: `new-thread-branch-${branch}`,
                          label: branch
                        })
                      })
                    )
              )
          : null,
        opts.onChangeDraftPrompt
          ? h.div
              .class("pm-sheet-section")
              .attrs({ "data-testid": "new-thread-draft-composer" })
              .children(
                opts.draftAttachments && opts.draftAttachments.length > 0
                  ? h.div
                      .class("pm-actions-row")
                      .attrs({ "data-testid": "new-thread-attachments" })
                      .children(
                        ...opts.draftAttachments.map((att) =>
                          renderSheetActionBtn(h, {
                            key: `nt-att-${att.id}`,
                            size: "xs",
                            onClick: opts.onRemoveDraftAttachment
                              ? opts.onRemoveDraftAttachment(att.id)
                              : undefined,
                            testId: `new-thread-att-remove-${att.id}`,
                            ariaLabel: `Remove ${att.name}`,
                            label: `${att.name} ×`
                          })
                        )
                      )
                  : null,
                h.textarea
                  .class("pm-pair-input")
                  .attrs({
                    id: "pm-new-thread-draft-input",
                    rows: "3",
                    value: opts.draftPrompt ?? "",
                    placeholder: "First prompt",
                    "aria-label": "First prompt",
                    "data-testid": "new-thread-draft-prompt"
                  })
                  .on("input", (ev) => opts.onChangeDraftPrompt!(ev.value)),
                opts.onAddDraftAttachment
                  ? h.div.class("pm-actions-row").children(
                      renderSheetActionBtn(h, {
                        size: "xs",
                        onClick: opts.onAddDraftAttachment,
                        testId: "new-thread-add-attachment-btn",
                        label: "Attach"
                      })
                    )
                  : null
              )
          : null,
        opts.loading && opts.workspaces.length === 0
          ? h.div.class("pm-status-line").children(
              RingGlyph(h, { state: "working", size: 10, decorative: true }),
              h.span("Loading")
            )
          : opts.workspaces.length > 0
            ? h.div.class("pm-new-thread-workspaces-block").children(
                showWorkspaceFilter
                  ? h.input
                      .id("pm-new-thread-workspace-filter")
                      .class("pm-pair-input pm-workspace-filter-input")
                      .attrs({
                        type: "search",
                        value: workspaceFilter,
                        placeholder: `Filter ${opts.workspaces.length} workspaces`,
                        "aria-label": "Filter workspaces",
                        "data-testid": "new-thread-workspace-filter",
                        autocapitalize: "none",
                        autocorrect: "off",
                        spellcheck: "false"
                      })
                      .on("input", ({ value }) => opts.onWorkspaceFilterChange!(value))
                  : null,
                h.div.class("pm-hud-bay pm-workspace-list-bay").children(
                  SciFiFrame(h, { variant: "corners", strokeWidth: 1, cornerLength: 10 }),
                  h.div
                    .class("pm-workspace-list-scroll")
                    .attrs({ "data-testid": "new-thread-workspaces-scroll" })
                    .children(
                      filteredWorkspaces.length === 0
                        ? h.div
                            .class("pm-status-line pm-workspace-empty")
                            .attrs({ "data-testid": "new-thread-workspaces-empty" })
                            .children(
                              RingGlyph(h, { state: "idle", size: 10, decorative: true }),
                              h.span("No matching workspaces")
                            )
                        : RowList(h, {
                            label: "Workspaces",
                            dividers: true,
                            testId: "new-thread-workspaces-list",
                            children: filteredWorkspaces.map(({ workspace: ws, originalIndex }) => {
                              const isSelected = ws.path === opts.selectedWorkspacePath
                              return Row(h, {
                                key: `ws-${originalIndex}-${ws.path}`,
                                size: "settings",
                                selected: isSelected,
                                ring: {
                                  state: isSelected ? "semantic" : "idle",
                                  tone: isSelected ? "ok" : undefined,
                                  size: 10
                                },
                                pair: {
                                  primary: ws.name,
                                  muted: ws.branch ?? (ws.isWorktree ? "Worktree" : "Folder")
                                },
                                onSelect: opts.onSelectWorkspace(ws.path),
                                mainTestId: `select-workspace-${originalIndex}`
                              })
                            })
                          })
                    )
                )
              )
            : null
      ),
      h.div
        .class("pm-new-thread-footer")
        .attrs({ "data-testid": "new-thread-footer" })
        .children(
          renderSheetActionBtn(h, {
            primary: !opts.modelPickerOpen,
            block: true,
            loading: opts.creating,
            onClick: opts.onStartThread,
            testId: "confirm-new-thread-btn",
            label: "Start thread"
          })
        )
    )
  })
}

export interface RenderThreadControlsDrawerOptions<Msg> {
  readonly open: boolean
  readonly panel: MobileThreadPanel
  readonly selectedModel: string
  readonly modelOptions: ReadonlyArray<ModelPickerOption>
  readonly favoriteModels: ReadonlyArray<string>
  readonly recentModels: ReadonlyArray<string>
  readonly modelPickerOpen: boolean
  readonly reasoningEffort: MobileReasoningEffort
  readonly permissionMode: MobileUiPermissionMode
  readonly fsPath: string
  readonly fsLoading: boolean
  readonly fsEntries: ReadonlyArray<MobileFsItem>
  readonly activeFileRead: MobileFileReadPreview | undefined
  readonly gitLoading: boolean
  readonly gitStatus: MobileGitStatusView | undefined
  readonly ptyRunning: boolean
  readonly ptyOutput: string
  readonly ptyExitCode: number | undefined
  readonly onClose: Msg
  readonly onSelectPanel: (panel: MobileThreadPanel) => Msg
  readonly onOpenModelPicker: Msg
  readonly onCloseModelPicker: Msg
  readonly onSelectModel: (modelId: string) => Msg
  readonly onToggleFavoriteModel: (modelId: string) => Msg
  readonly onSelectEffort: (effort: MobileReasoningEffort) => Msg
  readonly onSelectPermissionMode: (mode: MobileUiPermissionMode) => Msg
  readonly onBrowseFsDir: (relPath: string) => Msg
  readonly onReadFsFile: (relPath: string) => Msg
  readonly onCloseFilePreview: Msg
  readonly onMentionFile: (relPath: string) => Msg
  readonly onRefreshGit: Msg
  readonly onOpenGitFileDiff: (relPath: string) => Msg
  readonly onRunPtyCommand: Msg
}

export const renderThreadControlsDrawer = <Msg>(
  h: Html.H<Msg>,
  opts: RenderThreadControlsDrawerOptions<Msg>
) =>
  Drawer(h, {
    key: "mobile-thread-controls-drawer",
    open: opts.open,
    onClose: opts.onClose,
    title: "Thread",
    swipeDirection: "down",
    className: "pm-diff-drawer",
    testId: "thread-controls-drawer",
    children: h.div.class("pm-diff-drawer-stack").children(
      h.div
        .class("pm-actions-row")
        .attrs({ role: "tablist", "aria-label": "Panel", "data-testid": "thread-panel-switcher" })
        .children(
          ...(
            [
              { value: "config", label: "Config" },
              { value: "files", label: "Files" },
              { value: "git", label: "Git" },
              { value: "terminal", label: "Terminal" }
            ] as const
          ).map((tab) =>
            renderSheetActionBtn(h, {
              key: `panel-tab-${tab.value}`,
              size: "xs",
              selected: opts.panel === tab.value,
              onClick: opts.onSelectPanel(tab.value),
              testId: `thread-panel-tab-${tab.value}`,
              attrs: {
                role: "tab",
                "aria-selected": opts.panel === tab.value ? "true" : "false"
              },
              label: tab.label
            })
          )
        ),
      opts.panel === "config"
        ? h.div.class("pm-sheet-section").children(
            h.div.class("pm-sheet-row-between").children(
              InlinePair(h, { primary: "Model", muted: "" }),
              ModelPicker(h, {
                key: "thread-config-model-picker",
                props: {
                  open: opts.open && opts.modelPickerOpen,
                  selectedModel: opts.selectedModel,
                  models: [...opts.modelOptions],
                  favoriteModels: [...opts.favoriteModels],
                  recentModels: [...opts.recentModels],
                  testId: "thread-model-trigger"
                },
                onEmit: {
                  RequestedOpen: () => opts.onOpenModelPicker,
                  RequestedClose: () => opts.onCloseModelPicker,
                  SelectedModel: ({ modelId }) => opts.onSelectModel(modelId),
                  ToggledFavorite: ({ modelId }) => opts.onToggleFavoriteModel(modelId),
                  RequestedManage: () => opts.onCloseModelPicker,
                  RequestedDownloadLocal: () => undefined
                }
              })
            ),
            h.div.class("pm-sheet-row-between").children(
              InlinePair(h, { primary: "Effort", muted: "" }),
              WordSwitcher(h, {
                key: "thread-effort-switcher",
                label: "Reasoning effort",
                words: [
                  { value: "low", word: "Low" },
                  { value: "medium", word: "Medium" },
                  { value: "high", word: "High" }
                ],
                value: opts.reasoningEffort,
                onSelect: opts.onSelectEffort,
                testId: "thread-effort-switcher"
              })
            ),
            h.div.class("pm-sheet-row-between").children(
              InlinePair(h, { primary: "Mode", muted: "" }),
              WordSwitcher(h, {
                key: "thread-permission-switcher",
                label: "Permission mode",
                words: [
                  { value: "allow-all", word: "Full" },
                  { value: "auto-edit", word: "Auto-edit" },
                  { value: "plan", word: "Plan" }
                ],
                value: opts.permissionMode,
                onSelect: opts.onSelectPermissionMode,
                testId: "thread-permission-switcher"
              })
            )
          )
        : opts.panel === "files"
          ? opts.activeFileRead
            ? h.div.class("pm-sheet-section").children(
                h.div.class("pm-sheet-row-between").children(
                  InlinePair(h, {
                    primary: opts.activeFileRead.path.split("/").pop() ?? opts.activeFileRead.path,
                    muted: formatCompactBytes(opts.activeFileRead.totalBytes)
                  }),
                  h.div.class("pm-actions-row").children(
                    renderSheetActionBtn(h, {
                      size: "xs",
                      onClick: opts.onMentionFile(opts.activeFileRead.path),
                      testId: "fs-mention-file-btn",
                      label: "Mention"
                    }),
                    renderSheetActionBtn(h, {
                      size: "xs",
                      onClick: opts.onCloseFilePreview,
                      testId: "fs-back-btn",
                      label: "Back"
                    })
                  )
                ),
                CodeBlock(h, {
                  language: inferCodeLanguageFromPath(opts.activeFileRead.path),
                  code: opts.activeFileRead.content,
                  showCopyButton: true,
                  className: "pm-code pm-file-code"
                })
              )
            : h.div.class("pm-sheet-section").children(
                h.div.class("pm-sheet-row-between").children(
                  InlinePair(h, {
                    primary: "Directory",
                    muted: opts.fsPath.length > 0 ? opts.fsPath : "/"
                  }),
                  opts.fsPath.length > 0
                    ? renderSheetActionBtn(h, {
                        size: "xs",
                        onClick: opts.onBrowseFsDir(parentRelativeDir(opts.fsPath)),
                        testId: "fs-up-btn",
                        label: "Up"
                      })
                    : null
                ),
                opts.fsLoading && opts.fsEntries.length === 0
                  ? h.div.class("pm-status-line").children(
                      RingGlyph(h, { state: "working", size: 10, decorative: true }),
                      h.span("Loading")
                    )
                  : opts.fsEntries.length === 0
                    ? h.div.class("pm-status-line").children(
                        RingGlyph(h, { state: "idle", size: 10, decorative: true }),
                        h.span("Empty folder")
                      )
                    : h.div.class("pm-hud-bay").children(
                        SciFiFrame(h, { variant: "corners", strokeWidth: 1, cornerLength: 10 }),
                        RowList(h, {
                          label: "Workspace files",
                          dividers: true,
                          testId: "fs-entries-list",
                          children: opts.fsEntries.map((entry, idx) =>
                            Row(h, {
                              key: `fs-${entry.kind}-${entry.path}`,
                              size: "settings",
                              ring: {
                                state: entry.kind === "dir" ? "semantic" : "idle",
                                tone: entry.kind === "dir" ? "info" : undefined,
                                size: 10
                              },
                              pair: {
                                primary: entry.name,
                                muted:
                                  entry.kind === "dir"
                                    ? "Folder"
                                    : formatCompactBytes(entry.size)
                              },
                              onSelect:
                                entry.kind === "dir"
                                  ? opts.onBrowseFsDir(entry.path)
                                  : opts.onReadFsFile(entry.path),
                              mainTestId: `fs-entry-${idx}`
                            })
                          )
                        })
                      )
              )
          : opts.panel === "git"
            ? h.div.class("pm-sheet-section").children(
                h.div.class("pm-sheet-row-between").children(
                  InlinePair(h, {
                    primary: "Branch",
                    muted: opts.gitStatus?.isRepo
                      ? `${opts.gitStatus.branch}${
                          opts.gitStatus.ahead > 0 || opts.gitStatus.behind > 0
                            ? ` (+${opts.gitStatus.ahead} -${opts.gitStatus.behind})`
                            : ""
                        }`
                      : "None"
                  }),
                  renderSheetActionBtn(h, {
                    size: "xs",
                    loading: opts.gitLoading,
                    onClick: opts.onRefreshGit,
                    testId: "git-refresh-btn",
                    label: "Refresh"
                  })
                ),
                !opts.gitStatus || opts.gitStatus.entries.length === 0
                  ? h.div
                      .class("pm-status-line")
                      .attrs({ "data-testid": "git-clean-status" })
                      .children(
                        RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
                        h.span("Clean tree")
                      )
                  : h.div.class("pm-hud-bay").children(
                      SciFiFrame(h, { variant: "corners", strokeWidth: 1, cornerLength: 10 }),
                      RowList(h, {
                        label: "Changed files",
                        dividers: true,
                        testId: "git-status-list",
                        children: opts.gitStatus.entries.map((entry, idx) =>
                          Row(h, {
                            key: `git-${entry.path}-${idx}`,
                            size: "settings",
                            ring: {
                              state: "semantic",
                              tone: entry.worktreeStatus === "?" ? "info" : "warn",
                              size: 10
                            },
                            pair: {
                              primary: entry.path,
                              muted: formatGitStatusMuted(entry.indexStatus, entry.worktreeStatus)
                            },
                            onSelect: opts.onOpenGitFileDiff(entry.path),
                            mainTestId: `git-entry-${idx}`
                          })
                        )
                      })
                    )
              )
            : h.div.class("pm-sheet-section").children(
                h.form
                  .class("pm-gate-link-row")
                  .attrs({ "data-testid": "pty-form" })
                  .on("submit", () => opts.onRunPtyCommand, { preventDefault: true })
                  .children(
                    h.input
                      .id("pm-pty-command-input")
                      .class("pm-pair-input")
                      .attrs({
                        type: "text",
                        placeholder: "Run command",
                        "aria-label": "Command",
                        "data-testid": "pty-command-input",
                        autocapitalize: "none",
                        autocorrect: "off",
                        spellcheck: "false"
                      }),
                    renderSheetActionBtn(h, {
                      primary: !opts.modelPickerOpen,
                      size: "sm",
                      loading: opts.ptyRunning,
                      onClick: opts.onRunPtyCommand,
                      testId: "pty-run-btn",
                      label: "Run"
                    })
                  ),
                opts.ptyExitCode !== undefined
                  ? InlinePair(h, {
                      primary: "Exit",
                      muted: String(opts.ptyExitCode)
                    })
                  : null,
                CodeBlock(h, {
                  language: "sh",
                  code: opts.ptyOutput.length > 0 ? opts.ptyOutput : "$ ",
                  showCopyButton: false,
                  className: "pm-code pm-pty-output"
                })
              )
    )
  })

export interface RenderComposerAutocompleteOptions<Msg> {
  readonly items: ReadonlyArray<ComposerAutocompleteItem>
  readonly activeIndex: number
  readonly onSelectIndex: (index: number) => Msg
}

const AttachAutocompleteTouch = Mount.makeStream(
  "psionic-mobile/AttachAutocompleteTouch",
  {},
  (hostEl: HTMLElement) =>
    Stream.callback<number>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined") return () => {}
          const onTouchStart = (ev: TouchEvent): void => {
            const target =
              ev.target instanceof Element ? ev.target.closest("[data-ac-index]") : null
            if (!target) return
            const idx = Number.parseInt(target.getAttribute("data-ac-index") ?? "-1", 10)
            if (Number.isNaN(idx) || idx < 0) return
            ev.preventDefault()
            const kind = target.getAttribute("data-ac-kind") === "slash" ? "slash" : "file"
            const val = target.getAttribute("data-ac-value") ?? ""
            const ta = document.getElementById("pm-composer-input") as HTMLTextAreaElement | null
            if (ta && val) {
              applyAutocompleteToTextareaSync(ta, { kind, value: val, label: val, muted: "" })
            }
            Queue.offerUnsafe(queue, idx)
          }
          hostEl.addEventListener("touchstart", onTouchStart, { passive: false })
          return () => {
            hostEl.removeEventListener("touchstart", onTouchStart)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export const renderComposerAutocompletePopover = <Msg>(
  h: Html.H<Msg>,
  opts: RenderComposerAutocompleteOptions<Msg>
) => {
  if (opts.items.length === 0) return null
  const applyDomSync = (item: ComposerAutocompleteItem): void => {
    if (typeof document === "undefined") return
    const ta = document.getElementById("pm-composer-input") as HTMLTextAreaElement | null
    if (ta) {
      applyAutocompleteToTextareaSync(ta, item)
    }
  }
  return h.div
    .key("composer-autocomplete-popover")
    .class("pm-autocomplete-popover")
    .attrs({
      role: "listbox",
      "aria-label": "Suggestions",
      "data-testid": "composer-autocomplete"
    })
    .onMount(AttachAutocompleteTouch().pipe(Mount.map((idx) => opts.onSelectIndex(idx))))
    .children(
      ...opts.items.map((item, idx) =>
        h.button
          .key(`ac-${item.kind}-${item.value}`)
          .class(
            idx === opts.activeIndex
              ? "pm-autocomplete-item pm-autocomplete-item-active"
              : "pm-autocomplete-item"
          )
          .attrs({
            type: "button",
            role: "option",
            "aria-selected": idx === opts.activeIndex ? "true" : "false",
            "data-ac-index": String(idx),
            "data-ac-kind": item.kind,
            "data-ac-value": item.value,
            "data-testid": `autocomplete-option-${idx}`
          })
          .on("mousedown", () => undefined, { preventDefault: true })
          .on("click", () => {
            applyDomSync(item)
            return opts.onSelectIndex(idx)
          })
          .children(
            InlinePair(h, {
              primary: item.label,
              muted: item.muted
            })
          )
      )
    )
}

// ---------------------------------------------------------------------------
// Composer Mode, Effort & Classic-Web Fallback Toolbar Helpers
// ---------------------------------------------------------------------------

export interface ComposerModeOption {
  readonly ui: MobileUiPermissionMode
  readonly wire: MobileWirePermissionMode
  readonly label: string
}

export const COMPOSER_MODE_OPTIONS: ReadonlyArray<ComposerModeOption> = [
  { ui: "allow-all", wire: uiPermissionToWire("allow-all"), label: "Allow all" },
  { ui: "auto-edit", wire: uiPermissionToWire("auto-edit"), label: "Auto" },
  { ui: "plan", wire: uiPermissionToWire("plan"), label: "Plan" },
  { ui: "ask", wire: uiPermissionToWire("ask"), label: "Ask" }
]

export function cycleComposerPermissionMode(
  current: MobileUiPermissionMode | string | undefined
): MobileUiPermissionMode {
  const ui = wirePermissionToUi(current)
  if (ui === "allow-all") return "auto-edit"
  if (ui === "auto-edit") return "plan"
  if (ui === "plan") return "ask"
  return "allow-all"
}

export function formatComposerModeLabel(mode: MobileUiPermissionMode | string | undefined): string {
  const ui = wirePermissionToUi(mode)
  if (ui === "auto-edit") return "Auto"
  if (ui === "plan") return "Plan"
  if (ui === "ask") return "Ask"
  return "Allow all"
}

export function formatEffortShortLabel(effort: MobileReasoningEffort | string | undefined): string {
  const normalized = normalizeReasoningEffort(effort)
  if (normalized === "low") return "Low"
  if (normalized === "high") return "High"
  return "Med"
}

export function formatModelEffortLabel(
  modelId: string,
  effort: string | undefined,
  daemonModels: ReadonlyArray<string> = []
): string {
  const options: ReadonlyArray<ModelPickerOption> = buildMobileModelOptions(daemonModels, modelId)
  const matched = options.find((opt) => opt.id === modelId)
  let shortModel = matched?.shortLabel ?? matched?.name ?? modelId
  if (!matched?.shortLabel) {
    const parts = shortModel.split(/[\s/]+/).filter(Boolean)
    shortModel = parts.length > 0 ? parts[parts.length - 1]! : shortModel
  }
  return `${shortModel} · ${formatEffortShortLabel(effort)}`
}

export function computeComposerTextareaHeightPx(
  text: string,
  minPx: number = 34,
  maxPx: number = 140,
  lineHeightPx: number = 20
): number {
  const lineCount = Math.max(1, text.split("\n").length)
  const raw = Math.max(minPx, 14 + lineCount * lineHeightPx)
  return Math.min(maxPx, raw)
}

export interface MobileComposerBarOptions<Msg> {
  readonly draft: string
  readonly placeholder?: string | undefined
  readonly selectedModel: string
  readonly daemonModels?: ReadonlyArray<string> | undefined
  readonly reasoningEffort: string | undefined
  readonly permissionMode: string | undefined
  readonly isStreaming: boolean
  readonly voiceActive?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly attachDisabled?: boolean | undefined
  readonly canSend?: boolean | undefined
  readonly chips?: ReturnType<Html.H<Msg>["div"]["children"]> | null | undefined
  readonly autocompletePopover?: ReturnType<Html.H<Msg>["div"]["children"]> | null | undefined
  readonly onInput: (value: string, cursorOffset: number) => Msg
  readonly onKeyDown?:
    | ((ev: { readonly key: string; readonly shift: boolean; readonly composing: boolean }) => Msg | undefined)
    | undefined
  readonly onAttach: Msg
  readonly onMention: Msg
  readonly onOpenModelPicker: Msg
  readonly onCyclePermissionMode: (nextUi: MobileUiPermissionMode, nextWire: MobileWirePermissionMode) => Msg
  readonly onToggleVoice: Msg
  readonly onSend: Msg
  readonly onStop: Msg
  readonly textareaId?: string | undefined
  readonly testId?: string | undefined
  readonly inputTestId?: string | undefined
  readonly sendTestId?: string | undefined
  readonly sendVariant?: "solid" | "ghost" | undefined
  readonly attachTestId?: string | undefined
  readonly voiceTestId?: string | undefined
}

const TOOLBAR_BUTTON_STYLE = [
  "display:inline-flex",
  "align-items:center",
  "justify-content:center",
  "gap:4px",
  "height:30px",
  "min-width:30px",
  "padding:0 7px",
  "border:1px solid var(--oa-hairline-subtle)",
  "border-radius:8px",
  "background:transparent",
  "color:var(--oa-ink-secondary)",
  "font-family:var(--font-sans)",
  "font-size:12px",
  "font-weight:450",
  "line-height:1",
  "white-space:nowrap",
  "cursor:pointer",
  "flex-shrink:0"
].join(";")

const COMPACT_CHIP_BUTTON_STYLE = [
  "display:inline-flex",
  "align-items:center",
  "gap:4px",
  "height:30px",
  "padding:0 8px",
  "border:1px solid var(--oa-hairline-subtle)",
  "border-radius:8px",
  "background:transparent",
  "color:var(--oa-ink-secondary)",
  "font-family:var(--font-sans)",
  "font-size:11px",
  "font-weight:450",
  "line-height:1",
  "white-space:nowrap",
  "cursor:pointer",
  "max-width:136px",
  "overflow:hidden",
  "text-overflow:ellipsis",
  "flex-shrink:1"
].join(";")

const CIRCLE_ACTION_BUTTON_STYLE = [
  "display:inline-flex",
  "align-items:center",
  "justify-content:center",
  "width:30px",
  "height:30px",
  "padding:0",
  "border:1px solid var(--oa-hairline)",
  "border-radius:999px",
  "background:transparent",
  "color:var(--oa-ink-primary)",
  "font-family:var(--font-sans)",
  "font-size:14px",
  "font-weight:600",
  "line-height:1",
  "cursor:pointer",
  "flex-shrink:0"
].join(";")

export const renderMobileComposerBar = <Msg>(
  h: Html.H<Msg>,
  opts: MobileComposerBarOptions<Msg>
) => {
  const modeUi = wirePermissionToUi(opts.permissionMode)
  const nextModeUi = cycleComposerPermissionMode(modeUi)
  const nextModeWire = uiPermissionToWire(nextModeUi)
  const modelEffortLabel = formatModelEffortLabel(
    opts.selectedModel,
    opts.reasoningEffort,
    opts.daemonModels ?? []
  )
  const modeLabel = formatComposerModeLabel(modeUi)
  const canSend = opts.canSend ?? opts.draft.trim().length > 0
  const textareaId = opts.textareaId ?? "pm-composer-input"
  const rootTestId = opts.testId ?? "mobile-composer-bar"
  const inputTestId = opts.inputTestId ?? `${rootTestId}-input`
  const sendTestId = opts.sendTestId ?? `${rootTestId}-send`
  const attachTestId = opts.attachTestId ?? `${rootTestId}-attach`
  const voiceTestId = opts.voiceTestId ?? `${rootTestId}-voice`
  const isAttachDisabled = Boolean(opts.disabled || opts.attachDisabled)
  const isSendDisabled = Boolean(!canSend || opts.disabled)
  const sendVariant: "solid" | "ghost" =
    opts.sendVariant ?? (canSend && !opts.disabled ? "solid" : "ghost")
  const stopVariant: "solid" | "ghost" =
    opts.sendVariant ?? (opts.disabled ? "ghost" : "solid")

  return h.div
    .class("pm-composer-bar")
    .attrs({
      "data-testid": rootTestId,
      "data-mode": modeUi,
      "data-streaming": opts.isStreaming ? "true" : "false",
      style: [
        "position:relative",
        "display:flex",
        "flex-direction:column",
        "gap:5px",
        "padding:7px 9px",
        "border:1px solid var(--oa-hairline)",
        "border-radius:16px",
        "background:var(--oa-surface-1)",
        "font-family:var(--font-sans)"
      ].join(";")
    })
    .children(
      opts.autocompletePopover ?? null,
      h.div
        .class("pm-composer-row-1")
        .attrs({
          "data-testid": `${rootTestId}-row-1`,
          style: "display:flex;flex-direction:column;gap:6px;width:100%"
        })
        .children(
          opts.chips ?? null,
          h.textarea
            .key(textareaId)
            .class("pm-composer-textarea")
            .attrs({
              id: textareaId,
              rows: "1",
              placeholder: opts.placeholder ?? "Ask anything",
              "aria-label": "Message composer",
              "aria-disabled": opts.disabled ? "true" : undefined,
              "data-testid": inputTestId,
              style: [
                "width:100%",
                "min-height:34px",
                "height:34px",
                "max-height:140px",
                "padding:6px 8px",
                "border:0",
                "border-radius:10px",
                "background:transparent",
                "color:var(--oa-ink-primary)",
                "font-family:var(--font-sans)",
                "font-size:var(--text-body, 14px)",
                "line-height:20px",
                "resize:none",
                "outline:none",
                "overflow-y:auto"
              ].join(";")
            })
            .prop("disabled", Boolean(opts.disabled))
            .on("input", (payload) => {
              const value = payload.value
              let cursor = value.length
              let liveDomTextarea = false
              if (typeof document !== "undefined") {
                const el = document.getElementById(textareaId) as HTMLTextAreaElement | null
                if (el) {
                  liveDomTextarea = true
                  if (el.style) {
                    el.style.height = `${computeComposerTextareaHeightPx(value)}px`
                  }
                  if (typeof el.selectionStart === "number") {
                    cursor = el.selectionStart
                  }
                }
              }
              const prevHasDraft = opts.draft.trim().length > 0
              const nextHasDraft = value.trim().length > 0
              const triggerActive = extractComposerTrigger(value, cursor) !== undefined
              const autocompleteOpen = Boolean(opts.autocompletePopover)
              if (
                !liveDomTextarea ||
                prevHasDraft !== nextHasDraft ||
                triggerActive ||
                autocompleteOpen
              ) {
                return opts.onInput(value, cursor)
              }
              return undefined
            })
            .on(
              "keydown",
              (ev) => (opts.onKeyDown ? opts.onKeyDown(ev) : undefined),
              { preventDefault: true }
            )
        ),
      h.div
        .class("pm-composer-row-2")
        .attrs({
          "data-testid": `${rootTestId}-row-2`,
          role: "toolbar",
          "aria-label": "Composer actions",
          style: [
            "display:flex",
            "flex-wrap:nowrap",
            "align-items:center",
            "justify-content:space-between",
            "gap:4px",
            "width:100%",
            "overflow-x:auto"
          ].join(";")
        })
        .children(
          h.div
            .attrs({
              style: "display:inline-flex;flex-wrap:nowrap;align-items:center;gap:4px;min-width:0"
            })
            .children(
              h.button
                .attrs({
                  type: "button",
                  "aria-label": "Attach file",
                  "aria-disabled": isAttachDisabled ? "true" : undefined,
                  "data-testid": attachTestId,
                  style: [
                    TOOLBAR_BUTTON_STYLE,
                    isAttachDisabled ? "opacity:0.45;cursor:default" : ""
                  ]
                    .filter(Boolean)
                    .join(";")
                })
                .prop("disabled", isAttachDisabled)
                .on("click", () => opts.onAttach)
                .children("+"),
              h.button
                .attrs({
                  type: "button",
                  "aria-label": "Mention file",
                  "data-testid": `${rootTestId}-mention`,
                  style: TOOLBAR_BUTTON_STYLE
                })
                .on("click", () => opts.onMention)
                .children("@"),
              h.button
                .attrs({
                  type: "button",
                  "aria-label": `Model ${modelEffortLabel}`,
                  "data-testid": `${rootTestId}-model`,
                  style: COMPACT_CHIP_BUTTON_STYLE
                })
                .on("click", () => opts.onOpenModelPicker)
                .children(modelEffortLabel),
              h.button
                .attrs({
                  type: "button",
                  "aria-label": `Mode ${modeLabel}`,
                  "data-testid": `${rootTestId}-mode`,
                  style: COMPACT_CHIP_BUTTON_STYLE
                })
                .on("click", () => opts.onCyclePermissionMode(nextModeUi, nextModeWire))
                .children(modeLabel)
            ),
          h.div
            .attrs({
              style: "display:inline-flex;flex-wrap:nowrap;align-items:center;gap:6px;flex-shrink:0"
            })
            .children(
              h.button
                .attrs({
                  type: "button",
                  "aria-label": opts.voiceActive ? "Stop voice" : "Voice input",
                  "aria-pressed": opts.voiceActive ? "true" : "false",
                  "data-testid": voiceTestId,
                  style: [
                    CIRCLE_ACTION_BUTTON_STYLE,
                    opts.voiceActive
                      ? "border-color:var(--oa-arcade-separator);color:var(--oa-ink-primary)"
                      : "color:var(--oa-ink-secondary)"
                  ].join(";")
                })
                .on("click", () => opts.onToggleVoice)
                .children(
                  opts.voiceActive
                    ? RingGlyph(h, { state: "working", size: 10, decorative: true })
                    : h.svg
                        .attrs({
                          viewBox: "0 0 16 16",
                          width: "14",
                          height: "14",
                          fill: "none",
                          stroke: "currentColor",
                          "stroke-width": "1.5",
                          "stroke-linecap": "round",
                          "stroke-linejoin": "round",
                          "aria-hidden": "true"
                        })
                        .children(
                          h.rect.attrs({ x: "5.5", y: "2", width: "5", height: "7.5", rx: "2.5" }),
                          h.path.attrs({ d: "M3.5 7.8a4.5 4.5 0 0 0 9 0" }),
                          h.line.attrs({ x1: "8", y1: "12.3", x2: "8", y2: "14.5" })
                        )
                ),
              opts.isStreaming
                ? h.button
                    .attrs({
                      type: "button",
                      "aria-label": "Stop turn",
                      "data-testid": `${rootTestId}-stop`,
                      "data-variant": stopVariant,
                      style: [
                        CIRCLE_ACTION_BUTTON_STYLE,
                        stopVariant === "solid"
                          ? "background:var(--oa-ink-primary);color:var(--oa-ink-inverse, var(--oa-void));border-color:var(--oa-ink-primary)"
                          : "",
                        "font-size:11px"
                      ]
                        .filter(Boolean)
                        .join(";")
                    })
                    .on("click", () => opts.onStop)
                    .children(
                      h.svg
                        .attrs({
                          viewBox: "0 0 12 12",
                          width: "10",
                          height: "10",
                          fill: "currentColor",
                          "aria-hidden": "true"
                        })
                        .children(h.rect.attrs({ x: "2", y: "2", width: "8", height: "8", rx: "1.5" }))
                    )
                : h.button
                    .attrs({
                      type: "button",
                      "aria-label": "Send message",
                      "aria-disabled": isSendDisabled ? "true" : undefined,
                      "data-testid": sendTestId,
                      "data-variant": sendVariant,
                      style: [
                        CIRCLE_ACTION_BUTTON_STYLE,
                        sendVariant === "solid"
                          ? "background:var(--oa-ink-primary);color:var(--oa-ink-inverse, var(--oa-void));border-color:var(--oa-ink-primary)"
                          : "opacity:0.45;cursor:default"
                      ].join(";")
                    })
                    .prop("disabled", isSendDisabled)
                    .on("click", () => opts.onSend)
                    .children("↑")
            )
        )
    )
}
