// Firm reason: 6 (Unit tests for /tbench composer slash command trigger, autocomplete ranking, and initial Desktop status).
import { describe, expect, it } from "vitest"
import {
  buildMentionPopoverItems,
  detectComposerTrigger,
  parseTBenchSlashCommand
} from "@openagentsinc/shared/composer.ts"
import { parseLeadingSlashCommand } from "@openagentsinc/ui/composer"
import { formatInitialTBenchStatus } from "../client/app/delegateCommands.ts"

describe("Composer /tbench slash command integration", () => {
  it("surfaces /tbench in prompt-start slash autocomplete and hides it mid-sentence", () => {
    const startTrigger = detectComposerTrigger("/tb")
    expect(startTrigger?.kind).toBe("slash-command")
    expect(startTrigger?.atPromptStart).toBe(true)

    const items = buildMentionPopoverItems({
      trigger: startTrigger!,
      files: [],
      prs: [],
      threads: [],
      models: []
    })
    expect(items.some((item) => item.kind === "slash" && item.command === "tbench")).toBe(true)

    const midTrigger = detectComposerTrigger("please run /tb")
    expect(midTrigger?.kind).toBe("slash-command")
    expect(midTrigger?.atPromptStart).toBe(false)
    const midItems = buildMentionPopoverItems({
      trigger: midTrigger!,
      files: [],
      prs: [],
      threads: [],
      models: []
    })
    expect(midItems.some((item) => item.kind === "slash" && item.command === "tbench")).toBe(false)
  })

  it("normalizes /tbench, /tb, and /terminal-bench in OAComposer parseLeadingSlashCommand", () => {
    expect(parseLeadingSlashCommand("/tbench fix-git")).toEqual({
      command: "tbench",
      args: "fix-git"
    })
    expect(parseLeadingSlashCommand("/tb random tb2")).toEqual({
      command: "tbench",
      args: "random tb2"
    })
    expect(parseLeadingSlashCommand("/terminal-bench verify")).toEqual({
      command: "tbench",
      args: "verify"
    })
  })

  it("formats descriptive initial streaming status phases for /tbench subcommands", () => {
    const runParsed = parseTBenchSlashCommand("/tbench fix-git")!
    expect(formatInitialTBenchStatus(runParsed)).toEqual({
      statusPhase: "Loading Terminal-Bench container…",
      statusDetail: "fix-git"
    })

    const verifyParsed = parseTBenchSlashCommand("/tbench verify")!
    expect(formatInitialTBenchStatus(verifyParsed)).toEqual({
      statusPhase: "Running official Terminal-Bench verifier…",
      statusDetail: "Clean snapshot verification"
    })
  })
})
