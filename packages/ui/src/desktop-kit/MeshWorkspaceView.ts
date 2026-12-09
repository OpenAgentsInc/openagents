import type { Html } from "effect/ui/html"
import { ExecutionRail, type RailStep, type RailStepState } from "../ExecutionRail.ts"
import {
  Alert,
  Button,
  ButtonLink,
  CodeBlock,
  CopyButton,
  InlinePair,
  Input,
  RingGlyph,
  Row,
  RowList,
  SegmentedControl,
  Select,
  Slider,
  Switch,
  Textarea
} from "../primitives/index.ts"
import {
  SplineGraph,
  SplineGraphInspector,
  type SplineGraphEdge,
  type SplineGraphNode,
  type SplineGraphState
} from "../SplineGraph.ts"
import type { AlertColor, UiSlot } from "../types.ts"
import { SettingsSection } from "../workbench/SettingsSection.ts"

/**
 * Core v1.0 Model Mesh tabs (USD credits + NIP-XP only).
 * An optional 7th tab mounts strictly when the host passes `walletSlot`.
 */
export type MeshWorkspaceCoreTab =
  | "earn"
  | "network"
  | "playground"
  | "forge"
  | "api"
  | "credits"

export type MeshWorkspaceTab = MeshWorkspaceCoreTab | "wallet"

export type MeshNetworkSubView = "graph" | "swarm" | "fleets"

export type MeshForgeFilter = "all" | "running" | "done" | "failed"

export type MeshPrivacyTier =
  | "auto"
  | "private"
  | "hardened-os"
  | "bare-metal"
  | "tee"

export type MeshForgeMode = "Surgical LoRA" | "JSONL Fine-Tune"

export type MeshForgeStatus = "queued" | "running" | "done" | "failed"

export interface MeshOverviewModelItem {
  readonly id: string
  readonly name: string
  readonly detail: string
  readonly hint?: string | undefined
}

export interface MeshPublicOverview {
  readonly onlineNodes: number
  readonly seededModels: number
  readonly supportedModels: ReadonlyArray<MeshOverviewModelItem>
}

export interface MeshWorkspaceNotice {
  readonly tone?: AlertColor | undefined
  readonly text: string
}

export interface MeshEarnClassItem {
  readonly id: string
  readonly label: string
  readonly level: number
  readonly metric: string
  readonly hint: string
  readonly enabled: boolean
  readonly disabled?: boolean | undefined
}

export interface MeshActivityTick {
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly age: string
  readonly state: "done" | "running" | "waiting" | "failed" | "pending"
  readonly receipt?: string | undefined
}

export interface MeshEarnViewData<Msg> {
  readonly earning: boolean
  readonly modeSummary?: string | undefined
  readonly todayCents: number
  readonly tierLabel: string
  readonly claimableCents: number
  readonly overallLevel: number
  readonly totalXp: number
  readonly seedingModelsCount: number
  readonly onlineNodes: number
  readonly classes: ReadonlyArray<MeshEarnClassItem>
  readonly activity: ReadonlyArray<MeshActivityTick>
  readonly expandedActivityId: string | null
  readonly togglingEarning?: boolean | undefined
  readonly claiming?: boolean | undefined
  readonly onToggleEarning?: Msg | undefined
  readonly onClaimRewards?: Msg | undefined
  readonly onToggleClass?: ((id: string, checked: boolean) => Msg) | undefined
  readonly onToggleActivity?: ((id: string) => Msg) | undefined
}

export interface MeshNetworkNodeMeta {
  readonly id: string
  readonly name: string
  readonly ringState?: "person" | "semantic" | "working" | "idle" | "active" | undefined
  readonly ringTone?: "ok" | "warn" | "alert" | "info" | undefined
  readonly bullets: ReadonlyArray<string>
  readonly summary: string
  readonly actionLabel?: string | undefined
  readonly details: ReadonlyArray<{ readonly label: string; readonly value: string }>
}

export interface MeshSwarmModelItem {
  readonly id: string
  readonly name: string
  readonly size: string
  readonly seeders: number
  readonly seeding: boolean
  readonly busy?: boolean | undefined
}

export interface MeshFleetDeviceItem {
  readonly id: string
  readonly name: string
  readonly detail: string
  readonly tone?: "ok" | "info" | "warn" | "alert" | undefined
  readonly state?: "semantic" | "working" | "idle" | undefined
  readonly hint?: string | undefined
}

export interface MeshNetworkViewData<Msg> {
  readonly subView: MeshNetworkSubView
  readonly onSubViewChange?: ((sub: MeshNetworkSubView) => Msg) | undefined
  readonly summaryPrimary: string
  readonly summaryMuted: string
  readonly nodes: ReadonlyArray<SplineGraphNode>
  readonly edges: ReadonlyArray<SplineGraphEdge>
  readonly rootId?: string | null | undefined
  readonly running?: boolean | undefined
  readonly graphState: SplineGraphState
  readonly graphDetailsOpen: boolean
  readonly nodeMeta: Readonly<Record<string, MeshNetworkNodeMeta>>
  readonly onGraphStateChange: (state: SplineGraphState) => Msg
  readonly onGraphDetailsOpenChange?: ((open: boolean) => Msg) | undefined
  readonly onNodeAction?: ((id: string) => Msg) | undefined
  readonly swarm: ReadonlyArray<MeshSwarmModelItem>
  readonly swarmCanSeed?: boolean | undefined
  readonly onToggleSwarmSeed?: ((id: string) => Msg) | undefined
  readonly installDesktopHref?: string | undefined
  readonly onInstallDesktop?: Msg | undefined
  readonly fleetTitle?: string | undefined
  readonly fleetStatusMuted?: string | undefined
  readonly fleetSynced?: boolean | undefined
  readonly syncingFleet?: boolean | undefined
  readonly onSyncFleet?: Msg | undefined
  readonly fleetDevices: ReadonlyArray<MeshFleetDeviceItem>
  readonly pairing?: boolean | undefined
  readonly pairingCode?: string | null | undefined
  readonly onPairDevice?: Msg | undefined
  readonly onDismissPairingCode?: Msg | undefined
}

export interface MeshPlaygroundModelOption {
  readonly value: string
  readonly label: string
}

export interface MeshPlaygroundViewData<Msg> {
  readonly models: ReadonlyArray<MeshPlaygroundModelOption>
  readonly model: string
  readonly tier: MeshPrivacyTier
  readonly temperature: number
  readonly maxTokens: number
  readonly prompt: string
  readonly output: string
  readonly running?: boolean | undefined
  readonly error?: string | null | undefined
  readonly telemetrySummary?: string | undefined
  readonly codeOpen: boolean
  readonly codeSnippet?: string | undefined
  readonly onModelChange?: ((value: string) => Msg) | undefined
  readonly onTierChange?: ((value: MeshPrivacyTier) => Msg) | undefined
  readonly onTemperatureChange?: ((value: number) => Msg) | undefined
  readonly onMaxTokensChange?: ((value: number) => Msg) | undefined
  readonly onPromptChange?: ((value: string) => Msg) | undefined
  readonly onRun?: Msg | undefined
  readonly onToggleCode?: Msg | undefined
}

export interface MeshForgeStageItem {
  readonly id: string
  readonly title: string
  readonly state: RailStepState
  readonly summary?: string | undefined
}

export interface MeshForgeJobItem {
  readonly id: string
  readonly name: string
  readonly baseModel: string
  readonly mode: MeshForgeMode
  readonly status: MeshForgeStatus
  readonly tokens: string
  readonly epochs: number
  readonly created: string
  readonly manifest: string
  readonly stages?: ReadonlyArray<MeshForgeStageItem> | undefined
}

export interface MeshForgeViewData<Msg> {
  readonly filter: MeshForgeFilter
  readonly jobs: ReadonlyArray<MeshForgeJobItem>
  readonly selectedJobId: string | null
  readonly newJobOpen: boolean
  readonly newJobName: string
  readonly newJobMode: MeshForgeMode
  readonly newJobBaseModel?: string | undefined
  readonly baseModels?: ReadonlyArray<MeshPlaygroundModelOption> | undefined
  readonly creating?: boolean | undefined
  readonly onFilterChange?: ((filter: MeshForgeFilter) => Msg) | undefined
  readonly onSelectJob?: ((id: string) => Msg) | undefined
  readonly onToggleNewJob?: Msg | undefined
  readonly onNewJobNameChange?: ((value: string) => Msg) | undefined
  readonly onNewJobModeChange?: ((mode: MeshForgeMode) => Msg) | undefined
  readonly onNewJobBaseModelChange?: ((value: string) => Msg) | undefined
  readonly onCreateJob?: Msg | undefined
  readonly onTestJob?: ((id: string) => Msg) | undefined
}

export interface MeshApiKeyItem {
  readonly id: string
  readonly label: string
  readonly prefix: string
  readonly minTier: MeshPrivacyTier
  readonly lastUsedLabel?: string | undefined
  readonly revoked?: boolean | undefined
  readonly busy?: boolean | undefined
}

export interface MeshNewlyMintedKey {
  readonly secret: string
  readonly label?: string | undefined
}

export interface MeshApiViewData<Msg> {
  readonly baseUrl: string
  readonly keys: ReadonlyArray<MeshApiKeyItem>
  readonly newlyMintedKey?: MeshNewlyMintedKey | null | undefined
  readonly defaultMinTier: MeshPrivacyTier
  readonly creatingKey?: boolean | undefined
  readonly rotatingKeyId?: string | null | undefined
  readonly revokingKeyId?: string | null | undefined
  readonly sdkModelId: string
  readonly sdkSnippet?: string | undefined
  readonly onCreateKey?: Msg | undefined
  readonly onRotateKey?: ((keyId: string) => Msg) | undefined
  readonly onRevokeKey?: ((keyId: string) => Msg) | undefined
  readonly onDefaultMinTierChange?: ((tier: MeshPrivacyTier) => Msg) | undefined
  readonly onKeyMinTierChange?: ((keyId: string, tier: MeshPrivacyTier) => Msg) | undefined
  readonly onDismissNewlyMintedKey?: Msg | undefined
}

export interface MeshLedgerEntry {
  readonly id: string
  readonly label: string
  readonly detail?: string | undefined
  readonly amount: string
  readonly age: string
}

export interface MeshPaymentMethod {
  readonly label: string
  readonly detail: string
}

export interface MeshCreditsViewData<Msg> {
  readonly balanceCents: number
  readonly paymentMethod?: MeshPaymentMethod | null | undefined
  readonly ledger: ReadonlyArray<MeshLedgerEntry>
  readonly addingCents?: number | null | undefined
  readonly topUpPresets?: ReadonlyArray<number> | undefined
  readonly onAddCredits?: ((cents: number) => Msg) | undefined
}

export interface MeshWorkspaceViewOptions<Msg> {
  readonly authenticated: boolean
  readonly tab: MeshWorkspaceTab
  readonly onTabChange?: ((tab: MeshWorkspaceTab) => Msg) | undefined
  /** Public overview data used when `authenticated` is `false`. */
  readonly overview?: MeshPublicOverview | undefined
  readonly loginHref?: string | undefined
  readonly onLogin?: Msg | undefined
  /** Authenticated header summary. */
  readonly onlineNodes: number
  readonly balanceCents: number
  readonly earning: boolean
  /** Tab data (required when `authenticated` is `true`). */
  readonly earn?: MeshEarnViewData<Msg> | undefined
  readonly network?: MeshNetworkViewData<Msg> | undefined
  readonly playground?: MeshPlaygroundViewData<Msg> | undefined
  readonly forge?: MeshForgeViewData<Msg> | undefined
  readonly api?: MeshApiViewData<Msg> | undefined
  readonly credits?: MeshCreditsViewData<Msg> | undefined
  /**
   * Optional 7th tab slot mounted ONLY when provided by the caller.
   * Omitting this keeps default v1.0 UI strictly USD credits + NIP-XP only.
   */
  readonly walletSlot?: UiSlot<Msg> | undefined
  readonly walletTabLabel?: string | undefined
  /** Optional single-line notice / status alert. */
  readonly notice?: string | MeshWorkspaceNotice | null | undefined
  readonly onDismissNotice?: Msg | undefined
  readonly testId?: string | undefined
}

export const formatMeshUsd = (cents: number): string => `$${(cents / 100).toFixed(2)}`

export const meshPrivacyTierLabel = (tier: MeshPrivacyTier): string => {
  switch (tier) {
    case "auto":
      return "Auto mesh"
    case "private":
      return "Private fleet"
    case "hardened-os":
      return "Tier 2 Hardened OS"
    case "bare-metal":
      return "Tier 3 Bare metal"
    case "tee":
      return "Tier 4 Confidential GPU"
  }
}

type UpTo4<T> =
  | readonly []
  | readonly [T]
  | readonly [T, T]
  | readonly [T, T, T]
  | readonly [T, T, T, T]

const clampBullets = (bullets: ReadonlyArray<string>): UpTo4<string> => {
  const b0 = bullets[0]
  const b1 = bullets[1]
  const b2 = bullets[2]
  const b3 = bullets[3]
  if (b0 === undefined) return []
  if (b1 === undefined) return [b0]
  if (b2 === undefined) return [b0, b1]
  if (b3 === undefined) return [b0, b1, b2]
  return [b0, b1, b2, b3]
}

const joinSummaryAge = (summary: string, age: string): string =>
  summary.includes("·") ? `${summary}, ${age}` : `${summary} · ${age}`

const normalizeNotice = (
  notice: string | MeshWorkspaceNotice | null | undefined
): { readonly tone: AlertColor; readonly text: string } | null => {
  if (notice === null || notice === undefined) return null
  if (typeof notice === "string") {
    return notice.trim().length > 0 ? { tone: "success", text: notice } : null
  }
  return notice.text.trim().length > 0
    ? { tone: notice.tone ?? "success", text: notice.text }
    : null
}

const defaultCurlSnippet = (
  baseUrl: string,
  model: string,
  tier: MeshPrivacyTier,
  temperature: number,
  maxTokens: number,
  prompt: string
): string => {
  const escapedPrompt = prompt.slice(0, 64).replaceAll("\\", "\\\\").replaceAll("\"", "\\\"").replaceAll("\n", " ")
  return (
    `curl ${baseUrl}/chat/completions \\\n` +
    `  -H "Authorization: Bearer $OPENAGENTS_API_KEY" \\\n` +
    `  -H "Content-Type: application/json" \\\n` +
    `  -d '{\n` +
    `    "model": "${model}@tier:${tier}",\n` +
    `    "temperature": ${temperature},\n` +
    `    "max_tokens": ${maxTokens},\n` +
    `    "messages": [{"role": "user", "content": "${escapedPrompt}"}]\n` +
    `  }'`
  )
}

const defaultSdkSnippet = (
  baseUrl: string,
  modelId: string,
  minTier: MeshPrivacyTier
): string =>
  `import OpenAI from "openai"\n\n` +
  `const client = new OpenAI({\n` +
  `  apiKey: process.env.OPENAGENTS_API_KEY,\n` +
  `  baseURL: "${baseUrl}"\n` +
  `})\n\n` +
  `const res = await client.chat.completions.create({\n` +
  `  model: "${modelId}@tier:${minTier}",\n` +
  `  messages: [{ role: "user", content: "Hello mesh" }]\n` +
  `})`

const deriveForgeStages = (job: MeshForgeJobItem): ReadonlyArray<MeshForgeStageItem> => {
  if (job.stages !== undefined && job.stages.length > 0) return job.stages
  return [
    {
      id: "st-1",
      title: "Dataset check",
      state: job.status === "queued" ? "pending" : "done",
      summary: "Validated JSONL"
    },
    {
      id: "st-2",
      title: "Adapter train",
      state: job.status === "queued"
        ? "pending"
        : job.status === "running"
          ? "running"
          : job.status === "failed"
            ? "failed"
            : "done",
      summary: `${job.epochs} epochs`
    },
    {
      id: "st-3",
      title: "Sign manifest",
      state: job.status === "done" ? "done" : "pending",
      summary: job.manifest
    }
  ]
}

const emptyRow = <Msg>(
  h: Html.H<Msg>,
  testId: string,
  primary: string,
  muted?: string | undefined,
  action?: UiSlot<Msg> | undefined
) =>
  h.div
    .attrs({ "data-testid": testId })
    .style({
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "16px",
      padding: "16px 0",
      borderTop: "1px solid var(--oa-hairline-subtle, rgba(255,255,255,0.05))"
    })
    .children(
      h.div
        .style({ display: "flex", alignItems: "center", gap: "10px", minWidth: "0" })
        .children(
          RingGlyph(h, { state: "idle", size: 12, decorative: true }),
          muted !== undefined
            ? InlinePair(h, { primary, muted, separator: "·" })
            : h.span
              .style({
                fontSize: "13px",
                color: "var(--oa-ink-muted, #78787e)"
              })
              .children(primary)
        ),
      action ?? null
    )

const pairingCodeBanner = <Msg>(
  h: Html.H<Msg>,
  code: string,
  onDismiss?: Msg | undefined
) =>
  h.div
    .attrs({ "data-testid": "mesh-pairing-code-banner" })
    .style({
      background: "var(--oa-surface-1, #0e0e11)",
      border: "1px solid var(--oa-hairline-strong, rgba(255,255,255,0.16))",
      borderRadius: "12px",
      padding: "14px 16px",
      display: "flex",
      flexDirection: "column",
      gap: "10px"
    })
    .children(
      h.div
        .style({
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px"
        })
        .children(
          h.div
            .style({ display: "flex", alignItems: "center", gap: "8px", minWidth: "0" })
            .children(
              RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
              InlinePair(h, {
                primary: "Pairing code",
                muted: "Enter in Desktop",
                separator: "·"
              })
            ),
          h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
            CopyButton(h, {
              key: "mesh-pairing-code-copy",
              props: {
                copyValue: code,
                label: "Copy",
                copiedLabel: "Copied",
                size: "xs",
                variant: "outline",
                color: "secondary",
                testId: "mesh-pairing-code-copy"
              }
            }),
            onDismiss !== undefined
              ? Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                onClick: onDismiss,
                attrs: { "data-testid": "mesh-pairing-code-dismiss" },
                children: "Dismiss"
              })
              : null
          )
        ),
      h.code
        .style({
          fontFamily: "var(--font-mono, ui-monospace, monospace)",
          fontSize: "12.5px",
          lineHeight: "20px",
          color: "var(--oa-ink-primary, #f5f5f7)",
          wordBreak: "break-all"
        })
        .children(code)
    )

/**
 * Stateless, data-driven Darklit Model Mesh workspace (`@openagentsinc/ui/desktop-kit`).
 *
 * - Strictly obeys `.agents/rules/01-darklit-ui.md` & `docs/design/DESIGN-BIBLE.md`.
 * - Contains zero mock data; callers supply live state and message callbacks.
 * - Default v1.0 renders 6 USD-credit / NIP-XP tabs; an optional 7th slot mounts
 *   only when `options.walletSlot` is explicitly passed.
 */
export const MeshWorkspaceView = <Msg>(
  h: Html.H<Msg>,
  options: MeshWorkspaceViewOptions<Msg>
) => {
  const hasWalletSlot = options.walletSlot !== undefined && options.walletSlot !== null
  const activeTab: MeshWorkspaceTab =
    options.tab === "wallet" && !hasWalletSlot ? "credits" : options.tab
  const notice = normalizeNotice(options.notice)

  const renderUnauthenticatedOverview = () => {
    const overview: MeshPublicOverview = options.overview ?? {
      onlineNodes: options.onlineNodes,
      seededModels: 0,
      supportedModels: []
    }

    const loginCta = options.onLogin !== undefined
      ? Button(h, {
        size: "sm",
        variant: "solid",
        color: "primary",
        onClick: options.onLogin,
        attrs: { "data-testid": "mesh-login-cta" },
        children: "Log in"
      })
      : ButtonLink(h, {
        href: options.loginHref ?? "/login?next=/mesh",
        size: "sm",
        variant: "solid",
        color: "primary",
        attrs: { "data-testid": "mesh-login-cta" },
        children: "Log in"
      })

    return h.div
      .attrs({ "data-testid": "mesh-unauthenticated-overview" })
      .style({
        maxWidth: "640px",
        width: "100%",
        margin: "0 auto",
        padding: "32px 24px 64px",
        display: "flex",
        flexDirection: "column",
        gap: "28px"
      })
      .children(
        h.div
          .style({
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "16px",
            paddingBottom: "20px",
            borderBottom: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))"
          })
          .children(
            h.div
              .style({ display: "flex", alignItems: "center", gap: "12px", minWidth: "0" })
              .children(
                RingGlyph(h, {
                  state: overview.onlineNodes > 0 ? "semantic" : "idle",
                  tone: "ok",
                  size: 14,
                  label: `${overview.onlineNodes} nodes online`
                }),
                InlinePair(h, {
                  primary: "Model Mesh",
                  muted: `${overview.onlineNodes} nodes online`,
                  separator: "·",
                  size: "body"
                })
              ),
            loginCta
          ),
        h.div
          .attrs({ "data-testid": "mesh-public-kpi-strip" })
          .style({
            display: "grid",
            gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
            gap: "12px"
          })
          .children(
            ...[
              { label: "Nodes", value: String(overview.onlineNodes), sub: "Online now" },
              { label: "Swarm", value: `${overview.seededModels} models`, sub: "Verified weights" },
              { label: "Catalog", value: `${overview.supportedModels.length} models`, sub: "Private inference" }
            ].map((tile) =>
              h.div
                .key(tile.label)
                .style({
                  background: "var(--oa-surface-1, #0e0e11)",
                  border: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))",
                  borderRadius: "12px",
                  padding: "14px 16px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "4px"
                })
                .children(
                  h.span
                    .style({ fontSize: "12px", color: "var(--oa-ink-muted, #78787e)" })
                    .children(tile.label),
                  h.span
                    .style({
                      fontSize: "20px",
                      fontWeight: "500",
                      fontVariantNumeric: "tabular-nums",
                      color: "var(--oa-ink-primary, #f5f5f7)"
                    })
                    .children(tile.value),
                  h.span
                    .style({ fontSize: "12px", color: "var(--oa-ink-muted, #78787e)" })
                    .children(tile.sub)
                )
            )
          ),
        SettingsSection(h, {
          title: "Available models",
          rows: overview.supportedModels.map((item) =>
            Row(h, {
              key: item.id,
              size: "settings",
              ring: { state: "semantic", tone: "ok", size: 10, decorative: true },
              pair: {
                primary: item.name,
                muted: item.detail,
                separator: "·"
              },
              ...(item.hint !== undefined
                ? { hint: { id: `hint-overview-${item.id}`, sentence: item.hint } }
                : {})
            })
          ),
          after: overview.supportedModels.length === 0
            ? [emptyRow(h, "mesh-overview-models-empty", "No models listed")]
            : undefined
        })
      )
  }

  const renderEarnView = () => {
    const earn = options.earn
    if (earn === undefined) {
      return h.div
        .style({ maxWidth: "640px", width: "100%", margin: "0 auto", padding: "32px 24px" })
        .children(emptyRow(h, "mesh-earn-empty", "No earn state"))
    }

    const activeClasses = earn.classes.filter((c) => c.enabled).length
    const items: ReadonlyArray<RailStep<Msg>> = earn.activity.map((tick) => ({
      id: tick.id,
      title: tick.title,
      state: tick.state,
      summary: joinSummaryAge(tick.summary, tick.age),
      expanded: tick.receipt !== undefined ? earn.expandedActivityId === tick.id : undefined,
      details: tick.receipt !== undefined
        ? h.div
          .style({
            fontFamily: "var(--font-mono, ui-monospace, monospace)",
            fontSize: "12px",
            color: "var(--oa-ink-muted, #78787e)",
            padding: "6px 0"
          })
          .children(tick.receipt)
        : undefined
    }))

    return h.div
      .attrs({ "data-testid": "mesh-tab-earn" })
      .style({
        maxWidth: "640px",
        width: "100%",
        margin: "0 auto",
        padding: "32px 24px 64px",
        display: "flex",
        flexDirection: "column",
        gap: "28px"
      })
      .children(
        h.div
          .style({
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "16px",
            paddingBottom: "20px",
            borderBottom: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))"
          })
          .children(
            h.div
              .style({ display: "flex", alignItems: "center", gap: "12px", minWidth: "0" })
              .children(
                RingGlyph(h, {
                  state: earn.earning ? "working" : "idle",
                  size: 14,
                  label: earn.earning ? "Earning" : "Paused"
                }),
                InlinePair(h, {
                  primary: earn.earning ? "Earning" : "Paused",
                  muted: earn.modeSummary ?? `Owner-first, ${activeClasses} classes`,
                  separator: "·",
                  size: "body"
                })
              ),
            h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
              earn.claimableCents > 0
                ? Button(h, {
                  size: "sm",
                  variant: "outline",
                  color: "secondary",
                  loading: earn.claiming === true,
                  onClick: earn.onClaimRewards,
                  attrs: { "data-testid": "mesh-earn-claim" },
                  children: `Claim ${formatMeshUsd(earn.claimableCents)}`
                })
                : null,
              Button(h, {
                size: "sm",
                variant: "solid",
                color: "primary",
                loading: earn.togglingEarning === true,
                onClick: earn.onToggleEarning,
                attrs: { "data-testid": "mesh-earn-toggle" },
                children: earn.earning ? "Pause" : "Start earning"
              })
            )
          ),
        h.div
          .attrs({ "data-testid": "mesh-earn-kpi-strip" })
          .style({
            display: "grid",
            gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
            gap: "12px"
          })
          .children(
            ...[
              { label: "Today", value: formatMeshUsd(earn.todayCents), sub: earn.tierLabel },
              { label: "Level", value: `Lv ${earn.overallLevel}`, sub: `${earn.totalXp} XP` },
              { label: "Swarm", value: `${earn.seedingModelsCount} models`, sub: `${earn.onlineNodes} online` }
            ].map((tile) =>
              h.div
                .key(tile.label)
                .style({
                  background: "var(--oa-surface-1, #0e0e11)",
                  border: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))",
                  borderRadius: "12px",
                  padding: "14px 16px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "4px"
                })
                .children(
                  h.span
                    .style({ fontSize: "12px", color: "var(--oa-ink-muted, #78787e)" })
                    .children(tile.label),
                  h.span
                    .style({
                      fontSize: "20px",
                      fontWeight: "500",
                      fontVariantNumeric: "tabular-nums",
                      color: "var(--oa-ink-primary, #f5f5f7)"
                    })
                    .children(tile.value),
                  h.span
                    .style({ fontSize: "12px", color: "var(--oa-ink-muted, #78787e)" })
                    .children(tile.sub)
                )
            )
          ),
        SettingsSection(h, {
          title: "Workloads",
          rows: earn.classes.map((item) =>
            Row(h, {
              key: item.id,
              size: "settings",
              ring: {
                state: item.enabled && earn.earning ? "semantic" : "idle",
                tone: "ok",
                size: 10,
                decorative: true
              },
              pair: {
                primary: item.label,
                muted: `Lv ${item.level}, ${item.metric}`,
                separator: "·"
              },
              hint: { id: `hint-mesh-earn-${item.id}`, sentence: item.hint },
              control: Switch(h, {
                checked: item.enabled,
                disabled: item.disabled,
                ariaLabel: item.label,
                onCheckedChange: (checked) => earn.onToggleClass?.(item.id, checked)
              })
            })
          ),
          after: earn.classes.length === 0
            ? [emptyRow(h, "mesh-earn-workloads-empty", "No workloads")]
            : undefined
        }),
        SettingsSection(h, {
          title: "Activity",
          rows: [],
          after: items.length > 0
            ? [
              ExecutionRail(h, {
                items,
                label: "Recent payouts",
                onToggle: earn.onToggleActivity
                  ? (id) => earn.onToggleActivity!(id)
                  : undefined
              })
            ]
            : [emptyRow(h, "mesh-earn-activity-empty", "No activity yet")]
        })
      )
  }

  const renderNetworkView = () => {
    const network = options.network
    if (network === undefined) {
      return h.div
        .style({ maxWidth: "640px", width: "100%", margin: "0 auto", padding: "32px 24px" })
        .children(emptyRow(h, "mesh-network-empty", "No network data"))
    }

    const selectedId = network.graphState.selectedId
    const selectedMeta = selectedId !== null ? network.nodeMeta[selectedId] : undefined

    return h.div
      .attrs({ "data-testid": "mesh-tab-network" })
      .style({
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column"
      })
      .children(
        h.div
          .style({
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "14px 24px",
            borderBottom: "1px solid var(--oa-hairline-subtle, rgba(255,255,255,0.05))"
          })
          .children(
            SegmentedControl(h, {
              key: "mesh-network-subview",
              value: network.subView,
              size: "sm",
              ariaLabel: "Network view",
              options: [
                { value: "graph", label: "Graph" },
                { value: "swarm", label: "Swarm" },
                { value: "fleets", label: "Fleets" }
              ],
              onChange: (value) => network.onSubViewChange?.(value as MeshNetworkSubView)
            }),
            InlinePair(h, {
              primary: network.summaryPrimary,
              muted: network.summaryMuted,
              separator: "·"
            })
          ),
        network.subView === "graph"
          ? network.nodes.length === 0
            ? h.div
              .style({
                maxWidth: "640px",
                width: "100%",
                margin: "0 auto",
                padding: "32px 24px 64px",
                display: "flex",
                flexDirection: "column",
                gap: "20px"
              })
              .children(
                emptyRow(
                  h,
                  "mesh-network-graph-empty",
                  "No paired workstations",
                  "Pair Desktop to join",
                  Button(h, {
                    size: "sm",
                    variant: "solid",
                    color: "primary",
                    loading: network.pairing === true,
                    onClick: network.onPairDevice,
                    attrs: { "data-testid": "mesh-pair-device-cta" },
                    children: "Pair device"
                  })
                ),
                network.pairingCode
                  ? pairingCodeBanner(h, network.pairingCode, network.onDismissPairingCode)
                  : null
              )
            : h.div
              .style({
                flex: "1",
                minHeight: "520px",
                padding: "16px 24px",
                display: "flex"
              })
              .children(
                SplineGraph(h, {
                  label: "Model Mesh",
                  nodes: network.nodes,
                  edges: network.edges,
                  rootId: network.rootId ?? network.nodes[0]?.id ?? null,
                  layout: "radial",
                  running: network.running ?? options.earning,
                  state: network.graphState,
                  onState: network.onGraphStateChange,
                  inspector: selectedId !== null && selectedMeta !== undefined
                    ? SplineGraphInspector(h, {
                      key: `inspect-${selectedId}`,
                      card: {
                        name: selectedMeta.name,
                        ring: {
                          state: selectedMeta.ringState ??
                            (selectedId === network.rootId ? "person" : "semantic"),
                          tone: selectedMeta.ringTone ?? "ok",
                          size: 12
                        },
                        bullets: clampBullets(selectedMeta.bullets),
                        summary: selectedMeta.summary,
                        ...(selectedMeta.actionLabel !== undefined
                          ? {
                            action: {
                              label: selectedMeta.actionLabel,
                              onPress: network.onNodeAction?.(selectedId)
                            }
                          }
                          : {})
                      },
                      details: selectedMeta.details,
                      detailsOpen: network.graphDetailsOpen,
                      onDetailsOpen: network.onGraphDetailsOpenChange
                    })
                    : undefined
                })
              )
          : network.subView === "swarm"
            ? h.div
              .style({
                maxWidth: "640px",
                width: "100%",
                margin: "0 auto",
                padding: "28px 24px 64px",
                display: "flex",
                flexDirection: "column",
                gap: "24px"
              })
              .children(
                network.swarmCanSeed === false
                  ? h.div
                    .attrs({ "data-testid": "mesh-swarm-desktop-cta" })
                    .style({
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "16px",
                      paddingBottom: "16px",
                      borderBottom: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))"
                    })
                    .children(
                      InlinePair(h, {
                        primary: "Desktop seeder",
                        muted: "Install Desktop to seed",
                        separator: "·",
                        size: "body"
                      }),
                      network.onInstallDesktop !== undefined
                        ? Button(h, {
                          size: "sm",
                          variant: "solid",
                          color: "primary",
                          onClick: network.onInstallDesktop,
                          children: "Install Desktop"
                        })
                        : ButtonLink(h, {
                          href: network.installDesktopHref ?? "/download",
                          size: "sm",
                          variant: "solid",
                          color: "primary",
                          children: "Install Desktop"
                        })
                    )
                  : null,
                SettingsSection(h, {
                  title: "Pinned models",
                  rows: network.swarm.map((item) =>
                    Row(h, {
                      key: item.id,
                      size: "settings",
                      ring: {
                        state: item.seeding ? "semantic" : "idle",
                        tone: "ok",
                        size: 10,
                        decorative: true
                      },
                      pair: {
                        primary: item.name,
                        muted: `${item.size}, ${item.seeders} seeders`,
                        separator: "·"
                      },
                      control: network.swarmCanSeed === false
                        ? undefined
                        : Button(h, {
                          size: "xs",
                          variant: "ghost",
                          color: "secondary",
                          loading: item.busy === true,
                          onClick: network.onToggleSwarmSeed
                            ? () => network.onToggleSwarmSeed!(item.id)
                            : undefined,
                          children: item.seeding ? "Seeding" : "Seed"
                        })
                    })
                  ),
                  after: network.swarm.length === 0
                    ? [emptyRow(h, "mesh-network-swarm-empty", "No swarm models")]
                    : undefined
                })
              )
            : h.div
              .style({
                maxWidth: "640px",
                width: "100%",
                margin: "0 auto",
                padding: "28px 24px 64px",
                display: "flex",
                flexDirection: "column",
                gap: "24px"
              })
              .children(
                network.fleetDevices.length === 0
                  ? emptyRow(
                    h,
                    "mesh-network-fleets-empty",
                    "No paired workstations",
                    "Pair Desktop to sync",
                    Button(h, {
                      size: "sm",
                      variant: "solid",
                      color: "primary",
                      loading: network.pairing === true,
                      onClick: network.onPairDevice,
                      attrs: { "data-testid": "mesh-fleets-pair-cta" },
                      children: "Pair device"
                    })
                  )
                  : h.div
                    .style({
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "16px",
                      paddingBottom: "16px",
                      borderBottom: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))"
                    })
                    .children(
                      InlinePair(h, {
                        primary: network.fleetTitle ?? "Private fleet",
                        muted: network.fleetStatusMuted ??
                          (network.fleetSynced ? "Up to date" : `${network.fleetDevices.length} online`),
                        separator: "·",
                        size: "body"
                      }),
                      h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
                        network.onPairDevice !== undefined
                          ? Button(h, {
                            size: "sm",
                            variant: "ghost",
                            color: "secondary",
                            loading: network.pairing === true,
                            onClick: network.onPairDevice,
                            attrs: { "data-testid": "mesh-fleets-pair-secondary" },
                            children: "Pair device"
                          })
                          : null,
                        Button(h, {
                          size: "sm",
                          variant: "solid",
                          color: "primary",
                          loading: network.syncingFleet === true,
                          onClick: network.onSyncFleet,
                          attrs: { "data-testid": "mesh-fleet-sync-cta" },
                          children: network.fleetSynced ? "Verified" : "Sync delta"
                        })
                      )
                    ),
                network.pairingCode
                  ? pairingCodeBanner(h, network.pairingCode, network.onDismissPairingCode)
                  : null,
                network.fleetDevices.length > 0
                  ? SettingsSection(h, {
                    title: "Private fleet",
                    rows: network.fleetDevices.map((device) =>
                      Row(h, {
                        key: device.id,
                        size: "settings",
                        ring: {
                          state: device.state ?? "semantic",
                          tone: device.tone ?? "ok",
                          size: 10,
                          decorative: true
                        },
                        pair: {
                          primary: device.name,
                          muted: device.detail,
                          separator: "·"
                        },
                        ...(device.hint !== undefined
                          ? { hint: { id: `hint-fleet-${device.id}`, sentence: device.hint } }
                          : {})
                      })
                    )
                  })
                  : null
              )
      )
  }

  const renderPlaygroundView = () => {
    const pg = options.playground
    if (pg === undefined) {
      return h.div
        .style({ maxWidth: "640px", width: "100%", margin: "0 auto", padding: "32px 24px" })
        .children(emptyRow(h, "mesh-playground-empty", "Playground unavailable"))
    }

    const selectedModel = pg.models.find((m) => m.value === pg.model)
    const modelLabel = selectedModel?.label ?? pg.model
    const apiBaseUrl = options.api?.baseUrl ?? "https://openagents.com/api/v1"
    const curlSnippet = pg.codeSnippet ??
      defaultCurlSnippet(apiBaseUrl, pg.model, pg.tier, pg.temperature, pg.maxTokens, pg.prompt)

    const isRunning = pg.running === true
    const hasError = pg.error !== null && pg.error !== undefined && pg.error.trim().length > 0
    const hasOutput = pg.output.trim().length > 0

    return h.div
      .attrs({ "data-testid": "mesh-tab-playground" })
      .style({
        maxWidth: "1080px",
        width: "100%",
        margin: "0 auto",
        padding: "24px",
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) 280px",
        gap: "24px",
        alignItems: "start"
      })
      .children(
        h.div.style({ display: "flex", flexDirection: "column", gap: "16px" }).children(
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "12px"
            })
            .children(
              InlinePair(h, {
                primary: modelLabel,
                muted: meshPrivacyTierLabel(pg.tier),
                separator: "·",
                size: "body"
              }),
              h.div.style({ display: "flex", gap: "8px" }).children(
                Button(h, {
                  size: "sm",
                  variant: "ghost",
                  color: "secondary",
                  onClick: pg.onToggleCode,
                  attrs: { "data-testid": "mesh-playground-code-toggle" },
                  children: pg.codeOpen ? "Hide code" : "Code"
                }),
                Button(h, {
                  size: "sm",
                  variant: "solid",
                  color: "primary",
                  loading: isRunning,
                  disabled: isRunning || pg.prompt.trim().length === 0,
                  onClick: pg.onRun,
                  attrs: { "data-testid": "mesh-playground-run" },
                  children: "Run"
                })
              )
            ),
          Textarea(h, {
            value: pg.prompt,
            rows: 5,
            disabled: isRunning,
            placeholder: "Enter prompt...",
            onInput: pg.onPromptChange
          }),
          h.div
            .attrs({ "data-testid": "mesh-playground-output" })
            .style({
              background: "var(--oa-surface-1, #0e0e11)",
              border: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))",
              borderRadius: "12px",
              padding: "16px",
              display: "flex",
              flexDirection: "column",
              gap: "12px"
            })
            .children(
              h.div
                .style({ display: "flex", alignItems: "center", gap: "8px" })
                .children(
                  RingGlyph(h, {
                    state: isRunning
                      ? "working"
                      : hasError
                        ? "semantic"
                        : hasOutput
                          ? "semantic"
                          : "idle",
                    tone: hasError ? "alert" : "ok",
                    size: 10,
                    decorative: true
                  }),
                  InlinePair(h, {
                    primary: isRunning
                      ? "Streaming"
                      : hasError
                        ? "Run failed"
                        : hasOutput
                          ? "Verified response"
                          : "Output",
                    muted: isRunning
                      ? (pg.telemetrySummary ?? "Live turn")
                      : hasError
                        ? pg.error!
                        : hasOutput
                          ? (pg.telemetrySummary ?? "Completed")
                          : "Ready",
                    separator: "·"
                  })
                ),
              hasOutput
                ? h.p
                  .style({
                    margin: "0",
                    fontSize: "14px",
                    lineHeight: "22px",
                    whiteSpace: "pre-wrap",
                    color: "var(--oa-ink-body, #a1a1a6)"
                  })
                  .children(pg.output)
                : isRunning
                  ? h.div
                    .attrs({ "data-testid": "mesh-playground-skeleton" })
                    .style({
                      height: "16px",
                      width: "60%",
                      borderRadius: "8px",
                      background: "var(--oa-surface-2, #141418)"
                    })
                  : !hasError
                    ? h.span
                      .style({
                        fontSize: "13px",
                        color: "var(--oa-ink-muted, #78787e)"
                      })
                      .children("Run a prompt")
                    : null
            ),
          pg.codeOpen
            ? CodeBlock(h, {
              language: "bash",
              code: curlSnippet,
              keyPrefix: "pg-curl"
            })
            : null
        ),
        h.div
          .style({
            background: "var(--oa-surface-0, #09090b)",
            border: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))",
            borderRadius: "12px",
            padding: "16px",
            display: "flex",
            flexDirection: "column",
            gap: "16px"
          })
          .children(
            h.div.style({ display: "flex", flexDirection: "column", gap: "6px" }).children(
              h.span
                .style({ fontSize: "12px", color: "var(--oa-ink-muted, #78787e)" })
                .children("Model"),
              Select(h, {
                key: "pg-model",
                props: {
                  value: pg.model,
                  size: "sm",
                  block: true,
                  ariaLabel: "Model",
                  items: pg.models
                },
                onEmit: pg.onModelChange
                  ? { Picked: ({ value }) => pg.onModelChange!(value) }
                  : undefined
              })
            ),
            h.div.style({ display: "flex", flexDirection: "column", gap: "6px" }).children(
              h.span
                .style({ fontSize: "12px", color: "var(--oa-ink-muted, #78787e)" })
                .children("Privacy tier"),
              Select(h, {
                key: "pg-tier",
                props: {
                  value: pg.tier,
                  size: "sm",
                  block: true,
                  ariaLabel: "Privacy tier",
                  items: [
                    { value: "auto", label: "Auto mesh" },
                    { value: "private", label: "Private fleet" },
                    { value: "hardened-os", label: "Tier 2 · Hardened OS" },
                    { value: "bare-metal", label: "Tier 3 · Bare metal" },
                    { value: "tee", label: "Tier 4 · Confidential GPU" }
                  ]
                },
                onEmit: pg.onTierChange
                  ? { Picked: ({ value }) => pg.onTierChange!(value as MeshPrivacyTier) }
                  : undefined
              })
            ),
            Slider(h, {
              key: "pg-temp",
              label: "Temperature",
              value: pg.temperature,
              min: 0,
              max: 1.5,
              step: 0.1,
              onChange: (value) => pg.onTemperatureChange?.(value)
            }),
            Slider(h, {
              key: "pg-max-tokens",
              label: "Max tokens",
              value: pg.maxTokens,
              min: 128,
              max: 4096,
              step: 128,
              onChange: (value) => pg.onMaxTokensChange?.(value)
            })
          )
      )
  }

  const renderForgeView = () => {
    const forge = options.forge
    if (forge === undefined) {
      return h.div
        .style({ maxWidth: "640px", width: "100%", margin: "0 auto", padding: "32px 24px" })
        .children(emptyRow(h, "mesh-forge-empty", "No forge jobs"))
    }

    const filtered = forge.filter === "all"
      ? forge.jobs
      : forge.filter === "running"
        ? forge.jobs.filter((j) => j.status === "running" || j.status === "queued")
        : forge.jobs.filter((j) => j.status === forge.filter)
    const selected = filtered.find((j) => j.id === forge.selectedJobId) ?? filtered[0]

    return h.div
      .attrs({ "data-testid": "mesh-tab-forge" })
      .style({
        maxWidth: "980px",
        width: "100%",
        margin: "0 auto",
        padding: "24px",
        display: "flex",
        flexDirection: "column",
        gap: "20px"
      })
      .children(
        h.div
          .style({
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px"
          })
          .children(
            SegmentedControl(h, {
              key: "forge-filter",
              value: forge.filter,
              size: "sm",
              ariaLabel: "Job status filter",
              options: [
                { value: "all", label: "All" },
                { value: "running", label: "Running" },
                { value: "done", label: "Done" },
                { value: "failed", label: "Failed" }
              ],
              onChange: (value) => forge.onFilterChange?.(value as MeshForgeFilter)
            }),
            Button(h, {
              size: "sm",
              variant: forge.newJobOpen ? "ghost" : "solid",
              color: forge.newJobOpen ? "secondary" : "primary",
              onClick: forge.onToggleNewJob,
              attrs: { "data-testid": "mesh-forge-new-toggle" },
              children: forge.newJobOpen ? "Cancel" : "New job"
            })
          ),
        forge.newJobOpen
          ? h.div
            .attrs({ "data-testid": "mesh-forge-new-form" })
            .style({
              background: "var(--oa-surface-1, #0e0e11)",
              border: "1px solid var(--oa-hairline-strong, rgba(255,255,255,0.16))",
              borderRadius: "12px",
              padding: "16px",
              display: "flex",
              alignItems: "center",
              gap: "12px",
              flexWrap: "wrap"
            })
            .children(
              h.div.style({ flex: "1", minWidth: "200px" }).children(
                Input(h, {
                  value: forge.newJobName,
                  placeholder: "Adapter name",
                  disabled: forge.creating === true,
                  onInput: forge.onNewJobNameChange
                })
              ),
              forge.baseModels !== undefined && forge.baseModels.length > 0 && forge.newJobBaseModel !== undefined
                ? Select(h, {
                  key: "new-job-base-model",
                  props: {
                    value: forge.newJobBaseModel,
                    size: "sm",
                    ariaLabel: "Base model",
                    items: forge.baseModels
                  },
                  onEmit: forge.onNewJobBaseModelChange
                    ? { Picked: ({ value }) => forge.onNewJobBaseModelChange!(value) }
                    : undefined
                })
                : null,
              SegmentedControl(h, {
                key: "new-job-mode",
                value: forge.newJobMode,
                size: "sm",
                ariaLabel: "Training mode",
                options: [
                  { value: "Surgical LoRA", label: "Surgical LoRA" },
                  { value: "JSONL Fine-Tune", label: "JSONL Fine-Tune" }
                ],
                onChange: (value) => forge.onNewJobModeChange?.(value as MeshForgeMode)
              }),
              Button(h, {
                size: "sm",
                variant: "solid",
                color: "primary",
                loading: forge.creating === true,
                onClick: forge.onCreateJob,
                attrs: { "data-testid": "mesh-forge-queue" },
                children: "Queue"
              })
            )
          : null,
        filtered.length === 0
          ? h.div
            .style({ maxWidth: "640px", width: "100%", margin: "0 auto" })
            .children(
              emptyRow(
                h,
                "mesh-forge-empty",
                forge.jobs.length === 0 ? "No forge jobs" : "No matching jobs",
                forge.jobs.length === 0 ? "Queue a LoRA or JSONL run" : "Try another filter"
              )
            )
          : h.div
            .style({
              display: "grid",
              gridTemplateColumns: "340px minmax(0, 1fr)",
              gap: "24px",
              alignItems: "start"
            })
            .children(
              RowList(h, {
                label: "Forge jobs",
                dividers: true,
                children: filtered.map((job) =>
                  Row(h, {
                    key: job.id,
                    size: "settings",
                    selected: selected?.id === job.id,
                    ring: {
                      state: job.status === "running"
                        ? "working"
                        : job.status === "queued"
                          ? "idle"
                          : "semantic",
                      tone: job.status === "failed" ? "alert" : "ok",
                      size: 10,
                      decorative: true
                    },
                    pair: {
                      primary: job.name,
                      muted: `${job.mode}, ${job.created}`,
                      separator: "·"
                    },
                    onSelect: forge.onSelectJob?.(job.id)
                  })
                )
              }),
              selected !== undefined
                ? h.div
                  .attrs({ "data-testid": "mesh-forge-inspector" })
                  .style({
                    background: "var(--oa-surface-1, #0e0e11)",
                    border: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))",
                    borderRadius: "12px",
                    padding: "20px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "16px"
                  })
                  .children(
                    h.div
                      .style({
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "12px"
                      })
                      .children(
                        InlinePair(h, {
                          primary: selected.name,
                          muted: selected.baseModel,
                          separator: "·",
                          size: "body"
                        }),
                        forge.onTestJob !== undefined
                          ? Button(h, {
                            size: "xs",
                            variant: "ghost",
                            color: "secondary",
                            onClick: forge.onTestJob(selected.id),
                            attrs: { "data-testid": "mesh-forge-test" },
                            children: "Test"
                          })
                          : null
                      ),
                    h.div
                      .style({
                        display: "grid",
                        gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                        gap: "12px",
                        paddingTop: "12px",
                        borderTop: "1px solid var(--oa-hairline-subtle, rgba(255,255,255,0.05))"
                      })
                      .children(
                        ...[
                          ["Mode", selected.mode],
                          ["Tokens", selected.tokens],
                          ["Epochs", String(selected.epochs)],
                          ["Manifest", selected.manifest]
                        ].map(([k, v]) =>
                          h.div
                            .key(k)
                            .style({ display: "flex", flexDirection: "column", gap: "2px" })
                            .children(
                              h.span
                                .style({ fontSize: "12px", color: "var(--oa-ink-muted, #78787e)" })
                                .children(k),
                              h.span
                                .style({
                                  fontSize: "13px",
                                  color: "var(--oa-ink-primary, #f5f5f7)",
                                  fontVariantNumeric: "tabular-nums"
                                })
                                .children(v)
                            )
                        )
                      ),
                    ExecutionRail(h, {
                      label: "Job stages",
                      items: deriveForgeStages(selected)
                    })
                  )
                : null
            )
      )
  }

  const renderApiView = () => {
    const api = options.api
    if (api === undefined) {
      return h.div
        .style({ maxWidth: "640px", width: "100%", margin: "0 auto", padding: "32px 24px" })
        .children(emptyRow(h, "mesh-api-keys-empty", "No API keys"))
    }

    const activeKeys = api.keys.filter((k) => k.revoked !== true)
    const firstActiveKey = activeKeys[0]
    const primaryAction = api.onCreateKey !== undefined
      ? Button(h, {
        size: "sm",
        variant: "solid",
        color: "primary",
        loading: api.creatingKey === true,
        onClick: api.onCreateKey,
        attrs: { "data-testid": "mesh-api-create-key" },
        children: activeKeys.length === 0 ? "Create key" : "New key"
      })
      : api.onRotateKey !== undefined && firstActiveKey !== undefined
        ? Button(h, {
          size: "sm",
          variant: "solid",
          color: "primary",
          loading: api.rotatingKeyId === firstActiveKey.id || firstActiveKey.busy === true,
          onClick: api.onRotateKey(firstActiveKey.id),
          attrs: { "data-testid": "mesh-api-rotate-primary" },
          children: "Rotate key"
        })
        : null

    return h.div
      .attrs({ "data-testid": "mesh-tab-api" })
      .style({
        maxWidth: "640px",
        width: "100%",
        margin: "0 auto",
        padding: "32px 24px 64px",
        display: "flex",
        flexDirection: "column",
        gap: "24px"
      })
      .children(
        h.div
          .style({
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            paddingBottom: "16px",
            borderBottom: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))"
          })
          .children(
            InlinePair(h, {
              primary: "API Gateway",
              muted: "OpenAI-compatible",
              separator: "·",
              size: "body"
            }),
            primaryAction
          ),
        api.newlyMintedKey !== null && api.newlyMintedKey !== undefined
          ? h.div
            .attrs({ "data-testid": "mesh-api-new-secret" })
            .style({
              background: "var(--oa-surface-1, #0e0e11)",
              border: "1px solid var(--oa-hairline-strong, rgba(255,255,255,0.16))",
              borderRadius: "12px",
              padding: "14px 16px",
              display: "flex",
              flexDirection: "column",
              gap: "10px"
            })
            .children(
              h.div
                .style({
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "12px"
                })
                .children(
                  h.div
                    .style({ display: "flex", alignItems: "center", gap: "8px", minWidth: "0" })
                    .children(
                      RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
                      InlinePair(h, {
                        primary: api.newlyMintedKey.label ?? "Secret key created",
                        muted: "Shown once",
                        separator: "·"
                      })
                    ),
                  h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
                    CopyButton(h, {
                      key: "mesh-api-copy-secret",
                      props: {
                        copyValue: api.newlyMintedKey.secret,
                        label: "Copy",
                        copiedLabel: "Copied",
                        size: "xs",
                        variant: "outline",
                        color: "secondary",
                        testId: "mesh-api-copy-secret"
                      }
                    }),
                    api.onDismissNewlyMintedKey !== undefined
                      ? Button(h, {
                        size: "xs",
                        variant: "ghost",
                        color: "secondary",
                        onClick: api.onDismissNewlyMintedKey,
                        attrs: { "data-testid": "mesh-api-dismiss-secret" },
                        children: "Dismiss"
                      })
                      : null
                  )
                ),
              h.code
                .attrs({ "data-testid": "mesh-api-new-secret-value" })
                .style({
                  fontFamily: "var(--font-mono, ui-monospace, monospace)",
                  fontSize: "12.5px",
                  lineHeight: "20px",
                  color: "var(--oa-ink-primary, #f5f5f7)",
                  wordBreak: "break-all"
                })
                .children(api.newlyMintedKey.secret)
            )
          : null,
        SettingsSection(h, {
          title: "Credentials",
          rows: [
            Row(h, {
              key: "api-base",
              size: "settings",
              pair: {
                primary: "Base URL",
                muted: api.baseUrl,
                separator: "·"
              },
              control: CopyButton(h, {
                key: "api-base-copy",
                props: {
                  copyValue: api.baseUrl,
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  ariaLabel: "Copy base URL"
                }
              })
            }),
            Row(h, {
              key: "api-tier",
              size: "settings",
              pair: {
                primary: "Minimum tier",
                muted: meshPrivacyTierLabel(api.defaultMinTier),
                separator: "·"
              },
              control: api.onDefaultMinTierChange !== undefined
                ? Select(h, {
                  key: "api-tier-select",
                  props: {
                    value: api.defaultMinTier,
                    size: "xs",
                    ariaLabel: "Minimum tier",
                    items: [
                      { value: "auto", label: "Auto" },
                      { value: "private", label: "Private" },
                      { value: "hardened-os", label: "Tier 2" },
                      { value: "bare-metal", label: "Tier 3" },
                      { value: "tee", label: "Tier 4" }
                    ]
                  },
                  onEmit: {
                    Picked: ({ value }) => api.onDefaultMinTierChange!(value as MeshPrivacyTier)
                  }
                })
                : undefined
            })
          ]
        }),
        SettingsSection(h, {
          title: "API keys",
          rows: activeKeys.map((item) =>
            Row(h, {
              key: item.id,
              size: "settings",
              ring: { state: "semantic", tone: "ok", size: 10, decorative: true },
              pair: {
                primary: item.label,
                muted: `${item.prefix}••••`,
                separator: "·"
              },
              hint: {
                id: `hint-api-key-${item.id}`,
                sentence: item.lastUsedLabel !== undefined
                  ? `Last used ${item.lastUsedLabel}. ${meshPrivacyTierLabel(item.minTier)}.`
                  : `Never used. ${meshPrivacyTierLabel(item.minTier)}.`
              },
              control: h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
                api.onKeyMinTierChange !== undefined
                  ? Select(h, {
                    key: `api-key-tier-${item.id}`,
                    props: {
                      value: item.minTier,
                      size: "xs",
                      ariaLabel: `${item.label} minimum tier`,
                      items: [
                        { value: "auto", label: "Auto" },
                        { value: "private", label: "Private" },
                        { value: "hardened-os", label: "Tier 2" },
                        { value: "bare-metal", label: "Tier 3" },
                        { value: "tee", label: "Tier 4" }
                      ]
                    },
                    onEmit: {
                      Picked: ({ value }) =>
                        api.onKeyMinTierChange!(item.id, value as MeshPrivacyTier)
                    }
                  })
                  : null,
                api.onRotateKey !== undefined
                  ? Button(h, {
                    size: "xs",
                    variant: "ghost",
                    color: "secondary",
                    loading: api.rotatingKeyId === item.id || item.busy === true,
                    onClick: api.onRotateKey(item.id),
                    attrs: { "data-testid": `mesh-api-rotate-${item.id}` },
                    children: "Rotate"
                  })
                  : null,
                api.onRevokeKey !== undefined
                  ? Button(h, {
                    size: "xs",
                    variant: "ghost",
                    color: "danger",
                    loading: api.revokingKeyId === item.id || item.busy === true,
                    onClick: api.onRevokeKey(item.id),
                    attrs: { "data-testid": `mesh-api-revoke-${item.id}` },
                    children: "Revoke"
                  })
                  : null
              )
            })
          ),
          after: activeKeys.length === 0
            ? [emptyRow(h, "mesh-api-keys-empty", "No API keys", "Create a key for SDK calls")]
            : undefined
        }),
        CodeBlock(h, {
          language: "typescript",
          keyPrefix: "api-sdk",
          code: api.sdkSnippet ?? defaultSdkSnippet(api.baseUrl, api.sdkModelId, api.defaultMinTier)
        })
      )
  }

  const renderCreditsView = () => {
    const credits = options.credits
    if (credits === undefined) {
      return h.div
        .style({ maxWidth: "640px", width: "100%", margin: "0 auto", padding: "32px 24px" })
        .children(emptyRow(h, "mesh-credits-history-empty", "No credit activity"))
    }

    const secondaryPresets = credits.topUpPresets ?? [1000]
    const anyAdding = credits.addingCents !== null && credits.addingCents !== undefined

    return h.div
      .attrs({ "data-testid": "mesh-tab-credits" })
      .style({
        maxWidth: "640px",
        width: "100%",
        margin: "0 auto",
        padding: "32px 24px 64px",
        display: "flex",
        flexDirection: "column",
        gap: "24px"
      })
      .children(
        h.div
          .style({
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            paddingBottom: "16px",
            borderBottom: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))"
          })
          .children(
            h.div.style({ display: "flex", flexDirection: "column", gap: "2px" }).children(
              h.span
                .style({ fontSize: "12px", color: "var(--oa-ink-muted, #78787e)" })
                .children("Credits"),
              h.span
                .attrs({ "data-testid": "mesh-credits-balance" })
                .style({
                  fontSize: "24px",
                  fontWeight: "500",
                  fontVariantNumeric: "tabular-nums",
                  color: "var(--oa-ink-primary, #f5f5f7)"
                })
                .children(formatMeshUsd(credits.balanceCents))
            ),
            h.div.style({ display: "flex", gap: "8px" }).children(
              ...secondaryPresets
                .filter((cents) => cents !== 2500)
                .map((cents) =>
                  Button(h, {
                    key: `topup-${cents}`,
                    size: "sm",
                    variant: "ghost",
                    color: "secondary",
                    loading: credits.addingCents === cents,
                    disabled: anyAdding && credits.addingCents !== cents,
                    onClick: credits.onAddCredits?.(cents),
                    attrs: { "data-testid": `mesh-credits-add-${cents}` },
                    children: `+$${Math.round(cents / 100)}`
                  })
                ),
              Button(h, {
                size: "sm",
                variant: "solid",
                color: "primary",
                loading: credits.addingCents === 2500,
                disabled: anyAdding && credits.addingCents !== 2500,
                onClick: credits.onAddCredits?.(2500),
                attrs: { "data-testid": "mesh-credits-add-25" },
                children: "Add $25"
              })
            )
          ),
        credits.paymentMethod !== null && credits.paymentMethod !== undefined
          ? SettingsSection(h, {
            title: "Payment method",
            rows: [
              Row(h, {
                key: "card-primary",
                size: "settings",
                pair: {
                  primary: credits.paymentMethod.label,
                  muted: credits.paymentMethod.detail,
                  separator: "·"
                }
              })
            ]
          })
          : null,
        SettingsSection(h, {
          title: "History",
          rows: credits.ledger.slice(0, 12).map((entry) =>
            Row(h, {
              key: entry.id,
              size: "settings",
              pair: {
                primary: entry.label,
                muted: `${entry.amount}, ${entry.age}`,
                separator: "·"
              },
              ...(entry.detail !== undefined && entry.detail.trim().length > 0
                ? { hint: { id: `hint-led-${entry.id}`, sentence: entry.detail } }
                : {})
            })
          ),
          after: credits.ledger.length === 0
            ? [emptyRow(h, "mesh-credits-history-empty", "No credit activity")]
            : undefined
        })
      )
  }

  const navOptions: Array<{ readonly value: MeshWorkspaceTab; readonly label: string }> = [
    { value: "earn", label: "Earn" },
    { value: "network", label: "Network" },
    { value: "playground", label: "Playground" },
    { value: "forge", label: "Forge" },
    { value: "api", label: "API" },
    { value: "credits", label: "Credits" }
  ]
  if (hasWalletSlot) {
    navOptions.push({ value: "wallet", label: options.walletTabLabel ?? "Wallet" })
  }

  return h.div
    .attrs({ "data-testid": options.testId ?? "mesh-workspace" })
    .style({
      display: "flex",
      flexDirection: "column",
      height: "100%",
      width: "100%",
      background: "var(--oa-void, #000000)",
      color: "var(--oa-ink-primary, #f5f5f7)",
      fontFamily: "var(--font-sans, 'Inter Variable', Inter, sans-serif)"
    })
    .children(
      h.header
        .style({
          height: "56px",
          flexShrink: "0",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "16px",
          padding: "0 20px",
          background: "var(--oa-surface-0, #09090b)",
          borderBottom: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))"
        })
        .children(
          h.div.style({ display: "flex", alignItems: "center", gap: "16px" }).children(
            h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
              RingGlyph(h, { state: "mark", size: 14, label: "OpenAgents" }),
              h.span
                .style({
                  fontSize: "14px",
                  fontWeight: "500",
                  color: "var(--oa-ink-primary, #f5f5f7)"
                })
                .children("Model Mesh")
            ),
            options.authenticated
              ? SegmentedControl(h, {
                key: "mesh-workspace-nav",
                value: activeTab,
                size: "sm",
                ariaLabel: "Model Mesh navigation",
                options: navOptions,
                onChange: (value) => options.onTabChange?.(value as MeshWorkspaceTab)
              })
              : null
          ),
          options.authenticated
            ? h.div.style({ display: "flex", alignItems: "center", gap: "16px" }).children(
              h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
                RingGlyph(h, {
                  state: options.onlineNodes > 0 ? "semantic" : "idle",
                  tone: "ok",
                  size: 10,
                  decorative: true
                }),
                InlinePair(h, { primary: String(options.onlineNodes), muted: "online" })
              ),
              Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                onClick: options.onTabChange?.("credits"),
                attrs: { "data-testid": "mesh-header-balance" },
                children: formatMeshUsd(options.balanceCents)
              }),
              RingGlyph(h, {
                state: options.earning ? "working" : "idle",
                size: 12,
                label: options.earning ? "Earning active" : "Earning paused"
              })
            )
            : h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
              RingGlyph(h, {
                state: (options.overview?.onlineNodes ?? options.onlineNodes) > 0 ? "semantic" : "idle",
                tone: "ok",
                size: 10,
                decorative: true
              }),
              InlinePair(h, {
                primary: String(options.overview?.onlineNodes ?? options.onlineNodes),
                muted: "online"
              })
            )
        ),
      notice !== null
        ? h.div
          .attrs({ "data-testid": "mesh-workspace-notice" })
          .style({
            maxWidth: "640px",
            width: "100%",
            margin: "12px auto 0",
            padding: "0 24px"
          })
          .children(
            Alert(h, {
              color: notice.tone,
              title: notice.text,
              actions: options.onDismissNotice !== undefined
                ? Button(h, {
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  onClick: options.onDismissNotice,
                  attrs: { "data-testid": "mesh-notice-dismiss" },
                  children: "Dismiss"
                })
                : undefined
            })
          )
        : null,
      h.main
        .style({
          flex: "1",
          minHeight: "0",
          overflowY: "auto"
        })
        .children(
          !options.authenticated
            ? renderUnauthenticatedOverview()
            : activeTab === "earn"
              ? renderEarnView()
              : activeTab === "network"
                ? renderNetworkView()
                : activeTab === "playground"
                  ? renderPlaygroundView()
                  : activeTab === "forge"
                    ? renderForgeView()
                    : activeTab === "api"
                      ? renderApiView()
                      : activeTab === "wallet" && hasWalletSlot
                        ? options.walletSlot
                        : renderCreditsView()
        )
    )
}
