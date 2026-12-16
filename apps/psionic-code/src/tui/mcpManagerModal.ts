/**
 * Layer 7 — Multi-Level Interactive `/mcp` Server Manager Modal (`R2-18`).
 *
 * Full drill-down management across all configured MCP servers (stdio + HTTP/SSE + OAuth):
 * 1. `"servers"`         — Searchable server list with status, transport, tool/resource/prompt
 *                          counts, and OAuth token status badges
 * 2. `"server-detail"`   — Per-server tabbed browser (`Tools | Resources | Prompts`) plus live
 *                          actions: Connect/Reconnect (`r`), Disconnect (`d`), persistent
 *                          Enable/Disable (`e`), OAuth Login/Re-auth (`o`), OAuth Logout (`l`)
 * 3. `"tool-detail"`     — Tool annotations (`readOnly`, `destructive`, `idempotent`, `openWorld`),
 *                          description, and formatted input JSON schema
 * 4. `"resource-detail"` — Live `readResource()` viewer displaying inline text, binary blob
 *                          metadata, or spilled file path
 * 5. `"prompt-detail"`   — Prompt description, arguments, preview (`getPrompt()`), and invoke
 *
 * Built on `modalPrimitives.ts` (`ModalOverlayDescriptor` / `cycleModalTab`).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import {
  deleteStoredMcpOAuthGrant,
  getStoredMcpOAuthGrant,
  isMcpOAuthGrantExpired,
  type McpConnectResult,
  type McpGetPromptResult,
  type McpPromptSchema,
  type McpReadResourceResult,
  type McpResourceSchema,
  type McpServerState,
  type McpServerStatus,
  type McpToolSchema,
  type StoredMcpOAuthGrant
} from "../mcp/client.ts"
import { mcpConfigPathForScope } from "../modes/mcpCli.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
import {
  cycleModalTab,
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor,
  type ModalTabSpec
} from "./modalPrimitives.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export type McpManagerView =
  | "servers"
  | "server-detail"
  | "tool-detail"
  | "resource-detail"
  | "prompt-detail"

export type McpDetailTabId = "tools" | "resources" | "prompts"

export type McpOAuthStatus = "none" | "authenticated" | "expired"

/**
 * Minimal structural interface satisfied by `McpManager` (`src/mcp/client.ts`)
 * and easy to mock in unit tests.
 */
export interface McpManagerLike {
  listServers(): ReadonlyArray<McpServerState>
  refreshDiscovery(): ReadonlyArray<McpServerState>
  connectServer(name: string): Promise<McpConnectResult>
  disconnectServer(name: string): boolean
  listResources(serverName?: string): Promise<ReadonlyArray<McpResourceSchema>>
  readResource(serverName: string, uri: string): Promise<McpReadResourceResult>
  listPrompts(serverName?: string): Promise<ReadonlyArray<McpPromptSchema>>
  getPrompt(
    serverName: string,
    promptName: string,
    args?: Readonly<Record<string, string>>
  ): Promise<McpGetPromptResult>
  authenticateServerOAuth(name: string): Promise<StoredMcpOAuthGrant>
}

export type McpManagerModalResult =
  | { readonly action: "close" }
  | {
      readonly action: "invoke-prompt"
      readonly serverName: string
      readonly promptName: string
      readonly renderedMessages?: ReadonlyArray<{ readonly role: string; readonly content: string }> | undefined
    }

export interface McpManagerModalState {
  readonly view: McpManagerView
  readonly servers: ReadonlyArray<McpServerState>
  readonly filteredServers: ReadonlyArray<McpServerState>
  readonly searchQuery: string
  readonly searchMode: boolean
  readonly selectedServerIndex: number
  readonly serverScrollOffset: number
  readonly activeServerName?: string | undefined
  readonly detailTab: McpDetailTabId
  readonly detailTabs: ReadonlyArray<ModalTabSpec<McpDetailTabId>>
  readonly selectedItemIndex: number
  readonly itemScrollOffset: number
  readonly maxVisibleRows: number
  readonly oauthStatusByServer: Readonly<Record<string, McpOAuthStatus>>
  readonly activeTool?: McpToolSchema | undefined
  readonly activeResource?: McpResourceSchema | undefined
  readonly activeResourceContent?: McpReadResourceResult | undefined
  readonly activePrompt?: McpPromptSchema | undefined
  readonly activePromptPreview?: McpGetPromptResult | undefined
  readonly detailScrollOffset: number
  readonly busyAction?: string | undefined
  readonly error?: string | undefined
  readonly notice?: string | undefined
}

export interface CreateMcpManagerModalOptions {
  readonly manager: McpManagerLike
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly initialServerName?: string | undefined
  readonly maxVisibleRows?: number | undefined
  /** Override persistent enable/disable storage (defaults to updating the server's MCP JSON config). */
  readonly onToggleEnabled?: ((serverName: string, enabled: boolean) => Promise<void> | void) | undefined
  /** Override OAuth login flow (defaults to `manager.authenticateServerOAuth(name)` + reconnect). */
  readonly onOAuthLogin?: ((serverName: string) => Promise<void>) | undefined
  /** Override OAuth logout flow (defaults to `deleteStoredMcpOAuthGrant(homeDir, name)` + disconnect). */
  readonly onOAuthLogout?: ((serverName: string) => Promise<void> | void) | undefined
  readonly onChange?: (() => void) | undefined
  readonly onClose?: ((result: McpManagerModalResult) => void) | undefined
}

const SERVERS_VIEW_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "↑↓/jk", label: "navigate" },
  { key: "Enter", label: "inspect", emphasized: true },
  { key: "/", label: "search" },
  { key: "r", label: "reconnect" },
  { key: "e", label: "enable/disable" },
  { key: "Esc/q", label: "close" }
]

const SERVER_DETAIL_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "Tab", label: "Tools/Resources/Prompts" },
  { key: "Enter", label: "open", emphasized: true },
  { key: "r", label: "reconnect" },
  { key: "d", label: "disconnect" },
  { key: "e", label: "enable/disable" },
  { key: "o/l", label: "OAuth login/logout" },
  { key: "Esc", label: "back" }
]

const LEAF_DETAIL_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "↑↓/PgUp/PgDn", label: "scroll" },
  { key: "Esc/Backspace", label: "back", emphasized: true }
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Persist a server's `disabled` flag to its source MCP config file (or fall back
 * to `<cwd>/.psionic/mcp.local.json`) using atomic rename write.
 */
export function persistMcpServerDisabledState(
  server: McpServerState,
  disabled: boolean,
  options: { readonly cwd?: string | undefined; readonly homeDir?: string | undefined } = {}
): string {
  const targetPath =
    server.spec.sources[0]?.filePath ??
    mcpConfigPathForScope("local", { cwd: options.cwd, homeDir: options.homeDir })

  let root: Record<string, unknown> = {}
  if (fs.existsSync(targetPath)) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(targetPath, "utf8"))
      if (isRecord(parsed)) {
        root = { ...parsed }
      }
    } catch {
      root = {}
    }
  }

  const existingServers = isRecord(root["mcpServers"]) ? { ...root["mcpServers"] } : {}
  const prevEntry: Record<string, unknown> = isRecord(existingServers[server.spec.name])
    ? { ...(existingServers[server.spec.name] as Record<string, unknown>) }
    : {
        ...(server.spec.transport === "http"
          ? { type: "http", ...(server.spec.url ? { url: server.spec.url } : {}) }
          : {
              type: "stdio",
              ...(server.spec.command ? { command: server.spec.command } : {}),
              ...(server.spec.args ? { args: [...server.spec.args] } : {})
            })
      }

  if (disabled) {
    prevEntry["disabled"] = true
  } else {
    delete prevEntry["disabled"]
  }
  existingServers[server.spec.name] = prevEntry
  root["mcpServers"] = existingServers

  const dir = path.dirname(targetPath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(root, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  fs.renameSync(tmpPath, targetPath)
  return targetPath
}

export function isHttpOrSseMcpServer(server: McpServerState): boolean {
  return server.spec.transport === "http" || server.spec.unsupported === "sse"
}

export function resolveServerOAuthStatus(
  server: McpServerState,
  homeDir: string
): McpOAuthStatus {
  if (!isHttpOrSseMcpServer(server)) return "none"
  const grant = getStoredMcpOAuthGrant(homeDir, server.spec.name, server.spec.url)
  if (!grant) return "none"
  return isMcpOAuthGrantExpired(grant) ? "expired" : "authenticated"
}

function buildOAuthStatusMap(
  servers: ReadonlyArray<McpServerState>,
  homeDir: string
): Readonly<Record<string, McpOAuthStatus>> {
  const out: Record<string, McpOAuthStatus> = {}
  for (const s of servers) {
    out[s.spec.name] = resolveServerOAuthStatus(s, homeDir)
  }
  return out
}

function buildDetailTabs(server: McpServerState | undefined): ReadonlyArray<ModalTabSpec<McpDetailTabId>> {
  return [
    { id: "tools", label: "Tools", badge: String(server?.tools.length ?? 0) },
    { id: "resources", label: "Resources", badge: String(server?.resources?.length ?? 0) },
    { id: "prompts", label: "Prompts", badge: String(server?.prompts?.length ?? 0) }
  ]
}

function filterServers(
  servers: ReadonlyArray<McpServerState>,
  query: string
): ReadonlyArray<McpServerState> {
  const trimmed = query.trim().toLowerCase()
  if (trimmed.length === 0) return servers
  return servers.filter((s) => {
    const haystack = `${s.spec.name} ${s.status} ${s.spec.transport} ${s.spec.url ?? ""} ${s.spec.command ?? ""} ${s.tools.map((t) => t.name).join(" ")}`.toLowerCase()
    return haystack.includes(trimmed)
  })
}

export function getMcpStatusGlyph(status: McpServerStatus): string {
  switch (status) {
    case "connected":
      return "●"
    case "disconnected":
      return "○"
    case "error":
      return "✕"
    case "disabled":
      return "⊘"
  }
}

export function getMcpStatusColor(status: McpServerStatus, theme: PsionicThemeTokens): string {
  switch (status) {
    case "connected":
      return theme.feedback.success
    case "disconnected":
      return theme.text.muted
    case "error":
      return theme.feedback.error
    case "disabled":
      return theme.text.subtle
  }
}

export function formatToolAnnotationBadges(tool: McpToolSchema): ReadonlyArray<string> {
  const badges: Array<string> = []
  const ann = tool.annotations
  if (!ann) return badges
  if (ann.readOnlyHint) badges.push("read-only")
  if (ann.destructiveHint) badges.push("destructive")
  if (ann.idempotentHint) badges.push("idempotent")
  if (ann.openWorldHint) badges.push("open-world")
  return badges
}

export function createMcpManagerModalState(
  options: CreateMcpManagerModalOptions
): McpManagerModalState {
  const homeDir = options.homeDir ?? os.homedir()
  const servers = options.manager.listServers()
  const oauthStatusByServer = buildOAuthStatusMap(servers, homeDir)
  const initialServer = options.initialServerName
    ? servers.find((s) => s.spec.name.toLowerCase() === options.initialServerName!.toLowerCase())
    : undefined

  return {
    view: initialServer ? "server-detail" : "servers",
    servers,
    filteredServers: servers,
    searchQuery: "",
    searchMode: false,
    selectedServerIndex: initialServer
      ? Math.max(0, servers.findIndex((s) => s.spec.name === initialServer.spec.name))
      : 0,
    serverScrollOffset: 0,
    activeServerName: initialServer?.spec.name,
    detailTab: "tools",
    detailTabs: buildDetailTabs(initialServer),
    selectedItemIndex: 0,
    itemScrollOffset: 0,
    maxVisibleRows: Math.max(4, options.maxVisibleRows ?? 10),
    oauthStatusByServer,
    activeTool: undefined,
    activeResource: undefined,
    activeResourceContent: undefined,
    activePrompt: undefined,
    activePromptPreview: undefined,
    detailScrollOffset: 0,
    busyAction: undefined,
    error: undefined,
    notice: undefined
  }
}

export class McpManagerModalController {
  private state: McpManagerModalState
  private readonly manager: McpManagerLike
  private readonly cwd: string
  private readonly homeDir: string
  private readonly onToggleEnabled?: ((serverName: string, enabled: boolean) => Promise<void> | void) | undefined
  private readonly onOAuthLogin?: ((serverName: string) => Promise<void>) | undefined
  private readonly onOAuthLogout?: ((serverName: string) => Promise<void> | void) | undefined
  private readonly onChange?: (() => void) | undefined
  private readonly onClose?: ((result: McpManagerModalResult) => void) | undefined

  constructor(options: CreateMcpManagerModalOptions) {
    this.manager = options.manager
    this.cwd = options.cwd ?? process.cwd()
    this.homeDir = options.homeDir ?? os.homedir()
    this.onToggleEnabled = options.onToggleEnabled
    this.onOAuthLogin = options.onOAuthLogin
    this.onOAuthLogout = options.onOAuthLogout
    this.onChange = options.onChange
    this.onClose = options.onClose
    this.state = createMcpManagerModalState(options)
  }

  getState(): McpManagerModalState {
    return this.state
  }

  getActiveServer(): McpServerState | undefined {
    if (this.state.view === "servers") {
      return this.state.filteredServers[this.state.selectedServerIndex]
    }
    if (!this.state.activeServerName) return undefined
    return this.state.servers.find((s) => s.spec.name === this.state.activeServerName)
  }

  refreshServers(notice?: string): void {
    const servers = this.manager.listServers()
    const filteredServers = filterServers(servers, this.state.searchQuery)
    const selectedServerIndex = Math.max(
      0,
      Math.min(this.state.selectedServerIndex, Math.max(0, filteredServers.length - 1))
    )
    const activeServer = this.state.activeServerName
      ? servers.find((s) => s.spec.name === this.state.activeServerName)
      : undefined
    this.state = {
      ...this.state,
      servers,
      filteredServers,
      selectedServerIndex,
      detailTabs: buildDetailTabs(activeServer),
      oauthStatusByServer: buildOAuthStatusMap(servers, this.homeDir),
      ...(notice !== undefined ? { notice } : {})
    }
    this.onChange?.()
  }

  private getCurrentDetailListLength(server: McpServerState | undefined): number {
    if (!server) return 0
    switch (this.state.detailTab) {
      case "tools":
        return server.tools.length
      case "resources":
        return server.resources?.length ?? 0
      case "prompts":
        return server.prompts?.length ?? 0
    }
  }

  private clampList(
    nextIndex: number,
    currentOffset: number,
    total: number
  ): { readonly index: number; readonly offset: number } {
    if (total === 0) return { index: 0, offset: 0 }
    const index = Math.max(0, Math.min(total - 1, nextIndex))
    const visible = this.state.maxVisibleRows
    const maxOffset = Math.max(0, total - visible)
    let offset = Math.max(0, Math.min(maxOffset, currentOffset))
    if (index < offset) offset = index
    else if (index >= offset + visible) offset = index - visible + 1
    return { index, offset }
  }

  /**
   * Drill into a server detail view and lazily load resources & prompts if connected.
   */
  async openServerDetail(serverName: string): Promise<void> {
    const server = this.state.servers.find((s) => s.spec.name === serverName)
    if (!server) return
    this.state = {
      ...this.state,
      view: "server-detail",
      activeServerName: server.spec.name,
      detailTab: "tools",
      detailTabs: buildDetailTabs(server),
      selectedItemIndex: 0,
      itemScrollOffset: 0,
      activeTool: undefined,
      activeResource: undefined,
      activeResourceContent: undefined,
      activePrompt: undefined,
      activePromptPreview: undefined,
      detailScrollOffset: 0,
      error: undefined,
      notice: undefined
    }
    this.onChange?.()

    if (server.status === "connected") {
      await Promise.all([
        server.resources === undefined
          ? this.manager.listResources(server.spec.name).catch(() => [])
          : Promise.resolve(),
        server.prompts === undefined
          ? this.manager.listPrompts(server.spec.name).catch(() => [])
          : Promise.resolve()
      ])
      this.refreshServers()
    }
  }

  async reconnectServer(serverName: string): Promise<McpConnectResult> {
    this.state = {
      ...this.state,
      busyAction: `Connecting ${serverName}…`,
      error: undefined,
      notice: undefined
    }
    this.onChange?.()
    try {
      const res = await this.manager.connectServer(serverName)
      if (res.ok) {
        await Promise.all([
          this.manager.listResources(serverName).catch(() => []),
          this.manager.listPrompts(serverName).catch(() => [])
        ])
      }
      this.state = {
        ...this.state,
        busyAction: undefined,
        error: res.ok ? undefined : res.message
      }
      this.refreshServers(res.ok ? `Connected ${serverName}` : res.message)
      return res
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.state = { ...this.state, busyAction: undefined, error: message }
      this.refreshServers(`Reconnect failed: ${message}`)
      return { ok: false, message }
    }
  }

  disconnectServer(serverName: string): boolean {
    const ok = this.manager.disconnectServer(serverName)
    this.refreshServers(ok ? `Disconnected ${serverName}` : `${serverName} was not connected`)
    return ok
  }

  async toggleServerEnabled(serverName: string): Promise<boolean> {
    const server = this.state.servers.find((s) => s.spec.name === serverName)
    if (!server) return false
    const nextEnabled = server.status === "disabled" || server.spec.disabled === true
    this.state = {
      ...this.state,
      busyAction: nextEnabled ? `Enabling ${serverName}…` : `Disabling ${serverName}…`,
      error: undefined
    }
    this.onChange?.()
    try {
      if (!nextEnabled) {
        this.manager.disconnectServer(serverName)
      }
      if (this.onToggleEnabled) {
        await this.onToggleEnabled(serverName, nextEnabled)
      } else {
        persistMcpServerDisabledState(server, !nextEnabled, {
          cwd: this.cwd,
          homeDir: this.homeDir
        })
      }
      this.manager.refreshDiscovery()
      if (nextEnabled) {
        await this.manager.connectServer(serverName).catch(() => undefined)
      }
      this.state = { ...this.state, busyAction: undefined }
      this.refreshServers(nextEnabled ? `Enabled ${serverName}` : `Disabled ${serverName}`)
      return nextEnabled
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.state = { ...this.state, busyAction: undefined, error: message }
      this.refreshServers(`Failed to toggle ${serverName}: ${message}`)
      return !nextEnabled
    }
  }

  async triggerOAuthLogin(serverName: string): Promise<boolean> {
    const server = this.state.servers.find((s) => s.spec.name === serverName)
    if (!server) return false
    if (!isHttpOrSseMcpServer(server)) {
      this.state = {
        ...this.state,
        notice: `OAuth applies only to HTTP/SSE MCP servers (${serverName} is ${server.spec.transport}).`
      }
      this.onChange?.()
      return false
    }
    this.state = {
      ...this.state,
      busyAction: `Authenticating OAuth for ${serverName}…`,
      error: undefined,
      notice: undefined
    }
    this.onChange?.()
    try {
      if (this.onOAuthLogin) {
        await this.onOAuthLogin(serverName)
      } else {
        await this.manager.authenticateServerOAuth(serverName)
        await this.manager.connectServer(serverName)
      }
      this.state = { ...this.state, busyAction: undefined }
      this.refreshServers(`OAuth authenticated for ${serverName}`)
      return true
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.state = { ...this.state, busyAction: undefined, error: message }
      this.refreshServers(`OAuth login failed: ${message}`)
      return false
    }
  }

  async triggerOAuthLogout(serverName: string): Promise<boolean> {
    const server = this.state.servers.find((s) => s.spec.name === serverName)
    if (!server) return false
    this.state = {
      ...this.state,
      busyAction: `Clearing OAuth token for ${serverName}…`,
      error: undefined
    }
    this.onChange?.()
    try {
      if (this.onOAuthLogout) {
        await this.onOAuthLogout(serverName)
      } else {
        deleteStoredMcpOAuthGrant(this.homeDir, serverName)
        this.manager.disconnectServer(serverName)
      }
      this.state = { ...this.state, busyAction: undefined }
      this.refreshServers(`Logged out OAuth for ${serverName}`)
      return true
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.state = { ...this.state, busyAction: undefined, error: message }
      this.refreshServers(`OAuth logout failed: ${message}`)
      return false
    }
  }

  async openResourceDetail(resource: McpResourceSchema): Promise<void> {
    this.state = {
      ...this.state,
      view: "resource-detail",
      activeResource: resource,
      activeResourceContent: undefined,
      detailScrollOffset: 0,
      busyAction: `Reading ${resource.uri}…`,
      error: undefined,
      notice: undefined
    }
    this.onChange?.()
    try {
      const result = await this.manager.readResource(resource.serverName, resource.uri)
      this.state = {
        ...this.state,
        activeResourceContent: result,
        busyAction: undefined
      }
      this.onChange?.()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.state = {
        ...this.state,
        busyAction: undefined,
        error: message,
        notice: `Failed to read resource: ${message}`
      }
      this.onChange?.()
    }
  }

  async openPromptDetail(prompt: McpPromptSchema): Promise<void> {
    this.state = {
      ...this.state,
      view: "prompt-detail",
      activePrompt: prompt,
      activePromptPreview: undefined,
      detailScrollOffset: 0,
      error: undefined,
      notice: undefined
    }
    this.onChange?.()

    // Preview prompt automatically if it has no required arguments
    const hasRequiredArgs = (prompt.arguments ?? []).some((arg) => arg.required)
    if (!hasRequiredArgs) {
      this.state = { ...this.state, busyAction: `Loading prompt ${prompt.name}…` }
      this.onChange?.()
      try {
        const preview = await this.manager.getPrompt(prompt.serverName, prompt.name, {})
        this.state = {
          ...this.state,
          activePromptPreview: preview,
          busyAction: undefined
        }
        this.onChange?.()
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        this.state = { ...this.state, busyAction: undefined, error: message }
        this.onChange?.()
      }
    }
  }

  private close(result: McpManagerModalResult): ModalKeyResult<McpManagerModalResult> {
    this.onClose?.(result)
    return { handled: true, close: true, result }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<McpManagerModalResult> {
    const name = (key.name ?? "").toLowerCase()
    const seq = key.sequence ?? ""

    if (key.ctrl && name === "c") {
      return this.close({ action: "close" })
    }

    // ---- View 1: Server List ----
    if (this.state.view === "servers") {
      if (this.state.searchMode) {
        if (name === "escape") {
          const servers = this.state.servers
          this.state = {
            ...this.state,
            searchMode: false,
            searchQuery: "",
            filteredServers: servers,
            selectedServerIndex: 0,
            serverScrollOffset: 0
          }
          this.onChange?.()
          return { handled: true, redraw: true }
        }
        if (name === "return" || name === "kpenter") {
          this.state = { ...this.state, searchMode: false }
          this.onChange?.()
          return { handled: true, redraw: true }
        }
        if (name === "backspace") {
          const nextQuery = this.state.searchQuery.slice(0, -1)
          const filteredServers = filterServers(this.state.servers, nextQuery)
          this.state = {
            ...this.state,
            searchQuery: nextQuery,
            filteredServers,
            selectedServerIndex: 0,
            serverScrollOffset: 0
          }
          this.onChange?.()
          return { handled: true, redraw: true }
        }
        if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " " && seq <= "~") {
          const nextQuery = `${this.state.searchQuery}${seq}`
          const filteredServers = filterServers(this.state.servers, nextQuery)
          this.state = {
            ...this.state,
            searchQuery: nextQuery,
            filteredServers,
            selectedServerIndex: 0,
            serverScrollOffset: 0
          }
          this.onChange?.()
          return { handled: true, redraw: true }
        }
        return { handled: true, redraw: false }
      }

      if (name === "escape" || (!key.ctrl && !key.meta && seq === "q")) {
        return this.close({ action: "close" })
      }
      if (!key.ctrl && !key.meta && seq === "/") {
        this.state = { ...this.state, searchMode: true }
        this.onChange?.()
        return { handled: true, redraw: true }
      }

      const total = this.state.filteredServers.length
      if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
        const clamped = this.clampList(
          this.state.selectedServerIndex - 1,
          this.state.serverScrollOffset,
          total
        )
        this.state = {
          ...this.state,
          selectedServerIndex: clamped.index,
          serverScrollOffset: clamped.offset,
          notice: undefined
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
        const clamped = this.clampList(
          this.state.selectedServerIndex + 1,
          this.state.serverScrollOffset,
          total
        )
        this.state = {
          ...this.state,
          selectedServerIndex: clamped.index,
          serverScrollOffset: clamped.offset,
          notice: undefined
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }

      const selected = this.state.filteredServers[this.state.selectedServerIndex]
      if (!selected) return { handled: true, redraw: false }

      if (name === "return" || name === "kpenter" || name === "right") {
        void this.openServerDetail(selected.spec.name)
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "r") {
        void this.reconnectServer(selected.spec.name)
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "d") {
        this.disconnectServer(selected.spec.name)
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "e") {
        void this.toggleServerEnabled(selected.spec.name)
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "o") {
        void this.triggerOAuthLogin(selected.spec.name)
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "l") {
        void this.triggerOAuthLogout(selected.spec.name)
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // ---- View 2: Server Detail (Tools | Resources | Prompts) ----
    if (this.state.view === "server-detail") {
      if (name === "escape" || name === "backspace" || (!key.ctrl && !key.meta && seq === "q")) {
        this.state = {
          ...this.state,
          view: "servers",
          activeTool: undefined,
          activeResource: undefined,
          activeResourceContent: undefined,
          activePrompt: undefined,
          activePromptPreview: undefined,
          error: undefined,
          notice: undefined
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }

      const server = this.getActiveServer()
      if (!server) {
        this.state = { ...this.state, view: "servers" }
        this.onChange?.()
        return { handled: true, redraw: true }
      }

      if (name === "tab" || name === "left" || name === "right") {
        const dir: 1 | -1 = name === "left" || (name === "tab" && key.shift) ? -1 : 1
        const nextTab = cycleModalTab(this.state.detailTabs, this.state.detailTab, dir)
        this.state = {
          ...this.state,
          detailTab: nextTab,
          selectedItemIndex: 0,
          itemScrollOffset: 0,
          error: undefined,
          notice: undefined
        }
        this.onChange?.()
        if (nextTab === "resources" && server.status === "connected" && server.resources === undefined) {
          void this.manager.listResources(server.spec.name).then(() => this.refreshServers()).catch(() => undefined)
        } else if (nextTab === "prompts" && server.status === "connected" && server.prompts === undefined) {
          void this.manager.listPrompts(server.spec.name).then(() => this.refreshServers()).catch(() => undefined)
        }
        return { handled: true, redraw: true }
      }

      if (!key.ctrl && !key.meta && seq === "1") {
        this.state = { ...this.state, detailTab: "tools", selectedItemIndex: 0, itemScrollOffset: 0 }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "2") {
        this.state = { ...this.state, detailTab: "resources", selectedItemIndex: 0, itemScrollOffset: 0 }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "3") {
        this.state = { ...this.state, detailTab: "prompts", selectedItemIndex: 0, itemScrollOffset: 0 }
        this.onChange?.()
        return { handled: true, redraw: true }
      }

      const itemCount = this.getCurrentDetailListLength(server)
      if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
        const clamped = this.clampList(
          this.state.selectedItemIndex - 1,
          this.state.itemScrollOffset,
          itemCount
        )
        this.state = {
          ...this.state,
          selectedItemIndex: clamped.index,
          itemScrollOffset: clamped.offset
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
        const clamped = this.clampList(
          this.state.selectedItemIndex + 1,
          this.state.itemScrollOffset,
          itemCount
        )
        this.state = {
          ...this.state,
          selectedItemIndex: clamped.index,
          itemScrollOffset: clamped.offset
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }

      if (name === "return" || name === "kpenter") {
        if (this.state.detailTab === "tools") {
          const tool = server.tools[this.state.selectedItemIndex]
          if (tool) {
            this.state = {
              ...this.state,
              view: "tool-detail",
              activeTool: tool,
              detailScrollOffset: 0,
              error: undefined
            }
            this.onChange?.()
          }
        } else if (this.state.detailTab === "resources") {
          const resource = server.resources?.[this.state.selectedItemIndex]
          if (resource) {
            void this.openResourceDetail(resource)
          }
        } else if (this.state.detailTab === "prompts") {
          const prompt = server.prompts?.[this.state.selectedItemIndex]
          if (prompt) {
            void this.openPromptDetail(prompt)
          }
        }
        return { handled: true, redraw: true }
      }

      // Server lifecycle & OAuth actions
      if (!key.ctrl && !key.meta && seq === "r") {
        void this.reconnectServer(server.spec.name)
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "d") {
        this.disconnectServer(server.spec.name)
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "e") {
        void this.toggleServerEnabled(server.spec.name)
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "o") {
        void this.triggerOAuthLogin(server.spec.name)
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "l") {
        void this.triggerOAuthLogout(server.spec.name)
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // ---- Views 3/4/5: Leaf Detail Views (tool / resource / prompt) ----
    if (name === "escape" || name === "backspace" || (!key.ctrl && !key.meta && seq === "q")) {
      this.state = {
        ...this.state,
        view: "server-detail",
        activeTool: undefined,
        activeResource: undefined,
        activeResourceContent: undefined,
        activePrompt: undefined,
        activePromptPreview: undefined,
        detailScrollOffset: 0,
        error: undefined,
        notice: undefined
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
      this.state = { ...this.state, detailScrollOffset: Math.max(0, this.state.detailScrollOffset - 1) }
      this.onChange?.()
      return { handled: true, redraw: true }
    }
    if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
      this.state = { ...this.state, detailScrollOffset: this.state.detailScrollOffset + 1 }
      this.onChange?.()
      return { handled: true, redraw: true }
    }
    if (name === "pageup") {
      this.state = {
        ...this.state,
        detailScrollOffset: Math.max(0, this.state.detailScrollOffset - this.state.maxVisibleRows)
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }
    if (name === "pagedown") {
      this.state = {
        ...this.state,
        detailScrollOffset: this.state.detailScrollOffset + this.state.maxVisibleRows
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (
      this.state.view === "prompt-detail" &&
      this.state.activePrompt &&
      (name === "return" || name === "kpenter")
    ) {
      return this.close({
        action: "invoke-prompt",
        serverName: this.state.activePrompt.serverName,
        promptName: this.state.activePrompt.name,
        ...(this.state.activePromptPreview
          ? {
              renderedMessages: this.state.activePromptPreview.messages.map((m) => ({
                role: m.role,
                content: m.content
              }))
            }
          : {})
      })
    }

    return { handled: true, redraw: false }
  }
}

export function createMcpManagerModalDescriptor(
  options: CreateMcpManagerModalOptions
): {
  readonly controller: McpManagerModalController
  readonly descriptor: ModalOverlayDescriptor<McpManagerModalState, McpManagerModalResult>
} {
  const controller = new McpManagerModalController(options)
  const descriptor: ModalOverlayDescriptor<McpManagerModalState, McpManagerModalResult> = {
    id: "mcp-manager-modal",
    kind: "mcp",
    title: "MCP Manager",
    priority: "modal",
    dismissible: true,
    getState: () => controller.getState(),
    handleKey: (key) => controller.handleKey(key)
  }
  return { controller, descriptor }
}

/**
 * Render the multi-level `/mcp` manager modal into `container`.
 */
export function renderMcpManagerModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: McpManagerModalState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  container.border = true
  container.borderStyle = "single"
  container.borderColor = theme.text.accent
  container.paddingLeft = 1
  container.paddingRight = 1
  container.flexDirection = "column"

  // Breadcrumb Header
  const crumbs: Array<string> = ["MCP Servers"]
  if (state.activeServerName && state.view !== "servers") {
    crumbs.push(state.activeServerName)
  }
  if (state.view === "tool-detail" && state.activeTool) {
    crumbs.push(`Tool: ${state.activeTool.name}`)
  } else if (state.view === "resource-detail" && state.activeResource) {
    crumbs.push(`Resource: ${state.activeResource.name}`)
  } else if (state.view === "prompt-detail" && state.activePrompt) {
    crumbs.push(`Prompt: ${state.activePrompt.name}`)
  }

  const busySuffix = state.busyAction ? `  (${state.busyAction})` : ""
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)(crumbs.join(" › ")))}${fg(theme.feedback.info)(busySuffix)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  if (state.view === "servers") {
    if (state.searchMode || state.searchQuery.length > 0) {
      container.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.text.muted)("Filter: ")}${bold(fg(theme.text.primary)(`${state.searchQuery}${state.searchMode ? "▌" : ""}`))}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }

    if (state.filteredServers.length === 0) {
      container.add(
        new TextRenderable(renderer, {
          content:
            state.servers.length === 0
              ? "No MCP servers configured. Add one via 'psionic-code mcp add <name> <cmd|url>'."
              : `No MCP servers matching "${state.searchQuery}".`,
          fg: theme.text.muted,
          width: "100%",
          marginTop: 1,
          wrapMode: "word"
        })
      )
    } else {
      const slice = state.filteredServers.slice(
        state.serverScrollOffset,
        state.serverScrollOffset + state.maxVisibleRows
      )
      for (let i = 0; i < slice.length; i += 1) {
        const idx = state.serverScrollOffset + i
        const srv = slice[i]!
        const isSelected = idx === state.selectedServerIndex
        const pointer = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        const glyph = getMcpStatusGlyph(srv.status)
        const statusColor = getMcpStatusColor(srv.status, theme)
        const oauthStatus = state.oauthStatusByServer[srv.spec.name] ?? "none"
        const oauthBadge =
          oauthStatus === "authenticated"
            ? " · OAuth ✓"
            : oauthStatus === "expired"
              ? " · OAuth expired"
              : ""
        const counts = `${srv.tools.length}t/${srv.resources?.length ?? 0}r/${srv.prompts?.length ?? 0}p`
        const transport = srv.spec.unsupported === "sse" ? "sse" : srv.spec.transport

        container.add(
          new TextRenderable(renderer, {
            content: isSelected
              ? t`${fg(theme.text.accent)(pointer)}${bold(fg(statusColor)(glyph))} ${bold(fg(theme.text.primary)(srv.spec.name))} ${fg(theme.text.secondary)(`[${transport} · ${srv.status}]`)} ${fg(theme.text.muted)(`· ${counts}${oauthBadge}`)}`
              : t`${fg(theme.text.muted)(pointer)}${fg(statusColor)(glyph)} ${fg(theme.text.primary)(srv.spec.name)} ${fg(theme.text.muted)(`[${transport} · ${srv.status}]`)} ${fg(theme.text.subtle)(`· ${counts}${oauthBadge}`)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }
  } else if (state.view === "server-detail") {
    const server = state.servers.find((s) => s.spec.name === state.activeServerName)
    if (server) {
      const statusColor = getMcpStatusColor(server.status, theme)
      const oauthStatus = state.oauthStatusByServer[server.spec.name] ?? "none"
      const endpointInfo = server.spec.url ?? server.spec.command ?? "(unknown target)"
      container.add(
        new TextRenderable(renderer, {
          content: t`${fg(statusColor)(`${getMcpStatusGlyph(server.status)} ${server.status}`)} ${fg(theme.text.muted)(`· ${server.spec.transport} · ${endpointInfo}`)}${isHttpOrSseMcpServer(server) ? fg(theme.feedback.info)(` · OAuth: ${oauthStatus}`) : ""}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
      if (server.error) {
        container.add(
          new TextRenderable(renderer, {
            content: t`${fg(theme.feedback.error)(`Error: ${server.error}`)}`,
            width: "100%",
            wrapMode: "word"
          })
        )
      }

      // Tabs
      const tabBar = state.detailTabs
        .map((tab) => {
          const text = `${tab.label} (${tab.badge ?? "0"})`
          return tab.id === state.detailTab ? `[${text}]` : ` ${text} `
        })
        .join("  ")
      container.add(
        new TextRenderable(renderer, {
          content: tabBar,
          fg: theme.text.primary,
          width: "100%",
          height: 1,
          marginTop: 1,
          truncate: true
        })
      )

      if (state.detailTab === "tools") {
        if (server.tools.length === 0) {
          container.add(
            new TextRenderable(renderer, {
              content:
                server.status === "connected"
                  ? "No tools exposed by this server."
                  : "Connect server (press r) to list tools.",
              fg: theme.text.muted,
              width: "100%"
            })
          )
        } else {
          const slice = server.tools.slice(
            state.itemScrollOffset,
            state.itemScrollOffset + state.maxVisibleRows
          )
          for (let i = 0; i < slice.length; i += 1) {
            const idx = state.itemScrollOffset + i
            const tool = slice[i]!
            const isSelected = idx === state.selectedItemIndex
            const pointer = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
            const badges = formatToolAnnotationBadges(tool)
            const badgeText = badges.length > 0 ? ` [${badges.join(", ")}]` : ""
            container.add(
              new TextRenderable(renderer, {
                content: isSelected
                  ? t`${fg(theme.text.accent)(pointer)}${bold(fg(theme.text.primary)(tool.name))}${fg(theme.feedback.warning)(badgeText)} ${fg(theme.text.secondary)(tool.description ?? "")}`
                  : t`${fg(theme.text.muted)(pointer)}${fg(theme.text.primary)(tool.name)}${fg(theme.text.subtle)(badgeText)} ${fg(theme.text.muted)(tool.description ?? "")}`,
                width: "100%",
                height: 1,
                truncate: true
              })
            )
          }
        }
      } else if (state.detailTab === "resources") {
        const resources = server.resources ?? []
        if (resources.length === 0) {
          container.add(
            new TextRenderable(renderer, {
              content:
                server.status === "connected"
                  ? "No resources exposed by this server."
                  : "Connect server (press r) to list resources.",
              fg: theme.text.muted,
              width: "100%"
            })
          )
        } else {
          const slice = resources.slice(
            state.itemScrollOffset,
            state.itemScrollOffset + state.maxVisibleRows
          )
          for (let i = 0; i < slice.length; i += 1) {
            const idx = state.itemScrollOffset + i
            const res = slice[i]!
            const isSelected = idx === state.selectedItemIndex
            const pointer = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
            const mime = res.mimeType ? ` (${res.mimeType})` : ""
            container.add(
              new TextRenderable(renderer, {
                content: isSelected
                  ? t`${fg(theme.text.accent)(pointer)}${bold(fg(theme.text.primary)(res.name))} ${fg(theme.syntax.link)(res.uri)}${fg(theme.text.muted)(mime)}`
                  : t`${fg(theme.text.muted)(pointer)}${fg(theme.text.primary)(res.name)} ${fg(theme.text.muted)(res.uri)}${fg(theme.text.subtle)(mime)}`,
                width: "100%",
                height: 1,
                truncate: true
              })
            )
          }
        }
      } else {
        const prompts = server.prompts ?? []
        if (prompts.length === 0) {
          container.add(
            new TextRenderable(renderer, {
              content:
                server.status === "connected"
                  ? "No prompts exposed by this server."
                  : "Connect server (press r) to list prompts.",
              fg: theme.text.muted,
              width: "100%"
            })
          )
        } else {
          const slice = prompts.slice(
            state.itemScrollOffset,
            state.itemScrollOffset + state.maxVisibleRows
          )
          for (let i = 0; i < slice.length; i += 1) {
            const idx = state.itemScrollOffset + i
            const pr = slice[i]!
            const isSelected = idx === state.selectedItemIndex
            const pointer = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
            const argCount = pr.arguments?.length ?? 0
            container.add(
              new TextRenderable(renderer, {
                content: isSelected
                  ? t`${fg(theme.text.accent)(pointer)}${bold(fg(theme.text.primary)(pr.name))} ${fg(theme.text.muted)(`(${argCount} args)`)} ${fg(theme.text.secondary)(pr.description ?? "")}`
                  : t`${fg(theme.text.muted)(pointer)}${fg(theme.text.primary)(pr.name)} ${fg(theme.text.subtle)(`(${argCount} args)`)} ${fg(theme.text.muted)(pr.description ?? "")}`,
                width: "100%",
                height: 1,
                truncate: true
              })
            )
          }
        }
      }
    }
  } else if (state.view === "tool-detail" && state.activeTool) {
    const tool = state.activeTool
    const badges = formatToolAnnotationBadges(tool)
    container.add(
      new TextRenderable(renderer, {
        content: tool.description ?? "(no description)",
        fg: theme.text.secondary,
        width: "100%",
        marginTop: 1,
        wrapMode: "word"
      })
    )
    if (badges.length > 0) {
      container.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.text.muted)("Annotations: ")}${fg(theme.feedback.warning)(badges.join(" · "))}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
    const schemaLines = JSON.stringify(tool.inputSchema ?? {}, null, 2).split(/\r?\n/)
    const slice = schemaLines.slice(
      state.detailScrollOffset,
      state.detailScrollOffset + state.maxVisibleRows
    )
    for (const line of slice) {
      container.add(
        new TextRenderable(renderer, {
          content: line,
          fg: theme.syntax.code,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  } else if (state.view === "resource-detail" && state.activeResource) {
    container.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.syntax.link)(state.activeResource.uri)} ${fg(theme.text.muted)(state.activeResource.mimeType ? `(${state.activeResource.mimeType})` : "")}`,
        width: "100%",
        height: 1,
        marginTop: 1,
        truncate: true
      })
    )
    if (state.activeResourceContent) {
      const contentLines: Array<string> = []
      for (const item of state.activeResourceContent.contents) {
        if (item.kind === "text" && item.text !== undefined) {
          contentLines.push(...item.text.split(/\r?\n/))
        } else {
          contentLines.push(
            `[binary blob · ${item.byteLength} bytes${item.mimeType ? ` · ${item.mimeType}` : ""}${item.spilledFilePath ? ` · saved to ${item.spilledFilePath}` : ""}]`
          )
        }
      }
      const slice = contentLines.slice(
        state.detailScrollOffset,
        state.detailScrollOffset + state.maxVisibleRows
      )
      for (const line of slice) {
        container.add(
          new TextRenderable(renderer, {
            content: line.length > 0 ? line : " ",
            fg: theme.text.primary,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    } else if (!state.busyAction && !state.error) {
      container.add(
        new TextRenderable(renderer, {
          content: "No content returned.",
          fg: theme.text.muted,
          width: "100%"
        })
      )
    }
  } else if (state.view === "prompt-detail" && state.activePrompt) {
    const pr = state.activePrompt
    container.add(
      new TextRenderable(renderer, {
        content: pr.description ?? "(no description)",
        fg: theme.text.secondary,
        width: "100%",
        marginTop: 1,
        wrapMode: "word"
      })
    )
    if (pr.arguments && pr.arguments.length > 0) {
      for (const arg of pr.arguments) {
        container.add(
          new TextRenderable(renderer, {
            content: t`  ${bold(fg(theme.text.primary)(arg.name))}${arg.required ? fg(theme.feedback.warning)(" (required)") : fg(theme.text.muted)(" (optional)")}: ${fg(theme.text.secondary)(arg.description ?? "")}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }
    if (state.activePromptPreview) {
      const previewLines = state.activePromptPreview.messages.flatMap((m) => [
        `[${m.role}]`,
        ...m.content.split(/\r?\n/)
      ])
      const slice = previewLines.slice(
        state.detailScrollOffset,
        state.detailScrollOffset + state.maxVisibleRows
      )
      for (const line of slice) {
        container.add(
          new TextRenderable(renderer, {
            content: line,
            fg: theme.text.primary,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }
  }

  // Footer hints / notice / error
  const hints =
    state.view === "servers"
      ? SERVERS_VIEW_HINTS
      : state.view === "server-detail"
        ? SERVER_DETAIL_HINTS
        : LEAF_DETAIL_HINTS

  container.add(
    new TextRenderable(renderer, {
      content: state.error ?? state.notice ?? formatModalActionHints(hints),
      fg: state.error
        ? theme.feedback.error
        : state.notice
          ? theme.text.accent
          : theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}
