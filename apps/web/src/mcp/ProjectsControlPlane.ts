import { Data, Effect, Layer, Schema } from "effect"
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai"
import { GitHubPrError, GitHubPrService } from "../server/GitHubPrService.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import {
  applyMemoryInstruction,
  ProjectWorkspaceStore
} from "../server/ProjectWorkspaceStore.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { executeWithSideEffectOutbox } from "../server/SideEffectOutbox.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { ProposedPlanTask } from "@openagentsinc/shared/coordinator-planning.ts"
import {
  MemoryChainVerificationSchema,
  MemoryForgetReceiptSchema,
  MemoryReviseReasonSchema,
  MemoryScopeSchema,
  MemorySearchResultSchema,
  MemorySourceKindSchema,
  MemoryWriteReceiptSchema
} from "@openagentsinc/shared/memory-ledger.ts"
import {
  CoordinatorMessageResponse,
  EffortLevel,
  LibraryItemKind,
  ProjectConnector,
  ProjectLibraryItem,
  ProjectPullRequest,
  ProjectRecord,
  ProjectRoutine,
  ProjectThreadSummary,
  ProjectVisibility,
  ProjectWorkspaceBundle,
  PullRequestStatus,
  RoutineOverlapPolicy,
  ThreadExecutionTarget,
  ThreadTriageState
} from "@openagentsinc/shared/teams-projects.ts"
import { McpCredentialVault } from "./CredentialVault.ts"
import { McpGateway } from "./Gateway.ts"
import { McpCurrentAccount, PROJECTS_MCP_WRITE_TOOLS } from "./OAuthServer.ts"
import { withMcpSpan } from "./Telemetry.ts"

export { PROJECTS_MCP_WRITE_TOOLS }

/**
 * Projects v2 Control Plane MCP `2026-07-28` surface:
 *  - 31 typed tools covering Projects CRUD/Workspace, Coordinator & Threads,
 *    Pull Requests/CI sync & merge, Library/Artifacts/Comments, Routines,
 *    Project Memory + Hash-Chained Memory Ledger (#14172), and Project MCP Connectors.
 *  - 1 static resource (`openagents://projects`) + 5 parameterized resource templates
 *    (`openagents://projects/{projectId}/{workspace,memory,prs,library,routines}`)
 *    with live `projectId` completions.
 *  - `project_triage` MCP prompt.
 *
 * All Projects v2 stores are resolved via `Effect.serviceOption` so minimal
 * control-plane harnesses remain backward compatible while full servers
 * (`entry.server.ts`, `stdioEntry.ts`) get every capability live.
 */

// ---- Auxiliary Output Schemas ----

const ConnectorHealthSchema = Schema.Struct({
  connectorId: Schema.String,
  state: Schema.Literals(["closed", "open", "half_open"]),
  consecutiveFailures: Schema.Number,
  totalFailures: Schema.Number,
  totalSuccesses: Schema.Number,
  lastError: Schema.optional(Schema.String),
  lastFailureAtMs: Schema.optional(Schema.Number),
  lastSuccessAtMs: Schema.optional(Schema.Number),
  openedAtMs: Schema.optional(Schema.Number),
  nextProbeAtMs: Schema.optional(Schema.Number)
})

const VaultConnectorWithHealthSchema = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  name: Schema.String,
  url: Schema.String,
  enabled: Schema.Boolean,
  authMode: Schema.Literals(["oauth", "bearer", "none"]),
  hasBearerToken: Schema.Boolean,
  hasOAuthToken: Schema.Boolean,
  oauthIssuer: Schema.optional(Schema.String),
  oauthScopes: Schema.Array(Schema.String),
  oauthExpiresAtMs: Schema.optional(Schema.Number),
  clientId: Schema.optional(Schema.String),
  scopes: Schema.Array(Schema.String),
  protocolPreference: Schema.Literals(["2026-07-28", "auto"]),
  deferTools: Schema.Boolean,
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number,
  health: Schema.optional(ConnectorHealthSchema)
})

const GatewayAuthRequiredSchema = Schema.Struct({
  status: Schema.Literal("auth_required"),
  connectorId: Schema.String,
  connectorName: Schema.String,
  authorizeUrl: Schema.String,
  state: Schema.String,
  issuer: Schema.String,
  resourceUri: Schema.String,
  scopes: Schema.Array(Schema.String),
  reason: Schema.String
})

const GatewayToolDescriptorSchema = Schema.Struct({
  connectorId: Schema.String,
  connectorName: Schema.String,
  qualifiedName: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.String),
  inputSchema: Schema.Unknown,
  outputSchema: Schema.optional(Schema.Unknown),
  annotations: Schema.optional(Schema.Unknown),
  protocolVersion: Schema.String
})

// ---- 1. Projects & Workspace Tools ----

const ListProjectsTool = Tool.make("list_projects", {
  description: "List OpenAgents Projects accessible to the authenticated account (personal and team projects).",
  parameters: Schema.Struct({
    team_id: Schema.optional(Schema.String),
    include_archived: Schema.optional(Schema.Boolean)
  }),
  success: Schema.Struct({
    projects: Schema.Array(ProjectRecord)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const CreateProjectTool = Tool.make("create_project", {
  description: "Create a new OpenAgents Project workspace with optional repository, goal, instructions, and coordinator settings.",
  parameters: Schema.Struct({
    name: Schema.String,
    team_id: Schema.optional(Schema.NullOr(Schema.String)),
    icon: Schema.optional(Schema.String),
    description: Schema.optional(Schema.String),
    goal: Schema.optional(Schema.String),
    github_repo: Schema.optional(Schema.String),
    instructions: Schema.optional(Schema.String),
    default_environment_id: Schema.optional(Schema.NullOr(Schema.String)),
    default_model: Schema.optional(Schema.NullOr(Schema.String)),
    coordinator_model: Schema.optional(Schema.NullOr(Schema.String)),
    coordinator_effort: Schema.optional(EffortLevel),
    thread_model: Schema.optional(Schema.NullOr(Schema.String)),
    thread_effort: Schema.optional(EffortLevel),
    max_concurrent_threads: Schema.optional(Schema.Number),
    plan_before_start: Schema.optional(Schema.Boolean),
    auto_continue_on_limit_reset: Schema.optional(Schema.Boolean),
    paused: Schema.optional(Schema.Boolean),
    memory_doc: Schema.optional(Schema.String),
    default_tools: Schema.optional(Schema.Array(Schema.String)),
    visibility: Schema.optional(ProjectVisibility),
    pinned: Schema.optional(Schema.Boolean)
  }),
  success: Schema.Struct({
    project: ProjectRecord,
    url: Schema.String
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const UpdateProjectTool = Tool.make("update_project", {
  description: "Patch an existing OpenAgents Project (name, goal, instructions, coordinator/thread defaults, paused/archived/pinned state).",
  parameters: Schema.Struct({
    project_id: Schema.String,
    name: Schema.optional(Schema.String),
    icon: Schema.optional(Schema.String),
    description: Schema.optional(Schema.String),
    goal: Schema.optional(Schema.String),
    github_repo: Schema.optional(Schema.String),
    instructions: Schema.optional(Schema.String),
    default_environment_id: Schema.optional(Schema.NullOr(Schema.String)),
    default_model: Schema.optional(Schema.NullOr(Schema.String)),
    coordinator_model: Schema.optional(Schema.NullOr(Schema.String)),
    coordinator_effort: Schema.optional(EffortLevel),
    thread_model: Schema.optional(Schema.NullOr(Schema.String)),
    thread_effort: Schema.optional(EffortLevel),
    max_concurrent_threads: Schema.optional(Schema.Number),
    plan_before_start: Schema.optional(Schema.Boolean),
    auto_continue_on_limit_reset: Schema.optional(Schema.Boolean),
    paused: Schema.optional(Schema.Boolean),
    memory_doc: Schema.optional(Schema.String),
    default_tools: Schema.optional(Schema.Array(Schema.String)),
    visibility: Schema.optional(ProjectVisibility),
    pinned: Schema.optional(Schema.Boolean),
    archived: Schema.optional(Schema.Boolean)
  }),
  success: Schema.Struct({
    project: ProjectRecord,
    url: Schema.String
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const DeleteProjectTool = Tool.make("delete_project", {
  description: "Permanently remove an OpenAgents Project.",
  parameters: Schema.Struct({
    project_id: Schema.String
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    projectId: Schema.String
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const GetProjectWorkspaceTool = Tool.make("get_project_workspace", {
  description: "Fetch the complete Projects v2 workspace bundle: project metadata, coordinator conversation ID, threads, PRs, library items, routines, connectors, activity feed, and usage counts.",
  parameters: Schema.Struct({
    project_id: Schema.String
  }),
  success: Schema.Struct({
    workspace: ProjectWorkspaceBundle,
    url: Schema.String
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

// ---- 2. Coordinator & Threads Tools ----

const ProjectCoordinatorMessageTool = Tool.make("project_coordinator_message", {
  description: "Send a message to the Project Coordinator. Depending on intent and project settings, the Coordinator replies directly, proposes a multi-thread plan, spawns worker threads, routes follow-ups, updates memory, or creates routines.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    text: Schema.String,
    execution_target: Schema.optional(ThreadExecutionTarget),
    desktop_host_id: Schema.optional(Schema.String),
    skip_plan: Schema.optional(Schema.Boolean)
  }),
  success: CoordinatorMessageResponse,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

const ProjectLaunchPlanTool = Tool.make("project_launch_plan", {
  description: "Approve and launch a Coordinator proposed multi-thread plan (spawns parallel worker threads for the selected tasks).",
  parameters: Schema.Struct({
    project_id: Schema.String,
    tasks: Schema.Array(ProposedPlanTask)
  }),
  success: CoordinatorMessageResponse,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

const ListProjectThreadsTool = Tool.make("list_project_threads", {
  description: "List worker threads in an OpenAgents Project, optionally filtered by triage state.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    triage_state: Schema.optional(ThreadTriageState)
  }),
  success: Schema.Struct({
    projectId: Schema.String,
    coordinatorConversationId: Schema.String,
    threads: Schema.Array(ProjectThreadSummary)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const AnswerProjectThreadTool = Tool.make("answer_project_thread", {
  description: "Send a quick answer to a blocked project worker thread (`waiting_on_user`) to unblock and resume its turn.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    thread_id: Schema.String,
    answer: Schema.String
  }),
  success: Schema.Struct({
    thread: ProjectThreadSummary
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

const UpdateProjectThreadTool = Tool.make("update_project_thread", {
  description: "Update a project worker thread's metadata, triage state, progress, or read flag.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    thread_id: Schema.String,
    title: Schema.optional(Schema.String),
    branch_name: Schema.optional(Schema.String),
    triage_state: Schema.optional(ThreadTriageState),
    triage_summary: Schema.optional(Schema.String),
    blocked_question: Schema.optional(Schema.NullOr(Schema.String)),
    progress_done: Schema.optional(Schema.Number),
    progress_total: Schema.optional(Schema.Number),
    unread: Schema.optional(Schema.Boolean)
  }),
  success: Schema.Struct({
    thread: ProjectThreadSummary
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

// ---- 3. Pull Requests & CI Automation Tools ----

const ListProjectPrsTool = Tool.make("list_project_prs", {
  description: "List pull requests tracked in an OpenAgents Project, optionally filtered by status.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    status: Schema.optional(PullRequestStatus)
  }),
  success: Schema.Struct({
    projectId: Schema.String,
    pullRequests: Schema.Array(ProjectPullRequest)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const SyncProjectPrsTool = Tool.make("sync_project_prs", {
  description: "Synchronize open project pull requests and CI check statuses from GitHub, evaluating auto-fix CI and auto-merge directives.",
  parameters: Schema.Struct({
    project_id: Schema.String
  }),
  success: Schema.Struct({
    projectId: Schema.String,
    prs: Schema.Array(ProjectPullRequest),
    syncedCount: Schema.Number,
    autoFixedPrIds: Schema.Array(Schema.String),
    autoMergedPrIds: Schema.Array(Schema.String),
    errors: Schema.Array(
      Schema.Struct({
        prId: Schema.String,
        message: Schema.String
      })
    )
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

const MergeProjectPrTool = Tool.make("merge_project_pr", {
  description: "Merge a tracked project pull request directly on GitHub (via side-effect outbox when tied to a turn) and mark it merged in the project workspace.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    pr_id: Schema.String,
    merge_method: Schema.optional(Schema.Literals(["squash", "merge", "rebase"])),
    commit_title: Schema.optional(Schema.String),
    idempotency_key: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    pr: Schema.NullOr(ProjectPullRequest),
    sha: Schema.NullOr(Schema.String),
    message: Schema.String
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

// ---- 4. Library, Artifacts & Comments Tools ----

const ListProjectLibraryTool = Tool.make("list_project_library", {
  description: "List documents, uploads, and agent artifacts stored in a project's Library.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    kind: Schema.optional(LibraryItemKind),
    folder: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    projectId: Schema.String,
    items: Schema.Array(ProjectLibraryItem)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const AddProjectLibraryItemTool = Tool.make("add_project_library_item", {
  description: "Create or update an artifact or document in a project's Library.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    id: Schema.optional(Schema.String),
    kind: Schema.optional(LibraryItemKind),
    folder: Schema.optional(Schema.String),
    title: Schema.String,
    mime_type: Schema.optional(Schema.String),
    content: Schema.String,
    summary: Schema.optional(Schema.String),
    source_conversation_id: Schema.optional(Schema.NullOr(Schema.String)),
    pinned: Schema.optional(Schema.Boolean)
  }),
  success: Schema.Struct({
    item: ProjectLibraryItem
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const CommentProjectLibraryItemTool = Tool.make("comment_project_library_item", {
  description: "Add a comment to a project Library artifact or upload.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    item_id: Schema.String,
    text: Schema.String
  }),
  success: Schema.Struct({
    item: ProjectLibraryItem
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const DeleteProjectLibraryItemTool = Tool.make("delete_project_library_item", {
  description: "Delete an item from a project's Library.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    item_id: Schema.String
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    itemId: Schema.String
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

// ---- 5. Routines Tools ----

const ListProjectRoutinesTool = Tool.make("list_project_routines", {
  description: "List scheduled Routines configured on an OpenAgents Project.",
  parameters: Schema.Struct({
    project_id: Schema.String
  }),
  success: Schema.Struct({
    projectId: Schema.String,
    routines: Schema.Array(ProjectRoutine)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const CreateProjectRoutineTool = Tool.make("create_project_routine", {
  description: "Create a scheduled Routine on an OpenAgents Project with cron expression, timezone, overlap policy, and prompt.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    name: Schema.String,
    prompt: Schema.String,
    schedule_label: Schema.optional(Schema.String),
    cron_expression: Schema.optional(Schema.String),
    timezone: Schema.optional(Schema.String),
    enabled: Schema.optional(Schema.Boolean),
    misfire_window_ms: Schema.optional(Schema.Number),
    overlap_policy: Schema.optional(RoutineOverlapPolicy),
    max_retries: Schema.optional(Schema.Number)
  }),
  success: Schema.Struct({
    routine: ProjectRoutine
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const UpdateProjectRoutineTool = Tool.make("update_project_routine", {
  description: "Toggle enabled state or update schedule/prompt/settings on an existing Project Routine.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    routine_id: Schema.String,
    name: Schema.optional(Schema.String),
    prompt: Schema.optional(Schema.String),
    schedule_label: Schema.optional(Schema.String),
    cron_expression: Schema.optional(Schema.String),
    timezone: Schema.optional(Schema.String),
    enabled: Schema.optional(Schema.Boolean),
    misfire_window_ms: Schema.optional(Schema.Number),
    overlap_policy: Schema.optional(RoutineOverlapPolicy),
    max_retries: Schema.optional(Schema.Number)
  }),
  success: Schema.Struct({
    routine: ProjectRoutine
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const RunProjectRoutineTool = Tool.make("run_project_routine", {
  description: "Trigger an immediate on-demand run of a Project Routine via the Coordinator.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    routine_id: Schema.String
  }),
  success: Schema.Struct({
    thread: ProjectThreadSummary
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

const DeleteProjectRoutineTool = Tool.make("delete_project_routine", {
  description: "Delete a scheduled Routine from a Project.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    routine_id: Schema.String
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    routineId: Schema.String
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

// ---- 6. Project Memory & Hash-Chained Memory Ledger (#14172) Tools ----

const GetProjectMemoryTool = Tool.make("get_project_memory", {
  description: "Read a project's Markdown memory document (`memoryDoc`) and last-updated timestamp.",
  parameters: Schema.Struct({
    project_id: Schema.String
  }),
  success: Schema.Struct({
    projectId: Schema.String,
    memoryDoc: Schema.String,
    memoryUpdatedAtMs: Schema.NullOr(Schema.Number)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const UpdateProjectMemoryTool = Tool.make("update_project_memory", {
  description: "Replace or apply an incremental natural-language instruction (`mode: 'replace' | 'instruction'`) to a project's Markdown memory document.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    mode: Schema.optional(Schema.Literals(["replace", "instruction"])),
    text: Schema.String
  }),
  success: Schema.Struct({
    projectId: Schema.String,
    memoryDoc: Schema.String,
    memoryUpdatedAtMs: Schema.NullOr(Schema.Number)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const ListMemoryFactsTool = Tool.make("list_memory_facts", {
  description: "Search and rank active facts in the hash-chained Memory Ledger (#14172) across session, user, project, or team scopes, including any detected key conflicts.",
  parameters: Schema.Struct({
    scope: Schema.optional(MemoryScopeSchema),
    owner_key: Schema.optional(Schema.String),
    project_id: Schema.optional(Schema.String),
    query: Schema.optional(Schema.String),
    limit: Schema.optional(Schema.Number)
  }),
  success: MemorySearchResultSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const UpsertMemoryFactTool = Tool.make("upsert_memory_fact", {
  description: "Remember a new fact or revise an existing fact (when `reason` is 'correction', 'update', or 'resolve') in the hash-chained Memory Ledger (#14172). Enforces fail-closed secret scanning.",
  parameters: Schema.Struct({
    scope: MemoryScopeSchema,
    owner_key: Schema.optional(Schema.String),
    project_id: Schema.optional(Schema.String),
    key: Schema.String,
    text: Schema.String,
    reason: Schema.optional(MemoryReviseReasonSchema),
    source_kind: Schema.optional(MemorySourceKindSchema),
    source_ref: Schema.optional(Schema.String),
    source_conversation_id: Schema.optional(Schema.String),
    source_turn_id: Schema.optional(Schema.String),
    citation_ref: Schema.optional(Schema.String),
    valid_from_ms: Schema.optional(Schema.Number),
    valid_until_ms: Schema.optional(Schema.Number),
    ttl_ms: Schema.optional(Schema.Number)
  }),
  success: MemoryWriteReceiptSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const DeleteMemoryFactTool = Tool.make("delete_memory_fact", {
  description: "Cryptographically forget/redact a fact key in the hash-chained Memory Ledger (#14172) while preserving verifiable SHA-256 chain integrity.",
  parameters: Schema.Struct({
    scope: MemoryScopeSchema,
    owner_key: Schema.optional(Schema.String),
    project_id: Schema.optional(Schema.String),
    key: Schema.String,
    source_ref: Schema.optional(Schema.String),
    source_conversation_id: Schema.optional(Schema.String),
    source_turn_id: Schema.optional(Schema.String)
  }),
  success: MemoryForgetReceiptSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const VerifyMemoryLedgerTool = Tool.make("verify_memory_ledger", {
  description: "Verify the full SHA-256 hash chain, redaction commitments, and sequence integrity of a Memory Ledger scope (#14172).",
  parameters: Schema.Struct({
    scope: MemoryScopeSchema,
    owner_key: Schema.optional(Schema.String),
    project_id: Schema.optional(Schema.String)
  }),
  success: MemoryChainVerificationSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

// ---- 7. Project MCP Connectors Tools ----

const ListProjectConnectorsTool = Tool.make("list_project_connectors", {
  description: "List MCP connectors mounted on a project (with circuit-breaker health from the MCP Gateway) plus workspace catalog connector toggles.",
  parameters: Schema.Struct({
    project_id: Schema.String
  }),
  success: Schema.Struct({
    projectId: Schema.String,
    connectors: Schema.Array(VaultConnectorWithHealthSchema),
    catalogConnectors: Schema.Array(ProjectConnector)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const ListProjectConnectorToolsTool = Tool.make("list_project_connector_tools", {
  description: "Discover live tools across a project's enabled MCP connectors (supports deferred search via `query`, per-connector filter, and cache refresh).",
  parameters: Schema.Struct({
    project_id: Schema.String,
    connector_id: Schema.optional(Schema.String),
    query: Schema.optional(Schema.String),
    refresh: Schema.optional(Schema.Boolean)
  }),
  success: Schema.Struct({
    projectId: Schema.String,
    tools: Schema.Array(GatewayToolDescriptorSchema),
    fromCache: Schema.Boolean,
    authRequired: Schema.Array(GatewayAuthRequiredSchema),
    errors: Schema.Array(
      Schema.Struct({
        connectorId: Schema.String,
        message: Schema.String
      })
    )
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)

const CallProjectConnectorTool = Tool.make("call_project_connector_tool", {
  description: "Invoke a tool on one of a project's mounted MCP connectors via the encrypted OpenAgents MCP Gateway (accepts `connector_id` + `tool_name` or `qualified_name` = `connectorId__toolName`).",
  parameters: Schema.Struct({
    project_id: Schema.String,
    connector_id: Schema.optional(Schema.String),
    tool_name: Schema.optional(Schema.String),
    qualified_name: Schema.optional(Schema.String),
    arguments: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    timeout_ms: Schema.optional(Schema.Number),
    idempotency_key: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    status: Schema.Literals(["complete", "input_required", "auth_required"]),
    connectorId: Schema.String,
    toolName: Schema.String,
    protocolVersion: Schema.optional(Schema.String),
    result: Schema.optional(Schema.Unknown),
    inputRequests: Schema.optional(Schema.Unknown),
    requestState: Schema.optional(Schema.String),
    authorizeUrl: Schema.optional(Schema.String),
    state: Schema.optional(Schema.String),
    issuer: Schema.optional(Schema.String),
    resourceUri: Schema.optional(Schema.String),
    scopes: Schema.optional(Schema.Array(Schema.String)),
    reason: Schema.optional(Schema.String)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

export const ProjectsMcpToolkit = Toolkit.make(
  ListProjectsTool,
  CreateProjectTool,
  UpdateProjectTool,
  DeleteProjectTool,
  GetProjectWorkspaceTool,
  ProjectCoordinatorMessageTool,
  ProjectLaunchPlanTool,
  ListProjectThreadsTool,
  AnswerProjectThreadTool,
  UpdateProjectThreadTool,
  ListProjectPrsTool,
  SyncProjectPrsTool,
  MergeProjectPrTool,
  ListProjectLibraryTool,
  AddProjectLibraryItemTool,
  CommentProjectLibraryItemTool,
  DeleteProjectLibraryItemTool,
  ListProjectRoutinesTool,
  CreateProjectRoutineTool,
  UpdateProjectRoutineTool,
  RunProjectRoutineTool,
  DeleteProjectRoutineTool,
  GetProjectMemoryTool,
  UpdateProjectMemoryTool,
  ListMemoryFactsTool,
  UpsertMemoryFactTool,
  DeleteMemoryFactTool,
  VerifyMemoryLedgerTool,
  ListProjectConnectorsTool,
  ListProjectConnectorToolsTool,
  CallProjectConnectorTool
)

class ProjectsControlPlaneError extends Data.TaggedError("ProjectsControlPlaneError")<{ readonly message: string }> {}
const requireId = (raw: string, fieldName: string) =>
  raw.trim().length === 0
    ? Effect.fail(new ProjectsControlPlaneError({ message: `${fieldName} is required` })).pipe(Effect.mapError((e) => e.message))
    : Effect.succeed(raw.trim())

const resolveLedgerOwnerKey = (
  scope: "session" | "user" | "project" | "team" | undefined,
  ownerKey: string | undefined,
  projectId: string | undefined
): string | undefined => {
  const explicit = ownerKey?.trim()
  if (explicit && explicit.length > 0) return explicit
  if ((scope === "project" || scope === undefined) && projectId && projectId.trim().length > 0) {
    return projectId.trim()
  }
  return undefined
}

const splitQualifiedConnectorTool = (
  connectorId: string | undefined,
  toolName: string | undefined,
  qualifiedName: string | undefined
): { readonly connectorId: string; readonly toolName: string } | null => {
  if (connectorId && toolName && connectorId.trim().length > 0 && toolName.trim().length > 0) {
    return { connectorId: connectorId.trim(), toolName: toolName.trim() }
  }
  if (qualifiedName && qualifiedName.includes("__")) {
    const idx = qualifiedName.indexOf("__")
    const cid = qualifiedName.slice(0, idx).trim()
    const tname = qualifiedName.slice(idx + 2).trim()
    if (cid.length > 0 && tname.length > 0) {
      return { connectorId: cid, toolName: tname }
    }
  }
  return null
}

export interface ProjectsToolkitDeps {
  readonly hub: SessionHub["Service"]
  readonly eventStore: SessionEventStore["Service"]
  readonly teamProjectStoreOpt: { readonly _tag: "Some"; readonly value: TeamProjectStore["Service"] } | { readonly _tag: "None" }
  readonly workspaceStoreOpt: { readonly _tag: "Some"; readonly value: ProjectWorkspaceStore["Service"] } | { readonly _tag: "None" }
  readonly coordinatorOpt: { readonly _tag: "Some"; readonly value: ProjectCoordinator["Service"] } | { readonly _tag: "None" }
  readonly memoryLedgerOpt: { readonly _tag: "Some"; readonly value: MemoryLedgerStore["Service"] } | { readonly _tag: "None" }
  readonly ghPrOpt: { readonly _tag: "Some"; readonly value: GitHubPrService["Service"] } | { readonly _tag: "None" }
  readonly mcpGatewayOpt: { readonly _tag: "Some"; readonly value: McpGateway["Service"] } | { readonly _tag: "None" }
  readonly mcpVaultOpt: { readonly _tag: "Some"; readonly value: McpCredentialVault["Service"] } | { readonly _tag: "None" }
}

/**
 * Builds reusable Effect handler Layer for `ProjectsMcpToolkit` (31 tools)
 * shared by flat `POST /mcp` and progressive `POST /mcp/gateway`.
 */
export const makeProjectsToolkitHandlers = (deps: ProjectsToolkitDeps) => {
  const {
    hub,
    eventStore,
    teamProjectStoreOpt,
    workspaceStoreOpt,
    coordinatorOpt,
    memoryLedgerOpt,
    ghPrOpt,
    mcpGatewayOpt,
    mcpVaultOpt
  } = deps

  const requireService = <A>(opt: { readonly _tag: "Some"; readonly value: A } | { readonly _tag: "None" }, name: string) =>
    opt._tag === "Some"
      ? Effect.succeed(opt.value)
      : Effect.fail(new ProjectsControlPlaneError({ message: `${name} is not configured on this MCP server instance` })).pipe(Effect.mapError((e) => e.message))

  return ProjectsMcpToolkit.toLayer({
        list_projects: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const teamProjectStore = yield* requireService(teamProjectStoreOpt, "TeamProjectStore")
            const projects = yield* teamProjectStore
              .listProjects(account.accountId, {
                ...(params.team_id !== undefined && params.team_id.trim().length > 0
                  ? { teamId: params.team_id.trim() }
                  : {}),
                ...(params.include_archived !== undefined
                  ? { includeArchived: params.include_archived }
                  : {})
              })
              .pipe(Effect.mapError((e) => e.message))
            return { projects: [...projects] }
          }).pipe(withMcpSpan({ method: "tools/call", target: "list_projects" })),

        create_project: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const teamProjectStore = yield* requireService(teamProjectStoreOpt, "TeamProjectStore")
            const name = yield* requireId(params.name, "name")
            const project = yield* teamProjectStore
              .upsertProject(account.accountId, {
                name,
                ...(params.team_id !== undefined ? { teamId: params.team_id } : {}),
                ...(params.icon !== undefined ? { icon: params.icon } : {}),
                ...(params.description !== undefined ? { description: params.description } : {}),
                ...(params.goal !== undefined ? { goal: params.goal } : {}),
                ...(params.github_repo !== undefined ? { githubRepo: params.github_repo } : {}),
                ...(params.instructions !== undefined ? { instructions: params.instructions } : {}),
                ...(params.default_environment_id !== undefined
                  ? { defaultEnvironmentId: params.default_environment_id }
                  : {}),
                ...(params.default_model !== undefined ? { defaultModel: params.default_model } : {}),
                ...(params.coordinator_model !== undefined
                  ? { coordinatorModel: params.coordinator_model }
                  : {}),
                ...(params.coordinator_effort !== undefined
                  ? { coordinatorEffort: params.coordinator_effort }
                  : {}),
                ...(params.thread_model !== undefined ? { threadModel: params.thread_model } : {}),
                ...(params.thread_effort !== undefined ? { threadEffort: params.thread_effort } : {}),
                ...(params.max_concurrent_threads !== undefined
                  ? { maxConcurrentThreads: params.max_concurrent_threads }
                  : {}),
                ...(params.plan_before_start !== undefined
                  ? { planBeforeStart: params.plan_before_start }
                  : {}),
                ...(params.auto_continue_on_limit_reset !== undefined
                  ? { autoContinueOnLimitReset: params.auto_continue_on_limit_reset }
                  : {}),
                ...(params.paused !== undefined ? { paused: params.paused } : {}),
                ...(params.memory_doc !== undefined ? { memoryDoc: params.memory_doc } : {}),
                ...(params.default_tools !== undefined ? { defaultTools: [...params.default_tools] } : {}),
                ...(params.visibility !== undefined ? { visibility: params.visibility } : {}),
                ...(params.pinned !== undefined ? { pinned: params.pinned } : {})
              })
              .pipe(Effect.mapError((e) => e.message))
            return {
              project,
              url: `${account.origin}/projects/${project.id}`
            }
          }).pipe(withMcpSpan({ method: "tools/call", target: "create_project" })),

        update_project: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const teamProjectStore = yield* requireService(teamProjectStoreOpt, "TeamProjectStore")
            const projectId = yield* requireId(params.project_id, "project_id")
            const project = yield* teamProjectStore
              .patchProject(account.accountId, projectId, {
                ...(params.name !== undefined ? { name: params.name } : {}),
                ...(params.icon !== undefined ? { icon: params.icon } : {}),
                ...(params.description !== undefined ? { description: params.description } : {}),
                ...(params.goal !== undefined ? { goal: params.goal } : {}),
                ...(params.github_repo !== undefined ? { githubRepo: params.github_repo } : {}),
                ...(params.instructions !== undefined ? { instructions: params.instructions } : {}),
                ...(params.default_environment_id !== undefined
                  ? { defaultEnvironmentId: params.default_environment_id }
                  : {}),
                ...(params.default_model !== undefined ? { defaultModel: params.default_model } : {}),
                ...(params.coordinator_model !== undefined
                  ? { coordinatorModel: params.coordinator_model }
                  : {}),
                ...(params.coordinator_effort !== undefined
                  ? { coordinatorEffort: params.coordinator_effort }
                  : {}),
                ...(params.thread_model !== undefined ? { threadModel: params.thread_model } : {}),
                ...(params.thread_effort !== undefined ? { threadEffort: params.thread_effort } : {}),
                ...(params.max_concurrent_threads !== undefined
                  ? { maxConcurrentThreads: params.max_concurrent_threads }
                  : {}),
                ...(params.plan_before_start !== undefined
                  ? { planBeforeStart: params.plan_before_start }
                  : {}),
                ...(params.auto_continue_on_limit_reset !== undefined
                  ? { autoContinueOnLimitReset: params.auto_continue_on_limit_reset }
                  : {}),
                ...(params.paused !== undefined ? { paused: params.paused } : {}),
                ...(params.memory_doc !== undefined ? { memoryDoc: params.memory_doc } : {}),
                ...(params.default_tools !== undefined ? { defaultTools: [...params.default_tools] } : {}),
                ...(params.visibility !== undefined ? { visibility: params.visibility } : {}),
                ...(params.pinned !== undefined ? { pinned: params.pinned } : {}),
                ...(params.archived !== undefined ? { archived: params.archived } : {})
              })
              .pipe(Effect.mapError((e) => e.message))
            return {
              project,
              url: `${account.origin}/projects/${project.id}`
            }
          }).pipe(withMcpSpan({ method: "tools/call", target: "update_project" })),

        delete_project: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const teamProjectStore = yield* requireService(teamProjectStoreOpt, "TeamProjectStore")
            const projectId = yield* requireId(params.project_id, "project_id")
            const ok = yield* teamProjectStore
              .removeProject(account.accountId, projectId)
              .pipe(Effect.mapError((e) => e.message))
            return { ok, projectId }
          }).pipe(withMcpSpan({ method: "tools/call", target: "delete_project" })),

        get_project_workspace: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const workspaceStore = yield* requireService(workspaceStoreOpt, "ProjectWorkspaceStore")
            const projectId = yield* requireId(params.project_id, "project_id")
            const workspace = yield* workspaceStore
              .getWorkspace(account.accountId, projectId)
              .pipe(Effect.mapError((e) => e.message))
            if (!workspace) {
              return yield* Effect.fail(`Project '${projectId}' not found`)
            }
            return {
              workspace,
              url: `${account.origin}/projects/${projectId}`
            }
          }).pipe(withMcpSpan({ method: "tools/call", target: "get_project_workspace" })),

        project_coordinator_message: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const coordinator = yield* requireService(coordinatorOpt, "ProjectCoordinator")
            const projectId = yield* requireId(params.project_id, "project_id")
            const text = yield* requireId(params.text, "text")
            return yield* coordinator
              .handleMessage(
                account.accountId,
                projectId,
                {
                  text,
                  ...(params.execution_target !== undefined
                    ? { executionTarget: params.execution_target }
                    : {}),
                  ...(params.desktop_host_id !== undefined
                    ? { desktopHostId: params.desktop_host_id }
                    : {}),
                  ...(params.skip_plan !== undefined ? { skipPlan: params.skip_plan } : {})
                },
                {
                  accountId: account.accountId,
                  accountKind: account.kind,
                  label: account.label,
                  ...(account.email !== undefined ? { email: account.email } : {})
                }
              )
              .pipe(Effect.mapError((e) => e.message))
          }).pipe(withMcpSpan({ method: "tools/call", target: "project_coordinator_message" })),

        project_launch_plan: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const coordinator = yield* requireService(coordinatorOpt, "ProjectCoordinator")
            const projectId = yield* requireId(params.project_id, "project_id")
            if (params.tasks.length === 0) {
              return yield* Effect.fail("tasks must contain at least one task")
            }
            return yield* coordinator
              .launchProposedPlan(account.accountId, projectId, params.tasks, {
                accountId: account.accountId,
                accountKind: account.kind,
                label: account.label,
                ...(account.email !== undefined ? { email: account.email } : {})
              })
              .pipe(Effect.mapError((e) => e.message))
          }).pipe(withMcpSpan({ method: "tools/call", target: "project_launch_plan" })),

        list_project_threads: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const workspaceStore = yield* requireService(workspaceStoreOpt, "ProjectWorkspaceStore")
            const projectId = yield* requireId(params.project_id, "project_id")
            const workspace = yield* workspaceStore
              .getWorkspace(account.accountId, projectId)
              .pipe(Effect.mapError((e) => e.message))
            if (!workspace) {
              return yield* Effect.fail(`Project '${projectId}' not found`)
            }
            const threads =
              params.triage_state !== undefined
                ? workspace.threads.filter((t) => t.triageState === params.triage_state)
                : workspace.threads
            return {
              projectId,
              coordinatorConversationId: workspace.coordinatorConversationId,
              threads: [...threads]
            }
          }).pipe(withMcpSpan({ method: "tools/call", target: "list_project_threads" })),

        answer_project_thread: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const coordinator = yield* requireService(coordinatorOpt, "ProjectCoordinator")
            const projectId = yield* requireId(params.project_id, "project_id")
            const threadId = yield* requireId(params.thread_id, "thread_id")
            const answer = yield* requireId(params.answer, "answer")
            return yield* coordinator
              .answerThreadQuick(account.accountId, projectId, threadId, answer, {
                accountId: account.accountId,
                accountKind: account.kind,
                label: account.label,
                ...(account.email !== undefined ? { email: account.email } : {})
              })
              .pipe(Effect.mapError((e) => e.message))
          }).pipe(withMcpSpan({ method: "tools/call", target: "answer_project_thread" })),

        update_project_thread: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const workspaceStore = yield* requireService(workspaceStoreOpt, "ProjectWorkspaceStore")
            const projectId = yield* requireId(params.project_id, "project_id")
            const threadId = yield* requireId(params.thread_id, "thread_id")
            const thread = yield* workspaceStore
              .updateThreadState(account.accountId, projectId, threadId, {
                ...(params.title !== undefined ? { title: params.title } : {}),
                ...(params.branch_name !== undefined ? { branchName: params.branch_name } : {}),
                ...(params.triage_state !== undefined ? { triageState: params.triage_state } : {}),
                ...(params.triage_summary !== undefined
                  ? { triageSummary: params.triage_summary }
                  : {}),
                ...(params.blocked_question !== undefined
                  ? { blockedQuestion: params.blocked_question }
                  : {}),
                ...(params.progress_done !== undefined
                  ? { progressDone: params.progress_done }
                  : {}),
                ...(params.progress_total !== undefined
                  ? { progressTotal: params.progress_total }
                  : {}),
                ...(params.unread !== undefined ? { unread: params.unread } : {})
              })
              .pipe(Effect.mapError((e) => e.message))
            if (!thread) {
              return yield* Effect.fail(`Thread '${threadId}' not found in project '${projectId}'`)
            }
            return { thread }
          }).pipe(withMcpSpan({ method: "tools/call", target: "update_project_thread" })),

        list_project_prs: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const workspaceStore = yield* requireService(workspaceStoreOpt, "ProjectWorkspaceStore")
            const projectId = yield* requireId(params.project_id, "project_id")
            const workspace = yield* workspaceStore
              .getWorkspace(account.accountId, projectId)
              .pipe(Effect.mapError((e) => e.message))
            if (!workspace) {
              return yield* Effect.fail(`Project '${projectId}' not found`)
            }
            const pullRequests =
              params.status !== undefined
                ? workspace.pullRequests.filter((p) => p.status === params.status)
                : workspace.pullRequests
            return {
              projectId,
              pullRequests: [...pullRequests]
            }
          }).pipe(withMcpSpan({ method: "tools/call", target: "list_project_prs" })),

        sync_project_prs: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const workspaceStore = yield* requireService(workspaceStoreOpt, "ProjectWorkspaceStore")
            const ghPrService = yield* requireService(ghPrOpt, "GitHubPrService")
            const projectId = yield* requireId(params.project_id, "project_id")
            const workspace = yield* workspaceStore
              .getWorkspace(account.accountId, projectId)
              .pipe(Effect.mapError((e) => e.message))
            if (!workspace) {
              return yield* Effect.fail(`Project '${projectId}' not found`)
            }
            const token = yield* ghPrService.resolveToken(account.accountId, {
              label: account.label,
              ...(account.email !== undefined ? { email: account.email } : {})
            })
            if (!token) {
              return yield* Effect.fail(
                "Connect GitHub in Environments to sync pull request status and CI checks."
              )
            }
            const openPrs = workspace.pullRequests.filter(
              (p) => p.status !== "merged" && p.status !== "closed"
            )
            const updatedPrs: Array<typeof ProjectPullRequest.Type> = []
            const autoFixedPrIds: Array<string> = []
            const autoMergedPrIds: Array<string> = []
            const errors: Array<{ readonly prId: string; readonly message: string }> = []

            for (const pr of openPrs) {
              const syncRes = yield* ghPrService
                .syncPullRequest(token, { repoSlug: pr.repoSlug, prNumber: pr.prNumber })
                .pipe(Effect.result)
              if (syncRes._tag === "Failure") {
                errors.push({ prId: pr.id, message: syncRes.failure.message })
                continue
              }
              const synced = syncRes.success
              const directive = ghPrService.evaluatePrAutomation(pr, synced)
              let nextStatus = synced.status

              if (directive.shouldAutoMerge) {
                const autoMergeArgs = { repoSlug: pr.repoSlug, prNumber: pr.prNumber }
                const latestPrTurn = pr.conversationId
                  ? yield* eventStore
                      .getLatestTurn(account.accountId, pr.conversationId)
                      .pipe(Effect.orElseSucceed(() => null))
                  : null
                const mergeRes = yield* (latestPrTurn
                  ? executeWithSideEffectOutbox(eventStore, {
                      ctx: {
                        accountId: account.accountId,
                        conversationId: pr.conversationId,
                        turnId: latestPrTurn.id,
                        sourceDevice: "openagents-mcp"
                      },
                      target: "github",
                      toolName: "github.merge_pull_request",
                      args: autoMergeArgs,
                      summary: `Auto-merge ${pr.repoSlug}#${pr.prNumber}`,
                      execute: (idempotencyKey) =>
                        ghPrService.mergePullRequest(token, { ...autoMergeArgs, idempotencyKey }),
                      extractReceipt: (m) => ({
                        status: "committed",
                        externalId: `${pr.repoSlug}#${pr.prNumber}`,
                        ...(m.sha ? { commitSha: m.sha } : {}),
                        httpStatus: 200
                      })
                    })
                  : ghPrService.mergePullRequest(token, autoMergeArgs)
                ).pipe(Effect.result)
                if (mergeRes._tag === "Success") {
                  nextStatus = "merged"
                  autoMergedPrIds.push(pr.id)
                } else {
                  errors.push({ prId: pr.id, message: mergeRes.failure.message })
                }
              }

              const patched = yield* workspaceStore
                .updatePullRequest(account.accountId, projectId, pr.id, {
                  status: nextStatus,
                  title: synced.title,
                  additions: synced.additions,
                  deletions: synced.deletions,
                  ciPassed: synced.ciPassed,
                  ciInProgress: synced.ciInProgress,
                  ciFailed: synced.ciFailed
                })
                .pipe(Effect.orElseSucceed(() => null))
              if (patched) updatedPrs.push(patched)

              if (directive.shouldAutoFixCi && directive.autoFixPrompt) {
                yield* hub
                  .startTurn(
                    pr.conversationId,
                    { task: directive.autoFixPrompt, projectId },
                    {
                      accountId: account.accountId,
                      accountKind: account.kind,
                      label: account.label,
                      ...(account.email !== undefined ? { email: account.email } : {})
                    }
                  )
                  .pipe(Effect.ignore)
                autoFixedPrIds.push(pr.id)
              }
            }

            return {
              projectId,
              prs: updatedPrs,
              syncedCount: updatedPrs.length,
              autoFixedPrIds,
              autoMergedPrIds,
              errors
            }
          }).pipe(withMcpSpan({ method: "tools/call", target: "sync_project_prs" })),

        merge_project_pr: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const workspaceStore = yield* requireService(workspaceStoreOpt, "ProjectWorkspaceStore")
            const ghPrService = yield* requireService(ghPrOpt, "GitHubPrService")
            const projectId = yield* requireId(params.project_id, "project_id")
            const prId = yield* requireId(params.pr_id, "pr_id")
            const workspace = yield* workspaceStore
              .getWorkspace(account.accountId, projectId)
              .pipe(Effect.mapError((e) => e.message))
            if (!workspace) {
              return yield* Effect.fail(`Project '${projectId}' not found`)
            }
            const targetPr = workspace.pullRequests.find((p) => p.id === prId)
            if (!targetPr) {
              return yield* Effect.fail(`Pull request '${prId}' not found in project '${projectId}'`)
            }
            const token = yield* ghPrService.resolveToken(account.accountId, {
              label: account.label,
              ...(account.email !== undefined ? { email: account.email } : {})
            })
            if (!token) {
              return yield* Effect.fail(
                "Connect GitHub in Environments to merge pull requests directly on GitHub."
              )
            }
            const mergeArgs = {
              repoSlug: targetPr.repoSlug,
              prNumber: targetPr.prNumber,
              ...(params.merge_method !== undefined ? { mergeMethod: params.merge_method } : {}),
              ...(params.commit_title !== undefined && params.commit_title.trim().length > 0
                ? { commitTitle: params.commit_title.trim() }
                : {})
            }
            const latestPrTurn = targetPr.conversationId
              ? yield* eventStore
                  .getLatestTurn(account.accountId, targetPr.conversationId)
                  .pipe(Effect.orElseSucceed(() => null))
              : null
            const merged = yield* (latestPrTurn
              ? executeWithSideEffectOutbox(eventStore, {
                  ctx: {
                    accountId: account.accountId,
                    conversationId: targetPr.conversationId,
                    turnId: latestPrTurn.id,
                    ...(params.idempotency_key !== undefined && params.idempotency_key.trim().length > 0
                      ? { idempotencyKey: params.idempotency_key.trim() }
                      : {}),
                    sourceDevice: "openagents-mcp"
                  },
                  target: "github",
                  toolName: "github.merge_pull_request",
                  args: mergeArgs,
                  summary: `Merge ${targetPr.repoSlug}#${targetPr.prNumber}`,
                  execute: (idempotencyKey) =>
                    ghPrService.mergePullRequest(token, { ...mergeArgs, idempotencyKey }),
                  extractReceipt: (m) => ({
                    status: "committed",
                    externalId: `${targetPr.repoSlug}#${targetPr.prNumber}`,
                    ...(m.sha ? { commitSha: m.sha } : {}),
                    httpStatus: 200
                  })
                })
              : ghPrService.mergePullRequest(token, {
                  ...mergeArgs,
                  ...(params.idempotency_key !== undefined && params.idempotency_key.trim().length > 0
                    ? { idempotencyKey: params.idempotency_key.trim() }
                    : {})
                })
            ).pipe(
              Effect.mapError((err) =>
                err instanceof GitHubPrError ? `${err.code}: ${err.message}` : err.message
              )
            )
            const updated = yield* workspaceStore
              .updatePullRequest(account.accountId, projectId, prId, { status: "merged" })
              .pipe(Effect.mapError((e) => e.message))
            return {
              pr: updated,
              sha: merged.sha,
              message: merged.message
            }
          }).pipe(withMcpSpan({ method: "tools/call", target: "merge_project_pr" })),

        list_project_library: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const workspaceStore = yield* requireService(workspaceStoreOpt, "ProjectWorkspaceStore")
            const projectId = yield* requireId(params.project_id, "project_id")
            const workspace = yield* workspaceStore
              .getWorkspace(account.accountId, projectId)
              .pipe(Effect.mapError((e) => e.message))
            if (!workspace) {
              return yield* Effect.fail(`Project '${projectId}' not found`)
            }
            const folderFilter = params.folder?.trim().toLowerCase()
            const items = workspace.libraryItems.filter((item) => {
              if (params.kind !== undefined && item.kind !== params.kind) return false
              if (folderFilter && folderFilter.length > 0 && item.folder.toLowerCase() !== folderFilter) {
                return false
              }
              return true
            })
            return { projectId, items }
          }).pipe(withMcpSpan({ method: "tools/call", target: "list_project_library" })),

        add_project_library_item: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const workspaceStore = yield* requireService(workspaceStoreOpt, "ProjectWorkspaceStore")
            const projectId = yield* requireId(params.project_id, "project_id")
            const title = yield* requireId(params.title, "title")
            const item = yield* workspaceStore
              .upsertLibraryItem(account.accountId, projectId, {
                ...(params.id !== undefined ? { id: params.id } : {}),
                kind: params.kind ?? "artifact",
                ...(params.folder !== undefined ? { folder: params.folder } : {}),
                title,
                ...(params.mime_type !== undefined ? { mimeType: params.mime_type } : {}),
                content: params.content,
                ...(params.summary !== undefined ? { summary: params.summary } : {}),
                ...(params.source_conversation_id !== undefined
                  ? { sourceConversationId: params.source_conversation_id }
                  : {}),
                ...(params.pinned !== undefined ? { pinned: params.pinned } : {})
              })
              .pipe(Effect.mapError((e) => e.message))
            return { item }
          }).pipe(withMcpSpan({ method: "tools/call", target: "add_project_library_item" })),

        comment_project_library_item: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const workspaceStore = yield* requireService(workspaceStoreOpt, "ProjectWorkspaceStore")
            const projectId = yield* requireId(params.project_id, "project_id")
            const itemId = yield* requireId(params.item_id, "item_id")
            const text = yield* requireId(params.text, "text")
            const item = yield* workspaceStore
              .addLibraryComment(
                account.accountId,
                projectId,
                itemId,
                account.label || account.email || "Member",
                text
              )
              .pipe(Effect.mapError((e) => e.message))
            if (!item) {
              return yield* Effect.fail(`Library item '${itemId}' not found in project '${projectId}'`)
            }
            return { item }
          }).pipe(withMcpSpan({ method: "tools/call", target: "comment_project_library_item" })),

        delete_project_library_item: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const workspaceStore = yield* requireService(workspaceStoreOpt, "ProjectWorkspaceStore")
            const projectId = yield* requireId(params.project_id, "project_id")
            const itemId = yield* requireId(params.item_id, "item_id")
            const ok = yield* workspaceStore
              .removeLibraryItem(account.accountId, projectId, itemId)
              .pipe(Effect.mapError((e) => e.message))
            return { ok, itemId }
          }).pipe(withMcpSpan({ method: "tools/call", target: "delete_project_library_item" })),

        list_project_routines: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const workspaceStore = yield* requireService(workspaceStoreOpt, "ProjectWorkspaceStore")
            const projectId = yield* requireId(params.project_id, "project_id")
            const workspace = yield* workspaceStore
              .getWorkspace(account.accountId, projectId)
              .pipe(Effect.mapError((e) => e.message))
            if (!workspace) {
              return yield* Effect.fail(`Project '${projectId}' not found`)
            }
            return { projectId, routines: [...workspace.routines] }
          }).pipe(withMcpSpan({ method: "tools/call", target: "list_project_routines" })),

        create_project_routine: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const workspaceStore = yield* requireService(workspaceStoreOpt, "ProjectWorkspaceStore")
            const projectId = yield* requireId(params.project_id, "project_id")
            const name = yield* requireId(params.name, "name")
            const prompt = yield* requireId(params.prompt, "prompt")
            const routine = yield* workspaceStore
              .upsertRoutine(account.accountId, projectId, {
                name,
                prompt,
                ...(params.schedule_label !== undefined
                  ? { scheduleLabel: params.schedule_label }
                  : {}),
                ...(params.cron_expression !== undefined
                  ? { cronExpression: params.cron_expression }
                  : {}),
                ...(params.timezone !== undefined ? { timezone: params.timezone } : {}),
                ...(params.enabled !== undefined ? { enabled: params.enabled } : {}),
                ...(params.misfire_window_ms !== undefined
                  ? { misfireWindowMs: params.misfire_window_ms }
                  : {}),
                ...(params.overlap_policy !== undefined
                  ? { overlapPolicy: params.overlap_policy }
                  : {}),
                ...(params.max_retries !== undefined ? { maxRetries: params.max_retries } : {})
              })
              .pipe(Effect.mapError((e) => e.message))
            return { routine }
          }).pipe(withMcpSpan({ method: "tools/call", target: "create_project_routine" })),

        update_project_routine: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const workspaceStore = yield* requireService(workspaceStoreOpt, "ProjectWorkspaceStore")
            const projectId = yield* requireId(params.project_id, "project_id")
            const routineId = yield* requireId(params.routine_id, "routine_id")
            const hasFullFieldPatch =
              params.name !== undefined ||
              params.prompt !== undefined ||
              params.schedule_label !== undefined ||
              params.cron_expression !== undefined ||
              params.timezone !== undefined ||
              params.misfire_window_ms !== undefined ||
              params.overlap_policy !== undefined ||
              params.max_retries !== undefined

            if (!hasFullFieldPatch && params.enabled !== undefined) {
              const toggled = yield* workspaceStore
                .toggleRoutine(account.accountId, projectId, routineId, params.enabled)
                .pipe(Effect.mapError((e) => e.message))
              if (!toggled) {
                return yield* Effect.fail(`Routine '${routineId}' not found in project '${projectId}'`)
              }
              return { routine: toggled }
            }

            const workspace = yield* workspaceStore
              .getWorkspace(account.accountId, projectId)
              .pipe(Effect.mapError((e) => e.message))
            if (!workspace) {
              return yield* Effect.fail(`Project '${projectId}' not found`)
            }
            const existing = workspace.routines.find((r) => r.id === routineId)
            if (!existing) {
              return yield* Effect.fail(`Routine '${routineId}' not found in project '${projectId}'`)
            }
            const routine = yield* workspaceStore
              .upsertRoutine(account.accountId, projectId, {
                id: routineId,
                name: params.name ?? existing.name,
                prompt: params.prompt ?? existing.prompt,
                scheduleLabel: params.schedule_label ?? existing.scheduleLabel,
                cronExpression: params.cron_expression ?? existing.cronExpression,
                timezone: params.timezone ?? existing.timezone,
                enabled: params.enabled ?? existing.enabled,
                ...(params.misfire_window_ms !== undefined
                  ? { misfireWindowMs: params.misfire_window_ms }
                  : existing.misfireWindowMs !== undefined
                    ? { misfireWindowMs: existing.misfireWindowMs }
                    : {}),
                ...(params.overlap_policy !== undefined
                  ? { overlapPolicy: params.overlap_policy }
                  : existing.overlapPolicy !== undefined
                    ? { overlapPolicy: existing.overlapPolicy }
                    : {}),
                ...(params.max_retries !== undefined
                  ? { maxRetries: params.max_retries }
                  : existing.maxRetries !== undefined
                    ? { maxRetries: existing.maxRetries }
                    : {})
              })
              .pipe(Effect.mapError((e) => e.message))
            return { routine }
          }).pipe(withMcpSpan({ method: "tools/call", target: "update_project_routine" })),

        run_project_routine: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const coordinator = yield* requireService(coordinatorOpt, "ProjectCoordinator")
            const projectId = yield* requireId(params.project_id, "project_id")
            const routineId = yield* requireId(params.routine_id, "routine_id")
            return yield* coordinator
              .runRoutineNow(account.accountId, projectId, routineId, {
                accountId: account.accountId,
                accountKind: account.kind,
                label: account.label,
                ...(account.email !== undefined ? { email: account.email } : {})
              })
              .pipe(Effect.mapError((e) => e.message))
          }).pipe(withMcpSpan({ method: "tools/call", target: "run_project_routine" })),

        delete_project_routine: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const workspaceStore = yield* requireService(workspaceStoreOpt, "ProjectWorkspaceStore")
            const projectId = yield* requireId(params.project_id, "project_id")
            const routineId = yield* requireId(params.routine_id, "routine_id")
            const ok = yield* workspaceStore
              .removeRoutine(account.accountId, projectId, routineId)
              .pipe(Effect.mapError((e) => e.message))
            return { ok, routineId }
          }).pipe(withMcpSpan({ method: "tools/call", target: "delete_project_routine" })),

        get_project_memory: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const teamProjectStore = yield* requireService(teamProjectStoreOpt, "TeamProjectStore")
            const projectId = yield* requireId(params.project_id, "project_id")
            const project = yield* teamProjectStore
              .getProject(account.accountId, projectId)
              .pipe(Effect.mapError((e) => e.message))
            if (!project) {
              return yield* Effect.fail(`Project '${projectId}' not found`)
            }
            return {
              projectId,
              memoryDoc: project.memoryDoc ?? "",
              memoryUpdatedAtMs: project.memoryUpdatedAtMs ?? null
            }
          }).pipe(withMcpSpan({ method: "tools/call", target: "get_project_memory" })),

        update_project_memory: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const teamProjectStore = yield* requireService(teamProjectStoreOpt, "TeamProjectStore")
            const workspaceStore = yield* requireService(workspaceStoreOpt, "ProjectWorkspaceStore")
            const projectId = yield* requireId(params.project_id, "project_id")
            const existing = yield* teamProjectStore
              .getProject(account.accountId, projectId)
              .pipe(Effect.mapError((e) => e.message))
            if (!existing) {
              return yield* Effect.fail(`Project '${projectId}' not found`)
            }
            const nextDoc =
              (params.mode ?? "replace") === "instruction"
                ? applyMemoryInstruction(existing.memoryDoc ?? "", params.text)
                : params.text
            const updated = yield* workspaceStore
              .updateMemory(account.accountId, projectId, nextDoc)
              .pipe(Effect.mapError((e) => e.message))
            return {
              projectId,
              memoryDoc: updated.memoryDoc ?? "",
              memoryUpdatedAtMs: updated.memoryUpdatedAtMs ?? null
            }
          }).pipe(withMcpSpan({ method: "tools/call", target: "update_project_memory" })),

        list_memory_facts: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const memoryStore = yield* requireService(memoryLedgerOpt, "MemoryLedgerStore")
            const scope = params.scope ?? (params.project_id ? "project" : undefined)
            const ownerKey = resolveLedgerOwnerKey(scope, params.owner_key, params.project_id)
            return yield* memoryStore
              .searchFacts(account.accountId, {
                ...(scope !== undefined ? { scope } : {}),
                ...(ownerKey !== undefined ? { ownerKey } : {}),
                ...(params.query !== undefined ? { query: params.query } : {}),
                ...(params.limit !== undefined ? { limit: params.limit } : {})
              })
              .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
          }).pipe(withMcpSpan({ method: "tools/call", target: "list_memory_facts" })),

        upsert_memory_fact: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const memoryStore = yield* requireService(memoryLedgerOpt, "MemoryLedgerStore")
            const ownerKey = resolveLedgerOwnerKey(params.scope, params.owner_key, params.project_id)
            const baseInput = {
              scope: params.scope,
              ...(ownerKey !== undefined ? { ownerKey } : {}),
              key: params.key,
              text: params.text,
              ...(params.source_kind !== undefined ? { sourceKind: params.source_kind } : {}),
              ...(params.source_ref !== undefined ? { sourceRef: params.source_ref } : {}),
              ...(params.source_conversation_id !== undefined
                ? { sourceConversationId: params.source_conversation_id }
                : {}),
              ...(params.source_turn_id !== undefined ? { sourceTurnId: params.source_turn_id } : {}),
              ...(params.citation_ref !== undefined ? { citationRef: params.citation_ref } : {}),
              ...(params.valid_from_ms !== undefined ? { validFromMs: params.valid_from_ms } : {}),
              ...(params.valid_until_ms !== undefined ? { validUntilMs: params.valid_until_ms } : {}),
              ...(params.ttl_ms !== undefined ? { ttlMs: params.ttl_ms } : {})
            }
            if (params.reason !== undefined) {
              return yield* memoryStore
                .reviseFact(account.accountId, {
                  ...baseInput,
                  reason: params.reason
                })
                .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
            }
            return yield* memoryStore
              .rememberFact(account.accountId, baseInput)
              .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
          }).pipe(withMcpSpan({ method: "tools/call", target: "upsert_memory_fact" })),

        delete_memory_fact: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const memoryStore = yield* requireService(memoryLedgerOpt, "MemoryLedgerStore")
            const ownerKey = resolveLedgerOwnerKey(params.scope, params.owner_key, params.project_id)
            return yield* memoryStore
              .forgetFact(account.accountId, {
                scope: params.scope,
                ...(ownerKey !== undefined ? { ownerKey } : {}),
                key: params.key,
                ...(params.source_ref !== undefined ? { sourceRef: params.source_ref } : {}),
                ...(params.source_conversation_id !== undefined
                  ? { sourceConversationId: params.source_conversation_id }
                  : {}),
                ...(params.source_turn_id !== undefined ? { sourceTurnId: params.source_turn_id } : {})
              })
              .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
          }).pipe(withMcpSpan({ method: "tools/call", target: "delete_memory_fact" })),

        verify_memory_ledger: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const memoryStore = yield* requireService(memoryLedgerOpt, "MemoryLedgerStore")
            const ownerKey = resolveLedgerOwnerKey(params.scope, params.owner_key, params.project_id)
            return yield* memoryStore
              .verifyChain(account.accountId, {
                scope: params.scope,
                ...(ownerKey !== undefined ? { ownerKey } : {})
              })
              .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
          }).pipe(withMcpSpan({ method: "tools/call", target: "verify_memory_ledger" })),

        list_project_connectors: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const projectId = yield* requireId(params.project_id, "project_id")
            const vault = yield* requireService(mcpVaultOpt, "McpCredentialVault")
            const gateway = yield* requireService(mcpGatewayOpt, "McpGateway")
            const rawConnectors = yield* vault
              .listConnectors(account.accountId, projectId)
              .pipe(Effect.mapError((e) => e.message))
            const healthList = yield* gateway.listProjectConnectorHealth(account.accountId, projectId)
            const healthById = new Map(healthList.map((h) => [h.connectorId, h]))
            const connectors = rawConnectors.map((c) => {
              const health = healthById.get(c.id)
              return {
                ...c,
                ...(health !== undefined ? { health } : {})
              }
            })
            const catalogConnectors =
              workspaceStoreOpt._tag === "Some"
                ? yield* workspaceStoreOpt.value
                    .getWorkspace(account.accountId, projectId)
                    .pipe(
                      Effect.map((w) => (w ? [...w.connectors] : [])),
                      Effect.orElseSucceed(() => [] as Array<typeof ProjectConnector.Type>)
                    )
                : []
            return { projectId, connectors, catalogConnectors }
          }).pipe(withMcpSpan({ method: "tools/call", target: "list_project_connectors" })),

        list_project_connector_tools: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const gateway = yield* requireService(mcpGatewayOpt, "McpGateway")
            const projectId = yield* requireId(params.project_id, "project_id")
            const res = yield* gateway
              .listProjectTools({
                accountId: account.accountId,
                projectId,
                publicOrigin: account.origin,
                ...(params.connector_id !== undefined && params.connector_id.trim().length > 0
                  ? { connectorId: params.connector_id.trim() }
                  : {}),
                ...(params.query !== undefined ? { query: params.query } : {}),
                ...(params.refresh !== undefined ? { bypassCache: params.refresh } : {})
              })
              .pipe(Effect.mapError((e) => e.message))
            return {
              projectId,
              tools: [...res.tools],
              fromCache: res.fromCache,
              authRequired: [...res.authRequired],
              errors: [...res.errors]
            }
          }).pipe(withMcpSpan({ method: "tools/call", target: "list_project_connector_tools" })),

        call_project_connector_tool: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const gateway = yield* requireService(mcpGatewayOpt, "McpGateway")
            const projectId = yield* requireId(params.project_id, "project_id")
            const target = splitQualifiedConnectorTool(
              params.connector_id,
              params.tool_name,
              params.qualified_name
            )
            if (!target) {
              return yield* Effect.fail(
                "Provide connector_id + tool_name or qualified_name ('connectorId__toolName')"
              )
            }
            const outcome = yield* gateway
              .callConnectorTool({
                accountId: account.accountId,
                projectId,
                connectorId: target.connectorId,
                toolName: target.toolName,
                ...(params.arguments !== undefined ? { arguments: params.arguments } : {}),
                publicOrigin: account.origin,
                ...(params.timeout_ms !== undefined ? { timeoutMs: params.timeout_ms } : {}),
                ...(params.idempotency_key !== undefined && params.idempotency_key.trim().length > 0
                  ? { idempotencyKey: params.idempotency_key.trim() }
                  : {})
              })
              .pipe(Effect.mapError((e) => e.message))
            if (outcome.status === "complete") {
              return {
                status: "complete" as const,
                connectorId: outcome.connectorId,
                toolName: outcome.toolName,
                protocolVersion: outcome.protocolVersion,
                result: JSON.parse(JSON.stringify(outcome.result)) as unknown
              }
            }
            if (outcome.status === "input_required") {
              return {
                status: "input_required" as const,
                connectorId: outcome.connectorId,
                toolName: outcome.toolName,
                ...(outcome.inputRequests !== undefined
                  ? { inputRequests: JSON.parse(JSON.stringify(outcome.inputRequests)) as unknown }
                  : {}),
                ...(outcome.requestState !== undefined ? { requestState: outcome.requestState } : {})
              }
            }
            return {
              status: "auth_required" as const,
              connectorId: outcome.connectorId,
              toolName: target.toolName,
              authorizeUrl: outcome.authorizeUrl,
              state: outcome.state,
              issuer: outcome.issuer,
              resourceUri: outcome.resourceUri,
              scopes: [...outcome.scopes],
              reason: outcome.reason
            }
          }).pipe(withMcpSpan({ method: "tools/call", target: "call_project_connector_tool" }))
      })
}

/**
 * Builds the Projects v2 MCP registration layer (31 tools, 1 static resource,
 * 5 parameterized resource templates with completions, and `project_triage` prompt).
 */
export const makeProjectsControlPlaneRegistrations = () =>
  Layer.unwrap(
    Effect.gen(function*() {
      const hub = yield* SessionHub
      const eventStore = yield* SessionEventStore
      const teamProjectStoreOpt = yield* Effect.serviceOption(TeamProjectStore)
      const workspaceStoreOpt = yield* Effect.serviceOption(ProjectWorkspaceStore)
      const coordinatorOpt = yield* Effect.serviceOption(ProjectCoordinator)
      const memoryLedgerOpt = yield* Effect.serviceOption(MemoryLedgerStore)
      const ghPrOpt = yield* Effect.serviceOption(GitHubPrService)
      const mcpGatewayOpt = yield* Effect.serviceOption(McpGateway)
      const mcpVaultOpt = yield* Effect.serviceOption(McpCredentialVault)

      const completeProjectIds = (input: string) =>
        Effect.gen(function*() {
          if (teamProjectStoreOpt._tag !== "Some") return [] as Array<string>
          const account = yield* McpCurrentAccount
          const projects = yield* teamProjectStoreOpt.value
            .listProjects(account.accountId, { includeArchived: false })
            .pipe(Effect.orElseSucceed(() => []))
          const prefix = input.trim().toLowerCase()
          return projects
            .map((p) => p.id)
            .filter((id) => prefix.length === 0 || id.toLowerCase().startsWith(prefix))
        })

      const projectsToolkitHandlers = makeProjectsToolkitHandlers({
        hub,
        eventStore,
        teamProjectStoreOpt,
        workspaceStoreOpt,
        coordinatorOpt,
        memoryLedgerOpt,
        ghPrOpt,
        mcpGatewayOpt,
        mcpVaultOpt
      })

      // ---- Resources & Parameterized Resource Templates ----

      const ProjectsListResource = McpServer.resource({
        uri: "openagents://projects",
        name: "projects",
        description: "OpenAgents Projects accessible to the authenticated account.",
        mimeType: "application/json",
        content: Effect.gen(function*() {
          if (teamProjectStoreOpt._tag !== "Some") {
            return JSON.stringify({ projects: [] }, null, 2)
          }
          const account = yield* McpCurrentAccount
          const projects = yield* teamProjectStoreOpt.value
            .listProjects(account.accountId, { includeArchived: false })
            .pipe(Effect.orElseSucceed(() => []))
          return JSON.stringify({ projects }, null, 2)
        })
      })

      const ProjectWorkspaceResource =
        McpServer.resource`openagents://projects/${McpSchema.param("projectId", Schema.String)}/workspace`({
          name: "project_workspace",
          description: "Complete Projects v2 workspace bundle (project, threads, PRs, library, routines, connectors, activity, usage).",
          mimeType: "application/json",
          completion: { projectId: completeProjectIds },
          content: (_uri, projectId) =>
            Effect.gen(function*() {
              if (workspaceStoreOpt._tag !== "Some") {
                return JSON.stringify({ error: "ProjectWorkspaceStore is not configured" })
              }
              const account = yield* McpCurrentAccount
              const workspace = yield* workspaceStoreOpt.value
                .getWorkspace(account.accountId, projectId)
                .pipe(Effect.orElseSucceed(() => null))
              if (!workspace) {
                return JSON.stringify({ error: `Project '${projectId}' not found` })
              }
              return JSON.stringify(
                { workspace, url: `${account.origin}/projects/${projectId}` },
                null,
                2
              )
            })
        })

      const ProjectMemoryResource =
        McpServer.resource`openagents://projects/${McpSchema.param("projectId", Schema.String)}/memory`({
          name: "project_memory",
          description: "Project Markdown memoryDoc plus active hash-chained Memory Ledger facts and chain verification.",
          mimeType: "application/json",
          completion: { projectId: completeProjectIds },
          content: (_uri, projectId) =>
            Effect.gen(function*() {
              const account = yield* McpCurrentAccount
              const project =
                teamProjectStoreOpt._tag === "Some"
                  ? yield* teamProjectStoreOpt.value
                      .getProject(account.accountId, projectId)
                      .pipe(Effect.orElseSucceed(() => null))
                  : null
              if (!project) {
                return JSON.stringify({ error: `Project '${projectId}' not found` })
              }
              const ledgerSearch =
                memoryLedgerOpt._tag === "Some"
                  ? yield* memoryLedgerOpt.value
                      .searchFacts(account.accountId, { scope: "project", ownerKey: projectId, limit: 100 })
                      .pipe(Effect.orElseSucceed(() => null))
                  : null
              const verification =
                memoryLedgerOpt._tag === "Some"
                  ? yield* memoryLedgerOpt.value
                      .verifyChain(account.accountId, { scope: "project", ownerKey: projectId })
                      .pipe(Effect.orElseSucceed(() => null))
                  : null
              return JSON.stringify(
                {
                  projectId,
                  memoryDoc: project.memoryDoc ?? "",
                  memoryUpdatedAtMs: project.memoryUpdatedAtMs ?? null,
                  ledger: ledgerSearch,
                  verification
                },
                null,
                2
              )
            })
        })

      const ProjectPrsResource =
        McpServer.resource`openagents://projects/${McpSchema.param("projectId", Schema.String)}/prs`({
          name: "project_prs",
          description: "Pull requests tracked in an OpenAgents Project, including CI check counts and automation flags.",
          mimeType: "application/json",
          completion: { projectId: completeProjectIds },
          content: (_uri, projectId) =>
            Effect.gen(function*() {
              if (workspaceStoreOpt._tag !== "Some") {
                return JSON.stringify({ error: "ProjectWorkspaceStore is not configured" })
              }
              const account = yield* McpCurrentAccount
              const workspace = yield* workspaceStoreOpt.value
                .getWorkspace(account.accountId, projectId)
                .pipe(Effect.orElseSucceed(() => null))
              if (!workspace) {
                return JSON.stringify({ error: `Project '${projectId}' not found` })
              }
              return JSON.stringify(
                { projectId, pullRequests: workspace.pullRequests },
                null,
                2
              )
            })
        })

      const ProjectLibraryResource =
        McpServer.resource`openagents://projects/${McpSchema.param("projectId", Schema.String)}/library`({
          name: "project_library",
          description: "Project Library uploads, agent artifacts, and comments.",
          mimeType: "application/json",
          completion: { projectId: completeProjectIds },
          content: (_uri, projectId) =>
            Effect.gen(function*() {
              if (workspaceStoreOpt._tag !== "Some") {
                return JSON.stringify({ error: "ProjectWorkspaceStore is not configured" })
              }
              const account = yield* McpCurrentAccount
              const workspace = yield* workspaceStoreOpt.value
                .getWorkspace(account.accountId, projectId)
                .pipe(Effect.orElseSucceed(() => null))
              if (!workspace) {
                return JSON.stringify({ error: `Project '${projectId}' not found` })
              }
              return JSON.stringify(
                { projectId, items: workspace.libraryItems },
                null,
                2
              )
            })
        })

      const ProjectRoutinesResource =
        McpServer.resource`openagents://projects/${McpSchema.param("projectId", Schema.String)}/routines`({
          name: "project_routines",
          description: "Scheduled Routines configured on an OpenAgents Project.",
          mimeType: "application/json",
          completion: { projectId: completeProjectIds },
          content: (_uri, projectId) =>
            Effect.gen(function*() {
              if (workspaceStoreOpt._tag !== "Some") {
                return JSON.stringify({ error: "ProjectWorkspaceStore is not configured" })
              }
              const account = yield* McpCurrentAccount
              const workspace = yield* workspaceStoreOpt.value
                .getWorkspace(account.accountId, projectId)
                .pipe(Effect.orElseSucceed(() => null))
              if (!workspace) {
                return JSON.stringify({ error: `Project '${projectId}' not found` })
              }
              return JSON.stringify(
                { projectId, routines: workspace.routines },
                null,
                2
              )
            })
        })

      // ---- Prompt ----

      const ProjectTriagePrompt = McpServer.prompt({
        name: "project_triage",
        title: "Triage OpenAgents Project Workspace",
        description:
          "Inspect an OpenAgents Project's blocked threads, open PRs/CI checks, routines, and memory ledger to produce an actionable triage plan.",
        parameters: {
          projectId: Schema.String,
          focus: Schema.optional(Schema.String)
        },
        content: (params) =>
          Effect.succeed(
            [
              `Triage OpenAgents Project '${params.projectId}' via OpenAgents MCP:`,
              ...(params.focus ? [`Focus area: ${params.focus}`] : []),
              `1. Read openagents://projects/${params.projectId}/workspace (or call get_project_workspace) to inspect active, waiting_on_user, and ready_for_review threads.`,
              `2. Review open PRs and CI status via list_project_prs (and sync_project_prs if GitHub is connected).`,
              `3. Check openagents://projects/${params.projectId}/memory and verify_memory_ledger for key project facts and conflicts.`,
              `4. Summarize blockers, answer waiting threads with answer_project_thread, or dispatch follow-up work via project_coordinator_message.`
            ].join("\n")
          )
      })

      return Layer.mergeAll(
        McpServer.toolkit(ProjectsMcpToolkit).pipe(Layer.provide(projectsToolkitHandlers)),
        ProjectsListResource,
        ProjectWorkspaceResource,
        ProjectMemoryResource,
        ProjectPrsResource,
        ProjectLibraryResource,
        ProjectRoutinesResource,
        ProjectTriagePrompt
      )
    })
  )
