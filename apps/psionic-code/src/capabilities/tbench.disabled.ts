/**
 * Disabled `#capabilities/tbench` adapter shipped in Psionic Code v0.2 (`local-psionic`).
 *
 * CRITICAL: Uses `import type` ONLY — zero runtime imports of `tbench.ts`,
 * `containerTools.ts`, `containerTactics.ts`, `@openagentsinc/agent/q/tbench/*`,
 * or `@openagentsinc/shared/composer-tbench.ts`, enabling 0-byte Bun DCE.
 */
import * as Effect from "effect/Effect"
import type {
  ContainerPhaseDecision,
  ContainerSelftestTelemetryTracker,
  ContainerVerificationEvidence,
  ContainerVerifyJudgeResult,
  DeterministicWrapUpSignal
} from "../systemone/containerTactics.ts"
import type { TBenchCapabilities, TBenchControllerLike } from "./tbench.types.ts"

const NOOP_TBENCH_CONTROLLER: TBenchControllerLike = {
  listAutocompleteTasks() {
    return []
  },
  getFooterBadge() {
    return undefined
  },
  getActiveSession() {
    return null
  },
  async stopActiveSession() {
    return null
  },
  async executeSlashCommand() {
    return {
      kind: "error",
      ok: false,
      subcommand: "status",
      error: "Terminal-Bench (/bench) is dev-only and not included in Psionic Code v0.2."
    }
  },
  async verifyActiveSession() {
    return null
  }
}

function createNoopSelftestTracker(): ContainerSelftestTelemetryTracker {
  const emptySnap = {
    filesEdited: [] as ReadonlyArray<string>,
    editCountsByFile: {} as Readonly<Record<string, number>>,
    hasRunSelfTest: false,
    latestTestOutput: undefined as string | undefined,
    selftestScriptsWritten: 0,
    selftestPasses: 0,
    roundsSinceLastAppEdit: 0,
    consecutiveIdenticalSelftestFailures: 0,
    suppressTmpSelftestUntilAppEdit: false
  }
  return {
    recordRound() {},
    markSuppressTmpSelftestUntilAppEdit() {},
    snapshot() {
      return emptySnap
    }
  } as unknown as ContainerSelftestTelemetryTracker
}

export const tbenchCapabilities: TBenchCapabilities = {
  tbenchEnabled: false,
  readImageToolName: "read_image",
  visualCaptureToolName: "disabled_visual_capture",
  visualActionToolName: "disabled_visual_input",
  DEFAULT_CONTAINER_TACTIC_PROFILE: "off",
  CONTAINER_FINALIZE_CUE: "",
  CONTAINER_SUPPRESS_TMP_SELFTEST_CUE: "",

  formatVncBridgePromptLine() {
    return undefined
  },

  formatVisualToolLedgerAction() {
    return undefined
  },

  wrapWorkspaceToolsForContainer(tools) {
    return tools
  },

  createContainerExtraTools() {
    return {}
  },

  resetContainerBashSpillCounter() {
    // no-op in local-psionic v0.2
  },

  createTBenchController() {
    return NOOP_TBENCH_CONTROLLER
  },

  buildTBenchAutocompleteItems() {
    return undefined
  },

  createSelftestTelemetryTracker() {
    return createNoopSelftestTracker()
  },

  parseContainerTacticProfile() {
    return "off"
  },

  parseTurnBudgetMsFromEnv() {
    return undefined
  },

  computeElapsedFraction() {
    return 0
  },

  tacticEnablesPhaseEffort() {
    return false
  },

  tacticEnablesVerifyRepair() {
    return false
  },

  tacticEnablesHybridDelegate() {
    return false
  },

  evaluateContainerPhaseTactic() {
    const decision = {
      recommendedEffort: "low",
      pivotToEdit: false,
      editThrash: false,
      needsFullSelftest: false,
      selftestThrash: false,
      wrapUpTrigger: "none",
      pivotToEditProb: 0,
      editThrashProb: 0,
      needsFullSelftestProb: 0,
      selftestThrashProb: 0,
      fallback: true,
      latencyMs: 0
    } as unknown as ContainerPhaseDecision
    return Effect.succeed(decision)
  },

  evaluateDeterministicWrapUpSignal() {
    return {
      selftestThrash: false,
      wrapUpTrigger: "none"
    } as unknown as DeterministicWrapUpSignal
  },

  async collectContainerVerificationEvidence() {
    return {
      containerWorkdir: "/app",
      modifiedFiles: [],
      syntaxChecks: [],
      diffOrCodeExcerpt: "",
      latestSelfTestOutput: "",
      collectedAt: new Date().toISOString()
    } as unknown as ContainerVerificationEvidence
  },

  judgeContainerRequirementsWithDedup() {
    const result = {
      verdicts: [],
      failedRequirements: [],
      allSatisfied: true,
      shouldRepair: false,
      shouldEscalateDiagnose: false,
      escalateProbability: 0,
      fallback: true,
      latencyMs: 0
    } as unknown as ContainerVerifyJudgeResult
    return Effect.succeed({
      result,
      skippedDuplicate: true,
      diffHash: ""
    })
  }
}
