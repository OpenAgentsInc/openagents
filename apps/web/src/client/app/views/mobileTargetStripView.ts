import { Html } from "effect/ui/html"
import { Row, RowList, ValueChip, type UiSlot } from "@openagentsinc/ui"
import { EncryptionTierConsentModal } from "@openagentsinc/ui/ai"
import { Button, Dialog } from "@openagentsinc/ui/primitives"
import { ComposerStatusBanner } from "@openagentsinc/ui/workbench"
import { DEFAULT_ENV_ID, ensureBuiltInEnvironments } from "@openagentsinc/shared/environments.ts"
import type { AppEnvironmentsState } from "../environmentsState.ts"
import { AppMsg } from "../msg.ts"

const shortHostFromOrigin = (origin: string): string => {
  try {
    return new URL(origin).hostname || origin
  } catch {
    return origin
  }
}

export const formatMobileTargetChipLabel = (env: AppEnvironmentsState): string => {
  if (env.localPairedOrigin) {
    return `Local · ${shortHostFromOrigin(env.localPairedOrigin)}`
  }
  if (env.activeTargetKind === "desktop" && env.activeDesktopHostId) {
    const host = env.hosts.find((h) => h.id === env.activeDesktopHostId)
    const label = host ? host.label : "Machine"
    const cwdBase = env.activeDesktopCwd
      ? env.activeDesktopCwd.split("/").filter(Boolean).pop() ?? null
      : null
    return cwdBase ? `Pro · ${label} · ${cwdBase}` : `Pro · ${label}`
  }
  const activeEnv = env.environments.find((e) => e.id === env.activeEnvId)
  return activeEnv && !activeEnv.builtIn ? `Pro · ${activeEnv.name}` : "Pro · Cloud"
}

export const isMobileSelectedTargetOffline = (env: AppEnvironmentsState): {
  readonly offline: boolean
  readonly label: string
} => {
  if (env.localPairedOrigin && env.localPairedReachable === false) {
    return { offline: true, label: shortHostFromOrigin(env.localPairedOrigin) }
  }
  if (env.activeTargetKind === "desktop" && env.activeDesktopHostId) {
    const host = env.hosts.find((h) => h.id === env.activeDesktopHostId)
    if (host && !host.online) {
      return { offline: true, label: host.label }
    }
  }
  return { offline: false, label: "" }
}

/** Darklit Track/Target ValueChip in the mobile composer context strip (#14350). */
export const renderMobileTargetChip = (
  h: Html.H<AppMsg>,
  env: AppEnvironmentsState,
  disabled: boolean
): UiSlot<AppMsg> =>
  ValueChip(h, {
    key: "app-target-trigger",
    value: formatMobileTargetChipLabel(env),
    named: true,
    label: "Target",
    expanded: env.targetSheetOpen,
    disabled,
    onPress: AppMsg.EnvOpenedTargetSheet(),
    testId: "app-target-trigger"
  })

/** Darklit 1-line coral-ring banner docked above composer when active machine is offline (#14350). */
export const renderMobileOfflineTargetNotice = (
  h: Html.H<AppMsg>,
  env: AppEnvironmentsState
): UiSlot<AppMsg> => {
  const status = isMobileSelectedTargetOffline(env)
  if (!status.offline) return null
  return ComposerStatusBanner(h, {
    key: "app-target-offline-banner",
    testId: "app-target-offline-banner",
    role: "alert",
    ring: { state: "semantic", tone: "alert" },
    title: "Machine offline",
    detail: `${status.label} is offline. Switch to Cloud or another machine.`,
    action: Button(h, {
      size: "2xs",
      variant: "ghost",
      color: "primary",
      attrs: { "data-testid": "app-target-switch-cloud-btn" },
      onClick: env.localPairedOrigin
        ? AppMsg.EnvClearedLocalPair()
        : AppMsg.EnvSelectedEnvironment({ envId: DEFAULT_ENV_ID }),
      children: "Use Cloud"
    })
  })
}

/** Darklit Target Switcher Dialog (#14350) for 1-tap switching between Local, Cloud, and Machines. */
export const renderMobileTargetSheet = (
  h: Html.H<AppMsg>,
  env: AppEnvironmentsState
): UiSlot<AppMsg> => {
  const envs = ensureBuiltInEnvironments(env.environments, 0)
  const localOrigin = env.localPairedOrigin
  const cloudSelected = !localOrigin && env.activeTargetKind === "cloud"
  const activeHost =
    !localOrigin && env.activeTargetKind === "desktop" && env.activeDesktopHostId
      ? (env.hosts.find((item) => item.id === env.activeDesktopHostId) ?? null)
      : null
  const activeHostCwd =
    activeHost && activeHost.workspaceRoots.length > 0
      ? (env.activeDesktopCwd && activeHost.workspaceRoots.includes(env.activeDesktopCwd)
          ? env.activeDesktopCwd
          : activeHost.workspaceRoots[0]!)
      : null
  return Dialog(h, {
    key: "app-target-sheet",
    open: env.targetSheetOpen,
    onClose: AppMsg.EnvClosedTargetSheet(),
    title: "Target",
    size: "sm",
    testId: "app-target-sheet",
    children: h.div.class("flex flex-col gap-3").children(
      RowList(h, {
        label: "Targets",
        children: [
          ...(localOrigin
            ? [
                Row(h, {
                  key: "target-local-paired",
                  pair: {
                    primary: shortHostFromOrigin(localOrigin),
                    muted: env.localPairedReachable === false ? "Offline" : "Local"
                  },
                  ring: {
                    state: "semantic",
                    tone: env.localPairedReachable === false ? "alert" : "ok",
                    decorative: true
                  },
                  selected: true,
                  testId: "app-target-row-local",
                  onSelect: AppMsg.EnvClosedTargetSheet()
                })
              ]
            : []),
          ...env.hosts.map((host) => {
            const active =
              !localOrigin && env.activeTargetKind === "desktop" && env.activeDesktopHostId === host.id
            return Row(h, {
              key: `target-host-${host.id}`,
              pair: {
                primary: host.label,
                muted: host.online ? "Online" : "Offline"
              },
              ring: {
                state: "semantic",
                tone: host.online ? "ok" : "alert",
                decorative: true
              },
              selected: active,
              testId: `app-target-row-host-${host.id}`,
              onSelect: AppMsg.EnvSelectedDesktopHost({ hostId: host.id })
            })
          }),
          ...envs.map((item) => {
            const active = cloudSelected && env.activeEnvId === item.id
            return Row(h, {
              key: `target-env-${item.id}`,
              pair: {
                primary: item.builtIn ? "Cloud" : item.name,
                muted: "Pro"
              },
              ring: {
                state: active ? "semantic" : "idle",
                ...(active ? { tone: "ok" as const } : {}),
                decorative: true
              },
              selected: active,
              testId: `app-target-row-env-${item.id}`,
              onSelect: AppMsg.EnvSelectedEnvironment({ envId: item.id })
            })
          })
        ]
      }),
      activeHost && activeHost.workspaceRoots.length > 0
        ? h.div.class("flex flex-col gap-1.5").children(
            h.span.class("text-xs text-secondary").children("Folders"),
            RowList(h, {
              label: "Folders",
              testId: "app-target-folder-list",
              children: activeHost.workspaceRoots.map((root) => {
                const selected = activeHostCwd === root
                const name = root.split("/").filter(Boolean).pop() || root
                return Row(h, {
                  key: `target-cwd-${root}`,
                  pair: { primary: name, muted: root },
                  ring: {
                    state: selected ? "semantic" : "idle",
                    ...(selected ? { tone: "ok" as const } : {}),
                    decorative: true
                  },
                  selected,
                  testId: `app-target-cwd-${name}`,
                  onSelect: AppMsg.EnvSelectedDesktopCwd({ hostId: activeHost.id, cwd: root })
                })
              })
            })
          )
        : null,
      h.div.class("flex items-center justify-end gap-2").children(
        Button(h, {
          size: "sm",
          variant: "outline",
          color: "secondary",
          attrs: { "data-testid": "app-target-open-pair" },
          onClick: AppMsg.EnvOpenedPairSheet({}),
          children: "Pair"
        }),
        Button(h, {
          size: "sm",
          variant: "ghost",
          color: "secondary",
          attrs: { "data-testid": "app-target-open-envs" },
          onClick: AppMsg.EnvOpenedEnvironments(),
          children: "Manage"
        })
      )
    )
  })
}

/** Darklit mid-conversation target handoff confirmation sheet (#14354). */
export const renderMobileTargetHandoffSheet = (
  h: Html.H<AppMsg>,
  env: AppEnvironmentsState
): UiSlot<AppMsg> => {
  const pending = env.pendingTargetHandoff
  return Dialog(h, {
    key: "app-target-handoff-sheet",
    open: pending !== null,
    onClose: AppMsg.EnvDismissedTargetHandoff(),
    title: pending ? `Switch to ${pending.label}` : "Switch target",
    description: pending?.requiresPromoteConsent
      ? "Syncs this local thread to Pro Cloud with your consent."
      : "Move this chat or apply to new chats only.",
    size: "sm",
    testId: "app-target-handoff-sheet",
    children: h.div.class("flex flex-col gap-3").children(
      env.handoffError !== null
        ? ComposerStatusBanner(h, {
            key: "app-handoff-error",
            testId: "app-handoff-error",
            role: "alert",
            ring: { state: "semantic", tone: "alert" },
            title: "Handoff failed",
            detail: env.handoffError
          })
        : null,
      env.handoffBusy
        ? ComposerStatusBanner(h, {
            key: "app-handoff-progress",
            testId: "app-handoff-progress",
            ring: { state: "working" },
            title: "Handing off chat"
          })
        : null,
      pending?.requiresPromoteConsent
        ? h.div.class("flex flex-col gap-3").children(
            EncryptionTierConsentModal(h, {
              open: true,
              fromTier: "e2ee_pq",
              toTier: "pro_cloud_cmek",
              targetSurface: pending.label || "Cloud Sandbox",
              submitting: env.handoffBusy,
              testId: "target-handoff-encryption-consent-modal",
              onCancel: AppMsg.EnvDismissedTargetHandoff(),
              onConfirm: AppMsg.EnvConfirmedTargetHandoff({ mode: "handoff_chat" })
            }),
            h.div.class("flex items-center justify-end").children(
              Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                disabled: env.handoffBusy,
                attrs: { "data-testid": "app-handoff-future-btn" },
                onClick: AppMsg.EnvConfirmedTargetHandoff({ mode: "future_chats" }),
                children: "New chats"
              })
            )
          )
        : h.div.class("flex items-center justify-end gap-2").children(
            Button(h, {
              size: "sm",
              variant: "outline",
              color: "secondary",
              disabled: env.handoffBusy,
              attrs: { "data-testid": "app-handoff-future-btn" },
              onClick: AppMsg.EnvConfirmedTargetHandoff({ mode: "future_chats" }),
              children: "New chats"
            }),
            Button(h, {
              size: "sm",
              variant: "solid",
              color: "primary",
              disabled: env.handoffBusy,
              attrs: { "data-testid": "app-handoff-now-btn" },
              onClick: AppMsg.EnvConfirmedTargetHandoff({ mode: "handoff_chat" }),
              children: "Hand off chat"
            })
          )
    )
  })
}
