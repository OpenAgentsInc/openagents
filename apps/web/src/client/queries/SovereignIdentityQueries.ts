import { Command, Query, UiSchema } from "effect/ui"
import { Effect, Layer, Schema } from "effect"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import {
  EMPTY_SOVEREIGN_IDENTITY_STATUS,
  NIP98_EVENT_KIND,
  SovereignIdentityStatus,
  type SovereignIdentityStatus as SovereignIdentityStatusType
} from "@openagentsinc/shared/sovereign-identity.ts"
import {
  AtifExportEnvelopeSchema,
  Nip98SignInWireSchema,
  NipAgentExportEnvelopeSchema,
  UpdateDataRightsWireSchema
} from "../services/clientWireSchemas.ts"
import {
  decodeResponseJson,
  fetchSchemaJson,
  parseHttpErrorMessage
} from "../services/fetchSchemaJson.ts"

export const SovereignIdentityTag = Query.Tag("openagents/SovereignIdentity")

export const SovereignIdentityQueryError = Schema.TaggedStruct("SovereignIdentityQueryError", {
  message: Schema.String
})
export type SovereignIdentityQueryError = typeof SovereignIdentityQueryError.Type

export const UpdateDataRightsAck = UiSchema.TaggedEnum({
  Updated: {
    ownerEncryptedDefault: Schema.Boolean,
    allowRedactedEvalSharing: Schema.Boolean
  },
  Failed: { message: Schema.String }
})
export type UpdateDataRightsAck = typeof UpdateDataRightsAck.Type

export const ExportSovereignBundleAck = UiSchema.TaggedEnum({
  Exported: {
    atifDigest: Schema.String,
    agentDigest: Schema.String,
    traceCount: Schema.Number
  },
  Failed: { message: Schema.String }
})
export type ExportSovereignBundleAck = typeof ExportSovereignBundleAck.Type

export const NostrSignInAck = UiSchema.TaggedEnum({
  SignedIn: {
    npub: Schema.String,
    next: Schema.String
  },
  Failed: { message: Schema.String }
})
export type NostrSignInAck = typeof NostrSignInAck.Type

const toQueryError = (err: unknown): SovereignIdentityQueryError => ({
  _tag: "SovereignIdentityQueryError",
  message: err instanceof Error ? err.message : String(err)
})

export const fetchSovereignIdentityRest = (): Effect.Effect<
  SovereignIdentityStatusType,
  SovereignIdentityQueryError
> =>
  Effect.tryPromise({
    try: () =>
      fetchSchemaJson("/api/identity/sovereign", SovereignIdentityStatus, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        errorFallback: "Failed to load sovereign identity status"
      }),
    catch: toQueryError
  })

export class SovereignIdentityQuery extends Query.Service<SovereignIdentityQuery>()(
  "openagents/SovereignIdentityQuery",
  {
    args: {
      refresh: Schema.Number
    },
    success: SovereignIdentityStatus,
    error: SovereignIdentityQueryError,
    tags: [SovereignIdentityTag],
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(() => fetchSovereignIdentityRest())

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({
      ...EMPTY_SOVEREIGN_IDENTITY_STATUS,
      dataRights: { ...EMPTY_SOVEREIGN_IDENTITY_STATUS.dataRights },
      exportSummary: { ...EMPTY_SOVEREIGN_IDENTITY_STATUS.exportSummary }
    })
  )
}

export class UpdateDataRightsCommand extends Command.Service<UpdateDataRightsCommand>()(
  "openagents/UpdateDataRights",
  {
    args: {
      ownerEncryptedDefault: Schema.optional(Schema.Boolean),
      allowRedactedEvalSharing: Schema.optional(Schema.Boolean)
    },
    success: UpdateDataRightsAck,
    mode: "switch",
    invalidates: () => [SovereignIdentityTag]
  }
) {
  static readonly runHttp = (args: {
    readonly ownerEncryptedDefault?: boolean | undefined
    readonly allowRedactedEvalSharing?: boolean | undefined
  }): Effect.Effect<UpdateDataRightsAck> =>
    Effect.tryPromise({
      try: async (): Promise<UpdateDataRightsAck> => {
        const res = await defaultApiHttpBoundary.fetch("/api/identity/data-rights", {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            accept: "application/json"
          },
          credentials: "same-origin",
          body: JSON.stringify({
            ...(args.ownerEncryptedDefault !== undefined
              ? { ownerEncryptedDefault: args.ownerEncryptedDefault }
              : {}),
            ...(args.allowRedactedEvalSharing !== undefined
              ? { allowRedactedEvalSharing: args.allowRedactedEvalSharing }
              : {})
          }),
          timeoutMs: 15_000
        })
        if (!res.ok) {
          return UpdateDataRightsAck.Failed({
            message: await parseHttpErrorMessage(res, "Could not update data-rights preferences")
          })
        }
        const json = await decodeResponseJson(res, UpdateDataRightsWireSchema)
        return UpdateDataRightsAck.Updated({
          ownerEncryptedDefault:
            json.dataRights?.ownerEncryptedDefault ?? args.ownerEncryptedDefault ?? true,
          allowRedactedEvalSharing:
            json.dataRights?.allowRedactedEvalSharing ?? args.allowRedactedEvalSharing ?? false
        })
      },
      catch: (err) =>
        UpdateDataRightsAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
    }).pipe(Effect.catch((ack) => Effect.succeed(ack)))

  static readonly layerBrowser = this.toLayer((args) => UpdateDataRightsCommand.runHttp(args))
  static readonly layerDesktop = this.toLayer((args) => UpdateDataRightsCommand.runHttp(args))
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(UpdateDataRightsAck.Failed({ message: "Unavailable during SSR" }))
  )
}

const triggerBrowserJsonDownload = (filename: string, payload: unknown): void => {
  if (
    typeof document === "undefined" ||
    typeof Blob === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return
  }
  try {
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json;charset=utf-8"
    })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = filename
    link.style.display = "none"
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  } catch {
    // non-fatal in headless environments
  }
}

export class ExportSovereignBundleCommand extends Command.Service<ExportSovereignBundleCommand>()(
  "openagents/ExportSovereignBundle",
  {
    args: {
      passphrase: Schema.optional(Schema.String)
    },
    success: ExportSovereignBundleAck,
    mode: "switch",
    invalidates: () => [SovereignIdentityTag]
  }
) {
  static readonly runHttp = (args: {
    readonly passphrase?: string | undefined
  }): Effect.Effect<ExportSovereignBundleAck> =>
    Effect.tryPromise({
      try: async (): Promise<ExportSovereignBundleAck> => {
        const [atifRes, agentRes] = await Promise.all([
          defaultApiHttpBoundary.fetch("/api/identity/atif/export", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json"
            },
            credentials: "same-origin",
            body: JSON.stringify({
              mode: "encrypted",
              ...(args.passphrase ? { passphrase: args.passphrase } : {})
            }),
            timeoutMs: 30_000
          }),
          defaultApiHttpBoundary.fetch("/api/identity/nip-agent/export", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json"
            },
            credentials: "same-origin",
            body: JSON.stringify({}),
            timeoutMs: 30_000
          })
        ])
        if (!atifRes.ok) {
          return ExportSovereignBundleAck.Failed({
            message: await parseHttpErrorMessage(
              atifRes,
              "Could not export encrypted NIP-ATIF bundle"
            )
          })
        }
        if (!agentRes.ok) {
          return ExportSovereignBundleAck.Failed({
            message: await parseHttpErrorMessage(agentRes, "Could not export NIP-AGENT definition")
          })
        }
        const atifRaw: unknown = await atifRes.json()
        const agentRaw: unknown = await agentRes.json()
        const atifJson = Schema.decodeUnknownSync(AtifExportEnvelopeSchema)(atifRaw)
        const agentJson = Schema.decodeUnknownSync(NipAgentExportEnvelopeSchema)(agentRaw)
        const atifRecord =
          typeof atifRaw === "object" && atifRaw !== null && "bundle" in atifRaw
            ? (atifRaw as { readonly bundle?: unknown }).bundle ?? null
            : null
        const agentRecord =
          typeof agentRaw === "object" && agentRaw !== null && "definition" in agentRaw
            ? (agentRaw as { readonly definition?: unknown }).definition ?? null
            : null
        const atifDigest = atifJson.bundle?.canonicalDigestSha256 ?? ""
        const agentDigest = agentJson.definition?.digestSha256 ?? ""
        const traceCount = atifJson.bundle?.traceCount ?? 0

        triggerBrowserJsonDownload(`openagents-sovereign-bundle-${Date.now()}.json`, {
          format: "openagents.sovereign-export.v1",
          nipAtif: atifRecord,
          nipAgent: agentRecord
        })

        return ExportSovereignBundleAck.Exported({
          atifDigest,
          agentDigest,
          traceCount
        })
      },
      catch: (err) =>
        ExportSovereignBundleAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
    }).pipe(Effect.catch((ack) => Effect.succeed(ack)))

  static readonly layerBrowser = this.toLayer((args) => ExportSovereignBundleCommand.runHttp(args))
  static readonly layerDesktop = this.toLayer((args) => ExportSovereignBundleCommand.runHttp(args))
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(ExportSovereignBundleAck.Failed({ message: "Unavailable during SSR" }))
  )
}

interface Nip07Window {
  readonly nostr?: {
    readonly signEvent?: (event: {
      readonly kind: number
      readonly created_at: number
      readonly tags: ReadonlyArray<ReadonlyArray<string>>
      readonly content: string
    }) => Promise<unknown>
  }
}

export class SignInWithNostrCommand extends Command.Service<SignInWithNostrCommand>()(
  "openagents/SignInWithNostr",
  {
    args: {
      next: Schema.String
    },
    success: NostrSignInAck,
    mode: "switch"
  }
) {
  static readonly runBrowser = ({ next }: { readonly next: string }): Effect.Effect<NostrSignInAck> =>
    Effect.tryPromise({
      try: async (): Promise<NostrSignInAck> => {
        if (typeof window === "undefined") {
          return NostrSignInAck.Failed({
            message: "Nostr login is only available in an interactive browser."
          })
        }
        const nostrExt = (window as unknown as Nip07Window).nostr
        if (!nostrExt || typeof nostrExt.signEvent !== "function") {
          return NostrSignInAck.Failed({
            message:
              "No NIP-07 Nostr signer extension detected. Install a Nostr signer (e.g. Alby or nos2x) or continue with Google, Apple, or Email."
          })
        }
        const targetUrl = `${window.location.origin}/api/auth/nostr/nip98`
        const signedEvent = await nostrExt.signEvent({
          kind: NIP98_EVENT_KIND,
          created_at: Math.floor(Date.now() / 1000),
          tags: [
            ["u", targetUrl],
            ["method", "POST"]
          ],
          content: ""
        })
        const res = await defaultApiHttpBoundary.fetch("/api/auth/nostr/nip98", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json"
          },
          credentials: "same-origin",
          body: JSON.stringify({ event: signedEvent, mode: "signin" }),
          timeoutMs: 15_000
        })
        if (!res.ok) {
          return NostrSignInAck.Failed({
            message: await parseHttpErrorMessage(res, "Nostr NIP-98 verification failed")
          })
        }
        const json = await decodeResponseJson(res, Nip98SignInWireSchema)
        return NostrSignInAck.SignedIn({
          npub: typeof json.npub === "string" ? json.npub : "",
          next: next || "/chat"
        })
      },
      catch: (err) =>
        NostrSignInAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
    }).pipe(Effect.catch((ack) => Effect.succeed(ack)))

  static readonly layerBrowser = this.toLayer((args) => SignInWithNostrCommand.runBrowser(args))
  static readonly layerDesktop = this.toLayer((args) => SignInWithNostrCommand.runBrowser(args))
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(NostrSignInAck.Failed({ message: "Unavailable during SSR" }))
  )
}

export const SovereignIdentityQueriesBrowser = Layer.mergeAll(SovereignIdentityQuery.layerBrowser)
export const SovereignIdentityQueriesSsr = Layer.mergeAll(SovereignIdentityQuery.layerSsr)

export const SovereignIdentityCommandsBrowser = Layer.mergeAll(
  UpdateDataRightsCommand.layerBrowser,
  ExportSovereignBundleCommand.layerBrowser,
  SignInWithNostrCommand.layerBrowser
)
export const SovereignIdentityCommandsDesktop = Layer.mergeAll(
  UpdateDataRightsCommand.layerDesktop,
  ExportSovereignBundleCommand.layerDesktop,
  SignInWithNostrCommand.layerDesktop
)
export const SovereignIdentityCommandsNoop = Layer.mergeAll(
  UpdateDataRightsCommand.layerNoop,
  ExportSovereignBundleCommand.layerNoop,
  SignInWithNostrCommand.layerNoop
)
