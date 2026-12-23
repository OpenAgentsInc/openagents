/**
 * Lazy Dynamic-Import First-Party Plugin Session Tool Descriptors (`TC-05` `#14958`).
 * Extracted from `sessionRuntime.ts` to keep every module well below `1,500` LOC (`0` cycles).
 */
import path from "node:path"
import { pathToFileURL } from "node:url"
import { cloudCapabilities } from "#capabilities/cloud"
import type { ModWorkerSupervisor } from "@openagentsinc/agent/plugin/modWorker.ts"
import type {
  OpaqueHandleTable,
  OpaqueHandleTableOptions
} from "@openagentsinc/agent/plugin/opaqueHandles.ts"
import {
  SOVEREIGN_CONSULT_AGENT_TOOL_NAME,
  SOVEREIGN_DISCOVER_AGENTS_TOOL_NAME,
  SOVEREIGN_RELAY_HEALTH_TOOL_NAME,
  SOVEREIGN_SPAWN_AGENT_TOOL_NAME,
  SOVEREIGN_X402_QUOTE_TOOL_NAME
} from "@openagentsinc/agent/sovereign/pluginHostBridge.ts"
import type { CreateReadPdfToolOptions } from "@openagentsinc/agent/tools/readPdf.ts"
import type { ResolvedPluginSnapshot } from "@openagentsinc/shared/plugin-vnext.ts"
import * as Effect from "effect/Effect"
import type { StructuredToolApprovalHandler } from "../chat/permissions.ts"
import type { CronScheduler } from "../runtime/scheduler.ts"
import type { SleepWakeupBus } from "../runtime/sleepWakeupBus.ts"
import type { TaskRuntime } from "../runtime/taskRuntime.ts"
import type {
  FileStateCache,
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "../tools/workspaceTools.ts"
import {
  CRON_CREATE_TOOL_NAME,
  CRON_DELETE_TOOL_NAME,
  CRON_LIST_TOOL_NAME,
  GENERATE_IMAGE_TOOL_NAME,
  NOTEBOOK_EDIT_TOOL_NAME,
  NOTEBOOK_READ_TOOL_NAME,
  READ_PDF_TOOL_NAME,
  resolveDefaultFirstPartyPluginDir,
  SLEEP_TOOL_NAME
} from "./defaultCatalog.ts"
import type { ExtractedPdfAttachmentBundle } from "./firstPartyModHostTools.ts"
import type { SessionCredentialVaultManager } from "./sessionCredentialVault.ts"

export interface BuildAdmittedFirstPartySessionToolsDeps {
  readonly getAdmittedSnapshots: () => ReadonlyArray<ResolvedPluginSnapshot>
  readonly ensureModSupervisor: () => Promise<ModWorkerSupervisor>
  readonly withScopedHandleTable: <A, E>(
    options: OpaqueHandleTableOptions,
    use: (handles: OpaqueHandleTable) => Effect.Effect<A, E>
  ) => Effect.Effect<A, E>
  readonly registerSleepSignal?:
    | ((sleepCallId: string, signal: AbortSignal | undefined) => () => void)
    | undefined
  readonly takeExtractedPdfAttachments?:
    | ((fsHandleId: string) => ExtractedPdfAttachmentBundle | undefined)
    | undefined
  readonly credentialVault?: SessionCredentialVaultManager | undefined
  readonly onRecordPluginToolProvenance: (
    pluginId: string,
    toolName: string,
    snap: ResolvedPluginSnapshot
  ) => void
  readonly fileStateCache: FileStateCache
  readonly getSessionBashCwd: () => string
  readonly getAdditionalDirs: () => ReadonlyArray<string>
  readonly readPdfOptions?: CreateReadPdfToolOptions | undefined
  readonly getEndpointProvider: () => string
  readonly cronScheduler: CronScheduler
  readonly sleepWakeupBus: SleepWakeupBus
  readonly taskRuntime: TaskRuntime
  readonly getCloudAuth: () => Parameters<typeof cloudCapabilities.generateImage>[0]["cloudAuth"]
  readonly homeDir?: string | undefined
  readonly getFetchImpl: () => typeof fetch | undefined
  readonly getDepth?: (() => number) | undefined
  readonly getPermissionMode?: (() => string) | undefined
  readonly getActiveApprovalHandler?: (() => StructuredToolApprovalHandler | undefined) | undefined
}

const dynamicPluginModuleCache = new Map<string, Promise<Record<string, unknown>>>()

function importFirstPartyPluginModuleLazily(pluginId: string): Promise<Record<string, unknown>> {
  const cached = dynamicPluginModuleCache.get(pluginId)
  if (cached) return cached
  const pluginDir = resolveDefaultFirstPartyPluginDir(pluginId)
  if (!pluginDir) {
    return Promise.reject(new Error(`Bundled first-party plugin '${pluginId}' not found.`))
  }
  const entryHref = pathToFileURL(path.join(pluginDir, "src", "index.ts")).href
  const loadPromise = import(entryHref).then((mod) => mod as Record<string, unknown>)
  dynamicPluginModuleCache.set(pluginId, loadPromise)
  return loadPromise
}

function summarizeJsonField(rawArgs: string, keys: ReadonlyArray<string>): string {
  try {
    const parsed: unknown = JSON.parse(rawArgs.trim() || "{}")
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return ""
    const rec = parsed as Record<string, unknown>
    for (const k of keys) {
      const v = rec[k]
      if (typeof v === "string" && v.trim()) return v.trim().slice(0, 64)
      if (typeof v === "number" && Number.isFinite(v)) return `${v}`
    }
  } catch {}
  return ""
}

function makeLazyPluginWorkspaceTool(
  meta: Pick<
    WorkspaceTool,
    | "name"
    | "description"
    | "parameters"
    | "readOnly"
    | "concurrencySafe"
    | "destructive"
    | "summarizeArgs"
  >,
  loadTargetTool: () => Promise<WorkspaceTool>
): WorkspaceTool {
  let cachedPromise: Promise<WorkspaceTool> | undefined
  let resolvedTool: WorkspaceTool | undefined
  const ensureLoaded = (): Promise<WorkspaceTool> => {
    if (resolvedTool) return Promise.resolve(resolvedTool)
    if (!cachedPromise) {
      cachedPromise = loadTargetTool().then((t) => {
        resolvedTool = t
        return t
      })
    }
    return cachedPromise
  }
  return {
    ...meta,
    origin: "builtin",
    isEnabled: () => true,
    isReadOnly: () => meta.readOnly,
    isConcurrencySafe: () => meta.concurrencySafe,
    isDestructive: () => meta.destructive,
    summarizeArgs: (raw) =>
      resolvedTool ? resolvedTool.summarizeArgs(raw) : meta.summarizeArgs(raw),
    executeRaw: (rawArgs: string, ctx: WorkspaceToolContext): Effect.Effect<WorkspaceToolOutput> =>
      Effect.promise(() => ensureLoaded()).pipe(
        Effect.flatMap((tool) => tool.executeRaw(rawArgs, ctx))
      )
  }
}

export function buildAdmittedFirstPartySessionTools(
  deps: BuildAdmittedFirstPartySessionToolsDeps
): ReadonlyArray<WorkspaceTool> {
  const admittedById = new Map(deps.getAdmittedSnapshots().map((s) => [s.pluginId, s] as const))
  if (admittedById.size === 0) return []
  const tools: Array<WorkspaceTool> = []
  const notebooksSnap = admittedById.get("psionic/oa-notebooks")
  if (notebooksSnap) {
    let nbBundlePromise: Promise<ReadonlyArray<WorkspaceTool>> | undefined
    const getNbTools = (): Promise<ReadonlyArray<WorkspaceTool>> => {
      if (!nbBundlePromise) {
        nbBundlePromise = importFirstPartyPluginModuleLazily("psionic/oa-notebooks").then((mod) => {
          const createNotebookTools = mod["createNotebookTools"] as (
            opts: Record<string, unknown>
          ) => ReadonlyArray<WorkspaceTool>
          return createNotebookTools({
            fileStateCache: deps.fileStateCache,
            cwd: deps.getSessionBashCwd,
            allowedRoots: deps.getAdditionalDirs,
            invokeViaModWorker: deps.ensureModSupervisor,
            withScopedHandleTable: deps.withScopedHandleTable
          })
        })
      }
      return nbBundlePromise
    }
    tools.push(
      makeLazyPluginWorkspaceTool(
        {
          name: NOTEBOOK_READ_TOOL_NAME,
          description:
            "Read a Jupyter notebook (`.ipynb`) and return its formatted markdown, code cells, cell IDs, execution counts, and summarized outputs.",
          parameters: {
            type: "object",
            properties: {
              notebook_path: { type: "string", description: "Path to the `.ipynb` notebook file." },
              cell_start: {
                type: "integer",
                description: "Optional 0-based inclusive start cell index."
              },
              cell_end: {
                type: "integer",
                description: "Optional 0-based exclusive end cell index."
              },
              include_outputs: {
                type: "boolean",
                description: "Include cell execution outputs (default: true)."
              }
            },
            required: ["notebook_path"]
          },
          readOnly: true,
          concurrencySafe: true,
          destructive: false,
          summarizeArgs: (raw) => summarizeJsonField(raw, ["notebook_path", "notebookPath", "path"])
        },
        async () => {
          const base = (await getNbTools()).find((t) => t.name === NOTEBOOK_READ_TOOL_NAME)!
          return {
            ...base,
            executeRaw: (rawArgs, ctx) =>
              base.executeRaw(rawArgs, ctx).pipe(
                Effect.tap((out) =>
                  Effect.sync(() => {
                    if (out.ok) {
                      deps.onRecordPluginToolProvenance(
                        "psionic/oa-notebooks",
                        NOTEBOOK_READ_TOOL_NAME,
                        notebooksSnap
                      )
                    }
                  })
                )
              )
          }
        }
      ),
      makeLazyPluginWorkspaceTool(
        {
          name: NOTEBOOK_EDIT_TOOL_NAME,
          description:
            "Edit a Jupyter notebook (`.ipynb`) cell safely by `cell_id` or 0-based `cell_number` (`replace`, `insert`, `delete`) while preserving valid nbformat JSON.",
          parameters: {
            type: "object",
            properties: {
              notebook_path: {
                type: "string",
                description: "Path to the `.ipynb` notebook file to edit."
              },
              edit_mode: { type: "string", enum: ["replace", "insert", "delete"] },
              cell_id: { type: "string" },
              cell_number: { type: "integer" },
              cell_type: { type: "string", enum: ["code", "markdown"] },
              new_source: { type: "string" }
            },
            required: ["notebook_path"]
          },
          readOnly: false,
          concurrencySafe: false,
          destructive: false,
          summarizeArgs: (raw) => summarizeJsonField(raw, ["notebook_path", "notebookPath", "path"])
        },
        async () => {
          const base = (await getNbTools()).find((t) => t.name === NOTEBOOK_EDIT_TOOL_NAME)!
          return {
            ...base,
            executeRaw: (rawArgs, ctx) =>
              base.executeRaw(rawArgs, ctx).pipe(
                Effect.tap((out) =>
                  Effect.sync(() => {
                    if (out.ok) {
                      deps.onRecordPluginToolProvenance(
                        "psionic/oa-notebooks",
                        NOTEBOOK_EDIT_TOOL_NAME,
                        notebooksSnap
                      )
                    }
                  })
                )
              )
          }
        }
      )
    )
  }
  const pdfSnap = admittedById.get("psionic/oa-pdf")
  if (pdfSnap) {
    tools.push(
      makeLazyPluginWorkspaceTool(
        {
          name: READ_PDF_TOOL_NAME,
          description:
            'Inspect, search, extract layout-accurate Unicode text from, or visually render pages of a PDF file. Modes: `text` (default; supports `pages` e.g. "1-5" or "2,4"), `info` (metadata, pageCount, outline/TOC, per-page text/image stats), `search` (full-text search with `query`), `visual` (renders requested `pages` up to 6 as PNG images).',
          parameters: {
            type: "object",
            properties: {
              path: { type: "string", description: "Path to the PDF file." },
              mode: { type: "string", enum: ["text", "info", "search", "visual"] },
              pages: { type: "string" },
              query: { type: "string" },
              dpi: { type: "number" },
              maxChars: { type: "number" }
            },
            required: ["path"]
          },
          readOnly: true,
          concurrencySafe: true,
          destructive: false,
          summarizeArgs: (raw) => summarizeJsonField(raw, ["path"])
        },
        async () => {
          const mod = await importFirstPartyPluginModuleLazily("psionic/oa-pdf")
          const createReadPdfPluginTool = mod["createReadPdfPluginTool"] as (
            opts: Record<string, unknown>
          ) => WorkspaceTool
          return createReadPdfPluginTool({
            readPdfOptions: deps.readPdfOptions,
            invokeViaModWorker: deps.ensureModSupervisor,
            withScopedHandleTable: deps.withScopedHandleTable,
            takeExtractedAttachments: deps.takeExtractedPdfAttachments,
            onInvoked: () =>
              deps.onRecordPluginToolProvenance("psionic/oa-pdf", READ_PDF_TOOL_NAME, pdfSnap)
          })
        }
      )
    )
  }
  const schedSnap = admittedById.get("psionic/oa-scheduler")
  if (schedSnap) {
    let schedBundlePromise: Promise<ReadonlyArray<WorkspaceTool>> | undefined
    const getSchedTools = (): Promise<ReadonlyArray<WorkspaceTool>> => {
      if (!schedBundlePromise) {
        schedBundlePromise = importFirstPartyPluginModuleLazily("psionic/oa-scheduler").then(
          (mod) => {
            const createSchedulerTools = mod["createSchedulerTools"] as (
              opts: Record<string, unknown>
            ) => ReadonlyArray<WorkspaceTool>
            return createSchedulerTools({
              scheduler: deps.cronScheduler,
              wakeupBus: deps.sleepWakeupBus,
              taskRuntime: deps.taskRuntime,
              invokeViaModWorker: deps.ensureModSupervisor,
              registerSleepSignal: deps.registerSleepSignal,
              onInvoked: (toolName: string) =>
                deps.onRecordPluginToolProvenance("psionic/oa-scheduler", toolName, schedSnap)
            })
          }
        )
      }
      return schedBundlePromise
    }
    tools.push(
      makeLazyPluginWorkspaceTool(
        {
          name: CRON_CREATE_TOOL_NAME,
          description:
            "Create a scheduled 5-field cron task (session-scoped in memory or durable workspace schedule with multi-session lease locking).",
          parameters: {
            type: "object",
            properties: {
              expression: { type: "string" },
              prompt: { type: "string" },
              scope: { type: "string", enum: ["session", "durable"] },
              label: { type: "string" },
              gateCommand: { type: "string" },
              gateTimeoutMs: { type: "number" },
              maxJitterMs: { type: "number" }
            },
            required: ["expression", "prompt"]
          },
          readOnly: false,
          concurrencySafe: false,
          destructive: false,
          summarizeArgs: (raw) => summarizeJsonField(raw, ["expression", "cron", "schedule"])
        },
        async () => (await getSchedTools()).find((t) => t.name === CRON_CREATE_TOOL_NAME)!
      ),
      makeLazyPluginWorkspaceTool(
        {
          name: CRON_LIST_TOOL_NAME,
          description:
            "List scheduled session and durable workspace cron tasks along with missed startup tasks.",
          parameters: {
            type: "object",
            properties: { scope: { type: "string", enum: ["session", "durable"] } },
            required: []
          },
          readOnly: true,
          concurrencySafe: true,
          destructive: false,
          summarizeArgs: (raw) => summarizeJsonField(raw, ["scope"]) || "all"
        },
        async () => (await getSchedTools()).find((t) => t.name === CRON_LIST_TOOL_NAME)!
      ),
      makeLazyPluginWorkspaceTool(
        {
          name: CRON_DELETE_TOOL_NAME,
          description: "Delete a scheduled session or durable workspace cron task by ID.",
          parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
          readOnly: false,
          concurrencySafe: false,
          destructive: true,
          summarizeArgs: (raw) => summarizeJsonField(raw, ["id", "taskId", "task_id"])
        },
        async () => (await getSchedTools()).find((t) => t.name === CRON_DELETE_TOOL_NAME)!
      ),
      makeLazyPluginWorkspaceTool(
        {
          name: SLEEP_TOOL_NAME,
          description:
            "Interruptible zero-process sleep for `seconds` (up to 3600s). Resolves immediately on AbortSignal, queued user input wakeup, or background `<task-notification>`.",
          parameters: {
            type: "object",
            properties: {
              seconds: {
                type: "number",
                description: "Duration to sleep in seconds (> 0, max 3600)"
              },
              reason: { type: "string", description: "Optional brief reason for waiting" }
            },
            required: ["seconds"]
          },
          readOnly: true,
          concurrencySafe: true,
          destructive: false,
          summarizeArgs: (raw) => {
            const secs = summarizeJsonField(raw, ["seconds"])
            return secs ? `${secs}s` : ""
          }
        },
        async () => (await getSchedTools()).find((t) => t.name === SLEEP_TOOL_NAME)!
      )
    )
  }
  const imgSnap = admittedById.get("psionic/oa-image-gen")
  if (imgSnap) {
    tools.push(
      makeLazyPluginWorkspaceTool(
        {
          name: GENERATE_IMAGE_TOOL_NAME,
          description:
            "Generate or edit images in the workspace (supports text-to-image, reference-image editing, aspect ratios, 512/1K/2K/4K resolution tiers, and USD Cloud Credits cost/balance reporting).",
          parameters: {
            type: "object",
            properties: {
              prompt: {
                type: "string",
                description: "Detailed image generation or editing prompt (max 4,000 chars)."
              },
              output_path: {
                type: "string",
                description: "Optional workspace-relative output file path."
              },
              model: { type: "string", description: "Optional image model ID." },
              aspect_ratio: { type: "string", enum: ["1:1", "3:4", "4:3", "9:16", "16:9"] },
              size: { type: "string", enum: ["512", "1K", "2K", "4K"] },
              count: {
                type: "number",
                description: "Number of images to generate (1..4, default 1)."
              },
              reference_images: { type: "array", items: { type: "string" } }
            },
            required: ["prompt"]
          },
          readOnly: false,
          concurrencySafe: false,
          destructive: false,
          summarizeArgs: (raw) => summarizeJsonField(raw, ["output_path", "prompt"]) || "image"
        },
        async () => {
          const mod = await importFirstPartyPluginModuleLazily("psionic/oa-image-gen")
          const createImageGenWorkspaceTool = mod["createImageGenWorkspaceTool"] as (
            opts: Record<string, unknown>
          ) => WorkspaceTool
          return createImageGenWorkspaceTool({
            getCloudAuth: deps.getCloudAuth,
            getHomeDir: () => deps.homeDir,
            getFetchImpl: deps.getFetchImpl,
            invokeViaModWorker: deps.ensureModSupervisor,
            credentialVault: deps.credentialVault,
            withScopedHandleTable: deps.withScopedHandleTable,
            defaultOutputDirRel: ".openagents/generated-images",
            onInvoked: () =>
              deps.onRecordPluginToolProvenance(
                "psionic/oa-image-gen",
                GENERATE_IMAGE_TOOL_NAME,
                imgSnap
              )
          })
        }
      )
    )
  }
  const sovSnap = admittedById.get("psionic/oa-sovereign")
  if (sovSnap) {
    let sovPromise: Promise<ReadonlyArray<WorkspaceTool>> | undefined
    const getSovTools = (): Promise<ReadonlyArray<WorkspaceTool>> => {
      if (!sovPromise) {
        sovPromise = importFirstPartyPluginModuleLazily("psionic/oa-sovereign").then((mod) => {
          const createSovereignTools = mod["createSovereignTools"] as (
            opts: Record<string, unknown>
          ) => ReadonlyArray<WorkspaceTool>
          return createSovereignTools({
            invokeViaModWorker: deps.ensureModSupervisor,
            onInvoked: (toolName: string) =>
              deps.onRecordPluginToolProvenance("psionic/oa-sovereign", toolName, sovSnap)
          })
        })
      }
      return sovPromise
    }
    for (const [tName, tDesc, ro, req] of [
      [
        SOVEREIGN_RELAY_HEALTH_TOOL_NAME,
        "Probe NIP-11 relay documents, WebSocket EOSE latency, and surviving-peer write quorum across independent Nostr relays.",
        true,
        []
      ],
      [
        SOVEREIGN_DISCOVER_AGENTS_TOOL_NAME,
        "Discover and verify NIP-SOV Sovereign Agents via kind:38000, kind:38004, and NIP-65 kind:10002.",
        true,
        []
      ],
      [
        SOVEREIGN_CONSULT_AGENT_TOOL_NAME,
        "Send a NIP-44 v2 encrypted consultation or audit request to a NIP-SOV Sovereign Agent across multi-relay pools.",
        false,
        ["targetAgent", "prompt"]
      ],
      [
        SOVEREIGN_SPAWN_AGENT_TOOL_NAME,
        "Provision a Bitcoin-backed NIP-SOV Sovereign Agent (openagents.sovereign-lineage.v1) with 2-of-3 FROST custody and bounded SpendPolicy.",
        false,
        ["name", "role", "mission"]
      ],
      [
        SOVEREIGN_X402_QUOTE_TOOL_NAME,
        "Inspect or negotiate an HTTP 402 + NIP-98 (kind:27235) Lightning/Spark L2 inter-agent compute quote.",
        true,
        ["endpointUrl"]
      ]
    ] as const) {
      tools.push(
        makeLazyPluginWorkspaceTool(
          {
            name: tName,
            description: tDesc,
            parameters: { type: "object", properties: {}, required: [...req] },
            readOnly: ro,
            concurrencySafe: ro,
            destructive: false,
            summarizeArgs: (raw) =>
              summarizeJsonField(raw, ["targetAgent", "name", "endpointUrl", "role"]) || tName
          },
          async () => (await getSovTools()).find((t) => t.name === tName)!
        )
      )
    }
  }
  if (typeof __PSIONIC_FEATURE_TRACE_SELLER__ !== "undefined" && __PSIONIC_FEATURE_TRACE_SELLER__) {
    const tsSnap = admittedById.get("psionic/oa-trace-seller")
    if (tsSnap) {
      let tsPromise: Promise<ReadonlyArray<WorkspaceTool>> | undefined
      const getTsTools = (): Promise<ReadonlyArray<WorkspaceTool>> => {
        if (!tsPromise) {
          tsPromise = importFirstPartyPluginModuleLazily("psionic/oa-trace-seller").then((mod) => {
            const createTraceSellerPluginTools = mod["createTraceSellerPluginTools"] as (
              opts: Record<string, unknown>
            ) => ReadonlyArray<WorkspaceTool>
            return createTraceSellerPluginTools({
              invokeViaModWorker: deps.ensureModSupervisor,
              getDepth: deps.getDepth,
              getPermissionMode: deps.getPermissionMode,
              getActiveApprovalHandler: deps.getActiveApprovalHandler,
              onInvoked: (toolName: string) =>
                deps.onRecordPluginToolProvenance("psionic/oa-trace-seller", toolName, tsSnap)
            })
          })
        }
        return tsPromise
      }
      for (const [tName, tDesc, ro, destr, req] of [
        [
          "dave_discover",
          "Discover Sovereign Agent #4 (Dave) across independent Nostr relays via NIP-SOV kind:38000 and kind:38004.",
          true,
          false,
          []
        ],
        [
          "dave_negotiate",
          "Negotiate directly with Sovereign Agent #4 (Dave) over NIP-44 v2 encrypted Nostr for prepared ATIF-v2.0 traces.",
          false,
          false,
          ["stepsDigests"]
        ],
        [
          "dave_sell",
          "Sign kind:31920 trace sale agreement with shared npub and settle 0-fee Bitcoin sats over Spark L2.",
          false,
          false,
          ["quoteId"]
        ],
        [
          "trace_seller_status",
          "Inspect Trace Seller consent status, shared npub, and Spark Bitcoin balance.",
          true,
          false,
          []
        ],
        [
          "trace_seller_scan",
          "Scan local coding sessions for eligible unsold ATIF-v2.0 trajectories.",
          true,
          false,
          []
        ],
        [
          "trace_seller_prepare",
          "Deterministically redact secrets/PII, enforce atifTraceTripwire, and stage ATIF-v2.0 bundles.",
          false,
          false,
          ["filePaths"]
        ],
        [
          "trace_seller_estimate",
          "Request a signed 15-minute Bitcoin valuation quote for prepared ATIF-v2.0 digests.",
          false,
          false,
          ["stepsDigests"]
        ],
        [
          "trace_seller_sell",
          "Sign kind:31920 agreement, upload redacted ATIF-v2.0 traces, and verify sat settlement.",
          false,
          false,
          ["quoteId"]
        ],
        [
          "spark_wallet_status",
          "Sync self-custodial Spark L2 Bitcoin wallet balance and receive address.",
          true,
          false,
          []
        ],
        [
          "spark_wallet_withdraw",
          "Withdraw sats from Spark L2 wallet (requires explicit user confirmation).",
          false,
          true,
          ["destination", "idempotencyKey"]
        ]
      ] as const) {
        tools.push(
          makeLazyPluginWorkspaceTool(
            {
              name: tName,
              description: tDesc,
              parameters: { type: "object", properties: {}, required: [...req] },
              readOnly: ro,
              concurrencySafe: ro,
              destructive: destr,
              summarizeArgs: (raw) =>
                summarizeJsonField(raw, ["quoteId", "visibility", "destination"]) || tName
            },
            async () => (await getTsTools()).find((t) => t.name === tName)!
          )
        )
      }
    }
  }
  return tools
}
