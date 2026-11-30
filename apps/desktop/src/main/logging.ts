// Firm reason: 6 (Structured rotating desktop logger modeled on OpenCode packages/desktop/src/main/native/logging.ts).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export type DesktopLogLevel = "info" | "warn" | "error"

export interface DesktopLogEntry {
  readonly at: string
  readonly level: DesktopLogLevel
  readonly scope: string
  readonly message: string
}

const MAX_MEMORY_ENTRIES = 200
const MAX_LOG_FILE_BYTES = 2 * 1024 * 1024

function defaultLogFilePath(): string {
  const xdg = process.env["XDG_CONFIG_HOME"]?.trim() ?? ""
  const base = xdg.length > 0 ? path.join(xdg, "openagents") : path.join(os.homedir(), ".config", "openagents")
  return path.join(base, "logs", "desktop.log")
}

export class DesktopLogger {
  private readonly filePath: string
  private readonly entries: Array<DesktopLogEntry> = []

  constructor(filePath: string = defaultLogFilePath()) {
    this.filePath = filePath
  }

  getLogFilePath(): string {
    return this.filePath
  }

  getRecentEntries(): ReadonlyArray<DesktopLogEntry> {
    return [...this.entries]
  }

  log(level: DesktopLogLevel, scope: string, message: string): void {
    const entry: DesktopLogEntry = {
      at: new Date().toISOString(),
      level,
      scope,
      message: message.replace(/\r?\n/g, " ").slice(0, 600)
    }
    this.entries.push(entry)
    if (this.entries.length > MAX_MEMORY_ENTRIES) {
      this.entries.shift()
    }
    if (this.filePath === ":memory:") return
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
      try {
        const stat = fs.statSync(this.filePath)
        if (stat.size >= MAX_LOG_FILE_BYTES) {
          const rotated = `${this.filePath}.1`
          try {
            fs.unlinkSync(rotated)
          } catch {
            // ignore missing old rotation
          }
          fs.renameSync(this.filePath, rotated)
        }
      } catch {
        // file does not exist yet
      }
      fs.appendFileSync(
        this.filePath,
        `${entry.at} [${entry.level.toUpperCase()}] [${entry.scope}] ${entry.message}\n`,
        "utf8"
      )
    } catch {
      // ignore disk write errors during shutdown
    }
  }

  info(scope: string, message: string): void {
    this.log("info", scope, message)
  }

  warn(scope: string, message: string): void {
    this.log("warn", scope, message)
  }

  error(scope: string, message: string): void {
    this.log("error", scope, message)
  }
}

let sharedLogger: DesktopLogger | null = null

export function getDesktopLogger(): DesktopLogger {
  if (!sharedLogger) {
    sharedLogger = new DesktopLogger()
  }
  return sharedLogger
}
