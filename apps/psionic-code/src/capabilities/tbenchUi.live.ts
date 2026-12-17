/**
 * Lightweight cold-boot TUI `#capabilities/tbench-ui` adapter.
 *
 * Keeps `contracts/command.ts`, `tui/autocomplete.ts`, and `tui/chatApp.ts` free of
 * eagerly importing `chat/tbench.ts`, `tbenchRuntime.ts`, `containerTools.ts`, and
 * `containerTactics.ts` before Frame #1 (`<30ms` cold boot), loading full
 * `tbenchCapabilities` lazily post-Frame-#1 or on `/bench`.
 */
import {
  buildTBenchArgPopoverItems,
  detectTBenchArgTrigger
} from "@openagentsinc/shared/composer-tbench.ts"
import type { TBenchUiCapabilities } from "./tbench.types.ts"

const VNC_SCREENSHOT_TOOL_NAME = "vnc_screenshot"
const VNC_ACTION_TOOL_NAME = "vnc_action"

export const tbenchUiCapabilities: TBenchUiCapabilities = {
  tbenchEnabled: true,
  formatVisualToolLedgerAction(toolName, kindArg) {
    if (toolName === VNC_SCREENSHOT_TOOL_NAME) {
      return `${VNC_SCREENSHOT_TOOL_NAME}()`
    }
    if (toolName === VNC_ACTION_TOOL_NAME) {
      return `${VNC_ACTION_TOOL_NAME}(${kindArg || "input"})`
    }
    return undefined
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
  loadTBenchCapabilities: () =>
    import("./tbench.live.ts").then((mod) => mod.tbenchCapabilities)
}
