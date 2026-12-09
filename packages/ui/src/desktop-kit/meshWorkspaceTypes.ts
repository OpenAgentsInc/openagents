import type { Html } from "effect/ui/html"
import type { RailStepState } from "../ExecutionRail.ts"
import { Button, CopyButton, InlinePair, RingGlyph } from "../primitives/index.ts"
import type { SplineGraphEdge, SplineGraphNode, SplineGraphState } from "../SplineGraph.ts"
import type { AlertColor, UiSlot } from "../types.ts"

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
  /** Optional quiet back-to-chat navigation href (e.g. `/chat`). */
  readonly backHref?: string | undefined
  readonly onBack?: Msg | undefined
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

export type UpTo4<T> =
  | readonly []
  | readonly [T]
  | readonly [T, T]
  | readonly [T, T, T]
  | readonly [T, T, T, T]

export const clampBullets = (bullets: ReadonlyArray<string>): UpTo4<string> => {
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

export const joinSummaryAge = (summary: string, age: string): string =>
  summary.includes("·") ? `${summary}, ${age}` : `${summary} · ${age}`

export const normalizeNotice = (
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

export const defaultCurlSnippet = (
  baseUrl: string,
  model: string,
  tier: MeshPrivacyTier,
  temperature: number,
  maxTokens: number,
  prompt: string
): string => {
  const escapedPrompt = prompt
    .slice(0, 64)
    .replaceAll("\\", "\\\\")
    .replaceAll("\"", "\\\"")
    .replaceAll("\n", " ")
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

export const defaultSdkSnippet = (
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

export const deriveForgeStages = (job: MeshForgeJobItem): ReadonlyArray<MeshForgeStageItem> => {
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
      state:
        job.status === "queued"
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

export const emptyRow = <Msg>(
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

export const pairingCodeBanner = <Msg>(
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
