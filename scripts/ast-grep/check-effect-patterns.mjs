#!/usr/bin/env node
// Firm reason: 6 (TypeScript compiler AST verifier for the 8 Effect v4 pattern & simplification rules when ast-grep CLI is absent).
/**
 * TypeScript AST verifier and self-test runner for the 8 OpenAgents Effect v4
 * static pattern & simplification rules under `scripts/ast-grep/`.
 *
 * Adapted from `anomalyco/opencode` (`script/ast-grep/`).
 * Copyright (c) 2025 opencode — MIT License.
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(__dirname, "../..")

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "out",
  "build",
  "coverage",
  "generated",
  "_generated",
  "Generated",
  "vendor"
])

const UNDERSCORE_ASCII_IDENT = /^_[A-Za-z0-9_$]*$/

const RULE_MESSAGES = {
  "no-effect-die-string": "die with `new Error(...)`.",
  "no-json-parse-cast": "Prefer Effect Schema JSON decoding over JSON.parse casts.",
  "no-nested-effect-service-yield":
    "Bind Effect services before calling methods instead of nesting service yields.",
  "no-effect-and-then-succeed-undefined":
    "Use Effect.as(undefined) to preserve the exact undefined success type.",
  "no-effect-catch-fail": "Use mapError instead of catching only to fail with a transformed error.",
  "no-effect-catch-succeed": "Use Effect.orElseSucceed for constant failure recovery.",
  "no-effect-flat-map-suspend":
    "Use effect-form Effect.andThen when the previous value is ignored.",
  "no-identity-pipe": "Remove identity callbacks from pipe calls."
}

function isMemberAccess(node, objName, propName) {
  return (
    ts.isPropertyAccessExpression(node) &&
    !node.questionDotToken &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === objName &&
    ts.isIdentifier(node.name) &&
    node.name.text === propName
  )
}

function isMemberCall(node, objName, propName) {
  return ts.isCallExpression(node) && isMemberAccess(node.expression, objName, propName)
}

function isServiceYieldParen(node, sourceFile) {
  if (!ts.isParenthesizedExpression(node)) return false
  const inner = node.expression
  if (!ts.isYieldExpression(inner) || !inner.asteriskToken || !inner.expression) return false
  const text = inner.expression.getText(sourceFile).trim()
  return /\.Service$/.test(text)
}

function extractConciseOrSingleReturn(body) {
  if (!ts.isBlock(body)) return body
  if (body.statements.length !== 1) return undefined
  const stmt = body.statements[0]
  if (!stmt || !ts.isReturnStatement(stmt) || !stmt.expression) return undefined
  return stmt.expression
}

function isSimpleParam(param) {
  return (
    ts.isIdentifier(param.name) &&
    !param.dotDotDotToken &&
    !param.initializer &&
    !param.questionToken
  )
}

function isMatchingReturnType(typeNode, moduleName) {
  if (!typeNode) return true
  if (!ts.isTypeReferenceNode(typeNode)) return false
  const typeName = typeNode.typeName
  if (!ts.isQualifiedName(typeName)) return false
  if (!ts.isIdentifier(typeName.left) || typeName.left.text !== moduleName) return false
  if (!ts.isIdentifier(typeName.right) || typeName.right.text !== moduleName) return false
  const count = typeNode.typeArguments?.length ?? 0
  return count === 2 || count === 3
}

function subtreeHasUnderscoreIdent(root) {
  let found = false
  const walk = (n) => {
    if (found) return
    if ((ts.isIdentifier(n) || ts.isPrivateIdentifier(n)) && UNDERSCORE_ASCII_IDENT.test(n.text)) {
      found = true
      return
    }
    ts.forEachChild(n, walk)
  }
  walk(root)
  return found
}

function subtreeHasFunctionContextBinding(root) {
  let found = false
  const walk = (n) => {
    if (found) return
    if (
      n.kind === ts.SyntaxKind.ThisKeyword ||
      ts.isMetaProperty(n) ||
      (ts.isIdentifier(n) && n.text === "arguments")
    ) {
      found = true
      return
    }
    ts.forEachChild(n, walk)
  }
  walk(root)
  return found
}

function inspectIgnoredCallback(cb) {
  const isArrow = ts.isArrowFunction(cb)
  const isFn = ts.isFunctionExpression(cb)
  if (!isArrow && !isFn) return undefined
  if (isFn && cb.name) return undefined
  if (cb.type || cb.typeParameters || cb.modifiers?.length) return undefined

  let hasUnderscoreParam = false
  if (cb.parameters.length === 0) {
    hasUnderscoreParam = false
  } else if (cb.parameters.length === 1) {
    const param = cb.parameters[0]
    if (!param || !isSimpleParam(param) || !UNDERSCORE_ASCII_IDENT.test(param.name.text)) {
      return undefined
    }
    hasUnderscoreParam = true
  } else {
    return undefined
  }

  const returned = isFn
    ? ts.isBlock(cb.body)
      ? extractConciseOrSingleReturn(cb.body)
      : undefined
    : extractConciseOrSingleReturn(cb.body)
  if (!returned) return undefined

  return { isFn, hasUnderscoreParam, returned }
}

/**
 * Scan source text with TypeScript's parser and return all rule diagnostics.
 */
export function scanSourceText(sourceText, filePath = "snippet.ts", onlyRuleIds = undefined) {
  const isTsx = filePath.endsWith(".tsx")
  const sourceFile = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    isTsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  )

  const hits = []
  const allowRule = (baseId) => {
    if (!onlyRuleIds) return true
    return onlyRuleIds.has(baseId) || (isTsx && onlyRuleIds.has(`${baseId}-tsx`))
  }

  const report = (baseId, node) => {
    if (!allowRule(baseId)) return
    const start = node.getStart(sourceFile)
    const pos = sourceFile.getLineAndCharacterOfPosition(start)
    hits.push({
      ruleId: isTsx && onlyRuleIds?.has(`${baseId}-tsx`) ? `${baseId}-tsx` : baseId,
      baseRuleId: baseId,
      message: RULE_MESSAGES[baseId],
      filePath,
      line: pos.line + 1,
      column: pos.character + 1,
      snippet: node.getText(sourceFile)
    })
  }

  const visit = (node) => {
    // 1. no-effect-die-string
    if (isMemberCall(node, "Effect", "die") && node.arguments.length === 1) {
      const arg = node.arguments[0]
      if (
        arg &&
        (ts.isStringLiteral(arg) ||
          ts.isNoSubstitutionTemplateLiteral(arg) ||
          ts.isTemplateExpression(arg))
      ) {
        report("no-effect-die-string", node)
      }
    }

    // 2. no-json-parse-cast
    if (
      ts.isAsExpression(node) &&
      isMemberCall(node.expression, "JSON", "parse") &&
      node.expression.arguments.length === 1
    ) {
      report("no-json-parse-cast", node)
    }

    // 3. no-nested-effect-service-yield
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      !node.expression.questionDotToken
    ) {
      const target = node.expression.expression
      if (isServiceYieldParen(target, sourceFile)) {
        report("no-nested-effect-service-yield", node)
      } else if (
        ts.isPropertyAccessExpression(target) &&
        !target.questionDotToken &&
        isServiceYieldParen(target.expression, sourceFile)
      ) {
        report("no-nested-effect-service-yield", node)
      }
    }

    // 4. no-effect-and-then-succeed-undefined
    if (
      isMemberCall(node, "Effect", "andThen") &&
      (node.arguments.length === 1 || node.arguments.length === 2)
    ) {
      const last = node.arguments[node.arguments.length - 1]
      if (
        last &&
        isMemberCall(last, "Effect", "succeed") &&
        last.arguments.length === 1 &&
        ts.isIdentifier(last.arguments[0]) &&
        last.arguments[0].text === "undefined"
      ) {
        report("no-effect-and-then-succeed-undefined", node)
      }
    }

    // 5. no-effect-catch-fail
    if (
      ts.isCallExpression(node) &&
      (node.arguments.length === 1 || node.arguments.length === 2) &&
      (isMemberAccess(node.expression, "Effect", "catch") ||
        isMemberAccess(node.expression, "Stream", "catch"))
    ) {
      const modName = node.expression.expression.text
      const cb = node.arguments[node.arguments.length - 1]
      if (
        cb &&
        ts.isArrowFunction(cb) &&
        !cb.typeParameters &&
        !cb.modifiers?.length &&
        cb.parameters.length === 1 &&
        isSimpleParam(cb.parameters[0]) &&
        isMatchingReturnType(cb.type, modName)
      ) {
        const returned = extractConciseOrSingleReturn(cb.body)
        if (
          returned &&
          isMemberCall(returned, modName, "fail") &&
          returned.arguments.length === 1
        ) {
          const mapped = returned.arguments[0]
          if (mapped && !ts.isIdentifier(mapped) && !ts.isParenthesizedExpression(mapped)) {
            report("no-effect-catch-fail", node)
          }
        }
      }
    }

    // 6. no-effect-catch-succeed
    if (
      isMemberCall(node, "Effect", "catch") &&
      (node.arguments.length === 1 || node.arguments.length === 2)
    ) {
      const cb = node.arguments[node.arguments.length - 1]
      const info = cb ? inspectIgnoredCallback(cb) : undefined
      if (
        info &&
        isMemberCall(info.returned, "Effect", "succeed") &&
        info.returned.arguments.length === 1
      ) {
        const valueNode = info.returned.arguments[0]
        if (
          valueNode &&
          (!info.hasUnderscoreParam || !subtreeHasUnderscoreIdent(valueNode)) &&
          (!info.isFn || !subtreeHasFunctionContextBinding(valueNode))
        ) {
          report("no-effect-catch-succeed", node)
        }
      }
    }

    // 7. no-effect-flat-map-suspend
    if (
      isMemberCall(node, "Effect", "flatMap") &&
      (node.arguments.length === 1 || node.arguments.length === 2)
    ) {
      const cb = node.arguments[node.arguments.length - 1]
      const info = cb ? inspectIgnoredCallback(cb) : undefined
      if (
        info &&
        isMemberCall(info.returned, "Effect", "suspend") &&
        info.returned.arguments.length === 1
      ) {
        const thunkNode = info.returned.arguments[0]
        if (
          thunkNode &&
          ts.isArrowFunction(thunkNode) &&
          (!info.hasUnderscoreParam || !subtreeHasUnderscoreIdent(thunkNode)) &&
          (!info.isFn || !subtreeHasFunctionContextBinding(thunkNode))
        ) {
          report("no-effect-flat-map-suspend", node)
        }
      }
    }

    // 8. no-identity-pipe
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      !node.expression.questionDotToken &&
      node.expression.name.text === "pipe" &&
      node.arguments.length === 1
    ) {
      const cb = node.arguments[0]
      if (
        cb &&
        ts.isArrowFunction(cb) &&
        !cb.type &&
        !cb.typeParameters &&
        !cb.modifiers?.length &&
        cb.parameters.length === 1 &&
        isSimpleParam(cb.parameters[0])
      ) {
        const paramName = cb.parameters[0].name.text
        const returned = extractConciseOrSingleReturn(cb.body)
        if (returned && ts.isIdentifier(returned) && returned.text === paramName) {
          report("no-identity-pipe", node)
        }
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return hits
}

/**
 * Minimal parser for `ast-grep` rule-test YAML files (`id:`, `valid:`, `invalid:`).
 */
export function parseRuleTestYaml(yamlContent) {
  const lines = yamlContent.replace(/\r\n/g, "\n").split("\n")
  let id = ""
  let section = null
  const valid = []
  const invalid = []

  const unquote = (raw) => {
    const trimmed = raw.trim()
    if (
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'"))
    ) {
      return trimmed.slice(1, -1)
    }
    return trimmed
  }

  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (line.startsWith("id:")) {
      id = line.slice(3).trim()
      i += 1
      continue
    }
    if (line.trim() === "valid:") {
      section = valid
      i += 1
      continue
    }
    if (line.trim() === "invalid:") {
      section = invalid
      i += 1
      continue
    }
    const itemMatch = line.match(/^\s*-\s*(.*)$/)
    if (section && itemMatch) {
      const rest = itemMatch[1]
      if (rest === "|" || rest === "|-") {
        i += 1
        const blockLines = []
        let blockIndent = null
        while (i < lines.length) {
          const next = lines[i]
          if (next.trim() === "") {
            blockLines.push("")
            i += 1
            continue
          }
          const indent = next.match(/^(\s*)/)[1].length
          if (blockIndent === null) {
            if (indent <= 2) break
            blockIndent = indent
          } else if (indent < blockIndent) {
            break
          }
          blockLines.push(next.slice(blockIndent))
          i += 1
        }
        section.push(blockLines.join("\n"))
        continue
      }
      section.push(unquote(rest))
    }
    i += 1
  }

  return { id, valid, invalid }
}

export function runSelfTests() {
  const testDirs = [
    path.join(__dirname, "rule-tests"),
    path.join(__dirname, "effect-simplifications", "rule-tests")
  ]
  const failures = []
  let suiteCount = 0
  let caseCount = 0

  // Verify conflicting rules were NOT ported.
  for (const forbidden of ["no-star-import.yml", "no-drizzle-column-name.yml"]) {
    if (fs.existsSync(path.join(__dirname, "rules", forbidden))) {
      failures.push(`Forbidden conflicting rule present: scripts/ast-grep/rules/${forbidden}`)
    }
  }

  // Verify OpenAgents namespace import style (`import * as Effect from "effect/Effect"`) passes all 8 rules.
  const namespaceSample = [
    'import * as Effect from "effect/Effect"',
    'import * as Context from "effect/Context"',
    'import * as Layer from "effect/Layer"',
    "const ok = Effect.gen(function* () {",
    '  return yield* Effect.succeed("ok")',
    "})"
  ].join("\n")
  const nsHits = scanSourceText(namespaceSample, "namespace-check.ts")
  if (nsHits.length > 0) {
    failures.push(
      `Namespace import sample unexpectedly triggered: ${nsHits.map((h) => h.ruleId).join(", ")}`
    )
  }
  caseCount += 1

  for (const dir of testDirs) {
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith("-test.yml"))
      .sort()
    for (const file of files) {
      suiteCount += 1
      const full = path.join(dir, file)
      const parsed = parseRuleTestYaml(fs.readFileSync(full, "utf8"))
      const isTsx = parsed.id.endsWith("-tsx")
      const ext = isTsx ? "case.tsx" : "case.ts"
      const only = new Set([parsed.id])

      for (const snippet of parsed.valid) {
        caseCount += 1
        const hits = scanSourceText(snippet, ext, only)
        if (hits.length > 0) {
          failures.push(
            `[${parsed.id}] expected valid snippet to pass, got ${hits.length} hit(s):\n${snippet}`
          )
        }
      }

      for (const snippet of parsed.invalid) {
        caseCount += 1
        const hits = scanSourceText(snippet, ext, only)
        if (hits.length === 0) {
          failures.push(`[${parsed.id}] expected invalid snippet to fail, got 0 hits:\n${snippet}`)
        }
      }
    }
  }

  return { suiteCount, caseCount, failures }
}

function collectSourceFiles(targetPath) {
  const stat = fs.statSync(targetPath)
  if (stat.isFile()) {
    return /\.(?:ts|tsx)$/.test(targetPath) && !targetPath.endsWith(".d.ts") ? [targetPath] : []
  }
  const out = []
  for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = path.join(targetPath, entry.name)
    if (entry.isDirectory()) {
      out.push(...collectSourceFiles(full))
    } else if (
      entry.isFile() &&
      /\.(?:ts|tsx)$/.test(entry.name) &&
      !entry.name.endsWith(".d.ts")
    ) {
      out.push(full)
    }
  }
  return out.sort()
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2)
  const testOnly = args.includes("--test")
  const targets = args.filter((a) => !a.startsWith("--"))

  const selfTest = runSelfTests()
  if (selfTest.failures.length > 0) {
    for (const failure of selfTest.failures) {
      console.error(`FAIL: ${failure}`)
    }
    process.exit(1)
  }
  console.log(
    `effect-patterns self-test: ${selfTest.suiteCount} rule-test suites (${selfTest.caseCount} assertions) passed`
  )

  if (testOnly) {
    process.exit(0)
  }

  const scanTargets =
    targets.length > 0 ? targets : [path.join(REPO_ROOT, "packages/shared/src/effect")]
  const files = scanTargets.flatMap((t) => collectSourceFiles(path.resolve(process.cwd(), t)))
  const allHits = []
  for (const file of files) {
    const rel = path.relative(REPO_ROOT, file)
    const hits = scanSourceText(fs.readFileSync(file, "utf8"), rel)
    allHits.push(...hits)
  }

  if (allHits.length > 0) {
    for (const hit of allHits) {
      console.error(
        `${hit.filePath}:${hit.line}:${hit.column} error[${hit.ruleId}]: ${hit.message}`
      )
    }
    console.error(
      `Found ${allHits.length} Effect pattern violation(s) across ${files.length} file(s).`
    )
    process.exit(1)
  }

  console.log(`effect-patterns scan: ${files.length} file(s) clean (0 violations across 8 rules)`)
}
