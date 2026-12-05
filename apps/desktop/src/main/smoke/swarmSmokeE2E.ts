// Firm reason: 6 (Packaged Electron main + renderer live E2E verification runner for BitTorrent v1+v2 Swarm Client UI #14371)
import type { BrowserWindow } from "electron"
import fs from "node:fs"
import path from "node:path"
import type { DesktopRuntime } from "../desktopRuntime.ts"
import { resolveSwarmBinaryPath } from "../psionic/index.ts"
import { getDesktopSmokeEnv } from "./smokeEnv.ts"

export interface SwarmPackagedLiveE2EResult {
  readonly ok: boolean
  readonly swarmBinaryPath: string | null
  readonly bundledSwarmBinaryExists: boolean
  readonly activeTorrents: number
  readonly torrentRowsCount: number
  readonly listenPort: number
  readonly trackersCount: number
  readonly redactedPrivateTrackerPresent: boolean
  readonly snapshotSecretClean: boolean
  readonly ui: {
    readonly sidebarBtnFound: boolean
    readonly paneOpened: boolean
    readonly sparklineRendered: boolean
    readonly transferRowCount: number
    readonly firstRowId: string | null
    readonly generalTabOk: boolean
    readonly pieceMapRendered: boolean
    readonly peersTabOk: boolean
    readonly trackersTabOk: boolean
    readonly filesTabOk: boolean
    readonly pauseTransitioned: boolean
    readonly resumeTransitioned: boolean
    readonly uploadLimitUpdated: boolean
    readonly searchModalOpenedAndClosed: boolean
    readonly domSecretClean: boolean
    readonly bannedCryptoTermsPresent: boolean
  }
  readonly screenshots: ReadonlyArray<string>
}

async function maybeCaptureScreenshot(
  win: BrowserWindow,
  dir: string | undefined,
  fileName: string,
  outList: Array<string>
): Promise<void> {
  if (!dir || win.isDestroyed()) return
  try {
    fs.mkdirSync(dir, { recursive: true })
    const img = await win.webContents.capturePage()
    const full = path.join(dir, fileName)
    fs.writeFileSync(full, img.toPNG())
    outList.push(full)
  } catch {
    // Non-fatal in displayless environments
  }
}

function hasUnredactedPrivateTracker(raw: string): boolean {
  if (raw.includes("pfct_")) return true
  return /tracker\.pirateface\.co:6970\/(?!<redacted>\/|&lt;redacted&gt;\/)[^/\s"'<>]+\/announce/i.test(
    raw
  )
}

export async function runSwarmPackagedLiveE2E(
  rt: DesktopRuntime,
  win: BrowserWindow,
  opts: { readonly isPackaged: boolean; readonly repoRoot: string | null }
): Promise<SwarmPackagedLiveE2EResult> {
  const screenshotDir = getDesktopSmokeEnv().swarmScreenshotDir
  const screenshots: Array<string> = []

  await rt.localModels.ensureProbed()
  const initialSeeding = rt.localModels.buildSnapshot().swarmSeeding
  const swarmBinaryPath = resolveSwarmBinaryPath({
    resourcesPath: process.resourcesPath,
    isPackaged: opts.isPackaged,
    repoRoot: opts.repoRoot,
    env: process.env
  })
  const bundledSwarmBinaryExists =
    !opts.isPackaged ||
    (swarmBinaryPath !== null &&
      swarmBinaryPath.includes(path.join("Resources", "psionic")) &&
      fs.existsSync(swarmBinaryPath))

  try {
    if (!initialSeeding?.enabled) {
      await rt.localModels.handleInvoke("localModelSetSwarmConfig", { seedEnabled: true })
    }

    const deadline = Date.now() + 25_000
    while (Date.now() < deadline) {
      const snap = rt.localModels.buildSnapshot().swarmSeeding
      if (snap && (snap.torrents?.length ?? 0) > 0 && snap.activeTorrents > 0) {
        break
      }
      await new Promise((r) => setTimeout(r, 250))
    }
    rt.localModels.broadcastNow()

    const liveSeeding = rt.localModels.buildSnapshot().swarmSeeding
    const rawSnapshotJson = JSON.stringify(liveSeeding ?? {})
    const snapshotSecretClean = !hasUnredactedPrivateTracker(rawSnapshotJson)
    const redactedPrivateTrackerPresent = (liveSeeding?.trackers ?? []).some((t) =>
      t.url.includes(":6970/<redacted>/announce")
    )

    // Enter main shell (local-only if signed out) and open Swarm Client view
    const step1 = (await win.webContents.executeJavaScript(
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

        let swarmBtn = await waitFor(
          () => document.querySelector('[data-testid="app-sidebar-swarm-btn"]'),
          3500
        );
        if (!swarmBtn) {
          const localBtn =
            (await waitFor(() => document.querySelector('[data-testid="app-local-only-btn"]'), 2500)) ||
            document.querySelector('[data-testid="app-login-local-only-btn"]');
          if (localBtn) localBtn.click();
          swarmBtn = await waitFor(
            () => document.querySelector('[data-testid="app-sidebar-swarm-btn"]'),
            6000
          );
        }
        if (!swarmBtn) {
          return { sidebarBtnFound: false, paneOpened: false };
        }
        swarmBtn.click();
        const pane = await waitFor(
          () => document.querySelector('[data-testid="app-swarm-client-pane"]'),
          5000
        );
        if (!pane) {
          return { sidebarBtnFound: true, paneOpened: false };
        }
        await waitFor(
          () => document.querySelectorAll('[data-testid="swarm-transfer-row"]').length > 0,
          8000
        );
        const rows = Array.from(document.querySelectorAll('[data-testid="swarm-transfer-row"]'));
        const sparkline = document.querySelector('[data-testid="swarm-hud-sparkline"]');
        const generalPane = document.querySelector('[data-testid="swarm-inspector-general"]');
        const pieceMap = document.querySelector('[data-testid="swarm-inspector-piece-map"]');
        const actionBtn =
          document.querySelector('[data-testid^="swarm-row-pause-"]') ||
          document.querySelector('[data-testid^="swarm-row-resume-"]');
        const rawTid = actionBtn ? actionBtn.getAttribute("data-testid") || "" : "";
        const firstRowId = rawTid.startsWith("swarm-row-pause-")
          ? rawTid.replace("swarm-row-pause-", "")
          : rawTid.startsWith("swarm-row-resume-")
            ? rawTid.replace("swarm-row-resume-", "")
            : null;
        return {
          sidebarBtnFound: true,
          paneOpened: true,
          sparklineRendered: Boolean(
            sparkline &&
              (sparkline.tagName.toLowerCase() === "svg" || sparkline.querySelector("svg"))
          ),
          transferRowCount: rows.length,
          firstRowId,
          generalTabOk: Boolean(generalPane),
          pieceMapRendered: Boolean(pieceMap)
        };
      })()`,
      true
    )) as {
      readonly sidebarBtnFound: boolean
      readonly paneOpened: boolean
      readonly sparklineRendered?: boolean
      readonly transferRowCount?: number
      readonly firstRowId?: string | null
      readonly generalTabOk?: boolean
      readonly pieceMapRendered?: boolean
    }

    await maybeCaptureScreenshot(win, screenshotDir, "swarm-live-01-overview-general.png", screenshots)

    let peersTabOk = false
    let trackersTabOk = false
    let filesTabOk = false
    let pauseTransitioned = false
    let resumeTransitioned = false
    let uploadLimitUpdated = false
    let searchModalOpenedAndClosed = false
    let domSecretClean = true
    let bannedCryptoTermsPresent = false

    if (step1.paneOpened) {
      peersTabOk = Boolean(
        await win.webContents.executeJavaScript(
          `(async () => {
            const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
            const btn = document.querySelector('[data-testid="swarm-inspector-tab-peers"]');
            if (!btn) return false;
            btn.click();
            await sleep(150);
            return Boolean(
              document.querySelector('[data-testid="swarm-inspector-peers"]') ||
                document.querySelector('[data-testid="swarm-inspector-peers-empty"]')
            );
          })()`,
          true
        )
      )
      await maybeCaptureScreenshot(win, screenshotDir, "swarm-live-02-inspector-peers.png", screenshots)

      const trackersRes = (await win.webContents.executeJavaScript(
        `(async () => {
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const btn = document.querySelector('[data-testid="swarm-inspector-tab-trackers"]');
          if (!btn) return { ok: false, html: "" };
          btn.click();
          await sleep(150);
          const el = document.querySelector('[data-testid="swarm-inspector-trackers"]');
          return { ok: Boolean(el), html: document.documentElement.innerHTML };
        })()`,
        true
      )) as { readonly ok: boolean; readonly html: string }
      trackersTabOk = trackersRes.ok
      domSecretClean = !hasUnredactedPrivateTracker(trackersRes.html)
      await maybeCaptureScreenshot(
        win,
        screenshotDir,
        "swarm-live-03-inspector-trackers.png",
        screenshots
      )

      filesTabOk = Boolean(
        await win.webContents.executeJavaScript(
          `(async () => {
            const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
            const btn = document.querySelector('[data-testid="swarm-inspector-tab-files"]');
            if (!btn) return false;
            btn.click();
            await sleep(150);
            return Boolean(
              document.querySelector('[data-testid="swarm-inspector-files"]') &&
                document.querySelectorAll('[data-testid="swarm-file-row"]').length > 0
            );
          })()`,
          true
        )
      )
      await maybeCaptureScreenshot(win, screenshotDir, "swarm-live-04-inspector-files.png", screenshots)

      const controlsRes = (await win.webContents.executeJavaScript(
        `(async () => {
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const waitFor = async (pred, timeoutMs) => {
            const until = Date.now() + timeoutMs;
            while (Date.now() < until) {
              const val = pred();
              if (val) return val;
              await sleep(100);
            }
            return null;
          };

          const rowId = ${JSON.stringify(step1.firstRowId ?? null)};
          let pausedOk = false;
          let resumedOk = false;
          if (rowId) {
            const initialPauseBtn = document.querySelector('[data-testid="swarm-row-pause-' + rowId + '"]');
            const initialResumeBtn = document.querySelector('[data-testid="swarm-row-resume-' + rowId + '"]');
            if (initialPauseBtn) {
              initialPauseBtn.click();
              const resumeBtn = await waitFor(
                () => document.querySelector('[data-testid="swarm-row-resume-' + rowId + '"]'),
                6000
              );
              pausedOk = Boolean(resumeBtn);
              if (resumeBtn) {
                resumeBtn.click();
                const restoredPauseBtn = await waitFor(
                  () => document.querySelector('[data-testid="swarm-row-pause-' + rowId + '"]'),
                  6000
                );
                resumedOk = Boolean(restoredPauseBtn);
              }
            } else if (initialResumeBtn) {
              initialResumeBtn.click();
              const pauseBtnAfterResume = await waitFor(
                () => document.querySelector('[data-testid="swarm-row-pause-' + rowId + '"]'),
                6000
              );
              resumedOk = Boolean(pauseBtnAfterResume);
              if (pauseBtnAfterResume) {
                pauseBtnAfterResume.click();
                const restoredResumeBtn = await waitFor(
                  () => document.querySelector('[data-testid="swarm-row-resume-' + rowId + '"]'),
                  6000
                );
                pausedOk = Boolean(restoredResumeBtn);
              }
            }
          }

          let limitOk = false;
          const upTrigger = document.querySelector('[data-testid="swarm-hud-upload-limit"]');
          if (upTrigger && upTrigger instanceof HTMLElement) {
            const prevLabel = (upTrigger.textContent || "").trim();
            const targetLabel = prevLabel.includes("10 MB/s") ? "Up: 50 MB/s" : "Up: 10 MB/s";
            upTrigger.click();
            const opt = await waitFor(() => {
              const items = Array.from(document.querySelectorAll(".oa-select-option"));
              return items.find((el) => (el.textContent || "").includes(targetLabel)) || null;
            }, 2500);
            if (opt && opt instanceof HTMLElement) {
              opt.click();
              const updated = await waitFor(
                () => (upTrigger.textContent || "").includes(targetLabel),
                4000
              );
              limitOk = Boolean(updated);
            }
          }

          let modalOk = false;
          const openSearch = document.querySelector('[data-testid="swarm-open-search-btn"]');
          if (openSearch) {
            openSearch.click();
            const modal = await waitFor(
              () => document.querySelector('[data-testid="swarm-modal-search"]'),
              3000
            );
            modalOk = Boolean(modal);
          }

          const paneText =
            document.querySelector('[data-testid="app-swarm-client-pane"]')?.textContent ?? "";
          const cryptoPresent = /\\b(sats|Bitcoin|Lightning|Wallet)\\b/i.test(paneText);
          return { pausedOk, resumedOk, limitOk, modalOk, cryptoPresent };
        })()`,
        true
      )) as {
        readonly pausedOk: boolean
        readonly resumedOk: boolean
        readonly limitOk: boolean
        readonly modalOk: boolean
        readonly cryptoPresent: boolean
      }

      await maybeCaptureScreenshot(
        win,
        screenshotDir,
        "swarm-live-05-pirateface-modal.png",
        screenshots
      )

      if (controlsRes.modalOk) {
        const closed = Boolean(
          await win.webContents.executeJavaScript(
            `(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const closeBtn = document.querySelector('[data-testid="swarm-modal-close-btn"]');
              if (closeBtn) closeBtn.click();
              await sleep(150);
              return document.querySelector('[data-testid="swarm-modal-search"]') === null;
            })()`,
            true
          )
        )
        searchModalOpenedAndClosed = closed
      }

      pauseTransitioned = controlsRes.pausedOk
      resumeTransitioned = controlsRes.resumedOk
      uploadLimitUpdated = controlsRes.limitOk
      bannedCryptoTermsPresent = controlsRes.cryptoPresent
    }

    const activeTorrents = liveSeeding?.activeTorrents ?? 0
    const torrentRowsCount = liveSeeding?.torrents?.length ?? 0
    const listenPort = liveSeeding?.listenPort ?? 0
    const trackersCount = liveSeeding?.trackers?.length ?? 0

    const ok =
      bundledSwarmBinaryExists &&
      activeTorrents > 0 &&
      torrentRowsCount > 0 &&
      snapshotSecretClean &&
      step1.sidebarBtnFound &&
      step1.paneOpened &&
      Boolean(step1.sparklineRendered) &&
      (step1.transferRowCount ?? 0) > 0 &&
      Boolean(step1.generalTabOk) &&
      Boolean(step1.pieceMapRendered) &&
      peersTabOk &&
      trackersTabOk &&
      filesTabOk &&
      pauseTransitioned &&
      resumeTransitioned &&
      uploadLimitUpdated &&
      searchModalOpenedAndClosed &&
      domSecretClean &&
      !bannedCryptoTermsPresent

    return {
      ok,
      swarmBinaryPath,
      bundledSwarmBinaryExists,
      activeTorrents,
      torrentRowsCount,
      listenPort,
      trackersCount,
      redactedPrivateTrackerPresent,
      snapshotSecretClean,
      ui: {
        sidebarBtnFound: step1.sidebarBtnFound,
        paneOpened: step1.paneOpened,
        sparklineRendered: Boolean(step1.sparklineRendered),
        transferRowCount: step1.transferRowCount ?? 0,
        firstRowId: step1.firstRowId ?? null,
        generalTabOk: Boolean(step1.generalTabOk),
        pieceMapRendered: Boolean(step1.pieceMapRendered),
        peersTabOk,
        trackersTabOk,
        filesTabOk,
        pauseTransitioned,
        resumeTransitioned,
        uploadLimitUpdated,
        searchModalOpenedAndClosed,
        domSecretClean,
        bannedCryptoTermsPresent
      },
      screenshots
    }
  } finally {
    if (initialSeeding) {
      await rt.localModels
        .handleInvoke("localModelSetSwarmConfig", {
          seedEnabled: initialSeeding.enabled,
          maxUploadMbps: initialSeeding.maxUploadMbps,
          ...(typeof initialSeeding.maxDownloadMbps === "number"
            ? { maxDownloadMbps: initialSeeding.maxDownloadMbps }
            : {})
        })
        .catch(() => undefined)
    }
  }
}
