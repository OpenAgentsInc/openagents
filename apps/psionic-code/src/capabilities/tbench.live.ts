/**
 * Live `#capabilities/tbench` adapter resolved under `--conditions=psionic-dev-tbench`
 * (local dev/eval hillclimbing, `test:dev`, and `test:cloud`).
 *
 * Lazily loads `psionic/oa-containers` via runtime `await import(...)` only when an active
 * container binding executes a container-routed tool (`0` static `plugins/first-party/*` imports).
 */
import path from "node:path"
import { pathToFileURL } from "node:url"
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import {
  buildTBenchArgPopoverItems,
  detectTBenchArgTrigger
} from "@openagentsinc/shared/composer-tbench.ts"
import * as Effect from "effect/Effect"
import { PsionicTBenchController } from "../chat/tbench.ts"
import {
  CONTAINER_LOGS_TOOL_NAME,
  READ_IMAGE_TOOL_NAME,
  resolveDefaultFirstPartyPluginDir,
  VNC_ACTION_TOOL_NAME,
  VNC_SCREENSHOT_TOOL_NAME
} from "../plugins/defaultCatalog.ts"
import {
  CONTAINER_FINALIZE_CUE,
  CONTAINER_SUPPRESS_TMP_SELFTEST_CUE,
  ContainerSelftestTelemetryTracker,
  DEFAULT_CONTAINER_TACTIC_PROFILE,
  collectContainerVerificationEvidence,
  computeElapsedFraction,
  evaluateContainerPhaseTactic,
  evaluateDeterministicWrapUpSignal,
  judgeContainerRequirementsWithDedup,
  parseContainerTacticProfile,
  parseTurnBudgetMsFromEnv,
  tacticEnablesHybridDelegate,
  tacticEnablesPhaseEffort,
  tacticEnablesVerifyRepair
} from "../systemone/containerTactics.ts"
import type { WorkspaceTool, WorkspaceToolContext, WorkspaceToolOutput } from "../tools/workspaceTools.ts"
import type { TBenchCapabilities } from "./tbench.types.ts"

interface LoadedOaContainersModule {
  readonly wrapWorkspaceToolsForContainer: (
    tools: ReadonlyArray<WorkspaceTool>,
    getBinding: () => SessionContainerBinding | null
  ) => ReadonlyArray<WorkspaceTool>
  readonly createContainerReadImageTool: (getBinding: () => SessionContainerBinding | null) => WorkspaceTool
  readonly createContainerLogsTool: (getBinding: () => SessionContainerBinding | null) => WorkspaceTool
  readonly createContainerVncScreenshotTool: (getBinding: () => SessionContainerBinding | null) => WorkspaceTool
  readonly createContainerVncActionTool: (getBinding: () => SessionContainerBinding | null) => WorkspaceTool
  readonly resetContainerBashSpillCounter: (containerName?: string) => void
}

let cachedContainersMod: LoadedOaContainersModule | undefined
let containersLoadPromise: Promise<LoadedOaContainersModule> | undefined

function loadOaContainersModule(): Promise<LoadedOaContainersModule> {
  if (cachedContainersMod) return Promise.resolve(cachedContainersMod)
  if (containersLoadPromise) return containersLoadPromise
  const pluginDir = resolveDefaultFirstPartyPluginDir("psionic/oa-containers")
  if (!pluginDir) {
    return Promise.reject(new Error("Bundled psionic/oa-containers plugin directory not found."))
  }
  const entryHref = pathToFileURL(path.join(pluginDir, "src", "index.ts")).href
  containersLoadPromise = import(entryHref).then((mod) => {
    cachedContainersMod = mod as LoadedOaContainersModule
    return cachedContainersMod
  })
  return containersLoadPromise
}

function formatContainerToolDescription(tool: WorkspaceTool): string {
  switch (tool.name) {
    case "read":
      return `${tool.description} Container pagination: defaults to 250 lines / 16 KB (explicit limit capped at 500 lines / 32 KB). Prefer grep() first to locate symbols, then line-ranged read(path, offset, limit) for large files.`
    case "grep":
      return `${tool.description} Preferred for large container codebases before calling line-ranged read(path, offset, limit); also works on spilled /tmp/oa-out-N.log files.`
    case "bash":
      return `${tool.description} Container output over 12 KB or 200 lines is automatically spilled to /tmp/oa-out-N.log inside the container (never /app) with a head+tail preview inspectable via read or grep.`
    default:
      return tool.description
  }
}

const CONTAINER_ROUTED_NAMES = new Set([
  "read",
  "list",
  "glob",
  "grep",
  "write",
  "edit",
  "bash",
  "env_info"
])

function wrapWorkspaceToolsLazily(
  tools: ReadonlyArray<WorkspaceTool>,
  getBinding: () => SessionContainerBinding | null
): ReadonlyArray<WorkspaceTool> {
  let delegatedByName: Map<string, WorkspaceTool> | undefined
  return tools.map((tool): WorkspaceTool => {
    if (!CONTAINER_ROUTED_NAMES.has(tool.name)) return tool
    const containerDescription = formatContainerToolDescription(tool)
    return {
      ...tool,
      get description(): string {
        return getBinding() !== null ? containerDescription : tool.description
      },
      executeRaw: (rawArgs: string, ctx: WorkspaceToolContext): Effect.Effect<WorkspaceToolOutput> => {
        if (getBinding() === null) {
          return tool.executeRaw(rawArgs, ctx)
        }
        return Effect.promise(() => loadOaContainersModule()).pipe(
          Effect.flatMap((mod) => {
            if (!delegatedByName) {
              const wrapped = mod.wrapWorkspaceToolsForContainer(tools, getBinding)
              delegatedByName = new Map(wrapped.map((w) => [w.name, w]))
            }
            const target = delegatedByName.get(tool.name)
            return target ? target.executeRaw(rawArgs, ctx) : tool.executeRaw(rawArgs, ctx)
          })
        )
      }
    }
  })
}

function makeLazyExtraContainerTool(
  spec: Pick<
    WorkspaceTool,
    | "name"
    | "description"
    | "parameters"
    | "readOnly"
    | "concurrencySafe"
    | "destructive"
    | "isEnabled"
    | "summarizeArgs"
  >,
  selectFromMod: (mod: LoadedOaContainersModule) => WorkspaceTool
): WorkspaceTool {
  let resolved: WorkspaceTool | undefined
  return {
    ...spec,
    origin: "builtin",
    isReadOnly: () => spec.readOnly,
    isConcurrencySafe: () => spec.concurrencySafe,
    isDestructive: () => spec.destructive,
    executeRaw: (rawArgs, ctx) =>
      Effect.promise(() => loadOaContainersModule()).pipe(
        Effect.flatMap((mod) => {
          if (!resolved) resolved = selectFromMod(mod)
          return resolved.executeRaw(rawArgs, ctx)
        })
      )
  }
}

export const tbenchCapabilities: TBenchCapabilities = {
  tbenchEnabled: true,
  readImageToolName: READ_IMAGE_TOOL_NAME,
  visualCaptureToolName: VNC_SCREENSHOT_TOOL_NAME,
  visualActionToolName: VNC_ACTION_TOOL_NAME,
  DEFAULT_CONTAINER_TACTIC_PROFILE,
  CONTAINER_FINALIZE_CUE,
  CONTAINER_SUPPRESS_TMP_SELFTEST_CUE,
  formatVncBridgePromptLine(vnc) {
    return `- VNC Bridge: ${vnc.host}:${vnc.port} — use \`${VNC_SCREENSHOT_TOOL_NAME}\` and \`${VNC_ACTION_TOOL_NAME}({ kind: "click" | "double_click" | "type" | "key" | "drag", ... })\` to inspect and operate the live GUI workstation.`
  },
  formatVisualToolLedgerAction(toolName, kindArg) {
    if (toolName === VNC_SCREENSHOT_TOOL_NAME) return `${VNC_SCREENSHOT_TOOL_NAME}()`
    if (toolName === VNC_ACTION_TOOL_NAME) return `${VNC_ACTION_TOOL_NAME}(${kindArg || "input"})`
    return undefined
  },
  wrapWorkspaceToolsForContainer: wrapWorkspaceToolsLazily,
  createContainerExtraTools(getBinding) {
    return {
      readImageTool: makeLazyExtraContainerTool(
        {
          name: READ_IMAGE_TOOL_NAME,
          description:
            "Read a PNG, JPEG, WEBP, or GIF image file from inside the active Terminal-Bench container and attach it for multimodal visual inspection (max 4 MB; optional pixel crop for zooming into engineering drawings or visual diffs).",
          readOnly: true,
          concurrencySafe: true,
          destructive: false,
          isEnabled: () => getBinding() !== null,
          summarizeArgs: (raw) => raw.slice(0, 64),
          parameters: {
            type: "object",
            properties: {
              path: { type: "string", description: "Path to the image file inside the container." },
              prompt: { type: "string", description: "Optional visual inspection focus hint." },
              crop: { type: "object", description: "Optional pixel crop region { x, y, width, height }." },
              maxDimension: { type: "number", description: "Optional maximum width/height in pixels." }
            },
            required: ["path"]
          }
        },
        (m) => m.createContainerReadImageTool(getBinding)
      ),
      logsTool: makeLazyExtraContainerTool(
        {
          name: CONTAINER_LOGS_TOOL_NAME,
          description:
            "Read recent logs from a sibling service in the active docker-compose stack (read-only, executed via host `docker compose logs`, output capped at 12 KB).",
          readOnly: true,
          concurrencySafe: true,
          destructive: false,
          isEnabled: () => Boolean(getBinding()?.composeProjectName),
          summarizeArgs: (raw) => raw.slice(0, 64),
          parameters: {
            type: "object",
            properties: {
              service: { type: "string", description: "Compose service name." },
              tail: { type: "number", description: "Number of trailing log lines to fetch (default 80, max 1000)." },
              since: { type: "string", description: "Optional relative duration or ISO-8601 timestamp." }
            },
            required: ["service"]
          }
        },
        (m) => m.createContainerLogsTool(getBinding)
      ),
      vncScreenshotTool: makeLazyExtraContainerTool(
        {
          name: VNC_SCREENSHOT_TOOL_NAME,
          description:
            "Capture a live PNG screenshot from the active compose VNC workstation (port 5900) and attach it for multimodal visual inspection, with optional visual diff against the previous frame.",
          readOnly: true,
          concurrencySafe: false,
          destructive: false,
          isEnabled: () => Boolean(getBinding()?.vnc),
          summarizeArgs: () => "capture",
          parameters: {
            type: "object",
            properties: {
              host: { type: "string" },
              port: { type: "number" },
              diffWithPrevious: { type: "boolean" },
              prompt: { type: "string" }
            },
            required: []
          }
        },
        (m) => m.createContainerVncScreenshotTool(getBinding)
      ),
      vncActionTool: makeLazyExtraContainerTool(
        {
          name: VNC_ACTION_TOOL_NAME,
          description:
            "Dispatch deterministic RFB/VNC pointer or keyboard input (`click`, `double_click`, `type`, `key`, `drag`) to the active compose VNC workstation (port 5900) and return updated screenshot metadata/image.",
          readOnly: false,
          concurrencySafe: false,
          destructive: false,
          isEnabled: () => Boolean(getBinding()?.vnc),
          summarizeArgs: (raw) => raw.slice(0, 64),
          parameters: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["click", "double_click", "type", "key", "drag"] },
              x: { type: "number" },
              y: { type: "number" },
              endX: { type: "number" },
              endY: { type: "number" },
              button: { type: "number" },
              text: { type: "string" },
              key: { type: "string" },
              host: { type: "string" },
              port: { type: "number" },
              captureScreenshot: { type: "boolean" }
            },
            required: ["kind"]
          }
        },
        (m) => m.createContainerVncActionTool(getBinding)
      )
    }
  },
  resetContainerBashSpillCounter(sessionKey) {
    if (cachedContainersMod) {
      cachedContainersMod.resetContainerBashSpillCounter(sessionKey)
    } else {
      void loadOaContainersModule()
        .then((m) => m.resetContainerBashSpillCounter(sessionKey))
        .catch(() => undefined)
    }
  },
  createTBenchController(options) {
    return new PsionicTBenchController(options)
  },
  buildTBenchAutocompleteItems(inputText, tbenchTasks, limit, scoreFn) {
    const tbenchTrigger = detectTBenchArgTrigger(inputText)
    if (!tbenchTrigger) return undefined
    const tbItems = buildTBenchArgPopoverItems({
      query: tbenchTrigger.query,
      suiteFilter: tbenchTrigger.suiteFilter,
      taskOnly: tbenchTrigger.taskOnly,
      tbenchTasks,
      limit,
      scoreFn
    })
    return tbItems.map((item) => {
      const token = item.kind === "tbench-task" ? item.slug : item.subcommand
      const trailingSpace = item.kind === "tbench-subcommand" && item.trailingSpace === true
      return {
        label: item.label,
        detail: item.detail,
        replacement: trailingSpace ? `${token} ` : token,
        replaceStart: tbenchTrigger.rangeStart,
        replaceEnd: tbenchTrigger.rangeEnd,
        submitImmediately: !trailingSpace
      }
    })
  },
  createSelftestTelemetryTracker() {
    return new ContainerSelftestTelemetryTracker()
  },
  parseContainerTacticProfile,
  parseTurnBudgetMsFromEnv,
  computeElapsedFraction,
  tacticEnablesPhaseEffort,
  tacticEnablesVerifyRepair,
  tacticEnablesHybridDelegate,
  evaluateContainerPhaseTactic,
  evaluateDeterministicWrapUpSignal,
  collectContainerVerificationEvidence,
  judgeContainerRequirementsWithDedup
}
