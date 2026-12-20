/**
 * Layer 2 — Zero-process interruptible wakeup bus (`SleepWakeupBus`) allowing queued
 * user input or background `<task-notification>` events to wake an in-flight sleep fiber
 * in `< 10ms` without spawning child processes.
 */
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import type { TaskNotification } from "./taskRuntime.ts"

export const MAX_SLEEP_SECONDS = 3_600

export type SleepWakeupSource = "timeout" | "abort" | "user_input" | "task_notification"

export interface SleepWakeupEvent {
  readonly source: Exclude<SleepWakeupSource, "timeout" | "abort">
  readonly detail?: string | undefined
  readonly taskId?: string | undefined
  readonly timestampMs: number
}

export class SleepWakeupBus {
  private readonly listeners = new Set<(event: SleepWakeupEvent) => void>()

  subscribe(listener: (event: SleepWakeupEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getListenerCount(): number {
    return this.listeners.size
  }

  awaitNext(): Effect.Effect<SleepWakeupEvent> {
    const bus = this
    return Effect.scoped(
      Effect.gen(function* () {
        const next = yield* Deferred.make<SleepWakeupEvent>()
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            bus.subscribe((event: SleepWakeupEvent) => {
              Deferred.doneUnsafe(next, Exit.succeed(event))
            })
          ),
          (unsub) => Effect.sync(unsub)
        )
        return yield* Deferred.await(next)
      })
    )
  }

  emit(event: SleepWakeupEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event)
      } catch {
        // Never allow observer errors to block wakeups
      }
    }
  }

  notifyUserInput(preview?: string): void {
    this.emit({
      source: "user_input",
      ...(preview ? { detail: preview.slice(0, 120) } : {}),
      timestampMs: Date.now()
    })
  }

  notifyTaskNotification(
    notification:
      | Pick<TaskNotification, "taskId" | "status" | "label">
      | { readonly taskId: string; readonly status: string; readonly label?: string | undefined }
  ): void {
    this.emit({
      source: "task_notification",
      taskId: String(notification.taskId),
      detail: `${notification.taskId} (${notification.status})${notification.label ? `: ${notification.label}` : ""}`,
      timestampMs: Date.now()
    })
  }
}
