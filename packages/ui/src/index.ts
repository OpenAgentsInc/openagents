export * from "./types.ts"
export * from "./Theme.ts"
export * from "./ThemeSwitcher.ts"
export * from "./arcade/index.ts"
export * from "./Icon.ts"
export * from "./Surface.ts"
export * from "./Alert.ts"
export * from "./AgentSetupAction.ts"
export * from "./AlertDialog.ts"
export * from "./Avatar.ts"
export * from "./Badge.ts"
export * from "./Button.ts"
export * from "./Checkbox.ts"
export * from "./CodeBlock.ts"
export * from "./TuiFrame.ts"
export * from "./Collapsible.ts"
export * from "./Command.ts"
export * from "./ContextMenu.ts"
export * from "./DatePicker.ts"
export * from "./DateRangePicker.ts"
export * from "./Dialog.ts"
export * from "./DiffView.ts"
export * from "./Drawer.ts"
export * from "./EmptyMessage.ts"
export * from "./ExternalLink.ts"
export * from "./FileDrop.ts"
export * from "./FileEditor.ts"
export * from "./GitActionsBar.ts"
export * from "./Image.ts"
export * from "./Indicator.ts"
export * from "./Input.ts"
export * from "./Kbd.ts"
export * from "./Markdown.ts"
export * from "./Menu.ts"
export * from "./Popover.ts"
export * from "./PreviewPane.ts"
export * from "./RadioGroup.ts"
export * from "./RedactedText.ts"
export * from "./ScrollArea.ts"
export * from "./SegmentedControl.ts"
export * from "./SelectControl.ts"
export * from "./Select.ts"
export * from "./ShimmerText.ts"
export * from "./Sidebar.ts"
export * from "./Slider.ts"
export * from "./Switch.ts"
export * from "./Tabs.ts"
export * from "./TagInput.ts"
export * from "./TextLink.ts"
export * from "./Textarea.ts"
export * from "./Toast.ts"
export * from "./Tooltip.ts"
export * from "./Transition.ts"
export * from "./MemoryLearningsPanel.ts"
export * from "./UndoToast.ts"
export * from "./EnvironmentsTopologyMap.ts"
export * from "./composer/SplitRoutingPills.ts"
export * from "./ai/index.ts"
export * from "./workbench/SidebarViews.ts"
export * from "./workbench/SettingsSection.ts"
export * from "./workbench/ChatInfoSidebar.ts"
export * from "./workbench/ThreadInboxSidebar.ts"
export * from "./workbench/ZealotEvalWorkbench.ts"
export * from "./workbench/ZealotTrainingExplorer.ts"
export * from "./desktop-kit/index.ts"
export * from "./dom/index.ts"
export * from "./voice/index.ts"
export * from "./wallet/index.ts"
export * from "./explorer/index.ts"
export * from "./slots/SlotRegistry.ts"
// Darklit primitives (#14429). Keep this block together.
export * from "./WordBudget.ts"
export * from "./RingGlyph.ts"
export * from "./InlinePair.ts"
export * from "./Row.ts"
export * from "./Advanced.ts"
export * from "./GlyphTile.ts"
export * from "./PanelHeader.ts"
export * from "./ValueChip.ts"
export * from "./WordSwitcher.ts"
export * from "./HintTriad.ts"
export * from "./ExecutionRail.ts"
export * from "./ConnectorTree.ts"
export * from "./ViewDock.ts"
export * from "./InspectorCard.ts"
export * from "./SplineGraph.ts"
export * from "./DataflowGraph.ts"
export * from "./SuggestionCard.ts"
export * from "./PresenceOrb.ts"
export * from "./GpuCanvas.ts"
export * from "./VoiceWaveformCanvas.ts"
export {
  createGpuDeviceManager,
  createSimulatedNavigatorGpu,
  getWindowGpuDeviceManager,
  GPU_BUFFER_USAGE,
  GPU_SHADER_STAGE,
  GpuDeviceLive,
  GpuDeviceService,
  GpuDeviceTestLayer,
  inspectWgslGroup0Bindings,
  makeGpuDeviceManager,
  makeGpuDeviceService,
  resetWindowGpuDeviceManagerForTests,
  type CompiledGpuPipelineEntry,
  type CreateGpuDeviceManagerOptions,
  type DetectedWgslBinding,
  type GpuDeviceEvent,
  type GpuDeviceManager,
  type SimulatedWebGpuTelemetry,
  type WebGpuAdapter,
  type WebGpuBindGroup,
  type WebGpuBindGroupLayout,
  type WebGpuBuffer,
  type WebGpuCanvasContext,
  type WebGpuDevice,
  type WebGpuDeviceLostInfo,
  type WebGpuNavigatorGpu,
  type WebGpuRenderPipeline,
  type WebGpuShaderModule
} from "./gpu/GpuDeviceService.ts"
export {
  createGpuSurfaceController,
  makeGpuSurfaceController,
  type GpuSurfaceControllerHandle,
  type GpuSurfaceControllerOptions,
  type GpuSurfaceFrameContext,
  type GpuSurfaceSnapshot,
  type GpuSurfaceStatus,
  type GpuUnderlaySyncPayload
} from "./gpu/GpuSurfaceController.ts"
export {
  codeToThemeId,
  DEFAULT_CAMERA_POS_FOCAL,
  packThemeGpuGlobals,
  parseCssColorRgba,
  resolveThemeGpuGlobals,
  sanitizeGpuF32,
  subscribeThemeGpuGlobals,
  THEME_GPU_GLOBALS_BYTES,
  THEME_GPU_GLOBALS_FLOATS,
  themeIdToCode,
  type ResolveThemeGpuGlobalsOptions,
  type RgbaTuple
} from "./gpu/ThemeUniforms.ts"
export {
  packPresenceOrbUniforms,
  PRESENCE_ORB_SHADER,
  PRESENCE_ORB_UNIFORM_BYTES,
  PRESENCE_ORB_WGSL,
  presenceOrbStateToCode,
  type PresenceOrbGpuUniforms,
  type PresenceOrbShaderState
} from "./gpu/OrbShader.ts"
export {
  packVoiceWaveformUniforms,
  VOICE_WAVEFORM_SHADER,
  VOICE_WAVEFORM_UNIFORM_BYTES,
  VOICE_WAVEFORM_WGSL,
  voiceWaveformStateToCode,
  type VoiceWaveformGpuUniforms
} from "./gpu/VoiceWaveformShader.ts"
export * from "./ShellHeader.ts"
export * from "./NavTree.ts"
export * from "./BentoCard.ts"
export * from "./BentoGrid.ts"
export * from "./AuthScreen.ts"
export * from "./ContactSection.ts"
export * from "./WorkspaceDashboard.ts"
export * from "./WorkspaceSettingsShell.ts"
export * from "./UsageTimeChart.ts"
export * from "./ConsoleBillingPanel.ts"
export * from "./ConsoleApiKeysPanel.ts"
export * from "./ConsoleUsagePanel.ts"
export * from "./ConsoleOrgSettingsPanel.ts"
export * from "./ConsoleHomeQuickstart.ts"
export * from "./SimpleDec14LaunchMockup.ts"
export * from "./PricingCard.ts"
export * from "./SiteFooter.ts"
export * from "./BlogPage.ts"
export * from "./imageLightbox.ts"
export * from "./ImageViewer.ts"
export * from "./frames/index.ts"
export * from "./SciFiFrame.ts"
export {
  PlatformConsoleNavItemSchema,
  PlatformConsoleShell,
  type PlatformConsoleNavItem,
  type PlatformConsoleNavItemSpec,
  type PlatformConsoleNavSection,
  type PlatformConsoleShellOptions
} from "./showcase/PlatformConsoleShell.ts"
