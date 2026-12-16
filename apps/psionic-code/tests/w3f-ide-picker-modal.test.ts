import { describe, expect, it, vi } from "vitest"
import type {
  DiscoveredIdeCompanion,
  IdeDiscoveryResult
} from "../src/ide/lockfileDiscovery.ts"
import {
  createIdePickerModalDescriptor,
  formatIdeSetupHints,
  formatIdeWorkspaceBadge,
  getIdeWorkspaceBadgeColor
} from "../src/tui/idePickerModal.ts"
import { createModalStackController, type ModalKeyInput } from "../src/tui/modalPrimitives.ts"
import { DARKLIT_PSIONIC_THEME } from "../src/tui/theme.ts"

function k(
  name: string,
  opts: { sequence?: string; ctrl?: boolean; meta?: boolean; shift?: boolean } = {}
): ModalKeyInput {
  return {
    name,
    sequence: opts.sequence ?? (name.length === 1 ? name : ""),
    ctrl: opts.ctrl ?? false,
    meta: opts.meta ?? false,
    shift: opts.shift ?? false
  }
}

function makeCompanion(
  overrides: Partial<DiscoveredIdeCompanion> & { id: string; displayName: string; port: number }
): DiscoveredIdeCompanion {
  return {
    ideName: overrides.displayName,
    kind: overrides.kind ?? "vscode",
    pid: overrides.pid ?? 42000,
    host: overrides.host ?? "127.0.0.1",
    transport: overrides.transport ?? "ws",
    httpBaseUrl: `http://127.0.0.1:${overrides.port}`,
    wsUrl: `ws://127.0.0.1:${overrides.port}/`,
    sseUrl: `http://127.0.0.1:${overrides.port}/sse`,
    wsPath: "/",
    ssePath: "/sse",
    authToken: "tok",
    workspaceFolders: ["/workspace/project"],
    workspaceMatch: true,
    workspaceMatchKind: "exact",
    matchedWorkspaceFolder: "/workspace/project",
    workspaceMatchDepth: 1002,
    terminalEnvMatch: false,
    lockfilePath: `/tmp/${overrides.port}.lock`,
    source: "openagents",
    lockfileMtimeMs: Date.now(),
    ...overrides
  }
}

function makeDiscovery(
  companions: ReadonlyArray<DiscoveredIdeCompanion>,
  rejectedCount = 0
): IdeDiscoveryResult {
  return {
    cwd: "/workspace/project",
    scannedDirectories: [{ path: "/home/user/.openagents/ide", source: "openagents" }],
    companions,
    rejected: Array.from({ length: rejectedCount }, (_, idx) => ({
      lockfilePath: `/home/user/.openagents/ide/stale-${idx}.lock`,
      source: "openagents" as const,
      reason: "stale_pid" as const,
      detail: `PID ${90000 + idx} is no longer running`,
      pid: 90000 + idx
    })),
    discoveredAtMs: Date.now()
  }
}

describe("Wave 3F — /ide Picker Modal", () => {
  it("formats workspace match badges, semantic colors, and empty-state setup hints", () => {
    expect(formatIdeWorkspaceBadge("exact")).toBe("✓ workspace")
    expect(formatIdeWorkspaceBadge("descendant")).toBe("✓ workspace")
    expect(formatIdeWorkspaceBadge("ancestor")).toBe("~ ancestor")
    expect(formatIdeWorkspaceBadge("none")).toBe("other workspace")

    expect(getIdeWorkspaceBadgeColor("exact", DARKLIT_PSIONIC_THEME)).toBe(
      DARKLIT_PSIONIC_THEME.feedback.success
    )
    expect(getIdeWorkspaceBadgeColor("ancestor", DARKLIT_PSIONIC_THEME)).toBe(
      DARKLIT_PSIONIC_THEME.feedback.warning
    )
    expect(getIdeWorkspaceBadgeColor("none", DARKLIT_PSIONIC_THEME)).toBe(
      DARKLIT_PSIONIC_THEME.text.subtle
    )

    const hints = formatIdeSetupHints()
    expect(hints.length).toBeGreaterThanOrEqual(3)
    expect(hints.join("\n")).toContain("VS Code")
    expect(hints.join("\n")).toContain("Cursor")
    expect(hints.join("\n")).toContain("~/.openagents/ide/*.lock")
  })

  it("navigates companions, connects via Enter/c, disconnects via d, toggles stale drawer via s, and closes via Esc/q", async () => {
    const cursor = makeCompanion({
      id: "cursor:127.0.0.1:53001:111",
      displayName: "Cursor",
      kind: "cursor",
      port: 53001,
      pid: 111
    })
    const vscode = makeCompanion({
      id: "vscode:127.0.0.1:53002:222",
      displayName: "VS Code",
      kind: "vscode",
      port: 53002,
      pid: 222,
      workspaceMatch: false,
      workspaceMatchKind: "none",
      matchedWorkspaceFolder: undefined
    })

    const onConnect = vi.fn(async () => {})
    const onDisconnect = vi.fn(async () => {})
    const onRefresh = vi.fn(async () => makeDiscovery([cursor, vscode], 2))

    const stack = createModalStackController()
    const { controller, descriptor } = createIdePickerModalDescriptor({
      initialDiscovery: makeDiscovery([cursor, vscode], 1),
      connectedIdeId: undefined,
      onConnect,
      onDisconnect,
      onRefresh
    })
    stack.push(descriptor)

    expect(controller.getSelectedCompanion()?.id).toBe(cursor.id)

    // Move down with j
    stack.dispatchKey(k("j"))
    expect(controller.getSelectedCompanion()?.id).toBe(vscode.id)

    // Move up with arrow up
    stack.dispatchKey(k("up"))
    expect(controller.getSelectedCompanion()?.id).toBe(cursor.id)

    // Connect with Enter
    stack.dispatchKey(k("return"))
    await vi.waitFor(() => {
      expect(onConnect).toHaveBeenCalledWith(cursor)
    })
    expect(controller.getState().connectedIdeId).toBe(cursor.id)
    expect(controller.getState().notice).toContain("Connected to Cursor")

    // Disconnect with d
    stack.dispatchKey(k("d"))
    await vi.waitFor(() => {
      expect(onDisconnect).toHaveBeenCalledWith(cursor.id)
    })
    expect(controller.getState().connectedIdeId).toBeUndefined()

    // Refresh with r
    stack.dispatchKey(k("r"))
    await vi.waitFor(() => {
      expect(controller.getState().isRefreshing).toBe(false)
      expect(controller.getState().refreshCount).toBe(1)
    })
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(controller.getState().discovery.rejected).toHaveLength(2)

    // Toggle rejected/stale drawer with s
    expect(controller.getState().showRejected).toBe(false)
    stack.dispatchKey(k("s"))
    expect(controller.getState().showRejected).toBe(true)

    // Close with Esc
    const closeOutcome = stack.dispatchKey(k("escape"))
    expect(closeOutcome.handled).toBe(true)
    if (closeOutcome.handled && closeOutcome.close) {
      expect((closeOutcome.result as { action: string }).action).toBe("close")
    }
    expect(stack.isOpen()).toBe(false)
  })

  it("closes immediately with connect result when closeOnAction is enabled without async callbacks", () => {
    const ag = makeCompanion({
      id: "antigravity:127.0.0.1:54001:333",
      displayName: "Antigravity",
      kind: "antigravity",
      port: 54001,
      pid: 333
    })

    const stack = createModalStackController()
    const { descriptor } = createIdePickerModalDescriptor({
      initialDiscovery: makeDiscovery([ag])
    })
    stack.push(descriptor)

    const outcome = stack.dispatchKey(k("return"))
    expect(outcome.handled).toBe(true)
    expect(outcome.handled && outcome.close).toBe(true)
    if (outcome.handled && outcome.close) {
      const res = outcome.result as { action: string; companion?: DiscoveredIdeCompanion }
      expect(res.action).toBe("connect")
      expect(res.companion?.id).toBe(ag.id)
    }
    expect(stack.isOpen()).toBe(false)
  })

  it("handles empty companion list gracefully without crashing on navigation or Enter", async () => {
    const onRefresh = vi.fn(async () => makeDiscovery([], 0))
    const { controller, descriptor } = createIdePickerModalDescriptor({
      initialDiscovery: makeDiscovery([], 0),
      onRefresh
    })
    const stack = createModalStackController()
    stack.push(descriptor)

    expect(controller.getState().companions).toHaveLength(0)
    expect(controller.getSelectedCompanion()).toBeUndefined()

    stack.dispatchKey(k("down"))
    stack.dispatchKey(k("return"))
    stack.dispatchKey(k("r"))
    await vi.waitFor(() => {
      expect(controller.getState().isRefreshing).toBe(false)
      expect(controller.getState().refreshCount).toBe(1)
    })
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(controller.getState().notice).toContain("No running IDE companions found")

    // Quit with q
    stack.dispatchKey(k("q"))
    expect(stack.isOpen()).toBe(false)
  })

  it("deduplicates overlapping refresh calls and surfaces connect errors cleanly without crashing", async () => {
    const cursor = makeCompanion({
      id: "cursor:127.0.0.1:54111:444",
      displayName: "Cursor",
      kind: "cursor",
      port: 54111,
      pid: 444
    })

    let resolveRefresh!: (d: IdeDiscoveryResult) => void
    const onRefresh = vi.fn(
      () =>
        new Promise<IdeDiscoveryResult>((resolve) => {
          resolveRefresh = resolve
        })
    )
    const onConnect = vi.fn(async () => {
      throw new Error("ECONNREFUSED")
    })

    const { controller } = createIdePickerModalDescriptor({
      initialDiscovery: makeDiscovery([cursor]),
      onRefresh,
      onConnect
    })

    const p1 = controller.refresh()
    const p2 = controller.refresh()
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(controller.getState().isRefreshing).toBe(true)

    resolveRefresh(makeDiscovery([cursor]))
    await Promise.all([p1, p2])
    expect(controller.getState().isRefreshing).toBe(false)
    expect(controller.getState().refreshCount).toBe(1)

    const ok = await controller.connectSelected()
    expect(ok).toBe(false)
    expect(controller.getState().lastError).toBe("ECONNREFUSED")
    expect(controller.getState().notice).toContain("Connection failed: ECONNREFUSED")
    expect(controller.getState().connectedIdeId).toBeUndefined()
  })
})
