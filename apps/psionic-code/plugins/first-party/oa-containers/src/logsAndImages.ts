/**
 * First-party `psionic/oa-containers` plugin — Compose sibling service logs (`container_logs`)
 * and multimodal container image inspection (`read_image`).
 */
import path from "node:path"
import * as Effect from "effect/Effect"
import {
  isForbiddenTBenchContainerPath,
  resolveContainerPosixPath,
  type SessionContainerBinding
} from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import type {
  WorkspaceTool,
  WorkspaceToolImageAttachment,
  WorkspaceToolOutput
} from "../../../../src/tools/workspaceTools.ts"
import {
  execInContainer,
  parseContainerArgsRecord,
  pickContainerNum,
  pickContainerStr,
  type ContainerExecFn
} from "./paginationAndSpill.ts"

export const CONTAINER_LOGS_TOOL_NAME = "container_logs"
export const CONTAINER_LOGS_MAX_CHARS = 12_288
const CONTAINER_LOGS_DEFAULT_TAIL = 80
const CONTAINER_LOGS_MAX_TAIL = 1_000
const CONTAINER_LOGS_TIMEOUT_MS = 10_000
const SAFE_COMPOSE_SERVICE_RE = /^[A-Za-z0-9_.-]+$/
const SAFE_COMPOSE_SINCE_RE = /^[A-Za-z0-9:._+-]+$/

function capLogsTail(
  text: string,
  maxChars: number = CONTAINER_LOGS_MAX_CHARS
): {
  readonly text: string
  readonly truncated: boolean
} {
  if (text.length <= maxChars) return { text, truncated: false }
  const prefix = `[output capped at ${maxChars} bytes; showing most recent logs]\n`
  const budget = Math.max(0, maxChars - prefix.length)
  return {
    text: `${prefix}${text.slice(text.length - budget)}`,
    truncated: true
  }
}

export async function runContainerLogs(
  rawArgs: string,
  binding: SessionContainerBinding,
  execImpl: typeof execInContainer = execInContainer
): Promise<WorkspaceToolOutput> {
  if (!binding.composeProjectName || binding.composeProjectName.trim().length === 0) {
    return {
      ok: false,
      preview: "not a compose session",
      content: "container_logs is only available when a multi-container docker-compose session is active."
    }
  }

  const args = parseContainerArgsRecord(rawArgs)
  const service = pickContainerStr(args, "service")
  if (!service) {
    const known =
      binding.composeServices && binding.composeServices.length > 0
        ? ` Available services: ${binding.composeServices.join(", ")}.`
        : ""
    return {
      ok: false,
      preview: "missing service",
      content: `container_logs requires a non-empty \`service\` name.${known}`
    }
  }
  if (!SAFE_COMPOSE_SERVICE_RE.test(service)) {
    return {
      ok: false,
      preview: "invalid service",
      content: `Invalid service name "${service}". Must match ${SAFE_COMPOSE_SERVICE_RE.source}.`
    }
  }
  if (
    binding.composeServices &&
    binding.composeServices.length > 0 &&
    !binding.composeServices.includes(service)
  ) {
    return {
      ok: false,
      preview: "unknown service",
      content: `Unknown compose service "${service}". Available services: ${binding.composeServices.join(", ")}.`
    }
  }

  const rawTail = pickContainerNum(args, "tail")
  if (rawTail !== undefined && (rawTail < 1 || rawTail > CONTAINER_LOGS_MAX_TAIL)) {
    return {
      ok: false,
      preview: "invalid tail",
      content: `Invalid \`tail\` value (${rawTail}). Must be between 1 and ${CONTAINER_LOGS_MAX_TAIL}.`
    }
  }
  const tail = Math.max(
    1,
    Math.min(CONTAINER_LOGS_MAX_TAIL, Math.floor(rawTail ?? CONTAINER_LOGS_DEFAULT_TAIL))
  )

  const since = pickContainerStr(args, "since")
  if (since && !SAFE_COMPOSE_SINCE_RE.test(since)) {
    return {
      ok: false,
      preview: "invalid since",
      content: `Invalid \`since\` value "${since}". Use a relative duration like "5m" or ISO-8601 timestamp.`
    }
  }

  const composePrefix = binding.composePrefixArgs ?? ["compose"]
  const composeArgs: Array<string> = [...composePrefix, "-p", binding.composeProjectName]
  if (binding.composeFilePath) {
    composeArgs.push("--project-directory", path.dirname(binding.composeFilePath))
  }
  if (binding.composeEnvFilePath) {
    composeArgs.push("--env-file", binding.composeEnvFilePath)
  }
  if (binding.composeBaseFilePath) {
    composeArgs.push("-f", binding.composeBaseFilePath)
  }
  if (binding.composeFilePath) {
    composeArgs.push("-f", binding.composeFilePath)
  }
  composeArgs.push("logs", "--no-color", "--tail", String(tail))
  if (since) {
    composeArgs.push("--since", since)
  }
  composeArgs.push(service)

  const effectiveBinding: SessionContainerBinding =
    binding.composeBin && binding.composeBin !== binding.dockerBin
      ? { ...binding, dockerBin: binding.composeBin }
      : binding

  const res = await execImpl({
    binding: effectiveBinding,
    args: composeArgs,
    timeoutMs: CONTAINER_LOGS_TIMEOUT_MS
  })

  const stdoutText = res.stdout.toString("utf8")
  const stderrText = res.stderr
  const combined = [stdoutText, stderrText]
    .filter((s) => s.length > 0)
    .join(stdoutText.endsWith("\n") ? "" : "\n")
    .trimEnd()

  if (res.timedOut) {
    return {
      ok: false,
      preview: `timed out (${service})`,
      content: `container_logs(${service}) timed out after ${CONTAINER_LOGS_TIMEOUT_MS}ms.`
    }
  }
  if (res.exitCode !== 0) {
    const cappedErr = capLogsTail(combined || `exit ${res.exitCode}`, CONTAINER_LOGS_MAX_CHARS)
    return {
      ok: false,
      preview: `exit ${res.exitCode}`,
      content: `container_logs(${service}) failed (exit ${res.exitCode}):\n${cappedErr.text}`
    }
  }
  if (combined.length === 0) {
    return {
      ok: true,
      preview: `${service} · 0 lines`,
      content: `(no log output for service "${service}")`
    }
  }
  const capped = capLogsTail(combined, CONTAINER_LOGS_MAX_CHARS)
  const lineCount = capped.text.split(/\r?\n/).length
  return {
    ok: true,
    preview: `${service} · ${lineCount} ${lineCount === 1 ? "line" : "lines"}${capped.truncated ? " (capped)" : ""}`,
    content: capped.text
  }
}

export function createContainerLogsTool(
  getBinding: () => SessionContainerBinding | null,
  execImpl: typeof execInContainer = execInContainer
): WorkspaceTool {
  return {
    name: CONTAINER_LOGS_TOOL_NAME,
    description:
      "Read recent logs from a sibling service in the active docker-compose stack (read-only, executed via host `docker compose logs`, output capped at 12 KB).",
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => Boolean(getBinding()?.composeProjectName),
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const rec = parseContainerArgsRecord(raw)
      const svc = pickContainerStr(rec, "service")
      const tail = pickContainerNum(rec, "tail")
      const since = pickContainerStr(rec, "since")
      return [svc, tail !== undefined ? `tail=${tail}` : "", since ? `since=${since}` : ""]
        .filter(Boolean)
        .join(" ")
    },
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        service: {
          type: "string",
          description:
            "Compose service name (e.g. kafka, customer, warehouse-api, warranty-portal)."
        },
        tail: {
          type: "number",
          description: "Number of trailing log lines to fetch (default 80, max 1000)."
        },
        since: {
          type: "string",
          description: "Optional relative duration (e.g. '5m', '30s') or ISO-8601 timestamp."
        }
      },
      required: ["service"]
    },
    executeRaw: (rawArgs) => {
      const binding = getBinding()
      if (!binding || !binding.composeProjectName) {
        return Effect.succeed({
          ok: false,
          preview: "not a compose session",
          content:
            "container_logs is only available when a multi-container docker-compose session is active."
        })
      }
      return Effect.promise(() => runContainerLogs(rawArgs, binding, execImpl))
    }
  }
}

export const READ_IMAGE_TOOL_NAME = "read_image"
export const READ_IMAGE_MAX_BYTES = 4 * 1024 * 1024
export const READ_IMAGE_SUPPORTED_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif"
] as const
export type SupportedImageMimeType = (typeof READ_IMAGE_SUPPORTED_MIME_TYPES)[number]
const READ_IMAGE_TIMEOUT_MS = 15_000
const READ_IMAGE_DEFAULT_DOWNSCALE_MAX_DIM = 2048

export function detectImageMimeType(bytes: Buffer): SupportedImageMimeType | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png"
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg"
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif"
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp"
  }
  return null
}

export function readImageDimensions(
  bytes: Buffer,
  mimeType: SupportedImageMimeType
): { readonly width: number; readonly height: number } | undefined {
  if (mimeType === "image/png" && bytes.length >= 24) {
    const width = bytes.readUInt32BE(16)
    const height = bytes.readUInt32BE(20)
    if (width > 0 && height > 0) return { width, height }
  }
  if (mimeType === "image/gif" && bytes.length >= 10) {
    const width = bytes.readUInt16LE(6)
    const height = bytes.readUInt16LE(8)
    if (width > 0 && height > 0) return { width, height }
  }
  return undefined
}

interface ReadImageCropRegion {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

function parseReadImageCrop(
  rawCrop: unknown
):
  | { readonly ok: true; readonly crop: ReadImageCropRegion | undefined }
  | { readonly ok: false; readonly error: string } {
  if (rawCrop === undefined || rawCrop === null) return { ok: true, crop: undefined }
  if (typeof rawCrop !== "object" || Array.isArray(rawCrop)) {
    return { ok: false, error: "`crop` must be an object `{ x, y, width, height }`." }
  }
  const rec = rawCrop as Record<string, unknown>
  const x = pickContainerNum(rec, "x")
  const y = pickContainerNum(rec, "y")
  const width = pickContainerNum(rec, "width")
  const height = pickContainerNum(rec, "height")
  if (
    x === undefined ||
    y === undefined ||
    width === undefined ||
    height === undefined ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0
  ) {
    return {
      ok: false,
      error: "`crop` requires finite numbers with x >= 0, y >= 0, width > 0, height > 0."
    }
  }
  return {
    ok: true,
    crop: {
      x: Math.floor(x),
      y: Math.floor(y),
      width: Math.floor(width),
      height: Math.floor(height)
    }
  }
}

const CONTAINER_PIL_IMAGE_SCRIPT = [
  "import io, os, sys",
  "target = sys.argv[1]",
  "x, y, w, h = int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5])",
  "max_dim = int(sys.argv[6])",
  "max_bytes = int(sys.argv[7])",
  "if not os.path.exists(target): sys.exit(44)",
  "if os.path.isdir(target): sys.exit(45)",
  "try:",
  "    from PIL import Image",
  "except Exception:",
  "    sys.stderr.write('Pillow (PIL) is not installed in container')",
  "    sys.exit(46)",
  "img = Image.open(target)",
  "if w > 0 and h > 0:",
  "    iw, ih = img.size",
  "    if x >= iw or y >= ih:",
  "        sys.stderr.write(f'Crop origin ({x},{y}) outside image bounds ({iw}x{ih})')",
  "        sys.exit(47)",
  "    img = img.crop((x, y, min(iw, x + w), min(ih, y + h)))",
  "if max_dim > 0 and (img.width > max_dim or img.height > max_dim):",
  "    img.thumbnail((max_dim, max_dim))",
  "buf = io.BytesIO()",
  "img.save(buf, format='PNG', optimize=True)",
  "data = buf.getvalue()",
  "if len(data) > max_bytes:",
  "    for dim in (1600, 1280, 1024, 768):",
  "        tmp = img.copy()",
  "        tmp.thumbnail((dim, dim))",
  "        b2 = io.BytesIO()",
  "        tmp.convert('RGB').save(b2, format='JPEG', quality=85, optimize=True)",
  "        data = b2.getvalue()",
  "        if len(data) <= max_bytes: break",
  "sys.stdout.buffer.write(data)"
].join("\n")

export async function runContainerReadImage(
  rawArgs: string,
  binding: SessionContainerBinding,
  execImpl: ContainerExecFn = execInContainer,
  options: {
    readonly maxBytes?: number | undefined
    readonly autoDownscale?: boolean | undefined
  } = {}
): Promise<WorkspaceToolOutput> {
  const args = parseContainerArgsRecord(rawArgs)
  const rawPath = pickContainerStr(args, "path", "filePath", "file_path")
  if (!rawPath) {
    return {
      ok: false,
      preview: "missing path",
      content: "read_image requires a non-empty `path`."
    }
  }
  const target = resolveContainerPosixPath(rawPath, binding)
  if (isForbiddenTBenchContainerPath(target)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${target} is hidden during Terminal-Bench evaluation.`
    }
  }
  const parsedCrop = parseReadImageCrop(args["crop"])
  if (!parsedCrop.ok) {
    return {
      ok: false,
      preview: "invalid crop",
      content: parsedCrop.error
    }
  }
  const crop = parsedCrop.crop
  const prompt = pickContainerStr(args, "prompt")
  const maxBytes = Math.max(1, Math.floor(options.maxBytes ?? READ_IMAGE_MAX_BYTES))
  const autoDownscale = options.autoDownscale !== false
  const requestedMaxDim = pickContainerNum(args, "maxDimension")
  const maxDim =
    requestedMaxDim !== undefined && requestedMaxDim >= 32
      ? Math.min(4096, Math.floor(requestedMaxDim))
      : 0

  let imageBytes: Buffer
  let downscaledFromBytes: number | undefined

  if (crop) {
    const res = await execImpl({
      binding,
      args: [
        "exec",
        binding.containerName,
        "python3",
        "-c",
        CONTAINER_PIL_IMAGE_SCRIPT,
        target,
        String(crop.x),
        String(crop.y),
        String(crop.width),
        String(crop.height),
        String(maxDim),
        String(maxBytes)
      ],
      timeoutMs: READ_IMAGE_TIMEOUT_MS
    })
    if (res.timedOut) {
      return {
        ok: false,
        preview: "timed out",
        content: `read_image(${target}) timed out after ${READ_IMAGE_TIMEOUT_MS}ms.`
      }
    }
    if (res.exitCode === 44) {
      return {
        ok: false,
        preview: "not found",
        content: `Image file not found in container: ${target}`
      }
    }
    if (res.exitCode === 45) {
      return {
        ok: false,
        preview: "is a directory",
        content: `Path is a directory, not an image file: ${target}`
      }
    }
    if (res.exitCode !== 0) {
      return {
        ok: false,
        preview: `exit ${res.exitCode}`,
        content: `read_image(${target}) crop failed: ${res.stderr.trim() || `exit ${res.exitCode}`}`
      }
    }
    imageBytes = res.stdout
  } else {
    const res = await execImpl({
      binding,
      args: [
        "exec",
        binding.containerName,
        "/bin/sh",
        "-c",
        'if [ ! -e "$1" ]; then exit 44; elif [ -d "$1" ]; then exit 45; else cat "$1"; fi',
        "sh",
        target
      ],
      timeoutMs: READ_IMAGE_TIMEOUT_MS
    })
    if (res.timedOut) {
      return {
        ok: false,
        preview: "timed out",
        content: `read_image(${target}) timed out after ${READ_IMAGE_TIMEOUT_MS}ms.`
      }
    }
    if (res.exitCode === 44) {
      return {
        ok: false,
        preview: "not found",
        content: `Image file not found in container: ${target}`
      }
    }
    if (res.exitCode === 45) {
      return {
        ok: false,
        preview: "is a directory",
        content: `Path is a directory, not an image file: ${target}`
      }
    }
    if (res.exitCode !== 0) {
      return {
        ok: false,
        preview: `exit ${res.exitCode}`,
        content: `read_image(${target}) failed: ${res.stderr.trim() || `exit ${res.exitCode}`}`
      }
    }
    imageBytes = res.stdout
  }

  if (imageBytes.length === 0) {
    return {
      ok: false,
      preview: "empty file",
      content: `Image file is empty: ${target}`
    }
  }

  let mediaType = detectImageMimeType(imageBytes)
  if (!mediaType) {
    return {
      ok: false,
      preview: "unsupported media type",
      content: `Unsupported or unrecognized image format for ${target}. Supported formats: PNG, JPEG, WEBP, GIF.`
    }
  }

  if (imageBytes.length > maxBytes) {
    const originalBytes = imageBytes.length
    if (autoDownscale && !crop) {
      const scaled = await execImpl({
        binding,
        args: [
          "exec",
          binding.containerName,
          "python3",
          "-c",
          CONTAINER_PIL_IMAGE_SCRIPT,
          target,
          "0",
          "0",
          "0",
          "0",
          String(maxDim > 0 ? maxDim : READ_IMAGE_DEFAULT_DOWNSCALE_MAX_DIM),
          String(maxBytes)
        ],
        timeoutMs: READ_IMAGE_TIMEOUT_MS
      })
      const scaledMime =
        !scaled.timedOut && scaled.exitCode === 0 ? detectImageMimeType(scaled.stdout) : null
      if (scaledMime && scaled.stdout.length > 0 && scaled.stdout.length <= maxBytes) {
        imageBytes = scaled.stdout
        mediaType = scaledMime
        downscaledFromBytes = originalBytes
      }
    }
    if (imageBytes.length > maxBytes) {
      const maxMb = (maxBytes / (1024 * 1024)).toFixed(1)
      return {
        ok: false,
        preview: "image too large",
        content: `Image ${target} (${originalBytes.toLocaleString("en-US")} bytes) exceeds the maximum allowed size (${maxBytes.toLocaleString("en-US")} bytes / ${maxMb} MB). Use \`crop\` or downscale the image first.`
      }
    }
  }

  const dims = readImageDimensions(imageBytes, mediaType)
  const dimSuffix = dims ? ` ${dims.width}x${dims.height}` : ""
  const kb = Math.max(1, Math.round(imageBytes.length / 1024))
  const label = crop ? `${target} [crop ${crop.x},${crop.y} ${crop.width}x${crop.height}]` : target
  const attachment: WorkspaceToolImageAttachment = {
    mediaType,
    dataBase64: imageBytes.toString("base64"),
    label
  }

  return {
    ok: true,
    preview: `${mediaType.replace("image/", "").toUpperCase()}${dimSuffix} · ${kb} KB`,
    content: [
      `Loaded image ${target} (${mediaType}${dimSuffix}, ${imageBytes.length.toLocaleString("en-US")} bytes).`,
      ...(crop
        ? [`Crop region: x=${crop.x}, y=${crop.y}, width=${crop.width}, height=${crop.height}.`]
        : []),
      ...(downscaledFromBytes !== undefined
        ? [
            `Auto-downscaled from ${downscaledFromBytes.toLocaleString("en-US")} bytes to fit multimodal payload limit.`
          ]
        : []),
      ...(prompt ? [`Inspection focus: ${prompt}`] : []),
      "Image attached to this tool result for multimodal visual inspection."
    ].join("\n"),
    images: [attachment]
  }
}

export function createContainerReadImageTool(
  getBinding: () => SessionContainerBinding | null,
  execImpl: ContainerExecFn = execInContainer
): WorkspaceTool {
  return {
    name: READ_IMAGE_TOOL_NAME,
    description:
      "Read a PNG, JPEG, WEBP, or GIF image file from inside the active Terminal-Bench container and attach it for multimodal visual inspection (max 4 MB; optional pixel crop for zooming into engineering drawings or visual diffs).",
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => getBinding() !== null,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const rec = parseContainerArgsRecord(raw)
      const p = pickContainerStr(rec, "path", "filePath", "file_path")
      return p || "(image)"
    },
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description:
            "Path to the image file inside the container (e.g. '/app/drawing.png' or 'data/layout.png')."
        },
        prompt: {
          type: "string",
          description:
            "Optional visual inspection focus hint (e.g. 'Read all outer dimensions in mm')."
        },
        crop: {
          type: "object",
          description:
            "Optional pixel crop region { x, y, width, height } to zoom into a detail area (requires Pillow in container)."
        },
        maxDimension: {
          type: "number",
          description:
            "Optional maximum width/height in pixels when cropping or downscaling."
        }
      },
      required: ["path"]
    },
    executeRaw: (rawArgs) => {
      const binding = getBinding()
      if (!binding) {
        return Effect.succeed({
          ok: false,
          preview: "no container",
          content: "read_image is only available when a Terminal-Bench container is attached."
        })
      }
      return Effect.promise(() => runContainerReadImage(rawArgs, binding, execImpl))
    }
  }
}
