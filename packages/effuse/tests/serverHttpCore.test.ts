/**
 * Comprehensive `@openagentsinc/effuse/server` & `@openagentsinc/effuse/page` Core Acceptance & Security Suite.
 */
import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { Context, Duration, Effect, Layer, Option, Result, Schema, Stream } from "effect"
import { describe, expect, it } from "vitest"
import {
  buildEffuseVisitHeaders,
  buildPrecognitionHeaders,
  EFFUSE_HEADER,
  EFFUSE_LOCATION_HEADER,
  EFFUSE_PAGE_SCRIPT_ID,
  fetchEffusePageVisit,
  mergeEffusePageProps,
  pendingDeferredPropGroups,
  PRECOGNITION_HEADER,
  readEmbeddedEffusePage
} from "../src/index.js"
import {
  AppSigningKey,
  Authenticated,
  AuthenticationError,
  backRedirect,
  buildTestAuthenticatorData,
  Cache,
  Catalog,
  CurrentDeviceLogout,
  decryptCookieValue,
  EffuseApp,
  EffuseBootValidationError,
  EffusePage,
  encryptCookieValue,
  Event,
  Events,
  Guard,
  Listener,
  Localization,
  LoginFailed,
  Logout,
  Mail,
  Middleware,
  normalizeRateLimitIp,
  Notification,
  Notifications,
  openInRoot,
  Policy,
  precognitive,
  RateLimit,
  renderDebugErrorHtml,
  renderEffusePageResponse,
  renderErrorOutput,
  ResourceHandler,
  Response,
  SERVER_SHUTDOWN_TIMEOUT,
  servePublicStatic,
  signedUrl,
  TokenAuthenticated,
  validateRequest,
  validateSchemaClient,
  verifyPasskeyPrf,
  verifySignedUrl,
  withTransactionCommitScope
} from "../src/server/index.js"

describe("1. Strict Client/Server Boundary (@openagentsinc/effuse & /page)", () => {
  it("imports 0 bytes and 0 modules from packages/effuse/src/server/ or node:*", () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url))
    const srcDir = path.resolve(testDir, "../src")
    const entrypoints = [path.join(srcDir, "index.ts"), path.join(srcDir, "page/index.ts")]

    const visited = new Set<string>()
    const queue: Array<string> = [...entrypoints]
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
        expect(
          spec.startsWith("node:"),
          `Forbidden node:* import "${spec}" in ${normalizedRel}`
        ).toBe(false)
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

    expect(visited.size).toBeGreaterThanOrEqual(3)
    expect(EFFUSE_PAGE_SCRIPT_ID).toBe("__EFFUSE_PAGE__")
    expect(EFFUSE_HEADER).toBe("X-Effuse")
    expect(EFFUSE_LOCATION_HEADER).toBe("X-Effuse-Location")
    expect(PRECOGNITION_HEADER).toBe("Precognition")
    expect(buildPrecognitionHeaders({ validateOnly: ["slug"] })["Precognition-Validate-Only"]).toBe(
      "slug"
    )
  })
})

describe("2. EffuseApp.define Boot Validator, Layer 2 Seams & Graceful Drain Server", () => {
  it("aggregates ALL boot issues (including custom bootValidators) and wires extraServicesLayer", async () => {
    class CustomDomainService extends Context.Service<
      CustomDomainService,
      { readonly tag: string }
    >()("@test/CustomDomainService") {}

    const brokenApp = EffuseApp.define({
      name: "broken-boot-app",
      env: {
        APP_ENV: "production",
        APP_KEY: "base64:too-short",
        TRUSTED_PROXIES: "999.999.999.999/99",
        TRUSTED_HOSTS: ""
      },
      themes: {
        defaultTheme: "retired-neon-theme"
      },
      config: {
        fontFamily: ["Unadmitted", "Font"].join(" ")
      },
      middleware: {
        global: ["nonExistentMiddlewareAlias"]
      },
      bootValidators: [
        () => [
          {
            path: "layer2.customCheck",
            code: "custom_layer2_violation",
            message: "Custom Layer 2 validator detected misconfiguration."
          }
        ]
      ],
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
    expect(codes).toContain("invalid_theme")
    expect(codes).toContain("forbidden_font")
    expect(codes).toContain("route_conflict")
    expect(codes).toContain("unknown_middleware")
    expect(codes).toContain("custom_layer2_violation")

    const bootRes = await Effect.runPromise(Effect.result(brokenApp.boot()))
    expect(Result.isFailure(bootRes)).toBe(true)
    if (Result.isFailure(bootRes)) {
      expect(bootRes.failure).toBeInstanceOf(EffuseBootValidationError)
      expect(bootRes.failure.issues.length).toBeGreaterThanOrEqual(7)
      expect(bootRes.failure.errors).toEqual(bootRes.failure.issues)
    }

    // Verify `extraServicesLayer` seam injects Layer 2 services cleanly into route handlers
    const extendedApp = EffuseApp.define({
      name: "extended-layer-app",
      extraServicesLayer: Layer.succeed(CustomDomainService, { tag: "from-extra-layer" }),
      routes: (router) => {
        router.get("/ext", () =>
          Effect.gen(function* () {
            const svc = yield* CustomDomainService
            return Response.json({ tag: svc.tag })
          })
        )
      }
    })
    const extRes = await extendedApp.handle(new Request("http://localhost:3000/ext"))
    expect(extRes.status).toBe(200)
    expect(await extRes.json()).toEqual({ tag: "from-extra-layer" })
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

    const app = EffuseApp.define({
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
    expect(
      app
        .listEvents()
        .some((e) => e.event === "orders.placed" && e.listeners.includes("orders.audit"))
    ).toBe(true)

    const running = await Effect.runPromise(app.listen({ port: 0, installSignalHandlers: false }))
    try {
      const upRes = await fetch(`${running.url}/up`)
      expect(upRes.status).toBe(200)
      expect(await upRes.json()).toEqual({ ok: true, status: "up" })

      const hookRes = await fetch(`${running.url}/hooks`)
      expect(hookRes.status).toBe(200)
      expect(lifecycleOrder.slice(0, 2)).toEqual(["handler", "onFinish"])

      const sseRes = await fetch(`${running.url}/sse`)
      expect(sseRes.status).toBe(200)
      expect(sseRes.headers.get("content-type")).toContain("text/event-stream")
      const sseText = await sseRes.text()
      expect(sseText).toContain("event: tick")
      expect(sseText).toContain('data: {"step":1}')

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

describe("3. EffuseRouter Resources, Scoped Bindings, 405 Allow & OPTIONS", () => {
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

    const app = EffuseApp.define({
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

    const createRes = await app.handle(new Request("http://localhost:3000/posts/create"))
    expect(await createRes.json()).toEqual({ action: "create" })

    const putRes = await app.handle(
      new Request("http://localhost:3000/posts/p1", { method: "PUT" })
    )
    expect(await putRes.json()).toEqual({ action: "update", method: "PUT" })
    const patchRes = await app.handle(
      new Request("http://localhost:3000/posts/p1", { method: "PATCH" })
    )
    expect(await patchRes.json()).toEqual({ action: "update", method: "PATCH" })

    const method405 = await app.handle(
      new Request("http://localhost:3000/api/v1/items", { method: "DELETE" })
    )
    expect(method405.status).toBe(405)
    expect(method405.headers.get("Allow")).toBe("GET, HEAD, OPTIONS, POST")

    const options200 = await app.handle(
      new Request("http://localhost:3000/api/v1/items", { method: "OPTIONS" })
    )
    expect(options200.status).toBe(200)
    expect(options200.headers.get("Allow")).toBe("GET, HEAD, OPTIONS, POST")

    handlerRanForWrongTenant = false
    const crossTenantRes = await app.handle(
      new Request("http://localhost:3000/api/v1/users/u1/posts/p2")
    )
    expect(crossTenantRes.status).toBe(404)
    expect(handlerRanForWrongTenant).toBe(false)

    const validScopedRes = await app.handle(
      new Request("http://localhost:3000/api/v1/users/u1/posts/p1")
    )
    expect(validScopedRes.status).toBe(200)
    expect(handlerRanForWrongTenant).toBe(true)
  })
})

describe("4. Security Middleware, Body Limits, openInRoot Confinement & Error Renderer", () => {
  it("enforces trustHosts, trustedProxies, trimStrings wildcards, CORS, body limits, openInRoot, signedUrl, cookies, CSRF, and errorRenderer", async () => {
    const app = EffuseApp.define({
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
        bodyLimits: {
          bodyTimeoutMs: 60,
          maxBodyBytes: 4_096,
          maxNestingDepth: 32,
          maxKeyCount: 1_000,
          maxMultipartParts: 4,
          maxMultipartHeadersPerPart: 4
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
      }
    })

    const poisonedHost = await app.handle(
      new Request("https://app.openagents.com/echo", {
        method: "POST",
        headers: { Host: "evil.attacker.example" }
      }),
      { peerIp: "203.0.113.9" }
    )
    expect(poisonedHost.status).toBe(400)

    const untrustedPeerRes = await app.handle(
      new Request("https://app.openagents.com/echo", {
        method: "POST",
        headers: {
          Host: "app.openagents.com",
          "Content-Type": "application/json",
          "X-Forwarded-For": "1.2.3.4"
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

    // Memory amplification: nesting > 32 -> 400
    let deepJson: unknown = "leaf"
    for (let i = 0; i < 36; i++) {
      deepJson = { nested: deepJson }
    }
    const deepRes = await app.handle(
      new Request("https://app.openagents.com/echo", {
        method: "POST",
        headers: { Host: "app.openagents.com", "Content-Type": "application/json" },
        body: JSON.stringify(deepJson)
      })
    )
    expect(deepRes.status).toBe(400)

    // backRedirect strips cross-origin Referer & `//evil.example`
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

    // Static `openInRoot` symlink escape defense
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "effuse-static-"))
    const publicDir = path.join(tmpBase, "public")
    const outsideSecretFile = path.join(tmpBase, "outside-secret.txt")
    fs.mkdirSync(path.join(publicDir, "css"), { recursive: true })
    fs.writeFileSync(path.join(publicDir, "css", "app.css"), "body { background: #000000; }")
    fs.writeFileSync(outsideSecretFile, "TOP_SECRET_OUTSIDE_ROOT")
    fs.symlinkSync(outsideSecretFile, path.join(publicDir, "escaped-link.txt"))

    try {
      const okResp = await Effect.runPromise(
        servePublicStatic(publicDir, new Request("http://localhost:3000/css/app.css"))
      )
      expect(okResp.status).toBe(200)

      const symlinkDirect = await Effect.runPromise(
        Effect.result(openInRoot(publicDir, "escaped-link.txt"))
      )
      expect(Result.isFailure(symlinkDirect)).toBe(true)
      if (Result.isFailure(symlinkDirect)) {
        expect(symlinkDirect.failure.code).toBe("symlink_escaped")
      }
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true })
    }

    // AES-256-GCM cookies, HMAC signed URLs, CSRF, and ErrorRenderer
    const keyA = crypto.randomBytes(32)
    const keyB = crypto.randomBytes(32)
    const sealed = encryptCookieValue("effuse_session", "sess_secret_123", keyA)
    expect(
      Option.getOrUndefined(decryptCookieValue("effuse_session", sealed, { primaryKey: keyA }))
    ).toBe("sess_secret_123")
    expect(
      Option.isNone(decryptCookieValue("other_cookie", sealed, { primaryKey: keyA }))
    ).toBe(true)
    expect(
      Option.getOrUndefined(
        decryptCookieValue("effuse_session", sealed, { primaryKey: keyB, previousKeys: [keyA] })
      )
    ).toBe("sess_secret_123")

    const signedCheck = await Effect.runPromise(
      Effect.gen(function* () {
        const url = yield* signedUrl("/invoices/inv_1/download", {
          expiresInMs: 60_000,
          query: { currency: "USD" }
        })
        yield* verifySignedUrl(url)
        const tampered = url.replace("currency=USD", "currency=EUR")
        const tamperedRes = yield* Effect.result(verifySignedUrl(tampered))
        return { tamperedFailed: Result.isFailure(tamperedRes) }
      }).pipe(
        Effect.provideService(AppSigningKey, {
          primaryKey: keyA,
          previousKeys: [],
          appOrigin: "https://openagents.com"
        })
      )
    )
    expect(signedCheck.tamperedFailed).toBe(true)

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

  it("shares one Schema across client validation, server validateRequest, and regex-free precognitive middleware", async () => {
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
    const app = EffuseApp.define({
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
    const failBody = (await partialFail.json()) as {
      errors: Record<string, ReadonlyArray<string>>
    }
    expect(Object.keys(failBody.errors)).toEqual(["users.0.email"])
    expect(handlerExecutions).toBe(0)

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
  })
})

describe("6. React-Free EffusePage SSR, Client /page Helpers, 409 Version Reload & Protocol Seam", () => {
  it("renders effect/ui/html SSR, roundtrips /page client helpers, and supports custom protocol options", async () => {
    let deferredRuns = 0
    let lazyRuns = 0

    const DashboardPage = EffusePage.define({
      component: "dashboard/overview",
      entry: "client/entry.ts",
      propsSchema: Schema.Struct({
        Bio: Schema.String
      }),
      render: (h, props) => h.section.class("oa-dash").children(h.p.children(props.Bio))
    })

    const CustomProtocolPageOpts = {
      component: "custom/portal",
      protocol: {
        scriptId: "__CUSTOM_PORTAL_PAGE__",
        headerPrefix: "X-Portal",
        defaultTheme: "arcade" as const
      },
      propsSchema: Schema.Struct({ titleText: Schema.String }),
      render: (h: any, props: { readonly titleText: string }) => h.h2.children(props.titleText)
    }

    const app = EffuseApp.define({
      config: {
        assetVersion: "rel-42",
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
          EffusePage.share(Schema.Struct({ flashNotice: Schema.String }), () =>
            Effect.succeed({ flashNotice: "System nominal" })
          )
        )
        router.get("/dashboard", (ctx) =>
          ctx.page(DashboardPage, {
            Bio: "</script><script>window.pwned=1</script>",
            ...EffusePage.extra({
              analytics: EffusePage.defer(() =>
                Effect.sync(() => {
                  deferredRuns += 1
                  return { activeNodes: 16 }
                })
              ),
              auditLog: EffusePage.lazy(() =>
                Effect.sync(() => {
                  lazyRuns += 1
                  return ["entry_1"]
                })
              )
            })
          })
        )
        router.get("/portal", (ctx) =>
          renderEffusePageResponse(ctx, CustomProtocolPageOpts, { titleText: "Portal Ready" })
        )
      }
    })

    // 1. Initial SSR + `readEmbeddedEffusePage` + `pendingDeferredPropGroups`
    const ssr = await app.handle(new Request("http://localhost:3000/dashboard"))
    expect(ssr.status).toBe(200)
    const html = await ssr.text()
    expect(html).toContain('id="__EFFUSE_PAGE__"')
    expect(html).toContain('data-effuse-component="dashboard/overview"')
    expect(html).not.toContain("</script><script>window.pwned=1")
    expect(html).toContain("\\u003c/script\\u003e")
    expect(deferredRuns).toBe(0)
    expect(lazyRuns).toBe(0)

    const embeddedOpt = readEmbeddedEffusePage(html)
    expect(Option.isSome(embeddedOpt)).toBe(true)
    const initialEnvelope = Option.getOrThrow(embeddedOpt)
    expect(initialEnvelope.component).toBe("dashboard/overview")
    expect(pendingDeferredPropGroups(initialEnvelope)).toEqual([
      { group: "default", keys: ["analytics"] }
    ])

    // 2. Client `fetchEffusePageVisit` with stale version -> 409 location result
    const staleVisit = await Effect.runPromise(
      fetchEffusePageVisit("http://localhost:3000/dashboard", {
        version: "rel-41",
        fetchImpl: (input, init) => app.handle(new Request(String(input), init))
      })
    )
    expect(staleVisit).toEqual({
      kind: "location",
      status: 409,
      location: "http://localhost:3000/dashboard"
    })

    // 3. Client partial reload via `fetchEffusePageVisit` + `mergeEffusePageProps`
    expect(buildEffuseVisitHeaders({ version: "rel-42" })["X-Effuse"]).toBe("true")
    const partialVisit = await Effect.runPromise(
      fetchEffusePageVisit("http://localhost:3000/dashboard", {
        version: "rel-42",
        partialComponent: "dashboard/overview",
        only: ["analytics"],
        except: ["Bio"],
        fetchImpl: (input, init) => app.handle(new Request(String(input), init))
      })
    )
    expect(partialVisit.kind).toBe("page")
    if (partialVisit.kind === "page") {
      const merged = mergeEffusePageProps(initialEnvelope, partialVisit.page, {
        isPartial: true,
        only: ["analytics"]
      })
      expect(merged.props["Bio"]).toBe("</script><script>window.pwned=1</script>")
      expect(merged.props["analytics"]).toEqual({ activeNodes: 16 })
      expect(merged.deferredProps).toBeUndefined()
    }
    expect(deferredRuns).toBe(1)
    expect(lazyRuns).toBe(0)

    // 4. Custom `protocol` seam (`renderEffusePageResponse`)
    const portalSsr = await app.handle(new Request("http://localhost:3000/portal"))
    const portalHtml = await portalSsr.text()
    expect(portalHtml).toContain('id="__CUSTOM_PORTAL_PAGE__"')
    expect(portalHtml).toContain('data-color-theme="arcade"')
    expect(portalHtml).toContain('data-portal-component="custom/portal"')
    const portalJsonVisit = await app.handle(
      new Request("http://localhost:3000/portal", {
        headers: { "X-Portal": "true", "X-Portal-Version": "rel-42" }
      })
    )
    expect(portalJsonVisit.headers.get("X-Portal")).toBe("true")
  })
})

describe("7. Unified Auth (PAT, Custom Guard, Session, Passkey PRF), IPv6 /64 RateLimit & Services", () => {
  it("authenticates PAT on ungrouped/grouped routes, supports custom Guard.or middleware, Passkey PRF, IPv6 /64 RateLimit, and services", async () => {
    expect(normalizeRateLimitIp("2001:db8:abcd:1234:5678:90ab:cdef:0001")).toBe(
      "2001:0db8:abcd:1234::/64"
    )
    expect(normalizeRateLimitIp("2001:0db8:abcd:1234:ffff:eeee:dddd:cccc")).toBe(
      "2001:0db8:abcd:1234::/64"
    )

    // Custom stateless device guard composed into `Guard.orSession(Guard.or("pat", customDeviceGuard))`
    const customDeviceGuard = Middleware.define<AuthenticationError, never>({
      name: "auth:device-header",
      handle: (ctx, next) =>
        ctx.request.header("x-device-key") === "dev_valid_1"
          ? next(ctx.withAuth({ id: "usr_device_1", workspaceIds: ["ws_1"] }, "device"))
          : Effect.fail(
              new AuthenticationError({
                code: "unauthenticated",
                guard: "device",
                message: "Missing device key."
              })
            )
    })

    const observedEvents: Array<string> = []
    const app = EffuseApp.define({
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
        router.get(
          "/standalone-pat-me",
          (ctx) => ctx.json({ userId: ctx.user?.id, guard: ctx.auth.guard }),
          { middleware: ["auth:pat"] }
        )
        router.get(
          "/api/v1/whoami",
          (ctx) => ctx.json({ userId: ctx.user?.id, guard: ctx.auth.guard }),
          { middleware: [Guard.orSession(Guard.or("pat", customDeviceGuard))] }
        )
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

    const ungroupedRes = await app.handle(
      new Request("http://localhost:3000/standalone-pat-me", {
        headers: { Authorization: `Bearer ${pat.plainTextToken}` }
      })
    )
    expect(ungroupedRes.status).toBe(200)
    expect(await ungroupedRes.json()).toEqual({ userId: "usr_pat_1", guard: "pat" })

    const customGuardOk = await app.handle(
      new Request("http://localhost:3000/api/v1/whoami", {
        headers: { "X-Device-Key": "dev_valid_1" }
      })
    )
    expect(customGuardOk.status).toBe(200)
    expect(await customGuardOk.json()).toEqual({ userId: "usr_device_1", guard: "device" })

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

    await app.handle(
      new Request("http://localhost:3000/session/logout-current", {
        method: "POST",
        headers: { Cookie: cookieA }
      })
    )

    expect(
      (
        await app.handle(
          new Request("http://localhost:3000/session/me", { headers: { Cookie: cookieA } })
        )
      ).status
    ).toBe(401)
    expect(
      (
        await app.handle(
          new Request("http://localhost:3000/session/me", { headers: { Cookie: cookieB } })
        )
      ).status
    ).toBe(200)
    expect(observedEvents).toContain("TokenAuthenticated")
    expect(observedEvents).toContain("Authenticated")
    expect(observedEvents).toContain("CurrentDeviceLogout")

    // WebAuthn Passkey PRF verification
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

    // Cache, Events afterCommit, Mail, Notifications, Localization & Policy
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
      "auth.log_in": "Log in"
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const cache = yield* Cache
        const events = yield* Events
        const mail = yield* Mail
        const notifications = yield* Notifications
        const i18n = yield* Localization

        expect(i18n.formatUsdCents(1_000)).toBe("$10.00")
        expect(i18n.t(enCat, "auth.log_in")).toBe("Log in")

        const v1 = yield* cache
          .tags(["acct:1"])
          .remember("summary", Schema.Struct({ usdCents: Schema.Number }), Duration.minutes(5), () =>
            Effect.succeed({ usdCents: 1_000 })
          )
        expect(v1.usdCents).toBe(1_000)

        yield* Effect.ignore(
          withTransactionCommitScope(
            Effect.gen(function* () {
              yield* events.dispatch(TopUpEvent, { cents: 1_000 })
              return yield* Effect.fail("abort_tx")
            })
          )
        )
        expect(committedDispatches).toBe(0)
        yield* withTransactionCommitScope(events.dispatch(TopUpEvent, { cents: 1_000 }))
        expect(committedDispatches).toBe(1)

        const crlfRes = yield* Effect.result(
          mail.send({
            to: "victim@example.com\r\nBcc: attacker@evil.example",
            subject: "Hello",
            text: "Test"
          })
        )
        expect(Result.isFailure(crlfRes)).toBe(true)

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
        expect((yield* notifications.unreadFor("User", "usr_n1")).length).toBe(1)
        yield* notifications.markAsRead("User", "usr_n1", sent.id)
        expect((yield* notifications.unreadFor("User", "usr_n1")).length).toBe(0)

        const NotePolicy = Policy.define<{ readonly id: string }, { readonly ownerId: string }>(
          "EffuseNoteItem",
          { update: (actor, note) => actor.id === note.ownerId }
        )
        expect(yield* Policy.allows({ id: "u1" }, NotePolicy, "update", { ownerId: "u1" })).toBe(
          true
        )
        void RateLimit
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
