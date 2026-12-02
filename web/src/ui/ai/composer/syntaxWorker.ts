import {
  tokenizeBashCommand,
  tokenizeCodeBlock,
  type SyntaxRangeToken
} from "./syntaxTokenizer.ts"

/**
 * Async syntax highlighting worker client for OAComposer ProseMirror decorations:
 * - Runs code-block tokenization and large (`>= 2,000` char) `!` bash highlighting
 *   off the main thread inside a module Web Worker when supported.
 * - Falls back cleanly via microtask scheduling in non-Worker environments (SSR / HappyDOM)
 *   while preserving the exact generation-counter (`gen`) async contract so stale results
 *   are discarded if the document has already advanced.
 */

export interface SyntaxWorkerBlockRequest {
  readonly pos: number
  readonly text: string
  readonly language?: string | undefined
}

export interface SyntaxWorkerRequest {
  readonly gen: number
  readonly mode: "codeblocks" | "bash"
  readonly blocks?: ReadonlyArray<SyntaxWorkerBlockRequest> | undefined
  readonly bashText?: string | undefined
  readonly bashBasePos?: number | undefined
}

export interface SyntaxWorkerBlockResult {
  readonly pos: number
  readonly tokens: ReadonlyArray<SyntaxRangeToken>
}

export interface SyntaxWorkerResponse {
  readonly gen: number
  readonly mode: "codeblocks" | "bash"
  readonly blocks?: ReadonlyArray<SyntaxWorkerBlockResult> | undefined
  readonly bashTokens?: ReadonlyArray<SyntaxRangeToken> | undefined
  readonly bashBasePos?: number | undefined
}

export const computeSyntaxResponse = (req: SyntaxWorkerRequest): SyntaxWorkerResponse => {
  if (req.mode === "bash") {
    return {
      gen: req.gen,
      mode: "bash",
      bashTokens: tokenizeBashCommand(req.bashText ?? ""),
      bashBasePos: req.bashBasePos ?? 1
    }
  }
  const blocks: Array<SyntaxWorkerBlockResult> = (req.blocks ?? []).map((block) => ({
    pos: block.pos,
    tokens: tokenizeCodeBlock(block.text, block.language)
  }))
  return {
    gen: req.gen,
    mode: "codeblocks",
    blocks
  }
}

export interface ComposerSyntaxWorkerClient {
  readonly schedule: (req: SyntaxWorkerRequest) => void
  readonly dispose: () => void
}

/**
 * Self-contained inline Blob Web Worker source for zero-extra-asset-path compatibility
 * across Vite Web, Electron Desktop, and WKWebView bundles (no `file://` worker URL issues).
 * Uses a faithful mirror of `computeSyntaxResponse` inside the worker thread and falls back
 * to `queueMicrotask` whenever `Worker` or `Blob` is unavailable.
 */
const WORKER_SCRIPT = `
const BASH_BUILTINS = new Set([
  "cd","echo","export","local","readonly","set","unset","if","then","else","elif","fi",
  "for","in","do","done","while","until","case","esac","function","return","exit","source",
  "exec","eval","true","false"
]);
const CODE_KW = new Set([
  "const","let","var","function","return","if","else","for","while","do","switch","case",
  "break","continue","import","export","from","default","async","await","try","catch",
  "finally","throw","new","class","extends","implements","interface","type","enum","readonly",
  "public","private","protected","static","yield","true","false","null","undefined","def",
  "fn","pub","struct","impl","match","trait","use","mod","mut","ref","enum","package","func"
]);
function tokenizeCode(text) {
  const out = [];
  let offset = 0;
  for (const line of text.split("\\n")) {
    let i = 0;
    const len = line.length;
    if (len <= 1000) {
      while (i < len) {
        const ch = line[i];
        const next = i + 1 < len ? line[i + 1] : "";
        if ((ch === "/" && next === "/") || (ch === "#" && (i === 0 || /\\s/.test(line[i - 1])))) {
          out.push({ from: offset + i, to: offset + len, kind: "comment" });
          break;
        }
        if (ch === '"' || ch === "'" || ch === "\`") {
          let j = i + 1;
          while (j < len) {
            if (line[j] === "\\\\" && j + 1 < len) { j += 2; continue; }
            if (line[j] === ch) { j += 1; break; }
            j += 1;
          }
          out.push({ from: offset + i, to: offset + j, kind: "string" });
          i = j; continue;
        }
        if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]))) {
          let j = i;
          while (j < len && /[0-9a-fA-FxXoObB._n]/.test(line[j])) j += 1;
          out.push({ from: offset + i, to: offset + j, kind: "number" });
          i = j; continue;
        }
        if (/[A-Za-z_$]/.test(ch)) {
          let j = i + 1;
          while (j < len && /[A-Za-z0-9_$]/.test(line[j])) j += 1;
          const w = line.slice(i, j);
          if (CODE_KW.has(w)) out.push({ from: offset + i, to: offset + j, kind: "keyword" });
          else if (/^[A-Z][A-Za-z0-9_]+$/.test(w)) out.push({ from: offset + i, to: offset + j, kind: "type" });
          else if (j < len && line[j] === "(") out.push({ from: offset + i, to: offset + j, kind: "fn" });
          i = j; continue;
        }
        i += 1;
      }
    }
    offset += len + 1;
  }
  return out;
}
function tokenizeBash(text) {
  const out = [];
  let i = 0; const len = text.length; let expectCmd = false;
  while (i < len && (text[i] === " " || text[i] === "\\t")) i += 1;
  if (i < len && text[i] === "!") { out.push({ from: i, to: i + 1, kind: "bash-prefix" }); i += 1; expectCmd = true; }
  while (i < len) {
    const ch = text[i]; const next = i + 1 < len ? text[i + 1] : "";
    if (ch === " " || ch === "\\t") { i += 1; continue; }
    if (ch === "\\n" || ch === "\\r") { expectCmd = true; i += 1; continue; }
    if (ch === "#" && (i === 0 || /[\\s;&|]/.test(text[i - 1]))) {
      let end = i; while (end < len && text[end] !== "\\n") end += 1;
      out.push({ from: i, to: end, kind: "comment" }); i = end; continue;
    }
    if (ch === "'" || ch === '"' || ch === "\`") {
      let j = i + 1;
      while (j < len) {
        if (ch !== "'" && text[j] === "\\\\" && j + 1 < len) { j += 2; continue; }
        if (text[j] === ch) { j += 1; break; }
        j += 1;
      }
      out.push({ from: i, to: j, kind: "string" }); expectCmd = false; i = j; continue;
    }
    if ((ch === "&" && next === "&") || (ch === "|" && next === "|") || (ch === ">" && next === ">") || (ch === "<" && next === "<")) {
      out.push({ from: i, to: i + 2, kind: "bash-op" }); expectCmd = ch === "&" || ch === "|"; i += 2; continue;
    }
    if (ch === "|" || ch === ";" || ch === ">" || ch === "<" || ch === "&") {
      out.push({ from: i, to: i + 1, kind: "bash-op" }); expectCmd = ch === "|" || ch === ";" || ch === "&"; i += 1; continue;
    }
    if (ch === "$") {
      let j = i + 1;
      if (j < len && text[j] === "{") { j += 1; while (j < len && text[j] !== "}" && text[j] !== "\\n") j += 1; if (j < len && text[j] === "}") j += 1; }
      else { while (j < len && /[A-Za-z0-9_?*@#$-]/.test(text[j])) j += 1; }
      if (j > i + 1) { out.push({ from: i, to: j, kind: "bash-var" }); expectCmd = false; i = j; continue; }
    }
    if (ch === "-" && !expectCmd && i + 1 < len && /[A-Za-z0-9-]/.test(next)) {
      let j = i + 1; while (j < len && /[A-Za-z0-9_.-]/.test(text[j])) j += 1;
      out.push({ from: i, to: j, kind: "bash-flag" }); i = j; continue;
    }
    let j = i; while (j < len && !/[\\s;|&<>'"\`#]/.test(text[j])) j += 1;
    if (j > i) {
      const w = text.slice(i, j);
      if (expectCmd) {
        const eq = w.indexOf("=");
        if (eq > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(w.slice(0, eq))) out.push({ from: i, to: i + eq, kind: "bash-var" });
        else { out.push({ from: i, to: j, kind: BASH_BUILTINS.has(w) ? "keyword" : "bash-cmd" }); expectCmd = false; }
      } else if (BASH_BUILTINS.has(w)) out.push({ from: i, to: j, kind: "keyword" });
      i = j;
    } else i += 1;
  }
  return out;
}
self.onmessage = (ev) => {
  const req = ev.data;
  if (req.mode === "bash") {
    self.postMessage({ gen: req.gen, mode: "bash", bashTokens: tokenizeBash(req.bashText || ""), bashBasePos: req.bashBasePos || 1 });
    return;
  }
  const blocks = (req.blocks || []).map((b) => ({ pos: b.pos, tokens: tokenizeCode(b.text || "") }));
  self.postMessage({ gen: req.gen, mode: "codeblocks", blocks });
};
`

export const createComposerSyntaxWorker = (
  onResult: (res: SyntaxWorkerResponse) => void
): ComposerSyntaxWorkerClient => {
  let disposed = false
  let worker: Worker | null = null
  let blobUrl: string | null = null

  if (
    typeof Worker === "function" &&
    typeof Blob === "function" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function"
  ) {
    try {
      const blob = new Blob([WORKER_SCRIPT], { type: "text/javascript" })
      blobUrl = URL.createObjectURL(blob)
      worker = new Worker(blobUrl)
      worker.onmessage = (ev: MessageEvent<SyntaxWorkerResponse>) => {
        if (!disposed && ev.data) {
          onResult(ev.data)
        }
      }
      worker.onerror = () => {
        // Fall back silently to microtask tokenization if CSP blocks blob workers
        worker?.terminate()
        worker = null
      }
    } catch {
      worker = null
    }
  }

  return {
    schedule: (req) => {
      if (disposed) return
      if (worker) {
        try {
          worker.postMessage(req)
          return
        } catch {
          worker = null
        }
      }
      queueMicrotask(() => {
        if (!disposed) {
          onResult(computeSyntaxResponse(req))
        }
      })
    },
    dispose: () => {
      disposed = true
      if (worker) {
        worker.terminate()
        worker = null
      }
      if (blobUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(blobUrl)
        blobUrl = null
      }
    }
  }
}
