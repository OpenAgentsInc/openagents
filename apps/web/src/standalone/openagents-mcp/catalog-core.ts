// Firm reason: 6 (Approved apps/web strict TypeScript source for standalone openagents-mcp core catalog, #14322).
import {
  MCP_PROJECT_TOOLS,
  type McpToolAnnotations,
  type McpToolDescriptor
} from "./catalog-projects.ts"
import { MCP_RSI_TOOLS } from "./catalog-rsi.ts"

export type { McpToolAnnotations, McpToolDescriptor }

export const LATEST_PROTOCOL_VERSION = "2026-07-28"
export const SUPPORTED_PROTOCOL_VERSIONS: ReadonlyArray<string> = [
  "2026-07-28",
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05"
]

export interface McpResourceDescriptor {
  readonly uri: string
  readonly name: string
  readonly description: string
  readonly mimeType: string
}

export interface McpResourceTemplateDescriptor {
  readonly uriTemplate: string
  readonly name: string
  readonly description: string
  readonly mimeType: string
}

export interface McpPromptArgument {
  readonly name: string
  readonly description: string
  readonly required: boolean
}

export interface McpPromptDescriptor {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly arguments: ReadonlyArray<McpPromptArgument>
}

export const SERVER_INFO = {
  name: "openagents-mcp",
  version: "2.0.0",
  description: "OpenAgents Cloud Control Plane, Projects v2 & Connected Desktop MCP Server",
  websiteUrl: "https://openagents.com"
} as const

export const SERVER_INSTRUCTIONS =
  "Manage OpenAgents Cloud conversations, Projects v2 workspaces (coordinator, threads, PRs, library, routines, hash-chained memory ledger, project MCP connectors), OpenAgents RSI recursive self-improvement loops (rsi_onboard, rsi_start, rsi_run_shift, rsi_status, rsi_pause, rsi_resume, rsi_set_cap), durable tasks, and connected desktop hosts."

export const SERVER_CAPABILITIES = {
  tools: { listChanged: false },
  resources: { subscribe: false, listChanged: false },
  prompts: { listChanged: false },
  extensions: {
    "io.modelcontextprotocol/tasks": {
      list: false,
      update: true,
      cancel: true
    }
  }
} as const

const MCP_CORE_TOOLS: ReadonlyArray<McpToolDescriptor> = [
  {
    name: "list_conversations",
    description:
      "List conversations on OpenAgents (https://openagents.com) for the authenticated account.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "Max conversations to return (default 25)." },
        archived: {
          type: "boolean",
          description: "Include archived conversations (default false)."
        }
      }
    },
    outputSchema: {
      type: "object",
      required: ["conversations"],
      properties: {
        conversations: { type: "array", items: { type: "object" } },
        transport: { type: "string" }
      }
    },
    annotations: {
      title: "List Conversations",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "create_conversation",
    description: "Create a new OpenAgents Cloud conversation visible in the user's web sidebar.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Optional initial conversation title." },
        model: { type: "string", description: "Optional model ID (defaults to account routing)." }
      }
    },
    outputSchema: {
      type: "object",
      required: ["conversation", "url"],
      properties: {
        conversation: { type: "object" },
        url: { type: "string" }
      }
    },
    annotations: {
      title: "Create Conversation",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
    }
  },
  {
    name: "send_message",
    description:
      "Send a prompt/message to an OpenAgents Cloud conversation (creates a new conversation if conversation_id is omitted). Set wait=true to poll until the Neon Core agent finishes and return the assistant reply + tool summary.",
    inputSchema: {
      type: "object",
      required: ["message"],
      properties: {
        conversation_id: {
          type: "string",
          description: "Existing conversation UUID; omit to create a new chat."
        },
        title: { type: "string", description: "Optional title when creating a new conversation." },
        message: { type: "string", description: "The user prompt to send to the agent." },
        model: {
          type: "string",
          description: "Optional model ID (defaults to google/gemini-4-neon)."
        },
        mode: {
          type: "string",
          enum: ["auto", "plan", "full"],
          description: "Permission mode (default auto)."
        },
        environment_id: { type: "string", description: "Optional sandbox environment ID." },
        wait: {
          type: "boolean",
          description: "If true, wait up to timeout_seconds for turn completion (default false)."
        },
        timeout_seconds: {
          type: "number",
          description: "Max seconds to wait when wait=true (default 180, max 600)."
        }
      }
    },
    outputSchema: {
      type: "object",
      required: ["ok", "conversationId", "url", "status"],
      properties: {
        ok: { type: "boolean" },
        conversationId: { type: "string" },
        taskId: { type: "string" },
        url: { type: "string" },
        status: { type: "string" },
        assistantText: { type: "string" },
        toolCalls: { type: "array", items: { type: "object" } },
        eventCount: { type: "number" }
      }
    },
    annotations: {
      title: "Send Message",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true
    }
  },
  {
    name: "get_conversation",
    description:
      "Fetch a conversation's metadata, active turn status, and recent persisted events/messages.",
    inputSchema: {
      type: "object",
      required: ["conversation_id"],
      properties: {
        conversation_id: { type: "string" },
        after_event_id: {
          type: "number",
          description: "Only return events with id > after_event_id."
        },
        limit: { type: "number", description: "Max events to return (default 100)." }
      }
    },
    outputSchema: {
      type: "object",
      required: ["conversation", "url", "summary", "events"],
      properties: {
        conversation: { type: "object" },
        url: { type: "string" },
        summary: { type: "object" },
        events: { type: "array", items: { type: "object" } }
      }
    },
    annotations: {
      title: "Get Conversation",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "steer_or_stop",
    description:
      "Steer a currently running OpenAgents session with follow-up guidance, or stop/cancel it.",
    inputSchema: {
      type: "object",
      required: ["conversation_id", "action"],
      properties: {
        conversation_id: { type: "string" },
        action: { type: "string", enum: ["steer", "stop"] },
        message: { type: "string", description: "Steering text (required when action='steer')." }
      }
    },
    outputSchema: {
      type: "object",
      required: ["ok", "conversationId", "action"],
      properties: {
        ok: { type: "boolean" },
        conversationId: { type: "string" },
        action: { type: "string" },
        response: { type: "object" }
      }
    },
    annotations: {
      title: "Steer or Stop Session",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
    }
  },
  {
    name: "list_desktop_hosts",
    description:
      "List connected personal computers (Mac, Linux/NixOS desktops, GPU workstations), online status, active NIP-HOST grants, and admitted NIP-WS workspace roots.",
    inputSchema: { type: "object", properties: {} },
    outputSchema: {
      type: "object",
      required: ["hosts"],
      properties: {
        hosts: { type: "array", items: { type: "object" } }
      }
    },
    annotations: {
      title: "List Desktop Hosts",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "desktop_exec",
    description:
      "Delegate a scoped shell command directly to a connected desktop host inside an admitted NIP-WS workspace root.",
    inputSchema: {
      type: "object",
      required: ["command"],
      properties: {
        host: {
          type: "string",
          description:
            "Host label (e.g. 'coderos-4080', 'ChristohersMBP2.lan'), hostname, or host ID."
        },
        command: { type: "string", description: "Shell command to run on the connected desktop." },
        cwd: {
          type: "string",
          description:
            "Working directory inside an admitted workspace root (optional; defaults to first admitted root)."
        },
        timeout_ms: {
          type: "number",
          description: "Execution timeout in ms (default 60000, max 180000)."
        }
      }
    },
    outputSchema: {
      type: "object",
      required: ["ok"],
      properties: {
        ok: { type: "boolean" },
        requestId: { type: "string" },
        hostId: { type: "string" },
        exitCode: { type: ["number", "null"] },
        stdout: { type: "string" },
        stderr: { type: "string" },
        truncated: { type: "boolean" },
        durationMs: { type: "number" }
      }
    },
    annotations: {
      title: "Execute on Desktop Host",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true
    }
  },
  {
    name: "revoke_desktop_host",
    description:
      "Immediately revoke active NIP-HOST grants on a connected desktop host and bump its revocation epoch.",
    inputSchema: {
      type: "object",
      required: ["host_id"],
      properties: {
        host_id: { type: "string", description: "Exact desktop host ID." },
        reason: { type: "string", description: "Optional audit reason." }
      }
    },
    outputSchema: {
      type: "object",
      required: ["hostId", "epoch", "revokedCount"],
      properties: {
        hostId: { type: "string" },
        epoch: { type: "number" },
        revokedCount: { type: "number" }
      }
    },
    annotations: {
      title: "Revoke Desktop Host",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false
    }
  }
]

export const MCP_TOOLS: ReadonlyArray<McpToolDescriptor> = [
  ...MCP_CORE_TOOLS,
  ...MCP_PROJECT_TOOLS,
  ...MCP_RSI_TOOLS
]

export const MCP_RESOURCES: ReadonlyArray<McpResourceDescriptor> = [
  {
    uri: "openagents://conversations",
    name: "conversations",
    description: "Recent OpenAgents Cloud conversations for the authenticated account.",
    mimeType: "application/json"
  },
  {
    uri: "openagents://hosts",
    name: "desktop_hosts",
    description:
      "Connected desktop hosts, online status, active grants, and admitted workspace roots.",
    mimeType: "application/json"
  },
  {
    uri: "openagents://projects",
    name: "projects",
    description: "OpenAgents Projects accessible to the authenticated account.",
    mimeType: "application/json"
  }
]

export const MCP_RESOURCE_TEMPLATES: ReadonlyArray<McpResourceTemplateDescriptor> = [
  {
    uriTemplate: "openagents://conversations/{conversationId}",
    name: "conversation_detail",
    description: "Read a specific OpenAgents conversation metadata and recent event log.",
    mimeType: "application/json"
  },
  {
    uriTemplate: "openagents://projects/{projectId}/workspace",
    name: "project_workspace",
    description:
      "Complete Projects v2 workspace bundle (project, threads, PRs, library, routines, connectors, activity, usage).",
    mimeType: "application/json"
  },
  {
    uriTemplate: "openagents://projects/{projectId}/memory",
    name: "project_memory",
    description:
      "Project Markdown memoryDoc plus active hash-chained Memory Ledger facts and chain verification.",
    mimeType: "application/json"
  },
  {
    uriTemplate: "openagents://projects/{projectId}/prs",
    name: "project_prs",
    description:
      "Pull requests tracked in an OpenAgents Project, including CI check counts and automation flags.",
    mimeType: "application/json"
  },
  {
    uriTemplate: "openagents://projects/{projectId}/library",
    name: "project_library",
    description: "Project Library uploads, agent artifacts, and comments.",
    mimeType: "application/json"
  },
  {
    uriTemplate: "openagents://projects/{projectId}/routines",
    name: "project_routines",
    description: "Scheduled Routines configured on an OpenAgents Project.",
    mimeType: "application/json"
  }
]

export const MCP_PROMPTS: ReadonlyArray<McpPromptDescriptor> = [
  {
    name: "delegate_task",
    title: "Delegate Engineering Task",
    description:
      "Compose a structured prompt to delegate an engineering task to an OpenAgents Cloud or desktop worker.",
    arguments: [
      { name: "goal", description: "Engineering goal to accomplish", required: true },
      { name: "repo", description: "Optional repository slug", required: false },
      { name: "host", description: "Optional preferred desktop host", required: false }
    ]
  },
  {
    name: "debug_desktop_host",
    title: "Debug Connected Desktop Host",
    description:
      "Diagnose an issue on a connected Mac/Linux desktop host using scoped NIP-WS commands.",
    arguments: [
      { name: "host", description: "Connected desktop host label or ID", required: true },
      { name: "symptom", description: "Optional observed symptom", required: false }
    ]
  },
  {
    name: "project_triage",
    title: "Triage OpenAgents Project Workspace",
    description:
      "Inspect an OpenAgents Project's blocked threads, open PRs/CI checks, routines, and memory ledger to produce an actionable triage plan.",
    arguments: [
      { name: "projectId", description: "Project ID to triage", required: true },
      { name: "focus", description: "Optional triage focus area", required: false }
    ]
  }
]
