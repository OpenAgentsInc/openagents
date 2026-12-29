import { Effect } from "effect"
import { createPeonSiteApp } from "../bootstrap/app.ts"

const port = Number(process.env["PORT"] ?? "8080")
const host = process.env["HOST"] ?? "0.0.0.0"

const app = createPeonSiteApp(process.env)

const running = await Effect.runPromise(
  app.listen({
    port,
    host,
    installSignalHandlers: true
  })
)

process.stdout.write(`[peon-site] Cloud Run server listening on ${running.url}\n`)
