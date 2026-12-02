import type { Html } from "effect/ui/html"
import { Icon, type IconName } from "../Icon.ts"
import type { UiSlot } from "../types.ts"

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

export const DesktopModeSegmented = <Msg>(
  h: Html.H<Msg>,
  options: DesktopModeSegmentedOptions<Msg>
) =>
  h.div
    .class("dk-segmented")
    .attrs({
      role: "radiogroup",
      "aria-label": "Desktop workspace mode",
      "data-testid": options.testId ?? "dk-mode-segmented"
    })
    .children(
      MODE_META.map((item) =>
        h.button
          .key(`mode-${item.id}`)
          .class("dk-segmented-btn dk-focus-ring")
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

  const groupedSections = THREAD_GROUPS.flatMap((group) => {
    const items = visibleThreads.filter((t) => t.group === group)
    if (items.length === 0) return []
    return [
      h.div
        .key(`group-${group}`)
        .class("flex flex-col gap-0.5")
        .children(
          h.div.class("dk-sidebar-section-label").children(group),
          ...items.map((thread) =>
            h.div
              .key(`thread-row-${thread.id}`)
              .class("dk-thread-row flex items-center gap-0.5")
              .children(
                h.button
                  .class("dk-sidebar-item dk-focus-ring flex-1 min-w-0")
                  .attrs({
                    type: "button",
                    "data-active": options.activeThreadId === thread.id ? "true" : "false",
                    "data-testid": `dk-thread-${thread.id}`
                  })
                  .on("click", () => options.onSelectThread(thread.id))
                  .children(
                    h.span.class("dk-sidebar-item-title").children(thread.title),
                    thread.mode !== "chat"
                      ? h.span
                          .key(`badge-${thread.id}`)
                          .class("dk-pill dk-pill-accent")
                          .children(thread.mode === "code" ? "Code" : "Cowork")
                      : null
                  ),
                h.button
                  .key(`del-btn-${thread.id}`)
                  .class("dk-sidebar-item-delete dk-focus-ring")
                  .attrs({
                    type: "button",
                    "aria-label": `Delete ${thread.title}`,
                    "data-testid": `dk-thread-delete-${thread.id}`
                  })
                  .on("click", () => options.onDeleteThread(thread.id))
                  .children(Icon(h, { name: "trash", size: 12 }))
              )
          )
        )
    ]
  })

  return h.div
    .class("dk-frame")
    .attrs({ "data-testid": "dk-desktop-frame", "data-mode": options.mode })
    .children(
      // Collapsible Desktop Sidebar
      h.aside
        .key("dk-sidebar")
        .class("dk-sidebar")
        .attrs({
          "data-collapsed": options.sidebarCollapsed ? "true" : "false",
          "data-testid": "dk-sidebar"
        })
        .children(
          h.div.class("dk-sidebar-top").children(
            h.div.class("dk-traffic-lights").attrs({ "aria-hidden": "true" }).children(
              h.span.class("dk-traffic-dot dk-traffic-dot--close"),
              h.span.class("dk-traffic-dot dk-traffic-dot--min"),
              h.span.class("dk-traffic-dot dk-traffic-dot--max")
            ),
            h.button
              .class("dk-btn dk-btn-ghost dk-btn-icon dk-focus-ring")
              .attrs({
                type: "button",
                "aria-label": "Collapse sidebar",
                "data-testid": "dk-sidebar-collapse"
              })
              .on("click", () => options.onToggleSidebar())
              .children(Icon(h, { name: "panel-left", size: 14 }))
          ),
          h.div.class("dk-sidebar-new-wrap").children(
            h.button
              .class("dk-sidebar-new-btn dk-focus-ring")
              .attrs({ type: "button", "data-testid": "dk-new-chat" })
              .on("click", () => options.onNewChat())
              .children(
                h.span.class("inline-flex items-center gap-2").children(
                  Icon(h, { name: "plus", size: 14 }),
                  h.span("New chat")
                ),
                h.span.class("dk-kbd").children("⌘N")
              )
          ),
          h.div.class("dk-sidebar-scroll").children(
            // Projects section
            h.div.key("dk-projects").class("flex flex-col gap-0.5").children(
              h.div.class("dk-sidebar-section-label").children("Projects"),
              h.button
                .key("proj-all")
                .class("dk-sidebar-item dk-focus-ring")
                .attrs({
                  type: "button",
                  "data-active": options.activeProjectId === null ? "true" : "false",
                  "data-testid": "dk-project-all"
                })
                .on("click", () => options.onSelectProject(null))
                .children(
                  h.span.class("inline-flex items-center gap-2 min-w-0").children(
                    Icon(h, { name: "layers", size: 13 }),
                    h.span.class("dk-sidebar-item-title").children("All workspaces")
                  )
                ),
              ...options.projects.map((proj) =>
                h.button
                  .key(`proj-${proj.id}`)
                  .class("dk-sidebar-item dk-focus-ring")
                  .attrs({
                    type: "button",
                    "data-active": options.activeProjectId === proj.id ? "true" : "false",
                    "data-testid": `dk-project-${proj.id}`
                  })
                  .on("click", () => options.onSelectProject(proj.id))
                  .children(
                    h.span.class("inline-flex items-center gap-2 min-w-0").children(
                      h.span
                        .class("dk-project-swatch")
                        .attrs({ style: `background:${proj.color}` }),
                      h.span.class("dk-sidebar-item-title").children(proj.name)
                    )
                  )
              )
            ),
            // Date-grouped threads
            ...groupedSections
          ),
          // Live runtime status footer
          h.div.class("dk-sidebar-footer").children(
            h.div.class("flex items-center gap-2 min-w-0").children(
              h.span.class(
                options.runtimeConnected ? "dk-status-dot dk-status-dot--ok" : "dk-status-dot dk-status-dot--off"
              ),
              h.span.class("truncate").children(options.workspaceLabel)
            ),
            h.span.class("dk-pill").children(`${options.mcpCount} MCP`)
          )
        ),

      // Main Stage
      h.div.key("dk-main").class("dk-main").children(
        h.header.class("dk-titlebar").children(
          h.div.class("dk-titlebar-left").children(
            options.sidebarCollapsed
              ? h.button
                  .key("expand-sidebar-btn")
                  .class("dk-btn dk-btn-ghost dk-btn-icon dk-focus-ring")
                  .attrs({
                    type: "button",
                    "aria-label": "Expand sidebar",
                    "data-testid": "dk-sidebar-expand"
                  })
                  .on("click", () => options.onToggleSidebar())
                  .children(Icon(h, { name: "panel-left", size: 14 }))
              : null,
            h.span.class("dk-pill").children(options.modelLabel)
          ),
          DesktopModeSegmented(h, {
            value: options.mode,
            testId: "dk-frame-mode",
            onChange: options.onChangeMode
          }),
          h.div.class("dk-titlebar-right").children(
            options.onOpenCommandPalette !== undefined
              ? h.button
                  .key("cmd-k-trigger")
                  .class("dk-btn dk-btn-ghost dk-focus-ring")
                  .attrs({ type: "button", "data-testid": "dk-open-palette-btn" })
                  .on("click", () => options.onOpenCommandPalette!())
                  .children(Icon(h, { name: "command", size: 13 }), h.span.class("dk-kbd").children("⌘K"))
              : null,
            h.button
              .key("artifact-toggle-btn")
              .class(
                options.showArtifactPane
                  ? "dk-btn dk-btn-accent dk-focus-ring"
                  : "dk-btn dk-btn-ghost dk-focus-ring"
              )
              .attrs({ type: "button", "data-testid": "dk-toggle-artifact" })
              .on("click", () => options.onToggleArtifactPane())
              .children(Icon(h, { name: "columns", size: 13 }), h.span("Artifact"))
          )
        ),

        // Body: either active conversation or starter prompt cards
        options.activeBody !== undefined && options.activeBody !== null
          ? h.div.key("dk-active-body").class("flex-1 overflow-y-auto px-6 py-5").children(options.activeBody)
          : h.div.key("dk-starter-body").class("dk-starter-stage").children(
              h.div.class("dk-starter-greeting").children(
                options.greeting ?? "What should we build together today?"
              ),
              h.div.class("dk-starter-grid").children(
                options.starters.map((starter) =>
                  h.button
                    .key(`starter-${starter.id}`)
                    .class("dk-starter-card dk-focus-ring")
                    .attrs({ type: "button", "data-testid": `dk-starter-${starter.id}` })
                    .on("click", () => options.onPickStarter(starter))
                    .children(
                      h.div.class("flex items-center justify-between gap-2").children(
                        h.span.class("dk-starter-card-title").children(starter.title),
                        h.span.class("dk-pill").children(starter.mode)
                      ),
                      h.span.class("dk-starter-card-desc").children(starter.description)
                    )
                )
              )
            ),

        // Bottom composer slot
        options.composerSlot !== undefined && options.composerSlot !== null
          ? h.div.key("dk-composer-slot").class("px-5 pb-4 pt-2").children(options.composerSlot)
          : null
      )
    )
}
