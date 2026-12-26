import "../bootstrap/registerTsHooks.ts"
import { Effect } from "effect"

const { createEffuseSiteApp } = await import("../bootstrap/app.ts")

const port = Number(process.env["PORT"] ?? "4186")
const host = process.env["HOST"] ?? "127.0.0.1"

const app = createEffuseSiteApp()

const running = await Effect.runPromise(
  app.listen({
    port,
    host,
    installSignalHandlers: true
  })
)

process.stdout.write(`[effuse-site] Listening on ${running.url}\n`)
