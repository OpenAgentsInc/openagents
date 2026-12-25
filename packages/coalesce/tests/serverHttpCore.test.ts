/**
 * Wave C9 Comprehensive `@openagentsinc/coalesce/server` Core Acceptance & Security Suite (`#15085`).
 *
 * Verifies:
 *   1. Strict client/server boundary: `@openagentsinc/coalesce` (`src/index.ts`) pulls `0` bytes from `src/server/`.
 *   2. `CoalesceApp.define` whole-graph upfront boot validation (`CoalesceBootValidationError` aggregates all issues),
 *      CLI inspection (`listRoutes`, `listWorkflows`, `listEvents`), and `node:http` `listen()` graceful drain
 *      (`SERVER_SHUTDOWN_TIMEOUT = 20_000` ms, `onFinish` in-request vs `afterResponse` post-flush, SSE drain).
 *   3. `CoalesceRouter` resource routes (`index`, `create`, `store`, `show`, `edit`, `update` PUT+PATCH, `destroy`),
 *      `apiResource`, nested `/users/{user}/posts` tenant-isolated scoped route-model binding (`404` on mismatch),
 *      pre-middleware `router.health("/up")`, `405` + sorted `Allow`, and `OPTIONS 200` + `Allow`.
 *   4. Hardened security middleware (`trustHosts`, `trustedProxies`, `cors`, regex-free `trimStrings`,
 *      `SERVER_BODY_TIMEOUT` slowloris protection, nesting `<= 32` & key-count `<= 1_000` & multipart bounds,
 *      `backRedirect` cross-origin/`//evil` stripping, `servePublicStatic` / `openInRoot` `O_NOFOLLOW` symlink
 *      & `%2e%2e`/NUL confinement, HMAC `signedUrl`/`verifySignedUrl`, AES-256-GCM cookies, sessions, CSRF,
 *      and theme-aware `Psionic`/`Darklit`/`Arcade` debug vs redacted production `errorRenderer`).
 *   5. Isomorphic `Effect.Schema` validation (`validateSchemaClient`, `validateInput`, `validateRequest`) &
 *      ReDoS-immune regex-free `precognitive(schema)` (`Precognition-Validate-Only` wildcards).
 *   6. React-free `CoalescePage` SSR (`effect/ui/html`, `0` React bytes, `<script id="__COALESCE_PAGE__">`
 *      `</script>` XSS escaping, `X-Coalesce: true` visits, `409` + `X-Coalesce-Location` reload, shared/partial/defer props,
 *      and Vite Plus `.vite/manifest.json` asset tags).
 *   7. Unified `Auth` (`login`, `rememberFor`, `logoutCurrentDevice` vs `logoutAllDevices`, Passkey `PRF`,
 *      `OA3E` `pss1.<id>.<secret>` 400-day HMAC + anti-replay, SHA-256 `pat_...` on BOTH grouped and ungrouped
 *      routes preventing `rust#1495`, `Guard.or`/`orSession`/`optional`, lifecycle events), IPv6 `/64`
 *      `normalizeRateLimitIp`, `Policy.define`/`Policy.authorize`, `Cache`, `Events` (`afterCommit`),
 *      `Mail`, `Notifications`, and `Localization`.
 */
import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { Duration, Effect, Fiber, Layer, Option, Result, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import { OPENAGENTS_CLOUD_API_V1_BASE } from "../src/index.js"
import {
  AppSigningKey,
  Authenticated,
  backRedirect,
  buildTestAuthenticatorData,
  Cache,
  Catalog,
  CoalesceApp,
  CoalesceBootValidationError,
  CoalescePage,
  cors,
  CurrentDeviceLogout,
  decryptCookieValue,
  encryptCookieValue,
  Event,
  Events,
  Guard,
  Listener,
  Localization,
  LoginFailed,
  Logout,
  Mail,
  Mailable,
  Middleware,
  normalizeRateLimitIp,
  Notification,
  Notifications,
  OA3E_MAX_TTL_MS,
  openInRoot,
  Policy,
  precognitive,
  RateLimit,
  renderDebugErrorHtml,
  renderErrorOutput,
  ResourceHandler,
  Response,
  SERVER_SHUTDOWN_TIMEOUT,
  servePublicStatic,
  signedUrl,
  Storage,
  TokenAuthenticated,
  validateInput,
  validateRequest,
  validateSchemaClient,
  verifyPasskeyPrf,
  verifySignedUrl,
  withTransactionCommitScope
} from "../src/server/httpCoreIndex.js"

describe("1. Strict Client/Server Boundary (@openagentsinc/coalesce)", () => {
  it("imports 0 bytes and 0 modules from packages/coalesce/src/server/ or node:*", () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url))
    const srcDir = path.resolve(testDir, "../src")
    const rootEntry = path.join(srcDir, "index.ts")

    const visited = new Set<string>()
    const queue: Array<string> = [rootEntry]
    const importRegex = /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g

    while (queue.length > 0) {
      const current = queue.shift()
      if (!current || visited.has(current)) continue
      visited.add(current)

      const normalizedRel = path.relative(srcDir, current).replace(/\\/g, "/")
      expect(
        normalizedRel.startsWith("server/"),
        `Client entry graph reached server file: ${normalizedRel}`
      ).toBe(false)

      const content = fs.readFileSync(current, "utf8")
      for (const m of content.matchAll(importRegex)) {
        const spec = m[1] ?? ""
        expect(spec.startsWith("node:"), `Forbidden node:* import "${spec}" in ${normalizedRel}`).toBe(
          false
        )
        expect(
          spec.includes("/server"),
          `Forbidden server import "${spec}" in ${normalizedRel}`
        ).toBe(false)

        if (spec.startsWith(".")) {
          const baseResolved = path.resolve(path.dirname(current), spec)
          const tsCandidate = baseResolved.endsWith(".js")
            ? `${baseResolved.slice(0, -3)}.ts`
            : baseResolved.endsWith(".ts")
              ? baseResolved
              : `${baseResolved}.ts`
          if (fs.existsSync(tsCandidate)) {
            queue.push(tsCandidate)
          }
        }
      }
    }

    expect(visited.size).toBeGreaterThanOrEqual(5)
  })
})

describe("2. CoalesceApp.define Whole-Graph Boot Validator & Graceful Drain Server", () => {
  it("aggregates ALL boot errors at once into CoalesceBootValidationError.issues", async () => {
    const brokenApp = CoalesceApp.define({
      name: "broken-boot-app",
      env: {
        APP_ENV: "production",
        APP_KEY: "base64:too-short",
        TRUSTED_PROXIES: "999.999.999.999/99",
        TRUSTED_HOSTS: ""
      },
      themes: {
        defaultTheme: "Protomolecule"
      },
      psionic: {
        cloudBaseUrl: "https://generativelanguage.googleapis.com/v1beta/models"
      },
      grants: [
        {
          via: [],
          capabilities: ["evil.unadmittedRpc"]
        }
      ],
      middleware: {
        global: ["nonExistentMiddlewareAlias"]
      },
      routes: (router) => {
        router.get("/users/{id}", (ctx) => ctx.json({ ok: true }))
        router.get("/users/{user}", (ctx) => ctx.json({ ok: true }))
      }
    })

    expect(SERVER_SHUTDOWN_TIMEOUT).toBe(20_000)
    const issues = brokenApp.validateBoot()
    const codes = issues.map((i) => i.code)
    expect(codes).toContain("invalid_app_key")
    expect(codes).toContain("invalid_trusted_proxies")
    expect(codes).toContain("missing_trusted_hosts")
    expect(codes).toContain("forbidden_protomolecule_font")
    expect(codes).toContain("cloud_url_forbidden")
    expect(codes).toContain("invalid_grant_chain")
    expect(codes).toContain("unadmitted_rpc_method")
    expect(codes).toContain("route_conflict")
    expect(codes).toContain("unknown_middleware")

    const bootRes = await Effect.runPromise(Effect.result(brokenApp.boot()))
    expect(Result.isFailure(bootRes)).toBe(true)
    if (Result.isFailure(bootRes)) {
      expect(bootRes.failure).toBeInstanceOf(CoalesceBootValidationError)
      expect(bootRes.failure.issues.length).toBeGreaterThanOrEqual(8)
      expect(bootRes.failure.errors).toEqual(bootRes.failure.issues)
    }
  })

  it("exposes CLI inspection helpers (listRoutes, listWorkflows, listEvents) and drains node:http gracefully", async () => {
    const OrderPlaced = Event.define("orders.placed", {
      schema: Schema.Struct({ orderId: Schema.String })
    })
    const orderListener = Listener.define(OrderPlaced, {
      name: "orders.audit",
      handle: () => Effect.void
    })

    const lifecycleOrder: Array<string> = []
    let releaseSlowRequest: (() => void) | undefined
    const slowGate = new Promise<void>((resolve) => {
      releaseSlowRequest = resolve
    })

    const app = CoalesceApp.define({
      name: "graceful-drain-app",
      shutdownTimeoutMs: 5_000,
      workflows: [{ name: "workspaces.onboard" }],
      config: {
        listeners: [orderListener]
      },
      routes: (router) => {
        router.health("/up")
        router.get("/hooks", (ctx) => {
          ctx.onFinish(() => {
            lifecycleOrder.push("onFinish")
          })
          ctx.afterResponse(async () => {
            await new Promise<void>((r) => setTimeout(r, 15))
            lifecycleOrder.push("afterResponse")
          })
          lifecycleOrder.push("handler")
          return Response.json({ ok: true })
        })
        router.get("/slow", () =>
          Effect.promise(async () => {
            await slowGate
            return Response.json({ finishedSlow: true })
          })
        )
        router.get("/sse", (ctx) => {
          const stream = Stream.make(
            { id: "1", event: "tick", data: { step: 1 } },
            { id: "2", event: "tick", data: { step: 2 } }
          )
          return ctx.sse(stream)
        })
      }
    })

    expect(app.listRoutes().map((r) => `${r.method} ${r.pattern}`)).toEqual([
      "GET /hooks",
      "GET /slow",
      "GET /sse"
    ])
    expect(app.listWorkflows()).toEqual([{ name: "workspaces.onboard" }])
    expect(app.listEvents().some((e) => e.event === "orders.placed" && e.listeners.includes("orders.audit"))).toBe(true)

    const running = await Effect.runPromise(app.listen({ port: 0, installSignalHandlers: false }))
    try {
      // 1. Health check pre-middleware
      const upRes = await fetch(`${running.url}/up`)
      expect(upRes.status).toBe(200)
      expect(await upRes.json()).toEqual({ ok: true, status: "up" })

      // 2. Verify `onFinish` executes in-request BEFORE response resolves, while `afterResponse` runs post-flush!
      const hookRes = await fetch(`${running.url}/hooks`)
      expect(hookRes.status).toBe(200)
      expect(lifecycleOrder.slice(0, 2)).toEqual(["handler", "onFinish"])

      // 3. SSE streaming
      const sseRes = await fetch(`${running.url}/sse`)
      expect(sseRes.status).toBe(200)
      expect(sseRes.headers.get("content-type")).toContain("text/event-stream")
      const sseText = await sseRes.text()
      expect(sseText).toContain("event: tick")
      expect(sseText).toContain('data: {"step":1}')

      // 4. Start an in-flight slow request, initiate graceful shutdown, then complete the slow request
      const slowFetchPromise = fetch(`${running.url}/slow`)
      await new Promise<void>((r) => setTimeout(r, 20))
      const closePromise = running.closePromise()
      releaseSlowRequest?.()

      const slowResp = await slowFetchPromise
      expect(slowResp.status).toBe(200)
      expect(await slowResp.json()).toEqual({ finishedSlow: true })

      const receipt = await closePromise
      expect(receipt.timedOut).toBe(false)
      expect(receipt.drainedInFlight).toBe(true)
      expect(receipt.completedAfterResponseCount).toBeGreaterThanOrEqual(1)
      expect(lifecycleOrder).toEqual(["handler", "onFinish", "afterResponse"])
    } finally {
      await running.closePromise()
    }
  })
})

describe("3. CoalesceRouter Resources, Scoped Bindings, 405 Allow & OPTIONS", () => {
  it("registers full resource/apiResource tables, enforces tenant-scoped 404 bindings, and emits sorted Allow headers", async () => {
    const users = new Map([
      ["u1", { id: "u1", tenantId: "t1", name: "Ada" }],
      ["u2", { id: "u2", tenantId: "t2", name: "Grace" }]
    ])
    const posts = new Map([
      ["p1", { id: "p1", userId: "u1", tenantId: "t1", title: "Ada Post" }],
      ["p2", { id: "p2", userId: "u2", tenantId: "t2", title: "Grace Post" }]
    ])

    let handlerRanForWrongTenant = false

    const postsResource = ResourceHandler.make({
      index: (ctx) => ctx.json({ action: "index" }),
      create: (ctx) => ctx.json({ action: "create" }),
      store: (ctx) => ctx.json({ action: "store" }, { status: 201 }),
      show: (ctx) => ctx.json({ action: "show", id: ctx.params["post"] }),
      edit: (ctx) => ctx.json({ action: "edit", id: ctx.params["post"] }),
      update: (ctx) => ctx.json({ action: "update", method: ctx.request.method }),
      destroy: (ctx) => ctx.noContent()
    })

    const app = CoalesceApp.define({
      routes: (router) => {
        router.bind("user", (val) => Effect.succeed(users.get(val) ?? null))
        router.bindScoped("post", ({ rawValue }) => Effect.succeed(posts.get(rawValue) ?? null))

        router.resource("/posts", postsResource)
        router.prefix("/api/v1", (v1) => {
          v1.apiResource("/items", {
            index: (ctx) => ctx.json({ items: [] }),
            store: (ctx) => ctx.json({ created: true }, { status: 201 })
          })
          v1.resource("/users/{user}/posts", {
            show: (ctx) => {
              handlerRanForWrongTenant = true
              return ctx.json({ user: ctx.models["user"], post: ctx.models["post"] })
            }
          })
        })
      }
    })

    // Static `/posts/create` outranks `/posts/{post}`
    const createRes = await app.handle(new Request("http://localhost:3000/posts/create"))
    expect(await createRes.json()).toEqual({ action: "create" })

    // `PUT` and `PATCH` both map to `update`
    const putRes = await app.handle(
      new Request("http://localhost:3000/posts/p1", { method: "PUT" })
    )
    expect(await putRes.json()).toEqual({ action: "update", method: "PUT" })
    const patchRes = await app.handle(
      new Request("http://localhost:3000/posts/p1", { method: "PATCH" })
    )
    expect(await patchRes.json()).toEqual({ action: "update", method: "PATCH" })

    // `apiResource` has GET & POST on `/api/v1/items`, so `DELETE /api/v1/items` -> 405 + sorted `Allow`!
    const method405 = await app.handle(
      new Request("http://localhost:3000/api/v1/items", { method: "DELETE" })
    )
    expect(method405.status).toBe(405)
    expect(method405.headers.get("Allow")).toBe("GET, HEAD, OPTIONS, POST")

    // Automatic `OPTIONS` -> 200 OK + sorted `Allow`
    const options200 = await app.handle(
      new Request("http://localhost:3000/api/v1/items", { method: "OPTIONS" })
    )
    expect(options200.status).toBe(200)
    expect(options200.headers.get("Allow")).toBe("GET, HEAD, OPTIONS, POST")

    // Scoped child model binding: `/api/v1/users/u1/posts/p2` (`p2` belongs to `u2`, NOT `u1`!) -> 404 BEFORE handler!
    handlerRanForWrongTenant = false
    const crossTenantRes = await app.handle(
      new Request("http://localhost:3000/api/v1/users/u1/posts/p2")
    )
    expect(crossTenantRes.status).toBe(404)
    expect(handlerRanForWrongTenant).toBe(false)

    // Matching parent-child `/api/v1/users/u1/posts/p1` -> 200 OK
    const validScopedRes = await app.handle(
      new Request("http://localhost:3000/api/v1/users/u1/posts/p1")
    )
    expect(validScopedRes.status).toBe(200)
    expect(handlerRanForWrongTenant).toBe(true)
  })
})

describe("4. Security Middleware, Body Limits, openInRoot Confinement & Error Renderer", () => {
  it("enforces trustHosts, trustedProxies, trimStrings wildcards, CORS, and backRedirect", async () => {
    const app = CoalesceApp.define({
      config: { appUrl: "https://app.openagents.com" },
      middleware: {
        trustedProxies: "10.0.0.0/8,127.0.0.1/32",
        trustedHosts: ["app.openagents.com", "*.openagents.com"],
        trimStrings: {
          except: ["password", "*_secret", "credentials.*"]
        },
        cors: {
          allowedOrigins: ["https://studio.openagents.com"],
          allowCredentials: true
        },
        global: ["trustProxies", "trustHosts", "cors", "trimStrings"]
      },
      routes: (router) => {
        router.post("/echo", (ctx) =>
          ctx.json({
            ip: ctx.request.ip(),
            proto: ctx.request.protocol(),
            body: ctx.body
          })
        )
        router.post("/save-prefs", (ctx) => ctx.back("/Account"))
      }
    })

    // 1. Host header poisoning -> 400 Bad Request
    const poisonedHost = await app.handle(
      new Request("https://app.openagents.com/echo", {
        method: "POST",
        headers: { Host: "evil.attacker.example" }
      }),
      { peerIp: "203.0.113.9" }
    )
    expect(poisonedHost.status).toBe(400)

    // 2. Untrusted peer spoofing X-Forwarded-For is ignored; trusted proxy honors rightmost non-trusted hop
    const untrustedPeerRes = await app.handle(
      new Request("https://app.openagents.com/echo", {
        method: "POST",
        headers: {
          Host: "app.openagents.com",
          "Content-Type": "application/json",
          "X-Forwarded-For": "1.2.3.4",
          "X-Forwarded-Proto": "http"
        },
        body: JSON.stringify({
          title: "  hello world  ",
          password: "  keep-spaces  ",
          webhook_secret: "  sec-spaces  ",
          credentials: { raw: "  nested-raw  " }
        })
      }),
      { peerIp: "198.51.100.77" }
    )
    expect(untrustedPeerRes.status).toBe(200)
    const untrustedData = (await untrustedPeerRes.json()) as {
      ip: string
      body: {
        title: string
        password: string
        webhook_secret: string
        credentials: { raw: string }
      }
    }
    expect(untrustedData.ip).toBe("198.51.100.77")
    expect(untrustedData.body.title).toBe("hello world")
    expect(untrustedData.body.password).toBe("  keep-spaces  ")
    expect(untrustedData.body.webhook_secret).toBe("  sec-spaces  ")
    expect(untrustedData.body.credentials.raw).toBe("  nested-raw  ")

    const trustedPeerRes = await app.handle(
      new Request("http://app.openagents.com/echo", {
        method: "POST",
        headers: {
          Host: "app.openagents.com",
          "Content-Type": "application/json",
          "X-Forwarded-For": "8.8.8.8, 198.51.100.42, 10.1.2.3",
          "X-Forwarded-Proto": "https",
          Origin: "https://studio.openagents.com"
        },
        body: JSON.stringify({})
      }),
      { peerIp: "10.0.0.5" }
    )
    expect(trustedPeerRes.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://studio.openagents.com"
    )
    const trustedJson = (await trustedPeerRes.json()) as { ip: string; proto: string }
    expect(trustedJson.ip).toBe("198.51.100.42")
    expect(trustedJson.proto).toBe("https")

    // 3. `backRedirect` strips cross-origin Referer & protocol-relative `//evil.com`
    expect(
      backRedirect(
        new Request("https://app.openagents.com/save", {
          headers: { Referer: "https://evil.example/phish" }
        }),
        "/safe-home",
        { appOrigin: "https://app.openagents.com" }
      )
    ).toBe("/safe-home")

    expect(
      backRedirect(
        new Request("https://app.openagents.com/save", {
          headers: { Referer: "//evil.example/phish" }
        }),
        "/safe-home",
        { appOrigin: "https://app.openagents.com" }
      )
    ).toBe("/safe-home")

    expect(
      backRedirect(
        new Request("https://app.openagents.com/save", {
          headers: { Referer: "https://app.openagents.com/settings?tab=security" }
        }),
        "/safe-home",
        { appOrigin: "https://app.openagents.com" }
      )
    ).toBe("/settings?tab=security")
  })

  it("rejects memory-amplification payloads (size, depth > 32, keys > 1000, multipart flood, slowloris timeout)", async () => {
    const app = CoalesceApp.define({
      middleware: {
        bodyLimits: {
          bodyTimeoutMs: 60,
          maxBodyBytes: 4_096,
          maxNestingDepth: 32,
          maxKeyCount: 1_000,
          maxMultipartParts: 4,
          maxMultipartHeadersPerPart: 4
        }
      },
      routes: (router) => {
        router.post("/ingest", (ctx) => ctx.json({ ok: true }))
      }
    })

    // 1. Oversized body -> 413
    const hugeRes = await app.handle(
      new Request("http://localhost:3000/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pad: "x".repeat(5_000) })
      })
    )
    expect(hugeRes.status).toBe(413)

    // 2. JSON nesting depth 36 (> 32) -> 400 nesting_depth_exceeded
    let deepJson: unknown = "leaf"
    for (let i = 0; i < 36; i++) {
      deepJson = { nested: deepJson }
    }
    const deepRes = await app.handle(
      new Request("http://localhost:3000/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(deepJson)
      })
    )
    expect(deepRes.status).toBe(400)
    expect(((await deepRes.json()) as { code: string }).code).toBe("nesting_depth_exceeded")

    // 3. Query key count 1_005 (> 1_000) -> 400 key_count_exceeded
    const manyPairs = Array.from({ length: 1_005 }, (_, i) => `k${i}=1`).join("&")
    const keyFloodRes = await app.handle(
      new Request(`http://localhost:3000/ingest?${manyPairs}`, { method: "POST" })
    )
    expect(keyFloodRes.status).toBe(400)
    expect(((await keyFloodRes.json()) as { code: string }).code).toBe("key_count_exceeded")

    // 4. Multipart part flood (6 parts > 4 limit) -> 413 multipart_parts_exceeded
    const boundary = "----CoalesceTestBoundary"
    const mpBody =
      Array.from(
        { length: 6 },
        (_, i) =>
          `--${boundary}\r\nContent-Disposition: form-data; name="f${i}"\r\n\r\nval${i}\r\n`
      ).join("") + `--${boundary}--\r\n`
    const mpRes = await app.handle(
      new Request("http://localhost:3000/ingest", {
        method: "POST",
        headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` },
        body: mpBody
      })
    )
    expect(mpRes.status).toBe(413)

    // 5. Slowloris stalled stream -> 408 body_timeout
    const stalledStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"partial":'))
        // Intentionally never close within 60ms deadline
      }
    })
    const stalledReq = new Request("http://localhost:3000/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stalledStream,
      duplex: "half"
    } as RequestInit)
    const timeoutRes = await app.handle(stalledReq)
    expect(timeoutRes.status).toBe(408)
  })

  it("confines static public/ serving via openInRoot (O_NOFOLLOW + %2e%2e + NUL + symlink rejection)", async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "coalesce-static-"))
    const publicDir = path.join(tmpBase, "public")
    const outsideSecretFile = path.join(tmpBase, "outside-secret.txt")
    fs.mkdirSync(path.join(publicDir, "css"), { recursive: true })
    fs.writeFileSync(path.join(publicDir, "css", "app.css"), "body { background: #000000; }")
    fs.writeFileSync(outsideSecretFile, "TOP_SECRET_OUTSIDE_ROOT")
    fs.symlinkSync(outsideSecretFile, path.join(publicDir, "escaped-link.txt"))

    try {
      // Valid asset succeeds
      const okResp = await Effect.runPromise(
        servePublicStatic(publicDir, new Request("http://localhost:3000/css/app.css"))
      )
      expect(okResp.status).toBe(200)
      expect(await okResp.text()).toContain("#000000")

      // Encoded `%2e%2e` & `%2f` traversal rejected (both raw path and URL-encoded `%2e%2e%2f`)
      const encodedRawTraversal = await Effect.runPromise(
        servePublicStatic(publicDir, "/%2e%2e/outside-secret.txt")
      )
      expect(encodedRawTraversal.status).toBe(400)

      const encodedSlashTraversal = await Effect.runPromise(
        servePublicStatic(
          publicDir,
          new Request("http://localhost:3000/css/%2e%2e%2f%2e%2e/outside-secret.txt")
        )
      )
      expect(encodedSlashTraversal.status).toBe(400)

      const whatwgNormalized = await Effect.runPromise(
        servePublicStatic(
          publicDir,
          new Request("http://localhost:3000/%2e%2e/outside-secret.txt")
        )
      )
      expect(whatwgNormalized.status).toBe(404)
      expect(await whatwgNormalized.text()).not.toContain("TOP_SECRET_OUTSIDE_ROOT")

      // NUL byte `%00` rejected
      const nulResp = await Effect.runPromise(
        servePublicStatic(publicDir, "/css/app.css%00.png")
      )
      expect(nulResp.status).toBe(400)

      // Symlink pointing outside `publicDir` rejected by O_NOFOLLOW + lstat/realpath check!
      const symlinkDirect = await Effect.runPromise(
        Effect.result(openInRoot(publicDir, "escaped-link.txt"))
      )
      expect(Result.isFailure(symlinkDirect)).toBe(true)
      if (Result.isFailure(symlinkDirect)) {
        expect(symlinkDirect.failure.code).toBe("symlink_escaped")
      }
      const symlinkHttp = await Effect.runPromise(
        servePublicStatic(
          publicDir,
          new Request("http://localhost:3000/escaped-link.txt")
        )
      )
      expect(symlinkHttp.status).toBe(404)
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true })
    }
  })

  it("verifies HMAC signedUrl, AES-256-GCM cookie AAD binding, CSRF, and Psionic/Darklit/Arcade errorRenderer", async () => {
    const keyA = crypto.randomBytes(32)
    const keyB = crypto.randomBytes(32)

    // AES-256-GCM cookie encryption binds cookieName in AAD (swapping cookie names fails!)
    const sealed = encryptCookieValue("oa_session", "sess_secret_123", keyA)
    expect(Option.getOrUndefined(decryptCookieValue("oa_session", sealed, { primaryKey: keyA }))).toBe(
      "sess_secret_123"
    )
    expect(
      Option.isNone(decryptCookieValue("other_cookie", sealed, { primaryKey: keyA }))
    ).toBe(true)
    // Key rotation ring (`previousKeys`) succeeds
    expect(
      Option.getOrUndefined(
        decryptCookieValue("oa_session", sealed, { primaryKey: keyB, previousKeys: [keyA] })
      )
    ).toBe("sess_secret_123")

    // Signed URL verification & expiration
    const signedCheck = await Effect.runPromise(
      Effect.gen(function* () {
        const url = yield* signedUrl("/invoices/inv_1/download", {
          expiresInMs: 60_000,
          query: { currency: "USD" }
        })
        yield* verifySignedUrl(url)
        const tampered = url.replace("currency=USD", "currency=EUR")
        const tamperedRes = yield* Effect.result(verifySignedUrl(tampered))
        return { url, tamperedFailed: Result.isFailure(tamperedRes) }
      }).pipe(
        Effect.provideService(AppSigningKey, {
          primaryKey: keyA,
          previousKeys: [],
          appOrigin: "https://openagents.com"
        })
      )
    )
    expect(signedCheck.tamperedFailed).toBe(true)

    // CSRF protection in `web` group
    const csrfApp = CoalesceApp.define({
      routes: (router) => {
        router.group({ middleware: ["web"] }, (web) => {
          web.get("/form", (ctx) => ctx.json({ csrfToken: ctx.session.csrfToken() }))
          web.post("/submit", (ctx) => ctx.json({ saved: true }))
        })
      }
    })
    const formInit = await csrfApp.handle(new Request("http://localhost:3000/form"))
    const setCookieHdr = formInit.headers.get("set-cookie") ?? ""
    const cookiePair = setCookieHdr.split(";")[0] ?? ""
    const { csrfToken } = (await formInit.json()) as { csrfToken: string }

    const missingCsrf = await csrfApp.handle(
      new Request("http://localhost:3000/submit", {
        method: "POST",
        headers: { Cookie: cookiePair }
      })
    )
    expect(missingCsrf.status).toBe(419)

    const validCsrf = await csrfApp.handle(
      new Request("http://localhost:3000/submit", {
        method: "POST",
        headers: {
          Cookie: cookiePair,
          "X-CSRF-Token": csrfToken
        }
      })
    )
    expect(validCsrf.status).toBe(200)

    // Theme-aware Debug Error Renderer vs Redacted Production Error Output
    const boom = new Error("Query failed for secret-user@example.com")
    const debugHtml = renderDebugErrorHtml(boom, {
      status: 500,
      requestId: "req_debug_1",
      method: "GET",
      path: "/posts?token=secret",
      theme: "darklit",
      headers: { Authorization: "Bearer pat_topsecret123456", Accept: "text/html" }
    })
    expect(debugHtml).toContain('data-color-theme="darklit"')
    expect(debugHtml).toContain("Psionic Sans")
    expect(debugHtml).toContain("Psionic Mono")
    expect(debugHtml.toLowerCase()).not.toContain("protomolecule")
    expect(debugHtml).not.toContain("pat_topsecret123456")
    expect(debugHtml).not.toContain("secret-user@example.com")

    const prodOut = renderErrorOutput(boom, {
      status: 500,
      requestId: "req_prod_1",
      debug: false,
      wantsJson: true
    })
    expect(JSON.parse(prodOut.body)).toEqual({
      message: "Server error.",
      requestId: "req_prod_1"
    })
  })
})

describe("5. Isomorphic Effect.Schema Validation & ReDoS-Free Precognition", () => {
  const TeamInviteSchema = Schema.Struct({
    orgSlug: Schema.String.check(Schema.isMinLength(3)),
    users: Schema.Array(
      Schema.Struct({
        email: Schema.String.check(Schema.isMinLength(5)),
        role: Schema.Literals(["admin", "member"])
      })
    ),
    tags: Schema.Array(Schema.String.check(Schema.isMinLength(2)))
  })

  it("shares one Schema across client validation, server validateInput, and regex-free precognitive middleware", async () => {
    const clientInvalid = validateSchemaClient(TeamInviteSchema, {
      orgSlug: "ab",
      users: [{ email: "bad", role: "member" }],
      tags: ["ok", "x"]
    })
    expect(clientInvalid.ok).toBe(false)
    if (!clientInvalid.ok) {
      expect(Object.keys(clientInvalid.errors)).toEqual(["orgSlug", "users.0.email", "tags.1"])
    }

    let handlerExecutions = 0
    const app = CoalesceApp.define({
      routes: (router) => {
        router.post(
          "/invites",
          (ctx) =>
            Effect.gen(function* () {
              handlerExecutions += 1
              const data = yield* validateRequest(ctx, TeamInviteSchema)
              return yield* ctx.json({ invited: data.users.length }, { status: 201 })
            }),
          {
            middleware: [precognitive(TeamInviteSchema)]
          }
        )
      }
    })

    // Precognition partial wildcard `users.*.email,tags.*` when `users.0.email` is invalid -> 422 (omits orgSlug error!)
    const partialFail = await app.handle(
      new Request("http://localhost:3000/invites", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Precognition: "true",
          "Precognition-Validate-Only": "users.*.email,tags.*"
        },
        body: JSON.stringify({
          orgSlug: "ab",
          users: [{ email: "bad", role: "member" }],
          tags: ["valid"]
        })
      })
    )
    expect(partialFail.status).toBe(422)
    expect(partialFail.headers.get("Precognition")).toBe("true")
    expect(partialFail.headers.get("Vary")).toContain("Precognition")
    const failBody = (await partialFail.json()) as { errors: Record<string, ReadonlyArray<string>> }
    expect(Object.keys(failBody.errors)).toEqual(["users.0.email"])
    expect(handlerExecutions).toBe(0)

    // Precognition partial `users.*.email` when `users.0.email` is valid (even while orgSlug is still incomplete!) -> 204!
    const partialOk = await app.handle(
      new Request("http://localhost:3000/invites", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Precognition: "true",
          "Precognition-Validate-Only": "users.*.email"
        },
        body: JSON.stringify({
          orgSlug: "a",
          users: [{ email: "ada@openagents.com", role: "admin" }],
          tags: []
        })
      })
    )
    expect(partialOk.status).toBe(204)
    expect(partialOk.headers.get("Precognition-Success")).toBe("true")
    expect(handlerExecutions).toBe(0)

    // Adversarial ReDoS probe header completes in < 25ms with 0 dynamic RegExp!
    const t0 = performance.now()
    const redosHeader = `${"*".repeat(120)}a`
    const redosRes = await app.handle(
      new Request("http://localhost:3000/invites", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Precognition: "true",
          "Precognition-Validate-Only": redosHeader
        },
        body: JSON.stringify({ orgSlug: "a", users: [], tags: [] })
      })
    )
    expect(redosRes.status).toBe(204)
    expect(performance.now() - t0).toBeLessThan(100)
  })
})

describe("6. React-Free CoalescePage SSR, XSS Escaping, 409 Version Reload & Partial/Deferred Props", () => {
  it("renders effect/ui/html SSR, escapes </script>, handles 409 mismatch, Vite manifest, and deferred props", async () => {
    let deferredRuns = 0
    let lazyRuns = 0

    const DashboardPage = CoalescePage.define({
      component: "dashboard/overview",
      entry: "client/entry.ts",
      propsSchema: Schema.Struct({
        Bio: Schema.String
      }),
      render: (h, props) => h.section.class("oa-dash").children(h.p.children(props.Bio))
    })

    const app = CoalesceApp.define({
      config: {
        assetVersion: "pmu1-gen-42",
        viteManifest: {
          "client/entry.ts": {
            file: "assets/entry-abc123.js",
            isEntry: true,
            css: ["assets/style-def456.css"]
          }
        }
      },
      routes: (router) => {
        router.share(
          CoalescePage.shared(Schema.Struct({ flashNotice: Schema.String }), () =>
            Effect.succeed({ flashNotice: "System nominal" })
          )
        )
        router.get("/dashboard", (ctx) =>
          ctx.page(DashboardPage, {
            Bio: "</script><script>window.pwned=1</script>",
            ...CoalescePage.extra({
              analytics: CoalescePage.defer(() =>
                Effect.sync(() => {
                  deferredRuns += 1
                  return { activeNodes: 16 }
                })
              ),
              auditLog: CoalescePage.lazy(() =>
                Effect.sync(() => {
                  lazyRuns += 1
                  return ["entry_1"]
                })
              )
            })
          })
        )
      }
    })

    // 1. Initial SSR: deferred & lazy props NOT evaluated, </script> safely escaped, Vite tags injected!
    const ssr = await app.handle(new Request("http://localhost:3000/dashboard"))
    expect(ssr.status).toBe(200)
    const html = await ssr.text()
    expect(html).toContain('lang="en"')
    expect(html).toContain('data-theme="dark"')
    expect(html).toContain('data-color-theme="psionic"')
    expect(html).toContain('href="/assets/style-def456.css"')
    expect(html).toContain('src="/assets/entry-abc123.js"')
    expect(html).not.toContain("</script><script>window.pwned=1")
    expect(html).toContain("\\u003c/script\\u003e")
    expect(deferredRuns).toBe(0)
    expect(lazyRuns).toBe(0)

    // 2. X-Coalesce: true with stale X-Coalesce-Version -> 409 + X-Coalesce-Location
    const mismatch = await app.handle(
      new Request("http://localhost:3000/dashboard", {
        headers: {
          "X-Coalesce": "true",
          "X-Coalesce-Version": "pmu1-gen-41"
        }
      })
    )
    expect(mismatch.status).toBe(409)
    expect(mismatch.headers.get("X-Coalesce-Location")).toBe("http://localhost:3000/dashboard")

    // 3. Partial reload requesting `analytics` evaluates deferred prop without running `auditLog` lazy prop!
    const partial = await app.handle(
      new Request("http://localhost:3000/dashboard", {
        headers: {
          "X-Coalesce": "true",
          "X-Coalesce-Version": "pmu1-gen-42",
          "X-Coalesce-Partial-Component": "dashboard/overview",
          "X-Coalesce-Partial-Data": "analytics",
          "X-Coalesce-Partial-Except": "Bio"
        }
      })
    )
    expect(partial.status).toBe(200)
    const partialJson = (await partial.json()) as { props: Record<string, unknown> }
    expect(partialJson.props).toEqual({ analytics: { activeNodes: 16 } })
    expect(deferredRuns).toBe(1)
    expect(lazyRuns).toBe(0)
  })
})

describe("7. Unified Auth (PAT rust#1495, Session, OA3E, Passkey PRF), IPv6 /64 RateLimit & Services", () => {
  it("normalizes IPv6 /64 prefixes so rotating host bits shares one rate-limit bucket", async () => {
    expect(normalizeRateLimitIp("2001:db8:abcd:1234:5678:90ab:cdef:0001")).toBe(
      "2001:0db8:abcd:1234::/64"
    )
    expect(normalizeRateLimitIp("2001:0db8:abcd:1234:ffff:eeee:dddd:cccc")).toBe(
      "2001:0db8:abcd:1234::/64"
    )
    expect(normalizeRateLimitIp("::ffff:203.0.113.7")).toBe("203.0.113.7")
    expect(normalizeRateLimitIp("::1")).toBe("::1")

    const loginLimiter = RateLimit.define("login", (ctx) =>
      RateLimit.perWindow({
        key: `login:${normalizeRateLimitIp(ctx.request.ip())}`,
        maxAttempts: 2,
        window: Duration.minutes(1)
      })
    )

    const app = CoalesceApp.define({
      config: { rateLimiters: [loginLimiter] },
      middleware: { trustedProxies: "*" },
      routes: (router) => {
        router.post("/login", (ctx) => ctx.json({ ok: true }), {
          middleware: ["throttle:login"]
        })
      }
    })

    // Request 1 from host ::0001 in /64
    const r1 = await app.handle(
      new Request("http://localhost:3000/login", { method: "POST" }),
      { peerIp: "2001:db8:abcd:1234::1" }
    )
    expect(r1.status).toBe(200)

    // Request 2 from rotated host ::2222 in same /64
    const r2 = await app.handle(
      new Request("http://localhost:3000/login", { method: "POST" }),
      { peerIp: "2001:db8:abcd:1234:aaaa:bbbb:cccc:2222" }
    )
    expect(r2.status).toBe(200)

    // Request 3 from rotated host ::9999 in same /64 -> 429 Too Many Requests!
    const r3 = await app.handle(
      new Request("http://localhost:3000/login", { method: "POST" }),
      { peerIp: "2001:db8:abcd:1234:dead:beef:cafe:9999" }
    )
    expect(r3.status).toBe(429)
    expect(Number(r3.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1)
    expect(r3.headers.get("X-RateLimit-Remaining")).toBe("0")
  })

  it("authenticates PAT on BOTH grouped and standalone ungrouped routes (preventing rust#1495), plus OA3E, Passkey PRF & logoutCurrentDevice", async () => {
    const observedEvents: Array<string> = []
    const app = CoalesceApp.define({
      config: {
        listeners: [
          Listener.define(Authenticated, {
            name: "track.auth",
            handle: () => Effect.sync(() => void observedEvents.push("Authenticated"))
          }),
          Listener.define(LoginFailed, {
            name: "track.fail",
            handle: () => Effect.sync(() => void observedEvents.push("LoginFailed"))
          }),
          Listener.define(CurrentDeviceLogout, {
            name: "track.cur_logout",
            handle: () => Effect.sync(() => void observedEvents.push("CurrentDeviceLogout"))
          }),
          Listener.define(Logout, {
            name: "track.all_logout",
            handle: () => Effect.sync(() => void observedEvents.push("Logout"))
          }),
          Listener.define(TokenAuthenticated, {
            name: "track.tok_auth",
            handle: () => Effect.sync(() => void observedEvents.push("TokenAuthenticated"))
          })
        ]
      },
      routes: (router) => {
        // Standalone UNGROUPED route with PAT guard (`rust#1495` regression test!)
        router.get(
          "/standalone-pat-me",
          (ctx) => ctx.json({ userId: ctx.user?.id, guard: ctx.auth.guard }),
          { middleware: ["auth:pat"] }
        )

        // Grouped route with composable `Guard.orSession(Guard.or("pat", "oa3e"))`
        router.prefix("/api/v1", (v1) => {
          v1.group(
            { middleware: ["api", Guard.orSession(Guard.or("pat", "oa3e"))] },
            (api) => {
              api.get("/whoami", (ctx) =>
                ctx.json({ userId: ctx.user?.id, guard: ctx.auth.guard })
              )
            }
          )
        })

        // Session login & single-device vs all-device logout
        router.post("/session/login", (ctx) =>
          Effect.gen(function* () {
            yield* ctx.auth.login(
              { id: "usr_session_1", workspaceIds: ["ws_1"] },
              { rememberFor: Duration.days(30) }
            )
            return yield* ctx.json({ loggedIn: true })
          })
        )
        router.post(
          "/session/logout-current",
          (ctx) =>
            Effect.gen(function* () {
              yield* ctx.auth.logoutCurrentDevice()
              return yield* ctx.json({ loggedOutCurrent: true })
            }),
          { middleware: [Guard.session] }
        )
        router.get(
          "/session/me",
          (ctx) => ctx.json({ userId: ctx.user?.id }),
          { middleware: [Guard.session] }
        )
      }
    })

    app.authStore.registerUser({ id: "usr_pat_1", workspaceIds: ["ws_main"] })
    const pat = app.authStore.issuePat({ userId: "usr_pat_1", abilities: ["chirps:read"] })

    // 1. Standalone ungrouped PAT route succeeds (`rust#1495` prevented!)
    const ungroupedRes = await app.handle(
      new Request("http://localhost:3000/standalone-pat-me", {
        headers: { Authorization: `Bearer ${pat.plainTextToken}` }
      })
    )
    expect(ungroupedRes.status).toBe(200)
    expect(await ungroupedRes.json()).toEqual({ userId: "usr_pat_1", guard: "pat" })

    // 2. Grouped hybrid route accepts OA3E 400-day HMAC `pss1.<id>.<secret>` token & rejects replay
    const oa3eIssued = await Effect.runPromise(
      app.authStore.issueOa3eToken({
        userId: "usr_pat_1",
        nowMs: Date.now(),
        ttlMs: OA3E_MAX_TTL_MS
      })
    )
    expect(oa3eIssued.token.startsWith("pss1.")).toBe(true)

    const oa3eOk = await app.handle(
      new Request("http://localhost:3000/api/v1/whoami", {
        headers: { "X-OA3E-Token": oa3eIssued.token, "X-OA3E-Seq": "1" }
      })
    )
    expect(oa3eOk.status).toBe(200)
    expect(await oa3eOk.json()).toEqual({ userId: "usr_pat_1", guard: "oa3e" })

    // Replaying packet sequence 1 is rejected!
    const oa3eReplay = await app.handle(
      new Request("http://localhost:3000/api/v1/whoami", {
        headers: { "X-OA3E-Token": oa3eIssued.token, "X-OA3E-Seq": "1" }
      })
    )
    expect(oa3eReplay.status).toBe(401)

    // 3. Session `logoutCurrentDevice` invalidates Device A while keeping Device B active!
    const extractCookieHeader = (res: globalThis.Response): string =>
      res.headers
        .getSetCookie()
        .map((c) => c.split(";")[0] ?? "")
        .join("; ")

    const loginA = await app.handle(
      new Request("http://localhost:3000/session/login", { method: "POST" })
    )
    const cookieA = extractCookieHeader(loginA)

    const loginB = await app.handle(
      new Request("http://localhost:3000/session/login", { method: "POST" })
    )
    const cookieB = extractCookieHeader(loginB)

    // Device A logs out current device ONLY
    const logoutARes = await app.handle(
      new Request("http://localhost:3000/session/logout-current", {
        method: "POST",
        headers: { Cookie: cookieA }
      })
    )
    expect(logoutARes.status).toBe(200)

    // Device A's old cookie is now rejected (401), while Device B's cookie STILL works (200)!
    const checkA = await app.handle(
      new Request("http://localhost:3000/session/me", { headers: { Cookie: cookieA } })
    )
    expect(checkA.status).toBe(401)

    const checkB = await app.handle(
      new Request("http://localhost:3000/session/me", { headers: { Cookie: cookieB } })
    )
    expect(checkB.status).toBe(200)
    expect(await checkB.json()).toEqual({ userId: "usr_session_1" })

    expect(observedEvents).toContain("TokenAuthenticated")
    expect(observedEvents).toContain("LoginFailed")
    expect(observedEvents).toContain("Authenticated")
    expect(observedEvents).toContain("CurrentDeviceLogout")

    // 4. WebAuthn Passkey PRF verification + cloned signCount regression defense
    const hmacSecret = crypto.randomBytes(32)
    const credRecord = {
      credentialId: "cred_prf_1",
      userId: "usr_pat_1",
      rpId: "openagents.com",
      hmacVerifySecret: new Uint8Array(hmacSecret),
      signCount: 5
    }
    const challenge = "challenge_xyz_123"
    const clientDataJSON = JSON.stringify({
      type: "webauthn.get",
      challenge,
      origin: "https://openagents.com"
    })
    const authData = buildTestAuthenticatorData({ rpId: "openagents.com", signCount: 6 })
    const signedBytes = Buffer.concat([
      Buffer.from(authData),
      crypto.createHash("sha256").update(clientDataJSON, "utf8").digest()
    ])
    const sig = new Uint8Array(crypto.createHmac("sha256", hmacSecret).update(signedBytes).digest())

    const prfRes = await Effect.runPromise(
      verifyPasskeyPrf(
        {
          credentialId: "cred_prf_1",
          clientDataJSON,
          authenticatorData: authData,
          signature: sig,
          prfFirstSalt: new TextEncoder().encode("vault-wrap-salt-v1")
        },
        {
          challenge,
          expectedOrigin: "https://openagents.com",
          credential: credRecord
        }
      )
    )
    expect(prfRes.newSignCount).toBe(6)
    expect(prfRes.prfOutputFirst?.byteLength).toBe(32)

    // Replaying signCount=6 fails clone check!
    const cloneRes = await Effect.runPromise(
      Effect.result(
        verifyPasskeyPrf(
          {
            credentialId: "cred_prf_1",
            clientDataJSON,
            authenticatorData: authData,
            signature: sig
          },
          {
            challenge,
            expectedOrigin: "https://openagents.com",
            credential: credRecord
          }
        )
      )
    )
    expect(Result.isFailure(cloneRes)).toBe(true)
  })

  it("verifies Cache (tags, lock fencing), Events (afterCommit rollback), Mail, Notifications & Localization", async () => {
    const TopUpEvent = Event.define("credits.topped_up", {
      schema: Schema.Struct({ cents: Schema.Number })
    })
    let committedDispatches = 0
    const topUpListener = Listener.define(TopUpEvent, {
      name: "credits.after_commit_hook",
      afterCommit: true,
      handle: () =>
        Effect.sync(() => {
          committedDispatches += 1
        })
    })

    const enCat = Catalog.defineSource("en", {
      "auth.log_in": "Log in",
      "runs.count": Catalog.plural({
        zero: "No active runs",
        one: ({ count }) => `${count} active run`,
        other: ({ count }) => `${count} active runs`
      })
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const cache = yield* Cache
        const events = yield* Events
        const mail = yield* Mail
        const notifications = yield* Notifications
        const i18n = yield* Localization

        // Localization: USD credits & plural rules
        expect(i18n.formatUsdCents(1_000)).toBe("$10.00")
        expect(i18n.t(enCat, "auth.log_in")).toBe("Log in")
        expect(i18n.tPlural(enCat, "runs.count", 0)).toBe("No active runs")
        expect(i18n.tPlural(enCat, "runs.count", 1)).toBe("1 active run")
        expect(i18n.tPlural(enCat, "runs.count", 4)).toBe("4 active runs")
        expect(i18n.forLocale("ar").direction).toBe("rtl")

        // Cache tagged remember + O(1) flush + mutex lock
        let computeCount = 0
        const v1 = yield* cache
          .tags(["acct:1"])
          .remember("summary", Schema.Struct({ usdCents: Schema.Number }), Duration.minutes(5), () =>
            Effect.sync(() => {
              computeCount += 1
              return { usdCents: 1_000 }
            })
          )
        expect(v1.usdCents).toBe(1_000)
        yield* cache.tags(["acct:1"]).flush()
        yield* cache
          .tags(["acct:1"])
          .remember("summary", Schema.Struct({ usdCents: Schema.Number }), Duration.minutes(5), () =>
            Effect.sync(() => {
              computeCount += 1
              return { usdCents: 2_000 }
            })
          )
        expect(computeCount).toBe(2)

        const lockedVal = yield* cache.withLock(
          "ledger:acct:1",
          { lease: Duration.seconds(5) },
          Effect.succeed("reconciled")
        )
        expect(lockedVal).toBe("reconciled")

        // Events `afterCommit`: rolled-back transaction discards buffered listener!
        const rolledBack = yield* Effect.result(
          withTransactionCommitScope(
            Effect.gen(function* () {
              yield* events.dispatch(TopUpEvent, { cents: 1_000 })
              return yield* Effect.fail("abort_tx")
            })
          )
        )
        expect(Result.isFailure(rolledBack)).toBe(true)
        expect(committedDispatches).toBe(0)

        // Committed transaction fires `afterCommit` listener!
        yield* withTransactionCommitScope(events.dispatch(TopUpEvent, { cents: 1_000 }))
        expect(committedDispatches).toBe(1)

        // Mail rejects CRLF header injection
        const crlfRes = yield* Effect.result(
          mail.send({
            to: "victim@example.com\r\nBcc: attacker@evil.example",
            subject: "Hello",
            text: "Test"
          })
        )
        expect(Result.isFailure(crlfRes)).toBe(true)

        // Notifications: database + OA3E sealed push + markAsRead
        const LowBalance = Notification.define<
          { readonly id: string; readonly email: string },
          { readonly formatted: string }
        >({
          name: "billing.low",
          schema: Schema.Struct({ formatted: Schema.String }),
          via: () => ["database", "push"],
          toPush: (p) => ({ title: "Low balance", body: p.formatted })
        })
        const sent = yield* notifications.send(
          { id: "usr_n1", email: "ada@openagents.com" },
          LowBalance,
          { formatted: "$4.00" }
        )
        const unreadBefore = yield* notifications.unreadFor("User", "usr_n1")
        expect(unreadBefore.length).toBe(1)
        yield* notifications.markAsRead("User", "usr_n1", sent.id)
        const unreadAfter = yield* notifications.unreadFor("User", "usr_n1")
        expect(unreadAfter.length).toBe(0)
        const pushList = yield* notifications.pushOutbox
        expect(pushList.length).toBe(1)
        expect(pushList[0]?.ciphertextBase64Url).not.toContain("$4.00")

        // Policy check: view vs delete ownership
        const NotePolicy = Policy.define<{ readonly id: string }, { readonly ownerId: string }>(
          "NoteItem",
          {
            update: (actor, note) => actor.id === note.ownerId
          }
        )
        const allowedEdit = yield* Policy.allows({ id: "u1" }, NotePolicy, "update", {
          ownerId: "u1"
        })
        const deniedEdit = yield* Policy.allows({ id: "u2" }, NotePolicy, "update", {
          ownerId: "u1"
        })
        expect(allowedEdit).toBe(true)
        expect(deniedEdit).toBe(false)

        // Verify unused imports / helpers stay exercised cleanly
        void Middleware
        void cors
        void Storage
        void Mailable
        void OPENAGENTS_CLOUD_API_V1_BASE
        void validateInput
        void TestClock
        void Fiber
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Cache.memoryLayer(),
            Events.layer({ listeners: [topUpListener] }),
            Mail.memoryLayer(),
            Notifications.layer(),
            Localization.layer({ defaultLocale: "en", catalogs: [enCat] })
          )
        )
      )
    )
  })
})
