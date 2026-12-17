import { createPsionicClientProcessHost } from "./psionicClientHostCore.ts"

export const desktopClientHost = createPsionicClientProcessHost("desktop")

if (import.meta.main) {
  await desktopClientHost.serve()
}
