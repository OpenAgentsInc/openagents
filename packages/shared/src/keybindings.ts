import { Schema } from "effect"

/**
 * Customizable keybindings schema, 35+ default bindable commands,
 * recursive-descent `when` context-key evaluator, modifier/chord matcher,
 * user override persistence, and `F6` / `Shift+F6` workspace landmark cycling.
 */

export const MAX_WHEN_EXPRESSION_DEPTH = 64
export const MAX_KEYBINDINGS_COUNT = 256

export const KEYBINDING_COMMANDS = [
  // Workspace Focus Cycling (F6 / Shift+F6)
  "workspace.focusNext",
  "workspace.focusPrevious",
  // Navigation & Global Layout
  "commandPalette.toggle",
  "sidebar.toggle",
  "rightPanel.toggle",
  "rightPanel.toggleMaximized",
  "rightPanel.closeTab",
  "rightPanel.nextTab",
  "rightPanel.previousTab",
  "view.reopenClosed",
  "navigation.projects",
  "navigation.teams",
  "navigation.environments",
  "navigation.settings",
  "navigation.keybindings",
  // Right Panel Surfaces & Terminal
  "terminal.toggle",
  "diff.toggle",
  "files.toggle",
  "preview.toggle",
  "pullRequest.toggle",
  "sideChat.open",
  // Thread Lifecycle & Hygiene
  "chat.new",
  "thread.fork",
  "thread.settle",
  "thread.snooze",
  "thread.archive",
  "thread.pin",
  "thread.rename",
  "thread.markUnread",
  "thread.undo",
  "thread.stop",
  "thread.previous",
  "thread.next",
  "thread.mruNext",
  "thread.mruPrevious",
  "thread.jump1",
  "thread.jump2",
  "thread.jump3",
  "thread.jump4",
  "thread.jump5",
  "thread.jump6",
  "thread.jump7",
  "thread.jump8",
  "thread.jump9",
  "thread.toggleSplitCompare",
  // Timeline & Display Modes
  "chat.find",
  "timeline.toggleMinimap",
  "view.toggleZenMode",
  "view.cycleActivityMode",
  // Composer, Voice & Theme
  "composer.focus",
  "composer.stash",
  "composer.toggleDispatchMode",
  "voice.toggleDictation",
  "voice.toggleLive",
  "theme.toggle"
] as const

export const KeybindingCommand = Schema.Literals(KEYBINDING_COMMANDS)
export type KeybindingCommand = typeof KeybindingCommand.Type

export const KeybindingCategory = Schema.Literals([
  "Focus",
  "Navigation",
  "Right Panel",
  "Threads",
  "Timeline",
  "Composer",
  "Voice",
  "Appearance"
])
export type KeybindingCategory = typeof KeybindingCategory.Type

export const KeybindingRule = Schema.Struct({
  key: Schema.String,
  command: KeybindingCommand,
  when: Schema.optional(Schema.String)
})
export type KeybindingRule = typeof KeybindingRule.Type

export const KeybindingsOverrideMap = Schema.Record(Schema.String, Schema.String)
export type KeybindingsOverrideMap = typeof KeybindingsOverrideMap.Type

export const KeybindingShortcut = Schema.Struct({
  key: Schema.String,
  metaKey: Schema.Boolean,
  ctrlKey: Schema.Boolean,
  shiftKey: Schema.Boolean,
  altKey: Schema.Boolean,
  modKey: Schema.Boolean
})
export type KeybindingShortcut = typeof KeybindingShortcut.Type

export type KeybindingWhenNode =
  | { readonly type: "identifier"; readonly name: string }
  | { readonly type: "not"; readonly node: KeybindingWhenNode }
  | { readonly type: "and"; readonly left: KeybindingWhenNode; readonly right: KeybindingWhenNode }
  | { readonly type: "or"; readonly left: KeybindingWhenNode; readonly right: KeybindingWhenNode }

export interface ResolvedKeybindingRule {
  readonly command: KeybindingCommand
  readonly rawKey: string
  readonly shortcut: KeybindingShortcut
  readonly when?: string | undefined
  readonly whenAst?: KeybindingWhenNode | undefined
}

export interface KeybindingCommandDescriptor {
  readonly command: KeybindingCommand
  readonly label: string
  readonly category: KeybindingCategory
  readonly defaultKey: string
  readonly defaultWhen?: string | undefined
  readonly description: string
}

export const DEFAULT_KEYBINDING_DESCRIPTORS: ReadonlyArray<KeybindingCommandDescriptor> = [
  // Focus
  {
    command: "workspace.focusNext",
    label: "Focus Next Workspace Area",
    category: "Focus",
    defaultKey: "f6",
    description: "Cycle keyboard focus across Sidebar, Timeline, Composer, and Right Panel."
  },
  {
    command: "workspace.focusPrevious",
    label: "Focus Previous Workspace Area",
    category: "Focus",
    defaultKey: "shift+f6",
    description: "Cycle keyboard focus backwards across visible workspace areas."
  },
  // Navigation
  {
    command: "commandPalette.toggle",
    label: "Toggle Command Palette",
    category: "Navigation",
    defaultKey: "mod+k",
    description: "Search threads, projects, pull requests, settings, and actions."
  },
  {
    command: "sidebar.toggle",
    label: "Toggle Sidebar",
    category: "Navigation",
    defaultKey: "mod+b",
    defaultWhen: "!terminalFocus",
    description: "Show or hide the conversations sidebar."
  },
  {
    command: "navigation.projects",
    label: "Open Projects",
    category: "Navigation",
    defaultKey: "mod+alt+1",
    description: "Jump to the Projects workspace list."
  },
  {
    command: "navigation.teams",
    label: "Open Teams",
    category: "Navigation",
    defaultKey: "mod+alt+2",
    description: "Jump to Teams & Members."
  },
  {
    command: "navigation.environments",
    label: "Open Environments",
    category: "Navigation",
    defaultKey: "mod+alt+3",
    description: "Jump to Sandbox Environments."
  },
  {
    command: "navigation.settings",
    label: "Open Settings",
    category: "Navigation",
    defaultKey: "mod+,",
    description: "Open account and workspace settings."
  },
  {
    command: "navigation.keybindings",
    label: "Open Keybindings Settings",
    category: "Navigation",
    defaultKey: "mod+alt+k",
    description: "Customize keyboard shortcuts."
  },
  // Right Panel
  {
    command: "rightPanel.toggle",
    label: "Toggle Right Panel",
    category: "Right Panel",
    defaultKey: "mod+\\",
    description: "Show or hide the multi-tab right panel."
  },
  {
    command: "rightPanel.toggleMaximized",
    label: "Maximize / Restore Right Panel",
    category: "Right Panel",
    defaultKey: "mod+shift+m",
    defaultWhen: "rightPanelOpen",
    description: "Expand the right panel to full width or restore split view."
  },
  {
    command: "rightPanel.closeTab",
    label: "Close Active Right Panel Tab",
    category: "Right Panel",
    defaultKey: "alt+w",
    defaultWhen: "rightPanelOpen && !modalOpen",
    description: "Close the active tab in the right panel."
  },
  {
    command: "view.reopenClosed",
    label: "Reopen Closed Right Panel Tab",
    category: "Right Panel",
    defaultKey: "mod+shift+t",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Restore the most recently closed right panel tab."
  },
  {
    command: "rightPanel.nextTab",
    label: "Next Right Panel Tab",
    category: "Right Panel",
    defaultKey: "mod+alt+arrowright",
    defaultWhen: "rightPanelOpen",
    description: "Focus the next tab in the right panel."
  },
  {
    command: "rightPanel.previousTab",
    label: "Previous Right Panel Tab",
    category: "Right Panel",
    defaultKey: "mod+alt+arrowleft",
    defaultWhen: "rightPanelOpen",
    description: "Focus the previous tab in the right panel."
  },
  {
    command: "terminal.toggle",
    label: "Toggle Interactive Terminal Drawer",
    category: "Right Panel",
    defaultKey: "ctrl+`",
    defaultWhen: "threadOpen",
    description: "Show or hide the interactive PTY terminal drawer."
  },
  {
    command: "diff.toggle",
    label: "Open Diff Tab",
    category: "Right Panel",
    defaultKey: "mod+shift+d",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Open or focus the Diff tab in the right panel."
  },
  {
    command: "files.toggle",
    label: "Open Files Tab",
    category: "Right Panel",
    defaultKey: "mod+shift+o",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Open or focus the Files explorer tab in the right panel."
  },
  {
    command: "preview.toggle",
    label: "Open Live Preview Tab",
    category: "Right Panel",
    defaultKey: "mod+shift+p",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Open or focus the Live Preview tab in the right panel."
  },
  {
    command: "pullRequest.toggle",
    label: "Open Pull Request Tab",
    category: "Right Panel",
    defaultKey: "mod+shift+r",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Open or focus the Pull Request review tab in the right panel."
  },
  {
    command: "sideChat.open",
    label: "Open Side Chat (/side)",
    category: "Right Panel",
    defaultKey: "mod+shift+s",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Open a side chat tab beside the current thread without interrupting it."
  },
  // Threads
  {
    command: "chat.new",
    label: "New Thread",
    category: "Threads",
    defaultKey: "ctrl+n",
    defaultWhen: "!modalOpen",
    description: "Start a fresh conversation thread."
  },
  {
    command: "thread.fork",
    label: "Fork Thread from Latest Assistant Reply",
    category: "Threads",
    defaultKey: "mod+alt+f",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Branch the current thread into a new independent conversation."
  },
  {
    command: "thread.settle",
    label: "Settle / Unsettle Thread",
    category: "Threads",
    defaultKey: "mod+shift+e",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Mark the current thread settled and close idle terminals."
  },
  {
    command: "thread.snooze",
    label: "Snooze Thread (1 hour)",
    category: "Threads",
    defaultKey: "mod+alt+s",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Snooze the active thread until later; auto-wakes on approvals or errors."
  },
  {
    command: "thread.archive",
    label: "Archive Thread",
    category: "Threads",
    defaultKey: "mod+alt+a",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Move the current thread to the read-only archive."
  },
  {
    command: "thread.pin",
    label: "Pin / Unpin Thread",
    category: "Threads",
    defaultKey: "mod+alt+p",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Pin or unpin the active thread at the top of the sidebar."
  },
  {
    command: "thread.rename",
    label: "Rename Thread",
    category: "Threads",
    defaultKey: "f2",
    defaultWhen: "sidebarFocus && !editableFocus",
    description: "Rename the focused thread."
  },
  {
    command: "thread.markUnread",
    label: "Mark Thread Unread",
    category: "Threads",
    defaultKey: "mod+alt+u",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Mark the active thread unread in the sidebar."
  },
  {
    command: "thread.undo",
    label: "Undo Last Thread Action",
    category: "Threads",
    defaultKey: "mod+z",
    defaultWhen: "undoAvailable && !editableFocus && !modalOpen",
    description: "Undo the most recent settle, snooze, archive, or pin within 5 seconds."
  },
  {
    command: "thread.stop",
    label: "Stop Running Turn",
    category: "Threads",
    defaultKey: "mod+.",
    defaultWhen: "turnRunning && !modalOpen",
    description: "Stop the currently streaming turn."
  },
  {
    command: "thread.previous",
    label: "Previous Thread",
    category: "Threads",
    defaultKey: "alt+arrowup",
    defaultWhen: "!editableFocus && !modalOpen",
    description: "Switch to the previous visible thread."
  },
  {
    command: "thread.next",
    label: "Next Thread",
    category: "Threads",
    defaultKey: "alt+arrowdown",
    defaultWhen: "!editableFocus && !modalOpen",
    description: "Switch to the next visible thread."
  },
  {
    command: "thread.mruNext",
    label: "Switch Recent Thread (MRU Next)",
    category: "Threads",
    defaultKey: "ctrl+tab",
    defaultWhen: "!modalOpen",
    description: "Open the recent-thread switcher and cycle forward in MRU order."
  },
  {
    command: "thread.mruPrevious",
    label: "Switch Recent Thread (MRU Previous)",
    category: "Threads",
    defaultKey: "ctrl+shift+tab",
    defaultWhen: "!modalOpen",
    description: "Open the recent-thread switcher and cycle backward in MRU order."
  },
  {
    command: "thread.jump1",
    label: "Jump to Thread 1",
    category: "Threads",
    defaultKey: "meta+1",
    defaultWhen: "!modalOpen",
    description: "Jump directly to the 1st top or pinned thread in the sidebar."
  },
  {
    command: "thread.jump2",
    label: "Jump to Thread 2",
    category: "Threads",
    defaultKey: "meta+2",
    defaultWhen: "!modalOpen",
    description: "Jump directly to the 2nd top or pinned thread in the sidebar."
  },
  {
    command: "thread.jump3",
    label: "Jump to Thread 3",
    category: "Threads",
    defaultKey: "meta+3",
    defaultWhen: "!modalOpen",
    description: "Jump directly to the 3rd top or pinned thread in the sidebar."
  },
  {
    command: "thread.jump4",
    label: "Jump to Thread 4",
    category: "Threads",
    defaultKey: "meta+4",
    defaultWhen: "!modalOpen",
    description: "Jump directly to the 4th top or pinned thread in the sidebar."
  },
  {
    command: "thread.jump5",
    label: "Jump to Thread 5",
    category: "Threads",
    defaultKey: "meta+5",
    defaultWhen: "!modalOpen",
    description: "Jump directly to the 5th top or pinned thread in the sidebar."
  },
  {
    command: "thread.jump6",
    label: "Jump to Thread 6",
    category: "Threads",
    defaultKey: "meta+6",
    defaultWhen: "!modalOpen",
    description: "Jump directly to the 6th top or pinned thread in the sidebar."
  },
  {
    command: "thread.jump7",
    label: "Jump to Thread 7",
    category: "Threads",
    defaultKey: "meta+7",
    defaultWhen: "!modalOpen",
    description: "Jump directly to the 7th top or pinned thread in the sidebar."
  },
  {
    command: "thread.jump8",
    label: "Jump to Thread 8",
    category: "Threads",
    defaultKey: "meta+8",
    defaultWhen: "!modalOpen",
    description: "Jump directly to the 8th top or pinned thread in the sidebar."
  },
  {
    command: "thread.jump9",
    label: "Jump to Thread 9",
    category: "Threads",
    defaultKey: "meta+9",
    defaultWhen: "!modalOpen",
    description: "Jump directly to the 9th top or pinned thread in the sidebar."
  },
  {
    command: "thread.toggleSplitCompare",
    label: "Toggle Split-Thread Compare",
    category: "Threads",
    defaultKey: "mod+alt+\\",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Compare two conversation threads side-by-side on ultrawide viewports."
  },
  // Timeline
  {
    command: "chat.find",
    label: "Find in Thread",
    category: "Timeline",
    defaultKey: "mod+f",
    defaultWhen: "threadOpen && !terminalFocus && !modalOpen",
    description: "Open the in-thread find bar to search messages."
  },
  {
    command: "timeline.toggleMinimap",
    label: "Toggle Timeline Minimap",
    category: "Timeline",
    defaultKey: "mod+alt+m",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Show or hide the slim monochrome scroll minimap rail."
  },
  {
    command: "view.toggleZenMode",
    label: "Toggle Zen Mode",
    category: "Timeline",
    defaultKey: "mod+shift+z",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Collapse side panels and hide noisy tool activity for focused work."
  },
  {
    command: "view.cycleActivityMode",
    label: "Cycle Activity-Log Display Mode",
    category: "Timeline",
    defaultKey: "mod+alt+l",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Cycle between Show all, Hide successful, Hide all, and Zen modes."
  },
  // Composer
  {
    command: "composer.focus",
    label: "Focus Composer",
    category: "Composer",
    defaultKey: "mod+/",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Move keyboard focus directly to the message composer."
  },
  {
    command: "composer.stash",
    label: "Stash Draft Prompt",
    category: "Composer",
    defaultKey: "mod+s",
    defaultWhen: "composerFocus && !modalOpen",
    description: "Save the current composer draft to the Prompt Stash."
  },
  {
    command: "composer.toggleDispatchMode",
    label: "Toggle Queue vs. Steer Mode",
    category: "Composer",
    defaultKey: "mod+shift+q",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Switch mid-turn follow-up behavior between Queue and Steer."
  },
  // Voice
  {
    command: "voice.toggleDictation",
    label: "Toggle Voice Dictation",
    category: "Voice",
    defaultKey: "alt+space",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Start or stop speech-to-text dictation."
  },
  {
    command: "voice.toggleLive",
    label: "Toggle Live Voice Duplex",
    category: "Voice",
    defaultKey: "alt+shift+space",
    defaultWhen: "threadOpen && !modalOpen",
    description: "Start or stop full-duplex live voice conversation."
  },
  // Appearance
  {
    command: "theme.toggle",
    label: "Toggle Dark / Light Theme",
    category: "Appearance",
    defaultKey: "mod+alt+t",
    defaultWhen: "!modalOpen",
    description: "Switch between Institute Noir dark mode and light mode."
  }
]

// ---- Context Keys & Recursive-Descent `when` Evaluator ----

export const KEYBINDING_CONTEXT_KEYS = [
  "composerFocus",
  "sidebarFocus",
  "timelineFocus",
  "rightPanelFocus",
  "terminalFocus",
  "editableFocus",
  "modalOpen",
  "paletteOpen",
  "findBarOpen",
  "threadOpen",
  "rightPanelOpen",
  "turnRunning",
  "undoAvailable",
  "zenMode",
  "isDesktop",
  "isWeb"
] as const

export type KeybindingContextKey = (typeof KEYBINDING_CONTEXT_KEYS)[number]

export type KeybindingContext = Readonly<Partial<Record<KeybindingContextKey, boolean>>>

type WhenToken =
  | { readonly type: "ident"; readonly value: string }
  | { readonly type: "not" }
  | { readonly type: "and" }
  | { readonly type: "or" }
  | { readonly type: "lparen" }
  | { readonly type: "rparen" }

const tokenizeWhen = (expr: string): ReadonlyArray<WhenToken> | null => {
  const tokens: Array<WhenToken> = []
  let i = 0
  while (i < expr.length) {
    const ch = expr[i]!
    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    if (ch === "!") {
      tokens.push({ type: "not" })
      i += 1
      continue
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" })
      i += 1
      continue
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" })
      i += 1
      continue
    }
    if (ch === "&" && expr[i + 1] === "&") {
      tokens.push({ type: "and" })
      i += 2
      continue
    }
    if (ch === "|" && expr[i + 1] === "|") {
      tokens.push({ type: "or" })
      i += 2
      continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      let end = i + 1
      while (end < expr.length && /[A-Za-z0-9_.]/.test(expr[end]!)) end += 1
      tokens.push({ type: "ident", value: expr.slice(i, end) })
      i = end
      continue
    }
    return null
  }
  return tokens
}

export const parseWhenExpression = (expr: string): KeybindingWhenNode | null => {
  const trimmed = expr.trim()
  if (trimmed.length === 0) return null
  const tokens = tokenizeWhen(trimmed)
  if (!tokens || tokens.length === 0) return null
  let pos = 0

  const parseOr = (depth: number): KeybindingWhenNode | null => {
    if (depth > MAX_WHEN_EXPRESSION_DEPTH) return null
    let left = parseAnd(depth + 1)
    if (!left) return null
    while (pos < tokens.length && tokens[pos]!.type === "or") {
      pos += 1
      const right = parseAnd(depth + 1)
      if (!right) return null
      left = { type: "or", left, right }
    }
    return left
  }

  const parseAnd = (depth: number): KeybindingWhenNode | null => {
    if (depth > MAX_WHEN_EXPRESSION_DEPTH) return null
    let left = parseUnary(depth + 1)
    if (!left) return null
    while (pos < tokens.length && tokens[pos]!.type === "and") {
      pos += 1
      const right = parseUnary(depth + 1)
      if (!right) return null
      left = { type: "and", left, right }
    }
    return left
  }

  const parseUnary = (depth: number): KeybindingWhenNode | null => {
    if (depth > MAX_WHEN_EXPRESSION_DEPTH) return null
    if (pos < tokens.length && tokens[pos]!.type === "not") {
      pos += 1
      const inner = parseUnary(depth + 1)
      if (!inner) return null
      return { type: "not", node: inner }
    }
    return parsePrimary(depth + 1)
  }

  const parsePrimary = (depth: number): KeybindingWhenNode | null => {
    if (depth > MAX_WHEN_EXPRESSION_DEPTH || pos >= tokens.length) return null
    const tok = tokens[pos]!
    if (tok.type === "ident") {
      pos += 1
      return { type: "identifier", name: tok.value }
    }
    if (tok.type === "lparen") {
      pos += 1
      const inner = parseOr(depth + 1)
      if (!inner || pos >= tokens.length || tokens[pos]!.type !== "rparen") return null
      pos += 1
      return inner
    }
    return null
  }

  const ast = parseOr(0)
  if (!ast || pos !== tokens.length) return null
  return ast
}

export const evaluateWhenNode = (
  node: KeybindingWhenNode | undefined,
  context: KeybindingContext
): boolean => {
  if (!node) return true
  switch (node.type) {
    case "identifier":
      return Boolean((context as Record<string, boolean | undefined>)[node.name])
    case "not":
      return !evaluateWhenNode(node.node, context)
    case "and":
      return evaluateWhenNode(node.left, context) && evaluateWhenNode(node.right, context)
    case "or":
      return evaluateWhenNode(node.left, context) || evaluateWhenNode(node.right, context)
  }
}

export const evaluateWhenExpression = (
  expr: string | undefined,
  context: KeybindingContext
): boolean => {
  if (!expr || expr.trim().length === 0) return true
  const ast = parseWhenExpression(expr)
  if (!ast) return false
  return evaluateWhenNode(ast, context)
}

// ---- Shortcut Parsing, Formatting & Event Matching ----

const KEY_ALIASES: Readonly<Record<string, string>> = {
  space: " ",
  spacebar: " ",
  esc: "escape",
  return: "enter",
  up: "arrowup",
  down: "arrowdown",
  left: "arrowleft",
  right: "arrowright",
  plus: "+",
  minus: "-",
  backquote: "`",
  backslash: "\\"
}

export const normalizeKeyToken = (raw: string): string => {
  const lower = raw.trim().toLowerCase()
  if (lower === "\u00a0") return " "
  return KEY_ALIASES[lower] ?? lower
}

export const parseShortcut = (raw: string): KeybindingShortcut | null => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  const parts = trimmed.split("+").map((p) => p.trim()).filter((p) => p.length > 0)
  if (parts.length === 0) return null

  let metaKey = false
  let ctrlKey = false
  let shiftKey = false
  let altKey = false
  let modKey = false
  let keyToken: string | null = null

  for (const part of parts) {
    const lower = part.toLowerCase()
    if (lower === "mod") {
      modKey = true
    } else if (lower === "cmd" || lower === "meta" || lower === "super") {
      metaKey = true
    } else if (lower === "ctrl" || lower === "control") {
      ctrlKey = true
    } else if (lower === "shift") {
      shiftKey = true
    } else if (lower === "alt" || lower === "option" || lower === "opt") {
      altKey = true
    } else {
      if (keyToken !== null) return null
      keyToken = normalizeKeyToken(part)
    }
  }

  if (keyToken === null || keyToken.length === 0) return null
  return {
    key: keyToken,
    metaKey,
    ctrlKey,
    shiftKey,
    altKey,
    modKey
  }
}

export const formatShortcutForDisplay = (
  rawKey: string,
  platform: "mac" | "other" = "mac"
): string => {
  if (!rawKey || rawKey.trim().length === 0) return "Unbound"
  const parsed = parseShortcut(rawKey)
  if (!parsed) return rawKey
  const tokens: Array<string> = []
  if (parsed.modKey) tokens.push(platform === "mac" ? "⌘" : "Ctrl")
  if (parsed.ctrlKey) tokens.push(platform === "mac" ? "⌃" : "Ctrl")
  if (parsed.altKey) tokens.push(platform === "mac" ? "⌥" : "Alt")
  if (parsed.shiftKey) tokens.push(platform === "mac" ? "⇧" : "Shift")
  if (parsed.metaKey) tokens.push(platform === "mac" ? "⌘" : "Meta")
  const keyDisplay =
    parsed.key === " "
      ? "Space"
      : parsed.key === "arrowup"
        ? "↑"
        : parsed.key === "arrowdown"
          ? "↓"
          : parsed.key === "arrowleft"
            ? "←"
            : parsed.key === "arrowright"
              ? "→"
              : parsed.key === "escape"
                ? "Esc"
                : parsed.key === "tab"
                  ? "Tab"
                  : parsed.key.length === 1
                    ? parsed.key.toUpperCase()
                    : parsed.key.toUpperCase()
  tokens.push(keyDisplay)
  return platform === "mac" ? tokens.join("") : tokens.join("+")
}

export interface KeyboardEventLike {
  readonly key: string
  readonly meta?: boolean | undefined
  readonly metaKey?: boolean | undefined
  readonly ctrl?: boolean | undefined
  readonly ctrlKey?: boolean | undefined
  readonly shift?: boolean | undefined
  readonly shiftKey?: boolean | undefined
  readonly alt?: boolean | undefined
  readonly altKey?: boolean | undefined
  readonly composing?: boolean | undefined
  readonly isComposing?: boolean | undefined
}

export const matchesShortcut = (
  event: KeyboardEventLike,
  shortcut: KeybindingShortcut
): boolean => {
  if (event.composing === true || event.isComposing === true) return false
  const evMeta = Boolean(event.meta ?? event.metaKey)
  const evCtrl = Boolean(event.ctrl ?? event.ctrlKey)
  const evShift = Boolean(event.shift ?? event.shiftKey)
  const evAlt = Boolean(event.alt ?? event.altKey)
  const evKey = normalizeKeyToken(event.key)
  if (evKey !== shortcut.key) return false
  if (evShift !== shortcut.shiftKey) return false
  if (evAlt !== shortcut.altKey) return false

  if (shortcut.modKey) {
    // `mod` matches either Cmd (meta) or Ctrl (cross-platform web/mac/linux ergonomics)
    if (!evMeta && !evCtrl) return false
    if (shortcut.ctrlKey && !evCtrl) return false
    if (shortcut.metaKey && !evMeta) return false
    return true
  }

  return evMeta === shortcut.metaKey && evCtrl === shortcut.ctrlKey
}

/**
 * Resolves effective keybindings from defaults + user overrides (where setting a command's
 * override to `""` unassigns it, and custom rules can be appended). Last matching rule wins.
 */
export const resolveKeybindings = (
  overrides?: Readonly<Record<string, string>> | undefined,
  extraRules?: ReadonlyArray<KeybindingRule> | undefined
): ReadonlyArray<ResolvedKeybindingRule> => {
  const defaultRules: Array<ResolvedKeybindingRule> = []
  const overrideRules: Array<ResolvedKeybindingRule> = []
  const overrideMap = overrides ?? {}

  for (const desc of DEFAULT_KEYBINDING_DESCRIPTORS) {
    const isOverridden = desc.command in overrideMap
    const rawKey = isOverridden ? (overrideMap[desc.command] ?? "") : desc.defaultKey
    if (rawKey.trim().length === 0) continue
    const shortcut = parseShortcut(rawKey)
    if (!shortcut) continue
    const whenAst = desc.defaultWhen ? (parseWhenExpression(desc.defaultWhen) ?? undefined) : undefined
    const rule: ResolvedKeybindingRule = {
      command: desc.command,
      rawKey,
      shortcut,
      ...(desc.defaultWhen !== undefined ? { when: desc.defaultWhen } : {}),
      ...(whenAst !== undefined ? { whenAst } : {})
    }
    if (isOverridden) {
      overrideRules.push(rule)
    } else {
      defaultRules.push(rule)
    }
  }

  const out: Array<ResolvedKeybindingRule> = [...defaultRules]

  // Also allow web browsers to trigger F6 landmarks via mod+f6 / mod+shift+f6
  if (!("workspace.focusNext" in overrideMap)) {
    const webNext = parseShortcut("mod+f6")
    if (webNext) {
      out.push({ command: "workspace.focusNext", rawKey: "mod+f6", shortcut: webNext })
    }
  }
  if (!("workspace.focusPrevious" in overrideMap)) {
    const webPrev = parseShortcut("mod+shift+f6")
    if (webPrev) {
      out.push({ command: "workspace.focusPrevious", rawKey: "mod+shift+f6", shortcut: webPrev })
    }
  }

  // Allow Alt+1..Alt+9 cross-platform fallback for direct thread jumping when not overridden
  const altJumpWhen = "!editableFocus && !modalOpen"
  const altJumpWhenAst = parseWhenExpression(altJumpWhen) ?? undefined
  for (let slot = 1; slot <= 9; slot += 1) {
    const cmd = `thread.jump${slot}` as KeybindingCommand
    if (cmd in overrideMap) continue
    const altShortcut = parseShortcut(`alt+${slot}`)
    if (altShortcut) {
      out.push({
        command: cmd,
        rawKey: `alt+${slot}`,
        shortcut: altShortcut,
        when: altJumpWhen,
        ...(altJumpWhenAst !== undefined ? { whenAst: altJumpWhenAst } : {})
      })
    }
  }

  // User overrides always take precedence over built-in defaults (last matching rule wins).
  out.push(...overrideRules)

  for (const rule of extraRules ?? []) {
    if (rule.key.trim().length === 0) continue
    const shortcut = parseShortcut(rule.key)
    if (!shortcut) continue
    const whenAst = rule.when ? (parseWhenExpression(rule.when) ?? undefined) : undefined
    if (rule.when && !whenAst) continue
    out.push({
      command: rule.command,
      rawKey: rule.key,
      shortcut,
      ...(rule.when !== undefined ? { when: rule.when } : {}),
      ...(whenAst !== undefined ? { whenAst } : {})
    })
  }

  return out
}

/**
 * Evaluates all resolved rules against a keyboard event + context.
 * Last matching rule wins (matching VS Code / workspace keybinding precedence).
 */
export const matchKeybindingCommand = (
  event: KeyboardEventLike,
  rules: ReadonlyArray<ResolvedKeybindingRule>,
  context: KeybindingContext
): KeybindingCommand | null => {
  for (let i = rules.length - 1; i >= 0; i -= 1) {
    const rule = rules[i]!
    if (!matchesShortcut(event, rule.shortcut)) continue
    if (!evaluateWhenNode(rule.whenAst, context)) continue
    return rule.command
  }
  return null
}

/** Captures a browser KeyboardEvent into a canonical shortcut string (e.g. `"mod+shift+k"`). */
export const serializeKeyboardEventToShortcut = (
  event: KeyboardEventLike
): string | null => {
  const key = normalizeKeyToken(event.key)
  if (
    key.length === 0 ||
    key === "meta" ||
    key === "control" ||
    key === "shift" ||
    key === "alt"
  ) {
    return null
  }
  const parts: Array<string> = []
  const meta = Boolean(event.meta ?? event.metaKey)
  const ctrl = Boolean(event.ctrl ?? event.ctrlKey)
  const alt = Boolean(event.alt ?? event.altKey)
  const shift = Boolean(event.shift ?? event.shiftKey)
  if (meta || ctrl) {
    parts.push(meta ? "mod" : "ctrl")
  }
  if (alt) parts.push("alt")
  if (shift) parts.push("shift")
  parts.push(key === " " ? "space" : key)
  return parts.join("+")
}

// ---- Local Persistence for User Keybinding Overrides ----

const KEYBINDINGS_STORAGE_KEY = "openagents:keybindings-overrides:v1"

export const readLocalKeybindingOverrides = (): Record<string, string> => {
  if (typeof window === "undefined") return {}
  try {
    const raw = window.localStorage.getItem(KEYBINDINGS_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "string" && (KEYBINDING_COMMANDS as ReadonlyArray<string>).includes(k)) {
          out[k] = v
        }
      }
      return out
    }
  } catch {
    // ignore storage errors
  }
  return {}
}

export const writeLocalKeybindingOverrides = (overrides: Readonly<Record<string, string>>): void => {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(KEYBINDINGS_STORAGE_KEY, JSON.stringify(overrides))
  } catch {
    // ignore storage errors
  }
}

// ---- F6 / Shift+F6 Workspace Landmark Focus Cycling ----

export const WORKSPACE_LANDMARKS = [
  "sidebar",
  "timeline",
  "composer",
  "right-panel"
] as const

export const WorkspaceLandmark = Schema.Literals(WORKSPACE_LANDMARKS)
export type WorkspaceLandmark = typeof WorkspaceLandmark.Type

export const nextWorkspaceLandmark = (
  current: WorkspaceLandmark | null,
  direction: "next" | "previous",
  visibleLandmarks: ReadonlyArray<WorkspaceLandmark>
): WorkspaceLandmark | null => {
  const ordered = WORKSPACE_LANDMARKS.filter((l) => visibleLandmarks.includes(l))
  if (ordered.length === 0) return null
  if (current === null) {
    return direction === "next" ? ordered[0]! : ordered[ordered.length - 1]!
  }
  const idx = ordered.indexOf(current)
  if (idx === -1) {
    return direction === "next" ? ordered[0]! : ordered[ordered.length - 1]!
  }
  const delta = direction === "next" ? 1 : -1
  return ordered[(idx + delta + ordered.length) % ordered.length]!
}

/**
 * Inspects the active DOM element to determine keyboard context keys (`composerFocus`,
 * `sidebarFocus`, `timelineFocus`, `rightPanelFocus`, `terminalFocus`, `editableFocus`).
 */
export const detectDomFocusContext = (): Partial<KeybindingContext> => {
  if (typeof document === "undefined") return {}
  const active = document.activeElement
  if (!(active instanceof Element)) return {}
  const landmarkEl = active.closest("[data-workspace-landmark]")
  const landmark = landmarkEl?.getAttribute("data-workspace-landmark") ?? null
  const inTerminal = Boolean(
    active.closest("[data-thread-terminal-drawer], [data-testid^='terminal-workspace'], .oa-terminal")
  )
  const tag = active.tagName.toLowerCase()
  const editableFocus =
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    active.getAttribute("contenteditable") === "true" ||
    Boolean(active.closest('[contenteditable="true"]'))

  return {
    composerFocus: landmark === "composer" || active.getAttribute("data-testid") === "composer-input",
    sidebarFocus: landmark === "sidebar",
    timelineFocus: landmark === "timeline",
    rightPanelFocus: landmark === "right-panel",
    terminalFocus: inTerminal,
    editableFocus
  }
}

/**
 * Moves DOM keyboard focus to a workspace landmark (`sidebar`, `timeline`, `composer`, `right-panel`).
 */
export const focusWorkspaceLandmarkInDom = (landmark: WorkspaceLandmark): boolean => {
  if (typeof document === "undefined") return false
  const container = document.querySelector<HTMLElement>(
    `[data-workspace-landmark="${landmark}"]`
  )
  if (!container) return false

  let target: HTMLElement | null = null
  if (landmark === "composer") {
    target = container.querySelector<HTMLElement>(
      '[data-testid="composer-input"], textarea, input, [tabindex="0"]'
    )
  } else if (landmark === "sidebar") {
    target = container.querySelector<HTMLElement>(
      '[data-slot="sidebar-row-hit"], button, [tabindex="0"]'
    )
  } else if (landmark === "right-panel") {
    target = container.querySelector<HTMLElement>(
      '[data-slot="right-panel-tab"], button, textarea, input, [tabindex="0"]'
    )
  } else if (landmark === "timeline") {
    target =
      container.querySelector<HTMLElement>('[data-testid="transcript-viewport"]') ?? container
  }

  const focusEl = target ?? container
  if (!focusEl.hasAttribute("tabindex") && focusEl === container) {
    focusEl.setAttribute("tabindex", "-1")
  }
  focusEl.focus()
  return true
}

// ---- MRU Thread History & Direct Thread Jump Helpers (#56 / ADE-8) ----

export const MAX_MRU_THREAD_HISTORY = 24

/**
 * Records a visited thread at the head of the MRU list (most-recently-visited first),
 * deduplicated and bounded to `maxLen`.
 */
export const recordMruThread = (
  mruIds: ReadonlyArray<string>,
  threadId: string,
  maxLen: number = MAX_MRU_THREAD_HISTORY
): Array<string> => {
  const clean = threadId.trim()
  if (clean.length === 0) return [...mruIds]
  const limit = Math.max(1, maxLen)
  const out: Array<string> = [clean]
  for (const id of mruIds) {
    if (id === clean || id.trim().length === 0) continue
    out.push(id)
    if (out.length >= limit) break
  }
  return out
}

/**
 * Computes the next highlighted index in the MRU thread switcher with wrap-around.
 */
export const stepMruIndex = (
  currentIndex: number,
  itemCount: number,
  delta: 1 | -1
): number => {
  if (itemCount <= 0) return 0
  const base =
    Number.isFinite(currentIndex) && currentIndex >= 0 && currentIndex < itemCount
      ? currentIndex
      : 0
  return (base + delta + itemCount) % itemCount
}

/**
 * Maps `thread.jump1`..`thread.jump9` commands to their 0-based thread slot index (`0..8`).
 */
export const threadJumpIndexFromCommand = (command: string): number | null => {
  switch (command) {
    case "thread.jump1":
      return 0
    case "thread.jump2":
      return 1
    case "thread.jump3":
      return 2
    case "thread.jump4":
      return 3
    case "thread.jump5":
      return 4
    case "thread.jump6":
      return 5
    case "thread.jump7":
      return 6
    case "thread.jump8":
      return 7
    case "thread.jump9":
      return 8
    default:
      return null
  }
}
