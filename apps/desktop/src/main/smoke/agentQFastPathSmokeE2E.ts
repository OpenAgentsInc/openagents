// Firm reason: 6 (Packaged Electron main + renderer + CLI/REST/OpenAI/MCP live E2E verification for Agent Q Fast-Path Response Engine Waves F0-F5).
import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { app, type BrowserWindow } from "electron"
import {
  AGENT_Q_MODEL_OPTION_ID,
  AgentQClient
} from "@openagentsinc/agent"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import type { DesktopRuntime } from "../desktopRuntime.ts"

const execFileAsync = promisify(execFile)

export interface AgentQFastPathPackagedE2EResult {
  readonly ok: boolean
  readonly r0UiTurn: {
    readonly pickerRowFound: boolean
    readonly prompt: string
    readonly reply: string | null
    readonly uiWallMs: number
    readonly engineLatencyMs: number | null
    readonly tier: string | null
    readonly ruleId: string | null
    readonly metricsText: string | null
    readonly hasEscalateButton: boolean
    readonly hasThoughtDisclosure: boolean
    readonly bannedCryptoTermsPresent: boolean
  }
  readonly r1Lookups: {
    readonly branch: {
      readonly ok: boolean
      readonly reply: string
      readonly latencyMs: number
      readonly tier: string | null
      readonly lookupId: string | null
    }
    readonly gitStatus: {
      readonly ok: boolean
      readonly reply: string
      readonly latencyMs: number
      readonly tier: string | null
    }
    readonly hostGpu: {
      readonly ok: boolean
      readonly reply: string
      readonly latencyMs: number
      readonly tier: string | null
    }
    readonly credits: {
      readonly ok: boolean
      readonly reply: string
      readonly latencyMs: number
      readonly tier: string | null
      readonly bannedCryptoTermsPresent: boolean
    }
  }
  readonly programmaticGrowth: {
    readonly cliFound: boolean
    readonly listCount: number
    readonly verifyPassed: boolean
    readonly verifyTotalCases: number
    readonly verifyFalsePositives: number
    readonly antiHijackFallthroughOk: boolean
    readonly addedRuleOk: boolean
    readonly openAiHitAddedRule: boolean
    readonly openAiFastPathLatencyMs: number | null
    readonly mcpListCount: number
    readonly mcpTestMatched: boolean
    readonly mcpTelemetryHits: number
    readonly statsHits: number
    readonly removedRuleOk: boolean
  }
  readonly turn2CodingFollowup: {
    readonly attempted: boolean
    readonly ok: boolean
    readonly reply: string | null
    readonly secretMatched: boolean
    readonly elapsedMs: number
    readonly error: string | null
  }
}

export async function runAgentQFastPathPackagedE2E(
  rt: DesktopRuntime,
  win: BrowserWindow,
  opts: { readonly repoRoot: string | null }
): Promise<AgentQFastPathPackagedE2EResult> {
  const mcpStarted = await rt.sessionMcpHost.start()
  const userDataDir = app.getPath("userData")

  let manifestPath: string | null = null
  const candidateManifest = path.join(userDataDir, "desktop-control.json")
  const waitDeadline = Date.now() + 2_500
  while (Date.now() < waitDeadline) {
    if (fs.existsSync(candidateManifest)) {
      manifestPath = candidateManifest
      break
    }
    await new Promise((r) => setTimeout(r, 40))
  }

  const client = manifestPath
    ? AgentQClient.connectDesktop({ userDataDir })
    : new AgentQClient({
        baseUrl: mcpStarted.baseUrl,
        bearerToken: rt.sessionMcpHost.getBearerSecret()
      })

  const prevCwd = rt.activeCwd
  const smokeWs = fs.mkdtempSync(path.join(os.tmpdir(), "oa-fastpath-e2e-ws-"))
  fs.writeFileSync(path.join(smokeWs, "fp-target.txt"), "FP_SECRET=amber-4291\n", "utf8")
  // Initialize a real local git repository on a deterministic branch for live R1 lookups
  await execFileAsync("git", ["init", "-b", "fastpath-e2e-branch"], { cwd: smokeWs, timeout: 10_000 })
  await execFileAsync("git", ["config", "user.email", "fastpath-e2e@openagents.com"], {
    cwd: smokeWs,
    timeout: 5_000
  })
  await execFileAsync("git", ["config", "user.name", "FastPath E2E"], {
    cwd: smokeWs,
    timeout: 5_000
  })
  await execFileAsync("git", ["add", "fp-target.txt"], { cwd: smokeWs, timeout: 5_000 })
  await execFileAsync("git", ["commit", "-m", "init fastpath e2e"], {
    cwd: smokeWs,
    timeout: 10_000
  })
  // Leave one modified tracked file so `git status` reports a real live change
  fs.writeFileSync(path.join(smokeWs, "fp-target.txt"), "FP_SECRET=amber-4291\n# modified\n", "utf8")

  rt.trustedCwds.add(smokeWs)
  rt.activeCwd = smokeWs
  rt.engine.setCwd(smokeWs)
  rt.windowBus.pushCwdStateToWeb()

  try {
    // ── 1. Real UI R0 Turn: Select Agent Q & send "hi are you tehre" ──
    const r0Ui = (await win.webContents.executeJavaScript(
      `(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const waitFor = async (pred, timeoutMs) => {
          const until = Date.now() + timeoutMs;
          while (Date.now() < until) {
            const val = pred();
            if (val) return val;
            await sleep(40);
          }
          return null;
        };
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
        if (!trigger) return { pickerRowFound: false, err: "missing model trigger" };
        if (trigger.getAttribute("data-testid") === "oa-model-picker-trigger") {
          window.dispatchEvent(
            new KeyboardEvent("keydown", { key: "'", metaKey: true, bubbles: true, cancelable: true })
          );
        } else {
          trigger.click();
        }
        const row = await waitFor(
          () => document.querySelector('[data-testid="model-picker-row-agent-q/agent-q"]'),
          4000
        );
        if (!row) return { pickerRowFound: false, err: "missing agent-q row" };
        row.click();
        await sleep(200);

        const prevReplies = document.querySelectorAll('[data-testid="app-reply"]').length;
        const textarea = await waitFor(() => document.querySelector('[data-testid="app-input"]'), 4000);
        if (!textarea) return { pickerRowFound: true, err: "missing app-input" };

        const promptStr = "hi are you tehre";
        if (typeof textarea.focus === "function") textarea.focus();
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
        await sleep(100);
        const submitBtn = await waitFor(
          () => document.querySelector('[data-testid="app-submit"]:not([disabled])'),
          4000
        );
        const t0 = performance.now();
        if (submitBtn) submitBtn.click();
        else {
          textarea.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true })
          );
        }

        const until = Date.now() + 10000;
        while (Date.now() < until) {
          const busy = Boolean(document.querySelector('[data-testid="app-stop"]'));
          const replies = Array.from(document.querySelectorAll('[data-testid="app-reply"]'));
          if (!busy && replies.length > prevReplies) {
            const rtxt = replies[replies.length - 1]?.textContent?.trim() || "";
            if (rtxt.length > 0) {
              const uiWallMs = Math.round((performance.now() - t0) * 100) / 100;
              await sleep(80);
              const metricsNodes = Array.from(document.querySelectorAll('[data-testid="app-msg-metrics"]'));
              const metricsText = metricsNodes[metricsNodes.length - 1]?.textContent?.trim() || null;
              const hasEscalateButton = Boolean(document.querySelector('[data-testid="app-fastpath-escalate"]'));
              const bodyText = document.body?.innerText || "";
              const hasThoughtDisclosure = /\\bThought\\b/.test(bodyText);
              const bannedCryptoTermsPresent = /\\b(?:sats|Bitcoin|Lightning|Wallet)\\b/.test(bodyText);
              return {
                pickerRowFound: true,
                reply: rtxt,
                uiWallMs,
                metricsText,
                hasEscalateButton,
                hasThoughtDisclosure,
                bannedCryptoTermsPresent
              };
            }
          }
          await sleep(10);
        }
        return {
          pickerRowFound: true,
          reply: null,
          uiWallMs: Math.round(performance.now() - t0),
          metricsText: null,
          hasEscalateButton: false,
          hasThoughtDisclosure: false,
          bannedCryptoTermsPresent: false
        };
      })()`
    )) as {
      readonly pickerRowFound: boolean
      readonly reply?: string | null
      readonly uiWallMs?: number
      readonly metricsText?: string | null
      readonly hasEscalateButton?: boolean
      readonly hasThoughtDisclosure?: boolean
      readonly bannedCryptoTermsPresent?: boolean
    }

    const sessionsAfterR0 = await client.listSessions()
    const uiSession = sessionsAfterR0.find((s) => s.origin === "ui") ?? sessionsAfterR0[0] ?? null
    const uiDetail = uiSession ? await client.getSession(uiSession.id) : null
    const lastAssistant = uiDetail?.messages
      .slice()
      .reverse()
      .find((m) => m.role === "assistant") as
      | (Record<string, unknown> & {
          readonly stats?: { readonly fastPath?: { readonly tier?: string; readonly ruleId?: string; readonly elapsedMs?: number } }
        })
      | undefined
    const r0FpStats = lastAssistant?.stats?.fastPath

    // ── 2. Live R1 Lookups against real git workspace & Desktop live providers ──
    const runR1Turn = async (convId: string, prompt: string) => {
      const started = performance.now()
      const res = await client.runTurn({
        conversationId: convId,
        prompt,
        model: AGENT_Q_MODEL_OPTION_ID,
        cwd: smokeWs,
        syncUi: false,
        timeoutMs: 15_000
      })
      const wallMs = Math.round((performance.now() - started) * 100) / 100
      const detail = await client.getSession(convId)
      const assistant = detail.messages
        .slice()
        .reverse()
        .find((m) => m.role === "assistant") as
        | {
            readonly stats?: {
              readonly fastPath?: {
                readonly tier?: string
                readonly lookupProvider?: string
                readonly elapsedMs?: number
              }
            }
          }
        | undefined
      const fp = assistant?.stats?.fastPath
      return {
        ok: res.ok,
        reply: res.reply,
        latencyMs: typeof fp?.elapsedMs === "number" ? fp.elapsedMs : wallMs,
        tier: fp?.tier ?? null,
        lookupId: fp?.lookupProvider ?? null
      }
    }

    const branchTurn = await runR1Turn("qconv_fp_r1_branch", "what branch am i on?")
    const statusTurn = await runR1Turn("qconv_fp_r1_status", "git status")
    const gpuTurn = await runR1Turn("qconv_fp_r1_gpu", "which gpu are you on?")
    const creditsTurn = await runR1Turn("qconv_fp_r1_credits", "how much credit do i have?")
    const creditsBannedCrypto = /\b(?:sats|Bitcoin|Lightning|Wallet)\b/i.test(creditsTurn.reply)

    // ── 3. Programmatic Growth Lifecycle (CLI + REST + OpenAI + MCP) ──
    const cliCandidates = [
      opts.repoRoot ? path.join(opts.repoRoot, "apps", "web", "public", "oa-desktop.cjs") : "",
      path.resolve(process.cwd(), "apps", "web", "public", "oa-desktop.cjs")
    ].filter(Boolean)
    const cliPath = cliCandidates.find((p) => fs.existsSync(p)) ?? null
    const nodeBin = process.env["OA_NODE_BIN"]?.trim() || "node"
    const commonArgs = ["--url", client.baseUrl, "--token", client.bearerToken, "--json"]

    let listCount = 0
    let verifyPassed = false
    let verifyTotalCases = 0
    let verifyFalsePositives = 999
    let antiHijackFallthroughOk = false
    let addedRuleOk = false
    let openAiHitAddedRule = false
    let openAiFastPathLatencyMs: number | null = null
    let mcpListCount = 0
    let mcpTestMatched = false
    let mcpTelemetryHits = 0
    let statsHits = 0
    let removedRuleOk = false

    const tmpRuleFile = path.join(smokeWs, "custom-e2e-rule.json")
    fs.writeFileSync(
      tmpRuleFile,
      JSON.stringify(
        {
          id: "custom.e2e.standup_time",
          version: 1,
          description: "Programmatic E2E test rule for daily standup reminder",
          tier: "reflex_canned",
          mode: "active",
          priority: 120,
          source: "programmatic",
          preconditions: {
            maxChars: 80,
            maxWords: 8,
            turnScope: "any_turn",
            allowWhenActiveSubgoals: true,
            allowWhenTainted: false
          },
          matcher: {
            kind: "exact_phrases",
            phrases: ["standup time", "when is standup"],
            allowTypoTolerance: true
          },
          lookup: {
            providerId: "none",
            timeoutMs: 0,
            fallbackBehavior: "fallthrough_llm"
          },
          render: {
            variants: ["Daily standup is at 9:30 AM CT — ready when you are."],
            rotation: "first"
          },
          postReplyHint: "none",
          examples: {
            positive: ["standup time", "when is standup?"],
            negative: ["standup time? fix the CI pipeline"]
          }
        },
        null,
        2
      ),
      "utf8"
    )

    if (cliPath) {
      const listRun = await execFileAsync(
        nodeBin,
        [cliPath, "agent-q", "fastpath", "list", ...commonArgs],
        { timeout: 15_000 }
      )
      const listJson = JSON.parse(listRun.stdout) as { readonly rules?: ReadonlyArray<unknown> }
      listCount = Array.isArray(listJson.rules) ? listJson.rules.length : 0

      const verifyRun = await execFileAsync(
        nodeBin,
        [cliPath, "agent-q", "fastpath", "verify", ...commonArgs],
        { timeout: 15_000 }
      )
      const verifyJson = JSON.parse(verifyRun.stdout) as {
        readonly ok?: boolean
        readonly antiHijackCasesChecked?: number
        readonly failures?: ReadonlyArray<unknown>
      }
      verifyPassed = verifyJson.ok === true
      verifyTotalCases = Number(verifyJson.antiHijackCasesChecked ?? 0)
      verifyFalsePositives = Array.isArray(verifyJson.failures)
        ? verifyJson.failures.length
        : 999

      const antiHijackRun = await execFileAsync(
        nodeBin,
        [
          cliPath,
          "agent-q",
          "fastpath",
          "test",
          "hi are you there? fix auth.ts",
          "--expect-fallthrough",
          ...commonArgs
        ],
        { timeout: 15_000 }
      )
      const antiJson = JSON.parse(antiHijackRun.stdout) as { readonly matched?: boolean }
      antiHijackFallthroughOk = antiJson.matched === false

      const addRun = await execFileAsync(
        nodeBin,
        [cliPath, "agent-q", "fastpath", "add", "--file", tmpRuleFile, ...commonArgs],
        { timeout: 15_000 }
      )
      const addJson = JSON.parse(addRun.stdout) as { readonly ok?: boolean }
      addedRuleOk = addJson.ok === true

      // Hit newly added rule via OpenAI-compatible `/v1/chat/completions`
      const oaiResp = await defaultApiHttpBoundary.fetch(`${client.baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${client.bearerToken}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          model: "agent-q",
          stream: false,
          sync_ui: false,
          cwd: smokeWs,
          messages: [{ role: "user", content: "standup time?" }]
        }),
        timeoutMs: 15_000
      })
      if (oaiResp.ok) {
        const oaiJson = (await oaiResp.json()) as {
          readonly choices?: ReadonlyArray<{ readonly message?: { readonly content?: string } }>
          readonly x_openagents_q?: {
            readonly fastPath?: { readonly ruleId?: string; readonly elapsedMs?: number }
          }
        }
        const fpMeta = oaiJson.x_openagents_q?.fastPath
        const content = oaiJson.choices?.[0]?.message?.content ?? ""
        openAiHitAddedRule =
          fpMeta?.ruleId === "custom.e2e.standup_time" &&
          content.includes("Daily standup is at 9:30 AM CT")
        openAiFastPathLatencyMs = typeof fpMeta?.elapsedMs === "number" ? fpMeta.elapsedMs : null
      }

      // Verify MCP `/mcp/openagents` fast-path tools
      const callMcp = async (name: string, args: Record<string, unknown>) => {
        const resp = await defaultApiHttpBoundary.fetch(`${client.baseUrl}/mcp/openagents`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${client.bearerToken}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args }
          }),
          timeoutMs: 15_000
        })
        const json = (await resp.json()) as Record<string, unknown>
        const result = json["result"] as Record<string, unknown> | undefined
        return (result?.["structuredContent"] ?? {}) as Record<string, unknown>
      }
      const mcpList = await callMcp("ListFastPathRules", {})
      mcpListCount = Array.isArray(mcpList["rules"]) ? mcpList["rules"].length : 0
      const mcpTest = await callMcp("TestFastPathPrompt", { prompt: "when is standup?" })
      mcpTestMatched =
        mcpTest["matched"] === true && mcpTest["ruleId"] === "custom.e2e.standup_time"
      const mcpTel = await callMcp("GetFastPathTelemetry", {})
      mcpTelemetryHits = Number(mcpTel["totalHits"] ?? 0)

      const statsRun = await execFileAsync(
        nodeBin,
        [cliPath, "agent-q", "fastpath", "stats", ...commonArgs],
        { timeout: 15_000 }
      )
      const statsJson = JSON.parse(statsRun.stdout) as { readonly totalHits?: number }
      statsHits = Number(statsJson.totalHits ?? 0)

      const rmRun = await execFileAsync(
        nodeBin,
        [cliPath, "agent-q", "fastpath", "remove", "custom.e2e.standup_time", ...commonArgs],
        { timeout: 15_000 }
      )
      const rmJson = JSON.parse(rmRun.stdout) as { readonly ok?: boolean; readonly removed?: boolean }
      removedRuleOk = rmJson.ok === true && rmJson.removed === true
    }

    // ── 4. Turn-2 Live Coding Follow-Up in the SAME UI Conversation (Step-0 preservation) ──
    const t2Start = Date.now()
    let t2Ok = false
    let t2Reply: string | null = null
    let t2SecretMatched = false
    let t2Error: string | null = null
    try {
      const t2Ui = (await win.webContents.executeJavaScript(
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
          const prevReplies = document.querySelectorAll('[data-testid="app-reply"]').length;
          const textarea = await waitFor(() => document.querySelector('[data-testid="app-input"]'), 4000);
          if (!textarea) return { ok: false, err: "missing app-input" };
          const promptStr = "Read fp-target.txt and reply with the exact value of FP_SECRET only.";
          if (typeof textarea.focus === "function") textarea.focus();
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
          await sleep(200);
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
          const until = Date.now() + 75000;
          while (Date.now() < until) {
            const busy = Boolean(document.querySelector('[data-testid="app-stop"]'));
            const replies = Array.from(document.querySelectorAll('[data-testid="app-reply"]'));
            if (!busy && replies.length > prevReplies) {
              const rtxt = replies[replies.length - 1]?.textContent?.trim() || "";
              if (rtxt.length > 0) {
                return { ok: true, reply: rtxt };
              }
            }
            await sleep(120);
          }
          return { ok: false, err: "turn2 timed out" };
        })()`
      )) as { readonly ok: boolean; readonly reply?: string; readonly err?: string }
      t2Ok = t2Ui.ok === true
      t2Reply = t2Ui.reply ?? null
      t2SecretMatched = Boolean(t2Reply && t2Reply.includes("amber-4291"))
      t2Error = t2Ui.err ?? null
    } catch (err) {
      t2Error = err instanceof Error ? err.message : String(err)
    }
    const t2ElapsedMs = Date.now() - t2Start

    const r0Ok =
      r0Ui.pickerRowFound === true &&
      typeof r0Ui.reply === "string" &&
      r0Ui.reply.includes("Yeah, I'm ready") &&
      (r0FpStats?.tier === "reflex_canned" || (r0Ui.metricsText?.includes("Instant") ?? false)) &&
      (r0FpStats?.elapsedMs === undefined || r0FpStats.elapsedMs < 10) &&
      r0Ui.hasEscalateButton === true &&
      r0Ui.hasThoughtDisclosure === false &&
      r0Ui.bannedCryptoTermsPresent === false

    const r1Ok =
      branchTurn.ok &&
      branchTurn.tier === "lookup_template" &&
      branchTurn.reply.includes("fastpath-e2e-branch") &&
      branchTurn.latencyMs < 150 &&
      statusTurn.ok &&
      statusTurn.tier === "lookup_template" &&
      statusTurn.latencyMs < 150 &&
      gpuTurn.ok &&
      gpuTurn.tier === "lookup_template" &&
      gpuTurn.latencyMs < 150 &&
      creditsTurn.ok &&
      creditsTurn.tier === "lookup_template" &&
      !creditsBannedCrypto

    const progOk =
      Boolean(cliPath) &&
      listCount >= 10 &&
      verifyPassed &&
      verifyTotalCases >= 100 &&
      verifyFalsePositives === 0 &&
      antiHijackFallthroughOk &&
      addedRuleOk &&
      openAiHitAddedRule &&
      mcpListCount >= 11 &&
      mcpTestMatched &&
      mcpTelemetryHits >= 5 &&
      statsHits >= 5 &&
      removedRuleOk

    const ok = r0Ok && r1Ok && progOk && t2Ok && t2SecretMatched

    return {
      ok,
      r0UiTurn: {
        pickerRowFound: r0Ui.pickerRowFound,
        prompt: "hi are you tehre",
        reply: r0Ui.reply ?? null,
        uiWallMs: r0Ui.uiWallMs ?? -1,
        engineLatencyMs: r0FpStats?.elapsedMs ?? null,
        tier: r0FpStats?.tier ?? null,
        ruleId: r0FpStats?.ruleId ?? null,
        metricsText: r0Ui.metricsText ?? null,
        hasEscalateButton: r0Ui.hasEscalateButton === true,
        hasThoughtDisclosure: r0Ui.hasThoughtDisclosure === true,
        bannedCryptoTermsPresent: r0Ui.bannedCryptoTermsPresent === true
      },
      r1Lookups: {
        branch: branchTurn,
        gitStatus: {
          ok: statusTurn.ok,
          reply: statusTurn.reply,
          latencyMs: statusTurn.latencyMs,
          tier: statusTurn.tier
        },
        hostGpu: {
          ok: gpuTurn.ok,
          reply: gpuTurn.reply,
          latencyMs: gpuTurn.latencyMs,
          tier: gpuTurn.tier
        },
        credits: {
          ok: creditsTurn.ok,
          reply: creditsTurn.reply,
          latencyMs: creditsTurn.latencyMs,
          tier: creditsTurn.tier,
          bannedCryptoTermsPresent: creditsBannedCrypto
        }
      },
      programmaticGrowth: {
        cliFound: Boolean(cliPath),
        listCount,
        verifyPassed,
        verifyTotalCases,
        verifyFalsePositives,
        antiHijackFallthroughOk,
        addedRuleOk,
        openAiHitAddedRule,
        openAiFastPathLatencyMs,
        mcpListCount,
        mcpTestMatched,
        mcpTelemetryHits,
        statsHits,
        removedRuleOk
      },
      turn2CodingFollowup: {
        attempted: true,
        ok: t2Ok,
        reply: t2Reply,
        secretMatched: t2SecretMatched,
        elapsedMs: t2ElapsedMs,
        error: t2Error
      }
    }
  } finally {
    rt.activeCwd = prevCwd
    rt.engine.setCwd(prevCwd)
    rt.windowBus.pushCwdStateToWeb()
    fs.rmSync(smokeWs, { recursive: true, force: true })
  }
}
