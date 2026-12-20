import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import readline from "node:readline"
import type { TuiCapturedFrame } from "@openagentsinc/ui"
import { encodeCapturedFrame } from "./frameCodec.ts"
import { ALL_TUI_SCENES, TUI_SCENE_MAP } from "./sceneCatalog.ts"
import type {
  TuiRpcRequest,
  TuiRpcSceneResponse,
  TuiRpcSnapshotsResponse
} from "./types.ts"
import {
  hexToRgbaTuple,
  resolveSceneTheme,
  type TuiMountedScene,
  type TuiSceneDefinition
} from "./workerTypes.ts"

const RPC_PREFIX = "__OA_TUI_RPC__:"
const MAX_SESSIONS = 24

interface ActiveSession {
  readonly sessionId: string
  readonly scene: TuiSceneDefinition<Record<string, unknown>>
  readonly argsKey: string
  readonly setup: TestRendererSetup
  readonly mounted: TuiMountedScene | undefined
  readonly defaultFg: readonly [number, number, number, number]
  readonly defaultBg: readonly [number, number, number, number]
  lastUsedAt: number
}

const sessions = new Map<string, ActiveSession>()

const evictOldestIfNeeded = async (): Promise<void> => {
  if (sessions.size < MAX_SESSIONS) return
  let oldestKey: string | undefined
  let oldestTs = Infinity
  for (const [key, session] of sessions) {
    if (session.lastUsedAt < oldestTs) {
      oldestTs = session.lastUsedAt
      oldestKey = key
    }
  }
  if (oldestKey !== undefined) {
    const victim = sessions.get(oldestKey)
    sessions.delete(oldestKey)
    if (victim !== undefined) {
      try {
        victim.mounted?.dispose?.()
      } catch {
        // ignore cleanup errors
      }
      try {
        await victim.setup.dispose()
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

const disposeSession = async (sessionId: string): Promise<void> => {
  const existing = sessions.get(sessionId)
  if (existing === undefined) return
  sessions.delete(sessionId)
  try {
    existing.mounted?.dispose?.()
  } catch {
    // ignore
  }
  try {
    await existing.setup.dispose()
  } catch {
    // ignore
  }
}

const mountSceneSession = async (
  sessionId: string,
  scene: TuiSceneDefinition<Record<string, unknown>>,
  rawArgs: Record<string, unknown>
): Promise<ActiveSession> => {
  await disposeSession(sessionId)
  await evictOldestIfNeeded()

  const mergedArgs: Record<string, unknown> = { ...scene.defaultArgs, ...rawArgs }
  const { cols: rawCols, rows: rawRows } = scene.resolveSize(mergedArgs)
  const cols = Math.max(32, Math.min(180, Math.round(rawCols)))
  const rows = Math.max(4, Math.min(80, Math.round(rawRows)))
  const { themeName, theme } = resolveSceneTheme(mergedArgs["theme"])

  const setup = await createTestRenderer({ width: cols, height: rows })
  const mountedResult = await scene.mount({
    renderer: setup.renderer,
    setup,
    args: mergedArgs,
    cols,
    rows,
    theme,
    themeName
  })
  await setup.renderOnce()

  const defaultBg = hexToRgbaTuple(mountedResult?.defaultBgHex ?? theme.surface.ground)
  const defaultFg = hexToRgbaTuple(mountedResult?.defaultFgHex ?? theme.text.primary)

  const session: ActiveSession = {
    sessionId,
    scene,
    argsKey: JSON.stringify(mergedArgs),
    setup,
    mounted: mountedResult ?? undefined,
    defaultFg,
    defaultBg,
    lastUsedAt: Date.now()
  }
  sessions.set(sessionId, session)
  return session
}

const captureSessionFrame = (session: ActiveSession): TuiCapturedFrame =>
  encodeCapturedFrame(session.setup.captureSpans(), {
    defaultFg: session.defaultFg,
    defaultBg: session.defaultBg,
    trimBlankBottom: session.scene.trimBlankBottom !== false
  })

const handleRequest = async (
  req: TuiRpcRequest
): Promise<TuiRpcSceneResponse | TuiRpcSnapshotsResponse> => {
  if (req.op === "snapshots") {
    const snapshots: Record<string, TuiCapturedFrame> = {}
    for (const scene of ALL_TUI_SCENES) {
      const tempId = `__snap_${scene.id}`
      try {
        const session = await mountSceneSession(tempId, scene, scene.defaultArgs)
        snapshots[scene.id] = captureSessionFrame(session)
      } finally {
        await disposeSession(tempId)
      }
    }
    return { ok: true, snapshots }
  }

  const scene = TUI_SCENE_MAP.get(req.sceneId)
  if (scene === undefined) {
    return { ok: false, error: `Unknown TUI scene: ${req.sceneId}` }
  }

  const mergedArgs = { ...scene.defaultArgs, ...req.args }
  const argsKey = JSON.stringify(mergedArgs)

  if (req.op === "render") {
    const existing = sessions.get(req.sessionId)
    if (
      existing !== undefined &&
      existing.scene.id === scene.id &&
      existing.argsKey === argsKey
    ) {
      existing.lastUsedAt = Date.now()
      return {
        ok: true,
        frame: captureSessionFrame(existing),
        title: scene.title,
        interactive: scene.interactive
      }
    }
    const fresh = await mountSceneSession(req.sessionId, scene, req.args)
    return {
      ok: true,
      frame: captureSessionFrame(fresh),
      title: scene.title,
      interactive: scene.interactive
    }
  }

  let active = sessions.get(req.sessionId)
  if (active === undefined || active.scene.id !== scene.id || active.argsKey !== argsKey) {
    active = await mountSceneSession(req.sessionId, scene, req.args)
  }
  active.lastUsedAt = Date.now()

  if (req.op === "key") {
    if (active.mounted?.onKey !== undefined) {
      await active.mounted.onKey({
        key: req.key,
        code: req.code,
        ctrl: req.ctrl,
        alt: req.alt,
        shift: req.shift,
        meta: req.meta
      })
    } else if (req.key.length === 1 && !req.ctrl && !req.meta && !req.alt) {
      active.setup.mockInput.typeText(req.key)
    } else {
      active.setup.mockInput.pressKey(req.key, {
        ctrl: req.ctrl,
        meta: req.meta || req.alt,
        shift: req.shift
      })
    }
    await active.setup.renderOnce()
    return {
      ok: true,
      frame: captureSessionFrame(active),
      title: scene.title,
      interactive: scene.interactive
    }
  }

  if (req.op === "rowClick") {
    if (active.mounted?.onRowClick !== undefined) {
      await active.mounted.onRowClick(req.row, req.button)
    } else {
      await active.setup.mockMouse.click(4, req.row)
    }
    await active.setup.renderOnce()
    return {
      ok: true,
      frame: captureSessionFrame(active),
      title: scene.title,
      interactive: scene.interactive
    }
  }

  return { ok: false, error: "Unsupported TUI RPC operation" }
}

let queue: Promise<void> = Promise.resolve()

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity
})

rl.on("line", (line) => {
  const trimmed = line.trim()
  if (trimmed.length === 0) return
  queue = queue.then(async () => {
    let parsed: { readonly id: number; readonly req: TuiRpcRequest }
    try {
      parsed = JSON.parse(trimmed) as { readonly id: number; readonly req: TuiRpcRequest }
    } catch (err) {
      process.stdout.write(
        `${RPC_PREFIX}${JSON.stringify({ id: -1, result: { ok: false, error: String(err) } })}\n`
      )
      return
    }
    try {
      const result = await handleRequest(parsed.req)
      process.stdout.write(`${RPC_PREFIX}${JSON.stringify({ id: parsed.id, result })}\n`)
    } catch (err) {
      process.stdout.write(
        `${RPC_PREFIX}${JSON.stringify({
          id: parsed.id,
          result: { ok: false, error: err instanceof Error ? err.message : String(err) }
        })}\n`
      )
    }
  })
})
