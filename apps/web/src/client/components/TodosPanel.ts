import type { Html } from "effect/ui/html"
import type { TodoItem } from "@openagentsinc/shared/wire.ts"
import { TaskList } from "@openagentsinc/ui/ai"

/**
 * OpenAgents Desktop-aligned Task Checklist tray docked cleanly over the composer.
 */
export const renderTodosPanel = <Msg>(
  h: Html.H<Msg>,
  todos: ReadonlyArray<TodoItem>
) => {
  if (todos.length === 0) return null
  return h.aside
    .attrs({ "aria-label": "Agent tasks", "data-testid": "todos-panel" })
    .class("mx-auto w-full max-w-3xl px-3.5 pb-2 sm:px-6")
    .children(
      h.div.attrs({ "data-slot": "todos-tray" }).children(
        TaskList(h, {
          key: "session-tasks",
          props: { todos: [...todos] }
        })
      )
    )
}
