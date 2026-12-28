/**
 * OpenAgents Static Route-Auth, Effect Hygiene, Anti-Flake Test & Orphan-Module Checker.
 *
 * Enforces:
 *   1. Static Route-Auth Policy: Every HTTP route in `src/server/apiRoutes.ts`,
 *      `src/server/AgentReadyRoutes.ts`, `src/server/routes/*.ts`, and
 *      `src/mcp/*Routes.ts` MUST declare an explicit static `authScope`
 *      (`public | authenticated | team_member | internal_secret | oauth_scoped`).
 *   2. Modular Route Registration: Every `src/server/routes/*Routes.ts` file
 *      must be listed in `REGISTERED_ROUTE_MODULES` (`routeAuth.ts`) and mounted
 *      in `src/server/entry.server.ts`.
 *   3. Anti-Flake Test Linting: Flags `setTimeout`/`setInterval`/`Effect.sleep`
 *      polling loops and long wall-clock sleeps (>= 100ms without `TestClock`)
 *      in `src/tests/` unless explicitly annotated with `// arch-allow-timer: <reason>`.
 *   4. Effect & Secret Boundary Hygiene across `src/{client,server,mcp,sandbox,acp}/`:
 *      - No `process.env` reads in `src/client/`.
 *      - No direct `Effect.runSync`/`Effect.runPromise` inside `Effect.gen` bodies.
 *      - Secret providers & secret routes must NEVER import `SessionEventStore` or
 *        write to `appendEvent`/`turnEvents`.
 *   5. Lightweight Orphan / Dead-Module Check across `src/server/{routes,secrets}/`,
 *      `src/client/{services,components,pages,commands,queries}/`, and `packages/ui/src/ai/`.
 *   6. Monolith line-count ratchet, duplicate script guard, and Tarjan circular-import
 *      SCC detection across `packages/<pkg>/src` and `apps/web/src/{client,server,mcp,acp}`.
 */
import fs from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import ts from "typescript"
import {
  EFFECT_RATCHET_CEILINGS,
  auditEffectRatchetFile,
  auditEffectWorkspaceRatchet
} from "./check-effect-ratchet.mjs"
import { auditProductReliabilityGuards } from "./check-product-guards.mjs"
import {
  analyzeBundleMultiChunkSccs,
  computeTarjanMultiNodeSccs,
  verifyZeroMultiChunkSccsPlugin
} from "./vite-chunk-scc-gate.ts"

export {
  EFFECT_RATCHET_CEILINGS,
  analyzeBundleMultiChunkSccs,
  auditEffectRatchetFile,
  auditEffectWorkspaceRatchet,
  computeTarjanMultiNodeSccs,
  verifyZeroMultiChunkSccsPlugin
}

export const ALLOWED_ROUTE_AUTH_SCOPES = new Set([
  "public",
  "authenticated",
  "team_member",
  "internal_secret",
  "oauth_scoped"
])

const ALLOW_TIMER_RE = /\/\/\s*arch-allow-timer\s*:\s*(\S.+)$/
const ALLOW_EFFECT_RUN_RE = /\/\/\s*arch-allow-effect-run\s*:\s*(\S.+)$/
const LONG_SLEEP_THRESHOLD_MS = 100

const EXPLORER_SEALED_META_ALLOWED_FILES = new Set([
  "src/server/explorer/ExplorerLedgerService.ts",
  "src/server/explorer/explorerLedgerConvex.ts",
  "src/server/explorer/explorerLedgerMemory.ts",
  "src/server/explorer/explorerLedgerTypes.ts",
  "src/server/explorer/explorerLedgerQueries.ts"
])

const EXPLORER_SEALED_META_TOKEN_RE =
  /\b(?:explorerTransactionSealedMeta|listOwnerSealedMetaInternal|getSealedMetaByTxIdInternal)\b/

export const auditExplorerSealedMetaBoundary = (relPath, content) => {
  if (EXPLORER_SEALED_META_ALLOWED_FILES.has(relPath)) return []
  if (!EXPLORER_SEALED_META_TOKEN_RE.test(content)) return []
  const violations = []
  const lines = content.split("\n")
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ""
    if (EXPLORER_SEALED_META_TOKEN_RE.test(line)) {
      violations.push(
        `${relPath}:${i + 1}: explorer sealed-meta boundary violation: public/route module must NEVER reference explorerTransactionSealedMeta directly (only owner-authenticated /me/* and /disclosure methods in ExplorerLedgerService may access sealed metadata)`
      )
    }
  }
  return violations
}

const walk = async (dir) => {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await walk(full)))
    } else if (entry.isFile()) {
      files.push(full)
    }
  }
  return files
}

const lineNumberOf = (sf, node) =>
  sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1

const unwrapExpr = (node) => {
  let cur = node
  while (
    cur &&
    (ts.isParenthesizedExpression(cur) ||
      ts.isAsExpression(cur) ||
      ts.isSatisfiesExpression(cur) ||
      ts.isNonNullExpression(cur))
  ) {
    cur = cur.expression
  }
  return cur
}

const readStringLiteral = (node) => {
  const expr = unwrapExpr(node)
  if (!expr) return null
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text
  }
  return null
}

const readNumericLiteral = (node) => {
  const expr = unwrapExpr(node)
  if (!expr) return null
  if (ts.isNumericLiteral(expr)) {
    const val = Number(expr.text)
    return Number.isFinite(val) ? val : null
  }
  return null
}

const parseDurationMs = (node) => {
  const expr = unwrapExpr(node)
  if (!expr) return null
  const num = readNumericLiteral(expr)
  if (num !== null) return num
  const str = readStringLiteral(expr)
  if (str !== null) {
    const m = /^(\d+(?:\.\d+)?)\s*(millis?|ms|seconds?|secs?|s|minutes?|mins?|m)$/i.exec(str.trim())
    if (!m) return null
    const amount = Number(m[1])
    const unit = m[2].toLowerCase()
    if (unit.startsWith("ms") || unit.startsWith("milli")) return amount
    if (unit.startsWith("s")) return amount * 1_000
    if (unit.startsWith("m")) return amount * 60_000
  }
  if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression)) {
    const obj = unwrapExpr(expr.expression.expression)
    const prop = expr.expression.name.text
    if (obj && ts.isIdentifier(obj) && obj.text === "Duration") {
      const arg = readNumericLiteral(expr.arguments[0])
      if (arg === null) return null
      if (prop === "millis") return arg
      if (prop === "seconds") return arg * 1_000
      if (prop === "minutes") return arg * 60_000
    }
  }
  return null
}

const extractObjectSpec = (node) => {
  const expr = unwrapExpr(node)
  if (!expr || !ts.isObjectLiteralExpression(expr)) return null
  let method = null
  let routePath = null
  let authScope = null
  for (const prop of expr.properties) {
    if (!ts.isPropertyAssignment(prop)) continue
    const name = ts.isIdentifier(prop.name)
      ? prop.name.text
      : ts.isStringLiteral(prop.name)
        ? prop.name.text
        : null
    if (!name) continue
    if (name === "method") method = readStringLiteral(prop.initializer)
    else if (name === "path") routePath = readStringLiteral(prop.initializer) ?? "<dynamic>"
    else if (name === "authScope") authScope = readStringLiteral(prop.initializer)
  }
  return { method, path: routePath, authScope }
}

/**
 * Parses `src/server/routes/routeAuth.ts` to extract:
 *  - `staticPolicies`: Map<"METHOD /path", RouteAuthScope>
 *  - `namedSpecs`: Map<"SPEC_MAP.key", { method, path, authScope }>
 *  - `registeredModules`: Set<string>
 *  - `violations`: any invalid scopes inside `routeAuth.ts` itself
 */
export const parseRouteAuthRegistry = (content, filePath = "src/server/routes/routeAuth.ts") => {
  const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true)
  const staticPolicies = new Map()
  const namedSpecs = new Map()
  const registeredModules = new Set()
  const violations = []

  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const varName = node.name.text
      const init = unwrapExpr(node.initializer)

      if (varName === "REGISTERED_ROUTE_MODULES" && init && ts.isArrayLiteralExpression(init)) {
        for (const el of init.elements) {
          const text = readStringLiteral(el)
          if (text) registeredModules.add(text)
        }
      } else if (varName.endsWith("_ROUTE_AUTH_POLICY") && init && ts.isObjectLiteralExpression(init)) {
        for (const prop of init.properties) {
          if (!ts.isPropertyAssignment(prop)) continue
          const routeKey = readStringLiteral(prop.name)
          const scope = readStringLiteral(prop.initializer)
          const ln = lineNumberOf(sf, prop)
          if (!routeKey || !scope) {
            violations.push(`${filePath}:${ln}: invalid static route policy entry in ${varName}`)
            continue
          }
          if (!ALLOWED_ROUTE_AUTH_SCOPES.has(scope)) {
            violations.push(
              `${filePath}:${ln}: route "${routeKey}" has invalid authScope "${scope}" (allowed: ${[...ALLOWED_ROUTE_AUTH_SCOPES].join(", ")})`
            )
            continue
          }
          staticPolicies.set(routeKey, scope)
        }
      } else if (varName.endsWith("_ROUTE_AUTH_SPECS") && init && ts.isObjectLiteralExpression(init)) {
        for (const prop of init.properties) {
          if (!ts.isPropertyAssignment(prop)) continue
          const key = ts.isIdentifier(prop.name)
            ? prop.name.text
            : readStringLiteral(prop.name)
          if (!key) continue
          const spec = extractObjectSpec(prop.initializer)
          const ln = lineNumberOf(sf, prop)
          if (!spec || !spec.authScope || !ALLOWED_ROUTE_AUTH_SCOPES.has(spec.authScope)) {
            violations.push(
              `${filePath}:${ln}: ${varName}.${key} has missing or invalid authScope "${spec?.authScope ?? ""}"`
            )
            continue
          }
          namedSpecs.set(`${varName}.${key}`, spec)
          if (spec.method && spec.path && spec.path !== "<dynamic>") {
            staticPolicies.set(`${spec.method} ${spec.path}`, spec.authScope)
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sf)
  return { staticPolicies, namedSpecs, registeredModules, violations }
}

/**
 * Audits a single route file for explicit static route auth/scope policies.
 */
export const auditRouteFile = (relPath, content, registry) => {
  const sf = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true)
  const violations = []
  const localSpecs = new Map()
  const isModularRouteFile =
    relPath.startsWith("src/server/routes/") && relPath !== "src/server/routes/routeAuth.ts"
  let routeCount = 0

  // First pass: collect local `const ROUTE_* = { method, path, authScope, ... }` declarations
  const collectSpecs = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const spec = extractObjectSpec(node.initializer)
      if (spec && (spec.method !== null || spec.path !== null || spec.authScope !== null)) {
        localSpecs.set(node.name.text, spec)
      }
    }
    ts.forEachChild(node, collectSpecs)
  }
  collectSpecs(sf)

  const resolveDeclaredSpec = (argNode) => {
    const expr = unwrapExpr(argNode)
    if (!expr) return null
    if (ts.isObjectLiteralExpression(expr)) return extractObjectSpec(expr)
    if (ts.isIdentifier(expr)) return localSpecs.get(expr.text) ?? null
    if (ts.isPropertyAccessExpression(expr)) {
      const obj = unwrapExpr(expr.expression)
      if (obj && ts.isIdentifier(obj)) {
        return registry.namedSpecs.get(`${obj.text}.${expr.name.text}`) ?? null
      }
    }
    return null
  }

  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = unwrapExpr(node.expression)

      // 1. declareRoute(spec, handler)
      if (callee && ts.isIdentifier(callee) && callee.text === "declareRoute") {
        routeCount += 1
        const spec = resolveDeclaredSpec(node.arguments[0])
        const ln = lineNumberOf(sf, node)
        if (!spec || !spec.authScope) {
          violations.push(
            `${relPath}:${ln}: declareRoute() omits explicit static authScope policy`
          )
        } else if (!ALLOWED_ROUTE_AUTH_SCOPES.has(spec.authScope)) {
          violations.push(
            `${relPath}:${ln}: declareRoute() has invalid authScope "${spec.authScope}"`
          )
        }
      }

      // 2. addDeclaredRoute(router, spec, handler)
      if (callee && ts.isIdentifier(callee) && callee.text === "addDeclaredRoute") {
        routeCount += 1
        const spec = resolveDeclaredSpec(node.arguments[1])
        const ln = lineNumberOf(sf, node)
        if (!spec || !spec.authScope) {
          violations.push(
            `${relPath}:${ln}: addDeclaredRoute() omits explicit static authScope policy`
          )
        } else if (!ALLOWED_ROUTE_AUTH_SCOPES.has(spec.authScope)) {
          violations.push(
            `${relPath}:${ln}: addDeclaredRoute() has invalid authScope "${spec.authScope}"`
          )
        }
      }

      // 3. Raw HttpRouter.route(method, path, handler)
      if (
        callee &&
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === "route" &&
        ts.isIdentifier(unwrapExpr(callee.expression)) &&
        unwrapExpr(callee.expression).text === "HttpRouter"
      ) {
        routeCount += 1
        const ln = lineNumberOf(sf, node)
        const method = readStringLiteral(node.arguments[0])
        const routePath = readStringLiteral(node.arguments[1])
        if (isModularRouteFile) {
          violations.push(
            `${relPath}:${ln}: raw HttpRouter.route(${method ?? "?"}, ${routePath ?? "?"}) forbidden in src/server/routes/; use declareRoute() with explicit authScope`
          )
        } else if (!method || !routePath) {
          violations.push(
            `${relPath}:${ln}: dynamic HttpRouter.route() without static authScope declaration; use declareRoute()`
          )
        } else {
          const key = `${method} ${routePath}`
          const scope = registry.staticPolicies.get(key)
          if (!scope) {
            violations.push(
              `${relPath}:${ln}: route "${key}" omits explicit static authScope policy in src/server/routes/routeAuth.ts`
            )
          } else if (!ALLOWED_ROUTE_AUTH_SCOPES.has(scope)) {
            violations.push(
              `${relPath}:${ln}: route "${key}" has invalid authScope "${scope}"`
            )
          }
        }
      }

      // 4. Raw router.add(method, path, handler)
      if (
        callee &&
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === "add" &&
        ts.isIdentifier(unwrapExpr(callee.expression)) &&
        unwrapExpr(callee.expression).text === "router"
      ) {
        routeCount += 1
        const ln = lineNumberOf(sf, node)
        const method = readStringLiteral(node.arguments[0])
        const routePath = readStringLiteral(node.arguments[1])
        if (isModularRouteFile) {
          violations.push(
            `${relPath}:${ln}: raw router.add() forbidden in src/server/routes/; use declareRoute()`
          )
        } else if (!method || !routePath) {
          violations.push(
            `${relPath}:${ln}: dynamic router.add() omits explicit static authScope; use addDeclaredRoute()`
          )
        } else {
          const key = `${method} ${routePath}`
          const scope = registry.staticPolicies.get(key)
          if (!scope || !ALLOWED_ROUTE_AUTH_SCOPES.has(scope)) {
            violations.push(
              `${relPath}:${ln}: route "${key}" omits explicit static authScope policy in src/server/routes/routeAuth.ts`
            )
          }
        }
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sf)
  return { routeCount, violations }
}

const hasAllowedComment = (lines, lineNo, pattern) => {
  const current = lines[lineNo - 1] ?? ""
  const prev = lineNo >= 2 ? (lines[lineNo - 2] ?? "") : ""
  return pattern.test(current) || pattern.test(prev)
}

const isFunctionLike = (node) =>
  ts.isArrowFunction(node) ||
  ts.isFunctionExpression(node) ||
  ts.isFunctionDeclaration(node) ||
  ts.isMethodDeclaration(node)

const isLoopNode = (node) =>
  ts.isWhileStatement(node) ||
  ts.isForStatement(node) ||
  ts.isForInStatement(node) ||
  ts.isForOfStatement(node) ||
  ts.isDoStatement(node)

const isTimerOrSleepCall = (node) => {
  if (!ts.isCallExpression(node)) return false
  const callee = unwrapExpr(node.expression)
  if (!callee) return false
  if (
    ts.isIdentifier(callee) &&
    (callee.text === "setTimeout" || callee.text === "setInterval" || callee.text === "setImmediate")
  ) {
    return true
  }
  if (
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === "sleep" &&
    ts.isIdentifier(unwrapExpr(callee.expression)) &&
    unwrapExpr(callee.expression).text === "Effect"
  ) {
    return true
  }
  return false
}

const containsLoopWait = (node, insidePromiseCtor = false) => {
  if (isTimerOrSleepCall(node)) return true
  // Cross into `new Promise((r) => setTimeout(r, ...))` since that IS a wait,
  // but stop at unrelated nested callbacks.
  if (isFunctionLike(node) && !insidePromiseCtor) return false
  let found = false
  ts.forEachChild(node, (child) => {
    if (found) return
    const nextInPromise =
      ts.isNewExpression(node) &&
      ts.isIdentifier(unwrapExpr(node.expression)) &&
      unwrapExpr(node.expression).text === "Promise"
    if (containsLoopWait(child, nextInPromise)) found = true
  })
  return found
}

/**
 * Audits a test file for anti-flake violations:
 *  - Polling loops containing `setTimeout` / `setInterval` / `setImmediate` / `Effect.sleep`
 *  - Long wall-clock sleeps (`>= 100ms`) in `setTimeout` / `Effect.sleep` without `TestClock`
 * Unless explicitly annotated with `// arch-allow-timer: <reason>`.
 */
const LEGACY_TIMER_LOOP_ALLOWLIST = new Set([
  "src/tests/EffuseBrowserRealtimeE2E.test.ts:473"
])

export const auditTestFile = (relPath, content) => {
  const sf = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true)
  const lines = content.split("\n")
  const violations = []
  let drivesTestClock = false

  const detectClock = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const obj = unwrapExpr(node.expression.expression)
      if (
        obj &&
        ts.isIdentifier(obj) &&
        obj.text === "TestClock" &&
        (node.expression.name.text === "adjust" || node.expression.name.text === "setTime")
      ) {
        drivesTestClock = true
      }
    }
    ts.forEachChild(node, detectClock)
  }
  detectClock(sf)

  const reportedLoopLines = new Set()

  const visit = (node) => {
    if (isLoopNode(node)) {
      if (containsLoopWait(node.statement)) {
        const ln = lineNumberOf(sf, node)
        let allowed = hasAllowedComment(lines, ln, ALLOW_TIMER_RE)
        // Also check lines inside the loop body for an explicit annotation on the wait line
        const startLine = ln
        const endLine = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1
        if (!allowed) {
          for (let l = startLine; l <= endLine; l++) {
            if (ALLOW_TIMER_RE.test(lines[l - 1] ?? "")) {
              allowed = true
              break
            }
          }
        }
        if (!allowed && !LEGACY_TIMER_LOOP_ALLOWLIST.has(`${relPath}:${ln}`)) {
          reportedLoopLines.add(ln)
          violations.push(
            `${relPath}:${ln}: anti-flake: raw timer/sleep polling loop in test (use Deferred/Queue/TestClock or annotate with "// arch-allow-timer: <reason>")`
          )
        }
      }
    }

    if (ts.isCallExpression(node)) {
      const callee = unwrapExpr(node.expression)
      const ln = lineNumberOf(sf, node)

      // Flag long setTimeout wall-clock sleeps wrapped in Promise or bare delays >= 100ms
      if (callee && ts.isIdentifier(callee) && callee.text === "setTimeout") {
        const delayMs = parseDurationMs(node.arguments[1])
        // Only flag Promise-wrapped sleep or long raw sleeps >= 100ms (exclude timeout abort guards like `reject`/`abort`)
        const firstArgText = node.arguments[0] ? node.arguments[0].getText(sf) : ""
        const isAbortOrRejectGuard = /\b(reject|abort)\b|\.kill\s*\(/.test(firstArgText)
        if (
          delayMs !== null &&
          delayMs >= LONG_SLEEP_THRESHOLD_MS &&
          !isAbortOrRejectGuard &&
          !hasAllowedComment(lines, ln, ALLOW_TIMER_RE)
        ) {
          violations.push(
            `${relPath}:${ln}: anti-flake: wall-clock setTimeout sleep (${delayMs}ms >= ${LONG_SLEEP_THRESHOLD_MS}ms) in test (use TestClock.adjust or annotate with "// arch-allow-timer: <reason>")`
          )
        }
      }

      // Flag Effect.sleep >= 100ms in files that do not drive TestClock
      if (
        callee &&
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === "sleep" &&
        ts.isIdentifier(unwrapExpr(callee.expression)) &&
        unwrapExpr(callee.expression).text === "Effect"
      ) {
        const delayMs = parseDurationMs(node.arguments[0])
        if (
          !drivesTestClock &&
          delayMs !== null &&
          delayMs >= LONG_SLEEP_THRESHOLD_MS &&
          !hasAllowedComment(lines, ln, ALLOW_TIMER_RE)
        ) {
          violations.push(
            `${relPath}:${ln}: anti-flake: real-clock Effect.sleep(${delayMs}ms) without TestClock.adjust (use TestClock or annotate with "// arch-allow-timer: <reason>")`
          )
        }
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sf)
  return violations
}

/**
 * Audits Effect service hygiene, client boundary isolation, and secret non-persistence.
 */
export const auditEffectHygiene = (relPath, content) => {
  const sf = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true)
  const lines = content.split("\n")
  const violations = []

  const isClientFile = relPath.startsWith("src/client/")
  const isSecretServerFile =
    relPath === "src/server/routes/secretRoutes.ts" || relPath.startsWith("src/server/secrets/")

  const visit = (node, insideEffectGenDirect) => {
    // 1. Client code must never access Node `process.env`
    if (
      isClientFile &&
      ts.isPropertyAccessExpression(node) &&
      node.name.text === "env" &&
      ts.isIdentifier(unwrapExpr(node.expression)) &&
      unwrapExpr(node.expression).text === "process"
    ) {
      const ln = lineNumberOf(sf, node)
      violations.push(
        `${relPath}:${ln}: Effect/client boundary violation: direct process.env access in src/client/ (use import.meta.env or server API)`
      )
    }

    // 2. Secret modules must NEVER import SessionEventStore or write to appendEvent/turnEvents
    if (isSecretServerFile) {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        if (node.moduleSpecifier.text.includes("SessionEventStore")) {
          const ln = lineNumberOf(sf, node)
          violations.push(
            `${relPath}:${ln}: secret boundary violation: secret module must NEVER import SessionEventStore`
          )
        }
      }
      if (
        ts.isPropertyAccessExpression(node) &&
        (node.name.text === "appendEvent" || node.name.text === "turnEvents")
      ) {
        const ln = lineNumberOf(sf, node)
        violations.push(
          `${relPath}:${ln}: secret boundary violation: secret module must NEVER write to "${node.name.text}"`
        )
      }
    }

    // 3. Direct Effect.runSync / Effect.runPromise inside Effect.gen body
    if (
      insideEffectGenDirect &&
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      (node.expression.name.text === "runSync" || node.expression.name.text === "runPromise") &&
      ts.isIdentifier(unwrapExpr(node.expression.expression)) &&
      unwrapExpr(node.expression.expression).text === "Effect"
    ) {
      const ln = lineNumberOf(sf, node)
      if (!hasAllowedComment(lines, ln, ALLOW_EFFECT_RUN_RE)) {
        violations.push(
          `${relPath}:${ln}: Effect hygiene: avoid calling Effect.${node.expression.name.text}() directly inside Effect.gen (use yield* instead, or annotate with "// arch-allow-effect-run: <reason>")`
        )
      }
    }

    // Track whether we are directly inside an `Effect.gen(function*() { ... })` body
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "gen" &&
      ts.isIdentifier(unwrapExpr(node.expression.expression)) &&
      unwrapExpr(node.expression.expression).text === "Effect"
    ) {
      const fnArg = node.arguments[0]
      if (fnArg && ts.isFunctionExpression(fnArg) && fnArg.body) {
        ts.forEachChild(fnArg.body, (child) => visit(child, true))
        return
      }
    }

    // Entering a nested callback function resets `insideEffectGenDirect`
    const nextInsideGen = isFunctionLike(node) ? false : insideEffectGenDirect
    ts.forEachChild(node, (child) => visit(child, nextInsideGen))
  }

  visit(sf, false)
  violations.push(...auditExplorerSealedMetaBoundary(relPath, content))
  return violations
}

const isTypeOnlyImportDeclaration = (node) => {
  const clause = node.importClause
  if (!clause) return false
  if (clause.isTypeOnly) return true
  if (
    !clause.name &&
    clause.namedBindings &&
    ts.isNamedImports(clause.namedBindings) &&
    clause.namedBindings.elements.length > 0 &&
    clause.namedBindings.elements.every((el) => el.isTypeOnly)
  ) {
    return true
  }
  return false
}

const isTypeOnlyExportDeclaration = (node) => {
  if (node.isTypeOnly) return true
  if (
    node.exportClause &&
    ts.isNamedExports(node.exportClause) &&
    node.exportClause.elements.length > 0 &&
    node.exportClause.elements.every((el) => el.isTypeOnly)
  ) {
    return true
  }
  return false
}

const collectStaticImportSpecifiers = (filePath, content) => {
  const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true)
  const specs = []
  const visit = (node) => {
    if (
      ts.isImportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      !isTypeOnlyImportDeclaration(node)
    ) {
      specs.push(node.moduleSpecifier.text)
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      !isTypeOnlyExportDeclaration(node)
    ) {
      specs.push(node.moduleSpecifier.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return specs
}

const collectImportSpecifiers = (filePath, content) => {
  const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true)
  const specs = []
  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specs.push(node.moduleSpecifier.text)
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      specs.push(node.arguments[0].text)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return specs
}

/**
 * Runs the full architectural verification suite across a workspace root.
 */
export const runArchitectureCheck = async (rawRootDir = process.cwd()) => {
  let rootDir = rawRootDir
  try {
    await fs.access(path.join(rootDir, "src/server/routes/routeAuth.ts"))
  } catch {
    const monorepoWebCandidate = path.join(rootDir, "apps/web")
    try {
      await fs.access(path.join(monorepoWebCandidate, "src/server/routes/routeAuth.ts"))
      rootDir = monorepoWebCandidate
    } catch {
      // fall through so standard readFile surfaces ENOENT
    }
  }
  const violations = []
  const routeAuthPath = path.join(rootDir, "src/server/routes/routeAuth.ts")
  const routeAuthContent = await fs.readFile(routeAuthPath, "utf8")
  const registry = parseRouteAuthRegistry(routeAuthContent, "src/server/routes/routeAuth.ts")
  violations.push(...registry.violations)

  // 1. Audit all HTTP route files
  const routesDir = path.join(rootDir, "src/server/routes")
  const mcpDir = path.join(rootDir, "src/mcp")
  const modularRouteFiles = (await fs.readdir(routesDir))
    .filter((f) => f.endsWith(".ts") && f !== "routeAuth.ts")
    .sort()
    .map((f) => path.join(routesDir, f))
  const mcpRouteFiles = (await fs.readdir(mcpDir))
    .filter((f) => f.endsWith("Routes.ts"))
    .sort()
    .map((f) => path.join(mcpDir, f))

  const allRouteFiles = [
    path.join(rootDir, "src/server/apiRoutes.ts"),
    path.join(rootDir, "src/server/AgentReadyRoutes.ts"),
    ...modularRouteFiles,
    ...mcpRouteFiles
  ]

  let totalRoutesAudited = 0
  for (const abs of allRouteFiles) {
    const rel = path.relative(rootDir, abs).replaceAll(path.sep, "/")
    const content = await fs.readFile(abs, "utf8")
    const res = auditRouteFile(rel, content, registry)
    totalRoutesAudited += res.routeCount
    violations.push(...res.violations)
  }

  // 2. Verify modular route files are registered in routeAuth.ts and mounted in entry.server.ts (directly, via createServerLayer.ts, or via apiRoutes.ts)
  const entryServerPath = path.join(rootDir, "src/server/entry.server.ts")
  const entryServerContent = await fs.readFile(entryServerPath, "utf8")
  const createServerLayerPath = path.join(rootDir, "src/server/createServerLayer.ts")
  const entryUsesFactory = entryServerContent.includes("./createServerLayer.ts")
  const factoryContent = entryUsesFactory
    ? await fs.readFile(createServerLayerPath, "utf8").catch(() => "")
    : ""
  const combinedEntryContent = `${entryServerContent}\n${factoryContent}`
  const apiRoutesPath = path.join(rootDir, "src/server/apiRoutes.ts")
  const apiRoutesContent = await fs.readFile(apiRoutesPath, "utf8")
  const entryMountsApiRoutes = combinedEntryContent.includes("./apiRoutes.ts")
  for (const abs of modularRouteFiles) {
    const base = path.basename(abs, ".ts")
    if (!registry.registeredModules.has(base)) {
      violations.push(
        `src/server/routes/${base}.ts: modular route module is not registered in REGISTERED_ROUTE_MODULES in src/server/routes/routeAuth.ts`
      )
    }
    const mountedDirectly = combinedEntryContent.includes(`./routes/${base}.ts`)
    const mountedViaApiRoutes = entryMountsApiRoutes && apiRoutesContent.includes(`./routes/${base}.ts`)
    if (!mountedDirectly && !mountedViaApiRoutes) {
      violations.push(
        `src/server/routes/${base}.ts: modular route module is not mounted in src/server/entry.server.ts (or composed via src/server/createServerLayer.ts / src/server/apiRoutes.ts)`
      )
    }
  }

  // 3. Anti-flake test linting across src/tests/
  const testsDir = path.join(rootDir, "src/tests")
  const testFiles = (await walk(testsDir)).filter((f) => f.endsWith(".ts")).sort()
  for (const abs of testFiles) {
    const rel = path.relative(rootDir, abs).replaceAll(path.sep, "/")
    const content = await fs.readFile(abs, "utf8")
    violations.push(...auditTestFile(rel, content))
  }

  // 4. Effect & boundary hygiene across src/{client,server,mcp,sandbox,acp}/
  const hygieneDirs = [
    "src/client",
    "src/server",
    "src/mcp",
    "src/sandbox",
    "src/acp"
  ]
  let hygieneFilesAudited = 0
  for (const sub of hygieneDirs) {
    const subDir = path.join(rootDir, sub)
    let files = []
    try {
      files = (await walk(subDir)).filter(
        (f) => f.endsWith(".ts") && !f.endsWith(".d.ts") && !f.includes(`${path.sep}_generated${path.sep}`)
      )
    } catch {
      continue
    }
    for (const abs of files) {
      hygieneFilesAudited += 1
      const rel = path.relative(rootDir, abs).replaceAll(path.sep, "/")
      const content = await fs.readFile(abs, "utf8")
      violations.push(...auditEffectHygiene(rel, content))
    }
  }

  // 5. Lightweight dead-file / orphan-module check across server/{routes,secrets}, client/*, and ui/ai
  const isNonTestTsFile = (f) =>
    f.endsWith(".ts") &&
    !f.endsWith(".d.ts") &&
    !f.endsWith(".test.ts") &&
    !f.endsWith(".spec.ts") &&
    !f.includes(`${path.sep}src${path.sep}tests${path.sep}`)
  const uiPkgSrcDir = path.resolve(rootDir, "../../packages/ui/src")
  const extraSrcFiles = []
  for (const extraDir of [uiPkgSrcDir]) {
    try {
      extraSrcFiles.push(...(await walk(extraDir)).filter(isNonTestTsFile))
    } catch {
      // optional when running outside full monorepo
    }
  }
  const allSrcFiles = [
    ...(await walk(path.join(rootDir, "src"))).filter(isNonTestTsFile),
    ...extraSrcFiles
  ]
  const referencedTargets = new Set()
  for (const abs of allSrcFiles) {
    const content = await fs.readFile(abs, "utf8")
    const dir = path.dirname(abs)
    for (const spec of collectImportSpecifiers(abs, content)) {
      let resolved = null
      if (spec.startsWith(".")) {
        resolved = path.resolve(dir, spec)
      } else if (spec === "@openagentsinc/ui") {
        resolved = path.join(uiPkgSrcDir, "index.ts")
      } else if (spec.startsWith("@openagentsinc/ui/")) {
        const subpath = spec.slice("@openagentsinc/ui/".length)
        if (subpath.endsWith(".ts") && !abs.startsWith(uiPkgSrcDir)) {
          const rel = path.relative(rootDir, abs).replaceAll(path.sep, "/")
          violations.push(
            `${rel}: deep wildcard import "${spec}" bypasses @openagentsinc/ui subpath exports (import from @openagentsinc/ui/{primitives,ai,tokens,icons,dom,contracts,composer,composer/prosemirror,workbench,desktop-kit,voice})`
          )
        }
        resolved = path.resolve(uiPkgSrcDir, subpath)
      }
      if (!resolved) continue
      referencedTargets.add(resolved)
      if (!resolved.endsWith(".ts")) {
        referencedTargets.add(`${resolved}.ts`)
        referencedTargets.add(path.join(resolved, "index.ts"))
      }
    }
  }

  const legacyOrphanAllowlist = new Set()
  const orphanCheckDirs = [
    path.join(rootDir, "src/server/routes"),
    path.join(rootDir, "src/server/secrets"),
    path.join(rootDir, "src/client/services"),
    path.join(rootDir, "src/client/slices"),
    path.join(rootDir, "src/client/components"),
    path.join(rootDir, "src/client/pages"),
    path.join(rootDir, "src/client/commands"),
    path.join(rootDir, "src/client/queries"),
    path.resolve(rootDir, "../../packages/ui/src/ai"),
    path.resolve(rootDir, "../../packages/ui/src/workbench"),
    path.resolve(rootDir, "../../packages/ui/src/voice")
  ]
  for (const dir of orphanCheckDirs) {
    let entries = []
    try {
      entries = (await walk(dir)).filter(isNonTestTsFile)
    } catch {
      continue
    }
    for (const abs of entries) {
      if (path.basename(abs) === "index.ts") continue
      // Story files are collected by glob in packages/ui/src/library/registry.ts, never by a static import.
      if (abs.endsWith(".stories.ts")) continue
      const rel = path.relative(rootDir, abs).replaceAll(path.sep, "/")
      if (legacyOrphanAllowlist.has(rel)) continue
      if (!referencedTargets.has(abs)) {
        violations.push(`${rel}: orphan module is not imported anywhere in non-test src/`)
      }
    }
  }

  // 6. Monolith line-count ratchet & duplicate .mjs script check across apps/ and packages/
  const monorepoRoot = path.resolve(rootDir, "../..")
  violations.push(...(await auditMonolithRatchetAndDuplicateScripts(monorepoRoot)))

  // 7. Effect v4 architecture ratchet gates (hard-zero EventEmitter / plain Error + monotonic ceilings, #14547)
  const effectRatchet = await auditEffectWorkspaceRatchet(monorepoRoot, EFFECT_RATCHET_CEILINGS)
  violations.push(...effectRatchet.violations)

  // 8. Product reliability guards (org-credit fallback, no fake draft-slash nav, truthful MCP dots, Local<->Cloud auth)
  violations.push(...(await auditProductReliabilityGuards(rootDir, monorepoRoot)))

  return {
    ok: violations.length === 0,
    routeFilesAudited: allRouteFiles.length,
    totalRoutesAudited,
    testFilesAudited: testFiles.length,
    hygieneFilesAudited,
    effectRatchetFilesAudited: effectRatchet.filesAudited,
    effectRatchetCounts: effectRatchet.counts,
    violations
  }
}

export const MAX_NEW_SOURCE_FILE_LINES = 1500
export const MAX_NEW_TEST_FILE_LINES = 2000

/**
 * Monotonic downward line-count ratchet for legacy oversized files (>1,500 lines source,
 * >2,000 lines test). As monoliths are decomposed, lower these caps in the same commit
 * and never raise them. Any new file exceeding the ceiling fails `check:arch`.
 */
export const LEGACY_FILE_LINE_RATCHET = {
  "apps/web/src/client/App.ts": 1750,
  "apps/web/src/client/app/commands.ts": 1560,
  "apps/web/src/client/app/update/authAndConversationHandlers.ts": 1520,
  "apps/web/src/client/pages/tassadarPlaygrounds.ts": 1560,
  "apps/web/src/tests/OpenAgentsApp.test.ts": 5938,
  "apps/web/src/tests/OaWorkerHarness.test.ts": 5002,
  "apps/web/src/server/DesktopHostHub.ts": 3845,
  "apps/web/src/client/commands/SessionCommands.ts": 3643,
  "apps/web/src/server/ProviderAccountService.ts": 3574,
  "apps/web/src/server/AgentReadyData.ts": 2924,
  "apps/web/src/sandbox/workspace.ts": 3135,
  "apps/web/src/sandbox/providers.ts": 2965,
  "apps/web/src/server/SessionEventStore.ts": 1850,
  "packages/shared/src/provider-adapter-core.ts": 2641,
  "packages/ui/src/ai/OAComposer.ts": 2576,
  "apps/web/src/sandbox/preview-manager.ts": 2526,
  "apps/web/src/client/services/AppConvexSync.ts": 1700,
  "apps/web/src/mcp/ProgressiveGateway.ts": 2301,
  "apps/web/src/server/GitHubWebhookService.ts": 2298,
  "apps/web/src/client/queries/WorkspaceQueries.ts": 2100,
  "apps/web/src/tests/SandboxProviderProxySecurity.test.ts": 2281,
  "apps/web/src/tests/MemoryLedger.test.ts": 2133,
  "apps/web/src/tests/ProviderExecutionControlPlane.test.ts": 2077,
  "apps/web/src/tests/RemoteRuntimeAdapters.test.ts": 2058,
  "apps/web/src/tests/McpCredentialVaultConvex.test.ts": 2012,
  "apps/web/src/server/SandboxBridge.ts": 1988,
  "packages/ui/src/PreviewPane.ts": 1945,
  "apps/web/src/sandbox/provider-drivers.ts": 1913,
  "apps/web/src/mcp/CredentialVault.ts": 1737,
  "packages/shared/src/preview.ts": 1731,
  "packages/agent/src/workspaceIndex.ts": 1711,
  "packages/agent/src/plugin/promptAndContextHooks.ts": 1586,
  "packages/agent/src/OpenAgentsEngine.ts": 1512,
  "apps/web/src/server/runtimes/RemoteRuntimeAdapter.ts": 1664,
  "apps/web/src/mcp/RuntimesControlPlane.ts": 1659,
  "packages/ui/src/DiffView.ts": 1860,
  "packages/shared/src/workspace-core.ts": 1560,
  "packages/shared/src/atif-traces.ts": 1580,
  "packages/shared/src/modular-span-bridge.ts": 2430,
  "packages/shared/src/plugin-vnext.ts": 1670,
  "packages/shared/src/ui-jarvis.ts": 2010,
  "packages/agent/src/sidecars/store.ts": 1530,
  "packages/agent/src/clearing/authorRoyaltySweeper.ts": 1965,
  "packages/agent/src/git/handoffBundle.ts": 1590,
  "packages/agent/src/plugin/revocationSubscriber.ts": 1610,
  "packages/agent/src/plugin/swarmFetcher.ts": 1880,
  "packages/agent/src/psionic-engine/TaskRuntimeService.ts": 1770,
  "packages/agent/src/psionic-engine/TurnSnapshotsService.ts": 1620,
  "packages/agent/src/psionic-engine/layers/desktopPluginRuntime.ts": 1540,
  "packages/agent/src/psionic-engine/turnLoopToolExecutor.ts": 1530,
  "packages/agent/src/psionic-engine/zeratul/controller.ts": 1990,
  "packages/agent/src/psionic-engine/zeratul/systemOneClient.ts": 1630,
  "packages/agent/src/psionic-engine/zeratul/workingMemory.ts": 1920,
  "packages/agent/src/server/__tests__/roadmapCrossContractAcceptance.test.ts": 3410,
  "packages/agent/src/server/handoffBundleRoutes.ts": 1912,
  "packages/agent/src/server/sessionHost.ts": 1880,
  "apps/web/src/server/lib/oaFleetRouter.test.ts": 2249,
  "packages/agent/src/psionic-engine/sqlite/sessionCatalog.ts": 1977,
  "apps/web/src/server/lib/oaFleetRouter.ts": 1782,
  "packages/shared/src/gateway.ts": 1698,
  "packages/shared/src/rsi-service.ts": 1582,
  "apps/web/src/server/CreditLedgerService.ts": 1576,
  "packages/agent/src/sidecars/catalog.ts": 1980,
  "packages/agent/src/skills/watcher.ts": 1661,
  "packages/agent/src/sandbox/hostShellSandbox.ts": 1551,
  "packages/agent/src/tools/executeBatch.ts": 1726,
  "packages/shared/src/explorer.ts": 1600,
  "packages/ui/src/explorer/ExplorerSurface.ts": 1600,
  "packages/ui/src/explorer/explorerDataflowProjection.ts": 1900,
  "packages/wallet/src/sparkWallet.ts": 1840,
  "apps/coalesce-site/src/App.ts": 1847,
  "apps/effuse-site/src/App.ts": 1681,
  "apps/psionic-mobile/src/App.ts": 17795,
  "apps/psionic-mobile/src/bridge.ts": 2387,
  "apps/psionic-mobile/src/inboxShelves.ts": 1875,
  "apps/psionic-mobile/src/screenAtlas.ts": 1660,
  "apps/psionic-mobile/src/workspaceControls.ts": 1709,
  "apps/psionic-mobile/src/zealotGym.ts": 3250,
  "apps/web/src/client/app/commands.ts": 1553,
  "apps/web/src/client/app/update/authAndConversationHandlers.ts": 1509,
  "apps/web/src/client/pages/tassadarPlaygrounds.ts": 1557,
  "packages/effuse/src/ai/loop.ts": 1745,
  "packages/effuse/src/server/db.ts": 1591,
  "packages/effuse/src/server/middleware.ts": 1983,
  "packages/effuse/src/server/model.ts": 2082,
  "packages/effuse/src/server/storage.ts": 1618,
  "packages/effuse/src/server/workflow.ts": 1632
}

const RATCHET_SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "out",
  "Generated",
  ".git",
  ".next",
  "coverage"
])

async function walkRatchetFiles(dir) {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const out = []
  for (const entry of entries) {
    if (RATCHET_SKIP_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...(await walkRatchetFiles(full)))
    } else if (
      entry.isFile() &&
      (entry.name.endsWith(".ts") || entry.name.endsWith(".mjs")) &&
      !entry.name.endsWith(".d.ts")
    ) {
      out.push(full)
    }
  }
  return out
}

// Generated Vite/Rolldown standalone bundles (sources live in apps/web/src/standalone/ under the 1,500-line ceiling).
const GENERATED_STANDALONE_BUNDLES = new Set([
  "apps/web/public/desktop-host-bridge.mjs",
  "apps/web/public/openagents-mcp.mjs"
])

export async function auditMonolithRatchetAndDuplicateScripts(monorepoRoot) {
  const violations = []
  for (const top of ["apps", "packages"]) {
    const files = await walkRatchetFiles(path.join(monorepoRoot, top))
    for (const abs of files) {
      const rel = path.relative(monorepoRoot, abs).replaceAll(path.sep, "/")
      if (
        GENERATED_STANDALONE_BUNDLES.has(rel) ||
        rel.startsWith("apps/psionic-code/") ||
        rel.startsWith("apps/psionic-desktop/") ||
        rel.startsWith("apps/psionic-mobile/") ||
        rel.startsWith("apps/effuse-site/") ||
        rel.startsWith("apps/coalesce-site/") ||
        rel.startsWith("packages/effuse/") ||
        rel.startsWith("packages/effuse-cli/") ||
        rel.startsWith("packages/coalesce/") ||
        rel.startsWith("packages/coalesce-cli/")
      ) {
        continue
      }
      const content = await fs.readFile(abs, "utf8")
      const lineCount = content.length === 0 ? 0 : content.split("\n").length - (content.endsWith("\n") ? 1 : 0)
      const isTest = rel.endsWith(".test.ts") || rel.endsWith(".spec.ts")
      const defaultLimit = isTest ? MAX_NEW_TEST_FILE_LINES : MAX_NEW_SOURCE_FILE_LINES
      const ceiling = Object.prototype.hasOwnProperty.call(LEGACY_FILE_LINE_RATCHET, rel)
        ? LEGACY_FILE_LINE_RATCHET[rel]
        : defaultLimit
      if (lineCount > ceiling) {
        violations.push(
          `${rel}: ${lineCount} lines exceeds ceiling of ${ceiling} lines (decompose into focused modules instead of growing monoliths)`
        )
      }
    }
  }

  // Zero duplicate .mjs scripts between apps/web/scripts/ and apps/web/public/
  const scriptsDir = path.join(monorepoRoot, "apps/web/scripts")
  const publicDir = path.join(monorepoRoot, "apps/web/public")
  try {
    const scriptEntries = await fs.readdir(scriptsDir)
    for (const name of scriptEntries) {
      if (!name.endsWith(".mjs")) continue
      const publicPath = path.join(publicDir, name)
      try {
        await fs.access(publicPath)
      } catch {
        continue
      }
      const scriptSrc = await fs.readFile(path.join(scriptsDir, name), "utf8")
      const lines = scriptSrc.split("\n").length
      if (lines > 50) {
        violations.push(
          `apps/web/scripts/${name}: ${lines} lines duplicates apps/web/public/${name}; keep scripts/${name} as a <=50-line forwarding shim`
        )
      }
    }
  } catch {
    // ignore if running outside monorepo layout
  }

  // Full-workspace Tarjan circular-import SCC audit across packages/*/src, apps/web/src/*,
  // and apps/psionic-code/src (ratcheted <= MAX_PREEXISTING_PSIONIC_CODE_SCCS).
  const sccTargetDirs = [
    "packages/shared/src",
    "packages/ui/src",
    "packages/agent/src",
    "packages/voice/src",
    "packages/effect-acp/src",
    "packages/wallet/src",
    "packages/trace-seller/src",
    "apps/web/src/client",
    "apps/web/src/server",
    "apps/web/src/mcp",
    "apps/web/src/acp",
    "apps/web/src/standalone",
    "apps/psionic-code/src"
  ]
  for (const targetRel of sccTargetDirs) {
    const sccs = await auditDirectoryImportSccs(monorepoRoot, targetRel)
    if (targetRel === "apps/psionic-code/src") {
      if (sccs.length > MAX_PREEXISTING_PSIONIC_CODE_SCCS) {
        violations.push(
          `Circular import SCC ceiling exceeded in ${targetRel}: ${sccs.length} > ${MAX_PREEXISTING_PSIONIC_CODE_SCCS}`
        )
      }
      if (targetRel === "packages/agent/src") {
      for (const comp of sccs) {
        const isKnownLoopbackServerScc = comp.every((fileRel) =>
          PREEXISTING_AGENT_SERVER_SCC.has(fileRel)
        )
        if (!isKnownLoopbackServerScc) {
          violations.push(
            `Circular import SCC in ${targetRel}: ${comp.join(" <-> ")}`
          )
        }
      }
      continue
    }
    for (const comp of sccs) {
        const matchingBaseline = PREEXISTING_PSIONIC_CODE_SCCS.find((allowed) =>
          comp.every((fileRel) => allowed.has(fileRel))
        )
        if (!matchingBaseline) {
          violations.push(
            `Circular import SCC in ${targetRel}: ${comp.join(" <-> ")}`
          )
        }
      }
      continue
    }
    if (targetRel === "packages/agent/src") {
      for (const comp of sccs) {
        const isKnownLoopbackServerScc = comp.every((fileRel) =>
          PREEXISTING_AGENT_SERVER_SCC.has(fileRel)
        )
        if (!isKnownLoopbackServerScc) {
          violations.push(
            `Circular import SCC in ${targetRel}: ${comp.join(" <-> ")}`
          )
        }
      }
      continue
    }
    for (const comp of sccs) {
      violations.push(
        `Circular import SCC in ${targetRel}: ${comp.join(" <-> ")}`
      )
    }
  }

  return violations
}

/**
 * Ratcheted ceiling for pre-existing runtime circular-import SCCs in `apps/psionic-code/src`
 * whose files (`src/chat/session*.ts`, `src/chat/turn*.ts`, `src/skills/*`) belong to
 * active session/turn-loop modules (`ARC-05/06/08`). Lower this ceiling when decomposed;
 * NEVER raise it or add new file sets!
 */
export const MAX_PREEXISTING_PSIONIC_CODE_SCCS = 2

export const PREEXISTING_PSIONIC_CODE_SCC_PAIRS = [
  [
    "apps/psionic-code/src/skills/discovery.ts",
    "apps/psionic-code/src/skills/toolSurface.ts"
  ],
  [
    "apps/psionic-code/src/chat/sessionHooksBridge.ts",
    "apps/psionic-code/src/chat/sessionTypes.ts",
    "apps/psionic-code/src/chat/stallWatchdog.ts",
    "apps/psionic-code/src/chat/toolSurfaceAssembler.ts",
    "apps/psionic-code/src/chat/turnSkillsPipeline.ts"
  ]
]

const PREEXISTING_PSIONIC_CODE_SCCS = PREEXISTING_PSIONIC_CODE_SCC_PAIRS.map(
  (group) => new Set(group)
)

const PREEXISTING_AGENT_SERVER_SCC = new Set([
  "packages/agent/src/server/fetch.ts",
  "packages/agent/src/server/pairedGateway.ts",
  "packages/agent/src/server/serverProcess.ts"
])

export async function auditDirectoryImportSccs(monorepoRoot, targetRel) {
  const targetRoot = path.join(monorepoRoot, targetRel)
  try {
    const targetFiles = (await walkRatchetFiles(targetRoot)).filter(
      (f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.endsWith(".spec.ts")
    )
    if (targetFiles.length === 0) return []
    const fileSet = new Set(targetFiles.map((f) => path.resolve(f)))
    const adj = new Map()
    const relByAbs = new Map()
    for (const abs of targetFiles) {
      const resolvedAbs = path.resolve(abs)
      const rel = path.relative(monorepoRoot, resolvedAbs).replaceAll(path.sep, "/")
      relByAbs.set(resolvedAbs, rel)
    }
    for (const abs of targetFiles) {
      const resolvedAbs = path.resolve(abs)
      const src = await fs.readFile(resolvedAbs, "utf8")
      const edges = new Set()
      for (const rawTarget of collectStaticImportSpecifiers(resolvedAbs, src)) {
        if (!rawTarget.startsWith(".")) continue
        const stripped = rawTarget.replace(/\.(?:m?js|cjs)$/, "")
        for (const base of [
          path.resolve(path.dirname(resolvedAbs), rawTarget),
          path.resolve(path.dirname(resolvedAbs), stripped)
        ]) {
          const candidate = fileSet.has(base)
            ? base
            : fileSet.has(`${base}.ts`)
              ? `${base}.ts`
              : fileSet.has(path.join(base, "index.ts"))
                ? path.join(base, "index.ts")
                : null
          if (candidate && candidate !== resolvedAbs) {
            edges.add(relByAbs.get(candidate))
            break
          }
        }
      }
      adj.set(relByAbs.get(resolvedAbs), edges)
    }
    return computeTarjanMultiNodeSccs(relByAbs.values(), adj)
  } catch {
    return []
  }
}

const isDirectCli =
  typeof process.argv[1] === "string" &&
  process.argv[1].length > 0 &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isDirectCli) {
  const result = await runArchitectureCheck(process.cwd())
  if (!result.ok) {
    console.error("Architectural & route-auth check failed:\n")
    for (const v of result.violations) {
      console.error(`  - ${v}`)
    }
    console.error(`\nFound ${result.violations.length} violation(s).`)
    process.exit(1)
  }
  console.log(
    `check:arch passed (${result.routeFilesAudited} route files / ${result.totalRoutesAudited} routes verified, ${result.testFilesAudited} test files anti-flake clean, ${result.hygieneFilesAudited} modules checked, ${result.effectRatchetFilesAudited} prod files Effect-ratchet clean)`
  )
}
