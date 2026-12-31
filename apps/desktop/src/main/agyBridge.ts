import { type ChildProcess, execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AgyModelInfo,
  AgyStatus,
  AgyStreamEvent,
  AgyTurnRequest,
} from "@openagentsinc/app-contracts";

function buildShellEnv(): NodeJS.ProcessEnv {
  const home = os.homedir();
  const extraPaths = [
    path.join(home, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ];
  const current = process.env.PATH ?? "";
  const merged = Array.from(new Set([...extraPaths, ...current.split(":").filter(Boolean)])).join(
    ":",
  );
  return {
    ...process.env,
    PATH: merged,
  };
}

export function resolveAgyBinary(): string | null {
  const home = os.homedir();
  const candidates = [
    process.env.AGY_BIN,
    path.join(home, ".local", "bin", "agy"),
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy",
  ].filter((p): p is string => typeof p === "string" && p.length > 0);

  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Try next location.
    }
  }
  return null;
}

export function parseAgyModelsOutput(stdout: string): AgyModelInfo[] {
  const models: AgyModelInfo[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("Fetching")) continue;
    const tabIdx = line.indexOf("\t");
    if (tabIdx > 0) {
      const id = line.slice(0, tabIdx).trim();
      const label = line.slice(tabIdx + 1).trim();
      if (id) models.push({ id, label: label || id });
      continue;
    }
    const match = line.match(/^([a-z0-9._-]+)\s{2,}(.+)$/i);
    if (match && match[1]) {
      models.push({ id: match[1].trim(), label: (match[2] ?? match[1]).trim() });
    }
  }
  return models;
}

function formatStepActivityLabel(stepType: string, step: Record<string, unknown>): string {
  const toolName =
    typeof step.tool_name === "string"
      ? step.tool_name
      : typeof step.tool === "string"
        ? step.tool
        : undefined;
  if (toolName) return `Running ${toolName}…`;
  if (stepType === "thinking" || stepType === "thought") return "Thinking…";
  if (stepType === "agent_response") return "Responding…";
  if (stepType === "user_input") return "Sent prompt";
  return stepType.replace(/_/g, " ");
}

export function parseAgyStreamLine(
  line: string,
  runId: string,
  threadId: string,
): AgyStreamEvent | null {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith("{")) return null;

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }

  const eventName = typeof parsed.event === "string" ? parsed.event : "";

  if (eventName === "init") {
    const initObj = (parsed.init ?? {}) as Record<string, unknown>;
    const conversationId =
      typeof parsed.conversation_id === "string"
        ? parsed.conversation_id
        : typeof initObj.conversation_id === "string"
          ? initObj.conversation_id
          : "";
    if (!conversationId) return null;
    return {
      type: "init",
      runId,
      threadId,
      conversationId,
      cwd: typeof initObj.cwd === "string" ? initObj.cwd : undefined,
      permissionMode:
        typeof initObj.permission_mode === "string" ? initObj.permission_mode : undefined,
    };
  }

  if (eventName === "step_update") {
    const step = (parsed.step_update ?? {}) as Record<string, unknown>;
    const stepType = typeof step.step_type === "string" ? step.step_type : "step";
    const state = typeof step.state === "string" ? step.state : "ACTIVE";
    const textDelta = typeof step.text_delta === "string" ? step.text_delta : "";
    if (textDelta.length > 0) {
      return {
        type: "delta",
        runId,
        threadId,
        text: textDelta,
      };
    }
    if (stepType !== "user_input") {
      return {
        type: "activity",
        runId,
        threadId,
        stepType,
        state,
        label: formatStepActivityLabel(stepType, step),
      };
    }
    return null;
  }

  if (eventName === "result") {
    const res = (parsed.result ?? {}) as Record<string, unknown>;
    const conversationId =
      typeof res.conversation_id === "string"
        ? res.conversation_id
        : typeof parsed.conversation_id === "string"
          ? parsed.conversation_id
          : undefined;
    const status = typeof res.status === "string" ? res.status : "SUCCESS";
    if (status !== "SUCCESS" && typeof res.error === "string") {
      return {
        type: "error",
        runId,
        threadId,
        message: res.error,
      };
    }
    return {
      type: "result",
      runId,
      threadId,
      conversationId,
      status,
      response: typeof res.response === "string" ? res.response : undefined,
      durationSeconds:
        typeof res.duration_seconds === "number" ? res.duration_seconds : undefined,
    };
  }

  if (eventName === "error") {
    const message =
      typeof parsed.error === "string"
        ? parsed.error
        : typeof parsed.message === "string"
          ? parsed.message
          : "Antigravity CLI returned an error";
    return {
      type: "error",
      runId,
      threadId,
      message,
    };
  }

  return null;
}

function execFileText(
  file: string,
  args: readonly string[],
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, [...args], { timeout: timeoutMs, env }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error((stderr || err.message || "Command failed").trim()));
        return;
      }
      resolve(String(stdout ?? ""));
    });
  });
}

export class DesktopAgyManager {
  private readonly activeRuns = new Map<string, { proc: ChildProcess; cancelled: boolean }>();
  private cachedModels: AgyModelInfo[] | null = null;
  private readonly env = buildShellEnv();

  resolveDefaultCwd(): string {
    const workDir = path.join(os.homedir(), "work");
    try {
      if (fs.statSync(workDir).isDirectory()) return workDir;
    } catch {
      // Fall back to home directory.
    }
    return os.homedir();
  }

  async getStatus(): Promise<AgyStatus> {
    const binaryPath = resolveAgyBinary();
    const defaultCwd = this.resolveDefaultCwd();
    if (!binaryPath) {
      return {
        installed: false,
        binaryPath: null,
        version: null,
        defaultCwd,
        models: [],
        error: "agy CLI not found in ~/.local/bin or PATH",
      };
    }

    let version: string | null = null;
    try {
      const out = await execFileText(binaryPath, ["--version"], 4000, this.env);
      version = out.trim().split(/\r?\n/)[0] ?? null;
    } catch (err) {
      return {
        installed: true,
        binaryPath,
        version: null,
        defaultCwd,
        models: this.cachedModels ?? [],
        error: err instanceof Error ? err.message : "Failed to query agy version",
      };
    }

    if (!this.cachedModels) {
      try {
        const modelsOut = await execFileText(binaryPath, ["models"], 8000, this.env);
        const parsed = parseAgyModelsOutput(modelsOut);
        if (parsed.length > 0) {
          this.cachedModels = parsed;
        }
      } catch {
        // Non-fatal: CLI still works with default model even if models list times out.
      }
    }

    return {
      installed: true,
      binaryPath,
      version,
      defaultCwd,
      models: this.cachedModels ?? [],
    };
  }

  startTurn(
    req: AgyTurnRequest,
    onEvent: (event: AgyStreamEvent) => void,
  ): { readonly ok: boolean; readonly error?: string } {
    const binaryPath = resolveAgyBinary();
    if (!binaryPath) {
      return { ok: false, error: "agy CLI not found in ~/.local/bin or PATH" };
    }

    const prompt = req.prompt.trim();
    if (!prompt) {
      return { ok: false, error: "Prompt cannot be empty" };
    }

    const args: string[] = [
      "--output-format",
      "stream-json",
      "--dangerously-skip-permissions",
    ];
    if (req.model && req.model.trim().length > 0) {
      args.push("--model", req.model.trim());
    }
    if (req.effort && req.effort.trim().length > 0) {
      args.push("--effort", req.effort.trim());
    }
    if (req.conversationId && req.conversationId.trim().length > 0) {
      args.push("--conversation", req.conversationId.trim());
    }
    args.push(`-p=${prompt}`);

    const cwd = req.cwd && fs.existsSync(req.cwd) ? req.cwd : this.resolveDefaultCwd();

    const proc = spawn(binaryPath, args, {
      cwd,
      env: this.env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const entry = { proc, cancelled: false };
    this.activeRuns.set(req.runId, entry);

    let stdoutBuffer = "";
    let stderrBuffer = "";

    proc.stdout?.on("data", (chunk: Buffer) => {
      stdoutBuffer += chunk.toString("utf8");
      let newlineIdx = stdoutBuffer.indexOf("\n");
      while (newlineIdx !== -1) {
        const line = stdoutBuffer.slice(0, newlineIdx);
        stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
        const event = parseAgyStreamLine(line, req.runId, req.threadId);
        if (event) {
          onEvent(event);
        }
        newlineIdx = stdoutBuffer.indexOf("\n");
      }
    });

    proc.stderr?.on("data", (chunk: Buffer) => {
      stderrBuffer += chunk.toString("utf8");
    });

    proc.on("error", (err) => {
      this.activeRuns.delete(req.runId);
      onEvent({
        type: "error",
        runId: req.runId,
        threadId: req.threadId,
        message: err.message || "Failed to spawn agy CLI",
      });
      onEvent({
        type: "done",
        runId: req.runId,
        threadId: req.threadId,
        exitCode: -1,
        cancelled: entry.cancelled,
      });
    });

    proc.on("close", (code) => {
      if (stdoutBuffer.trim().length > 0) {
        const tailEvent = parseAgyStreamLine(stdoutBuffer, req.runId, req.threadId);
        if (tailEvent) onEvent(tailEvent);
      }
      this.activeRuns.delete(req.runId);
      if (!entry.cancelled && code !== 0 && stderrBuffer.trim().length > 0) {
        onEvent({
          type: "error",
          runId: req.runId,
          threadId: req.threadId,
          message: stderrBuffer.trim(),
        });
      }
      onEvent({
        type: "done",
        runId: req.runId,
        threadId: req.threadId,
        exitCode: code,
        cancelled: entry.cancelled,
      });
    });

    return { ok: true };
  }

  cancelTurn(runId: string): boolean {
    const entry = this.activeRuns.get(runId);
    if (!entry) return false;
    entry.cancelled = true;
    try {
      entry.proc.kill("SIGTERM");
    } catch {
      // Ignore already exited child.
    }
    return true;
  }

  disposeAll(): void {
    for (const entry of this.activeRuns.values()) {
      entry.cancelled = true;
      try {
        entry.proc.kill("SIGTERM");
      } catch {
        // Ignore already exited child.
      }
    }
    this.activeRuns.clear();
  }
}
