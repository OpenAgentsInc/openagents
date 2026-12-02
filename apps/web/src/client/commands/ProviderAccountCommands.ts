import { Command, Component } from "effect/ui"
import { Effect, Layer, Redacted, Schema } from "effect"
import {
  DisconnectProviderAccountAck,
  ProviderAccountMutationAck,
  ProviderAccountPublic,
  ProviderBackend,
  ProviderOAuthCallbackMode,
  ProviderOAuthKind,
  StartProviderOAuthAck
} from "@openagentsinc/shared/provider-accounts.ts"
import { ProviderAccountsTag } from "../queries/ProviderAccountQueries.ts"
import { invokeDesktopRpc, isDesktopHost } from "../services/DesktopBridge.ts"
import { invokeMobileRpc, isMobileHost } from "../services/MobileBridge.ts"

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

const decodeAccountOrThrow = (raw: unknown): ProviderAccountPublic => {
  const decoded = Schema.decodeUnknownSync(ProviderAccountPublic)(raw)
  return decoded
}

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
    Effect.tryPromise({
      try: async () => {
        const res = await fetch(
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
            })
          }
        )
        if (!res.ok) {
          return StartProviderOAuthAck.Failed({
            message: await parseErrorMessage(res, "Could not start sign-in flow")
          })
        }
        const data = (await res.json()) as {
          readonly flowId: string
          readonly provider: ProviderOAuthKind
          readonly authorizeUrl: string
          readonly redirectUri: string
          readonly callbackMode: ProviderOAuthCallbackMode
          readonly expiresAtMs: number
        }
        return StartProviderOAuthAck.Started({
          flowId: data.flowId,
          provider: data.provider,
          authorizeUrl: data.authorizeUrl,
          redirectUri: data.redirectUri,
          callbackMode: data.callbackMode,
          expiresAtMs: data.expiresAtMs
        })
      },
      catch: (err) =>
        StartProviderOAuthAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
    }).pipe(Effect.catch((ack) => Effect.succeed(ack)))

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
    Effect.tryPromise({
      try: async () => {
        // Unwrap Redacted ONLY at the HTTP boundary immediately prior to JSON body serialization.
        const rawCallback = Redacted.value(callbackInput).trim()
        const res = await fetch(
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
            })
          }
        )
        if (!res.ok) {
          return ProviderAccountMutationAck.Failed({
            message: await parseErrorMessage(res, "Could not complete sign-in")
          })
        }
        const data = (await res.json()) as { readonly account?: unknown }
        return ProviderAccountMutationAck.Saved({
          account: decodeAccountOrThrow(data.account)
        })
      },
      catch: (err) =>
        ProviderAccountMutationAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
    }).pipe(Effect.catch((ack) => Effect.succeed(ack)))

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
    Effect.tryPromise({
      try: async () => {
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

        const res = await fetch("/api/provider-accounts/api-key", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json"
          },
          credentials: "same-origin",
          body: JSON.stringify(payload)
        })
        if (!res.ok) {
          return ProviderAccountMutationAck.Failed({
            message: await parseErrorMessage(res, "Could not save provider credentials")
          })
        }
        const data = (await res.json()) as { readonly account?: unknown }
        return ProviderAccountMutationAck.Saved({
          account: decodeAccountOrThrow(data.account)
        })
      },
      catch: (err) =>
        ProviderAccountMutationAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
    }).pipe(Effect.catch((ack) => Effect.succeed(ack)))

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
    Effect.tryPromise({
      try: async () => {
        const res = await fetch(
          `/api/provider-accounts/${encodeURIComponent(providerAccountId)}`,
          {
            method: "DELETE",
            headers: { accept: "application/json" },
            credentials: "same-origin"
          }
        )
        if (!res.ok) {
          return DisconnectProviderAccountAck.Failed({
            message: await parseErrorMessage(res, "Could not disconnect provider account")
          })
        }
        return DisconnectProviderAccountAck.Disconnected({ providerAccountId })
      },
      catch: (err) =>
        DisconnectProviderAccountAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
    }).pipe(Effect.catch((ack) => Effect.succeed(ack)))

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
    Effect.tryPromise({
      try: async () => {
        const res = await fetch(
          `/api/provider-accounts/${encodeURIComponent(providerAccountId)}/refresh`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json"
            },
            credentials: "same-origin",
            body: JSON.stringify({ force: force ?? true })
          }
        )
        if (!res.ok) {
          return ProviderAccountMutationAck.Failed({
            message: await parseErrorMessage(res, "Could not refresh provider account")
          })
        }
        const data = (await res.json()) as { readonly account?: unknown }
        return ProviderAccountMutationAck.Saved({
          account: decodeAccountOrThrow(data.account)
        })
      },
      catch: (err) =>
        ProviderAccountMutationAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
    }).pipe(Effect.catch((ack) => Effect.succeed(ack)))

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
