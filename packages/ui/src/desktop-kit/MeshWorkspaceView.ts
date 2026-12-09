import type { Html } from "effect/ui/html"
import {
  Alert,
  Button,
  ButtonLink,
  InlinePair,
  RingGlyph,
  SegmentedControl
} from "../primitives/index.ts"
import {
  renderApiView,
  renderCreditsView,
  renderForgeView,
  renderPlaygroundView
} from "./meshWorkspaceConsumeTabs.ts"
import {
  renderEarnView,
  renderNetworkView,
  renderUnauthenticatedOverview
} from "./meshWorkspaceSupplyTabs.ts"
import {
  formatMeshUsd,
  normalizeNotice,
  type MeshWorkspaceTab,
  type MeshWorkspaceViewOptions
} from "./meshWorkspaceTypes.ts"

export * from "./meshWorkspaceTypes.ts"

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
          minHeight: "56px",
          flexShrink: "0",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "12px 16px",
          padding: "8px 20px",
          background: "var(--oa-surface-0, #09090b)",
          borderBottom: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))"
        })
        .children(
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              gap: "12px",
              flexWrap: "wrap",
              minWidth: "0",
              maxWidth: "100%"
            })
            .children(
              options.onBack !== undefined
                ? Button(h, {
                    size: "xs",
                    variant: "ghost",
                    color: "secondary",
                    onClick: options.onBack,
                    attrs: { "data-testid": "mesh-back-chat", "aria-label": "Back to chat" },
                    children: "Chat"
                  })
                : options.backHref !== undefined
                  ? ButtonLink(h, {
                      href: options.backHref,
                      size: "xs",
                      variant: "ghost",
                      color: "secondary",
                      attrs: { "data-testid": "mesh-back-chat", "aria-label": "Back to chat" },
                      children: "Chat"
                    })
                  : null,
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
                ? h.div
                    .style({ overflowX: "auto", maxWidth: "100%", paddingBottom: "1px" })
                    .children(
                      SegmentedControl(h, {
                        key: "mesh-workspace-nav",
                        value: activeTab,
                        size: "sm",
                        ariaLabel: "Model Mesh navigation",
                        testId: "mesh-workspace-nav",
                        options: navOptions,
                        onChange: (value) => options.onTabChange?.(value as MeshWorkspaceTab)
                      })
                    )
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
                h.span
                  .attrs({ "data-testid": "mesh-header-balance" })
                  .style({
                    fontSize: "12.5px",
                    fontVariantNumeric: "tabular-nums",
                    color: "var(--oa-ink-body, #a1a1a6)"
                  })
                  .children(formatMeshUsd(options.balanceCents)),
                RingGlyph(h, {
                  state: options.earning ? "working" : "idle",
                  size: 12,
                  label: options.earning ? "Earning active" : "Earning paused"
                })
              )
            : h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
                RingGlyph(h, {
                  state:
                    (options.overview?.onlineNodes ?? options.onlineNodes) > 0
                      ? "semantic"
                      : "idle",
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
                actions:
                  options.onDismissNotice !== undefined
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
            ? renderUnauthenticatedOverview(h, options)
            : activeTab === "earn"
              ? renderEarnView(h, options)
              : activeTab === "network"
                ? renderNetworkView(h, options)
                : activeTab === "playground"
                  ? renderPlaygroundView(h, options)
                  : activeTab === "forge"
                    ? renderForgeView(h, options)
                    : activeTab === "api"
                      ? renderApiView(h, options)
                      : activeTab === "wallet" && hasWalletSlot
                        ? h.div
                            .style({
                              maxWidth: "640px",
                              width: "100%",
                              margin: "0 auto",
                              padding: "32px 24px 64px"
                            })
                            .children(options.walletSlot)
                        : renderCreditsView(h, options)
        )
    )
}
