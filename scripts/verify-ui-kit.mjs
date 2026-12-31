#!/usr/bin/env node
/**
 * OpenAgents `@openagentsinc/ui-kit` Parity, Story Coverage, & StyleX CI Gate.
 *
 * Enforces:
 *   1. Every component in `UI_KIT_REGISTRY` (`packages/ui-kit/src/contracts/index.ts`) has:
 *      - a matching export in `packages/ui-kit/src/dom/index.ts` (when `"dom"` is in `platforms`),
 *      - a matching fixture entry in `UI_KIT_FIXTURES` (`packages/ui-kit/src/fixtures/index.ts`),
 *      - a `*.stories.tsx` file referencing the component and `@openagentsinc/ui-kit/fixtures`.
 *   2. Every `.tsx` component file in `packages/ui-kit/src/dom/` imports `@stylexjs/stylex`,
 *      uses `stylex.props(`, has zero `{...stylex.props(...)}` + `className`/`style` overrides,
 *      and contains zero banned internal UI jargon.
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
 * Extracts exported value symbol names from `packages/ui-kit/src/dom/index.ts`.
 */
export function extractExportedNames(source, relPath = "packages/ui-kit/src/dom/index.ts") {
  const sf = parseSource(source, relPath);
  const names = new Set();

  for (const stmt of sf.statements) {
    if (ts.isExportDeclaration(stmt) && !stmt.isTypeOnly && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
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

export function runUiKitAudit(repoRoot = DEFAULT_REPO_ROOT) {
  const violations = [];

  const contractsPath = path.join(repoRoot, "packages/ui-kit/src/contracts/index.ts");
  const domIndexPath = path.join(repoRoot, "packages/ui-kit/src/dom/index.ts");
  const fixturesPath = path.join(repoRoot, "packages/ui-kit/src/fixtures/index.ts");
  const domDir = path.join(repoRoot, "packages/ui-kit/src/dom");

  for (const required of [contractsPath, domIndexPath, fixturesPath]) {
    if (!fs.existsSync(required)) {
      const rel = path.relative(repoRoot, required).split(path.sep).join("/");
      violations.push(`${rel}: Required @openagentsinc/ui-kit file is missing.`);
    }
  }

  if (violations.length > 0) {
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
      ok: false,
      violations,
      stats: { registryCount: 0, domTsxCount: 0, storyFileCount: 0 },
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
  }

  const domExports = extractExportedNames(
    fs.readFileSync(domIndexPath, "utf8"),
    "packages/ui-kit/src/dom/index.ts",
  );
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
    if (entry.platforms.includes("dom") && !domExports.has(entry.name)) {
      violations.push(
        `packages/ui-kit/src/dom/index.ts: Missing DOM export '${entry.name}' for registry component '${entry.id}'.`,
      );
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
    `[verify-ui-kit] OK: ${result.stats.registryCount} registry components, ${result.stats.domTsxCount} StyleX DOM TSX files, and ${result.stats.storyFileCount} Storybook stories verified.`,
  );
}
