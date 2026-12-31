import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface AcpAgentSpec {
  readonly id: string;
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly candidatePaths: readonly string[];
  readonly supportsEffort: boolean;
  readonly preferredMode?: string;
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
        path.join(home, ".local", "bin", "codex-acp"),
        "/opt/homebrew/bin/codex-acp",
        "/usr/local/bin/codex-acp",
      ],
      supportsEffort: true,
      preferredMode: "bypassPermissions",
    },
  ];
}

export function resolveExecutable(spec: AcpAgentSpec): string | null {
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
