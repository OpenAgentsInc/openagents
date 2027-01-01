import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AcpTransportKind } from "./connection.ts";

export interface AcpAgentSpec {
  readonly id: string;
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly candidatePaths: readonly string[];
  readonly supportsEffort: boolean;
  readonly preferredMode?: string;
}

export interface ResolvedAcpLaunchTarget {
  readonly binaryPath: string;
  readonly args: readonly string[];
  readonly transportKind: AcpTransportKind;
  readonly envOverrides?: Readonly<Record<string, string>>;
}

export function resolveBundledPsionicAcpWorkerPath(options?: {
  readonly env?: NodeJS.ProcessEnv;
  readonly baseDir?: string;
}): string | null {
  const env = options?.env ?? process.env;
  const override = env.OA_PSIONIC_BUNDLED_ACP_WORKER?.trim();
  if (override) {
    try {
      if (fs.existsSync(override)) return override;
    } catch {
      // Ignore unreadable override.
    }
  }

  const baseDir = options?.baseDir ?? __dirname;
  const candidates = [
    path.resolve(baseDir, "../psionic-acp/index.mjs"),
    path.resolve(baseDir, "../../../dist/psionic-acp/index.mjs"),
    path.resolve(baseDir, "../../dist/psionic-acp/index.mjs"),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

export function resolveBundledPsionicBinDir(options?: {
  readonly env?: NodeJS.ProcessEnv;
  readonly resourcesPath?: string;
  readonly baseDir?: string;
}): string | null {
  const env = options?.env ?? process.env;
  const resourcesPath =
    options?.resourcesPath ??
    (process as NodeJS.Process & { readonly resourcesPath?: string }).resourcesPath;
  const baseDir = options?.baseDir ?? __dirname;

  const candidates = [
    env.OA_PSIONIC_BUNDLED_BIN_DIR?.trim() ?? "",
    resourcesPath ? path.join(resourcesPath, "psionic-bin") : "",
    path.resolve(baseDir, "../../resources/psionic-bin"),
    path.resolve(baseDir, "../../../resources/psionic-bin"),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (fs.statSync(candidate).isDirectory()) {
        return candidate;
      }
    } catch {
      // Ignore absent directory.
    }
  }
  return null;
}

function resolveExplicitPsionicOverride(env: NodeJS.ProcessEnv = process.env): string | null {
  for (const raw of [env.PSIONIC_CODE_BIN?.trim() ?? "", env.PSI_BIN?.trim() ?? ""]) {
    if (!raw) continue;
    try {
      fs.accessSync(raw, fs.constants.X_OK);
      return raw;
    } catch {
      // Try next override.
    }
  }
  return null;
}

export function buildShellEnv(): NodeJS.ProcessEnv {
  const home = os.homedir();
  const extraPaths = [
    path.join(home, ".local", "bin"),
    path.join(home, ".opencode", "bin"),
    path.join(home, ".openagents", "bin"),
    path.join(home, ".nvm", "versions", "node", "v24.13.1", "bin"),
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

export function getAcpAgentSpecs(): readonly AcpAgentSpec[] {
  const home = os.homedir();
  return [
    {
      id: "antigravity",
      name: "Antigravity",
      command: "agy",
      args: ["acp"],
      candidatePaths: [
        process.env.AGY_BIN ?? "",
        path.join(home, ".local", "bin", "agy"),
        "/opt/homebrew/bin/agy",
        "/usr/local/bin/agy",
      ],
      supportsEffort: true,
      preferredMode: "auto",
    },
    {
      id: "psionic",
      name: "Psionic Code",
      command: "psionic-code",
      args: ["acp"],
      candidatePaths: [
        process.env.PSIONIC_CODE_BIN ?? "",
        process.env.PSI_BIN ?? "",
        path.join(home, ".openagents", "bin", "psionic-code"),
        path.join(home, ".openagents", "bin", "psi"),
        path.join(home, ".local", "bin", "psionic-code"),
        path.join(home, ".local", "bin", "psi"),
        "/opt/homebrew/bin/psionic-code",
        "/opt/homebrew/bin/psi",
        "/usr/local/bin/psionic-code",
        "/usr/local/bin/psi",
      ],
      supportsEffort: true,
      preferredMode: "bypassPermissions",
    },
    {
      id: "opencode",
      name: "OpenCode",
      command: "opencode",
      args: ["acp"],
      candidatePaths: [
        path.join(home, ".opencode", "bin", "opencode"),
        path.join(home, ".local", "bin", "opencode"),
        "/opt/homebrew/bin/opencode",
        "/usr/local/bin/opencode",
      ],
      supportsEffort: false,
      preferredMode: "build",
    },
    {
      id: "droid",
      name: "Factory Droid",
      command: "droid",
      args: ["exec", "--output-format", "acp"],
      candidatePaths: [
        path.join(home, ".local", "bin", "droid"),
        "/opt/homebrew/bin/droid",
        "/usr/local/bin/droid",
      ],
      supportsEffort: false,
    },
    {
      id: "claude",
      name: "Claude Code",
      command: "claude-agent-acp",
      args: [],
      candidatePaths: [
        path.join(home, ".openagents", "bin", "claude-agent-acp"),
        path.join(home, ".local", "bin", "claude-agent-acp"),
        "/opt/homebrew/bin/claude-agent-acp",
        "/usr/local/bin/claude-agent-acp",
      ],
      supportsEffort: true,
      preferredMode: "bypassPermissions",
    },
    {
      id: "codex",
      name: "Codex",
      command: "codex-acp",
      args: [],
      candidatePaths: [
        path.join(home, ".openagents", "bin", "codex-acp"),
        path.join(home, ".local", "bin", "codex-acp"),
        "/opt/homebrew/bin/codex-acp",
        "/usr/local/bin/codex-acp",
      ],
      supportsEffort: true,
      preferredMode: "bypassPermissions",
    },
    {
      id: "maple",
      name: "Maple",
      command: "maple-agent",
      args: ["acp"],
      candidatePaths: [
        process.env.MAPLE_AGENT_BIN ?? "",
        path.join(home, ".openagents", "bin", "maple-agent"),
        path.join(home, ".local", "bin", "maple-agent"),
        "/opt/homebrew/bin/maple-agent",
        "/usr/local/bin/maple-agent",
        "/Applications/Maple Work.app/Contents/MacOS/maple-agent",
        path.join(home, "Applications", "Maple Work.app", "Contents", "MacOS", "maple-agent"),
        "/Applications/Maple Work Dev.app/Contents/MacOS/maple-agent",
        "/Applications/Maple Agent.app/Contents/MacOS/maple-agent",
        path.join(home, ".local", "maple-agent.app", "AppRun"),
      ],
      supportsEffort: true,
    },
  ];
}

export function resolveExecutable(spec: AcpAgentSpec): string | null {
  if (spec.id === "psionic") {
    const explicitOverride = resolveExplicitPsionicOverride(process.env);
    if (explicitOverride) return explicitOverride;

    const bundledWorker = resolveBundledPsionicAcpWorkerPath();
    if (bundledWorker) return bundledWorker;
  }

  for (const candidate of spec.candidatePaths) {
    if (!candidate) continue;
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Try next candidate.
    }
  }
  const pathEnv = buildShellEnv().PATH ?? "";
  for (const dir of pathEnv.split(":").filter(Boolean)) {
    const candidate = path.join(dir, spec.command);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Continue search.
    }
  }
  return null;
}

export function resolveAcpLaunchTarget(
  spec: AcpAgentSpec,
  options?: {
    readonly binaryPath?: string | null;
    readonly env?: NodeJS.ProcessEnv;
    readonly resourcesPath?: string;
    readonly baseDir?: string;
  },
): ResolvedAcpLaunchTarget | null {
  const env = options?.env ?? process.env;
  const binaryPath =
    options && "binaryPath" in options ? (options.binaryPath ?? null) : resolveExecutable(spec);
  if (!binaryPath) return null;

  if (spec.id === "psionic") {
    const explicitOverride = resolveExplicitPsionicOverride(env);
    const isExplicitExternal = Boolean(explicitOverride && binaryPath === explicitOverride);
    const bundledWorker = resolveBundledPsionicAcpWorkerPath({ env, baseDir: options?.baseDir });
    const isBundledWorker =
      !isExplicitExternal &&
      ((bundledWorker !== null && path.resolve(binaryPath) === path.resolve(bundledWorker)) ||
        binaryPath.endsWith(".mjs"));

    if (isBundledWorker) {
      const bundledBinDir = resolveBundledPsionicBinDir({
        env,
        resourcesPath: options?.resourcesPath,
        baseDir: options?.baseDir,
      });
      const envOverrides: Record<string, string> = {
        OA_WALLET_DISABLE_KEYCHAIN: "1",
        ...(bundledBinDir ? { OA_PSIONIC_BUNDLED_BIN_DIR: bundledBinDir } : {}),
      };
      return {
        binaryPath,
        args: [],
        transportKind: "utility-process",
        envOverrides,
      };
    }
  }

  return {
    binaryPath,
    args: spec.args,
    transportKind: "stdio",
  };
}
