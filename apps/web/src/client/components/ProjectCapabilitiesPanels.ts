/**
 * Darklit Capabilities Panels (`#14559`) — Skills (`openagents.skill.*`),
 * Sealed Remote MCP Proxies (`openagents.connection.mcp.*`), and Browser Recipes
 * (`openagents.browser.*` with live active lease indicator + 1-click `$0.00` Replay).
 */
import type { Html } from "effect/ui/html"
import { Badge, Button } from "@openagentsinc/ui/primitives"
import type {
  BrowserRecipeRow,
  McpConnectionRow,
  SkillBundleRow
} from "./projectAutomationsTypes.ts"

export interface ProjectCapabilitiesPanelsArgs<Msg> {
  readonly skills: ReadonlyArray<SkillBundleRow>
  readonly mcpConnections: ReadonlyArray<McpConnectionRow>
  readonly browserRecipes: ReadonlyArray<BrowserRecipeRow>
  readonly busyId: string | null
  readonly replayStatusBySlug: Readonly<Record<string, string>>
  readonly onReplayRecipe: (recipeSlug: string) => Msg
}

export const renderProjectCapabilitiesPanels = <Msg>(
  h: Html.Builder<Msg>,
  args: ProjectCapabilitiesPanelsArgs<Msg>
) => {
  const {
    skills,
    mcpConnections,
    browserRecipes,
    busyId,
    replayStatusBySlug,
    onReplayRecipe
  } = args

  return h.div
    .attrs({ "data-testid": "project-capabilities-panels" })
    .class("flex flex-col gap-2.5")
    .children(
      // Synced Skills panel
      skills.length > 0
        ? h.div
            .attrs({ "data-testid": "substrate-skills-panel" })
            .class("flex flex-col gap-1.5")
            .children(
              h.span.class("text-xs font-medium text-secondary").children("Skills"),
              ...skills.map((sk) =>
                h.div
                  .key(sk.slug)
                  .attrs({ "data-testid": `substrate-skill-${sk.slug}` })
                  .class("flex items-center justify-between gap-2 rounded-lg border border-subtle bg-surface-tertiary px-2.5 py-2 text-xs")
                  .children(
                    h.div.class("flex min-w-0 flex-col").children(
                      h.span.class("truncate font-medium text-primary").children(sk.title || sk.slug),
                      h.span.class("truncate text-tertiary").children(sk.kb_path)
                    ),
                    Badge(h, {
                      color: "secondary",
                      variant: "soft",
                      size: "sm",
                      children: `v${sk.version}`
                    })
                  )
              )
            )
        : null,

      // Sealed Remote MCP proxies panel
      mcpConnections.length > 0
        ? h.div
            .attrs({ "data-testid": "substrate-mcp-panel" })
            .class("flex flex-col gap-1.5")
            .children(
              h.span.class("text-xs font-medium text-secondary").children("Remote MCP"),
              ...mcpConnections.map((conn) =>
                h.div
                  .key(conn.connection_id)
                  .attrs({ "data-testid": `substrate-mcp-${conn.connection_id}` })
                  .class("flex items-center justify-between gap-2 rounded-lg border border-subtle bg-surface-tertiary px-2.5 py-2 text-xs")
                  .children(
                    h.div.class("flex min-w-0 flex-col").children(
                      h.span.class("truncate font-medium text-primary").children(conn.name),
                      h.span.class("truncate text-tertiary").children(
                        `${conn.cached_tool_count} tools · ${conn.sealed ? "Sealed" : conn.auth_mode}`
                      )
                    ),
                    Badge(h, {
                      color: conn.enabled ? "success" : "secondary",
                      variant: "soft",
                      size: "sm",
                      children: conn.enabled ? "Sealed Proxy" : "Disabled"
                    })
                  )
              )
            )
        : null,

      // Browser Recipes panel (active lease indicator + 1-click $0.00 replay)
      browserRecipes.length > 0
        ? h.div
            .attrs({ "data-testid": "substrate-browser-recipes-panel" })
            .class("flex flex-col gap-1.5")
            .children(
              h.span.class("text-xs font-medium text-secondary").children("Browser Recipes"),
              ...browserRecipes.map((rec) => {
                const isLeased = rec.active_lease_holder !== null
                const replayNote = replayStatusBySlug[rec.recipe_slug] ?? null
                return h.div
                  .key(rec.recipe_slug)
                  .attrs({ "data-testid": `substrate-browser-recipe-${rec.recipe_slug}` })
                  .class("flex flex-col gap-1.5 rounded-lg border border-subtle bg-surface-tertiary p-2.5 text-xs")
                  .children(
                    h.div.class("flex items-center justify-between gap-2").children(
                      h.span.class("truncate font-medium text-primary").children(rec.recipe_slug),
                      h.span
                        .attrs({ "data-testid": `browser-recipe-lease-${rec.recipe_slug}` })
                        .children(
                          Badge(h, {
                            color: isLeased ? "warning" : "success",
                            variant: "soft",
                            size: "sm",
                            children: isLeased ? "Lease Active" : "Lease Free"
                          })
                        )
                    ),
                    h.div.class("truncate text-tertiary").children(
                      `${rec.origin} · ${rec.step_count} steps`
                    ),
                    h.div.class("flex items-center justify-between gap-2").children(
                      Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "2xs",
                        loading: busyId === `recipe:${rec.recipe_slug}`,
                        attrs: { "data-testid": `browser-recipe-replay-${rec.recipe_slug}` },
                        onClick: onReplayRecipe(rec.recipe_slug),
                        children: "Replay ($0.00)"
                      }),
                      replayNote
                        ? h.span
                            .attrs({ "data-testid": `browser-recipe-status-${rec.recipe_slug}` })
                            .class("truncate text-secondary")
                            .children(replayNote)
                        : null
                    )
                  )
              })
            )
        : null
    )
}
