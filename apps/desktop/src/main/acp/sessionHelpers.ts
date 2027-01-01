import type {
  AcpAgentDescriptor,
  AgyQuestionAnswer,
  AgyQuestionRequest,
} from "@openagentsinc/app-contracts";
import { AcpStdioConnection } from "./connection.ts";
import { extractAcpModelsFromSessionResult } from "./parsing.ts";
import { type AcpAgentSpec, resolveAcpLaunchTarget } from "./specs.ts";

/**
 * Tracks unexpected subprocess crashes per agent over a rolling window so a broken
 * external CLI cannot tight-loop respawn.
 */
export class AcpCrashLoopGuard {
  private readonly history = new Map<string, number[]>();
  private readonly crashWindowMs: number;
  private readonly maxCrashesInWindow: number;
  private readonly now: () => number;

  constructor(options: {
    readonly crashWindowMs: number;
    readonly maxCrashesInWindow: number;
    readonly now: () => number;
  }) {
    this.crashWindowMs = options.crashWindowMs;
    this.maxCrashesInWindow = options.maxCrashesInWindow;
    this.now = options.now;
  }

  private prune(agentId: string): number[] {
    const cutoff = this.now() - this.crashWindowMs;
    const recent = (this.history.get(agentId) ?? []).filter((ts) => ts > cutoff);
    if (recent.length > 0) {
      this.history.set(agentId, recent);
    } else {
      this.history.delete(agentId);
    }
    return recent;
  }

  recordUnexpectedCrash(agentId: string): void {
    const recent = this.prune(agentId);
    recent.push(this.now());
    this.history.set(agentId, recent);
  }

  reset(agentId: string): void {
    this.history.delete(agentId);
  }

  getRetryAfterMs(agentId: string): number {
    if (this.maxCrashesInWindow <= 0 || this.crashWindowMs <= 0) return 0;
    const recent = this.prune(agentId);
    if (recent.length < this.maxCrashesInWindow) return 0;
    const oldest = recent[0]!;
    return Math.max(1, oldest + this.crashWindowMs - this.now());
  }
}

export function buildElicitationResponsePayload(
  question: AgyQuestionRequest,
  answer: AgyQuestionAnswer,
): Record<string, unknown> {
  if (answer.cancelled) {
    return { action: "decline" };
  }
  const content: Record<string, unknown> = {};
  for (const q of question.questions) {
    const chosen = answer.answers[q.id] ?? [];
    const other = answer.otherText?.[q.id]?.trim();
    if (q.multiSelect) {
      content[q.id] = chosen;
    } else if (chosen.length > 0) {
      content[q.id] = chosen[0];
    } else if (other && q.options.length === 0) {
      content[q.id] = other;
    }
    if (other && q.options.length > 0) {
      content[`${q.id}_other`] = other;
    }
  }
  return { action: "accept", content };
}

export async function probeAcpAgentSpec(options: {
  readonly spec: AcpAgentSpec;
  readonly binaryPath: string | null;
  readonly customBinaryPath?: string | null | undefined;
  readonly configuredEnvKeys?: readonly string[] | undefined;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly killGraceMs: number;
}): Promise<AcpAgentDescriptor> {
  const { spec, binaryPath, customBinaryPath, configuredEnvKeys, cwd, env, killGraceMs } = options;
  const baseMeta = {
    command: spec.command,
    args: spec.args,
    preferredMode: spec.preferredMode,
    customBinaryPath: customBinaryPath ?? null,
    configuredEnvKeys: configuredEnvKeys ?? [],
  } as const;

  if (!binaryPath) {
    return {
      id: spec.id,
      name: spec.name,
      installed: false,
      ready: false,
      binaryPath: null,
      version: null,
      defaultModel: null,
      models: [],
      supportsEffort: spec.supportsEffort,
      statusDetail: customBinaryPath
        ? "Custom binary path not found or not executable"
        : "Not installed",
      diagnosticError: customBinaryPath
        ? `Configured binary path "${customBinaryPath}" does not exist or is not executable.`
        : null,
      ...baseMeta,
    };
  }

  const launchTarget = resolveAcpLaunchTarget(spec, { binaryPath, env });
  if (!launchTarget) {
    return {
      id: spec.id,
      name: spec.name,
      installed: false,
      ready: false,
      binaryPath: null,
      version: null,
      defaultModel: null,
      models: [],
      supportsEffort: spec.supportsEffort,
      statusDetail: "Not installed",
      diagnosticError: null,
      ...baseMeta,
    };
  }

  const launchEnv: NodeJS.ProcessEnv = launchTarget.envOverrides
    ? { ...env, ...launchTarget.envOverrides }
    : env;

  const conn = new AcpStdioConnection(
    launchTarget.binaryPath,
    launchTarget.args,
    cwd,
    launchEnv,
    {
      killGraceMs,
      transportKind: launchTarget.transportKind,
      serviceName: spec.name,
    },
  );
  try {
    const initRes = await conn.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "openagents-desktop", version: "1.0.0" },
      },
      8000,
    );
    const agentInfo = (initRes.agentInfo ?? {}) as Record<string, unknown>;
    const version = typeof agentInfo.version === "string" ? agentInfo.version : null;

    try {
      const sessionRes = await conn.request("session/new", { cwd, mcpServers: [] }, 10_000);
      const extracted = extractAcpModelsFromSessionResult(sessionRes, spec.id);
      return {
        id: spec.id,
        name: spec.name,
        installed: true,
        ready: true,
        binaryPath,
        version,
        defaultModel: extracted.defaultModel,
        models: extracted.models,
        supportsEffort: extracted.supportsEffort || spec.supportsEffort,
        statusDetail:
          extracted.models.length > 0 ? `Ready · ${extracted.models.length} models` : "Ready",
        diagnosticError: null,
        transportKind: launchTarget.transportKind,
        ...baseMeta,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Authentication required";
      const firstLine = (msg.split("\n")[0] ?? "").trim().replace(/[:\s-]+$/, "");
      const shortMsg = firstLine.slice(0, 72) || "Authentication required";
      return {
        id: spec.id,
        name: spec.name,
        installed: true,
        ready: false,
        binaryPath,
        version,
        defaultModel: null,
        models: [],
        supportsEffort: spec.supportsEffort,
        statusDetail: shortMsg,
        diagnosticError: msg.slice(0, 2000),
        transportKind: launchTarget.transportKind,
        ...baseMeta,
      };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not connect to agent";
    const firstLine = (msg.split("\n")[0] ?? "").trim().replace(/[:\s-]+$/, "");
    const shortMsg = firstLine.slice(0, 72) || "Could not connect to agent";
    return {
      id: spec.id,
      name: spec.name,
      installed: true,
      ready: false,
      binaryPath,
      version: null,
      defaultModel: null,
      models: [],
      supportsEffort: spec.supportsEffort,
      statusDetail: shortMsg,
      diagnosticError: msg.slice(0, 2000),
      transportKind: launchTarget.transportKind,
      ...baseMeta,
    };
  } finally {
    conn.dispose();
  }
}
