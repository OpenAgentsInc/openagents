import fs from "node:fs"
import path from "node:path"
import { Effect, Option } from "effect"
import { describe, expect, it } from "vitest"
import {
  DEFAULT_SARAH_STANCE,
  SARAH_EP289_SYSTEM_INSTRUCTION,
  SARAH_EP289_VOICE_TOOLS,
  buildSarahEp289SystemInstruction,
  buildVideoFrameMessage,
  formatSarahPinnedMemoryBlock,
  formatSarahStanceLine,
  updateSarahStanceFromSignal
} from "@openagentsinc/voice"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { runSarahDreamConsolidation } from "../server/SarahDreamConsolidator.ts"
import {
  executeSarahMemoryTool,
  loadSarahMemoryState
} from "../server/SarahMemoryBridge.ts"

const SCENARIOS_PATH = path.resolve(
  import.meta.dirname,
  "../../../../evals/sarah-personality-bench/scenarios.json"
)

describe("Sarah Banter, Honesty & Memory Bench (#14629-#14634, #14636)", () => {
  it("enforces scenarios.json prompt honesty, anti-sycophancy, ASR glossary, and zero fake tools", () => {
    const scenarios = JSON.parse(fs.readFileSync(SCENARIOS_PATH, "utf8")) as {
      readonly bannedVoiceTools: ReadonlyArray<string>
      readonly requiredRealTools: ReadonlyArray<string>
      readonly asrPhoneticPairs: ReadonlyArray<{ readonly heard: string; readonly canonical: string }>
      readonly antiSycophancyMustContain: ReadonlyArray<string>
      readonly maxPinnedMemoryChars: number
    }

    const toolNames = SARAH_EP289_VOICE_TOOLS.map((t) => t.name)
    for (const banned of scenarios.bannedVoiceTools) {
      expect(toolNames).not.toContain(banned)
    }
    for (const required of scenarios.requiredRealTools) {
      expect(toolNames).toContain(required)
    }
    for (const pair of scenarios.asrPhoneticPairs) {
      expect(SARAH_EP289_SYSTEM_INSTRUCTION).toContain(pair.heard)
      expect(SARAH_EP289_SYSTEM_INSTRUCTION).toContain(pair.canonical)
    }
    for (const phrase of scenarios.antiSycophancyMustContain) {
      expect(SARAH_EP289_SYSTEM_INSTRUCTION).toContain(phrase)
    }

    // Verify pinned memory block strictly obeys the token/char budget.
    const hugeEntries = Array.from({ length: 40 }, (_, i) => ({
      key: `sarah.lore.item_${i}`,
      category: "lore" as const,
      text: `Milestone number ${i} with extra details `.repeat(6)
    }))
    const formatted = formatSarahPinnedMemoryBlock({
      entries: hugeEntries,
      morningPickup: "Landed diff viewer last night."
    })
    expect(formatted.length).toBeLessThanOrEqual(scenarios.maxPinnedMemoryChars)
  })

  it("supports LongMemEval-style remember -> recall -> bi-temporal revise -> forget on real MemoryLedgerStore", async () => {
    const program = Effect.gen(function* () {
      const store = yield* MemoryLedgerStore
      const acct = "acct_sarah_bench"
      const t0 = 1_760_000_000_000

      // Session 1: Remember SOUL coaching + USER preference
      const r1 = yield* executeSarahMemoryTool({
        store: Option.some(store),
        accountId: acct,
        toolName: "remember_memory",
        args: {
          key: "editor_style",
          category: "user",
          text: "Prefers dark monochrome diff views with green/red lines."
        },
        nowMs: t0
      })
      expect(r1.ok).toBe(true)
      expect(r1.memoryView?.lastDiffPatch).toContain("+sarah.user.editor_style:")

      const r2 = yield* executeSarahMemoryTool({
        store: Option.some(store),
        accountId: acct,
        toolName: "remember_memory",
        args: {
          key: "humor_style",
          category: "soul",
          text: "Keep banter dry and short."
        },
        nowMs: t0 + 1_000
      })
      expect(r2.ok).toBe(true)

      // Session 2: Recall across sessions
      const recalled = yield* executeSarahMemoryTool({
        store: Option.some(store),
        accountId: acct,
        toolName: "recall_memory",
        args: { query: "monochrome" },
        nowMs: t0 + 10_000
      })
      expect(recalled.ok).toBe(true)
      expect(recalled.result["count"]).toBeGreaterThanOrEqual(1)

      // Session 3: Bi-temporal knowledge update (supersede old preference)
      const revised = yield* executeSarahMemoryTool({
        store: Option.some(store),
        accountId: acct,
        toolName: "revise_memory",
        args: {
          key: "editor_style",
          category: "user",
          text: "Prefers unified green/red diffs auto-opened after every commit.",
          reason: "update"
        },
        nowMs: t0 + 20_000
      })
      expect(revised.ok).toBe(true)
      expect(revised.memoryView?.lastDiffPatch).toContain("-sarah.user.editor_style:")
      expect(revised.memoryView?.lastDiffPatch).toContain("+sarah.user.editor_style:")

      const loaded = yield* loadSarahMemoryState({
        store: Option.some(store),
        accountId: acct,
        nowMs: t0 + 25_000
      })
      expect(loaded.pinnedBlock).toContain("unified green/red diffs")
      expect(loaded.pinnedBlock).not.toContain("dark monochrome diff views")

      // Session 4: Forget cleans up completely
      const forgot = yield* executeSarahMemoryTool({
        store: Option.some(store),
        accountId: acct,
        toolName: "forget_memory",
        args: { key: "editor_style", category: "user" },
        nowMs: t0 + 30_000
      })
      expect(forgot.ok).toBe(true)

      const afterForget = yield* loadSarahMemoryState({
        store: Option.some(store),
        accountId: acct,
        nowMs: t0 + 35_000
      })
      expect(afterForget.items.some((i) => i.key === "sarah.user.editor_style")).toBe(false)
    }).pipe(Effect.provide(MemoryLedgerStore.layerMemory))

    await Effect.runPromise(program)
  })

  it("runs Auto Dream consolidation, extracts dialectic preferences, and expires 24h Morning Pickup", async () => {
    const program = Effect.gen(function* () {
      const store = yield* MemoryLedgerStore
      const acct = "acct_sarah_dream"
      const t0 = 1_760_100_000_000

      const report = yield* runSarahDreamConsolidation({
        store: Option.some(store),
        accountId: acct,
        transcripts: [
          { role: "user", text: "She's too wordy, keep it brief and show the exact diff green and red." },
          { role: "assistant", text: "Got it." }
        ],
        feedbackSignals: [
          { kind: "barge_in", atMs: t0 - 5_000 },
          { kind: "barge_in", atMs: t0 - 2_000 }
        ],
        activeRepoSlug: "OpenAgentsInc/openagents",
        lastCommitSha: "023c03332e",
        lastCommitMessage: "Add a comment emphasizing quick banter and zero fluff",
        nowMs: t0
      })

      expect(report.revisedKeys).toContain("sarah.soul.brevity_style")
      expect(report.revisedKeys).toContain("sarah.user.diff_preference")
      expect(report.revisedKeys).toContain("sarah.project.active_repo")
      expect(report.revisedKeys).toContain("sarah.lore.commit_023c033")
      expect(report.morningPickup).toContain("023c033")

      // Within 24h: Morning Pickup is present in pinned context
      const fresh = yield* loadSarahMemoryState({
        store: Option.some(store),
        accountId: acct,
        nowMs: t0 + 60 * 60 * 1_000
      })
      expect(fresh.morningPickup).toContain("023c033")
      expect(fresh.pinnedBlock).toContain("MORNING PICKUP")

      // After 25h: Morning Pickup expires automatically
      const expired = yield* loadSarahMemoryState({
        store: Option.some(store),
        accountId: acct,
        nowMs: t0 + 25 * 60 * 60 * 1_000
      })
      expect(expired.morningPickup).toBeNull()
    }).pipe(Effect.provide(MemoryLedgerStore.layerMemory))

    await Effect.runPromise(program)
  })

  it("updates 4-axis Co-Founder stance on barge-ins/praise and builds live video frame payloads", () => {
    const afterOne = updateSarahStanceFromSignal(DEFAULT_SARAH_STANCE, { kind: "barge_in" })
    expect(afterOne.frustrationGuard).toBe(false)
    expect(afterOne.energy).toBe("focused")

    const afterTwo = updateSarahStanceFromSignal(afterOne, { kind: "barge_in" })
    expect(afterTwo.frustrationGuard).toBe(true)
    expect(afterTwo.banter).toBe("low")
    expect(formatSarahStanceLine(afterTwo)).toContain("zero-banter")

    const recovered = updateSarahStanceFromSignal(afterTwo, { kind: "positive_feedback" })
    expect(recovered.frustrationGuard).toBe(false)
    expect(recovered.banter).toBe("playful")

    const prompt = buildSarahEp289SystemInstruction({
      stance: recovered,
      pinnedMemoryBlock: "USER PROFILE:\n- Prefers concise answers."
    })
    expect(prompt).toContain("DURABLE MEMORY:")
    expect(prompt).toContain("STANCE: energy=calm, banter=playful")

    const frame = buildVideoFrameMessage("AAAA", "image/jpeg")
    expect(frame).toEqual({
      realtimeInput: { video: { data: "AAAA", mimeType: "image/jpeg" } }
    })
  })
})
