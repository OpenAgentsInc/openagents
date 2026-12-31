import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ALLOWED_SANDBOX_MODULES,
  DEFAULT_CONTRACTS_PATH,
  DEFAULT_PRELOAD_BUNDLE_PATH,
  analyzePreloadAst,
  executePreloadInSandbox,
  extractInterfaceKeys,
  verifyPreloadBundle,
} from "../../scripts/verify-preload-bundle.mjs";

describe("verify-preload-bundle", () => {
  describe("analyzePreloadAst", () => {
    it("accepts static require calls for Chromium sandbox-allowed modules", () => {
      const code = `
        "use strict";
        const { contextBridge, ipcRenderer } = require("electron");
        const { EventEmitter } = require("events");
        const timers = require("timers");
        const url = require("url");
        // Comment mentioning require("fs") and import("child_process") must be ignored.
        const doc = "require('fs') and import('os') inside a string literal";
        contextBridge.exposeInMainWorld("openAgentsDesktop", { ok: true, doc, timers, url, EventEmitter, ipcRenderer });
      `;
      const result = analyzePreloadAst(code);
      expect(result.ok).toBe(true);
      expect(result.violations).toEqual([]);
      expect(result.requiredModules).toEqual(["electron", "events", "timers", "url"]);
      expect([...ALLOWED_SANDBOX_MODULES].sort()).toEqual(["electron", "events", "timers", "url"]);
    });

    it("rejects disallowed Node built-in modules in static require()", () => {
      const code = `
        const fs = require("fs");
        const cp = require("node:child_process");
        module.exports = { fs, cp };
      `;
      const result = analyzePreloadAst(code);
      expect(result.ok).toBe(false);
      expect(result.violations.some((v) => v.includes('Disallowed module "fs"'))).toBe(true);
      expect(
        result.violations.some((v) => v.includes('Disallowed module "node:child_process"')),
      ).toBe(true);
    });

    it("rejects dynamic require() calls", () => {
      const code = `
        const mod = "electron";
        const a = require(mod);
        const b = require(\`elec\${"tron"}\`);
        module.exports = { a, b };
      `;
      const result = analyzePreloadAst(code);
      expect(result.ok).toBe(false);
      expect(result.violations.filter((v) => v.includes("Dynamic require()")).length).toBe(2);
    });

    it("rejects dynamic import() and ESM import/export declarations", () => {
      const code = `
        import { contextBridge } from "electron";
        async function load(name) {
          return await import(name);
        }
        export default load;
      `;
      const result = analyzePreloadAst(code);
      expect(result.ok).toBe(false);
      expect(result.violations.some((v) => v.includes("ESM import/export"))).toBe(true);
      expect(result.violations.some((v) => v.includes("Dynamic import()"))).toBe(true);
    });

    it("rejects eval(), Function(), and indirect require aliasing", () => {
      const code = `
        const req = require;
        const fn = new Function("return 1");
        const x = eval("1 + 1");
        module.exports = { req, fn, x };
      `;
      const result = analyzePreloadAst(code);
      expect(result.ok).toBe(false);
      expect(result.violations.some((v) => v.includes("Indirect reference/aliasing"))).toBe(true);
      expect(result.violations.some((v) => v.includes("new Function()"))).toBe(true);
      expect(result.violations.some((v) => v.includes("eval()"))).toBe(true);
    });
  });

  describe("executePreloadInSandbox", () => {
    it("executes a valid preload bundle and verifies all expected API and bridge keys", () => {
      const code = `
        "use strict";
        const { contextBridge, ipcRenderer } = require("electron");
        ipcRenderer.on("oa:lifecycle:foreground", () => {});
        contextBridge.exposeInMainWorld("openAgentsDesktop", {
          bridge: {
            deviceName: () => "Test Mac",
            getSecureItem: () => undefined,
          },
          getRuntimeInfo: () => Promise.resolve({}),
        });
      `;
      const result = executePreloadInSandbox(code, {
        expectedApiKeys: [
          { name: "bridge", optional: false, kind: "property" },
          { name: "getRuntimeInfo", optional: false, kind: "method" },
        ],
        expectedBridgeKeys: [
          { name: "deviceName", optional: false, kind: "method" },
          { name: "getSecureItem", optional: false, kind: "method" },
        ],
      });
      expect(result.ok).toBe(true);
      expect(result.violations).toEqual([]);
      expect(result.exposedKeys).toEqual(["openAgentsDesktop"]);
      expect(result.runtimeRequiredModules).toEqual(["electron"]);
      expect(result.apiMethodCount).toBe(1);
      expect(result.bridgeMethodCount).toBe(2);
    });

    it("fails when openAgentsDesktop is not exposed or is missing required methods", () => {
      const missingExpose = executePreloadInSandbox(`"use strict"; const x = 1;`, {
        expectedApiKeys: [{ name: "getRuntimeInfo", optional: false, kind: "method" }],
      });
      expect(missingExpose.ok).toBe(false);
      expect(missingExpose.violations[0]).toContain('did not expose "openAgentsDesktop"');

      const missingMethods = executePreloadInSandbox(
        `
          const { contextBridge } = require("electron");
          contextBridge.exposeInMainWorld("openAgentsDesktop", { bridge: {} });
        `,
        {
          expectedApiKeys: [
            { name: "bridge", optional: false, kind: "property" },
            { name: "getRuntimeInfo", optional: false, kind: "method" },
          ],
          expectedBridgeKeys: [{ name: "deviceName", optional: false, kind: "method" }],
        },
      );
      expect(missingMethods.ok).toBe(false);
      expect(
        missingMethods.violations.some((v) => v.includes("openAgentsDesktop.getRuntimeInfo")),
      ).toBe(true);
      expect(
        missingMethods.violations.some((v) => v.includes("openAgentsDesktop.bridge.deviceName")),
      ).toBe(true);
    });

    it("blocks runtime require of non-sandboxed modules inside node:vm", () => {
      const result = executePreloadInSandbox(`require("fs");`);
      expect(result.ok).toBe(false);
      expect(result.violations[0]).toContain('Sandbox blocked require("fs")');
    });
  });

  describe("built preload bundle & contracts integration", () => {
    it("extracts DesktopBridgeApi and PlatformBridge contracts cleanly", () => {
      const contractsSource = fs.readFileSync(DEFAULT_CONTRACTS_PATH, "utf8");
      const apiKeys = extractInterfaceKeys(contractsSource, "DesktopBridgeApi");
      const bridgeKeys = extractInterfaceKeys(contractsSource, "PlatformBridge");
      expect(apiKeys.length).toBeGreaterThanOrEqual(40);
      expect(bridgeKeys.length).toBeGreaterThanOrEqual(15);
      expect(apiKeys.some((k) => k.name === "bridge")).toBe(true);
      expect(bridgeKeys.some((k) => k.name === "getSecureItem")).toBe(true);
    });

    it("verifies the built dist/preload/index.cjs passes both AST and sandbox gates", () => {
      expect(fs.existsSync(DEFAULT_PRELOAD_BUNDLE_PATH)).toBe(true);
      const result = verifyPreloadBundle();
      expect(result.violations).toEqual([]);
      expect(result.ok).toBe(true);
      expect(result.requiredModules).toEqual(["electron"]);
      expect(result.apiMethodCount).toBeGreaterThanOrEqual(40);
      expect(result.bridgeMethodCount).toBeGreaterThanOrEqual(15);
    });
  });
});
