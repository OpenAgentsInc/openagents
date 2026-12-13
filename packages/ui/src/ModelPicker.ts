import { getUiStorage } from "./dom/storageAdapter.ts"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { Badge } from "./Badge.ts"
import { Button } from "./Button.ts"
import { Dialog } from "./Dialog.ts"
import { Icon, type IconName } from "./Icon.ts"
import { Kbd } from "./Kbd.ts"

/**
 * OpenCode-adapted composer model chip + searchable grouped model picker dialog.
 *
 * Adapted from OpenCode Desktop's composer model control (`composer.tsx`,
 * `model-label.ts`) and model selector dialog (`select-dialog.tsx`,
 * `picker-sections.ts`, `search.ts`, `details.tsx`) into `@effect/ui` for
 * OpenAgents Desktop & Web.
 */

export const MODEL_PICKER_FAVORITES_STORAGE_KEY = "oa.modelPicker.favorites.v1"
export const MODEL_PICKER_RECENT_STORAGE_KEY = "oa.modelPicker.recent.v1"
const MAX_RECENT_MODELS = 4
const MAX_DISPLAYED_RECENT = 3

export const ModelPickerStatusTone = Schema.Literals([
  "neutral",
  "success",
  "info",
  "warning",
  "danger"
])
export type ModelPickerStatusTone = typeof ModelPickerStatusTone.Type

export const ModelPickerOptionSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  /** Optional compact user-facing abbreviation shown when selected in the composer pill (e.g. `"PQ4A"`). */
  shortLabel: Schema.optional(Schema.String),
  providerId: Schema.optional(Schema.String),
  providerName: Schema.optional(Schema.String),
  contextLimit: Schema.optional(Schema.Number),
  outputLimit: Schema.optional(Schema.Number),
  local: Schema.optional(Schema.Boolean),
  ready: Schema.optional(Schema.Boolean),
  supported: Schema.optional(Schema.Boolean),
  statusBadge: Schema.optional(Schema.String),
  statusTone: Schema.optional(ModelPickerStatusTone),
  costBadge: Schema.optional(Schema.String),
  detailNote: Schema.optional(Schema.String),
  hardwareSummary: Schema.optional(Schema.String),
  supportsImages: Schema.optional(Schema.Boolean),
  supportsTools: Schema.optional(Schema.Boolean),
  supportsReasoning: Schema.optional(Schema.Boolean),
  measuredTokPerSec: Schema.optional(Schema.Number),
  verifiedTools: Schema.optional(Schema.Boolean),
  verifiedVision: Schema.optional(Schema.Boolean),
  bootstrapStatusText: Schema.optional(Schema.String),
  contentionWarningText: Schema.optional(Schema.String),
  searchTokens: Schema.optional(Schema.Array(Schema.String)),
  disabled: Schema.optional(Schema.Boolean),
  disabledReason: Schema.optional(Schema.String)
})
export type ModelPickerOption = typeof ModelPickerOptionSchema.Type

export interface ComposerModelLabel {
  readonly provider?: string | undefined
  readonly model: string
}

export interface ModelPickerSection {
  readonly key: string
  readonly title: string
  readonly kind: "favorite" | "recent" | "provider"
  readonly providerId?: string | undefined
  readonly items: ReadonlyArray<ModelPickerOption>
}

export const normalizeModelSearch = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ")

export const compactModelSearch = (value: string): string =>
  normalizeModelSearch(value).replaceAll(" ", "")

/**
 * Adapted from OpenCode `packages/app/src/providers/models/search.ts`.
 * Supports both whitespace-normalized substring matching and space-stripped
 * compact matching (e.g. `"4neon"` matches `"Gemini 4 Neon"`, `"2mini"` matches `"Inkling 2 Mini"`).
 */
export const matchesModelSearch = (
  query: string,
  values: ReadonlyArray<string>
): boolean => {
  const search = normalizeModelSearch(query)
  if (search.length === 0) return true
  const compactSearch = compactModelSearch(query)
  return values.some(
    (value) =>
      normalizeModelSearch(value).includes(search) ||
      compactModelSearch(value).includes(compactSearch)
  )
}

export const inferModelProvider = (
  option: Pick<ModelPickerOption, "id" | "local" | "providerId" | "providerName">
): { readonly id: string; readonly name: string; readonly chipLabel: string } => {
  const rawId = option.id.trim()
  const lower = rawId.toLowerCase()
  if (lower === "agent-q" || lower.startsWith("agent-q/") || option.providerId === "agent-q") {
    return {
      id: "agent-q",
      name: option.providerName ?? "OpenAgents",
      chipLabel: "Agent Q"
    }
  }
  if (lower.startsWith("confidential/") || option.providerId === "confidential") {
    return {
      id: "confidential",
      name: option.providerName ?? "Confidential Cloud",
      chipLabel: "Confidential Cloud"
    }
  }
  const isLocal = option.local === true || lower.startsWith("psionic/")
  if (isLocal) {
    return {
      id: option.providerId ?? "psionic",
      name: option.providerName ?? "Local · Psionic",
      chipLabel: "Local"
    }
  }
  const slashIdx = rawId.indexOf("/")
  const inferredId = (option.providerId ?? (slashIdx > 0 ? rawId.slice(0, slashIdx) : "openagents"))
    .trim()
    .toLowerCase()
  if (inferredId === "google" || inferredId === "openagents") {
    return {
      id: inferredId,
      name: option.providerName ?? "OpenAgents Cloud",
      chipLabel: inferredId === "google" ? "Google" : "OpenAgents"
    }
  }
  if (inferredId === "fireworks") {
    return {
      id: "fireworks",
      name: option.providerName ?? "Fireworks AI",
      chipLabel: "Fireworks"
    }
  }
  const capitalized = inferredId.length > 0
    ? inferredId[0]!.toUpperCase() + inferredId.slice(1)
    : "Model"
  return {
    id: inferredId,
    name: option.providerName ?? capitalized,
    chipLabel: option.providerName ?? capitalized
  }
}

export const cleanModelDisplayName = (rawName: string): string =>
  rawName
    .replace(/\s*\(Local\s*·\s*\$0(?:\.00)?\)\s*/gi, "")
    .replace(/\s*\(Fireworks\)\s*/gi, "")
    .replace(/\s*\(latest\)\s*/gi, "")
    .trim()

/**
 * Returns the concise canonical display label for `psionic/qwen4-35b-a3b`.
 * Quantization, PLE memory split, MTP, and Vision status live in the picker
 * detail subtitle and Local Models settings instead of cluttering the name.
 */
export const formatQwen4LocalPickerLabel = (_input: {
  readonly installed: boolean
  readonly quantization?: string | null | undefined
  readonly mtpActive?: boolean | undefined
  readonly visionReady?: boolean | undefined
}): string => "Qwen4 35B-A3B"

/**
 * Formats Qwen4's GPU-resident MoE/QSA working set vs disk-mapped PLE table split
 * (e.g. `"~23 GB GPU + 13 GB disk-mapped n-gram table"` for `Q4_K_M`,
 * `"~12 GB GPU + 11 GB disk-mapped n-gram table"` for `UD-IQ2_XS`).
 */
export const formatPleMemorySplitSubtitle = (input: {
  readonly gpuResidentBytes?: number | undefined
  readonly pleMmapBytes?: number | undefined
}): string | null => {
  if (
    typeof input.gpuResidentBytes !== "number" ||
    !Number.isFinite(input.gpuResidentBytes) ||
    input.gpuResidentBytes <= 0 ||
    typeof input.pleMmapBytes !== "number" ||
    !Number.isFinite(input.pleMmapBytes) ||
    input.pleMmapBytes <= 0
  ) {
    return null
  }
  const gib = 1024 ** 3
  const gpuGB = Math.max(1, Math.round(input.gpuResidentBytes / gib))
  const pleGB = Math.max(1, Math.round(input.pleMmapBytes / gib))
  return `~${gpuGB} GB GPU + ${pleGB} GB disk-mapped n-gram table`
}

/**
 * Formats a concise verified local capability & throughput pill
 * (e.g. `"Verified · Tools · 65 tok/s"`, `"Verified · Tools · Vision · 65 tok/s"`).
 */
export const formatVerifiedModelPill = (input: {
  readonly measuredTokPerSec?: number | undefined
  readonly verifiedTools?: boolean | undefined
  readonly verifiedVision?: boolean | undefined
}): string | null => {
  const hasTok =
    typeof input.measuredTokPerSec === "number" &&
    Number.isFinite(input.measuredTokPerSec) &&
    input.measuredTokPerSec > 0
  const hasTools = input.verifiedTools === true
  const hasVision = input.verifiedVision === true
  if (!hasTok && !hasTools && !hasVision) {
    return null
  }
  const parts: Array<string> = ["Verified"]
  if (hasTools) parts.push("Tools")
  if (hasVision) parts.push("Vision")
  if (hasTok) parts.push(`${Math.round(input.measuredTokPerSec!)} tok/s`)
  return parts.join(" · ")
}

/**
 * Adapted from OpenCode `packages/app/src/composer/model-label.ts`.
 * Produces a concise `Provider / Model` pair for the composer chip.
 */
export const formatComposerModelLabel = (
  option: ModelPickerOption | null | undefined,
  fallbackId: string
): ComposerModelLabel => {
  if (!option) {
    const trimmed = fallbackId.trim()
    if (trimmed.length === 0) return { model: "Select model" }
    const lower = trimmed.toLowerCase()
    if (lower === "agent-q" || lower.startsWith("agent-q/")) {
      return { model: "Agent Q" }
    }
    const slashIdx = trimmed.indexOf("/")
    if (slashIdx > 0 && slashIdx + 1 < trimmed.length) {
      const provider = inferModelProvider({ id: trimmed })
      const modelPart = trimmed.slice(slashIdx + 1)
      if (provider.id === "google" || provider.id === "openagents" || provider.id === "confidential") {
        return { model: modelPart }
      }
      return { provider: provider.chipLabel, model: modelPart }
    }
    return { model: trimmed }
  }
  const shortLabel = option.shortLabel?.trim() ?? ""
  if (shortLabel.length > 0) {
    return { model: shortLabel }
  }
  const provider = inferModelProvider(option)
  const cleaned = cleanModelDisplayName(option.name) || option.name || option.id
  if (
    (provider.id === "agent-q" && cleaned.toLowerCase() === "agent q") ||
    provider.id === "google" ||
    provider.id === "openagents" ||
    provider.id === "confidential"
  ) {
    return { model: cleaned }
  }
  return {
    provider: provider.chipLabel,
    model: cleaned
  }
}

export const formatContextCompact = (contextLimit: number | undefined): string => {
  if (contextLimit === undefined || !Number.isFinite(contextLimit) || contextLimit <= 0) {
    return ""
  }
  if (contextLimit >= 1_000_000) {
    const m = contextLimit / 1_000_000
    const nearestInt = Math.round(m)
    return Math.abs(m - nearestInt) < 0.06 ? `${nearestInt}M` : `${m.toFixed(1)}M`
  }
  if (contextLimit >= 1_000) {
    const k = Math.round(contextLimit / 1024)
    return `${k}K`
  }
  return `${Math.round(contextLimit)}`
}

const providerRank = (providerId: string): number => {
  if (providerId === "agent-q") return -1
  if (providerId === "google" || providerId === "openagents") return 0
  if (providerId === "confidential") return 1
  if (providerId === "fireworks") return 2
  if (providerId === "psionic") return 3
  return 4
}

const modelSearchFields = (option: ModelPickerOption): ReadonlyArray<string> => {
  const provider = inferModelProvider(option)
  const isLocal = option.local === true || provider.id === "psionic"
  const isFireworks = provider.id === "fireworks"
  const isConfidential = provider.id === "confidential"
  const verifiedPill = formatVerifiedModelPill(option)
  return [
    option.name,
    cleanModelDisplayName(option.name),
    option.id,
    provider.name,
    provider.chipLabel,
    ...(option.statusBadge ? [option.statusBadge] : []),
    ...(option.costBadge ? [option.costBadge] : []),
    ...(option.detailNote ? [option.detailNote] : []),
    ...(option.hardwareSummary ? [option.hardwareSummary] : []),
    ...(verifiedPill ? [verifiedPill, "verified"] : []),
    ...(option.bootstrapStatusText ? [option.bootstrapStatusText, "bootstrap"] : []),
    ...(option.contentionWarningText ? [option.contentionWarningText, "contention"] : []),
    ...(isLocal
      ? ["local", "psionic", "offline", "free", "$0", "$0.00", "on-device"]
      : isConfidential
        ? ["confidential", "cloud", "psionic", "qwen", "qwen4", "abliterated", "uncensored", "tdx", "h100", "tee", "zdr"]
        : isFireworks
          ? ["fireworks", "byok", "ultrafast", "deepseek"]
          : ["cloud", "openagents"]),
    ...(option.shortLabel ? [option.shortLabel] : []),
    ...(option.searchTokens ?? [])
  ]
}

/**
 * Adapted from OpenCode `packages/app/src/providers/models/picker-sections.ts`.
 * Favorites and Recent lead when not searching (deduplicated from provider sections);
 * searching filters across all models and groups matches cleanly by provider.
 */
export const buildModelPickerSections = (input: {
  readonly models: ReadonlyArray<ModelPickerOption>
  readonly favorites: ReadonlyArray<string>
  readonly recent: ReadonlyArray<string>
  readonly query: string
}): ReadonlyArray<ModelPickerSection> => {
  const searching = normalizeModelSearch(input.query).length > 0
  const byId = new Map<string, ModelPickerOption>()
  for (const m of input.models) {
    byId.set(m.id, m)
  }

  const matching = searching
    ? input.models.filter((m) => matchesModelSearch(input.query, modelSearchFields(m)))
    : input.models

  const sections: Array<ModelPickerSection> = []
  const listed = new Set<string>()

  if (!searching) {
    const favItems: Array<ModelPickerOption> = []
    for (const id of input.favorites) {
      const m = byId.get(id)
      if (m && m.disabled !== true && !listed.has(m.id)) {
        favItems.push(m)
        listed.add(m.id)
      }
    }
    if (favItems.length > 0) {
      sections.push({
        key: "favorite",
        title: "Favorites",
        kind: "favorite",
        items: favItems
      })
    }

    const recentItems: Array<ModelPickerOption> = []
    for (const id of input.recent) {
      if (recentItems.length >= MAX_DISPLAYED_RECENT) break
      const m = byId.get(id)
      if (m && m.disabled !== true && !listed.has(m.id)) {
        recentItems.push(m)
        listed.add(m.id)
      }
    }
    if (recentItems.length > 0) {
      sections.push({
        key: "recent",
        title: "Recent",
        kind: "recent",
        items: recentItems
      })
    }
  }

  const grouped = new Map<string, { readonly id: string; readonly name: string; readonly items: Array<ModelPickerOption> }>()
  for (const m of matching) {
    if (listed.has(m.id)) continue
    const provider = inferModelProvider(m)
    const existing = grouped.get(provider.id)
    if (existing) {
      existing.items.push(m)
    } else {
      grouped.set(provider.id, {
        id: provider.id,
        name: provider.name,
        items: [m]
      })
    }
  }

  const orderedGroups = [...grouped.values()].sort((a, b) => {
    const rankDiff = providerRank(a.id) - providerRank(b.id)
    if (rankDiff !== 0) return rankDiff
    return a.name.localeCompare(b.name)
  })

  for (const group of orderedGroups) {
    sections.push({
      key: `provider:${group.id}`,
      title: group.name,
      kind: "provider",
      providerId: group.id,
      items: group.items
    })
  }

  return sections
}

export const readStoredModelIds = (storageKey: string): ReadonlyArray<string> => {
  if (typeof window === "undefined") return []
  try {
    const raw = getUiStorage()?.getItem(storageKey)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const seen = new Set<string>()
    const out: Array<string> = []
    for (const item of parsed) {
      if (typeof item === "string") {
        const trimmed = item.trim()
        if (trimmed.length > 0 && !seen.has(trimmed)) {
          seen.add(trimmed)
          out.push(trimmed)
        }
      }
    }
    return out
  } catch {
    return []
  }
}

export const writeStoredModelIds = (
  storageKey: string,
  ids: ReadonlyArray<string>
): void => {
  if (typeof window === "undefined") return
  try {
    getUiStorage()?.setItem(storageKey, JSON.stringify([...ids]))
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export const pushRecentModelId = (
  current: ReadonlyArray<string>,
  modelId: string
): ReadonlyArray<string> => {
  const trimmed = modelId.trim()
  if (trimmed.length === 0) return current
  const next = [trimmed, ...current.filter((id) => id !== trimmed)].slice(0, MAX_RECENT_MODELS)
  return next
}

export const toggleFavoriteModelId = (
  current: ReadonlyArray<string>,
  modelId: string
): ReadonlyArray<string> => {
  const trimmed = modelId.trim()
  if (trimmed.length === 0) return current
  return current.includes(trimmed)
    ? current.filter((id) => id !== trimmed)
    : [trimmed, ...current]
}

const focusModelSearchInput = (): void => {
  if (typeof document === "undefined") return
  const tryFocus = () => {
    const input = document.querySelector<HTMLInputElement>('[data-testid="model-picker-search"]')
    input?.focus({ preventScroll: true })
  }
  queueMicrotask(tryFocus)
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(tryFocus)
  }
}

const scrollModelRowIntoView = (modelId: string): void => {
  if (typeof document === "undefined" || modelId.length === 0) return
  queueMicrotask(() => {
    const rows = document.querySelectorAll<HTMLElement>("[data-model-row-id]")
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]
      if (row && row.getAttribute("data-model-row-id") === modelId) {
        if (typeof row.scrollIntoView === "function") {
          row.scrollIntoView({ block: "nearest" })
        }
        break
      }
    }
  })
}

const badgeColorForTone = (
  tone: ModelPickerStatusTone | undefined
): "secondary" | "success" | "info" | "warning" | "danger" => {
  switch (tone) {
    case "success":
      return "success"
    case "info":
      return "info"
    case "warning":
      return "warning"
    case "danger":
      return "danger"
    default:
      return "secondary"
  }
}

const providerIconName = (option: ModelPickerOption): IconName => {
  const provider = inferModelProvider(option)
  if (provider.id === "agent-q" || provider.id === "confidential") return "openagents"
  return option.local === true || provider.id === "psionic" ? "laptop" : "sparkles"
}

export const ModelPickerProps = Schema.Struct({
  open: Schema.Boolean,
  selectedModel: Schema.String,
  models: Schema.Array(ModelPickerOptionSchema),
  favoriteModels: Schema.Array(Schema.String),
  recentModels: Schema.Array(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
  showManageButton: Schema.optional(Schema.Boolean),
  manageLabel: Schema.optional(Schema.String),
  canDownloadLocal: Schema.optional(Schema.Boolean),
  hideTrigger: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type ModelPickerProps = typeof ModelPickerProps.Type

export const ModelPickerEvents = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  SelectedModel: { modelId: Schema.String },
  ToggledFavorite: { modelId: Schema.String },
  RequestedManage: {},
  RequestedDownloadLocal: { modelId: Schema.optional(Schema.String) }
})
export type ModelPickerEvents = typeof ModelPickerEvents.Type

const ModelPickerState = Schema.Struct({
  query: Schema.String,
  activeId: Schema.String
})

const ModelPickerMessage = UiSchema.TaggedEnum({
  ClickedTrigger: {},
  ClosedDialog: {},
  UpdatedQuery: { value: Schema.String },
  MovedActive: { delta: Schema.Number },
  HoveredRow: { modelId: Schema.String },
  SubmittedActive: {},
  ClickedRow: { modelId: Schema.String },
  ToggledActiveFavorite: {},
  ClickedRowFavorite: { modelId: Schema.String },
  ClickedManage: {},
  ClickedDownloadLocal: { modelId: Schema.optional(Schema.String) }
})

const resolveVisibleRows = (props: ModelPickerProps, query: string): ReadonlyArray<ModelPickerOption> =>
  buildModelPickerSections({
    models: props.models,
    favorites: props.favoriteModels,
    recent: props.recentModels,
    query
  }).flatMap((section) => section.items)

const resolveActiveRow = (
  rows: ReadonlyArray<ModelPickerOption>,
  activeId: string,
  selectedModel: string
): ModelPickerOption | null => {
  if (rows.length === 0) return null
  if (activeId.length > 0) {
    const exact = rows.find((r) => r.id === activeId && r.disabled !== true)
    if (exact) return exact
  }
  if (selectedModel.length > 0) {
    const selected = rows.find((r) => r.id === selectedModel && r.disabled !== true)
    if (selected) return selected
  }
  return rows.find((r) => r.disabled !== true) ?? rows[0] ?? null
}

/**
 * Composer model selector chip + OpenCode-style searchable grouped model dialog.
 */
export const ModelPicker = Html.component({
  name: "ModelPicker",
  props: ModelPickerProps,
  model: ModelPickerState,
  message: ModelPickerMessage,
  events: ModelPickerEvents,
  restore: false
}).make({
  init: () => ({
    query: "",
    activeId: ""
  }),
  update: {
    ClickedTrigger: ($) => {
      if ($.props.disabled) return $.model
      focusModelSearchInput()
      return $.evolve({
        query: "",
        activeId: $.props.selectedModel
      }).emit(ModelPickerEvents.RequestedOpen())
    },

    ClosedDialog: ($) =>
      $.evolve({
        query: "",
        activeId: ""
      }).emit(ModelPickerEvents.RequestedClose()),

    UpdatedQuery: ($, { value }) => {
      const rows = resolveVisibleRows($.props, value)
      const nextActive = rows.some((r) => r.id === $.model.activeId && r.disabled !== true)
        ? $.model.activeId
        : (rows.find((r) => r.disabled !== true)?.id ?? rows[0]?.id ?? "")
      return $.evolve({
        query: value,
        activeId: nextActive
      })
    },

    MovedActive: ($, { delta }) => {
      const rows = resolveVisibleRows($.props, $.model.query).filter((r) => r.disabled !== true)
      if (rows.length === 0) return $.model
      const current = resolveActiveRow(rows, $.model.activeId, $.props.selectedModel)
      const idx = current ? rows.findIndex((r) => r.id === current.id) : -1
      const start = idx === -1 ? (delta > 0 ? -1 : 0) : idx
      const next = rows[(start + delta + rows.length) % rows.length]
      if (!next) return $.model
      scrollModelRowIntoView(next.id)
      return $.evolve({ activeId: next.id })
    },

    HoveredRow: ($, { modelId }) => {
      const target = $.props.models.find((m) => m.id === modelId)
      if (target?.disabled === true) return $.model
      return $.model.activeId === modelId ? $.model : $.evolve({ activeId: modelId })
    },

    SubmittedActive: ($) => {
      const rows = resolveVisibleRows($.props, $.model.query)
      const active = resolveActiveRow(rows, $.model.activeId, $.props.selectedModel)
      if (!active || active.disabled === true) return $.model
      return $.evolve({
        query: "",
        activeId: ""
      }).emit(ModelPickerEvents.SelectedModel({ modelId: active.id }))
    },

    ClickedRow: ($, { modelId }) => {
      const target = $.props.models.find((m) => m.id === modelId)
      if (target?.disabled === true) return $.model
      return $.evolve({
        query: "",
        activeId: ""
      }).emit(ModelPickerEvents.SelectedModel({ modelId }))
    },

    ToggledActiveFavorite: ($) => {
      const rows = resolveVisibleRows($.props, $.model.query)
      const active = resolveActiveRow(rows, $.model.activeId, $.props.selectedModel)
      if (!active || active.disabled === true) return $.model
      return $.evolve({ activeId: active.id }).emit(
        ModelPickerEvents.ToggledFavorite({ modelId: active.id })
      )
    },

    ClickedRowFavorite: ($, { modelId }) => {
      const target = $.props.models.find((m) => m.id === modelId)
      if (target?.disabled === true) return $.model
      return $.evolve({ activeId: modelId }).emit(ModelPickerEvents.ToggledFavorite({ modelId }))
    },

    ClickedManage: ($) =>
      $.evolve({
        query: "",
        activeId: ""
      }).emit(ModelPickerEvents.RequestedManage()),

    ClickedDownloadLocal: ($, { modelId }) => {
      if (modelId && $.props.models.find((m) => m.id === modelId)?.disabled === true) {
        return $.model
      }
      return $.evolve({
        query: "",
        activeId: ""
      }).emit(
        ModelPickerEvents.RequestedDownloadLocal(modelId ? { modelId } : {})
      )
    }
  },
  view: (h, model) => {
    const props = h.props
    const isDisabled = props.disabled === true
    const currentOption = props.models.find((m) => m.id === props.selectedModel) ?? null
    const chipLabel = formatComposerModelLabel(currentOption, props.selectedModel)
    const chipBadge = currentOption?.statusBadge ?? currentOption?.costBadge
    const chipBadgeTone = currentOption?.statusTone ?? (currentOption?.local ? "success" : "neutral")
    const isMac =
      typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent)
    const chooseShortcutLabel = isMac ? "⌘'" : "Ctrl+'"
    const favoriteShortcutLabel = isMac ? "⌘F" : "Ctrl+F"

    const sections = buildModelPickerSections({
      models: props.models,
      favorites: props.favoriteModels,
      recent: props.recentModels,
      query: model.query
    })
    const flatRows = sections.flatMap((section) => section.items)
    const activeRow = resolveActiveRow(flatRows, model.activeId, props.selectedModel)
    const favoriteSet = new Set(props.favoriteModels)
    const fullSelectedName = currentOption
      ? cleanModelDisplayName(currentOption.name) || currentOption.name
      : chipLabel.model
    const triggerTitle = chipLabel.provider
      ? `${chipLabel.provider} / ${fullSelectedName} (${chooseShortcutLabel})`
      : `${fullSelectedName} (${chooseShortcutLabel})`

    return h.div
      .class("oa-model-picker")
      .style(props.hideTrigger ? { display: "contents" } : {})
      .children(
        // Quiet OpenCode-style composer model chip (hidden when OAComposer renders its own toolbar model trigger)
        props.hideTrigger
          ? null
          : h.button
              .class("oa-model-trigger")
              .attrs({
                type: "button",
                title: triggerTitle,
                "aria-label": `Choose model: ${chipLabel.provider ? `${chipLabel.provider} / ` : ""}${chipLabel.model}`,
                "aria-haspopup": "dialog",
                "aria-expanded": props.open ? "true" : "false",
                "data-testid": props.testId ?? "app-model-trigger",
                "data-local": currentOption?.local ? "true" : undefined
              })
              .prop("disabled", isDisabled)
              .on("click", () => ModelPickerMessage.ClickedTrigger())
              .children(
                Icon(h, {
                  name: currentOption ? providerIconName(currentOption) : "sparkles",
                  size: 14,
                  className: "oa-model-trigger-icon"
                }),
                h.span.class("oa-model-trigger-copy").children(
                  chipLabel.provider
                    ? [
                        h.span.class("oa-model-trigger-provider").children(chipLabel.provider),
                        h.span.class("oa-model-trigger-slash").children("/")
                      ]
                    : null,
                  h.span.class("oa-model-trigger-name").children(chipLabel.model)
                ),
                chipBadge
                  ? Badge(h, {
                      color: badgeColorForTone(chipBadgeTone),
                      variant: "soft",
                      size: "sm",
                      pill: true,
                      className: "oa-model-trigger-badge",
                      children: chipBadge
                    })
                  : null,
                Icon(h, { name: "chevron-down", size: 14, className: "oa-model-trigger-chevron" })
              ),

      // OpenCode-style searchable grouped model picker dialog
      Dialog(h, {
        key: "app-model-picker-dialog",
        open: props.open,
        onClose: ModelPickerMessage.ClosedDialog(),
        title: "Choose model",
        hideHeader: true,
        placement: "top",
        size: "md",
        className: "oa-model-dialog",
        testId: "app-model-picker-dialog",
        children: [
          // Top search row with hairline divider + trailing Manage button (OpenCode pattern)
          h.div.class("oa-model-dialog-search-wrap").children(
            h.div.class("oa-model-dialog-search").children(
              h.span.class("oa-model-dialog-search-icon").children(
                Icon(h, { name: "search", size: 14 })
              ),
              h.input
                .class("oa-model-dialog-search-input")
                .attrs({
                  type: "text",
                  placeholder: "Search models…",
                  "aria-label": "Search models",
                  "data-testid": "model-picker-search",
                  spellcheck: "false",
                  autocomplete: "off",
                  autocorrect: "off",
                  autocapitalize: "off"
                })
                .prop("autofocus", true)
                .value(model.query)
                .on("input", ({ value }) => ModelPickerMessage.UpdatedQuery({ value }))
                .on(
                  "keydown",
                  (ev) => {
                    if (ev.composing) return undefined
                    if ((ev.meta || ev.ctrl) && !ev.shift && !ev.alt && ev.key.toLowerCase() === "f") {
                      return ModelPickerMessage.ToggledActiveFavorite()
                    }
                    if (ev.alt || ev.meta || ev.ctrl) return undefined
                    if (ev.key === "ArrowDown") {
                      return ModelPickerMessage.MovedActive({ delta: 1 })
                    }
                    if (ev.key === "ArrowUp") {
                      return ModelPickerMessage.MovedActive({ delta: -1 })
                    }
                    if (ev.key === "Enter") {
                      return ModelPickerMessage.SubmittedActive()
                    }
                    if (ev.key === "Escape") {
                      return ModelPickerMessage.ClosedDialog()
                    }
                    return undefined
                  },
                  { preventDefault: true }
                ),
              model.query.length > 0
                ? h.button
                    .class("oa-model-dialog-icon-btn")
                    .attrs({
                      type: "button",
                      title: "Clear search",
                      "aria-label": "Clear search",
                      "data-testid": "model-picker-clear-btn"
                    })
                    .on("click", () => ModelPickerMessage.UpdatedQuery({ value: "" }))
                    .children(Icon(h, { name: "x", size: 14 }))
                : null,
              props.showManageButton !== false
                ? h.button
                    .class("oa-model-dialog-icon-btn")
                    .attrs({
                      type: "button",
                      title: props.manageLabel ?? "Manage models & local weights",
                      "aria-label": props.manageLabel ?? "Manage models",
                      "data-testid": "model-picker-manage-btn"
                    })
                    .on("click", () => ModelPickerMessage.ClickedManage())
                    .children(Icon(h, { name: "sliders", size: 14 }))
                : null
            )
          ),

          // Scrollable grouped results
          h.div
            .class("oa-model-dialog-scroll")
            .attrs({
              role: "listbox",
              "aria-label": "Available models",
              "data-testid": "model-picker-list"
            })
            .children(
              sections.length === 0
                ? h.div
                    .class("oa-model-dialog-empty")
                    .attrs({ "data-testid": "model-picker-empty" })
                    .children("No matching models")
                : sections.map((section) =>
                    h.div
                      .key(section.key)
                      .class("oa-model-dialog-section")
                      .attrs({ "data-section": section.key })
                      .children(
                        h.div
                          .class("oa-model-dialog-section-header")
                          .attrs({ "data-testid": `model-picker-section-${section.key}` })
                          .children(section.title),
                        ...section.items.map((item) => {
                          const isRowDisabled = item.disabled === true
                          const isSelected = item.id === props.selectedModel
                          const isActive = !isRowDisabled && activeRow?.id === item.id
                          const isFavorite = favoriteSet.has(item.id)
                          const displayName = cleanModelDisplayName(item.name) || item.name
                          const ctxCompact = formatContextCompact(item.contextLimit)
                          const provider = inferModelProvider(item)
                          const showProviderSubtitle =
                            section.kind === "favorite" || section.kind === "recent"
                          const verifiedPill = formatVerifiedModelPill(item)
                          const bootstrapPill =
                            typeof item.bootstrapStatusText === "string" &&
                            item.bootstrapStatusText.trim().length > 0
                              ? item.bootstrapStatusText.trim()
                              : null
                          const contentionText =
                            typeof item.contentionWarningText === "string" &&
                            item.contentionWarningText.trim().length > 0
                              ? item.contentionWarningText.trim()
                              : null

                          return h.div
                            .key(`${section.key}:${item.id}`)
                            .class("oa-model-dialog-row")
                            .attrs({
                              "data-active": isActive ? "true" : undefined,
                              "data-selected": isSelected ? "true" : undefined,
                              "data-disabled": isRowDisabled ? "true" : undefined,
                              "data-model-row-id": item.id
                            })
                            .on("pointerenter", () =>
                              isRowDisabled ? undefined : ModelPickerMessage.HoveredRow({ modelId: item.id })
                            )
                            .children(
                              h.button
                                .class("oa-model-dialog-row-select")
                                .attrs({
                                  type: "button",
                                  role: "option",
                                  "aria-selected": isSelected ? "true" : "false",
                                  "aria-disabled": isRowDisabled ? "true" : undefined,
                                  disabled: isRowDisabled ? "" : undefined,
                                  ...(isRowDisabled && item.disabledReason
                                    ? { title: item.disabledReason }
                                    : {}),
                                  "data-disabled": isRowDisabled ? "true" : undefined,
                                  "data-testid": `model-picker-row-${item.id}`
                                })
                                .prop("disabled", isRowDisabled)
                                .on("click", () =>
                                  isRowDisabled ? undefined : ModelPickerMessage.ClickedRow({ modelId: item.id })
                                )
                                .children(
                                  h.span.class("oa-model-dialog-check").children(
                                    isSelected ? Icon(h, { name: "check", size: 14 }) : null
                                  ),
                                  h.span.class("oa-model-dialog-row-main").children(
                                    h.span.class("oa-model-dialog-row-name").children(displayName),
                                    showProviderSubtitle
                                      ? h.span
                                          .class("oa-model-dialog-row-provider")
                                          .children(provider.chipLabel)
                                      : null,
                                    isRowDisabled
                                      ? h.span
                                          .class("oa-model-dialog-row-provider")
                                          .attrs({
                                            "data-testid": `model-picker-disabled-${item.id}`
                                          })
                                          .children("Disabled")
                                      : null,
                                    !isRowDisabled && item.costBadge
                                      ? Badge(h, {
                                          color: item.local ? "success" : "secondary",
                                          variant: "soft",
                                          size: "sm",
                                          pill: true,
                                          children: item.costBadge
                                        })
                                      : null,
                                    !isRowDisabled && item.statusBadge && item.statusBadge !== item.costBadge
                                      ? Badge(h, {
                                          color: badgeColorForTone(item.statusTone),
                                          variant: "soft",
                                          size: "sm",
                                          pill: true,
                                          children: item.statusBadge
                                        })
                                      : null,
                                    verifiedPill
                                      ? Badge(h, {
                                          color: "success",
                                          variant: "soft",
                                          size: "sm",
                                          pill: true,
                                          attrs: {
                                            "data-testid": `model-picker-verified-${item.id}`
                                          },
                                          children: verifiedPill
                                        })
                                      : null,
                                    bootstrapPill
                                      ? Badge(h, {
                                          color: "info",
                                          variant: "soft",
                                          size: "sm",
                                          pill: true,
                                          attrs: {
                                            "data-testid": `model-picker-bootstrap-${item.id}`
                                          },
                                          children: bootstrapPill
                                        })
                                      : null,
                                    contentionText
                                      ? Badge(h, {
                                          color: "warning",
                                          variant: "soft",
                                          size: "sm",
                                          pill: true,
                                          attrs: {
                                            "data-testid": `model-picker-contention-badge-${item.id}`
                                          },
                                          children: "VRAM contention"
                                        })
                                      : null
                                  ),
                                  ctxCompact.length > 0
                                    ? h.span.class("oa-model-dialog-ctx").children(ctxCompact)
                                    : null
                                ),
                              isRowDisabled
                                ? null
                                : h.button
                                    .class("oa-model-dialog-fav-btn")
                                    .attrs({
                                      type: "button",
                                      title: isFavorite
                                        ? `Remove from favorites (${favoriteShortcutLabel})`
                                        : `Add to favorites (${favoriteShortcutLabel})`,
                                      "aria-label": isFavorite
                                        ? `Unfavorite ${displayName}`
                                        : `Favorite ${displayName}`,
                                      "aria-pressed": isFavorite ? "true" : "false",
                                      "data-favorite": isFavorite ? "true" : undefined,
                                      "data-testid": `model-picker-fav-${item.id}`
                                    })
                                    .on("click", () =>
                                      ModelPickerMessage.ClickedRowFavorite({ modelId: item.id })
                                    )
                                    .children(Icon(h, { name: "bookmark", size: 14 }))
                            )
                        })
                      )
                  )
            ),

          // Active model details strip (adapted from OpenCode ModelDetails)
          activeRow !== null
            ? (() => {
                const provider = inferModelProvider(activeRow)
                const ctxText =
                  activeRow.contextLimit && activeRow.contextLimit > 0
                    ? `${activeRow.contextLimit.toLocaleString()} ctx`
                    : ""
                const caps: Array<string> = []
                const supportsImages = activeRow.local
                  ? activeRow.supportsImages === true
                  : activeRow.supportsImages !== false
                if (supportsImages) caps.push(activeRow.local ? "Vision" : "Images")
                if (activeRow.supportsTools !== false) caps.push("Tools")
                if (activeRow.supportsReasoning !== false) caps.push("Reasoning")
                const summaryParts = [
                  provider.name,
                  ctxText,
                  caps.join(" · ")
                ].filter((part) => part.length > 0)
                const showDownloadAction =
                  activeRow.disabled !== true &&
                  activeRow.local === true &&
                  activeRow.ready !== true &&
                  activeRow.supported !== false &&
                  props.canDownloadLocal === true
                const activeVerifiedPill = formatVerifiedModelPill(activeRow)
                const activeBootstrapStatus =
                  typeof activeRow.bootstrapStatusText === "string" &&
                  activeRow.bootstrapStatusText.trim().length > 0
                    ? activeRow.bootstrapStatusText.trim()
                    : null
                const activeContentionWarning =
                  typeof activeRow.contentionWarningText === "string" &&
                  activeRow.contentionWarningText.trim().length > 0
                    ? activeRow.contentionWarningText.trim()
                    : null

                return h.div
                  .class("oa-model-dialog-details")
                  .attrs({ "data-testid": "model-picker-details" })
                  .children(
                    h.div.class("oa-model-dialog-details-copy").children(
                      h.div.class("oa-model-dialog-details-primary").children(
                        summaryParts.join(" · ")
                      ),
                      activeRow.hardwareSummary || activeRow.detailNote
                        ? h.div.class("oa-model-dialog-details-secondary").children(
                            [activeRow.hardwareSummary, activeRow.detailNote]
                              .filter((s): s is string => Boolean(s && s.length > 0))
                              .join(" · ")
                          )
                        : null,
                      activeVerifiedPill || activeBootstrapStatus
                        ? h.div
                            .class("mt-1 flex flex-wrap items-center gap-1.5")
                            .children(
                              activeVerifiedPill
                                ? Badge(h, {
                                    color: "success",
                                    variant: "soft",
                                    size: "sm",
                                    pill: true,
                                    attrs: { "data-testid": "model-picker-verified-summary" },
                                    children: activeVerifiedPill
                                  })
                                : null,
                              activeBootstrapStatus
                                ? Badge(h, {
                                    color: "info",
                                    variant: "soft",
                                    size: "sm",
                                    pill: true,
                                    attrs: { "data-testid": "model-picker-bootstrap-status" },
                                    children: activeBootstrapStatus
                                  })
                                : null
                            )
                        : null,
                      activeContentionWarning
                        ? h.div
                            .class("mt-1 flex items-start gap-1.5 text-xs text-warning")
                            .attrs({
                              role: "status",
                              "data-testid": "model-picker-contention-warning"
                            })
                            .children(
                              Icon(h, { name: "warning", size: 14 }),
                              h.span(activeContentionWarning)
                            )
                        : null
                    ),
                    showDownloadAction
                      ? Button(h, {
                          color: "primary",
                          variant: "soft",
                          size: "xs",
                          attrs: { "data-testid": "model-picker-download-local-btn" },
                          onClick: ModelPickerMessage.ClickedDownloadLocal({
                            modelId: activeRow.id
                          }),
                          children: [
                            Icon(h, { name: "download", size: 14 }),
                            h.span("Download")
                          ]
                        })
                      : null
                  )
              })()
            : null,

          // Compact keyboard hints bar
          h.div.class("oa-model-dialog-footer").children(
            h.span.class("oa-model-dialog-hint").children(
              Kbd(h, "↑↓"),
              h.span("Navigate")
            ),
            h.span.class("oa-model-dialog-hint").children(
              Kbd(h, "↵"),
              h.span("Select")
            ),
            h.span.class("oa-model-dialog-hint").children(
              Kbd(h, favoriteShortcutLabel),
              h.span("Favorite")
            ),
            h.span.class("oa-model-dialog-hint oa-model-dialog-hint-right").children(
              Kbd(h, "Esc"),
              h.span("Close")
            )
          )
        ]
      })
    )
  }
})
