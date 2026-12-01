import { Spec } from "@confect/core"
import { TestConfect as TestConfect_ } from "@confect/test"
import { describe, expect, expectTypeOf, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { vi } from "vitest"
import * as authRateLimitsConvex from "../../convex/authRateLimits"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import confectSpec from "../../confect/_generated/spec"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { ConvexAdminError, type ConvexAdminClientApi } from "../server/ConvexAdminClient.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import {
  AuthRateLimitStore,
  type AuthRateLimitStoreApi
} from "../server/RateLimitService.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import {
  WorkOSError,
  WorkOSService,
  type WorkOSServiceApi,
  type WorkOSUserProfile
} from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const convexModules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeConfectTestLayer = () =>
  TestConfect_.layer(confectSchema, convexSchema, convexModules)

const makeConvexClientFromTestConfect = (c: {
  readonly query: (ref: any, args?: any) => Effect.Effect<any, any>
  readonly mutation: (ref: any, args?: any) => Effect.Effect<any, any>
}): ConvexAdminClientApi => {
  const resolveRef = (refPath: string): any => {
    const [mod, fn] = refPath.split(":")
    const group = (refs.internal as Record<string, Record<string, unknown>>)[mod ?? ""]
    if (!group || !(fn && fn in group)) {
      throw new ConvexAdminError(`Unknown internal ref ${refPath}`, 404)
    }
    return group[fn]
  }
  const mapErr = (err: unknown) =>
    err instanceof ConvexAdminError ? err : new ConvexAdminError(String(err), 500)

  return {
    url: "http://test-confect.local",
    query: (refPath, args) =>
      c.query(resolveRef(refPath), args ?? {}).pipe(Effect.mapError(mapErr)),
    mutation: (refPath, args) =>
      c.mutation(resolveRef(refPath), args ?? {}).pipe(Effect.mapError(mapErr)),
    action: () => Effect.fail(new ConvexAdminError("action not supported in test bridge", 501)),
    watchDesktopExec: () => Effect.succeed(null)
  }
}

const makeTestWorkOS = (overrides?: Partial<WorkOSServiceApi>): WorkOSServiceApi => ({
  ...WorkOSService.makeDisabled(),
  enabled: true,
  clientId: "client_test_otp",
  startMagicAuth: ({ email }) => Effect.succeed({ id: "magic_1", email }),
  verifyMagicAuth: ({ email, code }) =>
    code === "654321"
      ? Effect.succeed({
          id: "user_otp_ok",
          email,
          firstName: "Alice",
          lastName: "Tester",
          profilePictureUrl: null,
          organizationId: null
        })
      : Effect.fail(new WorkOSError("Invalid verification code.", 400, "invalid_code")),
  ...overrides
})

const makeMagicHandler = (opts: {
  readonly workos: WorkOSServiceApi
  readonly authRateLimitStore: AuthRateLimitStoreApi
}) => {
  const layer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
    Layer.provide(
      SessionHub.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(
              Auth,
              Auth.make({
                mode: "required",
                sessionSecret: "otp-rate-limit-test-secret-32-bytes!!",
                apiTokens: new Map(),
                defaultDevAccount: "acct_dev"
              })
            ),
            SessionEventStore.layerMemory,
            EnvironmentStore.layerMemory,
            Layer.succeed(WorkOSService, opts.workos),
            Layer.succeed(AuthRateLimitStore, opts.authRateLimitStore),
            WorkerBackend.layerUnattached(),
            WorkspaceService.layerFromEnv
          )
        )
      )
    ),
    Layer.provide(HttpServer.layerServices)
  )
  return HttpRouter.toWebHandler(layer)
}

describe("Issue #14215: Distributed Convex authRateLimits + WorkOS Magic Auth Timeout", () => {
  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "strictly server-internal Convex authRateLimits exposure",
    (test) => {
      test.effect("exposes zero public functions for authRateLimits", () =>
        Effect.sync(() => {
          expectTypeOf<
            "authRateLimits" extends keyof typeof refs.public ? true : false
          >().toEqualTypeOf<false>()
          expect("authRateLimits" in refs.internal).toBe(true)

          const specGroups = Spec.groups(confectSpec)
          const specFns = Object.values(specGroups.authRateLimits.functions) as Array<{
            readonly functionVisibility?: string
          }>
          expect(specFns.length).toBeGreaterThanOrEqual(4)
          for (const fnSpec of specFns) {
            expect(fnSpec.functionVisibility).toBe("internal")
          }

          const exportedFns = Object.entries(authRateLimitsConvex)
          expect(exportedFns.length).toBeGreaterThanOrEqual(4)
          for (const [name, fn] of exportedFns) {
            const meta = fn as { readonly isInternal?: boolean; readonly isPublic?: boolean }
            expect(meta.isInternal, `${name} must be strictly internal`).toBe(true)
            expect(meta.isPublic, `${name} must not be public`).not.toBe(true)
          }
        })
      )
    }
  )

  it.live(
    "enforces 5/10m magic/start cap and 15/hr failed-verify lockout across cold starts without resetting on magic/start",
    () =>
      Effect.gen(function*() {
        vi.useFakeTimers()
        try {
          let nowMs = Date.UTC(2026, 11, 1, 10, 0, 0)
          vi.setSystemTime(nowMs)

          const c = yield* TestConfect
          const client = makeConvexClientFromTestConfect(c)
          let workosStartCalls = 0
          let workosVerifyCalls = 0

          const workos = makeTestWorkOS({
            startMagicAuth: ({ email }) => {
              workosStartCalls += 1
              return Effect.succeed({ id: `magic_${workosStartCalls}`, email })
            },
            verifyMagicAuth: ({ email, code }) => {
              workosVerifyCalls += 1
              if (code === "654321") {
                return Effect.succeed({
                  id: "user_ok",
                  email,
                  firstName: "Alice",
                  lastName: null,
                  profilePictureUrl: null,
                  organizationId: null
                })
              }
              return Effect.fail(new WorkOSError("Invalid verification code.", 400, "invalid_code"))
            }
          })

          // Two separate cold-start server instances sharing ONLY Convex (zero shared RAM)
          const instanceA = makeMagicHandler({
            workos,
            authRateLimitStore: AuthRateLimitStore.makeConvex({ client, now: () => nowMs })
          })
          const instanceB = makeMagicHandler({
            workos,
            authRateLimitStore: AuthRateLimitStore.makeConvex({ client, now: () => nowMs })
          })

          try {
            // 1. magic/start caps at 5 sends per 600s across separate instances BEFORE calling WorkOS
            for (let i = 0; i < 5; i++) {
              const target = i % 2 === 0 ? instanceA.handler : instanceB.handler
              const res = yield* Effect.promise(() =>
                target(
                  new Request("https://openagents.com/api/auth/workos/magic/start", {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ email: "StartCap@OpenAgents.com" })
                  })
                )
              )
              expect(res.status).toBe(200)
            }
            expect(workosStartCalls).toBe(5)

            const blockedStart = yield* Effect.promise(() =>
              instanceB.handler(
                new Request("https://openagents.com/api/auth/workos/magic/start", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ email: "startcap@openagents.com" })
                })
              )
            )
            expect(blockedStart.status).toBe(429)
            expect(blockedStart.headers.get("content-type")).toContain("application/problem+json")
            expect(Number(blockedStart.headers.get("retry-after"))).toBeGreaterThan(0)
            expect(blockedStart.headers.get("ratelimit-policy")).toBe(
              '"auth-magic-start-email";q=5;w=600'
            )
            expect(workosStartCalls).toBe(5) // Strictly blocked BEFORE WorkOS

            // 2. Durable 15 failed verifies / 3600s across 3 separate 10m windows & cold starts
            const targetEmail = "lockout@openagents.com"
            for (let wave = 0; wave < 3; wave++) {
              // Calling magic/start before or between waves must NEVER reset failed-verify counters
              const resend = yield* Effect.promise(() =>
                instanceA.handler(
                  new Request("https://openagents.com/api/auth/workos/magic/start", {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ email: targetEmail })
                  })
                )
              )
              expect(resend.status).toBe(200)

              for (let attempt = 0; attempt < 5; attempt++) {
                const target = (wave + attempt) % 2 === 0 ? instanceA.handler : instanceB.handler
                const bad = yield* Effect.promise(() =>
                  target(
                    new Request("https://openagents.com/api/auth/workos/magic/verify", {
                      method: "POST",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({ email: targetEmail, code: "000000" })
                    })
                  )
                )
                expect(bad.status).toBe(400)
              }

              // 6th attempt in same 10m wave hits 429 BEFORE calling WorkOS
              const beforeCalls = workosVerifyCalls
              const shortLocked = yield* Effect.promise(() =>
                instanceB.handler(
                  new Request("https://openagents.com/api/auth/workos/magic/verify", {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ email: targetEmail, code: "654321" })
                  })
                )
              )
              expect(shortLocked.status).toBe(429)
              expect(shortLocked.headers.get("content-type")).toContain("application/problem+json")
              expect(Number(shortLocked.headers.get("retry-after"))).toBeGreaterThan(0)
              expect(workosVerifyCalls).toBe(beforeCalls)

              // Advance past the 10-minute window (still well inside 1-hour window)
              nowMs += 601_000
              vi.setSystemTime(nowMs)
            }

            // Now 15 failures have been recorded within 30 minutes. Even though the 10m window
            // expired AND we issue a fresh magic/start resend, the 1-hour lockout MUST hold!
            const resendAfter15 = yield* Effect.promise(() =>
              instanceA.handler(
                new Request("https://openagents.com/api/auth/workos/magic/start", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ email: targetEmail })
                })
              )
            )
            expect(resendAfter15.status).toBe(200)

            const callsBeforeHourlyBlock = workosVerifyCalls
            const hourlyLocked = yield* Effect.promise(() =>
              instanceB.handler(
                new Request("https://openagents.com/api/auth/workos/magic/verify", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ email: targetEmail, code: "654321" })
                })
              )
            )
            expect(hourlyLocked.status).toBe(429)
            expect(hourlyLocked.headers.get("content-type")).toContain("application/problem+json")
            expect(hourlyLocked.headers.get("ratelimit-policy")).toBe(
              '"auth-magic-verify-email-1h";q=15;w=3600'
            )
            expect(Number(hourlyLocked.headers.get("retry-after"))).toBeGreaterThan(600)
            expect(workosVerifyCalls).toBe(callsBeforeHourlyBlock)

            // 3. Successful verify clears failure budget for a clean user
            const okEmail = "gooduser@openagents.com"
            for (let i = 0; i < 2; i++) {
              const bad = yield* Effect.promise(() =>
                instanceA.handler(
                  new Request("https://openagents.com/api/auth/workos/magic/verify", {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ email: okEmail, code: "111111" })
                  })
                )
              )
              expect(bad.status).toBe(400)
            }
            const okRes = yield* Effect.promise(() =>
              instanceB.handler(
                new Request("https://openagents.com/api/auth/workos/magic/verify", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ email: okEmail, code: "654321" })
                })
              )
            )
            expect(okRes.status).toBe(200)
          } finally {
            yield* Effect.promise(() => Promise.all([instanceA.dispose(), instanceB.dispose()]))
          }
        } finally {
          vi.useRealTimers()
        }
      }).pipe(Effect.provide(makeConfectTestLayer()))
  )

  it("bounds stalled workos.startMagicAuth and verifyMagicAuth with hard timeout -> 504 without penalizing OTP failure count", async () => {
    const prevTimeout = process.env["OA_WORKOS_MAGIC_TIMEOUT_MS"]
    process.env["OA_WORKOS_MAGIC_TIMEOUT_MS"] = "35"
    let startSignalAborted = false
    let verifySignalAborted = false
    let verifyShouldHang = true

    const stallingWorkOS = makeTestWorkOS({
      startMagicAuth: ({ signal }) =>
        Effect.tryPromise({
          try: () =>
            new Promise<{ readonly id: string; readonly email: string }>((_resolve, reject) => {
              signal?.addEventListener("abort", () => {
                startSignalAborted = true
                reject(new Error("aborted"))
              })
            }),
          catch: () => new WorkOSError("aborted", 502, "aborted")
        }),
      verifyMagicAuth: ({ email, code, signal }) => {
        if (!verifyShouldHang) {
          return Effect.succeed({
            id: "user_after_timeout",
            email,
            firstName: "Recovered",
            lastName: null,
            profilePictureUrl: null,
            organizationId: null
          })
        }
        return Effect.tryPromise({
          try: () =>
            new Promise<WorkOSUserProfile>((_resolve, reject) => {
              signal?.addEventListener("abort", () => {
                verifySignalAborted = true
                reject(new Error(`aborted:${code}`))
              })
            }),
          catch: () => new WorkOSError("aborted", 502, "aborted")
        })
      }
    })

    const { handler, dispose } = makeMagicHandler({
      workos: stallingWorkOS,
      authRateLimitStore: AuthRateLimitStore.makeMemory()
    })

    try {
      const startRes = await handler(
        new Request("https://openagents.com/api/auth/workos/magic/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "stall@openagents.com" })
        })
      )
      expect(startRes.status).toBe(504)
      expect(startSignalAborted).toBe(true)

      // 6 consecutive upstream 504 timeouts on verify must return 504 and NOT lock out the user
      for (let i = 0; i < 6; i++) {
        const verifyTimeout = await handler(
          new Request("https://openagents.com/api/auth/workos/magic/verify", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email: "stall-verify@openagents.com", code: "654321" })
          })
        )
        expect(verifyTimeout.status).toBe(504)
      }
      expect(verifySignalAborted).toBe(true)

      // Once WorkOS recovers, the user can still verify immediately (not locked out by timeouts)
      verifyShouldHang = false
      const recovered = await handler(
        new Request("https://openagents.com/api/auth/workos/magic/verify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "stall-verify@openagents.com", code: "654321" })
        })
      )
      expect(recovered.status).toBe(200)
    } finally {
      if (prevTimeout === undefined) delete process.env["OA_WORKOS_MAGIC_TIMEOUT_MS"]
      else process.env["OA_WORKOS_MAGIC_TIMEOUT_MS"] = prevTimeout
      await dispose()
    }
  })

  it("falls back gracefully to in-memory rate limits when Convex client errors", async () => {
    const failingClient: ConvexAdminClientApi = {
      url: "http://offline.local",
      query: () => Effect.fail(new ConvexAdminError("Convex unreachable", 502)),
      mutation: () => Effect.fail(new ConvexAdminError("Convex unreachable", 502)),
      action: () => Effect.fail(new ConvexAdminError("Convex unreachable", 502)),
      watchDesktopExec: () => Effect.succeed(null)
    }
    const store = AuthRateLimitStore.makeConvex({ client: failingClient })
    expect(store.mode).toBe("convex")
    const { handler, dispose } = makeMagicHandler({
      workos: makeTestWorkOS(),
      authRateLimitStore: store
    })
    try {
      for (let i = 0; i < 5; i++) {
        const res = await handler(
          new Request("https://openagents.com/api/auth/workos/magic/start", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email: "fallback@openagents.com" })
          })
        )
        expect(res.status).toBe(200)
      }
      const blocked = await handler(
        new Request("https://openagents.com/api/auth/workos/magic/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "fallback@openagents.com" })
        })
      )
      expect(blocked.status).toBe(429)
    } finally {
      await dispose()
    }
  })
})
