import type { TuiSceneDefinition } from "./workerTypes.ts"
import { claudeCatalogAScenes } from "./scenes/claudeCatalogA.ts"
import { claudeCatalogBScenes } from "./scenes/claudeCatalogB.ts"
import { codexCatalogAScenes } from "./scenes/codexCatalogA.ts"
import { codexCatalogBScenes } from "./scenes/codexCatalogB.ts"
import { managementAndSafetyModalScenes } from "./scenes/managementAndSafetyModals.ts"
import { pickersAndSearchModalScenes } from "./scenes/pickersAndSearchModals.ts"
import { shellAndTranscriptScenes } from "./scenes/shellAndTranscript.ts"
import { walletModalScenes } from "./scenes/walletModalScene.ts"

export const ALL_TUI_SCENES: ReadonlyArray<TuiSceneDefinition<Record<string, unknown>>> = [
  ...shellAndTranscriptScenes,
  ...pickersAndSearchModalScenes,
  ...managementAndSafetyModalScenes,
  ...walletModalScenes,
  ...codexCatalogAScenes,
  ...codexCatalogBScenes,
  ...claudeCatalogAScenes,
  ...claudeCatalogBScenes
]

export const TUI_SCENE_MAP: ReadonlyMap<string, TuiSceneDefinition<Record<string, unknown>>> =
  new Map(ALL_TUI_SCENES.map((scene) => [scene.id, scene]))
