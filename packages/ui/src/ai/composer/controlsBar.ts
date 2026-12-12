import type { Html } from "effect/ui/html"
import { COMPOSER_FILE_ACCEPT_ATTR, type ComposerDispatchMode } from "@openagentsinc/shared/composer.ts"
import type { OpenAgentsMode } from "@openagentsinc/shared/openagents-mode.ts"
import { Icon } from "../../Icon.ts"
import { WordSwitcher } from "../../WordSwitcher.ts"
import type { OAControlSize, OAVoiceState } from "./types.ts"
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
  readonly showVoice?: boolean | undefined
  readonly openagentsMode?: OpenAgentsMode | undefined
  readonly modeSwitchTestId?: string | undefined
  readonly onChangeOpenAgentsMode?: ((mode: OpenAgentsMode) => Msg) | undefined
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
