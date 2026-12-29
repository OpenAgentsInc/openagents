/**
 * Post-turn sidecar helpers for `sessionDriver.ts`:
 *  - `suggestNextPromptWithPq4a`: non-blocking follow-up prompt suggestion via PQ4A
 *  - `createSessionDragoonEvalTracker`: non-blocking post-turn `Dragoon-Eval` synthesis hook
 */
import {
  deriveFallbackSessionTitle,
  sanitizeGeneratedSessionTitle
} from "@openagentsinc/agent/server/index.ts"
import {
  createDragoonEvalBackgroundWorker,
  persistedToolDiffToUnifiedDiff,
  resolveDragoonEvalBaseUrl,
  type DragoonEvalBackgroundWorker,
  type DragoonEvalWorkerOptions
} from "@openagentsinc/agent/psionic-engine/zeratul/index.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import { probeLocalPsionicPq4aContention } from "../chat/localPsionic.ts"
import {
  buildOpenAgentsCloudEndpoint,
  isSupportedLocalZeratulModel,
  OPENAGENTS_PQ4A_MODEL_ID,
  requestNonStreamingChatTurnAsync,
  type ChatEndpoint,
  type ExecutionMode
} from "../chat/provider.ts"

export interface NextPromptSuggestionResult {
  readonly ok: boolean
  readonly suggestion: string | null
  readonly model?: string | undefined
}

export interface SessionTitleGenerationResult {
  readonly ok: boolean
  readonly title: string
  readonly source: "llm" | "fallback"
  readonly model?: string | undefined
}

function sanitizePq4aFollowUpSuggestion(raw: string, lastUserPrompt: string): string | null {
  const withoutThink = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, " ")
    .replace(/<think>[\s\S]*$/gi, " ")
  const line = withoutThink
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !l.startsWith("```"))
  if (!line) return null
  const cleaned = line
    .replace(/^(?:next prompt|suggested follow-?up|suggestion|follow-?up|user)\s*:\s*/i, "")
    .replace(/^[-*•]\s+/, "")
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
  if (cleaned.length < 4 || cleaned.length > 110) return null
  const normA = cleaned.toLowerCase().replace(/\s+/g, " ")
  const normB = lastUserPrompt.trim().toLowerCase().replace(/\s+/g, " ")
  if (normA === normB) return null
  return cleaned
}

/**
 * Generates ONE natural follow-up user message after a final assistant reply completes,
 * using the same main PQ4A model (local `:8093` when uncontested, or Cloud `openagents/pq4a`).
 */
export async function suggestNextPromptWithPq4a(options: {
  readonly lastUserPrompt: string
  readonly lastAssistantResponse: string
  readonly toolNames?: ReadonlyArray<string> | undefined
  readonly preferredProvider?: string | undefined
  readonly preferredModel?: string | undefined
  readonly homeDir?: string | undefined
  readonly mode?: ExecutionMode | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<NextPromptSuggestionResult> {
  const lastAssistant = options.lastAssistantResponse.trim()
  if (lastAssistant.length === 0) {
    return { ok: true, suggestion: null }
  }
  const lastUser = options.lastUserPrompt.trim()
  const preferCloud =
    options.preferredProvider === "openagents" ||
    (options.preferredModel?.startsWith("openagents/") ?? false)

  let endpoint: ChatEndpoint | undefined
  if (!preferCloud) {
    const probe = await probeLocalPsionicPq4aContention(8093, {
      fetchImpl: options.fetchImpl,
      timeoutMs: 300,
      checkHeavyLock: options.fetchImpl === undefined
    })
    if (probe.reachable && !probe.contested) {
      endpoint = {
        provider: "psionic-local",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "psionic/zeratul",
        executionStrategy: "kv-append"
      }
    }
  }

  if (!endpoint && cloudCapabilities.cloudEnabled && options.mode !== "local") {
    const storedAuth = cloudCapabilities.readStoredCloudAuth(options.homeDir)
    if (storedAuth) {
      endpoint = buildOpenAgentsCloudEndpoint(storedAuth, OPENAGENTS_PQ4A_MODEL_ID)
    }
  }

  if (!endpoint) {
    return { ok: false, suggestion: null }
  }

  const toolsSummary =
    options.toolNames && options.toolNames.length > 0
      ? `\nTools used in last turn: ${options.toolNames.slice(0, 6).join(", ")}`
      : ""

  const messages = [
    {
      role: "system" as const,
      content:
        "You predict the single most natural next message the user would type to continue this conversation. Reply with ONLY the suggested user message (5-14 words, plain text, no quotes, no markdown, no preamble)."
    },
    {
      role: "user" as const,
      content: [
        lastUser.length > 0 ? `User previously asked: ${lastUser.slice(0, 500)}` : "",
        `Assistant just replied: ${lastAssistant.slice(0, 900)}`,
        toolsSummary
      ]
        .filter((s) => s.length > 0)
        .join("\n")
    }
  ]

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(new Error("Suggestion timeout")), 10_000)
  timer.unref?.()
  try {
    const res = await requestNonStreamingChatTurnAsync(endpoint, messages, {
      toolChoice: "none",
      reasoningEffort: "off",
      maxOutputTokens: 160,
      signal: ctrl.signal,
      fetchImpl: options.fetchImpl
    })
    const suggestion = sanitizePq4aFollowUpSuggestion(res.text, lastUser)
    return {
      ok: true,
      suggestion,
      model: endpoint.model
    }
  } catch {
    return { ok: false, suggestion: null, model: endpoint.model }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Generates a concise conversation title of strictly fewer than 5 words (`1..4` words)
 * from the opening user prompt, using local PQ4A (`:8093`) or Cloud `openagents/pq4a`,
 * with a deterministic `<5`-word fallback if inference is unavailable.
 */
export async function generateSessionTitleWithPq4a(options: {
  readonly prompt: string
  readonly preferredProvider?: string | undefined
  readonly preferredModel?: string | undefined
  readonly homeDir?: string | undefined
  readonly mode?: ExecutionMode | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}): Promise<SessionTitleGenerationResult> {
  const prompt = options.prompt.trim()
  const fallback = deriveFallbackSessionTitle(prompt)
  if (prompt.length === 0) {
    return { ok: true, title: fallback, source: "fallback" }
  }

  const preferCloud =
    options.preferredProvider === "openagents" ||
    (options.preferredModel?.startsWith("openagents/") ?? false)

  let endpoint: ChatEndpoint | undefined
  if (!preferCloud) {
    const probe = await probeLocalPsionicPq4aContention(8093, {
      fetchImpl: options.fetchImpl,
      timeoutMs: 300,
      checkHeavyLock: options.fetchImpl === undefined
    })
    if (probe.reachable && !probe.contested) {
      endpoint = {
        provider: "psionic-local",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "psionic/zeratul",
        executionStrategy: "kv-append"
      }
    }
  }

  if (!endpoint && cloudCapabilities.cloudEnabled && options.mode !== "local") {
    const storedAuth = cloudCapabilities.readStoredCloudAuth(options.homeDir)
    if (storedAuth) {
      endpoint = buildOpenAgentsCloudEndpoint(storedAuth, OPENAGENTS_PQ4A_MODEL_ID)
    }
  }

  if (!endpoint) {
    return { ok: false, title: fallback, source: "fallback" }
  }

  const messages = [
    {
      role: "system" as const,
      content:
        "You are a conversation title generator. NEVER answer, greet, or reply to the user message. Your ONLY job is to output a concise 2-to-4-word title (strictly fewer than 5 words) summarizing the topic of the quoted message. Reply with ONLY the plain-text title: no quotes, no markdown, no trailing punctuation, no preamble."
    },
    {
      role: "user" as const,
      content: `Generate a 2 to 4 word title summarizing this opening message (do NOT answer or reply to it):\n<message>\n${prompt.slice(0, 600)}\n</message>\nTitle:`
    }
  ]

  const ctrl = new AbortController()
  const timer = setTimeout(
    () => ctrl.abort(new Error("Title generation timeout")),
    options.timeoutMs ?? 25_000
  )
  timer.unref?.()
  try {
    const res = await requestNonStreamingChatTurnAsync(endpoint, messages, {
      toolChoice: "none",
      reasoningEffort: "off",
      maxOutputTokens: 32,
      signal: ctrl.signal,
      fetchImpl: options.fetchImpl
    })
    const title = sanitizeGeneratedSessionTitle(res.text)
    if (title) {
      return {
        ok: true,
        title,
        source: "llm",
        model: endpoint.model
      }
    }
    return { ok: true, title: fallback, source: "fallback", model: endpoint.model }
  } catch {
    return { ok: false, title: fallback, source: "fallback", model: endpoint.model }
  } finally {
    clearTimeout(timer)
  }
}

export interface SessionDragoonEvalTracker {
  readonly createTurnCollector: () => {
    readonly observeDiff: (diff: unknown) => void
    readonly finalizeTurn: (prompt: string, aborted: boolean) => void
  }
  readonly dispose: () => Promise<void>
}

export function createSessionDragoonEvalTracker(input: {
  readonly sessionId: string
  readonly cwd: string
  readonly hasCustomSessionFetch: boolean
  readonly getEndpoint: () => ChatEndpoint
  readonly dragoonEval?:
    | (DragoonEvalWorkerOptions & { readonly enabled?: boolean | undefined })
    | undefined
}): SessionDragoonEvalTracker {
  let worker: DragoonEvalBackgroundWorker | undefined
  let completedTurnCounter = 0

  const getOrCreateWorker = (): DragoonEvalBackgroundWorker | undefined => {
    if (input.dragoonEval?.enabled === false) return undefined
    const bgEnv = (process.env["OA_DRAGOON_EVAL_BACKGROUND"] ?? "").trim().toLowerCase()
    if (bgEnv === "0" || bgEnv === "off" || bgEnv === "false" || bgEnv === "none") {
      return undefined
    }
    const resolvedBaseUrl = resolveDragoonEvalBaseUrl(input.dragoonEval?.baseUrl)
    if (!resolvedBaseUrl) return undefined
    const ep = input.getEndpoint()
    const hasExplicitDragoonEnv = Boolean(
      process.env["OA_DRAGOON_BASE_URL"]?.trim() ||
        process.env["OA_DRAGOON_URL"]?.trim() ||
        process.env["PSIONIC_DRAGOON_URL"]?.trim()
    )
    const autoEnabled =
      input.dragoonEval !== undefined ||
      bgEnv === "1" ||
      bgEnv === "true" ||
      hasExplicitDragoonEnv ||
      (!input.hasCustomSessionFetch &&
        (isSupportedLocalZeratulModel(ep.model) || ep.executionStrategy === "zeratul-crafted"))
    if (!autoEnabled) return undefined
    if (!worker) {
      worker = createDragoonEvalBackgroundWorker({
        defaultRepoRoot: input.cwd,
        ...input.dragoonEval,
        baseUrl: input.dragoonEval?.baseUrl
      })
    }
    return worker
  }

  return {
    createTurnCollector() {
      const turnEditDiffs: Array<string> = []
      const turnEditedSourceFiles: Array<string> = []
      let turnEditDiffBytes = 0
      return {
        observeDiff(diff: unknown) {
          if (!diff || turnEditDiffs.length >= 8 || turnEditDiffBytes >= 16_384) return
          const unified = persistedToolDiffToUnifiedDiff(input.cwd, diff)
          if (!unified) return
          turnEditDiffs.push(unified.unified)
          turnEditDiffBytes += unified.unified.length
          if (!turnEditedSourceFiles.includes(unified.relPath)) {
            turnEditedSourceFiles.push(unified.relPath)
          }
        },
        finalizeTurn(prompt: string, aborted: boolean) {
          completedTurnCounter += 1
          if (aborted || turnEditDiffs.length === 0) return
          getOrCreateWorker()?.enqueue({
            schemaVersion: "ATIF-v2.0",
            trajectoryId: `${input.sessionId}:turn-${completedTurnCounter}`,
            sessionId: input.sessionId,
            turnNumber: completedTurnCounter,
            bugSummary: prompt.slice(0, 512),
            bugFixDiff: turnEditDiffs.join("\n"),
            sourceFiles: turnEditedSourceFiles,
            repoRoot: input.cwd
          })
        }
      }
    },
    async dispose() {
      if (worker) await worker.dispose()
    }
  }
}
