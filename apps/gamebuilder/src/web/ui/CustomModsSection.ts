/**
 * Concise Darklit custom content & sandboxed mods section mounted inside `HudApp`.
 * Uses only `--oa-*` Darklit tokens via existing `.gb-*` classes and `RingGlyph`.
 */

import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { RingGlyph } from "@openagentsinc/ui"
import {
  MOD_API_VERSION,
  validateModScriptSource,
  type CustomAssetRef,
  type ModPack,
  type ModScriptManifest,
  type WorldSnapshot
} from "@openagentsinc/worlds"
import { defaultGameBuilderHttpBoundary } from "../http-client.ts"

export interface CustomContentApiResult {
  readonly ok: boolean
  readonly error?: string | undefined
  readonly notice?: string | undefined
  readonly snapshot?: WorldSnapshot | undefined
}

export const DEFAULT_CUSTOM_MOD_SCRIPT = [
  "function onChatTrigger(api, event) {",
  '  api.emitNotice("Mod: " + api.getSeed());',
  '  api.spawnPiece({ kind: "beacon", x: 4, y: 0, z: 4 });',
  "}"
].join("\n")

export const uploadCustomGlbAssetApi = async (
  worldId: string,
  actorId: string,
  file: File
): Promise<CustomContentApiResult> => {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const params = new URLSearchParams({
      name: file.name || "custom.glb",
      kind: "glb",
      audioProvenance: "mod-unverified"
    })
    const res = await defaultGameBuilderHttpBoundary.fetch(
      `/api/worlds/${encodeURIComponent(worldId)}/content/assets?${params.toString()}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "model/gltf-binary",
          "X-Actor-Id": actorId
        },
        body: bytes,
        timeoutMs: 15_000
      }
    )
    const data = (await res.json()) as {
      ok?: boolean
      error?: string
      asset?: CustomAssetRef
      snapshot?: WorldSnapshot
    }
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error ?? "Asset upload failed" }
    }
    return {
      ok: true,
      notice: `Uploaded ${data.asset?.name ?? file.name}`,
      snapshot: data.snapshot
    }
  } catch {
    return { ok: false, error: "Could not upload asset" }
  }
}

export const uploadCustomModPackApi = async (
  worldId: string,
  actorId: string,
  name: string,
  gravity: number
): Promise<CustomContentApiResult> => {
  const cleanName = name.trim() || "Custom Pack"
  const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "custom-pack"
  const safeGravity = Number.isFinite(gravity) ? Math.max(-40, Math.min(-1, gravity)) : -12
  const modPack: ModPack = {
    id: `pack-${slug.slice(0, 32)}`,
    name: cleanName.slice(0, 48),
    description: `Gravity ${safeGravity} m/s²`,
    gravity: safeGravity,
    jumpVelocity: safeGravity > -10 ? 11.2 : 8.4,
    moveSpeed: safeGravity > -10 ? 10.0 : 8.0,
    roverTint: [0.32, 0.82, 0.92, 1.0],
    skyTint: [0.08, 0.1, 0.18, 1.0],
    ambientProvenance: "procedural-synth",
    customItems: [{ itemId: "custom_core", name: "Custom Core", qty: 1 }]
  }
  try {
    const res = await defaultGameBuilderHttpBoundary.fetch(
      `/api/worlds/${encodeURIComponent(worldId)}/content/mods`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actorId, modPack, activateModPack: true }),
        timeoutMs: 10_000
      }
    )
    const data = (await res.json()) as { ok?: boolean; error?: string; snapshot?: WorldSnapshot }
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error ?? "Pack upload failed" }
    }
    return { ok: true, notice: `Enabled ${modPack.name}`, snapshot: data.snapshot }
  } catch {
    return { ok: false, error: "Could not upload pack" }
  }
}

export const uploadCustomModScriptApi = async (
  worldId: string,
  actorId: string,
  name: string,
  source: string
): Promise<CustomContentApiResult> => {
  const check = validateModScriptSource(source)
  if (!check.ok) {
    return { ok: false, error: check.errors[0] ?? "Invalid mod script" }
  }
  const cleanName = name.trim() || "World Script"
  const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "script"
  try {
    const res = await defaultGameBuilderHttpBoundary.fetch(
      `/api/worlds/${encodeURIComponent(worldId)}/content/mods`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          actorId,
          modScript: {
            modId: `mod-${slug.slice(0, 32)}`,
            name: cleanName.slice(0, 48),
            version: "1.0.0",
            apiVersion: MOD_API_VERSION,
            capabilities: ["world_read", "spawn_piece", "chat_trigger", "audio_cue"],
            source,
            enabled: true
          }
        }),
        timeoutMs: 10_000
      }
    )
    const data = (await res.json()) as { ok?: boolean; error?: string; snapshot?: WorldSnapshot }
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error ?? "Script upload failed" }
    }
    return { ok: true, notice: `Enabled ${cleanName}`, snapshot: data.snapshot }
  } catch {
    return { ok: false, error: "Could not upload script" }
  }
}

export const triggerCustomModScriptApi = async (
  worldId: string,
  modId: string,
  streamerSafeMode: boolean,
  actorId: string,
  actorName: string
): Promise<CustomContentApiResult> => {
  try {
    const res = await defaultGameBuilderHttpBoundary.fetch(
      `/api/worlds/${encodeURIComponent(worldId)}/content/mods/${encodeURIComponent(modId)}/trigger`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          hook: "onChatTrigger",
          streamerSafeMode,
          event: { actorId, actorName, text: "!mod" }
        }),
        timeoutMs: 10_000
      }
    )
    const data = (await res.json()) as {
      ok?: boolean
      error?: string
      notices?: ReadonlyArray<string>
      result?: { error?: string }
      snapshot?: WorldSnapshot
    }
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.result?.error ?? data.error ?? "Mod run failed" }
    }
    return {
      ok: true,
      notice: data.notices?.[0] ?? "Mod ran",
      snapshot: data.snapshot
    }
  } catch {
    return { ok: false, error: "Could not run mod" }
  }
}

export interface CustomModsSectionProps<Msg> {
  readonly isOnline: boolean
  readonly amAdmin: boolean
  readonly activeModPackId: string
  readonly customAssets: ReadonlyArray<CustomAssetRef>
  readonly customModPacks: ReadonlyArray<ModPack>
  readonly modScripts: ReadonlyArray<ModScriptManifest>
  readonly packNameInput: string
  readonly packGravityInput: string
  readonly scriptNameInput: string
  readonly scriptSourceInput: string
  readonly onPackName: (value: string) => Msg
  readonly onPackGravity: (value: string) => Msg
  readonly onScriptName: (value: string) => Msg
  readonly onScriptSource: (value: string) => Msg
  readonly onPickGlb: Msg
  readonly onUploadPack: Msg
  readonly onUploadScript: Msg
  readonly onSelectPack: (packId: string) => Msg
  readonly onRunScript: (modId: string) => Msg
}

const formatSize = (bytes: number): string =>
  bytes >= 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${bytes} B`

export const renderCustomModsSection = <Msg>(
  h: Html.H<Msg>,
  props: CustomModsSectionProps<Msg>
): View.Input<Msg, never> => {
  const canUpload = props.isOnline && props.amAdmin

  return h.section.class("gb-section").children(
    h.h3.class("gb-section-title").children("Custom"),

    props.customAssets.length > 0
      ? h.div.class("gb-list").children(
          props.customAssets.map((asset) =>
            h.div.key(asset.sha256).class("gb-row").children(
              RingGlyph(h, { state: "idle", settled: true, label: "Asset" }),
              h.span.class("gb-row-label").children(asset.name),
              h.span.class("gb-muted").children(
                asset.triangleCount !== undefined
                  ? `${asset.triangleCount} tri`
                  : formatSize(asset.sizeBytes)
              )
            )
          )
        )
      : null,

    props.customModPacks.length > 0
      ? h.div.class("gb-list").children(
          props.customModPacks.map((pack) => {
            const active = pack.id === props.activeModPackId
            return h.div.key(pack.id).class("gb-row").children(
              RingGlyph(
                h,
                active
                  ? { state: "semantic", tone: "ok", label: "Active" }
                  : { state: "idle", label: "Pack" }
              ),
              h.span.class("gb-row-label").children(pack.name),
              props.amAdmin && !active
                ? h.button
                    .class("gb-btn")
                    .attrs({ type: "button" })
                    .on("click", props.onSelectPack(pack.id))
                    .children("Use")
                : h.span.class("gb-muted").children(active ? "Active" : "Pack")
            )
          })
        )
      : null,

    props.modScripts.length > 0
      ? h.div.class("gb-list").children(
          props.modScripts.map((mod) =>
            h.div.key(mod.modId).class("gb-row").children(
              RingGlyph(
                h,
                mod.enabled
                  ? { state: "semantic", tone: "ok", label: "Enabled" }
                  : { state: "idle", label: "Paused" }
              ),
              h.span.class("gb-row-label").children(mod.name),
              h.span.class("gb-muted").children(`v${mod.apiVersion}`),
              props.isOnline && mod.enabled
                ? h.button
                    .class("gb-btn")
                    .attrs({ type: "button" })
                    .on("click", props.onRunScript(mod.modId))
                    .children("Run")
                : null
            )
          )
        )
      : null,

    !props.isOnline
      ? h.div.class("gb-empty").children(
          RingGlyph(h, { decorative: true, state: "idle" }),
          h.span("Share world to add mods")
        )
      : null,

    canUpload
      ? h.div.class("gb-fields").children(
          h.button
            .class("gb-btn")
            .attrs({ type: "button" })
            .on("click", props.onPickGlb)
            .children("Upload asset")
        )
      : null,

    canUpload
      ? h.div.class("gb-fields").children(
          h.input
            .class("gb-input")
            .attrs({ placeholder: "Pack name", "aria-label": "Custom pack name" })
            .value(props.packNameInput)
            .on("input", ({ value }) => props.onPackName(value)),
          h.input
            .class("gb-input")
            .attrs({ type: "number", placeholder: "-9", "aria-label": "Gravity" })
            .value(props.packGravityInput)
            .on("input", ({ value }) => props.onPackGravity(value)),
          h.button
            .class("gb-btn")
            .attrs({ type: "button" })
            .on("click", props.onUploadPack)
            .children("Add pack")
        )
      : null,

    canUpload
      ? h.div.class("gb-fields").children(
          h.input
            .class("gb-input")
            .attrs({ placeholder: "Script name", "aria-label": "Mod script name" })
            .value(props.scriptNameInput)
            .on("input", ({ value }) => props.onScriptName(value)),
          h.button
            .class("gb-btn")
            .attrs({ type: "button" })
            .on("click", props.onUploadScript)
            .children("Add script")
        )
      : null,

    canUpload
      ? h.div.class("gb-fields").children(
          h.input
            .class("gb-input")
            .attrs({ placeholder: "Mod script source", "aria-label": "Mod script source" })
            .value(props.scriptSourceInput)
            .on("input", ({ value }) => props.onScriptSource(value))
        )
      : null
  )
}
