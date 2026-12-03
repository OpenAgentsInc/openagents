// Firm reason: 6 (Thin compatibility re-export from @openagentsinc/agent #14325).
import {
  createLocalModelController as createAgentLocalModelController,
  type LocalModelController as AgentLocalModelController,
  type LocalModelControllerDeps as AgentLocalModelControllerDeps,
  type LocalModelPrefsSlice
} from "@openagentsinc/agent/sidecars/localModelController.ts"
import type { DesktopPrefs } from "../storage.ts"

export type { LocalModelPrefsSlice }
export type LocalModelControllerDeps = AgentLocalModelControllerDeps<DesktopPrefs>
export type LocalModelController = AgentLocalModelController<DesktopPrefs>
export const createLocalModelController: (
  deps: LocalModelControllerDeps
) => LocalModelController = createAgentLocalModelController
