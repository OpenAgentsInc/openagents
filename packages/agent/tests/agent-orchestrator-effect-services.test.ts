import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import {
  AgentEngineBootError,
  AgentTurnError,
  LspWorkspaceManagerService,
  SessionMcpHostService,
  isPortAvailableEffect,
  makeLspWorkspaceManagerLayer,
  makeSessionMcpHostLayer
} from "../src/index.ts"

describe("Core packages/agent Effect v4 Orchestrator Services (#14501)", () => {
  it("SessionMcpHostService starts loopback HTTP server inside Scope and releases port on exit", async () => {
    let boundPort = 0

    const url = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* SessionMcpHostService
          boundPort = host.getPort()
          expect(boundPort).toBeGreaterThan(0)
          // Port must be occupied while Scope is active
          const freeWhileOpen = yield* isPortAvailableEffect(boundPort)
          expect(freeWhileOpen).toBe(false)
          return `http://127.0.0.1:${boundPort}`
        }).pipe(
          Effect.provide(
            makeSessionMcpHostLayer({
              hostBackend: {} as never,
              getWorkspaceDir: () => process.cwd(),
              getManagedServers: () => [],
              getExcludedServerIdsForRepo: () => new Set()
            })
          )
        )
      )
    )

    expect(url).toContain("127.0.0.1")
    // Port must be freed once Scope closes
    const freeAfterClose = await Effect.runPromise(isPortAvailableEffect(boundPort))
    expect(freeAfterClose).toBe(true)
  })

  it("LspWorkspaceManagerService disposes cleanly on Scope exit", async () => {
    const ok = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const lsp = yield* LspWorkspaceManagerService
          expect(typeof lsp.dispose).toBe("function")
          return true
        }).pipe(Effect.provide(makeLspWorkspaceManagerLayer()))
      )
    )
    expect(ok).toBe(true)
  })

  it("exposes catchTag-able Schema.TaggedError domain errors for engine boot and turns", async () => {
    const bootTag = await Effect.runPromise(
      Effect.fail(new AgentEngineBootError({ message: "boot failed" })).pipe(
        Effect.catchTag("AgentEngineBootError", (err) => Effect.succeed(err._tag))
      )
    )
    const turnTag = await Effect.runPromise(
      Effect.fail(new AgentTurnError({ sessionId: "s1", message: "turn failed" })).pipe(
        Effect.catchTag("AgentTurnError", (err) => Effect.succeed(`${err._tag}:${err.sessionId}`))
      )
    )
    expect(bootTag).toBe("AgentEngineBootError")
    expect(turnTag).toBe("AgentTurnError:s1")
  })
})
