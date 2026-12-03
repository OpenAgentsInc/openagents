// Firm reason: 6 (Approved apps/web strict TypeScript source for standalone openagents-mcp Projects v2 tool catalog, #14322).

export interface McpToolAnnotations {
  readonly title: string
  readonly readOnlyHint: boolean
  readonly destructiveHint: boolean
  readonly idempotentHint: boolean
  readonly openWorldHint: boolean
}

export interface McpToolDescriptor {
  readonly name: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
  readonly outputSchema: Readonly<Record<string, unknown>>
  readonly annotations: McpToolAnnotations
}

export const MCP_PROJECT_TOOLS: ReadonlyArray<McpToolDescriptor> = [
  {
    name: "list_projects",
    description:
      "List OpenAgents Projects accessible to the authenticated account (personal and team projects).",
    inputSchema: {
      type: "object",
      properties: {
        team_id: { type: "string" },
        include_archived: { type: "boolean" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["projects"],
      properties: { projects: { type: "array", items: { type: "object" } } }
    },
    annotations: {
      title: "List Projects",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "create_project",
    description:
      "Create a new OpenAgents Project workspace with optional repository, goal, instructions, and coordinator settings.",
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string" },
        team_id: { type: ["string", "null"] },
        icon: { type: "string" },
        description: { type: "string" },
        goal: { type: "string" },
        github_repo: { type: "string" },
        instructions: { type: "string" },
        default_environment_id: { type: ["string", "null"] },
        default_model: { type: ["string", "null"] },
        coordinator_model: { type: ["string", "null"] },
        coordinator_effort: { type: "string", enum: ["low", "medium", "high"] },
        thread_model: { type: ["string", "null"] },
        thread_effort: { type: "string", enum: ["low", "medium", "high"] },
        max_concurrent_threads: { type: "number" },
        plan_before_start: { type: "boolean" },
        auto_continue_on_limit_reset: { type: "boolean" },
        paused: { type: "boolean" },
        memory_doc: { type: "string" },
        default_tools: { type: "array", items: { type: "string" } },
        visibility: { type: "string", enum: ["private", "team", "public"] },
        pinned: { type: "boolean" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["project", "url"],
      properties: { project: { type: "object" }, url: { type: "string" } }
    },
    annotations: {
      title: "Create Project",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
    }
  },
  {
    name: "update_project",
    description:
      "Patch an existing OpenAgents Project (name, goal, instructions, coordinator/thread defaults, paused/archived/pinned state).",
    inputSchema: {
      type: "object",
      required: ["project_id"],
      properties: {
        project_id: { type: "string" },
        name: { type: "string" },
        icon: { type: "string" },
        description: { type: "string" },
        goal: { type: "string" },
        github_repo: { type: "string" },
        instructions: { type: "string" },
        default_environment_id: { type: ["string", "null"] },
        default_model: { type: ["string", "null"] },
        coordinator_model: { type: ["string", "null"] },
        coordinator_effort: { type: "string", enum: ["low", "medium", "high"] },
        thread_model: { type: ["string", "null"] },
        thread_effort: { type: "string", enum: ["low", "medium", "high"] },
        max_concurrent_threads: { type: "number" },
        plan_before_start: { type: "boolean" },
        auto_continue_on_limit_reset: { type: "boolean" },
        paused: { type: "boolean" },
        memory_doc: { type: "string" },
        default_tools: { type: "array", items: { type: "string" } },
        visibility: { type: "string", enum: ["private", "team", "public"] },
        pinned: { type: "boolean" },
        archived: { type: "boolean" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["project", "url"],
      properties: { project: { type: "object" }, url: { type: "string" } }
    },
    annotations: {
      title: "Update Project",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "delete_project",
    description: "Permanently remove an OpenAgents Project.",
    inputSchema: {
      type: "object",
      required: ["project_id"],
      properties: { project_id: { type: "string" } }
    },
    outputSchema: {
      type: "object",
      required: ["ok", "projectId"],
      properties: { ok: { type: "boolean" }, projectId: { type: "string" } }
    },
    annotations: {
      title: "Delete Project",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "get_project_workspace",
    description:
      "Fetch the complete Projects v2 workspace bundle: project metadata, coordinator conversation ID, threads, PRs, library items, routines, connectors, activity feed, and usage counts.",
    inputSchema: {
      type: "object",
      required: ["project_id"],
      properties: { project_id: { type: "string" } }
    },
    outputSchema: {
      type: "object",
      required: ["workspace", "url"],
      properties: { workspace: { type: "object" }, url: { type: "string" } }
    },
    annotations: {
      title: "Get Project Workspace",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "project_coordinator_message",
    description:
      "Send a message to the Project Coordinator (direct reply, proposed multi-thread plan, spawn threads, update memory, or create routines).",
    inputSchema: {
      type: "object",
      required: ["project_id", "text"],
      properties: {
        project_id: { type: "string" },
        text: { type: "string" },
        execution_target: { type: "string", enum: ["cloud", "desktop"] },
        desktop_host_id: { type: "string" },
        skip_plan: { type: "boolean" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["action", "coordinatorConversationId", "summary"],
      properties: {
        action: { type: "string" },
        coordinatorConversationId: { type: "string" },
        summary: { type: "string" },
        spawnedThreadIds: { type: "array", items: { type: "string" } },
        proposedPlan: { type: ["object", "null"] }
      }
    },
    annotations: {
      title: "Message Project Coordinator",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true
    }
  },
  {
    name: "project_launch_plan",
    description: "Approve and launch a Coordinator proposed multi-thread plan.",
    inputSchema: {
      type: "object",
      required: ["project_id", "tasks"],
      properties: {
        project_id: { type: "string" },
        tasks: { type: "array", items: { type: "object" } }
      }
    },
    outputSchema: {
      type: "object",
      required: ["action", "coordinatorConversationId", "summary"],
      properties: {
        action: { type: "string" },
        coordinatorConversationId: { type: "string" },
        summary: { type: "string" },
        spawnedThreadIds: { type: "array", items: { type: "string" } }
      }
    },
    annotations: {
      title: "Launch Project Plan",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true
    }
  },
  {
    name: "list_project_threads",
    description: "List worker threads in an OpenAgents Project, optionally filtered by triage state.",
    inputSchema: {
      type: "object",
      required: ["project_id"],
      properties: {
        project_id: { type: "string" },
        triage_state: {
          type: "string",
          enum: ["waiting_on_user", "ready_for_review", "working", "idle", "resolved"]
        }
      }
    },
    outputSchema: {
      type: "object",
      required: ["projectId", "coordinatorConversationId", "threads"],
      properties: {
        projectId: { type: "string" },
        coordinatorConversationId: { type: "string" },
        threads: { type: "array", items: { type: "object" } }
      }
    },
    annotations: {
      title: "List Project Threads",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "answer_project_thread",
    description: "Send a quick answer to a blocked project worker thread (`waiting_on_user`).",
    inputSchema: {
      type: "object",
      required: ["project_id", "thread_id", "answer"],
      properties: {
        project_id: { type: "string" },
        thread_id: { type: "string" },
        answer: { type: "string" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["thread"],
      properties: { thread: { type: "object" } }
    },
    annotations: {
      title: "Answer Project Thread",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true
    }
  },
  {
    name: "update_project_thread",
    description: "Update a project worker thread's metadata, triage state, progress, or read flag.",
    inputSchema: {
      type: "object",
      required: ["project_id", "thread_id"],
      properties: {
        project_id: { type: "string" },
        thread_id: { type: "string" },
        title: { type: "string" },
        branch_name: { type: "string" },
        triage_state: {
          type: "string",
          enum: ["waiting_on_user", "ready_for_review", "working", "idle", "resolved"]
        },
        triage_summary: { type: "string" },
        blocked_question: { type: ["string", "null"] },
        progress_done: { type: "number" },
        progress_total: { type: "number" },
        unread: { type: "boolean" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["thread"],
      properties: { thread: { type: "object" } }
    },
    annotations: {
      title: "Update Project Thread",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "list_project_prs",
    description:
      "List pull requests tracked in an OpenAgents Project, optionally filtered by status.",
    inputSchema: {
      type: "object",
      required: ["project_id"],
      properties: {
        project_id: { type: "string" },
        status: { type: "string", enum: ["draft", "open", "approved", "merged", "closed"] }
      }
    },
    outputSchema: {
      type: "object",
      required: ["projectId", "pullRequests"],
      properties: {
        projectId: { type: "string" },
        pullRequests: { type: "array", items: { type: "object" } }
      }
    },
    annotations: {
      title: "List Project PRs",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "sync_project_prs",
    description:
      "Synchronize open project pull requests and CI check statuses from GitHub, evaluating auto-fix CI and auto-merge directives.",
    inputSchema: {
      type: "object",
      required: ["project_id"],
      properties: { project_id: { type: "string" } }
    },
    outputSchema: {
      type: "object",
      required: ["projectId", "prs", "syncedCount"],
      properties: {
        projectId: { type: "string" },
        prs: { type: "array", items: { type: "object" } },
        syncedCount: { type: "number" },
        autoFixedPrIds: { type: "array", items: { type: "string" } },
        autoMergedPrIds: { type: "array", items: { type: "string" } },
        errors: { type: "array", items: { type: "object" } }
      }
    },
    annotations: {
      title: "Sync Project PRs",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true
    }
  },
  {
    name: "merge_project_pr",
    description: "Merge a tracked project pull request directly on GitHub and mark it merged.",
    inputSchema: {
      type: "object",
      required: ["project_id", "pr_id"],
      properties: {
        project_id: { type: "string" },
        pr_id: { type: "string" },
        merge_method: { type: "string", enum: ["squash", "merge", "rebase"] },
        commit_title: { type: "string" },
        idempotency_key: { type: "string" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["pr", "sha", "message"],
      properties: {
        pr: { type: ["object", "null"] },
        sha: { type: ["string", "null"] },
        message: { type: "string" }
      }
    },
    annotations: {
      title: "Merge Project PR",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true
    }
  },
  {
    name: "list_project_library",
    description: "List documents, uploads, and agent artifacts stored in a project's Library.",
    inputSchema: {
      type: "object",
      required: ["project_id"],
      properties: {
        project_id: { type: "string" },
        kind: { type: "string", enum: ["upload", "artifact"] },
        folder: { type: "string" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["projectId", "items"],
      properties: {
        projectId: { type: "string" },
        items: { type: "array", items: { type: "object" } }
      }
    },
    annotations: {
      title: "List Project Library",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "add_project_library_item",
    description: "Create or update an artifact or document in a project's Library.",
    inputSchema: {
      type: "object",
      required: ["project_id", "title", "content"],
      properties: {
        project_id: { type: "string" },
        id: { type: "string" },
        kind: { type: "string", enum: ["upload", "artifact"] },
        folder: { type: "string" },
        title: { type: "string" },
        mime_type: { type: "string" },
        content: { type: "string" },
        summary: { type: "string" },
        source_conversation_id: { type: ["string", "null"] },
        pinned: { type: "boolean" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["item"],
      properties: { item: { type: "object" } }
    },
    annotations: {
      title: "Add Project Library Item",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
    }
  },
  {
    name: "comment_project_library_item",
    description: "Add a comment to a project Library artifact or upload.",
    inputSchema: {
      type: "object",
      required: ["project_id", "item_id", "text"],
      properties: {
        project_id: { type: "string" },
        item_id: { type: "string" },
        text: { type: "string" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["item"],
      properties: { item: { type: "object" } }
    },
    annotations: {
      title: "Comment on Project Library Item",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
    }
  },
  {
    name: "delete_project_library_item",
    description: "Delete an item from a project's Library.",
    inputSchema: {
      type: "object",
      required: ["project_id", "item_id"],
      properties: {
        project_id: { type: "string" },
        item_id: { type: "string" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["ok", "itemId"],
      properties: { ok: { type: "boolean" }, itemId: { type: "string" } }
    },
    annotations: {
      title: "Delete Project Library Item",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "list_project_routines",
    description: "List scheduled Routines configured on an OpenAgents Project.",
    inputSchema: {
      type: "object",
      required: ["project_id"],
      properties: { project_id: { type: "string" } }
    },
    outputSchema: {
      type: "object",
      required: ["projectId", "routines"],
      properties: {
        projectId: { type: "string" },
        routines: { type: "array", items: { type: "object" } }
      }
    },
    annotations: {
      title: "List Project Routines",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "create_project_routine",
    description: "Create a scheduled Routine on an OpenAgents Project.",
    inputSchema: {
      type: "object",
      required: ["project_id", "name", "prompt"],
      properties: {
        project_id: { type: "string" },
        name: { type: "string" },
        prompt: { type: "string" },
        schedule_label: { type: "string" },
        cron_expression: { type: "string" },
        timezone: { type: "string" },
        enabled: { type: "boolean" },
        misfire_window_ms: { type: "number" },
        overlap_policy: { type: "string", enum: ["skip_if_running", "queue", "cancel_previous"] },
        max_retries: { type: "number" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["routine"],
      properties: { routine: { type: "object" } }
    },
    annotations: {
      title: "Create Project Routine",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
    }
  },
  {
    name: "update_project_routine",
    description:
      "Toggle enabled state or update schedule/prompt/settings on an existing Project Routine.",
    inputSchema: {
      type: "object",
      required: ["project_id", "routine_id"],
      properties: {
        project_id: { type: "string" },
        routine_id: { type: "string" },
        name: { type: "string" },
        prompt: { type: "string" },
        schedule_label: { type: "string" },
        cron_expression: { type: "string" },
        timezone: { type: "string" },
        enabled: { type: "boolean" },
        misfire_window_ms: { type: "number" },
        overlap_policy: { type: "string", enum: ["skip_if_running", "queue", "cancel_previous"] },
        max_retries: { type: "number" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["routine"],
      properties: { routine: { type: "object" } }
    },
    annotations: {
      title: "Update Project Routine",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "run_project_routine",
    description: "Trigger an immediate on-demand run of a Project Routine via the Coordinator.",
    inputSchema: {
      type: "object",
      required: ["project_id", "routine_id"],
      properties: {
        project_id: { type: "string" },
        routine_id: { type: "string" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["thread"],
      properties: { thread: { type: "object" } }
    },
    annotations: {
      title: "Run Project Routine",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true
    }
  },
  {
    name: "delete_project_routine",
    description: "Delete a scheduled Routine from a Project.",
    inputSchema: {
      type: "object",
      required: ["project_id", "routine_id"],
      properties: {
        project_id: { type: "string" },
        routine_id: { type: "string" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["ok", "routineId"],
      properties: { ok: { type: "boolean" }, routineId: { type: "string" } }
    },
    annotations: {
      title: "Delete Project Routine",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "get_project_memory",
    description:
      "Read a project's Markdown memory document (`memoryDoc`) and last-updated timestamp.",
    inputSchema: {
      type: "object",
      required: ["project_id"],
      properties: { project_id: { type: "string" } }
    },
    outputSchema: {
      type: "object",
      required: ["projectId", "memoryDoc", "memoryUpdatedAtMs"],
      properties: {
        projectId: { type: "string" },
        memoryDoc: { type: "string" },
        memoryUpdatedAtMs: { type: ["number", "null"] }
      }
    },
    annotations: {
      title: "Get Project Memory",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "update_project_memory",
    description: "Replace or apply an instruction to a project's Markdown memory document.",
    inputSchema: {
      type: "object",
      required: ["project_id", "text"],
      properties: {
        project_id: { type: "string" },
        mode: { type: "string", enum: ["replace", "instruction"] },
        text: { type: "string" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["projectId", "memoryDoc", "memoryUpdatedAtMs"],
      properties: {
        projectId: { type: "string" },
        memoryDoc: { type: "string" },
        memoryUpdatedAtMs: { type: ["number", "null"] }
      }
    },
    annotations: {
      title: "Update Project Memory",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "list_memory_facts",
    description: "Search and rank active facts in the hash-chained Memory Ledger (#14172).",
    inputSchema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["session", "user", "project", "team"] },
        owner_key: { type: "string" },
        project_id: { type: "string" },
        query: { type: "string" },
        limit: { type: "number" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["facts", "conflicts", "conflictKeys", "totalActive"],
      properties: {
        facts: { type: "array", items: { type: "object" } },
        conflicts: { type: "array", items: { type: "object" } },
        conflictKeys: { type: "array", items: { type: "string" } },
        totalActive: { type: "number" }
      }
    },
    annotations: {
      title: "List Memory Ledger Facts",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "upsert_memory_fact",
    description:
      "Remember a new fact or revise an existing fact (when `reason` is set) in the hash-chained Memory Ledger (#14172). Enforces fail-closed secret scanning.",
    inputSchema: {
      type: "object",
      required: ["scope", "key", "text"],
      properties: {
        scope: { type: "string", enum: ["session", "user", "project", "team"] },
        owner_key: { type: "string" },
        project_id: { type: "string" },
        key: { type: "string" },
        text: { type: "string" },
        reason: { type: "string", enum: ["correction", "update", "resolve"] },
        source_kind: { type: "string", enum: ["event", "cite"] },
        source_ref: { type: "string" },
        source_conversation_id: { type: "string" },
        source_turn_id: { type: "string" },
        citation_ref: { type: "string" },
        valid_from_ms: { type: "number" },
        valid_until_ms: { type: "number" },
        ttl_ms: { type: "number" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["ok", "op", "fact", "event"],
      properties: {
        ok: { type: "boolean" },
        op: { type: "string" },
        fact: { type: "object" },
        event: { type: "object" },
        digestPrefix: { type: "string" }
      }
    },
    annotations: {
      title: "Upsert Memory Ledger Fact",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
    }
  },
  {
    name: "delete_memory_fact",
    description:
      "Cryptographically forget/redact a fact key in the hash-chained Memory Ledger (#14172) while preserving SHA-256 chain integrity.",
    inputSchema: {
      type: "object",
      required: ["scope", "key"],
      properties: {
        scope: { type: "string", enum: ["session", "user", "project", "team"] },
        owner_key: { type: "string" },
        project_id: { type: "string" },
        key: { type: "string" },
        source_ref: { type: "string" },
        source_conversation_id: { type: "string" },
        source_turn_id: { type: "string" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["ok", "op", "key", "chainVerified"],
      properties: {
        ok: { type: "boolean" },
        op: { type: "string" },
        key: { type: "string" },
        chainVerified: { type: "boolean" }
      }
    },
    annotations: {
      title: "Delete Memory Ledger Fact",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "verify_memory_ledger",
    description:
      "Verify the full SHA-256 hash chain and redaction commitments of a Memory Ledger scope.",
    inputSchema: {
      type: "object",
      required: ["scope"],
      properties: {
        scope: { type: "string", enum: ["session", "user", "project", "team"] },
        owner_key: { type: "string" },
        project_id: { type: "string" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["ok", "status", "checkedCount", "headDigest"],
      properties: {
        ok: { type: "boolean" },
        status: { type: "string" },
        checkedCount: { type: "number" },
        headDigest: { type: "string" }
      }
    },
    annotations: {
      title: "Verify Memory Ledger",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "list_project_connectors",
    description:
      "List MCP connectors mounted on a project (with Gateway health) plus catalog connectors.",
    inputSchema: {
      type: "object",
      required: ["project_id"],
      properties: { project_id: { type: "string" } }
    },
    outputSchema: {
      type: "object",
      required: ["projectId", "connectors", "catalogConnectors"],
      properties: {
        projectId: { type: "string" },
        connectors: { type: "array", items: { type: "object" } },
        catalogConnectors: { type: "array", items: { type: "object" } }
      }
    },
    annotations: {
      title: "List Project Connectors",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "list_project_connector_tools",
    description: "Discover live tools across a project's enabled MCP connectors.",
    inputSchema: {
      type: "object",
      required: ["project_id"],
      properties: {
        project_id: { type: "string" },
        connector_id: { type: "string" },
        query: { type: "string" },
        refresh: { type: "boolean" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["projectId", "tools"],
      properties: {
        projectId: { type: "string" },
        tools: { type: "array", items: { type: "object" } },
        fromCache: { type: "boolean" },
        authRequired: { type: "array", items: { type: "object" } },
        errors: { type: "array", items: { type: "object" } }
      }
    },
    annotations: {
      title: "List Project Connector Tools",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    }
  },
  {
    name: "call_project_connector_tool",
    description: "Invoke a tool on one of a project's mounted MCP connectors via the MCP Gateway.",
    inputSchema: {
      type: "object",
      required: ["project_id"],
      properties: {
        project_id: { type: "string" },
        connector_id: { type: "string" },
        tool_name: { type: "string" },
        qualified_name: { type: "string" },
        arguments: { type: "object" },
        timeout_ms: { type: "number" },
        idempotency_key: { type: "string" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["status"],
      properties: {
        status: { type: "string" },
        connectorId: { type: "string" },
        toolName: { type: "string" },
        result: { type: "object" }
      }
    },
    annotations: {
      title: "Call Project Connector Tool",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true
    }
  }
]
