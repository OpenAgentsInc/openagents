import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import ts from "typescript"
import {
  isIgnoredWorkspaceDir
} from "./systemPrompt.ts"

// ============================================================================
// 5. PMCoder Edit Integrity Grounding (`2608.06811 III-E`)
// ============================================================================

/**
 * Zero-LLM-cost post-edit syntax grounding for `.json`, `.py` AST, `.ts`/`.tsx`/`.mts`/`.cts`
 * (`< 50 ms` in-process `ts.transpileModule`), and `.coax` merge-conflict checks (`#14267`).
 * Ported from `fww_edit_integrity_check`. Returns a warning string or `null` if clean.
 */
export const checkEditIntegrity = (cwd: string, rawPath: string): string | null => {
  if (!rawPath) return null
  const ext = path.extname(rawPath).toLowerCase()
  const isTsSyntaxFile = ext === ".ts" || ext === ".tsx" || ext === ".mts" || ext === ".cts"
  if (ext !== ".json" && ext !== ".py" && !isTsSyntaxFile && ext !== ".coax") return null
  const full = path.isAbsolute(rawPath) ? rawPath : path.resolve(cwd, rawPath)
  if (!fs.existsSync(full)) return null

  if (ext === ".json") {
    try {
      const stat = fs.statSync(full)
      if (!stat.isFile() || stat.size === 0 || stat.size > 65_536) return null
      const body = fs.readFileSync(full, "utf8")
      JSON.parse(body)
      return null
    } catch (err) {
      const detail = err instanceof Error ? `: ${err.message}` : ""
      return `[Edit Integrity WARNING: ${rawPath} contains invalid JSON syntax after edit${detail}. Fix the JSON syntax immediately before continuing.]`
    }
  }

  if (isTsSyntaxFile) {
    try {
      const stat = fs.statSync(full)
      if (!stat.isFile() || stat.size === 0 || stat.size > 524_288) return null
      const body = fs.readFileSync(full, "utf8")
      const transpiled = ts.transpileModule(body, {
        fileName: full,
        reportDiagnostics: true,
        compilerOptions: {
          target: ts.ScriptTarget.ESNext,
          module: ts.ModuleKind.ESNext,
          jsx: ext === ".tsx" ? ts.JsxEmit.ReactJSX : ts.JsxEmit.Preserve
        }
      })
      const firstErr = (transpiled.diagnostics ?? []).find(
        (d) => d.category === ts.DiagnosticCategory.Error
      )
      if (!firstErr) return null
      let loc = ""
      if (firstErr.file && typeof firstErr.start === "number") {
        const lc = firstErr.file.getLineAndCharacterOfPosition(firstErr.start)
        loc = ` line ${lc.line + 1}:${lc.character + 1}`
      }
      const msg = ts.flattenDiagnosticMessageText(firstErr.messageText, " ")
      return `[Edit Integrity WARNING: TypeScript syntax error in ${rawPath}${loc} (TS${firstErr.code}: ${msg}) — fix syntax now; finish coupled file edits before running full test suite.]`
    } catch {
      return null
    }
  }

  if (ext === ".coax") {
    try {
      const stat = fs.statSync(full)
      if (!stat.isFile() || stat.size === 0 || stat.size > 524_288) return null
      const body = fs.readFileSync(full, "utf8")
      const conflictLine = body
        .split("\n")
        .findIndex((ln) => ln.startsWith("<<<<<<< ") || ln.startsWith("=======") || ln.startsWith(">>>>>>> "))
      if (conflictLine >= 0) {
        return `[Edit Integrity WARNING: ${rawPath} line ${conflictLine + 1} contains an unresolved git conflict marker — fix before running checks.]`
      }
      return null
    } catch {
      return null
    }
  }

  // Python AST syntax check (argv-only, zero .pyc side effects, bounded 1500ms timeout)
  const pyCheck =
    "import ast,sys\ntry:\n ast.parse(open(sys.argv[1],'rb').read(),sys.argv[1])\nexcept SyntaxError as e:\n print(f'SyntaxError line {e.lineno}: {e.msg}')\n sys.exit(1)\n"
  try {
    execFileSync("python3", ["-c", pyCheck, full], {
      cwd,
      encoding: "utf8",
      timeout: 1500,
      maxBuffer: 8192,
      stdio: ["ignore", "pipe", "pipe"]
    })
    return null
  } catch (err) {
    const e = err as { readonly status?: number | null; readonly stdout?: string | Buffer; readonly stderr?: string | Buffer; readonly code?: string }
    if (e.code === "ENOENT") return null // python3 not installed
    if (e.status && e.status !== 0) {
      const msg = `${String(e.stdout ?? "")} ${String(e.stderr ?? "")}`.trim().replace(/\s+/g, " ")
      return `[Edit Integrity WARNING: Python syntax error in ${rawPath}${msg ? `: ${msg}` : ""} — fix this syntax error immediately before running tests.]`
    }
    return null
  }
}

// ============================================================================
// 6. DepSync Post-Edit Consumer Impact Hint (`2611.29242`)
// ============================================================================

export const DEP_STOPWORDS = new Set([
  "return", "import", "from", "class", "async", "await", "const", "export", "struct",
  "string", "float", "false", "true", "None", "True", "False", "self", "this",
  "while", "break", "continue", "raise", "except", "finally", "yield", "assert",
  "print", "super", "value", "error", "result", "index", "count", "length", "default",
  "other", "function", "interface", "public", "private", "static", "typedef", "kwargs",
  "args", "dict", "list", "tuple", "bool", "Optional", "readonly", "number", "boolean",
  "undefined", "null", "void", "type"
])

const DEP_SOURCE_EXTS = new Set([".py", ".coax", ".ts", ".tsx", ".js", ".mjs", ".rs", ".go"])

const isTestBasename = (filePath: string): boolean => {
  const base = path.basename(filePath).toLowerCase()
  return base.startsWith("test_") || base.includes("_test.") || base.includes(".test.") || base.includes(".spec.")
}

const hasWordBoundaryIdent = (hay: string, ident: string): boolean => {
  if (!ident || hay.length < ident.length) return false
  let pos = 0
  while (pos <= hay.length - ident.length) {
    const idx = hay.indexOf(ident, pos)
    if (idx < 0) return false
    const leftOk = idx === 0 || !/[A-Za-z0-9_]/.test(hay[idx - 1]!)
    const rightIdx = idx + ident.length
    const rightOk = rightIdx >= hay.length || !/[A-Za-z0-9_]/.test(hay[rightIdx]!)
    if (leftOk && rightOk) return true
    pos = idx + 1
  }
  return false
}

export const extractDepSyncSymbols = (
  oldStr: string,
  newStr: string,
  fileBody?: string | undefined,
  maxSyms = 8
): Array<string> => {
  const syms: Array<string> = []
  const seen = new Set<string>()
  const add = (tok: string) => {
    if (syms.length >= maxSyms) return
    if (tok.length < 4 || tok.length > 48 || /^[0-9]/.test(tok)) return
    if (DEP_STOPWORDS.has(tok) || seen.has(tok)) return
    seen.add(tok)
    syms.push(tok)
  }

  const scanDiff = (src: string, other: string) => {
    const re = /\b[A-Za-z_][A-Za-z0-9_]{3,47}\b/g
    let m: RegExpExecArray | null
    while ((m = re.exec(src)) !== null && syms.length < 4) {
      const tok = m[0]!
      const idx = m.index
      const before = src.slice(Math.max(0, idx - 12), idx)
      const isDecl = /(?:def|class|fn|function|interface|type)\s+$/.test(before)
      if (!hasWordBoundaryIdent(other, tok) || isDecl) {
        add(tok)
      }
    }
  }

  scanDiff(newStr, oldStr)
  scanDiff(oldStr, newStr)

  // Also harvest top-level declarations from the edited file so narrow field additions still
  // surface downstream consumers referencing the enclosing class/type/function (e.g. AggNode, Event).
  if (fileBody && syms.length < maxSyms) {
    const declRe = /^(?:export\s+)?(?:class|def|fn|function|interface|type)\s+([A-Za-z_][A-Za-z0-9_]{3,47})\b/gm
    let m: RegExpExecArray | null
    while ((m = declRe.exec(fileBody)) !== null && syms.length < maxSyms) {
      add(m[1]!)
    }
  }
  return syms
}

const walkSiblingSourceFiles = (
  rootDir: string,
  ext: string,
  maxFiles = 40
): Array<string> => {
  const results: Array<string> = []
  const stack: Array<{ readonly dir: string; readonly depth: number }> = [{ dir: rootDir, depth: 0 }]
  while (stack.length > 0 && results.length < maxFiles) {
    const cur = stack.pop()!
    if (cur.depth > 6) continue
    let entries: Array<fs.Dirent>
    try {
      entries = fs.readdirSync(cur.dir, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const ent of entries) {
      if (results.length >= maxFiles) break
      if (ent.isDirectory()) {
        if (ent.name.startsWith(".") || isIgnoredWorkspaceDir(ent.name)) continue
        stack.push({ dir: path.join(cur.dir, ent.name), depth: cur.depth + 1 })
      } else if (ent.isFile() && path.extname(ent.name).toLowerCase() === ext) {
        results.push(path.join(cur.dir, ent.name))
      }
    }
  }
  return results
}

/**
 * Finds untouched sibling source files referencing edited symbols (zero subprocesses, <= 40 files).
 * Ported from `fww_dep_sync_check` (`arXiv:2611.29242`).
 */
export const findDepSyncConsumerHint = (opts: {
  readonly cwd: string
  readonly rawPath: string
  readonly oldString: string
  readonly newString: string
  readonly editedAbsPaths: ReadonlySet<string>
}): string | null => {
  if (!opts.cwd || !opts.rawPath) return null
  const ext = path.extname(opts.rawPath).toLowerCase()
  if (!DEP_SOURCE_EXTS.has(ext) || isTestBasename(opts.rawPath)) return null

  const editFull = path.isAbsolute(opts.rawPath) ? path.resolve(opts.rawPath) : path.resolve(opts.cwd, opts.rawPath)
  let fileBody = ""
  try {
    const st = fs.statSync(editFull)
    if (st.isFile() && st.size <= 32_768) {
      fileBody = fs.readFileSync(editFull, "utf8")
    }
  } catch {
    // ignore read error
  }

  const syms = extractDepSyncSymbols(opts.oldString, opts.newString, fileBody, 8)
  if (syms.length === 0) return null

  const candidates = walkSiblingSourceFiles(opts.cwd, ext, 40)
  const hits: Array<string> = []
  for (const cand of candidates) {
    if (hits.length >= 5) break
    if (cand === editFull || opts.editedAbsPaths.has(cand) || isTestBasename(cand)) continue
    let body = ""
    try {
      const st = fs.statSync(cand)
      if (!st.isFile() || st.size === 0 || st.size > 32_768) continue
      body = fs.readFileSync(cand, "utf8")
    } catch {
      continue
    }
    const matched = syms.find((sy) => hasWordBoundaryIdent(body, sy))
    if (matched) {
      const rel = path.relative(opts.cwd, cand).replace(/\\/g, "/")
      hits.push(`${rel} (${matched})`)
    }
  }
  if (hits.length === 0) return null
  return `[Consumer Impact (DepSync): edited symbol(s) also referenced in untouched file(s): ${hits.join(", ")}. Inspect every consumer path (transformers, handlers, serializers, alternate callers) before finishing — do not rely on pre-edit assumptions.]`
}

