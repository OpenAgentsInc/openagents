import { readEmbeddedCoalescePage } from "@openagentsinc/coalesce"
import { Option } from "effect"
import type { Html } from "effect/ui/html"
import type { AppRoute } from "@openagentsinc/shared/routes.ts"
import { ThemeProvider } from "@openagentsinc/ui"
import { BlogPostPage } from "../../pages/BlogPostPage.ts"
import { ChangelogPage } from "../../pages/ChangelogPage.ts"
import { DownloadPage } from "../../pages/DownloadPage.ts"
import {
  ExplorerActorPage,
  ExplorerArtifactPage,
  ExplorerOverviewPage,
  ExplorerPage,
  ExplorerTxPage
} from "../../pages/ExplorerPage.ts"
import { LanderPage } from "../../pages/LanderPage.ts"
import { PsionicCodeMinimalPage, PsionicCodePage } from "../../pages/PsionicCodePage.ts"
import { ModelDetailPage } from "../../pages/ModelDetailPage.ts"
import { ModelsPage } from "../../pages/ModelsPage.ts"
import { PlaygroundPage } from "../../pages/PlaygroundPage.ts"
import { PluginConsolePage } from "../../pages/PluginConsolePage.ts"
import {
  PublicProjectDetailPage,
  PublicProjectsDirectoryPage,
  PublicTeamPage
} from "../../pages/PublicProjectsPage.ts"
import { SharedSessionPage } from "../../pages/SharedSessionPage.ts"
import { StatusPage } from "../../pages/StatusPage.ts"
import { SwarmShowcasePage } from "../../pages/SwarmShowcasePage.ts"

/**
 * Renders unauthenticated public web routes.
 */
export const renderPublicRouteIfMatched = <Msg>(
  h: Html.H<Msg>,
  route: AppRoute
) => {
  switch (route._tag) {
    case "Lander":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(LanderPage(h, { key: "lander", props: {} }))

    case "PsionicCode":
      return ThemeProvider(h, {
        theme: "dark",
        className: "fixed inset-0 h-dvh w-full overflow-hidden bg-surface"
      }).children(PsionicCodePage(h, { key: "psionic-code", props: {} }))

    case "PsionicCodeMinimal":
      return ThemeProvider(h, {
        theme: "dark",
        className: "fixed inset-0 h-dvh w-full overflow-hidden bg-surface"
      }).children(PsionicCodeMinimalPage(h, { key: "psionic-code-minimal", props: {} }))

    case "Models":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(ModelsPage(h, { key: "models", props: {} }))

    case "ModelDetail":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        ModelDetailPage(h, {
          key: `model-detail-${route.params.slug}`,
          props: { slug: route.params.slug }
        })
      )

    case "Playground":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(PlaygroundPage(h, { key: "playground", props: {} }))

    case "Swarm":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(SwarmShowcasePage(h, { key: "swarm-showcase", props: {} }))

    case "Status":
    case "Stats":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(StatusPage(h, { key: "status-page", props: {} }))

    case "Download":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(DownloadPage(h, { key: "download", props: {} }))

    case "Changelog":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(ChangelogPage(h, { key: "changelog", props: {} }))

    case "PsionicCodeChangelog":
    case "ChangelogPsionicCode":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        ChangelogPage(h, {
          key: "psionic-code-changelog",
          props: { product: "psionic-code" }
        })
      )

    case "BlogIndex":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(BlogPostPage(h, { key: "blog-index", props: { slug: "" } }))

    case "BlogPost":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        BlogPostPage(h, {
          key: `blog-post-${route.params.slug}`,
          props: { slug: route.params.slug }
        })
      )

    case "PublicProjectsIndex":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(PublicProjectsDirectoryPage(h, { key: "public-projects-index", props: {} }))

    case "PublicTeam":
      if (route.params.teamSlug.trim().toLowerCase() === "zealots") {
        return ThemeProvider(h, {
          theme: "dark",
          className: "min-h-screen bg-surface"
        }).children(
          PublicProjectDetailPage(h, {
            key: "public-project-openagents-psionic-zealot",
            props: { teamSlug: "openagents", projectSlug: "psionic-zealot" }
          })
        )
      }
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        PublicTeamPage(h, {
          key: `public-team-${route.params.teamSlug}`,
          props: { teamSlug: route.params.teamSlug }
        })
      )

    case "PublicProject":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        PublicProjectDetailPage(h, {
          key: `public-project-${route.params.teamSlug}-${route.params.projectSlug}`,
          props: {
            teamSlug: route.params.teamSlug,
            projectSlug: route.params.projectSlug
          }
        })
      )

    case "OpenAgentsPublicTeam":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        PublicTeamPage(h, {
          key: "public-team-openagents",
          props: { teamSlug: "openagents" }
        })
      )

    case "OpenAgentsPublicProject":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        PublicProjectDetailPage(h, {
          key: `public-project-openagents-${route.params.projectSlug}`,
          props: {
            teamSlug: "openagents",
            projectSlug: route.params.projectSlug
          }
        })
      )

    case "SharedSession":
      return ThemeProvider(h, {
        theme: "dark",
        className: "fixed inset-0 h-dvh w-full overflow-y-auto overscroll-none bg-surface"
      }).children(
        SharedSessionPage(h, {
          key: `shared-session-${route.params.shareId}`,
          props: { shareId: route.params.shareId }
        })
      )

    case "Explorer": {
      const embedded =
        typeof document !== "undefined" ? readEmbeddedCoalescePage(document) : Option.none()
      const isCoalescePage =
        (Option.isSome(embedded) && embedded.value.component === "ExplorerPage") ||
        (typeof window !== "undefined" &&
          window.location.pathname.startsWith("/explorer/coalesce"))
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        isCoalescePage
          ? ExplorerPage(h, { key: "explorer-coalesce", props: {} })
          : ExplorerOverviewPage(h, {
              key: "explorer-overview",
              props: {
                ...(route.search.q !== undefined ? { initialQuery: route.search.q } : {}),
                ...(route.search.family !== undefined ? { initialFamily: route.search.family } : {}),
                ...(route.search.rail !== undefined ? { initialRail: route.search.rail } : {}),
                ...(route.search.unconfirmed !== undefined
                  ? { initialUnconfirmed: route.search.unconfirmed }
                  : {})
              }
            })
      )
    }

    case "ExplorerTx":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        ExplorerTxPage(h, {
          key: `explorer-tx-${route.params.txId}`,
          props: { txId: route.params.txId }
        })
      )

    case "ExplorerActor":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        ExplorerActorPage(h, {
          key: `explorer-actor-${route.params.actorId}`,
          props: { actorId: route.params.actorId }
        })
      )

    case "ExplorerArtifact":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        ExplorerArtifactPage(h, {
          key: `explorer-artifact-${route.params.artifactKey}`,
          props: { artifactKey: route.params.artifactKey }
        })
      )

    case "ExplorerArtifactWildcard": {
      const wildcardKey =
        typeof window !== "undefined" && window.location.pathname.startsWith("/explorer/artifact/")
          ? decodeURIComponent(window.location.pathname.slice("/explorer/artifact/".length))
          : ""
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        ExplorerArtifactPage(h, {
          key: `explorer-artifact-wildcard-${wildcardKey}`,
          props: { artifactKey: wildcardKey }
        })
      )
    }

    case "Plugins":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(PluginConsolePage(h, { key: "plugin-console", props: {} }))

    default:
      return null
  }
}
