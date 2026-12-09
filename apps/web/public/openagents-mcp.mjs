#!/usr/bin/env node
// Firm reason: 6 (Bundled standalone openagents-mcp stdio server from strict TypeScript source, #14322).
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import os from "node:os";
// src/standalone/env-utils.ts
var isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var parseJsonSafe = (raw) => {
	try {
		return {
			ok: true,
			value: JSON.parse(raw)
		};
	} catch {
		return { ok: false };
	}
};
var parseEnvFile = (filePath) => {
	const out = {};
	try {
		const raw = fs.readFileSync(filePath, "utf8");
		for (const line of raw.split("\n")) {
			const t = line.trim();
			if (!t || t.startsWith("#")) continue;
			const eq = t.indexOf("=");
			if (eq <= 0) continue;
			const k = t.slice(0, eq).trim();
			let v = t.slice(eq + 1).trim();
			if (v.startsWith("\"") && v.endsWith("\"") || v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1);
			out[k] = v;
		}
	} catch {}
	return out;
};
// src/standalone/openagents-mcp/catalog-projects.ts
var MCP_PROJECT_TOOLS = [
	{
		name: "list_projects",
		description: "List OpenAgents Projects accessible to the authenticated account (personal and team projects).",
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
		description: "Create a new OpenAgents Project workspace with optional repository, goal, instructions, and coordinator settings.",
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
				coordinator_effort: {
					type: "string",
					enum: [
						"low",
						"medium",
						"high"
					]
				},
				thread_model: { type: ["string", "null"] },
				thread_effort: {
					type: "string",
					enum: [
						"low",
						"medium",
						"high"
					]
				},
				max_concurrent_threads: { type: "number" },
				plan_before_start: { type: "boolean" },
				auto_continue_on_limit_reset: { type: "boolean" },
				paused: { type: "boolean" },
				memory_doc: { type: "string" },
				default_tools: { type: "array", items: { type: "string" } },
				visibility: {
					type: "string",
					enum: [
						"private",
						"team",
						"public"
					]
				},
				pinned: { type: "boolean" }
			}
		},
		outputSchema: {
			type: "object",
			required: ["project", "url"],
			properties: {
				project: { type: "object" },
				url: { type: "string" }
			}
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
		description: "Patch an existing OpenAgents Project (name, goal, instructions, coordinator/thread defaults, paused/archived/pinned state).",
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
				coordinator_effort: {
					type: "string",
					enum: [
						"low",
						"medium",
						"high"
					]
				},
				thread_model: { type: ["string", "null"] },
				thread_effort: {
					type: "string",
					enum: [
						"low",
						"medium",
						"high"
					]
				},
				max_concurrent_threads: { type: "number" },
				plan_before_start: { type: "boolean" },
				auto_continue_on_limit_reset: { type: "boolean" },
				paused: { type: "boolean" },
				memory_doc: { type: "string" },
				default_tools: { type: "array", items: { type: "string" } },
				visibility: {
					type: "string",
					enum: [
						"private",
						"team",
						"public"
					]
				},
				pinned: { type: "boolean" },
				archived: { type: "boolean" }
			}
		},
		outputSchema: {
			type: "object",
			required: ["project", "url"],
			properties: {
				project: { type: "object" },
				url: { type: "string" }
			}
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
			properties: {
				ok: { type: "boolean" },
				projectId: { type: "string" }
			}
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
		description: "Fetch the complete Projects v2 workspace bundle: project metadata, coordinator conversation ID, threads, PRs, library items, routines, connectors, activity feed, and usage counts.",
		inputSchema: {
			type: "object",
			required: ["project_id"],
			properties: { project_id: { type: "string" } }
		},
		outputSchema: {
			type: "object",
			required: ["workspace", "url"],
			properties: {
				workspace: { type: "object" },
				url: { type: "string" }
			}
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
		description: "Send a message to the Project Coordinator (direct reply, proposed multi-thread plan, spawn threads, update memory, or create routines).",
		inputSchema: {
			type: "object",
			required: ["project_id", "text"],
			properties: {
				project_id: { type: "string" },
				text: { type: "string" },
				execution_target: {
					type: "string",
					enum: ["cloud", "desktop"]
				},
				desktop_host_id: { type: "string" },
				skip_plan: { type: "boolean" }
			}
		},
		outputSchema: {
			type: "object",
			required: [
				"action",
				"coordinatorConversationId",
				"summary"
			],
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
			required: [
				"action",
				"coordinatorConversationId",
				"summary"
			],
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
					enum: [
						"waiting_on_user",
						"ready_for_review",
						"working",
						"idle",
						"resolved"
					]
				}
			}
		},
		outputSchema: {
			type: "object",
			required: [
				"projectId",
				"coordinatorConversationId",
				"threads"
			],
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
			required: [
				"project_id",
				"thread_id",
				"answer"
			],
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
					enum: [
						"waiting_on_user",
						"ready_for_review",
						"working",
						"idle",
						"resolved"
					]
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
		description: "List pull requests tracked in an OpenAgents Project, optionally filtered by status.",
		inputSchema: {
			type: "object",
			required: ["project_id"],
			properties: {
				project_id: { type: "string" },
				status: {
					type: "string",
					enum: [
						"draft",
						"open",
						"approved",
						"merged",
						"closed"
					]
				}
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
		description: "Synchronize open project pull requests and CI check statuses from GitHub, evaluating auto-fix CI and auto-merge directives.",
		inputSchema: {
			type: "object",
			required: ["project_id"],
			properties: { project_id: { type: "string" } }
		},
		outputSchema: {
			type: "object",
			required: [
				"projectId",
				"prs",
				"syncedCount"
			],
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
				merge_method: {
					type: "string",
					enum: [
						"squash",
						"merge",
						"rebase"
					]
				},
				commit_title: { type: "string" },
				idempotency_key: { type: "string" }
			}
		},
		outputSchema: {
			type: "object",
			required: [
				"pr",
				"sha",
				"message"
			],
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
				kind: {
					type: "string",
					enum: ["upload", "artifact"]
				},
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
			required: [
				"project_id",
				"title",
				"content"
			],
			properties: {
				project_id: { type: "string" },
				id: { type: "string" },
				kind: {
					type: "string",
					enum: ["upload", "artifact"]
				},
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
			required: [
				"project_id",
				"item_id",
				"text"
			],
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
			properties: {
				ok: { type: "boolean" },
				itemId: { type: "string" }
			}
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
			required: [
				"project_id",
				"name",
				"prompt"
			],
			properties: {
				project_id: { type: "string" },
				name: { type: "string" },
				prompt: { type: "string" },
				schedule_label: { type: "string" },
				cron_expression: { type: "string" },
				timezone: { type: "string" },
				enabled: { type: "boolean" },
				misfire_window_ms: { type: "number" },
				overlap_policy: {
					type: "string",
					enum: [
						"skip_if_running",
						"queue",
						"cancel_previous"
					]
				},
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
		description: "Toggle enabled state or update schedule/prompt/settings on an existing Project Routine.",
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
				overlap_policy: {
					type: "string",
					enum: [
						"skip_if_running",
						"queue",
						"cancel_previous"
					]
				},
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
			properties: {
				ok: { type: "boolean" },
				routineId: { type: "string" }
			}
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
		description: "Read a project's Markdown memory document (`memoryDoc`) and last-updated timestamp.",
		inputSchema: {
			type: "object",
			required: ["project_id"],
			properties: { project_id: { type: "string" } }
		},
		outputSchema: {
			type: "object",
			required: [
				"projectId",
				"memoryDoc",
				"memoryUpdatedAtMs"
			],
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
				mode: {
					type: "string",
					enum: ["replace", "instruction"]
				},
				text: { type: "string" }
			}
		},
		outputSchema: {
			type: "object",
			required: [
				"projectId",
				"memoryDoc",
				"memoryUpdatedAtMs"
			],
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
				scope: {
					type: "string",
					enum: [
						"session",
						"user",
						"project",
						"team"
					]
				},
				owner_key: { type: "string" },
				project_id: { type: "string" },
				query: { type: "string" },
				limit: { type: "number" }
			}
		},
		outputSchema: {
			type: "object",
			required: [
				"facts",
				"conflicts",
				"conflictKeys",
				"totalActive"
			],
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
		description: "Remember a new fact or revise an existing fact (when `reason` is set) in the hash-chained Memory Ledger (#14172). Enforces fail-closed secret scanning.",
		inputSchema: {
			type: "object",
			required: [
				"scope",
				"key",
				"text"
			],
			properties: {
				scope: {
					type: "string",
					enum: [
						"session",
						"user",
						"project",
						"team"
					]
				},
				owner_key: { type: "string" },
				project_id: { type: "string" },
				key: { type: "string" },
				text: { type: "string" },
				reason: {
					type: "string",
					enum: [
						"correction",
						"update",
						"resolve"
					]
				},
				source_kind: {
					type: "string",
					enum: ["event", "cite"]
				},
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
			required: [
				"ok",
				"op",
				"fact",
				"event"
			],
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
		description: "Cryptographically forget/redact a fact key in the hash-chained Memory Ledger (#14172) while preserving SHA-256 chain integrity.",
		inputSchema: {
			type: "object",
			required: ["scope", "key"],
			properties: {
				scope: {
					type: "string",
					enum: [
						"session",
						"user",
						"project",
						"team"
					]
				},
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
			required: [
				"ok",
				"op",
				"key",
				"chainVerified"
			],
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
		description: "Verify the full SHA-256 hash chain and redaction commitments of a Memory Ledger scope.",
		inputSchema: {
			type: "object",
			required: ["scope"],
			properties: {
				scope: {
					type: "string",
					enum: [
						"session",
						"user",
						"project",
						"team"
					]
				},
				owner_key: { type: "string" },
				project_id: { type: "string" }
			}
		},
		outputSchema: {
			type: "object",
			required: [
				"ok",
				"status",
				"checkedCount",
				"headDigest"
			],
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
		description: "List MCP connectors mounted on a project (with Gateway health) plus catalog connectors.",
		inputSchema: {
			type: "object",
			required: ["project_id"],
			properties: { project_id: { type: "string" } }
		},
		outputSchema: {
			type: "object",
			required: [
				"projectId",
				"connectors",
				"catalogConnectors"
			],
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
];
// src/standalone/openagents-mcp/catalog-rsi.ts
var RSI_MCP_TOOL_NAMES = [
	"rsi_onboard",
	"rsi_start",
	"rsi_run_shift",
	"rsi_status",
	"rsi_pause",
	"rsi_resume",
	"rsi_set_cap"
];
var MCP_RSI_TOOLS = [
	{
		name: "rsi_onboard",
		description: "Synthesize a sealed Dev/Confirm/Vault RSI benchmark (T1-T6), verify 403 holdout isolation across 4 non-colluding principals, run Day-Zero Null/CV calibration, and configure a Cloud USD Credit cap (`openagents.rsi_chat.onboard`).",
		inputSchema: {
			type: "object",
			properties: {
				goal_statement: {
					type: "string",
					description: "Plain-English recursive self-improvement goal."
				},
				slug: {
					type: "string",
					description: "Optional stable loop slug."
				},
				title: {
					type: "string",
					description: "Optional human-readable loop title."
				},
				template: {
					type: "string",
					description: "Benchmark template (T1_repo_performance, T2_pr_replay_harbor, T3_support_ops, T4_company_operator, T5_browser_workflow, T6_custom_scorer, or shorthand T1..T6)."
				},
				monthly_cap_usd: {
					type: "number",
					description: "Optional monthly Cloud USD Credit cap in dollars (e.g. 25 for $25.00)."
				},
				monthly_cap_usd_micros: {
					type: "number",
					description: "Optional monthly Cloud USD Credit cap in USD micros (e.g. 25000000 for $25.00)."
				},
				workspace_dir: {
					type: "string",
					description: "Optional workspace directory for local/hybrid shifts."
				},
				conversation_id: {
					type: "string",
					description: "Optional linked conversation ID."
				},
				project_id: {
					type: "string",
					description: "Optional linked project ID."
				},
				scope: {
					type: "string",
					enum: [
						"account",
						"project",
						"team"
					]
				},
				scope_id: { type: "string" }
			}
		},
		outputSchema: {
			type: "object",
			required: [
				"loopId",
				"slug",
				"status",
				"currency"
			],
			properties: {
				loopId: { type: "string" },
				slug: { type: "string" },
				benchmarkId: { type: "string" },
				status: { type: "string" },
				currency: { type: "string" },
				monthlyCapUsd: { type: "string" },
				baselineFormatted: { type: "string" }
			}
		},
		annotations: {
			title: "Onboard RSI Loop",
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: false,
			openWorldHint: false
		}
	},
	{
		name: "rsi_start",
		description: "Apply an optional monthly Cloud USD Credit cap and start a calibrated RSI loop's autonomous RRULE shift schedule (`openagents.rsi_chat.start`).",
		inputSchema: {
			type: "object",
			required: ["loop_id"],
			properties: {
				loop_id: {
					type: "string",
					description: "RSI loop ID or slug."
				},
				monthly_cap_usd: {
					type: "number",
					description: "Optional monthly Cloud USD Credit cap in dollars."
				},
				monthly_cap_usd_micros: {
					type: "number",
					description: "Optional monthly Cloud USD Credit cap in USD micros."
				},
				rrule: {
					type: "string",
					description: "Optional RRULE schedule override."
				},
				conversation_id: { type: "string" },
				scope: {
					type: "string",
					enum: [
						"account",
						"project",
						"team"
					]
				},
				scope_id: { type: "string" }
			}
		},
		outputSchema: {
			type: "object",
			required: [
				"loopId",
				"status",
				"currency"
			],
			properties: {
				loopId: { type: "string" },
				slug: { type: "string" },
				status: { type: "string" },
				currency: { type: "string" },
				monthlyCapUsd: { type: "string" }
			}
		},
		annotations: {
			title: "Start RSI Loop",
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false
		}
	},
	{
		name: "rsi_run_shift",
		description: "Execute one bounded 5-stage autonomous RSI shift (`Budget Gate -> Explorer Autopsy -> Proposer Single-Causal Mutation -> Rung 0..3 Scorer/Judge -> Refinery Promote or Rollback`) (`openagents.rsi.run_shift`).",
		inputSchema: {
			type: "object",
			required: ["loop_id"],
			properties: {
				loop_id: {
					type: "string",
					description: "RSI loop ID or slug."
				},
				workspace_dir: {
					type: "string",
					description: "Optional workspace directory."
				},
				conversation_id: {
					type: "string",
					description: "Optional linked conversation ID."
				},
				timeout_ms: {
					type: "number",
					description: "Optional shift timeout in milliseconds."
				},
				scope: {
					type: "string",
					enum: [
						"account",
						"project",
						"team"
					]
				},
				scope_id: { type: "string" }
			}
		},
		outputSchema: {
			type: "object",
			properties: {
				shift: { type: "object" },
				loop_id: { type: "string" }
			}
		},
		annotations: {
			title: "Run RSI Autonomous Shift",
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: false,
			openWorldHint: false
		}
	},
	{
		name: "rsi_status",
		description: "Query live RSI loop Baseline -> Champion trajectory, Cloud USD Credit spend vs monthly cap, cutoff status, and verified promotion receipts (`openagents.rsi_chat.status`).",
		inputSchema: {
			type: "object",
			properties: {
				loop_id: {
					type: "string",
					description: "Optional RSI loop ID or slug (defaults to active account loop)."
				},
				scope: {
					type: "string",
					enum: [
						"account",
						"project",
						"team"
					]
				},
				scope_id: { type: "string" }
			}
		},
		outputSchema: {
			type: "object",
			required: ["status", "currency"],
			properties: {
				loopId: { type: "string" },
				slug: { type: "string" },
				status: { type: "string" },
				currency: { type: "string" },
				loop: { type: "object" },
				rsiLoop: { type: "object" }
			}
		},
		annotations: {
			title: "Get RSI Loop Status",
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false
		}
	},
	{
		name: "rsi_pause",
		description: "Pause an active RSI loop's autonomous shift schedule (`openagents.rsi_chat.pause`).",
		inputSchema: {
			type: "object",
			required: ["loop_id"],
			properties: {
				loop_id: {
					type: "string",
					description: "RSI loop ID or slug."
				},
				scope: {
					type: "string",
					enum: [
						"account",
						"project",
						"team"
					]
				},
				scope_id: { type: "string" }
			}
		},
		outputSchema: {
			type: "object",
			required: [
				"loopId",
				"status",
				"currency"
			],
			properties: {
				loopId: { type: "string" },
				slug: { type: "string" },
				status: { type: "string" },
				currency: { type: "string" }
			}
		},
		annotations: {
			title: "Pause RSI Loop",
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false
		}
	},
	{
		name: "rsi_resume",
		description: "Resume a paused RSI loop and return updated Cloud USD Credit telemetry (`openagents.rsi_chat.resume`).",
		inputSchema: {
			type: "object",
			required: ["loop_id"],
			properties: {
				loop_id: {
					type: "string",
					description: "RSI loop ID or slug."
				},
				conversation_id: { type: "string" },
				scope: {
					type: "string",
					enum: [
						"account",
						"project",
						"team"
					]
				},
				scope_id: { type: "string" }
			}
		},
		outputSchema: {
			type: "object",
			required: [
				"loopId",
				"status",
				"currency"
			],
			properties: {
				loopId: { type: "string" },
				slug: { type: "string" },
				status: { type: "string" },
				currency: { type: "string" }
			}
		},
		annotations: {
			title: "Resume RSI Loop",
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false
		}
	},
	{
		name: "rsi_set_cap",
		description: "Update an RSI loop's monthly Cloud USD Credit cap (`$XX.XX`) and optional reserve floor, auto-resuming if paused on monthly cutoff (`openagents.rsi_chat.set_cap`).",
		inputSchema: {
			type: "object",
			required: ["loop_id"],
			properties: {
				loop_id: {
					type: "string",
					description: "RSI loop ID or slug."
				},
				monthly_cap_usd: {
					type: "number",
					description: "Monthly Cloud USD Credit cap in dollars (e.g. 50 for $50.00)."
				},
				monthly_cap_usd_micros: {
					type: "number",
					description: "Monthly Cloud USD Credit cap in USD micros (e.g. 50000000)."
				},
				reserve_floor_usd_micros: {
					type: "number",
					description: "Optional account reserve floor in USD micros."
				},
				auto_resume: {
					type: "boolean",
					description: "Auto-resume when paused on monthly cutoff (default true)."
				},
				scope: {
					type: "string",
					enum: [
						"account",
						"project",
						"team"
					]
				},
				scope_id: { type: "string" }
			}
		},
		outputSchema: {
			type: "object",
			required: [
				"loopId",
				"status",
				"currency",
				"monthlyCapUsdMicros"
			],
			properties: {
				loopId: { type: "string" },
				slug: { type: "string" },
				status: { type: "string" },
				currency: { type: "string" },
				monthlyCapUsdMicros: { type: "number" },
				monthlyCapUsd: { type: "string" }
			}
		},
		annotations: {
			title: "Set RSI Loop USD Cap",
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false
		}
	}
];
// src/standalone/openagents-mcp/catalog-core.ts
var LATEST_PROTOCOL_VERSION = "2026-07-28";
var SUPPORTED_PROTOCOL_VERSIONS = [
	"2026-07-28",
	"2025-11-25",
	"2025-06-18",
	"2025-03-26",
	"2024-11-05"
];
var SERVER_INFO = {
	name: "openagents-mcp",
	version: "2.0.0",
	description: "OpenAgents Cloud Control Plane, Projects v2 & Connected Desktop MCP Server",
	websiteUrl: "https://openagents.com"
};
var SERVER_INSTRUCTIONS = "Manage OpenAgents Cloud conversations, Projects v2 workspaces (coordinator, threads, PRs, library, routines, hash-chained memory ledger, project MCP connectors), OpenAgents RSI recursive self-improvement loops (rsi_onboard, rsi_start, rsi_run_shift, rsi_status, rsi_pause, rsi_resume, rsi_set_cap), durable tasks, and connected desktop hosts.";
var SERVER_CAPABILITIES = {
	tools: { listChanged: false },
	resources: {
		subscribe: false,
		listChanged: false
	},
	prompts: { listChanged: false },
	extensions: { "io.modelcontextprotocol/tasks": {
		list: false,
		update: true,
		cancel: true
	} }
};
var MCP_TOOLS = [
	...[
		{
			name: "list_conversations",
			description: "List conversations on OpenAgents (https://openagents.com) for the authenticated account.",
			inputSchema: {
				type: "object",
				properties: {
					limit: {
						type: "number",
						description: "Max conversations to return (default 25)."
					},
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
					title: {
						type: "string",
						description: "Optional initial conversation title."
					},
					model: {
						type: "string",
						description: "Optional model ID (defaults to account routing)."
					}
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
			description: "Send a prompt/message to an OpenAgents Cloud conversation (creates a new conversation if conversation_id is omitted). Set wait=true to poll until the Neon Core agent finishes and return the assistant reply + tool summary.",
			inputSchema: {
				type: "object",
				required: ["message"],
				properties: {
					conversation_id: {
						type: "string",
						description: "Existing conversation UUID; omit to create a new chat."
					},
					title: {
						type: "string",
						description: "Optional title when creating a new conversation."
					},
					message: {
						type: "string",
						description: "The user prompt to send to the agent."
					},
					model: {
						type: "string",
						description: "Optional model ID (defaults to google/gemini-4-neon)."
					},
					mode: {
						type: "string",
						enum: [
							"auto",
							"plan",
							"full"
						],
						description: "Permission mode (default auto)."
					},
					environment_id: {
						type: "string",
						description: "Optional sandbox environment ID."
					},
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
				required: [
					"ok",
					"conversationId",
					"url",
					"status"
				],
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
			description: "Fetch a conversation's metadata, active turn status, and recent persisted events/messages.",
			inputSchema: {
				type: "object",
				required: ["conversation_id"],
				properties: {
					conversation_id: { type: "string" },
					after_event_id: {
						type: "number",
						description: "Only return events with id > after_event_id."
					},
					limit: {
						type: "number",
						description: "Max events to return (default 100)."
					}
				}
			},
			outputSchema: {
				type: "object",
				required: [
					"conversation",
					"url",
					"summary",
					"events"
				],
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
			description: "Steer a currently running OpenAgents session with follow-up guidance, or stop/cancel it.",
			inputSchema: {
				type: "object",
				required: ["conversation_id", "action"],
				properties: {
					conversation_id: { type: "string" },
					action: {
						type: "string",
						enum: ["steer", "stop"]
					},
					message: {
						type: "string",
						description: "Steering text (required when action='steer')."
					}
				}
			},
			outputSchema: {
				type: "object",
				required: [
					"ok",
					"conversationId",
					"action"
				],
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
			description: "List connected personal computers (Mac, Linux/NixOS desktops, GPU workstations), online status, active NIP-HOST grants, and admitted NIP-WS workspace roots.",
			inputSchema: {
				type: "object",
				properties: {}
			},
			outputSchema: {
				type: "object",
				required: ["hosts"],
				properties: { hosts: { type: "array", items: { type: "object" } } }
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
			description: "Delegate a scoped shell command directly to a connected desktop host inside an admitted NIP-WS workspace root.",
			inputSchema: {
				type: "object",
				required: ["command"],
				properties: {
					host: {
						type: "string",
						description: "Host label (e.g. 'coderos-4080', 'ChristohersMBP2.lan'), hostname, or host ID."
					},
					command: {
						type: "string",
						description: "Shell command to run on the connected desktop."
					},
					cwd: {
						type: "string",
						description: "Working directory inside an admitted workspace root (optional; defaults to first admitted root)."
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
			description: "Immediately revoke active NIP-HOST grants on a connected desktop host and bump its revocation epoch.",
			inputSchema: {
				type: "object",
				required: ["host_id"],
				properties: {
					host_id: {
						type: "string",
						description: "Exact desktop host ID."
					},
					reason: {
						type: "string",
						description: "Optional audit reason."
					}
				}
			},
			outputSchema: {
				type: "object",
				required: [
					"hostId",
					"epoch",
					"revokedCount"
				],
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
	],
	...MCP_PROJECT_TOOLS,
	...MCP_RSI_TOOLS
];
var MCP_RESOURCES = [
	{
		uri: "openagents://conversations",
		name: "conversations",
		description: "Recent OpenAgents Cloud conversations for the authenticated account.",
		mimeType: "application/json"
	},
	{
		uri: "openagents://hosts",
		name: "desktop_hosts",
		description: "Connected desktop hosts, online status, active grants, and admitted workspace roots.",
		mimeType: "application/json"
	},
	{
		uri: "openagents://projects",
		name: "projects",
		description: "OpenAgents Projects accessible to the authenticated account.",
		mimeType: "application/json"
	}
];
var MCP_RESOURCE_TEMPLATES = [
	{
		uriTemplate: "openagents://conversations/{conversationId}",
		name: "conversation_detail",
		description: "Read a specific OpenAgents conversation metadata and recent event log.",
		mimeType: "application/json"
	},
	{
		uriTemplate: "openagents://projects/{projectId}/workspace",
		name: "project_workspace",
		description: "Complete Projects v2 workspace bundle (project, threads, PRs, library, routines, connectors, activity, usage).",
		mimeType: "application/json"
	},
	{
		uriTemplate: "openagents://projects/{projectId}/memory",
		name: "project_memory",
		description: "Project Markdown memoryDoc plus active hash-chained Memory Ledger facts and chain verification.",
		mimeType: "application/json"
	},
	{
		uriTemplate: "openagents://projects/{projectId}/prs",
		name: "project_prs",
		description: "Pull requests tracked in an OpenAgents Project, including CI check counts and automation flags.",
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
];
var MCP_PROMPTS = [
	{
		name: "delegate_task",
		title: "Delegate Engineering Task",
		description: "Compose a structured prompt to delegate an engineering task to an OpenAgents Cloud or desktop worker.",
		arguments: [
			{
				name: "goal",
				description: "Engineering goal to accomplish",
				required: true
			},
			{
				name: "repo",
				description: "Optional repository slug",
				required: false
			},
			{
				name: "host",
				description: "Optional preferred desktop host",
				required: false
			}
		]
	},
	{
		name: "debug_desktop_host",
		title: "Debug Connected Desktop Host",
		description: "Diagnose an issue on a connected Mac/Linux desktop host using scoped NIP-WS commands.",
		arguments: [{
			name: "host",
			description: "Connected desktop host label or ID",
			required: true
		}, {
			name: "symptom",
			description: "Optional observed symptom",
			required: false
		}]
	},
	{
		name: "project_triage",
		title: "Triage OpenAgents Project Workspace",
		description: "Inspect an OpenAgents Project's blocked threads, open PRs/CI checks, routines, and memory ledger to produce an actionable triage plan.",
		arguments: [{
			name: "projectId",
			description: "Project ID to triage",
			required: true
		}, {
			name: "focus",
			description: "Optional triage focus area",
			required: false
		}]
	}
];
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Pipeable.js
var pipeArguments = (self, args) => {
	let ret = self;
	for (let i = 0; i < args.length; i++) ret = args[i](ret);
	return ret;
};
var Prototype$1 = { pipe() {
	return pipeArguments(this, arguments);
} };
var Class$2 = function() {
	function PipeableBase() {}
	PipeableBase.prototype = Prototype$1;
	return PipeableBase;
}();
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Function.js
var dual = function(arity, body) {
	switch (arity) {
		case 0:
		case 1: throw new RangeError(`Invalid arity ${arity}`);
		case 2: return function(a, b) {
			if (arguments.length >= 2) return body(a, b);
			return function(self) {
				return body(self, a);
			};
		};
		case 3: return function(a, b, c) {
			if (arguments.length >= 3) return body(a, b, c);
			return function(self) {
				return body(self, a, b);
			};
		};
	}
	return function() {
		if (typeof arity === "function" ? arity(arguments) : arguments.length >= arity) return body.apply(this, arguments);
		const args = Array.prototype.slice.call(arguments);
		return (self) => body(self, ...args);
	};
};
var identity = (a) => a;
var constant = (value) => () => value;
var constTrue = constant(true);
var constFalse = constant(false);
var constUndefined = constant(void 0);
var constVoid = constUndefined;
function memoize(f) {
	const cache = new WeakMap();
	return (a) => {
		const cached = cache.get(a);
		if (cached !== void 0) return cached;
		const result = f(a);
		cache.set(a, result);
		return result;
	};
}
function memoizeIdempotent(f) {
	const cache = new WeakMap();
	return (a) => {
		const cached = cache.get(a);
		if (cached !== void 0) return cached;
		const result = f(a);
		cache.set(a, result);
		if (result !== a) cache.set(result, result);
		return result;
	};
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/equal.js
var errorSiteKeys = [
	"line",
	"column",
	"sourceURL",
	"originalLine",
	"originalColumn"
];
var ownKeys = (obj) => {
	const names = Object.getOwnPropertyNames(obj);
	const syms = Object.getOwnPropertySymbols(obj);
	return syms.length > 0 ? [...names, ...syms] : names;
};
var getAllObjectKeys = (obj) => {
	const own = ownKeys(obj);
	const proto = Object.getPrototypeOf(obj);
	if (proto === Object.prototype || proto === null) return own;
	const keys = new Set(own);
	if (obj instanceof Error) {
		keys.delete("stack");
		for (const key of errorSiteKeys) if (!Object.prototype.propertyIsEnumerable.call(obj, key)) keys.delete(key);
	}
	let current = proto;
	while (current !== null && current !== Object.prototype) {
		for (const key of ownKeys(current)) keys.add(key);
		current = Object.getPrototypeOf(current);
	}
	if (typeof obj.constructor === "function" && proto === obj.constructor.prototype) keys.delete("constructor");
	return keys;
};
var byReferenceInstances = new WeakSet();
var objectKind = (u) => Array.isArray(u) ? 5 : ArrayBuffer.isView(u) ? u instanceof DataView ? 7 : 6 : Object.getPrototypeOf(u) === Object.prototype ? 0 : u instanceof Date ? 1 : u instanceof RegExp ? 2 : u instanceof Map ? 3 : u instanceof Set ? 4 : u instanceof ArrayBuffer ? 8 : typeof SharedArrayBuffer !== "undefined" && u instanceof SharedArrayBuffer ? 9 : 0;
var toBytes = (u, kind) => {
	try {
		return kind === 7 ? new Uint8Array(u.buffer, u.byteOffset, u.byteLength) : new Uint8Array(u);
	} catch {
		return;
	}
};
var backEdges = 0;
var addBackEdge = () => {
	backEdges++;
};
var hashCache = new WeakMap();
var mix = (h) => {
	h ^= h >>> 16;
	h = Math.imul(h, 2246822507);
	h ^= h >>> 13;
	h = Math.imul(h, 3266489909);
	return h ^ h >>> 16;
};
var combine$1 = (self, b) => mix(Math.imul(self, 2654435761) + Math.imul(b, 2246822507));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/predicate.js
var hasProperty$1 = (self, property) => (typeof self === "object" && self !== null || typeof self === "function") && property in self;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Hash.js
var symbol$1 = "~effect/Hash";
var hash = (self) => {
	switch (typeof self) {
		case "number": return number$1(self);
		case "bigint": return string$1(self.toString(10));
		case "string": return string$1(self);
		case "function":
		case "object": {
			if (self === null) break;
			const kind = objectKind(self);
			if (kind === 1) {
				if (Number.isNaN(self.getTime())) return string$1("Invalid Date");
				return string$1(self.toISOString());
			} else if (kind === 2) return string$1(self.toString());
			else {
				if (byReferenceInstances.has(self)) return random$1(self);
				const cached = hashCache.get(self);
				if (cached !== void 0) return cached;
				if (visitedObjects.has(self)) {
					addBackEdge();
					return string$1("[Circular]");
				}
				visitedObjects.add(self);
				const seen = backEdges;
				let h;
				try {
					if (isHash(self)) h = self[symbol$1]();
					else if (typeof self === "function") h = random$1(self);
					else if (kind >= 7) {
						const bytes = toBytes(self, kind);
						h = bytes === void 0 ? random$1(self) : hashIndexed(bytes);
					} else if (kind >= 5) h = hashIndexed(self);
					else if (kind === 3) h = hashUnordered(mapSeed, self, hashMapEntry);
					else if (kind === 4) h = hashUnordered(setSeed, self, hashSetElement);
					else h = structure(self);
				} finally {
					visitedObjects.delete(self);
				}
				if (seen === backEdges) hashCache.set(self, h);
				return h;
			}
		}
	}
	return optimize(mix(string$1(String(self))));
};
var random$1 = (self) => {
	let h = randomHashCache.get(self);
	if (h === void 0) randomHashCache.set(self, h = optimize(Math.random() * 4294967296 | 0));
	return h;
};
var combine = dual(2, combine$1);
var optimize = (n) => n & 3221225471 | n >>> 1 & 1073741824;
var isHash = (u) => hasProperty$1(u, "~effect/Hash") && typeof u["~effect/Hash"] === "function";
var float64 = new DataView(new ArrayBuffer(8));
var number$1 = (n) => {
	const h = n | 0;
	if (h === n) return optimize(h);
	float64.setFloat64(0, n !== n ? NaN : n);
	return optimize(combine$1(float64.getInt32(0), float64.getInt32(4)));
};
var string$1 = (str) => {
	let h = 5381, i = str.length;
	while (i) h = h * 33 ^ str.charCodeAt(--i);
	return optimize(h);
};
var structureKeys = (o, keys) => hashUnordered(12289, keys, (key) => combine$1(hash(key), hash(o[key])));
var structure = (o) => structureKeys(o, getAllObjectKeys(o));
var hashUnordered = (seed, iter, f) => {
	let h = seed;
	for (const element of iter) h ^= f(element);
	return optimize(h);
};
var array = (arr) => {
	let h = 6151;
	for (const element of arr) h = combine$1(h, hash(element));
	return optimize(h);
};
var hashIndexed = (arr) => {
	let h = 6151;
	for (let i = 0; i < arr.length; i++) h = combine$1(h, hash(arr[i]));
	return optimize(h);
};
var mapSeed = string$1("Map");
var setSeed = string$1("Set");
var hashMapEntry = ([k, v]) => combine$1(hash(k), hash(v));
var hashSetElement = (element) => combine$1(setSeed, hash(element));
var randomHashCache = new WeakMap();
var visitedObjects = new WeakSet();
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Equal.js
var symbol = "~effect/Equal";
function equals$1() {
	if (arguments.length === 1) return (self) => compareBoth(self, arguments[0]);
	return compareBoth(arguments[0], arguments[1]);
}
function compareBoth(self, that) {
	if (self == null || that == null) return self === that;
	const selfType = typeof self;
	if (selfType !== "object" && selfType !== "function") return self === that || self !== self && that !== that;
	if (self === that) {
		if (pathLeft.length > 0 && !hashCache.has(self)) hash(self);
		return true;
	}
	if (selfType !== typeof that || byReferenceInstances.has(self) || byReferenceInstances.has(that)) return false;
	return compareObjects(self, that);
}
function compareObjects(self, that) {
	const depth = pathLeft.length;
	const prev = seen.get(self);
	if (prev === that) return true;
	let known;
	if (!depth || prev !== void 0) {
		known = results.get(self);
		const cached = known?.get(that);
		if (cached !== void 0) return cached;
	}
	let revisited = false;
	for (let i = depth; i-- > 0;) {
		const sameLeft = pathLeft[i] === self;
		if (sameLeft || pathRight[i] === that) {
			addBackEdge();
			if (sameLeft && pathRight[i] === that) return true;
			revisited = true;
		}
	}
	if (revisited && hash(self) !== hash(that)) return false;
	const seenBack = backEdges;
	pathLeft.push(self);
	pathRight.push(that);
	let result;
	try {
		result = compareStructure(self, that);
	} finally {
		pathLeft.pop();
		pathRight.pop();
		if (!depth) seen.clear();
	}
	if (seenBack !== backEdges) return result && hash(self) === hash(that);
	if (depth && prev === void 0) {
		if (result) seen.set(self, that);
	} else {
		if (!known) results.set(self, known = new WeakMap());
		known.set(that, result);
	}
	return result;
}
var pathLeft = [];
var pathRight = [];
var seen = new Map();
var results = new WeakMap();
function compareStructure(self, that) {
	const selfHash = hashCache.get(self);
	if (selfHash !== void 0 && selfHash !== (hashCache.get(that) ?? selfHash)) return false;
	const kind = objectKind(self);
	if (kind === 1 || kind === 2) {
		if (objectKind(that) !== kind) return false;
		if (kind === 2) return self.toString() === that.toString();
		if (hash(self) !== hash(that)) return false;
		const a = self.getTime();
		const b = that.getTime();
		return a === b || a !== a && b !== b;
	}
	const bothEquals = isEqual(self);
	if (bothEquals !== isEqual(that) || typeof self === "function" && !bothEquals) return false;
	if ((bothEquals || isHash(self) || isHash(that)) && hash(self) !== hash(that)) return false;
	if (bothEquals) return self[symbol](that);
	if (kind !== objectKind(that)) return false;
	if (kind >= 7) {
		const selfBytes = toBytes(self, kind);
		const thatBytes = toBytes(that, kind);
		return selfBytes !== void 0 && thatBytes !== void 0 && compareTypedArrays(selfBytes, thatBytes);
	} else if (kind === 5) return compareArrays(self, that);
	else if (kind === 6) return self.byteLength === that.byteLength && compareTypedArrays(self, that);
	else if (kind === 3) return self.size === that.size && compareHashed(self, that, entryHash, equalEntries);
	else if (kind === 4) return self.size === that.size && compareHashed(self, that, hash, compareBoth);
	return compareRecords(self, that);
}
function compareArrays(self, that) {
	if (self.length !== that.length) return false;
	for (let i = 0; i < self.length; i++) if (!compareBoth(self[i], that[i])) return false;
	return true;
}
function compareTypedArrays(self, that) {
	if (self.length !== that.length) return false;
	for (let i = 0; i < self.length; i++) if (self[i] !== that[i]) return false;
	return true;
}
function compareRecords(self, that) {
	const selfKeys = getAllObjectKeys(self);
	const thatKeys = getAllObjectKeys(that);
	const thatIsSet = thatKeys instanceof Set;
	if ((selfKeys instanceof Set ? selfKeys.size : selfKeys.length) !== (thatIsSet ? thatKeys.size : thatKeys.length)) return false;
	for (const key of selfKeys) if (!(thatIsSet ? thatKeys.has(key) : Object.hasOwn(that, key)) || !compareBoth(self[key], that[key])) return false;
	return true;
}
function compareHashed(self, that, hashOf, equivalent) {
	const groups = new Map();
	let remaining = 0;
	for (const item of that) {
		const h = hashOf(item);
		const group = groups.get(h);
		if (group) group.push(item);
		else groups.set(h, [item]);
		remaining++;
	}
	outer: for (const item of self) {
		const group = groups.get(hashOf(item));
		if (group) {
			for (let i = 0; i < group.length; i++) if (equivalent(item, group[i])) {
				group[i] = group[group.length - 1];
				group.pop();
				remaining--;
				continue outer;
			}
		}
		return false;
	}
	return remaining === 0;
}
var entryHash = (entry) => hash(entry[0]);
var equalEntries = (self, that) => compareBoth(self[0], that[0]) && compareBoth(self[1], that[1]);
var isEqual = (u) => hasProperty$1(u, "~effect/Equal") && typeof u["~effect/Equal"] === "function";
var asEquivalence = () => equals$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/record.js
function ownEnumerableKeys(self) {
	const keys = Object.keys(self);
	for (const key of Object.getOwnPropertySymbols(self)) if (Object.prototype.propertyIsEnumerable.call(self, key)) keys.push(key);
	return keys;
}
function assignProperty(self, key, value) {
	if (key === "__proto__") Object.defineProperty(self, key, {
		value,
		writable: true,
		enumerable: true,
		configurable: true
	});
	else self[key] = value;
}
function assignProperties(self, source) {
	if (!Object.hasOwn(source, "__proto__")) {
		Object.assign(self, source);
		return;
	}
	for (const key of ownEnumerableKeys(source)) assignProperty(self, key, source[key]);
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Predicate.js
function isString$1(input) {
	return typeof input === "string";
}
function isNumber(input) {
	return typeof input === "number";
}
function isBoolean(input) {
	return typeof input === "boolean";
}
function isSymbol(input) {
	return typeof input === "symbol";
}
function isPropertyKey(u) {
	return isString$1(u) || isNumber(u) || isSymbol(u);
}
function isFunction(input) {
	return typeof input === "function";
}
function isNotNullish(input) {
	return input != null;
}
function isUnknown(_) {
	return true;
}
function isObjectKeyword(input) {
	return typeof input === "object" && input !== null || isFunction(input);
}
var hasProperty = dual(2, hasProperty$1);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Redactable.js
var symbolRedactable = Symbol.for("~effect/Redactable");
var isRedactable = (u) => hasProperty(u, symbolRedactable);
function redact$2(u) {
	if (isRedactable(u)) return getRedacted(u);
	return u;
}
function getRedacted(redactable) {
	return redactable[symbolRedactable](globalThis["~effect/Fiber/currentFiber"]?.context ?? emptyContext$1);
}
var currentFiberTypeId = "~effect/Fiber/currentFiber";
var emptyMap = new Map();
var emptyContext$1 = {
	"~effect/Context": {},
	base: emptyMap,
	depth: 0,
	mapUnsafe: emptyMap,
	pipe() {
		return pipeArguments(this, arguments);
	}
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Formatter.js
function format$1(input, options) {
	const space = options?.space ?? 0;
	const ancestors = new WeakSet();
	const gap = !space ? "" : typeof space === "number" ? " ".repeat(space) : space;
	const ind = (d) => gap.repeat(d);
	const wrap = (v, body) => {
		const ctor = v?.constructor;
		return ctor && ctor !== Object.prototype.constructor && ctor.name ? `${ctor.name}(${body})` : body;
	};
	const ownKeys = (o) => {
		try {
			return Reflect.ownKeys(o);
		} catch {
			return ["[ownKeys threw]"];
		}
	};
	function recur(v, d = 0) {
		try {
			return recurUnsafe(v, d);
		} catch {
			if (typeof v === "object" && v !== null || typeof v === "function") ancestors.delete(v);
			return "[inspection threw]";
		}
	}
	function recurUnsafe(v, d = 0) {
		if (typeof v === "string") return JSON.stringify(v);
		if (typeof v === "number" || v == null || typeof v === "boolean" || typeof v === "symbol") return String(v);
		if (typeof v === "bigint") return String(v) + "n";
		if (typeof v === "object" || typeof v === "function") {
			if (ancestors.has(v)) return CIRCULAR;
			ancestors.add(v);
			let output;
			if (symbolRedactable in v) output = recur(getRedacted(v), d);
			else if (Array.isArray(v)) output = !gap || v.length <= 1 ? `[${v.map((x) => recur(x, d)).join(",")}]` : `[\n${ind(d + 1)}${v.map((x) => recur(x, d + 1)).join(",\n" + ind(d + 1))}\n${ind(d)}]`;
			else if (v instanceof Date) output = formatDate(v);
			else if (!options?.ignoreToString && hasProperty$1(v, "toString") && typeof v["toString"] === "function" && v["toString"] !== Object.prototype.toString && v["toString"] !== Array.prototype.toString) {
				const s = safeToString(v);
				output = v instanceof Error && v.cause !== void 0 ? `${s} (cause: ${recur(v.cause, d)})` : s;
			} else if (Symbol.iterator in v) output = `${v.constructor.name}(${recur(Array.from(v), d)})`;
			else {
				const keys = ownKeys(v);
				if (!gap || keys.length <= 1) {
					const body = `{${keys.map((k) => `${formatPropertyKey(k)}:${recur(safeGet(v, k), d)}`).join(",")}}`;
					output = wrap(v, body);
				} else {
					const body = `{\n${keys.map((k) => `${ind(d + 1)}${formatPropertyKey(k)}: ${recur(safeGet(v, k), d + 1)}`).join(",\n")}\n${ind(d)}}`;
					output = wrap(v, body);
				}
			}
			ancestors.delete(v);
			return output;
		}
		return String(v);
	}
	return recur(input, 0);
}
var CIRCULAR = "[Circular]";
function formatPropertyKey(name) {
	return typeof name === "string" ? JSON.stringify(name) : String(name);
}
function formatDate(date) {
	try {
		return date.toISOString();
	} catch {
		return "Invalid Date";
	}
}
function safeToString(input) {
	try {
		const s = input.toString();
		return typeof s === "string" ? s : String(s);
	} catch {
		return "[toString threw]";
	}
}
function safeGet(input, key) {
	try {
		return input[key];
	} catch {
		return "[property access threw]";
	}
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Inspectable.js
var NodeInspectSymbol = Symbol.for("nodejs.util.inspect.custom");
var toJson = (input) => {
	try {
		input = redact$2(input);
		if (hasProperty(input, "toJSON") && isFunction(input["toJSON"]) && input["toJSON"].length === 0) return input.toJSON();
		else if (Array.isArray(input)) return input.map(toJson);
		return input;
	} catch {
		return "[toJSON threw]";
	}
};
var BaseProto = {
	toJSON() {
		return toJson(this);
	},
	[NodeInspectSymbol]() {
		return this.toJSON();
	},
	toString() {
		return format$1(this.toJSON());
	}
};
var Class$1 = class {
	[NodeInspectSymbol]() {
		return this.toJSON();
	}
	toString() {
		return format$1(this.toJSON());
	}
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/stackTraceLimit.js
var isStackTraceLimitWritable = () => {
	const desc = Object.getOwnPropertyDescriptor(Error, "stackTraceLimit");
	if (desc === void 0) return Object.isExtensible(Error);
	return Object.hasOwn(desc, "writable") ? desc.writable === true : desc.set !== void 0;
};
var canWriteStackTraceLimit = isStackTraceLimitWritable();
var getStackTraceLimit = () => Error.stackTraceLimit;
var setStackTraceLimit = (value) => {
	if (canWriteStackTraceLimit) Error.stackTraceLimit = value;
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Utils.js
var SingleShotGen = class {
	constructor(self) {
		this.value = self;
		this.done = false;
	}
	next(a) {
		if (this.done) {
			this.value = a;
			return this;
		}
		this.done = true;
		return {
			value: this.value,
			done: false
		};
	}
};
var pickInternalCall = () => {
	const InternalTypeId = "~effect/Utils/internal";
	const standard = { [InternalTypeId]: (body) => {
		return body();
	} };
	const forced = { [InternalTypeId]: (body) => {
		try {
			return body();
		} finally {}
	} };
	const limit = getStackTraceLimit();
	if (limit === 0) return forced[InternalTypeId];
	setStackTraceLimit(2);
	const error = standard[InternalTypeId](() => new Error());
	setStackTraceLimit(limit);
	return error.stack?.includes(InternalTypeId) === true ? standard[InternalTypeId] : forced[InternalTypeId];
};
var internalCall = pickInternalCall();
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/core.js
var EffectTypeId = `~effect/Effect`;
var ExitTypeId = `~effect/Exit`;
var effectVariance = {
	_A: identity,
	_E: identity,
	_R: identity
};
var identifier = `${EffectTypeId}/identifier`;
var args = `${EffectTypeId}/args`;
var evaluate = `${EffectTypeId}/evaluate`;
var contA = `${EffectTypeId}/successCont`;
var contE = `${EffectTypeId}/failureCont`;
var contAll = `${EffectTypeId}/ensureCont`;
var Yield = Symbol.for("effect/Effect/Yield");
var PipeInspectableProto = {
	pipe() {
		return pipeArguments(this, arguments);
	},
	toJSON() {
		return { ...this };
	},
	toString() {
		return format$1(this.toJSON(), {
			ignoreToString: true,
			space: 2
		});
	},
	[NodeInspectSymbol]() {
		return this.toJSON();
	}
};
var EffectProto = {
	[EffectTypeId]: effectVariance,
	...PipeInspectableProto,
	[Symbol.iterator]() {
		return new SingleShotGen(this);
	}
};
var isEffect = (u) => hasProperty$1(u, EffectTypeId);
var isExit = (u) => hasProperty$1(u, ExitTypeId);
var CauseTypeId = "~effect/Cause";
var CauseReasonTypeId = "~effect/Cause/Reason";
var isCause = (self) => hasProperty$1(self, CauseTypeId);
var CauseImpl = class {
	constructor(failures) {
		this[CauseTypeId] = CauseTypeId;
		this.reasons = failures;
	}
	pipe() {
		return pipeArguments(this, arguments);
	}
	toJSON() {
		return {
			_id: "Cause",
			reasons: this.reasons.map((f) => f.toJSON())
		};
	}
	toString() {
		return `Cause(${format$1(this.reasons)})`;
	}
	[NodeInspectSymbol]() {
		return this.toJSON();
	}
	[symbol](that) {
		return isCause(that) && this.reasons.length === that.reasons.length && this.reasons.every((e, i) => equals$1(e, that.reasons[i]));
	}
	[symbol$1]() {
		return array(this.reasons);
	}
};
var annotationsMap = new WeakMap();
var annotateReasonMap = (reason, annotations, options) => {
	if (annotations.size === 0) return reason;
	const overwrite = options?.overwrite === true;
	const newAnnotations = new Map(reason.annotations);
	for (const [key, value] of annotations) if (overwrite || !newAnnotations.has(key)) newAnnotations.set(key, value);
	if (!overwrite && newAnnotations.size === reason.annotations.size) return reason;
	const self = Object.assign(Object.create(Object.getPrototypeOf(reason)), reason);
	self.annotations = newAnnotations;
	return self;
};
var ReasonBase = class {
	constructor(_tag, annotations, originalError) {
		if (annotations !== constEmptyAnnotations && typeof originalError === "object" && originalError !== null && annotations.size > 0) {
			const prevAnnotations = annotationsMap.get(originalError);
			if (prevAnnotations) annotations = new Map([...prevAnnotations, ...annotations]);
			annotationsMap.set(originalError, annotations);
		}
		this[CauseReasonTypeId] = CauseReasonTypeId;
		this.annotations = annotations;
		this._tag = _tag;
	}
	annotate(annotations, options) {
		return annotateReasonMap(this, annotations.mapUnsafe, options);
	}
	pipe() {
		return pipeArguments(this, arguments);
	}
	[NodeInspectSymbol]() {
		return this.toString();
	}
};
var constEmptyAnnotations = new Map();
var Fail = class extends ReasonBase {
	constructor(error, annotations = constEmptyAnnotations) {
		super("Fail", annotations, error);
		this.error = error;
	}
	toString() {
		return `Fail(${format$1(this.error)})`;
	}
	toJSON() {
		return {
			_tag: "Fail",
			error: this.error
		};
	}
	[symbol](that) {
		return isFailReason$1(that) && equals$1(this.error, that.error) && equals$1(this.annotations, that.annotations);
	}
	[symbol$1]() {
		const error = hash(this.error);
		return combine$1(combine$1(hash(this.annotations), error), string$1(this._tag));
	}
};
var causeFromReasons = (reasons) => new CauseImpl(reasons);
var dedupeReasons = (self, that) => {
	const buckets = new Map();
	const out = [];
	for (const reason of self.concat(that)) {
		const hash$2 = hash(reason);
		const bucket = buckets.get(hash$2);
		if (bucket === void 0) buckets.set(hash$2, [reason]);
		else if (bucket.some((previous) => equals$1(previous, reason))) continue;
		else bucket.push(reason);
		out.push(reason);
	}
	return out;
};
var causeCombine = dual(2, (self, that) => {
	if (self.reasons.length === 0) return that;
	else if (that.reasons.length === 0) return self;
	const reasons = dedupeReasons(self.reasons, that.reasons);
	return reasons.length === self.reasons.length && reasons.every((reason, i) => reason === self.reasons[i]) ? self : new CauseImpl(reasons);
});
var causeAddInterrupts = (self, interrupts) => {
	const reasons = self.reasons.slice();
	for (const reason of interrupts.reasons) if (isInterruptReason(reason) && !reasons.some((r) => isInterruptReason(r) && r.fiberId === reason.fiberId && r.annotations === reason.annotations)) reasons.push(reason);
	return reasons.length === self.reasons.length ? self : new CauseImpl(reasons);
};
var causeFail = (error) => new CauseImpl([new Fail(error)]);
var Die = class extends ReasonBase {
	constructor(defect, annotations = constEmptyAnnotations) {
		super("Die", annotations, defect);
		this.defect = defect;
	}
	toString() {
		return `Die(${format$1(this.defect)})`;
	}
	toJSON() {
		return {
			_tag: "Die",
			defect: this.defect
		};
	}
	[symbol](that) {
		return isDieReason(that) && equals$1(this.defect, that.defect) && equals$1(this.annotations, that.annotations);
	}
	[symbol$1]() {
		const defect = hash(this.defect);
		return combine$1(combine$1(hash(this.annotations), defect), string$1(this._tag));
	}
};
var causeDie = (defect) => new CauseImpl([new Die(defect)]);
var causeAnnotateMap = (self, annotations, options) => {
	if (annotations.size === 0) return self;
	return new CauseImpl(self.reasons.map((f) => annotateReasonMap(f, annotations, options)));
};
var isFailReason$1 = (self) => self._tag === "Fail";
var isDieReason = (self) => self._tag === "Die";
var isInterruptReason = (self) => self._tag === "Interrupt";
function defaultEvaluate(_fiber) {
	return exitDie(`Effect.evaluate: Not implemented`);
}
var makePrimitiveProto = (options) => ({
	...EffectProto,
	toJSON() {
		return {
			_id: "Effect",
			op: this[identifier],
			..."~effect/Effect/args" in this ? { args: this[args] } : void 0
		};
	},
	[identifier]: options.op,
	[evaluate]: options["~effect/Effect/evaluate"] ?? defaultEvaluate,
	[contA]: options[contA],
	[contE]: options[contE],
	[contAll]: options[contAll]
});
var makePrimitive = (options) => {
	const Proto = makePrimitiveProto(options);
	const PrimitiveImpl = function(value) {
		this[args] = value;
	};
	PrimitiveImpl.prototype = Proto;
	return function(value) {
		return new PrimitiveImpl(value);
	};
};
var makeExit = (options) => {
	const opHash = string$1(options.op);
	const Proto = {
		[ExitTypeId]: ExitTypeId,
		_tag: options.op,
		get [options.prop]() {
			return this[args];
		},
		...EffectProto,
		[identifier]: options.op,
		[evaluate]: options[evaluate],
		toString() {
			return `${options.op}(${format$1(this[args])})`;
		},
		toJSON() {
			return {
				_id: "Exit",
				_tag: options.op,
				[options.prop]: this[args]
			};
		},
		[symbol](that) {
			return isExit(that) && that._tag === this._tag && equals$1(this["~effect/Effect/args"], that["~effect/Effect/args"]);
		},
		[symbol$1]() {
			return combine$1(opHash, hash(this[args]));
		}
	};
	const ExitPrimitive = function(value) {
		this[args] = value;
	};
	ExitPrimitive.prototype = Proto;
	return function(value) {
		return new ExitPrimitive(value);
	};
};
var exitSucceed = makeExit({
	op: "Success",
	prop: "value",
	[evaluate](fiber) {
		const cont = fiber.getCont(contA);
		return cont ? cont[contA](this[args], fiber, this) : fiber.yieldWith(this);
	}
});
var StackTraceKey = "effect/Cause/StackTrace";
var InterruptorStackTrace = { key: "effect/Cause/InterruptorStackTrace" };
var needsStackFrame = (cause) => {
	for (let i = 0; i < cause.reasons.length; i++) if (!cause.reasons[i].annotations.has("effect/Cause/StackTrace")) return true;
	return false;
};
var exitFailCause = makeExit({
	op: "Failure",
	prop: "cause",
	[evaluate](fiber) {
		let cause = this[args];
		let annotated = false;
		if (fiber.cache.stackFrame && needsStackFrame(cause)) {
			cause = causeAnnotateMap(cause, new Map([[StackTraceKey, fiber.cache.stackFrame]]));
			annotated = true;
		}
		let cont = fiber.getCont(contE);
		const interruptedCause = fiber._interruptedCause;
		if (interruptedCause && fiber.interruptible) {
			let skippedHandler = false;
			while (cont && fiber.interruptible) {
				skippedHandler ||= identifier in cont;
				cont = fiber.getCont(contE);
			}
			if (skippedHandler) cause = causeFromReasons(cause.reasons.filter((reason) => reason._tag !== "Fail"));
			cause = causeAddInterrupts(cause, interruptedCause);
			annotated = true;
		}
		return cont ? cont[contE](cause, fiber, annotated ? void 0 : this) : fiber.yieldWith(annotated ? exitFailCause(cause) : this);
	}
});
var exitFail = (e) => exitFailCause(causeFail(e));
var exitDie = (defect) => exitFailCause(causeDie(defect));
var withFiber$1 = makePrimitive({
	op: "WithFiber",
	[evaluate](fiber) {
		return this[args](fiber);
	}
});
var YieldableError = function() {
	class YieldableError extends globalThis.Error {}
	const proto = makePrimitiveProto({
		op: "YieldableError",
		[evaluate]() {
			return exitFail(this);
		}
	});
	delete proto.toString;
	Object.assign(YieldableError.prototype, proto);
	return YieldableError;
}();
var Error$3 = function() {
	const plainArgsSymbol = Symbol.for("effect/Data/Error/plainArgs");
	return class Base extends YieldableError {
		constructor(args) {
			super(args?.message, args?.cause ? { cause: args.cause } : void 0);
			if (args) {
				assignProperties(this, args);
				Object.defineProperty(this, plainArgsSymbol, {
					value: args,
					enumerable: false
				});
			}
		}
		toJSON() {
			return {
				...this[plainArgsSymbol],
				...this
			};
		}
	};
}();
var TaggedError$2 = (tag) => {
	class Base extends Error$3 {
		_tag = tag;
	}
	Base.prototype.name = tag;
	return Base;
};
var DoneTypeId = "~effect/Cause/Done";
var isDone$1 = (u) => hasProperty$1(u, DoneTypeId);
var DoneVoid = {
	[DoneTypeId]: DoneTypeId,
	_tag: "Done",
	value: void 0
};
var Done = (value) => {
	if (value === void 0) return DoneVoid;
	return {
		[DoneTypeId]: DoneTypeId,
		_tag: "Done",
		value
	};
};
var doneVoid = exitFail(DoneVoid);
var done$2 = (value) => {
	if (value === void 0) return doneVoid;
	return exitFail(Done(value));
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Effectable.js
var Prototype = (options) => makePrimitiveProto({
	op: options.label,
	[evaluate]: options.evaluate
});
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/fiberCachedKeys.js
var SchedulerKey = "effect/Scheduler";
var MaxOpsBeforeYieldKey = "effect/Scheduler/MaxOpsBeforeYield";
var PreventSchedulerYieldKey = "effect/Scheduler/PreventSchedulerYield";
var TracerKey = "effect/Tracer";
var ParentSpanKey$1 = "effect/Tracer/ParentSpan";
var TracerEnabledKey = "effect/References/TracerEnabled";
var CurrentStackFrameKey = "effect/References/CurrentStackFrame";
var CurrentLogLevelKey = "effect/References/CurrentLogLevel";
var MinimumLogLevelKey = "effect/References/MinimumLogLevel";
var FiberRuntimeMetricsKey = "effect/Metric/FiberRuntimeMetrics";
var SupervisorKey = "effect/Supervisor";
var fiberCachedKeys = new Set([
	SchedulerKey,
	TracerKey,
	TracerEnabledKey,
	ParentSpanKey$1,
	CurrentLogLevelKey,
	MinimumLogLevelKey,
	CurrentStackFrameKey,
	FiberRuntimeMetricsKey,
	SupervisorKey,
	MaxOpsBeforeYieldKey,
	PreventSchedulerYieldKey
]);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Equivalence.js
var make$21 = (isEquivalent) => (self, that) => self === that || isEquivalent(self, that);
var isStrictEquivalent = (x, y) => x === y;
var strictEqual = () => isStrictEquivalent;
function Tuple$1(elements) {
	return make$21((self, that) => {
		if (self.length !== that.length) return false;
		for (let i = 0; i < self.length; i++) if (!elements[i](self[i], that[i])) return false;
		return true;
	});
}
function Array_(item) {
	return make$21((self, that) => {
		if (self.length !== that.length) return false;
		for (let i = 0; i < self.length; i++) if (!item(self[i], that[i])) return false;
		return true;
	});
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/option.js
var TypeId$30 = "~effect/Option";
var CommonProto$1 = {
	[TypeId$30]: { _A: (_) => _ },
	...PipeInspectableProto,
	[Symbol.iterator]() {
		return new SingleShotGen(this);
	}
};
var SomeProto = Object.defineProperty(Object.assign(Object.create(CommonProto$1), {
	_tag: "Some",
	_op: "Some",
	[symbol](that) {
		return isOption(that) && isSome$1(that) && equals$1(this.value, that.value);
	},
	[symbol$1]() {
		return combine(hash(this._tag))(hash(this.value));
	},
	toString() {
		return `some(${format$1(this.value)})`;
	},
	toJSON() {
		return {
			_id: "Option",
			_tag: this._tag,
			value: toJson(this.value)
		};
	}
}), "valueOrUndefined", { get() {
	return this.value;
} });
var NoneHash = hash("None");
var NoneProto = Object.assign(Object.create(CommonProto$1), {
	_tag: "None",
	_op: "None",
	valueOrUndefined: void 0,
	[symbol](that) {
		return isOption(that) && isNone$1(that);
	},
	[symbol$1]() {
		return NoneHash;
	},
	toString() {
		return `none()`;
	},
	toJSON() {
		return {
			_id: "Option",
			_tag: this._tag
		};
	}
});
var isOption = (input) => hasProperty(input, TypeId$30);
var isNone$1 = (fa) => fa._tag === "None";
var isSome$1 = (fa) => fa._tag === "Some";
var none$1 = Object.create(NoneProto);
var SomeImpl = function(value) {
	this.value = value;
};
SomeImpl.prototype = SomeProto;
var some$1 = (value) => new SomeImpl(value);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/result.js
var TypeId$29 = "~effect/Result";
var CommonProto = {
	[TypeId$29]: {
		_A: (_) => _,
		_E: (_) => _
	},
	...PipeInspectableProto,
	[Symbol.iterator]() {
		return new SingleShotGen(this);
	}
};
var SuccessProto = Object.assign(Object.create(CommonProto), {
	_tag: "Success",
	_op: "Success",
	[symbol](that) {
		return isResult(that) && isSuccess$2(that) && equals$1(this.success, that.success);
	},
	[symbol$1]() {
		return combine(hash(this._tag))(hash(this.success));
	},
	toString() {
		return `success(${format$1(this.success)})`;
	},
	toJSON() {
		return {
			_id: "Result",
			_tag: this._tag,
			success: toJson(this.success)
		};
	}
});
var FailureProto = Object.assign(Object.create(CommonProto), {
	_tag: "Failure",
	_op: "Failure",
	[symbol](that) {
		return isResult(that) && isFailure$1(that) && equals$1(this.failure, that.failure);
	},
	[symbol$1]() {
		return combine(hash(this._tag))(hash(this.failure));
	},
	toString() {
		return `failure(${format$1(this.failure)})`;
	},
	toJSON() {
		return {
			_id: "Result",
			_tag: this._tag,
			failure: toJson(this.failure)
		};
	}
});
var isResult = (input) => hasProperty(input, TypeId$29);
var isFailure$1 = (result) => result._tag === "Failure";
var isSuccess$2 = (result) => result._tag === "Success";
var FailureImpl = function(failure) {
	this.failure = failure;
};
FailureImpl.prototype = FailureProto;
var fail$8 = (failure) => new FailureImpl(failure);
var SuccessImpl = function(success) {
	this.success = success;
};
SuccessImpl.prototype = SuccessProto;
var succeed$5 = (success) => new SuccessImpl(success);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Order.js
function make$20(compare) {
	return (self, that) => self === that ? 0 : compare(self, that);
}
var String$5 = make$20((self, that) => self < that ? -1 : 1);
var Number$4 = make$20((self, that) => {
	if (globalThis.Number.isNaN(self) && globalThis.Number.isNaN(that)) return 0;
	if (globalThis.Number.isNaN(self)) return -1;
	if (globalThis.Number.isNaN(that)) return 1;
	return self < that ? -1 : 1;
});
var mapInput = dual(2, (self, f) => make$20((b1, b2) => self(f(b1), f(b2))));
var isGreaterThan$1 = (O) => dual(2, (self, that) => O(self, that) === 1);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Option.js
var none = () => none$1;
var some = some$1;
var isNone = isNone$1;
var isSome = isSome$1;
var match$2 = dual(2, (self, { onNone, onSome }) => isNone(self) ? onNone() : onSome(self.value));
var getOrElse = dual(2, (self, onNone) => isNone(self) ? onNone() : self.value);
var fromNullishOr = (a) => a == null ? none() : some(a);
var getOrUndefined$1 = getOrElse(constUndefined);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Context.js
var ServiceTypeId = "~effect/Context/Service";
var Service = function() {
	function KeyClass() {}
	const self = KeyClass;
	Object.setPrototypeOf(self, ServiceProto);
	const init = (key, options) => {
		self.key = key;
		if (options?.defaultValue) {
			self[ReferenceTypeId] = ReferenceTypeId;
			self.defaultValue = options.defaultValue;
		}
		if (options?.make) self.make = options.make;
		if (options?.fiberCached) fiberCachedKeys.add(key);
		return self;
	};
	return arguments.length > 0 ? init(arguments[0], arguments[1]) : init;
};
var ServiceProto = Object.assign({ [ServiceTypeId]: ServiceTypeId }, Prototype({
	label: "Service",
	evaluate(fiber) {
		return exitSucceed(get(fiber.context, this));
	}
}), {
	toJSON() {
		return {
			_id: "Service",
			key: this.key
		};
	},
	of(self) {
		return self;
	},
	context(self) {
		return make$19(this, self);
	},
	use(f) {
		return withFiber$1((fiber) => f(get(fiber.context, this)));
	},
	useSync(f) {
		return withFiber$1((fiber) => exitSucceed(f(get(fiber.context, this))));
	}
});
var ReferenceTypeId = "~effect/Context/Reference";
var TypeId$28 = "~effect/Context";
var FlattenAfterBaseHits = 8;
var makeFlat = (cacheRoot, base, maxDepth) => {
	const self = Object.create(Proto$8);
	self.cacheRoot = cacheRoot ?? {};
	self.base = base;
	self.depth = 0;
	self.maxDepth = maxDepth;
	return self;
};
var makeOverlay = (cacheRoot, base, overlay, depth, maxDepth) => {
	const self = Object.create(OverlayProto);
	self.cacheRoot = cacheRoot ?? {};
	self.base = base;
	self.overlay = overlay;
	self.depth = depth;
	self._flat = void 0;
	self.baseHits = 0;
	self.maxDepth = maxDepth;
	return self;
};
var applyOverlays = (map, overlay) => {
	if (!overlay) return;
	applyOverlays(map, overlay.parent);
	map.set(overlay.key, overlay.value);
};
var replaceOverlay = (overlay, key, value) => {
	let target = overlay;
	while (target !== void 0 && target.key !== key) target = target.parent;
	if (target === void 0) return void 0;
	const replaced = {
		key,
		value,
		parent: target.parent
	};
	let head;
	let tail;
	for (let node = overlay; node !== target; node = node.parent) {
		const copy = {
			key: node.key,
			value: node.value,
			parent: replaced
		};
		if (tail === void 0) head = copy;
		else tail.parent = copy;
		tail = copy;
	}
	return head ?? replaced;
};
var flatten$2 = (self) => {
	if (self._flat) return self._flat;
	if (!self.overlay) return self._flat = self.base;
	const map = new Map(self.base);
	applyOverlays(map, self.overlay);
	return self._flat = map;
};
var copyMap = (self) => {
	const map = new Map(self._flat ?? self.base);
	if (!self._flat) applyOverlays(map, self.overlay);
	return map;
};
var notFound = Symbol();
var lookup = (self, key) => {
	const impl = self;
	if (impl.overlay !== void 0) return overlayLookup(impl, key);
	const value = impl.base.get(key);
	return value === void 0 && !impl.base.has(key) ? notFound : value;
};
var overlayLookup = (self, key) => {
	for (let overlay = self.overlay; overlay; overlay = overlay.parent) if (overlay.key === key) return overlay.value;
	const value = self.base.get(key);
	if (value === void 0 && !self.base.has(key)) return notFound;
	if (++self.baseHits >= self.base.size && self.baseHits >= FlattenAfterBaseHits) {
		self.base = self.mapUnsafe;
		self.overlay = void 0;
		self.depth = 0;
	}
	return value;
};
var makeUnsafe$5 = (mapUnsafe, options) => {
	const maxDepth = options?.maxDepth;
	return makeFlat(void 0, mapUnsafe, Number.isInteger(maxDepth) && maxDepth >= 0 ? maxDepth : 8);
};
var Proto$8 = {
	get mapUnsafe() {
		return this.base;
	},
	...PipeInspectableProto,
	[TypeId$28]: { _Services: identity },
	toJSON() {
		return {
			_id: "Context",
			services: Array.from(this.mapUnsafe, ([key, value]) => ({
				key,
				value
			}))
		};
	},
	[symbol](that) {
		if (!isContext(that)) return false;
		const self = this.mapUnsafe;
		const other = that.mapUnsafe;
		if (self.size !== other.size) return false;
		for (const [key, value] of self) if (!other.has(key) || !equals$1(value, other.get(key))) return false;
		return true;
	},
	[symbol$1]() {
		return number$1(this.mapUnsafe.size);
	}
};
var OverlayProto = Object.create(Proto$8, { mapUnsafe: {
	get() {
		return flatten$2(this);
	},
	enumerable: true,
	configurable: true
} });
var hasSameCache = (self, that) => self.cacheRoot === that.cacheRoot;
var isContext = (u) => hasProperty$1(u, TypeId$28);
var isReference = (u) => !!u[ReferenceTypeId];
var empty$6 = () => emptyContext;
var emptyContext = makeUnsafe$5(new Map());
var make$19 = (key, service) => makeUnsafe$5(new Map([[key.key, service]]));
var add = dual(3, (self, key, service) => addUnsafe(self, key.key, service));
var addUnsafe = (self, key, service) => {
	const impl = self;
	const cacheRoot = fiberCachedKeys.has(key) ? void 0 : impl.cacheRoot;
	const overlay = replaceOverlay(impl.overlay, key, service);
	if (overlay !== void 0) return makeOverlay(cacheRoot, impl.base, overlay, impl.depth, impl.maxDepth);
	if (impl.depth >= impl.maxDepth) {
		const map = copyMap(impl);
		map.set(key, service);
		return makeFlat(cacheRoot, map, impl.maxDepth);
	}
	return makeOverlay(cacheRoot, impl.base, {
		key,
		value: service,
		parent: impl.overlay
	}, impl.depth + 1, impl.maxDepth);
};
var getOrUndefined = dual(2, (self, key) => getOrUndefinedUnsafe(self, key.key));
var getOrUndefinedUnsafe = (self, key) => {
	const value = lookup(self, key);
	return value === notFound ? void 0 : value;
};
var getUnsafe = dual(2, (self, service) => {
	const value = lookup(self, service.key);
	if (value === notFound) {
		if (isReference(service)) return getDefaultValue(service);
		throw serviceNotFoundError(service);
	}
	return value;
});
var get = getUnsafe;
var defaultValueCacheKey = "~effect/Context/defaultValue";
var getDefaultValue = (ref) => {
	if (defaultValueCacheKey in ref) return ref[defaultValueCacheKey];
	return ref[defaultValueCacheKey] = ref.defaultValue();
};
var getReferenceUnsafe = (self, ref) => {
	const value = lookup(self, ref.key);
	return value === notFound ? getDefaultValue(ref) : value;
};
var ServiceNotFoundErrorTypeId = "~effect/Context/ServiceNotFoundError";
var serviceNotFoundError = (service) => {
	const error = Object.assign(new Error(`Service not found${service.key ? `: ${service.key}` : ""}`), { key: service.key });
	Object.defineProperty(error, ServiceNotFoundErrorTypeId, { value: ServiceNotFoundErrorTypeId });
	if (error.stack) {
		const lines = error.stack.split("\n");
		lines.splice(1, 3);
		error.stack = lines.join("\n");
	}
	return error;
};
var merge$2 = dual(2, (self, that) => {
	const impl = self;
	if (impl.overlay === void 0 && impl.base.size === 0) return that;
	const right = that.mapUnsafe;
	if (right.size === 0) return self;
	let cacheRoot = isContext(impl.cacheRoot) ? void 0 : impl.cacheRoot;
	right.forEach((_, key) => {
		if (fiberCachedKeys.has(key)) cacheRoot = void 0;
	});
	if (right.size <= impl.maxDepth) {
		const entries = new Map();
		applyOverlays(entries, impl.overlay);
		right.forEach((value, key) => entries.set(key, value));
		let overlay;
		for (const [key, value] of entries) {
			if (entries.size > impl.maxDepth || impl.base.has(key)) {
				overlay = void 0;
				break;
			}
			overlay = {
				key,
				value,
				parent: overlay
			};
		}
		if (overlay) return makeOverlay(cacheRoot, impl.base, overlay, entries.size, impl.maxDepth);
	}
	const map = copyMap(impl);
	right.forEach((value, key) => map.set(key, value));
	return makeFlat(cacheRoot, map, impl.maxDepth);
});
var Reference = Service;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/array.js
var isArrayNonEmpty$1 = (self) => self.length > 0;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/count.js
var normalize$1 = (n) => n > 0 ? Math.floor(n) : 0;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Result.js
var succeed$4 = succeed$5;
var fail$7 = fail$8;
var try_$2 = (evaluate) => {
	if (isFunction(evaluate)) try {
		return succeed$4(evaluate());
	} catch (e) {
		return fail$7(e);
	}
	else try {
		return succeed$4(evaluate.try());
	} catch (e) {
		return fail$7(evaluate.catch(e));
	}
};
var isFailure = isFailure$1;
var isSuccess$1 = isSuccess$2;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Tuple.js
var makeEquivalence$2 = Tuple$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Record.js
var has = dual(2, (self, key) => Object.hasOwn(self, key));
var keys = (self) => Object.keys(self);
var isSubrecordBy = (equivalence) => dual(2, (self, that) => {
	for (const key of keys(self)) if (!has(that, key) || !equivalence(self[key], that[key])) return false;
	return true;
});
var makeEquivalence$1 = (equivalence) => {
	const is = isSubrecordBy(equivalence);
	return (self, that) => is(self, that) && is(that, self);
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Array.js
var Array$1 = globalThis.Array;
var fromIterable$1 = (collection) => Array$1.isArray(collection) ? collection : Array$1.from(collection);
Array$1.isArray;
var isArrayNonEmpty = isArrayNonEmpty$1;
var isReadonlyArrayNonEmpty = isArrayNonEmpty$1;
var empty$5 = () => [];
var of = (a) => [a];
var map$3 = dual(2, (self, f) => self.map(f));
var makeEquivalence = Array_;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Duration.js
var TypeId$27 = "~effect/Duration";
var bigint0$2 = BigInt(0);
var bigint1$1 = BigInt(1);
var bigint2 = BigInt(2);
var bigint10$1 = BigInt(10);
var bigint1e3 = BigInt(1e3);
var bigint1e6 = BigInt(1e6);
var bigint1e9 = BigInt(1e9);
var bigintNanosPerMinute = BigInt(6e10);
var bigintNanosPerHour = BigInt(36e11);
var bigintNanosPerDay = BigInt(864e11);
var bigintNanosPerWeek = BigInt(6048e11);
var roundTiesAwayFromZero = (input) => BigInt(Math.sign(input) * Math.round(Math.abs(input)));
var roundMillisToNanos = (millis) => Number.isInteger(millis) ? BigInt(millis) * bigint1e6 : roundTiesAwayFromZero(millis * 1e6);
var fromNanosNumber = (nanos) => make$18(Number.isFinite(nanos) ? roundTiesAwayFromZero(nanos) : nanos);
var nanosToUnit = (nanos, divisor) => {
	const value = Number(nanos);
	if (Number.isFinite(value)) return value / divisor;
	const scale = BigInt(divisor);
	return Number(nanos / scale) + Number(nanos % scale) / divisor;
};
var parseNanos = (input, scale) => {
	const decimalIndex = input.indexOf(".");
	if (decimalIndex === -1) return BigInt(input) * scale;
	const isNegative = input[0] === "-";
	const fractional = input.slice(decimalIndex + 1);
	const fractionalScale = bigint10$1 ** BigInt(fractional.length);
	const scaled = (BigInt(input.slice(isNegative ? 1 : 0, decimalIndex)) * fractionalScale + BigInt(fractional)) * scale;
	return divideTiesAwayFromZero(isNegative ? -scaled : scaled, fractionalScale);
};
var divideTiesAwayFromZero = (numerator, denominator) => {
	const absolute = numerator < bigint0$2 ? -numerator : numerator;
	const rounded = absolute / denominator + (absolute % denominator * bigint2 >= denominator ? bigint1$1 : bigint0$2);
	return numerator < bigint0$2 ? -rounded : rounded;
};
var fromMillisString = (input, scale) => {
	const millis = Number(input) * scale;
	if (!Number.isFinite(millis)) return make$18(millis);
	const nanos = parseNanos(input, BigInt(scale) * bigint1e6);
	return make$18(Number.isInteger(millis) && BigInt(millis) * bigint1e6 === nanos ? millis : nanos);
};
var DURATION_REGEXP = /^(-?\d+(?:\.\d+)?)\s+(nanos?|micros?|millis?|seconds?|minutes?|hours?|days?|weeks?)$/;
var fromInputUnsafe = (input) => {
	switch (typeof input) {
		case "number": return millis(input);
		case "bigint": return nanos(input);
		case "string": {
			if (input === "Infinity") return infinity;
			if (input === "-Infinity") return negativeInfinity;
			const match = DURATION_REGEXP.exec(input);
			if (!match) break;
			const [_, valueStr, unit] = match;
			if (unit === "nano" || unit === "nanos") return nanos(parseNanos(valueStr, bigint1$1));
			if (unit === "micro" || unit === "micros") return nanos(parseNanos(valueStr, bigint1e3));
			switch (unit) {
				case "milli":
				case "millis": return fromMillisString(valueStr, 1);
				case "second":
				case "seconds": return fromMillisString(valueStr, 1e3);
				case "minute":
				case "minutes": return fromMillisString(valueStr, 6e4);
				case "hour":
				case "hours": return fromMillisString(valueStr, 36e5);
				case "day":
				case "days": return fromMillisString(valueStr, 864e5);
				case "week":
				case "weeks": return fromMillisString(valueStr, 6048e5);
			}
			break;
		}
		case "object": {
			if (input === null) break;
			if (TypeId$27 in input) return input;
			if (Array.isArray(input)) {
				if (input.length !== 2 || !input.every(isNumber)) return invalid$1(input);
				if (Number.isNaN(input[0]) || Number.isNaN(input[1])) return zero$1;
				if (input[0] === -Infinity || input[1] === -Infinity) return negativeInfinity;
				if (input[0] === Infinity || input[1] === Infinity) return infinity;
				const nanos = input[0] * 1e9 + input[1];
				return Number.isFinite(nanos) && Number.isInteger(input[0]) && Number.isInteger(input[1]) ? make$18(BigInt(input[0]) * bigint1e9 + BigInt(input[1])) : fromNanosNumber(nanos);
			}
			const obj = input;
			let millis = 0;
			if (obj.weeks) millis += obj.weeks * 6048e5;
			if (obj.days) millis += obj.days * 864e5;
			if (obj.hours) millis += obj.hours * 36e5;
			if (obj.minutes) millis += obj.minutes * 6e4;
			if (obj.seconds) millis += obj.seconds * 1e3;
			if (obj.milliseconds) millis += obj.milliseconds;
			if (!obj.microseconds && !obj.nanoseconds) {
				if (!Number.isFinite(millis)) return make$18(millis);
				const exact = sumObjectNanos(obj);
				return exact === void 0 || BigInt(millis) * bigint1e6 === exact ? make$18(millis) : make$18(exact);
			}
			const nanos = millis * 1e6 + (obj.microseconds ?? 0) * 1e3 + (obj.nanoseconds ?? 0);
			const exact = Number.isFinite(nanos) ? sumObjectNanos(obj) : void 0;
			return exact === void 0 ? fromNanosNumber(nanos) : make$18(exact);
		}
	}
	return invalid$1(input);
};
var isIntegerOrUnset = (n) => !n || Number.isInteger(n);
var sumObjectNanos = (obj) => {
	if (!isIntegerOrUnset(obj.weeks) || !isIntegerOrUnset(obj.days) || !isIntegerOrUnset(obj.hours) || !isIntegerOrUnset(obj.minutes) || !isIntegerOrUnset(obj.seconds) || !isIntegerOrUnset(obj.milliseconds) || !isIntegerOrUnset(obj.microseconds) || !isIntegerOrUnset(obj.nanoseconds)) return void 0;
	let nanos = bigint0$2;
	if (obj.weeks) nanos += BigInt(obj.weeks) * bigintNanosPerWeek;
	if (obj.days) nanos += BigInt(obj.days) * bigintNanosPerDay;
	if (obj.hours) nanos += BigInt(obj.hours) * bigintNanosPerHour;
	if (obj.minutes) nanos += BigInt(obj.minutes) * bigintNanosPerMinute;
	if (obj.seconds) nanos += BigInt(obj.seconds) * bigint1e9;
	if (obj.milliseconds) nanos += BigInt(obj.milliseconds) * bigint1e6;
	if (obj.microseconds) nanos += BigInt(obj.microseconds) * bigint1e3;
	if (obj.nanoseconds) nanos += BigInt(obj.nanoseconds);
	return nanos;
};
var invalid$1 = (input) => {
	throw new Error(`Invalid Input: ${input}`);
};
var zeroDurationValue = {
	_tag: "Millis",
	millis: 0
};
var infinityDurationValue = { _tag: "Infinity" };
var negativeInfinityDurationValue = { _tag: "NegativeInfinity" };
var DurationProto = {
	[TypeId$27]: TypeId$27,
	[symbol$1]() {
		switch (this.value._tag) {
			case "Millis": return hash(roundMillisToNanos(this.value.millis));
			case "Nanos": return hash(this.value.nanos);
			default: return structure(this.value);
		}
	},
	[symbol](that) {
		return isDuration(that) && equals(this, that);
	},
	toString() {
		switch (this.value._tag) {
			case "Infinity": return "Infinity";
			case "NegativeInfinity": return "-Infinity";
			case "Nanos": return `${this.value.nanos} nanos`;
			case "Millis": return `${this.value.millis} millis`;
		}
	},
	toJSON() {
		switch (this.value._tag) {
			case "Millis": return {
				_id: "Duration",
				_tag: "Millis",
				millis: this.value.millis
			};
			case "Nanos": return {
				_id: "Duration",
				_tag: "Nanos",
				nanos: String(this.value.nanos)
			};
			case "Infinity": return {
				_id: "Duration",
				_tag: "Infinity"
			};
			case "NegativeInfinity": return {
				_id: "Duration",
				_tag: "NegativeInfinity"
			};
		}
	},
	[NodeInspectSymbol]() {
		return this.toJSON();
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
var make$18 = (input) => {
	const duration = Object.create(DurationProto);
	if (typeof input === "number") {
		if (isNaN(input) || input === 0 || Object.is(input, -0)) duration.value = zeroDurationValue;
		else if (!Number.isFinite(input)) duration.value = input > 0 ? infinityDurationValue : negativeInfinityDurationValue;
		else if (!Number.isInteger(input)) duration.value = {
			_tag: "Nanos",
			nanos: roundMillisToNanos(input)
		};
		else duration.value = {
			_tag: "Millis",
			millis: input
		};
	} else if (input === bigint0$2) duration.value = zeroDurationValue;
	else duration.value = {
		_tag: "Nanos",
		nanos: input
	};
	return duration;
};
var isDuration = (u) => hasProperty(u, TypeId$27);
var zero$1 = make$18(0);
var infinity = make$18(Infinity);
var negativeInfinity = make$18(-Infinity);
var nanos = (nanos) => make$18(nanos);
var millis = (millis) => make$18(millis);
var seconds = (seconds) => make$18(seconds * 1e3);
var toMillis = (self) => match(fromInputUnsafe(self), {
	onMillis: identity,
	onNanos: (nanos) => nanosToUnit(nanos, 1e6),
	onInfinity: () => Infinity,
	onNegativeInfinity: () => -Infinity
});
var toNanosUnsafe = (input) => {
	const self = fromInputUnsafe(input);
	switch (self.value._tag) {
		case "Infinity":
		case "NegativeInfinity": throw new Error("Cannot convert infinite duration to nanos");
		case "Nanos": return self.value.nanos;
		case "Millis": return roundMillisToNanos(self.value.millis);
	}
};
var match = dual(2, (self, options) => {
	switch (self.value._tag) {
		case "Millis": return options.onMillis(self.value.millis);
		case "Nanos": return options.onNanos(self.value.nanos);
		case "Infinity": return options.onInfinity();
		case "NegativeInfinity": return (options.onNegativeInfinity ?? options.onInfinity)();
	}
});
var matchPair = dual(3, (self, that, options) => {
	if (self.value._tag === "Infinity" || self.value._tag === "NegativeInfinity" || that.value._tag === "Infinity" || that.value._tag === "NegativeInfinity") return options.onInfinity(self, that);
	if (self.value._tag === "Millis") return that.value._tag === "Millis" ? options.onMillis(self.value.millis, that.value.millis) : options.onNanos(toNanosUnsafe(self), that.value.nanos);
	else return options.onNanos(self.value.nanos, toNanosUnsafe(that));
});
var Equivalence$3 = (self, that) => matchPair(self, that, {
	onMillis: (self, that) => self === that,
	onNanos: (self, that) => self === that,
	onInfinity: (self, that) => self.value._tag === that.value._tag
});
var equals = dual(2, (self, that) => Equivalence$3(self, that));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Scheduler.js
var defaultScheduler;
var getDefaultScheduler = () => defaultScheduler ??= new MixedScheduler();
var setMicrotask = (f) => {
	let cancelled = false;
	Promise.resolve().then(() => {
		if (!cancelled) f();
	});
	return () => {
		cancelled = true;
	};
};
var postTask = (scheduler, f) => {
	let cancelled = false;
	scheduler.postTask(() => {
		if (cancelled) return;
		try {
			f();
		} catch (error) {
			setTimeout(() => {
				throw error;
			}, 0);
		}
	});
	return () => {
		cancelled = true;
	};
};
var setTimer = typeof globalThis.setImmediate === "function" ? (f) => {
	const timer = globalThis.setImmediate(f);
	return () => globalThis.clearImmediate(timer);
} : (f) => {
	const scheduler = globalThis.scheduler;
	if (typeof scheduler?.postTask === "function") return postTask(scheduler, f);
	const timer = setTimeout(f, 0);
	return () => clearTimeout(timer);
};
var setImmediate = (f) => {
	try {
		return setTimer(f);
	} catch {
		return setMicrotask(f);
	}
};
var MixedScheduler = class {
	executionMode;
	setImmediate;
	constructor(executionMode = "async", setImmediateFn) {
		this.executionMode = executionMode;
		this.setImmediate = setImmediateFn ?? (executionMode === "sync" ? setMicrotask : setImmediate);
	}
	shouldYield(fiber) {
		return fiber.currentOpCount >= fiber.cache.maxOpsBeforeYield;
	}
	makeDispatcher() {
		return new MixedSchedulerDispatcher(this.setImmediate);
	}
};
var MixedSchedulerDispatcher = class {
	buckets = [];
	running = void 0;
	setImmediate;
	constructor(setImmediateFn) {
		this.setImmediate = setImmediateFn;
	}
	scheduleTask(task, priority) {
		const buckets = this.buckets;
		let index = 0;
		while (index < buckets.length && buckets[index][0] < priority) index++;
		if (index === buckets.length) buckets.push([priority, [task]]);
		else if (buckets[index][0] === priority) buckets[index][1].push(task);
		else buckets.splice(index, 0, [priority, [task]]);
		this.running ??= this.setImmediate(this.afterScheduled);
	}
	afterScheduled = () => {
		this.running = void 0;
		this.runTasks();
	};
	runTasks() {
		const buckets = this.buckets;
		this.buckets = [];
		for (let i = 0; i < buckets.length; i++) {
			const toRun = buckets[i][1];
			for (let j = 0; j < toRun.length; j++) toRun[j]();
		}
	}
	flush() {
		while (this.buckets.length > 0) {
			this.running?.();
			this.running = void 0;
			this.runTasks();
		}
	}
};
var TaggedError$1 = TaggedError$2;
var random = (length) => {
	switch (length) {
		case 16: return random16();
		case 32: return random32();
		default: {
			let result = "";
			for (let i = length >>> 3; i > 0; i--) result += random8();
			return result;
		}
	}
};
var hexCharCodes = Uint8Array.from("0123456789abcdef", (c) => c.charCodeAt(0));
var randomWord = () => Math.random() * 4294967296 >>> 0;
var random8 = () => {
	const a = randomWord();
	return String.fromCharCode(hexCharCodes[a >>> 28], hexCharCodes[a >>> 24 & 15], hexCharCodes[a >>> 20 & 15], hexCharCodes[a >>> 16 & 15], hexCharCodes[a >>> 12 & 15], hexCharCodes[a >>> 8 & 15], hexCharCodes[a >>> 4 & 15], hexCharCodes[a & 15]);
};
var random16 = () => {
	const a = randomWord();
	const b = randomWord();
	return String.fromCharCode(hexCharCodes[a >>> 28], hexCharCodes[a >>> 24 & 15], hexCharCodes[a >>> 20 & 15], hexCharCodes[a >>> 16 & 15], hexCharCodes[a >>> 12 & 15], hexCharCodes[a >>> 8 & 15], hexCharCodes[a >>> 4 & 15], hexCharCodes[a & 15], hexCharCodes[b >>> 28], hexCharCodes[b >>> 24 & 15], hexCharCodes[b >>> 20 & 15], hexCharCodes[b >>> 16 & 15], hexCharCodes[b >>> 12 & 15], hexCharCodes[b >>> 8 & 15], hexCharCodes[b >>> 4 & 15], hexCharCodes[b & 15]);
};
var random32 = () => {
	const a = randomWord();
	const b = randomWord();
	const c = randomWord();
	const d = randomWord();
	return String.fromCharCode(hexCharCodes[a >>> 28], hexCharCodes[a >>> 24 & 15], hexCharCodes[a >>> 20 & 15], hexCharCodes[a >>> 16 & 15], hexCharCodes[a >>> 12 & 15], hexCharCodes[a >>> 8 & 15], hexCharCodes[a >>> 4 & 15], hexCharCodes[a & 15], hexCharCodes[b >>> 28], hexCharCodes[b >>> 24 & 15], hexCharCodes[b >>> 20 & 15], hexCharCodes[b >>> 16 & 15], hexCharCodes[b >>> 12 & 15], hexCharCodes[b >>> 8 & 15], hexCharCodes[b >>> 4 & 15], hexCharCodes[b & 15], hexCharCodes[c >>> 28], hexCharCodes[c >>> 24 & 15], hexCharCodes[c >>> 20 & 15], hexCharCodes[c >>> 16 & 15], hexCharCodes[c >>> 12 & 15], hexCharCodes[c >>> 8 & 15], hexCharCodes[c >>> 4 & 15], hexCharCodes[c & 15], hexCharCodes[d >>> 28], hexCharCodes[d >>> 24 & 15], hexCharCodes[d >>> 20 & 15], hexCharCodes[d >>> 16 & 15], hexCharCodes[d >>> 12 & 15], hexCharCodes[d >>> 8 & 15], hexCharCodes[d >>> 4 & 15], hexCharCodes[d & 15]);
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Tracer.js
var ParentSpanKey = "effect/Tracer/ParentSpan";
var ParentSpan = class extends Service()(ParentSpanKey) {};
var make$17 = (options) => options;
var DisablePropagation = Reference("effect/Tracer/DisablePropagation", { defaultValue: constFalse });
var CurrentTraceLevel = Reference("effect/Tracer/CurrentTraceLevel", { defaultValue: () => "Info" });
var MinimumTraceLevel = Reference("effect/Tracer/MinimumTraceLevel", { defaultValue: () => "All" });
var nativeTracer = make$17({ span: (options) => new NativeSpan(options) });
var NativeSpan = class {
	_tag = "Span";
	sampled;
	name;
	parent;
	annotations;
	links;
	startTime;
	kind;
	status;
	_traceId = void 0;
	_spanId = void 0;
	_attributes = void 0;
	_events = void 0;
	constructor(options) {
		this.name = options.name;
		this.parent = options.parent;
		this.annotations = options.annotations;
		this.links = options.links;
		this.startTime = options.startTime;
		this.kind = options.kind;
		this.sampled = options.sampled;
		this.status = {
			_tag: "Started",
			startTime: options.startTime
		};
	}
	get traceId() {
		return this._traceId ??= getOrUndefined$1(this.parent)?.traceId ?? random(32);
	}
	get spanId() {
		return this._spanId ??= random(16);
	}
	get attributes() {
		return this._attributes ??= new Map();
	}
	get events() {
		return this._events ??= [];
	}
	end(endTime, exit) {
		if (this.status._tag === "Ended") return;
		this.status = {
			_tag: "Ended",
			endTime,
			exit,
			startTime: this.status.startTime
		};
	}
	attribute(key, value) {
		if (this.status._tag === "Ended") return;
		this.attributes.set(key, value);
	}
	event(name, startTime, attributes) {
		if (this.status._tag === "Ended") return;
		this.events.push([
			name,
			startTime,
			attributes ?? {}
		]);
	}
	addLinks(links) {
		if (this.status._tag === "Ended") return;
		this.links.push(...links);
	}
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/references.js
var CurrentStackFrame = Reference(CurrentStackFrameKey, { defaultValue: constUndefined });
var TracerEnabled$1 = Reference(TracerEnabledKey, { defaultValue: () => true });
var TracerTimingEnabled$1 = Reference("effect/References/TracerTimingEnabled", { defaultValue: constTrue });
var TracerSpanAnnotations = Reference("effect/References/TracerSpanAnnotations", { defaultValue: () => ({}) });
var TracerSpanLinks = Reference("effect/References/TracerSpanLinks", { defaultValue: () => [] });
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/tracer.js
var addSpanStackTrace = (options) => {
	if (options?.captureStackTrace === false) return options;
	else if (options?.captureStackTrace !== void 0 && typeof options.captureStackTrace !== "boolean") return options;
	const limit = getStackTraceLimit();
	if (limit === 0 && options?.captureStackTrace !== true) return {
		...options,
		captureStackTrace: false
	};
	setStackTraceLimit(3);
	const traceError = new Error();
	setStackTraceLimit(limit);
	return {
		...options,
		captureStackTrace: spanCleaner(() => traceError.stack)
	};
};
var makeStackCleaner = (line) => (stack) => {
	let cache;
	return () => {
		if (cache !== void 0) return cache;
		const trace = stack();
		if (!trace) return void 0;
		const lines = trace.split("\n");
		if (lines[line] !== void 0) {
			cache = lines[line].trim();
			return cache;
		}
	};
};
var spanCleaner = makeStackCleaner(3);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/effect.js
var Interrupt = class extends ReasonBase {
	constructor(fiberId, annotations = constEmptyAnnotations) {
		super("Interrupt", annotations, "Interrupted");
		this.fiberId = fiberId;
	}
	toString() {
		return `Interrupt(${this.fiberId})`;
	}
	toJSON() {
		return {
			_tag: "Interrupt",
			fiberId: this.fiberId
		};
	}
	[symbol](that) {
		return isInterruptReason(that) && this.fiberId === that.fiberId && this.annotations === that.annotations;
	}
	[symbol$1]() {
		return string$1(`${this._tag}:${this.fiberId}`);
	}
};
var causeInterrupt = (fiberId) => new CauseImpl([new Interrupt(fiberId)]);
var hasFails = (self) => self.reasons.some(isFailReason$1);
var hasDies = (self) => self.reasons.some(isDieReason);
var causeElectDefects = (self) => hasDies(self) && hasFails(self) ? causeFromReasons(self.reasons.map((reason) => reason._tag === "Fail" && !isDone$1(reason.error) ? new Die(reason.error, reason.annotations) : reason)) : self;
var hasInterrupts$1 = (self) => self.reasons.some(isInterruptReason);
var causeFilterInterruptors = (self) => {
	let interruptors;
	for (let i = 0; i < self.reasons.length; i++) {
		const f = self.reasons[i];
		if (f._tag !== "Interrupt") continue;
		interruptors ??= new Set();
		if (f.fiberId !== void 0) interruptors.add(f.fiberId);
	}
	return interruptors ? succeed$4(interruptors) : fail$7(self);
};
var causeMap = dual(2, (self, f) => {
	let hasFail = false;
	const failures = self.reasons.map((failure) => {
		if (isFailReason$1(failure)) {
			hasFail = true;
			return new Fail(f(failure.error), failure.annotations);
		}
		return failure;
	});
	return hasFail ? causeFromReasons(failures) : self;
});
var causeSquash = (self) => {
	let die;
	for (const reason of self.reasons) {
		if (reason._tag === "Fail") return reason.error;
		if (reason._tag === "Die") die ??= reason;
	}
	if (die !== void 0) return die.defect;
	if (self.reasons.length > 0) return new globalThis.Error("All fibers interrupted without error");
	return new globalThis.Error("Empty cause");
};
var FiberTypeId = "~effect/Fiber";
var fiberVariance = {
	_A: identity,
	_E: identity
};
var nextFiberId = 0;
var AsyncResource = (() => {
	try {
		return globalThis.process?.getBuiltinModule?.("node:async_hooks")?.AsyncResource;
	} catch {
		return;
	}
})();
var captureAsyncContext = () => AsyncResource === void 0 ? void 0 : new AsyncResource("effect/Fiber");
var getCurrentFiber = () => globalThis[currentFiberTypeId];
var FiberImpl = class {
	constructor(context, interruptible = true, parent) {
		this.setContext(context);
		this.id = ++nextFiberId;
		this.currentOpCount = 0;
		this.interruptible = interruptible;
		this._stack = [];
		this._observers = void 0;
		this._exit = void 0;
		this._children = void 0;
		this._interruptedCause = void 0;
		this._yielded = void 0;
		this._autoYielded = false;
		this._running = false;
		this._deferredInterrupt = false;
		this._parent = void 0;
		this._asyncContext = void 0;
		this.cache.runtimeMetrics?.recordFiberStart(this.context);
		this.supervisor = this.cache.supervisor;
		this.supervisor?.onStart(this, parent);
	}
	get [FiberTypeId]() {
		return fiberVariance;
	}
	get currentDispatcher() {
		return this._dispatcher ??= this.cache.scheduler.makeDispatcher();
	}
	getRef(ref) {
		return getReferenceUnsafe(this.context, ref);
	}
	addObserver(cb) {
		if (this._exit) {
			cb(this._exit);
			return constVoid;
		}
		(this._observers ??= []).push(cb);
		return () => this.removeObserver(cb);
	}
	removeObserver(cb) {
		if (this._exit || this._observers === void 0) return;
		const index = this._observers.indexOf(cb);
		if (index >= 0) this._observers.splice(index, 1);
	}
	interruptUnsafe(fiberId, annotations) {
		if (this._exit) return;
		let cause = causeInterrupt(fiberId);
		if (this.cache.stackFrame) cause = causeAnnotateMap(cause, new Map([[StackTraceKey, this.cache.stackFrame]]));
		if (annotations) cause = causeAnnotateMap(cause, annotations.mapUnsafe);
		this._interruptedCause = this._interruptedCause ? causeAddInterrupts(this._interruptedCause, cause) : cause;
		if (this.interruptible) {
			if (this._running) this._deferredInterrupt = true;
			else this.evaluate(failCause$3(this._interruptedCause));
		}
	}
	pollUnsafe() {
		return this._exit;
	}
	evaluate(effect) {
		if (this._exit) return;
		else if (this._asyncContext !== void 0) {
			const asyncContext = this._asyncContext;
			this._asyncContext = void 0;
			let entered = false;
			try {
				return asyncContext.runInAsyncScope(() => {
					entered = true;
					return this.evaluate(effect);
				});
			} catch (error) {
				if (entered) throw error;
			} finally {
				asyncContext.emitDestroy();
			}
			return this.evaluate(effect);
		} else if (this._yielded !== void 0) {
			const yielded = this._yielded;
			this._yielded = void 0;
			yielded();
		}
		const exit = this.runLoop(effect);
		if (exit === Yield) {
			this._asyncContext = captureAsyncContext();
			return;
		}
		const interruptChildren = fiberMiddleware.interruptChildren && fiberMiddleware.interruptChildren(this, exit);
		if (interruptChildren !== void 0) {
			this.interruptible = false;
			return this.evaluate(interruptChildren);
		}
		this._exit = exit;
		this.cache.runtimeMetrics?.recordFiberEnd(this.context, exit);
		if (this._parent) {
			this._parent._children?.delete(this);
			this._parent = void 0;
		}
		this.supervisor?.onEnd(this, exit);
		if (this._observers !== void 0) {
			const observers = this._observers;
			this._observers = void 0;
			for (let i = 0; i < observers.length; i++) observers[i](exit);
		}
		this._children = void 0;
		this.context = empty$6();
		const cache = this.cache;
		if (cache.span !== void 0 || cache.stackFrame !== void 0) this.cache = {
			...cache,
			span: void 0,
			stackFrame: void 0
		};
	}
	runLoop(effect) {
		const prevFiber = globalThis[currentFiberTypeId];
		globalThis[currentFiberTypeId] = this;
		const prevRunning = this._running;
		this._running = true;
		let yielding = false;
		let resuming = this._autoYielded;
		this._autoYielded = false;
		let current = effect;
		this.currentOpCount = resuming ? 1 : 0;
		try {
			while (true) try {
				if (this._deferredInterrupt) {
					this._deferredInterrupt = false;
					current = failCause$3(this._interruptedCause);
				}
				this.currentOpCount++;
				const cache = this.cache;
				if (!resuming && !yielding && !cache.preventYield && cache.scheduler.shouldYield(this)) {
					yielding = true;
					current = this.yieldNow(current, 0, true);
				} else {
					resuming = false;
					current = cache.tracerContext ? cache.tracerContext(current, this) : current[evaluate](this);
				}
				if (current === Yield) {
					const yielded = this._yielded;
					if ("~effect/Exit" in yielded) {
						this._deferredInterrupt = false;
						this._yielded = void 0;
						return yielded;
					} else if (this._deferredInterrupt) {
						this._yielded = void 0;
						yielded();
						continue;
					}
					return Yield;
				}
			} catch (error) {
				if (!hasProperty$1(current, "~effect/Effect/evaluate")) {
					this._stack.length = 0;
					return exitDie(`Fiber.runLoop: Not a valid effect: ${String(current)}`);
				}
				current = exitDie(error);
			}
		} finally {
			this._running = prevRunning;
			globalThis[currentFiberTypeId] = prevFiber;
		}
	}
	getCont(symbol) {
		if (this._deferredInterrupt) {
			this._deferredInterrupt = false;
			return deferredInterruptCont;
		}
		while (true) {
			const op = this._stack.pop();
			if (!op) return void 0;
			const all = op[contAll];
			if (all !== void 0) {
				const cont = all.call(op, this);
				if (cont) {
					cont[symbol] = cont;
					return cont;
				}
			}
			if (op[symbol]) return op;
		}
	}
	succeedWith(value) {
		if ((++this.currentOpCount & maxInlineSteps - 1) === 0) return exitSucceed(value);
		const cont = this.getCont(contA);
		return cont ? cont[contA](value, this) : this.yieldWith(exitSucceed(value));
	}
	yieldWith(value) {
		this._yielded = value;
		return Yield;
	}
	yieldNow(effect, priority = 0, automatic = false, dispatcher = this.currentDispatcher) {
		let resumed = false;
		dispatcher.scheduleTask(() => {
			if (resumed) return;
			this._autoYielded = automatic;
			this.evaluate(effect);
		}, priority);
		return this.yieldWith(() => {
			resumed = true;
		});
	}
	children() {
		return this._children ??= new Set();
	}
	pipe() {
		return pipeArguments(this, arguments);
	}
	setContext(context) {
		const previous = this.context;
		this.context = context;
		if (previous !== void 0 && hasSameCache(previous, context)) return;
		const root = context.cacheRoot;
		const cache = root._fiberCache ??= deriveFiberContextCache(previous, context) ?? makeFiberContextCache(context);
		if (this.cache?.scheduler !== cache.scheduler) this._dispatcher = void 0;
		this.cache = cache;
	}
	get currentSpanLocal() {
		const span = this.cache.span;
		return span?._tag === "Span" ? span : void 0;
	}
};
var deriveFiberContextCache = (previous, context) => {
	const overlay = context.overlay;
	const cache = previous?.cacheRoot._fiberCache;
	if (cache === void 0 || overlay === void 0 || overlay.parent !== previous.overlay || context.base !== previous.base) return;
	if (overlay.key === "effect/Tracer/ParentSpan") return {
		...cache,
		span: overlay.value
	};
	if (overlay.key === "effect/References/CurrentStackFrame") return {
		...cache,
		stackFrame: overlay.value
	};
};
var makeFiberContextCache = (context) => {
	const get = (key) => getOrUndefinedUnsafe(context, key);
	const currentTracer = get(TracerKey);
	return {
		scheduler: get("effect/Scheduler") ?? getDefaultScheduler(),
		tracer: currentTracer,
		tracerContext: currentTracer?.["context"],
		tracerEnabled: get("effect/References/TracerEnabled") ?? true,
		span: get(ParentSpanKey$1),
		logLevel: get("effect/References/CurrentLogLevel") ?? "Info",
		minimumLogLevel: get("effect/References/MinimumLogLevel") ?? "Info",
		stackFrame: get(CurrentStackFrameKey),
		runtimeMetrics: get(FiberRuntimeMetricsKey),
		supervisor: get(SupervisorKey),
		maxOpsBeforeYield: get("effect/Scheduler/MaxOpsBeforeYield") ?? 2048,
		preventYield: get("effect/Scheduler/PreventSchedulerYield") ?? false
	};
};
var deferredInterruptCont = {
	[contA](_value, fiber) {
		return failCause$3(fiber._interruptedCause);
	},
	[contE](_cause, fiber) {
		return failCause$3(fiber._interruptedCause);
	}
};
var maxInlineSteps = 32;
var fiberMiddleware = { interruptChildren: void 0 };
var fiberStackAnnotations = (fiber) => {
	if (!fiber.cache.stackFrame) return void 0;
	const annotations = new Map();
	annotations.set(InterruptorStackTrace.key, fiber.cache.stackFrame);
	return makeUnsafe$5(annotations);
};
var fiberAwait = (self) => {
	const impl = self;
	if (impl._exit) return succeed$3(impl._exit);
	return callbackNoSignal((resume) => {
		if (impl._exit) return resume(succeed$3(impl._exit));
		return sync$1(self.addObserver((exit) => resume(succeed$3(exit))));
	}, impl);
};
var fiberAwaitAll = (self) => suspend$3(() => {
	const fibers = Array.from(self);
	return callbackNoSignal((resume) => {
		const exits = [];
		let cancel = void 0;
		function loop() {
			while (exits.length < fibers.length) {
				const fiber = fibers[exits.length];
				if (fiber._exit) {
					exits.push(fiber._exit);
					continue;
				}
				cancel = fiber.addObserver((exit) => {
					exits.push(exit);
					loop();
				});
				return;
			}
			resume(succeed$3(exits));
		}
		loop();
		return sync$1(() => cancel?.());
	}, fibers);
});
var fiberJoin = (self) => {
	const impl = self;
	if (impl._exit) return impl._exit;
	return callbackNoSignal((resume) => {
		if (impl._exit) return resume(impl._exit);
		return sync$1(self.addObserver(resume));
	}, impl);
};
var fiberInterrupt = (self) => withFiber$1((fiber) => fiberInterruptAs(self, fiber.id));
var fiberInterruptAs = dual((args) => hasProperty$1(args[0], FiberTypeId), (self, fiberId, annotations) => withFiber$1((parent) => {
	let ann = fiberStackAnnotations(parent);
	ann = ann && annotations ? merge$2(ann, annotations) : ann ?? annotations;
	self.interruptUnsafe(fiberId, ann);
	return asVoid$1(fiberAwait(self));
}));
var fiberInterruptAll = (fibers) => withFiber$1((parent) => {
	const annotations = fiberStackAnnotations(parent);
	let fiberArr = empty$5();
	for (const fiber of fibers) {
		fiber.interruptUnsafe(parent.id, annotations);
		fiberArr.push(fiber);
	}
	return asVoid$1(fiberAwaitAll(fiberArr));
});
var succeed$3 = exitSucceed;
var failCause$3 = exitFailCause;
var fail$6 = exitFail;
var sync$1 = makePrimitive({
	op: "Sync",
	[evaluate](fiber) {
		const thunk = this[args];
		const value = thunk();
		const cont = fiber.getCont(contA);
		return cont ? cont[contA](value, fiber) : fiber.yieldWith(exitSucceed(value));
	}
});
var suspend$3 = makePrimitive({
	op: "Suspend",
	[evaluate](_fiber) {
		const thunk = this[args];
		return thunk();
	}
});
var yieldNow = makePrimitive({
	op: "Yield",
	[evaluate](fiber) {
		return fiber.yieldNow(exitVoid, this["~effect/Effect/args"] ?? 0);
	}
})(0);
var failCauseSync$1 = (evaluate) => suspend$3(() => failCause$3(evaluate()));
var die$2 = (defect) => exitDie(defect);
var void_$2 = succeed$3(void 0);
var try_$1 = (options) => {
	const evaluate = typeof options === "function" ? options : options.try;
	const catcher = typeof options === "function" ? (cause) => new UnknownError(cause, "An error occurred in Effect.try") : options.catch;
	return suspend$3(() => {
		try {
			return succeed$3(evaluate());
		} catch (err) {
			return fail$6(catcher(err));
		}
	});
};
var promise$1 = (evaluate) => callbackOptions(function(resume, signal) {
	evaluate(signal).then((a) => resume(succeed$3(a)), (e) => resume(die$2(e)));
}, evaluate.length !== 0);
var tryPromise$1 = (options) => {
	const f = typeof options === "function" ? options : options.try;
	const catcher = typeof options === "function" ? (cause) => new UnknownError(cause, "An error occurred in Effect.tryPromise") : options.catch;
	return callbackOptions(function(resume, signal) {
		const failWithCatch = (cause) => suspend$3(() => {
			try {
				return fail$6(internalCall(() => catcher(cause)));
			} catch (err) {
				return die$2(err);
			}
		});
		try {
			f(signal).then((a) => resume(succeed$3(a)), (e) => resume(failWithCatch(e)));
		} catch (err) {
			resume(failWithCatch(err));
		}
	}, f.length !== 0);
};
var callbackOptions = function() {
	const Proto = makePrimitiveProto({
		op: "Async",
		[evaluate](fiber) {
			let resumed = false;
			let yielded = false;
			const controller = this.withSignal ? new AbortController() : void 0;
			const onCancel = this.register.call(fiber.cache.scheduler, (effect) => {
				if (resumed) return;
				resumed = true;
				if (yielded) fiber.evaluate(effect);
				else yielded = effect;
			}, controller?.signal);
			if (yielded !== false) return yielded;
			yielded = true;
			fiber.supervisor?.onBlock(fiber, this.blockedOn);
			fiber.yieldWith(() => {
				resumed = true;
				fiber.supervisor?.onUnblock(fiber);
			});
			const cancel = controller === void 0 ? onCancel : suspend$3(() => {
				controller.abort();
				return onCancel ?? exitVoid;
			});
			if (cancel !== void 0) fiber._stack.push(asyncFinalizer(cancel));
			return Yield;
		}
	});
	const AsyncImpl = function(register, withSignal, blockedOn) {
		this.register = register;
		this.withSignal = withSignal;
		this.blockedOn = blockedOn;
	};
	AsyncImpl.prototype = Proto;
	return function(register, withSignal, blockedOn) {
		return new AsyncImpl(register, withSignal, blockedOn);
	};
}();
var asyncFinalizer = makePrimitive({
	op: "AsyncFinalizer",
	[contAll](fiber) {
		if (fiber.interruptible) {
			fiber.interruptible = false;
			fiber._stack.push(setInterruptibleTrue);
		}
	},
	[contE](cause, _fiber) {
		return hasInterrupts$1(cause) ? new ContImpl(combineFinalizerCause(exitFailCause(cause), this[args]), returnPayload, failCause$3(cause)) : failCause$3(cause);
	}
});
var callback$1 = (register, options) => callbackOptions(register, register.length >= 2, options?.blockedOn);
var callbackNoSignal = (register, blockedOn) => callbackOptions(register, false, blockedOn);
var never = (() => {
	const self = callback$1(constVoid);
	self.blockedOn = self;
	return self;
})();
var gen$1 = (...args) => {
	if (args.length === 1) {
		const body = args[0];
		return suspend$3(() => fromIteratorUnsafe(body()));
	}
	const [options, body] = args;
	return suspend$3(() => fromIteratorUnsafe(body.call(options.self)));
};
var fnBody = (bodyOrOptions, pipeables) => typeof bodyOrOptions === "function" ? bodyOrOptions : pipeables.shift().bind(bodyOrOptions.self);
var fnUntraced$1 = (bodyOrOptions, ...pipeables) => {
	const body = fnBody(bodyOrOptions, pipeables);
	const fn = pipeables.length === 0 ? function() {
		return suspend$3(() => fromIteratorUnsafe(body.apply(this, arguments)));
	} : function(...args) {
		let effect = suspend$3(() => fromIteratorUnsafe(body.apply(this, args)));
		for (let i = 0; i < pipeables.length; i++) effect = pipeables[i](effect, ...args);
		return effect;
	};
	return defineFunctionLength(body.length, fn);
};
var defineFunctionLength = (length, fn) => Object.defineProperty(fn, "length", {
	value: length,
	configurable: true
});
var fnUntracedEager$1 = (bodyOrOptions, ...pipeables) => {
	const body = fnBody(bodyOrOptions, pipeables);
	return defineFunctionLength(body.length, pipeables.length === 0 ? function() {
		return fromIteratorEagerUnsafe(() => body.apply(this, arguments));
	} : function(...args) {
		let effect = fromIteratorEagerUnsafe(() => body.apply(this, args));
		for (const pipeable of pipeables) effect = pipeable(effect, ...args);
		return effect;
	});
};
var fromIteratorEagerUnsafe = (evaluate) => {
	try {
		const iterator = evaluate();
		let value = void 0;
		while (true) {
			const state = iterator.next(value);
			if (state.done) return succeed$3(state.value);
			const primitive = state.value;
			if (primitive && primitive._tag === "Success") {
				value = primitive.value;
				continue;
			} else if (primitive && primitive._tag === "Failure") return state.value;
			else {
				let isFirstExecution = true;
				return suspend$3(() => {
					if (isFirstExecution) {
						isFirstExecution = false;
						return flatMap$1(state.value, (value) => fromIteratorUnsafe(iterator, value));
					} else return suspend$3(() => fromIteratorUnsafe(evaluate()));
				});
			}
		}
	} catch (error) {
		return die$2(error);
	}
};
var fromIteratorUnsafe = function() {
	const Proto = makePrimitiveProto({
		op: "Iterator",
		[contA](value, fiber) {
			const iter = this.iterator;
			while (true) {
				const state = iter.next(value);
				if (state.done) return fiber.succeedWith(state.value);
				if (!effectIsExit(state.value)) {
					fiber._stack.push(this);
					return state.value;
				} else if (state.value._tag === "Failure") return state.value;
				value = state.value.value;
			}
		},
		[evaluate](fiber) {
			return this[contA](this.initial, fiber);
		}
	});
	const IteratorImpl = function(iterator, initial) {
		this.iterator = iterator;
		this.initial = initial;
	};
	IteratorImpl.prototype = Proto;
	return function(iterator, initial) {
		return new IteratorImpl(iterator, initial);
	};
}();
var as$1 = dual(2, (self, value) => new ContImpl(self, returnPayload, succeed$3(value)));
var evaluateCont = function(fiber) {
	fiber._stack.push(this);
	return this[args];
};
var OnSuccessProto = makePrimitiveProto({
	op: "OnSuccess",
	[evaluate]: evaluateCont
});
var ContImpl = function(self, cont, payload) {
	this[args] = self;
	this[contA] = cont;
	this.payload = payload;
};
ContImpl.prototype = OnSuccessProto;
var returnPayload = function() {
	return this.payload;
};
var succeedPayload = function(_value, fiber) {
	return fiber.succeedWith(this.payload);
};
var continuationMarksStack = (() => {
	const limit = getStackTraceLimit();
	if (limit === 0) return false;
	const marker = "~effect/Effect/stackProbe";
	const probe = { [marker]: function stackProbe() {
		return new Error();
	} };
	setStackTraceLimit(1);
	const error = probe[marker]();
	setStackTraceLimit(limit);
	return error.stack?.includes("[as " + marker + "]") === true;
})();
var mapCont = function(value, fiber) {
	const f = this.payload;
	return fiber.succeedWith(continuationMarksStack ? f(value) : internalCall(() => f(value)));
};
var andThenCont = function(value) {
	const f = this.payload;
	return f(value);
};
var tapCont = function(value) {
	const f = this.payload;
	return new ContImpl(f(value), succeedPayload, value);
};
var tapEffectCont = function(value) {
	return new ContImpl(this.payload, succeedPayload, value);
};
var asSome = (self) => map$2(self, some);
var andThen$1 = dual(2, (self, f) => new ContImpl(self, isEffect(f) ? returnPayload : andThenCont, f));
var tap$1 = dual(2, (self, f) => new ContImpl(self, isEffect(f) ? tapEffectCont : tapCont, f));
var asVoid$1 = (self) => new ContImpl(self, returnPayload, exitVoid);
var raceAllFirst = (all, options) => withFiber$1((parent) => {
	const fibers = new Set();
	onExitUnsafe(parent, () => fibers.size === 0 ? void 0 : fiberInterruptAll(fibers));
	return callbackNoSignal((resume) => {
		let done = false;
		let i = 0;
		for (const effect of all) {
			if (done) break;
			const index = i++;
			const fiber = new FiberImpl(parent.context);
			fibers.add(fiber);
			fiber.addObserver((exit) => {
				fibers.delete(fiber);
				const isWinner = !done;
				done = true;
				resume(exit);
				if (isWinner) {
					interruptRaceLosers(fibers, parent);
					options?.onWinner?.({
						fiber,
						index,
						parentFiber: parent
					});
				}
			});
			if (done) fiber.interruptUnsafe(parent.id, fiberStackAnnotations(parent));
			else fiber.evaluate(effect);
			if (done) break;
		}
	}, fibers);
});
var interruptRaceLosers = (fibers, parent) => {
	const annotations = fiberStackAnnotations(parent);
	for (const fiber of fibers) fiber.interruptUnsafe(parent.id, annotations);
};
var raceFirst$1 = dual((args) => isEffect(args[1]), (self, that, options) => raceAllFirst([self, that], options));
var flatMap$1 = dual(2, (self, f) => new ContImpl(self, andThenCont, f));
var effectIsExit = (effect) => effect[ExitTypeId] !== void 0;
var flatMapEager$1 = dual(2, (self, f) => {
	if (effectIsExit(self)) return self._tag === "Success" ? f(self.value) : self;
	return flatMap$1(self, f);
});
var flatten$1 = (self) => flatMap$1(self, identity);
var map$2 = dual(2, (self, f) => new ContImpl(self, mapCont, f));
var mapEager$1 = dual(2, (self, f) => effectIsExit(self) ? exitMap(self, f) : map$2(self, f));
var exitInterrupt$1 = (fiberId) => exitFailCause(causeInterrupt(fiberId));
var exitIsSuccess = (self) => self._tag === "Success";
var exitFilterCause = (self) => self._tag === "Failure" ? succeed$4(self.cause) : fail$7(self);
var exitHasInterrupts = (self) => self._tag === "Failure" && hasInterrupts$1(self.cause);
var exitVoid = exitSucceed(void 0);
var exitMap = dual(2, (self, f) => self._tag === "Success" ? exitSucceed(f(self.value)) : self);
var exitZipRight = dual(2, (self, that) => exitIsSuccess(self) ? that : self);
var exitAsVoidAll = (exits) => {
	const failures = [];
	for (const exit of exits) if (exit._tag === "Failure") failures.push(...exit.cause.reasons);
	return failures.length === 0 ? exitVoid : exitFailCause(causeFromReasons(failures));
};
var updateContext$2 = dual(2, (self, f) => withFiber$1((fiber) => {
	const prevContext = fiber.context;
	const nextContext = f(prevContext);
	if (prevContext === nextContext) return self;
	fiber.setContext(nextContext);
	onExitUnsafe(fiber, () => {
		fiber.setContext(prevContext);
	});
	return self;
}));
var updateService = dual(3, (self, service, f) => updateContext$2(self, (s) => {
	const prev = getUnsafe(s, service);
	const next = f(prev);
	if (prev === next) return s;
	return add(s, service, next);
}));
var context$1 = () => getContext;
var getContext = withFiber$1((fiber) => succeed$3(fiber.context));
var contextWith$1 = (f) => withFiber$1((fiber) => f(fiber.context));
var provideContext$1 = dual(2, (self, context) => {
	if (effectIsExit(self)) return self;
	return updateContext$2(self, merge$2(context));
});
var provideService$1 = function(first, second, third) {
	switch (arguments.length) {
		case 1: return dual(2, (self, implementation) => provideServiceImpl(self, first, implementation));
		case 2: return (self) => provideServiceImpl(self, first, second);
	}
	return provideServiceImpl(first, second, third);
};
var provideServiceImpl = (self, service, implementation) => updateContext$2(self, add(service, implementation));
var forever$1 = dual((args) => isEffect(args[0]), (self, options) => whileLoop$1({
	while: constTrue,
	body: constant(options?.disableYield ? self : flatMap$1(self, (_) => yieldNow)),
	step: constVoid
}));
var catchCause$1 = dual(2, (self, f) => catchCauseUnary(self, f.length !== 1 ? (cause) => f(cause) : f));
var catchCauseUnary = (self, f) => new OnFailureImpl(self, f);
var OnFailureProto = makePrimitiveProto({
	op: "OnFailure",
	[evaluate]: evaluateCont
});
var OnFailureImpl = function(self, f) {
	this[args] = self;
	this[contE] = f;
};
OnFailureImpl.prototype = OnFailureProto;
var catchCauseFilter = dual(3, (self, filter, f) => catchCauseUnary(self, (cause) => {
	const eb = filter(cause);
	return isFailure(eb) ? failCause$3(eb.failure) : f(eb.success, cause);
}));
var mapError$1 = dual(2, (self, f) => catchCauseUnary(self, (cause) => failCause$3(causeMap(cause, f))));
var matchCauseEffect$1 = dual(2, (self, options) => new OnSuccessAndFailureImpl(self, options.onSuccess.length !== 1 ? (a) => options.onSuccess(a) : options.onSuccess, options.onFailure.length !== 1 ? (cause) => options.onFailure(cause) : options.onFailure));
var OnSuccessAndFailureProto = makePrimitiveProto({
	op: "OnSuccessAndFailure",
	[evaluate]: evaluateCont
});
var OnSuccessAndFailureImpl = function(self, onSuccess, onFailure) {
	this[args] = self;
	this[contA] = onSuccess;
	this[contE] = onFailure;
};
OnSuccessAndFailureImpl.prototype = OnSuccessAndFailureProto;
var exit$1 = (self) => effectIsExit(self) ? exitSucceed(self) : exitPrimitive(self);
var exitPrimitive = makePrimitive({
	op: "Exit",
	[evaluate](fiber) {
		fiber._stack.push(this);
		return this[args];
	},
	[contA](value, fiber, exit) {
		return fiber.succeedWith(exit ?? exitSucceed(value));
	},
	[contE](cause, fiber, exit) {
		return fiber.succeedWith(exit ?? exitFailCause(cause));
	}
});
var timeoutOption$1 = dual(2, (self, duration) => raceFirst$1(asSome(self), as$1(sleep(duration), none())));
var ScopeTypeId = "~effect/Scope";
var ScopeCloseableTypeId = "~effect/Scope/Closeable";
var scopeTag = Service("effect/Scope");
var scopeClose = (self, exit_) => withFiber$1((fiber) => {
	fiberEnterUninterruptibleUnsafe(fiber);
	return scopeCloseUnsafe(self, exit_) ?? void_$2;
});
var scopeCloseUnsafe = (self, exit_) => {
	const state = self.state;
	if (state._tag === "Closed") return;
	self.state = {
		_tag: "Closed",
		exit: exit_
	};
	if (self.parent !== void 0) scopeRemoveFinalizerUnsafe(self.parent, self);
	if (state._tag === "Empty") return;
	if (state.finalizer !== void 0) return runFinalizer(state.finalizer, exit_);
	const finalizers = state.finalizers;
	if (finalizers.size === 1) return runFinalizer(finalizers.values().next().value, exit_);
	return scopeCloseFinalizers(self, finalizers, exit_);
};
var runFinalizer = (finalizer, exit_) => {
	try {
		return finalizer(exit_);
	} catch (defect) {
		return exitDie(defect);
	}
};
var combineFinalizerCause = (exit_, finalizer) => exitIsSuccess(exit_) ? finalizer : catchCauseUnary(finalizer, (cause) => failCause$3(causeElectDefects(causeCombine(exit_.cause, cause))));
var scopeCloseFinalizers = fnUntraced$1(function* (self, finalizers, exit_) {
	let exits = [];
	const fibers = [];
	const arr = Array.from(finalizers);
	const parent = getCurrentFiber();
	for (let i = arr.length - 1; i >= 0; i--) {
		const [key, finalizer] = arr[i];
		if (self.strategy === "sequential") exits.push(yield* exit$1(runFinalizer(finalizer, exit_)));
		else if (key !== parent) fibers.push(forkUnsafe$1(parent, runFinalizer(finalizer, exit_), true, true, "inherit"));
	}
	if (fibers.length > 0) exits = yield* fiberAwaitAll(fibers);
	return yield* exitAsVoidAll(exits);
});
var scopeForkUnsafe = (scope, finalizerStrategy) => {
	const child = makeScope(finalizerStrategy, scope);
	if (scope.state._tag === "Closed") {
		child.state = scope.state;
		return child;
	}
	scopeAddFinalizerUnsafe(scope, child, (exit) => scopeClose(child, exit));
	return child;
};
var scopeAddFinalizerExit = (scope, finalizer) => {
	return suspend$3(() => {
		if (scope.state._tag === "Closed") return finalizer(scope.state.exit);
		scopeAddFinalizerUnsafe(scope, {}, finalizer);
		return void_$2;
	});
};
var scopeAddFinalizer = (scope, finalizer) => scopeAddFinalizerExit(scope, constant(finalizer));
var scopeAddFinalizerUnsafe = (scope, key, finalizer) => {
	if (scope.state._tag === "Empty") scope.state = {
		_tag: "Open",
		finalizerKey: key,
		finalizer,
		finalizers: void 0
	};
	else if (scope.state._tag === "Open") {
		const state = scope.state;
		if (state.finalizer !== void 0) {
			state.finalizers = new Map([[state.finalizerKey, state.finalizer]]);
			state.finalizerKey = void 0;
			state.finalizer = void 0;
			state.finalizers.set(key, finalizer);
		} else state.finalizers.set(key, finalizer);
	}
};
var scopeRemoveFinalizerUnsafe = (scope, key) => {
	if (scope.state._tag !== "Open") return;
	const state = scope.state;
	if (state.finalizerKey === key) scope.state = constScopeEmpty;
	else if (state.finalizers !== void 0) {
		state.finalizers.delete(key);
		if (state.finalizers.size === 0) scope.state = constScopeEmpty;
	}
};
var scopeMakeUnsafe = (finalizerStrategy) => makeScope(finalizerStrategy, void 0);
var makeScope = (finalizerStrategy = "sequential", parent) => ({
	[ScopeCloseableTypeId]: ScopeCloseableTypeId,
	[ScopeTypeId]: ScopeTypeId,
	strategy: finalizerStrategy,
	parent,
	state: constScopeEmpty
});
var constScopeEmpty = { _tag: "Empty" };
var provideScope = provideService$1(scopeTag);
var OnExitImpl = function() {
	const Proto = makePrimitiveProto({
		op: "OnExit",
		[evaluate](fiber) {
			fiber._stack.push(this);
			return this.effect;
		},
		[contAll](fiber) {
			if (fiber.interruptible && this.interruptible !== true) {
				fiber._stack.push(setInterruptibleTrue);
				fiber.interruptible = false;
			}
		},
		[contA](value, _, exit) {
			exit ??= exitSucceed(value);
			let eff;
			try {
				eff = this.onExit(exit);
			} catch (defect) {
				eff = exitDie(defect);
			}
			return eff ? new ContImpl(eff, returnPayload, exit) : exit;
		},
		[contE](cause, _, exit) {
			exit ??= exitFailCause(cause);
			let eff;
			try {
				eff = this.onExit(exit);
			} catch (defect) {
				eff = exitDie(defect);
			}
			return eff ? new ContImpl(combineFinalizerCause(exit, eff), returnPayload, exit) : exit;
		}
	});
	const OnExitImpl = function(effect, onExit, interruptible) {
		this.effect = effect;
		this.onExit = onExit;
		this.interruptible = interruptible;
	};
	OnExitImpl.prototype = Proto;
	return OnExitImpl;
}();
var onExitPrimitive$1 = (effect, onExit, interruptible) => new OnExitImpl(effect, onExit, interruptible);
var onExitUnsafe = (fiber, f) => {
	fiber._stack.push(new OnExitImpl(void 0, f, void 0));
};
var onExit$2 = dual(2, onExitPrimitive$1);
var ensuring$3 = dual(2, (self, finalizer) => onExit$2(self, (_) => finalizer));
var onExitFilter = dual(3, (self, filter, f) => onExit$2(self, (exit) => {
	const b = filter(exit);
	return isFailure(b) ? void_$2 : f(b.success, exit);
}));
var onError$1 = dual(2, (self, f) => onExitFilter(self, exitFilterCause, f));
var onErrorFilter = dual(3, (self, filter, f) => onExit$2(self, (exit) => {
	if (exit._tag !== "Failure") return void_$2;
	const result = filter(exit.cause);
	return isFailure(result) ? void_$2 : f(result.success, exit.cause);
}));
var onInterrupt$1 = dual(2, (self, finalizer) => onErrorFilter(causeFilterInterruptors, finalizer)(self));
var infiniteTTL = constant(Infinity);
var makeCachedUnsafe = (self, ttlMillis) => {
	let expiresAt = 0;
	let exit;
	let current;
	const join = (fiber, run) => {
		run.awaiters++;
		onExitUnsafe(fiber, () => {
			if (--run.awaiters > 0 || run.done) return;
			if (current === run) current = void 0;
			return fiberInterrupt(run.fiber);
		});
		return fiberJoin(run.fiber);
	};
	return [withFiber$1((fiber) => {
		if (current !== void 0) return fiber === current.fiber ? fiberJoin(current.fiber) : join(fiber, current);
		if (exit !== void 0 && (expiresAt === Infinity || fiber.getRef(ClockRef).currentTimeMillisUnsafe() < expiresAt)) return exit;
		exit = void 0;
		const clock = fiber.getRef(ClockRef);
		const run = {
			fiber: new FiberImpl(fiber.context, true, fiber),
			awaiters: 0,
			done: false
		};
		current = run;
		const joined = join(fiber, run);
		run.fiber.evaluate(onExitPrimitive$1(self, (exit_) => {
			run.done = true;
			if (current !== run) return;
			current = void 0;
			if (exitHasInterrupts(exit_)) return;
			const duration = ttlMillis(exit_);
			expiresAt = duration === Infinity ? Infinity : clock.currentTimeMillisUnsafe() + duration;
			exit = exit_;
		}));
		return run.fiber._exit ?? joined;
	}), sync$1(() => {
		current = void 0;
		exit = void 0;
	})];
};
var cached$1 = (self) => sync$1(() => makeCachedUnsafe(self, infiniteTTL)[0]);
var interrupt$2 = withFiber$1((fiber) => failCause$3(causeInterrupt(fiber.id)));
var uninterruptible = (self) => withFiber$1((fiber) => {
	if (!fiber.interruptible) return self;
	fiber.interruptible = false;
	fiber._stack.push(setInterruptibleTrue);
	return self;
});
var setInterruptible = makePrimitive({
	op: "SetInterruptible",
	[contAll](fiber) {
		fiber.interruptible = this[args];
		if (fiber._interruptedCause && fiber.interruptible) return () => failCause$3(fiber._interruptedCause);
	}
});
var setInterruptibleTrue = setInterruptible(true);
var setInterruptibleFalse = setInterruptible(false);
var setFiberInterruptible = (fiber) => {
	fiber.interruptible = true;
	fiber._stack.push(setInterruptibleFalse);
	if (fiber._interruptedCause) return failCause$3(fiber._interruptedCause);
};
var fiberEnterUninterruptibleUnsafe = (fiber) => {
	const impl = fiber;
	if (!impl.interruptible) return;
	impl.interruptible = false;
	impl._stack.push(setInterruptibleTrue);
};
var interruptible = (self) => withFiber$1((fiber) => {
	if (fiber.interruptible) return self;
	return setFiberInterruptible(fiber) ?? self;
});
var uninterruptibleMask$1 = (f) => withFiber$1((fiber) => {
	if (!fiber.interruptible) return f(identity);
	fiber.interruptible = false;
	fiber._stack.push(setInterruptibleTrue);
	return f(interruptible);
});
var whileLoop$1 = makePrimitive({
	op: "While",
	[contA](value, fiber) {
		this[args].step(value);
		if (this["~effect/Effect/args"].while()) {
			fiber._stack.push(this);
			return this[args].body();
		}
		return exitVoid;
	},
	[evaluate](fiber) {
		if (this["~effect/Effect/args"].while()) {
			fiber._stack.push(this);
			return this[args].body();
		}
		return exitVoid;
	}
});
Array.prototype[Symbol.iterator];
var resolveConcurrency = (concurrency) => concurrency === "unbounded" ? Number.POSITIVE_INFINITY : Math.max(1, concurrency ?? 1);
var iterateEager = () => (options) => {
	const onItem = options.onItem;
	const step = options.step;
	const resumeSequential = (state, items, index, end, effect) => flatMap$1(exit$1(effect), (itemExit) => step(state, items[index], itemExit, index) ?? runSequential(state, items, index + 1, end) ?? void_$2);
	const runSequential = (state, items, index = 0, end = items.length) => {
		for (; index < end; index++) {
			const item = items[index];
			const effect = onItem(state, item, index);
			if (!effectIsExit(effect)) return resumeSequential(state, items, index, end, effect);
			const terminal = step(state, item, effect, index);
			if (terminal) return terminal._tag === "Failure" ? terminal : void 0;
		}
	};
	return runSequential;
};
var iterateConcurrentImpl = (options) => {
	const onItem = options.onItem;
	const step = options.step;
	return (state, items, opts) => {
		let index = 0;
		const end = opts.end ?? items.length;
		const concurrency = opts.concurrency;
		let done = false;
		let parentFiber;
		let fibers;
		let resume;
		let terminal;
		let effect;
		const failDefect = (error) => {
			const defect = exitDie(error);
			terminal = defect;
			done = true;
			return fibers && fibers.size > 0 ? flatMap$1(uninterruptible(fiberInterruptAll(Array.from(fibers))), () => terminal ?? defect) : defect;
		};
		const go = () => {
			let paused = false;
			for (; !terminal && index < end; index++) {
				const item = items[index];
				const eff = effect ?? onItem(state, item, index);
				if (effectIsExit(eff)) {
					terminal = step(state, item, eff, index);
					if (terminal) break;
				} else if (!parentFiber) {
					fibers = new Set();
					return callbackNoSignal((cb) => {
						parentFiber = getCurrentFiber();
						effect = eff;
						resume = cb;
						let result;
						try {
							result = go();
						} catch (error) {
							return cb(failDefect(error));
						}
						if (result) return cb(result);
						return suspend$3(() => {
							terminal ??= exitVoid;
							return flatMap$1(fibers ? fiberInterruptAll(fibers) : void_$2, () => terminal?._tag === "Failure" ? terminal : void_$2);
						});
					}, fibers);
				} else {
					effect = void 0;
					const fiber = forkUnsafe$1(parentFiber, eff, true, true, "inherit");
					if (fiber._exit) {
						terminal = step(state, item, fiber._exit, index);
						if (terminal) break;
						continue;
					}
					fibers.add(fiber);
					const currentIndex = index;
					fiber.addObserver((exit) => {
						fibers.delete(fiber);
						try {
							if (terminal) {
								if (exit._tag === "Failure") {
									const reasons = exit.cause.reasons.filter((reason) => reason._tag !== "Interrupt");
									if (reasons.length > 0) {
										const cause = causeFromReasons(reasons);
										terminal = exitFailCause(terminal._tag === "Failure" ? causeElectDefects(causeCombine(terminal.cause, cause)) : cause);
									}
								}
							} else {
								const result = step(state, item, exit, currentIndex);
								if (result) {
									terminal = result;
									go();
								}
							}
							if (paused) {
								const eff = go();
								if (eff) resume(eff);
							} else if (done && fibers.size === 0) resume(terminal ?? void_$2);
						} catch (error) {
							resume(failDefect(error));
						}
					});
					if (fibers.size < concurrency) continue;
					paused = true;
					index++;
					return;
				}
			}
			done = true;
			if (terminal) {
				if (fibers && fibers.size > 0) {
					const annotations = fiberStackAnnotations(parentFiber);
					fibers.forEach((f) => f.interruptUnsafe(parentFiber.id, annotations));
					return;
				}
				if (resume || terminal._tag === "Failure") return terminal;
			} else if (resume) {
				if (!fibers) return exitVoid;
				else if (fibers.size === 0) resume(void_$2);
			}
		};
		return go();
	};
};
var iterateConcurrent = () => (options) => iterateConcurrentImpl(options);
var forkUnsafe$1 = (parent, effect, immediate = false, daemon = false, uninterruptible = false) => {
	const parentRuntime = parent;
	const interruptible = uninterruptible === "inherit" ? parentRuntime.interruptible : !uninterruptible;
	const child = new FiberImpl(parentRuntime.context, interruptible, parentRuntime);
	if (!daemon) {
		parentRuntime.children().add(child);
		child._parent = parentRuntime;
	}
	if (immediate) child.evaluate(effect);
	else {
		child._asyncContext = captureAsyncContext();
		child.yieldNow(effect, 0, false, parentRuntime.currentDispatcher);
	}
	return child;
};
var fiberScopeFinalizer = (fiber) => () => withFiber$1((current) => current === fiber ? void_$2 : fiberInterrupt(fiber));
var forkIn$1 = dual((args) => isEffect(args[0]), (self, scope, options) => withFiber$1((parent) => {
	const fiber = scope.state._tag === "Closed" ? new FiberImpl(parent.context, true, parent) : forkUnsafe$1(parent, self, options?.startImmediately, true, options?.uninterruptible);
	if (!fiber._exit) {
		if (scope.state._tag !== "Closed") {
			scopeAddFinalizerUnsafe(scope, fiber, fiberScopeFinalizer(fiber));
			fiber.addObserver(() => scopeRemoveFinalizerUnsafe(scope, fiber));
		} else fiber.interruptUnsafe(parent.id, fiberStackAnnotations(parent));
	}
	return succeed$3(fiber);
}));
var runFiber = (context, effect, options) => {
	const fiber = new FiberImpl(context, options?.uninterruptible !== true);
	fiber.evaluate(effect);
	if (!fiber._exit) {
		const signal = options?.signal;
		if (signal) {
			if (signal.aborted) fiber.interruptUnsafe();
			else {
				const abort = () => fiber.interruptUnsafe();
				signal.addEventListener("abort", abort, { once: true });
				fiber.addObserver(() => signal.removeEventListener("abort", abort));
			}
		}
		options?.onFiberStart?.(fiber);
	}
	return fiber;
};
var runForkWith$1 = (context) => (effect, options) => runFiber(options?.scheduler ? addUnsafe(context, SchedulerKey, options.scheduler) : context, effect, options);
var fiberRunIn = dual(2, (self, scope) => {
	if (self._exit) return self;
	else if (scope.state._tag === "Closed") {
		self.interruptUnsafe(self.id);
		return self;
	}
	scopeRemoveFinalizerUnsafe(scope, self);
	scopeAddFinalizerUnsafe(scope, self, fiberScopeFinalizer(self));
	self.addObserver(() => scopeRemoveFinalizerUnsafe(scope, self));
	return self;
});
var runFork$1 = (effect, options) => runFiber(options?.scheduler ? makeUnsafe$5(new Map([[SchedulerKey, options.scheduler]])) : empty$6(), effect, options);
var runCallbackWith$1 = (context) => {
	const runFork = runForkWith$1(context);
	return (effect, options) => {
		const fiber = runFork(effect, options);
		if (options?.onExit) fiber.addObserver(options.onExit);
		return (interruptor) => {
			return fiber.interruptUnsafe(interruptor);
		};
	};
};
var runCallback$1 = runCallbackWith$1(empty$6());
var runPromiseExitWith$1 = (context) => {
	const runFork = runForkWith$1(context);
	return (effect, options) => {
		const fiber = runFork(effect, options);
		return new Promise((resolve) => {
			fiber.addObserver((exit) => resolve(exit));
		});
	};
};
var runPromiseExit$1 = runPromiseExitWith$1(empty$6());
var runPromiseWith$1 = (context) => {
	const runPromiseExit = runPromiseExitWith$1(context);
	return (effect, options) => runPromiseExit(effect, options).then((exit) => {
		if (exit._tag === "Failure") throw causeSquash(exit.cause);
		return exit.value;
	});
};
var runPromise$1 = runPromiseWith$1(empty$6());
var runSyncExitWith$1 = (context) => {
	const runFork = runForkWith$1(context);
	return (effect) => {
		if (effectIsExit(effect)) return effect;
		const scheduler = new MixedScheduler("sync");
		const fiber = runFork(effect, { scheduler });
		fiber._dispatcher?.flush();
		return fiber._exit ?? exitDie(new AsyncFiberError(fiber));
	};
};
var runSyncExit$1 = runSyncExitWith$1(empty$6());
var runSyncWith$1 = (context) => {
	const runSyncExit = runSyncExitWith$1(context);
	return (effect) => {
		const exit = runSyncExit(effect);
		if (exit._tag === "Failure") throw causeSquash(exit.cause);
		return exit.value;
	};
};
var runSync$2 = runSyncWith$1(empty$6());
var succeedTrue = succeed$3(true);
var succeedFalse = succeed$3(false);
var LatchTypeId = "~effect/Latch";
var Latch = class {
	[LatchTypeId] = LatchTypeId;
	waiters = [];
	scheduled = void 0;
	_isOpen;
	constructor(isOpen) {
		this._isOpen = isOpen;
	}
	scheduleUnsafe(fiber) {
		if (this.waiters.length === 0) return succeedTrue;
		if (this.scheduled === void 0) {
			this.scheduled = this.waiters;
			fiber.currentDispatcher.scheduleTask(this.flushScheduled, 0);
		} else for (let i = 0; i < this.waiters.length; i++) this.scheduled.push(this.waiters[i]);
		this.waiters = [];
		return succeedTrue;
	}
	flushScheduled = () => {
		if (this.scheduled === void 0) return;
		const waiters = this.scheduled;
		this.scheduled = void 0;
		for (let i = 0; i < waiters.length; i++) waiters[i](exitVoid);
	};
	flushWaiters() {
		const waiters = this.waiters;
		this.waiters = [];
		this.flushScheduled();
		for (let i = 0; i < waiters.length; i++) waiters[i](exitVoid);
	}
	open = withFiber$1((fiber) => {
		if (this._isOpen) return succeedFalse;
		this._isOpen = true;
		return this.scheduleUnsafe(fiber);
	});
	release = withFiber$1((fiber) => this._isOpen ? succeedFalse : this.scheduleUnsafe(fiber));
	openUnsafe() {
		if (this._isOpen) return false;
		this._isOpen = true;
		this.flushWaiters();
		return true;
	}
	await = callbackNoSignal((resume) => {
		if (this._isOpen) return resume(void_$2);
		this.waiters.push(resume);
		return sync$1(() => {
			let index = this.waiters.indexOf(resume);
			if (index !== -1) this.waiters.splice(index, 1);
			else if (this.scheduled !== void 0) {
				index = this.scheduled.indexOf(resume);
				if (index !== -1) this.scheduled.splice(index, 1);
			}
		});
	}, this);
	closeUnsafe() {
		if (!this._isOpen) return false;
		this._isOpen = false;
		return true;
	}
	close = sync$1(() => this.closeUnsafe());
	whenOpen = (self) => flatMap$1(this.await, () => self);
	isOpen() {
		return this._isOpen;
	}
};
var makeLatchUnsafe = (open) => new Latch(open ?? false);
var bigint0$1 = BigInt(0);
var NoopSpanProto = {
	_tag: "Span",
	spanId: "noop",
	traceId: "noop",
	sampled: false,
	status: {
		_tag: "Ended",
		startTime: bigint0$1,
		endTime: bigint0$1,
		exit: exitVoid
	},
	attributes: new Map(),
	links: [],
	kind: "internal",
	attribute() {},
	event() {},
	end() {},
	addLinks() {}
};
var noopSpan = (options) => Object.assign(Object.create(NoopSpanProto), options);
var filterDisablePropagation = (span) => {
	if (!span) return none();
	return get(span.annotations, DisablePropagation) ? span._tag === "Span" ? filterDisablePropagation(getOrUndefined$1(span.parent)) : none() : some(span);
};
var makeSpanUnsafe = (fiber, name, options) => {
	const disablePropagation = !fiber.cache.tracerEnabled || options?.annotations && get(options.annotations, DisablePropagation);
	const parent = options?.parent !== void 0 ? some(options.parent) : options?.root ? none() : filterDisablePropagation(fiber.cache.span);
	let span;
	if (disablePropagation) span = noopSpan({
		name,
		parent,
		annotations: add(options?.annotations ?? empty$6(), DisablePropagation, true)
	});
	else {
		const tracer = fiber.cache.tracer ?? nativeTracer;
		const clock = fiber.getRef(ClockRef);
		const timingEnabled = fiber.getRef(TracerTimingEnabled$1);
		const annotationsFromEnv = fiber.getRef(TracerSpanAnnotations);
		const linksFromEnv = fiber.getRef(TracerSpanLinks);
		const level = options?.level ?? fiber.getRef(CurrentTraceLevel);
		const links = options?.links !== void 0 ? [...linksFromEnv, ...options.links] : linksFromEnv.length === 0 ? [] : linksFromEnv.slice();
		span = tracer.span({
			name,
			parent,
			annotations: options?.annotations ?? empty$6(),
			links,
			startTime: timingEnabled ? clock.currentTimeNanosUnsafe() : bigint0$1,
			kind: options?.kind ?? "internal",
			root: options?.root ?? false,
			sampled: options?.sampled ?? (isSome(parent) && parent.value.sampled === false ? false : !isLogLevelGreaterThan(fiber.getRef(MinimumTraceLevel), level))
		});
		for (const key in annotationsFromEnv) span.attribute(key, annotationsFromEnv[key]);
		if (options?.attributes !== void 0) for (const key in options.attributes) span.attribute(key, options.attributes[key]);
	}
	return span;
};
var provideSpanStackFrame = (name, stack) => {
	stack = typeof stack === "function" ? stack : constUndefined;
	return updateService(CurrentStackFrame, (parent) => ({
		name,
		stack,
		parent
	}));
};
var endSpanUnsafe = (span, exit, clock, timingEnabled) => {
	if (span.status._tag === "Ended") return;
	span.end(timingEnabled ? clock.currentTimeNanosUnsafe() : bigint0$1, exit);
};
var endSpan = (span, exit, clock, timingEnabled) => sync$1(() => endSpanUnsafe(span, exit, clock, timingEnabled));
var useSpan$1 = (name, ...args) => {
	const options = args.length === 1 ? void 0 : args[0];
	const evaluate = args[args.length - 1];
	return withFiber$1((fiber) => {
		const span = makeSpanUnsafe(fiber, name, options);
		const clock = fiber.getRef(ClockRef);
		const timingEnabled = fiber.getRef(TracerTimingEnabled$1);
		onExitUnsafe(fiber, (exit) => endSpan(span, exit, clock, timingEnabled));
		return evaluate(span);
	});
};
var provideParentSpan = provideService$1(ParentSpan);
var withParentSpan$1 = function() {
	const dataFirst = isEffect(arguments[0]);
	const span = dataFirst ? arguments[1] : arguments[0];
	let options = dataFirst ? arguments[2] : arguments[1];
	let provideStackFrame = identity;
	if (span._tag === "Span") {
		options = addSpanStackTrace(options);
		provideStackFrame = provideSpanStackFrame(span.name, options?.captureStackTrace);
	}
	if (dataFirst) return provideParentSpan(provideStackFrame(arguments[0]), span);
	return (self) => provideParentSpan(provideStackFrame(self), span);
};
var ClockRef = Reference("effect/Clock", { defaultValue: () => new ClockImpl() });
var MAX_TIMER_MILLIS = 2 ** 31 - 1;
var ClockImpl = class {
	currentTimeMillisUnsafe() {
		return Date.now();
	}
	currentTimeMillis = sync$1(() => this.currentTimeMillisUnsafe());
	currentTimeNanosUnsafe() {
		return wallTimeNanos();
	}
	currentTimeNanos = sync$1(() => this.currentTimeNanosUnsafe());
	monotonicTimeNanosUnsafe() {
		return monotonicNowNanos();
	}
	monotonicTimeNanos = sync$1(() => this.monotonicTimeNanosUnsafe());
	sleep(duration) {
		return this.sleepMillis(toMillis(duration));
	}
	sleepMillis(millis) {
		if (millis <= 0) return yieldNow;
		else if (!Number.isFinite(millis)) return never;
		return callbackNoSignal((resume) => {
			const continuation = millis > MAX_TIMER_MILLIS ? this.sleepMillis(millis - MAX_TIMER_MILLIS) : void_$2;
			const handle = setTimeout(() => resume(continuation), Math.min(millis, MAX_TIMER_MILLIS));
			return sync$1(() => clearTimeout(handle));
		});
	}
};
var nanosPerMilli = BigInt(1e6);
var monotonicNowNanos = function() {
	const processHrtime = globalThis.process?.hrtime;
	if (typeof processHrtime?.bigint === "function") return () => processHrtime.bigint();
	if (typeof performance !== "undefined" && typeof performance.now === "function") return () => BigInt(Math.round(performance.now() * 1e6));
	let previous = BigInt(0);
	return () => {
		const current = BigInt(Date.now()) * nanosPerMilli;
		if (current > previous) previous = current;
		return previous;
	};
}();
var wallTimeNanos = function() {
	const reanchorThresholdNanos = BigInt(1e9);
	let origin;
	return () => {
		const monotonic = monotonicNowNanos();
		const wall = BigInt(Date.now()) * nanosPerMilli;
		if (origin === void 0) origin = wall - monotonic;
		else {
			const projected = origin + monotonic;
			if ((wall > projected ? wall - projected : projected - wall) > reanchorThresholdNanos) origin = wall - monotonic;
		}
		return origin + monotonic;
	};
}();
var clockWith = (f) => withFiber$1((fiber) => f(fiber.getRef(ClockRef)));
var sleep = (duration) => clockWith((clock) => clock.sleep(fromInputUnsafe(duration)));
var AsyncFiberErrorTypeId = "~effect/Cause/AsyncFiberError";
var AsyncFiberError = class extends TaggedError$2("AsyncFiberError") {
	[AsyncFiberErrorTypeId] = AsyncFiberErrorTypeId;
	constructor(fiber) {
		super({
			message: "An asynchronous Effect was executed with Effect.runSync",
			fiber
		});
	}
};
var UnknownErrorTypeId = "~effect/Cause/UnknownError";
var UnknownError = class extends TaggedError$2("UnknownError") {
	[UnknownErrorTypeId] = UnknownErrorTypeId;
	constructor(cause, message) {
		super({
			message,
			cause
		});
	}
};
var logLevelToOrder = (level) => {
	switch (level) {
		case "All": return Number.MIN_SAFE_INTEGER;
		case "Fatal": return 5e4;
		case "Error": return 4e4;
		case "Warn": return 3e4;
		case "Info": return 2e4;
		case "Debug": return 1e4;
		case "Trace": return 0;
		case "None": return Number.MAX_SAFE_INTEGER;
	}
};
var isLogLevelGreaterThan = isGreaterThan$1(mapInput(Number$4, logLevelToOrder));
var colors = {
	bold: "1",
	red: "31",
	green: "32",
	yellow: "33",
	blue: "34",
	cyan: "36",
	white: "37",
	gray: "90",
	black: "30",
	bgBrightRed: "101"
};
colors.gray, colors.blue, colors.green, colors.yellow, colors.red, colors.bgBrightRed, colors.black;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Cause.js
var isFailReason = isFailReason$1;
var fromReasons = causeFromReasons;
var fail$5 = causeFail;
var die$1 = causeDie;
var map$1 = causeMap;
var squash = causeSquash;
var hasInterrupts = hasInterrupts$1;
var isDone = isDone$1;
var done$1 = done$2;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Exit.js
var succeed$2 = exitSucceed;
var failCause$2 = exitFailCause;
var fail$4 = exitFail;
var void_$1 = exitVoid;
var isSuccess = exitIsSuccess;
var DeferredProto = {
	["~effect/Deferred"]: {
		_A: identity,
		_E: identity
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
var DeferredImpl = function() {
	this.resumes = void 0;
	this.effect = void 0;
};
DeferredImpl.prototype = DeferredProto;
var makeUnsafe$4 = () => new DeferredImpl();
var _await = (self) => callbackNoSignal((resume) => {
	if (self.effect) return resume(self.effect);
	self.resumes ??= [];
	self.resumes.push(resume);
	return sync$1(() => {
		const resumes = self.resumes;
		if (resumes === void 0) return;
		const index = resumes.indexOf(resume);
		if (index >= 0) resumes.splice(index, 1);
	});
}, self);
var done = dual(2, (self, effect) => sync$1(() => doneUnsafe(self, effect)));
var doneUnsafe = (self, effect) => {
	if (self.effect) return false;
	self.effect = effect;
	if (self.resumes) {
		const resumes = self.resumes;
		self.resumes = void 0;
		for (let i = 0; i < resumes.length; i++) resumes[i](effect);
	}
	return true;
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/References.js
var TracerEnabled = TracerEnabled$1;
var TracerTimingEnabled = TracerTimingEnabled$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Scope.js
var makeUnsafe$3 = scopeMakeUnsafe;
var provide$1 = provideScope;
var addFinalizerExit = scopeAddFinalizerExit;
var addFinalizer = scopeAddFinalizer;
var forkUnsafe = scopeForkUnsafe;
var close = scopeClose;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Layer.js
var TypeId$25 = "~effect/Layer";
var MemoMapTypeId = "~effect/Layer/MemoMap";
var makeMemoMapEntry = (memoMap, layer) => {
	const entry = {
		observers: 0,
		deferred: makeUnsafe$4(),
		scope: makeUnsafe$3(),
		finalizer: (exit) => suspend$3(() => {
			if (--entry.observers > 0) return void_$2;
			memoMap.map.delete(layer);
			return close(entry.scope, exit);
		})
	};
	return entry;
};
var memoMapObserve = (entry, scope) => {
	if (scope.state._tag === "Closed") return false;
	entry.observers++;
	scopeAddFinalizerUnsafe(scope, {}, entry.finalizer);
	return true;
};
var LayerProto = {
	[TypeId$25]: {
		_ROut: identity,
		_E: identity,
		_RIn: identity
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
var fromBuildUnsafe = (build) => {
	const self = Object.create(LayerProto);
	self.build = build;
	return self;
};
var fromBuild = (build) => fromBuildUnsafe((memoMap, scope) => {
	const layerScope = forkUnsafe(scope);
	return onExit$2(build(memoMap, layerScope), (exit) => exit._tag === "Failure" ? close(layerScope, exit) : void_$2);
});
var fromBuildMemo = (build) => {
	const self = fromBuild((memoMap, scope) => memoMap.getOrElseMemoize(self, scope, build));
	return self;
};
var MemoMapImpl = class {
	get [MemoMapTypeId]() {
		return MemoMapTypeId;
	}
	parent;
	fresh;
	constructor(parent, fresh) {
		this.parent = parent;
		this.fresh = fresh;
	}
	map = new Map();
	get(layer, scope) {
		const local = this.map.get(layer);
		if (local) {
			memoMapObserve(local, scope);
			return local.deferred.effect ?? _await(local.deferred);
		}
		if (this.fresh?.has(layer)) return void 0;
		return this.parent?.get(layer, scope);
	}
	getOrElseMemoize(layer, scope, build) {
		return suspend$3(() => {
			let deferred;
			return onExitPrimitive$1(suspend$3(() => {
				const existing = this.get(layer, scope);
				if (existing) return existing;
				const entry = makeMemoMapEntry(this, layer);
				if (!memoMapObserve(entry, scope)) return build(this, scope);
				deferred = entry.deferred;
				this.map.set(layer, entry);
				return build(this, entry.scope);
			}), (exit) => {
				if (deferred) doneUnsafe(deferred, exit);
			});
		});
	}
};
var makeMemoMapUnsafe = () => new MemoMapImpl();
var forkMemoMapUnsafe = (parent, options) => new MemoMapImpl(parent, options?.fresh ? new Set(options.fresh) : void 0);
var CurrentMemoMap = class CurrentMemoMap extends Service()("effect/Layer/CurrentMemoMap") {
	static forkOrCreate(self, options) {
		const current = getOrUndefined(self, CurrentMemoMap);
		return current ? forkMemoMapUnsafe(current, options) : makeMemoMapUnsafe();
	}
};
var buildWithMemoMap = dual(3, (self, memoMap, scope) => provideService$1(map$2(suspend$3(() => self.build(memoMap, scope)), add(CurrentMemoMap, memoMap)), CurrentMemoMap, memoMap));
var effect = function() {
	if (arguments.length === 1) return (effect) => effectImpl(arguments[0], effect);
	return effectImpl(arguments[0], arguments[1]);
};
var effectImpl = (service, effect) => effectContext(map$2(effect, (value) => make$19(service, value)));
var effectContext = (effect) => fromBuildMemo((_, scope) => provide$1(effect, scope));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Clock.js
var Clock = ClockRef;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/dateTime.js
var TypeId$24 = "~effect/DateTime";
var TimeZoneTypeId = "~effect/DateTime/TimeZone";
var Proto$7 = {
	[TypeId$24]: TypeId$24,
	pipe() {
		return pipeArguments(this, arguments);
	},
	[NodeInspectSymbol]() {
		return this.toString();
	},
	toJSON() {
		return toDateUtc$1(this).toJSON();
	}
};
var ProtoUtc = {
	...Proto$7,
	_tag: "Utc",
	[symbol$1]() {
		return number$1(this.epochMilliseconds);
	},
	[symbol](that) {
		return isDateTime$1(that) && that._tag === "Utc" && this.epochMilliseconds === that.epochMilliseconds;
	},
	toString() {
		return `DateTime.Utc(${toDateUtc$1(this).toJSON()})`;
	}
};
var ProtoZoned = {
	...Proto$7,
	_tag: "Zoned",
	[symbol$1]() {
		return combine(number$1(this.epochMilliseconds))(hash(this.zone));
	},
	[symbol](that) {
		return isDateTime$1(that) && that._tag === "Zoned" && this.epochMilliseconds === that.epochMilliseconds && equals$1(this.zone, that.zone);
	},
	toString() {
		return `DateTime.Zoned(${formatIsoZoned(this)})`;
	}
};
var ProtoTimeZone = {
	[TimeZoneTypeId]: TimeZoneTypeId,
	[NodeInspectSymbol]() {
		return this.toString();
	}
};
({ ...ProtoTimeZone });
({ ...ProtoTimeZone });
var cacheSlot = {
	value: void 0,
	enumerable: false,
	writable: true
};
var sealedCaches = new WeakMap();
var cacheAccessor = (key, slots) => ({
	get() {
		return Object.isExtensible(this) ? void 0 : sealedCaches.get(this)?.[key];
	},
	set(value) {
		if (Object.isExtensible(this)) {
			for (const slot of slots) Object.defineProperty(this, slot, cacheSlot);
			this[key] = value;
		} else {
			let caches = sealedCaches.get(this);
			if (caches === void 0) {
				caches = {};
				sealedCaches.set(this, caches);
			}
			caches[key] = value;
		}
	}
});
var zonedSlots = [
	"partsUtc",
	"adjustedEpochMilliseconds",
	"partsAdjusted"
];
Object.defineProperty(ProtoUtc, "partsUtc", cacheAccessor("partsUtc", ["partsUtc"]));
Object.defineProperties(ProtoZoned, {
	partsUtc: cacheAccessor("partsUtc", zonedSlots),
	adjustedEpochMilliseconds: cacheAccessor("adjustedEpochMilliseconds", zonedSlots),
	partsAdjusted: cacheAccessor("partsAdjusted", zonedSlots)
});
var isDateTime$1 = (u) => hasProperty(u, TypeId$24);
var toDateUtc$1 = (self) => new Date(self.epochMilliseconds);
var toDate = (self) => {
	if (self._tag === "Utc") return new Date(self.epochMilliseconds);
	else if (self.zone._tag === "Offset") return new Date(self.epochMilliseconds + self.zone.offset);
	else if (self.adjustedEpochMilliseconds !== void 0) return new Date(self.adjustedEpochMilliseconds);
	let bc = false;
	const parts = self.zone.format.formatToParts(self.epochMilliseconds).filter((_) => {
		if (_.type === "era") {
			bc = _.value === "BC";
			return false;
		}
		return _.type !== "literal";
	});
	const year = Number(parts[2].value);
	const date = new Date(0);
	date.setUTCFullYear(bc ? 1 - year : year, Number(parts[0].value) - 1, Number(parts[1].value));
	date.setUTCHours(Number(parts[3].value), Number(parts[4].value), Number(parts[5].value), parts[6]?.type === "fractionalSecond" ? Number(parts[6].value) : (self.epochMilliseconds % 1e3 + 1e3) % 1e3);
	self.adjustedEpochMilliseconds = date.getTime();
	return date;
};
var zonedOffset = (self) => {
	return toDate(self).getTime() - toEpochMillis$1(self);
};
var offsetToString = (offset) => {
	const abs = Math.abs(offset);
	let hours = Math.floor(abs / 36e5);
	let minutes = Math.round(abs % 36e5 / 6e4);
	if (minutes === 60) {
		hours += 1;
		minutes = 0;
	}
	return `${offset < 0 ? "-" : "+"}${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
};
var zonedOffsetIso = (self) => offsetToString(zonedOffset(self));
var toEpochMillis$1 = (self) => self.epochMilliseconds;
var formatIsoOffset = (self) => {
	const date = toDate(self);
	return self._tag === "Utc" ? date.toISOString() : `${date.toISOString().slice(0, -1)}${zonedOffsetIso(self)}`;
};
var formatIsoZoned = (self) => self.zone._tag === "Offset" ? formatIsoOffset(self) : `${formatIsoOffset(self)}[${self.zone.id}]`;
globalThis.String;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Pull.js
var catchDone = dual(2, (effect, f) => catchCauseFilter(effect, filterDoneLeftover, (l) => f(l)));
var isDoneCause = (cause) => cause.reasons.some(isDoneFailure);
var isDoneFailure = (failure) => failure._tag === "Fail" && isDone(failure.error);
var filterDone = (cause) => {
	let done;
	let hasFailure = false;
	for (const reason of cause.reasons) if (isDoneFailure(reason)) done ??= reason.error;
	else if (reason._tag !== "Interrupt") hasFailure = true;
	if (done === void 0) return fail$7(cause);
	return hasFailure ? fail$7(fromReasons(cause.reasons.filter((reason) => !isDoneFailure(reason)))) : succeed$4(done);
};
var filterDoneLeftover = (cause) => {
	const done = filterDone(cause);
	return isFailure(done) ? done : succeed$4(done.success.value);
};
var doneExitFromCause = (cause) => {
	const halt = filterDone(cause);
	return !isFailure(halt) ? succeed$2(halt.success.value) : failCause$2(halt.failure);
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Effect.js
var whileLoop = whileLoop$1;
var promise = promise$1;
var tryPromise = tryPromise$1;
var succeed$1 = succeed$3;
var suspend$2 = suspend$3;
var sync = sync$1;
var void_ = void_$2;
var callback = callback$1;
var gen = gen$1;
var fail$3 = fail$6;
var failCause$1 = failCause$3;
var failCauseSync = failCauseSync$1;
var die = die$2;
var try_ = try_$1;
var withFiber = withFiber$1;
var flatMap = flatMap$1;
var flatten = flatten$1;
var andThen = andThen$1;
var tap = tap$1;
var exit = exit$1;
var map = map$2;
var as = as$1;
var asVoid = asVoid$1;
var catchCause = catchCause$1;
var mapError = mapError$1;
var timeoutOption = timeoutOption$1;
var raceFirst = raceFirst$1;
var matchCauseEffect = matchCauseEffect$1;
var context = context$1;
var contextWith = contextWith$1;
var provideContext = provideContext$1;
var updateContext$1 = updateContext$2;
var provideService = provideService$1;
var ensuring$2 = ensuring$3;
var onError = onError$1;
var onExitPrimitive = onExitPrimitive$1;
var onExit$1 = onExit$2;
var cached = cached$1;
var interrupt$1 = interrupt$2;
var onInterrupt = onInterrupt$1;
var uninterruptibleMask = uninterruptibleMask$1;
var forever = forever$1;
var useSpan = useSpan$1;
var withParentSpan = withParentSpan$1;
var forkIn = forkIn$1;
var runFork = runFork$1;
var runForkWith = runForkWith$1;
var runCallbackWith = runCallbackWith$1;
var runCallback = runCallback$1;
var runPromise = runPromise$1;
var runPromiseWith = runPromiseWith$1;
var runPromiseExit = runPromiseExit$1;
var runPromiseExitWith = runPromiseExitWith$1;
var runSync$1 = runSync$2;
var runSyncWith = runSyncWith$1;
var runSyncExit = runSyncExit$1;
var runSyncExitWith = runSyncExitWith$1;
var fnUntraced = fnUntraced$1;
var mapEager = mapEager$1;
var flatMapEager = flatMapEager$1;
var fnUntracedEager = fnUntracedEager$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Fiber.js
var await_ = fiberAwait;
var interrupt = fiberInterrupt;
var runIn = fiberRunIn;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/MutableList.js
var Empty$1 = Symbol.for("effect/MutableList/Empty");
var make$15 = () => ({
	head: void 0,
	tail: void 0,
	length: 0
});
var compactHead = (self) => {
	const head = self.head;
	if (head.offset >= 1024 && head === self.tail && head.mutable && (head.array.length - head.offset) * 8 <= head.offset) self.head = self.tail = {
		array: head.array.slice(head.offset),
		mutable: true,
		offset: 0,
		next: void 0
	};
};
var emptyBucket = () => ({
	array: [],
	mutable: true,
	offset: 0,
	next: void 0
});
var append = (self, message) => {
	if (!self.tail) self.head = self.tail = emptyBucket();
	else if (!self.tail.mutable) {
		self.tail.next = emptyBucket();
		self.tail = self.tail.next;
	}
	self.tail.array.push(message);
	self.length++;
};
var clear = (self) => {
	self.head = self.tail = void 0;
	self.length = 0;
};
var takeNVoid = (self, n) => {
	n = normalize$1(n);
	if (n <= 0 || !self.head) return;
	n = Math.min(n, self.length);
	if (n === self.length && self.head?.offset === 0 && !self.head.next) {
		clear(self);
		return;
	}
	let count = 0;
	let chunk = self.head;
	while (chunk) {
		const size = chunk.array.length - chunk.offset;
		if (count + size > n) {
			chunk.offset += n - count;
			self.head = chunk;
			self.length -= n;
			compactHead(self);
			return;
		}
		count += size;
		chunk = chunk.next;
	}
	clear(self);
};
var take$1 = (self) => {
	if (!self.head) return Empty$1;
	const message = self.head.array[self.head.offset];
	if (self.head.mutable) self.head.array[self.head.offset] = void 0;
	self.head.offset++;
	self.length--;
	if (self.head.offset === self.head.array.length) {
		if (self.head.next) self.head = self.head.next;
		else clear(self);
	} else compactHead(self);
	return message;
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Queue.js
var TypeId$23 = "~effect/Queue";
var EnqueueTypeId = "~effect/Queue/Enqueue";
var DequeueTypeId = "~effect/Queue/Dequeue";
var variance = {
	_A: identity,
	_E: identity
};
var QueueProto = {
	[TypeId$23]: variance,
	[EnqueueTypeId]: variance,
	[DequeueTypeId]: variance,
	...PipeInspectableProto,
	toJSON() {
		return {
			_id: "effect/Queue",
			state: this.state._tag,
			size: sizeUnsafe(this)
		};
	}
};
var make$14 = (options) => withFiber$1((fiber) => {
	const self = Object.create(QueueProto);
	self.dispatcher = fiber.currentDispatcher;
	self.capacity = options?.capacity ?? Number.POSITIVE_INFINITY;
	self.strategy = options?.strategy ?? "suspend";
	self.messages = make$15();
	self.scheduleRunning = false;
	self.state = {
		_tag: "Open",
		takers: new Set(),
		offers: new Set(),
		awaiters: new Set()
	};
	return succeed$3(self);
});
var bounded = (capacity) => make$14({ capacity });
var offer = dual(2, (self, message) => self.strategy === "suspend" ? offerOrWait(self, message) : suspend$3(() => offerUnsafe(self, message) ? exitTrue : exitFalse));
var offerUnsafe = (self, message) => {
	if (self.state._tag !== "Open") return false;
	else if (self.messages.length >= self.capacity) {
		if (self.capacity <= 0 && self.state.takers.size > (self.strategy === "sliding" ? 0 : self.messages.length)) {
			append(self.messages, message);
			if (self.strategy === "sliding") takeNVoid(self.messages, self.messages.length - self.state.takers.size);
			releaseTakers(self);
			return true;
		} else if (self.strategy === "sliding") {
			if (self.capacity > 0) {
				take$1(self.messages);
				append(self.messages, message);
			}
			return true;
		}
		return false;
	}
	append(self.messages, message);
	scheduleReleaseTaker(self);
	return true;
};
var failCause = dual(2, (self, cause) => sync$1(() => failCauseUnsafe(self, cause)));
var failCauseUnsafe = (self, cause) => {
	if (self.state._tag !== "Open") return false;
	const fail = exitZipRight(exitFailCause(cause), exitFailDone);
	if (self.state.offers.size === 0 && self.messages.length === 0) {
		finalize(self, fail);
		return true;
	}
	self.state = {
		...self.state,
		_tag: "Closing",
		exit: fail
	};
	scheduleReleaseTaker(self);
	return true;
};
var shutdown = (self) => sync$1(() => shutdownUnsafe(self));
var shutdownUnsafe = (self) => {
	if (self.state._tag === "Done") return false;
	clear(self.messages);
	const offers = self.state.offers;
	finalize(self, self.state._tag === "Open" ? exitInterrupt : self.state.exit);
	for (const entry of offers) resumeUnoffered(entry);
	return true;
};
var take = makePrimitive({
	op: "QueueTake",
	[evaluate](fiber) {
		const self = this[args];
		const exit = takeUnsafe(self);
		return exit !== void 0 ? exit[evaluate](fiber) : andThen$1(awaitTake(self, () => canTake(self, 1)), take(self));
	}
});
var takeUnsafe = (self) => {
	if (self.state._tag === "Done") return self.state.exit;
	if (self.messages.length > 0) {
		const message = take$1(self.messages);
		releaseCapacity(self);
		return exitSucceed(message);
	} else if (self.capacity <= 0 && self.state.offers.size > 0) {
		const message = takeOfferUnsafe(self.state.offers);
		releaseCapacity(self);
		return exitSucceed(message);
	}
};
var sizeUnsafe = (self) => self.state._tag === "Done" ? 0 : self.messages.length;
var exitFalse = exitSucceed(false);
var exitTrue = exitSucceed(true);
var exitFailDone = exitFail(Done());
var exitInterrupt = exitInterrupt$1();
var releaseTakers = (self) => {
	if (self.state._tag === "Done" || self.state.takers.size === 0) return;
	for (const taker of self.state.takers) {
		if (!taker.ready()) continue;
		self.state.takers.delete(taker);
		taker.resume(exitVoid);
		if (self.messages.length === 0) break;
	}
};
var scheduleReleaseTaker = (self) => {
	if (self.scheduleRunning || self.state._tag === "Done" || self.state.takers.size === 0) return;
	self.scheduleRunning = true;
	self.dispatcher.scheduleTask(() => {
		self.scheduleRunning = false;
		releaseTakers(self);
	}, 0);
};
var canTake = (self, min) => self.messages.length >= (self.state._tag === "Closing" ? 1 : Math.min(min, self.capacity || 1)) || self.capacity <= 0 && self.state._tag !== "Done" && self.state.offers.size > 0;
var awaitTake = (self, ready) => callbackNoSignal((resume) => {
	if (self.state._tag === "Done") return resume(self.state.exit);
	if (ready()) return resume(exitVoid);
	const taker = {
		ready,
		resume
	};
	self.state.takers.add(taker);
	return sync$1(() => {
		if (self.state._tag !== "Done") self.state.takers.delete(taker);
	});
}, self);
var offerOrWait = (self, message) => callbackNoSignal((resume) => offerUnsafe(self, message) ? resume(exitTrue) : waitToOffer(self, {
	_tag: "Single",
	message,
	resume
}), self);
var waitToOffer = (self, entry) => {
	if (self.state._tag !== "Open") return resumeUnoffered(entry);
	const offers = self.state.offers;
	offers.add(entry);
	return sync$1(() => {
		if (self.state._tag === "Done") return;
		offers.delete(entry);
		if (self.state._tag === "Closing" && offers.size === 0 && self.messages.length === 0) finalize(self, self.state.exit);
	});
};
var resumeUnoffered = (entry) => entry._tag === "Single" ? entry.resume(exitFalse) : entry.resume(exitSucceed(entry.remaining.slice(entry.offset)));
var takeOfferUnsafe = (offers) => {
	const entry = offers.values().next().value;
	if (entry._tag === "Single") {
		offers.delete(entry);
		entry.resume(exitTrue);
		return entry.message;
	}
	const message = entry.remaining[entry.offset++];
	if (entry.offset === entry.remaining.length) {
		offers.delete(entry);
		entry.resume(exitSucceed([]));
	}
	return message;
};
var releaseCapacity = (self) => {
	if (self.state._tag === "Done") return isDoneCause(self.state.exit.cause);
	else if (self.state.offers.size === 0) {
		if (self.state._tag === "Closing" && self.messages.length === 0) {
			finalize(self, self.state.exit, true);
			return isDoneCause(self.state.exit.cause);
		}
		return false;
	}
	for (const entry of self.state.offers) {
		let n = self.capacity - self.messages.length;
		if (n <= 0) break;
		else if (entry._tag === "Single") {
			append(self.messages, entry.message);
			self.state.offers.delete(entry);
			entry.resume(exitTrue);
		} else {
			for (; entry.offset < entry.remaining.length; entry.offset++) {
				if (n === 0) return false;
				append(self.messages, entry.remaining[entry.offset]);
				n--;
			}
			self.state.offers.delete(entry);
			entry.resume(exitSucceed([]));
		}
		const state = self.state;
		if (state._tag === "Done") return isDoneCause(state.exit.cause);
	}
	return false;
};
var finalize = (self, exit, deferNotify = false) => {
	if (self.state._tag === "Done") return;
	const openState = self.state;
	self.state = {
		_tag: "Done",
		exit
	};
	if (openState.takers.size === 0 && openState.awaiters.size === 0) return;
	const notify = () => {
		for (const taker of openState.takers) taker.resume(exit);
		openState.takers.clear();
		for (const awaiter of openState.awaiters) awaiter(exit);
		openState.awaiters.clear();
	};
	if (deferNotify) self.dispatcher.scheduleTask(notify, 0);
	else notify();
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/BigDecimal.js
var TypeId$22 = "~effect/BigDecimal";
var BigDecimalProto = {
	[TypeId$22]: TypeId$22,
	[symbol$1]() {
		const normalized = normalize(this);
		return combine(string$1(String(normalized.value)), number$1(normalized.scale));
	},
	[symbol](that) {
		return isBigDecimal(that) && compare(this, that) === 0;
	},
	toString() {
		return `BigDecimal(${format(this)})`;
	},
	toJSON() {
		return {
			_id: "BigDecimal",
			value: String(this.value),
			scale: this.scale
		};
	},
	[NodeInspectSymbol]() {
		return this.toJSON();
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
var isBigDecimal = (u) => hasProperty(u, TypeId$22);
var make$13 = (value, scale) => {
	if (!Number.isSafeInteger(scale)) throw new RangeError(`Scale must be a safe integer, got ${scale}`);
	const o = Object.create(BigDecimalProto);
	o.value = value;
	o.scale = scale;
	return o;
};
var makeNormalized = (value, scale) => {
	const o = make$13(value, scale);
	o.normalized = o;
	return o;
};
var bigint0 = BigInt(0);
var bigint1 = BigInt(1);
var bigint10 = BigInt(10);
var zero = makeNormalized(bigint0, 0);
var normalize = (self) => {
	if (self.normalized === void 0) {
		if (self.value === bigint0) self.normalized = zero;
		else {
			const digits = `${self.value}`;
			const zeros = trailingZeros(digits);
			self.normalized = makeNormalized(BigInt(digits.slice(0, digits.length - zeros)), self.scale - zeros);
		}
	}
	return self.normalized;
};
var trailingZeros = (digits) => {
	let end = digits.length;
	while (digits[end - 1] === "0") end--;
	return digits.length - end;
};
var MAX_COMPARISON_SCALE_ALIGNMENT = 100;
var comparisonPowersOfTen = [bigint1];
var compareBigInt = (self, that) => self === that ? 0 : self < that ? -1 : 1;
var compareMagnitude = (self, that) => {
	const selfDigits = `${self.value < bigint0 ? -self.value : self.value}`;
	const thatDigits = `${that.value < bigint0 ? -that.value : that.value}`;
	const exponentDifference = BigInt(selfDigits.length - thatDigits.length) - BigInt(self.scale) + BigInt(that.scale);
	if (exponentDifference !== bigint0) return exponentDifference < bigint0 ? -1 : 1;
	const length = Math.max(selfDigits.length, thatDigits.length);
	return String$5(selfDigits.padEnd(length, "0"), thatDigits.padEnd(length, "0"));
};
var compare = (self, that) => {
	if (self.scale === that.scale) return compareBigInt(self.value, that.value);
	const selfSign = sign(self);
	const thatSign = sign(that);
	if (selfSign !== thatSign) return selfSign < thatSign ? -1 : 1;
	if (selfSign === 0) return 0;
	const scaleDifference = self.scale - that.scale;
	const absoluteScaleDifference = Math.abs(scaleDifference);
	if (absoluteScaleDifference > MAX_COMPARISON_SCALE_ALIGNMENT) return selfSign === -1 ? compareMagnitude(that, self) : compareMagnitude(self, that);
	const powerOfTen = comparisonPowersOfTen[absoluteScaleDifference] ??= bigint10 ** BigInt(absoluteScaleDifference);
	return scaleDifference > 0 ? compareBigInt(self.value, that.value * powerOfTen) : compareBigInt(self.value * powerOfTen, that.value);
};
var sign = (n) => n.value === bigint0 ? 0 : n.value < bigint0 ? -1 : 1;
var format = (n) => {
	const normalized = normalize(n);
	if (Math.abs(normalized.scale) >= 16) return toExponential(normalized);
	const negative = normalized.value < bigint0;
	const absolute = `${negative ? -normalized.value : normalized.value}`;
	const digits = normalized.scale > 0 ? absolute.padStart(normalized.scale + 1, "0") : absolute.padEnd(absolute.length - normalized.scale, "0");
	const point = digits.length - normalized.scale;
	const complete = normalized.scale > 0 ? `${digits.slice(0, point)}.${digits.slice(point)}` : digits;
	return negative ? `-${complete}` : complete;
};
var toExponential = (n) => {
	if (isZero(n)) return "0e+0";
	const normalized = normalize(n);
	const digits = `${normalized.value}`;
	const point = normalized.value < bigint0 ? 2 : 1;
	const head = digits.slice(0, point);
	const tail = digits.slice(point);
	const exp = tail.length - normalized.scale;
	return `${head}${tail === "" ? "" : `.${tail}`}e${exp >= 0 ? "+" : ""}${exp}`;
};
var isZero = (n) => n.value === bigint0;
var typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);
Object.getOwnPropertyDescriptor(typedArrayPrototype, "buffer").get;
Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteOffset").get;
Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteLength").get;
var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
var codes = new Uint8Array(123).fill(255);
for (let i = 0; i < 64; i++) codes[alphabet.charCodeAt(i)] = i;
codes["=".charCodeAt(0)] = 0;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/Cookies.js
var TypeId$21 = "~effect/http/Cookies";
var CookieTypeId = "~effect/http/Cookies/Cookie";
var Proto$6 = {
	[TypeId$21]: TypeId$21,
	...BaseProto,
	toJSON() {
		return {
			_id: "effect/Cookies",
			cookies: this.cookies.map((cookie) => cookie.toJSON())
		};
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
var make$11 = (cookies) => {
	const self = Object.create(Proto$6);
	self.cookies = cookies;
	return self;
};
var fromIterable = (cookies) => setAllCookie(empty$4, cookies);
var fromSetCookie = (headers) => {
	const arrayHeaders = typeof headers === "string" ? [headers] : headers;
	const cookies = [];
	for (const header of arrayHeaders) {
		const cookie = parseSetCookie(header.trim());
		if (cookie) cookies.push(cookie);
	}
	return fromIterable(cookies);
};
var cookieDomain = (cookie) => cookie.options?.domain?.replace(/^\./, "").toLowerCase() || void 0;
function parseSetCookie(header) {
	const parts = header.split(";").map((_) => _.trim()).filter((_) => _ !== "");
	if (parts.length === 0) return;
	const firstEqual = parts[0].indexOf("=");
	if (firstEqual === -1) return;
	const name = parts[0].slice(0, firstEqual).replace(cookieWhitespaceRegExp, "");
	if (!cookieNameRegExp.test(name)) return;
	const valueEncoded = parts[0].slice(firstEqual + 1).replace(cookieWhitespaceRegExp, "");
	const value = tryDecodeURIComponent(valueEncoded);
	if (parts.length === 1) return Object.assign(Object.create(CookieProto), {
		name,
		value,
		valueEncoded
	});
	const options = {};
	for (let i = 1; i < parts.length; i++) {
		const part = parts[i];
		const equalIndex = part.indexOf("=");
		const key = equalIndex === -1 ? part : part.slice(0, equalIndex).trim();
		const value = equalIndex === -1 ? void 0 : part.slice(equalIndex + 1).trim();
		switch (key.toLowerCase()) {
			case "domain": {
				if (value === void 0) break;
				const domain = value.trim().replace(/^\./, "");
				if (domain) options.domain = domain;
				break;
			}
			case "expires": {
				if (value === void 0) break;
				const date = new Date(value);
				if (!isNaN(date.getTime())) options.expires = date;
				break;
			}
			case "max-age":
				if (value === void 0 || !maxAgeRegExp.test(value)) break;
				options.maxAge = seconds(parseInt(value, 10));
				break;
			case "path":
				if (value === void 0) break;
				if (value[0] === "/") options.path = value;
				break;
			case "priority":
				if (value === void 0) break;
				switch (value.toLowerCase()) {
					case "low":
						options.priority = "low";
						break;
					case "medium":
						options.priority = "medium";
						break;
					case "high": options.priority = "high";
				}
				break;
			case "httponly":
				options.httpOnly = true;
				break;
			case "secure":
				options.secure = true;
				break;
			case "partitioned":
				options.partitioned = true;
				break;
			case "samesite":
				if (value === void 0) break;
				switch (value.toLowerCase()) {
					case "lax":
						options.sameSite = "lax";
						break;
					case "strict":
						options.sameSite = "strict";
						break;
					case "none": options.sameSite = "none";
				}
		}
	}
	return Object.assign(Object.create(CookieProto), {
		name,
		value,
		valueEncoded,
		options: Object.keys(options).length > 0 ? options : void 0
	});
}
var empty$4 = make$11([]);
var cookieNameRegExp = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
var cookieWhitespaceRegExp = /^[\t ]+|[\t ]+$/g;
var maxAgeRegExp = /^-?[0-9]+$/;
var CookieProto = {
	[CookieTypeId]: CookieTypeId,
	...BaseProto,
	toJSON() {
		return {
			_id: "effect/Cookies/Cookie",
			name: this.name,
			value: this.value,
			options: this.options
		};
	}
};
var setAllCookie = dual(2, (self, cookies) => {
	const result = self.cookies.slice();
	for (const cookie of cookies) {
		const domain = cookieDomain(cookie);
		const path = cookie.options?.path;
		const index = result.findIndex((existing) => existing.name === cookie.name && existing.options?.path === path && cookieDomain(existing) === domain);
		if (index !== -1) result.splice(index, 1);
		result.push(cookie);
	}
	return make$11(result);
});
var tryDecodeURIComponent = (str) => {
	try {
		return decodeURIComponent(str);
	} catch (_) {
		return str;
	}
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/redacted.js
var redactedRegistry = new WeakMap();
var value$1 = (self) => {
	if (redactedRegistry.has(self)) return redactedRegistry.get(self);
	else throw new Error("Unable to get redacted value" + (self.label ? ` with label: "${self.label}"` : ""));
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Redacted.js
var TypeId$20 = "~effect/Redacted";
var isRedacted = (u) => hasProperty(u, TypeId$20);
var make$10 = (value, options) => {
	const self = Object.create(Proto$5);
	if (options?.label) self.label = options.label;
	redactedRegistry.set(self, value);
	return self;
};
var Proto$5 = {
	[TypeId$20]: { _A: (_) => _ },
	label: void 0,
	...PipeInspectableProto,
	toJSON() {
		return this.toString();
	},
	toString() {
		return `<redacted${isString$1(this.label) ? ":" + this.label : ""}>`;
	},
	[symbol$1]() {
		return hash(redactedRegistry.get(this));
	},
	[symbol](that) {
		return isRedacted(that) && equals$1(redactedRegistry.get(this), redactedRegistry.get(that));
	}
};
var value = value$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/Headers.js
var TypeId$19 = Symbol.for("~effect/http/Headers");
var Proto$4 = Object.defineProperties(Object.create(null), {
	[TypeId$19]: { value: TypeId$19 },
	[symbolRedactable]: { value(context) {
		return redact$1(this, get(context, CurrentRedactedNames$1));
	} },
	toJSON: { value() {
		return redact$2(this);
	} },
	[symbol]: { value(that) {
		return Equivalence$2(this, that);
	} },
	[symbol$1]: { value() {
		return structure(this);
	} },
	toString: { value: BaseProto.toString },
	[NodeInspectSymbol]: { value: BaseProto[NodeInspectSymbol] }
});
var make$9 = (input) => Object.assign(Object.create(Proto$4), input);
var Equivalence$2 = makeEquivalence$1(strictEqual());
var empty$3 = Object.create(Proto$4);
var fromInput$1 = (input) => {
	if (input === void 0) return empty$3;
	else if (Symbol.iterator in input) {
		const out = Object.create(Proto$4);
		for (const [k, v] of input) {
			const key = k.toLowerCase();
			out[key] = key in out ? `${out[key]}, ${v}` : v;
		}
		return out;
	}
	const out = Object.create(Proto$4);
	for (const [k, v] of Object.entries(input)) if (Array.isArray(v)) out[k.toLowerCase()] = v.join(", ");
	else if (v !== void 0) out[k.toLowerCase()] = v;
	return out;
};
var fromRecordUnsafe = (input) => Object.setPrototypeOf(input, Proto$4);
var set = dual(3, (self, key, value) => {
	const out = make$9(self);
	out[key.toLowerCase()] = value;
	return out;
});
var setAll$1 = dual(2, (self, headers) => make$9({
	...self,
	...fromInput$1(headers)
}));
var merge$1 = dual(2, (self, headers) => {
	const out = make$9(self);
	Object.assign(out, headers);
	return out;
});
var remove = dual(2, (self, key) => {
	const out = make$9(self);
	delete out[key.toLowerCase()];
	return out;
});
var redact$1 = dual(2, (self, key) => {
	const out = { ...self };
	const modify = (key) => {
		if (typeof key === "string") {
			const k = key.toLowerCase();
			if (k in self) out[k] = make$10(self[k]);
		} else for (const name in self) if (name.search(key) !== -1) out[name] = make$10(self[name]);
	};
	if (Array.isArray(key)) for (let i = 0; i < key.length; i++) modify(key[i]);
	else modify(key);
	return out;
});
var isRedactedName$1 = (name, patterns) => {
	for (let i = 0; i < patterns.length; i++) {
		const pattern = patterns[i];
		if (typeof pattern === "string" ? equalsIgnoreCase(pattern, name) : name.search(pattern) !== -1) return true;
	}
	return false;
};
var equalsIgnoreCase = (a, b) => {
	const length = Math.min(a.length, b.length);
	for (let i = 0; i < length; i++) {
		const x = a.charCodeAt(i);
		const y = b.charCodeAt(i);
		if (x !== y) {
			if ((x | y) > 127) return a.toLowerCase() === b.toLowerCase();
			const lower = x | 32;
			if (lower !== (y | 32) || lower < 97 || lower > 122) return false;
		}
	}
	return a.length === b.length;
};
var CurrentRedactedNames$1 = Reference("effect/Headers/CurrentRedactedNames", { defaultValue: () => [
	"authorization",
	"cookie",
	"set-cookie",
	"x-api-key"
] });
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/internal/urlParams.js
var unwrap = (value$6) => typeof value$6 === "string" ? value$6 : value(value$6);
var stripSearchAndHash = (url) => {
	const queryIndex = url.indexOf("?");
	const hashIndex = url.indexOf("#");
	if (queryIndex === -1) return hashIndex === -1 ? url : url.slice(0, hashIndex);
	if (hashIndex === -1) return url.slice(0, queryIndex);
	return url.slice(0, Math.min(queryIndex, hashIndex));
};
var bodyDecoder = new TextDecoder("utf-8", { ignoreBOM: true });
var fromBody = (bytes) => new URLSearchParams(bodyDecoder.decode(bytes).replace(/^\?/, "%3F"));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/UrlParams.js
var TypeId$18 = "~effect/http/UrlParams";
var isUrlParams = (u) => hasProperty(u, TypeId$18);
var Proto$3 = {
	...PipeInspectableProto,
	[TypeId$18]: TypeId$18,
	[Symbol.iterator]() {
		return this.params[Symbol.iterator]();
	},
	[symbolRedactable](context) {
		return {
			_id: "UrlParams",
			params: Object.fromEntries(redact(this, get(context, CurrentRedactedNames)))
		};
	},
	toJSON() {
		return redact$2(this);
	},
	[symbol](that) {
		return Equivalence$1(this, that);
	},
	[symbol$1]() {
		return array(this.params.flat());
	}
};
var make$8 = (params) => {
	const self = Object.create(Proto$3);
	self.params = params;
	return self;
};
var fromInput = (input) => {
	if (isUrlParams(input)) return input;
	const parsed = fromInputNested(input);
	const out = [];
	for (let i = 0; i < parsed.length; i++) if (Array.isArray(parsed[i][0])) {
		const [keys, value] = parsed[i];
		out.push([`${keys[0]}[${keys.slice(1).join("][")}]`, value]);
	} else out.push(parsed[i]);
	return make$8(out);
};
var fromInputNested = (input) => {
	const entries = typeof input[Symbol.iterator] === "function" ? fromIterable$1(input) : Object.entries(input);
	const out = [];
	for (const [key, value] of entries) if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) if (value[i] !== void 0) out.push([key, coerce(value[i])]);
	} else if (value !== null && typeof value === "object" && !isRedacted(value)) {
		const nested = fromInputNested(value);
		for (const [k, v] of nested) out.push([[key, ...typeof k === "string" ? [k] : k], v]);
	} else if (value !== void 0) out.push([key, coerce(value)]);
	return out;
};
var coerce = (value) => isRedacted(value) ? value : String(value);
var Equivalence$1 = make$21((a, b) => arrayEquivalence(a.params, b.params));
var arrayEquivalence = makeEquivalence(makeEquivalence$2([strictEqual(), asEquivalence()]));
var empty$2 = make$8([]);
var setAll = dual(2, (self, input) => {
	const params = fromInput(input).params.slice();
	const keys = new Set();
	for (let i = 0; i < params.length; i++) keys.add(params[i][0]);
	for (let i = 0; i < self.params.length; i++) {
		if (keys.has(self.params[i][0])) continue;
		params.push(self.params[i]);
	}
	return make$8(params);
});
var redact = dual(2, (self, key) => {
	const patterns = Array.isArray(key) ? key : [key];
	return self.params.map(([name, value]) => [name, typeof value === "string" && isRedactedName(name, patterns) ? make$10(value) : value]);
});
var isRedactedName = isRedactedName$1;
var redactUrl = (url, redactedNames = currentRedactedNames()) => {
	if (url.includes("@")) url = redactUserinfo(url);
	const queryStart = url.indexOf("?");
	if (queryStart === -1 || redactedNames.length === 0) return url;
	const hashStart = url.indexOf("#");
	if (hashStart !== -1 && hashStart < queryStart) return url;
	const queryEnd = hashStart === -1 ? url.length : hashStart;
	return url.slice(0, queryStart + 1) + redactQuery(url.slice(queryStart + 1, queryEnd), redactedNames) + url.slice(queryEnd);
};
var authorityStart = /^(?:(https?|ftp|wss?):[/\\]*|[a-z][a-z\d+.-]*:\/\/|[/\\]{2,})/i;
var specialAuthorityEnd = /[/\\?#]/;
var authorityEnd = /[/?#]/;
var redactUserinfo = (url) => {
	let normalized = "";
	const offsets = [];
	for (let i = 0; i < url.length; i++) {
		const code = url.charCodeAt(i);
		if (code === 9 || code === 10 || code === 13 || normalized === "" && code <= 32) continue;
		normalized += url[i];
		offsets.push(i);
	}
	const authority = authorityStart.exec(normalized);
	if (authority === null) return url;
	const start = authority[0].length;
	const special = authority[1] !== void 0 || !authority[0].includes(":");
	const rest = normalized.slice(start);
	const end = rest.search(special ? specialAuthorityEnd : authorityEnd);
	const userinfoEnd = (end === -1 ? rest : rest.slice(0, end)).lastIndexOf("@");
	return userinfoEnd === -1 ? url : url.slice(0, offsets[start]) + "REDACTED:REDACTED" + url.slice(offsets[start + userinfoEnd]);
};
var redactQuery = (query, redactedNames) => query.split("&").map((part) => {
	const index = part.indexOf("=");
	return index !== -1 && isRedactedName(decodeQueryKey(part.slice(0, index)), redactedNames) ? part.slice(0, index + 1) + "REDACTED" : part;
}).join("&");
var decodeQueryKey = (key) => {
	if (!key.includes("%") && !key.includes("+")) return key;
	try {
		return decodeURIComponent(key.replace(/\+/g, " "));
	} catch {
		return key;
	}
};
var currentRedactedNames = () => get(globalThis["~effect/Fiber/currentFiber"]?.context ?? empty$6(), CurrentRedactedNames);
var CurrentRedactedNames = Reference("effect/http/UrlParams/CurrentRedactedNames", { defaultValue: () => [
	"X-Amz-Signature",
	"X-Amz-Credential",
	"X-Amz-Security-Token",
	"AWSAccessKeyId",
	"Signature",
	"sig",
	"X-Goog-Signature"
] });
var SENTINELS_ANNOTATION_KEY = "~sentinels";
var CONSTRUCTOR_ANNOTATION_KEY = "~constructor";
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schema/parser.js
var missing = Symbol.for("effect/schema/parser/missing");
var succeed = succeed$2;
var missingExit = succeed(missing);
var sameExit = Object.assign(succeed(missing), { [missing]: true });
var isSameExit = (result) => result[missing] === true;
var toOption = (value) => value === missing ? none() : some(value);
var fromOptionExit = (option) => option._tag === "None" ? missingExit : succeed(option.value);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/SchemaIssue.js
var TypeId$17 = "~effect/SchemaIssue/Issue";
function isIssue(u) {
	return hasProperty(u, TypeId$17) && u[TypeId$17] === TypeId$17;
}
var IssueNodeImpl = class {
	[TypeId$17] = TypeId$17;
	constructor(input, options) {
		if (options?.reportInput === true && input !== missing) this.input = input;
	}
};
var Filter$1 = class extends IssueNodeImpl {
	_tag = "Filter";
	filter;
	issue;
	constructor(filter, issue, input, options) {
		super(input, options);
		this.filter = filter;
		this.issue = issue;
	}
};
var Encoding = class extends IssueNodeImpl {
	_tag = "Encoding";
	ast;
	issue;
	constructor(ast, issue, input, options) {
		super(input, options);
		this.ast = ast;
		this.issue = issue;
	}
};
var Pointer = class extends IssueNodeImpl {
	_tag = "Pointer";
	path;
	issue;
	constructor(path, issue) {
		super();
		this.path = path;
		this.issue = issue;
	}
};
var MissingKey = class extends IssueNodeImpl {
	_tag = "MissingKey";
	annotations;
	constructor(annotations) {
		super();
		this.annotations = annotations;
	}
};
var UnexpectedKey = class extends IssueNodeImpl {
	_tag = "UnexpectedKey";
	ast;
	constructor(ast, input, options) {
		super(input, options);
		this.ast = ast;
	}
};
var Composite = class extends IssueNodeImpl {
	_tag = "Composite";
	ast;
	issues;
	constructor(ast, issues, input, options) {
		super(input, options);
		this.ast = ast;
		this.issues = issues;
	}
};
var InvalidType = class extends IssueNodeImpl {
	_tag = "InvalidType";
	ast;
	constructor(ast, input, options) {
		super(input, options);
		this.ast = ast;
	}
};
var InvalidValue = class extends IssueNodeImpl {
	_tag = "InvalidValue";
	annotations;
	constructor(annotations, input, options) {
		super(input, options);
		this.annotations = annotations;
	}
};
var AnyOf = class extends IssueNodeImpl {
	_tag = "AnyOf";
	ast;
	issues;
	constructor(ast, issues, input, options) {
		super(input, options);
		this.ast = ast;
		this.issues = issues;
	}
};
var OneOf = class extends IssueNodeImpl {
	_tag = "OneOf";
	ast;
	successes;
	constructor(ast, successes, input, options) {
		super(input, options);
		this.ast = ast;
		this.successes = successes;
	}
};
function makeFilterIssue(entry, input, options) {
	if (isIssue(entry)) return entry;
	if (typeof entry === "string") return new InvalidValue({ message: entry }, input, options);
	const inner = typeof entry.issue === "string" ? new InvalidValue({ message: entry.issue }, input, options) : entry.issue;
	return new Pointer(entry.path, inner);
}
function makeSingle(out, input, options) {
	if (out === void 0) return;
	if (typeof out === "boolean") return out ? void 0 : new InvalidValue(void 0, input, options);
	return makeFilterIssue(out, input, options);
}
function normalizeFilterOutput(ast, out, input, options) {
	if (Array.isArray(out)) {
		if (!isReadonlyArrayNonEmpty(out)) return;
		return out.length === 1 ? makeFilterIssue(out[0], input, options) : new Composite(ast, map$3(out, (entry) => makeFilterIssue(entry, input, options)), input, options);
	}
	return makeSingle(out, input, options);
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schema/cause.js
function getSchemaIssue(cause) {
	let issue;
	for (const reason of cause.reasons) {
		if (!isFailReason(reason) || !isIssue(reason.error)) return;
		issue ??= reason.error;
	}
	return issue;
}
function getSchemaIssueOrThrow(cause, message) {
	const issue = getSchemaIssue(cause);
	if (issue === void 0) throw new Error(message, { cause });
	return issue;
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/SchemaGetter.js
var makeGetter = (fields) => Object.assign(Object.create(Prototype$1), fields);
var passthrough_$1 = makeGetter({ _tag: "Passthrough" });
function passthrough$1() {
	return passthrough_$1;
}
function transform$1(f) {
	return makeGetter({
		_tag: "Transform",
		transform: f
	});
}
function transformEffect$1(f) {
	return makeGetter({
		_tag: "TransformEffect",
		transform: f
	});
}
function Number$3() {
	return transform$1(globalThis.Number);
}
function parseJson(options) {
	return transformEffect$1((input, parseOptions) => try_({
		try: () => JSON.parse(input, options?.reviver),
		catch: () => new InvalidValue({ expected: "a valid JSON string" }, input, parseOptions)
	}));
}
function stringifyJson(options) {
	return transformEffect$1((input, parseOptions) => try_({
		try: () => {
			const output = JSON.stringify(input, options?.replacer, options?.space);
			if (output === void 0) throw new TypeError("Value cannot be represented as JSON");
			return output;
		},
		catch: () => new InvalidValue({ expected: "a JSON-serializable value" }, input, parseOptions)
	}));
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schema/content.js
var ContentTypeId = Symbol.for("~effect/Schema/content");
function setContent(operation, content) {
	Object.defineProperty(operation, ContentTypeId, { value: content });
	return operation;
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/SchemaTransformation.js
var Middleware = class extends Class$2 {
	_tag = "Middleware";
	decode;
	encode;
	constructor(decode, encode) {
		super();
		this.decode = decode;
		this.encode = encode;
	}
	flip() {
		return new Middleware(this.encode, this.decode);
	}
};
var TypeId$16 = "~effect/SchemaTransformation/Transformation";
var Transformation = class extends Class$2 {
	[TypeId$16] = TypeId$16;
	_tag = "Transformation";
	decode;
	encode;
	constructor(decode, encode) {
		super();
		this.decode = decode;
		this.encode = encode;
	}
	flip() {
		return new Transformation(this.encode, this.decode);
	}
};
function isTransformation(u) {
	return hasProperty(u, TypeId$16) && u[TypeId$16] === TypeId$16;
}
var makeTransformation = (options) => {
	if (isTransformation(options)) return options;
	return new Transformation(options.decode, options.encode);
};
var passthrough_ = new Transformation(passthrough$1(), passthrough$1());
function passthrough() {
	return passthrough_;
}
var numberFromString = new Transformation(Number$3(), transform$1((n) => Object.is(n, -0) ? "-0" : globalThis.String(n)));
function fromJsonString$1(options) {
	return new Transformation(parseJson(options ?? {}), setContent(stringifyJson(options), {
		mediaType: "application/json",
		preserveSchema: options?.reviver === void 0 && options?.replacer === void 0
	}));
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/SchemaAST.js
function makeGuard(tag) {
	return (ast) => ast._tag === tag;
}
var isDeclaration = makeGuard("Declaration");
var isNever = makeGuard("Never");
var isLiteral = makeGuard("Literal");
var isUniqueSymbol = makeGuard("UniqueSymbol");
var isArrays = makeGuard("Arrays");
var isObjects = makeGuard("Objects");
var isSuspend = makeGuard("Suspend");
var Link = class {
	to;
	transformation;
	constructor(to, transformation) {
		this.to = to;
		this.transformation = transformation;
	}
};
var defaultParseOptions = {};
var Context = class {
	isOptional;
	isMutable;
	constructorDefault;
	annotations;
	constructor(isOptional, isMutable, constructorDefault = void 0, annotations = void 0) {
		this.isOptional = isOptional;
		this.isMutable = isMutable;
		this.constructorDefault = constructorDefault;
		this.annotations = annotations;
	}
};
var TypeId$15 = "~effect/Schema";
var ASTNodeImpl = class {
	[TypeId$15] = TypeId$15;
	annotations;
	checks;
	encoding;
	context;
	constructor(annotations = void 0, checks = void 0, encoding = void 0, context = void 0) {
		this.annotations = annotations;
		this.checks = checks;
		this.encoding = encoding;
		this.context = context;
	}
	toString() {
		return `<${this._tag}>`;
	}
};
function flipChecks(ast) {
	return ast.checks === ast.encodingChecks ? ast : copy(ast, {
		checks: ast.encodingChecks,
		encodingChecks: ast.checks,
		encoding: void 0
	});
}
var Declaration = class extends ASTNodeImpl {
	_tag = "Declaration";
	typeParameters;
	run;
	encodingChecks;
	encodingRun;
	constructor(typeParameters, run, annotations, checks, encoding, context, encodingChecks, encodingRun) {
		super(annotations, checks, encoding, context);
		this.typeParameters = typeParameters;
		this.run = run;
		this.encodingChecks = encodingChecks;
		this.encodingRun = encodingRun;
	}
	getParser() {
		let run;
		return (input, options) => {
			if (input === missing) return missingExit;
			run ??= this.run(this.typeParameters);
			try {
				return run(input, this, options);
			} catch (error) {
				return die(error);
			}
		};
	}
	recur(recur) {
		const typeParameters = mapOrSame(this.typeParameters, recur);
		return typeParameters === this.typeParameters ? this : copy(this, {
			typeParameters,
			encoding: void 0
		});
	}
	flip(recur) {
		const out = flipChecks(this.recur(recur));
		return this.run === this.encodingRun ? out : copy(out, {
			run: this.encodingRun ?? this.run,
			encodingRun: this.run,
			encoding: void 0
		});
	}
	getExpected() {
		const expected = this.annotations?.expected;
		if (typeof expected === "string") return expected;
		return "<Declaration>";
	}
};
var Null$1 = class extends ASTNodeImpl {
	_tag = "Null";
	getParser() {
		return fromConst(this, null);
	}
	getExpected() {
		return "null";
	}
};
var null_ = new Null$1();
var Undefined$1 = class extends ASTNodeImpl {
	_tag = "Undefined";
	getParser() {
		return fromConst(this, void 0);
	}
	toCodecJson() {
		return replaceEncoding(this, [undefinedToNull]);
	}
	getExpected() {
		return "undefined";
	}
};
var undefinedToNull = new Link(null_, new Transformation(transform$1(() => void 0), transform$1(() => null)));
var undefined_ = new Undefined$1();
var Unknown$1 = class extends ASTNodeImpl {
	_tag = "Unknown";
	getParser() {
		return fromRefinement(this, isUnknown);
	}
	getExpected() {
		return "unknown";
	}
};
var unknown = new Unknown$1();
var Literal$1 = class extends ASTNodeImpl {
	_tag = "Literal";
	literal;
	constructor(literal, annotations, checks, encoding, context) {
		super(annotations, checks, encoding, context);
		if (typeof literal === "number" && !globalThis.Number.isFinite(literal)) throw new Error(`A numeric literal must be finite, got ${format$1(literal)}`);
		this.literal = literal;
	}
	getParser() {
		return fromConst(this, this.literal);
	}
	matchPart(s, _options) {
		return s === globalThis.String(this.literal) ? this.literal : void 0;
	}
	toCodecJson() {
		return typeof this.literal === "bigint" ? literalToString(this) : this;
	}
	toCodecStringTree() {
		return typeof this.literal === "string" ? this : literalToString(this);
	}
	getExpected() {
		return typeof this.literal === "string" ? JSON.stringify(this.literal) : globalThis.String(this.literal);
	}
};
function literalToString(ast) {
	const literalAsString = globalThis.String(ast.literal);
	return replaceEncoding(ast, [new Link(new Literal$1(literalAsString), new Transformation(transform$1(() => ast.literal), transform$1(() => literalAsString)))]);
}
var String$2 = class extends ASTNodeImpl {
	_tag = "String";
	getParser() {
		return fromRefinement(this, isString$1);
	}
	matchPart(s, options) {
		const checks = this.checks;
		return checks && !options.disableChecks && collectIssues(checks, s, void 0, this, options) ? void 0 : s;
	}
	getExpected() {
		return "string";
	}
};
var string = new String$2();
var Number$2 = class extends ASTNodeImpl {
	_tag = "Number";
	getParser() {
		return fromRefinement(this, isNumber);
	}
	matchKey(s, options) {
		return this._match(isStringNumberRegExp, s, options);
	}
	matchPart(s, options) {
		return this._match(isStringFiniteRegExp, s, options);
	}
	_match(regexp, s, options) {
		if (!regexp.test(s)) return void 0;
		const value = globalThis.Number(s);
		if (options.disableChecks || !this.checks) return value;
		return collectIssues(this.checks, value, void 0, this, options) ? void 0 : value;
	}
	toCodecJson() {
		if (this.checks && (hasCheck(this.checks, "effect/schema/isFinite") || hasCheck(this.checks, "effect/schema/isInt"))) return this;
		return replaceEncoding(this, [numberToJson]);
	}
	toCodecStringTree() {
		if (this.toCodecJson() === this) return replaceEncoding(this, [finiteToString]);
		return replaceEncoding(this, [numberToString]);
	}
	getExpected() {
		return "number";
	}
};
function hasCheck(checks, id) {
	return checks.some((check) => check.annotations?.representation?.id === id || check._tag === "FilterGroup" && hasCheck(check.checks, id));
}
var number = new Number$2();
var Boolean$2 = class extends ASTNodeImpl {
	_tag = "Boolean";
	getParser() {
		return fromRefinement(this, isBoolean);
	}
	getExpected() {
		return "boolean";
	}
};
var boolean = new Boolean$2();
var Arrays = class extends ASTNodeImpl {
	_tag = "Arrays";
	isMutable;
	elements;
	rest;
	encodingChecks;
	constructor(isMutable, elements, rest, annotations, checks, encoding, context, encodingChecks) {
		super(annotations, checks, encoding, context);
		this.isMutable = isMutable;
		this.elements = elements;
		this.rest = rest;
		this.encodingChecks = encodingChecks;
		let hasOptional = false;
		for (let i = 0; i < elements.length; i++) if (isOptional(elements[i])) hasOptional = true;
		else if (hasOptional) throw new Error("A required element cannot follow an optional element. ts(1257)");
		if (hasOptional && rest.length > 1) throw new Error("A required element cannot follow an optional element. ts(1257)");
		for (let i = 1; i < rest.length; i++) if (isOptional(rest[i])) throw new Error("An optional element cannot follow a rest element. ts(1266)");
	}
	getParser(compile, compileField = compile) {
		const ast = this;
		let elements;
		let rest;
		let itemRefinement;
		const elementLen = ast.elements.length;
		const tailLen = Math.max(0, ast.rest.length - 1);
		function getParser(tailThreshold, index) {
			if (index < elementLen) return elements[index];
			else if (index >= tailThreshold) return rest[index - tailThreshold + 1];
			return rest[0];
		}
		const finish = (state) => {
			const { input, len, options } = state;
			if (ast.rest.length === 0 && len > elementLen) for (let i = elementLen; i < len; i++) {
				const unexpected = new UnexpectedKey(ast, input[i], options);
				const failure = addIssue(state, ast, new Pointer([i], unexpected));
				if (failure) return failure;
			}
			if (state.issues) return fail$3(new Composite(ast, state.issues, input, options));
			return succeed(state.output);
		};
		const parse = (input, options) => {
			const len = input.length;
			const concurrency = options.concurrency === void 0 ? 1 : resolveConcurrency(options.concurrency);
			const output = [];
			const refinement = concurrency === 1 ? itemRefinement : void 0;
			let start = 0;
			let item;
			if (refinement !== void 0) {
				while (start < len && refinement(item = input[start])) output[start++] = item;
				if (start === len) return succeed(output);
			}
			const state = {
				ast,
				getParser,
				input,
				len,
				tailThreshold: Math.max(elementLen, len - tailLen),
				output,
				issues: void 0,
				options
			};
			if (refinement !== void 0) {
				const exit = rest[0].parser(item, options);
				const terminal = stepArray(state, item, exit, start++);
				if (terminal) return terminal;
			}
			const end = ast.rest.length === 0 ? elementLen : Math.max(len, elementLen + tailLen);
			const eff = concurrency === 1 ? parseArray(state, input, start, end) : parseArrayConcurrent(state, input, {
				concurrency,
				end
			});
			if (!eff) return finish(state);
			if (effectIsExit(eff)) return flatMapEager(eff, () => finish(state));
			let first = true;
			return suspend$2(() => {
				if (!first) return parse(input, options);
				first = false;
				return flatMap(eff, () => finish(state));
			});
		};
		return (input, options) => {
			if (input === missing) return missingExit;
			try {
				if (!Array.isArray(input)) return fail$3(new InvalidType(ast, input, options));
				if (!elements) {
					elements = ast.elements.map((ast) => ({
						ast,
						parser: compileField(ast)
					}));
					rest = ast.rest.map((ast) => ({
						ast,
						parser: compileField(ast)
					}));
					if (elementLen === 0 && rest.length === 1) itemRefinement = refinements.get(rest[0].parser);
				}
				return parse(input, options);
			} catch (error) {
				return die(error);
			}
		};
	}
	recur(recur) {
		const elements = mapOrSame(this.elements, recur);
		const rest = mapOrSame(this.rest, recur);
		return elements === this.elements && rest === this.rest ? this : new Arrays(this.isMutable, elements, rest, this.annotations, this.checks, void 0, this.context, this.encodingChecks);
	}
	flip(recur) {
		return flipChecks(this.recur(recur));
	}
	getExpected() {
		return "array";
	}
};
function stepArray(s, item, exit, i) {
	if (exit._tag === "Failure") return wrapPropertyKeyIssue(s, s.ast, i, exit);
	const value = isSameExit(exit) ? item : exit[args];
	if (value !== missing) s.output[i] = value;
	else {
		const p = s.getParser(s.tailThreshold, i);
		if (isOptional(p.ast)) return;
		return addIssue(s, s.ast, new Pointer([i], new MissingKey(p.ast.context?.annotations)));
	}
}
var parseArrayOptions = {
	onItem(s, item, i) {
		const value = i < s.len ? item : missing;
		return s.getParser(s.tailThreshold, i).parser(value, s.options);
	},
	step: stepArray
};
var parseArray = iterateEager()(parseArrayOptions);
var parseArrayConcurrent = iterateConcurrent()(parseArrayOptions);
var wrapPropertyKeyIssue = (s, ast, key, exit) => {
	if (exit.cause.reasons.length === 0) return exit;
	const issue = getSchemaIssue(exit.cause);
	if (issue === void 0) return failCause$2(map$1(exit.cause, (issue) => new Composite(ast, [new Pointer([key], issue)], s.input, s.options)));
	return addIssue(s, ast, new Pointer([key], issue));
};
var addIssue = (s, ast, issue) => {
	if (s.options.errors !== "all") return fail$4(new Composite(ast, [issue], s.input, s.options));
	if (s.issues) s.issues.push(issue);
	else s.issues = [issue];
};
var FINITE_PATTERN = "[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:[Ee][+-]?\\d+)?";
function getIndexSignatureKeys(input, parameter, options = defaultParseOptions) {
	let stringKeys;
	let symbolKeys;
	function go(parameter) {
		switch (parameter._tag) {
			case "String":
			case "TemplateLiteral": return (stringKeys ??= Object.keys(input)).filter((k) => parameter.matchPart(k, options) !== void 0);
			case "Number": return (stringKeys ??= Object.keys(input)).filter((k) => parameter.matchKey(k, options) !== void 0);
			case "Symbol": return (symbolKeys ??= Object.getOwnPropertySymbols(input)).filter((k) => Object.prototype.propertyIsEnumerable.call(input, k) && parameter.matchKey(k, options) !== void 0);
			case "Union": return [...new Set(parameter.types.flatMap(go))];
			default: return [];
		}
	}
	return go(parameterFromPropertyKey(toEncoded(parameter)));
}
var PropertySignature = class {
	name;
	type;
	constructor(name, type) {
		this.name = name;
		this.type = type;
	}
};
function isIndexSignatureParameterSide(ast) {
	switch (ast._tag) {
		case "String":
		case "Number":
		case "Symbol":
		case "TemplateLiteral": return true;
		case "Union": return ast.types.every(isIndexSignatureParameterSide);
		default: return false;
	}
}
function isIndexSignatureParameterEncodedSide(ast) {
	const encoded = getLastEncoding(ast);
	switch (encoded._tag) {
		case "String":
		case "Number":
		case "Symbol":
		case "TemplateLiteral": return true;
		case "Union": return encoded.types.every(isIndexSignatureParameterEncodedSide);
		default: return false;
	}
}
function isIndexSignatureParameter(ast) {
	return isIndexSignatureParameterSide(ast) && isIndexSignatureParameterEncodedSide(ast);
}
var IndexSignature = class {
	parameter;
	type;
	constructor(parameter, type) {
		if (!isIndexSignatureParameter(parameter)) throw new Error(`Invalid index signature parameter ${parameter._tag}`);
		this.parameter = parameter;
		this.type = type;
		if (isOptional(type) || type.encoding !== void 0 && isOptional(toEncoded(type))) throw new Error("Cannot use `Schema.optionalKey` or `Schema.optional` with index signatures. Index signatures already allow keys to be absent; use `Schema.UndefinedOr` to allow `undefined` values.");
	}
};
var Objects = class extends ASTNodeImpl {
	_tag = "Objects";
	propertySignatures;
	indexSignatures;
	encodingChecks;
	constructor(propertySignatures, indexSignatures, annotations, checks, encoding, context, encodingChecks) {
		super(annotations, checks, encoding, context);
		this.propertySignatures = propertySignatures;
		this.indexSignatures = indexSignatures;
		this.encodingChecks = encodingChecks;
	}
	getParser(compile, compileField = compile) {
		const ast = this;
		const hasProperties = ast.propertySignatures.length;
		const indexCount = ast.indexSignatures.length;
		if (!hasProperties && !indexCount) return fromRefinement(ast, isNotNullish);
		let properties;
		let indexes;
		const compileMembers = () => {
			if (!properties) {
				properties = ast.propertySignatures.map((ps) => ({
					parser: compileField(ps.type),
					name: ps.name,
					type: ps.type,
					ownOnly: requiresOwnProperty(ps.name)
				}));
				indexes = indexCount ? ast.indexSignatures.map((is) => ({
					is,
					parserKey: compile(parameterFromPropertyKey(is.parameter)),
					parserValue: compileField(is.type)
				})) : void 0;
			}
			return properties;
		};
		const makeFallback = () => {
			const expectedKeys = new Set(ast.propertySignatures.map((ps) => typeof ps.name === "number" ? globalThis.String(ps.name) : ps.name));
			const finishIndex = (s, key, k2, inputValue, exitValue) => {
				if (exitValue._tag === "Failure") return wrapPropertyKeyIssue(s, ast, key, exitValue) ?? void_$1;
				const value = isSameExit(exitValue) ? inputValue : exitValue[args];
				if (k2 !== missing && value !== missing) {
					if (hasProperties && (expectedKeys.has(key) || expectedKeys.has(typeof k2 === "number" ? globalThis.String(k2) : k2))) return void_$1;
					assignProperty(s.out, k2, value);
				}
				return void_$1;
			};
			const parseIndex = (s, key, index, exitKey) => {
				if (!exitKey) {
					const eff = index.parserKey(key, s.options);
					if (!effectIsExit(eff)) return flatMap(exit(eff), (exit) => parseIndex(s, key, index, exit));
					exitKey = eff;
				}
				if (exitKey._tag === "Failure") return wrapPropertyKeyIssue(s, ast, key, exitKey) ?? void_$1;
				const k2 = isSameExit(exitKey) ? key : exitKey[args];
				const inputValue = s.input[key];
				const result = index.parserValue(inputValue, s.options);
				return effectIsExit(result) ? finishIndex(s, key, k2, inputValue, result) : flatMap(exit(result), (exit) => finishIndex(s, key, k2, inputValue, exit));
			};
			const parseStringIndex = (s, key, index) => {
				const inputValue = s.input[key];
				const result = index.parserValue(inputValue, s.options);
				return effectIsExit(result) ? finishIndex(s, key, key, inputValue, result) : flatMap(exit(result), (exit) => finishIndex(s, key, key, inputValue, exit));
			};
			const parseIndexes = indexCount ? iterateConcurrent()({
				onItem: (s, [key, index]) => index.is.parameter === string ? parseStringIndex(s, key, index) : parseIndex(s, key, index),
				step: (_s, _item, exit) => exit._tag === "Failure" ? exit : void 0
			}) : void 0;
			return fnUntracedEager(function* (input, options) {
				if (input === missing) return missing;
				if (!(typeof input === "object" && input !== null && !Array.isArray(input))) return yield* fail$3(new InvalidType(ast, input, options));
				compileMembers();
				const record = input;
				const out = {};
				const state = {
					ast,
					input: record,
					out,
					issues: void 0,
					options
				};
				const onExcessPropertyError = options.onExcessProperty === "error";
				const concurrency = options.concurrency === void 0 ? 1 : resolveConcurrency(options.concurrency);
				const indexKeys = indexCount && onExcessPropertyError ? ast.indexSignatures.map((index) => getIndexSignatureKeys(record, index.parameter, options)) : void 0;
				if (onExcessPropertyError) {
					const coveredKeys = indexKeys ? new Set(expectedKeys) : expectedKeys;
					if (indexKeys) for (const keys of indexKeys) for (const key of keys) coveredKeys.add(key);
					const inputKeys = ownEnumerableKeys(record);
					for (let i = 0; i < inputKeys.length; i++) {
						const key = inputKeys[i];
						if (!coveredKeys.has(key)) {
							const unexpected = new UnexpectedKey(ast, record[key], options);
							const failure = addIssue(state, ast, new Pointer([key], unexpected));
							if (failure) return yield* failure;
						}
					}
				}
				if (hasProperties) {
					const eff = concurrency === 1 ? parseProperties(state, properties) : parsePropertiesConcurrent(state, properties, { concurrency });
					if (eff) yield* eff;
				}
				if (indexCount && concurrency === 1) for (let i = 0; i < indexCount; i++) {
					const index = indexes[i];
					const parse = index.is.parameter === string ? parseStringIndex : parseIndex;
					const keys = indexKeys?.[i] ?? (index.is.parameter === string ? Object.keys(record) : getIndexSignatureKeys(record, index.is.parameter, options));
					for (let j = 0; j < keys.length; j++) {
						const eff = parse(state, keys[j], index);
						if (!effectIsExit(eff)) yield* eff;
						else if (eff._tag === "Failure") return yield* eff;
					}
				}
				else if (parseIndexes) {
					const keyPairs = empty$5();
					for (let i = 0; i < indexCount; i++) {
						const index = indexes[i];
						const keys = indexKeys?.[i] ?? (index.is.parameter === string ? Object.keys(record) : getIndexSignatureKeys(record, index.is.parameter, options));
						for (let j = 0; j < keys.length; j++) keyPairs.push([keys[j], index]);
					}
					const eff = parseIndexes(state, keyPairs, { concurrency });
					if (eff) yield* eff;
				}
				if (state.issues) return yield* fail$3(new Composite(ast, state.issues, input, options));
				return out;
			});
		};
		if (indexCount) return makeFallback();
		let fallback;
		const resume = (snapshot, index, pending) => {
			const property = properties[index];
			return flatMap(exit(pending), (exit) => {
				const state = {
					...snapshot,
					out: { ...snapshot.out }
				};
				const terminal = stepProperty(state, property, exit);
				if (terminal) return terminal;
				const done = () => succeed(state.out);
				const eff = parseProperties(state, properties.slice(index + 1));
				return eff ? flatMapEager(eff, done) : done();
			});
		};
		return (input, options) => {
			if (input === missing) return missingExit;
			if (options.errors === "all" || options.onExcessProperty !== void 0 || options.concurrency !== void 0 && resolveConcurrency(options.concurrency) !== 1) return (fallback ??= makeFallback())(input, options);
			if (!(typeof input === "object" && input !== null && !Array.isArray(input))) return fail$3(new InvalidType(ast, input, options));
			const props = compileMembers();
			const record = input;
			const out = {};
			const state = {
				ast,
				input: record,
				out,
				issues: void 0,
				options
			};
			try {
				for (let index = 0; index < props.length; index++) {
					const property = props[index];
					const name = property.name;
					const hasKey = property.ownOnly ? Object.hasOwn(record, name) : name in record;
					const value = hasKey ? record[name] : missing;
					const exit = property.parser(value, options);
					if (!effectIsExit(exit)) return resume(state, index, exit);
					if (isSameExit(exit)) {
						if (hasKey) assignProperty(out, name, value);
						continue;
					}
					const terminal = stepProperty(state, property, exit);
					if (terminal) return terminal;
				}
			} catch (error) {
				return die(error);
			}
			return succeed(out);
		};
	}
	recur(recur, recurParameter = recur) {
		const props = mapOrSame(this.propertySignatures, (ps) => {
			const t = recur(ps.type);
			return t === ps.type ? ps : new PropertySignature(ps.name, t);
		});
		const indexes = mapOrSame(this.indexSignatures, (is) => {
			const p = recurParameter(is.parameter);
			const t = recur(is.type);
			return p === is.parameter && t === is.type ? is : new IndexSignature(p, t);
		});
		return props === this.propertySignatures && indexes === this.indexSignatures ? this : copy(this, {
			propertySignatures: props,
			indexSignatures: indexes,
			encoding: void 0
		});
	}
	flip(recur) {
		return flipChecks(this.recur(recur));
	}
	getExpected() {
		if (this.propertySignatures.length === 0 && this.indexSignatures.length === 0) return "object | array";
		return "object";
	}
};
function stepProperty(s, p, exit) {
	if (exit._tag === "Failure") return wrapPropertyKeyIssue(s, s.ast, p.name, exit);
	if (isSameExit(exit)) return;
	const value = exit[args];
	if (value !== missing) {
		assignProperty(s.out, p.name, value);
		return;
	}
	delete s.out[p.name];
	if (!isOptional(p.type)) return addIssue(s, s.ast, new Pointer([p.name], new MissingKey(p.type.context?.annotations)));
}
var parsePropertiesOptions = {
	onItem(s, p) {
		if (!(p.ownOnly ? Object.hasOwn(s.input, p.name) : p.name in s.input)) return p.parser(missing, s.options);
		const value = s.input[p.name];
		assignProperty(s.out, p.name, value);
		return p.parser(value, s.options);
	},
	step: stepProperty
};
var parseProperties = iterateEager()(parsePropertiesOptions);
var parsePropertiesConcurrent = iterateConcurrent()(parsePropertiesOptions);
function combineChecks(a, b) {
	if (!a) return b;
	if (!b) return a;
	return [...a, ...b];
}
function struct(fields, checks, annotations) {
	return new Objects(ownEnumerableKeys(fields).map((key) => {
		return new PropertySignature(key, fields[key].ast);
	}), [], annotations, checks);
}
function getAST(self) {
	return self.ast;
}
function union(members, options, checks) {
	return new Union$1(members.map(getAST), options, void 0, checks);
}
var toCandidate = memoizeIdempotent((ast) => {
	while (true) {
		if (isSuspend(ast)) return unknown;
		const encoding = ast.encoding;
		if (!encoding) return ast.recur?.(toCandidate, identity) ?? ast;
		if (encoding.some((link) => link.transformation._tag === "Middleware" && link.transformation.decode !== identity)) return unknown;
		ast = encoding[encoding.length - 1].to;
	}
});
function getCandidateTypes(ast) {
	switch (ast._tag) {
		case "Null": return ["null"];
		case "Undefined": return ["undefined"];
		case "String":
		case "TemplateLiteral": return ["string"];
		case "Number": return ["number"];
		case "Boolean": return ["boolean"];
		case "Symbol":
		case "UniqueSymbol": return ["symbol"];
		case "BigInt": return ["bigint"];
		case "Arrays": return ["array"];
		case "ObjectKeyword": return [
			"object",
			"array",
			"function"
		];
		case "Objects": return ast.propertySignatures.length || ast.indexSignatures.length ? ["object"] : [
			"string",
			"number",
			"boolean",
			"symbol",
			"bigint",
			"object",
			"array",
			"function"
		];
		case "Enum": return Array.from(new Set(ast.enums.map(([, v]) => typeof v)));
		case "Literal": return [typeof ast.literal];
		case "Union": return Array.from(new Set(ast.types.flatMap(getCandidateTypes)));
		default: return [
			"null",
			"undefined",
			"string",
			"number",
			"boolean",
			"symbol",
			"bigint",
			"object",
			"array",
			"function"
		];
	}
}
function collectSentinels(ast) {
	switch (ast._tag) {
		default: return [];
		case "Declaration": {
			const s = ast.annotations?.[SENTINELS_ANNOTATION_KEY];
			return Array.isArray(s) ? s : [];
		}
		case "Objects": return ast.propertySignatures.flatMap((ps) => {
			const type = ps.type;
			if (!isOptional(type)) {
				if (isLiteral(type)) return [{
					key: ps.name,
					literal: type.literal
				}];
				if (isUniqueSymbol(type)) return [{
					key: ps.name,
					literal: type.symbol
				}];
			}
			return [];
		});
		case "Arrays": return ast.elements.flatMap((e, i) => {
			if (!isOptional(e)) {
				if (isLiteral(e)) return [{
					key: i,
					literal: e.literal
				}];
				if (isUniqueSymbol(e)) return [{
					key: i,
					literal: e.symbol
				}];
			}
			return [];
		});
		case "Union": {
			if (ast.types.length === 0) return [];
			const members = ast.types.map((type) => collectSentinels(toCandidate(type)));
			return members[0].filter((s) => members.every((sentinels) => sentinels.some((o) => o.key === s.key && o.literal === s.literal)));
		}
		case "Suspend": return collectSentinels(ast.thunk());
	}
}
var candidateIndexCache = new WeakMap();
var emptyCandidates = Object.freeze([]);
var getRuntimeType = (input) => input === null ? "null" : Array.isArray(input) ? "array" : typeof input;
var objectPrototypeKeys = new Set(Reflect.ownKeys(Object.prototype)).add("__proto__");
var requiresOwnProperty = (key) => objectPrototypeKeys.has(typeof key === "number" ? globalThis.String(key) : key);
var hasPropertySignature = (input, key) => Object.hasOwn(input, key) || key in input && !requiresOwnProperty(key);
function getCandidateIndex(types) {
	let index = candidateIndexCache.get(types);
	if (index) return index;
	let bySentinel;
	let sentinelCandidateCount = 0;
	let otherwise;
	let literalCandidates;
	let onlyLiterals = true;
	const literalOf = [];
	for (let i = 0; i < types.length; i++) {
		const a = types[i];
		const encoded = toCandidate(a);
		if (isNever(encoded)) continue;
		if (isLiteral(encoded) || isUniqueSymbol(encoded)) {
			literalCandidates ??= new Map();
			const literal = isLiteral(encoded) ? encoded.literal : encoded.symbol;
			literalOf[i] = literal;
			let arr = literalCandidates.get(literal);
			if (!arr) literalCandidates.set(literal, arr = []);
			arr.push(i);
		} else onlyLiterals = false;
		const sentinels = collectSentinels(encoded);
		if (sentinels.length) {
			bySentinel ??= new Map();
			sentinelCandidateCount++;
			for (const { key, literal } of sentinels) {
				let entry = bySentinel.get(key);
				if (!entry) bySentinel.set(key, entry = [new Map(), new Set()]);
				entry[1].add(i);
				let indexes = entry[0].get(literal);
				if (!indexes) entry[0].set(literal, indexes = new Set());
				indexes.add(i);
			}
		} else {
			otherwise ??= {};
			const candidateTypes = getCandidateTypes(encoded);
			for (const t of candidateTypes) (otherwise[t] ??= []).push(i);
		}
	}
	const fallbacks = {};
	const getFallback = (type) => fallbacks[type] ??= Object.freeze(otherwise?.[type] ?? emptyCandidates);
	if (onlyLiterals && literalCandidates) {
		literalCandidates.forEach(Object.freeze);
		index = (input) => literalCandidates.get(input) ?? emptyCandidates;
	} else if (bySentinel?.size === 1 && !otherwise) {
		const [key, [byValue]] = bySentinel.entries().next().value;
		const candidates = new Map();
		for (const [literal, indexes] of byValue) candidates.set(literal, Object.freeze(Array.from(indexes)));
		const all = Object.freeze(types.map((_, i) => i));
		index = (input, isConstructor) => {
			if (isObjectKeyword(input)) {
				const value = hasPropertySignature(input, key) ? input[key] : void 0;
				if (value !== void 0) return candidates.get(value) ?? emptyCandidates;
				if (isConstructor) return all;
			}
			return emptyCandidates;
		};
	} else if (bySentinel) {
		let commonSentinel;
		for (const entry of bySentinel) if ((!commonSentinel || entry[1][0].size > commonSentinel[1][0].size) && entry[1][1].size === sentinelCandidateCount) commonSentinel = entry;
		index = (input, isConstructor) => {
			const runtimeType = getRuntimeType(input);
			if (!isObjectKeyword(input)) return getFallback(runtimeType);
			const selected = new Set(otherwise?.[runtimeType]);
			let directKey;
			if (commonSentinel) {
				const [key, [byValue]] = commonSentinel;
				const hasKey = hasPropertySignature(input, key);
				const value = hasKey ? input[key] : void 0;
				if (hasKey && (!isConstructor || value !== void 0)) {
					const match = byValue.get(value);
					if (!match) return getFallback(runtimeType);
					for (const i of match) selected.add(i);
					directKey = key;
				}
			}
			if (directKey === void 0) for (const [key, [byValue, all]] of bySentinel) {
				const hasKey = hasPropertySignature(input, key);
				const value = hasKey ? input[key] : void 0;
				if (hasKey && (!isConstructor || value !== void 0)) {
					const match = byValue.get(value);
					if (match) for (const i of match) selected.add(i);
				} else if (isConstructor) for (const i of all) selected.add(i);
			}
			for (const [key, [byValue, all]] of bySentinel) {
				if (key === directKey) continue;
				const hasKey = hasPropertySignature(input, key);
				const value = hasKey ? input[key] : void 0;
				if (hasKey && (!isConstructor || value !== void 0)) {
					const match = byValue.get(value);
					for (const i of selected) if (all.has(i) && !match?.has(i)) selected.delete(i);
				}
			}
			return Array.from(selected).sort((a, b) => a - b);
		};
	} else index = (input) => {
		const fallback = getFallback(getRuntimeType(input));
		return literalCandidates ? fallback.filter((i) => literalOf[i] === void 0 || literalOf[i] === input) : fallback;
	};
	candidateIndexCache.set(types, index);
	return index;
}
var Union$1 = class extends ASTNodeImpl {
	_tag = "Union";
	types;
	options;
	encodingChecks;
	constructor(types, options, annotations, checks, encoding, context, encodingChecks) {
		super(annotations, checks, encoding, context);
		this.types = types;
		this.options = options;
		this.encodingChecks = encodingChecks;
	}
	getParser(compile, compileField) {
		const ast = this;
		const isConstructor = compileField !== void 0;
		const parsers = [];
		const parser = (i) => parsers[i] ??= compile(ast.types[i]);
		let index;
		return (input, options) => {
			if (input === missing) return missingExit;
			const candidates = (index ??= getCandidateIndex(ast.types))(input, isConstructor);
			if (candidates.length === 0) return fail$3(new AnyOf(ast, [], input, options));
			if (candidates.length === 1) {
				const result = parser(candidates[0])(input, options);
				if (result._tag === "Success") return result;
				return effectIsExit(result) ? failSingleUnionCandidate(ast, result.cause, input, options) : catchSingleUnionCandidate(ast, result, input, options);
			}
			return parseUnionCandidates(ast, parser, candidates, input, options);
		};
	}
	recur(recur) {
		const types = mapOrSame(this.types, recur);
		return types === this.types ? this : copy(this, {
			types,
			encoding: void 0
		});
	}
	flip(recur) {
		return flipChecks(this.recur(recur));
	}
	matchPart(s, options) {
		for (const type of this.types) {
			const out = type.matchPart(s, options);
			if (out !== void 0) return out;
		}
	}
	getExpected(getExpected) {
		const expected = this.annotations?.expected;
		if (typeof expected === "string") return expected;
		if (this.types.length === 0) return "never";
		const types = this.types.map((type) => {
			const encoded = toEncoded(type);
			switch (encoded._tag) {
				case "Arrays": {
					const literals = encoded.elements.filter(isLiteral);
					if (literals.length > 0) return `${formatIsMutable(encoded.isMutable)}[ ${literals.map((e) => getExpected(e) + formatIsOptional(e.context?.isOptional)).join(", ")}, ... ]`;
					break;
				}
				case "Objects": {
					const literals = encoded.propertySignatures.filter((ps) => isLiteral(ps.type));
					if (literals.length > 0) return `{ ${literals.map((ps) => `${formatIsMutable(ps.type.context?.isMutable)}${formatPropertyKey(ps.name)}${formatIsOptional(ps.type.context?.isOptional)}: ${getExpected(ps.type)}`).join(", ")}, ... }`;
					break;
				}
			}
			return getExpected(encoded);
		});
		return Array.from(new Set(types)).join(" | ");
	}
};
function failSingleUnionCandidate(ast, cause, input, options) {
	const issue = getSchemaIssue(cause);
	if (!issue) return failCause$2(cause);
	return fail$4(new AnyOf(ast, [issue], input, options));
}
function catchSingleUnionCandidate(ast, result, input, options) {
	return catchCause(result, (cause) => failSingleUnionCandidate(ast, cause, input, options));
}
function parseUnionCandidates(ast, parser, candidates, input, options) {
	const state = {
		ast,
		parser,
		input,
		out: void 0,
		successes: ast.options?.mode === "oneOf" ? [] : void 0,
		issues: void 0,
		options
	};
	const eff = parseUnion(state, candidates);
	if (!eff) {
		if (state.out) return state.out;
		return fail$3(new AnyOf(ast, state.issues ?? [], input, options));
	}
	if (effectIsExit(eff)) return resumeUnion(eff, state);
	let first = true;
	return suspend$2(() => {
		if (!first) return parseUnionCandidates(ast, parser, candidates, input, options);
		first = false;
		return resumeUnion(eff, state);
	});
}
function resumeUnion(eff, state) {
	return flatMapEager(eff, (_) => {
		if (state.out) return isSameExit(state.out) ? succeed$1(state.input) : state.out;
		return fail$3(new AnyOf(state.ast, state.issues ?? [], state.input, state.options));
	});
}
var parseUnion = iterateEager()({
	onItem(s, i) {
		return s.parser(i)(s.input, s.options);
	},
	step(s, i, exit) {
		if (exit._tag === "Failure") {
			const issue = getSchemaIssue(exit.cause);
			if (issue === void 0) return exit;
			if (s.issues) s.issues.push(issue);
			else s.issues = [issue];
		} else {
			if (s.out && s.successes) {
				s.successes.push(s.ast.types[i]);
				return fail$4(new OneOf(s.ast, s.successes, s.input, s.options));
			}
			s.out = exit;
			if (s.successes) s.successes.push(s.ast.types[i]);
			else return void_$1;
		}
	}
});
var nonFiniteLiterals = new Union$1([
	new Literal$1("Infinity"),
	new Literal$1("-Infinity"),
	new Literal$1("NaN")
]);
function formatIsMutable(isMutable) {
	return isMutable ? "" : "readonly ";
}
function formatIsOptional(isOptional) {
	return isOptional ? "?" : "";
}
function memoizeThunk(thunk) {
	let ast;
	return () => ast ??= thunk();
}
var Filter = class extends Class$2 {
	_tag = "Filter";
	run;
	annotations;
	aborted;
	constructor(run, annotations = void 0, aborted = false) {
		super();
		this.run = run;
		this.annotations = annotations;
		this.aborted = aborted;
	}
	annotate(annotations) {
		return new Filter(this.run, {
			...this.annotations,
			...annotations
		}, this.aborted);
	}
	abort() {
		return new Filter(this.run, this.annotations, true);
	}
	and(other, annotations) {
		return new FilterGroup([this, other], annotations);
	}
};
var FilterGroup = class extends Class$2 {
	_tag = "FilterGroup";
	checks;
	annotations;
	constructor(checks, annotations = void 0) {
		super();
		this.checks = checks;
		this.annotations = annotations;
	}
	annotate(annotations) {
		return new FilterGroup(this.checks, {
			...this.annotations,
			...annotations
		});
	}
	and(other, annotations) {
		return new FilterGroup([this, other], annotations);
	}
};
function makeFilter$1(filter, annotations, aborted = false) {
	return new Filter((input, ast, options) => normalizeFilterOutput(ast, filter(input, ast, options), input, options), annotations, aborted);
}
function isFinite(annotations) {
	return makeFilter$1((n) => globalThis.Number.isFinite(n), {
		expected: "a finite number",
		representation: {
			id: "effect/schema/isFinite",
			payload: null
		},
		toJsonSchema: () => ({ type: "number" }),
		arbitraryConstraint: { number: "finite" },
		...annotations
	});
}
var numberToJson = new Link(new Union$1([appendChecks(number, [isFinite()]), nonFiniteLiterals]), new Transformation(Number$3(), transform$1((n) => globalThis.Number.isFinite(n) ? n : globalThis.String(n))));
function isPattern(regExp, annotations) {
	const copy = new globalThis.RegExp(regExp);
	const payload = {
		source: copy.source,
		flags: copy.flags
	};
	return makeFilter$1((s) => {
		copy.lastIndex = 0;
		return copy.test(s);
	}, {
		expected: `a string matching the RegExp ${payload.source}`,
		representation: {
			id: "effect/schema/isPattern",
			payload
		},
		toJsonSchema: () => [{}, true],
		arbitraryConstraint: { patterns: [payload] },
		...annotations
	});
}
var bodyOwners = new WeakMap();
function copy(ast, changes) {
	return Object.assign(Object.create(Object.getPrototypeOf(ast)), ast, changes);
}
function copyBody(ast, changes) {
	const out = copy(ast, changes);
	bodyOwners.set(out, getContextOwner(ast));
	return out;
}
function getContextOwner(ast) {
	const existing = bodyOwners.get(ast);
	if (existing !== void 0) return existing;
	if (ast.encoding === void 0) return ast;
	const owner = copy(ast, { encoding: void 0 });
	bodyOwners.set(ast, owner);
	return owner;
}
function replaceEncoding(ast, encoding) {
	return ast.encoding === encoding ? ast : copyBody(ast, { encoding });
}
function replaceContext(ast, context) {
	if (ast.context === context) return ast;
	const owner = getContextOwner(ast);
	if (owner.context === context && owner.encoding === ast.encoding) return owner;
	return copyBody(ast, { context });
}
function getLastEncoding(ast) {
	return ast.encoding ? getLastEncoding(ast.encoding[ast.encoding.length - 1].to) : ast;
}
function annotate(ast, annotations) {
	if (ast.checks) return replaceChecks(ast, mapLast(ast.checks, (check) => check.annotate(annotations)));
	return copy(ast, { annotations: {
		...ast.annotations,
		...annotations
	} });
}
function replaceChecks(ast, checks) {
	if (ast._tag === "Suspend" && checks) throw new Error("Cannot add checks to Suspend");
	if (ast.checks === checks) return ast;
	return copy(ast, { checks });
}
function appendChecks(ast, checks) {
	return replaceChecks(ast, combineChecks(ast.checks, checks));
}
function mapLink(link, f) {
	const to = f(link.to);
	return to === link.to ? link : new Link(to, link.transformation);
}
function mapLast(items, f) {
	const last = items[items.length - 1];
	const out = f(last);
	if (last === out) return items;
	const copy = [...items];
	copy[copy.length - 1] = out;
	return copy;
}
function updateLastLink(encoding, f) {
	return mapLast(encoding, (link) => mapLink(link, f));
}
function applyToLastLink(f) {
	return (ast) => ast.encoding ? replaceEncoding(ast, updateLastLink(ast.encoding, f)) : ast;
}
function applyToSelfOrLastLinkEncodingIdempotent(f, options) {
	function out(ast) {
		if (ast.encoding) {
			const last = ast.encoding[ast.encoding.length - 1];
			return options?.stopAt?.(last) ? ast : replaceEncoding(ast, updateLastLink(ast.encoding, out));
		}
		return f(ast);
	}
	return memoizeIdempotent(out);
}
function appendTransformation(from, transformation, to) {
	const link = new Link(from, transformation);
	return replaceEncoding(to, to.encoding ? [...to.encoding, link] : [link]);
}
function mapOrSame(as, f) {
	let out;
	for (let i = 0; i < as.length; i++) {
		const a = as[i];
		const fa = f(a);
		if (out) out[i] = fa;
		else if (fa !== a) {
			out = new Array(as.length);
			for (let j = 0; j < i; j++) out[j] = as[j];
			out[i] = fa;
		}
	}
	return out ?? as;
}
function updateContext(ast, optional = isOptional(ast), mutable = isMutable(ast), constructorDefault = ast.context?.constructorDefault, annotations = ast.context?.annotations) {
	return replaceContext(ast, new Context(optional, mutable, constructorDefault, annotations));
}
function setContextFlag(key) {
	const optional = key === "isOptional" ? true : void 0;
	const mutable = key === "isMutable" ? true : void 0;
	const set = memoizeIdempotent((ast) => last(ast.context?.[key] ? ast : updateContext(ast, optional, mutable)));
	const last = applyToLastLink(set);
	return set;
}
function annotateKey(ast, annotations) {
	return updateContext(ast, void 0, void 0, void 0, ast.context ? {
		...ast.context.annotations,
		...annotations
	} : annotations);
}
var optionalKey = setContextFlag("isOptional");
var optional$1 = memoize((ast) => optionalKey(new Union$1([ast, undefined_])));
function withConstructorDefault$1(ast, defaultValue) {
	return updateContext(ast, void 0, void 0, defaultValue);
}
function decodeTo$1(from, to, transformation) {
	return appendTransformation(from, transformation, to);
}
function parseParameter(ast) {
	const literals = [];
	const parameters = [];
	function addLiteral(literal) {
		if (!literals.includes(literal)) literals.push(literal);
	}
	function go(ast) {
		switch (ast._tag) {
			case "Literal":
				if (isPropertyKey(ast.literal)) addLiteral(ast.literal);
				return;
			case "UniqueSymbol":
				addLiteral(ast.symbol);
				return;
			case "Enum":
				for (const [, value] of ast.enums) addLiteral(value);
				return;
			case "Never": return;
			case "Union":
				for (let i = 0; i < ast.types.length; i++) go(ast.types[i]);
				return;
			default: parameters.push(ast);
		}
	}
	go(ast);
	return {
		literals,
		parameters
	};
}
function record(key, value) {
	const { literals, parameters: indexSignatures } = parseParameter(key);
	return new Objects(literals.map((literal) => new PropertySignature(literal, value)), indexSignatures.map((parameter) => new IndexSignature(parameter, value)));
}
function isOptional(ast) {
	return ast.context?.isOptional ?? false;
}
function isMutable(ast) {
	return ast.context?.isMutable ?? false;
}
function isStructuralCheck(check) {
	return check.annotations?.["~structural"] === true || check._tag === "FilterGroup" && check.checks.every(isStructuralCheck);
}
function extractStructuralChecks(checks) {
	function extract(check) {
		if (isStructuralCheck(check)) return [check];
		return check._tag === "FilterGroup" ? check.checks.flatMap(extract) : [];
	}
	const out = checks.flatMap(extract);
	return isArrayNonEmpty(out) ? out : void 0;
}
function everyNode(root, predicate, proven) {
	const nodes = new Set([root]);
	for (const ast of nodes) {
		if (proven?.has(ast)) continue;
		if (!predicate(ast)) return false;
		if (!isSuspend(ast) && "recur" in ast) ast.recur(visit);
	}
	if (proven) for (const ast of nodes) proven.add(ast);
	return true;
	function visit(child) {
		nodes.add(child);
		return child;
	}
}
var preservesShape = new WeakSet();
function projectChecks(ast, checks) {
	const structural = isArrays(ast) || isObjects(ast) || isDeclaration(ast) && ast.typeParameters.length > 0;
	if (structural && checks.every(isStructuralCheck) || everyNode(ast, (node) => !node.encoding && !isSuspend(node), preservesShape)) return checks;
	if (structural) return extractStructuralChecks(checks);
}
function hasDirectionalParser(ast) {
	return isDeclaration(ast) && ast.encodingRun !== void 0 && ast.encodingRun !== ast.run;
}
function canReuse(root, edge) {
	function same(ast) {
		if (isSuspend(ast)) return ast.thunk === edge;
		return !hasDirectionalParser(ast) && !("encodingChecks" in ast && ast.checks && projectChecks(ast, ast.checks) !== ast.checks);
	}
	return everyNode(root, same);
}
var types = new WeakMap();
var reversed = new WeakMap();
var encoded = new WeakSet();
var reprojected = new WeakSet();
var flippedFrom = new WeakMap();
var flippedThunks = new WeakMap();
var toType = (ast) => flippedFrom.has(ast) ? toFlippedType(ast) : stripEncoding(ast);
var toFlippedType = memoize((ast) => {
	const source = flippedFrom.get(ast);
	if (source && encoded.has(source)) return source;
	const out = stripEncoding(ast);
	if (source) encoded.add(out);
	return out;
});
function stripEncoding(ast) {
	const cached = types.get(ast);
	if (cached) return cached;
	const source = flippedFrom.get(ast);
	const wasProjected = source && types.get(source) === source;
	const out = source && reversed.get(source) || projectType(ast);
	if (wasProjected) reversed.set(source, out);
	types.set(ast, out);
	if (out !== ast) types.set(out, out);
	return out;
}
function projectOwner(ast, project) {
	const owner = getContextOwner(ast);
	if (owner !== ast) {
		const out = project(owner);
		return out === owner && !ast.encoding ? ast : replaceContext(out, ast.context);
	}
}
function projectType(ast) {
	const owned = projectOwner(ast, stripEncoding);
	if (owned) return owned;
	if (isSuspend(ast)) return flippedThunks.get(ast.thunk)?.project(ast) ?? ast.recur(stripEncoding);
	const type = "recur" in ast ? ast.recur(stripEncoding) : ast;
	if ("encodingChecks" in type && type.encodingChecks) return copy(type, {
		encodingChecks: void 0,
		checks: combineChecks(projectChecks(ast, type.encodingChecks), type.checks)
	});
	return type === ast && hasDirectionalParser(type) && flippedFrom.has(ast) ? copy(type, {}) : type;
}
var toEncoded = (ast) => toType(flip(ast));
function flipEncoding(ast, encoding) {
	let from = replaceEncoding(ast, void 0);
	const reversed = encoding.map((link) => {
		const out = new Link(flip(from), link.transformation.flip());
		from = link.to;
		return out;
	}).reverse();
	const to = flip(from);
	return replaceEncoding(to, to.encoding ? [...to.encoding, ...reversed] : reversed);
}
var flip = memoize((ast) => {
	const out = flipAST(ast);
	if (out !== ast) flippedFrom.set(out, ast);
	return out;
});
function flipAST(ast) {
	if (ast.encoding) return flipEncoding(ast, ast.encoding);
	const owned = projectOwner(ast, flip);
	if (owned) return owned;
	if (isSuspend(ast)) {
		const previous = flippedThunks.get(ast.thunk);
		if (previous) return copy(ast, { thunk: previous.source.thunk });
		const flipped = ast.recur(flip);
		flippedThunks.set(flipped.thunk, {
			source: ast,
			project(node) {
				const thunk = memoizeThunk(() => reverseBody(ast.thunk(), thunk));
				return copy(node, { thunk });
			}
		});
		return flipped;
	}
	return "flip" in ast ? ast.flip(flip) : ast;
}
function reverseBody(body, edge) {
	if (types.get(body) !== body) return stripEncoding(flip(body));
	const existing = reversed.get(body);
	if (existing) return existing;
	if (canReuse(body, edge)) {
		reversed.set(body, body);
		return body;
	}
	const out = stripEncoding(flip(body));
	if (reprojected.has(body) && !reversed.has(out)) reversed.set(out, body);
	reprojected.add(out);
	return out;
}
function fromConst(ast, value) {
	const succeed$6 = value === 0 ? sameExit : succeed(value);
	return (input, options) => {
		if (input === missing) return missingExit;
		if (input === value) return succeed$6;
		return fail$3(new InvalidType(ast, input, options));
	};
}
var refinements = new WeakMap();
function fromRefinement(ast, refinement) {
	const parser = (input, options) => {
		if (input === missing) return missingExit;
		if (refinement(input)) return sameExit;
		return fail$3(new InvalidType(ast, input, options));
	};
	refinements.set(parser, refinement);
	return parser;
}
var parameterFromPropertyKey = applyToSelfOrLastLinkEncodingIdempotent((ast) => {
	switch (ast._tag) {
		default: return ast;
		case "Number": return ast.toCodecStringTree();
		case "Union": return ast.recur(parameterFromPropertyKey);
	}
});
var isStringFiniteRegExp = new globalThis.RegExp(`^${FINITE_PATTERN}$`);
var isStringNumberRegExp = new globalThis.RegExp(`^(?:${FINITE_PATTERN}|Infinity|-Infinity|NaN)$`);
function isStringFinite(annotations) {
	return isPattern(isStringFiniteRegExp, {
		expected: "a string representing a finite number",
		representation: {
			id: "effect/schema/isStringFinite",
			payload: null
		},
		toJsonSchema: () => ({ pattern: isStringFiniteRegExp.source }),
		...annotations
	});
}
var finiteString = appendChecks(string, [isStringFinite()]);
var finiteToString = new Link(finiteString, numberFromString);
var numberToString = new Link(new Union$1([finiteString, nonFiniteLiterals]), numberFromString);
function collectIssues(checks, value, issues, ast, options) {
	for (let i = 0; i < checks.length; i++) {
		const check = checks[i];
		if (check._tag === "FilterGroup") {
			issues = collectIssues(check.checks, value, issues, ast, options);
			if (issues && (options.errors !== "all" || issues[issues.length - 1].filter.aborted)) return issues;
		} else {
			const issue = check.run(value, ast, options);
			if (issue) {
				const filter = new Filter$1(check, issue, value, options);
				if (issues) issues.push(filter);
				else issues = [filter];
				if (options.errors !== "all" || check.aborted) return issues;
			}
		}
	}
	return issues;
}
function getConstructorDescriptor(ast) {
	if (!isDeclaration(ast)) return void 0;
	const getDescriptor = ast.annotations?.[CONSTRUCTOR_ANNOTATION_KEY];
	return isFunction(getDescriptor) ? getDescriptor(ast.typeParameters) : void 0;
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schema/interpreter.js
var flatMapTransformation = (result, current, f) => isSameExit(result) ? f(current) : flatMapEager(result, f);
function compileTransformation(transformation) {
	const apply = compileTransformationUnsafe(transformation);
	return (result, current, options) => {
		try {
			return apply(result, current, options);
		} catch (error) {
			return die(error);
		}
	};
}
function compileTransformationUnsafe(transformation) {
	if (transformation._tag === "Middleware") return (result, current, options) => {
		return fromOptionalEffect(isSameExit(result) ? transformation.decode(succeed(toOption(current)), options) : transformation.decode(mapEager(result, toOption), options));
	};
	const getter = transformation.decode;
	switch (getter._tag) {
		case "Passthrough": return (result, current) => isSameExit(result) ? succeed(current) : result;
		case "Transform": {
			const transform = (value) => value === missing ? missingExit : succeed(getter.transform(value));
			return (result, current) => flatMapTransformation(result, current, transform);
		}
		case "TransformOptional": {
			const transform = (value) => fromOptionExit(getter.transform(toOption(value)));
			return (result, current) => flatMapTransformation(result, current, transform);
		}
		case "TransformEffect": return (result, current, options) => flatMapTransformation(result, current, (value) => value === missing ? missingExit : getter.transform(value, options));
		case "TransformOptionalEffect": return (result, current, options) => flatMapTransformation(result, current, (value) => fromOptionalEffect(getter.transform(toOption(value), options)));
	}
}
var fromOptionalEffect = (effect) => flatMapEager(effect, fromOptionExit);
var wrapEncoding = (ast, input, options, effect) => catchCause(effect, (cause) => failCauseSync(() => map$1(cause, (issue) => new Encoding(ast, issue, input, options))));
function makeConstructorParser(descriptor, compile) {
	const transform = compileTransformation(descriptor.link.transformation);
	let sourceParser;
	return (input, options) => {
		if (input === missing) return missingExit;
		if (descriptor.isConstructed(input)) return sameExit;
		const result = (sourceParser ??= compile(descriptor.link.to))(input, options);
		return transform(result, input, options);
	};
}
function withDefault(ast, parser) {
	const defaultValue = ast.context.constructorDefault;
	return (input, options) => {
		if (input !== missing && input !== void 0) return parser(input, options);
		const result = defaultValue;
		if (effectIsExit(result) && result._tag === "Success") {
			const local = parser(result[args], options);
			return isSameExit(local) ? result : local;
		}
		return flatMapEager(wrapEncoding(ast, input, options, result), (value) => {
			const local = parser(value, options);
			return isSameExit(local) ? succeed(value) : local;
		});
	};
}
function compileField(ast, compile) {
	const parser = compile(ast);
	return ast.context?.constructorDefault === void 0 ? parser : withDefault(ast, parser);
}
function compile(ast, compile, compileField, base, specialize) {
	if (ast._tag === "Declaration") for (const parameter of ast.typeParameters) compile(parameter);
	const descriptor = compileField ? getConstructorDescriptor(ast) : void 0;
	const parser = descriptor ? makeConstructorParser(descriptor, compile) : base ?? ast.getParser(compile, compileField);
	const checks = ast.checks;
	const links = ast.encoding;
	const transformations = links?.map((link) => compileTransformation(link.transformation));
	const encodingChecks = ast.encodingChecks;
	if (!links && !checks && !encodingChecks) return parser;
	let encodingParsers;
	const parseChecks = (input, options) => {
		let result = parser(input, options);
		try {
			if (encodingChecks && !options.disableChecks) {
				if (effectIsExit(result)) {
					if (result._tag === "Success") {
						const output = isSameExit(result) ? input : result[args];
						if (input !== missing && output !== missing) {
							const issues = collectIssues(encodingChecks, input, void 0, ast, options);
							if (issues) result = fail$3(new Composite(ast, issues, input, options));
						}
					}
				} else result = flatMap(result, (value) => {
					if (input !== missing && value !== missing) {
						const issues = collectIssues(encodingChecks, input, void 0, ast, options);
						if (issues) return fail$3(new Composite(ast, issues, input, options));
					}
					return succeed$1(value);
				});
			}
			if (checks && !options.disableChecks) {
				if (effectIsExit(result)) {
					if (result._tag === "Success") {
						const value = isSameExit(result) ? input : result[args];
						if (value === missing) return result;
						const issues = collectIssues(checks, value, void 0, ast, options);
						if (issues) result = fail$3(new Composite(ast, issues, value, options));
					}
				} else result = flatMap(result, (value) => {
					if (value !== missing) {
						const issues = collectIssues(checks, value, void 0, ast, options);
						if (issues) return fail$3(new Composite(ast, issues, value, options));
					}
					return succeed$1(value);
				});
			}
			return result;
		} catch (error) {
			return die(error);
		}
	};
	const parseLocal = specialize === void 0 ? parseChecks : specialize(parseChecks);
	if (!links) return parseLocal;
	return (input, options) => {
		const parsers = encodingParsers ??= links.map((link) => compile(link.to));
		let current = input;
		let result = parsers[parsers.length - 1](input, options);
		for (let i = links.length - 1; i >= 0; i--) {
			result = transformations[i](result, current, options);
			if (i !== 0) {
				const next = parsers[i - 1];
				if (result._tag === "Success") {
					current = result[args];
					result = next(current, options);
				} else result = flatMapEager(result, (value) => {
					const nextResult = next(value, options);
					return isSameExit(nextResult) ? succeed(value) : nextResult;
				});
			}
		}
		if (result._tag === "Success") {
			const value = result[args];
			const local = parseLocal(value, options);
			return isSameExit(local) ? result : local;
		}
		result = wrapEncoding(ast, input, options, result);
		return flatMapEager(result, (value) => {
			const local = parseLocal(value, options);
			return isSameExit(local) ? succeed(value) : local;
		});
	};
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schema/compilerRegistry.js
var invalid = Symbol();
var cache = new WeakMap();
var compilerAdaptersEnabled = false;
var decodeChild = (ast) => compilerAdaptersEnabled ? lazyParser(resolve, ast, "parser") : resolve(ast).parser;
var makeChild = (ast) => compilerAdaptersEnabled ? lazyParser(resolve, ast, "makeEffect") : resolve(ast).makeEffect;
var makeField = (ast) => compileField(ast, makeChild);
var InterpretedEntry = class {
	ast;
	constructor(ast) {
		this.ast = ast;
	}
	get decodeEffect() {
		return this.cachedDecodeEffect ??= compile(this.ast, decodeChild);
	}
	get parser() {
		return this.decodeEffect;
	}
	get makeEffect() {
		return this.cachedMakeEffect ??= compile(this.ast, makeChild, makeField);
	}
};
function lazyParser(resolve, ast, operation) {
	const entry = resolve(ast);
	if (entry.compiled === void 0 || Object.hasOwn(entry, operation)) return entry[operation];
	let parser;
	return (input, options) => (parser ??= entry[operation])(input, options);
}
function resolve(ast) {
	const cached = cache.get(ast);
	if (cached !== void 0) return cached;
	const entry = new InterpretedEntry(ast);
	cache.set(ast, entry);
	return entry;
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/SchemaParser.js
function makeEffect(schema) {
	const ast = schema.ast;
	let entry;
	return (input, options) => constructEffect(entry ??= resolve(toType(ast)), input, constructorParseOptions(options));
}
function makeOption(schema) {
	const parser = makeEffect(schema);
	return (input, options) => exitToOption(runSyncExit(parser(input, options)));
}
function make$7(schema) {
	return makeConstructorSync(toType(schema.ast));
}
function decodeUnknownEffect(schema, options) {
	return withParseOptions(run(schema.ast), options);
}
function decodeUnknownOption$1(schema, options) {
	return asOption(decodeUnknownEffect(schema, options));
}
function withParseOptions(parse, options) {
	return options === void 0 ? parse : (input, overrides) => parse(input, overrides ? {
		...options,
		...overrides
	} : options);
}
var getValue = (value) => {
	if (value === missing) return fail$3(new InvalidValue());
	return succeed$1(value);
};
function run(ast) {
	return runWithCompiler(normalCompiler, ast);
}
function parserResult(result, input) {
	if (isSameExit(result)) return succeed$1(input);
	if (!effectIsExit(result)) return flatMapEager(result, getValue);
	return result["~effect/Effect/args"] === missing ? getValue(missing) : result;
}
function runWithCompiler(compiler, ast) {
	let parser;
	return (input, options) => {
		return parserResult((parser ??= compiler(ast))(input, options ?? defaultParseOptions), input);
	};
}
function asExit(parser) {
	return (input, options) => runSyncExit(parser(input, options));
}
function asOption(parser) {
	const parserExit = asExit(parser);
	return (input, options) => {
		const exit = parserExit(input, options);
		if (isSuccess(exit)) return some(exit.value);
		getSchemaIssueOrThrow(exit.cause, "Option adapter can only return none for schema issues");
		return none();
	};
}
function exitToOption(exit) {
	if (isSuccess(exit)) return some(exit.value);
	getSchemaIssueOrThrow(exit.cause, "Option adapter can only return none for schema issues");
	return none();
}
function runSync(effect, message) {
	const exit = runSyncExit(effect);
	if (isSuccess(exit)) return exit.value;
	const issue = getSchemaIssueOrThrow(exit.cause, message);
	throw new Error("Schema validation failed", { cause: issue });
}
var constructorDefectMessage = "Constructor adapter can only throw schema issues";
function throwConstructorDefect(error) {
	throw new Error(constructorDefectMessage, { cause: die$1(error) });
}
function makeConstructorSync(ast) {
	let entry;
	return (input, options) => constructSync(entry ??= resolve(ast), input, options);
}
function constructorParseOptions(options) {
	return options?.disableChecks ? {
		...options.parseOptions,
		disableChecks: true
	} : options?.parseOptions ?? defaultParseOptions;
}
function constructEffect(entry, input, options) {
	return parserResult(entry.makeEffect(input, options), input);
}
function constructSync(entry, input, options) {
	const parseOptions = constructorParseOptions(options);
	const make = compilerAdaptersEnabled ? entry.make : void 0;
	if (make !== void 0 && input !== missing) {
		let output;
		try {
			output = make(input, parseOptions);
		} catch (error) {
			throwConstructorDefect(error);
		}
		if (output !== invalid && output !== missing) return output;
	}
	return runSync(constructEffect(entry, input, parseOptions), constructorDefectMessage);
}
function makeClassSync(ast, input, options, construct) {
	const entry = resolve(ast);
	const descriptor = getConstructorDescriptor(ast);
	if (descriptor === void 0 || entry.make !== void 0 || entry.compiledMakeEffect !== void 0) return constructSync(entry, input, options);
	if (descriptor.isConstructed(input)) return input;
	const fields = constructSync((entry.resolve ?? resolve)(descriptor.link.to), input, options);
	try {
		return construct(fields);
	} catch (error) {
		throwConstructorDefect(error);
	}
}
var normalCompiler = (ast) => resolve(ast).parser;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schema/make.js
var TypeId$14 = "~effect/Schema/Schema";
var RebuildOptions = Symbol();
var SchemaProto = {
	[TypeId$14]: TypeId$14,
	get make() {
		const value = make$7(this);
		Object.defineProperty(this, "make", {
			value,
			enumerable: true
		});
		return value;
	},
	get makeEffect() {
		const value = makeEffect(this);
		Object.defineProperty(this, "makeEffect", {
			value,
			enumerable: true
		});
		return value;
	},
	get makeOption() {
		const value = makeOption(this);
		Object.defineProperty(this, "makeOption", {
			value,
			enumerable: true
		});
		return value;
	},
	pipe() {
		return pipeArguments(this, arguments);
	},
	annotate(annotations) {
		return this.rebuild(annotate(this.ast, annotations));
	},
	annotateKey(annotations) {
		return this.rebuild(annotateKey(this.ast, annotations));
	},
	check(...checks) {
		return this.rebuild(appendChecks(this.ast, checks));
	},
	rebuild(ast) {
		return make$6(ast, this[RebuildOptions]);
	}
};
function make$6(ast, options) {
	function Schema() {}
	const self = Object.setPrototypeOf(Schema, SchemaProto);
	if (options && (Object.hasOwn(options, "name") || Object.hasOwn(options, "length") || Object.hasOwn(options, "__proto__"))) Object.defineProperties(self, Object.getOwnPropertyDescriptors({ ...options }));
	else Object.assign(self, options);
	self[RebuildOptions] = options;
	self.ast = ast;
	return self;
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Struct.js
var lambda = (f) => f;
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Schema.js
var TypeId$11 = TypeId$14;
var decodeUnknownOption = decodeUnknownOption$1;
var make$5 = make$6;
function isSchema(u) {
	return hasProperty(u, TypeId$11) && u[TypeId$11] === TypeId$11;
}
var optional = lambda((self) => {
	const schema = UndefinedOr(self);
	return make$5(optional$1(self.ast), { schema });
});
function Literal(literal) {
	const out = make$5(new Literal$1(literal), {
		literal,
		transform(to) {
			return out.pipe(decodeTo(Literal(to), {
				decode: transform$1(() => to),
				encode: transform$1(() => literal)
			}));
		}
	});
	return out;
}
var Unknown = make$5(unknown);
var Null = make$5(null_);
var Undefined = make$5(undefined_);
var String$1 = make$5(string);
var Number$1 = make$5(number);
var Boolean$1 = make$5(boolean);
function makeStruct(ast, fields) {
	return make$5(ast, {
		fields,
		mapFields(f, options) {
			const fields = f(this.fields);
			return makeStruct(struct(fields, options?.unsafePreserveChecks ? this.ast.checks : void 0), fields);
		}
	});
}
function Struct(fields) {
	return makeStruct(struct(fields, void 0), fields);
}
function Record(key, value) {
	return make$5(record(key.ast, value.ast), {
		key,
		value
	});
}
var ArraySchema = lambda((schema) => make$5(new Arrays(false, [], [schema.ast]), { value: schema }));
function makeUnion(ast, members) {
	return make$5(ast, {
		members,
		mapMembers(f, options) {
			const members = f(this.members);
			return makeUnion(union(members, this.ast.options, options?.unsafePreserveChecks ? this.ast.checks : void 0), members);
		}
	});
}
function Union(members, options) {
	return makeUnion(union(members, options, void 0), members);
}
function Literals(literals) {
	const members = literals.map(Literal);
	return make$5(union(members, void 0, void 0), {
		literals,
		members,
		mapMembers(f) {
			return Union(f(this.members));
		},
		pick(literals) {
			return Literals(literals);
		},
		transform(to) {
			return Union(members.map((member, index) => member.transform(to[index])));
		}
	});
}
var NullOr = lambda((self) => Union([self, Null]));
var UndefinedOr = lambda((self) => Union([self, Undefined]));
function decodeTo(to, transformation) {
	return (from) => {
		return make$5(decodeTo$1(from.ast, to.ast, transformation ? makeTransformation(transformation) : passthrough()), {
			from,
			to
		});
	};
}
function withConstructorDefault(defaultValue) {
	return (schema) => make$5(withConstructorDefault$1(schema.ast, defaultValue), { schema });
}
function tag(literal) {
	return Literal(literal).pipe(withConstructorDefault(succeed$1(literal)));
}
function TaggedStruct(value, fields) {
	return Struct({
		_tag: tag(value),
		...fields
	});
}
globalThis.RegExp;
globalThis.URL;
var JsonString = String$1.annotate({ expected: "a string that will be decoded as JSON" });
function fromJsonString(schema, options) {
	return JsonString.pipe(decodeTo(schema, fromJsonString$1(options)));
}
globalThis.File;
globalThis.URLSearchParams;
globalThis.Uint8Array;
var immerable = globalThis.Symbol.for("immer-draftable");
var payloadToken = {};
function makeClass(Inherited, identifier, struct$1, annotations, proto) {
	const getClassSchema = getClassSchemaFactory(struct$1, identifier, annotations);
	const ClassTypeId = getClassTypeId(identifier);
	const out = class extends Inherited {
		constructor(...[input, options]) {
			const payload = options?.["~payload"];
			const value = payload?.token === payloadToken ? payload.value : struct$1.make(input ?? {}, options);
			super(value, {
				...options,
				disableChecks: true,
				"~payload": {
					token: payloadToken,
					value
				}
			});
		}
		static [TypeId$11] = TypeId$11;
		get [ClassTypeId]() {
			return ClassTypeId;
		}
		static [immerable] = true;
		static identifier = identifier;
		static fields = struct$1.fields;
		static get ast() {
			return getClassSchema(this).ast;
		}
		static pipe() {
			return pipeArguments(this, arguments);
		}
		static rebuild(ast) {
			return getClassSchema(this).rebuild(ast);
		}
		static make(input, options) {
			return makeClassSync(toType(getClassSchema(this).ast), input ?? {}, options, (fields) => makeClassTrusted(this, fields));
		}
		static makeOption(input, options) {
			return makeOption(getClassSchema(this))(input ?? {}, options);
		}
		static makeEffect(input, options) {
			return getClassSchema(this).makeEffect(input ?? {}, options);
		}
		static annotate(annotations) {
			return this.rebuild(annotate(this.ast, annotations));
		}
		static annotateKey(annotations) {
			return this.rebuild(annotateKey(this.ast, annotations));
		}
		static check(...checks) {
			return this.rebuild(appendChecks(this.ast, checks));
		}
		static extend(identifier) {
			return (schema, annotations) => {
				const extension = isStruct(schema) ? schema : Struct(schema);
				const fields = {
					...struct$1.fields,
					...extension.fields
				};
				const ast = struct(fields, struct$1.ast.checks, { identifier });
				return makeClass(this, identifier, makeStruct(appendChecks(ast, extension.ast.checks), fields), annotations, proto);
			};
		}
		static mapFields(f, options) {
			return struct$1.mapFields(f, options);
		}
	};
	if (proto !== void 0) Object.assign(out.prototype, proto(identifier));
	return out;
}
function makeClassTrusted(self, fields) {
	return new self(fields, { "~payload": {
		token: payloadToken,
		value: fields
	} });
}
function getClassTransformation(self) {
	return new Transformation(transform$1((input) => makeClassTrusted(self, input)), passthrough$1());
}
function getClassTypeId(identifier) {
	return `~effect/Schema/Class/${identifier}`;
}
function getClassSchemaFactory(from, identifier, annotations) {
	let memo;
	return (self) => {
		if (memo !== void 0) return memo;
		const ClassTypeId = getClassTypeId(identifier);
		const isClassValue = (input) => input instanceof self || hasProperty(input, ClassTypeId);
		const transformation = getClassTransformation(self);
		return memo = decodeTo(make$5(new Declaration([from.ast], () => (input, ast, options) => {
			return isClassValue(input) ? succeed$1(input) : fail$3(new InvalidType(ast, input, options));
		}, {
			identifier,
			[CONSTRUCTOR_ANNOTATION_KEY]: ([from]) => ({
				isConstructed: isClassValue,
				link: new Link(from, transformation)
			}),
			toCodec: ([from]) => new Link(from.ast, transformation),
			toEquivalence: ([from]) => from,
			toFormatter: ([from]) => (t) => `${self.identifier}(${from(t)})`,
			[SENTINELS_ANNOTATION_KEY]: collectSentinels(from.ast),
			...annotations
		})), transformation)(from);
	};
}
function isStruct(schema) {
	return isSchema(schema);
}
var Error$1 = (identifier) => (schema, annotations) => {
	return makeClass(Error$3, identifier, isStruct(schema) ? schema : Struct(schema), annotations, (identifier) => ({ name: identifier }));
};
var TaggedError = (identifier) => {
	return (tagValue, schema, annotations) => {
		const struct = isStruct(schema) ? schema.mapFields((fields) => ({
			_tag: tag(tagValue),
			...fields
		}), { unsafePreserveChecks: true }) : TaggedStruct(tagValue, schema);
		return Error$1(identifier ?? tagValue)(struct, annotations);
	};
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Latch.js
var makeUnsafe = makeLatchUnsafe;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/MutableRef.js
var TypeId$10 = "~effect/MutableRef";
var MutableRefProto = {
	[TypeId$10]: TypeId$10,
	...PipeInspectableProto,
	toJSON() {
		return {
			_id: "MutableRef",
			current: toJson(this.current)
		};
	}
};
var make$4 = (value) => {
	const ref = Object.create(MutableRefProto);
	ref.current = value;
	return ref;
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Channel.js
var TypeId$9 = "~effect/Channel";
var isChannel = (u) => hasProperty(u, TypeId$9);
var ChannelProto = {
	[TypeId$9]: {
		_Env: identity,
		_InErr: identity,
		_InElem: identity,
		_OutErr: identity,
		_OutElem: identity
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
var fromTransform = (transform) => {
	const self = Object.create(ChannelProto);
	self.transform = (upstream, scope) => catchCause(transform(upstream, scope), (cause) => succeed$1(failCause$1(cause)));
	return self;
};
var transformPull = (self, f) => fromTransform((upstream, scope) => flatMap(toTransform(self)(upstream, scope), (pull) => f(pull, scope)));
var fromPull = (effect) => fromTransform((_, __) => effect);
var fromTransformBracket = (f) => fromTransform(fnUntraced(function* (upstream, scope) {
	const closableScope = forkUnsafe(scope);
	const onCause = (cause) => close(closableScope, doneExitFromCause(cause));
	return onError(yield* onError(f(upstream, scope, closableScope), onCause), onCause);
}));
var toTransform = (channel) => channel.transform;
var suspend$1 = (evaluate) => fromTransform((upstream, scope) => suspend$2(() => toTransform(evaluate())(upstream, scope)));
var fail$1 = (error) => fromPull(succeed$1(fail$3(error)));
var fromReadableStream$1 = (options) => fromTransform((_, scope) => readableStreamToPullUnsafe({
	scope,
	readable: options.evaluate(),
	onError: options.onError,
	releaseLockOnEnd: options.releaseLockOnEnd
}));
var readableStreamToPullUnsafe = (options) => {
	const reader = options.readable.getReader();
	const exit = options.exit ?? make$4(void 0);
	const pull = suspend$2(() => {
		if (exit.current) return exit.current;
		return matchCauseEffect(tryPromise({
			try: () => reader.read(),
			catch: options.onError
		}), {
			onFailure: (cause) => exit.current ?? failCause$1(cause),
			onSuccess: ({ done, value }) => {
				if (exit.current) return exit.current;
				return done ? done$1() : succeed$1(of(value));
			}
		});
	});
	return as(addFinalizer(options.scope, options.releaseLockOnEnd ? sync(() => reader.releaseLock()) : promise(() => reader.cancel().catch((error) => reader.closed.then(() => Promise.reject(error), constVoid))).pipe(ensuring$2(sync(() => reader.releaseLock())))), pull);
};
var merge = dual((args) => isChannel(args[0]) && isChannel(args[1]), (left, right, options) => fromTransformBracket(fnUntraced(function* (upstream, _scope, forkedScope) {
	const strategy = options?.haltStrategy ?? "both";
	const queue = yield* bounded(0);
	yield* addFinalizer(forkedScope, shutdown(queue));
	let done = 0;
	function onExit(side, cause) {
		done++;
		if (!isDoneCause(cause)) return failCause(queue, cause);
		switch (strategy) {
			case "both": return done === 2 ? failCause(queue, cause) : void_;
			case "left":
			case "right": return side === strategy ? failCause(queue, cause) : void_;
			case "either": return failCause(queue, cause);
		}
	}
	const runSide = (side, channel, scope) => toTransform(channel)(upstream, scope).pipe(flatMap((pull) => pull.pipe(flatMap((value) => offer(queue, value)), forever)), onError((cause) => onExitPrimitive(doneExitFromCause(cause), (exit) => close(scope, exit)).pipe(matchCauseEffect({
		onFailure: (cause) => onExit(side, cause),
		onSuccess: () => onExit(side, cause)
	}))), forkIn(forkedScope, { startImmediately: true }));
	yield* runSide("left", left, forkUnsafe(forkedScope));
	yield* runSide("right", right, forkUnsafe(forkedScope));
	return take(queue);
})));
var interruptWhen$1 = dual(2, (self, effect) => merge(self, fromPull(succeed$1(flatMap(effect, done$1))), { haltStrategy: "either" }));
var onExit = dual(2, (self, finalizer) => fromTransformBracket((upstream, scope, forkedScope) => addFinalizerExit(forkedScope, finalizer).pipe(andThen(toTransform(self)(upstream, scope)))));
var ensuring$1 = dual(2, (self, finalizer) => onExit(self, (_) => finalizer));
var runWith = (self, f, onHalt) => suspend$2(() => {
	const scope = makeUnsafe$3();
	return catchDone(flatMap(toTransform(self)(done$1(), scope), f), onHalt ? onHalt : succeed$1).pipe(onExit$1((exit) => close(scope, exit)));
});
var runForEach = dual(2, (self, f) => runWith(self, (pull) => forever(flatMap(pull, f), { disableYield: true })));
var mkUint8Array = (self) => map(runFold(self, () => ({
	bytes: 0,
	arrays: []
}), (acc, chunk) => {
	for (let i = 0; i < chunk.length; i++) {
		acc.bytes += chunk[i].length;
		acc.arrays.push(chunk[i]);
	}
	return acc;
}), ({ arrays, bytes }) => {
	const result = new Uint8Array(bytes);
	let offset = 0;
	for (let i = 0; i < arrays.length; i++) {
		const array = arrays[i];
		result.set(array, offset);
		offset += array.length;
	}
	return result;
});
var runFold = dual(3, (self, initial, f) => suspend$2(() => {
	let state = initial();
	return runWith(self, (pull) => whileLoop({
		while: constTrue,
		body: () => pull,
		step: (value) => {
			state = f(state, value);
		}
	}), () => succeed$1(state));
}));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/stream.js
var TypeId$8 = "~effect/Stream";
var streamVariance = {
	_R: identity,
	_E: identity,
	_A: identity
};
var Stream = function(channel) {
	this.channel = channel;
};
Stream.prototype = {
	[TypeId$8]: streamVariance,
	pipe() {
		return pipeArguments(this, arguments);
	}
};
var fromChannel$1 = (channel) => new Stream(channel);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Stream.js
var TypeId$7 = "~effect/Stream";
var isStream = (u) => hasProperty(u, TypeId$7);
var fromChannel = fromChannel$1;
var suspend = (stream) => {
	const suspended = fromChannel(suspend$1(() => stream().channel));
	suspendedStreams.set(suspended, stream);
	return suspended;
};
var suspendedStreams = new WeakMap();
var fail = (error) => fromChannel(fail$1(error));
var fromReadableStream = (options) => fromChannel(fromReadableStream$1(options));
var interruptWhen = dual(2, (self, effect) => fromChannel(interruptWhen$1(self.channel, effect)));
var ensuring = dual(2, (self, finalizer) => fromChannel(ensuring$1(self.channel, finalizer)));
var mkArrayBuffer = (self) => map(mkUint8Array(self.channel), (bytes) => bytes.buffer);
var toReadableStreamWith = dual((args) => isStream(args[0]), (self, context, options) => {
	let currentResolve = void 0;
	let fiber = void 0;
	let cancelled = false;
	const latch = makeUnsafe(false);
	const signal = options?.signal;
	const onAbort = () => fiber.interruptUnsafe();
	return new ReadableStream({
		start(controller) {
			fiber = runFork(provideContext(runForEach(transformPull(self.channel, (pull) => succeed$1(latch.whenOpen(pull))), (chunk) => sync(() => {
				latch.closeUnsafe();
				for (let i = 0; i < chunk.length; i++) controller.enqueue(chunk[i]);
				currentResolve();
				currentResolve = void 0;
			})), context));
			fiber.addObserver((exit) => {
				signal?.removeEventListener("abort", onAbort);
				if (cancelled) return;
				if (exit._tag === "Failure" && signal?.aborted !== true) controller.error(squash(exit.cause));
				else controller.close();
			});
			if (signal !== void 0 && fiber.pollUnsafe() === void 0) {
				if (signal.aborted) onAbort();
				else signal.addEventListener("abort", onAbort, { once: true });
			}
		},
		pull() {
			return new Promise((resolve) => {
				currentResolve = resolve;
				latch.openUnsafe();
			});
		},
		cancel() {
			if (!fiber) return;
			cancelled = true;
			return runPromise(asVoid(interrupt(fiber)));
		}
	}, options?.strategy);
});
var toReadableStreamEffect = dual((args) => isStream(args[0]), (self, options) => map(context(), (context) => toReadableStreamWith(self, context, options)));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/ManagedRuntime.js
var TypeId$6 = "~effect/ManagedRuntime";
var DisposingRuntimes = Reference("effect/ManagedRuntime/DisposingRuntimes", { defaultValue: () => new Set() });
var make$3 = (layer, options) => {
	const memoMap = options?.memoMap ?? makeMemoMapUnsafe();
	const scope = makeUnsafe$3("sequential");
	const layerScope = forkUnsafe(scope, "sequential");
	const fiberScope = forkUnsafe(scope, "parallel");
	const managedFibers = new WeakSet();
	const disposingFibers = new WeakSet();
	const defaultRunOptions = { onFiberStart(fiber) {
		managedFibers.add(fiber);
		if (disposingFibers.has(fiber)) return;
		runIn(fiber, fiberScope);
	} };
	const mergeRunOptions = (options) => options ? {
		...options,
		onFiberStart: options.onFiberStart ? (fiber) => {
			defaultRunOptions.onFiberStart(fiber);
			options.onFiberStart(fiber);
		} : defaultRunOptions.onFiberStart
	} : defaultRunOptions;
	let buildFiber;
	let disposed;
	const contextEffect = withFiber((fiber) => {
		if (!buildFiber) buildFiber = runFork(tap(buildWithMemoMap(layer, memoMap, layerScope), (context) => sync(() => {
			self.cachedContext = context;
		})), {
			scheduler: fiber.cache.scheduler,
			onFiberStart(fiber) {
				managedFibers.add(fiber);
				runIn(fiber, fiberScope);
			}
		});
		return flatten(await_(buildFiber));
	});
	const self = {
		[TypeId$6]: TypeId$6,
		memoMap,
		scope,
		contextEffect,
		cachedContext: void 0,
		context() {
			return self.cachedContext === void 0 ? runPromise(self.contextEffect) : Promise.resolve(self.cachedContext);
		},
		dispose() {
			return runPromise(self.disposeEffect);
		},
		[Symbol.asyncDispose]() {
			return self.dispose();
		},
		disposeEffect: withFiber((fiber) => {
			if (disposed !== void 0) {
				if (fiber.getRef(DisposingRuntimes).has(self)) return void_;
				for (let current = fiber; current; current = current._parent) if (managedFibers.has(current)) return void_;
				return _await(disposed);
			}
			fiberEnterUninterruptibleUnsafe(fiber);
			const done$3 = disposed = makeUnsafe$4();
			for (let current = fiber; current; current = current._parent) {
				disposingFibers.add(current);
				scopeRemoveFinalizerUnsafe(fiberScope, current);
			}
			self.contextEffect = die("ManagedRuntime disposed");
			self.cachedContext = void 0;
			return close(self.scope, void_$1).pipe(provideService(DisposingRuntimes, new Set(fiber.getRef(DisposingRuntimes)).add(self)), ensuring$2(done(done$3, void_$1)));
		}),
		runFork(effect, options) {
			return self.cachedContext === void 0 ? runFork(provide(self, effect), mergeRunOptions(options)) : runForkWith(self.cachedContext)(effect, mergeRunOptions(options));
		},
		runCallback(effect, options) {
			return self.cachedContext === void 0 ? runCallback(provide(self, effect), mergeRunOptions(options)) : runCallbackWith(self.cachedContext)(effect, mergeRunOptions(options));
		},
		runSyncExit(effect) {
			return self.cachedContext === void 0 ? runSyncExit(provide(self, effect)) : runSyncExitWith(self.cachedContext)(effect);
		},
		runSync(effect) {
			return self.cachedContext === void 0 ? runSync$1(provide(self, effect)) : runSyncWith(self.cachedContext)(effect);
		},
		runPromiseExit(effect, options) {
			return self.cachedContext === void 0 ? runPromiseExit(provide(self, effect), mergeRunOptions(options)) : runPromiseExitWith(self.cachedContext)(effect, mergeRunOptions(options));
		},
		runPromise(effect, options) {
			return self.cachedContext === void 0 ? runPromise(provide(self, effect), mergeRunOptions(options)) : runPromiseWith(self.cachedContext)(effect, mergeRunOptions(options));
		}
	};
	return self;
};
function provide(managed, effect) {
	return flatMap(managed.contextEffect, (context) => provideContext(effect, context));
}
decodeUnknownOption(fromJsonString(Record(String$1, Unknown)));
Literals([
	"1h",
	"3h",
	"tomorrow-9am",
	"next-monday",
	"indefinite"
]);
Literals([
	"active",
	"snoozed",
	"settled",
	"archived"
]);
Struct({
	id: String$1,
	conversationId: String$1,
	title: String$1,
	action: Literals([
		"settle",
		"unsettle",
		"snooze",
		"wake",
		"archive",
		"unarchive",
		"pin",
		"unpin",
		"delete"
	]),
	label: String$1,
	previousPinned: optional(Boolean$1),
	previousArchived: optional(Boolean$1),
	previousSettledAtMs: optional(NullOr(Number$1)),
	previousSnoozedUntilMs: optional(NullOr(Number$1)),
	createdAtMs: Number$1,
	expiresAtMs: Number$1
});
var ActivityLogDisplayMode = Literals([
	"show_all",
	"hide_successful",
	"hide_all",
	"zen"
]);
Literals([
	"status",
	"messages",
	"everything"
]);
var GlobalSearchHit = Struct({
	id: String$1,
	kind: Literals([
		"conversation",
		"project",
		"pull_request",
		"setting"
	]),
	title: String$1,
	subtitle: String$1,
	snippet: optional(String$1),
	matchTerm: optional(String$1),
	conversationId: optional(String$1),
	projectId: optional(String$1),
	prNumber: optional(Number$1),
	repoSlug: optional(String$1),
	settingSection: optional(String$1),
	archived: optional(Boolean$1),
	settled: optional(Boolean$1),
	snoozed: optional(Boolean$1),
	updatedAtMs: optional(Number$1),
	score: Number$1
});
Struct({
	query: String$1,
	phrases: ArraySchema(String$1),
	tokens: ArraySchema(String$1),
	hits: ArraySchema(GlobalSearchHit),
	counts: Struct({
		conversations: Number$1,
		projects: Number$1,
		pullRequests: Number$1,
		settings: Number$1
	})
});
Literals([
	"openagents.settings.get",
	"openagents.settings.set",
	"openagents.project.list",
	"openagents.project.create",
	"openagents.project.update",
	"openagents.project.archive",
	"openagents.team.list",
	"openagents.team.create",
	"openagents.team.invite",
	"openagents.team.switch",
	"openagents.environment.list",
	"openagents.environment.upsert",
	"openagents.environment.select",
	"openagents.connectors.start_oauth",
	"openagents.local_model.status",
	"openagents.local_model.download",
	"openagents.local_model.select",
	"openagents.local_model.sharing",
	...[
		"openagents.rsi_chat.onboard",
		"openagents.rsi_chat.start",
		"openagents.rsi_chat.pause",
		"openagents.rsi_chat.resume",
		"openagents.rsi_chat.set_cap",
		"openagents.rsi_chat.status"
	]
]);
var ChatApprovalsMode = Literals([
	"ask",
	"plan",
	"auto"
]);
Struct({
	approvals: ChatApprovalsMode,
	notifications: Struct({
		desktop: Boolean$1,
		sound: Boolean$1,
		push: Boolean$1
	}),
	voice: Struct({
		enabled: Boolean$1,
		autoSpeak: Boolean$1,
		dictationShortcut: optional(String$1)
	}),
	activityLogMode: ActivityLogDisplayMode,
	defaultModel: String$1,
	defaultHost: String$1,
	activeTeamId: NullOr(String$1),
	activeEnvironmentId: NullOr(String$1),
	updatedAtMs: Number$1
});
var ChatSettingChange = Struct({
	id: String$1,
	setting: String$1,
	key: String$1,
	previousValue: String$1,
	nextValue: String$1,
	previousRaw: optional(Unknown),
	undoable: optional(Boolean$1),
	undone: optional(Boolean$1)
});
var ChatActionCardPayload = Struct({
	id: String$1,
	kind: Literals([
		"oauth",
		"folder",
		"credits",
		"pair_device",
		"sign_in",
		"app_update",
		"custom"
	]),
	icon: optional(String$1),
	title: String$1,
	detail: optional(String$1),
	actionLabel: String$1,
	href: optional(String$1),
	external: optional(Boolean$1),
	actionId: optional(String$1),
	provider: optional(String$1),
	completed: optional(Boolean$1),
	completedLabel: optional(String$1)
});
Struct({ keys: optional(ArraySchema(String$1)) });
Struct({
	approvals: optional(ChatApprovalsMode),
	notifications: optional(Struct({
		desktop: optional(Boolean$1),
		sound: optional(Boolean$1),
		push: optional(Boolean$1)
	})),
	voice: optional(Struct({
		enabled: optional(Boolean$1),
		autoSpeak: optional(Boolean$1),
		dictationShortcut: optional(String$1)
	})),
	activityLogMode: optional(ActivityLogDisplayMode),
	defaultModel: optional(String$1),
	defaultHost: optional(String$1)
});
Struct({
	teamId: optional(String$1),
	includeArchived: optional(Boolean$1)
});
Struct({
	name: String$1,
	teamId: optional(NullOr(String$1)),
	description: optional(String$1),
	goal: optional(String$1),
	instructions: optional(String$1),
	githubRepo: optional(String$1),
	defaultModel: optional(String$1),
	defaultEnvironmentId: optional(String$1)
});
Struct({
	projectId: String$1,
	name: optional(String$1),
	description: optional(String$1),
	goal: optional(String$1),
	instructions: optional(String$1),
	githubRepo: optional(String$1),
	defaultModel: optional(NullOr(String$1)),
	defaultEnvironmentId: optional(NullOr(String$1))
});
Struct({
	projectId: String$1,
	archived: optional(Boolean$1)
});
Struct({});
Struct({
	name: String$1,
	description: optional(String$1)
});
Struct({
	teamId: String$1,
	email: String$1,
	role: optional(Literals([
		"owner",
		"admin",
		"member",
		"viewer"
	]))
});
Struct({ teamId: NullOr(String$1) });
Struct({ teamId: optional(NullOr(String$1)) });
Struct({
	id: optional(String$1),
	teamId: optional(NullOr(String$1)),
	name: String$1,
	description: optional(String$1),
	image: optional(String$1),
	repos: optional(ArraySchema(Struct({
		slug: optional(String$1),
		ref: optional(String$1),
		dir: optional(String$1),
		repo: optional(String$1),
		branch: optional(String$1)
	}))),
	setupCommand: optional(String$1),
	isDefault: optional(Boolean$1)
});
Struct({ environmentId: String$1 });
Struct({
	provider: String$1,
	accessMode: optional(Literals(["read_only", "read_write"])),
	accountHint: optional(String$1),
	returnTo: optional(String$1)
});
Struct({ hostId: optional(String$1) });
Struct({
	modelId: String$1,
	hostId: optional(String$1)
});
Struct({
	modelId: String$1,
	hostId: optional(String$1)
});
Struct({
	enabled: Boolean$1,
	hostId: optional(String$1),
	maxConcurrent: optional(Number$1)
});
Struct({
	slug: optional(String$1),
	title: optional(String$1),
	targetTitle: optional(String$1),
	goalStatement: optional(String$1),
	template: optional(String$1),
	benchmarkId: optional(String$1),
	repoSlug: optional(String$1),
	goldenTestCmd: optional(String$1),
	benchCmd: optional(String$1),
	scorerCmd: optional(String$1),
	direction: optional(Literals([
		"maximize",
		"minimize",
		"higher_is_better",
		"lower_is_better"
	])),
	unitLabel: optional(String$1),
	workloadCount: optional(Number$1),
	baselineScoreBps: optional(Number$1),
	calibrationUsdMicros: optional(Number$1),
	targetKind: optional(String$1),
	confidentialityTier: optional(String$1),
	monthlyCapUsdMicros: optional(Number$1),
	reserveFloorUsdMicros: optional(Number$1),
	conversationId: optional(String$1),
	projectId: optional(String$1)
});
Struct({
	loopId: String$1,
	monthlyCapUsdMicros: optional(Number$1),
	rrule: optional(String$1),
	conversationId: optional(String$1)
});
Struct({ loopId: String$1 });
Struct({
	loopId: String$1,
	conversationId: optional(String$1)
});
Struct({
	loopId: String$1,
	monthlyCapUsdMicros: Number$1,
	reserveFloorUsdMicros: optional(Number$1),
	autoResume: optional(Boolean$1)
});
Struct({ loopId: String$1 });
var SECRET_KEY_RE = /(?:^|_|-)(?:secret|token|password|passwd|apikey|api_key|private_key|client_secret|access_token|refresh_token|id_token|code_verifier|authorization|cookie|credential|mnemonic|seed|bearer)(?:$|_|-)|(?:access|refresh|id|auth|bearer|session)Token|(?:client|api|private|shared|webhook)Secret|(?:api|private|encryption|signing)Key|codeVerifier/i;
var SECRET_VALUE_PATTERNS = [
	/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
	/\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}/g,
	/\b(?:gho|ghp|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
	/\bxox[baprs]-[A-Za-z0-9-]{16,}/g,
	/\bya29\.[A-Za-z0-9._-]{20,}/g,
	/\bAIza[0-9A-Za-z_-]{30,}/g,
	/\b(?:eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g,
	/([?&](?:access_token|refresh_token|client_secret|code_verifier|api_key|token|secret)=)([^&\s]+)/gi
];
var redactChatControlText = (value) => {
	let out = value;
	for (const re of SECRET_VALUE_PATTERNS) {
		re.lastIndex = 0;
		if (re.source.startsWith("([?&]")) out = out.replace(re, "$1[REDACTED]");
		else out = out.replace(re, "[REDACTED]");
	}
	return out;
};
var redactChatControlSecrets = (value, depth = 0) => {
	if (depth > 12 || value === null || value === void 0) return value;
	if (typeof value === "string") return redactChatControlText(value);
	if (Array.isArray(value)) return value.map((item) => redactChatControlSecrets(item, depth + 1));
	if (typeof value === "object") {
		const out = {};
		for (const [k, v] of Object.entries(value)) {
			if (SECRET_KEY_RE.test(k)) continue;
			out[k] = redactChatControlSecrets(v, depth + 1);
		}
		return out;
	}
	return value;
};
decodeUnknownOption(ChatSettingChange);
decodeUnknownOption(ChatActionCardPayload);
// ../../packages/shared/src/rsi-service.ts
var RSI_SCORE_SCHEMA_ID = "openagents.rsi.score.v1";
var RSI_CALIBRATION_SCHEMA_ID = "openagents.rsi.calibration.v1";
var RSI_PROMOTION_RECEIPT_SCHEMA_ID = "openagents.rsi.promotion-receipt.v1";
var RsiTargetKind = Literals([
	"codebase",
	"coding_agent",
	"support_ops",
	"company_operator",
	"browser_workflow",
	"model_surgery",
	"custom"
]);
var RsiLeverKind = Literals([
	"L-A_prompt_context",
	"L-B_skill_tool_recipe",
	"L-C_repo_code_harness",
	"L-D_operator_policy",
	"L-E_exact_authority_core",
	"L-F_sovereign_lora"
]);
var RsiLoopStatus = Literals([
	"draft",
	"calibrating",
	"ready",
	"active",
	"conserving_85",
	"paused_user",
	"paused_cutoff",
	"frozen_overfit_audit",
	"archived"
]);
var RsiPromotionMode = Literals([
	"draft_pr_human_merge",
	"refinery_auto_merge",
	"artifact_auto_activate"
]);
var RsiConfidentialityTier = Literals([
	"standard_zdr",
	"hardened_os",
	"measured_bare_metal",
	"confidential_silicon",
	"local_enrolled_only"
]);
Literals([
	"cloud_managed",
	"hybrid_enrolled_host",
	"earn_offset"
]);
var RsiFailureCode = Literals([
	"F1_PREMISE_DRIFT",
	"F2_BLIND_MUTATION",
	"F3_EXACT_CALC_CFG",
	"F4_TOOL_GRAMMAR_TRUNC",
	"F5_EPOCH_MEMORY_LOSS",
	"F6_PREMATURE_FINISH",
	"F7_DEAD_END_THRASH",
	"F8_THINKING_TIMEOUT_BURN",
	"F9_DOMAIN_TOOLCHAIN_GAP",
	"F10_INFRA_ENV_FAULT"
]);
var RsiRungId = Literals([
	"rung_0_preflight",
	"rung_0_5_fast_screen",
	"rung_1_canary",
	"rung_2_dev_ablation",
	"rung_3_confirm_abba",
	"rung_4_vault_audit"
]);
var RsiCalibrationReasonCode = Literals([
	"ok",
	"invalid_cases_sha256",
	"invalid_scorer_sha256",
	"invalid_policy_sha256",
	"empty_dev_split",
	"empty_confirm_split",
	"null_probe_vacuous",
	"baseline_harness_errors",
	"confirm_boundary_unverified",
	"invalid_cv_bounds",
	"cv_exceeded"
]);
Literals([
	"continue",
	"abort_budget_cap",
	"abort_futility_sprt"
]);
Literals([
	"ok",
	"warn_high_gap",
	"freeze_overfit_audit"
]);
Literals([
	"reanchor_coord_cv.v1",
	"bounded_reflection.v1",
	"code_patch.v1",
	"classe.v1",
	"lora.v1"
]);
Literals([
	"ok",
	"dse_missing_compiled_artifact_id",
	"dse_missing_sealed_holdout",
	"dse_holdout_train_reuse",
	"dse_invalid_optimizer_kind",
	"dse_missing_dataset_rev",
	"dse_missing_cost_evidence",
	"dse_expected_loss_regressed"
]);
var RsiPromotionReasonCode = Literals([
	"promoted",
	"cutoff_tripped",
	"forbidden_path_touched",
	"contamination_detected",
	"scaffold_mismatch",
	"confirm_harness_errors",
	"golden_regressed",
	"no_verified_win",
	"memory_below_simple_search_floor",
	"authority_mutants_survived",
	"surgery_gates_failed",
	"refinery_review_incomplete",
	"dse_missing_compiled_artifact_id",
	"dse_missing_sealed_holdout",
	"dse_holdout_train_reuse",
	"dse_invalid_optimizer_kind",
	"dse_missing_dataset_rev",
	"dse_missing_cost_evidence",
	"dse_expected_loss_regressed"
]);
var RsiBenchmarkContract = Struct({
	benchmarkId: String$1,
	scaffoldId: String$1,
	direction: Literals(["maximize", "minimize"]),
	unitLabel: String$1,
	casesSha256: String$1,
	scorerSha256: String$1,
	policySha256: String$1,
	devCaseCount: Number$1,
	canaryCaseCount: Number$1,
	confirmCaseCount: Number$1,
	vaultCaseCount: Number$1,
	confirmTrialsPerCase: Number$1,
	maxRepeatabilityCvBps: Number$1,
	forbiddenPathGlobs: ArraySchema(String$1)
});
var RsiBudgetPolicy = Struct({
	systemTag: String$1,
	monthlyCapUsdMicros: Number$1,
	minAccountFloorUsdMicros: Number$1,
	maxExperimentUsdMicros: Number$1,
	maxConsecutiveFailures: Number$1
});
Struct({
	loopId: String$1,
	projectId: String$1,
	teamId: NullOr(String$1),
	ownerAccountId: String$1,
	slug: String$1,
	title: String$1,
	goalStatement: String$1,
	targetKind: RsiTargetKind,
	allowedLevers: ArraySchema(RsiLeverKind),
	promotionMode: RsiPromotionMode,
	confidentialityTier: RsiConfidentialityTier,
	benchmark: RsiBenchmarkContract,
	budget: RsiBudgetPolicy,
	baselineScoreBps: NullOr(Number$1),
	championScoreBps: NullOr(Number$1),
	championArtifactRef: NullOr(String$1),
	status: RsiLoopStatus,
	revision: Number$1,
	createdAtMs: Number$1,
	updatedAtMs: Number$1
});
var RsiScoreOutputV1Json = fromJsonString(Struct({
	schema: Literal(RSI_SCORE_SCHEMA_ID),
	passed: Boolean$1,
	score_bps: Number$1,
	golden_regressed: Boolean$1,
	harness_errors: Number$1,
	metrics: optional(Record(String$1, Number$1))
}));
var RsiCalibrationReceiptJson = fromJsonString(Struct({
	schema: Literal(RSI_CALIBRATION_SCHEMA_ID),
	receiptId: String$1,
	loopId: String$1,
	benchmarkId: String$1,
	casesSha256: String$1,
	scorerSha256: String$1,
	policySha256: String$1,
	devCaseCount: Number$1,
	canaryCaseCount: Number$1,
	confirmCaseCount: Number$1,
	vaultCaseCount: Number$1,
	nullProbeScoreBps: Number$1,
	nullProbeCaughtFailure: Boolean$1,
	baselineScoreBps: Number$1,
	baselineRepeatabilityCvBps: Number$1,
	maxRepeatabilityCvBps: Number$1,
	baselineHarnessErrors: Number$1,
	confirmProtected403Verified: Boolean$1,
	estimatedCycleUsdMicros: Number$1,
	admitted: Boolean$1,
	reason: RsiCalibrationReasonCode,
	calibratedAtMs: Number$1
}));
Struct({
	claimId: String$1,
	loopId: String$1,
	fencingEpoch: Number$1,
	lever: RsiLeverKind,
	failureCodeTargeted: NullOr(RsiFailureCode),
	hypothesisSummary: String$1,
	deadEndSignature: String$1,
	baseChampionRef: NullOr(String$1),
	maxExperimentUsdMicros: Number$1,
	claimedAtMs: Number$1
});
Struct({
	claimId: String$1,
	loopId: String$1,
	rung: RsiRungId,
	passed: Boolean$1,
	stopReason: Literals([
		"completed",
		"preflight_failed",
		"early_futility_bailout",
		"budget_cap_exceeded",
		"ablation_no_gain",
		"confirm_quarantined",
		"overfit_freeze"
	]),
	completedPairs: Number$1,
	rescuesN01: Number$1,
	regressionsN10: Number$1,
	candidateScoreBps: Number$1,
	championScoreBps: Number$1,
	deltaScoreBps: Number$1,
	pMcNemarOneSided: NullOr(Number$1),
	bootstrapLow95Bps: NullOr(Number$1),
	bootstrapHigh95Bps: NullOr(Number$1),
	efficiencyGainBps: Number$1,
	harnessErrors: Number$1,
	goldenRegressed: Boolean$1,
	spentUsdMicros: Number$1,
	evaluatedAtMs: Number$1
});
var RsiPromotionReceiptJson = fromJsonString(Struct({
	schema: Literal(RSI_PROMOTION_RECEIPT_SCHEMA_ID),
	promotionId: String$1,
	loopId: String$1,
	claimId: String$1,
	lever: RsiLeverKind,
	promotionMode: RsiPromotionMode,
	admitted: Boolean$1,
	reason: RsiPromotionReasonCode,
	previousScoreBps: Number$1,
	newChampionScoreBps: Number$1,
	confirmDeltaBps: Number$1,
	devDeltaBps: Number$1,
	generalizationGapBps: Number$1,
	rescuesN01: Number$1,
	regressionsN10: Number$1,
	pMcNemarOneSided: Number$1,
	bootstrapLow95Bps: Number$1,
	bootstrapHigh95Bps: Number$1,
	efficiencyGainBps: Number$1,
	spentUsdMicros: Number$1,
	costPerBasisPointMicros: NullOr(Number$1),
	promotedArtifactRef: NullOr(String$1),
	createdAtMs: Number$1
}));
var RsiLoopErrorCode = Literals([
	"loop_not_found",
	"calibration_failed",
	"holdout_boundary_violated",
	"duplicate_dead_end_signature",
	"forbidden_path_modified",
	"cutoff_tripped",
	"promotion_gate_rejected",
	"cas_revision_conflict",
	"invalid_wire_payload"
]);
TaggedError()("RsiLoopError", {
	code: RsiLoopErrorCode,
	status: Number$1,
	message: String$1
});
decodeUnknownOption(RsiScoreOutputV1Json);
decodeUnknownOption(RsiCalibrationReceiptJson);
decodeUnknownOption(RsiPromotionReceiptJson);
// src/standalone/oa-pro-rsi.ts
var TEMPLATE_SHORTHAND_MAP = {
	t1: "T1_repo_performance",
	t2: "T2_pr_replay_harbor",
	t3: "T3_support_ops",
	t4: "T4_company_operator",
	t5: "T5_browser_workflow",
	t6: "T6_custom_scorer"
};
var normalizeRsiTemplateArg = (raw) => {
	const clean = (raw ?? "").trim();
	return clean.length > 0 ? TEMPLATE_SHORTHAND_MAP[clean.toLowerCase()] ?? clean : void 0;
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/HttpBody.js
var TypeId$5 = "~effect/http/HttpBody";
var Proto$2 = class {
	[TypeId$5];
	constructor() {
		this[TypeId$5] = TypeId$5;
	}
	[NodeInspectSymbol]() {
		return this.toJSON();
	}
	toString() {
		return format$1(this, { ignoreToString: true });
	}
};
var Empty = class extends Proto$2 {
	_tag = "Empty";
	toJSON() {
		return {
			_id: "effect/HttpBody",
			_tag: "Empty"
		};
	}
};
var empty$1 = new Empty();
var Uint8Array$1 = class extends Proto$2 {
	_tag = "Uint8Array";
	contentType;
	contentLength;
	text;
	_body;
	constructor(body, contentType, contentLength, text) {
		super();
		this._body = body;
		this.text = text;
		this.contentType = contentType;
		this.contentLength = contentLength;
	}
	get body() {
		return this._body ??= encodeText(this.text);
	}
	toJSON() {
		return {
			_id: "effect/HttpBody",
			_tag: "Uint8Array",
			body: this.contentType.startsWith("text/") || this.contentType.endsWith("json") ? new TextDecoder().decode(this.body) : `Uint8Array(${this.body.length})`,
			contentType: this.contentType,
			contentLength: this.contentLength
		};
	}
};
var encoder = new TextEncoder();
var buffer = globalThis.Buffer;
var encodeText = buffer !== void 0 ? (body) => buffer.from(body, "utf8") : (body) => encoder.encode(body);
var text = (body, contentType) => {
	if (typeof body !== "string") body = body === void 0 ? "" : String(body);
	if (buffer !== void 0) return new Uint8Array$1(void 0, contentType ?? "text/plain", buffer.byteLength(body, "utf8"), body);
	const bytes = encoder.encode(body);
	return new Uint8Array$1(bytes, contentType ?? "text/plain", bytes.length, body);
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/internal/clientPath.js
var CurrentClientPath = Reference("effect/http/internal/clientPath/CurrentClientPath", { defaultValue: () => void 0 });
var currentClientPath = () => get(globalThis["~effect/Fiber/currentFiber"]?.context ?? empty$6(), CurrentClientPath);
var redactClientPath = (url, path) => {
	if (path.redacted === void 0) return url;
	const head = stripSearchAndHash(url);
	const origin = /^[a-z][a-z\d+.-]*:\/\/[^/]*/i.exec(head)?.[0] ?? "";
	const pathname = head.slice(origin.length);
	if (pathname === path.redacted) return url;
	const tail = url.slice(head.length);
	return origin + (pathname === path.sent ? path.redacted : "/REDACTED") + tail;
};
var urlTemplate = (url, path) => path?.template !== void 0 && stripSearchAndHash(url).endsWith(path.path) ? path.template : void 0;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/HttpClientError.js
var TypeId$4 = "~effect/http/HttpClientError";
var isHttpClientError = (u) => hasProperty(u, TypeId$4);
var HttpClientError = class extends TaggedError$1("HttpClientError") {
	constructor(props) {
		if ("cause" in props.reason) super({
			...props,
			cause: props.reason.cause
		});
		else super(props);
	}
	[TypeId$4] = TypeId$4;
	get request() {
		return this.reason.request;
	}
	get response() {
		return "response" in this.reason ? this.reason.response : void 0;
	}
	get message() {
		return this.reason.message;
	}
	toJSON() {
		const json = super.toJSON();
		if (this.reason._tag === "InvalidUrlError") delete json.cause;
		return json;
	}
};
var formatReason = (tag) => tag.endsWith("Error") ? tag.slice(0, -5) : tag;
var formatMessage = (reason, description, info) => description ? `${reason}: ${description} (${info})` : `${reason} error (${info})`;
var responseRedactedNames = new WeakMap();
var responseRedactedPaths = new WeakMap();
var redactedUrls = new WeakMap();
var addRedactedNames = (reason, names, paths) => {
	let url = redactedUrls.get(reason);
	if (url === void 0) return;
	if (names !== void 0) url = redactUrl(url, names);
	for (const path of paths ?? []) url = redactClientPath(url, path);
	redactedUrls.set(reason, url);
};
var addResponseRedactedNames = (response, names, path) => {
	const existing = responseRedactedNames.get(response);
	responseRedactedNames.set(response, existing === void 0 ? names : [...existing, ...names]);
	if (path?.redacted !== void 0) responseRedactedPaths.set(response, [...responseRedactedPaths.get(response) ?? [], path]);
};
var addFailureRedactedNames = (cause, names, path) => {
	for (const reason of cause.reasons) if (isFailReason(reason) && isHttpClientError(reason.error)) addRedactedNames(reason.error.reason, names, path && [path]);
};
var ReasonError = (tag) => {
	class Base extends TaggedError$1(tag) {
		constructor(props) {
			super(props);
			const url = redactUrl(props.request.url);
			const path = currentClientPath();
			redactedUrls.set(this, path === void 0 ? url : redactClientPath(url, path));
			if (props.response !== void 0) addRedactedNames(this, responseRedactedNames.get(props.response), responseRedactedPaths.get(props.response));
		}
	}
	return Base;
};
var redactedUrl = (reason) => redactUrl(redactedUrls.get(reason) ?? reason.request.url);
var formatMethodAndUrl = (reason) => `${reason.request.method} ${redactedUrl(reason)}`;
var reasonToJSON = (reason, json) => ({
	...json,
	request: {
		_id: "HttpClientRequest",
		method: reason.request.method,
		url: redactedUrl(reason)
	},
	..."response" in reason ? { response: {
		_id: "HttpClientResponse",
		status: reason.response.status
	} } : void 0
});
var TransportError = class extends ReasonError("TransportError") {
	get methodAndUrl() {
		return formatMethodAndUrl(this);
	}
	get message() {
		return formatMessage(formatReason(this._tag), this.description, this.methodAndUrl);
	}
	toJSON() {
		return reasonToJSON(this, super.toJSON());
	}
};
var EncodeError = class extends ReasonError("EncodeError") {
	get methodAndUrl() {
		return formatMethodAndUrl(this);
	}
	get message() {
		return formatMessage(formatReason(this._tag), this.description, this.methodAndUrl);
	}
	toJSON() {
		return reasonToJSON(this, super.toJSON());
	}
};
var InvalidUrlError = class extends ReasonError("InvalidUrlError") {
	get methodAndUrl() {
		return formatMethodAndUrl(this);
	}
	get message() {
		return formatMessage(formatReason(this._tag), this.description, this.methodAndUrl);
	}
	toJSON() {
		const { cause: _, ...rest } = reasonToJSON(this, super.toJSON());
		return rest;
	}
};
var StatusCodeError = class extends ReasonError("StatusCodeError") {
	get methodAndUrl() {
		return formatMethodAndUrl(this);
	}
	get message() {
		const info = `${this.response.status} ${this.methodAndUrl}`;
		return formatMessage(formatReason(this._tag), this.description, info);
	}
	toJSON() {
		return reasonToJSON(this, super.toJSON());
	}
};
var DecodeError = class extends ReasonError("DecodeError") {
	get methodAndUrl() {
		return formatMethodAndUrl(this);
	}
	get message() {
		const info = `${this.response.status} ${this.methodAndUrl}`;
		return formatMessage(formatReason(this._tag), this.description, info);
	}
	toJSON() {
		return reasonToJSON(this, super.toJSON());
	}
};
var EmptyBodyError = class extends ReasonError("EmptyBodyError") {
	get methodAndUrl() {
		return formatMethodAndUrl(this);
	}
	get message() {
		const info = `${this.response.status} ${this.methodAndUrl}`;
		return formatMessage(formatReason(this._tag), this.description, info);
	}
	toJSON() {
		return reasonToJSON(this, super.toJSON());
	}
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/HttpMethod.js
var allShort = [
	["GET", "get"],
	["POST", "post"],
	["PUT", "put"],
	["DELETE", "del"],
	["PATCH", "patch"],
	["HEAD", "head"],
	["OPTIONS", "options"],
	["TRACE", "trace"],
	["QUERY", "query"]
];
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/internal/httpBody.js
var updateHeaders = (headers, body) => {
	if (body._tag === "Empty" || body._tag === "FormData") return remove(remove(headers, "content-type"), "content-length");
	headers = body.contentType === void 0 ? remove(headers, "content-type") : set(headers, "content-type", body.contentType);
	return updateContentLength(headers, body);
};
var updateContentLength = (headers, body) => {
	const contentLength = body._tag === "Empty" || body._tag === "FormData" ? void 0 : body.contentLength;
	return contentLength === void 0 ? remove(headers, "content-length") : set(headers, "content-length", contentLength.toString());
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/Url.js
var UrlError = class extends TaggedError$1("UrlError") {};
var make$2 = (url, params, hash) => try_$2({
	try: () => {
		const urlInstance = new URL(url, baseUrl());
		for (let i = 0; i < params.params.length; i++) {
			const [key, value] = params.params[i];
			if (value !== void 0) urlInstance.searchParams.append(key, unwrap(value));
		}
		if (hash !== void 0) urlInstance.hash = hash;
		return urlInstance;
	},
	catch: (cause) => new UrlError({ cause })
});
var baseUrl = () => {
	if ("location" in globalThis && globalThis.location !== void 0 && globalThis.location.origin !== void 0 && globalThis.location.pathname !== void 0) {
		const base = location.origin + location.pathname;
		try {
			return new URL(base).href;
		} catch {
			return;
		}
	}
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/HttpClientRequest.js
var TypeId$3 = "~effect/http/HttpClientRequest";
var isHttpClientRequest = (u) => hasProperty(u, TypeId$3);
var Proto$1 = {
	[TypeId$3]: TypeId$3,
	...BaseProto,
	toJSON() {
		return {
			_id: "HttpClientRequest",
			method: this.method,
			url: redactUrl(this.url),
			urlParams: this.urlParams,
			hash: this.hash,
			headers: redact$2(this.headers),
			body: this.body.toJSON()
		};
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
function makeWith$1(method, url, urlParams, hash, headers, body) {
	const self = Object.create(Proto$1);
	self.method = method;
	self.url = url;
	self.urlParams = urlParams;
	self.hash = hash;
	self.headers = headers;
	self.body = body;
	return self;
}
var empty = makeWith$1("GET", "", empty$2, none(), empty$3, empty$1);
var make$1 = (method) => (url, options) => modify(empty, {
	method,
	url,
	...options ?? void 0
});
var modify = dual(2, (self, options) => {
	let result = self;
	if (options.method) result = setMethod(result, options.method);
	if (options.url) result = setUrl(result, options.url);
	if (options.headers) result = setHeaders(result, options.headers);
	if (options.urlParams) result = setUrlParams(result, options.urlParams);
	if (options.hash) result = setHash(result, options.hash);
	if (options.body) result = setBody(result, options.body);
	if (options.accept) result = accept(result, options.accept);
	if (options.acceptJson) result = acceptJson(result);
	return result;
});
var setMethod = dual(2, (self, method) => makeWith$1(method, self.url, self.urlParams, self.hash, self.headers, self.body));
var setHeader = dual(3, (self, key, value) => makeWith$1(self.method, self.url, self.urlParams, self.hash, set(self.headers, key, value), self.body));
var setHeaders = dual(2, (self, input) => makeWith$1(self.method, self.url, self.urlParams, self.hash, setAll$1(self.headers, input), self.body));
var accept = dual(2, (self, mediaType) => setHeader(self, "Accept", mediaType));
var acceptJson = accept("application/json");
var setUrl = dual(2, (self, url) => {
	if (typeof url === "string") return makeWith$1(self.method, url, self.urlParams, self.hash, self.headers, self.body);
	const clone = new URL(url.toString());
	const urlParams = fromInput(clone.searchParams);
	const hash = fromNullishOr(clone.hash === "" ? void 0 : clone.hash.slice(1));
	clone.search = "";
	clone.hash = "";
	return makeWith$1(self.method, clone.toString(), urlParams, hash, self.headers, self.body);
});
var setUrlParams = dual(2, (self, input) => makeWith$1(self.method, self.url, setAll(self.urlParams, input), self.hash, self.headers, self.body));
var setHash = dual(2, (self, hash) => makeWith$1(self.method, self.url, self.urlParams, some(hash), self.headers, self.body));
var setBody = dual(2, (self, body) => {
	return makeWith$1(self.method, self.url, self.urlParams, self.hash, updateHeaders(self.headers, body), body);
});
var bodyText = dual((args) => isHttpClientRequest(args[0]), (self, body, contentType) => setBody(self, text(body, contentType)));
function toUrl(self) {
	const r = make$2(self.url, self.urlParams, getOrUndefined$1(self.hash));
	if (isSuccess$1(r)) return some(r.success);
	return none();
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/HttpIncomingMessage.js
var TypeId$2 = "~effect/http/HttpIncomingMessage";
var inspect = (self, that) => {
	return {
		...that,
		headers: redact$2(self.headers),
		remoteAddress: self.remoteAddress
	};
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/internal/webResponse.js
var WebSourceSymbol = "~effect/http/HttpClientResponse/WebSource";
var getWebSource = (self) => self[WebSourceSymbol]?.();
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/HttpClientResponse.js
var TypeId$1 = "~effect/http/HttpClientResponse";
var fromWeb = (request, source) => new WebHttpClientResponse(request, source);
var WebHttpClientResponse = class extends Class$1 {
	[TypeId$2];
	[TypeId$1];
	request;
	source;
	constructor(request, source) {
		super();
		this.request = request;
		this.source = source;
		this[TypeId$2] = TypeId$2;
		this[TypeId$1] = TypeId$1;
	}
	toJSON() {
		return inspect(this, {
			_id: "HttpClientResponse",
			request: this.request.toJSON(),
			status: this.status
		});
	}
	get status() {
		return this.source.status;
	}
	get url() {
		if (this.source.url) return this.source.url.split("#")[0];
		const url = toUrl(this.request);
		if (isNone(url)) return "";
		url.value.hash = "";
		return url.value.href;
	}
	cachedHeaders;
	get headers() {
		return this.cachedHeaders ??= fromInput$1(this.source.headers);
	}
	cachedCookies;
	get cookies() {
		if (this.cachedCookies) return this.cachedCookies;
		return this.cachedCookies = fromSetCookie(this.source.headers.getSetCookie?.() ?? []);
	}
	get remoteAddress() {
		return none();
	}
	[WebSourceSymbol]() {
		return this.source;
	}
	get stream() {
		return this.source.body ? fromReadableStream({
			evaluate: () => this.source.body,
			onError: (cause) => new HttpClientError({ reason: new DecodeError({
				request: this.request,
				response: this,
				cause
			}) })
		}) : fail(new HttpClientError({ reason: new EmptyBodyError({
			request: this.request,
			response: this,
			description: "can not create stream from empty body"
		}) }));
	}
	get json() {
		return flatMap(this.text, (text) => try_({
			try: () => text === "" ? null : JSON.parse(text),
			catch: (cause) => new HttpClientError({ reason: new DecodeError({
				request: this.request,
				response: this,
				cause
			}) })
		}));
	}
	textBody;
	get text() {
		return this.textBody ??= map(this.arrayBuffer, (_) => new TextDecoder().decode(_));
	}
	get urlParamsBody() {
		return flatMap(this.arrayBuffer, (bytes) => try_({
			try: () => fromInput(fromBody(bytes)),
			catch: (cause) => new HttpClientError({ reason: new DecodeError({
				request: this.request,
				response: this,
				cause
			}) })
		}));
	}
	formDataBody;
	get formData() {
		return this.formDataBody ??= tryPromise({
			try: () => this.source.formData(),
			catch: (cause) => new HttpClientError({ reason: new DecodeError({
				request: this.request,
				response: this,
				cause
			}) })
		}).pipe(cached, runSync$1);
	}
	arrayBufferBody;
	get arrayBuffer() {
		if (this.arrayBufferBody) return this.arrayBufferBody;
		this.arrayBufferBody = tryPromise({
			try: () => this.source.arrayBuffer(),
			catch: (cause) => new HttpClientError({ reason: new DecodeError({
				request: this.request,
				response: this,
				cause
			}) })
		}).pipe(cached, runSync$1);
		return this.arrayBufferBody;
	}
	get upgrade() {
		return fail$3(new HttpClientError({ reason: new StatusCodeError({
			request: this.request,
			response: this,
			description: "fetch cannot hand over the connection of an HTTP upgrade"
		}) }));
	}
	pipe() {
		return pipeArguments(this, arguments);
	}
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/HttpTraceContext.js
var toHeaders = (span) => fromRecordUnsafe({
	b3: `${span.traceId}-${span.spanId}-${span.sampled ? "1" : "0"}${match$2(span.parent, {
		onNone: () => "",
		onSome: (parent) => `-${parent.spanId}`
	})}`,
	traceparent: `00-${span.traceId.padStart(32, "0")}-${span.spanId}-${span.sampled ? "01" : "00"}`
});
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/internal/tracing.js
var defaultPorts = {
	"http:": 80,
	"https:": 443,
	"ws:": 80,
	"wss:": 443
};
var addUrlAttributes = (span, url, redactedNames, path) => {
	const redactPath = (url) => path === void 0 ? url : redactClientPath(url, path);
	const query = redactUrl(url.search, redactedNames).slice(1);
	span.attribute("url.full", redactPath(redactUrl(url.href, redactedNames)));
	span.attribute("url.path", redactPath(url.pathname));
	if (query !== "") span.attribute("url.query", query);
	span.attribute("url.scheme", url.protocol.slice(0, -1));
	if (url.hostname !== "") {
		span.attribute("server.address", url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname);
		const port = url.port === "" ? defaultPorts[url.protocol] : Number(url.port);
		if (port !== void 0) span.attribute("server.port", port);
	}
};
var redactedNames = (urlParams, redactedNames) => {
	const keys = urlParams.params.filter(([, value]) => typeof value !== "string").map(([key]) => key);
	return keys.length === 0 ? redactedNames : [...redactedNames, ...new URLSearchParams(keys.map((key) => [key, ""])).keys()];
};
var addHeaderAttributes = (span, phase, headers, filter, redactedNames) => {
	for (const name in headers) {
		if (!filter(name, phase)) continue;
		span.attribute(`http.${phase}.header.${name}`, isRedactedName$1(name, redactedNames) ? "<redacted>" : headers[name]);
	}
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/HttpClient.js
var TypeId = "~effect/http/HttpClient";
var HttpClient = Service("effect/HttpClient");
var transformResponse = dual(2, (self, f) => makeWith((request) => f(self.postprocess(request)), self.preprocess));
var makeWith = (postprocess, preprocess) => {
	const self = Object.create(Proto);
	self.preprocess = preprocess;
	self.postprocess = postprocess;
	self.execute = function(request) {
		return postprocess(preprocess(request));
	};
	return self;
};
var Proto = {
	[TypeId]: TypeId,
	pipe() {
		return pipeArguments(this, arguments);
	},
	...BaseProto,
	toJSON() {
		return { _id: "effect/HttpClient" };
	},
	...Object.fromEntries(allShort.map(([fullMethod, method]) => [method, function(url, options) {
		return this.execute(make$1(fullMethod)(url, options));
	}]))
};
var make = (f) => makeWith((effect) => flatMap(effect, (request) => withFiber((fiber) => {
	const scope = fiber.getRef(RequestScope);
	const controller = new AbortController();
	const urlParamsRedactedNames = fiber.getRef(CurrentRedactedNames);
	const redactedPath = fiber.getRef(CurrentClientPath);
	const urlResult = make$2(request.url, request.urlParams, getOrUndefined$1(request.hash));
	if (isFailure(urlResult)) {
		const cause = fail$5(new HttpClientError({ reason: new InvalidUrlError({
			request,
			cause: urlResult.failure
		}) }));
		addFailureRedactedNames(cause, urlParamsRedactedNames, redactedPath);
		return failCause$1(cause);
	}
	const url = urlResult.success;
	const send = (request) => scope === void 0 ? f(request, url, controller.signal, fiber) : flatMap(addFinalizer(scope, sync(() => controller.abort())), () => f(request, url, controller.signal, fiber));
	const exchange = (request, onResponse) => uninterruptibleMask((restore) => matchCauseEffect(restore(send(request)), {
		onSuccess: (response) => {
			response = trackResponse(response, controller, scope !== void 0, urlParamsRedactedNames, redactedPath);
			onResponse?.(response);
			return succeed$1(response);
		},
		onFailure: (cause) => {
			if (hasInterrupts(cause)) controller.abort();
			addFailureRedactedNames(cause, urlParamsRedactedNames, redactedPath);
			return failCause$1(cause);
		}
	}));
	if (!fiber.getRef(TracerEnabled) || fiber.getRef(DisablePropagation) || fiber.getRef(TracerDisabledWhen)(request)) return exchange(request);
	const template = urlTemplate(request.url, redactedPath);
	return useSpan(fiber.getRef(SpanNameGenerator)(request, { template }), { kind: "client" }, (span) => {
		span.attribute("http.request.method", request.method);
		if (template !== void 0) span.attribute("url.template", template);
		const redactedHeaderNames = fiber.getRef(CurrentRedactedNames$1);
		addUrlAttributes(span, url, redactedNames(request.urlParams, urlParamsRedactedNames), redactedPath);
		const headerFilter = fiber.getRef(TracerHeaderFilter);
		addHeaderAttributes(span, "request", request.headers, headerFilter, redactedHeaderNames);
		request = fiber.getRef(TracerPropagationEnabled) ? setHeaders(request, toHeaders(span)) : request;
		return withParentSpan(exchange(request, (response) => {
			span.attribute("http.response.status_code", response.status);
			addHeaderAttributes(span, "response", response.headers, headerFilter, redactedHeaderNames);
			if (response.status >= 400 && response.status < 600) {
				span.attribute("error.type", String(response.status));
				endSpanWithStatusError(fiber, span, request, response);
			}
		}), span, { captureStackTrace: false });
	});
})), succeed$1);
var endSpanWithStatusError = (fiber, span, request, response) => {
	const stackTraceLimit = getStackTraceLimit();
	setStackTraceLimit(0);
	let exit;
	try {
		exit = fail$4(new HttpClientError({ reason: new StatusCodeError({
			request,
			response
		}) }));
	} finally {
		setStackTraceLimit(stackTraceLimit);
	}
	span.end(fiber.getRef(TracerTimingEnabled) ? fiber.getRef(Clock).currentTimeNanosUnsafe() : BigInt(0), exit);
};
var TracerDisabledWhen = Reference("effect/http/HttpClient/TracerDisabledWhen", { defaultValue: () => constFalse });
var TracerHeaderFilter = Reference("effect/http/HttpClient/TracerHeaderFilter", { defaultValue: () => constFalse });
var TracerPropagationEnabled = Reference("effect/http/HttpClient/TracerPropagationEnabled", { defaultValue: constTrue });
var SpanNameGenerator = Reference("effect/http/HttpClient/SpanNameGenerator", { defaultValue: () => (request, { template }) => template === void 0 ? request.method : `${request.method} ${template}` });
var layerMergedContext = (effect$1) => effect(HttpClient)(contextWith((context) => map(effect$1, (client) => transformResponse(client, updateContext$1((input) => merge$2(context, input))))));
var responseRegistry = (() => {
	if ("FinalizationRegistry" in globalThis && globalThis.FinalizationRegistry) {
		const registry = new FinalizationRegistry((controller) => {
			try {
				controller.abort();
			} catch {}
		});
		return {
			register(response, controller) {
				registry.register(response, controller, response);
			},
			unregister(response) {
				registry.unregister(response);
			}
		};
	}
	const timers = new WeakMap();
	return {
		register(response, controller) {
			timers.set(response, setTimeout(() => controller.abort(), 5e3));
		},
		unregister(response) {
			const timer = timers.get(response);
			if (timer === void 0) return;
			clearTimeout(timer);
			timers.delete(response);
		}
	};
})();
var RequestScope = Reference("effect/http/HttpClient/RequestScope", { defaultValue: () => void 0 });
var responseControllers = new WeakMap();
var trackResponse = (response, controller, scoped, urlParamsRedactedNames, redactedPath) => {
	addResponseRedactedNames(response, urlParamsRedactedNames, redactedPath);
	if (!scoped) {
		responseRegistry.register(response, controller);
		response = new InterruptibleResponse(response, controller);
		addResponseRedactedNames(response, urlParamsRedactedNames, redactedPath);
	}
	responseControllers.set(response, controller);
	return response;
};
var InterruptibleResponse = class {
	original;
	controller;
	constructor(original, controller) {
		this.original = original;
		this.controller = controller;
	}
	[TypeId$1] = TypeId$1;
	[TypeId$2] = TypeId$2;
	applyInterrupt(effect) {
		return suspend$2(() => {
			responseRegistry.unregister(this.original);
			return onInterrupt(effect, () => sync(() => {
				this.controller.abort();
			}));
		});
	}
	get request() {
		return this.original.request;
	}
	get url() {
		return this.original.url;
	}
	get status() {
		return this.original.status;
	}
	get headers() {
		return this.original.headers;
	}
	get cookies() {
		return this.original.cookies;
	}
	get remoteAddress() {
		return this.original.remoteAddress;
	}
	get formData() {
		return this.applyInterrupt(this.original.formData);
	}
	get text() {
		return this.applyInterrupt(this.original.text);
	}
	get json() {
		return this.applyInterrupt(this.original.json);
	}
	get urlParamsBody() {
		return this.applyInterrupt(this.original.urlParamsBody);
	}
	get arrayBuffer() {
		return this.applyInterrupt(this.original.arrayBuffer);
	}
	get upgrade() {
		return this.applyInterrupt(this.original.upgrade);
	}
	[WebSourceSymbol]() {
		const source = getWebSource(this.original);
		if (source !== void 0) responseRegistry.unregister(this.original);
		return source;
	}
	get stream() {
		return suspend(() => {
			responseRegistry.unregister(this.original);
			return ensuring(this.original.stream, sync(() => {
				this.controller.abort();
			}));
		});
	}
	toJSON() {
		return this.original.toJSON();
	}
	[NodeInspectSymbol]() {
		return this.original[NodeInspectSymbol]();
	}
	pipe() {
		return pipeArguments(this, arguments);
	}
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/FetchHttpClient.js
var Fetch = Reference("effect/http/FetchHttpClient/Fetch", { defaultValue: () => globalThis.fetch });
var StreamBodyFallback = Reference("effect/http/FetchHttpClient/StreamBodyFallback", { defaultValue: () => "error" });
var RequestInit = class extends Service()("effect/http/FetchHttpClient/RequestInit") {};
var supportsStreamBody;
var detectStreamBodySupport = () => {
	try {
		let duplexAccessed = false;
		const body = new ReadableStream();
		const request = new Request("https://example.com", {
			method: "POST",
			body,
			get duplex() {
				duplexAccessed = true;
				return "half";
			}
		});
		return (duplexAccessed || request.body === body) && !request.headers.has("Content-Type");
	} catch {
		return false;
	}
};
// src/standalone/openagents-mcp/transport.ts
var mcpHttpRuntime = make$3(layerMergedContext(succeed$1(make((request, url, signal, fiber) => {
	if (request.headers.upgrade !== void 0) return fail$3(new HttpClientError({ reason: new TransportError({
		request,
		description: "fetch cannot send an HTTP upgrade request"
	}) }));
	const fetch = getOrUndefined(fiber.context, Fetch);
	const options = getOrUndefined(fiber.context, RequestInit) ?? {};
	let headers = options.headers ? merge$1(fromInput$1(options.headers), request.headers) : request.headers;
	if (headers["content-length"]) headers = remove(headers, "content-length");
	let uploadController;
	const stopUpload = sync(() => uploadController?.abort());
	const send = (body) => map(tryPromise({
		try: () => {
			const init = {
				...options,
				method: request.method,
				headers,
				body,
				duplex: typeof ReadableStream !== "undefined" && body instanceof ReadableStream ? "half" : void 0,
				signal: uploadController ? AbortSignal.any([signal, uploadController.signal]) : signal
			};
			return fetch ? fetch(url, init) : globalThis.fetch(url, init);
		},
		catch: (cause) => new HttpClientError({ reason: new TransportError({
			request,
			cause
		}) })
	}), (response) => {
		const original = fromWeb(request, response);
		if (!uploadController) return original;
		if (response.body === null) uploadController.abort();
		return Object.create(original, {
			...Object.fromEntries([
				"arrayBuffer",
				"text",
				"json",
				"formData",
				"urlParamsBody"
			].map((key) => [key, { get: () => ensuring$2(original[key], stopUpload) }])),
			stream: { get: () => ensuring(original.stream, stopUpload) }
		});
	}).pipe(onError(() => stopUpload));
	switch (request.body._tag) {
		case "Raw":
		case "Uint8Array": return send(request.body.body);
		case "FormData": return send(request.body.formData);
		case "Stream":
			supportsStreamBody ??= detectStreamBodySupport();
			if (supportsStreamBody) {
				uploadController = new AbortController();
				const uploadSignal = AbortSignal.any([signal, uploadController.signal]);
				const stopped = callback((resume) => {
					const onAbort = () => resume(interrupt$1);
					if (uploadSignal.aborted) {
						onAbort();
						return;
					}
					uploadSignal.addEventListener("abort", onAbort, { once: true });
					return sync(() => uploadSignal.removeEventListener("abort", onAbort));
				});
				return flatMap(toReadableStreamEffect(interruptWhen(request.body.stream, stopped)), send);
			}
			if (fiber.getRef(StreamBodyFallback) === "error") return fail$3(new HttpClientError({ reason: new EncodeError({
				request,
				description: "Streaming request bodies are not supported in this runtime"
			}) }));
			return mkArrayBuffer(request.body.stream).pipe(mapError((cause) => new HttpClientError({ reason: new EncodeError({
				request,
				cause
			}) })), flatMap(send));
	}
	return send(void 0);
}))));
var mcpHttpRequestEffect = (url, options) => gen(function* () {
	const http = yield* HttpClient;
	const upperMethod = options.method.toUpperCase();
	let req = make$1(upperMethod === "GET" || upperMethod === "POST" || upperMethod === "PUT" || upperMethod === "PATCH" || upperMethod === "DELETE" || upperMethod === "HEAD" ? upperMethod : "POST")(url);
	for (const [k, v] of Object.entries(options.headers ?? {})) req = setHeader(req, k, v);
	if (options.body !== void 0) {
		const ct = options.headers?.["content-type"] ?? options.headers?.["Content-Type"] ?? "application/json";
		req = bodyText(req, options.body, ct);
	}
	const executeEffect = gen(function* () {
		const res = yield* http.execute(req).pipe(provideService(TracerPropagationEnabled, false), mapError((err) => err instanceof Error ? err : new Error(String(err))));
		const text = yield* res.text.pipe(mapError((err) => err instanceof Error ? err : new Error(String(err))));
		return {
			ok: res.status >= 200 && res.status < 300,
			status: res.status,
			text
		};
	});
	const withAbort = options.signal ? raceFirst(executeEffect, callback((resume) => {
		const sig = options.signal;
		if (sig.aborted) {
			resume(fail$3(sig.reason instanceof Error ? sig.reason : new Error("Request cancelled")));
			return void_;
		}
		const onAbort = () => {
			resume(fail$3(sig.reason instanceof Error ? sig.reason : new Error("Request cancelled")));
		};
		sig.addEventListener("abort", onAbort, { once: true });
		return sync(() => {
			sig.removeEventListener("abort", onAbort);
		});
	})) : executeEffect;
	if (options.timeoutMs !== void 0) {
		const timed = yield* withAbort.pipe(timeoutOption(millis(Math.max(1, options.timeoutMs))));
		if (isNone(timed)) return yield* fail$3(new Error("Request timed out"));
		return timed.value;
	}
	return yield* withAbort;
});
var mcpHttpRequest = (url, options) => mcpHttpRuntime.runPromise(mcpHttpRequestEffect(url, options));
var resolveMcpConfig = (env = process.env) => {
	const fileVars = parseEnvFile(path.join(os.homedir(), ".openagents", "desktop-bridge", "bridge.env"));
	const token = String(env["OA_DESKTOP_TOKEN"] || env["OA_API_TOKEN"] || fileVars["OA_DESKTOP_TOKEN"] || "").trim();
	const origin = String(env["OA_DESKTOP_ORIGIN"] || env["OA_API_ORIGIN"] || fileVars["OA_DESKTOP_ORIGIN"] || "https://openagents.com").trim().replace(/\/+$/, "");
	const convexUrl = String(env["OA_CONVEX_URL"] || env["CONVEX_URL"] || fileVars["OA_CONVEX_URL"] || "").trim().replace(/\/+$/, "");
	const syncToken = String(env["OA_SYNC_TOKEN"] || fileVars["OA_SYNC_TOKEN"] || "").trim();
	const httpOnly = env["OA_MCP_HTTP_ONLY"] === "1" || env["OA_MCP_HTTP_ONLY"] === "true";
	return {
		token,
		origin,
		...convexUrl ? { convexUrl } : {},
		...syncToken ? { syncToken } : {},
		...httpOnly ? { httpOnly } : {}
	};
};
var syncTokenCache = new Map();
var resolveMcpConvexSession = async (cfg, fetchImpl) => {
	if (!cfg || cfg.httpOnly) return null;
	const explicitConvexUrl = typeof cfg.convexUrl === "string" ? cfg.convexUrl.trim().replace(/\/+$/, "") : "";
	const explicitSyncToken = typeof cfg.syncToken === "string" ? cfg.syncToken.trim() : "";
	if (!explicitConvexUrl && !explicitSyncToken) return null;
	if (explicitConvexUrl && explicitSyncToken) return {
		convexUrl: explicitConvexUrl,
		token: explicitSyncToken,
		expiresAtMs: Number.MAX_SAFE_INTEGER
	};
	if (!cfg.token || !cfg.origin) return null;
	const cacheKey = `${cfg.origin}|${cfg.token.slice(0, 24)}|${explicitConvexUrl}`;
	const cached = syncTokenCache.get(cacheKey);
	if (cached && Date.now() < cached.expiresAtMs - 6e4) return cached;
	try {
		let ok = false;
		let bodyRaw = null;
		if (fetchImpl) {
			const res = await fetchImpl(`${cfg.origin}/api/auth/sync-token`, {
				method: "POST",
				headers: {
					accept: "application/json",
					authorization: `Bearer ${cfg.token}`
				}
			});
			ok = res.ok;
			if (ok) {
				const parsed = parseJsonSafe(await res.text());
				bodyRaw = parsed.ok ? parsed.value : null;
			}
		} else {
			const res = await mcpHttpRequest(`${cfg.origin}/api/auth/sync-token`, {
				method: "POST",
				headers: {
					accept: "application/json",
					authorization: `Bearer ${cfg.token}`
				}
			});
			ok = res.ok;
			if (ok) {
				const parsed = parseJsonSafe(res.text);
				bodyRaw = parsed.ok ? parsed.value : null;
			}
		}
		if (!ok) return null;
		const body = isRecord(bodyRaw) ? bodyRaw : null;
		const jwt = body && typeof body["token"] === "string" ? body["token"].trim() : "";
		const url = (explicitConvexUrl || (body && typeof body["convexUrl"] === "string" ? body["convexUrl"].trim() : "")).replace(/\/+$/, "");
		if (!jwt || !url) return null;
		const session = {
			convexUrl: url,
			token: jwt,
			expiresAtMs: body && typeof body["expiresAtMs"] === "number" ? body["expiresAtMs"] : Date.now() + 54e4
		};
		syncTokenCache.set(cacheKey, session);
		return session;
	} catch {
		return null;
	}
};
var convexHttpRequest = async (session, endpoint, fnPath, args = {}, timeoutMs = 3e4, parentSignal) => {
	const cleanArgs = {};
	for (const [k, v] of Object.entries(args ?? {})) if (v !== void 0) cleanArgs[k] = v;
	const res = await mcpHttpRequest(`${session.convexUrl}/api/${endpoint}`, {
		method: "POST",
		headers: {
			accept: "application/json",
			"content-type": "application/json",
			authorization: `Bearer ${session.token}`
		},
		body: JSON.stringify({
			path: fnPath,
			args: cleanArgs,
			format: "json"
		}),
		timeoutMs,
		signal: parentSignal
	});
	const parsed = parseJsonSafe(res.text);
	const doc = parsed.ok && isRecord(parsed.value) ? parsed.value : null;
	if (res.ok && doc && doc["status"] === "success") return {
		ok: true,
		value: doc["value"]
	};
	return {
		ok: false,
		status: res.status,
		error: doc && typeof doc["errorMessage"] === "string" && doc["errorMessage"] || res.text || `HTTP ${res.status}`
	};
};
var mapConvexConvToMcp = (docRaw) => {
	const doc = isRecord(docRaw) ? docRaw : {};
	return {
		id: doc["externalId"],
		title: doc["title"],
		pinned: Boolean(doc["pinned"]),
		archived: Boolean(doc["archived"]),
		workspace: typeof doc["workspace"] === "string" ? doc["workspace"] : "",
		lastEventSeq: typeof doc["lastEventSeq"] === "number" ? doc["lastEventSeq"] : 0,
		activeTurnId: doc["activeTurnId"] ?? null,
		updatedAtMs: doc["updatedMs"]
	};
};
var mapConvexEventToMcp = (evRaw) => {
	const ev = isRecord(evRaw) ? evRaw : {};
	return {
		id: ev["sequence"],
		eventId: ev["sequence"],
		turn: ev["turnId"],
		kind: ev["kind"],
		text: typeof ev["text"] === "string" ? ev["text"] : "",
		toolName: typeof ev["toolName"] === "string" ? ev["toolName"] : "",
		toolArgs: typeof ev["toolArgs"] === "string" ? ev["toolArgs"] : "",
		failed: Boolean(ev["failed"]),
		createdAtMs: ev["createdMs"]
	};
};
var mapConvexHostSummaryToMcp = (sRaw) => {
	const s = isRecord(sRaw) ? sRaw : {};
	const host = isRecord(s["host"]) ? s["host"] : {};
	const grants = Array.isArray(s["activeGrants"]) ? s["activeGrants"] : [];
	return {
		id: host["hostId"],
		label: host["label"],
		hostname: host["hostname"],
		platform: host["platform"],
		arch: host["arch"],
		epoch: host["epoch"],
		online: Boolean(s["online"]),
		workspaceRoots: Array.isArray(host["workspaceRoots"]) ? host["workspaceRoots"] : [],
		activeGrants: grants.filter(isRecord).map((g) => ({
			id: g["grantId"],
			epoch: g["epoch"],
			rights: Array.isArray(g["rights"]) ? g["rights"] : [],
			workspaceRoots: Array.isArray(g["workspaceRoots"]) ? g["workspaceRoots"] : [],
			expiresAtMs: g["expiresMs"]
		}))
	};
};
var apiRequest = async (cfg, method, pathname, body, timeoutMs = 19e4, parentSignal) => {
	if (!cfg.token) throw new Error("Missing OpenAgents bearer token. Set OA_DESKTOP_TOKEN or create ~/.openagents/desktop-bridge/bridge.env.");
	const res = await mcpHttpRequest(`${cfg.origin}${pathname}`, {
		method,
		headers: {
			accept: "application/json",
			authorization: `Bearer ${cfg.token}`,
			...body !== void 0 ? { "content-type": "application/json" } : {}
		},
		...body !== void 0 ? { body: JSON.stringify(body) } : {},
		timeoutMs,
		signal: parentSignal
	});
	const parsed = parseJsonSafe(res.text);
	const decoded = parsed.ok && isRecord(parsed.value) ? parsed.value : { raw: res.text };
	return {
		ok: res.ok,
		status: res.status,
		body: decoded
	};
};
var summarizeEvents = (eventsRaw) => {
	let latestAssistant = "";
	const toolCalls = [];
	let completed = false;
	let failed = false;
	const events = Array.isArray(eventsRaw) ? eventsRaw : [];
	for (const evRaw of events) {
		if (!isRecord(evRaw)) continue;
		const kind = typeof evRaw["kind"] === "string" ? evRaw["kind"] : "";
		if (kind === "text_delta" || kind === "assistant_text") latestAssistant += String(evRaw["text"] ?? "");
		else if (kind === "tool_result") toolCalls.push({
			tool: evRaw["toolName"] || evRaw["tool_name"] || "Bash",
			args: String(evRaw["toolArgs"] || evRaw["tool_args"] || "").slice(0, 200),
			failed: Boolean(evRaw["failed"]),
			outputHead: String(evRaw["text"] ?? "").slice(0, 400)
		});
		else if (kind === "completed") {
			completed = true;
			if (evRaw["text"] && !latestAssistant) latestAssistant = String(evRaw["text"]);
		} else if (kind === "failed" || kind === "cancelled") {
			failed = true;
			if (evRaw["text"] && !latestAssistant) latestAssistant = String(evRaw["text"]);
		}
	}
	return {
		completed,
		failed,
		assistantText: latestAssistant.trim(),
		toolCalls,
		eventCount: events.length
	};
};
var sleepAbortable = (ms, signal) => new Promise((resolve, reject) => {
	if (signal?.aborted) {
		reject(signal.reason instanceof Error ? signal.reason : new Error("Request cancelled"));
		return;
	}
	const onAbort = () => {
		clearTimeout(timer);
		reject(signal?.reason instanceof Error ? signal.reason : new Error("Request cancelled"));
	};
	const timer = setTimeout(() => {
		if (signal) signal.removeEventListener("abort", onAbort);
		resolve();
	}, ms);
	if (signal) signal.addEventListener("abort", onAbort, { once: true });
});
// src/standalone/openagents-mcp/dispatch-rsi.ts
var isRsiMcpToolName = (name) => RSI_MCP_TOOL_NAMES.includes(name);
var strArg = (args, ...keys) => {
	for (const k of keys) {
		const v = args[k];
		if (typeof v === "string" && v.trim().length > 0) return v.trim();
	}
};
var numArg = (args, ...keys) => {
	for (const k of keys) {
		const v = args[k];
		if (typeof v === "number" && Number.isFinite(v)) return v;
	}
};
var resolveCapMicros = (args) => {
	const micros = numArg(args, "monthly_cap_usd_micros", "monthlyCapUsdMicros");
	if (micros !== void 0 && micros > 0) return Math.round(micros);
	const usd = numArg(args, "monthly_cap_usd", "monthlyCapUsd", "usd", "capUsd");
	if (usd !== void 0 && usd > 0) return Math.round(usd * 1e6);
};
var requireLoopId = (args, toolName) => {
	const loopId = strArg(args, "loop_id", "loopId", "slug");
	if (!loopId) throw new Error(`${toolName}: loop_id is required`);
	return loopId;
};
var dispatchRsiMcpTool = async (name, args, cfg, signal) => {
	const scope = strArg(args, "scope");
	const scopeId = strArg(args, "scope_id", "scopeId");
	let action;
	let input;
	switch (name) {
		case "rsi_onboard": {
			action = "openagents.rsi_chat.onboard";
			const goal = strArg(args, "goal_statement", "goalStatement", "goal");
			const slug = strArg(args, "slug");
			const title = strArg(args, "title", "targetTitle", "target_title");
			const template = normalizeRsiTemplateArg(strArg(args, "template"));
			const capMicros = resolveCapMicros(args);
			const workspaceDir = strArg(args, "workspace_dir", "workspaceDir");
			const conversationId = strArg(args, "conversation_id", "conversationId");
			const projectId = strArg(args, "project_id", "projectId");
			const benchmarkId = strArg(args, "benchmark_id", "benchmarkId");
			input = {
				...args,
				...goal ? { goalStatement: goal } : {},
				...slug ? { slug } : {},
				...title ? { title } : {},
				...template ? { template } : {},
				...capMicros !== void 0 ? { monthlyCapUsdMicros: capMicros } : {},
				...workspaceDir ? { workspaceDir } : {},
				...conversationId ? { conversationId } : {},
				...projectId ? { projectId } : {},
				...benchmarkId ? { benchmarkId } : {}
			};
			break;
		}
		case "rsi_start": {
			action = "openagents.rsi_chat.start";
			const loopId = requireLoopId(args, name);
			const capMicros = resolveCapMicros(args);
			const rrule = strArg(args, "rrule");
			const conversationId = strArg(args, "conversation_id", "conversationId");
			input = {
				loopId,
				...capMicros !== void 0 ? { monthlyCapUsdMicros: capMicros } : {},
				...rrule ? { rrule } : {},
				...conversationId ? { conversationId } : {}
			};
			break;
		}
		case "rsi_run_shift": {
			action = "openagents.rsi.run_shift";
			const loopId = requireLoopId(args, name);
			const workspaceDir = strArg(args, "workspace_dir", "workspaceDir");
			const conversationId = strArg(args, "conversation_id", "conversationId");
			const timeoutMs = numArg(args, "timeout_ms", "timeoutMs");
			input = {
				...args,
				loop_id: loopId,
				...workspaceDir ? { workspace_dir: workspaceDir } : {},
				...conversationId ? { conversation_id: conversationId } : {},
				...timeoutMs !== void 0 ? { timeout_ms: Math.trunc(timeoutMs) } : {}
			};
			break;
		}
		case "rsi_status": {
			action = "openagents.rsi_chat.status";
			const loopId = strArg(args, "loop_id", "loopId", "slug");
			input = { ...loopId ? { loopId } : {} };
			break;
		}
		case "rsi_pause":
			action = "openagents.rsi_chat.pause";
			input = { loopId: requireLoopId(args, name) };
			break;
		case "rsi_resume": {
			action = "openagents.rsi_chat.resume";
			const loopId = requireLoopId(args, name);
			const conversationId = strArg(args, "conversation_id", "conversationId");
			input = {
				loopId,
				...conversationId ? { conversationId } : {}
			};
			break;
		}
		case "rsi_set_cap": {
			action = "openagents.rsi_chat.set_cap";
			const loopId = requireLoopId(args, name);
			const capMicros = resolveCapMicros(args);
			if (capMicros === void 0) throw new Error("rsi_set_cap: monthly_cap_usd or monthly_cap_usd_micros is required");
			const floorMicros = numArg(args, "reserve_floor_usd_micros", "reserveFloorUsdMicros");
			const autoResume = typeof args["auto_resume"] === "boolean" ? args["auto_resume"] : typeof args["autoResume"] === "boolean" ? args["autoResume"] : void 0;
			input = {
				loopId,
				monthlyCapUsdMicros: capMicros,
				...floorMicros !== void 0 ? { reserveFloorUsdMicros: Math.round(floorMicros) } : {},
				...autoResume !== void 0 ? { autoResume } : {}
			};
			break;
		}
	}
	const res = await apiRequest(cfg, "POST", "/api/v1/invoke", {
		action,
		...scope ? { scope } : {},
		...scopeId ? { scope_id: scopeId } : {},
		input,
		options: { version: 1 }
	}, 12e4, signal);
	if (!res.ok) throw new Error(`${name} failed (${res.status}): ${JSON.stringify(res.body)}`);
	return redactChatControlSecrets(isRecord(res.body["result"]) ? res.body["result"] : res.body);
};
// src/standalone/openagents-mcp/dispatch.ts
var reqStr = (v, label) => {
	const s = String(v ?? "").trim();
	if (!s) throw new Error(`${label} is required`);
	return s;
};
var resolveOwnerKey = (scope, ownerKey, projectId) => {
	const explicit = String(ownerKey ?? "").trim();
	if (explicit) return explicit;
	if ((!scope || scope === "project") && projectId && String(projectId).trim()) return String(projectId).trim();
};
var mapProjectPayload = (a) => ({
	...a["name"] !== void 0 ? { name: String(a["name"]) } : {},
	...a["team_id"] !== void 0 ? { teamId: a["team_id"] } : {},
	...a["icon"] !== void 0 ? { icon: String(a["icon"]) } : {},
	...a["description"] !== void 0 ? { description: String(a["description"]) } : {},
	...a["goal"] !== void 0 ? { goal: String(a["goal"]) } : {},
	...a["github_repo"] !== void 0 ? { githubRepo: String(a["github_repo"]) } : {},
	...a["instructions"] !== void 0 ? { instructions: String(a["instructions"]) } : {},
	...a["default_environment_id"] !== void 0 ? { defaultEnvironmentId: a["default_environment_id"] } : {},
	...a["default_model"] !== void 0 ? { defaultModel: a["default_model"] } : {},
	...a["coordinator_model"] !== void 0 ? { coordinatorModel: a["coordinator_model"] } : {},
	...a["coordinator_effort"] !== void 0 ? { coordinatorEffort: String(a["coordinator_effort"]) } : {},
	...a["thread_model"] !== void 0 ? { threadModel: a["thread_model"] } : {},
	...a["thread_effort"] !== void 0 ? { threadEffort: String(a["thread_effort"]) } : {},
	...a["max_concurrent_threads"] !== void 0 ? { maxConcurrentThreads: Number(a["max_concurrent_threads"]) } : {},
	...a["plan_before_start"] !== void 0 ? { planBeforeStart: Boolean(a["plan_before_start"]) } : {},
	...a["auto_continue_on_limit_reset"] !== void 0 ? { autoContinueOnLimitReset: Boolean(a["auto_continue_on_limit_reset"]) } : {},
	...a["paused"] !== void 0 ? { paused: Boolean(a["paused"]) } : {},
	...a["memory_doc"] !== void 0 ? { memoryDoc: String(a["memory_doc"]) } : {},
	...Array.isArray(a["default_tools"]) ? { defaultTools: a["default_tools"].map(String) } : {},
	...a["visibility"] !== void 0 ? { visibility: String(a["visibility"]) } : {},
	...a["pinned"] !== void 0 ? { pinned: Boolean(a["pinned"]) } : {},
	...a["archived"] !== void 0 ? { archived: Boolean(a["archived"]) } : {}
});
var callMcpTool = async (name, rawArgs, cfg, opts = {}) => {
	const args = isRecord(rawArgs) ? rawArgs : {};
	const signal = opts.signal;
	if (isRsiMcpToolName(name)) return dispatchRsiMcpTool(name, args, cfg, signal);
	const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
	const convexSession = await resolveMcpConvexSession(cfg);
	if (name === "list_conversations") {
		const limit = Number.isFinite(Number(args["limit"])) ? Number(args["limit"]) : 25;
		const archivedBool = args["archived"] === true;
		if (convexSession) {
			const cRes = await convexHttpRequest(convexSession, "query", "conversations:list", {
				archived: archivedBool,
				limit
			}, 3e4, signal);
			if (cRes.ok && Array.isArray(cRes.value)) return {
				conversations: cRes.value.map(mapConvexConvToMcp),
				transport: "convex"
			};
		}
		const res = await apiRequest(cfg, "GET", `/api/v1/conversations?limit=${limit}&archived=${archivedBool ? "true" : "false"}`, void 0, 6e4, signal);
		if (!res.ok) throw new Error(`list_conversations failed (${res.status}): ${JSON.stringify(res.body)}`);
		return res.body;
	}
	if (name === "create_conversation") {
		if (convexSession) {
			const cRes = await convexHttpRequest(convexSession, "mutation", "conversations:ensure", {
				...args["title"] ? { title: String(args["title"]) } : {},
				sourceDevice: "openagents-mcp"
			}, 3e4, signal);
			if (cRes.ok && isRecord(cRes.value) && cRes.value["externalId"]) {
				const conversation = mapConvexConvToMcp(cRes.value);
				return {
					conversation,
					url: `${cfg.origin}/chat/${String(conversation["id"] ?? "")}`,
					transport: "convex"
				};
			}
		}
		const res = await apiRequest(cfg, "POST", "/api/v1/conversations", {
			...args["title"] ? { title: String(args["title"]) } : {},
			...args["model"] ? { model: String(args["model"]) } : {}
		}, 6e4, signal);
		if (!res.ok) throw new Error(`create_conversation failed (${res.status}): ${JSON.stringify(res.body)}`);
		const conv = isRecord(res.body["conversation"]) ? res.body["conversation"] : {};
		return {
			...res.body,
			url: conv["id"] ? `${cfg.origin}/chat/${String(conv["id"])}` : cfg.origin
		};
	}
	if (name === "send_message") {
		const message = String(args["message"] ?? "").trim();
		if (!message) throw new Error("message is required");
		let conversationId = String(args["conversation_id"] ?? "").trim();
		if (!conversationId) {
			const created = await apiRequest(cfg, "POST", "/api/v1/conversations", { ...args["title"] ? { title: String(args["title"]) } : {} }, 6e4, signal);
			const createdConv = isRecord(created.body["conversation"]) ? created.body["conversation"] : null;
			if (!created.ok || !createdConv || typeof createdConv["id"] !== "string") throw new Error(`Failed to create conversation (${created.status}): ${JSON.stringify(created.body)}`);
			conversationId = createdConv["id"];
		}
		let baselineEventId = 0;
		const beforeEvs = await apiRequest(cfg, "GET", `/api/v1/conversations/${encodeURIComponent(conversationId)}/events?limit=500`, void 0, 6e4, signal);
		if (beforeEvs.ok && Array.isArray(beforeEvs.body["events"])) for (const e of beforeEvs.body["events"]) {
			if (!isRecord(e)) continue;
			const eid = Number(e["eventId"] || e["id"] || 0);
			if (eid > baselineEventId) baselineEventId = eid;
		}
		const turnRes = await apiRequest(cfg, "POST", `/api/sessions/${encodeURIComponent(conversationId)}/turn`, {
			task: message,
			model: typeof args["model"] === "string" && args["model"].trim() ? args["model"].trim() : "google/gemini-4-neon",
			mode: typeof args["mode"] === "string" ? args["mode"] : "auto",
			...args["environment_id"] ? { environmentId: String(args["environment_id"]) } : {}
		}, 19e4, signal);
		if (!turnRes.ok) throw new Error(`send_message failed (${turnRes.status}): ${JSON.stringify(turnRes.body)}`);
		const chatUrl = `${cfg.origin}/chat/${conversationId}`;
		const taskId = `turn:${conversationId}`;
		if (args["wait"] !== true) return {
			ok: true,
			conversationId,
			taskId,
			url: chatUrl,
			status: "running",
			snapshot: turnRes.body
		};
		const maxSec = Math.max(10, Math.min(600, Number(args["timeout_seconds"]) || 180));
		const deadline = Date.now() + maxSec * 1e3;
		let pollStep = 0;
		while (Date.now() < deadline) {
			await sleepAbortable(2500, signal);
			pollStep += 1;
			const evRes = await apiRequest(cfg, "GET", `/api/v1/conversations/${encodeURIComponent(conversationId)}/events?after_event_id=${baselineEventId}&limit=500`, void 0, 6e4, signal);
			if (!evRes.ok) continue;
			const sum = summarizeEvents(Array.isArray(evRes.body["events"]) ? evRes.body["events"] : []);
			if (onProgress) onProgress(pollStep, void 0, `Running (${sum.eventCount} events)`);
			if (sum.completed || sum.failed) return {
				ok: !sum.failed,
				conversationId,
				taskId,
				url: chatUrl,
				status: sum.failed ? "failed" : "completed",
				assistantText: sum.assistantText,
				toolCalls: sum.toolCalls,
				eventCount: sum.eventCount
			};
		}
		const partialRes = await apiRequest(cfg, "GET", `/api/v1/conversations/${encodeURIComponent(conversationId)}/events?after_event_id=${baselineEventId}&limit=500`, void 0, 6e4, signal);
		const partial = summarizeEvents(Array.isArray(partialRes.body["events"]) ? partialRes.body["events"] : []);
		return {
			ok: true,
			conversationId,
			taskId,
			url: chatUrl,
			status: "still_running",
			assistantText: partial.assistantText,
			toolCalls: partial.toolCalls,
			eventCount: partial.eventCount
		};
	}
	if (name === "get_conversation") {
		const cid = String(args["conversation_id"] ?? "").trim();
		if (!cid) throw new Error("conversation_id is required");
		const after = Number.isFinite(Number(args["after_event_id"])) ? Number(args["after_event_id"]) : 0;
		const limit = Number.isFinite(Number(args["limit"])) ? Number(args["limit"]) : 100;
		if (convexSession) {
			const [cConv, cEvs] = await Promise.all([convexHttpRequest(convexSession, "query", "conversations:get", { externalId: cid }, 3e4, signal), convexHttpRequest(convexSession, "query", "events:listEvents", {
				conversationId: cid,
				...after > 0 ? { afterSeq: after } : {},
				limit
			}, 3e4, signal)]);
			if (cConv.ok && cConv.value) {
				const events = cEvs.ok && Array.isArray(cEvs.value) ? cEvs.value.map(mapConvexEventToMcp) : [];
				return {
					conversation: mapConvexConvToMcp(cConv.value),
					url: `${cfg.origin}/chat/${cid}`,
					summary: summarizeEvents(events),
					events,
					transport: "convex"
				};
			}
		}
		const [convRes, evRes] = await Promise.all([apiRequest(cfg, "GET", `/api/v1/conversations/${encodeURIComponent(cid)}`, void 0, 6e4, signal), apiRequest(cfg, "GET", `/api/v1/conversations/${encodeURIComponent(cid)}/events?after_event_id=${after}&limit=${limit}`, void 0, 6e4, signal)]);
		if (!convRes.ok) throw new Error(`get_conversation failed (${convRes.status}): ${JSON.stringify(convRes.body)}`);
		const events = evRes.ok && Array.isArray(evRes.body["events"]) ? evRes.body["events"] : [];
		return {
			conversation: convRes.body["conversation"] ?? convRes.body,
			url: `${cfg.origin}/chat/${cid}`,
			summary: summarizeEvents(events),
			events
		};
	}
	if (name === "steer_or_stop") {
		const cid = String(args["conversation_id"] ?? "").trim();
		const action = String(args["action"] ?? "").trim();
		if (!cid || action !== "steer" && action !== "stop") throw new Error("conversation_id and action ('steer' | 'stop') are required");
		const res = action === "steer" ? await apiRequest(cfg, "POST", `/api/sessions/${encodeURIComponent(cid)}/steer`, { text: String(args["message"] ?? "") }, 6e4, signal) : await apiRequest(cfg, "POST", `/api/sessions/${encodeURIComponent(cid)}/stop`, {}, 6e4, signal);
		if (!res.ok) throw new Error(`${action} failed (${res.status}): ${JSON.stringify(res.body)}`);
		return {
			ok: true,
			conversationId: cid,
			action,
			response: res.body
		};
	}
	if (name === "list_desktop_hosts") {
		if (convexSession) {
			const cRes = await convexHttpRequest(convexSession, "query", "desktop:listHosts", {}, 3e4, signal);
			if (cRes.ok && Array.isArray(cRes.value)) return {
				hosts: cRes.value.map(mapConvexHostSummaryToMcp),
				transport: "convex"
			};
		}
		const res = await apiRequest(cfg, "GET", "/api/desktop/hosts", void 0, 6e4, signal);
		if (!res.ok) throw new Error(`list_desktop_hosts failed (${res.status}): ${JSON.stringify(res.body)}`);
		return res.body;
	}
	if (name === "desktop_exec") {
		const command = String(args["command"] ?? "").trim();
		if (!command) throw new Error("command is required");
		const timeoutMs = Number.isFinite(Number(args["timeout_ms"])) ? Number(args["timeout_ms"]) : 6e4;
		const res = await apiRequest(cfg, "POST", "/api/internal/desktop/exec", {
			command,
			...args["host"] ? { hostId: String(args["host"]) } : {},
			...args["cwd"] ? { cwd: String(args["cwd"]) } : {},
			timeoutMs
		}, Math.min(2e5, timeoutMs + 15e3), signal);
		if (!res.ok) throw new Error(`desktop_exec refused (${res.status}): ${JSON.stringify(res.body)}`);
		return res.body;
	}
	if (name === "revoke_desktop_host") {
		const hostId = String(args["host_id"] ?? "").trim();
		if (!hostId) throw new Error("host_id is required");
		const reason = String(args["reason"] || "Revoked via openagents-mcp");
		if (convexSession) {
			const cRes = await convexHttpRequest(convexSession, "mutation", "desktop:revokeHost", {
				hostId,
				reason
			}, 3e4, signal);
			if (cRes.ok && isRecord(cRes.value)) return {
				...cRes.value,
				transport: "convex"
			};
		}
		const res = await apiRequest(cfg, "POST", `/api/desktop/hosts/${encodeURIComponent(hostId)}/revoke`, { reason }, 6e4, signal);
		if (!res.ok) throw new Error(`revoke_desktop_host failed (${res.status}): ${JSON.stringify(res.body)}`);
		return res.body;
	}
	if (name === "list_projects") {
		const qs = new URLSearchParams();
		if (args["team_id"]) qs.set("teamId", String(args["team_id"]));
		if (args["include_archived"] === true) qs.set("includeArchived", "true");
		const res = await apiRequest(cfg, "GET", `/api/projects${qs.toString() ? `?${qs.toString()}` : ""}`, void 0, 6e4, signal);
		if (!res.ok) throw new Error(`list_projects failed (${res.status}): ${JSON.stringify(res.body)}`);
		return { projects: Array.isArray(res.body["projects"]) ? res.body["projects"] : [] };
	}
	if (name === "create_project") {
		const projectName = reqStr(args["name"], "name");
		const res = await apiRequest(cfg, "POST", "/api/projects", {
			...mapProjectPayload(args),
			name: projectName
		}, 6e4, signal);
		if (!res.ok) throw new Error(`create_project failed (${res.status}): ${JSON.stringify(res.body)}`);
		const project = isRecord(res.body["project"]) ? res.body["project"] : res.body;
		return {
			project,
			url: project["id"] ? `${cfg.origin}/projects/${String(project["id"])}` : cfg.origin
		};
	}
	if (name === "update_project") {
		const pid = reqStr(args["project_id"], "project_id");
		const res = await apiRequest(cfg, "PATCH", `/api/projects/${encodeURIComponent(pid)}`, mapProjectPayload(args), 6e4, signal);
		if (!res.ok) throw new Error(`update_project failed (${res.status}): ${JSON.stringify(res.body)}`);
		return {
			project: res.body["project"] ?? res.body,
			url: `${cfg.origin}/projects/${pid}`
		};
	}
	if (name === "delete_project") {
		const pid = reqStr(args["project_id"], "project_id");
		const res = await apiRequest(cfg, "DELETE", `/api/projects/${encodeURIComponent(pid)}`, void 0, 6e4, signal);
		if (!res.ok && res.status !== 404) throw new Error(`delete_project failed (${res.status}): ${JSON.stringify(res.body)}`);
		return {
			ok: Boolean(res.body["ok"]),
			projectId: pid
		};
	}
	if (name === "get_project_workspace") {
		const pid = reqStr(args["project_id"], "project_id");
		const res = await apiRequest(cfg, "GET", `/api/projects/${encodeURIComponent(pid)}/workspace`, void 0, 6e4, signal);
		if (!res.ok) throw new Error(`get_project_workspace failed (${res.status}): ${JSON.stringify(res.body)}`);
		return {
			workspace: res.body["workspace"] ?? res.body,
			url: `${cfg.origin}/projects/${pid}`
		};
	}
	if (name === "project_coordinator_message") {
		const pid = reqStr(args["project_id"], "project_id");
		const text = reqStr(args["text"], "text");
		const res = await apiRequest(cfg, "POST", `/api/projects/${encodeURIComponent(pid)}/coordinator/message`, {
			text,
			...args["execution_target"] ? { executionTarget: String(args["execution_target"]) } : {},
			...args["desktop_host_id"] ? { desktopHostId: String(args["desktop_host_id"]) } : {},
			...args["skip_plan"] !== void 0 ? { skipPlan: Boolean(args["skip_plan"]) } : {}
		}, 12e4, signal);
		if (!res.ok) throw new Error(`project_coordinator_message failed (${res.status}): ${JSON.stringify(res.body)}`);
		return res.body;
	}
	if (name === "project_launch_plan") {
		const pid = reqStr(args["project_id"], "project_id");
		if (!Array.isArray(args["tasks"]) || args["tasks"].length === 0) throw new Error("tasks must be a non-empty array");
		const res = await apiRequest(cfg, "POST", `/api/projects/${encodeURIComponent(pid)}/coordinator/launch-plan`, { tasks: args["tasks"] }, 12e4, signal);
		if (!res.ok) throw new Error(`project_launch_plan failed (${res.status}): ${JSON.stringify(res.body)}`);
		return res.body;
	}
	if (name === "list_project_threads") {
		const pid = reqStr(args["project_id"], "project_id");
		const ws = await callMcpTool("get_project_workspace", { project_id: pid }, cfg, opts);
		const wsObj = isRecord(ws["workspace"]) ? ws["workspace"] : {};
		const threads = Array.isArray(wsObj["threads"]) ? wsObj["threads"] : [];
		const filtered = args["triage_state"] ? threads.filter((t) => isRecord(t) && t["triageState"] === args["triage_state"]) : threads;
		return {
			projectId: pid,
			coordinatorConversationId: typeof wsObj["coordinatorConversationId"] === "string" ? wsObj["coordinatorConversationId"] : "",
			threads: filtered
		};
	}
	if (name === "answer_project_thread") {
		const pid = reqStr(args["project_id"], "project_id");
		const tid = reqStr(args["thread_id"], "thread_id");
		const answer = reqStr(args["answer"], "answer");
		const res = await apiRequest(cfg, "POST", `/api/projects/${encodeURIComponent(pid)}/threads/${encodeURIComponent(tid)}/answer`, { answer }, 9e4, signal);
		if (!res.ok) throw new Error(`answer_project_thread failed (${res.status}): ${JSON.stringify(res.body)}`);
		return res.body;
	}
	if (name === "update_project_thread") {
		const pid = reqStr(args["project_id"], "project_id");
		const tid = reqStr(args["thread_id"], "thread_id");
		const res = await apiRequest(cfg, "PATCH", `/api/projects/${encodeURIComponent(pid)}/threads/${encodeURIComponent(tid)}`, {
			...args["title"] !== void 0 ? { title: String(args["title"]) } : {},
			...args["branch_name"] !== void 0 ? { branchName: String(args["branch_name"]) } : {},
			...args["triage_state"] !== void 0 ? { triageState: String(args["triage_state"]) } : {},
			...args["triage_summary"] !== void 0 ? { triageSummary: String(args["triage_summary"]) } : {},
			...args["blocked_question"] !== void 0 ? { blockedQuestion: args["blocked_question"] } : {},
			...args["progress_done"] !== void 0 ? { progressDone: Number(args["progress_done"]) } : {},
			...args["progress_total"] !== void 0 ? { progressTotal: Number(args["progress_total"]) } : {},
			...args["unread"] !== void 0 ? { unread: Boolean(args["unread"]) } : {}
		}, 6e4, signal);
		if (!res.ok) throw new Error(`update_project_thread failed (${res.status}): ${JSON.stringify(res.body)}`);
		return res.body;
	}
	if (name === "list_project_prs") {
		const pid = reqStr(args["project_id"], "project_id");
		const ws = await callMcpTool("get_project_workspace", { project_id: pid }, cfg, opts);
		const wsObj = isRecord(ws["workspace"]) ? ws["workspace"] : {};
		const prs = Array.isArray(wsObj["pullRequests"]) ? wsObj["pullRequests"] : [];
		return {
			projectId: pid,
			pullRequests: args["status"] ? prs.filter((p) => isRecord(p) && p["status"] === args["status"]) : prs
		};
	}
	if (name === "sync_project_prs") {
		const pid = reqStr(args["project_id"], "project_id");
		const res = await apiRequest(cfg, "POST", `/api/projects/${encodeURIComponent(pid)}/prs/sync`, {}, 12e4, signal);
		if (!res.ok) throw new Error(`sync_project_prs failed (${res.status}): ${JSON.stringify(res.body)}`);
		return {
			projectId: pid,
			...res.body
		};
	}
	if (name === "merge_project_pr") {
		const pid = reqStr(args["project_id"], "project_id");
		const prId = reqStr(args["pr_id"], "pr_id");
		const res = await apiRequest(cfg, "POST", `/api/projects/${encodeURIComponent(pid)}/prs/${encodeURIComponent(prId)}/merge`, {
			...args["merge_method"] ? { mergeMethod: String(args["merge_method"]) } : {},
			...args["commit_title"] ? { commitTitle: String(args["commit_title"]) } : {}
		}, 9e4, signal);
		if (!res.ok) throw new Error(`merge_project_pr failed (${res.status}): ${JSON.stringify(res.body)}`);
		return res.body;
	}
	if (name === "list_project_library") {
		const pid = reqStr(args["project_id"], "project_id");
		const ws = await callMcpTool("get_project_workspace", { project_id: pid }, cfg, opts);
		const wsObj = isRecord(ws["workspace"]) ? ws["workspace"] : {};
		const all = Array.isArray(wsObj["libraryItems"]) ? wsObj["libraryItems"] : [];
		const folderLower = args["folder"] ? String(args["folder"]).trim().toLowerCase() : "";
		return {
			projectId: pid,
			items: all.filter((it) => {
				if (!isRecord(it)) return false;
				if (args["kind"] && it["kind"] !== args["kind"]) return false;
				if (folderLower && String(it["folder"] ?? "").toLowerCase() !== folderLower) return false;
				return true;
			})
		};
	}
	if (name === "add_project_library_item") {
		const pid = reqStr(args["project_id"], "project_id");
		const title = reqStr(args["title"], "title");
		const res = await apiRequest(cfg, "POST", `/api/projects/${encodeURIComponent(pid)}/library`, {
			...args["id"] ? { id: String(args["id"]) } : {},
			kind: args["kind"] || "artifact",
			...args["folder"] ? { folder: String(args["folder"]) } : {},
			title,
			...args["mime_type"] ? { mimeType: String(args["mime_type"]) } : {},
			content: String(args["content"] ?? ""),
			...args["summary"] ? { summary: String(args["summary"]) } : {},
			...args["source_conversation_id"] !== void 0 ? { sourceConversationId: args["source_conversation_id"] } : {},
			...args["pinned"] !== void 0 ? { pinned: Boolean(args["pinned"]) } : {}
		}, 6e4, signal);
		if (!res.ok) throw new Error(`add_project_library_item failed (${res.status}): ${JSON.stringify(res.body)}`);
		return res.body;
	}
	if (name === "comment_project_library_item") {
		const pid = reqStr(args["project_id"], "project_id");
		const itemId = reqStr(args["item_id"], "item_id");
		const text = reqStr(args["text"], "text");
		const res = await apiRequest(cfg, "POST", `/api/projects/${encodeURIComponent(pid)}/library/${encodeURIComponent(itemId)}/comments`, { text }, 6e4, signal);
		if (!res.ok) throw new Error(`comment_project_library_item failed (${res.status}): ${JSON.stringify(res.body)}`);
		return res.body;
	}
	if (name === "delete_project_library_item") {
		const pid = reqStr(args["project_id"], "project_id");
		const itemId = reqStr(args["item_id"], "item_id");
		const res = await apiRequest(cfg, "DELETE", `/api/projects/${encodeURIComponent(pid)}/library/${encodeURIComponent(itemId)}`, void 0, 6e4, signal);
		if (!res.ok && res.status !== 404) throw new Error(`delete_project_library_item failed (${res.status}): ${JSON.stringify(res.body)}`);
		return {
			ok: Boolean(res.body["ok"]),
			itemId
		};
	}
	if (name === "list_project_routines") {
		const pid = reqStr(args["project_id"], "project_id");
		const ws = await callMcpTool("get_project_workspace", { project_id: pid }, cfg, opts);
		const wsObj = isRecord(ws["workspace"]) ? ws["workspace"] : {};
		return {
			projectId: pid,
			routines: Array.isArray(wsObj["routines"]) ? wsObj["routines"] : []
		};
	}
	if (name === "create_project_routine") {
		const pid = reqStr(args["project_id"], "project_id");
		const rName = reqStr(args["name"], "name");
		const prompt = reqStr(args["prompt"], "prompt");
		const res = await apiRequest(cfg, "POST", `/api/projects/${encodeURIComponent(pid)}/routines`, {
			name: rName,
			prompt,
			...args["schedule_label"] ? { scheduleLabel: String(args["schedule_label"]) } : {},
			...args["cron_expression"] ? { cronExpression: String(args["cron_expression"]) } : {},
			...args["timezone"] ? { timezone: String(args["timezone"]) } : {},
			...args["enabled"] !== void 0 ? { enabled: Boolean(args["enabled"]) } : {},
			...args["misfire_window_ms"] !== void 0 ? { misfireWindowMs: Number(args["misfire_window_ms"]) } : {},
			...args["overlap_policy"] ? { overlapPolicy: String(args["overlap_policy"]) } : {},
			...args["max_retries"] !== void 0 ? { maxRetries: Number(args["max_retries"]) } : {}
		}, 6e4, signal);
		if (!res.ok) throw new Error(`create_project_routine failed (${res.status}): ${JSON.stringify(res.body)}`);
		return res.body;
	}
	if (name === "update_project_routine") {
		const pid = reqStr(args["project_id"], "project_id");
		const rid = reqStr(args["routine_id"], "routine_id");
		if (!(args["name"] !== void 0 || args["prompt"] !== void 0 || args["schedule_label"] !== void 0 || args["cron_expression"] !== void 0 || args["timezone"] !== void 0 || args["misfire_window_ms"] !== void 0 || args["overlap_policy"] !== void 0 || args["max_retries"] !== void 0) && args["enabled"] !== void 0) {
			const res = await apiRequest(cfg, "PATCH", `/api/projects/${encodeURIComponent(pid)}/routines/${encodeURIComponent(rid)}`, { enabled: Boolean(args["enabled"]) }, 6e4, signal);
			if (!res.ok) throw new Error(`update_project_routine failed (${res.status}): ${JSON.stringify(res.body)}`);
			return res.body;
		}
		const ws = await callMcpTool("get_project_workspace", { project_id: pid }, cfg, opts);
		const wsObj = isRecord(ws["workspace"]) ? ws["workspace"] : {};
		const existing = (Array.isArray(wsObj["routines"]) ? wsObj["routines"] : []).find((r) => isRecord(r) && r["id"] === rid);
		if (!existing || !isRecord(existing)) throw new Error(`Routine '${rid}' not found`);
		const res = await apiRequest(cfg, "POST", `/api/projects/${encodeURIComponent(pid)}/routines`, {
			id: rid,
			name: args["name"] !== void 0 ? String(args["name"]) : existing["name"],
			prompt: args["prompt"] !== void 0 ? String(args["prompt"]) : existing["prompt"],
			scheduleLabel: args["schedule_label"] !== void 0 ? String(args["schedule_label"]) : existing["scheduleLabel"],
			cronExpression: args["cron_expression"] !== void 0 ? String(args["cron_expression"]) : existing["cronExpression"],
			timezone: args["timezone"] !== void 0 ? String(args["timezone"]) : existing["timezone"],
			enabled: args["enabled"] !== void 0 ? Boolean(args["enabled"]) : existing["enabled"],
			...args["misfire_window_ms"] !== void 0 ? { misfireWindowMs: Number(args["misfire_window_ms"]) } : {},
			...args["overlap_policy"] ? { overlapPolicy: String(args["overlap_policy"]) } : {},
			...args["max_retries"] !== void 0 ? { maxRetries: Number(args["max_retries"]) } : {}
		}, 6e4, signal);
		if (!res.ok) throw new Error(`update_project_routine failed (${res.status}): ${JSON.stringify(res.body)}`);
		return res.body;
	}
	if (name === "run_project_routine") {
		const pid = reqStr(args["project_id"], "project_id");
		const rid = reqStr(args["routine_id"], "routine_id");
		const res = await apiRequest(cfg, "POST", `/api/projects/${encodeURIComponent(pid)}/routines/${encodeURIComponent(rid)}/run`, {}, 9e4, signal);
		if (!res.ok) throw new Error(`run_project_routine failed (${res.status}): ${JSON.stringify(res.body)}`);
		return res.body;
	}
	if (name === "delete_project_routine") {
		const pid = reqStr(args["project_id"], "project_id");
		const rid = reqStr(args["routine_id"], "routine_id");
		const res = await apiRequest(cfg, "DELETE", `/api/projects/${encodeURIComponent(pid)}/routines/${encodeURIComponent(rid)}`, void 0, 6e4, signal);
		if (!res.ok && res.status !== 404) throw new Error(`delete_project_routine failed (${res.status}): ${JSON.stringify(res.body)}`);
		return {
			ok: Boolean(res.body["ok"]),
			routineId: rid
		};
	}
	if (name === "get_project_memory") {
		const pid = reqStr(args["project_id"], "project_id");
		const res = await apiRequest(cfg, "GET", `/api/projects/${encodeURIComponent(pid)}`, void 0, 6e4, signal);
		if (!res.ok) throw new Error(`get_project_memory failed (${res.status}): ${JSON.stringify(res.body)}`);
		const project = isRecord(res.body["project"]) ? res.body["project"] : res.body;
		return {
			projectId: pid,
			memoryDoc: project["memoryDoc"] ?? "",
			memoryUpdatedAtMs: project["memoryUpdatedAtMs"] ?? null
		};
	}
	if (name === "update_project_memory") {
		const pid = reqStr(args["project_id"], "project_id");
		const res = await apiRequest(cfg, "PUT", `/api/projects/${encodeURIComponent(pid)}/memory`, {
			mode: args["mode"] || "replace",
			text: String(args["text"] ?? "")
		}, 6e4, signal);
		if (!res.ok) throw new Error(`update_project_memory failed (${res.status}): ${JSON.stringify(res.body)}`);
		const project = isRecord(res.body["project"]) ? res.body["project"] : res.body;
		return {
			projectId: pid,
			memoryDoc: project["memoryDoc"] ?? "",
			memoryUpdatedAtMs: project["memoryUpdatedAtMs"] ?? null
		};
	}
	if (name === "list_memory_facts") {
		const qs = new URLSearchParams();
		const scope = args["scope"] || (args["project_id"] ? "project" : void 0);
		const ownerKey = resolveOwnerKey(scope, args["owner_key"], args["project_id"]);
		if (scope) qs.set("scope", String(scope));
		if (ownerKey) qs.set("ownerKey", ownerKey);
		if (args["query"]) qs.set("q", String(args["query"]));
		if (args["limit"] !== void 0) qs.set("limit", String(Number(args["limit"])));
		const res = await apiRequest(cfg, "GET", `/api/memory/facts${qs.toString() ? `?${qs.toString()}` : ""}`, void 0, 6e4, signal);
		if (!res.ok) throw new Error(`list_memory_facts failed (${res.status}): ${JSON.stringify(res.body)}`);
		return {
			facts: res.body["facts"] ?? [],
			conflicts: res.body["conflicts"] ?? [],
			conflictKeys: res.body["conflictKeys"] ?? [],
			totalActive: res.body["totalActive"] ?? 0
		};
	}
	if (name === "upsert_memory_fact") {
		const scope = reqStr(args["scope"], "scope");
		const key = reqStr(args["key"], "key");
		const text = reqStr(args["text"], "text");
		const ownerKey = resolveOwnerKey(scope, args["owner_key"], args["project_id"]);
		const payload = {
			scope,
			...ownerKey ? { ownerKey } : {},
			key,
			text,
			...args["reason"] ? { reason: String(args["reason"]) } : {},
			...args["source_kind"] ? { sourceKind: String(args["source_kind"]) } : {},
			...args["source_ref"] ? { sourceRef: String(args["source_ref"]) } : {},
			...args["source_conversation_id"] ? { sourceConversationId: String(args["source_conversation_id"]) } : {},
			...args["source_turn_id"] ? { sourceTurnId: String(args["source_turn_id"]) } : {},
			...args["citation_ref"] ? { citationRef: String(args["citation_ref"]) } : {},
			...args["valid_from_ms"] !== void 0 ? { validFromMs: Number(args["valid_from_ms"]) } : {},
			...args["valid_until_ms"] !== void 0 ? { validUntilMs: Number(args["valid_until_ms"]) } : {},
			...args["ttl_ms"] !== void 0 ? { ttlMs: Number(args["ttl_ms"]) } : {}
		};
		const res = await apiRequest(cfg, args["reason"] ? "PATCH" : "POST", "/api/memory/facts", payload, 6e4, signal);
		if (!res.ok) throw new Error(`upsert_memory_fact failed (${res.status}): ${JSON.stringify(res.body)}`);
		return res.body;
	}
	if (name === "delete_memory_fact") {
		const scope = reqStr(args["scope"], "scope");
		const key = reqStr(args["key"], "key");
		const ownerKey = resolveOwnerKey(scope, args["owner_key"], args["project_id"]);
		const res = await apiRequest(cfg, "DELETE", "/api/memory/facts", {
			scope,
			...ownerKey ? { ownerKey } : {},
			key,
			...args["source_ref"] ? { sourceRef: String(args["source_ref"]) } : {},
			...args["source_conversation_id"] ? { sourceConversationId: String(args["source_conversation_id"]) } : {},
			...args["source_turn_id"] ? { sourceTurnId: String(args["source_turn_id"]) } : {}
		}, 6e4, signal);
		if (!res.ok) throw new Error(`delete_memory_fact failed (${res.status}): ${JSON.stringify(res.body)}`);
		return res.body;
	}
	if (name === "verify_memory_ledger") {
		const scope = reqStr(args["scope"], "scope");
		const ownerKey = resolveOwnerKey(scope, args["owner_key"], args["project_id"]);
		const qs = new URLSearchParams({ scope });
		if (ownerKey) qs.set("ownerKey", ownerKey);
		const res = await apiRequest(cfg, "GET", `/api/memory/verify?${qs.toString()}`, void 0, 6e4, signal);
		if (!res.ok) throw new Error(`verify_memory_ledger failed (${res.status}): ${JSON.stringify(res.body)}`);
		return res.body;
	}
	if (name === "list_project_connectors") {
		const pid = reqStr(args["project_id"], "project_id");
		const [connRes, wsRes] = await Promise.all([apiRequest(cfg, "GET", `/api/projects/${encodeURIComponent(pid)}/mcp/connectors`, void 0, 6e4, signal), apiRequest(cfg, "GET", `/api/projects/${encodeURIComponent(pid)}/workspace`, void 0, 6e4, signal)]);
		if (!connRes.ok) throw new Error(`list_project_connectors failed (${connRes.status}): ${JSON.stringify(connRes.body)}`);
		const wsObj = isRecord(wsRes.body["workspace"]) ? wsRes.body["workspace"] : {};
		return {
			projectId: pid,
			connectors: Array.isArray(connRes.body["connectors"]) ? connRes.body["connectors"] : [],
			catalogConnectors: wsRes.ok && Array.isArray(wsObj["connectors"]) ? wsObj["connectors"] : []
		};
	}
	if (name === "list_project_connector_tools") {
		const pid = reqStr(args["project_id"], "project_id");
		const qs = new URLSearchParams();
		if (args["connector_id"]) qs.set("connectorId", String(args["connector_id"]));
		if (args["query"]) qs.set("q", String(args["query"]));
		if (args["refresh"] === true) qs.set("refresh", "1");
		const suffix = qs.toString() ? `?${qs.toString()}` : "";
		const res = await apiRequest(cfg, "GET", `/api/projects/${encodeURIComponent(pid)}/mcp/tools${suffix}`, void 0, 6e4, signal);
		if (!res.ok) throw new Error(`list_project_connector_tools failed (${res.status}): ${JSON.stringify(res.body)}`);
		return {
			projectId: pid,
			...res.body
		};
	}
	if (name === "call_project_connector_tool") {
		const pid = reqStr(args["project_id"], "project_id");
		const res = await apiRequest(cfg, "POST", `/api/projects/${encodeURIComponent(pid)}/mcp/call`, {
			...args["connector_id"] ? { connectorId: String(args["connector_id"]) } : {},
			...args["tool_name"] ? { toolName: String(args["tool_name"]) } : {},
			...args["qualified_name"] ? { qualifiedName: String(args["qualified_name"]) } : {},
			...isRecord(args["arguments"]) ? { arguments: args["arguments"] } : {},
			...args["timeout_ms"] !== void 0 ? { timeoutMs: Number(args["timeout_ms"]) } : {},
			...args["idempotency_key"] ? { idempotencyKey: String(args["idempotency_key"]) } : {}
		}, 12e4, signal);
		if (!res.ok && res.status !== 202 && res.status !== 401) throw new Error(`call_project_connector_tool failed (${res.status}): ${JSON.stringify(res.body)}`);
		return res.body;
	}
	throw new Error(`Unknown tool: ${name}`);
};
var makeRpcError = (message, code) => Object.assign(new Error(message), { code });
var readResourceByUri = async (uri, cfg, signal) => {
	if (uri === "openagents://conversations") {
		const data = await callMcpTool("list_conversations", { limit: 50 }, cfg, { signal });
		return {
			contents: [{
				uri,
				mimeType: "application/json",
				text: JSON.stringify(data, null, 2)
			}],
			ttlMs: 0,
			cacheScope: "private"
		};
	}
	if (uri === "openagents://hosts") {
		const data = await callMcpTool("list_desktop_hosts", {}, cfg, { signal });
		return {
			contents: [{
				uri,
				mimeType: "application/json",
				text: JSON.stringify(data, null, 2)
			}],
			ttlMs: 0,
			cacheScope: "private"
		};
	}
	if (uri === "openagents://projects") {
		const data = await callMcpTool("list_projects", {}, cfg, { signal });
		return {
			contents: [{
				uri,
				mimeType: "application/json",
				text: JSON.stringify(data, null, 2)
			}],
			ttlMs: 0,
			cacheScope: "private"
		};
	}
	if (uri.startsWith("openagents://conversations/")) {
		const cid = decodeURIComponent(uri.slice(27)).trim();
		if (!cid) throw new Error("conversationId is required");
		const data = await callMcpTool("get_conversation", {
			conversation_id: cid,
			limit: 200
		}, cfg, { signal });
		return {
			contents: [{
				uri,
				mimeType: "application/json",
				text: JSON.stringify(data, null, 2)
			}],
			ttlMs: 0,
			cacheScope: "private"
		};
	}
	const projMatch = /^openagents:\/\/projects\/([^/]+)\/(workspace|memory|prs|library|routines)$/.exec(uri);
	if (projMatch) {
		const pid = decodeURIComponent(projMatch[1] ?? "").trim();
		const section = projMatch[2];
		let data;
		if (section === "workspace") data = await callMcpTool("get_project_workspace", { project_id: pid }, cfg, { signal });
		else if (section === "memory") {
			const [mem, ledger, verification] = await Promise.all([
				callMcpTool("get_project_memory", { project_id: pid }, cfg, { signal }),
				callMcpTool("list_memory_facts", {
					scope: "project",
					project_id: pid,
					limit: 100
				}, cfg, { signal }).catch(() => null),
				callMcpTool("verify_memory_ledger", {
					scope: "project",
					project_id: pid
				}, cfg, { signal }).catch(() => null)
			]);
			data = {
				...mem,
				ledger,
				verification
			};
		} else if (section === "prs") data = await callMcpTool("list_project_prs", { project_id: pid }, cfg, { signal });
		else if (section === "library") data = await callMcpTool("list_project_library", { project_id: pid }, cfg, { signal });
		else data = await callMcpTool("list_project_routines", { project_id: pid }, cfg, { signal });
		return {
			contents: [{
				uri,
				mimeType: "application/json",
				text: JSON.stringify(data, null, 2)
			}],
			ttlMs: 0,
			cacheScope: "private"
		};
	}
	throw makeRpcError(`Resource not found: ${uri}`, -32002);
};
var getPromptByName = (name, argsRaw = {}) => {
	const args = isRecord(argsRaw) ? argsRaw : {};
	if (name === "delegate_task") {
		const goal = String(args["goal"] ?? "").trim();
		if (!goal) throw makeRpcError("goal argument is required", -32602);
		return {
			description: "Delegate an engineering task to OpenAgents",
			messages: [{
				role: "user",
				content: {
					type: "text",
					text: [
						"Delegate the following engineering goal via OpenAgents MCP:",
						`Goal: ${goal}`,
						...args["repo"] ? [`Repository: ${String(args["repo"])}`] : [],
						...args["host"] ? [`Preferred desktop host: ${String(args["host"])}`] : [],
						"Steps: create or reuse a conversation with send_message, poll tasks/get until complete, and report verified changes."
					].join("\n")
				}
			}]
		};
	}
	if (name === "debug_desktop_host") {
		const host = String(args["host"] ?? "").trim();
		if (!host) throw makeRpcError("host argument is required", -32602);
		return {
			description: "Diagnose a connected desktop host",
			messages: [{
				role: "user",
				content: {
					type: "text",
					text: [
						`Inspect connected desktop host '${host}' via OpenAgents MCP.`,
						...args["symptom"] ? [`Reported symptom: ${String(args["symptom"])}`] : [],
						"1. Call list_desktop_hosts to verify online status, active NIP-HOST grants, and admitted workspace roots.",
						"2. Run read-only diagnostic commands via desktop_exec strictly inside an admitted workspace root.",
						"3. Summarize findings and propose a fix before modifying files."
					].join("\n")
				}
			}]
		};
	}
	if (name === "project_triage") {
		const projectId = String(args["projectId"] ?? "").trim();
		if (!projectId) throw makeRpcError("projectId argument is required", -32602);
		return {
			description: "Triage an OpenAgents Project workspace",
			messages: [{
				role: "user",
				content: {
					type: "text",
					text: [
						`Triage OpenAgents Project '${projectId}' via OpenAgents MCP:`,
						...args["focus"] ? [`Focus area: ${String(args["focus"])}`] : [],
						`1. Read openagents://projects/${projectId}/workspace (or call get_project_workspace) to inspect active, waiting_on_user, and ready_for_review threads.`,
						"2. Review open PRs and CI status via list_project_prs (and sync_project_prs if GitHub is connected).",
						`3. Check openagents://projects/${projectId}/memory and verify_memory_ledger for key project facts and conflicts.`,
						"4. Summarize blockers, answer waiting threads with answer_project_thread, or dispatch follow-up work via project_coordinator_message."
					].join("\n")
				}
			}]
		};
	}
	throw makeRpcError(`Unknown prompt: ${name}`, -32602);
};
var handleTaskProxy = async (method, params, cfg, signal) => {
	const res = await mcpHttpRequest(`${cfg.origin}/mcp`, {
		method: "POST",
		headers: {
			accept: "application/json",
			"content-type": "application/json",
			"mcp-protocol-version": LATEST_PROTOCOL_VERSION,
			"mcp-method": method,
			...cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method,
			params: params ?? {}
		}),
		...signal ? { signal } : {}
	});
	const parsedJson = parseJsonSafe(res.text);
	const parsed = parsedJson.ok && isRecord(parsedJson.value) ? parsedJson.value : null;
	const parsedErr = parsed && isRecord(parsed["error"]) ? parsed["error"] : null;
	const errCode = parsedErr && typeof parsedErr["code"] === "number" ? parsedErr["code"] : -32603;
	if (!res.ok) throw makeRpcError(parsed && typeof parsed["error_description"] === "string" && parsed["error_description"] || parsedErr && typeof parsedErr["message"] === "string" && parsedErr["message"] || `HTTP ${res.status}`, errCode);
	if (parsedErr) throw makeRpcError(typeof parsedErr["message"] === "string" ? parsedErr["message"] : "Task error", errCode);
	return parsed ? parsed["result"] : void 0;
};
// src/standalone/openagents-mcp.ts
var inFlightRequests = new Map();
var negotiateProtocolVersion = (requested) => {
	if (typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)) return requested;
	return "2025-11-25";
};
var extractErrCode = (err, fallback) => isRecord(err) && typeof err["code"] === "number" ? err["code"] : fallback;
var handleJsonRpcMessage = async (msg, cfg, opts = {}) => {
	if (Array.isArray(msg)) return {
		jsonrpc: "2.0",
		id: null,
		error: {
			code: -32600,
			message: "Invalid Request: JSON-RPC batch arrays are not supported"
		}
	};
	if (!isRecord(msg)) return null;
	const hasId = Object.prototype.hasOwnProperty.call(msg, "id");
	const id = msg["id"];
	const method = msg["method"];
	const params = isRecord(msg["params"]) ? msg["params"] : void 0;
	if (hasId && id === null) return {
		jsonrpc: "2.0",
		id: null,
		error: {
			code: -32600,
			message: "Invalid Request: request id must not be null"
		}
	};
	if (hasId && typeof id !== "string" && (typeof id !== "number" || !Number.isFinite(id))) return {
		jsonrpc: "2.0",
		id: null,
		error: {
			code: -32600,
			message: "Invalid Request: request id must be a string or finite number"
		}
	};
	const isNotification = !hasId;
	const registry = opts.inFlight ?? inFlightRequests;
	const notify = typeof opts.notify === "function" ? opts.notify : null;
	if (method === "notifications/initialized") return null;
	if (method === "notifications/cancelled") {
		const reqId = params?.["requestId"];
		if (reqId !== void 0) {
			const ctrl = registry.get(String(reqId));
			if (ctrl) {
				ctrl.abort(new Error(String(params?.["reason"] || "Cancelled by client")));
				registry.delete(String(reqId));
			}
		}
		return null;
	}
	if (method === "server/discover") return {
		jsonrpc: "2.0",
		id,
		result: {
			_meta: { "io.modelcontextprotocol/serverInfo": SERVER_INFO },
			protocolVersion: LATEST_PROTOCOL_VERSION,
			capabilities: SERVER_CAPABILITIES,
			serverInfo: SERVER_INFO,
			instructions: SERVER_INSTRUCTIONS,
			ttlMs: 3e4,
			cacheScope: "private"
		}
	};
	if (method === "initialize") return {
		jsonrpc: "2.0",
		id,
		result: {
			protocolVersion: negotiateProtocolVersion(params?.["protocolVersion"]),
			capabilities: SERVER_CAPABILITIES,
			serverInfo: SERVER_INFO,
			instructions: SERVER_INSTRUCTIONS
		}
	};
	if (method === "ping") return {
		jsonrpc: "2.0",
		id,
		result: {}
	};
	if (method === "tools/list") return {
		jsonrpc: "2.0",
		id,
		result: {
			tools: MCP_TOOLS,
			ttlMs: 3e4,
			cacheScope: "private"
		}
	};
	if (method === "resources/list") return {
		jsonrpc: "2.0",
		id,
		result: {
			resources: MCP_RESOURCES,
			ttlMs: 1e4,
			cacheScope: "private"
		}
	};
	if (method === "resources/templates/list") return {
		jsonrpc: "2.0",
		id,
		result: {
			resourceTemplates: MCP_RESOURCE_TEMPLATES,
			ttlMs: 3e4,
			cacheScope: "private"
		}
	};
	if (method === "prompts/list") return {
		jsonrpc: "2.0",
		id,
		result: {
			prompts: MCP_PROMPTS,
			ttlMs: 3e4,
			cacheScope: "private"
		}
	};
	const reqController = new AbortController();
	const reqKey = hasId ? String(id) : null;
	if (reqKey !== null) registry.set(reqKey, reqController);
	if (opts.signal) {
		const parentSig = opts.signal;
		if (parentSig.aborted) reqController.abort(parentSig.reason);
		else parentSig.addEventListener("abort", () => reqController.abort(parentSig.reason), { once: true });
	}
	const progressToken = (params && isRecord(params["_meta"]) ? params["_meta"] : void 0)?.["progressToken"];
	const onProgress = notify && progressToken !== void 0 ? (progress, total, message) => {
		notify({
			jsonrpc: "2.0",
			method: "notifications/progress",
			params: {
				progressToken,
				progress,
				...total !== void 0 ? { total } : {},
				...message !== void 0 ? { message } : {}
			}
		});
	} : null;
	try {
		if (method === "tools/call") try {
			const result = await callMcpTool(String(params?.["name"] ?? ""), params?.["arguments"], cfg, {
				signal: reqController.signal,
				onProgress
			});
			return {
				jsonrpc: "2.0",
				id,
				result: {
					_meta: { "io.modelcontextprotocol/serverInfo": SERVER_INFO },
					resultType: "complete",
					content: [{
						type: "text",
						text: JSON.stringify(result, null, 2)
					}],
					structuredContent: result,
					isError: false
				}
			};
		} catch (err) {
			if (reqController.signal.aborted) return {
				jsonrpc: "2.0",
				id,
				error: {
					code: -32800,
					message: err instanceof Error ? err.message : "Request cancelled"
				}
			};
			return {
				jsonrpc: "2.0",
				id,
				result: {
					resultType: "complete",
					content: [{
						type: "text",
						text: err instanceof Error ? err.message : String(err)
					}],
					isError: true
				}
			};
		}
		if (method === "resources/read") try {
			const uri = String(params?.["uri"] ?? "").trim();
			if (!uri) return {
				jsonrpc: "2.0",
				id,
				error: {
					code: -32602,
					message: "uri is required"
				}
			};
			return {
				jsonrpc: "2.0",
				id,
				result: await readResourceByUri(uri, cfg, reqController.signal)
			};
		} catch (err) {
			return {
				jsonrpc: "2.0",
				id,
				error: {
					code: extractErrCode(err, -32603),
					message: err instanceof Error ? err.message : String(err)
				}
			};
		}
		if (method === "prompts/get") try {
			return {
				jsonrpc: "2.0",
				id,
				result: getPromptByName(String(params?.["name"] ?? "").trim(), params?.["arguments"] ?? {})
			};
		} catch (err) {
			return {
				jsonrpc: "2.0",
				id,
				error: {
					code: extractErrCode(err, -32602),
					message: err instanceof Error ? err.message : String(err)
				}
			};
		}
		if (method === "tasks/get" || method === "tasks/update" || method === "tasks/cancel") try {
			return {
				jsonrpc: "2.0",
				id,
				result: await handleTaskProxy(method, params, cfg, reqController.signal)
			};
		} catch (err) {
			return {
				jsonrpc: "2.0",
				id,
				error: {
					code: extractErrCode(err, -32603),
					message: err instanceof Error ? err.message : String(err)
				}
			};
		}
		if (isNotification) return null;
		return {
			jsonrpc: "2.0",
			id,
			error: {
				code: -32601,
				message: `Method not found: ${String(method)}`
			}
		};
	} finally {
		if (reqKey !== null) registry.delete(reqKey);
	}
};
var resolveRealPath = (p) => {
	try {
		return fs.realpathSync(p);
	} catch {
		return path.resolve(p);
	}
};
if (Boolean(process.argv[1]) && resolveRealPath(process.argv[1]) === resolveRealPath(new URL(import.meta.url).pathname)) {
	const cfg = resolveMcpConfig();
	const writeLine = (obj) => {
		process.stdout.write(`${JSON.stringify(obj)}\n`);
	};
	readline.createInterface({
		input: process.stdin,
		crlfDelay: Infinity
	}).on("line", (line) => {
		const trimmed = line.trim();
		if (!trimmed) return;
		const parsed = parseJsonSafe(trimmed);
		if (!parsed.ok) {
			writeLine({
				jsonrpc: "2.0",
				id: null,
				error: {
					code: -32700,
					message: "Parse error"
				}
			});
			return;
		}
		handleJsonRpcMessage(parsed.value, cfg, { notify: writeLine }).then((response) => {
			if (response) writeLine(response);
		});
	});
}
export { LATEST_PROTOCOL_VERSION, MCP_PROMPTS, MCP_RESOURCES, MCP_RESOURCE_TEMPLATES, MCP_TOOLS, SUPPORTED_PROTOCOL_VERSIONS, callMcpTool, handleJsonRpcMessage, resolveMcpConfig, resolveMcpConvexSession };
