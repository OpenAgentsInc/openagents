import "../bootstrap/registerTsHooks.ts"
import { Effect } from "effect"

const { createEffuseWebuiApp } = await import("../bootstrap/app.ts")

const port = Number(process.env["PORT"] ?? "4188")
const host = process.env["HOST"] ?? "127.0.0.1"

const webui = await Effect.runPromise(createEffuseWebuiApp())

const running = await Effect.runPromise(
  webui.app.listen({
    port,
    host,
    installSignalHandlers: true
  })
)

process.stdout.write(
  `[effuse-webui] Listening on ${running.url} (ws: ${running.wsUrl ?? "disabled"})\n`
)
