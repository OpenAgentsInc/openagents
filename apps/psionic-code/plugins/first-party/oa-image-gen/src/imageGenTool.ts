/**
 * First-party `psionic/oa-image-gen` confined Effect v4 `WorkspaceTool` adapter (`generate_image`).
 *
 * Routes outbound image generation strictly through `ModWorkerSupervisor` -> `OpaqueHandleTable`
 * (`http:handle:*`) -> `LastHopCredentialProxy` (`/mcp/up/psionic/oa-image-gen` with
 * `SessionCredentialVaultManager` `⟦secret:<nonce>:...⟧` header injection; `0` raw `cloudAuth`
 * tokens in guest, `0` discarded 1px stubs, and `0` `node:fs` / `fetch` / `process` imports).
 */
import crypto from "node:crypto"
import path from "node:path"
import type { ModWorkerSupervisor } from "@openagentsinc/agent/plugin/modWorker.ts"
import {
  createOpaqueHandleTable,
  OpaqueCapabilityError,
  type OpaqueHandleTable,
  type OpaqueHandleTableOptions
} from "@openagentsinc/agent/plugin/opaqueHandles.ts"
import { syncNodeFileSystem } from "@openagentsinc/agent/syncPersistenceLayer.ts"
import { writeBufferAtomicallySync } from "@openagentsinc/agent/tools/workspace/fileToolsHelpers.ts"
import {
  canonicalizeExistingOrMissingRoot,
  isPathInsideCanonicalRoot,
  resolveAllowedRootsList
} from "@openagentsinc/agent/tools/workspace/pathConfinement.ts"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { cloudCapabilities } from "#capabilities/cloud"
import type { SessionCredentialVaultManager } from "../../../../src/plugins/sessionCredentialVault.ts"
import type {
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "../../../../src/tools/workspaceTools.ts"
import {
  ASPECT_RATIOS,
  detectImageMimeTypeFromBytes,
  extForImageMime,
  GENERATE_IMAGE_TOOL_NAME,
  GenerateImageInputJsonSchema,
  GenerateImageInputSchema,
  IMAGE_SIZES,
  inspectImageDimensions,
  MAX_GENERATE_IMAGE_COUNT,
  MAX_GENERATE_IMAGE_PROMPT_CHARS,
  MAX_GENERATE_IMAGE_REFERENCES,
  MAX_REFERENCE_FILE_BYTES,
  slugifyImagePrompt,
  type GenerateImageToolInput
} from "./imageGenCore.ts"

export type ScopedImageHandleRunner = <A, E>(
  options: OpaqueHandleTableOptions,
  use: (handles: OpaqueHandleTable) => Effect.Effect<A, E>
) => Effect.Effect<A, E>

export interface CreateImageGenToolOptions {
  readonly getCloudAuth?:
    | (() => Parameters<typeof cloudCapabilities.generateImage>[0]["cloudAuth"])
    | undefined
  readonly getHomeDir?: (() => string | undefined) | undefined
  readonly getFetchImpl?:
    | (() => Parameters<typeof cloudCapabilities.generateImage>[0]["fetchImpl"])
    | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly invokeViaModWorker?: (() => Promise<ModWorkerSupervisor>) | undefined
  readonly credentialVault?: SessionCredentialVaultManager | undefined
  readonly withScopedHandleTable?: ScopedImageHandleRunner | undefined
  readonly defaultOutputDirRel?: string | undefined
  readonly onInvoked?: (() => void) | undefined
}

export function resolveConfinedWorkspacePath(
  rawPath: string,
  cwd: string,
  allowedRoots: ReadonlyArray<string> = []
):
  | { readonly ok: true; readonly absPath: string; readonly relDisplay: string }
  | { readonly ok: false; readonly error: string } {
  const trimmed = rawPath.trim()
  if (!trimmed) return { ok: false, error: "Path must not be empty." }
  if (trimmed.includes("\0")) return { ok: false, error: "Path must not contain NUL bytes." }
  if (path.isAbsolute(trimmed)) {
    return {
      ok: false,
      error: `Path '${trimmed}' must be workspace-relative (absolute paths outside workspace are rejected).`
    }
  }
  if (trimmed.split(/[\\/]+/).includes("..")) {
    return { ok: false, error: `Path '${trimmed}' escapes workspace via '..' traversal.` }
  }
  const canonicalTarget = canonicalizeExistingOrMissingRoot(path.resolve(cwd, trimmed))
  const roots = [cwd, ...allowedRoots].map((r) => canonicalizeExistingOrMissingRoot(path.resolve(r)))
  if (!roots.some((root) => isPathInsideCanonicalRoot(canonicalTarget, root))) {
    return {
      ok: false,
      error: `Path '${trimmed}' resolves outside the active workspace (${cwd}).`
    }
  }
  const relDisplay =
    path.relative(roots[0]!, canonicalTarget).replace(/\\/g, "/") || path.basename(canonicalTarget)
  return { ok: true, absPath: canonicalTarget, relDisplay }
}

export function validateGenerateImageToolInput(
  rawInput: unknown,
  ctx: Pick<WorkspaceToolContext, "cwd" | "allowedRoots">
):
  | { readonly ok: true; readonly value: GenerateImageToolInput }
  | { readonly ok: false; readonly error: string } {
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
  if (!prompt) return { ok: false, error: "generate_image requires a non-empty 'prompt'." }
  if (prompt.length > MAX_GENERATE_IMAGE_PROMPT_CHARS) {
    return {
      ok: false,
      error: `generate_image 'prompt' exceeds ${MAX_GENERATE_IMAGE_PROMPT_CHARS} characters (received ${prompt.length}).`
    }
  }
  if (
    v.count !== undefined &&
    (!Number.isInteger(v.count) || v.count < 1 || v.count > MAX_GENERATE_IMAGE_COUNT)
  ) {
    return {
      ok: false,
      error: `generate_image 'count' must be an integer between 1 and ${MAX_GENERATE_IMAGE_COUNT}.`
    }
  }
  const allowedRoots = resolveAllowedRootsList(ctx.allowedRoots)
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

function buildDefaultGeneratedRelPath(
  prompt: string,
  ext: string,
  defaultOutputDirRel: string
): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")
  const slug = slugifyImagePrompt(prompt)
  const suffix = crypto.randomBytes(2).toString("hex")
  return path.posix.join(defaultOutputDirRel, `${stamp}-${slug}-${suffix}${ext}`)
}

export function createImageGenWorkspaceTool(options?: CreateImageGenToolOptions): WorkspaceTool {
  return {
    name: GENERATE_IMAGE_TOOL_NAME,
    description:
      "Generate or edit images in the workspace (supports text-to-image, reference-image editing, aspect ratios, 512/1K/2K/4K resolution tiers, and USD Cloud Credits cost/balance reporting).",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "Detailed image generation or editing prompt (max 4,000 chars)."
        },
        output_path: { type: "string", description: "Optional workspace-relative output file path." },
        model: { type: "string", description: "Optional image model ID." },
        aspect_ratio: { type: "string", enum: [...ASPECT_RATIOS] },
        size: { type: "string", enum: [...IMAGE_SIZES] },
        count: { type: "number", description: "Number of images to generate (1..4, default 1)." },
        reference_images: { type: "array", items: { type: "string" } }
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
      const d = Schema.decodeOption(GenerateImageInputJsonSchema)(rawArgs.trim() || "{}")
      if (Option.isSome(d)) {
        const target = d.value.output_path?.trim()
        const short = d.value.prompt.trim().slice(0, 44)
        return target ? `${target} · "${short}"` : `"${short}"`
      }
      return "image"
    },
    executeRaw: (rawArgs, ctx): Effect.Effect<WorkspaceToolOutput> =>
      Effect.gen(function* () {
        const parsedExit = yield* Effect.result(
          Effect.try({
            try: () => JSON.parse(rawArgs.trim() || "{}") as unknown,
            catch: (err) => (err instanceof Error ? err.message : String(err))
          })
        )
        if (parsedExit._tag === "Failure") {
          return {
            ok: false,
            content: `Error: malformed JSON arguments for generate_image: ${parsedExit.failure}`,
            preview: "invalid json"
          }
        }
        const checked = validateGenerateImageToolInput(parsedExit.success, ctx)
        if (!checked.ok) {
          return { ok: false, content: `Error: ${checked.error}`, preview: "invalid input" }
        }
        const input = checked.value
        const allowedRoots = resolveAllowedRootsList(ctx.allowedRoots)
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
          const statRes = yield* Effect.result(syncNodeFileSystem.stat(resolvedRef.absPath))
          if (statRes._tag === "Failure") {
            return {
              ok: false,
              content: `Error: reference image '${refRel}' does not exist or is unreadable.`,
              preview: "missing reference image"
            }
          }
          if (statRes.success.type !== "File") {
            return {
              ok: false,
              content: `Error: reference image '${refRel}' is not a regular file.`,
              preview: "invalid reference image"
            }
          }
          const refSize = Number(statRes.success.size)
          if (refSize === 0 || refSize > MAX_REFERENCE_FILE_BYTES) {
            return {
              ok: false,
              content: `Error: reference image '${refRel}' must be between 1 byte and 6 MiB (got ${refSize} bytes).`,
              preview: "reference image size error"
            }
          }
          const rawBytesRes = yield* Effect.result(syncNodeFileSystem.readFile(resolvedRef.absPath))
          if (rawBytesRes._tag === "Failure") {
            return {
              ok: false,
              content: `Error: reference image '${refRel}' could not be read.`,
              preview: "unreadable reference image"
            }
          }
          const rawBuf = Buffer.from(rawBytesRes.success)
          const mimeType = detectImageMimeTypeFromBytes(resolvedRef.absPath, rawBuf)
          if (!mimeType) {
            return {
              ok: false,
              content: `Error: reference image '${refRel}' has unsupported format; expected PNG, JPEG, or WebP.`,
              preview: "unsupported reference mime"
            }
          }
          encodedReferences.push({ data: rawBuf.toString("base64"), mimeType })
        }

        const count = input.count ?? 1
        const prep = yield* Effect.promise(() =>
          cloudCapabilities.prepareImageGenLastHop({
            cloudAuth: options?.getCloudAuth?.(),
            homeDir: options?.getHomeDir?.(),
            fetchImpl: options?.getFetchImpl?.(),
            env: options?.env,
            signal: ctx.signal,
            workspaceRoot: ctx.cwd,
            credentialVault: options?.credentialVault,
            invokeViaModWorker: options?.invokeViaModWorker
          })
        )
        if (!prep.ok) {
          return {
            ok: false,
            content: prep.error,
            preview: prep.code === "insufficient_credits" ? "402 insufficient credits" : prep.code
          }
        }

        const idempotencyKey = `psicode-img-${crypto.randomUUID()}`
        const handleTableOptions: OpaqueHandleTableOptions = {
          workspaceRoot: ctx.cwd,
          allowedHosts: ["127.0.0.1"],
          httpTransport: (req) =>
            Effect.tryPromise({
              try: () =>
                prep.dispatchLoopbackHttp({
                  url: req.url,
                  method: req.method,
                  headers: req.headers,
                  ...(req.body !== undefined ? { body: req.body } : {})
                }),
              catch: (err) =>
                new OpaqueCapabilityError({
                  code: "execution_failed",
                  capabilityKey: "psionic/oa-image-gen:http",
                  message: err instanceof Error ? err.message : String(err)
                })
            })
        }

        const runWithHandles = <A, E>(
          use: (handles: OpaqueHandleTable) => Effect.Effect<A, E>
        ): Effect.Effect<A, E> => {
          if (options?.withScopedHandleTable) {
            return options.withScopedHandleTable(handleTableOptions, use)
          }
          return Effect.suspend(() => {
            const handles = createOpaqueHandleTable(handleTableOptions)
            return use(handles).pipe(
              Effect.ensuring(Effect.sync(() => handles.revokeAll("scope_closed")))
            )
          })
        }

        const modExit = yield* Effect.result(
          runWithHandles((handles) =>
            handles
              .mintHttpHandle({
                origin: prep.proxyOrigin,
                allowedMethods: ["POST"],
                pluginId: "psionic/oa-image-gen"
              })
              .pipe(
                Effect.flatMap((httpDesc) =>
                  prep.supervisor.invokeModToolEffect({
                    pluginId: "psionic/oa-image-gen",
                    toolName: GENERATE_IMAGE_TOOL_NAME,
                    args: {
                      prompt: input.prompt.trim(),
                      ...(input.output_path?.trim() ? { output_path: input.output_path.trim() } : {}),
                      ...(input.model?.trim() ? { model: input.model.trim() } : {}),
                      ...(input.aspect_ratio ? { aspect_ratio: input.aspect_ratio } : {}),
                      ...(input.size ? { size: input.size } : {}),
                      count,
                      ...(encodedReferences.length > 0
                        ? { encodedReferenceImages: encodedReferences }
                        : {}),
                      idempotencyKey,
                      httpHandleId: httpDesc.handleId,
                      authPlaceholder: prep.authPlaceholder,
                      returnStructuredHttpError: true
                    },
                    handles
                  })
                )
              )
          ).pipe(Effect.ensuring(Effect.promise(() => prep.cleanup())))
        )

        if (modExit._tag === "Failure") {
          return {
            ok: false,
            content: `Error: ${modExit.failure.message}`,
            preview: "execution failed"
          }
        }

        const modRes = modExit.success as {
          readonly ok?: boolean
          readonly status?: number
          readonly body?: string
          readonly model?: string
          readonly costUsdMicros?: number
          readonly balanceUsdMicros?: number
          readonly costUsd?: string
          readonly balanceUsd?: string
          readonly images?: ReadonlyArray<{
            readonly b64Json: string
            readonly mimeType: "image/png" | "image/jpeg" | "image/webp"
          }>
        }

        if (modRes.ok === false) {
          const errOut = prep.formatGatewayError(modRes.status ?? 502, modRes.body ?? "")
          return {
            ok: false,
            content: errOut.error,
            preview:
              errOut.code === "insufficient_credits" ? "402 insufficient credits" : errOut.code
          }
        }

        const rawImages = modRes.images ?? []
        if (rawImages.length === 0) {
          return {
            ok: false,
            content: "Gateway completed without returning any image data.",
            preview: "empty_images"
          }
        }
        const usdFormatted = prep.formatUsdAmounts({
          costUsdMicros: modRes.costUsdMicros ?? 0,
          balanceUsdMicros: modRes.balanceUsdMicros,
          rawCostUsd: modRes.costUsd,
          rawBalanceUsd: modRes.balanceUsd
        })
        const res = {
          model: modRes.model ?? input.model?.trim() ?? "google/imagen-4.0-generate-001",
          images: rawImages,
          costUsd: usdFormatted.costUsd,
          balanceUsd: usdFormatted.balanceUsd
        }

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

        const primaryExt = extForImageMime(decodedBuffers[0]!.mimeType)
        const defaultSubdir = options?.defaultOutputDirRel ?? "generated-images"
        const requestedRel =
          input.output_path && input.output_path.trim().length > 0
            ? input.output_path.trim()
            : buildDefaultGeneratedRelPath(input.prompt, primaryExt, defaultSubdir)
        const basePathCheck = resolveConfinedWorkspacePath(requestedRel, ctx.cwd, allowedRoots)
        if (!basePathCheck.ok) {
          return { ok: false, content: `Error: ${basePathCheck.error}`, preview: "invalid output path" }
        }

        const savedEntries: Array<{
          readonly relPath: string
          readonly absPath: string
          readonly mimeType: string
          readonly byteLength: number
          readonly dimensions: { readonly width: number; readonly height: number } | null
        }> = []
        const cwdReal = canonicalizeExistingOrMissingRoot(ctx.cwd)

        const writeExit = yield* Effect.result(
          Effect.gen(function* () {
            for (let i = 0; i < decodedBuffers.length; i += 1) {
              const item = decodedBuffers[i]!
              const parsed = path.parse(basePathCheck.absPath)
              const canonicalExt = extForImageMime(item.mimeType)
              const lowerExt = parsed.ext.toLowerCase()
              const matchesMime =
                (item.mimeType === "image/png" && lowerExt === ".png") ||
                (item.mimeType === "image/jpeg" && (lowerExt === ".jpg" || lowerExt === ".jpeg")) ||
                (item.mimeType === "image/webp" && lowerExt === ".webp")
              const ext = matchesMime ? parsed.ext : canonicalExt
              const targetAbs =
                decodedBuffers.length <= 1
                  ? path.join(parsed.dir, `${parsed.name}${ext}`)
                  : path.join(parsed.dir, `${parsed.name}-${i + 1}${ext}`)
              const relFromCwd = path.relative(cwdReal, targetAbs).replace(/\\/g, "/")
              const recheck = resolveConfinedWorkspacePath(relFromCwd, cwdReal, allowedRoots)
              if (!recheck.ok) {
                return yield* Effect.fail({
                  _tag: "ImageWriteError" as const,
                  message: recheck.error
                })
              }
              yield* syncNodeFileSystem
                .makeDirectory(path.dirname(recheck.absPath), { recursive: true })
                .pipe(
                  Effect.mapError((e) => ({
                    _tag: "ImageWriteError" as const,
                    message: e.message
                  }))
                )
              yield* Effect.try({
                try: () => writeBufferAtomicallySync(recheck.absPath, item.bytes),
                catch: (err) => ({
                  _tag: "ImageWriteError" as const,
                  message: err instanceof Error ? err.message : String(err)
                })
              })
              savedEntries.push({
                relPath: recheck.relDisplay,
                absPath: recheck.absPath,
                mimeType: item.mimeType,
                byteLength: item.bytes.byteLength,
                dimensions: item.dimensions
              })
            }
          })
        )

        if (writeExit._tag === "Failure") {
          for (const written of savedEntries) {
            yield* Effect.ignore(syncNodeFileSystem.remove(written.absPath))
          }
          return {
            ok: false,
            content: `Error writing generated image to workspace: ${writeExit.failure.message}`,
            preview: "write error"
          }
        }

        options?.onInvoked?.()
        const balancePart =
          res.balanceUsd !== undefined ? ` · Remaining balance: ${res.balanceUsd} USD` : ""
        const lines: Array<string> = [
          `Generated ${savedEntries.length} ${savedEntries.length === 1 ? "image" : "images"} with ${res.model}`,
          `Cost: ${res.costUsd} USD${balancePart}`
        ]
        for (const entry of savedEntries) {
          const dimStr = entry.dimensions ? `, ${entry.dimensions.width}x${entry.dimensions.height}` : ""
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
