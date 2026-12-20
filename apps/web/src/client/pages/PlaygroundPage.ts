import { Effect, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { AuthStatusQuery, NetworkUsageQuery } from "../queries/WorkspaceQueries.ts"
import { formatCompactTokens, resolveActiveUsageTimeZone } from "@openagentsinc/shared/usage.ts"
import {
  ModelPlaygroundView,
  PLAYGROUND_MAX_TOKEN_LEVELS,
  PLAYGROUND_REASONING_LEVELS,
  PlaygroundAttachmentSchema,
  PlaygroundErrorSchema,
  PlaygroundModelSchema,
  PlaygroundPlaneSchema,
  PlaygroundTokenLogprobSchema,
  PlaygroundTurnSchema,
  normalizePlaygroundPlane,
  parseStopSequences,
  type PlaygroundAttachment,
  type PlaygroundModelSpec,
  type PlaygroundPlane,
  type PlaygroundProps
} from "@openagentsinc/ui/showcase"
import playgroundContent from "../content/playground.json" with { type: "json" }
import {
  fetchPlaygroundCheckpoints,
  mergePlaygroundCheckpoints,
  streamPlaygroundChat,
  streamPlaygroundCompletions,
  type PlaygroundChatContentPart,
  type PlaygroundChatMessage
} from "../lib/playgroundStream.ts"
import {
  buildOpenAgentsModelSystemPrompt,
  isOpenAgentsHostedModelId
} from "@openagentsinc/shared/modelIdentity.ts"

const PLAYGROUND_PROPS = playgroundContent as PlaygroundProps
const MAX_PLAYGROUND_IMAGES = 4
const MAX_PLAYGROUND_IMAGE_BYTES = 10 * 1024 * 1024

const PLAYGROUND_OPENCODE_KEY_STORAGE_KEY = "oa_playground_opencode_api_key"

const readStoredOpenCodeApiKey = (): string => {
  if (typeof window === "undefined") return ""
  try {
    return window.localStorage.getItem(PLAYGROUND_OPENCODE_KEY_STORAGE_KEY)?.trim() ?? ""
  } catch {
    return ""
  }
}

const writeStoredOpenCodeApiKey = (value: string): void => {
  if (typeof window === "undefined") return
  try {
    const trimmed = value.trim()
    if (trimmed.length === 0) {
      window.localStorage.removeItem(PLAYGROUND_OPENCODE_KEY_STORAGE_KEY)
    } else {
      window.localStorage.setItem(PLAYGROUND_OPENCODE_KEY_STORAGE_KEY, trimmed)
    }
  } catch {
    // Ignore restricted storage environments.
  }
}

const makePlaygroundOpenCodeSessionId = (): string =>
  `ses_oa_pg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`

const SIMPLE_DEC14_PLAYGROUND_MODEL_IDS = new Set<string>([
  "openagents/pq4a-confidential",
  "openagents/pq4a",
  "openagents/psionic-deepseek-v41-1214-confidential",
  "openagents/psionic-deepseek-v41-1214-maya-confidential",
  "openagents/psionic-deepseek-v41-1214",
  "openagents/psionic-deepseek-v41-1214-uncensored",
  "opencode/deepseek-v4.1-flash-ultra-fast",
  "opencode/deepseek-v4.1-flash-fast",
  "opencode/deepseek-v4.1-flash",
  "openagents/inkling-2-mini-64k",
  "openagents/muse-glimmer-1.5"
])

const PLAYGROUND_MODEL_URL_ALIASES: Readonly<Record<string, string>> = {
  "pq4a-confidential": "openagents/pq4a-confidential",
  "confidential/pq4a": "openagents/pq4a-confidential",
  "confidential/psionic-qwen4": "openagents/pq4a-confidential",
  pq4a: "openagents/pq4a",
  "psionic-qwen4": "openagents/pq4a",
  "psionic-deepseek-v41-1214-confidential": "openagents/psionic-deepseek-v41-1214-confidential",
  "confidential/psionic-deepseek-v41-1214": "openagents/psionic-deepseek-v41-1214-confidential",
  "psionic-deepseek-v41-1214-maya-confidential": "openagents/psionic-deepseek-v41-1214-maya-confidential",
  "confidential/psionic-deepseek-v41-1214-maya": "openagents/psionic-deepseek-v41-1214-maya-confidential",
  "psionic-deepseek-v41-1214-uncensored": "openagents/psionic-deepseek-v41-1214-uncensored",
  "openagents/deepseek-v4.1-flash-1214-uncensored": "openagents/psionic-deepseek-v41-1214-uncensored",
  "deepseek-v4.1-flash-1214-uncensored": "openagents/psionic-deepseek-v41-1214-uncensored",
  "benthecarman/deepseek-v4.1-flash-1214-uncensored": "openagents/psionic-deepseek-v41-1214-uncensored",
  "openagents/psionic-deepseek-v41-uncensored": "openagents/psionic-deepseek-v41-1214-uncensored",
  "psionic-deepseek-v41-uncensored": "openagents/psionic-deepseek-v41-1214-uncensored",
  "deepseek-v4.1-flash-uncensored": "openagents/psionic-deepseek-v41-1214-uncensored",
  "deepseek-v41-flash-uncensored": "openagents/psionic-deepseek-v41-1214-uncensored",
  "deepseek-v41-uncensored": "openagents/psionic-deepseek-v41-1214-uncensored",
  "psionic-deepseek-v41-1214": "openagents/psionic-deepseek-v41-1214",
  "openagents/psionic-deepseek-v41": "openagents/psionic-deepseek-v41-1214",
  "psionic-deepseek-v41": "openagents/psionic-deepseek-v41-1214",
  "deepseek-v4.1-flash-1214": "openagents/psionic-deepseek-v41-1214",
  "deepseek-v4.1-flash-1017": "openagents/psionic-deepseek-v41-1214",
  "deepseek-v4.1-flash": "openagents/psionic-deepseek-v41-1214",
  "deepseek-v41-flash": "openagents/psionic-deepseek-v41-1214",
  "deepseek-v41": "openagents/psionic-deepseek-v41-1214",
  "deepseek-v4.1-flash-ultra-fast": "opencode/deepseek-v4.1-flash-ultra-fast",
  "flash-ultra-fast": "opencode/deepseek-v4.1-flash-ultra-fast",
  "flash-ultra": "opencode/deepseek-v4.1-flash-ultra-fast",
  "deepseek-v4.1-flash-fast": "opencode/deepseek-v4.1-flash-fast",
  "flash-fast": "opencode/deepseek-v4.1-flash-fast",
  "inkling-2-mini-64k": "openagents/inkling-2-mini-64k",
  "muse-glimmer-1.5": "openagents/muse-glimmer-1.5",
  "openagents/muse-glimmer-1.5-confidential": "openagents/muse-glimmer-1.5",
  "confidential/muse-glimmer-1.5": "openagents/muse-glimmer-1.5",
  "muse-glimmer": "openagents/muse-glimmer-1.5"
}

const buildSimpleDec14NavItems = (): PlaygroundProps["navItems"] => {
  const fromNav = PLAYGROUND_PROPS.navItems
    .filter((item) => item.href === "/" || item.href === "/playground")
    .map((item) => ({ ...item, ...(item.href === "/" ? { native: true } : {}) }))
  const modelsItem = PLAYGROUND_PROPS.bottomLinks.find((item) => item.href === "/models")
  return [
    ...fromNav,
    ...(modelsItem !== undefined
      ? [
          {
            ...modelsItem,
            native: true,
            section: "Console",
            testId: "pg-nav-models"
          }
        ]
      : []),
    {
      label: "Status",
      href: "/status",
      icon: "activity",
      native: true,
      section: "Console",
      testId: "pg-nav-status"
    }
  ]
}

const buildSimpleDec14BottomLinks = (): PlaygroundProps["bottomLinks"] =>
  PLAYGROUND_PROPS.bottomLinks.filter((item) => item.href === "/docs")

const resolveVisiblePlaygroundModels = (
  simpleDec14: boolean,
  liveCheckpoints: ReadonlyArray<PlaygroundModelSpec>
): ReadonlyArray<PlaygroundModelSpec> => {
  if (simpleDec14) {
    return PLAYGROUND_PROPS.models.filter((m) => SIMPLE_DEC14_PLAYGROUND_MODEL_IDS.has(m.id))
  }
  return mergePlaygroundCheckpoints(PLAYGROUND_PROPS.models, liveCheckpoints)
}

export interface PlaygroundUrlHydration {
  readonly sourceTab: "base" | "checkpoint"
  readonly selectedModelId: string
  readonly plane: PlaygroundPlane
}

/**
 * Hydrates initial `/playground?model=<id>&tier=<plane>` query params so Forge
 * deep links (`/playground?model=ckpt:<id>&tier=tee`) pre-select checkpoint & plane.
 */
export const parsePlaygroundUrlQuery = (
  search: string,
  models: ReadonlyArray<PlaygroundModelSpec>
): PlaygroundUrlHydration => {
  const defaultModelId = models[0]?.id ?? "openagents/pq4a-confidential"
  const params = new URLSearchParams(search)
  const rawModel = params.get("model")?.trim() ?? ""
  const rawTier = params.get("tier") ?? params.get("plane")
  const plane = normalizePlaygroundPlane(rawTier)

  if (rawModel.length === 0 || rawModel.toLowerCase() === "parakeet-tdt-0.6b-v3") {
    return { sourceTab: "base", selectedModelId: defaultModelId, plane }
  }

  const matched = models.find((m) => m.id === rawModel)
  if (matched !== undefined) {
    return { sourceTab: matched.source, selectedModelId: matched.id, plane }
  }

  const aliasedId = PLAYGROUND_MODEL_URL_ALIASES[rawModel.toLowerCase()]
  if (aliasedId !== undefined) {
    const aliasedMatch = models.find((m) => m.id === aliasedId)
    if (aliasedMatch !== undefined) {
      return { sourceTab: aliasedMatch.source, selectedModelId: aliasedMatch.id, plane }
    }
  }

  if (rawModel.startsWith("ckpt:")) {
    return { sourceTab: "checkpoint", selectedModelId: rawModel, plane }
  }

  return { sourceTab: "base", selectedModelId: rawModel, plane }
}

const PlaygroundPageModelSchema = Schema.Struct({
  hydratedBrowser: Schema.Boolean,
  isNarrowViewport: Schema.Boolean,
  leftOpen: Schema.Boolean,
  rightOpen: Schema.Boolean,
  sourceTab: Schema.Literals(["base", "checkpoint"]),
  selectedModelId: Schema.String,
  plane: PlaygroundPlaneSchema,
  opencodeApiKey: Schema.String,
  opencodeSessionId: Schema.String,
  modelMenuOpen: Schema.Boolean,
  liveCheckpoints: Schema.Array(PlaygroundModelSchema),
  checkpointsLoaded: Schema.Boolean,
  reasoningLevel: Schema.Number,
  maxTokensLevel: Schema.Number,
  webSearch: Schema.Boolean,
  systemPrompt: Schema.String,
  temperature: Schema.Number,
  topP: Schema.Number,
  stopSequences: Schema.String,
  logprobsEnabled: Schema.Boolean,
  attachments: Schema.Array(PlaygroundAttachmentSchema),
  draft: Schema.String,
  viewCodeOpen: Schema.Boolean,
  codeLang: Schema.Literals(["ts", "py", "curl"]),
  messages: Schema.Array(PlaygroundTurnSchema),
  streaming: Schema.Boolean,
  activeRunId: Schema.Number,
  activeAssistantId: Schema.NullOr(Schema.String),
  usageRefresh: Schema.Number,
  error: Schema.NullOr(PlaygroundErrorSchema)
})

const PlaygroundPageMessage = UiSchema.TaggedEnum({
  HydratedBrowser: {
    search: Schema.String,
    isNarrow: Schema.Boolean,
    opencodeApiKey: Schema.String
  },
  ToggleLeft: {},
  ToggleRight: {},
  ToggleModelMenu: {},
  SetSourceTab: { tab: Schema.Literals(["base", "checkpoint"]) },
  SelectModel: { id: Schema.String },
  SetPlane: { plane: PlaygroundPlaneSchema },
  SetOpenCodeApiKey: { value: Schema.String },
  LoadedCheckpoints: { checkpoints: Schema.Array(PlaygroundModelSchema) },
  SetReasoning: { level: Schema.Number },
  SetMaxTokens: { level: Schema.Number },
  SetWebSearch: { enabled: Schema.Boolean },
  SetSystemPrompt: { value: Schema.String },
  SetTemperature: { value: Schema.Number },
  SetTopP: { value: Schema.Number },
  SetStopSequences: { value: Schema.String },
  SetLogprobs: { enabled: Schema.Boolean },
  AttachFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  LoadedAttachments: {
    attachments: Schema.Array(PlaygroundAttachmentSchema),
    error: Schema.optional(Schema.String)
  },
  RemoveAttachment: { id: Schema.String },
  SetDraft: { value: Schema.String },
  SendPrompt: { text: Schema.String },
  StopStream: {},
  ClearChat: {},
  ToggleViewCode: {},
  SetCodeLang: { lang: Schema.Literals(["ts", "py", "curl"]) },
  ReceivedHeaders: {
    runId: Schema.Number,
    backendId: Schema.optional(Schema.String),
    tee: Schema.Boolean,
    plane: Schema.optional(Schema.Number),
    planeLabel: Schema.optional(Schema.String),
    servedTier: Schema.optional(Schema.String)
  },
  ReceivedDelta: {
    runId: Schema.Number,
    content: Schema.optional(Schema.String),
    reasoning: Schema.optional(Schema.String),
    logprobs: Schema.optional(Schema.Array(PlaygroundTokenLogprobSchema)),
    ttftMs: Schema.optional(Schema.Number),
    tokensPerSec: Schema.optional(Schema.Number)
  },
  CompletedStream: {
    runId: Schema.Number,
    ttftMs: Schema.optional(Schema.Number),
    tokensPerSec: Schema.optional(Schema.Number),
    backendId: Schema.optional(Schema.String),
    tee: Schema.Boolean,
    plane: Schema.optional(Schema.Number),
    planeLabel: Schema.optional(Schema.String),
    servedTier: Schema.optional(Schema.String)
  },
  FailedStream: {
    runId: Schema.Number,
    message: Schema.String,
    actionLabel: Schema.optional(Schema.String),
    actionHref: Schema.optional(Schema.String)
  }
})

let attachSeq = 0

const readFileAsDataUrl = (file: File): Effect.Effect<string, string> =>
  Effect.callback<string, string>((resume) => {
    if (typeof FileReader === "undefined") {
      resume(Effect.fail("Image reader unavailable."))
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resume(Effect.succeed(reader.result))
      } else {
        resume(Effect.fail("Could not read image."))
      }
    }
    reader.onerror = () => resume(Effect.fail("Could not read image."))
    reader.readAsDataURL(file)
    return Effect.sync(() => {
      reader.abort()
    })
  })

const ReadPlaygroundImagesCommand = Command.make(
  "playground/ReadImages",
  {
    args: {
      files: Schema.Array(Schema.instanceOf(File)),
      existingCount: Schema.Number
    },
    mode: "queue"
  },
  ({ files, existingCount }) =>
    Effect.gen(function* () {
      const remaining = Math.max(0, MAX_PLAYGROUND_IMAGES - existingCount)
      const picked = files.slice(0, remaining)
      const added: Array<PlaygroundAttachment> = []
      let errorMsg: string | undefined
      for (const file of picked) {
        if (!file.type.toLowerCase().startsWith("image/")) {
          errorMsg = "Only image files are supported."
          continue
        }
        if (file.size > MAX_PLAYGROUND_IMAGE_BYTES) {
          errorMsg = "Images must be under 10 MB."
          continue
        }
        const readResult = yield* readFileAsDataUrl(file).pipe(
          Effect.map((dataUrl) => ({ ok: true as const, dataUrl })),
          Effect.catch((err) => Effect.succeed({ ok: false as const, err }))
        )
        if (readResult.ok) {
          attachSeq += 1
          added.push({
            id: `img-${attachSeq}`,
            name: file.name || "image.png",
            mimeType: file.type || "image/png",
            dataUrl: readResult.dataUrl
          })
        } else {
          errorMsg = readResult.err
        }
      }
      if (files.length > remaining && errorMsg === undefined) {
        errorMsg = `Up to ${MAX_PLAYGROUND_IMAGES} images per turn.`
      }
      return PlaygroundPageMessage.LoadedAttachments({
        attachments: added,
        ...(errorMsg !== undefined ? { error: errorMsg } : {})
      })
    })
)

const formatTtft = (ms: number | undefined): string | undefined => {
  if (ms === undefined || !Number.isFinite(ms)) return undefined
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s TTFT` : `${Math.round(ms)}ms TTFT`
}

const buildOutgoingMessages = (
  selectedModel: string,
  systemPrompt: string,
  messages: ReadonlyArray<typeof PlaygroundTurnSchema.Type>,
  activeAssistantId: string | null
): ReadonlyArray<PlaygroundChatMessage> => {
  const out: Array<PlaygroundChatMessage> = []
  const sys = systemPrompt.trim()
  if (sys.length > 0) {
    out.push({ role: "system", content: sys })
  } else if (isOpenAgentsHostedModelId(selectedModel)) {
    out.push({ role: "system", content: buildOpenAgentsModelSystemPrompt(selectedModel) })
  }
  for (const turn of messages) {
    if (turn.id === activeAssistantId) continue
    const hasText = turn.text.trim().length > 0
    const hasImages = turn.role === "user" && turn.attachments !== undefined && turn.attachments.length > 0
    if (!hasText && !hasImages) continue
    if (hasImages && turn.attachments) {
      const parts: Array<PlaygroundChatContentPart> = []
      if (hasText) {
        parts.push({ type: "text", text: turn.text })
      }
      for (const att of turn.attachments) {
        parts.push({ type: "image_url", image_url: { url: att.dataUrl } })
      }
      out.push({ role: "user", content: parts })
    } else {
      out.push({ role: turn.role, content: turn.text })
    }
  }
  return out
}

const buildRawCompletionPrompt = (
  messages: ReadonlyArray<typeof PlaygroundTurnSchema.Type>,
  activeAssistantId: string | null
): string => {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const turn = messages[i]
    if (!turn || turn.id === activeAssistantId) continue
    if (turn.role === "user" && turn.text.length > 0) {
      return turn.text
    }
  }
  return ""
}

export const PlaygroundPage = Html.component({
  name: "PlaygroundPage",
  props: Schema.Struct({}),
  model: PlaygroundPageModelSchema,
  message: PlaygroundPageMessage,
  queries: {
    auth: {
      query: AuthStatusQuery,
      args: () => ({ refresh: 0 })
    },
    networkUsage: {
      query: NetworkUsageQuery,
      args: ({ model }) => ({
        refresh: model.usageRefresh,
        timeZone: resolveActiveUsageTimeZone()
      })
    }
  }
}).make({
  init: () => {
    const isNarrowViewport =
      typeof window !== "undefined" && window.innerWidth <= 960
    const hydrated = parsePlaygroundUrlQuery(
      typeof window !== "undefined" ? window.location.search : "",
      PLAYGROUND_PROPS.models
    )
    return {
      hydratedBrowser: false,
      isNarrowViewport,
      leftOpen: !isNarrowViewport,
      rightOpen: !isNarrowViewport,
      sourceTab: hydrated.sourceTab,
      selectedModelId: hydrated.selectedModelId,
      plane: hydrated.plane,
      opencodeApiKey: "",
      opencodeSessionId: makePlaygroundOpenCodeSessionId(),
      modelMenuOpen: false,
      liveCheckpoints: [],
      checkpointsLoaded: false,
      reasoningLevel: 4,
      maxTokensLevel: 4,
      webSearch: false,
      systemPrompt: PLAYGROUND_PROPS.defaultSystemPrompt,
      temperature: 0.7,
      topP: 0.95,
      stopSequences: "",
      logprobsEnabled: false,
      attachments: [],
      draft: "",
      viewCodeOpen: false,
      codeLang: "ts" as const,
      messages: [],
      streaming: false,
      activeRunId: 0,
      activeAssistantId: null,
      usageRefresh: 0,
      error: null
    }
  },
  subscriptions: ({ model, queries }) => {
    if (typeof window === "undefined") {
      return []
    }
    const auth = AsyncResult.isSuccess(queries.auth) ? queries.auth.value : null
    const simpleDec14 = auth?.simpleDec14Launch === true
    const subs: Array<Subscription.Subscription<typeof PlaygroundPageMessage.Type>> = []

    if (!model.hydratedBrowser) {
      subs.push(
        Subscription.make(
          "playground/hydrate-browser",
          Stream.fromEffect(
            Effect.sync(() =>
              PlaygroundPageMessage.HydratedBrowser({
                search: window.location.search,
                isNarrow: window.innerWidth <= 960,
                opencodeApiKey: readStoredOpenCodeApiKey()
              })
            )
          )
        )
      )
    }

    if (!simpleDec14 && !model.checkpointsLoaded && model.sourceTab === "checkpoint") {
      subs.push(
        Subscription.make(
          "playground/load-checkpoints",
          Stream.fromEffect(fetchPlaygroundCheckpoints()).pipe(
            Stream.map((checkpoints) =>
              PlaygroundPageMessage.LoadedCheckpoints({ checkpoints: [...checkpoints] })
            )
          )
        )
      )
    }

    if (model.streaming && model.activeRunId > 0) {
      const runId = model.activeRunId
      const allModels = resolveVisiblePlaygroundModels(simpleDec14, model.liveCheckpoints)
      const activeModel =
        allModels.find((m) => m.id === model.selectedModelId) ?? allModels[0]!
      const reasoning =
        PLAYGROUND_REASONING_LEVELS[model.reasoningLevel] ?? PLAYGROUND_REASONING_LEVELS[4]!
      const maxTok =
        PLAYGROUND_MAX_TOKEN_LEVELS[model.maxTokensLevel] ?? PLAYGROUND_MAX_TOKEN_LEVELS[4]!
      const requireZdr =
        activeModel.id === "openagents/pq4a-confidential" || model.plane === "tee"

      const eventStream =
        activeModel.mode === "completions"
          ? streamPlaygroundCompletions({
              model: activeModel.id,
              plane: model.plane,
              prompt: buildRawCompletionPrompt(model.messages, model.activeAssistantId),
              temperature: model.temperature,
              topP: model.topP,
              maxTokens: maxTok.value,
              stop: parseStopSequences(model.stopSequences),
              logprobs: model.logprobsEnabled ? 5 : undefined
            })
          : streamPlaygroundChat({
              model: activeModel.id,
              plane: model.plane,
              zdr: requireZdr,
              opencodeApiKey: activeModel.id.startsWith("opencode/")
                ? model.opencodeApiKey
                : undefined,
              sessionId: activeModel.id.startsWith("opencode/")
                ? model.opencodeSessionId
                : undefined,
              messages: buildOutgoingMessages(
                activeModel.id,
                model.systemPrompt,
                model.messages,
                model.activeAssistantId
              ),
              reasoningEffort: activeModel.supportsReasoning ? reasoning.effort : undefined,
              maxTokens: maxTok.value,
              webSearch: model.webSearch
            })

      subs.push(
        Subscription.make(
          `playground/live-stream:${runId}`,
          eventStream.pipe(
            Stream.filter(
              (ev): ev is Exclude<typeof ev, { readonly _tag: "ToolCallStarted" | "ToolCallCompleted" }> =>
                ev._tag !== "ToolCallStarted" && ev._tag !== "ToolCallCompleted"
            ),
            Stream.map((ev) => {
              if (ev._tag === "Headers") {
                return PlaygroundPageMessage.ReceivedHeaders({
                  runId,
                  backendId: ev.backendId,
                  tee: ev.tee,
                  plane: ev.plane,
                  planeLabel: ev.planeLabel,
                  servedTier: ev.servedTier
                })
              }
              if (ev._tag === "Delta") {
                return PlaygroundPageMessage.ReceivedDelta({
                  runId,
                  content: ev.content,
                  reasoning: ev.reasoning,
                  logprobs: ev.logprobs !== undefined ? [...ev.logprobs] : undefined,
                  ttftMs: ev.ttftMs,
                  tokensPerSec: ev.tokensPerSec
                })
              }
              if (ev._tag === "Done") {
                return PlaygroundPageMessage.CompletedStream({
                  runId,
                  ttftMs: ev.ttftMs,
                  tokensPerSec: ev.tokensPerSec,
                  backendId: ev.backendId,
                  tee: ev.tee,
                  plane: ev.plane,
                  planeLabel: ev.planeLabel,
                  servedTier: ev.servedTier
                })
              }
              return PlaygroundPageMessage.FailedStream({
                runId,
                message: ev.message,
                actionLabel: ev.actionLabel,
                actionHref: ev.actionHref
              })
            })
          )
        )
      )
    }

    return subs
  },
  update: {
    HydratedBrowser: ($, { search, isNarrow, opencodeApiKey }) => {
      const allModels = mergePlaygroundCheckpoints(PLAYGROUND_PROPS.models, $.model.liveCheckpoints)
      const params = new URLSearchParams(search)
      const hasModelParam = (params.get("model")?.trim() ?? "").length > 0
      const hasTierParam =
        ((params.get("tier") ?? params.get("plane"))?.trim() ?? "").length > 0
      const hydrated = parsePlaygroundUrlQuery(search, allModels)
      return $.evolve({
        hydratedBrowser: true,
        isNarrowViewport: isNarrow,
        opencodeApiKey,
        ...(isNarrow ? { leftOpen: false, rightOpen: false } : {}),
        ...(hasModelParam
          ? { sourceTab: hydrated.sourceTab, selectedModelId: hydrated.selectedModelId }
          : {}),
        ...(hasTierParam ? { plane: hydrated.plane } : {})
      })
    },
    ToggleLeft: ($) => {
      const nextLeft = !$.model.leftOpen
      return $.evolve({
        leftOpen: nextLeft,
        ...(nextLeft && $.model.isNarrowViewport ? { rightOpen: false } : {})
      })
    },
    ToggleRight: ($) => {
      const nextRight = !$.model.rightOpen
      return $.evolve({
        rightOpen: nextRight,
        ...(nextRight && $.model.isNarrowViewport ? { leftOpen: false } : {})
      })
    },
    ToggleModelMenu: ($) => $.evolve({ modelMenuOpen: !$.model.modelMenuOpen }),
    SetSourceTab: ($, { tab }) => {
      const allModels = mergePlaygroundCheckpoints(PLAYGROUND_PROPS.models, $.model.liveCheckpoints)
      const firstChat = allModels.find((m) => m.source === tab && m.mode !== "completions")
      const first = firstChat ?? allModels.find((m) => m.source === tab)
      return $.evolve({
        sourceTab: tab,
        selectedModelId: first?.id ?? $.model.selectedModelId,
        modelMenuOpen: false,
        error: null
      })
    },
    SelectModel: ($, { id }) => {
      const idLower = id.trim().toLowerCase()
      const isPlane2OnlyTpu =
        idLower === "openagents/psionic-deepseek-v41-1214" ||
        idLower === "psionic-deepseek-v41-1214" ||
        idLower === "openagents/psionic-deepseek-v41" ||
        idLower === "psionic-deepseek-v41" ||
        idLower === "openagents/psionic-deepseek-v41-1214-uncensored" ||
        idLower === "psionic-deepseek-v41-1214-uncensored" ||
        idLower === "openagents/psionic-deepseek-v41-uncensored" ||
        idLower === "psionic-deepseek-v41-uncensored" ||
        idLower === "deepseek-v4.1-flash-1214-uncensored" ||
        idLower === "benthecarman/deepseek-v4.1-flash-1214-uncensored"
      return $.evolve({
        selectedModelId: id,
        ...(isPlane2OnlyTpu && $.model.plane === "tee" ? { plane: "auto" as const } : {}),
        modelMenuOpen: false,
        error: null
      })
    },
    SetPlane: ($, { plane }) =>
      $.evolve({
        plane,
        error: null
      }),
    SetOpenCodeApiKey: ($, { value }) => {
      writeStoredOpenCodeApiKey(value)
      return $.evolve({
        opencodeApiKey: value,
        error: null
      })
    },
    LoadedCheckpoints: ($, { checkpoints }) => {
      const matched = checkpoints.find((c) => c.id === $.model.selectedModelId)
      return $.evolve({
        liveCheckpoints: [...checkpoints],
        checkpointsLoaded: true,
        ...(matched !== undefined ? { sourceTab: "checkpoint" as const } : {})
      })
    },
    SetReasoning: ($, { level }) =>
      $.evolve({
        reasoningLevel: Math.max(
          0,
          Math.min(PLAYGROUND_REASONING_LEVELS.length - 1, Math.round(level))
        )
      }),
    SetMaxTokens: ($, { level }) =>
      $.evolve({
        maxTokensLevel: Math.max(
          0,
          Math.min(PLAYGROUND_MAX_TOKEN_LEVELS.length - 1, Math.round(level))
        )
      }),
    SetWebSearch: ($, { enabled }) => $.evolve({ webSearch: enabled }),
    SetSystemPrompt: ($, { value }) => $.evolve({ systemPrompt: value }),
    SetTemperature: ($, { value }) =>
      $.evolve({
        temperature: Math.max(0, Math.min(2, Number.isFinite(value) ? value : 0.7))
      }),
    SetTopP: ($, { value }) =>
      $.evolve({
        topP: Math.max(0.1, Math.min(1, Number.isFinite(value) ? value : 0.95))
      }),
    SetStopSequences: ($, { value }) => $.evolve({ stopSequences: value }),
    SetLogprobs: ($, { enabled }) => $.evolve({ logprobsEnabled: enabled }),
    AttachFiles: ($, { files }) =>
      files.length === 0
        ? $.model
        : $.evolve({ error: null }).run(
            ReadPlaygroundImagesCommand.make({
              files: [...files],
              existingCount: $.model.attachments.length
            })
          ),
    LoadedAttachments: ($, { attachments, error }) =>
      $.evolve({
        attachments: [...$.model.attachments, ...attachments].slice(0, MAX_PLAYGROUND_IMAGES),
        ...(error !== undefined ? { error: { message: error } } : {})
      }),
    RemoveAttachment: ($, { id }) =>
      $.evolve({
        attachments: $.model.attachments.filter((att) => att.id !== id)
      }),
    SetDraft: ($, { value }) => $.evolve({ draft: value }),
    SendPrompt: ($, { text }) => {
      const clean = text.trim()
      const allModels = mergePlaygroundCheckpoints(PLAYGROUND_PROPS.models, $.model.liveCheckpoints)
      const activeModel =
        allModels.find((m) => m.id === $.model.selectedModelId) ?? allModels[0]!
      const isCompletionsMode = activeModel.mode === "completions"
      const stagedAttachments = isCompletionsMode ? [] : [...$.model.attachments]
      if ((clean.length === 0 && stagedAttachments.length === 0) || $.model.streaming) {
        return $.model
      }
      const reasoning =
        PLAYGROUND_REASONING_LEVELS[$.model.reasoningLevel] ?? PLAYGROUND_REASONING_LEVELS[4]!
      const nextRunId = $.model.activeRunId + 1
      const userId = `u-${nextRunId}`
      const assistantId = `a-${nextRunId}`
      return $.evolve({
        draft: "",
        attachments: [],
        modelMenuOpen: false,
        streaming: true,
        activeRunId: nextRunId,
        activeAssistantId: assistantId,
        error: null,
        messages: [
          ...$.model.messages,
          {
            id: userId,
            role: "user" as const,
            text: clean,
            ...(stagedAttachments.length > 0 ? { attachments: stagedAttachments } : {})
          },
          {
            id: assistantId,
            role: "assistant" as const,
            text: "",
            modelId: activeModel.id,
            reasoningLabel:
              !isCompletionsMode && activeModel.supportsReasoning ? reasoning.label : undefined,
            streaming: true
          }
        ]
      })
    },
    StopStream: ($) => {
      if (!$.model.streaming) return $.model
      return $.evolve({
        streaming: false,
        activeAssistantId: null,
        usageRefresh: $.model.usageRefresh + 1,
        messages: $.model.messages.map((turn) =>
          turn.id === $.model.activeAssistantId ? { ...turn, streaming: false } : turn
        )
      })
    },
    ClearChat: ($) =>
      $.evolve({
        messages: [],
        draft: "",
        attachments: [],
        streaming: false,
        activeAssistantId: null,
        opencodeSessionId: makePlaygroundOpenCodeSessionId(),
        error: null
      }),
    ToggleViewCode: ($) => $.evolve({ viewCodeOpen: !$.model.viewCodeOpen }),
    SetCodeLang: ($, { lang }) => $.evolve({ codeLang: lang }),
    ReceivedHeaders: ($, { runId, backendId, tee, plane, planeLabel, servedTier }) => {
      if (runId !== $.model.activeRunId || $.model.activeAssistantId === null) return $.model
      return $.evolve({
        messages: $.model.messages.map((turn) =>
          turn.id === $.model.activeAssistantId
            ? {
                ...turn,
                ...(backendId !== undefined ? { backendId } : {}),
                ...(plane !== undefined ? { plane } : {}),
                ...(planeLabel !== undefined ? { planeLabel } : {}),
                ...(servedTier !== undefined ? { servedTier } : {}),
                tee
              }
            : turn
        )
      })
    },
    ReceivedDelta: ($, { runId, content, reasoning, logprobs, ttftMs, tokensPerSec }) => {
      if (runId !== $.model.activeRunId || $.model.activeAssistantId === null) return $.model
      const ttftLabel = formatTtft(ttftMs)
      return $.evolve({
        messages: $.model.messages.map((turn) =>
          turn.id === $.model.activeAssistantId
            ? {
                ...turn,
                text: content !== undefined ? `${turn.text}${content}` : turn.text,
                thinking:
                  reasoning !== undefined
                    ? `${turn.thinking ?? ""}${reasoning}`
                    : turn.thinking,
                ...(logprobs !== undefined && logprobs.length > 0
                  ? { logprobs: [...(turn.logprobs ?? []), ...logprobs] }
                  : {}),
                ...(ttftLabel !== undefined ? { ttftLabel } : {}),
                ...(tokensPerSec !== undefined ? { speed: `${tokensPerSec} tok/s` } : {})
              }
            : turn
        )
      })
    },
    CompletedStream: ($, { runId, ttftMs, tokensPerSec, backendId, tee, plane, planeLabel, servedTier }) => {
      if (runId !== $.model.activeRunId) return $.model
      const ttftLabel = formatTtft(ttftMs)
      return $.evolve({
        streaming: false,
        activeAssistantId: null,
        usageRefresh: $.model.usageRefresh + 1,
        messages: $.model.messages.map((turn) =>
          turn.id === $.model.activeAssistantId
            ? {
                ...turn,
                streaming: false,
                tee: turn.tee === true || tee,
                ...(backendId !== undefined ? { backendId } : {}),
                ...(plane !== undefined ? { plane } : {}),
                ...(planeLabel !== undefined ? { planeLabel } : {}),
                ...(servedTier !== undefined ? { servedTier } : {}),
                ...(ttftLabel !== undefined ? { ttftLabel } : {}),
                ...(tokensPerSec !== undefined ? { speed: `${tokensPerSec} tok/s` } : {})
              }
            : turn
        )
      })
    },
    FailedStream: ($, { runId, message, actionLabel, actionHref }) => {
      if (runId !== $.model.activeRunId) return $.model
      const assistantId = $.model.activeAssistantId
      const nextMessages = $.model.messages
        .map((turn) => (turn.id === assistantId ? { ...turn, streaming: false } : turn))
        .filter(
          (turn) =>
            !(
              turn.id === assistantId &&
              turn.text.trim().length === 0 &&
              (turn.thinking ?? "").trim().length === 0
            )
        )
      return $.evolve({
        streaming: false,
        activeAssistantId: null,
        messages: nextMessages,
        error: {
          message,
          ...(actionLabel !== undefined ? { actionLabel } : {}),
          ...(actionHref !== undefined ? { actionHref } : {})
        }
      })
    }
  },
  view: (h, model) => {
    const auth = AsyncResult.isSuccess(h.queries.auth) ? h.queries.auth.value : null
    const networkUsage = AsyncResult.isSuccess(h.queries.networkUsage)
      ? h.queries.networkUsage.value
      : null
    const simpleDec14 = auth?.simpleDec14Launch === true
    const useApiConsoleNav =
      !simpleDec14 && (auth?.apiConsoleOnly === true || auth?.apiConsoleLaunch === true)
    const consoleNavItems = simpleDec14
      ? buildSimpleDec14NavItems()
      : useApiConsoleNav
        ? [
            {
              label: "Home",
              href: "/console",
              icon: "home",
              section: "Console",
              testId: "pg-nav-home"
            },
            {
              label: "Playground",
              href: "/playground",
              icon: "terminal",
              active: true,
              section: "Console",
              testId: "pg-nav-playground"
            },
            {
              label: "API Keys",
              href: "/settings/api-keys",
              icon: "key",
              section: "Console",
              testId: "pg-nav-api-keys"
            },
            {
              label: "Usage",
              href: "/settings/usage",
              icon: "gauge",
              section: "Console",
              testId: "pg-nav-usage"
            },
            {
              label: "Billing",
              href: "/settings/billing",
              icon: "credit-card",
              section: "Console",
              testId: "pg-nav-credits"
            },
            {
              label: "Rate limits",
              href: "/settings/rate-limits",
              icon: "activity",
              section: "Console",
              testId: "pg-nav-rate-limits"
            },
            {
              label: "Settings",
              href: "/settings",
              icon: "settings",
              section: "Console",
              testId: "pg-nav-settings"
            }
          ]
        : PLAYGROUND_PROPS.navItems
    const consoleBottomLinks = simpleDec14
      ? buildSimpleDec14BottomLinks()
      : useApiConsoleNav
        ? PLAYGROUND_PROPS.bottomLinks.filter((item) => item.href !== "/chat")
        : PLAYGROUND_PROPS.bottomLinks
    const visibleModels = resolveVisiblePlaygroundModels(simpleDec14, model.liveCheckpoints)
    const activeVisibleModel =
      visibleModels.find((m) => m.id === model.selectedModelId) ?? visibleModels[0]
    const isOpenCodeSelected = activeVisibleModel?.id.startsWith("opencode/") === true
    const composerDisabled = isOpenCodeSelected
      ? model.opencodeApiKey.trim().length === 0
      : auth !== null && auth.checked && auth.authRequired && !auth.signedIn
    const composerDisabledPlaceholder = isOpenCodeSelected
      ? "Enter OpenCode key"
      : undefined
    const usageSummary =
      networkUsage !== null
        ? {
            todayTokens: Math.round(networkUsage.todayTokens).toLocaleString("en-US"),
            lifetimeTokens: formatCompactTokens(networkUsage.lifetimeTokens)
          }
        : null
    const mergedProps: PlaygroundProps = {
      ...PLAYGROUND_PROPS,
      orgLabel: PLAYGROUND_PROPS.orgLabel,
      orgHref: simpleDec14 ? "/" : useApiConsoleNav ? "/console" : "/",
      navItems: consoleNavItems,
      bottomLinks: consoleBottomLinks,
      models: visibleModels
    }
    return ModelPlaygroundView(h, {
      props: mergedProps,
      state: {
        ...model,
        composerDisabled,
        composerDisabledPlaceholder,
        usageSummary
      },
      handlers: {
        onToggleLeft: () => PlaygroundPageMessage.ToggleLeft(),
        onToggleRight: () => PlaygroundPageMessage.ToggleRight(),
        onToggleModelMenu: () => PlaygroundPageMessage.ToggleModelMenu(),
        onSetSourceTab: (tab) => PlaygroundPageMessage.SetSourceTab({ tab }),
        onSelectModel: (id) => PlaygroundPageMessage.SelectModel({ id }),
        onSetPlane: (plane) => PlaygroundPageMessage.SetPlane({ plane }),
        onSetOpenCodeApiKey: (value) => PlaygroundPageMessage.SetOpenCodeApiKey({ value }),
        onSetReasoning: (level) => PlaygroundPageMessage.SetReasoning({ level }),
        onSetMaxTokens: (level) => PlaygroundPageMessage.SetMaxTokens({ level }),
        onSetWebSearch: (enabled) => PlaygroundPageMessage.SetWebSearch({ enabled }),
        onSetSystemPrompt: (value) => PlaygroundPageMessage.SetSystemPrompt({ value }),
        onSetTemperature: (value) => PlaygroundPageMessage.SetTemperature({ value }),
        onSetTopP: (value) => PlaygroundPageMessage.SetTopP({ value }),
        onSetStopSequences: (value) => PlaygroundPageMessage.SetStopSequences({ value }),
        onSetLogprobs: (enabled) => PlaygroundPageMessage.SetLogprobs({ enabled }),
        onAttachFiles: (files) => PlaygroundPageMessage.AttachFiles({ files: [...files] }),
        onRemoveAttachment: (id) => PlaygroundPageMessage.RemoveAttachment({ id }),
        onSetDraft: (value) => PlaygroundPageMessage.SetDraft({ value }),
        onSendPrompt: (text) => PlaygroundPageMessage.SendPrompt({ text }),
        onStopStream: () => PlaygroundPageMessage.StopStream(),
        onClearChat: () => PlaygroundPageMessage.ClearChat(),
        onToggleViewCode: () => PlaygroundPageMessage.ToggleViewCode(),
        onSetCodeLang: (lang) => PlaygroundPageMessage.SetCodeLang({ lang })
      }
    })
  }
})
