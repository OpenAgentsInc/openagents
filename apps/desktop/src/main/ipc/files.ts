// Firm reason: 6 (Electron main workspace filesystem, external editor launch, folder-switch, and workspace-keyed LSP IPC domain handlers #14325/#14948).
import fs from "node:fs"
import path from "node:path"
import {
  LspStdioClient,
  type LspDefinitionResult,
  type LspHoverResult,
  type StdioLspServerConfig
} from "@openagentsinc/agent/lsp/lspStdioClient.ts"
import {
  validateIdeLspQueryParams,
  type DesktopFilesExtendedIdeMethod
} from "../../shared/ipc.ts"
import { detectInstalledExternalApps, openPathInExternalApp } from "../files/apps.ts"
import {
  disposeFilesSearchWorker,
  listWorkspaceDirectory,
  readWorkspaceFile,
  resolveWorkspaceAbsolutePath,
  searchWorkspaceFiles,
  writeWorkspaceFile
} from "../ide/files.ts"
import { revealInFileManager } from "../native.ts"
import { shouldBypassCloudAuthForSubmit } from "../providers/byokDesktopHelpers.ts"
import type { IdeInvokeContext } from "./ipcTypes.ts"

const DEFAULT_DESKTOP_LSP_IDLE_MS = 5 * 60_000

const BUILTIN_LSP_CANDIDATES: ReadonlyArray<{
  readonly id: string
  readonly binary: string
  readonly args: ReadonlyArray<string>
  readonly extensions: ReadonlyArray<string>
}> = [
  {
    id: "typescript",
    binary: "typescript-language-server",
    args: ["--stdio"],
    extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]
  },
  {
    id: "pyright",
    binary: "pyright-langserver",
    args: ["--stdio"],
    extensions: [".py", ".pyi"]
  },
  {
    id: "rust-analyzer",
    binary: "rust-analyzer",
    args: [],
    extensions: [".rs"]
  },
  {
    id: "gopls",
    binary: "gopls",
    args: [],
    extensions: [".go"]
  },
  {
    id: "clangd",
    binary: "clangd",
    args: [],
    extensions: [".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".hh"]
  }
]

function resolveExecutableOnPath(binary: string): string | null {
  if (path.isAbsolute(binary)) {
    try {
      fs.accessSync(binary, fs.constants.X_OK)
      return binary
    } catch {
      return null
    }
  }
  const pathEnv = process.env["PATH"] ?? ""
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue
    const candidate = path.join(dir, binary)
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      return candidate
    } catch {
      // Keep scanning PATH
    }
  }
  return null
}

export interface DesktopWorkspaceLspManager {
  readonly registerServerConfig: (config: StdioLspServerConfig) => void
  readonly clearServerConfigs: () => void
  readonly hover: (
    workspaceRoot: string,
    input: {
      readonly filePath: string
      readonly line: number
      readonly character?: number | undefined
      readonly symbol?: string | undefined
    }
  ) => Promise<LspHoverResult>
  readonly definition: (
    workspaceRoot: string,
    input: {
      readonly filePath: string
      readonly line: number
      readonly character?: number | undefined
      readonly symbol?: string | undefined
    }
  ) => Promise<LspDefinitionResult>
  readonly disposeWorkspace: (workspaceRoot: string) => void
  readonly disposeAll: () => void
  readonly getActiveClientCount: () => number
}

export function createDesktopWorkspaceLspManager(options?: {
  readonly servers?: ReadonlyArray<StdioLspServerConfig> | undefined
  readonly idleTimeoutMs?: number | undefined
}): DesktopWorkspaceLspManager {
  const idleTimeoutMs = Math.max(50, Math.trunc(options?.idleTimeoutMs ?? DEFAULT_DESKTOP_LSP_IDLE_MS))
  const customConfigs: Array<StdioLspServerConfig> = [...(options?.servers ?? [])]
  const entries = new Map<
    string,
    {
      readonly workspaceKey: string
      readonly client: LspStdioClient
      idleTimer: ReturnType<typeof setTimeout> | null
    }
  >()

  const resolveServerForFile = (absFilePath: string): StdioLspServerConfig | null => {
    const ext = path.extname(absFilePath).toLowerCase()
    if (!ext) return null
    for (let i = customConfigs.length - 1; i >= 0; i -= 1) {
      const cfg = customConfigs[i]!
      if (cfg.extensions.some((e) => (e.startsWith(".") ? e.toLowerCase() : `.${e.toLowerCase()}`) === ext)) {
        return cfg
      }
    }
    for (const cand of BUILTIN_LSP_CANDIDATES) {
      if (!cand.extensions.includes(ext)) continue
      const resolvedBin = resolveExecutableOnPath(cand.binary)
      if (resolvedBin) {
        return {
          id: cand.id,
          command: resolvedBin,
          args: cand.args,
          extensions: cand.extensions
        }
      }
    }
    return null
  }

  const touchIdleTimer = (mapKey: string): void => {
    const entry = entries.get(mapKey)
    if (!entry) return
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer)
    }
    entry.idleTimer = setTimeout(() => {
      const cur = entries.get(mapKey)
      if (cur) {
        entries.delete(mapKey)
        cur.client.dispose()
      }
    }, idleTimeoutMs)
    entry.idleTimer.unref?.()
  }

  const getOrCreateClient = (workspaceRoot: string, cfg: StdioLspServerConfig): LspStdioClient => {
    const canonRoot = path.resolve(workspaceRoot)
    const mapKey = `${canonRoot}::${cfg.id}`
    const existing = entries.get(mapKey)
    if (existing && existing.client.isRunning()) {
      touchIdleTimer(mapKey)
      return existing.client
    }
    if (existing) {
      if (existing.idleTimer) clearTimeout(existing.idleTimer)
      existing.client.dispose()
      entries.delete(mapKey)
    }
    const client = new LspStdioClient({
      id: cfg.id,
      command: cfg.command,
      args: cfg.args,
      cwd: canonRoot,
      env: cfg.env,
      initializationOptions: cfg.initializationOptions,
      languageIds: cfg.languageIds,
      requestTimeoutMs: cfg.requestTimeoutMs,
      diagnosticsWaitMs: cfg.diagnosticsWaitMs,
      scrubEnv: cfg.scrubEnv,
      envAllowlist: cfg.envAllowlist
    })
    entries.set(mapKey, { workspaceKey: canonRoot, client, idleTimer: null })
    touchIdleTimer(mapKey)
    return client
  }

  return {
    registerServerConfig: (cfg) => {
      customConfigs.push(cfg)
    },
    clearServerConfigs: () => {
      customConfigs.length = 0
    },
    hover: async (workspaceRoot, input) => {
      const cfg = resolveServerForFile(input.filePath)
      if (!cfg) {
        throw new Error(`No LSP server configured for '${path.extname(input.filePath) || input.filePath}'.`)
      }
      const client = getOrCreateClient(workspaceRoot, cfg)
      const res = await client.hover(input)
      touchIdleTimer(`${path.resolve(workspaceRoot)}::${cfg.id}`)
      return res
    },
    definition: async (workspaceRoot, input) => {
      const cfg = resolveServerForFile(input.filePath)
      if (!cfg) {
        throw new Error(`No LSP server configured for '${path.extname(input.filePath) || input.filePath}'.`)
      }
      const client = getOrCreateClient(workspaceRoot, cfg)
      const res = await client.definition(input)
      touchIdleTimer(`${path.resolve(workspaceRoot)}::${cfg.id}`)
      return res
    },
    disposeWorkspace: (workspaceRoot) => {
      const canon = path.resolve(workspaceRoot)
      for (const [k, entry] of [...entries.entries()]) {
        if (entry.workspaceKey === canon) {
          if (entry.idleTimer) clearTimeout(entry.idleTimer)
          entry.client.dispose()
          entries.delete(k)
        }
      }
    },
    disposeAll: () => {
      for (const [, entry] of [...entries.entries()]) {
        if (entry.idleTimer) clearTimeout(entry.idleTimer)
        entry.client.dispose()
      }
      entries.clear()
    },
    getActiveClientCount: () => entries.size
  }
}

export const defaultDesktopLspManager = createDesktopWorkspaceLspManager()

export function disposeDesktopFilesSubsystems(): Promise<void> {
  defaultDesktopLspManager.disposeAll()
  return disposeFilesSearchWorker()
}

const FILES_METHODS = new Set<DesktopFilesExtendedIdeMethod>([
  "ideListDir",
  "ideSearchFiles",
  "ideReadFile",
  "ideWriteFile",
  "ideRevealPath",
  "ideDetectApps",
  "ideOpenInApp",
  "idePickFolder",
  "ideSwitchFolder",
  "ideLspHover",
  "ideLspDefinition"
])

export function isFilesIdeMethod(method: string): method is DesktopFilesExtendedIdeMethod {
  return FILES_METHODS.has(method as DesktopFilesExtendedIdeMethod)
}

export async function handleFilesIdeInvoke(
  ctx: IdeInvokeContext,
  method: DesktopFilesExtendedIdeMethod,
  params: Record<string, unknown>,
  options?: { readonly lspManager?: DesktopWorkspaceLspManager | undefined }
): Promise<Record<string, unknown>> {
  const rt = ctx.ensureRuntime()

  switch (method) {
    case "ideListDir": {
      const relDir = typeof params["relDir"] === "string" ? params["relDir"] : ""
      return await listWorkspaceDirectory(rt.activeCwd, relDir)
    }

    case "ideSearchFiles": {
      const query = typeof params["query"] === "string" ? params["query"] : ""
      const limit =
        typeof params["limit"] === "number" ? Math.max(1, Math.min(200, params["limit"])) : 60
      const fuzzy = typeof params["fuzzy"] === "boolean" ? params["fuzzy"] : undefined
      return {
        ok: true,
        files: await searchWorkspaceFiles(rt.activeCwd, query, limit, { fuzzy })
      }
    }

    case "ideReadFile": {
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      return (await readWorkspaceFile(rt.activeCwd, relPath)) as unknown as Record<string, unknown>
    }

    case "ideWriteFile": {
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      const content = typeof params["content"] === "string" ? params["content"] : ""
      const res = await writeWorkspaceFile(rt.activeCwd, relPath, content)
      if (res.ok) {
        void ctx.refreshGitStatusAndPush().catch(() => undefined)
      }
      return res as unknown as Record<string, unknown>
    }

    case "ideRevealPath": {
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      const abs = relPath ? await resolveWorkspaceAbsolutePath(rt.activeCwd, relPath) : rt.activeCwd
      return { ok: abs ? revealInFileManager(abs) : false }
    }

    case "ideDetectApps": {
      return { ok: true, apps: detectInstalledExternalApps() }
    }

    case "ideOpenInApp": {
      const appId =
        typeof params["appId"] === "string" ? params["appId"] : rt.prefs.preferredEditor
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      const line =
        typeof params["line"] === "number" && Number.isFinite(params["line"])
          ? params["line"]
          : undefined
      const column =
        typeof params["column"] === "number" && Number.isFinite(params["column"])
          ? params["column"]
          : undefined
      const abs = relPath ? await resolveWorkspaceAbsolutePath(rt.activeCwd, relPath) : rt.activeCwd
      if (!abs) return { ok: false, error: "Path not found in workspace." }
      return openPathInExternalApp(appId, abs, {
        ...(line !== undefined ? { line } : {}),
        ...(column !== undefined ? { column } : {}),
        workspaceRoot: rt.activeCwd
      })
    }

    case "idePickFolder": {
      if (
        rt.authVerified ||
        rt.localOnlyMode ||
        shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)
      ) {
        await ctx.pickWorkingDirectory()
      }
      return { ok: true, cwd: rt.activeCwd }
    }

    case "ideSwitchFolder": {
      const target = typeof params["path"] === "string" ? params["path"] : ""
      if (!target) {
        return { ok: false, error: "Folder path is required.", cwd: rt.activeCwd }
      }
      if (
        !(
          rt.authVerified ||
          rt.localOnlyMode ||
          shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)
        )
      ) {
        return { ok: false, error: "Authentication required.", cwd: rt.activeCwd }
      }
      const prevCwd = rt.activeCwd
      const res = await rt.cwdSwitcher.requestSwitch(target)
      if (!res.ok) {
        return {
          ok: false,
          canceled: res.reason === "canceled",
          error:
            res.reason === "invalid"
              ? "Folder does not exist."
              : res.reason === "canceled"
                ? "Workspace switch canceled."
                : "Could not switch workspace folder.",
          cwd: rt.activeCwd
        }
      }
      if (prevCwd && prevCwd !== rt.activeCwd) {
        ;(options?.lspManager ?? defaultDesktopLspManager).disposeWorkspace(prevCwd)
      }
      return { ok: true, cwd: rt.activeCwd }
    }

    case "ideLspHover":
    case "ideLspDefinition": {
      const validated = validateIdeLspQueryParams(params)
      if (!validated.ok) {
        return { ok: false, error: validated.error }
      }
      const absPath = await resolveWorkspaceAbsolutePath(rt.activeCwd, validated.value.relPath)
      if (!absPath) {
        return { ok: false, error: "File outside workspace or not found." }
      }
      const lspMgr = options?.lspManager ?? defaultDesktopLspManager
      try {
        if (method === "ideLspHover") {
          const hover = await lspMgr.hover(rt.activeCwd, {
            filePath: absPath,
            line: validated.value.line,
            character: validated.value.character,
            symbol: validated.value.symbol
          })
          return { ok: true, ...hover }
        }
        const defs = await lspMgr.definition(rt.activeCwd, {
          filePath: absPath,
          line: validated.value.line,
          character: validated.value.character,
          symbol: validated.value.symbol
        })
        return { ok: true, ...defs }
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        }
      }
    }
  }
}
