import type { Html } from "effect/ui/html"
import { COMPOSER_FILE_ACCEPT_ATTR, type ComposerDispatchMode, type PromptStashEntry } from "@openagentsinc/shared/composer.ts"
import { Icon } from "../../Icon.ts"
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
  const multiSelectedKeys = new Set(
    opts.selectedModels.map((m) => modelTargetKey(m.model, m.providerAccountId, m.runtimeId))
  )
  const isMultiActive = opts.allowMultiModel && opts.selectedModels.length > 1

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
        return ev.shift && opts.allowMultiModel
          ? opts.onToggleMultiModel(target)
          : opts.onSelectModel(target)
      }
      return undefined
    }
    if (opts.search.trim().length === 0 && /^[1-9]$/.test(ev.key)) {
      const jumpIdx = Number(ev.key) - 1
      const target = opts.visibleModels[jumpIdx]
      if (target && !isModelOptionDisabled(target)) {
        return ev.shift && opts.allowMultiModel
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
          Icon(h, { name: "search", size: 13, className: "shrink-0 text-tertiary" }),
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
            ...(opts.allowMultiModel ? { "aria-multiselectable": "true" } : {})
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
                            Icon(h, { name: group.icon, size: 12, className: "shrink-0 opacity-75" }),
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
                                  "data-selected": isSelected ? "true" : "false",
                                  "data-multi-selected":
                                    isMultiActive && isSelected ? "true" : undefined,
                                  "data-highlighted": isHighlighted ? "true" : undefined,
                                  "data-model-id": option.id,
                                  "data-provider-account-id": option.providerAccountId,
                                  "data-runtime-id": option.runtimeId,
                                  "data-testid": `oa-model-option-${flatIndex + 1}`
                                })
                                .prop("disabled", disabled)
                                .on("click", (ev) =>
                                  ev.shift && opts.allowMultiModel
                                    ? opts.onToggleMultiModel(option)
                                    : opts.onSelectModel(option)
                                )
                                .children(
                                  h.span.class("inline-flex min-w-0 flex-1 items-center gap-1.5").children(
                                    h.span
                                      .class("inline-flex w-3.5 shrink-0 items-center justify-center")
                                      .children(
                                        isSelected ? Icon(h, { name: "check", size: 12 }) : null
                                      ),
                                    option.providerIcon === "openagents"
                                      ? Icon(h, { name: "openagents", size: 13, className: "shrink-0 opacity-90" })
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
                              opts.allowMultiModel && !disabled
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
                                        size: 11
                                      })
                                    )
                                : null
                            )
                        })
                      )
                  )
                )
          ),
        opts.allowMultiModel
          ? h.div
              .class("oa-model-picker-multi-footer")
              .attrs({ "data-testid": "oa-model-picker-multi-footer" })
              .children(
                h.span.class("truncate text-[11px] text-tertiary").children(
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
              .class("text-[11px] font-semibold uppercase tracking-wide text-secondary")
              .children("Effort"),
            h.span.class("truncate text-[11px] text-tertiary").children(opts.activeOption.label)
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
                            ? h.span.class("text-[10px] text-tertiary").children("Default")
                            : null,
                          checked ? Icon(h, { name: "check", size: 12 }) : null
                        )
                      )
                  })
                )
            : h.div
                .class("px-2 py-3 text-[11px] leading-4 text-tertiary")
                .children("Effort levels are not configurable for this model."),

          h.div
            .class("oa-model-picker-permissions-footer")
            .attrs({ "data-testid": "oa-model-popover-permissions" })
            .children(
              h.span
                .class("text-[10px] font-semibold uppercase tracking-wide text-tertiary")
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
                      .children(Icon(h, { name: opt.icon, size: 12 }))
                  )
                ),
              h.span.class("truncate text-[11px] text-secondary").children(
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
      h.div.class("text-xs font-medium text-secondary").children("While running (Enter)"),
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
        ),
      h.span.class("text-[11px] leading-4 text-tertiary").children(
        dispatchMode === "queue"
          ? "Enter queues a follow-up; ⌘Enter steers the active turn immediately."
          : "Enter steers immediately; ⌘Enter queues a follow-up for when the turn ends."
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

export const renderComposerFooter = <Msg>(
  h: Html.H<Msg>,
  opts: RenderComposerFooterOpts<Msg>
) => {
  const isDictating = opts.voiceState === "dictating"
  const extendedWorkspaceUi = opts.extendedWorkspaceUi ?? false
  return h.div.key("composer-footer").class("oa-composer-footer").children(
    h.div.class("oa-composer-footer-left"),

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

    h.div.class("oa-composer-footer-right").children(
      primitiveButton(h)
        .class("oa-composer-control")
        .attrs({
          type: "button",
          "data-size": opts.size,
          "data-shrinkable": "true",
          "data-popup-open": opts.modelPickerOpen ? "true" : "false",
          "aria-haspopup": "dialog",
          "aria-expanded": opts.modelPickerOpen ? "true" : "false",
          "aria-label": `Model: ${opts.activeModelOption.label}, effort: ${opts.activeEffortMeta.label}`,
          title: `${opts.activeModelOption.provider} · ${opts.activeModelOption.label}${opts.activeModelOption.supportsEffort !== false ? ` · ${opts.activeEffortMeta.label} effort` : ""}${opts.activeModelOption.executionScope === "local_only" ? " · Local" : ""}`,
          "data-testid": "oa-model-picker-trigger"
        })
        .on("click", () => opts.onToggleModelPicker())
        .children(
          Icon(h, {
            name: opts.activeModelOption.providerIcon,
            size: opts.size === "xs" ? 13 : 14,
            className: "shrink-0 opacity-80"
          }),
          h.span
            .class("truncate max-w-52 text-primary/90")
            .attrs({ "data-testid": "oa-model-picker-label" })
            .children(opts.modelTriggerLabel),
          extendedWorkspaceUi &&
          !opts.isMultiModelMode &&
          opts.activeModelOption.supportsEffort !== false
            ? h.span
                .class("inline-flex shrink-0 items-center gap-1 text-tertiary")
                .attrs({ "data-testid": "oa-model-picker-effort-badge" })
                .children(
                  renderEffortGlyph(h, opts.activeEffortMeta.bars),
                  h.span
                    .class("oa-effort-trigger-text text-[11px]")
                    .children(opts.activeEffortMeta.label)
                )
            : null,
          Icon(h, { name: "chevron-down", size: 11, className: "shrink-0 opacity-55" })
        ),

      h.label
        .class("oa-composer-attach-btn")
        .attrs({
          "data-disabled": opts.submitting || opts.atAttachmentLimit ? "true" : undefined,
          title: opts.atAttachmentLimit
            ? "Attachment limit reached"
            : "Attach images, documents, or code files",
          "data-testid": "oa-attach-image-btn"
        })
        .children(
          h.span.class("oa-composer-file-input").children("Attach image"),
          Icon(h, { name: "paperclip", size: 15 }),
          primitiveInput(h)
            .class("oa-composer-file-input")
            .attrs({
              type: "file",
              accept: COMPOSER_FILE_ACCEPT_ATTR,
              multiple: "",
              "aria-label": "Attach image",
              "data-testid": "oa-attach-image-input"
            })
            .prop("disabled", opts.submitting || opts.atAttachmentLimit)
            .value("")
            .on("change", ({ files }) => opts.onChoseFiles(files))
        ),

      opts.stashEntries.length > 0
        ? primitiveButton(h)
            .class("oa-composer-control")
            .attrs({
              type: "button",
              "data-size": "xs",
              "data-popup-open": opts.stashOpen ? "true" : "false",
              "aria-label": `Stashed prompts (${opts.stashEntries.length})`,
              title: `Stashed prompts (${opts.stashEntries.length}) · ⌘S`,
              "data-testid": "composer-stash-trigger"
            })
            .on("click", () => opts.onToggleStashMenu())
            .children(
              Icon(h, { name: "bookmark", size: 13 }),
              h.span(String(opts.stashEntries.length))
            )
        : null,
      extendedWorkspaceUi
        ? primitiveButton(h)
            .class("oa-composer-voice-btn")
            .attrs({
              type: "button",
              "data-active": isDictating ? "true" : undefined,
              "data-state": isDictating ? "dictating" : undefined,
              "aria-pressed": isDictating ? "true" : "false",
              "aria-label": isDictating ? "Stop voice dictation" : "Voice dictation",
              title: isDictating ? "Stop dictation (⌥Space)" : "Voice dictation (⌥Space)",
              "data-testid": "composer-mic-btn"
            })
            .on("click", () => opts.onClickDictation())
            .children(Icon(h, { name: isDictating ? "mic-off" : "mic", size: 15 }))
        : null,
      extendedWorkspaceUi
        ? primitiveButton(h)
            .class("oa-composer-voice-btn")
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
              title: opts.voiceDuplexActive
                ? "End Live Voice duplex (⌥⇧Space)"
                : "Live Voice duplex (⌥⇧Space)",
              "data-testid": "composer-live-voice-btn"
            })
            .on("click", () => opts.onClickLiveVoice())
            .children(Icon(h, { name: "radio", size: 15 }))
        : null,
      opts.running && opts.hasDraft && !opts.isEditingQueued
        ? h.div.class("flex items-center gap-1.5").children(
            primitiveButton(h)
              .class(
                opts.dispatchMode === "queue"
                  ? "oa-composer-steer-btn"
                  : "oa-composer-queue-btn"
              )
              .attrs({
                type: "button",
                "aria-label": "Queue",
                title:
                  opts.dispatchMode === "queue"
                    ? "Queue follow-up (Enter)"
                    : "Queue follow-up (⌘Enter)",
                "data-testid": "composer-queue",
                "data-default": opts.dispatchMode === "queue" ? "true" : "false"
              })
              .prop("disabled", opts.submitting || opts.isProcessing)
              .on("click", () => opts.onSubmit("queue"))
              .children(Icon(h, { name: "corner-down-left", size: 12 }), h.span("Queue")),
            primitiveButton(h)
              .class(
                opts.dispatchMode === "steer"
                  ? "oa-composer-steer-btn"
                  : "oa-composer-queue-btn"
              )
              .attrs({
                type: "button",
                "aria-label": "Steer",
                title:
                  opts.dispatchMode === "steer"
                    ? "Steer active turn immediately (Enter)"
                    : "Steer active turn immediately (⌘Enter)",
                "data-testid": "composer-steer",
                "data-default": opts.dispatchMode === "steer" ? "true" : "false"
              })
              .prop("disabled", opts.submitting || opts.isProcessing)
              .on("click", () => opts.onSubmit("steer"))
              .children(Icon(h, { name: "arrow-up", size: 12 }), h.span("Steer"))
          )
        : null,
      opts.running
        ? primitiveButton(h)
            .class("oa-composer-send-btn")
            .attrs({
              type: "button",
              "data-running": "true",
              "aria-label": opts.stopAriaLabel ?? "Stop run",
              title: "Stop turn (Esc)",
              "data-testid": opts.stopTestId ?? "oa-stop-btn"
            })
            .on("click", () => opts.onStop())
            .children(h.span.class("oa-composer-stop-square").attrs({ "aria-hidden": "true" }))
        : primitiveButton(h)
            .class("oa-composer-send-btn")
            .attrs({
              type: "button",
              "data-active": opts.canSend ? "true" : "false",
              "aria-label": opts.sendAriaLabel ?? "Send message",
              title: opts.isEditingQueued
                ? "Save queued edit (Enter)"
                : `Send (${opts.defaultRunningActionLabel} while running)`,
              "data-testid": opts.sendTestId ?? "oa-send-btn"
            })
            .prop("disabled", !opts.canSend)
            .on("click", () => opts.onSubmit())
            .children(Icon(h, { name: "arrow-up", size: 15 }))
    )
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

export const renderComposerSubbar = <Msg>(
  h: Html.H<Msg>,
  opts: RenderComposerSubbarOpts<Msg>
) =>
  h.div
    .key("composer-subbar")
    .class("oa-composer-subbar")
    .attrs({
      "data-slot": "composer-subbar",
      "data-testid": "oa-composer-subbar"
    })
    .children(
      opts.allowTargetHandoff && opts.handoffMenuOpen
        ? h.div
            .class("oa-composer-popover oa-handoff-popover")
            .attrs({
              role: "menu",
              "aria-label": "Hand off execution target",
              "data-testid": "oa-handoff-target-popover"
            })
            .children(
              h.div
                .class("px-2.5 pb-1.5 pt-2 text-[11px] font-medium text-secondary")
                .children("Move thread & git branch"),
              primitiveButton(h)
                .class("oa-composer-model-row")
                .attrs({
                  type: "button",
                  role: "menuitemradio",
                  "aria-checked": opts.executionTarget !== "desktop" ? "true" : "false",
                  "data-selected": opts.executionTarget !== "desktop" ? "true" : "false",
                  "data-testid": "oa-handoff-option-cloud"
                })
                .on("click", () => opts.onPickHandoffTarget("cloud"))
                .children(
                  h.span.class("inline-flex min-w-0 flex-1 items-center gap-2").children(
                    Icon(h, { name: "cloud", size: 13, className: "shrink-0 opacity-75" }),
                    h.span.class("truncate font-medium").children("Cloud Sandbox")
                  ),
                  opts.executionTarget !== "desktop" ? Icon(h, { name: "check", size: 12 }) : null
                ),
              ...(opts.onlineDesktopHosts.length > 0
                ? opts.onlineDesktopHosts.map((host) => {
                    const isCurrent =
                      opts.executionTarget === "desktop" && opts.desktopHostId === host.id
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
                      .on("click", () => opts.onPickHandoffTarget("desktop", host.id))
                      .children(
                        h.span.class("inline-flex min-w-0 flex-1 items-center gap-2").children(
                          Icon(h, { name: "laptop", size: 13, className: "shrink-0 opacity-75" }),
                          h.span.class("truncate font-medium").children(host.label)
                        ),
                        isCurrent ? Icon(h, { name: "check", size: 12 }) : null
                      )
                  })
                : [
                    h.div
                      .class("px-2.5 py-2 text-[11px] text-tertiary")
                      .attrs({ "data-testid": "oa-handoff-no-desktop" })
                      .children("No desktop workstation online")
                  ])
            )
        : null,

      opts.permissionsOpen
        ? h.div
            .class("oa-composer-popover oa-permissions-popover-right")
            .attrs({
              role: "menu",
              "aria-label": "Permissions menu",
              "data-testid": "oa-permissions-popover"
            })
            .children(
              renderPermissionsSection(
                h,
                opts.resolvedMode,
                opts.previewMode,
                opts.dispatchMode,
                opts.onSelectRuntimeMode,
                opts.onHoverRuntimeMode,
                opts.onSelectDispatchMode
              )
            )
        : null,

      h.div.class("oa-composer-subbar-left").children(
        primitiveButton(h)
          .class("oa-composer-subbar-btn")
          .attrs({
            type: "button",
            title: "Configure sandbox environment & repositories",
            "data-testid": opts.envTestId ?? "oa-context-env-btn"
          })
          .on("click", () => opts.onClickEnvironments())
          .children(
            Icon(h, { name: "cloud", size: 12, className: "shrink-0 opacity-70" }),
            h.span
              .class("truncate max-w-48")
              .children(opts.environmentLabel ?? "Local workspace"),
            opts.branchLabel
              ? h.span
                  .class(
                    "oa-composer-branch inline-flex shrink-0 items-center gap-1 truncate font-mono text-[11px] text-tertiary"
                  )
                  .children(
                    Icon(h, { name: "git-branch", size: 11 }),
                    h.span(opts.branchLabel)
                  )
              : null
          ),

        opts.allowTargetHandoff
          ? h.span.class("oa-composer-subbar-dot").attrs({ "aria-hidden": "true" }).children("·")
          : null,

        opts.allowTargetHandoff
          ? primitiveButton(h)
              .class("oa-composer-subbar-btn")
              .attrs({
                type: "button",
                "data-popup-open": opts.handoffMenuOpen ? "true" : "false",
                "aria-haspopup": "menu",
                "aria-expanded": opts.handoffMenuOpen ? "true" : "false",
                title: "Hand off thread between Cloud Sandbox and Desktop workstation",
                "data-testid": "oa-handoff-target-trigger"
              })
              .on("click", () => opts.onToggleHandoffMenu())
              .children(
                Icon(h, {
                  name: opts.executionTarget === "desktop" ? "laptop" : "cloud",
                  size: 12,
                  className: "shrink-0 opacity-70"
                }),
                h.span.class("truncate max-w-36").children(opts.activeTargetLabel),
                Icon(h, { name: "chevron-down", size: 10, className: "shrink-0 opacity-55" })
              )
          : null
      ),

      h.div.class("oa-composer-subbar-right").children(
        primitiveButton(h)
          .class("oa-composer-subbar-btn")
          .attrs({
            type: "button",
            "data-popup-open": opts.permissionsOpen ? "true" : "false",
            "aria-haspopup": "menu",
            "aria-expanded": opts.permissionsOpen ? "true" : "false",
            title: "Permissions & running dispatch mode",
            "data-testid": "oa-permissions-trigger"
          })
          .on("click", () => opts.onTogglePermissions())
          .children(
            Icon(h, { name: opts.activeMode.icon, size: 12, className: "shrink-0 opacity-75" }),
            h.span.class("truncate").children(opts.activeMode.label),
            Icon(h, { name: "chevron-down", size: 10, className: "shrink-0 opacity-55" })
          )
      )
    )
