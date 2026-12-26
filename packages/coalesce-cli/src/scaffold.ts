/**
 * `coalesce new <name> [--web | --mobile | --desktop | --fullstack]` Scaffolder (`#15088`).
 *
 * Supports:
 *   1. Fetching `.tar.gz` starter archives from `COALESCE_CLI_REPOSITORIES` (HTTP/HTTPS or local `.tar.gz`)
 *      using the pure-Node `tarGz.ts` extractor, OR offline copy from bundled `packages/coalesce/templates/starter/`.
 *   2. Interactive preset selection in human TTY mode (`COALESCE_FORCE_TTY=1` or `stdin.isTTY`),
 *      while skipping 100% of interactive prompts in coding-agent / `--json` mode.
 *   3. Tailoring `package.json` (`coalesce.preset`, `targets`, scripts) for `web`, `mobile`, `desktop`, or `fullstack`.
 *   4. Generating `.env` from `.env.example` with a fresh cryptographic `APP_KEY=base64:<32 random bytes>`.
 *   5. Ensuring `AGENTS.md`, `CLAUDE.md`, and all 9 `.agents/skills/*` (with `docs-path.mjs`) are present,
 *      aligning generated source modules with Wave C8–C11 `@openagentsinc/coalesce` APIs, linking/installing
 *      dependencies, and executing an initial `tsc --noEmit` + boot validation pass.
 */
import { execFileSync } from "node:child_process"
import * as crypto from "node:crypto"
import * as fs from "node:fs"
import { createRequire } from "node:module"
import * as path from "node:path"
import * as readline from "node:readline"
import { fileURLToPath } from "node:url"
import { decodeSingleAppKey } from "@openagentsinc/coalesce/server"
import type { CliSession } from "./agentMode.ts"
import { resolveCoalesceDocsDir } from "./docsCmd.ts"
import { loadCoalesceProjectApp } from "./runner.ts"
import { extractTarGzBuffer } from "./tarGz.ts"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

export const COALESCE_PRESETS = ["web", "mobile", "desktop", "fullstack"] as const
export type CoalescePreset = (typeof COALESCE_PRESETS)[number]

export const REQUIRED_STARTER_SKILLS = [
  "writing-coalesce-apps",
  "coalesce-ui-and-gpu",
  "coax-authority-and-shaders",
  "psionic-3tier-ml",
  "database-and-models",
  "validation-and-auth",
  "queues-and-workflows",
  "testing-coalesce-apps",
  "upgrading-coalesce"
] as const

export function isCoalescePreset(value: string): value is CoalescePreset {
  return (COALESCE_PRESETS as ReadonlyArray<string>).includes(value)
}

export function generateFreshAppKey(): string {
  return `base64:${crypto.randomBytes(32).toString("base64")}`
}

function resolveBundledStarterDir(): string {
  const candidates: Array<string> = []
  const cliPkgPath = path.resolve(__dirname, "../package.json")
  if (fs.existsSync(cliPkgPath)) {
    try {
      const req = createRequire(cliPkgPath)
      const coalescePkg = req.resolve("@openagentsinc/coalesce/package.json")
      candidates.push(path.join(path.dirname(coalescePkg), "templates", "starter"))
    } catch {
      // Fall through
    }
  }
  candidates.push(path.resolve(__dirname, "../../coalesce/templates/starter"))

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "package.json"))) {
      return dir
    }
  }
  throw new Error(
    `Could not locate bundled Coalesce starter template. Checked: ${candidates.join(", ")}`
  )
}

function copyDirectoryRecursive(srcDir: string, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true })
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".DS_Store") {
      continue
    }
    const srcPath = path.join(srcDir, entry.name)
    const destPath = path.join(destDir, entry.name)
    if (entry.isDirectory()) {
      copyDirectoryRecursive(srcPath, destPath)
    } else if (entry.isFile()) {
      const stat = fs.statSync(srcPath)
      fs.copyFileSync(srcPath, destPath)
      if ((stat.mode & 0o111) !== 0) {
        fs.chmodSync(destPath, 0o755)
      }
    }
  }
}

async function fetchStarterFromRepositorySource(
  source: string,
  preset: CoalescePreset,
  targetDir: string,
  session: CliSession
): Promise<{ readonly sourceKind: "http_tarball" | "local_tarball" | "local_dir"; readonly sourceUrl: string }> {
  const trimmed = source.trim()
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    const fetchBytes = async (url: string): Promise<Response> =>
      fetch(url, {
        redirect: "follow",
        signal: AbortSignal.timeout(15_000)
      })

    let activeUrl = trimmed
    let resp = await fetchBytes(activeUrl)
    if (resp.status === 404) {
      const parsed = new URL(activeUrl)
      if (parsed.pathname === "/" || parsed.pathname === "") {
        const fallbackUrl = `${activeUrl.replace(/\/+$/, "")}/starter.tar.gz`
        const retryResp = await fetchBytes(fallbackUrl)
        if (retryResp.ok) {
          activeUrl = fallbackUrl
          resp = retryResp
        }
      }
    }

    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} fetching starter repository from ${activeUrl}`)
    }

    const rawBytes = new Uint8Array(await resp.arrayBuffer())
    if (rawBytes.byteLength >= 2 && rawBytes[0] === 0x1f && rawBytes[1] === 0x8b) {
      session.log(`Extracting starter .tar.gz from ${activeUrl}`)
      extractTarGzBuffer(rawBytes, targetDir)
      return { sourceKind: "http_tarball", sourceUrl: activeUrl }
    }

    const text = new TextDecoder().decode(rawBytes).trim()
    if (text.startsWith("{")) {
      const indexJson = JSON.parse(text) as Record<string, unknown>
      const candidateUrl =
        (typeof indexJson[preset] === "string" ? (indexJson[preset] as string) : undefined) ??
        (typeof indexJson["starter"] === "string" ? (indexJson["starter"] as string) : undefined) ??
        (typeof indexJson["tarball"] === "string" ? (indexJson["tarball"] as string) : undefined) ??
        (typeof indexJson["url"] === "string" ? (indexJson["url"] as string) : undefined)
      if (!candidateUrl) {
        throw new Error(`Repository JSON index at ${activeUrl} did not include a tarball URL.`)
      }
      const resolvedTarUrl = new URL(candidateUrl, activeUrl).toString()
      const tarResp = await fetchBytes(resolvedTarUrl)
      if (!tarResp.ok) {
        throw new Error(`HTTP ${tarResp.status} fetching starter tarball ${resolvedTarUrl}`)
      }
      const tarBytes = new Uint8Array(await tarResp.arrayBuffer())
      extractTarGzBuffer(tarBytes, targetDir)
      return { sourceKind: "http_tarball", sourceUrl: resolvedTarUrl }
    }

    throw new Error(`Unsupported starter payload from ${activeUrl} (expected .tar.gz archive).`)
  }

  const resolvedLocal = path.resolve(trimmed)
  if (!fs.existsSync(resolvedLocal)) {
    throw new Error(`Starter repository path does not exist: ${resolvedLocal}`)
  }
  const stat = fs.statSync(resolvedLocal)
  if (stat.isFile()) {
    const bytes = fs.readFileSync(resolvedLocal)
    extractTarGzBuffer(bytes, targetDir)
    return { sourceKind: "local_tarball", sourceUrl: resolvedLocal }
  }
  copyDirectoryRecursive(resolvedLocal, targetDir)
  return { sourceKind: "local_dir", sourceUrl: resolvedLocal }
}

async function promptPresetInteractively(
  session: CliSession,
  stdin: NodeJS.ReadableStream = process.stdin
): Promise<CoalescePreset> {
  session.stdout.write("Preset (fullstack, web, mobile, desktop) [fullstack]: ")
  return new Promise<CoalescePreset>((resolve) => {
    let settled = false
    const finish = (choice: CoalescePreset) => {
      if (settled) return
      settled = true
      clearTimeout(guardTimer)
      try {
        rl.close()
      } catch {
        // Ignore close errors
      }
      resolve(choice)
    }

    const rl = readline.createInterface({
      input: stdin,
      terminal: false
    })

    const guardTimer = setTimeout(() => {
      finish("fullstack")
    }, 5_000)
    guardTimer.unref?.()

    rl.once("line", (line) => {
      const cleaned = line.trim().toLowerCase()
      if (cleaned.length === 0) {
        finish("fullstack")
      } else if (isCoalescePreset(cleaned)) {
        finish(cleaned)
      } else {
        finish("fullstack")
      }
    })
    rl.once("close", () => finish("fullstack"))
    rl.once("error", () => finish("fullstack"))
  })
}

function toPackageSlug(rawName: string): string {
  const base = path.basename(rawName.trim())
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return slug.length > 0 ? slug : "coalesce-app"
}

function toDisplayAppName(slug: string): string {
  return slug
    .split(/[-_.]+/)
    .filter((s) => s.length > 0)
    .map((s) => s[0]!.toUpperCase() + s.slice(1))
    .join(" ")
}

function presetTargets(preset: CoalescePreset): ReadonlyArray<string> {
  switch (preset) {
    case "web":
      return ["web"]
    case "mobile":
      return ["ios", "android"]
    case "desktop":
      return ["desktop"]
    case "fullstack":
      return ["web", "ios", "android", "desktop"]
  }
}

function presetCapabilities(preset: CoalescePreset): ReadonlyArray<string> {
  switch (preset) {
    case "web":
      return ["transport.request", "zealot.probe"]
    case "mobile":
      return ["transport.request", "zealot.probe", "device.haptic", "ota.getStatus", "gpu.surface.set"]
    case "desktop":
      return ["transport.request", "zealot.probe", "gpu.surface.set", "ota.getStatus"]
    case "fullstack":
      return ["transport.request", "zealot.probe", "gpu.surface.set", "ota.getStatus"]
  }
}

function writeAlignedStarterSources(params: {
  readonly targetDir: string
  readonly appDisplayName: string
  readonly preset: CoalescePreset
}): void {
  const { targetDir, appDisplayName, preset } = params
  const writeRel = (relPath: string, content: string): void => {
    const abs = path.join(targetDir, relPath)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content, "utf8")
  }

  writeRel(
    "tsconfig.json",
    `${JSON.stringify(
      {
        compilerOptions: {
          target: "ES2023",
          module: "ESNext",
          moduleResolution: "Bundler",
          lib: ["ES2023", "DOM", "DOM.Iterable"],
          strict: true,
          exactOptionalPropertyTypes: true,
          noEmit: true,
          skipLibCheck: true,
          isolatedModules: true,
          verbatimModuleSyntax: true,
          allowImportingTsExtensions: true,
          resolveJsonModule: true,
          types: ["node"]
        },
        include: [
          "bootstrap/**/*.ts",
          "src/**/*.ts",
          "database/**/*.ts",
          "tests/**/*.ts",
          "vite.config.ts"
        ]
      },
      null,
      2
    )}\n`
  )

  writeRel(
    "vitest.config.ts",
    `import { defineConfig } from "vitest/config"\n\nexport default defineConfig({\n  test: {\n    include: ["tests/**/*.test.ts"],\n    exclude: ["node_modules/**", "dist/**"]\n  }\n})\n`
  )

  const capsLiteral = JSON.stringify(presetCapabilities(preset))

  writeRel(
    "bootstrap/app.ts",
    `import { OPENAGENTS_CLOUD_API_V1_BASE } from "@openagentsinc/coalesce"
import { CoalesceApp } from "@openagentsinc/coalesce/server"
import { createChirpsTable } from "../database/migrations/0001_create_chirps_table.ts"
import { NotifyFollowers } from "../src/jobs/NotifyFollowers.ts"
import { registerApiRoutes } from "../src/routes/api.ts"
import { registerChannels } from "../src/routes/channels.ts"
import { registerWebRoutes } from "../src/routes/web.ts"
import { HomePage } from "../src/surfaces/HomePage.ts"
import { OnboardWorkspace } from "../src/workflows/OnboardWorkspace.ts"

export const app = CoalesceApp.define({
  name: process.env["APP_NAME"] ?? ${JSON.stringify(appDisplayName)},
  env: process.env,
  routes: (router) => {
    router.health("/up")
    registerWebRoutes(router)
    registerApiRoutes(router)
  },
  channels: registerChannels,
  middleware: {
    global: ["telemetry", "trustProxies", "trustHosts", "trimStrings"],
    web: ["encryptedCookies", "session", "csrf"],
    api: ["throttle:api"],
    realtime: ["throttle:realtime"]
  },
  db: {
    connection: "sqlite",
    database: process.env["DB_DATABASE"] ?? "database/database.sqlite"
  },
  migrations: [createChirpsTable],
  jobs: [NotifyFollowers],
  workflows: [OnboardWorkspace],
  surfaces: [HomePage],
  grants: [
    {
      via: ["bootstrap/app.ts", "SupportTriageAgent"],
      capabilities: ${capsLiteral}
    }
  ],
  psionic: {
    cloudBaseUrl: process.env["OPENAGENTS_API_BASE"] ?? OPENAGENTS_CLOUD_API_V1_BASE,
    getCloudBearerToken: () => process.env["OPENAGENTS_API_KEY"] ?? null
  },
  themes: {
    defaultTheme: "psionic",
    allowed: ["psionic", "darklit", "arcade"]
  },
  shutdownTimeoutMs: Number(process.env["SERVER_SHUTDOWN_TIMEOUT"] ?? "20000")
})

export default app
`
  )

  writeRel(
    "database/migrations/0001_create_chirps_table.ts",
    `import { Migration } from "@openagentsinc/coalesce/server"

/**
 * Forward-only Coalesce migration (\`coalesce migrate\` + \`schema:dump\` + \`coax compat\`).
 */
export const createChirpsTable = Migration.define({
  id: "0001_create_chirps_table",
  up: (schema) =>
    schema.createTable("chirps", (t) => {
      t.string("id", 64).primary()
      t.string("author_id", 64).notNull()
      t.string("author_handle", 64).notNull()
      t.string("body", 280).notNull()
      t.timestampsUtc()
      t.compositeIndex("idx_chirps_created_cursor", [
        { column: "created_at", direction: "desc" },
        { column: "id", direction: "desc" }
      ])
    })
})
`
  )

  writeRel(
    "database/schema/schema.sql",
    `-- Coalesce forward-only schema dump (\`coalesce schema:dump\`)

CREATE TABLE IF NOT EXISTS "_coalesce_migrations" (
  "id" VARCHAR(191) PRIMARY KEY,
  "batch" INTEGER NOT NULL,
  "checksum" VARCHAR(64) NOT NULL,
  "applied_at" VARCHAR(64) NOT NULL
);

CREATE TABLE IF NOT EXISTS "chirps" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "author_id" TEXT NOT NULL,
  "author_handle" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS "idx_chirps_created_cursor"
  ON "chirps" ("created_at" DESC, "id" DESC);
`
  )

  writeRel(
    "src/models/Chirp.ts",
    `import { type DefinedModel, Model, Policy } from "@openagentsinc/coalesce/server"
import { Effect, Schema } from "effect"

export const ChirpSchema = Schema.Struct({
  id: Schema.String,
  authorId: Schema.String,
  authorHandle: Schema.String,
  body: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(280))),
  createdAt: Schema.String,
  updatedAt: Schema.String
})

export type ChirpRecord = Schema.Schema.Type<typeof ChirpSchema>

export const Chirp: DefinedModel<ChirpRecord> = Model.define("Chirp", {
  table: "chirps",
  schema: ChirpSchema
})

export const ChirpPolicy = Policy.define<
  { readonly id: string } | null | undefined,
  ChirpRecord
>("Chirp", {
  view: () => Effect.succeed(true),
  create: (actor) => Effect.succeed(actor !== null && actor !== undefined),
  update: (actor, chirp) => Effect.succeed(actor?.id === chirp.authorId),
  delete: (actor, chirp) => Effect.succeed(actor?.id === chirp.authorId)
})
`
  )

  writeRel(
    "database/factories/ChirpFactory.ts",
    `import { Factory } from "@openagentsinc/coalesce/server"
import { Chirp } from "../../src/models/Chirp.ts"

export const ChirpFactory = Factory.define(Chirp, ({ faker }) => ({
  id: \`chp_\${faker.uuid()}\`,
  authorId: \`usr_\${faker.uuid()}\`,
  authorHandle: \`@\${faker.handle()}\`,
  body: faker.sentence(10)
}))
`
  )

  writeRel(
    "database/seeders/DatabaseSeeder.ts",
    `import { Effect } from "effect"
import { ChirpFactory } from "../factories/ChirpFactory.ts"

export const DatabaseSeeder = {
  name: "DatabaseSeeder",
  run: () =>
    Effect.gen(function* () {
      return yield* ChirpFactory.createMany(3, {
        authorId: "usr_demo",
        authorHandle: "@coalesce"
      })
    })
} as const
`
  )

  writeRel(
    "src/services/index.ts",
    `import { Telemetry } from "@openagentsinc/coalesce/server"
import { Context, Effect, Layer } from "effect"

export interface ChirpFeedTelemetryShape {
  readonly recordPublished: (chirpId: string) => Effect.Effect<void>
}

export class ChirpFeedTelemetry extends Context.Service<
  ChirpFeedTelemetry,
  ChirpFeedTelemetryShape
>()("app/services/ChirpFeedTelemetry") {}

export const ChirpFeedTelemetryLive = Layer.effect(
  ChirpFeedTelemetry,
  Effect.gen(function* () {
    const telemetry = yield* Telemetry

    return ChirpFeedTelemetry.of({
      recordPublished: Effect.fn("ChirpFeedTelemetry.recordPublished")(function* (chirpId) {
        yield* telemetry.emit({
          event: "chirp.published",
          action: "chirpsHandler.store",
          id: chirpId
        })
      })
    })
  })
)
`
  )

  writeRel(
    "src/jobs/NotifyFollowers.ts",
    `import { Job } from "@openagentsinc/coalesce/server"
import { Effect, Schema } from "effect"

export const NotifyFollowersPayload = Schema.Struct({
  chirpId: Schema.String,
  authorId: Schema.String
})
export type NotifyFollowersPayload = Schema.Schema.Type<typeof NotifyFollowersPayload>

export const NotifyFollowers = Job.define({
  name: "chirps.notify-followers",
  queue: "default",
  schema: NotifyFollowersPayload,
  tries: 3,
  backoff: ["5 seconds", "30 seconds", "120 seconds"],
  uniqueFor: "60 seconds",
  uniqueKey: (payload) => \`notify:\${payload.chirpId}\`,
  handle: Effect.fn("NotifyFollowers.handle")(function* (_payload: NotifyFollowersPayload) {
    yield* Effect.void
  })
})
`
  )

  writeRel(
    "src/actions/CreateChirp.ts",
    `import { Db, type DbError, type ModelError, Queue, type QueueError } from "@openagentsinc/coalesce/server"
import { Context, Effect, Layer, Schema } from "effect"
import { NotifyFollowers } from "../jobs/NotifyFollowers.ts"
import { Chirp, type ChirpRecord } from "../models/Chirp.ts"
import { ChirpFeedTelemetry } from "../services/index.ts"

export const CreateChirpInput = Schema.Struct({
  body: Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(280)))
})
export type CreateChirpInput = Schema.Schema.Type<typeof CreateChirpInput>

export interface CreateChirpParams {
  readonly authorId: string
  readonly authorHandle: string
  readonly body: string
}

export interface CreateChirpShape {
  readonly execute: (
    params: CreateChirpParams
  ) => Effect.Effect<ChirpRecord, DbError | ModelError | QueueError, Db>
}

export class CreateChirp extends Context.Service<CreateChirp, CreateChirpShape>()(
  "app/actions/CreateChirp"
) {}

export const CreateChirpLive = Layer.effect(
  CreateChirp,
  Effect.gen(function* () {
    const telemetry = yield* ChirpFeedTelemetry
    const queue = yield* Queue

    return CreateChirp.of({
      execute: Effect.fn("CreateChirp.execute")(function* (params) {
        const now = new Date().toISOString()
        const created = yield* Chirp.create({
          id: \`chp_\${crypto.randomUUID()}\`,
          authorId: params.authorId,
          authorHandle: params.authorHandle,
          body: params.body,
          createdAt: now,
          updatedAt: now
        })

        yield* queue.dispatch(NotifyFollowers, {
          chirpId: created.id,
          authorId: created.authorId
        })
        yield* telemetry.recordPublished(created.id)
        return created
      })
    })
  })
)
`
  )

  writeRel(
    "src/surfaces/HomePage.ts",
    `import { CoalescePage } from "@openagentsinc/coalesce/server"
import { Button, InlinePair, RingGlyph, Row, RowList } from "@openagentsinc/ui/primitives"
import { Schema } from "effect"
import type { Html } from "effect/ui/html"
import { ChirpSchema } from "../models/Chirp.ts"

export const HomePageProps = Schema.Struct({
  chirps: Schema.Array(ChirpSchema),
  nextCursor: Schema.NullOr(Schema.String)
})
export type HomePageProps = Schema.Schema.Type<typeof HomePageProps>

export type HomePageMsg =
  | { readonly _tag: "DraftChanged"; readonly body: string }
  | { readonly _tag: "Submitted" }

export const HomePage = CoalescePage.define({
  component: "HomePage",
  theme: "psionic",
  propsSchema: HomePageProps,
  render: <Msg extends HomePageMsg>(h: Html.H<Msg>, props: HomePageProps) =>
    h.main
      .class("oa-page mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10")
      .attrs({ "data-color-theme": "psionic" })
      .children(
        h.header.class("flex items-center justify-between").children(
          h.div.class("flex items-center gap-2").children(
            RingGlyph(h, { state: "active" }),
            h.h1.class("text-xl font-medium").children("Chirps")
          ),
          h.a.class("oa-link text-sm").attrs({ href: "/login" }).children("Log in")
        ),
        h.form
          .class("flex items-center gap-3")
          .attrs({ method: "post", action: "/chirps", "data-precognitive": "true" })
          .children(
            h.input.class("oa-input flex-1").attrs({
              type: "text",
              name: "body",
              placeholder: "Share an update",
              maxlength: "280",
              required: "true"
            }),
            Button(h, {
              type: "submit",
              loading: false,
              variant: "solid",
              color: "primary",
              children: "Post chirp"
            })
          ),
        RowList(h, {
          label: "Recent chirps",
          testId: "chirps-feed",
          children: props.chirps.map((chirp) =>
            Row(h, {
              key: chirp.id,
              title: chirp.body,
              subtitle: chirp.authorHandle,
              ring: { state: "active" },
              href: \`/chirps/\${chirp.id}\`
            })
          )
        }),
        InlinePair(h, {
          primary: "Preset",
          muted: ${JSON.stringify(preset)}
        })
      )
})
`
  )

  writeRel(
    "src/handlers/chirps.ts",
    `import {
  Policy,
  type RequestContext,
  type ResourceHandler,
  Response,
  type RouteHandler,
  validateInput
} from "@openagentsinc/coalesce/server"
import { Effect } from "effect"
import { CreateChirp, CreateChirpInput } from "../actions/CreateChirp.ts"
import { Chirp, ChirpPolicy } from "../models/Chirp.ts"
import { HomePage } from "../surfaces/HomePage.ts"

export const chirpsHandler: Record<
  "index" | "store" | "show" | "destroy",
  RouteHandler<unknown, unknown>
> &
  ResourceHandler<unknown, unknown> = {
  index: Effect.fn("chirpsHandler.index")(function* (ctx: RequestContext) {
    const page = yield* Chirp.query()
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .cursorPaginate({ limit: 25, cursor: ctx.query["cursor"] })

    if (ctx.wantsJson) {
      return Response.json({ data: page.data, nextCursor: page.meta.nextCursor })
    }

    return yield* HomePage.render(ctx, {
      chirps: page.data,
      nextCursor: page.meta.nextCursor
    })
  }),

  store: Effect.fn("chirpsHandler.store")(function* (ctx: RequestContext) {
    const input = yield* validateInput(CreateChirpInput, ctx.body)
    const createChirp = yield* CreateChirp
    const created = yield* createChirp.execute({
      authorId: ctx.user?.id ?? "usr_guest",
      authorHandle: ctx.user?.handle ?? "@guest",
      body: input.body
    })

    if (ctx.wantsJson) {
      return Response.json({ data: created }, { status: 201 })
    }

    return Response.redirect("/chirps")
  }),

  show: Effect.fn("chirpsHandler.show")(function* (ctx: RequestContext) {
    const chirp = yield* Chirp.findOrFail(ctx.params["chirp"] ?? "")
    yield* Policy.authorize(ctx.user, ChirpPolicy, "view", chirp)
    return Response.json({ data: chirp })
  }),

  destroy: Effect.fn("chirpsHandler.destroy")(function* (ctx: RequestContext) {
    const chirp = yield* Chirp.findOrFail(ctx.params["chirp"] ?? "")
    yield* Policy.authorize(ctx.user, ChirpPolicy, "delete", chirp)
    yield* Chirp.destroy(chirp.id)

    if (ctx.wantsJson) {
      return Response.noContent()
    }

    return Response.back("/chirps")
  })
}
`
  )

  writeRel(
    "src/routes/web.ts",
    `import { type CoalesceRouter, precognitive } from "@openagentsinc/coalesce/server"
import { CreateChirpInput } from "../actions/CreateChirp.ts"
import { chirpsHandler } from "../handlers/chirps.ts"

export function registerWebRoutes(router: CoalesceRouter): void {
  router.group({ middleware: ["web"] }, (web) => {
    web.get("/", chirpsHandler.index)
    web.resource("/chirps", chirpsHandler, {
      only: ["index", "store", "show", "destroy"],
      middleware: {
        store: [precognitive(CreateChirpInput)]
      }
    })
  })
}
`
  )

  writeRel(
    "src/routes/api.ts",
    `import { type CoalesceRouter, Guard, precognitive } from "@openagentsinc/coalesce/server"
import { CreateChirpInput } from "../actions/CreateChirp.ts"
import { chirpsHandler } from "../handlers/chirps.ts"

export function registerApiRoutes(router: CoalesceRouter): void {
  router.prefix("/api/v1", (v1) => {
    v1.group({ middleware: ["api", Guard.optional("pat")] }, (api) => {
      api.resource("/chirps", chirpsHandler, {
        only: ["index", "store", "show", "destroy"],
        middleware: {
          store: [precognitive(CreateChirpInput)]
        }
      })
    })
  })
}
`
  )

  writeRel(
    "src/routes/channels.ts",
    `import type { CoalesceAppChannelSurface } from "@openagentsinc/coalesce/server"
import { Effect } from "effect"

export function registerChannels(channels: CoalesceAppChannelSurface): void {
  channels.public("chirps.public")

  channels.private("workspaces.{workspaceId}", (ctx, params) =>
    Effect.succeed(
      ctx.user !== null && ctx.user.workspaceIds.includes(params["workspaceId"] ?? "")
    )
  )

  channels.presence("chirps.room.{roomId}", (ctx) =>
    Effect.succeed(
      ctx.user !== null
        ? { id: ctx.user.id, handle: ctx.user.handle ?? "@member" }
        : null
    )
  )
}
`
  )

  writeRel(
    "src/workflows/OnboardWorkspace.ts",
    `import { Workflow } from "@openagentsinc/coalesce/server"
import { Effect, Schema } from "effect"

export const OnboardWorkspaceInput = Schema.Struct({
  workspaceId: Schema.String,
  ownerEmail: Schema.String,
  planUsdCents: Schema.Number
})
export type OnboardWorkspaceInput = Schema.Schema.Type<typeof OnboardWorkspaceInput>

export const OnboardWorkspaceOutput = Schema.Struct({
  workspaceId: Schema.String,
  approvedBy: Schema.String,
  completedAt: Schema.String
})
export type OnboardWorkspaceOutput = Schema.Schema.Type<typeof OnboardWorkspaceOutput>

export const ApprovalDecision = Schema.Struct({
  approved: Schema.Boolean,
  reviewerId: Schema.String
})

export const OnboardWorkspace = Workflow.define({
  name: "workspaces.onboard",
  input: OnboardWorkspaceInput,
  output: OnboardWorkspaceOutput,
  run: (run, input) =>
    Effect.gen(function* () {
      yield* run.step("record-welcome", () =>
        Effect.succeed({
          workspaceId: input.workspaceId,
          ownerEmail: input.ownerEmail
        })
      )

      yield* run.sleep("three-day-trial", "3 days")

      const decision = yield* run.waitForToken("billing-review", ApprovalDecision)

      const completedAt = yield* run.step("finalize-onboarding", () =>
        Effect.succeed("2026-12-28T00:00:00.000Z")
      )

      return {
        workspaceId: input.workspaceId,
        approvedBy: decision.approved ? decision.reviewerId : "auto-starter-tier",
        completedAt
      }
    })
})
`
  )

  writeRel(
    "src/agents/SupportTriageAgent.ts",
    `import { Agent, Tool } from "@openagentsinc/coalesce/ai"
import { Policy } from "@openagentsinc/coalesce/server"
import { Effect, Schema } from "effect"

export const EscalateTicketInput = Schema.Struct({
  ticketId: Schema.String,
  severity: Schema.Literals(["low", "normal", "high"]),
  summary: Schema.String
})
export type EscalateTicketInput = Schema.Schema.Type<typeof EscalateTicketInput>

export const EscalateTicketTool = Tool.make({
  name: "escalate_ticket",
  description: "Escalate a billing or security support ticket to an on-call operator.",
  input: EscalateTicketInput,
  needsApproval: true,
  authorize: (_input, ctx) =>
    Policy.authorize(ctx.actor ?? { id: "usr_operator" }, "escalate", "SupportTicket"),
  execute: Effect.fn("EscalateTicketTool.execute")(function* (input: EscalateTicketInput) {
    return yield* Effect.succeed({
      escalated: true,
      ticketId: input.ticketId,
      severity: input.severity,
      scrubbedSummary: input.summary.replace(/sk-[A-Za-z0-9_-]+/g, "[REDACTED]")
    })
  })
})

export const SupportTriageAgent = Agent.define({
  name: "support-triage",
  model: "google/gemini-3.8-flash",
  tier: "OpenAgentsCloud",
  instructions:
    "Classify incoming workspace support requests and request operator confirmation before escalating high-severity issues.",
  tools: [EscalateTicketTool],
  timeoutMs: 45_000,
  maxSteps: 6
})
`
  )

  writeRel(
    "tests/chirps.test.ts",
    `import { Workflow } from "@openagentsinc/coalesce/server"
import {
  AiTestLayer,
  CoalesceTearTestLayer,
  DbTestLayer,
  MailTestLayer,
  QueueTest,
  QueueTestLayer,
  SimClock,
  SimClockLayer,
  WorkflowTestLayer
} from "@openagentsinc/coalesce/testing"
import { Context, Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import { app } from "../bootstrap/app.ts"
import { createChirpsTable } from "../database/migrations/0001_create_chirps_table.ts"
import { CreateChirpLive } from "../src/actions/CreateChirp.ts"
import { NotifyFollowers } from "../src/jobs/NotifyFollowers.ts"
import { ChirpFeedTelemetryLive } from "../src/services/index.ts"
import { OnboardWorkspace } from "../src/workflows/OnboardWorkspace.ts"

function makeStarterTestLayer() {
  const simLayer = SimClockLayer("2026-12-25T00:00:00.000Z")
  const dbLayer = DbTestLayer({
    url: "sqlite::memory:",
    migrations: [createChirpsTable]
  }).pipe(Layer.provide(simLayer))
  const queueLayer = QueueTestLayer.pipe(Layer.provide(dbLayer))
  const workflowLayer = WorkflowTestLayer.pipe(Layer.provide(Layer.mergeAll(dbLayer, simLayer)))
  const baseLayer = Layer.mergeAll(
    app.serviceLayer,
    CoalesceTearTestLayer(),
    simLayer,
    dbLayer,
    queueLayer,
    workflowLayer,
    MailTestLayer,
    AiTestLayer()
  )
  const telemetryLayer = ChirpFeedTelemetryLive.pipe(Layer.provide(baseLayer))
  const actionLayer = CreateChirpLive.pipe(
    Layer.provide(Layer.mergeAll(baseLayer, telemetryLayer))
  )
  return Layer.mergeAll(baseLayer, telemetryLayer, actionLayer)
}

describe("Chirps resource, Precognition, and 5-table durable workflows", () => {
  it("validates Precognition dry-run requests with 204 and zero side effects", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const ctx = yield* Layer.build(makeStarterTestLayer())
        const testApp = app.withLayer(Layer.succeedContext(ctx))
        const queueTest = Context.get(ctx, QueueTest)

        const invalid = yield* testApp.handleEffect(
          new Request("http://localhost:3000/api/v1/chirps", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Precognition: "true",
              "Precognition-Validate-Only": "body"
            },
            body: JSON.stringify({ body: "" })
          })
        )
        expect(invalid.status).toBe(422)

        const valid = yield* testApp.handleEffect(
          new Request("http://localhost:3000/api/v1/chirps", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Precognition: "true",
              "Precognition-Validate-Only": "body"
            },
            body: JSON.stringify({ body: "Deterministic Effect 4.2.0 full-stack." })
          })
        )
        expect(valid.status).toBe(204)
        expect(valid.headers.get("Precognition-Success")).toBe("true")
        yield* queueTest.assertNothingDispatched()
      })
    ).pipe(Effect.runPromise))

  it("stores a chirp, renders Psionic SSR, and dispatches NotifyFollowers", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const ctx = yield* Layer.build(makeStarterTestLayer())
        const testApp = app.withLayer(Layer.succeedContext(ctx))
        const queueTest = Context.get(ctx, QueueTest)

        const created = yield* testApp.handleEffect(
          new Request("http://localhost:3000/api/v1/chirps", {
            method: "POST",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json"
            },
            body: JSON.stringify({ body: "Zero React bytes on wire." })
          })
        )
        expect(created.status).toBe(201)
        yield* queueTest.assertDispatched(NotifyFollowers)

        const page = yield* testApp.handleEffect(new Request("http://localhost:3000/"))
        expect(page.status).toBe(200)
        const html = yield* Effect.promise(() => page.text())
        expect(html).toContain('data-color-theme="psionic"')
        expect(html).toContain("__COALESCE_PAGE__")
      })
    ).pipe(Effect.runPromise))

  it("replays OnboardWorkspace across a 3-day SimClock sleep and typed resume token", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const wf = yield* Workflow
        const started = yield* wf.start(OnboardWorkspace, {
          workspaceId: "ws_demo",
          ownerEmail: "ops@example.com",
          planUsdCents: 1_000
        })

        const step1 = yield* wf.advanceRun(started.runId)
        expect(step1.status).toBe("waiting_sleep")
        expect(wf.activeWorkerCount()).toBe(0)

        yield* SimClock.travel("3 days")
        const step2 = yield* wf.advanceRun(started.runId)
        expect(step2.status).toBe("waiting_token")

        const tokens = yield* wf.listPendingTokens(started.runId)
        expect(tokens).toHaveLength(1)
        yield* wf.resumeWithToken(tokens[0]!.tokenId, {
          approved: true,
          reviewerId: "usr_reviewer"
        })

        const step3 = yield* wf.advanceRun(started.runId)
        expect(step3.status).toBe("completed")

        const snap = yield* wf.getRun<{
          readonly workspaceId: string
          readonly approvedBy: string
          readonly completedAt: string
        }>(started.runId)
        expect(snap.output?.workspaceId).toBe("ws_demo")
        expect(snap.output?.approvedBy).toBe("usr_reviewer")
      }).pipe(Effect.provide(makeStarterTestLayer()))
    ).pipe(Effect.runPromise))
})
`
  )
}

function tailorPackageJson(params: {
  readonly targetDir: string
  readonly slug: string
  readonly preset: CoalescePreset
}): void {
  const pkgPath = path.join(params.targetDir, "package.json")
  const raw = fs.existsSync(pkgPath)
    ? (JSON.parse(fs.readFileSync(pkgPath, "utf8")) as Record<string, unknown>)
    : {}
  const existingScripts =
    typeof raw["scripts"] === "object" && raw["scripts"] !== null
      ? (raw["scripts"] as Record<string, string>)
      : {}

  const tailoredScripts: Record<string, string> = {
    ...existingScripts,
    dev: existingScripts["dev"] ?? "coalesce dev",
    build: existingScripts["build"] ?? "coalesce build",
    check: "tsc --noEmit -p tsconfig.json",
    test: "vitest run --config vitest.config.ts --maxWorkers=4",
    migrate: "coalesce migrate",
    "bridge:check": "coalesce bridge:check",
    "docs:path": "node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs"
  }
  if (params.preset !== "web") {
    tailoredScripts["ota:sign"] = "coalesce ota:sign"
  }

  const nextPkg = {
    ...raw,
    name: params.slug,
    version: typeof raw["version"] === "string" ? raw["version"] : "0.1.0",
    private: true,
    type: "module",
    description: `Coalesce ${params.preset} application powered by Effect 4.2.0, @openagentsinc/coalesce, and @openagentsinc/ui.`,
    coalesce: {
      preset: params.preset,
      targets: presetTargets(params.preset),
      bridge: params.preset !== "web"
    },
    scripts: tailoredScripts
  }

  fs.writeFileSync(pkgPath, `${JSON.stringify(nextPkg, null, 2)}\n`, "utf8")
}

function generateDotEnvFromExample(params: {
  readonly targetDir: string
  readonly appDisplayName: string
}): string {
  const examplePath = path.join(params.targetDir, ".env.example")
  const dotEnvPath = path.join(params.targetDir, ".env")
  const appKey = generateFreshAppKey()
  if (decodeSingleAppKey(appKey) === null) {
    throw new Error("Generated APP_KEY failed 32-byte key verification.")
  }

  const template = fs.existsSync(examplePath)
    ? fs.readFileSync(examplePath, "utf8")
    : `APP_NAME="Coalesce Starter"\nAPP_ENV=local\nAPP_KEY=\nAPP_URL=http://localhost:3000\nDB_CONNECTION=sqlite\nDB_DATABASE=database/database.sqlite\nQUEUE_CONNECTION=database\nOPENAGENTS_API_BASE=https://openagents.com/api/v1\nOPENAGENTS_API_KEY=\nCOALESCE_THEME=psionic\n`

  let updated = template
    .replace(/^APP_NAME=.*$/m, `APP_NAME=${JSON.stringify(params.appDisplayName)}`)
    .replace(/^APP_KEY=.*$/m, `APP_KEY=${appKey}`)

  if (!/^APP_KEY=/m.test(updated)) {
    updated = `APP_KEY=${appKey}\n${updated}`
  }

  fs.writeFileSync(dotEnvPath, updated.endsWith("\n") ? updated : `${updated}\n`, "utf8")
  return appKey
}

function ensureSkillsAndDocsAssets(targetDir: string, bundledStarterDir: string): number {
  for (const docFile of ["AGENTS.md", "CLAUDE.md", ".env.example"]) {
    const dest = path.join(targetDir, docFile)
    const src = path.join(bundledStarterDir, docFile)
    if (!fs.existsSync(dest) && fs.existsSync(src)) {
      fs.copyFileSync(src, dest)
    }
  }

  const skillsRoot = path.join(targetDir, ".agents", "skills")
  const bundledSkillsRoot = path.join(bundledStarterDir, ".agents", "skills")
  fs.mkdirSync(skillsRoot, { recursive: true })

  for (const skillName of REQUIRED_STARTER_SKILLS) {
    const destSkillDir = path.join(skillsRoot, skillName)
    const srcSkillDir = path.join(bundledSkillsRoot, skillName)
    if (!fs.existsSync(path.join(destSkillDir, "SKILL.md")) && fs.existsSync(srcSkillDir)) {
      copyDirectoryRecursive(srcSkillDir, destSkillDir)
    }
  }

  const docsScript = path.join(
    skillsRoot,
    "writing-coalesce-apps",
    "scripts",
    "docs-path.mjs"
  )
  if (fs.existsSync(docsScript)) {
    fs.chmodSync(docsScript, 0o755)
  }

  const presentSkills = fs
    .readdirSync(skillsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(skillsRoot, d.name, "SKILL.md")))
  return presentSkills.length
}

function findMonorepoWorkspaceRoot(): string | null {
  const candidate = path.resolve(__dirname, "../../..")
  if (
    fs.existsSync(path.join(candidate, "pnpm-workspace.yaml")) &&
    fs.existsSync(path.join(candidate, "packages", "coalesce", "package.json"))
  ) {
    return candidate
  }
  return null
}

function isBundledCoalesceUnpublishedPrivate(workspaceRoot: string): boolean {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, "packages", "coalesce", "package.json"), "utf8")
    ) as { readonly private?: unknown }
    return pkg.private === true
  } catch {
    return false
  }
}

function symlinkIfExists(targetPath: string, linkPath: string): boolean {
  if (!fs.existsSync(targetPath)) return false
  fs.mkdirSync(path.dirname(linkPath), { recursive: true })
  try {
    fs.rmSync(linkPath, { recursive: true, force: true })
  } catch {
    // Ignore
  }
  const realTarget = fs.realpathSync(targetPath)
  fs.symlinkSync(realTarget, linkPath, "dir")
  return true
}

function symlinkBinIfExists(binSource: string, binDest: string): void {
  if (!fs.existsSync(binSource)) return
  fs.mkdirSync(path.dirname(binDest), { recursive: true })
  try {
    fs.rmSync(binDest, { force: true })
  } catch {
    // Ignore
  }
  fs.symlinkSync(fs.realpathSync(binSource), binDest)
}

export function linkWorkspaceNodeModules(targetDir: string, workspaceRoot: string): void {
  const nm = path.join(targetDir, "node_modules")
  fs.mkdirSync(nm, { recursive: true })

  // First-party workspace packages
  symlinkIfExists(
    path.join(workspaceRoot, "packages", "coalesce"),
    path.join(nm, "@openagentsinc", "coalesce")
  )
  symlinkIfExists(
    path.join(workspaceRoot, "packages", "shared"),
    path.join(nm, "@openagentsinc", "shared")
  )
  symlinkIfExists(
    path.join(workspaceRoot, "packages", "ui"),
    path.join(nm, "@openagentsinc", "ui")
  )
  symlinkIfExists(
    path.join(workspaceRoot, "packages", "coalesce-cli"),
    path.join(nm, "@openagentsinc", "coalesce-cli")
  )

  // Third-party dependencies resolved from workspace package node_modules
  const depSearchBases = [
    path.join(workspaceRoot, "packages", "coalesce-cli", "node_modules"),
    path.join(workspaceRoot, "packages", "coalesce", "node_modules"),
    path.join(workspaceRoot, "packages", "ui", "node_modules"),
    path.join(workspaceRoot, "apps", "web", "node_modules"),
    path.join(workspaceRoot, "node_modules")
  ]

  const thirdPartyDeps = [
    "effect",
    "@effect/vitest",
    "@anomaly/tear",
    "@types/node",
    "typescript",
    "vitest",
    "vite",
    "vite-plus",
    "@tailwindcss/vite",
    "tailwindcss"
  ]

  for (const dep of thirdPartyDeps) {
    const dest = path.join(nm, ...dep.split("/"))
    for (const base of depSearchBases) {
      const candidate = path.join(base, ...dep.split("/"))
      if (symlinkIfExists(candidate, dest)) {
        break
      }
    }
  }

  for (const binName of ["tsc", "vitest", "vp"]) {
    for (const base of depSearchBases) {
      const binSrc = path.join(base, ".bin", binName)
      if (fs.existsSync(binSrc)) {
        symlinkBinIfExists(binSrc, path.join(nm, ".bin", binName))
        break
      }
    }
  }
  symlinkBinIfExists(
    path.resolve(__dirname, "../bin/coalesce.mjs"),
    path.join(nm, ".bin", "coalesce")
  )
}

export interface ParsedNewCommandArgs {
  readonly name: string | null
  readonly presetFromFlags: CoalescePreset | undefined
  readonly noInstall: boolean
  readonly force: boolean
}

export function parseNewCommandArgs(argv: ReadonlyArray<string>): ParsedNewCommandArgs {
  let name: string | null = null
  let presetFromFlags: CoalescePreset | undefined
  let noInstall = false
  let force = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === "--web") {
      presetFromFlags = "web"
    } else if (arg === "--mobile") {
      presetFromFlags = "mobile"
    } else if (arg === "--desktop") {
      presetFromFlags = "desktop"
    } else if (arg === "--fullstack") {
      presetFromFlags = "fullstack"
    } else if (arg === "--preset") {
      const val = (argv[++i] ?? "").trim().toLowerCase()
      if (!isCoalescePreset(val)) {
        throw new Error(
          `Invalid --preset "${val}". Expected one of: ${COALESCE_PRESETS.join(", ")}.`
        )
      }
      presetFromFlags = val
    } else if (arg === "--no-install") {
      noInstall = true
    } else if (arg === "--force") {
      force = true
    } else if (
      arg === "--json" ||
      arg === "--agent" ||
      arg === "--no-json" ||
      arg === "--human"
    ) {
      continue
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown coalesce new flag: ${arg}`)
    } else if (name === null) {
      name = arg
    } else {
      throw new Error(`Unexpected extra argument: ${arg}`)
    }
  }

  return { name, presetFromFlags, noInstall, force }
}

export async function runNewCommand(params: {
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly session: CliSession
  readonly stdin?: NodeJS.ReadableStream | undefined
}): Promise<number> {
  const { argv, cwd, env, session } = params
  try {
    const parsed = parseNewCommandArgs(argv)
    if (!parsed.name || parsed.name.trim().length === 0) {
      throw new Error("Missing project name. Usage: coalesce new <name> [--web|--mobile|--desktop|--fullstack]")
    }

    let preset: CoalescePreset
    if (parsed.presetFromFlags !== undefined) {
      preset = parsed.presetFromFlags
    } else if (!session.agentMode && session.interactiveTTY) {
      preset = await promptPresetInteractively(session, params.stdin)
    } else {
      preset = "fullstack"
    }

    const targetDir = path.resolve(cwd, parsed.name)
    if (fs.existsSync(targetDir)) {
      const entries = fs.readdirSync(targetDir)
      if (entries.length > 0 && !parsed.force) {
        throw new Error(`Target directory already exists and is not empty: ${targetDir}`)
      }
    }
    fs.mkdirSync(targetDir, { recursive: true })

    const bundledStarterDir = resolveBundledStarterDir()
    const rawRepos = env["COALESCE_CLI_REPOSITORIES"]?.trim() ?? ""
    let templateSource = bundledStarterDir
    let templateSourceKind: "bundled" | "http_tarball" | "local_tarball" | "local_dir" = "bundled"

    if (rawRepos.length > 0) {
      const repoCandidates = rawRepos
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
      let lastErr: unknown = null
      let fetched = false
      for (const candidate of repoCandidates) {
        try {
          const res = await fetchStarterFromRepositorySource(
            candidate,
            preset,
            targetDir,
            session
          )
          templateSource = res.sourceUrl
          templateSourceKind = res.sourceKind
          fetched = true
          break
        } catch (err) {
          lastErr = err
        }
      }
      if (!fetched) {
        throw lastErr instanceof Error
          ? lastErr
          : new Error(`Failed fetching starter template from COALESCE_CLI_REPOSITORIES="${rawRepos}"`)
      }
    } else {
      session.log(`Copying offline starter template from ${bundledStarterDir}`)
      copyDirectoryRecursive(bundledStarterDir, targetDir)
    }

    const slug = toPackageSlug(parsed.name)
    const appDisplayName = toDisplayAppName(slug)
    const skillsCount = ensureSkillsAndDocsAssets(targetDir, bundledStarterDir)
    writeAlignedStarterSources({
      targetDir,
      appDisplayName,
      preset
    })
    tailorPackageJson({
      targetDir,
      slug,
      preset
    })
    generateDotEnvFromExample({
      targetDir,
      appDisplayName
    })

    // Link or install dependencies unless `--no-install` was requested
    let installMode: "skipped" | "linked" | "pnpm" = "skipped"
    let typechecked = false
    const linkEnv = env["COALESCE_CLI_LINK_NODE_MODULES"]?.trim()
    const monorepoRoot = findMonorepoWorkspaceRoot()

    if (!parsed.noInstall) {
      if (linkEnv && linkEnv !== "0" && linkEnv !== "false") {
        const linkRoot =
          linkEnv === "1" || linkEnv === "true" || linkEnv === "auto"
            ? monorepoRoot
            : path.resolve(cwd, linkEnv)
        if (!linkRoot || !fs.existsSync(linkRoot)) {
          throw new Error(
            `COALESCE_CLI_LINK_NODE_MODULES="${linkEnv}" could not resolve a valid workspace root.`
          )
        }
        session.log(`Linking workspace node_modules from ${linkRoot}`)
        linkWorkspaceNodeModules(targetDir, linkRoot)
        installMode = "linked"
      } else if (
        monorepoRoot !== null &&
        isBundledCoalesceUnpublishedPrivate(monorepoRoot) &&
        env["COALESCE_CLI_FORCE_PNPM_INSTALL"] !== "1"
      ) {
        session.log(`Linking local monorepo node_modules from ${monorepoRoot}`)
        linkWorkspaceNodeModules(targetDir, monorepoRoot)
        installMode = "linked"
      } else {
        session.log("Installing dependencies with pnpm install --prefer-offline")
        const installOut = execFileSync("pnpm", ["install", "--prefer-offline"], {
          cwd: targetDir,
          encoding: "utf8",
          timeout: 120_000
        })
        if (installOut) session.logRaw(installOut)
        installMode = "pnpm"
      }

      // Run initial TypeScript strict check + boot validation pass
      const tscBin = path.join(targetDir, "node_modules", ".bin", "tsc")
      const resolvedTsc = fs.existsSync(tscBin)
        ? tscBin
        : path.resolve(__dirname, "../node_modules/.bin/tsc")
      if (fs.existsSync(resolvedTsc)) {
        session.log("Running initial TypeScript verification (tsc --noEmit)")
        try {
          const tscOut = execFileSync(
            resolvedTsc,
            ["--noEmit", "-p", path.join(targetDir, "tsconfig.json")],
            {
              cwd: targetDir,
              encoding: "utf8",
              timeout: 60_000
            }
          )
          if (tscOut) session.logRaw(tscOut)
        } catch (tscErr) {
          const execErr = tscErr as { readonly stdout?: string; readonly stderr?: string }
          if (execErr.stdout) session.logRaw(execErr.stdout)
          if (execErr.stderr) session.logRaw(execErr.stderr)
          throw new Error(
            `Initial TypeScript check failed:\n${(execErr.stdout ?? execErr.stderr ?? String(tscErr)).trim()}`
          )
        }
        typechecked = true
      }

      const loadedApp = await loadCoalesceProjectApp(targetDir, env)
      const bootIssues = loadedApp.validateBoot()
      if (bootIssues.length > 0) {
        throw new Error(
          `Scaffolded app failed boot validation: ${bootIssues.map((i) => `${i.path}: ${i.message}`).join("; ")}`
        )
      }
    }

    const { docsDir } = resolveCoalesceDocsDir({ cwd: targetDir, env })

    if (session.jsonOutput) {
      session.emitSuccess({
        name: slug,
        path: targetDir,
        preset,
        targets: presetTargets(preset),
        skillsCount,
        installMode,
        typechecked,
        sourceKind: templateSourceKind,
        source: templateSource,
        ...(docsDir ? { docsPath: docsDir } : {})
      })
    } else {
      session.printHuman(
        [
          `Created ${slug} (${preset}) at ${targetDir}`,
          `  Skills: ${skillsCount} bundled in .agents/skills/`,
          ...(docsDir ? [`  Docs:   ${docsDir}`] : []),
          `  Next:   cd ${parsed.name} && coalesce dev`
        ].join("\n")
      )
    }
    return 0
  } catch (err) {
    session.emitError(err, { path: path.resolve(cwd) })
    return 1
  }
}
