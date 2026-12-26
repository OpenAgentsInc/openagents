/**
 * Full-Stack Type Instantiation Ceiling & Dual-Compiler (`tsc` + `effect-tsgo tsrs`)
 * Verification Suite (`@openagentsinc/effuse`).
 *
 * Compiles and executes a representative full-stack handler combining:
 *   - `EffuseApp.define`
 *   - `EffusePage.define` (`effect/ui/html` SSR + `defer` + `lazy` + `share`)
 *   - Isomorphic `Effect.Schema` `precognitive(schema)` validation
 *   - `Policy.define` & `Policy.authorize`
 *   - `Guard.orSession(Guard.pat)`
 *   - `Agent.define` + `Tool.make`
 * under BOTH `tsc --extendedDiagnostics --noEmit` and `effect-tsgo tsrs --noEmit`,
 * asserting `0` compiler errors and `< 250_000` type instantiations.
 */
import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import { Agent, OPENAGENTS_API_V1_BASE, Tool } from "../src/ai/index.js"
import {
  EffuseApp,
  EffusePage,
  Guard,
  Policy,
  precognitive,
  ResourceHandler,
  Response,
  validateInput
} from "../src/server/httpCoreIndex.js"

const CreateArticleInput = Schema.Struct({
  slug: Schema.String.check(Schema.isMinLength(3), Schema.isMaxLength(48)),
  title: Schema.String.check(Schema.isMinLength(3), Schema.isMaxLength(140)),
  body: Schema.String.check(Schema.isMinLength(1)),
  tags: Schema.Array(Schema.String.check(Schema.isMinLength(2)))
})

const ArticleRowSchema = Schema.Struct({
  id: Schema.String,
  authorId: Schema.String,
  slug: Schema.String,
  title: Schema.String,
  body: Schema.String,
  creditCostFormatted: Schema.String
})
type ArticleRow = typeof ArticleRowSchema.Type

const ArticlesPageProps = Schema.Struct({
  articles: Schema.Array(ArticleRowSchema),
  balanceFormatted: Schema.String
})

const ArticlesIndexPage = EffusePage.define({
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

const sharedViewerProps = EffusePage.share(
  Schema.Struct({ viewerRole: Schema.String }),
  (ctx) => Effect.succeed({ viewerRole: ctx.user?.role ?? "guest" })
)

const SummarizeTool = Tool.make({
  name: "summarize_article",
  description: "Summarizes article text.",
  input: Schema.Struct({ title: Schema.String }),
  execute: (inp) => Effect.succeed({ summary: inp.title })
})

const EditorialAgent = Agent.define({
  name: "editorial-assistant",
  model: "google/gemini-4-carbon",
  apiBaseUrl: OPENAGENTS_API_V1_BASE,
  tools: [SummarizeTool]
})

const articlesStore: Array<ArticleRow> = []

const articlesHandler = ResourceHandler.make({
  index: (ctx) =>
    Effect.gen(function* () {
      return yield* ctx.page(ArticlesIndexPage, {
        articles: articlesStore,
        balanceFormatted: "$10.00",
        ...EffusePage.extra({
          stats: EffusePage.defer(() => Effect.succeed({ totalCount: articlesStore.length }))
        })
      })
    }),
  store: (ctx) =>
    Effect.gen(function* () {
      const user = yield* ctx.auth.requireActor<ArticleActor>()
      yield* Policy.authorize(user, ArticlePolicy, "create")
      const input = yield* validateInput(CreateArticleInput, ctx.body)
      const created: ArticleRow = {
        id: `art_${articlesStore.length + 1}`,
        authorId: user.id,
        slug: input.slug,
        title: input.title,
        body: input.body,
        creditCostFormatted: "$0.10"
      }
      articlesStore.push(created)
      return Response.json({ data: created, agent: EditorialAgent.name }, { status: 201 })
    })
})

const fullStackRepresentativeApp = EffuseApp.define({
  name: "effuse-type-depth-representative",
  themes: {
    defaultTheme: "psionic",
    allowed: ["psionic", "darklit", "arcade"]
  },
  routes: (router) => {
    router.health("/up")
    router.share(sharedViewerProps)
    router.get("/articles", articlesHandler.index)
    router.post("/articles", articlesHandler.store, {
      middleware: [Guard.orSession(Guard.pat), precognitive(CreateArticleInput)]
    })
  }
})

describe("Effuse Full-Stack Type Instantiation Ceiling (tsc & effect-tsgo tsrs)", () => {
  it(
    "compiles under both tsc --extendedDiagnostics (< 250,000 instantiations) and effect-tsgo tsrs with 0 errors",
    () => {
      expect(fullStackRepresentativeApp.validateBoot()).toEqual([])
      expect(articlesStore.length).toBe(0)
      const thisFile = fileURLToPath(import.meta.url)
      const pkgDir = path.resolve(path.dirname(thisFile), "..")
      const repoRoot = path.resolve(pkgDir, "../..")

      const cacheDir = path.join(repoRoot, "node_modules", ".cache", "effuse-type-depth")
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
