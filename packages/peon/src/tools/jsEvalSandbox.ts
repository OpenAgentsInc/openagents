// Sandboxed `js_eval` Code-Mode Runner for Peon (M1).
// Browser path: executes user/agent JS inside an isolated opaque-origin `Blob` Web Worker
// with shadowed network globals (`fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `importScripts`
// disabled), read-only `repo.*` RPC bridge, and hard `2 s` `worker.terminate()` timeout.
// Node/Vitest path: executes inside Node's `node:vm` isolated context with `2 s` timeout.

import type { PeonRepoPackWorkspace } from "../repo/peonRepoWorkspace.ts"

export interface JsEvalResult {
  readonly ok: boolean
  readonly output: string
  readonly elapsedMs: number
}

function buildReadOnlyRepoApi(workspace: PeonRepoPackWorkspace) {
  return {
    info: () => workspace.currentSummary(),
    list: (path = ".") => workspace.listDirectory(path),
    glob: (pattern: string) => workspace.globPaths(pattern, 80),
    read: (path: string) => workspace.readFile(path),
    grep: (pattern: string, path?: string) => workspace.grep(pattern, path, 80),
    commits: (limit = 15) => workspace.recentCommits(limit),
    diff: (path?: string) => workspace.repoDiff(path)
  }
}

function prepareJsEvalBody(rawCode: string): string {
  const trimmed = rawCode.trim()
  if (!trimmed) return "return undefined;"
  if (trimmed.includes("return ")) return trimmed
  if (!trimmed.includes(";") && !trimmed.includes("\n")) return `return (${trimmed});`
  const lines = trimmed.split("\n")
  let lastIdx = lines.length - 1
  while (lastIdx >= 0 && !lines[lastIdx]!.trim()) lastIdx--
  if (lastIdx >= 0) {
    const last = lines[lastIdx]!.trim().replace(/;+$/, "")
    if (
      last &&
      !/^(?:const|let|var|if|for|while|switch|try|catch|finally|function|class|throw|\/\/|\/\*|\{|\})/.test(last) &&
      !last.startsWith("console.")
    ) {
      lines[lastIdx] = `return (${last});`
      return lines.join("\n")
    }
  }
  return trimmed
}

export async function runSandboxedJsEval(
  code: string,
  workspace: PeonRepoPackWorkspace,
  timeoutMs = 2000
): Promise<JsEvalResult> {
  const t0 = performance.now()
  if (!code.trim()) {
    return { ok: false, output: "Empty JS expression", elapsedMs: 0 }
  }

  // Browser Blob Web Worker path (strict isolation + hard worker.terminate())
  if (typeof Worker !== "undefined" && typeof Blob !== "undefined" && typeof URL !== "undefined") {
    return new Promise<JsEvalResult>((resolve) => {
      const repoSnapshot = {
        info: workspace.currentSummary(),
        paths: workspace.listAllPaths(),
        commits: workspace.recentCommits(30),
        diff: workspace.repoDiff()
      }
      // Provide synchronous read-only map of up to 4 MiB of active files for instant in-worker repo.* queries
      const fileCache: Record<string, string> = {}
      let cachedBytes = 0
      for (const p of repoSnapshot.paths) {
        if (cachedBytes > 4 * 1024 * 1024) break
        const txt = workspace.readFile(p)
        if (txt !== null && txt.length <= 128 * 1024) {
          fileCache[p] = txt
          cachedBytes += txt.length
        }
      }

      const workerSource = `
        "use strict";
        // Hard-disable outbound network APIs inside sandboxed js_eval worker.
        const blocked = () => { throw new Error("Network access is blocked inside Peon js_eval sandbox"); };
        self.fetch = blocked;
        self.XMLHttpRequest = blocked;
        self.WebSocket = blocked;
        self.EventSource = blocked;
        self.importScripts = blocked;

        self.onmessage = (ev) => {
          const { code, snapshot, files } = ev.data;
          const logs = [];
          const consoleProxy = {
            log: (...a) => logs.push(a.map((x) => typeof x === "string" ? x : JSON.stringify(x)).join(" ")),
            warn: (...a) => logs.push("[warn] " + a.map(String).join(" ")),
            error: (...a) => logs.push("[err] " + a.map(String).join(" "))
          };
          const repo = Object.freeze({
            info: () => snapshot.info,
            list: (dir = ".") => {
              const p = dir === "." ? "" : dir.replace(/^\\/+|\\/+$/g, "") + "/";
              return snapshot.paths.filter((k) => k.startsWith(p));
            },
            glob: (pat) => {
              const q = String(pat || "").toLowerCase();
              return snapshot.paths.filter((k) => k.toLowerCase().includes(q)).slice(0, 80);
            },
            read: (p) => Object.prototype.hasOwnProperty.call(files, p) ? files[p] : null,
            grep: (pat) => {
              const re = new RegExp(pat, "i");
              const hits = [];
              for (const [p, txt] of Object.entries(files)) {
                const lines = txt.split("\\n");
                for (let i = 0; i < lines.length; i++) {
                  if (re.test(lines[i])) {
                    hits.push({ path: p, line: i + 1, text: lines[i].slice(0, 200) });
                    if (hits.length >= 80) return hits;
                  }
                }
              }
              return hits;
            },
            commits: (n = 15) => snapshot.commits.slice(0, n),
            diff: () => snapshot.diff
          });
          try {
            const fn = new Function("repo", "console", '"use strict";\\n' + code);
            const val = fn(repo, consoleProxy);
            const rendered = val === undefined
              ? (logs.join("\\n") || "undefined")
              : (logs.length ? logs.join("\\n") + "\\n" : "") + (typeof val === "string" ? val : JSON.stringify(val, null, 2));
            self.postMessage({ ok: true, output: String(rendered).slice(0, 32768) });
          } catch (err) {
            self.postMessage({ ok: false, output: String(err && err.message ? err.message : err) });
          }
        };
      `
      const blobUrl = URL.createObjectURL(new Blob([workerSource], { type: "application/javascript" }))
      const worker = new Worker(blobUrl)
      let settled = false
      const cleanup = () => {
        worker.terminate()
        URL.revokeObjectURL(blobUrl)
      }
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        cleanup()
        resolve({
          ok: false,
          output: `js_eval timed out after ${timeoutMs} ms (worker terminated)`,
          elapsedMs: performance.now() - t0
        })
      }, timeoutMs)

      worker.onmessage = (e) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        cleanup()
        const data = e.data as { ok: boolean; output: string }
        resolve({ ok: data.ok, output: data.output, elapsedMs: performance.now() - t0 })
      }
      worker.onerror = (err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        cleanup()
        resolve({
          ok: false,
          output: err.message || "Worker execution error",
          elapsedMs: performance.now() - t0
        })
      }
      worker.postMessage({ code: prepareJsEvalBody(code), snapshot: repoSnapshot, files: fileCache })
    })
  }

  // Node/Vitest fallback using node:vm with strict timeout and zero network/process globals
  try {
    const vm = await import("node:vm")
    const logs: string[] = []
    const sandbox = vm.createContext({
      repo: Object.freeze(buildReadOnlyRepoApi(workspace)),
      console: {
        log: (...a: unknown[]) =>
          logs.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "))
      },
      Math,
      JSON,
      Date,
      Array,
      Object,
      String,
      Number,
      Boolean,
      Map,
      Set,
      RegExp
    })
    const wrapped = `(() => { "use strict";\n${prepareJsEvalBody(code)}\n})()`
    const val: unknown = vm.runInContext(wrapped, sandbox, { timeout: timeoutMs })
    const out =
      val === undefined
        ? logs.join("\n") || "undefined"
        : `${logs.length ? `${logs.join("\n")}\n` : ""}${typeof val === "string" ? val : JSON.stringify(val, null, 2)}`
    return { ok: true, output: out.slice(0, 32_768), elapsedMs: performance.now() - t0 }
  } catch (err) {
    return {
      ok: false,
      output: err instanceof Error ? err.message : String(err),
      elapsedMs: performance.now() - t0
    }
  }
}
