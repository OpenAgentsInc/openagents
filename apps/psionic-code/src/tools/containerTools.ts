/**
 * Layer 3 — Transparent Docker container routing for Psionic Code's workspace tools
 * (`read`, `list`, `glob`, `grep`, `write`, `edit`, `bash`, `env_info`) when a
 * Terminal-Bench task container is attached to the active `ChatSession`.
 *
 * Reuses `SessionContainerBinding`, `resolveContainerPosixPath`, and
 * `isForbiddenTBenchContainerPath` from `@openagentsinc/agent/sandbox/containerToolRouter.ts`.
 */
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  isForbiddenTBenchContainerPath,
  resolveContainerPosixPath,
  type SessionContainerBinding
} from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import type {
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "./workspaceTools.ts"

const MAX_OUTPUT_CHARS = 18_000
const DEFAULT_BASH_TIMEOUT_MS = 30_000
const MAX_BASH_TIMEOUT_MS = 180_000

const JsonObjectSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))

function parseArgsRecord(rawArgs: string): Record<string, unknown> {
  const decoded = Schema.decodeOption(JsonObjectSchema)(rawArgs.trim() || "{}")
  return Option.isSome(decoded) ? { ...decoded.value } : {}
}

function pickStr(rec: Record<string, unknown>, ...keys: ReadonlyArray<string>): string {
  for (const key of keys) {
    const val = rec[key]
    if (typeof val === "string" && val.trim().length > 0) return val.trim()
  }
  return ""
}

function pickNum(rec: Record<string, unknown>, key: string): number | undefined {
  const val = rec[key]
  return typeof val === "number" && Number.isFinite(val) ? val : undefined
}

function truncateOutput(text: string, maxChars: number = MAX_OUTPUT_CHARS): string {
  if (text.length <= maxChars) return text
  const omitted = text.length - maxChars
  return `${text.slice(0, maxChars)}\n... [${omitted} chars truncated]`
}

function buildDockerEnv(dockerHost: string | null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: [
      process.env["PATH"] ?? "",
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
      path.join(os.homedir(), ".local", "bin")
    ]
      .filter(Boolean)
      .join(":")
  }
  if (dockerHost && dockerHost.trim().length > 0) {
    env["DOCKER_HOST"] = dockerHost.trim()
    env["DOCKER_CONTEXT"] = "default"
  }
  return env
}

export interface DockerExecResult {
  readonly exitCode: number
  readonly timedOut: boolean
  readonly stdout: Buffer
  readonly stderr: string
}

export function execInContainer(options: {
  readonly binding: SessionContainerBinding
  readonly args: ReadonlyArray<string>
  readonly stdinBuffer?: Buffer | undefined
  readonly timeoutMs?: number | undefined
}): Promise<DockerExecResult> {
  return new Promise((resolve) => {
    const stdoutChunks: Array<Buffer> = []
    let stderr = ""
    let timedOut = false
    let settled = false

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(options.binding.dockerBin, [...options.args], {
        env: buildDockerEnv(options.binding.dockerHost),
        stdio: ["pipe", "pipe", "pipe"]
      })
    } catch (err) {
      resolve({
        exitCode: 127,
        timedOut: false,
        stdout: Buffer.alloc(0),
        stderr: err instanceof Error ? err.message : String(err)
      })
      return
    }

    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill("SIGTERM")
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          child.kill("SIGKILL")
        } catch {
          // ignore
        }
      }, 1500).unref?.()
    }, Math.max(1_000, options.timeoutMs ?? DEFAULT_BASH_TIMEOUT_MS))
    timer.unref?.()

    child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk))
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8")
      if (stderr.length > 32_000) stderr = stderr.slice(-32_000)
    })

    if (options.stdinBuffer !== undefined) {
      child.stdin?.write(options.stdinBuffer)
    }
    child.stdin?.end()

    const finish = (code: number): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        exitCode: code,
        timedOut,
        stdout: Buffer.concat(stdoutChunks),
        stderr
      })
    }

    child.on("error", (err) => {
      stderr += `\n${err.message}`
      finish(127)
    })
    child.on("close", (code) => {
      finish(typeof code === "number" ? code : timedOut ? 124 : 1)
    })
  })
}

function syncHostMirror(
  binding: SessionContainerBinding,
  containerPosixPath: string,
  content: Buffer
): void {
  const wd = path.posix.normalize(binding.containerWorkdir || "/app")
  const norm = path.posix.normalize(containerPosixPath)
  if (norm !== wd && !norm.startsWith(wd === "/" ? "/" : `${wd}/`)) return
  const rel = path.posix.relative(wd, norm)
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return
  try {
    const mirrorPath = path.join(binding.hostMirrorDir, ...rel.split("/"))
    fs.mkdirSync(path.dirname(mirrorPath), { recursive: true })
    fs.writeFileSync(mirrorPath, content)
  } catch {
    // best-effort host mirror sync
  }
}

function globToRegExp(pattern: string): RegExp {
  const norm = pattern.replace(/\\/g, "/").replace(/^\.\//, "")
  let out = "^"
  for (let i = 0; i < norm.length; i += 1) {
    const ch = norm[i]!
    if (ch === "*") {
      if (norm[i + 1] === "*") {
        if (norm[i + 2] === "/") {
          out += "(?:.*/)?"
          i += 2
        } else {
          out += ".*"
          i += 1
        }
      } else {
        out += "[^/]*"
      }
    } else if (ch === "?") {
      out += "[^/]"
    } else {
      out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    }
  }
  out += "$"
  return new RegExp(out)
}

async function runContainerRead(
  rawArgs: string,
  binding: SessionContainerBinding
): Promise<WorkspaceToolOutput> {
  const args = parseArgsRecord(rawArgs)
  const rawPath = pickStr(args, "filePath", "path", "file_path")
  const target = resolveContainerPosixPath(rawPath, binding)
  if (isForbiddenTBenchContainerPath(target)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${target} is hidden during Terminal-Bench evaluation.`
    }
  }
  const offset = Math.max(1, Math.floor(pickNum(args, "offset") ?? 1))
  const limit = Math.max(1, Math.min(2000, Math.floor(pickNum(args, "limit") ?? 200)))

  const res = await execInContainer({
    binding,
    args: [
      "exec",
      binding.containerName,
      "/bin/sh",
      "-c",
      'if [ ! -e "$1" ]; then exit 44; elif [ -d "$1" ]; then ls -la "$1"; exit 45; else cat "$1"; fi',
      "sh",
      target
    ]
  })
  if (res.exitCode === 44) {
    return {
      ok: false,
      preview: "not found",
      content: `File not found in container: ${target}`
    }
  }
  if (res.exitCode === 45) {
    const text = truncateOutput(res.stdout.toString("utf8"))
    return {
      ok: true,
      preview: "directory listing",
      content: `Directory listing for ${target}:\n${text}`
    }
  }
  if (res.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${res.exitCode}`,
      content: `read(${target}) failed: ${res.stderr.trim() || `exit ${res.exitCode}`}`
    }
  }

  const allLines = res.stdout.toString("utf8").split(/\r?\n/)
  const slice = allLines.slice(offset - 1, offset - 1 + limit)
  const numbered = slice.map((line, i) => `${String(offset + i).padStart(5, " ")}| ${line}`).join("\n")
  const endLine = offset - 1 + slice.length
  const header = `${target} (lines ${offset}-${endLine} of ${allLines.length})`
  return {
    ok: true,
    preview: `${slice.length} lines`,
    content: truncateOutput(`${header}\n${numbered}`)
  }
}

async function runContainerList(
  rawArgs: string,
  binding: SessionContainerBinding
): Promise<WorkspaceToolOutput> {
  const args = parseArgsRecord(rawArgs)
  const rawPath = pickStr(args, "path")
  const target = resolveContainerPosixPath(rawPath, binding)
  if (isForbiddenTBenchContainerPath(target)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${target} is hidden during Terminal-Bench evaluation.`
    }
  }
  const limit = Math.max(1, Math.min(500, Math.floor(pickNum(args, "limit") ?? 200)))
  const res = await execInContainer({
    binding,
    args: [
      "exec",
      binding.containerName,
      "/bin/sh",
      "-c",
      'if [ ! -d "$1" ]; then exit 44; fi; ls -1Ap "$1"',
      "sh",
      target
    ]
  })
  if (res.exitCode === 44) {
    return {
      ok: false,
      preview: "not a directory",
      content: `Directory not found in container: ${target}`
    }
  }
  if (res.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${res.exitCode}`,
      content: `list(${target}) failed: ${res.stderr.trim() || `exit ${res.exitCode}`}`
    }
  }
  const entries = res.stdout
    .toString("utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line !== "tests/" && line !== "solution/")
    .slice(0, limit)
  return {
    ok: true,
    preview: `${entries.length} entries`,
    content: entries.length > 0 ? entries.join("\n") : "(empty directory)"
  }
}

async function runContainerGlob(
  rawArgs: string,
  binding: SessionContainerBinding
): Promise<WorkspaceToolOutput> {
  const args = parseArgsRecord(rawArgs)
  const pattern = pickStr(args, "pattern")
  if (!pattern) {
    return { ok: false, preview: "missing pattern", content: "glob requires a non-empty `pattern`." }
  }
  const base = resolveContainerPosixPath(pickStr(args, "path"), binding)
  if (isForbiddenTBenchContainerPath(base)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${base} is hidden during Terminal-Bench evaluation.`
    }
  }
  const limit = Math.max(1, Math.min(500, Math.floor(pickNum(args, "limit") ?? 200)))
  const res = await execInContainer({
    binding,
    args: [
      "exec",
      binding.containerName,
      "/bin/sh",
      "-c",
      'if [ ! -d "$1" ]; then exit 44; fi; find "$1" -maxdepth 8 \\( -name .git -o -name node_modules \\) -prune -o -type f -print 2>/dev/null | head -n 4000',
      "sh",
      base
    ]
  })
  if (res.exitCode === 44) {
    return { ok: false, preview: "not found", content: `Directory not found in container: ${base}` }
  }
  const matcher = globToRegExp(pattern)
  const matches: Array<string> = []
  for (const rawLine of res.stdout.toString("utf8").split(/\r?\n/)) {
    const filePath = rawLine.trim()
    if (!filePath || isForbiddenTBenchContainerPath(filePath)) continue
    const rel = path.posix.relative(base, filePath)
    if (matcher.test(rel) || matcher.test(path.posix.basename(filePath))) {
      matches.push(filePath)
      if (matches.length >= limit) break
    }
  }
  return {
    ok: true,
    preview: `${matches.length} files`,
    content: matches.length > 0 ? matches.join("\n") : `No files matched '${pattern}' in ${base}.`
  }
}

async function runContainerGrep(
  rawArgs: string,
  binding: SessionContainerBinding
): Promise<WorkspaceToolOutput> {
  const args = parseArgsRecord(rawArgs)
  const query = pickStr(args, "pattern", "query")
  if (!query) {
    return { ok: false, preview: "missing pattern", content: "grep requires a `pattern` or `query`." }
  }
  const target = resolveContainerPosixPath(pickStr(args, "path"), binding)
  if (isForbiddenTBenchContainerPath(target)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${target} is hidden during Terminal-Bench evaluation.`
    }
  }
  const includeGlob = pickStr(args, "include", "glob")
  const caseSensitive = args["case_sensitive"] === true
  const maxResults = Math.max(1, Math.min(200, Math.floor(pickNum(args, "max_results") ?? 80)))

  const script = [
    'if command -v rg >/dev/null 2>&1; then',
    `  rg --no-heading --line-number ${caseSensitive ? "" : "-i"} ${includeGlob ? '-g "$3"' : ""} -m 200 -- "$1" "$2" 2>/dev/null | head -n ${maxResults}`,
    "else",
    `  grep -rnE ${caseSensitive ? "" : "-i"} ${includeGlob ? '--include="$3"' : ""} -- "$1" "$2" 2>/dev/null | head -n ${maxResults}`,
    "fi"
  ].join("\n")

  const res = await execInContainer({
    binding,
    args: [
      "exec",
      binding.containerName,
      "/bin/sh",
      "-c",
      script,
      "sh",
      query,
      target,
      includeGlob
    ]
  })
  const lines = res.stdout
    .toString("utf8")
    .split(/\r?\n/)
    .filter((line) => line.length > 0 && !line.startsWith("/tests/") && !line.startsWith("/solution/"))
  return {
    ok: true,
    preview: `${lines.length} matches`,
    content:
      lines.length > 0 ? truncateOutput(lines.join("\n")) : `No matches for '${query}' in ${target}.`
  }
}

async function runContainerWrite(
  rawArgs: string,
  binding: SessionContainerBinding
): Promise<WorkspaceToolOutput> {
  const args = parseArgsRecord(rawArgs)
  const rawPath = pickStr(args, "filePath", "path", "file_path")
  const content = typeof args["content"] === "string" ? args["content"] : undefined
  if (!rawPath || content === undefined) {
    return {
      ok: false,
      preview: "invalid arguments",
      content: "write requires `path` (or `filePath`) and string `content`."
    }
  }
  const target = resolveContainerPosixPath(rawPath, binding)
  if (isForbiddenTBenchContainerPath(target)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${target} is hidden during Terminal-Bench evaluation.`
    }
  }
  const buf = Buffer.from(content, "utf8")
  const res = await execInContainer({
    binding,
    args: [
      "exec",
      "-i",
      binding.containerName,
      "/bin/sh",
      "-c",
      'mkdir -p "$(dirname "$1")" && cat > "$1"',
      "sh",
      target
    ],
    stdinBuffer: buf
  })
  if (res.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${res.exitCode}`,
      content: `write(${target}) failed: ${res.stderr.trim() || `exit ${res.exitCode}`}`
    }
  }
  syncHostMirror(binding, target, buf)
  const lineCount = content.length === 0 ? 0 : content.split(/\r?\n/).length
  return {
    ok: true,
    mutated: true,
    preview: `wrote ${lineCount} lines`,
    content: `Wrote ${buf.length} bytes (${lineCount} lines) to ${target} inside container ${binding.containerName}.`
  }
}

async function runContainerEdit(
  rawArgs: string,
  binding: SessionContainerBinding
): Promise<WorkspaceToolOutput> {
  const args = parseArgsRecord(rawArgs)
  const rawPath = pickStr(args, "filePath", "path", "file_path")
  const oldString = typeof args["oldString"] === "string" ? args["oldString"] : ""
  const newString = typeof args["newString"] === "string" ? args["newString"] : undefined
  const replaceAll = args["replaceAll"] === true
  if (!rawPath || oldString.length === 0 || newString === undefined) {
    return {
      ok: false,
      preview: "invalid arguments",
      content: "edit requires `path` (or `filePath`), non-empty `oldString`, and `newString`."
    }
  }
  const target = resolveContainerPosixPath(rawPath, binding)
  if (isForbiddenTBenchContainerPath(target)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${target} is hidden during Terminal-Bench evaluation.`
    }
  }
  const readRes = await execInContainer({
    binding,
    args: [
      "exec",
      binding.containerName,
      "/bin/sh",
      "-c",
      'if [ ! -f "$1" ]; then exit 44; fi; cat "$1"',
      "sh",
      target
    ]
  })
  if (readRes.exitCode === 44) {
    return { ok: false, preview: "not found", content: `File not found in container: ${target}` }
  }
  if (readRes.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${readRes.exitCode}`,
      content: `edit(${target}) failed reading file: ${readRes.stderr.trim()}`
    }
  }
  const original = readRes.stdout.toString("utf8")
  if (!original.includes(oldString)) {
    return {
      ok: false,
      preview: "no match",
      content: `oldString was not found in ${target}. Read the file first to verify exact text.`
    }
  }
  const occurrences = original.split(oldString).length - 1
  if (!replaceAll && occurrences > 1) {
    return {
      ok: false,
      preview: `${occurrences} matches`,
      content: `oldString matched ${occurrences} times in ${target}. Provide more surrounding context or pass replaceAll: true.`
    }
  }
  const updated = replaceAll
    ? original.split(oldString).join(newString)
    : original.replace(oldString, newString)
  const buf = Buffer.from(updated, "utf8")
  const writeRes = await execInContainer({
    binding,
    args: [
      "exec",
      "-i",
      binding.containerName,
      "/bin/sh",
      "-c",
      'cat > "$1"',
      "sh",
      target
    ],
    stdinBuffer: buf
  })
  if (writeRes.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${writeRes.exitCode}`,
      content: `edit(${target}) failed writing file: ${writeRes.stderr.trim()}`
    }
  }
  syncHostMirror(binding, target, buf)
  return {
    ok: true,
    mutated: true,
    preview: `replaced ${replaceAll ? occurrences : 1}`,
    content: `Updated ${target} in container ${binding.containerName} (${replaceAll ? occurrences : 1} replacement${occurrences === 1 || !replaceAll ? "" : "s"}).`
  }
}

async function runContainerBash(
  rawArgs: string,
  binding: SessionContainerBinding
): Promise<WorkspaceToolOutput> {
  const args = parseArgsRecord(rawArgs)
  const command = pickStr(args, "command")
  if (!command) {
    return { ok: false, preview: "missing command", content: "bash requires a non-empty `command`." }
  }
  const rawWorkdir = pickStr(args, "workdir")
  const containerCwd = resolveContainerPosixPath(rawWorkdir, binding)
  if (isForbiddenTBenchContainerPath(containerCwd)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${containerCwd} is hidden during Terminal-Bench evaluation.`
    }
  }
  const timeoutMs = Math.max(
    1_000,
    Math.min(MAX_BASH_TIMEOUT_MS, Math.floor(pickNum(args, "timeoutMs") ?? DEFAULT_BASH_TIMEOUT_MS))
  )

  const res = await execInContainer({
    binding,
    args: [
      "exec",
      "-w",
      containerCwd,
      binding.containerName,
      "/bin/sh",
      "-c",
      'if [ -x /bin/bash ]; then exec /bin/bash -c "$1"; else exec /bin/sh -c "$1"; fi',
      "sh",
      command
    ],
    timeoutMs
  })

  const stdoutText = res.stdout.toString("utf8")
  const stderrText = res.stderr
  const combined = [stdoutText, stderrText].filter((s) => s.length > 0).join(stdoutText.endsWith("\n") ? "" : "\n").trimEnd()
  const lines = combined.length > 0 ? combined.split(/\r?\n/).length : 0
  const preview = res.timedOut
    ? `timed out after ${Math.round(timeoutMs / 1000)}s`
    : `exit ${res.exitCode} · ${lines} ${lines === 1 ? "line" : "lines"}`
  const header = res.timedOut
    ? `[container ${binding.containerName} @ ${containerCwd}] command timed out after ${timeoutMs}ms`
    : `[container ${binding.containerName} @ ${containerCwd}] exit ${res.exitCode}`
  return {
    ok: !res.timedOut && res.exitCode === 0,
    mutated: true,
    preview,
    content: truncateOutput(combined.length > 0 ? `${header}\n${combined}` : header)
  }
}

function runContainerEnvInfo(
  ctx: WorkspaceToolContext,
  binding: SessionContainerBinding
): WorkspaceToolOutput {
  const lines = [
    `Environment: Terminal-Bench Linux container`,
    `Container: ${binding.containerName}`,
    `Task: ${binding.taskSlug ?? "(attached)"}`,
    `Container workdir: ${binding.containerWorkdir}`,
    ...(ctx.model ? [`Active model: ${ctx.model}`] : []),
    ...(ctx.provider ? [`Provider: ${ctx.provider} (mode: ${ctx.mode ?? "auto"})`] : [])
  ]
  return {
    ok: true,
    preview: `${binding.taskSlug ?? binding.containerName} · ${binding.containerWorkdir}`,
    content: lines.join("\n")
  }
}

/**
 * Wraps Psionic Code's workspace tools so that whenever a Terminal-Bench container
 * binding is active on the session, `read`, `list`, `glob`, `grep`, `write`, `edit`,
 * `bash`, and `env_info` execute transparently inside the isolated Linux container.
 */
export function wrapWorkspaceToolsForContainer(
  tools: ReadonlyArray<WorkspaceTool>,
  getBinding: () => SessionContainerBinding | null
): ReadonlyArray<WorkspaceTool> {
  return tools.map((tool): WorkspaceTool => {
    if (
      tool.name !== "read" &&
      tool.name !== "list" &&
      tool.name !== "glob" &&
      tool.name !== "grep" &&
      tool.name !== "write" &&
      tool.name !== "edit" &&
      tool.name !== "bash" &&
      tool.name !== "env_info"
    ) {
      return tool
    }
    return {
      ...tool,
      executeRaw: (rawArgs, ctx) => {
        const binding = getBinding()
        if (!binding) {
          return tool.executeRaw(rawArgs, ctx)
        }
        if (tool.name === "env_info") {
          return Effect.sync(() => runContainerEnvInfo(ctx, binding))
        }
        return Effect.promise(() => {
          switch (tool.name) {
            case "read":
              return runContainerRead(rawArgs, binding)
            case "list":
              return runContainerList(rawArgs, binding)
            case "glob":
              return runContainerGlob(rawArgs, binding)
            case "grep":
              return runContainerGrep(rawArgs, binding)
            case "write":
              return runContainerWrite(rawArgs, binding)
            case "edit":
              return runContainerEdit(rawArgs, binding)
            case "bash":
              return runContainerBash(rawArgs, binding)
            default:
              return Effect.runPromise(tool.executeRaw(rawArgs, ctx))
          }
        })
      }
    }
  })
}
