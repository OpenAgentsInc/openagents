/**
 * Live `#capabilities/tbench` adapter resolved under `--conditions=psionic-dev-tbench`
 * (local dev/eval hillclimbing, `test:dev`, and `test:cloud`).
 */
import {
  buildTBenchArgPopoverItems,
  detectTBenchArgTrigger
} from "@openagentsinc/shared/composer-tbench.ts"
import { PsionicTBenchController } from "../chat/tbench.ts"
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
import {
  READ_IMAGE_TOOL_NAME,
  VNC_ACTION_TOOL_NAME,
  VNC_SCREENSHOT_TOOL_NAME,
  createContainerLogsTool,
  createContainerReadImageTool,
  createContainerVncActionTool,
  createContainerVncScreenshotTool,
  resetContainerBashSpillCounter,
  wrapWorkspaceToolsForContainer
} from "../tools/containerTools.ts"
import type { TBenchCapabilities } from "./tbench.types.ts"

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
    if (toolName === VNC_SCREENSHOT_TOOL_NAME) {
      return `${VNC_SCREENSHOT_TOOL_NAME}()`
    }
    if (toolName === VNC_ACTION_TOOL_NAME) {
      return `${VNC_ACTION_TOOL_NAME}(${kindArg || "input"})`
    }
    return undefined
  },
  wrapWorkspaceToolsForContainer,
  createContainerExtraTools(getBinding) {
    return {
      readImageTool: createContainerReadImageTool(getBinding),
      logsTool: createContainerLogsTool(getBinding),
      vncScreenshotTool: createContainerVncScreenshotTool(getBinding),
      vncActionTool: createContainerVncActionTool(getBinding)
    }
  },
  resetContainerBashSpillCounter,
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
