/**
 * Layer 2/3 — OpenAgents Cloud RSI-as-a-Service RPC client (`/api/v1/invoke`) and `rsi_cloud` tool.
 *
 * Split out of `src/chat/rsiMode.ts` so v0.2 local-Psionic builds keep local RSI hillclimbing
 * while dead-code eliminating `openagentsAuth.ts` and all OpenAgents Cloud RSI endpoints.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { redactAtifContent } from "@openagentsinc/shared/atif-traces.ts"
import {
  DEFAULT_OPENAGENTS_ORIGIN,
  type OpenAgentsStoredAuth
} from "../auth/openagentsAuth.ts"
import type { WorkspaceTool, WorkspaceToolOutput } from "../tools/workspaceTools.ts"
import type { RsiCloudVerb, RsiLoopStore } from "./rsiMode.ts"

const CLOUD_VERB_TO_ACTION: Readonly<Record<RsiCloudVerb, string>> = {
  onboard: "openagents.rsi_chat.onboard",
  start: "openagents.rsi_chat.start",
  run_shift: "openagents.rsi.run_shift",
  status: "openagents.rsi_chat.status",
  pause: "openagents.rsi.pause",
  resume: "openagents.rsi.resume",
  set_cap: "openagents.rsi.set_cap",
  scorecard: "openagents.rsi.scorecard",
  mine_benchmark: "openagents.rsi.mine_benchmark"
}

function resolveCloudOrigin(auth: OpenAgentsStoredAuth | undefined): string {
  const envOrigin =
    process.env["OA_CONTROL_PLANE_ORIGIN"] ??
    process.env["OA_API_ORIGIN"] ??
    auth?.origin ??
    DEFAULT_OPENAGENTS_ORIGIN
  return envOrigin.replace(/\/api\/v1\/?$/i, "").replace(/\/+$/, "")
}

export interface InvokeOpenAgentsRsiActionOptions {
  readonly verb: RsiCloudVerb
  readonly input: Record<string, unknown>
  readonly auth: OpenAgentsStoredAuth | undefined
  readonly scope?: string | undefined
  readonly scopeId?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}

export type InvokeOpenAgentsRsiActionResult =
  | { readonly ok: true; readonly action: string; readonly result: Record<string, unknown> }
  | { readonly ok: false; readonly action: string; readonly error: string }

export async function invokeOpenAgentsRsiAction(
  options: InvokeOpenAgentsRsiActionOptions
): Promise<InvokeOpenAgentsRsiActionResult> {
  const action = CLOUD_VERB_TO_ACTION[options.verb]
  const token =
    options.auth?.accessToken ??
    process.env["OPENAGENTS_TOKEN"] ??
    process.env["OPENAGENTS_API_KEY"]
  if (!token || token.trim().length === 0) {
    return {
      ok: false,
      action,
      error:
        "Not logged in to OpenAgents Cloud. Run `/login` (or `psi login`) to call Cloud RSI actions."
    }
  }

  const origin = resolveCloudOrigin(options.auth)
  const fetchFn = options.fetchImpl ?? fetch
  const defaultTimeout =
    options.verb === "run_shift" ||
    options.verb === "onboard" ||
    options.verb === "mine_benchmark"
      ? 180_000
      : 30_000
  const timeoutMs = options.timeoutMs ?? defaultTimeout

  try {
    const res = await fetchFn(`${origin}/api/v1/invoke`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: `Bearer ${token.trim()}`
      },
      body: JSON.stringify({
        action,
        ...(options.scope ? { scope: options.scope } : {}),
        ...(options.scopeId ? { scope_id: options.scopeId } : {}),
        input: options.input,
        options: { version: 1 }
      }),
      signal: AbortSignal.timeout(timeoutMs)
    })
    const rawText = await res.text()
    const redactedText = redactAtifContent(rawText)
    let parsed: Record<string, unknown> = {}
    try {
      const obj: unknown = JSON.parse(redactedText)
      if (typeof obj === "object" && obj !== null && !Array.isArray(obj)) {
        parsed = obj as Record<string, unknown>
      }
    } catch {
      parsed = { raw: redactedText.slice(0, 1000) }
    }

    if (!res.ok) {
      const errField = parsed["error"]
      const errMsg =
        typeof errField === "object" &&
        errField !== null &&
        typeof (errField as Record<string, unknown>)["message"] === "string"
          ? String((errField as Record<string, unknown>)["message"])
          : typeof errField === "string"
            ? errField
            : typeof parsed["message"] === "string"
              ? parsed["message"]
              : `HTTP ${res.status}`
      return { ok: false, action, error: errMsg }
    }

    const resultObj =
      typeof parsed["result"] === "object" &&
      parsed["result"] !== null &&
      !Array.isArray(parsed["result"])
        ? (parsed["result"] as Record<string, unknown>)
        : parsed
    return { ok: true, action, result: resultObj }
  } catch (error) {
    return {
      ok: false,
      action,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

const CloudRsiArgsSchema = Schema.fromJsonString(
  Schema.Struct({
    verb: Schema.Literals([
      "onboard",
      "start",
      "run_shift",
      "status",
      "pause",
      "resume",
      "set_cap",
      "scorecard",
      "mine_benchmark"
    ]),
    loop_id: Schema.optionalKey(Schema.String),
    goal_statement: Schema.optionalKey(Schema.String),
    slug: Schema.optionalKey(Schema.String),
    title: Schema.optionalKey(Schema.String),
    template: Schema.optionalKey(Schema.String),
    monthly_cap_usd: Schema.optionalKey(Schema.Number),
    source: Schema.optionalKey(Schema.Literals(["git", "atif", "support"])),
    source_path: Schema.optionalKey(Schema.String),
    workspace_dir: Schema.optionalKey(Schema.String)
  })
)

export function createRsiCloudTool(options: {
  readonly store: RsiLoopStore
  readonly getCloudAuth: () => OpenAgentsStoredAuth | undefined
  readonly getCwd: () => string
}): WorkspaceTool {
  const { store, getCloudAuth, getCwd } = options

  return {
    name: "rsi_cloud",
    description:
      "Invoke live OpenAgents Cloud RSI-as-a-Service (`openagents.rsi.*` / `openagents.rsi_chat.*` via `/api/v1/invoke`): onboard a 3-split sealed benchmark, start/pause/resume autonomous cloud shifts, run a bounded 5-stage shift, inspect status/scorecard, update USD credit cap, or mine a cold-start git/ATIF/support benchmark.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        verb: {
          type: "string",
          enum: [
            "onboard",
            "start",
            "run_shift",
            "status",
            "pause",
            "resume",
            "set_cap",
            "scorecard",
            "mine_benchmark"
          ],
          description: "Cloud RSI action verb."
        },
        loop_id: { type: "string", description: "Cloud RSI loop ID or slug." },
        goal_statement: { type: "string", description: "Goal statement for `onboard`." },
        slug: { type: "string", description: "Optional loop slug for `onboard`." },
        title: { type: "string", description: "Optional loop title for `onboard`." },
        template: { type: "string", description: "Benchmark template T1..T6 for `onboard`." },
        monthly_cap_usd: { type: "number", description: "Monthly Cloud USD credit cap in dollars." },
        source: {
          type: "string",
          enum: ["git", "atif", "support"],
          description: "Benchmark mining source for `mine_benchmark`."
        },
        source_path: { type: "string", description: "Optional local path for `mine_benchmark`." },
        workspace_dir: { type: "string", description: "Workspace directory override." }
      },
      required: ["verb"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    summarizeArgs: (rawArgs) => {
      const dec = Schema.decodeOption(CloudRsiArgsSchema)(rawArgs.trim() || "{}")
      if (Option.isSome(dec)) {
        return dec.value.loop_id ? `${dec.value.verb} ${dec.value.loop_id}` : dec.value.verb
      }
      return "cloud"
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.promise(async () => {
        const decoded = Schema.decodeOption(CloudRsiArgsSchema)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            content: "Error: invalid JSON arguments for rsi_cloud.",
            preview: "invalid args"
          }
        }
        const args = decoded.value
        const input: Record<string, unknown> = {}
        if (args.loop_id) input["loopId"] = args.loop_id
        if (args.goal_statement) input["goalStatement"] = args.goal_statement
        if (args.slug) input["slug"] = args.slug
        if (args.title) input["title"] = args.title
        if (args.template) input["template"] = args.template
        if (args.monthly_cap_usd !== undefined && args.monthly_cap_usd > 0) {
          input["monthlyCapUsdMicros"] = Math.round(args.monthly_cap_usd * 1_000_000)
        }
        if (args.source) input["source"] = args.source
        if (args.source_path) input["sourcePath"] = args.source_path
        input["workspaceDir"] = args.workspace_dir ?? getCwd()

        const res = await invokeOpenAgentsRsiAction({
          verb: args.verb,
          input,
          auth: getCloudAuth()
        })
        if (!res.ok) {
          return {
            ok: false,
            content: `Cloud RSI error (${res.action}): ${res.error}`,
            preview: `error: ${res.error.slice(0, 60)}`
          }
        }
        const lid = typeof res.result["loopId"] === "string" ? res.result["loopId"] : undefined
        const lslug = typeof res.result["slug"] === "string" ? res.result["slug"] : undefined
        if (lid && store.getLoop()) {
          store.updateFields({ cloudLoopId: lid, ...(lslug ? { cloudSlug: lslug } : {}) })
        }
        return {
          ok: true,
          content: JSON.stringify({ ok: true, action: res.action, result: res.result }),
          preview: `${args.verb} ok${lid ? ` (${lid})` : ""}`
        }
      })
  }
}
