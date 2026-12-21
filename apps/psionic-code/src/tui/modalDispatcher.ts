/**
 * Unified modal stack coordinator and Wave 3 modal dispatcher facade (`TC-02`).
 *
 * Decomposed into clean topical modules under `./modalDispatcher/*`:
 * - `./modalDispatcher/lazyModalRegistryAndCoordinator.ts`: lazy modal loader registry,
 *   `RenderSlot`-backed modal stack coordinator, settings/hook persistence helpers, and types
 * - `./modalDispatcher/wave3ConfigModelAndCoreModals.ts`: safety guards and core config/model/
 *   permissions/tasks/diff/copy/resume/context/doctor modal mounters
 * - `./modalDispatcher/wave3ExtensionAndWorkspaceModals.ts`: extension, workspace, wallet,
 *   team, search, style, and prompt modal mounters + `createWave3ModalDispatcher`
 * - `./modalDispatcher/overlayPickerController.ts`: fullscreen non-stack pickers and transcript
 *   search overlay controller
 */
export {
  WAVE3_MODAL_IDS,
  createChatAppModalCoordinator,
  createSearchablePickerModalDescriptor,
  getLoadedModalModuleKeys,
  persistHooksToSettingsByScope,
  persistSettingsPatchToScope,
  preloadAllModalModules,
  resetModalModuleCacheForTests,
  resolveScopeSettingsFilePath,
  type ChatAppModalCoordinator,
  type ModalCustomRenderer,
  type OpenModalOptions,
  type SafetyGuardId,
  type Wave3ModalDispatcher,
  type Wave3ModalDispatcherDeps,
  type Wave3ModalId
} from "./modalDispatcher/lazyModalRegistryAndCoordinator.ts"

export {
  createWave3ModalDispatcher,
  promptQuestionModal,
  promptTrustDialog
} from "./modalDispatcher/wave3ExtensionAndWorkspaceModals.ts"

export {
  createOverlayPickerController,
  type OverlayPickerController,
  type OverlayPickerControllerDeps
} from "./modalDispatcher/overlayPickerController.ts"
