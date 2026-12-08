// Focused dialog host for team sub-panels (Import, Slack, Operators, Connectors)
// extracted from TeamsPage.ts to keep TeamsPage well below the 1500-line ceiling.
import type { Html } from "effect/ui/html"
import { Dialog } from "@openagentsinc/ui/primitives"
import { ScopedConnectorsHost } from "./ScopedConnectorsHost.ts"
import { TeamChatImportHost } from "./TeamChatImportHost.ts"
import { TeamOperatorsHost } from "./TeamOperatorsHost.ts"
import { TeamSlackAgentHost } from "./TeamSlackAgentHost.ts"

export type TeamPanelKind = "none" | "slack" | "connectors" | "import" | "operators"

export interface TeamPanelDialogMember {
  readonly accountId: string
  readonly displayName: string | null | undefined
  readonly email: string | null
}

export interface TeamPanelDialogOptions<Msg> {
  readonly panel: TeamPanelKind
  readonly team: { readonly id: string; readonly name: string } | null
  readonly canManage: boolean
  readonly members: ReadonlyArray<TeamPanelDialogMember>
  readonly onClose: Msg
}

export const renderTeamPanelDialog = <Msg>(
  h: Html.H<Msg>,
  opts: TeamPanelDialogOptions<Msg>
) =>
  Dialog(h, {
    key: "team-panel",
    open: opts.panel !== "none" && opts.team !== null,
    onClose: opts.onClose,
    title:
      opts.panel === "slack"
        ? "Slack"
        : opts.panel === "import"
          ? "Import Chats"
          : opts.panel === "operators"
            ? "Operators"
            : "Connectors",
    size: "lg",
    testId: "team-panel",
    children:
      opts.team === null
        ? h.div
        : opts.panel === "import"
          ? TeamChatImportHost(h, {
              key: `team-chat-import-${opts.team.id}`,
              props: {
                teamId: opts.team.id,
                teamName: opts.team.name,
                members: opts.members.map((m) => ({
                  accountId: m.accountId,
                  name: m.displayName || m.email || "Member",
                  email: m.email
                }))
              }
            })
          : opts.panel === "slack"
            ? TeamSlackAgentHost(h, {
                key: `team-slack-agent-${opts.team.id}`,
                props: {
                  teamId: opts.team.id,
                  teamName: opts.team.name,
                  canManage: opts.canManage
                }
              })
            : opts.panel === "operators"
              ? TeamOperatorsHost(h, {
                  key: `team-operators-${opts.team.id}`,
                  props: {
                    teamId: opts.team.id,
                    teamName: opts.team.name,
                    canManage: opts.canManage
                  }
                })
              : opts.panel === "connectors"
                ? ScopedConnectorsHost(h, {
                    key: `team-scoped-connectors-${opts.team.id}`,
                    props: {
                      scope: "team",
                      scopeId: opts.team.id,
                      scopeLabel: opts.team.name,
                      returnTo: "/teams"
                    }
                  })
                : h.div
  })
