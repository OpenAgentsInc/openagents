/**
 * Layer 7 — Inline Ghost Text Suggestions Controller (`R2-27`).
 *
 * Provides:
 * 1. Contextual next-prompt ghost suggestions after an assistant turn completes
 *    (deterministic heuristic + optional strict-loopback local Psionic LLM
 *    predictor with 0-retry `BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS` & clean fallback).
 * 2. Mid-input `/command` prefix ghost text (matching built-in + dynamic slash
 *    commands & aliases when cursor is at end-of-line).
 * 3. Mid-input `!bash` history prefix ghost text (and optional general prompt
 *    history prefix ghost text) prioritizing current session & project records.
 * 4. Dimmed OpenTUI rendering metadata, `Tab` / `Right` acceptance, and clean
 *    revision-stamped invalidation on edits, cursor moves, Escape, or new turns.
 */
import type { PromptHistoryRecord } from "../chat/history.ts"
import {
  BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS,
  requestNonStreamingChatTurn,
  type ChatEndpoint,
  type ChatMessage,
  type ProviderRetryOptions
} from "../chat/provider.ts"
import { assertLocalPsionicEndpointUrl } from "../runtime/localInferenceGuard.ts"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import { BUILTIN_SLASH_COMMANDS, type SlashCommandDescriptor } from "./autocomplete.ts"
import type { PsionicThemeTokens } from "./theme.ts"
import { createUiEffectRunner, type UiEffectRunner } from "./uiEffectRunner.ts"

export type GhostSuggestionSource =
  | "next-prompt"
  | "slash-command"
  | "bash-history"
  | "prompt-history"

export interface GhostRenderMetadata {
  readonly dimColor: string
  readonly italic: boolean
  readonly columnOffset: number
  readonly visibleSuffix: string
  readonly truncated: boolean
  readonly badge: string
}

export interface GhostSuggestion {
  readonly id: string
  readonly source: GhostSuggestionSource
  readonly prefix: string
  readonly suffix: string
  readonly fullText: string
  readonly hintLabel: string
  /** If `true`, suffix is an argument hint preview only (not inserted verbatim on accept). */
  readonly isArgHintPreview?: boolean | undefined
  readonly renderMeta: GhostRenderMetadata
}

export interface GhostSuggestionState {
  readonly active: GhostSuggestion | undefined
  readonly source: GhostSuggestionSource | "none"
  readonly dimmed: boolean
  readonly revision: number
  readonly pendingNextPrompt: boolean
  readonly lastInvalidationReason?: string | undefined
}

export interface GhostRenderOptions {
  readonly maxWidth?: number | undefined
  readonly theme?: Pick<PsionicThemeTokens, "text"> | undefined
  readonly dimColor?: string | undefined
}

export interface NextPromptTurnContext {
  readonly lastUserPrompt: string
  readonly lastAssistantResponse: string
  readonly editedFiles?: ReadonlyArray<string> | undefined
  readonly toolNames?: ReadonlyArray<string> | undefined
  readonly hadToolError?: boolean | undefined
  readonly planActive?: boolean | undefined
  readonly activeTestsFailed?: boolean | undefined
  readonly gitDirty?: boolean | undefined
}

export type LocalLlmGhostCaller = (input: {
  readonly messages: ReadonlyArray<ChatMessage>
  readonly retryOptions: ProviderRetryOptions
  readonly signal?: AbortSignal | undefined
}) => Promise<string>

export interface LocalLlmNextPromptOptions {
  readonly endpoint?: ChatEndpoint | undefined
  readonly callLocalLlm?: LocalLlmGhostCaller | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly signal?: AbortSignal | undefined
  readonly timeoutMs?: number | undefined
  readonly retryOptions?: ProviderRetryOptions | undefined
  readonly fallbackToHeuristic?: boolean | undefined
  readonly effectRunner?: Pick<UiEffectRunner, "run"> | undefined
}

export interface NextPromptPredictionResult {
  readonly suggestion: string | undefined
  readonly strategy: "llm" | "heuristic-fallback" | "heuristic"
  readonly error?: string | undefined
}

export type GhostAcceptResult =
  | { readonly accepted: false }
  | {
      readonly accepted: true
      readonly nextText: string
      readonly cursorOffset: number
      readonly source: GhostSuggestionSource
      readonly submitImmediately: boolean
    }

export interface GhostSuggestionControllerOptions {
  readonly commands?:
    | ReadonlyArray<SlashCommandDescriptor>
    | (() => ReadonlyArray<SlashCommandDescriptor>)
    | undefined
  readonly getHistoryRecords?: (() => ReadonlyArray<PromptHistoryRecord>) | undefined
  readonly enablePromptHistoryGhost?: boolean | undefined
  readonly submitNextPromptOnEnter?: boolean | undefined
  readonly maxRenderWidth?: number | undefined
  readonly theme?: Pick<PsionicThemeTokens, "text"> | undefined
  readonly projectRoot?: string | undefined
  readonly sessionId?: string | undefined
  readonly onChange?: ((state: GhostSuggestionState) => void) | undefined
}

const DEFAULT_GHOST_DIM_COLOR = "#6b7280"
const DEFAULT_GHOST_LLM_TIMEOUT_MS = 3_500
const MAX_NEXT_PROMPT_CHARS = 96

function normalizeCompare(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ")
}

function sanitizePredictedPrompt(raw: string): string | undefined {
  const firstLine = raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith("```"))
  if (!firstLine) return undefined
  const stripped = firstLine
    .replace(/^(?:next prompt|suggestion|follow-?up)\s*:\s*/i, "")
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
  if (stripped.length < 4 || stripped.length > MAX_NEXT_PROMPT_CHARS) return undefined
  return stripped
}

/**
 * Compute dimmed OpenTUI rendering metadata for an inline ghost suffix.
 */
export function computeGhostRenderMetadata(
  prefix: string,
  suffix: string,
  source: GhostSuggestionSource,
  options: GhostRenderOptions = {}
): GhostRenderMetadata {
  const dimColor =
    options.dimColor ??
    options.theme?.text.subtle ??
    options.theme?.text.muted ??
    DEFAULT_GHOST_DIM_COLOR
  const singleLine = suffix.replace(/\r?\n/g, " ← ")
  const badge = source === "next-prompt" ? "Tab" : "→"
  const columnOffset = prefix.length
  const maxWidth = options.maxWidth
  if (maxWidth !== undefined && maxWidth > 0) {
    const available = Math.max(1, maxWidth - columnOffset)
    if (singleLine.length > available) {
      const visibleSuffix =
        available <= 1 ? "…" : `${singleLine.slice(0, available - 1)}…`
      return {
        dimColor,
        italic: source === "next-prompt",
        columnOffset,
        visibleSuffix,
        truncated: true,
        badge
      }
    }
  }
  return {
    dimColor,
    italic: source === "next-prompt",
    columnOffset,
    visibleSuffix: singleLine,
    truncated: false,
    badge
  }
}

/**
 * Deterministic contextual follow-up prompt predictor after a turn completes.
 */
export function predictNextPromptHeuristic(ctx: NextPromptTurnContext): string | undefined {
  const response = ctx.lastAssistantResponse.trim()
  if (response.length === 0) return undefined
  const lastUserNorm = normalizeCompare(ctx.lastUserPrompt)
  const editedCount = ctx.editedFiles?.length ?? 0
  const toolNames = new Set((ctx.toolNames ?? []).map((t) => t.toLowerCase()))

  const candidates: Array<string> = []

  if (ctx.activeTestsFailed || ctx.hadToolError) {
    candidates.push("Fix the failing check and re-run verification")
    candidates.push("Inspect the failure output and trace the root cause")
  }
  if (ctx.planActive) {
    candidates.push("Implement the approved plan step by step")
  }
  if (editedCount > 0) {
    const ranBash = toolNames.has("bash")
    if (!ranBash) {
      candidates.push("Run typecheck and targeted tests for the edited files")
    } else {
      candidates.push("Review the git diff and simplify any rough edges")
    }
  }
  if (/\b(?:todo|next step|follow[- ]?up|remaining|would you like)\b/i.test(response)) {
    candidates.push("Continue with the next step")
  }
  if (
    editedCount === 0 &&
    (toolNames.has("read") || toolNames.has("grep") || toolNames.has("glob"))
  ) {
    candidates.push("Apply the fix based on these findings")
  }
  if (ctx.gitDirty) {
    candidates.push("Summarize the changes and verify tests pass")
  }

  for (const cand of candidates) {
    if (normalizeCompare(cand) !== lastUserNorm) {
      return cand
    }
  }
  return undefined
}

export function buildNextPromptPredictionMessages(
  ctx: NextPromptTurnContext
): ReadonlyArray<ChatMessage> {
  const editedSummary =
    ctx.editedFiles && ctx.editedFiles.length > 0
      ? `\nEdited files: ${ctx.editedFiles.slice(0, 8).join(", ")}`
      : ""
  const statusFlags = [
    ctx.hadToolError ? "had_tool_error=true" : undefined,
    ctx.activeTestsFailed ? "tests_failed=true" : undefined,
    ctx.planActive ? "plan_active=true" : undefined
  ]
    .filter((x): x is string => x !== undefined)
    .join(", ")

  return [
    {
      role: "system",
      content:
        "Predict ONE concise, natural follow-up user prompt (<= 10 words, no quotes, no preamble) that a developer would likely type next after this coding-agent turn. Return empty string if no obvious follow-up."
    },
    {
      role: "user",
      content: [
        `Last user prompt: ${ctx.lastUserPrompt.slice(0, 600)}`,
        `Last assistant response: ${ctx.lastAssistantResponse.slice(0, 900)}`,
        editedSummary,
        statusFlags ? `State: ${statusFlags}` : ""
      ]
        .filter((s) => s.length > 0)
        .join("\n")
    }
  ]
}

/**
 * Optional local-LLM next-prompt prediction strictly pinned to local Psionic loopback
 * with 0-retry `BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS` and graceful heuristic fallback.
 */
export async function predictNextPromptWithLocalLlm(
  ctx: NextPromptTurnContext,
  options: LocalLlmNextPromptOptions = {}
): Promise<NextPromptPredictionResult> {
  const fallbackToHeuristic = options.fallbackToHeuristic !== false
  const retryOptions = options.retryOptions ?? BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS
  const timeoutMs = Math.max(200, Math.floor(options.timeoutMs ?? DEFAULT_GHOST_LLM_TIMEOUT_MS))

  if (options.endpoint) {
    if (!isStrictLoopbackUrl(options.endpoint.baseUrl)) {
      assertLocalPsionicEndpointUrl(options.endpoint.baseUrl, {
        context: "Ghost next-prompt prediction"
      })
    }
  }

  if (!options.callLocalLlm && !options.endpoint) {
    return {
      suggestion: predictNextPromptHeuristic(ctx),
      strategy: "heuristic"
    }
  }

  const messages = buildNextPromptPredictionMessages(ctx)
  const controller = new AbortController()
  const onParentAbort = (): void => controller.abort(options.signal?.reason)
  if (options.signal) {
    if (options.signal.aborted) {
      return { suggestion: undefined, strategy: "heuristic" }
    }
    options.signal.addEventListener("abort", onParentAbort, { once: true })
  }
  const timer = setTimeout(() => controller.abort(new Error("Ghost prediction timeout")), timeoutMs)
  timer.unref?.()

  try {
    let raw: string
    if (options.callLocalLlm) {
      raw = await options.callLocalLlm({
        messages,
        retryOptions,
        signal: controller.signal
      })
    } else {
      const endpoint = options.endpoint!
      assertLocalPsionicEndpointUrl(endpoint.baseUrl, {
        context: "Ghost next-prompt prediction"
      })
      const runner = options.effectRunner ?? createUiEffectRunner()
      const completion = await runner.run(
        "ghost.predictNextPrompt",
        requestNonStreamingChatTurn(endpoint, messages, {
          toolChoice: "none",
          signal: controller.signal,
          fetchImpl: options.fetchImpl
        })
      )
      raw = completion.text
    }

    const cleaned = sanitizePredictedPrompt(raw)
    if (cleaned && normalizeCompare(cleaned) !== normalizeCompare(ctx.lastUserPrompt)) {
      return { suggestion: cleaned, strategy: "llm" }
    }
    return {
      suggestion: fallbackToHeuristic ? predictNextPromptHeuristic(ctx) : undefined,
      strategy: fallbackToHeuristic ? "heuristic-fallback" : "llm"
    }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    return {
      suggestion: fallbackToHeuristic ? predictNextPromptHeuristic(ctx) : undefined,
      strategy: "heuristic-fallback",
      error
    }
  } finally {
    clearTimeout(timer)
    if (options.signal) {
      options.signal.removeEventListener("abort", onParentAbort)
    }
  }
}

/**
 * Compute mid-input `/command` prefix ghost text when the cursor is at the end of a
 * single-line slash command input.
 */
export function computeSlashCommandGhostSuggestion(
  input: string,
  cursorOffset: number,
  commands: ReadonlyArray<SlashCommandDescriptor> = BUILTIN_SLASH_COMMANDS,
  renderOptions: GhostRenderOptions = {}
): GhostSuggestion | undefined {
  if (input.length === 0 || !input.startsWith("/") || input.includes("\n")) return undefined
  if (cursorOffset !== input.length) return undefined

  const afterSlash = input.slice(1)
  if (afterSlash.length === 0) return undefined

  const spaceIdx = afterSlash.indexOf(" ")
  if (spaceIdx === -1) {
    const needle = afterSlash.toLowerCase()
    let bestMatch: { readonly token: string; readonly cmd: SlashCommandDescriptor; readonly isPrimary: boolean } | undefined
    for (const cmd of commands) {
      const nameLow = cmd.name.toLowerCase()
      if (nameLow.startsWith(needle) && nameLow.length > needle.length) {
        if (
          !bestMatch ||
          !bestMatch.isPrimary ||
          nameLow.length < bestMatch.token.length ||
          (nameLow.length === bestMatch.token.length && nameLow.localeCompare(bestMatch.token) < 0)
        ) {
          bestMatch = { token: cmd.name, cmd, isPrimary: true }
        }
        continue
      }
      for (const alias of cmd.aliases ?? []) {
        const aliasLow = alias.toLowerCase()
        if (aliasLow.startsWith(needle) && aliasLow.length > needle.length) {
          if (!bestMatch || (!bestMatch.isPrimary && aliasLow.length < bestMatch.token.length)) {
            bestMatch = { token: alias, cmd, isPrimary: false }
          }
        }
      }
    }
    if (!bestMatch) return undefined
    const suffix = bestMatch.token.slice(afterSlash.length)
    const fullText = `/${bestMatch.token}`
    return {
      id: `slash:${bestMatch.token}`,
      source: "slash-command",
      prefix: input,
      suffix,
      fullText,
      hintLabel: bestMatch.cmd.description,
      renderMeta: computeGhostRenderMetadata(input, suffix, "slash-command", renderOptions)
    }
  }

  // Exact `/command ` followed by empty arg tail -> show dimmed progressive argsHint preview
  const cmdName = afterSlash.slice(0, spaceIdx).toLowerCase()
  const rest = afterSlash.slice(spaceIdx + 1)
  if (rest.length > 0) return undefined
  const matched = commands.find(
    (c) =>
      c.name.toLowerCase() === cmdName ||
      (c.aliases ?? []).some((a) => a.toLowerCase() === cmdName)
  )
  if (!matched?.argsHint || matched.argsHint.trim().length === 0) return undefined
  const hint = matched.argsHint.trim()
  return {
    id: `slash-hint:${matched.name}`,
    source: "slash-command",
    prefix: input,
    suffix: hint,
    fullText: input,
    hintLabel: matched.description,
    isArgHintPreview: true,
    renderMeta: computeGhostRenderMetadata(input, hint, "slash-command", renderOptions)
  }
}

function rankHistoryCandidatesForPrefix(
  records: ReadonlyArray<PromptHistoryRecord>,
  projectRoot?: string,
  sessionId?: string
): ReadonlyArray<PromptHistoryRecord> {
  return [...records].sort((a, b) => {
    const aSession = sessionId && a.sessionId === sessionId ? 1 : 0
    const bSession = sessionId && b.sessionId === sessionId ? 1 : 0
    if (bSession !== aSession) return bSession - aSession
    const aProject = projectRoot && a.project === projectRoot ? 1 : 0
    const bProject = projectRoot && b.project === projectRoot ? 1 : 0
    if (bProject !== aProject) return bProject - aProject
    return b.timestamp - a.timestamp
  })
}

/**
 * Compute mid-input `!bash` history prefix ghost text when typing a `!` shell escape command
 * with cursor at end-of-line.
 */
export function computeBashHistoryGhostSuggestion(
  input: string,
  cursorOffset: number,
  historyRecords: ReadonlyArray<PromptHistoryRecord>,
  options: GhostRenderOptions & {
    readonly projectRoot?: string | undefined
    readonly sessionId?: string | undefined
  } = {}
): GhostSuggestion | undefined {
  if (input.length < 2 || !input.startsWith("!") || input.includes("\n")) return undefined
  if (cursorOffset !== input.length) return undefined

  const typedBody = input.slice(1)
  if (typedBody.trim().length === 0) return undefined
  const needleLower = typedBody.toLowerCase()

  const ranked = rankHistoryCandidatesForPrefix(
    historyRecords,
    options.projectRoot,
    options.sessionId
  )
  for (const rec of ranked) {
    const display = rec.display.trim()
    const isBash = rec.mode === "bash" || display.startsWith("!")
    if (!isBash) continue
    const normalizedBody = display.startsWith("!") ? display.slice(1) : display
    if (normalizedBody.includes("\n")) continue
    if (
      normalizedBody.toLowerCase().startsWith(needleLower) &&
      normalizedBody.length > typedBody.length
    ) {
      const suffix = normalizedBody.slice(typedBody.length)
      const fullText = `!${normalizedBody}`
      return {
        id: `bash-history:${rec.timestamp}:${fullText.slice(0, 32)}`,
        source: "bash-history",
        prefix: input,
        suffix,
        fullText,
        hintLabel: "bash history",
        renderMeta: computeGhostRenderMetadata(input, suffix, "bash-history", options)
      }
    }
  }
  return undefined
}

/**
 * Optional mid-input general prompt history prefix ghost text (requires >= 3 chars).
 */
export function computePromptHistoryGhostSuggestion(
  input: string,
  cursorOffset: number,
  historyRecords: ReadonlyArray<PromptHistoryRecord>,
  options: GhostRenderOptions & {
    readonly projectRoot?: string | undefined
    readonly sessionId?: string | undefined
    readonly minChars?: number | undefined
  } = {}
): GhostSuggestion | undefined {
  const minChars = Math.max(2, options.minChars ?? 3)
  if (
    input.length < minChars ||
    input.startsWith("/") ||
    input.startsWith("!") ||
    input.includes("\n")
  ) {
    return undefined
  }
  if (cursorOffset !== input.length) return undefined

  const needleLower = input.toLowerCase()
  const ranked = rankHistoryCandidatesForPrefix(
    historyRecords,
    options.projectRoot,
    options.sessionId
  )
  for (const rec of ranked) {
    if (rec.mode === "bash" || rec.mode === "command") continue
    const display = rec.display.trim()
    if (display.startsWith("/") || display.startsWith("!") || display.includes("\n")) continue
    if (display.toLowerCase().startsWith(needleLower) && display.length > input.length) {
      const suffix = display.slice(input.length)
      return {
        id: `prompt-history:${rec.timestamp}:${display.slice(0, 32)}`,
        source: "prompt-history",
        prefix: input,
        suffix,
        fullText: display,
        hintLabel: "prompt history",
        renderMeta: computeGhostRenderMetadata(input, suffix, "prompt-history", options)
      }
    }
  }
  return undefined
}

/**
 * Stateful controller managing next-prompt predictions, mid-input `/command` &
 * `!bash` ghost text, `Tab`/`Right` acceptance, and clean invalidation.
 */
export class GhostSuggestionController {
  private readonly options: GhostSuggestionControllerOptions
  private state: GhostSuggestionState = {
    active: undefined,
    source: "none",
    dimmed: true,
    revision: 0,
    pendingNextPrompt: false
  }
  private cachedNextPrompt: GhostSuggestion | undefined
  private inflightAbort: AbortController | undefined
  private effectRunner: Pick<UiEffectRunner, "run"> | undefined
  private disposed = false

  constructor(options: GhostSuggestionControllerOptions = {}) {
    this.options = options
  }

  setEffectRunner(runner: Pick<UiEffectRunner, "run"> | undefined): void {
    this.effectRunner = runner
  }

  private resolveCommands(): ReadonlyArray<SlashCommandDescriptor> {
    if (!this.options.commands) return BUILTIN_SLASH_COMMANDS
    return typeof this.options.commands === "function"
      ? this.options.commands()
      : this.options.commands
  }

  private renderOptions(): GhostRenderOptions {
    return {
      maxWidth: this.options.maxRenderWidth,
      theme: this.options.theme
    }
  }

  private emit(next: GhostSuggestionState): GhostSuggestionState {
    this.state = next
    try {
      this.options.onChange?.(next)
    } catch {
      // Never throw from UI observer
    }
    return next
  }

  private abortInflight(): void {
    if (this.inflightAbort) {
      this.inflightAbort.abort()
      this.inflightAbort = undefined
    }
  }

  getState(): GhostSuggestionState {
    return this.state
  }

  /**
   * Recompute or invalidate active ghost text for the current composer text and cursor offset.
   */
  updateInput(input: string, cursorOffset: number): GhostSuggestionState {
    if (this.disposed) return this.state

    if (input.length === 0) {
      if (this.cachedNextPrompt && cursorOffset === 0) {
        return this.emit({
          active: this.cachedNextPrompt,
          source: "next-prompt",
          dimmed: true,
          revision: this.state.revision + 1,
          pendingNextPrompt: this.state.pendingNextPrompt
        })
      }
      return this.emit({
        active: undefined,
        source: "none",
        dimmed: true,
        revision: this.state.revision + 1,
        pendingNextPrompt: this.state.pendingNextPrompt
      })
    }

    // User started typing -> cancel any pending next-prompt prediction
    this.abortInflight()

    const renderOpts = this.renderOptions()
    let candidate: GhostSuggestion | undefined

    if (input.startsWith("/")) {
      candidate = computeSlashCommandGhostSuggestion(
        input,
        cursorOffset,
        this.resolveCommands(),
        renderOpts
      )
    } else if (input.startsWith("!")) {
      const history = this.options.getHistoryRecords?.() ?? []
      candidate = computeBashHistoryGhostSuggestion(input, cursorOffset, history, {
        ...renderOpts,
        projectRoot: this.options.projectRoot,
        sessionId: this.options.sessionId
      })
    } else if (this.options.enablePromptHistoryGhost === true) {
      const history = this.options.getHistoryRecords?.() ?? []
      candidate = computePromptHistoryGhostSuggestion(input, cursorOffset, history, {
        ...renderOpts,
        projectRoot: this.options.projectRoot,
        sessionId: this.options.sessionId
      })
    }

    return this.emit({
      active: candidate,
      source: candidate ? candidate.source : "none",
      dimmed: true,
      revision: this.state.revision + 1,
      pendingNextPrompt: false,
      ...(candidate ? {} : { lastInvalidationReason: "input-mismatch" })
    })
  }

  /**
   * Generate a contextual next-prompt ghost suggestion after an assistant turn completes.
   * Only populates the active suggestion if the composer is still empty when prediction finishes.
   */
  async requestNextPrompt(
    turnContext: NextPromptTurnContext,
    options: LocalLlmNextPromptOptions & {
      readonly currentInput?: string | undefined
      readonly isStreaming?: boolean | undefined
    } = {}
  ): Promise<NextPromptPredictionResult> {
    if (this.disposed || options.isStreaming === true) {
      return { suggestion: undefined, strategy: "heuristic" }
    }
    if ((options.currentInput ?? "").length > 0) {
      return { suggestion: undefined, strategy: "heuristic" }
    }

    this.abortInflight()
    const controller = new AbortController()
    this.inflightAbort = controller
    const startRev = this.state.revision + 1

    this.emit({
      ...this.state,
      revision: startRev,
      pendingNextPrompt: true
    })

    const outcome = await predictNextPromptWithLocalLlm(turnContext, {
      ...(this.effectRunner ? { effectRunner: this.effectRunner } : {}),
      ...options,
      signal: controller.signal
    })

    if (this.inflightAbort === controller) {
      this.inflightAbort = undefined
    }

    // Drop stale response if invalidated/edited/disposed while in flight
    if (this.disposed || controller.signal.aborted || this.state.revision !== startRev) {
      return outcome
    }

    if (outcome.suggestion) {
      const suggestion: GhostSuggestion = {
        id: `next-prompt:${startRev}`,
        source: "next-prompt",
        prefix: "",
        suffix: outcome.suggestion,
        fullText: outcome.suggestion,
        hintLabel: "suggested follow-up",
        renderMeta: computeGhostRenderMetadata(
          "",
          outcome.suggestion,
          "next-prompt",
          this.renderOptions()
        )
      }
      this.cachedNextPrompt = suggestion
      this.emit({
        active: suggestion,
        source: "next-prompt",
        dimmed: true,
        revision: this.state.revision + 1,
        pendingNextPrompt: false
      })
    } else {
      this.cachedNextPrompt = undefined
      this.emit({
        active: undefined,
        source: "none",
        dimmed: true,
        revision: this.state.revision + 1,
        pendingNextPrompt: false
      })
    }

    return outcome
  }

  /**
   * Accept the currently active ghost suggestion via `Tab`, `Right` (at EOL), or `Enter`
   * (for empty-composer next-prompt submit when `submitNextPromptOnEnter` is enabled).
   */
  accept(
    trigger: "tab" | "right" | "enter",
    currentInput: string,
    cursorOffset: number
  ): GhostAcceptResult {
    const active = this.state.active
    if (!active || active.isArgHintPreview) return { accepted: false }
    if (cursorOffset !== currentInput.length) return { accepted: false }
    if (currentInput !== active.prefix) return { accepted: false }

    if (trigger === "enter") {
      if (active.source !== "next-prompt" || !this.options.submitNextPromptOnEnter) {
        return { accepted: false }
      }
      const text = active.fullText
      this.invalidate("accepted-enter")
      return {
        accepted: true,
        nextText: text,
        cursorOffset: text.length,
        source: active.source,
        submitImmediately: true
      }
    }

    const nextText = active.fullText
    this.invalidate(`accepted-${trigger}`)
    return {
      accepted: true,
      nextText,
      cursorOffset: nextText.length,
      source: active.source,
      submitImmediately: false
    }
  }

  /**
   * Cleanly invalidate any active or pending ghost suggestion (e.g. on Escape,
   * turn start, focus loss, or submit).
   */
  invalidate(reason: string): GhostSuggestionState {
    this.abortInflight()
    this.cachedNextPrompt = undefined
    return this.emit({
      active: undefined,
      source: "none",
      dimmed: true,
      revision: this.state.revision + 1,
      pendingNextPrompt: false,
      lastInvalidationReason: reason
    })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.abortInflight()
    this.cachedNextPrompt = undefined
    this.state = {
      active: undefined,
      source: "none",
      dimmed: true,
      revision: this.state.revision + 1,
      pendingNextPrompt: false,
      lastInvalidationReason: "disposed"
    }
  }
}

// ---------------------------------------------------------------------------
// Double-Esc Clear-With-History-Save Guard (`R2-27`)
// ---------------------------------------------------------------------------

export interface DoubleEscResult {
  readonly action: "arm" | "clear" | "noop"
  readonly savedDraft?: string | undefined
}

export class DoubleEscClearGuard {
  private readonly windowMs: number
  private armedAtMs: number | undefined

  constructor(windowMs: number = 600) {
    this.windowMs = Math.max(100, Math.floor(windowMs))
  }

  handleEscape(currentInput: string, nowMs: number = Date.now()): DoubleEscResult {
    const trimmed = currentInput.trim()
    if (trimmed.length === 0) {
      this.armedAtMs = undefined
      return { action: "noop" }
    }
    if (this.armedAtMs !== undefined && nowMs - this.armedAtMs <= this.windowMs) {
      this.armedAtMs = undefined
      return { action: "clear", savedDraft: currentInput }
    }
    this.armedAtMs = nowMs
    return { action: "arm" }
  }

  reset(): void {
    this.armedAtMs = undefined
  }

  isArmed(nowMs: number = Date.now()): boolean {
    return this.armedAtMs !== undefined && nowMs - this.armedAtMs <= this.windowMs
  }
}
