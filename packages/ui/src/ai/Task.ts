import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { TodoItem } from "@openagentsinc/shared/wire.ts"
import {
  Trace,
  TraceCollapsible,
  TraceDescription,
  TraceLine,
  TraceStatusIcon,
  TraceTitle
} from "./Trace.ts"

export const TaskListProps = Schema.Struct({
  todos: Schema.Array(TodoItem),
  defaultOpen: Schema.optional(Schema.Boolean)
})
export type TaskListProps = typeof TaskListProps.Type

const TaskListModel = Schema.Struct({
  userOpen: Schema.NullOr(Schema.Boolean)
})

const TaskListMessage = UiSchema.TaggedEnum({
  Toggled: { open: Schema.Boolean }
})

const todoTraceStatus = (status: string): "running" | "pending" | undefined => {
  if (status === "completed" || status === "done") return undefined
  if (status === "in_progress") return "running"
  return "pending"
}

/**
 * shadcn AI Elements `Task` (Base):
 * Displays active agent tasks as a collapsible Trace summary instead of a heavy card.
 */
export const TaskList = Html.component({
  name: "TaskList",
  props: TaskListProps,
  model: TaskListModel,
  message: TaskListMessage
}).make({
  init: ($) => ({
    userOpen: $.props.defaultOpen !== undefined ? $.props.defaultOpen : null
  }),
  update: {
    Toggled: ($, { open }) => $.evolve({ userOpen: open })
  },
  view: (h, model) => {
    const todos = h.props.todos
    if (todos.length === 0) return h.div.class("hidden")

    const doneCount = todos.filter(
      (t) => t.status === "completed" || t.status === "done"
    ).length
    const hasRunning = todos.some((t) => t.status === "in_progress")
    const status = hasRunning ? "running" : doneCount < todos.length ? "pending" : undefined
    const open = model.userOpen !== null ? model.userOpen : hasRunning || doneCount < todos.length
    const title =
      doneCount === todos.length
        ? `Completed ${todos.length} ${todos.length === 1 ? "task" : "tasks"}`
        : hasRunning
          ? "Working on tasks"
          : "Tasks"

    return Trace(h, { testId: "ai-task-list" }).children(
      TraceCollapsible(h, {
        open,
        onOpenChange: (next) => TaskListMessage.Toggled({ open: next }),
        trigger: TraceLine(h, {
          status,
          children: [
            TraceStatusIcon(h, status, "list-checks"),
            TraceTitle(h, title),
            TraceDescription(h, `${doneCount}/${todos.length}`)
          ]
        }),
        children: Trace(h).children(
          ...todos.map((item) => {
            const st = todoTraceStatus(item.status)
            const done = st === undefined
            return TraceLine(h, {
              status: st,
              children: [
                TraceStatusIcon(h, st, "check-circle"),
                TraceTitle(
                  h,
                  item.content,
                  done ? "line-through opacity-60" : undefined
                )
              ]
            })
          })
        )
      })
    )
  }
})
