/**
 * `Coalesce -> Effuse` 2-Layer Composition & Client Purity Verification Suite.
 *
 * Verifies:
 *   1. `CoalesceApp.define(...)` wraps `EffuseApp.define(...)` cleanly (`grants`, `psionic` `/api/v1`
 *      governance, GPU tier surface checks, `CoalescePage` `#__COALESCE_PAGE__` SSR + `X-Coalesce`
 *      visits, `SimClock` `coaxEpochMs` synchronization over `VirtualClock.onTick`, and
 *      `verifyCoaxPersistedCompat`).
 *   2. `packages/coalesce/src/index.ts` (client root) and its transitive local/Effuse client graph
 *      contain `0` imports from `@openagentsinc/server-core/server` or `node:*`.
 */
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Option, Result, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  COALESCE_HEADER,
  COALESCE_PAGE_SCRIPT_ID,
  createCoalesceLiveClient,
  createCoalesceRpcClient,
  createEffuseRpcClient,
  fetchCoalescePageVisit,
  OPENAGENTS_CLOUD_API_V1_BASE,
  PsionicService,
  readEmbeddedCoalescePage
} from "../src/index.ts"
import {
  CoalesceApp,
  CoalescePage,
  verifyCoaxPersistedCompat
} from "../src/server/index.ts"
import {
  makeSimClock,
  SimClock,
  SimClockLayer,
  VirtualClock
} from "../src/testing/index.ts"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const COALESCE_SRC_DIR = path.resolve(__dirname, "../src")
const SERVER_CORE_SRC_DIR = path.resolve(__dirname, "../../server-core/src")
const FORBIDDEN_GOOGLE_URL = ["https://generativelanguage", ".googleapis.com/v1beta"].join("")
const FORBIDDEN_GOOGLE_ENV_KEY = ["GEMINI", "API", "KEY"].join("_")

function collectImportSpecifiers(sourceCode: string): ReadonlyArray<string> {
  const specs: Array<string> = []
  const re = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g
  for (const m of sourceCode.matchAll(re)) {
    if (m[1]) specs.push(m[1])
  }
  const dynRe = /import\(\s*["']([^"']+)["']\s*\)/g
  for (const m of sourceCode.matchAll(dynRe)) {
    if (m[1]) specs.push(m[1])
  }
  return specs
}

function resolveLocalTsFile(fromFile: string, specifier: string): string | null {
  const rawTarget = path.resolve(path.dirname(fromFile), specifier)
  const candidates = [
    rawTarget,
    rawTarget.replace(/\.js$/, ".ts"),
    rawTarget.replace(/\.mjs$/, ".ts"),
    `${rawTarget}.ts`,
    path.join(rawTarget, "index.ts")
  ]
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) {
      return c
    }
  }
  return null
}

describe("Coalesce -> Effuse 2-Layer Composition & Client Purity", () => {
  it("keeps packages/coalesce/src/index.ts 100% client-safe with 0 @openagentsinc/server-core/server or node:* imports", () => {
    const entryFile = path.join(COALESCE_SRC_DIR, "index.ts")
    const visited = new Set<string>()
    const queue: Array<string> = [entryFile]
    const violations: Array<string> = []

    while (queue.length > 0) {
      const current = queue.shift()!
      if (visited.has(current)) continue
      visited.add(current)

      const content = fs.readFileSync(current, "utf8")
      const rel = path.relative(path.resolve(COALESCE_SRC_DIR, "../.."), current)
      const specs = collectImportSpecifiers(content)

      for (const spec of specs) {
        if (spec.startsWith("node:")) {
          violations.push(`${rel} -> forbidden node builtin "${spec}"`)
          continue
        }
        if (
          spec.includes("@openagentsinc/server-core/server") ||
          spec.includes("@openagentsinc/coalesce/server")
        ) {
          violations.push(`${rel} -> forbidden server subpath "${spec}"`)
          continue
        }
        if (spec === "@openagentsinc/server-core") {
          queue.push(path.join(SERVER_CORE_SRC_DIR, "index.ts"))
          continue
        }
        if (spec === "@openagentsinc/server-core/page") {
          queue.push(path.join(SERVER_CORE_SRC_DIR, "page", "index.ts"))
          continue
        }
        if (spec.startsWith(".")) {
          const resolved = resolveLocalTsFile(current, spec)
          if (resolved) {
            if (resolved.includes(`${path.sep}server${path.sep}`)) {
              violations.push(`${rel} -> forbidden relative server module "${spec}"`)
            } else {
              queue.push(resolved)
            }
          }
        }
      }
    }

    expect(visited.size).toBeGreaterThanOrEqual(8)
    expect(violations).toEqual([])
  })

  it("wraps EffuseApp.define with Coalesce pillars (grants, /api/v1 governance, GPU bounds, PsionicService layer, CoalescePage SSR + X-Coalesce visits)", async () => {
    // 1. Invalid Grant capability + forbidden cloud URL + invalid GPU drain budget caught upfront!
    const invalidApp = CoalesceApp.define({
      name: "invalid-coalesce-app",
      env: {
        [FORBIDDEN_GOOGLE_ENV_KEY]: "AIzaForbiddenKey"
      },
      grants: [
        {
          via: ["bootstrap/app.ts"],
          capabilities: ["unadmitted.rogue.rpc"]
        }
      ],
      gpu: {
        defaultMode: "native-underlay",
        maxBgDrainMs: 500
      },
      psionic: {
        cloudBaseUrl: FORBIDDEN_GOOGLE_URL
      }
    })

    const issues = invalidApp.validateBoot()
    expect(issues.some((i) => i.code === "unadmitted_rpc_method")).toBe(true)
    expect(issues.some((i) => i.code === "cloud_url_forbidden")).toBe(true)
    expect(issues.some((i) => i.code === "invalid_gpu_bg_drain")).toBe(true)

    const bootFail = await Effect.runPromise(Effect.result(invalidApp.boot()))
    expect(Result.isFailure(bootFail)).toBe(true)
    if (Result.isFailure(bootFail)) {
      expect(bootFail.failure._tag).toBe("CoalesceBootValidationError")
    }

    // 2. Valid CoalesceApp wraps EffuseApp, injects PsionicService, and renders __COALESCE_PAGE__ + X-Coalesce!
    const StatusPage = CoalescePage.define({
      component: "WorkbenchStatus",
      title: "Workbench",
      propsSchema: Schema.Struct({
        activeTier: Schema.String,
        creditsFormatted: Schema.String
      }),
      render: (h, props) =>
        h.main.children(
          h.h1.children("Workbench"),
          h.p.children(`${props.activeTier} · ${props.creditsFormatted}`)
        )
    })

    const validApp = CoalesceApp.define({
      name: "valid-coalesce-app",
      config: {
        assetVersion: "gen_42"
      },
      grants: [
        {
          via: ["bootstrap/app.ts", "WorkbenchStatus"],
          capabilities: ["core.ping", "gpu.surface.set", "zealot.probe"]
        }
      ],
      surfaces: [
        {
          component: "WorkbenchStatus",
          theme: "psionic",
          requiredCapabilities: [
            {
              via: ["bootstrap/app.ts", "WorkbenchStatus"],
              capability: "gpu.surface.set"
            }
          ]
        }
      ],
      gpu: {
        defaultMode: "webgpu",
        maxBgDrainMs: 150
      },
      authority: {
        oa3eVersion: 3,
        otaHealthWindowMs: 30_000,
        otaMaxQuarantineStrikes: 2
      },
      psionic: {
        cloudBaseUrl: OPENAGENTS_CLOUD_API_V1_BASE
      },
      routes: (router) => {
        router.get("/workbench", (ctx) =>
          Effect.gen(function* () {
            const psionic = yield* PsionicService
            const tier = yield* psionic.activeTier
            return yield* StatusPage.render(ctx, {
              activeTier: tier,
              creditsFormatted: "$10.00",
              lazyMetrics: CoalescePage.lazy(() => Effect.succeed({ fps: 120 }))
            })
          })
        )
      }
    })

    expect(validApp.validateBoot()).toEqual([])
    expect(validApp.effuseApp.name).toBe("valid-coalesce-app")

    // Initial HTML SSR embeds `#__COALESCE_PAGE__` and `data-coalesce-component`
    const ssrResp = await validApp.handle(new Request("http://localhost:3000/workbench"))
    expect(ssrResp.status).toBe(200)
    expect(ssrResp.headers.get("Vary")).toContain(COALESCE_HEADER)
    const html = await ssrResp.text()
    expect(html).toContain(`id="${COALESCE_PAGE_SCRIPT_ID}"`)
    expect(html).toContain('data-coalesce-component="WorkbenchStatus"')
    expect(html).toContain('data-color-theme="psionic"')

    const embedded = readEmbeddedCoalescePage(html)
    expect(Option.isSome(embedded)).toBe(true)
    if (Option.isSome(embedded)) {
      expect(embedded.value.component).toBe("WorkbenchStatus")
      expect(embedded.value.version).toBe("gen_42")
      expect(embedded.value.props["activeTier"]).toBe("LocalOnDevice")
      expect(embedded.value.props["creditsFormatted"]).toBe("$10.00")
      expect(embedded.value.props["lazyMetrics"]).toBeUndefined()
    }

    // Client X-Coalesce partial visit evaluates lazy prop & returns JSON envelope
    const partialVisit = await Effect.runPromise(
      fetchCoalescePageVisit("http://localhost:3000/workbench", {
        version: "gen_42",
        partialComponent: "WorkbenchStatus",
        only: ["lazyMetrics"],
        fetchImpl: (url, init) => validApp.handle(new Request(url, init))
      })
    )
    expect(partialVisit.kind).toBe("page")
    if (partialVisit.kind === "page") {
      expect(partialVisit.page.props["lazyMetrics"]).toEqual({ fps: 120 })
      expect(partialVisit.page.props["creditsFormatted"]).toBeUndefined()
    }

    // Stale asset version triggers 409 + X-Coalesce-Location
    const mismatchVisit = await Effect.runPromise(
      fetchCoalescePageVisit("http://localhost:3000/workbench", {
        version: "gen_41",
        fetchImpl: (url, init) => validApp.handle(new Request(url, init))
      })
    )
    expect(mismatchVisit).toEqual({
      kind: "location",
      status: 409,
      location: "http://localhost:3000/workbench"
    })
  })

  it("synchronizes SimClock coaxEpochMs with Effuse VirtualClock.onTick and verifies coax compat", async () => {
    const observedEpochs: Array<bigint> = []
    const sim = makeSimClock("2026-12-25T00:00:00.000Z")
    const initialEpoch = sim.coaxEpochMs()
    const unsubscribe = sim.onCoaxSync((epoch) => {
      observedEpochs.push(epoch)
    })

    await Effect.runPromise(sim.travel("5 seconds"))
    expect(sim.coaxEpochMs()).toBe(initialEpoch + 5_000n)
    expect(observedEpochs).toEqual([initialEpoch + 5_000n])
    unsubscribe()

    // Also verify VirtualClock.travel advances SimClock.coaxEpochMs inside SimClockLayer!
    const layerSynced = await Effect.runPromise(
      Effect.gen(function* () {
        const start = yield* SimClock.coaxEpochMs()
        yield* VirtualClock.travel("2 minutes")
        const after = yield* SimClock.coaxEpochMs()
        return after - start
      }).pipe(Effect.provide(SimClockLayer("2026-12-25T00:00:00.000Z")))
    )
    expect(layerSynced).toBe(120_000n)

    // Verify `verifyCoaxPersistedCompat` invokes coaxBinPath with ["compat", baseline, candidate]
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "coax-compat-layer-"))
    try {
      const fakeCoaxBin = path.join(tmpDir, "fake-coax.mjs")
      fs.writeFileSync(
        fakeCoaxBin,
        `#!/usr/bin/env node\nconst args = process.argv.slice(2);\nif (args[0] !== "compat") process.exit(2);\nif (args[2] && args[2].includes("incompatible")) { console.error("E0950: incompatible field type"); process.exit(1); }\nconsole.log("compat ok: " + args.length);\n`,
        { mode: 0o755 }
      )
      const baseSurface = path.join(tmpDir, "prod.surface")
      const okCandidate = path.join(tmpDir, "state-ok.coax")
      const badCandidate = path.join(tmpDir, "state-incompatible.coax")
      fs.writeFileSync(baseSurface, "surface v1\n")
      fs.writeFileSync(okCandidate, "#persisted;\n")
      fs.writeFileSync(badCandidate, "#persisted;\n")

      const okRes = await Effect.runPromise(
        verifyCoaxPersistedCompat({
          baselineSurfacePath: baseSurface,
          candidateCoaxPath: okCandidate,
          coaxBinPath: fakeCoaxBin,
          cwd: tmpDir
        })
      )
      expect(okRes).toEqual({ compatible: true, stdout: "compat ok: 3" })

      const failRes = await Effect.runPromise(
        Effect.result(
          verifyCoaxPersistedCompat({
            baselineSurfacePath: baseSurface,
            candidateCoaxPath: badCandidate,
            coaxBinPath: fakeCoaxBin,
            cwd: tmpDir
          })
        )
      )
      expect(Result.isFailure(failRes)).toBe(true)
      if (Result.isFailure(failRes)) {
        expect(failRes.failure.code).toBe("compat_failed")
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("enforces requirePersistentDbInProduction fail-closed boot guard and re-exports client-safe RPC/Live clients (#15129)", async () => {
    expect(typeof createCoalesceLiveClient).toBe("function")
    expect(typeof createCoalesceRpcClient).toBe("function")
    expect(createCoalesceRpcClient).toBe(createEffuseRpcClient)

    const prodBaseEnv = {
      APP_ENV: "production",
      APP_KEY: `base64:${Buffer.alloc(32, 7).toString("base64")}`,
      TRUSTED_HOSTS: "openagents.com"
    }

    const missingDbApp = CoalesceApp.define({
      name: "coalesce-prod-missing-db",
      env: prodBaseEnv,
      requirePersistentDbInProduction: true
    })
    expect(missingDbApp.validateBoot().some((i) => i.code === "missing_persistent_db")).toBe(true)
    const missingBootRes = await Effect.runPromise(Effect.result(missingDbApp.boot()))
    expect(Result.isFailure(missingBootRes)).toBe(true)
    if (Result.isFailure(missingBootRes)) {
      expect(missingBootRes.failure._tag).toBe("CoalesceBootValidationError")
    }

    for (const memUrl of [":memory:", "sqlite::memory:", "sqlite://:memory:"]) {
      const memDbApp = CoalesceApp.define({
        name: "coalesce-prod-memory-db",
        env: { ...prodBaseEnv, DATABASE_URL: memUrl },
        requirePersistentDbInProduction: true
      })
      expect(memDbApp.validateBoot().some((i) => i.code === "ephemeral_db_forbidden")).toBe(true)
      const memBootRes = await Effect.runPromise(Effect.result(memDbApp.boot()))
      expect(Result.isFailure(memBootRes)).toBe(true)
      if (Result.isFailure(memBootRes)) {
        expect(memBootRes.failure._tag).toBe("CoalesceBootValidationError")
      }
    }

    const durablePgApp = CoalesceApp.define({
      name: "coalesce-prod-pg-ok",
      env: prodBaseEnv,
      db: {
        dialect: "postgres",
        writeUrl: "postgres://oa_web@/openagents_prod?host=/cloudsql/openagentsgemini:us-central1:khala-sync-pg"
      },
      requirePersistentDbInProduction: true
    })
    expect(durablePgApp.validateBoot()).toEqual([])
  })
})
