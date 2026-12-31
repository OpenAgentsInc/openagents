// Shared Nitro UI touch primitive
export { NativePressable, type NativePressableProps } from "./NativePressable.tsx";

// Core primitives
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
  applyMaskedSecretEdit,
  saveNativeSecretToKeychain,
  SecretRequestCard,
  type NativeSecretStoreWriter,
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

// Cross-platform chat strips
export {
  ComposerContextStrip,
  type ComposerContextChip,
  type ComposerContextStripProps,
  type QueuedPromptEntry,
} from "./ComposerContextStrip.tsx";
