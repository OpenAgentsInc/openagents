import type { Html } from "effect/ui/html"
import { COMPOSER_FILE_ACCEPT_ATTR, type ComposerDispatchMode, type PromptStashEntry } from "@openagentsinc/shared/composer.ts"
import { HintTriad } from "../../HintTriad.ts"
import { Icon, type IconName } from "../../Icon.ts"
import { ValueChip } from "../../ValueChip.ts"
import type { UiSlot } from "../../types.ts"
import { renderComposerStashMenu } from "../ComposerStashMenu.ts"
import {
  EFFORT_LEVELS,
  RUNTIME_MODES,
  groupFilteredModels,
  isModelOptionDisabled,
  modelTargetKey,
  type OAControlSize,
  type OAEffortLevel,
  type OAHandoffHostOption,
  type OAModelOption,
  type OARuntimeMode,
  type OASelectedModelTarget,
  type OAVoiceState
} from "./types.ts"
import { primitiveButton, primitiveInput } from "../../primitives/ControlPrimitives.ts"

export const renderEffortGlyph = <Msg>(h: Html.H<Msg>, bars: number) =>
  h.span
    .class("oa-effort-glyph")
    .attrs({ "aria-hidden": "true" })
    .children(
      ...[1, 2, 3, 4].map((idx) =>
        h.span
          .class("oa-effort-glyph-bar")
          .attrs({ "data-filled": idx <= bars ? "true" : "false" })
          .style({ height: `${4 + idx * 2}px` })
      )
    )

export const renderModelEffortPopover = <Msg>(
  h: Html.H<Msg>,
  opts: {
    readonly visibleModels: ReadonlyArray<OAModelOption>
    readonly activeOption: OAModelOption
    readonly activeEffort: OAEffortLevel
    readonly activeRuntimeMode: OARuntimeMode
    readonly allowMultiModel: boolean
    readonly selectedModels: ReadonlyArray<OASelectedModelTarget>
    readonly search: string
    readonly highlightedIndex: number
    readonly onSearch: (value: string) => Msg
    readonly onMoveHighlight: (delta: number, count: number) => Msg
    readonly onSelectModel: (opt: OAModelOption) => Msg
    readonly onToggleMultiModel: (opt: OAModelOption) => Msg
    readonly onClearMultiModels: () => Msg
    readonly onSelectEffort: (effort: OAEffortLevel) => Msg
    readonly onSelectRuntimeMode: (mode: OARuntimeMode) => Msg
    readonly onClose: () => Msg
  }
) => {
  const groups = groupFilteredModels(opts.visibleModels)
  const supportsEffort = opts.activeOption.supportsEffort !== false
  const selectableCount = opts.visibleModels.length
  const enabledCount = opts.visibleModels.filter((m) => !isModelOptionDisabled(m)).length
  const allowMultiModel = opts.allowMultiModel && enabledCount > 1
  const multiSelectedKeys = new Set(
    opts.selectedModels.map((m) => modelTargetKey(m.model, m.providerAccountId, m.runtimeId))
  )
  const isMultiActive = allowMultiModel && opts.selectedModels.length > 1

  const handlePickerKeydown = (ev: {
    readonly key: string
    readonly shift: boolean
    readonly composing: boolean
  }): Msg | undefined => {
    if (ev.composing) return undefined
    if (ev.key === "Escape") return opts.onClose()
    if (ev.key === "ArrowDown" && selectableCount > 0) {
      return opts.onMoveHighlight(1, selectableCount)
    }
    if (ev.key === "ArrowUp" && selectableCount > 0) {
      return opts.onMoveHighlight(-1, selectableCount)
    }
    if (ev.key === "Enter" && selectableCount > 0) {
      const idx = Math.max(0, Math.min(selectableCount - 1, opts.highlightedIndex))
      const target = opts.visibleModels[idx]
      if (target && !isModelOptionDisabled(target)) {
        return ev.shift && allowMultiModel
          ? opts.onToggleMultiModel(target)
          : opts.onSelectModel(target)
      }
      return undefined
    }
    if (opts.search.trim().length === 0 && /^[1-9]$/.test(ev.key)) {
      const jumpIdx = Number(ev.key) - 1
      const target = opts.visibleModels[jumpIdx]
      if (target && !isModelOptionDisabled(target)) {
        return ev.shift && allowMultiModel
          ? opts.onToggleMultiModel(target)
          : opts.onSelectModel(target)
      }
    }
    return undefined
  }

  return h.div
    .class("oa-composer-popover oa-model-picker-popover")
    .attrs({
      role: "dialog",
      "aria-label": "Select model and reasoning effort",
      "data-testid": "oa-model-picker-popover"
    })
    .children(
      h.div.class("oa-model-picker-list-pane").children(
        h.div.class("oa-model-picker-search-wrap").children(
          Icon(h, { name: "search", size: 14, className: "shrink-0 text-tertiary" }),
          primitiveInput(h)
            .class("oa-composer-popover-search")
            .attrs({
              type: "text",
              placeholder: "Search models or accounts…",
              "aria-label": "Search models",
              "data-testid": "oa-model-picker-search",
              autofocus: ""
            })
            .value(opts.search)
            .on("input", ({ value }) => opts.onSearch(value))
            .on("keydown", handlePickerKeydown, { preventDefault: true })
        ),
        h.div
          .class("oa-model-picker-scroll")
          .attrs({
            role: "listbox",
            "aria-label": "Available models",
            ...(allowMultiModel ? { "aria-multiselectable": "true" } : {})
          })
          .children(
            groups.length === 0
              ? h.div
                  .class("px-3 py-4 text-center text-xs text-tertiary")
                  .attrs({ "data-testid": "oa-model-picker-empty" })
                  .children("No matching models")
              : h.div.class("flex flex-col gap-2 p-1.5").children(
                  ...groups.map((group) =>
                    h.div
                      .key(group.key)
                      .class("flex flex-col gap-0.5")
                      .attrs({ "data-testid": `oa-model-group-${group.key}` })
                      .children(
                        h.div.class("oa-model-picker-group-header").children(
                          h.span.class("inline-flex min-w-0 items-center gap-1.5 truncate").children(
                            Icon(h, { name: group.icon, size: 14, className: "shrink-0 opacity-75" }),
                            h.span.class("truncate").children(group.label)
                          ),
                          group.badge
                            ? h.span.class("oa-model-picker-scope-tag").children(group.badge)
                            : null
                        ),
                        ...group.items.map(({ option, flatIndex }) => {
                          const disabled = isModelOptionDisabled(option)
                          const optKey = modelTargetKey(
                            option.id,
                            option.providerAccountId,
                            option.runtimeId
                          )
                          const isSingleSelected =
                            option.runtimeId !== undefined || opts.activeOption.runtimeId !== undefined
                              ? option.runtimeId === opts.activeOption.runtimeId &&
                                option.id === opts.activeOption.id
                              : option.id === opts.activeOption.id &&
                                (option.providerAccountId ?? "") ===
                                  (opts.activeOption.providerAccountId ?? "")
                          const isSelected = isMultiActive
                            ? multiSelectedKeys.has(optKey)
                            : isSingleSelected
                          const isHighlighted = flatIndex === opts.highlightedIndex
                          const jumpKey = flatIndex < 9 ? String(flatIndex + 1) : null
                          return h.div
                            .key(`${option.runtimeId ?? option.providerAccountId ?? option.provider}:${option.id}`)
                            .class("oa-composer-model-row-wrap")
                            .children(
                              primitiveButton(h)
                                .class("oa-composer-model-row")
                                .attrs({
                                  type: "button",
                                  role: "option",
                                  "aria-selected": isSelected ? "true" : "false",
                                  "aria-disabled": disabled ? "true" : undefined,
                                  "data-selected": isSelected ? "true" : "false",
                                  "data-multi-selected":
                                    isMultiActive && isSelected ? "true" : undefined,
                                  "data-highlighted": isHighlighted ? "true" : undefined,
                                  "data-model-id": option.id,
                                  "data-provider-account-id": option.providerAccountId,
                                  "data-runtime-id": option.runtimeId,
                                  disabled: disabled ? "" : undefined,
                                  "data-testid": `oa-model-option-${flatIndex + 1}`
                                })
                                .prop("disabled", disabled)
                                .on("click", (ev) =>
                                  ev.shift && allowMultiModel
                                    ? opts.onToggleMultiModel(option)
                                    : opts.onSelectModel(option)
                                )
                                .children(
                                  h.span.class("inline-flex min-w-0 flex-1 items-center gap-1.5").children(
                                    h.span
                                      .class("inline-flex w-3.5 shrink-0 items-center justify-center")
                                      .children(
                                        isSelected ? Icon(h, { name: "check", size: 14 }) : null
                                      ),
                                    option.providerIcon === "openagents"
                                      ? Icon(h, { name: "openagents", size: 14, className: "shrink-0 opacity-90" })
                                      : null,
                                    h.span.class("truncate font-medium").children(option.label)
                                  ),
                                  h.span.class("inline-flex shrink-0 items-center gap-1.5").children(
                                    option.badge && option.badge !== group.badge
                                      ? h.span.class("oa-model-picker-scope-tag").children(option.badge)
                                      : null,
                                    jumpKey !== null && !disabled
                                      ? h.kbd
                                          .class("oa-model-picker-kbd")
                                          .attrs({ "aria-hidden": "true" })
                                          .children(jumpKey)
                                      : null
                                  )
                                ),
                              allowMultiModel && !disabled
                                ? primitiveButton(h)
                                    .class("oa-composer-model-compare-btn")
                                    .attrs({
                                      type: "button",
                                      "aria-label":
                                        isMultiActive && isSelected
                                          ? `Remove ${option.label} from comparison`
                                          : `Add ${option.label} to comparison`,
                                      "aria-pressed": isMultiActive && isSelected ? "true" : "false",
                                      "data-selected": isMultiActive && isSelected ? "true" : "false",
                                      title: "Shift-click or press + to compare models in parallel",
                                      "data-testid": `oa-model-compare-toggle-${flatIndex + 1}`
                                    })
                                    .on("click", () => opts.onToggleMultiModel(option))
                                    .children(
                                      Icon(h, {
                                        name: isMultiActive && isSelected ? "check" : "plus",
                                        size: 14
                                      })
                                    )
                                : null
                            )
                        })
                      )
                  )
                )
          ),
        allowMultiModel
          ? h.div
              .class("oa-model-picker-multi-footer")
              .attrs({ "data-testid": "oa-model-picker-multi-footer" })
              .children(
                h.span.class("truncate text-xs text-tertiary").children(
                  isMultiActive
                    ? `Comparing ${opts.selectedModels.length} models in parallel`
                    : "Shift-click to compare models"
                ),
                isMultiActive
                  ? primitiveButton(h)
                      .class("oa-model-picker-clear-btn")
                      .attrs({
                        type: "button",
                        "data-testid": "oa-model-picker-clear-multi"
                      })
                      .on("click", () => opts.onClearMultiModels())
                      .children("Clear")
                  : null
              )
          : null
      ),

      h.div
        .class("oa-model-picker-effort-pane")
        .attrs({ "data-testid": "oa-effort-picker-pane" })
        .children(
          h.div.class("oa-model-picker-effort-header").children(
            h.span
              .class("text-xs font-semibold text-secondary")
              .children("Effort"),
            h.span.class("truncate text-xs text-tertiary").children(opts.activeOption.label)
          ),
          supportsEffort
            ? h.div
                .class("flex flex-col gap-0.5")
                .attrs({ role: "radiogroup", "aria-label": "Reasoning effort" })
                .children(
                  ...EFFORT_LEVELS.map((lvl) => {
                    const checked = opts.activeEffort === lvl.value
                    return primitiveButton(h)
                      .key(lvl.value)
                      .class("oa-effort-option-row")
                      .attrs({
                        type: "button",
                        role: "menuitemradio",
                        "aria-checked": checked ? "true" : "false",
                        "data-checked": checked ? "true" : "false",
                        "data-testid": `oa-effort-option-${lvl.value}`
                      })
                      .on("click", () => opts.onSelectEffort(lvl.value))
                      .children(
                        h.span.class("inline-flex items-center gap-2").children(
                          renderEffortGlyph(h, lvl.bars),
                          h.span.class("text-xs font-medium").children(lvl.label)
                        ),
                        h.span.class("inline-flex items-center gap-1").children(
                          lvl.isDefault && !checked
                            ? h.span.class("text-xs text-tertiary").children("Default")
                            : null,
                          checked ? Icon(h, { name: "check", size: 14 }) : null
                        )
                      )
                  })
                )
            : h.div
                .class("px-2 py-3 text-xs leading-4 text-tertiary")
                .children("Effort levels are not configurable for this model."),

          h.div
            .class("oa-model-picker-permissions-footer")
            .attrs({ "data-testid": "oa-model-popover-permissions" })
            .children(
              h.span
                .class("text-xs font-semibold text-tertiary")
                .children("Permissions"),
              h.div
                .class("oa-permissions-track")
                .attrs({ role: "radiogroup", "aria-label": "Permissions quick selector" })
                .children(
                  ...RUNTIME_MODES.map((opt) =>
                    primitiveButton(h)
                      .key(`pop-perm-${opt.mode}`)
                      .attrs({
                        type: "button",
                        role: "menuitemradio",
                        "aria-checked": opt.mode === opts.activeRuntimeMode ? "true" : "false",
                        "aria-label": opt.label,
                        title: `${opt.label}: ${opt.description}`,
                        "data-checked": opt.mode === opts.activeRuntimeMode ? "true" : "false",
                        "data-testid": `oa-model-popover-perm-${opt.mode}`
                      })
                      .class("oa-permissions-segment")
                      .on("click", () => opts.onSelectRuntimeMode(opt.mode))
                      .children(Icon(h, { name: opt.icon, size: 14 }))
                  )
                ),
              h.span.class("truncate text-xs text-secondary").children(
                (RUNTIME_MODES.find((m) => m.mode === opts.activeRuntimeMode) ?? RUNTIME_MODES[0]!)
                  .label
              )
            )
        )
    )
}

export const renderPermissionsSection = <Msg>(
  h: Html.H<Msg>,
  activeMode: OARuntimeMode,
  previewMode: OARuntimeMode | null,
  dispatchMode: ComposerDispatchMode,
  onSelect: (mode: OARuntimeMode) => Msg,
  onHover: (mode: OARuntimeMode | null) => Msg,
  onSelectDispatchMode: (mode: ComposerDispatchMode) => Msg
) => {
  const shownMode = previewMode ?? activeMode
  const shown = RUNTIME_MODES.find((m) => m.mode === shownMode) ?? RUNTIME_MODES[0]!
  return h.div.class("grid w-72 max-w-[calc(100vw-2rem)] gap-2 px-2.5 py-2").children(
    h.div.class("grid gap-1.5").children(
      h.div.class("text-xs font-medium text-secondary").children("Permissions"),
      h.div
        .class("oa-permissions-track")
        .attrs({ role: "radiogroup", "aria-label": "Permissions" })
        .children(
          ...RUNTIME_MODES.map((opt) =>
            primitiveButton(h)
              .attrs({
                type: "button",
                role: "menuitemradio",
                "aria-checked": opt.mode === activeMode ? "true" : "false",
                "aria-label": opt.label,
                "data-checked": opt.mode === activeMode ? "true" : "false"
              })
              .class("oa-permissions-segment")
              .on("click", () => onSelect(opt.mode))
              .on("pointerenter", () => onHover(opt.mode))
              .on("pointerleave", () => onHover(null))
              .children(Icon(h, { name: opt.icon, size: 14 }))
          )
        ),
      h.div.class("grid gap-0.5").children(
        h.span
          .class(
            shownMode === activeMode
              ? "text-xs font-medium text-primary"
              : "text-xs font-medium text-secondary"
          )
          .children(shown.label),
        h.span.class("min-h-8 text-xs leading-4 text-secondary").children(shown.description)
      )
    ),
    h.div.class("oa-permissions-divider").attrs({ "aria-hidden": "true" }),
    h.div.class("grid gap-1.5").children(
      h.div.class("text-xs font-medium text-secondary").children("While running"),
      h.div
        .class("oa-permissions-track")
        .attrs({ role: "radiogroup", "aria-label": "While running default action" })
        .children(
          primitiveButton(h)
            .attrs({
              type: "button",
              role: "menuitemradio",
              "aria-checked": dispatchMode === "queue" ? "true" : "false",
              "aria-label": "Queue while running",
              "data-checked": dispatchMode === "queue" ? "true" : "false",
              "data-testid": "oa-dispatch-mode-queue"
            })
            .class("oa-permissions-segment text-xs font-medium")
            .on("click", () => onSelectDispatchMode("queue"))
            .children("Queue"),
          primitiveButton(h)
            .attrs({
              type: "button",
              role: "menuitemradio",
              "aria-checked": dispatchMode === "steer" ? "true" : "false",
              "aria-label": "Steer while running",
              "data-checked": dispatchMode === "steer" ? "true" : "false",
              "data-testid": "oa-dispatch-mode-steer"
            })
            .class("oa-permissions-segment text-xs font-medium")
            .on("click", () => onSelectDispatchMode("steer"))
            .children("Steer")
        )
    )
  )
}

export interface RenderComposerFooterOpts<Msg> {
  readonly size: OAControlSize
  readonly submitting: boolean
  readonly isProcessing: boolean
  readonly atAttachmentLimit: boolean
  readonly running: boolean
  readonly hasDraft: boolean
  readonly canSend: boolean
  readonly isEditingQueued: boolean
  readonly dispatchMode: ComposerDispatchMode
  readonly defaultRunningActionLabel: string
  readonly activeModelOption: OAModelOption
  readonly activeEffort: OAEffortLevel
  readonly activeEffortMeta: { readonly label: string; readonly bars: number }
  readonly resolvedMode: OARuntimeMode
  readonly modelTriggerLabel: string
  readonly isMultiModelMode: boolean
  readonly allowMultiModel: boolean
  readonly selectedModels: ReadonlyArray<OASelectedModelTarget>
  readonly visibleModels: ReadonlyArray<OAModelOption>
  readonly modelPickerOpen: boolean
  readonly modelSearch: string
  readonly highlightedModelIndex: number
  readonly stashOpen: boolean
  readonly stashEntries: ReadonlyArray<PromptStashEntry>
  readonly voiceState: OAVoiceState
  readonly voiceDuplexActive: boolean
  readonly extendedWorkspaceUi?: boolean | undefined
  readonly sendAriaLabel?: string | undefined
  readonly stopAriaLabel?: string | undefined
  readonly sendTestId?: string | undefined
  readonly stopTestId?: string | undefined
  /** Whether the tray holds the model chip. A host with its own picker turns it off. */
  readonly showModelPicker: boolean
  readonly sendDisabled?: boolean | undefined
  /** Why attaching is off. Unset when attaching works. */
  readonly attachDisabledReason?: string | undefined
  /** Whether the `···` tray shows. */
  readonly moreOpen: boolean
  readonly onToggleMore: () => Msg
  readonly onChoseFiles: (files: ReadonlyArray<File>) => Msg
  readonly onToggleModelPicker: () => Msg
  readonly onModelSearch: (value: string) => Msg
  readonly onMoveModelHighlight: (delta: number, count: number) => Msg
  readonly onSelectModel: (opt: OAModelOption) => Msg
  readonly onToggleMultiModel: (opt: OAModelOption) => Msg
  readonly onClearMultiModels: () => Msg
  readonly onSelectEffort: (effort: OAEffortLevel) => Msg
  readonly onSelectRuntimeMode: (mode: OARuntimeMode) => Msg
  readonly onClosePopovers: () => Msg
  readonly onToggleStashMenu: () => Msg
  readonly onRestoreStash: (id: string) => Msg
  readonly onDeleteStash: (id: string) => Msg
  readonly onClickDictation: () => Msg
  readonly onClickLiveVoice: () => Msg
  readonly onSubmit: (overrideAction?: ComposerDispatchMode) => Msg
  readonly onStop: () => Msg
}

/** The 2-word chip value of each permission mode. The menu shows the full label. */
const PERMISSION_CHIP_VALUES: Record<OARuntimeMode, string> = {
  "approval-required": "Ask first",
  plan: "Plan mode",
  "full-access": "Full access"
}

export const COMPOSER_MORE_ID = "oa-composer-more"

/** A hint that is always shown, with an icon only: it needs no services. */
const composerHint = <Msg>(
  h: Html.H<Msg>,
  hint: { readonly id: string; readonly icon: IconName; readonly name: string; readonly sentence: string }
): UiSlot<Msg> => HintTriad(h, { ...hint, open: true }) as unknown as UiSlot<Msg>

/**
 * The left slot of the composer row: voice. On hosts with the extended
 * workspace it is dictation and reports its state.
 */
export const renderComposerVoiceButton = <Msg>(
  h: Html.H<Msg>,
  opts: RenderComposerFooterOpts<Msg>
) => {
  const isDictating = opts.voiceState === "dictating"
  const active = isDictating || opts.voiceDuplexActive
  return primitiveButton(h)
    .key("composer-voice")
    .class("oa-composer-voice")
    .attrs({
      type: "button",
      "data-active": active ? "true" : undefined,
      "aria-pressed": active ? "true" : "false",
      "aria-label": isDictating ? "Stop dictation" : "Voice",
      title: isDictating ? "Stop dictation" : "Voice",
      "data-testid": opts.extendedWorkspaceUi ? "composer-mic-btn" : "oa-composer-voice"
    })
    .on("click", () => opts.onClickDictation())
    .children(Icon(h, { name: "audio-lines", size: 16 }))
}

/**
 * The right slot of the composer row: `···`, then `↑`, which is `■` while a
 * turn runs. With a draft during a turn `↑` returns and sends by the running
 * default (queue or steer), and `■` stays beside it.
 */
export const renderComposerActions = <Msg>(
  h: Html.H<Msg>,
  opts: RenderComposerFooterOpts<Msg>
) => {
  const sendWhileRunning = opts.running && opts.hasDraft && !opts.isEditingQueued
  const showSend = !opts.running || sendWhileRunning
  return h.div.key("composer-actions").class("oa-composer-actions").children(
    !composerHasMore(opts) ? null : primitiveButton(h)
      .class("oa-composer-more-btn")
      .attrs({
        type: "button",
        "aria-label": "Composer options",
        title: "Composer options",
        "aria-expanded": opts.moreOpen ? "true" : "false",
        "aria-controls": COMPOSER_MORE_ID,
        "data-testid": "oa-composer-more-btn"
      })
      .on("click", () => opts.onToggleMore())
      .children(Icon(h, { name: "more-horizontal", size: 16 })),
    opts.running
      ? primitiveButton(h)
          .class("oa-composer-send-btn")
          .attrs({
            type: "button",
            "data-running": "true",
            "data-quiet": sendWhileRunning ? "true" : undefined,
            "aria-label": opts.stopAriaLabel ?? "Stop run",
            title: "Stop (Esc)",
            "data-testid": opts.stopTestId ?? "oa-stop-btn"
          })
          .on("click", () => opts.onStop())
          .children(h.span.class("oa-composer-stop-square").attrs({ "aria-hidden": "true" }))
      : null,
    showSend
      ? primitiveButton(h)
          .class("oa-composer-send-btn")
          .attrs({
            type: "button",
            "data-active": opts.canSend ? "true" : "false",
            "aria-disabled": opts.canSend ? undefined : "true",
            "aria-label": sendWhileRunning
              ? opts.defaultRunningActionLabel
              : (opts.sendAriaLabel ?? "Send message"),
            title: opts.isEditingQueued
              ? "Save edit"
              : sendWhileRunning
                ? opts.defaultRunningActionLabel
                : "Send",
            "data-testid": sendWhileRunning
              ? "composer-send-running"
              : (opts.sendTestId ?? "oa-send-btn")
          })
          .prop("disabled", !opts.canSend)
          .on("click", () => (sendWhileRunning ? opts.onSubmit(opts.dispatchMode) : opts.onSubmit()))
          .children(Icon(h, { name: "arrow-up", size: 16 }))
      : null
  )
}

export interface RenderComposerSubbarOpts<Msg> {
  readonly environmentLabel?: string | undefined
  readonly branchLabel?: string | undefined
  readonly envTestId?: string | undefined
  readonly allowTargetHandoff: boolean
  readonly executionTarget?: "cloud" | "desktop" | undefined
  readonly desktopHostId?: string | null | undefined
  readonly activeTargetLabel: string
  readonly onlineDesktopHosts: ReadonlyArray<OAHandoffHostOption>
  readonly handoffMenuOpen: boolean
  readonly permissionsOpen: boolean
  readonly resolvedMode: OARuntimeMode
  readonly activeMode: { readonly icon: (typeof RUNTIME_MODES)[number]["icon"]; readonly label: string }
  readonly previewMode: OARuntimeMode | null
  readonly dispatchMode: ComposerDispatchMode
  readonly onClickEnvironments: () => Msg
  readonly onToggleHandoffMenu: () => Msg
  readonly onPickHandoffTarget: (target: "cloud" | "desktop", desktopHostId?: string) => Msg
  readonly onTogglePermissions: () => Msg
  readonly onSelectRuntimeMode: (mode: OARuntimeMode) => Msg
  readonly onHoverRuntimeMode: (mode: OARuntimeMode | null) => Msg
  readonly onSelectDispatchMode: (mode: ComposerDispatchMode) => Msg
}

/**
 * The menus the tray's chips open. They sit above the composer row, so a chip
 * pressed in the tray opens its menu in the same place every time.
 */
export const renderComposerPopovers = <Msg>(
  h: Html.H<Msg>,
  opts: RenderComposerFooterOpts<Msg>,
  context: RenderComposerSubbarOpts<Msg> | null
) => [
  opts.modelPickerOpen
    ? renderModelEffortPopover(h, {
        visibleModels: opts.visibleModels,
        activeOption: opts.activeModelOption,
        activeEffort: opts.activeEffort,
        activeRuntimeMode: opts.resolvedMode,
        allowMultiModel: opts.allowMultiModel,
        selectedModels: opts.selectedModels,
        search: opts.modelSearch,
        highlightedIndex: opts.highlightedModelIndex,
        onSearch: opts.onModelSearch,
        onMoveHighlight: opts.onMoveModelHighlight,
        onSelectModel: opts.onSelectModel,
        onToggleMultiModel: opts.onToggleMultiModel,
        onClearMultiModels: opts.onClearMultiModels,
        onSelectEffort: opts.onSelectEffort,
        onSelectRuntimeMode: opts.onSelectRuntimeMode,
        onClose: opts.onClosePopovers
      })
    : null,

  opts.stashOpen
    ? renderComposerStashMenu(h, {
        entries: opts.stashEntries,
        onRestore: opts.onRestoreStash,
        onDelete: opts.onDeleteStash,
        onClose: opts.onClosePopovers
      })
    : null,

  context !== null && context.allowTargetHandoff && context.handoffMenuOpen
    ? h.div
        .key("composer-handoff-popover")
        .class("oa-composer-popover oa-handoff-popover")
        .attrs({
          role: "menu",
          "aria-label": "Hand off execution target",
          "data-testid": "oa-handoff-target-popover"
        })
        .children(
          primitiveButton(h)
            .class("oa-composer-model-row")
            .attrs({
              type: "button",
              role: "menuitemradio",
              "aria-checked": context.executionTarget !== "desktop" ? "true" : "false",
              "data-selected": context.executionTarget !== "desktop" ? "true" : "false",
              "data-testid": "oa-handoff-option-cloud"
            })
            .on("click", () => context.onPickHandoffTarget("cloud"))
            .children(
              h.span.class("inline-flex min-w-0 flex-1 items-center gap-2").children(
                Icon(h, { name: "cloud", size: 14, className: "shrink-0" }),
                h.span.class("truncate").children("Cloud")
              ),
              context.executionTarget !== "desktop" ? Icon(h, { name: "check", size: 14 }) : null
            ),
          ...(context.onlineDesktopHosts.length > 0
            ? context.onlineDesktopHosts.map((host) => {
                const isCurrent =
                  context.executionTarget === "desktop" && context.desktopHostId === host.id
                return primitiveButton(h)
                  .key(host.id)
                  .class("oa-composer-model-row")
                  .attrs({
                    type: "button",
                    role: "menuitemradio",
                    "aria-checked": isCurrent ? "true" : "false",
                    "data-selected": isCurrent ? "true" : "false",
                    "data-testid": `oa-handoff-option-desktop-${host.id}`
                  })
                  .on("click", () => context.onPickHandoffTarget("desktop", host.id))
                  .children(
                    h.span.class("inline-flex min-w-0 flex-1 items-center gap-2").children(
                      Icon(h, { name: "laptop", size: 14, className: "shrink-0" }),
                      h.span.class("truncate").children(host.label)
                    ),
                    isCurrent ? Icon(h, { name: "check", size: 14 }) : null
                  )
              })
            : [
                h.div
                  .class("oa-composer-menu-empty")
                  .attrs({ "data-testid": "oa-handoff-no-desktop" })
                  .children("No desktop online")
              ])
        )
    : null,

  context !== null && context.permissionsOpen
    ? h.div
        .key("composer-permissions-popover")
        .class("oa-composer-popover oa-permissions-popover-right")
        .attrs({
          role: "menu",
          "aria-label": "Permissions menu",
          "data-testid": "oa-permissions-popover"
        })
        .children(
          renderPermissionsSection(
            h,
            context.resolvedMode,
            context.previewMode,
            context.dispatchMode,
            context.onSelectRuntimeMode,
            context.onHoverRuntimeMode,
            context.onSelectDispatchMode
          )
        )
    : null
]

/** Whether the tray has anything in it; without it the row has no tray button. */
export const composerHasMore = <Msg>(opts: RenderComposerFooterOpts<Msg>): boolean =>
  opts.stashEntries.length > 0 || (opts.extendedWorkspaceUi ?? false) || opts.running

/** The left slot of the composer row: attach. */
export const renderComposerAttach = <Msg>(
  h: Html.H<Msg>,
  opts: RenderComposerFooterOpts<Msg>
) => {
  const attachDisabled =
    opts.submitting || opts.atAttachmentLimit || opts.attachDisabledReason !== undefined
  const title =
    opts.attachDisabledReason ?? (opts.atAttachmentLimit ? "Attachment limit reached" : "Attach")
  return h.label
    .key("composer-attach")
    .class("oa-composer-attach")
    .attrs({
      "data-disabled": attachDisabled ? "true" : "false",
      title,
      "data-testid": "oa-attach-image-btn"
    })
    .children(
      Icon(h, { name: "paperclip", size: 16 }),
      primitiveInput(h)
        .class("oa-composer-file-input")
        .attrs({
          type: "file",
          accept: COMPOSER_FILE_ACCEPT_ATTR,
          multiple: "",
          "aria-label": "Attach image",
          "data-testid": "oa-attach-image-input"
        })
        .prop("disabled", attachDisabled)
        .value("")
        .on("change", ({ files }) => opts.onChoseFiles(files))
    )
}

/**
 * What a message will use, always in view under the box: model, folder,
 * where it runs and permissions. Each is a `ValueChip` that opens its menu.
 */
export const renderComposerContext = <Msg>(
  h: Html.H<Msg>,
  opts: RenderComposerFooterOpts<Msg>,
  context: RenderComposerSubbarOpts<Msg> | null
) => {
  const extendedWorkspaceUi = opts.extendedWorkspaceUi ?? false
  const showEffort =
    extendedWorkspaceUi && !opts.isMultiModelMode && opts.activeModelOption.supportsEffort !== false
  if (!opts.showModelPicker && context === null) return null
  return h.div
    .key("composer-context")
    .class("oa-composer-context")
    .attrs({ "data-slot": "composer-context" })
    .children(
      opts.showModelPicker
        ? ValueChip(h, {
            key: "more-model",
            value: opts.modelTriggerLabel,
            label: "Model",
            named: true,
            expanded: opts.modelPickerOpen,
            onPress: opts.onToggleModelPicker(),
            testId: "oa-model-picker-trigger"
          })
        : null,
      opts.showModelPicker && showEffort
        ? h.span
            .key("more-effort")
            .class("oa-composer-more-note")
            .attrs({ "data-testid": "oa-model-picker-effort-badge" })
            .children(opts.activeEffortMeta.label)
        : null,

      context !== null
        ? h.div
            .key("more-context")
            .class("oa-composer-more-context")
            .attrs({ "data-slot": "composer-subbar", "data-testid": "oa-composer-subbar" })
            .children(
              ValueChip(h, {
                key: "more-env",
                value: context.environmentLabel ?? "Local workspace",
                label: "Folder",
                named: true,
                onPress: context.onClickEnvironments(),
                testId: context.envTestId ?? "oa-context-env-btn"
              }),
              context.branchLabel
                ? h.span
                    .key("more-branch")
                    .class("oa-composer-more-note oa-composer-branch")
                    .children(context.branchLabel)
                : null,
              context.allowTargetHandoff
                ? ValueChip(h, {
                    key: "more-target",
                    value: context.activeTargetLabel,
                    label: "Runs on",
                    named: true,
                    expanded: context.handoffMenuOpen,
                    onPress: context.onToggleHandoffMenu(),
                    testId: "oa-handoff-target-trigger"
                  })
                : null,
              ValueChip(h, {
                key: "more-permissions",
                value: PERMISSION_CHIP_VALUES[context.resolvedMode] ?? context.activeMode.label,
                label: "Permissions",
                expanded: context.permissionsOpen,
                onPress: context.onTogglePermissions(),
                testId: "oa-permissions-trigger"
              })
            )
        : null
    )
}

/**
 * The `···` tray: every control that left the composer row. Values are
 * `ValueChip`s that open their menu above the row. It stays in the document
 * while closed, so a value keeps one home whether or not the tray shows.
 */
export const renderComposerMore = <Msg>(
  h: Html.H<Msg>,
  opts: RenderComposerFooterOpts<Msg>
) => {
  const extendedWorkspaceUi = opts.extendedWorkspaceUi ?? false
  const showRunningActions = opts.running && opts.hasDraft && !opts.isEditingQueued
  return h.div
    .key("composer-more")
    .class("oa-composer-more")
    .attrs({
      id: COMPOSER_MORE_ID,
      role: "group",
      "aria-label": "More",
      hidden: opts.moreOpen ? undefined : "",
      "data-open": opts.moreOpen ? "true" : "false",
      "data-slot": "composer-more",
      "data-testid": "oa-composer-more"
    })
    .children(
      opts.stashEntries.length > 0
        ? primitiveButton(h)
            .key("more-stash")
            .class("oa-composer-more-action")
            .attrs({
              type: "button",
              "aria-haspopup": "menu",
              "aria-expanded": opts.stashOpen ? "true" : "false",
              "aria-label": `Stash (${opts.stashEntries.length})`,
              "data-testid": "composer-stash-trigger"
            })
            .on("click", () => opts.onToggleStashMenu())
            .children(
              Icon(h, { name: "bookmark", size: 14 }),
              h.span("Stash"),
              h.span.class("oa-composer-more-count").children(String(opts.stashEntries.length))
            )
        : null,

      extendedWorkspaceUi
        ? primitiveButton(h)
            .key("more-live-voice")
            .class("oa-composer-more-action")
            .attrs({
              type: "button",
              "data-active": opts.voiceDuplexActive ? "true" : undefined,
              "data-state": opts.voiceDuplexActive
                ? opts.voiceState === "speaking"
                  ? "speaking"
                  : "listening"
                : undefined,
              "aria-pressed": opts.voiceDuplexActive ? "true" : "false",
              "aria-label": opts.voiceDuplexActive
                ? "End Live Voice conversation"
                : "Start Live Voice conversation",
              "data-testid": "composer-live-voice-btn"
            })
            .on("click", () => opts.onClickLiveVoice())
            .children(Icon(h, { name: "radio", size: 14 }), h.span("Live voice"))
        : null,

      showRunningActions
        ? h.div.key("more-running").class("oa-composer-more-running").children(
            primitiveButton(h)
              .class("oa-composer-more-action")
              .attrs({
                type: "button",
                "aria-label": "Queue",
                "aria-describedby": "oa-composer-hint-queue",
                "data-testid": "composer-queue",
                "data-default": opts.dispatchMode === "queue" ? "true" : "false"
              })
              .prop("disabled", opts.submitting || opts.isProcessing)
              .on("click", () => opts.onSubmit("queue"))
              .children(Icon(h, { name: "corner-down-left", size: 14 }), h.span("Queue")),
            primitiveButton(h)
              .class("oa-composer-more-action")
              .attrs({
                type: "button",
                "aria-label": "Steer",
                "aria-describedby": "oa-composer-hint-steer",
                "data-testid": "composer-steer",
                "data-default": opts.dispatchMode === "steer" ? "true" : "false"
              })
              .prop("disabled", opts.submitting || opts.isProcessing)
              .on("click", () => opts.onSubmit("steer"))
              .children(Icon(h, { name: "arrow-up", size: 14 }), h.span("Steer"))
          )
        : null,

      opts.running
        ? h.div.key("more-hints").class("oa-composer-more-hints").children(
            composerHint(h, {
              id: "oa-composer-hint-queue",
              icon: "corner-down-left",
              name: "Queue",
              sentence:
                opts.dispatchMode === "queue"
                  ? "Enter sends it after this turn."
                  : "⌘Enter sends it after this turn.",
            }),
            composerHint(h, {
              id: "oa-composer-hint-steer",
              icon: "arrow-up",
              name: "Steer",
              sentence:
                opts.dispatchMode === "steer"
                  ? "Enter redirects the turn now."
                  : "⌘Enter redirects the turn now.",
            })
          )
        : null
    )
}
