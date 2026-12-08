import { Command, Component } from "effect/ui"
import { Effect, Layer, Option, Redacted, Schema } from "effect"
import {
  ApiHttpClient,
  defaultApiHttpBoundary
} from "@openagentsinc/shared/effect-http-client.ts"
import {
  DisconnectProviderAccountAck,
  ProviderAccountMutationAck,
  ProviderBackend,
  ProviderOAuthCallbackMode,
  ProviderOAuthKind,
  StartProviderOAuthAck
} from "@openagentsinc/shared/provider-accounts.ts"
import { ProviderAccountsTag } from "../queries/ProviderAccountQueries.ts"
import {
  ProviderAccountEnvelopeSchema,
  StartProviderOAuthWireSchema
} from "../services/clientWireSchemas.ts"
import { invokeDesktopRpc, isDesktopHost } from "../services/DesktopBridge.ts"
import { decodeResponseJson, parseHttpErrorMessage } from "../services/fetchSchemaJson.ts"
import { invokeMobileRpc, isMobileHost } from "../services/MobileBridge.ts"

class ProviderAccountHttpError extends Schema.TaggedError<ProviderAccountHttpError>()(
  "ProviderAccountHttpError",
  {
    message: Schema.String
  }
) {}

const toProviderHttpError = (err: unknown): ProviderAccountHttpError =>
  err instanceof ProviderAccountHttpError
    ? err
    : new ProviderAccountHttpError({
        message: err instanceof Error ? err.message : String(err)
      })

const execProviderHttpFetch = (
  url: string,
  init?: RequestInit & { readonly timeoutMs?: number | undefined }
): Effect.Effect<Response, ProviderAccountHttpError> =>
  Effect.gen(function*() {
    const clientOpt = yield* Effect.serviceOption(ApiHttpClient)
    if (Option.isSome(clientOpt)) {
      return yield* clientOpt.value
        .fetchCompat(url, init)
        .pipe(Effect.mapError((err) => new ProviderAccountHttpError({ message: err.message })))
    }
    return yield* Effect.tryPromise({
      try: () => defaultApiHttpBoundary.fetch(url, init),
      catch: toProviderHttpError
    })
  })

export class StartProviderOAuthCommand extends Command.Service<StartProviderOAuthCommand>()(
  "openagents/StartProviderOAuth",
  {
    args: {
      provider: ProviderOAuthKind,
      label: Schema.optional(Schema.String),
      teamId: Schema.optional(Schema.NullOr(Schema.String)),
      returnTo: Schema.optional(Schema.String),
      callbackMode: Schema.optional(ProviderOAuthCallbackMode)
    },
    success: StartProviderOAuthAck,
    mode: "switch"
  }
) {
  static readonly runHttp = ({
    callbackMode,
    label,
    provider,
    returnTo,
    teamId
  }: {
    readonly provider: ProviderOAuthKind
    readonly label?: string | undefined
    readonly teamId?: string | null | undefined
    readonly returnTo?: string | undefined
    readonly callbackMode?: ProviderOAuthCallbackMode | undefined
  }): Effect.Effect<StartProviderOAuthAck> =>
    Effect.gen(function*() {
      const res = yield* execProviderHttpFetch(
        `/api/provider-accounts/${encodeURIComponent(provider)}/oauth/start`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json"
          },
          credentials: "same-origin",
          body: JSON.stringify({
            ...(label ? { label } : {}),
            ...(teamId ? { teamId } : {}),
            ...(returnTo ? { returnTo } : {}),
            ...(callbackMode ? { callbackMode } : {})
          }),
          timeoutMs: 15_000
        }
      )
      if (!res.ok) {
        const message = yield* Effect.promise(() =>
          parseHttpErrorMessage(res, "Could not start login flow")
        )
        return StartProviderOAuthAck.Failed({ message })
      }
      const data = yield* Effect.tryPromise({
        try: () => decodeResponseJson(res, StartProviderOAuthWireSchema),
        catch: toProviderHttpError
      })
      return StartProviderOAuthAck.Started(data)
    }).pipe(
      Effect.catch((err) =>
        Effect.succeed(StartProviderOAuthAck.Failed({ message: err.message }))
      )
    )

  static readonly layerBrowser = this.toLayer((args) => StartProviderOAuthCommand.runHttp(args))
  static readonly layerDesktop = this.toLayer((args) => StartProviderOAuthCommand.runHttp(args))
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(StartProviderOAuthAck.Failed({ message: "Unavailable during SSR" }))
  )
}

export class CompleteProviderOAuthCommand extends Command.Service<CompleteProviderOAuthCommand>()(
  "openagents/CompleteProviderOAuth",
  {
    args: {
      provider: ProviderOAuthKind,
      flowId: Schema.String,
      callbackInput: Schema.Redacted(Schema.String)
    },
    success: ProviderAccountMutationAck,
    mode: "switch",
    invalidates: () => [ProviderAccountsTag]
  }
) {
  static readonly runHttp = ({
    callbackInput,
    flowId,
    provider
  }: {
    readonly provider: ProviderOAuthKind
    readonly flowId: string
    readonly callbackInput: Redacted.Redacted<string>
  }): Effect.Effect<ProviderAccountMutationAck> =>
    Effect.gen(function*() {
      // Unwrap Redacted ONLY at the HTTP boundary immediately prior to JSON body serialization.
      const rawCallback = Redacted.value(callbackInput).trim()
      const res = yield* execProviderHttpFetch(
        `/api/provider-accounts/${encodeURIComponent(provider)}/oauth/callback`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json"
          },
          credentials: "same-origin",
          body: JSON.stringify({
            flowId,
            callbackUrl: rawCallback
          }),
          timeoutMs: 15_000
        }
      )
      if (!res.ok) {
        const message = yield* Effect.promise(() =>
          parseHttpErrorMessage(res, "Could not complete login")
        )
        return ProviderAccountMutationAck.Failed({ message })
      }
      const { account } = yield* Effect.tryPromise({
        try: () => decodeResponseJson(res, ProviderAccountEnvelopeSchema),
        catch: toProviderHttpError
      })
      return ProviderAccountMutationAck.Saved({ account })
    }).pipe(
      Effect.catch((err) =>
        Effect.succeed(ProviderAccountMutationAck.Failed({ message: err.message }))
      )
    )

  static readonly layerBrowser = this.toLayer((args) => CompleteProviderOAuthCommand.runHttp(args))
  static readonly layerDesktop = this.toLayer((args) => CompleteProviderOAuthCommand.runHttp(args))
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(ProviderAccountMutationAck.Failed({ message: "Unavailable during SSR" }))
  )
}

export class SaveProviderCredentialCommand extends Command.Service<SaveProviderCredentialCommand>()(
  "openagents/SaveProviderCredential",
  {
    args: {
      provider: Schema.Literals(["anthropic", "openai", "google"]),
      authKind: Schema.Literals(["api_key", "setup_token", "vertex_adc"]),
      backend: Schema.optional(ProviderBackend),
      label: Schema.optional(Schema.String),
      teamId: Schema.optional(Schema.NullOr(Schema.String)),
      secret: Schema.Redacted(Schema.String),
      secondarySecret: Schema.optional(Schema.Redacted(Schema.String)),
      baseUrl: Schema.optional(Schema.String),
      organizationId: Schema.optional(Schema.String),
      awsRegion: Schema.optional(Schema.String),
      gcpProject: Schema.optional(Schema.String),
      gcpLocation: Schema.optional(Schema.String)
    },
    success: ProviderAccountMutationAck,
    mode: "switch",
    invalidates: () => [ProviderAccountsTag]
  }
) {
  static readonly runHttp = (args: {
    readonly provider: "anthropic" | "openai" | "google"
    readonly authKind: "api_key" | "setup_token" | "vertex_adc"
    readonly backend?: ProviderBackend | undefined
    readonly label?: string | undefined
    readonly teamId?: string | null | undefined
    readonly secret: Redacted.Redacted<string>
    readonly secondarySecret?: Redacted.Redacted<string> | undefined
    readonly baseUrl?: string | undefined
    readonly organizationId?: string | undefined
    readonly awsRegion?: string | undefined
    readonly gcpProject?: string | undefined
    readonly gcpLocation?: string | undefined
  }): Effect.Effect<ProviderAccountMutationAck> =>
    Effect.gen(function*() {
      // Unwrap Redacted secrets ONLY at the HTTP boundary immediately prior to serialization.
      const primary = Redacted.value(args.secret).trim()
      const secondary = args.secondarySecret ? Redacted.value(args.secondarySecret).trim() : ""

      const payload: Record<string, unknown> = {
        provider: args.provider,
        authKind: args.authKind,
        ...(args.backend ? { backend: args.backend } : {}),
        ...(args.label?.trim() ? { label: args.label.trim() } : {}),
        ...(args.teamId?.trim() ? { teamId: args.teamId.trim() } : {}),
        ...(args.baseUrl?.trim() ? { baseUrl: args.baseUrl.trim() } : {}),
        ...(args.organizationId?.trim() ? { organizationId: args.organizationId.trim() } : {})
      }

      if (args.authKind === "setup_token") {
        payload["setupToken"] = primary
      } else if (args.backend === "bedrock") {
        payload["awsRegion"] = (args.awsRegion ?? "").trim()
        if (secondary.length > 0) {
          payload["awsAccessKeyId"] = primary
          payload["awsSecretAccessKey"] = secondary
        } else {
          payload["bedrockApiKey"] = primary
        }
      } else if (args.authKind === "vertex_adc" || args.backend === "vertex") {
        payload["gcpProject"] = (args.gcpProject ?? "").trim()
        payload["gcpLocation"] = (args.gcpLocation ?? "us-central1").trim() || "us-central1"
        if (primary.startsWith("{")) {
          payload["serviceAccountJson"] = primary
        } else {
          payload["vertexAccessToken"] = primary
        }
      } else {
        payload["apiKey"] = primary
      }

      const res = yield* execProviderHttpFetch("/api/provider-accounts/api-key", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json"
        },
        credentials: "same-origin",
        body: JSON.stringify(payload),
        timeoutMs: 15_000
      })
      if (!res.ok) {
        const message = yield* Effect.promise(() =>
          parseHttpErrorMessage(res, "Could not save provider credentials")
        )
        return ProviderAccountMutationAck.Failed({ message })
      }
      const { account } = yield* Effect.tryPromise({
        try: () => decodeResponseJson(res, ProviderAccountEnvelopeSchema),
        catch: toProviderHttpError
      })
      return ProviderAccountMutationAck.Saved({ account })
    }).pipe(
      Effect.catch((err) =>
        Effect.succeed(ProviderAccountMutationAck.Failed({ message: err.message }))
      )
    )

  static readonly layerBrowser = this.toLayer((args) => SaveProviderCredentialCommand.runHttp(args))
  static readonly layerDesktop = this.toLayer((args) => SaveProviderCredentialCommand.runHttp(args))
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(ProviderAccountMutationAck.Failed({ message: "Unavailable during SSR" }))
  )
}

export class DisconnectProviderAccountCommand extends Command.Service<DisconnectProviderAccountCommand>()(
  "openagents/DisconnectProviderAccount",
  {
    args: { providerAccountId: Schema.String },
    success: DisconnectProviderAccountAck,
    mode: "switch",
    invalidates: () => [ProviderAccountsTag]
  }
) {
  static readonly runHttp = ({
    providerAccountId
  }: {
    readonly providerAccountId: string
  }): Effect.Effect<DisconnectProviderAccountAck> =>
    Effect.gen(function*() {
      const res = yield* execProviderHttpFetch(
        `/api/provider-accounts/${encodeURIComponent(providerAccountId)}`,
        {
          method: "DELETE",
          headers: { accept: "application/json" },
          credentials: "same-origin",
          timeoutMs: 15_000
        }
      )
      if (!res.ok) {
        const message = yield* Effect.promise(() =>
          parseHttpErrorMessage(res, "Could not disconnect provider account")
        )
        return DisconnectProviderAccountAck.Failed({ message })
      }
      return DisconnectProviderAccountAck.Disconnected({ providerAccountId })
    }).pipe(
      Effect.catch((err) =>
        Effect.succeed(DisconnectProviderAccountAck.Failed({ message: err.message }))
      )
    )

  static readonly layerBrowser = this.toLayer((args) =>
    DisconnectProviderAccountCommand.runHttp(args)
  )
  static readonly layerDesktop = this.toLayer((args) =>
    DisconnectProviderAccountCommand.runHttp(args)
  )
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(DisconnectProviderAccountAck.Failed({ message: "Unavailable during SSR" }))
  )
}

export class RefreshProviderAccountCommand extends Command.Service<RefreshProviderAccountCommand>()(
  "openagents/RefreshProviderAccount",
  {
    args: {
      providerAccountId: Schema.String,
      force: Schema.optional(Schema.Boolean)
    },
    success: ProviderAccountMutationAck,
    mode: "switch",
    invalidates: () => [ProviderAccountsTag]
  }
) {
  static readonly runHttp = ({
    force,
    providerAccountId
  }: {
    readonly providerAccountId: string
    readonly force?: boolean | undefined
  }): Effect.Effect<ProviderAccountMutationAck> =>
    Effect.gen(function*() {
      const res = yield* execProviderHttpFetch(
        `/api/provider-accounts/${encodeURIComponent(providerAccountId)}/refresh`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json"
          },
          credentials: "same-origin",
          body: JSON.stringify({ force: force ?? true }),
          timeoutMs: 15_000
        }
      )
      if (!res.ok) {
        const message = yield* Effect.promise(() =>
          parseHttpErrorMessage(res, "Could not refresh provider account")
        )
        return ProviderAccountMutationAck.Failed({ message })
      }
      const { account } = yield* Effect.tryPromise({
        try: () => decodeResponseJson(res, ProviderAccountEnvelopeSchema),
        catch: toProviderHttpError
      })
      return ProviderAccountMutationAck.Saved({ account })
    }).pipe(
      Effect.catch((err) =>
        Effect.succeed(ProviderAccountMutationAck.Failed({ message: err.message }))
      )
    )

  static readonly layerBrowser = this.toLayer((args) => RefreshProviderAccountCommand.runHttp(args))
  static readonly layerDesktop = this.toLayer((args) => RefreshProviderAccountCommand.runHttp(args))
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(ProviderAccountMutationAck.Failed({ message: "Unavailable during SSR" }))
  )
}

/**
 * Silent command opening an external OAuth authorization URL appropriately across
 * Mobile (`mobile.openExternal`), Desktop (`shell.openExternal` w/ `window.open` fallback),
 * and Web (`window.open(..., "_blank", "noopener,noreferrer")`).
 */
export const OpenProviderAuthUrlCommand = Command.make(
  "openagents/OpenProviderAuthUrl",
  { args: { url: Schema.String }, mode: "switch" },
  ({ url }) =>
    Effect.sync(() => {
      const clean = url.trim()
      if (!/^https?:\/\//i.test(clean)) return
      if (isMobileHost()) {
        void invokeMobileRpc("mobile.openExternal", { url: clean }).catch(() => undefined)
        return
      }
      if (isDesktopHost()) {
        void invokeDesktopRpc("shell.openExternal", { url: clean }).catch(() => {
          if (typeof window !== "undefined") {
            window.open(clean, "_blank", "noopener,noreferrer")
          }
        })
        return
      }
      if (typeof window !== "undefined") {
        window.open(clean, "_blank", "noopener,noreferrer")
      }
    }).pipe(Effect.as(Component.noop))
)

export const ProviderAccountCommandsBrowser = Layer.mergeAll(
  StartProviderOAuthCommand.layerBrowser,
  CompleteProviderOAuthCommand.layerBrowser,
  SaveProviderCredentialCommand.layerBrowser,
  DisconnectProviderAccountCommand.layerBrowser,
  RefreshProviderAccountCommand.layerBrowser
)

export const ProviderAccountCommandsDesktop = Layer.mergeAll(
  StartProviderOAuthCommand.layerDesktop,
  CompleteProviderOAuthCommand.layerDesktop,
  SaveProviderCredentialCommand.layerDesktop,
  DisconnectProviderAccountCommand.layerDesktop,
  RefreshProviderAccountCommand.layerDesktop
)

export const ProviderAccountCommandsNoop = Layer.mergeAll(
  StartProviderOAuthCommand.layerNoop,
  CompleteProviderOAuthCommand.layerNoop,
  SaveProviderCredentialCommand.layerNoop,
  DisconnectProviderAccountCommand.layerNoop,
  RefreshProviderAccountCommand.layerNoop
)
