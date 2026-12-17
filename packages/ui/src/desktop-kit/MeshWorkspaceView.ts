import type { Html } from "effect/ui/html"
import {
  Alert,
  Button,
  ButtonLink,
  InlinePair,
  RingGlyph
} from "../primitives/index.ts"
import {
  PlatformConsoleShell,
  type PlatformConsoleNavItem,
  type PlatformConsoleNavSection
} from "../showcase/PlatformConsoleShell.ts"
import {
  renderApiView,
  renderCreditsView,
  renderForgeView,
  renderPlaygroundView,
  type MeshForgeActionExtras,
  type MeshForgePublishedReceipt
} from "./meshWorkspaceConsumeTabs.ts"
import {
  renderEarnView,
  renderNetworkView,
  renderUnauthenticatedOverview
} from "./meshWorkspaceSupplyTabs.ts"
import type { UiSlot } from "../types.ts"
import {
  formatMeshUsd,
  normalizeNotice,
  type MeshWorkspaceTab,
  type MeshWorkspaceViewOptions
} from "./meshWorkspaceTypes.ts"

export * from "./meshWorkspaceTypes.ts"
export type { MeshForgeActionExtras, MeshForgePublishedReceipt }

export interface MeshWorkspaceViewExtensions<Msg> {
  readonly piratefaceSlot?: UiSlot<Msg> | undefined
  readonly forgeActions?: MeshForgeActionExtras<Msg> | undefined
}

const tabTitle = <Msg>(
  tab: MeshWorkspaceTab,
  options: MeshWorkspaceViewOptions<Msg>
): string => {
  switch (tab) {
    case "earn":
      return "Earn"
    case "network":
      return "Swarm"
    case "playground":
      return "Playground"
    case "forge":
      return "Forge"
    case "api":
      return "API Keys"
    case "credits":
      return "Credits"
    case "wallet":
      return options.walletTabLabel ?? "Wallet"
  }
}

/**
 * Stateless, data-driven Darklit Model Mesh workspace (`@openagentsinc/ui/desktop-kit`).
 *
 * - Strictly obeys `docs/design/DESIGN-BIBLE.md` and shares `PlatformConsoleShell`.
 * - Contains zero mock data; callers supply live state and message callbacks.
 * - Default v1.0 renders USD-credit / NIP-XP views only; an optional Wallet item mounts
 *   strictly when `options.walletSlot` is explicitly passed.
 */
export const MeshWorkspaceView = <Msg>(
  h: Html.H<Msg>,
  options: MeshWorkspaceViewOptions<Msg> & MeshWorkspaceViewExtensions<Msg>
) => {
  const hasWalletSlot = options.walletSlot !== undefined && options.walletSlot !== null
  const hasForge = options.forge !== undefined
  const hasEarn = options.earn !== undefined
  const activeTab: MeshWorkspaceTab =
    options.tab === "wallet" && !hasWalletSlot
      ? "credits"
      : options.tab === "forge" && !hasForge
        ? "network"
        : options.tab === "earn" && !hasEarn
          ? "network"
          : options.tab
  const notice = normalizeNotice(options.notice)

  const noticeBanner =
    notice !== null
      ? h.div
          .class("oa-mc-notice")
          .attrs({ "data-testid": "mesh-workspace-notice" })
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
      : null

  if (!options.authenticated) {
    const publicNodes = options.overview?.onlineNodes ?? options.onlineNodes
    return h.div
      .class("oa-mc-unauth-shell")
      .style({ background: "var(--oa-void)" })
      .attrs({ "data-testid": options.testId ?? "mesh-workspace" })
      .children(
        h.header.class("oa-mc-unauth-header").children(
          h.div.class("oa-mc-header-group").children(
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
            h.div.class("oa-mc-brand").children(
              RingGlyph(h, { state: "mark", size: 14, label: "OpenAgents" }),
              h.span.class("oa-mc-brand-title").children("Model Mesh")
            )
          ),
          h.div.class("oa-mc-stat-inline").children(
            RingGlyph(h, {
              state: publicNodes > 0 ? "semantic" : "idle",
              tone: "ok",
              size: 10,
              decorative: true
            }),
            InlinePair(h, { primary: String(publicNodes), muted: "online" })
          )
        ),
        noticeBanner,
        h.main.class("oa-mc-main").children(renderUnauthenticatedOverview(h, options))
      )
  }

  const consumeItems: Array<PlatformConsoleNavItem<Msg>> = [
    {
      key: "playground",
      label: "Playground",
      icon: "terminal",
      href: options.playgroundHref ?? "/playground",
      active: activeTab === "playground",
      testId: "mesh-workspace-nav-playground"
    },
    ...(hasForge
      ? [
          {
            key: "forge",
            label: "Forge",
            icon: "sparkles" as const,
            active: activeTab === "forge",
            onClick: options.onTabChange ? () => options.onTabChange!("forge") : undefined,
            href: options.onTabChange ? undefined : "/mesh/forge",
            testId: "mesh-workspace-nav-forge"
          }
        ]
      : []),
    {
      key: "api",
      label: "API Keys",
      icon: "key",
      active: activeTab === "api",
      onClick: options.onTabChange ? () => options.onTabChange!("api") : undefined,
      href: options.onTabChange ? undefined : "/mesh/api",
      testId: "mesh-workspace-nav-api"
    },
    {
      key: "credits",
      label: "Credits",
      icon: "credit-card",
      active: activeTab === "credits",
      onClick: options.onTabChange ? () => options.onTabChange!("credits") : undefined,
      href: options.onTabChange ? undefined : "/mesh/credits",
      testId: "mesh-workspace-nav-credits"
    }
  ]

  if (hasWalletSlot) {
    consumeItems.push({
      key: "wallet",
      label: options.walletTabLabel ?? "Wallet",
      icon: "lock",
      active: activeTab === "wallet",
      onClick: options.onTabChange ? () => options.onTabChange!("wallet") : undefined,
      testId: "mesh-workspace-nav-wallet"
    })
  }

  const navSections: ReadonlyArray<PlatformConsoleNavSection<Msg>> = [
    {
      key: "consume",
      label: "Consume",
      items: consumeItems
    },
    {
      key: "supply",
      label: "Supply",
      items: [
        {
          key: "network",
          label: "Swarm",
          icon: "rings",
          active: activeTab === "network",
          onClick: options.onTabChange ? () => options.onTabChange!("network") : undefined,
          href: options.onTabChange ? undefined : "/mesh/network",
          testId: "mesh-workspace-nav-network"
        },
        ...(hasEarn
          ? [
              {
                key: "earn",
                label: "Earn",
                icon: "activity" as const,
                active: activeTab === "earn",
                indicator: options.earning ? ("working" as const) : undefined,
                onClick: options.onTabChange ? () => options.onTabChange!("earn") : undefined,
                href: options.onTabChange ? undefined : "/mesh/earn",
                testId: "mesh-workspace-nav-earn"
              }
            ]
          : [])
      ]
    }
  ]

  const chatFooterItem: PlatformConsoleNavItem<Msg> =
    options.onBack !== undefined
      ? {
          key: "chat",
          label: "Chat",
          icon: "message-square",
          onClick: options.onBack,
          testId: "mesh-back-chat"
        }
      : options.backHref !== undefined
        ? {
            key: "chat",
            label: "Chat",
            icon: "message-square",
            href: options.backHref,
            testId: "mesh-back-chat"
          }
        : {
            key: "chat",
            label: "Chat",
            icon: "message-square",
            href: "/chat",
            testId: "mesh-workspace-nav-chat"
          }

  const bottomLinks: ReadonlyArray<PlatformConsoleNavItem<Msg>> = [
    chatFooterItem,
    {
      key: "models",
      label: "Models",
      icon: "layers",
      href: "/models",
      testId: "mesh-workspace-nav-models"
    },
    {
      key: "docs",
      label: "Docs",
      icon: "file-text",
      href: "/docs",
      native: true,
      testId: "mesh-workspace-nav-docs"
    }
  ]

  const activeContent =
    activeTab === "earn"
      ? renderEarnView(h, options)
      : activeTab === "network"
        ? renderNetworkView(h, options, { piratefaceSlot: options.piratefaceSlot })
        : activeTab === "playground"
          ? renderPlaygroundView(h, options)
          : activeTab === "forge"
            ? renderForgeView(h, options, options.forgeActions)
            : activeTab === "api"
              ? renderApiView(h, options)
              : activeTab === "wallet" && hasWalletSlot
                ? h.div.class("oa-mc-column").children(options.walletSlot)
                : renderCreditsView(h, options)

  return PlatformConsoleShell(h, {
    testId: options.testId ?? "mesh-workspace",
    className: "oa-mc-console-shell",
    orgLabel: "Model Mesh",
    orgHref: "/",
    orgTestId: "mesh-workspace-nav-org",
    title: tabTitle(activeTab, options),
    leftOpen: options.leftOpen ?? true,
    onToggleLeft: options.onToggleLeft,
    mobileNavMode: options.onToggleLeft !== undefined ? "drawer" : "inline",
    navSections,
    bottomLinks,
    topbarRight: h.div.class("oa-mc-header-stats").children(
      h.div.class("oa-mc-stat-inline").children(
        RingGlyph(h, {
          state: options.onlineNodes > 0 ? "semantic" : "idle",
          tone: "ok",
          size: 10,
          decorative: true
        }),
        InlinePair(h, { primary: String(options.onlineNodes), muted: "online" })
      ),
      h.span
        .class("oa-mc-balance")
        .attrs({ "data-testid": "mesh-header-balance" })
        .children(formatMeshUsd(options.balanceCents)),
      hasEarn
        ? RingGlyph(h, {
            state: options.earning ? "working" : "idle",
            size: 12,
            label: options.earning ? "Earning active" : "Earning paused"
          })
        : null
    ),
    banner: noticeBanner,
    main: h.main.class("oa-mc-main").children(activeContent)
  })
}
