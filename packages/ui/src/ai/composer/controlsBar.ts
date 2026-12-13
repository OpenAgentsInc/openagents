import type { Html } from "effect/ui/html"
import { COMPOSER_FILE_ACCEPT_ATTR, type ComposerDispatchMode } from "@openagentsinc/shared/composer.ts"
import type { OpenAgentsMode } from "@openagentsinc/shared/openagents-mode.ts"
import { Icon } from "../../Icon.ts"
import { WordSwitcher } from "../../WordSwitcher.ts"
import type { OAComposerToolOption, OAControlSize, OAModelOption, OAVoiceState } from "./types.ts"
import { primitiveButton, primitiveInput } from "../../primitives/ControlPrimitives.ts"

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
  readonly voiceState: OAVoiceState
  readonly voiceDuplexActive: boolean
  readonly sendAriaLabel?: string | undefined
  readonly stopAriaLabel?: string | undefined
  readonly sendTestId?: string | undefined
  readonly stopTestId?: string | undefined
  readonly sendDisabled?: boolean | undefined
  /** Why attaching is off. Unset when attaching works. */
  readonly attachDisabledReason?: string | undefined
  /** When true (e.g. Desktop), `+` opens a 2-item attach menu (file or working folder). */
  readonly allowFolderAttach?: boolean | undefined
  readonly attachMenuOpen?: boolean | undefined
  readonly attachInputId?: string | undefined
  readonly showModeSwitcher?: boolean | undefined
  readonly showModelPicker?: boolean | undefined
  readonly showToolsPicker?: boolean | undefined
  readonly showVoice?: boolean | undefined
  readonly models?: ReadonlyArray<OAModelOption> | undefined
  readonly selectedModelId?: string | undefined
  readonly modelMenuOpen?: boolean | undefined
  readonly tools?: ReadonlyArray<OAComposerToolOption> | undefined
  readonly disabledToolIds?: ReadonlyArray<string> | undefined
  readonly toolsMenuOpen?: boolean | undefined
  readonly connectorsHref?: string | undefined
  readonly openagentsMode?: OpenAgentsMode | undefined
  readonly modeSwitchTestId?: string | undefined
  readonly onChangeOpenAgentsMode?: ((mode: OpenAgentsMode) => Msg) | undefined
  readonly onToggleModelMenu?: (() => Msg) | undefined
  readonly onSelectModel?: ((model: OAModelOption) => Msg) | undefined
  readonly onToggleToolsMenu?: (() => Msg) | undefined
  readonly onToggleToolOption?: ((toolId: string) => Msg) | undefined
  readonly onSetAllToolsEnabled?: ((enabled: boolean) => Msg) | undefined
  readonly onToggleAttachMenu?: (() => Msg) | undefined
  readonly onPickFolder?: (() => Msg) | undefined
  readonly onChoseFiles: (files: ReadonlyArray<File>) => Msg
  readonly onClickVoice: () => Msg
  readonly onSubmit: (overrideAction?: ComposerDispatchMode) => Msg
  readonly onStop: () => Msg
}

/**
 * Control 1 of 4: `+` Attach (file/image; on desktop also allows picking a working folder).
 */
export const renderComposerAttach = <Msg>(
  h: Html.H<Msg>,
  opts: RenderComposerFooterOpts<Msg>
) => {
  const attachDisabled =
    opts.submitting || opts.atAttachmentLimit || opts.attachDisabledReason !== undefined
  const title =
    opts.attachDisabledReason ?? (opts.atAttachmentLimit ? "Attachment limit reached" : "Attach")
  const inputId = opts.attachInputId ?? "oa-composer-file-input"
  const fileInput = primitiveInput(h)
    .class("oa-composer-file-input")
    .attrs({
      id: inputId,
      type: "file",
      accept: COMPOSER_FILE_ACCEPT_ATTR,
      multiple: "",
      "aria-label": "Attach image",
      "data-testid": "oa-attach-image-input"
    })
    .prop("disabled", attachDisabled)
    .value("")
    .on("change", ({ files }) => opts.onChoseFiles(files))

  if (opts.allowFolderAttach && opts.onToggleAttachMenu && opts.onPickFolder) {
    const menuOpen = opts.attachMenuOpen === true
    return h.div
      .key("composer-attach")
      .class("oa-composer-attach-wrap")
      .children(
        fileInput,
        primitiveButton(h)
          .class("oa-composer-attach")
          .attrs({
            type: "button",
            "data-disabled": attachDisabled ? "true" : "false",
            "aria-label": "Attach",
            "aria-haspopup": "menu",
            "aria-expanded": menuOpen ? "true" : "false",
            title,
            "data-testid": "oa-attach-image-btn"
          })
          .on("click", () => opts.onToggleAttachMenu!())
          .children(Icon(h, { name: "plus", size: 16 })),
        menuOpen
          ? h.div
              .key("composer-attach-menu")
              .class("oa-composer-attach-menu")
              .attrs({
                role: "menu",
                "aria-label": "Attach",
                "data-testid": "oa-attach-menu"
              })
              .children(
                h.label
                  .class("oa-composer-attach-menu-item")
                  .attrs({
                    for: attachDisabled ? undefined : inputId,
                    role: "menuitem",
                    "data-disabled": attachDisabled ? "true" : "false",
                    title,
                    "data-testid": "oa-attach-file-item"
                  })
                  .children(
                    Icon(h, { name: "paperclip", size: 14 }),
                    h.span("Attach file or image")
                  ),
                primitiveButton(h)
                  .class("oa-composer-attach-menu-item")
                  .attrs({
                    type: "button",
                    role: "menuitem",
                    "data-testid": "oa-attach-folder-btn"
                  })
                  .on("click", () => opts.onPickFolder!())
                  .children(
                    Icon(h, { name: "folder", size: 14 }),
                    h.span("Choose working folder")
                  )
              )
          : null
      )
  }

  return h.label
    .key("composer-attach")
    .class("oa-composer-attach")
    .attrs({
      "data-disabled": attachDisabled ? "true" : "false",
      title,
      "data-testid": "oa-attach-image-btn"
    })
    .children(Icon(h, { name: "plus", size: 16 }), fileInput)
}

/**
 * Inline Darklit 2-word mode switcher (`Local | Cloud`, #14601 U1, DESIGN-BIBLE.md §5.2).
 * Built on the kit `WordSwitcher` (tablist + arrow keys, zero heavy global banner).
 */
export const renderComposerModeSwitcher = <Msg>(
  h: Html.H<Msg>,
  opts: RenderComposerFooterOpts<Msg>
) => {
  if (!opts.showModeSwitcher || !opts.onChangeOpenAgentsMode) return null
  const activeMode: OpenAgentsMode = opts.openagentsMode ?? "local"
  return h.div
    .key("composer-mode-switch")
    .class("oa-composer-mode-wrap")
    .children(
      WordSwitcher(h, {
        key: "composer-openagents-mode",
        label: "OpenAgents mode",
        words: [
          { value: "local", word: "Local" },
          { value: "cloud", word: "Cloud" }
        ],
        value: activeMode,
        onSelect: (mode) => opts.onChangeOpenAgentsMode!(mode),
        className: "oa-composer-mode-switcher",
        testId: opts.modeSwitchTestId ?? "oa-composer-mode"
      })
    )
}

/**
 * Compact Darklit inline tools picker (`wrench` + tabular enabled count) + upward popover menu.
 */
export const renderComposerToolsPicker = <Msg>(
  h: Html.H<Msg>,
  opts: RenderComposerFooterOpts<Msg>
) => {
  if (!opts.showToolsPicker) return null
  const tools = opts.tools ?? []
  const disabledSet = new Set(opts.disabledToolIds ?? [])
  const enabledCount = tools.reduce((acc, t) => (disabledSet.has(t.id) ? acc : acc + 1), 0)
  const menuOpen = opts.toolsMenuOpen === true
  const label = `Tools (${enabledCount})`
  return h.div
    .key("composer-tools-picker")
    .class("oa-composer-tools-wrap")
    .children(
      primitiveButton(h)
        .class("oa-composer-tools-btn")
        .attrs({
          type: "button",
          "aria-label": label,
          "aria-haspopup": "menu",
          "aria-expanded": menuOpen ? "true" : "false",
          title: label,
          "data-testid": "oa-composer-tools-trigger"
        })
        .on("click", () => (opts.onToggleToolsMenu ? opts.onToggleToolsMenu() : undefined))
        .children(
          Icon(h, { name: "wrench", size: 14 }),
          h.span.class("oa-composer-tools-count").children(String(enabledCount))
        ),
      menuOpen
        ? h.div
            .key("composer-tools-menu")
            .class("oa-composer-tools-menu")
            .attrs({
              role: "menu",
              "aria-label": "Tools",
              "data-testid": "oa-composer-tools-menu"
            })
            .children(
              tools.length === 0
                ? h.div
                    .class("oa-composer-tools-empty")
                    .attrs({ "data-testid": "oa-composer-tools-empty" })
                    .children("No tools")
                : h.div
                    .class("oa-composer-tools-list")
                    .attrs({ "data-testid": "oa-composer-tools-list" })
                    .children(
                      ...tools.map((tool) => {
                        const checked = !disabledSet.has(tool.id)
                        return primitiveButton(h)
                          .key(tool.id)
                          .class("oa-composer-tools-item")
                          .attrs({
                            type: "button",
                            role: "menuitemcheckbox",
                            "aria-checked": checked ? "true" : "false",
                            "data-checked": checked ? "true" : undefined,
                            "data-testid": `oa-composer-tool-option-${tool.id}`
                          })
                          .on("click", () =>
                            opts.onToggleToolOption ? opts.onToggleToolOption(tool.id) : undefined
                          )
                          .children(
                            h.span.class("oa-composer-tools-item-label").children(tool.label),
                            h.span.class("oa-composer-tools-item-right").children(
                              tool.source
                                ? h.span.class("oa-composer-tools-item-source").children(tool.source)
                                : null,
                              checked ? Icon(h, { name: "check", size: 14 }) : null
                            )
                          )
                      })
                    ),
              tools.length > 0 || opts.connectorsHref
                ? h.div.class("oa-composer-tools-footer").children(
                    tools.length > 0
                      ? h.span.class("oa-composer-tools-footer-left").children(
                          primitiveButton(h)
                            .class("oa-composer-tools-action")
                            .attrs({
                              type: "button",
                              "data-testid": "oa-composer-tools-all"
                            })
                            .on("click", () =>
                              opts.onSetAllToolsEnabled
                                ? opts.onSetAllToolsEnabled(true)
                                : undefined
                            )
                            .children("All"),
                          primitiveButton(h)
                            .class("oa-composer-tools-action")
                            .attrs({
                              type: "button",
                              "data-testid": "oa-composer-tools-none"
                            })
                            .on("click", () =>
                              opts.onSetAllToolsEnabled
                                ? opts.onSetAllToolsEnabled(false)
                                : undefined
                            )
                            .children("None")
                        )
                      : h.span(),
                    opts.connectorsHref
                      ? h.a
                          .class("oa-composer-tools-link")
                          .attrs({
                            href: opts.connectorsHref,
                            "data-testid": "oa-composer-tools-connectors"
                          })
                          .children("Connectors")
                      : null
                  )
                : null
            )
        : null
    )
}

/**
 * Compact Darklit inline model picker chip + upward popover menu.
 * Displays `shortLabel` (e.g. `"PQ4A"`) in the composer pill when selected,
 * and full model names (`"Psionic Qwen 4 Abliterated"`) inside the menu.
 */
export const renderComposerModelPicker = <Msg>(
  h: Html.H<Msg>,
  opts: RenderComposerFooterOpts<Msg>
) => {
  if (!opts.showModelPicker || !opts.models || opts.models.length === 0) return null
  const activeOption =
    opts.models.find((m) => m.id === opts.selectedModelId) ?? opts.models[0]!
  const pillLabel = activeOption.shortLabel?.trim() || activeOption.label
  const menuOpen = opts.modelMenuOpen === true
  return h.div
    .key("composer-model-picker")
    .class("oa-composer-model-wrap")
    .children(
      primitiveButton(h)
        .class("oa-composer-model-btn")
        .attrs({
          type: "button",
          "aria-label": `Model: ${activeOption.label}`,
          "aria-haspopup": "menu",
          "aria-expanded": menuOpen ? "true" : "false",
          title: activeOption.label,
          "data-testid": "oa-composer-model-trigger"
        })
        .on("click", () => (opts.onToggleModelMenu ? opts.onToggleModelMenu() : undefined))
        .children(
          activeOption.providerIcon === "lock"
            ? Icon(h, { name: "lock", size: 14 })
            : null,
          h.span.class("oa-composer-model-pill-label").children(pillLabel),
          Icon(h, { name: "chevron-down", size: 14 })
        ),
      menuOpen
        ? h.div
            .key("composer-model-menu")
            .class("oa-composer-model-menu")
            .attrs({
              role: "menu",
              "aria-label": "Models",
              "data-testid": "oa-composer-model-menu"
            })
            .children(
              ...opts.models.map((opt) => {
                const isSelected = opt.id === activeOption.id
                const metaLine = opt.badge ?? opt.provider
                const abbr = opt.shortLabel?.trim() ?? ""
                return primitiveButton(h)
                  .key(opt.id)
                  .class("oa-composer-model-menu-item")
                  .attrs({
                    type: "button",
                    role: "menuitemradio",
                    "aria-checked": isSelected ? "true" : "false",
                    "data-selected": isSelected ? "true" : undefined,
                    "data-disabled": opt.disabled === true ? "true" : undefined,
                    "data-testid": `oa-composer-model-option-${opt.id}`
                  })
                  .prop("disabled", opt.disabled === true)
                  .on("click", () => (opts.onSelectModel ? opts.onSelectModel(opt) : undefined))
                  .children(
                    h.span.class("oa-composer-model-item-copy").children(
                      h.span.class("oa-composer-model-item-name").children(
                        opt.providerIcon === "lock"
                          ? [Icon(h, { name: "lock", size: 14 }), h.span(opt.label)]
                          : opt.label
                      ),
                      metaLine.length > 0
                        ? h.span.class("oa-composer-model-item-meta").children(metaLine)
                        : null
                    ),
                    h.span.class("oa-composer-model-item-right").children(
                      abbr.length > 0
                        ? h.span.class("oa-composer-model-item-abbr").children(abbr)
                        : null,
                      isSelected ? Icon(h, { name: "check", size: 14 }) : null
                    )
                  )
              })
            )
        : null
    )
}

/**
 * Control 3 of 4: `waveform` Voice/Dictation toggle (inline inside the active chat).
 */
export const renderComposerVoiceButton = <Msg>(
  h: Html.H<Msg>,
  opts: RenderComposerFooterOpts<Msg>
) => {
  if (opts.showVoice === false) return null
  const isDictating = opts.voiceState === "dictating"
  const active =
    isDictating ||
    opts.voiceDuplexActive ||
    opts.voiceState === "listening" ||
    opts.voiceState === "thinking" ||
    opts.voiceState === "speaking"
  const label = isDictating ? "Stop dictation" : active ? "Stop voice" : "Voice"
  return primitiveButton(h)
    .key("composer-voice")
    .class("oa-composer-voice")
    .attrs({
      type: "button",
      "data-active": active ? "true" : undefined,
      "data-state": active ? opts.voiceState : undefined,
      "aria-pressed": active ? "true" : "false",
      "aria-label": label,
      title: label,
      "data-testid": "oa-composer-voice"
    })
    .on("click", () => opts.onClickVoice())
    .children(Icon(h, { name: "audio-lines", size: 16 }))
}

/**
 * Control 4 of 4: `↑` Send / `■` Stop.
 * While running, `■` stops the active turn; if the user types a follow-up draft,
 * `↑` also appears to send it using the running default (queue or steer).
 */
export const renderComposerActions = <Msg>(
  h: Html.H<Msg>,
  opts: RenderComposerFooterOpts<Msg>
) => {
  const sendWhileRunning = opts.running && opts.hasDraft && !opts.isEditingQueued
  const showSend = !opts.running || sendWhileRunning
  return h.div.key("composer-actions").class("oa-composer-actions").children(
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
