// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — ZC-01 #14968 empty system/tools wire sanitizer across provider plugins)
/**
 * Shared wire-payload sanitizer for zero-plugin / bare-model turns (`#14968`).
 *
 * Guarantees that when `0` tools or `0` system-prompt bytes are active:
 * 1. Empty `tools: []` arrays are deleted instead of serialized on the wire.
 * 2. Orphan `tool_choice` and `parallel_tool_calls` keys are deleted whenever `tools` is absent/empty.
 * 3. Whitespace-only `{ role: "system", content: "" }` entries are stripped from `messages[]`.
 */
export function stripEmptyWireToolsAndSystemInBody(bodyObj: Record<string, unknown>): boolean {
  let mutated = false

  const rawTools = bodyObj["tools"]
  const hasNonEmptyTools = Array.isArray(rawTools) && rawTools.length > 0
  if (!hasNonEmptyTools) {
    if ("tools" in bodyObj) {
      delete bodyObj["tools"]
      mutated = true
    }
    if ("tool_choice" in bodyObj) {
      delete bodyObj["tool_choice"]
      mutated = true
    }
    if ("parallel_tool_calls" in bodyObj) {
      delete bodyObj["parallel_tool_calls"]
      mutated = true
    }
  }

  const rawMessages = bodyObj["messages"]
  if (Array.isArray(rawMessages)) {
    const filtered = rawMessages.filter((entry) => {
      if (typeof entry !== "object" || entry === null) return true
      const msg = entry as Record<string, unknown>
      if (msg["role"] !== "system") return true
      const content = msg["content"]
      if (typeof content === "string") {
        return content.trim().length > 0
      }
      if (Array.isArray(content)) {
        return content.length > 0
      }
      return content !== null && content !== undefined
    })
    if (filtered.length !== rawMessages.length) {
      bodyObj["messages"] = filtered
      mutated = true
    }
  }

  return mutated
}
