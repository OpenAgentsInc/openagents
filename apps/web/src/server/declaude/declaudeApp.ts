/**
 * Full-Stack `@openagentsinc/server-core` Application for the public Declaude landing page
 * (`GET /declaude` + plain-Markdown `GET /declaude.md`).
 *
 * Mirrors the exact server-mount architecture of `apps/web/src/server/effuseTps/effuseTpsApp.ts`:
 *   - `EffuseApp.define(...)` with `EffusePage.define(...)` SSR + `X-Effuse: true` JSON visits
 *   - Zero-overhead `app.handleEffect(webReq)` delegation inside `apps/web`
 */
import { Effect } from "effect"
import {
  type DefinedEffuseApp,
  EffuseApp,
  EffuseResponse,
  type RequestContext
} from "@openagentsinc/server-core/server"
import { buildDeclaudePageProps, renderDeclaudeMarkdown } from "./declaudeContent.ts"
import {
  DECLAUDE_CLIENT_RUNTIME_JS,
  DECLAUDE_DARKLIT_CSS,
  DeclaudeLandingPage
} from "./declaudePage.ts"

export const DECLAUDE_ASSET_VERSION = "effuse-declaude-v1" as const

const enrichDeclaudeHtmlResponse = (response: EffuseResponse): EffuseResponse => {
  const ct = response.headers.get("content-type") ?? ""
  if (!ct.toLowerCase().includes("text/html") || typeof response.bodyPayload !== "string") {
    return response
  }
  const withCss = response.bodyPayload.replace(
    "</head>",
    `  <meta name="color-scheme" content="dark">\n  <meta name="description" content="Drop-in open-source replacements for the Anthropic stack — zero OAuth cutoffs, zero mid-stream research blocks, zero per-seat tax.">\n  <style>${DECLAUDE_DARKLIT_CSS}</style>\n</head>`
  )
  const withScript = withCss.replace(
    "</body>",
    `  <script>${DECLAUDE_CLIENT_RUNTIME_JS}</script>\n</body>`
  )
  const headersObj: Record<string, string> = {}
  response.headers.forEach((value, key) => {
    headersObj[key] = value
  })
  return new EffuseResponse({
    statusCode: response.statusCode,
    headers: headersObj,
    bodyPayload: withScript
  })
}

export interface CreateDeclaudeAppOptions {
  readonly resolveViewerAccountId?:
    | ((ctx: RequestContext) => Effect.Effect<string | null>)
    | undefined
  readonly assetVersion?: string | undefined
}

export function createDeclaudeApp(options: CreateDeclaudeAppOptions = {}): DefinedEffuseApp {
  const resolveViewer =
    options.resolveViewerAccountId ?? (() => Effect.succeed(null as string | null))

  return EffuseApp.define({
    name: "openagents-effuse-declaude",
    config: {
      assetVersion: options.assetVersion ?? DECLAUDE_ASSET_VERSION
    },
    middleware: {
      trustedHosts: [
        "openagents.com",
        "*.openagents.com",
        "*.a.run.app",
        "localhost",
        "127.0.0.1",
        "[::1]"
      ]
    },
    themes: {
      defaultTheme: "darklit"
    },
    routes: (router) => {
      router.get("/declaude", (ctx) =>
        Effect.gen(function* () {
          const viewerAccountId = yield* resolveViewer(ctx)
          const props = buildDeclaudePageProps(viewerAccountId !== null)
          const res = yield* DeclaudeLandingPage.render(ctx, props)
          return enrichDeclaudeHtmlResponse(res)
        })
      )

      router.get("/declaude.md", () =>
        Effect.succeed(
          EffuseResponse.text(renderDeclaudeMarkdown(), {
            status: 200,
            headers: {
              "content-type": "text/markdown; charset=utf-8",
              "cache-control": "public, max-age=60, stale-while-revalidate=300"
            }
          })
        )
      )
    }
  })
}
