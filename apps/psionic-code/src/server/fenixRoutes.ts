/**
 * Shared Daemon Fenix CoW Sandbox Routes (`TD-1 #15150`).
 *
 * Replaces 1,359 LOC of macOS-only `PureGpuDesktopFenixSandbox.swift` with one
 * cross-platform Effect/TypeScript service backed by `packages/agent/src/fenix/fenixCowfs.ts`
 * and `fenixPolicy.ts`:
 *   GET  /api/fenix/status
 *   POST /api/fenix/command        { command: string }
 */
import { execFileSync } from "node:child_process"
import path from "node:path"
import { FenixCowfsWorkspace } from "@openagentsinc/agent/fenix/fenixCowfs.ts"
import { fenixNsPathSafe } from "@openagentsinc/agent/fenix/fenixPolicy.ts"

export const FENIX_STATUS_SCHEMA = "openagents.fenix.status.v1" as const

export interface FenixDaemonStatus {
  readonly schema: typeof FENIX_STATUS_SCHEMA
  readonly repo: string
  readonly branch: string
  readonly shortSha: string
  readonly fileCount: number
  readonly addedCount: number
  readonly modifiedCount: number
  readonly deletedCount: number
  readonly hasDirtyOverlay: boolean
  readonly compactBadgeLabel: string
  readonly materializedDir: string
}

export interface FenixDaemonCommandResult {
  readonly ok: boolean
  readonly command: string
  readonly reply: string
  readonly diffAdded: number
  readonly diffRemoved: number
  readonly patch: string
  readonly suggestion: string
  readonly status: FenixDaemonStatus
}

function safeGit(cwd: string, args: ReadonlyArray<string>, fallback: string): string {
  try {
    const out = execFileSync("git", [...args], {
      cwd,
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"]
    }).trim()
    return out.length > 0 ? out : fallback
  } catch {
    return fallback
  }
}

export class FenixDaemonService {
  private readonly cwd: string
  private readonly initialFiles: Record<string, string>
  private cowfs: FenixCowfsWorkspace
  private repoName: string
  private branchName: string
  private shortSha: string
  private baseFileCount: number
  private metadataLoaded = false

  constructor(options: { cwd?: string; baseFiles?: Record<string, string> } = {}) {
    this.cwd = options.cwd ?? process.cwd()
    this.repoName = path.basename(this.cwd) || "openagents"
    this.branchName = "main"
    this.shortSha = "HEAD"
    this.initialFiles = options.baseFiles ?? {
      "README.md": "# OpenAgents Workspace\n",
      "AGENTS.md": "# AGENTS\n"
    }
    this.baseFileCount = Object.keys(this.initialFiles).length
    this.cowfs = new FenixCowfsWorkspace(this.initialFiles)
  }

  private ensureMetadataLoaded(): void {
    if (this.metadataLoaded) return
    this.metadataLoaded = true
    const remote = safeGit(this.cwd, ["remote", "get-url", "origin"], "")
    if (remote.includes("github.com")) {
      const m = /github\.com[:/]([^/]+\/[^/.]+)(?:\.git)?$/i.exec(remote)
      if (m && m[1]) this.repoName = m[1]
    }
    this.branchName = safeGit(this.cwd, ["rev-parse", "--abbrev-ref", "HEAD"], this.branchName)
    this.shortSha = safeGit(this.cwd, ["rev-parse", "--short=10", "HEAD"], this.shortSha)
    const lsOut = safeGit(this.cwd, ["ls-files"], "")
    if (lsOut.length > 0) {
      this.baseFileCount = lsOut.split("\n").length
    }
  }

  getStatus(): FenixDaemonStatus {
    this.ensureMetadataLoaded()
    const diff = this.cowfs.diffBranch("main")
    let addedCount = 0
    let modifiedCount = 0
    let deletedCount = 0
    for (const e of diff.entries) {
      if (e.tag === "A") addedCount++
      else if (e.tag === "M" || e.tag === "R") modifiedCount++
      else if (e.tag === "D") deletedCount++
    }
    const hasDirtyOverlay = diff.changedFiles > 0
    const repoShort = this.repoName.split("/").pop() ?? this.repoName
    const compactBadgeLabel = hasDirtyOverlay
      ? `${repoShort} · +${addedCount}/~${modifiedCount}/-${deletedCount}`
      : `${repoShort} @ ${this.shortSha}`
    return {
      schema: FENIX_STATUS_SCHEMA,
      repo: this.repoName,
      branch: this.branchName,
      shortSha: this.shortSha,
      fileCount: this.baseFileCount + addedCount - deletedCount,
      addedCount,
      modifiedCount,
      deletedCount,
      hasDirtyOverlay,
      compactBadgeLabel,
      materializedDir: this.cwd
    }
  }

  executeCommand(rawCommand: string): FenixDaemonCommandResult {
    this.ensureMetadataLoaded()
    const trimmed = rawCommand.trim().replace(/^\/fenix\s*/i, "").trim()
    const lower = trimmed.toLowerCase()

    if (lower === "" || lower === "fenix" || lower === "status") {
      const status = this.getStatus()
      return {
        ok: true,
        command: trimmed || "status",
        reply: `Fenix CoW Sandbox (${status.repo} @ ${status.shortSha}, branch ${status.branch}): ${status.fileCount} indexed files, overlay ${status.hasDirtyOverlay ? "dirty" : "clean"}.`,
        diffAdded: 0,
        diffRemoved: 0,
        patch: "",
        suggestion: "cow demo",
        status
      }
    }

    if (lower.startsWith("commits")) {
      const countArg = Number.parseInt(trimmed.split(/\s+/)[1] ?? "6", 10)
      const n = Number.isFinite(countArg) ? Math.max(1, Math.min(20, countArg)) : 6
      const log = safeGit(this.cwd, ["log", `-${n}`, "--oneline"], `${this.shortSha} workspace head`)
      const status = this.getStatus()
      return {
        ok: true,
        command: trimmed,
        reply: `Recent commits (${status.repo}):\n${log}`,
        diffAdded: 0,
        diffRemoved: 0,
        patch: "",
        suggestion: "summarize what those are.",
        status
      }
    }

    if (lower === "cow demo" || lower === "demo") {
      const rel = "notes/fenix-cow-demo.md"
      if (fenixNsPathSafe(rel) === "ok") {
        this.cowfs.writeFile(
          rel,
          [
            "# Fenix CoW Overlay Demo",
            "",
            `Repo: ${this.repoName} @ ${this.shortSha}`,
            "Isolated in-memory Copy-on-Write branch (0 host bytes modified).",
            "Run `diff` to inspect patch or `reset repo` to discard."
          ].join("\n") + "\n",
          "main"
        )
      }
      const diff = this.cowfs.diffBranch("main")
      const status = this.getStatus()
      const diffAdded = diff.patch.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).length
      return {
        ok: true,
        command: trimmed,
        reply: `Wrote ${rel} into Fenix CoW overlay (${diff.summary}).`,
        diffAdded,
        diffRemoved: 0,
        patch: diff.patch,
        suggestion: "diff",
        status
      }
    }

    if (lower === "diff" || lower === "export patch") {
      const diff = this.cowfs.diffBranch("main")
      const status = this.getStatus()
      const diffAdded = diff.patch.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).length
      const diffRemoved = diff.patch.split("\n").filter((l) => l.startsWith("-") && !l.startsWith("---")).length
      return {
        ok: true,
        command: trimmed,
        reply: diff.changedFiles === 0 ? "Fenix CoW overlay is clean (no modified files)." : diff.summary,
        diffAdded,
        diffRemoved,
        patch: diff.patch,
        suggestion: diff.changedFiles > 0 ? "reset repo" : "cow demo",
        status
      }
    }

    if (lower === "reset" || lower === "reset repo") {
      this.cowfs = new FenixCowfsWorkspace(this.initialFiles)
      const status = this.getStatus()
      return {
        ok: true,
        command: trimmed,
        reply: `Fenix CoW overlay reset to clean base (${status.repo} @ ${status.shortSha}).`,
        diffAdded: 0,
        diffRemoved: 0,
        patch: "",
        suggestion: "",
        status
      }
    }

    const status = this.getStatus()
    return {
      ok: false,
      command: trimmed,
      reply: `Unknown Fenix command "${trimmed}". Supported: status, commits [N], cow demo, diff, reset repo.`,
      diffAdded: 0,
      diffRemoved: 0,
      patch: "",
      suggestion: "status",
      status
    }
  }

  async handleRequest(req: Request): Promise<Response | null> {
    const url = new URL(req.url)
    const p = url.pathname
    if (!p.startsWith("/api/fenix/")) return null
    if (p.startsWith("/api/fenix/fs/")) return null

    if (req.method === "GET" && (p === "/api/fenix/status" || p === "/api/fenix/status/")) {
      return jsonResponse(this.getStatus())
    }

    if (req.method === "POST" && p === "/api/fenix/command") {
      let cmd = ""
      try {
        const body = (await req.json()) as { command?: unknown }
        if (typeof body.command === "string") cmd = body.command
      } catch {
        return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400)
      }
      const res = this.executeCommand(cmd)
      return jsonResponse(res, res.ok ? 200 : 400)
    }

    return jsonResponse({ error: "Not found" }, 404)
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  })
}
