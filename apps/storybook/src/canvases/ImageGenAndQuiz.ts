import { Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type { EffectStoryTarget } from "@openagentsinc/storybook-effect-ui"
import { Icon } from "@openagentsinc/ui"
import {
  CanvasShell,
  DL,
  PillButton,
  SectionEyebrow,
  SegmentedGroup,
  ToneBadge
} from "./theme.ts"

export type Suite4Mode = "image_gen" | "lightbox_diff" | "study_quiz"

interface ArtworkVariant {
  readonly id: number
  readonly title: string
  readonly seed: string
  readonly sampler: string
  readonly accentA: string
  readonly accentB: string
  readonly geometryKind: "monolith" | "orbital" | "lattice" | "vault"
}

const ARTWORK_VARIANTS: ReadonlyArray<ArtworkVariant> = [
  {
    id: 0,
    title: "Variant A · Obsidian Radix Spire",
    seed: "seed:9841204",
    sampler: "Flux-Pro · 28 steps · CFG 3.5",
    accentA: "#34d399",
    accentB: "#22d3ee",
    geometryKind: "monolith"
  },
  {
    id: 1,
    title: "Variant B · Orbital Relay Aperture",
    seed: "seed:9841205",
    sampler: "Flux-Pro · 28 steps · CFG 3.5",
    accentA: "#a78bfa",
    accentB: "#60a5fa",
    geometryKind: "orbital"
  },
  {
    id: 2,
    title: "Variant C · 64-Token Crystal Lattice",
    seed: "seed:9841206",
    sampler: "Flux-Pro · 28 steps · CFG 3.5",
    accentA: "#fbbf24",
    accentB: "#34d399",
    geometryKind: "lattice"
  },
  {
    id: 3,
    title: "Variant D · Enclave Chamber Array",
    seed: "seed:9841207",
    sampler: "Flux-Pro · 28 steps · CFG 3.5",
    accentA: "#60a5fa",
    accentB: "#f472b6",
    geometryKind: "vault"
  }
]

interface PromptDiffToken {
  readonly kind: "same" | "del" | "add"
  readonly text: string
}

const PROMPT_DIFF_TOKENS: ReadonlyArray<PromptDiffToken> = [
  { kind: "same", text: "Architectural brutalist AI compute monolith," },
  { kind: "del", text: "soft studio fog, matte grey concrete," },
  { kind: "add", text: "pure #000000 void ground, sharp specular rimlight," },
  { kind: "same", text: "precision optical glass conduits," },
  { kind: "add", text: "glowing emerald 64-token radix lattice," },
  { kind: "del", text: "isometric 50mm lens" },
  { kind: "add", text: "anamorphic 35mm f/1.4 crisp micro-contrast" }
]

interface QuizQuestion {
  readonly id: number
  readonly topic: string
  readonly question: string
  readonly flashcardBack: string
  readonly hint: string
  readonly options: ReadonlyArray<{
    readonly label: string
    readonly rationale: string
    readonly isCorrect: boolean
  }>
}

const QUIZ_QUESTIONS: ReadonlyArray<QuizQuestion> = [
  {
    id: 0,
    topic: "KV Prefix Cache & Attention Sinks",
    question:
      "Why does evicting the initial k = 4 tokens in a streaming or radix-cached transformer cause severe perplexity collapse even when recent tokens remain intact?",
    flashcardBack:
      "Early softmax heads use initial 'sink' tokens as a learned no-op denominator bucket when no semantic key matches; dropping them forces excess attention mass onto arbitrary middle tokens.",
    hint: "Think about the softmax denominator sum exp(q·k_i) when a head wants to attend to 'nothing' in the current window.",
    options: [
      {
        label: "RoPE frequencies wrap modulo 2π after token index 4.",
        rationale: "RoPE wavelengths span up to 10,000+ positions; index 4 has no wrap boundary.",
        isCorrect: false
      },
      {
        label: "Softmax requires positive-sum denominators, so heads park unused probability mass on initial sink tokens.",
        rationale: "Exact! Retaining k = 4 sink tokens stabilizes the softmax partition function while sliding or splicing 64-token radix blocks.",
        isCorrect: true
      },
      {
        label: "LayerNorm running variance is stored inside the first 4 KV slots.",
        rationale: "RMSNorm/LayerNorm operates per-token across hidden channels, never across KV cache sequence slots.",
        isCorrect: false
      },
      {
        label: "Tokenizer BOS padding occupies exactly 4 tokens in UTF-8 byte fallback.",
        rationale: "BOS is a single control token; sink behavior emerges even on arbitrary non-BOS initial tokens.",
        isCorrect: false
      }
    ]
  },
  {
    id: 1,
    topic: "BLAKE3 Radix Block Addressing",
    question:
      "Why must each 64-token KV cache page key hash `(parentPageHash || tokenChunk)` rather than hashing `tokenChunk` alone?",
    flashcardBack:
      "Causal self-attention keys/values depend on every preceding token in the prefix; chaining `parentPageHash` guarantees two sessions only share a KV page when their entire upstream prefix matches.",
    hint: "Consider whether identical 64-token paragraphs preceded by different system prompts produce identical K/V tensors.",
    options: [
      {
        label: "Causal KV activations depend on all prior tokens, so identical chunks under different prefixes have distinct K/V states.",
        rationale: "Spot on! Chaining `blake3Keyed(parentHash, chunk)` makes every 256-bit key uniquely identify the exact causal prefix.",
        isCorrect: true
      },
      {
        label: "BLAKE3 requires at least 512 bytes of input to avoid birthday collisions.",
        rationale: "BLAKE3 is collision-resistant at any input length.",
        isCorrect: false
      },
      {
        label: "PCIe DMA descriptors require monotonically increasing hashes.",
        rationale: "Cryptographic digests are uniformly distributed, never monotonic.",
        isCorrect: false
      },
      {
        label: "It compresses token IDs from 32-bit integers to 8-bit bytes.",
        rationale: "Hash keys index fixed-size HBM slabs rather than compressing token vocab IDs.",
        isCorrect: false
      }
    ]
  },
  {
    id: 2,
    topic: "Mobile E2EE Pairing & SAS",
    question:
      "During QR-based P-256 ECDH device pairing, what attack does verifying the 6-digit Short Authentication String (SAS) prevent?",
    flashcardBack:
      "SAS binds both peers' ephemeral ECDH public keys into the transcript hash, defeating active relay / MitM key substitution if the QR or signaling channel was intercepted.",
    hint: "Ephemeral Diffie-Hellman without authenticated static keys is vulnerable to an active intermediary substituting its own public key.",
    options: [
      {
        label: "Timing side-channels inside scalar multiplication on ARMv9.",
        rationale: "Constant-time curve implementations mitigate timing leaks, not visual SAS codes.",
        isCorrect: false
      },
      {
        label: "Active Man-in-the-Middle key substitution on the unauthenticated pairing relay.",
        rationale: "Correct! Matching `482 · 917` on both screens confirms both devices derived the exact same HKDF transcript secret.",
        isCorrect: true
      },
      {
        label: "QR Reed-Solomon bit-flip corruption under low ambient light.",
        rationale: "QR error correction and AEAD tags detect corruption automatically.",
        isCorrect: false
      },
      {
        label: "Replay of expired push notification APNs tokens.",
        rationale: "Fresh per-session nonces prevent replay independent of SAS.",
        isCorrect: false
      }
    ]
  },
  {
    id: 3,
    topic: "SQLite WAL & Worktree Leases",
    question:
      "How does SQLite `journal_mode = WAL` allow UI readers to stay lock-free while background agents write worktree heartbeats?",
    flashcardBack:
      "Writers append new pages sequentially to the `-wal` file while readers snapshot an end-mark index, letting readers and one writer proceed concurrently without blocking.",
    hint: "Compare in-place B-tree page overwrites (rollback journal) vs append-only write-ahead frames.",
    options: [
      {
        label: "It shards each SQL table into a separate OS process.",
        rationale: "SQLite is an embedded in-process engine sharing one database file + `-wal` + `-shm`.",
        isCorrect: false
      },
      {
        label: "It disables fsync durability on every transaction commit.",
        rationale: "WAL preserves ACID durability; `synchronous = NORMAL` still checkpoints safely.",
        isCorrect: false
      },
      {
        label: "Writers append frames to `-wal` while readers pin a snapshot end-mark without blocking writers.",
        rationale: "Exact! Readers never block the writer and the writer never blocks snapshot readers.",
        isCorrect: true
      },
      {
        label: "It caches the entire SQLite file exclusively inside GPU VRAM.",
        rationale: "SQLite WAL uses host filesystem pages + memory-mapped `-shm` index.",
        isCorrect: false
      }
    ]
  }
]

const DEFAULT_MASK_CELLS = ["1:2", "1:3", "1:4", "2:2", "2:3", "2:4", "2:5", "3:3", "3:4"]

export const ImageGenAndQuizProps = Schema.Struct({
  mode: Schema.Literals(["image_gen", "lightbox_diff", "study_quiz"]),
  selectedVariant: Schema.Number,
  maskEnabled: Schema.Boolean,
  flashcardMode: Schema.Boolean
})
export type ImageGenAndQuizProps = typeof ImageGenAndQuizProps.Type

const AnswerEntrySchema = Schema.Struct({
  questionId: Schema.Number,
  optionIndex: Schema.Number
})

const ImageGenAndQuizModel = Schema.Struct({
  syncedKey: Schema.String,
  mode: Schema.Literals(["image_gen", "lightbox_diff", "study_quiz"]),
  selectedVariant: Schema.Number,
  maskEnabled: Schema.Boolean,
  maskedCells: Schema.Array(Schema.String), // "row:col" across 6 rows x 8 cols
  inpaintPrompt: Schema.String,
  inpaintRevision: Schema.Number,
  lastInpaintSummary: Schema.NullOr(Schema.String),
  showPromptDiff: Schema.Boolean,
  // Quiz state
  questionIndex: Schema.Number,
  answers: Schema.Array(AnswerEntrySchema),
  hintOpen: Schema.Boolean,
  flashcardMode: Schema.Boolean,
  flashcardFlipped: Schema.Boolean
})

const ImageGenAndQuizMsg = UiSchema.TaggedEnum({
  SyncProps: {
    syncedKey: Schema.String,
    mode: Schema.Literals(["image_gen", "lightbox_diff", "study_quiz"]),
    selectedVariant: Schema.Number,
    maskEnabled: Schema.Boolean,
    flashcardMode: Schema.Boolean
  },
  SetMode: { mode: Schema.Literals(["image_gen", "lightbox_diff", "study_quiz"]) },
  SelectVariant: { id: Schema.Number },
  ToggleMaskOverlay: {},
  ToggleMaskCell: { cellKey: Schema.String },
  PresetMask: { kind: Schema.Literals(["center", "horizon", "clear"]) },
  UpdateInpaintPrompt: { value: Schema.String },
  RunInpaintRegenerate: {},
  TogglePromptDiff: {},
  SelectQuestion: { index: Schema.Number },
  ChooseOption: { questionId: Schema.Number, optionIndex: Schema.Number },
  ToggleHint: {},
  ToggleFlashcardMode: {},
  FlipFlashcard: {},
  ResetQuiz: {}
})

const MASK_ROWS = 6
const MASK_COLS = 8

export const ImageGenAndQuiz = Html.component({
  name: "ImageGenAndQuiz",
  props: ImageGenAndQuizProps,
  model: ImageGenAndQuizModel,
  message: ImageGenAndQuizMsg,
  restore: false
}).make({
  init: ($) => ({
    syncedKey: JSON.stringify($.props),
    mode: $.props.mode,
    selectedVariant: Math.max(0, Math.min(3, $.props.selectedVariant)),
    maskEnabled: $.props.maskEnabled,
    maskedCells: [...DEFAULT_MASK_CELLS],
    inpaintPrompt: "Add glowing cyan plasma relay core with volumetric specular beam",
    inpaintRevision: 1,
    lastInpaintSummary: null,
    showPromptDiff: true,
    questionIndex: 0,
    answers: [{ questionId: 0, optionIndex: 1 }],
    hintOpen: false,
    flashcardMode: $.props.flashcardMode,
    flashcardFlipped: false
  }),
  subscriptions: ({ model, props }) => {
    const nextKey = JSON.stringify(props)
    return [
      nextKey !== model.syncedKey &&
        Subscription.make("sync-imagegen-quiz-props", [nextKey], ([key]) =>
          Stream.make(
            ImageGenAndQuizMsg.SyncProps({
              syncedKey: key,
              mode: props.mode,
              selectedVariant: props.selectedVariant,
              maskEnabled: props.maskEnabled,
              flashcardMode: props.flashcardMode
            })
          )
        )
    ]
  },
  update: {
    SyncProps: ($, p) =>
      $.evolve({
        syncedKey: p.syncedKey,
        mode: p.mode,
        selectedVariant: Math.max(0, Math.min(3, p.selectedVariant)),
        maskEnabled: p.maskEnabled,
        flashcardMode: p.flashcardMode
      }),

    SetMode: ($, { mode }) => $.evolve({ mode }),

    SelectVariant: ($, { id }) => $.evolve({ selectedVariant: id }),

    ToggleMaskOverlay: ($) => $.evolve({ maskEnabled: !$.model.maskEnabled }),

    ToggleMaskCell: ($, { cellKey }) =>
      $.evolve({
        maskEnabled: true,
        maskedCells: $.model.maskedCells.includes(cellKey)
          ? $.model.maskedCells.filter((k) => k !== cellKey)
          : [...$.model.maskedCells, cellKey]
      }),

    PresetMask: ($, { kind }) => {
      if (kind === "clear") return $.evolve({ maskedCells: [] })
      if (kind === "center") return $.evolve({ maskEnabled: true, maskedCells: [...DEFAULT_MASK_CELLS] })
      return $.evolve({
        maskEnabled: true,
        maskedCells: ["2:0", "2:1", "2:2", "2:3", "2:4", "2:5", "2:6", "2:7"]
      })
    },

    UpdateInpaintPrompt: ($, { value }) => $.evolve({ inpaintPrompt: value }),

    RunInpaintRegenerate: ($) => {
      const count = $.model.maskedCells.length
      if (count === 0) return $.model
      const nextRev = $.model.inpaintRevision + 1
      const prompt = $.model.inpaintPrompt.trim() || "Synthesize high-contrast Darklit detail"
      return $.evolve({
        inpaintRevision: nextRev,
        lastInpaintSummary: `Rev v${nextRev}: Regenerated ${count} masked tiles ("${prompt}")`
      })
    },

    TogglePromptDiff: ($) => $.evolve({ showPromptDiff: !$.model.showPromptDiff }),

    SelectQuestion: ($, { index }) =>
      $.evolve({
        questionIndex: Math.max(0, Math.min(QUIZ_QUESTIONS.length - 1, index)),
        hintOpen: false,
        flashcardFlipped: false
      }),

    ChooseOption: ($, { questionId, optionIndex }) => {
      const filtered = $.model.answers.filter((a) => a.questionId !== questionId)
      return $.evolve({
        answers: [...filtered, { questionId, optionIndex }]
      })
    },

    ToggleHint: ($) => $.evolve({ hintOpen: !$.model.hintOpen }),

    ToggleFlashcardMode: ($) =>
      $.evolve({ flashcardMode: !$.model.flashcardMode, flashcardFlipped: false }),

    FlipFlashcard: ($) => $.evolve({ flashcardFlipped: !$.model.flashcardFlipped }),

    ResetQuiz: ($) =>
      $.evolve({
        questionIndex: 0,
        answers: [],
        hintOpen: false,
        flashcardFlipped: false
      })
  },
  view: (h, model) =>
    CanvasShell(
      h,
      { testId: "image-gen-and-quiz-canvas", minHeight: "760px" },
      // Header Bar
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
                label: model.mode === "study_quiz" ? "learning-block" : "Image Gen · Inpaint",
                tone: model.mode === "study_quiz" ? "ok" : "violet",
                icon: model.mode === "study_quiz" ? "brain" : "image",
                mono: true
              }),
              h.span
                .style({ color: DL.inkPrimary, fontWeight: "600", fontSize: "13.5px" })
                .children(
                  model.mode === "study_quiz"
                    ? "Interactive Systems Engineering Quiz & Study Flashcards"
                    : "4-Up Artwork Grid, 8×6 Inpainting Brush Mask & Prompt Revision Diff"
                )
            ),
          SegmentedGroup(h, {
            value: model.mode,
            onSelect: (mode) => ImageGenAndQuizMsg.SetMode({ mode }),
            testIdPrefix: "suite4-mode",
            items: [
              { value: "image_gen", label: "4-Up Grid + Inpaint", icon: "image" },
              { value: "lightbox_diff", label: "Lightbox + Prompt Diff", icon: "maximize-2" },
              { value: "study_quiz", label: "Study Quiz & Flashcards", icon: "brain" }
            ]
          })
        ),

      model.mode === "study_quiz"
        ? renderStudyQuizView(h, model)
        : renderImageGenCanvasView(h, model)
    )
})

const renderProceduralArtworkSvg = <Msg>(
  h: Html.H<Msg>,
  variant: ArtworkVariant,
  revision: number
) => {
  const w = 480
  const hgt = 360
  const revShift = (revision - 1) * 18
  const showRegenCore = revision > 1

  return h.svg
    .attrs({
      viewBox: `0 0 ${w} ${hgt}`,
      role: "img",
      "aria-label": variant.title
    })
    .style({
      width: "100%",
      height: "100%",
      display: "block",
      background: "#040407"
    })
    .children(
      // Perspective Horizon Grid
      ...[0, 1, 2, 3, 4, 5].map((i) => {
        const y = 210 + i * 28
        return h.line.key(`hl-${i}`).attrs({
          x1: "0",
          y1: String(y),
          x2: String(w),
          y2: String(y),
          stroke: "rgba(255,255,255,0.07)",
          "stroke-width": "1"
        })
      }),
      ...[-4, -3, -2, -1, 0, 1, 2, 3, 4].map((k) =>
        h.line.key(`vl-${k}`).attrs({
          x1: String(w / 2 + k * 14),
          y1: "210",
          x2: String(w / 2 + k * 78),
          y2: String(hgt),
          stroke: "rgba(255,255,255,0.06)",
          "stroke-width": "1"
        })
      ),

      // Ambient Halo Ring
      h.circle.attrs({
        cx: String(w / 2),
        cy: "152",
        r: String(78 + (revShift % 22)),
        fill: "none",
        stroke: variant.accentA,
        "stroke-width": "1.6",
        opacity: "0.55"
      }),
      h.circle.attrs({
        cx: String(w / 2),
        cy: "152",
        r: "48",
        fill: variant.accentB,
        opacity: "0.12"
      }),

      // Variant-specific Architectural Geometry
      variant.geometryKind === "monolith"
        ? h.g.children(
            h.polygon.attrs({
              points: `${w / 2},44 ${w / 2 + 54},238 ${w / 2 - 54},238`,
              fill: "#111118",
              stroke: variant.accentA,
              "stroke-width": "2"
            }),
            h.line.attrs({
              x1: String(w / 2),
              y1: "44",
              x2: String(w / 2),
              y2: "238",
              stroke: variant.accentB,
              "stroke-width": "2"
            })
          )
        : variant.geometryKind === "orbital"
          ? h.g.children(
              h.ellipse.attrs({
                cx: String(w / 2),
                cy: "152",
                rx: "126",
                ry: "42",
                fill: "none",
                stroke: variant.accentA,
                "stroke-width": "2.2"
              }),
              h.ellipse.attrs({
                cx: String(w / 2),
                cy: "152",
                rx: "46",
                ry: "102",
                fill: "none",
                stroke: variant.accentB,
                "stroke-width": "1.6"
              })
            )
          : variant.geometryKind === "lattice"
            ? h.g.children(
                ...[0, 1, 2, 3].map((idx) =>
                  h.rect.key(`lat-${idx}`).attrs({
                    x: String(w / 2 - 68 + idx * 14),
                    y: String(86 + idx * 12),
                    width: String(136 - idx * 28),
                    height: String(136 - idx * 24),
                    rx: "6",
                    fill: "none",
                    stroke: idx % 2 === 0 ? variant.accentA : variant.accentB,
                    "stroke-width": "1.8"
                  })
                )
              )
            : h.g.children(
                h.rect.attrs({
                  x: String(w / 2 - 86),
                  y: "84",
                  width: "172",
                  height: "136",
                  rx: "14",
                  fill: "#0d0d14",
                  stroke: variant.accentA,
                  "stroke-width": "2"
                }),
                h.circle.attrs({
                  cx: String(w / 2),
                  cy: "152",
                  r: "34",
                  fill: "none",
                  stroke: variant.accentB,
                  "stroke-width": "2.5"
                })
              ),

      // Inpainted Regenerated Plasma Core Overlay when revision > 1
      showRegenCore
        ? h.g.children(
            h.circle.attrs({
              cx: String(w / 2),
              cy: "146",
              r: "24",
              fill: "#22d3ee",
              opacity: "0.35"
            }),
            h.line.attrs({
              x1: String(w / 2),
              y1: "18",
              x2: String(w / 2),
              y2: "260",
              stroke: "#22d3ee",
              "stroke-width": "3",
              "stroke-dasharray": "6 4"
            }),
            h.svgText
              .attrs({
                x: "16",
                y: "26",
                fill: "#34d399",
                "font-size": "12"
              })
              .children(`INPAINT REV v${revision} · MASK SYNTHESIZED`)
          )
        : null
    )
}

const renderImageGenCanvasView = (
  h: Html.H<typeof ImageGenAndQuizMsg.Type>,
  model: typeof ImageGenAndQuizModel.Type
) => {
  const activeVariant = ARTWORK_VARIANTS[model.selectedVariant] ?? ARTWORK_VARIANTS[0]!
  const isLightbox = model.mode === "lightbox_diff"

  return h.div
    .attrs({ "data-testid": "image-gen-stage" })
    .style({
      display: "grid",
      gridTemplateColumns: isLightbox
        ? "minmax(0, 1fr) 360px"
        : "minmax(280px, 360px) minmax(0, 1fr)",
      gap: "18px",
      padding: "18px 20px",
      flex: "1"
    })
    .children(
      // Left Column (4-Up Grid in standard mode, or Large Lightbox Stage in lightbox_diff mode)
      !isLightbox
        ? h.div
            .style({ display: "flex", flexDirection: "column", gap: "12px" })
            .children(
              SectionEyebrow(
                h,
                "4-Up Generated Batch",
                ToneBadge(h, { label: `Rev v${model.inpaintRevision}`, tone: "ok", mono: true })
              ),
              h.div
                .style({
                  display: "grid",
                  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                  gap: "10px"
                })
                .children(
                  ...ARTWORK_VARIANTS.map((v) => {
                    const selected = v.id === activeVariant.id
                    return h.button
                      .key(String(v.id))
                      .attrs({
                        type: "button",
                        "aria-pressed": `${selected}`,
                        "data-testid": `artwork-variant-${v.id}`
                      })
                      .on("click", ImageGenAndQuizMsg.SelectVariant({ id: v.id }))
                      .style({
                        padding: "6px",
                        borderRadius: "10px",
                        background: selected ? DL.surface1 : DL.surface0,
                        border: `2px solid ${selected ? DL.violet : DL.hairline}`,
                        cursor: "pointer",
                        display: "flex",
                        flexDirection: "column",
                        gap: "6px",
                        textAlign: "left"
                      })
                      .children(
                        h.div
                          .style({
                            borderRadius: "7px",
                            overflow: "hidden",
                            aspectRatio: "4 / 3"
                          })
                          .children(
                            renderProceduralArtworkSvg(
                              h,
                              v,
                              selected ? model.inpaintRevision : 1
                            )
                          ),
                        h.div
                          .style({
                            fontSize: "11.5px",
                            fontWeight: "600",
                            color: DL.inkPrimary,
                            padding: "0 3px"
                          })
                          .children(v.title),
                        h.div
                          .style({
                            fontFamily: DL.fontMono,
                            fontSize: "10px",
                            color: DL.inkMuted,
                            padding: "0 3px 2px"
                          })
                          .children(v.seed)
                      )
                  })
                ),
              PillButton(h, {
                label: "Open Lightbox & Prompt Diff View",
                icon: "maximize-2",
                onClick: ImageGenAndQuizMsg.SetMode({ mode: "lightbox_diff" })
              })
            )
        : null,

      // Interactive Inpaint Canvas + 8x6 Brush Mask Stage
      h.div
        .style({
          display: "flex",
          flexDirection: "column",
          gap: "12px",
          minWidth: "0"
        })
        .children(
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
              flexWrap: "wrap"
            })
            .children(
              h.div
                .style({ display: "flex", alignItems: "center", gap: "8px" })
                .children(
                  h.span
                    .style({ fontSize: "14px", fontWeight: "600", color: DL.inkPrimary })
                    .children(activeVariant.title),
                  ToneBadge(h, {
                    label: `${model.maskedCells.length} / 48 mask cells`,
                    tone: model.maskedCells.length > 0 ? "cyan" : "neutral",
                    mono: true
                  })
                ),
              h.div
                .style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" })
                .children(
                  PillButton(h, {
                    label: model.maskEnabled ? "8×6 Mask Active" : "Show 8×6 Mask",
                    compact: true,
                    icon: "pencil",
                    active: model.maskEnabled,
                    tone: model.maskEnabled ? "cyan" : undefined,
                    onClick: ImageGenAndQuizMsg.ToggleMaskOverlay()
                  }),
                  PillButton(h, {
                    label: "Center Mask",
                    compact: true,
                    onClick: ImageGenAndQuizMsg.PresetMask({ kind: "center" })
                  }),
                  PillButton(h, {
                    label: "Horizon Band",
                    compact: true,
                    onClick: ImageGenAndQuizMsg.PresetMask({ kind: "horizon" })
                  }),
                  PillButton(h, {
                    label: "Clear Mask",
                    compact: true,
                    icon: "trash",
                    onClick: ImageGenAndQuizMsg.PresetMask({ kind: "clear" })
                  })
                )
            ),

          // Stage Frame + Interactive 8x6 Brush Mask Grid Overlay
          h.div
            .style({
              position: "relative",
              width: "100%",
              aspectRatio: "4 / 3",
              maxHeight: "430px",
              borderRadius: "11px",
              overflow: "hidden",
              border: `1px solid ${DL.hairlineStrong}`,
              background: "#040407"
            })
            .children(
              renderProceduralArtworkSvg(h, activeVariant, model.inpaintRevision),
              model.maskEnabled
                ? h.div
                    .attrs({
                      role: "grid",
                      "aria-label": "8 by 6 Inpainting Brush Mask Overlay",
                      "data-testid": "inpaint-mask-grid"
                    })
                    .style({
                      position: "absolute",
                      inset: "0",
                      display: "grid",
                      gridTemplateColumns: `repeat(${MASK_COLS}, minmax(0, 1fr))`,
                      gridTemplateRows: `repeat(${MASK_ROWS}, minmax(0, 1fr))`
                    })
                    .children(
                      ...Array.from({ length: MASK_ROWS * MASK_COLS }, (_, idx) => {
                        const r = Math.floor(idx / MASK_COLS)
                        const c = idx % MASK_COLS
                        const key = `${r}:${c}`
                        const painted = model.maskedCells.includes(key)
                        return h.button
                          .key(key)
                          .attrs({
                            type: "button",
                            "aria-label": `Mask cell row ${r + 1} col ${c + 1}`,
                            "aria-pressed": `${painted}`,
                            "data-testid": `mask-cell-${r}-${c}`
                          })
                          .on("click", ImageGenAndQuizMsg.ToggleMaskCell({ cellKey: key }))
                          .style({
                            background: painted
                              ? "rgba(34, 211, 238, 0.28)"
                              : "rgba(255, 255, 255, 0.01)",
                            border: painted
                              ? "1px solid rgba(34, 211, 238, 0.72)"
                              : "1px dashed rgba(255, 255, 255, 0.08)",
                            cursor: "crosshair",
                            padding: "0",
                            color: "#ffffff",
                            fontFamily: DL.fontMono,
                            fontSize: "9.5px"
                          })
                          .children(painted ? "✦" : "")
                      })
                    )
                : null
            ),

          // Regenerate Masked Region Prompt Bar
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              gap: "8px",
              padding: "10px 12px",
              borderRadius: "9px",
              background: DL.surface0,
              border: `1px solid ${DL.hairline}`
            })
            .children(
              Icon(h, { name: "sparkles", size: 15 }),
              h.input
                .attrs({
                  type: "text",
                  "aria-label": "Inpainting regeneration prompt",
                  placeholder: "Describe replacement for masked tiles…"
                })
                .value(model.inpaintPrompt)
                .on("input", ({ value }) =>
                  ImageGenAndQuizMsg.UpdateInpaintPrompt({ value })
                )
                .on(
                  "keydown",
                  ({ key, composing }) =>
                    key === "Enter" && !composing
                      ? ImageGenAndQuizMsg.RunInpaintRegenerate()
                      : undefined,
                  { preventDefault: true }
                )
                .style({
                  flex: "1",
                  background: DL.void,
                  color: DL.inkPrimary,
                  border: `1px solid ${DL.hairline}`,
                  borderRadius: "7px",
                  padding: "6px 10px",
                  fontSize: "12.5px",
                  fontFamily: DL.fontSans,
                  outline: "none"
                }),
              PillButton(h, {
                label: "Regenerate masked region",
                primary: true,
                icon: "refresh",
                disabled: model.maskedCells.length === 0,
                testId: "regenerate-masked-btn",
                onClick: ImageGenAndQuizMsg.RunInpaintRegenerate()
              })
            ),

          model.lastInpaintSummary
            ? ToneBadge(h, {
                label: model.lastInpaintSummary,
                tone: "ok",
                icon: "check-circle"
              })
            : null,

          // Prompt Diff (v1 -> v2) Card (shown inline below or in right column)
          !isLightbox ? renderPromptDiffCard(h) : null
        ),

      // Right Column when in Lightbox + Prompt Diff Mode
      isLightbox
        ? h.aside
            .style({
              display: "flex",
              flexDirection: "column",
              gap: "14px"
            })
            .children(
              renderPromptDiffCard(h),
              h.div
                .style({
                  padding: "14px",
                  borderRadius: "10px",
                  background: DL.surface0,
                  border: `1px solid ${DL.hairline}`,
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px"
                })
                .children(
                  SectionEyebrow(h, "Generation Telemetry"),
                  h.div
                    .style({ fontFamily: DL.fontMono, fontSize: "11.5px", color: DL.inkBody })
                    .children(`${activeVariant.sampler} · ${activeVariant.seed}`),
                  h.div
                    .style({ display: "flex", gap: "6px", flexWrap: "wrap" })
                    .children(
                      ...ARTWORK_VARIANTS.map((v) =>
                        PillButton(h, {
                          label: `Var ${String.fromCharCode(65 + v.id)}`,
                          compact: true,
                          mono: true,
                          active: v.id === activeVariant.id,
                          onClick: ImageGenAndQuizMsg.SelectVariant({ id: v.id })
                        })
                      )
                    )
                )
            )
        : null
    )
}

const renderPromptDiffCard = <Msg>(h: Html.H<Msg>) =>
  h.div
    .attrs({ "data-testid": "prompt-diff-card" })
    .style({
      padding: "14px 16px",
      borderRadius: "10px",
      background: DL.surface0,
      border: `1px solid ${DL.hairline}`,
      display: "flex",
      flexDirection: "column",
      gap: "9px"
    })
    .children(
      SectionEyebrow(
        h,
        "Prompt Diff (v1 → v2)",
        ToneBadge(h, { label: "-2 · +3 tokens", tone: "info", mono: true })
      ),
      h.div
        .style({
          display: "flex",
          flexWrap: "wrap",
          gap: "6px",
          lineHeight: "1.6",
          fontSize: "12.5px"
        })
        .children(
          ...PROMPT_DIFF_TOKENS.map((tok, i) =>
            h.span
              .key(`ptok-${i}`)
              .style(
                tok.kind === "del"
                  ? {
                      padding: "1px 7px",
                      borderRadius: "5px",
                      background: DL.alertBg,
                      border: `1px solid ${DL.alertBorder}`,
                      color: DL.alert,
                      textDecoration: "line-through"
                    }
                  : tok.kind === "add"
                    ? {
                        padding: "1px 7px",
                        borderRadius: "5px",
                        background: DL.okBg,
                        border: `1px solid ${DL.okBorder}`,
                        color: DL.ok,
                        fontWeight: "500"
                      }
                    : {
                        padding: "1px 2px",
                        color: DL.inkBody
                      }
              )
              .children(tok.kind === "del" ? `- ${tok.text}` : tok.kind === "add" ? `+ ${tok.text}` : tok.text)
          )
        )
    )

const renderStudyQuizView = (
  h: Html.H<typeof ImageGenAndQuizMsg.Type>,
  model: typeof ImageGenAndQuizModel.Type
) => {
  const q = QUIZ_QUESTIONS[model.questionIndex] ?? QUIZ_QUESTIONS[0]!
  const chosenEntry = model.answers.find((a) => a.questionId === q.id)
  const chosenOption =
    chosenEntry !== undefined ? q.options[chosenEntry.optionIndex] : undefined

  const totalCorrect = model.answers.filter((a) => {
    const question = QUIZ_QUESTIONS.find((item) => item.id === a.questionId)
    return Boolean(question?.options[a.optionIndex]?.isCorrect)
  }).length
  const progressPct = Math.round((model.answers.length / QUIZ_QUESTIONS.length) * 100)

  return h.div
    .attrs({ "data-testid": "study-quiz-card" })
    .style({
      maxWidth: "860px",
      width: "100%",
      margin: "0 auto",
      padding: "24px 20px",
      display: "flex",
      flexDirection: "column",
      gap: "16px",
      flex: "1"
    })
    .children(
      // Quiz Top Progress & Mode Controls
      h.div
        .style({
          padding: "14px 16px",
          borderRadius: "10px",
          background: DL.surface0,
          border: `1px solid ${DL.hairline}`,
          display: "flex",
          flexDirection: "column",
          gap: "10px"
        })
        .children(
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
                    label: `Question ${q.id + 1}/${QUIZ_QUESTIONS.length}`,
                    tone: "info",
                    mono: true
                  }),
                  h.span
                    .style({ color: DL.inkPrimary, fontWeight: "600", fontSize: "13px" })
                    .children(q.topic)
                ),
              h.div
                .style({ display: "flex", alignItems: "center", gap: "6px" })
                .children(
                  PillButton(h, {
                    label: model.flashcardMode ? "Quiz Mode" : "Flip Flashcard Mode",
                    compact: true,
                    icon: "rotate-cw",
                    active: model.flashcardMode,
                    tone: model.flashcardMode ? "violet" : undefined,
                    testId: "toggle-flashcard-mode",
                    onClick: ImageGenAndQuizMsg.ToggleFlashcardMode()
                  }),
                  PillButton(h, {
                    label: model.hintOpen ? "Hide Hint" : "Show Hint",
                    compact: true,
                    icon: "info",
                    active: model.hintOpen,
                    testId: "toggle-quiz-hint",
                    onClick: ImageGenAndQuizMsg.ToggleHint()
                  }),
                  PillButton(h, {
                    label: "Reset",
                    compact: true,
                    icon: "rotate-ccw",
                    onClick: ImageGenAndQuizMsg.ResetQuiz()
                  })
                )
            ),
          // Progress Bar
          h.div
            .style({
              width: "100%",
              height: "6px",
              borderRadius: "999px",
              background: DL.surface2,
              overflow: "hidden"
            })
            .children(
              h.div.style({
                width: `${Math.max(8, progressPct)}%`,
                height: "100%",
                background: DL.ok,
                transition: "width 180ms ease"
              })
            ),
          // Question Number Pills
          h.div
            .style({ display: "flex", gap: "6px", flexWrap: "wrap" })
            .children(
              ...QUIZ_QUESTIONS.map((item, idx) => {
                const ans = model.answers.find((a) => a.questionId === item.id)
                const ok = ans !== undefined && Boolean(item.options[ans.optionIndex]?.isCorrect)
                return PillButton(h, {
                  label: `Q${idx + 1}${ans !== undefined ? (ok ? " ✓" : " ·") : ""}`,
                  compact: true,
                  mono: true,
                  active: idx === model.questionIndex,
                  tone: ans !== undefined ? (ok ? "ok" : "warn") : undefined,
                  onClick: ImageGenAndQuizMsg.SelectQuestion({ index: idx })
                })
              })
            )
        ),

      // Flashcard Flip Surface OR Interactive Multiple-Choice Question Card
      model.flashcardMode
        ? h.div
            .attrs({
              role: "button",
              tabindex: "0",
              "data-testid": "study-flashcard-surface"
            })
            .on("click", ImageGenAndQuizMsg.FlipFlashcard())
            .style({
              minHeight: "240px",
              padding: "28px",
              borderRadius: "12px",
              background: model.flashcardFlipped ? DL.surface1 : DL.surface0,
              border: `1px solid ${model.flashcardFlipped ? DL.okBorder : DL.violetBorder}`,
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
              gap: "16px",
              cursor: "pointer"
            })
            .children(
              SectionEyebrow(
                h,
                model.flashcardFlipped ? "Flashcard Back · Key Synthesis" : "Flashcard Front · Prompt",
                ToneBadge(h, {
                  label: "Click card to flip",
                  tone: model.flashcardFlipped ? "ok" : "violet"
                })
              ),
              h.div
                .style({
                  fontSize: "16px",
                  lineHeight: "1.6",
                  fontWeight: "500",
                  color: DL.inkPrimary
                })
                .children(model.flashcardFlipped ? q.flashcardBack : q.question),
              h.div.children(
                PillButton(h, {
                  label: model.flashcardFlipped ? "Show Question Front" : "Flip to Answer",
                  icon: "rotate-cw",
                  onClick: ImageGenAndQuizMsg.FlipFlashcard()
                })
              )
            )
        : h.div
            .style({
              padding: "20px 22px",
              borderRadius: "11px",
              background: DL.surface0,
              border: `1px solid ${DL.hairline}`,
              display: "flex",
              flexDirection: "column",
              gap: "14px"
            })
            .children(
              h.h3
                .style({
                  margin: "0",
                  fontSize: "16px",
                  fontWeight: "600",
                  lineHeight: "1.5",
                  color: DL.inkPrimary
                })
                .children(q.question),

              model.hintOpen
                ? h.div
                    .class("oa-sb-enter")
                    .style({
                      padding: "10px 12px",
                      borderRadius: "8px",
                      background: DL.infoBg,
                      border: `1px solid ${DL.infoBorder}`,
                      color: DL.inkPrimary,
                      fontSize: "12.5px"
                    })
                    .children(`Hint: ${q.hint}`)
                : null,

              // Options List
              h.div
                .style({ display: "flex", flexDirection: "column", gap: "8px" })
                .children(
                  ...q.options.map((opt, oIdx) => {
                    const isPicked = chosenEntry?.optionIndex === oIdx
                    const revealCorrect = chosenEntry !== undefined && opt.isCorrect
                    const border = isPicked
                      ? opt.isCorrect
                        ? DL.okBorder
                        : DL.warnBorder
                      : revealCorrect
                        ? DL.okBorder
                        : DL.hairline
                    const bg = isPicked
                      ? opt.isCorrect
                        ? DL.okBg
                        : DL.warnBg
                      : DL.void
                    return h.button
                      .key(`opt-${oIdx}`)
                      .attrs({
                        type: "button",
                        "aria-pressed": `${isPicked}`,
                        "data-testid": `quiz-option-${oIdx}`
                      })
                      .on(
                        "click",
                        ImageGenAndQuizMsg.ChooseOption({
                          questionId: q.id,
                          optionIndex: oIdx
                        })
                      )
                      .style({
                        textAlign: "left",
                        padding: "11px 14px",
                        borderRadius: "9px",
                        background: bg,
                        border: `1px solid ${border}`,
                        color: DL.inkPrimary,
                        fontSize: "13px",
                        display: "flex",
                        alignItems: "center",
                        gap: "10px",
                        cursor: "pointer"
                      })
                      .children(
                        h.span
                          .style({
                            fontFamily: DL.fontMono,
                            fontSize: "11.5px",
                            fontWeight: "700",
                            padding: "2px 7px",
                            borderRadius: "5px",
                            background: DL.surface2,
                            color: DL.inkPrimary
                          })
                          .children(String.fromCharCode(65 + oIdx)),
                        h.span.style({ flex: "1" }).children(opt.label)
                      )
                  })
                ),

              // Instant Rationale Explanation Card
              chosenOption
                ? h.div
                    .class("oa-sb-enter")
                    .attrs({ "data-testid": "quiz-rationale-card" })
                    .style({
                      padding: "12px 14px",
                      borderRadius: "9px",
                      background: chosenOption.isCorrect ? DL.okBg : DL.warnBg,
                      border: `1px solid ${
                        chosenOption.isCorrect ? DL.okBorder : DL.warnBorder
                      }`,
                      display: "flex",
                      flexDirection: "column",
                      gap: "5px"
                    })
                    .children(
                      ToneBadge(h, {
                        label: chosenOption.isCorrect
                          ? "Correct · Verified Invariant"
                          : "Not Quite · Review Rationale",
                        tone: chosenOption.isCorrect ? "ok" : "warn",
                        icon: chosenOption.isCorrect ? "check-circle" : "alert-circle"
                      }),
                      h.div
                        .style({ fontSize: "12.5px", color: DL.inkPrimary, lineHeight: "1.55" })
                        .children(chosenOption.rationale)
                    )
                : null
            ),

      // Score Breakdown & Prev/Next Footer
      h.div
        .style({
          padding: "13px 16px",
          borderRadius: "10px",
          background: DL.surface0,
          border: `1px solid ${DL.hairline}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "10px",
          flexWrap: "wrap"
        })
        .children(
          h.div
            .style({ display: "flex", alignItems: "center", gap: "10px" })
            .children(
              ToneBadge(h, {
                label: `Score: ${totalCorrect} / ${QUIZ_QUESTIONS.length}`,
                tone: totalCorrect === QUIZ_QUESTIONS.length ? "ok" : "info",
                mono: true
              }),
              h.span
                .style({ fontSize: "12px", color: DL.inkMuted })
                .children(
                  `${model.answers.length} of ${QUIZ_QUESTIONS.length} questions answered`
                )
            ),
          h.div
            .style({ display: "flex", gap: "6px" })
            .children(
              PillButton(h, {
                label: "Prev Question",
                compact: true,
                icon: "chevron-left",
                disabled: model.questionIndex === 0,
                onClick: ImageGenAndQuizMsg.SelectQuestion({
                  index: model.questionIndex - 1
                })
              }),
              PillButton(h, {
                label: "Next Question",
                compact: true,
                primary: true,
                icon: "chevron-right",
                disabled: model.questionIndex >= QUIZ_QUESTIONS.length - 1,
                onClick: ImageGenAndQuizMsg.SelectQuestion({
                  index: model.questionIndex + 1
                })
              })
            )
        )
    )
}

export interface ImageGenAndQuizStoryArgs {
  readonly mode: Suite4Mode
  readonly selectedVariant: number
  readonly maskEnabled: boolean
  readonly flashcardMode: boolean
}

export const makeImageGenAndQuizStoryTarget = (
  fixed?: Partial<ImageGenAndQuizStoryArgs>
): EffectStoryTarget<ImageGenAndQuizStoryArgs> => ({
  kind: "component",
  component: ImageGenAndQuiz,
  propsFromArgs: (args) => ({
    mode: fixed?.mode ?? args.mode ?? "image_gen",
    selectedVariant: fixed?.selectedVariant ?? args.selectedVariant ?? 0,
    maskEnabled: fixed?.maskEnabled ?? args.maskEnabled ?? true,
    flashcardMode: fixed?.flashcardMode ?? args.flashcardMode ?? false
  })
})
