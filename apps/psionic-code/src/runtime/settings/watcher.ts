/**
 * Debounced directory-level `fs.watch` settings cascade reloader with SHA-256 self-write
 * echo suppression so atomic `renameSync` updates never trigger redundant self-reload loops.
 */
import fs from "node:fs"
import path from "node:path"
import {
  computeFileHashIfExists,
  isSelfWriteEcho,
  recordSelfWriteHash,
  setRecordedSelfWriteHashEntry
} from "./fileStore.ts"
import { resolveSettingsLayerPaths } from "./migrationsAndMerge.ts"
import {
  ALL_SETTING_SOURCES,
  type LoadSettingsCascadeOptions,
  type SettingSourceName,
  type SettingsCascadeResult,
  type SettingsCascadeWatcherHandle,
  type WatchSettingsCascadeOptions
} from "./types.ts"

export function createSettingsCascadeWatcher(
  options: WatchSettingsCascadeOptions,
  loadCascade: (options: LoadSettingsCascadeOptions) => SettingsCascadeResult
): SettingsCascadeWatcherHandle {
  const debounceMs = Math.max(10, options.debounceMs ?? 60)
  const layerPaths = resolveSettingsLayerPaths({
    cwd: options.cwd,
    homeDir: options.homeDir,
    env: options.env,
    configDir: options.configDir,
    managedSettingsPath: options.managedSettingsPath,
    platform: options.platform
  })
  const explicitSources = options.settingSources
  const activeSources: ReadonlyArray<SettingSourceName> =
    explicitSources !== undefined
      ? ALL_SETTING_SOURCES.filter((s) => explicitSources.includes(s))
      : options.bare
        ? []
        : [...ALL_SETTING_SOURCES]
  const watchedFiles = [
    ...(activeSources.includes("user") ? layerPaths.user : []),
    ...(activeSources.includes("project") ? layerPaths.project : []),
    ...(activeSources.includes("local") ? layerPaths.local : []),
    ...layerPaths.managed
  ].map((p) => path.resolve(p))

  const watchedByDir = new Map<string, Set<string>>()
  const lastHashByFile = new Map<string, string | undefined>()

  for (const filePath of watchedFiles) {
    lastHashByFile.set(filePath, computeFileHashIfExists(filePath))
    const dir = path.dirname(filePath)
    let names = watchedByDir.get(dir)
    if (!names) {
      names = new Set<string>()
      watchedByDir.set(dir, names)
    }
    names.add(path.basename(filePath))
  }

  let disposed = false
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  const pendingChanged = new Set<string>()
  const watchers: Array<fs.FSWatcher> = []

  const flushChanges = (): void => {
    debounceTimer = undefined
    if (disposed || pendingChanged.size === 0) return
    const candidates = [...pendingChanged]
    pendingChanged.clear()

    const actuallyChanged: Array<string> = []
    for (const filePath of candidates) {
      const nextHash = computeFileHashIfExists(filePath)
      const prevHash = lastHashByFile.get(filePath)
      if (nextHash === prevHash) continue
      lastHashByFile.set(filePath, nextHash)
      if (nextHash !== undefined && isSelfWriteEcho(filePath, nextHash)) {
        continue
      }
      actuallyChanged.push(filePath)
    }

    if (actuallyChanged.length === 0) return
    const merged = loadCascade(options)
    try {
      options.onConfigChange(actuallyChanged, merged)
    } catch {
      // Isolate callback errors so watcher remains healthy
    }
  }

  const scheduleCheck = (filePath: string): void => {
    if (disposed) return
    pendingChanged.add(filePath)
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer)
    }
    debounceTimer = setTimeout(flushChanges, debounceMs)
    debounceTimer.unref?.()
  }

  for (const [dir, basenames] of watchedByDir) {
    if (!fs.existsSync(dir)) continue
    try {
      const watcher = fs.watch(dir, { persistent: false }, (_eventType, filename) => {
        if (disposed) return
        if (typeof filename === "string" && filename.length > 0) {
          if (!basenames.has(filename)) return
          scheduleCheck(path.join(dir, filename))
        } else {
          for (const base of basenames) {
            scheduleCheck(path.join(dir, base))
          }
        }
      })
      watcher.on("error", () => {
        // Ignore directory removal / watch permission errors
      })
      watchers.push(watcher)
    } catch {
      // Skip unwatcheable directories
    }
  }

  return {
    watchedFiles,
    recordSelfWrite(filePath: string, content?: string): void {
      const normalized = path.resolve(filePath)
      const hash =
        content !== undefined
          ? recordSelfWriteHash(normalized, content)
          : computeFileHashIfExists(normalized)
      if (hash !== undefined) {
        setRecordedSelfWriteHashEntry(normalized, hash)
        lastHashByFile.set(normalized, hash)
      }
    },
    dispose(): void {
      disposed = true
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer)
        debounceTimer = undefined
      }
      pendingChanged.clear()
      for (const w of watchers) {
        try {
          w.close()
        } catch {
          // Ignore close errors
        }
      }
      watchers.length = 0
    }
  }
}
