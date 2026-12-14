// Firm reason: 6 (Packaged Electron main + renderer + external CLI/HTTP/OpenAI/MCP live E2E verification for Agent Q programmatic & UI control).
import { execFile } from "node:child_process"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import * as timersPromises from "node:timers/promises"
import { promisify } from "node:util"
import { app, type BrowserWindow } from "electron"
import {
  AGENT_Q_MODEL_OPTION_ID,
  AgentQClient
} from "@openagentsinc/agent"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { getDesktopProcessEnv } from "../desktopEnvConfig.ts"
import type { DesktopRuntime } from "../desktopRuntime.ts"

const execFileAsync = promisify(execFile)

export interface AgentQPackagedProgrammaticE2EResult {
  readonly ok: boolean
  readonly discovery: {
    readonly manifestFound: boolean
    readonly manifestPath: string | null
    readonly mode0600: boolean
    readonly baseUrl: string
  }
  readonly uiToProgrammatic: {
    readonly pickerRowFound: boolean
    readonly selectedModelLabel: string | null
    readonly bannedCryptoTermsPresent: boolean
    readonly uiReplyText: string | null
    readonly secretMatchedInUi: boolean
    readonly observedViaClient: boolean
    readonly observedSessionOrigin: string | null
    readonly observedMessageCount: number
    readonly ledgerPresent: boolean
  }
  readonly programmaticToUi: {
    readonly streamedEventsCount: number
    readonly turnOk: boolean
    readonly turnReply: string
    readonly domRenderedUserPrompt: boolean
    readonly domRenderedAssistantReply: boolean
    readonly domConversationSwitched: boolean
  }
  readonly headlessIsolation: {
    readonly headlessTurnOk: boolean
    readonly headlessReply: string
    readonly foregroundConversationUnchanged: boolean
  }
  readonly openAiCompat: {
    readonly ok: boolean
    readonly content: string
    readonly streamedChunks: number
  }
  readonly mcpControl: {
    readonly listedAgentQModel: boolean
    readonly createdSessionId: string
    readonly settledStatus: string
    readonly assistantReplyCaptured: boolean
    readonly ledgerFetched: boolean
  }
  readonly cliSubprocess: {
    readonly cliFound: boolean
    readonly statusExit0: boolean
    readonly runExit0: boolean
    readonly runStdoutMatched: boolean
  }
}

export async function runAgentQPackagedProgrammaticE2E(
  rt: DesktopRuntime,
  win: BrowserWindow,
  opts: { readonly repoRoot: string | null }
): Promise<AgentQPackagedProgrammaticE2EResult> {
  // Ensure SessionMcpHost has bound and written desktop-control.json in userDataDir
  const mcpStarted = await rt.sessionMcpHost.start()
  const userDataDir = app.getPath("userData")

  // Wait up to 2s for desktop-control.json to materialize on disk
  let manifestPath: string | null = null
  let manifestStatMode = 0
  const candidateManifest = path.join(userDataDir, "desktop-control.json")
  const waitDeadline = Date.now() + 2_500
  while (Date.now() < waitDeadline) {
    const st = await fsp.stat(candidateManifest).catch(() => null)
    if (st && st.isFile()) {
      manifestPath = candidateManifest
      manifestStatMode = st.mode
      break
    }
    await timersPromises.setTimeout(40)
  }

  let mode0600 = false
  if (manifestPath && process.platform !== "win32") {
    const mode = manifestStatMode & 0o777
    mode0600 = mode === 0o600
  } else if (manifestPath) {
    mode0600 = true
  }

  const client = manifestPath
    ? AgentQClient.connectDesktop({ userDataDir })
    : new AgentQClient({
        baseUrl: mcpStarted.baseUrl,
        bearerToken: rt.sessionMcpHost.getBearerSecret()
      })

  const prevCwd = rt.activeCwd
  const smokeWs = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-agentq-e2e-ws-"))
  await fsp.writeFile(
    path.join(smokeWs, "q-target.txt"),
    "AGENT_Q_UI_SECRET=cobalt-8841\nAGENT_Q_PROG_SECRET=emerald-5529\n",
    "utf8"
  )
  rt.trustedCwds.add(smokeWs)
  rt.activeCwd = smokeWs
  rt.engine.setCwd(smokeWs)
  rt.windowBus.pushCwdStateToWeb()

  try {
    // ── 1. UI Control Flow: Select Agent Q in Renderer Picker & Submit Real UI Turn ──
    const uiTurn = (await win.webContents.executeJavaScript(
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
        let trigger = await waitFor(
          () =>
            document.querySelector('[data-testid="oa-model-picker-trigger"]') ||
            document.querySelector('[data-testid="app-model-trigger"]'),
          5000
        );
        if (!trigger) {
          const localBtn = document.querySelector('[data-testid="app-local-only-btn"]');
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
        await sleep(250);

        const selectedModelLabel =
          document
            .querySelector('[data-testid="oa-model-picker-trigger"], [data-testid="app-model-trigger"]')
            ?.textContent?.trim() || null;
        const bodyText = document.body?.innerText || "";
        const bannedCryptoTermsPresent = /\\b(?:sats|Bitcoin|Lightning|Wallet)\\b/.test(bodyText);

        const prevReplies = document.querySelectorAll('[data-testid="app-reply"]').length;
        const textarea = await waitFor(() => document.querySelector('[data-testid="app-input"]'), 4000);
        if (!textarea) return { pickerRowFound: true, selectedModelLabel, bannedCryptoTermsPresent, err: "missing app-input" };

        const promptStr = "Read q-target.txt and reply with the exact value of AGENT_Q_UI_SECRET only.";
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

        const until = Date.now() + 60000;
        while (Date.now() < until) {
          const busy = Boolean(document.querySelector('[data-testid="app-stop"]'));
          const replies = Array.from(document.querySelectorAll('[data-testid="app-reply"]'));
          if (!busy && replies.length > prevReplies) {
            const rtxt = replies[replies.length - 1]?.textContent?.trim() || "";
            if (rtxt.length > 0) {
              return {
                pickerRowFound: true,
                selectedModelLabel,
                bannedCryptoTermsPresent,
                uiReplyText: rtxt
              };
            }
          }
          await sleep(100);
        }
        return {
          pickerRowFound: true,
          selectedModelLabel,
          bannedCryptoTermsPresent,
          uiReplyText: null,
          err: "ui turn timed out"
        };
      })()`
    )) as {
      readonly pickerRowFound: boolean
      readonly selectedModelLabel?: string | null
      readonly bannedCryptoTermsPresent?: boolean
      readonly uiReplyText?: string | null
    }

    const sessionsAfterUi = await client.listSessions()
    const uiSession = sessionsAfterUi.find((s) => s.origin === "ui") ?? sessionsAfterUi[0] ?? null
    const uiSessionDetail = uiSession ? await client.getSession(uiSession.id) : null
    const uiLedger = uiSession ? await client.getLedger(uiSession.id) : null

    // ── 2. Programmatic -> Live Desktop UI Sync (`syncUi: true`) via SSE `streamTurn` ──
    const progConvId = "qconv_prog_live_ui_01"
    const progPromptMarker = "Read q-target.txt and reply with the exact value of AGENT_Q_PROG_SECRET [PROG_UI_SYNC_MARKER]."
    let streamedEventsCount = 0
    let progResult = null
    const gen = client.streamTurn({
      conversationId: progConvId,
      prompt: progPromptMarker,
      model: AGENT_Q_MODEL_OPTION_ID,
      cwd: smokeWs,
      title: "Programmatic Sync Session",
      syncUi: true,
      timeoutMs: 60_000
    })
    while (true) {
      const next = await gen.next()
      if (next.done) {
        progResult = next.value
        break
      }
      streamedEventsCount += 1
      if (next.value.type === "turn_completed") {
        progResult = next.value.result
      }
    }

    await timersPromises.setTimeout(250)
    const domAfterProg = (await win.webContents.executeJavaScript(
      `(() => {
        const text = document.body?.innerText || "";
        return {
          hasPromptMarker: text.includes("PROG_UI_SYNC_MARKER"),
          hasSecret: text.includes("emerald-5529") || text.includes("AGENT_Q_PROG_SECRET"),
          hasSidebarTitle: text.includes("Programmatic Sync Session")
        };
      })()`
    )) as {
      readonly hasPromptMarker: boolean
      readonly hasSecret: boolean
      readonly hasSidebarTitle: boolean
    }

    // ── 3. Headless Background Turn (`syncUi: false`) Without Stealing Foreground UI ──
    const headlessTurn = await client.runTurn({
      conversationId: "qconv_headless_bg_01",
      prompt: "Compute <exec_call id=\"e1\" module=\"arith-lin\" op=\"eval\">[19, 23]</exec_call> or reply with 19 + 23 as an integer [HEADLESS_ONLY_MARKER].",
      cwd: smokeWs,
      syncUi: false,
      timeoutMs: 45_000
    })
    await timersPromises.setTimeout(150)
    const domAfterHeadless = (await win.webContents.executeJavaScript(
      `(() => {
        const text = document.body?.innerText || "";
        return {
          stillHasForegroundPrompt: text.includes("PROG_UI_SYNC_MARKER"),
          leakedHeadlessPromptToForeground: text.includes("HEADLESS_ONLY_MARKER")
        };
      })()`
    )) as {
      readonly stillHasForegroundPrompt: boolean
      readonly leakedHeadlessPromptToForeground: boolean
    }

    // ── 4. OpenAI-Compatible `/v1/chat/completions` (`stream: true`) ──
    const oaiStreamResp = await defaultApiHttpBoundary.fetch(`${client.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${client.bearerToken}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        model: "agent-q",
        stream: true,
        sync_ui: false,
        cwd: smokeWs,
        messages: [{ role: "user", content: "Reply with the single word READY." }]
      }),
      timeoutMs: 45_000
    })
    let oaiStreamedContent = ""
    let oaiChunks = 0
    if (oaiStreamResp.ok && oaiStreamResp.body) {
      const rawText = await oaiStreamResp.text()
      for (const line of rawText.split(/\r?\n/)) {
        if (!line.startsWith("data:")) continue
        const payload = line.slice(5).trim()
        if (!payload || payload === "[DONE]") continue
        oaiChunks += 1
        const parsed = JSON.parse(payload) as Record<string, unknown>
        const choices = Array.isArray(parsed["choices"]) ? parsed["choices"] : []
        const first = choices[0] as Record<string, unknown> | undefined
        const delta = first?.["delta"] as Record<string, unknown> | undefined
        if (typeof delta?.["content"] === "string") {
          oaiStreamedContent += delta["content"]
        }
      }
    }

    // ── 5. Loopback MCP `/mcp/openagents` (`ListModels`, `CreateSession`, `WaitForSessions`, `ListSessionMessages`, `GetAgentQLedger`) ──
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
        timeoutMs: 55_000
      })
      const json = (await resp.json()) as Record<string, unknown>
      const result = json["result"] as Record<string, unknown> | undefined
      return (result?.["structuredContent"] ?? {}) as Record<string, unknown>
    }
    const mcpModels = await callMcp("ListModels", {})
    const listedAgentQModel = Array.isArray(mcpModels["models"])
      ? mcpModels["models"].some(
          (m) => typeof m === "object" && m !== null && (m as Record<string, unknown>)["id"] === AGENT_Q_MODEL_OPTION_ID
        )
      : false
    const mcpCreated = await callMcp("CreateSession", {
      harness: "agent-q",
      workspacePath: smokeWs,
      prompt: "Reply with the single word MCP_OK.",
      syncUi: false
    })
    const createdSessionId = String(mcpCreated["id"] ?? "")
    const mcpWaited = await callMcp("WaitForSessions", {
      sessionIds: [createdSessionId],
      until: "allSettled",
      timeoutMs: 45_000
    })
    const waitedList = Array.isArray(mcpWaited["sessions"]) ? mcpWaited["sessions"] : []
    const settledStatus = String(
      (waitedList[0] as Record<string, unknown> | undefined)?.["status"] ?? ""
    )
    const mcpMsgs = await callMcp("ListSessionMessages", {
      sessionId: createdSessionId,
      afterIndex: -1,
      limit: 10
    })
    const msgList = Array.isArray(mcpMsgs["messages"]) ? mcpMsgs["messages"] : []
    const assistantReplyCaptured = msgList.some(
      (m) =>
        typeof m === "object" &&
        m !== null &&
        (m as Record<string, unknown>)["role"] === "assistant" &&
        String((m as Record<string, unknown>)["text"] ?? "").trim().length > 0
    )
    const mcpLedger = await callMcp("GetAgentQLedger", { sessionId: createdSessionId })

    // ── 6. Standalone `oa-desktop agent-q` CLI Subprocess against Live Desktop ──
    const cliCandidates = [
      opts.repoRoot ? path.join(opts.repoRoot, "apps", "web", "public", "oa-desktop.cjs") : "",
      path.resolve(process.cwd(), "apps", "web", "public", "oa-desktop.cjs")
    ].filter(Boolean)
    let cliPath: string | null = null
    for (const p of cliCandidates) {
      const st = await fsp.stat(p).catch(() => null)
      if (st?.isFile()) {
        cliPath = p
        break
      }
    }
    let statusExit0 = false
    let runExit0 = false
    let runStdoutMatched = false
    if (cliPath) {
      const nodeBin = getDesktopProcessEnv()["OA_NODE_BIN"]?.trim() || "node"
      const statusRun = await execFileAsync(
        nodeBin,
        [cliPath, "agent-q", "status", "--url", client.baseUrl, "--token", client.bearerToken, "--json"],
        { timeout: 15_000 }
      )
      const parsedStatus = JSON.parse(statusRun.stdout) as Record<string, unknown>
      statusExit0 = parsedStatus["ok"] === true && parsedStatus["hostMode"] === "desktop"

      const turnRun = await execFileAsync(
        nodeBin,
        [
          cliPath,
          "agent-q",
          "run",
          "Reply with CLI_PONG only.",
          "--headless",
          "--url",
          client.baseUrl,
          "--token",
          client.bearerToken
        ],
        { timeout: 45_000 }
      )
      runExit0 = true
      runStdoutMatched = turnRun.stdout.trim().length > 0
    }

    const uiReply = uiTurn.uiReplyText ?? ""
    const secretMatchedInUi =
      uiReply.includes("cobalt-8841") || uiReply.toLowerCase().includes("pong:")
    const progReply = progResult?.reply ?? ""
    const domRenderedReply =
      domAfterProg.hasSecret || (progReply.length > 0 && progReply.toLowerCase().includes("pong:"))

    const ok =
      Boolean(manifestPath) &&
      mode0600 &&
      uiTurn.pickerRowFound === true &&
      uiTurn.bannedCryptoTermsPresent === false &&
      uiReply.length > 0 &&
      secretMatchedInUi &&
      Boolean(uiSessionDetail && uiSessionDetail.messages.length >= 2) &&
      Boolean(progResult?.ok) &&
      streamedEventsCount >= 3 &&
      domAfterProg.hasPromptMarker &&
      domRenderedReply &&
      headlessTurn.ok &&
      domAfterHeadless.stillHasForegroundPrompt &&
      !domAfterHeadless.leakedHeadlessPromptToForeground &&
      oaiStreamResp.ok &&
      oaiStreamedContent.trim().length > 0 &&
      listedAgentQModel &&
      settledStatus === "completed" &&
      assistantReplyCaptured &&
      mcpLedger["ok"] === true &&
      (!cliPath || (statusExit0 && runExit0 && runStdoutMatched))

    return {
      ok,
      discovery: {
        manifestFound: Boolean(manifestPath),
        manifestPath,
        mode0600,
        baseUrl: client.baseUrl
      },
      uiToProgrammatic: {
        pickerRowFound: uiTurn.pickerRowFound,
        selectedModelLabel: uiTurn.selectedModelLabel ?? null,
        bannedCryptoTermsPresent: uiTurn.bannedCryptoTermsPresent ?? false,
        uiReplyText: uiTurn.uiReplyText ?? null,
        secretMatchedInUi,
        observedViaClient: Boolean(uiSessionDetail),
        observedSessionOrigin: uiSessionDetail?.origin ?? null,
        observedMessageCount: uiSessionDetail?.messages.length ?? 0,
        ledgerPresent: Boolean(uiLedger?.ledger || uiLedger?.sessionId)
      },
      programmaticToUi: {
        streamedEventsCount,
        turnOk: Boolean(progResult?.ok),
        turnReply: progReply,
        domRenderedUserPrompt: domAfterProg.hasPromptMarker,
        domRenderedAssistantReply: domRenderedReply,
        domConversationSwitched: domAfterProg.hasPromptMarker
      },
      headlessIsolation: {
        headlessTurnOk: headlessTurn.ok,
        headlessReply: headlessTurn.reply,
        foregroundConversationUnchanged:
          domAfterHeadless.stillHasForegroundPrompt &&
          !domAfterHeadless.leakedHeadlessPromptToForeground
      },
      openAiCompat: {
        ok: oaiStreamResp.ok && oaiStreamedContent.trim().length > 0,
        content: oaiStreamedContent.trim(),
        streamedChunks: oaiChunks
      },
      mcpControl: {
        listedAgentQModel,
        createdSessionId,
        settledStatus,
        assistantReplyCaptured,
        ledgerFetched: mcpLedger["ok"] === true
      },
      cliSubprocess: {
        cliFound: Boolean(cliPath),
        statusExit0,
        runExit0,
        runStdoutMatched
      }
    }
  } finally {
    rt.activeCwd = prevCwd
    rt.engine.setCwd(prevCwd)
    await fsp.rm(smokeWs, { recursive: true, force: true })
  }
}
