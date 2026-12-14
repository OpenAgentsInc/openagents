import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { CopyButton } from "../Button.ts"
import { CodeBlock } from "../CodeBlock.ts"
import { Icon, type IconName } from "../Icon.ts"
import { MarkdownView } from "../Markdown.ts"
import { Reasoning } from "../ai/Reasoning.ts"
import { RingGlyph } from "../RingGlyph.ts"
import { SegmentedControl } from "../SegmentedControl.ts"
import { Select } from "../Select.ts"
import { Switch } from "../Switch.ts"
import {
  PlatformConsoleNavItemSchema,
  PlatformConsoleShell,
  type PlatformConsoleNavItem,
  type PlatformConsoleNavSection
} from "./PlatformConsoleShell.ts"

export const PlaygroundModelSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  source: Schema.Literals(["base", "checkpoint"]),
  provider: Schema.String,
  subtitle: Schema.String,
  context: Schema.String,
  price: Schema.String,
  inputs: Schema.String,
  speed: Schema.String,
  supportsReasoning: Schema.Boolean,
  mode: Schema.optional(Schema.Literals(["chat", "completions"]))
})
export type PlaygroundModelSpec = typeof PlaygroundModelSchema.Type

export const PlaygroundPlaneSchema = Schema.Literals([
  "auto",
  "private",
  "tee",
  "tpu",
  "swarm",
  "moa"
])
export type PlaygroundPlane = typeof PlaygroundPlaneSchema.Type

export const PLAYGROUND_PLANE_OPTIONS = [
  { value: "auto" as const, label: "Auto", suffix: "" },
  { value: "private" as const, label: "My Hardware", suffix: "@private" },
  { value: "tee" as const, label: "Confidential TEE", suffix: "@tier:tee" },
  { value: "tpu" as const, label: "Cloud TPU", suffix: "@tier:tpu" },
  { value: "swarm" as const, label: "Pylon Swarm", suffix: "@tier:swarm" },
  { value: "moa" as const, label: "Mesh MoA", suffix: "@moa" }
] as const

export const normalizePlaygroundPlane = (raw: string | null | undefined): PlaygroundPlane => {
  const norm = (raw ?? "").trim().toLowerCase()
  if (norm === "private" || norm === "owned" || norm === "local" || norm === "plane0" || norm === "0") {
    return "private"
  }
  if (norm === "tee" || norm === "tee-gpu" || norm === "tee-cloud" || norm === "confidential" || norm === "plane1" || norm === "1") {
    return "tee"
  }
  if (norm === "tpu" || norm === "cloud-tpu" || norm === "plane2" || norm === "2") {
    return "tpu"
  }
  if (
    norm === "swarm" ||
    norm === "pylon" ||
    norm === "bare-metal" ||
    norm === "measured-bare-metal" ||
    norm === "hardened-os" ||
    norm === "plane3" ||
    norm === "3"
  ) {
    return "swarm"
  }
  if (norm === "moa" || norm === "mesh-moa") {
    return "moa"
  }
  return "auto"
}

export const resolvePlaygroundModelSelector = (
  modelId: string,
  plane?: PlaygroundPlane | undefined
): string => {
  const clean = modelId.trim()
  if (!plane || plane === "auto" || clean.length === 0 || clean.includes("@")) {
    return clean
  }
  const opt = PLAYGROUND_PLANE_OPTIONS.find((item) => item.value === plane)
  return opt && opt.suffix.length > 0 ? `${clean}${opt.suffix}` : clean
}

export const PlaygroundAttachmentSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  mimeType: Schema.String,
  dataUrl: Schema.String
})
export type PlaygroundAttachment = typeof PlaygroundAttachmentSchema.Type

export const PlaygroundTopLogprobSchema = Schema.Struct({
  token: Schema.String,
  logprob: Schema.Number
})

export const PlaygroundTokenLogprobSchema = Schema.Struct({
  token: Schema.String,
  logprob: Schema.Number,
  topLogprobs: Schema.optional(Schema.Array(PlaygroundTopLogprobSchema))
})
export type PlaygroundTokenLogprob = typeof PlaygroundTokenLogprobSchema.Type

export const PlaygroundNavItemSchema = PlatformConsoleNavItemSchema

export const PlaygroundStarterSchema = Schema.Struct({
  label: Schema.String,
  icon: Schema.String,
  prompt: Schema.String
})

export const PlaygroundPropsSchema = Schema.Struct({
  orgLabel: Schema.String,
  orgHref: Schema.optional(Schema.String),
  title: Schema.String,
  ephemeralNote: Schema.String,
  emptyHeading: Schema.String,
  composerPlaceholder: Schema.String,
  footerNote: Schema.String,
  defaultSystemPrompt: Schema.String,
  navItems: Schema.Array(PlaygroundNavItemSchema),
  bottomLinks: Schema.Array(PlaygroundNavItemSchema),
  starters: Schema.Array(PlaygroundStarterSchema),
  models: Schema.Array(PlaygroundModelSchema)
})
export type PlaygroundProps = typeof PlaygroundPropsSchema.Type

export const PlaygroundTurnSchema = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  modelId: Schema.optional(Schema.String),
  speed: Schema.optional(Schema.String),
  ttftLabel: Schema.optional(Schema.String),
  backendId: Schema.optional(Schema.String),
  tee: Schema.optional(Schema.Boolean),
  plane: Schema.optional(Schema.Number),
  planeLabel: Schema.optional(Schema.String),
  servedTier: Schema.optional(Schema.String),
  reasoningLabel: Schema.optional(Schema.String),
  thinking: Schema.optional(Schema.String),
  streaming: Schema.optional(Schema.Boolean),
  attachments: Schema.optional(Schema.Array(PlaygroundAttachmentSchema)),
  logprobs: Schema.optional(Schema.Array(PlaygroundTokenLogprobSchema))
})
export type PlaygroundTurn = typeof PlaygroundTurnSchema.Type

export const PlaygroundErrorSchema = Schema.Struct({
  message: Schema.String,
  actionLabel: Schema.optional(Schema.String),
  actionHref: Schema.optional(Schema.String)
})
export type PlaygroundErrorBanner = typeof PlaygroundErrorSchema.Type

export const PLAYGROUND_REASONING_LEVELS = [
  { label: "None", effort: "none", numeric: "0.0" },
  { label: "Min", effort: "minimal", numeric: "0.2" },
  { label: "Low", effort: "low", numeric: "0.4" },
  { label: "Medium", effort: "medium", numeric: "0.6" },
  { label: "High", effort: "high", numeric: "0.9" },
  { label: "Max", effort: "max", numeric: "1.0" }
] as const

export const PLAYGROUND_MAX_TOKEN_LEVELS = [
  { label: "1K", value: 1024 },
  { label: "4K", value: 4096 },
  { label: "16K", value: 16384 },
  { label: "64K", value: 65536 },
  { label: "Auto", value: null }
] as const

const REASONING_LEVELS = PLAYGROUND_REASONING_LEVELS
const MAX_TOKEN_LEVELS = PLAYGROUND_MAX_TOKEN_LEVELS

const PlaygroundStateSchema = Schema.Struct({
  leftOpen: Schema.Boolean,
  rightOpen: Schema.Boolean,
  sourceTab: Schema.Literals(["base", "checkpoint"]),
  selectedModelId: Schema.String,
  plane: PlaygroundPlaneSchema,
  modelMenuOpen: Schema.Boolean,
  reasoningLevel: Schema.Number,
  maxTokensLevel: Schema.Number,
  webSearch: Schema.Boolean,
  systemPrompt: Schema.String,
  temperature: Schema.Number,
  topP: Schema.Number,
  stopSequences: Schema.String,
  logprobsEnabled: Schema.Boolean,
  draft: Schema.String,
  viewCodeOpen: Schema.Boolean,
  codeLang: Schema.Literals(["ts", "py", "curl"]),
  messages: Schema.Array(PlaygroundTurnSchema)
})

const PlaygroundMessage = UiSchema.TaggedEnum({
  ToggleLeft: {},
  ToggleRight: {},
  ToggleModelMenu: {},
  CloseModelMenu: {},
  SetSourceTab: { tab: Schema.Literals(["base", "checkpoint"]) },
  SelectModel: { id: Schema.String },
  SetPlane: { plane: PlaygroundPlaneSchema },
  SetReasoning: { level: Schema.Number },
  SetMaxTokens: { level: Schema.Number },
  SetWebSearch: { enabled: Schema.Boolean },
  SetSystemPrompt: { value: Schema.String },
  SetTemperature: { value: Schema.Number },
  SetTopP: { value: Schema.Number },
  SetStopSequences: { value: Schema.String },
  SetLogprobs: { enabled: Schema.Boolean },
  SetDraft: { value: Schema.String },
  SendPrompt: { text: Schema.String },
  ClearChat: {},
  ToggleViewCode: {},
  SetCodeLang: { lang: Schema.Literals(["ts", "py", "curl"]) }
})

const mockPlaneReceipt = (
  plane: PlaygroundPlane
): { readonly plane?: number | undefined; readonly planeLabel?: string | undefined; readonly tee?: boolean | undefined } => {
  switch (plane) {
    case "private":
      return { plane: 0, planeLabel: "Plane 0 Local" }
    case "tee":
      return { plane: 1, planeLabel: "Plane 1 TEE", tee: true }
    case "tpu":
      return { plane: 2, planeLabel: "Plane 2 TPU" }
    case "swarm":
      return { plane: 3, planeLabel: "Plane 3 Pylon" }
    case "moa":
      return { plane: 3, planeLabel: "Plane 3 MoA" }
    case "auto":
      return {}
  }
}

const buildMockReply = (
  prompt: string,
  modelSpec: PlaygroundModelSpec,
  reasoningIdx: number,
  webSearch: boolean
): { readonly text: string; readonly thinking?: string | undefined } => {
  const reasoning = REASONING_LEVELS[reasoningIdx] ?? REASONING_LEVELS[4]!
  const lower = prompt.toLowerCase()
  let body: string
  if (lower.includes("sql") || lower.includes("injection")) {
    body =
      "Always bind user input as query parameters ($1, $2) instead of interpolating strings into SQL. Parameterized statements separate the SQL grammar from data values so quotes, semicolons, and UNION clauses cannot alter the query plan."
  } else if (lower.includes("backoff") || lower.includes("typescript") || lower.includes("code")) {
    body =
      "Use full jitter (`Math.random() * Math.min(capMs, baseMs * 2 ** attempt)`) paired with an `AbortSignal` listener on the delay timer so cancelled requests release immediately without leaking handles."
  } else if (lower.includes("tdx") || lower.includes("confidential") || lower.includes("attestation")) {
    body =
      "Intel TDX isolates guest CPU memory in an encrypted Trust Domain, while NVIDIA H100 Confidential Computing encrypts GPU HBM over bounce-buffered PCIe. Every enclave quote binds the hardware measurement (`mrtd`) to the server's ephemeral TLS key, and KV-cache pages are zeroed after each request."
  } else if (lower.includes("moe") || lower.includes("35b")) {
    body =
      "Decode latency is memory-bandwidth bound. A 35B-A3B Mixture-of-Experts model only reads ~3B active parameters per token step instead of all 35B, giving near-10x lower per-token memory traffic while retaining the capacity of 256 routed experts."
  } else if (lower.includes("proof") || lower.includes("1 = 2")) {
    body =
      "The flaw is hidden division by zero: when you set `a = b`, the factor `(a - b)` equals `0`, so canceling `(a - b)` from both sides of `(a + b)(a - b) = b(a - b)` is invalid."
  } else {
    body = `Simulated response from ${modelSpec.name} (${modelSpec.id}) at ${modelSpec.speed}. Context window: ${modelSpec.context}, web search: ${webSearch ? "enabled" : "off"}. Connect an API key to stream live completions.`
  }

  const thinking =
    modelSpec.supportsReasoning && reasoningIdx > 0
      ? `Evaluated prompt on ${modelSpec.id} with reasoning_effort="${reasoning.effort}"${webSearch ? " and live web search enabled" : ""}. Synthesizing concise technical answer.`
      : undefined

  return thinking !== undefined ? { text: body, thinking } : { text: body }
}

export const parseStopSequences = (raw: string): ReadonlyArray<string> =>
  raw
    .split(",")
    .map((part) => part.trim().replaceAll("\\n", "\n"))
    .filter((part) => part.length > 0)

export interface PlaygroundCodeSnippetOptions {
  readonly lang: "ts" | "py" | "curl"
  readonly modelId: string
  readonly plane?: PlaygroundPlane | undefined
  readonly mode: "chat" | "completions"
  readonly supportsReasoning: boolean
  readonly systemPrompt: string
  readonly reasoningIdx: number
  readonly maxTokensIdx: number
  readonly webSearch: boolean
  readonly temperature: number
  readonly topP: number
  readonly stopSequences: string
  readonly logprobsEnabled: boolean
  readonly lastUserText: string
}

export const buildPlaygroundCodeSnippet = (
  opts: PlaygroundCodeSnippetOptions
): { readonly language: string; readonly code: string } => {
  const {
    lang,
    modelId,
    plane,
    mode,
    supportsReasoning,
    systemPrompt,
    reasoningIdx,
    maxTokensIdx,
    webSearch,
    temperature,
    topP,
    stopSequences,
    logprobsEnabled,
    lastUserText
  } = opts
  const effectiveModelId = resolvePlaygroundModelSelector(modelId, plane)
  const reasoning = REASONING_LEVELS[reasoningIdx] ?? REASONING_LEVELS[4]!
  const maxTok = MAX_TOKEN_LEVELS[maxTokensIdx] ?? MAX_TOKEN_LEVELS[4]!
  const userMsg =
    lastUserText.trim().length > 0 ? lastUserText.trim() : "Hello from OpenAgents Playground."
  const sysTrim = systemPrompt.trim()
  const stopList = parseStopSequences(stopSequences)
  const tempRounded = Number(temperature.toFixed(2))
  const topPRounded = Number(topP.toFixed(2))

  if (mode === "completions") {
    if (lang === "py") {
      const lines = [
        `from openai import OpenAI`,
        `import os`,
        ``,
        `client = OpenAI(`,
        `    base_url="https://openagents.com/api/v1",`,
        `    api_key=os.environ["OPENAGENTS_API_KEY"],`,
        `    default_headers={"X-OA-Playground-ZDR": "1"},`,
        `)`,
        ``,
        `response = client.completions.create(`,
        `    model=${JSON.stringify(effectiveModelId)},`,
        `    prompt=${JSON.stringify(userMsg)},`,
        `    temperature=${tempRounded},`,
        `    top_p=${topPRounded},`,
        ...(maxTok.value !== null ? [`    max_tokens=${maxTok.value},`] : []),
        ...(stopList.length > 0 ? [`    stop=${JSON.stringify(stopList)},`] : []),
        ...(logprobsEnabled ? [`    logprobs=5,`] : []),
        `)`,
        `print(response.choices[0].text)`
      ]
      return { language: "python", code: lines.join("\n") }
    }

    if (lang === "curl") {
      const payload: Record<string, unknown> = {
        model: effectiveModelId,
        prompt: userMsg,
        temperature: tempRounded,
        top_p: topPRounded,
        ...(maxTok.value !== null ? { max_tokens: maxTok.value } : {}),
        ...(stopList.length > 0 ? { stop: stopList } : {}),
        ...(logprobsEnabled ? { logprobs: 5 } : {})
      }
      return {
        language: "bash",
        code: [
          `curl -sS https://openagents.com/api/v1/completions \\`,
          `  -H "Authorization: Bearer $OPENAGENTS_API_KEY" \\`,
          `  -H "Content-Type: application/json" \\`,
          `  -H "X-OA-Playground-ZDR: 1" \\`,
          `  -d '${JSON.stringify(payload, null, 2)}'`
        ].join("\n")
      }
    }

    const lines = [
      `import OpenAI from "openai"`,
      ``,
      `const client = new OpenAI({`,
      `  baseURL: "https://openagents.com/api/v1",`,
      `  apiKey: process.env.OPENAGENTS_API_KEY,`,
      `  defaultHeaders: { "X-OA-Playground-ZDR": "1" }`,
      `})`,
      ``,
      `const response = await client.completions.create({`,
      `  model: ${JSON.stringify(effectiveModelId)},`,
      `  prompt: ${JSON.stringify(userMsg)},`,
      `  temperature: ${tempRounded},`,
      `  top_p: ${topPRounded},`,
      ...(maxTok.value !== null ? [`  max_tokens: ${maxTok.value},`] : []),
      ...(stopList.length > 0 ? [`  stop: ${JSON.stringify(stopList)},`] : []),
      ...(logprobsEnabled ? [`  logprobs: 5,`] : []),
      `})`,
      ``,
      `console.log(response.choices[0]?.text)`
    ]
    return { language: "typescript", code: lines.join("\n") }
  }

  if (lang === "py") {
    const lines = [
      `from openai import OpenAI`,
      `import os`,
      ``,
      `client = OpenAI(`,
      `    base_url="https://openagents.com/api/v1",`,
      `    api_key=os.environ["OPENAGENTS_API_KEY"],`,
      `    default_headers={"X-OA-Playground-ZDR": "1"},`,
      `)`,
      ``,
      `response = client.chat.completions.create(`,
      `    model=${JSON.stringify(effectiveModelId)},`,
      ...(supportsReasoning ? [`    reasoning_effort=${JSON.stringify(reasoning.effort)},`] : []),
      ...(maxTok.value !== null ? [`    max_tokens=${maxTok.value},`] : []),
      ...(webSearch ? [`    extra_body={"web_search": True},`] : []),
      `    messages=[`,
      ...(sysTrim.length > 0
        ? [`        {"role": "system", "content": ${JSON.stringify(sysTrim)}},`]
        : []),
      `        {"role": "user", "content": ${JSON.stringify(userMsg)}},`,
      `    ],`,
      `)`,
      `print(response.choices[0].message.content)`
    ]
    return { language: "python", code: lines.join("\n") }
  }

  if (lang === "curl") {
    const payload: Record<string, unknown> = {
      model: effectiveModelId,
      ...(supportsReasoning ? { reasoning_effort: reasoning.effort } : {}),
      ...(maxTok.value !== null ? { max_tokens: maxTok.value } : {}),
      ...(webSearch ? { web_search: true } : {}),
      messages: [
        ...(sysTrim.length > 0 ? [{ role: "system", content: sysTrim }] : []),
        { role: "user", content: userMsg }
      ]
    }
    return {
      language: "bash",
      code: [
        `curl -sS https://openagents.com/api/v1/chat/completions \\`,
        `  -H "Authorization: Bearer $OPENAGENTS_API_KEY" \\`,
        `  -H "Content-Type: application/json" \\`,
        `  -H "X-OA-Playground-ZDR: 1" \\`,
        `  -d '${JSON.stringify(payload, null, 2)}'`
      ].join("\n")
    }
  }

  const lines = [
    `import OpenAI from "openai"`,
    ``,
    `const client = new OpenAI({`,
    `  baseURL: "https://openagents.com/api/v1",`,
    `  apiKey: process.env.OPENAGENTS_API_KEY,`,
    `  defaultHeaders: { "X-OA-Playground-ZDR": "1" }`,
    `})`,
    ``,
    `const response = await client.chat.completions.create({`,
    `  model: ${JSON.stringify(effectiveModelId)},`,
    ...(supportsReasoning ? [`  reasoning_effort: ${JSON.stringify(reasoning.effort)},`] : []),
    ...(maxTok.value !== null ? [`  max_tokens: ${maxTok.value},`] : []),
    ...(webSearch ? [`  web_search: true,`] : []),
    `  messages: [`,
    ...(sysTrim.length > 0
      ? [`    { role: "system", content: ${JSON.stringify(sysTrim)} },`]
      : []),
    `    { role: "user", content: ${JSON.stringify(userMsg)} }`,
    `  ]`,
    `})`,
    ``,
    `console.log(response.choices[0]?.message.content)`
  ]
  return { language: "typescript", code: lines.join("\n") }
}

export interface ModelPlaygroundViewState {
  readonly leftOpen: boolean
  readonly rightOpen: boolean
  readonly sourceTab: "base" | "checkpoint"
  readonly selectedModelId: string
  readonly plane?: PlaygroundPlane | undefined
  readonly modelMenuOpen: boolean
  readonly reasoningLevel: number
  readonly maxTokensLevel: number
  readonly webSearch: boolean
  readonly systemPrompt: string
  readonly temperature?: number | undefined
  readonly topP?: number | undefined
  readonly stopSequences?: string | undefined
  readonly logprobsEnabled?: boolean | undefined
  readonly attachments?: ReadonlyArray<PlaygroundAttachment> | undefined
  readonly draft: string
  readonly viewCodeOpen: boolean
  readonly codeLang: "ts" | "py" | "curl"
  readonly messages: ReadonlyArray<PlaygroundTurn>
  readonly streaming?: boolean | undefined
  readonly composerDisabled?: boolean | undefined
  readonly composerDisabledPlaceholder?: string | undefined
  readonly usageSummary?:
    | {
        readonly todayTokens: string
        readonly lifetimeTokens: string
      }
    | null
    | undefined
  readonly error?: PlaygroundErrorBanner | null | undefined
}

export interface ModelPlaygroundViewHandlers<Msg> {
  readonly onToggleLeft: () => Msg
  readonly onToggleRight: () => Msg
  readonly onToggleModelMenu: () => Msg
  readonly onSetSourceTab: (tab: "base" | "checkpoint") => Msg
  readonly onSelectModel: (id: string) => Msg
  readonly onSetPlane?: ((plane: PlaygroundPlane) => Msg) | undefined
  readonly onSetReasoning: (level: number) => Msg
  readonly onSetMaxTokens: (level: number) => Msg
  readonly onSetWebSearch: (enabled: boolean) => Msg
  readonly onSetSystemPrompt: (value: string) => Msg
  readonly onSetTemperature?: ((value: number) => Msg) | undefined
  readonly onSetTopP?: ((value: number) => Msg) | undefined
  readonly onSetStopSequences?: ((value: string) => Msg) | undefined
  readonly onSetLogprobs?: ((enabled: boolean) => Msg) | undefined
  readonly onAttachFiles?: ((files: ReadonlyArray<File>) => Msg | undefined) | undefined
  readonly onRemoveAttachment?: ((id: string) => Msg) | undefined
  readonly onSetDraft: (value: string) => Msg
  readonly onSendPrompt: (text: string) => Msg
  readonly onStopStream?: (() => Msg) | undefined
  readonly onClearChat: () => Msg
  readonly onToggleViewCode: () => Msg
  readonly onSetCodeLang: (lang: "ts" | "py" | "curl") => Msg
}

const formatLogprobPct = (logprob: number): string => {
  const pct = Math.max(0, Math.min(100, Math.exp(logprob) * 100))
  return pct >= 10 ? `${Math.round(pct)}%` : `${pct.toFixed(1)}%`
}

const formatLogprobTooltip = (item: PlaygroundTokenLogprob): string => {
  const head = `${JSON.stringify(item.token)} (${item.logprob.toFixed(3)}, ${formatLogprobPct(item.logprob)})`
  if (!item.topLogprobs || item.topLogprobs.length === 0) return head
  const alts = item.topLogprobs
    .slice(0, 5)
    .map((alt) => `${JSON.stringify(alt.token)} ${formatLogprobPct(alt.logprob)}`)
    .join(", ")
  return `${head} | ${alts}`
}

const groupPlaygroundNavItems = <Msg>(
  items: PlaygroundProps["navItems"]
): ReadonlyArray<PlatformConsoleNavSection<Msg>> => {
  const hasSection = items.some((item) => item.section !== undefined && item.section.length > 0)
  const toItem = (item: PlaygroundProps["navItems"][number]): PlatformConsoleNavItem<Msg> => ({
    key: item.label,
    label: item.label,
    href: item.href,
    icon: item.icon as IconName,
    active: item.active,
    native: item.native,
    testId: item.testId
  })

  if (!hasSection) {
    return [{ key: "workspace", items: items.map(toItem) }]
  }

  const order: Array<string> = []
  const buckets = new Map<string, Array<PlatformConsoleNavItem<Msg>>>()
  for (const item of items) {
    const sec = item.section?.trim() || ""
    let list = buckets.get(sec)
    if (list === undefined) {
      list = []
      buckets.set(sec, list)
      order.push(sec)
    }
    list.push(toItem(item))
  }
  return order.map((sec, idx) => ({
    key: sec.length > 0 ? sec.toLowerCase() : `sec-${idx}`,
    label: sec.length > 0 ? sec : undefined,
    items: buckets.get(sec) ?? []
  }))
}

export const ModelPlaygroundView = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly props: PlaygroundProps
    readonly state: ModelPlaygroundViewState
    readonly handlers: ModelPlaygroundViewHandlers<Msg>
  }
) => {
  const { props, state: model, handlers } = options
  const isStreaming = model.streaming === true
  const isComposerDisabled = model.composerDisabled === true
  const routableModels = props.models.filter(
    (m) => m.inputs.trim().toLowerCase() !== "audio" && m.id !== "parakeet-tdt-0.6b-v3"
  )
  const hasCheckpointModels = routableModels.some((m) => m.source === "checkpoint")
  const visibleModels = hasCheckpointModels
    ? routableModels.filter((m) => m.source === model.sourceTab)
    : routableModels
  const activeModel =
    routableModels.find((m) => m.id === model.selectedModelId) ??
    visibleModels[0] ??
    routableModels[0] ??
    props.models[0]!
  const activeMode: "chat" | "completions" =
    activeModel.mode === "completions" ? "completions" : "chat"
  const isCompletionsMode = activeMode === "completions"
  const supportsImageAttachments =
    !isCompletionsMode && activeModel.inputs.toLowerCase().includes("image")
  const activePlane: PlaygroundPlane = model.plane ?? "auto"
  const reasoning = REASONING_LEVELS[model.reasoningLevel] ?? REASONING_LEVELS[4]!
  const maxTok = MAX_TOKEN_LEVELS[model.maxTokensLevel] ?? MAX_TOKEN_LEVELS[4]!
  const temperature = model.temperature ?? 0.7
  const topP = model.topP ?? 0.95
  const stopSequences = model.stopSequences ?? ""
  const logprobsEnabled = model.logprobsEnabled === true
  const attachments = model.attachments ?? []
  const canSend =
    !isStreaming &&
    !isComposerDisabled &&
    (model.draft.trim().length > 0 || (supportsImageAttachments && attachments.length > 0))
  const composerPlaceholder = isComposerDisabled
    ? (model.composerDisabledPlaceholder ?? "Log in to chat")
    : isCompletionsMode
      ? "Enter prompt..."
      : props.composerPlaceholder
  const lastUser = [...model.messages].reverse().find((m) => m.role === "user")?.text ?? model.draft
  const snippet = buildPlaygroundCodeSnippet({
    lang: model.codeLang,
    modelId: activeModel.id,
    plane: activePlane,
    mode: activeMode,
    supportsReasoning: activeModel.supportsReasoning,
    systemPrompt: model.systemPrompt,
    reasoningIdx: model.reasoningLevel,
    maxTokensIdx: model.maxTokensLevel,
    webSearch: model.webSearch,
    temperature,
    topP,
    stopSequences,
    logprobsEnabled,
    lastUserText: lastUser
  })

  const navSections = groupPlaygroundNavItems<Msg>(props.navItems)
  const bottomLinks: ReadonlyArray<PlatformConsoleNavItem<Msg>> = props.bottomLinks.map((item) => ({
    key: item.label,
    label: item.label,
    href: item.href,
    icon: item.icon as IconName,
    native: item.native,
    testId: item.testId
  }))

  const centerMain = [
    model.viewCodeOpen
      ? h.div.class("oa-pg-code-panel").attrs({ "data-testid": "pg-code-panel" }).children(
          h.div.class("oa-pg-code-head").children(
            SegmentedControl(h, {
              key: "pg-code-lang",
              value: model.codeLang,
              size: "sm",
              ariaLabel: "Code language",
              testId: "pg-code-lang",
              options: [
                { value: "ts", label: "TypeScript" },
                { value: "py", label: "Python" },
                { value: "curl", label: "cURL" }
              ],
              onChange: (value) =>
                handlers.onSetCodeLang(value as "ts" | "py" | "curl")
            }),
            h.button
              .class("oa-pg-icon-btn")
              .attrs({ type: "button", "aria-label": "Close code" })
              .on("click", () => handlers.onToggleViewCode())
              .children(Icon(h, { name: "x", size: 14 }))
          ),
          CodeBlock(h, {
            code: snippet.code,
            language: snippet.language,
            keyPrefix: `pg-snippet-${model.codeLang}`,
            showCopyButton: true
          })
        )
      : null,

    h.div.class("oa-pg-stage").children(
      model.messages.length === 0
        ? h.div.class("oa-pg-empty").children(
            h.h1.class("oa-pg-empty-title").children(props.emptyHeading),
            h.div.class("oa-pg-starters").children(
              ...props.starters.map((starter) =>
                h.button
                  .key(starter.label)
                  .class("oa-pg-starter-chip")
                  .attrs({ type: "button", "data-testid": `pg-starter-${starter.label}` })
                  .prop("disabled", isStreaming || isComposerDisabled)
                  .on("click", () => (isComposerDisabled ? undefined : handlers.onSendPrompt(starter.prompt)))
                  .children(
                    Icon(h, { name: starter.icon as IconName, size: 14 }),
                    h.span(starter.label)
                  )
              )
            )
          )
        : h.div.class("oa-pg-transcript").attrs({ "data-testid": "pg-transcript" }).children(
            ...model.messages.map((turn) => {
              const turnStreaming = turn.streaming === true
              const hasThinking = turn.thinking !== undefined && turn.thinking.length > 0
              const showWaiting = turnStreaming && turn.text.length === 0 && !hasThinking
              return h.div
                .key(turn.id)
                .class("oa-pg-turn")
                .attrs({
                  "data-role": turn.role,
                  "data-streaming": turnStreaming ? "true" : undefined
                })
                .children(
                  turn.role === "assistant"
                    ? h.div.class("oa-pg-turn-meta").children(
                        h.span.class("oa-pg-turn-model").children(turn.modelId ?? activeModel.id),
                        turn.planeLabel !== undefined
                          ? h.span
                              .class("oa-pg-turn-plane")
                              .attrs({
                                "data-testid": "pg-turn-plane",
                                title: turn.backendId ?? turn.servedTier
                              })
                              .children(
                                RingGlyph(h, {
                                  state: "semantic",
                                  tone: "ok",
                                  size: 10,
                                  decorative: true
                                }),
                                h.span(turn.planeLabel)
                              )
                          : turn.tee === true
                            ? h.span
                                .class("oa-pg-turn-tee")
                                .attrs({ "data-testid": "pg-turn-plane" })
                                .children("Confidential TEE")
                            : null,
                        turn.ttftLabel !== undefined
                          ? h.span.class("oa-pg-turn-stat").children(turn.ttftLabel)
                          : null,
                        turn.speed !== undefined
                          ? h.span.class("oa-pg-turn-stat").children(turn.speed)
                          : null,
                        turn.reasoningLabel !== undefined
                          ? h.span.class("oa-pg-turn-stat").children(`Reasoning: ${turn.reasoningLabel}`)
                          : null
                      )
                    : null,
                  hasThinking
                    ? Reasoning(h, {
                        key: `pg-reasoning-${turn.id}`,
                        props: {
                          text: turn.thinking ?? "",
                          streaming: turnStreaming && turn.text.length === 0
                        }
                      })
                    : null,
                  turn.role === "user" && turn.attachments && turn.attachments.length > 0
                    ? h.div.class("oa-pg-turn-attachments").children(
                        ...turn.attachments.map((att) =>
                          h.img
                            .key(att.id)
                            .class("oa-pg-turn-attach-img")
                            .attrs({ src: att.dataUrl, alt: att.name })
                        )
                      )
                    : null,
                  showWaiting
                    ? h.div.class("oa-pg-turn-streaming").children("Generating…")
                    : turn.role === "assistant"
                      ? turn.text.length > 0
                        ? MarkdownView(h, {
                            content: turn.text,
                            className: "oa-pg-turn-markdown",
                            streaming: turnStreaming,
                            copyKey: `pg-${turn.id}`
                          })
                        : null
                      : turn.text.length > 0
                        ? h.div.class("oa-pg-user-bubble").children(
                            h.div.class("oa-pg-turn-text").children(turn.text)
                          )
                        : null,
                  turn.role === "assistant" && turn.logprobs && turn.logprobs.length > 0
                    ? h.details
                        .class("oa-pg-logprobs")
                        .attrs({ "data-testid": "pg-turn-logprobs" })
                        .children(
                          h.summary
                            .class("oa-pg-thinking-toggle")
                            .children(`Logprobs (${turn.logprobs.length})`),
                          h.div.class("oa-pg-logprob-tokens").children(
                            ...turn.logprobs.map((lp, idx) =>
                              h.span
                                .key(`${turn.id}-lp-${idx}`)
                                .class("oa-pg-logprob-chip")
                                .attrs({ title: formatLogprobTooltip(lp) })
                                .children(
                                  h.span.class("oa-pg-logprob-tok").children(lp.token),
                                  h.span
                                    .class("oa-pg-logprob-prob")
                                    .children(formatLogprobPct(lp.logprob))
                                )
                            )
                          )
                        )
                    : null,
                  turn.text.length > 0 && !turnStreaming
                    ? h.div
                        .class("oa-pg-turn-actions")
                        .attrs({ "data-testid": `pg-turn-actions-${turn.role}` })
                        .children(
                          CopyButton(h, {
                            key: `pg-copy-${turn.id}`,
                            props: {
                              copyValue: turn.text,
                              size: "2xs",
                              variant: "ghost",
                              color: "secondary",
                              uniform: true,
                              ariaLabel:
                                turn.role === "user"
                                  ? "Copy user message"
                                  : "Copy assistant message"
                            }
                          })
                        )
                    : null
                )
            })
          )
    ),

    h.div.class("oa-pg-composer-wrap").children(
      model.error != null
        ? h.div.class("oa-pg-error-banner").attrs({ role: "alert", "data-testid": "pg-error" }).children(
            h.span.class("oa-pg-error-text").children(model.error.message),
            model.error.actionLabel !== undefined && model.error.actionHref !== undefined
              ? h.a
                  .class("oa-pg-error-link")
                  .attrs({ href: model.error.actionHref })
                  .children(model.error.actionLabel)
              : null
          )
        : null,
      supportsImageAttachments && attachments.length > 0
        ? h.div
            .class("oa-pg-attachments")
            .attrs({ "data-testid": "pg-attachments" })
            .children(
              ...attachments.map((att) =>
                h.div.key(att.id).class("oa-pg-attach-pill").children(
                  h.img
                    .class("oa-pg-attach-thumb")
                    .attrs({ src: att.dataUrl, alt: att.name }),
                  h.span.class("oa-pg-attach-name").children(att.name),
                  handlers.onRemoveAttachment !== undefined
                    ? h.button
                        .class("oa-pg-attach-remove")
                        .attrs({
                          type: "button",
                          "aria-label": "Remove image",
                          "data-testid": `pg-attach-remove-${att.id}`
                        })
                        .on("click", () => handlers.onRemoveAttachment!(att.id))
                        .children(Icon(h, { name: "x", size: 14 }))
                    : null
                )
              )
            )
        : null,
      h.div.class("oa-pg-composer").children(
        supportsImageAttachments && handlers.onAttachFiles !== undefined
          ? h.label
              .class("oa-pg-attach-btn")
              .attrs({
                "aria-label": "Attach image",
                "data-testid": "pg-attach-btn"
              })
              .children(
                Icon(h, { name: "plus", size: 14 }),
                h.input
                  .class("oa-sr-only")
                  .attrs({
                    type: "file",
                    accept: "image/" + "*",
                    "aria-label": "Attach image",
                    "data-testid": "pg-attach-input"
                  })
                  .prop("disabled", isStreaming || isComposerDisabled)
                  .value("")
                  .on("change", ({ files }) =>
                    !isComposerDisabled && files.length > 0 ? handlers.onAttachFiles!(files) : undefined
                  )
              )
          : null,
        h.input
          .class("oa-pg-composer-input")
          .attrs({
            type: "text",
            placeholder: composerPlaceholder,
            "aria-label": composerPlaceholder,
            "data-testid": "pg-composer-input"
          })
          .prop("disabled", isComposerDisabled)
          .value(isComposerDisabled ? "" : model.draft)
          .on("input", ({ value }) => (isComposerDisabled ? undefined : handlers.onSetDraft(value)))
          .on(
            "keydown",
            ({ key, composing }) => {
              if (composing || !canSend) return undefined
              if (key === "Enter") {
                return handlers.onSendPrompt(model.draft)
              }
              return undefined
            },
            { preventDefault: true }
          ),
        isStreaming && handlers.onStopStream !== undefined
          ? h.button
              .class("oa-pg-stop-btn")
              .attrs({
                type: "button",
                "aria-label": "Stop generation",
                "data-testid": "pg-stop-btn"
              })
              .on("click", () => handlers.onStopStream!())
              .children(Icon(h, { name: "square", size: 14 }))
          : h.button
              .class("oa-pg-send-btn")
              .attrs({
                type: "button",
                "aria-label": "Send prompt",
                "data-testid": "pg-send-btn"
              })
              .prop("disabled", !canSend)
              .on("click", () => handlers.onSendPrompt(model.draft))
              .children(Icon(h, { name: "arrow-up", size: 14 }))
      ),
      h.p.class("oa-pg-footer-note").children(props.footerNote)
    )
  ]

  const rightPanelContent = [
    h.div.class("oa-pg-right-section").children(
      hasCheckpointModels
        ? SegmentedControl(h, {
            key: "pg-source-tab",
            value: model.sourceTab,
            size: "sm",
            block: true,
            ariaLabel: "Model source",
            testId: "pg-source-tab",
            options: [
              { value: "base", label: "Base model" },
              { value: "checkpoint", label: "Checkpoint" }
            ],
            onChange: (value) =>
              handlers.onSetSourceTab(value as "base" | "checkpoint")
          })
        : null,
      h.div.class("oa-pg-picker-wrap").children(
        h.button
          .class("oa-pg-picker-trigger")
          .attrs({
            type: "button",
            "aria-expanded": model.modelMenuOpen ? "true" : "false",
            "data-testid": "pg-model-trigger"
          })
          .on("click", () => handlers.onToggleModelMenu())
          .children(
            h.span.class("oa-pg-picker-lead").children(
              Icon(h, { name: "cpu", size: 14 }),
              h.span.class("oa-pg-picker-name").children(activeModel.name)
            ),
            Icon(h, { name: "chevron-down", size: 14 })
          ),
        model.modelMenuOpen
          ? h.div
              .class("oa-pg-picker-menu")
              .attrs({ role: "listbox", "data-testid": "pg-model-menu" })
              .children(
                ...visibleModels.map((opt) => {
                  const selected = opt.id === activeModel.id
                  return h.button
                    .key(opt.id)
                    .class("oa-pg-picker-option")
                    .attrs({
                      type: "button",
                      role: "option",
                      "aria-selected": selected ? "true" : "false",
                      "data-selected": selected ? "true" : undefined,
                      "data-testid": `pg-model-opt-${opt.id}`
                    })
                    .on("click", () => handlers.onSelectModel(opt.id))
                    .children(
                      h.div.class("oa-pg-picker-option-text").children(
                        h.span.class("oa-pg-picker-option-name").children(opt.name),
                        h.span.class("oa-pg-picker-option-sub").children(opt.subtitle)
                      ),
                      selected ? h.span.class("oa-pg-picker-dot") : null
                    )
                })
              )
          : null
      ),
      h.div.class("oa-pg-param-block").children(
        h.div.class("oa-pg-param-head").children(
          h.span.class("oa-pg-param-title").children("Plane")
        ),
        Select(h, {
          key: "pg-plane",
          props: {
            value: activePlane,
            size: "sm",
            block: true,
            ariaLabel: "Compute plane",
            testId: "pg-plane-select",
            items: PLAYGROUND_PLANE_OPTIONS.map((opt) => ({
              value: opt.value,
              label: opt.label
            }))
          },
          onEmit: handlers.onSetPlane
            ? { Picked: ({ value }) => handlers.onSetPlane!(value as PlaygroundPlane) }
            : undefined
        })
      ),
      h.dl.class("oa-pg-meta-grid").children(
        h.div.class("oa-pg-meta-row").children(
          h.dt.class("oa-pg-meta-key").children("Context"),
          h.dd.class("oa-pg-meta-val").children(activeModel.context)
        ),
        activeModel.price.trim().length > 0
          ? h.div.class("oa-pg-meta-row").children(
              h.dt.class("oa-pg-meta-key").children("Price"),
              h.dd.class("oa-pg-meta-val").children(activeModel.price)
            )
          : null,
        h.div.class("oa-pg-meta-row").children(
          h.dt.class("oa-pg-meta-key").children("Inputs"),
          h.dd.class("oa-pg-meta-val").children(activeModel.inputs)
        ),
        h.div.class("oa-pg-meta-row").children(
          h.dt.class("oa-pg-meta-key").children("Speed"),
          h.dd.class("oa-pg-meta-val").children(activeModel.speed)
        ),
        h.div.class("oa-pg-meta-row").children(
          h.dt.class("oa-pg-meta-key").children("Provider"),
          h.dd.class("oa-pg-meta-val").children(activeModel.provider)
        )
      )
    ),

    ...(isCompletionsMode
      ? [
          h.div.class("oa-pg-right-section").children(
            h.div.class("oa-pg-param-block").children(
              h.div.class("oa-pg-param-head").children(
                h.span.class("oa-pg-param-title").children("Temperature"),
                h.span.class("oa-pg-param-val").children(temperature.toFixed(1))
              ),
              h.input
                .class("oa-pg-range")
                .attrs({
                  type: "range",
                  min: "0",
                  max: "2",
                  step: "0.1",
                  "aria-label": "Temperature",
                  "data-testid": "pg-temperature-slider"
                })
                .value(temperature.toFixed(1))
                .on("input", ({ value }) =>
                  handlers.onSetTemperature
                    ? handlers.onSetTemperature(Number(value))
                    : undefined
                ),
              h.div.class("oa-pg-ticks-ends").children(h.span("0.0"), h.span("2.0"))
            ),

            h.div.class("oa-pg-param-block").children(
              h.div.class("oa-pg-param-head").children(
                h.span.class("oa-pg-param-title").children("Top-p"),
                h.span.class("oa-pg-param-val").children(topP.toFixed(2))
              ),
              h.input
                .class("oa-pg-range")
                .attrs({
                  type: "range",
                  min: "0.1",
                  max: "1",
                  step: "0.05",
                  "aria-label": "Top-p",
                  "data-testid": "pg-top-p-slider"
                })
                .value(topP.toFixed(2))
                .on("input", ({ value }) =>
                  handlers.onSetTopP ? handlers.onSetTopP(Number(value)) : undefined
                ),
              h.div.class("oa-pg-ticks-ends").children(h.span("0.1"), h.span("1.0"))
            ),

            h.div.class("oa-pg-param-block").children(
              h.div.class("oa-pg-param-head").children(
                h.span.class("oa-pg-param-title").children("Max tokens"),
                h.span.class("oa-pg-param-val").children(maxTok.label)
              ),
              h.input
                .class("oa-pg-range")
                .attrs({
                  type: "range",
                  min: "0",
                  max: String(MAX_TOKEN_LEVELS.length - 1),
                  step: "1",
                  "aria-label": "Max tokens",
                  "data-testid": "pg-max-tokens-slider"
                })
                .value(String(model.maxTokensLevel))
                .on("input", ({ value }) => handlers.onSetMaxTokens(Number(value))),
              h.div.class("oa-pg-ticks-ends").children(
                h.span("Shorter"),
                h.span("Auto")
              )
            )
          ),

          h.div.class("oa-pg-right-section").children(
            h.div.class("oa-pg-param-block").children(
              h.div.class("oa-pg-param-head").children(
                h.span.class("oa-pg-param-title").children("Stop")
              ),
              h.input
                .class("oa-pg-text-input")
                .attrs({
                  type: "text",
                  placeholder: "Stop sequence",
                  "aria-label": "Stop sequences",
                  "data-testid": "pg-stop-input"
                })
                .value(stopSequences)
                .on("input", ({ value }) =>
                  handlers.onSetStopSequences
                    ? handlers.onSetStopSequences(value)
                    : undefined
                )
            )
          ),

          h.div.class("oa-pg-right-section oa-pg-switch-row").children(
            h.div.class("oa-pg-switch-copy").children(
              h.span.class("oa-pg-param-title").children("Logprobs"),
              h.span.class("oa-pg-param-val").children(logprobsEnabled ? "5" : "0")
            ),
            Switch(h, {
              checked: logprobsEnabled,
              ariaLabel: "Logprobs",
              testId: "pg-logprobs-switch",
              onCheckedChange: (enabled) =>
                handlers.onSetLogprobs ? handlers.onSetLogprobs(enabled) : undefined
            })
          )
        ]
      : [
          h.div.class("oa-pg-right-section").children(
            h.div.class("oa-pg-param-block").children(
              h.div.class("oa-pg-param-head").children(
                h.span.class("oa-pg-param-title").children("Reasoning effort"),
                h.span.class("oa-pg-param-val").children(reasoning.numeric)
              ),
              h.input
                .class("oa-pg-range")
                .attrs({
                  type: "range",
                  min: "0",
                  max: String(REASONING_LEVELS.length - 1),
                  step: "1",
                  "aria-label": "Reasoning effort",
                  "data-testid": "pg-reasoning-slider"
                })
                .value(String(model.reasoningLevel))
                .on("input", ({ value }) => handlers.onSetReasoning(Number(value))),
              h.div.class("oa-pg-ticks").children(
                ...REASONING_LEVELS.map((lvl, idx) =>
                  h.button
                    .key(lvl.label)
                    .class("oa-pg-tick")
                    .attrs({
                      type: "button",
                      "data-active": idx === model.reasoningLevel ? "true" : undefined
                    })
                    .on("click", () => handlers.onSetReasoning(idx))
                    .children(lvl.label)
                )
              )
            ),

            h.div.class("oa-pg-param-block").children(
              h.div.class("oa-pg-param-head").children(
                h.span.class("oa-pg-param-title").children("Max tokens"),
                h.span.class("oa-pg-param-val").children(maxTok.label)
              ),
              h.input
                .class("oa-pg-range")
                .attrs({
                  type: "range",
                  min: "0",
                  max: String(MAX_TOKEN_LEVELS.length - 1),
                  step: "1",
                  "aria-label": "Max tokens",
                  "data-testid": "pg-max-tokens-slider"
                })
                .value(String(model.maxTokensLevel))
                .on("input", ({ value }) => handlers.onSetMaxTokens(Number(value))),
              h.div.class("oa-pg-ticks-ends").children(
                h.span("Shorter"),
                h.span("Auto")
              )
            )
          ),

          h.div.class("oa-pg-right-section oa-pg-switch-row").children(
            h.div.class("oa-pg-switch-copy").children(
              h.span.class("oa-pg-param-title").children("Web search")
            ),
            Switch(h, {
              checked: model.webSearch,
              ariaLabel: "Web search",
              testId: "pg-web-search",
              onCheckedChange: (enabled) => handlers.onSetWebSearch(enabled)
            })
          ),

          h.div.class("oa-pg-right-section oa-pg-sys-section").children(
            h.div.class("oa-pg-param-head").children(
              h.span.class("oa-pg-param-title").children("System prompt"),
              h.span.class("oa-pg-param-val").children(`${model.systemPrompt.length} chars`)
            ),
            h.textarea
              .class("oa-pg-sys-textarea")
              .attrs({
                rows: "8",
                "aria-label": "System prompt",
                "data-testid": "pg-system-prompt"
              })
              .value(model.systemPrompt)
              .on("input", ({ value }) => handlers.onSetSystemPrompt(value))
          )
        ])
  ]

  return PlatformConsoleShell(h, {
    testId: "model-playground",
    orgLabel: props.orgLabel,
    orgHref: props.orgHref ?? "/",
    title: props.title,
    titleNote: props.ephemeralNote,
    leftOpen: model.leftOpen,
    onToggleLeft: handlers.onToggleLeft,
    leftToggleTestId: "pg-toggle-left",
    rightOpen: model.rightOpen,
    onToggleRight: handlers.onToggleRight,
    rightToggleTestId: "pg-toggle-right",
    mobileNavMode: "drawer",
    navSections,
    bottomLinks,
    topbarRight: [
      model.usageSummary != null
        ? h.span
            .class("oa-pg-turn-stat")
            .attrs({
              "data-testid": "pg-live-usage",
              "data-words": "skip",
              style: "display:inline-flex;align-items:center;gap:6px;margin-right:4px"
            })
            .children(
              RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
              h.span(`${model.usageSummary.todayTokens} today · ${model.usageSummary.lifetimeTokens}`)
            )
        : null,
      model.messages.length > 0
        ? h.button
            .class("oa-pg-top-btn")
            .attrs({ type: "button", "data-testid": "pg-clear" })
            .on("click", () => handlers.onClearChat())
            .children(
              Icon(h, { name: "rotate-ccw", size: 14 }),
              h.span("Clear")
            )
        : null,
      h.button
        .class("oa-pg-top-btn")
        .attrs({
          type: "button",
          "data-active": model.viewCodeOpen ? "true" : undefined,
          "data-testid": "pg-view-code"
        })
        .on("click", () => handlers.onToggleViewCode())
        .children(
          Icon(h, { name: "code", size: 14 }),
          h.span("View code")
        )
    ],
    main: centerMain,
    rightPanel: rightPanelContent,
    rightPanelLabel: "Model parameters",
    dataAttrs: {
      "data-streaming": isStreaming ? "true" : "false",
      "data-mode": activeMode,
      "data-plane": activePlane
    }
  })
}

/**
 * Interactive 3-pane Darklit model playground (self-contained simulated preview
 * for Component Library stories). Live app routes mount `ModelPlaygroundView`
 * with a streaming `/api/v1/chat/completions` subscription.
 */
export const ModelPlayground = Html.component({
  name: "ModelPlayground",
  props: PlaygroundPropsSchema,
  model: PlaygroundStateSchema,
  message: PlaygroundMessage
}).make({
  init: ($) => ({
    leftOpen: true,
    rightOpen: true,
    sourceTab: "base" as const,
    selectedModelId: $.props.models[0]?.id ?? "openagents/pq4a-confidential",
    plane: "auto" as const,
    modelMenuOpen: false,
    reasoningLevel: 4,
    maxTokensLevel: 4,
    webSearch: false,
    systemPrompt: $.props.defaultSystemPrompt,
    temperature: 0.7,
    topP: 0.95,
    stopSequences: "",
    logprobsEnabled: false,
    draft: "",
    viewCodeOpen: false,
    codeLang: "ts" as const,
    messages: []
  }),
  update: {
    ToggleLeft: ($) => $.evolve({ leftOpen: !$.model.leftOpen }),
    ToggleRight: ($) => $.evolve({ rightOpen: !$.model.rightOpen }),
    ToggleModelMenu: ($) => $.evolve({ modelMenuOpen: !$.model.modelMenuOpen }),
    CloseModelMenu: ($) => $.evolve({ modelMenuOpen: false }),
    SetSourceTab: ($, { tab }) => {
      const first = $.props.models.find((m) => m.source === tab)
      return $.evolve({
        sourceTab: tab,
        selectedModelId: first?.id ?? $.model.selectedModelId,
        modelMenuOpen: false
      })
    },
    SelectModel: ($, { id }) =>
      $.evolve({
        selectedModelId: id,
        modelMenuOpen: false
      }),
    SetPlane: ($, { plane }) => $.evolve({ plane }),
    SetReasoning: ($, { level }) =>
      $.evolve({
        reasoningLevel: Math.max(0, Math.min(REASONING_LEVELS.length - 1, Math.round(level)))
      }),
    SetMaxTokens: ($, { level }) =>
      $.evolve({
        maxTokensLevel: Math.max(0, Math.min(MAX_TOKEN_LEVELS.length - 1, Math.round(level)))
      }),
    SetWebSearch: ($, { enabled }) => $.evolve({ webSearch: enabled }),
    SetSystemPrompt: ($, { value }) => $.evolve({ systemPrompt: value }),
    SetTemperature: ($, { value }) =>
      $.evolve({ temperature: Math.max(0, Math.min(2, Number.isFinite(value) ? value : 0.7)) }),
    SetTopP: ($, { value }) =>
      $.evolve({ topP: Math.max(0.1, Math.min(1, Number.isFinite(value) ? value : 0.95)) }),
    SetStopSequences: ($, { value }) => $.evolve({ stopSequences: value }),
    SetLogprobs: ($, { enabled }) => $.evolve({ logprobsEnabled: enabled }),
    SetDraft: ($, { value }) => $.evolve({ draft: value }),
    SendPrompt: ($, { text }) => {
      const clean = text.trim()
      if (clean.length === 0) return $.model
      const activeModel =
        $.props.models.find((m) => m.id === $.model.selectedModelId) ?? $.props.models[0]!
      const reasoning = REASONING_LEVELS[$.model.reasoningLevel] ?? REASONING_LEVELS[4]!
      const reply = buildMockReply(clean, activeModel, $.model.reasoningLevel, $.model.webSearch)
      const receipt = mockPlaneReceipt($.model.plane)
      const seq = $.model.messages.length
      return $.evolve({
        draft: "",
        modelMenuOpen: false,
        messages: [
          ...$.model.messages,
          { id: `u-${seq}`, role: "user" as const, text: clean },
          {
            id: `a-${seq + 1}`,
            role: "assistant" as const,
            text: reply.text,
            modelId: activeModel.id,
            speed: activeModel.speed,
            ...receipt,
            reasoningLabel: activeModel.supportsReasoning ? reasoning.label : undefined,
            thinking: reply.thinking
          }
        ]
      })
    },
    ClearChat: ($) => $.evolve({ messages: [], draft: "" }),
    ToggleViewCode: ($) => $.evolve({ viewCodeOpen: !$.model.viewCodeOpen }),
    SetCodeLang: ($, { lang }) => $.evolve({ codeLang: lang })
  },
  view: (h, model) =>
    ModelPlaygroundView(h, {
      props: h.props,
      state: model,
      handlers: {
        onToggleLeft: () => PlaygroundMessage.ToggleLeft(),
        onToggleRight: () => PlaygroundMessage.ToggleRight(),
        onToggleModelMenu: () => PlaygroundMessage.ToggleModelMenu(),
        onSetSourceTab: (tab) => PlaygroundMessage.SetSourceTab({ tab }),
        onSelectModel: (id) => PlaygroundMessage.SelectModel({ id }),
        onSetPlane: (plane) => PlaygroundMessage.SetPlane({ plane }),
        onSetReasoning: (level) => PlaygroundMessage.SetReasoning({ level }),
        onSetMaxTokens: (level) => PlaygroundMessage.SetMaxTokens({ level }),
        onSetWebSearch: (enabled) => PlaygroundMessage.SetWebSearch({ enabled }),
        onSetSystemPrompt: (value) => PlaygroundMessage.SetSystemPrompt({ value }),
        onSetTemperature: (value) => PlaygroundMessage.SetTemperature({ value }),
        onSetTopP: (value) => PlaygroundMessage.SetTopP({ value }),
        onSetStopSequences: (value) => PlaygroundMessage.SetStopSequences({ value }),
        onSetLogprobs: (enabled) => PlaygroundMessage.SetLogprobs({ enabled }),
        onSetDraft: (value) => PlaygroundMessage.SetDraft({ value }),
        onSendPrompt: (text) => PlaygroundMessage.SendPrompt({ text }),
        onClearChat: () => PlaygroundMessage.ClearChat(),
        onToggleViewCode: () => PlaygroundMessage.ToggleViewCode(),
        onSetCodeLang: (lang) => PlaygroundMessage.SetCodeLang({ lang })
      }
    })
})
