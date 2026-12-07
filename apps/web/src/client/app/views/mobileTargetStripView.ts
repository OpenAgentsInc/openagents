import { Html } from "effect/ui/html"
import { Row, RowList, ValueChip, type UiSlot } from "@openagentsinc/ui"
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
    return `Pro · ${host ? host.label : "Machine"}`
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
