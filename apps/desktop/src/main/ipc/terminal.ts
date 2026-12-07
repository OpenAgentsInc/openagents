// Firm reason: 6 (Electron main multi-tab PTY terminal IPC domain handlers #14325).
import type { DesktopTerminalIdeMethod } from "@openagentsinc/shared/electron-bridge.ts"
import {
  PTY_MAX_COLS,
  PTY_MAX_ROWS,
  PTY_MIN_COLS,
  PTY_MIN_ROWS
} from "@openagentsinc/shared/pty-protocol.ts"
import type { IdeInvokeContext } from "./ipcTypes.ts"

const TERMINAL_METHODS = new Set<DesktopTerminalIdeMethod>([
  "ideTermList",
  "ideTermCreate",
  "ideTermClose",
  "ideTermRename",
  "ideTermStart",
  "ideTermWrite",
  "ideTermInterrupt",
  "ideTermClear",
  "ideTermRestart",
  "ideTermResize"
])

export function isTerminalIdeMethod(method: string): method is DesktopTerminalIdeMethod {
  return TERMINAL_METHODS.has(method as DesktopTerminalIdeMethod)
}

export async function handleTerminalIdeInvoke(
  ctx: IdeInvokeContext,
  method: DesktopTerminalIdeMethod,
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const rt = ctx.ensureRuntime()

  switch (method) {
    case "ideTermList":
      return {
        ok: true,
        tabs: rt.terminalManager.listTabs(),
        activeTabId: rt.terminalManager.getActiveTabId()
      }

    case "ideTermCreate": {
      const name = typeof params["name"] === "string" ? params["name"] : undefined
      const tab = await rt.terminalManager.createTab(rt.activeCwd, name)
      return { ok: true, tab, tabs: rt.terminalManager.listTabs() }
    }

    case "ideTermClose": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : ""
      const ok = rt.terminalManager.closeTab(tabId)
      return {
        ok,
        tabs: rt.terminalManager.listTabs(),
        activeTabId: rt.terminalManager.getActiveTabId()
      }
    }

    case "ideTermRename": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : ""
      const name = typeof params["name"] === "string" ? params["name"] : ""
      const ok = rt.terminalManager.renameTab(tabId, name)
      return { ok, tabs: rt.terminalManager.listTabs() }
    }

    case "ideTermStart": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      const tab = await rt.terminalManager.ensureStarted(rt.activeCwd, tabId)
      return {
        ok: true,
        tab,
        tabs: rt.terminalManager.listTabs(),
        status: rt.terminalManager.getStatus(tab.id),
        scrollback: tab.scrollback
      }
    }

    case "ideTermWrite": {
      const data = typeof params["data"] === "string" ? params["data"] : ""
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      if (data.length > 0) {
        await rt.terminalManager.write(data, tabId)
      }
      return { ok: true }
    }

    case "ideTermInterrupt": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      rt.terminalManager.interrupt(tabId)
      return { ok: true }
    }

    case "ideTermClear": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      rt.terminalManager.clear(tabId)
      return { ok: true }
    }

    case "ideTermRestart": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      const tab = await rt.terminalManager.restart(rt.activeCwd, tabId)
      return { ok: true, tab, tabs: rt.terminalManager.listTabs() }
    }

    // The thread's Terminal view tells the PTY how large its surface is.
    case "ideTermResize": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      const cols = typeof params["cols"] === "number" ? Math.floor(params["cols"]) : 0
      const rows = typeof params["rows"] === "number" ? Math.floor(params["rows"]) : 0
      if (cols < PTY_MIN_COLS || cols > PTY_MAX_COLS || rows < PTY_MIN_ROWS || rows > PTY_MAX_ROWS) {
        return { ok: false, error: "Size out of range." }
      }
      await rt.terminalManager.resize(cols, rows, tabId)
      return { ok: true }
    }
  }
}
