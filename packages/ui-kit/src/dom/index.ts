export {
  NOIR_COLORBLIND_DIFF_THEMES,
  NOIR_PRESET_THEMES,
  NOIR_SCOPED_SUB_THEMES,
  applyGeneratedThemeToElement,
  applyGeneratedThemeToStyle,
  extractStylexVarName,
  getNoirColorblindDiffTheme,
  getNoirPresetTheme,
  getNoirScopedSubTheme,
  noirColorblindDiffTheme,
  noirDarkHcElevatedTheme,
  noirDarkHcFocusTheme,
  noirDarkHcMenuTheme,
  noirDarkHcSelectedTheme,
  noirDarkHcSidebarTheme,
  noirDarkHcSubTheme,
  noirDarkTheme,
  noirElevatedTheme,
  noirFocusTheme,
  noirHighContrastColorblindDiffTheme,
  noirHighContrastTheme,
  noirLightColorblindDiffTheme,
  noirLightElevatedTheme,
  noirLightFocusTheme,
  noirLightHcElevatedTheme,
  noirLightHcFocusTheme,
  noirLightHcMenuTheme,
  noirLightHcSelectedTheme,
  noirLightHcSidebarTheme,
  noirLightHcSubTheme,
  noirLightHighContrastColorblindDiffTheme,
  noirLightHighContrastTheme,
  noirLightMenuTheme,
  noirLightSelectedTheme,
  noirLightSidebarTheme,
  noirLightSubTheme,
  noirLightTheme,
  noirMenuTheme,
  noirSelectedTheme,
  noirSidebarTheme,
  noirSubTheme,
  type ApplyGeneratedThemeOptions,
  type NoirThemeBundle,
} from "./noirThemes.ts";
export {
  ThemeScope,
  useThemeScope,
  type ThemeScopeContextValue,
  type ThemeScopeContractProps,
  type ThemeScopeProps,
} from "./ThemeScope.tsx";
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
export {
  useCrampedRow,
  type UseCrampedRowOptions,
  type UseCrampedRowResult,
} from "./useCrampedRow.ts";

// Primitives
export {
  Button,
  ButtonGroup,
  IconButton,
  type ButtonContractProps,
  type ButtonGroupContractProps,
  type ButtonGroupProps,
  type ButtonKind,
  type ButtonProps,
  type ButtonSize,
  type IconButtonContractProps,
  type IconButtonProps,
} from "./Button.tsx";
export {
  Input,
  type InputContractProps,
  type InputProps,
  type InputSize,
} from "./Input.tsx";
export {
  Textarea,
  type TextareaContractProps,
  type TextareaProps,
} from "./Textarea.tsx";
export {
  DialogLayerContext,
  Menu,
  Popover,
  Select,
  useDialogLayer,
  type MenuContractProps,
  type MenuItemOption,
  type MenuProps,
  type PopoverContractProps,
  type PopoverProps,
  type SelectContractProps,
  type SelectOption,
  type SelectProps,
} from "./Menu.tsx";
export {
  Dialog,
  type DialogContractProps,
  type DialogPaddingTier,
  type DialogProps,
} from "./Dialog.tsx";
export {
  Tooltip,
  type TooltipContractProps,
  type TooltipPlacement,
  type TooltipProps,
} from "./Tooltip.tsx";
export {
  Badge,
  Chip,
  type BadgeContractProps,
  type BadgeProps,
  type BadgeSize,
  type BadgeTone,
  type ChipContractProps,
  type ChipProps,
  type ChipVariant,
} from "./Badge.tsx";
export {
  Checkbox,
  type CheckboxContractProps,
  type CheckboxProps,
  type CheckboxSize,
} from "./Checkbox.tsx";
export {
  Avatar,
  type AvatarContractProps,
  type AvatarProps,
  type AvatarShape,
  type AvatarSize,
  type AvatarStatus,
} from "./Avatar.tsx";
export {
  Toast,
  type ToastContractProps,
  type ToastProps,
  type ToastTone,
} from "./Toast.tsx";
export { Switch, type SwitchProps, type SwitchSize } from "./Switch.tsx";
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
export {
  DiffViewer,
  type DiffViewMode,
  type DiffViewerProps,
} from "./DiffViewer.tsx";
