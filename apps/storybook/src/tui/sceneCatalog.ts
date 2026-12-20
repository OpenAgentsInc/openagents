import type { TuiSceneDefinition } from "./workerTypes.ts"
import { managementAndSafetyModalScenes } from "./scenes/managementAndSafetyModals.ts"
import { pickersAndSearchModalScenes } from "./scenes/pickersAndSearchModals.ts"
import { shellAndTranscriptScenes } from "./scenes/shellAndTranscript.ts"

export const ALL_TUI_SCENES: ReadonlyArray<TuiSceneDefinition<Record<string, unknown>>> = [
  ...shellAndTranscriptScenes,
  ...pickersAndSearchModalScenes,
  ...managementAndSafetyModalScenes
]

export const TUI_SCENE_MAP: ReadonlyMap<string, TuiSceneDefinition<Record<string, unknown>>> =
  new Map(ALL_TUI_SCENES.map((scene) => [scene.id, scene]))
