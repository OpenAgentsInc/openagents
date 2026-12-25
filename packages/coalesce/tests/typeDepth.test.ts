/**
 * Full-Stack Type Instantiation Ceiling & Dual-Compiler (`tsc` + `effect-tsgo tsrs`)
 * Verification Suite (`#15085`).
 *
 * Compiles and executes a representative full-stack handler combining:
 *   - `CoalesceApp.define`
 *   - `CoalescePage.define` (`effect/ui/html` SSR + `defer` + `lazy` + `shared`)
 *   - Isomorphic `Effect.Schema` `precognitive(schema)` validation
 *   - `Policy.define` & `Policy.authorize`
 *   - `Guard.orSession(Guard.or("pat", "oa3e"))`
 *   - `PsionicService`
 * under BOTH `tsc --extendedDiagnostics --noEmit` and `effect-tsgo tsrs --noEmit`,
 * asserting `0` compiler errors and `< 250_000` type instantiations.
 */
import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import { OPENAGENTS_CLOUD_API_V1_BASE, PsionicService } from "../src/index.js"
import {
  CoalesceApp,
  CoalescePage,
  Guard,
  Policy,
  precognitive,
  ResourceHandler,
  Response,
  validateInput
} from "../src/server/httpCoreIndex.js"

const CreateArticleInput = Schema.Struct({
  slug: Schema.String.check(
    Schema.isMinLength(3),
    Schema.isMaxLength(48)
  ),
  title: Schema.String.check(Schema.isMinLength(3), Schema.isMaxLength(140)),
  body: Schema.String.check(Schema.isMinLength(1)),
  tags: Schema.Array(Schema.String.check(Schema.isMinLength(2)))
})

const ArticleRowSchema = Schema.Struct({
  id: Schema.String,
  authorId: Schema.String,
  slug: Schema.String,
  title: Schema.String,
  scrubbedBody: Schema.String,
  creditCostFormatted: Schema.String
})
type ArticleRow = typeof ArticleRowSchema.Type

const ArticlesPageProps = Schema.Struct({
  articles: Schema.Array(ArticleRowSchema),
  balanceFormatted: Schema.String
})

const ArticlesIndexPage = CoalescePage.define({
  component: "articles/index",
  theme: "psionic",
  propsSchema: ArticlesPageProps,
  render: (h, props) =>
    h.main
      .class("oa-page")
      .attrs({ "data-color-theme": "psionic" })
      .children(
        h.h1.children("Published articles"),
        h.p.children(`Credits: ${props.balanceFormatted}`),
        h.ul.children(
          ...props.articles.map((art) =>
            h.li.attrs({ "data-article-id": art.id }).children(`${art.title} (${art.slug})`)
          )
        )
      )
})

interface ArticleActor {
  readonly id: string
  readonly role: "owner" | "editor" | "viewer"
}

const ArticlePolicy = Policy.define<ArticleActor, ArticleRow>("TypeDepthArticle", {
  viewAny: () => true,
  create: (actor) => actor.role === "owner" || actor.role === "editor",
  update: (actor, article) => actor.role === "owner" || actor.id === article.authorId
})

const sharedViewerProps = CoalescePage.shared(
  Schema.Struct({ viewerRole: Schema.String }),
  (ctx) => Effect.succeed({ viewerRole: ctx.user?.role ?? "guest" })
)

const articlesStore: Array<ArticleRow> = []

const articlesHandler = ResourceHandler.make({
  index: (ctx) =>
    Effect.gen(function* () {
      return yield* ctx.page(ArticlesIndexPage, {
        articles: articlesStore,
        balanceFormatted: "$10.00",
        ...CoalescePage.extra({
          stats: CoalescePage.defer(() => Effect.succeed({ totalCount: articlesStore.length }))
        })
      })
    }),
  store: (ctx) =>
    Effect.gen(function* () {
      const user = yield* ctx.auth.requireActor<ArticleActor>()
      yield* Policy.authorize(user, ArticlePolicy, "create")
      const input = yield* validateInput(CreateArticleInput, ctx.body)
      const psionic = yield* PsionicService
      const redacted = yield* psionic.redact(input.body)
      const created: ArticleRow = {
        id: `art_${articlesStore.length + 1}`,
        authorId: user.id,
        slug: input.slug,
        title: input.title,
        scrubbedBody: redacted.scrubbedText,
        creditCostFormatted: "$0.10"
      }
      articlesStore.push(created)
      return Response.json({ data: created }, { status: 201 })
    })
})

const fullStackRepresentativeApp = CoalesceApp.define({
  name: "type-depth-representative",
  themes: {
    defaultTheme: "psionic",
    allowed: ["psionic", "darklit", "arcade"]
  },
  psionic: {
    cloudBaseUrl: OPENAGENTS_CLOUD_API_V1_BASE
  },
  routes: (router) => {
    router.health("/up")
    router.share(sharedViewerProps)
    router.get("/articles", articlesHandler.index)
    router.post("/articles", articlesHandler.store, {
      middleware: [
        Guard.orSession(Guard.or("pat", "oa3e")),
        precognitive(CreateArticleInput)
      ]
    })
  }
})

describe("Full-Stack Type Instantiation Ceiling (tsc & effect-tsgo tsrs)", () => {
  it("executes the representative full-stack app end-to-end (SSR, PAT Auth, Policy, Precognition, Psionic)", async () => {
    fullStackRepresentativeApp.authStore.registerUser({
      id: "usr_editor_1",
      role: "editor",
      workspaceIds: ["ws_1"]
    })
    const issuedPat = fullStackRepresentativeApp.authStore.issuePat({
      userId: "usr_editor_1",
      abilities: ["*"]
    })

    // 1. Precognition dry-run returns 204 without mutating articlesStore
    const precogRes = await fullStackRepresentativeApp.handle(
      new Request("http://localhost:3000/articles", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${issuedPat.plainTextToken}`,
          Precognition: "true",
          "Precognition-Validate-Only": "slug,tags.*"
        },
        body: JSON.stringify({
          slug: "effect-42-ssr",
          title: "",
          body: "",
          tags: ["effect", "coalesce"]
        })
      })
    )
    expect(precogRes.status).toBe(204)
    expect(precogRes.headers.get("Precognition-Success")).toBe("true")
    expect(articlesStore.length).toBe(0)

    // 2. Real store call redacts secrets via PsionicService and creates article
    const createRes = await fullStackRepresentativeApp.handle(
      new Request("http://localhost:3000/articles", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${issuedPat.plainTextToken}`
        },
        body: JSON.stringify({
          slug: "effect-42-ssr",
          title: "Zero React Bytes",
          body: "Token sk-1234567890abcdefghijklmnop scrubbed locally.",
          tags: ["effect", "coalesce"]
        })
      })
    )
    expect(createRes.status).toBe(201)
    expect(articlesStore.length).toBe(1)
    expect(articlesStore[0]?.scrubbedBody).toContain("[REDACTED:API_SK_TOKEN]")

    // 3. Full HTML5 SSR renders Psionic theme + escaped __COALESCE_PAGE__ state
    const ssrRes = await fullStackRepresentativeApp.handle(
      new Request("http://localhost:3000/articles")
    )
    expect(ssrRes.status).toBe(200)
    const html = await ssrRes.text()
    expect(html).toContain('data-color-theme="psionic"')
    expect(html).toContain('id="__COALESCE_PAGE__"')
    expect(html).toContain("Zero React Bytes")
  })

  it(
    "compiles under both tsc --extendedDiagnostics (< 250,000 instantiations) and effect-tsgo tsrs with 0 errors",
    () => {
      const thisFile = fileURLToPath(import.meta.url)
      const pkgDir = path.resolve(path.dirname(thisFile), "..")
      const repoRoot = path.resolve(pkgDir, "../..")

      // Create an isolated ephemeral tsconfig inside node_modules/.cache so concurrent worktree files aren't mutated
      const cacheDir = path.join(pkgDir, "node_modules", ".cache", "coalesce-type-depth")
      fs.mkdirSync(cacheDir, { recursive: true })
      const probeConfigPath = path.join(cacheDir, "tsconfig.typedepth.json")
      fs.writeFileSync(
        probeConfigPath,
        JSON.stringify(
          {
            extends: path.join(pkgDir, "tsconfig.json"),
            include: [thisFile]
          },
          null,
          2
        ),
        "utf8"
      )

      const tscBin = path.join(pkgDir, "node_modules", ".bin", "tsc")
      const tscStdout = execFileSync(
        tscBin,
        ["--extendedDiagnostics", "--noEmit", "-p", probeConfigPath],
        {
          cwd: pkgDir,
          encoding: "utf8",
          timeout: 60_000
        }
      )

      const match = /Instantiations:\s*([0-9]+)/.exec(tscStdout)
      expect(match).not.toBeNull()
      const instantiations = Number(match?.[1] ?? "0")
      expect(instantiations).toBeGreaterThan(0)
      expect(instantiations).toBeLessThan(250_000)

      // Also verify `effect-tsgo tsrs --noEmit` exits 0 with zero errors!
      const tsgoBin = path.join(repoRoot, "node_modules", ".bin", "effect-tsgo")
      const tsrsOut = execFileSync(
        tsgoBin,
        ["tsrs", "--noEmit", "-p", probeConfigPath],
        {
          cwd: pkgDir,
          encoding: "utf8",
          timeout: 60_000
        }
      )
      expect(tsrsOut).not.toContain("error TS")
    },
    60_000
  )
})
