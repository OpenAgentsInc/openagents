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
  fetchOpenAgentsWhoami,
  loginWithApiKey,
  loginWithBrowserOAuth,
  logoutOpenAgents,
  startMagicEmailLogin,
  verifyMagicEmailLogin
} from "../auth/openagentsAuth.ts"
import { ensureLocalPsionicServer, stopManagedPsionicServers } from "../chat/localPsionic.ts"
import {
  ChatTurnEvent,
  DEFAULT_SYSTEM_PROMPT,
  resolveChatSelection,
  type ChatEndpoint,
  type ExecutionMode
} from "../chat/provider.ts"
import { ChatSession } from "../chat/session.ts"
import { PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../version.ts"
import {
  DARKLIT_PSIONIC_THEME,
  createPsionicSyntaxStyle,
  type PsionicThemeTokens
} from "./theme.ts"

export interface LaunchChatTuiOptions {
  readonly mode?: ExecutionMode | undefined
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
  let activeMode: ExecutionMode = options.mode ?? "auto"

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
    const modeLabel = session?.getMode() ?? activeMode
    if (!active) {
      statusText.content = `${PSIONIC_CODE_NAME} ${PSIONIC_CODE_VERSION} · mode:${modeLabel}${extra ? ` · ${extra}` : ""}`
      renderer.requestRender()
      return
    }
    const stats = session?.getStats()
    const tokenPart =
      stats && (stats.totalInputTokens > 0 || stats.totalOutputTokens > 0)
        ? ` · ${stats.totalInputTokens + stats.totalOutputTokens} tok`
        : ""
    const authLabel = session?.getCloudAuth() ? " · cloud:signed-in" : ""
    statusText.content = `${PSIONIC_CODE_NAME} · ${active.model} (${active.provider} · ${modeLabel}${authLabel})${tokenPart}${extra ? ` · ${extra}` : ""}`
    renderer.requestRender()
  }

  const appendNotice = (text: string, color: string = theme.text.secondary): void => {
    const lines = text.split("\n")
    if (fullscreen && scrollBox) {
      const box = new BoxRenderable(renderer, {
        width: "100%",
        flexDirection: "column",
        paddingLeft: 1
      })
      for (const line of lines) {
        box.add(
          new TextRenderable(renderer, {
            content: line.length > 0 ? line : " ",
            fg: color,
            width: "100%",
            height: 1
          })
        )
      }
      scrollBox.add(box)
      renderer.requestRender()
      return
    }

    writeScrollbackBlock(renderer, ({ renderContext, width }) => {
      const innerWidth = Math.max(10, width - 2)
      const box = new BoxRenderable(renderContext, {
        width,
        height: lines.length,
        flexDirection: "column",
        paddingLeft: 1
      })
      for (const line of lines) {
        box.add(
          new TextRenderable(renderContext, {
            content: line.length > 0 ? line : " ",
            fg: color,
            width: innerWidth,
            height: 1
          })
        )
      }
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
    stopManagedPsionicServers()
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

  const refreshSelection = async (nextMode: ExecutionMode): Promise<void> => {
    activeMode = nextMode
    const resolved = await Effect.runPromise(
      resolveChatSelection({
        mode: nextMode,
        baseUrl: options.baseUrl,
        model: options.model,
        apiKey: options.apiKey,
        onProgress: (msg) => {
          if (closing) return
          streamPreviewText.content = msg
          streamPreviewText.fg = theme.feedback.info
          renderer.requestRender()
        }
      }).pipe(
        Effect.match({
          onSuccess: (selection) => ({ ok: true as const, selection }),
          onFailure: (error) => ({ ok: false as const, error })
        })
      )
    )
    if (closing) return
    if (resolved.ok) {
      const { endpoint, catalog, cloudAuth } = resolved.selection
      if (session) {
        session.updateSelection({ endpoint, catalog, mode: nextMode, cloudAuth })
      } else {
        session = new ChatSession(endpoint, systemPrompt, catalog, nextMode, cloudAuth)
      }
      updateStatusBar(endpoint)
      const cloudCount = catalog.filter((m) => m.status === "cloud").length
      const localCount = catalog.length - cloudCount
      const summary = `${cloudCount} cloud · ${localCount} local (/model${cloudAuth ? "" : ", /login"})`
      streamPreviewText.content = `Connected: ${endpoint.model} · ${summary}`
      streamPreviewText.fg = theme.feedback.success
      appendNotice(
        `Connected: ${endpoint.model} via ${endpoint.provider} (${endpoint.baseUrl}) · ${summary}`,
        theme.text.muted
      )
    } else {
      updateStatusBar(undefined, "no endpoint")
      streamPreviewText.content = "Run /login for OpenAgents Cloud or /mode local for local Psionic"
      streamPreviewText.fg = theme.feedback.error
      appendNotice(resolved.error.message, theme.feedback.error)
    }
    renderer.requestRender()
  }

  const endpointPromise = refreshSelection(activeMode)

  const handleAuthAndModeAction = async (
    action: ReturnType<ChatSession["handleInput"]>
  ): Promise<boolean> => {
    if (action.kind === "login-browser") {
      isStreaming = true
      streamPreviewText.content = "Starting OpenAgents browser login…"
      streamPreviewText.fg = theme.feedback.info
      renderer.requestRender()
      try {
        const auth = await Effect.runPromise(
          loginWithBrowserOAuth({
            provider: action.provider,
            onUrlReady: (url, opened) => {
              appendNotice(
                opened
                  ? `Opened OpenAgents login in your browser.\nURL: ${url}\nWaiting for browser approval…`
                  : `Open this URL in your browser to log in:\n${url}\nWaiting for browser approval…`,
                theme.feedback.info
              )
              streamPreviewText.content = "Waiting for browser approval…"
              renderer.requestRender()
            }
          })
        )
        appendNotice(
          `Logged in to ${auth.origin} as ${auth.email || auth.label}. Refreshing cloud models…`,
          theme.feedback.success
        )
        await refreshSelection(activeMode === "local" ? "auto" : activeMode)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        appendNotice(`Login failed: ${message}`, theme.feedback.error)
        streamPreviewText.content = `Login failed: ${compactPreview(message, 68)}`
        streamPreviewText.fg = theme.feedback.error
      } finally {
        isStreaming = false
        input.focus()
        renderer.requestRender()
      }
      return true
    }

    if (action.kind === "login-email-start") {
      isStreaming = true
      streamPreviewText.content = `Sending 6-digit login code to ${action.email}…`
      streamPreviewText.fg = theme.feedback.info
      renderer.requestRender()
      try {
        await Effect.runPromise(startMagicEmailLogin(action.email))
        appendNotice(
          `Sent 6-digit login code to ${action.email}.\nFinish with: /login code ${action.email} <6-digits>`,
          theme.feedback.success
        )
        streamPreviewText.content = `Check ${action.email}, then run /login code ${action.email} <6-digits>`
        streamPreviewText.fg = theme.feedback.success
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        appendNotice(`Email login failed: ${message}`, theme.feedback.error)
      } finally {
        isStreaming = false
        input.focus()
        renderer.requestRender()
      }
      return true
    }

    if (action.kind === "login-email-verify") {
      isStreaming = true
      streamPreviewText.content = "Verifying 6-digit login code…"
      streamPreviewText.fg = theme.feedback.info
      renderer.requestRender()
      try {
        const auth = await Effect.runPromise(verifyMagicEmailLogin(action.email, action.code))
        appendNotice(
          `Logged in to ${auth.origin} as ${auth.email || auth.label}. Refreshing cloud models…`,
          theme.feedback.success
        )
        await refreshSelection(activeMode === "local" ? "auto" : activeMode)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        appendNotice(`Code verification failed: ${message}`, theme.feedback.error)
      } finally {
        isStreaming = false
        input.focus()
        renderer.requestRender()
      }
      return true
    }

    if (action.kind === "login-api-key") {
      isStreaming = true
      streamPreviewText.content = "Validating OpenAgents API key…"
      streamPreviewText.fg = theme.feedback.info
      renderer.requestRender()
      try {
        const auth = await Effect.runPromise(loginWithApiKey(action.apiKey))
        appendNotice(
          `Saved API key for ${auth.origin} (${auth.email || auth.label}). Refreshing cloud models…`,
          theme.feedback.success
        )
        await refreshSelection(activeMode === "local" ? "auto" : activeMode)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        appendNotice(`API key login failed: ${message}`, theme.feedback.error)
      } finally {
        isStreaming = false
        input.focus()
        renderer.requestRender()
      }
      return true
    }

    if (action.kind === "logout") {
      isStreaming = true
      try {
        const removed = await logoutOpenAgents()
        appendNotice(
          removed ? "Logged out of OpenAgents Cloud." : "Not currently logged in.",
          theme.feedback.info
        )
        await refreshSelection(activeMode === "cloud" ? "auto" : activeMode)
      } finally {
        isStreaming = false
        input.focus()
        renderer.requestRender()
      }
      return true
    }

    if (action.kind === "whoami") {
      const whoami = await fetchOpenAgentsWhoami()
      if (!whoami.loggedIn) {
        appendNotice(
          `Not logged in to ${whoami.origin}. Run /login (or /login email <you@domain.com>).`,
          theme.text.secondary
        )
      } else {
        const credits =
          whoami.usdCredits !== undefined ? `\nCredits: $${whoami.usdCredits.toFixed(2)}` : ""
        appendNotice(
          `Account: ${whoami.email || whoami.label || whoami.accountId}\nOrigin:  ${whoami.origin}\nMode:    ${activeMode}${credits}`,
          theme.feedback.success
        )
      }
      return true
    }

    if (action.kind === "switch-mode") {
      isStreaming = true
      streamPreviewText.content = `Switching to ${action.mode} mode…`
      streamPreviewText.fg = theme.feedback.info
      renderer.requestRender()
      try {
        await refreshSelection(action.mode)
      } finally {
        isStreaming = false
        input.focus()
        renderer.requestRender()
      }
      return true
    }

    return false
  }

  const runPrompt = async (raw: string): Promise<void> => {
    const trimmed = raw.trim()
    if (trimmed.length === 0 || isStreaming) return

    if (!session) {
      await endpointPromise
    }

    // Allow /login, /logout, /whoami, /mode, /help, /exit even before an endpoint connects (e.g. `psi --cloud` when logged out).
    const activeSession =
      session ??
      new ChatSession(
        {
          provider: "unconnected",
          protocol: "openai",
          baseUrl: "https://openagents.com/api/v1",
          model: "none"
        },
        systemPrompt,
        [],
        activeMode
      )

    const action = activeSession.handleInput(trimmed)
    if (action.kind === "exit") {
      await finishAndExit()
      return
    }
    if (await handleAuthAndModeAction(action)) {
      return
    }
    if (!session) {
      if (action.kind === "output") {
        appendNotice(action.text, theme.text.secondary)
        return
      }
      appendNotice(
        "No inference endpoint connected yet. Run /login for OpenAgents Cloud or /mode local for local Psionic.",
        theme.feedback.error
      )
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
    if (action.kind === "boot-local-psionic") {
      isStreaming = true
      streamPreviewText.content = `Booting ${action.spec.label}…`
      streamPreviewText.fg = theme.feedback.info
      renderer.requestRender()
      try {
        const baseUrl = await ensureLocalPsionicServer(action.spec, {
          onProgress: (msg) => {
            streamPreviewText.content = msg
            renderer.requestRender()
          }
        })
        session.setEndpoint({
          provider: "psionic-local",
          protocol: "openai",
          baseUrl,
          model: action.spec.id
        })
        appendNotice(
          `Started & switched to ${action.spec.label} (${baseUrl}).`,
          theme.feedback.success
        )
        streamPreviewText.content = `Ready · ${action.spec.label}`
        streamPreviewText.fg = theme.feedback.success
        updateStatusBar()
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        appendNotice(`Failed to boot ${action.spec.label}: ${message}`, theme.feedback.error)
        streamPreviewText.content = `Boot failed: ${compactPreview(message, 68)}`
        streamPreviewText.fg = theme.feedback.error
      } finally {
        isStreaming = false
        input.focus()
        renderer.requestRender()
      }
      return
    }
    if (action.kind !== "prompt") {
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
