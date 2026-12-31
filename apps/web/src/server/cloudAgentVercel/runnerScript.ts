/**
 * Generates the self-contained Node.js coding loop runner (`/vercel/sandbox/.oa-runner/runner.mjs`)
 * that executes autonomously inside each persistent Vercel Sandbox.
 *
 * Captures rich Antigravity `stream-json` events into the exact same `AgyToolCallInfo`,
 * `AgyPlanStep`, `thought`, `focus`, and streaming prose structures rendered by Desktop's
 * `AssistantTimelineRow` (`TimelineMessages.tsx`) and Mobile's `CloudAgentThreadScreen`.
 */
export function buildSandboxRunnerScript(): string {
  return `#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const RUNNER_DIR = path.resolve("/vercel/sandbox/.oa-runner");
const QUEUE_DIR = path.join(RUNNER_DIR, "queue");
const STATE_PATH = path.join(RUNNER_DIR, "state.json");
const PID_PATH = path.join(RUNNER_DIR, "runner.pid");
const STOP_SIGNAL = path.join(RUNNER_DIR, "stop.signal");
const INTERRUPT_SIGNAL = path.join(RUNNER_DIR, "interrupt.signal");
const LOG_PATH = path.join(RUNNER_DIR, "runner.log");

fs.mkdirSync(QUEUE_DIR, { recursive: true });
fs.writeFileSync(PID_PATH, String(process.pid), "utf8");

function log(msg) {
  const line = "[" + new Date().toISOString() + "] " + msg + "\\n";
  try { fs.appendFileSync(LOG_PATH, line, "utf8"); } catch {}
}

function readState() {
  return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
}

function writeState(next) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(next, null, 2), "utf8");
}

function resolveAgyBin() {
  const home = os.homedir();
  const candidates = [
    path.join(home, ".local", "bin", "agy"),
    "/root/.local/bin/agy",
    "/home/vercel-sandbox/.local/bin/agy",
    "/usr/local/bin/agy",
    "agy",
  ];
  for (const c of candidates) {
    if (c === "agy") return c;
    try { fs.accessSync(c, fs.constants.X_OK); return c; } catch {}
  }
  return "agy";
}

function collectGitSummary(workspaceDir) {
  try {
    if (!fs.existsSync(path.join(workspaceDir, ".git"))) return null;
    let branch = null;
    try {
      branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
        cwd: workspaceDir, encoding: "utf8", timeout: 4000,
      }).trim() || null;
    } catch {}
    const statusShort = execFileSync("git", ["status", "--short"], {
      cwd: workspaceDir, encoding: "utf8", timeout: 5000,
    }).trim();
    const lines = statusShort ? statusShort.split(/\\r?\\n/).filter(Boolean) : [];
    let diffPreview = "";
    try {
      diffPreview = execFileSync("git", ["diff", "--stat"], {
        cwd: workspaceDir, encoding: "utf8", timeout: 5000,
      }).trim().slice(0, 4000);
    } catch {}
    return {
      branch,
      statusShort: statusShort.slice(0, 4000),
      changedFiles: lines.length,
      diffPreview,
      updatedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

async function postSync(state, payload) {
  if (!state.syncUrl || !state.runnerToken) return;
  try {
    const res = await fetch(state.syncUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + state.runnerToken,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) log("runner-sync HTTP " + res.status);
  } catch (err) {
    log("runner-sync failed: " + (err && err.message ? err.message : String(err)));
  }
}

function consumeSignal(filePath) {
  if (fs.existsSync(filePath)) {
    try { fs.unlinkSync(filePath); } catch {}
    return true;
  }
  return false;
}

function nextQueuedPrompt() {
  let entries = [];
  try {
    entries = fs.readdirSync(QUEUE_DIR).filter((f) => f.endsWith(".json")).sort();
  } catch { return null; }
  if (entries.length === 0) return null;
  const full = path.join(QUEUE_DIR, entries[0]);
  try {
    const raw = fs.readFileSync(full, "utf8");
    fs.unlinkSync(full);
    return JSON.parse(raw);
  } catch (err) {
    log("failed to read queue item " + full + ": " + String(err));
    try { fs.unlinkSync(full); } catch {}
    return null;
  }
}

function classifyToolKind(toolName) {
  const n = String(toolName || "").toLowerCase();
  if (n.includes("run_command") || n.includes("shell") || n.includes("bash") || n.includes("terminal") || n.includes("exec")) return "execute";
  if (n.includes("read") || n.includes("view") || n.includes("list_dir")) return "read";
  if (n.includes("edit") || n.includes("write") || n.includes("replace") || n.includes("sed")) return "edit";
  if (n.includes("grep") || n.includes("find") || n.includes("search")) return "search";
  if (n.includes("fetch") || n.includes("url") || n.includes("web") || n.includes("browser")) return "fetch";
  if (n.includes("delete") || n.includes("remove")) return "delete";
  return "other";
}

function shortenPath(rawPath, workspaceDir) {
  if (typeof rawPath !== "string" || !rawPath.trim()) return undefined;
  const p = rawPath.trim();
  if (workspaceDir && p.startsWith(workspaceDir + "/")) {
    return p.slice(workspaceDir.length + 1);
  }
  if (p.startsWith("/vercel/sandbox/workspace/")) {
    return p.slice("/vercel/sandbox/workspace/".length);
  }
  return p;
}

function extractToolDetails(step, workspaceDir) {
  const info = (step && typeof step.tool_info === "object" && step.tool_info) ? step.tool_info : {};
  const params = (info && typeof info.parameters === "object" && info.parameters) ? info.parameters : {};
  const name = typeof step.tool_name === "string"
    ? step.tool_name
    : typeof info.name === "string"
      ? info.name
      : typeof step.tool === "string"
        ? step.tool
        : "tool";
  const kind = classifyToolKind(name);
  const stepState = String(step.state || "ACTIVE").toUpperCase();

  let status = "in_progress";
  if (stepState === "DONE" || stepState === "COMPLETED") status = "completed";
  else if (stepState === "ERROR" || stepState === "FAILED") status = "failed";
  else if (stepState === "CANCELLED" || stepState === "CANCELED") status = "cancelled";

  const command =
    typeof params.CommandLine === "string" ? params.CommandLine
    : typeof params.command === "string" ? params.command
    : typeof params.cmd === "string" ? params.cmd
    : undefined;

  const rawTarget =
    typeof params.Path === "string" ? params.Path
    : typeof params.TargetFile === "string" ? params.TargetFile
    : typeof params.path === "string" ? params.path
    : typeof params.SearchPath === "string" ? params.SearchPath
    : typeof params.DirectoryPath === "string" ? params.DirectoryPath
    : typeof params.Url === "string" ? params.Url
    : typeof params.Query === "string" ? params.Query
    : typeof params.Pattern === "string" ? params.Pattern
    : undefined;
  const target = shortenPath(rawTarget, workspaceDir);

  let title =
    typeof params.toolSummary === "string" && params.toolSummary.trim()
      ? params.toolSummary.trim()
      : command
        ? command.slice(0, 120)
        : target
          ? target
          : name.replace(/_/g, " ");

  let exitCode = undefined;
  let outputPreview = undefined;
  const rawOut = typeof info.output === "string"
    ? info.output
    : typeof info.result === "string"
      ? info.result
      : undefined;

  if (rawOut) {
    let cleaned = rawOut
      .replace(/^Created At: [^\\n]*\\nCompleted At: [^\\n]*\\n/u, "");
    const exitMatch = cleaned.match(/Command exited with code (-?\\d+)\\./);
    if (exitMatch) {
      exitCode = Number.parseInt(exitMatch[1], 10);
      if (exitCode !== 0 && status === "completed") status = "failed";
      cleaned = cleaned.replace(/^Command exited with code -?\\d+\\.\\s*(?:Command output:\\s*)?/i, "");
    }
    outputPreview = cleaned.trim().slice(0, 3500) || undefined;
  }

  let inputPreview = undefined;
  if (!command && Object.keys(params).length > 0) {
    try {
      inputPreview = JSON.stringify(params).slice(0, 1200);
    } catch {}
  }

  const id = "step_" + String(step.step_index !== undefined ? step.step_index : Date.now());
  return {
    id,
    name,
    kind,
    title,
    status,
    ...(target ? { target } : {}),
    ...(command ? { command } : {}),
    ...(inputPreview ? { inputPreview } : {}),
    ...(outputPreview ? { outputPreview } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    params,
  };
}

function normalizePlanStepStatus(s) {
  const v = String(s || "pending").toLowerCase();
  if (v === "done" || v === "completed") return "completed";
  if (v === "in_progress" || v === "active" || v === "running") return "in_progress";
  if (v === "skipped") return "skipped";
  if (v === "failed" || v === "error") return "failed";
  return "pending";
}

async function runTurn(item) {
  const state = readState();
  const workspaceDir = state.workspaceDir || "/vercel/sandbox/workspace";
  fs.mkdirSync(workspaceDir, { recursive: true });
  const agyBin = resolveAgyBin();
  const model = item.model || state.model || "gemini-4-neon-medium";
  const startedAt = Date.now();
  const assistantMsgId = "asst_" + startedAt.toString(36) + "_" + Math.random().toString(36).slice(2, 6);

  const args = [
    "-p",
    item.prompt,
    "--output-format",
    "stream-json",
    "--dangerously-skip-permissions",
    "--model",
    model,
  ];
  if (state.agyConversationId) {
    args.push("--conversation", state.agyConversationId);
  }

  const home = os.homedir();
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    PATH: [path.join(home, ".local", "bin"), "/usr/local/bin", "/usr/bin", "/bin", process.env.PATH || ""].join(":"),
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    AGY_ACP_FORCE_FILE_STORAGE: "1",
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
    GIT_TERMINAL_PROMPT: "0",
  };

  log("Spawning " + agyBin + " model=" + model + " conv=" + (state.agyConversationId || "new"));

  const toolCallsById = new Map();
  let planSteps = [];
  let focusText = undefined;
  let thoughtText = "";
  let accumulatedText = "";
  let activeActivity = "Starting Antigravity…";

  const buildAssistantMsg = (streaming, extra = {}) => ({
    id: assistantMsgId,
    content: accumulatedText,
    streaming,
    model,
    startedAt,
    ...(extra.durationSeconds !== undefined ? { durationSeconds: extra.durationSeconds } : {}),
    ...(thoughtText ? { thought: thoughtText.slice(-8000) } : {}),
    ...(focusText ? { focus: focusText } : {}),
    ...(activeActivity && streaming ? { activity: activeActivity } : {}),
    ...(toolCallsById.size > 0 ? { toolCalls: Array.from(toolCallsById.values()).slice(-80) } : {}),
    ...(planSteps.length > 0 ? { planSteps } : {}),
    ...(extra.error ? { error: true } : {}),
  });

  await postSync(state, {
    status: "running",
    activeActivity,
    lastError: null,
    assistantMessage: buildAssistantMsg(true),
    events: [{
      kind: "status",
      status: "running",
      label: activeActivity,
      timestamp: new Date().toISOString(),
    }],
  });

  return await new Promise((resolve) => {
    const child = spawn(agyBin, args, {
      cwd: workspaceDir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdoutBuf = "";
    let stderrBuf = "";
    let pendingEvents = [];
    let stoppedByUser = false;
    let interruptedForSteer = false;
    let flushTimer = null;

    const flush = async (extra = {}) => {
      const batch = pendingEvents;
      pendingEvents = [];
      const latestState = readState();
      const durationSeconds = extra.final ? (Date.now() - startedAt) / 1000 : undefined;
      await postSync(latestState, {
        status: extra.status || "running",
        agyConversationId: latestState.agyConversationId || null,
        activeActivity: extra.activeActivity !== undefined ? extra.activeActivity : activeActivity,
        ...(extra.lastError !== undefined ? { lastError: extra.lastError } : {}),
        ...(batch.length > 0 ? { events: batch } : {}),
        assistantMessage: buildAssistantMsg(!extra.final, {
          durationSeconds,
          error: Boolean(extra.error),
        }),
        ...(extra.gitSummary !== undefined ? { gitSummary: extra.gitSummary } : {}),
      });
    };

    const scheduleFlush = (immediate = false) => {
      if (immediate) {
        if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
        void flush();
        return;
      }
      if (flushTimer) return;
      flushTimer = setTimeout(() => {
        flushTimer = null;
        void flush();
      }, 450);
    };

    const signalTimer = setInterval(() => {
      if (consumeSignal(STOP_SIGNAL)) {
        stoppedByUser = true;
        log("Received stop.signal, killing agy pid=" + child.pid);
        try { child.kill("SIGTERM"); } catch {}
        setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 3000);
      } else if (consumeSignal(INTERRUPT_SIGNAL)) {
        interruptedForSteer = true;
        log("Received interrupt.signal for immediate steer, killing agy pid=" + child.pid);
        try { child.kill("SIGTERM"); } catch {}
        setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 3000);
      }
    }, 250);

    const keepaliveTimer = setInterval(() => {
      void postSync(readState(), { action: "keepalive" });
    }, 4 * 60 * 1000);

    const handleLine = (rawLine) => {
      const trimmed = rawLine.trim();
      if (!trimmed || !trimmed.startsWith("{")) return;
      let parsed;
      try { parsed = JSON.parse(trimmed); } catch { return; }
      const eventName = typeof parsed.event === "string" ? parsed.event : "";
      const now = new Date().toISOString();

      if (eventName === "init") {
        const convId =
          typeof parsed.conversation_id === "string"
            ? parsed.conversation_id
            : parsed.init && typeof parsed.init.conversation_id === "string"
              ? parsed.init.conversation_id
              : null;
        if (convId) {
          const cur = readState();
          cur.agyConversationId = convId;
          writeState(cur);
        }
        activeActivity = "Thinking…";
        pendingEvents.push({
          kind: "init",
          ...(convId ? { conversationId: convId } : {}),
          label: "Thinking…",
          timestamp: now,
        });
        scheduleFlush(true);
        return;
      }

      if (eventName === "step_update") {
        const step = parsed.step_update || {};
        const stepType = typeof step.step_type === "string" ? step.step_type : "";
        const stateStr = typeof step.state === "string" ? step.state : "ACTIVE";
        const textDelta = typeof step.text_delta === "string" ? step.text_delta : "";
        const thoughtDelta = typeof step.thought_delta === "string"
          ? step.thought_delta
          : typeof step.thinking_delta === "string"
            ? step.thinking_delta
            : "";

        // Never surface internal system_message / user_input plumbing as fake UI activity.
        if (stepType === "user_input" || stepType === "system_message") {
          return;
        }

        if (thoughtDelta) {
          thoughtText += thoughtDelta;
          activeActivity = "Thinking…";
          pendingEvents.push({ kind: "thought", text: thoughtDelta, label: "Thinking…", timestamp: now });
          scheduleFlush();
          return;
        }

        if (stepType === "thinking" || stepType === "thought") {
          if (typeof step.text === "string" && step.text.trim()) {
            thoughtText = step.text;
          }
          activeActivity = "Thinking…";
          scheduleFlush();
          return;
        }

        if (stepType === "tool" || typeof step.tool_name === "string" || step.tool_info) {
          const detail = extractToolDetails(step, workspaceDir);
          const { params, ...toolCall } = detail;

          // Map update_focus -> live focus banner (don't clutter tool list)
          if (toolCall.name === "update_focus") {
            if (typeof params.focus === "string" && params.focus.trim()) {
              focusText = params.focus.trim();
              activeActivity = focusText;
            }
            scheduleFlush(true);
            return;
          }

          // Map update_steps -> live PlanStepsCard checklist (don't clutter tool list)
          if (toolCall.name === "update_steps" && Array.isArray(params.steps)) {
            planSteps = params.steps
              .filter((s) => s && typeof s.title === "string")
              .map((s) => ({
                title: s.title,
                status: normalizePlanStepStatus(s.status),
              }));
            scheduleFlush(true);
            return;
          }

          const existing = toolCallsById.get(toolCall.id);
          toolCallsById.set(toolCall.id, existing ? { ...existing, ...toolCall } : toolCall);
          activeActivity =
            toolCall.status === "in_progress"
              ? (toolCall.command ? "Running " + toolCall.command.slice(0, 60) : toolCall.title)
              : focusText || "Working…";

          pendingEvents.push({
            kind: "tool",
            toolName: toolCall.name,
            label: toolCall.title,
            state: stateStr,
            timestamp: now,
          });
          scheduleFlush(true);
          return;
        }

        if (textDelta) {
          accumulatedText += textDelta;
          activeActivity = "Writing response…";
          pendingEvents.push({ kind: "delta", text: textDelta, messageId: assistantMsgId, timestamp: now });
          scheduleFlush();
          return;
        }
        return;
      }

      if (eventName === "result") {
        const resObj = parsed.result || {};
        const convId =
          typeof resObj.conversation_id === "string"
            ? resObj.conversation_id
            : typeof parsed.conversation_id === "string"
              ? parsed.conversation_id
              : null;
        if (convId) {
          const cur = readState();
          cur.agyConversationId = convId;
          writeState(cur);
        }
        if (typeof resObj.response === "string" && resObj.response.length > accumulatedText.length) {
          accumulatedText = resObj.response;
        }
        if (resObj.status && resObj.status !== "SUCCESS" && typeof resObj.error === "string") {
          pendingEvents.push({ kind: "error", text: resObj.error, timestamp: now });
        } else {
          pendingEvents.push({
            kind: "result",
            text: accumulatedText,
            messageId: assistantMsgId,
            ...(convId ? { conversationId: convId } : {}),
            timestamp: now,
          });
        }
      }
    };

    child.stdout.on("data", (chunk) => {
      stdoutBuf += chunk.toString("utf8");
      const lines = stdoutBuf.split("\\n");
      stdoutBuf = lines.pop() || "";
      for (const line of lines) handleLine(line);
    });

    child.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString("utf8");
      if (stderrBuf.length > 8000) stderrBuf = stderrBuf.slice(-8000);
    });

    child.on("close", async (code, signal) => {
      clearInterval(keepaliveTimer);
      clearInterval(signalTimer);
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      if (stdoutBuf.trim()) handleLine(stdoutBuf);

      // Mark any still-running tool calls completed/cancelled on exit.
      for (const [k, tc] of toolCallsById.entries()) {
        if (tc.status === "in_progress" || tc.status === "pending") {
          toolCallsById.set(k, {
            ...tc,
            status: stoppedByUser || interruptedForSteer ? "cancelled" : code === 0 ? "completed" : "failed",
          });
        }
      }

      const gitSummary = collectGitSummary(workspaceDir);
      const now = new Date().toISOString();

      if (stoppedByUser) {
        pendingEvents.push({ kind: "turn_done", status: "ready", label: "Stopped by user", timestamp: now });
        await flush({ status: "ready", activeActivity: null, final: true, gitSummary });
        resolve();
        return;
      }

      if (interruptedForSteer) {
        pendingEvents.push({ kind: "turn_done", status: "running", label: "Interrupted for new steer", timestamp: now });
        await flush({ status: "running", activeActivity: "Applying steer…", final: true, gitSummary });
        resolve();
        return;
      }

      if (code !== 0) {
        const errText = (stderrBuf.trim() || "agy exited with code " + String(code) + (signal ? " (" + signal + ")" : "")).slice(0, 1000);
        log("Turn failed: " + errText);
        if (!accumulatedText) accumulatedText = errText;
        pendingEvents.push({ kind: "error", text: errText, status: "error", timestamp: now });
        await flush({
          status: "error",
          activeActivity: null,
          lastError: errText,
          error: true,
          final: true,
          gitSummary,
        });
        resolve();
        return;
      }

      pendingEvents.push({ kind: "turn_done", status: "ready", label: "Turn complete", timestamp: now });
      await flush({
        status: "ready",
        activeActivity: null,
        lastError: null,
        final: true,
        gitSummary,
      });
      resolve();
    });
  });
}

function warmSharedAgyServer() {
  try {
    const agyBin = resolveAgyBin();
    const home = os.homedir();
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      PATH: [path.join(home, ".local", "bin"), "/usr/local/bin", "/usr/bin", "/bin", process.env.PATH || ""].join(":"),
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
      AGY_ACP_FORCE_FILE_STORAGE: "1",
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
      SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
    };
    execFileSync(agyBin, ["server", "start"], {
      env,
      stdio: "ignore",
      timeout: 12000,
    });
    log("Shared agy server started/warm.");
  } catch (err) {
    log("Shared agy server pre-warm skipped: " + (err && err.message ? err.message : String(err)));
  }
}

async function main() {
  const IDLE_SLEEP_MS = 3 * 60 * 1000;
  let lastBusyAt = Date.now();
  log("OpenAgents Cloud Antigravity runner started (pid=" + process.pid + ")");
  warmSharedAgyServer();
  for (;;) {
    consumeSignal(STOP_SIGNAL);
    consumeSignal(INTERRUPT_SIGNAL);
    const item = nextQueuedPrompt();
    if (item && typeof item.prompt === "string" && item.prompt.trim()) {
      try { await runTurn(item); } catch (err) { log("Unhandled turn error: " + String(err)); }
      lastBusyAt = Date.now();
      continue;
    }
    if (Date.now() - lastBusyAt >= IDLE_SLEEP_MS) {
      log("Idle for 3 minutes with empty queue — requesting persistent snapshot sleep.");
      try { await postSync(readState(), { action: "idle-sleep" }); } catch {}
      lastBusyAt = Date.now();
    }
    await new Promise((r) => setTimeout(r, 400));
  }
}

void main();
`;
}
