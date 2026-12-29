/** Closed 8-tool workspace executor (`bypassPermissions`, strict `cwd` confinement, hard timeouts). */
import { execFile, execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import { promisify } from "node:util"
import * as Effect from "effect/Effect"
import { applyEditWithDragoon, runTassadarExecVm } from "./dragoonClient.ts"
import type { ExecutableToolName } from "./fsm.ts"

const execFileAsync = promisify(execFile)
const IGNORED_DIRS = new Set([".git", "node_modules", "dist", ".next", "target", "vendor"])
const SOURCE_DIR_RE = /^(?:apps|packages|scripts|runtime)\//
const repoIndexCache = new Map<string, ReadonlyArray<string>>()

export function fastBashCommand(command: string): string {
  if (/\bgrep\s+-[a-zA-Z]*[rR]\b/.test(command) && !command.includes("--exclude-dir")) {
    return command.replace(/\bgrep\b/, "grep --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=vendor --exclude-dir=dist --exclude-dir=.next")
  }
  return command
}

export function isSafeMergedEdit(original: string, merged: string): boolean {
  if (!merged.trim() || (original.length > 80 && merged.length < original.length * 0.5)) return false
  const bal = (s: string): boolean => {
    let p = 0, b = 0, c = 0
    for (const ch of s) { if (ch === "(") p++; else if (ch === ")") p--; else if (ch === "[") b++; else if (ch === "]") b--; else if (ch === "{") c++; else if (ch === "}") c-- }
    return p === 0 && b === 0 && c === 0
  }
  return !bal(original) || bal(merged)
}

function rankGrepLines(raw: string): string {
  const lines = raw.trim().split("\n").filter(Boolean)
  lines.sort((a, b) => (SOURCE_DIR_RE.test(a) ? 0 : 1) - (SOURCE_DIR_RE.test(b) ? 0 : 1))
  return lines.slice(0, 35).map((l) => (l.length > 140 ? `${l.slice(0, 140)}…` : l)).join("\n") || "(no matches)"
}

export interface ToolSpec {
  readonly name: ExecutableToolName
  readonly description: string
  readonly parameters: Record<string, unknown>
}

const spec = (
  name: ExecutableToolName,
  description: string,
  properties: Record<string, unknown>,
  required: ReadonlyArray<string>
): ToolSpec => ({ name, description, parameters: { type: "object", additionalProperties: false, properties, required } })

export const TOOL_SPECS: ReadonlyArray<ToolSpec> = [
  spec("list", "List directory entries", { path: { type: "string" } }, ["path"]),
  spec("glob", "Find files by glob pattern", { pattern: { type: "string" } }, ["pattern"]),
  spec("grep", "Search text across workspace files", { pattern: { type: "string" }, path: { type: "string" } }, ["pattern"]),
  spec("read", "Read a file from the workspace", { path: { type: "string" }, start_line: { type: "integer" }, end_line: { type: "integer" } }, ["path"]),
  spec("edit", "Edit a file in the workspace", { path: { type: "string" }, old_string: { type: "string" }, new_string: { type: "string" } }, ["path", "old_string", "new_string"]),
  spec("write", "Write a file in the workspace", { path: { type: "string" }, content: { type: "string" } }, ["path", "content"]),
  spec("bash", "Run a shell command", { command: { type: "string" } }, ["command"]),
  spec("exec_vm", "Run deterministic arithmetic or checksum verification via Dragoon-Tassadar", { task: { type: "string" }, asm: { type: "string" } }, ["task"])
]

export const toOpenAiTools = (names: ReadonlyArray<ExecutableToolName>): ReadonlyArray<Record<string, unknown>> =>
  TOOL_SPECS.filter((t) => names.includes(t.name)).map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, strict: true, parameters: t.parameters }
  }))

export interface ToolExecResult {
  readonly ok: boolean; readonly tool: ExecutableToolName; readonly detail: string; readonly output: string
  readonly latencyMs: number; readonly exitCode?: number | undefined
  readonly fileSlot?: { readonly path: string; readonly range: string; readonly excerpt: string } | undefined
  readonly editedFile?: string | undefined; readonly command?: string | undefined
}

function confinePath(cwd: string, rel: string): string {
  const root = path.resolve(cwd)
  const resolved = path.resolve(root, rel || ".")
  if (resolved !== root && !resolved.startsWith(root + path.sep)) throw new Error(`Path escapes workspace: ${rel}`)
  return resolved
}

function listTrackedFiles(cwd: string): ReadonlyArray<string> | undefined {
  const root = path.resolve(cwd)
  const hit = repoIndexCache.get(root)
  if (hit) return hit
  try {
    const out = execFileSync("git", ["ls-files"], { cwd: root, timeout: 1500, maxBuffer: 4 * 1024 * 1024, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
    const files = out.split("\n").filter(Boolean)
    if (files.length > 0) { repoIndexCache.set(root, files); return files }
  } catch { /* fallback to fs BFS */ }
  return undefined
}

export function discoverRepoFiles(cwd: string, maxFiles = 48, query = ""): ReadonlyArray<string> {
  const tracked = listTrackedFiles(cwd)
  if (tracked) {
    const stop = new Set(["the", "and", "for", "with", "this", "that", "from", "your", "into", "what", "find", "tell", "read", "code", "repo"])
    const toks = query.toLowerCase().split(/[^a-z0-9_.-]+/).filter((t) => t.length >= 2 && !stop.has(t))
    if (toks.length === 0) return tracked.slice(0, maxFiles)
    const scored = tracked.map((f) => {
      const low = f.toLowerCase()
      let s = !f.includes("/") ? 1 : SOURCE_DIR_RE.test(f) ? 2 : 0
      for (const t of toks) if (low.includes(t)) s += low.endsWith(`/${t}`) || low === t ? 20 : 8
      return { f, s }
    })
    scored.sort((a, b) => b.s - a.s)
    return scored.slice(0, maxFiles).map((x) => x.f)
  }
  const out: Array<string> = []
  const queue: Array<{ dir: string; rel: string; depth: number }> = [{ dir: path.resolve(cwd), rel: "", depth: 0 }]
  while (queue.length > 0 && out.length < maxFiles) {
    const cur = queue.shift()!
    let entries: Array<fs.Dirent>
    try { entries = fs.readdirSync(cur.dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)) } catch { continue }
    for (const e of entries) {
      if (out.length >= maxFiles) break
      if (IGNORED_DIRS.has(e.name)) continue
      const rel = cur.rel ? `${cur.rel}/${e.name}` : e.name
      if (e.isFile()) out.push(rel)
      else if (e.isDirectory() && !e.name.startsWith(".") && cur.depth < 2) queue.push({ dir: path.join(cur.dir, e.name), rel, depth: cur.depth + 1 })
    }
  }
  return out
}

export const executeTool = (input: {
  readonly tool: ExecutableToolName; readonly args: Record<string, unknown>
  readonly cwd: string; readonly goal: string; readonly dragoonUrl: string; readonly fetchImpl?: typeof fetch | undefined
}): Effect.Effect<ToolExecResult> =>
  Effect.promise(async () => {
    const t0 = performance.now()
    const { tool, args, cwd } = input
    try {
      if (tool === "list") {
        const rel = typeof args.path === "string" && args.path.trim() ? args.path.trim() : "."
        const items = fs.readdirSync(confinePath(cwd, rel), { withFileTypes: true })
          .filter((e) => !IGNORED_DIRS.has(e.name)).map((e) => (e.isDirectory() ? `${e.name}/` : e.name)).slice(0, 120)
        return { ok: true, tool, detail: rel, output: items.join("\n") || "(empty)", latencyMs: performance.now() - t0 }
      }
      if (tool === "glob") {
        const pat = String(args.pattern ?? "**/*")
        const re = new RegExp(`^${pat.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "__DS__").replace(/\*/g, "[^/]*").replace(/__DS__/g, ".*").replace(/\?/g, ".")}$`)
        const matches = discoverRepoFiles(cwd, 400).filter((f) => re.test(f)).slice(0, 100)
        return { ok: true, tool, detail: pat, output: matches.join("\n") || "(no matches)", latencyMs: performance.now() - t0 }
      }
      if (tool === "grep") {
        const pat = String(args.pattern ?? "")
        const rel = typeof args.path === "string" && args.path.trim() ? args.path.trim() : "."
        confinePath(cwd, rel)
        try {
          const { stdout } = await execFileAsync("rg", ["-n", "--no-heading", "-m", "1", "--glob", "!*.lock", "--glob", "!*.jsonl", "--glob", "!*results/*.json", pat, rel], { cwd, timeout: 10_000, maxBuffer: 2 * 1024 * 1024 })
          return { ok: true, tool, detail: `${pat} in ${rel}`, output: rankGrepLines(stdout), latencyMs: performance.now() - t0, exitCode: 0 }
        } catch (err: unknown) {
          const e = err as { code?: number; stdout?: string; stderr?: string }
          if (e.code === 1) return { ok: true, tool, detail: `${pat} in ${rel}`, output: "(no matches)", latencyMs: performance.now() - t0, exitCode: 0 }
          if (e.stdout?.trim()) return { ok: true, tool, detail: `${pat} in ${rel}`, output: rankGrepLines(e.stdout), latencyMs: performance.now() - t0, exitCode: 0 }
          return { ok: false, tool, detail: pat, output: String(e.stderr || err), latencyMs: performance.now() - t0, exitCode: 1 }
        }
      }
      if (tool === "read") {
        const rel = String(args.path ?? "")
        const lines = fs.readFileSync(confinePath(cwd, rel), "utf8").split(/\r?\n/)
        const start = Math.max(1, Number(args.start_line) || 1)
        const reqEnd = Math.min(lines.length, Math.max(start, Number(args.end_line) || start + 79))
        const kept: Array<string> = []
        let chars = 0, actualEnd = start - 1
        for (let ln = start; ln <= reqEnd; ln += 1) {
          const row = `${ln}: ${lines[ln - 1] ?? ""}`
          if (kept.length > 0 && chars + row.length + 1 > 3200) break
          kept.push(row); chars += row.length + 1; actualEnd = ln
        }
        const more = actualEnd < lines.length ? `\n[eof=${lines.length}; call read(path="${rel}", start_line=${actualEnd + 1}) for next lines]` : ""
        const excerpt = `[lines ${start}..${actualEnd} of ${lines.length}]\n${kept.join("\n")}${more}`
        return { ok: true, tool, detail: `${rel} (${start}..${actualEnd}/${lines.length})`, output: excerpt, latencyMs: performance.now() - t0, fileSlot: { path: rel, range: `${start}..${actualEnd}/${lines.length}`, excerpt } }
      }
      if (tool === "edit") {
        const rel = String(args.path ?? ""); const abs = confinePath(cwd, rel)
        const orig = fs.readFileSync(abs, "utf8")
        const oldStr = String(args.old_string ?? ""); const newStr = String(args.new_string ?? "")
        if (oldStr.length > 0 && orig.includes(oldStr)) {
          const updated = orig.replace(oldStr, newStr)
          fs.writeFileSync(abs, updated, "utf8")
          return { ok: true, tool, detail: rel, output: `edited ${rel} (exact)`, latencyMs: performance.now() - t0, editedFile: rel, fileSlot: { path: rel, range: "edited", excerpt: updated } }
        }
        const applied = await Effect.runPromise(applyEditWithDragoon(input.dragoonUrl, { filePath: rel, originalFile: orig, editSketch: `-${oldStr}\n+${newStr}`, goal: input.goal }, input.fetchImpl))
        if (applied.ok && applied.merged && isSafeMergedEdit(orig, applied.merged)) {
          fs.writeFileSync(abs, applied.merged, "utf8")
          return { ok: true, tool, detail: `${rel} (Dragoon-Apply)`, output: `edited ${rel} via Dragoon-Apply`, latencyMs: performance.now() - t0, editedFile: rel, fileSlot: { path: rel, range: "edited", excerpt: applied.merged } }
        }
        return { ok: false, tool, detail: rel, output: `old_string not found in ${rel} (${applied.ok ? "rejected_corrupt_merge" : (applied.reason ?? "failed")})`, latencyMs: performance.now() - t0 }
      }
      if (tool === "write") {
        const rel = String(args.path ?? ""); const abs = confinePath(cwd, rel)
        const content = String(args.content ?? "")
        fs.mkdirSync(path.dirname(abs), { recursive: true })
        fs.writeFileSync(abs, content, "utf8")
        return { ok: true, tool, detail: `${rel} (${Buffer.byteLength(content, "utf8")}B)`, output: `wrote ${rel}`, latencyMs: performance.now() - t0, editedFile: rel, fileSlot: { path: rel, range: "written", excerpt: content } }
      }
      if (tool === "bash") {
        const rawCmd = String(args.command ?? "").trim()
        if (!rawCmd) return { ok: false, tool, detail: "(empty)", output: "empty command", latencyMs: performance.now() - t0, exitCode: 1 }
        const command = fastBashCommand(rawCmd)
        try {
          const { stdout, stderr } = await execFileAsync("sh", ["-lc", `{ ${command}\n} </dev/null`], { cwd, timeout: 25_000, maxBuffer: 1024 * 1024 })
          return { ok: true, tool, detail: rawCmd.slice(0, 64), output: `exit=0\n${[stdout, stderr].filter(Boolean).join("\n").trim() || "(no output)"}`, latencyMs: performance.now() - t0, exitCode: 0, command: rawCmd }
        } catch (err: unknown) {
          const e = err as { code?: number; stdout?: string; stderr?: string; message?: string }
          const code = typeof e.code === "number" ? e.code : 1
          return { ok: false, tool, detail: `${rawCmd.slice(0, 56)} (exit ${code})`, output: `exit=${code}\n${[e.stdout, e.stderr, e.message].filter(Boolean).join("\n").trim()}`, latencyMs: performance.now() - t0, exitCode: code, command: rawCmd }
        }
      }
      const task = String(args.task ?? "")
      const asm = typeof args.asm === "string" && args.asm.trim() ? args.asm.trim() : undefined
      const out = await Effect.runPromise(runTassadarExecVm(input.dragoonUrl, { task, asm }, input.fetchImpl))
      return { ok: out.ok, tool, detail: task.slice(0, 48) || "asm", output: out.ok ? `result=${out.output}\nasm=${out.program}` : `exec_vm failed: ${out.reason ?? "error"}`, latencyMs: performance.now() - t0 }
    } catch (e) {
      return { ok: false, tool, detail: tool, output: e instanceof Error ? e.message : String(e), latencyMs: performance.now() - t0 }
    }
  })
