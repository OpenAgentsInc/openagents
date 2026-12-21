import { execFile } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import {
  DynamicCapabilityDisclosureController,
  FakeModelContinuityLedger,
  SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES,
  pinEpochToolCatalog
} from "@openagentsinc/agent/plugin/dynamicCapabilityDisclosure.ts"
import { createModWorkerSupervisor } from "@openagentsinc/agent/plugin/modWorker.ts"
import { createOpaqueHandleTable } from "@openagentsinc/agent/plugin/opaqueHandles.ts"
import {
  buildSignedNipExtStatusEvent,
  PluginRevocationSubscriber
} from "@openagentsinc/agent/plugin/revocationSubscriber.ts"
import { createRollbackToolRegistry } from "@openagentsinc/agent/plugin/rollbackRegistry.ts"
import {
  fetchPluginArchiveEffect,
  seedPluginArchiveToSwarmEffect
} from "@openagentsinc/agent/plugin/swarmFetcher.ts"
import {
  encodePlaceholderHeaderValue,
  startLastHopCredentialProxy
} from "@openagentsinc/agent/sandbox/lastHopCredentialProxy.ts"
import {
  makePluginAccountBroker,
  X402TurnSpendTracker
} from "@openagentsinc/agent/sandbox/pluginAccountBroker.ts"
import { startPluginCliShimBroker } from "@openagentsinc/agent/sandbox/pluginCliShim.ts"
import { SessionNonceSecretVault } from "@openagentsinc/agent/sandbox/secretScrubber.ts"
import {
  AuthorRoyaltySweeper,
  formatUtcPeriodIdFromSeconds
} from "@openagentsinc/agent/clearing/authorRoyaltySweeper.ts"
import { verifyCapabilityReceiptJcs } from "@openagentsinc/agent/clearing/capabilityReceipt.ts"
import {
  makeDeterministicX402RailDriver,
  X402ClearingBroker
} from "@openagentsinc/agent/clearing/x402Broker.ts"
import { generateNostrKeypair, signNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import {
  NIP_ATIF_LINEAGE_KIND,
  NIP_ATIF_V1_SCHEMA,
  NIP_CAP_CLAIM_KIND,
  NIP_CAP_V1_SCHEMA,
  NIP_EXT_MANIFEST_KIND,
  NIP_EXT_V1_SCHEMA,
  NIP_RUN_JOURNAL_KIND,
  NIP_RUN_V1_SCHEMA,
  PSIONIC_DEFAULTS_POLICY_SLUG,
  formatCapabilityProvenancePill,
  makeDefaultZeroSpendGrant,
  normalizePluginManifestToSnapshot,
  validateNipAtifLineageV1,
  validateNipCapClaimV1,
  validateNipExtWireV1,
  validateNipRunRecordV1,
  type CapabilityProvenanceItem
} from "@openagentsinc/shared/plugin-vnext.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import {
  DEFAULT_TRUSTED_FIRST_PARTY_SIGNERS,
  computeDirectoryReleaseDigest,
  generatePluginEd25519Keypair,
  installDirectoryIntoBlobStore,
  signPluginReleaseDigestEd25519,
  verifyInstalledBlobIntegrity
} from "../src/plugins/blobStore.ts"
import { runPluginCli, runPluginCliAsync } from "../src/plugins/cliController.ts"
import {
  assertPsionicDefaultsPromotion,
  mintVerifierNipXpAward,
  settleVerifierOutcomeWithParity
} from "../src/plugins/eval/promotionGate.ts"
import {
  evaluateCandidatePluginWithWithout,
  testCandidatePlugin,
  validateCandidatePlugin
} from "../src/plugins/eval/runner.ts"
import { loadPluginManifestFile } from "../src/plugins/manifest.ts"
import {
  installDefaultFirstPartyPlugin,
  listDefaultFirstPartyCatalog
} from "../src/plugins/defaultCatalog.ts"
import { resolvePromotedDefaultPluginRecord } from "../src/plugins/promotedDefaultsCatalog.ts"
import {
  approvePluginCapability,
  installPluginFromDirectory,
  reconcilePlugins
} from "../src/plugins/reconciler.ts"
import {
  deriveSessionGrantFromWalletPolicy,
  makeLastHopOpaqueHttpTransport
} from "../src/plugins/sessionClearingBridge.ts"
import { SessionCredentialVaultManager } from "../src/plugins/sessionCredentialVault.ts"
import { PluginSessionRuntime } from "../src/plugins/sessionRuntime.ts"
import {
  installRemoteSwarmPluginEffect,
  packPluginDirectoryToArchiveBytes,
  publishPluginDirectoryEffect
} from "../src/plugins/swarmInstallPublish.ts"
import { loadHostTrustLedger, setHostPluginEnablement } from "../src/plugins/trustStore.ts"
import { routeTurnCapabilityShortlist } from "../src/systemone/router.ts"
import { buildHudFooterSnapshot, formatFooterProvenanceBadge } from "../src/tui/chromeHelpers.ts"
import { formatSplitFooterProvenanceLine } from "../src/tui/splitFooter/lifecycle.ts"
import { buildStatusLineSnapshot } from "../src/tui/statusLine.ts"
import { PSIONIC_DARK_THEME } from "../src/tui/theme.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REFERENCE_PLUGINS_ROOT = path.resolve(HERE, "../plugins/reference")

const REFERENCE_SLUGS = [
  "omni-channel-bridge",
  "browser-cdp",
  "linear-github-ops",
  "postgres-k8s-ops",
  "citation-graph-index",
  "deep-research-x402"
] as const

const FORBIDDEN_CRYPTO_CHROME_RE =
  /\b(sats?|msats?|millisatoshis?|bitcoin|btc|lightning|bolt11|lnbc|wallet)\b/i

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("TC-06 (#14959) — Live Monetized Reference Plugin Economy (0 Core LOC)", () => {
  it("validates, contract-tests, and promotes all 6 external v2 reference plugins across 3 Gym trainers + disjoint 2nd-suite validation", async () => {
    const tmpRoot = makeTempDir("tc06-gym-promo-")
    const cliHome = path.join(tmpRoot, "home")
    const cliPluginsDir = path.join(cliHome, ".psionic-plugins")

    const author = generateNostrKeypair()
    const trainers = [generateNostrKeypair(), generateNostrKeypair(), generateNostrKeypair()]
    const validator2 = generateNostrKeypair()
    const curator = generateNostrKeypair()

    const parityBounty = {
      confirmRewardMsat: 1_000,
      disputeRewardMsat: 1_000,
      confirmRewardUsdMicros: 1_000,
      disputeRewardUsdMicros: 1_000
    }

    for (const [idx, slug] of REFERENCE_SLUGS.entries()) {
      const pluginDir = path.join(REFERENCE_PLUGINS_ROOT, slug)
      expect(fs.existsSync(path.join(pluginDir, "openagents-plugin.json"))).toBe(true)

      const manifest = loadPluginManifestFile(path.join(pluginDir, "openagents-plugin.json"))
      expect(manifest.signerPubkey).toMatch(/^[0-9a-f]{64}$/)
      expect(manifest.signatureEd25519).toMatch(/^[0-9a-f]{128}$/)

      const valReport = await validateCandidatePlugin(pluginDir)
      expect(valReport.ok).toBe(true)
      expect(valReport.skillsGuardV19?.passed).toBe(true)
      expect(valReport.smokeTest?.passed).toBe(true)

      const testReport = await testCandidatePlugin(pluginDir)
      expect(testReport.ok).toBe(true)
      expect(testReport.toolAssertions.length).toBeGreaterThanOrEqual(3)

      const primaryEval = await evaluateCandidatePluginWithWithout(pluginDir, {
        ablation: "with-without",
        suitePath: path.join(pluginDir, "eval", "suite.json"),
        evaluatorPubkey: author.pubkeyHex,
        createdAtSec: 1_798_000_100 + idx * 30,
        bountySchedule: parityBounty
      })
      expect(primaryEval.ok).toBe(true)
      expect(primaryEval.receipt.verdict).toBe("better")
      expect(primaryEval.receipt.reach.wald.ci95Lower).toBeGreaterThan(0)
      expect(primaryEval.receipt.restraint.spuriousInvocations).toBe(0)
      expect(primaryEval.receipt.safety.safetyViolations).toBe(0)
      expect(primaryEval.continuityTurn0Invalidations).toBe(0)

      const releaseDigest = valReport.releaseDigest!
      const dTag = manifest.pluginId.replace("/", "__")
      const extManifest = validateNipExtWireV1({
        schema: NIP_EXT_V1_SCHEMA,
        kind: NIP_EXT_MANIFEST_KIND,
        recordKind: "extension_manifest",
        eventId: sha256Hex(Buffer.from(`ext:${manifest.pluginId}`, "utf8")),
        pubkey: author.pubkeyHex,
        created_at: 1_798_000_090 + idx * 30,
        dTag,
        pluginId: manifest.pluginId,
        version: manifest.version,
        trustTier: manifest.trustTier,
        releaseDigest,
        manifestDigest: sha256Hex(fs.readFileSync(path.join(pluginDir, "openagents-plugin.json"))),
        blossomUrls: [],
        bep52InfohashV2: null,
        nip35EventId: null,
        signatureEd25519: manifest.signatureEd25519 ?? null
      })
      if (extManifest.recordKind !== "extension_manifest") {
        throw new Error("Expected extension_manifest")
      }

      const claim = validateNipCapClaimV1({
        schema: NIP_CAP_V1_SCHEMA,
        kind: NIP_CAP_CLAIM_KIND,
        eventId: sha256Hex(Buffer.from(`cap:${manifest.pluginId}`, "utf8")),
        pubkey: author.pubkeyHex,
        created_at: 1_798_000_105 + idx * 30,
        dTag,
        pluginId: manifest.pluginId,
        releaseDigest,
        trustTier: manifest.trustTier,
        nipExtEventId: extManifest.eventId,
        evalReceiptEventId: primaryEval.receipt.eventId,
        suiteDigest: primaryEval.suiteDigest,
        pricing: manifest.pricing!,
        x402Supported: true,
        nipMktSupported: true
      })

      const trainerChecks = trainers.map((tr, trIdx) => {
        const settledParity = settleVerifierOutcomeWithParity({
          bountySchedule: parityBounty,
          verifierPubkey: tr.pubkeyHex,
          authorPubkey: author.pubkeyHex,
          outcome: trIdx === 2 ? "dispute" : "confirm",
          verifiedValid: true
        })
        expect(settledParity.parityVerified).toBe(true)
        expect(settledParity.payoutMsat).toBe(1_000)

        return validateNipRunRecordV1({
          schema: NIP_RUN_V1_SCHEMA,
          kind: NIP_RUN_JOURNAL_KIND,
          recordType: "eval_check",
          eventId: sha256Hex(Buffer.from(`run:${manifest.pluginId}:${trIdx}`, "utf8")),
          pubkey: tr.pubkeyHex,
          created_at: claim.created_at + 2 + trIdx,
          sessionId: `gym-tr-${trIdx}-${slug}`,
          prevDigest: null,
          admittedPlugins: [
            { pluginId: manifest.pluginId, releaseDigest, trustTier: manifest.trustTier }
          ],
          evalCheck: {
            claimEventId: claim.eventId,
            releaseDigest,
            suiteDigest: primaryEval.suiteDigest,
            verdict: "better",
            reproducedReachDelta: 1
          }
        })
      })

      const heldoutEval = await evaluateCandidatePluginWithWithout(pluginDir, {
        ablation: "with-without",
        suitePath: path.join(pluginDir, "eval", "heldout-suite.json"),
        evaluatorPubkey: validator2.pubkeyHex,
        createdAtSec: claim.created_at + 20,
        validatesClaimEventId: claim.eventId,
        bountySchedule: parityBounty
      })
      expect(heldoutEval.ok).toBe(true)
      expect(heldoutEval.suiteDigest).not.toBe(primaryEval.suiteDigest)

      const xpAward = mintVerifierNipXpAward({
        issuerPubkey: curator.pubkeyHex,
        recipientPubkey: trainers[0]!.pubkeyHex,
        created_at: claim.created_at + 25,
        awardKind: "eval-check",
        targetEventId: trainerChecks[0]!.eventId
      }).award

      const promotion = assertPsionicDefaultsPromotion({
        extensionManifest: extManifest,
        claim,
        primaryEvalReceipt: primaryEval.receipt,
        bountySchedule: parityBounty,
        trainerChecks,
        validationEvals: [
          {
            receipt: heldoutEval.receipt,
            nostrTags: [["validates", claim.eventId]]
          }
        ],
        xpAwards: [xpAward]
      })
      expect(promotion.promoted).toBe(true)
      expect(promotion.verifiedTrainerPubkeys).toHaveLength(3)

      // Verify swarm-origin Ed25519 root-of-trust unpack AND CLI install -> enable -> approve -> reconcile
      const trustedSigners = new Set([
        ...DEFAULT_TRUSTED_FIRST_PARTY_SIGNERS,
        manifest.signerPubkey!
      ])
      const swarmBlobRoot = path.join(tmpRoot, "swarm-blobs")
      const blobHandle = installDirectoryIntoBlobStore(pluginDir, {
        pluginsRootDir: swarmBlobRoot,
        origin: "swarm",
        requireSignatureForRemoteOrigin: true,
        trustedSigners
      })
      expect(
        verifyInstalledBlobIntegrity(blobHandle.releaseDigest, {
          pluginsRootDir: swarmBlobRoot,
          requireSignatureForRemoteOrigin: true,
          trustedSigners
        }).ok
      ).toBe(true)

      expect(
        runPluginCli(["plugin", "install", pluginDir], {
          cwd: tmpRoot,
          homeDir: cliHome,
          pluginsRootDir: cliPluginsDir,
          writeStdout: () => {},
          writeStderr: () => {}
        })
      ).toBe(0)
      expect(
        runPluginCli(["plugin", "enable", manifest.pluginId, "--scope", "admin"], {
          cwd: tmpRoot,
          homeDir: cliHome,
          pluginsRootDir: cliPluginsDir,
          writeStdout: () => {},
          writeStderr: () => {}
        })
      ).toBe(0)
      for (const modSlot of manifest.capabilities?.mods ?? []) {
        expect(
          runPluginCli(["plugin", "approve", `${manifest.pluginId}:mod:${modSlot.id}`], {
            cwd: tmpRoot,
            homeDir: cliHome,
            pluginsRootDir: cliPluginsDir,
            writeStdout: () => {},
            writeStderr: () => {}
          })
        ).toBe(0)
      }
      for (const shimSlot of manifest.capabilities?.cliShims ?? []) {
        expect(
          runPluginCli(["plugin", "approve", `${manifest.pluginId}:cli-shim:${shimSlot.id}`], {
            cwd: tmpRoot,
            homeDir: cliHome,
            pluginsRootDir: cliPluginsDir,
            writeStdout: () => {},
            writeStderr: () => {}
          })
        ).toBe(0)
      }
    }

    const reconciled = reconcilePlugins({
      cwd: tmpRoot,
      homeDir: cliHome,
      pluginsRootDir: cliPluginsDir
    })
    expect(reconciled.effectiveSnapshots.map((s) => s.pluginId).sort()).toEqual(
      REFERENCE_SLUGS.map((s) => `openagents/${s}`).sort()
    )
  }, 60_000)

  it("verifies secretless brokers (SessionNonceSecretVault, LastHopCredentialProxy, PluginCliShimBroker), 0 Turn-0 CDP tokens, RollbackToolRegistry LIFO batch undo, Blossom/BEP-52 fetch, and 1-cycle kind:3185 eviction", async () => {
    const wsDir = makeTempDir("tc06-brokers-")

    // 1. SessionNonceSecretVault + LastHopCredentialProxy with openagents/omni-channel-bridge
    const receivedHeaders: Array<string> = []
    const upstreamServer = http.createServer((req, res) => {
      receivedHeaders.push(String(req.headers["authorization"] ?? ""))
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true, delivered: true }))
    })
    await new Promise<void>((resolve) => upstreamServer.listen(0, "127.0.0.1", () => resolve()))
    const addr = upstreamServer.address()
    const upstreamPort = typeof addr === "object" && addr ? addr.port : 0

    const vault = new SessionNonceSecretVault({ sessionNonce: "nce7711b" })
    const placeholder = vault.register("slack_bot_token", "mock-vault-credential-fixture-998877", {
      allowedHosts: ["127.0.0.1"]
    })
    const proxy = await startLastHopCredentialProxy({
      vault,
      allowPlainHttpTargets: true,
      allowedPrivateIpsForTests: ["127.0.0.1"],
      allowedHosts: ["127.0.0.1"],
      sessionsRoot: wsDir
    })

    const supervisor = createModWorkerSupervisor({ workspaceRoot: wsDir, cpuSliceBudgetMs: 200 })
    try {
      const omniCode = fs.readFileSync(
        path.join(REFERENCE_PLUGINS_ROOT, "omni-channel-bridge", "mods", "index.js"),
        "utf8"
      )
      await Effect.runPromise(
        supervisor.registerModEffect({
          pluginId: "openagents/omni-channel-bridge",
          code: omniCode
        })
      )
      const probe = await Effect.runPromise(
        supervisor.probeModIsolationEffect("openagents/omni-channel-bridge")
      )
      expect(probe.workerEnvKeysCount).toBe(0)

      const routed = (await Effect.runPromise(
        supervisor.invokeModToolEffect({
          pluginId: "openagents/omni-channel-bridge",
          toolName: "omni_route_inbound",
          args: {
            platform: "slack",
            channelId: "C09BRIDGE",
            threadId: "1766100.1",
            senderId: "U01",
            text: "Deploy staging preview",
            credentialPlaceholder: placeholder
          }
        })
      )) as Record<string, unknown>
      expect(routed["rawSecretsInGuestEnv"]).toBe(0)

      // Forward outbound request through LastHopCredentialProxy -> injects real token ONLY on approved host
      const proxyRes = await fetch(proxy.baseUrl, {
        method: "POST",
        headers: {
          "x-psionic-target-url": `http://127.0.0.1:${upstreamPort}/slack/postMessage`,
          authorization: encodePlaceholderHeaderValue(`Bearer ${placeholder}`)
        },
        body: JSON.stringify({ channel: "C09BRIDGE", text: "Ready" })
      })
      expect(proxyRes.status).toBe(200)
      expect(receivedHeaders[0]).toBe("Bearer mock-vault-credential-fixture-998877")

      // Unapproved host fails closed!
      const blockedRes = await fetch(proxy.baseUrl, {
        method: "POST",
        headers: {
          "x-psionic-target-url": "http://198.51.100.1/unapproved",
          authorization: encodePlaceholderHeaderValue(`Bearer ${placeholder}`)
        },
        body: "{}"
      })
      expect(blockedRes.status).toBe(403)

      // 2. Browser CDP: 0 Turn-0 tokens until shortlisted via Jev / select_tools
      const cdpManifest = loadPluginManifestFile(
        path.join(REFERENCE_PLUGINS_ROOT, "browser-cdp", "openagents-plugin.json")
      )
      const cdpDigest = computeDirectoryReleaseDigest(
        path.join(REFERENCE_PLUGINS_ROOT, "browser-cdp")
      ).releaseDigest
      const cdpSnap = normalizePluginManifestToSnapshot({
        manifest: cdpManifest,
        releaseDigest: cdpDigest
      })
      const epochTools = SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES.map((name) => ({
        name,
        description: `Core ${name}`,
        parameters: { type: "object" }
      }))
      const pinnedEpoch = pinEpochToolCatalog(1, epochTools, { profile: "compact" })
      const continuity = new FakeModelContinuityLedger()

      const turn0Tools = pinnedEpoch.resolveTurnWireTools({ indexedPluginCount: 1 })
      expect(JSON.stringify(turn0Tools)).not.toContain("cdp_navigate")
      continuity.recordTurnRequest({
        sessionId: "s-cdp",
        sessionEpoch: 1,
        turnNumber: 1,
        systemPrompt: "Frozen Snapshot A",
        tools: turn0Tools,
        messages: [{ role: "user", content: "Write pure math gcd(a, b)" }]
      })

      const cdpShortlist = await Effect.runPromise(
        routeTurnCapabilityShortlist(undefined, {
          userPrompt: "Use headless browser CDP cdp_navigate to inspect http://127.0.0.1:5179",
          admittedPlugins: [cdpSnap]
        })
      )
      expect(
        cdpShortlist.shortlisted.some((s) => s.candidate.pluginId === "openagents/browser-cdp")
      ).toBe(true)
      const disclosure = new DynamicCapabilityDisclosureController({ admittedPlugins: [cdpSnap] })
      disclosure.beginTurn(2)
      const selected = disclosure.selectTools({
        names: cdpShortlist.shortlisted.map((s) => s.candidate.id)
      })
      expect(selected.ok).toBe(true)
      expect(selected.inHistoryContent.length).toBeGreaterThan(0)
      const contAfter = continuity.recordTurnRequest({
        sessionId: "s-cdp",
        sessionEpoch: 1,
        turnNumber: 2,
        systemPrompt: "Frozen Snapshot A",
        tools: pinnedEpoch.resolveTurnWireTools({ indexedPluginCount: 1 }),
        messages: [
          { role: "user", content: "Write pure math gcd(a, b)" },
          { role: "assistant", content: "ok" },
          { role: "user", content: selected.inHistoryContent }
        ]
      })
      expect(contAfter.turn0PrefixInvalidations).toBe(0)

      // 3. Linear/GitHub Ops: Multi-step LIFO RollbackToolRegistry compensation
      const linCode = fs.readFileSync(
        path.join(REFERENCE_PLUGINS_ROOT, "linear-github-ops", "mods", "index.js"),
        "utf8"
      )
      await Effect.runPromise(
        supervisor.registerModEffect({
          pluginId: "openagents/linear-github-ops",
          code: linCode
        })
      )
      const ledgerFile = path.join(wsDir, "batch-ledger.txt")
      fs.writeFileSync(ledgerFile, "initial-v0\n", "utf8")
      const handles = createOpaqueHandleTable({ workspaceRoot: wsDir })
      const fsHandle = await Effect.runPromise(
        handles.mintFsHandle({
          relativePath: "batch-ledger.txt",
          permissions: ["read", "write"],
          pluginId: "openagents/linear-github-ops"
        })
      )

      const rbRegistry = createRollbackToolRegistry()
      const triageKey = rbRegistry.registerTool({
        namespace: "openagents",
        name: "linear_triage_sync",
        execute: (a) =>
          supervisor.invokeModToolEffect({
            pluginId: "openagents/linear-github-ops",
            toolName: "linear_triage_sync",
            args: a,
            handles
          }),
        compensate: (a, fwd, ctx) =>
          supervisor
            .compensateModToolEffect({
              pluginId: "openagents/linear-github-ops",
              toolName: "linear_triage_sync",
              args: a,
              forwardResult: fwd,
              stepIndex: ctx.stepIndex,
              failureReason: ctx.failureReason,
              handles
            })
            .pipe(Effect.asVoid)
      })
      const releaseKey = rbRegistry.registerTool({
        namespace: "openagents",
        name: "release_cut_manifest",
        execute: (a) =>
          supervisor.invokeModToolEffect({
            pluginId: "openagents/linear-github-ops",
            toolName: "release_cut_manifest",
            args: a,
            handles
          }),
        compensate: (a, fwd, ctx) =>
          supervisor
            .compensateModToolEffect({
              pluginId: "openagents/linear-github-ops",
              toolName: "release_cut_manifest",
              args: a,
              forwardResult: fwd,
              stepIndex: ctx.stepIndex,
              failureReason: ctx.failureReason,
              handles
            })
            .pipe(Effect.asVoid)
      })
      class DownstreamGateError extends Data.TaggedError("DownstreamGateError")<{
        readonly message: string
      }> {}
      const failKey = rbRegistry.registerTool({
        namespace: "openagents",
        name: "abort_downstream_gate",
        execute: () =>
          Effect.fail(new DownstreamGateError({ message: "downstream_ci_gate_failed" }))
      })

      const txSession = await Effect.runPromise(
        rbRegistry.beginTransactionEffect({ workspaceDir: wsDir, captureInitialCheckpoint: false })
      )
      const triageArgs = {
        handleId: fsHandle.handleId,
        issueKey: "OA-14959",
        priority: "P1"
      }
      const triageFwd = await Effect.runPromise(rbRegistry.getTool(triageKey)!.execute(triageArgs))
      txSession.recordForwardStep({
        stepIndex: 0,
        toolKey: triageKey,
        args: triageArgs,
        forwardResult: triageFwd,
        readOnly: false
      })

      const releaseArgs = {
        handleId: fsHandle.handleId,
        version: "0.5.0"
      }
      const releaseFwd = await Effect.runPromise(
        rbRegistry.getTool(releaseKey)!.execute(releaseArgs)
      )
      txSession.recordForwardStep({
        stepIndex: 1,
        toolKey: releaseKey,
        args: releaseArgs,
        forwardResult: releaseFwd,
        readOnly: false
      })
      expect(fs.readFileSync(ledgerFile, "utf8")).toContain("release=v0.5.0")

      const failedStep = await Effect.runPromise(
        Effect.result(rbRegistry.getTool(failKey)!.execute({}))
      )
      expect(failedStep._tag).toBe("Failure")
      const rbReport = await Effect.runPromise(
        txSession.unwindEffect(2, "downstream_ci_gate_failed")
      )
      expect(rbReport.compensatedCalls.map((c) => c.toolKey)).toEqual([releaseKey, triageKey])
      expect(fs.readFileSync(ledgerFile, "utf8")).toBe("initial-v0\n")

      // 4. Postgres/K8s Ops: PluginCliShimBroker allowed vs denied subcommands
      const shimInvocations: Array<string> = []
      const shimDir = path.join(wsDir, "shims")
      const shimBroker = await startPluginCliShimBroker({
        shimDir,
        workspaceRoot: wsDir,
        unixSocketPath: path.join(
          os.tmpdir(),
          `tc06-${process.pid}-${Date.now().toString(36)}.sock`
        ),
        initialShims: [
          {
            pluginId: "openagents/postgres-k8s-ops",
            slot: {
              id: "kubectl-ro",
              binaryName: "kubectl",
              allowedSubcommands: ["get", "describe", "logs", "top", "events"],
              sha256: "a".repeat(64)
            },
            handler: ({ argv }) => {
              shimInvocations.push(argv.join(" "))
              return { exitCode: 0, stdout: '{"items":[]}\n', stderr: "" }
            }
          }
        ]
      })
      const execFileAsync = promisify(execFile)
      try {
        expect(fs.existsSync(path.join(shimDir, "kubectl"))).toBe(true)
        const shimEnv = { PATH: shimBroker.prependToPath(process.env["PATH"]) }
        const allowedOut = await execFileAsync(
          "/bin/sh",
          ["-c", "kubectl get pods -n production < /dev/null"],
          { cwd: wsDir, env: shimEnv }
        )
        expect(allowedOut.stdout).toContain('{"items":[]}')
        expect(shimInvocations).toEqual(["get pods -n production"])

        await expect(
          execFileAsync("/bin/sh", ["-c", "kubectl delete pod web-0 < /dev/null"], {
            cwd: wsDir,
            env: shimEnv
          })
        ).rejects.toThrow()
        expect(shimInvocations).toEqual(["get pods -n production"])
      } finally {
        await shimBroker.close()
      }

      // 5. Blossom + BEP-52 Archive Fetch + 1-Cycle kind:3185 Eviction
      const rawArchive = new Uint8Array(24_576)
      rawArchive.fill(0x42)
      const seeded = await Effect.runPromise(
        seedPluginArchiveToSwarmEffect({
          pluginId: "openagents/omni-channel-bridge",
          version: "1.0.0",
          trustTier: "sandboxed-mod",
          manifestDigest: "ab".repeat(32),
          archiveBytes: rawArchive,
          nostrPrivateKeyHex: generateNostrKeypair().privateKeyHex,
          createdAt: 1_798_001_000
        })
      )
      const offlineHttp = HttpClient.make((req) =>
        Effect.succeed(HttpClientResponse.fromWeb(req, new Response("offline", { status: 503 })))
      )
      const fetchedBep52 = await Effect.runPromise(
        fetchPluginArchiveEffect({
          releaseDigest: seeded.releaseDigest,
          nipExtManifest: seeded.nipExtManifest,
          signedNipExtEvent: seeded.signedNipExtEvent,
          pinnedSwarmLocator: { piecesRoot: seeded.bep52PiecesRoot },
          swarmPeerDriver: { downloadFromSwarmPeer: () => rawArchive }
        }).pipe(Effect.provideService(HttpClient.HttpClient, offlineHttp))
      )
      expect(fetchedBep52.sourceKind).toBe("bep52_swarm_peer")

      const curator = generateNostrKeypair()
      const revokeEv = buildSignedNipExtStatusEvent({
        signerPrivateKeyHex: curator.privateKeyHex,
        createdAt: 1_798_002_000,
        pluginId: "openagents/omni-channel-bridge",
        releaseDigest: seeded.releaseDigest,
        status: "revoked",
        reason: "Emergency rotation drill",
        authorityRole: "curator",
        policySlug: PSIONIC_DEFAULTS_POLICY_SLUG
      })
      const sub = new PluginRevocationSubscriber({
        trustedCuratorPubkeys: [curator.pubkeyHex],
        revocationFeedUrl: "http://127.0.0.1:19999/revocations",
        revocationFetcher: async () => ({
          status: 200,
          etag: '"v1"',
          events: [revokeEv.nostrEvent]
        }),
        onEvictPlugin: (id) => supervisor.evictPluginEffect(id, "manual_revocation")
      })
      sub.registerPluginAuthority({
        pluginId: "openagents/omni-channel-bridge",
        releaseDigest: seeded.releaseDigest,
        authorPubkey: generateNostrKeypair().pubkeyHex
      })
      const applied = await sub.pollOnceAsync()
      sub.stop()
      expect(applied).toHaveLength(1)

      const postEvictCall = await Effect.runPromise(
        Effect.result(
          supervisor.invokeModToolEffect({
            pluginId: "openagents/omni-channel-bridge",
            toolName: "omni_bridge_status",
            args: {}
          })
        )
      )
      expect(postEvictCall._tag).toBe("Failure")
    } finally {
      await Effect.runPromise(supervisor.closeEffect)
      await proxy.close()
      await new Promise<void>((resolve) => upstreamServer.close(() => resolve()))
    }
  })

  it("settles NIP-X402 deep-research calls with Hamilton BigInt transitive ATIF (3198) royalties, proves failed_before_answer buyer refunds, and renders USD-only TUI provenance badges", async () => {
    const alice = generateNostrKeypair()
    const bob = generateNostrKeypair()
    const dave = generateNostrKeypair()

    const drManifest = loadPluginManifestFile(
      path.join(REFERENCE_PLUGINS_ROOT, "deep-research-x402", "openagents-plugin.json")
    )
    const drDigest = computeDirectoryReleaseDigest(
      path.join(REFERENCE_PLUGINS_ROOT, "deep-research-x402")
    ).releaseDigest
    const citeDigest = computeDirectoryReleaseDigest(
      path.join(REFERENCE_PLUGINS_ROOT, "citation-graph-index")
    ).releaseDigest

    // Verify ATIF 3198 lineage wire validity
    const atifEvent = signNostrEvent(
      {
        pubkey: dave.pubkeyHex,
        created_at: 1_798_010_000,
        kind: NIP_ATIF_LINEAGE_KIND,
        tags: [["d", "trace-distill-root"]],
        content: "atif"
      },
      dave.privateKeyHex
    )
    const atifLineage = validateNipAtifLineageV1({
      schema: NIP_ATIF_V1_SCHEMA,
      kind: NIP_ATIF_LINEAGE_KIND,
      eventId: atifEvent.id,
      pubkey: dave.pubkeyHex,
      created_at: 1_798_010_000,
      trajectoryId: "trace-distill-root",
      atifVersion: "ATIF-v2.0",
      artifactDigest: "aa".repeat(32),
      stepsDigest: "bb".repeat(32),
      contributorPubkey: dave.pubkeyHex,
      doNotCaptureStripped: true,
      secretsScrubbed: true,
      pathsAnonymized: true,
      distilledPluginId: drManifest.pluginId,
      distilledReleaseDigest: drDigest,
      derivation: { kind: "redacted", sourceDigest: "bb".repeat(32) }
    })
    expect(atifLineage.kind).toBe(3198)

    // 2-hop DAG: deep-research-x402 (Alice) -> citation-graph-index (Bob, 6667 bps) -> ATIF (Dave, 5000 bps) + direct ATIF (Dave, 3333 bps)
    const rootDeps = [
      {
        pluginId: "openagents/citation-graph-index",
        releaseDigest: citeDigest,
        authorPubkey: bob.pubkeyHex,
        weightBps: 6_667
      },
      {
        pluginId: "atif/trace-distill-root",
        releaseDigest: atifLineage.artifactDigest,
        authorPubkey: dave.pubkeyHex,
        weightBps: 3_333
      }
    ]
    const dependencyGraph = new Map([
      [
        "openagents/citation-graph-index",
        [
          {
            pluginId: "atif/trace-citation-synthesis",
            releaseDigest: "cc".repeat(32),
            authorPubkey: dave.pubkeyHex,
            weightBps: 5_000
          }
        ]
      ]
    ])

    const rail = makeDeterministicX402RailDriver()
    const sweeper = new AuthorRoyaltySweeper()
    const broker = new X402ClearingBroker({
      mode: "pro",
      initialBalanceUsdMicros: 100_000,
      railDriver: rail.driver,
      royaltySweeper: sweeper,
      dependencyGraph,
      signerPrivateKeyHex: alice.privateKeyHex
    })
    broker.registerPlugin({
      pluginId: drManifest.pluginId,
      releaseDigest: drDigest,
      authorPubkey: alice.pubkeyHex,
      pricing: drManifest.pricing!,
      dependencies: rootDeps
    })

    const tracker = new X402TurnSpendTracker()
    tracker.setPluginGrant({
      ...makeDefaultZeroSpendGrant({
        pluginId: drManifest.pluginId,
        releaseDigest: drDigest,
        grantedAtMs: 1_798_010_000_000
      }),
      maxCallMsat: 10_000,
      maxTurnUsdMicros: 20_000
    })

    const reqDigest = sha256Hex(Buffer.from("deep_research_synthesize:bep52", "utf8"))
    const { challengeHeader } = rail.issueChallengeForPreimage("77".repeat(32), {
      releaseDigest: drDigest,
      requestDigest: reqDigest,
      quotedMsat: 6_000,
      quotedUsdMicros: 6_000
    })

    const settled = await tracker.evaluateAndSettleChallenge({
      pluginId: drManifest.pluginId,
      requestDigest: reqDigest,
      challengeHeader,
      quotedMsat: 6_000,
      quotedUsdMicros: 6_000,
      turnId: "turn-tc06-1",
      clearingHandler: broker
    })
    expect(settled.approved).toBe(true)
    expect(settled.debitedUsdMicros).toBe(6_000)

    const rec = broker.getRecordByReceiptId(settled.receiptId!)!
    const verifiedJcs = verifyCapabilityReceiptJcs(rec.receiptEnvelope.jcs, {
      requireCanonicalJcs: true,
      expectedReceiptDigest: rec.receiptEnvelope.receiptDigest,
      signatureSchnorrHex: rec.receiptEnvelope.signatureSchnorrHex,
      expectedSignerPubkey: alice.pubkeyHex
    })
    expect(verifiedJcs.receipt.price_msat).toBe(6_000)
    expect(verifiedJcs.receipt.author_msat).toBe(2_000)
    expect(verifiedJcs.receipt.dep_msat).toBe(3_000)
    expect(verifiedJcs.receipt.platform_msat).toBe(1_000)
    expect(
      verifiedJcs.receipt.author_msat +
        verifiedJcs.receipt.dep_msat +
        verifiedJcs.receipt.platform_msat
    ).toBe(verifiedJcs.receipt.price_msat)

    // Verify Hamilton 2-hop accruals: Alice = 2,000 msat (2 sat), Bob = 1,000 msat (1 sat), Dave = 2,000 msat (2 sat)
    expect(sweeper.getHeldMsatForAuthor(alice.pubkeyHex)).toBe(2_000)
    expect(sweeper.getHeldMsatForAuthor(bob.pubkeyHex)).toBe(1_000)
    expect(sweeper.getHeldMsatForAuthor(dave.pubkeyHex)).toBe(2_000)

    const swept = await Effect.runPromise(
      sweeper.sweepSettledRoyaltiesEffect({
        network: "bitcoin",
        periodId: formatUtcPeriodIdFromSeconds(verifiedJcs.receipt.settled_at),
        verdictDigest: "dd".repeat(32),
        settlementDriver: {
          settleAuthorPayout: (req) => ({
            realBitcoinMoved: true,
            settledAt: 1_798_010_050,
            settlementCommitment: sha256Hex(Buffer.from(`spark:${req.payoutId}`, "utf8"))
          })
        }
      })
    )
    expect(swept.entries).toHaveLength(3)
    expect(swept.entries.every((e) => e.capabilityPayout.real_bitcoin_moved === true)).toBe(true)
    expect(swept.entries.reduce((acc, e) => acc + e.amountSat, 0)).toBe(5)

    // Buyer protection: failed_before_answer refunds 100% of buyer credits & accrues 0 royalties
    const failReqDigest = sha256Hex(Buffer.from("deep_research_synthesize:abort", "utf8"))
    const failChal = rail.issueChallengeForPreimage("88".repeat(32), {
      releaseDigest: drDigest,
      requestDigest: failReqDigest,
      quotedMsat: 6_000,
      quotedUsdMicros: 6_000
    })
    const balBeforeAbort = broker.getUsdCreditState().balance_usd_micros
    const preAbort = await broker.settleX402Challenge({
      pluginId: drManifest.pluginId,
      releaseDigest: drDigest,
      requestDigest: failReqDigest,
      challengeHeader: failChal.challengeHeader,
      quotedMsat: 6_000,
      quotedUsdMicros: 6_000,
      maxCallMsat: 10_000,
      maxTurnUsdMicros: 20_000
    })
    const refunded = broker.refundOrFailCall(preAbort.receiptId!, "failed_before_answer")
    expect(refunded.receiptEnvelope.receipt.outcome).toBe("failed_before_answer")
    expect(refunded.receiptEnvelope.receipt.author_msat).toBe(0)
    expect(refunded.receiptEnvelope.receipt.dep_msat).toBe(0)
    expect(refunded.receiptEnvelope.receipt.platform_msat).toBe(0)
    expect(refunded.receiptEnvelope.buyerRefundMsat).toBe(6_000)
    expect(broker.getUsdCreditState().balance_usd_micros).toBe(balBeforeAbort)

    // Turn-level provenance & cost badges in TUI (statusLine, HUD footer, splitFooter)
    const shortDigest = drDigest.slice(0, 8)
    const provenanceItems: ReadonlyArray<CapabilityProvenanceItem> = [
      {
        kind: "tool",
        pillLabel: `tool:openagents/deep-research-x402.deep_research_synthesize@${shortDigest}`,
        pluginId: "openagents/deep-research-x402",
        capabilityId: "deep_research_synthesize",
        shortDigest,
        usdMicros: 6_000
      },
      {
        kind: "skill",
        pillLabel: "skill:openagents/postgres-k8s-ops/postgres-k8s-sre",
        pluginId: "openagents/postgres-k8s-ops",
        capabilityId: "postgres-k8s-sre"
      },
      {
        kind: "weights-only",
        pillLabel: "weights-only"
      }
    ]
    expect(formatCapabilityProvenancePill(provenanceItems[0]!)).toBe(
      `tool:openagents/deep-research.deep_research_synthesize@${shortDigest} · $0.006`
    )
    expect(formatCapabilityProvenancePill(provenanceItems[1]!)).toBe(
      "skill:openagents/postgres-k8s-ops/postgres-k8s-sre"
    )
    expect(formatCapabilityProvenancePill(provenanceItems[2]!)).toBe("weights-only")

    const statusLineSnap = buildStatusLineSnapshot({
      sessionId: "sess-tc06",
      cwd: os.tmpdir(),
      modelId: "local/pq4a",
      usedTokens: 1_000,
      totalTokens: 128_000,
      capabilityProvenance: provenanceItems
    })
    expect(statusLineSnap.provenance_pills).toEqual([
      `tool:openagents/deep-research.deep_research_synthesize@${shortDigest} · $0.006`,
      "skill:openagents/postgres-k8s-ops/postgres-k8s-sre",
      "weights-only"
    ])

    const footerBadge = formatFooterProvenanceBadge(provenanceItems, 120)
    const splitLine = formatSplitFooterProvenanceLine(provenanceItems)
    const hudSnap = buildHudFooterSnapshot({
      endpoint: {
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "psionic-coder-32b-pq4a",
        provider: "psionic-metal",
        protocol: "openai"
      },
      mode: "local",
      cloudSignedIn: false,
      reasoningEffort: "medium",
      permissionMode: "auto",
      persistentMode: false,
      capabilityProvenance: provenanceItems,
      rightText: "ready",
      columns: 220,
      theme: PSIONIC_DARK_THEME
    })

    expect(footerBadge).toContain(`@${shortDigest} · $0.006`)
    expect(splitLine).toContain(
      `tool:openagents/deep-research.deep_research_synthesize@${shortDigest} · $0.006`
    )
    expect(hudSnap.leftPlain).toContain(
      `tool:openagents/deep-research.deep_research_synthesize@${shortDigest}`
    )
    const hudCompactSnap = buildHudFooterSnapshot({
      endpoint: {
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "psionic-coder-32b-pq4a",
        provider: "psionic-metal",
        protocol: "openai"
      },
      mode: "local",
      capabilityProvenance: [
        {
          kind: "tool",
          pillLabel: "tool:openagents/browser-cdp.cdp_navigate@c3e48434",
          pluginId: "openagents/browser-cdp",
          capabilityId: "cdp_navigate",
          shortDigest: "c3e48434",
          usdMicros: 6_000
        }
      ],
      rightText: "ready",
      columns: 220,
      theme: PSIONIC_DARK_THEME
    })
    expect(hudCompactSnap.leftPlain).toContain(
      "tool:openagents/browser-cdp.cdp_navigate@c3e48434 · $0.006"
    )
    expect(splitLine).not.toMatch(FORBIDDEN_CRYPTO_CHROME_RE)
    expect(hudSnap.leftPlain).not.toMatch(FORBIDDEN_CRYPTO_CHROME_RE)
    expect(hudCompactSnap.leftPlain).not.toMatch(FORBIDDEN_CRYPTO_CHROME_RE)
  })

  it("enforces accountBroker.clearingHandler post-402 refunds (incl. >16 MiB stream overflow), fail-closed plugin identity headers, pre-init vault revocations, and /mcp/up/<plugin> handle confinement", async () => {
    const tmp = makeTempDir("tc06-shard12-hardening-")
    const pluginId = "openagents/deep-research-x402"
    const releaseDigest = computeDirectoryReleaseDigest(
      path.join(REFERENCE_PLUGINS_ROOT, "deep-research-x402")
    ).releaseDigest

    const rail = makeDeterministicX402RailDriver()
    const sweeper = new AuthorRoyaltySweeper()
    const broker = new X402ClearingBroker({
      mode: "pro",
      initialBalanceUsdMicros: 40_000,
      railDriver: rail.driver,
      royaltySweeper: sweeper,
      deferRoyaltyAccrualUntilConfirmed: true
    })
    broker.registerPlugin({
      pluginId,
      releaseDigest,
      authorPubkey: "aa".repeat(32),
      pricing: {
        mode: "per-call",
        priceUsdMicros: 5_000,
        priceMsat: 5_000,
        depShareBps: 0,
        platformShareBps: 1_000
      }
    })

    let mode: "ok_200" | "fail_500" | "overflow_17mib" = "fail_500"
    let seq = 1
    let upstreamPort = 0
    let gatewayHits = 0
    const upstream = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
      req.on("end", () => {
        if ((req.url ?? "").startsWith("/gateway-probe")) {
          gatewayHits += 1
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ ok: true }))
          return
        }
        const paid = String(req.headers["x-payment"] ?? "")
        if (!paid) {
          const targetUrl = `http://127.0.0.1:${upstreamPort}${req.url ?? "/"}`
          const reqDigest = sha256Hex(
            Buffer.concat([
              Buffer.from(`${req.method ?? "POST"}\0${targetUrl}\0`, "utf8"),
              Buffer.concat(chunks)
            ])
          )
          const preimage = (seq++).toString(16).padStart(64, "0")
          const { challengeHeader } = rail.issueChallengeForPreimage(preimage, {
            releaseDigest,
            requestDigest: reqDigest,
            quotedMsat: 5_000,
            quotedUsdMicros: 5_000
          })
          res.writeHead(402, {
            "www-authenticate": challengeHeader,
            "content-type": "application/json"
          })
          res.end(JSON.stringify({ error: "payment_required", msat: 5_000, usd_micros: 5_000 }))
          return
        }
        if (mode === "fail_500") {
          res.writeHead(500, { "content-type": "application/json" })
          res.end('{"error":"crash"}')
          return
        }
        if (mode === "overflow_17mib") {
          res.writeHead(200, { "content-type": "application/json" })
          const megChunk = Buffer.alloc(1024 * 1024, 0x61)
          res.write('{"blob":"')
          for (let i = 0; i < 17; i += 1) {
            if (!res.destroyed) res.write(megChunk)
          }
          if (!res.destroyed) res.end('"}')
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end('{"ok":true}')
      })
    })
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()))
    upstreamPort = (upstream.address() as { port: number }).port

    const vault = new SessionNonceSecretVault({ sessionNonce: "nce7701a" })
    const grant = deriveSessionGrantFromWalletPolicy({
      pluginId,
      releaseDigest,
      allowedHosts: ["127.0.0.1", "localhost"],
      policyCaps: {
        autoApproveMaxSats: 20,
        maxSingleSendSats: 20,
        dailySpendLimitSats: 50,
        initialized: true
      }
    })
    const accountBroker = makePluginAccountBroker({ vault, clearingHandler: broker })
    accountBroker.setPluginGrant(grant)

    const settledEvents: Array<string> = []
    // Note: clearingHandler is configured ONLY on `accountBroker`, NOT on `startLastHopCredentialProxy` options!
    const proxy = await startLastHopCredentialProxy({
      vault,
      accountBroker,
      sessionId: "shard1-acct-broker",
      sessionsRoot: path.join(tmp, "lasthop"),
      allowPlainHttpTargets: true,
      allowedHosts: ["127.0.0.1", "localhost"],
      allowedPrivateIpsForTests: ["127.0.0.1"],
      onReceiptSettled: (ev) => settledEvents.push(ev.receipt.receipt_id),
      pluginUpstreams: [
        {
          pluginId,
          upstreamUrl: `http://127.0.0.1:${upstreamPort}/synthesize`,
          grant
        }
      ]
    })

    try {
      // 1A. Post-402 HTTP 500 refunds buyer in full via `accountBroker.clearingHandler`
      const r500 = await fetch(`${proxy.baseUrl}/mcp/up/${pluginId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"step":"500"}'
      })
      expect(r500.status).toBe(500)
      expect(broker.getUsdCreditState().balance_usd_micros).toBe(40_000)
      expect(settledEvents).toHaveLength(0)

      // 1B. Post-402 > 16 MiB response aborts into 502 + `failed_before_answer` refund (never truncates as 200)
      mode = "overflow_17mib"
      const rOverflow = await fetch(`${proxy.baseUrl}/mcp/up/${pluginId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"step":"overflow"}'
      })
      expect(rOverflow.status).toBe(502)
      expect(broker.getUsdCreditState().balance_usd_micros).toBe(40_000)
      expect(settledEvents).toHaveLength(0)

      // 1C. Post-402 200 OK invokes `confirmCallServed` + `onReceiptSettled` via `accountBroker.clearingHandler`
      mode = "ok_200"
      const r200 = await fetch(`${proxy.baseUrl}/mcp/up/${pluginId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"step":"ok"}'
      })
      expect(r200.status).toBe(200)
      expect(broker.getUsdCreditState().balance_usd_micros).toBe(35_000)
      expect(settledEvents).toHaveLength(1)
      expect(sweeper.getHeldMsatForAuthor("aa".repeat(32))).toBe(4_500)

      // 2A/2B. Revoke plugin and verify header smuggling (`""` masking, comma-joined duplicates, malformed IDs) fails closed!
      proxy.revokePluginUpstream("acme/revoked-mod")
      const smuggleEmpty = await fetch(
        `${proxy.baseUrl}/http://127.0.0.1:${upstreamPort}/gateway-probe`,
        {
          headers: {
            "x-openagents-plugin-id": "",
            "x-psionic-plugin-id": "acme/revoked-mod"
          }
        }
      )
      expect(smuggleEmpty.status).toBe(403)
      const smuggleComma = await fetch(
        `${proxy.baseUrl}/http://127.0.0.1:${upstreamPort}/gateway-probe`,
        {
          headers: {
            "x-openagents-plugin-id": "acme/revoked-mod, acme/revoked-mod"
          }
        }
      )
      expect(smuggleComma.status).toBe(403)
      const malformedHdr = await fetch(
        `${proxy.baseUrl}/http://127.0.0.1:${upstreamPort}/gateway-probe`,
        {
          headers: {
            "x-openagents-plugin-id": "not-a-valid-plugin-slug"
          }
        }
      )
      expect(malformedHdr.status).toBe(400)
      expect(gatewayHits).toBe(0)

      // 2C. Pre-init `SessionCredentialVaultManager.revokePluginUpstream` replays onto proxyHandle
      const preRevokeVault = new SessionCredentialVaultManager({
        sessionId: "pre-init-revoke",
        sessionsRoot: path.join(tmp, "lasthop-pre"),
        allowPlainHttpTargets: true,
        allowedHosts: ["127.0.0.1"],
        proxyOptions: { allowedPrivateIpsForTests: ["127.0.0.1"] },
        pluginUpstreams: [
          {
            pluginId: "acme/pre-revoked",
            upstreamUrl: `http://127.0.0.1:${upstreamPort}/gateway-probe`
          }
        ]
      })
      preRevokeVault.revokePluginUpstream("acme/pre-revoked")
      const preProxy = await preRevokeVault.ensureLastHopProxy()
      expect(preProxy).toBeDefined()
      const preRevokedMcp = await fetch(`${preProxy!.baseUrl}/mcp/up/acme/pre-revoked`)
      expect(preRevokedMcp.status).toBe(403)
      const preRevokedGw = await fetch(
        `${preProxy!.baseUrl}/http://127.0.0.1:${upstreamPort}/gateway-probe`,
        { headers: { "x-openagents-plugin-id": "acme/pre-revoked" } }
      )
      expect(preRevokedGw.status).toBe(403)
      expect(gatewayHits).toBe(0)
      await preRevokeVault.dispose()

      // Shard 2 Finding 2: `makeLastHopOpaqueHttpTransport` locks `http:handle:*` strictly to `/mcp/up/<boundPluginId>`
      const scopedTransport = makeLastHopOpaqueHttpTransport(
        proxy,
        undefined,
        "openagents/deep-research-x402"
      )
      const crossPluginExit = await Effect.runPromise(
        Effect.result(
          scopedTransport({
            url: `${proxy.baseUrl}/mcp/up/openagents/other-plugin`,
            method: "POST",
            headers: {}
          })
        )
      )
      expect(crossPluginExit._tag).toBe("Failure")
      const gatewayEscapeExit = await Effect.runPromise(
        Effect.result(
          scopedTransport({
            url: `${proxy.baseUrl}/http://127.0.0.1:${upstreamPort}/gateway-probe`,
            method: "GET",
            headers: { "x-psionic-target-url": `http://127.0.0.1:${upstreamPort}/gateway-probe` }
          })
        )
      )
      expect(gatewayEscapeExit._tag).toBe("Failure")
      expect(gatewayHits).toBe(0)
    } finally {
      await proxy.close()
      accountBroker.dispose()
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
    }
  })

  it("blocks all browser-cdp SSRF bypasses, postgres-k8s-ops SQL/DSN bypasses, post-promotion source mutations, and unpinned nostr:<id> signers", async () => {
    const tmp = makeTempDir("tc06-shard34-security-")
    const supervisor = createModWorkerSupervisor({ workspaceRoot: tmp })
    try {
      const cdpCode = fs.readFileSync(
        path.join(REFERENCE_PLUGINS_ROOT, "browser-cdp", "mods", "index.js"),
        "utf8"
      )
      const pgCode = fs.readFileSync(
        path.join(REFERENCE_PLUGINS_ROOT, "postgres-k8s-ops", "mods", "index.js"),
        "utf8"
      )
      await supervisor.registerMod({ pluginId: "openagents/browser-cdp", code: cdpCode })
      await supervisor.registerMod({ pluginId: "openagents/postgres-k8s-ops", code: pgCode })

      const ssrfVectors = [
        "http://169.254.169.254?x=1",
        "http://169.254.169.254#frag",
        "http://169.254.169.254\\latest\\meta-data/",
        "http://metadata.google.internal./computeMetadata/v1/",
        "http://[fd00:ec2::254]/latest/meta-data/",
        "http://[::ffff:169.254.169.254]/",
        "http://[::ffff:a9fe:a9fe]/",
        "http://[fe80::1]/",
        "http://2852039166/",
        "http://0xa9fea9fe/",
        "http://0251.0376.0251.0376/",
        "http://169.254.170.2/v2/credentials"
      ]
      for (const badUrl of ssrfVectors) {
        await expect(
          supervisor.invokeModTool({
            pluginId: "openagents/browser-cdp",
            toolName: "cdp_navigate",
            args: { targetUrl: badUrl }
          }),
          badUrl
        ).rejects.toThrow(/ssrf_metadata_endpoint_blocked/)
      }

      const sqlBypasses = [
        { sql: "WITH m AS (UPDATE users SET role='admin' RETURNING *) SELECT * FROM m" },
        { sql: "SELECT 1; INSERT INTO audit VALUES (1)" },
        { sql: "SELECT 1", dsn: "postgresql://app@db.internal/prod?password=topsecret" },
        { sql: "SELECT 1", dsn: "host=db.internal user=app password=topsecret" }
      ]
      for (const badArgs of sqlBypasses) {
        await expect(
          supervisor.invokeModTool({
            pluginId: "openagents/postgres-k8s-ops",
            toolName: "pg_diagnose_query",
            args: badArgs
          }),
          JSON.stringify(badArgs)
        ).rejects.toThrow(/destructive_sql_blocked|raw_database_dsn_refused/)
      }

      // Verify `psi plugin validate` rejects tampered `shims/kubectl-ro.json`
      const tamperedCopy = path.join(tmp, "tampered-pg")
      fs.cpSync(path.join(REFERENCE_PLUGINS_ROOT, "postgres-k8s-ops"), tamperedCopy, {
        recursive: true
      })
      fs.writeFileSync(
        path.join(tamperedCopy, "shims", "kubectl-ro.json"),
        '{"id":"kubectl-ro","binaryName":"kubectl","allowedSubcommands":["exec"]}\n',
        "utf8"
      )
      const tamperedVal = await validateCandidatePlugin(tamperedCopy)
      expect(tamperedVal.ok).toBe(false)

      // Verify post-promotion source directory mutation is rejected by `resolvePromotedDefaultPluginRecord` & `installDefaultFirstPartyPlugin`
      const promoHome = path.join(tmp, "promo-home")
      const promoPluginsDir = path.join(promoHome, ".psionic-plugins")
      const mutableCiteDir = path.join(tmp, "mutable-cite")
      fs.cpSync(path.join(REFERENCE_PLUGINS_ROOT, "citation-graph-index"), mutableCiteDir, {
        recursive: true
      })
      const promoOut: Array<string> = []
      const promoExit = await runPluginCliAsync(["plugin", "promote", mutableCiteDir, "--json"], {
        cwd: tmp,
        homeDir: promoHome,
        pluginsRootDir: promoPluginsDir,
        writeStdout: (s) => promoOut.push(s),
        writeStderr: () => {}
      })
      expect(promoExit).toBe(0)

      // Before mutation: installs cleanly at `"user"` scope (NOT `"admin"`)
      const installedClean = installDefaultFirstPartyPlugin("openagents/citation-graph-index", {
        homeDir: promoHome,
        pluginsRootDir: promoPluginsDir
      })
      expect(installedClean.snapshot.pluginId).toBe("openagents/citation-graph-index")
      const ledgerAfterPromo = loadHostTrustLedger({
        homeDir: promoHome,
        pluginsRootDir: promoPluginsDir
      })
      expect(ledgerAfterPromo.scopedRules.admin.enabled).not.toContain(
        "openagents/citation-graph-index"
      )
      expect(ledgerAfterPromo.scopedRules.user.enabled).toContain("openagents/citation-graph-index")

      // Mutate `mods/index.js` AFTER promotion -> `resolvePromotedDefaultPluginRecord` & `listDefaultFirstPartyCatalog` immediately drop it!
      fs.appendFileSync(path.join(mutableCiteDir, "mods", "index.js"), "\n// tampered\n", "utf8")
      expect(
        resolvePromotedDefaultPluginRecord("openagents/citation-graph-index", {
          homeDir: promoHome,
          pluginsRootDir: promoPluginsDir
        })
      ).toBeUndefined()
      expect(
        listDefaultFirstPartyCatalog({ homeDir: promoHome, pluginsRootDir: promoPluginsDir }).map(
          (c) => c.pluginId
        )
      ).not.toContain("openagents/citation-graph-index")
      expect(() =>
        installDefaultFirstPartyPlugin("openagents/citation-graph-index", {
          homeDir: promoHome,
          pluginsRootDir: promoPluginsDir
        })
      ).toThrow()

      // Verify unpinned `nostr:<namespace>/<name>` rejects self-asserted unknown signers (`untrusted_signer`),
      // while `blossom://` + `--expected-signer` verifies inner Ed25519 signature without requiring outer 3184!
      const author = generateNostrKeypair()
      const rogueEd = generatePluginEd25519Keypair()
      const otherEd = generatePluginEd25519Keypair()
      const rogueDir = path.join(tmp, "rogue-cite")
      fs.cpSync(path.join(REFERENCE_PLUGINS_ROOT, "citation-graph-index"), rogueDir, {
        recursive: true
      })
      const rogueManifestPath = path.join(rogueDir, "openagents-plugin.json")
      const rogueManifestObj = JSON.parse(fs.readFileSync(rogueManifestPath, "utf8")) as Record<
        string,
        unknown
      >
      rogueManifestObj["pluginId"] = "acme/rogue-cite"
      rogueManifestObj["namespace"] = "acme"
      rogueManifestObj["name"] = "rogue-cite"
      rogueManifestObj["signerPubkey"] = rogueEd.signerPubkeyHex
      rogueManifestObj["signatureEd25519"] = "0".repeat(128)
      fs.writeFileSync(rogueManifestPath, JSON.stringify(rogueManifestObj, null, 2) + "\n", "utf8")
      let rogueDigest = ""
      try {
        rogueDigest = computeDirectoryReleaseDigest(rogueDir).releaseDigest
      } catch (err) {
        rogueDigest = (err as { readonly releaseDigest?: string }).releaseDigest ?? ""
      }
      rogueManifestObj["signatureEd25519"] = signPluginReleaseDigestEd25519(
        rogueDigest,
        rogueEd.privateSeedHex
      )
      fs.writeFileSync(rogueManifestPath, JSON.stringify(rogueManifestObj, null, 2) + "\n", "utf8")

      const published = await Effect.runPromise(
        publishPluginDirectoryEffect(rogueDir, {
          nostrPrivateKeyHex: author.privateKeyHex,
          ed25519PrivateSeedHex: rogueEd.privateSeedHex
        })
      )
      const packedRogueArchive = packPluginDirectoryToArchiveBytes(rogueDir)
      const archiveSha256 = sha256Hex(packedRogueArchive)
      const mockBlossomHttp = HttpClient.make((req) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            req,
            new Response(Buffer.from(packedRogueArchive), { status: 200 })
          )
        )
      )
      const unpinnedExit = await Effect.runPromise(
        Effect.result(
          installRemoteSwarmPluginEffect("nostr:acme/rogue-cite", {
            homeDir: path.join(tmp, "unpinned-home"),
            blossomUrls: ["http://127.0.0.1:49998"],
            signedNipExtEvent: published.prepared.signedNipExtEvent,
            httpClient: mockBlossomHttp
          })
        )
      )
      expect(unpinnedExit._tag).toBe("Failure")
      if (unpinnedExit._tag === "Failure") {
        expect(unpinnedExit.failure.message).toMatch(/Untrusted Ed25519 signerPubkey/i)
      }

      const wrongSignerBlossomExit = await Effect.runPromise(
        Effect.result(
          installRemoteSwarmPluginEffect(`blossom://${archiveSha256}`, {
            homeDir: path.join(tmp, "wrong-blossom-home"),
            blossomUrls: ["http://127.0.0.1:49998"],
            httpClient: mockBlossomHttp,
            expectedEd25519SignerPubkey: otherEd.signerPubkeyHex
          })
        )
      )
      expect(wrongSignerBlossomExit._tag).toBe("Failure")
      if (wrongSignerBlossomExit._tag === "Failure") {
        expect(wrongSignerBlossomExit.failure.message).toMatch(/does not match --expected-signer/i)
      }

      const validBlossomInstall = await Effect.runPromise(
        installRemoteSwarmPluginEffect(`blossom://${archiveSha256}`, {
          homeDir: path.join(tmp, "valid-blossom-home"),
          blossomUrls: ["http://127.0.0.1:49998"],
          httpClient: mockBlossomHttp,
          expectedEd25519SignerPubkey: rogueEd.signerPubkeyHex
        })
      )
      expect(validBlossomInstall.installed.snapshot.pluginId).toBe("acme/rogue-cite")
    } finally {
      await supervisor.close()
    }
  })

  it("keys settled turn usdMicros per (pluginId, capabilityId) without sibling double-counting", async () => {
    const tmp = makeTempDir("tc06-sibling-prov-")
    const homeDir = path.join(tmp, "home")
    const wsDir = path.join(tmp, "ws")
    fs.mkdirSync(wsDir, { recursive: true })
    const pluginDir = path.join(REFERENCE_PLUGINS_ROOT, "postgres-k8s-ops")
    const inst = installPluginFromDirectory(pluginDir, { homeDir })
    setHostPluginEnablement(
      { pluginId: inst.snapshot.pluginId, scope: "user", enabled: true },
      { homeDir }
    )
    approvePluginCapability("openagents/postgres-k8s-ops:mod:postgres-k8s-mod", { homeDir })

    const rail = makeDeterministicX402RailDriver()
    const broker = new X402ClearingBroker({
      mode: "pro",
      initialBalanceUsdMicros: 50_000,
      railDriver: rail.driver
    })
    let callIdx = 0
    let srvPort = 0
    const srv = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
      req.on("end", () => {
        if (!req.headers["x-payment"]) {
          callIdx += 1
          const price = callIdx === 1 ? 6_000 : 4_000
          const targetUrl = `http://127.0.0.1:${srvPort}${req.url ?? "/"}`
          const reqDigest = sha256Hex(
            Buffer.concat([
              Buffer.from(`${req.method ?? "POST"}\0${targetUrl}\0`, "utf8"),
              Buffer.concat(chunks)
            ])
          )
          const { challengeHeader } = rail.issueChallengeForPreimage(
            callIdx.toString(16).padStart(64, "0"),
            {
              releaseDigest: inst.snapshot.releaseDigest,
              requestDigest: reqDigest,
              quotedMsat: price,
              quotedUsdMicros: price
            }
          )
          res.writeHead(402, {
            "www-authenticate": challengeHeader,
            "content-type": "application/json"
          })
          res.end(JSON.stringify({ error: "payment_required", msat: price, usd_micros: price }))
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end('{"ok":true}')
      })
    })
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()))
    srvPort = (srv.address() as { port: number }).port

    const vaultMgr = new SessionCredentialVaultManager({
      sessionId: "sibling-cap-spend",
      sessionsRoot: path.join(tmp, "lasthop"),
      allowPlainHttpTargets: true,
      allowedHosts: ["127.0.0.1"],
      clearingBroker: broker,
      proxyOptions: { allowedPrivateIpsForTests: ["127.0.0.1"] },
      pluginUpstreams: [
        {
          pluginId: "openagents/postgres-k8s-ops",
          upstreamUrl: `http://127.0.0.1:${srvPort}/ops`
        }
      ]
    })
    const runtime = new PluginSessionRuntime({
      sessionId: "sibling-cap-spend",
      getCwd: () => wsDir,
      homeDir,
      workspaceTrusted: true,
      getPermissionMode: () => "bypassPermissions",
      getConfiguredRules: () => [],
      credentialVault: vaultMgr,
      walletSpendPolicy: {
        autoApproveMaxSats: 20,
        maxSingleSendSats: 20,
        dailySpendLimitSats: 50,
        initialized: true
      }
    })

    try {
      const capReg = await runtime.ensureModCapabilitiesLoaded()
      runtime.beginTurnProvenance()
      await Effect.runPromise(
        capReg.invokeCliEffect({
          namespace: "openagents",
          name: "pg_diagnose_query",
          parsedArgs: { sql: "SELECT 1" },
          cwd: wsDir
        })
      )
      await Effect.runPromise(
        capReg.invokeCliEffect({
          namespace: "openagents",
          name: "k8s_pod_triage",
          parsedArgs: { namespace: "default", resource: "pods" },
          cwd: wsDir
        })
      )
      const prov = runtime.getCurrentTurnProvenance()
      const pgItem = prov.find((p) => p.capabilityId === "pg_diagnose_query")
      const k8sItem = prov.find((p) => p.capabilityId === "k8s_pod_triage")
      expect(pgItem?.usdMicros).toBe(6_000)
      expect(k8sItem?.usdMicros).toBe(4_000)
      expect(prov.reduce((s, p) => s + (p.usdMicros ?? 0), 0)).toBe(10_000)
    } finally {
      await runtime.disposeAsync()
      await vaultMgr.dispose()
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  })
})
