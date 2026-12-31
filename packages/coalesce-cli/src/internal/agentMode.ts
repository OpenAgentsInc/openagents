/**
 * Coding-Agent Environment Auto-Detection & Single-Line JSON Receipt Mode.
 *
 * When invoked inside a coding agent (`AI_AGENT`, `CLAUDECODE`, `CODEX`, `OPENCODE`,
 * `ANTIGRAVITY_AGENT`) or with `--json` / `--agent`, the CLI:
 *   1. Skips all interactive TTY prompts (zero stdin blocking).
 *   2. Redirects detailed step/install/build logs into a dedicated file under `os.tmpdir()`.
 *   3. Emits strictly ONE single-line JSON receipt object to `stdout`.
 */
import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"

export const AGENT_ENV_VARS = [
  "AI_AGENT",
  "CLAUDECODE",
  "CODEX",
  "OPENCODE",
  "ANTIGRAVITY_AGENT"
] as const

export type AgentEnvVar = (typeof AGENT_ENV_VARS)[number]

// Matches standard CSI (`\x1b[...m`) and OSC (`\x1b]...\x07`) ANSI escape sequences.
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001B\\))/g

export function stripAnsi(input: string): string {
  return input.replace(ANSI_ESCAPE_RE, "")
}

export interface DetectAgentModeOptions {
  readonly argv?: ReadonlyArray<string> | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly stdinIsTTY?: boolean | undefined
  readonly stdoutIsTTY?: boolean | undefined
  readonly forceTtyEnvVar?: string | undefined
}

export interface AgentModeDetection {
  readonly agentMode: boolean
  readonly jsonOutput: boolean
  readonly interactiveTTY: boolean
  readonly reason: string
}

function isEnvTruthy(value: string | undefined): boolean {
  if (value === undefined) return false
  const normalized = value.trim().toLowerCase()
  return normalized.length > 0 && normalized !== "0" && normalized !== "false" && normalized !== "no"
}

export function detectAgentMode(options: DetectAgentModeOptions = {}): AgentModeDetection {
  const argv = options.argv ?? process.argv.slice(2)
  const env = options.env ?? process.env
  const stdinIsTTY = options.stdinIsTTY ?? Boolean(process.stdin.isTTY)
  const stdoutIsTTY = options.stdoutIsTTY ?? Boolean(process.stdout.isTTY)
  const forceTtyKey = options.forceTtyEnvVar ?? "EFFUSE_FORCE_TTY"

  if (argv.includes("--no-json") || argv.includes("--human")) {
    return {
      agentMode: false,
      jsonOutput: false,
      interactiveTTY: isEnvTruthy(env[forceTtyKey]) || (stdinIsTTY && stdoutIsTTY),
      reason: "explicit_human_flag"
    }
  }

  if (argv.includes("--json") || argv.includes("--agent")) {
    return {
      agentMode: true,
      jsonOutput: true,
      interactiveTTY: false,
      reason: argv.includes("--json") ? "flag:--json" : "flag:--agent"
    }
  }

  if (isEnvTruthy(env[forceTtyKey])) {
    return {
      agentMode: false,
      jsonOutput: false,
      interactiveTTY: true,
      reason: `env:${forceTtyKey}`
    }
  }

  for (const key of AGENT_ENV_VARS) {
    if (isEnvTruthy(env[key])) {
      return {
        agentMode: true,
        jsonOutput: true,
        interactiveTTY: false,
        reason: `env:${key}`
      }
    }
  }

  return {
    agentMode: false,
    jsonOutput: false,
    interactiveTTY: stdinIsTTY && stdoutIsTTY,
    reason: "human_default"
  }
}

export interface AgentJsonReceipt {
  readonly ok: boolean
  readonly command: string
  readonly path?: string | undefined
  readonly preset?: string | undefined
  readonly docsPath?: string | undefined
  readonly logPath: string
  readonly errorTail?: string | undefined
  readonly [key: string]: unknown
}

export interface CliWritableStream {
  write(chunk: string): boolean
}

export function formatSingleLineJson(value: unknown): string {
  return JSON.stringify(value)
}

export function emitAgentJson(
  receipt: AgentJsonReceipt,
  stdout: CliWritableStream = process.stdout
): AgentJsonReceipt {
  stdout.write(`${formatSingleLineJson(receipt)}\n`)
  return receipt
}

export interface CliSessionOptions {
  readonly command: string
  readonly cliName?: string | undefined
  readonly forceTtyEnvVar?: string | undefined
  readonly argv?: ReadonlyArray<string> | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly stdout?: CliWritableStream | undefined
  readonly stderr?: CliWritableStream | undefined
  readonly stdinIsTTY?: boolean | undefined
  readonly stdoutIsTTY?: boolean | undefined
  readonly logDir?: string | undefined
}

export interface CliSession {
  readonly cliName: string
  readonly command: string
  readonly detection: AgentModeDetection
  readonly agentMode: boolean
  readonly jsonOutput: boolean
  readonly interactiveTTY: boolean
  readonly logPath: string
  readonly stdout: CliWritableStream
  readonly stderr: CliWritableStream
  readonly log: (message: string) => void
  readonly logRaw: (chunk: string) => void
  readonly printHuman: (text: string) => void
  readonly emitSuccess: (fields?: Readonly<Record<string, unknown>>) => AgentJsonReceipt
  readonly emitError: (
    error: unknown,
    fields?: Readonly<Record<string, unknown>>
  ) => AgentJsonReceipt
  readonly readLogTail: (maxChars?: number) => string
}

function sanitizeSlug(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "")
  return cleaned.length > 0 ? cleaned.slice(0, 32) : fallback
}

export function createCliSession(options: CliSessionOptions): CliSession {
  const cliName = sanitizeSlug(options.cliName ?? "effuse", "effuse")
  const detection = detectAgentMode({
    argv: options.argv,
    env: options.env,
    stdinIsTTY: options.stdinIsTTY,
    stdoutIsTTY: options.stdoutIsTTY,
    forceTtyEnvVar: options.forceTtyEnvVar
  })
  const stdout = options.stdout ?? process.stdout
  const stderr = options.stderr ?? process.stderr
  const baseTmp = options.logDir ?? os.tmpdir()
  fs.mkdirSync(baseTmp, { recursive: true })

  const nonce = crypto.randomBytes(4).toString("hex")
  const logPath = path.join(
    baseTmp,
    `${cliName}-${sanitizeSlug(options.command, "cli")}-${Date.now()}-${nonce}.log`
  )
  fs.writeFileSync(
    logPath,
    `[${cliName}] command=${options.command} mode=${detection.reason} started=${new Date().toISOString()}\n`,
    "utf8"
  )

  const appendLog = (text: string): void => {
    try {
      const clean = stripAnsi(text)
      fs.appendFileSync(logPath, clean.endsWith("\n") ? clean : `${clean}\n`, "utf8")
    } catch {
      // Best-effort diagnostic log write
    }
  }

  const readLogTail = (maxChars = 2_000): string => {
    try {
      const content = stripAnsi(fs.readFileSync(logPath, "utf8")).trim()
      if (content.length <= maxChars) return content
      return content.slice(content.length - maxChars)
    } catch {
      return ""
    }
  }

  return {
    cliName,
    command: options.command,
    detection,
    agentMode: detection.agentMode,
    jsonOutput: detection.jsonOutput,
    interactiveTTY: detection.interactiveTTY,
    logPath,
    stdout,
    stderr,
    log: (message: string) => {
      appendLog(`[step] ${message}`)
      if (!detection.jsonOutput) {
        stdout.write(`${message}\n`)
      }
    },
    logRaw: (chunk: string) => {
      appendLog(chunk)
    },
    printHuman: (text: string) => {
      appendLog(text)
      if (!detection.jsonOutput) {
        stdout.write(text.endsWith("\n") ? text : `${text}\n`)
      }
    },
    emitSuccess: (fields = {}) => {
      const receipt: AgentJsonReceipt = {
        ok: true,
        command: options.command,
        ...fields,
        logPath
      }
      appendLog("[done] ok=true")
      if (detection.jsonOutput) {
        emitAgentJson(receipt, stdout)
      }
      return receipt
    },
    emitError: (error: unknown, fields = {}) => {
      const errMessage = stripAnsi(error instanceof Error ? error.message : String(error))
      appendLog(`[error] ${errMessage}`)
      if (error instanceof Error && error.stack) {
        appendLog(error.stack)
      }
      const tail = readLogTail(1_600)
      const errorTail = tail.length > 0 ? `${errMessage}\n${tail}`.slice(-2_000) : errMessage
      const receipt: AgentJsonReceipt = {
        ok: false,
        command: options.command,
        ...fields,
        logPath,
        errorTail
      }
      if (detection.jsonOutput) {
        emitAgentJson(receipt, stdout)
      } else {
        stderr.write(`${cliName} ${options.command} failed: ${errMessage}\nLog: ${logPath}\n`)
      }
      return receipt
    },
    readLogTail
  }
}
