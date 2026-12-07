import { AppMsg } from "./msg.ts"

/** What picking a destination does. `null` for an id that only changes the shell. */
export const appNavTreeTarget = (id: string): AppMsg | null => {
  if (id.startsWith("thread:")) return AppMsg.SelectedConversation({ id: id.slice("thread:".length) })
  if (id.startsWith("project:")) return AppMsg.TpOpenedProject({ projectId: id.slice("project:".length) })
  switch (id) {
    case "threads:new":
      return AppMsg.StartedNewConversation()
    case "projects:all":
      return AppMsg.TpOpenedProjects()
    case "agents:voice":
      return AppMsg.ToggledVoiceView()
    case "agents:teams":
      return AppMsg.TpOpenedTeams()
    case "agents:docs":
      return AppMsg.DocsOpened({ docId: null })
    case "agents:environments":
      return AppMsg.EnvOpenedEnvironments()
    case "agents:swarm":
      return AppMsg.SwarmOpenedView({})
    case "settings:profile":
      return AppMsg.RequestedOpenSettings()
    case "settings:credits":
      return AppMsg.RequestedOpenSettings()
    case "settings:login":
      return AppMsg.RequestedSignInFromLocalOnly()
    case "settings:logout":
      return AppMsg.RequestedLogout()
    default:
      return null
  }
}
