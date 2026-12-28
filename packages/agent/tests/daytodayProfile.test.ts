import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  evaluateDayToDayProfileGate,
  loadDayToDayProfileSettings,
  loadPersistedDayToDayState,
  savePersistedDayToDayState
} from "../src/psionic-engine/zeratul/daytodayProfile.ts"

const tempDirs: Array<string> = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-daytoday-profile-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("daytodayProfile ReAnchor gating & persistence", () => {
  const profilesDir = path.resolve(
    import.meta.dirname,
    "../../../apps/psionic-code/plugins/first-party/oa-daytoday-dev/profiles"
  )

  it("loads all 3 content-addressed DecisionSettingsArtifactV1 profiles from disk", () => {
    const frugal = loadDayToDayProfileSettings("frugal", { profilesDir })
    const balanced = loadDayToDayProfileSettings("balanced", { profilesDir })
    const maxSpeed = loadDayToDayProfileSettings("max-speed", { profilesDir })

    expect(frugal.source).toBe("artifact")
    expect(balanced.source).toBe("artifact")
    expect(maxSpeed.source).toBe("artifact")
    expect(frugal.artifactDigest).toMatch(/^[a-f0-9]{64}$/)
    expect(balanced.artifactDigest).toMatch(/^[a-f0-9]{64}$/)
    expect(maxSpeed.artifactDigest).toMatch(/^[a-f0-9]{64}$/)
    expect(frugal.escalateS2Threshold).toBeGreaterThan(balanced.escalateS2Threshold)
    expect(balanced.escalateS2Threshold).toBeGreaterThan(maxSpeed.escalateS2Threshold)
  })

  it("gates neural 4-way probabilities across frugal, balanced, and max-speed", () => {
    // Borderline turn: p(S2) = 0.50 -> frugal stays S1_LOCAL_FAST, balanced escalates to Neon, max-speed escalates
    const probs = {
      S1_LOCAL_FAST: 0.5,
      S1_SURVEY_THEN_S2_NEON: 0.35,
      S2_CARBON_DEEP: 0.1,
      S2_MULTI_WORKTREE_EPIC: 0.05
    }

    const frugalDecision = evaluateDayToDayProfileGate({
      configuredProfile: "frugal",
      budgetBand: "OK",
      neuralProbabilities: probs,
      fallbackClass: "neon_standard",
      profilesDir
    })
    expect(frugalDecision.source).toBe("neural_reanchor")
    expect(frugalDecision.shouldEscalateS2).toBe(false)
    expect(frugalDecision.escalationClass).toBe("local_fast")

    const balancedDecision = evaluateDayToDayProfileGate({
      configuredProfile: "balanced",
      budgetBand: "OK",
      neuralProbabilities: probs,
      fallbackClass: "local_fast",
      profilesDir
    })
    expect(balancedDecision.source).toBe("neural_reanchor")
    expect(balancedDecision.shouldEscalateS2).toBe(true)
    expect(balancedDecision.escalationClass).toBe("neon_standard")
  })

  it("auto-swaps max-speed -> frugal at SOFT_85_CONSERVE and hard-stops S2 at HARD_100_STOP", () => {
    const probs = {
      S1_LOCAL_FAST: 0.45,
      S1_SURVEY_THEN_S2_NEON: 0.4,
      S2_CARBON_DEEP: 0.1,
      S2_MULTI_WORKTREE_EPIC: 0.05
    }

    const conserved = evaluateDayToDayProfileGate({
      configuredProfile: "max-speed",
      budgetBand: "SOFT_85_CONSERVE",
      neuralProbabilities: probs,
      fallbackClass: "neon_standard",
      profilesDir
    })
    expect(conserved.effectiveProfile).toBe("frugal")
    expect(conserved.autoConserved).toBe(true)
    expect(conserved.shouldEscalateS2).toBe(false)

    const hardStop = evaluateDayToDayProfileGate({
      configuredProfile: "max-speed",
      budgetBand: "HARD_100_STOP",
      neuralProbabilities: {
        S1_LOCAL_FAST: 0.01,
        S1_SURVEY_THEN_S2_NEON: 0.1,
        S2_CARBON_DEEP: 0.89,
        S2_MULTI_WORKTREE_EPIC: 0.0
      },
      fallbackClass: "carbon_deep",
      profilesDir
    })
    expect(hardStop.source).toBe("budget_hard_stop")
    expect(hardStop.shouldEscalateS2).toBe(false)
    expect(hardStop.escalationClass).toBe("local_fast")
  })

  it("falls back deterministically when :8094 neural probabilities are unavailable", () => {
    const fallbackCarbon = evaluateDayToDayProfileGate({
      configuredProfile: "balanced",
      budgetBand: "OK",
      neuralProbabilities: undefined,
      fallbackClass: "carbon_deep",
      profilesDir
    })
    expect(fallbackCarbon.source).toBe("deterministic_fallback")
    expect(fallbackCarbon.shouldEscalateS2).toBe(true)
    expect(fallbackCarbon.escalationClass).toBe("carbon_deep")

    const fallbackLocal = evaluateDayToDayProfileGate({
      configuredProfile: "balanced",
      budgetBand: "OK",
      neuralProbabilities: undefined,
      fallbackClass: "local_fast",
      profilesDir
    })
    expect(fallbackLocal.source).toBe("deterministic_fallback")
    expect(fallbackLocal.shouldEscalateS2).toBe(false)
    expect(fallbackLocal.escalationClass).toBe("local_fast")
  })

  it("persists and reloads Day-to-Day profile & budget state atomically", () => {
    const homeDir = makeTempDir()
    const initial = loadPersistedDayToDayState({ homeDir })
    expect(initial.profile).toBe("balanced")
    expect(initial.budgetUsd).toBe(25)

    const saved = savePersistedDayToDayState(
      { profile: "max-speed", budgetUsd: 100.5 },
      { homeDir }
    )
    expect(saved.profile).toBe("max-speed")
    expect(saved.budgetUsd).toBe(100.5)

    const reloaded = loadPersistedDayToDayState({ homeDir })
    expect(reloaded.profile).toBe("max-speed")
    expect(reloaded.budgetUsd).toBe(100.5)
  })
})
