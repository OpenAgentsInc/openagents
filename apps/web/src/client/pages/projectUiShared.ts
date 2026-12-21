import { Effect, Schema } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import type { Html } from "effect/ui/html"
import { Button, type UiSlot } from "@openagentsinc/ui"
import type { OAModelOption } from "@openagentsinc/ui/composer"
import { StatusSnapshotSchema, type StatusSnapshot } from "@openagentsinc/shared/status.ts"

export const PSIONIC_QWEN4_TEE_MODEL = "openagents/pq4a-confidential"
export const PSIONIC_QWEN4_TPU_MODEL = "openagents/pq4a"
export const PSIONIC_DEEPSEEK_V41_TEE_MODEL = "openagents/psionic-deepseek-v41-1214-confidential"
export const PSIONIC_DEEPSEEK_V41_MAYA_TEE_MODEL = "openagents/psionic-deepseek-v41-1214-maya-confidential"
export const PSIONIC_DEEPSEEK_V41_TPU_MODEL = "openagents/psionic-deepseek-v41-1214"
export const PSIONIC_DEEPSEEK_V41_UNCENSORED_TPU_MODEL = "openagents/psionic-deepseek-v41-1214-uncensored"
export const PSIONIC_INKLING_2_MINI_MODEL = "inkling-2-mini"

const QWEN4_LABEL = "Qwen 4"
const DEEPSEEK_V41_LABEL = "DeepSeek V4.1"
const DEEPSEEK_V41_MAYA_LABEL = "DeepSeek Maya"
const DEEPSEEK_V41_UNCENSORED_LABEL = "DeepSeek Uncensored"
const INKLING_2_MINI_LABEL = "Inkling 2 Mini"

export const HOSTED_QWEN4_MODELS: ReadonlyArray<OAModelOption> = [
  {
    id: PSIONIC_QWEN4_TEE_MODEL,
    label: QWEN4_LABEL,
    shortLabel: "PQ4A TEE",
    provider: "Confidential",
    providerIcon: "lock",
    badge: "1M"
  },
  {
    id: PSIONIC_QWEN4_TPU_MODEL,
    label: QWEN4_LABEL,
    shortLabel: "PQ4A TPU",
    provider: "TPU",
    providerIcon: "sparkles",
    badge: "1M"
  },
  {
    id: PSIONIC_DEEPSEEK_V41_TEE_MODEL,
    label: DEEPSEEK_V41_LABEL,
    shortLabel: "DS TEE",
    provider: "Confidential",
    providerIcon: "lock",
    badge: "128K"
  },
  {
    id: PSIONIC_DEEPSEEK_V41_MAYA_TEE_MODEL,
    label: DEEPSEEK_V41_MAYA_LABEL,
    shortLabel: "DS Maya",
    provider: "Confidential",
    providerIcon: "lock",
    badge: "128K"
  },
  {
    id: PSIONIC_DEEPSEEK_V41_TPU_MODEL,
    label: DEEPSEEK_V41_LABEL,
    shortLabel: "DS TPU",
    provider: "TPU",
    providerIcon: "sparkles",
    badge: "1M"
  },
  {
    id: PSIONIC_DEEPSEEK_V41_UNCENSORED_TPU_MODEL,
    label: DEEPSEEK_V41_UNCENSORED_LABEL,
    shortLabel: "Uncensored",
    provider: "TPU",
    providerIcon: "sparkles",
    badge: "1M"
  },
  {
    id: PSIONIC_INKLING_2_MINI_MODEL,
    label: INKLING_2_MINI_LABEL,
    shortLabel: "Inkling 2",
    provider: "Confidential",
    providerIcon: "lock",
    badge: "32K"
  }
]

/**
 * Returns ONLY the hosted model IDs backed by at least one currently online node in the live
 * `/api/status/snapshot`. Never exposes unconfigured or offline planes in the model picker.
 */
export const computeReadyHostedModelIds = (snapshot: StatusSnapshot): ReadonlyArray<string> => {
  const onlineDevices = snapshot.devices.filter((d) => d.online)
  const ready: Array<string> = []

  const hasQwen4Tee = onlineDevices.some(
    (d) =>
      (d.modelFamily === "qwen4" || d.modelFamily === null) &&
      (d.plane === 1 || d.privacyTier === "tee")
  )
  if (hasQwen4Tee) {
    ready.push(PSIONIC_QWEN4_TEE_MODEL)
  }

  const hasQwen4Tpu = onlineDevices.some(
    (d) => (d.modelFamily === "qwen4" || d.modelFamily === null) && d.plane === 2
  )
  if (hasQwen4Tpu) {
    ready.push(PSIONIC_QWEN4_TPU_MODEL)
  }

  const hasDeepseekV41Tee = onlineDevices.some(
    (d) =>
      d.modelFamily === "deepseek_v41" &&
      (d.plane === 1 || d.privacyTier === "tee") &&
      !d.nodeId.includes("maya")
  )
  if (hasDeepseekV41Tee) {
    ready.push(PSIONIC_DEEPSEEK_V41_TEE_MODEL)
  }

  const hasDeepseekV41MayaTee = onlineDevices.some(
    (d) =>
      (d.modelFamily === "deepseek_v41_maya" ||
        (d.modelFamily === "deepseek_v41" && d.nodeId.includes("maya"))) &&
      (d.plane === 1 || d.privacyTier === "tee")
  )
  if (hasDeepseekV41MayaTee) {
    ready.push(PSIONIC_DEEPSEEK_V41_MAYA_TEE_MODEL)
  }

  const hasDeepseekV41Tpu = onlineDevices.some(
    (d) => d.modelFamily === "deepseek_v41" && d.plane === 2
  )
  if (hasDeepseekV41Tpu) {
    ready.push(PSIONIC_DEEPSEEK_V41_TPU_MODEL)
  }

  const hasDeepseekV41UncensoredTpu = onlineDevices.some(
    (d) => d.modelFamily === "deepseek_v41_uncensored" && d.plane === 2
  )
  if (hasDeepseekV41UncensoredTpu) {
    ready.push(PSIONIC_DEEPSEEK_V41_UNCENSORED_TPU_MODEL)
  }

  const hasInkling2Mini = onlineDevices.some(
    (d) =>
      d.modelFamily === "inkling2_mini" &&
      (d.plane === 1 || d.privacyTier === "tee")
  )
  if (hasInkling2Mini) {
    ready.push(PSIONIC_INKLING_2_MINI_MODEL)
  }

  return ready
}

export const resolveReadyHostedModels = (
  readyIds: ReadonlyArray<string> | null
): ReadonlyArray<OAModelOption> => {
  if (readyIds === null) return []
  const allowed = new Set(readyIds)
  return HOSTED_QWEN4_MODELS.filter((m) => allowed.has(m.id))
}

export const fetchReadyHostedModelIds = (): Effect.Effect<ReadonlyArray<string>> =>
  Effect.gen(function* () {
    if (typeof fetch !== "function") return []
    const client = yield* HttpClient.HttpClient
    const res = yield* client.execute(
      HttpClientRequest.get("/api/status/snapshot?window=live").pipe(
        HttpClientRequest.acceptJson
      )
    )
    if (res.status < 200 || res.status >= 300) return []
    const body: unknown = yield* res.json
    const decoded = Schema.decodeUnknownOption(StatusSnapshotSchema)(body)
    if (decoded._tag === "None") return []
    return computeReadyHostedModelIds(decoded.value)
  }).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.orElseSucceed(() => [] as ReadonlyArray<string>)
  )

export const PROJECT_VISIBILITY_OPTIONS = [
  { value: "private", label: "Private" },
  { value: "team", label: "Team" },
  { value: "public", label: "Public" }
] as const

export const formatRelativeAge = (ms: number): string => {
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000))
  if (diffSec < 60) return "just now"
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h ago`
  return `${Math.floor(diffSec / 86_400)}d ago`
}

export const projectField = <Msg, R = never>(
  h: Html.H<Msg>,
  label: string,
  control: UiSlot<Msg, R>
) =>
  h.label.class("oa-proj-field").children(
    h.span.class("oa-proj-field-label").children(label),
    control
  )

export const projectFormFooter = <Msg, R = never>(
  h: Html.H<Msg>,
  opts: {
    readonly onCancel: Msg
    readonly onSubmit: Msg
    readonly busy?: boolean | undefined
    readonly submitLabel?: string | undefined
    readonly submitTestId?: string | undefined
    readonly size?: "xs" | "sm" | undefined
    readonly leading?: ReadonlyArray<UiSlot<Msg, R>> | undefined
  }
) => {
  const size = opts.size ?? "sm"
  return h.div.class("oa-proj-form-foot").children(
    ...(opts.leading ?? []),
    Button(h, {
      variant: "ghost",
      color: "secondary",
      size,
      onClick: opts.onCancel,
      children: "Cancel"
    }),
    Button(h, {
      variant: "solid",
      color: "primary",
      size,
      loading: opts.busy === true,
      ...(opts.submitTestId !== undefined
        ? { attrs: { "data-testid": opts.submitTestId } }
        : {}),
      onClick: opts.onSubmit,
      children: opts.busy === true ? "Saving…" : (opts.submitLabel ?? "Save")
    })
  )
}

export const PROJECT_SECTION = {
  projects: "Projects",
  overview: "Overview",
  threads: "Threads",
  prs: "PRs",
  context: "Context",
  routines: "Routines",
  connectors: "Connectors",
  settings: "Settings",
  repos: "Repos",
  memory: "Memory",
  library: "Library",
  activity: "Activity",
  lifecycle: "Lifecycle",
  coordinator: "Coordinator",
  openAsks: "Open asks",
  cancel: "Cancel",
  delete: "Delete",
  archive: "Archive",
  restore: "Restore",
  save: "Save",
  saving: "Saving…",
  saved: "Saved",
  add: "Add",
  edit: "Edit",
  open: "Open",
  send: "Send",
  reply: "Reply",
  start: "Start",
  create: "Create",
  run: "Run",
  merge: "Merge",
  confirm: "Confirm",
  resolve: "Resolve",
  reopen: "Reopen",
  syncPrs: "Sync PRs",
  github: "GitHub",
  filter: "Filter",
  search: "Search",
  title: "Title",
  content: "Content",
  pinned: "Pinned",
  paused: "Paused",
  archived: "Archived",
  restored: "Restored",
  required: "Required",
  nameRequired: "Name required",
  invalidRepo: "Invalid repo",
  notFound: "Not found",
  noThreads: "No threads",
  noPrs: "No PRs",
  noArtifacts: "No artifacts",
  noRoutines: "No routines",
  noProjects: "No projects",
  noMatches: "No matches",
  askCoordinator: "Ask coordinator…",
  newThread: "New thread",
  newProject: "New project",
  editProject: "Edit project",
  newRoutine: "New routine",
  loading: "Loading"
} as const

export const TRIAGE_LABELS: Readonly<Record<string, string>> = {
  needs_input: "Needs input",
  waiting_on_user: "Needs input",
  waiting: "Needs input",
  working: "Working",
  ready_for_review: "Ready for review",
  review: "Ready for review",
  resolved: "Resolved",
  idle: "Idle"
}
