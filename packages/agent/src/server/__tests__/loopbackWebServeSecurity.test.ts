/**
 * Security & CoalescePage SSR Verification for `--serve` Loopback Web (`#15122`, `OT-20`).
 */
import * as Effect from "effect/Effect"
import * as Scope from "effect/Scope"
import { describe, expect, it } from "vitest"
import { ServerFetch, type ServerFetchOptions } from "../fetch.ts"
import { PSIONIC_LOOPBACK_SESSION_COOKIE } from "../loopbackWebServe.ts"

const TEST_TOKEN = "bootstrap_secret_15122"

async function withTestServer<A>(
  options: ServerFetchOptions,
  run: (handler: (request: Request) => Promise<Response>) => Promise<A>
): Promise<A> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const scope = yield* Scope.Scope
        const built = yield* ServerFetch.make(options).pipe(Scope.provide(scope))
        return yield* Effect.promise(() => run(built))
      })
    )
  )
}

describe("Coalesce Loopback `--serve` Web & OT-20 Blind-Tunnel Hardening (#15122)", () => {
  it("renders React-free CoalescePage SSR across psionic, darklit, and arcade with per-response CSP nonces", async () => {
    await withTestServer(
      {
        token: TEST_TOKEN,
        webServe: { enabled: true }
      },
      async (handler) => {
        for (const theme of ["psionic", "darklit", "arcade"] as const) {
          const url =
            theme === "psionic"
              ? "http://127.0.0.1:4319/"
              : `http://127.0.0.1:4319/?theme=${theme}`
          const res = await handler(
            new Request(url, {
              method: "GET",
              headers: { host: "127.0.0.1:4319" }
            })
          )
          expect(res.status).toBe(200)
          const csp = res.headers.get("content-security-policy") ?? ""
          expect(csp).toContain("default-src 'none'")
          expect(csp).not.toContain("unsafe-inline")
          expect(csp).not.toContain("unsafe-eval")

          const nonceMatch = /script-src 'nonce-([^']+)'/.exec(csp)
          expect(nonceMatch?.[1]).toBeTruthy()
          const nonce = nonceMatch![1]!

          const html = await res.text()
          expect(Buffer.byteLength(html, "utf8")).toBeLessThan(20 * 1024)
          expect(html).toContain(`data-color-theme="${theme}"`)
          expect(html).toContain('data-coalesce-component="PsionicLoopbackServe"')
          expect(html).toContain(`<script nonce="${nonce}" id="__COALESCE_PAGE__" type="application/json">`)
          expect(html).toContain(`<link rel="stylesheet" nonce="${nonce}" href="/assets/setup.css">`)
          expect(html).toContain(`<script nonce="${nonce}" src="/assets/setup.js" defer></script>`)
          expect(html).toContain("setup-sheet-panel")
          expect(html).toContain("quickstart-rail")
          expect(html).toContain("1. Engine  2. Models  3. Ready")
          expect(html).not.toContain("Engine · Models · Ready")
          expect(html).toContain("Log in")
          expect(html).not.toContain("Sign in")
          expect(html).not.toMatch(/localStorage|sessionStorage/i)
          expect(html).not.toMatch(/\b(?:sats|Bitcoin|Lightning|Wallet)\b/)

          // Every <style> and <script> tag must carry the per-response nonce
          const styleTags = html.match(/<style\b[^>]*>/g) ?? []
          const scriptTags = html.match(/<script\b[^>]*>/g) ?? []
          expect(styleTags.length).toBeGreaterThanOrEqual(2)
          expect(scriptTags.length).toBeGreaterThanOrEqual(2)
          for (const tag of [...styleTags, ...scriptTags]) {
            expect(tag).toContain(`nonce="${nonce}"`)
          }
        }

        // External /assets/setup.css and /assets/setup.js endpoints serve cleanly under Host guard
        const cssRes = await handler(
          new Request("http://127.0.0.1:4319/assets/setup.css", {
            method: "GET",
            headers: { host: "127.0.0.1:4319" }
          })
        )
        expect(cssRes.status).toBe(200)
        expect(cssRes.headers.get("content-type")).toContain("text/css")
        const cssBody = await cssRes.text()
        expect(cssBody).toContain('html[data-color-theme="psionic"]')
        expect(cssBody).toContain('html[data-color-theme="darklit"]')
        expect(cssBody).toContain('html[data-color-theme="arcade"]')

        const jsRes = await handler(
          new Request("http://127.0.0.1:4319/assets/setup.js", {
            method: "GET",
            headers: { host: "127.0.0.1:4319" }
          })
        )
        expect(jsRes.status).toBe(200)
        expect(jsRes.headers.get("content-type")).toContain("text/javascript")
        const jsBody = await jsRes.text()
        expect(jsBody).toContain('chk.code === "not_configured"')
        expect(jsBody).toContain("res.body.jobId ? res.body : res.body.job")
        expect(jsBody).not.toMatch(/localStorage|sessionStorage/i)

        // X-Coalesce: true protocol visit returns typed JSON envelope
        const jsonVisit = await handler(
          new Request("http://127.0.0.1:4319/?theme=arcade", {
            method: "GET",
            headers: {
              host: "127.0.0.1:4319",
              "x-coalesce": "true"
            }
          })
        )
        expect(jsonVisit.status).toBe(200)
        expect(jsonVisit.headers.get("x-coalesce")).toBe("true")
        const envelope = (await jsonVisit.json()) as {
          readonly component: string
          readonly props: { readonly theme: string }
        }
        expect(envelope.component).toBe("PsionicLoopbackServe")
        expect(envelope.props.theme).toBe("arcade")

        // Stale X-Coalesce-Version triggers 409 reload with X-Coalesce-Location
        const mismatchVisit = await handler(
          new Request("http://127.0.0.1:4319/", {
            method: "GET",
            headers: {
              host: "127.0.0.1:4319",
              "x-coalesce": "true",
              "x-coalesce-version": "stale_version_0"
            }
          })
        )
        expect(mismatchVisit.status).toBe(409)
        expect(mismatchVisit.headers.get("x-coalesce-location")).toBeTruthy()
      }
    )
  })

  it("OT-20 (1): rejects POST /auth/session without Origin or with mismatched Origin even on loopback", async () => {
    await withTestServer(
      {
        token: TEST_TOKEN,
        webServe: { enabled: true }
      },
      async (handler) => {
        // Missing Origin on loopback -> 403
        const noOrigin = await handler(
          new Request("http://127.0.0.1:4319/auth/session", {
            method: "POST",
            headers: {
              host: "127.0.0.1:4319",
              "content-type": "application/json"
            },
            body: JSON.stringify({ token: TEST_TOKEN })
          })
        )
        expect(noOrigin.status).toBe(403)
        expect(noOrigin.headers.get("set-cookie")).toBeNull()

        // Cross-origin CSRF login attempt -> 403
        const evilOrigin = await handler(
          new Request("http://127.0.0.1:4319/auth/session", {
            method: "POST",
            headers: {
              host: "127.0.0.1:4319",
              origin: "https://evil.example",
              "content-type": "application/json"
            },
            body: JSON.stringify({ token: TEST_TOKEN })
          })
        )
        expect(evilOrigin.status).toBe(403)

        // Opaque null Origin -> 403
        const nullOrigin = await handler(
          new Request("http://127.0.0.1:4319/auth/session", {
            method: "POST",
            headers: {
              host: "127.0.0.1:4319",
              origin: "null",
              "content-type": "application/json"
            },
            body: JSON.stringify({ token: TEST_TOKEN })
          })
        )
        expect(nullOrigin.status).toBe(403)

        // Matching HTTP loopback Origin -> 200 without Secure attribute
        const validLoopback = await handler(
          new Request("http://127.0.0.1:4319/auth/session", {
            method: "POST",
            headers: {
              host: "127.0.0.1:4319",
              origin: "http://127.0.0.1:4319",
              "content-type": "application/json"
            },
            body: JSON.stringify({ token: TEST_TOKEN })
          })
        )
        expect(validLoopback.status).toBe(200)
        const setCookie = validLoopback.headers.get("set-cookie") ?? ""
        expect(setCookie).toContain(`${PSIONIC_LOOPBACK_SESSION_COOKIE}=`)
        expect(setCookie).toContain("HttpOnly")
        expect(setCookie).toContain("SameSite=Strict")
        expect(setCookie).not.toContain("; Secure")
      }
    )
  })

  it("OT-20 (2): automatically appends Secure attribute for Origin: https://, X-Forwarded-Proto: https, or non-loopback allowHosts", async () => {
    // Case A & B: Pure loopback config receiving Origin: https:// or X-Forwarded-Proto: https
    await withTestServer(
      {
        token: TEST_TOKEN,
        webServe: { enabled: true }
      },
      async (handler) => {
        const httpsOriginRes = await handler(
          new Request("http://localhost:4319/auth/session", {
            method: "POST",
            headers: {
              host: "localhost:4319",
              origin: "https://localhost:4319",
              "content-type": "application/json"
            },
            body: JSON.stringify({ token: TEST_TOKEN })
          })
        )
        expect(httpsOriginRes.status).toBe(200)
        expect(httpsOriginRes.headers.get("set-cookie")).toContain("; Secure")

        const forwardedHttpsRes = await handler(
          new Request("http://localhost:4319/auth/session", {
            method: "POST",
            headers: {
              host: "localhost:4319",
              origin: "http://localhost:4319",
              "x-forwarded-proto": "https, http",
              "content-type": "application/json"
            },
            body: JSON.stringify({ token: TEST_TOKEN })
          })
        )
        expect(forwardedHttpsRes.status).toBe(200)
        expect(forwardedHttpsRes.headers.get("set-cookie")).toContain("; Secure")
      }
    )

    // Case C: Non-loopback allowHosts automatically forces Secure even over plain HTTP / blind tunnel without X-Forwarded-Proto
    await withTestServer(
      {
        token: TEST_TOKEN,
        webServe: {
          enabled: true,
          allowHosts: ["devbox.tailnet.internal:8443"]
        }
      },
      async (handler) => {
        const tunnelRes = await handler(
          new Request("http://devbox.tailnet.internal:8443/auth/session", {
            method: "POST",
            headers: {
              host: "devbox.tailnet.internal:8443",
              origin: "http://devbox.tailnet.internal:8443",
              "content-type": "application/json"
            },
            body: JSON.stringify({ token: TEST_TOKEN })
          })
        )
        expect(tunnelRes.status).toBe(200)
        const cookie = tunnelRes.headers.get("set-cookie") ?? ""
        expect(cookie).toContain("HttpOnly")
        expect(cookie).toContain("SameSite=Strict")
        expect(cookie).toContain("; Secure")
      }
    )
  })
})
