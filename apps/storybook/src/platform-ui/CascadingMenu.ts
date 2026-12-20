import { Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon, type IconName } from "@openagentsinc/ui"

export type CascadingMenuSectionFocus = "all" | "submenus" | "checks-radios" | "quick-actions"
export type SubmenuId = "open-ide" | "share-export" | "assign-reviewer"
export type DiffModeChoice = "split" | "unified"
export type DensityChoice = "compact" | "comfortable"

interface SubmenuEntry {
  readonly id: string
  readonly label: string
  readonly meta: string
  readonly shortcut?: string | undefined
  readonly icon: IconName
}

interface SubmenuSpec {
  readonly id: SubmenuId
  readonly label: string
  readonly icon: IconName
  readonly badge: string
  readonly anchorY: number
  readonly entries: ReadonlyArray<SubmenuEntry>
}

interface QuickActionTargetRow {
  readonly id: string
  readonly label: string
  readonly path: string
  readonly icon: IconName
}

const SUBMENUS: ReadonlyArray<SubmenuSpec> = [
  {
    id: "open-ide",
    label: "Open in IDE",
    icon: "laptop",
    badge: "5 editors",
    anchorY: 54,
    entries: [
      { id: "ide-psionic", label: "Psionic Code", meta: "Native IPC", shortcut: "⌘O", icon: "openagents" },
      { id: "ide-zed", label: "Zed Nightly", meta: "CLIgpui", shortcut: "⌥Z", icon: "zap" },
      { id: "ide-cursor", label: "Cursor", meta: "URI handler", icon: "code" },
      { id: "ide-nvim", label: "Neovim (RPC socket)", meta: "/tmp/nvim.sock", shortcut: "⌃N", icon: "terminal" },
      { id: "ide-xcode", label: "Xcode 16.3", meta: "Workspace", icon: "wrench" }
    ]
  },
  {
    id: "share-export",
    label: "Share & Export",
    icon: "upload",
    badge: "ATIF",
    anchorY: 90,
    entries: [
      { id: "exp-link", label: "Copy ATIF-v2.0 Permalink", meta: "Signed URL", shortcut: "⇧⌘C", icon: "copy" },
      { id: "exp-patch", label: "Export Unified Patch", meta: ".diff · 14.2 KB", shortcut: "⌘E", icon: "git-diff" },
      { id: "exp-bundle", label: "Download Trajectory JSONL", meta: "48 turns", icon: "download" },
      { id: "exp-pr", label: "Open Draft Pull Request", meta: "main ← feat/menu", icon: "git-pull-request" }
    ]
  },
  {
    id: "assign-reviewer",
    label: "Assign Reviewer",
    icon: "users",
    badge: "4 online",
    anchorY: 126,
    entries: [
      { id: "rev-vera", label: "@vera-verifier", meta: "Auto-check agent", shortcut: "1", icon: "bot" },
      { id: "rev-kai", label: "@kai-kernel", meta: "Runtime & Rust", shortcut: "2", icon: "cpu" },
      { id: "rev-mira", label: "@mira-security", meta: "Seatbelt & Policy", shortcut: "3", icon: "shield" },
      { id: "rev-devon", label: "@devon-ui", meta: "Effect UI & Design", shortcut: "4", icon: "palette" }
    ]
  }
]

const CHECKBOX_OPTIONS: ReadonlyArray<{
  readonly id: string
  readonly label: string
  readonly shortcut: string
}> = [
  { id: "line-numbers", label: "Show line numbers", shortcut: "⌘L" },
  { id: "word-wrap", label: "Word wrap", shortcut: "⌥Z" },
  { id: "inline-blame", label: "Inline blame", shortcut: "⇧⌘B" },
  { id: "auto-verify", label: "Auto-verify", shortcut: "⌘V" }
]

const INITIAL_WORKSPACE_ROWS: ReadonlyArray<QuickActionTargetRow> = [
  { id: "row-menu", label: "CascadingMenu.ts", path: "packages/ui/src/Menu.ts", icon: "file-code" },
  { id: "row-turn", label: "turn-engine.ts", path: "packages/runtime/src/turn.ts", icon: "cpu" },
  { id: "row-policy", label: "seatbelt.sb", path: "crates/sandbox/seatbelt.sb", icon: "shield" }
]

export const CascadingMenuProps = Schema.Struct({
  sectionFocus: Schema.Literals(["all", "submenus", "checks-radios", "quick-actions"]),
  initialSubmenu: Schema.Literals(["none", "open-ide", "share-export", "assign-reviewer"]),
  showSafeTriangle: Schema.Boolean,
  alwaysShowRowActions: Schema.Boolean,
  diffMode: Schema.Literals(["split", "unified"]),
  density: Schema.Literals(["compact", "comfortable"])
})
export type CascadingMenuProps = typeof CascadingMenuProps.Type

const WorkspaceRowSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  path: Schema.String,
  pinned: Schema.Boolean,
  renameCount: Schema.Number,
  deleted: Schema.Boolean
})

const CascadingMenuModel = Schema.Struct({
  menuOpen: Schema.Boolean,
  activeRootIndex: Schema.Number,
  openSubmenu: Schema.NullOr(Schema.Literals(["open-ide", "share-export", "assign-reviewer"])),
  activeSubIndex: Schema.Number,
  showSafeTriangle: Schema.Boolean,
  pointerOffsetY: Schema.Number,
  hoveredRowId: Schema.NullOr(Schema.String),
  checkedIds: Schema.Array(Schema.String),
  diffMode: Schema.Literals(["split", "unified"]),
  density: Schema.Literals(["compact", "comfortable"]),
  rows: Schema.Array(WorkspaceRowSchema),
  actionLog: Schema.Array(Schema.String),
  syncedPropsKey: Schema.String
})

const CascadingMenuMessage = UiSchema.TaggedEnum({
  SyncedProps: { propsKey: Schema.String },
  ToggledMenuOpen: {},
  ToggledSafeTriangle: {},
  HoveredSubmenuTrigger: { submenu: Schema.Literals(["open-ide", "share-export", "assign-reviewer"]), rootIndex: Schema.Number },
  SelectedSubmenuEntry: { submenuLabel: Schema.String, entryLabel: Schema.String, index: Schema.Number },
  HoveredSubmenuEntry: { index: Schema.Number },
  ToggledCheckbox: { id: Schema.String, label: Schema.String },
  SelectedDiffMode: { mode: Schema.Literals(["split", "unified"]) },
  SelectedDensity: { density: Schema.Literals(["compact", "comfortable"]) },
  HoveredWorkspaceRow: { rowId: Schema.NullOr(Schema.String) },
  TriggeredRowQuickAction: {
    rowId: Schema.String,
    action: Schema.Literals(["pin", "rename", "delete", "restore"])
  },
  HandledKeyDown: { key: Schema.String },
  ClearedLog: {}
})

const makePropsKey = (p: CascadingMenuProps): string =>
  `${p.sectionFocus}|${p.initialSubmenu}|${p.showSafeTriangle}|${p.alwaysShowRowActions}|${p.diffMode}|${p.density}`

const appendLog = (existing: ReadonlyArray<string>, entry: string): Array<string> =>
  [entry, ...existing].slice(0, 8)

export const CascadingMenuShowcase = Html.component({
  name: "CascadingMenuShowcase",
  props: CascadingMenuProps,
  model: CascadingMenuModel,
  message: CascadingMenuMessage,
  restore: false
}).make({
  init: ($) => {
    const initialSub =
      $.props.initialSubmenu === "none" ? null : $.props.initialSubmenu
    const initialRootIdx =
      initialSub === "share-export" ? 1 : initialSub === "assign-reviewer" ? 2 : 0
    return {
      menuOpen: true,
      activeRootIndex: initialRootIdx,
      openSubmenu: initialSub,
      activeSubIndex: 0,
      showSafeTriangle: $.props.showSafeTriangle,
      pointerOffsetY: SUBMENUS[initialRootIdx]?.anchorY ?? 54,
      hoveredRowId: $.props.alwaysShowRowActions ? "row-menu" : null,
      checkedIds: ["line-numbers", "auto-verify"],
      diffMode: $.props.diffMode,
      density: $.props.density,
      rows: INITIAL_WORKSPACE_ROWS.map((r, idx) => ({
        id: r.id,
        label: r.label,
        path: r.path,
        pinned: idx === 0,
        renameCount: 0,
        deleted: false
      })),
      actionLog: [
        "Menu.Root mounted · roving tabindex + safe-triangle corridor armed",
        initialSub !== null
          ? `Menu.Sub(${initialSub}) opened with diagonal hover corridor`
          : "Ready · use ↑/↓/→/← or hover any Menu.Sub trigger"
      ],
      syncedPropsKey: makePropsKey($.props)
    }
  },
  subscriptions: ({ model, props }) => {
    const nextKey = makePropsKey(props)
    if (nextKey === model.syncedPropsKey) return []
    return [
      Subscription.make("cascading-menu/sync-props", [nextKey], ([k]) =>
        Stream.succeed(CascadingMenuMessage.SyncedProps({ propsKey: k }))
      )
    ]
  },
  update: {
    SyncedProps: ($, { propsKey }) => {
      const sub = $.props.initialSubmenu === "none" ? null : $.props.initialSubmenu
      const idx = sub === "share-export" ? 1 : sub === "assign-reviewer" ? 2 : 0
      return $.evolve({
        openSubmenu: sub,
        activeRootIndex: idx,
        pointerOffsetY: SUBMENUS[idx]?.anchorY ?? 54,
        showSafeTriangle: $.props.showSafeTriangle,
        diffMode: $.props.diffMode,
        density: $.props.density,
        syncedPropsKey: propsKey
      })
    },
    ToggledMenuOpen: ($) =>
      $.evolve({
        menuOpen: !$.model.menuOpen,
        actionLog: appendLog(
          $.model.actionLog,
          !$.model.menuOpen ? "Menu.Trigger -> opened compound menu" : "Menu.Trigger -> closed menu"
        )
      }),
    ToggledSafeTriangle: ($) => {
      const next = !$.model.showSafeTriangle
      const fallbackSub: SubmenuId = $.model.openSubmenu ?? "open-ide"
      return $.evolve({
        showSafeTriangle: next,
        openSubmenu: next ? fallbackSub : $.model.openSubmenu,
        actionLog: appendLog(
          $.model.actionLog,
          next
            ? "Safe-triangle SVG corridor overlay enabled (180ms diagonal grace)"
            : "Safe-triangle SVG corridor overlay hidden"
        )
      })
    },
    HoveredSubmenuTrigger: ($, { submenu, rootIndex }) => {
      const spec = SUBMENUS[rootIndex]
      return $.evolve({
        activeRootIndex: rootIndex,
        openSubmenu: submenu,
        activeSubIndex: 0,
        pointerOffsetY: spec?.anchorY ?? 54
      })
    },
    HoveredSubmenuEntry: ($, { index }) => $.evolve({ activeSubIndex: index }),
    SelectedSubmenuEntry: ($, { submenuLabel, entryLabel, index }) =>
      $.evolve({
        activeSubIndex: index,
        actionLog: appendLog($.model.actionLog, `Menu.Sub [${submenuLabel}] -> ${entryLabel}`)
      }),
    ToggledCheckbox: ($, { id, label }) => {
      const exists = $.model.checkedIds.includes(id)
      const next = exists
        ? $.model.checkedIds.filter((item) => item !== id)
        : [...$.model.checkedIds, id]
      return $.evolve({
        checkedIds: next,
        actionLog: appendLog(
          $.model.actionLog,
          `CheckboxItem [${label}] -> ${exists ? "unchecked" : "checked"}`
        )
      })
    },
    SelectedDiffMode: ($, { mode }) =>
      $.evolve({
        diffMode: mode,
        actionLog: appendLog($.model.actionLog, `RadioGroup [Diff mode] -> ${mode}`)
      }),
    SelectedDensity: ($, { density }) =>
      $.evolve({
        density,
        actionLog: appendLog($.model.actionLog, `RadioGroup [Density] -> ${density}`)
      }),
    HoveredWorkspaceRow: ($, { rowId }) => $.evolve({ hoveredRowId: rowId }),
    TriggeredRowQuickAction: ($, { rowId, action }) => {
      let detail = ""
      const nextRows = $.model.rows.map((row) => {
        if (row.id !== rowId) return row
        if (action === "pin") {
          const nextPinned = !row.pinned
          detail = `ItemAction [Pin] on ${row.label} -> ${nextPinned ? "pinned" : "unpinned"}`
          return { ...row, pinned: nextPinned }
        }
        if (action === "rename") {
          const count = row.renameCount + 1
          const base = row.label.replace(/ \(v\d+\)$/, "")
          const nextLabel = `${base} (v${count + 1})`
          detail = `ItemAction [Rename] ${row.label} -> ${nextLabel}`
          return { ...row, label: nextLabel, renameCount: count }
        }
        if (action === "delete") {
          detail = `ItemAction [Delete] soft-removed ${row.label}`
          return { ...row, deleted: true }
        }
        detail = `ItemAction [Restore] restored ${row.label}`
        return { ...row, deleted: false }
      })
      return $.evolve({
        rows: nextRows,
        actionLog: detail ? appendLog($.model.actionLog, detail) : [...$.model.actionLog]
      })
    },
    HandledKeyDown: ($, { key }) => {
      const totalRoot = SUBMENUS.length
      if (key === "ArrowDown") {
        if ($.model.openSubmenu !== null) {
          const subSpec = SUBMENUS.find((s) => s.id === $.model.openSubmenu)
          const max = subSpec ? subSpec.entries.length : 1
          return $.evolve({ activeSubIndex: ($.model.activeSubIndex + 1) % max })
        }
        const nextIdx = ($.model.activeRootIndex + 1) % totalRoot
        return $.evolve({
          activeRootIndex: nextIdx,
          pointerOffsetY: SUBMENUS[nextIdx]?.anchorY ?? 54
        })
      }
      if (key === "ArrowUp") {
        if ($.model.openSubmenu !== null) {
          const subSpec = SUBMENUS.find((s) => s.id === $.model.openSubmenu)
          const max = subSpec ? subSpec.entries.length : 1
          return $.evolve({ activeSubIndex: ($.model.activeSubIndex - 1 + max) % max })
        }
        const nextIdx = ($.model.activeRootIndex - 1 + totalRoot) % totalRoot
        return $.evolve({
          activeRootIndex: nextIdx,
          pointerOffsetY: SUBMENUS[nextIdx]?.anchorY ?? 54
        })
      }
      if (key === "ArrowRight") {
        const target = SUBMENUS[$.model.activeRootIndex]
        if (!target) return $.model
        return $.evolve({
          openSubmenu: target.id,
          activeSubIndex: 0,
          pointerOffsetY: target.anchorY,
          actionLog: appendLog($.model.actionLog, `Keyboard [ArrowRight] -> opened ${target.label}`)
        })
      }
      if (key === "ArrowLeft" || key === "Escape") {
        if ($.model.openSubmenu === null) return $.model
        return $.evolve({
          openSubmenu: null,
          actionLog: appendLog($.model.actionLog, `Keyboard [${key}] -> closed submenu`)
        })
      }
      if (key === "Enter" || key === " ") {
        if ($.model.openSubmenu !== null) {
          const subSpec = SUBMENUS.find((s) => s.id === $.model.openSubmenu)
          const entry = subSpec?.entries[$.model.activeSubIndex]
          if (subSpec && entry) {
            return $.evolve({
              actionLog: appendLog(
                $.model.actionLog,
                `Keyboard [Enter] ${subSpec.label} -> ${entry.label}`
              )
            })
          }
        } else {
          const target = SUBMENUS[$.model.activeRootIndex]
          if (target) {
            return $.evolve({
              openSubmenu: target.id,
              activeSubIndex: 0,
              actionLog: appendLog($.model.actionLog, `Keyboard [Enter] -> opened ${target.label}`)
            })
          }
        }
      }
      return $.model
    },
    ClearedLog: ($) => $.evolve({ actionLog: ["Action log cleared"] })
  },
  view: (h, model) => {
    const { sectionFocus, alwaysShowRowActions } = h.props
    const showSubmenus = sectionFocus === "all" || sectionFocus === "submenus"
    const showChecksRadios = sectionFocus === "all" || sectionFocus === "checks-radios"
    const showQuickActions = sectionFocus === "all" || sectionFocus === "quick-actions"

    const rowPadClass = model.density === "compact" ? "py-1.5 px-2.5" : "py-2 px-3"
    const activeSubSpec =
      model.openSubmenu !== null
        ? SUBMENUS.find((s) => s.id === model.openSubmenu) ?? null
        : null

    // Geometry for safe-triangle corridor overlay (menu width = 308px, gap = 16px, submenu x = 324px)
    const exitX = 298
    const exitY = model.pointerOffsetY
    const subLeftX = 324
    const subTopY = Math.max(12, exitY - 40)
    const subBottomY = subTopY + (activeSubSpec ? activeSubSpec.entries.length * 38 + 44 : 210)

    return h.div
      .class("w-full max-w-[920px] mx-auto flex flex-col gap-4 text-[13px] text-[#a1a1a6]")
      .attrs({ "data-testid": "cascading-menu-showcase" })
      .children(
        // Top Workbench Header Bar
        h.div
          .class(
            "flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] px-4 py-3"
          )
          .children(
            h.div.class("flex items-center gap-3").children(
              h.button
                .class(
                  "inline-flex items-center gap-2 rounded-lg border border-[rgba(255,255,255,0.12)] bg-[#18181b] px-3 py-1.5 text-[12.5px] font-medium text-[#f4f4f6] hover:border-[rgba(255,255,255,0.22)] cursor-pointer"
                )
                .attrs({ type: "button", "aria-expanded": model.menuOpen ? "true" : "false" })
                .on("click", CascadingMenuMessage.ToggledMenuOpen())
                .children(
                  Icon(h, { name: "menu", size: 14 }),
                  h.span("File & Review Actions"),
                  Icon(h, { name: model.menuOpen ? "chevron-up" : "chevron-down", size: 14 })
                ),
              h.span
                .class("font-mono text-[11.5px] text-[#71717a]")
                .children(`density:${model.density} · diff:${model.diffMode} · ${model.checkedIds.length} flags`)
            ),
            h.div.class("flex flex-wrap items-center gap-2").children(
              h.button
                .class(
                  model.showSafeTriangle
                    ? "inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/40 bg-emerald-400/10 px-2.5 py-1 text-[12px] font-medium text-emerald-300 cursor-pointer"
                    : "inline-flex items-center gap-1.5 rounded-lg border border-[rgba(255,255,255,0.08)] bg-[#0e0e11] px-2.5 py-1 text-[12px] text-[#a1a1a6] hover:text-[#f4f4f6] cursor-pointer"
                )
                .attrs({ type: "button", "data-testid": "toggle-safe-triangle" })
                .on("click", CascadingMenuMessage.ToggledSafeTriangle())
                .children(
                  Icon(h, { name: "crosshair", size: 14 }),
                  h.span(
                    model.showSafeTriangle
                      ? "Safe-Triangle Corridor: ON"
                      : "Inspect Safe-Triangle SVG"
                  )
                ),
              h.span
                .class(
                  "rounded-md border border-[rgba(255,255,255,0.08)] bg-[#000000] px-2 py-1 font-mono text-[11px] text-[#8a8a93]"
                )
                .children("↑↓ navigate · → open sub · ← close")
            )
          ),

        // Interactive Cascading Stage
        model.menuOpen
          ? h.div
              .class(
                "relative min-h-[410px] rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#000000] p-5 overflow-x-auto outline-none focus-visible:border-[rgba(255,255,255,0.24)]"
              )
              .attrs({
                tabindex: "0",
                role: "application",
                "aria-label": "Cascading compound menu keyboard stage"
              })
              .on(
                "keydown",
                ({ key }) => {
                  if (
                    key === "ArrowDown" ||
                    key === "ArrowUp" ||
                    key === "ArrowRight" ||
                    key === "ArrowLeft" ||
                    key === "Escape" ||
                    key === "Enter" ||
                    key === " "
                  ) {
                    return CascadingMenuMessage.HandledKeyDown({ key })
                  }
                  return undefined
                },
                { preventDefault: true }
              )
              .children(
                h.div.class("relative flex items-start gap-4 min-w-[630px]").children(
                  // Root Menu Panel (width 308px)
                  h.div
                    .class(
                      "w-[308px] shrink-0 rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-1.5 flex flex-col gap-1 z-10"
                    )
                    .attrs({ role: "menu", "aria-label": "Compound actions menu" })
                    .children(
                      // Section 1: Nested Menu.Sub triggers
                      showSubmenus
                        ? h.div.class("flex flex-col gap-0.5").children(
                            h.div
                              .class(
                                "px-2.5 py-1 font-mono text-[10.5px] uppercase tracking-wider text-[#71717a]"
                              )
                              .children("Menu.Sub · Cascading"),
                            ...SUBMENUS.map((sub, idx) => {
                              const isSubOpen = model.openSubmenu === sub.id
                              const isFocused = model.activeRootIndex === idx
                              const baseRow = isSubOpen
                                ? `${rowPadClass} flex items-center justify-between rounded-lg bg-[#18181b] text-[#f4f4f6] cursor-pointer border border-[rgba(255,255,255,0.1)]`
                                : isFocused
                                  ? `${rowPadClass} flex items-center justify-between rounded-lg bg-[#0e0e11] text-[#f4f4f6] cursor-pointer border border-transparent`
                                  : `${rowPadClass} flex items-center justify-between rounded-lg text-[#c4c4cc] hover:bg-[#0e0e11] hover:text-[#f4f4f6] cursor-pointer border border-transparent`
                              return h.button
                                .key(sub.id)
                                .class(baseRow)
                                .attrs({
                                  type: "button",
                                  role: "menuitem",
                                  "aria-haspopup": "menu",
                                  "aria-expanded": isSubOpen ? "true" : "false"
                                })
                                .on("pointerenter", () =>
                                  CascadingMenuMessage.HoveredSubmenuTrigger({
                                    submenu: sub.id,
                                    rootIndex: idx
                                  })
                                )
                                .on("click", () =>
                                  CascadingMenuMessage.HoveredSubmenuTrigger({
                                    submenu: sub.id,
                                    rootIndex: idx
                                  })
                                )
                                .children(
                                  h.span.class("flex items-center gap-2.5").children(
                                    Icon(h, { name: sub.icon, size: 15 }),
                                    h.span.class("font-medium").children(sub.label)
                                  ),
                                  h.span.class("flex items-center gap-1.5").children(
                                    h.span
                                      .class(
                                        "rounded bg-[#000000] px-1.5 py-0.5 font-mono text-[10.5px] text-[#71717a] border border-[rgba(255,255,255,0.06)]"
                                      )
                                      .children(sub.badge),
                                    Icon(h, { name: "chevron-right", size: 14 })
                                  )
                                )
                            })
                          )
                        : null,

                      showSubmenus && (showChecksRadios || showQuickActions)
                        ? h.div.class("my-1 h-px bg-[rgba(255,255,255,0.08)]")
                        : null,

                      // Section 2: CheckboxItem multi-select + RadioGroup single-choice
                      showChecksRadios
                        ? h.div.class("flex flex-col gap-1").children(
                            h.div
                              .class(
                                "px-2.5 py-1 font-mono text-[10.5px] uppercase tracking-wider text-[#71717a]"
                              )
                              .children("Menu.CheckboxItem · View Flags"),
                            ...CHECKBOX_OPTIONS.map((opt) => {
                              const checked = model.checkedIds.includes(opt.id)
                              return h.button
                                .key(opt.id)
                                .class(
                                  `${rowPadClass} flex items-center justify-between rounded-lg text-left hover:bg-[#0e0e11] cursor-pointer`
                                )
                                .attrs({
                                  type: "button",
                                  role: "menuitemcheckbox",
                                  "aria-checked": checked ? "true" : "false"
                                })
                                .on("click", () =>
                                  CascadingMenuMessage.ToggledCheckbox({
                                    id: opt.id,
                                    label: opt.label
                                  })
                                )
                                .children(
                                  h.span.class("flex items-center gap-2.5").children(
                                    h.span
                                      .class(
                                        checked
                                          ? "inline-flex h-4 w-4 items-center justify-center rounded border border-emerald-400/50 bg-emerald-400/15 text-emerald-300"
                                          : "inline-flex h-4 w-4 items-center justify-center rounded border border-[rgba(255,255,255,0.16)] bg-[#000000] text-transparent"
                                      )
                                      .children(Icon(h, { name: "check", size: 12 })),
                                    h.span
                                      .class(checked ? "text-[#f4f4f6]" : "text-[#a1a1a6]")
                                      .children(opt.label)
                                  ),
                                  h.span
                                    .class("font-mono text-[11px] text-[#71717a]")
                                    .children(opt.shortcut)
                                )
                            }),
                            h.div.class("my-0.5 h-px bg-[rgba(255,255,255,0.06)]"),
                            h.div
                              .class(
                                "px-2.5 py-1 font-mono text-[10.5px] uppercase tracking-wider text-[#71717a]"
                              )
                              .children("Menu.RadioGroup · Diff & Density"),
                            h.div.class("grid grid-cols-2 gap-1 px-1.5 pb-1").children(
                              ...(["split", "unified"] as const).map((mode) => {
                                const selected = model.diffMode === mode
                                return h.button
                                  .key(mode)
                                  .class(
                                    selected
                                      ? "flex items-center gap-2 rounded-lg border border-[rgba(255,255,255,0.16)] bg-[#18181b] px-2.5 py-1.5 text-[12px] text-[#f4f4f6] cursor-pointer"
                                      : "flex items-center gap-2 rounded-lg border border-[rgba(255,255,255,0.06)] bg-[#0e0e11] px-2.5 py-1.5 text-[12px] text-[#8a8a93] hover:text-[#f4f4f6] cursor-pointer"
                                  )
                                  .attrs({
                                    type: "button",
                                    role: "menuitemradio",
                                    "aria-checked": selected ? "true" : "false"
                                  })
                                  .on("click", () => CascadingMenuMessage.SelectedDiffMode({ mode }))
                                  .children(
                                    h.span
                                      .class(
                                        selected
                                          ? "h-2 w-2 rounded-full bg-sky-400"
                                          : "h-2 w-2 rounded-full border border-[rgba(255,255,255,0.25)]"
                                      ),
                                    h.span(mode === "split" ? "Diff: Split" : "Diff: Unified")
                                  )
                              })
                            ),
                            h.div.class("grid grid-cols-2 gap-1 px-1.5 pb-1").children(
                              ...(["compact", "comfortable"] as const).map((d) => {
                                const selected = model.density === d
                                return h.button
                                  .key(d)
                                  .class(
                                    selected
                                      ? "flex items-center gap-2 rounded-lg border border-[rgba(255,255,255,0.16)] bg-[#18181b] px-2.5 py-1.5 text-[12px] text-[#f4f4f6] cursor-pointer"
                                      : "flex items-center gap-2 rounded-lg border border-[rgba(255,255,255,0.06)] bg-[#0e0e11] px-2.5 py-1.5 text-[12px] text-[#8a8a93] hover:text-[#f4f4f6] cursor-pointer"
                                  )
                                  .attrs({
                                    type: "button",
                                    role: "menuitemradio",
                                    "aria-checked": selected ? "true" : "false"
                                  })
                                  .on("click", () =>
                                    CascadingMenuMessage.SelectedDensity({ density: d })
                                  )
                                  .children(
                                    h.span
                                      .class(
                                        selected
                                          ? "h-2 w-2 rounded-full bg-emerald-400"
                                          : "h-2 w-2 rounded-full border border-[rgba(255,255,255,0.25)]"
                                      ),
                                    h.span(d === "compact" ? "Compact" : "Comfortable")
                                  )
                              })
                            )
                          )
                        : null,

                      (showSubmenus || showChecksRadios) && showQuickActions
                        ? h.div.class("my-1 h-px bg-[rgba(255,255,255,0.08)]")
                        : null,

                      // Section 3: Inline Hover ItemActions
                      showQuickActions
                        ? h.div.class("flex flex-col gap-0.5").children(
                            h.div
                              .class(
                                "px-2.5 py-1 font-mono text-[10.5px] uppercase tracking-wider text-[#71717a]"
                              )
                              .children("Menu.ItemActions · Hover Quick Controls"),
                            ...model.rows.map((row) => {
                              const spec = INITIAL_WORKSPACE_ROWS.find((r) => r.id === row.id)
                              const hovered =
                                alwaysShowRowActions || model.hoveredRowId === row.id
                              return h.div
                                .key(row.id)
                                .class(
                                  `${rowPadClass} group flex items-center justify-between gap-2 rounded-lg border border-transparent hover:border-[rgba(255,255,255,0.08)] hover:bg-[#0e0e11]`
                                )
                                .on("pointerenter", () =>
                                  CascadingMenuMessage.HoveredWorkspaceRow({ rowId: row.id })
                                )
                                .on("pointerleave", () =>
                                  CascadingMenuMessage.HoveredWorkspaceRow({ rowId: null })
                                )
                                .children(
                                  h.div.class("flex items-center gap-2 min-w-0").children(
                                    Icon(h, { name: spec?.icon ?? "file-code", size: 14 }),
                                    h.span
                                      .class(
                                        row.deleted
                                          ? "truncate line-through text-[#52525b]"
                                          : "truncate text-[#e4e4e7]"
                                      )
                                      .children(row.label),
                                    row.pinned && !row.deleted
                                      ? h.span
                                          .class(
                                            "rounded bg-amber-400/15 px-1 py-0.5 font-mono text-[10px] text-amber-300"
                                          )
                                          .children("PIN")
                                      : null
                                  ),
                                  h.div
                                    .class(
                                      hovered
                                        ? "flex items-center gap-1 opacity-100 transition-opacity"
                                        : "flex items-center gap-1 opacity-40 group-hover:opacity-100 transition-opacity"
                                    )
                                    .children(
                                      row.deleted
                                        ? h.button
                                            .class(
                                              "inline-flex items-center gap-1 rounded border border-[rgba(255,255,255,0.12)] bg-[#18181b] px-1.5 py-0.5 font-mono text-[10.5px] text-emerald-300 cursor-pointer"
                                            )
                                            .attrs({ type: "button", title: "Restore row" })
                                            .on("click", () =>
                                              CascadingMenuMessage.TriggeredRowQuickAction({
                                                rowId: row.id,
                                                action: "restore"
                                              })
                                            )
                                            .children(Icon(h, { name: "undo-2", size: 12 }), "Undo")
                                        : h.div.class("flex items-center gap-1").children(
                                            h.button
                                              .class(
                                                row.pinned
                                                  ? "inline-flex h-6 w-6 items-center justify-center rounded-md border border-amber-400/35 bg-amber-400/15 text-amber-300 cursor-pointer"
                                                  : "inline-flex h-6 w-6 items-center justify-center rounded-md border border-[rgba(255,255,255,0.08)] bg-[#18181b] text-[#a1a1a6] hover:text-[#f4f4f6] cursor-pointer"
                                              )
                                              .attrs({
                                                type: "button",
                                                "aria-label": `Pin ${row.label}`,
                                                title: "Pin"
                                              })
                                              .on("click", () =>
                                                CascadingMenuMessage.TriggeredRowQuickAction({
                                                  rowId: row.id,
                                                  action: "pin"
                                                })
                                              )
                                              .children(Icon(h, { name: "pin", size: 12 })),
                                            h.button
                                              .class(
                                                "inline-flex h-6 w-6 items-center justify-center rounded-md border border-[rgba(255,255,255,0.08)] bg-[#18181b] text-[#a1a1a6] hover:text-[#f4f4f6] cursor-pointer"
                                              )
                                              .attrs({
                                                type: "button",
                                                "aria-label": `Rename ${row.label}`,
                                                title: "Rename"
                                              })
                                              .on("click", () =>
                                                CascadingMenuMessage.TriggeredRowQuickAction({
                                                  rowId: row.id,
                                                  action: "rename"
                                                })
                                              )
                                              .children(Icon(h, { name: "pencil", size: 12 })),
                                            h.button
                                              .class(
                                                "inline-flex h-6 w-6 items-center justify-center rounded-md border border-[rgba(255,255,255,0.08)] bg-[#18181b] text-[#a1a1a6] hover:border-rose-400/40 hover:text-rose-300 cursor-pointer"
                                              )
                                              .attrs({
                                                type: "button",
                                                "aria-label": `Delete ${row.label}`,
                                                title: "Delete"
                                              })
                                              .on("click", () =>
                                                CascadingMenuMessage.TriggeredRowQuickAction({
                                                  rowId: row.id,
                                                  action: "delete"
                                                })
                                              )
                                              .children(Icon(h, { name: "trash", size: 12 }))
                                          )
                                    )
                                )
                            })
                          )
                        : null
                    ),

                  // Open Nested Menu.Sub Panel
                  showSubmenus && activeSubSpec !== null
                    ? h.div
                        .key(activeSubSpec.id)
                        .class(
                          "oa-sb-enter w-[290px] shrink-0 rounded-xl border border-[rgba(255,255,255,0.1)] bg-[#0e0e11] p-1.5 flex flex-col gap-0.5 z-20"
                        )
                        .style({ marginTop: `${Math.max(0, subTopY - 8)}px` })
                        .attrs({
                          role: "menu",
                          "aria-label": activeSubSpec.label,
                          "data-testid": `submenu-${activeSubSpec.id}`
                        })
                        .children(
                          h.div
                            .class(
                              "flex items-center justify-between px-2.5 py-1.5 border-b border-[rgba(255,255,255,0.06)] mb-0.5"
                            )
                            .children(
                              h.span
                                .class("font-mono text-[11px] font-medium text-[#f4f4f6]")
                                .children(activeSubSpec.label),
                              h.span
                                .class("font-mono text-[10.5px] text-[#71717a]")
                                .children("Menu.SubPopup")
                            ),
                          ...activeSubSpec.entries.map((entry, entryIdx) => {
                            const active = model.activeSubIndex === entryIdx
                            return h.button
                              .key(entry.id)
                              .class(
                                active
                                  ? `${rowPadClass} flex items-center justify-between rounded-lg bg-[#18181b] text-[#f4f4f6] cursor-pointer border border-[rgba(255,255,255,0.1)]`
                                  : `${rowPadClass} flex items-center justify-between rounded-lg text-[#c4c4cc] hover:bg-[#18181b] hover:text-[#f4f4f6] cursor-pointer border border-transparent`
                              )
                              .attrs({ type: "button", role: "menuitem" })
                              .on("pointerenter", () =>
                                CascadingMenuMessage.HoveredSubmenuEntry({ index: entryIdx })
                              )
                              .on("click", () =>
                                CascadingMenuMessage.SelectedSubmenuEntry({
                                  submenuLabel: activeSubSpec.label,
                                  entryLabel: entry.label,
                                  index: entryIdx
                                })
                              )
                              .children(
                                h.span.class("flex items-center gap-2.5 min-w-0").children(
                                  Icon(h, { name: entry.icon, size: 14 }),
                                  h.span.class("truncate").children(entry.label)
                                ),
                                h.span.class("flex items-center gap-2 shrink-0").children(
                                  h.span
                                    .class("font-mono text-[10.5px] text-[#71717a]")
                                    .children(entry.meta),
                                  entry.shortcut
                                    ? h.kbd
                                        .class(
                                          "rounded border border-[rgba(255,255,255,0.1)] bg-[#09090b] px-1.5 py-0.5 font-mono text-[10px] text-[#a1a1a6]"
                                        )
                                        .children(entry.shortcut)
                                    : null
                                )
                              )
                          })
                        )
                    : showSubmenus
                      ? h.div
                          .class(
                            "w-[290px] rounded-xl border border-dashed border-[rgba(255,255,255,0.08)] bg-[#09090b]/60 p-4 text-[12px] text-[#71717a]"
                          )
                          .children(
                            "Hover any Menu.Sub trigger on the left (or press ArrowRight) to open its cascading submenu."
                          )
                      : null,

                  // Diagonal Safe-Triangle Hover Corridor SVG Overlay
                  showSubmenus && model.showSafeTriangle && activeSubSpec !== null
                    ? h.div.class("pointer-events-none absolute inset-0 z-30").children(
                        h.svg
                          .class("overflow-visible")
                          .attrs({
                            width: "640",
                            height: "360",
                            viewBox: "0 0 640 360",
                            fill: "none",
                            "aria-hidden": "true",
                            "data-testid": "safe-triangle-svg"
                          })
                          .children(
                            h.polygon.attrs({
                              points: `${exitX},${exitY} ${subLeftX},${subTopY} ${subLeftX},${subBottomY}`,
                              fill: "rgba(52, 211, 153, 0.14)",
                              stroke: "rgba(52, 211, 153, 0.85)",
                              "stroke-width": "1.5",
                              "stroke-dasharray": "4 3"
                            }),
                            h.circle.attrs({
                              cx: String(exitX),
                              cy: String(exitY),
                              r: "4",
                              fill: "#34d399"
                            }),
                            h.circle.attrs({
                              cx: String(subLeftX),
                              cy: String(subTopY),
                              r: "3.5",
                              fill: "#34d399"
                            }),
                            h.circle.attrs({
                              cx: String(subLeftX),
                              cy: String(subBottomY),
                              r: "3.5",
                              fill: "#34d399"
                            })
                          ),
                        h.div
                          .class(
                            "absolute rounded border border-emerald-400/50 bg-[#09090b] px-2 py-0.5 font-mono text-[10px] text-emerald-300"
                          )
                          .style({
                            left: `${subLeftX}px`,
                            top: `${subBottomY + 8}px`
                          })
                          .children(`corridor (${exitX},${exitY})→x=${subLeftX}`)
                      )
                    : null
                )
              )
          : h.div
              .class(
                "rounded-xl border border-dashed border-[rgba(255,255,255,0.08)] bg-[#09090b] p-6 text-center text-[12.5px] text-[#71717a]"
              )
              .children("Compound menu closed — click “File & Review Actions” above to reopen."),

        // Live Action & Telemetry Log Readout
        h.div
          .class(
            "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] px-4 py-3 flex flex-col gap-2"
          )
          .children(
            h.div.class("flex items-center justify-between").children(
              h.span
                .class("font-mono text-[11px] uppercase tracking-wider text-[#8a8a93]")
                .children("Live Menu Telemetry & ItemActions Log"),
              h.button
                .class(
                  "rounded border border-[rgba(255,255,255,0.08)] bg-[#0e0e11] px-2 py-0.5 font-mono text-[11px] text-[#8a8a93] hover:text-[#f4f4f6] cursor-pointer"
                )
                .attrs({ type: "button" })
                .on("click", CascadingMenuMessage.ClearedLog())
                .children("Clear")
            ),
            h.div.class("flex flex-col gap-1 font-mono text-[11.5px]").children(
              ...model.actionLog.map((line, i) =>
                h.div
                  .key(`${i}-${line}`)
                  .class(
                    i === 0
                      ? "text-[#f4f4f6] flex items-center gap-2"
                      : "text-[#71717a] flex items-center gap-2"
                  )
                  .children(
                    h.span.class(i === 0 ? "text-emerald-400" : "text-[#52525b]").children("›"),
                    h.span(line)
                  )
              )
            )
          )
      )
  }
})
