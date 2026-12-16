/**
 * SIMPLEDEC14LAUNCH — Live Single-Page v1 API Launch Console (`/` & `/console`).
 *
 * Thin Effect UI state/command controller delegating 100% of Darklit v2 view
 * rendering to `SimpleDec14LaunchMockup` from `@openagentsinc/ui`.
 */
import { Effect, Schedule, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import {
  CreateMeshApiKeyResponseSchema,
  DEFAULT_MESH_API_KEY_SCOPES,
  MeshApiKeyListResponseSchema,
  MeshApiKeySummarySchema
} from "@openagentsinc/shared/mesh.ts"
import { formatCompactTps, StatusSnapshotSchema } from "@openagentsinc/shared/status.ts"
import { formatCompactTokens, resolveActiveUsageTimeZone } from "@openagentsinc/shared/usage.ts"
import {
  SimpleDec14LaunchMockup,
  simpleDec14Languages,
  simpleDec14Models,
  simpleDec14TopUpPresets,
  type SimpleDec14Stage,
  type SimpleDec14TopUpPreset
} from "@openagentsinc/ui"
import {
  streamLivePlaygroundCompletion,
  type PlaygroundChatMessage
} from "../lib/playgroundStream.ts"
import {
  CommandAck,
  LogoutCommand,
  MagicVerifyAck,
  NavigateLocationCommand,
  StartMagicAuthCommand,
  VerifyMagicAuthCommand
} from "../commands/SessionCommands.ts"
import { AuthStatusQuery, NetworkUsageQuery } from "../queries/WorkspaceQueries.ts"

const LanguageSchema = Schema.Literals(simpleDec14Languages)
const CloudModelIdSchema = Schema.Literals(simpleDec14Models)
const TopUpPresetSchema = Schema.Literals(simpleDec14TopUpPresets)

const OAUTH_HREFS = {
  google: "/api/auth/workos/oauth/start?provider=GoogleOAuth&next=%2F",
  apple: "/api/auth/workos/oauth/start?provider=AppleOAuth&next=%2F",
  github: "/api/auth/github/connect?return_to=%2F"
} as const

const LiveConsoleSnapshot = Schema.Struct({
  balanceUsdMicros: Schema.Number,
  keys: Schema.Array(MeshApiKeySummarySchema)
})

const LiveTelemetrySchema = Schema.Struct({
  totalTps: Schema.Number,
  devicesOnline: Schema.Number,
  devicesTotal: Schema.Number,
  postureHeadline: Schema.String,
  ok: Schema.Boolean
})

const SimpleDec14ChatTurnSchema = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  content: Schema.String,
  reasoning: Schema.String,
  model: Schema.NullOr(Schema.String),
  ttftMs: Schema.NullOr(Schema.Number),
  tokensPerSec: Schema.NullOr(Schema.Number),
  streaming: Schema.Boolean
})

const ChatStreamEventSchema = UiSchema.TaggedEnum({
  Delta: {
    content: Schema.NullOr(Schema.String),
    reasoning: Schema.NullOr(Schema.String),
    ttftMs: Schema.NullOr(Schema.Number),
    tokensPerSec: Schema.NullOr(Schema.Number)
  },
  Done: {
    ttftMs: Schema.NullOr(Schema.Number),
    tokensPerSec: Schema.NullOr(Schema.Number)
  },
  Failed: {
    status: Schema.NullOr(Schema.Number),
    message: Schema.String
  }
})

const CreateKeyAck = UiSchema.TaggedEnum({
  Created: { key: MeshApiKeySummarySchema, secret: Schema.String },
  Failed: { message: Schema.String }
})

const RevokeKeyAck = UiSchema.TaggedEnum({
  Revoked: { keyId: Schema.String },
  Failed: { message: Schema.String }
})

const CheckoutAck = UiSchema.TaggedEnum({
  Redirecting: { url: Schema.String },
  Failed: { message: Schema.String }
})

const ERR_GENERIC = "Request failed"
const ERR_AUTH = "Login failed"

const readErrorField = (body: unknown, fallback = ERR_GENERIC): string => {
  if (typeof body === "object" && body !== null) {
    const err = (body as Record<string, unknown>)["error"]
    if (typeof err === "string" && err.trim().length > 0) return err.trim()
  }
  return fallback
}

const CreateSimpleApiKeyCommand = Command.make(
  "openagents/SimpleDec14CreateApiKey",
  { args: { label: Schema.String }, mode: "switch" },
  ({ label }) =>
    Effect.tryPromise({
      try: async () => {
        const res = await fetch("/api/mesh/api-keys", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            label: label.trim() || "Production",
            minTier: "auto",
            scopes: [...DEFAULT_MESH_API_KEY_SCOPES]
          })
        })
        const body: unknown = await res.json().catch(() => null)
        if (!res.ok) {
          return CreateKeyAck.Failed({ message: readErrorField(body) })
        }
        const decoded = Schema.decodeUnknownOption(CreateMeshApiKeyResponseSchema)(body)
        if (decoded._tag === "None") {
          return CreateKeyAck.Failed({ message: ERR_GENERIC })
        }
        return CreateKeyAck.Created({ key: decoded.value.key, secret: decoded.value.secret })
      },
      catch: () => CreateKeyAck.Failed({ message: ERR_GENERIC })
    }).pipe(Effect.catch((e) => Effect.succeed(e)))
)

const RevokeSimpleApiKeyCommand = Command.make(
  "openagents/SimpleDec14RevokeApiKey",
  { args: { keyId: Schema.String }, mode: "switch" },
  ({ keyId }) =>
    Effect.tryPromise({
      try: async () => {
        const res = await fetch(`/api/mesh/api-keys/${encodeURIComponent(keyId)}`, {
          method: "DELETE",
          credentials: "same-origin",
          headers: { accept: "application/json" }
        })
        if (!res.ok) {
          const body: unknown = await res.json().catch(() => null)
          return RevokeKeyAck.Failed({ message: readErrorField(body) })
        }
        return RevokeKeyAck.Revoked({ keyId })
      },
      catch: () => RevokeKeyAck.Failed({ message: ERR_GENERIC })
    }).pipe(Effect.catch((e) => Effect.succeed(e)))
)

const StartStripeTopUpCommand = Command.make(
  "openagents/SimpleDec14StripeTopUp",
  { args: { amountUsd: Schema.Number }, mode: "switch" },
  ({ amountUsd }) =>
    Effect.tryPromise({
      try: async () => {
        const origin = typeof window !== "undefined" ? window.location.origin : "https://openagents.com"
        const res = await fetch("/api/credits/checkout", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            amountUsd: Math.trunc(amountUsd),
            successUrl: `${origin}/?topup=success`,
            cancelUrl: `${origin}/?topup=cancelled`
          })
        })
        const body: unknown = await res.json().catch(() => null)
        if (!res.ok || typeof body !== "object" || body === null) {
          return CheckoutAck.Failed({ message: readErrorField(body) })
        }
        const url = (body as Record<string, unknown>)["url"]
        if (typeof url !== "string" || url.length === 0) {
          return CheckoutAck.Failed({ message: ERR_GENERIC })
        }
        if (typeof window !== "undefined") {
          window.location.assign(url)
        }
        return CheckoutAck.Redirecting({ url })
      },
      catch: () => CheckoutAck.Failed({ message: ERR_GENERIC })
    }).pipe(Effect.catch((e) => Effect.succeed(e)))
)

const isValidEmail = (raw: string): boolean => {
  const em = raw.trim()
  if (em.length < 5 || em.length > 250) return false
  const at = em.indexOf("@")
  if (at <= 0 || em.indexOf("@", at + 1) !== -1) return false
  const dot = em.lastIndexOf(".")
  if (dot <= at + 1 || dot >= em.length - 1) return false
  return !/[\s"\\]/.test(em)
}

export const SimpleDec14ConsolePageProps = Schema.Struct({
  initialSignedIn: Schema.optional(Schema.Boolean),
  initialNeedsThirdPartyLink: Schema.optional(Schema.Boolean)
})
export type SimpleDec14ConsolePageProps = typeof SimpleDec14ConsolePageProps.Type

const SimpleDec14ConsoleModel = Schema.Struct({
  authRefresh: Schema.Number,
  dataRefresh: Schema.Number,
  loggedOutLocally: Schema.Boolean,
  emailStep: Schema.Literals(["email", "code"]),
  emailDraft: Schema.String,
  sentEmail: Schema.String,
  codeDraft: Schema.String,
  authBusy: Schema.Boolean,
  alreadyClaimedFromUrl: Schema.Boolean,
  balanceUsdMicros: Schema.Number,
  keys: Schema.Array(MeshApiKeySummarySchema),
  creatingKey: Schema.Boolean,
  newKeyName: Schema.String,
  keyBusy: Schema.Boolean,
  revokingKeyId: Schema.NullOr(Schema.String),
  mintedSecret: Schema.NullOr(Schema.Struct({ label: Schema.String, secret: Schema.String })),
  addFundsOpen: Schema.Boolean,
  selectedTopUpUsd: TopUpPresetSchema,
  customTopUpDraft: Schema.String,
  checkoutBusy: Schema.Boolean,
  language: LanguageSchema,
  selectedModel: CloudModelIdSchema,
  modelsAdvancedOpen: Schema.Boolean,
  telemetry: Schema.NullOr(LiveTelemetrySchema),
  chatMessages: Schema.Array(SimpleDec14ChatTurnSchema),
  chatDraft: Schema.String,
  chatStreaming: Schema.Boolean,
  chatRunId: Schema.Number,
  chatActiveAssistantId: Schema.NullOr(Schema.String),
  chatError: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})

const SimpleDec14ConsoleMessage = UiSchema.TaggedEnum({
  Noop: {},
  ReadUrlState: {
    alreadyClaimed: Schema.Boolean,
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
    model: Schema.NullOr(CloudModelIdSchema)
  },
  LoadedConsoleData: { snapshot: LiveConsoleSnapshot },
  LoadedTelemetry: { telemetry: LiveTelemetrySchema },
  ChangedEmail: { value: Schema.String },
  ChangedCode: { value: Schema.String },
  SubmittedEmail: {},
  SettledStartMagic: { result: CommandAck },
  SubmittedCode: {},
  SettledVerifyMagic: { result: MagicVerifyAck },
  ClickedChangeEmail: {},
  ClickedLogout: {},
  SettledLogout: { result: CommandAck },
  SelectedLanguage: { language: LanguageSchema },
  SelectedModel: { model: CloudModelIdSchema },
  ToggledAddFunds: { open: Schema.Boolean },
  SelectedTopUpUsd: { amount: TopUpPresetSchema },
  ChangedCustomTopUp: { value: Schema.String },
  SubmittedTopUp: { amount: Schema.Number },
  SettledTopUp: { result: CheckoutAck },
  ToggledCreateKey: { open: Schema.Boolean },
  ChangedNewKeyName: { value: Schema.String },
  SubmittedCreateKey: {},
  SettledCreateKey: { result: CreateKeyAck },
  DismissedMintedKey: {},
  ClickedRevokeKey: { keyId: Schema.String },
  SettledRevokeKey: { result: RevokeKeyAck },
  ChangedChatDraft: { value: Schema.String },
  SubmittedChat: {},
  ClickedStopChat: {},
  ClickedClearChat: {},
  ToggledModelsAdvanced: { open: Schema.Boolean },
  ReceivedChatEvent: { runId: Schema.Number, event: ChatStreamEventSchema }
})

const resolveSimpleDec14UrlModel = (raw: string): typeof CloudModelIdSchema.Type | null => {
  const clean = raw.trim().toLowerCase()
  if (
    clean === "openagents/psionic-deepseek-v41-1214-confidential" ||
    clean === "psionic-deepseek-v41-1214-confidential" ||
    clean === "confidential/psionic-deepseek-v41-1214"
  ) {
    return "openagents/psionic-deepseek-v41-1214-confidential"
  }
  if (
    clean === "openagents/psionic-deepseek-v41-1214-maya-confidential" ||
    clean === "psionic-deepseek-v41-1214-maya-confidential" ||
    clean === "confidential/psionic-deepseek-v41-1214-maya"
  ) {
    return "openagents/psionic-deepseek-v41-1214-maya-confidential"
  }
  if (
    clean === "openagents/psionic-deepseek-v41-1214-uncensored" ||
    clean === "psionic-deepseek-v41-1214-uncensored" ||
    clean === "openagents/deepseek-v4.1-flash-1214-uncensored" ||
    clean === "deepseek-v4.1-flash-1214-uncensored" ||
    clean === "benthecarman/deepseek-v4.1-flash-1214-uncensored" ||
    clean === "openagents/psionic-deepseek-v41-uncensored" ||
    clean === "psionic-deepseek-v41-uncensored" ||
    clean === "deepseek-v4.1-flash-uncensored" ||
    clean === "deepseek-v41-flash-uncensored" ||
    clean === "deepseek-v41-uncensored"
  ) {
    return "openagents/psionic-deepseek-v41-1214-uncensored"
  }
  if (
    clean === "openagents/psionic-deepseek-v41-1214" ||
    clean === "psionic-deepseek-v41-1214" ||
    clean === "openagents/psionic-deepseek-v41" ||
    clean === "psionic-deepseek-v41" ||
    clean === "deepseek-v4.1-flash-1214" ||
    clean === "deepseek-v4.1-flash-1017" ||
    clean === "deepseek-v4.1-flash" ||
    clean === "deepseek-v41-flash" ||
    clean === "deepseek-v41"
  ) {
    return "openagents/psionic-deepseek-v41-1214"
  }
  if (clean === "openagents/pq4a-confidential" || clean === "pq4a-confidential" || clean === "confidential/pq4a") {
    return "openagents/pq4a-confidential"
  }
  if (clean === "openagents/pq4a" || clean === "pq4a" || clean === "psionic-qwen4") {
    return "openagents/pq4a"
  }
  if (clean === "openagents/inkling-2-mini-64k" || clean === "inkling-2-mini-64k") {
    return "openagents/inkling-2-mini-64k"
  }
  return null
}

const readUrlSub = Subscription.make(
  "simple-dec14/url-state",
  Stream.fromEffect(
    Effect.sync(() => {
      if (typeof window === "undefined") {
        return SimpleDec14ConsoleMessage.ReadUrlState({
          alreadyClaimed: false,
          notice: null,
          error: null,
          model: null
        })
      }
      const params = new URLSearchParams(window.location.search)
      const credit = (params.get("credit") ?? "").trim()
      const topup = (params.get("topup") ?? "").trim()
      const errCode = (params.get("error") ?? "").trim()
      const modelParam = resolveSimpleDec14UrlModel(params.get("model") ?? "")
      const notice =
        topup === "success" ? "Credits added" : credit === "granted" ? "$5.00 unlocked" : null
      const error = errCode.length > 0 ? ERR_AUTH : null
      return SimpleDec14ConsoleMessage.ReadUrlState({
        alreadyClaimed: credit === "already_claimed",
        notice,
        error,
        model: modelParam
      })
    })
  )
)

const fetchConsoleDataSub = (refreshKey: number) =>
  Subscription.make(
    "simple-dec14/console-data",
    String(refreshKey),
    () =>
      Stream.fromEffect(
        Effect.tryPromise({
          try: async () => {
            const [creditsRes, keysRes] = await Promise.all([
              fetch("/api/credits/status", {
                credentials: "same-origin",
                headers: { accept: "application/json" }
              }),
              fetch("/api/mesh/api-keys", {
                credentials: "same-origin",
                headers: { accept: "application/json" }
              })
            ])
            let balanceUsdMicros = 0
            if (creditsRes.ok) {
              const raw: unknown = await creditsRes.json().catch(() => null)
              if (typeof raw === "object" && raw !== null) {
                const bal = (raw as Record<string, unknown>)["balanceUsdMicros"]
                if (typeof bal === "number" && Number.isFinite(bal)) {
                  balanceUsdMicros = Math.max(0, Math.trunc(bal))
                }
              }
            }
            let keys: Array<typeof MeshApiKeySummarySchema.Type> = []
            if (keysRes.ok) {
              const rawKeys: unknown = await keysRes.json().catch(() => null)
              const parsed = Schema.decodeUnknownOption(MeshApiKeyListResponseSchema)(rawKeys)
              if (parsed._tag === "Some") {
                keys = [...parsed.value.keys]
              }
            }
            return SimpleDec14ConsoleMessage.LoadedConsoleData({
              snapshot: { balanceUsdMicros, keys }
            })
          },
          catch: () => null
        }).pipe(Effect.catch(() => Effect.succeed(null)))
      ).pipe(
        Stream.flatMap((m) =>
          m !== null
            ? Stream.succeed(m as typeof SimpleDec14ConsoleMessage.Type)
            : (Stream.empty as Stream.Stream<typeof SimpleDec14ConsoleMessage.Type>)
        )
      )
  )

const fetchStatusTelemetrySub = Subscription.make(
  "simple-dec14/status-telemetry",
  Stream.fromEffect(
    Effect.tryPromise({
      try: async () => {
        const res = await fetch("/api/status/snapshot?window=live", {
          headers: { accept: "application/json" }
        })
        if (!res.ok) return null
        const body: unknown = await res.json().catch(() => null)
        const parsed = Schema.decodeUnknownOption(StatusSnapshotSchema)(body)
        if (parsed._tag === "None") return null
        const snap = parsed.value
        return SimpleDec14ConsoleMessage.LoadedTelemetry({
          telemetry: {
            totalTps: snap.totals.totalTps,
            devicesOnline: snap.totals.devicesOnline,
            devicesTotal: snap.totals.devicesTotal,
            postureHeadline: snap.postureHeadline,
            ok: snap.posture === "operational"
          }
        })
      },
      catch: () => null
    }).pipe(Effect.catch(() => Effect.succeed(null)))
  ).pipe(
    Stream.repeat(Schedule.spaced("15 seconds")),
    Stream.flatMap((m) =>
      m !== null
        ? Stream.succeed(m as typeof SimpleDec14ConsoleMessage.Type)
        : (Stream.empty as Stream.Stream<typeof SimpleDec14ConsoleMessage.Type>)
    )
  )
)

export const SimpleDec14ConsolePage = Html.component({
  name: "SimpleDec14ConsolePage",
  props: SimpleDec14ConsolePageProps,
  model: SimpleDec14ConsoleModel,
  message: SimpleDec14ConsoleMessage,
  queries: {
    auth: {
      query: AuthStatusQuery,
      args: ({ model }) => ({ refresh: model.authRefresh })
    },
    networkUsage: {
      query: NetworkUsageQuery,
      args: ({ model }) => ({
        refresh: model.dataRefresh,
        timeZone: resolveActiveUsageTimeZone()
      })
    }
  }
}).make({
  init: () => ({
    authRefresh: 0,
    dataRefresh: 0,
    loggedOutLocally: false,
    emailStep: "email" as const,
    emailDraft: "",
    sentEmail: "",
    codeDraft: "",
    authBusy: false,
    alreadyClaimedFromUrl: false,
    balanceUsdMicros: 0,
    keys: [],
    creatingKey: false,
    newKeyName: "Production",
    keyBusy: false,
    revokingKeyId: null,
    mintedSecret: null,
    addFundsOpen: false,
    selectedTopUpUsd: 25 as SimpleDec14TopUpPreset,
    customTopUpDraft: "",
    checkoutBusy: false,
    language: "curl" as const,
    selectedModel: "openagents/pq4a-confidential" as const,
    modelsAdvancedOpen: false,
    telemetry: null,
    chatMessages: [],
    chatDraft: "",
    chatStreaming: false,
    chatRunId: 0,
    chatActiveAssistantId: null,
    chatError: null,
    error: null,
    notice: null
  }),

  subscriptions: ({ model, props, queries }) => {
    if (typeof window === "undefined") return []
    const auth = AsyncResult.isSuccess(queries.auth) ? queries.auth.value : null
    const signedIn =
      (auth !== null && auth.checked ? auth.signedIn : props.initialSignedIn === true) &&
      !model.loggedOutLocally
    const subs: Array<Subscription.Subscription<typeof SimpleDec14ConsoleMessage.Type>> = [
      readUrlSub,
      fetchStatusTelemetrySub
    ]
    if (signedIn) {
      subs.push(fetchConsoleDataSub(model.dataRefresh))
    }
    if (model.chatStreaming && model.chatRunId > 0) {
      const runId = model.chatRunId
      const activeId = model.chatActiveAssistantId
      const outgoing: ReadonlyArray<PlaygroundChatMessage> = model.chatMessages
        .filter((m) => m.id !== activeId && m.content.trim().length > 0)
        .map((m) => ({ role: m.role, content: m.content }))
      subs.push(
        Subscription.make(
          `simple-dec14/chat-stream:${runId}`,
          streamLivePlaygroundCompletion({
            model: model.selectedModel,
            messages: outgoing,
            zdr: model.selectedModel === "openagents/pq4a-confidential"
          }).pipe(
            Stream.flatMap((ev) => {
              if (ev._tag === "Delta") {
                return Stream.succeed(
                  SimpleDec14ConsoleMessage.ReceivedChatEvent({
                    runId,
                    event: ChatStreamEventSchema.Delta({
                      content: ev.content ?? null,
                      reasoning: ev.reasoning ?? null,
                      ttftMs: ev.ttftMs ?? null,
                      tokensPerSec: ev.tokensPerSec ?? null
                    })
                  })
                )
              }
              if (ev._tag === "Done") {
                return Stream.succeed(
                  SimpleDec14ConsoleMessage.ReceivedChatEvent({
                    runId,
                    event: ChatStreamEventSchema.Done({
                      ttftMs: ev.ttftMs ?? null,
                      tokensPerSec: ev.tokensPerSec ?? null
                    })
                  })
                )
              }
              if (ev._tag === "Failed") {
                return Stream.succeed(
                  SimpleDec14ConsoleMessage.ReceivedChatEvent({
                    runId,
                    event: ChatStreamEventSchema.Failed({
                      status: ev.status ?? null,
                      message: ev.message
                    })
                  })
                )
              }
              return Stream.empty
            })
          )
        )
      )
    }
    return subs
  },

  update: {
    Noop: ($) => $.model,

    ReadUrlState: ($, { alreadyClaimed, notice, error, model }) =>
      $.evolve({
        authRefresh: $.model.authRefresh === 0 ? 1 : $.model.authRefresh,
        dataRefresh: $.model.dataRefresh === 0 ? 1 : $.model.dataRefresh,
        alreadyClaimedFromUrl: alreadyClaimed,
        ...(model !== null ? { selectedModel: model } : {}),
        ...(notice !== null ? { notice } : {}),
        ...(error !== null ? { error } : {})
      }),

    LoadedConsoleData: ($, { snapshot }) =>
      $.evolve({
        balanceUsdMicros: snapshot.balanceUsdMicros,
        keys: [...snapshot.keys]
      }),

    LoadedTelemetry: ($, { telemetry }) => $.evolve({ telemetry }),

    ChangedEmail: ($, { value }) => $.evolve({ emailDraft: value, error: null }),
    ChangedCode: ($, { value }) => $.evolve({ codeDraft: value, error: null }),

    SubmittedEmail: ($) => {
      if ($.model.authBusy) return $.model
      const email = $.model.emailDraft.trim().toLowerCase()
      if (!isValidEmail(email)) {
        return $.evolve({ error: ERR_AUTH })
      }
      return $.evolve({ authBusy: true, sentEmail: email, error: null, notice: null }).run(
        Command.map(
          StartMagicAuthCommand.make({ email }),
          (result) => SimpleDec14ConsoleMessage.SettledStartMagic({ result })
        )
      )
    },

    SettledStartMagic: ($, { result }) =>
      result._tag === "Ok"
        ? $.evolve({ authBusy: false, emailStep: "code" as const, codeDraft: "", error: null })
        : $.evolve({ authBusy: false, error: result.message || ERR_AUTH }),

    SubmittedCode: ($) => {
      if ($.model.authBusy) return $.model
      const digits = $.model.codeDraft.replace(/\D/g, "")
      if (digits.length < 4) {
        return $.evolve({ error: ERR_AUTH })
      }
      const email = ($.model.sentEmail || $.model.emailDraft).trim().toLowerCase()
      return $.evolve({ authBusy: true, error: null, notice: null }).run(
        Command.map(
          VerifyMagicAuthCommand.make({ email, code: digits, next: "/" }),
          (result) => SimpleDec14ConsoleMessage.SettledVerifyMagic({ result })
        )
      )
    },

    SettledVerifyMagic: ($, { result }) =>
      result._tag === "Verified"
        ? $.evolve({
            authBusy: false,
            loggedOutLocally: false,
            emailStep: "email" as const,
            codeDraft: "",
            authRefresh: $.model.authRefresh + 1,
            dataRefresh: $.model.dataRefresh + 1,
            error: null
          }).run(
            Command.map(
              NavigateLocationCommand.make({ href: "/" }),
              () => Component.noop
            )
          )
        : $.evolve({
            authBusy: false,
            error: result._tag === "Failed" ? result.message : ERR_AUTH
          }),

    ClickedChangeEmail: ($) =>
      $.evolve({ emailStep: "email" as const, codeDraft: "", error: null }),

    ClickedLogout: ($) => {
      if ($.model.authBusy) return $.model
      return $.evolve({ authBusy: true, error: null, notice: null }).run(
        Command.map(
          LogoutCommand.make({}),
          (result) => SimpleDec14ConsoleMessage.SettledLogout({ result })
        )
      )
    },

    SettledLogout: ($) =>
      $.evolve({
        authBusy: false,
        loggedOutLocally: true,
        keys: [],
        mintedSecret: null,
        addFundsOpen: false,
        creatingKey: false,
        authRefresh: $.model.authRefresh + 1,
        error: null,
        notice: null
      }),

    SelectedLanguage: ($, { language }) => $.evolve({ language }),
    SelectedModel: ($, { model }) => $.evolve({ selectedModel: model }),
    ToggledModelsAdvanced: ($, { open }) => $.evolve({ modelsAdvancedOpen: open }),

    ToggledAddFunds: ($, { open }) => $.evolve({ addFundsOpen: open, error: null }),
    SelectedTopUpUsd: ($, { amount }) =>
      $.evolve({ selectedTopUpUsd: amount, customTopUpDraft: "", error: null }),
    ChangedCustomTopUp: ($, { value }) => $.evolve({ customTopUpDraft: value, error: null }),

    SubmittedTopUp: ($, { amount }) => {
      if ($.model.checkoutBusy) return $.model
      const amountUsd = Math.trunc(amount)
      if (!Number.isFinite(amountUsd) || amountUsd < 5 || amountUsd > 1000) {
        return $.evolve({ error: ERR_GENERIC })
      }
      return $.evolve({ checkoutBusy: true, error: null }).run(
        Command.map(
          StartStripeTopUpCommand.make({ amountUsd }),
          (result) => SimpleDec14ConsoleMessage.SettledTopUp({ result })
        )
      )
    },

    SettledTopUp: ($, { result }) =>
      result._tag === "Redirecting"
        ? $.evolve({ checkoutBusy: true })
        : $.evolve({ checkoutBusy: false, error: result.message }),

    ToggledCreateKey: ($, { open }) => $.evolve({ creatingKey: open, error: null }),
    ChangedNewKeyName: ($, { value }) => $.evolve({ newKeyName: value, error: null }),

    SubmittedCreateKey: ($) => {
      if ($.model.keyBusy) return $.model
      const label = $.model.newKeyName.trim() || "Production"
      return $.evolve({ keyBusy: true, error: null, notice: null }).run(
        Command.map(
          CreateSimpleApiKeyCommand.make({ label }),
          (result) => SimpleDec14ConsoleMessage.SettledCreateKey({ result })
        )
      )
    },

    SettledCreateKey: ($, { result }) =>
      result._tag === "Created"
        ? $.evolve({
            keyBusy: false,
            creatingKey: false,
            mintedSecret: { label: result.key.label, secret: result.secret },
            keys: [result.key, ...$.model.keys.filter((k) => k.keyId !== result.key.keyId)],
            error: null
          })
        : $.evolve({ keyBusy: false, error: result.message }),

    DismissedMintedKey: ($) => $.evolve({ mintedSecret: null }),

    ClickedRevokeKey: ($, { keyId }) => {
      if ($.model.revokingKeyId !== null) return $.model
      return $.evolve({ revokingKeyId: keyId, error: null }).run(
        Command.map(
          RevokeSimpleApiKeyCommand.make({ keyId }),
          (result) => SimpleDec14ConsoleMessage.SettledRevokeKey({ result })
        )
      )
    },

    SettledRevokeKey: ($, { result }) =>
      result._tag === "Revoked"
        ? $.evolve({
            revokingKeyId: null,
            keys: $.model.keys.filter((k) => k.keyId !== result.keyId),
            error: null
          })
        : $.evolve({ revokingKeyId: null, error: result.message }),

    ChangedChatDraft: ($, { value }) => $.evolve({ chatDraft: value, chatError: null }),

    SubmittedChat: ($) => {
      if ($.model.chatStreaming) return $.model
      const prompt = $.model.chatDraft.trim()
      if (prompt.length === 0) return $.model
      const nextRunId = $.model.chatRunId + 1
      const userId = `s14-u-${nextRunId}`
      const assistantId = `s14-a-${nextRunId}`
      return $.evolve({
        chatDraft: "",
        chatError: null,
        chatStreaming: true,
        chatRunId: nextRunId,
        chatActiveAssistantId: assistantId,
        chatMessages: [
          ...$.model.chatMessages,
          {
            id: userId,
            role: "user" as const,
            content: prompt,
            reasoning: "",
            model: null,
            ttftMs: null,
            tokensPerSec: null,
            streaming: false
          },
          {
            id: assistantId,
            role: "assistant" as const,
            content: "",
            reasoning: "",
            model: $.model.selectedModel,
            ttftMs: null,
            tokensPerSec: null,
            streaming: true
          }
        ]
      })
    },

    ClickedStopChat: ($) => {
      if (!$.model.chatStreaming) return $.model
      const activeId = $.model.chatActiveAssistantId
      return $.evolve({
        chatStreaming: false,
        chatActiveAssistantId: null,
        chatMessages: $.model.chatMessages.map((m) =>
          m.id === activeId ? { ...m, streaming: false } : m
        )
      })
    },

    ClickedClearChat: ($) =>
      $.evolve({
        chatMessages: [],
        chatStreaming: false,
        chatActiveAssistantId: null,
        chatError: null
      }),

    ReceivedChatEvent: ($, { runId, event }) => {
      if (runId !== $.model.chatRunId) return $.model
      const activeId = $.model.chatActiveAssistantId
      if (event._tag === "Delta") {
        return $.evolve({
          chatMessages: $.model.chatMessages.map((m) =>
            m.id === activeId
              ? {
                  ...m,
                  content: event.content ? m.content + event.content : m.content,
                  reasoning: event.reasoning ? m.reasoning + event.reasoning : m.reasoning,
                  ttftMs: event.ttftMs ?? m.ttftMs,
                  tokensPerSec: event.tokensPerSec ?? m.tokensPerSec
                }
              : m
          )
        })
      }
      if (event._tag === "Done") {
        return $.evolve({
          chatStreaming: false,
          chatActiveAssistantId: null,
          dataRefresh: $.model.dataRefresh + 1,
          chatMessages: $.model.chatMessages.map((m) =>
            m.id === activeId
              ? {
                  ...m,
                  streaming: false,
                  ttftMs: event.ttftMs ?? m.ttftMs,
                  tokensPerSec: event.tokensPerSec ?? m.tokensPerSec
                }
              : m
          )
        })
      }
      const friendly =
        event.status === 401
          ? "Log in for $5 free credit to chat."
          : event.status === 402
            ? "Add funds to continue."
            : event.message || ERR_GENERIC
      return $.evolve({
        chatStreaming: false,
        chatActiveAssistantId: null,
        chatError: friendly,
        chatMessages: $.model.chatMessages.filter(
          (m) => !(m.id === activeId && m.content.trim().length === 0 && m.reasoning.trim().length === 0)
        ).map((m) => (m.id === activeId ? { ...m, streaming: false } : m))
      })
    }
  },

  view: (h, model) => {
    const auth = AsyncResult.isSuccess(h.queries.auth) ? h.queries.auth.value : null
    const netUsage = AsyncResult.isSuccess(h.queries.networkUsage)
      ? h.queries.networkUsage.value
      : null
    const signedIn =
      (auth !== null && auth.checked ? auth.signedIn : h.props.initialSignedIn === true) &&
      !model.loggedOutLocally

    const needsLink =
      auth !== null && auth.checked
        ? auth.needsThirdPartyLink === true
        : h.props.initialNeedsThirdPartyLink === true

    const isBlockedGate =
      signedIn &&
      needsLink &&
      !model.alreadyClaimedFromUrl &&
      model.balanceUsdMicros <= 0
    const showAlreadyClaimed = signedIn && model.alreadyClaimedFromUrl

    const activeKeys = model.keys
      .filter((k) => k.revokedAtMs === null)
      .map((k) => ({ id: k.keyId, name: k.label, prefix: `${k.prefix}…` }))

    const stage: SimpleDec14Stage = !signedIn
      ? model.emailStep === "code"
        ? "email-code"
        : "login"
      : isBlockedGate || showAlreadyClaimed
        ? "link-gate"
        : model.mintedSecret !== null
          ? "key-created"
          : activeKeys.length > 0
            ? "console-active"
            : "console-empty"

    return SimpleDec14LaunchMockup(h, {
      stage,
      path: "oauth",
      alreadyClaimed: showAlreadyClaimed,
      language: model.language,
      selectedModel: model.selectedModel,
      modelsAdvancedOpen: model.modelsAdvancedOpen,
      addFundsOpen: model.addFundsOpen,
      selectedTopUpUsd: model.selectedTopUpUsd,
      customTopUpDraft: model.customTopUpDraft,
      emailDraft: model.emailDraft,
      codeDraft: model.codeDraft,
      creatingKey: model.creatingKey,
      newKeyName: model.newKeyName,
      revokedProd: false,
      revokedStaging: false,
      showFlowBar: false,
      rootTestId: "simple-dec14-launch-live",
      keyPrefix: "s14-live",
      keys: activeKeys,
      balanceText: formatUsdCredits(model.balanceUsdMicros),
      mintedKey: model.mintedSecret,
      oauthHrefs: OAUTH_HREFS,
      error: model.error,
      notice: model.notice,
      authBusy: model.authBusy,
      keyBusy: model.keyBusy,
      checkoutBusy: model.checkoutBusy,
      revokingKeyId: model.revokingKeyId,
      chatMessages: model.chatMessages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        ...(m.reasoning.length > 0 ? { reasoning: m.reasoning } : {}),
        ...(m.model !== null ? { model: m.model } : {}),
        ...(m.ttftMs !== null ? { ttftMs: m.ttftMs } : {}),
        ...(m.tokensPerSec !== null ? { tokensPerSec: m.tokensPerSec } : {}),
        streaming: m.streaming
      })),
      chatDraft: model.chatDraft,
      chatStreaming: model.chatStreaming,
      chatError: model.chatError,
      usageStats: {
        lifetimeTokens: (netUsage?.lifetimeTokens ?? 0).toLocaleString(),
        lifetimeDetail: `${formatCompactTokens(netUsage?.lifetimeInputTokens ?? 0)} in · ${formatCompactTokens(netUsage?.lifetimeOutputTokens ?? 0)} out`,
        todayTokens: (netUsage?.todayTokens ?? 0).toLocaleString(),
        todayDetail: `${formatUsdCredits(netUsage?.todayUsdMicros ?? 0)} billed`,
        lifetimeRequests: (netUsage?.lifetimeRequests ?? 0).toLocaleString(),
        requestsDetail:
          model.telemetry !== null
            ? `${model.telemetry.devicesOnline}/${model.telemetry.devicesTotal} online`
            : `${formatUsdCredits(netUsage?.monthUsdMicros ?? 0)} month`,
        throughput:
          model.telemetry !== null ? formatCompactTps(model.telemetry.totalTps) : "—",
        statusDetail: model.telemetry?.postureHeadline ?? "Network status",
        live: model.telemetry?.ok === true
      },
      onSelectStage: (next) =>
        next === "login"
          ? SimpleDec14ConsoleMessage.ClickedChangeEmail()
          : SimpleDec14ConsoleMessage.Noop(),
      onSelectPath: () => SimpleDec14ConsoleMessage.Noop(),
      onToggleAlreadyClaimed: () => SimpleDec14ConsoleMessage.Noop(),
      onSelectLanguage: (language) => SimpleDec14ConsoleMessage.SelectedLanguage({ language }),
      onSelectModel: (selected) => SimpleDec14ConsoleMessage.SelectedModel({ model: selected }),
      onToggleModelsAdvanced: (open) => SimpleDec14ConsoleMessage.ToggledModelsAdvanced({ open }),
      onToggleAddFunds: (open) => SimpleDec14ConsoleMessage.ToggledAddFunds({ open }),
      onSelectTopUpUsd: (amount) => SimpleDec14ConsoleMessage.SelectedTopUpUsd({ amount }),
      onChangeCustomTopUp: (value) => SimpleDec14ConsoleMessage.ChangedCustomTopUp({ value }),
      onSubmitTopUp: (amount) => SimpleDec14ConsoleMessage.SubmittedTopUp({ amount }),
      onChangeEmail: (value) => SimpleDec14ConsoleMessage.ChangedEmail({ value }),
      onChangeCode: (value) => SimpleDec14ConsoleMessage.ChangedCode({ value }),
      onSubmitEmail: SimpleDec14ConsoleMessage.SubmittedEmail(),
      onSubmitCode: SimpleDec14ConsoleMessage.SubmittedCode(),
      onToggleCreateKey: (open) => SimpleDec14ConsoleMessage.ToggledCreateKey({ open }),
      onChangeNewKeyName: (value) => SimpleDec14ConsoleMessage.ChangedNewKeyName({ value }),
      onSubmitCreateKey: SimpleDec14ConsoleMessage.SubmittedCreateKey(),
      onDismissMintedKey: SimpleDec14ConsoleMessage.DismissedMintedKey(),
      onRevokeKey: (keyId) => SimpleDec14ConsoleMessage.ClickedRevokeKey({ keyId }),
      onRevokeProd: SimpleDec14ConsoleMessage.Noop(),
      onRevokeStaging: SimpleDec14ConsoleMessage.Noop(),
      onChangeChatDraft: (value) => SimpleDec14ConsoleMessage.ChangedChatDraft({ value }),
      onSendChat: SimpleDec14ConsoleMessage.SubmittedChat(),
      onStopChat: SimpleDec14ConsoleMessage.ClickedStopChat(),
      onClearChat: SimpleDec14ConsoleMessage.ClickedClearChat(),
      onLogout: SimpleDec14ConsoleMessage.ClickedLogout()
    })
  }
})
