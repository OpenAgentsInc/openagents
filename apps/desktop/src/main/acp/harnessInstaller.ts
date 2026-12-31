import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { AcpHarnessInstallProgress } from "@openagentsinc/app-contracts";
import { buildShellEnv } from "./specs.ts";

const execFileAsync = promisify(execFile);

const MAPLE_UPDATES_ORIGIN = "https://updates.maple.ai";
const MAX_MAPLE_ARCHIVE_BYTES = 250 * 1024 * 1024; // 250 MiB
const MAX_SCRIPT_BYTES = 2 * 1024 * 1024; // 2 MiB
const DEFAULT_FETCH_TIMEOUT_MS = 30_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 5 * 60_000;
const MAX_LOG_LINES = 60;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export type InstallableHarnessId =
  | "maple"
  | "codex"
  | "claude"
  | "opencode"
  | "droid"
  | "psionic"
  | "antigravity";

export const INSTALLABLE_HARNESS_IDS: ReadonlySet<string> = new Set<InstallableHarnessId>([
  "maple",
  "codex",
  "claude",
  "opencode",
  "droid",
  "psionic",
  "antigravity",
]);

interface ManagedNpmHarnessSpec {
  readonly kind: "npm";
  readonly displayName: string;
  readonly packageName: string;
  readonly binName: string;
  readonly postInstallHint?: string;
}

interface OfficialScriptHarnessSpec {
  readonly kind: "script";
  readonly displayName: string;
  readonly scriptUrl: string;
  readonly shell: "bash" | "sh";
  readonly expectedBinaryRelativePaths: readonly string[];
  readonly postInstallHint?: string;
}

interface BrewHarnessSpec {
  readonly kind: "brew";
  readonly displayName: string;
  readonly formula: string;
  readonly binName: string;
  readonly postInstallHint?: string;
}

interface MapleFeedHarnessSpec {
  readonly kind: "maple-feed";
  readonly displayName: string;
}

type HarnessInstallSpec =
  | ManagedNpmHarnessSpec
  | OfficialScriptHarnessSpec
  | BrewHarnessSpec
  | MapleFeedHarnessSpec;

const HARNESS_INSTALL_SPECS: Readonly<Record<InstallableHarnessId, HarnessInstallSpec>> = {
  maple: {
    kind: "maple-feed",
    displayName: "Maple",
  },
  codex: {
    kind: "npm",
    displayName: "Codex",
    packageName: "@agentclientprotocol/codex-acp",
    binName: "codex-acp",
    postInstallHint: "Run `codex login` or add OPENAI_API_KEY below if authentication is required.",
  },
  claude: {
    kind: "npm",
    displayName: "Claude Code",
    packageName: "@agentclientprotocol/claude-agent-acp",
    binName: "claude-agent-acp",
    postInstallHint: "Run `claude` in terminal or add ANTHROPIC_API_KEY below if required.",
  },
  psionic: {
    kind: "npm",
    displayName: "Psionic Code",
    packageName: "psionic-code",
    binName: "psionic-code",
  },
  opencode: {
    kind: "script",
    displayName: "OpenCode",
    scriptUrl: "https://opencode.ai/install",
    shell: "bash",
    expectedBinaryRelativePaths: [".opencode/bin/opencode", ".local/bin/opencode"],
    postInstallHint: "Run `opencode auth login` or configure an API key below if required.",
  },
  droid: {
    kind: "script",
    displayName: "Factory Droid",
    scriptUrl: "https://app.factory.ai/cli",
    shell: "sh",
    expectedBinaryRelativePaths: [".local/bin/droid"],
    postInstallHint: "Run `droid` in terminal or add FACTORY_API_KEY below to authenticate.",
  },
  antigravity: {
    kind: "brew",
    displayName: "Antigravity",
    formula: "antigravity",
    binName: "agy",
    postInstallHint: "Run `agy login` in terminal to sign in.",
  },
};

export interface HarnessInstallerDeps {
  readonly fetchImpl?: typeof fetch;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly homeDir?: string;
  readonly applicationsDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly commandTimeoutMs?: number;
  readonly downloadTimeoutMs?: number;
  readonly onProgress?: (progress: AcpHarnessInstallProgress) => void;
}

export interface HarnessInstallExecutionResult {
  readonly ok: boolean;
  readonly agentId: string;
  readonly binaryPath: string | null;
  readonly version: string | null;
  readonly message: string;
  readonly error?: string;
  readonly logTail: string;
}

interface ParsedMapleArtifact {
  readonly version: string;
  readonly downloadUrl: string;
  readonly sha256: string;
  readonly size: number;
}

const inFlightInstalls = new Map<string, Promise<HarnessInstallExecutionResult>>();

export function isInstallableHarnessId(agentId: string): agentId is InstallableHarnessId {
  return INSTALLABLE_HARNESS_IDS.has(agentId);
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function parseMapleUpdateEnvelope(
  rawEnvelope: unknown,
  artifactKey: "darwin-aarch64" | "linux-x86_64",
): ParsedMapleArtifact {
  if (!rawEnvelope || typeof rawEnvelope !== "object" || Array.isArray(rawEnvelope)) {
    throw new Error("Invalid Maple update envelope");
  }
  const envelope = rawEnvelope as Record<string, unknown>;
  if (typeof envelope.manifest !== "string" || !envelope.manifest.trim()) {
    throw new Error("Maple update envelope is missing manifest payload");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(envelope.manifest);
  } catch {
    throw new Error("Maple update manifest is not valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid Maple update manifest object");
  }
  const manifest = parsed as Record<string, unknown>;
  if (manifest.product !== "maple-agent") {
    throw new Error(`Unexpected Maple update product: ${String(manifest.product ?? "")}`);
  }
  const version = typeof manifest.version === "string" ? manifest.version.trim() : "";
  if (!version) {
    throw new Error("Maple update manifest is missing version");
  }

  const artifacts = manifest.artifacts as Record<string, unknown> | undefined;
  const entry =
    artifacts && typeof artifacts === "object"
      ? (artifacts[artifactKey] as Record<string, unknown> | undefined)
      : undefined;
  if (!entry || typeof entry !== "object") {
    throw new Error(`Maple release ${version} does not include an artifact for ${artifactKey}`);
  }

  const relPath = typeof entry.path === "string" ? entry.path.trim() : "";
  if (!relPath.startsWith("/agent/stable/releases/") || relPath.includes("..")) {
    throw new Error(`Refusing unexpected Maple artifact path: ${relPath}`);
  }
  const sha256 = typeof entry.sha256 === "string" ? entry.sha256.trim().toLowerCase() : "";
  if (!SHA256_HEX_RE.test(sha256)) {
    throw new Error("Maple update manifest has an invalid SHA-256 checksum");
  }
  const size = typeof entry.size === "number" && Number.isFinite(entry.size) ? entry.size : 0;
  if (size <= 0 || size > MAX_MAPLE_ARCHIVE_BYTES) {
    throw new Error(`Maple artifact size (${size} bytes) is outside allowed bounds`);
  }

  const url = new URL(relPath, MAPLE_UPDATES_ORIGIN);
  if (url.origin !== MAPLE_UPDATES_ORIGIN || url.protocol !== "https:") {
    throw new Error(`Refusing non-official Maple download URL: ${url.toString()}`);
  }

  return {
    version,
    downloadUrl: url.toString(),
    sha256,
    size,
  };
}

export function validateTarArchiveEntries(entries: readonly string[]): void {
  for (const raw of entries) {
    const entry = raw.trim();
    if (!entry) continue;
    if (entry.startsWith("/") || entry.startsWith("\\")) {
      throw new Error(`Archive contains unsafe absolute path: ${entry}`);
    }
    const segments = entry.split(/[\\/]+/);
    if (segments.some((seg) => seg === "..")) {
      throw new Error(`Archive contains unsafe path traversal entry: ${entry}`);
    }
  }
}

function findExecutableInEnv(
  command: string,
  env: NodeJS.ProcessEnv,
  homeDir: string,
): string | null {
  const dirs = new Set<string>();
  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    if (dir) dirs.add(dir);
  }
  dirs.add(path.join(homeDir, ".openagents", "bin"));
  dirs.add(path.join(homeDir, ".local", "bin"));
  dirs.add("/opt/homebrew/bin");
  dirs.add("/usr/local/bin");

  // Also scan nvm installations if npm/node isn't already on PATH.
  const nvmDir = path.join(homeDir, ".nvm", "versions", "node");
  try {
    if (fs.statSync(nvmDir).isDirectory()) {
      const versions = fs.readdirSync(nvmDir).sort().reverse();
      for (const ver of versions) {
        dirs.add(path.join(nvmDir, ver, "bin"));
      }
    }
  } catch {
    // Ignore missing nvm dir.
  }

  for (const dir of dirs) {
    const candidate = path.join(dir, command);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Try next dir.
    }
  }
  return null;
}

function createLogCollector(
  agentId: string,
  onProgress?: (progress: AcpHarnessInstallProgress) => void,
) {
  const lines: string[] = [];
  const pushLine = (line: string, stage: AcpHarnessInstallProgress["stage"] = "installing") => {
    const trimmed = line.replace(/\r/g, "").trimEnd();
    if (!trimmed) return;
    lines.push(trimmed);
    if (lines.length > MAX_LOG_LINES) {
      lines.splice(0, lines.length - MAX_LOG_LINES);
    }
    onProgress?.({
      agentId,
      stage,
      message: trimmed.slice(0, 140),
      logLine: trimmed,
    });
  };
  return {
    pushLine,
    tail: () => lines.slice(-25).join("\n"),
  };
}

async function runStreamingCommand(options: {
  readonly agentId: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly stdinText?: string;
  readonly timeoutMs: number;
  readonly log: ReturnType<typeof createLogCollector>;
}): Promise<{ readonly exitCode: number; readonly stderrTail: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stderrTail = "";
    let stdoutBuf = "";
    let stderrBuf = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 3_000).unref();
    }, options.timeoutMs);
    timer.unref();

    const flushLines = (buf: string, isErr: boolean): string => {
      const parts = buf.split(/\r?\n/);
      const remainder = parts.pop() ?? "";
      for (const part of parts) {
        const clean = part.trim();
        if (!clean) continue;
        if (isErr) {
          stderrTail = `${stderrTail}\n${clean}`.slice(-2048);
        }
        options.log.pushLine(clean, "installing");
      }
      return remainder;
    };

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdoutBuf = flushLines(stdoutBuf + chunk, false);
    });

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderrBuf = flushLines(stderrBuf + chunk, true);
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      if (stdoutBuf.trim()) options.log.pushLine(stdoutBuf.trim(), "installing");
      if (stderrBuf.trim()) {
        stderrTail = `${stderrTail}\n${stderrBuf.trim()}`.slice(-2048);
        options.log.pushLine(stderrBuf.trim(), "installing");
      }
      if (timedOut) {
        reject(new Error(`Installer timed out after ${Math.round(options.timeoutMs / 1000)}s`));
        return;
      }
      resolve({ exitCode: code ?? 1, stderrTail: stderrTail.trim() });
    });

    if (options.stdinText !== undefined) {
      child.stdin?.write(options.stdinText, "utf8");
    }
    child.stdin?.end();
  });
}

function ensureSymlink(targetPath: string, linkPath: string): boolean {
  try {
    fs.mkdirSync(path.dirname(linkPath), { recursive: true });
    try {
      const stat = fs.lstatSync(linkPath);
      if (stat.isSymbolicLink() || stat.isFile()) {
        fs.unlinkSync(linkPath);
      } else {
        return false;
      }
    } catch {
      // Link path does not exist yet.
    }
    fs.symlinkSync(targetPath, linkPath);
    return true;
  } catch {
    return false;
  }
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref();
  try {
    return await fetchImpl(url, { signal: controller.signal, redirect: "follow" });
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`Timed out downloading ${url}`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function downloadAndVerifySha256(options: {
  readonly agentId: string;
  readonly url: string;
  readonly destPath: string;
  readonly expectedSha256: string;
  readonly expectedSize: number;
  readonly version: string;
  readonly fetchImpl: typeof fetch;
  readonly timeoutMs: number;
  readonly onProgress?: (progress: AcpHarnessInstallProgress) => void;
}): Promise<void> {
  const res = await fetchWithTimeout(options.fetchImpl, options.url, options.timeoutMs);
  if (!res.ok) {
    throw new Error(`Download failed with HTTP ${res.status} (${options.url})`);
  }
  const contentLengthHeader = Number(res.headers.get("content-length") ?? "0");
  const totalBytes =
    Number.isFinite(contentLengthHeader) && contentLengthHeader > 0
      ? contentLengthHeader
      : options.expectedSize;

  const hash = crypto.createHash("sha256");
  const out = fs.createWriteStream(options.destPath, { mode: 0o600 });
  let downloaded = 0;
  let lastEmitMs = 0;

  try {
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        downloaded += value.byteLength;
        if (downloaded > MAX_MAPLE_ARCHIVE_BYTES) {
          throw new Error("Download exceeded maximum allowed archive size (250 MB)");
        }
        hash.update(value);
        if (!out.write(value)) {
          await new Promise<void>((resolve) => out.once("drain", resolve));
        }
        const now = Date.now();
        if (now - lastEmitMs >= 150 || downloaded >= totalBytes) {
          lastEmitMs = now;
          const pct = totalBytes > 0 ? Math.min(82, Math.round((downloaded / totalBytes) * 82)) : undefined;
          options.onProgress?.({
            agentId: options.agentId,
            stage: "downloading",
            percent: pct,
            message: `Downloading Maple Work v${options.version} (${formatMegabytes(downloaded)} / ${formatMegabytes(totalBytes)})…`,
          });
        }
      }
    } else {
      const buf = Buffer.from(await res.arrayBuffer());
      downloaded = buf.byteLength;
      if (downloaded > MAX_MAPLE_ARCHIVE_BYTES) {
        throw new Error("Download exceeded maximum allowed archive size (250 MB)");
      }
      hash.update(buf);
      out.write(buf);
    }

    await new Promise<void>((resolve, reject) => {
      out.on("error", reject);
      out.end(() => resolve());
    });
  } catch (err) {
    out.destroy();
    fs.rmSync(options.destPath, { force: true });
    throw err;
  }

  options.onProgress?.({
    agentId: options.agentId,
    stage: "verifying",
    percent: 86,
    message: "Verifying SHA-256 checksum…",
  });
  const actualSha256 = hash.digest("hex").toLowerCase();
  if (actualSha256 !== options.expectedSha256.toLowerCase()) {
    fs.rmSync(options.destPath, { force: true });
    throw new Error(
      `SHA-256 checksum mismatch for Maple Work v${options.version}: expected ${options.expectedSha256}, got ${actualSha256}`,
    );
  }
}

async function installMapleFromOfficialFeed(
  deps: Required<
    Pick<
      HarnessInstallerDeps,
      "fetchImpl" | "platform" | "arch" | "homeDir" | "applicationsDir" | "env" | "commandTimeoutMs" | "downloadTimeoutMs"
    >
  > & {
    readonly onProgress?: (progress: AcpHarnessInstallProgress) => void;
    readonly log: ReturnType<typeof createLogCollector>;
  },
): Promise<HarnessInstallExecutionResult> {
  const { fetchImpl, platform, arch, homeDir, applicationsDir, env, onProgress, log } = deps;

  let feedUrl: string;
  let artifactKey: "darwin-aarch64" | "linux-x86_64";
  if (platform === "darwin" && arch === "arm64") {
    feedUrl = `${MAPLE_UPDATES_ORIGIN}/agent/stable/latest.json`;
    artifactKey = "darwin-aarch64";
  } else if (platform === "linux" && arch === "x64") {
    feedUrl = `${MAPLE_UPDATES_ORIGIN}/agent/stable/linux/latest.json`;
    artifactKey = "linux-x86_64";
  } else {
    return {
      ok: false,
      agentId: "maple",
      binaryPath: null,
      version: null,
      message: `Automatic Maple installation is supported on macOS Apple Silicon and Linux x64 (detected ${platform}/${arch}).`,
      error: `Unsupported platform for automatic Maple install (${platform}/${arch}). Download Maple Work from https://maple.ai.`,
      logTail: log.tail(),
    };
  }

  onProgress?.({
    agentId: "maple",
    stage: "starting",
    percent: 2,
    message: "Fetching latest Maple Work release manifest…",
  });
  log.pushLine(`GET ${feedUrl}`, "starting");

  const manifestRes = await fetchWithTimeout(fetchImpl, feedUrl, DEFAULT_FETCH_TIMEOUT_MS);
  if (!manifestRes.ok) {
    throw new Error(`Failed to fetch Maple release manifest (HTTP ${manifestRes.status})`);
  }
  const envelope = (await manifestRes.json()) as unknown;
  const artifact = parseMapleUpdateEnvelope(envelope, artifactKey);
  log.pushLine(
    `Resolved Maple Work v${artifact.version} (${formatMegabytes(artifact.size)})`,
    "downloading",
  );

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-maple-install-"));
  const archivePath = path.join(stageDir, "maple-agent.tar.gz");
  const extractDir = path.join(stageDir, "extracted");
  fs.mkdirSync(extractDir, { recursive: true });

  try {
    await downloadAndVerifySha256({
      agentId: "maple",
      url: artifact.downloadUrl,
      destPath: archivePath,
      expectedSha256: artifact.sha256,
      expectedSize: artifact.size,
      version: artifact.version,
      fetchImpl,
      timeoutMs: deps.downloadTimeoutMs,
      onProgress,
    });
    log.pushLine(`SHA-256 verified (${artifact.sha256.slice(0, 12)}…)`, "verifying");

    onProgress?.({
      agentId: "maple",
      stage: "extracting",
      percent: 90,
      message: "Validating and extracting archive…",
    });

    const listed = await execFileAsync("tar", ["-tzf", archivePath], {
      env,
      maxBuffer: 16 * 1024 * 1024,
      timeout: 60_000,
    });
    validateTarArchiveEntries(listed.stdout.split(/\r?\n/));

    await execFileAsync("tar", ["-xzpf", archivePath, "-C", extractDir], {
      env,
      maxBuffer: 16 * 1024 * 1024,
      timeout: 120_000,
    });

    if (platform === "darwin") {
      const extractedEntries = fs.readdirSync(extractDir);
      const appBundleName =
        extractedEntries.find((name) => name === "Maple Work.app") ??
        extractedEntries.find((name) => name.endsWith(".app"));
      if (!appBundleName) {
        throw new Error("Extracted Maple archive did not contain a .app bundle");
      }
      const sourceAppPath = path.join(extractDir, appBundleName);
      const sourceBin = path.join(sourceAppPath, "Contents", "MacOS", "maple-agent");
      if (!fs.existsSync(sourceBin)) {
        throw new Error(`Extracted ${appBundleName} is missing Contents/MacOS/maple-agent`);
      }

      const candidateTargetDirs = [applicationsDir, path.join(homeDir, "Applications")];
      let installedAppPath: string | null = null;
      let lastMoveErr: unknown = null;

      for (const targetDir of candidateTargetDirs) {
        try {
          fs.mkdirSync(targetDir, { recursive: true });
          fs.accessSync(targetDir, fs.constants.W_OK);
          const finalDest = path.join(targetDir, appBundleName);
          const backupDest = path.join(targetDir, `.${appBundleName}.oa-backup-${Date.now()}`);
          const tempDest = path.join(targetDir, `.${appBundleName}.oa-staging-${Date.now()}`);
          onProgress?.({
            agentId: "maple",
            stage: "installing",
            percent: 94,
            message: `Installing ${appBundleName} to ${targetDir}…`,
          });
          await execFileAsync("cp", ["-pR", sourceAppPath, tempDest], {
            env,
            timeout: 120_000,
          });
          const hadExisting = fs.existsSync(finalDest);
          if (hadExisting) {
            fs.renameSync(finalDest, backupDest);
          }
          try {
            fs.renameSync(tempDest, finalDest);
            if (hadExisting) {
              fs.rmSync(backupDest, { recursive: true, force: true });
            }
          } catch (swapErr) {
            if (hadExisting && fs.existsSync(backupDest) && !fs.existsSync(finalDest)) {
              fs.renameSync(backupDest, finalDest);
            }
            fs.rmSync(tempDest, { recursive: true, force: true });
            throw swapErr;
          }
          installedAppPath = finalDest;
          break;
        } catch (err) {
          lastMoveErr = err;
        }
      }

      if (!installedAppPath) {
        throw new Error(
          `Could not install ${appBundleName} into ${applicationsDir} or ~/Applications: ${
            lastMoveErr instanceof Error ? lastMoveErr.message : String(lastMoveErr)
          }`,
        );
      }

      const installedBin = path.join(installedAppPath, "Contents", "MacOS", "maple-agent");
      fs.chmodSync(installedBin, 0o755);
      ensureSymlink(installedBin, path.join(homeDir, ".openagents", "bin", "maple-agent"));
      ensureSymlink(installedBin, path.join(homeDir, ".local", "bin", "maple-agent"));

      log.pushLine(`Installed ${installedAppPath}`, "installing");
      return {
        ok: true,
        agentId: "maple",
        binaryPath: installedBin,
        version: artifact.version,
        message: `Installed Maple Work v${artifact.version}. Sign in with Maple Work or \`maple-agent login\` to use your Maple consumer subscription.`,
        logTail: log.tail(),
      };
    }

    // Linux x86_64 bundle install
    const linuxBundleDir = path.join(extractDir, "maple-agent.app");
    const installScript = path.join(linuxBundleDir, "install.sh");
    if (!fs.existsSync(installScript)) {
      throw new Error("Extracted Linux Maple archive is missing maple-agent.app/install.sh");
    }
    onProgress?.({
      agentId: "maple",
      stage: "installing",
      percent: 94,
      message: "Running Maple Work Linux installer…",
    });
    const runRes = await runStreamingCommand({
      agentId: "maple",
      command: "sh",
      args: [installScript],
      cwd: extractDir,
      env: { ...env, HOME: homeDir },
      timeoutMs: deps.commandTimeoutMs,
      log,
    });
    if (runRes.exitCode !== 0) {
      throw new Error(
        `Maple Linux installer exited with code ${runRes.exitCode}: ${runRes.stderrTail || "see log"}`,
      );
    }
    const linuxBin = path.join(homeDir, ".local", "bin", "maple-agent");
    return {
      ok: true,
      agentId: "maple",
      binaryPath: fs.existsSync(linuxBin)
        ? linuxBin
        : path.join(homeDir, ".local", "maple-agent.app", "AppRun"),
      version: artifact.version,
      message: `Installed Maple Work v${artifact.version}. Sign in with Maple Work or \`maple-agent login\` to use your Maple consumer subscription.`,
      logTail: log.tail(),
    };
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

async function installManagedNpmHarness(
  agentId: InstallableHarnessId,
  spec: ManagedNpmHarnessSpec,
  deps: {
    readonly homeDir: string;
    readonly env: NodeJS.ProcessEnv;
    readonly commandTimeoutMs: number;
    readonly onProgress?: (progress: AcpHarnessInstallProgress) => void;
    readonly log: ReturnType<typeof createLogCollector>;
  },
): Promise<HarnessInstallExecutionResult> {
  const npmBin = findExecutableInEnv("npm", deps.env, deps.homeDir);
  if (!npmBin) {
    throw new Error(
      `npm was not found on PATH. Install Node.js (https://nodejs.org) and retry installing ${spec.displayName}.`,
    );
  }

  const prefixDir = path.join(deps.homeDir, ".openagents", "harnesses", "npm");
  fs.mkdirSync(prefixDir, { recursive: true });
  const pkgJsonPath = path.join(prefixDir, "package.json");
  if (!fs.existsSync(pkgJsonPath)) {
    fs.writeFileSync(
      pkgJsonPath,
      JSON.stringify({ name: "openagents-managed-harnesses", private: true }, null, 2),
      "utf8",
    );
  }

  deps.onProgress?.({
    agentId,
    stage: "installing",
    percent: 25,
    message: `Installing ${spec.packageName} via npm…`,
  });
  deps.log.pushLine(`$ ${npmBin} install --prefix ${prefixDir} ${spec.packageName}@latest`, "installing");

  const npmEnv: NodeJS.ProcessEnv = {
    ...deps.env,
    PATH: [path.dirname(npmBin), deps.env.PATH ?? ""].filter(Boolean).join(path.delimiter),
  };

  const res = await runStreamingCommand({
    agentId,
    command: npmBin,
    args: [
      "install",
      "--prefix",
      prefixDir,
      "--no-audit",
      "--no-fund",
      `${spec.packageName}@latest`,
    ],
    cwd: prefixDir,
    env: npmEnv,
    timeoutMs: deps.commandTimeoutMs,
    log: deps.log,
  });

  if (res.exitCode !== 0) {
    throw new Error(
      `npm install failed (exit ${res.exitCode}): ${res.stderrTail || "check install log"}`,
    );
  }

  const installedBin = path.join(prefixDir, "node_modules", ".bin", spec.binName);
  if (!fs.existsSync(installedBin)) {
    throw new Error(
      `Installed ${spec.packageName}, but expected binary '${spec.binName}' was not created.`,
    );
  }

  const managedLink = path.join(deps.homeDir, ".openagents", "bin", spec.binName);
  const linked = ensureSymlink(installedBin, managedLink);
  const finalBin = linked ? managedLink : installedBin;

  return {
    ok: true,
    agentId,
    binaryPath: finalBin,
    version: null,
    message: spec.postInstallHint
      ? `Installed ${spec.displayName}. ${spec.postInstallHint}`
      : `Installed ${spec.displayName}.`,
    logTail: deps.log.tail(),
  };
}

async function installScriptHarness(
  agentId: InstallableHarnessId,
  spec: OfficialScriptHarnessSpec,
  deps: {
    readonly fetchImpl: typeof fetch;
    readonly homeDir: string;
    readonly env: NodeJS.ProcessEnv;
    readonly commandTimeoutMs: number;
    readonly onProgress?: (progress: AcpHarnessInstallProgress) => void;
    readonly log: ReturnType<typeof createLogCollector>;
  },
): Promise<HarnessInstallExecutionResult> {
  deps.onProgress?.({
    agentId,
    stage: "downloading",
    percent: 15,
    message: `Fetching official ${spec.displayName} installer…`,
  });
  deps.log.pushLine(`GET ${spec.scriptUrl}`, "downloading");

  const res = await fetchWithTimeout(deps.fetchImpl, spec.scriptUrl, DEFAULT_FETCH_TIMEOUT_MS);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${spec.displayName} installer (HTTP ${res.status})`);
  }
  const scriptText = await res.text();
  if (!scriptText.trim() || Buffer.byteLength(scriptText, "utf8") > MAX_SCRIPT_BYTES) {
    throw new Error(`Invalid installer script payload from ${spec.scriptUrl}`);
  }

  deps.onProgress?.({
    agentId,
    stage: "installing",
    percent: 40,
    message: `Running ${spec.displayName} installer…`,
  });

  const runRes = await runStreamingCommand({
    agentId,
    command: spec.shell,
    args: ["-s"],
    cwd: deps.homeDir,
    env: { ...deps.env, HOME: deps.homeDir },
    stdinText: scriptText,
    timeoutMs: deps.commandTimeoutMs,
    log: deps.log,
  });

  if (runRes.exitCode !== 0) {
    throw new Error(
      `${spec.displayName} installer failed (exit ${runRes.exitCode}): ${runRes.stderrTail || "check install log"}`,
    );
  }

  let foundBin: string | null = null;
  for (const rel of spec.expectedBinaryRelativePaths) {
    const candidate = path.join(deps.homeDir, rel);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      foundBin = candidate;
      break;
    } catch {
      // Try next expected path.
    }
  }

  return {
    ok: true,
    agentId,
    binaryPath: foundBin,
    version: null,
    message: spec.postInstallHint
      ? `Installed ${spec.displayName}. ${spec.postInstallHint}`
      : `Installed ${spec.displayName}.`,
    logTail: deps.log.tail(),
  };
}

async function installBrewHarness(
  agentId: InstallableHarnessId,
  spec: BrewHarnessSpec,
  deps: {
    readonly homeDir: string;
    readonly env: NodeJS.ProcessEnv;
    readonly commandTimeoutMs: number;
    readonly onProgress?: (progress: AcpHarnessInstallProgress) => void;
    readonly log: ReturnType<typeof createLogCollector>;
  },
): Promise<HarnessInstallExecutionResult> {
  const brewBin = findExecutableInEnv("brew", deps.env, deps.homeDir);
  if (!brewBin) {
    throw new Error(
      `Homebrew (brew) was not found on PATH. Install Homebrew (https://brew.sh) and retry installing ${spec.displayName}.`,
    );
  }

  deps.onProgress?.({
    agentId,
    stage: "installing",
    percent: 25,
    message: `Installing ${spec.displayName} via Homebrew…`,
  });
  deps.log.pushLine(`$ ${brewBin} install ${spec.formula}`, "installing");

  const runRes = await runStreamingCommand({
    agentId,
    command: brewBin,
    args: ["install", spec.formula],
    cwd: deps.homeDir,
    env: deps.env,
    timeoutMs: deps.commandTimeoutMs,
    log: deps.log,
  });

  if (runRes.exitCode !== 0) {
    throw new Error(
      `brew install ${spec.formula} failed (exit ${runRes.exitCode}): ${runRes.stderrTail || "check install log"}`,
    );
  }

  const foundBin = findExecutableInEnv(spec.binName, deps.env, deps.homeDir);
  return {
    ok: true,
    agentId,
    binaryPath: foundBin,
    version: null,
    message: spec.postInstallHint
      ? `Installed ${spec.displayName}. ${spec.postInstallHint}`
      : `Installed ${spec.displayName}.`,
    logTail: deps.log.tail(),
  };
}

/**
 * Installs an allowlisted ACP coding harness from the Electron main process.
 * Never accepts arbitrary shell commands from the renderer.
 */
export async function installAcpHarnessBinary(
  rawAgentId: string,
  deps: HarnessInstallerDeps = {},
): Promise<HarnessInstallExecutionResult> {
  const agentId = rawAgentId.trim();
  if (!isInstallableHarnessId(agentId)) {
    return {
      ok: false,
      agentId,
      binaryPath: null,
      version: null,
      message: `Automatic installation is not available for '${agentId || "unknown"}'.`,
      error: `Unsupported harness id: ${agentId || "(empty)"}`,
      logTail: "",
    };
  }

  const existing = inFlightInstalls.get(agentId);
  if (existing) {
    return existing;
  }

  const run = (async (): Promise<HarnessInstallExecutionResult> => {
    const fetchImpl = deps.fetchImpl ?? fetch;
    const platform = deps.platform ?? process.platform;
    const arch = deps.arch ?? process.arch;
    const homeDir = deps.homeDir ?? os.homedir();
    const applicationsDir = deps.applicationsDir ?? "/Applications";
    const env = deps.env ?? buildShellEnv();
    const commandTimeoutMs = deps.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
    const downloadTimeoutMs = deps.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;
    const onProgress = deps.onProgress;
    const log = createLogCollector(agentId, onProgress);
    const spec = HARNESS_INSTALL_SPECS[agentId];

    try {
      let result: HarnessInstallExecutionResult;
      if (spec.kind === "maple-feed") {
        result = await installMapleFromOfficialFeed({
          fetchImpl,
          platform,
          arch,
          homeDir,
          applicationsDir,
          env,
          commandTimeoutMs,
          downloadTimeoutMs,
          onProgress,
          log,
        });
      } else if (spec.kind === "npm") {
        result = await installManagedNpmHarness(agentId, spec, {
          homeDir,
          env,
          commandTimeoutMs,
          onProgress,
          log,
        });
      } else if (spec.kind === "script") {
        result = await installScriptHarness(agentId, spec, {
          fetchImpl,
          homeDir,
          env,
          commandTimeoutMs,
          onProgress,
          log,
        });
      } else {
        result = await installBrewHarness(agentId, spec, {
          homeDir,
          env,
          commandTimeoutMs,
          onProgress,
          log,
        });
      }

      if (!result.ok) {
        onProgress?.({
          agentId,
          stage: "error",
          message: result.error ?? result.message,
        });
      }
      return result;
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      log.pushLine(`ERROR: ${errorMsg}`, "error");
      onProgress?.({
        agentId,
        stage: "error",
        message: errorMsg,
      });
      return {
        ok: false,
        agentId,
        binaryPath: null,
        version: null,
        message: `Failed to install ${spec.displayName}: ${errorMsg}`,
        error: errorMsg,
        logTail: log.tail(),
      };
    }
  })();

  inFlightInstalls.set(agentId, run);
  try {
    return await run;
  } finally {
    if (inFlightInstalls.get(agentId) === run) {
      inFlightInstalls.delete(agentId);
    }
  }
}
