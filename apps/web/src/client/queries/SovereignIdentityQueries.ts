import { Command, UiSchema } from "effect/ui"
import { Effect, Layer, Schema } from "effect"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { NIP98_EVENT_KIND } from "@openagentsinc/shared/sovereign-identity.ts"
import { Nip98SignInWireSchema } from "../services/clientWireSchemas.ts"
import { decodeResponseJson, parseHttpErrorMessage } from "../services/fetchSchemaJson.ts"

export const NostrSignInAck = UiSchema.TaggedEnum({
  SignedIn: {
    npub: Schema.String,
    next: Schema.String
  },
  Failed: { message: Schema.String }
})
export type NostrSignInAck = typeof NostrSignInAck.Type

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

export const SovereignIdentityCommandsBrowser = Layer.mergeAll(
  SignInWithNostrCommand.layerBrowser
)
export const SovereignIdentityCommandsDesktop = Layer.mergeAll(
  SignInWithNostrCommand.layerDesktop
)
export const SovereignIdentityCommandsNoop = Layer.mergeAll(
  SignInWithNostrCommand.layerNoop
)
