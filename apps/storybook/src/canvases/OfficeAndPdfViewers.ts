import { Schema, Stream } from "effect"
import { Subscription, UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import type { EffectStoryTarget } from "@openagentsinc/storybook-effect-ui"
import {
  type BadgeTone,
  CanvasShell,
  DL,
  PillButton,
  SectionEyebrow,
  SegmentedGroup,
  ToneBadge
} from "./theme.ts"

export type ViewerKind = "pdf" | "xlsx" | "pptx" | "docx"
export type SheetTabId = "economics" | "fleet" | "pricing"

interface PdfCitationSpec {
  readonly id: number
  readonly chipLabel: string
  readonly sectionRef: string
  readonly bboxLabel: string
  readonly confidence: string
  readonly tone: BadgeTone
  readonly borderHex: string
  readonly tintBg: string
  readonly excerpt: string
  readonly answerClaim: string
}

const PDF_CITATIONS: ReadonlyArray<PdfCitationSpec> = [
  {
    id: 1,
    chipLabel: "[1] Prefix Invariance",
    sectionRef: "§3.2 · Attention Sink Anchoring (p. 7)",
    bboxLabel: "bbox [72, 148, 468, 96]",
    confidence: "0.994 IoU",
    tone: "cyan",
    borderHex: DL.cyan,
    tintBg: "rgba(34, 211, 238, 0.11)",
    excerpt:
      "Retaining the initial k = 4 sink tokens alongside 64-token radix-aligned blocks preserves softmax partition normalization across arbitrary context evictions.",
    answerClaim: "Why warm prefix reuse never degrades perplexity across 128k-token multi-turn edits."
  },
  {
    id: 2,
    chipLabel: "[2] Table 4 Results",
    sectionRef: "§3.2 · Table 4 Empirical Stability (p. 7)",
    bboxLabel: "bbox [72, 266, 468, 124]",
    confidence: "0.989 IoU",
    tone: "ok",
    borderHex: DL.ok,
    tintBg: "rgba(52, 211, 153, 0.11)",
    excerpt:
      "Radix-Sink (k=4, 64-tok) achieves PPL 5.41 vs Full-Recompute 5.40 while cutting p50 TTFT from 64.0 ms to 11.8 ms (-81.6%).",
    answerClaim: "Quantitative latency & perplexity parity across 8x H100 replay traces."
  },
  {
    id: 3,
    chipLabel: "[3] Theorem 2 Proof",
    sectionRef: "§3.2 · Theorem 2 Drift Bound (p. 7)",
    bboxLabel: "bbox [72, 412, 468, 104]",
    confidence: "0.991 IoU",
    tone: "warn",
    borderHex: DL.warn,
    tintBg: "rgba(251, 191, 36, 0.11)",
    excerpt:
      "For block-aligned RoPE deltas Δm ≡ 0 (mod 64), L1 attention logit perturbation is upper-bounded by ε <= 1.8e-4 under FP8 E4M3 KV quantization.",
    answerClaim: "Formal bound proving zero RoPE phase drift across incremental SpacePage blocks."
  }
]

interface SheetCellSpec {
  readonly display: string
  readonly formula: string
  readonly rawNum?: number | undefined
  readonly align?: "left" | "right" | undefined
  readonly tone?: "primary" | "ok" | "warn" | "muted" | undefined
}

interface SheetSpec {
  readonly id: SheetTabId
  readonly title: string
  readonly headers: ReadonlyArray<string>
  readonly rows: ReadonlyArray<ReadonlyArray<SheetCellSpec>>
  readonly summaryRow: ReadonlyArray<SheetCellSpec>
}

const SHEETS: Record<SheetTabId, SheetSpec> = {
  economics: {
    id: "economics",
    title: "Token Economics",
    headers: ["Workload", "Monthly Req", "Cache Hit %", "Monthly Cost", "Net Savings"],
    rows: [
      [
        { display: "SpacePage Magic Edit", formula: "\"SpacePage Magic Edit\"", align: "left", tone: "primary" },
        { display: "4,200,000", formula: "4200000", rawNum: 4200000, align: "right" },
        { display: "94.6%", formula: "0.946", rawNum: 94.6, align: "right", tone: "ok" },
        { display: "$1,480.00", formula: "=B2*0.000352", rawNum: 1480, align: "right" },
        { display: "$18,920.00", formula: "=D2*(C2/(1-C2))*0.73", rawNum: 18920, align: "right", tone: "ok" }
      ],
      [
        { display: "Repo Worktree Agent", formula: "\"Repo Worktree Agent\"", align: "left", tone: "primary" },
        { display: "2,850,000", formula: "2850000", rawNum: 2850000, align: "right" },
        { display: "91.2%", formula: "0.912", rawNum: 91.2, align: "right", tone: "ok" },
        { display: "$2,190.00", formula: "=B3*0.000768", rawNum: 2190, align: "right" },
        { display: "$14,610.00", formula: "=D3*6.67", rawNum: 14610, align: "right", tone: "ok" }
      ],
      [
        { display: "PR Review Swarm", formula: "\"PR Review Swarm\"", align: "left", tone: "primary" },
        { display: "1,640,000", formula: "1640000", rawNum: 1640000, align: "right" },
        { display: "88.4%", formula: "0.884", rawNum: 88.4, align: "right", tone: "ok" },
        { display: "$1,120.00", formula: "=B4*0.000683", rawNum: 1120, align: "right" },
        { display: "$7,840.00", formula: "=D4*7.00", rawNum: 7840, align: "right", tone: "ok" }
      ],
      [
        { display: "Automations Triage", formula: "\"Automations Triage\"", align: "left", tone: "primary" },
        { display: "3,110,000", formula: "3110000", rawNum: 3110000, align: "right" },
        { display: "96.1%", formula: "0.961", rawNum: 96.1, align: "right", tone: "ok" },
        { display: "$890.00", formula: "=B5*0.000286", rawNum: 890, align: "right" },
        { display: "$13,450.00", formula: "=D5*15.11", rawNum: 13450, align: "right", tone: "ok" }
      ],
      [
        { display: "PDF Citation Synthesis", formula: "\"PDF Citation Synthesis\"", align: "left", tone: "primary" },
        { display: "920,000", formula: "920000", rawNum: 920000, align: "right" },
        { display: "84.5%", formula: "0.845", rawNum: 84.5, align: "right", tone: "warn" },
        { display: "$760.00", formula: "=B6*0.000826", rawNum: 760, align: "right" },
        { display: "$3,980.00", formula: "=D6*5.24", rawNum: 3980, align: "right", tone: "ok" }
      ],
      [
        { display: "Audio Diarization Post", formula: "\"Audio Diarization Post\"", align: "left", tone: "primary" },
        { display: "680,000", formula: "680000", rawNum: 680000, align: "right" },
        { display: "89.0%", formula: "0.890", rawNum: 89.0, align: "right", tone: "ok" },
        { display: "$410.00", formula: "=B7*0.000603", rawNum: 410, align: "right" },
        { display: "$2,730.00", formula: "=D7*6.66", rawNum: 2730, align: "right", tone: "ok" }
      ]
    ],
    summaryRow: [
      { display: "Total / Weighted Mean", formula: "\"Total / Weighted Mean\"", align: "left", tone: "primary" },
      { display: "13,400,000", formula: "=SUM(B2:B7)", rawNum: 13400000, align: "right", tone: "primary" },
      { display: "92.7%", formula: "=AVERAGE(C2:C7)", rawNum: 92.7, align: "right", tone: "ok" },
      { display: "$6,850.00", formula: "=SUM(D2:D7)", rawNum: 6850, align: "right", tone: "primary" },
      { display: "$61,530.00", formula: "=SUM(E2:E7)", rawNum: 61530, align: "right", tone: "ok" }
    ]
  },
  fleet: {
    id: "fleet",
    title: "GPU Fleet",
    headers: ["Cluster Pool", "GPUs", "HBM Util %", "P50 TTFT (ms)", "Monthly Lease"],
    rows: [
      [
        { display: "us-west-h100-radix-a", formula: "\"us-west-h100-radix-a\"", align: "left", tone: "primary" },
        { display: "32", formula: "32", rawNum: 32, align: "right" },
        { display: "86.4%", formula: "0.864", rawNum: 86.4, align: "right", tone: "ok" },
        { display: "11.8 ms", formula: "11.8", rawNum: 11.8, align: "right", tone: "ok" },
        { display: "$44,800.00", formula: "=B2*1400", rawNum: 44800, align: "right" }
      ],
      [
        { display: "us-east-h100-radix-b", formula: "\"us-east-h100-radix-b\"", align: "left", tone: "primary" },
        { display: "24", formula: "24", rawNum: 24, align: "right" },
        { display: "82.1%", formula: "0.821", rawNum: 82.1, align: "right", tone: "ok" },
        { display: "12.4 ms", formula: "12.4", rawNum: 12.4, align: "right", tone: "ok" },
        { display: "$33,600.00", formula: "=B3*1400", rawNum: 33600, align: "right" }
      ],
      [
        { display: "eu-central-b200-canary", formula: "\"eu-central-b200-canary\"", align: "left", tone: "primary" },
        { display: "16", formula: "16", rawNum: 16, align: "right" },
        { display: "91.8%", formula: "0.918", rawNum: 91.8, align: "right", tone: "warn" },
        { display: "8.9 ms", formula: "8.9", rawNum: 8.9, align: "right", tone: "ok" },
        { display: "$28,800.00", formula: "=B4*1800", rawNum: 28800, align: "right" }
      ]
    ],
    summaryRow: [
      { display: "Fleet Aggregate", formula: "\"Fleet Aggregate\"", align: "left", tone: "primary" },
      { display: "72", formula: "=SUM(B2:B4)", rawNum: 72, align: "right", tone: "primary" },
      { display: "86.8%", formula: "=AVERAGE(C2:C4)", rawNum: 86.8, align: "right", tone: "ok" },
      { display: "11.0 ms", formula: "=AVERAGE(D2:D4)", rawNum: 11.0, align: "right", tone: "ok" },
      { display: "$107,200.00", formula: "=SUM(E2:E4)", rawNum: 107200, align: "right", tone: "primary" }
    ]
  },
  pricing: {
    id: "pricing",
    title: "Pricing",
    headers: ["Tier / SKU", "Cached Input / 1M", "Uncached Input / 1M", "Output / 1M", "Gross Margin"],
    rows: [
      [
        { display: "Psionic Qwen-4 Fast", formula: "\"Psionic Qwen-4 Fast\"", align: "left", tone: "primary" },
        { display: "$0.04", formula: "0.04", rawNum: 0.04, align: "right", tone: "ok" },
        { display: "$0.35", formula: "0.35", rawNum: 0.35, align: "right" },
        { display: "$1.10", formula: "1.10", rawNum: 1.1, align: "right" },
        { display: "74.2%", formula: "=(D2-0.284)/D2", rawNum: 74.2, align: "right", tone: "ok" }
      ],
      [
        { display: "Psionic Deep-Reasoner", formula: "\"Psionic Deep-Reasoner\"", align: "left", tone: "primary" },
        { display: "$0.12", formula: "0.12", rawNum: 0.12, align: "right", tone: "ok" },
        { display: "$1.20", formula: "1.20", rawNum: 1.2, align: "right" },
        { display: "$4.40", formula: "4.40", rawNum: 4.4, align: "right" },
        { display: "69.8%", formula: "=(D3-1.329)/D3", rawNum: 69.8, align: "right", tone: "ok" }
      ],
      [
        { display: "Local Desktop Runtime", formula: "\"Local Desktop Runtime\"", align: "left", tone: "primary" },
        { display: "$0.00", formula: "0", rawNum: 0, align: "right", tone: "ok" },
        { display: "$0.00", formula: "0", rawNum: 0, align: "right", tone: "ok" },
        { display: "$0.00", formula: "0", rawNum: 0, align: "right", tone: "ok" },
        { display: "100.0%", formula: "1.0", rawNum: 100.0, align: "right", tone: "ok" }
      ]
    ],
    summaryRow: [
      { display: "Catalog Mean", formula: "\"Catalog Mean\"", align: "left", tone: "primary" },
      { display: "$0.05", formula: "=AVERAGE(B2:B4)", rawNum: 0.05, align: "right", tone: "ok" },
      { display: "$0.52", formula: "=AVERAGE(C2:C4)", rawNum: 0.52, align: "right", tone: "primary" },
      { display: "$1.83", formula: "=AVERAGE(D2:D4)", rawNum: 1.83, align: "right", tone: "primary" },
      { display: "81.3%", formula: "=AVERAGE(E2:E4)", rawNum: 81.3, align: "right", tone: "ok" }
    ]
  }
}

interface SlideSpec {
  readonly index: number
  readonly tag: string
  readonly title: string
  readonly subtitle: string
  readonly kpis: ReadonlyArray<{ readonly label: string; readonly value: string; readonly delta: string }>
  readonly bullets: ReadonlyArray<string>
  readonly speakerNotes: string
}

const SLIDES: ReadonlyArray<SlideSpec> = [
  {
    index: 0,
    tag: "Q4 ARCHITECTURE REVIEW · SLIDE 1/5",
    title: "Darklit v2 Unified Canvas & Runtime Architecture",
    subtitle: "Sub-15ms interactive prefixes, zero-secret sandboxes, and typed Effect UI MVU across Desktop + Web.",
    kpis: [
      { label: "Warm TTFT (p50)", value: "11.8 ms", delta: "-81.6% vs v3" },
      { label: "KV Prefix Hit Rate", value: "94.6%", delta: "+22.4 pts" },
      { label: "Monthly Fleet Savings", value: "$61.5k", delta: "8x H100 pool" }
    ],
    bullets: [
      "Single pure Effect UI component tree powers Web, Desktop, and Storybook verification.",
      "Every rich artifact (Pages, Sheets, Decks, PDFs) streams incrementally without iframe bloat."
    ],
    speakerNotes:
      "Open with the 11.8ms TTFT headline: emphasize that collaborative SpacePage rewrites and spreadsheet inspections share one unified Darklit MVU state machine."
  },
  {
    index: 1,
    tag: "RADIX KV ENGINE · SLIDE 2/5",
    title: "64-Token Keyed BLAKE3 Radix Block Addressing",
    subtitle: "Immutable parent-chained page digests eliminate attention-sink drift during branch forks.",
    kpis: [
      { label: "Block Granularity", value: "64 tok", delta: "256-bit key" },
      { label: "Cursor Pin Grace", value: "180 sec", delta: "Zero cold spikes" },
      { label: "RoPE Logit Drift", value: "<= 1.8e-4", delta: "FP8 E4M3 verified" }
    ],
    bullets: [
      "Attention sink tokens (k = 4) stay pinned in HBM Tier-0 across context compaction.",
      "Cold branches demote cleanly over RDMA to 192 GB Host DRAM without dropping leases."
    ],
    speakerNotes:
      "Highlight Theorem 2 from our technical paper: 64-token alignment guarantees exact RoPE phase invariance when blocks are spliced."
  },
  {
    index: 2,
    tag: "ZERO-SECRET PROXY · SLIDE 3/5",
    title: "Enclave-Backed Credential Injection & Worktree Isolation",
    subtitle: "Sandboxed agents never read raw OAuth or API secrets inside worktree environment variables.",
    kpis: [
      { label: "Exposed Env Secrets", value: "0", delta: "100% boundary proxy" },
      { label: "MCP Tool Policies", value: "Allow/Ask/Deny", delta: "Per-tool RBAC" },
      { label: "Worktree Boot Time", value: "380 ms", delta: "APFS / OverlayFS" }
    ],
    bullets: [
      "Outbound MCP & GitHub calls traverse `SlackCredentialProxy` / `GitHubAppVault` at the host edge.",
      "Orphan worktrees with stale leases auto-surface dirty diff counts before safe pruning."
    ],
    speakerNotes:
      "Point out how this directly connects our Worktrees Manager and MCP Permission Drawer screens."
  },
  {
    index: 3,
    tag: "MULTIMODAL VERIFICATION · SLIDE 4/5",
    title: "Grounded PDF Bounding Boxes & Audio Action Extraction",
    subtitle: "Every synthesized claim links back to pixel-accurate page coordinates or diarized timestamps.",
    kpis: [
      { label: "Citation BBox IoU", value: "0.991", delta: "Page-level grounding" },
      { label: "Diarization DER", value: "2.4%", delta: "Real-time VAD" },
      { label: "Task Extraction Precision", value: "97.8%", delta: "1-click Linear/Git" }
    ],
    bullets: [
      "Clicking `[1]..[3]` scrolls and illuminates exact vector bounding boxes on technical PDFs.",
      "Meeting recordings stream timestamped speaker turns directly into structured engineering tasks."
    ],
    speakerNotes:
      "Demo clicking citation [2] in the PDF viewer right after this slide if executives ask about hallucination controls."
  },
  {
    index: 4,
    tag: "CANARY ROLLOUT · SLIDE 5/5",
    title: "Production Rollout Roadmap & Fleet Gates",
    subtitle: "7 of 8 canary gates green; 100% traffic cutover scheduled after 24-hour p99 soak.",
    kpis: [
      { label: "Canary Gate Status", value: "7 / 8", delta: "Soak in progress" },
      { label: "Crash-Free Sessions", value: "99.98%", delta: "14-day window" },
      { label: "Target Cutover", value: "T+24h", delta: "Global multi-region" }
    ],
    bullets: [
      "Automated RRULE routines audit p99 regressions every 15 minutes in `#infra-canary`.",
      "Instant 1-flag rollback (`oa.radix.v4_enabled = false`) verified in < 400ms."
    ],
    speakerNotes:
      "Close by asking for sign-off on Gate 8 once the 24-hour EU-Central B200 canary soak completes."
  }
]

interface DocxSectionSpec {
  readonly id: string
  readonly number: string
  readonly heading: string
  readonly body: string
  readonly highlightPhrase: string
  readonly commentId: string
}

const DOCX_SECTIONS: ReadonlyArray<DocxSectionSpec> = [
  {
    id: "sec-1",
    number: "1.0",
    heading: "Executive Summary & Scope",
    body: "This Enterprise Security & Architecture Addendum governs customer-managed worktrees, E2EE mobile pairing, and zero-secret MCP connector execution across OpenAgents Cloud and Desktop.",
    highlightPhrase: "zero-secret MCP connector execution",
    commentId: "cmt-1"
  },
  {
    id: "sec-2",
    number: "2.0",
    heading: "Cryptographic Session & Mobile Pairing Controls",
    body: "All mobile companion sessions negotiate an ephemeral P-256 ECDH HPV3 tunnel verified via a 6-digit Short Authentication String (SAS) out-of-band confirmation before syncing workspace state.",
    highlightPhrase: "6-digit Short Authentication String (SAS)",
    commentId: "cmt-2"
  },
  {
    id: "sec-3",
    number: "3.0",
    heading: "Data Retention & Subprocessor SLA Matrix",
    body: "Transient prefill KV blocks reside strictly in volatile GPU HBM / Host DRAM and are cryptographically zeroized upon lease expiration (<= 180s idle TTL).",
    highlightPhrase: "cryptographically zeroized upon lease expiration",
    commentId: "cmt-3"
  }
]

const DocxCommentSchema = Schema.Struct({
  id: Schema.String,
  sectionId: Schema.String,
  author: Schema.String,
  role: Schema.String,
  body: Schema.String,
  resolved: Schema.Boolean
})

const INITIAL_DOCX_COMMENTS: ReadonlyArray<typeof DocxCommentSchema.Type> = [
  {
    id: "cmt-1",
    sectionId: "sec-1",
    author: "Elena Vance",
    role: "Security Counsel",
    body: "Confirmed with SOC2 auditors: zero-secret edge proxy satisfies CC6.1 without requiring customer VPC peering.",
    resolved: false
  },
  {
    id: "cmt-2",
    sectionId: "sec-2",
    author: "Marcus Chen",
    role: "Staff Cryptography",
    body: "Verified HPV3 QR payload binds Secure Enclave attestation + 6-digit SAS match before issuing device token.",
    resolved: false
  },
  {
    id: "cmt-3",
    sectionId: "sec-3",
    author: "Maya Lin",
    role: "Infra Lead",
    body: "CUDA stream zeroization hook landed in PR #14912; p99 overhead is < 0.08ms.",
    resolved: true
  }
]

export const OfficeAndPdfViewersProps = Schema.Struct({
  activeViewer: Schema.Literals(["pdf", "xlsx", "pptx", "docx"]),
  activeCitationId: Schema.Number,
  activeSheet: Schema.Literals(["economics", "fleet", "pricing"]),
  activeSlideIndex: Schema.Number,
  speakerNotesOpen: Schema.Boolean
})
export type OfficeAndPdfViewersProps = typeof OfficeAndPdfViewersProps.Type

const OfficeAndPdfViewersModel = Schema.Struct({
  syncedKey: Schema.String,
  activeViewer: Schema.Literals(["pdf", "xlsx", "pptx", "docx"]),
  // PDF state
  activeCitationId: Schema.Number,
  // XLSX state
  activeSheet: Schema.Literals(["economics", "fleet", "pricing"]),
  selectedRow: Schema.Number, // 0..rows.length (where rows.length === summary row)
  selectedCol: Schema.Number, // 0..4
  sortCol: Schema.NullOr(Schema.Number),
  sortDirection: Schema.Literals(["asc", "desc"]),
  // PPTX state
  activeSlideIndex: Schema.Number,
  speakerNotesOpen: Schema.Boolean,
  // DOCX state
  activeDocxSectionId: Schema.String,
  docxComments: Schema.Array(DocxCommentSchema)
})

const OfficeAndPdfViewersMsg = UiSchema.TaggedEnum({
  SyncProps: {
    syncedKey: Schema.String,
    activeViewer: Schema.Literals(["pdf", "xlsx", "pptx", "docx"]),
    activeCitationId: Schema.Number,
    activeSheet: Schema.Literals(["economics", "fleet", "pricing"]),
    activeSlideIndex: Schema.Number,
    speakerNotesOpen: Schema.Boolean
  },
  SetViewer: { viewer: Schema.Literals(["pdf", "xlsx", "pptx", "docx"]) },
  SelectCitation: { id: Schema.Number },
  SelectSheet: { sheet: Schema.Literals(["economics", "fleet", "pricing"]) },
  SelectCell: { row: Schema.Number, col: Schema.Number },
  ToggleSortCol: { col: Schema.Number },
  SelectSlide: { index: Schema.Number },
  StepSlide: { delta: Schema.Number },
  ToggleSpeakerNotes: {},
  SelectDocxSection: { sectionId: Schema.String },
  ToggleResolveComment: { commentId: Schema.String }
})

const COL_LETTERS = ["A", "B", "C", "D", "E"] as const

export const OfficeAndPdfViewers = Html.component({
  name: "OfficeAndPdfViewers",
  props: OfficeAndPdfViewersProps,
  model: OfficeAndPdfViewersModel,
  message: OfficeAndPdfViewersMsg,
  restore: false
}).make({
  init: ($) => {
    const sheet = SHEETS[$.props.activeSheet]
    return {
      syncedKey: JSON.stringify($.props),
      activeViewer: $.props.activeViewer,
      activeCitationId: $.props.activeCitationId,
      activeSheet: $.props.activeSheet,
      selectedRow: sheet.rows.length, // default to summary row D8 `=SUM(D2:D7)`!
      selectedCol: 3,
      sortCol: null,
      sortDirection: "desc",
      activeSlideIndex: Math.max(0, Math.min(SLIDES.length - 1, $.props.activeSlideIndex)),
      speakerNotesOpen: $.props.speakerNotesOpen,
      activeDocxSectionId: "sec-1",
      docxComments: [...INITIAL_DOCX_COMMENTS]
    }
  },
  subscriptions: ({ model, props }) => {
    const nextKey = JSON.stringify(props)
    return [
      nextKey !== model.syncedKey &&
        Subscription.make("sync-office-pdf-props", [nextKey], ([key]) =>
          Stream.make(
            OfficeAndPdfViewersMsg.SyncProps({
              syncedKey: key,
              activeViewer: props.activeViewer,
              activeCitationId: props.activeCitationId,
              activeSheet: props.activeSheet,
              activeSlideIndex: props.activeSlideIndex,
              speakerNotesOpen: props.speakerNotesOpen
            })
          )
        )
    ]
  },
  update: {
    SyncProps: ($, p) => {
      const sheet = SHEETS[p.activeSheet]
      return $.evolve({
        syncedKey: p.syncedKey,
        activeViewer: p.activeViewer,
        activeCitationId: p.activeCitationId,
        activeSheet: p.activeSheet,
        selectedRow: sheet.rows.length,
        selectedCol: 3,
        activeSlideIndex: Math.max(0, Math.min(SLIDES.length - 1, p.activeSlideIndex)),
        speakerNotesOpen: p.speakerNotesOpen
      })
    },
    SetViewer: ($, { viewer }) => $.evolve({ activeViewer: viewer }),
    SelectCitation: ($, { id }) => $.evolve({ activeCitationId: id }),
    SelectSheet: ($, { sheet }) => {
      const spec = SHEETS[sheet]
      return $.evolve({
        activeSheet: sheet,
        selectedRow: spec.rows.length,
        selectedCol: 3,
        sortCol: null
      })
    },
    SelectCell: ($, { row, col }) => $.evolve({ selectedRow: row, selectedCol: col }),
    ToggleSortCol: ($, { col }) => {
      if ($.model.sortCol === col) {
        return $.evolve({
          sortDirection: $.model.sortDirection === "desc" ? "asc" : "desc"
        })
      }
      return $.evolve({ sortCol: col, sortDirection: "desc" })
    },
    SelectSlide: ($, { index }) =>
      $.evolve({ activeSlideIndex: (index + SLIDES.length) % SLIDES.length }),
    StepSlide: ($, { delta }) =>
      $.evolve({
        activeSlideIndex: ($.model.activeSlideIndex + delta + SLIDES.length) % SLIDES.length
      }),
    ToggleSpeakerNotes: ($) => $.evolve({ speakerNotesOpen: !$.model.speakerNotesOpen }),
    SelectDocxSection: ($, { sectionId }) => $.evolve({ activeDocxSectionId: sectionId }),
    ToggleResolveComment: ($, { commentId }) =>
      $.evolve({
        docxComments: $.model.docxComments.map((c) =>
          c.id === commentId ? { ...c, resolved: !c.resolved } : c
        )
      })
  },
  view: (h, model) =>
    CanvasShell(
      h,
      { testId: "office-and-pdf-viewers", minHeight: "760px" },
      // Top Viewer Switcher Header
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
          h.div
            .style({ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" })
            .children(
              ToneBadge(h, {
                label:
                  model.activeViewer === "pdf"
                    ? "PDF · BBox Grounding"
                    : model.activeViewer === "xlsx"
                      ? "XLSX · Formula Grid"
                      : model.activeViewer === "pptx"
                        ? "PPTX · 16:9 Stage"
                        : "DOCX · Review Reader",
                tone:
                  model.activeViewer === "pdf"
                    ? "cyan"
                    : model.activeViewer === "xlsx"
                      ? "ok"
                      : model.activeViewer === "pptx"
                        ? "violet"
                        : "info",
                mono: true
              }),
              h.span
                .style({ color: DL.inkPrimary, fontWeight: "600", fontSize: "13.5px" })
                .children(
                  model.activeViewer === "pdf"
                    ? "papers/attention-sink-prefix-stability.pdf (Page 7 / 18)"
                    : model.activeViewer === "xlsx"
                      ? "finance/q4-token-economics-and-fleet.xlsx"
                      : model.activeViewer === "pptx"
                        ? "decks/darklit-v2-architecture-review.pptx"
                        : "legal/enterprise-zero-secret-addendum.docx"
                )
            ),
          SegmentedGroup(h, {
            value: model.activeViewer,
            onSelect: (viewer) => OfficeAndPdfViewersMsg.SetViewer({ viewer }),
            testIdPrefix: "viewer-tab",
            items: [
              { value: "pdf", label: "PDF Citations", icon: "quote" },
              { value: "xlsx", label: ".xlsx Sheet", icon: "file-spreadsheet" },
              { value: "pptx", label: ".pptx Deck", icon: "layers" },
              { value: "docx", label: ".docx Reader", icon: "file-text" }
            ]
          })
        ),

      // Active Viewer Body
      model.activeViewer === "pdf"
        ? renderPdfBoundingBoxViewer(h, model)
        : model.activeViewer === "xlsx"
          ? renderXlsxViewer(h, model)
          : model.activeViewer === "pptx"
            ? renderPptxPlayer(h, model)
            : renderDocxReader(h, model)
    )
})

const renderPdfBoundingBoxViewer = (
  h: Html.H<typeof OfficeAndPdfViewersMsg.Type>,
  model: typeof OfficeAndPdfViewersModel.Type
) => {
  const activeCite =
    PDF_CITATIONS.find((c) => c.id === model.activeCitationId) ?? PDF_CITATIONS[0]!

  return h.div
    .attrs({ "data-testid": "pdf-bbox-viewer" })
    .style({
      display: "grid",
      gridTemplateColumns: "minmax(280px, 340px) minmax(0, 1fr)",
      flex: "1",
      minHeight: "690px"
    })
    .children(
      // Left Grounded Synthesis + Citation Chips Rail
      h.aside
        .style({
          padding: "16px",
          background: DL.surface0,
          borderRight: `1px solid ${DL.hairline}`,
          display: "flex",
          flexDirection: "column",
          gap: "14px"
        })
        .children(
          SectionEyebrow(h, "Grounded Synthesis & Citations"),
          h.div
            .style({
              padding: "12px",
              borderRadius: "9px",
              background: DL.void,
              border: `1px solid ${DL.hairline}`,
              fontSize: "12.5px",
              lineHeight: "1.6",
              color: DL.inkBody
            })
            .children(
              "Click any citation chip below to focus and illuminate its exact bounding box on ",
              h.span
                .style({ color: DL.inkPrimary, fontFamily: DL.fontMono, fontSize: "11.5px" })
                .children("§3.2 (p. 7)"),
              ":"
            ),
          // Clickable Citation Chips
          h.div
            .style({ display: "flex", flexDirection: "column", gap: "8px" })
            .children(
              ...PDF_CITATIONS.map((cite) => {
                const isSelected = cite.id === activeCite.id
                return h.button
                  .key(String(cite.id))
                  .attrs({
                    type: "button",
                    "aria-pressed": `${isSelected}`,
                    "data-testid": `pdf-citation-chip-${cite.id}`
                  })
                  .on("click", OfficeAndPdfViewersMsg.SelectCitation({ id: cite.id }))
                  .style({
                    textAlign: "left",
                    padding: "11px 12px",
                    borderRadius: "9px",
                    background: isSelected ? DL.surface1 : DL.void,
                    border: `1px solid ${isSelected ? cite.borderHex : DL.hairline}`,
                    cursor: "pointer",
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px"
                  })
                  .children(
                    h.div
                      .style({
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "6px"
                      })
                      .children(
                        ToneBadge(h, {
                          label: cite.chipLabel,
                          tone: cite.tone,
                          mono: true
                        }),
                        h.span
                          .style({
                            fontFamily: DL.fontMono,
                            fontSize: "10.5px",
                            color: DL.inkMuted
                          })
                          .children(cite.confidence)
                      ),
                    h.div
                      .style({ fontSize: "12px", color: DL.inkPrimary, fontWeight: "500" })
                      .children(cite.answerClaim),
                    h.div
                      .style({
                        fontFamily: DL.fontMono,
                        fontSize: "10.5px",
                        color: DL.inkMuted
                      })
                      .children(cite.bboxLabel)
                  )
              })
            ),
          // Active BBox Inspector Card
          h.div
            .style({
              marginTop: "auto",
              padding: "12px",
              borderRadius: "9px",
              background: activeCite.tintBg,
              border: `1px solid ${activeCite.borderHex}`,
              display: "flex",
              flexDirection: "column",
              gap: "6px"
            })
            .children(
              SectionEyebrow(h, `Focused Overlay · ${activeCite.sectionRef}`),
              h.div
                .style({ fontSize: "12px", color: DL.inkPrimary, lineHeight: "1.5" })
                .children(`"${activeCite.excerpt}"`)
            )
        ),

      // Right Rendered Technical Paper Page with Bounding-Box Overlays
      h.div
        .style({
          padding: "24px",
          background: DL.void,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "flex-start"
        })
        .children(
          h.article
            .style({
              width: "100%",
              maxWidth: "740px",
              padding: "28px 32px",
              borderRadius: "10px",
              background: "#0b0b0f",
              border: `1px solid ${DL.hairlineStrong}`,
              display: "flex",
              flexDirection: "column",
              gap: "18px"
            })
            .children(
              // Running Paper Header
              h.div
                .style({
                  display: "flex",
                  justifyContent: "space-between",
                  paddingBottom: "10px",
                  borderBottom: `1px solid ${DL.hairline}`,
                  fontFamily: DL.fontMono,
                  fontSize: "11px",
                  color: DL.inkMuted
                })
                .children(
                  h.span("PSIONIC SYSTEMS TECHNICAL REPORT · OA-TR-2026-09"),
                  h.span("PAGE 7 OF 18")
                ),
              h.div.children(
                h.h2
                  .style({
                    margin: "0 0 4px 0",
                    fontSize: "18px",
                    fontWeight: "700",
                    color: DL.inkPrimary
                  })
                  .children("§3.2 Attention Sink & Prefix Cache Stability"),
                h.div
                  .style({ fontSize: "12px", color: DL.inkMuted })
                  .children("Authors: C. David, M. Lin, M. Chen · OpenAgents Runtime Lab")
              ),

              // BBox Region [1]: Prefix Invariance Paragraph
              renderPdfBboxRegion(h, {
                cite: PDF_CITATIONS[0]!,
                active: activeCite.id === 1,
                content: h.p
                  .style({ margin: "0", fontSize: "13px", lineHeight: "1.65", color: DL.inkBody })
                  .children(
                    "In autoregressive transformers with rotary position embeddings, naïve sliding-window eviction destabilizes early attention heads that allocate disproportionate probability mass to initial tokens. Retaining the initial k = 4 sink tokens alongside 64-token radix-aligned KV blocks preserves softmax partition normalization across arbitrary context evictions and collaborative branch forks."
                  )
              }),

              // BBox Region [2]: Table 4 Empirical Benchmark Results
              renderPdfBboxRegion(h, {
                cite: PDF_CITATIONS[1]!,
                active: activeCite.id === 2,
                content: h.div
                  .style({ display: "flex", flexDirection: "column", gap: "8px" })
                  .children(
                    h.div
                      .style({
                        fontFamily: DL.fontMono,
                        fontSize: "11.5px",
                        fontWeight: "600",
                        color: DL.inkPrimary
                      })
                      .children("Table 4: Prefix Cache Eviction Policy vs. Perplexity & Warm TTFT (8x H100)"),
                    h.table
                      .style({
                        width: "100%",
                        borderCollapse: "collapse",
                        fontFamily: DL.fontMono,
                        fontSize: "11.5px"
                      })
                      .children(
                        h.thead.children(
                          h.tr
                            .style({ borderBottom: `1px solid ${DL.hairlineStrong}`, color: DL.inkMuted })
                            .children(
                              h.th.style({ textAlign: "left", padding: "5px 8px" }).children("Method"),
                              h.th.style({ textAlign: "right", padding: "5px 8px" }).children("PG-19 PPL ↓"),
                              h.th.style({ textAlign: "right", padding: "5px 8px" }).children("Warm TTFT ↓"),
                              h.th.style({ textAlign: "right", padding: "5px 8px" }).children("Hit Ratio ↑")
                            )
                        ),
                        h.tbody.children(
                          h.tr.children(
                            h.td.style({ padding: "5px 8px", color: DL.inkBody }).children("Full Recompute"),
                            h.td.style({ padding: "5px 8px", textAlign: "right" }).children("5.40"),
                            h.td.style({ padding: "5px 8px", textAlign: "right" }).children("64.0 ms"),
                            h.td.style({ padding: "5px 8px", textAlign: "right" }).children("0.0%")
                          ),
                          h.tr.children(
                            h.td.style({ padding: "5px 8px", color: DL.inkBody }).children("Window Evict (No Sink)"),
                            h.td.style({ padding: "5px 8px", textAlign: "right", color: DL.alert }).children("42.80"),
                            h.td.style({ padding: "5px 8px", textAlign: "right" }).children("14.1 ms"),
                            h.td.style({ padding: "5px 8px", textAlign: "right" }).children("88.2%")
                          ),
                          h.tr
                            .style({ background: "rgba(52, 211, 153, 0.08)" })
                            .children(
                              h.td.style({ padding: "5px 8px", color: DL.ok, fontWeight: "600" }).children("Radix-Sink (k=4, 64-tok)"),
                              h.td.style({ padding: "5px 8px", textAlign: "right", color: DL.ok, fontWeight: "600" }).children("5.41"),
                              h.td.style({ padding: "5px 8px", textAlign: "right", color: DL.ok, fontWeight: "600" }).children("11.8 ms"),
                              h.td.style({ padding: "5px 8px", textAlign: "right", color: DL.ok, fontWeight: "600" }).children("94.6%")
                            )
                        )
                      )
                  )
              }),

              // BBox Region [3]: Theorem 2 Proof
              renderPdfBboxRegion(h, {
                cite: PDF_CITATIONS[2]!,
                active: activeCite.id === 3,
                content: h.div
                  .style({ display: "flex", flexDirection: "column", gap: "6px" })
                  .children(
                    h.div
                      .style({
                        fontFamily: DL.fontMono,
                        fontSize: "12px",
                        fontWeight: "600",
                        color: DL.inkPrimary
                      })
                      .children("Theorem 2 (Block-Aligned RoPE & FP8 Partition Drift Bound)."),
                    h.p
                      .style({ margin: "0", fontSize: "12.5px", lineHeight: "1.6", color: DL.inkBody })
                      .children(
                        "Proof sketch. Let B_i denote 64-token KV pages keyed by parent BLAKE3 digest H(B_{i-1} || tokens_i). Because block splices preserve Δm ≡ 0 (mod 64) relative to preserved k = 4 sink anchors, attention logit perturbation under FP8 E4M3 quantization satisfies ||attn_cached(q) - attn_exact(q)||_1 <= 1.8 × 10^-4. ∎"
                      )
                  )
              })
            )
        )
    )
}

const renderPdfBboxRegion = (
  h: Html.H<typeof OfficeAndPdfViewersMsg.Type>,
  opts: {
    readonly cite: PdfCitationSpec
    readonly active: boolean
    readonly content: View.Input<typeof OfficeAndPdfViewersMsg.Type>
  }
) =>
  h.div
    .attrs({
      role: "button",
      tabindex: "0",
      "aria-pressed": `${opts.active}`,
      "data-testid": `pdf-bbox-overlay-${opts.cite.id}`,
      "data-focused": opts.active ? "true" : undefined
    })
    .on("click", OfficeAndPdfViewersMsg.SelectCitation({ id: opts.cite.id }))
    .style({
      position: "relative",
      padding: "13px 15px",
      borderRadius: "8px",
      background: opts.active ? opts.cite.tintBg : "rgba(255, 255, 255, 0.015)",
      border: opts.active
        ? `2px solid ${opts.cite.borderHex}`
        : `1px dashed rgba(255, 255, 255, 0.12)`,
      cursor: "pointer",
      transition: "all 150ms ease"
    })
    .children(
      h.div
        .style({
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: "8px"
        })
        .children(
          ToneBadge(h, {
            label: opts.cite.chipLabel,
            tone: opts.active ? opts.cite.tone : "neutral",
            mono: true
          }),
          h.span
            .style({
              fontFamily: DL.fontMono,
              fontSize: "10.5px",
              color: opts.active ? opts.cite.borderHex : DL.inkFaint
            })
            .children(`${opts.cite.bboxLabel} · ${opts.cite.confidence}`)
        ),
      opts.content
    )

const renderXlsxViewer = (
  h: Html.H<typeof OfficeAndPdfViewersMsg.Type>,
  model: typeof OfficeAndPdfViewersModel.Type
) => {
  const sheet = SHEETS[model.activeSheet]
  const sortedRows =
    model.sortCol === null
      ? sheet.rows
      : [...sheet.rows].sort((a, b) => {
          const cellA = a[model.sortCol!]
          const cellB = b[model.sortCol!]
          const numA = cellA?.rawNum
          const numB = cellB?.rawNum
          const cmp =
            numA !== undefined && numB !== undefined
              ? numA - numB
              : (cellA?.display ?? "").localeCompare(cellB?.display ?? "")
          return model.sortDirection === "asc" ? cmp : -cmp
        })

  const allDisplayRows = [...sortedRows, sheet.summaryRow]
  const clampedRow = Math.max(0, Math.min(allDisplayRows.length - 1, model.selectedRow))
  const clampedCol = Math.max(0, Math.min(4, model.selectedCol))
  const activeCell = allDisplayRows[clampedRow]?.[clampedCol] ?? sheet.summaryRow[3]!
  const cellCoord = `${COL_LETTERS[clampedCol]}${clampedRow + 2}`

  return h.div
    .attrs({ "data-testid": "xlsx-formula-grid-viewer" })
    .style({
      display: "flex",
      flexDirection: "column",
      flex: "1",
      minHeight: "690px",
      background: DL.void
    })
    .children(
      // Live `fx` Formula Bar
      h.div
        .attrs({ "data-testid": "xlsx-formula-bar" })
        .style({
          display: "flex",
          alignItems: "center",
          gap: "10px",
          padding: "9px 16px",
          background: DL.surface1,
          borderBottom: `1px solid ${DL.hairline}`,
          fontFamily: DL.fontMono,
          fontSize: "12.5px"
        })
        .children(
          h.span
            .attrs({ "data-testid": "xlsx-cell-coord" })
            .style({
              padding: "3px 10px",
              borderRadius: "5px",
              background: DL.void,
              border: `1px solid ${DL.hairlineStrong}`,
              color: DL.inkPrimary,
              fontWeight: "600",
              minWidth: "48px",
              textAlign: "center"
            })
            .children(cellCoord),
          h.span
            .style({
              color: DL.ok,
              fontStyle: "italic",
              fontWeight: "700",
              padding: "0 4px"
            })
            .children("fx"),
          h.div
            .attrs({ "data-testid": "xlsx-formula-expression" })
            .style({
              flex: "1",
              padding: "5px 10px",
              borderRadius: "6px",
              background: DL.void,
              border: `1px solid ${DL.hairline}`,
              color: DL.inkPrimary
            })
            .children(activeCell.formula),
          ToneBadge(h, {
            label: `Value: ${activeCell.display}`,
            tone: "ok",
            mono: true
          })
        ),

      // Grid Table Container
      h.div
        .style({
          flex: "1",
          padding: "16px",
          overflowX: "auto"
        })
        .children(
          h.table
            .style({
              width: "100%",
              borderCollapse: "collapse",
              fontFamily: DL.fontMono,
              fontSize: "12px",
              border: `1px solid ${DL.hairline}`,
              background: DL.surface0
            })
            .children(
              // Column Letter Bar + Sortable Column Headers
              h.thead.children(
                h.tr
                  .style({ background: DL.surface1, color: DL.inkMuted })
                  .children(
                    h.th
                      .style({
                        width: "42px",
                        padding: "6px",
                        border: `1px solid ${DL.hairline}`,
                        textAlign: "center"
                      })
                      .children("#"),
                    ...COL_LETTERS.map((letter, colIdx) =>
                      h.th
                        .key(letter)
                        .style({
                          padding: "6px 10px",
                          border: `1px solid ${DL.hairline}`,
                          textAlign: "center",
                          color: colIdx === clampedCol ? DL.inkPrimary : DL.inkMuted,
                          background: colIdx === clampedCol ? DL.surface2 : DL.surface1
                        })
                        .children(letter)
                    )
                  ),
                // Row 1: Named Column Headers with Click-to-Sort
                h.tr
                  .style({ background: DL.surface1 })
                  .children(
                    h.td
                      .style({
                        padding: "7px 6px",
                        border: `1px solid ${DL.hairline}`,
                        textAlign: "center",
                        color: DL.inkFaint
                      })
                      .children("1"),
                    ...sheet.headers.map((hdr, colIdx) => {
                      const sorted = model.sortCol === colIdx
                      return h.th
                        .key(hdr)
                        .style({
                          padding: "0",
                          border: `1px solid ${DL.hairline}`
                        })
                        .children(
                          h.button
                            .attrs({
                              type: "button",
                              "data-testid": `xlsx-sort-col-${colIdx}`
                            })
                            .on("click", OfficeAndPdfViewersMsg.ToggleSortCol({ col: colIdx }))
                            .style({
                              width: "100%",
                              padding: "8px 10px",
                              background: "transparent",
                              border: "0",
                              color: DL.inkPrimary,
                              fontFamily: DL.fontSans,
                              fontSize: "12px",
                              fontWeight: "600",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: "6px",
                              cursor: "pointer"
                            })
                            .children(
                              h.span(hdr),
                              h.span
                                .style({
                                  fontFamily: DL.fontMono,
                                  fontSize: "10.5px",
                                  color: sorted ? DL.ok : DL.inkFaint
                                })
                                .children(
                                  sorted ? (model.sortDirection === "asc" ? "▲ ASC" : "▼ DESC") : "⇅"
                                )
                            )
                        )
                    })
                  )
              ),
              // Data Rows + Summary Formula Row
              h.tbody.children(
                ...allDisplayRows.map((rowCells, rIdx) => {
                  const isSummary = rIdx === allDisplayRows.length - 1
                  const excelRowNumber = rIdx + 2
                  return h.tr
                    .key(`r-${excelRowNumber}`)
                    .style({
                      background: isSummary ? DL.surface1 : "transparent",
                      borderTop: isSummary ? `2px solid ${DL.hairlineStrong}` : undefined
                    })
                    .children(
                      h.td
                        .style({
                          padding: "7px 6px",
                          border: `1px solid ${DL.hairline}`,
                          textAlign: "center",
                          color: rIdx === clampedRow ? DL.inkPrimary : DL.inkFaint,
                          background: rIdx === clampedRow ? DL.surface2 : DL.surface1
                        })
                        .children(String(excelRowNumber)),
                      ...rowCells.map((cell, cIdx) => {
                        const isSel = rIdx === clampedRow && cIdx === clampedCol
                        const fg =
                          cell.tone === "ok"
                            ? DL.ok
                            : cell.tone === "warn"
                              ? DL.warn
                              : cell.tone === "primary" || isSummary
                                ? DL.inkPrimary
                                : DL.inkBody
                        return h.td
                          .key(`c-${excelRowNumber}-${cIdx}`)
                          .attrs({
                            role: "gridcell",
                            tabindex: "0",
                            "aria-selected": `${isSel}`,
                            "data-testid": `xlsx-cell-${COL_LETTERS[cIdx]}${excelRowNumber}`
                          })
                          .on(
                            "click",
                            OfficeAndPdfViewersMsg.SelectCell({ row: rIdx, col: cIdx })
                          )
                          .style({
                            padding: "8px 11px",
                            border: isSel
                              ? `2px solid ${DL.ok}`
                              : `1px solid ${DL.hairlineSubtle}`,
                            background: isSel ? "rgba(52, 211, 153, 0.10)" : "transparent",
                            textAlign: cell.align ?? "left",
                            color: fg,
                            fontWeight: isSummary || isSel ? "600" : "400",
                            cursor: "pointer"
                          })
                          .children(cell.display)
                      })
                    )
                })
              )
            )
        ),

      // Multi-Sheet Bottom Tabs Bar
      h.div
        .style({
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "8px 16px",
          background: DL.surface0,
          borderTop: `1px solid ${DL.hairline}`
        })
        .children(
          h.div
            .style({ display: "flex", alignItems: "center", gap: "6px" })
            .children(
              ...(["economics", "fleet", "pricing"] as const).map((tabId) => {
                const spec = SHEETS[tabId]
                const active = model.activeSheet === tabId
                return PillButton(h, {
                  label: spec.title,
                  compact: true,
                  icon: "file-spreadsheet",
                  active,
                  tone: active ? "ok" : undefined,
                  testId: `xlsx-tab-${tabId}`,
                  onClick: OfficeAndPdfViewersMsg.SelectSheet({ sheet: tabId })
                })
              })
            ),
          h.span
            .style({ fontFamily: DL.fontMono, fontSize: "11px", color: DL.inkMuted })
            .children(
              `Click any cell to inspect its live formula · Active ${cellCoord} = ${activeCell.formula}`
            )
        )
    )
}

const renderPptxPlayer = (
  h: Html.H<typeof OfficeAndPdfViewersMsg.Type>,
  model: typeof OfficeAndPdfViewersModel.Type
) => {
  const slide = SLIDES[model.activeSlideIndex] ?? SLIDES[0]!

  return h.div
    .attrs({ "data-testid": "pptx-slide-deck-player" })
    .style({
      padding: "18px 22px",
      display: "flex",
      flexDirection: "column",
      gap: "16px",
      flex: "1",
      background: DL.void
    })
    .children(
      // Player Controls Row
      h.div
        .style({
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "10px",
          flexWrap: "wrap"
        })
        .children(
          h.div
            .style({ display: "flex", alignItems: "center", gap: "8px" })
            .children(
              ToneBadge(h, {
                label: `Slide ${slide.index + 1} / ${SLIDES.length}`,
                tone: "violet",
                mono: true
              }),
              h.span
                .style({ fontFamily: DL.fontMono, fontSize: "11.5px", color: DL.inkMuted })
                .children("16:9 Darklit Stage · Keynote / PPTX Native Deck Renderer")
            ),
          h.div
            .style({ display: "flex", alignItems: "center", gap: "6px" })
            .children(
              PillButton(h, {
                label: "Prev Slide",
                compact: true,
                icon: "chevron-left",
                testId: "pptx-prev",
                onClick: OfficeAndPdfViewersMsg.StepSlide({ delta: -1 })
              }),
              PillButton(h, {
                label: "Next Slide",
                compact: true,
                icon: "chevron-right",
                testId: "pptx-next",
                onClick: OfficeAndPdfViewersMsg.StepSlide({ delta: 1 })
              }),
              PillButton(h, {
                label: model.speakerNotesOpen ? "Hide Speaker Notes" : "Show Speaker Notes",
                compact: true,
                icon: "message-square",
                active: model.speakerNotesOpen,
                testId: "pptx-toggle-notes",
                onClick: OfficeAndPdfViewersMsg.ToggleSpeakerNotes()
              })
            )
        ),

      // 16:9 Darklit Presentation Stage
      h.div
        .style({
          width: "100%",
          maxWidth: "920px",
          aspectRatio: "16 / 9",
          margin: "0 auto",
          padding: "32px 38px",
          borderRadius: "12px",
          background: "linear-gradient(160deg, #09090b 0%, #050507 65%, #101018 100%)",
          border: `1px solid ${DL.hairlineStrong}`,
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          gap: "18px"
        })
        .children(
          h.div
            .style({ display: "flex", flexDirection: "column", gap: "8px" })
            .children(
              h.span
                .style({
                  fontFamily: DL.fontMono,
                  fontSize: "11px",
                  letterSpacing: "0.08em",
                  color: DL.violet,
                  fontWeight: "600"
                })
                .children(slide.tag),
              h.h2
                .style({
                  margin: "0",
                  fontSize: "24px",
                  fontWeight: "700",
                  letterSpacing: "-0.02em",
                  color: DL.inkPrimary,
                  lineHeight: "1.2"
                })
                .children(slide.title),
              h.p
                .style({ margin: "0", fontSize: "14px", color: DL.inkBody })
                .children(slide.subtitle)
            ),

          // 3 KPI Callout Tiles inside the 16:9 Slide
          h.div
            .style({
              display: "grid",
              gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
              gap: "12px"
            })
            .children(
              ...slide.kpis.map((kpi) =>
                h.div
                  .key(kpi.label)
                  .style({
                    padding: "14px 16px",
                    borderRadius: "10px",
                    background: DL.surface1,
                    border: `1px solid ${DL.hairline}`,
                    display: "flex",
                    flexDirection: "column",
                    gap: "4px"
                  })
                  .children(
                    h.span
                      .style({ fontSize: "11.5px", color: DL.inkMuted })
                      .children(kpi.label),
                    h.span
                      .style({
                        fontFamily: DL.fontMono,
                        fontSize: "22px",
                        fontWeight: "700",
                        color: DL.inkPrimary
                      })
                      .children(kpi.value),
                    h.span
                      .style({
                        fontFamily: DL.fontMono,
                        fontSize: "11px",
                        color: DL.ok
                      })
                      .children(kpi.delta)
                  )
              )
            ),

          // Key Takeaways Footer
          h.div
            .style({
              display: "flex",
              flexDirection: "column",
              gap: "6px",
              paddingTop: "12px",
              borderTop: `1px solid ${DL.hairline}`
            })
            .children(
              ...slide.bullets.map((b) =>
                h.div
                  .key(b)
                  .style({
                    display: "flex",
                    alignItems: "center",
                    gap: "8px",
                    fontSize: "13px",
                    color: DL.inkBody
                  })
                  .children(
                    h.span.style({ color: DL.ok, fontFamily: DL.fontMono }).children("▸"),
                    h.span(b)
                  )
              )
            )
        ),

      // Slide Thumbnail Filmstrip (Slide 1/5 .. 5/5)
      h.div
        .attrs({ "data-testid": "pptx-filmstrip" })
        .style({
          display: "grid",
          gridTemplateColumns: "repeat(5, minmax(130px, 1fr))",
          gap: "10px",
          maxWidth: "920px",
          width: "100%",
          margin: "0 auto"
        })
        .children(
          ...SLIDES.map((s) => {
            const active = s.index === slide.index
            return h.button
              .key(String(s.index))
              .attrs({
                type: "button",
                "aria-pressed": `${active}`,
                "data-testid": `pptx-thumb-${s.index + 1}`
              })
              .on("click", OfficeAndPdfViewersMsg.SelectSlide({ index: s.index }))
              .style({
                textAlign: "left",
                padding: "9px 10px",
                borderRadius: "8px",
                background: active ? DL.surface1 : DL.surface0,
                border: `1px solid ${active ? DL.violet : DL.hairline}`,
                cursor: "pointer",
                display: "flex",
                flexDirection: "column",
                gap: "4px"
              })
              .children(
                h.span
                  .style({
                    fontFamily: DL.fontMono,
                    fontSize: "10px",
                    color: active ? DL.violet : DL.inkMuted
                  })
                  .children(`Slide ${s.index + 1}/${SLIDES.length}`),
                h.span
                  .style({
                    fontSize: "11.5px",
                    fontWeight: active ? "600" : "400",
                    color: active ? DL.inkPrimary : DL.inkBody,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap"
                  })
                  .children(s.title)
              )
          })
        ),

      // Collapsible Speaker Notes
      model.speakerNotesOpen
        ? h.div
            .class("oa-sb-enter")
            .attrs({ "data-testid": "pptx-speaker-notes" })
            .style({
              maxWidth: "920px",
              width: "100%",
              margin: "0 auto",
              padding: "12px 16px",
              borderRadius: "9px",
              background: DL.surface0,
              border: `1px solid ${DL.hairline}`,
              display: "flex",
              flexDirection: "column",
              gap: "5px"
            })
            .children(
              SectionEyebrow(h, `Presenter Speaker Notes · Slide ${slide.index + 1}`),
              h.div
                .style({ fontSize: "12.5px", color: DL.inkBody, lineHeight: "1.55" })
                .children(slide.speakerNotes)
            )
        : null
    )
}

const renderDocxReader = (
  h: Html.H<typeof OfficeAndPdfViewersMsg.Type>,
  model: typeof OfficeAndPdfViewersModel.Type
) =>
  h.div
    .attrs({ "data-testid": "docx-outline-reader" })
    .style({
      display: "grid",
      gridTemplateColumns: "220px minmax(0, 1fr) 290px",
      flex: "1",
      minHeight: "690px"
    })
    .children(
      // Left Section Outline Rail
      h.nav
        .attrs({ "aria-label": "DOCX section outline" })
        .style({
          padding: "16px 12px",
          background: DL.surface0,
          borderRight: `1px solid ${DL.hairline}`,
          display: "flex",
          flexDirection: "column",
          gap: "6px"
        })
        .children(
          SectionEyebrow(h, "Document Outline"),
          ...DOCX_SECTIONS.map((sec) => {
            const active = sec.id === model.activeDocxSectionId
            return h.button
              .key(sec.id)
              .attrs({ type: "button" })
              .on("click", OfficeAndPdfViewersMsg.SelectDocxSection({ sectionId: sec.id }))
              .style({
                textAlign: "left",
                padding: "7px 9px",
                borderRadius: "7px",
                background: active ? DL.surface2 : "transparent",
                border: `1px solid ${active ? DL.hairlineStrong : "transparent"}`,
                color: active ? DL.inkPrimary : DL.inkMuted,
                fontSize: "12px",
                fontWeight: active ? "600" : "400",
                cursor: "pointer"
              })
              .children(`${sec.number} ${sec.heading}`)
          })
        ),

      // Center Formatted Prose + Table Page
      h.div
        .style({
          padding: "24px 28px",
          background: DL.void,
          display: "flex",
          flexDirection: "column",
          gap: "18px"
        })
        .children(
          h.div
            .style({
              paddingBottom: "12px",
              borderBottom: `1px solid ${DL.hairline}`,
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center"
            })
            .children(
              h.div.children(
                h.h1
                  .style({ margin: "0", fontSize: "19px", color: DL.inkPrimary })
                  .children("Enterprise Zero-Secret & Runtime Security Addendum"),
                h.span
                  .style({ fontSize: "12px", color: DL.inkMuted })
                  .children("OpenAgents Inc. · Legal & Cryptography Redline · v2.4.docx")
              ),
              ToneBadge(h, { label: "Tracked Review", tone: "info", icon: "shield" })
            ),

          ...DOCX_SECTIONS.map((sec) => {
            const active = sec.id === model.activeDocxSectionId
            const parts = sec.body.split(sec.highlightPhrase)
            return h.section
              .key(sec.id)
              .on("click", OfficeAndPdfViewersMsg.SelectDocxSection({ sectionId: sec.id }))
              .style({
                padding: "13px 15px",
                borderRadius: "9px",
                background: active ? DL.surface0 : "transparent",
                border: `1px solid ${active ? DL.infoBorder : DL.hairlineSubtle}`,
                cursor: "pointer",
                display: "flex",
                flexDirection: "column",
                gap: "6px"
              })
              .children(
                h.h3
                  .style({ margin: "0", fontSize: "14.5px", color: DL.inkPrimary })
                  .children(`§${sec.number} ${sec.heading}`),
                h.p
                  .style({ margin: "0", fontSize: "13px", lineHeight: "1.65", color: DL.inkBody })
                  .children(
                    parts[0] ?? "",
                    h.mark
                      .style({
                        background: DL.warnBg,
                        color: DL.warn,
                        padding: "1px 5px",
                        borderRadius: "4px",
                        border: `1px solid ${DL.warnBorder}`
                      })
                      .children(sec.highlightPhrase),
                    parts[1] ?? ""
                  )
              )
          }),

          // Embedded Compliance SLA Table inside DOCX
          h.table
            .style({
              width: "100%",
              borderCollapse: "collapse",
              fontSize: "12px",
              fontFamily: DL.fontMono,
              border: `1px solid ${DL.hairline}`
            })
            .children(
              h.thead.children(
                h.tr
                  .style({ background: DL.surface1, color: DL.inkPrimary })
                  .children(
                    h.th.style({ padding: "8px 10px", textAlign: "left" }).children("Control Domain"),
                    h.th.style({ padding: "8px 10px", textAlign: "left" }).children("Enforcement Mechanism"),
                    h.th.style({ padding: "8px 10px", textAlign: "left" }).children("Audit SLA")
                  )
              ),
              h.tbody.children(
                h.tr
                  .style({ borderTop: `1px solid ${DL.hairline}` })
                  .children(
                    h.td.style({ padding: "7px 10px", color: DL.inkPrimary }).children("MCP Credentials"),
                    h.td.style({ padding: "7px 10px" }).children("Host Edge Proxy Vault"),
                    h.td.style({ padding: "7px 10px", color: DL.ok }).children("SOC2 CC6.1 · Continuous")
                  ),
                h.tr
                  .style({ borderTop: `1px solid ${DL.hairline}` })
                  .children(
                    h.td.style({ padding: "7px 10px", color: DL.inkPrimary }).children("Mobile Companion"),
                    h.td.style({ padding: "7px 10px" }).children("P-256 Enclave + 6-digit SAS"),
                    h.td.style({ padding: "7px 10px", color: DL.ok }).children("Mutual E2EE Pinning")
                  )
              )
            )
        ),

      // Right Margin Review Comments Rail
      h.aside
        .style({
          padding: "16px 14px",
          background: DL.surface0,
          borderLeft: `1px solid ${DL.hairline}`,
          display: "flex",
          flexDirection: "column",
          gap: "10px"
        })
        .children(
          SectionEyebrow(
            h,
            "Margin Comments",
            ToneBadge(h, {
              label: `${model.docxComments.filter((c) => !c.resolved).length} open`,
              mono: true
            })
          ),
          ...model.docxComments.map((cmt) => {
            const focused = cmt.sectionId === model.activeDocxSectionId
            return h.div
              .key(cmt.id)
              .on(
                "click",
                OfficeAndPdfViewersMsg.SelectDocxSection({ sectionId: cmt.sectionId })
              )
              .style({
                padding: "11px 12px",
                borderRadius: "9px",
                background: focused ? DL.surface1 : DL.void,
                border: `1px solid ${
                  cmt.resolved ? DL.hairlineSubtle : focused ? DL.warnBorder : DL.hairline
                }`,
                opacity: cmt.resolved ? "0.65" : "1",
                display: "flex",
                flexDirection: "column",
                gap: "6px",
                cursor: "pointer"
              })
              .children(
                h.div
                  .style({
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "6px"
                  })
                  .children(
                    h.span
                      .style({ fontSize: "12px", fontWeight: "600", color: DL.inkPrimary })
                      .children(cmt.author),
                    ToneBadge(h, {
                      label: cmt.resolved ? "Resolved" : cmt.role,
                      tone: cmt.resolved ? "ok" : "warn"
                    })
                  ),
                h.div
                  .style({ fontSize: "12px", color: DL.inkBody, lineHeight: "1.45" })
                  .children(cmt.body),
                h.div.children(
                  PillButton(h, {
                    label: cmt.resolved ? "Reopen" : "Resolve",
                    compact: true,
                    icon: "check",
                    onClick: OfficeAndPdfViewersMsg.ToggleResolveComment({ commentId: cmt.id })
                  })
                )
              )
          })
        )
    )

export interface OfficeAndPdfStoryArgs {
  readonly activeViewer: ViewerKind
  readonly activeCitationId: number
  readonly activeSheet: SheetTabId
  readonly activeSlideIndex: number
  readonly speakerNotesOpen: boolean
}

export const makeOfficeAndPdfStoryTarget = (
  fixed?: Partial<OfficeAndPdfStoryArgs>
): EffectStoryTarget<OfficeAndPdfStoryArgs> => ({
  kind: "component",
  component: OfficeAndPdfViewers,
  propsFromArgs: (args) => ({
    activeViewer: fixed?.activeViewer ?? args.activeViewer ?? "pdf",
    activeCitationId: fixed?.activeCitationId ?? args.activeCitationId ?? 1,
    activeSheet: fixed?.activeSheet ?? args.activeSheet ?? "economics",
    activeSlideIndex: fixed?.activeSlideIndex ?? args.activeSlideIndex ?? 0,
    speakerNotesOpen: fixed?.speakerNotesOpen ?? args.speakerNotesOpen ?? true
  })
})
