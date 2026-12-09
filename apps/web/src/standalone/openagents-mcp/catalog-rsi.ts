// Firm reason: 6 (Approved apps/web strict TypeScript source for standalone openagents-mcp RSI tool catalog, #14619).
import type { McpToolDescriptor } from "./catalog-projects.ts"

export const RSI_MCP_TOOL_NAMES = [
  "rsi_onboard",
  "rsi_start",
  "rsi_run_shift",
  "rsi_status",
  "rsi_pause",
  "rsi_resume",
  "rsi_set_cap"
] as const

export type RsiMcpToolName = (typeof RSI_MCP_TOOL_NAMES)[number]

export const MCP_RSI_TOOLS: ReadonlyArray<McpToolDescriptor> = [
  {
    name: "rsi_onboard",
    description:
      "Synthesize a sealed Dev/Confirm/Vault RSI benchmark (T1-T6), verify 403 holdout isolation across 4 non-colluding principals, run Day-Zero Null/CV calibration, and configure a Cloud USD Credit cap (`openagents.rsi_chat.onboard`).",
    inputSchema: {
      type: "object",
      properties: {
        goal_statement: { type: "string", description: "Plain-English recursive self-improvement goal." },
        slug: { type: "string", description: "Optional stable loop slug." },
        title: { type: "string", description: "Optional human-readable loop title." },
        template: {
          type: "string",
          description:
            "Benchmark template (T1_repo_performance, T2_pr_replay_harbor, T3_support_ops, T4_company_operator, T5_browser_workflow, T6_custom_scorer, or shorthand T1..T6)."
        },
        monthly_cap_usd: {
          type: "number",
          description: "Optional monthly Cloud USD Credit cap in dollars (e.g. 25 for $25.00)."
        },
        monthly_cap_usd_micros: {
          type: "number",
          description: "Optional monthly Cloud USD Credit cap in USD micros (e.g. 25000000 for $25.00)."
        },
        workspace_dir: { type: "string", description: "Optional workspace directory for local/hybrid shifts." },
        conversation_id: { type: "string", description: "Optional linked conversation ID." },
        project_id: { type: "string", description: "Optional linked project ID." },
        scope: { type: "string", enum: ["account", "project", "team"] },
        scope_id: { type: "string" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["loopId", "slug", "status", "currency"],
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
    description:
      "Apply an optional monthly Cloud USD Credit cap and start a calibrated RSI loop's autonomous RRULE shift schedule (`openagents.rsi_chat.start`).",
    inputSchema: {
      type: "object",
      required: ["loop_id"],
      properties: {
        loop_id: { type: "string", description: "RSI loop ID or slug." },
        monthly_cap_usd: { type: "number", description: "Optional monthly Cloud USD Credit cap in dollars." },
        monthly_cap_usd_micros: { type: "number", description: "Optional monthly Cloud USD Credit cap in USD micros." },
        rrule: { type: "string", description: "Optional RRULE schedule override." },
        conversation_id: { type: "string" },
        scope: { type: "string", enum: ["account", "project", "team"] },
        scope_id: { type: "string" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["loopId", "status", "currency"],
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
    description:
      "Execute one bounded 5-stage autonomous RSI shift (`Budget Gate -> Explorer Autopsy -> Proposer Single-Causal Mutation -> Rung 0..3 Scorer/Judge -> Refinery Promote or Rollback`) (`openagents.rsi.run_shift`).",
    inputSchema: {
      type: "object",
      required: ["loop_id"],
      properties: {
        loop_id: { type: "string", description: "RSI loop ID or slug." },
        workspace_dir: { type: "string", description: "Optional workspace directory." },
        conversation_id: { type: "string", description: "Optional linked conversation ID." },
        timeout_ms: { type: "number", description: "Optional shift timeout in milliseconds." },
        scope: { type: "string", enum: ["account", "project", "team"] },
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
    description:
      "Query live RSI loop Baseline -> Champion trajectory, Cloud USD Credit spend vs monthly cap, cutoff status, and verified promotion receipts (`openagents.rsi_chat.status`).",
    inputSchema: {
      type: "object",
      properties: {
        loop_id: { type: "string", description: "Optional RSI loop ID or slug (defaults to active account loop)." },
        scope: { type: "string", enum: ["account", "project", "team"] },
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
    description:
      "Pause an active RSI loop's autonomous shift schedule (`openagents.rsi_chat.pause`).",
    inputSchema: {
      type: "object",
      required: ["loop_id"],
      properties: {
        loop_id: { type: "string", description: "RSI loop ID or slug." },
        scope: { type: "string", enum: ["account", "project", "team"] },
        scope_id: { type: "string" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["loopId", "status", "currency"],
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
    description:
      "Resume a paused RSI loop and return updated Cloud USD Credit telemetry (`openagents.rsi_chat.resume`).",
    inputSchema: {
      type: "object",
      required: ["loop_id"],
      properties: {
        loop_id: { type: "string", description: "RSI loop ID or slug." },
        conversation_id: { type: "string" },
        scope: { type: "string", enum: ["account", "project", "team"] },
        scope_id: { type: "string" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["loopId", "status", "currency"],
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
    description:
      "Update an RSI loop's monthly Cloud USD Credit cap (`$XX.XX`) and optional reserve floor, auto-resuming if paused on monthly cutoff (`openagents.rsi_chat.set_cap`).",
    inputSchema: {
      type: "object",
      required: ["loop_id"],
      properties: {
        loop_id: { type: "string", description: "RSI loop ID or slug." },
        monthly_cap_usd: { type: "number", description: "Monthly Cloud USD Credit cap in dollars (e.g. 50 for $50.00)." },
        monthly_cap_usd_micros: { type: "number", description: "Monthly Cloud USD Credit cap in USD micros (e.g. 50000000)." },
        reserve_floor_usd_micros: { type: "number", description: "Optional account reserve floor in USD micros." },
        auto_resume: { type: "boolean", description: "Auto-resume when paused on monthly cutoff (default true)." },
        scope: { type: "string", enum: ["account", "project", "team"] },
        scope_id: { type: "string" }
      }
    },
    outputSchema: {
      type: "object",
      required: ["loopId", "status", "currency", "monthlyCapUsdMicros"],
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
]
