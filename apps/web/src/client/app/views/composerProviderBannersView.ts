// Firm reason: 6 (Extracted composer provider setup banners from mainShellView.ts to keep every module safely below 1,500 lines #14371).
import { Html } from "effect/ui/html"
import { Button, MoreMenu } from "@openagentsinc/ui/primitives"
import { ComposerStatusBanner } from "@openagentsinc/ui/workbench"
import { isElectronLocalModelHost } from "../bridge.ts"
import { AppMsg } from "../msg.ts"
import type { AppModel } from "../schemas.ts"

const bannerButton = (
  h: Html.H<AppMsg>,
  testId: string,
  label: string,
  onClick: AppMsg
) =>
  Button(h, {
    color: "primary",
    variant: "solid",
    size: "xs",
    attrs: { "data-testid": testId },
    onClick,
    children: label
  })

/** A provider that has a key or a server but fails its check: Settings, and Retry under `···`. */
const retryMenu = (h: Html.H<AppMsg>, key: string, busy: boolean, onRetry: AppMsg) =>
  MoreMenu(h, {
    key,
    label: "More",
    align: "end",
    side: "top",
    disabled: busy,
    testId: key,
    items: [{ value: "retry", label: "Retry" }],
    onPick: (value) => (value === "retry" ? onRetry : undefined)
  })

export const renderComposerProviderSetupBanner = (
  h: Html.H<AppMsg>,
  model: AppModel,
  opts: {
    readonly localCloudBlocked: boolean
    readonly activeModelIsFireworks: boolean
    readonly activeModelIsErgo: boolean
    readonly activeModelIsSubq: boolean
  }
) => {
  if (opts.localCloudBlocked) {
    const selectedCloudName =
      model.availableModels.find((m) => m.id === model.selectedModel)?.name ??
      model.selectedModel
    return ComposerStatusBanner(h, {
      key: "app-local-cloud-auth-banner",
      testId: "app-local-cloud-auth-banner",
      ring: { state: "semantic", tone: "warn" },
      title: `${selectedCloudName} needs login`,
      detail: "Runs on OpenAgents Cloud",
      action: bannerButton(h, "app-local-cloud-signin-btn", "Log in", AppMsg.RequestedSignInFromLocalOnly()),
      more: MoreMenu(h, {
        key: "app-local-cloud-more",
        label: "More",
        align: "end",
        side: "top",
        testId: "app-local-cloud-more",
        items: [{ value: "local", label: "Use Inkling 2 Mini" }],
        onPick: (value) =>
          value === "local"
            ? AppMsg.SettingsSelectedModel({ model: "psionic/inkling-2-mini" })
            : undefined
      })
    })
  }
  if (opts.activeModelIsFireworks && isElectronLocalModelHost()) {
    const fw = model.fireworksStatus
    const readyOrPending = Boolean(
      fw?.reachable || (fw?.hasApiKey && fw.checkedAtMs === 0)
    )
    if (!readyOrPending && !model.fireworksActionBusy) {
      const failed = Boolean(fw && fw.hasApiKey)
      return ComposerStatusBanner(h, {
        key: "app-fireworks-setup-banner",
        testId: "app-fireworks-setup-banner",
        ring: { state: "semantic", tone: failed ? "alert" : "warn" },
        title: failed ? "Fireworks key failed" : "Fireworks needs key",
        detail: failed ? (fw?.error ?? undefined) : undefined,
        action: bannerButton(
          h,
          "app-fireworks-configure-btn",
          failed ? "Settings" : "Add key",
          AppMsg.RequestedOpenFireworksSettings()
        ),
        more: failed
          ? retryMenu(h, "app-fireworks-more", model.fireworksActionBusy, AppMsg.FireworksClickedTest())
          : undefined
      })
    }
    return null
  }
  if (opts.activeModelIsErgo && isElectronLocalModelHost()) {
    const es = model.ergoStatus
    if (!es || !es.reachable) {
      const failed = Boolean(es && es.configured)
      return ComposerStatusBanner(h, {
        key: "app-ergo-setup-banner",
        testId: "app-ergo-setup-banner",
        ring: { state: "semantic", tone: failed ? "alert" : "warn" },
        title: failed ? "Ergo unreachable" : "Ergo needs server",
        detail: failed && es ? `${es.url}${es.error ? ` (${es.error})` : ""}` : undefined,
        action: bannerButton(
          h,
          "app-ergo-configure-btn",
          failed ? "Settings" : "Set up",
          AppMsg.RequestedOpenErgoSettings()
        ),
        more: failed
          ? retryMenu(h, "app-ergo-more", model.ergoActionBusy, AppMsg.ErgoClickedTest())
          : undefined
      })
    }
    return null
  }
  if (opts.activeModelIsSubq && isElectronLocalModelHost()) {
    const sq = model.subqStatus
    if (!sq || !sq.configured || (sq.error && !sq.reachable)) {
      const failed = Boolean(sq && sq.configured)
      return ComposerStatusBanner(h, {
        key: "app-subq-setup-banner",
        testId: "app-subq-setup-banner",
        ring: { state: "semantic", tone: failed ? "alert" : "warn" },
        title: failed ? "SubQ check failed" : "SubQ needs key",
        detail: failed ? (sq?.error ?? "unreachable") : undefined,
        action: bannerButton(
          h,
          "app-subq-configure-btn",
          failed ? "Settings" : "Add key",
          AppMsg.RequestedOpenSubqSettings()
        ),
        more: failed
          ? retryMenu(h, "app-subq-more", model.subqActionBusy, AppMsg.SubqClickedTest())
          : undefined
      })
    }
    return null
  }
  return undefined
}
