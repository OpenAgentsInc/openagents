import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AcpHarnessInstallProgress } from "@openagentsinc/app-contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
  installAcpHarnessBinary,
  isInstallableHarnessId,
  parseMapleUpdateEnvelope,
  validateTarArchiveEntries,
} from "./harnessInstaller.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function buildRealMapleAppTarGz(stagingRoot: string): {
  readonly archiveBytes: Buffer;
  readonly sha256: string;
} {
  const srcRoot = path.join(stagingRoot, "src");
  const macosDir = path.join(srcRoot, "Maple Work.app", "Contents", "MacOS");
  fs.mkdirSync(macosDir, { recursive: true });
  const binPath = path.join(macosDir, "maple-agent");
  fs.writeFileSync(binPath, "#!/bin/sh\necho maple-agent-ok\n", { mode: 0o755 });

  const archivePath = path.join(stagingRoot, "maple-work.app.tar.gz");
  execFileSync("tar", ["-czf", archivePath, "-C", srcRoot, "Maple Work.app"]);
  const archiveBytes = fs.readFileSync(archivePath);
  const sha256 = crypto.createHash("sha256").update(archiveBytes).digest("hex");
  return { archiveBytes, sha256 };
}

describe("harnessInstaller", () => {
  it("validates Maple update envelopes and fails closed on traversal, wrong product, or bad SHA-256", () => {
    const valid = parseMapleUpdateEnvelope(
      {
        manifest: JSON.stringify({
          product: "maple-agent",
          version: "0.0.34",
          artifacts: {
            "darwin-aarch64": {
              path: "/agent/stable/releases/0.0.34/maple-agent-prod-0.0.34-macos-aarch64.app.tar.gz",
              sha256: "a".repeat(64),
              size: 12345,
            },
          },
        }),
      },
      "darwin-aarch64",
    );
    expect(valid).toEqual({
      version: "0.0.34",
      downloadUrl:
        "https://updates.maple.ai/agent/stable/releases/0.0.34/maple-agent-prod-0.0.34-macos-aarch64.app.tar.gz",
      sha256: "a".repeat(64),
      size: 12345,
    });

    expect(() =>
      parseMapleUpdateEnvelope(
        {
          manifest: JSON.stringify({
            product: "maple-agent",
            version: "0.0.34",
            artifacts: {
              "darwin-aarch64": {
                path: "/agent/stable/releases/../../evil.tar.gz",
                sha256: "a".repeat(64),
                size: 100,
              },
            },
          }),
        },
        "darwin-aarch64",
      ),
    ).toThrow(/unexpected Maple artifact path/i);

    expect(() =>
      parseMapleUpdateEnvelope(
        {
          manifest: JSON.stringify({
            product: "other-app",
            version: "0.0.34",
            artifacts: {},
          }),
        },
        "darwin-aarch64",
      ),
    ).toThrow(/Unexpected Maple update product/);

    expect(() =>
      parseMapleUpdateEnvelope(
        {
          manifest: JSON.stringify({
            product: "maple-agent",
            version: "0.0.34",
            artifacts: {
              "darwin-aarch64": {
                path: "/agent/stable/releases/0.0.34/app.tar.gz",
                sha256: "not-hex",
                size: 100,
              },
            },
          }),
        },
        "darwin-aarch64",
      ),
    ).toThrow(/invalid SHA-256/i);
  });

  it("blocks tar archive absolute paths and path traversal entries", () => {
    expect(() =>
      validateTarArchiveEntries([
        "Maple Work.app/",
        "Maple Work.app/Contents/MacOS/maple-agent",
      ]),
    ).not.toThrow();

    expect(() => validateTarArchiveEntries(["/etc/passwd"])).toThrow(/absolute path/i);
    expect(() => validateTarArchiveEntries(["Maple Work.app/../../evil"])).toThrow(
      /path traversal/i,
    );
  });

  it("rejects unknown or injected harness IDs without executing anything", async () => {
    expect(isInstallableHarnessId("maple")).toBe(true);
    expect(isInstallableHarnessId("codex")).toBe(true);
    expect(isInstallableHarnessId("maple; rm -rf /")).toBe(false);

    const res = await installAcpHarnessBinary("maple; rm -rf /");
    expect(res.ok).toBe(false);
    expect(res.error).toContain("Unsupported harness id");
  });

  it("downloads, SHA-256 verifies, extracts, installs Maple Work.app, and symlinks maple-agent E2E", async () => {
    const workDir = makeTempDir("oa-maple-e2e-");
    const homeDir = path.join(workDir, "home");
    const appsDir = path.join(workDir, "Applications");
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(appsDir, { recursive: true });

    const { archiveBytes, sha256 } = buildRealMapleAppTarGz(workDir);
    const relPath = "/agent/stable/releases/0.0.34/maple-agent-prod-0.0.34-macos-aarch64.app.tar.gz";

    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://updates.maple.ai/agent/stable/latest.json") {
        return new Response(
          JSON.stringify({
            manifest: JSON.stringify({
              product: "maple-agent",
              version: "0.0.34",
              artifacts: {
                "darwin-aarch64": {
                  path: relPath,
                  sha256,
                  size: archiveBytes.byteLength,
                },
              },
            }),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === `https://updates.maple.ai${relPath}`) {
        return new Response(new Uint8Array(archiveBytes), {
          status: 200,
          headers: { "content-length": String(archiveBytes.byteLength) },
        });
      }
      return new Response("Not found", { status: 404 });
    };

    const progressEvents: AcpHarnessInstallProgress[] = [];
    const res = await installAcpHarnessBinary("maple", {
      fetchImpl,
      platform: "darwin",
      arch: "arm64",
      homeDir,
      applicationsDir: appsDir,
      onProgress: (p) => progressEvents.push(p),
    });

    expect(res.ok).toBe(true);
    expect(res.version).toBe("0.0.34");
    const expectedBin = path.join(appsDir, "Maple Work.app", "Contents", "MacOS", "maple-agent");
    expect(res.binaryPath).toBe(expectedBin);
    expect(fs.existsSync(expectedBin)).toBe(true);
    expect(fs.realpathSync(path.join(homeDir, ".openagents", "bin", "maple-agent"))).toBe(
      fs.realpathSync(expectedBin),
    );
    expect(fs.realpathSync(path.join(homeDir, ".local", "bin", "maple-agent"))).toBe(
      fs.realpathSync(expectedBin),
    );
    expect(progressEvents.some((p) => p.stage === "downloading")).toBe(true);
    expect(progressEvents.some((p) => p.stage === "verifying")).toBe(true);
    expect(progressEvents.some((p) => p.stage === "extracting")).toBe(true);
  });

  it("fails closed on SHA-256 mismatch when downloading Maple Work", async () => {
    const workDir = makeTempDir("oa-maple-badsha-");
    const homeDir = path.join(workDir, "home");
    const appsDir = path.join(workDir, "Applications");
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(appsDir, { recursive: true });

    const { archiveBytes } = buildRealMapleAppTarGz(workDir);
    const relPath = "/agent/stable/releases/0.0.34/maple-agent-prod-0.0.34-macos-aarch64.app.tar.gz";

    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://updates.maple.ai/agent/stable/latest.json") {
        return new Response(
          JSON.stringify({
            manifest: JSON.stringify({
              product: "maple-agent",
              version: "0.0.34",
              artifacts: {
                "darwin-aarch64": {
                  path: relPath,
                  sha256: "f".repeat(64),
                  size: archiveBytes.byteLength,
                },
              },
            }),
          }),
          { status: 200 },
        );
      }
      return new Response(new Uint8Array(archiveBytes), { status: 200 });
    };

    const res = await installAcpHarnessBinary("maple", {
      fetchImpl,
      platform: "darwin",
      arch: "arm64",
      homeDir,
      applicationsDir: appsDir,
    });

    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/SHA-256 checksum mismatch/i);
    expect(fs.existsSync(path.join(appsDir, "Maple Work.app"))).toBe(false);
  });

  it("installs npm-managed harnesses (codex) into ~/.openagents/harnesses/npm and links ~/.openagents/bin", async () => {
    const workDir = makeTempDir("oa-npm-harness-");
    const homeDir = path.join(workDir, "home");
    const fakeBinDir = path.join(workDir, "bin");
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(fakeBinDir, { recursive: true });

    const mockNpm = path.join(fakeBinDir, "npm");
    fs.writeFileSync(
      mockNpm,
      `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const prefixIdx = args.indexOf("--prefix");
const prefix = args[prefixIdx + 1];
const pkg = args[args.length - 1];
console.log("mock-npm installing " + pkg + " into " + prefix);
const binDir = path.join(prefix, "node_modules", ".bin");
fs.mkdirSync(binDir, { recursive: true });
fs.writeFileSync(path.join(binDir, "codex-acp"), "#!/bin/sh\\necho codex-acp-ok\\n", { mode: 0o755 });
`,
      { mode: 0o755 },
    );

    const logLines: string[] = [];
    const res = await installAcpHarnessBinary("codex", {
      homeDir,
      env: { ...process.env, PATH: `${fakeBinDir}${path.delimiter}${process.env.PATH ?? ""}` },
      onProgress: (p) => {
        if (p.logLine) logLines.push(p.logLine);
      },
    });

    expect(res.ok).toBe(true);
    const linkedBin = path.join(homeDir, ".openagents", "bin", "codex-acp");
    expect(res.binaryPath).toBe(linkedBin);
    expect(fs.existsSync(linkedBin)).toBe(true);
    expect(logLines.some((l) => l.includes("@agentclientprotocol/codex-acp@latest"))).toBe(true);
  });

  it("installs script-based harnesses (opencode) from allowlisted official installer URL", async () => {
    const workDir = makeTempDir("oa-script-harness-");
    const homeDir = path.join(workDir, "home");
    fs.mkdirSync(homeDir, { recursive: true });

    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      expect(url).toBe("https://opencode.ai/install");
      return new Response(
        `mkdir -p "$HOME/.opencode/bin"
cat <<'EOF' > "$HOME/.opencode/bin/opencode"
#!/bin/sh
echo opencode-ok
EOF
chmod +x "$HOME/.opencode/bin/opencode"
echo "installed opencode"
`,
        { status: 200 },
      );
    };

    const res = await installAcpHarnessBinary("opencode", {
      fetchImpl,
      homeDir,
    });

    expect(res.ok).toBe(true);
    const expectedBin = path.join(homeDir, ".opencode", "bin", "opencode");
    expect(res.binaryPath).toBe(expectedBin);
    expect(fs.existsSync(expectedBin)).toBe(true);
  });
});
