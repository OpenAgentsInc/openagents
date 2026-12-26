import "../bootstrap/registerTsHooks.ts"
import { Effect } from "effect"

const { createCoalesceSiteApp } = await import("../bootstrap/app.ts")

const port = Number(process.env["PORT"] ?? "4185")
const host = process.env["HOST"] ?? "127.0.0.1"

const app = createCoalesceSiteApp()

const running = await Effect.runPromise(
  app.listen({
    port,
    host,
    installSignalHandlers: true
  })
)

process.stdout.write(`[coalesce-site] Listening on ${running.url}\n`)
