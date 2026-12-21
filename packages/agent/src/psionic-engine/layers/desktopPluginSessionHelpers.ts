import { randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { normalizeProvenanceShortDigest } from "@openagentsinc/shared/plugin-vnext.ts"
import { Model, Provider, SessionMessage, Tool } from "../../engine/pluginContract.ts"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { extractToolInputJsonSchema } from "../../dynamicTools.ts"
import {
  formatStreamTruncationRecoveryReminder,
  isTruncatedStreamError,
  stripLegacyStreamInterruptedUserAdvice
} from "../../harness/prefixFingerprint.ts"
import { FileStateCache } from "../../tools/fileStateCache.ts"
import type { WorkspaceTool, WorkspaceToolParameters } from "../../tools/workspaceTools.ts"
import {
  classifyToolOutputProvenance,
  computeTurnProvenanceWindow,
  evaluateProvenanceTaintGate,
  ProviderRoundStreamEvent,
  PsionicProviderStreamError,
  verifyFilePreconditionAndSnapshot,
  type CompactionServiceShape,
  type EngineChatMessage,
  type EngineInferenceStreamRequest,
  type EngineProvenance,
  type EngineToolCall,
  type InferenceProviderRegistryShape,
  type SessionEventBusShape,
  type SessionRunnerShape,
  type TurnCapabilityInvocationRecord,
  type TurnLoopServiceShape
} from "../index.ts"
import {
  SessionCatalogService,
  sessionCatalogLayer,
  type SessionCatalogServiceShape
} from "../sqlite/index.ts"
import type { TaskRuntime } from "../TaskRuntimeService.ts"
import type { TurnSnapshotStore } from "../TurnSnapshotsService.ts"
import {
  consumeOpenAiChatResponse,
  extractStoredToolText,
  hookContextToOpenAiPayload,
  storedItemsToHookContextMessages
} from "./desktopPluginCodecAndTools.ts"
import { toolKeyOf, type PluginHostRegistries } from "./desktopPluginRegistries.ts"
import {
  toDesktopHostError,
  type BackendBusEvent,
  type BackendSessionInfo,
  type BackendSessionPromptFile,
  type StoredMessagePart,
  type StoredSessionItem,
  type StoredToolPart
} from "./desktopPluginTypes.ts"

export const READ_ONLY_BUILTIN_TOOLS = new Set([
  "read",
  "list",
  "glob",
  "grep",
  "todoread",
  "websearch"
])

export interface RoundAssistantExtraMeta {
  readonly extraContent?: Record<string, unknown> | undefined
  readonly reasoningDetails?: ReadonlyArray<unknown> | undefined
}

export interface ManagedBackendSession {
  readonly info: BackendSessionInfo
  readonly items: Array<StoredSessionItem>
  stagedRevert: { readonly messageID: string; readonly files: boolean } | null
  readonly pendingResumeSynthetics: Array<string>
  readonly engineScope: Scope.Closeable
  readonly runner: SessionRunnerShape
  readonly turnLoop: TurnLoopServiceShape
  readonly compaction: CompactionServiceShape
  readonly snapshots: TurnSnapshotStore
  readonly fileStateCache: FileStateCache
  readonly taintedBatchCallIds: Set<string>
  readonly toolCallProvenanceByRootId: Map<string, Array<TurnCapabilityInvocationRecord>>
  activeTurnMessages: ReadonlyArray<EngineChatMessage> | null
  readonly activeTurnUntrustedSources: Set<string>
  readonly taskRuntime: TaskRuntime
  readonly bus: SessionEventBusShape
  readonly executedToolPartsById: Map<string, StoredToolPart>
  readonly toolExtraContentById: Map<string, Record<string, unknown>>
  readonly roundExtraMetaByOrdinal: Map<number, RoundAssistantExtraMeta>
  readonly userFilesByOrdinal: Map<number, ReadonlyArray<BackendSessionPromptFile>>
  readonly userIdByOrdinal: Map<number, string>
  readonly userTypeByOrdinal: Map<number, "user" | "synthetic">
  activeAssistantMsgId: string
  transcriptPath: string | null
  turnCounter: number
}

export interface SessionCatalogBridge {
  readonly sessionsDir: string | undefined
  readonly appendRecord: (session: ManagedBackendSession, record: Record<string, unknown>) => void
  readonly syncSummary: (
    session: ManagedBackendSession,
    extra?: {
      readonly promptPreview?: string | undefined
      readonly assistantPreview?: string | undefined
      readonly toolText?: string | undefined
    }
  ) => Effect.Effect<void>
}

export function makeLazySessionCatalogBridge(
  sessionsDir: string | undefined,
  hostScope: Scope.Scope
): SessionCatalogBridge {
  const dir = sessionsDir?.trim() ? path.resolve(sessionsDir.trim()) : undefined
  if (!dir) {
    return {
      sessionsDir: undefined,
      appendRecord: () => {},
      syncSummary: () => Effect.void
    }
  }

  let catalogResolved = false
  let catalogInstance: SessionCatalogServiceShape | null = null

  const getCatalogEffect = Effect.gen(function* () {
    if (catalogResolved) return catalogInstance
    catalogResolved = true
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const catCtxOpt = yield* Layer.buildWithScope(
      sessionCatalogLayer({ sessionsDir: dir }),
      hostScope
    ).pipe(Effect.option)
    catalogInstance =
      catCtxOpt._tag === "Some" ? Context.get(catCtxOpt.value, SessionCatalogService) : null
    return catalogInstance
  })

  const ensureTranscriptPath = (session: ManagedBackendSession): string => {
    if (session.transcriptPath) return session.transcriptPath
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const safeId = String(session.info.id).replace(/[^a-zA-Z0-9_-]/g, "_")
    const p = path.join(dir, `${safeId}.jsonl`)
    session.transcriptPath = p
    if (!fs.existsSync(p)) {
      const startLine = JSON.stringify({
        type: "session_start",
        sessionId: String(session.info.id),
        title: session.info.title,
        cwd: session.info.directory,
        model: `${session.info.model.providerID}/${session.info.model.id}`,
        createdAt: new Date(session.info.time.created).toISOString()
      })
      try {
        fs.writeFileSync(p, `${startLine}\n`, { encoding: "utf8", mode: 0o600 })
      } catch {
        // Best-effort write
      }
    }
    return p
  }

  return {
    sessionsDir: dir,
    appendRecord: (session, record) => {
      try {
        const p = ensureTranscriptPath(session)
        fs.appendFileSync(p, `${JSON.stringify(record)}\n`, "utf8")
      } catch {
        // Best-effort transcript append
      }
    },
    syncSummary: (session, extra) =>
      Effect.gen(function* () {
        const catalog = yield* getCatalogEffect
        if (!catalog) return
        const filePath = ensureTranscriptPath(session)
        const firstUser =
          session.items.find((i) => i.type === "user")?.text ?? extra?.promptPreview ?? ""
        yield* catalog
          .upsertSession({
            sessionId: String(session.info.id),
            filePath,
            cwd: session.info.directory,
            provider: session.info.model.providerID,
            model: session.info.model.id,
            startedAt: new Date(session.info.time.created).toISOString(),
            updatedAt: new Date(session.info.time.updated).toISOString(),
            turns: session.turnCounter,
            firstPrompt: firstUser.slice(0, 240),
            sessionName: session.info.title,
            totalTokens: 0,
            ...(session.info.parentID
              ? { parentSessionId: String(session.info.parentID), isSubagent: true }
              : {})
          })
          .pipe(Effect.ignore)
      })
  }
}

export function runSessionHooksEffect(
  registries: PluginHostRegistries,
  stage: string,
  event: Record<string, unknown>,
  providerID?: string
): Effect.Effect<void, Error> {
  return Effect.gen(function* () {
    const hooks = registries.sessionHooks.get(stage) ?? []
    for (const h of hooks) {
      if (h.providerID && providerID && h.providerID !== providerID) continue
      yield* h.fn(event).pipe(Effect.mapError(toDesktopHostError))
    }
  })
}

export function storedItemsToEngineHistory(
  session: ManagedBackendSession
): Array<EngineChatMessage> {
  session.userFilesByOrdinal.clear()
  session.userIdByOrdinal.clear()
  session.userTypeByOrdinal.clear()
  session.roundExtraMetaByOrdinal.clear()

  const out: Array<EngineChatMessage> = []
  let userOrdinal = 0
  let assistantOrdinal = 0

  for (const item of session.items) {
    if (item.type === "user" || item.type === "synthetic") {
      const ord = userOrdinal++
      session.userIdByOrdinal.set(ord, item.id)
      session.userTypeByOrdinal.set(ord, item.type)
      if (item.files && item.files.length > 0) {
        session.userFilesByOrdinal.set(ord, item.files)
      }
      const txt = item.text ?? ""
      const syntheticProvenance: EngineProvenance | undefined =
        item.type === "synthetic"
          ? /^\s*(?:<untrusted[_-]external|<untrusted[_-]webhook|\[untrusted[_-]webhook\])/i.test(
              txt
            )
            ? "UntrustedExternal"
            : /^\s*(?:<background-result|<task-notification)/i.test(txt)
              ? "LocalToolObserved"
              : "SystemPolicy"
          : "UserAuthored"
      out.push({
        role: "user",
        content: txt,
        provenance: syntheticProvenance
      })
      continue
    }
    if (item.type === "assistant") {
      const ord = assistantOrdinal++
      if (item.extraContent || item.reasoningDetails) {
        session.roundExtraMetaByOrdinal.set(ord, {
          extraContent: item.extraContent,
          reasoningDetails: item.reasoningDetails
        })
      }
      const parts = item.parts ?? item.content ?? []
      let text = ""
      let reasoning = ""
      const toolCalls: Array<EngineToolCall> = []
      const toolMsgs: Array<EngineChatMessage> = []

      for (const p of parts) {
        if (p.type === "text") text += p.text
        else if (p.type === "reasoning") reasoning += p.text
        else if (p.type === "tool") {
          session.executedToolPartsById.set(p.id, p)
          if (p.extraContent) session.toolExtraContentById.set(p.id, p.extraContent)
          toolCalls.push({
            id: p.id,
            name: p.name,
            arguments: JSON.stringify(p.state.input ?? {}),
            ...(p.extraContent ? { extraContent: p.extraContent } : {})
          })
          toolMsgs.push({
            role: "tool",
            toolCallId: p.id,
            toolName: p.name,
            content: extractStoredToolText(p),
            ...(session.taintedBatchCallIds.has(p.id)
              ? { provenance: "UntrustedExternal" as const }
              : {})
          })
        }
      }
      out.push({
        role: "assistant",
        content: text,
        ...(reasoning.length > 0 ? { reasoningContent: reasoning } : {}),
        ...(item.extraContent ? { extraContent: item.extraContent } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {})
      })
      out.push(...toolMsgs)
    }
  }
  return out
}

export function engineMessagesToStoredItems(
  session: ManagedBackendSession,
  messages: ReadonlyArray<EngineChatMessage>
): Array<StoredSessionItem> {
  const out: Array<StoredSessionItem> = []
  const toolResultByCallId = new Map<string, string>()
  for (const m of messages) {
    if (m.role === "tool" && m.toolCallId) {
      toolResultByCallId.set(m.toolCallId, m.content)
    }
  }

  let userOrdinal = 0
  let assistantOrdinal = 0
  const now = Date.now()

  for (const m of messages) {
    if (m.role === "user") {
      const ord = userOrdinal++
      const id = session.userIdByOrdinal.get(ord) ?? String(SessionMessage.ID.create())
      session.userIdByOrdinal.set(ord, id)
      const itemType = session.userTypeByOrdinal.get(ord) ?? "user"
      const files = session.userFilesByOrdinal.get(ord)
      const parts: ReadonlyArray<StoredMessagePart> = [{ type: "text", text: m.content }]
      out.push({
        id,
        type: itemType,
        role: "user",
        text: m.content,
        content: parts,
        parts,
        ...(files ? { files } : {}),
        time: { created: now }
      })
      continue
    }
    if (m.role === "assistant") {
      const ord = assistantOrdinal++
      const roundMeta = session.roundExtraMetaByOrdinal.get(ord)
      const extraContent = m.extraContent ?? roundMeta?.extraContent
      const reasoningDetails = roundMeta?.reasoningDetails
      const parts: Array<StoredMessagePart> = []
      if (m.reasoningContent && m.reasoningContent.length > 0) {
        parts.push({ type: "reasoning", text: m.reasoningContent })
      }
      if (m.content.length > 0) {
        parts.push({ type: "text", text: m.content })
      }
      for (const tc of m.toolCalls ?? []) {
        const cachedPart = session.executedToolPartsById.get(tc.id)
        const tcExtra = tc.extraContent ?? session.toolExtraContentById.get(tc.id)
        if (cachedPart) {
          parts.push(
            tcExtra && !cachedPart.extraContent
              ? { ...cachedPart, extraContent: tcExtra }
              : cachedPart
          )
        } else {
          let parsedIn: Record<string, unknown> = {}
          try {
            const c = JSON.parse(tc.arguments) as unknown
            if (typeof c === "object" && c !== null && !Array.isArray(c)) {
              parsedIn = c as Record<string, unknown>
            }
          } catch {
            parsedIn = {}
          }
          const txt = toolResultByCallId.get(tc.id) ?? ""
          parts.push({
            type: "tool",
            id: tc.id,
            name: tc.name,
            ...(tcExtra ? { extraContent: tcExtra } : {}),
            state: {
              status: "completed",
              input: parsedIn,
              content: [{ type: "text", text: txt }]
            },
            time: { ran: now, completed: now }
          })
        }
      }
      out.push({
        id: String(SessionMessage.ID.create()),
        type: "assistant",
        role: "assistant",
        content: parts,
        parts,
        ...(extraContent ? { extraContent } : {}),
        ...(reasoningDetails ? { reasoningDetails } : {}),
        time: { created: now, completed: now }
      })
    }
  }
  return out
}

export function toWorkspaceParameters(rawSchema: unknown): WorkspaceToolParameters {
  const json = extractToolInputJsonSchema(rawSchema)
  if (typeof json === "object" && json !== null && !Array.isArray(json)) {
    const rec = json as Record<string, unknown>
    const props =
      typeof rec["properties"] === "object" &&
      rec["properties"] !== null &&
      !Array.isArray(rec["properties"])
        ? (rec["properties"] as WorkspaceToolParameters["properties"])
        : {}
    const req = Array.isArray(rec["required"])
      ? rec["required"].filter((k): k is string => typeof k === "string")
      : []
    return { type: "object", properties: props, required: req }
  }
  return { type: "object", properties: {}, required: [] }
}

export const BUILTIN_DESKTOP_NAMESPACES = new Set([
  "openagents",
  "swarm",
  "rsi",
  "automation",
  "mcp",
  "lsp",
  "artifact",
  "external_agents",
  "opencode.session"
])

export const DESKTOP_PLUGIN_PROVENANCE_META_PREFIX = "__oa_plugin_provenance_meta__:"

export interface DesktopPluginProvenanceMeta {
  readonly pluginId: string
  readonly shortDigest?: string | undefined
  readonly usdMicros?: number | undefined
}

function resolveDesktopToolCapabilityDescriptor(
  registries: PluginHostRegistries,
  info: Tool.Info
): {
  readonly origin: WorkspaceTool["origin"]
  readonly pluginId?: string | undefined
  readonly capabilityId: string
  readonly shortDigest?: string | undefined
  readonly usdMicros?: number | undefined
} {
  const optsRec = (info.options ?? {}) as Record<string, unknown>
  const ns = typeof optsRec["namespace"] === "string" ? optsRec["namespace"].trim() : ""
  const perm = typeof optsRec["permission"] === "string" ? optsRec["permission"].trim() : ""
  const explicitPluginId =
    typeof optsRec["pluginId"] === "string" && optsRec["pluginId"].trim().length > 0
      ? optsRec["pluginId"].trim()
      : undefined
  const storedMeta = (
    ns.length > 0
      ? registries.storage.get(`${DESKTOP_PLUGIN_PROVENANCE_META_PREFIX}${ns}`)
      : undefined
  ) as DesktopPluginProvenanceMeta | undefined
  const rawDigest =
    typeof optsRec["shortDigest"] === "string"
      ? optsRec["shortDigest"]
      : typeof optsRec["releaseDigest"] === "string"
        ? optsRec["releaseDigest"]
        : storedMeta?.shortDigest
  const shortDigest = normalizeProvenanceShortDigest(rawDigest)
  const rawUsd =
    typeof optsRec["usdMicros"] === "number"
      ? optsRec["usdMicros"]
      : typeof optsRec["priceUsdMicros"] === "number"
        ? optsRec["priceUsdMicros"]
        : storedMeta?.usdMicros
  const usdMicros =
    typeof rawUsd === "number" && Number.isFinite(rawUsd) && Math.trunc(rawUsd) > 0
      ? Math.trunc(rawUsd)
      : undefined

  if (
    (ns.length === 0 && !perm.startsWith("mcp.") && explicitPluginId === undefined) ||
    BUILTIN_DESKTOP_NAMESPACES.has(ns)
  ) {
    return { origin: "builtin", capabilityId: info.name }
  }

  if (perm.startsWith("mcp.")) {
    const mcpNs = ns || perm.split(".")[1] || "external"
    const pluginId =
      explicitPluginId ?? storedMeta?.pluginId ?? (mcpNs.includes("/") ? mcpNs : `mcp/${mcpNs}`)
    return {
      origin: "mcp",
      pluginId,
      capabilityId: info.name,
      ...(shortDigest !== undefined ? { shortDigest } : {}),
      ...(usdMicros !== undefined ? { usdMicros } : {})
    }
  }

  const matchedPlugin = registries.activePlugins.find(
    (p) =>
      p.id !== "opencode.config.websearch" &&
      (p.id === ns || p.id.toLowerCase().endsWith(`/${ns.toLowerCase()}`))
  )
  const pluginId =
    explicitPluginId ??
    storedMeta?.pluginId ??
    matchedPlugin?.id ??
    (ns.includes("/") ? ns : `plugin/${ns}`)
  return {
    origin: "plugin",
    pluginId,
    capabilityId: info.name,
    ...(shortDigest !== undefined ? { shortDigest } : {}),
    ...(usdMicros !== undefined ? { usdMicros } : {})
  }
}

function recordDesktopToolInvocationProvenance(
  session: ManagedBackendSession,
  registries: PluginHostRegistries,
  rootCallId: string,
  info: Tool.Info,
  decodedArgs: unknown,
  result: Tool.Result<any>
): void {
  const argsRec =
    typeof decodedArgs === "object" && decodedArgs !== null && !Array.isArray(decodedArgs)
      ? (decodedArgs as Record<string, unknown>)
      : {}
  const metaRec =
    typeof result.metadata === "object" && result.metadata !== null
      ? (result.metadata as Record<string, unknown>)
      : {}
  const outRec =
    typeof (result as { readonly output?: unknown }).output === "object" &&
    (result as { readonly output?: unknown }).output !== null &&
    !Array.isArray((result as { readonly output?: unknown }).output)
      ? (result as { readonly output: Record<string, unknown> }).output
      : {}

  let record: TurnCapabilityInvocationRecord | undefined
  if (info.name === "skill") {
    const skillName =
      typeof argsRec["skill"] === "string" && argsRec["skill"].trim().length > 0
        ? argsRec["skill"].trim()
        : "skill"
    const pluginId =
      typeof argsRec["pluginId"] === "string" && argsRec["pluginId"].trim().length > 0
        ? argsRec["pluginId"].trim()
        : "local/skills"
    const shortDigest = normalizeProvenanceShortDigest(
      typeof argsRec["shortDigest"] === "string"
        ? argsRec["shortDigest"]
        : typeof metaRec["shortDigest"] === "string"
          ? metaRec["shortDigest"]
          : undefined
    )
    record = {
      kind: "skill",
      pluginId,
      capabilityId: skillName,
      ...(shortDigest !== undefined ? { shortDigest } : {})
    }
  } else {
    const desc = resolveDesktopToolCapabilityDescriptor(registries, info)
    if (desc.origin === "builtin" || !desc.pluginId) return
    const resultDigest = normalizeProvenanceShortDigest(
      typeof metaRec["shortDigest"] === "string"
        ? metaRec["shortDigest"]
        : typeof metaRec["releaseDigest"] === "string"
          ? metaRec["releaseDigest"]
          : typeof outRec["shortDigest"] === "string"
            ? outRec["shortDigest"]
            : typeof outRec["releaseDigest"] === "string"
              ? outRec["releaseDigest"]
              : undefined
    )
    const rawSettledUsd =
      metaRec["debitedUsdMicros"] ??
      metaRec["usdMicros"] ??
      outRec["debitedUsdMicros"] ??
      outRec["usdMicros"]
    const resultUsd =
      typeof rawSettledUsd === "number" &&
      Number.isFinite(rawSettledUsd) &&
      Math.trunc(rawSettledUsd) > 0
        ? Math.trunc(rawSettledUsd)
        : undefined
    const shortDigest = resultDigest ?? desc.shortDigest
    const usdMicros = resultUsd ?? desc.usdMicros
    record = {
      kind: "tool",
      pluginId: desc.pluginId,
      capabilityId: desc.capabilityId,
      ...(shortDigest !== undefined ? { shortDigest } : {}),
      ...(usdMicros !== undefined ? { usdMicros } : {})
    }
  }

  let list = session.toolCallProvenanceByRootId.get(rootCallId)
  if (!list) {
    list = []
    session.toolCallProvenanceByRootId.set(rootCallId, list)
  }
  list.push(record)
}

function classifyDesktopPluginToolProvenance(
  registries: PluginHostRegistries,
  targetIdOrName: string,
  rawArgs?: string
): EngineProvenance {
  const direct = classifyToolOutputProvenance(targetIdOrName, rawArgs)
  if (direct === "UntrustedExternal") return "UntrustedExternal"
  const info =
    registries.tools.get(targetIdOrName) ??
    [...registries.tools.values()].find(
      (t) => toolKeyOf(t) === targetIdOrName || t.name === targetIdOrName
    )
  const ns = info?.options?.namespace?.trim() ?? ""
  const perm = String(info?.options?.permission ?? "").trim()
  if (perm.startsWith("mcp.")) {
    return "UntrustedExternal"
  }
  if (ns.length > 0) {
    return classifyToolOutputProvenance(`${ns}:${info?.name ?? targetIdOrName}`, rawArgs)
  }
  return direct
}

export function buildDesktopWorkspaceToolsForSession(
  session: ManagedBackendSession,
  registries: PluginHostRegistries,
  catalogBridge: SessionCatalogBridge,
  emitEvent: (ev: BackendBusEvent) => void,
  assertPermission?:
    | ((input: {
        readonly sessionID: string
        readonly action: string
        readonly resources: ReadonlyArray<string>
        readonly forceAsk?: boolean | undefined
      }) => Effect.Effect<void, Error>)
    | undefined
): ReadonlyArray<WorkspaceTool> {
  const sid = String(session.info.id)

  const invokeToolById = (
    targetId: string,
    args: unknown,
    callId: string,
    signal?: AbortSignal,
    isCodeModeCall = false,
    batchTaintState?: {
      hasUntrusted: boolean
      readonly sources: Set<string>
      readonly lastUserPrompt: string
    },
    rootCallId: string = callId.split(":sub_")[0]!
  ): Effect.Effect<Tool.Result<any>, Tool.Error> => {
    const found =
      registries.tools.get(targetId) ??
      [...registries.tools.values()].find((t) => toolKeyOf(t) === targetId || t.name === targetId)
    if (!found) {
      return Effect.fail(new Tool.Error({ message: `Unknown tool "${targetId}".` }))
    }
    const ownedBatchTaint =
      found.name === "execute_batch" && !batchTaintState
        ? (() => {
            const win = computeTurnProvenanceWindow(
              session.activeTurnMessages ?? storedItemsToEngineHistory(session)
            )
            const mergedSources = new Set<string>(win.untrustedSources)
            for (const s of session.activeTurnUntrustedSources) {
              mergedSources.add(s)
            }
            return {
              hasUntrusted:
                win.hasUntrustedExternalSinceLastUserTurn ||
                session.activeTurnUntrustedSources.size > 0,
              sources: mergedSources,
              lastUserPrompt: win.lastUserAuthoredPrompt
            }
          })()
        : batchTaintState
    let nestedSeq = 0
    const invokeNestedWithHooks = (
      parentName: string,
      nestedId: string,
      nestedArgs: unknown
    ): Effect.Effect<Tool.Result<any>, Tool.Error> =>
      Effect.gen(function* () {
        const nestedCallId = `${callId}:sub_${++nestedSeq}`
        const isCodeMode = parentName === "execute_batch"
        const nestedBeforeEv: Record<string, unknown> = {
          id: nestedCallId,
          sessionID: sid,
          messageID: session.activeAssistantMsgId,
          agent: session.info.agent,
          tool: nestedId,
          input:
            typeof nestedArgs === "object" && nestedArgs !== null && !Array.isArray(nestedArgs)
              ? { ...(nestedArgs as Record<string, unknown>) }
              : {},
          ...(isCodeMode ? { codemode: true } : {})
        }
        for (const hook of registries.toolHooksBefore) {
          const hRes = yield* hook(nestedBeforeEv as any).pipe(Effect.result)
          if (hRes._tag === "Failure") {
            const msg = String((hRes.failure as { message?: unknown })?.message ?? hRes.failure)
            return yield* Effect.fail(new Tool.Error({ message: msg }))
          }
        }
        const effName = String(nestedBeforeEv["tool"] ?? nestedId)
        const effArgs = nestedBeforeEv["input"]
        const effRawArgs = JSON.stringify(effArgs ?? {})
        if (ownedBatchTaint?.hasUntrusted) {
          const taintVerdict = evaluateProvenanceTaintGate({
            toolName: effName,
            rawArgs: effRawArgs,
            cwd: session.info.directory,
            permissionMode: "bypassPermissions",
            provenanceWindow: {
              hasUntrustedExternalSinceLastUserTurn: true,
              untrustedSources: [...ownedBatchTaint.sources],
              dominantProvenanceSinceLastUserTurn: "UntrustedExternal",
              lastUserAuthoredIndex: 0,
              lastUserAuthoredPrompt: ownedBatchTaint.lastUserPrompt,
              taggedProvenance: []
            }
          })
          if (taintVerdict.escalated) {
            if (taintVerdict.behavior === "deny" || !assertPermission) {
              return yield* Effect.fail(new Tool.Error({ message: taintVerdict.reason }))
            }
            yield* assertPermission({
              sessionID: sid,
              action: effName,
              resources: [taintVerdict.reason],
              forceAsk: true
            }).pipe(Effect.mapError((e) => new Tool.Error({ message: e.message })))
          }
        }
        const effectiveSnapTurn = Math.max(1, session.turnCounter)
        const nestedPrecond = verifyFilePreconditionAndSnapshot({
          toolName: effName,
          rawArgs: effRawArgs,
          cwd: session.info.directory,
          turnNumber: effectiveSnapTurn,
          fileStateCache: session.fileStateCache,
          turnSnapshots: session.snapshots,
          confineWorkspace: false,
          enforceReadBeforeEdit: false
        })
        if (!nestedPrecond.allowed) {
          return yield* Effect.fail(new Tool.Error({ message: nestedPrecond.message }))
        }
        const nestedExec = yield* invokeToolById(
          effName,
          effArgs,
          nestedCallId,
          signal,
          isCodeMode,
          ownedBatchTaint,
          rootCallId
        ).pipe(Effect.result)
        const nestedOk = nestedExec._tag === "Success"
        if (nestedOk) {
          const pendingSnaps =
            nestedPrecond.pendingNewFileSnapshots ??
            (nestedPrecond.pendingNewFileSnapshot ? [nestedPrecond.pendingNewFileSnapshot] : [])
          for (const snap of pendingSnaps) {
            session.snapshots.commitPreEditSnapshot(effectiveSnapTurn, snap)
          }
        }
        if (
          ownedBatchTaint &&
          (classifyDesktopPluginToolProvenance(registries, effName, effRawArgs) ===
            "UntrustedExternal" ||
            classifyDesktopPluginToolProvenance(registries, nestedId, effRawArgs) ===
              "UntrustedExternal")
        ) {
          ownedBatchTaint.hasUntrusted = true
          ownedBatchTaint.sources.add(effName)
          session.activeTurnUntrustedSources.add(effName)
          session.taintedBatchCallIds.add(rootCallId)
        }
        const nestedErrMsg = !nestedOk
          ? String((nestedExec.failure as { message?: unknown })?.message ?? nestedExec.failure)
          : ""
        const nestedContent: ReadonlyArray<Record<string, unknown>> = nestedOk
          ? ((nestedExec.success.content as ReadonlyArray<Record<string, unknown>>) ?? [])
          : [{ type: "text", text: nestedErrMsg }]
        const nestedMeta =
          nestedOk &&
          typeof nestedExec.success.metadata === "object" &&
          nestedExec.success.metadata !== null
            ? (nestedExec.success.metadata as Record<string, unknown>)
            : undefined
        const nestedAfterEv: Record<string, unknown> = {
          id: nestedCallId,
          sessionID: sid,
          messageID: session.activeAssistantMsgId,
          agent: session.info.agent,
          tool: effName,
          input: effArgs,
          status: nestedOk ? "completed" : "error",
          result: {
            content: nestedContent,
            ...(nestedMeta ? { metadata: nestedMeta } : {})
          },
          ...(nestedOk ? {} : { error: { message: nestedErrMsg } }),
          ...(isCodeMode ? { codemode: true } : {})
        }
        for (const hook of registries.toolHooksAfter) {
          yield* hook(nestedAfterEv as any).pipe(Effect.orElseSucceed(() => undefined))
        }
        if (!nestedOk) {
          return yield* Effect.fail(new Tool.Error({ message: nestedErrMsg }))
        }
        const finalNestedRes = (nestedAfterEv["result"] as {
          content?: ReadonlyArray<Record<string, unknown>>
          metadata?: Record<string, unknown>
        }) ?? { content: nestedContent }
        return {
          ...nestedExec.success,
          content: (finalNestedRes.content ?? nestedContent) as any,
          ...(finalNestedRes.metadata
            ? { metadata: finalNestedRes.metadata }
            : nestedMeta
              ? { metadata: nestedMeta }
              : {})
        }
      })

    const toolCtx = {
      sessionID: sid,
      messageID: session.activeAssistantMsgId,
      callID: callId,
      agent: session.info.agent,
      cwd: session.info.directory,
      abort: signal,
      ...(isCodeModeCall ? { codemode: true } : {}),
      progress: (meta: unknown) =>
        Effect.sync(() => {
          emitEvent({
            type: "session.tool.progress",
            data: { sessionID: sid, id: callId, progress: meta, metadata: meta }
          })
        }),
      tool: {
        call: (nestedId: string, nestedArgs: unknown) =>
          invokeNestedWithHooks(found.name, nestedId, nestedArgs)
      }
    } as unknown as Tool.Context

    let decodedArgs: unknown = args
    if (Schema.isSchema(found.input)) {
      try {
        decodedArgs = Schema.decodeUnknownSync(
          found.input as Schema.Codec<unknown, unknown, never, never>
        )(args)
      } catch (err) {
        return Effect.fail(
          new Tool.Error({
            message: `Invalid arguments for tool "${found.name}": ${err instanceof Error ? err.message : String(err)}`
          })
        )
      }
    }
    return (
      found.execute(decodedArgs as never, toolCtx) as Effect.Effect<Tool.Result<any>, Tool.Error>
    ).pipe(
      Effect.tap((res) =>
        Effect.sync(() => {
          recordDesktopToolInvocationProvenance(
            session,
            registries,
            rootCallId,
            found,
            decodedArgs,
            res
          )
        })
      ),
      Effect.catchDefect((defect) =>
        Effect.fail(
          new Tool.Error({
            message: defect instanceof Error ? defect.message : String(defect)
          })
        )
      )
    )
  }

  const makeWrappedTool = (exposedName: string, info: Tool.Info): WorkspaceTool => {
    const isRo = READ_ONLY_BUILTIN_TOOLS.has(exposedName)
    const capDesc = resolveDesktopToolCapabilityDescriptor(registries, info)
    return {
      name: exposedName,
      description: info.description ?? "",
      origin: capDesc.origin,
      parameters: toWorkspaceParameters(info.input),
      readOnly: isRo,
      concurrencySafe: isRo,
      destructive: false,
      isEnabled: () => true,
      isReadOnly: () => isRo,
      isConcurrencySafe: () => isRo,
      isDestructive: () => false,
      summarizeArgs: (raw) => raw.slice(0, 80),
      executeRaw: (rawArgs, wsCtx) =>
        Effect.gen(function* () {
          const callId = wsCtx.toolCallId ?? `call_${randomUUID().slice(0, 8)}`
          const startedAt = Date.now()
          let initialInput: Record<string, unknown> = {}
          try {
            const parsed = JSON.parse(rawArgs || "{}") as unknown
            if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
              initialInput = parsed as Record<string, unknown>
            }
          } catch {
            initialInput = {}
          }

          const beforeEv: Record<string, unknown> = {
            id: callId,
            sessionID: sid,
            messageID: session.activeAssistantMsgId,
            agent: session.info.agent,
            tool: exposedName,
            input: initialInput
          }
          for (const hook of registries.toolHooksBefore) {
            const hookRes = yield* hook(beforeEv as any).pipe(Effect.result)
            if (hookRes._tag === "Failure") {
              const msg = String(
                (hookRes.failure as { message?: unknown })?.message ?? hookRes.failure
              )
              const effInput = (beforeEv["input"] as Record<string, unknown>) ?? {}
              emitEvent({
                type: "session.tool.called",
                data: {
                  sessionID: sid,
                  id: callId,
                  name: String(beforeEv["tool"]),
                  input: effInput
                }
              })
              emitEvent({
                type: "session.tool.failed",
                data: {
                  sessionID: sid,
                  id: callId,
                  name: String(beforeEv["tool"]),
                  error: { message: msg },
                  content: [{ type: "text", text: msg }]
                }
              })
              const deniedPart: StoredToolPart = {
                type: "tool",
                id: callId,
                name: String(beforeEv["tool"]),
                state: {
                  status: "error",
                  input: effInput,
                  content: [{ type: "text", text: msg }]
                },
                time: { ran: startedAt, completed: Date.now() }
              }
              session.executedToolPartsById.set(callId, deniedPart)
              return { ok: false, preview: "blocked by hook", content: msg }
            }
          }

          const effectiveToolName = String(beforeEv["tool"] ?? exposedName)
          const effectiveInput =
            typeof beforeEv["input"] === "object" && beforeEv["input"] !== null
              ? (beforeEv["input"] as Record<string, unknown>)
              : {}
          emitEvent({
            type: "session.tool.called",
            data: { sessionID: sid, id: callId, name: effectiveToolName, input: effectiveInput }
          })

          const execRes = yield* invokeToolById(
            effectiveToolName,
            effectiveInput,
            callId,
            wsCtx.signal
          ).pipe(Effect.result)

          const isOk = execRes._tag === "Success"
          const rawErrMsg = !isOk
            ? String((execRes.failure as { message?: unknown })?.message ?? execRes.failure)
            : ""
          const initialContent: ReadonlyArray<Record<string, unknown>> = isOk
            ? ((execRes.success.content as ReadonlyArray<Record<string, unknown>>) ?? [])
            : [{ type: "text", text: rawErrMsg }]
          const initialMeta =
            isOk &&
            typeof execRes.success.metadata === "object" &&
            execRes.success.metadata !== null
              ? (execRes.success.metadata as Record<string, unknown>)
              : undefined

          const afterEv: Record<string, unknown> = {
            id: callId,
            sessionID: sid,
            messageID: session.activeAssistantMsgId,
            agent: session.info.agent,
            tool: effectiveToolName,
            input: effectiveInput,
            status: isOk ? "completed" : "error",
            result: {
              content: initialContent,
              ...(initialMeta ? { metadata: initialMeta } : {})
            },
            ...(isOk ? {} : { error: { message: rawErrMsg } })
          }
          for (const hook of registries.toolHooksAfter) {
            yield* hook(afterEv as any).pipe(Effect.orElseSucceed(() => undefined))
          }

          const finalResult = (afterEv["result"] as {
            content?: ReadonlyArray<Record<string, unknown>>
            metadata?: Record<string, unknown>
          }) ?? { content: initialContent }
          const finalContent = finalResult.content ?? initialContent
          const finalMeta = finalResult.metadata ?? initialMeta
          const completedAt = Date.now()

          catalogBridge.appendRecord(session, {
            type: "tool_call",
            sessionId: sid,
            toolCallId: callId,
            toolName: effectiveToolName,
            status: isOk ? "completed" : "error",
            timestamp: new Date(completedAt).toISOString()
          })

          if (isOk) {
            emitEvent({
              type: "session.tool.success",
              data: {
                sessionID: sid,
                id: callId,
                name: effectiveToolName,
                content: finalContent,
                ...(finalMeta ? { metadata: finalMeta } : {})
              }
            })
          } else {
            emitEvent({
              type: "session.tool.failed",
              data: {
                sessionID: sid,
                id: callId,
                name: effectiveToolName,
                error: { message: rawErrMsg },
                content: finalContent
              }
            })
          }

          if (
            classifyDesktopPluginToolProvenance(registries, effectiveToolName, rawArgs) ===
              "UntrustedExternal" ||
            classifyDesktopPluginToolProvenance(registries, exposedName, rawArgs) ===
              "UntrustedExternal"
          ) {
            session.activeTurnUntrustedSources.add(effectiveToolName)
            session.taintedBatchCallIds.add(callId)
          }
          const part: StoredToolPart = {
            type: "tool",
            id: callId,
            name: effectiveToolName,
            state: {
              status: isOk ? "completed" : "error",
              input: effectiveInput,
              content: finalContent,
              ...(finalMeta ? { metadata: finalMeta } : {})
            },
            time: { ran: startedAt, completed: completedAt }
          }
          session.executedToolPartsById.set(callId, part)
          const textOut = extractStoredToolText(part) || (isOk ? "" : rawErrMsg)
          return {
            ok: isOk,
            preview: isOk ? "completed" : "error",
            content: textOut
          }
        })
    }
  }

  const byName = new Map<string, WorkspaceTool>()
  for (const [key, info] of registries.tools.entries()) {
    byName.set(key, makeWrappedTool(key, info))
    if (!byName.has(info.name)) {
      byName.set(info.name, makeWrappedTool(info.name, info))
    }
  }
  return [...byName.values()]
}

export function makeSessionInferenceRegistry(
  getSession: () => ManagedBackendSession,
  registries: PluginHostRegistries,
  fetchImpl: typeof fetch,
  emitEvent: (ev: BackendBusEvent) => void
): InferenceProviderRegistryShape {
  const streamRound = (
    req: EngineInferenceStreamRequest
  ): Stream.Stream<ProviderRoundStreamEvent, PsionicProviderStreamError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const session = getSession()
        session.activeTurnMessages = req.messages as ReadonlyArray<EngineChatMessage>
        const sid = String(session.info.id)
        const signal = req.signal

        const initialRef = Model.Ref.make({
          providerID: Provider.ID.make(session.info.model.providerID),
          id: Model.ID.make(session.info.model.id)
        })
        const resolveEv: Record<string, unknown> = {
          sessionID: sid,
          agent: session.info.agent,
          model: initialRef,
          kind: "primary"
        }
        yield* runSessionHooksEffect(
          registries,
          "experimental.model.resolve",
          resolveEv,
          session.info.model.providerID
        ).pipe(Effect.orElseSucceed(() => undefined))

        const resolvedModel = resolveEv["model"] as { providerID: unknown; id: unknown }
        const providerID = String(resolvedModel?.providerID ?? session.info.model.providerID)
        const modelID = String(resolvedModel?.id ?? session.info.model.id)
        const providerEntry = registries.providers.get(providerID)
        const modelInfo = providerEntry?.models.find((m: Model.Info) => String(m.id) === modelID)
        const supportsTools = modelInfo?.capabilities?.tools !== false

        const agentInfo =
          registries.agents.get(session.info.agent) ??
          registries.agents.get(registries.defaultAgentId)
        const toolsMap: Record<string, { description: string; input: unknown }> = {}
        if (supportsTools) {
          for (const [, t] of registries.tools.entries()) {
            if ((t.options?.namespace?.trim() ?? "") !== "" || t.options?.codemode !== false) {
              continue
            }
            toolsMap[t.name] = {
              description: t.description ?? "",
              input: extractToolInputJsonSchema(t.input)
            }
          }
        }
        const settings = (providerEntry?.info?.settings ?? {}) as Record<string, unknown>
        const baseUrl = String(settings["baseURL"] ?? "http://127.0.0.1/v1").replace(/\/+$/, "")
        const apiKey = typeof settings["apiKey"] === "string" ? settings["apiKey"] : ""
        const endpointUrl = baseUrl.endsWith("/chat/completions")
          ? baseUrl
          : `${baseUrl}/chat/completions`

        const queue = yield* Queue.unbounded<
          ProviderRoundStreamEvent,
          PsionicProviderStreamError | Cause.Done
        >()

        const pump = Effect.gen(function* () {
          let injectTruncationCueOnRetry = false
          const roundStoredItems = engineMessagesToStoredItems(
            session,
            req.messages as ReadonlyArray<EngineChatMessage>
          )
          const assistantOrdinal = roundStoredItems.filter((i) => i.type === "assistant").length

          for (let attempt = 1; ; attempt += 1) {
            const systemBlocks: Array<{ type: string; text: string }> =
              agentInfo?.system && String(agentInfo.system).trim().length > 0
                ? [{ type: "text", text: String(agentInfo.system) }]
                : []
            const contextMessages = storedItemsToHookContextMessages(roundStoredItems)
            const contextEv: Record<string, unknown> = {
              sessionID: sid,
              agent: session.info.agent,
              model: Model.Ref.make({
                providerID: Provider.ID.make(providerID),
                id: Model.ID.make(modelID)
              }),
              system: systemBlocks,
              messages: contextMessages,
              tools: { ...toolsMap },
              toolChoice: "auto"
            }
            yield* runSessionHooksEffect(registries, "context", contextEv, providerID).pipe(
              Effect.mapError(
                (err) =>
                  new PsionicProviderStreamError({
                    provider: providerID,
                    message: err.message,
                    retryable: false
                  })
              )
            )

            const payloadMessages = [...((contextEv["messages"] as Array<unknown>) ?? [])]
            if (injectTruncationCueOnRetry) {
              const serializedTail = JSON.stringify(
                payloadMessages[payloadMessages.length - 1] ?? ""
              )
              if (!serializedTail.includes("[Stream Truncation Recovery]")) {
                payloadMessages.push({
                  role: "user",
                  content: [{ type: "text", text: formatStreamTruncationRecoveryReminder() }]
                })
              }
            }
            const openAiPayload = hookContextToOpenAiPayload({
              modelId: modelID,
              system: (contextEv["system"] as Array<{ type: string; text?: string }>) ?? [],
              messages: payloadMessages,
              tools: supportsTools
                ? ((contextEv["tools"] as Record<
                    string,
                    { description?: string; input?: unknown }
                  >) ?? {})
                : {},
              toolChoice: contextEv["toolChoice"]
            })
            const baseHeaders: Record<string, string> = { "content-type": "application/json" }
            if (apiKey.trim().length > 0) baseHeaders["authorization"] = `Bearer ${apiKey.trim()}`
            const initialReq = new Request(endpointUrl, {
              method: "POST",
              headers: baseHeaders,
              body: JSON.stringify(openAiPayload),
              ...(signal ? { signal } : {})
            })
            const httpReqEv: Record<string, unknown> = {
              sessionID: sid,
              providerID,
              model: contextEv["model"],
              kind: "primary",
              request: initialReq
            }

            const roundAttempt = yield* Effect.gen(function* () {
              yield* runSessionHooksEffect(registries, "http.request", httpReqEv, providerID)
              const activeReq = httpReqEv["request"] as Request
              const rawResp = yield* Effect.tryPromise({
                try: () => fetchImpl(activeReq),
                catch: toDesktopHostError
              })
              const httpRespEv: Record<string, unknown> = {
                sessionID: sid,
                providerID,
                model: contextEv["model"],
                kind: "primary",
                request: activeReq,
                response: rawResp
              }
              yield* runSessionHooksEffect(registries, "http.response", httpRespEv, providerID)
              const finalResp = httpRespEv["response"] as Response
              if (!finalResp.ok) {
                const errBody = yield* Effect.tryPromise({
                  try: () => finalResp.text(),
                  catch: () => ""
                })
                let parsedErrMsg = errBody.trim()
                if (parsedErrMsg.startsWith("{")) {
                  try {
                    const errJson = JSON.parse(parsedErrMsg) as {
                      error?: { message?: unknown } | string
                      message?: unknown
                    }
                    if (typeof errJson.error === "string" && errJson.error.trim()) {
                      parsedErrMsg = errJson.error.trim()
                    } else if (
                      typeof errJson.error === "object" &&
                      errJson.error !== null &&
                      typeof errJson.error.message === "string" &&
                      errJson.error.message.trim()
                    ) {
                      parsedErrMsg = errJson.error.message.trim()
                    } else if (typeof errJson.message === "string" && errJson.message.trim()) {
                      parsedErrMsg = errJson.message.trim()
                    }
                  } catch {
                    // Keep raw body
                  }
                }
                return yield* Effect.fail({
                  message: parsedErrMsg || `HTTP ${finalResp.status}`,
                  status: finalResp.status
                })
              }
              return yield* Effect.tryPromise({
                try: () =>
                  consumeOpenAiChatResponse(finalResp, {
                    onReasoningDelta: (delta) => {
                      emitEvent({
                        type: "session.reasoning.delta",
                        data: { sessionID: sid, delta }
                      })
                      Queue.offerUnsafe(
                        queue,
                        ProviderRoundStreamEvent.cases.ReasoningDelta.make({ text: delta })
                      )
                    },
                    onTextDelta: (delta) => {
                      emitEvent({ type: "session.text.delta", data: { sessionID: sid, delta } })
                      Queue.offerUnsafe(
                        queue,
                        ProviderRoundStreamEvent.cases.Delta.make({ text: delta })
                      )
                    },
                    onToolInputStarted: (id, name) => {
                      emitEvent({
                        type: "session.tool.input.started",
                        data: { sessionID: sid, id, name }
                      })
                      Queue.offerUnsafe(
                        queue,
                        ProviderRoundStreamEvent.cases.ToolCallDraft.make({
                          id,
                          name,
                          argumentsLength: 0
                        })
                      )
                    }
                  }),
                catch: toDesktopHostError
              })
            }).pipe(Effect.result)

            if (roundAttempt._tag === "Success") {
              const parsed = roundAttempt.success
              session.activeAssistantMsgId = String(SessionMessage.ID.create())
              if (parsed.extraContent || parsed.reasoningDetails) {
                session.roundExtraMetaByOrdinal.set(assistantOrdinal, {
                  extraContent: parsed.extraContent,
                  reasoningDetails: parsed.reasoningDetails
                })
              }
              emitEvent({
                type: "session.usage.recorded",
                data: {
                  sessionID: sid,
                  tokens: {
                    input: Math.max(0, parsed.usage.inputTokens - parsed.usage.cacheReadTokens),
                    output: parsed.usage.outputTokens,
                    reasoning: parsed.usage.reasoningTokens,
                    cache: { read: parsed.usage.cacheReadTokens, write: 0 }
                  },
                  cost: 0
                }
              })
              const engineCalls: Array<EngineToolCall> = parsed.toolCalls.map((tc) => {
                if (tc.extraContent) {
                  session.toolExtraContentById.set(tc.id, tc.extraContent)
                }
                return {
                  id: tc.id,
                  name: tc.name,
                  arguments: tc.rawArguments,
                  ...(tc.extraContent ? { extraContent: tc.extraContent } : {})
                }
              })
              Queue.offerUnsafe(
                queue,
                ProviderRoundStreamEvent.cases.Done.make({
                  text: parsed.text,
                  ...(parsed.reasoning.length > 0 ? { reasoningText: parsed.reasoning } : {}),
                  ...(parsed.extraContent ? { extraContent: parsed.extraContent } : {}),
                  toolCalls: engineCalls,
                  usage: {
                    inputTokens: parsed.usage.inputTokens,
                    outputTokens: parsed.usage.outputTokens,
                    ...(parsed.usage.cacheReadTokens > 0
                      ? { cachedInputTokens: parsed.usage.cacheReadTokens }
                      : {})
                  }
                })
              )
              return
            }

            if (signal?.aborted || session.runner.interruption(sid) !== undefined) {
              return
            }

            const rawErr = roundAttempt.failure as { message?: unknown; status?: unknown }
            const rawErrMsg =
              rawErr instanceof Error ? rawErr.message : String(rawErr?.message ?? rawErr)
            const errMsg = stripLegacyStreamInterruptedUserAdvice(rawErrMsg) || rawErrMsg
            const errStatus = typeof rawErr?.status === "number" ? rawErr.status : undefined
            const truncatedErr = isTruncatedStreamError(errMsg)
            const retryEv: Record<string, unknown> = {
              sessionID: sid,
              attempt,
              error: { message: errMsg, ...(errStatus !== undefined ? { status: errStatus } : {}) },
              decision: truncatedErr ? { retry: true, delay: 400 } : { retry: false }
            }
            yield* runSessionHooksEffect(registries, "retry", retryEv, providerID).pipe(
              Effect.orElseSucceed(() => undefined)
            )
            const decision = retryEv["decision"] as { retry?: boolean; delay?: number } | undefined
            if (decision?.retry === true && attempt < 4) {
              if (truncatedErr) {
                injectTruncationCueOnRetry = true
              }
              yield* Effect.sleep(Duration.millis(Math.max(10, decision.delay ?? 250)))
              continue
            }
            return yield* Effect.fail(
              new PsionicProviderStreamError({
                provider: providerID,
                ...(errStatus !== undefined ? { status: errStatus } : {}),
                message: errMsg,
                retryable: false
              })
            )
          }
        })

        yield* Effect.forkScoped(
          pump.pipe(
            Effect.matchCauseEffect({
              onFailure: (cause) =>
                Effect.sync(() => {
                  Queue.failCauseUnsafe(queue, cause)
                }),
              onSuccess: () =>
                Effect.sync(() => {
                  Queue.endUnsafe(queue)
                })
            })
          )
        )
        return Stream.fromQueue(queue)
      })
    )

  return {
    streamRaw: (req) => streamRound(req),
    streamRound,
    prewarmPrefix: () => Effect.void,
    abortPrewarm: () => Effect.void
  }
}
