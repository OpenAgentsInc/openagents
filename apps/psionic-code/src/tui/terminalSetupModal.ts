/**
 * Layer 7 — Interactive `/terminal-setup` Configuration Wizard Modal (`R2-30`).
 *
 * Detects the active terminal environment (`Ghostty`, `iTerm2`, `WezTerm`, `Kitty`,
 * `VS Code`, `Alacritty`, `Apple Terminal`, `tmux`) and provides safe, idempotent
 * `Shift+Enter` newline, Kitty keyboard protocol, mouse/scroll, and truecolor setup
 * recipes with dry-run preview, timestamped backup creation, and safe config-file
 * patching (never blindly clobbering user configuration).
 *
 * Built on `modalPrimitives.ts` (`ModalOverlayDescriptor`) and `theme.ts`.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import { PSIONIC_GLYPHS } from "./layout.ts"
import {
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor
} from "./modalPrimitives.ts"
import {
  copyToClipboardUnified,
  isTmuxEnvironment,
  resolveKeyboardProtocolConfig,
  supportsKittyKeyboardProtocol,
  supportsOsc8Hyperlinks
} from "./terminalProtocol.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export const SUPPORTED_TERMINAL_IDS = [
  "ghostty",
  "iterm2",
  "wezterm",
  "kitty",
  "vscode",
  "alacritty",
  "apple-terminal",
  "tmux"
] as const

export type KnownTerminalId = (typeof SUPPORTED_TERMINAL_IDS)[number]
export type TerminalId = KnownTerminalId | "unknown"

export type TerminalSetupCategory = "shift-enter" | "kitty-keyboard" | "mouse" | "truecolor"
export type TerminalRecipeFormat = "append-block" | "json-array-merge" | "manual-only"

export interface DetectedTerminalInfo {
  readonly id: TerminalId
  readonly displayName: string
  readonly insideTmux: boolean
  readonly outerTerminalId?: KnownTerminalId | undefined
  readonly outerDisplayName?: string | undefined
  readonly termProgram: string
  readonly term: string
  readonly colorterm: string
  readonly supportsTruecolor: boolean
  readonly supportsKittyKeyboard: boolean
  readonly supportsModifyOtherKeys: boolean
  readonly supportsOsc8: boolean
}

export interface TerminalSetupRecipe {
  readonly id: string
  readonly terminalId: KnownTerminalId
  readonly terminalName: string
  readonly category: TerminalSetupCategory
  readonly title: string
  readonly description: string
  readonly configPath?: string | undefined
  readonly format: TerminalRecipeFormat
  readonly marker: string
  readonly snippet: string
  /** For `json-array-merge` recipes (e.g. VS Code `keybindings.json`). */
  readonly jsonEntries?: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined
  readonly manualSteps?: ReadonlyArray<string> | undefined
}

export interface TerminalRecipePreview {
  readonly recipe: TerminalSetupRecipe
  readonly targetPath?: string | undefined
  readonly fileExists: boolean
  readonly alreadyConfigured: boolean
  readonly canAutoApply: boolean
  readonly statusMessage: string
  readonly diffPreview: string
  readonly error?: string | undefined
}

export interface TerminalRecipeApplyResult {
  readonly ok: boolean
  readonly applied: boolean
  readonly dryRun: boolean
  readonly alreadyConfigured: boolean
  readonly targetPath?: string | undefined
  readonly backupPath?: string | undefined
  readonly message: string
  readonly diffPreview: string
}

export const TERMINAL_DISPLAY_NAMES: Readonly<Record<TerminalId, string>> = {
  ghostty: "Ghostty",
  iterm2: "iTerm2",
  wezterm: "WezTerm",
  kitty: "Kitty",
  vscode: "VS Code",
  alacritty: "Alacritty",
  "apple-terminal": "Apple Terminal",
  tmux: "tmux",
  unknown: "Unknown Terminal"
}

function detectOuterTerminal(
  env: Readonly<Record<string, string | undefined>>
): KnownTerminalId | undefined {
  const tp = (env["TERM_PROGRAM"] ?? "").trim().toLowerCase()
  const lc = (env["LC_TERMINAL"] ?? "").trim().toLowerCase()
  const term = (env["TERM"] ?? "").trim().toLowerCase()

  if (env["GHOSTTY_RESOURCES_DIR"] || tp === "ghostty" || term === "xterm-ghostty") {
    return "ghostty"
  }
  if (
    env["ITERM_SESSION_ID"] ||
    tp === "iterm.app" ||
    tp === "iterm2" ||
    lc === "iterm2"
  ) {
    return "iterm2"
  }
  if (env["WEZTERM_EXECUTABLE"] || env["WEZTERM_PANE"] || tp === "wezterm") {
    return "wezterm"
  }
  if (env["KITTY_WINDOW_ID"] || tp === "kitty" || term === "xterm-kitty") {
    return "kitty"
  }
  if (
    tp === "vscode" ||
    Boolean(env["VSCODE_INJECTION"]) ||
    Boolean(env["VSCODE_GIT_IPC_HANDLE"])
  ) {
    return "vscode"
  }
  if (env["ALACRITTY_SOCKET"] || env["ALACRITTY_LOG"] || tp === "alacritty" || term === "alacritty") {
    return "alacritty"
  }
  if (tp === "apple_terminal") {
    return "apple-terminal"
  }
  return undefined
}

/**
 * Detect the active terminal emulator (and outer terminal if running inside `tmux`)
 * along with its keyboard, truecolor, and OSC 8 hyperlink capabilities.
 */
export function detectTerminalEnvironment(
  env: Readonly<Record<string, string | undefined>> = process.env
): DetectedTerminalInfo {
  const insideTmux = isTmuxEnvironment(env)
  const outer = detectOuterTerminal(env)
  const id: TerminalId = insideTmux ? "tmux" : (outer ?? "unknown")
  const termProgram = (env["TERM_PROGRAM"] ?? "").trim()
  const term = (env["TERM"] ?? "").trim()
  const colorterm = (env["COLORTERM"] ?? "").trim()
  const colorLower = colorterm.toLowerCase()
  const supportsTruecolor =
    colorLower === "truecolor" ||
    colorLower === "24bit" ||
    id === "ghostty" ||
    id === "iterm2" ||
    id === "wezterm" ||
    id === "kitty" ||
    id === "vscode" ||
    id === "alacritty"

  const kbConfig = resolveKeyboardProtocolConfig(env)
  const supportsKitty = supportsKittyKeyboardProtocol(env)
  const supportsOsc8 = supportsOsc8Hyperlinks(env)

  return {
    id,
    displayName: TERMINAL_DISPLAY_NAMES[id],
    insideTmux,
    ...(insideTmux && outer ? { outerTerminalId: outer, outerDisplayName: TERMINAL_DISPLAY_NAMES[outer] } : {}),
    termProgram,
    term,
    colorterm,
    supportsTruecolor,
    supportsKittyKeyboard: supportsKitty,
    supportsModifyOtherKeys: kbConfig.useModifyOtherKeys,
    supportsOsc8
  }
}

function resolveVscodeKeybindingsPath(homeDir: string, platform: NodeJS.Platform): string {
  if (platform === "darwin") {
    return path.join(homeDir, "Library", "Application Support", "Code", "User", "keybindings.json")
  }
  if (platform === "win32") {
    return path.join(homeDir, "AppData", "Roaming", "Code", "User", "keybindings.json")
  }
  return path.join(homeDir, ".config", "Code", "User", "keybindings.json")
}

function resolveGhosttyConfigPath(homeDir: string, platform: NodeJS.Platform): string {
  const xdg = path.join(homeDir, ".config", "ghostty", "config")
  if (platform === "darwin") {
    const macPath = path.join(
      homeDir,
      "Library",
      "Application Support",
      "com.mitchellh.ghostty",
      "config"
    )
    if (fs.existsSync(macPath) && !fs.existsSync(xdg)) {
      return macPath
    }
  }
  return xdg
}

/**
 * Return the safe configuration recipes for a given terminal emulator.
 */
export function getTerminalSetupRecipes(
  terminalId: KnownTerminalId,
  options: {
    readonly homeDir?: string | undefined
    readonly platform?: NodeJS.Platform | undefined
  } = {}
): ReadonlyArray<TerminalSetupRecipe> {
  const homeDir = options.homeDir ?? os.homedir()
  const platform = options.platform ?? process.platform

  switch (terminalId) {
    case "ghostty": {
      const cfg = resolveGhosttyConfigPath(homeDir, platform)
      return [
        {
          id: "ghostty-shift-enter",
          terminalId: "ghostty",
          terminalName: "Ghostty",
          category: "shift-enter",
          title: "Shift+Enter multiline newline",
          description: "Send newline (LF) on Shift+Enter so multi-line prompts work reliably.",
          configPath: cfg,
          format: "append-block",
          marker: "# psionic-code: ghostty-shift-enter",
          snippet: [
            "# psionic-code: ghostty-shift-enter",
            "keybind = shift+enter=text:\\n"
          ].join("\n")
        },
        {
          id: "ghostty-kitty-truecolor",
          terminalId: "ghostty",
          terminalName: "Ghostty",
          category: "kitty-keyboard",
          title: "Verify Ghostty Kitty CSI u + truecolor defaults",
          description: "Ghostty enables Kitty keyboard protocol, mouse reporting, OSC 8, and 24-bit color natively.",
          format: "manual-only",
          marker: "ghostty-native",
          snippet: "Ghostty supports Kitty CSI u, OSC 8, OSC 9;4, mouse, and truecolor out of the box.",
          manualSteps: [
            "No extra Ghostty config needed for Kitty CSI u, mouse, or truecolor.",
            "Keep `TERM=xterm-ghostty` (do not override to `xterm` in shell rc)."
          ]
        }
      ]
    }

    case "kitty": {
      const cfg = path.join(homeDir, ".config", "kitty", "kitty.conf")
      return [
        {
          id: "kitty-shift-enter",
          terminalId: "kitty",
          terminalName: "Kitty",
          category: "shift-enter",
          title: "Shift+Enter multiline newline",
          description: "Map Shift+Enter to CSI 13;2u / LF cleanly when Kitty keyboard enhancement is active.",
          configPath: cfg,
          format: "append-block",
          marker: "# psionic-code: kitty-shift-enter",
          snippet: [
            "# psionic-code: kitty-shift-enter",
            "map shift+enter send_text all \\x1b[13;2u"
          ].join("\n")
        },
        {
          id: "kitty-mouse-truecolor",
          terminalId: "kitty",
          terminalName: "Kitty",
          category: "mouse",
          title: "Enable OSC 52 clipboard & scrollback tuning",
          description: "Allow OSC 52 clipboard write so copy-on-select works locally and over SSH.",
          configPath: cfg,
          format: "append-block",
          marker: "# psionic-code: kitty-clipboard",
          snippet: [
            "# psionic-code: kitty-clipboard",
            "clipboard_control write-clipboard write-primary no-append"
          ].join("\n")
        }
      ]
    }

    case "wezterm": {
      const cfg = path.join(homeDir, ".wezterm.lua")
      return [
        {
          id: "wezterm-shift-enter",
          terminalId: "wezterm",
          terminalName: "WezTerm",
          category: "shift-enter",
          title: "Shift+Enter & Kitty CSI u snippet (~/.wezterm.lua)",
          description: "Enable `enable_kitty_keyboard = true` and Shift+Enter key mapping in WezTerm Lua config.",
          configPath: cfg,
          format: "manual-only",
          marker: "-- psionic-code: wezterm-shift-enter",
          snippet: [
            "-- psionic-code: wezterm-shift-enter",
            "config.enable_kitty_keyboard = true",
            "config.keys = config.keys or {}",
            'table.insert(config.keys, { key = "Enter", mods = "SHIFT", action = wezterm.action.SendString("\\x1b[13;2u") })'
          ].join("\n"),
          manualSteps: [
            `Open ${cfg} and place the snippet above right before \`return config\`.`,
            "Reload WezTerm config (Cmd+R / Ctrl+Shift+R)."
          ]
        }
      ]
    }

    case "alacritty": {
      const cfg = path.join(homeDir, ".config", "alacritty", "alacritty.toml")
      return [
        {
          id: "alacritty-shift-enter",
          terminalId: "alacritty",
          terminalName: "Alacritty",
          category: "shift-enter",
          title: "Shift+Enter CSI-u binding (alacritty.toml)",
          description: "Add Shift+Enter keyboard binding emitting CSI 13;2u in Alacritty TOML config.",
          configPath: cfg,
          format: "append-block",
          marker: "# psionic-code: alacritty-shift-enter",
          snippet: [
            "# psionic-code: alacritty-shift-enter",
            "[[keyboard.bindings]]",
            'key = "Return"',
            'mods = "Shift"',
            'chars = "\\u001b[13;2u"'
          ].join("\n")
        },
        {
          id: "alacritty-truecolor",
          terminalId: "alacritty",
          terminalName: "Alacritty",
          category: "truecolor",
          title: "Ensure 24-bit truecolor env",
          description: "Advertise COLORTERM=truecolor for Psionic Dark palette fidelity.",
          configPath: cfg,
          format: "append-block",
          marker: "# psionic-code: alacritty-truecolor",
          snippet: [
            "# psionic-code: alacritty-truecolor",
            "[env]",
            'COLORTERM = "truecolor"'
          ].join("\n")
        }
      ]
    }

    case "vscode": {
      const cfg = resolveVscodeKeybindingsPath(homeDir, platform)
      const entry = {
        key: "shift+enter",
        command: "workbench.action.terminal.sendSequence",
        args: { text: "\u001b[13;2u" },
        when: "terminalFocus"
      }
      return [
        {
          id: "vscode-shift-enter",
          terminalId: "vscode",
          terminalName: "VS Code",
          category: "shift-enter",
          title: "Shift+Enter integrated terminal keybinding",
          description: "Safely append a `terminalFocus` Shift+Enter binding to VS Code `keybindings.json`.",
          configPath: cfg,
          format: "json-array-merge",
          marker: "workbench.action.terminal.sendSequence",
          jsonEntries: [entry],
          snippet: JSON.stringify(entry, null, 2)
        }
      ]
    }

    case "iterm2": {
      return [
        {
          id: "iterm2-shift-enter",
          terminalId: "iterm2",
          terminalName: "iTerm2",
          category: "shift-enter",
          title: "iTerm2 Shift+Enter & CSI u profile recipe",
          description: "Configure iTerm2 Keys profile to send CSI 13;2u on Shift+Enter and enable CSI u reporting.",
          format: "manual-only",
          marker: "iterm2-shift-enter",
          snippet: [
            "Profile -> Keys -> General: Enable 'Report modifiers using CSI u'",
            "Profile -> Keys -> Key Bindings -> '+':",
            "  Shortcut: Shift+Return  |  Action: Send Escape Sequence  |  Esc+: [13;2u"
          ].join("\n"),
          manualSteps: [
            "Open iTerm2 Settings -> Profiles -> Keys -> Key Bindings.",
            "Click '+' -> press Shift+Return -> Action: 'Send Escape Sequence' -> enter `[13;2u`.",
            "Optional: Enable 'Applications in terminal may access clipboard' under Selection for OSC 52."
          ]
        },
        {
          id: "iterm2-option-meta",
          terminalId: "iterm2",
          terminalName: "iTerm2",
          category: "kitty-keyboard",
          title: "Left Option key as Esc+ (Meta)",
          description: "Allows Option+Enter prompt queueing and Alt+B/Alt+F readline word motion.",
          format: "manual-only",
          marker: "iterm2-option-esc",
          snippet: "Profile -> Keys -> General -> Left Option Key: Esc+",
          manualSteps: [
            "Open iTerm2 Settings -> Profiles -> Keys -> General.",
            "Set Left Option Key to 'Esc+'."
          ]
        }
      ]
    }

    case "apple-terminal": {
      return [
        {
          id: "apple-terminal-option-meta",
          terminalId: "apple-terminal",
          terminalName: "Apple Terminal",
          category: "shift-enter",
          title: "Apple Terminal Option-as-Meta & backslash newline",
          description: "Apple Terminal does not support Kitty CSI u or truecolor; enable 'Use Option as Meta Key' for Option+Enter queueing and use `\\`+Enter for newlines.",
          format: "manual-only",
          marker: "apple-terminal-option-meta",
          snippet: [
            "Terminal -> Settings -> Profiles -> Keyboard: check 'Use Option as Meta Key'",
            "Multiline tips in Apple Terminal: Ctrl+J or trailing `\\` + Enter (Option+Enter queues mid-turn)"
          ].join("\n"),
          manualSteps: [
            "Open Terminal -> Settings -> Profiles -> Keyboard.",
            "Enable 'Use Option as Meta Key' so Option+Enter queues prompts after the active turn.",
            "Type `\\` followed by Enter, or press Ctrl+J for newlines.",
            "Note: For 24-bit Psionic Dark colors & OSC 8 hyperlinks, Ghostty, iTerm2, Kitty, or WezTerm are recommended."
          ]
        }
      ]
    }

    case "tmux": {
      const cfg = path.join(homeDir, ".tmux.conf")
      return [
        {
          id: "tmux-extended-keys",
          terminalId: "tmux",
          terminalName: "tmux",
          category: "kitty-keyboard",
          title: "tmux extended-keys (Shift+Enter / CSI u passthrough)",
          description: "Enable tmux 3.2+ `extended-keys` and `allow-passthrough` for Shift+Enter, OSC 52, and OSC 8.",
          configPath: cfg,
          format: "append-block",
          marker: "# psionic-code: tmux-extended-keys",
          snippet: [
            "# psionic-code: tmux-extended-keys",
            "set -s extended-keys on",
            "set -as terminal-features 'xterm*:extkeys'",
            "set -g allow-passthrough on"
          ].join("\n")
        },
        {
          id: "tmux-mouse-truecolor",
          terminalId: "tmux",
          terminalName: "tmux",
          category: "truecolor",
          title: "tmux mouse scrolling & 24-bit truecolor",
          description: "Enable wheel scrolling, clipboard integration, and RGB truecolor overrides in ~/.tmux.conf.",
          configPath: cfg,
          format: "append-block",
          marker: "# psionic-code: tmux-mouse-truecolor",
          snippet: [
            "# psionic-code: tmux-mouse-truecolor",
            "set -g mouse on",
            "set -g set-clipboard on",
            'set -ag terminal-overrides ",xterm-256color:RGB,xterm-ghostty:RGB,xterm-kitty:RGB"'
          ].join("\n")
        }
      ]
    }
  }
}

/**
 * Strip simple JSONC `//` line comments and trailing commas so VS Code `keybindings.json`
 * can be parsed safely without corrupting valid user JSONC files.
 */
function parseJsonArraySafe(raw: string): {
  readonly ok: boolean
  readonly entries?: Array<Record<string, unknown>> | undefined
  readonly error?: string | undefined
} {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: true, entries: [] }
  }
  // Remove full-line // comments only (conservative, avoids touching URLs in strings)
  const stripped = trimmed
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n")
    .replace(/,\s*([}\]])/g, "$1")
  try {
    const parsed = JSON.parse(stripped)
    if (!Array.isArray(parsed)) {
      return { ok: false, error: "Expected a JSON array in keybindings.json; refusing to overwrite." }
    }
    return { ok: true, entries: parsed as Array<Record<string, unknown>> }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      error: `Existing JSON file could not be parsed cleanly (${msg}); refusing to overwrite user config.`
    }
  }
}

function hasJsonEntryMatch(
  existing: ReadonlyArray<Record<string, unknown>>,
  candidate: Readonly<Record<string, unknown>>
): boolean {
  const key = String(candidate["key"] ?? "").toLowerCase()
  const cmd = String(candidate["command"] ?? "")
  const when = String(candidate["when"] ?? "")
  return existing.some(
    (item) =>
      String(item["key"] ?? "").toLowerCase() === key &&
      String(item["command"] ?? "") === cmd &&
      String(item["when"] ?? "") === when
  )
}

/**
 * Preview (dry-run) applying a terminal setup recipe without modifying any file on disk.
 */
export function previewTerminalRecipe(recipe: TerminalSetupRecipe): TerminalRecipePreview {
  if (recipe.format === "manual-only" || !recipe.configPath) {
    return {
      recipe,
      targetPath: recipe.configPath,
      fileExists: recipe.configPath ? fs.existsSync(recipe.configPath) : false,
      alreadyConfigured: false,
      canAutoApply: false,
      statusMessage: "Manual setup recipe (copy snippet or follow steps below).",
      diffPreview: recipe.snippet
    }
  }

  const targetPath = recipe.configPath
  const fileExists = fs.existsSync(targetPath)
  const existingContent = fileExists ? fs.readFileSync(targetPath, "utf8") : ""

  if (recipe.format === "json-array-merge") {
    const entries = recipe.jsonEntries ?? []
    const parsed = parseJsonArraySafe(existingContent)
    if (!parsed.ok || !parsed.entries) {
      return {
        recipe,
        targetPath,
        fileExists,
        alreadyConfigured: false,
        canAutoApply: false,
        statusMessage: parsed.error ?? "Cannot safely parse JSON file.",
        diffPreview: recipe.snippet,
        error: parsed.error
      }
    }
    const missing = entries.filter((e) => !hasJsonEntryMatch(parsed.entries!, e))
    if (missing.length === 0) {
      return {
        recipe,
        targetPath,
        fileExists,
        alreadyConfigured: true,
        canAutoApply: false,
        statusMessage: `Already configured in ${targetPath}.`,
        diffPreview: `= Already present in ${targetPath}`
      }
    }
    const diffLines = missing
      .flatMap((entry) => JSON.stringify(entry, null, 2).split("\n"))
      .map((line) => `+ ${line}`)
    return {
      recipe,
      targetPath,
      fileExists,
      alreadyConfigured: false,
      canAutoApply: true,
      statusMessage: fileExists
        ? `Dry-run: will back up and merge ${missing.length} entry into ${targetPath}`
        : `Dry-run: will create ${targetPath} with ${missing.length} keybinding entry`,
      diffPreview: [`--- ${targetPath}`, `+++ ${targetPath} (proposed)`, ...diffLines].join("\n")
    }
  }

  // format === "append-block"
  if (existingContent.includes(recipe.marker)) {
    return {
      recipe,
      targetPath,
      fileExists,
      alreadyConfigured: true,
      canAutoApply: false,
      statusMessage: `Already configured (${recipe.marker} present in ${targetPath}).`,
      diffPreview: `= Already present in ${targetPath}`
    }
  }

  const addedLines = recipe.snippet.split("\n").map((line) => `+ ${line}`)
  return {
    recipe,
    targetPath,
    fileExists,
    alreadyConfigured: false,
    canAutoApply: true,
    statusMessage: fileExists
      ? `Dry-run: will back up and append ${addedLines.length} lines to ${targetPath}`
      : `Dry-run: will create ${targetPath} with ${addedLines.length} lines`,
    diffPreview: [`--- ${targetPath}`, `+++ ${targetPath} (proposed)`, ...addedLines].join("\n")
  }
}

/**
 * Safely apply (or dry-run) a terminal setup recipe.
 * - Default `dryRun: true` (never mutates files unless caller explicitly sets `dryRun: false`).
 * - Idempotent: refuses to duplicate snippets if already configured.
 * - Creates a timestamped backup `<target>.psionic-bak.<ts>` before modifying any existing file.
 * - Refuses to overwrite invalid JSON/JSONC files.
 */
export function applyTerminalRecipe(
  recipe: TerminalSetupRecipe,
  options: {
    readonly dryRun?: boolean | undefined
    readonly now?: (() => Date) | undefined
  } = {}
): TerminalRecipeApplyResult {
  const dryRun = options.dryRun ?? true
  const preview = previewTerminalRecipe(recipe)

  if (preview.error) {
    return {
      ok: false,
      applied: false,
      dryRun,
      alreadyConfigured: false,
      targetPath: preview.targetPath,
      message: preview.error,
      diffPreview: preview.diffPreview
    }
  }

  if (preview.alreadyConfigured) {
    return {
      ok: true,
      applied: false,
      dryRun,
      alreadyConfigured: true,
      targetPath: preview.targetPath,
      message: preview.statusMessage,
      diffPreview: preview.diffPreview
    }
  }

  if (!preview.canAutoApply || !preview.targetPath) {
    return {
      ok: true,
      applied: false,
      dryRun,
      alreadyConfigured: false,
      targetPath: preview.targetPath,
      message: preview.statusMessage,
      diffPreview: preview.diffPreview
    }
  }

  if (dryRun) {
    return {
      ok: true,
      applied: false,
      dryRun: true,
      alreadyConfigured: false,
      targetPath: preview.targetPath,
      message: preview.statusMessage,
      diffPreview: preview.diffPreview
    }
  }

  const targetPath = preview.targetPath
  fs.mkdirSync(path.dirname(targetPath), { recursive: true })

  let backupPath: string | undefined
  const existingContent = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, "utf8") : undefined
  if (existingContent !== undefined) {
    const stamp = (options.now ?? (() => new Date()))()
      .toISOString()
      .replace(/[:.]/g, "-")
    backupPath = `${targetPath}.psionic-bak.${stamp}`
    fs.writeFileSync(backupPath, existingContent, "utf8")
  }

  let nextContent: string
  if (recipe.format === "json-array-merge") {
    const parsed = parseJsonArraySafe(existingContent ?? "")
    if (!parsed.ok || !parsed.entries) {
      return {
        ok: false,
        applied: false,
        dryRun: false,
        alreadyConfigured: false,
        targetPath,
        backupPath,
        message: parsed.error ?? "Failed to parse JSON.",
        diffPreview: preview.diffPreview
      }
    }
    const merged = [
      ...parsed.entries,
      ...(recipe.jsonEntries ?? []).filter((e) => !hasJsonEntryMatch(parsed.entries!, e))
    ]
    nextContent = `${JSON.stringify(merged, null, 2)}\n`
  } else {
    const prefix =
      existingContent && existingContent.length > 0
        ? existingContent.endsWith("\n")
          ? `${existingContent}\n`
          : `${existingContent}\n\n`
        : ""
    nextContent = `${prefix}${recipe.snippet}\n`
  }

  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, nextContent, "utf8")
  fs.renameSync(tmpPath, targetPath)

  return {
    ok: true,
    applied: true,
    dryRun: false,
    alreadyConfigured: false,
    targetPath,
    ...(backupPath ? { backupPath } : {}),
    message: backupPath
      ? `Applied '${recipe.title}' to ${targetPath} (backup: ${path.basename(backupPath)}).`
      : `Applied '${recipe.title}' to ${targetPath}.`,
    diffPreview: preview.diffPreview
  }
}

// --- Interactive `/terminal-setup` Modal Controller & OpenTUI View ---

export interface TerminalSetupModalResult {
  readonly action: "close"
  readonly appliedRecipeIds: ReadonlyArray<string>
}

export interface TerminalSetupModalState {
  readonly detected: DetectedTerminalInfo
  readonly selectedTerminalId: KnownTerminalId
  readonly recipes: ReadonlyArray<TerminalSetupRecipe>
  readonly selectedRecipeIndex: number
  readonly preview: TerminalRecipePreview | undefined
  readonly confirmingApply: boolean
  readonly appliedRecipeIds: ReadonlyArray<string>
  readonly notice?: string | undefined
}

export interface CreateTerminalSetupModalOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly homeDir?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly initialTerminalId?: KnownTerminalId | undefined
  readonly copyText?: ((text: string) => boolean) | undefined
  readonly onChange?: (() => void) | undefined
  readonly onClose?: ((result: TerminalSetupModalResult) => void) | undefined
}

const TERMINAL_SETUP_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "←→/t", label: "terminal" },
  { key: "↑↓/jk", label: "recipe" },
  { key: "a", label: "apply (safe)", emphasized: true },
  { key: "c", label: "copy snippet" },
  { key: "Esc/q", label: "close" }
]

export function createTerminalSetupModalState(
  options: CreateTerminalSetupModalOptions = {}
): TerminalSetupModalState {
  const detected = detectTerminalEnvironment(options.env)
  const selectedTerminalId: KnownTerminalId =
    options.initialTerminalId ??
    (detected.id !== "unknown" ? detected.id : "ghostty")
  const recipes = getTerminalSetupRecipes(selectedTerminalId, {
    homeDir: options.homeDir,
    platform: options.platform
  })
  const firstRecipe = recipes[0]
  return {
    detected,
    selectedTerminalId,
    recipes,
    selectedRecipeIndex: 0,
    preview: firstRecipe ? previewTerminalRecipe(firstRecipe) : undefined,
    confirmingApply: false,
    appliedRecipeIds: [],
    notice: undefined
  }
}

export class TerminalSetupModalController {
  private state: TerminalSetupModalState
  private readonly homeDir?: string | undefined
  private readonly platform?: NodeJS.Platform | undefined
  private readonly copyTextImpl: (text: string) => boolean
  private readonly onChange?: (() => void) | undefined
  private readonly onClose?: ((result: TerminalSetupModalResult) => void) | undefined

  constructor(options: CreateTerminalSetupModalOptions = {}) {
    this.homeDir = options.homeDir
    this.platform = options.platform
    this.copyTextImpl = options.copyText ?? ((text) => copyToClipboardUnified(text).ok)
    this.onChange = options.onChange
    this.onClose = options.onClose
    this.state = createTerminalSetupModalState(options)
  }

  getState(): TerminalSetupModalState {
    return this.state
  }

  getSelectedRecipe(): TerminalSetupRecipe | undefined {
    return this.state.recipes[this.state.selectedRecipeIndex]
  }

  selectTerminal(terminalId: KnownTerminalId): void {
    const recipes = getTerminalSetupRecipes(terminalId, {
      homeDir: this.homeDir,
      platform: this.platform
    })
    const first = recipes[0]
    this.state = {
      ...this.state,
      selectedTerminalId: terminalId,
      recipes,
      selectedRecipeIndex: 0,
      preview: first ? previewTerminalRecipe(first) : undefined,
      confirmingApply: false,
      notice: undefined
    }
    this.onChange?.()
  }

  cycleTerminal(direction: 1 | -1): void {
    const idx = SUPPORTED_TERMINAL_IDS.indexOf(this.state.selectedTerminalId)
    const nextIdx =
      (idx + direction + SUPPORTED_TERMINAL_IDS.length) % SUPPORTED_TERMINAL_IDS.length
    this.selectTerminal(SUPPORTED_TERMINAL_IDS[nextIdx]!)
  }

  selectRecipe(index: number): void {
    if (this.state.recipes.length === 0) return
    const clamped = Math.max(0, Math.min(this.state.recipes.length - 1, index))
    const recipe = this.state.recipes[clamped]!
    this.state = {
      ...this.state,
      selectedRecipeIndex: clamped,
      preview: previewTerminalRecipe(recipe),
      confirmingApply: false,
      notice: undefined
    }
    this.onChange?.()
  }

  applySelected(dryRun: boolean): TerminalRecipeApplyResult | undefined {
    const recipe = this.getSelectedRecipe()
    if (!recipe) return undefined
    const outcome = applyTerminalRecipe(recipe, { dryRun })
    const appliedIds =
      outcome.applied && !this.state.appliedRecipeIds.includes(recipe.id)
        ? [...this.state.appliedRecipeIds, recipe.id]
        : this.state.appliedRecipeIds
    this.state = {
      ...this.state,
      preview: previewTerminalRecipe(recipe),
      confirmingApply: false,
      appliedRecipeIds: appliedIds,
      notice: outcome.message
    }
    this.onChange?.()
    return outcome
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<TerminalSetupModalResult> {
    const name = (key.name ?? "").toLowerCase()
    const seq = key.sequence ?? ""

    if (this.state.confirmingApply) {
      if (seq === "y" || name === "return" || name === "enter") {
        this.applySelected(false)
        return { handled: true, redraw: true }
      }
      if (seq === "n" || name === "escape") {
        this.state = {
          ...this.state,
          confirmingApply: false,
          notice: "Apply cancelled — no files modified."
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (name === "escape" || seq === "q" || (key.ctrl && name === "c")) {
      const result: TerminalSetupModalResult = {
        action: "close",
        appliedRecipeIds: this.state.appliedRecipeIds
      }
      this.onClose?.(result)
      return { handled: true, close: true, result }
    }

    if (name === "right" || seq === "t" || name === "tab") {
      this.cycleTerminal(key.shift ? -1 : 1)
      return { handled: true, redraw: true }
    }

    if (name === "left") {
      this.cycleTerminal(-1)
      return { handled: true, redraw: true }
    }

    if (name === "down" || seq === "j") {
      this.selectRecipe(this.state.selectedRecipeIndex + 1)
      return { handled: true, redraw: true }
    }

    if (name === "up" || seq === "k") {
      this.selectRecipe(this.state.selectedRecipeIndex - 1)
      return { handled: true, redraw: true }
    }

    if (seq === "p" || name === "return" || name === "enter") {
      this.applySelected(true)
      return { handled: true, redraw: true }
    }

    if (seq === "a") {
      const preview = this.state.preview
      if (!preview) return { handled: true, redraw: false }
      if (!preview.canAutoApply) {
        this.state = {
          ...this.state,
          notice: preview.statusMessage
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      this.state = {
        ...this.state,
        confirmingApply: true,
        notice: `Confirm write to ${preview.targetPath} (backup will be created)? Press y/Enter to apply or n/Esc to cancel.`
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (seq === "c") {
      const recipe = this.getSelectedRecipe()
      if (recipe) {
        const copied = this.copyTextImpl(recipe.snippet)
        this.state = {
          ...this.state,
          notice: copied
            ? `Copied '${recipe.title}' snippet to clipboard.`
            : "Clipboard unavailable — copy snippet manually from preview."
        }
        this.onChange?.()
      }
      return { handled: true, redraw: true }
    }

    return { handled: false }
  }

  toOverlayDescriptor(
    id = "terminal-setup-modal"
  ): ModalOverlayDescriptor<TerminalSetupModalState, TerminalSetupModalResult> {
    return {
      id,
      kind: "terminal-setup",
      title: "Terminal Setup Wizard",
      priority: "modal",
      dismissible: true,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => {
        if (result) this.onClose?.(result)
      }
    }
  }
}

export function mountTerminalSetupModal(
  renderer: CliRenderer,
  controller: TerminalSetupModalController,
  theme: PsionicThemeTokens
): { readonly root: BoxRenderable; readonly rerender: () => void } {
  const root = new BoxRenderable(renderer, {
    id: "psionic-terminal-setup-modal",
    flexDirection: "column",
    border: true,
    borderStyle: "rounded",
    borderColor: theme.border.promptActive,
    backgroundColor: theme.surface.ground,
    paddingLeft: 1,
    paddingRight: 1,
    paddingTop: 1,
    paddingBottom: 1,
    gap: 1
  })

  const rerender = (): void => {
    for (const child of [...root.getChildren()]) {
      root.remove(child)
    }

    const state = controller.getState()
    const { detected, preview } = state
    const outerSuffix = detected.outerDisplayName ? ` (outer: ${detected.outerDisplayName})` : ""

    root.add(
      new TextRenderable(renderer, {
        id: "tsetup-header",
        content: t`${bold(fg(theme.text.primary)(`${PSIONIC_GLYPHS.bullet} Terminal Setup Wizard`))}  ${fg(theme.text.secondary)(`Detected: ${detected.displayName}${outerSuffix}`)}`
      })
    )

    root.add(
      new TextRenderable(renderer, {
        id: "tsetup-caps",
        content: t`${fg(theme.text.muted)("Capabilities:")} ${fg(detected.supportsKittyKeyboard ? theme.feedback.success : theme.text.muted)(`Kitty CSI u: ${detected.supportsKittyKeyboard ? "yes" : "no"}`)} · ${fg(detected.supportsTruecolor ? theme.feedback.success : theme.feedback.warning)(`Truecolor: ${detected.supportsTruecolor ? "yes" : "no"}`)} · ${fg(detected.supportsOsc8 ? theme.feedback.success : theme.text.muted)(`OSC 8: ${detected.supportsOsc8 ? "yes" : "no"}`)}`
      })
    )

    root.add(
      new TextRenderable(renderer, {
        id: "tsetup-target",
        content: t`${fg(theme.text.muted)("Configuring:")} ${bold(fg(theme.text.accent)(TERMINAL_DISPLAY_NAMES[state.selectedTerminalId]))} ${fg(theme.text.subtle)(`(${SUPPORTED_TERMINAL_IDS.map((id) => (id === state.selectedTerminalId ? `[${id}]` : id)).join(" ")})`)}`
      })
    )

    state.recipes.forEach((recipe, idx) => {
      const selected = idx === state.selectedRecipeIndex
      const marker = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      const badge =
        recipe.format === "manual-only" ? "manual" : "safe auto-apply"
      root.add(
        new TextRenderable(renderer, {
          id: `tsetup-recipe-${idx}`,
          content: t`${fg(selected ? theme.text.accent : theme.text.primary)(`${marker}${recipe.title}`)} ${fg(theme.text.muted)(`[${recipe.category} · ${badge}]`)}`
        })
      )
    })

    if (preview) {
      root.add(
        new TextRenderable(renderer, {
          id: "tsetup-preview-status",
          content: t`${fg(preview.error ? theme.feedback.error : theme.feedback.info)(preview.statusMessage)}`
        })
      )
      root.add(
        new TextRenderable(renderer, {
          id: "tsetup-preview-diff",
          content: t`${fg(theme.syntax.code)(preview.diffPreview)}`
        })
      )
    }

    if (state.notice) {
      root.add(
        new TextRenderable(renderer, {
          id: "tsetup-notice",
          content: t`${fg(state.confirmingApply ? theme.feedback.warning : theme.feedback.success)(state.notice)}`
        })
      )
    }

    root.add(
      new TextRenderable(renderer, {
        id: "tsetup-hints",
        content: t`${fg(theme.text.muted)(formatModalActionHints(TERMINAL_SETUP_HINTS))}`
      })
    )
  }

  rerender()
  return { root, rerender }
}
