// Firm reason: 6 (Packaged Electron main + renderer live E2E verification runner for Psionic Qwen4-35B-A3B #14337 #14339)
import type { BrowserWindow } from "electron"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"
import type { PsionicTurnTelemetry } from "@openagentsinc/agent"
import type { DesktopRuntime } from "../desktopRuntime.ts"
import { resolveQwen4LocalPaths } from "../psionic/qwen4-local.ts"
import { getDesktopSmokeEnv } from "./smokeEnv.ts"

export interface Qwen4SmokeTurnSummary {
  readonly reply: string | null
  readonly metricsText: string | null
  readonly assistantFullText: string | null
  readonly err: string | null
  readonly telemetry: PsionicTurnTelemetry | null
}

export interface Qwen4PackagedLiveE2EResult {
  readonly ok: boolean
  readonly picker: {
    readonly pickerFound: boolean
    readonly rowFound: boolean
    readonly rowText: string | null
    readonly detailsText: string | null
    readonly triggerTextAfter: string | null
    readonly sidebarCreditsText: string | null
    readonly attachButtonEnabled: boolean
  }
  readonly settingsUi: {
    readonly sectionFound: boolean
    readonly costBadgeText: string | null
    readonly memorySplitText: string | null
    readonly mtpBadgeText: string | null
    readonly mmprojBadgeText: string | null
    readonly ctxRowText: string | null
    readonly bannedCryptoTermsPresent: boolean
  }
  readonly sidecarMutex: {
    readonly inklingTested: boolean
    readonly inklingBaseUrl: string | null
    readonly inklingAliveBeforeQwen4: boolean
    readonly inklingAliveAfterQwen4: boolean
    readonly qwen4BinaryPath: string | null
    readonly qwen4KernelsPath: string | null
    readonly qwen4ServerSnapshot: ReturnType<DesktopRuntime["qwen4Local"]["getServerSnapshot"]>
    readonly qwen4HealthRaw: Record<string, unknown> | null
  }
  readonly coldStreamTurn1: Qwen4SmokeTurnSummary & {
    readonly thinkingStreamed: boolean
    readonly mtpActive: boolean
    readonly avgAccept: number
    readonly decodeTokPerSec: number
  }
  readonly toolCallTurn2A: Qwen4SmokeTurnSummary & {
    readonly readToolExecuted: boolean
    readonly secretMatched: boolean
    readonly postToolCachedTokens: number
  }
  readonly prefixCacheTurn2B: Qwen4SmokeTurnSummary & {
    readonly secondFactMatched: boolean
    readonly cachedTokens: number
    readonly cacheHitRate: number
  }
  readonly visionTurn3: Qwen4SmokeTurnSummary & {
    readonly visionReady: boolean
    readonly attachmentPreviewRendered: boolean
    readonly attachmentError: string | null
    readonly identifiedRedAndBlue: boolean
  }
  readonly viz3d: {
    readonly headerBtnFound: boolean
    readonly paneOpened: boolean
    readonly canvasMounted: boolean
    readonly canvasWidth: number
    readonly canvasHeight: number
    readonly costBadgeText: string | null
    readonly headerReadoutAfterTurn1: string | null
    readonly hiddenOnNonQwen4: boolean
  }
  readonly screenshots: ReadonlyArray<string>
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0)
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, "ascii")
  const crcInput = Buffer.concat([typeBuf, data])
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(crcInput), 0)
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
}

/**
 * Generates a crisp 224x224 RGB PNG split vertically:
 * - Left half (x < 112): pure bright RED `rgb(255, 0, 0)`
 * - Right half (x >= 112): pure bright BLUE `rgb(0, 0, 255)`
 */
export function buildSplitRedBluePngBase64(width = 224, height = 224): string {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // color type 2 = truecolor RGB
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const rowBytes = 1 + width * 3
  const raw = Buffer.alloc(rowBytes * height)
  const midX = Math.floor(width / 2)
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * rowBytes
    raw[rowOff] = 0 // filter 0 (None)
    for (let x = 0; x < width; x += 1) {
      const px = rowOff + 1 + x * 3
      if (x < midX) {
        raw[px] = 255
        raw[px + 1] = 0
        raw[px + 2] = 0
      } else {
        raw[px] = 0
        raw[px + 1] = 0
        raw[px + 2] = 255
      }
    }
  }
  const idat = zlib.deflateSync(raw)
  const png = Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0))
  ])
  return png.toString("base64")
}

async function probeHttpHealthJson(
  rawUrl: string,
  timeoutMs = 2_500
): Promise<Record<string, unknown> | null> {
  try {
    const clean = rawUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "")
    const resp = await fetch(`${clean}/health`, {
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!resp.ok) return null
    const parsed = (await resp.json()) as unknown
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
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
    // Non-fatal in headless displayless CI environments.
  }
}

export async function runQwen4PackagedLiveE2E(
  rt: DesktopRuntime,
  win: BrowserWindow,
  opts: { readonly isPackaged: boolean; readonly repoRoot: string | null }
): Promise<Qwen4PackagedLiveE2EResult> {
  const screenshotDir = getDesktopSmokeEnv().qwen4ScreenshotDir
  const screenshots: Array<string> = []

  await rt.localModels.ensureProbed()
  rt.localModels.broadcastNow()

  const qwen4Paths = resolveQwen4LocalPaths({
    resourcesPath: process.resourcesPath,
    isPackaged: opts.isPackaged,
    repoRoot: opts.repoRoot,
    env: process.env
  })

  // 1. UI Check: ModelPicker + Settings -> Local Models + select Qwen4
  const uiPhase1 = (await win.webContents.executeJavaScript(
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
      // Sync latest localModel state into renderer via IPC and ensure interactive chat view
      let trigger = await waitFor(
        () =>
          document.querySelector('[data-testid="oa-model-picker-trigger"]') ||
          document.querySelector('[data-testid="app-model-trigger"]'),
        4000
      );
      if (!trigger) {
        const localBtn =
          (await waitFor(() => document.querySelector('[data-testid="app-local-only-btn"]'), 3000)) ||
          document.querySelector('[data-testid="app-login-local-only-btn"]');
        if (localBtn) localBtn.click();
        trigger = await waitFor(
          () =>
            document.querySelector('[data-testid="oa-model-picker-trigger"]') ||
            document.querySelector('[data-testid="app-model-trigger"]'),
          6000
        );
      }
      if (!trigger) {
        return { pickerFound: false, rowFound: false };
      }

      const openModelPicker = () => {
        const cur =
          document.querySelector('[data-testid="oa-model-picker-trigger"]') ||
          document.querySelector('[data-testid="app-model-trigger"]');
        if (!cur) return;
        if (cur.getAttribute("data-testid") === "oa-model-picker-trigger") {
          window.dispatchEvent(
            new KeyboardEvent("keydown", { key: "'", metaKey: true, bubbles: true, cancelable: true })
          );
        } else {
          cur.click();
        }
      };

      openModelPicker();
      const qwenRow = await waitFor(
        () => document.querySelector('[data-testid="model-picker-row-psionic/qwen4-35b-a3b"]'),
        5000
      );
      if (!qwenRow) {
        return { pickerFound: true, rowFound: false };
      }
      qwenRow.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      qwenRow.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      await sleep(120);
      const rowText = qwenRow.textContent?.trim() || null;
      const detailsText =
        document.querySelector('[data-testid="model-picker-details"]')?.textContent?.trim() || null;
      return {
        pickerFound: true,
        rowFound: true,
        rowText,
        detailsText
      };
    })()`
  )) as {
    readonly pickerFound: boolean
    readonly rowFound: boolean
    readonly rowText?: string | null
    readonly detailsText?: string | null
  }

  await maybeCaptureScreenshot(win, screenshotDir, "01-qwen4-model-picker.png", screenshots)

  const uiPhase2 = (await win.webContents.executeJavaScript(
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
      const manageBtn = await waitFor(
        () => document.querySelector('[data-testid="model-picker-manage-btn"]'),
        3000
      );
      if (manageBtn) manageBtn.click();
      const q4Section = await waitFor(
        () => document.querySelector('[data-testid="app-local-model-qwen4-section"]'),
        5000
      );
      if (q4Section && typeof q4Section.scrollIntoView === "function") {
        q4Section.scrollIntoView({ block: "center" });
        await sleep(150);
      }
      // Memory split, companions and context sit in the Local models Advanced fold.
      const advanced = document.querySelector('[data-testid="app-local-model-advanced"]');
      if (advanced && !advanced.querySelector(".oa-advanced-panel")) {
        advanced.querySelector(".oa-advanced-trigger")?.click();
        await waitFor(() => advanced.querySelector(".oa-advanced-panel"), 2000);
      }
      const costBadgeText =
        document.querySelector('[data-testid="app-local-model-qwen4-cost-badge"]')?.textContent?.trim() ||
        null;
      const memorySplitText =
        document.querySelector('[data-testid="app-local-model-qwen4-memory-split"]')?.textContent?.trim() ||
        null;
      const mtpBadgeText =
        document.querySelector('[data-testid="app-local-model-qwen4-mtp-badge"]')?.getAttribute("aria-label") ||
        null;
      const mmprojBadgeText =
        document.querySelector('[data-testid="app-local-model-qwen4-mmproj-badge"]')?.getAttribute("aria-label") ||
        null;
      const ctxRowText =
        document.querySelector('[data-testid="app-local-model-qwen4-ctx-row"]')?.textContent?.trim() ||
        null;
      const bodyText = document.body?.innerText || "";
      const bannedCryptoTermsPresent = /\\b(?:sats|Bitcoin|Lightning|Wallet)\\b/.test(bodyText);
      return {
        sectionFound: Boolean(q4Section),
        costBadgeText,
        memorySplitText,
        mtpBadgeText,
        mmprojBadgeText,
        ctxRowText,
        bannedCryptoTermsPresent
      };
    })()`
  )) as Qwen4PackagedLiveE2EResult["settingsUi"]

  await maybeCaptureScreenshot(win, screenshotDir, "02-qwen4-settings-local-models.png", screenshots)

  const uiPhase3 = (await win.webContents.executeJavaScript(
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
      // Back sits in the header's one menu: open it, then pick the item.
      document.querySelector('[data-testid="app-header-menu"]')?.click();
      await sleep(150);
      const backBtn = document.querySelector('[data-testid="app-settings-back"]');
      if (backBtn) backBtn.click();
      await sleep(200);
      const cur = await waitFor(
        () =>
          document.querySelector('[data-testid="oa-model-picker-trigger"]') ||
          document.querySelector('[data-testid="app-model-trigger"]'),
        4000
      );
      if (cur) {
        if (cur.getAttribute("data-testid") === "oa-model-picker-trigger") {
          window.dispatchEvent(
            new KeyboardEvent("keydown", { key: "'", metaKey: true, bubbles: true, cancelable: true })
          );
        } else {
          cur.click();
        }
      }
      const qwenRow = await waitFor(
        () => document.querySelector('[data-testid="model-picker-row-psionic/qwen4-35b-a3b"]'),
        4000
      );
      if (qwenRow) qwenRow.click();
      await sleep(250);
      const newChatBtn =
        document.querySelector('[data-testid="rail-new-chat-btn"]') ||
        document.querySelector('[data-testid="app-new-chat"]');
      if (newChatBtn && document.querySelectorAll('[data-testid="app-reply"]').length > 0) {
        newChatBtn.click();
        await sleep(300);
      }
      const triggerTextAfter =
        document
          .querySelector('[data-testid="oa-model-picker-trigger"], [data-testid="app-model-trigger"]')
          ?.textContent?.trim() || null;
      const sidebarCreditsText =
        document.querySelector('[data-testid="app-sidebar-credits-amount"]')?.textContent?.trim() ||
        null;
      const attachBtn =
        document.querySelector('[data-testid="oa-attach-image-btn"]') ||
        document.querySelector('[data-testid="app-attach-image-btn"]');
      const attachButtonEnabled = Boolean(
        attachBtn && attachBtn.getAttribute("data-disabled") !== "true"
      );
      const vizBtn = await waitFor(
        () => document.querySelector('[data-testid="app-header-qwen4-3d-btn"]'),
        3000
      );
      const headerBtnFound = Boolean(vizBtn);
      if (vizBtn && !document.querySelector('[data-testid="app-qwen4-viz-pane"]')) {
        document.querySelector('[data-testid="app-header-menu"]')?.click();
        await sleep(150);
        vizBtn.click();
        await sleep(450);
      }
      const vizPane = await waitFor(
        () => document.querySelector('[data-testid="app-qwen4-viz-pane"]'),
        3000
      );
      const vizCanvas = await waitFor(
        () => document.querySelector('[data-testid="app-qwen4-viz-canvas"]'),
        3000
      );
      const canvasRect = vizCanvas ? vizCanvas.getBoundingClientRect() : { width: 0, height: 0 };
      const costBadgeText =
        document.querySelector('[data-testid="app-qwen4-viz-cost-badge"]')?.textContent?.trim() ||
        null;
      return {
        triggerTextAfter,
        sidebarCreditsText,
        attachButtonEnabled,
        headerBtnFound,
        paneOpened: Boolean(vizPane),
        canvasMounted: Boolean(vizCanvas),
        canvasWidth: Math.round(canvasRect.width),
        canvasHeight: Math.round(canvasRect.height),
        costBadgeText
      };
    })()`
  )) as {
    readonly triggerTextAfter: string | null
    readonly sidebarCreditsText: string | null
    readonly attachButtonEnabled: boolean
    readonly headerBtnFound: boolean
    readonly paneOpened: boolean
    readonly canvasMounted: boolean
    readonly canvasWidth: number
    readonly canvasHeight: number
    readonly costBadgeText: string | null
  }

  // 2. Pre-start Inkling sidecar (if installed) to verify selecting/running Qwen4 stops Inkling first
  let inklingTested = false
  let inklingBaseUrl: string | null = null
  let inklingAliveBeforeQwen4 = false
  try {
    const snapBefore = rt.localModels.buildSnapshot()
    if (snapBefore.variants.some((v) => v.modelFamily !== "qwen4-35b-a3b" && v.installed)) {
      inklingBaseUrl = await rt.localModels.ensureServerBaseUrl()
      inklingAliveBeforeQwen4 = (await probeHttpHealthJson(inklingBaseUrl)) !== null
      inklingTested = inklingAliveBeforeQwen4
    }
  } catch {
    inklingTested = false
  }

  const prevCwd = rt.activeCwd
  const smokeWs = fs.mkdtempSync(path.join(os.tmpdir(), "oa-qwen4-smoke-ws-"))
  fs.writeFileSync(
    path.join(smokeWs, "qwen4-probe.txt"),
    "QWEN4_TOOL_SECRET=alpha-9472\nQWEN4_SECOND_FACT=zephyr-318\n",
    "utf8"
  )
  rt.trustedCwds.add(smokeWs)
  rt.activeCwd = smokeWs
  rt.engine.setCwd(smokeWs)
  rt.windowBus.pushCwdStateToWeb()

  const sendRendererPrompt = async (input: {
    readonly prompt: string
    readonly timeoutMs: number
    readonly pngAttachmentBase64?: string | undefined
    readonly startNewChat?: boolean | undefined
  }): Promise<{
    readonly reply: string | null
    readonly metricsText: string | null
    readonly assistantFullText: string | null
    readonly err: string | null
    readonly attachmentPreviewRendered: boolean
    readonly attachmentError: string | null
  }> => {
    return (await win.webContents.executeJavaScript(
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
        if (${JSON.stringify(input.startNewChat === true)}) {
          const newBtn =
            document.querySelector('[data-testid="rail-new-chat-btn"]') ||
            document.querySelector('[data-testid="app-new-chat"]');
          if (newBtn) {
            newBtn.click();
            await sleep(350);
          }
        }
        const prevCount = document.querySelectorAll('[data-testid="app-reply"]').length;
        let attachmentPreviewRendered = false;
        let attachmentError = null;
        const b64 = ${JSON.stringify(input.pngAttachmentBase64 ?? "")};
        if (b64.length > 0) {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
          const pngFile = new File([bytes], "split-red-blue.png", { type: "image/png" });
          const fileInput =
            document.querySelector('[data-testid="oa-attach-image-input"]') ||
            document.querySelector('[data-testid="app-attach-image-input"]');
          if (fileInput instanceof HTMLInputElement) {
            const dt = new DataTransfer();
            dt.items.add(pngFile);
            fileInput.files = dt.files;
            fileInput.dispatchEvent(new Event("change", { bubbles: true }));
          } else {
            const pasteEvt = new Event("paste", { bubbles: true, cancelable: true });
            Object.defineProperty(pasteEvt, "clipboardData", {
              value: {
                items: [{ kind: "file", type: "image/png", getAsFile: () => pngFile }],
                files: [pngFile]
              }
            });
            window.dispatchEvent(pasteEvt);
          }
          const thumb = await waitFor(
            () =>
              document.querySelector('[data-testid="oa-attachment-preview"]') ||
              document.querySelector('[data-testid="app-composer-thumb"]'),
            4000
          );
          attachmentPreviewRendered = Boolean(thumb);
          attachmentError =
            document.querySelector('[data-testid="app-attachment-error"]')?.textContent?.trim() ||
            null;
        }

        const textarea = await waitFor(() => document.querySelector('[data-testid="app-input"]'), 4000);
        if (!textarea) {
          return {
            reply: null,
            metricsText: null,
            assistantFullText: null,
            err: "missing app-input",
            attachmentPreviewRendered,
            attachmentError
          };
        }
        if (typeof textarea.focus === "function") textarea.focus();
        const promptStr = ${JSON.stringify(input.prompt)};
        if (textarea.getAttribute("data-oa-editor") === "prosemirror") {
          textarea.textContent = "";
          textarea.dispatchEvent(
            new InputEvent("beforeinput", {
              inputType: "insertText",
              data: promptStr,
              bubbles: true,
              cancelable: true
            })
          );
          if (!textarea.textContent || textarea.textContent.trim().length === 0) {
            textarea.textContent = promptStr;
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
          }
        } else {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
          if (textarea instanceof window.HTMLTextAreaElement && setter) setter.call(textarea, promptStr);
          else textarea.value = promptStr;
          textarea.dispatchEvent(new Event("input", { bubbles: true }));
        }
        await sleep(250);
        const submitBtn = await waitFor(
          () => document.querySelector('[data-testid="app-submit"]:not([disabled])'),
          4000
        );
        if (submitBtn) submitBtn.click();
        else {
          textarea.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true })
          );
        }

        const until = Date.now() + ${JSON.stringify(input.timeoutMs)};
        while (Date.now() < until) {
          const busy = Boolean(document.querySelector('[data-testid="app-stop"]'));
          const replies = Array.from(document.querySelectorAll('[data-testid="app-reply"]'));
          const metrics = Array.from(document.querySelectorAll('[data-testid="app-msg-metrics"]'));
          const asstMsgs = Array.from(document.querySelectorAll('[data-testid="app-assistant-msg"]'));
          const errs = Array.from(document.querySelectorAll('[data-testid="app-error"]'));
          const lastErr = errs[errs.length - 1]?.textContent?.trim() || "";
          if (lastErr.length > 0) {
            return {
              reply: null,
              metricsText: null,
              assistantFullText: null,
              err: lastErr,
              attachmentPreviewRendered,
              attachmentError
            };
          }
          if (!busy && replies.length > prevCount && metrics.length > prevCount) {
            const rtxt = replies[replies.length - 1]?.textContent?.trim() || "";
            const mtxt = metrics[metrics.length - 1]?.textContent?.trim() || "";
            const atxt = asstMsgs[asstMsgs.length - 1]?.textContent?.trim() || "";
            if (rtxt.length > 0 && mtxt.length > 0) {
              return {
                reply: rtxt.slice(0, 500),
                metricsText: mtxt,
                assistantFullText: atxt.slice(0, 800),
                err: null,
                attachmentPreviewRendered,
                attachmentError
              };
            }
          }
          await sleep(200);
        }
        return {
          reply: null,
          metricsText: null,
          assistantFullText: null,
          err: "timeout",
          attachmentPreviewRendered,
          attachmentError
        };
      })()`
    )) as {
      readonly reply: string | null
      readonly metricsText: string | null
      readonly assistantFullText: string | null
      readonly err: string | null
      readonly attachmentPreviewRendered: boolean
      readonly attachmentError: string | null
    }
  }

  try {
    // 3. Cold req#1 Streaming + <think> + MTP
    const r1 = await sendRendererPrompt({
      prompt:
        "Compute 17 * 23 step by step, then reply in one short sentence containing the exact number 391 and the marker QWEN4_COLD_STREAM_OK. Do not call any tools.",
      timeoutMs: 180_000
    })
    const telemetry1 = rt.engine.getLocalTelemetry()
    const headerReadoutAfterTurn1 = (await win.webContents.executeJavaScript(
      `document.querySelector('[data-testid="app-header-qwen4-3d-readout"]')?.textContent?.trim() || null`
    )) as string | null
    await maybeCaptureScreenshot(win, screenshotDir, "04-qwen4-live-3d-viz.png", screenshots)
    const inklingAliveAfterQwen4 =
      inklingBaseUrl !== null ? (await probeHttpHealthJson(inklingBaseUrl)) !== null : false
    const qwen4Srv = rt.qwen4Local.getServerSnapshot()
    const qwen4HealthRaw = qwen4Srv.baseUrl
      ? await probeHttpHealthJson(qwen4Srv.baseUrl, 15_000)
      : null

    // 4A. Multi-turn Agentic XML <tool_call>
    const toolsBeforeCount = rt.engine.getDiagnostics().recentTools.length
    const r2a = await sendRendererPrompt({
      prompt:
        "Use the read tool to read qwen4-probe.txt in the current workspace, then reply in one short sentence stating the exact value of QWEN4_TOOL_SECRET.",
      timeoutMs: 180_000
    })
    const telemetry2a = rt.engine.getLocalTelemetry()
    const newTools = rt.engine.getDiagnostics().recentTools.slice(toolsBeforeCount)
    const readToolExecuted = newTools.some(
      (t) => t.name.toLowerCase().includes("read") && t.ok === true
    )

    // 4B. Multi-turn Follow-up Hybrid Prefix Cache Hit
    const r2b = await sendRendererPrompt({
      prompt:
        "Without calling any tools, what was the exact value of QWEN4_SECOND_FACT from qwen4-probe.txt? Reply in one short sentence.",
      timeoutMs: 120_000
    })
    const telemetry2b = rt.engine.getLocalTelemetry()

    // 5. Multimodal Vision Attachment (--mmproj BF16 + 3D M-RoPE)
    const pngBase64 = buildSplitRedBluePngBase64(224, 224)
    const visionReady = rt.qwen4Local.isVisionReady()
    const r3 = await sendRendererPrompt({
      prompt:
        "Look carefully at the attached image. What color is the left half of the image and what color is the right half? Reply in one short sentence.",
      timeoutMs: 180_000,
      pngAttachmentBase64: pngBase64,
      startNewChat: true
    })
    const telemetry3 = rt.engine.getLocalTelemetry()
    await maybeCaptureScreenshot(win, screenshotDir, "03-qwen4-live-vision-chat.png", screenshots)

    // 6. Verify Qwen4-exclusive 3D HUD hides immediately when switching to a non-Qwen4 model, then restore Qwen4
    const hiddenOnNonQwen4 = (await win.webContents.executeJavaScript(
      `(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const trig =
          document.querySelector('[data-testid="oa-model-picker-trigger"]') ||
          document.querySelector('[data-testid="app-model-trigger"]');
        if (!trig) return true;
        trig.click();
        await sleep(250);
        const rows = Array.from(document.querySelectorAll('[data-testid^="model-picker-row-"]'));
        const nonQwen = rows.find((el) => {
          const tid = el.getAttribute("data-testid") || "";
          return tid.length > 0 && !tid.includes("qwen4");
        });
        if (!nonQwen) {
          document.body.click();
          return true;
        }
        nonQwen.click();
        await sleep(300);
        const btnGone = !document.querySelector('[data-testid="app-header-qwen4-3d-btn"]');
        const paneGone = !document.querySelector('[data-testid="app-qwen4-viz-pane"]');
        const trig2 =
          document.querySelector('[data-testid="oa-model-picker-trigger"]') ||
          document.querySelector('[data-testid="app-model-trigger"]');
        if (trig2) {
          trig2.click();
          await sleep(250);
          const qRow = document.querySelector('[data-testid="model-picker-row-psionic/qwen4-35b-a3b"]');
          if (qRow) qRow.click();
          await sleep(250);
        }
        return btnGone && paneGone;
      })()`
    )) as boolean

    const pickerRowText = uiPhase1.rowText ?? null
    const pickerOk = Boolean(
      uiPhase1.pickerFound &&
        uiPhase1.rowFound &&
        pickerRowText &&
        pickerRowText.includes("Q4_K_M") &&
        pickerRowText.includes("MTP") &&
        pickerRowText.includes("Vision") &&
        pickerRowText.includes("$0.00") &&
        uiPhase3.attachButtonEnabled
    )
    const settingsOk = Boolean(
      uiPhase2.sectionFound &&
        uiPhase2.costBadgeText?.includes("$0.00") &&
        uiPhase2.memorySplitText &&
        /GPU.*disk-mapped/i.test(uiPhase2.memorySplitText) &&
        uiPhase2.mtpBadgeText &&
        /Active|Installed/i.test(uiPhase2.mtpBadgeText) &&
        uiPhase2.mmprojBadgeText &&
        /Active|Installed/i.test(uiPhase2.mmprojBadgeText) &&
        !uiPhase2.bannedCryptoTermsPresent
    )
    const mutexOk = Boolean(
      (!inklingTested || (inklingAliveBeforeQwen4 && !inklingAliveAfterQwen4)) &&
        qwen4Srv.state === "ready" &&
        qwen4HealthRaw?.["status"] === "ok" &&
        (!opts.isPackaged ||
          (qwen4Paths.binaryPath !== null && qwen4Paths.binaryPath.startsWith(process.resourcesPath)))
    )

    const thinkingStreamed = Boolean(
      (telemetry1?.reasoningTokens ?? 0) > 0 ||
        (r1.assistantFullText &&
          r1.reply &&
          r1.assistantFullText.length > r1.reply.length)
    )
    const mtpActive = Boolean(telemetry1?.dsparkActive === true)
    const avgAccept = telemetry1?.avgAccept ?? 0
    const decodeTokPerSec = telemetry1?.decodeTokPerSec ?? 0
    const turn1Ok = Boolean(
      !r1.err &&
        r1.reply &&
        r1.reply.includes("391") &&
        thinkingStreamed &&
        mtpActive &&
        avgAccept > 1.0 &&
        decodeTokPerSec > 0
    )

    const secretMatched = Boolean(r2a.reply && r2a.reply.toLowerCase().includes("alpha-9472"))
    const postToolCachedTokens = telemetry2a?.cachedTokens ?? 0
    const secondFactMatched = Boolean(r2b.reply && r2b.reply.toLowerCase().includes("zephyr-318"))
    const turn2CachedTokens = Math.max(postToolCachedTokens, telemetry2b?.cachedTokens ?? 0)
    const turn2Ok = Boolean(
      !r2a.err &&
        readToolExecuted &&
        secretMatched &&
        !r2b.err &&
        secondFactMatched &&
        turn2CachedTokens > 0
    )

    const reply3Lower = (r3.reply ?? "").toLowerCase()
    const identifiedRedAndBlue = reply3Lower.includes("red") && reply3Lower.includes("blue")
    const turn3Ok = Boolean(
      visionReady &&
        r3.attachmentPreviewRendered &&
        !r3.attachmentError &&
        !r3.err &&
        identifiedRedAndBlue
    )

    const viz3dOk = Boolean(
      uiPhase3.headerBtnFound &&
        uiPhase3.paneOpened &&
        uiPhase3.canvasMounted &&
        uiPhase3.canvasWidth > 100 &&
        uiPhase3.canvasHeight > 100 &&
        uiPhase3.costBadgeText === "$0.00" &&
        hiddenOnNonQwen4
    )

    return {
      ok: pickerOk && settingsOk && mutexOk && turn1Ok && turn2Ok && turn3Ok && viz3dOk,
      picker: {
        pickerFound: uiPhase1.pickerFound,
        rowFound: uiPhase1.rowFound,
        rowText: pickerRowText,
        detailsText: uiPhase1.detailsText ?? null,
        triggerTextAfter: uiPhase3.triggerTextAfter,
        sidebarCreditsText: uiPhase3.sidebarCreditsText,
        attachButtonEnabled: uiPhase3.attachButtonEnabled
      },
      settingsUi: uiPhase2,
      sidecarMutex: {
        inklingTested,
        inklingBaseUrl,
        inklingAliveBeforeQwen4,
        inklingAliveAfterQwen4,
        qwen4BinaryPath: qwen4Paths.binaryPath,
        qwen4KernelsPath: qwen4Paths.kernelsPath,
        qwen4ServerSnapshot: qwen4Srv,
        qwen4HealthRaw
      },
      coldStreamTurn1: {
        reply: r1.reply,
        metricsText: r1.metricsText,
        assistantFullText: r1.assistantFullText,
        err: r1.err,
        telemetry: telemetry1,
        thinkingStreamed,
        mtpActive,
        avgAccept,
        decodeTokPerSec
      },
      toolCallTurn2A: {
        reply: r2a.reply,
        metricsText: r2a.metricsText,
        assistantFullText: r2a.assistantFullText,
        err: r2a.err,
        telemetry: telemetry2a,
        readToolExecuted,
        secretMatched,
        postToolCachedTokens
      },
      prefixCacheTurn2B: {
        reply: r2b.reply,
        metricsText: r2b.metricsText,
        assistantFullText: r2b.assistantFullText,
        err: r2b.err,
        telemetry: telemetry2b,
        secondFactMatched,
        cachedTokens: telemetry2b?.cachedTokens ?? postToolCachedTokens,
        cacheHitRate: telemetry2b?.cacheHitRate ?? telemetry2a?.cacheHitRate ?? 0
      },
      visionTurn3: {
        reply: r3.reply,
        metricsText: r3.metricsText,
        assistantFullText: r3.assistantFullText,
        err: r3.err,
        telemetry: telemetry3,
        visionReady,
        attachmentPreviewRendered: r3.attachmentPreviewRendered,
        attachmentError: r3.attachmentError,
        identifiedRedAndBlue
      },
      viz3d: {
        headerBtnFound: uiPhase3.headerBtnFound,
        paneOpened: uiPhase3.paneOpened,
        canvasMounted: uiPhase3.canvasMounted,
        canvasWidth: uiPhase3.canvasWidth,
        canvasHeight: uiPhase3.canvasHeight,
        costBadgeText: uiPhase3.costBadgeText,
        headerReadoutAfterTurn1,
        hiddenOnNonQwen4
      },
      screenshots
    }
  } finally {
    rt.activeCwd = prevCwd
    rt.engine.setCwd(prevCwd)
    rt.windowBus.pushCwdStateToWeb()
    fs.rmSync(smokeWs, { recursive: true, force: true })
  }
}
