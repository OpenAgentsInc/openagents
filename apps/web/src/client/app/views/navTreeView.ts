import { Html } from "effect/ui/html"
import { ConnectorTree, type ConnectorTreeNode, NavTree } from "@openagentsinc/ui/workbench"
import { isMobileHost } from "../../services/MobileBridge.ts"
import { isElectronLocalModelHost } from "../bridge.ts"
import { formatAppConversationTitle } from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import { type AppModel } from "../schemas.ts"
import { hasActiveHostSwarmActivity, selectSwarmMonitorHosts } from "./swarmReadOnlyView.ts"

/** Threads and projects shown under a root before `More`. A root holds at most 6 children. */
const NAV_TREE_NAMED = 5

/** Whether the Swarm destination exists on this host right now. */
export const isAppSwarmDestinationVisible = (model: AppModel): boolean => {
  if (isElectronLocalModelHost()) return true
  if (model.authState === "local_only") return false
  const hosts = selectSwarmMonitorHosts(model.env.hosts)
  return isMobileHost() ? hosts.length > 0 : hasActiveHostSwarmActivity(hosts)
}

/**
 * The destination list of the app shell (docs/design/DESIGN-SYSTEM.md §5.7):
 * Threads, Projects, Agents, Settings. The mark opens it on phone and in focus
 * mode. Ids are `root:leaf`, and `thread:<id>` and `project:<id>` for names.
 */
export const buildAppNavTree = (model: AppModel): ReadonlyArray<ConnectorTreeNode> => {
  const isLocalOnly = model.authState === "local_only"
  const threads = model.conversations.slice(0, NAV_TREE_NAMED).map((conv) => ({
    id: `thread:${conv.id}`,
    label: formatAppConversationTitle(conv),
    named: true
  }))
  const projects = model.tp.projects
    .filter((project) => !project.archived)
    .slice()
    .sort((a, b) => (a.pinned !== b.pinned ? (a.pinned ? -1 : 1) : b.updatedAtMs - a.updatedAtMs))
    .slice(0, NAV_TREE_NAMED)
    .map((project) => ({ id: `project:${project.id}`, label: project.name, named: true }))
  return [
    {
      id: "threads",
      label: "Threads",
      icon: "message-square",
      children: [{ id: "threads:new", label: "New" }, ...threads.slice(0, 4), { id: "threads:more", label: "More" }]
    },
    ...(isLocalOnly
      ? []
      : [
          {
            id: "projects",
            label: "Projects",
            icon: "layers" as const,
            children: [...projects, { id: "projects:all", label: "All" }]
          }
        ]),
    {
      id: "agents",
      label: "Agents",
      icon: "bot",
      children: [
        { id: "agents:voice", label: "Voice" },
        ...(isLocalOnly
          ? []
          : [
              { id: "agents:teams", label: "Teams" },
              // A team's docs. Personal has none, so the place shows once a team is chosen.
              ...(model.tp.activeTeamId !== null ? [{ id: "agents:docs", label: "Docs" }] : []),
              { id: "agents:environments", label: "Environments" }
            ]),
        ...(isAppSwarmDestinationVisible(model) ? [{ id: "agents:swarm", label: "Swarm" }] : [])
      ]
    },
    {
      id: "settings",
      label: "Settings",
      icon: "sliders",
      children: [
        { id: "settings:profile", label: "Profile" },
        ...(isLocalOnly ? [] : [{ id: "settings:credits", label: "Credits" }]),
        isLocalOnly ? { id: "settings:login", label: "Log in" } : { id: "settings:logout", label: "Log out" }
      ]
    },
    ...(model.focusMode
      ? [{ id: "settings:focus", label: "Exit focus", icon: "minimize-2" as const }]
      : [])
  ]
}

/** The place the tree marks as current. */
export const appNavTreeCurrentId = (model: AppModel): string | undefined => {
  switch (model.activeView) {
    case "chat":
      return model.conversationId.length > 0 ? `thread:${model.conversationId}` : "threads:new"
    case "projects":
      return "projects:all"
    case "project":
      return model.tp.activeProjectId ? `project:${model.tp.activeProjectId}` : "projects:all"
    case "teams":
      return "agents:teams"
    case "docs":
      return "agents:docs"
    case "environments":
      return "agents:environments"
    case "swarm":
      return "agents:swarm"
    case "voice":
      return "agents:voice"
    case "settings":
      return "settings:profile"
  }
}

export const renderAppNavTree = (h: Html.H<AppMsg>, model: AppModel) =>
  NavTree(h, {
    key: "app-nav-tree",
    open: model.navTreeOpen,
    onClose: AppMsg.ClosedNavTree(),
    testId: "app-nav-tree",
    tree: ConnectorTree(h, {
      key: `app-nav-tree-list-${model.activeView}-${model.conversationId}`,
      props: {
        label: "Navigation",
        nodes: buildAppNavTree(model) as ReadonlyArray<never>,
        testId: "app-nav",
        ...(appNavTreeCurrentId(model) !== undefined ? { currentId: appNavTreeCurrentId(model) } : {})
      },
      onEmit: { Selected: ({ id }) => AppMsg.PickedNavTree({ id }) }
    })
  })
