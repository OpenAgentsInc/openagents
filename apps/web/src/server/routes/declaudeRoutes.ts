/**
 * Public Declaude Landing Page Routes (`GET /declaude` & `GET /declaude.md`)
 * powered by `@openagentsinc/server-core` (`EffuseApp.define` + `EffusePage.define`).
 *
 * Security & policy invariants:
 *   - Explicit static `authScope: "public"` in `routeAuth.ts`.
 *   - Zero PII, zero cloud secrets, USD credits only, published GA list rates only.
 */
import { Effect } from "effect"
import { HttpRouter, HttpServerResponse, type HttpServerRequest } from "effect/http"
import { Auth } from "../Auth.ts"
import { createDeclaudeApp } from "../declaude/declaudeApp.ts"
import {
  declareRoute,
  DECLAUDE_ROUTE_AUTH_SPECS,
  DECLAUDE_ROUTE_SPECS
} from "./routeAuth.ts"

export { DECLAUDE_ROUTE_SPECS }

const toWebRequest = (req: HttpServerRequest.HttpServerRequest): Request => {
  const host = String(req.headers["host"] ?? "localhost")
  const targetUrl =
    req.url.startsWith("http://") || req.url.startsWith("https://")
      ? req.url
      : `http://${host}${req.url.startsWith("/") ? req.url : `/${req.url}`}`
  const headers = new Headers()
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === "string") {
      headers.set(k, v)
    }
  }
  return new Request(targetUrl, {
    method: req.method,
    headers
  })
}

const fromWebResponse = (webRes: Response) =>
  Effect.gen(function* () {
    const body = yield* Effect.promise(() => webRes.text())
    const headers: Record<string, string> = {}
    webRes.headers.forEach((value, key) => {
      headers[key] = value
    })
    return HttpServerResponse.text(body, {
      status: webRes.status,
      headers
    })
  })

export const DeclaudeRoutes = HttpRouter.addAll(
  Effect.gen(function* () {
    const auth = yield* Auth

    const resolveOptionalAccountId = (
      headers: Readonly<Record<string, string | undefined>>,
      method: string,
      url: string
    ) =>
      auth.resolveHeaders(headers, method, url).pipe(
        Effect.map((principal) =>
          principal.authMethod === "dev_local" ? null : principal.accountId
        ),
        Effect.orElseSucceed(() => null)
      )

    const effuseApp = createDeclaudeApp({
      resolveViewerAccountId: (ctx) => {
        const hdrs: Record<string, string | undefined> = {}
        ctx.request.headers.forEach((value, key) => {
          hdrs[key.toLowerCase()] = value
        })
        return resolveOptionalAccountId(hdrs, ctx.request.method, ctx.request.url)
      }
    })

    const delegateToEffuse = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const webReq = toWebRequest(req)
        const webRes = yield* effuseApp.handleEffect(webReq)
        return yield* fromWebResponse(webRes)
      })

    return [
      declareRoute(DECLAUDE_ROUTE_AUTH_SPECS.landing, delegateToEffuse),
      declareRoute(DECLAUDE_ROUTE_AUTH_SPECS.markdown, delegateToEffuse)
    ]
  })
)
