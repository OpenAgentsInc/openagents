import fs from "node:fs"
import path from "node:path"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http"
import {
  AGENT_SETUP_PROMPTS,
  type AgentSetupIntentId
} from "@openagentsinc/shared/agent-setup-prompts.ts"
import {
  AGENT_PLAYBOOKS,
  AGENTS_MD_MAX_LINES,
  buildAgentPlaybookMd,
  buildAgentsMd,
  buildOpenAgentsSkillMd,
  renderAgentsMdRouter
} from "../server/AgentOnboardingDocs.ts"
import { SITE_CHROME_CSS } from "@openagentsinc/shared/site-chrome.ts"
import { buildHomeMarkdown } from "../server/AgentReadyData.ts"
import { AgentReadyRoutes } from "../server/AgentReadyRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { ChatAuthGuard } from "../server/chatAuthGuard.ts"

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..")

const makeHandler = () => {
  const MockRoot = HttpRouter.use((router) =>
    Effect.gen(function*() {
      yield* router.add(
        "GET",
        "/",
        Effect.succeed(
          HttpServerResponse.text("<!doctype html><html><body>OpenAgents</body></html>", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" }
          })
        )
      )
    })
  )
  const appLayer = Layer.mergeAll(ChatAuthGuard, AgentReadyRoutes, MockRoot).pipe(
    Layer.provide(Auth.layerDev()),
    Layer.provide(HttpServer.layerServices)
  )
  return HttpRouter.toWebHandler(appLayer)
}

describe("Canonical /AGENTS.md & /agents/*.md Zero-Drift Contract (#14422, #14423)", () => {
  it("serves GET /AGENTS.md, GET /agents.md, and all /agents/*.md playbooks with Link headers", async () => {
    assert.isAtMost(
      renderAgentsMdRouter("https://openagents.com").split("\n").length,
      AGENTS_MD_MAX_LINES
    )
    const { handler, dispose } = makeHandler()
    try {
      for (const reqPath of ["/AGENTS.md", "/agents.md"]) {
        const res = await handler(new Request(`https://openagents.com${reqPath}`))
        assert.strictEqual(res.status, 200, `${reqPath} should return 200`)
        assert.include(res.headers.get("content-type") ?? "", "text/markdown")
        assert.include(res.headers.get("link") ?? "", "https://openagents.com/AGENTS.md")
        const body = await res.text()
        const lineCount = body.split("\n").length
        assert.isAtMost(
          lineCount,
          AGENTS_MD_MAX_LINES,
          `/AGENTS.md must stay <= ${AGENTS_MD_MAX_LINES} lines (got ${lineCount})`
        )
        assert.include(body, "psionic-code doctor")
        assert.notInclude(body, "Coming Soon")
        assert.notInclude(body, "November 30, 2026")
      }

      for (const reqPath of ["/skill.md", "/SKILL.md"]) {
        const res = await handler(new Request(`https://openagents.com${reqPath}`))
        assert.strictEqual(res.status, 200, `${reqPath} should return 200`)
        assert.include(res.headers.get("content-type") ?? "", "text/markdown")
        const body = await res.text()
        assert.include(body, "/api/auth/agent/register")
        assert.include(body, "/api/auth/agent/register/poll")
        assert.include(body, "/api/v1/chat/completions")
        assert.include(body, "$5.00")
      }

      for (const pb of AGENT_PLAYBOOKS) {
        const res = await handler(new Request(`https://openagents.com${pb.path}`))
        assert.strictEqual(res.status, 200, `${pb.path} should return 200`)
        assert.include(res.headers.get("content-type") ?? "", "text/markdown")
        assert.include(res.headers.get("link") ?? "", 'rel="up"')
        const body = await res.text()
        assert.include(body, `canonical: https://openagents.com${pb.path}`)
        assert.include(body, "https://openagents.com/AGENTS.md")
      }

      const retiredAgentsUiRes = await handler(new Request("https://openagents.com/agents"))
      assert.strictEqual(retiredAgentsUiRes.status, 302)
      assert.strictEqual(retiredAgentsUiRes.headers.get("location"), "/chat")

      for (const id of Object.keys(AGENT_SETUP_PROMPTS) as ReadonlyArray<AgentSetupIntentId>) {
        const pbPath = AGENT_SETUP_PROMPTS[id].playbookPath
        const res = await handler(new Request(`https://openagents.com${pbPath}`))
        assert.strictEqual(res.status, 200, `AGENT_SETUP_PROMPTS[${id}] path ${pbPath} must return 200`)
      }
    } finally {
      await dispose()
    }
  })

  it("keeps static apps/web/public/AGENTS.md and index.md in sync with dynamic builders", () => {
    const staticAgentsPath = path.join(REPO_ROOT, "apps/web/public/AGENTS.md")
    const dynamicAgents = buildAgentsMd("https://openagents.com")
    if (process.env["UPDATE_AGENT_DOCS"] === "1") fs.writeFileSync(staticAgentsPath, dynamicAgents)
    const staticAgents = fs.readFileSync(staticAgentsPath, "utf8")
    assert.strictEqual(staticAgents, dynamicAgents)

    const staticSkillPath = path.join(REPO_ROOT, "apps/web/public/skill.md")
    const dynamicSkill = buildOpenAgentsSkillMd("https://openagents.com")
    if (process.env["UPDATE_AGENT_DOCS"] === "1") fs.writeFileSync(staticSkillPath, dynamicSkill)
    const staticSkill = fs.readFileSync(staticSkillPath, "utf8")
    assert.strictEqual(staticSkill, dynamicSkill)

    // `buildHomeMarkdown` is the one source. Run with UPDATE_AGENT_DOCS=1 to rewrite the static copy.
    const indexPath = path.join(REPO_ROOT, "apps/web/public/index.md")
    const dynamicIndex = buildHomeMarkdown("https://openagents.com")
    if (process.env["UPDATE_AGENT_DOCS"] === "1") fs.writeFileSync(indexPath, dynamicIndex)
    assert.strictEqual(fs.readFileSync(indexPath, "utf8"), dynamicIndex)

    // The public header and footer CSS: `SITE_CHROME_CSS` is the one source for server and client pages.
    const chromePath = path.join(REPO_ROOT, "apps/web/src/styles/site-chrome.css")
    const chromeCss =
      "/* Generated from SITE_CHROME_CSS in packages/shared/src/site-chrome.ts. Don't edit: run\n" +
      " * UPDATE_AGENT_DOCS=1 vitest run src/tests/AgentDocsContract.test.ts */\n" +
      `@layer oa.overrides {${SITE_CHROME_CSS}}\n`
    if (process.env["UPDATE_AGENT_DOCS"] === "1") fs.writeFileSync(chromePath, chromeCss)
    assert.strictEqual(fs.readFileSync(chromePath, "utf8"), chromeCss)

    // Server pages load Psionic Sans & Psionic Mono from public/fonts: exact copies of packages/ui/fonts.
    for (const fontName of ["PsionicSans-Variable.woff2", "PsionicMono-Variable.woff2", "OFL.txt"]) {
      const fontSource = path.join(REPO_ROOT, "packages/ui/fonts", fontName)
      const fontCopy = path.join(REPO_ROOT, "apps/web/public/fonts", fontName)
      if (process.env["UPDATE_AGENT_DOCS"] === "1") fs.copyFileSync(fontSource, fontCopy)
      assert.isTrue(fs.readFileSync(fontCopy).equals(fs.readFileSync(fontSource)), `Font mismatch: ${fontName}`)
    }
    assert.isFalse(
      fs.existsSync(path.join(REPO_ROOT, "apps/web/public/fonts/inter-latin-wght-normal.woff2")),
      "Retired Inter font file must not remain in apps/web/public/fonts"
    )
  })

  it("verifies zero drift for every /agents/*.md link, psionic-code subcommand, and /v1/* route referenced", () => {
    const allDocs = [
      buildAgentsMd("https://openagents.com"),
      ...AGENT_PLAYBOOKS.map((p) => buildAgentPlaybookMd(p.slug, "https://openagents.com"))
    ].join("\n")

    // 1. Every /agents/<slug>.md link points to a registered playbook
    const registeredPaths = new Set(AGENT_PLAYBOOKS.map((p) => p.path))
    for (const m of allDocs.matchAll(/\/agents\/([a-z0-9-]+)\.md/g)) {
      const refPath = `/agents/${m[1]}.md`
      assert.isTrue(registeredPaths.has(refPath as never), `Unregistered playbook reference: ${refPath}`)
    }

    // 2. Every `psionic-code <subcommand>` exists in psionic-code CLI dispatch
    const psionicCmdsSrc = fs.readFileSync(
      path.join(REPO_ROOT, "apps/psionic-code/src/cli/commands.ts"),
      "utf8"
    )
    const validPsionicSubs = new Set(
      [...psionicCmdsSrc.matchAll(/(?:leafSub|daemonSessionSub|Spec\.make)\("([a-z-]+)"/g)].map(
        (m) => m[1]!
      )
    )
    for (const m of allDocs.matchAll(/(?<![/.])\bpsionic-code[ \t]+([a-z][a-z0-9-]*)/g)) {
      const sub = m[1]!
      assert.isTrue(validPsionicSubs.has(sub), `Unknown psionic-code subcommand in docs: ${sub}`)
    }

    // 3. Every `/v1/...` route referenced in agent docs exists in mounted web routes
    const routesDir = path.join(REPO_ROOT, "apps/web/src/server/routes")
    const routeSources = [
      fs.readFileSync(path.join(REPO_ROOT, "apps/web/src/server/apiRoutes.ts"), "utf8"),
      ...fs
        .readdirSync(routesDir)
        .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
        .map((f) => fs.readFileSync(path.join(routesDir, f), "utf8"))
    ].join("\n")
    for (const m of allDocs.matchAll(/`(?:GET|POST)\s+(\/v1\/[a-z0-9/_-]+)`/g)) {
      const route = m[1]!
      assert.include(routeSources, `"${route}"`, `Undocumented/missing /v1 route in router: ${route}`)
    }
  })
})
