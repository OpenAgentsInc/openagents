/**
 * First-party `psionic/oa-containers` plugin — Deterministic RFB/VNC screenshot capture
 * (`vnc_screenshot`) and GUI pointer/keyboard input (`vnc_action`).
 */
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
import { runContainerReadImage } from "./logsAndImages.ts"
import {
  execInContainer,
  parseContainerArgsRecord,
  pickContainerNum,
  pickContainerStr,
  type ContainerExecFn
} from "./paginationAndSpill.ts"

import {
  buildVncScreenshotDockerArgs,
  resolveVncHostAndPort,
  SAFE_VNC_KEY_RE,
  VNC_ACTION_KINDS,
  VNC_ACTION_TOOL_NAME,
  VNC_DEFAULT_SCREENSHOT_PATH,
  VNC_MAX_TYPE_CHARS,
  VNC_PREVIOUS_SCREENSHOT_PATH,
  VNC_PYTHON_ACTION_SCRIPT,
  VNC_SCREENSHOT_TOOL_NAME,
  VNC_TIMEOUT_MS,
  type VncActionKind
} from "./vncScripts.ts"

export {
  buildVncScreenshotDockerArgs,
  VNC_ACTION_KINDS,
  VNC_ACTION_TOOL_NAME,
  VNC_DEFAULT_SCREENSHOT_PATH,
  VNC_PREVIOUS_SCREENSHOT_PATH,
  VNC_SCREENSHOT_TOOL_NAME,
  type VncActionKind
}

export async function runContainerVncScreenshot(
  rawArgs: string,
  binding: SessionContainerBinding,
  execImpl: ContainerExecFn = execInContainer
): Promise<WorkspaceToolOutput> {
  if (!binding.vnc) {
    return {
      ok: false,
      preview: "no VNC endpoint",
      content:
        "vnc_screenshot is only available when the active container stack exposes a VNC endpoint (port 5900)."
    }
  }
  const args = parseContainerArgsRecord(rawArgs)
  const targetEndpoint = resolveVncHostAndPort(args, binding)
  if (!targetEndpoint.ok) {
    return {
      ok: false,
      preview: targetEndpoint.preview,
      content: targetEndpoint.content
    }
  }
  const rawOutPath = pickContainerStr(args, "outputPath", "path") || VNC_DEFAULT_SCREENSHOT_PATH
  const outputPath = resolveContainerPosixPath(rawOutPath, binding)
  if (isForbiddenTBenchContainerPath(outputPath)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${outputPath} is hidden during Terminal-Bench evaluation.`
    }
  }
  const diffWithPrevious = args["diffWithPrevious"] === true
  const password = pickContainerStr(args, "password") || undefined
  const prompt = pickContainerStr(args, "prompt") || undefined

  const dockerArgs = buildVncScreenshotDockerArgs({
    binding,
    host: targetEndpoint.host,
    port: targetEndpoint.port,
    outputPath,
    diffWithPrevious,
    password
  })
  const captureRes = await execImpl({
    binding,
    args: dockerArgs,
    timeoutMs: VNC_TIMEOUT_MS
  })
  if (captureRes.timedOut) {
    return {
      ok: false,
      preview: "VNC capture timed out",
      content: `vnc_screenshot(${targetEndpoint.host}:${targetEndpoint.port}) timed out after ${VNC_TIMEOUT_MS}ms.`
    }
  }
  if (captureRes.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${captureRes.exitCode}`,
      content: `vnc_screenshot(${targetEndpoint.host}:${targetEndpoint.port}) failed: ${captureRes.stderr.trim() || `exit ${captureRes.exitCode}`}`
    }
  }

  const diffLine = captureRes.stdout
    .toString("utf8")
    .split(/\r?\n/)
    .find((line) => line.startsWith("OA_VNC_DIFF:"))
  const diffSummary = diffLine ? diffLine.slice("OA_VNC_DIFF:".length).trim() : undefined

  const imageRes = await runContainerReadImage(
    JSON.stringify({
      path: outputPath,
      ...(prompt ? { prompt } : {})
    }),
    binding,
    execImpl
  )
  if (!imageRes.ok) {
    return {
      ok: false,
      preview: imageRes.preview,
      content: `Captured VNC frame from ${targetEndpoint.host}:${targetEndpoint.port} to ${outputPath}, but failed to load image: ${imageRes.content}`
    }
  }

  const images: ReadonlyArray<WorkspaceToolImageAttachment> | undefined = imageRes.images?.map(
    (img) => ({
      ...img,
      label: `vnc://${targetEndpoint.host}:${targetEndpoint.port} (${outputPath})`
    })
  )

  return {
    ok: true,
    preview: `VNC ${targetEndpoint.host}:${targetEndpoint.port} · ${imageRes.preview}`,
    content: [
      `Captured VNC screenshot from ${targetEndpoint.host}:${targetEndpoint.port} -> ${outputPath}.`,
      ...(diffSummary ? [`Visual diff vs previous frame: ${diffSummary}`] : []),
      imageRes.content
    ].join("\n"),
    ...(images ? { images } : {})
  }
}

export function createContainerVncScreenshotTool(
  getBinding: () => SessionContainerBinding | null,
  execImpl: ContainerExecFn = execInContainer
): WorkspaceTool {
  return {
    name: VNC_SCREENSHOT_TOOL_NAME,
    description:
      "Capture a live PNG screenshot from the active compose VNC workstation (port 5900) and attach it for multimodal visual inspection, with optional visual diff against the previous frame.",
    readOnly: true,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => Boolean(getBinding()?.vnc),
    isReadOnly: () => true,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const rec = parseContainerArgsRecord(raw)
      const host = pickContainerStr(rec, "host")
      const port = pickContainerNum(rec, "port")
      const diff = rec["diffWithPrevious"] === true
      return (
        [
          host ? `${host}${port !== undefined ? `:${port}` : ""}` : "",
          diff ? "diff=true" : ""
        ]
          .filter(Boolean)
          .join(" ") || "capture"
      )
    },
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        host: {
          type: "string",
          description:
            "Optional VNC server hostname inside the compose network (defaults to detected VNC service, e.g. 'legacy-workstation')."
        },
        port: {
          type: "number",
          description: "Optional VNC TCP port (defaults to 5900)."
        },
        diffWithPrevious: {
          type: "boolean",
          description:
            "When true, compare against the previous captured frame and report changed-pixel summary."
        },
        prompt: {
          type: "string",
          description: "Optional visual inspection focus hint."
        }
      },
      required: []
    },
    executeRaw: (rawArgs) => {
      const binding = getBinding()
      if (!binding || !binding.vnc) {
        return Effect.succeed({
          ok: false,
          preview: "no VNC endpoint",
          content:
            "vnc_screenshot is only available when the active container stack exposes a VNC endpoint (port 5900)."
        })
      }
      return Effect.promise(() => runContainerVncScreenshot(rawArgs, binding, execImpl))
    }
  }
}

export interface VncActionSpec {
  readonly host: string
  readonly port: number
  readonly kind: VncActionKind
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly endX?: number | undefined
  readonly endY?: number | undefined
  readonly button: number
  readonly text?: string | undefined
  readonly key?: string | undefined
  readonly delayMs: number
  readonly captureScreenshot: boolean
  readonly password?: string | undefined
  readonly vncdoArgs: ReadonlyArray<string>
  readonly rfbPayload: Readonly<Record<string, unknown>>
  readonly summary: string
}

function normalizeVncdoKey(rawKey: string): string {
  const map: Record<string, string> = {
    return: "enter",
    enter: "enter",
    escape: "esc",
    esc: "esc",
    backspace: "bsp",
    bsp: "bsp",
    delete: "del",
    del: "del",
    tab: "tab",
    space: "space",
    up: "up",
    down: "down",
    left: "left",
    right: "right",
    home: "home",
    end: "end",
    page_up: "pgup",
    pgup: "pgup",
    page_down: "pgdn",
    pgdn: "pgdn"
  }
  return rawKey
    .replace(/\+/g, "-")
    .split("-")
    .filter((tok) => tok.length > 0)
    .map((tok) => map[tok.toLowerCase()] ?? tok.toLowerCase())
    .join("-")
}

export function buildVncActionSpec(
  args: Record<string, unknown>,
  binding: SessionContainerBinding
):
  | { readonly ok: true; readonly spec: VncActionSpec }
  | { readonly ok: false; readonly preview: string; readonly content: string } {
  const targetEndpoint = resolveVncHostAndPort(args, binding)
  if (!targetEndpoint.ok) {
    return targetEndpoint
  }
  const rawKind = pickContainerStr(args, "kind")
  if (!VNC_ACTION_KINDS.includes(rawKind as VncActionKind)) {
    return {
      ok: false,
      preview: "invalid action kind",
      content: `Invalid vnc_action \`kind\` "${rawKind}". Allowed kinds: ${VNC_ACTION_KINDS.join(", ")}.`
    }
  }
  const kind = rawKind as VncActionKind
  const rawButton = pickContainerNum(args, "button")
  const button = rawButton !== undefined ? Math.floor(rawButton) : 1
  if (!Number.isInteger(button) || button < 1 || button > 3) {
    return {
      ok: false,
      preview: "invalid button",
      content: `Invalid mouse \`button\` "${String(args["button"])}". Expected 1 (left), 2 (middle), or 3 (right).`
    }
  }
  const rawDelay = pickContainerNum(args, "delayMs")
  const delayMs =
    rawDelay !== undefined ? Math.max(0, Math.min(2_000, Math.floor(rawDelay))) : 150
  const captureScreenshot = args["captureScreenshot"] !== false
  const password = pickContainerStr(args, "password") || undefined

  if (kind === "click" || kind === "double_click") {
    const x = pickContainerNum(args, "x")
    const y = pickContainerNum(args, "y")
    if (x === undefined || y === undefined || x < 0 || y < 0) {
      return {
        ok: false,
        preview: "missing coordinates",
        content: `vnc_action("${kind}") requires non-negative numeric \`x\` and \`y\` coordinates.`
      }
    }
    const ix = Math.floor(x)
    const iy = Math.floor(y)
    const vncdoArgs =
      kind === "click"
        ? ["move", String(ix), String(iy), "click", String(button)]
        : ["move", String(ix), String(iy), "click", String(button), "click", String(button)]
    return {
      ok: true,
      spec: {
        host: targetEndpoint.host,
        port: targetEndpoint.port,
        kind,
        x: ix,
        y: iy,
        button,
        delayMs,
        captureScreenshot,
        ...(password ? { password } : {}),
        vncdoArgs,
        rfbPayload: { kind, x: ix, y: iy, button, delayMs },
        summary: `${kind} (${ix},${iy})`
      }
    }
  }

  if (kind === "drag") {
    const x = pickContainerNum(args, "x")
    const y = pickContainerNum(args, "y")
    const endX =
      pickContainerNum(args, "endX") ??
      pickContainerNum(args, "toX") ??
      pickContainerNum(args, "x2")
    const endY =
      pickContainerNum(args, "endY") ??
      pickContainerNum(args, "toY") ??
      pickContainerNum(args, "y2")
    if (
      x === undefined ||
      y === undefined ||
      endX === undefined ||
      endY === undefined ||
      x < 0 ||
      y < 0 ||
      endX < 0 ||
      endY < 0
    ) {
      return {
        ok: false,
        preview: "missing drag coordinates",
        content:
          'vnc_action("drag") requires non-negative numeric `x`, `y`, `endX`, and `endY` coordinates.'
      }
    }
    const ix = Math.floor(x)
    const iy = Math.floor(y)
    const iex = Math.floor(endX)
    const iey = Math.floor(endY)
    return {
      ok: true,
      spec: {
        host: targetEndpoint.host,
        port: targetEndpoint.port,
        kind,
        x: ix,
        y: iy,
        endX: iex,
        endY: iey,
        button,
        delayMs,
        captureScreenshot,
        ...(password ? { password } : {}),
        vncdoArgs: [
          "move",
          String(ix),
          String(iy),
          "mousedown",
          String(button),
          "move",
          String(iex),
          String(iey),
          "mouseup",
          String(button)
        ],
        rfbPayload: { kind, x: ix, y: iy, endX: iex, endY: iey, button, delayMs },
        summary: `drag (${ix},${iy})->(${iex},${iey})`
      }
    }
  }

  if (kind === "type") {
    const rawText = typeof args["text"] === "string" ? args["text"] : ""
    if (rawText.length === 0) {
      return {
        ok: false,
        preview: "missing text",
        content: 'vnc_action("type") requires a non-empty `text` string.'
      }
    }
    if (rawText.length > VNC_MAX_TYPE_CHARS) {
      return {
        ok: false,
        preview: "text too long",
        content: `vnc_action("type") text exceeds maximum ${VNC_MAX_TYPE_CHARS} characters.`
      }
    }
    return {
      ok: true,
      spec: {
        host: targetEndpoint.host,
        port: targetEndpoint.port,
        kind,
        button,
        text: rawText,
        delayMs,
        captureScreenshot,
        ...(password ? { password } : {}),
        vncdoArgs: ["type", rawText],
        rfbPayload: { kind, text: rawText, delayMs },
        summary: `type (${rawText.length} chars)`
      }
    }
  }

  const key = pickContainerStr(args, "key")
  if (!key || !SAFE_VNC_KEY_RE.test(key)) {
    return {
      ok: false,
      preview: "invalid key",
      content: `vnc_action("key") requires a valid \`key\` name or chord (e.g. "Return", "Tab", "Escape", "ctrl-c", "alt-f4").`
    }
  }
  const normalizedVncdoKey = normalizeVncdoKey(key)
  return {
    ok: true,
    spec: {
      host: targetEndpoint.host,
      port: targetEndpoint.port,
      kind,
      button,
      key,
      delayMs,
      captureScreenshot,
      ...(password ? { password } : {}),
      vncdoArgs: ["key", normalizedVncdoKey],
      rfbPayload: { kind, key, delayMs },
      summary: `key ${key}`
    }
  }
}

export function buildVncActionDockerArgs(
  spec: VncActionSpec,
  binding: SessionContainerBinding
): ReadonlyArray<string> {
  const script = [
    'HOST="$1"; PORT="$2"; PAYLOAD="$3"; shift 3',
    "if command -v vncdo >/dev/null 2>&1; then",
    '  if [ -n "${OA_VNC_PASSWORD:-}" ]; then vncdo -s "$HOST::$PORT" -p "$OA_VNC_PASSWORD" "$@"; else vncdo -s "$HOST::$PORT" "$@"; fi',
    "elif command -v python3 >/dev/null 2>&1; then",
    `  python3 -c ${JSON.stringify(VNC_PYTHON_ACTION_SCRIPT)} "$HOST" "$PORT" "$PAYLOAD"`,
    "else",
    '  echo "Neither vncdo (vncdotool) nor python3 is installed in the container." >&2; exit 127',
    "fi"
  ].join("\n")

  const envArgs = spec.password ? ["-e", `OA_VNC_PASSWORD=${spec.password}`] : []
  return [
    "exec",
    ...envArgs,
    binding.containerName,
    "/bin/sh",
    "-c",
    script,
    "sh",
    spec.host,
    String(spec.port),
    JSON.stringify(spec.rfbPayload),
    ...spec.vncdoArgs
  ]
}

export async function runContainerVncAction(
  rawArgs: string,
  binding: SessionContainerBinding,
  execImpl: ContainerExecFn = execInContainer
): Promise<WorkspaceToolOutput> {
  if (!binding.vnc) {
    return {
      ok: false,
      preview: "no VNC endpoint",
      content:
        "vnc_action is only available when the active container stack exposes a VNC endpoint (port 5900)."
    }
  }
  const args = parseContainerArgsRecord(rawArgs)
  const built = buildVncActionSpec(args, binding)
  if (!built.ok) {
    return {
      ok: false,
      preview: built.preview,
      content: built.content
    }
  }
  const { spec } = built
  const dockerArgs = buildVncActionDockerArgs(spec, binding)
  const res = await execImpl({
    binding,
    args: dockerArgs,
    timeoutMs: VNC_TIMEOUT_MS
  })
  if (res.timedOut) {
    return {
      ok: false,
      preview: "VNC action timed out",
      content: `vnc_action(${spec.summary}) on ${spec.host}:${spec.port} timed out after ${VNC_TIMEOUT_MS}ms.`
    }
  }
  if (res.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${res.exitCode}`,
      content: `vnc_action(${spec.summary}) on ${spec.host}:${spec.port} failed: ${res.stderr.trim() || `exit ${res.exitCode}`}`
    }
  }

  if (!spec.captureScreenshot) {
    return {
      ok: true,
      mutated: true,
      preview: `VNC ${spec.summary}`,
      content: `Dispatched VNC action (${spec.summary}) to ${spec.host}:${spec.port}.`
    }
  }

  const shot = await runContainerVncScreenshot(
    JSON.stringify({
      host: spec.host,
      port: spec.port,
      diffWithPrevious: true,
      ...(spec.password ? { password: spec.password } : {})
    }),
    binding,
    execImpl
  )
  if (!shot.ok) {
    return {
      ok: true,
      mutated: true,
      preview: `VNC ${spec.summary} (no frame)`,
      content: `Dispatched VNC action (${spec.summary}) to ${spec.host}:${spec.port}, but follow-up screenshot failed: ${shot.content}`
    }
  }

  return {
    ok: true,
    mutated: true,
    preview: `VNC ${spec.summary} · ${shot.preview}`,
    content: [
      `Dispatched VNC action (${spec.summary}) to ${spec.host}:${spec.port}.`,
      shot.content
    ].join("\n"),
    ...(shot.images ? { images: shot.images } : {})
  }
}

export function createContainerVncActionTool(
  getBinding: () => SessionContainerBinding | null,
  execImpl: ContainerExecFn = execInContainer
): WorkspaceTool {
  return {
    name: VNC_ACTION_TOOL_NAME,
    description:
      "Dispatch deterministic RFB/VNC pointer or keyboard input (`click`, `double_click`, `type`, `key`, `drag`) to the active compose VNC workstation (port 5900) and return updated screenshot metadata/image.",
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => Boolean(getBinding()?.vnc),
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const rec = parseContainerArgsRecord(raw)
      const kind = pickContainerStr(rec, "kind") || "action"
      const x = pickContainerNum(rec, "x")
      const y = pickContainerNum(rec, "y")
      const key = pickContainerStr(rec, "key")
      if ((kind === "click" || kind === "double_click") && x !== undefined && y !== undefined) {
        return `${kind}(${Math.floor(x)},${Math.floor(y)})`
      }
      if (kind === "key" && key) return `key(${key})`
      if (kind === "type" && typeof rec["text"] === "string") {
        return `type(${rec["text"].length} chars)`
      }
      return kind
    },
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: [...VNC_ACTION_KINDS],
          description: "VNC input action kind: 'click', 'double_click', 'type', 'key', or 'drag'."
        },
        x: {
          type: "number",
          description: "Target X coordinate in pixels (required for click, double_click, drag start)."
        },
        y: {
          type: "number",
          description: "Target Y coordinate in pixels (required for click, double_click, drag start)."
        },
        endX: {
          type: "number",
          description: "Drag destination X coordinate in pixels (required for drag)."
        },
        endY: {
          type: "number",
          description: "Drag destination Y coordinate in pixels (required for drag)."
        },
        button: {
          type: "number",
          description: "Mouse button: 1=left (default), 2=middle, 3=right."
        },
        text: {
          type: "string",
          description: "Text string to type (required for kind='type')."
        },
        key: {
          type: "string",
          description:
            "Key name or chord (required for kind='key', e.g. 'Return', 'Tab', 'Escape', 'ctrl-c', 'alt-f4')."
        },
        host: {
          type: "string",
          description: "Optional VNC hostname (defaults to detected VNC service)."
        },
        port: {
          type: "number",
          description: "Optional VNC TCP port (defaults to 5900)."
        },
        captureScreenshot: {
          type: "boolean",
          description:
            "Capture and attach a fresh screenshot after dispatching the action (default true)."
        }
      },
      required: ["kind"]
    },
    executeRaw: (rawArgs) => {
      const binding = getBinding()
      if (!binding || !binding.vnc) {
        return Effect.succeed({
          ok: false,
          preview: "no VNC endpoint",
          content:
            "vnc_action is only available when the active container stack exposes a VNC endpoint (port 5900)."
        })
      }
      return Effect.promise(() => runContainerVncAction(rawArgs, binding, execImpl))
    }
  }
}
