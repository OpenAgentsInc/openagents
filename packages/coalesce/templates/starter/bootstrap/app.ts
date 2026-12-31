import { OPENAGENTS_CLOUD_API_V1_BASE } from "@openagentsinc/coalesce"
import { CoalesceApp } from "@openagentsinc/coalesce/server"
import { createChirpsTable } from "../database/migrations/0001_create_chirps_table.ts"
import { registerApiRoutes } from "../src/routes/api.ts"
import { registerChannels } from "../src/routes/channels.ts"
import { registerWebRoutes } from "../src/routes/web.ts"
import { HomePage } from "../src/surfaces/HomePage.ts"

export const app = CoalesceApp.define({
  name: process.env["APP_NAME"] ?? "Coalesce Starter",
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
  workflows: [{ name: "workspaces.onboard" }],
  surfaces: [HomePage],
  grants: [
    {
      via: ["bootstrap/app.ts", "SupportTriageAgent"],
      capabilities: ["transport.request", "zealot.probe"]
    }
  ],
  psionic: {
    cloudBaseUrl: process.env["OPENAGENTS_API_BASE"] ?? OPENAGENTS_CLOUD_API_V1_BASE,
    getCloudBearerToken: () => process.env["OPENAGENTS_API_KEY"] ?? null
  },
  themes: {
    defaultTheme: "psionic",
    allowed: ["psionic", "darklit", "arcade"]
  },
  shutdownTimeoutMs: Number(process.env["SERVER_SHUTDOWN_TIMEOUT"] ?? "20000")
})

export default app
