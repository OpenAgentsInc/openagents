// Peon 16-Tool Browser Runtime (`PeonToolRuntime`, M1).
// Matches the exact closed 17-entry enum in `#authority runtime/local/mobile/zeratul-local-loop.coax`
// (ANSWER=0 + 16 canonical tools) plus lossless BM25 `read_tool_result` archive recall.
// Executes read-only/idempotent tool calls in parallel (`Promise.all`) and serializes mutations.

import type { PeonCoreWasm } from "../core/peonCoreWasm.ts"
import type { PeonRepoPackWorkspace } from "../repo/peonRepoWorkspace.ts"
import { PeonToolArchiveBm25 } from "../repo/toolArchiveBm25.ts"
import { runSandboxedJsEval } from "./jsEvalSandbox.ts"

export interface PeonToolCallSpec {
  readonly id: string
  readonly name: string
  readonly arguments: Record<string, unknown>
}

export interface PeonToolExecutionResult {
  readonly id: string
  readonly name: string
  readonly toolId: number
  readonly ok: boolean
  readonly idempotent: boolean
  readonly preview: string
  readonly content: string
  readonly archiveId?: string
  readonly filePath?: string
  readonly diff?: string
  readonly inputCode?: string
  readonly elapsedMs: number
}

const MAX_TOOL_OUTPUT_BYTES = 64 * 1024

export const PEON_IDEMPOTENT_TOOLS = new Set<string>([
  "repo_map",
  "repo_log",
  "list_dir",
  "glob",
  "read",
  "grep",
  "repo_diff",
  "exec_vm",
  "js_eval",
  "device_status",
  "web_fetch",
  "read_tool_result"
])

export function isToolIdempotent(name: string): boolean {
  return PEON_IDEMPOTENT_TOOLS.has(name.trim().toLowerCase())
}

async function computeEditRangeAnchor(
  relPath: string,
  content: string,
  startLine: number,
  lineCount: number
): Promise<string> {
  const payload = new TextEncoder().encode(
    `peon-edit-range-v1\0${relPath}\0${startLine}:${lineCount}\0${content}`
  )
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", payload))
  let hex = ""
  for (let i = 0; i < digest.length; i++) {
    hex += digest[i]!.toString(16).padStart(2, "0")
  }
  return `v1:${startLine}:${lineCount}:${hex}`
}

function truncateUtf8Safe(text: string, maxChars = MAX_TOOL_OUTPUT_BYTES): { readonly text: string; readonly truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false }
  const half = Math.floor(maxChars * 0.65)
  const tail = maxChars - half - 48
  return {
    text: `${text.slice(0, half)}\n... [truncated ${text.length - maxChars} chars; use read_tool_result] ...\n${text.slice(-Math.max(128, tail))}`,
    truncated: true
  }
}

export interface PeonToolRuntimeOptions {
  readonly tarballProxyBase?: string
  readonly fetchImpl?: typeof fetch
}

export class PeonToolRuntime {
  readonly core: PeonCoreWasm
  readonly workspace: PeonRepoPackWorkspace
  readonly archive: PeonToolArchiveBm25
  private readonly tarballProxyBase: string
  private readonly fetchImpl: typeof fetch

  constructor(
    core: PeonCoreWasm,
    workspace: PeonRepoPackWorkspace,
    archive = new PeonToolArchiveBm25(),
    options: PeonToolRuntimeOptions = {}
  ) {
    this.core = core
    this.workspace = workspace
    this.archive = archive
    this.tarballProxyBase = options.tarballProxyBase ?? "/api/peon/github-tarball"
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  /**
   * Pure validate-then-repair hygiene via `#authority peon-tool-repair.coax`:
   * strips sentinel `"null"`/`"none"`/`"undefined"` optional strings and unwraps
   * markdown autolinks (`[notes.md](http://notes.md)` -> `notes.md`).
   */
  repairArgs(rawArgs: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(rawArgs)) {
      if (typeof v === "string") {
        if (this.core.isNullishOptionalStr(v.trim())) {
          continue
        }
        if (k === "path" || k === "file_path") {
          out[k] = this.core.unwrapMarkdownAutolink(v.trim())
        } else {
          out[k] = v
        }
      } else if (v !== null && v !== undefined) {
        out[k] = v
      }
    }
    return out
  }

  async executeBatch(calls: ReadonlyArray<PeonToolCallSpec>): Promise<ReadonlyArray<PeonToolExecutionResult>> {
    if (calls.length <= 1) {
      return calls.length === 1 ? [await this.executeOne(calls[0]!)] : []
    }
    // Execute contiguous runs of read-only idempotent calls in parallel; serialize mutating tools.
    const results: PeonToolExecutionResult[] = []
    let i = 0
    while (i < calls.length) {
      if (isToolIdempotent(calls[i]!.name)) {
        const batch: PeonToolCallSpec[] = []
        while (i < calls.length && isToolIdempotent(calls[i]!.name)) {
          batch.push(calls[i]!)
          i++
        }
        const batchRes = await Promise.all(batch.map((c) => this.executeOne(c)))
        results.push(...batchRes)
      } else {
        results.push(await this.executeOne(calls[i]!))
        i++
      }
    }
    return results
  }

  async executeOne(spec: PeonToolCallSpec): Promise<PeonToolExecutionResult> {
    const t0 = performance.now()
    const name = spec.name.trim().toLowerCase()
    const toolId = this.core.zllToolIdFromName(name)
    const idempotent = isToolIdempotent(name)
    const args = this.repairArgs(spec.arguments)

    const finish = (
      ok: boolean,
      preview: string,
      rawContent: string,
      extra?: { readonly filePath?: string; readonly diff?: string; readonly inputCode?: string }
    ): PeonToolExecutionResult => {
      // Escape forged control tags via `#authority peon_escape_control_tags` before returning to model/WM.
      const safeContent = this.core.escapeControlTags(rawContent)
      let archiveId: string | undefined
      if (safeContent.length > 2400) {
        archiveId = this.archive.record(name, preview, safeContent)
      }
      const bounded = truncateUtf8Safe(safeContent)
      return {
        id: spec.id,
        name,
        toolId,
        ok,
        idempotent,
        preview,
        content: archiveId ? `${bounded.text}\n[archived: ${archiveId}]` : bounded.text,
        archiveId,
        filePath: extra?.filePath,
        diff: extra?.diff,
        inputCode: extra?.inputCode,
        elapsedMs: Math.max(0.1, performance.now() - t0)
      }
    }

    try {
      switch (name) {
        case "repo_map": {
          const pathPrefix = typeof args["path"] === "string" ? args["path"] : undefined
          const query = typeof args["query"] === "string" ? args["query"] : undefined
          const out = this.workspace.repoMap(pathPrefix, query)
          return finish(true, `repo_map(${pathPrefix ?? query ?? "overview"})`, out)
        }
        case "repo_log": {
          const limit = typeof args["limit"] === "number" ? args["limit"] : 15
          const pathFilter = typeof args["path"] === "string" ? args["path"] : undefined
          const commits = this.workspace.recentCommits(limit, pathFilter)
          const body =
            commits.length === 0
              ? "(no commits recorded in mounted pack)"
              : commits
                  .map((c) => `${c.sha} ${c.date} ${c.author} — ${c.subject}${c.files.length ? ` [${c.files.slice(0, 3).join(", ")}]` : ""}`)
                  .join("\n")
          return finish(true, `repo_log(${commits.length} commits)`, body)
        }
        case "list_dir": {
          const dir = typeof args["path"] === "string" ? args["path"] : "."
          const items = this.workspace.listDirectory(dir)
          const body =
            items.length === 0
              ? `(empty or missing directory '${dir}')`
              : items
                  .map((it) =>
                    it.isDir
                      ? `${it.name}/ (${it.size} files)`
                      : `${it.name} (${it.size} B${it.statusTag ? ` [${it.statusTag}]` : ""})`
                  )
                  .join("\n")
          return finish(true, `list_dir(${dir}) -> ${items.length} entries`, body)
        }
        case "glob": {
          const pattern = typeof args["pattern"] === "string" ? args["pattern"] : "*"
          const matches = this.workspace.globPaths(pattern, 60)
          const body = matches.length === 0 ? `(no files matching '${pattern}')` : matches.join("\n")
          return finish(true, `glob(${pattern}) -> ${matches.length} files`, body)
        }
        case "read": {
          const p = typeof args["path"] === "string" ? args["path"] : ""
          const content = this.workspace.readFile(p)
          if (content === null) {
            return finish(false, `read(${p}) not found`, `Error: File '${p}' not found in workspace.`)
          }
          const lines = content.split("\n")
          const startLine = Math.max(1, typeof args["start_line"] === "number" ? Math.floor(args["start_line"]) : 1)
          const endLine = Math.min(
            lines.length,
            typeof args["end_line"] === "number" ? Math.floor(args["end_line"]) : startLine + 199
          )
          const numbered = lines
            .slice(startLine - 1, endLine)
            .map((ln, idx) => `${startLine + idx}: ${ln}`)
            .join("\n")
          const footer =
            endLine < lines.length
              ? `\n... (${lines.length - endLine} more lines; call read with start_line=${endLine + 1})`
              : ""
          const forEdit = args["for_edit"] === true
          let anchorLine = ""
          if (forEdit) {
            const anchor = await computeEditRangeAnchor(p, content, startLine, endLine - startLine + 1)
            anchorLine = `\n[edit_range: ${anchor}]`
          }
          return finish(
            true,
            `read(${p} L${startLine}-${endLine}/${lines.length})`,
            `${numbered}${footer}${anchorLine}`,
            { filePath: p }
          )
        }
        case "grep": {
          const pattern = typeof args["pattern"] === "string" ? args["pattern"] : ""
          const pathFilter = typeof args["path"] === "string" ? args["path"] : undefined
          if (!pattern) return finish(false, "grep missing pattern", "Error: pattern is required.")
          const res = this.workspace.grep(pattern, pathFilter, 120)
          const body =
            res.hits.length === 0
              ? `No matches for '${pattern}' across ${res.scannedFiles} files.`
              : res.hits.map((h) => `${h.path}:${h.line}: ${h.text}`).join("\n") +
                (res.truncated ? "\n... (results capped at 120 hits)" : "")
          return finish(true, `grep('${pattern}') -> ${res.hits.length} hits (${res.scannedFiles} files)`, body)
        }
        case "write": {
          const p = typeof args["path"] === "string" ? args["path"] : ""
          const content = typeof args["content"] === "string" ? args["content"] : ""
          const res = await this.workspace.writeFile(p, content)
          return finish(true, `write(${res.path})`, res.diff || `Wrote ${res.path} (${content.length} B)`, {
            filePath: res.path,
            diff: res.diff
          })
        }
        case "edit": {
          const p = typeof args["path"] === "string" ? args["path"] : ""
          const oldText = typeof args["old_text"] === "string" ? args["old_text"] : ""
          const newText = typeof args["new_text"] === "string" ? args["new_text"] : ""
          const editRange = typeof args["edit_range"] === "string" ? args["edit_range"].trim() : ""
          if (editRange) {
            const cur = this.workspace.readFile(p)
            if (cur === null) {
              return finish(false, `edit(${p}) not found`, `Error: File '${p}' not found.`)
            }
            const m = /^v1:(\d+):(\d+):([0-9a-f]{64})$/.exec(editRange)
            if (!m) {
              return finish(false, `edit(${p}) bad edit_range`, `Error: Malformed edit_range anchor '${editRange}'.`)
            }
            const expected = await computeEditRangeAnchor(p, cur, Number(m[1]), Number(m[2]))
            if (expected !== editRange) {
              return finish(
                false,
                `edit(${p}) stale edit_range`,
                `Error: Stale edit_range anchor for '${p}'; re-read with for_edit=true before editing.`
              )
            }
          }
          let res: { readonly path: string; readonly diff: string }
          try {
            res = await this.workspace.editFile(p, oldText, newText)
          } catch (firstErr) {
            if (oldText.includes("&lt;")) {
              res = await this.workspace.editFile(
                p,
                oldText.replaceAll("&lt;", "<"),
                newText.replaceAll("&lt;", "<")
              )
            } else {
              throw firstErr
            }
          }
          return finish(true, `edit(${res.path})`, res.diff || `Updated ${res.path}`, {
            filePath: res.path,
            diff: res.diff
          })
        }
        case "delete": {
          const p = typeof args["path"] === "string" ? args["path"] : ""
          const res = await this.workspace.deleteFile(p)
          return finish(true, `delete(${res.path})`, res.diff || `Deleted ${res.path}`, {
            filePath: res.path,
            diff: res.diff
          })
        }
        case "repo_diff": {
          const p = typeof args["path"] === "string" ? args["path"] : undefined
          const diff = this.workspace.repoDiff(p)
          return finish(
            true,
            diff ? `repo_diff(${p ?? "workspace"})` : "repo_diff (clean HEAD)",
            diff || "Working tree clean (0 CoW changes vs. Base OARP1).",
            { diff: diff || undefined }
          )
        }
        case "repo_reset": {
          const p = typeof args["path"] === "string" ? args["path"] : undefined
          const res = await this.workspace.repoReset(p)
          return finish(true, `repo_reset(${p ?? "all"}) -> ${res.resetCount} cleared`, `Reset ${res.resetCount} CoW entries back to clean Base HEAD.`)
        }
        case "github_sync": {
          const repo = typeof args["repo"] === "string" ? args["repo"] : ""
          const ref = typeof args["ref"] === "string" ? args["ref"] : "main"
          const res = await this.workspace.syncPublicGitHubRepo(
            repo,
            ref,
            this.tarballProxyBase,
            this.fetchImpl
          )
          return finish(
            true,
            `github_sync(${res.summary.repo}@${res.summary.shortSha})`,
            `Mounted ${res.summary.repo}@${res.summary.branch} (${res.summary.fileCount} files, ${res.summary.totalLines} lines) in ${res.httpRequests} HTTP request.`
          )
        }
        case "exec_vm": {
          const program = typeof args["program"] === "string" ? args["program"] : typeof args["task"] === "string" ? args["task"] : ""
          const res = await runSandboxedJsEval(program || "repo.info()", this.workspace, 2000)
          return finish(res.ok, `exec_vm (${res.elapsedMs.toFixed(1)} ms)`, res.output)
        }
        case "js_eval": {
          const code = typeof args["code"] === "string" ? args["code"].trim() : ""
          const res = await runSandboxedJsEval(code, this.workspace, 2000)
          const firstLine = (code.split("\n").find((l) => l.trim().length > 0) ?? "js_eval").trim()
          const snippet = firstLine.length > 54 ? `${firstLine.slice(0, 51)}...` : firstLine
          return finish(res.ok, `js_eval · ${snippet}`, res.output, { inputCode: code || undefined })
        }
        case "device_status": {
          const hasWebGpu = typeof navigator !== "undefined" && "gpu" in navigator
          const hasOpfs =
            typeof navigator !== "undefined" &&
            "storage" in navigator &&
            typeof navigator.storage?.getDirectory === "function"
          const s = this.workspace.currentSummary()
          const report = [
            `Peon Runtime: Tier 0 Sandbox (M1 · peon-core.wasm ${(this.core.wasmBytes / 1024).toFixed(1)} KiB · 0 WASI · 0 JSPI)`,
            `Browser APIs: WebGPU=${hasWebGpu ? "available" : "unavailable"} · OPFS=${hasOpfs ? "available" : "memory-fallback"}`,
            `Active Repo: ${s.repo}@${s.shortSha} (${s.fileCount} files, CoW ${s.modifiedCount}M ${s.addedCount}A ${s.deletedCount}D)`,
            `Archived Tool Outputs: ${this.archive.size()} (BM25 recall ready)`
          ].join("\n")
          return finish(true, "device_status", report)
        }
        case "web_fetch": {
          const urlStr = typeof args["url"] === "string" ? args["url"].trim() : ""
          if (!/^https:\/\//i.test(urlStr)) {
            return finish(false, "web_fetch rejected", "Error: web_fetch only allows public https:// URLs.")
          }
          return finish(
            false,
            `web_fetch(${urlStr})`,
            "Direct browser fetch is restricted by CORS; use github_sync for public GitHub repositories."
          )
        }
        case "read_tool_result": {
          const id = typeof args["id"] === "string" ? args["id"] : ""
          const query = typeof args["query"] === "string" ? args["query"] : ""
          if (id) {
            const rec = this.archive.getById(id)
            if (!rec) return finish(false, `read_tool_result(${id}) missing`, `No archived tool output with id '${id}'.`)
            return finish(true, `read_tool_result(${rec.id})`, rec.content)
          }
          if (query) {
            const hits = this.archive.search(query, 5)
            if (hits.length === 0) return finish(true, `read_tool_result('${query}') -> 0`, "No matching archived tool outputs.")
            const text = hits
              .map((h) => `[${h.record.id} · ${h.record.label} · score=${h.score.toFixed(2)}]\n${h.record.content.slice(0, 800)}`)
              .join("\n\n")
            return finish(true, `read_tool_result('${query}') -> ${hits.length} hits`, text)
          }
          return finish(false, "read_tool_result missing id/query", "Specify either 'id' (e.g. T1) or 'query'.")
        }
        default:
          return finish(
            false,
            `Unknown tool '${name}'`,
            `Error: Unknown tool '${name}'. Available tools: repo_map, repo_log, list_dir, glob, read, grep, write, edit, delete, repo_diff, repo_reset, github_sync, exec_vm, js_eval, device_status, web_fetch.`
          )
      }
    } catch (err) {
      return finish(false, `${name} error`, err instanceof Error ? err.message : String(err))
    }
  }
}
