// Firm reason: 6 (Enterprise Darklit Swarm Seeding Rewards surface: centered 640px stage, 3-column obsidian KPI strip, flat InlinePair model & grant lists, single inverted CTA, HintTriad on focus, USD-only Pro credits #14534 #14537)
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import type { DesktopIdeInvokeMethod } from "@openagentsinc/shared/electron-bridge.ts"
import {
  SwarmXpStatusSnapshotSchema,
  type SwarmXpStatusSnapshot
} from "@openagentsinc/shared/swarm-xp.ts"
import { RingGlyph } from "@openagentsinc/ui"
import { Alert, Button } from "@openagentsinc/ui/primitives"
import { SettingsRow, SettingsSection } from "@openagentsinc/ui/workbench"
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
  throw new Error("OpenAgents Desktop is required to verify seeding.")
}

/** Shortens a quest title (e.g. "Seed Qwen4-35B-A3B Q4_K_M (2026-W50)") to ≤ 3 words for InlinePair. */
const compactQuestLabel = (title: string): string => {
  const cleaned = title
    .replace(/^Seed\s+/i, "")
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .trim()
  const words = cleaned.split(/\s+/).filter(Boolean)
  if (words.length === 0) return "Weekly check"
  return words.slice(0, 2).join(" ")
}

const compactGrantTitle = (grantType: string, reason: string): string => {
  if (grantType === "swarm_seed_milestone") {
    const clean = reason.replace(/^Swarm Seeding Milestone:\s*/i, "").trim()
    return clean.split(/\s+/).slice(0, 3).join(" ") || "Seeding milestone"
  }
  if (grantType === "swarm_seed_epoch") return "Weekly stipend"
  return "Pro credit"
}

const FetchSwarmXpStatusCommand = Command.make(
  "openagents/SwarmXpFetchStatus",
  { args: {} },
  () =>
    Effect.gen(function*() {
      const res = yield* Effect.tryPromise({
        try: () =>
          defaultApiHttpBoundary.fetch("/api/xp/swarm/status", {
            credentials: "include",
            timeoutMs: 15_000
          }),
        catch: (err) => (err instanceof Error ? err.message : String(err))
      })
      if (!res.ok) {
        return SwarmXpRewardsPanelMessage.StatusFailed({
          error: "Could not load seeding rewards."
        })
      }
      const raw = yield* Effect.tryPromise({
        try: () => res.json(),
        catch: () => "Could not read rewards status."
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
          error: String(signed["error"] ?? "Could not sign seeder key.")
        })
      }
      const res = yield* Effect.tryPromise({
        try: () =>
          defaultApiHttpBoundary.fetch("/api/xp/swarm/link", {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ linkEvent: signed["linkEvent"] }),
            timeoutMs: 15_000
          }),
        catch: (err) => (err instanceof Error ? err.message : String(err))
      })
      const json = (yield* Effect.promise(() => res.json().catch(() => ({})))) as Record<
        string,
        unknown
      >
      if (!res.ok || json["ok"] !== true || !json["status"]) {
        return SwarmXpRewardsPanelMessage.ActionFailed({
          error: String(json["error"] ?? "Could not link seeder key.")
        })
      }
      const status = Schema.decodeUnknownSync(SwarmXpStatusSnapshotSchema)(json["status"])
      return SwarmXpRewardsPanelMessage.ActionSucceeded({
        notice: "Seeder key linked to this machine.",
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
          defaultApiHttpBoundary.fetch("/api/xp/swarm/challenge", {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ seederPubkey, btmh }),
            timeoutMs: 15_000
          }),
        catch: (err) => (err instanceof Error ? err.message : String(err))
      })
      const chJson = (yield* Effect.promise(() => chRes.json().catch(() => ({})))) as Record<
        string,
        unknown
      >
      if (!chRes.ok || typeof chJson["challengeId"] !== "string") {
        return SwarmXpRewardsPanelMessage.ActionFailed({
          error: String(chJson["error"] ?? "Could not start seeding check.")
        })
      }
      const answered = yield* Effect.tryPromise({
        try: () => invokeDesktop("localModelAnswerSwarmXpChallenge", chJson),
        catch: (err) => (err instanceof Error ? err.message : String(err))
      })
      if (answered["ok"] !== true || !answered["answer"]) {
        return SwarmXpRewardsPanelMessage.ActionFailed({
          error: String(answered["error"] ?? "Could not read local model file.")
        })
      }
      const ans = answered["answer"] as Record<string, unknown>
      const subRes = yield* Effect.tryPromise({
        try: () =>
          defaultApiHttpBoundary.fetch("/api/xp/swarm/challenge/submit", {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              challengeId: chJson["challengeId"],
              proofs: ans["proofs"],
              responseEvent: ans["responseEvent"],
              reportedBurstMs: ans["elapsedMs"]
            }),
            timeoutMs: 15_000
          }),
        catch: (err) => (err instanceof Error ? err.message : String(err))
      })
      const subJson = (yield* Effect.promise(() => subRes.json().catch(() => ({})))) as Record<
        string,
        unknown
      >
      if (!subRes.ok || !subJson["status"]) {
        return SwarmXpRewardsPanelMessage.ActionFailed({
          error: String(subJson["error"] ?? "Seeding check failed.")
        })
      }
      const status = Schema.decodeUnknownSync(SwarmXpStatusSnapshotSchema)(subJson["status"])
      const passed = subJson["ok"] === true
      const notice = passed
        ? subJson["awardedEvent"]
          ? `Check passed and earned ${status.totalXp} XP.`
          : `Check passed in ${String(subJson["burstMs"] ?? 0)} ms.`
        : "Check failed on local model."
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
          defaultApiHttpBoundary.fetch("/api/xp/swarm/claim", {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({}),
            timeoutMs: 15_000
          }),
        catch: (err) => (err instanceof Error ? err.message : String(err))
      })
      const json = (yield* Effect.promise(() => res.json().catch(() => ({})))) as Record<
        string,
        unknown
      >
      if (!res.ok || !json["status"]) {
        return SwarmXpRewardsPanelMessage.ActionFailed({
          error: String(json["error"] ?? "Could not claim Pro credits.")
        })
      }
      const status = Schema.decodeUnknownSync(SwarmXpStatusSnapshotSchema)(json["status"])
      const grantedMicros = typeof json["grantedMicros"] === "number" ? json["grantedMicros"] : 0
      return SwarmXpRewardsPanelMessage.ActionSucceeded({
        notice:
          grantedMicros > 0
            ? `Granted ${formatUsdCredits(grantedMicros)} in Pro credits for 30 days.`
            : "No unclaimed Pro credits yet.",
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
        return $.evolve({ error: "Log in before linking a seeder key." })
      }
      return $.evolve({ busyAction: "link", error: null, notice: null }).run(
        LinkSeederKeyCommand.make({ accountId })
      )
    },
    VerifyCheckClicked: ($, { btmh }) => {
      const seederPubkey = $.model.status?.linkedSeederPubkeys[0] ?? ""
      if (!seederPubkey) {
        return $.evolve({ error: "Link a seeder key first." })
      }
      return $.evolve({ busyAction: "verify", error: null, notice: null }).run(
        VerifyCheckNowCommand.make({ seederPubkey, btmh })
      )
    },
    ClaimCreditsClicked: ($) =>
      $.evolve({ busyAction: "claim", error: null, notice: null }).run(
        ClaimSwarmCreditsCommand.make({})
      ),
    StatusLoaded: ($, { status }) =>
      $.evolve({ fetched: true, loading: false, busyAction: null, status, error: null }),
    StatusFailed: ($, { error }) =>
      $.evolve({ fetched: true, loading: false, busyAction: null, error }),
    ActionSucceeded: ($, { notice, status }) =>
      $.evolve({ loading: false, busyAction: null, status, notice, error: null }),
    ActionFailed: ($, { error }) =>
      $.evolve({ loading: false, busyAction: null, error })
  },
  view: (h, model) => {
    const st: SwarmXpStatusSnapshot | null = model.status
    const linked = (st?.linkedSeederPubkeys.length ?? 0) > 0
    const busy = model.loading || model.busyAction !== null
    const claimable = st?.claimableRewardMicros ?? 0
    const balance = st?.creditBalanceUsdMicros ?? 0
    const progressPct = Math.max(0, Math.min(100, Math.round((st?.progressRatio ?? 0) * 100)))
    const quests = st?.quests ?? []
    const grants = st?.grants ?? []

    // Single primary inverted CTA in the hero header: Link key -> Claim $X.XX -> Refresh.
    const heroPrimaryAction = !linked
      ? Button(h, {
          color: "primary",
          variant: "solid",
          size: "sm",
          disabled: busy,
          attrs: { "data-testid": "swarm-xp-link-btn" },
          onClick: SwarmXpRewardsPanelMessage.LinkKeyClicked(),
          children: model.busyAction === "link" ? "Linking" : "Link key"
        })
      : claimable > 0
        ? Button(h, {
            color: "primary",
            variant: "solid",
            size: "sm",
            disabled: busy,
            attrs: { "data-testid": "swarm-xp-claim-btn" },
            onClick: SwarmXpRewardsPanelMessage.ClaimCreditsClicked(),
            children:
              model.busyAction === "claim"
                ? "Claiming"
                : `Claim ${formatUsdCredits(claimable)}`
          })
        : Button(h, {
            color: "secondary",
            variant: "outline",
            size: "sm",
            disabled: busy,
            attrs: { "data-testid": "swarm-xp-refresh-btn" },
            onClick: SwarmXpRewardsPanelMessage.RefreshClicked(),
            children: model.loading ? "Syncing" : "Refresh"
          })

    return h.div
      .class("oa-swarm-rewards-stack")
      .attrs({ "data-testid": "swarm-xp-rewards-section" })
      .children(
        // 1. Clean Hero Header
        h.header.class("oa-swarm-rewards-header").children(
          h.div.class("oa-swarm-rewards-heading").children(
            h.h2.class("oa-swarm-rewards-title").children("Seeding rewards"),
            st ? h.span.class("oa-swarm-rewards-epoch").children(st.epoch) : null
          ),
          h.div.class("oa-swarm-rewards-actions").children(
            heroPrimaryAction
          )
        ),

        // 2. Single 3-Column Darklit KPI Card (value on top, quiet label beneath — zero label-left/info-right chasm)
        h.div.class("oa-swarm-kpi-card").children(
          h.div
            .class("oa-swarm-kpi-cell")
            .attrs({ "data-testid": "swarm-xp-level-row" })
            .children(
              h.div.class("oa-swarm-kpi-value-row").children(
                RingGlyph(h, {
                  size: 12,
                  ...(st && st.totalXp > 0 ? { state: "semantic", tone: "ok" } : { state: "idle" })
                }),
                h.span
                  .class("oa-swarm-kpi-value")
                  .children(st ? `Level ${st.level}` : model.loading ? "Loading" : "Level 0")
              ),
              h.span
                .class("oa-swarm-kpi-label")
                .children(
                  st
                    ? st.nextLevelThresholdXp > st.totalXp
                      ? `${st.totalXp} / ${st.nextLevelThresholdXp} XP`
                      : `${st.totalXp} XP`
                    : "0 XP"
                ),
              h.div.class("oa-swarm-kpi-meter").children(
                h.div
                  .class("oa-swarm-kpi-meter-fill")
                  .attr("style", `width: ${progressPct}%`)
              )
            ),
          h.div
            .class("oa-swarm-kpi-cell")
            .attrs({ "data-testid": "swarm-xp-credits-row" })
            .children(
              h.div.class("oa-swarm-kpi-value-row").children(
                claimable > 0
                  ? RingGlyph(h, { size: 12, state: "semantic", tone: "warn" })
                  : balance > 0
                    ? RingGlyph(h, { size: 12, state: "semantic", tone: "ok" })
                    : null,
                h.span.class("oa-swarm-kpi-value").children(formatUsdCredits(balance))
              ),
              h.span
                .class("oa-swarm-kpi-label")
                .children(claimable > 0 ? `${formatUsdCredits(claimable)} ready` : "Pro credits")
            ),
          h.div.class("oa-swarm-kpi-cell").children(
            h.div.class("oa-swarm-kpi-value-row").children(
              h.span
                .class("oa-swarm-kpi-value")
                .children(st ? formatUsdCredits(st.monthlyEarnedMicros) : "$0.00"),
              h.span
                .class("oa-swarm-kpi-cap")
                .children(`/ ${st ? formatUsdCredits(st.monthlyCapMicros) : "$25.00"}`)
            ),
            h.span.class("oa-swarm-kpi-label").children("Earned this month")
          )
        ),

        // 3. Single-sentence status/error line (only shown when active)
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

        // 4. Active Seeded Models (flat Darklit rows with two-tone InlinePair + quiet ghost Verify action)
        quests.length > 0
          ? SettingsSection(h, {
              key: "swarm-xp-models-section",
              title: "Seeded models",
              testId: "swarm-xp-models-section",
              rows: quests.map((q, index) =>
                SettingsRow(h, {
                  key: `swarm-xp-quest-${q.questId}`,
                  ring: q.awarded
                    ? { state: "semantic", tone: "ok" }
                    : { state: "idle" },
                  pair: {
                    primary: compactQuestLabel(q.title),
                    muted: q.awarded
                      ? `Awarded · +${q.awardXp} XP`
                      : `${q.passCount}/${q.minPasses} checks · +${q.awardXp} XP`
                  },
                  hint: {
                    id: `swarm-xp-hint-quest-${index}`,
                    name: "Model check",
                    sentence: "Verifies local model blocks to earn seeding XP."
                  },
                  testId: index === 0 ? "swarm-xp-quest-row" : `swarm-xp-quest-row-${index}`,
                  control: Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    disabled: busy || !linked,
                    attrs: {
                      "data-testid": index === 0 ? "swarm-xp-verify-btn" : `swarm-xp-verify-btn-${index}`
                    },
                    onClick: SwarmXpRewardsPanelMessage.VerifyCheckClicked({ btmh: q.btmh }),
                    children: model.busyAction === "verify" ? "Checking" : "Verify"
                  })
                })
              )
            })
          : null,

        // 5. Recent USD Credit Grants (appears automatically once credits are claimed)
        grants.length > 0
          ? SettingsSection(h, {
              key: "swarm-xp-grants-section",
              title: "Recent grants",
              testId: "swarm-xp-grants-section",
              rows: grants.slice(0, 5).map((g) =>
                SettingsRow(h, {
                  key: `swarm-xp-grant-${g.grantId}`,
                  ring: g.revoked
                    ? { state: "semantic", tone: "alert" }
                    : { state: "semantic", tone: "ok" },
                  pair: {
                    primary: compactGrantTitle(g.grantType, g.reason),
                    muted: g.revoked
                      ? "Revoked"
                      : `+${formatUsdCredits(g.amountMicros)} · 30 days`
                  }
                })
              )
            })
          : null,

        // 6. Machine Identity & Sync (clean InlinePair rows directly on #000000)
        SettingsSection(h, {
          key: "swarm-xp-machine-section",
          title: "Machine",
          testId: "swarm-xp-machine-section",
          rows: [
            SettingsRow(h, {
              key: "swarm-xp-key-row",
              ring: linked ? { state: "semantic", tone: "ok" } : { state: "idle" },
              pair: {
                primary: "Seeder key",
                muted: linked ? st!.linkedSeederPubkeys[0]!.slice(0, 12) : "Not linked"
              },
              hint: {
                id: "swarm-xp-hint-key",
                name: "Seeder key",
                sentence: "Links this machine to your seeding progress."
              },
              testId: "swarm-xp-key-row",
              control: linked
                ? Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    disabled: true,
                    attrs: { "data-testid": "swarm-xp-link-btn" },
                    children: "Linked"
                  })
                : undefined
            }),
            SettingsRow(h, {
              key: "swarm-xp-awards-row",
              ring:
                st && st.verifiedAwardsCount > 0
                  ? { state: "semantic", tone: "ok" }
                  : { state: "idle" },
              pair: {
                primary: "Verified awards",
                muted: st
                  ? st.verifiedAwardsCount === 0
                    ? "None yet"
                    : `${st.verifiedAwardsCount} verified`
                  : "None yet"
              },
              hint: {
                id: "swarm-xp-hint-awards",
                name: "Awards",
                sentence: "Signed weekly seeding awards counted toward Pro credits."
              },
              control:
                linked && claimable > 0
                  ? Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "xs",
                      disabled: busy,
                      attrs: { "data-testid": "swarm-xp-refresh-btn" },
                      onClick: SwarmXpRewardsPanelMessage.RefreshClicked(),
                      children: model.loading ? "Syncing" : "Refresh"
                    })
                  : undefined
            })
          ]
        })
      )
  }
})
