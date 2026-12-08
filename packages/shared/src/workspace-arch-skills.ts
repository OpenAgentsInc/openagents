/**
 * Shared types, three-way skill sync engine, live architecture graph layout,
 * deterministic Darklit orthogonal schematic SVG renderer, and `#authority` policy mirror
 * (`runtime/cloud/workspace-arch-and-skills-policy.coax`) for `#14530`.
 */
import { canonicalJsonStringify } from "./action-catalog.ts"
import { sha256Hex } from "./sha256.ts"

export const SKILL_MAX_FILES = 64
export const SKILL_MAX_BYTES = 2_097_152
export const ARCH_MAX_NODES = 128
export const ARCH_MIN_GUTTER_PX = 16

export type SkillSyncForceMode = "none" | "force_local" | "force_remote"

export type SkillSyncDecision =
  | "noop"
  | "in_sync"
  | "push_local"
  | "pull_remote"
  | "conflict_diverged"
  | "remote_deleted"
  | "local_deleted"

export interface SkillBundleFile {
  readonly path: string
  readonly content: string
}

export interface SkillManifestEntry {
  readonly slug: string
  readonly version: number
  readonly bundle_sha256: string
  readonly file_count: number
  readonly total_bytes: number
  readonly updated_at_ms: number
}

export type ArchitectureLayerKind = "trigger" | "compute" | "state" | "surface"

export interface ArchitectureGraphNode {
  readonly id: string
  readonly resource_type: string
  readonly display_name: string
  readonly layer: ArchitectureLayerKind
  readonly visibility: "workspace" | "protected"
  readonly tags: ReadonlyArray<string>
  readonly p95_ms: number
  readonly usd_spend_micros: number
  readonly summary?: string | undefined
}

export interface ArchitectureGraphEdge {
  readonly from_id: string
  readonly to_id: string
  readonly relation: string
}

export interface ArchitectureGraph {
  readonly title: string
  readonly scope_label: string
  readonly filter_tag: string | null
  readonly nodes: ReadonlyArray<ArchitectureGraphNode>
  readonly edges: ReadonlyArray<ArchitectureGraphEdge>
  readonly total_usd_spend_micros: number
}

export interface PositionedArchitectureNode extends ArchitectureGraphNode {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface PositionedArchitectureEdge extends ArchitectureGraphEdge {
  readonly points: ReadonlyArray<{ readonly x: number; readonly y: number }>
}

export interface PositionedArchitectureLayout {
  readonly title: string
  readonly width: number
  readonly height: number
  readonly nodes: ReadonlyArray<PositionedArchitectureNode>
  readonly edges: ReadonlyArray<PositionedArchitectureEdge>
}

const SECRET_TOKEN_RE =
  /(?:\bsk-[A-Za-z0-9_-]{16,}\b|\bgh[pousr]_[A-Za-z0-9]{20,}\b|\bxox[baprs]-[A-Za-z0-9-]{12,}\b|\boa_collab1\.[A-Za-z0-9._-]+\b|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bAKIA[0-9A-Z]{16}\b)/
const HOST_ABS_PATH_RE = /(?:\/Users\/[A-Za-z0-9._-]+\/|\/home\/[A-Za-z0-9._-]+\/)/
const INTERNAL_ID_RE = /\b(?:acct|ses|fnrun|eval|areq)_[A-Za-z0-9_-]{4,}\b/g

export const isValidSkillSlug = (slug: string): boolean =>
  slug.length >= 2 &&
  slug.length <= 63 &&
  /^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(slug)

export const classifySkillSyncThreeWay = (params: {
  readonly baseSha256: string | null | undefined
  readonly localSha256: string | null | undefined
  readonly remoteSha256: string | null | undefined
  readonly forceMode?: SkillSyncForceMode | undefined
}): SkillSyncDecision => {
  const base = params.baseSha256?.trim() || null
  const local = params.localSha256?.trim() || null
  const remote = params.remoteSha256?.trim() || null
  const force = params.forceMode ?? "none"

  const hasBase = base !== null
  const hasLocal = local !== null
  const hasRemote = remote !== null
  const localEqRemote = hasLocal && hasRemote && local === remote
  const localEqBase = hasBase && hasLocal && local === base
  const remoteEqBase = hasBase && hasRemote && remote === base

  if (!hasLocal && !hasRemote) return "noop"
  if (hasLocal && hasRemote && localEqRemote) return "in_sync"
  if (force === "force_local" && hasLocal) return "push_local"
  if (force === "force_remote" && hasRemote) return "pull_remote"
  if (hasLocal && !hasRemote) {
    if (hasBase && localEqBase) return "remote_deleted"
    return "push_local"
  }
  if (!hasLocal && hasRemote) {
    if (hasBase && remoteEqBase) return "local_deleted"
    return "pull_remote"
  }
  if (hasBase && localEqBase && !remoteEqBase) return "pull_remote"
  if (hasBase && !localEqBase && remoteEqBase) return "push_local"
  return "conflict_diverged"
}

export const computeSkillBundleSha256 = (
  files: ReadonlyArray<SkillBundleFile>
): string => {
  const normalized = [...files]
    .map((f) => ({
      path: f.path.trim().replace(/\\/g, "/"),
      content: f.content.replace(/\r\n/g, "\n")
    }))
    .sort((a, b) => a.path.localeCompare(b.path))
  return sha256Hex(canonicalJsonStringify(normalized))
}

export type SkillBundleAdmissionResult =
  | {
      readonly ok: true
      readonly normalizedFiles: ReadonlyArray<SkillBundleFile>
      readonly bundleSha256: string
      readonly totalBytes: number
    }
  | {
      readonly ok: false
      readonly status: 400 | 422
      readonly code:
        | "invalid_bundle_count"
        | "invalid_bundle_size"
        | "missing_skill_md"
        | "skill_path_escape"
        | "skill_secret_detected"
      readonly message: string
    }

const hasPathEscape = (relPath: string): boolean => {
  if (relPath.length === 0 || relPath.length > 240) return true
  if (relPath.startsWith("/") || relPath.startsWith("\\")) return true
  for (let i = 0; i < relPath.length; i += 1) {
    const code = relPath.charCodeAt(i)
    if (code < 32 || code === 127) return true
  }
  const segs = relPath.split(/[\\/]/)
  return segs.some((s) => s.length === 0 || s === "." || s === "..")
}

export const admitSkillBundle = (
  files: ReadonlyArray<SkillBundleFile>
): SkillBundleAdmissionResult => {
  if (files.length < 1 || files.length > SKILL_MAX_FILES) {
    return {
      ok: false,
      status: 400,
      code: "invalid_bundle_count",
      message: `Skill bundle must contain between 1 and ${SKILL_MAX_FILES} files.`
    }
  }

  const encoder = new TextEncoder()
  let totalBytes = 0
  let hasSkillMd = false
  let pathEscape = false
  let secretLeak = false
  const seenPaths = new Set<string>()
  const normalizedFiles: Array<SkillBundleFile> = []

  for (const raw of files) {
    const rel = raw.path.trim().replace(/\\/g, "/")
    if (hasPathEscape(rel) || seenPaths.has(rel)) {
      pathEscape = true
      break
    }
    seenPaths.add(rel)
    if (rel === "SKILL.md") hasSkillMd = true
    const cleanContent = raw.content.replace(/\r\n/g, "\n")
    totalBytes += encoder.encode(cleanContent).byteLength
    if (SECRET_TOKEN_RE.test(cleanContent) || HOST_ABS_PATH_RE.test(cleanContent)) {
      secretLeak = true
    }
    normalizedFiles.push({ path: rel, content: cleanContent })
  }

  if (pathEscape) {
    return {
      ok: false,
      status: 422,
      code: "skill_path_escape",
      message: "Skill bundle contains disallowed relative/duplicate path segments."
    }
  }
  if (totalBytes < 1 || totalBytes > SKILL_MAX_BYTES) {
    return {
      ok: false,
      status: 400,
      code: "invalid_bundle_size",
      message: `Skill bundle total size must be between 1 and ${SKILL_MAX_BYTES} bytes.`
    }
  }
  if (!hasSkillMd) {
    return {
      ok: false,
      status: 400,
      code: "missing_skill_md",
      message: "Skill bundle must include a root SKILL.md file."
    }
  }
  if (secretLeak) {
    return {
      ok: false,
      status: 422,
      code: "skill_secret_detected",
      message: "Skill bundle contains secret credentials or host-local user directory paths."
    }
  }

  normalizedFiles.sort((a, b) => a.path.localeCompare(b.path))
  return {
    ok: true,
    normalizedFiles,
    bundleSha256: computeSkillBundleSha256(normalizedFiles),
    totalBytes
  }
}

export const classifyResourceArchitectureLayer = (
  resourceType: string
): ArchitectureLayerKind => {
  switch (resourceType) {
    case "schedule":
    case "event":
    case "subscription":
      return "trigger"
    case "function":
    case "workflow":
    case "agent_session":
    case "machine":
      return "compute"
    case "database":
    case "knowledge_file":
    case "skill":
      return "state"
    default:
      return "surface"
  }
}

export const boxesOverlapWithGutter = (
  a: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  b: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  minGutter = ARCH_MIN_GUTTER_PX
): boolean => {
  const sepX = a.x + a.width + minGutter <= b.x || b.x + b.width + minGutter <= a.x
  const sepY = a.y + a.height + minGutter <= b.y || b.y + b.height + minGutter <= a.y
  return !(sepX || sepY)
}

export const admitArchitectureExport = (
  graph: ArchitectureGraph
):
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly status: 400 | 422
      readonly code:
        | "invalid_node_count"
        | "protected_leak_detected"
        | "public_leak_detected"
      readonly message: string
    } => {
  if (graph.nodes.length < 1 || graph.nodes.length > ARCH_MAX_NODES) {
    return {
      ok: false,
      status: 400,
      code: "invalid_node_count",
      message: `Architecture graph must contain between 1 and ${ARCH_MAX_NODES} nodes.`
    }
  }
  if (graph.nodes.some((n) => n.visibility === "protected")) {
    return {
      ok: false,
      status: 422,
      code: "protected_leak_detected",
      message: "Protected holdout resources cannot be exported in public architecture blueprints."
    }
  }
  const serialized = JSON.stringify(graph)
  if (SECRET_TOKEN_RE.test(serialized) || HOST_ABS_PATH_RE.test(serialized)) {
    return {
      ok: false,
      status: 422,
      code: "public_leak_detected",
      message: "Architecture graph contains unredacted secret tokens or host filesystem paths."
    }
  }
  return { ok: true }
}

const LAYER_ORDER: ReadonlyArray<ArchitectureLayerKind> = [
  "trigger",
  "compute",
  "state",
  "surface"
]

export const layoutOrthogonalArchitectureGraph = (
  graph: ArchitectureGraph
): PositionedArchitectureLayout => {
  const cardW = 224
  const cardH = 72
  const colPitch = 288 // 64px horizontal gutter (>= 16px)
  const rowPitch = 104 // 32px vertical gutter (>= 16px)
  const marginX = 32
  const headerH = 72

  const byLayer = new Map<ArchitectureLayerKind, Array<ArchitectureGraphNode>>()
  for (const layer of LAYER_ORDER) byLayer.set(layer, [])
  for (const node of graph.nodes) {
    const bucket = byLayer.get(node.layer) ?? byLayer.get("surface")!
    bucket.push(node)
  }

  const activeLayers = LAYER_ORDER.filter((l) => (byLayer.get(l)?.length ?? 0) > 0)
  const positionedNodes: Array<PositionedArchitectureNode> = []
  const byId = new Map<string, PositionedArchitectureNode>()
  let maxRows = 1

  activeLayers.forEach((layer, colIdx) => {
    const sorted = [...(byLayer.get(layer) ?? [])].sort((a, b) =>
      a.resource_type === b.resource_type
        ? a.id.localeCompare(b.id)
        : a.resource_type.localeCompare(b.resource_type)
    )
    if (sorted.length > maxRows) maxRows = sorted.length
    sorted.forEach((node, rowIdx) => {
      const pos: PositionedArchitectureNode = {
        ...node,
        x: marginX + colIdx * colPitch,
        y: headerH + rowIdx * rowPitch,
        width: cardW,
        height: cardH
      }
      positionedNodes.push(pos)
      byId.set(node.id, pos)
    })
  })

  const sortedEdges = [...graph.edges].sort((a, b) =>
    a.from_id === b.from_id
      ? a.to_id === b.to_id
        ? a.relation.localeCompare(b.relation)
        : a.to_id.localeCompare(b.to_id)
      : a.from_id.localeCompare(b.from_id)
  )

  const positionedEdges: Array<PositionedArchitectureEdge> = []
  sortedEdges.forEach((edge, idx) => {
    const src = byId.get(edge.from_id)
    const dst = byId.get(edge.to_id)
    if (!src || !dst) return
    const laneOffset = ((idx % 5) - 2) * 4
    if (src.x < dst.x) {
      const x1 = src.x + src.width
      const y1 = Math.round(src.y + src.height / 2)
      const x2 = dst.x
      const y2 = Math.round(dst.y + dst.height / 2)
      const midX = Math.round((x1 + x2) / 2) + laneOffset
      positionedEdges.push({
        ...edge,
        points: [
          { x: x1, y: y1 },
          { x: midX, y: y1 },
          { x: midX, y: y2 },
          { x: x2, y: y2 }
        ]
      })
    } else if (src.x > dst.x) {
      const x1 = src.x
      const y1 = Math.round(src.y + src.height / 2)
      const x2 = dst.x + dst.width
      const y2 = Math.round(dst.y + dst.height / 2)
      const midX = Math.round((x1 + x2) / 2) + laneOffset
      positionedEdges.push({
        ...edge,
        points: [
          { x: x1, y: y1 },
          { x: midX, y: y1 },
          { x: midX, y: y2 },
          { x: x2, y: y2 }
        ]
      })
    } else {
      const x1 = src.x + src.width
      const y1 = Math.round(src.y + src.height / 2)
      const x2 = dst.x + dst.width
      const y2 = Math.round(dst.y + dst.height / 2)
      const detourX = src.x + src.width + 20 + Math.abs(laneOffset)
      positionedEdges.push({
        ...edge,
        points: [
          { x: x1, y: y1 },
          { x: detourX, y: y1 },
          { x: detourX, y: y2 },
          { x: x2, y: y2 }
        ]
      })
    }
  })

  const cols = Math.max(1, activeLayers.length)
  const width = marginX * 2 + (cols - 1) * colPitch + cardW + 32
  const height = headerH + (maxRows - 1) * rowPitch + cardH + 40

  return {
    title: graph.title,
    width,
    height,
    nodes: positionedNodes,
    edges: positionedEdges
  }
}

const escapeXml = (raw: string): string =>
  raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")

const formatUsdMicrosShort = (micros: number): string =>
  `$${(Math.max(0, micros) / 1_000_000).toFixed(2)}`

export const renderDeterministicSchematicSvg = (
  graph: ArchitectureGraph
): { readonly svg: string; readonly layout: PositionedArchitectureLayout } => {
  const layout = layoutOrthogonalArchitectureGraph(graph)
  const lines: Array<string> = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}" role="img" aria-label="${escapeXml(layout.title)}">`,
    "  <defs>",
    '    <marker id="oa-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">',
    '      <path d="M 0 1 L 8 5 L 0 9 z" fill="#71717a" />',
    "    </marker>",
    "  </defs>",
    `  <rect x="0" y="0" width="${layout.width}" height="${layout.height}" fill="#09090b" />`,
    `  <text x="32" y="36" fill="#f4f4f5" font-family="ui-sans-serif, system-ui, sans-serif" font-size="16" font-weight="600">${escapeXml(layout.title)}</text>`,
    `  <text x="32" y="54" fill="#a1a1aa" font-family="ui-monospace, SFMono-Regular, monospace" font-size="12">${escapeXml(graph.scope_label)} | ${layout.nodes.length} resources | ${formatUsdMicrosShort(graph.total_usd_spend_micros)} USD</text>`
  ]

  for (const edge of layout.edges) {
    const pts = edge.points.map((p) => `${p.x},${p.y}`).join(" ")
    lines.push(
      `  <polyline points="${pts}" fill="none" stroke="#52525b" stroke-width="1.5" marker-end="url(#oa-arrow)" />`
    )
  }

  for (const node of layout.nodes) {
    const label =
      node.display_name.length > 24
        ? `${node.display_name.slice(0, 23)}…`
        : node.display_name
    const meta = `${node.resource_type} · p95 ${node.p95_ms}ms · ${formatUsdMicrosShort(node.usd_spend_micros)}`
    lines.push(`  <g transform="translate(${node.x},${node.y})" data-node-id="${escapeXml(node.id)}">`)
    lines.push(
      `    <rect x="0" y="0" width="${node.width}" height="${node.height}" rx="6" ry="6" fill="#18181b" stroke="#27272a" stroke-width="1" />`
    )
    lines.push(
      `    <text x="14" y="28" fill="#f4f4f5" font-family="ui-sans-serif, system-ui, sans-serif" font-size="14" font-weight="500">${escapeXml(label)}</text>`
    )
    lines.push(
      `    <text x="14" y="50" fill="#a1a1aa" font-family="ui-monospace, SFMono-Regular, monospace" font-size="12">${escapeXml(meta)}</text>`
    )
    lines.push("  </g>")
  }

  lines.push("</svg>")
  return { svg: lines.join("\n"), layout }
}

export const sanitizeArchitectureGraphForPublic = (
  graph: ArchitectureGraph
): ArchitectureGraph => {
  const publicNodes = graph.nodes.filter((n) => n.visibility !== "protected")
  const allowedIds = new Set(publicNodes.map((n) => n.id))
  const idMap = new Map<string, string>()
  publicNodes.forEach((n, idx) => {
    const cleanId = n.id.replace(INTERNAL_ID_RE, `${n.resource_type}_${idx + 1}`)
    idMap.set(n.id, cleanId)
  })

  const sanitizedNodes: Array<ArchitectureGraphNode> = publicNodes.map((n) => ({
    ...n,
    id: idMap.get(n.id) ?? n.id,
    display_name: n.display_name.replace(INTERNAL_ID_RE, "[redacted]"),
    ...(n.summary !== undefined
      ? { summary: n.summary.replace(INTERNAL_ID_RE, "[redacted]") }
      : {})
  }))

  const sanitizedEdges: Array<ArchitectureGraphEdge> = graph.edges
    .filter((e) => allowedIds.has(e.from_id) && allowedIds.has(e.to_id))
    .map((e) => ({
      from_id: idMap.get(e.from_id) ?? e.from_id,
      to_id: idMap.get(e.to_id) ?? e.to_id,
      relation: e.relation
    }))

  return {
    title: graph.title.replace(INTERNAL_ID_RE, "workspace"),
    scope_label: graph.filter_tag ? `tag:${graph.filter_tag}` : "blueprint",
    filter_tag: graph.filter_tag,
    nodes: sanitizedNodes,
    edges: sanitizedEdges,
    total_usd_spend_micros: sanitizedNodes.reduce((acc, n) => acc + n.usd_spend_micros, 0)
  }
}

export const renderStarterBlueprintPrompt = (graph: ArchitectureGraph): string => {
  const lines: Array<string> = [
    `# Instantiate OpenAgents Blueprint: ${graph.title}`,
    "",
    "Provision the following tagged autonomous workspace architecture via `/api/v1/invoke`:",
    ""
  ]
  for (const node of graph.nodes) {
    lines.push(
      `- **${node.resource_type}** \`${node.display_name}\` (layer: \`${node.layer}\`${node.tags.length > 0 ? `, tags: ${node.tags.map((t) => `\`${t}\``).join(", ")}` : ""})`
    )
  }
  if (graph.edges.length > 0) {
    lines.push("", "## Wiring & Subscriptions", "")
    for (const edge of graph.edges) {
      lines.push(`- Connect \`${edge.from_id}\` -> \`${edge.to_id}\` (${edge.relation})`)
    }
  }
  lines.push(
    "",
    "Configure a 4-tripwire USD spend cutoff (`openagents.guard.configure_cutoff`) before activating schedules."
  )
  return lines.join("\n")
}
