import { Command, Query, UiSchema } from "effect/ui"
import { Effect, Layer, Schema } from "effect"
import {
  DesktopHostState
} from "@openagentsinc/shared/desktop-bridge.ts"
import { invokeDesktopRpcEffect } from "../services/DesktopBridge.ts"

export const DesktopQueryError = Schema.TaggedStruct("DesktopQueryError", {
  message: Schema.String
})
export type DesktopQueryError = typeof DesktopQueryError.Type

const desktopQueryError = (err: unknown): DesktopQueryError => ({
  _tag: "DesktopQueryError",
  message: err instanceof Error ? err.message : String(err)
})

export const DesktopCommandAck = UiSchema.TaggedEnum({
  Ok: {},
  Failed: { message: Schema.String }
})
export type DesktopCommandAck = typeof DesktopCommandAck.Type

export const PickFolderAck = UiSchema.TaggedEnum({
  Picked: { folder: Schema.String, branch: Schema.String },
  Cancelled: {},
  Failed: { message: Schema.String }
})
export type PickFolderAck = typeof PickFolderAck.Type

export class DesktopHostStateQuery extends Query.Service<DesktopHostStateQuery>()(
  "openagents/DesktopHostStateQuery",
  {
    args: { refresh: Schema.Number },
    success: Schema.NullOr(DesktopHostState),
    error: DesktopQueryError,
    staleTime: "0 millis"
  }
) {
  static readonly layerWeb = this.toLayer(() => Effect.succeed(null))
  static readonly layerDesktop = this.toLayer(() =>
    invokeDesktopRpcEffect<DesktopHostState>("app.getState", {}).pipe(
      Effect.mapError(desktopQueryError)
    )
  )
}

const runDesktopAck = (
  method: string,
  params: Record<string, unknown> = {}
): Effect.Effect<DesktopCommandAck> =>
  invokeDesktopRpcEffect<unknown>(method, params).pipe(
    Effect.as(DesktopCommandAck.Ok()),
    Effect.catch((err) =>
      Effect.succeed(
        DesktopCommandAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      )
    )
  )

export class PickLocalFolderCommand extends Command.Service<PickLocalFolderCommand>()(
  "openagents/PickLocalFolder",
  {
    args: {},
    success: PickFolderAck,
    mode: "switch"
  }
) {
  static readonly layerWeb = this.toLayer(() => Effect.succeed(PickFolderAck.Cancelled()))
  static readonly layerDesktop = this.toLayer(() =>
    invokeDesktopRpcEffect<{ cancelled?: boolean; folder?: string; branch?: string }>(
      "workspace.pickFolder",
      {},
      120_000
    ).pipe(
      Effect.map((res) =>
        res.cancelled || !res.folder
          ? PickFolderAck.Cancelled()
          : PickFolderAck.Picked({ folder: res.folder, branch: res.branch ?? "" })
      ),
      Effect.catch((err) =>
        Effect.succeed(
          PickFolderAck.Failed({
            message: err instanceof Error ? err.message : String(err)
          })
        )
      )
    )
  )
}

export class SetWorktreeModeCommand extends Command.Service<SetWorktreeModeCommand>()(
  "openagents/SetWorktreeMode",
  {
    args: { enabled: Schema.Boolean },
    success: DesktopCommandAck,
    mode: "switch"
  }
) {
  static readonly layerWeb = this.toLayer(() => Effect.succeed(DesktopCommandAck.Ok()))
  static readonly layerDesktop = this.toLayer(({ enabled }) =>
    runDesktopAck("workspace.setWorktreeMode", { enabled })
  )
}

export const DesktopAccountActionKind = Schema.Literals(["login", "logout", "switch-org"])
export type DesktopAccountActionKind = typeof DesktopAccountActionKind.Type

export const DesktopOrgChoice = Schema.Struct({
  id: Schema.String,
  name: Schema.String
})
export type DesktopOrgChoice = typeof DesktopOrgChoice.Type

export const DesktopAuthAck = UiSchema.TaggedEnum({
  SignedIn: {},
  NeedOrg: { pending: Schema.String, organizations: Schema.Array(DesktopOrgChoice) },
  VerifyEmail: { pending: Schema.String },
  Cancelled: {},
  Failed: { message: Schema.String }
})
export type DesktopAuthAck = typeof DesktopAuthAck.Type

export const DesktopOAuthProvider = Schema.Literals(["GoogleOAuth", "AppleOAuth", "GitHubOAuth"])
export type DesktopOAuthProvider = typeof DesktopOAuthProvider.Type

const parseDesktopAuthResponse = (res: unknown): DesktopAuthAck => {
  const obj = (typeof res === "object" && res !== null ? res : {}) as Record<string, unknown>
  const state = typeof obj["state"] === "string" ? obj["state"] : ""
  if (state === "cancelled") return DesktopAuthAck.Cancelled()
  if (state === "need-org") {
    const pending = typeof obj["pending"] === "string" ? obj["pending"] : ""
    const rawOrgs = Array.isArray(obj["organizations"]) ? obj["organizations"] : []
    const organizations = rawOrgs
      .map((item) => {
        const rec = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>
        const id = typeof rec["id"] === "string" ? rec["id"] : ""
        const name = typeof rec["name"] === "string" ? rec["name"] : id
        return id.length > 0 ? { id, name } : null
      })
      .filter((x): x is { id: string; name: string } => x !== null)
    return DesktopAuthAck.NeedOrg({ pending, organizations })
  }
  if (state === "verify-email") {
    const pending = typeof obj["pending"] === "string" ? obj["pending"] : ""
    return DesktopAuthAck.VerifyEmail({ pending })
  }
  if (state === "error") {
    const message = typeof obj["message"] === "string" ? obj["message"] : "Log-in did not finish."
    return DesktopAuthAck.Failed({ message })
  }
  return DesktopAuthAck.SignedIn()
}

export class DesktopOAuthLoginCommand extends Command.Service<DesktopOAuthLoginCommand>()(
  "openagents/DesktopOAuthLogin",
  {
    args: {
      provider: DesktopOAuthProvider,
      emailHint: Schema.optional(Schema.String)
    },
    success: DesktopAuthAck,
    mode: "switch"
  }
) {
  static readonly layerWeb = this.toLayer(() => Effect.succeed(DesktopAuthAck.Cancelled()))
  static readonly layerDesktop = this.toLayer(({ provider, emailHint }) =>
    invokeDesktopRpcEffect<unknown>(
      "account.oauthLogin",
      {
        provider,
        ...(emailHint && emailHint.trim().length > 0 ? { emailHint: emailHint.trim() } : {})
      },
      180_000
    ).pipe(
      Effect.map(parseDesktopAuthResponse),
      Effect.catch((err) =>
        Effect.succeed(
          DesktopAuthAck.Failed({
            message: err instanceof Error ? err.message : String(err)
          })
        )
      )
    )
  )
}

export class DesktopSelectOrgCommand extends Command.Service<DesktopSelectOrgCommand>()(
  "openagents/DesktopSelectOrg",
  {
    args: {
      pending: Schema.String,
      organizationId: Schema.String
    },
    success: DesktopAuthAck,
    mode: "switch"
  }
) {
  static readonly layerWeb = this.toLayer(() => Effect.succeed(DesktopAuthAck.Cancelled()))
  static readonly layerDesktop = this.toLayer(({ pending, organizationId }) =>
    invokeDesktopRpcEffect<unknown>("account.selectOrg", { pending, organizationId }, 30_000).pipe(
      Effect.map(parseDesktopAuthResponse),
      Effect.catch((err) =>
        Effect.succeed(
          DesktopAuthAck.Failed({
            message: err instanceof Error ? err.message : String(err)
          })
        )
      )
    )
  )
}

export class DesktopAccountActionCommand extends Command.Service<DesktopAccountActionCommand>()(
  "openagents/DesktopAccountAction",
  {
    args: { action: DesktopAccountActionKind },
    success: DesktopCommandAck,
    mode: "switch"
  }
) {
  static readonly layerWeb = this.toLayer(() => Effect.succeed(DesktopCommandAck.Ok()))
  static readonly layerDesktop = this.toLayer(({ action }) =>
    runDesktopAck("account.action", { action })
  )
}

export const DesktopWindowActionKind = Schema.Literals([
  "start-drag",
  "double-click-titlebar",
  "check-updates"
])
export type DesktopWindowActionKind = typeof DesktopWindowActionKind.Type

export class DesktopWindowActionCommand extends Command.Service<DesktopWindowActionCommand>()(
  "openagents/DesktopWindowAction",
  {
    args: { action: DesktopWindowActionKind },
    success: DesktopCommandAck,
    mode: "switch"
  }
) {
  static readonly layerWeb = this.toLayer(() => Effect.succeed(DesktopCommandAck.Ok()))
  static readonly layerDesktop = this.toLayer(({ action }) =>
    runDesktopAck("window.action", { action })
  )
}

export const DesktopQueriesWeb = Layer.mergeAll(
  DesktopHostStateQuery.layerWeb
)

export const DesktopQueriesDesktop = Layer.mergeAll(
  DesktopHostStateQuery.layerDesktop
)

export const DesktopCommandsWeb = Layer.mergeAll(
  PickLocalFolderCommand.layerWeb,
  SetWorktreeModeCommand.layerWeb,
  DesktopOAuthLoginCommand.layerWeb,
  DesktopSelectOrgCommand.layerWeb,
  DesktopAccountActionCommand.layerWeb,
  DesktopWindowActionCommand.layerWeb
)

export const DesktopCommandsDesktop = Layer.mergeAll(
  PickLocalFolderCommand.layerDesktop,
  SetWorktreeModeCommand.layerDesktop,
  DesktopOAuthLoginCommand.layerDesktop,
  DesktopSelectOrgCommand.layerDesktop,
  DesktopAccountActionCommand.layerDesktop,
  DesktopWindowActionCommand.layerDesktop
)
