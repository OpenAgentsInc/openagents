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
var SERVER_INSTRUCTIONS = "Manage OpenAgents Cloud conversations, Projects v2 workspaces (coordinator, threads, PRs, library, routines, hash-chained memory ledger, project MCP connectors), durable tasks, and connected desktop hosts.";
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
var MCP_TOOLS = [...[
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
], ...MCP_PROJECT_TOOLS];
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
// src/standalone/openagents-mcp/transport.ts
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
var syncTokenCache = /* @__PURE__ */ new Map();
var resolveMcpConvexSession = async (cfg, fetchImpl = fetch) => {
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
		const res = await fetchImpl(`${cfg.origin}/api/auth/sync-token`, {
			method: "POST",
			headers: {
				accept: "application/json",
				authorization: `Bearer ${cfg.token}`
			}
		});
		if (!res.ok) return null;
		const bodyRaw = await res.json().catch(() => null);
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
var combineAbortSignals = (parentSignal, timeoutMs) => {
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(/* @__PURE__ */ new Error("Request timed out")), timeoutMs);
	const onParentAbort = () => ctrl.abort(parentSignal?.reason ?? /* @__PURE__ */ new Error("Cancelled"));
	if (parentSignal) {
		if (parentSignal.aborted) onParentAbort();
		else parentSignal.addEventListener("abort", onParentAbort, { once: true });
	}
	return {
		signal: ctrl.signal,
		cleanup: () => {
			clearTimeout(timer);
			if (parentSignal) parentSignal.removeEventListener("abort", onParentAbort);
		}
	};
};
var convexHttpRequest = async (session, endpoint, fnPath, args = {}, timeoutMs = 3e4, parentSignal) => {
	const cleanArgs = {};
	for (const [k, v] of Object.entries(args ?? {})) if (v !== void 0) cleanArgs[k] = v;
	const { signal, cleanup } = combineAbortSignals(parentSignal, timeoutMs);
	try {
		const res = await fetch(`${session.convexUrl}/api/${endpoint}`, {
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
			signal
		});
		const text = await res.text();
		const parsed = parseJsonSafe(text);
		const doc = parsed.ok && isRecord(parsed.value) ? parsed.value : null;
		if (res.ok && doc && doc["status"] === "success") return {
			ok: true,
			value: doc["value"]
		};
		return {
			ok: false,
			status: res.status,
			error: doc && typeof doc["errorMessage"] === "string" && doc["errorMessage"] || text || `HTTP ${res.status}`
		};
	} finally {
		cleanup();
	}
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
	const { signal, cleanup } = combineAbortSignals(parentSignal, timeoutMs);
	try {
		const res = await fetch(`${cfg.origin}${pathname}`, {
			method,
			headers: {
				accept: "application/json",
				authorization: `Bearer ${cfg.token}`,
				...body !== void 0 ? { "content-type": "application/json" } : {}
			},
			...body !== void 0 ? { body: JSON.stringify(body) } : {},
			signal
		});
		const text = await res.text();
		const parsed = parseJsonSafe(text);
		const decoded = parsed.ok && isRecord(parsed.value) ? parsed.value : { raw: text };
		return {
			ok: res.ok,
			status: res.status,
			body: decoded
		};
	} finally {
		cleanup();
	}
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
		reject(signal.reason instanceof Error ? signal.reason : /* @__PURE__ */ new Error("Request cancelled"));
		return;
	}
	const onAbort = () => {
		clearTimeout(timer);
		reject(signal?.reason instanceof Error ? signal.reason : /* @__PURE__ */ new Error("Request cancelled"));
	};
	const timer = setTimeout(() => {
		if (signal) signal.removeEventListener("abort", onAbort);
		resolve();
	}, ms);
	if (signal) signal.addEventListener("abort", onAbort, { once: true });
});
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
	const res = await fetch(`${cfg.origin}/mcp`, {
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
	const parsedRaw = await res.json().catch(() => null);
	const parsed = isRecord(parsedRaw) ? parsedRaw : null;
	const parsedErr = parsed && isRecord(parsed["error"]) ? parsed["error"] : null;
	const errCode = parsedErr && typeof parsedErr["code"] === "number" ? parsedErr["code"] : -32603;
	if (!res.ok) throw makeRpcError(parsed && typeof parsed["error_description"] === "string" && parsed["error_description"] || parsedErr && typeof parsedErr["message"] === "string" && parsedErr["message"] || `HTTP ${res.status}`, errCode);
	if (parsedErr) throw makeRpcError(typeof parsedErr["message"] === "string" ? parsedErr["message"] : "Task error", errCode);
	return parsed ? parsed["result"] : void 0;
};
// src/standalone/openagents-mcp.ts
/**
* Zero-dependency dual-era stdio MCP server (`2026-07-28` + `2025-11-25` + `2024-11-05`)
* for programmatic control of OpenAgents Cloud chats, durable tasks, and connected desktops.
*/
var inFlightRequests = /* @__PURE__ */ new Map();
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
