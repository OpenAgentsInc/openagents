import { Effect, Queue, Schema, Stream } from "effect"
import { Component, Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Icon } from "../Icon.ts"
import { RingGlyph } from "../RingGlyph.ts"
import type { UiSlot } from "../types.ts"
import { ArcadeActivityIndicator } from "./ArcadeActivityIndicator.ts"

const userAvatarAssetUrl = (() => {
  try {
    return new URL("../../assets/arcade-user-face.png", import.meta.url).href
  } catch {
    return ""
  }
})()

const faerieAvatarAssetUrl = (() => {
  try {
    return new URL("../../assets/arcade-faerie.png", import.meta.url).href
  } catch {
    return ""
  }
})()

export const AttachArcadeAnimatedTyping = Mount.makeStream(
  "openagents/AttachArcadeAnimatedTyping",
  {
    args: {
      messages: Schema.Array(Schema.String),
      charIntervalMs: Schema.Number,
      startDelayMs: Schema.Number,
      cursorBlinkMs: Schema.Number
    }
  },
  (hostEl: HTMLElement, props) =>
    Stream.callback<"complete">((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined") return () => {}
          const textNode = hostEl.querySelector<HTMLElement>(".oa-arcade-typing-text")
          const cursorNode = hostEl.querySelector<HTMLElement>(".oa-arcade-typing-cursor")
          if (!textNode || !cursorNode) return () => {}

          const fullText = props.messages.join("")
          const reducedMotion =
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches

          if (reducedMotion || fullText.length === 0) {
            textNode.textContent = fullText
            cursorNode.setAttribute("data-visible", "false")
            hostEl.setAttribute("data-typing-complete", "true")
            Queue.offerUnsafe(queue, "complete")
            return () => {}
          }

          textNode.textContent = ""
          hostEl.setAttribute("data-typing-complete", "false")
          let msgIdx = 0
          let charIdx = 0
          let accumulated = ""
          let cursorVisible = true
          let typingTimer: ReturnType<typeof setTimeout> | null = null
          let blinkTimer: ReturnType<typeof setInterval> | null = null

          const stepTyping = () => {
            const currentMsg = props.messages[msgIdx] ?? ""
            if (charIdx < currentMsg.length) {
              accumulated += currentMsg.charAt(charIdx)
              charIdx += 1
              textNode.textContent = accumulated
              typingTimer = setTimeout(stepTyping, Math.max(4, props.charIntervalMs))
            } else if (msgIdx + 1 < props.messages.length) {
              msgIdx += 1
              charIdx = 0
              typingTimer = setTimeout(stepTyping, Math.max(4, props.charIntervalMs))
            } else {
              if (blinkTimer !== null) {
                clearInterval(blinkTimer)
                blinkTimer = null
              }
              cursorNode.setAttribute("data-visible", "false")
              hostEl.setAttribute("data-typing-complete", "true")
              Queue.offerUnsafe(queue, "complete")
            }
          }

          cursorNode.setAttribute("data-visible", "true")
          blinkTimer = setInterval(() => {
            cursorVisible = !cursorVisible
            cursorNode.setAttribute("data-visible", cursorVisible ? "true" : "false")
          }, Math.max(80, props.cursorBlinkMs))

          typingTimer = setTimeout(stepTyping, Math.max(0, props.startDelayMs))

          return () => {
            if (typingTimer !== null) clearTimeout(typingTimer)
            if (blinkTimer !== null) clearInterval(blinkTimer)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export interface ArcadeAnimatedTypingOptions<Msg> {
  readonly key?: string | undefined
  readonly messages: ReadonlyArray<string>
  readonly charIntervalMs?: number | undefined
  readonly startDelayMs?: number | undefined
  readonly cursorBlinkMs?: number | undefined
  readonly onComplete?: Msg | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Port of `OpenAgentsInc/arcade` `Faerie/AnimatedTyping`: multi-message
 * streaming typewriter with `250 ms` `#8ea960` blinking cursor.
 */
export const ArcadeAnimatedTyping = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeAnimatedTypingOptions<Msg>
) => {
  const fullText = options.messages.join("")
  const cls = options.className
    ? `oa-arcade-typing ${options.className}`
    : "oa-arcade-typing"

  const node = h.p
    .class(cls)
    .attrs({
      "data-typing-complete": "false",
      "data-testid": options.testId
    })
    .onMount(
      AttachArcadeAnimatedTyping({
        messages: [...options.messages],
        charIntervalMs: options.charIntervalMs ?? 24,
        startDelayMs: options.startDelayMs ?? 40,
        cursorBlinkMs: options.cursorBlinkMs ?? 250
      }).pipe(
        Mount.map((ev) =>
          ev === "complete" && options.onComplete !== undefined
            ? options.onComplete
            : Component.noop
        )
      )
    )
    .children(
      h.span.class("oa-arcade-typing-text").children(fullText),
      h.span
        .class("oa-arcade-typing-cursor")
        .attrs({ "aria-hidden": "true", "data-visible": "false" })
        .children("|")
    )

  return options.key !== undefined ? node.key(options.key) : node
}

export const AttachArcadeCopyClipboard = Mount.makeStream(
  "openagents/AttachArcadeCopyClipboard",
  { args: { text: Schema.String } },
  (hostEl: HTMLElement, props) =>
    Stream.callback<"copied">((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined") return () => {}
          let resetTimer: ReturnType<typeof setTimeout> | null = null
          const onClick = () => {
            try {
              void navigator?.clipboard?.writeText?.(props.text)
            } catch {
              // ignore restricted clipboard environments
            }
            hostEl.setAttribute("data-copied", "true")
            Queue.offerUnsafe(queue, "copied")
            if (resetTimer !== null) clearTimeout(resetTimer)
            resetTimer = setTimeout(() => {
              hostEl.setAttribute("data-copied", "false")
            }, 1400)
          }
          hostEl.addEventListener("click", onClick)
          return () => {
            if (resetTimer !== null) clearTimeout(resetTimer)
            hostEl.removeEventListener("click", onClick)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export interface ArcadeCopyButtonOptions<Msg> {
  readonly key?: string | undefined
  readonly text: string
  readonly copied?: boolean | undefined
  readonly ariaLabel?: string | undefined
  readonly onCopy?: Msg | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Port of `OpenAgentsInc/arcade` `Faerie/CopyButton`: accessible clipboard copy
 * trigger with crisp icon feedback.
 */
export const ArcadeCopyButton = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeCopyButtonOptions<Msg>
) => {
  const cls = options.className
    ? `oa-arcade-copy-btn ${options.className}`
    : "oa-arcade-copy-btn"

  const node = h.button
    .class(cls)
    .attrs({
      type: "button",
      "aria-label": options.ariaLabel ?? "Copy message",
      "data-copied": options.copied ? "true" : "false",
      "data-testid": options.testId
    })
    .onMount(
      AttachArcadeCopyClipboard({ text: options.text }).pipe(
        Mount.map((ev) =>
          ev === "copied" && options.onCopy !== undefined ? options.onCopy : Component.noop
        )
      )
    )
    .children(
      Icon(h, {
        name: options.copied ? "check" : "copy",
        size: 16
      })
    )

  return options.key !== undefined ? node.key(options.key) : node
}

export interface ArcadeFaerieMessageOptions<Msg> {
  readonly key?: string | undefined
  readonly sender: "user" | "faerie"
  readonly message: string
  readonly avatarUrl?: string | undefined
  readonly timestamp?: string | undefined
  readonly loading?: boolean | undefined
  readonly streaming?: boolean | undefined
  readonly showCopy?: boolean | undefined
  readonly onCopy?: Msg | undefined
  readonly onStreamComplete?: Msg | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Pixel-faithful port of `OpenAgentsInc/arcade` `Faerie/Message`:
 * full-width flat rows (`transparent` user, `#1c1c1d` Faerie), `30×30` original
 * `face.png` / `faerie.png` avatars, `16px` white text, and `ArcadeActivityIndicator`
 * loading state.
 */
export const ArcadeFaerieMessage = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeFaerieMessageOptions<Msg>
) => {
  const isFaerie = options.sender === "faerie"
  const isLoading = options.loading === true || options.message === "LOADING"
  const resolvedAvatar =
    options.avatarUrl ?? (isFaerie ? faerieAvatarAssetUrl : userAvatarAssetUrl)
  const cls = options.className
    ? `oa-arcade-faerie-msg ${options.className}`
    : "oa-arcade-faerie-msg"

  const avatar = h.span
    .class("oa-arcade-faerie-avatar")
    .attrs({ "aria-hidden": "true", "data-sender": options.sender })
    .children(
      resolvedAvatar.length > 0
        ? h.img.class("oa-arcade-faerie-avatar-img").attrs({
            src: resolvedAvatar,
            width: "30",
            height: "30",
            alt: ""
          })
        : isFaerie
          ? Icon(h, { name: "sparkles", size: 16 })
          : RingGlyph(h, { state: "person", size: 12, decorative: true })
    )

  const body = isLoading
    ? h.div
        .class("oa-arcade-faerie-loading")
        .attrs({ role: "status", "aria-label": "Thinking" })
        .children(ArcadeActivityIndicator(h, { type: "small", size: 22, strokeWidth: 2.5, label: "Thinking" }))
    : options.streaming
      ? ArcadeAnimatedTyping(h, {
          messages: [options.message],
          onComplete: options.onStreamComplete
        })
      : h.p.class("oa-arcade-faerie-text").children(options.message)

  const node = h.article
    .class(cls)
    .attrs({
      "data-sender": options.sender,
      "data-loading": isLoading ? "true" : "false",
      "data-testid": options.testId
    })
    .children(
      avatar,
      h.div.class("oa-arcade-faerie-body").children(
        body,
        options.timestamp || options.showCopy
          ? h.div.class("oa-arcade-faerie-meta").children(
              options.timestamp
                ? h.span.class("oa-arcade-faerie-time").children(options.timestamp)
                : h.span,
              options.showCopy && !isLoading
                ? ArcadeCopyButton(h, {
                    text: options.message,
                    onCopy: options.onCopy
                  })
                : null
            )
          : null
      )
    )

  return options.key !== undefined ? node.key(options.key) : node
}

export interface ArcadeFaerieComposerOptions<Msg> {
  readonly key?: string | undefined
  readonly value: string
  readonly placeholder?: string | undefined
  readonly recording?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly multiline?: boolean | undefined
  readonly onInput: (value: string) => Msg | undefined
  readonly onSubmit: Msg
  readonly onToggleRecording?: Msg | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Pixel-faithful port of `OpenAgentsInc/arcade` `Faerie/MessageInput`:
 * flat full-width `overlay20` bar, `40×40` voice button, `40px` `overlay20` pill
 * input (`placeholder: #06b6d4`), and `40×40` `#0891b2` (`cyan600`) circular send
 * button with `#cffafe` (`cyan100`) `arrow-up` icon.
 */
export const ArcadeFaerieComposer = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeFaerieComposerOptions<Msg>
) => {
  const testId = options.testId ?? "arcade-faerie-composer"
  const placeholder = options.placeholder ?? "Ask anything"
  const canSend = !options.disabled && options.value.trim().length > 0
  const cls = options.className
    ? `oa-arcade-composer ${options.className}`
    : "oa-arcade-composer"

  let micBtn = h.button
    .class("oa-arcade-composer-mic")
    .attrs({
      type: "button",
      "aria-label": options.recording ? "Stop voice" : "Start voice",
      "aria-pressed": options.recording ? "true" : "false",
      "data-recording": options.recording ? "true" : "false",
      "data-testid": `${testId}-mic`
    })
    .prop("disabled", Boolean(options.disabled))
    .children(
      Icon(h, {
        name: options.recording ? "audio-lines" : "mic",
        size: 16
      })
    )

  if (options.onToggleRecording !== undefined && !options.disabled) {
    micBtn = micBtn.on("click", options.onToggleRecording)
  }

  const inputControl = options.multiline
    ? h.textarea
        .class("oa-arcade-composer-input")
        .attrs({
          rows: "1",
          placeholder,
          "aria-label": placeholder,
          "data-testid": `${testId}-input`
        })
        .prop("disabled", Boolean(options.disabled))
        .value(options.value)
        .on("input", ({ value }) => options.onInput(value))
        .on("keydown", (evt) => {
          if (evt.key === "Enter" && !evt.shift && !evt.composing && canSend) {
            return options.onSubmit
          }
          return undefined
        })
    : h.input
        .class("oa-arcade-composer-input")
        .attrs({
          type: "text",
          placeholder,
          "aria-label": placeholder,
          "data-testid": `${testId}-input`
        })
        .prop("disabled", Boolean(options.disabled))
        .value(options.value)
        .on("input", ({ value }) => options.onInput(value))
        .on("keydown", (evt) => {
          if (evt.key === "Enter" && !evt.composing && canSend) {
            return options.onSubmit
          }
          return undefined
        })

  let sendBtn = h.button
    .class("oa-arcade-composer-send")
    .attrs({
      type: "button",
      "aria-label": "Send message",
      "data-testid": `${testId}-send`
    })
    .prop("disabled", !canSend)
    .children(Icon(h, { name: "arrow-up", size: 20 }))

  if (canSend) {
    sendBtn = sendBtn.on("click", options.onSubmit)
  }

  const node = h.div
    .class(cls)
    .attrs({
      "data-recording": options.recording ? "true" : "false",
      "data-disabled": options.disabled ? "true" : undefined,
      "data-testid": testId
    })
    .children(micBtn, inputControl, sendBtn)

  return options.key !== undefined ? node.key(options.key) : node
}

export interface ArcadeSolidScreenOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly justify?: "space-between" | "flex-start" | "flex-end" | "center" | undefined
  readonly children: UiSlot<Msg, R>
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Port of `OpenAgentsInc/arcade` `Faerie/SolidScreen`: full-height `#030303`
 * obsidian stage layout container.
 */
export const ArcadeSolidScreen = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ArcadeSolidScreenOptions<Msg, R>
) => {
  const justify = options.justify ?? "space-between"
  const cls = options.className
    ? `oa-arcade-solid-screen ${options.className}`
    : "oa-arcade-solid-screen"
  const node = h.section
    .class(cls)
    .attrs({
      "data-justify": justify,
      "data-testid": options.testId
    })
    .children(options.children)

  return options.key !== undefined ? node.key(options.key) : node
}
