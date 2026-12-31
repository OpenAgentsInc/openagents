export { noirHighContrastTheme } from "./noirThemes.ts";
export {
  autopilotSettingsSx,
  memorySx,
  panelSx,
  routinesSx,
} from "./autopilotPanelStyles.ts";
export {
  advanceStreamCursor,
  resolveRevealLength,
  stabilizeStreamingMarkdown,
  type SmoothStreamResult,
  useSmoothStreamText,
} from "./useSmoothStreamText.ts";

// Primitives
export { Switch, type SwitchProps } from "./Switch.tsx";
export { HairlineRow, type HairlineRowProps } from "./HairlineRow.tsx";
export { SectionHeader, type SectionHeaderProps } from "./SectionHeader.tsx";
export { EmptyState, type EmptyStateProps } from "./EmptyState.tsx";
export { FilterTabs, type FilterTabOption, type FilterTabsProps } from "./FilterTabs.tsx";
export { SearchInput, type SearchInputProps } from "./SearchInput.tsx";
export {
  ErrorBoundary,
  type ErrorBoundaryFallbackContext,
  type ErrorBoundaryProps,
  type ErrorBoundaryState,
  type ErrorBoundaryVariant,
  formatBoundaryError,
  formatBoundaryLog,
  haveResetKeysChanged,
} from "./ErrorBoundary.tsx";

// Agent inline cards
export {
  saveSecretToKeychain,
  SecretRequestCard,
  type SaveSecretResult,
  type SecretRequestCardProps,
  type SecretStoreWriter,
} from "./SecretRequestCard.tsx";
export {
  enableRoutineFromOffer,
  formatOfferScheduleLabel,
  OfferRoutineCard,
  type EnableRoutineOfferResult,
  type OfferRoutineCardProps,
  type RoutineUpsertWriter,
} from "./OfferRoutineCard.tsx";

// Autopilot settings panels
export { MemoryPanel, type MemoryPanelProps } from "./MemoryPanel.tsx";
export { RoutinesPanel, type RoutinesPanelProps } from "./RoutinesPanel.tsx";
export { PersonasPanel, type PersonasPanelProps } from "./PersonasPanel.tsx";
export { AuditLogPanel, type AuditLogPanelProps } from "./AuditLogPanel.tsx";

// Core Chat components
export {
  ChatMarkdown,
  type ChatFileLinkTarget,
  type ChatMarkdownProps,
  type ChatMarkdownVariant,
} from "./ChatMarkdown.tsx";
export {
  AskQuestionCard,
  AssistantTimelineRow,
  InterruptedBanner,
  TimelineMessages,
  TodoProgressCard,
  UserTimelineRow,
  WorkLogGroup,
  type TimelineMessage,
  type TimelineMessagePart,
  type TimelineMessagesDomProps,
  type TimelineMessagesProps,
} from "./TimelineMessages.tsx";
export {
  ComposerContextStrip,
  HeaderProjectPicker,
  HeaderWorkspaceControls,
  type ComposerContextChip,
  type ComposerContextStripProps,
  type HeaderProjectPickerProps,
  type HeaderWorkspaceControlsProps,
  type ProjectEntry,
  type QueuedPromptEntry,
} from "./ComposerContextStrip.tsx";
export {
  ComposerModelEffortPicker,
  EffortGlyph,
  type ComposerModelEffortPickerProps,
} from "./ComposerModelEffortPicker.tsx";
export {
  ChatComposer,
  type ChatComposerContractProps,
  type ChatComposerProps,
  type ComposerSlashCommand,
} from "./ChatComposer.tsx";
