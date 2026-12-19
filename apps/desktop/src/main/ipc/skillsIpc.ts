// Firm reason: 6 (Electron main Skills IPC bridge exposing skills:list / skills/list, skills:config:write / skills/config/write, skills:extraRoots:set / skills/extraRoots/set, and skills:changed / skills/changed backed by SkillsRegistry #14876 CS-07).
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  ACP_SKILLS_METHODS,
  SkillConfigWriteError,
  SkillsConfigWriteRequestSchema,
  SkillsExtraRootsSetRequestSchema,
  SkillsListRequestSchema,
  createSkillsRegistry,
  type SetSkillExtraRootsInput,
  type SetSkillExtraRootsResult,
  type SkillsChangedEvent,
  type SkillsListInput,
  type SkillsListResult,
  type SkillsRegistry,
  type SkillsRegistryOptions,
  type WriteSkillConfigRuleInput,
  type WriteSkillConfigRuleResult
} from "@openagentsinc/agent"
import { isTrustedIpcSender, type IpcSenderEventLike } from "../windows/scheme.ts"
import type { IdeInvokeContext } from "./ipcTypes.ts"

export const DESKTOP_SKILLS_CHANNELS = {
  list: "skills:list",
  configWrite: "skills:config:write",
  extraRootsSet: "skills:extraRoots:set",
  changed: "skills:changed"
} as const

const SKILLS_LIST_METHODS = new Set<string>([
  DESKTOP_SKILLS_CHANNELS.list,
  ACP_SKILLS_METHODS.list,
  "skillsList"
])

const SKILLS_CONFIG_WRITE_METHODS = new Set<string>([
  DESKTOP_SKILLS_CHANNELS.configWrite,
  ACP_SKILLS_METHODS.configWrite,
  "skillsConfigWrite"
])

const SKILLS_EXTRA_ROOTS_SET_METHODS = new Set<string>([
  DESKTOP_SKILLS_CHANNELS.extraRootsSet,
  ACP_SKILLS_METHODS.extraRootsSet,
  "skillsExtraRootsSet"
])

export function isSkillsIdeMethod(method: string): boolean {
  return (
    SKILLS_LIST_METHODS.has(method) ||
    SKILLS_CONFIG_WRITE_METHODS.has(method) ||
    SKILLS_EXTRA_ROOTS_SET_METHODS.has(method)
  )
}

const decodeListParamsOption = Schema.decodeUnknownOption(SkillsListRequestSchema)
const decodeConfigWriteParamsOption = Schema.decodeUnknownOption(SkillsConfigWriteRequestSchema)
const decodeExtraRootsSetParamsOption = Schema.decodeUnknownOption(SkillsExtraRootsSetRequestSchema)

export interface DesktopSkillsBridgeOptions extends SkillsRegistryOptions<unknown> {
  readonly getDefaultCwd?: (() => string) | undefined
  readonly onSkillsChanged?: ((event: SkillsChangedEvent) => void) | undefined
}

export interface DesktopSkillsBridge {
  readonly registry: SkillsRegistry<unknown>
  readonly list: (input?: SkillsListInput) => SkillsListResult
  readonly writeConfig: (
    input: Pick<WriteSkillConfigRuleInput, "cwd" | "scope" | "rule">
  ) => WriteSkillConfigRuleResult
  readonly setExtraRoots: (input: SetSkillExtraRootsInput) => SetSkillExtraRootsResult
  readonly onChanged: (listener: (event: SkillsChangedEvent) => void) => () => void
  readonly handleInvoke: (
    method: string,
    params?: Record<string, unknown>
  ) => Record<string, unknown>
  readonly dispose: () => void
}

export function createDesktopSkillsBridge(
  options: DesktopSkillsBridgeOptions = {}
): DesktopSkillsBridge {
  const resolveFallbackCwd = (): string => {
    const dynamic = options.getDefaultCwd?.()
    if (dynamic && dynamic.trim().length > 0) return dynamic
    if (options.defaultCwd && options.defaultCwd.trim().length > 0) return options.defaultCwd
    return process.cwd()
  }

  const registry = createSkillsRegistry({
    ...options,
    defaultCwd: options.defaultCwd ?? resolveFallbackCwd()
  })

  if (options.onSkillsChanged) {
    registry.onChanged(options.onSkillsChanged)
  }

  const list = (input: SkillsListInput = {}): SkillsListResult =>
    registry.listSkills({
      ...input,
      cwd: input.cwd && input.cwd.trim().length > 0 ? input.cwd : resolveFallbackCwd()
    })

  const writeConfig = (
    input: Pick<WriteSkillConfigRuleInput, "cwd" | "scope" | "rule">
  ): WriteSkillConfigRuleResult =>
    registry.writeConfigRule({
      cwd: input.cwd && input.cwd.trim().length > 0 ? input.cwd : resolveFallbackCwd(),
      scope: input.scope,
      rule: input.rule
    })

  const setExtraRoots = (input: SetSkillExtraRootsInput): SetSkillExtraRootsResult =>
    registry.setExtraRoots({
      cwd: input.cwd && input.cwd.trim().length > 0 ? input.cwd : resolveFallbackCwd(),
      roots: input.roots
    })

  const handleInvoke = (
    method: string,
    rawParams: Record<string, unknown> = {}
  ): Record<string, unknown> => {
    if (SKILLS_LIST_METHODS.has(method)) {
      const decoded = decodeListParamsOption(rawParams)
      if (Option.isNone(decoded)) {
        return { ok: false, error: "Invalid skills/list parameters." }
      }
      const res = list(decoded.value)
      return {
        ok: true,
        skills: res.skills,
        warnings: res.warnings,
        roots: res.roots
      }
    }

    if (SKILLS_CONFIG_WRITE_METHODS.has(method)) {
      const decoded = decodeConfigWriteParamsOption(rawParams)
      if (Option.isNone(decoded)) {
        return { ok: false, error: "Invalid skills/config/write parameters." }
      }
      try {
        const res = writeConfig({
          cwd: decoded.value.cwd,
          scope: decoded.value.scope,
          rule: decoded.value.rule
        })
        return {
          ok: true,
          effectiveEnabled: res.effectiveEnabled,
          writtenPath: res.writtenPath
        }
      } catch (err) {
        return {
          ok: false,
          error:
            err instanceof SkillConfigWriteError || err instanceof Error
              ? err.message
              : String(err)
        }
      }
    }

    if (SKILLS_EXTRA_ROOTS_SET_METHODS.has(method)) {
      const decoded = decodeExtraRootsSetParamsOption(rawParams)
      if (Option.isNone(decoded)) {
        return { ok: false, error: "Invalid skills/extraRoots/set parameters." }
      }
      const res = setExtraRoots({
        cwd: decoded.value.cwd,
        roots: decoded.value.roots
      })
      return {
        ok: true,
        roots: res.roots
      }
    }

    return { ok: false, error: `Unknown skills IPC method: ${method}` }
  }

  return {
    registry,
    list,
    writeConfig,
    setExtraRoots,
    onChanged: (listener) => registry.onChanged(listener),
    handleInvoke,
    dispose: () => registry.dispose()
  }
}

const fallbackBridgeByRuntime = new WeakMap<object, DesktopSkillsBridge>()

function getOrCreateRuntimeSkillsBridge(ctx: IdeInvokeContext): DesktopSkillsBridge {
  const rt = ctx.ensureRuntime()
  if (rt.skillsBridge) {
    return rt.skillsBridge
  }
  const existing = fallbackBridgeByRuntime.get(rt as object)
  if (existing) {
    return existing
  }
  const created = createDesktopSkillsBridge({
    getDefaultCwd: () => rt.activeCwd || process.cwd(),
    onSkillsChanged: (event) => {
      ctx.pushIdeEventToWeb({
        kind: DESKTOP_SKILLS_CHANNELS.changed,
        method: ACP_SKILLS_METHODS.changed,
        ...event
      })
    }
  })
  fallbackBridgeByRuntime.set(rt as object, created)
  return created
}

export async function handleSkillsIdeInvoke(
  ctx: IdeInvokeContext,
  method: string,
  params: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const bridge = getOrCreateRuntimeSkillsBridge(ctx)
  return bridge.handleInvoke(method, params)
}

export interface IpcMainHandleRegistrar {
  readonly removeHandler: (channel: string) => void
  readonly handle: (
    channel: string,
    listener: (event: IpcSenderEventLike, payload?: unknown) => Promise<Record<string, unknown>> | Record<string, unknown>
  ) => void
}

/**
 * Register trusted Electron `ipcMain.handle` listeners for `skills:list`,
 * `skills:config:write`, and `skills:extraRoots:set`.
 */
export function registerDesktopSkillsIpcHandlers(
  ipcMainLike: IpcMainHandleRegistrar,
  deps: {
    readonly getBridge: () => DesktopSkillsBridge
    readonly onUntrustedSender?: ((channel: string, senderUrl: string | null | undefined) => void) | undefined
  }
): () => void {
  const channels = [
    DESKTOP_SKILLS_CHANNELS.list,
    DESKTOP_SKILLS_CHANNELS.configWrite,
    DESKTOP_SKILLS_CHANNELS.extraRootsSet
  ] as const

  for (const channel of channels) {
    ipcMainLike.removeHandler(channel)
    ipcMainLike.handle(channel, (event, payload) => {
      if (!isTrustedIpcSender(event)) {
        deps.onUntrustedSender?.(channel, event?.senderFrame?.url)
        return { ok: false, error: "Untrusted sender." }
      }
      const params =
        typeof payload === "object" && payload !== null && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)
          : {}
      return deps.getBridge().handleInvoke(channel, params)
    })
  }

  return () => {
    for (const channel of channels) {
      ipcMainLike.removeHandler(channel)
    }
  }
}
