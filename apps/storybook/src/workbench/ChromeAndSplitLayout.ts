import { Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon, RingGlyph, type IconName } from "@openagentsinc/ui"
import {
  WB_COLORS,
  WB_FONTS,
  wbBadge,
  wbButtonStyle,
  wbInputStyle,
  wbKbd,
  wbStageStyle,
  wbTopChromeStyle,
  wbTrafficLights
} from "./workbenchStyles.ts"

export type OpenInCategory = "Editors" | "JetBrains" | "Terminals" | "System & Git"

export interface OpenInTargetSpec {
  readonly id: string
  readonly name: string
  readonly category: OpenInCategory
  readonly icon: IconName
  readonly shortcut?: string | undefined
  readonly cliPreview: string
  readonly searchAliases: string
}

/**
 * Complete catalog of all 29 categorized IDE / Terminal / OS targets:
 * 10 Editors + 6 JetBrains + 9 Terminals + 4 System & Git = 29 targets.
 */
export const OPEN_IN_29_TARGETS: ReadonlyArray<OpenInTargetSpec> = [
  // Editors (10)
  {
    id: "zed",
    name: "Zed",
    category: "Editors",
    icon: "zap",
    shortcut: "⌘O",
    cliPreview: "zed ~/work/openagents/packages/agent/src/SessionRunner.ts:114:9",
    searchAliases: "zed rust gpu fast editor"
  },
  {
    id: "cursor",
    name: "Cursor",
    category: "Editors",
    icon: "code",
    cliPreview: "cursor --goto ~/work/openagents/packages/agent/src/SessionRunner.ts:114:9",
    searchAliases: "cursor vscode ai editor"
  },
  {
    id: "vscode",
    name: "VS Code",
    category: "Editors",
    icon: "file-code",
    cliPreview: "code --goto ~/work/openagents/packages/agent/src/SessionRunner.ts:114:9",
    searchAliases: "visual studio code vscode"
  },
  {
    id: "vscode-insiders",
    name: "VS Code Insiders",
    category: "Editors",
    icon: "file-code",
    cliPreview: "code-insiders --goto ~/work/openagents/packages/agent/src/SessionRunner.ts:114:9",
    searchAliases: "vscode insiders nightly"
  },
  {
    id: "windsurf",
    name: "Windsurf",
    category: "Editors",
    icon: "sparkles",
    cliPreview: "windsurf --goto ~/work/openagents/packages/agent/src/SessionRunner.ts:114:9",
    searchAliases: "windsurf codeium editor"
  },
  {
    id: "sublime-text",
    name: "Sublime Text",
    category: "Editors",
    icon: "code",
    cliPreview: "subl ~/work/openagents/packages/agent/src/SessionRunner.ts:114:9",
    searchAliases: "sublime text subl"
  },
  {
    id: "nova",
    name: "Nova",
    category: "Editors",
    icon: "sparkles",
    cliPreview: "nova open --line 114 ~/work/openagents/packages/agent/src/SessionRunner.ts",
    searchAliases: "panic nova macos editor"
  },
  {
    id: "textmate",
    name: "TextMate",
    category: "Editors",
    icon: "file-text",
    cliPreview: "mate -l 114 ~/work/openagents/packages/agent/src/SessionRunner.ts",
    searchAliases: "textmate mate bundles"
  },
  {
    id: "bbedit",
    name: "BBEdit",
    category: "Editors",
    icon: "file-text",
    cliPreview: "bbedit +114 ~/work/openagents/packages/agent/src/SessionRunner.ts",
    searchAliases: "bbedit bare bones"
  },
  {
    id: "fleet",
    name: "Fleet",
    category: "Editors",
    icon: "layers",
    cliPreview: "fleet --goto=114:9 ~/work/openagents/packages/agent/src/SessionRunner.ts",
    searchAliases: "jetbrains fleet editor"
  },

  // JetBrains (6)
  {
    id: "intellij-idea",
    name: "IntelliJ IDEA",
    category: "JetBrains",
    icon: "cpu",
    cliPreview: "idea --line 114 ~/work/openagents/packages/agent/src/SessionRunner.ts",
    searchAliases: "intellij idea jvm kotlin java"
  },
  {
    id: "rustrover",
    name: "RustRover",
    category: "JetBrains",
    icon: "wrench",
    cliPreview: "rustrover --line 88 ~/work/openagents/crates/psionic-serve/src/lib.rs",
    searchAliases: "rustrover cargo rust jetbrains"
  },
  {
    id: "webstorm",
    name: "WebStorm",
    category: "JetBrains",
    icon: "globe",
    cliPreview: "webstorm --line 114 ~/work/openagents/packages/agent/src/SessionRunner.ts",
    searchAliases: "webstorm typescript tsx jetbrains"
  },
  {
    id: "pycharm",
    name: "PyCharm",
    category: "JetBrains",
    icon: "code",
    cliPreview: "pycharm --line 42 ~/work/openagents/scripts/bench_runner.py",
    searchAliases: "pycharm python uv jetbrains"
  },
  {
    id: "goland",
    name: "GoLand",
    category: "JetBrains",
    icon: "box",
    cliPreview: "goland --line 64 ~/work/openagents/tools/relay/main.go",
    searchAliases: "goland golang jetbrains"
  },
  {
    id: "clion",
    name: "CLion",
    category: "JetBrains",
    icon: "cpu",
    cliPreview: "clion --line 210 ~/work/openagents/crates/cuda-kernels/src/attention.cu",
    searchAliases: "clion cpp cuda cmake jetbrains"
  },

  // Terminals (9)
  {
    id: "ghostty",
    name: "Ghostty",
    category: "Terminals",
    icon: "terminal",
    shortcut: "⌘⇧T",
    cliPreview: "open -a Ghostty ~/work/openagents",
    searchAliases: "ghostty zig metal terminal"
  },
  {
    id: "kitty",
    name: "Kitty",
    category: "Terminals",
    icon: "terminal",
    cliPreview: "kitty --single-instance --directory ~/work/openagents",
    searchAliases: "kitty gpu terminal"
  },
  {
    id: "wezterm",
    name: "WezTerm",
    category: "Terminals",
    icon: "terminal",
    cliPreview: "wezterm cli spawn --cwd ~/work/openagents",
    searchAliases: "wezterm lua mux terminal"
  },
  {
    id: "iterm2",
    name: "iTerm2",
    category: "Terminals",
    icon: "terminal",
    cliPreview: "open -a iTerm ~/work/openagents",
    searchAliases: "iterm2 iterm macos terminal"
  },
  {
    id: "alacritty",
    name: "Alacritty",
    category: "Terminals",
    icon: "terminal",
    cliPreview: "alacritty msg create-window --working-directory ~/work/openagents",
    searchAliases: "alacritty opengl rust terminal"
  },
  {
    id: "warp",
    name: "Warp",
    category: "Terminals",
    icon: "terminal",
    cliPreview: "open 'warp://action/new_tab?path=/Users/chris/work/openagents'",
    searchAliases: "warp blocks terminal"
  },
  {
    id: "macos-terminal",
    name: "macOS Terminal",
    category: "Terminals",
    icon: "laptop",
    cliPreview: "open -a Terminal ~/work/openagents",
    searchAliases: "macos terminal.app apple"
  },
  {
    id: "hyper",
    name: "Hyper",
    category: "Terminals",
    icon: "terminal",
    cliPreview: "hyper ~/work/openagents",
    searchAliases: "hyper vercel electron terminal"
  },
  {
    id: "rio",
    name: "Rio",
    category: "Terminals",
    icon: "terminal",
    cliPreview: "rio --working-dir ~/work/openagents",
    searchAliases: "rio wgpu rust terminal"
  },

  // System & Git (4)
  {
    id: "xcode",
    name: "Xcode",
    category: "System & Git",
    icon: "wrench",
    cliPreview: "xed --line 114 ~/work/openagents/apps/ios/OpenAgents.xcodeproj",
    searchAliases: "xcode xed swift ios macos"
  },
  {
    id: "android-studio",
    name: "Android Studio",
    category: "System & Git",
    icon: "smartphone",
    cliPreview: "studio --line 114 ~/work/openagents/apps/android",
    searchAliases: "android studio gradle adb"
  },
  {
    id: "neovim",
    name: "Neovim",
    category: "System & Git",
    icon: "code",
    cliPreview: "nvim +114 ~/work/openagents/packages/agent/src/SessionRunner.ts",
    searchAliases: "neovim nvim vim terminal"
  },
  {
    id: "finder-fork-github-desktop",
    name: "Finder / Fork / GitHub Desktop",
    category: "System & Git",
    icon: "git-branch",
    cliPreview: "open -R ~/work/openagents/packages/agent/src/SessionRunner.ts && fork status",
    searchAliases: "finder reveal fork github desktop git gui system"
  }
]

export type GitSplitActionId = "commit" | "commit_push" | "commit_pr" | "amend"

export interface GitSplitActionSpec {
  readonly id: GitSplitActionId
  readonly label: string
  readonly sublabel: string
  readonly icon: IconName
  readonly cliPreview: string
}

export const GIT_SPLIT_ACTIONS: ReadonlyArray<GitSplitActionSpec> = [
  {
    id: "commit",
    label: "Commit 4 files",
    sublabel: "Stage tracked hunks & commit on wt/workbench-parity",
    icon: "git-commit",
    cliPreview: 'git commit -m "feat(workbench): wire split layout & 29 open-in targets"'
  },
  {
    id: "commit_push",
    label: "Commit & Push",
    sublabel: "Commit 4 staged files and push to origin/wt/workbench-parity",
    icon: "upload",
    cliPreview: "git commit -am ... && git push -u origin wt/workbench-parity"
  },
  {
    id: "commit_pr",
    label: "Commit & Create PR",
    sublabel: "Push branch and open GitHub PR with synthesized summary",
    icon: "git-pull-request",
    cliPreview: "git push -u origin HEAD && gh pr create --fill"
  },
  {
    id: "amend",
    label: "Amend last commit",
    sublabel: "Fold +84 -19 staged delta into HEAD (3f91a2c)",
    icon: "rotate-ccw",
    cliPreview: "git commit --amend --no-edit"
  }
]

const ViewportSimSchema = Schema.Literals(["1440", "960", "720"])
export type ViewportSim = typeof ViewportSimSchema.Type

const SplitOrientationSchema = Schema.Literals(["horizontal", "vertical"])
export type SplitOrientation = typeof SplitOrientationSchema.Type

export const ChromeAndSplitLayoutProps = Schema.Struct({
  defaultTargetId: Schema.String,
  initialOpenInMenuOpen: Schema.Boolean,
  initialGitMenuOpen: Schema.Boolean,
  orientation: SplitOrientationSchema,
  initialSplitRatio: Schema.Number,
  viewportSim: ViewportSimSchema
})
export type ChromeAndSplitLayoutProps = typeof ChromeAndSplitLayoutProps.Type

const ChromeAndSplitLayoutModel = Schema.Struct({
  selectedTargetId: Schema.String,
  previewTargetId: Schema.NullOr(Schema.String),
  openInMenuOpen: Schema.Boolean,
  openInSearch: Schema.String,
  categoryFilter: Schema.Literals(["All", "Editors", "JetBrains", "Terminals", "System & Git"]),
  selectedGitAction: Schema.Literals(["commit", "commit_push", "commit_pr", "amend"]),
  gitMenuOpen: Schema.Boolean,
  commitMessage: Schema.String,
  orientation: SplitOrientationSchema,
  splitRatio: Schema.Number,
  draggingSash: Schema.Boolean,
  dragStartCoord: Schema.Number,
  dragStartRatio: Schema.Number,
  sashHovered: Schema.Boolean,
  viewportSim: ViewportSimSchema,
  mobileActiveTab: Schema.Literals(["primary", "secondary"]),
  railManualExpanded: Schema.Boolean,
  lastExecutedCommand: Schema.String,
  executionCount: Schema.Number
})

const ChromeAndSplitLayoutMessage = UiSchema.TaggedEnum({
  SyncedFromProps: {},
  ToggledOpenInMenu: {},
  ClosedMenus: {},
  UpdatedOpenInSearch: { value: Schema.String },
  SelectedCategory: {
    category: Schema.Literals(["All", "Editors", "JetBrains", "Terminals", "System & Git"])
  },
  HoveredTarget: { id: Schema.NullOr(Schema.String) },
  PickedOpenInTarget: { id: Schema.String },
  TriggeredPrimaryOpenIn: {},
  ToggledGitMenu: {},
  PickedGitAction: { id: Schema.Literals(["commit", "commit_push", "commit_pr", "amend"]) },
  TriggeredPrimaryGitAction: {},
  UpdatedCommitMessage: { value: Schema.String },
  SetOrientation: { orientation: SplitOrientationSchema },
  SetSplitPreset: { ratio: Schema.Number },
  NudgedSplit: { delta: Schema.Number },
  ResetSplitFiftyFifty: {},
  StartedSashDrag: { coord: Schema.Number },
  MovedSashDrag: { coord: Schema.Number },
  EndedSashDrag: {},
  SetSashHover: { hovered: Schema.Boolean },
  SetViewportSim: { viewportSim: ViewportSimSchema },
  SetMobileTab: { tab: Schema.Literals(["primary", "secondary"]) },
  ToggledRailManual: {}
})

const clampRatio = (ratio: number): number => Math.max(20, Math.min(80, Math.round(ratio)))

const findTarget = (id: string): OpenInTargetSpec =>
  OPEN_IN_29_TARGETS.find((t) => t.id === id) ?? OPEN_IN_29_TARGETS[0]!

const findGitAction = (id: GitSplitActionId): GitSplitActionSpec =>
  GIT_SPLIT_ACTIONS.find((a) => a.id === id) ?? GIT_SPLIT_ACTIONS[0]!

export const ChromeAndSplitLayout = Html.component({
  name: "ChromeAndSplitLayout",
  props: ChromeAndSplitLayoutProps,
  model: ChromeAndSplitLayoutModel,
  message: ChromeAndSplitLayoutMessage,
  restore: false
}).make({
  init: ({ props }) => {
    const initialTarget = findTarget(props.defaultTargetId)
    return {
      selectedTargetId: initialTarget.id,
      previewTargetId: null,
      openInMenuOpen: props.initialOpenInMenuOpen,
      openInSearch: "",
      categoryFilter: "All",
      selectedGitAction: "commit",
      gitMenuOpen: props.initialGitMenuOpen,
      commitMessage: "feat(workbench): interactive sash & 29 IDE/terminal open-in targets",
      orientation: props.orientation,
      splitRatio: clampRatio(props.initialSplitRatio),
      draggingSash: false,
      dragStartCoord: 0,
      dragStartRatio: clampRatio(props.initialSplitRatio),
      sashHovered: false,
      viewportSim: props.viewportSim,
      mobileActiveTab: "primary",
      railManualExpanded: false,
      lastExecutedCommand: initialTarget.cliPreview,
      executionCount: 0
    }
  },
  subscriptions: ({ props }) => [
    Subscription.make(
      "sync-workbench-chrome-props",
      [
        props.defaultTargetId,
        props.initialOpenInMenuOpen,
        props.initialGitMenuOpen,
        props.orientation,
        props.initialSplitRatio,
        props.viewportSim
      ],
      () => Stream.make(ChromeAndSplitLayoutMessage.SyncedFromProps())
    )
  ],
  update: {
    SyncedFromProps: ($) => {
      const target = findTarget($.props.defaultTargetId)
      return $.evolve({
        selectedTargetId: target.id,
        openInMenuOpen: $.props.initialOpenInMenuOpen,
        gitMenuOpen: $.props.initialGitMenuOpen,
        orientation: $.props.orientation,
        splitRatio: clampRatio($.props.initialSplitRatio),
        viewportSim: $.props.viewportSim
      })
    },
    ToggledOpenInMenu: ($) =>
      $.evolve({
        openInMenuOpen: !$.model.openInMenuOpen,
        gitMenuOpen: false
      }),
    ClosedMenus: ($) =>
      $.evolve({
        openInMenuOpen: false,
        gitMenuOpen: false
      }),
    UpdatedOpenInSearch: ($, { value }) => $.evolve({ openInSearch: value }),
    SelectedCategory: ($, { category }) => $.evolve({ categoryFilter: category }),
    HoveredTarget: ($, { id }) => $.evolve({ previewTargetId: id }),
    PickedOpenInTarget: ($, { id }) => {
      const spec = findTarget(id)
      return $.evolve({
        selectedTargetId: spec.id,
        previewTargetId: spec.id,
        openInMenuOpen: false,
        lastExecutedCommand: spec.cliPreview,
        executionCount: $.model.executionCount + 1
      })
    },
    TriggeredPrimaryOpenIn: ($) => {
      const spec = findTarget($.model.selectedTargetId)
      return $.evolve({
        openInMenuOpen: false,
        gitMenuOpen: false,
        lastExecutedCommand: spec.cliPreview,
        executionCount: $.model.executionCount + 1
      })
    },
    ToggledGitMenu: ($) =>
      $.evolve({
        gitMenuOpen: !$.model.gitMenuOpen,
        openInMenuOpen: false
      }),
    PickedGitAction: ($, { id }) => {
      const action = findGitAction(id)
      return $.evolve({
        selectedGitAction: action.id,
        gitMenuOpen: false,
        lastExecutedCommand: action.cliPreview,
        executionCount: $.model.executionCount + 1
      })
    },
    TriggeredPrimaryGitAction: ($) => {
      const action = findGitAction($.model.selectedGitAction)
      return $.evolve({
        gitMenuOpen: false,
        openInMenuOpen: false,
        lastExecutedCommand: `${action.cliPreview} # "${$.model.commitMessage}"`,
        executionCount: $.model.executionCount + 1
      })
    },
    UpdatedCommitMessage: ($, { value }) => $.evolve({ commitMessage: value }),
    SetOrientation: ($, { orientation }) => $.evolve({ orientation }),
    SetSplitPreset: ($, { ratio }) => $.evolve({ splitRatio: clampRatio(ratio) }),
    NudgedSplit: ($, { delta }) =>
      $.evolve({ splitRatio: clampRatio($.model.splitRatio + delta) }),
    ResetSplitFiftyFifty: ($) => $.evolve({ splitRatio: 50, draggingSash: false }),
    StartedSashDrag: ($, { coord }) =>
      $.evolve({
        draggingSash: true,
        dragStartCoord: coord,
        dragStartRatio: $.model.splitRatio
      }),
    MovedSashDrag: ($, { coord }) => {
      if (!$.model.draggingSash) return $.model
      const containerSpan = $.model.orientation === "horizontal" ? 900 : 440
      const deltaPct = ((coord - $.model.dragStartCoord) / containerSpan) * 100
      return $.evolve({
        splitRatio: clampRatio($.model.dragStartRatio + deltaPct)
      })
    },
    EndedSashDrag: ($) =>
      $.model.draggingSash ? $.evolve({ draggingSash: false }) : $.model,
    SetSashHover: ($, { hovered }) => $.evolve({ sashHovered: hovered }),
    SetViewportSim: ($, { viewportSim }) =>
      $.evolve({ viewportSim, railManualExpanded: false }),
    SetMobileTab: ($, { tab }) => $.evolve({ mobileActiveTab: tab }),
    ToggledRailManual: ($) => $.evolve({ railManualExpanded: !$.model.railManualExpanded })
  },
  view: (h, model) => {
    const selectedTarget = findTarget(model.selectedTargetId)
    const activePreviewTarget = model.previewTargetId
      ? findTarget(model.previewTargetId)
      : selectedTarget
    const selectedGit = findGitAction(model.selectedGitAction)

    const query = model.openInSearch.trim().toLowerCase()
    const filteredTargets = OPEN_IN_29_TARGETS.filter((t) => {
      if (model.categoryFilter !== "All" && t.category !== model.categoryFilter) {
        return false
      }
      if (query.length === 0) return true
      return (
        t.name.toLowerCase().includes(query) ||
        t.category.toLowerCase().includes(query) ||
        t.searchAliases.toLowerCase().includes(query) ||
        t.cliPreview.toLowerCase().includes(query)
      )
    })

    const categories: ReadonlyArray<OpenInCategory> = [
      "Editors",
      "JetBrains",
      "Terminals",
      "System & Git"
    ]

    const simWidthCss =
      model.viewportSim === "720"
        ? "720px"
        : model.viewportSim === "960"
          ? "960px"
          : "100%"
    const isNarrow720 = model.viewportSim === "720"
    const isCompact960 = model.viewportSim === "960" || isNarrow720
    const showLeftRail = !isCompact960 || model.railManualExpanded

    const sashActive = model.draggingSash || model.sashHovered

    return h.div
      .attrs({ "data-testid": "workbench-chrome-split-root" })
      .style({
        width: "100%",
        padding: "16px",
        backgroundColor: WB_COLORS.void,
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: "12px"
      })
      .children(
        // Responsive viewport & layout simulation control strip
        h.div
          .style({
            width: "100%",
            maxWidth: "1360px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "10px",
            flexWrap: "wrap",
            padding: "8px 12px",
            borderRadius: "10px",
            backgroundColor: WB_COLORS.surface0,
            border: `1px solid ${WB_COLORS.hairline}`
          })
          .children(
            h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
              wbBadge(h, {
                label: "Desktop Workbench Chrome",
                tone: "info",
                ring: { state: "active" }
              }),
              h.span
                .style({ color: WB_COLORS.inkMuted, fontSize: "12px" })
                .children(
                  `Default target: ${selectedTarget.name} · Split ${model.splitRatio}/${100 - model.splitRatio}% (${model.orientation})`
                )
            ),
            h.div.style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
              h.span
                .style({ color: WB_COLORS.inkMuted, fontSize: "11.5px", marginRight: "2px" })
                .children("Viewport Breakpoint:"),
              (
                [
                  { id: "1440", label: "Full ≥1280px" },
                  { id: "960", label: "960px (Auto-collapse Rail)" },
                  { id: "720", label: "720px (Auto-collapse Split)" }
                ] as const
              ).map((bp) =>
                h.button
                  .key(bp.id)
                  .attrs({
                    type: "button",
                    "data-testid": `viewport-sim-${bp.id}`,
                    "aria-pressed": `${model.viewportSim === bp.id}`
                  })
                  .style(
                    wbButtonStyle({
                      variant: model.viewportSim === bp.id ? "primary" : "subtle",
                      compact: true
                    })
                  )
                  .on("click", ChromeAndSplitLayoutMessage.SetViewportSim({ viewportSim: bp.id }))
                  .children(bp.label)
              ),
              h.span
                .style({
                  width: "1px",
                  height: "16px",
                  backgroundColor: WB_COLORS.hairline,
                  margin: "0 4px"
                }),
              h.button
                .attrs({ type: "button", "data-testid": "toggle-split-orientation" })
                .style(wbButtonStyle({ variant: "subtle", compact: true }))
                .on(
                  "click",
                  ChromeAndSplitLayoutMessage.SetOrientation({
                    orientation: model.orientation === "horizontal" ? "vertical" : "horizontal"
                  })
                )
                .children(
                  Icon(h, {
                    name: model.orientation === "horizontal" ? "columns" : "rows",
                    size: 14
                  }),
                  model.orientation === "horizontal" ? "Horizontal Split" : "Vertical Split"
                )
            )
          ),

        // Main simulated window container
        h.div
          .attrs({ "data-testid": "workbench-window-frame" })
          .style({
            ...wbStageStyle,
            width: simWidthCss,
            maxWidth: "1360px",
            transition: "width 200ms cubic-bezier(0.22, 1, 0.36, 1)",
            position: "relative"
          })
          .children(
            // Top Window Titlebar + SplitDropdownButtons ("Open in..." & Git Split Action)
            h.header.style({ ...wbTopChromeStyle, position: "relative", zIndex: "30" }).children(
              // Left: Window chrome + repo/worktree breadcrumb
              h.div.style({ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }).children(
                wbTrafficLights(h),
                isCompact960
                  ? h.button
                      .attrs({
                        type: "button",
                        "aria-label": "Toggle collapsed thread sidebar"
                      })
                      .style(
                        wbButtonStyle({
                          variant: "subtle",
                          compact: true,
                          active: model.railManualExpanded
                        })
                      )
                      .on("click", ChromeAndSplitLayoutMessage.ToggledRailManual())
                      .children(Icon(h, { name: "panel-left", size: 14 }), "Threads")
                  : null,
                h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
                  Icon(h, { name: "folder", size: 14 }),
                  h.span
                    .style({ color: WB_COLORS.inkPrimary, fontWeight: "600", fontSize: "13px" })
                    .children("openagents"),
                  h.span.style({ color: WB_COLORS.inkFaint }).children("/"),
                  wbBadge(h, {
                    label: "wt/workbench-parity",
                    tone: "neutral",
                    icon: "git-branch",
                    mono: true
                  })
                )
              ),

              // Right: SplitDropdownButton ("Open in <Target>" 29 targets) + Companion Git Split Action
              h.div.style({ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }).children(
                // 1) Open in <Target> SplitDropdownButton
                h.div.style({ position: "relative", display: "inline-flex", alignItems: "stretch" }).children(
                  h.button
                    .attrs({
                      type: "button",
                      "data-testid": "open-in-primary-btn"
                    })
                    .style({
                      ...wbButtonStyle({ variant: "secondary" }),
                      borderTopRightRadius: "0",
                      borderBottomRightRadius: "0",
                      borderRight: "none"
                    })
                    .on("click", ChromeAndSplitLayoutMessage.TriggeredPrimaryOpenIn())
                    .children(
                      Icon(h, { name: selectedTarget.icon, size: 14 }),
                      h.span.children(`Open in ${selectedTarget.name}`)
                    ),
                  h.button
                    .attrs({
                      type: "button",
                      "aria-label": "Choose from 29 Open-In IDE, Terminal, and OS targets",
                      "aria-expanded": `${model.openInMenuOpen}`,
                      "data-testid": "open-in-chevron-btn"
                    })
                    .style({
                      ...wbButtonStyle({ variant: "secondary", active: model.openInMenuOpen }),
                      borderTopLeftRadius: "0",
                      borderBottomLeftRadius: "0",
                      padding: "6px 8px"
                    })
                    .on("click", ChromeAndSplitLayoutMessage.ToggledOpenInMenu())
                    .children(
                      wbBadge(h, { label: "29", tone: "neutral", mono: true }),
                      Icon(h, { name: model.openInMenuOpen ? "chevron-up" : "chevron-down", size: 14 })
                    ),

                  // 29-Target Categorized Popover Menu
                  model.openInMenuOpen
                    ? h.div
                        .attrs({
                          role: "dialog",
                          "aria-label": "Open in 29 IDE, Terminal & OS targets",
                          "data-testid": "open-in-29-menu"
                        })
                        .style({
                          position: "absolute",
                          top: "calc(100% + 8px)",
                          right: "0",
                          width: "440px",
                          maxWidth: "90vw",
                          backgroundColor: WB_COLORS.surface0,
                          border: `1px solid ${WB_COLORS.hairlineStrong}`,
                          borderRadius: "10px",
                          padding: "10px",
                          display: "flex",
                          flexDirection: "column",
                          gap: "8px",
                          zIndex: "60"
                        })
                        .children(
                          // Search input + remembered badge
                          h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
                            h.div.style({ position: "relative", flex: "1" }).children(
                              h.input
                                .attrs({
                                  type: "search",
                                  placeholder: "Filter 29 targets (Zed, RustRover, Ghostty, Neovim…)",
                                  "aria-label": "Filter Open-In targets",
                                  "data-testid": "open-in-search-input"
                                })
                                .style(wbInputStyle(false))
                                .value(model.openInSearch)
                                .on("input", ({ value }) =>
                                  ChromeAndSplitLayoutMessage.UpdatedOpenInSearch({ value })
                                )
                            ),
                            h.button
                              .attrs({ type: "button", "aria-label": "Close Open-In menu" })
                              .style(wbButtonStyle({ variant: "ghost", compact: true }))
                              .on("click", ChromeAndSplitLayoutMessage.ClosedMenus())
                              .children(Icon(h, { name: "x", size: 14 }))
                          ),

                          // Category filter pills
                          h.div
                            .style({ display: "flex", alignItems: "center", gap: "5px", flexWrap: "wrap" })
                            .children(
                              (
                                [
                                  { id: "All", count: OPEN_IN_29_TARGETS.length },
                                  { id: "Editors", count: 10 },
                                  { id: "JetBrains", count: 6 },
                                  { id: "Terminals", count: 9 },
                                  { id: "System & Git", count: 4 }
                                ] as const
                              ).map((cat) =>
                                h.button
                                  .key(cat.id)
                                  .attrs({ type: "button" })
                                  .style(
                                    wbButtonStyle({
                                      variant: model.categoryFilter === cat.id ? "primary" : "subtle",
                                      compact: true
                                    })
                                  )
                                  .on(
                                    "click",
                                    ChromeAndSplitLayoutMessage.SelectedCategory({
                                      category: cat.id
                                    })
                                  )
                                  .children(`${cat.id} (${cat.count})`)
                              )
                            ),

                          // Categorized list of 29 targets
                          h.div
                            .style({
                              maxHeight: "290px",
                              overflowY: "auto",
                              display: "flex",
                              flexDirection: "column",
                              gap: "10px",
                              paddingRight: "2px"
                            })
                            .children(
                              filteredTargets.length === 0
                                ? h.div
                                    .style({
                                      padding: "18px",
                                      textAlign: "center",
                                      color: WB_COLORS.inkMuted
                                    })
                                    .children(`No IDE or terminal targets matching "${model.openInSearch}"`)
                                : categories.map((category) => {
                                    const items = filteredTargets.filter(
                                      (t) => t.category === category
                                    )
                                    if (items.length === 0) return null
                                    return h.div
                                      .key(category)
                                      .style({
                                        display: "flex",
                                        flexDirection: "column",
                                        gap: "3px"
                                      })
                                      .children(
                                        h.div
                                          .style({
                                            fontSize: "10.5px",
                                            fontWeight: "600",
                                            letterSpacing: "0.06em",
                                            textTransform: "uppercase",
                                            color: WB_COLORS.inkMuted,
                                            padding: "2px 6px"
                                          })
                                          .children(`${category} · ${items.length}`),
                                        items.map((item) => {
                                          const isRemembered = item.id === model.selectedTargetId
                                          return h.button
                                            .key(item.id)
                                            .attrs({
                                              type: "button",
                                              "data-testid": `open-in-target-${item.id}`
                                            })
                                            .style({
                                              display: "flex",
                                              alignItems: "center",
                                              justifyContent: "space-between",
                                              gap: "8px",
                                              width: "100%",
                                              padding: "6px 8px",
                                              borderRadius: "6px",
                                              border: `1px solid ${
                                                isRemembered ? WB_COLORS.hairlineStrong : "transparent"
                                              }`,
                                              backgroundColor: isRemembered
                                                ? WB_COLORS.surface2
                                                : WB_COLORS.surface1,
                                              color: WB_COLORS.inkPrimary,
                                              fontFamily: WB_FONTS.sans,
                                              fontSize: "12.5px",
                                              cursor: "pointer",
                                              textAlign: "left"
                                            })
                                            .on("pointerenter", () =>
                                              ChromeAndSplitLayoutMessage.HoveredTarget({
                                                id: item.id
                                              })
                                            )
                                            .on("click", () =>
                                              ChromeAndSplitLayoutMessage.PickedOpenInTarget({
                                                id: item.id
                                              })
                                            )
                                            .children(
                                              h.span
                                                .style({
                                                  display: "inline-flex",
                                                  alignItems: "center",
                                                  gap: "8px"
                                                })
                                                .children(
                                                  Icon(h, { name: item.icon, size: 14 }),
                                                  h.span
                                                    .style({ fontWeight: isRemembered ? "600" : "400" })
                                                    .children(item.name)
                                                ),
                                              h.span
                                                .style({
                                                  display: "inline-flex",
                                                  alignItems: "center",
                                                  gap: "6px"
                                                })
                                                .children(
                                                  isRemembered
                                                    ? wbBadge(h, {
                                                        label: "Default",
                                                        tone: "ok",
                                                        icon: "check"
                                                      })
                                                    : null,
                                                  item.shortcut ? wbKbd(h, item.shortcut) : null
                                                )
                                            )
                                        })
                                      )
                                  })
                            ),

                          // Live CLI launch command preview footer
                          h.div
                            .attrs({ "data-testid": "open-in-cli-preview" })
                            .style({
                              padding: "8px 10px",
                              borderRadius: "7px",
                              backgroundColor: WB_COLORS.void,
                              border: `1px solid ${WB_COLORS.hairline}`,
                              display: "flex",
                              flexDirection: "column",
                              gap: "4px"
                            })
                            .children(
                              h.div
                                .style({
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  fontSize: "11px",
                                  color: WB_COLORS.inkMuted
                                })
                                .children(
                                  h.span.children(`CLI Launch Preview · ${activePreviewTarget.name}`),
                                  h.span.children("Remembers default on pick")
                                ),
                              h.code
                                .style({
                                  fontFamily: WB_FONTS.mono,
                                  fontSize: "11.5px",
                                  color: WB_COLORS.ok,
                                  wordBreak: "break-all"
                                })
                                .children(`$ ${activePreviewTarget.cliPreview}`)
                            )
                        )
                    : null
                ),

                // 2) Companion Git Split Action (Commit 4 files | Commit & Push | Commit & Create PR | Amend)
                h.div.style({ position: "relative", display: "inline-flex", alignItems: "stretch" }).children(
                  h.button
                    .attrs({
                      type: "button",
                      "data-testid": "git-split-primary-btn"
                    })
                    .style({
                      ...wbButtonStyle({ variant: "primary" }),
                      borderTopRightRadius: "0",
                      borderBottomRightRadius: "0"
                    })
                    .on("click", ChromeAndSplitLayoutMessage.TriggeredPrimaryGitAction())
                    .children(
                      Icon(h, { name: selectedGit.icon, size: 14 }),
                      h.span.children(selectedGit.label),
                      h.span
                        .style({
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "4px",
                          padding: "1px 6px",
                          borderRadius: "999px",
                          backgroundColor: "rgba(9, 9, 11, 0.86)",
                          fontFamily: WB_FONTS.mono,
                          fontSize: "11px",
                          fontWeight: "600"
                        })
                        .children(
                          h.span.style({ color: WB_COLORS.ok }).children("+84"),
                          h.span.style({ color: WB_COLORS.alert }).children("-19")
                        )
                    ),
                  h.button
                    .attrs({
                      type: "button",
                      "aria-label": "Choose Git split action",
                      "aria-expanded": `${model.gitMenuOpen}`,
                      "data-testid": "git-split-chevron-btn"
                    })
                    .style({
                      ...wbButtonStyle({ variant: "primary" }),
                      borderTopLeftRadius: "0",
                      borderBottomLeftRadius: "0",
                      borderLeft: "1px solid rgba(9, 9, 11, 0.28)",
                      padding: "6px 8px"
                    })
                    .on("click", ChromeAndSplitLayoutMessage.ToggledGitMenu())
                    .children(
                      Icon(h, { name: model.gitMenuOpen ? "chevron-up" : "chevron-down", size: 14 })
                    ),

                  model.gitMenuOpen
                    ? h.div
                        .attrs({
                          role: "dialog",
                          "aria-label": "Git Split Actions",
                          "data-testid": "git-split-menu"
                        })
                        .style({
                          position: "absolute",
                          top: "calc(100% + 8px)",
                          right: "0",
                          width: "360px",
                          backgroundColor: WB_COLORS.surface0,
                          border: `1px solid ${WB_COLORS.hairlineStrong}`,
                          borderRadius: "10px",
                          padding: "10px",
                          display: "flex",
                          flexDirection: "column",
                          gap: "8px",
                          zIndex: "60"
                        })
                        .children(
                          h.div
                            .style({
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between"
                            })
                            .children(
                              h.span
                                .style({
                                  fontSize: "11.5px",
                                  fontWeight: "600",
                                  color: WB_COLORS.inkPrimary
                                })
                                .children("Staged Working Tree · 4 files"),
                              h.span
                                .style({ fontFamily: WB_FONTS.mono, fontSize: "11.5px" })
                                .children(
                                  h.span.style({ color: WB_COLORS.ok }).children("+84 "),
                                  h.span.style({ color: WB_COLORS.alert }).children("-19")
                                )
                            ),
                          h.input
                            .attrs({
                              type: "text",
                              "aria-label": "Commit message",
                              placeholder: "Commit message…"
                            })
                            .style(wbInputStyle(true))
                            .value(model.commitMessage)
                            .on("input", ({ value }) =>
                              ChromeAndSplitLayoutMessage.UpdatedCommitMessage({ value })
                            ),
                          h.div
                            .style({ display: "flex", flexDirection: "column", gap: "4px" })
                            .children(
                              GIT_SPLIT_ACTIONS.map((action) => {
                                const active = action.id === model.selectedGitAction
                                return h.button
                                  .key(action.id)
                                  .attrs({
                                    type: "button",
                                    "data-testid": `git-action-${action.id}`
                                  })
                                  .style({
                                    display: "flex",
                                    alignItems: "flex-start",
                                    justifyContent: "space-between",
                                    gap: "8px",
                                    padding: "7px 9px",
                                    borderRadius: "7px",
                                    border: `1px solid ${
                                      active ? WB_COLORS.hairlineStrong : WB_COLORS.hairlineSubtle
                                    }`,
                                    backgroundColor: active ? WB_COLORS.surface2 : WB_COLORS.surface1,
                                    color: WB_COLORS.inkPrimary,
                                    cursor: "pointer",
                                    textAlign: "left"
                                  })
                                  .on("click", () =>
                                    ChromeAndSplitLayoutMessage.PickedGitAction({ id: action.id })
                                  )
                                  .children(
                                    h.div
                                      .style({ display: "flex", alignItems: "flex-start", gap: "8px" })
                                      .children(
                                        Icon(h, { name: action.icon, size: 14 }),
                                        h.div.children(
                                          h.div
                                            .style({ fontSize: "12.5px", fontWeight: "600" })
                                            .children(action.label),
                                          h.div
                                            .style({
                                              fontSize: "11px",
                                              color: WB_COLORS.inkMuted,
                                              marginTop: "2px"
                                            })
                                            .children(action.sublabel)
                                        )
                                      ),
                                    active ? Icon(h, { name: "check", size: 14 }) : null
                                  )
                              })
                            )
                        )
                    : null
                )
              )
            ),

            // Split Workspace Sub-toolbar (Click-presets + Auto-collapse status + Last CLI dispatch)
            h.div
              .style({
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "10px",
                padding: "7px 14px",
                backgroundColor: WB_COLORS.surface1,
                borderBottom: `1px solid ${WB_COLORS.hairline}`,
                flexWrap: "wrap"
              })
              .children(
                h.div.style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
                  h.span
                    .style({ fontSize: "11.5px", color: WB_COLORS.inkMuted })
                    .children("Split Presets:"),
                  (
                    [
                      { ratio: 34, label: "34 / 66" },
                      { ratio: 50, label: "50 / 50 (Reset)" },
                      { ratio: 66, label: "66 / 34" }
                    ] as const
                  ).map((preset) =>
                    h.button
                      .key(String(preset.ratio))
                      .attrs({ type: "button" })
                      .style(
                        wbButtonStyle({
                          variant: "subtle",
                          compact: true,
                          active: model.splitRatio === preset.ratio,
                          mono: true
                        })
                      )
                      .on(
                        "click",
                        ChromeAndSplitLayoutMessage.SetSplitPreset({ ratio: preset.ratio })
                      )
                      .children(preset.label)
                  ),
                  wbKbd(h, "←/→ ±4%"),
                  wbKbd(h, "⇧+←/→ ±10%"),
                  wbKbd(h, "Double-click sash = 50/50")
                ),

                h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
                  isNarrow720
                    ? wbBadge(h, {
                        label: "720px Auto-Collapsed Split → Single-Pane Tabs",
                        tone: "warn",
                        icon: "smartphone"
                      })
                    : isCompact960
                      ? wbBadge(h, {
                          label: "960px Auto-Collapsed Thread Rail",
                          tone: "info",
                          icon: "tablet"
                        })
                      : wbBadge(h, {
                          label: "3-Zone Desktop Split Active",
                          tone: "ok",
                          icon: "monitor"
                        }),
                  h.code
                    .style({
                      fontFamily: WB_FONTS.mono,
                      fontSize: "11px",
                      color: WB_COLORS.inkMuted,
                      maxWidth: "340px",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap"
                    })
                    .children(
                      model.executionCount > 0
                        ? `Ran #${model.executionCount}: ${model.lastExecutedCommand}`
                        : `Ready: ${model.lastExecutedCommand}`
                    )
                )
              ),

            // Workspace Body: Collapsible Thread Rail + ResizableSplitPane
            h.div
              .style({
                flex: "1",
                display: "flex",
                minHeight: "480px",
                backgroundColor: WB_COLORS.void,
                position: "relative"
              })
              .children(
                // Left Thread Inbox Rail (auto-collapses at <=960px unless manually opened)
                showLeftRail
                  ? h.aside
                      .attrs({ "aria-label": "Active workspace threads" })
                      .style({
                        width: "216px",
                        flexShrink: "0",
                        backgroundColor: WB_COLORS.surface0,
                        borderRight: `1px solid ${WB_COLORS.hairline}`,
                        padding: "12px 10px",
                        display: "flex",
                        flexDirection: "column",
                        gap: "6px"
                      })
                      .children(
                        h.div
                          .style({
                            fontSize: "11px",
                            fontWeight: "600",
                            letterSpacing: "0.05em",
                            textTransform: "uppercase",
                            color: WB_COLORS.inkMuted,
                            padding: "2px 6px"
                          })
                          .children("Active Threads"),
                        (
                          [
                            {
                              title: "Bucket 3 Workbench Organisms",
                              meta: "+84 -19 · 2m",
                              state: "working" as const
                            },
                            {
                              title: "SessionRunner steer handoff",
                              meta: "Verified · 18m",
                              state: "semantic" as const
                            },
                            {
                              title: "Psionic Qwen4 KV paging",
                              meta: "Idle · 1h",
                              state: "idle" as const
                            }
                          ] as const
                        ).map((thread, idx) =>
                          h.div
                            .key(thread.title)
                            .style({
                              padding: "8px",
                              borderRadius: "7px",
                              backgroundColor: idx === 0 ? WB_COLORS.surface1 : "transparent",
                              border: `1px solid ${
                                idx === 0 ? WB_COLORS.hairline : "transparent"
                              }`,
                              display: "flex",
                              flexDirection: "column",
                              gap: "3px"
                            })
                            .children(
                              h.div
                                .style({ display: "flex", alignItems: "center", gap: "7px" })
                                .children(
                                  RingGlyph(h, {
                                    state: thread.state,
                                    tone: thread.state === "semantic" ? "ok" : undefined,
                                    size: 10,
                                    decorative: true
                                  }),
                                  h.span
                                    .style({
                                      fontSize: "12px",
                                      fontWeight: idx === 0 ? "600" : "400",
                                      color: WB_COLORS.inkPrimary
                                    })
                                    .children(thread.title)
                                ),
                              h.span
                                .style({
                                  fontSize: "11px",
                                  fontFamily: WB_FONTS.mono,
                                  color: WB_COLORS.inkMuted,
                                  paddingLeft: "17px"
                                })
                                .children(thread.meta)
                            )
                        )
                      )
                  : null,

                // Narrow 720px Auto-Collapsed Tabbed Mode OR Full ResizableSplitPane
                isNarrow720
                  ? h.div
                      .attrs({ "data-testid": "auto-collapsed-720-view" })
                      .style({
                        flex: "1",
                        display: "flex",
                        flexDirection: "column"
                      })
                      .children(
                        h.div
                          .style({
                            display: "flex",
                            gap: "6px",
                            padding: "8px 12px",
                            backgroundColor: WB_COLORS.surface0,
                            borderBottom: `1px solid ${WB_COLORS.hairline}`
                          })
                          .children(
                            h.button
                              .attrs({ type: "button" })
                              .style(
                                wbButtonStyle({
                                  variant:
                                    model.mobileActiveTab === "primary" ? "primary" : "subtle",
                                  compact: true
                                })
                              )
                              .on(
                                "click",
                                ChromeAndSplitLayoutMessage.SetMobileTab({ tab: "primary" })
                              )
                              .children("1 · Agent Session Pane"),
                            h.button
                              .attrs({ type: "button" })
                              .style(
                                wbButtonStyle({
                                  variant:
                                    model.mobileActiveTab === "secondary" ? "primary" : "subtle",
                                  compact: true
                                })
                              )
                              .on(
                                "click",
                                ChromeAndSplitLayoutMessage.SetMobileTab({ tab: "secondary" })
                              )
                              .children("2 · Diff & Inspector (+84 -19)")
                          ),
                        model.mobileActiveTab === "primary"
                          ? renderPrimaryAgentPane(h, selectedTarget, 100)
                          : renderSecondaryInspectorPane(h, selectedGit, 100)
                      )
                  : // Interactive ResizableSplitPane with 16px Straddled Sash
                    h.div
                      .attrs({
                        "data-testid": "resizable-split-pane",
                        "data-orientation": model.orientation
                      })
                      .style({
                        flex: "1",
                        display: "flex",
                        flexDirection: model.orientation === "horizontal" ? "row" : "column",
                        position: "relative",
                        overflow: "hidden",
                        userSelect: model.draggingSash ? "none" : "auto"
                      })
                      .children(
                        // Pane A (Primary Agent Stream)
                        h.div
                          .style(
                            model.orientation === "horizontal"
                              ? {
                                  width: `${model.splitRatio}%`,
                                  minWidth: "20%",
                                  maxWidth: "80%",
                                  display: "flex",
                                  flexDirection: "column"
                                }
                              : {
                                  height: `${model.splitRatio}%`,
                                  minHeight: "120px",
                                  display: "flex",
                                  flexDirection: "column"
                                }
                          )
                          .children(renderPrimaryAgentPane(h, selectedTarget, model.splitRatio)),

                        // 16px Straddled Interactive Sash (`role="separator"`, `aria-valuenow`, Arrow keys, dblclick 50/50, pointer drag)
                        h.div
                          .attrs({
                            role: "separator",
                            tabindex: "0",
                            "aria-label":
                              "Workspace split sash (Arrow keys ±4%, Shift+Arrow ±10%, double-click resets 50/50)",
                            "aria-valuenow": `${model.splitRatio}`,
                            "aria-valuemin": "20",
                            "aria-valuemax": "80",
                            "aria-orientation":
                              model.orientation === "horizontal" ? "vertical" : "horizontal",
                            "data-testid": "split-sash-separator"
                          })
                          .style(
                            model.orientation === "horizontal"
                              ? {
                                  width: "16px",
                                  margin: "0 -8px",
                                  zIndex: "20",
                                  cursor: "col-resize",
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  position: "relative",
                                  flexShrink: "0",
                                  outline: "none"
                                }
                              : {
                                  height: "16px",
                                  margin: "-8px 0",
                                  zIndex: "20",
                                  cursor: "row-resize",
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  position: "relative",
                                  flexShrink: "0",
                                  outline: "none"
                                }
                          )
                          .on("pointerenter", () =>
                            ChromeAndSplitLayoutMessage.SetSashHover({ hovered: true })
                          )
                          .on("pointerleave", () =>
                            ChromeAndSplitLayoutMessage.SetSashHover({ hovered: false })
                          )
                          .on("dblclick", ChromeAndSplitLayoutMessage.ResetSplitFiftyFifty())
                          .on(
                            "pointerdown",
                            (ev) =>
                              ChromeAndSplitLayoutMessage.StartedSashDrag({
                                coord: model.orientation === "horizontal" ? ev.x : ev.y
                              }),
                            { capturePointer: true }
                          )
                          .on("pointermove", (ev) =>
                            model.draggingSash
                              ? ChromeAndSplitLayoutMessage.MovedSashDrag({
                                  coord: model.orientation === "horizontal" ? ev.x : ev.y
                                })
                              : undefined
                          )
                          .on("pointerup", () => ChromeAndSplitLayoutMessage.EndedSashDrag())
                          .on("pointercancel", () => ChromeAndSplitLayoutMessage.EndedSashDrag())
                          .on(
                            "keydown",
                            (ev) => {
                              const step = ev.shift ? 10 : 4
                              if (ev.key === "ArrowLeft" || ev.key === "ArrowUp") {
                                return ChromeAndSplitLayoutMessage.NudgedSplit({ delta: -step })
                              }
                              if (ev.key === "ArrowRight" || ev.key === "ArrowDown") {
                                return ChromeAndSplitLayoutMessage.NudgedSplit({ delta: step })
                              }
                              if (ev.key === "Home") {
                                return ChromeAndSplitLayoutMessage.SetSplitPreset({ ratio: 24 })
                              }
                              if (ev.key === "End") {
                                return ChromeAndSplitLayoutMessage.SetSplitPreset({ ratio: 76 })
                              }
                              if (ev.key === "Enter" || ev.key === "0") {
                                return ChromeAndSplitLayoutMessage.ResetSplitFiftyFifty()
                              }
                              return undefined
                            },
                            { preventDefault: true }
                          )
                          .children(
                            // Visual 1px hairline centered inside the 16px hit zone
                            h.div.style(
                              model.orientation === "horizontal"
                                ? {
                                    width: sashActive ? "2px" : "1px",
                                    height: "100%",
                                    backgroundColor: sashActive
                                      ? WB_COLORS.info
                                      : WB_COLORS.hairlineStrong,
                                    transition: "background-color 120ms ease"
                                  }
                                : {
                                    height: sashActive ? "2px" : "1px",
                                    width: "100%",
                                    backgroundColor: sashActive
                                      ? WB_COLORS.info
                                      : WB_COLORS.hairlineStrong,
                                    transition: "background-color 120ms ease"
                                  }
                            ),
                            // Floating ratio pill indicator on sash
                            h.span
                              .style({
                                position: "absolute",
                                padding: "2px 6px",
                                borderRadius: "999px",
                                backgroundColor: sashActive
                                  ? WB_COLORS.surface2
                                  : WB_COLORS.surface1,
                                border: `1px solid ${
                                  sashActive ? WB_COLORS.infoBorder : WB_COLORS.hairlineStrong
                                }`,
                                color: sashActive ? WB_COLORS.inkPrimary : WB_COLORS.inkMuted,
                                fontFamily: WB_FONTS.mono,
                                fontSize: "10px",
                                pointerEvents: "none",
                                whiteSpace: "nowrap"
                              })
                              .children(`${model.splitRatio}%`)
                          ),

                        // Pane B (Secondary Diff & Artifact Inspector)
                        h.div
                          .style({
                            flex: "1",
                            minWidth: "20%",
                            display: "flex",
                            flexDirection: "column"
                          })
                          .children(
                            renderSecondaryInspectorPane(
                              h,
                              selectedGit,
                              100 - model.splitRatio
                            )
                          )
                      )
              )
          )
      )
  }
})

const renderPrimaryAgentPane = <Msg>(
  h: Html.H<Msg>,
  selectedTarget: OpenInTargetSpec,
  pct: number
) =>
  h.section
    .style({
      flex: "1",
      padding: "16px 18px",
      backgroundColor: WB_COLORS.void,
      display: "flex",
      flexDirection: "column",
      justifyContent: "space-between",
      gap: "14px"
    })
    .children(
      h.div.style({ display: "flex", flexDirection: "column", gap: "12px" }).children(
        h.div
          .style({
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px"
          })
          .children(
            h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
              RingGlyph(h, { state: "working", size: 12 }),
              h.span
                .style({ color: WB_COLORS.inkPrimary, fontWeight: "600", fontSize: "13.5px" })
                .children("Agent Session · Primary Pane"),
              wbBadge(h, { label: `${pct}%`, tone: "neutral", mono: true })
            ),
            wbBadge(h, {
              label: `Bound IDE: ${selectedTarget.name}`,
              tone: "info",
              icon: selectedTarget.icon
            })
          ),

        h.div
          .style({
            padding: "12px 14px",
            borderRadius: "9px",
            backgroundColor: WB_COLORS.surface0,
            border: `1px solid ${WB_COLORS.hairline}`,
            display: "flex",
            flexDirection: "column",
            gap: "6px"
          })
          .children(
            h.div
              .style({ fontSize: "12px", color: WB_COLORS.inkMuted })
              .children("Prompt · Chris"),
            h.div
              .style({ fontSize: "13px", color: WB_COLORS.inkPrimary })
              .children(
                "Wire the 16px straddled split sash with keyboard nudge, double-click 50/50 reset, and 29 external Open-In launcher targets."
              )
          ),

        h.div
          .style({
            padding: "12px 14px",
            borderRadius: "9px",
            backgroundColor: WB_COLORS.surface1,
            border: `1px solid ${WB_COLORS.hairline}`,
            display: "flex",
            flexDirection: "column",
            gap: "8px"
          })
          .children(
            h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
              RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
              h.span
                .style({
                  fontFamily: WB_FONTS.mono,
                  fontSize: "12px",
                  color: WB_COLORS.inkPrimary
                })
                .children("Edit packages/agent/src/SessionRunner.ts (+48 -11)")
            ),
            h.div
              .style({ fontSize: "12.5px", color: WB_COLORS.inkBody })
              .children(
                "Focus the central sash and press ArrowLeft / ArrowRight (±4%), Shift+Arrow (±10%), drag with pointer capture, or double-click the sash to snap back to 50/50."
              )
          )
      ),

      h.div
        .style({
          padding: "9px 12px",
          borderRadius: "8px",
          backgroundColor: WB_COLORS.surface0,
          border: `1px solid ${WB_COLORS.hairline}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          fontFamily: WB_FONTS.mono,
          fontSize: "11.5px",
          color: WB_COLORS.inkMuted
        })
        .children(
          h.span.children(`1-Click Handoff → ${selectedTarget.cliPreview}`),
          wbBadge(h, { label: "Psionic Mono", mono: true })
        )
    )

const renderSecondaryInspectorPane = <Msg>(
  h: Html.H<Msg>,
  selectedGit: GitSplitActionSpec,
  pct: number
) =>
  h.section
    .style({
      flex: "1",
      padding: "16px 18px",
      backgroundColor: WB_COLORS.surface0,
      display: "flex",
      flexDirection: "column",
      justifyContent: "space-between",
      gap: "12px"
    })
    .children(
      h.div.style({ display: "flex", flexDirection: "column", gap: "10px" }).children(
        h.div
          .style({
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px"
          })
          .children(
            h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
              Icon(h, { name: "git-diff", size: 16 }),
              h.span
                .style({ color: WB_COLORS.inkPrimary, fontWeight: "600", fontSize: "13.5px" })
                .children("Staged Diff & Artifact Pane"),
              wbBadge(h, { label: `${pct}%`, tone: "neutral", mono: true })
            ),
            wbBadge(h, { label: "+84 -19 · 4 files", tone: "ok", mono: true })
          ),

        (
          [
            { file: "packages/agent/src/SessionRunner.ts", add: "+48", del: "-11" },
            { file: "packages/ui/src/SplitDropdownButton.ts", add: "+22", del: "-4" },
            { file: "packages/ui/src/ResizableSplitPane.ts", add: "+10", del: "-3" },
            { file: "apps/desktop/src/openInRegistry.ts", add: "+4", del: "-1" }
          ] as const
        ).map((row) =>
          h.div
            .key(row.file)
            .style({
              padding: "8px 10px",
              borderRadius: "7px",
              backgroundColor: WB_COLORS.surface1,
              border: `1px solid ${WB_COLORS.hairline}`,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              fontFamily: WB_FONTS.mono,
              fontSize: "12px"
            })
            .children(
              h.span.style({ color: WB_COLORS.inkPrimary }).children(row.file),
              h.span.style({ display: "inline-flex", gap: "6px" }).children(
                h.span.style({ color: WB_COLORS.ok }).children(row.add),
                h.span.style({ color: WB_COLORS.alert }).children(row.del)
              )
            )
        )
      ),

      h.div
        .style({
          padding: "9px 12px",
          borderRadius: "8px",
          backgroundColor: WB_COLORS.void,
          border: `1px solid ${WB_COLORS.hairline}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          fontSize: "12px"
        })
        .children(
          h.span
            .style({ color: WB_COLORS.inkMuted })
            .children(`Selected Git Split Action: ${selectedGit.label}`),
          h.code
            .style({ fontFamily: WB_FONTS.mono, fontSize: "11px", color: WB_COLORS.info })
            .children(selectedGit.cliPreview)
        )
    )
