/**
 * Shell process runner (foreground + tracked background `sh_*` jobs) and V4A patch
 * applier for `PsionicRuntimeBackend` (`Wave 4B` / `#14810`).
 */
import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { Shell as ShellSchema } from "../pluginContract.ts"
import * as Effect from "effect/Effect"
import { resolveOpenAgentsSessionsRoot, resolveSessionTerminalsDir } from "../../sessionArtifacts.ts"
import type { ShellBeforeCreateEvent } from "./pluginEditors.ts"
import type { BackendBusEvent, TrackedJobEntry, TrackedShellProcess } from "./types.ts"

export interface ShellExecutionEnv {
  readonly sessionID: string
  readonly cwd: string
  readonly sessionsDir?: string | undefined
  readonly runBeforeShellHooks: (inv: ShellBeforeCreateEvent) => Effect.Effect<void>
  readonly emitEvent: (ev: BackendBusEvent) => void
  readonly onBackgroundShellExited?:
    | ((info: {
        readonly sessionID: string
        readonly shellID: string
        readonly command: string
        readonly exit: number | null
        readonly signal: NodeJS.Signals | null
        readonly output: string
      }) => void)
    | undefined
  readonly shells: Map<string, TrackedShellProcess>
  readonly jobs: Map<string, TrackedJobEntry>
  readonly signal?: AbortSignal | undefined
}

export function executeBuiltInShellCommand(
  env: ShellExecutionEnv,
  rawArgs: Record<string, unknown>
): Effect.Effect<
  {
    readonly text: string
    readonly metadata?: Record<string, unknown> | undefined
  },
  Error
> {
  return Effect.gen(function* () {
    const command =
      typeof rawArgs["command"] === "string"
        ? rawArgs["command"]
        : typeof rawArgs["cmd"] === "string"
          ? rawArgs["cmd"]
          : ""
    if (!command.trim()) {
      return yield* Effect.fail(new Error("shell: command is required"))
    }
    const workdirRaw =
      typeof rawArgs["workdir"] === "string"
        ? rawArgs["workdir"].trim()
        : typeof rawArgs["cwd"] === "string"
          ? rawArgs["cwd"].trim()
          : ""
    const cwd = workdirRaw
      ? path.isAbsolute(workdirRaw)
        ? workdirRaw
        : path.resolve(env.cwd, workdirRaw)
      : env.cwd
    const isBackground =
      rawArgs["background"] === true || rawArgs["run_in_background"] === true
    const timeoutMs =
      typeof rawArgs["timeout"] === "number" && Number.isFinite(rawArgs["timeout"]) && rawArgs["timeout"] > 0
        ? Math.min(600_000, Math.floor(rawArgs["timeout"]))
        : 120_000

    const shellBin = process.platform === "win32" ? "cmd.exe" : (process.env["SHELL"] || "/bin/zsh")
    const invocation: ShellBeforeCreateEvent = {
      command,
      cwd,
      timeout: timeoutMs,
      shell: shellBin,
      env: {
        ...process.env,
        SSH_CONNECTION: "1"
      }
    }

    yield* env.runBeforeShellHooks(invocation)
    const shellArgs =
      process.platform === "win32"
        ? ["/d", "/s", "/c", invocation.command]
        : ["-lc", invocation.command]
    const childEnv = Object.fromEntries(
      Object.entries(invocation.env).filter(([, v]) => typeof v === "string")
    ) as Record<string, string>

    if (isBackground) {
      const shellId = String(ShellSchema.ID.create())
      const sessionsRoot = resolveOpenAgentsSessionsRoot(env.sessionsDir)
      const termDir = resolveSessionTerminalsDir(env.sessionID, sessionsRoot)
      fs.mkdirSync(termDir, { recursive: true })
      const logFile = path.join(termDir, `${shellId}.log`)
      fs.writeFileSync(logFile, "", "utf8")
      const startedAt = Date.now()

      const child = spawn(invocation.shell, shellArgs, {
        cwd: invocation.cwd,
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe"]
      })

      const tracked: TrackedShellProcess = {
        id: shellId,
        sessionID: env.sessionID,
        status: "running",
        command,
        cwd: invocation.cwd,
        file: logFile,
        pid: child.pid ?? null,
        exit: null,
        signal: null,
        output: "",
        time: { started: startedAt },
        kill: () => {
          try {
            child.kill("SIGTERM")
          } catch {
            // Ignore
          }
        }
      }
      env.shells.set(shellId, tracked)

      const job: TrackedJobEntry = {
        id: shellId,
        sessionID: env.sessionID,
        kind: "shell",
        status: "running",
        title: command.slice(0, 120),
        command,
        shellID: shellId,
        path: logFile,
        time: { started: startedAt },
        cancel: () => tracked.kill()
      }
      env.jobs.set(shellId, job)

      env.emitEvent({
        type: "shell.created",
        data: {
          info: {
            id: shellId,
            status: "running",
            command,
            cwd: invocation.cwd,
            file: logFile,
            pid: tracked.pid,
            time: { started: startedAt }
          }
        }
      })
      env.emitEvent({
        type: "experimental.job.updated",
        data: { info: job }
      })

      const appendChunk = (chunk: Buffer | string) => {
        const text = typeof chunk === "string" ? chunk : chunk.toString("utf8")
        tracked.output += text
        try {
          fs.appendFileSync(logFile, text, "utf8")
        } catch {
          // Best-effort log write
        }
      }
      child.stdout?.on("data", appendChunk)
      child.stderr?.on("data", appendChunk)
      child.once("exit", (code, sig) => {
        const now = Date.now()
        tracked.exit = code
        tracked.signal = sig
        tracked.status = sig ? "stopped" : code === 0 ? "exited" : "failed"
        tracked.time.completed = now
        job.status = sig ? "stopped" : code === 0 ? "completed" : "failed"
        job.time.completed = now
        env.emitEvent({
          type: "shell.exited",
          data: { id: shellId, exit: code, status: tracked.status, signal: sig }
        })
        env.emitEvent({
          type: "experimental.job.updated",
          data: { info: job }
        })
        if (!sig) {
          env.onBackgroundShellExited?.({
            sessionID: env.sessionID,
            shellID: shellId,
            command,
            exit: code,
            signal: sig,
            output: tracked.output
          })
        }
      })

      return {
        text: `Background shell started (${shellId}, pid=${tracked.pid ?? "unknown"}). Output path: ${logFile}`,
        metadata: {
          status: "running",
          shellID: shellId,
          pid: tracked.pid,
          outputPath: logFile,
          exit: 0
        }
      }
    }

    return yield* Effect.callback<{ readonly text: string; readonly metadata: Record<string, unknown> }, Error>(
      (resume) => {
        const child = spawn(invocation.shell, shellArgs, {
          cwd: invocation.cwd,
          env: childEnv,
          stdio: ["ignore", "pipe", "pipe"]
        })
        let out = ""
        let timedOut = false
        let settled = false
        const timer = setTimeout(() => {
          timedOut = true
          try {
            child.kill("SIGKILL")
          } catch {
            // Ignore
          }
        }, timeoutMs)
        const onAbort = () => {
          try {
            child.kill("SIGTERM")
          } catch {
            // Ignore
          }
        }
        env.signal?.addEventListener("abort", onAbort, { once: true })

        child.stdout?.on("data", (c: Buffer) => {
          out += c.toString("utf8")
        })
        child.stderr?.on("data", (c: Buffer) => {
          out += c.toString("utf8")
        })
        child.once("error", (err) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          env.signal?.removeEventListener("abort", onAbort)
          resume(Effect.fail(err))
        })
        child.once("close", (code) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          env.signal?.removeEventListener("abort", onAbort)
          const exitCode = typeof code === "number" ? code : 1
          const text =
            out.trim().length > 0
              ? out
              : timedOut
                ? `[Command timed out after ${timeoutMs}ms]`
                : `(exit ${exitCode})`
          resume(
            Effect.succeed({
              text,
              metadata: { exit: exitCode, timeout: timedOut }
            })
          )
        })
        return Effect.sync(() => {
          clearTimeout(timer)
          env.signal?.removeEventListener("abort", onAbort)
          try {
            child.kill("SIGTERM")
          } catch {
            // Ignore
          }
        })
      }
    )
  })
}

export function extractPatchTargetPaths(patchText: string): ReadonlyArray<string> {
  const paths: Array<string> = []
  for (const line of patchText.split("\n")) {
    const m = line.match(/^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$/)
    if (m?.[1]?.trim()) {
      paths.push(m[1].trim())
    }
  }
  return paths
}

export function applySimpleV4aPatch(cwd: string, patchText: string): string {
  const lines = patchText.replace(/\r\n/g, "\n").split("\n")
  const touched: Array<string> = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    const addMatch = line.match(/^\*\*\*\s+Add File:\s+(.+)$/)
    if (addMatch?.[1]) {
      const rel = addMatch[1].trim()
      const abs = path.isAbsolute(rel) ? rel : path.resolve(cwd, rel)
      i += 1
      const body: Array<string> = []
      while (i < lines.length && !lines[i]!.startsWith("*** ")) {
        const l = lines[i]!
        body.push(l.startsWith("+") ? l.slice(1) : l)
        i += 1
      }
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, body.join("\n"), "utf8")
      touched.push(`A ${rel}`)
      continue
    }
    const delMatch = line.match(/^\*\*\*\s+Delete File:\s+(.+)$/)
    if (delMatch?.[1]) {
      const rel = delMatch[1].trim()
      const abs = path.isAbsolute(rel) ? rel : path.resolve(cwd, rel)
      fs.rmSync(abs, { force: true })
      touched.push(`D ${rel}`)
      i += 1
      continue
    }
    const updMatch = line.match(/^\*\*\*\s+Update File:\s+(.+)$/)
    if (updMatch?.[1]) {
      const rel = updMatch[1].trim()
      const abs = path.isAbsolute(rel) ? rel : path.resolve(cwd, rel)
      let content = fs.readFileSync(abs, "utf8").replace(/\r\n/g, "\n")
      i += 1
      while (i < lines.length && !lines[i]!.startsWith("*** ")) {
        if (lines[i]!.startsWith("@@")) {
          i += 1
          const oldLines: Array<string> = []
          const newLines: Array<string> = []
          while (i < lines.length && !lines[i]!.startsWith("@@") && !lines[i]!.startsWith("*** ")) {
            const hl = lines[i]!
            if (hl.startsWith("-")) {
              oldLines.push(hl.slice(1))
            } else if (hl.startsWith("+")) {
              newLines.push(hl.slice(1))
            } else if (hl.startsWith(" ")) {
              oldLines.push(hl.slice(1))
              newLines.push(hl.slice(1))
            }
            i += 1
          }
          const needle = oldLines.join("\n")
          const replacement = newLines.join("\n")
          if (needle.length > 0 && content.includes(needle)) {
            content = content.replace(needle, replacement)
          }
          continue
        }
        i += 1
      }
      fs.writeFileSync(abs, content, "utf8")
      touched.push(`M ${rel}`)
      continue
    }
    i += 1
  }
  if (touched.length === 0) {
    throw new Error("No valid *** Add/Update/Delete File hunks found in patch.")
  }
  return `Applied patch:\n${touched.join("\n")}`
}
