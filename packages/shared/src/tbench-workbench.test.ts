import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  TBENCH_WORKBENCH_CATALOG_SCHEMA,
  TBENCH_WORKBENCH_CURATED_TASKS,
  TBENCH_WORKBENCH_GROUPS,
  TBENCH_WORKBENCH_SMOKE_PRESET_SLUGS,
  TBENCH_WORKBENCH_STARTER_PRESET_SLUGS,
  findCuratedTBenchWorkbenchTask,
  formatTBenchWorkbenchPickerMarkdown,
  parseTBenchWorkbenchChatCommand,
  resolveTBenchWorkbenchPresetSlugs
} from "./tbench-workbench.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SPLITS_PATH = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "evals",
  "terminal-bench",
  "splits",
  "tb41-splits.json"
)

describe("tbench-workbench curated catalog & Ch. 247 firewall", () => {
  it("contains 15 unique curated tasks across 5 groups with a 6-task starter preset", () => {
    expect(TBENCH_WORKBENCH_CURATED_TASKS).toHaveLength(15)
    expect(TBENCH_WORKBENCH_GROUPS).toHaveLength(5)
    const slugs = TBENCH_WORKBENCH_CURATED_TASKS.map((t) => t.slug)
    expect(new Set(slugs).size).toBe(15)

    expect(TBENCH_WORKBENCH_STARTER_PRESET_SLUGS).toEqual([
      "interleaved-vigenere",
      "uefi-bootkit",
      "vllm-deepseek-streaming",
      "layout-config-recreation",
      "payments-pipeline-fix",
      "production-planning"
    ])
    expect(TBENCH_WORKBENCH_SMOKE_PRESET_SLUGS).toEqual([
      "db-wal-recovery",
      "nginx-request-logging",
      "sqlite-with-gcov",
      "llm-inference-batching-scheduler"
    ])
    expect(resolveTBenchWorkbenchPresetSlugs("all15")).toHaveLength(15)
  })

  it("never surfaces any sealed Ch. 247 confirm or vault holdout task", () => {
    const manifest = JSON.parse(fs.readFileSync(SPLITS_PATH, "utf8")) as {
      readonly splits: {
        readonly tb41_dev: ReadonlyArray<string>
        readonly tb41_confirm: ReadonlyArray<string>
        readonly tb41_vault: ReadonlyArray<string>
        readonly tb2_vault10_holdout: ReadonlyArray<string>
      }
    }
    const sealed = new Set([
      ...manifest.splits.tb41_confirm,
      ...manifest.splits.tb41_vault,
      ...manifest.splits.tb2_vault10_holdout
    ])
    const tb41Dev = new Set(manifest.splits.tb41_dev)

    for (const task of TBENCH_WORKBENCH_CURATED_TASKS) {
      expect(sealed.has(task.slug), `Sealed task leaked into workbench: ${task.slug}`).toBe(false)
      if (task.suite === "tb4") {
        expect(tb41Dev.has(task.slug), `TB4 task not in tb41_dev: ${task.slug}`).toBe(true)
      }
    }
  })

  it("parses /tbench, /bench, and bare tbench chat commands without hijacking prose", () => {
    expect(parseTBenchWorkbenchChatCommand("/tbench")).toEqual({ kind: "picker" })
    expect(parseTBenchWorkbenchChatCommand("/bench")).toEqual({ kind: "picker" })
    expect(parseTBenchWorkbenchChatCommand("tbench")).toEqual({ kind: "picker" })
    expect(parseTBenchWorkbenchChatCommand("  TBENCH  ")).toEqual({ kind: "picker" })

    expect(parseTBenchWorkbenchChatCommand("/tbench interleaved-vigenere")).toEqual({
      kind: "slash",
      normalizedCommand: "/tbench interleaved-vigenere"
    })
    expect(parseTBenchWorkbenchChatCommand("tbench interleaved-vigenere")).toEqual({
      kind: "slash",
      normalizedCommand: "/tbench interleaved-vigenere"
    })
    expect(parseTBenchWorkbenchChatCommand("tbench verify")).toEqual({
      kind: "slash",
      normalizedCommand: "/tbench verify"
    })
    expect(parseTBenchWorkbenchChatCommand("/tbench prewarm")).toEqual({
      kind: "prewarm",
      preset: "starter6"
    })
    expect(parseTBenchWorkbenchChatCommand("tbench prewarm smoke4")).toEqual({
      kind: "prewarm",
      preset: "smoke4"
    })
    expect(parseTBenchWorkbenchChatCommand("/tbench prewarm uefi-bootkit db-wal-recovery")).toEqual({
      kind: "prewarm",
      slugs: ["uefi-bootkit", "db-wal-recovery"]
    })

    // Normal prose starting with "tbench" must NOT trigger workbench interception
    expect(parseTBenchWorkbenchChatCommand("tbench is running slow today")).toBeNull()
    expect(parseTBenchWorkbenchChatCommand("hello world")).toBeNull()
    expect(findCuratedTBenchWorkbenchTask("uefi-bootkit")?.domain).toBe("Security")
  })

  it("formats a scannable picker markdown with warm/cold badges", () => {
    const md = formatTBenchWorkbenchPickerMarkdown({
      schema: TBENCH_WORKBENCH_CATALOG_SCHEMA,
      generatedAt: "2026-12-27T00:00:00.000Z",
      runtimeReady: true,
      runtimeEndpoint: "colima:oa-agent0",
      warmCount: 1,
      totalCount: 15,
      starterPresetSlugs: [...TBENCH_WORKBENCH_STARTER_PRESET_SLUGS],
      groups: [...TBENCH_WORKBENCH_GROUPS],
      tasks: TBENCH_WORKBENCH_CURATED_TASKS.map((t) => ({
        ...t,
        warmStatus: t.slug === "interleaved-vigenere" ? "warm" : "cold",
        envImageWarm: t.slug === "interleaved-vigenere",
        verifierImageWarm: t.slug === "interleaved-vigenere",
        ...(t.slug === "interleaved-vigenere" ? { imageSizeLabel: "215MB" } : {}),
        taskDirPresent: true
      }))
    })
    expect(md).toContain("## Terminal-Bench Workbench")
    expect(md).toContain("1/15")
    expect(md).toContain("/tbench interleaved-vigenere")
    expect(md).toContain("[WARM · 215MB]")
    expect(md).toContain("Daily Driver Preset")
  })
})
