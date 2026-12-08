/**
 * Authoritative custom-content upload validation, content-addressed asset
 * storage in `WorldBlobStore`, declarative `ModPack` + sandboxed mod script
 * registration, and deterministic mod hook execution.
 */

import crypto from "node:crypto"
import type http from "node:http"
import { Schema } from "effect"
import { parseGlbSync } from "@openagentsinc/effect-3d/assets/gltf-lite"
import {
  AudioProvenanceSchema,
  MOD_API_VERSION,
  MOD_CAPABILITIES,
  MOD_HOOK_NAMES,
  ModPackSchema,
  ModScriptManifestSchema,
  createSandboxedModRuntime,
  getActorRole,
  isAdminRole,
  sampleTerrainHeight,
  toWorldSnapshot,
  validateModScriptSource,
  type AudioProvenance,
  type CustomAssetRef,
  type ModCapability,
  type ModExecutionResult,
  type ModHookEventPayload,
  type ModHookName,
  type ModHostWorldV2Context,
  type ModPack,
  type ModScriptManifest,
  type PlacedPiece,
  type PlayerState,
  type WorldSimState,
  type WorldSnapshot
} from "@openagentsinc/worlds"
import type { WorldBlobStore } from "./gcs.ts"

export const MAX_CUSTOM_ASSET_BYTES = 2 * 1024 * 1024
export const MAX_GLB_TRIANGLES = 25_000
export const MAX_GLB_VERTICES = 50_000
export const MAX_CUSTOM_ASSETS_PER_WORLD = 32
export const MAX_CUSTOM_MOD_PACKS_PER_WORLD = 16
export const MAX_MOD_SCRIPTS_PER_WORLD = 16

export interface CustomContentLimits {
  readonly maxAssetBytes?: number | undefined
  readonly maxGlbTriangles?: number | undefined
  readonly maxGlbVertices?: number | undefined
  readonly cpuBudgetMs?: number | undefined
}

export interface CustomAssetValidationResult {
  readonly ok: true
  readonly sha256: string
  readonly sizeBytes: number
  readonly triangleCount?: number | undefined
  readonly vertexCount?: number | undefined
  readonly audioProvenance: AudioProvenance
}

export interface CustomContentError {
  readonly ok: false
  readonly status: number
  readonly error: string
  readonly code: string
}

export const sha256Hex = (data: Uint8Array | string): string =>
  crypto.createHash("sha256").update(data).digest("hex")

const sanitizeName = (raw: unknown, fallback: string, maxLen = 48): string => {
  if (typeof raw !== "string") return fallback
  const cleaned = raw.trim().replace(/[^\w.\- ]+/g, "").slice(0, maxLen)
  return cleaned || fallback
}

const sanitizeId = (raw: unknown, prefix: string): string => {
  if (typeof raw === "string") {
    const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 48)
    if (cleaned) return cleaned
  }
  return `${prefix}_${crypto.randomBytes(4).toString("hex")}`
}

const isFiniteUnitChannel = (v: number): boolean => Number.isFinite(v) && v >= 0 && v <= 1

export const validateCustomAssetBytes = (input: {
  readonly name: string
  readonly kind: "glb" | "audio"
  readonly bytes: Uint8Array
  readonly audioProvenance?: unknown
  readonly limits?: CustomContentLimits | undefined
}): CustomAssetValidationResult | CustomContentError => {
  const maxBytes = input.limits?.maxAssetBytes ?? MAX_CUSTOM_ASSET_BYTES
  const maxTriangles = input.limits?.maxGlbTriangles ?? MAX_GLB_TRIANGLES
  const maxVertices = input.limits?.maxGlbVertices ?? MAX_GLB_VERTICES

  if (input.bytes.byteLength === 0) {
    return { ok: false, status: 400, code: "EMPTY_ASSET", error: "Uploaded asset is empty." }
  }
  if (input.bytes.byteLength > maxBytes) {
    return {
      ok: false,
      status: 400,
      code: "ASSET_TOO_LARGE",
      error: `Asset exceeds ${maxBytes} byte limit (${input.bytes.byteLength} bytes).`
    }
  }

  let audioProvenance: AudioProvenance = "mod-unverified"
  if (input.audioProvenance !== undefined) {
    try {
      audioProvenance = Schema.decodeUnknownSync(AudioProvenanceSchema)(input.audioProvenance)
    } catch {
      return {
        ok: false,
        status: 400,
        code: "INVALID_AUDIO_PROVENANCE",
        error: `Invalid audioProvenance "${String(input.audioProvenance)}".`
      }
    }
  }

  const sha256 = sha256Hex(input.bytes)

  if (input.kind === "glb") {
    try {
      const parsed = parseGlbSync(input.bytes, input.name)
      if (parsed.triangleCount <= 0) {
        return {
          ok: false,
          status: 400,
          code: "EMPTY_GLB_MESH",
          error: "GLB contains zero triangles."
        }
      }
      if (parsed.triangleCount > maxTriangles) {
        return {
          ok: false,
          status: 400,
          code: "GLB_TOO_MANY_TRIANGLES",
          error: `GLB triangle count ${parsed.triangleCount} exceeds limit ${maxTriangles}.`
        }
      }
      if (parsed.vertexCount > maxVertices) {
        return {
          ok: false,
          status: 400,
          code: "GLB_TOO_MANY_VERTICES",
          error: `GLB vertex count ${parsed.vertexCount} exceeds limit ${maxVertices}.`
        }
      }
      return {
        ok: true,
        sha256,
        sizeBytes: input.bytes.byteLength,
        triangleCount: parsed.triangleCount,
        vertexCount: parsed.vertexCount,
        audioProvenance
      }
    } catch (err) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_GLB",
        error: err instanceof Error ? err.message : "Malformed GLB binary."
      }
    }
  }

  return {
    ok: true,
    sha256,
    sizeBytes: input.bytes.byteLength,
    audioProvenance
  }
}

export const validateCustomModPack = (raw: unknown): { readonly ok: true; readonly modPack: ModPack } | CustomContentError => {
  let decoded: ModPack
  try {
    decoded = Schema.decodeUnknownSync(ModPackSchema)(raw)
  } catch (err) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_MOD_PACK_SCHEMA",
      error: err instanceof Error ? err.message : "Invalid ModPack schema."
    }
  }

  if (!/^[a-zA-Z0-9_-]{2,48}$/.test(decoded.id)) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_MOD_PACK_ID",
      error: "ModPack id must be 2-48 alphanumeric, dash, or underscore characters."
    }
  }
  if (!Number.isFinite(decoded.gravity) || decoded.gravity < -40 || decoded.gravity > -1) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_MOD_PACK_PHYSICS",
      error: "ModPack gravity must be between -40 and -1."
    }
  }
  if (!Number.isFinite(decoded.jumpVelocity) || decoded.jumpVelocity < 1 || decoded.jumpVelocity > 30) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_MOD_PACK_PHYSICS",
      error: "ModPack jumpVelocity must be between 1 and 30."
    }
  }
  if (!Number.isFinite(decoded.moveSpeed) || decoded.moveSpeed < 1 || decoded.moveSpeed > 30) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_MOD_PACK_PHYSICS",
      error: "ModPack moveSpeed must be between 1 and 30."
    }
  }
  if (
    !decoded.roverTint.every(isFiniteUnitChannel) ||
    !decoded.skyTint.every(isFiniteUnitChannel)
  ) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_MOD_PACK_TINT",
      error: "ModPack tint RGBA channels must be numbers in [0, 1]."
    }
  }
  if (decoded.customItems.length > 24) {
    return {
      ok: false,
      status: 400,
      code: "TOO_MANY_MOD_ITEMS",
      error: "ModPack customItems limit is 24."
    }
  }
  return {
    ok: true,
    modPack: {
      ...decoded,
      name: sanitizeName(decoded.name, decoded.id, 48),
      description: decoded.description.trim().slice(0, 160)
    }
  }
}

export const validateModScriptUpload = (
  raw: unknown
): { readonly ok: true; readonly modScript: ModScriptManifest } | CustomContentError => {
  if (!raw || typeof raw !== "object") {
    return { ok: false, status: 400, code: "INVALID_MOD_SCRIPT", error: "ModScript must be an object." }
  }
  const obj = raw as Record<string, unknown>
  const source = typeof obj.source === "string" ? obj.source : ""
  const computedSha = sha256Hex(source)
  if (typeof obj.sha256 === "string" && obj.sha256.trim() && obj.sha256.trim() !== computedSha) {
    return {
      ok: false,
      status: 400,
      code: "MOD_SCRIPT_SHA_MISMATCH",
      error: "Provided modScript sha256 does not match source."
    }
  }

  const candidate = {
    modId: sanitizeId(obj.modId, "mod"),
    name: sanitizeName(obj.name, "Custom Mod", 48),
    version: typeof obj.version === "string" && obj.version.trim() ? obj.version.trim().slice(0, 24) : "1.0.0",
    apiVersion: typeof obj.apiVersion === "number" ? obj.apiVersion : MOD_API_VERSION,
    capabilities: Array.isArray(obj.capabilities) ? obj.capabilities : ["world_read"],
    source,
    sha256: computedSha,
    enabled: obj.enabled === undefined ? true : Boolean(obj.enabled)
  }

  let decoded: ModScriptManifest
  try {
    decoded = Schema.decodeUnknownSync(ModScriptManifestSchema)(candidate)
  } catch (err) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_MOD_SCRIPT_SCHEMA",
      error: err instanceof Error ? err.message : "Invalid ModScriptManifest schema."
    }
  }

  if (decoded.apiVersion !== MOD_API_VERSION) {
    return {
      ok: false,
      status: 400,
      code: "UNSUPPORTED_MOD_API_VERSION",
      error: `Unsupported mod apiVersion ${decoded.apiVersion} (supported: ${MOD_API_VERSION}).`
    }
  }

  const staticCheck = validateModScriptSource(decoded.source)
  if (!staticCheck.ok) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_MOD_SOURCE",
      error: staticCheck.errors.join("; ")
    }
  }

  const dedupedCaps = Array.from(new Set(decoded.capabilities)).filter((c): c is ModCapability =>
    (MOD_CAPABILITIES as ReadonlyArray<string>).includes(c)
  )

  return {
    ok: true,
    modScript: {
      ...decoded,
      capabilities: dedupedCaps
    }
  }
}

export const buildV2HostContext = (
  state: WorldSimState,
  streamerSafeMode = false
): ModHostWorldV2Context => ({
  engineVersion: 2,
  manifest: {
    worldId: state.manifest.worldId,
    seed: state.manifest.seed,
    modPackId: state.manifest.modPackId,
    schemaVersion: state.manifest.schemaVersion
  },
  simulation: {
    tick: state.tick,
    entityCount: Object.keys(state.pieces).length
  },
  policy: {
    streamerSafeMode
  }
})

export interface AppliedModActionsOutcome {
  readonly state: WorldSimState
  readonly spawnedPieces: ReadonlyArray<PlacedPiece>
  readonly notices: ReadonlyArray<string>
  readonly audioCues: ReadonlyArray<{ readonly cue: string; readonly provenance: AudioProvenance }>
}

export const applyModExecutionActions = (
  state: WorldSimState,
  mod: ModScriptManifest,
  result: ModExecutionResult,
  nowMs: number
): AppliedModActionsOutcome => {
  let nextPieces: Record<string, PlacedPiece> | null = null
  const spawnedPieces: Array<PlacedPiece> = []
  const notices: Array<string> = []
  const audioCues: Array<{ readonly cue: string; readonly provenance: AudioProvenance }> = []

  let spawnIdx = 0
  for (const action of result.actions) {
    if (action.kind === "spawn_piece") {
      spawnIdx += 1
      const groundY = sampleTerrainHeight(
        state.manifest.seed,
        action.x,
        action.z,
        state.manifest.generatorVersion
      )
      const piecesMap: Record<string, PlacedPiece> = nextPieces ?? { ...state.pieces }
      nextPieces = piecesMap
      const baseId = `mod_${mod.modId}_${state.tick}_${Object.keys(piecesMap).length}_${spawnIdx}`
      const piece: PlacedPiece = {
        id: baseId,
        kind: action.pieceKind,
        x: Math.round(action.x * 100) / 100,
        y: Math.round((groundY + action.y) * 100) / 100,
        z: Math.round(action.z * 100) / 100,
        rotY: action.rotY,
        ownerActorId: `mod:${mod.modId}`,
        ownerName: mod.name,
        createdAtMs: nowMs,
        ...(action.colorHex !== undefined ? { colorHex: action.colorHex } : {})
      }
      piecesMap[piece.id] = piece
      spawnedPieces.push(piece)
    } else if (action.kind === "emit_notice") {
      notices.push(action.message)
    } else if (action.kind === "play_audio_cue") {
      audioCues.push({ cue: action.cue, provenance: action.provenance })
    }
  }

  if (spawnedPieces.length === 0 || !nextPieces) {
    return { state, spawnedPieces, notices, audioCues }
  }

  return {
    state: {
      ...state,
      pieces: nextPieces,
      manifest: {
        ...state.manifest,
        worldRev: state.manifest.worldRev + 1,
        updatedAtMs: nowMs
      }
    },
    spawnedPieces,
    notices,
    audioCues
  }
}

export const runEnabledModHooksOnState = (
  state: WorldSimState,
  hook: ModHookName,
  event: ModHookEventPayload,
  options: {
    readonly nowMs: number
    readonly streamerSafeMode?: boolean | undefined
    readonly cpuBudgetMs?: number | undefined
  }
): {
  readonly state: WorldSimState
  readonly results: ReadonlyArray<ModExecutionResult>
  readonly spawnedPieces: ReadonlyArray<PlacedPiece>
  readonly notices: ReadonlyArray<string>
  readonly audioCues: ReadonlyArray<{ readonly cue: string; readonly provenance: AudioProvenance }>
} => {
  const mods = state.manifest.modScripts ?? []
  const enabledMods = mods.filter((m) => m.enabled)
  if (enabledMods.length === 0) {
    return { state, results: [], spawnedPieces: [], notices: [], audioCues: [] }
  }

  const runtime = createSandboxedModRuntime({ cpuBudgetMs: options.cpuBudgetMs })
  let current = state
  const results: Array<ModExecutionResult> = []
  const spawnedPieces: Array<PlacedPiece> = []
  const notices: Array<string> = []
  const audioCues: Array<{ readonly cue: string; readonly provenance: AudioProvenance }> = []

  for (const mod of enabledMods) {
    if (hook === "onChatTrigger" && !mod.capabilities.includes("chat_trigger")) {
      continue
    }
    const hostCtx = buildV2HostContext(current, Boolean(options.streamerSafeMode))
    const res = runtime.executeHook(mod, hook, hostCtx, event)
    results.push(res)
    if (res.actions.length > 0) {
      const applied = applyModExecutionActions(current, mod, res, options.nowMs)
      current = applied.state
      spawnedPieces.push(...applied.spawnedPieces)
      notices.push(...applied.notices)
      audioCues.push(...applied.audioCues)
    }
  }

  return { state: current, results, spawnedPieces, notices, audioCues }
}

export interface CustomContentWorldAccess {
  readonly blobs: WorldBlobStore
  readonly now: () => number
  readonly getWorldState: (worldId: string) => Promise<WorldSimState | null>
  readonly commitWorldState: (
    worldId: string,
    nextState: WorldSimState,
    opts?: { readonly notice?: string | undefined; readonly audioCue?: string | undefined }
  ) => Promise<WorldSnapshot>
}

const contentAssetBlobKey = (worldId: string, sha256: string): string =>
  `worlds/${worldId}/content/assets/${sha256}.bin`

const readRawBody = async (req: http.IncomingMessage, maxBytes: number): Promise<Buffer> => {
  const chunks: Array<Buffer> = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.byteLength
    if (total > maxBytes) {
      throw new Error(`Request body exceeds ${maxBytes} bytes`)
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

const sendJson = (res: http.ServerResponse, status: number, body: unknown): void => {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Actor-Id",
    "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS"
  })
  res.end(payload)
}

const grantModItemsToPlayers = (
  players: Readonly<Record<string, PlayerState>>,
  modPack: ModPack
): Readonly<Record<string, PlayerState>> => {
  if (modPack.customItems.length === 0) return players
  const nextPlayers: Record<string, PlayerState> = {}
  for (const [pid, player] of Object.entries(players)) {
    let inv = [...player.inventory]
    for (const item of modPack.customItems) {
      if (!inv.some((existing) => existing.itemId === item.itemId)) {
        inv = [...inv, item]
      }
    }
    nextPlayers[pid] = { ...player, inventory: inv }
  }
  return nextPlayers
}

const assertAdminActor = (state: WorldSimState, actorId: string | null): CustomContentError | null => {
  if (!actorId) {
    return {
      ok: false,
      status: 403,
      code: "FORBIDDEN",
      error: "Only Owner or Co-Owner can upload or modify custom world content."
    }
  }
  const role = getActorRole(state, actorId)
  if (!isAdminRole(role)) {
    return {
      ok: false,
      status: 403,
      code: "FORBIDDEN",
      error: "Only Owner or Co-Owner can upload or modify custom world content."
    }
  }
  return null
}

/**
 * Handles `/api/worlds/:id/content/...` HTTP routes. Returns `true` when matched.
 */
export const handleCustomContentHttp = async (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  urlObj: URL,
  method: string,
  access: CustomContentWorldAccess,
  limits: CustomContentLimits = {}
): Promise<boolean> => {
  const pathname = urlObj.pathname

  // GET/HEAD /api/worlds/:id/content/assets/:sha256
  const assetGetMatch = /^\/api\/worlds\/([^/]+)\/content\/assets\/([^/]+)$/.exec(pathname)
  if (assetGetMatch && (method === "GET" || method === "HEAD")) {
    const worldId = decodeURIComponent(assetGetMatch[1]!)
    const sha256 = decodeURIComponent(assetGetMatch[2]!).toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(sha256)) {
      sendJson(res, 400, { error: "Invalid asset sha256.", code: "INVALID_SHA256" })
      return true
    }

    const bytes = await access.blobs.loadBinaryBlob(contentAssetBlobKey(worldId, sha256))
    if (!bytes) {
      sendJson(res, 404, { error: "Custom asset not found.", code: "ASSET_NOT_FOUND" })
      return true
    }

    const etag = `"${sha256}"`
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, {
        ETag: etag,
        "Cache-Control": "public, max-age=31536000, immutable",
        "Access-Control-Allow-Origin": "*"
      })
      res.end()
      return true
    }

    const state = await access.getWorldState(worldId)
    const ref = state?.manifest.customAssets?.find((a) => a.sha256 === sha256)
    const contentType = ref?.kind === "audio" ? "application/octet-stream" : "model/gltf-binary"

    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": bytes.byteLength,
      "Cache-Control": "public, max-age=31536000, immutable",
      ETag: etag,
      "Access-Control-Allow-Origin": "*"
    })
    res.end(method === "HEAD" ? undefined : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
    return true
  }

  // POST /api/worlds/:id/content/assets
  const assetPostMatch = /^\/api\/worlds\/([^/]+)\/content\/assets$/.exec(pathname)
  if (assetPostMatch && method === "POST") {
    const worldId = decodeURIComponent(assetPostMatch[1]!)
    const state = await access.getWorldState(worldId)
    if (!state) {
      sendJson(res, 404, { error: "World not found.", code: "WORLD_NOT_FOUND" })
      return true
    }

    const maxBytes = limits.maxAssetBytes ?? MAX_CUSTOM_ASSET_BYTES
    const contentTypeHeader = String(req.headers["content-type"] ?? "").toLowerCase()
    const headerActorId = typeof req.headers["x-actor-id"] === "string" ? req.headers["x-actor-id"].trim() : ""

    let actorId: string | null = headerActorId || urlObj.searchParams.get("actorId")
    let name = sanitizeName(urlObj.searchParams.get("name"), "custom-asset.glb")
    let kind: "glb" | "audio" = urlObj.searchParams.get("kind") === "audio" ? "audio" : "glb"
    let audioProvenance: unknown = urlObj.searchParams.get("audioProvenance") ?? undefined
    let assetId: string | undefined
    let bytes: Uint8Array

    try {
      if (contentTypeHeader.includes("application/json")) {
        // Allow enough headroom for base64 expansion (~1.37x) + JSON wrapper while still enforcing decoded byte limit cleanly.
        const rawBuf = await readRawBody(req, Math.ceil(maxBytes * 1.5) + 64 * 1024)
        const body = JSON.parse(rawBuf.toString("utf8") || "{}") as Record<string, unknown>
        if (typeof body.actorId === "string" && body.actorId.trim()) actorId = body.actorId.trim()
        name = sanitizeName(body.name, name)
        kind = body.kind === "audio" ? "audio" : "glb"
        if (body.audioProvenance !== undefined) audioProvenance = body.audioProvenance
        if (typeof body.assetId === "string" && body.assetId.trim()) assetId = sanitizeId(body.assetId, "asset")
        const b64 =
          typeof body.dataBase64 === "string"
            ? body.dataBase64
            : typeof body.bytesBase64 === "string"
              ? body.bytesBase64
              : ""
        if (!b64) {
          sendJson(res, 400, { error: "Missing dataBase64 payload.", code: "MISSING_PAYLOAD" })
          return true
        }
        const decodedBuf = Buffer.from(b64, "base64")
        bytes = new Uint8Array(decodedBuf.buffer, decodedBuf.byteOffset, decodedBuf.byteLength)
      } else {
        const rawBuf = await readRawBody(req, maxBytes + 64 * 1024)
        bytes = new Uint8Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength)
      }
    } catch (err) {
      sendJson(res, 400, {
        error: err instanceof Error ? err.message : "Invalid upload body.",
        code: "BAD_UPLOAD_BODY"
      })
      return true
    }

    const authErr = assertAdminActor(state, actorId)
    if (authErr) {
      sendJson(res, authErr.status, { error: authErr.error, code: authErr.code })
      return true
    }

    const validated = validateCustomAssetBytes({
      name,
      kind,
      bytes,
      audioProvenance,
      limits
    })
    if (!validated.ok) {
      sendJson(res, validated.status, { error: validated.error, code: validated.code })
      return true
    }

    const existingAssets = state.manifest.customAssets ?? []
    if (
      existingAssets.length >= MAX_CUSTOM_ASSETS_PER_WORLD &&
      !existingAssets.some((a) => a.sha256 === validated.sha256)
    ) {
      sendJson(res, 400, {
        error: `World custom asset limit (${MAX_CUSTOM_ASSETS_PER_WORLD}) reached.`,
        code: "ASSET_LIMIT_REACHED"
      })
      return true
    }

    const contentType = kind === "glb" ? "model/gltf-binary" : "application/octet-stream"
    await access.blobs.saveBinaryBlob(contentAssetBlobKey(worldId, validated.sha256), bytes, contentType)

    const assetRef: CustomAssetRef = {
      assetId: assetId ?? `asset_${validated.sha256.slice(0, 12)}`,
      kind,
      name,
      sha256: validated.sha256,
      sizeBytes: validated.sizeBytes,
      ...(validated.triangleCount !== undefined ? { triangleCount: validated.triangleCount } : {}),
      audioProvenance: validated.audioProvenance,
      url: `/api/worlds/${encodeURIComponent(worldId)}/content/assets/${validated.sha256}`
    }

    const nextAssets = [
      ...existingAssets.filter((a) => a.sha256 !== assetRef.sha256 && a.assetId !== assetRef.assetId),
      assetRef
    ]
    const nowMs = access.now()
    const nextState: WorldSimState = {
      ...state,
      manifest: {
        ...state.manifest,
        customAssets: nextAssets,
        worldRev: state.manifest.worldRev + 1,
        updatedAtMs: nowMs
      }
    }
    const snapshot = await access.commitWorldState(worldId, nextState, {
      notice: `Uploaded custom asset "${assetRef.name}"`
    })
    sendJson(res, 200, { ok: true, asset: assetRef, snapshot })
    return true
  }

  // POST /api/worlds/:id/content/mods
  const modPostMatch = /^\/api\/worlds\/([^/]+)\/content\/mods$/.exec(pathname)
  if (modPostMatch && method === "POST") {
    const worldId = decodeURIComponent(modPostMatch[1]!)
    const state = await access.getWorldState(worldId)
    if (!state) {
      sendJson(res, 404, { error: "World not found.", code: "WORLD_NOT_FOUND" })
      return true
    }

    let body: Record<string, unknown>
    try {
      const rawBuf = await readRawBody(req, 512 * 1024)
      body = JSON.parse(rawBuf.toString("utf8") || "{}") as Record<string, unknown>
    } catch {
      sendJson(res, 400, { error: "Invalid JSON body.", code: "INVALID_JSON" })
      return true
    }

    const headerActorId = typeof req.headers["x-actor-id"] === "string" ? req.headers["x-actor-id"].trim() : ""
    const actorId =
      typeof body.actorId === "string" && body.actorId.trim()
        ? body.actorId.trim()
        : headerActorId || null

    const authErr = assertAdminActor(state, actorId)
    if (authErr) {
      sendJson(res, authErr.status, { error: authErr.error, code: authErr.code })
      return true
    }

    const bundleObj =
      body.bundle && typeof body.bundle === "object" ? (body.bundle as Record<string, unknown>) : body
    const rawModPack = bundleObj.modPack
    const rawModScript = bundleObj.modScript
    const activateModPack = bundleObj.activateModPack !== false

    if (rawModPack === undefined && rawModScript === undefined) {
      sendJson(res, 400, {
        error: "Request must include modPack and/or modScript.",
        code: "EMPTY_MOD_UPLOAD"
      })
      return true
    }

    let nextModPacks = state.manifest.customModPacks ?? []
    let nextModPackId = state.manifest.modPackId
    let nextPlayers = state.players
    let uploadedModPack: ModPack | undefined

    if (rawModPack !== undefined) {
      const packCheck = validateCustomModPack(rawModPack)
      if (!packCheck.ok) {
        sendJson(res, packCheck.status, { error: packCheck.error, code: packCheck.code })
        return true
      }
      if (
        nextModPacks.length >= MAX_CUSTOM_MOD_PACKS_PER_WORLD &&
        !nextModPacks.some((p) => p.id === packCheck.modPack.id)
      ) {
        sendJson(res, 400, {
          error: `Custom mod pack limit (${MAX_CUSTOM_MOD_PACKS_PER_WORLD}) reached.`,
          code: "MOD_PACK_LIMIT_REACHED"
        })
        return true
      }
      uploadedModPack = packCheck.modPack
      nextModPacks = [
        ...nextModPacks.filter((p) => p.id !== packCheck.modPack.id),
        packCheck.modPack
      ]
      if (activateModPack) {
        nextModPackId = packCheck.modPack.id
        nextPlayers = grantModItemsToPlayers(nextPlayers, packCheck.modPack)
      }
    }

    let nextModScripts = state.manifest.modScripts ?? []
    let uploadedModScript: ModScriptManifest | undefined

    if (rawModScript !== undefined) {
      const scriptCheck = validateModScriptUpload(rawModScript)
      if (!scriptCheck.ok) {
        sendJson(res, scriptCheck.status, { error: scriptCheck.error, code: scriptCheck.code })
        return true
      }
      if (
        nextModScripts.length >= MAX_MOD_SCRIPTS_PER_WORLD &&
        !nextModScripts.some((m) => m.modId === scriptCheck.modScript.modId)
      ) {
        sendJson(res, 400, {
          error: `Custom mod script limit (${MAX_MOD_SCRIPTS_PER_WORLD}) reached.`,
          code: "MOD_SCRIPT_LIMIT_REACHED"
        })
        return true
      }
      uploadedModScript = scriptCheck.modScript
      nextModScripts = [
        ...nextModScripts.filter((m) => m.modId !== scriptCheck.modScript.modId),
        scriptCheck.modScript
      ]
    }

    const nowMs = access.now()
    const nextState: WorldSimState = {
      ...state,
      players: nextPlayers,
      manifest: {
        ...state.manifest,
        modPackId: nextModPackId,
        customModPacks: nextModPacks,
        modScripts: nextModScripts,
        worldRev: state.manifest.worldRev + 1,
        updatedAtMs: nowMs
      }
    }

    const label = uploadedModPack?.name ?? uploadedModScript?.name ?? "custom mod"
    const snapshot = await access.commitWorldState(worldId, nextState, {
      notice: `Enabled custom mod "${label}"`,
      audioCue: "mod_toggle"
    })
    sendJson(res, 200, {
      ok: true,
      ...(uploadedModPack ? { modPack: uploadedModPack } : {}),
      ...(uploadedModScript ? { modScript: uploadedModScript } : {}),
      snapshot
    })
    return true
  }

  // POST /api/worlds/:id/content/mods/:modId/trigger
  const modTriggerMatch = /^\/api\/worlds\/([^/]+)\/content\/mods\/([^/]+)\/trigger$/.exec(pathname)
  if (modTriggerMatch && method === "POST") {
    const worldId = decodeURIComponent(modTriggerMatch[1]!)
    const modId = decodeURIComponent(modTriggerMatch[2]!)
    const state = await access.getWorldState(worldId)
    if (!state) {
      sendJson(res, 404, { error: "World not found.", code: "WORLD_NOT_FOUND" })
      return true
    }

    const mod = state.manifest.modScripts?.find((m) => m.modId === modId)
    if (!mod) {
      sendJson(res, 404, { error: `Mod "${modId}" not found.`, code: "MOD_NOT_FOUND" })
      return true
    }

    let body: Record<string, unknown>
    try {
      const rawBuf = await readRawBody(req, 64 * 1024)
      body = JSON.parse(rawBuf.toString("utf8") || "{}") as Record<string, unknown>
    } catch {
      sendJson(res, 400, { error: "Invalid JSON body.", code: "INVALID_JSON" })
      return true
    }

    const rawHook = typeof body.hook === "string" ? body.hook : "onChatTrigger"
    const hook: ModHookName = (MOD_HOOK_NAMES as ReadonlyArray<string>).includes(rawHook)
      ? (rawHook as ModHookName)
      : "onChatTrigger"
    const streamerSafeMode = Boolean(body.streamerSafeMode)
    const event =
      body.event && typeof body.event === "object"
        ? (body.event as ModHookEventPayload)
        : {
            actorId: typeof body.actorId === "string" ? body.actorId : undefined,
            actorName: typeof body.actorName === "string" ? body.actorName : undefined,
            text: typeof body.text === "string" ? body.text : undefined,
            trigger: typeof body.trigger === "string" ? body.trigger : undefined
          }

    const runtime = createSandboxedModRuntime({ cpuBudgetMs: limits.cpuBudgetMs })
    const hostCtx = buildV2HostContext(state, streamerSafeMode)
    const result = runtime.executeHook(mod, hook, hostCtx, event)
    const applied = applyModExecutionActions(state, mod, result, access.now())

    const snapshot =
      applied.spawnedPieces.length > 0 || applied.notices.length > 0 || applied.audioCues.length > 0
        ? await access.commitWorldState(worldId, applied.state, {
            notice: applied.notices[0],
            audioCue: applied.audioCues[0]?.cue
          })
        : toWorldSnapshot(applied.state)

    sendJson(res, 200, {
      ok: result.ok,
      result,
      spawnedPieces: applied.spawnedPieces,
      notices: applied.notices,
      audioCues: applied.audioCues,
      snapshot
    })
    return true
  }

  return false
}
