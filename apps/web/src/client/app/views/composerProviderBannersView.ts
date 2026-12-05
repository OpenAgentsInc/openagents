// Firm reason: 6 (Extracted composer provider setup banners from mainShellView.ts to keep every module safely below 1,500 lines #14371).
import { Html } from "effect/ui/html"
import { Icon } from "@openagentsinc/ui/icons"
import { Button } from "@openagentsinc/ui/primitives"
import { isElectronLocalModelHost } from "../bridge.ts"
import { AppMsg } from "../msg.ts"
import type { AppModel } from "../schemas.ts"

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
    return h.div
      .key("app-local-cloud-auth-banner")
      .class("oa-app-local-composer-banner")
      .attrs({
        role: "status",
        "data-testid": "app-local-cloud-auth-banner"
      })
      .children(
        h.div.class("oa-app-local-composer-banner-copy").children(
          h.div.class("oa-app-local-composer-banner-title").children(
            Icon(h, { name: "lock", size: 13 }),
            h.span(
              `Sign in to run ${selectedCloudName} on OpenAgents Cloud, or switch back to Inkling 2 Mini ($0 Local).`
            )
          )
        ),
        h.div.class("oa-app-local-composer-banner-actions").children(
          Button(h, {
            color: "primary",
            variant: "solid",
            size: "xs",
            attrs: { "data-testid": "app-local-cloud-signin-btn" },
            onClick: AppMsg.RequestedSignInFromLocalOnly(),
            children: "Sign in"
          }),
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "xs",
            attrs: { "data-testid": "app-local-cloud-switch-local-btn" },
            onClick: AppMsg.SettingsSelectedModel({
              model: "psionic/inkling-2-mini"
            }),
            children: "Use Inkling 2 Mini ($0)"
          })
        )
      )
  }
  if (opts.activeModelIsFireworks && isElectronLocalModelHost()) {
    const fw = model.fireworksStatus
    const readyOrPending = Boolean(
      fw?.reachable || (fw?.hasApiKey && fw.checkedAtMs === 0)
    )
    if (!readyOrPending && !model.fireworksActionBusy) {
      const titleText =
        fw && fw.hasApiKey
          ? `Fireworks AI authentication failed${fw.error ? ` (${fw.error})` : ""}.`
          : "Add your Fireworks AI API key in Settings to chat with DeepSeek V4.1 Flash Ultra-fast."
      return h.div
        .key("app-fireworks-setup-banner")
        .class("oa-app-local-composer-banner")
        .attrs({
          role: "status",
          "data-testid": "app-fireworks-setup-banner"
        })
        .children(
          h.div.class("oa-app-local-composer-banner-copy").children(
            h.div.class("oa-app-local-composer-banner-title").children(
              Icon(h, { name: "sparkles", size: 13 }),
              h.span(titleText)
            )
          ),
          h.div.class("oa-app-local-composer-banner-actions").children(
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "xs",
              attrs: { "data-testid": "app-fireworks-configure-btn" },
              onClick: AppMsg.RequestedOpenFireworksSettings(),
              children: fw?.hasApiKey ? "Settings" : "Add API Key"
            }),
            fw?.hasApiKey
              ? Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "xs",
                  disabled: model.fireworksActionBusy,
                  attrs: { "data-testid": "app-fireworks-retry-btn" },
                  onClick: AppMsg.FireworksClickedTest(),
                  children: model.fireworksActionBusy ? "Checking…" : "Retry"
                })
              : null
          )
        )
    }
    return null
  }
  if (opts.activeModelIsErgo && isElectronLocalModelHost()) {
    const es = model.ergoStatus
    if (!es || !es.reachable) {
      const titleText =
        es && es.configured
          ? `Amazon Ergo 1.1T server unreachable at ${es.url}${es.error ? ` (${es.error})` : ""}.`
          : "Configure your Psionic Ergo 1.1T server URL (e.g. http://127.0.0.1:8091/v1) to chat with Ergo 1.1T."
      return h.div
        .key("app-ergo-setup-banner")
        .class("oa-app-local-composer-banner")
        .attrs({
          role: "status",
          "data-testid": "app-ergo-setup-banner"
        })
        .children(
          h.div.class("oa-app-local-composer-banner-copy").children(
            h.div.class("oa-app-local-composer-banner-title").children(
              Icon(h, { name: "globe", size: 13 }),
              h.span(titleText)
            )
          ),
          h.div.class("oa-app-local-composer-banner-actions").children(
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "xs",
              attrs: { "data-testid": "app-ergo-configure-btn" },
              onClick: AppMsg.RequestedOpenErgoSettings(),
              children: es?.configured ? "Settings" : "Configure Server"
            }),
            es?.configured
              ? Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "xs",
                  disabled: model.ergoActionBusy,
                  attrs: { "data-testid": "app-ergo-retry-btn" },
                  onClick: AppMsg.ErgoClickedTest(),
                  children: model.ergoActionBusy ? "Checking…" : "Retry"
                })
              : null
          )
        )
    }
    return null
  }
  if (opts.activeModelIsSubq && isElectronLocalModelHost()) {
    const sq = model.subqStatus
    if (!sq || !sq.configured || (sq.error && !sq.reachable)) {
      const titleText =
        sq && sq.configured
          ? `SubQ Savant check failed (${sq.error ?? "unreachable"}).`
          : "Add your SubQ API key in Settings to chat with SubQ Savant (4M context)."
      return h.div
        .key("app-subq-setup-banner")
        .class("oa-app-local-composer-banner")
        .attrs({
          role: "status",
          "data-testid": "app-subq-setup-banner"
        })
        .children(
          h.div.class("oa-app-local-composer-banner-copy").children(
            h.div.class("oa-app-local-composer-banner-title").children(
              Icon(h, { name: "key", size: 13 }),
              h.span(titleText)
            )
          ),
          h.div.class("oa-app-local-composer-banner-actions").children(
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "xs",
              attrs: { "data-testid": "app-subq-configure-btn" },
              onClick: AppMsg.RequestedOpenSubqSettings(),
              children: sq?.configured ? "Settings" : "Configure API Key"
            }),
            sq?.configured
              ? Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "xs",
                  disabled: model.subqActionBusy,
                  attrs: { "data-testid": "app-subq-retry-btn" },
                  onClick: AppMsg.SubqClickedTest(),
                  children: model.subqActionBusy ? "Checking…" : "Retry"
                })
              : null
          )
        )
    }
    return null
  }
  return undefined
}
