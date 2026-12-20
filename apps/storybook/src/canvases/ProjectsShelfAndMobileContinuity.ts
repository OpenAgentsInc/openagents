import { Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type { EffectStoryTarget } from "@openagentsinc/storybook-effect-ui"
import { Icon, RingGlyph, type RingGlyphOptions } from "@openagentsinc/ui"
import {
  type BadgeTone,
  CanvasShell,
  DL,
  PillButton,
  SectionEyebrow,
  SegmentedGroup,
  ToneBadge
} from "./theme.ts"

export type ContinuitySurface = "desktop_projects" | "mobile_continuity"
export type FolderAclRole = "Viewer" | "Commenter" | "Editor"
export type SessionTriageState =
  | "needs_input"
  | "ready_for_review"
  | "working"
  | "completed"
  | "archived"
export type SessionTriageFilter = "all" | SessionTriageState
export type MobileBottomSheet = "none" | "devices" | "cloud_network" | "effort_usage"
export type CloudNetworkTier = "none" | "limited" | "full"
export type EffortTier = "low" | "medium" | "high" | "max" | "ultracode"

const WINDOW_CAPACITY_K = 200

const KnowledgeFileSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  path: Schema.String,
  folderLabel: Schema.String,
  tokensK: Schema.Number,
  pinned: Schema.Boolean,
  included: Schema.Boolean,
  isLargeRepoDoc: Schema.Boolean
})
type KnowledgeFile = typeof KnowledgeFileSchema.Type

const ArtifactFolderSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  itemCount: Schema.Number,
  updatedAt: Schema.String,
  acl: Schema.Literals(["Viewer", "Commenter", "Editor"]),
  pinned: Schema.Boolean
})
type ArtifactFolder = typeof ArtifactFolderSchema.Type

const MobileSessionSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  repoBranch: Schema.String,
  status: Schema.Literals([
    "needs_input",
    "ready_for_review",
    "working",
    "completed",
    "archived"
  ]),
  summary: Schema.String,
  age: Schema.String,
  diffStat: Schema.String
})
type MobileSession = typeof MobileSessionSchema.Type

const PairedHostSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  workspace: Schema.String,
  online: Schema.Boolean,
  bound: Schema.Boolean,
  fingerprint: Schema.String,
  rtt: Schema.String
})

const buildKnowledgeFiles = (ragOverflow: boolean): ReadonlyArray<KnowledgeFile> => [
  {
    id: "kf-arch",
    name: "ARCHITECTURE.md",
    path: "docs/ARCHITECTURE.md",
    folderLabel: "Core Specs",
    tokensK: 34,
    pinned: true,
    included: true,
    isLargeRepoDoc: false
  },
  {
    id: "kf-wire",
    name: "remote-session-wire.ts",
    path: "packages/protocol/src/wire.ts",
    folderLabel: "Runtime AST",
    tokensK: 48,
    pinned: true,
    included: true,
    isLargeRepoDoc: false
  },
  {
    id: "kf-darklit",
    name: "DARKLIT-DESIGN-SYSTEM.md",
    path: "docs/design/DARKLIT-V2.md",
    folderLabel: "Core Specs",
    tokensK: 38,
    pinned: false,
    included: true,
    isLargeRepoDoc: false
  },
  {
    id: "kf-runbook",
    name: "cutover-verification.md",
    path: "ops/cutover-verification.md",
    folderLabel: "Shared Runbooks",
    tokensK: 42,
    pinned: false,
    included: true,
    isLargeRepoDoc: false
  },
  {
    id: "kf-kernel-pack",
    name: "packages/runtime-kernel/** (AST Pack)",
    path: "packages/runtime-kernel/**",
    folderLabel: "Runtime AST",
    tokensK: 96,
    pinned: false,
    included: ragOverflow,
    isLargeRepoDoc: true
  },
  {
    id: "kf-raft-corpus",
    name: "raft-soak-traces.jsonl (Repo Corpus)",
    path: "benchmarks/raft-soak-traces.jsonl",
    folderLabel: "Shared Runbooks",
    tokensK: 74,
    pinned: false,
    included: ragOverflow,
    isLargeRepoDoc: true
  }
]

const INITIAL_FOLDERS: ReadonlyArray<ArtifactFolder> = [
  {
    id: "fld-specs",
    name: "Core Specs & Effect Schemas",
    itemCount: 14,
    updatedAt: "Synced 3m ago",
    acl: "Editor",
    pinned: true
  },
  {
    id: "fld-traces",
    name: "Benchmark Flamegraphs & Diffs",
    itemCount: 9,
    updatedAt: "Synced 18m ago",
    acl: "Commenter",
    pinned: true
  },
  {
    id: "fld-runbooks",
    name: "External Audit & Release Notes",
    itemCount: 6,
    updatedAt: "Synced 2h ago",
    acl: "Viewer",
    pinned: false
  }
]

const INITIAL_SESSIONS: ReadonlyArray<MobileSession> = [
  {
    id: "ses-1",
    title: "Approve migration lockfile & port lease policy",
    repoBranch: "openagents · feat/rag-shelf",
    status: "needs_input",
    summary: "Awaiting confirmation on domain allowlist before running integration suite.",
    age: "2m",
    diffStat: "+184 -22"
  },
  {
    id: "ses-2",
    title: "Dual-segment KV -> Hybrid RAG cutover verifier",
    repoBranch: "openagents · feat/rag-shelf",
    status: "ready_for_review",
    summary: "All 42 Vitest checks green; patch ready for merge review.",
    age: "11m",
    diffStat: "+312 -49"
  },
  {
    id: "ses-3",
    title: "Ultracode multi-verifier pass on DeviceRegistry",
    repoBranch: "psionic-runtime · main",
    status: "working",
    summary: "Verifier 3/4 checking Ed25519 replay window invariants...",
    age: "Live",
    diffStat: "+96 -14"
  },
  {
    id: "ses-4",
    title: "Normalize mobile bottom-sheet safe-area tokens",
    repoBranch: "openagents · fix/mobile-sheet",
    status: "completed",
    summary: "Merged cleanly into main after visual snapshot verification.",
    age: "3h",
    diffStat: "+64 -31"
  },
  {
    id: "ses-5",
    title: "Legacy WebSocket v1 transport deprecation audit",
    repoBranch: "psionic-runtime · archive/ws-v1",
    status: "archived",
    summary: "Archived with signed transcript digest SHA256:4a91e0.",
    age: "4d",
    diffStat: "+12 -408"
  }
]

const INITIAL_PAIRED_HOSTS: ReadonlyArray<typeof PairedHostSchema.Type> = [
  {
    id: "host-mbp",
    name: "MacBook Pro",
    workspace: "~/work/openagents",
    online: true,
    bound: true,
    fingerprint: "SHA256:9c:41:e8:02",
    rtt: "14ms"
  },
  {
    id: "host-linux",
    name: "Linux Buildbox",
    workspace: "~/work/openagents-ci",
    online: true,
    bound: false,
    fingerprint: "SHA256:3b:18:7d:f4",
    rtt: "38ms"
  }
]

const EFFORT_SPECS: Record<
  EffortTier,
  { readonly label: string; readonly budget: string; readonly detail: string; readonly tone: BadgeTone }
> = {
  low: { label: "Low", budget: "0.4x · Fast", detail: "Single-pass patch + syntax lint.", tone: "neutral" },
  medium: { label: "Medium", budget: "1.0x · Balanced", detail: "Standard plan + unit test check.", tone: "info" },
  high: { label: "High", budget: "1.8x · Deep", detail: "Extended reasoning + full suite.", tone: "cyan" },
  max: { label: "Max", budget: "2.8x · Exhaustive", detail: "Multi-hypothesis + edge-case fuzz.", tone: "warn" },
  ultracode: {
    label: "Ultracode",
    budget: "4.5x · Swarm Verify",
    detail: "Parallel synthesis + 4-verifier AST & invariant consensus loop.",
    tone: "violet"
  }
}

export const ProjectsShelfAndMobileContinuityProps = Schema.Struct({
  surface: Schema.Literals(["desktop_projects", "mobile_continuity"]),
  ragOverflowDefault: Schema.Boolean,
  triageFilter: Schema.Literals([
    "all",
    "needs_input",
    "ready_for_review",
    "working",
    "completed",
    "archived"
  ]),
  mobileSheet: Schema.Literals(["none", "devices", "cloud_network", "effort_usage"]),
  networkTier: Schema.Literals(["none", "limited", "full"]),
  effortLevel: Schema.Literals(["low", "medium", "high", "max", "ultracode"])
})
export type ProjectsShelfAndMobileContinuityProps =
  typeof ProjectsShelfAndMobileContinuityProps.Type

const ProjectsShelfModel = Schema.Struct({
  syncedKey: Schema.String,
  surface: Schema.Literals(["desktop_projects", "mobile_continuity"]),
  systemInstructions: Schema.String,
  instructionsPinned: Schema.Boolean,
  tonePreset: Schema.String,
  knowledgeFiles: Schema.Array(KnowledgeFileSchema),
  artifactFolders: Schema.Array(ArtifactFolderSchema),
  triageFilter: Schema.Literals([
    "all",
    "needs_input",
    "ready_for_review",
    "working",
    "completed",
    "archived"
  ]),
  sessions: Schema.Array(MobileSessionSchema),
  selectedSessionId: Schema.String,
  mobileSheet: Schema.Literals(["none", "devices", "cloud_network", "effort_usage"]),
  pairedHosts: Schema.Array(PairedHostSchema),
  copiedPairingCmd: Schema.Boolean,
  selectedRepo: Schema.String,
  selectedBranch: Schema.String,
  networkTier: Schema.Literals(["none", "limited", "full"]),
  allowedDomains: Schema.Array(Schema.String),
  domainDraft: Schema.String,
  effortLevel: Schema.Literals(["low", "medium", "high", "max", "ultracode"])
})
type Model = typeof ProjectsShelfModel.Type

const ProjectsShelfMsg = UiSchema.TaggedEnum({
  SyncProps: {
    syncedKey: Schema.String,
    props: ProjectsShelfAndMobileContinuityProps
  },
  SetSurface: { surface: Schema.Literals(["desktop_projects", "mobile_continuity"]) },
  UpdateInstructions: { value: Schema.String },
  ApplyTonePreset: { preset: Schema.String, template: Schema.String },
  ToggleInstructionsPin: {},
  ToggleFileIncluded: { id: Schema.String },
  ToggleFilePin: { id: Schema.String },
  MoveFile: { id: Schema.String, dir: Schema.Literals(["up", "down"]) },
  ToggleLargeRepoDocsPack: {},
  SetFolderAcl: { id: Schema.String, acl: Schema.Literals(["Viewer", "Commenter", "Editor"]) },
  ToggleFolderPin: { id: Schema.String },
  MoveFolder: { id: Schema.String, dir: Schema.Literals(["up", "down"]) },
  SetTriageFilter: {
    filter: Schema.Literals([
      "all",
      "needs_input",
      "ready_for_review",
      "working",
      "completed",
      "archived"
    ])
  },
  SelectSession: { id: Schema.String },
  ArchiveSelectedSession: {},
  SetMobileSheet: {
    sheet: Schema.Literals(["none", "devices", "cloud_network", "effort_usage"])
  },
  BindPairedHost: { id: Schema.String },
  CopyPairingCommand: {},
  SelectRepo: { repo: Schema.String },
  SelectBranch: { branch: Schema.String },
  SetNetworkTier: { tier: Schema.Literals(["none", "limited", "full"]) },
  UpdateDomainDraft: { value: Schema.String },
  AddAllowedDomain: {},
  RemoveAllowedDomain: { domain: Schema.String },
  SetEffortLevel: {
    effort: Schema.Literals(["low", "medium", "high", "max", "ultracode"])
  }
})
type Msg = typeof ProjectsShelfMsg.Type

const moveArrayItem = <T extends { readonly id: string }>(
  list: ReadonlyArray<T>,
  id: string,
  dir: "up" | "down"
): ReadonlyArray<T> => {
  const idx = list.findIndex((item) => item.id === id)
  const swap = dir === "up" ? idx - 1 : idx + 1
  if (idx < 0 || swap < 0 || swap >= list.length) return list
  const next = [...list]
  const tmp = next[idx]!
  next[idx] = next[swap]!
  next[swap] = tmp
  return next
}

const triageRingOptions = (status: SessionTriageState): RingGlyphOptions => {
  switch (status) {
    case "needs_input":
      return { state: "semantic", tone: "warn", size: 12, label: "Needs input" }
    case "ready_for_review":
      return { state: "semantic", tone: "info", size: 12, label: "Ready for review" }
    case "working":
      return { state: "working", size: 12, label: "Working" }
    case "completed":
      return { state: "semantic", tone: "ok", size: 12, label: "Completed" }
    case "archived":
      return { state: "idle", settled: true, size: 12, label: "Archived" }
  }
}

const cardBox = (bg: string = DL.surface0) => ({
  padding: "12px 14px",
  borderRadius: "10px",
  background: bg,
  border: `1px solid ${DL.hairline}`,
  display: "flex",
  flexDirection: "column" as const,
  gap: "8px"
})

const renderDesktopProjectsView = (h: Html.H<Msg>, model: Model) => {
  const instrK = model.instructionsPinned ? 6 : 2
  const activeFiles = model.knowledgeFiles.filter((f) => f.included)
  const pinnedK = instrK + activeFiles.filter((f) => f.pinned).reduce((s, f) => s + f.tokensK, 0)
  const dynamicK = activeFiles.filter((f) => !f.pinned).reduce((s, f) => s + f.tokensK, 0)
  const totalK = pinnedK + dynamicK
  const pct = Math.round((totalK / WINDOW_CAPACITY_K) * 100)
  const isRagMode = totalK > WINDOW_CAPACITY_K
  const scaleMax = isRagMode ? Math.max(totalK, 340) : WINDOW_CAPACITY_K
  const seg1Pct = Math.min(100, Math.round((pinnedK / scaleMax) * 100))
  const seg2Pct = Math.min(100 - seg1Pct, Math.round((dynamicK / scaleMax) * 100))
  const cutoverPct = Math.round((WINDOW_CAPACITY_K / scaleMax) * 100)
  const anyLargeIncluded = model.knowledgeFiles.some((f) => f.isLargeRepoDoc && f.included)

  return h.div
    .style({
      maxWidth: "1440px",
      width: "100%",
      margin: "0 auto",
      padding: "16px",
      display: "grid",
      gridTemplateColumns: "minmax(340px, 1fr) minmax(460px, 1.35fr)",
      gap: "16px"
    })
    .children(
      h.div
        .style({ display: "flex", flexDirection: "column", gap: "12px" })
        .children(
          h.div.style(cardBox()).children(
            SectionEyebrow(
              h,
              "Project Overview",
              ToneBadge(h, { label: "~/work/openagents", tone: "cyan", mono: true, icon: "folder" })
            ),
            h.div
              .style({ fontSize: "15px", fontWeight: "600", color: DL.inkPrimary })
              .children("Psionic Runtime & Multi-Agent Kernel"),
            h.div
              .style({ fontSize: "12px", color: DL.inkMuted })
              .children("Persistent workspace instructions, Effect schemas, and shared team artifact shelves.")
          ),
          h.div.style(cardBox()).children(
            SectionEyebrow(
              h,
              "Pinned System & Tone Instructions",
              PillButton(h, {
                label: model.instructionsPinned ? "Pinned · 6k KV" : "Unpinned · 2k",
                compact: true,
                tone: model.instructionsPinned ? "ok" : "neutral",
                icon: "pin",
                testId: "toggle-instructions-pin",
                onClick: ProjectsShelfMsg.ToggleInstructionsPin()
              })
            ),
            h.div.style({ display: "flex", gap: "6px", flexWrap: "wrap" }).children(
              ...(
                [
                  ["Crisp Systems", "Prefer concise Effect TS schemas, deterministic MVU state, and zero-copy diffs."],
                  ["Formal Spec", "State explicit pre/post invariants, protocol wire frames, and failure bounds."],
                  ["Diff-First", "Lead with minimal unified patches and verification commands before prose."]
                ] as const
              ).map(([preset, template]) =>
                PillButton(h, {
                  label: preset,
                  compact: true,
                  active: model.tonePreset === preset,
                  onClick: ProjectsShelfMsg.ApplyTonePreset({ preset, template })
                })
              )
            ),
            h.textarea
              .attrs({ rows: "3", "aria-label": "Pinned System and Tone Instructions", "data-testid": "project-instructions-input" })
              .value(model.systemInstructions)
              .on("input", ({ value }) => ProjectsShelfMsg.UpdateInstructions({ value }))
              .style({
                background: DL.void,
                color: DL.inkPrimary,
                border: `1px solid ${DL.hairline}`,
                borderRadius: "7px",
                padding: "8px 10px",
                fontFamily: DL.fontMono,
                fontSize: "11.5px",
                resize: "vertical"
              })
          ),
          h.div.style(cardBox()).children(
            SectionEyebrow(h, "Shared Artifact Folders · ACL & Order"),
            ...model.artifactFolders.map((fld) =>
              h.div
                .key(fld.id)
                .style({
                  padding: "9px 10px",
                  borderRadius: "8px",
                  background: DL.void,
                  border: `1px solid ${fld.pinned ? DL.hairlineStrong : DL.hairline}`,
                  display: "flex",
                  flexDirection: "column",
                  gap: "7px"
                })
                .children(
                  h.div.style({ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }).children(
                    h.span.style({ color: DL.inkPrimary, fontWeight: "600", fontSize: "12.5px" }).children(fld.name),
                    h.span.style({ fontFamily: DL.fontMono, fontSize: "11px", color: DL.inkMuted }).children(`${fld.itemCount} items · ${fld.updatedAt}`)
                  ),
                  h.div.style({ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
                    SegmentedGroup(h, {
                      value: fld.acl,
                      testIdPrefix: `acl-${fld.id}`,
                      onSelect: (acl) => ProjectsShelfMsg.SetFolderAcl({ id: fld.id, acl }),
                      items: [
                        { value: "Viewer", label: "Viewer" },
                        { value: "Commenter", label: "Commenter" },
                        { value: "Editor", label: "Editor" }
                      ]
                    }),
                    h.div.style({ display: "flex", gap: "4px" }).children(
                      PillButton(h, {
                        label: fld.pinned ? "Pinned" : "Pin",
                        compact: true,
                        tone: fld.pinned ? "cyan" : undefined,
                        icon: "pin",
                        onClick: ProjectsShelfMsg.ToggleFolderPin({ id: fld.id })
                      }),
                      PillButton(h, { label: "↑", compact: true, mono: true, onClick: ProjectsShelfMsg.MoveFolder({ id: fld.id, dir: "up" }) }),
                      PillButton(h, { label: "↓", compact: true, mono: true, onClick: ProjectsShelfMsg.MoveFolder({ id: fld.id, dir: "down" }) })
                    )
                  )
                )
            )
          )
        ),
      h.div
        .style({ display: "flex", flexDirection: "column", gap: "12px" })
        .children(
          h.div
            .attrs({ "data-testid": "dual-segment-rag-meter" })
            .style({
              ...cardBox(DL.surface1),
              border: `1px solid ${isRagMode ? DL.violetBorder : DL.okBorder}`
            })
            .children(
              SectionEyebrow(
                h,
                "Dual-Segment Context Capacity Meter",
                ToneBadge(h, {
                  label: isRagMode
                    ? `Automatic RAG Hybrid Search Mode · ${pct}% Corpus`
                    : `Full-Context In-Window Mode · ${pct}% KV-Cached`,
                  tone: isRagMode ? "violet" : "ok",
                  icon: isRagMode ? "database" : "zap"
                })
              ),
              h.div.style({ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
                h.span.style({ fontFamily: DL.fontMono, fontSize: "11.5px", color: DL.inkBody }).children(
                  isRagMode
                    ? `${pinnedK}k KV-Pinned + ${dynamicK}k Hybrid BM25/Vector Indexed (${dynamicK * 4} chunks · 200k window cutover)`
                    : `${totalK}k / ${WINDOW_CAPACITY_K}k tok (${pct}% <= 100%) · 100% Exact Attention Prefix KV-Cached`
                ),
                PillButton(h, {
                  label: anyLargeIncluded ? "Remove Large Repo Docs (-170k)" : "+ Add Large Repo Docs (+170k -> RAG)",
                  compact: true,
                  tone: anyLargeIncluded ? "warn" : "violet",
                  icon: "layers",
                  testId: "toggle-large-repo-pack",
                  onClick: ProjectsShelfMsg.ToggleLargeRepoDocsPack()
                })
              ),
              h.div
                .style({
                  position: "relative",
                  height: "16px",
                  borderRadius: "999px",
                  background: DL.void,
                  border: `1px solid ${DL.hairlineStrong}`,
                  overflow: "hidden",
                  display: "flex"
                })
                .children(
                  h.div.style({ width: `${seg1Pct}%`, background: DL.ok, transition: "width 180ms ease" }),
                  h.div.style({ width: `${seg2Pct}%`, background: isRagMode ? DL.violet : DL.info, transition: "width 180ms ease" }),
                  h.div.style({
                    position: "absolute",
                    left: `${cutoverPct}%`,
                    top: "0",
                    bottom: "0",
                    width: "2px",
                    background: DL.warn
                  })
                ),
              h.div.style({ display: "flex", justifyContent: "space-between", fontSize: "11px", fontFamily: DL.fontMono, color: DL.inkMuted }).children(
                h.span.style({ color: DL.ok }).children(`■ Seg 1 · Pinned KV Cache: ${pinnedK}k`),
                h.span.style({ color: isRagMode ? DL.violet : DL.info }).children(
                  isRagMode ? `■ Seg 2 · Hybrid RAG Spillover: ${dynamicK}k` : `■ Seg 2 · In-Window Active Docs: ${dynamicK}k`
                ),
                h.span.style({ color: DL.warn }).children(`Threshold: ${WINDOW_CAPACITY_K}k (100%)`)
              )
            ),
          h.div.style(cardBox()).children(
            SectionEyebrow(h, "Project Knowledge Shelf · Files & Repo Packs"),
            ...model.knowledgeFiles.map((file) =>
              h.div
                .key(file.id)
                .style({
                  padding: "8px 10px",
                  borderRadius: "8px",
                  background: DL.void,
                  border: `1px solid ${file.included ? DL.hairlineStrong : DL.hairlineSubtle}`,
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "8px",
                  flexWrap: "wrap"
                })
                .children(
                  h.div.style({ display: "flex", flexDirection: "column", gap: "2px" }).children(
                    h.div.style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
                      h.span.style({ color: file.included ? DL.inkPrimary : DL.inkMuted, fontWeight: "600", fontSize: "12.5px" }).children(file.name),
                      ToneBadge(h, {
                        label: !file.included
                          ? "Muted"
                          : file.pinned
                            ? "KV-Pinned"
                            : isRagMode
                              ? "Hybrid RAG"
                              : "In-Window KV",
                        tone: !file.included ? "neutral" : file.pinned ? "ok" : isRagMode ? "violet" : "info",
                        mono: true
                      })
                    ),
                    h.span.style({ fontFamily: DL.fontMono, fontSize: "11px", color: DL.inkMuted }).children(`${file.path} · ${file.folderLabel} · ${file.tokensK}k tok`)
                  ),
                  h.div.style({ display: "flex", gap: "4px", alignItems: "center" }).children(
                    PillButton(h, {
                      label: file.included ? "Included" : `+ Include (${file.tokensK}k)`,
                      compact: true,
                      tone: file.included ? "ok" : file.isLargeRepoDoc ? "violet" : undefined,
                      testId: `toggle-file-${file.id}`,
                      onClick: ProjectsShelfMsg.ToggleFileIncluded({ id: file.id })
                    }),
                    PillButton(h, {
                      label: file.pinned ? "Pinned" : "Pin",
                      compact: true,
                      active: file.pinned,
                      icon: "pin",
                      onClick: ProjectsShelfMsg.ToggleFilePin({ id: file.id })
                    }),
                    PillButton(h, { label: "↑", compact: true, mono: true, onClick: ProjectsShelfMsg.MoveFile({ id: file.id, dir: "up" }) }),
                    PillButton(h, { label: "↓", compact: true, mono: true, onClick: ProjectsShelfMsg.MoveFile({ id: file.id, dir: "down" }) })
                  )
                )
            )
          )
        )
    )
}

const usageMeterRow = <M>(
  h: Html.H<M>,
  label: string,
  pct: number,
  countdown: string,
  color: string
) =>
  h.div.style({ display: "flex", flexDirection: "column", gap: "4px" }).children(
    h.div.style({ display: "flex", justifyContent: "space-between", fontSize: "11px", fontFamily: DL.fontMono }).children(
      h.span.style({ color: DL.inkPrimary }).children(`${label} · ${pct}%`),
      h.span.style({ color: DL.inkMuted }).children(countdown)
    ),
    h.div.style({ height: "7px", borderRadius: "999px", background: DL.void, border: `1px solid ${DL.hairline}`, overflow: "hidden" }).children(
      h.div.style({ width: `${pct}%`, height: "100%", background: color })
    )
  )

const renderMobileContinuityView = (h: Html.H<Msg>, model: Model) => {
  const boundHost = model.pairedHosts.find((d) => d.bound) ?? model.pairedHosts[0]!
  const visibleSessions =
    model.triageFilter === "all"
      ? model.sessions
      : model.sessions.filter((s) => s.status === model.triageFilter)
  const effortSpec = EFFORT_SPECS[model.effortLevel]
  const pairingCmd = `psionic remote-control --bind ${boundHost.workspace} --device-registry`

  return h.div
    .style({
      maxWidth: "1120px",
      width: "100%",
      margin: "0 auto",
      padding: "16px",
      display: "flex",
      flexWrap: "wrap",
      justifyContent: "center",
      alignItems: "flex-start",
      gap: "20px"
    })
    .children(
      // Paired Desktop Daemon Continuity Strip / Side Telemetry
      h.div.style({ ...cardBox(), flex: "1 1 310px", maxWidth: "420px" }).children(
        SectionEyebrow(
          h,
          "Paired Daemon Continuity",
          ToneBadge(h, { label: `Lease Active · ${boundHost.rtt}`, tone: "ok", icon: "check-circle", mono: true })
        ),
        h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
          RingGlyph(h, { state: "semantic", tone: "ok", size: 12, label: "Daemon Online" }),
          h.span.style({ color: DL.inkPrimary, fontWeight: "600", fontSize: "13.5px" }).children(
            `${boundHost.name} · Online · ${boundHost.workspace}`
          )
        ),
        h.div.style({ fontFamily: DL.fontMono, fontSize: "11px", color: DL.inkMuted }).children(
          `DeviceRegistry ${boundHost.fingerprint} · Repo ${model.selectedRepo}@${model.selectedBranch}`
        ),
        h.div.style({ display: "flex", gap: "6px", flexWrap: "wrap" }).children(
          ToneBadge(h, { label: `Effort: ${effortSpec.label}`, tone: effortSpec.tone, icon: "zap" }),
          ToneBadge(h, { label: `Net: ${model.networkTier}`, tone: model.networkTier === "none" ? "warn" : "info", icon: "globe" })
        ),
        SectionEyebrow(h, "Mobile Bottom Sheet Inspector"),
        h.div.style({ display: "flex", gap: "6px", flexWrap: "wrap" }).children(
          ...(
            [
              ["devices", "Paired Devices"],
              ["cloud_network", "Cloud & Network"],
              ["effort_usage", "Effort & Usage"],
              ["none", "Hide Sheet"]
            ] as const
          ).map(([sheet, label]) =>
            PillButton(h, {
              label,
              compact: true,
              active: model.mobileSheet === sheet,
              testId: `sheet-tab-${sheet}`,
              onClick: ProjectsShelfMsg.SetMobileSheet({ sheet })
            })
          )
        )
      ),
      // Authentic 390px Darklit Mobile Frame
      h.div
        .attrs({ "data-testid": "mobile-390-frame" })
        .style({
          width: "390px",
          minWidth: "390px",
          maxWidth: "390px",
          minHeight: "740px",
          borderRadius: "32px",
          background: DL.void,
          border: `1px solid ${DL.hairlineStrong}`,
          boxShadow: "0 20px 50px rgba(0,0,0,0.65)",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          overflow: "hidden"
        })
        .children(
          h.div.style({ display: "flex", flexDirection: "column" }).children(
            // Mobile Status Bar + Daemon Pill
            h.div
              .style({
                padding: "10px 16px 8px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                borderBottom: `1px solid ${DL.hairlineSubtle}`,
                background: DL.surface0
              })
              .children(
                h.span.style({ fontFamily: DL.fontMono, fontSize: "11.5px", fontWeight: "600", color: DL.inkPrimary }).children("9:41"),
                h.div.style({ display: "inline-flex", alignItems: "center", gap: "6px" }).children(
                  Icon(h, { name: "smartphone", size: 12 }),
                  RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
                  h.span.style({ fontFamily: DL.fontMono, fontSize: "11px", color: DL.ok }).children(`${boundHost.name} · Online`)
                )
              ),
            // 6-State Session Triage Filter Strip
            h.div
              .style({
                padding: "10px 12px",
                display: "flex",
                gap: "5px",
                flexWrap: "wrap",
                borderBottom: `1px solid ${DL.hairline}`
              })
              .children(
                ...(
                  [
                    ["all", "All"],
                    ["needs_input", "Needs input"],
                    ["ready_for_review", "Ready for review"],
                    ["working", "Working"],
                    ["completed", "Completed"],
                    ["archived", "Archived"]
                  ] as const
                ).map(([filter, label]) =>
                  PillButton(h, {
                    label,
                    compact: true,
                    active: model.triageFilter === filter,
                    testId: `triage-filter-${filter}`,
                    onClick: ProjectsShelfMsg.SetTriageFilter({ filter })
                  })
                )
              ),
            // Session Triage List with RingGlyphs
            h.div.style({ padding: "10px 12px", display: "flex", flexDirection: "column", gap: "7px" }).children(
              ...visibleSessions.map((ses) => {
                const selected = ses.id === model.selectedSessionId
                return h.div
                  .key(ses.id)
                  .on("click", ProjectsShelfMsg.SelectSession({ id: ses.id }))
                  .style({
                    padding: "9px 10px",
                    borderRadius: "10px",
                    background: selected ? DL.surface1 : DL.surface0,
                    border: `1px solid ${selected ? DL.hairlineStrong : DL.hairline}`,
                    display: "flex",
                    flexDirection: "column",
                    gap: "4px",
                    cursor: "pointer"
                  })
                  .children(
                    h.div.style({ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }).children(
                      h.div.style({ display: "flex", alignItems: "center", gap: "7px", minWidth: "0" }).children(
                        RingGlyph(h, triageRingOptions(ses.status)),
                        h.span.style({ color: DL.inkPrimary, fontWeight: "600", fontSize: "12px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }).children(ses.title)
                      ),
                      h.span.style({ fontFamily: DL.fontMono, fontSize: "10.5px", color: DL.ok }).children(ses.diffStat)
                    ),
                    h.div.style({ fontSize: "11px", color: DL.inkMuted }).children(ses.summary),
                    h.div.style({ display: "flex", justifyContent: "space-between", alignItems: "center", fontFamily: DL.fontMono, fontSize: "10.5px", color: DL.inkFaint }).children(
                      h.span(`${ses.repoBranch} · ${ses.age}`),
                      selected && ses.status !== "archived"
                        ? PillButton(h, { label: "Archive", compact: true, onClick: ProjectsShelfMsg.ArchiveSelectedSession() })
                        : null
                    )
                  )
              })
            )
          ),
          // Bottom Sheet Dock inside 390px Frame
          model.mobileSheet === "none"
            ? h.div.style({ padding: "10px", textAlign: "center", borderTop: `1px solid ${DL.hairline}`, background: DL.surface0 }).children(
                PillButton(h, { label: "Open Effort & Usage Sheet", compact: true, icon: "sliders", onClick: ProjectsShelfMsg.SetMobileSheet({ sheet: "effort_usage" }) })
              )
            : h.div
                .attrs({ "data-testid": `mobile-sheet-${model.mobileSheet}` })
                .style({
                  padding: "12px 14px 14px",
                  borderRadius: "18px 18px 0 0",
                  background: DL.surface1,
                  borderTop: `1px solid ${DL.hairlineStrong}`,
                  display: "flex",
                  flexDirection: "column",
                  gap: "9px"
                })
                .children(
                  model.mobileSheet === "devices"
                    ? h.div.style({ display: "flex", flexDirection: "column", gap: "8px" }).children(
                        SectionEyebrow(h, "Paired Devices · DeviceRegistry"),
                        ...model.pairedHosts.map((host) =>
                          h.div.key(host.id).style({ ...cardBox(DL.void), padding: "8px 10px" }).children(
                            h.div.style({ display: "flex", justifyContent: "space-between", alignItems: "center" }).children(
                              h.span.style({ color: DL.inkPrimary, fontWeight: "600", fontSize: "12px" }).children(`${host.name} · Online · ${host.workspace}`),
                              PillButton(h, {
                                label: host.bound ? "Bound" : "Bind",
                                compact: true,
                                tone: host.bound ? "ok" : undefined,
                                onClick: ProjectsShelfMsg.BindPairedHost({ id: host.id })
                              })
                            ),
                            h.span.style({ fontFamily: DL.fontMono, fontSize: "10.5px", color: DL.inkMuted }).children(`Signed ${host.fingerprint} · ${host.rtt}`)
                          )
                        ),
                        h.div.style({ display: "flex", gap: "6px", alignItems: "center", padding: "7px 9px", borderRadius: "8px", background: DL.void, border: `1px solid ${DL.hairline}` }).children(
                          Icon(h, { name: "terminal", size: 12 }),
                          h.span.style({ flex: "1", fontFamily: DL.fontMono, fontSize: "10.5px", color: DL.cyan, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }).children(pairingCmd),
                          PillButton(h, {
                            label: model.copiedPairingCmd ? "Copied" : "Copy",
                            compact: true,
                            tone: model.copiedPairingCmd ? "ok" : undefined,
                            icon: model.copiedPairingCmd ? "check" : "copy",
                            testId: "copy-remote-control-cmd",
                            onClick: ProjectsShelfMsg.CopyPairingCommand()
                          })
                        )
                      )
                    : model.mobileSheet === "cloud_network"
                      ? h.div.style({ display: "flex", flexDirection: "column", gap: "8px" }).children(
                          SectionEyebrow(h, "Cloud Environment & Network Tier"),
                          h.div.style({ display: "flex", gap: "5px", flexWrap: "wrap" }).children(
                            ...["OpenAgentsInc/openagents", "OpenAgentsInc/psionic-runtime"].map((repo) =>
                              PillButton(h, { label: repo.split("/")[1]!, compact: true, mono: true, icon: "folder", active: model.selectedRepo === repo, onClick: ProjectsShelfMsg.SelectRepo({ repo }) })
                            ),
                            ...["main", "feat/rag-shelf"].map((branch) =>
                              PillButton(h, { label: branch, compact: true, mono: true, icon: "git-branch", active: model.selectedBranch === branch, onClick: ProjectsShelfMsg.SelectBranch({ branch }) })
                            )
                          ),
                          SegmentedGroup(h, {
                            value: model.networkTier,
                            testIdPrefix: "net-tier",
                            onSelect: (tier) => ProjectsShelfMsg.SetNetworkTier({ tier }),
                            items: [
                              { value: "none", label: "None" },
                              { value: "limited", label: "Limited (Allowlist)" },
                              { value: "full", label: "Full" }
                            ]
                          }),
                          h.div.style({ display: "flex", gap: "5px", flexWrap: "wrap" }).children(
                            ...model.allowedDomains.map((domain) =>
                              PillButton(h, {
                                label: `${domain} ×`,
                                compact: true,
                                mono: true,
                                tone: model.networkTier === "limited" ? "cyan" : "neutral",
                                onClick: ProjectsShelfMsg.RemoveAllowedDomain({ domain })
                              })
                            )
                          ),
                          h.div.style({ display: "flex", gap: "6px" }).children(
                            h.input
                              .attrs({ type: "text", placeholder: "Add domain (e.g. pkg.pr.new)", "aria-label": "Allowlist domain" })
                              .value(model.domainDraft)
                              .on("input", ({ value }) => ProjectsShelfMsg.UpdateDomainDraft({ value }))
                              .style({ flex: "1", background: DL.void, color: DL.inkPrimary, border: `1px solid ${DL.hairline}`, borderRadius: "7px", padding: "5px 8px", fontFamily: DL.fontMono, fontSize: "11px" }),
                            PillButton(h, { label: "+ Add", compact: true, primary: true, testId: "add-domain-btn", onClick: ProjectsShelfMsg.AddAllowedDomain() })
                          )
                        )
                      : h.div.style({ display: "flex", flexDirection: "column", gap: "8px" }).children(
                          SectionEyebrow(h, "Effort Tier & Usage Meters", ToneBadge(h, { label: effortSpec.budget, tone: effortSpec.tone, mono: true })),
                          h.div.style({ display: "flex", gap: "4px", flexWrap: "wrap" }).children(
                            ...(["low", "medium", "high", "max", "ultracode"] as const).map((effort) =>
                              PillButton(h, {
                                label: EFFORT_SPECS[effort].label,
                                compact: true,
                                tone: model.effortLevel === effort ? EFFORT_SPECS[effort].tone : undefined,
                                active: model.effortLevel === effort,
                                testId: `effort-${effort}`,
                                onClick: ProjectsShelfMsg.SetEffortLevel({ effort })
                              })
                            )
                          ),
                          h.div.style({ fontSize: "11px", color: DL.inkBody }).children(effortSpec.detail),
                          usageMeterRow(h, "Context Window", 71, "Resets in 00h 47m", DL.cyan),
                          usageMeterRow(h, "Weekly Usage", 68, "Resets in 2d 14h", DL.violet)
                        )
                )
        )
    )
}

export const ProjectsShelfAndMobileContinuity = Html.component({
  name: "ProjectsShelfAndMobileContinuity",
  props: ProjectsShelfAndMobileContinuityProps,
  model: ProjectsShelfModel,
  message: ProjectsShelfMsg,
  restore: false
}).make({
  init: ($) => ({
    syncedKey: JSON.stringify($.props),
    surface: $.props.surface,
    systemInstructions:
      "Prefer concise Effect TS schemas, deterministic MVU state, and zero-copy diffs.",
    instructionsPinned: true,
    tonePreset: "Crisp Systems",
    knowledgeFiles: [...buildKnowledgeFiles($.props.ragOverflowDefault)],
    artifactFolders: [...INITIAL_FOLDERS],
    triageFilter: $.props.triageFilter,
    sessions: [...INITIAL_SESSIONS],
    selectedSessionId: "ses-1",
    mobileSheet: $.props.mobileSheet,
    pairedHosts: [...INITIAL_PAIRED_HOSTS],
    copiedPairingCmd: false,
    selectedRepo: "OpenAgentsInc/openagents",
    selectedBranch: "feat/rag-shelf",
    networkTier: $.props.networkTier,
    allowedDomains: ["api.github.com", "registry.npmjs.org", "crates.io"],
    domainDraft: "",
    effortLevel: $.props.effortLevel
  }),
  subscriptions: ({ model, props }) => {
    const nextKey = JSON.stringify(props)
    const subs: Array<Subscription.Subscription<Msg> | false> = [
      nextKey !== model.syncedKey &&
        Subscription.make("sync-projects-mobile-props", [nextKey], ([key]) =>
          Stream.succeed<Msg>(
            ProjectsShelfMsg.SyncProps({ syncedKey: key, props })
          )
        )
    ]
    return subs
  },
  update: {
    SyncProps: ($, { syncedKey, props }) =>
      $.evolve({
        syncedKey,
        surface: props.surface,
        knowledgeFiles: [...buildKnowledgeFiles(props.ragOverflowDefault)],
        triageFilter: props.triageFilter,
        mobileSheet: props.mobileSheet,
        networkTier: props.networkTier,
        effortLevel: props.effortLevel
      }),
    SetSurface: ($, { surface }) => $.evolve({ surface }),
    UpdateInstructions: ($, { value }) => $.evolve({ systemInstructions: value }),
    ApplyTonePreset: ($, { preset, template }) =>
      $.evolve({ tonePreset: preset, systemInstructions: template }),
    ToggleInstructionsPin: ($) =>
      $.evolve({ instructionsPinned: !$.model.instructionsPinned }),
    ToggleFileIncluded: ($, { id }) =>
      $.evolve({
        knowledgeFiles: $.model.knowledgeFiles.map((f) =>
          f.id === id ? { ...f, included: !f.included } : f
        )
      }),
    ToggleFilePin: ($, { id }) =>
      $.evolve({
        knowledgeFiles: $.model.knowledgeFiles.map((f) =>
          f.id === id ? { ...f, pinned: !f.pinned } : f
        )
      }),
    MoveFile: ($, { id, dir }) =>
      $.evolve({ knowledgeFiles: moveArrayItem($.model.knowledgeFiles, id, dir) }),
    ToggleLargeRepoDocsPack: ($) => {
      const anyOn = $.model.knowledgeFiles.some((f) => f.isLargeRepoDoc && f.included)
      return $.evolve({
        knowledgeFiles: $.model.knowledgeFiles.map((f) =>
          f.isLargeRepoDoc ? { ...f, included: !anyOn } : f
        )
      })
    },
    SetFolderAcl: ($, { id, acl }) =>
      $.evolve({
        artifactFolders: $.model.artifactFolders.map((fld) =>
          fld.id === id ? { ...fld, acl } : fld
        )
      }),
    ToggleFolderPin: ($, { id }) =>
      $.evolve({
        artifactFolders: $.model.artifactFolders.map((fld) =>
          fld.id === id ? { ...fld, pinned: !fld.pinned } : fld
        )
      }),
    MoveFolder: ($, { id, dir }) =>
      $.evolve({ artifactFolders: moveArrayItem($.model.artifactFolders, id, dir) }),
    SetTriageFilter: ($, { filter }) => $.evolve({ triageFilter: filter }),
    SelectSession: ($, { id }) => $.evolve({ selectedSessionId: id }),
    ArchiveSelectedSession: ($) =>
      $.evolve({
        sessions: $.model.sessions.map((s) =>
          s.id === $.model.selectedSessionId ? { ...s, status: "archived" as const } : s
        )
      }),
    SetMobileSheet: ($, { sheet }) => $.evolve({ mobileSheet: sheet }),
    BindPairedHost: ($, { id }) =>
      $.evolve({
        pairedHosts: $.model.pairedHosts.map((host) => ({ ...host, bound: host.id === id })),
        copiedPairingCmd: false
      }),
    CopyPairingCommand: ($) => $.evolve({ copiedPairingCmd: true }),
    SelectRepo: ($, { repo }) => $.evolve({ selectedRepo: repo }),
    SelectBranch: ($, { branch }) => $.evolve({ selectedBranch: branch }),
    SetNetworkTier: ($, { tier }) => $.evolve({ networkTier: tier }),
    UpdateDomainDraft: ($, { value }) => $.evolve({ domainDraft: value }),
    AddAllowedDomain: ($) => {
      const candidate = ($.model.domainDraft.trim() || "pkg.pr.new").toLowerCase()
      return $.evolve({
        domainDraft: "",
        networkTier: "limited",
        allowedDomains: $.model.allowedDomains.includes(candidate)
          ? $.model.allowedDomains
          : [...$.model.allowedDomains, candidate]
      })
    },
    RemoveAllowedDomain: ($, { domain }) =>
      $.evolve({
        allowedDomains: $.model.allowedDomains.filter((d) => d !== domain)
      }),
    SetEffortLevel: ($, { effort }) => $.evolve({ effortLevel: effort })
  },
  view: (h, model) =>
    CanvasShell(
      h,
      { testId: "projects-rag-shelf-mobile-continuity", minHeight: "760px" },
      h.div
        .style({
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "10px",
          padding: "11px 16px",
          background: DL.surface0,
          borderBottom: `1px solid ${DL.hairline}`
        })
        .children(
          h.div.style({ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }).children(
            ToneBadge(h, {
              label: model.surface === "desktop_projects" ? "Projects & Hybrid RAG" : "Mobile Remote Code · 390px",
              tone: model.surface === "desktop_projects" ? "violet" : "cyan",
              icon: model.surface === "desktop_projects" ? "database" : "smartphone"
            }),
            h.span.style({ color: DL.inkPrimary, fontWeight: "600", fontSize: "13.5px" }).children(
              model.surface === "desktop_projects"
                ? "Projects Knowledge Shelf, ACL Folders & Dual-Segment RAG Cutover"
                : "Mobile Session Triage, Paired DeviceRegistry, Cloud Allowlist & Ultracode"
            )
          ),
          SegmentedGroup(h, {
            value: model.surface,
            testIdPrefix: "continuity-surface",
            onSelect: (surface) => ProjectsShelfMsg.SetSurface({ surface }),
            items: [
              { value: "desktop_projects", label: "Desktop Projects & RAG (1440px)", icon: "layers" },
              { value: "mobile_continuity", label: "Mobile Remote Code (390px)", icon: "smartphone" }
            ]
          })
        ),
      model.surface === "desktop_projects"
        ? renderDesktopProjectsView(h, model)
        : renderMobileContinuityView(h, model)
    )
})

export interface ProjectsShelfAndMobileContinuityStoryArgs {
  readonly surface: ContinuitySurface
  readonly ragOverflowDefault: boolean
  readonly triageFilter: SessionTriageFilter
  readonly mobileSheet: MobileBottomSheet
  readonly networkTier: CloudNetworkTier
  readonly effortLevel: EffortTier
}

export const makeProjectsShelfAndMobileContinuityStoryTarget = (
  fixed?: Partial<ProjectsShelfAndMobileContinuityStoryArgs>
): EffectStoryTarget<ProjectsShelfAndMobileContinuityStoryArgs> => ({
  kind: "component",
  component: ProjectsShelfAndMobileContinuity,
  propsFromArgs: (args) => ({
    surface: fixed?.surface ?? args.surface ?? "desktop_projects",
    ragOverflowDefault: fixed?.ragOverflowDefault ?? args.ragOverflowDefault ?? false,
    triageFilter: fixed?.triageFilter ?? args.triageFilter ?? "all",
    mobileSheet: fixed?.mobileSheet ?? args.mobileSheet ?? "devices",
    networkTier: fixed?.networkTier ?? args.networkTier ?? "limited",
    effortLevel: fixed?.effortLevel ?? args.effortLevel ?? "ultracode"
  })
})
