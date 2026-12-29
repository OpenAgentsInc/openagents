// @openagentsinc/coalesce-zeron-gpu
// Standalone Coalesce Pure-GPU Zeron v0.3.39 Component Library Registry & Design Tokens.
// Backed by single-source Coax (`runtime/local/ui/zeron_kit/*.coax` + `shaders/zeron_ui.coax`).

export const ZERON_GPU_SCHEMA_ID = "oa.coalesce.zeron-gpu-gallery.v1" as const;

export const ZERON_THEMES = {
  dark: {
    id: 0,
    name: "zeron-dark",
    window: "#0e0e10",
    background: "#0b0b0dcc",
    sidebarTint: "#ebebeb0d",
    surfaceSunken: "#000000c2",
    surfaceBase: "#ffffff08",
    surfaceRaised: "#ffffff0f",
    surfaceOverlay: "#1b1b1ee0",
    popoverBg: "#2a2a2f",
    menuSolid: "#1c1c1f",
    textPrimary: "#ededef",
    accent: "#9277b0",
    accentHover: "#9e85bb",
    primaryBg: "#ececee",
    primaryText: "#0b0b0c",
    glyphStroke: 1.1667,
  },
  light: {
    id: 1,
    name: "zeron-light",
    window: "#f6f6f7",
    background: "#f5f5f7b8",
    sidebarTint: "#1a1a1a0d",
    surfaceSunken: "#0000000d",
    surfaceBase: "#ffffff66",
    surfaceRaised: "#ffffffc7",
    surfaceOverlay: "#fcfcfde6",
    popoverBg: "#ffffff",
    menuSolid: "#fbfbfc",
    textPrimary: "#1b1b1d",
    accent: "#7a55c4",
    accentHover: "#6d48b8",
    primaryBg: "#1b1b1d",
    primaryText: "#ffffff",
    glyphStroke: 1.45,
  },
  psionic: { id: 2, name: "psionic", window: "#000000", accent: "#6bc3d8" },
  psionicUnn: { id: 3, name: "psionic-unn", window: "#03060b", accent: "#6bc3d8" },
} as const;

export interface ZeronGalleryPageSpec {
  readonly index: number;
  readonly id: string;
  readonly group: string;
  readonly title: string;
  readonly coaxModule: string;
  readonly components: readonly string[];
}

export const ZERON_GPU_PAGES: readonly ZeronGalleryPageSpec[] = [
  {
    index: 0,
    id: "type",
    group: "Foundations",
    title: "Type",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_foundations.coax",
    components: ["Text", "SectionTitle", "Hint", "Kbd", "FadeText", "PrivateText", "RollText", "Math", "Ascii"],
  },
  {
    index: 1,
    id: "palette",
    group: "Foundations",
    title: "Palette & Appearance",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_foundations.coax",
    components: ["TailwindPalette18", "ZeronDarkTokens", "ZeronLightTokens", "ThemeSwatch", "AppearancePicker"],
  },
  {
    index: 2,
    id: "buttons",
    group: "Controls & Inputs",
    title: "Buttons & Actions",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_foundations.coax",
    components: ["Button", "IconButton", "ToggleButton", "SplitButton", "FoldButton", "ShortcutRecorder"],
  },
  {
    index: 3,
    id: "choices",
    group: "Controls & Inputs",
    title: "Choices & Sliders",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_foundations.coax",
    components: ["Segmented", "Switch", "Checkbox", "RadioGroup", "Slider", "EffortSlider", "NumberStepper"],
  },
  {
    index: 4,
    id: "fields",
    group: "Controls & Inputs",
    title: "Fields & Inputs",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_inputs_surfaces.coax",
    components: ["Field", "TextField", "TextArea", "SearchField", "TokenField", "AddressLine"],
  },
  {
    index: 5,
    id: "pickers",
    group: "Controls & Inputs",
    title: "Pickers",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_inputs_surfaces.coax",
    components: ["Select", "DatePicker", "EmojiPicker"],
  },
  {
    index: 6,
    id: "surfaces",
    group: "Containers & Status",
    title: "Surfaces & Layout",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_inputs_surfaces.coax",
    components: ["Surface", "Glass", "Tile", "Divider", "Link", "Breadcrumbs", "KeyValue", "Rail"],
  },
  {
    index: 7,
    id: "navigation",
    group: "Containers & Status",
    title: "Navigation & Chrome",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_inputs_surfaces.coax",
    components: ["Tabs", "TabStrip", "Toolbar", "TitleBar", "ListRow", "Grid", "EmptyState"],
  },
  {
    index: 8,
    id: "badges",
    group: "Containers & Status",
    title: "Badges & Tags",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_status_overlays.coax",
    components: ["Badge", "Tag", "Count", "Dot", "PullRequestBadge", "ReviewBadge", "ChecksBadge", "FileStatus", "DiffStat", "Stat"],
  },
  {
    index: 9,
    id: "statuses",
    group: "Containers & Status",
    title: "Statuses, People & Loaders",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_status_overlays.coax",
    components: ["Spinner", "StatusIcon", "Status", "StatusDot", "StatusTag", "Avatar", "AvatarStack", "Person", "AccountRow", "Timestamp", "OrgList", "Working", "AgentLoader", "VoiceWave"],
  },
  {
    index: 10,
    id: "notices",
    group: "Containers & Status",
    title: "Notices, Progress & Shaders",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_status_overlays.coax",
    components: ["Callout", "Banner", "Toast", "ProgressBar", "ProgressRing", "Skeleton", "SkeletonRow", "DropOverlay", "Decode", "Wallpaper"],
  },
  {
    index: 11,
    id: "menus",
    group: "Overlays & Chat",
    title: "Menus & Popovers",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_status_overlays.coax",
    components: ["Menu", "ContextMenu", "Dropdown", "HoverCard", "Tooltip", "SelectionMenu"],
  },
  {
    index: 12,
    id: "overlays",
    group: "Overlays & Chat",
    title: "Overlays",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_status_overlays.coax",
    components: ["Dialog", "Sheet", "CommandPalette", "Lightbox"],
  },
  {
    index: 13,
    id: "composer",
    group: "Overlays & Chat",
    title: "Composer & Model Picker",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_chat_shell.coax",
    components: ["Composer", "ComposerCargo", "ComposerDock", "ComposerAsk", "ComposerMentions", "MentionLauncher", "ModelPicker", "ContextUsage"],
  },
  {
    index: 14,
    id: "transcript",
    group: "Overlays & Chat",
    title: "Transcript & Activity",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_chat_shell.coax",
    components: ["Transcript", "UserMessage", "Markdown", "Activity", "TreeLine", "ToolDetail", "Delegation", "ReplyPicture", "Mermaid", "Visual"],
  },
  {
    index: 15,
    id: "shell",
    group: "Overlays & Chat",
    title: "App Shell & Sidebar",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_chat_shell.coax",
    components: ["Sidebar", "SidebarIcon", "SessionRow", "SessionLanes", "SessionCard", "PanelHome"],
  },
  {
    index: 16,
    id: "code_files",
    group: "Code, Brand & Settings",
    title: "Code Editor & Files",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_code_brand.coax",
    components: ["CodeEditor", "FileTree", "FileViewer", "FilesPane", "FileIcon"],
  },
  {
    index: 17,
    id: "git_data",
    group: "Code, Brand & Settings",
    title: "Git, Data & Comments",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_code_brand.coax",
    components: ["GitDiff", "GitChanges", "GitChecksBlock", "GitHubBlock", "DataTable", "Chart", "CommentCard", "CommentThread", "ReplyComposer", "InlineBlock"],
  },
  {
    index: 18,
    id: "brand",
    group: "Code, Brand & Settings",
    title: "Brand & Member Card",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_code_brand.coax",
    components: ["MemberCard", "CardActions", "CardWall", "Mark", "AgentMark", "RegistryMark"],
  },
  {
    index: 19,
    id: "onboarding_settings",
    group: "Code, Brand & Settings",
    title: "Onboarding & Settings",
    coaxModule: "runtime/local/ui/zeron_kit/zeron_fam_code_brand.coax",
    components: ["Hero", "StepHeader", "Steps", "OptionCards", "OnboardingFrame", "ProviderCard", "Settings"],
  },
] as const;

export const ZERON_GPU_SHADERS = {
  ui: "runtime/local/ui/zeron_kit/shaders/zeron_ui.coax",
  glyph: "runtime/local/ui/zeron_kit/shaders/zeron_glyph.coax",
  compiler: "runtime/local/ui/zeron_kit/shaders/compile-zeron-shaders.sh",
} as const;

export * from "./shaders.ts";
export * from "./mediaShaders.ts";
export * from "./tokens.ts";
export * from "./webgpuHost.ts";
