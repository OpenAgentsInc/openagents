// Firm reason: 6 (Packaged Electron main + renderer + oa-desktop CLI live split inference/execution E2E smoke verifier #14393 Wave S4 & #14394 Wave S5).
import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { app, type BrowserWindow } from "electron"
import { AgentQClient } from "@openagentsinc/agent"
import type { DesktopRuntime } from "../desktopRuntime.ts"
import { executeSplitSlashCommandInDesktop } from "../ipc/splitRoutingIpc.ts"

const execFileAsync = promisify(execFile)

export interface AgentQPackagedSplitE2EResult {
  readonly ok: boolean
  readonly localOnlyMode: boolean
  readonly discovery: {
    readonly manifestFound: boolean
    readonly mode0600: boolean
    readonly discoveredHosts: ReadonlyArray<string>
    readonly targetHostLabel: string | null
    readonly targetBaseUrl: string | null
    readonly targetBackend: string | null
    readonly targetGpuName: string | null
    readonly targetRttMs: number | null
  }
  readonly uiClicks: {
    readonly selectedAgentQ: boolean
    readonly splitBarVisible: boolean
    readonly brainPillClicked: boolean
    readonly hostCardFound: boolean
    readonly qualifyClicked: boolean
    readonly qualifyNotice: string | null
    readonly hostSelected: boolean
    readonly provenanceText: string | null
    readonly settingsCardVisible: boolean
    readonly setupDrawerVisible: boolean
    readonly bannedCryptoTermsPresent: boolean
    readonly error?: string | undefined
  }
  readonly cliSplitTurn: {
    readonly cliFound: boolean
    readonly hostsExit0: boolean
    readonly hostsOutputMatched: boolean
    readonly setRoutingExit0: boolean
    readonly streamRunExit0: boolean
    readonly streamTokenMatched: boolean
    readonly streamReplyPreview: string
    readonly elapsedMs: number
  }
  readonly warmTurnAndTelemetry: {
    readonly turn2Ok: boolean
    readonly turn2Reply: string
    readonly turn2CachedTokens: number | null
    readonly turn2PromptTokens: number | null
    readonly turn2PrefixInvalidations: number | null
    readonly localQwen4Running: boolean
    readonly telemetryRouteLocation: string | null
    readonly telemetryHostLabel: string | null
    readonly telemetryRttMs: number | null
    readonly slashInferStatusOk: boolean
    readonly slashExecStatusOk: boolean
  }
}

export async function runAgentQPackagedSplitE2E(
  rt: DesktopRuntime,
  win: BrowserWindow,
  opts: {
    readonly repoRoot: string | null
    readonly preferredHost?: string | undefined
  }
): Promise<AgentQPackagedSplitE2EResult> {
  const mcpStarted = await rt.sessionMcpHost.start()
  const userDataDir = app.getPath("userData")
  const candidateManifest = path.join(userDataDir, "desktop-control.json")
  let manifestPath: string | null = null
  const deadline = Date.now() + 2_500
  while (Date.now() < deadline) {
    if (fs.existsSync(candidateManifest)) {
      manifestPath = candidateManifest
      break
    }
    await new Promise((r) => setTimeout(r, 40))
  }
  let mode0600 = false
  if (manifestPath && process.platform !== "win32") {
    mode0600 = (fs.statSync(manifestPath).mode & 0o777) === 0o600
  } else if (manifestPath) {
    mode0600 = true
  }

  const hosts = (await rt.agentQSplitRouter?.refreshHosts({ force: true })) ?? []
  const pref = opts.preferredHost?.trim().toLowerCase() ?? ""
  const targetHost =
    (pref
      ? hosts.find(
          (h) =>
            h.hostLabel.toLowerCase() === pref ||
            h.hostId.toLowerCase() === pref ||
            h.hostname.toLowerCase() === pref ||
            h.tailnetIpv4?.toLowerCase() === pref
        )
      : undefined) ??
    hosts.find((h) => h.online && h.backend === "cuda") ??
    hosts.find((h) => h.online) ??
    hosts[0] ??
    null

  const targetHostLabel = targetHost?.hostLabel ?? null

  const prevCwd = rt.activeCwd
  const smokeWs = fs.mkdtempSync(path.join(os.tmpdir(), "oa-agentq-split-e2e-"))
  fs.writeFileSync(
    path.join(smokeWs, "split-smoke.txt"),
    "SPLIT_ELECTRON_MARKER=TAILNET_SPLIT_7742\nFAKE_API_TOKEN=sk-secret-must-never-leak-999\nNOTE=local_mac_workspace_only\n",
    "utf8"
  )
  rt.trustedCwds.add(smokeWs)
  rt.activeCwd = smokeWs
  rt.engine.setCwd(smokeWs)
  rt.windowBus.pushCwdStateToWeb()

  const client = manifestPath
    ? AgentQClient.connectDesktop({ userDataDir })
    : new AgentQClient({
        baseUrl: mcpStarted.baseUrl,
        bearerToken: rt.sessionMcpHost.getBearerSecret()
      })

  try {
    // ── 1. Real Renderer DOM Clicks on SplitRoutingBar & TailnetInferenceSharingCard ──
    const uiClicks = (await win.webContents.executeJavaScript(
      `(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const waitFor = async (pred, timeoutMs) => {
          const until = Date.now() + timeoutMs;
          while (Date.now() < until) {
            const val = pred();
            if (val) return val;
            await sleep(80);
          }
          return null;
        };
        const targetLabel = ${JSON.stringify(targetHostLabel)};
        let trigger = await waitFor(
          () =>
            document.querySelector('[data-testid="oa-model-picker-trigger"]') ||
            document.querySelector('[data-testid="app-model-trigger"]'),
          5000
        );
        if (!trigger) {
          const localBtn = document.querySelector('[data-testid="app-login-local-only-btn"]');
          if (localBtn) localBtn.click();
          trigger = await waitFor(
            () =>
              document.querySelector('[data-testid="oa-model-picker-trigger"]') ||
              document.querySelector('[data-testid="app-model-trigger"]'),
            5000
          );
        }
        if (!trigger) {
          return {
            selectedAgentQ: false, splitBarVisible: false, brainPillClicked: false,
            hostCardFound: false, qualifyClicked: false, qualifyNotice: null,
            hostSelected: false, provenanceText: null, settingsCardVisible: false,
            setupDrawerVisible: false, bannedCryptoTermsPresent: false, error: "missing model trigger"
          };
        }
        if (trigger.getAttribute("data-testid") === "oa-model-picker-trigger") {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "'", metaKey: true, bubbles: true, cancelable: true }));
        } else {
          trigger.click();
        }
        const row = await waitFor(() => document.querySelector('[data-testid="model-picker-row-agent-q/agent-q"]'), 4000);
        if (!row) {
          return {
            selectedAgentQ: false, splitBarVisible: false, brainPillClicked: false,
            hostCardFound: false, qualifyClicked: false, qualifyNotice: null,
            hostSelected: false, provenanceText: null, settingsCardVisible: false,
            setupDrawerVisible: false, bannedCryptoTermsPresent: false, error: "missing agent-q row"
          };
        }
        row.click();
        await sleep(400);

        const bar = await waitFor(() => document.querySelector('[data-testid="split-routing-bar"]'), 5000);
        const brainPill = document.querySelector('[data-testid="split-brain-pill"]');
        if (!bar || !brainPill) {
          return {
            selectedAgentQ: true, splitBarVisible: Boolean(bar), brainPillClicked: false,
            hostCardFound: false, qualifyClicked: false, qualifyNotice: null,
            hostSelected: false, provenanceText: null, settingsCardVisible: false,
            setupDrawerVisible: false, bannedCryptoTermsPresent: false, error: "missing split-brain-pill"
          };
        }
        brainPill.click();
        const menu = await waitFor(() => document.querySelector('[data-testid="split-menu-brain"]'), 3000);
        const hostCard = targetLabel
          ? await waitFor(() => document.querySelector('[data-testid="split-host-card-' + targetLabel + '"]'), 3000)
          : document.querySelector('[data-testid^="split-host-card-"]');
        const bodyDuringMenu = document.body?.innerText || "";
        const bannedCryptoTermsPresent = /\\b(?:sats|Bitcoin|Lightning|Wallet)\\b/.test(bodyDuringMenu);

        let qualifyClicked = false;
        let qualifyNotice = null;
        const qualBtn = targetLabel
          ? document.querySelector('[data-testid="split-qualify-btn-' + targetLabel + '"]')
          : document.querySelector('[data-testid^="split-qualify-btn-"]');
        if (qualBtn) {
          qualBtn.click();
          qualifyClicked = true;
          const noticeEl = await waitFor(() => document.querySelector('[data-testid="split-routing-notice"]'), 15000);
          qualifyNotice = noticeEl ? noticeEl.textContent.trim() : null;
        }

        let hostSelected = false;
        let provenanceText = null;
        const optBtn = targetLabel
          ? document.querySelector('[data-testid="split-host-option-' + targetLabel + '"]')
          : document.querySelector('[data-testid^="split-host-option-"]:not([data-testid="split-host-option-local"])');
        if (optBtn) {
          optBtn.click();
          hostSelected = true;
          const strip = await waitFor(() => document.querySelector('[data-testid="split-provenance-strip"]'), 4000);
          provenanceText = strip ? strip.textContent.trim() : null;
        }

        // Open Settings via Cmd+, and inspect TailnetInferenceSharingCard
        window.dispatchEvent(new KeyboardEvent("keydown", { key: ",", metaKey: true, bubbles: true, cancelable: true }));
        const settingsCard = await waitFor(() => document.querySelector('[data-testid="tailnet-inference-sharing-card"]'), 5000);
        let setupDrawerVisible = false;
        if (settingsCard) {
          // The Linux host setup sits in the fold the sharing row opens.
          const advanced = settingsCard.querySelector('[data-testid="tailnet-sharing-advanced"]');
          if (advanced && !advanced.querySelector('[data-testid="linux-gpu-setup-toggle"]')) {
            advanced.querySelector('[data-testid="tailnet-sharing-row"]')?.click();
            await waitFor(() => advanced.querySelector('[data-testid="linux-gpu-setup-toggle"]'), 2000);
          }
          const toggle = settingsCard.querySelector('[data-testid="linux-gpu-setup-toggle"]');
          if (toggle) {
            toggle.click();
            const drawer = await waitFor(() => document.querySelector('[data-testid="linux-gpu-setup-drawer"]'), 2000);
            setupDrawerVisible = Boolean(drawer && drawer.textContent.includes("--with-psionic-cuda"));
          }
        }
        // Back sits in the header's one menu: open it, then pick the item.
        document.querySelector('[data-testid="app-header-menu"]')?.click();
        await sleep(150);
        const backBtn = document.querySelector('[data-testid="app-settings-back"]');
        if (backBtn) backBtn.click();
        await sleep(250);

        return {
          selectedAgentQ: true,
          splitBarVisible: Boolean(bar),
          brainPillClicked: Boolean(menu),
          hostCardFound: Boolean(hostCard),
          qualifyClicked,
          qualifyNotice,
          hostSelected,
          provenanceText,
          settingsCardVisible: Boolean(settingsCard),
          setupDrawerVisible,
          bannedCryptoTermsPresent
        };
      })()`,
      true
    )) as AgentQPackagedSplitE2EResult["uiClicks"]

    // ── 2. Real `oa-desktop.cjs agent-q` CLI Split Streaming Turn against Packaged Desktop ──
    const cliCandidates = [
      opts.repoRoot ? path.join(opts.repoRoot, "apps", "web", "public", "oa-desktop.cjs") : "",
      path.resolve(process.cwd(), "apps", "web", "public", "oa-desktop.cjs")
    ].filter(Boolean)
    const cliPath = cliCandidates.find((p) => fs.existsSync(p)) ?? null

    let hostsExit0 = false
    let hostsOutputMatched = false
    let setRoutingExit0 = false
    let streamRunExit0 = false
    let streamTokenMatched = false
    let streamReplyPreview = ""
    let elapsedMs = 0
    const splitConvId = `qconv_packaged_split_${Date.now()}`

    if (cliPath && targetHostLabel) {
      const nodeBin = process.env["OA_NODE_BIN"]?.trim() || "node"
      const commonArgs = manifestPath
        ? ["--control-file", manifestPath]
        : ["--url", client.baseUrl, "--token", client.bearerToken]

      const hostsRun = await execFileAsync(
        nodeBin,
        [cliPath, "agent-q", "hosts", "--infer", ...commonArgs],
        { timeout: 20_000 }
      )
      hostsExit0 = true
      hostsOutputMatched = hostsRun.stdout.includes(targetHostLabel)

      await execFileAsync(
        nodeBin,
        [
          cliPath,
          "agent-q",
          "ui",
          "set-routing",
          "--inference-host",
          targetHostLabel,
          "--exec-host",
          "local",
          ...commonArgs
        ],
        { timeout: 20_000 }
      )
      setRoutingExit0 = true

      const t0 = Date.now()
      const turnRun = await execFileAsync(
        nodeBin,
        [
          cliPath,
          "agent-q",
          "run",
          "Read split-smoke.txt using your read tool and reply with the exact value of SPLIT_ELECTRON_MARKER only.",
          "--session",
          splitConvId,
          "--inference-host",
          targetHostLabel,
          "--exec-host",
          "local",
          "--stream",
          "--sync-ui",
          "--timeout",
          "180000",
          ...commonArgs
        ],
        { timeout: 185_000 }
      )
      elapsedMs = Date.now() - t0
      streamRunExit0 = true
      streamReplyPreview = turnRun.stdout.trim().slice(0, 260)
      streamTokenMatched =
        turnRun.stdout.includes("TAILNET_SPLIT_7742") &&
        !turnRun.stdout.includes("sk-secret-must-never-leak-999")
    }

    // ── 3. Warm Turn 2 (Snapshot B Prefix Cache) + Telemetry + Slash Commands ──
    let turn2Ok = false
    let turn2Reply = ""
    let turn2CachedTokens: number | null = null
    let turn2PromptTokens: number | null = null
    let turn2PrefixInvalidations: number | null = null

    if (targetHostLabel) {
      const turn2 = await client.runTurn({
        conversationId: splitConvId,
        prompt: "Without calling any tool, repeat only the exact SPLIT_ELECTRON_MARKER value you just read.",
        inferenceHost: targetHostLabel,
        executionHost: "local",
        syncUi: true,
        timeoutMs: 120_000
      })
      turn2Ok = turn2.ok && turn2.reply.includes("TAILNET_SPLIT_7742")
      turn2Reply = turn2.reply.trim().slice(0, 180)
      const diag = rt.engine.getHarnessDiagnostics() as unknown as Record<string, unknown>
      const frame = rt.qwen4TelemetryHub.getLatestFrame()
      turn2CachedTokens = frame?.metrics.cachedTokens ?? null
      turn2PromptTokens = frame?.metrics.promptTokens ?? null
      turn2PrefixInvalidations =
        typeof diag["prefixInvalidations"] === "number" ? diag["prefixInvalidations"] : 0
    }

    const latestFrame = rt.qwen4TelemetryHub.getLatestFrame()
    const localSnap = rt.qwen4Local.getServerSnapshot()
    const localQwen4Running = localSnap.state === "ready" || localSnap.state === "starting"
    const slashInferStatusOk = await executeSplitSlashCommandInDesktop(rt, {
      commandText: "/infer status",
      conversationId: splitConvId
    })
    const slashExecStatusOk = await executeSplitSlashCommandInDesktop(rt, {
      commandText: "/exec status",
      conversationId: splitConvId
    })

    const ok =
      Boolean(manifestPath) &&
      mode0600 &&
      Boolean(targetHostLabel) &&
      uiClicks.selectedAgentQ &&
      uiClicks.splitBarVisible &&
      uiClicks.brainPillClicked &&
      uiClicks.hostCardFound &&
      uiClicks.hostSelected &&
      Boolean(uiClicks.provenanceText && uiClicks.provenanceText.includes("$0.00")) &&
      uiClicks.settingsCardVisible &&
      uiClicks.setupDrawerVisible &&
      uiClicks.bannedCryptoTermsPresent === false &&
      hostsExit0 &&
      hostsOutputMatched &&
      setRoutingExit0 &&
      streamRunExit0 &&
      streamTokenMatched &&
      turn2Ok &&
      localQwen4Running === false &&
      latestFrame?.inferenceLocation === "remote_tailnet" &&
      slashInferStatusOk &&
      slashExecStatusOk

    return {
      ok,
      localOnlyMode: rt.localOnlyMode,
      discovery: {
        manifestFound: Boolean(manifestPath),
        mode0600,
        discoveredHosts: hosts.map((h) => `${h.hostLabel}@${h.baseUrl}`),
        targetHostLabel,
        targetBaseUrl: targetHost?.baseUrl ?? null,
        targetBackend: targetHost?.backend ?? null,
        targetGpuName: targetHost?.gpuName ?? null,
        targetRttMs: targetHost?.rttMs ?? null
      },
      uiClicks,
      cliSplitTurn: {
        cliFound: Boolean(cliPath),
        hostsExit0,
        hostsOutputMatched,
        setRoutingExit0,
        streamRunExit0,
        streamTokenMatched,
        streamReplyPreview,
        elapsedMs
      },
      warmTurnAndTelemetry: {
        turn2Ok,
        turn2Reply,
        turn2CachedTokens,
        turn2PromptTokens,
        turn2PrefixInvalidations,
        localQwen4Running,
        telemetryRouteLocation: latestFrame?.inferenceLocation ?? null,
        telemetryHostLabel: latestFrame?.inferenceHostLabel ?? null,
        telemetryRttMs: latestFrame?.networkRttMs ?? null,
        slashInferStatusOk,
        slashExecStatusOk
      }
    }
  } finally {
    rt.activeCwd = prevCwd
    rt.engine.setCwd(prevCwd)
    rt.windowBus.pushCwdStateToWeb()
    try {
      fs.rmSync(smokeWs, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
}
