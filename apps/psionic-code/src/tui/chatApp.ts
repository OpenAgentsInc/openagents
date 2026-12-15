/**
 * Layer 7 — Interactive fullscreen `@opentui/core` chat application for Psionic Code.
 *
 * Runs in alternate-screen mode (`screenMode: "alternate-screen"`) with a scrollable
 * transcript (`ScrollBoxRenderable`), live streaming `MarkdownRenderable` updates,
 * and a pinned composer & status dock.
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
import { ensureLocalPsionicServer, localPsionicProviderName } from "../chat/localPsionic.ts"
import { readStoredPreferences, saveStoredPreferences } from "../chat/preferences.ts"
import {
  ChatTurnEvent,
  resolveChatSelection,
  type ChatEndpoint,
  type ChatTurnMetrics,
  type ExecutionMode
} from "../chat/provider.ts"
import { ChatSession } from "../chat/session.ts"
import { createSessionTranscript } from "../chat/transcript.ts"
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
  readonly theme?: PsionicThemeTokens | undefined
}

const CTRL_C_EXIT_WINDOW_MS = 1800
const PAGE_SCROLL_LINES = 10

function formatElapsedSeconds(ms: number): string {
  const seconds = Math.max(0.1, ms / 1000)
  return `${seconds.toFixed(1)}s`
}

export function formatTurnMetrics(metrics: ChatTurnMetrics): string {
  const prefix = metrics.estimated ? "~" : ""
  const tps = metrics.tokensPerSecond.toFixed(1)
  const tok = `${prefix}${metrics.outputTokens} tok`
  return `${prefix}${tps} tok/s · ${tok} · ${formatElapsedSeconds(metrics.elapsedMs)}`
}

async function shutdownRenderer(renderer: CliRenderer): Promise<void> {
  if (renderer.isDestroyed) {
    await renderer.closed.catch(() => {})
    return
  }
  if (renderer.externalOutputMode === "capture-stdout") {
    renderer.externalOutputMode = "passthrough"
  }
  if (!renderer.isDestroyed) {
    renderer.destroy()
  }
  await renderer.closed.catch(() => {})
}

export async function launchChatTui(options: LaunchChatTuiOptions = {}): Promise<void> {
  const theme = options.theme ?? DARKLIT_PSIONIC_THEME
  const systemPrompt = options.systemPrompt
  const initialSavedPrefs = readStoredPreferences()
  let activeMode: ExecutionMode = options.mode ?? initialSavedPrefs?.mode ?? "auto"

  const renderer = await createCliRenderer({
    screenMode: "alternate-screen",
    backgroundColor: theme.surface.ground,
    exitOnCtrlC: false,
    useKittyKeyboard: { disambiguate: true, alternateKeys: true },
    useMouse: true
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

  const activityText = new TextRenderable(renderer, {
    id: "psionic-activity",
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
    content: "Enter send · Esc cancel · PgUp/PgDn scroll · /help commands · Ctrl+C ×2 exit",
    fg: theme.text.muted,
    truncate: true,
    width: "100%",
    height: 1
  })

  // --- Fullscreen Transcript Canvas ---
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

  const scrollBox = new ScrollBoxRenderable(renderer, {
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
  bottomDock.add(activityText)
  bottomDock.add(inputBox)
  bottomDock.add(hintsText)

  shell.add(headerBar)
  shell.add(scrollBox)
  shell.add(bottomDock)
  renderer.root.add(shell)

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
    const box = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column",
      paddingLeft: 1,
      paddingRight: 1
    })
    for (const line of lines) {
      box.add(
        new TextRenderable(renderer, {
          content: line.length > 0 ? line : " ",
          fg: color,
          width: "100%",
          wrapMode: "word"
        })
      )
    }
    scrollBox.add(box)
    renderer.requestRender()
  }

  const appendUserMessage = (text: string): void => {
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
        width: "100%",
        wrapMode: "word"
      })
    )
    scrollBox.add(box)
    renderer.requestRender()
  }

  const finishAndExit = async (): Promise<void> => {
    if (closing) return
    closing = true
    activeAbort?.abort()
    await shutdownRenderer(renderer)
    resolveExit()
  }

  // Paint immediately before resolving the endpoint (deferred paint-before-connect boot).
  appendNotice(`${PSIONIC_CODE_NAME} ${PSIONIC_CODE_VERSION}  (@opentui/core)`, theme.text.accent)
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
          activityText.content = msg
          activityText.fg = theme.feedback.info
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
        const transcript = createSessionTranscript({ cwd: process.cwd(), endpoint })
        session = new ChatSession(
          endpoint,
          systemPrompt,
          catalog,
          nextMode,
          cloudAuth,
          undefined,
          process.cwd(),
          transcript
        )
      }
      updateStatusBar(endpoint)
      const cloudCount = catalog.filter((m) => m.status === "cloud").length
      const localCount = catalog.length - cloudCount
      const summary = `${cloudCount} cloud · ${localCount} local (/model${cloudAuth ? "" : ", /login"})`
      activityText.content = `Connected: ${endpoint.model} · ${summary}`
      activityText.fg = theme.feedback.success
      appendNotice(
        `Connected: ${endpoint.model} via ${endpoint.provider} (${endpoint.baseUrl}) · ${summary}`,
        theme.text.muted
      )
    } else {
      updateStatusBar(undefined, "no endpoint")
      activityText.content = "Run /login for OpenAgents Cloud or /mode local for local Psionic"
      activityText.fg = theme.feedback.error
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
      activityText.content = "Starting OpenAgents browser login…"
      activityText.fg = theme.feedback.info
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
              activityText.content = "Waiting for browser approval…"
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
        activityText.content = "Login failed."
        activityText.fg = theme.feedback.error
      } finally {
        isStreaming = false
        input.focus()
        renderer.requestRender()
      }
      return true
    }

    if (action.kind === "login-email-start") {
      isStreaming = true
      activityText.content = `Sending 6-digit login code to ${action.email}…`
      activityText.fg = theme.feedback.info
      renderer.requestRender()
      try {
        await Effect.runPromise(startMagicEmailLogin(action.email))
        appendNotice(
          `Sent 6-digit login code to ${action.email}.\nFinish with: /login code ${action.email} <6-digits>`,
          theme.feedback.success
        )
        activityText.content = `Check ${action.email}, then run /login code ${action.email} <6-digits>`
        activityText.fg = theme.feedback.success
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
      activityText.content = "Verifying 6-digit login code…"
      activityText.fg = theme.feedback.info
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
      activityText.content = "Validating OpenAgents API key…"
      activityText.fg = theme.feedback.info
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
      saveStoredPreferences({ mode: action.mode })
      activityText.content = `Switching to ${action.mode} mode…`
      activityText.fg = theme.feedback.info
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
      for (const child of [...scrollBox.getChildren()]) {
        scrollBox.remove(child)
      }
      appendNotice(action.text, theme.feedback.info)
      updateStatusBar()
      return
    }
    if (action.kind === "output") {
      if (action.switchedEndpoint) {
        saveStoredPreferences({
          model: action.switchedEndpoint.model,
          provider: action.switchedEndpoint.provider,
          baseUrl: action.switchedEndpoint.baseUrl
        })
      }
      appendNotice(action.text, theme.text.secondary)
      updateStatusBar()
      return
    }
    if (action.kind === "boot-local-psionic") {
      isStreaming = true
      activityText.content = `Booting ${action.spec.label}…`
      activityText.fg = theme.feedback.info
      renderer.requestRender()
      try {
        const baseUrl = await ensureLocalPsionicServer(action.spec, {
          onProgress: (msg) => {
            activityText.content = msg
            renderer.requestRender()
          }
        })
        const nextProvider = localPsionicProviderName(action.spec.kind)
        session.setEndpoint({
          provider: nextProvider,
          protocol: "openai",
          baseUrl,
          model: action.spec.id
        })
        saveStoredPreferences({
          model: action.spec.id,
          provider: nextProvider,
          baseUrl
        })
        await refreshSelection(activeMode)
        appendNotice(
          `Started & switched to ${action.spec.label} (${baseUrl}).`,
          theme.feedback.success
        )
        activityText.content = `Ready · ${action.spec.label}`
        activityText.fg = theme.feedback.success
        updateStatusBar()
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        appendNotice(`Failed to boot ${action.spec.label}: ${message}`, theme.feedback.error)
        activityText.content = `Failed to boot ${action.spec.label}.`
        activityText.fg = theme.feedback.error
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
    updateStatusBar(undefined, "working…")
    activityText.content = "Working…"
    activityText.fg = theme.text.muted

    const turnBox = new BoxRenderable(renderer, {
      id: `psionic-turn-${turnId}`,
      width: "100%",
      flexDirection: "column"
    })
    const turnContent = new BoxRenderable(renderer, {
      id: `psionic-turn-content-${turnId}`,
      width: "100%",
      flexDirection: "column",
      gap: 1
    })
    const turnFooter = new BoxRenderable(renderer, {
      id: `psionic-turn-footer-${turnId}`,
      width: "100%",
      height: 1,
      flexDirection: "row",
      justifyContent: "flex-end",
      paddingLeft: 1,
      paddingRight: 1
    })
    const metricsText = new TextRenderable(renderer, {
      id: `psionic-turn-metrics-${turnId}`,
      content: "",
      fg: theme.text.muted,
      height: 1
    })
    turnFooter.add(metricsText)
    turnBox.add(turnContent)
    turnBox.add(turnFooter)
    scrollBox.add(turnBox)
    renderer.requestRender()

    let thinkingHeader: TextRenderable | undefined
    let thinkingBody: TextRenderable | undefined
    let replyBox: BoxRenderable | undefined
    let liveMarkdown: MarkdownRenderable | undefined
    let stepIndex = 0
    const toolRowMap = new Map<string, TextRenderable>()

    const ensureThinkingBlock = (): TextRenderable => {
      if (thinkingBody) return thinkingBody
      stepIndex += 1
      const thinkingBox = new BoxRenderable(renderer, {
        id: `psionic-thinking-${turnId}-${stepIndex}`,
        width: "100%",
        flexDirection: "column",
        border: ["left"],
        borderColor: theme.border.subtle,
        paddingLeft: 1,
        paddingRight: 1,
        marginLeft: 1
      })
      thinkingHeader = new TextRenderable(renderer, {
        id: `psionic-thinking-header-${turnId}-${stepIndex}`,
        content: "Thinking…",
        fg: theme.text.muted,
        width: "100%",
        height: 1
      })
      const body = new TextRenderable(renderer, {
        id: `psionic-thinking-body-${turnId}-${stepIndex}`,
        content: "",
        fg: theme.text.secondary,
        width: "100%",
        wrapMode: "word"
      })
      thinkingBody = body
      thinkingBox.add(thinkingHeader)
      thinkingBox.add(body)
      turnContent.add(thinkingBox)
      return body
    }

    const ensureReplyBlock = (): MarkdownRenderable => {
      if (liveMarkdown) return liveMarkdown
      stepIndex += 1
      replyBox = new BoxRenderable(renderer, {
        id: `psionic-reply-${turnId}-${stepIndex}`,
        width: "100%",
        paddingLeft: 1,
        paddingRight: 1
      })
      liveMarkdown = new MarkdownRenderable(renderer, {
        id: `psionic-reply-md-${turnId}-${stepIndex}`,
        content: "",
        syntaxStyle,
        fg: theme.text.primary,
        width: "100%"
      })
      replyBox.add(liveMarkdown)
      turnContent.add(replyBox)
      return liveMarkdown
    }

    let accumulated = ""
    let accumulatedReasoning = ""
    let totalStreamedChars = 0
    let firstTokenAt: number | undefined
    let reasoningStartedAt: number | undefined
    let reasoningFinalized = false
    let enteredResponse = false
    let lastRenderAt = 0
    let lastMetricsAt = 0

    const updateLiveMetrics = (now: number): void => {
      if (firstTokenAt === undefined) return
      if (now - lastMetricsAt < 120) return
      const decodeMs = now - firstTokenAt
      if (decodeMs < 80) return
      const estTokens = Math.max(1, Math.round(totalStreamedChars / 4))
      const tps = estTokens / (decodeMs / 1000)
      lastMetricsAt = now
      metricsText.content = `~${tps.toFixed(1)} tok/s`
    }

    const finalizeThinkingHeader = (): void => {
      if (!thinkingHeader || reasoningFinalized) return
      reasoningFinalized = true
      const elapsedMs = reasoningStartedAt ? Date.now() - reasoningStartedAt : 0
      thinkingHeader.content = `Thought for ${formatElapsedSeconds(elapsedMs)}`
      if (thinkingBody && accumulatedReasoning.length > 0) {
        thinkingBody.content = accumulatedReasoning.trim()
      }
    }

    const resetRoundBlocksForNextStep = (): void => {
      finalizeThinkingHeader()
      if (liveMarkdown && accumulated.length > 0) {
        liveMarkdown.content = accumulated
      }
      thinkingHeader = undefined
      thinkingBody = undefined
      replyBox = undefined
      liveMarkdown = undefined
      accumulated = ""
      accumulatedReasoning = ""
      reasoningStartedAt = undefined
      reasoningFinalized = false
      enteredResponse = false
    }

    try {
      await Effect.runPromise(
        session.streamTurn(action.prompt, { signal }).pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              ChatTurnEvent.match(event, {
                ReasoningDelta: ({ text }) => {
                  const now = Date.now()
                  if (firstTokenAt === undefined) firstTokenAt = now
                  const firstChunk = reasoningStartedAt === undefined
                  if (firstChunk) {
                    reasoningStartedAt = now
                    updateStatusBar(undefined, "thinking…")
                  }
                  ensureThinkingBlock()
                  accumulatedReasoning += text
                  totalStreamedChars += text.length
                  if (firstChunk || now - lastRenderAt >= 45) {
                    lastRenderAt = now
                    if (thinkingBody) {
                      thinkingBody.content = accumulatedReasoning
                    }
                    updateLiveMetrics(now)
                    activityText.content = "Thinking…"
                    activityText.fg = theme.text.muted
                    renderer.requestRender()
                  }
                },
                Delta: ({ text }) => {
                  const now = Date.now()
                  if (firstTokenAt === undefined) firstTokenAt = now
                  if (!enteredResponse) {
                    enteredResponse = true
                    finalizeThinkingHeader()
                    updateStatusBar(undefined, "streaming…")
                    activityText.content = "Streaming…"
                    activityText.fg = theme.text.muted
                  }
                  const md = ensureReplyBlock()
                  accumulated += text
                  totalStreamedChars += text.length
                  if (now - lastRenderAt >= 45) {
                    lastRenderAt = now
                    md.content = accumulated
                    updateLiveMetrics(now)
                    renderer.requestRender()
                  }
                },
                ToolCallStart: ({ id, name, summary }) => {
                  resetRoundBlocksForNextStep()
                  const callLabel = summary.length > 0 ? `${name}(${summary})` : `${name}()`
                  const row = new TextRenderable(renderer, {
                    id: `psionic-tool-${turnId}-${toolRowMap.size + 1}`,
                    content: `  ○ ${callLabel}  running…`,
                    fg: theme.text.accent,
                    width: "100%",
                    wrapMode: "word"
                  })
                  toolRowMap.set(id, row)
                  turnContent.add(row)
                  updateStatusBar(undefined, `tool: ${name}`)
                  activityText.content = `Running ${callLabel}…`
                  activityText.fg = theme.feedback.info
                  renderer.requestRender()
                },
                ToolCallResult: ({ id, name, summary, preview, ok, durationMs }) => {
                  const callLabel = summary.length > 0 ? `${name}(${summary})` : `${name}()`
                  const statusGlyph = ok ? "●" : "✕"
                  const line = `  ${statusGlyph} ${callLabel}  ${preview} · ${durationMs}ms`
                  const existing = toolRowMap.get(id)
                  if (existing) {
                    existing.content = line
                    existing.fg = ok ? theme.feedback.success : theme.feedback.error
                  } else {
                    turnContent.add(
                      new TextRenderable(renderer, {
                        content: line,
                        fg: ok ? theme.feedback.success : theme.feedback.error,
                        width: "100%",
                        wrapMode: "word"
                      })
                    )
                  }
                  updateStatusBar(undefined, "working…")
                  activityText.content = "Working…"
                  activityText.fg = theme.text.muted
                  renderer.requestRender()
                },
                Done: ({ text, reasoning, metrics }) => {
                  if (
                    reasoning.length > 0 &&
                    (accumulatedReasoning.length > 0 || (!thinkingBody && toolRowMap.size === 0))
                  ) {
                    accumulatedReasoning = reasoning
                    const body = ensureThinkingBlock()
                    finalizeThinkingHeader()
                    body.content = accumulatedReasoning.trim()
                  }
                  accumulated = text
                  const md = ensureReplyBlock()
                  md.content = accumulated.length > 0 ? accumulated : "(empty response)"
                  if (metrics) {
                    metricsText.content = formatTurnMetrics(metrics)
                  }
                  activityText.content = "Ready"
                  activityText.fg = theme.text.muted
                  updateStatusBar()
                }
              })
            })
          )
        )
      )
    } catch (error) {
      if (signal.aborted) {
        if (thinkingBody && accumulatedReasoning.length > 0) {
          thinkingBody.content = accumulatedReasoning.trim()
          finalizeThinkingHeader()
        }
        const md = ensureReplyBlock()
        md.content = accumulated.length > 0 ? `${accumulated}\n\n_[cancelled]_` : "_[cancelled]_"
        activityText.content = "Cancelled turn."
        activityText.fg = theme.feedback.warning
        updateStatusBar()
      } else {
        if (accumulated.length === 0 && accumulatedReasoning.length === 0) {
          scrollBox.remove(turnBox)
        } else if (replyBox && accumulated.length === 0) {
          turnContent.remove(replyBox)
        }
        const message = error instanceof Error ? error.message : String(error)
        appendNotice(`Error: ${message}`, theme.feedback.error)
        activityText.content = "Turn failed."
        activityText.fg = theme.feedback.error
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
    if (key.name === "pageup") {
      scrollBox.scrollBy(-PAGE_SCROLL_LINES)
      renderer.requestRender()
      key.preventDefault()
      return
    }

    if (key.name === "pagedown") {
      scrollBox.scrollBy(PAGE_SCROLL_LINES)
      renderer.requestRender()
      key.preventDefault()
      return
    }

    if (key.name === "escape" && isStreaming && activeAbort) {
      activeAbort.abort()
      key.preventDefault()
      return
    }

    if (key.ctrl && key.name === "c") {
      key.preventDefault()
      if (isStreaming && activeAbort) {
        activeAbort.abort()
        activityText.content = "Cancelled stream. Press Ctrl+C again to exit."
        activityText.fg = theme.feedback.warning
        lastCtrlCAt = Date.now()
        renderer.requestRender()
        return
      }
      if (input.value.length > 0) {
        input.value = ""
        activityText.content = "Cleared input. Press Ctrl+C again to exit."
        activityText.fg = theme.feedback.warning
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
      activityText.content = "Press Ctrl+C again to exit Psionic Code."
      activityText.fg = theme.feedback.warning
      renderer.requestRender()
    }
  })

  await exitPromise
}
