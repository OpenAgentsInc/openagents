/**
 * Normative ATIF v2.0 (`ATIF-v2.0`) data model, canonical action catalog helpers,
 * cross-provider inclusive token normalizer, and `modified_fields` redaction/truncation
 * primitives (Harbor RFC 0004 / `atif.harborframework.com/spec/v2.0`).
 *
 * Strictly browser + Node safe (zero `node:*` imports).
 */
import { sha256Hex, utf8ByteLength } from "./sha256.ts"

export const ATIF_V2_SCHEMA_VERSION = "ATIF-v2.0" as const
export const DEFAULT_ATIF_INLINE_MAX_BYTES = 16 * 1024 // 16 KiB normative inline preview threshold

export const ATIF_EXT_HARBOR_V1 = "com.harborframework.v1" as const
export const ATIF_EXT_OPENAGENTS_TRACE = "com.openagents.trace" as const
export const ATIF_EXT_PSIONIC_CODE = "com.openagents.psionic-code" as const
export const ATIF_EXT_SYSTEMONE = "com.openagents.systemone" as const
export const ATIF_EXT_TBENCH = "com.openagents.tbench" as const

export type AtifTimestamp = string
export type Sha256Urn = `urn:sha256:${string}`
export type ArdUrn = `urn:air:${string}` | string
export type AtifModality = "text" | "image" | "audio" | "video" | "document" | string
export type AtifExtensions = Record<string, Record<string, unknown>>
export type AtifDocumentType = "events" | "trajectories"
export type AtifRecordType = "meta" | "event" | "session" | "trajectory" | "step" | "extension"

export type AtifTrajectoryLineageReason =
  | "subagent"
  | "fork"
  | "rewind"
  | "retry"
  | "candidate"
  | "compaction"
  | "continuation"
  | "other"
  | string

export type AtifActionExecutor = "client" | "environment" | "provider" | "external"

export type AtifOutputContentPartType =
  | "text"
  | "reasoning"
  | "data"
  | "image"
  | "audio"
  | "video"
  | "document"

export type AtifContentPartType = AtifOutputContentPartType | "action"

export interface AtifPrincipal {
  readonly identifier?: string | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifErrorInfo {
  readonly code?: string | undefined
  readonly message?: string | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifBlobReference {
  readonly digest?: Sha256Urn | undefined
  readonly uri?: string | undefined
  readonly media_type: string
  readonly size_bytes?: number | undefined
  readonly filename?: string | undefined
}

export interface AtifMediaSource extends AtifBlobReference {
  readonly duration_sec?: number | undefined
}

export interface AtifTruncationInfo {
  readonly original_bytes?: number | undefined
  readonly strategy?: "head" | "tail" | "head_tail" | string | undefined
  readonly blob?: AtifBlobReference | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifRedactionInfo {
  readonly strategy?: "omitted" | "masked" | "hashed" | string | undefined
  readonly reason?: "pii" | "secret" | "policy" | "other" | string | undefined
  readonly code?: string | undefined
  readonly count?: number | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifFieldModification {
  readonly truncation?: AtifTruncationInfo | undefined
  readonly redactions?: ReadonlyArray<AtifRedactionInfo> | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifReasoningContent {
  readonly text?: string | undefined
  readonly summarized?: boolean | undefined
  readonly signature?: string | undefined
}

export interface AtifContentPart {
  readonly type?: AtifContentPartType | undefined
  readonly text?: string | undefined
  readonly reasoning?: AtifReasoningContent | undefined
  readonly data?: Record<string, unknown> | undefined
  readonly source?: AtifMediaSource | undefined
  readonly action_id?: string | undefined
  readonly modified_fields?: Record<string, AtifFieldModification> | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifOutputContentPart extends Omit<AtifContentPart, "type" | "action_id"> {
  readonly type?: AtifOutputContentPartType | undefined
}

export interface AtifCitation {
  readonly uri?: string | undefined
  readonly title?: string | undefined
  readonly cited_text?: string | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifCompactionInfo {
  readonly trigger?: "limit" | "manual" | "agent" | "subagent_handoff" | "pruning" | "injection" | string | undefined
  readonly boundary?: "replace" | "truncate" | "append" | string | undefined
  readonly event_id_start?: string | undefined
  readonly event_id_end?: string | undefined
  readonly step_id_start?: number | undefined
  readonly step_id_end?: number | undefined
  readonly summary?: string | undefined
  readonly tokens_before?: number | undefined
  readonly tokens_after?: number | undefined
  readonly compaction_trajectory_id?: string | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifApprovalInfo {
  readonly decision: "approved" | "rejected" | "timeout"
  readonly authority: "user" | "agent" | "policy"
  readonly reason?: string | undefined
  readonly reviewer?: string | undefined
  readonly decision_time?: AtifTimestamp | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifCanonicalMcpProvenance {
  readonly server_name: string
  readonly server_identifier?: ArdUrn | undefined
  readonly tool_name: string
}

export interface AtifCanonicalShellCommand {
  readonly task_id?: string | undefined
  readonly cwd?: string | undefined
  readonly command?: string | undefined
  readonly exit_code?: number | undefined
  readonly timeout_sec?: number | undefined
}

export interface AtifCanonicalFileRead {
  readonly scope?: string | undefined
  readonly path?: string | undefined
  readonly line_start?: number | undefined
  readonly line_end?: number | undefined
  readonly digest?: Sha256Urn | undefined
}

export interface AtifCanonicalFileWrite {
  readonly scope?: string | undefined
  readonly path?: string | undefined
  readonly operation?: "create" | "edit" | "append" | undefined
  readonly diff?: string | undefined
  readonly lines_added?: number | undefined
  readonly lines_deleted?: number | undefined
  readonly before_digest?: Sha256Urn | undefined
  readonly after_digest?: Sha256Urn | undefined
}

export interface AtifCanonicalFileSearch {
  readonly scope?: string | undefined
  readonly query?: string | undefined
  readonly directory?: string | undefined
  readonly file_extensions?: ReadonlyArray<string> | undefined
}

export interface AtifCanonicalFileList {
  readonly scope?: string | undefined
  readonly directory?: string | undefined
  readonly glob_pattern?: string | undefined
  readonly recurse?: boolean | undefined
}

export interface AtifCanonicalFileDelete {
  readonly scope?: string | undefined
  readonly path?: string | undefined
  readonly recurse?: boolean | undefined
  readonly before_digest?: Sha256Urn | undefined
}

export interface AtifCanonicalSearch {
  readonly query?: string | undefined
  readonly source?: string | undefined
}

export interface AtifCanonicalWebFetch {
  readonly method?: string | undefined
  readonly url?: string | undefined
  readonly headers?: Record<string, string> | undefined
  readonly request_body?: string | undefined
  readonly response_status?: number | undefined
}

export interface AtifCanonicalSubagent {
  readonly trajectory_id?: string | undefined
  readonly uri?: string | undefined
  readonly agent_name?: string | undefined
  readonly agent_identifier?: ArdUrn | undefined
  readonly prompt?: string | undefined
  readonly usage?: AtifFinalMetrics | undefined
}

export interface AtifCanonicalTaskStatus {
  readonly task_id?: string | undefined
  readonly wait?: boolean | undefined
  readonly wait_timeout_sec?: number | undefined
}

export interface AtifCanonicalTaskList {
  readonly task_type?: string | undefined
  readonly include_completed?: boolean | undefined
}

export interface AtifCanonicalTaskStop {
  readonly task_id?: string | undefined
  readonly signal?: string | undefined
  readonly reason?: string | undefined
}

export interface AtifCanonicalSkillActivate {
  readonly skill_name?: string | undefined
  readonly skill_identifier?: ArdUrn | undefined
  readonly prompt?: string | undefined
}

export interface AtifCanonicalExtension {
  readonly namespace?: string | undefined
  readonly data?: Record<string, unknown> | undefined
}

export type AtifCanonicalActionType =
  | "multi"
  | "subagent"
  | "message_send"
  | "message_read"
  | "elicitation"
  | "timer"
  | "synthetic_context"
  | "task_status"
  | "task_list"
  | "task_stop"
  | "shell_command"
  | "shell_send_input"
  | "script_exec"
  | "file_read"
  | "file_write"
  | "file_search"
  | "file_list"
  | "file_move"
  | "file_delete"
  | "search"
  | "web_fetch"
  | "skill_activate"
  | "skill_reference"
  | "skill_script"
  | "generate_media"
  | "extension"
  | "resource_discovery"
  | "mcp_tool"

export const ATIF_CANONICAL_VARIANT_KEYS = [
  "multi",
  "subagent",
  "message_send",
  "message_read",
  "elicitation",
  "timer",
  "synthetic_context",
  "task_status",
  "task_list",
  "task_stop",
  "shell_command",
  "shell_send_input",
  "script_exec",
  "file_read",
  "file_write",
  "file_search",
  "file_list",
  "file_move",
  "file_delete",
  "search",
  "web_fetch",
  "skill_activate",
  "skill_reference",
  "skill_script",
  "generate_media",
  "extension",
  "resource_discovery"
] as const

export interface AtifCanonicalAction {
  readonly type?: AtifCanonicalActionType | undefined
  readonly reason?: string | undefined
  readonly mcp?: AtifCanonicalMcpProvenance | undefined
  readonly multi?: { readonly actions: ReadonlyArray<AtifCanonicalAction> } | undefined
  readonly subagent?: AtifCanonicalSubagent | undefined
  readonly message_send?: Record<string, unknown> | undefined
  readonly message_read?: Record<string, unknown> | undefined
  readonly elicitation?: Record<string, unknown> | undefined
  readonly timer?: Record<string, unknown> | undefined
  readonly synthetic_context?: Record<string, unknown> | undefined
  readonly task_status?: AtifCanonicalTaskStatus | undefined
  readonly task_list?: AtifCanonicalTaskList | undefined
  readonly task_stop?: AtifCanonicalTaskStop | undefined
  readonly shell_command?: AtifCanonicalShellCommand | undefined
  readonly shell_send_input?: Record<string, unknown> | undefined
  readonly script_exec?: Record<string, unknown> | undefined
  readonly file_read?: AtifCanonicalFileRead | undefined
  readonly file_write?: AtifCanonicalFileWrite | undefined
  readonly file_search?: AtifCanonicalFileSearch | undefined
  readonly file_list?: AtifCanonicalFileList | undefined
  readonly file_move?: Record<string, unknown> | undefined
  readonly file_delete?: AtifCanonicalFileDelete | undefined
  readonly search?: AtifCanonicalSearch | undefined
  readonly web_fetch?: AtifCanonicalWebFetch | undefined
  readonly skill_activate?: AtifCanonicalSkillActivate | undefined
  readonly skill_reference?: Record<string, unknown> | undefined
  readonly skill_script?: Record<string, unknown> | undefined
  readonly generate_media?: Record<string, unknown> | undefined
  readonly extension?: AtifCanonicalExtension | undefined
  readonly resource_discovery?: Record<string, unknown> | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifGranularTokenUsage {
  readonly model_name?: string | undefined
  readonly modality?: AtifModality | undefined
  readonly input_tokens?: number | undefined
  readonly output_tokens?: number | undefined
  readonly cache_read_tokens?: number | undefined
  readonly cache_write_tokens?: number | undefined
  readonly reasoning_tokens?: number | undefined
  readonly cost_usd?: number | undefined
}

export interface AtifStepMetrics {
  readonly input_tokens?: number | undefined
  readonly output_tokens?: number | undefined
  readonly cache_read_tokens?: number | undefined
  readonly cache_write_tokens?: number | undefined
  readonly reasoning_tokens?: number | undefined
  readonly cost_usd?: number | undefined
  readonly cost_source?: "reported" | "estimated" | string | undefined
  readonly retry_count?: number | undefined
  readonly time_to_first_token_ms?: number | undefined
  readonly duration_ms?: number | undefined
  readonly response_id?: string | undefined
  readonly prompt_token_ids?: ReadonlyArray<number> | undefined
  readonly completion_token_ids?: ReadonlyArray<number> | undefined
  readonly logprobs?: ReadonlyArray<number> | undefined
  readonly granular?: ReadonlyArray<AtifGranularTokenUsage> | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifFinalMetrics {
  readonly total_input_tokens?: number | undefined
  readonly total_output_tokens?: number | undefined
  readonly total_cache_read_tokens?: number | undefined
  readonly total_cache_write_tokens?: number | undefined
  readonly total_reasoning_tokens?: number | undefined
  readonly total_cost_usd?: number | undefined
  readonly cost_source?: "reported" | "estimated" | string | undefined
  readonly total_steps?: number | undefined
  readonly total_llm_calls?: number | undefined
  readonly total_duration_ms?: number | undefined
  readonly granular?: ReadonlyArray<AtifGranularTokenUsage> | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifModelMetadata {
  readonly name?: string | undefined
  readonly provider?: string | undefined
  readonly version?: string | undefined
  readonly reasoning_effort?: string | undefined
  readonly reasoning_budget?: number | undefined
  readonly context_window_tokens?: number | undefined
  readonly supported_modalities?: ReadonlyArray<AtifModality> | undefined
  readonly parameters?: Record<string, unknown> | undefined
  readonly identifier?: ArdUrn | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifToolDefinition {
  readonly name: string
  readonly title?: string | undefined
  readonly description?: string | undefined
  readonly input_schema?: Record<string, unknown> | undefined
  readonly output_schema?: Record<string, unknown> | undefined
  readonly annotations?: Record<string, unknown> | undefined
  readonly executor?: AtifActionExecutor | undefined
  readonly mcp_server?: string | undefined
  readonly identifier?: ArdUrn | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifSkillDefinition {
  readonly name: string
  readonly description?: string | undefined
  readonly version?: string | undefined
  readonly uri?: string | undefined
  readonly identifier?: ArdUrn | undefined
  readonly type?: string | undefined
  readonly source?: AtifBlobReference | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifMcpServerDefinition {
  readonly name: string
  readonly transport?: "stdio" | "sse" | "streamable_http" | "in_process" | string | undefined
  readonly uri?: string | undefined
  readonly command?: string | undefined
  readonly args?: ReadonlyArray<string> | undefined
  readonly version?: string | undefined
  readonly identifier?: ArdUrn | undefined
  readonly tools?: ReadonlyArray<string> | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifSubagentDefinition {
  readonly name: string
  readonly description?: string | undefined
  readonly model_name?: string | undefined
  readonly system_instructions?: string | undefined
  readonly allowed_tools?: ReadonlyArray<string> | undefined
  readonly identifier?: ArdUrn | undefined
  readonly modified_fields?: Record<string, AtifFieldModification> | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifAgentMetadata {
  readonly name?: string | undefined
  readonly version?: string | undefined
  readonly role?: string | undefined
  readonly identifier?: ArdUrn | undefined
  readonly model?: AtifModelMetadata | undefined
  readonly system_instructions?: string | undefined
  readonly skills?: ReadonlyArray<AtifSkillDefinition> | undefined
  readonly mcp_servers?: ReadonlyArray<AtifMcpServerDefinition> | undefined
  readonly subagents?: ReadonlyArray<AtifSubagentDefinition> | undefined
  readonly tools?: ReadonlyArray<AtifToolDefinition> | undefined
  readonly modified_fields?: Record<string, AtifFieldModification> | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifSandboxConfig {
  readonly type?: string | undefined
  readonly image?: string | undefined
  readonly network_restricted?: boolean | undefined
  readonly filesystem_restricted?: boolean | undefined
  readonly writable_roots?: ReadonlyArray<string> | undefined
  readonly approval_mode?: string | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifVcsInfo {
  readonly system?: "git" | "jj" | "hg" | "perforce" | "other" | string | undefined
  readonly repo_uri?: string | undefined
  readonly root_dir?: string | undefined
  readonly branch?: string | undefined
  readonly commit?: string | undefined
  readonly dirty?: boolean | undefined
  readonly diff?: AtifBlobReference | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifEnvironmentDefinition {
  readonly name?: string | undefined
  readonly os?: string | undefined
  readonly os_version?: string | undefined
  readonly arch?: string | undefined
  readonly cwd?: string | undefined
  readonly shell?: string | undefined
  readonly identifier?: ArdUrn | undefined
  readonly sandbox?: AtifSandboxConfig | undefined
  readonly vcs?: AtifVcsInfo | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifAction {
  readonly action_id: string
  readonly event_ids?: ReadonlyArray<string> | undefined
  readonly type?: "tool" | "system" | "user_interaction" | "policy" | "internal" | string | undefined
  readonly parent_action_id?: string | undefined
  readonly executor?: AtifActionExecutor | undefined
  readonly environment_name?: string | undefined
  readonly task_id?: string | undefined
  readonly task_detached?: boolean | undefined
  readonly errored?: boolean | undefined
  readonly error?: AtifErrorInfo | undefined
  readonly name?: string | undefined
  readonly uri?: ArdUrn | undefined
  readonly arguments?: Record<string, unknown> | undefined
  readonly approval?: AtifApprovalInfo | undefined
  readonly output?: ReadonlyArray<AtifOutputContentPart> | undefined
  readonly canonical?: AtifCanonicalAction | undefined
  readonly model?: AtifModelMetadata | undefined
  readonly metrics?: AtifStepMetrics | undefined
  readonly start_time?: AtifTimestamp | undefined
  readonly end_time?: AtifTimestamp | undefined
  readonly modified_fields?: Record<string, AtifFieldModification> | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifStep {
  readonly step_id?: number | undefined
  readonly event_ids?: ReadonlyArray<string> | undefined
  readonly original_trajectory_id?: string | undefined
  readonly original_trajectory_reason?: AtifTrajectoryLineageReason | undefined
  readonly source: "system" | "user" | "agent"
  readonly agent_name?: string | undefined
  readonly start_time?: AtifTimestamp | undefined
  readonly end_time?: AtifTimestamp | undefined
  readonly model?: AtifModelMetadata | undefined
  readonly compaction?: AtifCompactionInfo | undefined
  readonly content?: ReadonlyArray<AtifContentPart> | undefined
  readonly actions?: ReadonlyArray<AtifAction> | undefined
  readonly citations?: ReadonlyArray<AtifCitation> | undefined
  readonly error?: AtifErrorInfo | undefined
  readonly stop_reason?:
    | "completed"
    | "tools"
    | "cancelled"
    | "max_tokens"
    | "context_limit"
    | "timed_out"
    | "errored"
    | "refused"
    | string
    | undefined
  readonly metrics?: AtifStepMetrics | undefined
  readonly modified_fields?: Record<string, AtifFieldModification> | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifSession {
  readonly title?: string | undefined
  readonly principal?: AtifPrincipal | undefined
  readonly start_time?: AtifTimestamp | undefined
  readonly end_time?: AtifTimestamp | undefined
  readonly final_metrics?: AtifFinalMetrics | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifSessionPatch {
  readonly title?: string | undefined
  readonly principal?: AtifPrincipal | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly final_metrics?: AtifFinalMetrics | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifTrajectory {
  readonly parent_trajectory_id?: string | undefined
  readonly parent_reason?: AtifTrajectoryLineageReason | undefined
  readonly parent_event_id?: string | undefined
  readonly parent_action_id?: string | undefined
  readonly parent_step_id?: number | undefined
  readonly parent_steps_excluded?: boolean | undefined
  readonly ancestor_trajectory_ids?: ReadonlyArray<string> | undefined
  readonly child_trajectory_ids?: ReadonlyArray<string> | undefined
  readonly trajectory_depth?: number | undefined
  readonly version?: string | undefined
  readonly title?: string | undefined
  readonly principal?: AtifPrincipal | undefined
  readonly status?: "running" | "completed" | "failed" | "cancelled" | "max_steps" | "context_limit" | string | undefined
  readonly error?: AtifErrorInfo | undefined
  readonly start_time?: AtifTimestamp | undefined
  readonly end_time?: AtifTimestamp | undefined
  readonly agent?: AtifAgentMetadata | undefined
  readonly environments?: ReadonlyArray<AtifEnvironmentDefinition> | undefined
  readonly step_count?: number | undefined
  readonly first_step_id?: number | undefined
  readonly final_metrics?: AtifFinalMetrics | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly notes?: string | undefined
  readonly modified_fields?: Record<string, AtifFieldModification> | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifTrajectoryPatch {
  readonly parent_trajectory_id?: string | undefined
  readonly parent_reason?: AtifTrajectoryLineageReason | undefined
  readonly parent_event_id?: string | undefined
  readonly parent_action_id?: string | undefined
  readonly parent_steps_excluded?: boolean | undefined
  readonly version?: string | undefined
  readonly title?: string | undefined
  readonly principal?: AtifPrincipal | undefined
  readonly status?: "running" | "completed" | "failed" | "cancelled" | "max_steps" | "context_limit" | string | undefined
  readonly error?: AtifErrorInfo | undefined
  readonly agent?: AtifAgentMetadata | undefined
  readonly environments?: ReadonlyArray<AtifEnvironmentDefinition> | undefined
  readonly final_metrics?: AtifFinalMetrics | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly notes?: string | undefined
  readonly modified_fields?: Record<string, AtifFieldModification> | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifEventBranch {
  readonly after_event_id?: string | undefined
  readonly reason?: "rewind" | "retry" | string | undefined
}

export interface AtifTrajectoryEvent {
  readonly event_id: string
  readonly branch?: AtifEventBranch | undefined
  readonly seq?: number | undefined
  readonly timestamp: AtifTimestamp
  readonly response_id?: string | undefined
  readonly session?: AtifSessionPatch | undefined
  readonly trajectory?: AtifTrajectoryPatch | undefined
  readonly step?: AtifStep | undefined
  readonly action?: AtifAction | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifExtensionPayload {
  readonly namespace: string
  readonly data: Record<string, unknown>
}

export interface AtifDocumentManifest {
  readonly sessions?: ReadonlyArray<AtifSessionRecord> | undefined
  readonly trajectories?: ReadonlyArray<AtifTrajectoryRecord> | undefined
}

export interface AtifDocumentMeta {
  readonly schema_version: typeof ATIF_V2_SCHEMA_VERSION
  readonly document_type: AtifDocumentType
  readonly create_time?: AtifTimestamp | undefined
  readonly manifest?: AtifDocumentManifest | undefined
  readonly extensions?: AtifExtensions | undefined
}

export interface AtifMetaRecord {
  readonly type: "meta"
  readonly meta: AtifDocumentMeta
}

export interface AtifEventRecord {
  readonly type: "event"
  readonly session_id?: string | undefined
  readonly trajectory_id?: string | undefined
  readonly event: AtifTrajectoryEvent
}

export interface AtifSessionRecord {
  readonly type: "session"
  readonly session_id: string
  readonly session: AtifSession
}

export interface AtifTrajectoryRecord {
  readonly type: "trajectory"
  readonly session_id?: string | undefined
  readonly trajectory_id: string
  readonly trajectory: AtifTrajectory
}

export interface AtifStepRecord {
  readonly type: "step"
  readonly session_id?: string | undefined
  readonly trajectory_id: string
  readonly step: AtifStep
}

export interface AtifExtensionRecord {
  readonly type: "extension"
  readonly session_id?: string | undefined
  readonly trajectory_id?: string | undefined
  readonly extension: AtifExtensionPayload
}

export type AtifRecord =
  | AtifMetaRecord
  | AtifEventRecord
  | AtifSessionRecord
  | AtifTrajectoryRecord
  | AtifStepRecord
  | AtifExtensionRecord

export interface HarborV1CompatExtension {
  readonly schema_version?: string | undefined
  readonly omitted_session_id?: boolean | undefined
  readonly omitted_trajectory_id?: boolean | undefined
  readonly llm_call_count?: number | undefined
  readonly message_was_string?: boolean | undefined
  readonly continued_trajectory_ref?: string | undefined
  readonly subagent_trajectory_ref?: ReadonlyArray<Record<string, unknown>> | undefined
  readonly extra?: Record<string, unknown> | undefined
  readonly tool_call_extra?: Record<string, unknown> | undefined
  readonly observation_extra?: Record<string, unknown> | undefined
  readonly [key: string]: unknown
}

export interface ExtractedAtifBlob {
  readonly digest: Sha256Urn
  readonly archivePath: string
  readonly mediaType: string
  readonly bytes: string
  readonly sizeBytes: number
}

// ---- Helpers: Canonical Action & Executor Inference ----

const pickStr = (rec: Record<string, unknown>, keys: ReadonlyArray<string>): string | undefined => {
  for (const k of keys) {
    const v = rec[k]
    if (typeof v === "string" && v.trim().length > 0) return v.trim()
  }
  return undefined
}

const pickInt = (rec: Record<string, unknown>, keys: ReadonlyArray<string>): number | undefined => {
  for (const k of keys) {
    const v = rec[k]
    if (typeof v === "number" && Number.isFinite(v)) return Math.floor(v)
  }
  return undefined
}

export const parseMcpToolName = (
  rawName: string
): { readonly serverName: string; readonly toolName: string } | undefined => {
  if (rawName.startsWith("mcp__")) {
    const parts = rawName.slice(5).split("__")
    if (parts.length >= 2 && parts[0] && parts[1]) {
      return { serverName: parts[0], toolName: parts.slice(1).join("__") }
    }
  }
  if (rawName.startsWith("mcp:") || rawName.startsWith("mcp.")) {
    const rest = rawName.slice(4)
    const sep = rest.indexOf("/") >= 0 ? "/" : rest.indexOf(".") >= 0 ? "." : ":"
    const idx = rest.indexOf(sep)
    if (idx > 0 && idx + 1 < rest.length) {
      return { serverName: rest.slice(0, idx), toolName: rest.slice(idx + 1) }
    }
  }
  return undefined
}

export const inferActionExecutor = (toolName: string): AtifActionExecutor => {
  const raw = toolName.trim()
  if (parseMcpToolName(raw)) return "external"
  const lower = raw.toLowerCase()
  if (
    lower === "agent" ||
    lower === "task" ||
    lower === "invoke_subagent" ||
    lower === "manage_subagents" ||
    lower === "define_subagent" ||
    lower === "send_message" ||
    lower === "ask_question" ||
    lower === "schedule" ||
    lower === "swarm" ||
    lower === "skill" ||
    lower === "todowrite" ||
    lower === "todo_write"
  ) {
    return "client"
  }
  if (
    lower === "web_search" ||
    lower === "websearch" ||
    lower === "search_web" ||
    lower === "webfetch" ||
    lower === "web_fetch" ||
    lower === "fetch_url" ||
    lower === "read_url_content"
  ) {
    return "external"
  }
  return "environment"
}

export const parseShellExitCodeFromOutput = (outputText: string | undefined, errored?: boolean): number | undefined => {
  if (!outputText) return errored === true ? 1 : undefined
  const m1 = /Command exited with code (-?\d+)/i.exec(outputText)
  if (m1?.[1]) return Number.parseInt(m1[1], 10)
  const m2 = /\bexit(?:ed with)? code[:\s]+(-?\d+)/i.exec(outputText)
  if (m2?.[1]) return Number.parseInt(m2[1], 10)
  return undefined
}

const extractCommandString = (args: Record<string, unknown>): string | undefined => {
  const direct = pickStr(args, ["command", "CommandLine", "cmd", "script"])
  if (direct) return direct
  const rawCmd = args["command"] ?? args["cmd"]
  if (Array.isArray(rawCmd)) {
    const parts = rawCmd.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    if (
      parts.length >= 3 &&
      (parts[0] === "bash" || parts[0] === "sh" || parts[0] === "zsh" || parts[0]?.endsWith("/bash") || parts[0]?.endsWith("/zsh") || parts[0]?.endsWith("/sh")) &&
      (parts[1] === "-lc" || parts[1] === "-c")
    ) {
      return parts[2]!.trim()
    }
    if (parts.length > 0) return parts.join(" ")
  }
  return undefined
}

const extractPatchTargetPath = (patchText: string | undefined): string | undefined => {
  if (!patchText) return undefined
  const m1 = /^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s*(.+)$/m.exec(patchText)
  if (m1?.[1]?.trim()) return m1[1].trim()
  const m2 = /^\+\+\+\s+(?:b\/)?([^\t\r\n]+)$/m.exec(patchText)
  if (m2?.[1]?.trim() && m2[1].trim() !== "/dev/null") return m2[1].trim()
  return undefined
}

export const inferCanonicalAction = (opts: {
  readonly name: string
  readonly arguments?: Record<string, unknown> | undefined
  readonly outputText?: string | undefined
  readonly errored?: boolean | undefined
  readonly cwd?: string | undefined
  readonly subagent?: AtifCanonicalSubagent | undefined
}): AtifCanonicalAction | undefined => {
  const args = opts.arguments ?? {}
  const mcp = parseMcpToolName(opts.name)
  const mcpFallback: AtifCanonicalAction | undefined = mcp
    ? { type: "mcp_tool", mcp: { server_name: mcp.serverName, tool_name: mcp.toolName } }
    : undefined
  const lower = (mcp ? mcp.toolName : opts.name).trim().toLowerCase()

  if (opts.subagent || lower === "agent" || lower === "task" || lower === "invoke_subagent") {
    const sub: AtifCanonicalSubagent = {
      ...(opts.subagent ?? {}),
      ...(opts.subagent?.agent_name === undefined
        ? (() => {
            const agentName = pickStr(args, ["subagent_type", "TypeName", "Role", "agent", "name"])
            return agentName ? { agent_name: agentName } : {}
          })()
        : {}),
      ...(opts.subagent?.prompt === undefined
        ? (() => {
            const prompt = pickStr(args, ["prompt", "Prompt", "description"])
            return prompt ? { prompt } : {}
          })()
        : {})
    }
    return {
      type: "subagent",
      ...(mcp ? { mcp: { server_name: mcp.serverName, tool_name: mcp.toolName } } : {}),
      subagent: sub
    }
  }

  if (
    lower === "bash" ||
    lower === "shell" ||
    lower === "exec" ||
    lower === "exec_command" ||
    lower === "run_command" ||
    lower === "run_terminal_cmd" ||
    lower === "command"
  ) {
    const command = extractCommandString(args)
    if (!command) return mcpFallback
    const cwd = pickStr(args, ["cwd", "workdir", "DirectoryPath"]) ?? opts.cwd
    const exitCode = parseShellExitCodeFromOutput(opts.outputText, opts.errored)
    const timeoutMs = pickInt(args, ["timeout", "timeoutMs", "WaitMsBeforeAsync"])
    return {
      type: "shell_command",
      ...(mcp ? { mcp: { server_name: mcp.serverName, tool_name: mcp.toolName } } : {}),
      shell_command: {
        ...(cwd ? { cwd } : {}),
        command,
        ...(exitCode !== undefined ? { exit_code: exitCode } : {}),
        ...(timeoutMs !== undefined && timeoutMs > 0
          ? { timeout_sec: Math.max(1, Math.round(timeoutMs >= 500 ? timeoutMs / 1000 : timeoutMs)) }
          : {})
      }
    }
  }

  if (lower === "read" || lower === "read_file" || lower === "view" || lower === "view_file") {
    const filePath = pickStr(args, ["file_path", "filePath", "path", "Path", "TargetFile", "AbsolutePath", "file", "filename"])
    if (!filePath) return mcpFallback
    const lineStart = pickInt(args, ["offset", "line_start", "StartLine", "start_line"])
    const lineEnd = pickInt(args, ["EndLine", "end_line", "line_end"])
    return {
      type: "file_read",
      ...(mcp ? { mcp: { server_name: mcp.serverName, tool_name: mcp.toolName } } : {}),
      file_read: {
        path: filePath,
        ...(lineStart !== undefined && lineStart >= 1 ? { line_start: lineStart } : {}),
        ...(lineEnd !== undefined && lineEnd >= 1 ? { line_end: lineEnd } : {})
      }
    }
  }

  if (
    lower === "write" ||
    lower === "write_file" ||
    lower === "write_to_file" ||
    lower === "edit" ||
    lower === "edit_file" ||
    lower === "multiedit" ||
    lower === "replace_file_content" ||
    lower === "multi_replace_file_content" ||
    lower === "str_replace_editor" ||
    lower === "apply_patch"
  ) {
    const patchText = pickStr(args, ["patch", "input", "diff"])
    const filePath =
      pickStr(args, ["file_path", "filePath", "path", "Path", "TargetFile", "AbsolutePath", "file", "filename"]) ??
      extractPatchTargetPath(patchText)
    if (!filePath) return mcpFallback
    const isAppend = args["Append"] === true || args["append"] === true
    const isCreate =
      !isAppend &&
      (lower.startsWith("write") || (patchText !== undefined && /^\*\*\*\s+Add File:/m.test(patchText)))
    const operation: "create" | "edit" | "append" = isAppend ? "append" : isCreate ? "create" : "edit"
    return {
      type: "file_write",
      ...(mcp ? { mcp: { server_name: mcp.serverName, tool_name: mcp.toolName } } : {}),
      file_write: {
        path: filePath,
        operation
      }
    }
  }

  if (lower === "grep" || lower === "grep_search" || lower === "ripgrep") {
    const query = pickStr(args, ["pattern", "query", "Query", "regex"])
    if (!query) return mcpFallback
    const directory = pickStr(args, ["path", "SearchPath", "directory", "cwd"])
    return {
      type: "file_search",
      ...(mcp ? { mcp: { server_name: mcp.serverName, tool_name: mcp.toolName } } : {}),
      file_search: {
        query,
        ...(directory ? { directory } : {})
      }
    }
  }

  if (lower === "glob" || lower === "glob_files" || lower === "list" || lower === "list_dir" || lower === "find_by_name") {
    const directory =
      pickStr(args, ["path", "directory", "DirectoryPath", "SearchDirectory", "dir", "cwd"]) ??
      opts.cwd ??
      "."
    const globPattern = pickStr(args, ["pattern", "Pattern", "glob"])
    return {
      type: "file_list",
      ...(mcp ? { mcp: { server_name: mcp.serverName, tool_name: mcp.toolName } } : {}),
      file_list: {
        directory,
        ...(globPattern ? { glob_pattern: globPattern } : {})
      }
    }
  }

  if (lower === "web_search" || lower === "websearch" || lower === "search_web") {
    const query = pickStr(args, ["query", "Query", "q"])
    if (!query) return mcpFallback
    return {
      type: "search",
      ...(mcp ? { mcp: { server_name: mcp.serverName, tool_name: mcp.toolName } } : {}),
      search: {
        query,
        source: "web"
      }
    }
  }

  if (lower === "web_fetch" || lower === "webfetch" || lower === "fetch_url" || lower === "read_url_content") {
    const url = pickStr(args, ["url", "Url", "uri"])
    if (!url) return mcpFallback
    const method = pickStr(args, ["method", "Method"])
    return {
      type: "web_fetch",
      ...(mcp ? { mcp: { server_name: mcp.serverName, tool_name: mcp.toolName } } : {}),
      web_fetch: {
        ...(method ? { method: method.toUpperCase() } : {}),
        url
      }
    }
  }

  if (lower === "manage_task" || lower === "task_output" || lower === "task_status") {
    const action = (pickStr(args, ["Action", "action"]) ?? "status").toLowerCase()
    const taskId = pickStr(args, ["TaskId", "task_id", "id"])
    if (action === "list") {
      return {
        type: "task_list",
        ...(mcp ? { mcp: { server_name: mcp.serverName, tool_name: mcp.toolName } } : {}),
        task_list: {}
      }
    }
    if (!taskId) return mcpFallback
    if (action === "kill" || action === "stop") {
      return {
        type: "task_stop",
        ...(mcp ? { mcp: { server_name: mcp.serverName, tool_name: mcp.toolName } } : {}),
        task_stop: { task_id: taskId }
      }
    }
    return {
      type: "task_status",
      ...(mcp ? { mcp: { server_name: mcp.serverName, tool_name: mcp.toolName } } : {}),
      task_status: { task_id: taskId }
    }
  }

  if (mcp) {
    return mcpFallback
  }

  return undefined
}

export const sanitizeCanonicalAction = (
  action: AtifAction,
  cwd?: string | undefined
): AtifCanonicalAction | undefined => {
  const c = action.canonical
  if (!c) return undefined
  const reinfer = () =>
    action.name
      ? inferCanonicalAction({
          name: action.name,
          arguments: action.arguments,
          outputText: action.output?.find((o) => o.type === "text")?.text,
          errored: action.errored,
          cwd,
          subagent: c.subagent
        })
      : undefined

  switch (c.type) {
    case "shell_command":
      if (!c.shell_command?.command || c.shell_command.command.trim().length === 0) {
        return reinfer()
      }
      return c
    case "file_read":
      if (!c.file_read?.path || c.file_read.path.trim().length === 0) {
        return reinfer()
      }
      return c
    case "file_write": {
      const rawOp = c.file_write?.operation as string | undefined
      const normOp: "create" | "edit" | "append" | undefined =
        rawOp === "create" || rawOp === "edit" || rawOp === "append"
          ? rawOp
          : rawOp === "overwrite"
            ? "create"
            : rawOp === "patch"
              ? "edit"
              : undefined
      if (!c.file_write?.path || c.file_write.path.trim().length === 0) {
        return reinfer()
      }
      if (normOp !== rawOp) {
        return {
          ...c,
          file_write: {
            ...c.file_write,
            ...(normOp ? { operation: normOp } : {})
          }
        }
      }
      return c
    }
    case "file_list":
      if (!c.file_list?.directory || c.file_list.directory.trim().length === 0) {
        return {
          ...c,
          file_list: {
            ...(c.file_list ?? {}),
            directory: cwd ?? "."
          }
        }
      }
      return c
    case "file_search":
      if (!c.file_search?.query || c.file_search.query.trim().length === 0) return reinfer()
      return c
    case "search":
      if (!c.search?.query || c.search.query.trim().length === 0) return reinfer()
      return c
    case "web_fetch":
      if (!c.web_fetch?.url || c.web_fetch.url.trim().length === 0) return reinfer()
      return c
    case "task_status":
      if (!c.task_status?.task_id || c.task_status.task_id.trim().length === 0) return reinfer()
      return c
    case "task_stop":
      if (!c.task_stop?.task_id || c.task_stop.task_id.trim().length === 0) return reinfer()
      return c
    default:
      return c
  }
}

// ---- Inclusive Token Accounting Normalization ----

export type AtifTokenProviderFlavor =
  | "inclusive"
  | "anthropic"
  | "openai"
  | "gemini"
  | "opencode"

export interface RawProviderTokenUsage {
  readonly inputTokens?: number | undefined
  readonly outputTokens?: number | undefined
  readonly cacheReadTokens?: number | undefined
  readonly cacheWriteTokens?: number | undefined
  readonly reasoningTokens?: number | undefined
  readonly toolUsePromptTokens?: number | undefined
  readonly costUsd?: number | undefined
  readonly costSource?: "reported" | "estimated" | string | undefined
  readonly durationMs?: number | undefined
  readonly timeToFirstTokenMs?: number | undefined
  readonly retryCount?: number | undefined
  readonly responseId?: string | undefined
  readonly promptTokenIds?: ReadonlyArray<number> | undefined
  readonly completionTokenIds?: ReadonlyArray<number> | undefined
  readonly logprobs?: ReadonlyArray<number> | undefined
}

const cleanNonNegInt = (v: number | undefined): number | undefined =>
  v !== undefined && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : undefined

/**
 * Normalizes provider-specific token buckets into ATIF v2.0 `StepMetrics`
 * satisfying the normative Inclusive Token Accounting Invariant:
 *   `input_tokens >= (cache_read_tokens ?? 0) + (cache_write_tokens ?? 0)`
 *   `output_tokens >= (reasoning_tokens ?? 0)`
 */
export const normalizeInclusiveStepMetrics = (
  raw: RawProviderTokenUsage,
  flavor: AtifTokenProviderFlavor = "inclusive"
): AtifStepMetrics | undefined => {
  const rawIn = cleanNonNegInt(raw.inputTokens)
  const rawOut = cleanNonNegInt(raw.outputTokens)
  const cacheRead = cleanNonNegInt(raw.cacheReadTokens)
  const cacheWrite = cleanNonNegInt(raw.cacheWriteTokens)
  const reasoning = cleanNonNegInt(raw.reasoningTokens)
  const toolPrompt = cleanNonNegInt(raw.toolUsePromptTokens)

  let inputTokens: number | undefined
  let outputTokens: number | undefined

  if (flavor === "anthropic") {
    if (rawIn !== undefined || cacheRead !== undefined || cacheWrite !== undefined) {
      inputTokens = (rawIn ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0)
    }
    outputTokens = rawOut !== undefined ? Math.max(rawOut, reasoning ?? 0) : reasoning
  } else if (flavor === "gemini") {
    if (rawIn !== undefined || toolPrompt !== undefined || cacheRead !== undefined) {
      inputTokens = Math.max((rawIn ?? 0) + (toolPrompt ?? 0), (cacheRead ?? 0) + (cacheWrite ?? 0))
    }
    if (rawOut !== undefined || reasoning !== undefined) {
      outputTokens = (rawOut ?? 0) + (reasoning ?? 0)
    }
  } else if (flavor === "opencode") {
    if (rawIn !== undefined || cacheRead !== undefined || cacheWrite !== undefined) {
      inputTokens = (rawIn ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0)
    }
    if (rawOut !== undefined || reasoning !== undefined) {
      outputTokens = (rawOut ?? 0) + (reasoning ?? 0)
    }
  } else {
    // "openai" or "inclusive": raw input/output are already inclusive, clamp floor defensively
    const cacheSum = (cacheRead ?? 0) + (cacheWrite ?? 0)
    if (rawIn !== undefined) {
      inputTokens = Math.max(rawIn, cacheSum)
    } else if (cacheRead !== undefined || cacheWrite !== undefined) {
      inputTokens = cacheSum
    }
    if (rawOut !== undefined) {
      outputTokens = Math.max(rawOut, reasoning ?? 0)
    } else if (reasoning !== undefined) {
      outputTokens = reasoning
    }
  }

  const out: AtifStepMetrics = {
    ...(inputTokens !== undefined ? { input_tokens: inputTokens } : {}),
    ...(outputTokens !== undefined ? { output_tokens: outputTokens } : {}),
    ...(cacheRead !== undefined ? { cache_read_tokens: cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cache_write_tokens: cacheWrite } : {}),
    ...(reasoning !== undefined ? { reasoning_tokens: reasoning } : {}),
    ...(raw.costUsd !== undefined && Number.isFinite(raw.costUsd) && raw.costUsd >= 0
      ? { cost_usd: raw.costUsd }
      : {}),
    ...(raw.costSource ? { cost_source: raw.costSource } : {}),
    ...(raw.retryCount !== undefined && raw.retryCount >= 0
      ? { retry_count: Math.floor(raw.retryCount) }
      : {}),
    ...(raw.timeToFirstTokenMs !== undefined && raw.timeToFirstTokenMs >= 0
      ? { time_to_first_token_ms: raw.timeToFirstTokenMs }
      : {}),
    ...(raw.durationMs !== undefined && raw.durationMs >= 0
      ? { duration_ms: raw.durationMs }
      : {}),
    ...(raw.responseId ? { response_id: raw.responseId } : {}),
    ...(raw.promptTokenIds && raw.promptTokenIds.length > 0
      ? { prompt_token_ids: raw.promptTokenIds }
      : {}),
    ...(raw.completionTokenIds && raw.completionTokenIds.length > 0
      ? { completion_token_ids: raw.completionTokenIds }
      : {}),
    ...(raw.logprobs && raw.logprobs.length > 0 ? { logprobs: raw.logprobs } : {})
  }

  return Object.keys(out).length > 0 ? out : undefined
}

// ---- Field Modifications: 16 KiB Preview Truncation & Blob Offloading ----

export const sliceUtf8PrefixByBytes = (text: string, maxBytes: number): string => {
  if (maxBytes <= 0 || text.length === 0) return ""
  if (utf8ByteLength(text) <= maxBytes) return text
  let lo = 0
  let hi = Math.min(text.length, maxBytes)
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (utf8ByteLength(text.slice(0, mid)) <= maxBytes) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  // Avoid splitting a UTF-16 surrogate pair at `lo`
  if (lo > 0 && lo < text.length) {
    const code = text.charCodeAt(lo - 1)
    if (code >= 0xd800 && code <= 0xdbff) {
      lo -= 1
    }
  }
  return text.slice(0, lo)
}

export const truncateStringWithModification = (
  text: string,
  options?: {
    readonly maxInlineBytes?: number | undefined
    readonly collectBlobs?: Array<ExtractedAtifBlob> | undefined
    readonly mediaType?: string | undefined
  }
): {
  readonly preview: string
  readonly truncation?: AtifTruncationInfo | undefined
} => {
  const maxBytes = options?.maxInlineBytes ?? DEFAULT_ATIF_INLINE_MAX_BYTES
  const byteLen = utf8ByteLength(text)
  if (byteLen <= maxBytes) {
    return { preview: text }
  }
  const preview = sliceUtf8PrefixByBytes(text, maxBytes)
  const hex = sha256Hex(text)
  const digest: Sha256Urn = `urn:sha256:${hex}`
  const mediaType = options?.mediaType ?? "text/plain"
  const archivePath = `blobs/sha256/${hex.slice(0, 2)}/${hex}`
  if (options?.collectBlobs) {
    options.collectBlobs.push({
      digest,
      archivePath,
      mediaType,
      bytes: text,
      sizeBytes: byteLen
    })
  }
  const blob: AtifBlobReference = {
    digest,
    ...(options?.collectBlobs ? { uri: archivePath } : {}),
    media_type: mediaType,
    size_bytes: byteLen
  }
  return {
    preview,
    truncation: {
      original_bytes: byteLen,
      strategy: "head",
      blob
    }
  }
}

export const normalizeUtcRfc3339 = (raw: string | undefined): string | undefined => {
  if (!raw || raw.trim().length === 0) return undefined
  const trimmed = raw.trim()
  if (trimmed.endsWith("Z") && !Number.isNaN(Date.parse(trimmed))) {
    return trimmed
  }
  const ms = Date.parse(trimmed)
  if (!Number.isFinite(ms)) return trimmed
  return new Date(ms).toISOString().replace(/\.000Z$/, "Z")
}
