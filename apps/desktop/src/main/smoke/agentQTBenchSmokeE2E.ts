// Firm reason: 6 (Packaged Electron live E2E smoke test & offscreen BrowserWindow MP4 video recorder for /tbench Terminal-Bench container practice).
import { execFile } from "node:child_process"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { Effect, Option } from "effect"
import { BrowserWindow } from "electron"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type { DesktopRuntime } from "../desktopRuntime.ts"
import { getDesktopSmokeEnv } from "./smokeEnv.ts"
import {
  pollUntilEffect,
  runSmokeBoundaryEffect,
  sleepSmokeEffect,
  startEffectSmokePoller
} from "./smokeEffectHelpers.ts"

const execFileAsync = promisify(execFile)

export interface RecordedVideoReceipt {
  readonly outputPath: string
  readonly frameCount: number
  readonly durationSec: number
  readonly bytes: number
  readonly keyframesDir: string
  readonly keyframes: ReadonlyArray<string>
}

export interface AgentQTBenchPackagedE2EResult {
  readonly ok: boolean
  readonly taskSlug: string
  readonly slashPopoverFoundTBench: boolean
  readonly runNameAutocompleteFoundTasks: boolean
  readonly autocompletedTaskCount: number
  readonly runNameTabCompletedTarget: boolean
  readonly selectedModelSwitchedToAgentQ: boolean
  readonly containerStagesRenderedInTranscript: {
    readonly resolveStage: boolean
    readonly runtimeStage: boolean
    readonly imageStage: boolean
    readonly bootStage: boolean
    readonly verifyStage: boolean
  }
  readonly agentQExecutedToolsInContainer: boolean
  readonly verifierReward: number | null
  readonly verifierPassed: boolean
  readonly statusCommandOk: boolean
  readonly stopCommandCleanedUpContainer: boolean
  readonly activeContainersAfterStop: number
  readonly video?: RecordedVideoReceipt | null | undefined
  readonly transcriptPreview: string
  readonly error?: string | undefined
}

const resolveFfmpegBinary = async (): Promise<string | null> => {
  for (const candidate of [
    "/opt/homebrew/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
    "/usr/bin/ffmpeg"
  ]) {
    try {
      const st = await fsp.stat(candidate)
      if (st.isFile()) {
        return candidate
      }
    } catch (err) {
      recordNonFatalError("desktop/tbench-smoke", err, `probe-ffmpeg:${candidate}`)
    }
  }
  return null
}

interface WindowVideoRecorder {
  readonly captureKeyframe: (label: string) => Promise<void>
  readonly finalize: () => Promise<RecordedVideoReceipt | null>
}

function startOffscreenWindowVideoRecorder(
  win: BrowserWindow,
  outputMp4Path: string
): WindowVideoRecorder {
  const resolvedOut = path.resolve(outputMp4Path)
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true })
  const keyframesDir = path.join(
    path.dirname(resolvedOut),
    `${path.basename(resolvedOut, path.extname(resolvedOut))}-keyframes`
  )
  fs.mkdirSync(keyframesDir, { recursive: true })

  const framesTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-tbench-video-frames-"))
  const frames: Array<{ readonly filePath: string; readonly atPerfMs: number }> = []
  const keyframes: Array<string> = []
  let frameSeq = 0
  let keyframeSeq = 0
  let stopped = false
  let inFlightCapture = false

  try {
    win.setContentSize(1440, 900)
    win.webContents.setBackgroundThrottling(false)
  } catch (err) {
    recordNonFatalError("desktop/tbench-smoke", err, "resize-window")
  }

  const grabFrameOnce = async (): Promise<void> => {
    if (stopped || inFlightCapture || win.isDestroyed()) return
    inFlightCapture = true
    try {
      const img = await win.webContents.capturePage()
      if (!img.isEmpty()) {
        const jpg = img.toJPEG(92)
        if (jpg.byteLength > 0) {
          frameSeq += 1
          const filePath = path.join(
            framesTmpDir,
            `frame-${String(frameSeq).padStart(6, "0")}.jpg`
          )
          await fsp.writeFile(filePath, jpg)
          frames.push({ filePath, atPerfMs: performance.now() })
        }
      }
    } catch (err) {
      recordNonFatalError("desktop/tbench-smoke", err, "grab-frame")
    } finally {
      inFlightCapture = false
    }
  }

  const framePoller = startEffectSmokePoller(
    Effect.promise(() => grabFrameOnce()),
    80
  )

  const captureKeyframe = async (label: string): Promise<void> => {
    if (win.isDestroyed()) return
    try {
      const img = await win.webContents.capturePage()
      if (!img.isEmpty()) {
        keyframeSeq += 1
        const safe = label.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "")
        const kfPath = path.join(
          keyframesDir,
          `${String(keyframeSeq).padStart(2, "0")}-${safe}.png`
        )
        await fsp.writeFile(kfPath, img.toPNG())
        keyframes.push(kfPath)
      }
    } catch (err) {
      recordNonFatalError("desktop/tbench-smoke", err, "capture-keyframe")
    }
  }

  const finalize = async (): Promise<RecordedVideoReceipt | null> => {
    stopped = true
    await framePoller.stop()
    await runSmokeBoundaryEffect(
      pollUntilEffect(
        Effect.sync(() => (inFlightCapture ? Option.none<boolean>() : Option.some(true))),
        { intervalMs: 25, timeoutMs: 5_000 }
      )
    )
    // Capture one final crisp resting frame
    if (!win.isDestroyed()) {
      try {
        const lastImg = await win.webContents.capturePage()
        if (!lastImg.isEmpty()) {
          frameSeq += 1
          const filePath = path.join(
            framesTmpDir,
            `frame-${String(frameSeq).padStart(6, "0")}.jpg`
          )
          await fsp.writeFile(filePath, lastImg.toJPEG(94))
          frames.push({ filePath, atPerfMs: performance.now() })
        }
      } catch (err) {
        recordNonFatalError("desktop/tbench-smoke", err, "capture-final-frame")
      }
    }

    const ffmpegBin = await resolveFfmpegBinary()
    if (!ffmpegBin || frames.length < 2) {
      await fsp.rm(framesTmpDir, { recursive: true, force: true })
      return null
    }

    try {
      const concatLines: Array<string> = ["ffconcat version 1.0"]
      let totalDurationSec = 0
      for (let i = 0; i < frames.length; i += 1) {
        const cur = frames[i]!
        const next = frames[i + 1]
        const rawDeltaSec = next ? (next.atPerfMs - cur.atPerfMs) / 1000 : 1.5
        const durSec = Math.max(0.04, Math.min(2.5, rawDeltaSec))
        totalDurationSec += durSec
        const escaped = cur.filePath.replace(/'/g, "'\\''")
        concatLines.push(`file '${escaped}'`)
        concatLines.push(`duration ${durSec.toFixed(4)}`)
      }
      // ffconcat requires repeating the final file directive after the last duration
      const finalEscaped = frames[frames.length - 1]!.filePath.replace(/'/g, "'\\''")
      concatLines.push(`file '${finalEscaped}'`)

      const concatPath = path.join(framesTmpDir, "frames.ffconcat")
      await fsp.writeFile(concatPath, `${concatLines.join("\n")}\n`, "utf8")

      await execFileAsync(
        ffmpegBin,
        [
          "-y",
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          concatPath,
          "-vf",
          "fps=15,scale=1920:-2:flags=lanczos:in_range=full:out_range=tv,format=yuv420p",
          "-color_range",
          "tv",
          "-c:v",
          "libx264",
          "-preset",
          "fast",
          "-crf",
          "18",
          "-pix_fmt",
          "yuv420p",
          "-movflags",
          "+faststart",
          resolvedOut
        ],
        { timeout: 120_000 }
      )

      const stat = await fsp.stat(resolvedOut)
      return {
        outputPath: resolvedOut,
        frameCount: frames.length,
        durationSec: Math.round(totalDurationSec * 100) / 100,
        bytes: stat.size,
        keyframesDir,
        keyframes
      }
    } finally {
      await fsp.rm(framesTmpDir, { recursive: true, force: true }).catch((err) => {
        recordNonFatalError("desktop/tbench-smoke", err, "rm-frames-tmp")
      })
    }
  }

  return { captureKeyframe, finalize }
}

export async function runAgentQTBenchPackagedE2E(
  rt: DesktopRuntime,
  win: BrowserWindow
): Promise<AgentQTBenchPackagedE2EResult> {
  const smokeEnv = getDesktopSmokeEnv()
  const videoPath = smokeEnv.tbenchVideoPath
  const taskSlug = smokeEnv.tbenchTask || "db-wal-recovery"
  const isVideoMode = Boolean(videoPath)
  const recorder = videoPath ? startOffscreenWindowVideoRecorder(win, videoPath) : null

  try {
    // Allow 450ms after resize for crisp initial layout before typing
    if (recorder) {
      await runSmokeBoundaryEffect(sleepSmokeEffect(450))
      await recorder.captureKeyframe("initial-shell")
    }

    // 1. Unlock Local Mode if signed out, type `/tbench` naturally to showcase the `/` slash popover,
    //    then type the task name and submit `/tbench <taskSlug>`!
    const slashStep = (await win.webContents.executeJavaScript(
      `(async () => {
        const isVideo = ${JSON.stringify(isVideoMode)};
        const taskName = ${JSON.stringify(taskSlug)};
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const waitFor = async (pred, timeoutMs) => {
          const until = Date.now() + timeoutMs;
          while (Date.now() < until) {
            const v = pred();
            if (v) return v;
            await sleep(80);
          }
          return null;
        };

        const setFullText = (el, text) => {
          if (typeof el.focus === "function") el.focus();
          if (el.getAttribute("data-oa-editor") === "prosemirror") {
            el.textContent = "";
            el.dispatchEvent(
              new InputEvent("beforeinput", {
                inputType: "insertText",
                data: text,
                bubbles: true,
                cancelable: true
              })
            );
            if (!el.textContent || el.textContent.trim() !== text.trim()) {
              el.textContent = text;
              el.dispatchEvent(new Event("input", { bubbles: true }));
            }
          } else {
            const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
            if (el instanceof window.HTMLTextAreaElement && setter) setter.call(el, text);
            else el.value = text;
            el.dispatchEvent(new Event("input", { bubbles: true }));
          }
        };

        const typeHumanText = async (el, targetText, startFrom, delayMs) => {
          if (!isVideo) {
            setFullText(el, targetText);
            return;
          }
          if (typeof el.focus === "function") el.focus();
          if (startFrom.length === 0) {
            setFullText(el, "");
            await sleep(80);
          }
          for (let i = startFrom.length; i < targetText.length; i += 1) {
            const ch = targetText[i];
            const nextStr = targetText.slice(0, i + 1);
            if (el.getAttribute("data-oa-editor") === "prosemirror") {
              el.dispatchEvent(
                new InputEvent("beforeinput", {
                  inputType: "insertText",
                  data: ch,
                  bubbles: true,
                  cancelable: true
                })
              );
              if (!el.textContent || !el.textContent.startsWith(nextStr)) {
                el.textContent = nextStr;
                el.dispatchEvent(new Event("input", { bubbles: true }));
              }
            } else {
              const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
              if (el instanceof window.HTMLTextAreaElement && setter) setter.call(el, nextStr);
              else el.value = nextStr;
              if (typeof el.setSelectionRange === "function") {
                try { el.setSelectionRange(nextStr.length, nextStr.length); } catch {}
              }
              el.dispatchEvent(new Event("input", { bubbles: true }));
            }
            await sleep(delayMs);
          }
        };

        let input = await waitFor(() => document.querySelector('[data-testid="app-input"]'), 3500);
        if (!input) {
          if (isVideo) await sleep(500);
          const localBtn = document.querySelector('[data-testid="app-local-only-btn"]');
          if (localBtn) localBtn.click();
          input = await waitFor(() => document.querySelector('[data-testid="app-input"]'), 5000);
        }
        if (!input) {
          return { ok: false, err: "missing composer input after login check" };
        }
        if (isVideo) await sleep(800);

        await typeHumanText(input, "/tbench", "", 105);
        await sleep(isVideo ? 900 : 250);
        const popoverEl = document.querySelector('[data-testid="composer-mention-popover"]');
        const slashPopoverFoundTBench =
          Boolean(popoverEl) && (popoverEl.textContent || "").includes("/tbench");

        return { ok: true, slashPopoverFoundTBench };
      })()`,
      true
    )) as Record<string, unknown>

    if (recorder) {
      await recorder.captureKeyframe("tbench-slash-popover")
    }

    if (slashStep["ok"] !== true) {
      const videoReceipt = recorder ? await recorder.finalize() : null
      return {
        ok: false,
        taskSlug,
        slashPopoverFoundTBench: false,
        runNameAutocompleteFoundTasks: false,
        autocompletedTaskCount: 0,
        runNameTabCompletedTarget: false,
        selectedModelSwitchedToAgentQ: false,
        containerStagesRenderedInTranscript: {
          resolveStage: false,
          runtimeStage: false,
          imageStage: false,
          bootStage: false,
          verifyStage: false
        },
        agentQExecutedToolsInContainer: false,
        verifierReward: null,
        verifierPassed: false,
        statusCommandOk: false,
        stopCommandCleanedUpContainer: false,
        activeContainersAfterStop: 0,
        video: videoReceipt,
        transcriptPreview: "",
        error: String(slashStep["err"] ?? "slash_step_failed")
      }
    }

    // 1b. Press Tab on `/tbench` -> transitions immediately to `tbench-arg` run-name autocomplete list,
    //     filter with partial prefix, and press Tab again to autocomplete `/tbench <taskSlug>`!
    const partialSlug =
      taskSlug.length > 3 ? taskSlug.slice(0, Math.max(3, taskSlug.length - 2)) : taskSlug
    const autocompleteStep = (await win.webContents.executeJavaScript(
      `(async () => {
        const isVideo = ${JSON.stringify(isVideoMode)};
        const targetSlug = ${JSON.stringify(taskSlug)};
        const partial = ${JSON.stringify(partialSlug)};
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const waitFor = async (pred, timeoutMs) => {
          const until = Date.now() + timeoutMs;
          while (Date.now() < until) {
            const v = pred();
            if (v) return v;
            await sleep(60);
          }
          return null;
        };

        const input = document.querySelector('[data-testid="app-input"]');
        if (!input) return { ok: false, err: "missing app-input before Tab" };
        if (typeof input.focus === "function") input.focus();

        // Press Tab to pick /tbench -> inserts "/tbench " and opens tbench-arg run-name popover
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", code: "Tab", bubbles: true, cancelable: true })
        );

        const argPopover = await waitFor(
          () => document.querySelector('[data-testid="composer-mention-popover"][data-trigger-kind="tbench-arg"]'),
          3500
        );
        if (isVideo) await sleep(900);

        const taskOptions = Array.from(
          document.querySelectorAll('[data-testid="composer-mention-option"][data-mention-kind="tbench-task"]')
        );
        const autocompletedTaskCount = taskOptions.length;
        const runNameAutocompleteFoundTasks = Boolean(argPopover) && autocompletedTaskCount > 0;

        return {
          ok: true,
          runNameAutocompleteFoundTasks,
          autocompletedTaskCount
        };
      })()`,
      true
    )) as Record<string, unknown>

    if (recorder) {
      await recorder.captureKeyframe("tbench-runs-catalog-popover")
    }

    // Type partial prefix after `/tbench ` to filter the run-name autocomplete list!
    await win.webContents.executeJavaScript(
      `(async () => {
        const isVideo = ${JSON.stringify(isVideoMode)};
        const targetSlug = ${JSON.stringify(taskSlug)};
        const partial = ${JSON.stringify(partialSlug)};
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const waitFor = async (pred, timeoutMs) => {
          const until = Date.now() + timeoutMs;
          while (Date.now() < until) {
            const v = pred();
            if (v) return v;
            await sleep(60);
          }
          return null;
        };
        const input = document.querySelector('[data-testid="app-input"]');
        if (!input) return;
        if (typeof input.focus === "function") input.focus();

        for (let i = 0; i < partial.length; i += 1) {
          const ch = partial[i];
          const expectedPrefix = "/tbench " + partial.slice(0, i + 1);
          if (input.getAttribute("data-oa-editor") === "prosemirror") {
            input.dispatchEvent(
              new InputEvent("beforeinput", {
                inputType: "insertText",
                data: ch,
                bubbles: true,
                cancelable: true
              })
            );
            if (!input.textContent || !input.textContent.startsWith(expectedPrefix)) {
              input.textContent = expectedPrefix;
              input.dispatchEvent(new Event("input", { bubbles: true }));
            }
          } else {
            input.value = expectedPrefix;
            input.dispatchEvent(new Event("input", { bubbles: true }));
          }
          await sleep(isVideo ? 95 : 25);
        }

        await waitFor(() => {
          const hi = document.querySelector('[data-testid="composer-mention-option"][data-highlighted="true"] .oa-mention-row-label');
          return hi && hi.textContent && hi.textContent.trim() === targetSlug ? hi : null;
        }, 2500);
        if (isVideo) await sleep(800);
      })()`,
      true
    )

    if (recorder) {
      await recorder.captureKeyframe("tbench-runs-filtered-popover")
    }

    // Press Tab to accept the highlighted run name (`fix-git`) -> `/tbench fix-git`!
    const tabCompleteStep = (await win.webContents.executeJavaScript(
      `(async () => {
        const isVideo = ${JSON.stringify(isVideoMode)};
        const expectedFull = ${JSON.stringify(`/tbench ${taskSlug}`)};
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const input = document.querySelector('[data-testid="app-input"]');
        if (!input) return { ok: false, completed: false };
        if (typeof input.focus === "function") input.focus();
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", code: "Tab", bubbles: true, cancelable: true })
        );
        await sleep(isVideo ? 650 : 180);
        const rawVal =
          input.getAttribute("data-oa-editor") === "prosemirror" ? input.textContent : input.value;
        const currentText = (rawVal || "").trim();
        const popoverStillOpen = Boolean(document.querySelector('[data-testid="composer-mention-popover"]'));
        return {
          ok: true,
          completed: currentText === expectedFull && !popoverStillOpen,
          currentText
        };
      })()`,
      true
    )) as Record<string, unknown>

    // 2. Submit `/tbench <taskSlug>`, stream container boot + Agent Q practice + verifier,
    //    inspect expanded commands, and run `/tbench status` & `/tbench stop`!
    let capturedMidRunKeyframe = false
    const midRunSampler = recorder
      ? startEffectSmokePoller(
          Effect.promise(async () => {
            if (!capturedMidRunKeyframe && rt.agentQControl.tbench.listActiveSessions().length > 0) {
              capturedMidRunKeyframe = true
              await recorder.captureKeyframe("agent-q-practicing-in-container")
            }
          }),
          1200
        )
      : null

    const runOutcome = (await win.webContents.executeJavaScript(
      `(async () => {
        const isVideo = ${JSON.stringify(isVideoMode)};
        const fullCmd = ${JSON.stringify(`/tbench ${taskSlug}`)};
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const waitFor = async (pred, timeoutMs) => {
          const until = Date.now() + timeoutMs;
          while (Date.now() < until) {
            const v = pred();
            if (v) return v;
            await sleep(80);
          }
          return null;
        };

        const scrollThreadBottom = () => {
          const candidates = Array.from(document.querySelectorAll('[data-testid="app-thread"], main, [class*="thread"], [class*="messages"], [class*="scroll"]'));
          for (const el of candidates) {
            if (el && el.scrollHeight > el.clientHeight + 20) {
              el.scrollTop = el.scrollHeight;
            }
          }
        };

        const setFullText = (el, text) => {
          if (typeof el.focus === "function") el.focus();
          if (el.getAttribute("data-oa-editor") === "prosemirror") {
            el.textContent = "";
            el.dispatchEvent(
              new InputEvent("beforeinput", {
                inputType: "insertText",
                data: text,
                bubbles: true,
                cancelable: true
              })
            );
            if (!el.textContent || el.textContent.trim() !== text.trim()) {
              el.textContent = text;
              el.dispatchEvent(new Event("input", { bubbles: true }));
            }
          } else {
            const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
            if (el instanceof window.HTMLTextAreaElement && setter) setter.call(el, text);
            else el.value = text;
            el.dispatchEvent(new Event("input", { bubbles: true }));
          }
        };

        const typeAndSubmit = async (cmdText, preExistingPrefix, timeoutMs, charDelayMs) => {
          const prevReplies = document.querySelectorAll('[data-testid="app-reply"]').length;
          const prevErrors = document.querySelectorAll('[data-testid="app-error"]').length;
          const input = await waitFor(() => document.querySelector('[data-testid="app-input"]'), 5000);
          if (!input) return { ok: false, err: "missing app-input" };
          if (typeof input.focus === "function") input.focus();

          if (isVideo) {
            if (preExistingPrefix.length === 0) {
              setFullText(input, "");
              await sleep(80);
            }
            for (let i = preExistingPrefix.length; i < cmdText.length; i += 1) {
              const ch = cmdText[i];
              const nextStr = cmdText.slice(0, i + 1);
              if (input.getAttribute("data-oa-editor") === "prosemirror") {
                input.dispatchEvent(
                  new InputEvent("beforeinput", {
                    inputType: "insertText",
                    data: ch,
                    bubbles: true,
                    cancelable: true
                  })
                );
                if (!input.textContent || !input.textContent.startsWith(nextStr)) {
                  input.textContent = nextStr;
                  input.dispatchEvent(new Event("input", { bubbles: true }));
                }
              } else {
                const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
                if (input instanceof window.HTMLTextAreaElement && setter) setter.call(input, nextStr);
                else input.value = nextStr;
                input.dispatchEvent(new Event("input", { bubbles: true }));
              }
              await sleep(charDelayMs);
            }
            await sleep(550);
          } else {
            setFullText(input, cmdText);
            await sleep(220);
          }

          const submitBtn = document.querySelector('[data-testid="app-submit"]:not([disabled])');
          if (submitBtn) {
            submitBtn.click();
          } else {
            input.dispatchEvent(
              new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true })
            );
          }
          await sleep(350);

          const until = Date.now() + timeoutMs;
          while (Date.now() < until) {
            scrollThreadBottom();
            const busy = Boolean(document.querySelector('[data-testid="app-stop"]'));
            const curReplies = document.querySelectorAll('[data-testid="app-reply"]').length;
            const curErrors = document.querySelectorAll('[data-testid="app-error"]').length;
            if (!busy && (curReplies > prevReplies || curErrors > prevErrors)) {
              await sleep(300);
              scrollThreadBottom();
              return {
                ok: curErrors === prevErrors,
                err: curErrors > prevErrors ? "turn_error_rendered" : undefined,
                bodyText: document.body?.innerText || ""
              };
            }
            await sleep(220);
          }
          return { ok: false, err: "timed_out_waiting_for_turn", bodyText: document.body?.innerText || "" };
        };

        const mainRun = await typeAndSubmit(fullCmd, fullCmd, 360000, 85);
        if (!mainRun.ok) {
          return {
            ok: false,
            err: mainRun.err,
            bodyText: mainRun.bodyText || ""
          };
        }

        if (isVideo) {
          await sleep(1400);
        }

        // Expand the completed activity log so the viewer can see all container & git commands too
        const toggles = Array.from(document.querySelectorAll('summary, button'));
        for (const t of toggles) {
          const txt = (t.textContent || "").trim();
          if (/^Worked for /i.test(txt)) {
            try { t.click(); } catch {}
          }
        }
        await sleep(isVideo ? 1400 : 200);
        scrollThreadBottom();
        if (isVideo) {
          await sleep(1200);
        }

        const modelLabel =
          document
            .querySelector('[data-testid="oa-model-picker-trigger"], [data-testid="app-model-trigger"]')
            ?.textContent?.trim() || "";
        const transcriptAfterRun = document.body?.innerText || "";

        const statusRun = await typeAndSubmit("/tbench status", "", 25000, 65);
        if (isVideo) await sleep(1400);

        const stopRun = await typeAndSubmit("/tbench stop", "", 25000, 65);
        if (isVideo) await sleep(1600);

        return {
          ok: true,
          modelLabel,
          transcriptAfterRun,
          statusText: statusRun.bodyText || "",
          stopText: stopRun.bodyText || ""
        };
      })()`,
      true
    )) as Record<string, unknown>

    if (midRunSampler) await midRunSampler.stop()
    if (recorder) {
      await recorder.captureKeyframe("final-verifier-and-stop")
    }
    const videoReceipt = recorder ? await recorder.finalize() : null

    const slashPopoverFoundTBench = Boolean(slashStep["slashPopoverFoundTBench"])
    const runNameAutocompleteFoundTasks = Boolean(
      autocompleteStep["runNameAutocompleteFoundTasks"]
    )
    const autocompletedTaskCount = Number(autocompleteStep["autocompletedTaskCount"] ?? 0)
    const runNameTabCompletedTarget = Boolean(tabCompleteStep["completed"])

    if (runOutcome["ok"] !== true) {
      return {
        ok: false,
        taskSlug,
        slashPopoverFoundTBench,
        runNameAutocompleteFoundTasks,
        autocompletedTaskCount,
        runNameTabCompletedTarget,
        selectedModelSwitchedToAgentQ: false,
        containerStagesRenderedInTranscript: {
          resolveStage: false,
          runtimeStage: false,
          imageStage: false,
          bootStage: false,
          verifyStage: false
        },
        agentQExecutedToolsInContainer: false,
        verifierReward: null,
        verifierPassed: false,
        statusCommandOk: false,
        stopCommandCleanedUpContainer: false,
        activeContainersAfterStop: rt.agentQControl.tbench.listActiveSessions().length,
        video: videoReceipt,
        transcriptPreview: String(runOutcome["bodyText"] ?? "").slice(-1200),
        error: String(runOutcome["err"] ?? "tbench_e2e_failed")
      }
    }

    const transcript = String(runOutcome["transcriptAfterRun"] ?? "")
    const statusText = String(runOutcome["statusText"] ?? "")
    const stopText = String(runOutcome["stopText"] ?? "")
    const modelLabel = String(runOutcome["modelLabel"] ?? "")

    const sessionsList = rt.agentQControl.listSessions()
    const allActivities = sessionsList.flatMap(
      (s) => (rt.agentQControl.getSession(s.id)?.messages ?? []).flatMap((m) => m.activities)
    )
    const hasStage = (prefix: string): boolean =>
      transcript.includes(prefix) ||
      allActivities.some((a) => Boolean(a.command && a.command.includes(prefix)))

    const resolveStage = hasStage("[tbench 1/5]")
    const runtimeStage = hasStage("[tbench 2/5]")
    const imageStage = hasStage("[tbench 3/5]")
    const bootStage = hasStage("[tbench 4/5]")
    const verifyStage =
      hasStage("[tbench verify]") || transcript.includes("Terminal-Bench Verifier:")

    const rewardMatch = /reward\s*=\s*([0-9.]+)/i.exec(transcript)
    const verifierReward = rewardMatch ? Number(rewardMatch[1]) : null
    const verifierPassed =
      transcript.includes("Terminal-Bench Verifier: PASS") ||
      (verifierReward !== null && verifierReward >= 1)

    const agentQExecutedToolsInContainer = allActivities.some(
      (a) =>
        a.kind === "view" ||
        (a.kind === "command" &&
          Boolean(a.command) &&
          !a.command!.startsWith("[tbench"))
    )

    const activeContainersAfterStop = rt.agentQControl.tbench.listActiveSessions().length
    const selectedModelSwitchedToAgentQ =
      modelLabel.toLowerCase().includes("agent q") ||
      rt.prefs.selectedModel === "agent-q/agent-q"
    const statusCommandOk = statusText.includes("Active Terminal-Bench Session")
    const stopCommandCleanedUpContainer =
      stopText.includes("Stopped Terminal-Bench container") && activeContainersAfterStop === 0
    const videoOk = !isVideoMode || Boolean(videoReceipt && videoReceipt.bytes > 20_000)

    const allOk =
      slashPopoverFoundTBench &&
      runNameAutocompleteFoundTasks &&
      runNameTabCompletedTarget &&
      selectedModelSwitchedToAgentQ &&
      resolveStage &&
      runtimeStage &&
      imageStage &&
      bootStage &&
      verifyStage &&
      agentQExecutedToolsInContainer &&
      verifierPassed &&
      statusCommandOk &&
      stopCommandCleanedUpContainer &&
      videoOk

    return {
      ok: allOk,
      taskSlug,
      slashPopoverFoundTBench,
      runNameAutocompleteFoundTasks,
      autocompletedTaskCount,
      runNameTabCompletedTarget,
      selectedModelSwitchedToAgentQ,
      containerStagesRenderedInTranscript: {
        resolveStage,
        runtimeStage,
        imageStage,
        bootStage,
        verifyStage
      },
      agentQExecutedToolsInContainer,
      verifierReward,
      verifierPassed,
      statusCommandOk,
      stopCommandCleanedUpContainer,
      activeContainersAfterStop,
      video: videoReceipt,
      transcriptPreview: transcript.slice(-1400)
    }
  } finally {
    await rt.agentQControl.tbench.disposeAll().catch(() => undefined)
  }
}
