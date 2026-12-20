/**
 * Layer 3 — Deferred `generate_image` WorkspaceTool (`#14911`).
 *
 * Purity boundary (`verify-local-bundle.ts`):
 * - Zero direct cloud auth or `openagents.com/api` URL strings live in this module.
 * - All network execution delegates strictly through `cloudCapabilities.generateImage(...)`
 *   (`#capabilities/cloud`), which resolves to `cloud.disabled.ts` in `local-psionic` v0.2
 *   and `cloud.live.ts` (`src/chat/imageGenCloud.ts`) in cloud builds.
 * - Enforces strict workspace path confinement (`cwd` + `allowedRoots`), symlink-escape
 *   rejection, reference-image validation (`<= 4` files, `image/png|jpeg|webp`), atomic
 *   temp-file writes (zero corrupt/partial files on error), and USD-only credit reporting.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { cloudCapabilities } from "#capabilities/cloud"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type {
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "./workspaceTools.ts"

export const GENERATE_IMAGE_TOOL_NAME = "generate_image" as const
export const MAX_GENERATE_IMAGE_PROMPT_CHARS = 4_000 as const
export const MAX_GENERATE_IMAGE_COUNT = 4 as const
export const MAX_GENERATE_IMAGE_REFERENCES = 4 as const
const MAX_REFERENCE_FILE_BYTES = 6 * 1024 * 1024 // 6 MiB binary (~8 MiB base64)

const ASPECT_RATIOS = ["1:1", "3:4", "4:3", "9:16", "16:9"] as const
const IMAGE_SIZES = ["512", "1K", "2K", "4K"] as const

export const GenerateImageInputSchema = Schema.Struct({
  prompt: Schema.String,
  output_path: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  aspect_ratio: Schema.optionalKey(Schema.Literals(ASPECT_RATIOS)),
  size: Schema.optionalKey(Schema.Literals(IMAGE_SIZES)),
  count: Schema.optionalKey(Schema.Number),
  reference_images: Schema.optionalKey(Schema.Array(Schema.String))
})

export type GenerateImageToolInput = typeof GenerateImageInputSchema.Type

const GenerateImageInputJsonSchema = Schema.fromJsonString(GenerateImageInputSchema)

export interface CreateImageGenToolOptions {
  readonly getCloudAuth?: (() => OpenAgentsStoredAuth | undefined) | undefined
  readonly getHomeDir?: (() => string | undefined) | undefined
  readonly getFetchImpl?: (() => typeof fetch | undefined) | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

const canonicalizeExistingAncestor = (targetPath: string): string => {
  let cursor = path.resolve(targetPath)
  const suffixParts: Array<string> = []
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor)
    if (parent === cursor) break
    suffixParts.unshift(path.basename(cursor))
    cursor = parent
  }
  let realBase = cursor
  try {
    realBase = fs.realpathSync(cursor)
  } catch {
    realBase = cursor
  }
  return suffixParts.length > 0 ? path.join(realBase, ...suffixParts) : realBase
}

const isWithinRoot = (candidateReal: string, rootReal: string): boolean => {
  const rel = path.relative(rootReal, candidateReal)
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
}

export function resolveConfinedWorkspacePath(
  rawPath: string,
  cwd: string,
  allowedRoots: ReadonlyArray<string> = []
): { readonly ok: true; readonly absPath: string; readonly relDisplay: string } | { readonly ok: false; readonly error: string } {
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) {
    return { ok: false, error: "Path must not be empty." }
  }
  if (trimmed.includes("\0")) {
    return { ok: false, error: "Path must not contain NUL bytes." }
  }
  if (path.isAbsolute(trimmed)) {
    return {
      ok: false,
      error: `Path '${trimmed}' must be workspace-relative (absolute paths outside workspace are rejected).`
    }
  }
  const normalizedSegments = trimmed.split(/[\\/]+/)
  if (normalizedSegments.includes("..")) {
    return {
      ok: false,
      error: `Path '${trimmed}' escapes workspace via '..' traversal.`
    }
  }

  const resolvedAbs = path.resolve(cwd, trimmed)
  const canonicalTarget = canonicalizeExistingAncestor(resolvedAbs)
  const roots = [cwd, ...allowedRoots].map((r) => {
    try {
      return fs.realpathSync(path.resolve(r))
    } catch {
      return path.resolve(r)
    }
  })

  if (!roots.some((root) => isWithinRoot(canonicalTarget, root))) {
    return {
      ok: false,
      error: `Path '${trimmed}' resolves outside the active workspace (${cwd}).`
    }
  }

  const cwdReal = roots[0]!
  const relDisplay = path.relative(cwdReal, canonicalTarget).replace(/\\/g, "/") || path.basename(canonicalTarget)
  return { ok: true, absPath: canonicalTarget, relDisplay }
}

const slugifyPrompt = (prompt: string): string => {
  const slug = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36)
  return slug.length > 0 ? slug : "image"
}

const extForMime = (mime: "image/png" | "image/jpeg" | "image/webp"): string =>
  mime === "image/jpeg" ? ".jpg" : mime === "image/webp" ? ".webp" : ".png"

const buildDefaultOutputRelPath = (
  prompt: string,
  ext: string,
  cwd: string
): string => {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z")
  const baseSlug = slugifyPrompt(prompt)
  const dirRel = path.posix.join(".openagents", "generated-images")
  const candidate = path.posix.join(dirRel, `${stamp}-${baseSlug}${ext}`)
  if (!fs.existsSync(path.resolve(cwd, candidate))) {
    return candidate
  }
  const suffix = crypto.randomBytes(3).toString("hex")
  return path.posix.join(dirRel, `${stamp}-${baseSlug}-${suffix}${ext}`)
}

const buildSuffixedPath = (
  baseAbsPath: string,
  index: number,
  total: number,
  actualMime: "image/png" | "image/jpeg" | "image/webp"
): string => {
  const parsed = path.parse(baseAbsPath)
  const canonicalExt = extForMime(actualMime)
  const lowerExt = parsed.ext.toLowerCase()
  const matchesMime =
    (actualMime === "image/png" && lowerExt === ".png") ||
    (actualMime === "image/jpeg" && (lowerExt === ".jpg" || lowerExt === ".jpeg")) ||
    (actualMime === "image/webp" && lowerExt === ".webp")
  const desiredExt = matchesMime ? parsed.ext : canonicalExt
  if (total <= 1) {
    return path.join(parsed.dir, `${parsed.name}${desiredExt}`)
  }
  return path.join(parsed.dir, `${parsed.name}-${index + 1}${desiredExt}`)
}

const detectReferenceMimeType = (
  filePath: string,
  bytes: Buffer
): "image/png" | "image/jpeg" | "image/webp" | null => {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png"
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg"
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp"
  }
  const ext = path.extname(filePath).toLowerCase()
  if (ext === ".png") return "image/png"
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg"
  if (ext === ".webp") return "image/webp"
  return null
}

export const inspectImageDimensions = (
  bytes: Buffer
): { readonly width: number; readonly height: number } | null => {
  // PNG IHDR (offset 16..24)
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const width = bytes.readUInt32BE(16)
    const height = bytes.readUInt32BE(20)
    if (width > 0 && height > 0) return { width, height }
  }
  // JPEG SOF0/SOF2 marker scan
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1
        continue
      }
      const marker = bytes[offset + 1]!
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        const height = bytes.readUInt16BE(offset + 5)
        const width = bytes.readUInt16BE(offset + 7)
        if (width > 0 && height > 0) return { width, height }
        break
      }
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x00) {
        offset += 2
        continue
      }
      const segLen = bytes.readUInt16BE(offset + 2)
      if (segLen < 2) break
      offset += 2 + segLen
    }
  }
  return null
}

const writeBufferAtomically = (absTargetPath: string, bytes: Buffer): void => {
  const dir = path.dirname(absTargetPath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(
    dir,
    `.tmp-${path.basename(absTargetPath)}-${crypto.randomBytes(4).toString("hex")}`
  )
  try {
    fs.writeFileSync(tmpPath, bytes)
    fs.renameSync(tmpPath, absTargetPath)
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath)
    } catch {
      // best-effort temp cleanup
    }
    throw err
  }
}

const resolveAllowedRoots = (
  opt: WorkspaceToolContext["allowedRoots"] | undefined
): ReadonlyArray<string> => (!opt ? [] : typeof opt === "function" ? opt() : opt)

export function validateGenerateImageToolInput(
  rawInput: unknown,
  ctx: Pick<WorkspaceToolContext, "cwd" | "allowedRoots">
): { readonly ok: true; readonly value: GenerateImageToolInput } | { readonly ok: false; readonly error: string } {
  const decoded = Schema.decodeUnknownOption(GenerateImageInputSchema)(rawInput)
  if (Option.isNone(decoded)) {
    return {
      ok: false,
      error:
        "Invalid arguments for generate_image: expected { prompt: string, output_path?: string, model?: string, aspect_ratio?: '1:1'|'3:4'|'4:3'|'9:16'|'16:9', size?: '512'|'1K'|'2K'|'4K', count?: 1..4, reference_images?: string[] }."
    }
  }
  const v = decoded.value
  const prompt = v.prompt.trim()
  if (prompt.length === 0) {
    return { ok: false, error: "generate_image requires a non-empty 'prompt'." }
  }
  if (prompt.length > MAX_GENERATE_IMAGE_PROMPT_CHARS) {
    return {
      ok: false,
      error: `generate_image 'prompt' exceeds ${MAX_GENERATE_IMAGE_PROMPT_CHARS} characters (received ${prompt.length}).`
    }
  }
  if (v.count !== undefined && (!Number.isInteger(v.count) || v.count < 1 || v.count > MAX_GENERATE_IMAGE_COUNT)) {
    return {
      ok: false,
      error: `generate_image 'count' must be an integer between 1 and ${MAX_GENERATE_IMAGE_COUNT}.`
    }
  }
  const allowedRoots = resolveAllowedRoots(ctx.allowedRoots)
  if (v.output_path !== undefined && v.output_path.trim().length > 0) {
    const outCheck = resolveConfinedWorkspacePath(v.output_path, ctx.cwd, allowedRoots)
    if (!outCheck.ok) return outCheck
  }
  if (v.reference_images !== undefined) {
    if (v.reference_images.length > MAX_GENERATE_IMAGE_REFERENCES) {
      return {
        ok: false,
        error: `generate_image accepts at most ${MAX_GENERATE_IMAGE_REFERENCES} reference_images.`
      }
    }
    for (const refPath of v.reference_images) {
      const refCheck = resolveConfinedWorkspacePath(refPath, ctx.cwd, allowedRoots)
      if (!refCheck.ok) return refCheck
    }
  }
  return { ok: true, value: v }
}

export function createImageGenWorkspaceTool(options?: CreateImageGenToolOptions): WorkspaceTool {
  return {
    name: GENERATE_IMAGE_TOOL_NAME,
    description:
      "Generate or edit images using Google Imagen 4 or Gemini Image models in the workspace (supports text-to-image, reference-image editing, aspect ratios, 512/1K/2K/4K resolution tiers, and USD Cloud Credits cost/balance reporting).",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "Detailed image generation or editing prompt (max 4,000 chars)."
        },
        output_path: {
          type: "string",
          description:
            "Optional workspace-relative output file path (defaults to .openagents/generated-images/<timestamp>-<slug>.png)."
        },
        model: {
          type: "string",
          description:
            "Optional image model ID (e.g. 'google/gemini-3.1-flash-image', 'google/gemini-3.1-flash-lite-image', 'google/gemini-2.5-flash-image', 'google/gemini-3-pro-image')."
        },
        aspect_ratio: {
          type: "string",
          enum: [...ASPECT_RATIOS],
          description: "Output aspect ratio ('1:1', '3:4', '4:3', '9:16', or '16:9')."
        },
        size: {
          type: "string",
          enum: [...IMAGE_SIZES],
          description: "Output resolution tier ('512', '1K', '2K', or '4K')."
        },
        count: {
          type: "number",
          description: "Number of images to generate (1..4, default 1)."
        },
        reference_images: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional up to 4 workspace-relative PNG/JPEG/WebP image paths for Gemini native image editing."
        }
      },
      required: ["prompt"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    validateInput: (input, ctx) => {
      const check = validateGenerateImageToolInput(input, ctx)
      return check.ok ? { ok: true } : { ok: false, error: check.error }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(GenerateImageInputJsonSchema)(rawArgs.trim() || "{}")
      if (Option.isSome(decoded)) {
        const v = decoded.value
        const target = v.output_path?.trim()
        const promptShort = v.prompt.trim().slice(0, 44)
        return target ? `${target} · "${promptShort}"` : `"${promptShort}"`
      }
      return "image"
    },
    executeRaw: (rawArgs, ctx): Effect.Effect<WorkspaceToolOutput> =>
      Effect.promise(async () => {
        let rawObj: unknown
        try {
          rawObj = JSON.parse(rawArgs.trim() || "{}")
        } catch (err) {
          return {
            ok: false,
            content: `Error: malformed JSON arguments for generate_image: ${err instanceof Error ? err.message : String(err)}`,
            preview: "invalid json"
          }
        }

        const checked = validateGenerateImageToolInput(rawObj, ctx)
        if (!checked.ok) {
          return {
            ok: false,
            content: `Error: ${checked.error}`,
            preview: "invalid input"
          }
        }

        const input = checked.value
        const allowedRoots = resolveAllowedRoots(ctx.allowedRoots)

        // Encode optional reference images from confined workspace paths BEFORE network call
        const encodedReferences: Array<{
          readonly data: string
          readonly mimeType: "image/png" | "image/jpeg" | "image/webp"
        }> = []
        for (const refRel of input.reference_images ?? []) {
          const resolvedRef = resolveConfinedWorkspacePath(refRel, ctx.cwd, allowedRoots)
          if (!resolvedRef.ok) {
            return {
              ok: false,
              content: `Error: ${resolvedRef.error}`,
              preview: "invalid reference path"
            }
          }
          let stat: fs.Stats
          try {
            stat = fs.statSync(resolvedRef.absPath)
          } catch {
            return {
              ok: false,
              content: `Error: reference image '${refRel}' does not exist or is unreadable.`,
              preview: "missing reference image"
            }
          }
          if (!stat.isFile()) {
            return {
              ok: false,
              content: `Error: reference image '${refRel}' is not a regular file.`,
              preview: "invalid reference image"
            }
          }
          if (stat.size === 0 || stat.size > MAX_REFERENCE_FILE_BYTES) {
            return {
              ok: false,
              content: `Error: reference image '${refRel}' must be between 1 byte and 6 MiB (got ${stat.size} bytes).`,
              preview: "reference image size error"
            }
          }
          const rawBuf = fs.readFileSync(resolvedRef.absPath)
          const mimeType = detectReferenceMimeType(resolvedRef.absPath, rawBuf)
          if (!mimeType) {
            return {
              ok: false,
              content: `Error: reference image '${refRel}' has unsupported format; expected PNG, JPEG, or WebP.`,
              preview: "unsupported reference mime"
            }
          }
          encodedReferences.push({
            data: rawBuf.toString("base64"),
            mimeType
          })
        }

        const count = input.count ?? 1
        const res = await cloudCapabilities.generateImage({
          prompt: input.prompt.trim(),
          ...(input.model?.trim() ? { model: input.model.trim() } : {}),
          ...(input.aspect_ratio ? { aspectRatio: input.aspect_ratio } : {}),
          ...(input.size ? { size: input.size } : {}),
          count,
          ...(encodedReferences.length > 0 ? { referenceImages: encodedReferences } : {}),
          cloudAuth: options?.getCloudAuth?.(),
          homeDir: options?.getHomeDir?.(),
          fetchImpl: options?.getFetchImpl?.(),
          env: options?.env,
          signal: ctx.signal
        })

        if (!res.ok) {
          return {
            ok: false,
            content: res.error,
            preview: res.code === "insufficient_credits" ? "402 insufficient credits" : res.code
          }
        }

        // Decode all returned images & verify non-empty buffers BEFORE touching disk
        const decodedBuffers: Array<{
          readonly bytes: Buffer
          readonly mimeType: "image/png" | "image/jpeg" | "image/webp"
          readonly dimensions: { readonly width: number; readonly height: number } | null
        }> = []
        for (const img of res.images) {
          const bytes = Buffer.from(img.b64Json, "base64")
          if (bytes.byteLength === 0) {
            return {
              ok: false,
              content: "Error: received empty image payload; no files were written.",
              preview: "empty image bytes"
            }
          }
          decodedBuffers.push({
            bytes,
            mimeType: img.mimeType,
            dimensions: inspectImageDimensions(bytes)
          })
        }

        const primaryExt = extForMime(decodedBuffers[0]!.mimeType)
        const requestedRel =
          input.output_path && input.output_path.trim().length > 0
            ? input.output_path.trim()
            : buildDefaultOutputRelPath(input.prompt, primaryExt, ctx.cwd)
        const basePathCheck = resolveConfinedWorkspacePath(requestedRel, ctx.cwd, allowedRoots)
        if (!basePathCheck.ok) {
          return {
            ok: false,
            content: `Error: ${basePathCheck.error}`,
            preview: "invalid output path"
          }
        }

        const savedEntries: Array<{
          readonly relPath: string
          readonly absPath: string
          readonly mimeType: string
          readonly byteLength: number
          readonly dimensions: { readonly width: number; readonly height: number } | null
        }> = []

        try {
          const cwdReal = canonicalizeExistingAncestor(ctx.cwd)
          for (let i = 0; i < decodedBuffers.length; i += 1) {
            const item = decodedBuffers[i]!
            const targetAbs = buildSuffixedPath(
              basePathCheck.absPath,
              i,
              decodedBuffers.length,
              item.mimeType
            )
            const relFromCwd = path.relative(cwdReal, targetAbs).replace(/\\/g, "/")
            const recheck = resolveConfinedWorkspacePath(relFromCwd, cwdReal, allowedRoots)
            if (!recheck.ok) {
              throw new Error(recheck.error)
            }
            writeBufferAtomically(recheck.absPath, item.bytes)
            savedEntries.push({
              relPath: recheck.relDisplay,
              absPath: recheck.absPath,
              mimeType: item.mimeType,
              byteLength: item.bytes.byteLength,
              dimensions: item.dimensions
            })
          }
        } catch (err) {
          // Roll back any written files in this batch on partial write failure
          for (const written of savedEntries) {
            try {
              if (fs.existsSync(written.absPath)) fs.unlinkSync(written.absPath)
            } catch {
              // ignore cleanup errors
            }
          }
          return {
            ok: false,
            content: `Error writing generated image to workspace: ${err instanceof Error ? err.message : String(err)}`,
            preview: "write error"
          }
        }

        const balancePart =
          res.balanceUsd !== undefined ? ` · Remaining balance: ${res.balanceUsd} USD` : ""
        const lines: Array<string> = [
          `Generated ${savedEntries.length} ${savedEntries.length === 1 ? "image" : "images"} with ${res.model}`,
          `Cost: ${res.costUsd} USD${balancePart}`
        ]
        for (const entry of savedEntries) {
          const dimStr = entry.dimensions
            ? `, ${entry.dimensions.width}x${entry.dimensions.height}`
            : ""
          lines.push(
            `- ${entry.relPath} (${entry.mimeType}${dimStr}, ${entry.byteLength.toLocaleString("en-US")} bytes)`
          )
        }

        const first = savedEntries[0]!
        return {
          ok: true,
          content: lines.join("\n"),
          preview: `Saved ${first.relPath} · ${res.costUsd}${res.balanceUsd ? ` (bal ${res.balanceUsd})` : ""}`,
          mutated: true
        }
      })
  }
}
