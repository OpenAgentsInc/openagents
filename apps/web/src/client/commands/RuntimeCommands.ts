import { Command, UiSchema } from "effect/ui"
import { Effect, Layer, Schema } from "effect"
import { RuntimeHealthCheckResult } from "@openagentsinc/shared/agent-runtimes.ts"
import { RuntimesTag } from "../queries/RuntimeQueries.ts"

export const TestRuntimeAck = UiSchema.TaggedEnum({
  Tested: { result: RuntimeHealthCheckResult },
  Failed: { runtimeId: Schema.String, message: Schema.String }
})
export type TestRuntimeAck = typeof TestRuntimeAck.Type

export const DisconnectRuntimeAck = UiSchema.TaggedEnum({
  Disconnected: { runtimeId: Schema.String },
  Failed: { runtimeId: Schema.String, message: Schema.String }
})
export type DisconnectRuntimeAck = typeof DisconnectRuntimeAck.Type

const parseErrorMessage = async (res: Response, fallback: string): Promise<string> => {
  try {
    const json = (await res.json()) as { readonly error?: unknown; readonly message?: unknown }
    if (typeof json.error === "string" && json.error.trim().length > 0) return json.error.trim()
    if (typeof json.message === "string" && json.message.trim().length > 0) return json.message.trim()
  } catch {
    // ignore
  }
  return `${fallback} (HTTP ${res.status})`
}

export class TestRuntimeCommand extends Command.Service<TestRuntimeCommand>()(
  "openagents/TestRuntime",
  {
    args: { runtimeId: Schema.String },
    success: TestRuntimeAck,
    mode: "switch",
    invalidates: () => [RuntimesTag]
  }
) {
  static readonly runHttp = ({
    runtimeId
  }: {
    readonly runtimeId: string
  }): Effect.Effect<TestRuntimeAck> =>
    Effect.tryPromise({
      try: async (): Promise<TestRuntimeAck> => {
        const res = await fetch(
          `/api/runtimes/${encodeURIComponent(runtimeId)}/health-check`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json"
            },
            credentials: "same-origin",
            body: "{}"
          }
        )
        if (!res.ok) {
          return TestRuntimeAck.Failed({
            runtimeId,
            message: await parseErrorMessage(res, "Health check failed")
          })
        }
        const data = (await res.json()) as { readonly result?: unknown }
        const result = Schema.decodeUnknownSync(RuntimeHealthCheckResult)(data.result)
        return TestRuntimeAck.Tested({ result })
      },
      catch: (err) =>
        TestRuntimeAck.Failed({
          runtimeId,
          message: err instanceof Error ? err.message : String(err)
        })
    }).pipe(Effect.catch((ack) => Effect.succeed(ack)))

  static readonly layerBrowser = this.toLayer((args) => TestRuntimeCommand.runHttp(args))
  static readonly layerDesktop = this.toLayer((args) => TestRuntimeCommand.runHttp(args))
  static readonly layerNoop = this.toLayer(({ runtimeId }) =>
    Effect.succeed(
      TestRuntimeAck.Failed({ runtimeId, message: "Unavailable during SSR" })
    )
  )
}

export class DisconnectRuntimeCommand extends Command.Service<DisconnectRuntimeCommand>()(
  "openagents/DisconnectRuntime",
  {
    args: { runtimeId: Schema.String },
    success: DisconnectRuntimeAck,
    mode: "switch",
    invalidates: () => [RuntimesTag]
  }
) {
  static readonly runHttp = ({
    runtimeId
  }: {
    readonly runtimeId: string
  }): Effect.Effect<DisconnectRuntimeAck> =>
    Effect.tryPromise({
      try: async (): Promise<DisconnectRuntimeAck> => {
        const res = await fetch(`/api/runtimes/${encodeURIComponent(runtimeId)}`, {
          method: "DELETE",
          headers: { accept: "application/json" },
          credentials: "same-origin"
        })
        if (!res.ok) {
          return DisconnectRuntimeAck.Failed({
            runtimeId,
            message: await parseErrorMessage(res, "Could not disconnect runtime")
          })
        }
        return DisconnectRuntimeAck.Disconnected({ runtimeId })
      },
      catch: (err) =>
        DisconnectRuntimeAck.Failed({
          runtimeId,
          message: err instanceof Error ? err.message : String(err)
        })
    }).pipe(Effect.catch((ack) => Effect.succeed(ack)))

  static readonly layerBrowser = this.toLayer((args) => DisconnectRuntimeCommand.runHttp(args))
  static readonly layerDesktop = this.toLayer((args) => DisconnectRuntimeCommand.runHttp(args))
  static readonly layerNoop = this.toLayer(({ runtimeId }) =>
    Effect.succeed(
      DisconnectRuntimeAck.Failed({ runtimeId, message: "Unavailable during SSR" })
    )
  )
}

export const RuntimeCommandsBrowser = Layer.mergeAll(
  TestRuntimeCommand.layerBrowser,
  DisconnectRuntimeCommand.layerBrowser
)

export const RuntimeCommandsDesktop = Layer.mergeAll(
  TestRuntimeCommand.layerDesktop,
  DisconnectRuntimeCommand.layerDesktop
)

export const RuntimeCommandsNoop = Layer.mergeAll(
  TestRuntimeCommand.layerNoop,
  DisconnectRuntimeCommand.layerNoop
)
