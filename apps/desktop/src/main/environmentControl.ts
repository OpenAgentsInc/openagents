// Firm reason: 6 (Electron main macOS/OS desktop environment control tools for Sarah voice assistant — uses Electron shell/clipboard/Notification and macOS open/osascript).
import { Notification, clipboard, shell } from "electron"
import { execFile } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

const execFileAsync = promisify(execFile)

export interface DesktopEnvToolContext {
  readonly cwd: string
  readonly openDesktopView?: (view: "chat" | "settings" | "work" | "inbox") => void
}

export interface DesktopEnvToolResult {
  readonly ok: boolean
  readonly summary: string
  readonly data?: Record<string, unknown>
  readonly error?: string
  readonly targetView?: "chat" | "settings" | "work" | "inbox" | null
}

export interface OpenAiToolDeclaration {
  readonly type: "function"
  readonly function: {
    readonly name: string
    readonly description: string
    readonly parameters: Record<string, unknown>
  }
}

export const SARAH_DESKTOP_ENV_TOOL_DECLARATIONS: ReadonlyArray<OpenAiToolDeclaration> = [
  {
    type: "function",
    function: {
      name: "get_environment_status",
      description: "Get active app, volume, appearance, time, workspace.",
      parameters: { type: "object", properties: {}, additionalProperties: false }
    }
  },
  {
    type: "function",
    function: {
      name: "open_application",
      description: "Launch or focus a macOS application.",
      parameters: {
        type: "object",
        properties: {
          appName: { type: "string" },
          targetPath: { type: "string" }
        },
        required: ["appName"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "open_url",
      description: "Open an http/https URL in browser.",
      parameters: {
        type: "object",
        properties: { url: { type: "string" } },
        required: ["url"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "control_volume",
      description: "Get, set, step, mute, or unmute volume.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["get", "set", "up", "down", "mute", "unmute"] },
          level: { type: "number" }
        },
        required: ["action"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "control_media",
      description: "Control Spotify or Apple Music playback.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["play_pause", "next", "previous"] }
        },
        required: ["action"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "clipboard_control",
      description: "Read or write macOS clipboard text.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["read", "write"] },
          text: { type: "string" }
        },
        required: ["action"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "send_notification",
      description: "Show a native macOS notification.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string" },
          body: { type: "string" }
        },
        required: ["title", "body"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "set_appearance",
      description: "Set macOS dark, light, or toggle appearance.",
      parameters: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["dark", "light", "toggle"] }
        },
        required: ["mode"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "reveal_path",
      description: "Reveal or open a path in Finder.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          openDirectly: { type: "boolean" }
        },
        required: ["path"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "open_desktop_view",
      description: "Switch OpenAgents Desktop view.",
      parameters: {
        type: "object",
        properties: {
          view: { type: "string", enum: ["chat", "settings", "work", "inbox"] }
        },
        required: ["view"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "run_local_command",
      description: "Run a quick non-destructive workspace shell command.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string" },
          cwd: { type: "string" }
        },
        required: ["command"]
      }
    }
  }
]

const BLOCKED_SHELL_PATTERNS: ReadonlyArray<RegExp> = [
  /\brm\s+-[a-z]*r[a-z]*f\b.*\s+\/(\s|$)/i,
  /\brm\s+-rf\s+~(\/|\s|$)/i,
  /\b(mkfs|diskutil\s+erase|dd\s+if=|shutdown|reboot|halt|poweroff)\b/i,
  /\bsudo\b/i,
  /:\(\)\s*\{\s*:\|:\s*&\s*\}\s*;/
]

function expandUserPath(rawPath: string, baseCwd: string): string {
  const trimmed = rawPath.trim()
  if (trimmed === "~") return os.homedir()
  if (trimmed.startsWith("~/")) return path.join(os.homedir(), trimmed.slice(2))
  if (path.isAbsolute(trimmed)) return trimmed
  return path.resolve(baseCwd, trimmed)
}

function sanitizeAppName(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9 ._-]/g, "").trim()
}

async function runOsaScript(script: string, timeoutMs = 5000): Promise<string> {
  if (process.platform !== "darwin") {
    throw new Error("AppleScript controls are only supported on macOS.")
  }
  const { stdout } = await execFileAsync("/usr/bin/osascript", ["-e", script], {
    timeout: timeoutMs,
    maxBuffer: 256 * 1024
  })
  return stdout.trim()
}

export async function getEnvironmentStatus(cwd: string): Promise<DesktopEnvToolResult> {
  const now = new Date()
  const base: Record<string, unknown> = {
    platform: process.platform,
    hostname: os.hostname(),
    cwd,
    localTime: now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }),
    localDate: now.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })
  }

  if (process.platform === "darwin") {
    try {
      const [frontmost, runningRaw, volRaw, darkRaw] = await Promise.all([
        runOsaScript(
          'tell application "System Events" to get name of first application process whose frontmost is true'
        ).catch(() => "unknown"),
        runOsaScript(
          'tell application "System Events" to get name of every application process whose background only is false'
        ).catch(() => ""),
        runOsaScript("get volume settings").catch(() => ""),
        runOsaScript('tell application "System Events" to get dark mode of appearance preferences').catch(
          () => "unknown"
        )
      ])
      const runningApps = runningRaw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 20)
      const volMatch = volRaw.match(/output volume:(\d+)/i)
      const mutedMatch = volRaw.match(/output muted:(true|false)/i)
      base["frontmostApp"] = frontmost
      base["runningApps"] = runningApps
      base["volumePercent"] = volMatch ? Number.parseInt(volMatch[1]!, 10) : null
      base["muted"] = mutedMatch ? mutedMatch[1]!.toLowerCase() === "true" : null
      base["darkMode"] = darkRaw === "true" ? true : darkRaw === "false" ? false : null
    } catch (err) {
      recordNonFatalError("desktop-env-status", err)
    }
  }

  return {
    ok: true,
    summary: `Frontmost: ${String(base["frontmostApp"] ?? "desktop")}, volume ${String(base["volumePercent"] ?? "?")}%`,
    data: base
  }
}

export async function executeDesktopEnvTool(
  name: string,
  args: Record<string, unknown>,
  ctx: DesktopEnvToolContext
): Promise<DesktopEnvToolResult> {
  try {
    switch (name) {
      case "get_environment_status":
        return await getEnvironmentStatus(ctx.cwd)

      case "open_application": {
        const appName = sanitizeAppName(String(args["appName"] ?? ""))
        if (!appName) return { ok: false, summary: "Missing app name", error: "appName is required" }
        const openArgs = ["-a", appName]
        const targetPathRaw = typeof args["targetPath"] === "string" ? args["targetPath"].trim() : ""
        if (targetPathRaw) {
          openArgs.push(expandUserPath(targetPathRaw, ctx.cwd))
        }
        if (process.platform === "darwin") {
          await execFileAsync("/usr/bin/open", openArgs, { timeout: 8000 })
        } else {
          return { ok: false, summary: `Cannot launch ${appName} on ${process.platform}`, error: "macOS only" }
        }
        return {
          ok: true,
          summary: targetPathRaw ? `Opened ${appName} with ${targetPathRaw}` : `Opened ${appName}`,
          data: { appName, targetPath: targetPathRaw || null }
        }
      }

      case "open_url": {
        const rawUrl = String(args["url"] ?? "").trim()
        let parsed: URL
        try {
          parsed = new URL(rawUrl.includes("://") ? rawUrl : `https://${rawUrl}`)
        } catch (err) {
          recordNonFatalError("desktop-env-open-url", err)
          return { ok: false, summary: "Invalid URL", error: `Invalid URL: ${rawUrl}` }
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return { ok: false, summary: "Blocked non-http URL", error: "Only http/https URLs are allowed." }
        }
        await shell.openExternal(parsed.toString())
        return {
          ok: true,
          summary: `Opened ${parsed.hostname}`,
          data: { url: parsed.toString() }
        }
      }

      case "control_volume": {
        const action = String(args["action"] ?? "get").toLowerCase()
        const currentRaw = await runOsaScript("get volume settings")
        const curVol = Number.parseInt(currentRaw.match(/output volume:(\d+)/i)?.[1] ?? "50", 10)
        const curMuted = currentRaw.match(/output muted:(true|false)/i)?.[1]?.toLowerCase() === "true"

        if (action === "get") {
          return {
            ok: true,
            summary: curMuted ? `Muted (level ${curVol}%)` : `Volume ${curVol}%`,
            data: { volumePercent: curVol, muted: curMuted }
          }
        }
        if (action === "mute") {
          await runOsaScript("set volume with output muted")
          return { ok: true, summary: "Muted system audio", data: { volumePercent: curVol, muted: true } }
        }
        if (action === "unmute") {
          await runOsaScript("set volume without output muted")
          return { ok: true, summary: `Unmuted (${curVol}%)`, data: { volumePercent: curVol, muted: false } }
        }
        const deltaOrLevel = typeof args["level"] === "number" && Number.isFinite(args["level"]) ? args["level"] : null
        let nextVol = curVol
        if (action === "set") {
          nextVol = Math.max(0, Math.min(100, Math.round(deltaOrLevel ?? 50)))
        } else if (action === "up") {
          nextVol = Math.min(100, curVol + Math.max(5, Math.min(40, Math.round(deltaOrLevel ?? 15))))
        } else if (action === "down") {
          nextVol = Math.max(0, curVol - Math.max(5, Math.min(40, Math.round(deltaOrLevel ?? 15))))
        }
        await runOsaScript(`set volume output volume ${nextVol} without output muted`)
        return {
          ok: true,
          summary: `Volume set to ${nextVol}%`,
          data: { volumePercent: nextVol, muted: false }
        }
      }

      case "control_media": {
        const action = String(args["action"] ?? "play_pause").toLowerCase()
        const runningRaw = await runOsaScript(
          'tell application "System Events" to get name of every application process'
        )
        const hasSpotify = /\bSpotify\b/.test(runningRaw)
        const hasMusic = /\bMusic\b/.test(runningRaw)
        const target = hasSpotify ? "Spotify" : hasMusic ? "Music" : null
        if (!target) {
          return { ok: false, summary: "No music app running", error: "Neither Spotify nor Apple Music is running." }
        }
        const cmd =
          action === "next" ? "next track" : action === "previous" ? "previous track" : "playpause"
        await runOsaScript(`tell application "${target}" to ${cmd}`)
        return { ok: true, summary: `${target}: ${action}`, data: { app: target, action } }
      }

      case "clipboard_control": {
        const action = String(args["action"] ?? "read").toLowerCase()
        if (action === "write") {
          const text = String(args["text"] ?? "")
          clipboard.writeText(text)
          return {
            ok: true,
            summary: `Copied ${text.length} chars to clipboard`,
            data: { length: text.length }
          }
        }
        const current = await Promise.resolve(clipboard.readText())
        const preview = current.length > 800 ? `${current.slice(0, 800)}…` : current
        return {
          ok: true,
          summary: current ? `Read ${current.length} chars from clipboard` : "Clipboard is empty",
          data: { text: preview, length: current.length }
        }
      }

      case "send_notification": {
        const title = String(args["title"] ?? "Sarah").slice(0, 100)
        const body = String(args["body"] ?? "").slice(0, 300)
        if (Notification.isSupported()) {
          new Notification({ title, body }).show()
        }
        return { ok: true, summary: `Notification sent: ${title}`, data: { title, body } }
      }

      case "set_appearance": {
        const mode = String(args["mode"] ?? "toggle").toLowerCase()
        const expr =
          mode === "dark"
            ? "true"
            : mode === "light"
              ? "false"
              : "not dark mode"
        const res = await runOsaScript(
          `tell application "System Events" to tell appearance preferences to set dark mode to ${expr}`
        )
        const current = await runOsaScript(
          'tell application "System Events" to get dark mode of appearance preferences'
        ).catch(() => res)
        const darkMode = current === "true"
        return {
          ok: true,
          summary: darkMode ? "Switched to Dark Mode" : "Switched to Light Mode",
          data: { darkMode }
        }
      }

      case "reveal_path": {
        const raw = String(args["path"] ?? "").trim()
        if (!raw) return { ok: false, summary: "Missing path", error: "path is required" }
        const resolved = expandUserPath(raw, ctx.cwd)
        let stat: Awaited<ReturnType<typeof fs.stat>>
        try {
          stat = await fs.stat(resolved)
        } catch (err) {
          recordNonFatalError("desktop-env-reveal-stat", err)
          return { ok: false, summary: `Path not found: ${raw}`, error: `Does not exist: ${resolved}` }
        }
        if (args["openDirectly"] === true || stat.isDirectory()) {
          const err = await shell.openPath(resolved)
          if (err) return { ok: false, summary: `Failed to open ${raw}`, error: err }
          return { ok: true, summary: `Opened ${path.basename(resolved)}`, data: { path: resolved } }
        }
        shell.showItemInFolder(resolved)
        return { ok: true, summary: `Revealed ${path.basename(resolved)} in Finder`, data: { path: resolved } }
      }

      case "open_desktop_view": {
        const rawView = String(args["view"] ?? "chat").toLowerCase()
        const view: "chat" | "settings" | "work" | "inbox" =
          rawView === "settings" || rawView === "work" || rawView === "inbox" ? rawView : "chat"
        ctx.openDesktopView?.(view)
        return {
          ok: true,
          summary: `Switched Desktop view to ${view}`,
          targetView: view,
          data: { view }
        }
      }

      case "run_local_command": {
        const command = String(args["command"] ?? "").trim()
        if (!command) return { ok: false, summary: "Missing command", error: "command is required" }
        for (const pat of BLOCKED_SHELL_PATTERNS) {
          if (pat.test(command)) {
            return {
              ok: false,
              summary: "Blocked potentially destructive command",
              error: `Refused unsafe command pattern: ${command}`
            }
          }
        }
        const targetCwd =
          typeof args["cwd"] === "string" && args["cwd"].trim()
            ? expandUserPath(args["cwd"], ctx.cwd)
            : ctx.cwd
        let effectiveCwd = ctx.cwd
        try {
          await fs.access(targetCwd)
          effectiveCwd = targetCwd
        } catch (err) {
          recordNonFatalError("desktop-env-cwd-access", err)
        }
        const { stdout, stderr } = await execFileAsync("/bin/sh", ["-lc", command], {
          cwd: effectiveCwd,
          timeout: 15_000,
          maxBuffer: 512 * 1024
        })
        const out = `${stdout}${stderr ? `\n${stderr}` : ""}`.trim()
        const clipped = out.length > 3500 ? `${out.slice(0, 3500)}\n…(truncated)` : out
        return {
          ok: true,
          summary: `Ran: ${command.slice(0, 48)}`,
          data: { command, cwd: targetCwd, output: clipped || "(no output)" }
        }
      }

      default:
        return { ok: false, summary: `Unknown tool: ${name}`, error: `Unknown desktop tool: ${name}` }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      summary: `${name} failed`,
      error: message
    }
  }
}
