import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import fs from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"
import { fileURLToPath } from "node:url"
import type { Plugin } from "vite"
import type { TuiCapturedFrame } from "@openagentsinc/ui"
import type {
  TuiRpcRequest,
  TuiRpcSceneResponse,
  TuiRpcSnapshotsResponse
} from "./types.ts"

const VIRTUAL_ID = "virtual:oa-tui-snapshots"
const RESOLVED_VIRTUAL_ID = "\0virtual:oa-tui-snapshots"
const RPC_PREFIX = "__OA_TUI_RPC__:"

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, "../../../..")
const psionicCodeDir = path.resolve(repoRoot, "apps/psionic-code")
const workerScriptPath = path.resolve(here, "worker.ts")

const resolveBunBinary = (): string => {
  const candidates = [
    process.env["BUN_BIN"],
    path.join(os.homedir(), ".bun/bin/bun"),
    "/opt/homebrew/bin/bun",
    "/usr/local/bin/bun"
  ]
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate
    }
  }
  return "bun"
}

class OpenTuiWorkerClient {
  private proc: ChildProcessWithoutNullStreams | null = null
  private nextId = 1
  private readonly pending = new Map<
    number,
    {
      readonly resolve: (value: unknown) => void
      readonly reject: (err: Error) => void
    }
  >()

  private ensureStarted(): ChildProcessWithoutNullStreams {
    if (this.proc !== null && !this.proc.killed && this.proc.exitCode === null) {
      return this.proc
    }

    const bunBin = resolveBunBinary()
    const child = spawn(bunBin, [workerScriptPath], {
      cwd: psionicCodeDir,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        NO_COLOR: "0"
      }
    })

    const rl = readline.createInterface({
      input: child.stdout,
      crlfDelay: Infinity
    })

    rl.on("line", (line) => {
      if (!line.startsWith(RPC_PREFIX)) return
      const payload = line.slice(RPC_PREFIX.length)
      try {
        const msg = JSON.parse(payload) as { readonly id: number; readonly result: unknown }
        const waiter = this.pending.get(msg.id)
        if (waiter !== undefined) {
          this.pending.delete(msg.id)
          waiter.resolve(msg.result)
        }
      } catch {
        // ignore malformed stdout line
      }
    })

    child.on("exit", (code) => {
      if (this.proc === child) {
        this.proc = null
      }
      const err = new Error(`OpenTUI Bun worker exited unexpectedly (code ${String(code)})`)
      for (const [, waiter] of this.pending) {
        waiter.reject(err)
      }
      this.pending.clear()
    })

    this.proc = child
    return child
  }

  request<TResponse>(req: TuiRpcRequest): Promise<TResponse> {
    const child = this.ensureStarted()
    const id = this.nextId++
    return new Promise<TResponse>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (val) => resolve(val as TResponse),
        reject
      })
      child.stdin.write(`${JSON.stringify({ id, req })}\n`, (err) => {
        if (err) {
          this.pending.delete(id)
          reject(err)
        }
      })
    })
  }

  dispose(): void {
    if (this.proc !== null) {
      try {
        this.proc.kill("SIGTERM")
      } catch {
        // ignore
      }
      this.proc = null
    }
    this.pending.clear()
  }
}

const readJsonBody = (req: IncomingMessage): Promise<Record<string, unknown>> =>
  new Promise((resolve, reject) => {
    const chunks: Array<Buffer> = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8")
        resolve(raw.length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {})
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
    req.on("error", reject)
  })

export const openTuiStorybookPlugin = (): Plugin => {
  const client = new OpenTuiWorkerClient()
  let cachedSnapshots: Record<string, TuiCapturedFrame> | null = null
  let isBuild = false

  return {
    name: "oa-storybook-opentui-bridge",
    configResolved(resolved) {
      isBuild = resolved.command === "build"
    },
    resolveId(id) {
      if (id === VIRTUAL_ID) return RESOLVED_VIRTUAL_ID
      return undefined
    },
    async load(id) {
      if (id !== RESOLVED_VIRTUAL_ID) return undefined
      if (cachedSnapshots === null) {
        const res = await client.request<TuiRpcSnapshotsResponse>({ op: "snapshots" })
        if (!res.ok) {
          throw new Error(`Failed to pre-render Psionic TUI snapshots: ${res.error}`)
        }
        cachedSnapshots = res.snapshots
      }
      return `export const tuiSnapshots = ${JSON.stringify(cachedSnapshots)};\n`
    },
    configureServer(server) {
      server.watcher.on("change", (changedPath) => {
        if (changedPath.includes("/src/tui/") || changedPath.includes("/psionic-code/src/tui/")) {
          cachedSnapshots = null
          client.dispose()
        }
      })

      server.httpServer?.once("close", () => {
        client.dispose()
      })

      server.middlewares.use("/__oa_tui/rpc", async (req: IncomingMessage, res: ServerResponse) => {
        try {
          let body: TuiRpcRequest | null = null
          if (req.method === "GET") {
            const rawUrl = req.url ?? ""
            const qIdx = rawUrl.indexOf("?")
            const params = new URLSearchParams(qIdx >= 0 ? rawUrl.slice(qIdx + 1) : "")
            const encoded = params.get("q")
            if (encoded) {
              body = JSON.parse(encoded) as TuiRpcRequest
            }
          } else if (req.method === "POST") {
            body = (await readJsonBody(req)) as unknown as TuiRpcRequest
          } else {
            res.statusCode = 405
            res.setHeader("content-type", "application/json")
            res.end(JSON.stringify({ ok: false, error: "Method not allowed" }))
            return
          }
          if (body === null) {
            res.statusCode = 400
            res.setHeader("content-type", "application/json")
            res.end(JSON.stringify({ ok: false, error: "Missing RPC payload" }))
            return
          }
          const result = await client.request<TuiRpcSceneResponse>(body)
          res.statusCode = 200
          res.setHeader("content-type", "application/json")
          res.setHeader("cache-control", "no-store")
          res.end(JSON.stringify(result))
        } catch (err) {
          res.statusCode = 500
          res.setHeader("content-type", "application/json")
          res.end(
            JSON.stringify({
              ok: false,
              error: err instanceof Error ? err.message : String(err)
            })
          )
        }
      })
    },
    closeBundle() {
      if (isBuild) {
        client.dispose()
      }
    }
  }
}
