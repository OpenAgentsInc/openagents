/**
 * Layer 7 — Reusable interactive keyboard-navigable overlays (`/model`, `/theme`,
 * `/config`, `/mcp`), interactive transcript search (`Ctrl+Shift+F` / `/find`),
 * footer cache-hit-rate + estimated USD spend formatters, and 3-tab `/config` modal facade.
 *
 * Decomposed into topical modules under `./pickers/`:
 * - `corePickerAndOverlays.ts` — generic picker state/reducer + `/model`, `/theme`, `/config` list, `/mcp` builders
 * - `pickerRendererAndSearch.ts` — OpenTUI picker renderer, transcript search controller/overlay, footer spend formatters
 * - `configModal.ts` — unified 3-tab `/config` modal (`Status | Config | Usage`) with revert-on-Esc
 */
export { detectOsColorScheme } from "./theme.ts"

export {
  MODEL_EFFORT_LEVELS,
  stepModelEffortLevel,
  mapEffortLevelToReasoningProfile,
  mapReasoningProfileToEffortLevel,
  formatEffortSliderBar,
  createInteractivePickerState,
  filterInteractivePickerItems,
  computePickerVisibleCount,
  reduceInteractivePickerKey,
  keyEventToPickerInput,
  createModelPickerState,
  ModelPickerModalController,
  createModelPickerModalDescriptor,
  createThemePickerState,
  createConfigPickerState,
  createMcpPickerState,
  type InteractivePickerKind,
  type ModelEffortLevel,
  type InteractivePickerItem,
  type InteractivePickerState,
  type PickerKeyInput,
  type InteractivePickerAction,
  type ModelPickerModalResult,
  type CreateModelPickerModalOptions,
  type ThemePickerPayload,
  type ConfigSettingKey,
  type ConfigSnapshot,
  type ConfigItemPayload,
  type McpPickerPayload
} from "./pickers/corePickerAndOverlays.ts"

export {
  renderInteractivePicker,
  highlightTranscriptMatch,
  TranscriptSearchController,
  renderTranscriptSearchOverlay,
  computeCacheHitRate,
  estimateSessionUsdSpend,
  formatEstimatedUsd,
  formatFooterUsageMetrics,
  type RenderInteractivePickerOptions,
  type TranscriptSearchMatch,
  type HighlightSegment,
  type TranscriptSearchState,
  type FooterUsageMetricsInput
} from "./pickers/pickerRendererAndSearch.ts"

export {
  CONFIG_MODAL_SCOPES,
  DEFAULT_CONFIG_MODAL_VALUES,
  CONFIG_MODAL_SETTINGS,
  formatConfigDuration,
  diffConfigModalValues,
  filterConfigSettings,
  isCloudStatusInfo,
  buildStatusModalRows,
  createConfigModalState,
  ConfigModalController,
  createConfigModalDescriptor,
  renderConfigModal,
  type ConfigModalTabId,
  type ConfigModalScope,
  type ConfigModalSettingId,
  type ConfigModalSettingValue,
  type ConfigModalValues,
  type ConfigSettingControlKind,
  type ConfigSettingDescriptor,
  type ConfigModalStatusInfo,
  type LocalModelUsageEntry,
  type ConfigModalUsageInfo,
  type ConfigModalState,
  type ConfigModalResult,
  type CreateConfigModalOptions,
  type RenderConfigModalOptions
} from "./pickers/configModal.ts"
