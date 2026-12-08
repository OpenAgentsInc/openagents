// Firm reason: 1 (Dual Slack turn execution bridge routing multiplayer Slack threads to either Self-Hosted Enrolled Agent Q sidecars at $0.00 or OpenAgents Cloud SessionHub with rate-limited Block Kit progress coalescing).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, Stream } from "effect"
import {
  buildColleagueContextEnvelope,
  lintColleagueDraft,
  type ColleagueContextEnvelope,
  type ColleagueContextFact,
  type ColleagueOperatorRoleSlot,
  type ColleagueStakeholderOwner,
  type ColleagueThreadMessage
} from "@openagentsinc/shared/colleague-communication.ts"
import type {
  SlackAgentQSidecarStatus,
  SlackExecutionTarget,
  SlackSubgoalItem
} from "@openagentsinc/shared/slack-agent.ts"
import { renderSlackThreadStatusBlocks } from "@openagentsinc/shared/slack-agent.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import type { ColleagueModeCriticApi } from "../ColleagueModeCritic.ts"
import type { SessionEventStoreApi } from "../SessionEventStore.ts"
import type { SessionContext, SessionHub } from "../SessionHub.ts"
import type { SlackWebApiClient } from "./SlackWebApiClient.ts"

const STREAM_UPDATE_INTERVAL_MS = 1_250
const TURN_WALL_TIMEOUT_MS = 180_000

interface DesktopControlManifest {
  readonly pid: number
  readonly baseUrl: string
  readonly bearerToken: string
  readonly activeCwd?: string | undefined
  readonly selectedModel?: string | undefined
}

const isProcessAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export const readDesktopAgentQManifest = (): DesktopControlManifest | null => {
  const explicitUrl = (process.env["OA_AGENT_Q_CONTROL_URL"] ?? "").trim()
  const explicitTok = (process.env["OA_AGENT_Q_CONTROL_TOKEN"] ?? "").trim()
  if (explicitUrl.length > 0 && explicitTok.length > 0) {
    return {
      pid: process.pid,
      baseUrl: explicitUrl.replace(/\/+$/, ""),
      bearerToken: explicitTok,
      selectedModel: "agent-q/agent-q"
    }
  }

  const candidatePaths = [
    (process.env["OPENAGENTS_DESKTOP_CONTROL_FILE"] ?? "").trim(),
    path.join(os.homedir(), ".openagents", "desktop-control.json")
  ].filter((p) => p.length > 0)

  for (const manifestPath of candidatePaths) {
    try {
      if (!fs.existsSync(manifestPath)) continue
      const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>
      const pid = Number(raw["pid"] ?? 0)
      const baseUrl = String(raw["baseUrl"] ?? "").trim().replace(/\/+$/, "")
      const bearerToken = String(raw["bearerToken"] ?? "").trim()
      if (!baseUrl || !bearerToken || !isProcessAlive(pid)) continue
      return {
        pid,
        baseUrl,
        bearerToken,
        ...(typeof raw["activeCwd"] === "string" ? { activeCwd: raw["activeCwd"] } : {}),
        ...(typeof raw["selectedModel"] === "string" ? { selectedModel: raw["selectedModel"] } : {})
      }
    } catch {
      // Ignore unreadable or stale manifest
    }
  }
  return null
}

export const probeAgentQSidecarStatus = async (
  fetchImpl: typeof fetch = fetch
): Promise<SlackAgentQSidecarStatus> => {
  const manifest = readDesktopAgentQManifest()
  if (!manifest) {
    return { available: false, baseUrl: null, selectedModel: null, activeCwd: null }
  }
  try {
    const res = await fetchImpl(`${manifest.baseUrl}/v1/status`, {
      headers: { Authorization: `Bearer ${manifest.bearerToken}` },
      signal: AbortSignal.timeout(1_500)
    })
    if (!res.ok) {
      return { available: false, baseUrl: manifest.baseUrl, selectedModel: null, activeCwd: null }
    }
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
    return {
      available: true,
      baseUrl: manifest.baseUrl,
      selectedModel:
        typeof body["selectedModel"] === "string"
          ? body["selectedModel"]
          : (manifest.selectedModel ?? "agent-q/agent-q"),
      activeCwd:
        typeof body["activeCwd"] === "string" ? body["activeCwd"] : (manifest.activeCwd ?? null)
    }
  } catch {
    return { available: false, baseUrl: manifest.baseUrl, selectedModel: null, activeCwd: null }
  }
}

export interface ColleagueTurnContextInput {
  readonly enabled?: boolean | undefined
  readonly operatorId?: string | undefined
  readonly operatorRole: ColleagueOperatorRoleSlot
  readonly activeThread?: ReadonlyArray<ColleagueThreadMessage> | undefined
  readonly contextBank?: ReadonlyArray<ColleagueContextFact> | undefined
  readonly stakeholderOwners?: ReadonlyArray<ColleagueStakeholderOwner> | undefined
  readonly channelLabel?: string | undefined
  readonly audienceLabel?: string | undefined
  readonly audienceMaxWords?: number | undefined
  readonly maxContextFacts?: number | undefined
  readonly additionalContractRules?: ReadonlyArray<string> | undefined
  readonly isRequestedReportOrDiff?: boolean | undefined
  readonly verifiedToolReceipts?: ReadonlyArray<string> | undefined
}

export interface SlackTurnExecutionInput {
  readonly botToken: string
  readonly ownerAccountId: string
  readonly projectId: string
  readonly sessionId: string
  readonly channelId: string
  readonly threadTs: string
  readonly statusMessageTs: string
  readonly personaName: string
  readonly actorLabel: string
  readonly prompt: string
  readonly executionTarget: SlackExecutionTarget
  readonly model: string
  readonly environmentId?: string | undefined
  readonly tainted: boolean
  readonly extraPinnedContext?: string | undefined
  readonly colleagueContext?: ColleagueTurnContextInput | undefined
}

export interface AssembledSlackPinnedContext {
  readonly pinnedContext: string | undefined
  readonly envelope: ColleagueContextEnvelope | null
}

/**
 * Assembles the structured 4-slot Colleague-Mode context envelope (`<operator_role>`,
 * `<active_thread>`, `<context_bank>`, `<colleague_contract>`) when `colleagueContext`
 * is provided and enabled, preserving legacy `extraPinnedContext` verbatim otherwise.
 */
export const assembleSlackTurnPinnedContext = (
  input: Pick<
    SlackTurnExecutionInput,
    "actorLabel" | "prompt" | "threadTs" | "extraPinnedContext" | "colleagueContext"
  >
): AssembledSlackPinnedContext => {
  const ctx = input.colleagueContext
  if (!ctx || ctx.enabled === false) {
    return {
      pinnedContext: input.extraPinnedContext,
      envelope: null
    }
  }

  const baseThread = ctx.activeThread ?? []
  const lastMsg = baseThread[baseThread.length - 1]
  const incomingAlreadyIncluded =
    lastMsg !== undefined &&
    lastMsg.authorLabel === input.actorLabel &&
    lastMsg.text.trim() === input.prompt.trim()
  const activeThread: ReadonlyArray<ColleagueThreadMessage> = incomingAlreadyIncluded
    ? baseThread
    : [
        ...baseThread,
        {
          authorLabel: input.actorLabel,
          text: input.prompt,
          ts: input.threadTs
        }
      ]

  const envelope = buildColleagueContextEnvelope({
    operatorRole: ctx.operatorRole,
    activeThread,
    contextBank: ctx.contextBank ?? [],
    stakeholderOwners: ctx.stakeholderOwners,
    channelLabel: ctx.channelLabel,
    audienceMaxWords: ctx.audienceMaxWords,
    maxContextFacts: ctx.maxContextFacts,
    additionalContractRules: ctx.additionalContractRules
  })

  const extra = input.extraPinnedContext?.trim()
  const pinnedContext = extra && extra.length > 0
    ? `${extra}\n\n${envelope.combinedPrompt}`
    : envelope.combinedPrompt

  return {
    pinnedContext,
    envelope
  }
}

export interface SlackTurnExecutionOutcome {
  readonly status: "completed" | "steered" | "stopped" | "error"
  readonly replyText: string
  readonly costUsdMicros: number
  readonly effectiveTarget: SlackExecutionTarget
}

const extractLatestAssistantSummary = (snap: SessionSnapshot): {
  readonly replyText: string
  readonly activeToolSummary?: string | undefined
} => {
  const assistantMsgs = snap.messages.filter((m) => m.role === "assistant")
  const latest = assistantMsgs[assistantMsgs.length - 1]
  const replyText = latest?.text?.trim() ?? ""
  const runningAct = latest?.activity?.find((a) => a.running === true)
  const runningSummary = runningAct?.command ?? runningAct?.path ?? runningAct?.currentAction
  return {
    replyText,
    ...(runningSummary ? { activeToolSummary: runningSummary.slice(0, 64) } : {})
  }
}

export interface SlackTurnBridge {
  readonly runOrSteerTurn: (
    input: SlackTurnExecutionInput
  ) => Effect.Effect<SlackTurnExecutionOutcome>
  readonly stopSession: (opts: {
    readonly ownerAccountId: string
    readonly sessionId: string
  }) => Effect.Effect<boolean>
}

export const makeSlackTurnBridge = (deps: {
  readonly slackApi: SlackWebApiClient
  readonly hub: SessionHub["Service"]
  readonly eventStore: SessionEventStoreApi
  readonly fetchImpl?: typeof fetch | undefined
  readonly colleagueCritic?: ColleagueModeCriticApi | undefined
  readonly customTurnRunner?: ((input: SlackTurnExecutionInput) => Promise<SlackTurnExecutionOutcome>) | undefined
}): SlackTurnBridge => {
  const { slackApi, hub, eventStore } = deps
  const fetchFn = deps.fetchImpl ?? fetch
  const inFlightAgentQSessions = new Map<string, string>()

  const applyOptionalColleagueLint = (
    input: SlackTurnExecutionInput,
    draftText: string
  ): Effect.Effect<string> => {
    const ctx = input.colleagueContext
    if (!ctx || ctx.enabled === false || draftText.trim().length === 0) {
      return Effect.succeed(draftText)
    }
    if (deps.colleagueCritic) {
      return deps.colleagueCritic
        .lintOutboundDraft({
          operatorId: ctx.operatorId ?? input.personaName,
          channelId: input.channelId,
          draftText,
          audienceLabel: ctx.audienceLabel,
          maxWords: ctx.audienceMaxWords,
          isRequestedReportOrDiff: ctx.isRequestedReportOrDiff,
          verifiedToolReceipts: ctx.verifiedToolReceipts
        })
        .pipe(Effect.map((out) => out.finalText))
    }
    return Effect.succeed(
      lintColleagueDraft({
        draftText,
        maxWords: ctx.audienceMaxWords,
        isRequestedReportOrDiff: ctx.isRequestedReportOrDiff,
        verifiedToolReceipts: ctx.verifiedToolReceipts
      }).rewrittenText
    )
  }

  const pushCardUpdate = Effect.fn("SlackTurnBridge.pushCardUpdate")(function*(
    input: SlackTurnExecutionInput,
    state: {
      readonly status: "running" | "completed" | "stopped" | "error"
      readonly replyText: string
      readonly activeToolSummary?: string | undefined
      readonly subgoals?: ReadonlyArray<SlackSubgoalItem> | undefined
      readonly costUsdMicros: number
      readonly effectiveTarget: SlackExecutionTarget
    }
  ) {
    const card = renderSlackThreadStatusBlocks({
      personaName: input.personaName,
      status: state.status,
      replyText: state.replyText,
      ...(state.activeToolSummary ? { activeToolSummary: state.activeToolSummary } : {}),
      ...(state.subgoals ? { subgoals: state.subgoals } : {}),
      executionTarget: state.effectiveTarget,
      model: input.model,
      tainted: input.tainted,
      costUsdMicros: state.costUsdMicros,
      sessionId: input.sessionId,
      channelId: input.channelId,
      threadTs: input.threadTs
    })
    yield* Effect.tryPromise({
      try: () =>
        slackApi.updateMessage(input.botToken, {
          channel: input.channelId,
          ts: input.statusMessageTs,
          text: card.text,
          blocks: card.blocks
        }),
      catch: (err) => (err instanceof Error ? err.message : String(err))
    }).pipe(Effect.ignore)
  })

  const tryExecuteOnAgentQSidecar = Effect.fn("SlackTurnBridge.tryExecuteOnAgentQSidecar")(
    function*(manifest: DesktopControlManifest, input: SlackTurnExecutionInput) {
      const existingQId = inFlightAgentQSessions.get(input.sessionId)
      if (existingQId) {
        const steerRes = yield* Effect.tryPromise({
          try: () =>
            fetchFn(
              `${manifest.baseUrl}/v1/agent-q/sessions/${encodeURIComponent(existingQId)}/steer`,
              {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${manifest.bearerToken}`,
                  "Content-Type": "application/json"
                },
                body: JSON.stringify({
                  prompt: `[Slack ${input.actorLabel}]: ${input.prompt}`
                }),
                signal: AbortSignal.timeout(5_000)
              }
            ),
          catch: () => null
        }).pipe(Effect.orElseSucceed(() => null))
        if (steerRes && steerRes.ok) {
          return {
            status: "steered" as const,
            replyText: `Steered active Agent Q session with ${input.actorLabel}'s update.`,
            costUsdMicros: 0,
            effectiveTarget: "self_hosted_agent_q" as const
          }
        }
      }

      const createRes = yield* Effect.tryPromise({
        try: () =>
          fetchFn(`${manifest.baseUrl}/v1/agent-q/sessions`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${manifest.bearerToken}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              sessionId: input.sessionId,
              ...(manifest.activeCwd ? { cwd: manifest.activeCwd } : {}),
              syncUi: false
            }),
            signal: AbortSignal.timeout(5_000)
          }),
        catch: () => null
      }).pipe(Effect.orElseSucceed(() => null))
      if (!createRes || !createRes.ok) return null

      const createdJson = yield* Effect.tryPromise({
        try: () => createRes.json() as Promise<Record<string, unknown>>,
        catch: () => ({} as Record<string, unknown>)
      }).pipe(Effect.orElseSucceed(() => ({} as Record<string, unknown>)))
      const qSessionId = String(createdJson["sessionId"] ?? input.sessionId)
      inFlightAgentQSessions.set(input.sessionId, qSessionId)

      return yield* Effect.ensuring(
        Effect.gen(function*() {
          const { pinnedContext } = assembleSlackTurnPinnedContext(input)
          const turnRes = yield* Effect.tryPromise({
            try: () =>
              fetchFn(
                `${manifest.baseUrl}/v1/agent-q/sessions/${encodeURIComponent(qSessionId)}/turns`,
                {
                  method: "POST",
                  headers: {
                    Authorization: `Bearer ${manifest.bearerToken}`,
                    "Content-Type": "application/json"
                  },
                  body: JSON.stringify({
                    prompt: `[Slack ${input.actorLabel}]: ${input.prompt}`,
                    ...(pinnedContext ? { extraPinnedContext: pinnedContext } : {}),
                    stream: false,
                    syncUi: false
                  }),
                  signal: AbortSignal.timeout(TURN_WALL_TIMEOUT_MS)
                }
              ),
            catch: () => null
          }).pipe(Effect.orElseSucceed(() => null))
          if (!turnRes || !turnRes.ok) return null
          const turnJson = yield* Effect.tryPromise({
            try: () => turnRes.json() as Promise<Record<string, unknown>>,
            catch: () => ({} as Record<string, unknown>)
          }).pipe(Effect.orElseSucceed(() => ({} as Record<string, unknown>)))
          const rawReplyText =
            String(turnJson["reply"] ?? turnJson["text"] ?? "").trim() ||
            "_Completed with no text output._"
          const replyText = yield* applyOptionalColleagueLint(input, rawReplyText)
          const ledger = (turnJson["ledger"] ?? {}) as Record<string, unknown>
          const rawSubgoals = Array.isArray(ledger["subgoals"]) ? ledger["subgoals"] : []
          const subgoals: Array<SlackSubgoalItem> = rawSubgoals
            .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
            .map((s) => ({
              title: String(s["title"] ?? "Step"),
              status:
                s["status"] === "verified_locked"
                  ? "verified_locked"
                  : s["status"] === "in_progress"
                    ? "in_progress"
                    : "pending"
            }))

          yield* pushCardUpdate(input, {
            status: "completed",
            replyText,
            ...(subgoals.length > 0 ? { subgoals } : {}),
            costUsdMicros: 0,
            effectiveTarget: "self_hosted_agent_q"
          })
          return {
            status: "completed" as const,
            replyText,
            costUsdMicros: 0,
            effectiveTarget: "self_hosted_agent_q" as const
          }
        }),
        Effect.sync(() => {
          inFlightAgentQSessions.delete(input.sessionId)
        })
      )
    }
  )

  const executeOnSessionHub = Effect.fn("SlackTurnBridge.executeOnSessionHub")(function*(
    input: SlackTurnExecutionInput
  ) {
    const ctx: SessionContext = {
      accountId: input.ownerAccountId,
      accountKind: "person",
      label: input.actorLabel
    }
    const speakerPrompt = `[Slack ${input.actorLabel}]: ${input.prompt}`

    const currentSnap = yield* hub
      .getSnapshot(input.sessionId, ctx)
      .pipe(Effect.orElseSucceed(() => null))

    if (currentSnap && currentSnap.status === "running") {
      // Zero-mention multiplayer steer (< 5 ms stream preemption)
      const steered = yield* hub
        .steer(input.sessionId, { steer: speakerPrompt }, ctx)
        .pipe(Effect.as(true), Effect.orElseSucceed(() => false))
      if (steered) {
        return {
          status: "steered" as const,
          replyText: `Steered active turn with ${input.actorLabel}'s reply.`,
          costUsdMicros: 0,
          effectiveTarget: "cloud" as const
        }
      }
    }

    // Ensure conversation record exists with project binding
    yield* eventStore
      .ensureConversation(input.ownerAccountId, input.sessionId, {
        ...(input.projectId ? { projectId: input.projectId } : {})
      })
      .pipe(Effect.ignore)

    const effectiveModel =
      input.model === "agent-q/agent-q" ? "google/gemini-4-neon" : input.model
    const { pinnedContext } = assembleSlackTurnPinnedContext(input)

    // Subscribe to live SessionHub snapshots and coalesce Block Kit updates
    let lastUpdateMs = 0
    let settledSnap: SessionSnapshot | null = null

    const watchFailed = yield* Effect.gen(function*() {
      const stream = yield* hub.subscribe(input.sessionId, ctx)
      const started = yield* hub.startTurn(
        input.sessionId,
        {
          task: speakerPrompt,
          model: effectiveModel,
          mode: "auto",
          ...(input.projectId ? { projectId: input.projectId } : {}),
          ...(input.environmentId ? { environmentId: input.environmentId } : {}),
          ...(pinnedContext ? { extraPinnedContext: pinnedContext } : {})
        },
        ctx
      )
      if (started.status !== "running") {
        settledSnap = started
        return
      }
      yield* stream.pipe(
        Stream.takeUntil((snap) => {
          settledSnap = snap
          return snap.status !== "running"
        }),
        Stream.runForEach((snap) =>
          Effect.gen(function*() {
            const now = Date.now()
            if (snap.status === "running" && now - lastUpdateMs < STREAM_UPDATE_INTERVAL_MS) {
              return
            }
            lastUpdateMs = now
            const { replyText, activeToolSummary } = extractLatestAssistantSummary(snap)
            yield* pushCardUpdate(input, {
              status: snap.status === "running" ? "running" : "completed",
              replyText,
              ...(activeToolSummary ? { activeToolSummary } : {}),
              costUsdMicros: 0,
              effectiveTarget: "cloud"
            })
          })
        )
      )
    }).pipe(
      Effect.timeoutOption(TURN_WALL_TIMEOUT_MS),
      Effect.as<string | null>(null),
      Effect.catch((err) => Effect.succeed(err instanceof Error ? err.message : String(err)))
    )

    if (watchFailed !== null) {
      const errReply = `Unable to run turn: ${watchFailed}`
      yield* pushCardUpdate(input, {
        status: "error",
        replyText: errReply,
        costUsdMicros: 0,
        effectiveTarget: "cloud"
      })
      return {
        status: "error" as const,
        replyText: errReply,
        costUsdMicros: 0,
        effectiveTarget: "cloud" as const
      }
    }

    const finalSnap =
      settledSnap ??
      (yield* hub.getSnapshot(input.sessionId, ctx).pipe(Effect.orElseSucceed(() => null)))

    const { replyText } = finalSnap
      ? extractLatestAssistantSummary(finalSnap)
      : { replyText: "" }
    const rawCleanReply =
      replyText.length > 0
        ? replyText
        : finalSnap?.lastError
          ? `Turn stopped: ${finalSnap.lastError}`
          : "_Turn settled._"
    const terminalStatus = finalSnap?.lastError ? ("error" as const) : ("completed" as const)
    const cleanReply =
      terminalStatus === "completed"
        ? yield* applyOptionalColleagueLint(input, rawCleanReply)
        : rawCleanReply
    const estimatedMicros = Math.max(2_000, Math.min(250_000, cleanReply.length * 12))

    yield* pushCardUpdate(input, {
      status: terminalStatus,
      replyText: cleanReply,
      costUsdMicros: terminalStatus === "completed" ? estimatedMicros : 0,
      effectiveTarget: "cloud"
    })

    return {
      status: terminalStatus,
      replyText: cleanReply,
      costUsdMicros: terminalStatus === "completed" ? estimatedMicros : 0,
      effectiveTarget: "cloud" as const
    }
  })

  return {
    runOrSteerTurn: Effect.fn("SlackTurnBridge.runOrSteerTurn")(function*(input) {
      if (deps.customTurnRunner) {
        const { pinnedContext } = assembleSlackTurnPinnedContext(input)
        const runnerInput: SlackTurnExecutionInput =
          pinnedContext !== undefined
            ? { ...input, extraPinnedContext: pinnedContext }
            : input
        const rawOut = yield* Effect.tryPromise({
          try: () => deps.customTurnRunner!(runnerInput),
          catch: (err) => (err instanceof Error ? err.message : String(err))
        }).pipe(
          Effect.catch((msg) =>
            Effect.succeed<SlackTurnExecutionOutcome>({
              status: "error",
              replyText: `Unable to run turn: ${msg}`,
              costUsdMicros: 0,
              effectiveTarget: input.executionTarget
            })
          )
        )
        const finalReplyText =
          rawOut.status === "completed"
            ? yield* applyOptionalColleagueLint(input, rawOut.replyText)
            : rawOut.replyText
        const out: SlackTurnExecutionOutcome = { ...rawOut, replyText: finalReplyText }
        yield* pushCardUpdate(input, {
          status: out.status === "steered" ? "running" : out.status,
          replyText: out.replyText,
          costUsdMicros: out.costUsdMicros,
          effectiveTarget: out.effectiveTarget
        })
        return out
      }

      if (input.executionTarget === "self_hosted_agent_q" || input.model === "agent-q/agent-q") {
        const manifest = readDesktopAgentQManifest()
        if (manifest) {
          const qOutcome = yield* tryExecuteOnAgentQSidecar(manifest, input)
          if (qOutcome) return qOutcome
        }
      }

      return yield* executeOnSessionHub(input)
    }),

    stopSession: Effect.fn("SlackTurnBridge.stopSession")(function*({
      ownerAccountId,
      sessionId
    }) {
      const manifest = readDesktopAgentQManifest()
      const qId = inFlightAgentQSessions.get(sessionId)
      if (manifest && qId) {
        yield* Effect.tryPromise({
          try: () =>
            fetchFn(
              `${manifest.baseUrl}/v1/agent-q/sessions/${encodeURIComponent(qId)}/interrupt`,
              {
                method: "POST",
                headers: { Authorization: `Bearer ${manifest.bearerToken}` },
                signal: AbortSignal.timeout(3_000)
              }
            ),
          catch: (err) => (err instanceof Error ? err.message : String(err))
        }).pipe(Effect.ignore)
        inFlightAgentQSessions.delete(sessionId)
      }
      return yield* hub
        .stop(
          sessionId,
          { interrupt: true },
          { accountId: ownerAccountId, accountKind: "person" }
        )
        .pipe(Effect.as(true), Effect.orElseSucceed(() => true))
    })
  }
}
