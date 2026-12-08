// Firm reason: 6 (Interactive @effect/ui Swarm Seeding XP & OpenAgents Pro USD Credits panel wired to /api/xp/swarm/* and Desktop safeStorage Seeder Key IPC #14534 #14537)
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import type { DesktopIdeInvokeMethod } from "@openagentsinc/shared/electron-bridge.ts"
import {
  SwarmXpStatusSnapshotSchema,
  type SwarmXpStatusSnapshot
} from "@openagentsinc/shared/swarm-xp.ts"
import { Alert, Button } from "@openagentsinc/ui/primitives"
import { SettingsNote, SettingsRow, SettingsSection } from "@openagentsinc/ui/workbench"
import { getAppIdeBridge } from "../app/bridge.ts"

export const SwarmXpRewardsPanelProps = Schema.Struct({
  accountId: Schema.NullOr(Schema.String)
})
export type SwarmXpRewardsPanelProps = typeof SwarmXpRewardsPanelProps.Type

const SwarmXpRewardsPanelModel = Schema.Struct({
  fetched: Schema.Boolean,
  loading: Schema.Boolean,
  busyAction: Schema.NullOr(Schema.String),
  status: Schema.NullOr(SwarmXpStatusSnapshotSchema),
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})
type SwarmXpRewardsPanelModel = typeof SwarmXpRewardsPanelModel.Type

const SwarmXpRewardsPanelMessage = UiSchema.TaggedEnum({
  AutoFetch: {},
  RefreshClicked: {},
  LinkKeyClicked: {},
  VerifyCheckClicked: { btmh: Schema.String },
  ClaimCreditsClicked: {},
  StatusLoaded: { status: SwarmXpStatusSnapshotSchema },
  StatusFailed: { error: Schema.String },
  ActionSucceeded: { notice: Schema.String, status: SwarmXpStatusSnapshotSchema },
  ActionFailed: { error: Schema.String }
})
type SwarmXpRewardsPanelMessage = typeof SwarmXpRewardsPanelMessage.Type

const invokeDesktop = async (
  method: DesktopIdeInvokeMethod,
  params: Record<string, unknown>
): Promise<Record<string, unknown>> => {
  const bridge = getAppIdeBridge()
  if (bridge?.invokeIde) {
    const res = await bridge.invokeIde<Record<string, unknown>>(method, params)
    return (res ?? {}) as Record<string, unknown>
  }
  const win = typeof window !== "undefined" ? (window as unknown as Record<string, unknown>) : null
  const legacy = win?.["openagentsDesktop"] as
    | { readonly invoke?: (m: string, p: Record<string, unknown>) => Promise<unknown> }
    | undefined
  if (legacy?.invoke) {
    const res = await legacy.invoke(method, params)
    return (res ?? {}) as Record<string, unknown>
  }
  throw new Error("OpenAgents Desktop is required to sign local Seeder Key proofs.")
}

const FetchSwarmXpStatusCommand = Command.make(
  "openagents/SwarmXpFetchStatus",
  { args: {} },
  () =>
    Effect.gen(function*() {
      const res = yield* Effect.tryPromise({
        try: () => fetch("/api/xp/swarm/status", { credentials: "include" }),
        catch: (err) => (err instanceof Error ? err.message : String(err))
      })
      if (!res.ok) {
        const txt = yield* Effect.promise(() => res.text().catch(() => ""))
        return SwarmXpRewardsPanelMessage.StatusFailed({
          error: txt.trim() || `Could not load Swarm XP status (HTTP ${res.status}).`
        })
      }
      const raw = yield* Effect.tryPromise({
        try: () => res.json(),
        catch: () => "Invalid Swarm XP status JSON."
      })
      const decoded = Schema.decodeUnknownSync(SwarmXpStatusSnapshotSchema)(raw)
      return SwarmXpRewardsPanelMessage.StatusLoaded({ status: decoded })
    }).pipe(
      Effect.catch((err) =>
        Effect.succeed(
          SwarmXpRewardsPanelMessage.StatusFailed({
            error: typeof err === "string" ? err : String(err)
          })
        )
      )
    )
)

const LinkSeederKeyCommand = Command.make(
  "openagents/SwarmXpLinkKey",
  { args: { accountId: Schema.String } },
  ({ accountId }) =>
    Effect.gen(function*() {
      const signed = yield* Effect.tryPromise({
        try: () => invokeDesktop("localModelSignSwarmXpLink", { accountId }),
        catch: (err) => (err instanceof Error ? err.message : String(err))
      })
      if (signed["ok"] !== true || !signed["linkEvent"]) {
        return SwarmXpRewardsPanelMessage.ActionFailed({
          error: String(signed["error"] ?? "Failed to sign Seeder Key link in Desktop.")
        })
      }
      const res = yield* Effect.tryPromise({
        try: () =>
          fetch("/api/xp/swarm/link", {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ linkEvent: signed["linkEvent"] })
          }),
        catch: (err) => (err instanceof Error ? err.message : String(err))
      })
      const json = (yield* Effect.promise(() => res.json().catch(() => ({})))) as Record<
        string,
        unknown
      >
      if (!res.ok || json["ok"] !== true || !json["status"]) {
        return SwarmXpRewardsPanelMessage.ActionFailed({
          error: String(json["error"] ?? `Failed to link Seeder Key (HTTP ${res.status}).`)
        })
      }
      const status = Schema.decodeUnknownSync(SwarmXpStatusSnapshotSchema)(json["status"])
      return SwarmXpRewardsPanelMessage.ActionSucceeded({
        notice: "Hardware-backed Seeder Key linked. Ready for BEP 52 Proof-of-Seeding checks.",
        status
      })
    }).pipe(
      Effect.catch((err) =>
        Effect.succeed(
          SwarmXpRewardsPanelMessage.ActionFailed({
            error: typeof err === "string" ? err : String(err)
          })
        )
      )
    )
)

const VerifyCheckNowCommand = Command.make(
  "openagents/SwarmXpVerifyCheck",
  { args: { seederPubkey: Schema.String, btmh: Schema.String } },
  ({ seederPubkey, btmh }) =>
    Effect.gen(function*() {
      const chRes = yield* Effect.tryPromise({
        try: () =>
          fetch("/api/xp/swarm/challenge", {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ seederPubkey, btmh })
          }),
        catch: (err) => (err instanceof Error ? err.message : String(err))
      })
      const chJson = (yield* Effect.promise(() => chRes.json().catch(() => ({})))) as Record<
        string,
        unknown
      >
      if (!chRes.ok || typeof chJson["challengeId"] !== "string") {
        return SwarmXpRewardsPanelMessage.ActionFailed({
          error: String(chJson["error"] ?? `Challenge request failed (HTTP ${chRes.status}).`)
        })
      }
      const answered = yield* Effect.tryPromise({
        try: () => invokeDesktop("localModelAnswerSwarmXpChallenge", chJson),
        catch: (err) => (err instanceof Error ? err.message : String(err))
      })
      if (answered["ok"] !== true || !answered["answer"]) {
        return SwarmXpRewardsPanelMessage.ActionFailed({
          error: String(answered["error"] ?? "Could not answer BEP 52 challenge from local model file.")
        })
      }
      const ans = answered["answer"] as Record<string, unknown>
      const subRes = yield* Effect.tryPromise({
        try: () =>
          fetch("/api/xp/swarm/challenge/submit", {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              challengeId: chJson["challengeId"],
              proofs: ans["proofs"],
              responseEvent: ans["responseEvent"],
              reportedBurstMs: ans["elapsedMs"]
            })
          }),
        catch: (err) => (err instanceof Error ? err.message : String(err))
      })
      const subJson = (yield* Effect.promise(() => subRes.json().catch(() => ({})))) as Record<
        string,
        unknown
      >
      if (!subRes.ok || !subJson["status"]) {
        return SwarmXpRewardsPanelMessage.ActionFailed({
          error: String(subJson["error"] ?? `Proof submission failed (HTTP ${subRes.status}).`)
        })
      }
      const status = Schema.decodeUnknownSync(SwarmXpStatusSnapshotSchema)(subJson["status"])
      const passed = subJson["ok"] === true
      const notice = passed
        ? subJson["awardedEvent"]
          ? `Verified BEP 52 Merkle check passed and minted a signed NIP-XP award (${status.totalXp} XP)!`
          : `Verified BEP 52 Merkle check passed (${String(subJson["blocksVerified"] ?? 8)} blocks in ${String(subJson["burstMs"] ?? 0)} ms).`
        : `BEP 52 check failed: ${String(subJson["reason"] ?? "proof rejected")}.`
      return SwarmXpRewardsPanelMessage.ActionSucceeded({ notice, status })
    }).pipe(
      Effect.catch((err) =>
        Effect.succeed(
          SwarmXpRewardsPanelMessage.ActionFailed({
            error: typeof err === "string" ? err : String(err)
          })
        )
      )
    )
)

const ClaimSwarmCreditsCommand = Command.make(
  "openagents/SwarmXpClaimCredits",
  { args: {} },
  () =>
    Effect.gen(function*() {
      const res = yield* Effect.tryPromise({
        try: () =>
          fetch("/api/xp/swarm/claim", {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({})
          }),
        catch: (err) => (err instanceof Error ? err.message : String(err))
      })
      const json = (yield* Effect.promise(() => res.json().catch(() => ({})))) as Record<
        string,
        unknown
      >
      if (!res.ok || !json["status"]) {
        return SwarmXpRewardsPanelMessage.ActionFailed({
          error: String(json["error"] ?? `Failed to claim Pro credits (HTTP ${res.status}).`)
        })
      }
      const status = Schema.decodeUnknownSync(SwarmXpStatusSnapshotSchema)(json["status"])
      const grantedMicros = typeof json["grantedMicros"] === "number" ? json["grantedMicros"] : 0
      return SwarmXpRewardsPanelMessage.ActionSucceeded({
        notice:
          grantedMicros > 0
            ? `Granted ${formatUsdCredits(grantedMicros)} in OpenAgents Pro credits (valid 30 days).`
            : "No unclaimed Pro credit rewards available yet.",
        status
      })
    }).pipe(
      Effect.catch((err) =>
        Effect.succeed(
          SwarmXpRewardsPanelMessage.ActionFailed({
            error: typeof err === "string" ? err : String(err)
          })
        )
      )
    )
)

const autoFetchSwarmXpSubscription = () =>
  Subscription.make(
    "openagents/SwarmXpAutoFetch",
    Stream.callback<SwarmXpRewardsPanelMessage>((queue) =>
      Effect.sync(() => {
        Queue.offerUnsafe(queue, SwarmXpRewardsPanelMessage.AutoFetch())
      })
    )
  )

export const SwarmXpRewardsPanel = Html.component({
  name: "SwarmXpRewardsPanel",
  props: SwarmXpRewardsPanelProps,
  model: SwarmXpRewardsPanelModel,
  message: SwarmXpRewardsPanelMessage,
  restore: (model) => ({
    ...model,
    fetched: false,
    loading: false,
    busyAction: null,
    notice: null,
    error: null
  })
}).make({
  init: () => ({
    fetched: false,
    loading: false,
    busyAction: null,
    status: null,
    notice: null,
    error: null
  }),
  subscriptions: ($) =>
    !$.model.fetched && !$.model.loading ? [autoFetchSwarmXpSubscription()] : [],
  update: {
    AutoFetch: ($) =>
      $.evolve({ fetched: true, loading: true, error: null }).run(
        FetchSwarmXpStatusCommand.make({})
      ),
    RefreshClicked: ($) =>
      $.evolve({ loading: true, error: null, notice: null }).run(
        FetchSwarmXpStatusCommand.make({})
      ),
    LinkKeyClicked: ($) => {
      const accountId = $.props.accountId ?? $.model.status?.accountId ?? ""
      if (!accountId) {
        return $.evolve({ error: "Sign in to link a Seeder Key for Pro credit rewards." })
      }
      return $.evolve({ busyAction: "link", error: null, notice: null }).run(
        LinkSeederKeyCommand.make({ accountId })
      )
    },
    VerifyCheckClicked: ($, msg) => {
      const pk = $.model.status?.linkedSeederPubkeys[0]
      if (!pk) {
        return $.evolve({ error: "Link a Seeder Key first before running a BEP 52 check." })
      }
      return $.evolve({ busyAction: "verify", error: null, notice: null }).run(
        VerifyCheckNowCommand.make({ seederPubkey: pk, btmh: msg.btmh })
      )
    },
    ClaimCreditsClicked: ($) =>
      $.evolve({ busyAction: "claim", error: null, notice: null }).run(
        ClaimSwarmCreditsCommand.make({})
      ),
    StatusLoaded: ($, msg) =>
      $.evolve({ loading: false, status: msg.status, error: null }),
    StatusFailed: ($, msg) =>
      $.evolve({ loading: false, error: msg.error }),
    ActionSucceeded: ($, msg) =>
      $.evolve({
        busyAction: null,
        notice: msg.notice,
        status: msg.status,
        error: null
      }),
    ActionFailed: ($, msg) =>
      $.evolve({ busyAction: null, error: msg.error })
  },
  view: (h, model) => {
    const st: SwarmXpStatusSnapshot | null = model.status
    const busy = model.loading || model.busyAction !== null
    const linked = (st?.linkedSeederPubkeys.length ?? 0) > 0
    const primaryQuest = st?.quests[0] ?? null
    const levelLabel = st
      ? `Level ${st.level} · ${st.totalXp} XP`
      : model.loading
        ? "Loading XP..."
        : "Sign in to view XP"
    const creditSummary = st
      ? `${formatUsdCredits(st.creditBalanceUsdMicros)} balance · ${formatUsdCredits(st.monthlyEarnedMicros)} / ${formatUsdCredits(st.monthlyCapMicros)} this month`
      : "Earn up to $25.00/mo in Pro USD credits"

    return h.div.children(
      SettingsSection(h, {
        key: "swarm-xp-rewards-section",
        title: "Seeding XP & Pro Credits",
        testId: "swarm-xp-rewards-section",
        rows: [
          SettingsRow(h, {
            key: "swarm-xp-level-row",
            label: st
              ? `${st.curve} · ${st.verifiedAwardsCount} award${st.verifiedAwardsCount === 1 ? "" : "s"} (${st.epoch})`
              : "Swarm XP",
            title: levelLabel,
            testId: "swarm-xp-level-row",
            control: Button(h, {
              color: "secondary",
              variant: "outline",
              size: "xs",
              disabled: busy,
              attrs: { "data-testid": "swarm-xp-refresh-btn" },
              onClick: SwarmXpRewardsPanelMessage.RefreshClicked(),
              children: model.loading ? "Syncing..." : "Refresh"
            })
          }),
          SettingsRow(h, {
            key: "swarm-xp-key-row",
            label: "Seeder identity",
            title: linked
              ? `Linked (${st!.linkedSeederPubkeys[0]!.slice(0, 12)}...)`
              : "Not linked",
            testId: "swarm-xp-key-row",
            control: Button(h, {
              color: "secondary",
              variant: "outline",
              size: "xs",
              disabled: busy || linked,
              attrs: { "data-testid": "swarm-xp-link-btn" },
              onClick: SwarmXpRewardsPanelMessage.LinkKeyClicked(),
              children: linked ? "Linked" : "Link Seeder Key"
            })
          }),
          ...(primaryQuest
            ? [
                SettingsRow(h, {
                  key: "swarm-xp-quest-row",
                  label: primaryQuest.title,
                  title: `${primaryQuest.passCount}/${primaryQuest.minPasses} checks · ${primaryQuest.distinctDays}/${primaryQuest.minDistinctDays} days · +${primaryQuest.awardXp} XP`,
                  testId: "swarm-xp-quest-row",
                  control: Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    disabled: busy || !linked,
                    attrs: { "data-testid": "swarm-xp-verify-btn" },
                    onClick: SwarmXpRewardsPanelMessage.VerifyCheckClicked({
                      btmh: primaryQuest.btmh
                    }),
                    children: model.busyAction === "verify" ? "Verifying..." : "Verify Check"
                  })
                })
              ]
            : []),
          SettingsRow(h, {
            key: "swarm-xp-credits-row",
            label: "Pro USD credits",
            title: creditSummary,
            testId: "swarm-xp-credits-row",
            control: Button(h, {
              color: "primary",
              variant: "solid",
              size: "xs",
              disabled: busy || (st?.claimableRewardMicros ?? 0) <= 0,
              attrs: { "data-testid": "swarm-xp-claim-btn" },
              onClick: SwarmXpRewardsPanelMessage.ClaimCreditsClicked(),
              children:
                st && st.claimableRewardMicros > 0
                  ? `Claim ${formatUsdCredits(st.claimableRewardMicros)}`
                  : "Up to date"
            })
          })
        ]
      }),
      model.notice
        ? Alert(h, {
            color: "primary",
            attrs: { "data-testid": "swarm-xp-notice" },
            description: model.notice
          })
        : null,
      model.error
        ? Alert(h, {
            color: "danger",
            attrs: { "data-testid": "swarm-xp-error" },
            description: model.error
          })
        : null,
      SettingsNote(h, {
        text:
          "XP is permanent signed Nostr reputation (NIP-XP). Pro USD credits are a separate promotional reward (up to $25/mo, 30-day expiry) granted only from independently verified 16 KiB BEP 52 Merkle checks."
      })
    )
  }
})
