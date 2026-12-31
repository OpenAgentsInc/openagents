#!/usr/bin/env node
/**
 * OpenAgents `@openagentsinc/ui-kit` DOM + Native Parity, Story Coverage, & StyleX CI Gate.
 *
 * Enforces:
 *   1. Every component in `UI_KIT_REGISTRY` (`packages/ui-kit/src/contracts/index.ts`) declares
 *      non-empty `platforms` (`"dom"` and/or `"native"`) and has:
 *      - a matching export in `packages/ui-kit/src/dom/index.ts` and `src/dom/<Name>.tsx`
 *        (when `"dom"` is in `platforms`),
 *      - a matching export in `packages/ui-kit/src/native/index.ts` and `src/native/<Name>.tsx`
 *        (when `"native"` is in `platforms`),
 *      - a matching fixture entry in `UI_KIT_FIXTURES` (`packages/ui-kit/src/fixtures/index.ts`),
 *      - a `*.stories.tsx` file referencing the component and `@openagentsinc/ui-kit/fixtures`
 *        (when `"dom"` is in `platforms`).
 *   2. Every `.tsx` component file in `packages/ui-kit/src/dom/` imports `@stylexjs/stylex`,
 *      uses `stylex.props(`, has zero `{...stylex.props(...)}` + `className`/`style` overrides,
 *      and contains zero banned internal UI jargon.
 *   3. Every `.tsx` component file in `packages/ui-kit/src/native/` is pure Nitro UI:
 *      zero `@stylexjs/stylex` or `react-dom` imports, zero DOM HTML intrinsic JSX tags,
 *      and zero banned internal UI jargon.
 *   4. Non-theme files in `packages/ui-kit/src/dom/` contain zero raw `#hex` colors,
 *      zero raw `rgb()`/`rgba()`/`hsl()`/`hsla()` strings, zero raw `boxShadow` string literals,
 *      and zero magic numeric `zIndex` literals (> 1 or < 0); all must come from `@openagentsinc/design-tokens`.
 */
import fs from "node:fs";
import path from "node:path";
import url from "node:url";
import ts from "typescript";
import {
  findStylexOverrideViolations,
  findUiJargonViolations,
  findUiModelStringJargonViolations,
} from "./verify-design.mjs";

const SCRIPT_DIR = path.dirname(url.fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

const ALLOWED_PLATFORMS = new Set(["dom", "native"]);

/** Files in `packages/ui-kit/src/dom/` allowed to declare raw color literals (StyleX theme overrides). */
export const EXEMPT_DOM_RAW_LITERAL_FILES = new Set(["noirThemes.ts"]);

const RAW_HEX_COLOR_RE = /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/;
const RAW_COLOR_FN_RE = /\b(?:rgba?|hsla?)\s*\(/i;
const ALLOWED_BOX_SHADOW_KEYWORDS = new Set(["none", "inherit", "initial", "unset"]);

function formatLineCol(sf, node, relPath) {
  const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  return `${relPath}:${line + 1}:${character + 1}`;
}

/**
 * Checks a TypeScript/TSX file in `packages/ui-kit/src/dom/` for raw visual literals
 * that belong in `@openagentsinc/design-tokens` (`noirColors`, `noirElevation`, `noirZIndex`):
 *   - raw `#hex` color strings,
 *   - raw `rgb()` / `rgba()` / `hsl()` / `hsla()` color strings,
 *   - raw `boxShadow` string literals (other than CSS reset keywords like `"none"`),
 *   - magic numeric `zIndex` literals outside `{0, 1}`.
 */
export function findRawStyleLiteralViolations(source, relPath) {
  const violations = [];
  const sf = parseSource(source, relPath);

  function extractLiteralText(node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      return node.text;
    }
    if (ts.isTemplateExpression(node)) {
      return [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join("");
    }
    return null;
  }

  function extractNumericValue(expr) {
    const unwrapped = unwrapExpression(expr);
    if (!unwrapped) return null;
    if (ts.isNumericLiteral(unwrapped)) {
      return Number(unwrapped.text);
    }
    if (
      ts.isPrefixUnaryExpression(unwrapped) &&
      (unwrapped.operator === ts.SyntaxKind.MinusToken ||
        unwrapped.operator === ts.SyntaxKind.PlusToken) &&
      ts.isNumericLiteral(unwrapped.operand)
    ) {
      const n = Number(unwrapped.operand.text);
      return unwrapped.operator === ts.SyntaxKind.MinusToken ? -n : n;
    }
    return null;
  }

  function checkBoxShadowValue(expr) {
    const unwrapped = unwrapExpression(expr);
    if (!unwrapped) return;
    const text = extractLiteralText(unwrapped);
    if (text !== null) {
      const trimmed = text.trim().toLowerCase();
      if (!ALLOWED_BOX_SHADOW_KEYWORDS.has(trimmed)) {
        violations.push(
          `${formatLineCol(sf, unwrapped, relPath)}: Raw boxShadow literal ${JSON.stringify(text.slice(0, 60))} is forbidden in ui-kit DOM; use noirElevation.* from '@openagentsinc/design-tokens/tokens.stylex'.`,
        );
      }
      return;
    }
    if (ts.isObjectLiteralExpression(unwrapped)) {
      for (const prop of unwrapped.properties) {
        if (ts.isPropertyAssignment(prop)) {
          checkBoxShadowValue(prop.initializer);
        }
      }
    }
  }

  function checkZIndexValue(expr) {
    const unwrapped = unwrapExpression(expr);
    if (!unwrapped) return;
    const numeric = extractNumericValue(unwrapped);
    if (numeric !== null) {
      if (numeric > 1 || numeric < 0) {
        violations.push(
          `${formatLineCol(sf, unwrapped, relPath)}: Magic numeric zIndex literal (${numeric}) is forbidden in ui-kit DOM; use noirZIndex.* / NOIR_Z_INDEX.* from '@openagentsinc/design-tokens'.`,
        );
      }
      return;
    }
    if (ts.isObjectLiteralExpression(unwrapped)) {
      for (const prop of unwrapped.properties) {
        if (ts.isPropertyAssignment(prop)) {
          checkZIndexValue(prop.initializer);
        }
      }
    }
  }

  function visit(node) {
    if (ts.isPropertyAssignment(node)) {
      const key = getPropNameText(node.name);
      if (key === "boxShadow") {
        checkBoxShadowValue(node.initializer);
      } else if (key === "zIndex") {
        checkZIndexValue(node.initializer);
      }
    }

    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateExpression(node)
    ) {
      const text = extractLiteralText(node);
      if (text !== null) {
        if (RAW_COLOR_FN_RE.test(text)) {
          violations.push(
            `${formatLineCol(sf, node, relPath)}: Raw CSS color function literal ${JSON.stringify(text.slice(0, 60))} is forbidden in ui-kit DOM; use noirColors/noirBorder/noirElevation tokens.`,
          );
        } else if (RAW_HEX_COLOR_RE.test(text)) {
          violations.push(
            `${formatLineCol(sf, node, relPath)}: Raw hex color literal ${JSON.stringify(text.slice(0, 60))} is forbidden in ui-kit DOM; use noirColors/CODER_NOIR tokens.`,
          );
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);
  return violations;
}

function parseSource(source, filename) {
  return ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
    filename.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function walkFiles(dir, predicate, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "storybook-static") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, predicate, out);
    } else if (entry.isFile() && predicate(full, entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function unwrapExpression(expr) {
  let cur = expr;
  while (
    cur &&
    (ts.isAsExpression(cur) ||
      ts.isSatisfiesExpression(cur) ||
      ts.isParenthesizedExpression(cur))
  ) {
    cur = cur.expression;
  }
  return cur;
}

function getPropNameText(propName) {
  if (ts.isIdentifier(propName) || ts.isStringLiteral(propName)) {
    return propName.text;
  }
  return null;
}

/**
 * Extracts `{ id, name, category, platforms }` entries from `export const UI_KIT_REGISTRY = [...]`.
 */
export function extractUiKitRegistry(source, relPath = "packages/ui-kit/src/contracts/index.ts") {
  const sf = parseSource(source, relPath);
  const entries = [];

  function visit(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "UI_KIT_REGISTRY" &&
      node.initializer
    ) {
      const arrayExpr = unwrapExpression(node.initializer);
      if (arrayExpr && ts.isArrayLiteralExpression(arrayExpr)) {
        for (const elem of arrayExpr.elements) {
          const obj = unwrapExpression(elem);
          if (!obj || !ts.isObjectLiteralExpression(obj)) continue;
          let id = null;
          let name = null;
          let category = null;
          let platforms = [];
          for (const prop of obj.properties) {
            if (!ts.isPropertyAssignment(prop)) continue;
            const key = getPropNameText(prop.name);
            const val = unwrapExpression(prop.initializer);
            if (!key || !val) continue;
            if (key === "id" && ts.isStringLiteral(val)) id = val.text;
            if (key === "name" && ts.isStringLiteral(val)) name = val.text;
            if (key === "category" && ts.isStringLiteral(val)) category = val.text;
            if (key === "platforms" && ts.isArrayLiteralExpression(val)) {
              platforms = val.elements
                .map((e) => unwrapExpression(e))
                .filter((e) => e && ts.isStringLiteral(e))
                .map((e) => e.text);
            }
          }
          if (id && name) {
            entries.push({ id, name, category, platforms });
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return entries;
}

/**
 * Extracts exported value symbol names from an index barrel (`src/dom/index.ts` or `src/native/index.ts`).
 */
export function extractExportedNames(source, relPath = "packages/ui-kit/src/dom/index.ts") {
  const sf = parseSource(source, relPath);
  const names = new Set();

  for (const stmt of sf.statements) {
    if (
      ts.isExportDeclaration(stmt) &&
      !stmt.isTypeOnly &&
      stmt.exportClause &&
      ts.isNamedExports(stmt.exportClause)
    ) {
      for (const spec of stmt.exportClause.elements) {
        if (!spec.isTypeOnly) {
          names.add(spec.name.text);
        }
      }
    } else if (
      (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) &&
      stmt.name &&
      stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      names.add(stmt.name.text);
    } else if (
      ts.isVariableStatement(stmt) &&
      stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          names.add(decl.name.text);
        }
      }
    }
  }
  return names;
}

/**
 * Extracts top-level keys from `export const UI_KIT_FIXTURES = { ... }`.
 */
export function extractFixtureKeys(source, relPath = "packages/ui-kit/src/fixtures/index.ts") {
  const sf = parseSource(source, relPath);
  const keys = new Set();

  function visit(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "UI_KIT_FIXTURES" &&
      node.initializer
    ) {
      const obj = unwrapExpression(node.initializer);
      if (obj && ts.isObjectLiteralExpression(obj)) {
        for (const prop of obj.properties) {
          if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
            const key = getPropNameText(prop.name);
            if (key) keys.add(key);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return keys;
}

/**
 * Audits a native Nitro UI `.tsx` component file for forbidden DOM / StyleX leakage:
 *   - zero `@stylexjs/stylex`, `react-dom`, or `tokens.stylex` imports
 *   - zero lowercase HTML intrinsic JSX tags (`<div>`, `<span>`, `<button>`, `<input>`, etc.)
 */
export function findNativeDomLeakViolations(source, relPath) {
  const sf = parseSource(source, relPath);
  const violations = [];

  function lineCol(node) {
    const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    return `${relPath}:${line + 1}:${character + 1}`;
  }

  function visit(node) {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const spec = node.moduleSpecifier.text;
      if (
        spec === "@stylexjs/stylex" ||
        spec === "react-dom" ||
        spec.startsWith("react-dom/") ||
        spec.includes("tokens.stylex") ||
        spec.includes("/dom/")
      ) {
        violations.push(
          `${lineCol(node)}: Native Nitro UI component must not import DOM/StyleX module '${spec}'.`,
        );
      }
    } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (ts.isIdentifier(node.tagName) && /^[a-z]/.test(node.tagName.text)) {
        violations.push(
          `${lineCol(node)}: Native Nitro UI component must not render DOM HTML tag '<${node.tagName.text}>'.`,
        );
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return violations;
}

export function runUiKitAudit(repoRoot = DEFAULT_REPO_ROOT) {
  const violations = [];

  const contractsPath = path.join(repoRoot, "packages/ui-kit/src/contracts/index.ts");
  const domIndexPath = path.join(repoRoot, "packages/ui-kit/src/dom/index.ts");
  const nativeIndexPath = path.join(repoRoot, "packages/ui-kit/src/native/index.ts");
  const fixturesPath = path.join(repoRoot, "packages/ui-kit/src/fixtures/index.ts");
  const domDir = path.join(repoRoot, "packages/ui-kit/src/dom");
  const nativeDir = path.join(repoRoot, "packages/ui-kit/src/native");

  for (const required of [contractsPath, domIndexPath, fixturesPath]) {
    if (!fs.existsSync(required)) {
      const rel = path.relative(repoRoot, required).split(path.sep).join("/");
      violations.push(`${rel}: Required @openagentsinc/ui-kit file is missing.`);
    }
  }

  if (violations.length > 0) {
    for (const subDir of ["models", "fixtures"]) {
      const tsFiles = walkFiles(
        path.join(repoRoot, "packages/ui-kit/src", subDir),
        (_full, name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
      );
      for (const full of tsFiles) {
        const rel = path.relative(repoRoot, full).split(path.sep).join("/");
        const src = fs.readFileSync(full, "utf8");
        violations.push(...findUiModelStringJargonViolations(src, rel));
      }
    }

    return {
      ok: false,
      violations,
      stats: { registryCount: 0, domTsxCount: 0, nativeTsxCount: 0, storyFileCount: 0 },
    };
  }

  const registry = extractUiKitRegistry(
    fs.readFileSync(contractsPath, "utf8"),
    "packages/ui-kit/src/contracts/index.ts",
  );
  if (registry.length === 0) {
    violations.push(
      "packages/ui-kit/src/contracts/index.ts: UI_KIT_REGISTRY must declare at least one component.",
    );
  }

  const seenIds = new Set();
  const seenNames = new Set();
  let requiresNative = false;
  for (const entry of registry) {
    if (seenIds.has(entry.id)) {
      violations.push(
        `packages/ui-kit/src/contracts/index.ts: Duplicate UI_KIT_REGISTRY id '${entry.id}'.`,
      );
    }
    seenIds.add(entry.id);
    if (seenNames.has(entry.name)) {
      violations.push(
        `packages/ui-kit/src/contracts/index.ts: Duplicate UI_KIT_REGISTRY name '${entry.name}'.`,
      );
    }
    seenNames.add(entry.name);

    if (!entry.platforms || entry.platforms.length === 0) {
      violations.push(
        `packages/ui-kit/src/contracts/index.ts: Registry component '${entry.id}' must declare at least one supported platform ('dom' and/or 'native').`,
      );
    } else {
      for (const platform of entry.platforms) {
        if (!ALLOWED_PLATFORMS.has(platform)) {
          violations.push(
            `packages/ui-kit/src/contracts/index.ts: Registry component '${entry.id}' declares unsupported platform '${platform}'.`,
          );
        }
      }
      if (entry.platforms.includes("native")) {
        requiresNative = true;
      }
    }
  }

  const domExports = extractExportedNames(
    fs.readFileSync(domIndexPath, "utf8"),
    "packages/ui-kit/src/dom/index.ts",
  );
  const nativeExports = fs.existsSync(nativeIndexPath)
    ? extractExportedNames(
        fs.readFileSync(nativeIndexPath, "utf8"),
        "packages/ui-kit/src/native/index.ts",
      )
    : new Set();

  if (requiresNative && !fs.existsSync(nativeIndexPath)) {
    violations.push(
      "packages/ui-kit/src/native/index.ts: Required @openagentsinc/ui-kit/native barrel is missing.",
    );
  }

  const fixtureKeys = extractFixtureKeys(
    fs.readFileSync(fixturesPath, "utf8"),
    "packages/ui-kit/src/fixtures/index.ts",
  );

  // Collect all story files across apps/storybook and packages/ui-kit/src/dom
  const storyFiles = [
    ...walkFiles(
      path.join(repoRoot, "apps/storybook/src"),
      (_full, name) => name.endsWith(".stories.tsx"),
    ),
    ...walkFiles(
      domDir,
      (_full, name) => name.endsWith(".stories.tsx"),
    ),
  ];

  const storyContents = storyFiles.map((full) => ({
    rel: path.relative(repoRoot, full).split(path.sep).join("/"),
    src: fs.readFileSync(full, "utf8"),
  }));

  for (const entry of registry) {
    if (entry.platforms.includes("dom")) {
      if (!domExports.has(entry.name)) {
        violations.push(
          `packages/ui-kit/src/dom/index.ts: Missing DOM export '${entry.name}' for registry component '${entry.id}'.`,
        );
      }
      const domComponentFile = path.join(domDir, `${entry.name}.tsx`);
      if (!fs.existsSync(domComponentFile)) {
        violations.push(
          `packages/ui-kit/src/dom/${entry.name}.tsx: Missing DOM component module for '${entry.id}'.`,
        );
      }
    }
    if (entry.platforms.includes("native")) {
      if (!nativeExports.has(entry.name)) {
        violations.push(
          `packages/ui-kit/src/native/index.ts: Missing Native export '${entry.name}' for registry component '${entry.id}'.`,
        );
      }
      const nativeComponentFile = path.join(nativeDir, `${entry.name}.tsx`);
      if (!fs.existsSync(nativeComponentFile)) {
        violations.push(
          `packages/ui-kit/src/native/${entry.name}.tsx: Missing Native Nitro UI component module for '${entry.id}'.`,
        );
      }
    }
    if (!fixtureKeys.has(entry.id)) {
      violations.push(
        `packages/ui-kit/src/fixtures/index.ts: Missing UI_KIT_FIXTURES entry '${entry.id}' for '${entry.name}'.`,
      );
    }
    if (entry.platforms.includes("dom")) {
      const nameRe = new RegExp(`\\b${entry.name}\\b`);
      const matchingStory = storyContents.find((story) => nameRe.test(story.src));
      if (!matchingStory) {
        violations.push(
          `apps/storybook: Missing story file referencing '${entry.name}' ('${entry.id}').`,
        );
      } else if (!matchingStory.src.includes("UI_KIT_FIXTURES")) {
        violations.push(
          `${matchingStory.rel}: Story for '${entry.name}' must consume shared UI_KIT_FIXTURES from '@openagentsinc/ui-kit/fixtures'.`,
        );
      }
    }
  }

  // Enforce StyleX + zero overrides + zero banned jargon on every DOM .tsx component
  const domTsxFiles = walkFiles(
    domDir,
    (_full, name) =>
      name.endsWith(".tsx") && !name.endsWith(".test.tsx") && !name.endsWith(".stories.tsx"),
  );
  for (const full of domTsxFiles) {
    const rel = path.relative(repoRoot, full).split(path.sep).join("/");
    const src = fs.readFileSync(full, "utf8");
    if (!src.includes("@stylexjs/stylex") || !src.includes("stylex.props(")) {
      violations.push(
        `${rel}: DOM ui-kit component must import '@stylexjs/stylex' and use stylex.props(...).`,
      );
    }
    violations.push(...findStylexOverrideViolations(src, rel));
    violations.push(...findUiJargonViolations(src, rel));
  }

  // Enforce pure Nitro UI (zero StyleX/DOM imports, zero HTML tags, zero banned jargon) on every Native .tsx component
  const nativeTsxFiles = walkFiles(
    nativeDir,
    (_full, name) =>
      name.endsWith(".tsx") && !name.endsWith(".test.tsx") && !name.endsWith(".stories.tsx"),
  );
  for (const full of nativeTsxFiles) {
    const rel = path.relative(repoRoot, full).split(path.sep).join("/");
    const src = fs.readFileSync(full, "utf8");
    violations.push(...findNativeDomLeakViolations(src, rel));
    violations.push(...findUiJargonViolations(src, rel));
  }

  // Enforce zero raw hex, rgb()/rgba(), boxShadow strings, or magic zIndex literals in DOM .ts/.tsx
  const domCodeFiles = walkFiles(
    domDir,
    (_full, name) =>
      (name.endsWith(".ts") || name.endsWith(".tsx")) &&
      !name.endsWith(".test.ts") &&
      !name.endsWith(".test.tsx") &&
      !name.endsWith(".stories.tsx") &&
      !EXEMPT_DOM_RAW_LITERAL_FILES.has(name),
  );
  for (const full of domCodeFiles) {
    const rel = path.relative(repoRoot, full).split(path.sep).join("/");
    const src = fs.readFileSync(full, "utf8");
    violations.push(...findRawStyleLiteralViolations(src, rel));
  }

  // Enforce zero banned jargon in UI kit model & fixture `.ts` files
  for (const subDir of ["models", "fixtures"]) {
    const tsFiles = walkFiles(
      path.join(repoRoot, "packages/ui-kit/src", subDir),
      (_full, name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
    );
    for (const full of tsFiles) {
      const rel = path.relative(repoRoot, full).split(path.sep).join("/");
      const src = fs.readFileSync(full, "utf8");
      violations.push(...findUiModelStringJargonViolations(src, rel));
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    stats: {
      registryCount: registry.length,
      domTsxCount: domTsxFiles.length,
      nativeTsxCount: nativeTsxFiles.length,
      storyFileCount: storyFiles.length,
    },
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(url.fileURLToPath(import.meta.url))
) {
  const result = runUiKitAudit(DEFAULT_REPO_ROOT);
  if (!result.ok) {
    console.error(`[verify-ui-kit] FAILED with ${result.violations.length} violation(s):`);
    for (const v of result.violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }
  console.log(
    `[verify-ui-kit] OK: ${result.stats.registryCount} registry components, ${result.stats.domTsxCount} StyleX DOM TSX files, ${result.stats.nativeTsxCount} Nitro UI Native TSX files, and ${result.stats.storyFileCount} Storybook stories verified.`,
  );
}
