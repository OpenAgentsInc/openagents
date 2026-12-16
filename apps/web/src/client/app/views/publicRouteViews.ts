import type { Html } from "effect/ui/html"
import type { AppRoute } from "@openagentsinc/shared/routes.ts"
import { ThemeProvider } from "@openagentsinc/ui"
import { BlogPostPage } from "../../pages/BlogPostPage.ts"
import { ChangelogPage } from "../../pages/ChangelogPage.ts"
import { DownloadPage } from "../../pages/DownloadPage.ts"
import { LanderPage } from "../../pages/LanderPage.ts"
import { PsionicCodeMinimalPage, PsionicCodePage } from "../../pages/PsionicCodePage.ts"
import { MarketsPage } from "../../pages/MarketsPage.ts"
import { ModelDetailPage } from "../../pages/ModelDetailPage.ts"
import { ModelsPage } from "../../pages/ModelsPage.ts"
import { PlaygroundPage } from "../../pages/PlaygroundPage.ts"
import { StatusPage } from "../../pages/StatusPage.ts"
import { SwarmShowcasePage } from "../../pages/SwarmShowcasePage.ts"
import {
  PublicProjectDetailPage,
  PublicProjectsDirectoryPage,
  PublicTeamPage
} from "../../pages/PublicProjectsPage.ts"
import { SarahEp289Page } from "../../pages/SarahEp289Page.ts"
import { SarahPrivatePage } from "../../pages/SarahPrivatePage.ts"
import { SarahPage } from "../../pages/SarahPage.ts"

/**
 * Renders unauthenticated public web routes (`/p`, `/openagents`, `/sarah`, `/quantum`)
 * inside the standard dark OpenAgents `ThemeProvider`.
 *
 * - `/sarah` (`/sarah/:sessionToken`) -> Episode 289 Composable General Agent Sarah
 * - `/quantum` (`/quantum/:sessionToken`) -> Post-Quantum Cryptographic Risk & Hardening Advisor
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

    case "Markets":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(MarketsPage(h, { key: "markets", props: {} }))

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

    case "Sarah":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(SarahEp289Page(h, { key: "sarah-ep289", props: {} }))

    case "SarahPrivate":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(SarahPrivatePage(h, { key: "sarah-private", props: {} }))

    case "SarahSession":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        SarahEp289Page(h, {
          key: `sarah-ep289-${route.params.sessionToken}`,
          props: { sessionToken: route.params.sessionToken }
        })
      )

    case "Quantum":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(SarahPage(h, { key: "quantum-funnel", props: {} }))

    case "QuantumSession":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        SarahPage(h, {
          key: `quantum-funnel-${route.params.sessionToken}`,
          props: { sessionToken: route.params.sessionToken }
        })
      )

    case "PublicProjectsIndex":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(PublicProjectsDirectoryPage(h, { key: "public-projects-dir", props: {} }))

    case "PublicTeam":
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        PublicTeamPage(h, {
          key: `public-team-${route.params.teamSlug}`,
          props: { teamSlug: route.params.teamSlug }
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

    default:
      return null
  }
}
