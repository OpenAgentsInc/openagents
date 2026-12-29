import "../bootstrap/registerTsHooks.ts"
import { Effect } from "effect"

const { createZeratulSiteApp } = await import("../bootstrap/app.ts")

const port = Number(process.env["PORT"] ?? "4188")
const host = process.env["HOST"] ?? "127.0.0.1"

const app = createZeratulSiteApp()

const running = await Effect.runPromise(
  app.listen({
    port,
    host,
    installSignalHandlers: true
  })
)

process.stdout.write(`[zeratul-site] Listening on ${running.url}\n`)
