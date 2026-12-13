// Firm reason: 6 (Extracted LocalModelController IPC handlers for BEP 52 Swarm Client actions, PirateFace search, custom transfers, and model publishing #14371).
import fs from "node:fs"
import path from "node:path"
import {
  answerSwarmXpChallengeFromFile,
  createNewSeederIdentity,
  createSignedSeederLinkEvent,
  deriveSeederIdentitySummary,
  fetchPirateFaceSwarmPyramid,
  indexLocalFileBep52Merkle,
  type LocalFileMerkleIndex,
  type PirateFacePyramidSimpleView
} from "@openagentsinc/agent"
import type { LocalModelSnapshot } from "@openagentsinc/shared/electron-bridge.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  validateLocalModelSwarmConfigParams,
  validateSwarmAddTransferParams,
  validateSwarmRepoInfoParams,
  validateSwarmSearchParams,
  validateSwarmSubmitParams,
  validateSwarmTorrentActionParams
} from "../../shared/ipc.ts"
import type { DesktopPrefs } from "../storage.ts"
import { syncEarnTomlPatch } from "./earnConfig.ts"
import {
  SwarmTransferSupervisor,
  discoverSeedableModelPaths,
  runSwarmInspectTorrentCli,
  runSwarmRepoInfoCli,
  runSwarmSearchCli,
  runSwarmSubmitCli,
  type PsionicLocalModelManager,
  type PsionicSecretStorage,
  type SwarmSeedManager
} from "./index.ts"

export interface SwarmControllerBridgeDeps {
  readonly psionic: PsionicLocalModelManager
  readonly swarmSeedManager?: SwarmSeedManager | undefined
  readonly swarmBinaryPath?: string | null | undefined
  readonly swarmEnv?: NodeJS.ProcessEnv | undefined
  readonly piratefaceSecretStorage?: PsionicSecretStorage | undefined
  readonly swarmXpSecretStorage?: PsionicSecretStorage | undefined
  readonly getPrefs: () => DesktopPrefs
  readonly savePrefs: (patch: Partial<DesktopPrefs>) => DesktopPrefs
  readonly broadcastPrefs?: ((prefs: DesktopPrefs) => void) | undefined
  readonly broadcastNow: () => void
  readonly buildSnapshot: () => LocalModelSnapshot
  readonly syncSwarmSeeds: () => void
  readonly pickTorrentFile?: (() => Promise<string | null>) | undefined
  readonly pickPublishFiles?: (() => Promise<ReadonlyArray<string>>) | undefined
  readonly fetchPiratefacePyramid?: (() => Promise<PirateFacePyramidSimpleView>) | undefined
  readonly revealFile: (filePath: string) => boolean
}

export function collectAllSeedablePathsForManager(psionic: PsionicLocalModelManager): string[] {
  const allCatalogCandidatePaths = new Set<string>()
  for (const v of psionic.getCatalog()) {
    for (const p of psionic.store.allWeightsPaths(v)) {
      allCatalogCandidatePaths.add(p)
    }
  }
  for (const c of psionic.store.companions) {
    allCatalogCandidatePaths.add(psionic.store.companionPath(c))
  }
  return discoverSeedableModelPaths({
    modelsRootDir: psionic.store.rootDir,
    verifiedCatalogPaths: psionic.store.listVerifiedFilePaths(),
    allCatalogCandidatePaths
  })
}

export function createSwarmControllerBridge(deps: SwarmControllerBridgeDeps) {
  const { psionic, swarmSeedManager } = deps
  const effectiveBinaryPath =
    deps.swarmBinaryPath ?? swarmSeedManager?.getBinaryPath() ?? null
  const effectiveEnv = deps.swarmEnv ?? swarmSeedManager?.getEnv()

  const maxDownloadBpsFromPrefs = (): number => {
    const mbps = deps.getPrefs().localModelMaxDownloadMbps ?? 0
    if (!Number.isFinite(mbps) || mbps <= 0) return -1
    return Math.round(mbps * 1024 * 1024)
  }

  let cachedPfKey: string | null = null
  void deps.piratefaceSecretStorage
    ?.load()
    .then((k) => {
      cachedPfKey = k
    })
    .catch((err) => {
      recordNonFatalError("desktop/swarm-controller", err, "pirateface-key-preload")
    })

  const transferSupervisor = new SwarmTransferSupervisor({
    binaryPath: effectiveBinaryPath,
    getModelsRootDir: () => psionic.store.rootDir,
    getMaxDownloadBps: maxDownloadBpsFromPrefs,
    getHfFirst: () => deps.getPrefs().localModelHfFirst === true,
    getHfToken: () => psionic.store.resolveHFToken(),
    getPiratefaceKey: () => cachedPfKey,
    env: effectiveEnv,
    onChange: () => {
      swarmSeedManager?.notifyExternalTransferChange()
      deps.broadcastNow()
    },
    onCompletedFile: (finalPath) => {
      swarmSeedManager?.addSeedPath(finalPath)
      deps.syncSwarmSeeds()
      deps.broadcastNow()
    }
  })

  swarmSeedManager?.setExtraTransfersProvider(() => transferSupervisor.getActiveSnapshots())

  const refreshCachedPiratefaceKey = async (): Promise<string | null> => {
    cachedPfKey =
      (await deps.piratefaceSecretStorage?.load().catch((err) => {
        recordNonFatalError("desktop/swarm-controller", err, "pirateface-key-load")
        return null
      })) ?? null
    return cachedPfKey
  }

  let cachedSeederPrivKey: string | null = null
  const merkleIndexCache = new Map<string, LocalFileMerkleIndex>()

  const loadOrCreateSeederPrivateKey = async (): Promise<string> => {
    if (cachedSeederPrivKey && /^[0-9a-f]{64}$/.test(cachedSeederPrivKey)) {
      return cachedSeederPrivKey
    }
    const stored = await deps.swarmXpSecretStorage?.load().catch((err) => {
      recordNonFatalError("desktop/swarm-controller", err, "swarm-xp-key-load")
      return null
    })
    if (stored && /^[0-9a-f]{64}$/.test(stored.trim())) {
      cachedSeederPrivKey = stored.trim()
      return cachedSeederPrivKey
    }
    const created = createNewSeederIdentity()
    cachedSeederPrivKey = created.privateKeyHex
    if (deps.swarmXpSecretStorage) {
      await deps.swarmXpSecretStorage.save(created.privateKeyHex).catch((err) => {
        recordNonFatalError("desktop/swarm-controller", err, "swarm-xp-key-save")
      })
    }
    return cachedSeederPrivKey
  }

  const handleInvoke = async (
    method: string,
    params: Record<string, unknown>
  ): Promise<Record<string, unknown> | null> => {
    if (method === "localModelSetSwarmConfig") {
      const parsed = validateLocalModelSwarmConfigParams(params)
      if (!parsed.ok) {
        return { ok: false, error: parsed.error, snapshot: deps.buildSnapshot() }
      }
      const patch: Partial<DesktopPrefs> = {
        ...(parsed.value.seedEnabled !== undefined
          ? { localModelSeedSwarm: parsed.value.seedEnabled }
          : {}),
        ...(parsed.value.maxUploadMbps !== undefined
          ? { localModelMaxUploadMbps: parsed.value.maxUploadMbps }
          : {}),
        ...(parsed.value.maxDownloadMbps !== undefined
          ? { localModelMaxDownloadMbps: parsed.value.maxDownloadMbps }
          : {}),
        ...(parsed.value.hfFirst !== undefined ? { localModelHfFirst: parsed.value.hfFirst } : {})
      }
      const nextPrefs = deps.savePrefs(patch)
      try {
        if (parsed.value.seedEnabled !== undefined || parsed.value.maxUploadMbps !== undefined) {
          syncEarnTomlPatch({
            ...(parsed.value.seedEnabled !== undefined
              ? { classes: { pirate: parsed.value.seedEnabled } }
              : {}),
            ...(parsed.value.maxUploadMbps !== undefined && parsed.value.maxUploadMbps >= 1
              ? { upload_mbps: parsed.value.maxUploadMbps }
              : {})
          })
        }
      } catch (err) {
        recordNonFatalError("swarmControllerHandlers", err, "sync-earn-toml")
      }
      deps.broadcastPrefs?.(nextPrefs)
      deps.syncSwarmSeeds()
      transferSupervisor.setMaxDownloadBps(maxDownloadBpsFromPrefs())
      swarmSeedManager?.refreshConfig()
      const snapshot = deps.buildSnapshot()
      deps.broadcastNow()
      return { ok: true, snapshot, prefs: nextPrefs }
    }

    if (method === "localModelSwarmAction") {
      const parsed = validateSwarmTorrentActionParams(params)
      if (!parsed.ok) {
        return { ok: false, error: parsed.error, snapshot: deps.buildSnapshot() }
      }
      const { action, torrentId, filePath } = parsed.value
      const target = torrentId ?? filePath ?? ""

      switch (action) {
        case "pauseAll":
          swarmSeedManager?.pauseAll()
          transferSupervisor.pauseAll()
          if (psionic.store.isBusy()) {
            psionic.pauseDownload()
          }
          break

        case "resumeAll":
          swarmSeedManager?.resumeAll()
          transferSupervisor.resumeAll()
          break

        case "reannounceAll":
          swarmSeedManager?.reannounceAll()
          transferSupervisor.reannounce()
          break

        case "pause": {
          const hitDl = transferSupervisor.pause(target)
          const hitSeed = !hitDl && Boolean(swarmSeedManager?.pauseTorrent(target))
          if (!hitDl && !hitSeed) {
            return {
              ok: false,
              error: `Torrent not found: ${target}`,
              snapshot: deps.buildSnapshot()
            }
          }
          break
        }

        case "resume": {
          const hitDl = transferSupervisor.resume(target)
          const hitSeed = !hitDl && Boolean(swarmSeedManager?.resumeTorrent(target))
          if (!hitDl && !hitSeed && filePath && fs.existsSync(filePath)) {
            swarmSeedManager?.addSeedPath(filePath)
          } else if (!hitDl && !hitSeed) {
            return {
              ok: false,
              error: `Torrent not found: ${target}`,
              snapshot: deps.buildSnapshot()
            }
          }
          break
        }

        case "verify": {
          const ok = Boolean(swarmSeedManager?.verifyTorrent(target))
          if (!ok) {
            return {
              ok: false,
              error: "Cannot verify BEP 52 Merkle roots on an unseeded transfer.",
              snapshot: deps.buildSnapshot()
            }
          }
          break
        }

        case "reannounce": {
          const hitDl = transferSupervisor.reannounce(target)
          const hitSeed = Boolean(swarmSeedManager?.reannounceTorrent(target))
          if (!hitDl && !hitSeed) {
            return {
              ok: false,
              error: `Torrent not found: ${target}`,
              snapshot: deps.buildSnapshot()
            }
          }
          break
        }

        case "detach": {
          const detachedDl = await transferSupervisor.detach(target)
          const detachedSeed = !detachedDl
            ? Boolean(await swarmSeedManager?.detachUserTorrent(target))
            : false
          if (!detachedDl && !detachedSeed) {
            return {
              ok: false,
              error: `Torrent not found: ${target}`,
              snapshot: deps.buildSnapshot()
            }
          }
          break
        }

        case "revealInFinder": {
          const matched = target ? swarmSeedManager?.findTorrentByIdOrPath(target) : null
          const resolvedPath = filePath || matched?.filePath || ""
          if (!resolvedPath || !fs.existsSync(resolvedPath)) {
            return {
              ok: false,
              error: "Target file does not exist on disk.",
              snapshot: deps.buildSnapshot()
            }
          }
          const revealed = deps.revealFile(resolvedPath)
          return { ok: revealed, revealed, filePath: resolvedPath, snapshot: deps.buildSnapshot() }
        }
      }

      const snapshot = deps.buildSnapshot()
      deps.broadcastNow()
      return { ok: true, action, snapshot }
    }

    if (method === "localModelSwarmSearch") {
      const parsed = validateSwarmSearchParams(params)
      if (!parsed.ok) {
        return { ok: false, error: parsed.error, results: [] }
      }
      if (!effectiveBinaryPath) {
        return {
          ok: false,
          query: parsed.value.query,
          onlineOutcome: "unavailable",
          offlineEntries: 0,
          results: [],
          error: "Native openagents-swarm helper binary is unavailable."
        }
      }
      const res = await runSwarmSearchCli({
        binaryPath: effectiveBinaryPath,
        query: parsed.value.query,
        offline: parsed.value.offline,
        syncIndex: parsed.value.syncIndex,
        env: effectiveEnv
      })
      return { ...res }
    }

    if (method === "localModelSwarmRepoInfo") {
      const parsed = validateSwarmRepoInfoParams(params)
      if (!parsed.ok) {
        return { ok: false, error: parsed.error, files: [] }
      }
      if (!effectiveBinaryPath) {
        return {
          ok: false,
          repoId: parsed.value.repoId,
          files: [],
          error: "Native openagents-swarm helper binary is unavailable."
        }
      }
      const res = await runSwarmRepoInfoCli({
        binaryPath: effectiveBinaryPath,
        repoId: parsed.value.repoId,
        env: effectiveEnv
      })
      return { ...res }
    }

    if (method === "localModelSwarmPickTorrent") {
      const explicitPath =
        typeof params["torrentPath"] === "string" && params["torrentPath"].trim().length > 0
          ? params["torrentPath"].trim()
          : null
      const picked = explicitPath ?? (await deps.pickTorrentFile?.()) ?? null
      if (!picked) {
        return { ok: false, canceled: true }
      }
      if (!effectiveBinaryPath) {
        return {
          ok: false,
          torrentPath: picked,
          error: "Native openagents-swarm helper binary is unavailable."
        }
      }
      const inspected = await runSwarmInspectTorrentCli({
        binaryPath: effectiveBinaryPath,
        torrentPath: picked,
        env: effectiveEnv
      })
      return { ...inspected }
    }

    if (method === "localModelSwarmPickPublishFiles") {
      const picked = (await deps.pickPublishFiles?.()) ?? []
      return {
        ok: picked.length > 0,
        canceled: picked.length === 0,
        filePaths: [...picked]
      }
    }

    if (method === "localModelSwarmAddTransfer") {
      const parsed = validateSwarmAddTransferParams(params)
      if (!parsed.ok) {
        return { ok: false, error: parsed.error, snapshot: deps.buildSnapshot() }
      }
      await refreshCachedPiratefaceKey()
      const started = await transferSupervisor.startTransfer(parsed.value)
      const snapshot = deps.buildSnapshot()
      deps.broadcastNow()
      return { ...started, snapshot }
    }

    if (method === "localModelSwarmSubmit") {
      const parsed = validateSwarmSubmitParams(params)
      if (!parsed.ok) {
        return { ok: false, error: parsed.error, files: [] }
      }
      if (!effectiveBinaryPath) {
        return {
          ok: false,
          error: "Native openagents-swarm helper binary is unavailable.",
          files: []
        }
      }
      const pfKey = await refreshCachedPiratefaceKey()
      const res = await runSwarmSubmitCli({
        binaryPath: effectiveBinaryPath,
        repoId: parsed.value.repoId,
        filePaths: parsed.value.filePaths,
        quant: parsed.value.quant,
        revision: parsed.value.revision,
        license: parsed.value.license,
        direct: parsed.value.direct,
        dryRun: parsed.value.dryRun !== false,
        piratefaceKey: pfKey,
        env: effectiveEnv
      })
      if (res.ok && res.submitted) {
        for (const fp of parsed.value.filePaths) {
          swarmSeedManager?.addSeedPath(fp)
        }
        deps.syncSwarmSeeds()
      }
      const snapshot = deps.buildSnapshot()
      deps.broadcastNow()
      return { ...res, snapshot }
    }

    if (method === "localModelGetSwarmXpIdentity") {
      try {
        const privKey = await loadOrCreateSeederPrivateKey()
        const id = deriveSeederIdentitySummary(privKey)
        const seedablePaths = collectAllSeedablePathsForManager(psionic)
        return {
          ok: true,
          pubkeyHex: id.pubkeyHex,
          npub: id.npub,
          seedableFileCount: seedablePaths.length
        }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    if (method === "localModelSignSwarmXpLink") {
      const accountId = typeof params["accountId"] === "string" ? params["accountId"].trim() : ""
      if (!accountId) {
        return { ok: false, error: "accountId is required to sign a Seeder Key link." }
      }
      try {
        const privKey = await loadOrCreateSeederPrivateKey()
        const id = deriveSeederIdentitySummary(privKey)
        const linkEvent = createSignedSeederLinkEvent({
          seederPrivateKeyHex: privKey,
          accountId
        })
        return {
          ok: true,
          pubkeyHex: id.pubkeyHex,
          npub: id.npub,
          linkEvent
        }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    if (method === "localModelAnswerSwarmXpChallenge") {
      const challengeId = typeof params["challengeId"] === "string" ? params["challengeId"].trim() : ""
      const challengeNonce = typeof params["challengeNonce"] === "string" ? params["challengeNonce"].trim() : ""
      const btmh = typeof params["btmh"] === "string" ? params["btmh"].trim() : ""
      const piecesRoot = typeof params["piecesRoot"] === "string" ? params["piecesRoot"].trim() : ""
      const totalBlocks = typeof params["totalBlocks"] === "number" ? Math.trunc(params["totalBlocks"]) : 0
      const rawIndices = Array.isArray(params["blockIndices"]) ? params["blockIndices"] : []
      const blockIndices = rawIndices.filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0)
      if (!challengeId || !challengeNonce || !btmh || !piecesRoot || totalBlocks < 1 || blockIndices.length === 0) {
        return { ok: false, error: "Invalid Swarm XP challenge payload." }
      }
      try {
        const privKey = await loadOrCreateSeederPrivateKey()
        const explicitFile = typeof params["filePath"] === "string" ? params["filePath"].trim() : ""
        const modelsRoot = path.resolve(psionic.store.rootDir)
        const candidatePaths: Array<string> = []
        if (explicitFile) {
          const resolved = path.resolve(explicitFile)
          if (resolved.startsWith(modelsRoot + path.sep) && fs.existsSync(resolved)) {
            candidatePaths.push(resolved)
          }
        }
        for (const p of collectAllSeedablePathsForManager(psionic)) {
          if (!candidatePaths.includes(p)) candidatePaths.push(p)
        }

        let matchedPath: string | null = null
        let matchedIdx: LocalFileMerkleIndex | undefined
        for (const p of candidatePaths) {
          let idx = merkleIndexCache.get(p)
          if (!idx) {
            idx = await indexLocalFileBep52Merkle(p)
            merkleIndexCache.set(p, idx)
          }
          if (idx.piecesRoot === piecesRoot) {
            matchedPath = p
            matchedIdx = idx
            break
          }
        }
        if (!matchedPath || !matchedIdx) {
          return {
            ok: false,
            error: `No verified local model file matches BEP 52 piecesRoot ${piecesRoot.slice(0, 16)}...`
          }
        }
        const answer = await answerSwarmXpChallengeFromFile({
          filePath: matchedPath,
          seederPrivateKeyHex: privKey,
          challenge: {
            challengeId,
            challengeNonce,
            btmh,
            piecesRoot,
            totalBlocks: matchedIdx.totalBlocks,
            blockIndices
          },
          precomputedIndex: matchedIdx
        })
        return { ok: true, answer }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    if (method === "localModelSwarmPiratefacePyramid") {
      try {
        const view = deps.fetchPiratefacePyramid
          ? await deps.fetchPiratefacePyramid()
          : await fetchPirateFaceSwarmPyramid()
        return { ok: true, view }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    return null
  }

  return {
    handleInvoke,
    refreshCachedPiratefaceKey,
    stopTransfers: () => transferSupervisor.stopAll()
  }
}
