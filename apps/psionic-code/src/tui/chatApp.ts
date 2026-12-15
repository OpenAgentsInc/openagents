/**
 * Layer 7 — Interactive `@opentui/core` chat application for Psionic Code.
 *
 * Supports two OpenTUI modes:
 * - Default (`split-footer`): Native terminal scrollback (`writeToScrollback`) paired with a
 *   pinned live interactive composer & status footer (`screenMode: "split-footer"`).
 * - Fullscreen (`--fullscreen`): Alternate-screen scrollable transcript (`ScrollBoxRenderable`)
 *   with live in-place streaming `MarkdownRenderable` updates (`screenMode: "alternate-screen"`).
 */
import {
  BoxRenderable,
  InputRenderable,
  InputRenderableEvents,
  MarkdownRenderable,
  ScrollBoxRenderable,
  TextRenderable,
  createCliRenderer,
  type CliRenderer,
  type KeyEvent,
  type SyntaxStyle
} from "@opentui/core"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import {
  ChatTurnEvent,
  DEFAULT_SYSTEM_PROMPT,
  resolveChatEndpoint,
  type ChatEndpoint
} from "../chat/provider.ts"
import { ChatSession } from "../chat/session.ts"
import { PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../version.ts"
import {
  DARKLIT_PSIONIC_THEME,
  createPsionicSyntaxStyle,
  type PsionicThemeTokens
} from "./theme.ts"

export interface LaunchChatTuiOptions {
  readonly baseUrl?: string | undefined
  readonly model?: string | undefined
  readonly apiKey?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly fullscreen?: boolean | undefined
  readonly theme?: PsionicThemeTokens | undefined
}

const SPLIT_FOOTER_HEIGHT = 7
const CTRL_C_EXIT_WINDOW_MS = 1800

function compactPreview(text: string, maxChars = 88): string {
  const collapsed = text.replace(/\s+/g, " ").trim()
  if (collapsed.length <= maxChars) return collapsed
  return `…${collapsed.slice(collapsed.length - maxChars + 1)}`
}

async function shutdownRenderer(renderer: CliRenderer): Promise<void> {
  if (renderer.isDestroyed) {
    await renderer.closed.catch(() => {})
    return
  }
  if (renderer.externalOutputMode === "capture-stdout") {
    renderer.externalOutputMode = "passthrough"
  }
  if (renderer.screenMode === "split-footer") {
    renderer.screenMode = "main-screen"
  }
  if (!renderer.isDestroyed) {
    renderer.destroy()
  }
  await renderer.closed.catch(() => {})
}

function writeScrollbackBlock(
  renderer: CliRenderer,
  build: (ctx: {
    readonly renderContext: CliRenderer["root"]["ctx"]
    readonly width: number
  }) => BoxRenderable
): void {
  renderer.writeToScrollback(({ renderContext, width }) => ({
    root: build({ renderContext, width }),
    startOnNewLine: true,
    trailingNewline: true
  }))
}

export async function launchChatTui(options: LaunchChatTuiOptions = {}): Promise<void> {
  const theme = options.theme ?? DARKLIT_PSIONIC_THEME
  const fullscreen = options.fullscreen === true
  const systemPrompt = options.systemPrompt ?? DEFAULT_SYSTEM_PROMPT

  const renderer = await createCliRenderer({
    screenMode: fullscreen ? "alternate-screen" : "split-footer",
    ...(fullscreen
      ? { backgroundColor: theme.surface.ground }
      : { footerHeight: SPLIT_FOOTER_HEIGHT }),
    exitOnCtrlC: false,
    useKittyKeyboard: { disambiguate: true, alternateKeys: true },
    useMouse: fullscreen
  })

  const syntaxStyle: SyntaxStyle = createPsionicSyntaxStyle(renderer.nativeScene, theme)

  let session: ChatSession | undefined
  let activeAbort: AbortController | undefined
  let isStreaming = false
  let lastCtrlCAt = 0
  let closing = false
  let turnCounter = 0

  let resolveExit!: () => void
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve
  })

  // --- Shared Footer / Composer UI ---
  const statusText = new TextRenderable(renderer, {
    id: "psionic-status",
    content: `${PSIONIC_CODE_NAME} ${PSIONIC_CODE_VERSION} · connecting…`,
    fg: theme.text.secondary,
    truncate: true,
    width: "100%",
    height: 1
  })

  const streamPreviewText = new TextRenderable(renderer, {
    id: "psionic-stream-preview",
    content: "Ready — type a message or /help",
    fg: theme.text.muted,
    truncate: true,
    width: "100%",
    height: 1
  })

  const inputBox = new BoxRenderable(renderer, {
    id: "psionic-input-box",
    width: "100%",
    height: 3,
    border: true,
    borderStyle: "rounded",
    borderColor: theme.border.focused,
    backgroundColor: theme.surface.inputFocused,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 1,
    paddingRight: 1,
    gap: 1
  })

  const promptGlyph = new TextRenderable(renderer, {
    id: "psionic-prompt-glyph",
    content: "›",
    fg: theme.text.accent,
    width: 1,
    height: 1
  })

  const input = new InputRenderable(renderer, {
    id: "psionic-input",
    flexGrow: 1,
    placeholder: "Ask Psionic Code anything… (/help, /model, /clear, /exit)",
    placeholderColor: theme.text.muted,
    textColor: theme.text.primary,
    focusedTextColor: theme.text.primary,
    backgroundColor: theme.surface.input,
    focusedBackgroundColor: theme.surface.inputFocused
  })

  inputBox.add(promptGlyph)
  inputBox.add(input)

  const hintsText = new TextRenderable(renderer, {
    id: "psionic-hints",
    content: "Enter send · Esc cancel · /help commands · Ctrl+C ×2 exit",
    fg: theme.text.muted,
    truncate: true,
    width: "100%",
    height: 1
  })

  // --- Optional Fullscreen Transcript Canvas ---
  let scrollBox: ScrollBoxRenderable | undefined

  if (fullscreen) {
    const shell = new BoxRenderable(renderer, {
      id: "psionic-shell",
      width: "100%",
      height: "100%",
      flexDirection: "column",
      backgroundColor: theme.surface.ground,
      paddingLeft: 1,
      paddingRight: 1,
      paddingTop: 1
    })

    const headerBar = new BoxRenderable(renderer, {
      id: "psionic-header",
      width: "100%",
      height: 1,
      flexDirection: "row",
      marginBottom: 1
    })
    headerBar.add(statusText)

    scrollBox = new ScrollBoxRenderable(renderer, {
      id: "psionic-transcript",
      flexGrow: 1,
      width: "100%",
      stickyScroll: true,
      stickyStart: "bottom",
      scrollY: true,
      flexDirection: "column",
      gap: 1,
      paddingBottom: 1
    })

    const bottomDock = new BoxRenderable(renderer, {
      id: "psionic-dock",
      width: "100%",
      height: 5,
      flexDirection: "column"
    })
    bottomDock.add(streamPreviewText)
    bottomDock.add(inputBox)
    bottomDock.add(hintsText)

    shell.add(headerBar)
    shell.add(scrollBox)
    shell.add(bottomDock)
    renderer.root.add(shell)
  } else {
    const footerRoot = new BoxRenderable(renderer, {
      id: "psionic-footer",
      width: "100%",
      height: SPLIT_FOOTER_HEIGHT,
      flexDirection: "column",
      paddingLeft: 1,
      paddingRight: 1,
      paddingTop: 1
    })
    footerRoot.add(statusText)
    footerRoot.add(streamPreviewText)
    footerRoot.add(inputBox)
    footerRoot.add(hintsText)
    renderer.root.add(footerRoot)
  }

  const updateStatusBar = (endpoint?: ChatEndpoint, extra?: string): void => {
    const active = endpoint ?? session?.getEndpoint()
    if (!active) {
      statusText.content = `${PSIONIC_CODE_NAME} ${PSIONIC_CODE_VERSION}${extra ? ` · ${extra}` : ""}`
      renderer.requestRender()
      return
    }
    const stats = session?.getStats()
    const tokenPart =
      stats && (stats.totalInputTokens > 0 || stats.totalOutputTokens > 0)
        ? ` · ${stats.totalInputTokens + stats.totalOutputTokens} tok`
        : ""
    statusText.content = `${PSIONIC_CODE_NAME} · ${active.model} (${active.provider})${tokenPart}${extra ? ` · ${extra}` : ""}`
    renderer.requestRender()
  }

  const appendNotice = (text: string, color: string = theme.text.secondary): void => {
    if (fullscreen && scrollBox) {
      const box = new BoxRenderable(renderer, {
        width: "100%",
        paddingLeft: 1
      })
      box.add(
        new TextRenderable(renderer, {
          content: text,
          fg: color,
          width: "100%"
        })
      )
      scrollBox.add(box)
      renderer.requestRender()
      return
    }

    writeScrollbackBlock(renderer, ({ renderContext, width }) => {
      const box = new BoxRenderable(renderContext, {
        width,
        paddingLeft: 1
      })
      box.add(
        new TextRenderable(renderContext, {
          content: text,
          fg: color,
          width: Math.max(10, width - 2)
        })
      )
      return box
    })
  }

  const appendUserMessage = (text: string): void => {
    if (fullscreen && scrollBox) {
      const box = new BoxRenderable(renderer, {
        width: "100%",
        backgroundColor: theme.surface.panel,
        paddingLeft: 1,
        paddingRight: 1
      })
      box.add(
        new TextRenderable(renderer, {
          content: `› ${text}`,
          fg: theme.text.userPrompt,
          width: "100%"
        })
      )
      scrollBox.add(box)
      renderer.requestRender()
      return
    }

    writeScrollbackBlock(renderer, ({ renderContext, width }) => {
      const box = new BoxRenderable(renderContext, {
        width,
        backgroundColor: theme.surface.panel,
        paddingLeft: 1,
        paddingRight: 1
      })
      box.add(
        new TextRenderable(renderContext, {
          content: `› ${text}`,
          fg: theme.text.userPrompt,
          width: Math.max(10, width - 2)
        })
      )
      return box
    })
  }

  const commitAssistantMarkdown = async (markdown: string): Promise<void> => {
    const surface = renderer.createScrollbackSurface({ startOnNewLine: true })
    try {
      const scrollbackSyntax = createPsionicSyntaxStyle(surface.renderContext.nativeScene, theme)
      const box = new BoxRenderable(surface.renderContext, {
        width: surface.width,
        paddingLeft: 1,
        paddingRight: 1,
        paddingBottom: 1
      })
      box.add(
        new MarkdownRenderable(surface.renderContext, {
          content: markdown,
          syntaxStyle: scrollbackSyntax,
          fg: theme.text.primary,
          width: Math.max(10, surface.width - 2)
        })
      )
      surface.root.add(box)
      surface.render()
      await surface.settle(2000)
      surface.render()
      if (surface.height > 0) {
        surface.commitRows(0, surface.height, { trailingNewline: true })
      }
    } finally {
      surface.destroy()
    }
  }

  const finishAndExit = async (): Promise<void> => {
    if (closing) return
    closing = true
    activeAbort?.abort()
    await shutdownRenderer(renderer)
    resolveExit()
  }

  // Paint immediately before resolving the endpoint (deferred paint-before-connect boot).
  appendNotice(
    `${PSIONIC_CODE_NAME} ${PSIONIC_CODE_VERSION}  (${fullscreen ? "fullscreen" : "split-footer"} · @opentui/core)`,
    theme.text.accent
  )
  input.focus()
  renderer.requestRender()

  const endpointPromise = Effect.runPromise(
    resolveChatEndpoint({
      baseUrl: options.baseUrl,
      model: options.model,
      apiKey: options.apiKey
    }).pipe(
      Effect.match({
        onSuccess: (endpoint) => ({ ok: true as const, endpoint }),
        onFailure: (error) => ({ ok: false as const, error })
      })
    )
  ).then((resolved) => {
    if (closing) return resolved
    if (resolved.ok) {
      session = new ChatSession(resolved.endpoint, systemPrompt)
      updateStatusBar(resolved.endpoint)
      streamPreviewText.content = `Connected to ${resolved.endpoint.baseUrl} · ${resolved.endpoint.model}`
      streamPreviewText.fg = theme.feedback.success
      appendNotice(
        `Connected: ${resolved.endpoint.model} via ${resolved.endpoint.provider} (${resolved.endpoint.baseUrl})`,
        theme.text.muted
      )
    } else {
      updateStatusBar(undefined, "no endpoint")
      streamPreviewText.content =
        "No inference endpoint detected — pass --base-url or set an API key"
      streamPreviewText.fg = theme.feedback.error
      appendNotice(resolved.error.message, theme.feedback.error)
    }
    renderer.requestRender()
    return resolved
  })

  const runPrompt = async (raw: string): Promise<void> => {
    const trimmed = raw.trim()
    if (trimmed.length === 0 || isStreaming) return

    if (!session) {
      await endpointPromise
    }
    if (!session) {
      if (trimmed === "/exit" || trimmed === "/quit" || trimmed === "/q") {
        await finishAndExit()
        return
      }
      appendNotice(
        "No inference endpoint connected. Restart with --base-url <url> or set PSIONIC_BASE_URL / ANTHROPIC_API_KEY / OPENAI_API_KEY.",
        theme.feedback.error
      )
      return
    }

    const action = session.handleInput(trimmed)
    if (action.kind === "exit") {
      await finishAndExit()
      return
    }
    if (action.kind === "clear") {
      if (fullscreen && scrollBox) {
        for (const child of [...scrollBox.getChildren()]) {
          scrollBox.remove(child)
        }
      }
      appendNotice(action.text, theme.feedback.info)
      updateStatusBar()
      return
    }
    if (action.kind === "output") {
      appendNotice(action.text, theme.text.secondary)
      updateStatusBar()
      return
    }

    isStreaming = true
    turnCounter += 1
    const turnId = turnCounter
    activeAbort = new AbortController()
    const signal = activeAbort.signal

    appendUserMessage(action.prompt)
    updateStatusBar(undefined, "streaming…")
    streamPreviewText.content = "Thinking…"
    streamPreviewText.fg = theme.feedback.info

    let liveMarkdown: MarkdownRenderable | undefined
    if (fullscreen && scrollBox) {
      const replyBox = new BoxRenderable(renderer, {
        id: `psionic-reply-${turnId}`,
        width: "100%",
        paddingLeft: 1,
        paddingRight: 1
      })
      liveMarkdown = new MarkdownRenderable(renderer, {
        id: `psionic-reply-md-${turnId}`,
        content: "…",
        syntaxStyle,
        fg: theme.text.primary,
        width: "100%"
      })
      replyBox.add(liveMarkdown)
      scrollBox.add(replyBox)
      renderer.requestRender()
    }

    let accumulated = ""
    let reasoningChars = 0
    let lastRenderAt = 0
    let completedText: string | undefined

    try {
      await Effect.runPromise(
        session.streamTurn(action.prompt, { signal }).pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              ChatTurnEvent.match(event, {
                ReasoningDelta: ({ text }) => {
                  reasoningChars += text.length
                  const now = Date.now()
                  if (now - lastRenderAt >= 60) {
                    lastRenderAt = now
                    streamPreviewText.content = `Thinking (${reasoningChars} chars)…`
                    renderer.requestRender()
                  }
                },
                Delta: ({ text }) => {
                  accumulated += text
                  const now = Date.now()
                  if (now - lastRenderAt >= 45) {
                    lastRenderAt = now
                    streamPreviewText.content = compactPreview(accumulated)
                    streamPreviewText.fg = theme.text.secondary
                    if (liveMarkdown) {
                      liveMarkdown.content = accumulated
                    }
                    renderer.requestRender()
                  }
                },
                Done: ({ text }) => {
                  accumulated = text
                  completedText = text
                  if (liveMarkdown) {
                    liveMarkdown.content = accumulated.length > 0 ? accumulated : "(empty response)"
                  }
                  streamPreviewText.content = "Done"
                  streamPreviewText.fg = theme.feedback.success
                  updateStatusBar()
                }
              })
            })
          )
        )
      )
      if (!liveMarkdown && completedText !== undefined) {
        await commitAssistantMarkdown(
          completedText.length > 0 ? completedText : "_(empty response)_"
        )
      }
    } catch (error) {
      if (signal.aborted) {
        if (!fullscreen && accumulated.length > 0) {
          await commitAssistantMarkdown(`${accumulated}\n\n_[cancelled]_`)
        } else if (liveMarkdown) {
          liveMarkdown.content =
            accumulated.length > 0 ? `${accumulated}\n\n_[cancelled]_` : "_[cancelled]_"
        }
        streamPreviewText.content = "Cancelled turn."
        streamPreviewText.fg = theme.feedback.warning
        updateStatusBar()
      } else {
        const message = error instanceof Error ? error.message : String(error)
        appendNotice(`Error: ${message}`, theme.feedback.error)
        streamPreviewText.content = `Error: ${compactPreview(message, 72)}`
        streamPreviewText.fg = theme.feedback.error
        updateStatusBar(undefined, "error")
      }
    } finally {
      activeAbort = undefined
      isStreaming = false
      input.focus()
      renderer.requestRender()
    }
  }

  input.on(InputRenderableEvents.ENTER, (submittedValue: string) => {
    const value = submittedValue.length > 0 ? submittedValue : input.value
    if (value.trim().length === 0) return
    input.value = ""
    renderer.requestRender()
    void runPrompt(value)
  })

  renderer.keyInput.on("keypress", (key: KeyEvent) => {
    if (key.name === "escape" && isStreaming && activeAbort) {
      activeAbort.abort()
      key.preventDefault()
      return
    }

    if (key.ctrl && key.name === "c") {
      key.preventDefault()
      if (isStreaming && activeAbort) {
        activeAbort.abort()
        streamPreviewText.content = "Cancelled stream. Press Ctrl+C again to exit."
        streamPreviewText.fg = theme.feedback.warning
        lastCtrlCAt = Date.now()
        renderer.requestRender()
        return
      }
      if (input.value.length > 0) {
        input.value = ""
        streamPreviewText.content = "Cleared input. Press Ctrl+C again to exit."
        streamPreviewText.fg = theme.feedback.warning
        lastCtrlCAt = Date.now()
        renderer.requestRender()
        return
      }
      const now = Date.now()
      if (now - lastCtrlCAt <= CTRL_C_EXIT_WINDOW_MS) {
        void finishAndExit()
        return
      }
      lastCtrlCAt = now
      streamPreviewText.content = "Press Ctrl+C again to exit Psionic Code."
      streamPreviewText.fg = theme.feedback.warning
      renderer.requestRender()
    }
  })

  await exitPromise
}
