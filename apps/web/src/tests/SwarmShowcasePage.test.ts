// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { SITE_FOOTER_COLUMNS, SITE_LOGIN_LINK, SITE_NAV_LINKS } from "@openagentsinc/shared/site-chrome.ts"
import landerContent from "../client/content/lander.json" with { type: "json" }
import modelsContent from "../client/content/models.json" with { type: "json" }
import swarmContent from "../client/content/swarm.json" with { type: "json" }
import {
  findModelBySlug,
  formatSeederStatus,
  ModelDetailPage
} from "../client/pages/ModelDetailPage.ts"
import {
  filterSwarmCatalogEntries,
  formatCatalogSeederLabel,
  SwarmShowcasePage
} from "../client/pages/SwarmShowcasePage.ts"

const FORBIDDEN_V1_CRYPTO_RE = /\b(sats?|msat|bitcoin|btc|lightning|wallet)\b/i

describe("SWUI-04: Unified Public Top Nav, /swarm Showcase & /models/:slug BEP 52", () => {
  it("keeps SITE_NAV_LINKS and SITE_FOOTER_COLUMNS 100% unified with lander.json (Models, auth-gated Playground, and Swarm in footer)", () => {
    const expectedNav = [
      { label: "Docs", href: "/docs" },
      { label: "Models", href: "/models" },
      { label: "Status", href: "/status" }
    ]
    assert.deepStrictEqual(
      SITE_NAV_LINKS.map((l) => ({ label: l.label, href: l.href })),
      expectedNav
    )
    assert.deepStrictEqual(
      landerContent.navLinks.map((l) => ({ label: l.label, href: l.href })),
      expectedNav
    )
    const expectedPlatform = [
      { label: "API", href: "/", requiresAuth: false },
      { label: "Models", href: "/models", requiresAuth: false },
      { label: "Status", href: "/status", requiresAuth: false }
    ]
    assert.deepStrictEqual(
      SITE_FOOTER_COLUMNS[0]?.links.map((l) => ({
        label: l.label,
        href: l.href,
        requiresAuth: Boolean(l.requiresAuth)
      })),
      expectedPlatform
    )
    assert.deepStrictEqual(
      landerContent.footerColumns[0]?.links.map((l) => ({
        label: l.label,
        href: l.href,
        requiresAuth: Boolean("requiresAuth" in l && l.requiresAuth)
      })),
      expectedPlatform
    )
    assert.strictEqual(SITE_LOGIN_LINK.label, "API")
    assert.strictEqual(landerContent.loginLabel, "API")

    const swarmRoute = AppRoute.Swarm()
    assert.strictEqual(swarmRoute._tag, "Swarm")
  })

  it("enforces v1.0 USD-only copy (zero sats/Bitcoin/Lightning/Wallet) across lander, models, and swarm content", () => {
    for (const [name, payload] of [
      ["lander.json", landerContent],
      ["models.json", modelsContent],
      ["swarm.json", swarmContent]
    ] as const) {
      const serialized = JSON.stringify(payload)
      assert.notMatch(
        serialized,
        FORBIDDEN_V1_CRYPTO_RE,
        `${name} must not contain retired crypto/wallet terms in v1.0 UI`
      )
      assert.notMatch(serialized, /\bSign[ -][Ii]n\b/, `${name} must use "Log in", never "Sign in"`)
    }
  })

  it("resolves open-weight model slugs including pq4a canonical slug, qwen4-35b-a3b alias, and verified BEP 52 metadata", () => {
    for (const slug of ["pq4a", "qwen4-35b-a3b", "psionic-qwen-4", "inkling-2-mini", "inkling-2-mini-base"]) {
      const entry = findModelBySlug(slug)
      assert.isNotNull(entry, `Expected model entry for slug "${slug}"`)
      assert.isTrue(
        entry !== null && "swarm" in entry && entry.swarm !== undefined,
        `Expected BEP 52 swarm metadata on "${slug}"`
      )
      if (entry !== null && "swarm" in entry && entry.swarm !== undefined) {
        assert.isTrue(entry.swarm.btmh.startsWith("urn:btmh:1220"))
        assert.isTrue(entry.swarm.playgroundHref.startsWith("/playground?model="))
        assert.isTrue(entry.swarm.seedHref.startsWith("openagents://swarm/seed?btmh="))
      }
    }
  })

  it("filters BEP 52 catalog entries by category and btmh substring", () => {
    const all = swarmContent.catalog.entries
    assert.strictEqual(filterSwarmCatalogEntries(all, "all", "").length, 8)
    assert.strictEqual(filterSwarmCatalogEntries(all, "Reasoning", "").length, 1)
    assert.strictEqual(filterSwarmCatalogEntries(all, "Coding", "").length, 3)
    assert.strictEqual(filterSwarmCatalogEntries(all, "Adapters", "").length, 4)
    const zealotByBtmh = filterSwarmCatalogEntries(all, "Coding", "12208b62ce02")
    assert.strictEqual(zealotByBtmh.length, 1)
    assert.strictEqual(zealotByBtmh[0]?.id, "zealot-gate-96m-q8")
    const byBtmh = filterSwarmCatalogEntries(all, "all", "1220a70bc880")
    assert.strictEqual(byBtmh.length, 1)
    assert.strictEqual(byBtmh[0]?.id, "qwen4-35b-a3b")
    const pq4aLora = filterSwarmCatalogEntries(all, "Adapters", "122083c7d4d1")
    assert.strictEqual(pq4aLora.length, 1)
    assert.strictEqual(pq4aLora[0]?.id, "pq4a-v24-lora")
    for (const dsSlug of [
      "deepseek-v41-flash",
      "psionic-deepseek-v41-1214",
      "psionic-deepseek-v41",
      "deepseek-v4.1-flash-1214"
    ]) {
      const dsEntry = findModelBySlug(dsSlug)
      assert.isNotNull(dsEntry, `Expected model entry for slug "${dsSlug}"`)
      assert.strictEqual(dsEntry?.primaryId, "openagents/psionic-deepseek-v41-1214")
    }
    for (const uncensoredSlug of [
      "deepseek-v41-flash-uncensored",
      "openagents/psionic-deepseek-v41-1214-uncensored",
      "psionic-deepseek-v41-1214-uncensored",
      "benthecarman/DeepSeek-V4.1-Flash-1214-uncensored"
    ]) {
      const uncEntry = findModelBySlug(uncensoredSlug)
      assert.isNotNull(uncEntry, `Expected model entry for slug "${uncensoredSlug}"`)
      assert.strictEqual(uncEntry?.primaryId, "openagents/psionic-deepseek-v41-1214-uncensored")
    }
    const pq4aEntry = findModelBySlug("pq4a")
    assert.isNotNull(pq4aEntry)
    assert.isTrue(
      pq4aEntry !== null &&
        "checkpoint" in pq4aEntry &&
        pq4aEntry.checkpoint !== undefined &&
        pq4aEntry.checkpoint.btmh ===
          "urn:btmh:122083c7d4d1b7ead2946fe14d65f3878fc3a9c390078cdc19bd6efbfdd46444850c" &&
        pq4aEntry.checkpoint.magnet.startsWith("magnet:?xt=urn:btih:e85a8f83")
    )
  })

  it.effect(
    "renders /swarm dual-graph toggle (SplineGraph <-> PirateFaceSwarmPyramid), 4-card BentoGrid, and live filterable BEP 52 catalog",
    () =>
      Effect.gen(function*() {
        const originalFetch = globalThis.fetch
        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const url = String(input)
          if (url.includes("/api/mesh/overview")) {
            return new Response(
              JSON.stringify({
                authenticated: false,
                onlineNodes: 18,
                hostedPylons: 4,
                seededModels: 5
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (url.includes("/api/mesh/pirateface/by-sha256")) {
            return new Response(JSON.stringify({ seeders: 14 }), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          }
          return new Response("{}", { status: 404 })
        }) as typeof fetch

        try {
          const play = yield* HtmlPlay.make(SwarmShowcasePage, {})
          yield* TestHost.settle

          yield* play.expect(Locator.testId("swarm-showcase-page")).toExist()
          yield* play.expect(Locator.testId("landing-footer-models")).toExist()
          yield* play.expect(Locator.testId("landing-footer-status")).toExist()
          yield* play.expect(Locator.testId("swarm-planes-graph-wrap")).toExist()
          yield* play.expect(Locator.testId("swarm-bento-grid")).toExist()
          yield* play.expect(Locator.testId("swarm-bento-planes")).toExist()
          yield* play.expect(Locator.testId("swarm-bento-bep52")).toExist()
          yield* play.expect(Locator.testId("swarm-bento-earn")).toExist()
          yield* play.expect(Locator.testId("swarm-bento-forge")).toExist()
          yield* play.expect(Locator.testId("swarm-catalog-row-qwen4-35b-a3b")).toExist()

          yield* play
            .expect(Locator.testId("swarm-seeders-qwen4-35b-a3b"))
            .toHaveText(/14 seeders/)
          yield* play
            .expect(Locator.testId("swarm-summary-strip"))
            .toHaveText(/18 online/)
          const pageText = play.root.text()
          assert.notMatch(pageText, FORBIDDEN_V1_CRYPTO_RE)

          // Click a compute plane node to open InspectorCard
          yield* play.click(Locator.testId("swarm-planes-graph-node-plane-3"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("swarm-plane-inspector")).toExist()
          yield* play
            .expect(Locator.testId("swarm-plane-inspector"))
            .toHaveText(/18 nodes online/)

          // Toggle to Unit-inspired Dataflow view (#14698)
          yield* play.click(Locator.testId("swarm-graph-toggle-dataflow"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("swarm-dataflow-graph-wrap")).toExist()
          yield* play.expect(Locator.testId("swarm-dataflow-graph-svg")).toExist()
          yield* play.click(Locator.testId("swarm-dataflow-graph-unit-plane-1"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("swarm-plane-inspector")).toExist()
          yield* play
            .expect(Locator.testId("swarm-plane-inspector"))
            .toHaveText(/Plane 1 TEE/)

          // Toggle to PirateFace weights pyramid mode
          yield* play.click(Locator.testId("swarm-graph-toggle-pirateface"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("swarm-pirateface-graph-wrap")).toExist()
          yield* play.expect(Locator.testId("swarm-pirateface-pyramid")).toExist()

          // Filter catalog by Reasoning category
          yield* play.click(Locator.testId("swarm-catalog-category-Reasoning"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("swarm-catalog-row-qwen4-35b-a3b")).toExist()
          yield* play.expect(Locator.testId("swarm-catalog-row-inkling-2-mini")).toBeAbsent()

          // Search for non-existent weight shows empty state & clear button restores rows
          yield* play.type(Locator.testId("swarm-catalog-search"), "nonexistent-weight")
          yield* TestHost.settle
          yield* play.expect(Locator.testId("swarm-catalog-empty")).toExist()
          yield* play.click(Locator.testId("swarm-catalog-clear-btn"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("swarm-catalog-row-inkling-2-mini")).toExist()
        } finally {
          globalThis.fetch = originalFetch
        }
      }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect(
    "renders PirateFace BEP 52 verification strip on /models/qwen4-35b-a3b with graceful offline fallback",
    () =>
      Effect.gen(function*() {
        const originalFetch = globalThis.fetch
        globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch

        try {
          const play = yield* HtmlPlay.make(ModelDetailPage, { slug: "qwen4-35b-a3b" })
          yield* TestHost.settle

          yield* play.expect(Locator.testId("model-detail-pq4a")).toExist()
          yield* play.expect(Locator.testId("model-checkpoint-strip")).toExist()
          yield* play.expect(Locator.testId("model-checkpoint-download")).toExist()
          yield* play
            .expect(Locator.testId("model-checkpoint-sha256"))
            .toHaveText(/8872c9f5cadfda57/)
          yield* play.expect(Locator.testId("pq4a-layer-diagram")).toExist()
          yield* play.expect(Locator.testId("pq4a-benchmarks-chart")).toExist()
          yield* play.expect(Locator.testId("pq4a-benchmarks-table")).toExist()
          yield* play.expect(Locator.testId("model-pirateface-strip")).toExist()
          yield* play.expect(Locator.testId("model-bep52-btmh")).toExist()
          yield* play.expect(Locator.testId("model-copy-btmh")).toExist()
          yield* play.expect(Locator.testId("model-swarm-playground-cta")).toExist()
          yield* play.expect(Locator.testId("model-swarm-seed-cta")).toExist()
          yield* play
            .expect(Locator.testId("model-swarm-seeders"))
            .toHaveText(/BEP 52 Merkle verified/)
          yield* play
            .expect(Locator.testId("model-bep52-btmh"))
            .toHaveText(/urn:btmh:1220a70bc880/)

          // Stream and seed segmented instructions (PirateFace, NostrFace, Hugging Face, Stream API)
          yield* play
            .expect(Locator.testId("model-stream-seed-section"))
            .toHaveText(/openagents-swarm fetch/)
          yield* play
            .expect(Locator.testId("model-stream-seed-section"))
            .toHaveText(/openagents-swarm seed/)
          yield* play.click(Locator.testId("model-stream-seed-tabs-nostrface"))
          yield* TestHost.settle
          yield* play
            .expect(Locator.testId("model-stream-seed-section"))
            .toHaveText(/openagents-swarm nostr-inspect/)
          yield* play
            .expect(Locator.testId("model-stream-seed-section"))
            .toHaveText(/openagents-swarm cross-seed/)
          yield* play.click(Locator.testId("model-stream-seed-tabs-huggingface"))
          yield* TestHost.settle
          yield* play
            .expect(Locator.testId("model-stream-seed-section"))
            .toHaveText(/AutoModelForImageTextToText/)
          yield* play.click(Locator.testId("model-stream-seed-tabs-stream"))
          yield* TestHost.settle
          yield* play
            .expect(Locator.testId("model-stream-seed-section"))
            .toHaveText(/stream: true/)

          const pageText = play.root.text()
          assert.notMatch(pageText, FORBIDDEN_V1_CRYPTO_RE)
        } finally {
          globalThis.fetch = originalFetch
        }
      }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect(
    "renders truthful Unlisted / 0 seeders copy when PirateFace reports listed: false or seeders: 0 (never fabricated live seeders)",
    () =>
      Effect.gen(function*() {
        assert.strictEqual(formatSeederStatus(0, false), "Unlisted")
        assert.strictEqual(formatSeederStatus(18, false), "Unlisted")
        assert.strictEqual(formatSeederStatus(0, true), "0 seeders")
        assert.strictEqual(formatSeederStatus(1, true), "1 live seeder")
        assert.strictEqual(formatCatalogSeederLabel({ listed: false, seeders: 0 }), "Unlisted")
        assert.strictEqual(formatCatalogSeederLabel({ listed: true, seeders: 0 }), "0 seeders")

        const originalFetch = globalThis.fetch
        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const url = String(input)
          if (url.includes("/api/mesh/pirateface/by-sha256")) {
            return new Response(
              JSON.stringify({
                source: "fallback",
                listed: false,
                seeders: 0,
                btmh: "urn:btmh:1220a70bc8803d3c66faea0e7fded0aa36fb9efcfa61523eeecc06fb1ff6c026560a"
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          return new Response("{}", { status: 404 })
        }) as typeof fetch

        try {
          const modelPlay = yield* HtmlPlay.make(ModelDetailPage, { slug: "qwen4-35b-a3b" })
          yield* TestHost.settle
          yield* modelPlay.expect(Locator.testId("model-swarm-seeders")).toHaveText("Unlisted")
          assert.notMatch(modelPlay.root.text(), /live seeders/i)

          const swarmPlay = yield* HtmlPlay.make(SwarmShowcasePage, {})
          yield* TestHost.settle
          yield* swarmPlay
            .expect(Locator.testId("swarm-seeders-qwen4-35b-a3b"))
            .toHaveText("Unlisted")
        } finally {
          globalThis.fetch = originalFetch
        }
      }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect(
    "renders Psionic Zealot 96M model card (/models/zealot and aliases) with FeQ8 checkpoint strip, 16-layer diagram, ABBA benchmark chart, 5-rung table, and 4 stream/seed guides",
    () =>
      Effect.gen(function*() {
        for (const m of modelsContent.models) {
          assert.isTrue(
            m.primaryId === "openagents" || m.primaryId.startsWith("openagents/"),
            `Model ${m.slug} primaryId "${m.primaryId}" must carry the openagents/ prefix`
          )
        }
        assert.notInclude(JSON.stringify(modelsContent), "local/")

        for (const alias of [
          "zealot",
          "openagents/zealot",
          "zealot-gate-96m-q8-v1",
          "zealot-gate",
          "zealot-base-96m-v1",
          "psionic-zealot",
          "openagents/zealot-gate-96m-q8-v1"
        ]) {
          const resolved = findModelBySlug(alias)
          assert.isNotNull(resolved, `Expected Zealot entry for alias "${alias}"`)
          assert.strictEqual(resolved?.slug, "zealot")
        }

        const originalFetch = globalThis.fetch
        globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch

        try {
          const play = yield* HtmlPlay.make(ModelDetailPage, { slug: "zealot-gate-96m-q8-v1" })
          yield* TestHost.settle

          yield* play.expect(Locator.testId("model-detail-zealot")).toExist()
          yield* play.expect(Locator.testId("model-checkpoint-strip")).toExist()
          yield* play
            .expect(Locator.testId("model-checkpoint-name"))
            .toHaveText("zealot-gate-96m-q8-v1")
          yield* play
            .expect(Locator.testId("model-checkpoint-sha256"))
            .toHaveText(/a7674c0e1f7d3384/)
          yield* play
            .expect(Locator.testId("model-checkpoint-archive-sha256"))
            .toHaveText(/4a32e9b050ced9a1/)
          yield* play.expect(Locator.testId("zealot-architecture-section")).toExist()
          yield* play.expect(Locator.testId("zealot-architecture-diagram")).toExist()
          yield* play.expect(Locator.testId("zealot-benchmarks-chart")).toExist()
          yield* play.expect(Locator.testId("zealot-rungs-section")).toExist()
          yield* play.expect(Locator.testId("zealot-rungs-table")).toExist()
          yield* play.expect(Locator.testId("zealot-cartridges-section")).toExist()
          yield* play.expect(Locator.testId("zealot-cartridges-table")).toExist()
          for (const id of [
            "oa.zealot.route.v1",
            "oa.zealot.flag-sec.v1",
            "oa.zealot.meta-attn.v1",
            "oa.zealot.verify.v1",
            "oa.zealot.evidence.v1"
          ]) {
            yield* play.expect(Locator.testId("zealot-cartridges-table")).toHaveText(new RegExp(id.replace(/\./g, "\\.")))
          }
          yield* play.expect(Locator.testId("model-pirateface-strip")).toExist()
          yield* play
            .expect(Locator.testId("model-bep52-btmh"))
            .toHaveText(/urn:btmh:12208b62ce02/)
          yield* play
            .expect(Locator.testId("model-swarm-playground-cta"))
            .toHaveText("Training workbench")

          // Stream and seed tabs (PirateFace, NostrFace, Hugging Face, Psionic Serve)
          yield* play
            .expect(Locator.testId("model-stream-seed-section"))
            .toHaveText(/openagents-swarm fetch/)
          yield* play.click(Locator.testId("model-stream-seed-tabs-nostrface"))
          yield* TestHost.settle
          yield* play
            .expect(Locator.testId("model-stream-seed-section"))
            .toHaveText(/fff18b480f0e266892873a459284a2bc7240d0ed0861e580beee0c582d05b121/)
          yield* play.click(Locator.testId("model-stream-seed-tabs-huggingface"))
          yield* TestHost.settle
          yield* play
            .expect(Locator.testId("model-stream-seed-section"))
            .toHaveText(/OpenAgents\/zealot-gate-96m-q8-v1/)
          yield* play.click(Locator.testId("model-stream-seed-tabs-psionic"))
          yield* TestHost.settle
          yield* play
            .expect(Locator.testId("model-stream-seed-section"))
            .toHaveText(/psionic-zealot-gate-serve/)

          const pageText = play.root.text()
          assert.notMatch(pageText, FORBIDDEN_V1_CRYPTO_RE)
        } finally {
          globalThis.fetch = originalFetch
        }
      }).pipe(Effect.provide(TestHost.layer()))
  )
})
