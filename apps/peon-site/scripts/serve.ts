import "../bootstrap/registerTsHooks.ts"
import { Effect } from "effect"

const { createPeonSiteApp } = await import("../bootstrap/app.ts")

const port = Number(process.env["PORT"] ?? "4192")
const host = process.env["HOST"] ?? "127.0.0.1"

const app = createPeonSiteApp()

const running = await Effect.runPromise(
  app.listen({
    port,
    host,
    installSignalHandlers: true
  })
)

process.stdout.write(`[peon-site] Listening on ${running.url}\n`)
