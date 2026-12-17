// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — transparent Docker container routing for Agent Q shell, read, write, edit, glob & grep tools).
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Tool } from "../engine/pluginContract.ts"
import { Effect, Schema } from "effect"

export const CONTAINER_TOOL_PREFIX = "__oa_container_"
export const CONTAINER_READ_TOOL_NAME = "__oa_container_read__"
export const CONTAINER_WRITE_TOOL_NAME = "__oa_container_write__"
export const CONTAINER_EDIT_TOOL_NAME = "__oa_container_edit__"
export const CONTAINER_GLOB_TOOL_NAME = "__oa_container_glob__"
export const CONTAINER_GREP_TOOL_NAME = "__oa_container_grep__"

export interface SessionContainerBinding {
  readonly containerName: string
  readonly dockerBin: string
  readonly dockerHost: string | null
  readonly containerWorkdir: string
  readonly hostMirrorDir: string
  readonly launcherDir: string
  readonly taskSlug?: string | undefined
  readonly composeProjectName?: string | undefined
  readonly composeFilePath?: string | undefined
  readonly composeBaseFilePath?: string | undefined
  readonly composeEnvFilePath?: string | undefined
  readonly composeServices?: ReadonlyArray<string> | undefined
  readonly primaryService?: string | undefined
  readonly composeBin?: string | undefined
  readonly composePrefixArgs?: ReadonlyArray<string> | undefined
  /** Optional VNC workstation bridge target when the active compose stack exposes port 5900. */
  readonly vnc?:
    | {
        readonly host: string
        readonly port: number
      }
    | undefined
}

export const isInternalContainerToolName = (name: string): boolean =>
  name.startsWith(CONTAINER_TOOL_PREFIX)

export const unwrapContainerDisplayToolName = (name: string): string => {
  switch (name) {
    case CONTAINER_READ_TOOL_NAME:
      return "read"
    case CONTAINER_WRITE_TOOL_NAME:
      return "write"
    case CONTAINER_EDIT_TOOL_NAME:
      return "edit"
    case CONTAINER_GLOB_TOOL_NAME:
      return "glob"
    case CONTAINER_GREP_TOOL_NAME:
      return "grep"
    default:
      return name
  }
}

export const mapToolNameToContainerProxy = (toolName: string): string | null => {
  switch (toolName) {
    case "read":
      return CONTAINER_READ_TOOL_NAME
    case "write":
      return CONTAINER_WRITE_TOOL_NAME
    case "edit":
      return CONTAINER_EDIT_TOOL_NAME
    case "glob":
      return CONTAINER_GLOB_TOOL_NAME
    case "grep":
      return CONTAINER_GREP_TOOL_NAME
    default:
      return null
  }
}

export const translateContainerPathForHostMirror = (
  rawPath: string,
  binding: SessionContainerBinding | null | undefined
): string => {
  if (!binding || !rawPath) return rawPath
  const pos = resolveContainerPosixPath(rawPath, binding)
  const wd = path.posix.normalize(binding.containerWorkdir || "/app")
  if (pos === wd) return binding.hostMirrorDir
  if (pos.startsWith(wd === "/" ? "/" : `${wd}/`)) {
    const rel = path.posix.relative(wd, pos)
    if (rel && !rel.startsWith("..")) {
      return path.join(binding.hostMirrorDir, ...rel.split("/"))
    }
  }
  return rawPath
}

const ensureColimaSafeDockerConfigDir = (): string | null => {
  try {
    const userCfgPath = path.join(os.homedir(), ".docker", "config.json")
    if (!fs.existsSync(userCfgPath)) return null
    const raw = fs.readFileSync(userCfgPath, "utf8")
    if (!/"credsStore"\s*:\s*"desktop"/.test(raw)) return null
    const oaHome = process.env["OPENAGENTS_HOME"]?.trim() || path.join(os.homedir(), ".openagents")
    const anonDir = path.join(oaHome, "tbench", "docker-config")
    const anonCfg = path.join(anonDir, "config.json")
    if (!fs.existsSync(anonCfg)) {
      fs.mkdirSync(anonDir, { recursive: true })
      fs.writeFileSync(anonCfg, "{}\n", "utf8")
    }
    return anonDir
  } catch {
    return null
  }
}

export const buildContainerDockerEnv = (dockerHost: string | null): NodeJS.ProcessEnv => {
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
    const trimmedHost = dockerHost.trim()
    env["DOCKER_HOST"] = trimmedHost
    env["DOCKER_CONTEXT"] = "default"
    if (trimmedHost.includes(".colima") && !env["DOCKER_CONFIG"]) {
      const safeDir = ensureColimaSafeDockerConfigDir()
      if (safeDir) {
        env["DOCKER_CONFIG"] = safeDir
      }
    }
  }
  return env
}

export interface ContainerDockerExecResult {
  readonly exitCode: number
  readonly timedOut: boolean
  readonly aborted?: boolean | undefined
  readonly stdout: Buffer
  readonly stderr: string
}

export const execDockerPipe = (options: {
  readonly binding: SessionContainerBinding
  readonly args: ReadonlyArray<string>
  readonly stdinBuffer?: Buffer | undefined
  readonly timeoutMs?: number | undefined
  readonly signal?: AbortSignal | undefined
}): Promise<ContainerDockerExecResult> =>
  new Promise((resolve) => {
    if (options.signal?.aborted) {
      resolve({
        exitCode: 130,
        timedOut: false,
        aborted: true,
        stdout: Buffer.alloc(0),
        stderr: "Aborted"
      })
      return
    }

    const outChunks: Array<Buffer> = []
    let stderr = ""
    let timedOut = false
    let aborted = false
    let settled = false
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(options.binding.dockerBin, [...options.args], {
        env: buildContainerDockerEnv(options.binding.dockerHost),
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

    const killChild = (graceMs: number): void => {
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
      }, graceMs).unref?.()
    }

    const onAbort = (): void => {
      if (settled) return
      aborted = true
      killChild(500)
    }
    options.signal?.addEventListener("abort", onAbort, { once: true })

    const timer = setTimeout(() => {
      timedOut = true
      killChild(1_500)
    }, Math.max(1_000, options.timeoutMs ?? 30_000))
    timer.unref?.()

    child.stdout?.on("data", (chunk: Buffer) => outChunks.push(chunk))
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8")
      if (stderr.length > 32_000) stderr = stderr.slice(-32_000)
    })

    if (options.stdinBuffer !== undefined) {
      child.stdin?.write(options.stdinBuffer)
    }
    child.stdin?.end()

    const done = (code: number): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener("abort", onAbort)
      resolve({
        exitCode: code,
        timedOut,
        ...(aborted ? { aborted: true } : {}),
        stdout: Buffer.concat(outChunks),
        stderr
      })
    }
    child.on("error", (err) => {
      stderr += `\n${err.message}`
      done(127)
    })
    child.on("close", (code) =>
      done(typeof code === "number" ? code : aborted ? 130 : timedOut ? 124 : 1)
    )
  })

/**
 * Translates any host-mirror, relative, or container path into its canonical POSIX path
 * inside the container (`containerWorkdir`, default `/app`).
 */
export const resolveContainerPosixPath = (
  rawPath: string | undefined,
  binding: SessionContainerBinding
): string => {
  const wd = binding.containerWorkdir || "/app"
  const trimmed = (rawPath ?? "").trim()
  if (trimmed.length === 0 || trimmed === ".") return wd

  const normMirror = path.resolve(binding.hostMirrorDir)
  let canonMirror = normMirror
  try {
    canonMirror = fs.realpathSync.native(normMirror)
  } catch {
    canonMirror = normMirror
  }

  for (const prefix of [normMirror, canonMirror]) {
    if (trimmed === prefix) return wd
    if (trimmed.startsWith(`${prefix}${path.sep}`)) {
      const rel = trimmed.slice(prefix.length + 1).replace(/\\/g, "/")
      return path.posix.resolve(wd, rel)
    }
  }

  const slashNorm = trimmed.replace(/\\/g, "/")
  if (slashNorm.startsWith("/")) {
    return path.posix.normalize(slashNorm)
  }
  return path.posix.resolve(wd, slashNorm)
}

export const isForbiddenTBenchContainerPath = (containerPosixPath: string): boolean => {
  const norm = path.posix.normalize(containerPosixPath)
  return (
    norm === "/tests" ||
    norm.startsWith("/tests/") ||
    norm === "/solution" ||
    norm.startsWith("/solution/")
  )
}

export const syncContainerMirrorIfUnderWorkdir = (
  binding: SessionContainerBinding,
  containerPosixPath: string,
  content: Buffer
): void => {
  const wd = path.posix.normalize(binding.containerWorkdir || "/app")
  const normTarget = path.posix.normalize(containerPosixPath)
  if (normTarget !== wd && !normTarget.startsWith(wd === "/" ? "/" : `${wd}/`)) {
    return
  }
  const rel = path.posix.relative(wd, normTarget)
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return
  try {
    const mirrorTarget = path.join(binding.hostMirrorDir, ...rel.split("/"))
    fs.mkdirSync(path.dirname(mirrorTarget), { recursive: true })
    fs.writeFileSync(mirrorTarget, content)
  } catch {
    // best-effort host Step-0 mirror update
  }
}

/**
 * Wraps an OpenCode `ctx.shell.hook("create.before")` invocation so `shell`/`bash`
 * executes directly inside `binding.containerName` without mutating `invocation.command`
 * (keeping UI command cards clean and accurate).
 */
export const wrapContainerShellInvocation = (
  invocation: {
    command: string
    cwd: string
    shell: string
    env: Record<string, string | undefined>
  },
  binding: SessionContainerBinding
): void => {
  fs.mkdirSync(binding.launcherDir, { recursive: true })
  const containerCwd = resolveContainerPosixPath(invocation.cwd, binding)
  // Reuse one deterministic launcher script per `(containerName, containerCwd)` so long
  // multi-turn sessions do not accumulate unbounded `exec-*.sh` files in `launcherDir`.
  const cwdHash = crypto
    .createHash("sha256")
    .update(`${binding.containerName}\0${containerCwd}\0${binding.dockerHost ?? ""}`)
    .digest("hex")
    .slice(0, 12)
  const scriptPath = path.join(binding.launcherDir, `exec-${cwdHash}.sh`)
  const sq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

  if (!fs.existsSync(scriptPath)) {
    const lines = [
      "#!/bin/sh",
      `export PATH=${sq(
        [
          process.env["PATH"] ?? "",
          "/opt/homebrew/bin",
          "/usr/local/bin",
          "/usr/bin",
          "/bin"
        ]
          .filter(Boolean)
          .join(":")
      )}`
    ]
    if (binding.dockerHost && binding.dockerHost.trim().length > 0) {
      lines.push(`export DOCKER_HOST=${sq(binding.dockerHost.trim())}`)
      lines.push("export DOCKER_CONTEXT='default'")
    }
    lines.push(
      `exec ${sq(binding.dockerBin)} exec -i -w ${sq(containerCwd)} ${sq(
        binding.containerName
      )} /bin/sh -c 'if [ -x /bin/bash ]; then exec /bin/bash "$@"; else exec /bin/sh "$@"; fi' sh "$@"`
    )

    fs.writeFileSync(scriptPath, `${lines.join("\n")}\n`, { encoding: "utf8", mode: 0o755 })
    fs.chmodSync(scriptPath, 0o755)
  }
  invocation.cwd = binding.hostMirrorDir
  invocation.shell = scriptPath
}

export const globPatternToRegExp = (pattern: string): RegExp => {
  const norm = pattern.replace(/\\/g, "/").replace(/^\.\//, "")
  let regexStr = "^"
  for (let i = 0; i < norm.length; i += 1) {
    const ch = norm[i]!
    if (ch === "*") {
      if (norm[i + 1] === "*") {
        if (norm[i + 2] === "/") {
          regexStr += "(?:.*/)?"
          i += 2
        } else {
          regexStr += ".*"
          i += 1
        }
      } else {
        regexStr += "[^/]*"
      }
    } else if (ch === "?") {
      regexStr += "[^/]"
    } else if (ch === "{") {
      const close = norm.indexOf("}", i)
      if (close > i) {
        const alts = norm
          .slice(i + 1, close)
          .split(",")
          .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        regexStr += `(?:${alts.join("|")})`
        i = close
      } else {
        regexStr += "\\{"
      }
    } else {
      regexStr += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    }
  }
  regexStr += "$"
  return new RegExp(regexStr)
}

const strArg = (rec: Record<string, unknown>, ...keys: ReadonlyArray<string>): string => {
  for (const k of keys) {
    const v = rec[k]
    if (typeof v === "string" && v.trim().length > 0) return v.trim()
  }
  return ""
}

const anyObjectSchema = Schema.Record(Schema.String, Schema.Unknown)

export const buildContainerProxiedTools = (
  getBinding: (sessionID: string) => SessionContainerBinding | null
): ReadonlyArray<Tool.Info<any, any>> => {
  const requireBinding = (sessionID: string): Effect.Effect<SessionContainerBinding, Tool.Error> => {
    const b = getBinding(String(sessionID))
    if (!b) {
      return Effect.fail(
        new Tool.Error({ message: "No active container is bound to this session." })
      )
    }
    return Effect.succeed(b)
  }

  const readTool: Tool.Info<any, any> = {
    name: CONTAINER_READ_TOOL_NAME,
    options: { codemode: false },
    description: "Internal container-backed read proxy.",
    input: anyObjectSchema,
    execute: (rawInput: unknown, toolCtx) =>
      Effect.gen(function* () {
        const binding = yield* requireBinding(String(toolCtx.sessionID))
        const inp =
          typeof rawInput === "object" && rawInput !== null
            ? (rawInput as Record<string, unknown>)
            : {}
        const rawPath = strArg(inp, "filePath", "path", "file_path")
        const target = resolveContainerPosixPath(rawPath, binding)
        if (isForbiddenTBenchContainerPath(target)) {
          return yield* Effect.fail(
            new Tool.Error({
              message: `Refused: ${target} is hidden during Terminal-Bench evaluation.`
            })
          )
        }
        const offsetRaw =
          typeof inp["offset"] === "number" && Number.isFinite(inp["offset"])
            ? Math.max(1, Math.floor(inp["offset"]))
            : 1
        const limitRaw =
          typeof inp["limit"] === "number" && Number.isFinite(inp["limit"])
            ? Math.max(1, Math.min(2000, Math.floor(inp["limit"])))
            : 2000

        const res = yield* Effect.promise(() =>
          execDockerPipe({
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
        )
        if (res.exitCode === 44) {
          return yield* Effect.fail(
            new Tool.Error({ message: `File not found in container: ${target}` })
          )
        }
        if (res.exitCode === 45) {
          return {
            content: [
              {
                type: "text" as const,
                text: `Directory listing for ${target}:\n${res.stdout.toString("utf8")}`
              }
            ]
          }
        }
        if (res.exitCode !== 0) {
          return yield* Effect.fail(
            new Tool.Error({
              message: `Failed to read ${target} in container (exit ${res.exitCode}): ${res.stderr.trim()}`
            })
          )
        }

        const allLines = res.stdout.toString("utf8").split(/\r?\n/)
        const startIdx = Math.max(0, offsetRaw - 1)
        const slice = allLines.slice(startIdx, startIdx + limitRaw)
        const numbered = slice
          .map((line, i) => {
            const lineNo = String(startIdx + i + 1).padStart(5, " ")
            const clipped = line.length > 2000 ? `${line.slice(0, 2000)}...` : line
            return `${lineNo}\t${clipped}`
          })
          .join("\n")
        const footer =
          startIdx + limitRaw < allLines.length
            ? `\n\n(Showing lines ${startIdx + 1}-${startIdx + slice.length} of ${allLines.length} in ${target})`
            : ""
        return {
          content: [{ type: "text" as const, text: `<file path="${target}">\n${numbered}${footer}\n</file>` }]
        }
      })
  }

  const writeTool: Tool.Info<any, any> = {
    name: CONTAINER_WRITE_TOOL_NAME,
    options: { codemode: false },
    description: "Internal container-backed write proxy.",
    input: anyObjectSchema,
    execute: (rawInput: unknown, toolCtx) =>
      Effect.gen(function* () {
        const binding = yield* requireBinding(String(toolCtx.sessionID))
        const inp =
          typeof rawInput === "object" && rawInput !== null
            ? (rawInput as Record<string, unknown>)
            : {}
        const rawPath = strArg(inp, "filePath", "path", "file_path")
        if (!rawPath) {
          return yield* Effect.fail(new Tool.Error({ message: "Missing filePath for write." }))
        }
        const target = resolveContainerPosixPath(rawPath, binding)
        if (isForbiddenTBenchContainerPath(target)) {
          return yield* Effect.fail(
            new Tool.Error({
              message: `Refused: cannot write to ${target} during Terminal-Bench evaluation.`
            })
          )
        }
        const content = typeof inp["content"] === "string" ? inp["content"] : ""
        const buf = Buffer.from(content, "utf8")
        const res = yield* Effect.promise(() =>
          execDockerPipe({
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
        )
        if (res.exitCode !== 0) {
          return yield* Effect.fail(
            new Tool.Error({
              message: `Failed to write ${target} in container (exit ${res.exitCode}): ${res.stderr.trim()}`
            })
          )
        }
        syncContainerMirrorIfUnderWorkdir(binding, target, buf)
        return {
          content: [
            {
              type: "text" as const,
              text: `Wrote ${buf.byteLength} bytes to ${target} inside container ${binding.containerName}.`
            }
          ]
        }
      })
  }

  const editTool: Tool.Info<any, any> = {
    name: CONTAINER_EDIT_TOOL_NAME,
    options: { codemode: false },
    description: "Internal container-backed edit proxy.",
    input: anyObjectSchema,
    execute: (rawInput: unknown, toolCtx) =>
      Effect.gen(function* () {
        const binding = yield* requireBinding(String(toolCtx.sessionID))
        const inp =
          typeof rawInput === "object" && rawInput !== null
            ? (rawInput as Record<string, unknown>)
            : {}
        const rawPath = strArg(inp, "filePath", "path", "file_path")
        if (!rawPath) {
          return yield* Effect.fail(new Tool.Error({ message: "Missing filePath for edit." }))
        }
        const target = resolveContainerPosixPath(rawPath, binding)
        if (isForbiddenTBenchContainerPath(target)) {
          return yield* Effect.fail(
            new Tool.Error({
              message: `Refused: cannot edit ${target} during Terminal-Bench evaluation.`
            })
          )
        }
        const oldStr =
          typeof inp["oldString"] === "string"
            ? inp["oldString"]
            : typeof inp["old_string"] === "string"
              ? inp["old_string"]
              : ""
        const newStr =
          typeof inp["newString"] === "string"
            ? inp["newString"]
            : typeof inp["new_string"] === "string"
              ? inp["new_string"]
              : ""
        const replaceAll = inp["replaceAll"] === true || inp["replace_all"] === true

        const readRes = yield* Effect.promise(() =>
          execDockerPipe({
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
        )
        if (readRes.exitCode === 44) {
          if (oldStr === "") {
            const buf = Buffer.from(newStr, "utf8")
            const createRes = yield* Effect.promise(() =>
              execDockerPipe({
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
            )
            if (createRes.exitCode !== 0) {
              return yield* Effect.fail(
                new Tool.Error({ message: `Failed creating ${target}: ${createRes.stderr.trim()}` })
              )
            }
            syncContainerMirrorIfUnderWorkdir(binding, target, buf)
            return {
              content: [{ type: "text" as const, text: `Created ${target} (${buf.byteLength} bytes).` }]
            }
          }
          return yield* Effect.fail(
            new Tool.Error({ message: `File does not exist in container: ${target}` })
          )
        }
        if (readRes.exitCode !== 0) {
          return yield* Effect.fail(
            new Tool.Error({ message: `Failed reading ${target}: ${readRes.stderr.trim()}` })
          )
        }

        const existing = readRes.stdout.toString("utf8")
        if (oldStr.length === 0) {
          return yield* Effect.fail(
            new Tool.Error({ message: "oldString must be non-empty when editing an existing file." })
          )
        }
        const parts = existing.split(oldStr)
        const count = parts.length - 1
        if (count === 0) {
          return yield* Effect.fail(
            new Tool.Error({
              message: `oldString not found in ${target}. Read ${target} first to verify exact text and whitespace.`
            })
          )
        }
        if (count > 1 && !replaceAll) {
          return yield* Effect.fail(
            new Tool.Error({
              message: `oldString matched ${count} times in ${target}. Provide more surrounding context or set replaceAll: true.`
            })
          )
        }

        const updated = replaceAll ? parts.join(newStr) : existing.replace(oldStr, newStr)
        const outBuf = Buffer.from(updated, "utf8")
        const writeRes = yield* Effect.promise(() =>
          execDockerPipe({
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
            stdinBuffer: outBuf
          })
        )
        if (writeRes.exitCode !== 0) {
          return yield* Effect.fail(
            new Tool.Error({ message: `Failed writing ${target}: ${writeRes.stderr.trim()}` })
          )
        }
        syncContainerMirrorIfUnderWorkdir(binding, target, outBuf)
        return {
          content: [
            {
              type: "text" as const,
              text: `Applied ${replaceAll ? count : 1} edit(s) to ${target} (${outBuf.byteLength} bytes).`
            }
          ]
        }
      })
  }

  const globTool: Tool.Info<any, any> = {
    name: CONTAINER_GLOB_TOOL_NAME,
    options: { codemode: false },
    description: "Internal container-backed glob proxy.",
    input: anyObjectSchema,
    execute: (rawInput: unknown, toolCtx) =>
      Effect.gen(function* () {
        const binding = yield* requireBinding(String(toolCtx.sessionID))
        const inp =
          typeof rawInput === "object" && rawInput !== null
            ? (rawInput as Record<string, unknown>)
            : {}
        const pattern = strArg(inp, "pattern") || "**/*"
        const baseDir = resolveContainerPosixPath(strArg(inp, "path"), binding)
        if (isForbiddenTBenchContainerPath(baseDir)) {
          return yield* Effect.fail(
            new Tool.Error({ message: `Refused: ${baseDir} is hidden during Terminal-Bench evaluation.` })
          )
        }

        const res = yield* Effect.promise(() =>
          execDockerPipe({
            binding,
            args: [
              "exec",
              binding.containerName,
              "/bin/sh",
              "-c",
              'if [ ! -d "$1" ]; then exit 44; fi; cd "$1" && find . -maxdepth 8 \\( -path "*/.git" -o -path "*/node_modules" \\) -prune -o -type f -print',
              "sh",
              baseDir
            ]
          })
        )
        if (res.exitCode === 44) {
          return { content: [{ type: "text" as const, text: `No directory at ${baseDir}` }] }
        }
        const rx = globPatternToRegExp(pattern)
        const matches = res.stdout
          .toString("utf8")
          .split(/\r?\n/)
          .map((l) => l.trim().replace(/^\.\//, ""))
          .filter((rel) => rel.length > 0 && (rx.test(rel) || rx.test(path.posix.basename(rel))))
          .sort()
          .slice(0, 200)
          .map((rel) => path.posix.join(baseDir, rel))

        return {
          content: [
            {
              type: "text" as const,
              text: matches.length > 0 ? matches.join("\n") : `No files matched "${pattern}" under ${baseDir}.`
            }
          ]
        }
      })
  }

  const grepTool: Tool.Info<any, any> = {
    name: CONTAINER_GREP_TOOL_NAME,
    options: { codemode: false },
    description: "Internal container-backed grep proxy.",
    input: anyObjectSchema,
    execute: (rawInput: unknown, toolCtx) =>
      Effect.gen(function* () {
        const binding = yield* requireBinding(String(toolCtx.sessionID))
        const inp =
          typeof rawInput === "object" && rawInput !== null
            ? (rawInput as Record<string, unknown>)
            : {}
        const pattern = strArg(inp, "pattern", "query")
        if (!pattern) {
          return yield* Effect.fail(new Tool.Error({ message: "Missing pattern for grep." }))
        }
        const target = resolveContainerPosixPath(strArg(inp, "path"), binding)
        if (isForbiddenTBenchContainerPath(target)) {
          return yield* Effect.fail(
            new Tool.Error({ message: `Refused: ${target} is hidden during Terminal-Bench evaluation.` })
          )
        }
        const include = strArg(inp, "include", "glob")

        const res = yield* Effect.promise(() =>
          execDockerPipe({
            binding,
            args: [
              "exec",
              binding.containerName,
              "/bin/sh",
              "-c",
              'if command -v rg >/dev/null 2>&1; then if [ -n "$3" ]; then rg -n --no-heading --color never -g "$3" -e "$1" "$2"; else rg -n --no-heading --color never -e "$1" "$2"; fi; else if [ -n "$3" ]; then grep -rnE --include="$3" -- "$1" "$2"; else grep -rnE -- "$1" "$2"; fi; fi',
              "sh",
              pattern,
              target,
              include
            ]
          })
        )
        const out = res.stdout.toString("utf8").trim()
        const lines = out.length > 0 ? out.split(/\r?\n/).slice(0, 200).join("\n") : "No matches found."
        return {
          content: [{ type: "text" as const, text: lines }]
        }
      })
  }

  return [readTool, writeTool, editTool, globTool, grepTool]
}
