// Firm reason: 6 (Electron main-process out-of-process artifact frame guard, <=20KB CDP Accessibility ref_N preview outline, and corporate TLS CA trust #14345).
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

export const MAX_CDP_PREVIEW_SNAPSHOT_BYTES = 20 * 1024 // 20 KB

/**
 * Two-step opaque-origin artifact frame gate:
 *  1. Asserts `frameProcessId !== appPageProcessId` so published HTML artifacts under
 *     `.context/artifacts/<dir>/index.html` NEVER execute inside the privileged OpenAgents
 *     application renderer process.
 *  2. Verifies canonical `realpath` confinement inside `.context/artifacts/` so symlinks
 *     or `..` segments cannot disclose arbitrary workspace or host files.
 */
export function verifyArtifactFrameProcessIsolation(opts: {
  readonly frameProcessId: number | null | undefined
  readonly appPageProcessId: number
  readonly workspaceDir?: string | undefined
  readonly artifactSubpath?: string | undefined
}): { readonly ok: true; readonly canonicalFilePath: string } | { readonly ok: false; readonly reason: string } {
  if (
    typeof opts.frameProcessId !== "number" ||
    !Number.isFinite(opts.frameProcessId) ||
    opts.frameProcessId <= 0
  ) {
    return { ok: false, reason: "Missing valid out-of-process frame processId." }
  }
  if (
    typeof opts.appPageProcessId !== "number" ||
    !Number.isFinite(opts.appPageProcessId) ||
    opts.appPageProcessId <= 0
  ) {
    return { ok: false, reason: "Missing valid host appPageProcessId." }
  }
  if (opts.frameProcessId === opts.appPageProcessId) {
    return {
      ok: false,
      reason: "Refusing to serve HTML artifact in same renderer OS process as OpenAgents app page."
    }
  }

  if (opts.workspaceDir === undefined && opts.artifactSubpath === undefined) {
    return { ok: true, canonicalFilePath: "" }
  }

  if (!opts.workspaceDir || !opts.artifactSubpath) {
    return { ok: false, reason: "Artifact file does not exist." }
  }

  const artifactsRoot = path.join(path.resolve(opts.workspaceDir), ".context", "artifacts")
  let canonRoot: string
  let canonTarget: string
  try {
    canonRoot = fs.realpathSync(artifactsRoot)
    const joined = path.resolve(canonRoot, opts.artifactSubpath.replace(/^\/+/, ""))
    canonTarget = fs.realpathSync(joined)
  } catch {
    return { ok: false, reason: "Artifact file does not exist." }
  }

  const rel = path.relative(canonRoot, canonTarget)
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    return { ok: false, reason: "Artifact path escapes .context/artifacts root." }
  }

  return { ok: true, canonicalFilePath: canonTarget }
}

export interface CdpAxNodeInput {
  readonly nodeId: string
  readonly role?: { readonly value?: string | undefined } | undefined
  readonly name?: { readonly value?: string | undefined } | undefined
  readonly value?: { readonly value?: string | undefined } | undefined
  readonly childIds?: ReadonlyArray<string> | undefined
  readonly ignored?: boolean | undefined
  readonly backendDOMNodeId?: number | undefined
}

export interface ReactDebugSourceAnnotation {
  readonly fileName: string
  readonly lineNumber: number
  readonly componentName?: string | undefined
}

export interface CompactPreviewSnapshotResult {
  readonly outline: string
  readonly refToBackendNodeId: Readonly<Record<string, number>>
  readonly byteLength: number
  readonly truncated: boolean
}

const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "switch",
  "combobox",
  "menuitem",
  "tab",
  "option",
  "slider",
  "heading"
])

/**
 * Formats a CDP `Accessibility.getFullAXTree` node array into a compact `<= 20 KB`
 * `ref_N`-addressed outline with optional React `_debugSource` (`file:line`) tags
 * so preview inspection stays fast and token-efficient.
 */
export function compactCdpAccessibilityTree(
  nodes: ReadonlyArray<CdpAxNodeInput>,
  opts?: {
    readonly debugSourceByBackendNodeId?: ReadonlyMap<number, ReactDebugSourceAnnotation> | undefined
    readonly maxBytes?: number | undefined
  }
): CompactPreviewSnapshotResult {
  const maxBytes = opts?.maxBytes ?? MAX_CDP_PREVIEW_SNAPSHOT_BYTES
  const byId = new Map<string, CdpAxNodeInput>()
  const referencedAsChild = new Set<string>()
  for (const n of nodes) {
    byId.set(n.nodeId, n)
    for (const c of n.childIds ?? []) referencedAsChild.add(c)
  }
  const roots = nodes.filter((n) => !referencedAsChild.has(n.nodeId))

  const refMap: Record<string, number> = {}
  const lines: Array<string> = []
  let nextRef = 1
  let usedBytes = 0
  let truncated = false

  const visit = (node: CdpAxNodeInput, depth: number) => {
    if (truncated) return
    const role = (node.role?.value ?? "").trim()
    const name = (node.name?.value ?? "").replace(/\s+/g, " ").trim()
    const val = (node.value?.value ?? "").replace(/\s+/g, " ").trim()
    const isMeaningful = !node.ignored && Boolean(role && role !== "none" && role !== "generic")

    let nextDepth = depth
    if (isMeaningful) {
      let refTag = ""
      if (INTERACTIVE_ROLES.has(role.toLowerCase()) && node.backendDOMNodeId !== undefined) {
        const refId = `ref_${nextRef++}`
        refMap[refId] = node.backendDOMNodeId
        refTag = ` [${refId}]`
      }
      const dbg =
        node.backendDOMNodeId !== undefined
          ? opts?.debugSourceByBackendNodeId?.get(node.backendDOMNodeId)
          : undefined
      const dbgTag = dbg
        ? ` @${dbg.componentName ? `${dbg.componentName}(` : ""}${path.basename(dbg.fileName)}:${dbg.lineNumber}${dbg.componentName ? ")" : ""}`
        : ""
      const indent = "  ".repeat(Math.min(depth, 10))
      const namePart = name ? ` "${name.slice(0, 120)}"` : ""
      const valPart = val ? ` value="${val.slice(0, 80)}"` : ""
      const line = `${indent}- ${role}${namePart}${valPart}${refTag}${dbgTag}`
      const lineBytes = Buffer.byteLength(line, "utf8") + 1
      if (usedBytes + lineBytes > maxBytes - 48) {
        truncated = true
        lines.push("... [AXTree snapshot truncated at 20 KB]")
        usedBytes += Buffer.byteLength(lines[lines.length - 1]!, "utf8")
        return
      }
      lines.push(line)
      usedBytes += lineBytes
      nextDepth = depth + 1
    }

    for (const childId of node.childIds ?? []) {
      const child = byId.get(childId)
      if (child) visit(child, nextDepth)
      if (truncated) return
    }
  }

  for (const root of roots) {
    visit(root, 0)
    if (truncated) break
  }

  const outline = lines.join("\n")
  return {
    outline,
    refToBackendNodeId: refMap,
    byteLength: Buffer.byteLength(outline, "utf8"),
    truncated
  }
}

/**
 * Loads organization/corporate root CA certificates trusted in the macOS System Keychain
 * so sign-in, manifest checks, and MCP HTTP calls succeed on corporate HTTPS-inspecting
 * networks without disabling TLS verification.
 */
export async function loadMacOsKeychainTrustedRootCas(opts?: {
  readonly platform?: NodeJS.Platform | undefined
  readonly timeoutMs?: number | undefined
}): Promise<ReadonlyArray<string>> {
  if ((opts?.platform ?? process.platform) !== "darwin") {
    return []
  }
  const keychains = ["/Library/Keychains/System.keychain"]
  const certs: Array<string> = []
  for (const kc of keychains) {
    try {
      const { stdout } = await execFileAsync("security", ["find-certificate", "-a", "-p", kc], {
        timeout: opts?.timeoutMs ?? 4_000,
        maxBuffer: 8 * 1024 * 1024
      })
      const blocks = String(stdout ?? "").match(
        /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g
      )
      if (blocks) certs.push(...blocks)
    } catch {
      // Ignore missing or locked keychain
    }
  }
  return certs
}

/**
 * Computes and compares lowercase hex SHA-256 certificate fingerprints for optional
 * corporate proxy leaf/intermediate certificate pinning.
 */
export function computeCertDerSha256Hex(rawDer: Buffer | Uint8Array): string {
  return createHash("sha256").update(rawDer).digest("hex").toLowerCase()
}

export function verifyPinnedCertFingerprint(
  rawDer: Buffer | Uint8Array,
  allowedSha256Pins: ReadonlyArray<string>
): boolean {
  if (allowedSha256Pins.length === 0) return true
  const actual = computeCertDerSha256Hex(rawDer)
  return allowedSha256Pins.some((pin) => pin.replace(/:/g, "").trim().toLowerCase() === actual)
}
