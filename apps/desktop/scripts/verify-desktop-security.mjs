#!/usr/bin/env node
/**
 * Desktop Electron Security Policy & Static Audit Gate (`docs/desktop-spec.md` §5.1 & §7).
 *
 * Enforces three fail-closed security invariants:
 *   1. `security/electron-fuses.json` specifies every required P0 Electron fuse with its exact
 *      hardened boolean value (failing closed if any fuse is missing, non-boolean, or weakened).
 *   2. `src/main/index.ts` instantiates `BrowserWindow` with hardened `webPreferences`
 *      (`sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`,
 *      `allowRunningInsecureContent: false`) and never sets weakened security flags.
 *   3. `src/main/bridgeIpc.ts` routes all IPC registrations through `DesktopIpc` (`createTrustedIpc`)
 *      with zero raw `ipcMain.handle` / `ipcMain.on` (or `handleOnce` / `once` / `addListener`) calls.
 */
import fs from "node:fs";
import path from "node:path";
import url from "node:url";
import ts from "typescript";

export const REQUIRED_ELECTRON_FUSES = Object.freeze({
  RunAsNode: false,
  EnableCookieEncryption: true,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableNodeCliInspectArguments: false,
  EnableEmbeddedAsarIntegrityValidation: true,
  OnlyLoadAppFromAsar: true,
  LoadBrowserProcessSpecificV8Snapshot: false,
  GrantFileProtocolExtraPrivileges: false,
});

export const REQUIRED_WEB_PREFERENCES = Object.freeze({
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
});

const EXTRA_FORBIDDEN_TRUE_WEB_PREFERENCES = new Set([
  "nodeIntegrationInWorker",
  "nodeIntegrationInSubFrames",
  "experimentalFeatures",
]);

export const FORBIDDEN_IPC_MAIN_METHODS = new Set([
  "handle",
  "handleOnce",
  "on",
  "once",
  "addListener",
]);

const SCRIPT_DIR = path.dirname(url.fileURLToPath(import.meta.url));
export const DEFAULT_FUSES_POLICY_PATH = path.resolve(
  SCRIPT_DIR,
  "../security/electron-fuses.json",
);
export const DEFAULT_MAIN_ENTRY_PATH = path.resolve(SCRIPT_DIR, "../src/main/index.ts");
export const DEFAULT_BRIDGE_IPC_PATH = path.resolve(SCRIPT_DIR, "../src/main/bridgeIpc.ts");

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getPropertyNameText(nameNode) {
  if (!nameNode) return null;
  if (ts.isIdentifier(nameNode) || ts.isStringLiteral(nameNode) || ts.isNumericLiteral(nameNode)) {
    return nameNode.text;
  }
  return null;
}

function getBooleanLiteralValue(expr) {
  if (!expr) return null;
  if (expr.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (expr.kind === ts.SyntaxKind.FalseKeyword) return false;
  return null;
}

function formatLoc(sf, node, filename) {
  const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  return `${filename}:${line + 1}:${character + 1}`;
}

/**
 * Validates the Electron Fuses policy manifest (JSON string or parsed object).
 * Fails closed if JSON is invalid or any required P0 fuse is missing, non-boolean, or weakened.
 */
export function verifyElectronFusesPolicy(
  policyInput,
  filename = "security/electron-fuses.json",
) {
  const violations = [];
  const checkedFuses = Object.keys(REQUIRED_ELECTRON_FUSES);

  let parsed = policyInput;
  if (typeof policyInput === "string") {
    try {
      parsed = JSON.parse(policyInput);
    } catch (err) {
      violations.push(
        `${filename}: Failed to parse Electron fuses JSON: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { ok: false, violations, checkedFuses };
    }
  }

  if (!isPlainObject(parsed)) {
    violations.push(`${filename}: Electron fuses policy must be a JSON object.`);
    return { ok: false, violations, checkedFuses };
  }

  let fusesMap = parsed;
  if (Object.prototype.hasOwnProperty.call(parsed, "fuses")) {
    if (!isPlainObject(parsed.fuses)) {
      violations.push(`${filename}: "fuses" field must be an object mapping fuse names to booleans.`);
      return { ok: false, violations, checkedFuses };
    }
    fusesMap = parsed.fuses;
  }

  for (const [fuseName, expectedValue] of Object.entries(REQUIRED_ELECTRON_FUSES)) {
    if (
      !Object.prototype.hasOwnProperty.call(fusesMap, fuseName) ||
      fusesMap[fuseName] === undefined
    ) {
      violations.push(
        `${filename}: Missing required Electron fuse "${fuseName}" (expected ${expectedValue}).`,
      );
      continue;
    }
    const actualValue = fusesMap[fuseName];
    if (typeof actualValue !== "boolean") {
      violations.push(
        `${filename}: Electron fuse "${fuseName}" must be boolean ${expectedValue} (got ${typeof actualValue}).`,
      );
      continue;
    }
    if (actualValue !== expectedValue) {
      violations.push(
        `${filename}: Weakened Electron fuse "${fuseName}": expected ${expectedValue}, got ${actualValue}.`,
      );
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    checkedFuses,
  };
}

/**
 * Statically audits `src/main/index.ts` via TypeScript's AST parser to ensure every
 * `BrowserWindow` enforces hardened `webPreferences` and no weakened security flags exist.
 */
export function analyzeMainWindowSecurity(source, filename = "src/main/index.ts") {
  const sf = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  const violations = [];
  let browserWindowCount = 0;
  const auditedWebPrefNodes = new Set();

  function isBrowserWindowCallee(expr) {
    if (ts.isIdentifier(expr) && expr.text === "BrowserWindow") {
      return true;
    }
    if (ts.isPropertyAccessExpression(expr) && expr.name.text === "BrowserWindow") {
      return true;
    }
    return false;
  }

  function auditWebPreferencesObject(webPrefsObj, locNode) {
    auditedWebPrefNodes.add(webPrefsObj);
    const seen = new Map();

    for (const prop of webPrefsObj.properties) {
      if (ts.isSpreadAssignment(prop)) {
        violations.push(
          `${formatLoc(sf, prop, filename)}: Spread assignment inside BrowserWindow.webPreferences prevents static security verification.`,
        );
        continue;
      }
      if (!ts.isPropertyAssignment(prop)) {
        continue;
      }
      const key = getPropertyNameText(prop.name);
      if (!key) continue;
      seen.set(key, prop);

      if (EXTRA_FORBIDDEN_TRUE_WEB_PREFERENCES.has(key)) {
        const boolVal = getBooleanLiteralValue(prop.initializer);
        if (boolVal !== false) {
          violations.push(
            `${formatLoc(sf, prop, filename)}: Forbidden BrowserWindow.webPreferences.${key} must not be enabled (got ${prop.initializer.getText(sf)}).`,
          );
        }
      }
    }

    for (const [key, expectedValue] of Object.entries(REQUIRED_WEB_PREFERENCES)) {
      const prop = seen.get(key);
      if (!prop) {
        violations.push(
          `${formatLoc(sf, locNode, filename)}: BrowserWindow.webPreferences is missing required "${key}: ${expectedValue}".`,
        );
        continue;
      }
      const boolVal = getBooleanLiteralValue(prop.initializer);
      if (boolVal === null) {
        violations.push(
          `${formatLoc(sf, prop, filename)}: BrowserWindow.webPreferences.${key} must be static boolean literal ${expectedValue} (got "${prop.initializer.getText(sf)}").`,
        );
      } else if (boolVal !== expectedValue) {
        violations.push(
          `${formatLoc(sf, prop, filename)}: Weakened BrowserWindow.webPreferences.${key}: expected ${expectedValue}, got ${boolVal}.`,
        );
      }
    }
  }

  function visit(node) {
    if (ts.isNewExpression(node) && isBrowserWindowCallee(node.expression)) {
      browserWindowCount += 1;
      const args = node.arguments ?? [];
      const optionsArg = args[0];
      if (!optionsArg || !ts.isObjectLiteralExpression(optionsArg)) {
        violations.push(
          `${formatLoc(sf, node, filename)}: BrowserWindow must receive a static options object literal with hardened webPreferences.`,
        );
      } else {
        const webPrefsProp = optionsArg.properties.find(
          (p) => ts.isPropertyAssignment(p) && getPropertyNameText(p.name) === "webPreferences",
        );
        if (
          !webPrefsProp ||
          !ts.isPropertyAssignment(webPrefsProp) ||
          !ts.isObjectLiteralExpression(webPrefsProp.initializer)
        ) {
          violations.push(
            `${formatLoc(sf, node, filename)}: BrowserWindow options must declare a static webPreferences object literal.`,
          );
        } else {
          auditWebPreferencesObject(webPrefsProp.initializer, webPrefsProp);
        }
      }
    }

    // Catch weakened security properties anywhere else in the file (e.g., helper config objects).
    if (ts.isPropertyAssignment(node) && !auditedWebPrefNodes.has(node.parent)) {
      const key = getPropertyNameText(node.name);
      if (key && Object.prototype.hasOwnProperty.call(REQUIRED_WEB_PREFERENCES, key)) {
        const expectedValue = REQUIRED_WEB_PREFERENCES[key];
        const boolVal = getBooleanLiteralValue(node.initializer);
        if (boolVal !== null && boolVal !== expectedValue) {
          violations.push(
            `${formatLoc(sf, node, filename)}: Weakened security option "${key}: ${boolVal}" (must be ${expectedValue}).`,
          );
        }
      } else if (key && EXTRA_FORBIDDEN_TRUE_WEB_PREFERENCES.has(key)) {
        const boolVal = getBooleanLiteralValue(node.initializer);
        if (boolVal === true) {
          violations.push(
            `${formatLoc(sf, node, filename)}: Forbidden security option "${key}: true".`,
          );
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);

  if (browserWindowCount === 0) {
    violations.push(`${filename}: No BrowserWindow instantiation found to audit.`);
  }

  return {
    ok: violations.length === 0,
    violations,
    browserWindowCount,
  };
}

/**
 * Statically audits `src/main/bridgeIpc.ts` via TypeScript's AST parser to ensure zero raw
 * `ipcMain.handle` / `ipcMain.on` (or aliased) registrations exist and `createTrustedIpc` is used.
 */
export function analyzeBridgeIpcSecurity(source, filename = "src/main/bridgeIpc.ts") {
  const sf = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  const violations = [];
  let usesTrustedIpc = false;

  function isIpcMainExpr(expr) {
    if (ts.isIdentifier(expr) && expr.text === "ipcMain") {
      return true;
    }
    if (ts.isPropertyAccessExpression(expr) && expr.name.text === "ipcMain") {
      return true;
    }
    return false;
  }

  function extractForbiddenIpcMethod(expr) {
    if (ts.isPropertyAccessExpression(expr) && isIpcMainExpr(expr.expression)) {
      const method = expr.name.text;
      if (FORBIDDEN_IPC_MAIN_METHODS.has(method)) {
        return method;
      }
    }
    if (
      ts.isElementAccessExpression(expr) &&
      isIpcMainExpr(expr.expression) &&
      expr.argumentExpression &&
      (ts.isStringLiteral(expr.argumentExpression) ||
        ts.isNoSubstitutionTemplateLiteral(expr.argumentExpression))
    ) {
      const method = expr.argumentExpression.text;
      if (FORBIDDEN_IPC_MAIN_METHODS.has(method)) {
        return method;
      }
    }
    return null;
  }

  function visit(node) {
    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression) && node.expression.text === "createTrustedIpc") {
        usesTrustedIpc = true;
      }
      const forbiddenMethod = extractForbiddenIpcMethod(node.expression);
      if (forbiddenMethod) {
        violations.push(
          `${formatLoc(sf, node, filename)}: Raw ipcMain.${forbiddenMethod}() is forbidden; route all IPC handlers through DesktopIpc (createTrustedIpc).`,
        );
      }
    }

    // Catch aliasing like `const h = ipcMain.handle` (outside a CallExpression callee already flagged).
    if (
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      !(ts.isCallExpression(node.parent) && node.parent.expression === node)
    ) {
      const forbiddenMethod = extractForbiddenIpcMethod(node);
      if (forbiddenMethod) {
        violations.push(
          `${formatLoc(sf, node, filename)}: Direct reference to ipcMain.${forbiddenMethod} is forbidden; route all IPC handlers through DesktopIpc (createTrustedIpc).`,
        );
      }
    }

    // Catch destructuring like `const { handle, on } = ipcMain`.
    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer &&
      isIpcMainExpr(node.initializer)
    ) {
      for (const element of node.name.elements) {
        const propName = element.propertyName
          ? getPropertyNameText(element.propertyName)
          : ts.isIdentifier(element.name)
            ? element.name.text
            : null;
        if (propName && FORBIDDEN_IPC_MAIN_METHODS.has(propName)) {
          violations.push(
            `${formatLoc(sf, element, filename)}: Destructuring ipcMain.${propName} is forbidden; route all IPC handlers through DesktopIpc (createTrustedIpc).`,
          );
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);

  if (!usesTrustedIpc) {
    violations.push(
      `${filename}: Expected createTrustedIpc(ipcMain, ...) to enforce sender-verified DesktopIpc routing.`,
    );
  }

  return {
    ok: violations.length === 0,
    violations,
    usesTrustedIpc,
  };
}

/**
 * End-to-end verification of Desktop Electron security posture on disk:
 *   - `security/electron-fuses.json`
 *   - `src/main/index.ts`
 *   - `src/main/bridgeIpc.ts`
 */
export function verifyDesktopSecurity(options = {}) {
  const fusesPolicyPath = options.fusesPolicyPath ?? DEFAULT_FUSES_POLICY_PATH;
  const mainEntryPath = options.mainEntryPath ?? DEFAULT_MAIN_ENTRY_PATH;
  const bridgeIpcPath = options.bridgeIpcPath ?? DEFAULT_BRIDGE_IPC_PATH;

  const fuses = fs.existsSync(fusesPolicyPath)
    ? verifyElectronFusesPolicy(
        fs.readFileSync(fusesPolicyPath, "utf8"),
        path.basename(fusesPolicyPath),
      )
    : {
        ok: false,
        violations: [`Electron fuses policy not found at ${fusesPolicyPath}.`],
        checkedFuses: Object.keys(REQUIRED_ELECTRON_FUSES),
      };

  const mainWindow = fs.existsSync(mainEntryPath)
    ? analyzeMainWindowSecurity(
        fs.readFileSync(mainEntryPath, "utf8"),
        path.basename(mainEntryPath),
      )
    : {
        ok: false,
        violations: [`Main entry file not found at ${mainEntryPath}.`],
        browserWindowCount: 0,
      };

  const bridgeIpc = fs.existsSync(bridgeIpcPath)
    ? analyzeBridgeIpcSecurity(
        fs.readFileSync(bridgeIpcPath, "utf8"),
        path.basename(bridgeIpcPath),
      )
    : {
        ok: false,
        violations: [`Bridge IPC file not found at ${bridgeIpcPath}.`],
        usesTrustedIpc: false,
      };

  const violations = [...fuses.violations, ...mainWindow.violations, ...bridgeIpc.violations];

  return {
    ok: violations.length === 0,
    violations,
    fuses,
    mainWindow,
    bridgeIpc,
  };
}

// CLI entrypoint when executed directly via `node scripts/verify-desktop-security.mjs`.
const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === url.fileURLToPath(import.meta.url);

if (isMainModule) {
  const result = verifyDesktopSecurity();
  if (!result.ok) {
    console.error(`[verify-security] FAILED (${result.violations.length} violation(s)):`);
    for (const violation of result.violations) {
      console.error(`  - ${violation}`);
    }
    process.exit(1);
  }
  console.log(
    `[verify-security] OK: ${result.fuses.checkedFuses.length} Electron fuses, ${result.mainWindow.browserWindowCount} BrowserWindow(s), and DesktopIpc routing verified.`,
  );
}
