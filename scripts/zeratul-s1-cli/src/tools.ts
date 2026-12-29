/** Closed 8-tool workspace executor (`bypassPermissions`, strict `cwd` confinement, hard timeouts). */
import { execFile } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import { promisify } from "node:util"
import * as Effect from "effect/Effect"
import { applyEditWithDragoon, runTassadarExecVm } from "./dragoonClient.ts"
import type { ExecutableToolName } from "./fsm.ts"

const execFileAsync = promisify(execFile)
const IGNORED_DIRS = new Set([".git", "node_modules", "dist", ".next", "target", "vendor"])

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

export function discoverRepoFiles(cwd: string, maxFiles = 48): ReadonlyArray<string> {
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
          const { stdout } = await execFileAsync("rg", ["-n", "--no-heading", "-m", "3", "--glob", "!*.lock", "--glob", "!*.jsonl", pat, rel], { cwd, timeout: 10_000, maxBuffer: 2 * 1024 * 1024 })
          const lines = stdout.trim().split("\n").slice(0, 40)
          return { ok: true, tool, detail: `${pat} in ${rel}`, output: lines.join("\n") || "(no matches)", latencyMs: performance.now() - t0, exitCode: 0 }
        } catch (err: unknown) {
          const e = err as { code?: number; stdout?: string; stderr?: string }
          if (e.code === 1) return { ok: true, tool, detail: `${pat} in ${rel}`, output: "(no matches)", latencyMs: performance.now() - t0, exitCode: 0 }
          const partial = (e.stdout ?? "").trim().split("\n").slice(0, 40).join("\n")
          if (partial) return { ok: true, tool, detail: `${pat} in ${rel} (truncated)`, output: partial, latencyMs: performance.now() - t0, exitCode: 0 }
          return { ok: false, tool, detail: pat, output: String(e.stderr || err), latencyMs: performance.now() - t0, exitCode: 1 }
        }
      }
      if (tool === "read") {
        const rel = String(args.path ?? "")
        const lines = fs.readFileSync(confinePath(cwd, rel), "utf8").split(/\r?\n/)
        const start = Math.max(1, Number(args.start_line) || 1)
        const end = Math.min(lines.length, Math.max(start, Number(args.end_line) || start + 119))
        const excerpt = lines.slice(start - 1, end).map((l, i) => `${start + i}: ${l}`).join("\n")
        return { ok: true, tool, detail: `${rel} (${start}..${end})`, output: excerpt, latencyMs: performance.now() - t0, fileSlot: { path: rel, range: `${start}..${end}`, excerpt } }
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
        if (applied.ok && applied.merged) {
          fs.writeFileSync(abs, applied.merged, "utf8")
          return { ok: true, tool, detail: `${rel} (Dragoon-Apply)`, output: `edited ${rel} via Dragoon-Apply`, latencyMs: performance.now() - t0, editedFile: rel, fileSlot: { path: rel, range: "edited", excerpt: applied.merged } }
        }
        return { ok: false, tool, detail: rel, output: `old_string not found in ${rel} (${applied.reason ?? "failed"})`, latencyMs: performance.now() - t0 }
      }
      if (tool === "write") {
        const rel = String(args.path ?? ""); const abs = confinePath(cwd, rel)
        const content = String(args.content ?? "")
        fs.mkdirSync(path.dirname(abs), { recursive: true })
        fs.writeFileSync(abs, content, "utf8")
        return { ok: true, tool, detail: `${rel} (${Buffer.byteLength(content, "utf8")}B)`, output: `wrote ${rel}`, latencyMs: performance.now() - t0, editedFile: rel, fileSlot: { path: rel, range: "written", excerpt: content } }
      }
      if (tool === "bash") {
        const command = String(args.command ?? "").trim()
        if (!command) return { ok: false, tool, detail: "(empty)", output: "empty command", latencyMs: performance.now() - t0, exitCode: 1 }
        try {
          const { stdout, stderr } = await execFileAsync("sh", ["-lc", command], { cwd, timeout: 25_000, maxBuffer: 1024 * 1024 })
          return { ok: true, tool, detail: command.slice(0, 64), output: `exit=0\n${[stdout, stderr].filter(Boolean).join("\n").trim() || "(no output)"}`, latencyMs: performance.now() - t0, exitCode: 0, command }
        } catch (err: unknown) {
          const e = err as { code?: number; stdout?: string; stderr?: string; message?: string }
          const code = typeof e.code === "number" ? e.code : 1
          return { ok: false, tool, detail: `${command.slice(0, 56)} (exit ${code})`, output: `exit=${code}\n${[e.stdout, e.stderr, e.message].filter(Boolean).join("\n").trim()}`, latencyMs: performance.now() - t0, exitCode: code, command }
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
