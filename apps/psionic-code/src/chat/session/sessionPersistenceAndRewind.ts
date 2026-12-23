/**
 * Thin `ChatSession` skill-catalog adapter over `@openagentsinc/agent/psionic-engine/compaction/sessionRewindAndInlineTools.ts`.
 */
import {
  executeChatSessionForkToTranscript,
  executeChatSessionRestoreCore,
  executeChatSessionRewindCore,
  executeChatSessionRewindCoreEffect,
  parsePersistedInlineToolsJson,
  syncChatSessionMicroCompactWithHistory
} from "@openagentsinc/agent/psionic-engine/compaction/sessionRewindAndInlineTools.ts"
import type * as Effect from "effect/Effect"
import { makeTaskId } from "../../contracts/ids.ts"
import type { DiscoveredSkillEntry } from "../../skills/discovery.ts"
import type { TodoStore } from "../../tools/extraTools.ts"
import {
  syncSkillCatalogTrackerWithHistory,
  type SkillCatalogSessionTracker
} from "../turnSkillsPipeline.ts"
import type { DirtyCheckoutConflictError, TurnRewindResult } from "../turnSnapshots.ts"

export {
  executeChatSessionForkToTranscript,
  parsePersistedInlineToolsJson,
  syncChatSessionMicroCompactWithHistory
}

export function executeChatSessionRewind(
  input: Omit<
    Parameters<typeof executeChatSessionRewindCore>[0],
    "syncSkillCatalogWithSurvivingHistory"
  > & {
    readonly homeDir: string | undefined
    readonly skills: ReadonlyArray<DiscoveredSkillEntry>
    readonly skillCatalogTracker: SkillCatalogSessionTracker
  }
): TurnRewindResult {
  return executeChatSessionRewindCore({
    ...input,
    syncSkillCatalogWithSurvivingHistory: (survivingHistory, turnIndex) => {
      syncSkillCatalogTrackerWithHistory(
        input.skillCatalogTracker,
        input.skills,
        survivingHistory,
        {
          homeDir: input.homeDir,
          turnIndex
        }
      )
    }
  })
}

export function executeChatSessionRewindEffect(
  input: Omit<
    Parameters<typeof executeChatSessionRewindCoreEffect>[0],
    "syncSkillCatalogWithSurvivingHistory"
  > & {
    readonly homeDir: string | undefined
    readonly skills: ReadonlyArray<DiscoveredSkillEntry>
    readonly skillCatalogTracker: SkillCatalogSessionTracker
  }
): Effect.Effect<TurnRewindResult, DirtyCheckoutConflictError> {
  return executeChatSessionRewindCoreEffect({
    ...input,
    syncSkillCatalogWithSurvivingHistory: (survivingHistory, turnIndex) => {
      syncSkillCatalogTrackerWithHistory(
        input.skillCatalogTracker,
        input.skills,
        survivingHistory,
        {
          homeDir: input.homeDir,
          turnIndex
        }
      )
    }
  })
}

export function executeChatSessionRestore(
  input: Omit<
    Parameters<typeof executeChatSessionRestoreCore>[0],
    "todoStore" | "makeTodoId" | "syncSkillCatalogWithRestoredHistory"
  > & {
    readonly homeDir: string | undefined
    readonly skills: ReadonlyArray<DiscoveredSkillEntry>
    readonly skillCatalogTracker: SkillCatalogSessionTracker
    readonly todoStore: TodoStore
  }
): void {
  executeChatSessionRestoreCore({
    ...input,
    todoStore: input.todoStore,
    makeTodoId: makeTaskId,
    syncSkillCatalogWithRestoredHistory: (restoredHistory, turnIndex) => {
      syncSkillCatalogTrackerWithHistory(input.skillCatalogTracker, input.skills, restoredHistory, {
        homeDir: input.homeDir,
        turnIndex
      })
    }
  })
}
