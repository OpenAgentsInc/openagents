/**
 * Layer 7 — Pure imperative `@opentui/core@0.9.18` `split-footer` (`classic`) subsystem.
 * Adapted from `anomalyco/opencode` (`packages/tui/src/mini/*` @ `611984b651`, MIT).
 */
export {
  SplitFooterController,
  buildSplitFooterRendererInit,
  buildSplitFooterWelcomeSplash,
  shutdownSplitFooterRenderer,
  transitionRendererScreenMode,
  type ScreenModeControllableRenderer,
  type SplitFooterControllerOptions,
  type SplitFooterHistoryItem,
  type SplitFooterRendererInit
} from "./lifecycle.ts"
export {
  SplitFooterScrollbackStream,
  coalesceSplitFooterCommit,
  commitProgressiveMarkdownBlocks,
  sameSplitFooterEntryGroup,
  splitFooterEntryGroupKey,
  type SplitFooterCommit,
  type SplitFooterCommitPhase,
  type SplitFooterScrollbackStreamOptions
} from "./scrollbackStream.ts"
export {
  StickyFooterController,
  renderSplitFooterProvenancePills,
  renderSplitFooterVoiceIndicator,
  type StickyFooterRefs,
  type StickyFooterStateProbes
} from "./stickyFooter.ts"
