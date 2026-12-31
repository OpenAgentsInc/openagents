import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_BRIDGE_IPC_PATH,
  DEFAULT_FUSES_POLICY_PATH,
  DEFAULT_MAIN_ENTRY_PATH,
  REQUIRED_ELECTRON_FUSES,
  REQUIRED_WEB_PREFERENCES,
  analyzeBridgeIpcSecurity,
  analyzeMainWindowSecurity,
  verifyDesktopSecurity,
  verifyElectronFusesPolicy,
} from "../../scripts/verify-desktop-security.mjs";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-sec-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("verify-desktop-security", () => {
  describe("verifyElectronFusesPolicy", () => {
    it("accepts a complete hardened fuses manifest", () => {
      const result = verifyElectronFusesPolicy({
        schemaVersion: 1,
        fuseVersion: "V1",
        fuses: { ...REQUIRED_ELECTRON_FUSES },
      });
      expect(result.ok).toBe(true);
      expect(result.violations).toEqual([]);
      expect(result.checkedFuses).toHaveLength(8);
    });

    it("fails closed when RunAsNode is enabled or OnlyLoadAppFromAsar is disabled", () => {
      const result = verifyElectronFusesPolicy({
        schemaVersion: 1,
        fuses: {
          ...REQUIRED_ELECTRON_FUSES,
          RunAsNode: true,
          OnlyLoadAppFromAsar: false,
        },
      });
      expect(result.ok).toBe(false);
      expect(
        result.violations.some((v) => v.includes('Weakened Electron fuse "RunAsNode"')),
      ).toBe(true);
      expect(
        result.violations.some((v) => v.includes('Weakened Electron fuse "OnlyLoadAppFromAsar"')),
      ).toBe(true);
    });

    it("fails closed when any required fuse is missing, non-boolean, or JSON is malformed", () => {
      const missing = { ...REQUIRED_ELECTRON_FUSES } as Record<string, unknown>;
      delete missing.EnableCookieEncryption;
      missing.EnableNodeCliInspectArguments = "false";

      const resMissing = verifyElectronFusesPolicy({ fuses: missing });
      expect(resMissing.ok).toBe(false);
      expect(
        resMissing.violations.some((v) =>
          v.includes('Missing required Electron fuse "EnableCookieEncryption"'),
        ),
      ).toBe(true);
      expect(
        resMissing.violations.some((v) =>
          v.includes('Electron fuse "EnableNodeCliInspectArguments" must be boolean'),
        ),
      ).toBe(true);

      const resMalformed = verifyElectronFusesPolicy("{not valid json");
      expect(resMalformed.ok).toBe(false);
      expect(resMalformed.violations[0]).toContain("Failed to parse Electron fuses JSON");
    });
  });

  describe("analyzeMainWindowSecurity", () => {
    it("accepts a hardened BrowserWindow configuration", () => {
      const source = `
        import { BrowserWindow } from "electron";
        export function createWin() {
          // Comment mentioning nodeIntegration: true must be ignored.
          return new BrowserWindow({
            width: 1200,
            height: 800,
            webPreferences: {
              preload: "preload.cjs",
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
              webSecurity: true,
              allowRunningInsecureContent: false,
            },
          });
        }
      `;
      const result = analyzeMainWindowSecurity(source);
      expect(result.ok).toBe(true);
      expect(result.violations).toEqual([]);
      expect(result.browserWindowCount).toBe(1);
    });

    it("fails closed when nodeIntegration: true, sandbox: false, or contextIsolation: false", () => {
      const source = `
        import { BrowserWindow } from "electron";
        export function createWin() {
          return new BrowserWindow({
            webPreferences: {
              nodeIntegration: true,
              sandbox: false,
              contextIsolation: false,
              webSecurity: false,
              allowRunningInsecureContent: true,
            },
          });
        }
      `;
      const result = analyzeMainWindowSecurity(source);
      expect(result.ok).toBe(false);
      for (const key of Object.keys(REQUIRED_WEB_PREFERENCES)) {
        expect(
          result.violations.some((v) => v.includes(`Weakened BrowserWindow.webPreferences.${key}`)),
        ).toBe(true);
      }
    });

    it("fails closed when required webPreferences flags are omitted or non-static", () => {
      const source = `
        import { BrowserWindow } from "electron";
        const dynamicSandbox = true;
        export function createWin() {
          return new BrowserWindow({
            webPreferences: {
              sandbox: dynamicSandbox,
              contextIsolation: true,
            },
          });
        }
      `;
      const result = analyzeMainWindowSecurity(source);
      expect(result.ok).toBe(false);
      expect(
        result.violations.some((v) =>
          v.includes("BrowserWindow.webPreferences.sandbox must be static boolean literal"),
        ),
      ).toBe(true);
      expect(
        result.violations.some((v) =>
          v.includes('BrowserWindow.webPreferences is missing required "nodeIntegration: false"'),
        ),
      ).toBe(true);
    });
  });

  describe("analyzeBridgeIpcSecurity", () => {
    it("accepts DesktopIpc routing via createTrustedIpc with zero raw ipcMain handlers", () => {
      const source = `
        import { ipcMain } from "electron";
        import { createTrustedIpc } from "./desktopIpc.ts";
        export function registerBridgeIpc(ctx: { isTrustedWebContents: () => boolean }) {
          // Comment mentioning ipcMain.handle("x", fn) must be ignored.
          const ipc = createTrustedIpc(ipcMain, { isTrustedWebContents: ctx.isTrustedWebContents });
          ipc.handle("oa:desktop:ping", async () => "pong");
          ipc.on("oa:desktop:noop", () => {});
        }
      `;
      const result = analyzeBridgeIpcSecurity(source);
      expect(result.ok).toBe(true);
      expect(result.violations).toEqual([]);
      expect(result.usesTrustedIpc).toBe(true);
    });

    it("fails closed on raw ipcMain.handle(), ipcMain.on(), or aliased ipcMain methods", () => {
      const source = `
        import { ipcMain } from "electron";
        import { createTrustedIpc } from "./desktopIpc.ts";
        export function registerBridgeIpc(ctx: { isTrustedWebContents: () => boolean }) {
          const ipc = createTrustedIpc(ipcMain, { isTrustedWebContents: ctx.isTrustedWebContents });
          ipc.handle("oa:desktop:ok", async () => true);
          ipcMain.handle("oa:desktop:raw", async () => true);
          ipcMain.on("oa:desktop:rawOn", () => {});
          const { handleOnce } = ipcMain;
          void handleOnce;
        }
      `;
      const result = analyzeBridgeIpcSecurity(source);
      expect(result.ok).toBe(false);
      expect(result.violations.some((v) => v.includes("Raw ipcMain.handle() is forbidden"))).toBe(
        true,
      );
      expect(result.violations.some((v) => v.includes("Raw ipcMain.on() is forbidden"))).toBe(true);
      expect(
        result.violations.some((v) => v.includes("Destructuring ipcMain.handleOnce is forbidden")),
      ).toBe(true);
    });
  });

  describe("real repo files integration", () => {
    it("verifies real repo security policy, main entry, and bridgeIpc cleanly", () => {
      expect(fs.existsSync(DEFAULT_FUSES_POLICY_PATH)).toBe(true);
      expect(fs.existsSync(DEFAULT_MAIN_ENTRY_PATH)).toBe(true);
      expect(fs.existsSync(DEFAULT_BRIDGE_IPC_PATH)).toBe(true);

      const result = verifyDesktopSecurity();
      expect(result.violations).toEqual([]);
      expect(result.ok).toBe(true);
      expect(result.fuses.ok).toBe(true);
      expect(result.mainWindow.ok).toBe(true);
      expect(result.mainWindow.browserWindowCount).toBeGreaterThanOrEqual(1);
      expect(result.bridgeIpc.ok).toBe(true);
      expect(result.bridgeIpc.usesTrustedIpc).toBe(true);
    });

    it("fails closed end-to-end when any audited file on disk is missing or weakened", () => {
      const dir = makeTempDir();
      const fusesPath = path.join(dir, "electron-fuses.json");
      const mainPath = path.join(dir, "index.ts");
      const bridgePath = path.join(dir, "bridgeIpc.ts");

      fs.writeFileSync(
        fusesPath,
        JSON.stringify({ fuses: { ...REQUIRED_ELECTRON_FUSES, RunAsNode: true } }),
        "utf8",
      );
      fs.writeFileSync(
        mainPath,
        `import { BrowserWindow } from "electron"; new BrowserWindow({ webPreferences: { nodeIntegration: true, sandbox: false, contextIsolation: false, webSecurity: true, allowRunningInsecureContent: false } });`,
        "utf8",
      );
      fs.writeFileSync(
        bridgePath,
        `import { ipcMain } from "electron"; ipcMain.handle("oa:bad", async () => 1);`,
        "utf8",
      );

      const result = verifyDesktopSecurity({
        fusesPolicyPath: fusesPath,
        mainEntryPath: mainPath,
        bridgeIpcPath: bridgePath,
      });
      expect(result.ok).toBe(false);
      expect(result.fuses.ok).toBe(false);
      expect(result.mainWindow.ok).toBe(false);
      expect(result.bridgeIpc.ok).toBe(false);
      expect(result.violations.length).toBeGreaterThanOrEqual(5);
    });
  });
});
