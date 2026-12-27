import { Effect } from "effect"
import { createEffuseWebuiApp } from "../bootstrap/app.ts"

const port = Number(process.env["PORT"] ?? "8080")
const host = process.env["HOST"] ?? "0.0.0.0"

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
