#!/usr/bin/env node
/**
 * OpenAgents App Design, StyleX, & Anti-Regression CI Gate.
 *
 * Enforces hard invariants across OpenAgents Desktop (and Mobile once `apps/mobile/` lands):
 *   1. Desktop StyleX mandate: every Desktop renderer `.tsx` (outside the shrinking legacy allowlist)
 *      must use `@stylexjs/stylex` and never mix `{...stylex.props(...)}` with a separate overriding
 *      `className` or `style` prop on the same JSX element.
 *   2. Global CSS downward ratchet: `apps/desktop/src/renderer/styles.css` (`<= 2,740` LOC) and
 *      `apps/desktop/src/renderer/desktop-sidebar.css` (`<= 1,417` LOC) may only shrink, never grow.
 *   3. Zero internal jargon in visible UI text, placeholders, labels, and tooltips.
 *   4. Single source of truth: when `apps/mobile/src` is present, zero deep relative `../packages/`
 *      imports and no dead `apps/mobile/src/screens/RoutinesSheet.tsx`.
 *   5. No default `session/prompt` idle timeout kill switch: `DEFAULT_PROMPT_IDLE_TIMEOUT_MS` in
 *      `apps/desktop/src/main/acpBridge.ts` must remain `null`.
 *   6. Thin screen & panel LOC budgets (`<= 350` for Mobile screens outside the shrinking legacy list;
 *      `<= 360` for Desktop Settings panels).
 */
import fs from "node:fs";
import path from "node:path";
import url from "node:url";
import ts from "typescript";

const SCRIPT_DIR = path.dirname(url.fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

/** Shrinking-only allowlist of legacy pre-StyleX Desktop renderer files. Never add new entries. */
export const LEGACY_NON_STYLEX_DESKTOP_FILES = new Set([
  "main.tsx",
]);

/** Legacy oversized Mobile screens allowlist — emptied in Phase 4A; every Mobile screen must stay <= 350 LOC. */
export const LEGACY_OVERSIZED_MOBILE_SCREENS = new Set([]);

export const MAX_MOBILE_SCREEN_LOC = 350;
export const MAX_DESKTOP_PANEL_LOC = 360;
/** Ratchet ceilings for global legacy CSS files. Lower these whenever legacy CSS is migrated to StyleX. */
export const MAX_DESKTOP_STYLES_CSS_LOC = 2740;
export const MAX_DESKTOP_SIDEBAR_CSS_LOC = 1417;

export const BANNED_UI_JARGON_PATTERNS = [
  { label: "$0 gate", re: /\$0\s*gate/i },
  { label: "($0 ...)", re: /\(\$0\b/i },
  { label: "gateCommand", re: /\bgateCommand\b/ },
  { label: "OT-14", re: /\bOT-14\b/ },
  { label: "CDU-A*", re: /\bCDU-A\d+\b/ },
  { label: "GB-A*", re: /\bGB-A\d+\b/ },
  { label: "DGAP-*", re: /\bDGAP-\d+\b/ },
  { label: "Zero-BYO", re: /\bZero-BYO\b/i },
  { label: "Mode 1", re: /\bMode\s+1\b/ },
  { label: "allow-all · Keychain", re: /allow-all\s*·\s*Keychain/i },
  { label: "ACP v*", re: /\bACP\s+v\d/i },
  { label: "LWW", re: /\bLWW\b/ },
  { label: "PKCE", re: /\bPKCE\b/ },
  { label: "JSONL", re: /\bJSONL\b/ },
  { label: "fsync", re: /\bfsync\b/i },
  { label: "node:sqlite", re: /node:sqlite/i },
  { label: "WAL SQLite", re: /\bWAL\s+SQLite\b/i },
  { label: "bypassPermissions", re: /\bbypassPermissions\b/ },
  { label: "blind-TLS", re: /\bblind[- ]TLS\b/i },
  { label: "ACP stdio", re: /\bACP\s+stdio\b/i },
  { label: "Verifying SHA-256", re: /Verifying\s+SHA-256/i },
  { label: "utilityProcess", re: /\butilityProcess\b/ },
];

const VISIBLE_UI_ATTRS = new Set([
  "placeholder",
  "title",
  "aria-label",
  "label",
  "subtitle",
  "description",
  "accessibilityTitle",
  "accessibilityLabel",
]);

function walkFiles(dir, predicate, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, predicate, out);
    } else if (entry.isFile() && predicate(full, entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function parseTsx(source, filename) {
  return ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
    filename.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function formatLineCol(sf, node, relPath) {
  const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  return `${relPath}:${line + 1}:${character + 1}`;
}

/**
 * Checks a TSX source string for JSX elements that mix `{...stylex.props(...)}` with
 * a separate overriding `className` or `style` attribute on the same element.
 */
export function findStylexOverrideViolations(source, relPath) {
  const violations = [];
  if (!source.includes("stylex.props")) return violations;
  const sf = parseTsx(source, relPath);

  function visit(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      let hasStylexSpread = false;
      let conflictingAttr = null;
      for (const prop of node.attributes.properties) {
        if (ts.isJsxSpreadAttribute(prop)) {
          const exprText = prop.expression.getText(sf);
          if (exprText.includes("stylex.props(")) {
            hasStylexSpread = true;
          }
        } else if (ts.isJsxAttribute(prop)) {
          const name = prop.name.getText(sf);
          if (name === "className" || name === "style") {
            conflictingAttr = name;
          }
        }
      }
      if (hasStylexSpread && conflictingAttr) {
        violations.push(
          `${formatLineCol(sf, node, relPath)}: JSX element spreads stylex.props(...) alongside separate '${conflictingAttr}' prop (merge className/style explicitly instead).`,
        );
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return violations;
}

/**
 * Checks visible JSX text and UI copy attributes in a TSX file for banned internal jargon.
 */
export function findUiJargonViolations(source, relPath) {
  const violations = [];
  const sf = parseTsx(source, relPath);

  function checkText(text, node) {
    const clean = text.trim();
    if (!clean) return;
    for (const { label, re } of BANNED_UI_JARGON_PATTERNS) {
      if (re.test(clean)) {
        violations.push(
          `${formatLineCol(sf, node, relPath)}: Banned UI jargon '${label}' in visible copy: ${JSON.stringify(clean.slice(0, 90))}`,
        );
      }
    }
  }

  function extractStaticString(expr) {
    if (!expr) return null;
    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
      return expr.text;
    }
    if (ts.isTemplateExpression(expr)) {
      return [expr.head.text, ...expr.templateSpans.map((s) => s.literal.text)].join(" ");
    }
    if (ts.isConditionalExpression(expr)) {
      return [extractStaticString(expr.whenTrue), extractStaticString(expr.whenFalse)]
        .filter(Boolean)
        .join(" ");
    }
    return null;
  }

  function visit(node) {
    if (ts.isJsxText(node)) {
      checkText(node.getText(sf), node);
    } else if (ts.isJsxAttribute(node)) {
      const attrName = node.name.getText(sf);
      if (VISIBLE_UI_ATTRS.has(attrName) && node.initializer) {
        if (ts.isStringLiteral(node.initializer)) {
          checkText(node.initializer.text, node.initializer);
        } else if (ts.isJsxExpression(node.initializer) && node.initializer.expression) {
          const text = extractStaticString(node.initializer.expression);
          if (text) checkText(text, node.initializer);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return violations;
}

/**
 * Checks string and template literals in `.ts` UI model, fixture, and preset files
 * for banned internal jargon (such as `$0 gate` or `($0 when empty)`).
 */
export function findUiModelStringJargonViolations(source, relPath) {
  const violations = [];
  const sf = parseTsx(source, relPath);

  function checkText(text, node) {
    const clean = text.trim();
    if (!clean) return;
    for (const { label, re } of BANNED_UI_JARGON_PATTERNS) {
      if (re.test(clean)) {
        violations.push(
          `${formatLineCol(sf, node, relPath)}: Banned UI jargon '${label}' in UI model/preset copy: ${JSON.stringify(clean.slice(0, 90))}`,
        );
      }
    }
  }

  function visit(node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      checkText(node.text, node);
    } else if (ts.isTemplateExpression(node)) {
      const joined = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(" ");
      checkText(joined, node);
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return violations;
}

/**
 * Verifies that `DEFAULT_PROMPT_IDLE_TIMEOUT_MS` in `acpBridge.ts` is initialized to `null`.
 */
export function verifyAcpPromptTimeoutPolicy(source, relPath = "apps/desktop/src/main/acpBridge.ts") {
  const sf = parseTsx(source, relPath);
  let found = false;
  const violations = [];

  function visit(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      if (node.name.text === "DEFAULT_PROMPT_IDLE_TIMEOUT_MS") {
        found = true;
        if (!node.initializer || node.initializer.kind !== ts.SyntaxKind.NullKeyword) {
          violations.push(
            `${formatLineCol(sf, node, relPath)}: DEFAULT_PROMPT_IDLE_TIMEOUT_MS must be null (got '${node.initializer?.getText(sf) ?? "undefined"}') so long scheduled Autopilot runs are never killed.`,
          );
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);

  if (!found) {
    violations.push(`${relPath}: Missing DEFAULT_PROMPT_IDLE_TIMEOUT_MS declaration.`);
  }
  return violations;
}

/**
 * Returns true when a `.tsx` file is a pure re-export shim pointing at `@openagentsinc/ui-kit/dom`
 * (containing zero local JSX elements, delegating StyleX compliance to `verify:ui-kit`).
 */
export function isUiKitDomReExportShim(source, relPath) {
  const sf = parseTsx(source, relPath);
  let hasUiKitDomExport = false;
  let hasLocalJsx = false;

  function visit(node) {
    if (
      ts.isJsxElement(node) ||
      ts.isJsxSelfClosingElement(node) ||
      ts.isJsxFragment(node)
    ) {
      hasLocalJsx = true;
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === "@openagentsinc/ui-kit/dom"
    ) {
      hasUiKitDomExport = true;
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return hasUiKitDomExport && !hasLocalJsx;
}

export function runDesignAudit(repoRoot = DEFAULT_REPO_ROOT) {
  const violations = [];

  // 1. Desktop StyleX mandate + stylex override anti-pattern check
  const desktopRendererDir = path.join(repoRoot, "apps/desktop/src/renderer");
  const desktopTsxFiles = walkFiles(
    desktopRendererDir,
    (_full, name) => name.endsWith(".tsx") && !name.endsWith(".test.tsx"),
  );
  for (const full of desktopTsxFiles) {
    const name = path.basename(full);
    const rel = path.relative(repoRoot, full).split(path.sep).join("/");
    const src = fs.readFileSync(full, "utf8");

    if (!LEGACY_NON_STYLEX_DESKTOP_FILES.has(name) && !isUiKitDomReExportShim(src, rel)) {
      if (!src.includes("@stylexjs/stylex") || !src.includes("stylex.props(")) {
        violations.push(
          `${rel}: Desktop renderer component must use @stylexjs/stylex (stylex.create + stylex.props).`,
        );
      }
    }
    violations.push(...findStylexOverrideViolations(src, rel));
    violations.push(...findUiJargonViolations(src, rel));

    // Desktop Settings panel LOC budget
    if (name.endsWith("Panel.tsx") && name !== "FileEditorPanel.tsx") {
      const loc = src.split("\n").length;
      if (loc > MAX_DESKTOP_PANEL_LOC) {
        violations.push(
          `${rel}: Desktop panel is ${loc} LOC (max ${MAX_DESKTOP_PANEL_LOC} LOC). Extract helpers or subcomponents.`,
        );
      }
    }
  }

  // 1b. UI model & preset `.ts` files zero-jargon check
  const uiModelPaths = [
    ...walkFiles(
      path.join(repoRoot, "packages/ui-kit/src/models"),
      (_f, name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
    ),
    ...walkFiles(
      path.join(repoRoot, "packages/ui-kit/src/fixtures"),
      (_f, name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
    ),
    ...walkFiles(
      desktopRendererDir,
      (_f, name) =>
        (name.endsWith("Logic.ts") || name.endsWith("Config.ts")) && !name.endsWith(".test.ts"),
    ),
  ];
  const routinePresetsPath = path.join(repoRoot, "packages/shared/src/app/routinePresets.ts");
  if (fs.existsSync(routinePresetsPath)) {
    uiModelPaths.push(routinePresetsPath);
  }
  for (const full of uiModelPaths) {
    const rel = path.relative(repoRoot, full).split(path.sep).join("/");
    const src = fs.readFileSync(full, "utf8");
    violations.push(...findUiModelStringJargonViolations(src, rel));
  }

  // 2. Global CSS downward ratchets (styles.css & desktop-sidebar.css)
  const stylesCssPath = path.join(desktopRendererDir, "styles.css");
  if (fs.existsSync(stylesCssPath)) {
    const cssLoc = fs.readFileSync(stylesCssPath, "utf8").split("\n").length;
    if (cssLoc > MAX_DESKTOP_STYLES_CSS_LOC) {
      violations.push(
        `apps/desktop/src/renderer/styles.css: ${cssLoc} LOC exceeds ratchet ceiling (${MAX_DESKTOP_STYLES_CSS_LOC} LOC). Style new Desktop UI with StyleX instead of global CSS.`,
      );
    }
  }
  const sidebarCssPath = path.join(desktopRendererDir, "desktop-sidebar.css");
  if (fs.existsSync(sidebarCssPath)) {
    const sidebarLoc = fs.readFileSync(sidebarCssPath, "utf8").split("\n").length;
    if (sidebarLoc > MAX_DESKTOP_SIDEBAR_CSS_LOC) {
      violations.push(
        `apps/desktop/src/renderer/desktop-sidebar.css: ${sidebarLoc} LOC exceeds ratchet ceiling (${MAX_DESKTOP_SIDEBAR_CSS_LOC} LOC). Style new Desktop UI with StyleX instead of global CSS.`,
      );
    }
  }

  // 3. Mobile UI jargon + screen LOC budget + dead RoutinesSheet guard (active once apps/mobile/src lands)
  const mobileSrcDir = path.join(repoRoot, "apps/mobile/src");
  let mobileTsxCount = 0;
  if (fs.existsSync(mobileSrcDir)) {
    const mobileUiDirs = [
      path.join(mobileSrcDir, "screens"),
      path.join(mobileSrcDir, "components"),
    ];
    for (const dir of mobileUiDirs) {
      for (const full of walkFiles(
        dir,
        (_f, name) => name.endsWith(".tsx") && !name.endsWith(".test.tsx"),
      )) {
        mobileTsxCount += 1;
        const rel = path.relative(repoRoot, full).split(path.sep).join("/");
        const src = fs.readFileSync(full, "utf8");
        violations.push(...findUiJargonViolations(src, rel));

        if (dir.endsWith("screens")) {
          const name = path.basename(full);
          if (!LEGACY_OVERSIZED_MOBILE_SCREENS.has(name)) {
            const loc = src.split("\n").length;
            if (loc > MAX_MOBILE_SCREEN_LOC) {
              violations.push(
                `${rel}: Mobile screen is ${loc} LOC (max ${MAX_MOBILE_SCREEN_LOC} LOC per DESIGN_GUIDE.md).`,
              );
            }
          }
        }
      }
    }

    const deadRoutinesSheet = path.join(mobileSrcDir, "screens/RoutinesSheet.tsx");
    if (fs.existsSync(deadRoutinesSheet)) {
      violations.push(
        `apps/mobile/src/screens/RoutinesSheet.tsx: Dead duplicate screen must stay removed (use apps/mobile/src/screens/RoutinesScreen.tsx).`,
      );
    }

    // Deep relative ../packages/ import guard inside apps/mobile/src
    const mobileAllFiles = walkFiles(
      mobileSrcDir,
      (_f, name) => /\.[cm]?[jt]sx?$/.test(name),
    );
    const deepPkgRe = /from\s+["'](?:\.\.\/)+packages\//;
    for (const full of mobileAllFiles) {
      const src = fs.readFileSync(full, "utf8");
      if (deepPkgRe.test(src)) {
        const rel = path.relative(repoRoot, full).split(path.sep).join("/");
        violations.push(
          `${rel}: Relative import into '../packages/' is forbidden. Import via '@openagentsinc/*' workspace packages.`,
        );
      }
    }
  }

  // 4. ACP session/prompt default idle timeout guard
  const acpBridgePath = path.join(repoRoot, "apps/desktop/src/main/acpBridge.ts");
  if (fs.existsSync(acpBridgePath)) {
    violations.push(
      ...verifyAcpPromptTimeoutPolicy(
        fs.readFileSync(acpBridgePath, "utf8"),
        "apps/desktop/src/main/acpBridge.ts",
      ),
    );
  }

  return {
    ok: violations.length === 0,
    violations,
    stats: {
      desktopTsxCount: desktopTsxFiles.length,
      mobileTsxCount,
    },
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(url.fileURLToPath(import.meta.url))
) {
  const result = runDesignAudit(DEFAULT_REPO_ROOT);
  if (!result.ok) {
    console.error(`[verify-design] FAILED with ${result.violations.length} violation(s):`);
    for (const v of result.violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }
  const mobileNote =
    result.stats.mobileTsxCount > 0 ? `, ${result.stats.mobileTsxCount} Mobile TSX files` : "";
  console.log(
    `[verify-design] OK: ${result.stats.desktopTsxCount} Desktop TSX files${mobileNote} verified (StyleX, zero jargon, CSS ratchet, LOC caps, ACP timeout policy).`,
  );
}
