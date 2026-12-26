import { EffuseApp } from "@openagentsinc/effuse/server"
import { createChirpsTable } from "../database/migrations/0001_create_chirps.ts"
import { NotifyFollowers } from "../src/handlers/chirps.ts"
import { registerApiRoutes } from "../src/routes/api.ts"
import { registerChannels } from "../src/routes/channels.ts"
import { registerWebRoutes } from "../src/routes/web.ts"
import { OnboardingWorkflow } from "../src/workflows/OnboardingWorkflow.ts"

export const app = EffuseApp.define({
  name: process.env["APP_NAME"] ?? "Effuse Starter",
  env: process.env,
  routes: (router) => {
    router.health("/up")
    registerWebRoutes(router)
    registerApiRoutes(router)
  },
  channels: registerChannels,
  middleware: {
    global: ["telemetry", "trustProxies", "trustHosts", "trimStrings"],
    web: ["encryptedCookies", "session", "csrf"],
    api: ["throttle:api"],
    realtime: ["throttle:realtime"]
  },
  db: {
    connection: "sqlite",
    database: process.env["DB_DATABASE"] ?? "database/database.sqlite"
  },
  migrations: [createChirpsTable],
  jobs: [NotifyFollowers],
  workflows: [OnboardingWorkflow],
  shutdownTimeoutMs: Number(process.env["SERVER_SHUTDOWN_TIMEOUT"] ?? "20000")
})

export default app
