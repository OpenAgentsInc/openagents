// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 built-in OpenAgents host control, diff-comment, terminal & RunLocalCommand MCP tools #14345).
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import path from "node:path"
import type { DiffCommentRecord } from "./mcpTypes.ts"
import {
  OpenAgentsOsVmmClient,
  queryOpenAgentsOsStatus,
  type OpenAgentsOsStatusSnapshot
} from "../os/openagentsOsBridge.ts"
import { sanitizeSwarmSecretText } from "../sidecars/swarmOperations.ts"

export type SwarmControlAction =
  | "pause"
  | "resume"
  | "pauseAll"
  | "resumeAll"
  | "verify"
  | "reannounce"
  | "reannounceAll"
  | "detach"

export interface SwarmStatusInput {
  readonly includePeers?: boolean | undefined
  readonly includeTorrents?: boolean | undefined
}

export interface SwarmInspectTorrentInput {
  readonly query: string
}

export interface SwarmSearchPirateFaceInput {
  readonly query: string
  readonly offline?: boolean | undefined
  readonly syncIndex?: boolean | undefined
}

export interface SwarmGetRepoInfoInput {
  readonly repoId: string
}

export interface SwarmDownloadInput {
  readonly magnet?: string | undefined
  readonly torrentPath?: string | undefined
  readonly repoId?: string | undefined
  readonly webseedUrl?: string | undefined
  readonly displayName?: string | undefined
  readonly pathInRepo?: string | undefined
  readonly sha256?: string | undefined
}

export interface SwarmControlInput {
  readonly action: SwarmControlAction
  readonly torrentId?: string | undefined
  readonly filePath?: string | undefined
}

export interface SwarmSetConfigInput {
  readonly enabled?: boolean | undefined
  readonly maxUploadMbps?: number | undefined
  readonly maxDownloadMbps?: number | undefined
  readonly hfFirst?: boolean | undefined
}

export interface SwarmPublishInput {
  readonly repo: string
  readonly files: ReadonlyArray<string>
  readonly quant?: string | undefined
  readonly revision?: string | undefined
  readonly license?: string | undefined
  readonly direct?: boolean | undefined
  readonly dryRun?: boolean | undefined
}

const SWARM_CONTROL_ACTIONS: ReadonlySet<SwarmControlAction> = new Set([
  "pause",
  "resume",
  "pauseAll",
  "resumeAll",
  "verify",
  "reannounce",
  "reannounceAll",
  "detach"
])

/**
 * Defense-in-depth redaction for all Swarm MCP tool responses:
 * strips userinfo, `:6970/<passkey>` (plain and URL-encoded), and any `pfct_*` tokens.
 */
export function redactSwarmMcpString(raw: string): string {
  if (!raw) return ""
  return sanitizeSwarmSecretText(raw)
    .replace(
      /(%3A6970)%2F(?!%3Credacted%3E|<redacted>)(?:[^%\s"'&]|%(?!2F|26|3F|23))+(%2F(?:announce|scrape))?/gi,
      (_match, port: string, suffix?: string) => `${port}%2F<redacted>${suffix ?? ""}`
    )
    .replace(
      /(:6970)\/(?!<redacted>(?:\/|$|\s|["'&?#]))[^/\s"'&?#]+(\/(?:announce|scrape))?/gi,
      (_match, port: string, suffix?: string) => `${port}/<redacted>${suffix ?? ""}`
    )
    .replace(/\bpfct_[A-Za-z0-9._~+<=>-]+/gi, "<redacted>")
}

export function redactSwarmMcpPayload<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value === "string") {
    return redactSwarmMcpString(value) as unknown as T
  }
  if (value === null || typeof value !== "object") {
    return value
  }
  if (seen.has(value)) {
    return value
  }
  seen.add(value)
  if (Array.isArray(value)) {
    return value.map((item) => redactSwarmMcpPayload(item, seen)) as unknown as T
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = redactSwarmMcpPayload(v, seen)
  }
  return out as T
}

export interface OpenAgentsOsVmmControlInput {
  readonly action: "list_runs" | "order_run" | "read_run_events" | "stop_run"
  readonly stateDir?: string | undefined
  readonly runId?: string | undefined
  readonly vmId?: string | undefined
  readonly cid?: number | undefined
  readonly unixSock?: string | undefined
  readonly tool?: string | undefined
  readonly cmd?: string | undefined
  readonly path?: string | undefined
  readonly content?: string | undefined
  readonly host?: string | undefined
  readonly port?: number | undefined
  readonly message?: string | undefined
  readonly idempotent?: boolean | undefined
  readonly vmRamGb?: number | undefined
  readonly vmCpus?: number | undefined
}

export const RUN_LOCAL_COMMAND_SPILL_CHAR_LIMIT = 32_000
export const MAX_WAIT_FOR_SESSIONS_TIMEOUT_MS = 50_000

export interface HostControlMcpToolSpec {
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
}

export interface HostControlSessionSummary {
  readonly id: string
  readonly harness: "agent-q" | "openagents" | "antigravity" | "claude" | string
  readonly title: string
  readonly status: "idle" | "running" | "completed" | "failed" | "stopped"
  readonly workspacePath: string
  readonly updatedAtMs: number
}

export interface HostControlWorkspaceSummary {
  readonly id: string
  readonly name: string
  readonly path: string
  readonly repoRoot: string
  readonly branch: string
  readonly targetBranch: string
  readonly archived: boolean
}

export interface HostControlMcpBackend {
  readonly whoAmI: () => Promise<{
    readonly userId: string | null
    readonly email?: string | null | undefined
    readonly organizationId?: string | null | undefined
    readonly hostName: string
    readonly platform: string
    readonly activeWorkspacePath: string
  }>
  readonly listRepositories: () => Promise<
    ReadonlyArray<{
      readonly path: string
      readonly displayName: string
      readonly defaultBranch: string
    }>
  >
  readonly listModels: () => Promise<
    ReadonlyArray<{
      readonly id: string
      readonly label: string
      readonly harness: string
    }>
  >
  readonly listWorkspaces: (opts?: {
    readonly includeArchived?: boolean | undefined
  }) => Promise<ReadonlyArray<HostControlWorkspaceSummary>>
  readonly getWorkspaces: (ids: ReadonlyArray<string>) => Promise<ReadonlyArray<HostControlWorkspaceSummary>>
  readonly createWorkspace: (input: {
    readonly repoRoot: string
    readonly name: string
    readonly branch?: string | undefined
    readonly setupScript?: string | undefined
    readonly initialPrompt?: string | undefined
    readonly harness?: "agent-q" | "openagents" | "antigravity" | "claude" | undefined
  }) => Promise<{
    readonly workspace: HostControlWorkspaceSummary
    readonly sessionId?: string | undefined
  }>
  readonly archiveWorkspaces: (ids: ReadonlyArray<string>) => Promise<{
    readonly archivedIds: ReadonlyArray<string>
  }>
  readonly listSessions: (opts?: {
    readonly workspaceId?: string | undefined
  }) => Promise<ReadonlyArray<HostControlSessionSummary>>
  readonly getSessions: (ids: ReadonlyArray<string>) => Promise<ReadonlyArray<HostControlSessionSummary>>
  readonly createSession: (input: {
    readonly workspacePath?: string | undefined
    readonly harness: "agent-q" | "openagents" | "antigravity" | "claude"
    readonly title?: string | undefined
    readonly prompt?: string | undefined
    readonly model?: string | undefined
    readonly inferenceHost?: string | undefined
    readonly executionHost?: string | undefined
    readonly executionCwd?: string | undefined
    readonly syncUi?: boolean | undefined
  }) => Promise<HostControlSessionSummary>
  readonly sendSessionMessage: (input: {
    readonly sessionId: string
    readonly message: string
    readonly mode: "steer" | "queue"
  }) => Promise<{ readonly ok: boolean; readonly mode: "steer" | "queue" }>
  readonly waitForSessions: (input: {
    readonly sessionIds: ReadonlyArray<string>
    readonly until: "anySettled" | "allSettled"
    readonly timeoutMs: number
  }) => Promise<{
    readonly timedOut: boolean
    readonly sessions: ReadonlyArray<HostControlSessionSummary>
  }>
  readonly listSessionMessages: (input: {
    readonly sessionId: string
    readonly afterIndex: number
    readonly limit: number
  }) => Promise<{
    readonly messages: ReadonlyArray<{
      readonly index: number
      readonly role: string
      readonly text: string
      readonly createdAtMs: number
    }>
    readonly nextAfterIndex: number | null
  }>
  readonly cancelSessions: (ids: ReadonlyArray<string>) => Promise<{
    readonly cancelledIds: ReadonlyArray<string>
  }>
  readonly getWorkspaceDiff: (input: {
    readonly workspacePath?: string | undefined
    readonly statOnly?: boolean | undefined
    readonly filePath?: string | undefined
  }) => Promise<{
    readonly targetBranch: string
    readonly stat: string
    readonly diff: string
  }>
  readonly getDiffComments: (input: {
    readonly repoRoot?: string | undefined
    readonly workspaceId?: string | undefined
    readonly includeResolved?: boolean | undefined
  }) => Promise<ReadonlyArray<DiffCommentRecord>>
  readonly addDiffComment: (input: {
    readonly repoRoot?: string | undefined
    readonly workspaceId?: string | undefined
    readonly filePath: string
    readonly line: number
    readonly side?: "LEFT" | "RIGHT" | undefined
    readonly body: string
  }) => Promise<DiffCommentRecord>
  readonly setTargetBranch: (input: {
    readonly workspacePath?: string | undefined
    readonly targetBranch: string
  }) => Promise<{ readonly ok: boolean; readonly targetBranch: string }>
  readonly notifyUser: (input: {
    readonly title: string
    readonly body: string
  }) => Promise<{ readonly ok: boolean }>
  readonly runLocalCommand?: ((input: {
    readonly command: string
    readonly cwd?: string | undefined
    readonly timeoutMs: number
    readonly reason?: string | undefined
  }) => Promise<{
    readonly approved: boolean
    readonly exitCode: number | null
    readonly timedOut: boolean
    readonly output: string
  }>) | undefined
  readonly getOpenAgentsOsStatus?: (() => Promise<OpenAgentsOsStatusSnapshot>) | undefined
  readonly openAgentsOsVmmControl?: ((input: OpenAgentsOsVmmControlInput) => Promise<unknown>) | undefined
  readonly getAgentQLedger?: ((input: {
    readonly sessionId?: string | undefined
  }) => Promise<unknown>) | undefined
  readonly listFastPathRules?: (() => Promise<unknown>) | undefined
  readonly testFastPathPrompt?: ((input: {
    readonly prompt: string
    readonly cwd?: string | undefined
    readonly conversationId?: string | undefined
  }) => Promise<unknown>) | undefined
  readonly registerFastPathRule?: ((input: {
    readonly rule: unknown
    readonly promoteActive?: boolean | undefined
  }) => Promise<unknown>) | undefined
  readonly getFastPathTelemetry?: (() => Promise<unknown>) | undefined
  readonly getAgentQStepZeroBriefing?: ((input: {
    readonly sessionId?: string | undefined
  }) => Promise<unknown>) | undefined
  readonly listAgentQFalsifiedDeadEnds?: ((input: {
    readonly sessionId?: string | undefined
  }) => Promise<unknown>) | undefined
  readonly getExternalDelegatesStatus?: (() => Promise<unknown>) | undefined
  readonly delegateToExternalAgent?: ((input: {
    readonly target: "antigravity" | "claude"
    readonly prompt: string
    readonly description?: string | undefined
    readonly mode?: "read_only" | "worktree_patch" | "in_place" | undefined
    readonly verifyCommand?: string | undefined
    readonly sessionId?: string | undefined
    readonly parentSessionId?: string | undefined
    readonly model?: string | undefined
    readonly effort?: "low" | "medium" | "high" | "max" | undefined
    readonly maxBudgetUsd?: number | undefined
  }) => Promise<unknown>) | undefined
  readonly synthesizeSessionInteraction?: ((input: {
    readonly sessionId?: string | undefined
    readonly guidance?: string | undefined
    readonly channel?: "in_app" | "email" | "slack" | "sms" | "mcp_push" | undefined
    readonly sessionTainted?: boolean | undefined
    readonly confirmTaintedSend?: boolean | undefined
  }) => Promise<unknown>) | undefined
  readonly listConnectedHosts?: (() => Promise<ReadonlyArray<Record<string, unknown>>>) | undefined
  readonly resolveSessionInteraction?: ((input: {
    readonly sessionId: string
    readonly interactionId: string
    readonly title: string
    readonly prompt: string
    readonly channel: "in_app" | "email" | "slack" | "sms" | "mcp_push"
    readonly respondentLabel: string
    readonly choiceId?: string | undefined
    readonly choiceLabel?: string | undefined
    readonly freeformText?: string | undefined
    readonly resumeNow?: boolean | undefined
  }) => Promise<unknown>) | undefined
  readonly swarmStatus?: ((input: SwarmStatusInput) => Promise<unknown>) | undefined
  readonly swarmInspectTorrent?: ((input: SwarmInspectTorrentInput) => Promise<unknown>) | undefined
  readonly swarmSearchPirateFace?: ((input: SwarmSearchPirateFaceInput) => Promise<unknown>) | undefined
  readonly swarmGetRepoInfo?: ((input: SwarmGetRepoInfoInput) => Promise<unknown>) | undefined
  readonly swarmDownload?: ((input: SwarmDownloadInput) => Promise<unknown>) | undefined
  readonly swarmControl?: ((input: SwarmControlInput) => Promise<unknown>) | undefined
  readonly swarmSetConfig?: ((input: SwarmSetConfigInput) => Promise<unknown>) | undefined
  readonly swarmPublish?: ((input: SwarmPublishInput) => Promise<unknown>) | undefined
  readonly swarmGetGlobalPyramid?: (() => Promise<unknown>) | undefined
}

const asObj = (val: unknown): Record<string, unknown> =>
  typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {}

const asStr = (val: unknown): string => (typeof val === "string" ? val : "")
const asStrArray = (val: unknown): Array<string> =>
  Array.isArray(val) ? val.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : []

/**
 * Verifies every path component of `.context/openagents/` inside `workspaceDir` via
 * `lstat` so a workspace symlink can never redirect spilled `RunLocalCommand` output
 * outside `workspaceDir`!
 */
export async function spillLargeLocalCommandOutput(opts: {
  readonly workspaceDir: string
  readonly rawOutput: string
  readonly limitChars?: number | undefined
}): Promise<{
  readonly text: string
  readonly spilledPath: string | null
  readonly truncated: boolean
}> {
  const limit = opts.limitChars ?? RUN_LOCAL_COMMAND_SPILL_CHAR_LIMIT
  if (opts.rawOutput.length <= limit) {
    return {
      text: opts.rawOutput,
      spilledPath: null,
      truncated: false
    }
  }

  const canonWorkspace = await fsp.realpath(path.resolve(opts.workspaceDir))
  const dotContextDir = path.join(canonWorkspace, ".context")
  const oaDir = path.join(dotContextDir, "openagents")

  for (const dirCandidate of [dotContextDir, oaDir]) {
    try {
      const st = await fsp.lstat(dirCandidate)
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new Error(`Refusing to spill RunLocalCommand output through symlink or non-directory: ${dirCandidate}`)
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === "ENOENT") {
        await fsp.mkdir(dirCandidate, { mode: 0o700 })
      } else {
        throw err
      }
    }
  }

  const canonOaDir = await fsp.realpath(oaDir)
  const rel = path.relative(canonWorkspace, canonOaDir)
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("Refusing to spill RunLocalCommand output outside canonical workspace root.")
  }

  const fileName = `run-local-command-output-${randomUUID().slice(0, 12)}.txt`
  const fullPath = path.join(canonOaDir, fileName)
  // `wx` flag prevents following pre-existing symlinks at the target file path
  const fh = await fsp.open(fullPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600)
  try {
    await fh.writeFile(opts.rawOutput, "utf8")
  } finally {
    await fh.close()
  }

  const preview = opts.rawOutput.slice(0, limit)
  const relSpill = path.posix.join(".context", "openagents", fileName)
  return {
    text: `${preview}\n\n[Output exceeded ${limit} characters (${opts.rawOutput.length} total); full output saved to ${relSpill}]`,
    spilledPath: fullPath,
    truncated: true
  }
}

export const HOST_CONTROL_MCP_TOOLS: ReadonlyArray<HostControlMcpToolSpec> = [
  {
    name: "WhoAmI",
    description: "Returns the authenticated OpenAgents user, organization, host platform, and active workspace.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "ListRepositories",
    description: "Lists repositories registered in OpenAgents with their display names and default branches.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "ListModels",
    description: "Lists available coding models across OpenAgents, Google Antigravity, Claude, and local Psionic.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "ListWorkspaces",
    description: "Lists local and worktree workspaces.",
    inputSchema: {
      type: "object",
      properties: { includeArchived: { type: "boolean" } },
      additionalProperties: false
    }
  },
  {
    name: "GetWorkspaces",
    description: "Fetches details for one or more workspace IDs.",
    inputSchema: {
      type: "object",
      properties: { ids: { type: "array", items: { type: "string" } } },
      required: ["ids"],
      additionalProperties: false
    }
  },
  {
    name: "CreateWorkspace",
    description: "Provisions an isolated git worktree workspace, runs optional setup script, and optionally starts a session.",
    inputSchema: {
      type: "object",
      properties: {
        repoRoot: { type: "string" },
        name: { type: "string" },
        branch: { type: "string" },
        setupScript: { type: "string" },
        initialPrompt: { type: "string" },
        harness: { type: "string", enum: ["agent-q", "openagents", "antigravity", "claude"] }
      },
      required: ["repoRoot", "name"],
      additionalProperties: false
    }
  },
  {
    name: "ArchiveWorkspaces",
    description: "Archives one or more workspaces by ID.",
    inputSchema: {
      type: "object",
      properties: { ids: { type: "array", items: { type: "string" } } },
      required: ["ids"],
      additionalProperties: false
    }
  },
  {
    name: "ListSessions",
    description: "Lists active and recent sessions across harnesses.",
    inputSchema: {
      type: "object",
      properties: { workspaceId: { type: "string" } },
      additionalProperties: false
    }
  },
  {
    name: "GetSessions",
    description: "Gets current status and metadata for specified session IDs.",
    inputSchema: {
      type: "object",
      properties: { ids: { type: "array", items: { type: "string" } } },
      required: ["ids"],
      additionalProperties: false
    }
  },
  {
    name: "ListConnectedHosts",
    description:
      "Lists connected Tailscale/fleet inference and execution hosts with GPU, backend, RTT, tok/s, and readiness for Agent Q split routing.",
    inputSchema: {
      type: "object",
      properties: {
        refresh: { type: "boolean" }
      },
      additionalProperties: false
    }
  },
  {
    name: "CreateSession",
    description: "Creates a new Agent Q, OpenAgents, Google Antigravity, or Claude session in the target workspace.",
    inputSchema: {
      type: "object",
      properties: {
        workspacePath: { type: "string" },
        harness: { type: "string", enum: ["agent-q", "openagents", "antigravity", "claude"] },
        title: { type: "string" },
        prompt: { type: "string" },
        model: { type: "string" },
        inferenceHost: { type: "string" },
        executionHost: { type: "string" },
        executionCwd: { type: "string" },
        syncUi: { type: "boolean" }
      },
      required: ["harness"],
      additionalProperties: false
    }
  },
  {
    name: "SendSessionMessage",
    description: "Sends a mid-turn steer or queued follow-up message to a session.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" },
        message: { type: "string" },
        mode: { type: "string", enum: ["steer", "queue"] }
      },
      required: ["sessionId", "message"],
      additionalProperties: false
    }
  },
  {
    name: "WaitForSessions",
    description: "Waits up to 50 seconds for one or all specified sessions to settle.",
    inputSchema: {
      type: "object",
      properties: {
        sessionIds: { type: "array", items: { type: "string" } },
        until: { type: "string", enum: ["anySettled", "allSettled"] },
        timeoutMs: { type: "number" }
      },
      required: ["sessionIds"],
      additionalProperties: false
    }
  },
  {
    name: "ListSessionMessages",
    description: "Paginates messages in a session starting strictly after afterIndex.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" },
        afterIndex: { type: "number" },
        limit: { type: "number" }
      },
      required: ["sessionId"],
      additionalProperties: false
    }
  },
  {
    name: "CancelSessions",
    description: "Cancels in-flight turns on one or more sessions.",
    inputSchema: {
      type: "object",
      properties: { ids: { type: "array", items: { type: "string" } } },
      required: ["ids"],
      additionalProperties: false
    }
  },
  {
    name: "GetWorkspaceDiff",
    description: "Returns git diff stat or single-file patch against the workspace's target branch.",
    inputSchema: {
      type: "object",
      properties: {
        workspacePath: { type: "string" },
        stat: { type: "boolean" },
        file: { type: "string" }
      },
      additionalProperties: false
    }
  },
  {
    name: "GetDiffComments",
    description: "Returns merged user-local, agent-local, and synced GitHub PR inline review comments.",
    inputSchema: {
      type: "object",
      properties: {
        repoRoot: { type: "string" },
        workspaceId: { type: "string" },
        includeResolved: { type: "boolean" }
      },
      additionalProperties: false
    }
  },
  {
    name: "DiffComment",
    description: "Posts a file + line inline code review annotation into the Changes pane.",
    inputSchema: {
      type: "object",
      properties: {
        repoRoot: { type: "string" },
        workspaceId: { type: "string" },
        filePath: { type: "string" },
        line: { type: "number" },
        side: { type: "string", enum: ["LEFT", "RIGHT"] },
        body: { type: "string" }
      },
      required: ["filePath", "line", "body"],
      additionalProperties: false
    }
  },
  {
    name: "SetTargetBranch",
    description: "Updates the base comparison target branch for workspace diffs.",
    inputSchema: {
      type: "object",
      properties: {
        workspacePath: { type: "string" },
        targetBranch: { type: "string" }
      },
      required: ["targetBranch"],
      additionalProperties: false
    }
  },
  {
    name: "NotifyUser",
    description: "Sends a desktop/mobile notification to the user when a background task needs attention.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        body: { type: "string" }
      },
      required: ["title", "body"],
      additionalProperties: false
    }
  },
  {
    name: "RunLocalCommand",
    description: "Requests user-approved execution of a timeout-bounded command on the paired Mac (e.g. xcodebuild, Metal, simulator tests).",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string" },
        cwd: { type: "string" },
        timeoutMs: { type: "number" },
        reason: { type: "string" }
      },
      required: ["command"],
      additionalProperties: false
    }
  },
  {
    name: "GetOpenAgentsOsStatus",
    description:
      "Inspects OpenAgents OS host capability grants, hardware signer status/pubkey, compositor display heads & windows, KVM microVM workroom runs, and transactional update state.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "OpenAgentsOsVmmControl",
    description:
      "Lists, dispatches, inspects events for, or stops isolated KVM microVM workroom runs managed by oa-vmm on OpenAgents OS.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list_runs", "order_run", "read_run_events", "stop_run"]
        },
        stateDir: { type: "string" },
        runId: { type: "string" },
        vmId: { type: "string" },
        cid: { type: "number" },
        unixSock: { type: "string" },
        tool: { type: "string" },
        cmd: { type: "string" },
        path: { type: "string" },
        content: { type: "string" },
        host: { type: "string" },
        port: { type: "number" },
        message: { type: "string" },
        idempotent: { type: "boolean" },
        vmRamGb: { type: "number" },
        vmCpus: { type: "number" }
      },
      required: ["action"],
      additionalProperties: false
    }
  },
  {
    name: "GetAgentQLedger",
    description:
      "Reads Agent Q's live QSymbolicStateLedger (epochIndex, verifiedFacts, falsifiedDeadEnds, activeHypotheses, subgoals, predictionCalibration) and <epoch_ledger> XML for a session.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" }
      },
      additionalProperties: false
    }
  },
  {
    name: "ListFastPathRules",
    description:
      "Lists all registered Agent Q Fast-Path & Reflex Response rules (R0 canned, R1 read-only lookups, R2 micro-classified), modes, and registered read-only lookup providers.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: "TestFastPathPrompt",
    description:
      "Dry-run evaluates a prompt against Agent Q's Fast-Path normalizer, #authority q_fastpath_admit gate, and rule registry without executing a turn.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string" },
        cwd: { type: "string" },
        conversationId: { type: "string" }
      },
      required: ["prompt"],
      additionalProperties: false
    }
  },
  {
    name: "RegisterFastPathRule",
    description:
      "Schema-validates, runs the >=100-case anti-hijack qualification suite, and registers a new declarative Agent Q Fast-Path rule (defaults to shadow mode unless promoteActive=true).",
    inputSchema: {
      type: "object",
      properties: {
        rule: { type: "object" },
        promoteActive: { type: "boolean" }
      },
      required: ["rule"],
      additionalProperties: false
    }
  },
  {
    name: "GetFastPathTelemetry",
    description:
      "Returns Agent Q Fast-Path hit counts, shadow counterfactual counts, estimated TTFT milliseconds saved, explicit escalations, and auto-demoted rules.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: "SynthesizeSessionInteraction",
    description:
      "Synthesizes a pointed multiple-choice Interaction ([ASK] digest draft) and secret-redacted supporting context from a session's QSymbolicStateLedger, enforcing #authority taint safety.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" },
        guidance: { type: "string" },
        channel: {
          type: "string",
          enum: ["in_app", "email", "slack", "sms", "mcp_push"]
        },
        sessionTainted: { type: "boolean" },
        confirmTaintedSend: { type: "boolean" }
      },
      additionalProperties: false
    }
  },
  {
    name: "ResolveSessionInteraction",
    description:
      "Folds a resolved stakeholder Interaction into Agent Q's compactionImmuneConstraints at an Epoch boundary and optionally resumes the session.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" },
        interactionId: { type: "string" },
        title: { type: "string" },
        prompt: { type: "string" },
        channel: {
          type: "string",
          enum: ["in_app", "email", "slack", "sms", "mcp_push"]
        },
        respondentLabel: { type: "string" },
        choiceId: { type: "string" },
        choiceLabel: { type: "string" },
        freeformText: { type: "string" },
        resumeNow: { type: "boolean" }
      },
      required: ["sessionId", "interactionId", "title", "prompt"],
      additionalProperties: false
    }
  },
  {
    name: "GetExternalDelegatesStatus",
    description:
      "Returns installation, authentication, version, quota, and warm-pool readiness status for sovereign external coding delegates (`antigravity` and `claude`).",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: "DelegateToExternalAgent",
    description:
      "Delegates a coding or review subtask to Google Antigravity (`antigravity`) or Claude Agent SDK (`claude`) under Agent Q's #authority taint gate, Class-E diff verification, and local `verifyCommand` check.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", enum: ["antigravity", "claude"] },
        prompt: { type: "string" },
        description: { type: "string" },
        mode: { type: "string", enum: ["read_only", "worktree_patch", "in_place"] },
        verifyCommand: { type: "string" },
        sessionId: { type: "string" },
        parentSessionId: { type: "string" },
        model: { type: "string" },
        effort: { type: "string", enum: ["low", "medium", "high", "max"] },
        maxBudgetUsd: { type: "number" }
      },
      required: ["target", "prompt"],
      additionalProperties: false
    }
  },
  {
    name: "SwarmStatus",
    description:
      "Returns live BEP 52 swarm summary, peer discovery telemetry (NAT/uTP/DHT/LSD/holepunch), redacted trackers, active/seeded torrents, and connected peers.",
    inputSchema: {
      type: "object",
      properties: {
        includePeers: { type: "boolean" },
        includeTorrents: { type: "boolean" }
      },
      additionalProperties: false
    }
  },
  {
    name: "SwarmInspectTorrent",
    description:
      "Returns full telemetry for a single active or seeded torrent matching torrent id, btmh, btih, piecesRoot, displayName, or filePath, along with its connected peers and redacted magnet URI.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" }
      },
      required: ["query"],
      additionalProperties: false
    }
  },
  {
    name: "SwarmSearchPirateFace",
    description:
      "Searches the PirateFace model swarm catalog (online and/or local offline index) for BEP 52 model torrents.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        offline: { type: "boolean" },
        syncIndex: { type: "boolean" }
      },
      required: ["query"],
      additionalProperties: false
    }
  },
  {
    name: "SwarmGetRepoInfo",
    description:
      "Fetches PirateFace repository metadata, available quants/files, seeders/leechers, and redacted magnet/webseed links for an ORG/MODEL repoId.",
    inputSchema: {
      type: "object",
      properties: {
        repoId: { type: "string" }
      },
      required: ["repoId"],
      additionalProperties: false
    }
  },
  {
    name: "SwarmDownload",
    description:
      "Starts a real BEP 52 swarm download into ~/.openagents/models/. If repoId is provided without magnet or torrentPath, resolves PirateFace repo info first.",
    inputSchema: {
      type: "object",
      properties: {
        magnet: { type: "string" },
        torrentPath: { type: "string" },
        repoId: { type: "string" },
        webseedUrl: { type: "string" },
        displayName: { type: "string" },
        pathInRepo: { type: "string" },
        sha256: { type: "string" }
      },
      additionalProperties: false
    }
  },
  {
    name: "SwarmControl",
    description:
      "Executes a live swarm control action (pause, resume, pauseAll, resumeAll, verify, reannounce, reannounceAll, detach) on active transfers and seeded torrents.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "pause",
            "resume",
            "pauseAll",
            "resumeAll",
            "verify",
            "reannounce",
            "reannounceAll",
            "detach"
          ]
        },
        torrentId: { type: "string" },
        filePath: { type: "string" }
      },
      required: ["action"],
      additionalProperties: false
    }
  },
  {
    name: "SwarmSetConfig",
    description:
      "Persists and immediately applies live BEP 52 swarm configuration (enabled, maxUploadMbps, maxDownloadMbps, hfFirst).",
    inputSchema: {
      type: "object",
      properties: {
        enabled: { type: "boolean" },
        maxUploadMbps: { type: "number" },
        maxDownloadMbps: { type: "number" },
        hfFirst: { type: "boolean" }
      },
      additionalProperties: false
    }
  },
  {
    name: "SwarmPublish",
    description:
      "Computes BEP 52 Merkle roots and previews (dryRun=true, default) or publishes (dryRun=false) local model weight files to PirateFace.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string" },
        files: { type: "array", items: { type: "string" } },
        quant: { type: "string" },
        revision: { type: "string" },
        license: { type: "string" },
        direct: { type: "boolean" },
        dryRun: { type: "boolean" }
      },
      required: ["repo", "files"],
      additionalProperties: false
    }
  },
  {
    name: "SwarmGetGlobalPyramid",
    description:
      "Fetches live PirateFace global swarm pyramid statistics and model category breakdowns.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  }
]

export const RECURSIVE_DELEGATION_BLOCKED_MCP_TOOLS: ReadonlySet<string> = new Set([
  "CreateSession",
  "CreateWorkspace",
  "DelegateToExternalAgent"
])

export const Q_CONTEXT_MCP_TOOLS: ReadonlyArray<HostControlMcpToolSpec> = [
  {
    name: "GetQSymbolicLedger",
    description:
      "Read-only snapshot of the parent Agent Q session's QSymbolicStateLedger (goal contract, compaction-immune constraints, confirmed invariants, active hypotheses, falsified dead-ends, and subgoals).",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" }
      },
      additionalProperties: false
    }
  },
  {
    name: "GetStepZeroBriefing",
    description:
      "Read-only snapshot of the parent Agent Q session's deterministic Step-Zero workspace/git/toolchain briefing.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" }
      },
      additionalProperties: false
    }
  },
  {
    name: "ListFalsifiedDeadEnds",
    description:
      "Read-only list of falsified approaches and counterexamples in the parent Agent Q session that MUST NOT be repeated.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" }
      },
      additionalProperties: false
    }
  }
]

export async function dispatchHostControlMcpTool(
  backend: HostControlMcpBackend,
  toolName: string,
  rawArgs: unknown,
  defaultWorkspaceDir: string
): Promise<unknown> {
  const args = asObj(rawArgs)
  switch (toolName) {
    case "WhoAmI":
      return await backend.whoAmI()
    case "ListRepositories":
      return { repositories: await backend.listRepositories() }
    case "ListModels":
      return { models: await backend.listModels() }
    case "ListWorkspaces":
      return {
        workspaces: await backend.listWorkspaces({
          includeArchived: args["includeArchived"] === true
        })
      }
    case "GetWorkspaces":
      return { workspaces: await backend.getWorkspaces(asStrArray(args["ids"])) }
    case "CreateWorkspace": {
      const repoRoot = asStr(args["repoRoot"]).trim()
      const name = asStr(args["name"]).trim()
      if (!repoRoot || !name) throw new Error("CreateWorkspace requires repoRoot and name")
      const harnessRaw = asStr(args["harness"]).trim()
      return await backend.createWorkspace({
        repoRoot,
        name,
        ...(asStr(args["branch"]).trim() ? { branch: asStr(args["branch"]).trim() } : {}),
        ...(asStr(args["setupScript"]).trim() ? { setupScript: asStr(args["setupScript"]).trim() } : {}),
        ...(asStr(args["initialPrompt"]).trim() ? { initialPrompt: asStr(args["initialPrompt"]).trim() } : {}),
        ...(harnessRaw === "agent-q" ||
        harnessRaw === "openagents" ||
        harnessRaw === "antigravity" ||
        harnessRaw === "claude"
          ? { harness: harnessRaw }
          : {})
      })
    }
    case "ArchiveWorkspaces":
      return await backend.archiveWorkspaces(asStrArray(args["ids"]))
    case "ListSessions":
      return {
        sessions: await backend.listSessions({
          ...(asStr(args["workspaceId"]).trim() ? { workspaceId: asStr(args["workspaceId"]).trim() } : {})
        })
      }
    case "GetSessions":
      return { sessions: await backend.getSessions(asStrArray(args["ids"])) }
    case "ListConnectedHosts": {
      const hosts = backend.listConnectedHosts ? await backend.listConnectedHosts() : []
      return { ok: true, hosts }
    }
    case "CreateSession": {
      const harnessRaw = asStr(args["harness"]).trim()
      const harness: "agent-q" | "openagents" | "antigravity" | "claude" =
        harnessRaw === "agent-q" || harnessRaw === "antigravity" || harnessRaw === "claude"
          ? harnessRaw
          : "openagents"
      return await backend.createSession({
        harness,
        ...(asStr(args["workspacePath"]).trim() ? { workspacePath: asStr(args["workspacePath"]).trim() } : {}),
        ...(asStr(args["title"]).trim() ? { title: asStr(args["title"]).trim() } : {}),
        ...(asStr(args["prompt"]).trim() ? { prompt: asStr(args["prompt"]).trim() } : {}),
        ...(asStr(args["model"]).trim() ? { model: asStr(args["model"]).trim() } : {}),
        ...(asStr(args["inferenceHost"]).trim() ? { inferenceHost: asStr(args["inferenceHost"]).trim() } : {}),
        ...(asStr(args["executionHost"]).trim() ? { executionHost: asStr(args["executionHost"]).trim() } : {}),
        ...(asStr(args["executionCwd"]).trim() ? { executionCwd: asStr(args["executionCwd"]).trim() } : {}),
        ...(typeof args["syncUi"] === "boolean" ? { syncUi: args["syncUi"] } : {})
      })
    }
    case "SendSessionMessage": {
      const sessionId = asStr(args["sessionId"]).trim()
      const message = asStr(args["message"]).trim()
      if (!sessionId || !message) throw new Error("SendSessionMessage requires sessionId and message")
      const mode = args["mode"] === "steer" ? "steer" : "queue"
      return await backend.sendSessionMessage({ sessionId, message, mode })
    }
    case "WaitForSessions": {
      const sessionIds = asStrArray(args["sessionIds"])
      const until = args["until"] === "anySettled" ? "anySettled" : "allSettled"
      const rawTimeout = typeof args["timeoutMs"] === "number" ? args["timeoutMs"] : 30_000
      const timeoutMs = Math.max(100, Math.min(MAX_WAIT_FOR_SESSIONS_TIMEOUT_MS, Math.floor(rawTimeout)))
      return await backend.waitForSessions({ sessionIds, until, timeoutMs })
    }
    case "ListSessionMessages": {
      const sessionId = asStr(args["sessionId"]).trim()
      const afterIndex = typeof args["afterIndex"] === "number" ? Math.max(-1, Math.floor(args["afterIndex"])) : -1
      const limit = typeof args["limit"] === "number" ? Math.max(1, Math.min(200, Math.floor(args["limit"]))) : 50
      return await backend.listSessionMessages({ sessionId, afterIndex, limit })
    }
    case "CancelSessions":
      return await backend.cancelSessions(asStrArray(args["ids"]))
    case "GetWorkspaceDiff":
      return await backend.getWorkspaceDiff({
        ...(asStr(args["workspacePath"]).trim() ? { workspacePath: asStr(args["workspacePath"]).trim() } : {}),
        statOnly: args["stat"] === true,
        ...(asStr(args["file"]).trim() ? { filePath: asStr(args["file"]).trim() } : {})
      })
    case "GetDiffComments":
      return {
        comments: await backend.getDiffComments({
          ...(asStr(args["repoRoot"]).trim() ? { repoRoot: asStr(args["repoRoot"]).trim() } : {}),
          ...(asStr(args["workspaceId"]).trim() ? { workspaceId: asStr(args["workspaceId"]).trim() } : {}),
          includeResolved: args["includeResolved"] === true
        })
      }
    case "DiffComment": {
      const filePath = asStr(args["filePath"]).trim()
      const body = asStr(args["body"]).trim()
      const line = typeof args["line"] === "number" ? Math.max(1, Math.floor(args["line"])) : 1
      if (!filePath || !body) throw new Error("DiffComment requires filePath and body")
      return await backend.addDiffComment({
        ...(asStr(args["repoRoot"]).trim() ? { repoRoot: asStr(args["repoRoot"]).trim() } : {}),
        ...(asStr(args["workspaceId"]).trim() ? { workspaceId: asStr(args["workspaceId"]).trim() } : {}),
        filePath,
        line,
        side: args["side"] === "LEFT" ? "LEFT" : "RIGHT",
        body
      })
    }
    case "SetTargetBranch": {
      const targetBranch = asStr(args["targetBranch"]).trim()
      if (!targetBranch || targetBranch.startsWith("-")) {
        throw new Error("Invalid targetBranch")
      }
      return await backend.setTargetBranch({
        ...(asStr(args["workspacePath"]).trim() ? { workspacePath: asStr(args["workspacePath"]).trim() } : {}),
        targetBranch
      })
    }
    case "NotifyUser":
      return await backend.notifyUser({
        title: asStr(args["title"]).trim() || "OpenAgents",
        body: asStr(args["body"]).trim()
      })
    case "RunLocalCommand": {
      if (!backend.runLocalCommand) {
        throw new Error("RunLocalCommand is not available: no paired Mac host connected.")
      }
      const command = asStr(args["command"]).trim()
      if (!command) throw new Error("RunLocalCommand requires command")
      const rawTimeout = typeof args["timeoutMs"] === "number" ? args["timeoutMs"] : 60_000
      const timeoutMs = Math.max(500, Math.min(15 * 60_000, Math.floor(rawTimeout)))
      const targetCwd = asStr(args["cwd"]).trim() || defaultWorkspaceDir
      const res = await backend.runLocalCommand({
        command,
        cwd: targetCwd,
        timeoutMs,
        ...(asStr(args["reason"]).trim() ? { reason: asStr(args["reason"]).trim() } : {})
      })
      if (!res.approved) {
        return {
          approved: false,
          exitCode: null,
          timedOut: false,
          output: "User declined RunLocalCommand request."
        }
      }
      const spilled = await spillLargeLocalCommandOutput({
        workspaceDir: defaultWorkspaceDir,
        rawOutput: res.output
      })
      return {
        approved: true,
        exitCode: res.exitCode,
        timedOut: res.timedOut,
        truncated: spilled.truncated,
        output: spilled.text,
        ...(spilled.spilledPath ? { spilledPath: spilled.spilledPath } : {})
      }
    }
    case "GetOpenAgentsOsStatus":
      return backend.getOpenAgentsOsStatus
        ? await backend.getOpenAgentsOsStatus()
        : await queryOpenAgentsOsStatus()
    case "OpenAgentsOsVmmControl": {
      const actionRaw = asStr(args["action"]).trim()
      if (
        actionRaw !== "list_runs" &&
        actionRaw !== "order_run" &&
        actionRaw !== "read_run_events" &&
        actionRaw !== "stop_run"
      ) {
        throw new Error(
          "OpenAgentsOsVmmControl requires action in {list_runs, order_run, read_run_events, stop_run}"
        )
      }
      const input: OpenAgentsOsVmmControlInput = {
        action: actionRaw,
        ...(asStr(args["stateDir"]).trim() ? { stateDir: asStr(args["stateDir"]).trim() } : {}),
        ...(asStr(args["runId"]).trim() ? { runId: asStr(args["runId"]).trim() } : {}),
        ...(asStr(args["vmId"]).trim() ? { vmId: asStr(args["vmId"]).trim() } : {}),
        ...(typeof args["cid"] === "number" && Number.isFinite(args["cid"])
          ? { cid: Math.trunc(args["cid"]) }
          : {}),
        ...(asStr(args["unixSock"]).trim() ? { unixSock: asStr(args["unixSock"]).trim() } : {}),
        ...(asStr(args["tool"]).trim() ? { tool: asStr(args["tool"]).trim() } : {}),
        ...(typeof args["cmd"] === "string" ? { cmd: args["cmd"] } : {}),
        ...(typeof args["path"] === "string" ? { path: args["path"] } : {}),
        ...(typeof args["content"] === "string" ? { content: args["content"] } : {}),
        ...(asStr(args["host"]).trim() ? { host: asStr(args["host"]).trim() } : {}),
        ...(typeof args["port"] === "number" && Number.isFinite(args["port"])
          ? { port: Math.trunc(args["port"]) }
          : {}),
        ...(typeof args["message"] === "string" ? { message: args["message"] } : {}),
        ...(args["idempotent"] === true ? { idempotent: true } : {}),
        ...(typeof args["vmRamGb"] === "number" && Number.isFinite(args["vmRamGb"])
          ? { vmRamGb: Math.trunc(args["vmRamGb"]) }
          : {}),
        ...(typeof args["vmCpus"] === "number" && Number.isFinite(args["vmCpus"])
          ? { vmCpus: Math.trunc(args["vmCpus"]) }
          : {})
      }
      if (backend.openAgentsOsVmmControl) {
        return await backend.openAgentsOsVmmControl(input)
      }
      const client = new OpenAgentsOsVmmClient({
        ...(input.stateDir ? { stateDir: input.stateDir } : {})
      })
      if (input.action === "list_runs") {
        return await client.listRuns({ ...(input.stateDir ? { stateDir: input.stateDir } : {}) })
      }
      if (!input.runId) {
        throw new Error(`OpenAgentsOsVmmControl action "${input.action}" requires runId`)
      }
      if (input.action === "read_run_events") {
        return await client.readRunEvents({
          runId: input.runId,
          ...(input.stateDir ? { stateDir: input.stateDir } : {})
        })
      }
      if (input.action === "stop_run") {
        return await client.stopRun({
          runId: input.runId,
          ...(input.stateDir ? { stateDir: input.stateDir } : {})
        })
      }
      if (!input.tool) {
        throw new Error('OpenAgentsOsVmmControl action "order_run" requires tool')
      }
      return await client.orderRun({
        runId: input.runId,
        tool: input.tool,
        ...(input.stateDir ? { stateDir: input.stateDir } : {}),
        ...(input.vmId ? { vmId: input.vmId } : {}),
        ...(input.cid !== undefined ? { cid: input.cid } : {}),
        ...(input.unixSock ? { unixSock: input.unixSock } : {}),
        ...(input.cmd !== undefined ? { cmd: input.cmd } : {}),
        ...(input.path !== undefined ? { path: input.path } : {}),
        ...(input.content !== undefined ? { content: input.content } : {}),
        ...(input.host ? { host: input.host } : {}),
        ...(input.port !== undefined ? { port: input.port } : {}),
        ...(input.message !== undefined ? { message: input.message } : {}),
        ...(input.idempotent !== undefined ? { idempotent: input.idempotent } : {}),
        ...(input.vmRamGb !== undefined ? { vmRamGb: input.vmRamGb } : {}),
        ...(input.vmCpus !== undefined ? { vmCpus: input.vmCpus } : {})
      })
    }
    case "GetAgentQLedger": {
      if (!backend.getAgentQLedger) {
        return { ok: false, error: "GetAgentQLedger is not configured on this host." }
      }
      const sid = asStr(args["sessionId"]).trim()
      return await backend.getAgentQLedger({
        ...(sid ? { sessionId: sid } : {})
      })
    }
    case "ListFastPathRules": {
      if (!backend.listFastPathRules) {
        return { ok: false, error: "ListFastPathRules is not configured on this host." }
      }
      return await backend.listFastPathRules()
    }
    case "TestFastPathPrompt": {
      if (!backend.testFastPathPrompt) {
        return { ok: false, error: "TestFastPathPrompt is not configured on this host." }
      }
      const promptText = asStr(args["prompt"]).trim()
      if (!promptText) {
        return { ok: false, error: "TestFastPathPrompt requires a non-empty prompt." }
      }
      const cwd = asStr(args["cwd"]).trim()
      const conversationId = asStr(args["conversationId"]).trim()
      return await backend.testFastPathPrompt({
        prompt: promptText,
        ...(cwd ? { cwd } : {}),
        ...(conversationId ? { conversationId } : {})
      })
    }
    case "RegisterFastPathRule": {
      if (!backend.registerFastPathRule) {
        return { ok: false, error: "RegisterFastPathRule is not configured on this host." }
      }
      return await backend.registerFastPathRule({
        rule: args["rule"],
        promoteActive: args["promoteActive"] === true
      })
    }
    case "GetFastPathTelemetry": {
      if (!backend.getFastPathTelemetry) {
        return { ok: false, error: "GetFastPathTelemetry is not configured on this host." }
      }
      return await backend.getFastPathTelemetry()
    }
    case "SynthesizeSessionInteraction": {
      if (!backend.synthesizeSessionInteraction) {
        return { ok: false, error: "SynthesizeSessionInteraction is not configured on this host." }
      }
      const sid = asStr(args["sessionId"]).trim()
      const guidance = asStr(args["guidance"]).trim()
      const rawCh = asStr(args["channel"]).trim()
      const channel =
        rawCh === "in_app" ||
        rawCh === "email" ||
        rawCh === "slack" ||
        rawCh === "sms" ||
        rawCh === "mcp_push"
          ? rawCh
          : undefined
      return await backend.synthesizeSessionInteraction({
        ...(sid ? { sessionId: sid } : {}),
        ...(guidance ? { guidance } : {}),
        ...(channel ? { channel } : {}),
        ...(typeof args["sessionTainted"] === "boolean"
          ? { sessionTainted: args["sessionTainted"] }
          : {}),
        ...(typeof args["confirmTaintedSend"] === "boolean"
          ? { confirmTaintedSend: args["confirmTaintedSend"] }
          : {})
      })
    }
    case "ResolveSessionInteraction": {
      if (!backend.resolveSessionInteraction) {
        return { ok: false, error: "ResolveSessionInteraction is not configured on this host." }
      }
      const sessionId = asStr(args["sessionId"]).trim()
      const interactionId = asStr(args["interactionId"]).trim()
      const title = asStr(args["title"]).trim()
      const prompt = asStr(args["prompt"]).trim()
      if (!sessionId || !interactionId || !title || !prompt) {
        throw new Error(
          "ResolveSessionInteraction requires sessionId, interactionId, title, and prompt"
        )
      }
      const rawCh = asStr(args["channel"]).trim()
      const channel =
        rawCh === "email" ||
        rawCh === "slack" ||
        rawCh === "sms" ||
        rawCh === "mcp_push"
          ? rawCh
          : "in_app"
      const respondentLabel = asStr(args["respondentLabel"]).trim() || "Stakeholder"
      const choiceId = asStr(args["choiceId"]).trim()
      const choiceLabel = asStr(args["choiceLabel"]).trim()
      const freeformText = asStr(args["freeformText"]).trim()
      return await backend.resolveSessionInteraction({
        sessionId,
        interactionId,
        title,
        prompt,
        channel,
        respondentLabel,
        ...(choiceId ? { choiceId } : {}),
        ...(choiceLabel ? { choiceLabel } : {}),
        ...(freeformText ? { freeformText } : {}),
        ...(typeof args["resumeNow"] === "boolean" ? { resumeNow: args["resumeNow"] } : {})
      })
    }
    case "GetExternalDelegatesStatus": {
      if (!backend.getExternalDelegatesStatus) {
        return { ok: false, error: "External delegates status is not configured on this host." }
      }
      return await backend.getExternalDelegatesStatus()
    }
    case "DelegateToExternalAgent": {
      if (!backend.delegateToExternalAgent) {
        return { ok: false, error: "DelegateToExternalAgent is not configured on this host." }
      }
      const rawTarget = asStr(args["target"]).trim().toLowerCase()
      const target = rawTarget === "antigravity" || rawTarget === "agy" ? "antigravity" : rawTarget === "claude" ? "claude" : null
      const prompt = asStr(args["prompt"]).trim()
      if (!target || !prompt) {
        throw new Error("DelegateToExternalAgent requires target ('antigravity' | 'claude') and prompt")
      }
      const description = asStr(args["description"]).trim()
      const rawMode = asStr(args["mode"]).trim()
      const mode =
        rawMode === "read_only" || rawMode === "worktree_patch" || rawMode === "in_place"
          ? rawMode
          : undefined
      const verifyCommand = asStr(args["verifyCommand"]).trim()
      const sessionId = asStr(args["sessionId"]).trim()
      const parentSessionId = asStr(args["parentSessionId"]).trim()
      const model = asStr(args["model"]).trim()
      const rawEffort = asStr(args["effort"]).trim()
      const effort =
        rawEffort === "low" || rawEffort === "medium" || rawEffort === "high" || rawEffort === "max"
          ? rawEffort
          : undefined
      const maxBudgetUsd =
        typeof args["maxBudgetUsd"] === "number" && Number.isFinite(args["maxBudgetUsd"])
          ? args["maxBudgetUsd"]
          : undefined
      return await backend.delegateToExternalAgent({
        target,
        prompt,
        ...(description ? { description } : {}),
        ...(mode ? { mode } : {}),
        ...(verifyCommand ? { verifyCommand } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(parentSessionId ? { parentSessionId } : {}),
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(maxBudgetUsd !== undefined ? { maxBudgetUsd } : {})
      })
    }
    case "SwarmStatus": {
      if (!backend.swarmStatus) {
        return { ok: false, error: "SwarmStatus is not configured on this host." }
      }
      const res = await backend.swarmStatus({
        ...(typeof args["includePeers"] === "boolean" ? { includePeers: args["includePeers"] } : {}),
        ...(typeof args["includeTorrents"] === "boolean"
          ? { includeTorrents: args["includeTorrents"] }
          : {})
      })
      return redactSwarmMcpPayload(res)
    }
    case "SwarmInspectTorrent": {
      if (!backend.swarmInspectTorrent) {
        return { ok: false, error: "SwarmInspectTorrent is not configured on this host." }
      }
      const query = asStr(args["query"]).trim()
      if (!query || /[\r\n\0]/.test(query)) {
        throw new Error("SwarmInspectTorrent requires a non-empty query without control characters")
      }
      return redactSwarmMcpPayload(await backend.swarmInspectTorrent({ query }))
    }
    case "SwarmSearchPirateFace": {
      if (!backend.swarmSearchPirateFace) {
        return { ok: false, error: "SwarmSearchPirateFace is not configured on this host." }
      }
      const query = asStr(args["query"]).trim()
      if (!query || query.length > 160 || /[\r\n\0]/.test(query)) {
        throw new Error(
          "SwarmSearchPirateFace requires a non-empty query (<= 160 printable characters)"
        )
      }
      return redactSwarmMcpPayload(
        await backend.swarmSearchPirateFace({
          query,
          ...(typeof args["offline"] === "boolean" ? { offline: args["offline"] } : {}),
          ...(typeof args["syncIndex"] === "boolean" ? { syncIndex: args["syncIndex"] } : {})
        })
      )
    }
    case "SwarmGetRepoInfo": {
      if (!backend.swarmGetRepoInfo) {
        return { ok: false, error: "SwarmGetRepoInfo is not configured on this host." }
      }
      const repoId = asStr(args["repoId"]).trim()
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(repoId)) {
        throw new Error("SwarmGetRepoInfo requires repoId in ORG/MODEL format")
      }
      return redactSwarmMcpPayload(await backend.swarmGetRepoInfo({ repoId }))
    }
    case "SwarmDownload": {
      if (!backend.swarmDownload) {
        return { ok: false, error: "SwarmDownload is not configured on this host." }
      }
      const magnet = asStr(args["magnet"]).trim()
      const torrentPath = asStr(args["torrentPath"]).trim()
      const repoId = asStr(args["repoId"]).trim()
      const webseedUrl = asStr(args["webseedUrl"]).trim()
      const displayName = asStr(args["displayName"]).trim()
      const pathInRepo = asStr(args["pathInRepo"]).trim()
      const sha256 = asStr(args["sha256"]).trim().toLowerCase()
      if (!magnet && !torrentPath && !repoId && !webseedUrl) {
        throw new Error(
          "SwarmDownload requires at least one of magnet, torrentPath, repoId, or webseedUrl"
        )
      }
      if (magnet && !magnet.toLowerCase().startsWith("magnet:?")) {
        throw new Error("SwarmDownload magnet must start with magnet:?")
      }
      if (webseedUrl && !/^https?:\/\//i.test(webseedUrl)) {
        throw new Error("SwarmDownload webseedUrl must use https:// or http://")
      }
      if (sha256 && !/^[0-9a-f]{64}$/.test(sha256)) {
        throw new Error("SwarmDownload sha256 must be 64 hex characters")
      }
      if (
        [magnet, torrentPath, repoId, webseedUrl, displayName, pathInRepo].some(
          (v) => v.length > 0 && /[\r\n\0]/.test(v)
        )
      ) {
        throw new Error("SwarmDownload fields must not contain control characters")
      }
      return redactSwarmMcpPayload(
        await backend.swarmDownload({
          ...(magnet ? { magnet } : {}),
          ...(torrentPath ? { torrentPath } : {}),
          ...(repoId ? { repoId } : {}),
          ...(webseedUrl ? { webseedUrl } : {}),
          ...(displayName ? { displayName } : {}),
          ...(pathInRepo ? { pathInRepo } : {}),
          ...(sha256 ? { sha256 } : {})
        })
      )
    }
    case "SwarmControl": {
      if (!backend.swarmControl) {
        return { ok: false, error: "SwarmControl is not configured on this host." }
      }
      const actionRaw = asStr(args["action"]).trim() as SwarmControlAction
      if (!SWARM_CONTROL_ACTIONS.has(actionRaw)) {
        throw new Error(
          "SwarmControl requires action in {pause, resume, pauseAll, resumeAll, verify, reannounce, reannounceAll, detach}"
        )
      }
      const torrentId = asStr(args["torrentId"]).trim()
      const filePath = asStr(args["filePath"]).trim()
      const isGlobal =
        actionRaw === "pauseAll" || actionRaw === "resumeAll" || actionRaw === "reannounceAll"
      if (!isGlobal && !torrentId && !filePath) {
        throw new Error(`SwarmControl action "${actionRaw}" requires torrentId or filePath`)
      }
      if ((torrentId && /[\r\n\0]/.test(torrentId)) || (filePath && /[\r\n\0]/.test(filePath))) {
        throw new Error("SwarmControl target contains invalid control characters")
      }
      return redactSwarmMcpPayload(
        await backend.swarmControl({
          action: actionRaw,
          ...(torrentId ? { torrentId } : {}),
          ...(filePath ? { filePath } : {})
        })
      )
    }
    case "SwarmSetConfig": {
      if (!backend.swarmSetConfig) {
        return { ok: false, error: "SwarmSetConfig is not configured on this host." }
      }
      const enabled = typeof args["enabled"] === "boolean" ? args["enabled"] : undefined
      const hfFirst = typeof args["hfFirst"] === "boolean" ? args["hfFirst"] : undefined
      const rawUp = args["maxUploadMbps"]
      const rawDown = args["maxDownloadMbps"]
      let maxUploadMbps: number | undefined
      if (rawUp !== undefined) {
        if (typeof rawUp !== "number" || !Number.isFinite(rawUp) || rawUp < 0) {
          throw new Error("SwarmSetConfig maxUploadMbps must be a finite number >= 0")
        }
        maxUploadMbps = rawUp
      }
      let maxDownloadMbps: number | undefined
      if (rawDown !== undefined) {
        if (typeof rawDown !== "number" || !Number.isFinite(rawDown) || rawDown < 0) {
          throw new Error("SwarmSetConfig maxDownloadMbps must be a finite number >= 0")
        }
        maxDownloadMbps = rawDown
      }
      return redactSwarmMcpPayload(
        await backend.swarmSetConfig({
          ...(enabled !== undefined ? { enabled } : {}),
          ...(maxUploadMbps !== undefined ? { maxUploadMbps } : {}),
          ...(maxDownloadMbps !== undefined ? { maxDownloadMbps } : {}),
          ...(hfFirst !== undefined ? { hfFirst } : {})
        })
      )
    }
    case "SwarmPublish": {
      if (!backend.swarmPublish) {
        return { ok: false, error: "SwarmPublish is not configured on this host." }
      }
      const repo = asStr(args["repo"]).trim()
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(repo)) {
        throw new Error("SwarmPublish requires repo in ORG/MODEL format")
      }
      const files = asStrArray(args["files"]).map((p) => p.trim())
      if (files.length === 0 || files.length > 16 || files.some((p) => /[\r\n\0]/.test(p))) {
        throw new Error("SwarmPublish requires 1 to 16 valid local file paths")
      }
      const quant = asStr(args["quant"]).trim()
      const revision = asStr(args["revision"]).trim()
      const license = asStr(args["license"]).trim()
      if ([quant, revision, license].some((v) => v.length > 0 && /[\r\n\0]/.test(v))) {
        throw new Error("SwarmPublish metadata fields must not contain control characters")
      }
      const dryRun = args["dryRun"] === false ? false : true
      return redactSwarmMcpPayload(
        await backend.swarmPublish({
          repo,
          files,
          ...(quant ? { quant } : {}),
          ...(revision ? { revision } : {}),
          ...(license ? { license } : {}),
          ...(typeof args["direct"] === "boolean" ? { direct: args["direct"] } : {}),
          dryRun
        })
      )
    }
    case "SwarmGetGlobalPyramid": {
      if (!backend.swarmGetGlobalPyramid) {
        return { ok: false, error: "SwarmGetGlobalPyramid is not configured on this host." }
      }
      return redactSwarmMcpPayload(await backend.swarmGetGlobalPyramid())
    }
    default:
      throw new Error(`Unknown OpenAgents host control MCP tool: ${toolName}`)
  }
}

export async function dispatchQContextMcpTool(
  backend: HostControlMcpBackend,
  toolName: string,
  rawArgs: unknown,
  defaultSessionId?: string
): Promise<unknown> {
  const args = asObj(rawArgs)
  const sid = asStr(args["sessionId"]).trim() || (defaultSessionId?.trim() ?? "")
  const sessionArg = sid ? { sessionId: sid } : {}

  switch (toolName) {
    case "GetQSymbolicLedger": {
      if (!backend.getAgentQLedger) {
        return { ok: false, error: "Agent Q symbolic ledger is not configured on this host." }
      }
      return await backend.getAgentQLedger(sessionArg)
    }
    case "GetStepZeroBriefing": {
      if (backend.getAgentQStepZeroBriefing) {
        return await backend.getAgentQStepZeroBriefing(sessionArg)
      }
      return { ok: true, sessionId: sid || null, stepZeroBriefing: null }
    }
    case "ListFalsifiedDeadEnds": {
      if (backend.listAgentQFalsifiedDeadEnds) {
        return await backend.listAgentQFalsifiedDeadEnds(sessionArg)
      }
      if (backend.getAgentQLedger) {
        const ledgerRaw = await backend.getAgentQLedger(sessionArg)
        const rec = asObj(ledgerRaw)
        const innerLedger = asObj(rec["ledger"]) ?? rec
        return {
          ok: true,
          sessionId: sid || null,
          falsifiedDeadEnds: Array.isArray(innerLedger["falsifiedDeadEnds"])
            ? innerLedger["falsifiedDeadEnds"]
            : []
        }
      }
      return { ok: true, sessionId: sid || null, falsifiedDeadEnds: [] }
    }
    default:
      throw new Error(`Unknown read-only q-context MCP tool: ${toolName}`)
  }
}
