/**
 * Shared TypeScript contract for `#capabilities/tbench` subpath imports.
 *
 * Resolved to `tbench.disabled.ts` under default (v0.2 `local-psionic`) conditions
 * and `tbench.live.ts` under `--conditions=psionic-dev-tbench` (dev / `test:dev` / `test:cloud`).
 */
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import type { ComposerTBenchTaskOption } from "@openagentsinc/shared/composer-tbench.ts"
import type {
  PsionicTBenchController,
  PsionicTBenchControllerOptions
} from "../chat/tbench.ts"
import type {
  ContainerSelftestTelemetryTracker,
  ContainerTacticProfile,
  collectContainerVerificationEvidence,
  computeElapsedFraction,
  evaluateContainerPhaseTactic,
  evaluateDeterministicWrapUpSignal,
  judgeContainerRequirementsWithDedup,
  parseContainerTacticProfile,
  parseTurnBudgetMsFromEnv,
  tacticEnablesHybridDelegate,
  tacticEnablesPhaseEffort,
  tacticEnablesVerifyRepair
} from "../systemone/containerTactics.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"

export type TBenchControllerLike = Pick<
  PsionicTBenchController,
  | "listAutocompleteTasks"
  | "getFooterBadge"
  | "getActiveSession"
  | "stopActiveSession"
  | "executeSlashCommand"
  | "verifyActiveSession"
>

export interface ContainerExtraToolsBundle {
  readonly readImageTool?: WorkspaceTool | undefined
  readonly logsTool?: WorkspaceTool | undefined
  readonly vncScreenshotTool?: WorkspaceTool | undefined
  readonly vncActionTool?: WorkspaceTool | undefined
}

export interface TBenchAutocompleteItem {
  readonly label: string
  readonly detail: string
  readonly replacement: string
  readonly replaceStart: number
  readonly replaceEnd: number
  readonly submitImmediately: boolean
}

export interface TBenchCapabilities {
  readonly tbenchEnabled: boolean
  readonly readImageToolName: string
  readonly visualCaptureToolName: string
  readonly visualActionToolName: string
  readonly DEFAULT_CONTAINER_TACTIC_PROFILE: ContainerTacticProfile
  readonly CONTAINER_FINALIZE_CUE: string
  readonly CONTAINER_SUPPRESS_TMP_SELFTEST_CUE: string
  readonly formatVncBridgePromptLine: (
    vnc: NonNullable<SessionContainerBinding["vnc"]>
  ) => string | undefined
  readonly formatVisualToolLedgerAction: (
    toolName: string,
    kindArg?: string | undefined
  ) => string | undefined
  readonly wrapWorkspaceToolsForContainer: (
    tools: ReadonlyArray<WorkspaceTool>,
    getBinding: () => SessionContainerBinding | null
  ) => ReadonlyArray<WorkspaceTool>
  readonly createContainerExtraTools: (
    getBinding: () => SessionContainerBinding | null
  ) => ContainerExtraToolsBundle
  readonly resetContainerBashSpillCounter: (sessionKey?: string) => void
  readonly createTBenchController: (
    options: PsionicTBenchControllerOptions
  ) => TBenchControllerLike
  readonly buildTBenchAutocompleteItems: (
    inputText: string,
    tbenchTasks: ReadonlyArray<ComposerTBenchTaskOption> | undefined,
    limit: number,
    scoreFn: (candidate: string, rawQuery: string) => number | null
  ) => ReadonlyArray<TBenchAutocompleteItem> | undefined
  readonly createSelftestTelemetryTracker: () => ContainerSelftestTelemetryTracker
  readonly parseContainerTacticProfile: typeof parseContainerTacticProfile
  readonly parseTurnBudgetMsFromEnv: typeof parseTurnBudgetMsFromEnv
  readonly computeElapsedFraction: typeof computeElapsedFraction
  readonly tacticEnablesPhaseEffort: typeof tacticEnablesPhaseEffort
  readonly tacticEnablesVerifyRepair: typeof tacticEnablesVerifyRepair
  readonly tacticEnablesHybridDelegate: typeof tacticEnablesHybridDelegate
  readonly evaluateContainerPhaseTactic: typeof evaluateContainerPhaseTactic
  readonly evaluateDeterministicWrapUpSignal: typeof evaluateDeterministicWrapUpSignal
  readonly collectContainerVerificationEvidence: typeof collectContainerVerificationEvidence
  readonly judgeContainerRequirementsWithDedup: typeof judgeContainerRequirementsWithDedup
}

export interface TBenchUiCapabilities {
  readonly tbenchEnabled: boolean
  readonly formatVisualToolLedgerAction: TBenchCapabilities["formatVisualToolLedgerAction"]
  readonly buildTBenchAutocompleteItems: TBenchCapabilities["buildTBenchAutocompleteItems"]
  readonly loadTBenchCapabilities: () => Promise<TBenchCapabilities>
}
