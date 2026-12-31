#!/usr/bin/env node
/**
 * CI Preload Sandbox Verifier (`docs/desktop-spec.md` §3.1, §5.1, §6 Wave D1, §7).
 *
 * Enforces two hard security gates on the built Electron preload bundle (`dist/preload/index.cjs`):
 *   1. Static AST verification (via TypeScript's parser):
 *      - Bans dynamic `import(...)`, ESM `import`/`export` syntax, `eval(...)`, `new Function(...)`,
 *        indirect `require` aliasing, and dynamic `require(...)` calls.
 *      - Restricts static `require("<id>")` specifiers strictly to Chromium's sandbox-allowed
 *        preload modules: `electron`, `events`, `timers`, `url`.
 *   2. Locked-down `node:vm` sandbox execution (`codeGeneration: { strings: false, wasm: false }`):
 *      - Executes the bundle with only mocked `electron` (`contextBridge`, `ipcRenderer`) and
 *        sandbox-safe `events`, `timers`, `url` modules.
 *      - Verifies `contextBridge.exposeInMainWorld("openAgentsDesktop", api)` is invoked and that
 *        every method declared in `DesktopBridgeApi` and `PlatformBridge` exists on the exposed API.
 */
import events from "node:events";
import fs from "node:fs";
import path from "node:path";
import timers from "node:timers";
import url from "node:url";
import vm from "node:vm";
import ts from "typescript";

export const ALLOWED_SANDBOX_MODULES = new Set(["electron", "events", "timers", "url"]);

const SCRIPT_DIR = path.dirname(url.fileURLToPath(import.meta.url));
export const DEFAULT_PRELOAD_BUNDLE_PATH = path.resolve(SCRIPT_DIR, "../dist/preload/index.cjs");
export const DEFAULT_CONTRACTS_PATH = path.resolve(
  SCRIPT_DIR,
  "../../../packages/app-contracts/src/contracts.ts",
);

/**
 * Extracts required property and method names from an exported TypeScript interface
 * in `packages/app-contracts/src/contracts.ts` so the verifier stays in lockstep with the contract.
 */
export function extractInterfaceKeys(contractsSource, interfaceName) {
  const sf = ts.createSourceFile(
    "contracts.ts",
    contractsSource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const keys = [];
  let found = false;

  for (const stmt of sf.statements) {
    if (ts.isInterfaceDeclaration(stmt) && stmt.name.text === interfaceName) {
      found = true;
      for (const member of stmt.members) {
        if (
          (ts.isMethodSignature(member) || ts.isPropertySignature(member)) &&
          member.name &&
          (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))
        ) {
          keys.push({
            name: member.name.text,
            optional: Boolean(member.questionToken),
            kind: ts.isMethodSignature(member) ? "method" : "property",
          });
        }
      }
    }
  }

  if (!found) {
    throw new Error(`Interface "${interfaceName}" not found in contracts source.`);
  }
  return keys;
}

/**
 * Parses a built preload bundle with TypeScript's JS AST parser and checks for:
 * - dynamic `import()`
 * - ESM `import`/`export` declarations
 * - dynamic `require()` or disallowed module specifiers
 * - `eval()` / `Function()` constructor
 * - indirect `require` aliasing (e.g., `const r = require`)
 */
export function analyzePreloadAst(source, filename = "dist/preload/index.cjs") {
  const sf = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );

  const violations = [];
  const requiredModules = new Set();

  function formatLoc(node) {
    const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    return `${filename}:${line + 1}:${character + 1}`;
  }

  function isRequireCallee(expr) {
    if (ts.isIdentifier(expr) && expr.text === "require") {
      return true;
    }
    if (
      ts.isPropertyAccessExpression(expr) &&
      expr.name.text === "require" &&
      ts.isIdentifier(expr.expression) &&
      (expr.expression.text === "globalThis" ||
        expr.expression.text === "global" ||
        expr.expression.text === "window" ||
        expr.expression.text === "self" ||
        expr.expression.text === "module")
    ) {
      return true;
    }
    return false;
  }

  function visit(node) {
    // 1. Ban ESM import/export declarations in CJS preload bundles.
    if (
      ts.isImportDeclaration(node) ||
      ts.isExportDeclaration(node) ||
      ts.isExportAssignment(node)
    ) {
      violations.push(
        `${formatLoc(node)}: ESM import/export syntax is forbidden in sandboxed CJS preload bundles.`,
      );
    }

    // 2. Inspect CallExpressions: dynamic import(), require(), eval(), Function().
    if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        violations.push(
          `${formatLoc(node)}: Dynamic import() is forbidden in sandboxed preload bundles.`,
        );
      } else if (isRequireCallee(node.expression)) {
        if (node.arguments.length !== 1) {
          violations.push(
            `${formatLoc(node)}: Dynamic/malformed require() call with ${node.arguments.length} arguments is forbidden.`,
          );
        } else {
          const arg = node.arguments[0];
          if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
            const spec = arg.text;
            requiredModules.add(spec);
            if (!ALLOWED_SANDBOX_MODULES.has(spec)) {
              violations.push(
                `${formatLoc(node)}: Disallowed module "${spec}" in require(). Allowed sandbox modules: ${[...ALLOWED_SANDBOX_MODULES].join(", ")}.`,
              );
            }
          } else {
            violations.push(
              `${formatLoc(node)}: Dynamic require() with non-literal argument "${arg.getText(sf)}" is forbidden.`,
            );
          }
        }
      } else if (ts.isIdentifier(node.expression)) {
        if (node.expression.text === "eval") {
          violations.push(`${formatLoc(node)}: eval() is forbidden in sandboxed preload bundles.`);
        } else if (node.expression.text === "Function") {
          violations.push(
            `${formatLoc(node)}: Function() constructor is forbidden in sandboxed preload bundles.`,
          );
        }
      }
    }

    // 3. Ban `new Function(...)`.
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "Function"
    ) {
      violations.push(
        `${formatLoc(node)}: new Function() is forbidden in sandboxed preload bundles.`,
      );
    }

    // 4. Ban indirect `require` aliasing (using `require` as a value outside callee position).
    if (ts.isIdentifier(node) && node.text === "require") {
      const parent = node.parent;
      const isDirectCallee = ts.isCallExpression(parent) && parent.expression === node;
      const isPropertyName =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isMethodDeclaration(parent) && parent.name === node);
      if (!isDirectCallee && !isPropertyName) {
        violations.push(
          `${formatLoc(node)}: Indirect reference/aliasing of "require" is forbidden in sandboxed preload bundles.`,
        );
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);

  return {
    ok: violations.length === 0,
    violations,
    requiredModules: [...requiredModules].sort(),
  };
}

/**
 * Executes the preload bundle inside a locked-down `node:vm` context exposing only
 * Chromium sandbox-allowed modules (`electron`, `events`, `timers`, `url`) and verifies
 * that `window.openAgentsDesktop` exposes every expected `DesktopBridgeApi` and `PlatformBridge` key.
 */
export function executePreloadInSandbox(source, options = {}) {
  const filename = options.filename ?? "dist/preload/index.cjs";
  const expectedApiKeys = options.expectedApiKeys ?? [];
  const expectedBridgeKeys = options.expectedBridgeKeys ?? [];

  const exposed = new Map();
  const ipcListeners = new Map();
  const runtimeRequiredModules = new Set();
  const violations = [];

  const electronMock = {
    contextBridge: {
      exposeInMainWorld(apiKey, api) {
        if (typeof apiKey !== "string" || apiKey.length === 0) {
          throw new TypeError("contextBridge.exposeInMainWorld requires a non-empty string key.");
        }
        exposed.set(apiKey, api);
      },
    },
    ipcRenderer: {
      on(channel, listener) {
        const list = ipcListeners.get(channel) ?? [];
        list.push(listener);
        ipcListeners.set(channel, list);
        return electronMock.ipcRenderer;
      },
      once(channel, listener) {
        const list = ipcListeners.get(channel) ?? [];
        list.push(listener);
        ipcListeners.set(channel, list);
        return electronMock.ipcRenderer;
      },
      removeListener(channel, listener) {
        const list = ipcListeners.get(channel);
        if (list) {
          ipcListeners.set(
            channel,
            list.filter((fn) => fn !== listener),
          );
        }
        return electronMock.ipcRenderer;
      },
      removeAllListeners(channel) {
        ipcListeners.delete(channel);
        return electronMock.ipcRenderer;
      },
      send() {},
      sendSync() {
        return undefined;
      },
      invoke() {
        return Promise.resolve(undefined);
      },
    },
  };

  function sandboxRequire(specifier) {
    if (typeof specifier !== "string" || !ALLOWED_SANDBOX_MODULES.has(specifier)) {
      throw new Error(
        `Sandbox blocked require(${JSON.stringify(specifier)}). Allowed: ${[...ALLOWED_SANDBOX_MODULES].join(", ")}`,
      );
    }
    runtimeRequiredModules.add(specifier);
    switch (specifier) {
      case "electron":
        return electronMock;
      case "events":
        return events;
      case "timers":
        return timers;
      case "url":
        return url;
      default:
        throw new Error(`Unexpected sandbox module "${specifier}"`);
    }
  }

  const moduleObj = { exports: {} };
  const minimalProcess = Object.freeze({
    platform: process.platform,
    arch: process.arch,
    sandboxed: true,
    type: "renderer",
    versions: Object.freeze({
      node: process.versions.node,
      chrome: "sandbox",
      electron: "sandbox",
    }),
    env: Object.freeze({}),
    nextTick: (cb, ...args) => queueMicrotask(() => cb(...args)),
  });

  const sandboxGlobals = {
    require: sandboxRequire,
    module: moduleObj,
    exports: moduleObj.exports,
    process: minimalProcess,
    console,
    Buffer,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
  };
  sandboxGlobals.global = sandboxGlobals;
  sandboxGlobals.globalThis = sandboxGlobals;
  sandboxGlobals.window = sandboxGlobals;
  sandboxGlobals.self = sandboxGlobals;

  const context = vm.createContext(sandboxGlobals, {
    name: "openagents-preload-sandbox",
    codeGeneration: {
      strings: false,
      wasm: false,
    },
  });

  try {
    const script = new vm.Script(source, { filename });
    script.runInContext(context, { timeout: 5000 });
  } catch (err) {
    violations.push(
      `Sandbox execution failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return {
      ok: false,
      violations,
      exposedKeys: [...exposed.keys()],
      runtimeRequiredModules: [...runtimeRequiredModules].sort(),
      apiMethodCount: 0,
      bridgeMethodCount: 0,
    };
  }

  const desktopApi = exposed.get("openAgentsDesktop");
  if (!desktopApi || typeof desktopApi !== "object") {
    violations.push(
      `Preload did not expose "openAgentsDesktop" via contextBridge.exposeInMainWorld(). Exposed keys: [${[...exposed.keys()].join(", ")}]`,
    );
    return {
      ok: false,
      violations,
      exposedKeys: [...exposed.keys()],
      runtimeRequiredModules: [...runtimeRequiredModules].sort(),
      apiMethodCount: 0,
      bridgeMethodCount: 0,
    };
  }

  for (const member of expectedApiKeys) {
    if (member.optional) continue;
    const val = desktopApi[member.name];
    if (member.name === "bridge") {
      if (!val || typeof val !== "object") {
        violations.push(`openAgentsDesktop.bridge is missing or not an object.`);
      }
    } else if (member.kind === "method" && typeof val !== "function") {
      violations.push(
        `openAgentsDesktop.${member.name} must be a function (got ${typeof val}).`,
      );
    } else if (val === undefined) {
      violations.push(`openAgentsDesktop.${member.name} is missing.`);
    }
  }

  const bridgeObj = desktopApi.bridge;
  if (expectedBridgeKeys.length > 0) {
    if (!bridgeObj || typeof bridgeObj !== "object") {
      violations.push(`openAgentsDesktop.bridge is missing or not an object.`);
    } else {
      for (const member of expectedBridgeKeys) {
        if (member.optional) continue;
        const val = bridgeObj[member.name];
        if (member.kind === "method" && typeof val !== "function") {
          violations.push(
            `openAgentsDesktop.bridge.${member.name} must be a function (got ${typeof val}).`,
          );
        } else if (val === undefined) {
          violations.push(`openAgentsDesktop.bridge.${member.name} is missing.`);
        }
      }
    }
  }

  const apiMethodCount = Object.keys(desktopApi).filter(
    (k) => typeof desktopApi[k] === "function",
  ).length;
  const bridgeMethodCount =
    bridgeObj && typeof bridgeObj === "object"
      ? Object.keys(bridgeObj).filter((k) => typeof bridgeObj[k] === "function").length
      : 0;

  return {
    ok: violations.length === 0,
    violations,
    exposedKeys: [...exposed.keys()],
    runtimeRequiredModules: [...runtimeRequiredModules].sort(),
    apiMethodCount,
    bridgeMethodCount,
  };
}

/**
 * End-to-end verification of a preload bundle on disk against the shared contracts.
 */
export function verifyPreloadBundle(options = {}) {
  const bundlePath = options.bundlePath ?? DEFAULT_PRELOAD_BUNDLE_PATH;
  const contractsPath = options.contractsPath ?? DEFAULT_CONTRACTS_PATH;

  if (!fs.existsSync(bundlePath)) {
    return {
      ok: false,
      violations: [
        `Preload bundle not found at ${bundlePath}. Run "pnpm --filter @openagentsinc/desktop build:preload" first.`,
      ],
      requiredModules: [],
      apiMethodCount: 0,
      bridgeMethodCount: 0,
    };
  }

  const bundleSource = fs.readFileSync(bundlePath, "utf8");
  const astResult = analyzePreloadAst(bundleSource, path.basename(bundlePath));

  let expectedApiKeys = options.expectedApiKeys;
  let expectedBridgeKeys = options.expectedBridgeKeys;
  if (!expectedApiKeys || !expectedBridgeKeys) {
    const contractsSource = fs.readFileSync(contractsPath, "utf8");
    expectedApiKeys = expectedApiKeys ?? extractInterfaceKeys(contractsSource, "DesktopBridgeApi");
    expectedBridgeKeys =
      expectedBridgeKeys ?? extractInterfaceKeys(contractsSource, "PlatformBridge");
  }

  const sandboxResult = executePreloadInSandbox(bundleSource, {
    filename: path.basename(bundlePath),
    expectedApiKeys,
    expectedBridgeKeys,
  });

  const violations = [...astResult.violations, ...sandboxResult.violations];
  const requiredModules = [
    ...new Set([...astResult.requiredModules, ...sandboxResult.runtimeRequiredModules]),
  ].sort();

  return {
    ok: violations.length === 0,
    violations,
    requiredModules,
    apiMethodCount: sandboxResult.apiMethodCount,
    bridgeMethodCount: sandboxResult.bridgeMethodCount,
  };
}

// CLI entrypoint when executed directly via `node scripts/verify-preload-bundle.mjs`.
const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === url.fileURLToPath(import.meta.url);

if (isMainModule) {
  const bundleArg = process.argv[2];
  const result = verifyPreloadBundle(bundleArg ? { bundlePath: path.resolve(bundleArg) } : {});
  if (!result.ok) {
    console.error(`[verify-preload] FAILED (${result.violations.length} violation(s)):`);
    for (const violation of result.violations) {
      console.error(`  - ${violation}`);
    }
    process.exit(1);
  }
  console.log(
    `[verify-preload] OK: 0 AST violations, ${result.requiredModules.length} sandbox module(s) (${result.requiredModules.join(", ")}), ${result.apiMethodCount} openAgentsDesktop methods + ${result.bridgeMethodCount} PlatformBridge methods verified.`,
  );
}
