import type { Html } from "effect/ui/html"
import { Icon, type IconName } from "../Icon.ts"
import type { UiSlot } from "../types.ts"
import { DesktopActivityDots, DesktopButton, DesktopDiffIndicator } from "./DesktopPrimitives.ts"
import { primitiveButton } from "../primitives/ControlPrimitives.ts"

export type DesktopMode = "chat" | "cowork" | "code"

export interface DesktopProjectItem {
  readonly id: string
  readonly name: string
  readonly color: string
}

export interface DesktopThreadItem {
  readonly id: string
  readonly title: string
  readonly group: "Today" | "Yesterday" | "Previous 7 days"
  readonly mode: DesktopMode
  readonly projectId?: string | undefined
  readonly repoName?: string | undefined
  readonly unread?: boolean | undefined
  readonly running?: boolean | undefined
  readonly diffAdded?: number | undefined
  readonly diffRemoved?: number | undefined
}

export interface DesktopStarterPrompt {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly prompt: string
  readonly mode: DesktopMode
}

export interface DesktopModeSegmentedOptions<Msg> {
  readonly value: DesktopMode
  readonly testId?: string | undefined
  readonly onChange: (mode: DesktopMode) => Msg
}

const MODE_META: ReadonlyArray<{ readonly id: DesktopMode; readonly label: string; readonly icon: IconName }> = [
  { id: "chat", label: "Chat", icon: "message-square" },
  { id: "cowork", label: "Cowork", icon: "users" },
  { id: "code", label: "Code", icon: "code" }
]

/** Exact `.df-app-switch` pill SegmentedControl (`--cds-radius: 999px`) */
export const DesktopModeSegmented = <Msg>(
  h: Html.H<Msg>,
  options: DesktopModeSegmentedOptions<Msg>
) =>
  h.div
    .class("dk-app-switch")
    .attrs({
      role: "radiogroup",
      "aria-label": "Desktop workspace mode",
      "data-testid": options.testId ?? "dk-mode-segmented"
    })
    .children(
      MODE_META.map((item) =>
        primitiveButton(h)
          .key(`mode-${item.id}`)
          .class("dk-focus-ring")
          .attrs({
            type: "button",
            role: "radio",
            "aria-checked": options.value === item.id ? "true" : "false",
            "data-testid": `${options.testId ?? "dk-mode-segmented"}-${item.id}`
          })
          .on("click", () => options.onChange(item.id))
          .children(Icon(h, { name: item.icon, size: 13 }), h.span(item.label))
      )
    )

export interface DesktopFrameOptions<Msg> {
  readonly mode: DesktopMode
  readonly sidebarCollapsed: boolean
  readonly projects: ReadonlyArray<DesktopProjectItem>
  readonly activeProjectId: string | null
  readonly threads: ReadonlyArray<DesktopThreadItem>
  readonly activeThreadId: string | null
  readonly starters: ReadonlyArray<DesktopStarterPrompt>
  readonly runtimeConnected: boolean
  readonly workspaceLabel: string
  readonly modelLabel: string
  readonly mcpCount: number
  readonly showArtifactPane: boolean
  readonly greeting?: string | undefined
  readonly activeBody?: UiSlot<Msg> | null | undefined
  readonly composerSlot?: UiSlot<Msg> | null | undefined
  readonly onToggleSidebar: () => Msg
  readonly onChangeMode: (mode: DesktopMode) => Msg
  readonly onNewChat: () => Msg
  readonly onSelectProject: (projectId: string | null) => Msg
  readonly onSelectThread: (threadId: string) => Msg
  readonly onDeleteThread: (threadId: string) => Msg
  readonly onPickStarter: (starter: DesktopStarterPrompt) => Msg
  readonly onToggleArtifactPane: () => Msg
  readonly onOpenCommandPalette?: (() => Msg) | undefined
}

const THREAD_GROUPS: ReadonlyArray<DesktopThreadItem["group"]> = [
  "Today",
  "Yesterday",
  "Previous 7 days"
]

export const DesktopFrame = <Msg>(
  h: Html.H<Msg>,
  options: DesktopFrameOptions<Msg>
) => {
  const visibleThreads =
    options.activeProjectId === null
      ? options.threads
      : options.threads.filter((t) => t.projectId === options.activeProjectId)

  const renderThreadRow = (thread: DesktopThreadItem) =>
    h.div
      .key(`thread-row-${thread.id}`)
      .class("dk-df-row")
      .attrs({
        "data-selected": options.activeThreadId === thread.id ? "true" : "false"
      })
      .children(
        primitiveButton(h)
          .class("dk-df-row-main dk-focus-ring")
          .attrs({
            type: "button",
            "data-testid": `dk-thread-${thread.id}`
          })
          .on("click", () => options.onSelectThread(thread.id))
          .children(
            h.span.class("dk-df-leading-slot").children(
              thread.running
                ? DesktopActivityDots(h, "sm")
                : Icon(h, {
                    name:
                      thread.mode === "code"
                        ? "git-branch"
                        : thread.mode === "cowork"
                          ? "users"
                          : "message-square",
                    size: 14
                  })
            ),
            h.span.class("dk-fade-truncate").children(thread.title),
            thread.unread ? h.span.key(`unread-${thread.id}`).class("dk-df-row-unread") : null,
            thread.diffAdded !== undefined && thread.diffRemoved !== undefined
              ? h.span.key(`diff-${thread.id}`).class("mr-1 shrink-0").children(
                  DesktopDiffIndicator(h, thread.diffAdded, thread.diffRemoved)
                )
              : null
          ),
        h.div.class("dk-df-row-controls").children(
          primitiveButton(h)
            .class("dk-btn dk-btn--ghost dk-btn--xxs dk-focus-ring")
            .attrs({
              type: "button",
              "aria-label": `Delete ${thread.title}`,
              "data-testid": `dk-thread-delete-${thread.id}`
            })
            .on("click", () => options.onDeleteThread(thread.id))
            .children(Icon(h, { name: "trash", size: 12 }))
        )
      )

  // Code mode groups by repository tree (`[data-code-list]`); Chat/Cowork groups by date
  const groupedSections =
    options.mode === "code"
      ? (() => {
          const repos = Array.from(new Set(visibleThreads.map((t) => t.repoName ?? "openagents/web")))
          return repos.map((repo) => {
            const items = visibleThreads.filter((t) => (t.repoName ?? "openagents/web") === repo)
            return h.div.key(`repo-${repo}`).class("flex flex-col").children(
              h.div.class("dk-sidebar-group-label flex items-center gap-1.5").children(
                Icon(h, { name: "folder", size: 12 }),
                h.span.class("font-mono").children(repo)
              ),
              ...items.map(renderThreadRow)
            )
          })
        })()
      : THREAD_GROUPS.flatMap((group) => {
          const items = visibleThreads.filter((t) => t.group === group)
          if (items.length === 0) return []
          return [
            h.div.key(`group-${group}`).class("flex flex-col").children(
              h.div.class("dk-sidebar-group-label").children(group),
              ...items.map(renderThreadRow)
            )
          ]
        })

  return h.div
    .class("dk-dframe-root")
    .attrs({
      "data-testid": "dk-desktop-frame",
      "data-mode": options.mode,
      "data-collapsed": options.sidebarCollapsed ? "true" : "false"
    })
    .children(
      // Collapsed traffic lights sit at window top-left when sidebar is collapsed
      options.sidebarCollapsed
        ? h.div
            .key("collapsed-lights")
            .class("dk-traffic-lights")
            .attrs({
              "aria-hidden": "true",
              style: "position:absolute;top:16px;inset-inline-start:16px;z-index:50"
            })
            .children(
              h.span.class("dk-traffic-dot dk-traffic-dot--close"),
              h.span.class("dk-traffic-dot dk-traffic-dot--min"),
              h.span.class("dk-traffic-dot dk-traffic-dot--max")
            )
        : null,

      // Floating 8px-inset Sidebar Card (transforms into top-left inline cluster when collapsed)
      h.aside
        .key("dk-sidebar")
        .class("dk-dframe-sidebar")
        .attrs({
          "data-collapsed": options.sidebarCollapsed ? "true" : "false",
          "data-code-list": options.mode === "code" ? "true" : "false",
          "data-testid": "dk-sidebar"
        })
        .children(
          options.sidebarCollapsed
            ? h.div.key("collapsed-cluster").class("flex items-center gap-1").children(
                DesktopButton(h, {
                  variant: "ghost",
                  size: "sm",
                  iconOnly: true,
                  ariaLabel: "Expand sidebar",
                  testId: "dk-sidebar-expand",
                  onClick: options.onToggleSidebar,
                  children: Icon(h, { name: "panel-left", size: 15 })
                }),
                DesktopButton(h, {
                  variant: "ghost",
                  size: "sm",
                  iconOnly: true,
                  ariaLabel: "New chat",
                  testId: "dk-new-chat-collapsed",
                  onClick: options.onNewChat,
                  children: Icon(h, { name: "square-pen", size: 14 })
                })
              )
            : h.div.key("expanded-sidebar-inner").class("flex h-full flex-col").children(
                // Sidebar top bar: traffic lights + back/forward + collapse
                h.div.class("dk-sidebar-chrome").children(
                  h.div.class("dk-traffic-lights").attrs({ "aria-hidden": "true" }).children(
                    h.span.class("dk-traffic-dot dk-traffic-dot--close"),
                    h.span.class("dk-traffic-dot dk-traffic-dot--min"),
                    h.span.class("dk-traffic-dot dk-traffic-dot--max")
                  ),
                  h.div.class("flex items-center gap-0.5").children(
                    DesktopButton(h, {
                      variant: "ghost",
                      size: "sm",
                      iconOnly: true,
                      ariaLabel: "Back",
                      children: Icon(h, { name: "chevron-left", size: 14 })
                    }),
                    DesktopButton(h, {
                      variant: "ghost",
                      size: "sm",
                      iconOnly: true,
                      ariaLabel: "Forward",
                      children: Icon(h, { name: "chevron-right", size: 14 })
                    }),
                    DesktopButton(h, {
                      variant: "ghost",
                      size: "sm",
                      iconOnly: true,
                      ariaLabel: "Collapse sidebar",
                      testId: "dk-sidebar-collapse",
                      onClick: options.onToggleSidebar,
                      children: Icon(h, { name: "panel-left", size: 15 })
                    })
                  )
                ),

                // Primary New Chat row (exact nav-row geometry)
                h.div.class("px-1.5 pb-1").children(
                  h.div.class("dk-df-row").children(
                    primitiveButton(h)
                      .class("dk-df-row-main dk-focus-ring")
                      .attrs({ type: "button", "data-testid": "dk-new-chat" })
                      .on("click", () => options.onNewChat())
                      .children(
                        h.span.class("dk-df-leading-slot").children(
                          Icon(h, { name: "square-pen", size: 14 })
                        ),
                        h.span.class("dk-fade-truncate font-medium").children("New chat"),
                        h.span.class("dk-kbd mr-1").children("⌘N")
                      )
                  )
                ),

                // Scrollable Projects + Threads with 28px fade mask
                h.div.class("dk-sidebar-scroll").children(
                  h.div.key("dk-projects").class("flex flex-col").children(
                    h.div.class("dk-sidebar-group-label").children("Projects"),
                    h.div
                      .key("proj-all")
                      .class("dk-df-row")
                      .attrs({ "data-selected": options.activeProjectId === null ? "true" : "false" })
                      .children(
                        primitiveButton(h)
                          .class("dk-df-row-main dk-focus-ring")
                          .attrs({ type: "button", "data-testid": "dk-project-all" })
                          .on("click", () => options.onSelectProject(null))
                          .children(
                            h.span.class("dk-df-leading-slot").children(
                              Icon(h, { name: "layers", size: 14 })
                            ),
                            h.span.class("dk-fade-truncate").children("All workspaces")
                          )
                      ),
                    ...options.projects.map((proj) =>
                      h.div
                        .key(`proj-${proj.id}`)
                        .class("dk-df-row")
                        .attrs({
                          "data-selected": options.activeProjectId === proj.id ? "true" : "false"
                        })
                        .children(
                          primitiveButton(h)
                            .class("dk-df-row-main dk-focus-ring")
                            .attrs({ type: "button", "data-testid": `dk-project-${proj.id}` })
                            .on("click", () => options.onSelectProject(proj.id))
                            .children(
                              h.span.class("dk-df-leading-slot").children(
                                h.span
                                  .class("inline-block h-2 w-2 rounded-full")
                                  .attrs({ style: `background:${proj.color}` })
                              ),
                              h.span.class("dk-fade-truncate").children(proj.name)
                            )
                        )
                    )
                  ),
                  ...groupedSections
                ),

                // Account / Workspace Footer Strip
                h.div.class("dk-sidebar-footer").children(
                  h.div.class("flex items-center gap-2 min-w-0").children(
                    h.span.class(
                      options.runtimeConnected
                        ? "dk-status-dot dk-status-dot--ok"
                        : "dk-status-dot dk-status-dot--off"
                    ),
                    h.span.class("dk-fade-truncate font-mono").children(options.workspaceLabel)
                  ),
                  h.span.class("dk-badge").children(`${options.mcpCount} MCP`)
                )
              )
        ),

      // Delayed-reveal 8px Resize Handle
      !options.sidebarCollapsed
        ? h.div
            .key("dk-resize-handle")
            .class("dk-resize-handle")
            .attrs({
              role: "separator",
              "aria-orientation": "vertical",
              "aria-label": "Resize sidebar",
              tabindex: "0"
            })
        : null,

      // Primary Workspace Pane
      h.div.key("dk-main").class("dk-dframe-main").children(
        h.header.class("dk-titlebar").children(
          h.div.class("dk-titlebar-lead").children(
            h.span.class("dk-badge").children(options.modelLabel)
          ),
          DesktopModeSegmented(h, {
            value: options.mode,
            testId: "dk-frame-mode",
            onChange: options.onChangeMode
          }),
          h.div.class("dk-titlebar-end").children(
            options.onOpenCommandPalette !== undefined
              ? DesktopButton(h, {
                  variant: "ghost",
                  size: "sm",
                  shortcut: "⌘K",
                  testId: "dk-open-palette-btn",
                  onClick: options.onOpenCommandPalette,
                  children: Icon(h, { name: "search", size: 13 })
                })
              : null,
            DesktopButton(h, {
              variant: options.showArtifactPane ? "primary" : "ghost",
              size: "sm",
              testId: "dk-toggle-artifact",
              onClick: options.onToggleArtifactPane,
              children: [Icon(h, { name: "columns", size: 13 }), h.span("Artifact")]
            })
          )
        ),

        options.activeBody !== undefined && options.activeBody !== null
          ? h.div.key("dk-active-body").class("flex-1 overflow-y-auto px-6 py-5").children(options.activeBody)
          : h.div.key("dk-starter-body").class("dk-starter-stage").children(
              h.div.class("dk-starter-greeting").children(
                options.greeting ?? "What would you like to work on?"
              ),
              h.div.class("dk-starter-grid").children(
                options.starters.map((starter) =>
                  primitiveButton(h)
                    .key(`starter-${starter.id}`)
                    .class("dk-starter-card dk-focus-ring")
                    .attrs({ type: "button", "data-testid": `dk-starter-${starter.id}` })
                    .on("click", () => options.onPickStarter(starter))
                    .children(
                      h.div.class("flex items-center justify-between gap-2").children(
                        h.span.class("text-xs font-semibold").children(starter.title),
                        h.span.class("dk-badge").children(starter.mode)
                      ),
                      h.span.class("text-xs opacity-70").children(starter.description)
                    )
                )
              )
            ),

        options.composerSlot !== undefined && options.composerSlot !== null
          ? h.div.key("dk-composer-slot").class("px-5 pb-4 pt-2").children(options.composerSlot)
          : null
      )
    )
}
