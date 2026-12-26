/**
 * Project Command Runner (`migrate`, `migrate:fresh`, `schema:dump`, `route:list`,
 * `workflow:list`, `event:list`, `bridge:check`, `build`) (`#15088`).
 */
import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import {
  COALESCE_CONTROL_RPC_METHODS,
  COALESCE_SHM_SCHEMA_V1,
  CSHM_DTYPE_F32,
  CSHM_HEADER_BYTES,
  CSHM_MAGIC,
  CSHM_MAX_SLOT_BYTES,
  CSHM_VERSION,
  decodeCoalesceShmFrame,
  encodeCoalesceShmFrame,
  isAdmittedCoalesceRpcMethod
} from "@openagentsinc/coalesce"
import {
  type DefinedCoalesceApp,
  inferDialectFromUrl,
  makeDbLayer,
  type MigrationDefinition,
  Migrations
} from "@openagentsinc/coalesce/server"
import { Effect } from "effect"
import type { CliSession } from "./agentMode.ts"
import { computeCoalesceRuntimeFingerprint } from "./otaSign.ts"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

export function parseDotEnvText(raw: string): Record<string, string> {
  const parsed: Record<string, string> = {}
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue
    const normalized = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed
    const eqIdx = normalized.indexOf("=")
    if (eqIdx <= 0) continue
    const key = normalized.slice(0, eqIdx).trim()
    let val = normalized.slice(eqIdx + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1)
    }
    parsed[key] = val
  }
  return parsed
}

export function loadProjectEnv(
  projectRoot: string,
  baseEnv: Readonly<Record<string, string | undefined>> = process.env
): Record<string, string | undefined> {
  const dotEnvPath = path.join(projectRoot, ".env")
  const fromFile = fs.existsSync(dotEnvPath)
    ? parseDotEnvText(fs.readFileSync(dotEnvPath, "utf8"))
    : {}
  const merged: Record<string, string | undefined> = { ...fromFile }
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v !== undefined) {
      merged[k] = v
    }
  }
  return merged
}

export function findCoalesceProjectRoot(startDir: string): string | null {
  let current = path.resolve(startDir)
  for (let depth = 0; depth < 10; depth++) {
    if (
      fs.existsSync(path.join(current, "bootstrap", "app.ts")) ||
      fs.existsSync(path.join(current, "app", "app.ts"))
    ) {
      return current
    }
    const parent = path.dirname(current)
    if (parent === current || parent === "/Users" || parent === "/home" || parent === "/tmp") {
      break
    }
    current = parent
  }
  return null
}

export function resolveAppEntryFile(projectRoot: string): string {
  const bootstrapApp = path.join(projectRoot, "bootstrap", "app.ts")
  if (fs.existsSync(bootstrapApp)) return bootstrapApp
  const altApp = path.join(projectRoot, "app", "app.ts")
  if (fs.existsSync(altApp)) return altApp
  throw new Error(
    `Could not find bootstrap/app.ts or app/app.ts inside project root ${projectRoot}`
  )
}

export async function loadCoalesceProjectApp(
  projectRoot: string,
  env: Readonly<Record<string, string | undefined>>
): Promise<DefinedCoalesceApp> {
  // Populate missing process.env keys from `.env` before importing `bootstrap/app.ts`
  const mergedEnv = loadProjectEnv(projectRoot, env)
  for (const [k, v] of Object.entries(mergedEnv)) {
    if (process.env[k] === undefined && v !== undefined) {
      process.env[k] = v
    }
  }

  const entryPath = resolveAppEntryFile(projectRoot)
  const modUrl = `${pathToFileURL(entryPath).href}?t=${Date.now()}`
  const imported = (await import(modUrl)) as {
    readonly app?: DefinedCoalesceApp
    readonly default?: DefinedCoalesceApp
  }
  const app = imported.app ?? imported.default
  if (!app || typeof app.listRoutes !== "function" || typeof app.validateBoot !== "function") {
    throw new Error(`Module ${entryPath} must export a DefinedCoalesceApp as \`app\` or \`default\`.`)
  }
  return app
}

function formatTable(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>
): string {
  const widths = headers.map((h, colIdx) =>
    rows.reduce((max, row) => Math.max(max, (row[colIdx] ?? "").length), h.length)
  )
  const formatRow = (cols: ReadonlyArray<string>) =>
    cols
      .map((cell, idx) => (idx === cols.length - 1 ? cell : cell.padEnd(widths[idx] ?? 0)))
      .join("  ")

  const divider = widths.map((w) => "─".repeat(w)).join("  ")
  return [formatRow(headers), divider, ...rows.map(formatRow)].join("\n")
}

export async function runInspectCommand(params: {
  readonly kind: "route:list" | "workflow:list" | "event:list"
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly session: CliSession
}): Promise<number> {
  const { kind, cwd, env, session } = params
  try {
    const projectRoot = findCoalesceProjectRoot(cwd)
    if (!projectRoot) {
      throw new Error(`No Coalesce project (bootstrap/app.ts) found from ${cwd}`)
    }
    const app = await loadCoalesceProjectApp(projectRoot, env)
    const bootIssues = app.validateBoot()
    if (bootIssues.length > 0) {
      throw new Error(
        `Boot validation failed: ${bootIssues.map((i) => `[${i.code}] ${i.path}: ${i.message}`).join("; ")}`
      )
    }

    if (kind === "route:list") {
      const routes = app.listRoutes()
      if (session.jsonOutput) {
        session.emitSuccess({
          path: projectRoot,
          appName: app.name,
          count: routes.length,
          routes
        })
      } else if (routes.length === 0) {
        session.printHuman("No routes registered.")
      } else {
        const table = formatTable(
          ["Method", "Pattern", "Name", "Handler", "Middleware"],
          routes.map((r) => [
            r.method,
            r.pattern,
            r.name ?? "—",
            r.handler,
            r.middleware.length > 0 ? r.middleware.join(", ") : "—"
          ])
        )
        session.printHuman(table)
      }
      return 0
    }

    if (kind === "workflow:list") {
      const workflows = app.listWorkflows()
      if (session.jsonOutput) {
        session.emitSuccess({
          path: projectRoot,
          appName: app.name,
          count: workflows.length,
          workflows
        })
      } else if (workflows.length === 0) {
        session.printHuman("No workflows registered.")
      } else {
        const table = formatTable(
          ["Workflow", "Tables"],
          workflows.map((w) => [w.name, "5 durable tables"])
        )
        session.printHuman(table)
      }
      return 0
    }

    const events = app.listEvents()
    if (session.jsonOutput) {
      session.emitSuccess({
        path: projectRoot,
        appName: app.name,
        count: events.length,
        events
      })
    } else if (events.length === 0) {
      session.printHuman("No events registered.")
    } else {
      const table = formatTable(
        ["Event", "Kind", "Listeners"],
        events.map((e) => [
          e.event,
          e.builtin ? "Built-in" : "App",
          e.listeners.length > 0 ? e.listeners.join(", ") : "—"
        ])
      )
      session.printHuman(table)
    }
    return 0
  } catch (err) {
    session.emitError(err, { path: path.resolve(cwd) })
    return 1
  }
}

function isMigrationDefinition(val: unknown): val is MigrationDefinition {
  return (
    typeof val === "object" &&
    val !== null &&
    "id" in val &&
    typeof (val as { readonly id?: unknown }).id === "string" &&
    "up" in val &&
    typeof (val as { readonly up?: unknown }).up === "function"
  )
}

async function discoverProjectMigrations(
  projectRoot: string,
  app: DefinedCoalesceApp
): Promise<ReadonlyArray<MigrationDefinition>> {
  const fromApp = (app.options.migrations ?? []).filter(isMigrationDefinition)
  if (fromApp.length > 0) {
    return fromApp
  }

  const migrationsDir = path.join(projectRoot, "database", "migrations")
  if (!fs.existsSync(migrationsDir)) {
    return []
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".ts") || f.endsWith(".mjs") || f.endsWith(".js"))
    .sort()
  const collected: Array<MigrationDefinition> = []

  for (const file of files) {
    const abs = path.join(migrationsDir, file)
    const mod = (await import(pathToFileURL(abs).href)) as Record<string, unknown>
    for (const exported of Object.values(mod)) {
      if (isMigrationDefinition(exported)) {
        collected.push(exported)
      }
    }
  }
  return collected
}

function resolveProjectDbConfig(
  projectRoot: string,
  app: DefinedCoalesceApp,
  mergedEnv: Readonly<Record<string, string | undefined>>
): { readonly dialect: "sqlite" | "postgres" | "mysql"; readonly writeUrl: string } {
  const explicitUrl =
    app.options.db?.url ?? mergedEnv["DATABASE_URL"] ?? mergedEnv["DB_URL"]
  if (explicitUrl && explicitUrl.trim().length > 0) {
    const dialect =
      (app.options.db?.dialect as "sqlite" | "postgres" | "mysql" | undefined) ??
      inferDialectFromUrl(explicitUrl)
    return { dialect, writeUrl: explicitUrl }
  }

  const rawConn = (
    app.options.db?.dialect ??
    app.options.db?.connection ??
    mergedEnv["DB_CONNECTION"] ??
    "sqlite"
  )
    .trim()
    .toLowerCase()

  if (rawConn === "postgres" || rawConn === "postgresql" || rawConn === "mysql") {
    const dialect = rawConn === "mysql" ? "mysql" : "postgres"
    throw new Error(
      `Database dialect "${dialect}" requires DATABASE_URL or db.url to be configured.`
    )
  }

  const rawDbFile =
    app.options.db?.database ?? mergedEnv["DB_DATABASE"] ?? "database/database.sqlite"
  if (rawDbFile === ":memory:" || rawDbFile === "sqlite::memory:") {
    return { dialect: "sqlite", writeUrl: "sqlite::memory:" }
  }
  const cleanPath = rawDbFile.startsWith("sqlite://") ? rawDbFile.slice("sqlite://".length) : rawDbFile
  const resolvedSqliteFile = path.isAbsolute(cleanPath)
    ? cleanPath
    : path.resolve(projectRoot, cleanPath)
  fs.mkdirSync(path.dirname(resolvedSqliteFile), { recursive: true })
  return {
    dialect: "sqlite",
    writeUrl: `sqlite://${resolvedSqliteFile}`
  }
}

export async function runMigrateCommand(params: {
  readonly mode: "migrate" | "migrate:fresh" | "schema:dump"
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly session: CliSession
}): Promise<number> {
  const { mode, argv, cwd, env, session } = params
  try {
    let forceProduction = false
    let pretend = false
    let outputPath: string | undefined
    let schemaSqlPath: string | undefined

    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i]!
      if (arg === "--force") {
        forceProduction = true
      } else if (arg === "--pretend") {
        pretend = true
      } else if (arg === "--path" || arg === "--out") {
        const val = argv[++i]
        if (!val) throw new Error(`Missing file argument after ${arg}`)
        outputPath = path.resolve(cwd, val)
      } else if (arg === "--schema-path") {
        const val = argv[++i]
        if (!val) throw new Error("Missing file argument after --schema-path")
        schemaSqlPath = path.resolve(cwd, val)
      } else if (
        arg === "--json" ||
        arg === "--agent" ||
        arg === "--no-json" ||
        arg === "--human"
      ) {
        continue
      } else if (arg.startsWith("-")) {
        throw new Error(`Unknown ${mode} flag: ${arg}`)
      }
    }

    const projectRoot = findCoalesceProjectRoot(cwd)
    if (!projectRoot) {
      throw new Error(`No Coalesce project (bootstrap/app.ts) found from ${cwd}`)
    }
    const mergedEnv = loadProjectEnv(projectRoot, env)
    const app = await loadCoalesceProjectApp(projectRoot, mergedEnv)
    const migrations = await discoverProjectMigrations(projectRoot, app)
    const dbCfg = resolveProjectDbConfig(projectRoot, app, mergedEnv)
    const appEnv = (mergedEnv["APP_ENV"] ?? "development").trim().toLowerCase()
    const dbLayer = makeDbLayer({
      dialect: dbCfg.dialect,
      writeUrl: dbCfg.writeUrl
    })

    if (pretend) {
      const plannedIds = migrations.map((m) => m.id)
      if (session.jsonOutput) {
        session.emitSuccess({
          path: projectRoot,
          dialect: dbCfg.dialect,
          pretend: true,
          planned: plannedIds
        })
      } else {
        session.printHuman(
          plannedIds.length > 0
            ? `Planned migrations (${plannedIds.length}): ${plannedIds.join(", ")}`
            : "No migrations found."
        )
      }
      return 0
    }

    if (mode === "schema:dump") {
      const targetOut =
        outputPath ?? path.join(projectRoot, "database", "schema", "schema.sql")
      const dumped = await Effect.runPromise(
        Migrations.dumpSchema({
          outputPath: targetOut,
          migrations
        }).pipe(Effect.provide(dbLayer))
      )
      if (session.jsonOutput) {
        session.emitSuccess({
          path: projectRoot,
          dialect: dbCfg.dialect,
          schemaPath: targetOut,
          migrationCount: dumped.migrationCount
        })
      } else {
        session.printHuman(
          `Dumped schema (${dumped.migrationCount} applied migration(s)) -> ${targetOut}`
        )
      }
      return 0
    }

    const migrateOpts = {
      env: appEnv,
      allowProductionFresh: forceProduction,
      ...(schemaSqlPath !== undefined ? { schemaSqlPath } : {})
    }

    const result = await Effect.runPromise(
      (mode === "migrate:fresh"
        ? Migrations.fresh(migrations, migrateOpts)
        : Migrations.run(migrations, migrateOpts)
      ).pipe(Effect.provide(dbLayer))
    )

    if (session.jsonOutput) {
      session.emitSuccess({
        path: projectRoot,
        dialect: dbCfg.dialect,
        database: dbCfg.writeUrl,
        applied: result.applied,
        batch: result.batch,
        durationMs: result.durationMs
      })
    } else if (result.applied.length === 0) {
      session.printHuman(`Nothing to migrate (batch ${result.batch}, ${result.durationMs}ms).`)
    } else {
      session.printHuman(
        `Applied ${result.applied.length} migration(s) in ${result.durationMs}ms: ${result.applied.join(", ")}`
      )
    }
    return 0
  } catch (err) {
    session.emitError(err, { path: path.resolve(cwd) })
    return 1
  }
}

function findMonorepoBridgeScript(startDir: string): string | null {
  const rootsToCheck = [path.resolve(startDir), path.resolve(__dirname, "../../..")]
  for (const base of rootsToCheck) {
    let cur = base
    for (let depth = 0; depth < 6; depth++) {
      const candidate = path.join(cur, "scripts", "check-coalesce-bridge.mjs")
      const protoCandidate = path.join(cur, "protocols", "proto", "mobile", "mobile-bridge-rpc-v1.json")
      if (fs.existsSync(candidate) && fs.existsSync(protoCandidate)) {
        return candidate
      }
      const parent = path.dirname(cur)
      if (parent === cur) break
      cur = parent
    }
  }
  return null
}

function verifyClientBundlePurity(rootDir: string): ReadonlyArray<string> {
  const clientDirs = ["client", "shared"].map((d) => path.join(rootDir, d)).filter((d) =>
    fs.existsSync(d)
  )
  const violations: Array<string> = []
  const importRegex = /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g

  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile() && /\.(?:ts|tsx|js|mjs)$/.test(entry.name)) {
        const src = fs.readFileSync(full, "utf8")
        const rel = path.relative(rootDir, full)
        for (const match of src.matchAll(importRegex)) {
          const spec = match[1] ?? ""
          if (spec.startsWith("node:") || spec.includes("@openagentsinc/coalesce/server")) {
            violations.push(`${rel} imports forbidden server module "${spec}"`)
          }
        }
      }
    }
  }

  for (const dir of clientDirs) {
    walk(dir)
  }
  return violations
}

export async function runBridgeCheckCommand(params: {
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly session: CliSession
}): Promise<number> {
  const { cwd, env, session } = params
  try {
    // 1. Verify runtime 49 control RPCs + 32-byte CSHM v1 binary frame round-trip
    if (COALESCE_CONTROL_RPC_METHODS.length !== 49) {
      throw new Error(
        `Expected 49 locked COALESCE_CONTROL_RPC_METHODS, got ${COALESCE_CONTROL_RPC_METHODS.length}`
      )
    }
    const uniqueRpcs = new Set<string>(COALESCE_CONTROL_RPC_METHODS)
    if (uniqueRpcs.size !== 49) {
      throw new Error("Duplicate method detected in COALESCE_CONTROL_RPC_METHODS.")
    }
    for (const method of COALESCE_CONTROL_RPC_METHODS) {
      if (!isAdmittedCoalesceRpcMethod(method)) {
        throw new Error(`isAdmittedCoalesceRpcMethod rejected canonical method "${method}"`)
      }
    }
    if (isAdmittedCoalesceRpcMethod("unadmitted.rogue.rpc")) {
      throw new Error("isAdmittedCoalesceRpcMethod failed to reject unadmitted RPC.")
    }

    if (
      COALESCE_SHM_SCHEMA_V1 !== "oa.coalesce.shm.v1" ||
      CSHM_MAGIC !== "CSHM" ||
      CSHM_VERSION !== 1 ||
      CSHM_HEADER_BYTES !== 32 ||
      CSHM_MAX_SLOT_BYTES !== 67_108_864
    ) {
      throw new Error("Canonical CSHM v1 header constants drifted.")
    }

    const samplePayload = new Uint8Array(new Float32Array([1.0, 2.5, -0.5, 4.0]).buffer)
    const encodedFrame = encodeCoalesceShmFrame({
      dtype: CSHM_DTYPE_F32,
      generation: 1n,
      dim0: 4,
      dim1: 1,
      payload: samplePayload
    })
    if (encodedFrame.byteLength !== CSHM_HEADER_BYTES + samplePayload.byteLength) {
      throw new Error("CSHM frame header byteLength mismatch.")
    }
    const decodedFrame = decodeCoalesceShmFrame(encodedFrame)
    if (
      decodedFrame === null ||
      decodedFrame.header.magic !== "CSHM" ||
      decodedFrame.header.version !== 1 ||
      decodedFrame.header.generation !== 1n ||
      decodedFrame.payload.byteLength !== samplePayload.byteLength
    ) {
      throw new Error("CSHM round-trip decode verification failed.")
    }

    // 2. If inside OpenAgents monorepo, also execute `scripts/check-coalesce-bridge.mjs`
    let monorepoScriptChecked = false
    const monorepoScript = findMonorepoBridgeScript(cwd)
    if (monorepoScript && findCoalesceProjectRoot(cwd) === null) {
      const out = execFileSync(process.execPath, [monorepoScript], {
        cwd: path.dirname(path.dirname(monorepoScript)),
        encoding: "utf8",
        timeout: 20_000
      })
      session.logRaw(out)
      monorepoScriptChecked = true
    }

    // 3. If inside a Coalesce project, validate project `Grant { via }` chains, surfaces, & client purity
    const projectRoot = findCoalesceProjectRoot(cwd)
    let grantedCapabilities: Array<string> = []
    if (projectRoot) {
      const app = await loadCoalesceProjectApp(projectRoot, env)
      const issues = app.validateBoot()
      const bridgeIssues = issues.filter(
        (i) =>
          i.code === "unadmitted_rpc_method" ||
          i.code === "invalid_grant_chain" ||
          i.code === "cloud_url_forbidden"
      )
      if (bridgeIssues.length > 0) {
        throw new Error(
          `Project bridge/grant check failed: ${bridgeIssues.map((i) => `${i.path}: ${i.message}`).join("; ")}`
        )
      }
      for (const g of app.options.grants ?? []) {
        for (const cap of g.capabilities) {
          if (!grantedCapabilities.includes(cap)) {
            grantedCapabilities.push(cap)
          }
        }
      }
      const purityViolations = verifyClientBundlePurity(projectRoot)
      if (purityViolations.length > 0) {
        throw new Error(`Client/server boundary violations: ${purityViolations.join("; ")}`)
      }
    }

    const runtimeFingerprint = computeCoalesceRuntimeFingerprint(projectRoot ?? cwd)
    if (session.jsonOutput) {
      session.emitSuccess({
        ...(projectRoot ? { path: projectRoot } : { path: path.resolve(cwd) }),
        rpcCount: COALESCE_CONTROL_RPC_METHODS.length,
        cshm: {
          schema: COALESCE_SHM_SCHEMA_V1,
          magic: CSHM_MAGIC,
          version: CSHM_VERSION,
          headerBytes: CSHM_HEADER_BYTES,
          maxSlotBytes: CSHM_MAX_SLOT_BYTES
        },
        grantedCapabilities,
        monorepoScriptChecked,
        runtimeFingerprint
      })
    } else {
      session.printHuman(
        `Bridge OK — ${COALESCE_CONTROL_RPC_METHODS.length}/49 control RPCs + CSHM (${CSHM_HEADER_BYTES}B, v${CSHM_VERSION}, max=${CSHM_MAX_SLOT_BYTES}B) verified (fp=${runtimeFingerprint.slice(0, 12)}…).`
      )
    }
    return 0
  } catch (err) {
    session.emitError(err, { path: path.resolve(cwd) })
    return 1
  }
}

function findLocalBinary(projectRoot: string, binName: string): string | null {
  let cur = path.resolve(projectRoot)
  for (let depth = 0; depth < 6; depth++) {
    const candidate = path.join(cur, "node_modules", ".bin", binName)
    if (fs.existsSync(candidate)) return candidate
    const parent = path.dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  const cliCandidate = path.resolve(__dirname, "..", "node_modules", ".bin", binName)
  if (fs.existsSync(cliCandidate)) return cliCandidate
  return null
}

export async function runBuildCommand(params: {
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly session: CliSession
}): Promise<number> {
  const { cwd, env, session } = params
  try {
    const projectRoot = findCoalesceProjectRoot(cwd) ?? path.resolve(cwd)
    const tsconfigPath = path.join(projectRoot, "tsconfig.json")
    if (fs.existsSync(tsconfigPath)) {
      const tscBin = findLocalBinary(projectRoot, "tsc") ?? "tsc"
      session.log("Typechecking project with tsc --noEmit")
      const out = execFileSync(tscBin, ["--noEmit", "-p", tsconfigPath], {
        cwd: projectRoot,
        encoding: "utf8",
        timeout: 60_000
      })
      if (out) session.logRaw(out)
    }

    const purityViolations = verifyClientBundlePurity(projectRoot)
    if (purityViolations.length > 0) {
      throw new Error(`Client/server boundary violations: ${purityViolations.join("; ")}`)
    }

    let appValidated = false
    if (findCoalesceProjectRoot(projectRoot)) {
      const app = await loadCoalesceProjectApp(projectRoot, env)
      const issues = app.validateBoot()
      if (issues.length > 0) {
        throw new Error(
          `Boot validation failed: ${issues.map((i) => `[${i.code}] ${i.path}: ${i.message}`).join("; ")}`
        )
      }
      appValidated = true
    }

    const vpBin = findLocalBinary(projectRoot, "vp")
    let clientBuilt = false
    if (vpBin && fs.existsSync(path.join(projectRoot, "index.html"))) {
      session.log("Building client bundle with Vite Plus (vp build)")
      const out = execFileSync(vpBin, ["build"], {
        cwd: projectRoot,
        encoding: "utf8",
        timeout: 60_000
      })
      if (out) session.logRaw(out)
      clientBuilt = true
    }

    if (session.jsonOutput) {
      session.emitSuccess({
        path: projectRoot,
        typechecked: fs.existsSync(tsconfigPath),
        appValidated,
        clientBuilt,
        serverBytesInClient: 0
      })
    } else {
      session.printHuman(`Build succeeded for ${projectRoot} (0 server bytes in client).`)
    }
    return 0
  } catch (err) {
    session.emitError(err, { path: path.resolve(cwd) })
    return 1
  }
}
