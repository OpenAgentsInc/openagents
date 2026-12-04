import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { WorkspaceModeKind } from "@openagentsinc/shared/briefings.ts"
import { Icon } from "./Icon.ts"

export const ThreadDetailsDesktopHost = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  online: Schema.Boolean
})
export type ThreadDetailsDesktopHost = typeof ThreadDetailsDesktopHost.Type

export const ThreadDetailsCardProps = Schema.Struct({
  open: Schema.Boolean,
  executionTarget: Schema.Literals(["cloud", "desktop"]),
  targetLabel: Schema.String,
  workspaceLabel: Schema.String,
  workspaceMode: Schema.optional(WorkspaceModeKind),
  repoLabel: Schema.optional(Schema.String),
  branchLabel: Schema.optional(Schema.String),
  changedFilesCount: Schema.optional(Schema.Number),
  canHandoff: Schema.optional(Schema.Boolean),
  desktopHostId: Schema.optional(Schema.NullOr(Schema.String)),
  desktopHosts: Schema.optional(Schema.Array(ThreadDetailsDesktopHost)),
  findBarOpen: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type ThreadDetailsCardProps = typeof ThreadDetailsCardProps.Type

export const ThreadDetailsCardEvents = UiSchema.TaggedEnum({
  RequestedHandoff: {
    target: Schema.Literals(["cloud", "desktop"]),
    desktopHostId: Schema.optional(Schema.String)
  },
  RequestedOpenEnvironments: {},
  RequestedOpenCommitPr: {},
  RequestedOpenChanges: {},
  RequestedOpenFiles: {},
  RequestedOpenTerminal: {},
  RequestedOpenPreview: {},
  RequestedOpenSources: {},
  RequestedOpenCanvas: {},
  RequestedOpenDrafts: {},
  RequestedOpenSideChat: {},
  RequestedClose: {}
})
export type ThreadDetailsCardEvents = typeof ThreadDetailsCardEvents.Type

const ThreadDetailsCardModel = Schema.Struct({
  handoffMenuOpen: Schema.Boolean
})

const ThreadDetailsCardMessage = UiSchema.TaggedEnum({
  ToggledHandoffMenu: {},
  PickedHandoffTarget: {
    target: Schema.Literals(["cloud", "desktop"]),
    desktopHostId: Schema.optional(Schema.String)
  },
  ClickedWorkspace: {},
  ClickedCommitPr: {},
  ClickedChanges: {},
  ClickedFiles: {},
  ClickedTerminal: {},
  ClickedPreview: {},
  ClickedSources: {},
  ClickedCanvas: {},
  ClickedDrafts: {},
  ClickedSideChat: {},
  ClickedClose: {}
})

/**
 * Quiet monochrome floating card docked top-right of the chat canvas on wide
 * desktop viewports (`xl:flex`) when the Right Panel is closed and Zen mode is off.
 * Surfaces execution target handoff, workspace/branch context, git shortcuts, and
 * one-click jumps into Right Panel surfaces with zero noisy telemetry.
 */
export const ThreadDetailsCard = Html.component({
  name: "ThreadDetailsCard",
  props: ThreadDetailsCardProps,
  model: ThreadDetailsCardModel,
  message: ThreadDetailsCardMessage,
  events: ThreadDetailsCardEvents,
  restore: false
}).make({
  init: () => ({ handoffMenuOpen: false }),
  update: {
    ToggledHandoffMenu: ($) => $.evolve({ handoffMenuOpen: !$.model.handoffMenuOpen }),
    PickedHandoffTarget: ($, { target, desktopHostId }) =>
      $.evolve({ handoffMenuOpen: false }).emit(
        ThreadDetailsCardEvents.RequestedHandoff({
          target,
          ...(desktopHostId !== undefined ? { desktopHostId } : {})
        })
      ),
    ClickedWorkspace: ($) =>
      $.evolve({ handoffMenuOpen: false }).emit(
        ThreadDetailsCardEvents.RequestedOpenEnvironments()
      ),
    ClickedCommitPr: ($) =>
      $.evolve({ handoffMenuOpen: false }).emit(ThreadDetailsCardEvents.RequestedOpenCommitPr()),
    ClickedChanges: ($) =>
      $.evolve({ handoffMenuOpen: false }).emit(ThreadDetailsCardEvents.RequestedOpenChanges()),
    ClickedFiles: ($) =>
      $.evolve({ handoffMenuOpen: false }).emit(ThreadDetailsCardEvents.RequestedOpenFiles()),
    ClickedTerminal: ($) =>
      $.evolve({ handoffMenuOpen: false }).emit(ThreadDetailsCardEvents.RequestedOpenTerminal()),
    ClickedPreview: ($) =>
      $.evolve({ handoffMenuOpen: false }).emit(ThreadDetailsCardEvents.RequestedOpenPreview()),
    ClickedSources: ($) =>
      $.evolve({ handoffMenuOpen: false }).emit(ThreadDetailsCardEvents.RequestedOpenSources()),
    ClickedCanvas: ($) =>
      $.evolve({ handoffMenuOpen: false }).emit(ThreadDetailsCardEvents.RequestedOpenCanvas()),
    ClickedDrafts: ($) =>
      $.evolve({ handoffMenuOpen: false }).emit(ThreadDetailsCardEvents.RequestedOpenDrafts()),
    ClickedSideChat: ($) =>
      $.evolve({ handoffMenuOpen: false }).emit(ThreadDetailsCardEvents.RequestedOpenSideChat()),
    ClickedClose: ($) =>
      $.evolve({ handoffMenuOpen: false }).emit(ThreadDetailsCardEvents.RequestedClose())
  },
  view: (h, model) => {
    const props = h.props
    if (!props.open) return h.div.class("hidden")

    const workspaceMode = props.workspaceMode ?? "code"
    const isKnowledgeMode = workspaceMode === "knowledge"
    const onlineHosts = (props.desktopHosts ?? []).filter((host) => host.online)
    const canHandoff = props.canHandoff !== false
    const branch = isKnowledgeMode ? "" : (props.branchLabel?.trim() ?? "")
    const repo = isKnowledgeMode ? "" : (props.repoLabel?.trim() ?? "")
    const changedFilesCount = props.changedFilesCount ?? 0

    return h.aside
      .class(
        "oa-thread-details-card hidden xl:flex flex-col shrink-0 w-64 h-full border-l border-subtle bg-[var(--oa-frame-bg)] text-xs text-primary overflow-y-auto select-none"
      )
      .attrs({
        role: "region",
        "aria-label": "Thread details",
        "data-slot": "thread-details-card",
        "data-workspace-mode": workspaceMode,
        "data-testid": props.testId ?? "thread-details-card"
      })
      .children(
        // Section 1: Environment — Execution Target & Workspace / Repo / Branch
        h.div.class("flex flex-col gap-0.5 px-2.5 pt-3 pb-2.5").children(
          h.div.class("flex items-center justify-between px-2 pb-1").children(
            h.span.class("text-[11px] font-medium text-tertiary").children("Environment"),
            h.button
              .class(
                "inline-flex h-5 w-5 items-center justify-center rounded-md text-tertiary hover:bg-surface-secondary hover:text-primary transition-colors cursor-pointer"
              )
              .attrs({
                type: "button",
                "aria-label": "Close right sidebar",
                title: "Close right sidebar",
                "data-testid": "thread-details-close-btn"
              })
              .on("click", () => ThreadDetailsCardMessage.ClickedClose())
              .children(Icon(h, { name: "x", size: 12 }))
          ),
          h.button
            .class(
              "flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-primary hover:bg-surface-secondary transition-colors cursor-pointer"
            )
            .attrs({
              type: "button",
              "aria-haspopup": canHandoff ? "menu" : undefined,
              "aria-expanded": canHandoff ? (model.handoffMenuOpen ? "true" : "false") : undefined,
              title: canHandoff
                ? "Switch or hand off execution target"
                : props.targetLabel,
              "data-testid": "thread-details-target-btn"
            })
            .on("click", () =>
              canHandoff
                ? ThreadDetailsCardMessage.ToggledHandoffMenu()
                : ThreadDetailsCardMessage.ClickedWorkspace()
            )
            .children(
              h.span.class("inline-flex min-w-0 flex-1 items-center gap-2").children(
                Icon(h, {
                  name: props.executionTarget === "desktop" ? "laptop" : "cloud",
                  size: 13,
                  className: "shrink-0 text-secondary"
                }),
                h.span.class("truncate font-medium").children(props.targetLabel)
              ),
              canHandoff
                ? Icon(h, {
                    name: "chevrons-up-down",
                    size: 12,
                    className: "shrink-0 text-tertiary"
                  })
                : null
            ),

          canHandoff && model.handoffMenuOpen
            ? h.div
                .class(
                  "mx-1 mb-1 flex flex-col gap-0.5 rounded-lg border border-subtle bg-surface p-1"
                )
                .attrs({
                  role: "menu",
                  "aria-label": "Execution target handoff",
                  "data-testid": "thread-details-handoff-menu"
                })
                .children(
                  h.button
                    .class(
                      "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[11px] hover:bg-surface-secondary cursor-pointer"
                    )
                    .attrs({
                      type: "button",
                      role: "menuitemradio",
                      "aria-checked": props.executionTarget !== "desktop" ? "true" : "false",
                      "data-testid": "thread-details-handoff-cloud"
                    })
                    .on("click", () =>
                      ThreadDetailsCardMessage.PickedHandoffTarget({ target: "cloud" })
                    )
                    .children(
                      h.span.class("inline-flex min-w-0 items-center gap-1.5 truncate").children(
                        Icon(h, { name: "cloud", size: 12, className: "shrink-0 text-tertiary" }),
                        h.span.class("truncate").children("Cloud Sandbox")
                      ),
                      props.executionTarget !== "desktop"
                        ? Icon(h, { name: "check", size: 11, className: "shrink-0 text-primary" })
                        : null
                    ),
                  ...(onlineHosts.length > 0
                    ? onlineHosts.map((host) => {
                        const selected =
                          props.executionTarget === "desktop" && props.desktopHostId === host.id
                        return h.button
                          .key(host.id)
                          .class(
                            "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[11px] hover:bg-surface-secondary cursor-pointer"
                          )
                          .attrs({
                            type: "button",
                            role: "menuitemradio",
                            "aria-checked": selected ? "true" : "false",
                            "data-testid": `thread-details-handoff-desktop-${host.id}`
                          })
                          .on("click", () =>
                            ThreadDetailsCardMessage.PickedHandoffTarget({
                              target: "desktop",
                              desktopHostId: host.id
                            })
                          )
                          .children(
                            h.span.class("inline-flex min-w-0 items-center gap-1.5 truncate").children(
                              Icon(h, { name: "laptop", size: 12, className: "shrink-0 text-tertiary" }),
                              h.span.class("truncate").children(host.label)
                            ),
                            selected
                              ? Icon(h, { name: "check", size: 11, className: "shrink-0 text-primary" })
                              : null
                          )
                      })
                    : [
                        h.div
                          .class("px-2 py-1 text-[11px] text-tertiary")
                          .attrs({ "data-testid": "thread-details-no-desktop" })
                          .children("No desktop host online")
                      ])
                )
            : null,

          h.button
            .class(
              "flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-secondary hover:text-primary hover:bg-surface-secondary transition-colors cursor-pointer"
            )
            .attrs({
              type: "button",
              title: repo.length > 0 ? `${props.workspaceLabel} · ${repo}` : props.workspaceLabel,
              "data-testid": "thread-details-workspace-btn"
            })
            .on("click", () => ThreadDetailsCardMessage.ClickedWorkspace())
            .children(
              h.span.class("inline-flex min-w-0 flex-1 items-center gap-2").children(
                Icon(h, {
                  name: isKnowledgeMode ? "file-text" : "folder",
                  size: 13,
                  className: "shrink-0 text-tertiary"
                }),
                h.span.class("truncate").children(repo.length > 0 ? repo : props.workspaceLabel)
              ),
              branch.length > 0
                ? h.span
                    .class("inline-flex max-w-[5.5rem] shrink-0 items-center gap-1 font-mono text-[11px] text-tertiary truncate")
                    .attrs({ "data-testid": "thread-details-branch" })
                    .children(
                      Icon(h, { name: "git-branch", size: 11, className: "shrink-0" }),
                      h.span.class("truncate").children(branch)
                    )
                : null
            )
        ),

        // Section 2: Git & Changes shortcuts (hidden cleanly in Knowledge/Reader mode)
        !isKnowledgeMode
          ? h.div.class("flex flex-col gap-0.5 border-t border-subtle px-2.5 py-2.5").children(
              h.button
                .class(
                  "flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-secondary hover:text-primary hover:bg-surface-secondary transition-colors cursor-pointer"
                )
                .attrs({
                  type: "button",
                  "data-testid": "thread-details-commit-pr-btn"
                })
                .on("click", () => ThreadDetailsCardMessage.ClickedCommitPr())
                .children(
                  h.span.class("inline-flex min-w-0 items-center gap-2 truncate").children(
                    Icon(h, { name: "git-commit", size: 13, className: "shrink-0 text-tertiary" }),
                    h.span.class("truncate").children("Commit, push & PR")
                  ),
                  Icon(h, { name: "chevron-right", size: 12, className: "shrink-0 text-tertiary" })
                ),
              h.button
                .class(
                  "flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-secondary hover:text-primary hover:bg-surface-secondary transition-colors cursor-pointer"
                )
                .attrs({
                  type: "button",
                  "data-testid": "thread-details-changes-btn"
                })
                .on("click", () => ThreadDetailsCardMessage.ClickedChanges())
                .children(
                  h.span.class("inline-flex min-w-0 items-center gap-2 truncate").children(
                    Icon(h, { name: "git-diff", size: 13, className: "shrink-0 text-tertiary" }),
                    h.span.class("truncate").children("Changes")
                  ),
                  changedFilesCount > 0
                    ? h.span
                        .class("font-mono tabular-nums text-[11px] text-tertiary shrink-0")
                        .children(String(changedFilesCount))
                    : Icon(h, { name: "chevron-right", size: 12, className: "shrink-0 text-tertiary" })
                )
            )
          : null,

        // Section 3: Quick jumps — Sources / Canvas / Drafts / Side Chat in Knowledge mode; Files / Terminal / Preview in Code mode
        isKnowledgeMode
          ? h.div
              .class("flex flex-col gap-0.5 border-t border-subtle px-2.5 py-2.5")
              .attrs({ "data-testid": "thread-details-knowledge-actions" })
              .children(
                h.div
                  .class("px-2 pb-1 text-[11px] font-medium text-tertiary")
                  .children("Workspace"),
                h.button
                  .class(
                    "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-secondary hover:text-primary hover:bg-surface-secondary transition-colors cursor-pointer"
                  )
                  .attrs({
                    type: "button",
                    title: "Open Sources in Right Panel",
                    "data-testid": "thread-details-sources-btn"
                  })
                  .on("click", () => ThreadDetailsCardMessage.ClickedSources())
                  .children(
                    Icon(h, { name: "bookmark", size: 13, className: "shrink-0 text-tertiary" }),
                    h.span("Sources")
                  ),
                h.button
                  .class(
                    "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-secondary hover:text-primary hover:bg-surface-secondary transition-colors cursor-pointer"
                  )
                  .attrs({
                    type: "button",
                    title: "Open Canvas in Right Panel",
                    "data-testid": "thread-details-canvas-btn"
                  })
                  .on("click", () => ThreadDetailsCardMessage.ClickedCanvas())
                  .children(
                    Icon(h, { name: "layers", size: 13, className: "shrink-0 text-tertiary" }),
                    h.span("Canvas")
                  ),
                h.button
                  .class(
                    "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-secondary hover:text-primary hover:bg-surface-secondary transition-colors cursor-pointer"
                  )
                  .attrs({
                    type: "button",
                    title: "Open Drafts in Right Panel",
                    "data-testid": "thread-details-drafts-btn"
                  })
                  .on("click", () => ThreadDetailsCardMessage.ClickedDrafts())
                  .children(
                    Icon(h, { name: "file-text", size: 13, className: "shrink-0 text-tertiary" }),
                    h.span("Drafts")
                  ),
                h.button
                  .class(
                    "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-secondary hover:text-primary hover:bg-surface-secondary transition-colors cursor-pointer"
                  )
                  .attrs({
                    type: "button",
                    title: "Open Side Chat in Right Panel",
                    "data-testid": "thread-details-side-chat-btn"
                  })
                  .on("click", () => ThreadDetailsCardMessage.ClickedSideChat())
                  .children(
                    Icon(h, { name: "message-square", size: 13, className: "shrink-0 text-tertiary" }),
                    h.span("Side Chat")
                  )
              )
          : h.div.class("flex flex-col gap-0.5 border-t border-subtle px-2.5 py-2.5").children(
              h.div
                .class("px-2 pb-1 text-[11px] font-medium text-tertiary")
                .children("Workspace"),
              h.button
                .class(
                  "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-secondary hover:text-primary hover:bg-surface-secondary transition-colors cursor-pointer"
                )
                .attrs({
                  type: "button",
                  title: "Open Files in Right Panel",
                  "data-testid": "thread-details-files-btn"
                })
                .on("click", () => ThreadDetailsCardMessage.ClickedFiles())
                .children(
                  Icon(h, { name: "folder", size: 13, className: "shrink-0 text-tertiary" }),
                  h.span("Files")
                ),
              h.button
                .class(
                  "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-secondary hover:text-primary hover:bg-surface-secondary transition-colors cursor-pointer"
                )
                .attrs({
                  type: "button",
                  title: "Open Terminal in Right Panel",
                  "data-testid": "thread-details-terminal-btn"
                })
                .on("click", () => ThreadDetailsCardMessage.ClickedTerminal())
                .children(
                  Icon(h, { name: "terminal", size: 13, className: "shrink-0 text-tertiary" }),
                  h.span("Terminal")
                ),
              h.button
                .class(
                  "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-secondary hover:text-primary hover:bg-surface-secondary transition-colors cursor-pointer"
                )
                .attrs({
                  type: "button",
                  title: "Open Preview in Right Panel",
                  "data-testid": "thread-details-preview-btn"
                })
                .on("click", () => ThreadDetailsCardMessage.ClickedPreview())
                .children(
                  Icon(h, { name: "monitor", size: 13, className: "shrink-0 text-tertiary" }),
                  h.span("Preview")
                )
            )
      )
  }
})
