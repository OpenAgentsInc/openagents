/**
 * E2E Verification Suite for Public Effuse SSR Declaude Landing Page
 * (`GET /declaude` & `GET /declaude.md`).
 */
import { Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { describe, expect, it } from "vitest"
import { Auth } from "../server/Auth.ts"
import {
  createDeclaudeApp,
  DECLAUDE_ASSET_VERSION
} from "../server/declaude/declaudeApp.ts"
import { DeclaudeRoutes } from "../server/routes/declaudeRoutes.ts"

describe("Public Declaude Effuse SSR Routes (/declaude & /declaude.md)", () => {
  it("renders Darklit v2 HTML5 SSR with __EFFUSE_PAGE__, honest phases, USD credits only, and no Sign in", async () => {
    const app = createDeclaudeApp()
    const res = await app.handle(
      new Request("https://openagents.com/declaude", {
        headers: { host: "openagents.com" }
      })
    )

    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("text/html")

    const html = await res.text()
    expect(html).toContain("<!doctype html>")
    expect(html).toContain('id="__EFFUSE_PAGE__"')
    expect(html).toContain("DeclaudeLanding")
    expect(html).toContain("Psionic Sans")
    expect(html).toContain("Psionic Mono")
    expect(html).toContain("Declaude in 60 seconds")
    expect(html).toContain("psi declaude audit")
    expect(html).toContain("11.4M")
    expect(html).toContain("92%-100%")
    expect(html).toContain("3,459")
    expect(html).toContain("20x")
    expect(html).toContain("DC-1 Available Now")
    expect(html).toContain("DC-2 Rolling Out")
    expect(html).toContain("DC-3 Rolling Out")
    expect(html).toContain("DC-4 Rolling Out")
    expect(html).toContain("Log in")
    expect(html).toContain("$5 Starter")
    expect(html).toContain("$3.00")
    expect(html).toContain("$15.00")
    expect(html).toContain("https://effuse.openagents.com/")
    expect(html).toContain("https://coalesce.openagents.com/")
    expect(html).toContain("/models/zealot")

    // Hard UI & v1.0 USD-credits-only policy invariants
    expect(html).not.toMatch(/\bSign in\b/i)
    expect(html).not.toMatch(/\b(?:sats|Bitcoin|Lightning|Wallet)\b/i)
  })

  it("supports X-Effuse: true JSON visits and 409 Conflict asset-version handoff", async () => {
    const app = createDeclaudeApp()

    const visitRes = await app.handle(
      new Request("https://openagents.com/declaude", {
        headers: {
          host: "openagents.com",
          "x-effuse": "true",
          "x-effuse-version": DECLAUDE_ASSET_VERSION
        }
      })
    )
    expect(visitRes.status).toBe(200)
    expect(visitRes.headers.get("vary")).toContain("X-Effuse")
    const payload = (await visitRes.json()) as {
      readonly component: string
      readonly props: { readonly matrixRows: ReadonlyArray<unknown> }
    }
    expect(payload.component).toBe("DeclaudeLanding")
    expect(payload.props.matrixRows).toHaveLength(7)

    const staleRes = await app.handle(
      new Request("https://openagents.com/declaude", {
        headers: {
          host: "openagents.com",
          "x-effuse": "true",
          "x-effuse-version": "stale-version"
        }
      })
    )
    expect(staleRes.status).toBe(409)
    expect(staleRes.headers.get("x-effuse-location")).toContain("/declaude")
  })

  it("serves plain-Markdown agent-readable /declaude.md", async () => {
    const app = createDeclaudeApp()
    const res = await app.handle(
      new Request("https://openagents.com/declaude.md", {
        headers: { host: "openagents.com" }
      })
    )
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("text/markdown")
    const md = await res.text()
    expect(md).toContain("# Declaude — OpenAgents")
    expect(md).toContain("psi declaude audit")
    expect(md).toContain("## 7-Layer Drop-In Matrix")
    expect(md).not.toMatch(/\b(?:sats|Bitcoin|Lightning|Wallet)\b/i)
  })

  it("mounts cleanly inside apps/web Effect HttpRouter", async () => {
    const webLayer = DeclaudeRoutes.pipe(
      Layer.provide(Auth.layerDev()),
      Layer.provide(HttpServer.layerServices)
    )
    const { handler, dispose } = HttpRouter.toWebHandler(webLayer)
    try {
      const htmlRes = await handler(
        new Request("http://localhost:5179/declaude", {
          headers: { host: "localhost:5179" }
        })
      )
      expect(htmlRes.status).toBe(200)
      expect(await htmlRes.text()).toContain("Declaude in 60 seconds")

      const mdRes = await handler(
        new Request("http://localhost:5179/declaude.md", {
          headers: { host: "localhost:5179" }
        })
      )
      expect(mdRes.status).toBe(200)
      expect(await mdRes.text()).toContain("# Declaude — OpenAgents")
    } finally {
      await dispose()
    }
  })
})
