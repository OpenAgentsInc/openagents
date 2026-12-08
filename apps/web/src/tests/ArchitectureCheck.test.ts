import { describe, expect, it } from "vitest"
// @ts-expect-error ESM script module outside src/
import * as checkArchMod from "../../scripts/check-architecture.mjs"

const {
  ALLOWED_ROUTE_AUTH_SCOPES,
  EFFECT_RATCHET_CEILINGS,
  auditEffectHygiene,
  auditEffectRatchetFile,
  auditRouteFile,
  auditTestFile,
  parseRouteAuthRegistry,
  runArchitectureCheck
} = checkArchMod as {
  readonly ALLOWED_ROUTE_AUTH_SCOPES: ReadonlySet<string>
  readonly EFFECT_RATCHET_CEILINGS: Readonly<Record<string, number>>
  readonly parseRouteAuthRegistry: (
    content: string,
    filePath?: string
  ) => {
    readonly staticPolicies: Map<string, string>
    readonly namedSpecs: Map<string, { method: string | null; path: string | null; authScope: string | null }>
    readonly registeredModules: Set<string>
    readonly violations: ReadonlyArray<string>
  }
  readonly auditRouteFile: (
    relPath: string,
    content: string,
    registry: ReturnType<typeof parseRouteAuthRegistry>
  ) => { readonly routeCount: number; readonly violations: ReadonlyArray<string> }
  readonly auditTestFile: (relPath: string, content: string) => ReadonlyArray<string>
  readonly auditEffectHygiene: (relPath: string, content: string) => ReadonlyArray<string>
  readonly auditEffectRatchetFile: (
    relPath: string,
    content: string
  ) => {
    readonly counts: Readonly<Record<string, number>>
    readonly hardViolations: ReadonlyArray<string>
  }
  readonly runArchitectureCheck: (rootDir?: string) => Promise<{
    readonly ok: boolean
    readonly routeFilesAudited: number
    readonly totalRoutesAudited: number
    readonly testFilesAudited: number
    readonly hygieneFilesAudited: number
    readonly effectRatchetFilesAudited: number
    readonly effectRatchetCounts: Readonly<Record<string, number>>
    readonly violations: ReadonlyArray<string>
  }>
}

describe("scripts/check-architecture.mjs static route-auth, Effect & anti-flake checks", () => {
  it("exposes all 5 canonical RouteAuthScope values", () => {
    expect([...ALLOWED_ROUTE_AUTH_SCOPES].sort()).toEqual([
      "authenticated",
      "internal_secret",
      "oauth_scoped",
      "public",
      "team_member"
    ])
  })

  it("fails loudly when a route in apiRoutes.ts or mcp/*Routes.ts omits an explicit static auth/scope policy", () => {
    const registry = parseRouteAuthRegistry(`
      export const API_ROUTE_AUTH_POLICY = {
        "GET /api/known": "authenticated"
      }
      export const REGISTERED_ROUTE_MODULES = []
    `)
    expect(registry.violations).toEqual([])

    const apiSample = `
      import { HttpRouter } from "effect/http"
      const routes = [
        HttpRouter.route("GET", "/api/known", handler),
        HttpRouter.route("POST", "/api/unprotected-regression", handler)
      ]
    `
    const apiAudit = auditRouteFile("src/server/apiRoutes.ts", apiSample, registry)
    expect(apiAudit.routeCount).toBe(2)
    expect(apiAudit.violations.length).toBe(1)
    expect(apiAudit.violations[0]).toContain("POST /api/unprotected-regression")
    expect(apiAudit.violations[0]).toContain("omits explicit static authScope policy")

    const mcpSample = `
      import { HttpRouter } from "effect/http"
      const routes = [
        HttpRouter.route("POST", "/api/mcp/unscoped-tool", handler)
      ]
    `
    const mcpAudit = auditRouteFile("src/mcp/HttpRoutes.ts", mcpSample, registry)
    expect(mcpAudit.violations.length).toBe(1)
    expect(mcpAudit.violations[0]).toContain("POST /api/mcp/unscoped-tool")
  })

  it("fails when modular route files under src/server/routes/ use raw HttpRouter.route or omit/corrupt authScope", () => {
    const registry = parseRouteAuthRegistry(`
      export const BAD_ROUTE_AUTH_SPECS = {
        badScope: {
          method: "GET",
          path: "/api/bad",
          authScope: "everyone_yolo",
          summary: "invalid"
        }
      }
    `)
    expect(registry.violations.length).toBe(1)
    expect(registry.violations[0]).toContain("invalid authScope")

    const badModularRoute = `
      import { HttpRouter } from "effect/http"
      import { declareRoute } from "./routeAuth.ts"
      const MISSING = { method: "GET", path: "/api/missing", summary: "no scope" }
      const routes = [
        HttpRouter.route("GET", "/api/raw", handler),
        declareRoute(MISSING, handler),
        declareRoute({ method: "POST", path: "/api/bad", authScope: "bogus", summary: "bad" }, handler)
      ]
    `
    const modAudit = auditRouteFile("src/server/routes/sampleRoutes.ts", badModularRoute, registry)
    expect(modAudit.violations.length).toBe(3)
    expect(modAudit.violations[0]).toContain("raw HttpRouter.route")
    expect(modAudit.violations[1]).toContain("omits explicit static authScope")
    expect(modAudit.violations[2]).toContain('invalid authScope "bogus"')
  })

  it("flags unannotated polling loops and long wall-clock sleeps in src/tests/, while honoring justified annotations", () => {
    const flakyTest = `
      it("flaky test", async () => {
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 25))
        }
        await new Promise((r) => setTimeout(r, 250))
      })
    `
    const flakyViolations = auditTestFile("src/tests/Flaky.test.ts", flakyTest)
    expect(flakyViolations.length).toBe(2)
    expect(flakyViolations[0]).toContain("raw timer/sleep polling loop")
    expect(flakyViolations[1]).toContain("wall-clock setTimeout sleep (250ms")

    const unreasonedAnnotation = `
      it("missing reason", async () => {
        // arch-allow-timer:
        await new Promise((r) => setTimeout(r, 200))
      })
    `
    expect(auditTestFile("src/tests/NoReason.test.ts", unreasonedAnnotation).length).toBe(1)

    const allowedWithReason = `
      it("justified subprocess test", async () => {
        // arch-allow-timer: live child HTTP server startup probe
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 25))
        }
        // arch-allow-timer: real-clock external process flush window
        await new Promise((r) => setTimeout(r, 150))
      })
    `
    expect(auditTestFile("src/tests/Justified.test.ts", allowedWithReason)).toEqual([])

    const testClockDriven = `
      it.effect("uses TestClock", () =>
        Effect.gen(function*() {
          const f = yield* Effect.forkChild(Effect.sleep("500 millis"))
          yield* TestClock.adjust("500 millis")
          yield* Fiber.join(f)
        })
      )
    `
    expect(auditTestFile("src/tests/Deterministic.test.ts", testClockDriven)).toEqual([])
  })

  it("enforces Effect hygiene, client process.env isolation, and zero secret persistence boundaries", () => {
    const badClient = `const token = process.env["SECRET_TOKEN"]`
    const clientViolations = auditEffectHygiene("src/client/pages/BadPage.ts", badClient)
    expect(clientViolations.length).toBe(1)
    expect(clientViolations[0]).toContain("direct process.env access")

    const badGen = `
      const run = Effect.gen(function*() {
        const res = await Effect.runPromise(Effect.succeed(1))
        return res
      })
    `
    const genViolations = auditEffectHygiene("src/server/BadService.ts", badGen)
    expect(genViolations.length).toBe(1)
    expect(genViolations[0]).toContain("Effect.runPromise()")

    const badSecretRoute = `
      import { SessionEventStore } from "../SessionEventStore.ts"
      const leak = (store: any) => store.appendEvent("acct", { secret: "oops" })
    `
    const secretViolations = auditEffectHygiene("src/server/routes/secretRoutes.ts", badSecretRoute)
    expect(secretViolations.length).toBe(2)
    expect(secretViolations[0]).toContain("must NEVER import SessionEventStore")
    expect(secretViolations[1]).toContain('must NEVER write to "appendEvent"')
  })

  it("enforces Effect v4 architecture ratchet gates (hard-zero EventEmitter/plain Error + AST debt counters)", () => {
    expect(EFFECT_RATCHET_CEILINGS.eventEmitterClasses).toBe(0)
    expect(EFFECT_RATCHET_CEILINGS.nonWorkerPlainErrorClasses).toBe(0)

    const badSource = `
      import { EventEmitter } from "node:events"
      import * as fs from "node:fs"
      export class BadBus extends EventEmitter {}
      export class BadFailure extends Error {}
      export async function sloppy() {
        const raw = fs.readFileSync("/tmp/x", "utf8")
        const key = process.env.SECRET
        try { await fetch("https://example.com") } catch {}
        Promise.resolve().catch(() => {})
        Effect.runSync(Effect.succeed(raw + key))
        Ref.makeUnsafe(0)
        console.warn("unstructured")
        await new Promise((r) => setTimeout(r, 10))
      }
    `
    const bad = auditEffectRatchetFile("packages/agent/src/badService.ts", badSource)
    expect(bad.hardViolations.length).toBe(2)
    expect(bad.hardViolations[0]).toContain("extends EventEmitter")
    expect(bad.hardViolations[1]).toContain("extends Error")
    expect(bad.counts.fsSyncCalls).toBe(1)
    expect(bad.counts.rawProcessEnvReads).toBe(1)
    expect(bad.counts.rawFetchCalls).toBe(1)
    expect(bad.counts.swallowedCatches).toBe(2)
    expect(bad.counts.effectRunCalls).toBe(1)
    expect(bad.counts.unsafePrimitiveCalls).toBe(1)
    expect(bad.counts.consoleCalls).toBe(1)
    expect(bad.counts.rawTimerCalls).toBe(1)
    expect(bad.counts.newPromiseCalls).toBe(1)

    // Worker files and string literals containing codegen templates must not false-positive
    const allowedWorker = `
      export class IsolatedWorkerError extends Error {}
      const codegen = "export class GeneratedError extends Error {}"
      // class Commented extends EventEmitter {}
    `
    const workerRes = auditEffectRatchetFile("apps/web/src/client/previewWorker.ts", allowedWorker)
    expect(workerRes.hardViolations).toEqual([])
    expect(workerRes.counts.eventEmitterClasses).toBe(0)
    expect(workerRes.counts.nonWorkerPlainErrorClasses).toBe(0)

    const codegenRes = auditEffectRatchetFile("packages/shared/src/sdk-codegen.ts", `
      const line = "export class WorkspaceActionError extends Error {"
    `)
    expect(codegenRes.hardViolations).toEqual([])
    expect(codegenRes.counts.nonWorkerPlainErrorClasses).toBe(0)
  })

  it("passes full workspace architectural check across all current routes, tests, and modules", async () => {
    const result = await runArchitectureCheck(process.cwd())
    expect(result.violations).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.routeFilesAudited).toBeGreaterThanOrEqual(12)
    expect(result.totalRoutesAudited).toBeGreaterThanOrEqual(200)
    expect(result.testFilesAudited).toBeGreaterThan(50)
    expect(result.hygieneFilesAudited).toBeGreaterThanOrEqual(400)
    expect(result.effectRatchetFilesAudited).toBeGreaterThanOrEqual(1000)
    expect(result.effectRatchetCounts.eventEmitterClasses).toBe(0)
    expect(result.effectRatchetCounts.nonWorkerPlainErrorClasses).toBe(0)
  }, 25_000)
})
