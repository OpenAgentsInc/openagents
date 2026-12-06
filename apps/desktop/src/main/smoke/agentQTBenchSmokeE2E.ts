// Firm reason: 6 (Packaged Electron live E2E smoke test exercising /tbench slash autocomplete, real Docker container boot, live chat transcript status updates, Agent Q practice inside container, and official Terminal-Bench verifier).
import { BrowserWindow } from "electron"
import type { DesktopRuntime } from "../desktopRuntime.ts"

export interface AgentQTBenchPackagedE2EResult {
  readonly ok: boolean
  readonly slashPopoverFoundTBench: boolean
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
  readonly transcriptPreview: string
  readonly error?: string | undefined
}

export async function runAgentQTBenchPackagedE2E(
  rt: DesktopRuntime,
  win: BrowserWindow
): Promise<AgentQTBenchPackagedE2EResult> {
  try {
    // 1. Unlock Local Mode if signed out, verify `/tb` opens the `/` slash popover with `/tbench`,
    //    and submit `/tbench fix-git` directly through the real Electron composer DOM!
    const runOutcome = (await win.webContents.executeJavaScript(
      `(async () => {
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

        const setComposerText = (el, text) => {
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

        const submitComposerCommand = async (cmdText, timeoutMs) => {
          const prevReplies = document.querySelectorAll('[data-testid="app-reply"]').length;
          const prevErrors = document.querySelectorAll('[data-testid="app-error"]').length;
          const input = await waitFor(() => document.querySelector('[data-testid="app-input"]'), 5000);
          if (!input) return { ok: false, err: "missing app-input" };
          setComposerText(input, cmdText);
          await sleep(220);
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
            const busy = Boolean(document.querySelector('[data-testid="app-stop"]'));
            const curReplies = document.querySelectorAll('[data-testid="app-reply"]').length;
            const curErrors = document.querySelectorAll('[data-testid="app-error"]').length;
            if (!busy && (curReplies > prevReplies || curErrors > prevErrors)) {
              await sleep(250);
              // Expand any collapsed activity summaries so command labels are visible in DOM innerText too
              const toggles = Array.from(document.querySelectorAll('summary, [data-testid="activity-group-toggle"], button'));
              for (const t of toggles) {
                const txt = (t.textContent || "").trim();
                if (/^Worked for /i.test(txt) || /ran \\d+ commands?/i.test(txt)) {
                  try { t.click(); } catch {}
                }
              }
              await sleep(150);
              return { ok: curErrors === prevErrors, err: curErrors > prevErrors ? "turn_error_rendered" : undefined, bodyText: document.body?.innerText || "" };
            }
            await sleep(250);
          }
          return { ok: false, err: "timed_out_waiting_for_turn", bodyText: document.body?.innerText || "" };
        };

        let input = await waitFor(() => document.querySelector('[data-testid="app-input"]'), 4000);
        if (!input) {
          const localBtn = document.querySelector('[data-testid="app-login-local-only-btn"]');
          if (localBtn) localBtn.click();
          input = await waitFor(() => document.querySelector('[data-testid="app-input"]'), 5000);
        }
        if (!input) {
          return { ok: false, err: "missing composer input after login check" };
        }

        // Type "/tb" and verify the slash popover lists "/tbench"
        setComposerText(input, "/tb");
        await sleep(300);
        const popoverText = document.body?.innerText || "";
        const slashPopoverFoundTBench = popoverText.includes("/tbench");

        // Now submit the real Terminal-Bench run: /tbench fix-git
        const mainRun = await submitComposerCommand("/tbench fix-git", 240000);
        if (!mainRun.ok) {
          return {
            ok: false,
            slashPopoverFoundTBench,
            err: mainRun.err,
            bodyText: mainRun.bodyText || ""
          };
        }

        const modelLabel =
          document
            .querySelector('[data-testid="oa-model-picker-trigger"], [data-testid="app-model-trigger"]')
            ?.textContent?.trim() || "";
        const transcriptAfterRun = document.body?.innerText || "";

        // Run /tbench status and /tbench stop through the composer as well
        const statusRun = await submitComposerCommand("/tbench status", 25000);
        const stopRun = await submitComposerCommand("/tbench stop", 25000);

        return {
          ok: true,
          slashPopoverFoundTBench,
          modelLabel,
          transcriptAfterRun,
          statusText: statusRun.bodyText || "",
          stopText: stopRun.bodyText || ""
        };
      })()`,
      true
    )) as Record<string, unknown>

    if (runOutcome["ok"] !== true) {
      return {
        ok: false,
        slashPopoverFoundTBench: Boolean(runOutcome["slashPopoverFoundTBench"]),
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

    const allOk =
      Boolean(runOutcome["slashPopoverFoundTBench"]) &&
      selectedModelSwitchedToAgentQ &&
      resolveStage &&
      runtimeStage &&
      imageStage &&
      bootStage &&
      verifyStage &&
      agentQExecutedToolsInContainer &&
      verifierPassed &&
      statusCommandOk &&
      stopCommandCleanedUpContainer

    return {
      ok: allOk,
      slashPopoverFoundTBench: Boolean(runOutcome["slashPopoverFoundTBench"]),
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
      transcriptPreview: transcript.slice(-1400)
    }
  } finally {
    await rt.agentQControl.tbench.disposeAll().catch(() => undefined)
  }
}
