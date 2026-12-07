// Firm reason: 6 (Electron main Pro SessionStart hydration & Interaction auto-resume / one-click confirm bridge #14383).
import type {
  AckInteractionResumeResponse,
  InteractionResumeQueueItem,
  InteractionResumeQueueResponse,
  LocalSessionHarness
} from "@openagentsinc/shared/interactions.ts"
import type { DesktopAuthSession } from "../auth.ts"

const BRIDGE_HTTP_TIMEOUT_MS = 10_000

export interface ProResumeBridgeDeps {
  readonly getAuthSession: () => DesktopAuthSession | null
  readonly getActiveCwd: () => string
  readonly getActiveConversationId: () => string | null
  readonly injectPromptIntoSession: (input: {
    readonly conversationId: string
    readonly cwd: string
    readonly prompt: string
    readonly constraintRule: string
  }) => Promise<boolean>
  readonly emitIdeEvent?: ((event: Record<string, unknown>) => void) | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export interface SessionHydrationSummary {
  readonly ok: boolean
  readonly matchedProjectId: string | null
  readonly userFactCount: number
  readonly projectFactCount: number
  readonly teamFactCount: number
  readonly renderedContextMarkdown: string
  readonly resumeQueue: InteractionResumeQueueResponse
}

export interface ResumeSyncSummary {
  readonly ok: boolean
  readonly autoInjectedIds: ReadonlyArray<string>
  readonly confirmReadyItems: ReadonlyArray<InteractionResumeQueueItem>
}

export class ProInteractionResumeBridge {
  readonly #deps: ProInteractionResumeBridgeDepsInternal

  constructor(deps: ProResumeBridgeDeps) {
    this.#deps = {
      ...deps,
      fetchFn: deps.fetchImpl ?? fetch
    }
  }

  async #request<T>(
    method: "GET" | "POST",
    routePath: string,
    body?: Record<string, unknown>
  ): Promise<{ readonly ok: boolean; readonly status: number; readonly data: T | null; readonly error?: string | undefined }> {
    const session = this.#deps.getAuthSession()
    if (!session || !session.accessToken || !session.origin) {
      return { ok: false, status: 401, data: null, error: "Not logged in to OpenAgents Cloud" }
    }
    const base = session.origin.replace(/\/+$/, "")
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), BRIDGE_HTTP_TIMEOUT_MS)
    try {
      const res = await this.#deps.fetchFn(`${base}${routePath}`, {
        method,
        headers: {
          accept: "application/json",
          authorization: `Bearer ${session.accessToken}`,
          ...(body !== undefined ? { "content-type": "application/json" } : {})
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal
      })
      const json = (await res.json().catch(() => null)) as T | null
      if (!res.ok) {
        const errMsg =
          json && typeof json === "object" && "error" in json && typeof (json as Record<string, unknown>)["error"] === "string"
            ? String((json as Record<string, unknown>)["error"])
            : `HTTP ${res.status}`
        return { ok: false, status: res.status, data: null, error: errMsg }
      }
      return { ok: true, status: res.status, data: json }
    } catch (err) {
      return {
        ok: false,
        status: 502,
        data: null,
        error: err instanceof Error ? err.message : String(err)
      }
    } finally {
      clearTimeout(timer)
    }
  }

  async hydrateSessionContext(opts?: {
    readonly cwd?: string | undefined
    readonly projectId?: string | undefined
    readonly localSessionId?: string | undefined
    readonly harness?: LocalSessionHarness | undefined
  }): Promise<SessionHydrationSummary> {
    const cwd = opts?.cwd ?? this.#deps.getActiveCwd()
    const sessionId = opts?.localSessionId ?? this.#deps.getActiveConversationId() ?? undefined
    const harness = opts?.harness ?? "openagents-desktop"
    const qs = new URLSearchParams()
    if (cwd) qs.set("cwd", cwd)
    if (opts?.projectId) qs.set("projectId", opts.projectId)
    if (sessionId) qs.set("localSessionId", sessionId)
    qs.set("harness", harness)

    const resp = await this.#request<{
      readonly matchedProject?: { readonly id: string } | null
      readonly userFacts?: ReadonlyArray<unknown>
      readonly projectFacts?: ReadonlyArray<unknown>
      readonly teamFacts?: ReadonlyArray<unknown>
      readonly renderedContextMarkdown?: string
      readonly resumeQueue?: InteractionResumeQueueResponse
    }>("GET", `/api/context/session-start?${qs.toString()}`)

    if (!resp.ok || !resp.data) {
      return {
        ok: false,
        matchedProjectId: null,
        userFactCount: 0,
        projectFactCount: 0,
        teamFactCount: 0,
        renderedContextMarkdown: "",
        resumeQueue: { items: [], autoInjectCount: 0, confirmReadyCount: 0 }
      }
    }

    return {
      ok: true,
      matchedProjectId: resp.data.matchedProject?.id ?? null,
      userFactCount: resp.data.userFacts?.length ?? 0,
      projectFactCount: resp.data.projectFacts?.length ?? 0,
      teamFactCount: resp.data.teamFacts?.length ?? 0,
      renderedContextMarkdown: resp.data.renderedContextMarkdown ?? "",
      resumeQueue: resp.data.resumeQueue ?? {
        items: [],
        autoInjectCount: 0,
        confirmReadyCount: 0
      }
    }
  }

  async syncResumeQueueOnce(opts?: {
    readonly cwd?: string | undefined
    readonly localSessionId?: string | undefined
    readonly harness?: LocalSessionHarness | undefined
  }): Promise<ResumeSyncSummary> {
    const qs = new URLSearchParams()
    qs.set("harness", opts?.harness ?? "openagents-desktop")
    if (opts?.localSessionId) qs.set("localSessionId", opts.localSessionId)
    if (opts?.cwd) qs.set("cwd", opts.cwd)

    const resp = await this.#request<InteractionResumeQueueResponse>(
      "GET",
      `/api/interactions/resume-queue?${qs.toString()}`
    )
    if (!resp.ok || !resp.data) {
      return { ok: false, autoInjectedIds: [], confirmReadyItems: [] }
    }

    const autoInjectedIds: Array<string> = []
    const confirmReadyItems: Array<InteractionResumeQueueItem> = []

    for (const item of resp.data.items) {
      const binding = item.interaction.localSessionBinding
      const targetSessionId =
        binding?.localSessionId ??
        opts?.localSessionId ??
        this.#deps.getActiveConversationId() ??
        ""
      const targetCwd = binding?.cwd ?? opts?.cwd ?? this.#deps.getActiveCwd()

      if (item.deliveryMode === "auto_inject" && targetSessionId) {
        const injected = await this.#deps.injectPromptIntoSession({
          conversationId: targetSessionId,
          cwd: targetCwd,
          prompt: item.resumePrompt,
          constraintRule: item.appliedConstraintRule
        })
        if (injected) {
          await this.#request<AckInteractionResumeResponse>(
            "POST",
            `/api/interactions/${encodeURIComponent(item.interaction.interactionId)}/ack-resume`,
            {}
          )
          autoInjectedIds.push(item.interaction.interactionId)
          this.#deps.emitIdeEvent?.({
            kind: "pro_interaction_resumed",
            interactionId: item.interaction.interactionId,
            conversationId: targetSessionId,
            mode: "auto"
          })
        }
      } else {
        confirmReadyItems.push(item)
        this.#deps.emitIdeEvent?.({
          kind: "pro_interaction_confirm_ready",
          interactionId: item.interaction.interactionId,
          conversationId: targetSessionId,
          respondentLabel: item.respondentLabel,
          appliedConstraintRule: item.appliedConstraintRule
        })
      }
    }

    return {
      ok: true,
      autoInjectedIds,
      confirmReadyItems
    }
  }

  async confirmAndFeedSession(input: {
    readonly interactionId: string
    readonly conversationId?: string | undefined
    readonly cwd?: string | undefined
    readonly choiceId?: string | undefined
    readonly freeformText?: string | undefined
  }): Promise<{ readonly ok: boolean; readonly injected: boolean; readonly resumePrompt: string; readonly error?: string | undefined }> {
    const ack = await this.#request<AckInteractionResumeResponse>(
      "POST",
      `/api/interactions/${encodeURIComponent(input.interactionId)}/ack-resume`,
      {
        confirmPending: true,
        ...(input.choiceId ? { choiceId: input.choiceId } : {}),
        ...(input.freeformText ? { freeformText: input.freeformText } : {})
      }
    )
    if (!ack.ok || !ack.data) {
      return {
        ok: false,
        injected: false,
        resumePrompt: "",
        ...(ack.error ? { error: ack.error } : {})
      }
    }

    const targetConv =
      input.conversationId ??
      ack.data.interaction.localSessionBinding?.localSessionId ??
      this.#deps.getActiveConversationId() ??
      ""
    const targetCwd =
      input.cwd ??
      ack.data.interaction.localSessionBinding?.cwd ??
      this.#deps.getActiveCwd()

    let injected = false
    if (targetConv) {
      injected = await this.#deps.injectPromptIntoSession({
        conversationId: targetConv,
        cwd: targetCwd,
        prompt: ack.data.resumePrompt,
        constraintRule: ack.data.appliedConstraintRule
      })
      if (injected) {
        this.#deps.emitIdeEvent?.({
          kind: "pro_interaction_resumed",
          interactionId: input.interactionId,
          conversationId: targetConv,
          mode: "confirm"
        })
      }
    }

    return {
      ok: true,
      injected,
      resumePrompt: ack.data.resumePrompt
    }
  }
}

interface ProInteractionResumeBridgeDepsInternal extends ProResumeBridgeDeps {
  readonly fetchFn: typeof fetch
}
