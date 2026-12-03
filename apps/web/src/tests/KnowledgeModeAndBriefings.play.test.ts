// @vitest-environment happy-dom
import { TestConfect as TestConfect_ } from "@confect/test"
import { Router } from "effect/ui"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Result, Stream } from "effect"
import { McpProtocol, McpServer, McpTest } from "effect/ai"
import { HttpRouter, HttpServer } from "effect/http"
import { TestClock } from "effect/testing"
import * as briefingsConvex from "../../convex/briefings"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import { BriefingForbiddenError } from "../../confect/briefings.spec"
import { UnauthenticatedError } from "../../confect/middleware/RequireAccount.spec"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { InspectorPane } from "../client/components/InspectorPane.ts"
import {
  BriefingsQuery,
  MuteBriefingTopicAck,
  MuteBriefingTopicCommand,
  UpdateBriefingStatusAck,
  UpdateBriefingStatusCommand
} from "../client/queries/BriefingQueries.ts"
import { BrowserSessionQueriesSsr } from "../client/queries/BrowserSessionQueries.ts"
import { ConsumerAppsQueriesSsr } from "../client/queries/ConsumerAppQueries.ts"
import { SovereignIdentityQueriesSsr } from "../client/queries/SovereignIdentityQueries.ts"
import { DesktopQueriesWeb } from "../client/queries/DesktopQueries.ts"
import { DiagnosticsQueriesSsr } from "../client/queries/DiagnosticsQueries.ts"
import { MobilePushQueriesSsr } from "../client/queries/MobilePushQueries.ts"
import { ProviderAccountQueriesSsr } from "../client/queries/ProviderAccountQueries.ts"
import { RuntimeQueriesSsr } from "../client/queries/RuntimeQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { SourceControlQueriesSsr } from "../client/queries/SourceControlQueries.ts"
import { PublicProjectQueriesSsr } from "../client/queries/PublicProjectQueries.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  ConversationsStreamQuery,
  DesktopHostsQuery,
  EnvironmentsQuery,
  HealthQuery,
  IntrospectQuery,
  ProjectMcpStateQuery,
  ProjectWorkflowsQuery,
  ProjectsQuery,
  ProjectWorkspaceQuery,
  TeamDetailsQuery,
  TeamsQuery,
  UsageSummaryQuery,
  WorkspaceDiffQuery,
  WorkspaceFileQuery,
  WorkspaceTreeQuery
} from "../client/queries/WorkspaceQueries.ts"
import { PlatformCapabilitiesQuery } from "../client/services/PlatformCapabilities.ts"
import {
  BRIEFINGS_MCP_TOOL_NAMES,
  BRIEFINGS_MCP_WRITE_TOOLS,
  BriefingsMcpToolkit,
  makeBriefingsToolkitHandlers
} from "../mcp/BriefingsControlPlane.ts"
import {
  ALL_MCP_SCOPES,
  makeMcpAuthMiddleware,
  requiredScopesForMcpCall,
  type McpAccountContext
} from "../mcp/OAuthServer.ts"
import { validateOutputAgainstSchema } from "../mcp/OutputSchemaValidator.ts"
import {
  OPENAGENTS_NAMESPACES,
  OPENAGENTS_TOOL_PATHS,
  ProgressiveGateway
} from "../mcp/ProgressiveGateway.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { BriefingService } from "../server/BriefingService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { MobilePushService } from "../server/MobilePushService.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import {
  BRIEFING_ROUTE_SPECS,
  BriefingRoutes
} from "../server/routes/briefingRoutes.ts"
import { isValidRouteAuthScope, REGISTERED_ROUTE_MODULES } from "../server/routes/routeAuth.ts"
import {
  canonicalizeBriefingUrl,
  computeBriefingDedupeKey,
  extractKnowledgeArtifactsFromSnapshot,
  inferWorkspaceMode,
  parseFeedXml,
  scoreBriefingCandidate,
  validateBriefingSourceUrl,
  type BriefingItemRecord
} from "@openagentsinc/shared/briefings.ts"
import type { ConversationSummary } from "@openagentsinc/shared/cloud-wire.ts"
import { EMPTY_ENV_ID } from "@openagentsinc/shared/environments.ts"
import { resolveAdaptiveWorkbenchTabs } from "@openagentsinc/shared/right-panel.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { ThreadDetailsCard } from "@openagentsinc/ui/ai"

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const confectModules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeConfectLayer = () => TestConfect_.layer(confectSchema, convexSchema, confectModules)

const aliceIdentity = {
  subject: "acct_alice_brf_01",
  issuer: "https://openagents.com",
  email: "alice-briefings@openagents.com",
  sid: "sid_alice_brf_1",
  trust: "L2"
}

const bobIdentity = {
  subject: "acct_bob_brf_02",
  issuer: "https://openagents.com",
  email: "bob-briefings@openagents.com",
  sid: "sid_bob_brf_2",
  trust: "L1"
}

const makeAuth = () =>
  Auth.make({
    mode: "required",
    sessionSecret: "briefings-test-session-secret-0123456789!",
    apiTokens: new Map(),
    defaultDevAccount: "acct_dev"
  })

const makeAccountCtx = (
  accountId: string,
  scopes: ReadonlyArray<string>
): McpAccountContext => ({
  accountId,
  kind: "person",
  label: accountId,
  email: `${accountId}@openagents.com`,
  sessionId: `mcp_${accountId}`,
  scopes,
  origin: "https://openagents.com"
})

const textOf = (node: TestHost.TestNode): string => {
  if (node._tag === "Text") return node.text
  if (node._tag !== "Element") return ""
  return node.children.map(textOf).join("")
}

const attrOf = (node: TestHost.TestNode, key: string): string | undefined =>
  node._tag === "Element" ? node.attrs[key] : undefined

// ---- Fixtures: Real arXiv Atom + RSS 2.0 Feeds (Signal + Slop + Muted) ----

const SAMPLE_ARXIV_ATOM_XML = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <title>ArXiv cs.AI Query</title>
  <entry>
    <id>https://arxiv.org/abs/2611.12345v1</id>
    <published>2026-11-29T10:00:00Z</published>
    <updated>2026-11-29T10:00:00Z</updated>
    <title>Deterministic Capability Isolation for ACP Browser Agents</title>
    <summary>We present a formal verification architecture and benchmark evaluation for browser-agent sandboxing over ACP with type-safe Effect runtimes and sub-15ms policy latency.</summary>
    <author><name>Ada Lovelace</name></author>
    <link href="https://arxiv.org/abs/2611.12345" rel="alternate" type="text/html" />
    <arxiv:primary_category term="cs.AI" />
    <category term="cs.AI" />
    <category term="browser-agent" />
  </entry>
  <entry>
    <id>https://arxiv.org/abs/2611.54321v1</id>
    <published>2026-11-29T09:00:00Z</published>
    <updated>2026-11-29T09:00:00Z</updated>
    <title>Decentralized Crypto Yield Tokenomics on L2 Rollups</title>
    <summary>An empirical review of crypto tokenomics and staking incentives across rollups.</summary>
    <author><name>Satoshi Example</name></author>
    <link href="https://arxiv.org/abs/2611.54321" rel="alternate" type="text/html" />
    <category term="crypto" />
  </entry>
</feed>`

const SAMPLE_RSS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Systems &amp; Agent Engineering</title>
    <item>
      <title><![CDATA[Effect v4 Structured Concurrency & Typed MCP Runtime Release Notes]]></title>
      <link>https://effect.website/blog/effect-v4-mcp-runtime?utm_source=hn&amp;ref=frontpage</link>
      <description><![CDATA[<p>Deep architecture postmortem and benchmark evaluation of Effect v4 scoped layers for ACP &amp; MCP tool runtimes.</p>]]></description>
      <pubDate>Sun, 29 Nov 2026 11:00:00 GMT</pubDate>
      <category>effect</category>
      <category>acp</category>
    </item>
    <item>
      <title>TOP 10 AI TOOLS YOU WON'T BELIEVE!!! 10x YOUR OUTPUT NOW!!!</title>
      <link>https://slop.example.com/top-10-ai-tools</link>
      <description>Sponsored post! Use code SLOP50 for a limited-time offer and bookmark this thread before it is gone!!!</description>
      <pubDate>Sun, 29 Nov 2026 11:05:00 GMT</pubDate>
      <category>hype</category>
    </item>
  </channel>
</rss>`

const makeFixtureFetch = (): typeof fetch =>
  (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    if (url.startsWith("https://export.arxiv.org/")) {
      return new Response(SAMPLE_ARXIV_ATOM_XML, {
        status: 200,
        headers: { "content-type": "application/atom+xml" }
      })
    }
    if (url.startsWith("https://effect.website/")) {
      return new Response(SAMPLE_RSS_XML, {
        status: 200,
        headers: { "content-type": "application/rss+xml" }
      })
    }
    if (url.startsWith("https://redirect-evil.example/")) {
      return new Response("", {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" }
      })
    }
    return new Response("Not Found", { status: 404 })
  }) as typeof fetch

// ---- 1. Pure Workspace Mode Inference, Feed Parser, SSRF Guard & Anti-Slop Scorer ----

describe("ADE-4 Pure Knowledge Mode, XML Feed Parser, SSRF Guard & Anti-Slop Scorer (#52)", () => {
  it("auto-infers code vs knowledge workspace mode deterministically with zero UI toggles", () => {
    expect(inferWorkspaceMode({ hasGitRepo: true, repoCount: 2 })).toBe("code")
    expect(inferWorkspaceMode({ repoCount: 1 })).toBe("code")
    expect(inferWorkspaceMode({ hasGitRepo: false, repoCount: 0 })).toBe("knowledge")
    expect(inferWorkspaceMode({ repoCount: 0 })).toBe("knowledge")
    expect(inferWorkspaceMode({ runtimeHasWorkspaceFs: false, repoCount: 2 })).toBe("knowledge")
    expect(inferWorkspaceMode({ workspacePath: "/knowledge/papers" })).toBe("knowledge")
    expect(inferWorkspaceMode({ workspacePath: "" })).toBe("knowledge")
    expect(inferWorkspaceMode({ workspacePath: "/workspace/openagents" })).toBe("code")
    expect(inferWorkspaceMode({ repoCount: 0, explicitMode: "code" })).toBe("code")
    expect(inferWorkspaceMode({ repoCount: 2, explicitMode: "knowledge" })).toBe("knowledge")
  })

  it("adapts resolveAdaptiveWorkbenchTabs to Sources | Canvas | Drafts | Side Chat in knowledge mode while keeping code mode intact", () => {
    const knowledgePlan = resolveAdaptiveWorkbenchTabs(null, { workspaceMode: "knowledge" })
    expect(knowledgePlan.mode).toBe("knowledge")
    expect(knowledgePlan.supportsLocalWorkspaceQueries).toBe(false)
    expect(knowledgePlan.defaultActiveTabId).toBe("sources")
    expect(knowledgePlan.defaultTabs.map((t) => t.title)).toEqual([
      "Sources",
      "Canvas",
      "Drafts",
      "Side Chat"
    ])
    expect(knowledgePlan.defaultTabs.map((t) => t.kind)).toEqual([
      "sources",
      "canvas",
      "drafts",
      "side-chat"
    ])

    // Backward compatibility: omitting options keeps default workspace tabs 100% unchanged
    const codePlan = resolveAdaptiveWorkbenchTabs(null)
    expect(codePlan.mode).toBe("workspace")
    expect(codePlan.supportsLocalWorkspaceQueries).toBe(true)
    expect(codePlan.defaultTabs.map((t) => t.kind)).toEqual([
      "diff",
      "files",
      "terminal",
      "preview",
      "activity"
    ])
  })

  it("parses real arXiv Atom & RSS 2.0 XML feeds cleanly without external npm packages", () => {
    const arxivEntries = parseFeedXml(SAMPLE_ARXIV_ATOM_XML, "arxiv")
    expect(arxivEntries.length).toBe(2)
    expect(arxivEntries[0]!.title).toBe("Deterministic Capability Isolation for ACP Browser Agents")
    expect(arxivEntries[0]!.canonicalUrl).toBe("https://arxiv.org/abs/2611.12345")
    expect(arxivEntries[0]!.categories).toContain("cs.ai")
    expect(arxivEntries[0]!.authors).toContain("Ada Lovelace")

    const rssEntries = parseFeedXml(SAMPLE_RSS_XML, "rss")
    expect(rssEntries.length).toBe(2)
    expect(rssEntries[0]!.title).toBe(
      "Effect v4 Structured Concurrency & Typed MCP Runtime Release Notes"
    )
    // Tracking params stripped during canonicalization!
    expect(rssEntries[0]!.canonicalUrl).toBe("https://effect.website/blog/effect-v4-mcp-runtime")
    expect(rssEntries[0]!.summary).not.toContain("<p>")
    expect(rssEntries[0]!.categories).toEqual(["effect", "acp"])

    // Same canonical URL with different tracking params yields identical dedupeKey
    const k1 = computeBriefingDedupeKey(
      canonicalizeBriefingUrl("https://effect.website/blog/effect-v4-mcp-runtime?utm_source=hn")
    )
    const k2 = computeBriefingDedupeKey(
      canonicalizeBriefingUrl("https://www.effect.website/blog/effect-v4-mcp-runtime/?ref=twitter")
    )
    expect(k1).toBe(k2)
  })

  it("enforces strict SSRF validation on briefing source URLs while permitting public HTTPS feed queries", () => {
    const validArxiv = validateBriefingSourceUrl(
      "https://export.arxiv.org/api/query?search_query=cat:cs.AI&max_results=10"
    )
    expect(validArxiv.ok).toBe(true)

    const blockedUrls = [
      "http://export.arxiv.org/api/query",
      "https://127.0.0.1/rss.xml",
      "https://localhost/feed.xml",
      "https://169.254.169.254/latest/meta-data/",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://10.0.0.5/internal-rss",
      "https://172.16.4.2/feed",
      "https://192.168.1.1/feed.xml",
      "https://[::1]/feed.xml",
      "https://[fd00::1]/feed.xml",
      "https://user:secret@effect.website/rss.xml",
      "file:///etc/passwd",
      "https://effect.website/rss.xml#fragment"
    ]
    for (const bad of blockedUrls) {
      const res = validateBriefingSourceUrl(bad)
      expect(res.ok, `Expected SSRF guard to reject "${bad}"`).toBe(false)
    }
  })

  it("scores high-signal items above threshold, penalizes clickbait slop, and drops muted/seen items", () => {
    const highSignal = scoreBriefingCandidate(
      {
        title: "Deterministic Capability Isolation for ACP Browser Agents",
        summary:
          "Formal verification architecture and benchmark evaluation for browser-agent sandboxing over ACP with Effect runtimes.",
        canonicalUrl: "https://arxiv.org/abs/2611.12345",
        topics: ["cs.ai", "browser-agent"],
        sourceKind: "arxiv"
      },
      {
        interestTopics: ["effect", "acp", "browser-agent"],
        mutedTopics: ["crypto"],
        seenKeys: new Set()
      }
    )
    expect(highSignal.seen).toBe(false)
    expect(highSignal.muted).toBe(false)
    expect(highSignal.score).toBeGreaterThanOrEqual(80)
    expect(highSignal.matchedTopics).toContain("acp")

    const slop = scoreBriefingCandidate(
      {
        title: "TOP 10 AI TOOLS YOU WON'T BELIEVE!!! 10x YOUR OUTPUT NOW!!!",
        summary:
          "Sponsored post! Use code SLOP50 for a limited-time offer and bookmark this thread before it is gone!!!",
        canonicalUrl: "https://slop.example.com/top-10-ai-tools",
        topics: ["hype"],
        sourceKind: "rss"
      },
      {
        interestTopics: ["effect", "acp"],
        mutedTopics: ["crypto"],
        seenKeys: new Set()
      }
    )
    expect(slop.score).toBeLessThan(30)
    expect(slop.slopSignals.length).toBeGreaterThanOrEqual(2)

    const muted = scoreBriefingCandidate(
      {
        title: "Decentralized Crypto Yield Tokenomics on L2 Rollups",
        summary: "Crypto tokenomics analysis.",
        canonicalUrl: "https://arxiv.org/abs/2611.54321",
        topics: ["crypto"],
        sourceKind: "arxiv"
      },
      {
        interestTopics: ["effect"],
        mutedTopics: ["crypto"],
        seenKeys: new Set()
      }
    )
    expect(muted.muted).toBe(true)
    expect(muted.score).toBe(0)

    const seen = scoreBriefingCandidate(
      {
        title: "Already Seen Paper",
        summary: "Detailed paper on ACP.",
        canonicalUrl: "https://arxiv.org/abs/2611.12345",
        dedupeKey: "brf_already_seen",
        sourceKind: "arxiv"
      },
      {
        interestTopics: ["acp"],
        mutedTopics: [],
        seenKeys: new Set(["brf_already_seen"])
      }
    )
    expect(seen.seen).toBe(true)
    expect(seen.score).toBe(0)
  })
})

// ---- 2. Confect briefingSubscriptions & briefingItems CRUD, Isolation & Idempotency ----

describe("ADE-4 Confect briefingSubscriptions & briefingItems Tables (#52)", () => {
  it.effect(
    "enforces RequireAccount, strict account isolation, idempotent upsertItemByDedupeKey, and muteTopic",
    () =>
      Effect.gen(function*() {
        expect(typeof briefingsConvex.listSources).toBe("function")
        expect(typeof briefingsConvex.upsertItemByDedupeKey).toBe("function")

        const tc = yield* TestConfect
        const alice = tc.withIdentity(aliceIdentity)
        const bob = tc.withIdentity(bobIdentity)

        // 1. Unauthenticated caller fails closed with UnauthenticatedError
        const anonRes = yield* tc.query(refs.public.briefings.listSources, {}).pipe(Effect.result)
        expect(Result.isFailure(anonRes)).toBe(true)
        if (Result.isFailure(anonRes)) {
          expect(anonRes.failure).toBeInstanceOf(UnauthenticatedError)
        }

        // 2. Alice subscribes a source
        const sub = yield* alice.mutation(refs.public.briefings.upsertSource, {
          subscriptionId: "bsub_arxiv_ai",
          kind: "arxiv",
          label: "arXiv cs.AI",
          url: "https://export.arxiv.org/api/query?search_query=cat:cs.AI",
          topics: ["effect", "acp", "browser-agent"],
          mutedTopics: [],
          minSignalScore: 60,
          enabled: true,
          nowMs: 1_760_000_000_000
        })
        expect(sub.accountId).toBe(aliceIdentity.subject)
        expect(sub.topics).toEqual(["effect", "acp", "browser-agent"])

        // 3. Bob sees zero of Alice's sources and cannot remove/modify Alice's source
        const bobSources = yield* bob.query(refs.public.briefings.listSources, {})
        expect(bobSources).toHaveLength(0)

        const bobRemove = yield* bob
          .mutation(refs.public.briefings.removeSource, { subscriptionId: sub.subscriptionId })
          .pipe(Effect.result)
        expect(Result.isFailure(bobRemove)).toBe(true)
        if (Result.isFailure(bobRemove)) {
          expect(bobRemove.failure).toBeInstanceOf(BriefingForbiddenError)
        }

        // 4. Idempotent upsertItemByDedupeKey: calling twice creates ZERO duplicates!
        const firstUpsert = yield* alice.mutation(refs.public.briefings.upsertItemByDedupeKey, {
          itemId: "brit_paper_1",
          subscriptionId: sub.subscriptionId,
          canonicalUrl: "https://arxiv.org/abs/2611.12345",
          dedupeKey: "brf_dedupe_paper_1",
          title: "Deterministic Capability Isolation for ACP Browser Agents",
          sourceLabel: "arXiv cs.AI",
          summary: "Formal verification for browser-agent sandboxing over ACP.",
          signalScore: 92,
          topics: ["acp", "browser-agent"],
          publishedAtMs: 1_760_000_000_000,
          ingestedAtMs: 1_760_000_001_000
        })
        expect(firstUpsert.inserted).toBe(true)

        const secondUpsert = yield* alice.mutation(refs.public.briefings.upsertItemByDedupeKey, {
          itemId: "brit_paper_1_dup",
          subscriptionId: sub.subscriptionId,
          canonicalUrl: "https://arxiv.org/abs/2611.12345",
          dedupeKey: "brf_dedupe_paper_1",
          title: "Deterministic Capability Isolation for ACP Browser Agents",
          sourceLabel: "arXiv cs.AI",
          summary: "Duplicate attempt should be ignored idempotently.",
          signalScore: 92,
          topics: ["acp", "browser-agent"],
          publishedAtMs: 1_760_000_000_000,
          ingestedAtMs: 1_760_000_002_000
        })
        expect(secondUpsert.inserted).toBe(false)
        expect(secondUpsert.item.itemId).toBe("brit_paper_1")

        const aliceItems = yield* alice.query(refs.public.briefings.listItems, {})
        expect(aliceItems).toHaveLength(1)

        // 5. Bob cannot mutate Alice's briefing item status
        const bobMark = yield* bob
          .mutation(refs.public.briefings.updateItemStatus, {
            itemId: "brit_paper_1",
            status: "read"
          })
          .pipe(Effect.result)
        expect(Result.isFailure(bobMark)).toBe(true)
        if (Result.isFailure(bobMark)) {
          expect(bobMark.failure).toBeInstanceOf(BriefingForbiddenError)
        }

        // 6. Alice saves item and mutes a topic
        const saved = yield* alice.mutation(refs.public.briefings.updateItemStatus, {
          itemId: "brit_paper_1",
          status: "saved"
        })
        expect(saved?.status).toBe("saved")

        const muteRes = yield* alice.mutation(refs.public.briefings.muteTopic, {
          topic: "crypto"
        })
        expect(muteRes.topic).toBe("crypto")
        expect(muteRes.updatedSources).toBe(1)

        const updatedSources = yield* alice.query(refs.public.briefings.listSources, {})
        expect(updatedSources[0]!.mutedTopics).toContain("crypto")
      }).pipe(Effect.provide(makeConfectLayer()))
  )
})

// ---- 3. BriefingService: MemoryLedgerStore Deduplication, SSRF Redirect Guard & Mobile Push ----

describe("ADE-4 BriefingService: MemoryLedgerStore Deduplication, Anti-Slop & MobilePush (#52)", () => {
  it.effect(
    "ingests high-signal feeds, filters slop/muted topics, pushes mobile alerts, blocks SSRF redirects, and produces ZERO duplicates across repeated runs",
    () =>
      Effect.gen(function*() {
        const memoryLedger = MemoryLedgerStore.makeMemory()
        const mobilePush = MobilePushService.makeMemory()
        const fetchImpl = makeFixtureFetch()

        // Register Alice's push device so high-signal drops dispatch MobilePush notifications
        yield* mobilePush.registerDevice("acct_alice", {
          deviceId: "iphone_alice_1",
          platform: "ios",
          pushToken: "apns_tok_alice_briefings_001",
          preferences: {
            notificationsEnabled: true,
            notifyOnCompletion: true
          }
        })

        const service = BriefingService.makeMemory({
          fetchImpl,
          memoryLedger,
          mobilePush
        })

        // SSRF URL rejected immediately at subscribe time
        const ssrfErr = yield* service
          .subscribeSource("acct_alice", {
            kind: "rss",
            url: "https://169.254.169.254/latest/meta-data/",
            label: "Metadata"
          })
          .pipe(Effect.result)
        expect(Result.isFailure(ssrfErr)).toBe(true)

        // Subscribe arXiv cs.AI + Effect RSS + an evil redirect source
        yield* service.subscribeSource("acct_alice", {
          kind: "arxiv",
          label: "arXiv cs.AI",
          url: "https://export.arxiv.org/api/query?search_query=cat:cs.AI",
          topics: ["effect", "acp", "browser-agent"],
          mutedTopics: ["crypto"],
          minSignalScore: 60
        })
        yield* service.subscribeSource("acct_alice", {
          kind: "rss",
          label: "Effect Blog",
          url: "https://effect.website/rss.xml",
          topics: ["effect", "acp", "mcp"],
          mutedTopics: [],
          minSignalScore: 60
        })
        yield* service.subscribeSource("acct_alice", {
          kind: "rss",
          label: "Evil Redirect",
          url: "https://redirect-evil.example/feed.xml",
          topics: ["effect"],
          minSignalScore: 55
        })

        // Run #1: ingests 2 high-signal items, drops 1 clickbait slop, skips 1 muted crypto item, blocks SSRF redirect!
        const run1 = yield* service.runBriefingsNow("acct_alice", {
          nowMs: 1_760_000_100_000,
          notifyThreshold: 75
        })
        expect(run1.sourcesChecked).toBe(3)
        expect(run1.ingestedCount).toBe(2)
        expect(run1.filteredSlopCount).toBe(1)
        expect(run1.mutedSkippedCount).toBe(1)
        expect(run1.errors).toHaveLength(1)
        expect(run1.errors[0]!.message).toContain("SSRF")
        expect(run1.notifiedCount).toBeGreaterThanOrEqual(1)

        // Verify mobile push actually recorded high-signal transition(s)
        const transitions = yield* mobilePush.listRecordedTransitions("acct_alice")
        expect(transitions.length).toBeGreaterThanOrEqual(1)
        expect(transitions[0]!.conversationId).toBe("briefings")

        // Verify provenance-backed MemoryLedgerStore recorded seen facts!
        const ledgerSearch = yield* memoryLedger.searchFacts("acct_alice", {
          scope: "user",
          ownerKey: "acct_alice",
          limit: 50
        })
        const seenFacts = ledgerSearch.facts.filter((f) => f.fact.key.startsWith("briefing:seen:"))
        expect(seenFacts.length).toBe(2)

        // Run #2 (same service): MUST produce ZERO duplicate briefing items!
        const run2 = yield* service.runBriefingsNow("acct_alice", {
          nowMs: 1_760_000_200_000
        })
        expect(run2.ingestedCount).toBe(0)
        expect(run2.dedupedCount).toBe(2)
        expect(run2.items).toHaveLength(0)

        const listedAfterRun2 = yield* service.listBriefings("acct_alice")
        expect(listedAfterRun2.items).toHaveLength(2)
        expect(listedAfterRun2.unreadCount).toBe(2)

        // Run #3 (brand new BriefingService instance sharing ONLY the MemoryLedgerStore!):
        // Proves provenance-backed MemoryLedgerStore prevents duplicates even across restarts!
        const freshService = BriefingService.makeMemory({
          fetchImpl,
          memoryLedger,
          mobilePush
        })
        yield* freshService.subscribeSource("acct_alice", {
          kind: "arxiv",
          label: "arXiv cs.AI",
          url: "https://export.arxiv.org/api/query?search_query=cat:cs.AI",
          topics: ["effect", "acp", "browser-agent"],
          minSignalScore: 60
        })
        const run3 = yield* freshService.runBriefingsNow("acct_alice", {
          nowMs: 1_760_000_300_000
        })
        expect(run3.ingestedCount).toBe(0)
        expect(run3.dedupedCount).toBe(1) // arXiv paper deduped via MemoryLedgerStore; crypto skipped via ledger muted fact!
        expect(run3.mutedSkippedCount).toBe(1)
      })
  )
})

// ---- 4. Authenticated /api/briefings/* HTTP Routes & Route Auth Policy ----

describe("ADE-4 Authenticated /api/briefings/* HTTP Routes (#52)", () => {
  it.effect(
    "declares all routes with authScope='authenticated' and enforces auth & account isolation end-to-end",
    () =>
      Effect.gen(function*() {
        expect(REGISTERED_ROUTE_MODULES).toContain("briefingRoutes")
        expect(BRIEFING_ROUTE_SPECS).toHaveLength(6)
        for (const spec of BRIEFING_ROUTE_SPECS) {
          expect(isValidRouteAuthScope(spec.authScope)).toBe(true)
          expect(spec.authScope).toBe("authenticated")
        }

        const auth = makeAuth()
        const briefings = BriefingService.makeMemory({
          fetchImpl: makeFixtureFetch(),
          memoryLedger: MemoryLedgerStore.makeMemory()
        })

        const web = HttpRouter.toWebHandler(
          BriefingRoutes.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(Auth, auth),
                Layer.succeed(BriefingService, briefings),
                HttpServer.layerServices
              )
            )
          )
        )

        try {
          // 1. Unauthenticated rejected with 401
          const unauthRes = yield* Effect.promise(() =>
            web.handler(new Request("http://localhost/api/briefings"))
          )
          expect(unauthRes.status).toBe(401)

          const aliceToken = signSessionToken(
            {
              accountId: "acct_alice_http",
              kind: "person",
              label: "Alice",
              email: "alice@openagents.com"
            },
            auth.sessionSecret
          )
          const bobToken = signSessionToken(
            {
              accountId: "acct_bob_http",
              kind: "person",
              label: "Bob",
              email: "bob@openagents.com"
            },
            auth.sessionSecret
          )
          const aliceHeaders = {
            authorization: `Bearer ${aliceToken}`,
            "content-type": "application/json"
          }
          const bobHeaders = {
            authorization: `Bearer ${bobToken}`,
            "content-type": "application/json"
          }

          // 2. SSRF URL rejected with 400
          const badSubRes = yield* Effect.promise(() =>
            web.handler(
              new Request("http://localhost/api/briefings/sources", {
                method: "POST",
                headers: aliceHeaders,
                body: JSON.stringify({
                  kind: "rss",
                  url: "https://127.0.0.1/private.xml",
                  label: "Loopback"
                })
              })
            )
          )
          expect(badSubRes.status).toBe(400)

          // 3. Alice subscribes arXiv feed, lists sources, runs briefings, lists items
          const subRes = yield* Effect.promise(() =>
            web.handler(
              new Request("http://localhost/api/briefings/sources", {
                method: "POST",
                headers: aliceHeaders,
                body: JSON.stringify({
                  kind: "arxiv",
                  url: "https://export.arxiv.org/api/query?search_query=cat:cs.AI",
                  label: "arXiv cs.AI",
                  topics: ["acp", "browser-agent"],
                  mutedTopics: ["crypto"]
                })
              })
            )
          )
          expect(subRes.status).toBe(201)

          const sourcesRes = yield* Effect.promise(() =>
            web.handler(new Request("http://localhost/api/briefings/sources", { headers: aliceHeaders }))
          )
          expect(sourcesRes.status).toBe(200)
          const sourcesJson = (yield* Effect.promise(() => sourcesRes.json())) as { count: number }
          expect(sourcesJson.count).toBe(1)

          const runRes = yield* Effect.promise(() =>
            web.handler(
              new Request("http://localhost/api/briefings/run", {
                method: "POST",
                headers: aliceHeaders,
                body: JSON.stringify({})
              })
            )
          )
          expect(runRes.status).toBe(200)
          const runJson = (yield* Effect.promise(() => runRes.json())) as {
            ingestedCount: number
            items: Array<BriefingItemRecord>
          }
          expect(runJson.ingestedCount).toBe(1)
          const itemId = runJson.items[0]!.itemId

          // 4. PATCH /api/briefings/:itemId updates Alice's item, rejects Bob with 403
          const bobPatch = yield* Effect.promise(() =>
            web.handler(
              new Request(`http://localhost/api/briefings/${encodeURIComponent(itemId)}`, {
                method: "PATCH",
                headers: bobHeaders,
                body: JSON.stringify({ status: "read" })
              })
            )
          )
          expect(bobPatch.status).toBe(403)

          const alicePatch = yield* Effect.promise(() =>
            web.handler(
              new Request(`http://localhost/api/briefings/${encodeURIComponent(itemId)}`, {
                method: "PATCH",
                headers: aliceHeaders,
                body: JSON.stringify({ status: "saved" })
              })
            )
          )
          expect(alicePatch.status).toBe(200)
          const patchJson = (yield* Effect.promise(() => alicePatch.json())) as {
            item: BriefingItemRecord
          }
          expect(patchJson.item.status).toBe("saved")

          // 5. POST /api/briefings/mute mutes topic
          const muteRes = yield* Effect.promise(() =>
            web.handler(
              new Request("http://localhost/api/briefings/mute", {
                method: "POST",
                headers: aliceHeaders,
                body: JSON.stringify({ topic: "nft" })
              })
            )
          )
          expect(muteRes.status).toBe(200)

          const listRes = yield* Effect.promise(() =>
            web.handler(new Request("http://localhost/api/briefings", { headers: aliceHeaders }))
          )
          expect(listRes.status).toBe(200)
          const listJson = (yield* Effect.promise(() => listRes.json())) as {
            items: Array<BriefingItemRecord>
            mutedTopics: Array<string>
          }
          expect(listJson.items).toHaveLength(1)
          expect(listJson.mutedTopics).toContain("nft")
        } finally {
          yield* Effect.promise(() => web.dispose())
        }
      })
  )
})

// ---- 5. MCP Control Plane: 5 openagents.briefings.* Tools, OAuth Scopes, OutputSchemaValidator & ProgressiveGateway ----

describe("ADE-4 MCP Control Plane: openagents.briefings.* (5 Tools + Scopes + OutputSchemaValidator + ProgressiveGateway)", () => {
  it.effect(
    "exposes all 5 typed tools with OAuth scope enforcement, passes OutputSchemaValidator, and is discoverable in ProgressiveGateway",
    () =>
      Effect.scoped(
        Effect.gen(function*() {
          expect(OPENAGENTS_NAMESPACES).toContain("openagents.briefings")
          for (const name of BRIEFINGS_MCP_TOOL_NAMES) {
            expect(OPENAGENTS_TOOL_PATHS[name]).toBeDefined()
            expect(OPENAGENTS_TOOL_PATHS[name]!.startsWith("openagents.briefings.")).toBe(true)
          }

          // Verify OAuth scope classification
          expect(requiredScopesForMcpCall("tools/call", "briefings_list_sources")).toEqual([
            "mcp:read"
          ])
          for (const writeName of BRIEFINGS_MCP_WRITE_TOOLS) {
            expect(requiredScopesForMcpCall("tools/call", writeName)).toEqual(["mcp:write"])
          }

          const auth = makeAuth()
          const memoryLedger = MemoryLedgerStore.makeMemory()
          const briefings = BriefingService.makeMemory({
            fetchImpl: makeFixtureFetch(),
            memoryLedger
          })
          const handlers = makeBriefingsToolkitHandlers({ briefings })

          // A. Full-scope MCP client: exercise all 5 tools + validate every output against outputSchema!
          const writeReg = McpServer.toolkit(BriefingsMcpToolkit).pipe(
            Layer.provide(handlers),
            Layer.provide(
              makeMcpAuthMiddleware(auth, {
                fallbackAccount: makeAccountCtx("acct_mcp_alice", ALL_MCP_SCOPES)
              }).layer
            )
          )
          const client = yield* McpTest.makeClient(writeReg, {
            protocols: [McpProtocol.v2026_07_28],
            name: "openagents-briefings-test",
            version: "1.0.0"
          })

          const listed = yield* client.listTools()
          expect(listed.tools.map((t) => t.name).sort()).toEqual(
            [...BRIEFINGS_MCP_TOOL_NAMES].sort()
          )
          const byName = new Map(listed.tools.map((t) => [t.name, t]))

          const callAndValidate = (name: string, args: Record<string, unknown>) =>
            Effect.gen(function*() {
              const res = yield* client.callTool({ name, arguments: args })
              expect(res.isError).not.toBe(true)
              const toolMeta = byName.get(name)
              expect(toolMeta?.outputSchema).toBeDefined()
              const payload =
                res.structuredContent !== undefined
                  ? res.structuredContent
                  : JSON.parse(
                      res.content
                        .map((c) => ("text" in c && typeof c.text === "string" ? c.text : ""))
                        .join("")
                    )
              const errors = validateOutputAgainstSchema(payload, toolMeta!.outputSchema!)
              expect(
                errors,
                `OutputSchemaValidator failed for ${name}: ${errors.join("; ")}`
              ).toEqual([])
              return payload as Record<string, unknown>
            })

          // 1. briefings_subscribe
          const subOut = yield* callAndValidate("briefings_subscribe", {
            kind: "arxiv",
            url: "https://export.arxiv.org/api/query?search_query=cat:cs.AI",
            label: "arXiv cs.AI",
            topics: ["acp", "browser-agent"],
            muted_topics: ["crypto"]
          })
          expect(subOut["ok"]).toBe(true)

          // 2. briefings_list_sources
          const listOut = yield* callAndValidate("briefings_list_sources", {})
          expect(listOut["count"]).toBe(1)

          // 3. briefings_run_now
          const runOut = yield* callAndValidate("briefings_run_now", {})
          expect(runOut["ingestedCount"]).toBe(1)
          const items = runOut["items"] as Array<BriefingItemRecord>
          expect(items).toHaveLength(1)

          // 4. briefings_mark_read
          const markOut = yield* callAndValidate("briefings_mark_read", {
            item_id: items[0]!.itemId,
            status: "saved"
          })
          expect(markOut["ok"]).toBe(true)

          // 5. briefings_mute
          const muteOut = yield* callAndValidate("briefings_mute", {
            topic: "memecoins"
          })
          expect(muteOut["ok"]).toBe(true)
          expect(muteOut["topic"]).toBe("memecoins")

          // B. Read-only MCP client: briefings_list_sources succeeds; all 4 write tools rejected!
          const readOnlyReg = McpServer.toolkit(BriefingsMcpToolkit).pipe(
            Layer.provide(handlers),
            Layer.provide(
              makeMcpAuthMiddleware(auth, {
                fallbackAccount: makeAccountCtx("acct_mcp_alice", ["mcp:read"])
              }).layer
            )
          )
          const roClient = yield* McpTest.makeClient(readOnlyReg, {
            protocols: [McpProtocol.v2026_07_28],
            name: "openagents-briefings-ro-test",
            version: "1.0.0"
          })

          const roList = yield* roClient.callTool({
            name: "briefings_list_sources",
            arguments: {}
          })
          expect(roList.isError).not.toBe(true)

          const writePayloads: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
            ["briefings_subscribe", { kind: "rss", url: "https://effect.website/rss.xml" }],
            ["briefings_mute", { topic: "ads" }],
            ["briefings_run_now", {}],
            ["briefings_mark_read", { item_id: "brit_1" }]
          ]
          for (const [toolName, args] of writePayloads) {
            const denied = yield* roClient
              .callTool({ name: toolName, arguments: args })
              .pipe(Effect.result)
            expect(
              Result.isFailure(denied),
              `Expected read-only token to be rejected on ${toolName}`
            ).toBe(true)
          }

          // C. ProgressiveGateway search discovers & calls all 5 openagents.briefings.* paths
          const baseStores = Layer.mergeAll(
            GoalVerifier.layerFromEnv,
            SessionEventStore.layerMemory,
            DesktopHostHub.layerMemory,
            WorkerBackend.layerUnattached(),
            Layer.succeed(BriefingService, briefings),
            Layer.succeed(MemoryLedgerStore, memoryLedger)
          )
          const withHub = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
          const gatewayLayer = ProgressiveGateway.layer.pipe(Layer.provide(withHub))

          const searchRes = yield* Effect.gen(function*() {
            const gateway = yield* ProgressiveGateway
            const found = yield* gateway.search(
              makeAccountCtx("acct_mcp_alice", ALL_MCP_SCOPES),
              { namespace: "openagents.briefings" }
            )
            const invoked = yield* gateway.call(
              makeAccountCtx("acct_mcp_alice", ALL_MCP_SCOPES),
              { calls: { path: "openagents.briefings.list_sources", input: {} } }
            )
            return { found, invoked }
          }).pipe(Effect.provide(gatewayLayer))

          expect(searchRes.found.items.map((i) => i.path).sort()).toEqual([
            "openagents.briefings.list_sources",
            "openagents.briefings.mark_read",
            "openagents.briefings.mute",
            "openagents.briefings.run_now",
            "openagents.briefings.subscribe"
          ])
          expect(searchRes.invoked.results[0]?.ok).toBe(true)
        })
      )
  )
})

// ---- 6. @effect/ui HtmlPlay Tests: Knowledge Mode Auto-Hide + InspectorPane + Briefings Shelf ----

const knowledgeSnapshot: SessionSnapshot = {
  sessionId: "sess_knowledge_1",
  seq: 4,
  status: "ready",
  activeTurn: 1,
  title: "ACP Browser Agents Paper",
  cwd: "/knowledge/papers",
  model: "google/gemini-4-neon",
  executionTarget: "cloud",
  messages: [
    {
      id: "kmsg-1",
      role: "user",
      turn: 1,
      thinking: "",
      text: "Read [ACP Browser Agents](https://arxiv.org/abs/2611.12345) and explain it in 5 versions.",
      tools: [],
      activity: [],
      ending: null,
      streaming: false
    },
    {
      id: "kmsg-2",
      role: "assistant",
      turn: 1,
      thinking: "",
      text: [
        "Synthesized from [Effect Runtime Notes](https://effect.website/blog/effect-v4-mcp-runtime).",
        "",
        "## Draft",
        "Key takeaway: capability-separated browser sessions keep human authentication out of agent prompts while preserving verifiable audit logs."
      ].join("\n"),
      tools: [
        {
          id: "tool_html_1",
          kind: "command",
          command: "openagents.preview.html_render",
          path: "",
          found: true,
          exit: 0,
          timedOut: false,
          output: JSON.stringify({
            title: "ACP Browser Agents — 5 Perspectives",
            summary: "Five switchable explainers from ELI5 to formal threat model.",
            perspectives: ["ELI5", "Executive", "Architecture", "Skeptic", "Checklist"]
          })
        }
      ],
      activity: [],
      ending: "end_turn",
      streaming: false
    }
  ],
  pendingPermit: null,
  todos: [],
  stats: null,
  lastError: null,
  workerPid: null
}

const sampleBriefingItems: ReadonlyArray<BriefingItemRecord> = [
  {
    itemId: "brit_ui_1",
    accountId: "acct_chris",
    subscriptionId: "bsub_arxiv",
    canonicalUrl: "https://arxiv.org/abs/2611.12345",
    dedupeKey: "brf_ui_1",
    title: "Deterministic Capability Isolation for ACP Browser Agents",
    sourceLabel: "arXiv cs.AI",
    summary: "Formal verification architecture for browser-agent sandboxing over ACP.",
    signalScore: 94,
    topics: ["acp", "browser-agent"],
    status: "unread",
    publishedAtMs: Date.now() - 3_600_000,
    ingestedAtMs: Date.now() - 1_800_000
  },
  {
    itemId: "brit_ui_2",
    accountId: "acct_chris",
    subscriptionId: "bsub_effect",
    canonicalUrl: "https://effect.website/blog/effect-v4-mcp-runtime",
    dedupeKey: "brf_ui_2",
    title: "Effect v4 Scoped Layers for Typed MCP Runtimes",
    sourceLabel: "Effect Blog",
    summary: "Zero-leak service composition and streaming tool schemas in Effect v4.",
    signalScore: 88,
    topics: ["effect", "mcp"],
    status: "unread",
    publishedAtMs: Date.now() - 7_200_000,
    ingestedAtMs: Date.now() - 3_000_000
  }
]

const sampleKnowledgeConversations: ReadonlyArray<ConversationSummary> = [
  {
    id: "sess_knowledge_1",
    account: "acct_chris",
    revision: 1,
    title: "ACP Browser Agents Paper",
    sourceDevice: "web",
    workspace: "/knowledge/papers",
    pinned: false,
    archived: false,
    lastEventId: 2,
    createdAtMs: Date.now() - 60_000,
    updatedAtMs: Date.now() - 5_000
  }
]

describe("ADE-4 @effect/ui HtmlPlay: Knowledge/Reader Mode & Briefings Sidebar Shelf (#52)", () => {
  it.effect(
    "hides git/code chrome in ThreadDetailsCard and adapts InspectorPane to Sources | Canvas | Drafts | Side Chat in knowledge mode",
    () =>
      Effect.gen(function*() {
        // 1. Standalone ThreadDetailsCard in knowledge mode hides Commit/PR, Changes, and branch
        const cardPlay = yield* HtmlPlay.make(ThreadDetailsCard, {
          open: true,
          executionTarget: "cloud",
          targetLabel: "Cloud Sandbox",
          workspaceLabel: "Research Notes",
          workspaceMode: "knowledge",
          repoLabel: "should-stay-hidden",
          branchLabel: "main"
        })
        yield* cardPlay
          .expect(Locator.testId("thread-details-card"))
          .toHaveAttribute("data-workspace-mode", "knowledge")
        yield* cardPlay.expect(Locator.testId("thread-details-commit-pr-btn")).toBeAbsent()
        yield* cardPlay.expect(Locator.testId("thread-details-changes-btn")).toBeAbsent()
        yield* cardPlay.expect(Locator.testId("thread-details-branch")).toBeAbsent()
        yield* cardPlay.expect(Locator.testId("thread-details-sources-btn")).toExist()
        yield* cardPlay.expect(Locator.testId("thread-details-canvas-btn")).toExist()
        yield* cardPlay.expect(Locator.testId("thread-details-drafts-btn")).toExist()
        yield* cardPlay.expect(Locator.testId("thread-details-side-chat-btn")).toExist()

        // 2. Standalone InspectorPane in knowledge mode surfaces Sources | Canvas | Drafts | Side Chat
        const extracted = extractKnowledgeArtifactsFromSnapshot(knowledgeSnapshot)
        expect(extracted.sources).toHaveLength(2)
        expect(extracted.canvases).toHaveLength(1)
        expect(extracted.drafts).toHaveLength(1)

        const inspectorLayer = Layer.mergeAll(
          TestHost.layer(),
          WorkspaceDiffQuery.layerSsr,
          WorkspaceTreeQuery.layerSsr,
          WorkspaceFileQuery.layerSsr
        )
        yield* Effect.gen(function*() {
          const inspPlay = yield* HtmlPlay.make(InspectorPane, {
            sessionId: "sess_knowledge_1",
            activeTab: "diffs",
            snapshot: knowledgeSnapshot,
            workspaceMode: "knowledge"
          })
          yield* TestClock.adjust("30 millis")

          yield* inspPlay
            .expect(Locator.testId("inspector-pane"))
            .toHaveAttribute("data-workbench-mode", "knowledge")
          yield* inspPlay.expect(Locator.testId("tab-sources")).toExist()
          yield* inspPlay.expect(Locator.testId("tab-canvas")).toExist()
          yield* inspPlay.expect(Locator.testId("tab-drafts")).toExist()
          yield* inspPlay.expect(Locator.testId("tab-side-chat")).toExist()
          // Git/code tabs are hidden in knowledge mode
          yield* inspPlay.expect(Locator.testId("tab-diffs")).toBeAbsent()
          yield* inspPlay.expect(Locator.testId("tab-files")).toBeAbsent()
          yield* inspPlay.expect(Locator.testId("tab-terminal")).toBeAbsent()

          // Default active tab is Sources with extracted citations
          yield* inspPlay.expect(Locator.testId("inspector-sources-pane")).toExist()
          yield* inspPlay.expect(Locator.testId("inspector-source-item-1")).toExist()

          // Switch to Canvas tab -> shows html_render "5 versions" explainer!
          yield* inspPlay.click(Locator.testId("tab-canvas"))
          yield* TestClock.adjust("20 millis")
          yield* inspPlay.expect(Locator.testId("inspector-canvas-pane")).toExist()
          expect(textOf(inspPlay.root.get(Locator.testId("inspector-canvas-item-1")))).toContain(
            "5 versions"
          )

          // Switch to Drafts tab -> shows extracted Draft!
          yield* inspPlay.click(Locator.testId("tab-drafts"))
          yield* TestClock.adjust("20 millis")
          yield* inspPlay.expect(Locator.testId("inspector-drafts-pane")).toExist()
          yield* inspPlay.expect(Locator.testId("inspector-draft-item-1")).toExist()
        }).pipe(Effect.provide(inspectorLayer))
      }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect(
    "auto-infers Knowledge mode on non-repo thread in App and renders quiet Briefings sidebar shelf with Talk to it, 5 versions, Save to Library, and Mute topic",
    () => {
      const statusUpdates: Array<{ readonly itemId: string; readonly status: string }> = []
      const mutedTopics: Array<string> = []

      const appLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat/sess_knowledge_1" }),
        TestHost.layer(),
        SessionCommandsNoop,
        UpdateBriefingStatusCommand.toLayer(({ itemId, status }) =>
          Effect.sync(() => {
            statusUpdates.push({ itemId, status })
            return UpdateBriefingStatusAck.Updated({ itemId, status })
          })
        ),
        MuteBriefingTopicCommand.toLayer(({ topic }) =>
          Effect.sync(() => {
            mutedTopics.push(topic)
            return MuteBriefingTopicAck.Muted({ topic, mutedItems: 1 })
          })
        ),
        SessionStream.toLayer(() => Stream.succeed(knowledgeSnapshot)),
        ConversationsStreamQuery.toLayer(({ archived }) =>
          Stream.succeed({
            conversations: archived === true ? [] : [...sampleKnowledgeConversations],
            confirmed: true
          })
        ),
        BriefingsQuery.toLayer(() =>
          Effect.succeed({
            items: [...sampleBriefingItems],
            sources: [],
            mutedTopics: [],
            unreadCount: sampleBriefingItems.length,
            checkedAtMs: Date.now()
          })
        ),
        // Non-repo default environment ("Empty Workspace", 0 repos) -> auto-infers Knowledge mode!
        EnvironmentsQuery.toLayer(() =>
          Effect.succeed({
            environments: [
              {
                id: EMPTY_ENV_ID,
                name: "Research Workspace",
                description: "Non-repo reading & research workspace",
                image: "oa-sandbox:trixie-coax",
                repos: [],
                setupCommand: "",
                isDefault: true,
                builtIn: true,
                updatedAtMs: Date.now()
              }
            ],
            cachedRepos: []
          })
        ),
        AuthStatusQuery.layerSsr,
        HealthQuery.layerSsr,
        TeamsQuery.layerSsr,
        TeamDetailsQuery.layerSsr,
        ProjectsQuery.layerSsr,
        ProjectWorkspaceQuery.layerSsr,
        ProjectMcpStateQuery.layerSsr,
        ProjectWorkflowsQuery.layerSsr,
        AccountBalancesQuery.layerSsr,
        UsageSummaryQuery.layerSsr,
        IntrospectQuery.layerSsr,
        DesktopHostsQuery.layerSsr,
        WorkspaceDiffQuery.layerSsr,
        WorkspaceTreeQuery.layerSsr,
        WorkspaceFileQuery.layerSsr,
        DesktopQueriesWeb,
        DiagnosticsQueriesSsr,
        ProviderAccountQueriesSsr,
        RuntimeQueriesSsr,
        BrowserSessionQueriesSsr,
        ConsumerAppsQueriesSsr,
        SovereignIdentityQueriesSsr,
        MobilePushQueriesSsr,
        SourceControlQueriesSsr,
        PublicProjectQueriesSsr,
        PlatformCapabilitiesQuery.layerWeb
      )

      return Effect.gen(function*() {
        window.localStorage.clear()
        const play = yield* HtmlPlay.make(App, {
          route: AppRoute.Conversation({ params: { id: "sess_knowledge_1" } })
        })
        yield* TestClock.adjust("80 millis")

        // 1. Auto-inferred Knowledge mode hides git/code chrome from ThreadDetailsCard and composer sub-bar!
        yield* play
          .expect(Locator.testId("thread-details-card"))
          .toHaveAttribute("data-workspace-mode", "knowledge")
        yield* play.expect(Locator.testId("thread-details-commit-pr-btn")).toBeAbsent()
        yield* play.expect(Locator.testId("thread-details-changes-btn")).toBeAbsent()
        yield* play.expect(Locator.testId("thread-details-branch")).toBeAbsent()
        yield* play.expect(Locator.testId("thread-details-sources-btn")).toExist()

        const composerSubbarText = textOf(play.root.get(Locator.testId("oa-composer-subbar")))
        expect(composerSubbarText).not.toContain("2 repos")
        expect(composerSubbarText).not.toContain("main")

        // 2. Clicking Sources on ThreadDetailsCard opens InspectorPane in Knowledge mode (Sources / Canvas / Drafts / Side Chat)
        yield* play.click(Locator.testId("thread-details-sources-btn"))
        yield* TestClock.adjust("30 millis")
        yield* play
          .expect(Locator.testId("inspector-pane"))
          .toHaveAttribute("data-workbench-mode", "knowledge")
        yield* play.expect(Locator.testId("tab-sources")).toExist()
        yield* play.expect(Locator.testId("tab-canvas")).toExist()
        yield* play.expect(Locator.testId("tab-drafts")).toExist()
        yield* play.expect(Locator.testId("tab-side-chat")).toExist()

        // 3. Quiet Briefings bottom sidebar shelf exists alongside Active / Snoozed / Settled / Archive
        yield* play.expect(Locator.testId("sidebar-filter-briefings")).toExist()
        yield* play.expect(Locator.testId("sidebar-filter-briefings-count")).toHaveText("2")

        // 4. Clicking Briefings shelf reveals monochrome signal cards with all 4 1-click actions
        yield* play.click(Locator.testId("sidebar-filter-briefings"))
        yield* TestClock.adjust("30 millis")
        yield* play.expect(Locator.testId("briefings-panel")).toExist()
        yield* play.expect(Locator.testId("briefing-card-brit_ui_1")).toExist()
        yield* play.expect(Locator.testId("briefing-talk-brit_ui_1")).toHaveText("Talk to it")
        yield* play.expect(Locator.testId("briefing-five-versions-brit_ui_1")).toHaveText("5 versions")
        yield* play.expect(Locator.testId("briefing-save-brit_ui_1")).toHaveText("Save to Library")
        yield* play.expect(Locator.testId("briefing-mute-brit_ui_1")).toHaveText("Mute topic")

        // 5. Clicking Save to Library saves item optimistically and invokes UpdateBriefingStatusCommand
        yield* play.click(Locator.testId("briefing-save-brit_ui_1"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("briefing-save-brit_ui_1")).toHaveText("Saved")
        expect(statusUpdates).toContainEqual({ itemId: "brit_ui_1", status: "saved" })

        // 6. Clicking Mute topic hides the second card and invokes MuteBriefingTopicCommand
        yield* play.click(Locator.testId("briefing-mute-brit_ui_2"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("briefing-card-brit_ui_2")).toBeAbsent()
        expect(mutedTopics).toContain("effect")

        // 7. Clicking Talk to it marks item read and routes cleanly to chat with prompt
        yield* play.click(Locator.testId("briefing-talk-brit_ui_1"))
        yield* TestClock.adjust("30 millis")
        expect(statusUpdates).toContainEqual({ itemId: "brit_ui_1", status: "read" })

        // Verify sidebar still has overflow-x-hidden
        const sidebarNode = play.root.get(Locator.testId("workspace-sidebar"))
        expect(attrOf(sidebarNode, "class") ?? "").toContain("overflow-x-hidden")
      }).pipe(Effect.provide(appLayer))
    }
  )
})
