// Firm reason: 6 (Electron main-process worker_threads workspace tree walk and fuzzy file search offload #14948).
import type { Dirent } from "node:fs"
import fsPromises from "node:fs/promises"
import path from "node:path"
import { Worker } from "node:worker_threads"

export const DEFAULT_FILES_SEARCH_IGNORED_DIRS: ReadonlyArray<string> = [
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  ".next",
  ".turbo",
  ".cache",
  ".svelte-kit",
  ".parcel-cache",
  "coverage",
  "__pycache__"
]

const IGNORED_SET = new Set(DEFAULT_FILES_SEARCH_IGNORED_DIRS)

export interface FilesSearchWorkerRequest {
  readonly rootAbsPath: string
  readonly query: string
  readonly limit?: number | undefined
  readonly maxVisited?: number | undefined
  readonly maxDepth?: number | undefined
  readonly fuzzy?: boolean | undefined
  readonly useWorker?: boolean | undefined
}

export interface FilesSearchWorkerStats {
  readonly workerRunning: boolean
  readonly workerExecutions: number
  readonly fallbackExecutions: number
  readonly pendingRequests: number
}

export function computeFuzzySubsequenceScore(candidateLower: string, needleLower: string): number {
  if (needleLower.length === 0) return 1
  if (needleLower.length > candidateLower.length) return -1
  let nIdx = 0
  let score = 0
  let consecutive = 0
  const lastSlash = candidateLower.lastIndexOf("/")
  for (let cIdx = 0; cIdx < candidateLower.length && nIdx < needleLower.length; cIdx += 1) {
    if (candidateLower[cIdx] === needleLower[nIdx]) {
      nIdx += 1
      consecutive += 1
      score += 10 + consecutive * 4
      if (cIdx === 0 || cIdx === lastSlash + 1 || "/._-".includes(candidateLower[cIdx - 1]!)) {
        score += 12
      }
    } else {
      consecutive = 0
    }
  }
  if (nIdx < needleLower.length) return -1
  return score - Math.min(30, Math.floor(candidateLower.length / 4))
}

export async function runWorkspaceFileSearchInProcess(
  req: FilesSearchWorkerRequest
): Promise<ReadonlyArray<string>> {
  const limit = Math.max(1, Math.min(500, Math.trunc(req.limit ?? 60)))
  const maxVisited = Math.max(50, Math.trunc(req.maxVisited ?? 10_000))
  const maxDepth = Math.max(1, Math.trunc(req.maxDepth ?? 8))
  const needle = req.query.trim().toLowerCase()
  const substringMatches: Array<string> = []
  const fuzzyCandidates: Array<{ readonly rel: string; readonly score: number }> = []
  let visited = 0

  const walk = async (dir: string, relPrefix: string, depth: number): Promise<void> => {
    if (depth > maxDepth || visited >= maxVisited) return
    if (!req.fuzzy && substringMatches.length >= limit) return
    let dirents: Array<Dirent>
    try {
      dirents = await fsPromises.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of dirents) {
      if (visited >= maxVisited) break
      if (!req.fuzzy && substringMatches.length >= limit) break
      visited += 1
      if (entry.name === ".DS_Store") continue
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (IGNORED_SET.has(entry.name)) continue
        await walk(path.join(dir, entry.name), rel, depth + 1)
      } else if (!needle) {
        substringMatches.push(rel)
      } else {
        const relLower = rel.toLowerCase()
        if (relLower.includes(needle)) {
          substringMatches.push(rel)
        } else if (needle.length >= 2) {
          const score = computeFuzzySubsequenceScore(relLower, needle)
          if (score > 0) {
            fuzzyCandidates.push({ rel, score })
          }
        }
      }
    }
  }

  await walk(req.rootAbsPath, "", 0)
  if (substringMatches.length > 0 && !req.fuzzy) {
    return substringMatches.slice(0, limit)
  }
  fuzzyCandidates.sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel))
  if (substringMatches.length === 0) {
    return fuzzyCandidates.slice(0, limit).map((item) => item.rel)
  }
  const merged = [...substringMatches]
  for (const cand of fuzzyCandidates) {
    if (merged.length >= limit) break
    merged.push(cand.rel)
  }
  return merged.slice(0, limit)
}

const FILES_SEARCH_WORKER_EVAL_SOURCE = `"use strict";
const { parentPort } = require("node:worker_threads");
const fsp = require("node:fs/promises");
const path = require("node:path");

const IGNORED = new Set(${JSON.stringify(DEFAULT_FILES_SEARCH_IGNORED_DIRS)});

function fuzzyScore(candidateLower, needleLower) {
  if (needleLower.length === 0) return 1;
  if (needleLower.length > candidateLower.length) return -1;
  let nIdx = 0;
  let score = 0;
  let consecutive = 0;
  const lastSlash = candidateLower.lastIndexOf("/");
  for (let cIdx = 0; cIdx < candidateLower.length && nIdx < needleLower.length; cIdx += 1) {
    if (candidateLower[cIdx] === needleLower[nIdx]) {
      nIdx += 1;
      consecutive += 1;
      score += 10 + consecutive * 4;
      if (cIdx === 0 || cIdx === lastSlash + 1 || "/._-".includes(candidateLower[cIdx - 1])) {
        score += 12;
      }
    } else {
      consecutive = 0;
    }
  }
  if (nIdx < needleLower.length) return -1;
  return score - Math.min(30, Math.floor(candidateLower.length / 4));
}

async function runSearch(req) {
  const limit = Math.max(1, Math.min(500, Math.trunc(req.limit || 60)));
  const maxVisited = Math.max(50, Math.trunc(req.maxVisited || 10000));
  const maxDepth = Math.max(1, Math.trunc(req.maxDepth || 8));
  const needle = String(req.query || "").trim().toLowerCase();
  const substringMatches = [];
  const fuzzyCandidates = [];
  let visited = 0;

  async function walk(dir, relPrefix, depth) {
    if (depth > maxDepth || visited >= maxVisited) return;
    if (!req.fuzzy && substringMatches.length >= limit) return;
    let dirents;
    try {
      dirents = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (let i = 0; i < dirents.length; i += 1) {
      const entry = dirents[i];
      if (visited >= maxVisited) break;
      if (!req.fuzzy && substringMatches.length >= limit) break;
      visited += 1;
      if (entry.name === ".DS_Store") continue;
      const rel = relPrefix ? relPrefix + "/" + entry.name : entry.name;
      if (entry.isDirectory()) {
        if (IGNORED.has(entry.name)) continue;
        await walk(path.join(dir, entry.name), rel, depth + 1);
      } else if (!needle) {
        substringMatches.push(rel);
      } else {
        const relLower = rel.toLowerCase();
        if (relLower.includes(needle)) {
          substringMatches.push(rel);
        } else if (needle.length >= 2) {
          const s = fuzzyScore(relLower, needle);
          if (s > 0) fuzzyCandidates.push({ rel, score: s });
        }
      }
    }
  }

  await walk(req.rootAbsPath, "", 0);
  if (substringMatches.length > 0 && !req.fuzzy) {
    return substringMatches.slice(0, limit);
  }
  fuzzyCandidates.sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel));
  if (substringMatches.length === 0) {
    return fuzzyCandidates.slice(0, limit).map((x) => x.rel);
  }
  const merged = substringMatches.slice();
  for (let i = 0; i < fuzzyCandidates.length && merged.length < limit; i += 1) {
    merged.push(fuzzyCandidates[i].rel);
  }
  return merged.slice(0, limit);
}

if (parentPort) {
  parentPort.on("message", async (msg) => {
    if (!msg || typeof msg.id !== "number") return;
    try {
      const files = await runSearch(msg);
      parentPort.postMessage({ id: msg.id, ok: true, files });
    } catch (err) {
      parentPort.postMessage({
        id: msg.id,
        ok: false,
        error: err && err.message ? err.message : String(err)
      });
    }
  });
}
`

const DEFAULT_WORKER_IDLE_MS = 15_000
const WORKER_REQUEST_TIMEOUT_MS = 10_000

let sharedWorker: Worker | null = null
let sharedIdleTimer: ReturnType<typeof setTimeout> | null = null
let nextRequestId = 1
let workerExecutions = 0
let fallbackExecutions = 0
const pendingById = new Map<
  number,
  {
    readonly resolve: (files: ReadonlyArray<string>) => void
    readonly reject: (err: Error) => void
    readonly timer: ReturnType<typeof setTimeout>
  }
>()

function resetIdleShutdownTimer(idleMs = DEFAULT_WORKER_IDLE_MS): void {
  if (sharedIdleTimer) {
    clearTimeout(sharedIdleTimer)
    sharedIdleTimer = null
  }
  if (!sharedWorker || pendingById.size > 0) return
  sharedIdleTimer = setTimeout(() => {
    sharedIdleTimer = null
    if (pendingById.size === 0) {
      void disposeFilesSearchWorker()
    }
  }, idleMs)
  sharedIdleTimer.unref?.()
}

function failAllPendingWorkerRequests(err: Error): void {
  for (const [id, entry] of pendingById) {
    clearTimeout(entry.timer)
    pendingById.delete(id)
    entry.reject(err)
  }
}

function getOrSpawnSearchWorker(): Worker {
  if (sharedWorker) return sharedWorker
  const worker = new Worker(FILES_SEARCH_WORKER_EVAL_SOURCE, { eval: true })
  worker.unref()
  worker.on("message", (msg: unknown) => {
    if (!msg || typeof msg !== "object") return
    const rec = msg as Record<string, unknown>
    const id = typeof rec["id"] === "number" ? rec["id"] : -1
    const pending = pendingById.get(id)
    if (!pending) return
    clearTimeout(pending.timer)
    pendingById.delete(id)
    resetIdleShutdownTimer()
    if (rec["ok"] === true && Array.isArray(rec["files"])) {
      pending.resolve(rec["files"].filter((f): f is string => typeof f === "string"))
    } else {
      pending.reject(
        new Error(typeof rec["error"] === "string" ? rec["error"] : "Worker search failed")
      )
    }
  })
  worker.on("error", (err) => {
    if (sharedWorker === worker) sharedWorker = null
    failAllPendingWorkerRequests(err instanceof Error ? err : new Error(String(err)))
  })
  worker.on("exit", (code) => {
    if (sharedWorker === worker) sharedWorker = null
    if (pendingById.size > 0) {
      failAllPendingWorkerRequests(new Error(`Files search worker exited (${code})`))
    }
  })
  sharedWorker = worker
  return worker
}

export async function searchWorkspaceFilesOffMainThread(
  req: FilesSearchWorkerRequest
): Promise<ReadonlyArray<string>> {
  if (req.useWorker === false) {
    fallbackExecutions += 1
    return runWorkspaceFileSearchInProcess(req)
  }
  try {
    const worker = getOrSpawnSearchWorker()
    if (sharedIdleTimer) {
      clearTimeout(sharedIdleTimer)
      sharedIdleTimer = null
    }
    const id = nextRequestId++
    const files = await new Promise<ReadonlyArray<string>>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingById.delete(id)
        reject(new Error("Files search worker timed out"))
      }, WORKER_REQUEST_TIMEOUT_MS)
      timer.unref?.()
      pendingById.set(id, { resolve, reject, timer })
      worker.postMessage({
        id,
        rootAbsPath: req.rootAbsPath,
        query: req.query,
        limit: req.limit,
        maxVisited: req.maxVisited,
        maxDepth: req.maxDepth,
        fuzzy: req.fuzzy
      })
    })
    workerExecutions += 1
    return files
  } catch {
    fallbackExecutions += 1
    return runWorkspaceFileSearchInProcess(req)
  }
}

export function getFilesSearchWorkerStats(): FilesSearchWorkerStats {
  return {
    workerRunning: sharedWorker !== null,
    workerExecutions,
    fallbackExecutions,
    pendingRequests: pendingById.size
  }
}

export async function disposeFilesSearchWorker(): Promise<void> {
  if (sharedIdleTimer) {
    clearTimeout(sharedIdleTimer)
    sharedIdleTimer = null
  }
  const worker = sharedWorker
  sharedWorker = null
  failAllPendingWorkerRequests(new Error("Files search worker disposed"))
  if (worker) {
    await worker.terminate().catch(() => undefined)
  }
}
