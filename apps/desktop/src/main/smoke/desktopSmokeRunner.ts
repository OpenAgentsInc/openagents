// Firm reason: 6 (Electron main packaged smoke check runner and Psionic sidecar evaluator for OA_SMOKE_EXIT=1).
import { app, BrowserWindow } from "electron"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type {
  DesktopInitialState,
  LocalModelHardwareSnapshot
} from "../../shared/ipc.ts"
import type { DesktopRuntime } from "../desktopRuntime.ts"
import {
  psionicExeName,
  psionicQwen4ExeName,
  resolvePsionicBinary,
  resolveSwarmBinaryPath,
  type PsionicHardwareReport
} from "../psionic/index.ts"
import {
  ERGO_LOCAL_MODEL_OPTION_ID,
  FIREWORKS_MODEL_OPTION_ID,
  LOCAL_MODEL_OPTION_ID,
  QWEN4_LOCAL_MODEL_OPTION_ID
} from "../providers/byokDesktopHelpers.ts"
import { resolveQwen4LocalPaths } from "../psionic/qwen4-local.ts"
import { resolveDevRepoRoot } from "../workspace/workingDirSwitcher.ts"
import { runQwen4PackagedLiveE2E } from "./qwen4SmokeE2E.ts"
import { runSmokeBoundaryEffect, waitForEventOnceEffect } from "./smokeEffectHelpers.ts"
import { runQwen4SurgicalLoraPackagedE2E } from "./qwen4SurgicalLoraSmokeE2E.ts"
import { getDesktopSmokeEnv } from "./smokeEnv.ts"
import { runSwarmPackagedLiveE2E } from "./swarmSmokeE2E.ts"
import { runDictationPackagedLiveE2E } from "./dictationSmokeE2E.ts"

export function isQwen4SmokeTargetSupported(platform: NodeJS.Platform, arch: string): boolean {
  return (
    (platform === "darwin" && arch === "arm64") ||
    (platform === "win32" && arch === "x64") ||
    (platform === "linux" && (arch === "x64" || arch === "arm64"))
  )
}

export interface PsionicSmokeEvaluationInput {
  readonly isPackaged: boolean
  readonly platform: NodeJS.Platform
  readonly arch: string
  readonly resourcesPath: string | undefined
  readonly skipPsionic: boolean
  readonly localModelPresent: boolean
  readonly localModelInModels: boolean
  readonly qwen4LocalInModels?: boolean | undefined
  readonly qwen4SnapshotPresent?: boolean | undefined
  readonly localModelHardware: LocalModelHardwareSnapshot | null
  readonly hardwareReport: PsionicHardwareReport | null
  readonly resolvedBinaryPath: string | null
  readonly isNonEmptyFile?: ((filePath: string) => boolean) | undefined
}

export interface PsionicSmokeEvaluationResult {
  readonly ok: boolean
  readonly requiredSidecar: boolean
  readonly psionicSidecarPresent: boolean
  readonly psionicProbeOk: boolean
  readonly qwen4WiringOk: boolean
  readonly bundledBinaryPath: string | null
  readonly bundledKernelsPath: string | null
  readonly resolvedBinaryPath: string | null
}

function isNonEmptyFileSync(filePath: string): boolean {
  try {
    const st = fs.statSync(filePath)
    return st.isFile() && st.size > 0
  } catch {
    return false
  }
}

export function evaluatePackagedPsionicSmoke(
  input: PsionicSmokeEvaluationInput
): PsionicSmokeEvaluationResult {
  const checkFile = input.isNonEmptyFile ?? isNonEmptyFileSync
  const bundledPsionicDir =
    typeof input.resourcesPath === "string" && input.resourcesPath.length > 0
      ? path.join(input.resourcesPath, "psionic")
      : null

  const bundledBinaryCandidate = bundledPsionicDir
    ? path.join(bundledPsionicDir, psionicExeName(input.platform))
    : null
  const bundledQwen4BinaryCandidate = bundledPsionicDir
    ? path.join(bundledPsionicDir, psionicQwen4ExeName(input.platform))
    : null
  const bundledBinaryPresent =
    bundledBinaryCandidate !== null && checkFile(bundledBinaryCandidate)

  let bundledKernelsCandidate: string | null = null
  if (bundledPsionicDir) {
    if (input.platform === "darwin") {
      bundledKernelsCandidate = path.join(bundledPsionicDir, "inkling-kernels.metal")
    } else {
      const ptxb = path.join(bundledPsionicDir, "inkling-kernels-cuda.ptxb")
      const cu = path.join(bundledPsionicDir, "inkling-kernels-cuda.cu")
      bundledKernelsCandidate = checkFile(ptxb) ? ptxb : cu
    }
  }
  const bundledKernelsPresent =
    bundledKernelsCandidate !== null && checkFile(bundledKernelsCandidate)
  const psionicSidecarPresent = bundledBinaryPresent && bundledKernelsPresent

  const requiredSidecar =
    input.isPackaged &&
    input.platform === "darwin" &&
    input.arch === "arm64" &&
    !input.skipPsionic

  const hw = input.hardwareReport
  const snapHw = input.localModelHardware
  const baseProbeOk = Boolean(
    hw &&
      hw.ok === true &&
      hw.probeError === null &&
      hw.binaryPath !== null &&
      hw.deviceName.length > 0 &&
      snapHw &&
      snapHw.probed === true &&
      snapHw.binaryAvailable === true &&
      snapHw.probeError === null
  )

  const psionicProbeOk = requiredSidecar
    ? Boolean(
        baseProbeOk &&
          hw?.backend === "metal" &&
          snapHw?.backend === "metal" &&
          bundledBinaryCandidate !== null &&
          input.resolvedBinaryPath === bundledBinaryCandidate &&
          (hw?.binaryPath === bundledBinaryCandidate ||
            hw?.binaryPath === bundledQwen4BinaryCandidate)
      )
    : baseProbeOk

  const qwen4Expected = isQwen4SmokeTargetSupported(input.platform, input.arch)
  const qwen4WiringOk = qwen4Expected
    ? (input.qwen4LocalInModels === undefined || input.qwen4LocalInModels === true) &&
      (input.qwen4SnapshotPresent === undefined || input.qwen4SnapshotPresent === true)
    : true

  const ok =
    input.localModelPresent &&
    input.localModelInModels &&
    qwen4WiringOk &&
    (!requiredSidecar || (psionicSidecarPresent && psionicProbeOk))

  return {
    ok,
    requiredSidecar,
    psionicSidecarPresent,
    psionicProbeOk,
    qwen4WiringOk,
    bundledBinaryPath: bundledBinaryPresent ? bundledBinaryCandidate : null,
    bundledKernelsPath: bundledKernelsPresent ? bundledKernelsCandidate : null,
    resolvedBinaryPath: input.resolvedBinaryPath
  }
}

export async function runPackagedSmokeCheck(rt: DesktopRuntime, win: BrowserWindow): Promise<void> {
  try {
    if (win.webContents.isLoadingMainFrame()) {
      await runSmokeBoundaryEffect(waitForEventOnceEffect(win.webContents, "did-finish-load", 30_000))
    }

    const oc = await rt.engine.start()
    const clientReady = Boolean(oc)
    await rt.localModels.ensureProbed()
    rt.localModels.broadcastNow()
    const smokeEnv = getDesktopSmokeEnv()
    const ergoTargetPath = fs.existsSync(
      path.join(rt.activeCwd, "vendor", "psionic", "psionic", "lib", "ergo", "quant-recipe.coax")
    )
      ? "vendor/psionic/psionic/lib/ergo/quant-recipe.coax"
      : fs.existsSync(path.join(rt.activeCwd, "psionic", "lib", "ergo", "quant-recipe.coax"))
        ? "psionic/lib/ergo/quant-recipe.coax"
        : fs.existsSync(
              path.join(process.cwd(), "vendor", "psionic", "psionic", "lib", "ergo", "quant-recipe.coax")
            )
          ? path.join(process.cwd(), "vendor", "psionic", "psionic", "lib", "ergo", "quant-recipe.coax")
          : "psionic/lib/ergo/quant-recipe.coax"

    const domCheck = (await win.webContents.executeJavaScript(
      `(async () => {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          const appEl = document.getElementById("app");
          if (appEl && appEl.children.length > 0) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        const hostAttr = document.documentElement.getAttribute("data-desktop-host") || "";
        const osAttr = document.documentElement.getAttribute("data-desktop-os") || "";
        const hasBridge =
          typeof window.OpenAgentsDesktop?.agent?.postMessage === "function" &&
          typeof window.OpenAgentsDesktop?.ide?.invoke === "function" &&
          window.OpenAgentsDesktop?.bridgeVersion === 1 &&
          typeof window.OpenAgentsDesktop?.initialState?.os === "string";
        const initialState = window.electron?.initialState ? await window.electron.initialState : null;
        const ideState = window.electron?.invokeIde ? await window.electron.invokeIde("ideGetState") : null;
        const dirListing = window.electron?.invokeIde ? await window.electron.invokeIde("ideListDir", { relDir: "" }) : null;
        const appsRes = window.electron?.invokeIde ? await window.electron.invokeIde("ideDetectApps") : null;
        const permsRes = window.electron?.invokeIde ? await window.electron.invokeIde("ideSavedPermissions") : null;
        const mcpRes = window.electron?.invokeIde ? await window.electron.invokeIde("ideMcpStatus") : null;
        const wtRes = window.electron?.invokeIde ? await window.electron.invokeIde("ideGitWorktrees") : null;
        const voiceRes = window.electron?.invokeIde ? await window.electron.invokeIde("voiceGetConfig") : null;
        const fwRes = window.electron?.invokeIde ? await window.electron.invokeIde("fireworksGetStatus") : null;
        let fireworksE2E = null;
        if (${JSON.stringify(smokeEnv.fireworks)}) {
          const waitForSelector = async (selector, timeoutMs) => {
            const until = Date.now() + timeoutMs;
            while (Date.now() < until) {
              const el = document.querySelector(selector);
              if (el) return el;
              await new Promise((r) => setTimeout(r, 80));
            }
            return null;
          };
          let trigger = await waitForSelector('[data-testid="oa-model-picker-trigger"], [data-testid="app-model-trigger"]', 4000);
          if (!trigger) {
            const localBtn = await waitForSelector('[data-testid="app-local-only-btn"]', 4000);
            if (localBtn) localBtn.click();
            trigger = await waitForSelector('[data-testid="oa-model-picker-trigger"], [data-testid="app-model-trigger"]', 6000);
          }
          if (trigger) {
            if (trigger.getAttribute("data-testid") === "oa-model-picker-trigger") {
              window.dispatchEvent(new KeyboardEvent("keydown", { key: "'", metaKey: true, bubbles: true, cancelable: true }));
            } else {
              trigger.click();
            }
            const fwRow = await waitForSelector('[data-testid="model-picker-row-fireworks/deepseek-v4p1-flash-1017-ultrafast"]', 5000);
            if (fwRow) {
              const rowText = fwRow.textContent?.trim() || "";
              fwRow.click();
              await new Promise((r) => setTimeout(r, 250));
              const triggerTextAfter =
                document.querySelector('[data-testid="oa-model-picker-trigger"], [data-testid="app-model-trigger"]')?.textContent?.trim() || "";
              const textarea = await waitForSelector('[data-testid="app-input"]', 3000);
              let replyText = null;
              let footerText = null;
              if (textarea) {
                const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
                if (textarea instanceof window.HTMLTextAreaElement && setter) setter.call(textarea, "Reply with exactly: FIREWORKS_DESKTOP_OK");
                else textarea.value = "Reply with exactly: FIREWORKS_DESKTOP_OK";
                textarea.dispatchEvent(new Event("input", { bubbles: true }));
                await new Promise((r) => setTimeout(r, 150));
                const submitBtn = document.querySelector('[data-testid="app-submit"]');
                if (submitBtn && !submitBtn.disabled) submitBtn.click();
                else textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
                const until = Date.now() + 25000;
                while (Date.now() < until) {
                  const replies = Array.from(document.querySelectorAll('[data-testid="app-reply"]'));
                  const metrics = Array.from(document.querySelectorAll('[data-testid="app-msg-metrics"]'));
                  const errs = Array.from(document.querySelectorAll('[data-testid="app-error"]'));
                  const lastReply = replies[replies.length - 1]?.textContent?.trim() || "";
                  const lastMetrics = metrics[metrics.length - 1]?.textContent?.trim() || "";
                  const lastErrEl = errs[errs.length - 1];
                  // The visible line is cut to 10 words; the full error is in the title.
                  const lastErr = (lastErrEl?.getAttribute("title") || lastErrEl?.textContent || "").trim();
                  if (lastErr.length > 0) {
                    replyText = "ERROR: " + lastErr;
                    break;
                  }
                  if (lastReply.length > 0 && lastMetrics.length > 0) {
                    replyText = lastReply.slice(0, 240);
                    footerText = lastMetrics;
                    break;
                  }
                  await new Promise((r) => setTimeout(r, 150));
                }
              }
              fireworksE2E = {
                pickerFound: true,
                rowFound: true,
                rowText: rowText.slice(0, 140),
                triggerTextAfter,
                replyText,
                footerText
              };
            } else {
              fireworksE2E = { pickerFound: true, rowFound: false, rowText: null, triggerTextAfter: null, replyText: null, footerText: null };
            }
          } else {
            fireworksE2E = { pickerFound: false, rowFound: false, rowText: null, triggerTextAfter: null, replyText: null, footerText: null };
          }
        }
        let ergoLocalE2E = null;
        if (${JSON.stringify(smokeEnv.ergoLocal)}) {
          const waitForSelector = async (selector, timeoutMs) => {
            const until = Date.now() + timeoutMs;
            while (Date.now() < until) {
              const el = document.querySelector(selector);
              if (el) return el;
              await new Promise((r) => setTimeout(r, 100));
            }
            return null;
          };
          let trigger = await waitForSelector('[data-testid="oa-model-picker-trigger"], [data-testid="app-model-trigger"]', 4000);
          if (!trigger) {
            const localBtn = await waitForSelector('[data-testid="app-local-only-btn"]', 4000);
            if (localBtn) localBtn.click();
            trigger = await waitForSelector('[data-testid="oa-model-picker-trigger"], [data-testid="app-model-trigger"]', 6000);
          }
          if (trigger) {
            if (trigger.getAttribute("data-testid") === "oa-model-picker-trigger") {
              window.dispatchEvent(new KeyboardEvent("keydown", { key: "'", metaKey: true, bubbles: true, cancelable: true }));
            } else {
              trigger.click();
            }
            const ergoRow = await waitForSelector('[data-testid="model-picker-row-psionic/ergo-e32-maya-s"]', 5000);
            if (ergoRow) {
              const rowText = ergoRow.textContent?.trim() || "";
              ergoRow.click();
              await new Promise((r) => setTimeout(r, 250));
              const newChatBtn = document.querySelector('[data-testid="app-new-chat"]');
              if (newChatBtn && document.querySelectorAll('[data-testid="app-reply"]').length > 0) {
                newChatBtn.click();
                await new Promise((r) => setTimeout(r, 350));
              }
              const triggerTextAfter =
                document.querySelector('[data-testid="oa-model-picker-trigger"], [data-testid="app-model-trigger"]')?.textContent?.trim() || "";
              const sendAndWait = async (promptStr, prevCount, timeoutMs) => {
                const textarea = await waitForSelector('[data-testid="app-input"]', 3000);
                if (!textarea) return { reply: null, metrics: null, err: "missing app-input" };
                if (typeof textarea.focus === "function") textarea.focus();
                const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
                if (textarea instanceof window.HTMLTextAreaElement && setter) setter.call(textarea, promptStr);
                else textarea.value = promptStr;
                textarea.dispatchEvent(new Event("input", { bubbles: true }));
                await new Promise((r) => setTimeout(r, 200));
                const submitBtn = await waitForSelector('[data-testid="app-submit"]:not([disabled])', 3000);
                if (submitBtn) submitBtn.click();
                else textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
                const until = Date.now() + timeoutMs;
                while (Date.now() < until) {
                  const busy = Boolean(document.querySelector('[data-testid="app-stop"]'));
                  const replies = Array.from(document.querySelectorAll('[data-testid="app-reply"]'));
                  const metrics = Array.from(document.querySelectorAll('[data-testid="app-msg-metrics"]'));
                  const errs = Array.from(document.querySelectorAll('[data-testid="app-error"]'));
                  const lastErrEl = errs[errs.length - 1];
                  // The visible line is cut to 10 words; the full error is in the title.
                  const lastErr = (lastErrEl?.getAttribute("title") || lastErrEl?.textContent || "").trim();
                  if (lastErr.length > 0) return { reply: null, metrics: null, err: lastErr };
                  if (!busy && replies.length > prevCount && metrics.length > prevCount) {
                    const rtxt = replies[replies.length - 1]?.textContent?.trim() || "";
                    const mtxt = metrics[metrics.length - 1]?.textContent?.trim() || "";
                    if (rtxt.length > 0 && mtxt.length > 0) {
                      return { reply: rtxt.slice(0, 300), metrics: mtxt, err: null, count: replies.length };
                    }
                  }
                  await new Promise((r) => setTimeout(r, 200));
                }
                return { reply: null, metrics: null, err: "timeout" };
              };
              const baseCount = document.querySelectorAll('[data-testid="app-reply"]').length;
              const turn1 = await sendAndWait(
                ${JSON.stringify(
                  `Call read on ${ergoTargetPath} with offset=1 and limit=30, then reply in one short sentence with the value of ER_PHASE2_BOUND_KL.`
                )},
                baseCount,
                300000
              );
              let turn2 = null;
              if (turn1.reply && !turn1.err) {
                turn2 = await sendAndWait(
                  ${JSON.stringify(
                    "Now reply in one short sentence with the value of ER_PHASE2_BOUND_AGREEMENT from those same lines without calling any tool."
                  )},
                  turn1.count || 1,
                  150000
                );
              }
              ergoLocalE2E = {
                pickerFound: true,
                rowFound: true,
                rowText: rowText.slice(0, 140),
                triggerTextAfter,
                turn1,
                turn2
              };
            } else {
              ergoLocalE2E = { pickerFound: true, rowFound: false };
            }
          } else {
            ergoLocalE2E = { pickerFound: false, rowFound: false };
          }
        }
        const qwen4LocalE2E = null;
        let voiceE2E = null;
        if (${JSON.stringify(smokeEnv.voice)}) {
          const waitFor = async (selector, timeoutMs) => {
            const until = Date.now() + timeoutMs;
            while (Date.now() < until) {
              const el = document.querySelector(selector);
              if (el) return el;
              await new Promise((r) => setTimeout(r, 80));
            }
            return null;
          };
          // If signed out on login gate, click local_only button if present or wait for header voice button
          let voiceBtn = await waitFor('[data-testid="app-header-voice-btn"]', 4000);
          if (!voiceBtn) {
            const localBtn = document.querySelector('[data-testid="app-local-only-btn"]');
            if (localBtn) localBtn.click();
            voiceBtn = await waitFor('[data-testid="app-header-voice-btn"]', 4000);
          }
          if (voiceBtn) {
            // Voice sits in the header's one menu: open it, then pick the item.
            document.querySelector('[data-testid="app-header-menu"]')?.click();
            await new Promise((r) => setTimeout(r, 150));
            voiceBtn.click();
            const connected = await waitFor('[data-testid="app-voice-screen"][data-voice-status="connected"]', 15000);
            let replyText = null;
            let ttfaText = null;
            let codingFlow = null;
            if (connected) {
              // The transcript, the prompt and End live behind the More tile.
              const moreBtn = document.querySelector('[data-testid="app-voice-more-btn"]');
              if (moreBtn && !document.querySelector('[data-testid="app-voice-panel"]')) moreBtn.click();
              await waitFor('[data-testid="app-voice-panel"]', 3000);
              if (${JSON.stringify(smokeEnv.voiceCoding)}) {
                const prevSelectedModel =
                  typeof ideState?.prefs?.selectedModel === "string"
                    ? ideState.prefs.selectedModel
                    : null;
                if (
                  window.electron?.invokeIde &&
                  prevSelectedModel !== "google/gemini-4-neon"
                ) {
                  await window.electron.invokeIde("ideSetPrefs", {
                    selectedModel: "google/gemini-4-neon"
                  });
                }
                const input = await waitFor('[data-testid="app-voice-prompt-input"]', 3000);
                const sendBtn = await waitFor('[data-testid="app-voice-prompt-send"]', 3000);
                if (input && sendBtn) {
                  const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
                  proto?.set?.call(
                    input,
                    "Call start_coding_chat right now with openOnScreen=false and the exact prompt: Reply with the single word VOICE_E2E_OK and do not run any tools. Then call open_view to open that coding chat on screen."
                  );
                  input.dispatchEvent(new Event("input", { bubbles: true }));
                  await new Promise((r) => setTimeout(r, 120));
                  sendBtn.click();
                  const miniPill = await waitFor('[data-testid="app-voice-mini-pill"]', 25000);
                  let userMsgText = null;
                  let assistantMsgText = null;
                  let lastRawAssistantText = null;
                  let bareErrorText = null;
                  let msgCount = 0;
                  if (miniPill) {
                    const replyDeadline = Date.now() + 25000;
                    while (Date.now() < replyDeadline) {
                      const userEl = document.querySelector('[data-testid="app-user-msg"]');
                      const asstEls = Array.from(
                        document.querySelectorAll('.oa-app-msg[data-role="assistant"]')
                      );
                      msgCount = document.querySelectorAll('.oa-app-msg').length;
                      userMsgText = userEl?.textContent?.trim() || null;
                      const lastAsst = asstEls[asstEls.length - 1];
                      const asstText = lastAsst?.textContent?.trim() || "";
                      lastRawAssistantText = asstText || null;
                      const bareErrorEl = document.querySelector('[data-testid="app-error"]');
                      bareErrorText =
                        (bareErrorEl?.getAttribute("title") || bareErrorEl?.textContent || "").trim() || null;
                      if (asstText.includes("VOICE_E2E_OK")) {
                        assistantMsgText = asstText;
                        break;
                      }
                      if (bareErrorText) break;
                      await new Promise((r) => setTimeout(r, 200));
                    }
                  }
                  codingFlow = {
                    prevSelectedModel,
                    miniPillVisible: Boolean(miniPill),
                    msgCount,
                    userMsgText,
                    assistantMsgText,
                    lastRawAssistantText,
                    bareErrorText
                  };
                  document.querySelector('[data-testid="app-header-menu"]')?.click();
                  await new Promise((r) => setTimeout(r, 150));
                  const miniEnd = document.querySelector('[data-testid="app-voice-mini-end"]');
                  if (miniEnd) miniEnd.click();
                  if (
                    window.electron?.invokeIde &&
                    prevSelectedModel &&
                    prevSelectedModel !== "google/gemini-4-neon"
                  ) {
                    await window.electron.invokeIde("ideSetPrefs", {
                      selectedModel: prevSelectedModel
                    });
                  }
                }
              } else {
                const chip = await waitFor('[data-testid="app-voice-demo-chip-0"]', 3000);
                if (chip) {
                  chip.click();
                  const assistantTurn = await waitFor('[data-testid="app-voice-transcript"] [data-role="assistant"][data-final="true"]', 15000);
                  replyText = assistantTurn?.textContent?.trim() || null;
                  document.querySelector('[data-testid="app-voice-key-panel"] .oa-advanced-trigger')?.click();
                  await waitFor('[data-testid="app-voice-ttfa-badge"]', 1500);
                  ttfaText = document.querySelector('[data-testid="app-voice-ttfa-badge"]')?.textContent?.trim() || null;
                }
                const endBtn = document.querySelector('[data-testid="app-voice-disconnect-btn"]');
                if (endBtn) endBtn.click();
              }
            }
            const errText = document.querySelector('[data-testid="app-voice-error"]')?.textContent?.trim() || null;
            voiceE2E = {
              buttonFound: true,
              connected: Boolean(connected),
              replyText,
              ttfaText,
              codingFlow,
              errText
            };
          } else {
            voiceE2E = { buttonFound: false, connected: false, replyText: null, ttfaText: null, errText: "voice button not visible" };
          }
        }
        let isolationE2E = null;
        if (${JSON.stringify(smokeEnv.isolation)} && window.electron?.invokeIde) {
          localStorage.setItem("oa_smoke_parent_secret", "TOP_SECRET_RENDERER_TOKEN");
          const created = await window.electron.invokeIde("artifactCreateOrUpdate", {
            id: "sec-probe",
            title: "Security Probe",
            kind: "html",
            rawSource: \`<!DOCTYPE html><html><body><div id="art-ok">hello</div><script>
              (async () => {
                let parentDomBlocked = false;
                try { void window.parent.document.cookie; } catch (_) { parentDomBlocked = true; }
                let storageBlocked = false;
                try { void window.localStorage.getItem("oa_smoke_parent_secret"); } catch (_) { storageBlocked = true; }
                let networkBlocked = false;
                try { await fetch("https://example.com"); } catch (_) { networkBlocked = true; }
                window.parent.postMessage(JSON.stringify({
                  probe: "oa_artifact",
                  hasElectron: typeof window.electron !== "undefined",
                  hasOpenAgentsDesktop: typeof window.OpenAgentsDesktop !== "undefined",
                  parentDomBlocked,
                  storageBlocked,
                  networkBlocked
                }), "*");
              })();
            </script></body></html>\`
          });
          const artifactReport = await new Promise((resolve) => {
            const timer = setTimeout(() => resolve({ timeout: true }), 4000);
            const onMsg = (ev) => {
              if (typeof ev.data !== "string") return;
              try {
                const parsed = JSON.parse(ev.data);
                if (parsed && parsed.probe === "oa_artifact") {
                  clearTimeout(timer);
                  window.removeEventListener("message", onMsg);
                  resolve(parsed);
                }
              } catch (_) {}
            };
            window.addEventListener("message", onMsg);
            const f = document.createElement("iframe");
            f.setAttribute("sandbox", "allow-scripts");
            f.src = created.previewUrl;
            f.style.display = "none";
            document.body.appendChild(f);
          });

          const mcpPanel = await window.electron.invokeIde("mcpPanelRegister", {
            namespace: "github",
            panelId: "pr-card",
            title: "PR Card",
            htmlBody: \`<script>
              const droppedObj = window.oaMcpBridge.send({ bad: 1 });
              const droppedHuge = window.oaMcpBridge.send("x".repeat(300000));
              const sentValid = window.oaMcpBridge.send(JSON.stringify({
                jsonrpc: "2.0",
                id: 7,
                method: "mcp.probe",
                params: { hasProcess: typeof window.process !== "undefined", hasRequire: typeof window.require !== "undefined", hasElectron: typeof window.electron !== "undefined", droppedObj, droppedHuge }
              }));
            </script>\`
          });
          const mcpReport = await new Promise((resolve) => {
            const timer = setTimeout(() => resolve({ timeout: true }), 4000);
            let iframeEl = null;
            const onMsg = async (ev) => {
              if (iframeEl && ev.source !== iframeEl.contentWindow) return;
              const check = await window.electron.invokeIde("mcpPanelValidatePostMessage", {
                origin: ev.origin,
                verifiedFrameSource: true,
                payload: ev.data
              });
              if (check && check.ok) {
                clearTimeout(timer);
                window.removeEventListener("message", onMsg);
                resolve(check.verdict);
              }
            };
            window.addEventListener("message", onMsg);
            iframeEl = document.createElement("iframe");
            iframeEl.setAttribute("sandbox", "allow-scripts");
            iframeEl.src = mcpPanel.frameUrl;
            iframeEl.style.display = "none";
            document.body.appendChild(iframeEl);
          });
          localStorage.removeItem("oa_smoke_parent_secret");
          isolationE2E = { artifactReport, mcpReport };
        }
        let composerUxCheck = null;
        {
          const waitDom = async (pred, ms) => {
            const until = Date.now() + ms;
            while (Date.now() < until) {
              const v = pred();
              if (v) return v;
              await new Promise((r) => setTimeout(r, 60));
            }
            return null;
          };
          const pickModelTrigger = () =>
            document.querySelector('[data-testid="oa-model-picker-trigger"]') ||
            document.querySelector('[data-testid="app-model-trigger"]');
          let oaTrigger = await waitDom(pickModelTrigger, 2500);
          if (!oaTrigger) {
            const localBtn = document.querySelector('[data-testid="app-local-only-btn"]');
            if (localBtn) localBtn.click();
            oaTrigger = await waitDom(pickModelTrigger, 4000);
          }
          let hasQwen4PickerRow = false;
          let qwen4PickerRowText = null;
          if (oaTrigger && ${JSON.stringify(isQwen4SmokeTargetSupported(process.platform, process.arch))}) {
            if (oaTrigger.getAttribute("data-testid") === "oa-model-picker-trigger") {
              window.dispatchEvent(new KeyboardEvent("keydown", { key: "'", metaKey: true, bubbles: true, cancelable: true }));
            } else {
              oaTrigger.click();
            }
            const qRow = await waitDom(() => document.querySelector('[data-testid="model-picker-row-psionic/qwen4-35b-a3b"]'), 2500);
            if (qRow) {
              hasQwen4PickerRow = true;
              qwen4PickerRowText = qRow.textContent?.trim()?.slice(0, 160) || null;
            }
            const searchInput = document.querySelector('[data-testid="model-picker-search"]');
            if (searchInput) {
              searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
              await new Promise((r) => setTimeout(r, 80));
            }
          }
          composerUxCheck = {
            hasOaModelTrigger: Boolean(oaTrigger),
            hasDuplicateAppModelTrigger: Boolean(
              document.querySelector('[data-testid="oa-model-picker-trigger"]') &&
                document.querySelector('[data-testid="app-model-trigger"]')
            ),
            hasCwdTrigger: Boolean(document.querySelector('[data-testid="app-cwd-trigger"]')),
            hasIdleJobsStrip: Boolean(document.querySelector('[data-testid="app-jobs-strip"]')),
            hasIdleJobsHeaderPill: Boolean(document.querySelector('[data-testid="app-header-jobs-btn"]')),
            hasQwen4PickerRow,
            qwen4PickerRowText
          };
        }
        const appChildren = document.getElementById("app")?.children.length ?? 0;
        const models = Array.isArray(ideState?.models) ? ideState.models : [];
        const localModel = ideState?.localModel ?? null;
        return {
          url: window.location.href,
          hostAttr,
          osAttr,
          hasBridge,
          appChildren,
          initialState,
          ideOk: Boolean(ideState && models.length > 0),
          dirOk: Boolean(dirListing && dirListing.ok === true),
          appsCount: Array.isArray(appsRes?.apps) ? appsRes.apps.length : 0,
          permsOk: Boolean(permsRes && permsRes.ok === true),
          mcpOk: Boolean(mcpRes && mcpRes.ok === true),
          wtOk: Boolean(wtRes && wtRes.ok === true),
          voiceOk: Boolean(voiceRes && voiceRes.ok === true),
          voiceE2E,
          fireworksOk: Boolean(fwRes && fwRes.ok === true),
          fireworksReachable: Boolean(fwRes?.fireworksStatus?.reachable === true),
          fireworksModelInModels: models.some((m) => m && m.id === ${JSON.stringify(FIREWORKS_MODEL_OPTION_ID)}),
          fireworksE2E,
          ergoLocalInModels: models.some((m) => m && m.id === ${JSON.stringify(ERGO_LOCAL_MODEL_OPTION_ID)}),
          ergoLocalE2E,
          qwen4LocalInModels: models.some((m) => m && m.id === ${JSON.stringify(QWEN4_LOCAL_MODEL_OPTION_ID)}),
          qwen4SnapshotPresent: Boolean(
            localModel?.qwen4 &&
              Array.isArray(localModel?.variants) &&
              localModel.variants.some((v) => v && typeof v.id === "string" && v.id.startsWith("qwen4-"))
          ),
          qwen4LocalE2E,
          isolationE2E,
          composerUxCheck,
          modelCount: models.length,
          localModelPresent: Boolean(localModel && localModel.hardware && Array.isArray(localModel.variants)),
          localModelInModels: models.some((m) => m && m.id === ${JSON.stringify(LOCAL_MODEL_OPTION_ID)}),
          localModelActiveVariantId: typeof localModel?.activeVariantId === "string" ? localModel.activeVariantId : null,
          localModelHardware: localModel?.hardware ?? null
        };
      })()`
    )) as {
      readonly url: string
      readonly hostAttr: string
      readonly osAttr: string
      readonly hasBridge: boolean
      readonly appChildren: number
      readonly initialState: DesktopInitialState | null
      readonly ideOk: boolean
      readonly dirOk: boolean
      readonly appsCount: number
      readonly permsOk: boolean
      readonly mcpOk: boolean
      readonly wtOk: boolean
      readonly voiceOk: boolean
      readonly voiceE2E: Record<string, unknown> | null
      readonly fireworksOk: boolean
      readonly fireworksReachable: boolean
      readonly fireworksModelInModels: boolean
      readonly fireworksE2E: Record<string, unknown> | null
      readonly ergoLocalInModels: boolean
      readonly ergoLocalE2E: Record<string, unknown> | null
      readonly qwen4LocalInModels: boolean
      readonly qwen4SnapshotPresent: boolean
      readonly qwen4LocalE2E: Record<string, unknown> | null
      readonly isolationE2E: Record<string, unknown> | null
      readonly composerUxCheck: {
        readonly hasOaModelTrigger: boolean
        readonly hasDuplicateAppModelTrigger: boolean
        readonly hasCwdTrigger: boolean
        readonly hasIdleJobsStrip: boolean
        readonly hasIdleJobsHeaderPill: boolean
        readonly hasQwen4PickerRow: boolean
        readonly qwen4PickerRowText: string | null
      } | null
      readonly modelCount: number
      readonly localModelPresent: boolean
      readonly localModelInModels: boolean
      readonly localModelActiveVariantId: string | null
      readonly localModelHardware: LocalModelHardwareSnapshot | null
    }

    await rt.localModels.ensureProbed()
    const hwReport = rt.psionic.getLastHardwareReport()
    const resolvedBinaryPath = resolvePsionicBinary({
      resourcesPath: process.resourcesPath,
      isPackaged: app.isPackaged,
      repoRoot: resolveDevRepoRoot(),
      env: process.env
    })
    const qwen4ResolvedPaths = resolveQwen4LocalPaths({
      resourcesPath: process.resourcesPath,
      isPackaged: app.isPackaged,
      repoRoot: resolveDevRepoRoot(),
      env: process.env
    })

    const psionicSmoke = evaluatePackagedPsionicSmoke({
      isPackaged: app.isPackaged,
      platform: process.platform,
      arch: process.arch,
      resourcesPath: process.resourcesPath,
      skipPsionic: process.env["OA_SKIP_PSIONIC"] === "1",
      localModelPresent: domCheck.localModelPresent,
      localModelInModels: domCheck.localModelInModels,
      qwen4LocalInModels: domCheck.qwen4LocalInModels,
      qwen4SnapshotPresent: domCheck.qwen4SnapshotPresent,
      localModelHardware: domCheck.localModelHardware,
      hardwareReport: hwReport,
      resolvedBinaryPath
    })

    const ergoSmokeRequired = smokeEnv.ergoLocal
    const ergoTurn1 = (domCheck.ergoLocalE2E?.["turn1"] as Record<string, unknown> | undefined) ?? null
    const ergoTurn2 = (domCheck.ergoLocalE2E?.["turn2"] as Record<string, unknown> | undefined) ?? null
    const ergoTurn1Reply = typeof ergoTurn1?.["reply"] === "string" ? ergoTurn1["reply"] : ""
    const ergoTurn2Reply = typeof ergoTurn2?.["reply"] === "string" ? ergoTurn2["reply"] : ""
    const ergoSmokeOk =
      !ergoSmokeRequired ||
      Boolean(
        domCheck.ergoLocalInModels &&
          ergoTurn1Reply.length > 0 &&
          ergoTurn1Reply.includes("0.2") &&
          !ergoTurn1?.["err"] &&
          ergoTurn2Reply.length > 0 &&
          ergoTurn2Reply.includes("0.85") &&
          !ergoTurn2?.["err"]
      )

    interface HeliumCloudSmokeResult {
      readonly ok: boolean
      readonly isAuthenticated: boolean
      readonly authVerified: boolean
      readonly pickerFound: boolean
      readonly rowFound: boolean
      readonly rowText?: string | null
      readonly triggerTextAfter?: string | null
      readonly replyText?: string | null
      readonly footerText?: string | null
      readonly lastObservedReply?: string | null
      readonly err?: string | null
    }
    const heliumCloudRequired = smokeEnv.heliumCloud
    let heliumCloudE2E: HeliumCloudSmokeResult | null = null
    if (heliumCloudRequired) {
      const authWaitUntil = Date.now() + 15_000
      while (rt.authCheckInFlight && Date.now() < authWaitUntil) {
        await new Promise((r) => setTimeout(r, 100))
      }
      if (!rt.authVerified && rt.authManager.isAuthenticated) {
        await rt.authCoordinator.verifyAuthStateAsync()
      }
      const prevHeliumCwd = rt.activeCwd
      const heliumWs = fs.mkdtempSync(path.join(os.tmpdir(), "oa-helium-smoke-ws-"))
      rt.trustedCwds.add(heliumWs)
      rt.activeCwd = heliumWs
      rt.engine.setCwd(heliumWs)
      rt.windowBus.pushCwdStateToWeb()
      try {
        const uiRes = (await win.webContents.executeJavaScript(
          `(async () => {
            const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
            const waitFor = async (pred, timeoutMs) => {
              const until = Date.now() + timeoutMs;
              while (Date.now() < until) {
                const v = pred();
                if (v) return v;
                await sleep(100);
              }
              return null;
            };
            let trigger = await waitFor(
              () =>
                document.querySelector('[data-testid="oa-model-picker-trigger"]') ||
                document.querySelector('[data-testid="app-model-trigger"]'),
              6000
            );
            if (!trigger) {
              return { ok: false, pickerFound: false, rowFound: false, err: "missing model picker trigger" };
            }
            if (trigger.getAttribute("data-testid") === "oa-model-picker-trigger") {
              window.dispatchEvent(
                new KeyboardEvent("keydown", { key: "'", metaKey: true, bubbles: true, cancelable: true })
              );
            } else {
              trigger.click();
            }
            const heliumRow = await waitFor(
              () => document.querySelector('[data-testid="model-picker-row-google/gemini-helium"]'),
              5000
            );
            if (!heliumRow) {
              return { ok: false, pickerFound: true, rowFound: false, err: "missing google/gemini-helium row" };
            }
            const rowText = heliumRow.textContent?.trim() || null;
            heliumRow.click();
            await sleep(300);
            const triggerTextAfter =
              document
                .querySelector('[data-testid="oa-model-picker-trigger"], [data-testid="app-model-trigger"]')
                ?.textContent?.trim() || null;
            const prevReplies = document.querySelectorAll('[data-testid="app-reply"]').length;
            const prevErrors = document.querySelectorAll('[data-testid="app-error"]').length;
            const textarea = await waitFor(() => document.querySelector('[data-testid="app-input"]'), 4000);
            if (!textarea) {
              return { ok: false, pickerFound: true, rowFound: true, rowText, triggerTextAfter, err: "missing app-input" };
            }
            if (typeof textarea.focus === "function") textarea.focus();
            const promptStr = "Reply with exact token DESKTOP_100_HELIUM_OK and nothing else.";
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
            let replyText = null;
            let footerText = null;
            let lastObservedReply = null;
            let errText = null;
            const until = Date.now() + 40000;
            while (Date.now() < until) {
              const busy = Boolean(document.querySelector('[data-testid="app-stop"]'));
              const errs = Array.from(document.querySelectorAll('[data-testid="app-error"]'));
              if (errs.length > prevErrors) {
                const lastErrEl = errs[errs.length - 1];
                errText = (lastErrEl?.getAttribute("title") || lastErrEl?.textContent || "").trim();
                if (errText.length > 0) break;
              }
              const replies = Array.from(document.querySelectorAll('[data-testid="app-reply"]'));
              const metrics = Array.from(document.querySelectorAll('[data-testid="app-msg-metrics"]'));
              if (replies.length > prevReplies) {
                const lastReply = replies[replies.length - 1]?.textContent?.trim() || "";
                lastObservedReply = lastReply.slice(0, 240);
                const lastMetrics = metrics[metrics.length - 1]?.textContent?.trim() || "";
                if (!busy && lastReply.includes("DESKTOP_100_HELIUM_OK")) {
                  replyText = lastReply.slice(0, 240);
                  footerText = lastMetrics || null;
                  break;
                }
              }
              await sleep(150);
            }
            return {
              ok: Boolean(replyText && replyText.includes("DESKTOP_100_HELIUM_OK") && !errText),
              pickerFound: true,
              rowFound: true,
              rowText,
              triggerTextAfter,
              replyText,
              footerText,
              lastObservedReply,
              err: errText
            };
          })()`
        )) as Omit<HeliumCloudSmokeResult, "isAuthenticated" | "authVerified">
        heliumCloudE2E = {
          ...uiRes,
          isAuthenticated: rt.authManager.isAuthenticated,
          authVerified: rt.authVerified
        }
      } finally {
        rt.activeCwd = prevHeliumCwd
        rt.engine.setCwd(prevHeliumCwd)
        rt.windowBus.pushCwdStateToWeb()
        fs.rmSync(heliumWs, { recursive: true, force: true })
      }
    }
    const heliumCloudOk = !heliumCloudRequired || Boolean(heliumCloudE2E?.ok === true)

    const qwen4SmokeRequired = smokeEnv.qwen4Local
    const qwen4LiveE2E = qwen4SmokeRequired
      ? await runQwen4PackagedLiveE2E(rt, win, {
          isPackaged: app.isPackaged,
          repoRoot: resolveDevRepoRoot()
        })
      : null
    const qwen4SmokeOk =
      !qwen4SmokeRequired ||
      Boolean(domCheck.qwen4LocalInModels && qwen4LiveE2E?.ok === true)

    const swarmSmokeRequired = smokeEnv.swarmUi
    const swarmLiveE2E = swarmSmokeRequired
      ? await runSwarmPackagedLiveE2E(rt, win, {
          isPackaged: app.isPackaged,
          repoRoot: resolveDevRepoRoot()
        })
      : null
    const swarmSmokeOk = !swarmSmokeRequired || Boolean(swarmLiveE2E?.ok === true)

    const surgicalLoraSmokeRequired = smokeEnv.surgicalLora
    const surgicalLoraLiveE2E = surgicalLoraSmokeRequired
      ? await runQwen4SurgicalLoraPackagedE2E(rt, win, {
          isPackaged: app.isPackaged,
          repoRoot: resolveDevRepoRoot()
        })
      : null
    const surgicalLoraSmokeOk =
      !surgicalLoraSmokeRequired || Boolean(surgicalLoraLiveE2E?.ok === true)

    const isolationSmokeRequired = smokeEnv.isolation
    const artRep = (domCheck.isolationE2E?.["artifactReport"] as Record<string, unknown> | undefined) ?? null
    const mcpRep = (domCheck.isolationE2E?.["mcpReport"] as Record<string, unknown> | undefined) ?? null
    const mcpEnvelope = (mcpRep?.["envelope"] as Record<string, unknown> | undefined) ?? null
    const mcpParams = (mcpEnvelope?.["params"] as Record<string, unknown> | undefined) ?? null
    const isolationSmokeOk =
      !isolationSmokeRequired ||
      Boolean(
        artRep &&
          artRep["hasElectron"] === false &&
          artRep["hasOpenAgentsDesktop"] === false &&
          artRep["parentDomBlocked"] === true &&
          artRep["storageBlocked"] === true &&
          artRep["networkBlocked"] === true &&
          mcpRep &&
          mcpRep["ok"] === true &&
          mcpParams &&
          mcpParams["hasProcess"] === false &&
          mcpParams["hasRequire"] === false &&
          mcpParams["hasElectron"] === false &&
          mcpParams["droppedObj"] === false &&
          mcpParams["droppedHuge"] === false
      )

    const qwen4ExpectedOnHost = isQwen4SmokeTargetSupported(process.platform, process.arch)
    const composerUxOk = Boolean(
      domCheck.composerUxCheck &&
        domCheck.composerUxCheck.hasOaModelTrigger === true &&
        domCheck.composerUxCheck.hasDuplicateAppModelTrigger === false &&
        domCheck.composerUxCheck.hasCwdTrigger === true &&
        domCheck.composerUxCheck.hasIdleJobsStrip === false &&
        domCheck.composerUxCheck.hasIdleJobsHeaderPill === false &&
        (!qwen4ExpectedOnHost || domCheck.composerUxCheck.hasQwen4PickerRow === true)
    )
    const harnessDiag = rt.engine.getHarnessDiagnostics()

    const dictationLiveE2E = smokeEnv.dictation
      ? await runDictationPackagedLiveE2E(win, rt)
      : null
    const dictationSmokeOk = !smokeEnv.dictation || Boolean(dictationLiveE2E?.ok)

    const ok =
      domCheck.hostAttr === "electron" &&
      domCheck.hasBridge &&
      domCheck.appChildren > 0 &&
      domCheck.initialState !== null &&
      domCheck.ideOk &&
      domCheck.dirOk &&
      domCheck.permsOk &&
      domCheck.mcpOk &&
      domCheck.wtOk &&
      domCheck.voiceOk &&
      domCheck.fireworksOk &&
      domCheck.fireworksModelInModels &&
      psionicSmoke.ok &&
      ergoSmokeOk &&
      heliumCloudOk &&
      qwen4SmokeOk &&
      swarmSmokeOk &&
      dictationSmokeOk &&
      surgicalLoraSmokeOk &&
      isolationSmokeOk &&
      composerUxOk &&
      harnessDiag.shellSandboxWraps === 0 &&
      clientReady

    const smokeResultLine = `OA_SMOKE_RESULT ${JSON.stringify({
        ok,
        isPackaged: app.isPackaged,
        url: domCheck.url,
        hostAttr: domCheck.hostAttr,
        osAttr: domCheck.osAttr,
        hasBridge: domCheck.hasBridge,
        appChildren: domCheck.appChildren,
        os: domCheck.initialState?.os ?? null,
        channel: domCheck.initialState?.channel ?? null,
        version: domCheck.initialState?.version ?? null,
        appVersionLabel: domCheck.initialState?.appVersionLabel ?? null,
        ideOk: domCheck.ideOk,
        dirOk: domCheck.dirOk,
        appsCount: domCheck.appsCount,
        permsOk: domCheck.permsOk,
        mcpOk: domCheck.mcpOk,
        wtOk: domCheck.wtOk,
        voiceOk: domCheck.voiceOk,
        voiceE2E: domCheck.voiceE2E,
        fireworksOk: domCheck.fireworksOk,
        fireworksReachable: domCheck.fireworksReachable,
        fireworksModelInModels: domCheck.fireworksModelInModels,
        fireworksE2E: domCheck.fireworksE2E,
        ergoLocalInModels: domCheck.ergoLocalInModels,
        ergoLocalE2E: domCheck.ergoLocalE2E,
        heliumCloudE2E,
        qwen4LocalInModels: domCheck.qwen4LocalInModels,
        qwen4SnapshotPresent: domCheck.qwen4SnapshotPresent,
        qwen4SidecarBinaryPath: qwen4ResolvedPaths.binaryPath,
        qwen4Installed: qwen4ResolvedPaths.installed,
        qwen4LocalE2E: qwen4LiveE2E ?? domCheck.qwen4LocalE2E,
        swarmUiE2E: swarmLiveE2E,
        dictationE2E: dictationLiveE2E,
        surgicalLoraE2E: surgicalLoraLiveE2E,
        isolationE2E: domCheck.isolationE2E,
        composerUxCheck: domCheck.composerUxCheck,
        shellSandboxWraps: harnessDiag.shellSandboxWraps,
        modelCount: domCheck.modelCount,
        localModelPresent: domCheck.localModelPresent,
        localModelInModels: domCheck.localModelInModels,
        psionicSidecarPresent: psionicSmoke.psionicSidecarPresent,
        psionicProbeOk: psionicSmoke.psionicProbeOk,
        psionicBinaryPath: psionicSmoke.resolvedBinaryPath,
        psionicKernelsPath: psionicSmoke.bundledKernelsPath,
        swarmBinaryPath: resolveSwarmBinaryPath({
          resourcesPath: process.resourcesPath,
          isPackaged: app.isPackaged,
          repoRoot: resolveDevRepoRoot(),
          env: process.env
        }),
        swarmSeeding: rt.localModels.buildSnapshot().swarmSeeding ?? null,
        localModel: domCheck.localModelHardware
          ? {
              activeVariantId: domCheck.localModelActiveVariantId,
              hardware: {
                ok: Boolean(hwReport?.ok === true && hwReport.probeError === null),
                probed: domCheck.localModelHardware.probed,
                supported: domCheck.localModelHardware.supported,
                backend: domCheck.localModelHardware.backend,
                deviceName: domCheck.localModelHardware.deviceName,
                systemRamGB: domCheck.localModelHardware.systemRamGB,
                binaryAvailable: domCheck.localModelHardware.binaryAvailable,
                probeError: domCheck.localModelHardware.probeError
              }
            }
          : null,
        clientReady
      })}`
    rt.logger.info("smoke", smokeResultLine)
    process.stdout.write(`${smokeResultLine}\n`)
    await rt.localModels.dispose().catch((err) => { recordNonFatalError("desktop/smoke-runner", err, "dispose-local-models") })
    await rt.ergoLocal.dispose().catch((err) => { recordNonFatalError("desktop/smoke-runner", err, "dispose-ergo-local") })
    await rt.qwen4Local.dispose().catch((err) => { recordNonFatalError("desktop/smoke-runner", err, "dispose-qwen4-local") })
    await rt.dictation?.dispose().catch((err) => { recordNonFatalError("desktop/smoke-runner", err, "dispose-dictation") })
    await rt.sessionMcpHost.close().catch((err) => { recordNonFatalError("desktop/smoke-runner", err, "close-session-mcp") })
    await rt.engine.close()
    rt.store.close()
    app.exit(ok ? 0 : 1)
  } catch (err) {
    const errMsg = err instanceof Error ? err.stack ?? err.message : String(err)
    rt.logger.error("smoke", `OA_SMOKE_ERROR ${errMsg}`)
    process.stderr.write(`OA_SMOKE_ERROR ${errMsg}\n`)
    await rt.localModels.dispose().catch((disposeErr) => { recordNonFatalError("desktop/smoke-runner", disposeErr, "err-dispose-local-models") })
    await rt.ergoLocal.dispose().catch((disposeErr) => { recordNonFatalError("desktop/smoke-runner", disposeErr, "err-dispose-ergo-local") })
    await rt.qwen4Local.dispose().catch((disposeErr) => { recordNonFatalError("desktop/smoke-runner", disposeErr, "err-dispose-qwen4-local") })
    await rt.dictation?.dispose().catch((disposeErr) => { recordNonFatalError("desktop/smoke-runner", disposeErr, "err-dispose-dictation") })
    await rt.sessionMcpHost.close().catch((disposeErr) => { recordNonFatalError("desktop/smoke-runner", disposeErr, "err-close-session-mcp") })
    await rt.engine.close().catch((disposeErr) => { recordNonFatalError("desktop/smoke-runner", disposeErr, "err-close-engine") })
    rt.store.close()
    app.exit(1)
  }
}
