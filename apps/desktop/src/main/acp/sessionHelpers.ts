import { execFile } from "node:child_process";
import type {
  AcpAgentDescriptor,
  AgyQuestionAnswer,
  AgyQuestionRequest,
  AntigravityAccountProfile,
} from "@openagentsinc/app-contracts";
import { AcpStdioConnection } from "./connection.ts";
import { extractAcpModelsFromSessionResult } from "./parsing.ts";
import { type AcpAgentSpec, isAntigravityAgentId, resolveAcpLaunchTarget } from "./specs.ts";

export interface AgyAccountIdentity {
  readonly accountEmail: string | null;
  readonly accountPlan: string | null;
}

export function parseAgyLoginStatusOutput(raw: string): AgyAccountIdentity {
  const line = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.toLowerCase().startsWith("signed in as "));
  if (!line) {
    return { accountEmail: null, accountPlan: null };
  }
  const withPlan = line.match(/^signed in as\s+([^\s(]+)\s*\((.+)\)\.?\s*$/i);
  if (withPlan && withPlan[1]) {
    return {
      accountEmail: withPlan[1].replace(/\.$/, "").trim(),
      accountPlan: (withPlan[2] ?? "").trim() || null,
    };
  }
  const emailOnly = line.match(/^signed in as\s+([^\s]+)/i);
  return {
    accountEmail: emailOnly?.[1]?.replace(/\.$/, "").trim() || null,
    accountPlan: null,
  };
}

function probeAgyAccountIdentity(
  binaryPath: string,
  env: NodeJS.ProcessEnv,
): Promise<AgyAccountIdentity> {
  return new Promise((resolve) => {
    execFile(
      binaryPath,
      ["login", "--status"],
      {
        timeout: 3500,
        env: {
          ...env,
          SSH_CONNECTION: "1",
          AGY_CLI_DISABLE_AUTO_UPDATE: "true",
        },
      },
      (err, stdout) => {
        if (err) {
          resolve({ accountEmail: null, accountPlan: null });
          return;
        }
        resolve(parseAgyLoginStatusOutput(String(stdout ?? "")));
      },
    );
  });
}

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
  readonly antigravityProfile?: AntigravityAccountProfile | undefined;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly killGraceMs: number;
}): Promise<AcpAgentDescriptor> {
  const {
    spec,
    binaryPath,
    customBinaryPath,
    configuredEnvKeys,
    antigravityProfile,
    cwd,
    env,
    killGraceMs,
  } = options;
  const baseMeta = {
    command: spec.command,
    args: spec.args,
    preferredMode: spec.preferredMode,
    customBinaryPath: customBinaryPath ?? null,
    configuredEnvKeys: configuredEnvKeys ?? [],
    ...(antigravityProfile ? { antigravityProfile } : {}),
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

  const identityPromise: Promise<AgyAccountIdentity> = isAntigravityAgentId(spec.id)
    ? probeAgyAccountIdentity(launchTarget.binaryPath, launchEnv)
    : Promise.resolve({ accountEmail: null, accountPlan: null });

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
      const [sessionRes, identity] = await Promise.all([
        conn.request("session/new", { cwd, mcpServers: [] }, 10_000),
        identityPromise,
      ]);
      const extracted = extractAcpModelsFromSessionResult(sessionRes, spec.id);
      const countText =
        extracted.models.length > 0 ? `${extracted.models.length} models` : null;
      const statusDetail = identity.accountEmail
        ? countText
          ? `${identity.accountEmail} · ${countText}`
          : `Ready · ${identity.accountEmail}`
        : countText
          ? `Ready · ${countText}`
          : "Ready";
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
        statusDetail,
        diagnosticError: null,
        transportKind: launchTarget.transportKind,
        ...(identity.accountEmail ? { accountEmail: identity.accountEmail } : {}),
        ...(identity.accountPlan ? { accountPlan: identity.accountPlan } : {}),
        ...baseMeta,
      };
    } catch (err) {
      const identity = await identityPromise;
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
        ...(identity.accountEmail ? { accountEmail: identity.accountEmail } : {}),
        ...(identity.accountPlan ? { accountPlan: identity.accountPlan } : {}),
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
