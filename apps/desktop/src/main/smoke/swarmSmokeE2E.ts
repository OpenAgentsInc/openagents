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
    /** The Open row for the Swarm client, in the Local models Advanced fold. */
    readonly entryFound: boolean
    readonly paneOpened: boolean
    readonly sparklineRendered: boolean
    readonly transferRowCount: number
    readonly firstRowId: string | null
    readonly inspectorOpened: boolean
    readonly generalOk: boolean
    readonly pieceMapRendered: boolean
    readonly peersOk: boolean
    readonly trackersOk: boolean
    readonly filesOk: boolean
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

    // Shared by every renderer step below.
    const domHelpers = `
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
        const byId = (id) => document.querySelector('[data-testid="' + id + '"]');
        // Opens an Advanced fold (the kit's disclosure) when it is closed.
        const openFold = async (root) => {
          const trigger = root ? root.querySelector(".oa-advanced-trigger") : null;
          if (trigger && trigger.getAttribute("aria-expanded") !== "true") {
            trigger.click();
            await sleep(200);
          }
        };
        // Opens a ··· menu and picks the item with this label.
        const pickMenuItem = async (menuTestId, label) => {
          const trigger = byId(menuTestId);
          if (!trigger) return false;
          trigger.click();
          const item = await waitFor(
            () =>
              Array.from(document.querySelectorAll('[role="menuitem"]')).find(
                (el) => (el.textContent || "").trim() === label
              ) || null,
            2500
          );
          if (!item) return false;
          item.click();
          await sleep(150);
          return true;
        };
        const transferRows = () =>
          Array.from(document.querySelectorAll('[data-testid^="swarm-row-"]')).filter(
            (el) => !(el.getAttribute("data-testid") || "").startsWith("swarm-row-more-")
          );
    `

    // Enter the main shell (local-only if signed out) and open the Swarm client. Swarm has no
    // sidebar row: it opens from the Local models Advanced fold, reached from the model picker.
    const step1 = (await win.webContents.executeJavaScript(
      `(async () => {
        ${domHelpers}
        const findModelTrigger = () => byId("oa-model-picker-trigger") || byId("app-model-trigger");
        let trigger = await waitFor(findModelTrigger, 3500);
        if (!trigger) {
          const localBtn = await waitFor(() => byId("app-local-only-btn"), 2500);
          if (localBtn) localBtn.click();
          trigger = await waitFor(findModelTrigger, 6000);
        }
        if (!trigger) {
          return { entryFound: false, paneOpened: false };
        }
        if (trigger.getAttribute("data-testid") === "oa-model-picker-trigger") {
          window.dispatchEvent(
            new KeyboardEvent("keydown", { key: "'", metaKey: true, bubbles: true, cancelable: true })
          );
        } else {
          trigger.click();
        }
        const manageBtn = await waitFor(() => byId("model-picker-manage-btn"), 4000);
        if (manageBtn) manageBtn.click();
        const localAdvanced = await waitFor(() => byId("app-local-model-advanced"), 5000);
        await openFold(localAdvanced);
        const openBtn = await waitFor(() => byId("app-local-model-open-swarm-client"), 3000);
        if (!openBtn) {
          return { entryFound: false, paneOpened: false };
        }
        openBtn.click();
        const pane = await waitFor(() => byId("app-swarm-client-pane"), 5000);
        if (!pane) {
          return { entryFound: true, paneOpened: false };
        }
        await waitFor(() => transferRows().length > 0, 8000);
        const rows = transferRows();
        // The sparkline sits in the pane's Advanced fold.
        await openFold(byId("swarm-advanced"));
        const sparkline = await waitFor(() => byId("swarm-hud-sparkline"), 2000);
        // A row opens the inspector; its Details fold holds pieces, peers, trackers and files.
        const firstRow = rows[0] || null;
        const firstRowId = firstRow
          ? (firstRow.getAttribute("data-testid") || "").replace("swarm-row-", "")
          : null;
        if (firstRow) {
          (firstRow.querySelector(".oa-row-main") || firstRow).click();
        }
        const card = await waitFor(() => byId("swarm-inspector-card"), 4000);
        if (card) await openFold(byId("swarm-inspector-details"));
        const generalPane = await waitFor(() => byId("swarm-inspector-general"), 2500);
        const pieceMap = byId("swarm-inspector-piece-map");
        return {
          entryFound: true,
          paneOpened: true,
          sparklineRendered: Boolean(
            sparkline &&
              (sparkline.tagName.toLowerCase() === "svg" || sparkline.querySelector("svg"))
          ),
          transferRowCount: rows.length,
          firstRowId,
          inspectorOpened: Boolean(card),
          generalOk: Boolean(generalPane),
          pieceMapRendered: Boolean(pieceMap)
        };
      })()`,
      true
    )) as {
      readonly entryFound: boolean
      readonly paneOpened: boolean
      readonly sparklineRendered?: boolean
      readonly transferRowCount?: number
      readonly firstRowId?: string | null
      readonly inspectorOpened?: boolean
      readonly generalOk?: boolean
      readonly pieceMapRendered?: boolean
    }

    await maybeCaptureScreenshot(win, screenshotDir, "swarm-live-01-overview-general.png", screenshots)

    let peersOk = false
    let trackersOk = false
    let filesOk = false
    let pauseTransitioned = false
    let resumeTransitioned = false
    let uploadLimitUpdated = false
    let searchModalOpenedAndClosed = false
    let domSecretClean = true
    let bannedCryptoTermsPresent = false

    if (step1.paneOpened) {
      // Peers, trackers and files are sections of the one Details fold, not tabs.
      const sectionsRes = (await win.webContents.executeJavaScript(
        `(async () => {
          ${domHelpers}
          return {
            peers: Boolean(byId("swarm-inspector-peers")),
            trackers: Boolean(byId("swarm-inspector-trackers")),
            files: Boolean(
              byId("swarm-inspector-files") &&
                document.querySelectorAll('[data-testid="swarm-file-row"]').length > 0
            ),
            html: document.documentElement.innerHTML
          };
        })()`,
        true
      )) as {
        readonly peers: boolean
        readonly trackers: boolean
        readonly files: boolean
        readonly html: string
      }
      peersOk = sectionsRes.peers
      trackersOk = sectionsRes.trackers
      filesOk = sectionsRes.files
      domSecretClean = !hasUnredactedPrivateTracker(sectionsRes.html)
      await maybeCaptureScreenshot(win, screenshotDir, "swarm-live-02-inspector-details.png", screenshots)

      const controlsRes = (await win.webContents.executeJavaScript(
        `(async () => {
          ${domHelpers}
          // The inspector card's one action is Pause or Resume for the selected transfer.
          const cardAction = (label) => {
            const btn = document.querySelector(
              '[data-testid="swarm-inspector-card"] .oa-inspector-card-action'
            );
            return btn && (btn.textContent || "").trim() === label && !btn.disabled ? btn : null;
          };
          let pausedOk = false;
          let resumedOk = false;
          const initialPauseBtn = cardAction("Pause");
          const initialResumeBtn = cardAction("Resume");
          if (initialPauseBtn) {
            initialPauseBtn.click();
            const resumeBtn = await waitFor(() => cardAction("Resume"), 6000);
            pausedOk = Boolean(resumeBtn);
            if (resumeBtn) {
              resumeBtn.click();
              resumedOk = Boolean(await waitFor(() => cardAction("Pause"), 6000));
            }
          } else if (initialResumeBtn) {
            initialResumeBtn.click();
            const pauseBtn = await waitFor(() => cardAction("Pause"), 6000);
            resumedOk = Boolean(pauseBtn);
            if (pauseBtn) {
              pauseBtn.click();
              pausedOk = Boolean(await waitFor(() => cardAction("Resume"), 6000));
            }
          }

          let limitOk = false;
          await openFold(byId("swarm-advanced"));
          const upTrigger = byId("swarm-hud-upload-limit");
          if (upTrigger && upTrigger instanceof HTMLElement) {
            const prevLabel = (upTrigger.textContent || "").trim();
            const targetLabel = prevLabel.includes("10 MB/s") ? "50 MB/s" : "10 MB/s";
            upTrigger.click();
            const opt = await waitFor(() => {
              const items = Array.from(document.querySelectorAll(".oa-select-option"));
              return items.find((el) => (el.textContent || "").trim() === targetLabel) || null;
            }, 2500);
            if (opt && opt instanceof HTMLElement) {
              opt.click();
              const updated = await waitFor(
                () => (byId("swarm-hud-upload-limit")?.textContent || "").includes(targetLabel),
                4000
              );
              limitOk = Boolean(updated);
            }
          }

          // Find models is in the pane's ··· menu.
          let modalOk = false;
          if (await pickMenuItem("swarm-pane-more", "Find models")) {
            modalOk = Boolean(await waitFor(() => byId("swarm-modal-search"), 3000));
          }

          const paneText = byId("app-swarm-client-pane")?.textContent ?? "";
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
        "swarm-live-03-pirateface-modal.png",
        screenshots
      )

      if (controlsRes.modalOk) {
        const closed = Boolean(
          await win.webContents.executeJavaScript(
            `(async () => {
              ${domHelpers}
              const closeBtn = document.querySelector(
                '[data-testid="swarm-modal-search"] button[aria-label="Close"]'
              );
              if (closeBtn) closeBtn.click();
              await sleep(150);
              return byId("swarm-modal-search") === null;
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
      step1.entryFound &&
      step1.paneOpened &&
      Boolean(step1.sparklineRendered) &&
      (step1.transferRowCount ?? 0) > 0 &&
      Boolean(step1.inspectorOpened) &&
      Boolean(step1.generalOk) &&
      Boolean(step1.pieceMapRendered) &&
      peersOk &&
      trackersOk &&
      filesOk &&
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
        entryFound: step1.entryFound,
        paneOpened: step1.paneOpened,
        sparklineRendered: Boolean(step1.sparklineRendered),
        transferRowCount: step1.transferRowCount ?? 0,
        firstRowId: step1.firstRowId ?? null,
        inspectorOpened: Boolean(step1.inspectorOpened),
        generalOk: Boolean(step1.generalOk),
        pieceMapRendered: Boolean(step1.pieceMapRendered),
        peersOk,
        trackersOk,
        filesOk,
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
