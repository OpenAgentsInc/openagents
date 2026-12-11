const singleLineText = (text: string): string => text.replace(/\s+/g, " ").trim()

const MCP_ACTION_LABELS: Readonly<Record<string, string>> = {
  "openagents.drive.list_files": "List Drive files",
  "openagents.drive.read_file": "Read Drive file",
  "openagents.drive.export_file": "Read Drive doc",
  "openagents.drive.get_file": "Inspect Drive file",
  "openagents.drive.create_or_update_file": "Update Drive file",
  "openagents.drive.update_file": "Update Drive file",
  "openagents.drive.create_folder": "Create Drive folder",
  "openagents.drive.list_mounts": "List Drive mounts",
  "openagents.drive.search_files": "Search Drive files",
  "openagents.projects.list": "List projects",
  "openagents.projects.get": "Read project",
  "openagents.library.add": "Save to library",
  "openagents.library.list": "List library",
  "openagents.library.read": "Read library doc",
  "openagents.library.get": "Read library doc",
  "openagents.docs.create": "Create doc",
  "openagents.docs.edit": "Edit doc",
  "openagents.docs.get": "Read doc",
  "openagents.docs.update": "Update doc",
  "openagents.docs.read": "Read doc",
  "openagents.docs.list": "List docs",
  "openagents.mail.list_inbox": "Check inbox",
  "openagents.mail.search": "Search email",
  "openagents.mail.read": "Read email",
  "openagents.mail.create_draft": "Draft email",
  "openagents.calendar.list_events": "Check calendar",
  "openagents.connectors.list": "List connectors"
}

const capitalizeFirst = (text: string): string =>
  text.length > 0 ? text.charAt(0).toUpperCase() + text.slice(1) : text

/** Converts raw CLI / MCP commands into concise human-readable action phrases. */
export const humanizeToolCommand = (rawCommand: string): string => {
  const cmd = singleLineText(rawCommand)
  if (cmd.length === 0) return ""

  // `oa-mcp call openagents.<ns>.<action> '...'`
  const mcpCall = cmd.match(/^oa-mcp\s+call\s+([a-zA-Z0-9_.-]+)/)
  if (mcpCall?.[1]) {
    const toolPath = mcpCall[1]
    const known = MCP_ACTION_LABELS[toolPath]
    if (known) return known
    const parts = toolPath.split(".")
    const action = (parts[parts.length - 1] ?? toolPath).replace(/_/g, " ")
    const ns = parts.length >= 2 ? parts[parts.length - 2]! : ""
    const phrase = ns && ns !== "openagents" && !action.includes(ns)
      ? `${action} (${ns})`
      : action
    return capitalizeFirst(phrase)
  }

  // `oa-mcp search --namespace <ns>`
  const mcpSearchNs = cmd.match(/^oa-mcp\s+search\b.*?--namespace\s+([a-zA-Z0-9_.-]+)/)
  if (mcpSearchNs?.[1]) {
    const ns = mcpSearchNs[1].replace(/^openagents\./, "")
    return `Search ${ns} tools`
  }
  if (/^oa-mcp\s+search\b/.test(cmd)) return "Search tools"

  // `oa-chats read/list ...`
  if (/^oa-chats\s+read\b/.test(cmd)) return "Read chat thread"
  if (/^oa-chats\s+list\b/.test(cmd)) return "List chats"

  return cmd.length > 52 ? `${cmd.slice(0, 51)}…` : cmd
}

/** Extracts a concise single-line summary from an assistant thought block. */
export const summarizeThoughtLine = (rawText: string): string => {
  const text = rawText.trim()
  if (text.length === 0) return ""
  // Prefer bold section heading (`**Checking Google Drive**`)
  const boldHeading = text.match(/\*\*([^*\n]{3,90})\*\*/)
  if (boldHeading?.[1]) {
    return singleLineText(boldHeading[1]).replace(/[:.]+$/, "")
  }
  const firstLine = text
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s#>*`-]+/, "").trim())
    .find((line) => line.length > 0)
  if (!firstLine) return ""
  const firstSentence = firstLine.match(/^(.{8,84}?[.!?])(?:\s|$)/)?.[1] ?? firstLine
  const clean = singleLineText(firstSentence).replace(/[*`]+/g, "")
  return clean.length > 84 ? `${clean.slice(0, 83)}…` : clean
}

const SCRIPT_OR_FILE_EXT_RE =
  /\.(?:sh|bash|zsh|ts|tsx|js|jsx|mjs|cjs|py|rb|rs|go|c|cc|cpp|h|hpp|coax|json|yaml|yml|toml|md|txt|sql|css|html|swift|kt|java|exe|bin)$/i

/** True when a command label is an MCP or dynamic tool invocation (e.g. `linear.whoami`, `get_dynamic_tools`). */
export const isDynamicOrMcpToolCommand = (rawCmd: string): boolean => {
  const firstToken = singleLineText(rawCmd).split(" ", 1)[0] ?? ""
  return (
    firstToken === "get_dynamic_tools" ||
    firstToken === "call_dynamic_tool" ||
    firstToken.startsWith("mcp.") ||
    (/^[a-z][a-z0-9_-]*\.[a-z][a-z0-9_-]*$/i.test(firstToken) &&
      !SCRIPT_OR_FILE_EXT_RE.test(firstToken))
  )
}
