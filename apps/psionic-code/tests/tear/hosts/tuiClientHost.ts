import { createPsionicClientProcessHost } from "./psionicClientHostCore.ts"

export const tuiClientHost = createPsionicClientProcessHost("tui")

if (import.meta.main) {
  await tuiClientHost.serve()
}
