/**
 * Layer 7 — Tabbed `/team` Multi-Agent Team, Subagents, Tasks & Mailbox Modal.
 *
 * Built on `TabbedModalFrame` & `ModalOverlayDescriptor` from `modalPrimitives.ts`.
 * Tabs: `Roster | Tasks | Mailbox`.
 * Shows live status badges for active team members / subagents and shared tasks,
 * with Inspect (`Enter`) and Stop (`x`/`s`) actions.
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import type { MailboxMessage } from "../../agents/mailbox.ts"
import type { TeammateStatus } from "../../agents/team.ts"
import { PSIONIC_GLYPHS, formatCompactTokenCount } from "../layout.ts"
import {
  cycleModalTab,
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor,
  type ModalTabSpec,
  type TabbedModalFrame
} from "../modalPrimitives.ts"
import type { PsionicThemeTokens } from "../theme.ts"

export type TeamModalTabId = "roster" | "tasks" | "mailbox"

export type TeamMemberStatus = TeammateStatus | "completed"

export interface TeamMemberView {
  readonly id: string
  readonly name: string
  readonly role: string
  readonly kind: "leader" | "teammate" | "subagent"
  readonly status: TeamMemberStatus
  readonly model: string
  readonly turnCount: number
  readonly toolCount: number
  readonly tokenCount: number
  readonly unreadMessages: number
  readonly worktreePath?: string | undefined
  readonly summary?: string | undefined
}

export type TeamTaskStatus = "pending" | "in_progress" | "completed" | "failed" | "blocked"

export interface TeamTaskView {
  readonly id: string
  readonly title: string
  readonly status: TeamTaskStatus
  readonly owner?: string | undefined
  readonly blockedBy?: ReadonlyArray<string> | undefined
  readonly detail?: string | undefined
}

export interface TeamMailboxItem {
  readonly id: string
  readonly from: string
  readonly to: string
  readonly kind: string
  readonly text: string
  readonly timestamp: string
  readonly unread?: boolean | undefined
}

export type TeamModalResult =
  | { readonly action: "close" }
  | { readonly action: "inspect-member"; readonly member: TeamMemberView }
  | { readonly action: "stop-member"; readonly memberId: string }
  | { readonly action: "inspect-task"; readonly task: TeamTaskView }
  | { readonly action: "stop-task"; readonly taskId: string }

export interface TeamModalState {
  readonly teamName: string
  readonly activeTabId: TeamModalTabId
  readonly tabs: ReadonlyArray<ModalTabSpec<TeamModalTabId>>
  readonly members: ReadonlyArray<TeamMemberView>
  readonly tasks: ReadonlyArray<TeamTaskView>
  readonly mailbox: ReadonlyArray<TeamMailboxItem>
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly maxVisibleRows: number
  readonly inspecting: boolean
  readonly notice?: string | undefined
}

export interface CreateTeamModalOptions {
  readonly teamName?: string | undefined
  readonly members?: ReadonlyArray<TeamMemberView> | undefined
  readonly tasks?: ReadonlyArray<TeamTaskView> | undefined
  readonly mailbox?: ReadonlyArray<TeamMailboxItem> | undefined
  readonly mailboxMessages?: ReadonlyArray<MailboxMessage> | undefined
  readonly initialTab?: TeamModalTabId | undefined
  readonly maxVisibleRows?: number | undefined
  readonly onInspectMember?: ((member: TeamMemberView) => void) | undefined
  readonly onStopMember?: ((memberId: string) => void) | undefined
  readonly onStopTask?: ((taskId: string) => void) | undefined
  readonly onClose?: ((result: TeamModalResult | undefined) => void) | undefined
}

export function mailboxMessageToTeamItem(msg: MailboxMessage): TeamMailboxItem {
  return {
    id: msg.id,
    from: msg.from,
    to: msg.to,
    kind: msg.kind,
    text: msg.body,
    timestamp: msg.createdAt,
    unread: msg.readAt === undefined
  }
}

export function formatMemberStatusBadge(status: TeamMemberStatus): string {
  switch (status) {
    case "running":
      return "[RUNNING]"
    case "idle":
      return "[IDLE]"
    case "completed":
      return "[DONE]"
    case "stopped":
      return "[STOPPED]"
    case "shutdown":
      return "[SHUTDOWN]"
    case "failed":
      return "[FAILED]"
  }
}

export function formatTaskStatusBadge(status: TeamTaskStatus): string {
  switch (status) {
    case "in_progress":
      return "[ACTIVE]"
    case "pending":
      return "[PENDING]"
    case "completed":
      return "[DONE]"
    case "blocked":
      return "[BLOCKED]"
    case "failed":
      return "[FAILED]"
  }
}

export function buildTeamModalTabs(counts: {
  readonly members: number
  readonly tasks: number
  readonly mailbox: number
}): ReadonlyArray<ModalTabSpec<TeamModalTabId>> {
  return [
    { id: "roster", label: "Roster", badge: String(counts.members) },
    { id: "tasks", label: "Tasks", badge: String(counts.tasks) },
    { id: "mailbox", label: "Mailbox", badge: String(counts.mailbox) }
  ]
}

export function getTeamModalHints(state: TeamModalState): ReadonlyArray<ModalActionHint> {
  if (state.activeTabId === "roster") {
    return [
      { key: "Tab/←→", label: "tabs" },
      { key: "↑↓", label: "select" },
      { key: "Enter", label: state.inspecting ? "hide detail" : "inspect", emphasized: true },
      { key: "x", label: "stop agent" },
      { key: "Esc", label: "close" }
    ]
  }
  if (state.activeTabId === "tasks") {
    return [
      { key: "Tab/←→", label: "tabs" },
      { key: "↑↓", label: "select" },
      { key: "Enter", label: state.inspecting ? "hide detail" : "inspect", emphasized: true },
      { key: "x", label: "cancel task" },
      { key: "Esc", label: "close" }
    ]
  }
  return [
    { key: "Tab/←→", label: "tabs" },
    { key: "↑↓", label: "select" },
    { key: "Enter", label: state.inspecting ? "collapse" : "read message", emphasized: true },
    { key: "Esc", label: "close" }
  ]
}

export class TeamModalController {
  private state: TeamModalState
  private readonly callbacks: CreateTeamModalOptions

  constructor(options: CreateTeamModalOptions = {}) {
    this.callbacks = options
    const members = [...(options.members ?? [])]
    const tasks = [...(options.tasks ?? [])]
    const mailbox: ReadonlyArray<TeamMailboxItem> =
      options.mailbox ?? (options.mailboxMessages ?? []).map(mailboxMessageToTeamItem)

    this.state = {
      teamName: options.teamName ?? "Local Team",
      activeTabId: options.initialTab ?? "roster",
      tabs: buildTeamModalTabs({
        members: members.length,
        tasks: tasks.length,
        mailbox: mailbox.length
      }),
      members,
      tasks,
      mailbox,
      selectedIndex: 0,
      scrollOffset: 0,
      maxVisibleRows: Math.max(4, options.maxVisibleRows ?? 10),
      inspecting: false
    }
  }

  getState(): TeamModalState {
    return this.state
  }

  getFrame(): TabbedModalFrame<TeamModalTabId> {
    const running = this.state.members.filter((m) => m.status === "running").length
    return {
      title: `Team — ${this.state.teamName}`,
      subtitle: `${running} running · ${this.state.members.length} agents · ${this.state.tasks.length} tasks`,
      tabs: this.state.tabs,
      activeTabId: this.state.activeTabId,
      hints: getTeamModalHints(this.state),
      scrollOffset: this.state.scrollOffset
    }
  }

  private getCurrentCount(): number {
    switch (this.state.activeTabId) {
      case "roster":
        return this.state.members.length
      case "tasks":
        return this.state.tasks.length
      case "mailbox":
        return this.state.mailbox.length
    }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<TeamModalResult> {
    const name = key.name ?? ""
    const seq = key.sequence ?? ""

    if (key.ctrl && name === "c") {
      return { handled: true, close: true, result: { action: "close" } }
    }
    if (name === "escape") {
      if (this.state.inspecting) {
        this.state = { ...this.state, inspecting: false }
        return { handled: true, redraw: true }
      }
      return { handled: true, close: true, result: { action: "close" } }
    }

    if (name === "tab" || name === "left" || name === "right") {
      const dir: 1 | -1 = name === "left" || (name === "tab" && key.shift) ? -1 : 1
      const nextTab = cycleModalTab(this.state.tabs, this.state.activeTabId, dir)
      this.state = {
        ...this.state,
        activeTabId: nextTab,
        selectedIndex: 0,
        scrollOffset: 0,
        inspecting: false,
        notice: undefined
      }
      return { handled: true, redraw: true }
    }

    const count = this.getCurrentCount()
    if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
      if (count > 0) {
        this.state = {
          ...this.state,
          selectedIndex: (this.state.selectedIndex - 1 + count) % count
        }
      }
      return { handled: true, redraw: true }
    }
    if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
      if (count > 0) {
        this.state = { ...this.state, selectedIndex: (this.state.selectedIndex + 1) % count }
      }
      return { handled: true, redraw: true }
    }

    if (name === "return" || name === "kpenter") {
      if (count > 0) {
        this.state = { ...this.state, inspecting: !this.state.inspecting }
        if (this.state.inspecting && this.state.activeTabId === "roster") {
          const member = this.state.members[this.state.selectedIndex]
          if (member) this.callbacks.onInspectMember?.(member)
        }
      }
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && (seq === "x" || seq === "s")) {
      if (this.state.activeTabId === "roster") {
        const member = this.state.members[this.state.selectedIndex]
        if (!member) return { handled: true, redraw: false }
        if (member.kind === "leader") {
          this.state = { ...this.state, notice: "Cannot stop the lead session from /team." }
          return { handled: true, redraw: true }
        }
        if (member.status === "stopped" || member.status === "shutdown") {
          this.state = { ...this.state, notice: `Agent '${member.name}' is already ${member.status}.` }
          return { handled: true, redraw: true }
        }
        const nextMembers = this.state.members.map((m) =>
          m.id === member.id ? { ...m, status: "stopped" as const } : m
        )
        this.state = {
          ...this.state,
          members: nextMembers,
          notice: `Stopped agent '${member.name}'.`
        }
        this.callbacks.onStopMember?.(member.id)
        return { handled: true, redraw: true }
      }
      if (this.state.activeTabId === "tasks") {
        const task = this.state.tasks[this.state.selectedIndex]
        if (!task) return { handled: true, redraw: false }
        if (task.status === "completed") {
          this.state = { ...this.state, notice: `Task '${task.title}' is already completed.` }
          return { handled: true, redraw: true }
        }
        const nextTasks = this.state.tasks.map((tItem) =>
          tItem.id === task.id ? { ...tItem, status: "failed" as const } : tItem
        )
        this.state = {
          ...this.state,
          tasks: nextTasks,
          notice: `Cancelled task '${task.title}'.`
        }
        this.callbacks.onStopTask?.(task.id)
        return { handled: true, redraw: true }
      }
    }

    return { handled: true, redraw: false }
  }

  toModalDescriptor(
    id = "team-modal"
  ): ModalOverlayDescriptor<TeamModalState, TeamModalResult> {
    return {
      id,
      kind: "team-modal",
      title: `Team — ${this.state.teamName}`,
      priority: "modal",
      dismissible: true,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => this.callbacks.onClose?.(result)
    }
  }
}

export function createTeamModalDescriptor(
  options: CreateTeamModalOptions & { readonly id?: string | undefined } = {}
): {
  readonly controller: TeamModalController
  readonly descriptor: ModalOverlayDescriptor<TeamModalState, TeamModalResult>
} {
  const controller = new TeamModalController(options)
  return {
    controller,
    descriptor: controller.toModalDescriptor(options.id)
  }
}

function getMemberBadgeColor(status: TeamMemberStatus, theme: PsionicThemeTokens): string {
  switch (status) {
    case "running":
      return theme.text.accent
    case "idle":
    case "completed":
      return theme.feedback.success
    case "failed":
      return theme.feedback.error
    case "stopped":
    case "shutdown":
      return theme.text.muted
  }
}

function getTaskBadgeColor(status: TeamTaskStatus, theme: PsionicThemeTokens): string {
  switch (status) {
    case "in_progress":
      return theme.text.accent
    case "completed":
      return theme.feedback.success
    case "blocked":
      return theme.feedback.warning
    case "failed":
      return theme.feedback.error
    case "pending":
      return theme.text.muted
  }
}

export function renderTeamModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: TeamModalState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  container.border = true
  container.borderStyle = "single"
  container.borderColor = theme.border.promptActive
  container.paddingLeft = 1
  container.paddingRight = 1
  container.flexDirection = "column"

  const runningCount = state.members.filter((m) => m.status === "running").length
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)(`Team — ${state.teamName}`))}  ${fg(theme.text.muted)(`${runningCount} running · ${state.members.length} agents · ${state.tasks.length} tasks`)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  const tabBar = state.tabs
    .map((tab) => {
      const label = tab.badge ? `${tab.label} (${tab.badge})` : tab.label
      return tab.id === state.activeTabId ? `[${label}]` : ` ${label} `
    })
    .join("  ")
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)(tabBar))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  const body = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "column",
    border: true,
    borderStyle: "single",
    borderColor: theme.border.subtle,
    paddingLeft: 1,
    paddingRight: 1
  })

  if (state.activeTabId === "roster") {
    if (state.members.length === 0) {
      body.add(
        new TextRenderable(renderer, {
          content: "No active teammates or subagents in this session.",
          fg: theme.text.muted,
          width: "100%",
          height: 1
        })
      )
    } else {
      for (let i = 0; i < state.members.length; i += 1) {
        const m = state.members[i]!
        const selected = i === state.selectedIndex
        const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        const badge = formatMemberStatusBadge(m.status)
        const unread = m.unreadMessages > 0 ? ` · ${m.unreadMessages} unread` : ""
        body.add(
          new TextRenderable(renderer, {
            content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${fg(getMemberBadgeColor(m.status, theme))(badge)} ${bold(fg(selected ? theme.text.primary : theme.text.secondary)(m.name))} ${fg(theme.text.muted)(`(${m.role}) · ${m.turnCount}t · ${formatCompactTokenCount(m.tokenCount)} tok${unread}`)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
        if (selected && state.inspecting) {
          body.add(
            new TextRenderable(renderer, {
              content: `    model: ${m.model} · tools: ${m.toolCount}${m.worktreePath ? ` · worktree: ${m.worktreePath}` : ""}`,
              fg: theme.text.secondary,
              width: "100%",
              wrapMode: "word"
            })
          )
          if (m.summary) {
            body.add(
              new TextRenderable(renderer, {
                content: `    ${m.summary}`,
                fg: theme.text.muted,
                width: "100%",
                wrapMode: "word"
              })
            )
          }
        }
      }
    }
  } else if (state.activeTabId === "tasks") {
    if (state.tasks.length === 0) {
      body.add(
        new TextRenderable(renderer, {
          content: "No shared team tasks queued.",
          fg: theme.text.muted,
          width: "100%",
          height: 1
        })
      )
    } else {
      for (let i = 0; i < state.tasks.length; i += 1) {
        const item = state.tasks[i]!
        const selected = i === state.selectedIndex
        const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        const badge = formatTaskStatusBadge(item.status)
        const ownerPart = item.owner ? ` · @${item.owner}` : ""
        body.add(
          new TextRenderable(renderer, {
            content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${fg(getTaskBadgeColor(item.status, theme))(badge)} ${bold(fg(selected ? theme.text.primary : theme.text.secondary)(item.title))}${fg(theme.text.muted)(ownerPart)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
        if (selected && state.inspecting) {
          const deps =
            item.blockedBy && item.blockedBy.length > 0
              ? `blockedBy: ${item.blockedBy.join(", ")}`
              : "no blockers"
          body.add(
            new TextRenderable(renderer, {
              content: `    id: ${item.id} · ${deps}${item.detail ? ` — ${item.detail}` : ""}`,
              fg: theme.text.secondary,
              width: "100%",
              wrapMode: "word"
            })
          )
        }
      }
    }
  } else {
    if (state.mailbox.length === 0) {
      body.add(
        new TextRenderable(renderer, {
          content: "Team mailbox is empty.",
          fg: theme.text.muted,
          width: "100%",
          height: 1
        })
      )
    } else {
      for (let i = 0; i < state.mailbox.length; i += 1) {
        const msg = state.mailbox[i]!
        const selected = i === state.selectedIndex
        const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        const dot = msg.unread ? "● " : "  "
        body.add(
          new TextRenderable(renderer, {
            content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${fg(msg.unread ? theme.text.accent : theme.text.muted)(dot)}${bold(fg(theme.text.primary)(`${msg.from} → ${msg.to}`))} ${fg(theme.text.muted)(`[${msg.kind}] ${msg.text.slice(0, 64)}`)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
        if (selected && state.inspecting) {
          body.add(
            new TextRenderable(renderer, {
              content: `    ${msg.text}`,
              fg: theme.text.secondary,
              width: "100%",
              wrapMode: "word"
            })
          )
        }
      }
    }
  }

  container.add(body)

  if (state.notice) {
    container.add(
      new TextRenderable(renderer, {
        content: state.notice,
        fg: theme.feedback.info,
        width: "100%",
        wrapMode: "word"
      })
    )
  }

  container.add(
    new TextRenderable(renderer, {
      content: formatModalActionHints(getTeamModalHints(state)),
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}
