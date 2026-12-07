// Firm reason: 6 (Focused @effect/ui leaf view helpers for PirateFace swarm sharing rows, upload limit, direct-download switch, and attribution key inside the Local models Advanced fold #14369 #14432).
import { Html } from "effect/ui/html"
import { Button, Input, Select, Switch } from "@openagentsinc/ui/primitives"
import { SettingsRow } from "@openagentsinc/ui/workbench"
import { SettingsRowAction } from "../../settings/settingsSections.ts"
import { formatLocalSpeed } from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import type { AppLocalModelSnapshot, AppModel } from "../schemas.ts"
import { namedRing } from "./localModelsCompanions.ts"

const SWARM_LIMIT_ITEMS = [
  { value: "2", label: "2 MB/s" },
  { value: "10", label: "10 MB/s" },
  { value: "0", label: "Unlimited" }
]

/** Where the active download comes from, or null when nothing downloads. */
export const formatDownloadSource = (dl: AppLocalModelSnapshot["download"]): string | null => {
  if (!dl.active || dl.phase !== "downloading" || !dl.source) return null
  const peers = dl.connectedPeers ?? 0
  const peerSuffix = peers > 0 ? ` · ${peers} peer${peers === 1 ? "" : "s"}` : ""
  switch (dl.source) {
    case "lan":
      return `LAN Peer${peerSuffix}`
    case "swarm":
      return `PirateFace Swarm${peerSuffix}`
    case "swarm+hf":
      return `Swarm + HF Fallback${peerSuffix}`
    case "huggingface":
      return "Hugging Face Fallback"
  }
}

type Swarm = NonNullable<AppLocalModelSnapshot["swarmSeeding"]>

/** Swarm sharing rows for the Local models Advanced fold. */
export const renderLocalModelSwarmRows = (h: Html.H<AppMsg>, swarm: Swarm | null) => {
  if (swarm === null) return []
  const status = !swarm.enabled
    ? namedRing("idle", "Seeding off")
    : swarm.pausedOnBattery
      ? namedRing("warn", "Paused on battery")
      : swarm.activeTorrents > 0
        ? namedRing(
          "ok",
          `Seeding · ${swarm.activeTorrents} model${swarm.activeTorrents === 1 ? "" : "s"}${swarm.uploadBytesPerSec > 0 ? ` · ${formatLocalSpeed(swarm.uploadBytesPerSec)} up` : ""}`
        )
        : namedRing("idle", "Seeding ready")
  return [
    SettingsRow(h, {
      key: "app-local-model-swarm-section",
      ring: { ...status, decorative: true },
      title: status.label,
      testId: "app-local-model-swarm-section",
      mainTestId: "app-local-model-swarm-status-badge",
      control: Switch(h, {
        checked: swarm.enabled,
        ariaLabel: "Seed verified local models to PirateFace swarm",
        testId: "app-local-model-swarm-seed-switch",
        onCheckedChange: (checked) => AppMsg.LocalModelToggledSwarmSeed({ enabled: checked })
      })
    }),
    SettingsRow(h, {
      key: "app-local-model-swarm-limit",
      label: "Upload limit",
      control: Select(h, {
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
      })
    }),
    SettingsRow(h, {
      key: "app-local-model-swarm-hffirst",
      label: "Direct download only",
      control: Switch(h, {
        checked: swarm.hfFirst,
        ariaLabel: "Prefer Hugging Face direct HTTPS downloads",
        testId: "app-local-model-swarm-hffirst-switch",
        onCheckedChange: (checked) => AppMsg.LocalModelToggledSwarmHfFirst({ enabled: checked })
      })
    }),
    SettingsRow(h, {
      key: "app-local-model-swarm-client",
      label: "Swarm client",
      control: SettingsRowAction(h, {
        label: "Open",
        onClick: AppMsg.SwarmOpenedView({}),
        testId: "app-local-model-open-swarm-client"
      })
    })
  ]
}

/** The attribution key field, shown in the fold's field area. */
export const renderLocalModelSwarmKeyField = (
  h: Html.H<AppMsg>,
  model: AppModel,
  swarm: Swarm | null
) => {
  if (swarm === null) return null
  return h.div.class("oa-settings-value").children(
    h.div.class("min-w-0 flex-1").children(
      Input(h, {
        type: "password",
        size: "xs",
        value: model.localModelPiratefaceKeyDraft,
        placeholder: swarm.piratefaceKeyConfigured ? "Key saved" : "PirateFace key",
        ariaLabel: "PirateFace attribution key",
        testId: "app-local-model-pf-key-input",
        onInput: (value) => AppMsg.LocalModelPiratefaceKeyDraftChanged({ value })
      })
    ),
    swarm.piratefaceKeyConfigured
      ? h.span
        .class("oa-settings-note")
        .attrs({ "data-testid": "app-local-model-pf-saved-badge" })
        .children("Configured")
      : null,
    Button(h, {
      color: "secondary",
      variant: "outline",
      size: "xs",
      disabled:
        model.localModelPiratefaceKeyDraft.trim().length === 0 || model.localModelActionBusy,
      attrs: { "data-testid": "app-local-model-pf-key-save" },
      onClick: AppMsg.LocalModelClickedSavePiratefaceKey(),
      children: "Save"
    }),
    Button(h, {
      color: "secondary",
      variant: "ghost",
      size: "xs",
      disabled: !swarm.piratefaceKeyConfigured || model.localModelActionBusy,
      attrs: { "data-testid": "app-local-model-pf-key-clear" },
      onClick: AppMsg.LocalModelClickedClearPiratefaceKey(),
      children: "Clear"
    })
  )
}
