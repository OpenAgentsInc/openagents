import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  BUILTIN_SLASH_COMMANDS,
  ComposerSlashCommandName,
  parseRsiSlashCommand,
  resolveRsiSlashPrompt
} from "../src/composer-slash.ts"
import {
  buildMentionPopoverItems,
  detectComposerTrigger
} from "../src/composer.ts"

const FORBIDDEN_CRYPTO_RE = /\b(sats?|bitcoin|btc|lightning|wallet)\b/i

describe("/rsi composer slash command (#14591)", () => {
  it("registers /rsi in ComposerSlashCommandName and BUILTIN_SLASH_COMMANDS with crisp autocomplete", () => {
    const decoded = Schema.decodeUnknownOption(ComposerSlashCommandName)("rsi")
    expect(decoded._tag).toBe("Some")

    const def = BUILTIN_SLASH_COMMANDS.find((c) => c.command === "rsi")
    expect(def).toBeDefined()
    expect(def?.label).toBe("/rsi")
    expect(def?.description).toBe(
      "Recursively self-improve a repo, agent, operator, or workflow"
    )
    expect(def?.usage).toContain("/rsi")
    expect(def?.description).not.toMatch(FORBIDDEN_CRYPTO_RE)

    const trigger = detectComposerTrigger("/rsi")
    expect(trigger).not.toBeNull()
    expect(trigger?.kind).toBe("slash-command")
    expect(trigger?.query).toBe("rsi")

    const items = buildMentionPopoverItems({
      trigger: trigger!,
      files: [],
      prs: [],
      threads: [],
      models: []
    })
    expect(items.length).toBeGreaterThan(0)
    expect(items[0]).toMatchObject({
      id: "slash:rsi",
      kind: "slash",
      label: "/rsi",
      detail: "Recursively self-improve a repo, agent, operator, or workflow",
      command: "rsi"
    })
  })

  it("parses /rsi onboarding goals, status, pause, resume, and USD credit caps cleanly", () => {
    expect(parseRsiSlashCommand("hello world")).toBeNull()

    const empty = parseRsiSlashCommand("/rsi")
    expect(empty).toMatchObject({ kind: "onboard", goal: "" })
    expect(empty && "prompt" in empty ? empty.prompt : "").toContain("Dev/Confirm/Vault")
    expect(empty && "prompt" in empty ? empty.prompt : "").toContain("$5.00 reserve floor")
    expect(empty && "prompt" in empty ? empty.prompt : "").not.toMatch(FORBIDDEN_CRYPTO_RE)

    const goal = parseRsiSlashCommand(
      "/rsi Cut checkout p95 latency by 35% while keeping pnpm test green"
    )
    expect(goal).toMatchObject({
      kind: "onboard",
      goal: "Cut checkout p95 latency by 35% while keeping pnpm test green"
    })
    expect(goal && "prompt" in goal ? goal.prompt : "").toContain(
      "Cut checkout p95 latency by 35%"
    )
    expect(goal && "prompt" in goal ? goal.prompt : "").not.toMatch(FORBIDDEN_CRYPTO_RE)

    expect(parseRsiSlashCommand("/rsi status checkout-latency")).toMatchObject({
      kind: "status",
      loopRef: "checkout-latency"
    })
    expect(parseRsiSlashCommand("/rsi pause")).toMatchObject({
      kind: "pause"
    })
    expect(parseRsiSlashCommand("/rsi resume rsi_01JXYZ")).toMatchObject({
      kind: "resume",
      loopRef: "rsi_01JXYZ"
    })

    const cap = parseRsiSlashCommand("/rsi cap $40")
    expect(cap).toMatchObject({
      kind: "cap",
      capUsdMicros: 40_000_000,
      capFormatted: "$40.00"
    })
    expect(cap && "prompt" in cap ? cap.prompt : "").toContain("$40.00")
    expect(cap && "prompt" in cap ? cap.prompt : "").not.toMatch(FORBIDDEN_CRYPTO_RE)

    expect(parseRsiSlashCommand("/rsi cap invalid")).toMatchObject({
      kind: "invalid"
    })
    expect(resolveRsiSlashPrompt("")).not.toMatch(FORBIDDEN_CRYPTO_RE)
  })
})
