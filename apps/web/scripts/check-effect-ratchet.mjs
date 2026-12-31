/**
 * OpenAgents Effect v4 Architecture Ratchet Gates (#14547).
 *
 * Uses the TypeScript AST parser to enforce monotonic Effect v4 hygiene across
 * all production TypeScript sources in `apps/` and `packages/` (excluding tests,
 * fixtures, stories, examples, showcase, build scripts, and generated code):
 *
 *   Hard-zero gates:
 *     - `extends EventEmitter` classes: 0
 *     - Non-worker plain `extends Error` classes: 0
 *
 *   Monotonic downward workspace ceilings (post–Wave 3 baseline):
 *     - Blocking `fs.*Sync` calls
 *     - Swallowed empty `catch {}` / `.catch(() => {})` handlers
 *     - Raw `fetch()` calls
 *     - Raw `process.env` accesses
 *     - Direct `Effect.run*` calls
 *     - Effect `*Unsafe` primitive bridge calls
 *
 * When a refactor reduces any count below its ceiling, lower the ceiling in
 * `EFFECT_RATCHET_CEILINGS` in the same commit so debt can only move downward.
 */
import fs from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import ts from "typescript"

export const EFFECT_RATCHET_CEILINGS = {
  eventEmitterClasses: 0,
  nonWorkerPlainErrorClasses: 0,
  fsSyncCalls: 1005,
  swallowedCatches: 655,
  rawFetchCalls: 96,
  rawProcessEnvReads: 412,
  effectRunCalls: 65,
  unsafePrimitiveCalls: 156,
  consoleCalls: 3,
  rawTimerCalls: 173,
  newPromiseCalls: 127
}

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "out",
  "Generated",
  "_generated",
  ".git",
  ".next",
  "coverage",
  "build",
  "public",
  ".turbo"
])

const NON_PROD_SEGMENT_RE =
  /(^|\/)(tests?|__tests__|__mocks__|fixtures|examples|showcase|scripts|script)(\/|$)/
const NON_PROD_FILE_RE = /\.(test|spec|bench|stories)\.(ts|tsx)$/
const WORKER_FILE_RE = /worker/i

const FS_SYNC_METHODS = new Set([
  "readFileSync",
  "writeFileSync",
  "existsSync",
  "mkdirSync",
  "readdirSync",
  "statSync",
  "lstatSync",
  "unlinkSync",
  "rmSync",
  "rmdirSync",
  "renameSync",
  "copyFileSync",
  "appendFileSync",
  "chmodSync",
  "accessSync",
  "realpathSync",
  "mkdtempSync",
  "openSync",
  "closeSync",
  "utimesSync",
  "symlinkSync",
  "fstatSync",
  "truncateSync",
  "fsyncSync",
  "readlinkSync"
])

const EFFECT_RUN_METHODS = new Set([
  "runSync",
  "runPromise",
  "runFork",
  "runCallback",
  "runSyncExit",
  "runPromiseExit"
])

const EFFECT_UNSAFE_MODULES = new Set([
  "Ref",
  "Semaphore",
  "Deferred",
  "PubSub",
  "Queue",
  "SubscriptionRef",
  "FiberRef",
  "SynchronizedRef"
])

const CONSOLE_METHODS = new Set(["log", "warn", "error", "info", "debug"])

const QUICK_AST_PREFILTER_RE =
  /EventEmitter|\bextends\b|Sync\s*\(|\bcatch\b|\bfetch\s*\(|process\.env|Effect\.run|Unsafe|unsafe(?:Make|Get|Set|Offer)|console\.|setTimeout|setInterval|new\s+Promise/

const lineOf = (sf, node) =>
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

const isSwallowedCallback = (fnNode) => {
  const fn = unwrapExpr(fnNode)
  if (!fn || (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn))) return false
  if (ts.isBlock(fn.body)) {
    if (fn.body.statements.length === 0) return true
    if (fn.body.statements.length === 1) {
      const stmt = fn.body.statements[0]
      if (ts.isReturnStatement(stmt)) {
        if (!stmt.expression) return true
        const ret = unwrapExpr(stmt.expression)
        if (
          (ts.isIdentifier(ret) && ret.text === "undefined") ||
          ret.kind === ts.SyntaxKind.NullKeyword ||
          ts.isVoidExpression(ret)
        ) {
          return true
        }
      }
    }
    return false
  }
  const body = unwrapExpr(fn.body)
  return (
    (ts.isIdentifier(body) && body.text === "undefined") ||
    body.kind === ts.SyntaxKind.NullKeyword ||
    ts.isVoidExpression(body)
  )
}

const PSIONIC_CODE_OWNED_PREFIXES = [
  "apps/psionic-code/",
  "apps/desktop/",
  "apps/mobile/",
  "apps/storybook/",
  "packages/ui-kit/",
  "apps/effuse-site/",
  "apps/coalesce-site/",
  "packages/effuse/",
  "packages/effuse-cli/",
  "packages/coalesce/",
  "packages/coalesce-cli/",
  "packages/wallet/",
  "packages/trace-seller/",
  "packages/agent/src/psionic-engine/",
  "packages/agent/src/tbench/",
  "packages/agent/src/providers/",
  "packages/agent/src/client/",
  "packages/agent/src/runner/",
  "packages/agent/src/plugin/",
  "packages/agent/src/clearing/",
  "packages/agent/src/git/",
  "packages/agent/src/sovereign/",
  "packages/agent/src/server/",
  "packages/agent/bin/"
]

export const isProductionEffectRatchetFile = (relPath) => {
  const normalized = relPath.replaceAll("\\", "/")
  if (!normalized.endsWith(".ts") && !normalized.endsWith(".tsx")) return false
  if (normalized.endsWith(".d.ts")) return false
  if (PSIONIC_CODE_OWNED_PREFIXES.some((prefix) => normalized.startsWith(prefix))) return false
  if (NON_PROD_SEGMENT_RE.test(normalized)) return false
  if (NON_PROD_FILE_RE.test(normalized)) return false
  if (normalized.includes("/_generated/")) return false
  return true
}

/**
 * Pure single-file AST audit for Effect architecture ratchet checks.
 */
export const auditEffectRatchetFile = (relPath, content) => {
  const counts = {
    eventEmitterClasses: 0,
    nonWorkerPlainErrorClasses: 0,
    fsSyncCalls: 0,
    swallowedCatches: 0,
    rawFetchCalls: 0,
    rawProcessEnvReads: 0,
    effectRunCalls: 0,
    unsafePrimitiveCalls: 0,
    consoleCalls: 0,
    rawTimerCalls: 0,
    newPromiseCalls: 0
  }
  const hardViolations = []

  if (!QUICK_AST_PREFILTER_RE.test(content)) {
    return { counts, hardViolations }
  }

  const scriptKind = relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sf = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, scriptKind)
  const isWorkerFile = WORKER_FILE_RE.test(path.basename(relPath))

  const visit = (node) => {
    // 1. Class heritage: extends EventEmitter / extends Error
    if ((ts.isClassDeclaration(node) || ts.isClassExpression(node)) && node.heritageClauses) {
      for (const clause of node.heritageClauses) {
        if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue
        for (const exprType of clause.types) {
          const baseText = exprType.expression.getText(sf).trim()
          if (baseText === "EventEmitter" || baseText.endsWith(".EventEmitter")) {
            counts.eventEmitterClasses += 1
            const name = node.name ? node.name.text : "<anonymous>"
            hardViolations.push(
              `${relPath}:${lineOf(sf, exprType)}: class ${name} extends EventEmitter is forbidden (use Effect PubSub / EffectPubSubEmitter)`
            )
          } else if (
            !isWorkerFile &&
            (baseText === "Error" || baseText === "globalThis.Error")
          ) {
            counts.nonWorkerPlainErrorClasses += 1
            const name = node.name ? node.name.text : "<anonymous>"
            hardViolations.push(
              `${relPath}:${lineOf(sf, exprType)}: class ${name} extends Error is forbidden in non-worker prod code (use Schema.TaggedErrorClass or Data.TaggedError)`
            )
          }
        }
      }
    }

    // 2. Empty catch {} clause
    if (ts.isCatchClause(node) && node.block.statements.length === 0) {
      counts.swallowedCatches += 1
    }

    // 3. process.env property access
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "process" &&
      node.name.text === "env"
    ) {
      counts.rawProcessEnvReads += 1
    }

    // 3b. new Promise(...) expressions
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "Promise"
    ) {
      counts.newPromiseCalls += 1
    }

    // 4. Call expressions: fs.*Sync, .catch(() => {}), fetch(), Effect.run*, *Unsafe, console.*, timers
    if (ts.isCallExpression(node)) {
      const callee = unwrapExpr(node.expression)

      if (ts.isIdentifier(callee)) {
        if (callee.text === "fetch") {
          counts.rawFetchCalls += 1
        } else if (FS_SYNC_METHODS.has(callee.text)) {
          counts.fsSyncCalls += 1
        } else if (callee.text === "setTimeout" || callee.text === "setInterval") {
          counts.rawTimerCalls += 1
        } else if (
          callee.text === "unsafeMake" ||
          callee.text === "unsafeGet" ||
          callee.text === "unsafeSet" ||
          callee.text === "unsafeOffer"
        ) {
          counts.unsafePrimitiveCalls += 1
        }
      } else if (ts.isPropertyAccessExpression(callee)) {
        const prop = callee.name.text
        const obj = unwrapExpr(callee.expression)

        if (FS_SYNC_METHODS.has(prop)) {
          counts.fsSyncCalls += 1
        } else if (
          prop === "fetch" &&
          ts.isIdentifier(obj) &&
          (obj.text === "globalThis" || obj.text === "window" || obj.text === "self")
        ) {
          counts.rawFetchCalls += 1
        } else if (
          (prop === "setTimeout" || prop === "setInterval") &&
          ts.isIdentifier(obj) &&
          (obj.text === "globalThis" || obj.text === "window" || obj.text === "self")
        ) {
          counts.rawTimerCalls += 1
        } else if (
          ts.isIdentifier(obj) &&
          obj.text === "console" &&
          CONSOLE_METHODS.has(prop)
        ) {
          counts.consoleCalls += 1
        } else if (
          prop === "catch" &&
          node.arguments.length >= 1 &&
          isSwallowedCallback(node.arguments[0])
        ) {
          counts.swallowedCatches += 1
        } else if (
          ts.isIdentifier(obj) &&
          obj.text === "Effect" &&
          EFFECT_RUN_METHODS.has(prop)
        ) {
          counts.effectRunCalls += 1
        } else if (
          ts.isIdentifier(obj) &&
          EFFECT_UNSAFE_MODULES.has(obj.text) &&
          prop.includes("Unsafe")
        ) {
          counts.unsafePrimitiveCalls += 1
        }
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sf)
  return { counts, hardViolations }
}

async function walkProdFiles(dir, monorepoRoot, out = []) {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      await walkProdFiles(full, monorepoRoot, out)
    } else if (entry.isFile()) {
      const rel = path.relative(monorepoRoot, full).replaceAll(path.sep, "/")
      if (isProductionEffectRatchetFile(rel)) {
        out.push({ abs: full, rel })
      }
    }
  }
  return out
}

/**
 * Audit all production TS/TSX files across `apps/` and `packages/` against
 * hard-zero Effect invariants and monotonic downward debt ceilings.
 */
export async function auditEffectWorkspaceRatchet(
  monorepoRoot,
  ceilings = EFFECT_RATCHET_CEILINGS
) {
  const files = []
  for (const top of ["packages", "apps"]) {
    await walkProdFiles(path.join(monorepoRoot, top), monorepoRoot, files)
  }

  const counts = {
    eventEmitterClasses: 0,
    nonWorkerPlainErrorClasses: 0,
    fsSyncCalls: 0,
    swallowedCatches: 0,
    rawFetchCalls: 0,
    rawProcessEnvReads: 0,
    effectRunCalls: 0,
    unsafePrimitiveCalls: 0,
    consoleCalls: 0,
    rawTimerCalls: 0,
    newPromiseCalls: 0
  }
  const violations = []

  for (const { abs, rel } of files) {
    const content = await fs.readFile(abs, "utf8")
    const res = auditEffectRatchetFile(rel, content)
    for (const k of Object.keys(counts)) {
      counts[k] += res.counts[k]
    }
    violations.push(...res.hardViolations)
  }

  const ceilingChecks = [
    [
      "fsSyncCalls",
      "blocking fs.*Sync calls",
      "use Effect FileSystem.FileSystem & Path.Path (NodePersistenceLayer)"
    ],
    [
      "swallowedCatches",
      "swallowed empty catch blocks",
      "use recordNonFatalError / recordNonFatalErrorEffect or typed Effect error handling"
    ],
    [
      "rawFetchCalls",
      "raw fetch() calls",
      "use Effect HttpClient (ApiHttpClient / GameBuilderHttpClient / FetchHttpClient)"
    ],
    [
      "rawProcessEnvReads",
      "raw process.env accesses",
      "centralize via Effect Config & Config.Redacted"
    ],
    [
      "effectRunCalls",
      "direct Effect.run* calls",
      "compose inside Effect / ManagedRuntime boundaries instead of mid-stack Effect.run*"
    ],
    [
      "unsafePrimitiveCalls",
      "Effect *Unsafe primitive calls",
      "initialize Ref/Semaphore/Deferred/PubSub inside Effect.gen or Layer.effect"
    ],
    [
      "consoleCalls",
      "unstructured console.* calls",
      "use Effect.log* (Effect.logInfo/Warning/Error/Debug)"
    ],
    [
      "rawTimerCalls",
      "raw setTimeout/setInterval calls",
      "use Effect.sleep, Schedule, Effect.timeoutOption, or Fiber"
    ],
    [
      "newPromiseCalls",
      "manual new Promise(...) wrappers",
      "use Effect.callback, Deferred, or Effect.tryPromise"
    ]
  ]

  for (const [key, label, hint] of ceilingChecks) {
    const cap = ceilings[key]
    if (typeof cap === "number" && counts[key] > cap) {
      violations.push(
        `Effect ratchet exceeded for ${label}: ${counts[key]} > ceiling ${cap} (${hint})`
      )
    }
  }

  return {
    ok: violations.length === 0,
    filesAudited: files.length,
    counts,
    violations
  }
}

/**
 * Full workspace Effect adoption & debt census for audit receipts.
 */
export async function measureEffectWorkspaceMetrics(monorepoRoot) {
  const files = []
  for (const top of ["packages", "apps"]) {
    await walkProdFiles(path.join(monorepoRoot, top), monorepoRoot, files)
  }

  const ratchet = await auditEffectWorkspaceRatchet(monorepoRoot)
  const adoption = {
    totalProdFiles: files.length,
    filesImportingEffect: 0,
    contextServiceDefs: 0,
    taggedErrorClasses: 0,
    managedRuntimeBoundaries: 0,
    effectFileSystemUses: 0,
    effectHttpClientUses: 0,
    effectConfigUses: 0,
    configRedactedUses: 0,
    schemaFromJsonStringUses: 0,
    effectFnUses: 0,
    rawTimerCalls: 0,
    newPromiseCalls: 0,
    consoleCalls: 0
  }

  for (const { abs } of files) {
    const s = await fs.readFile(abs, "utf8")
    if (/from\s+["']effect(?:\/[^"']*)?["']/.test(s)) adoption.filesImportingEffect += 1
    adoption.contextServiceDefs += (s.match(/\b(?:Context|ServiceMap)\.Service\b/g) || []).length
    adoption.taggedErrorClasses += (s.match(/(?:Schema|Data)\.TaggedError(?:Class)?\b/g) || []).length
    adoption.managedRuntimeBoundaries += (s.match(/\bManagedRuntime\.make\b/g) || []).length
    adoption.effectFileSystemUses += (s.match(/\bFileSystem\.FileSystem\b/g) || []).length
    adoption.effectHttpClientUses += (
      s.match(
        /\b(?:HttpClient\.HttpClient|ApiHttpClient|GameBuilderHttpClient|GameBuilderServerHttpClient|FetchHttpClient)\b/g
      ) || []
    ).length
    adoption.effectConfigUses += (
      s.match(
        /\bConfig\.(?:String|Redacted|Number|Boolean|Int|Integer|All|WithDefault|Option|Literal|Map|Array|NonEmptyString|Url|string|redacted|number|boolean|int|all|withDefault|option|literal|map|array)\b/g
      ) || []
    ).length
    adoption.configRedactedUses += (s.match(/\bConfig\.(?:Redacted|redacted)\b/g) || []).length
    adoption.schemaFromJsonStringUses += (s.match(/\bSchema\.fromJsonString\b/g) || []).length
    adoption.effectFnUses += (s.match(/\bEffect\.fn\b/g) || []).length
    adoption.rawTimerCalls += (s.match(/(?<![.\w])(?:setTimeout|setInterval)\s*\(/g) || []).length
    adoption.newPromiseCalls += (s.match(/\bnew\s+Promise\s*(?:<[^>]*>)?\s*\(/g) || []).length
    adoption.consoleCalls += (s.match(/\bconsole\.(?:log|warn|error|info|debug)\s*\(/g) || []).length
  }

  return {
    filesAudited: ratchet.filesAudited,
    ratchetCounts: ratchet.counts,
    adoption,
    hardViolations: ratchet.violations
  }
}

const isDirectCli =
  typeof process.argv[1] === "string" &&
  process.argv[1].length > 0 &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isDirectCli) {
  const monorepoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../..")
  if (process.argv.includes("--metrics")) {
    const metrics = await measureEffectWorkspaceMetrics(monorepoRoot)
    console.log(JSON.stringify(metrics, null, 2))
  } else {
    const result = await auditEffectWorkspaceRatchet(monorepoRoot)
    if (!result.ok) {
      console.error("Effect architecture ratchet check failed:\n")
      for (const v of result.violations) console.error(`  - ${v}`)
      process.exit(1)
    }
    console.log(
      `effect:ratchet passed (${result.filesAudited} prod files, counts=${JSON.stringify(result.counts)})`
    )
  }
}
