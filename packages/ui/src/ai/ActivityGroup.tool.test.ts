import { describe, expect, it } from "vitest"
import {
  activityStepTitle,
  classifyActivityItem,
  formatActivitySummary
} from "./ActivityGroup.ts"

describe("ActivityGroup MCP & dynamic tool classification", () => {
  it("classifies Linear MCP and dynamic tools as `tool` (`Called tool`) instead of shell `Ran command`", () => {
    for (const command of [
      "get_dynamic_tools",
      "call_dynamic_tool",
      "linear.whoami",
      "linear.get_workspace",
      "openagents.execute_batch",
      "mcp.github.list_issues"
    ]) {
      const item = { id: `t-${command}`, kind: "command" as const, command, running: false }
      const row = classifyActivityItem(item)
      expect(row.category).toBe("tool")
      expect(row.icon).toBe("plug")
      expect(row.verb).toBe("Called")
      expect(activityStepTitle({ kind: "single", item })).toBe("Called tool")
      expect(
        activityStepTitle({ kind: "single", item: { ...item, running: true } })
      ).toBe("Calling tool")
    }
  })

  it("keeps real shell commands and scripts classified as `exec` (`Ran command`)", () => {
    for (const command of ["git status", "pnpm build", "./build.sh", "script.py --flag"]) {
      const item = { id: `c-${command}`, kind: "command" as const, command, running: false }
      const row = classifyActivityItem(item)
      expect(row.category).toBe("exec")
      expect(activityStepTitle({ kind: "single", item })).toBe("Ran command")
    }
  })

  it("summarizes MCP tool calls as tools in formatActivitySummary", () => {
    const summary = formatActivitySummary(
      [
        { id: "1", kind: "command", command: "get_dynamic_tools", running: false },
        { id: "2", kind: "command", command: "linear.whoami", running: false }
      ],
      { live: false, workedSeconds: 4 }
    )
    expect(summary).toContain("called 2 tools")
    expect(summary).not.toContain("command")
  })
})
