// Firm reason: 6 (Focused @effect/ui leaf view helpers for PirateFace BEP 52 Swarm Distribution telemetry, upload controls, HF-first toggle, and attribution key #14369).
import { Html } from "effect/ui/html"
import { Icon } from "@openagentsinc/ui/icons"
import { Badge, Button, Input, Select, Switch } from "@openagentsinc/ui/primitives"
import { formatLocalSpeed } from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import type { AppLocalModelSnapshot, AppModel } from "../schemas.ts"

const SWARM_LIMIT_ITEMS = [
  { value: "2", label: "2 MB/s" },
  { value: "10", label: "10 MB/s" },
  { value: "0", label: "Unlimited" }
]

export const formatDownloadSourceBadge = (
  dl: AppLocalModelSnapshot["download"]
): {
  readonly label: string
  readonly color: "secondary" | "success" | "info"
} | null => {
  if (!dl.active || dl.phase !== "downloading" || !dl.source) return null
  const peers = dl.connectedPeers ?? 0
  const peerSuffix = peers > 0 ? ` · ${peers} peer${peers === 1 ? "" : "s"}` : ""
  switch (dl.source) {
    case "lan":
      return { label: `LAN Peer${peerSuffix}`, color: "success" }
    case "swarm":
      return { label: `PirateFace Swarm${peerSuffix}`, color: "success" }
    case "swarm+hf":
      return { label: `Swarm + HF Fallback${peerSuffix}`, color: "info" }
    case "huggingface":
      return { label: "Hugging Face Fallback", color: "secondary" }
  }
}

export const renderLocalModelSwarmSection = (
  h: Html.H<AppMsg>,
  swarm: NonNullable<AppLocalModelSnapshot["swarmSeeding"]> | null
) => {
  if (swarm === null) return null
  const swarmStatusBadge: {
    readonly label: string
    readonly color: "secondary" | "success" | "warning"
  } = !swarm.enabled
    ? { label: "Seeding off", color: "secondary" }
    : swarm.pausedOnBattery
      ? { label: "Paused on battery", color: "warning" }
      : swarm.activeTorrents > 0
        ? {
            label: `Seeding · ${swarm.activeTorrents} model${swarm.activeTorrents === 1 ? "" : "s"}${swarm.uploadBytesPerSec > 0 ? ` · ${formatLocalSpeed(swarm.uploadBytesPerSec)} up` : ""}`,
            color: "success"
          }
        : { label: "Seeding ready", color: "secondary" }

  return h.div
    .class("oa-app-local-dspark-row")
    .attrs({ "data-testid": "app-local-model-swarm-section" })
    .children(
      h.div.class("flex flex-col gap-1 min-w-0 flex-1").children(
        h.div.class("flex items-center gap-2 flex-wrap").children(
          Icon(h, { name: "globe", size: 13 }),
          h.span.class("text-xs font-medium text-primary").children("PirateFace Swarm Distribution"),
          Badge(h, {
            color: swarmStatusBadge.color,
            variant: "soft",
            size: "sm",
            pill: true,
            attrs: { "data-testid": "app-local-model-swarm-status-badge" },
            children: swarmStatusBadge.label
          })
        ),
        h.span.class("text-xs text-tertiary").children(
          swarm.pausedOnBattery
            ? "Background seeding automatically paused on battery power; resumes on AC."
            : swarm.enabled
              ? "Downloads prioritize BEP 52 Merkle-verified peers & LAN nodes with automatic Hugging Face fallback. Verified checkpoints seed read-only with zero extra disk usage."
              : "Background seeding is disabled. Downloads still use PirateFace Swarm with Hugging Face fallback unless Prefer Hugging Face is enabled."
        )
      ),
      h.div.class("flex items-center gap-2 shrink-0 flex-wrap").children(
        Button(h, {
          size: "xs",
          variant: "outline",
          color: "primary",
          attrs: { "data-testid": "app-local-model-open-swarm-client" },
          onClick: AppMsg.SwarmOpenedView({}),
          children: "Open Swarm Client"
        }),
        Select(h, {
          key: "app-local-model-swarm-limit-select",
          props: {
            value: String(
              swarm.maxUploadMbps === 2 || swarm.maxUploadMbps === 0 ? swarm.maxUploadMbps : 10
            ),
            items: SWARM_LIMIT_ITEMS,
            size: "xs",
            variant: "outline",
            ariaLabel: "Swarm upload bandwidth limit",
            testId: "app-local-model-swarm-limit-select"
          },
          onEmit: {
            Picked: ({ value }) => AppMsg.LocalModelSelectedSwarmUploadLimit({ value })
          }
        }),
        Switch(h, {
          checked: swarm.enabled,
          ariaLabel: "Seed verified local models to PirateFace swarm",
          testId: "app-local-model-swarm-seed-switch",
          onCheckedChange: (checked) => AppMsg.LocalModelToggledSwarmSeed({ enabled: checked })
        })
      )
    )
}

export const renderLocalModelSwarmAdvancedControls = (
  h: Html.H<AppMsg>,
  model: AppModel,
  swarm: NonNullable<AppLocalModelSnapshot["swarmSeeding"]> | null
) => {
  if (swarm === null) return []
  return [
    h.div.class("oa-app-local-adv-row").children(
      h.div.class("flex flex-col gap-0.5 min-w-0").children(
        h.span.class("text-xs font-medium text-primary").children("Prefer Hugging Face Direct"),
        h.span
          .class("text-xs text-tertiary")
          .children("Bypass peer-to-peer swarm discovery and download directly via HTTPS Range.")
      ),
      Switch(h, {
        checked: swarm.hfFirst,
        ariaLabel: "Prefer Hugging Face direct HTTPS downloads",
        testId: "app-local-model-swarm-hffirst-switch",
        onCheckedChange: (checked) => AppMsg.LocalModelToggledSwarmHfFirst({ enabled: checked })
      })
    ),
    h.div.class("flex flex-col gap-1.5").children(
      h.div.class("flex items-center justify-between gap-2").children(
        h.span.class("text-xs font-medium text-primary").children("PirateFace Attribution Key"),
        swarm.piratefaceKeyConfigured
          ? Badge(h, {
              color: "success",
              variant: "soft",
              size: "sm",
              pill: true,
              attrs: { "data-testid": "app-local-model-pf-saved-badge" },
              children: "Configured"
            })
          : null
      ),
      h.div.class("flex items-center gap-1.5").children(
        h.div.class("min-w-0 flex-1").children(
          Input(h, {
            type: "password",
            size: "xs",
            value: model.localModelPiratefaceKeyDraft,
            placeholder: swarm.piratefaceKeyConfigured
              ? "Key configured (paste new key to replace)"
              : "Optional key for pirateface.co community torrent attribution",
            ariaLabel: "PirateFace attribution key",
            testId: "app-local-model-pf-key-input",
            onInput: (value) => AppMsg.LocalModelPiratefaceKeyDraftChanged({ value })
          })
        ),
        Button(h, {
          color: "primary",
          variant: "solid",
          size: "xs",
          disabled:
            model.localModelPiratefaceKeyDraft.trim().length === 0 || model.localModelActionBusy,
          attrs: { "data-testid": "app-local-model-pf-key-save" },
          onClick: AppMsg.LocalModelClickedSavePiratefaceKey(),
          children: "Save"
        }),
        Button(h, {
          color: "secondary",
          variant: "outline",
          size: "xs",
          disabled: !swarm.piratefaceKeyConfigured || model.localModelActionBusy,
          attrs: { "data-testid": "app-local-model-pf-key-clear" },
          onClick: AppMsg.LocalModelClickedClearPiratefaceKey(),
          children: "Clear"
        })
      )
    )
  ]
}
