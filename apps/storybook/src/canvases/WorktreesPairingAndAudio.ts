import { Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type { EffectStoryTarget } from "@openagentsinc/storybook-effect-ui"
import { Icon } from "@openagentsinc/ui"
import {
  type BadgeTone,
  CanvasShell,
  DL,
  PillButton,
  SectionEyebrow,
  SegmentedGroup,
  ToneBadge
} from "./theme.ts"

export type Suite6Screen = "worktrees" | "pairing" | "audio"
export type PairingStep = "scan" | "verify_sas" | "paired"

const WorktreeRowSchema = Schema.Struct({
  id: Schema.String,
  branch: Schema.String,
  path: Schema.String,
  prBadge: Schema.NullOr(Schema.String),
  additions: Schema.Number,
  deletions: Schema.Number,
  ports: Schema.String,
  status: Schema.Literals(["clean", "active", "orphan"]),
  lastHeartbeat: Schema.String
})
type WorktreeRow = typeof WorktreeRowSchema.Type

const INITIAL_WORKTREES: ReadonlyArray<WorktreeRow> = [
  {
    id: "wt-main",
    branch: "main",
    path: "~/work/openagents",
    prBadge: null,
    additions: 0,
    deletions: 0,
    ports: ":3000, :6006",
    status: "clean",
    lastHeartbeat: "Pinned · Primary"
  },
  {
    id: "wt-storybook",
    branch: "wt/storybook-parity",
    path: "~/work/openagents/.worktrees/storybook-parity",
    prBadge: "PR #14935",
    additions: 618,
    deletions: 24,
    ports: ":6007, :9229",
    status: "active",
    lastHeartbeat: "Active · 12s ago"
  },
  {
    id: "wt-noise",
    branch: "wt/noise-relay",
    path: "~/work/openagents/.worktrees/noise-relay",
    prBadge: "PR #14938",
    additions: 84,
    deletions: 11,
    ports: ":4120, :8787",
    status: "active",
    lastHeartbeat: "Active · 2m ago"
  },
  {
    id: "wt-orphan",
    branch: "wt/orphan",
    path: "~/work/openagents/.worktrees/orphan-exp-09",
    prBadge: null,
    additions: 142,
    deletions: 18,
    ports: "unleased",
    status: "orphan",
    lastHeartbeat: "Stale · 6d ago"
  }
]

const SecretItemSchema = Schema.Struct({
  key: Schema.String,
  maskedPreview: Schema.String,
  revealedPreview: Schema.String,
  scope: Schema.String,
  revealed: Schema.Boolean
})

const INITIAL_SECRETS: ReadonlyArray<typeof SecretItemSchema.Type> = [
  {
    key: "OA_EDGE_PROXY_LEASE_TOKEN",
    maskedPreview: "oa_lease_••••••••••••••••••••9f2a",
    revealedPreview: "oa_lease_live_8841c0e7d21b44a09f2a",
    scope: "Host Proxy Vault",
    revealed: false
  },
  {
    key: "GITHUB_APP_INSTALLATION_ID",
    maskedPreview: "••••••••",
    revealedPreview: "58294017",
    scope: "Worktree Read/PR",
    revealed: false
  },
  {
    key: "TURSO_RADIX_REPLICA_URL",
    maskedPreview: "libsql://••••••••••••••••.turso.io",
    revealedPreview: "libsql://oa-radix-usw2.turso.io",
    scope: "Read-Only",
    revealed: false
  }
]

const PairedDeviceSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  platform: Schema.Literals(["iOS", "Android"]),
  enclaveLabel: Schema.String,
  fingerprint: Schema.String,
  lastSeen: Schema.String
})

const INITIAL_DEVICES: ReadonlyArray<typeof PairedDeviceSchema.Type> = [
  {
    id: "dev-iphone",
    name: "Christopher's iPhone 17 Pro",
    platform: "iOS",
    enclaveLabel: "Apple Secure Enclave · P-256",
    fingerprint: "SHA256:9f:4c:18:e2:77:b1",
    lastSeen: "Connected now · HPV3 Relay"
  },
  {
    id: "dev-pixel",
    name: "Pixel 10 Pro Fold (Testbench)",
    platform: "Android",
    enclaveLabel: "Titan M2 StrongBox · P-256",
    fingerprint: "SHA256:3a:81:0d:c4:59:12",
    lastSeen: "Idle · 18m ago"
  }
]

interface TranscriptSegment {
  readonly id: string
  readonly timestamp: string
  readonly seconds: number
  readonly speaker: string
  readonly speakerColor: string
  readonly text: string
}

const TRANSCRIPT_SEGMENTS: ReadonlyArray<TranscriptSegment> = [
  {
    id: "seg-1",
    timestamp: "00:14",
    seconds: 14,
    speaker: "Christopher",
    speakerColor: DL.ok,
    text: "Let's lock the canary promotion criteria for the 64-token radix KV cache and make sure orphan worktrees surface dirty diff counts before pruning."
  },
  {
    id: "seg-2",
    timestamp: "01:08",
    seconds: 68,
    speaker: "Maya Lin",
    speakerColor: DL.info,
    text: "EU-Central B200 canary hit 94.6% prefix reuse at 11.8ms p50 TTFT. I'll wire the 92% HBM eviction watermark alert before tonight's soak."
  },
  {
    id: "seg-3",
    timestamp: "02:41",
    seconds: 161,
    speaker: "Marcus Chen",
    speakerColor: DL.violet,
    text: "Mobile HPV3 QR pairing passed the Secure Enclave attestation audit—both peers now confirm the 6-digit SAS code 482 · 917 prior to syncing session keys."
  },
  {
    id: "seg-4",
    timestamp: "03:52",
    seconds: 232,
    speaker: "Christopher",
    speakerColor: DL.ok,
    text: "Great. Extract those three deliverables into tracked tasks on PR #14935 and schedule the 24-hour soak check in Automations."
  }
]

const ActionTaskSchema = Schema.Struct({
  id: Schema.String,
  owner: Schema.String,
  title: Schema.String,
  refBadge: Schema.String,
  done: Schema.Boolean
})

const INITIAL_EXTRACTED_TASKS: ReadonlyArray<typeof ActionTaskSchema.Type> = [
  {
    id: "task-1",
    owner: "Maya Lin",
    title: "Enable `oa.kv.evict_blocked` telemetry alert at >= 92% HBM occupancy",
    refBadge: "01:08 · Infra",
    done: true
  },
  {
    id: "task-2",
    owner: "Marcus Chen",
    title: "Publish Secure Enclave P-256 + 6-digit SAS pairing vector test suite",
    refBadge: "02:41 · Security",
    done: false
  },
  {
    id: "task-3",
    owner: "Christopher",
    title: "Gate `wt/orphan` pruning behind dirty diff (+142 -18) confirmation",
    refBadge: "03:52 · PR #14935",
    done: false
  }
]

export const WorktreesPairingAndAudioProps = Schema.Struct({
  screen: Schema.Literals(["worktrees", "pairing", "audio"]),
  pairingStep: Schema.Literals(["scan", "verify_sas", "paired"]),
  recording: Schema.Boolean,
  extractedSummaryOpen: Schema.Boolean
})
export type WorktreesPairingAndAudioProps = typeof WorktreesPairingAndAudioProps.Type

const WorktreesPairingAndAudioModel = Schema.Struct({
  syncedKey: Schema.String,
  screen: Schema.Literals(["worktrees", "pairing", "audio"]),
  // Worktrees state
  worktrees: Schema.Array(WorktreeRowSchema),
  selectedWorktreeId: Schema.String,
  zedBanner: Schema.NullOr(Schema.String),
  setupScript: Schema.String,
  secrets: Schema.Array(SecretItemSchema),
  setupLogs: Schema.Array(Schema.String),
  // QR Pairing state
  pairingStep: Schema.Literals(["scan", "verify_sas", "paired"]),
  handshakeNonce: Schema.Number,
  pairedDevices: Schema.Array(PairedDeviceSchema),
  // Audio Recorder state
  recording: Schema.Boolean,
  elapsedSeconds: Schema.Number, // starts at 258 => 04:18
  micInput: Schema.String,
  vadMode: Schema.String,
  activeSegmentId: Schema.String,
  extractedSummaryOpen: Schema.Boolean,
  actionTasks: Schema.Array(ActionTaskSchema)
})

const WorktreesPairingAndAudioMsg = UiSchema.TaggedEnum({
  SyncProps: {
    syncedKey: Schema.String,
    screen: Schema.Literals(["worktrees", "pairing", "audio"]),
    pairingStep: Schema.Literals(["scan", "verify_sas", "paired"]),
    recording: Schema.Boolean,
    extractedSummaryOpen: Schema.Boolean
  },
  SetScreen: { screen: Schema.Literals(["worktrees", "pairing", "audio"]) },
  // Worktrees messages
  SelectWorktree: { id: Schema.String },
  OpenInZed: { branch: Schema.String, path: Schema.String },
  PruneOrphanWorktree: { id: Schema.String },
  UpdateSetupScript: { value: Schema.String },
  RunSetupScript: {},
  ToggleSecretReveal: { key: Schema.String },
  // Pairing messages
  SetPairingStep: { step: Schema.Literals(["scan", "verify_sas", "paired"]) },
  ConfirmSasAndPair: {},
  RotateQrNonce: {},
  RevokeDevice: { id: Schema.String },
  // Audio messages
  ToggleRecording: {},
  AudioTick: {},
  SetMicInput: { mic: Schema.String },
  SetVadMode: { vad: Schema.String },
  SelectSegment: { id: Schema.String, seconds: Schema.Number },
  ExtractActionItems: {},
  ToggleActionTask: { id: Schema.String }
})
type Msg = typeof WorktreesPairingAndAudioMsg.Type

const formatClock = (totalSec: number): string => {
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
}

const computeSasFromNonce = (nonce: number): string => {
  if (nonce === 1) return "482 · 917"
  const left = ((482 + nonce * 137) % 900) + 100
  const right = ((917 + nonce * 251) % 900) + 100
  return `${left} · ${right}`
}

export const WorktreesPairingAndAudio = Html.component({
  name: "WorktreesPairingAndAudio",
  props: WorktreesPairingAndAudioProps,
  model: WorktreesPairingAndAudioModel,
  message: WorktreesPairingAndAudioMsg,
  restore: false
}).make({
  init: ($) => ({
    syncedKey: JSON.stringify($.props),
    screen: $.props.screen,
    worktrees: [...INITIAL_WORKTREES],
    selectedWorktreeId: "wt-storybook",
    zedBanner: null,
    setupScript:
      "pnpm install --frozen-lockfile && pnpm --dir packages/ui build && ./scripts/lease-ports.sh",
    secrets: [...INITIAL_SECRETS],
    setupLogs: [
      "[env] overlayfs worktree wt/storybook-parity mounted in 340ms",
      "[lease] reserved localhost ports :6007 (Storybook) and :9229 (Inspector)",
      "[vault] 3 zero-secret proxy handles bound via UNIX socket /tmp/oa-vault.sock",
      "[ready] pnpm check -> 0 errors across 19 packages"
    ],
    pairingStep: $.props.pairingStep,
    handshakeNonce: 1,
    pairedDevices: [...INITIAL_DEVICES],
    recording: $.props.recording,
    elapsedSeconds: 258, // 04:18
    micInput: "Studio Display Mic",
    vadMode: "Server VAD",
    activeSegmentId: "seg-2",
    extractedSummaryOpen: $.props.extractedSummaryOpen,
    actionTasks: [...INITIAL_EXTRACTED_TASKS]
  }),
  subscriptions: ({ model, props }) => {
    const nextKey = JSON.stringify(props)
    const subs: Array<Subscription.Subscription<Msg> | false> = [
      nextKey !== model.syncedKey &&
        Subscription.make("sync-suite6-props", [nextKey], ([key]) =>
          Stream.succeed<Msg>(
            WorktreesPairingAndAudioMsg.SyncProps({
              syncedKey: key,
              screen: props.screen,
              pairingStep: props.pairingStep,
              recording: props.recording,
              extractedSummaryOpen: props.extractedSummaryOpen
            })
          )
        ),
      model.screen === "audio" &&
        model.recording &&
        Subscription.make(
          "audio-recorder-live-tick",
          Stream.tick("1 second").pipe(
            Stream.as<Msg>(WorktreesPairingAndAudioMsg.AudioTick())
          )
        )
    ]
    return subs
  },
  update: {
    SyncProps: ($, p) =>
      $.evolve({
        syncedKey: p.syncedKey,
        screen: p.screen,
        pairingStep: p.pairingStep,
        recording: p.recording,
        extractedSummaryOpen: p.extractedSummaryOpen
      }),

    SetScreen: ($, { screen }) => $.evolve({ screen }),

    SelectWorktree: ($, { id }) => $.evolve({ selectedWorktreeId: id }),

    OpenInZed: ($, { branch, path }) =>
      $.evolve({
        zedBanner: `Opened ${branch} in Zed (${path})`,
        setupLogs: [
          ...$.model.setupLogs,
          `[zed] launched zed://${path} with LSP + Effect TS plugin attached`
        ]
      }),

    PruneOrphanWorktree: ($, { id }) => {
      const target = $.model.worktrees.find((w) => w.id === id)
      return $.evolve({
        worktrees: $.model.worktrees.filter((w) => w.id !== id),
        selectedWorktreeId: "wt-main",
        setupLogs: [
          ...$.model.setupLogs,
          `[gc] stashed dirty diff (+${target?.additions ?? 142} -${target?.deletions ?? 18}) to refs/oa/recovery and pruned ${target?.branch ?? "wt/orphan"}`
        ]
      })
    },

    UpdateSetupScript: ($, { value }) => $.evolve({ setupScript: value }),

    RunSetupScript: ($) =>
      $.evolve({
        setupLogs: [
          ...$.model.setupLogs,
          `[exec] $ ${$.model.setupScript}`,
          `[done] bootstrap completed in 1.42s · ports & secret handles healthy`
        ]
      }),

    ToggleSecretReveal: ($, { key }) =>
      $.evolve({
        secrets: $.model.secrets.map((s) =>
          s.key === key ? { ...s, revealed: !s.revealed } : s
        )
      }),

    SetPairingStep: ($, { step }) => $.evolve({ pairingStep: step }),

    ConfirmSasAndPair: ($) => {
      const sas = computeSasFromNonce($.model.handshakeNonce)
      const newId = `dev-paired-${$.model.handshakeNonce}`
      const alreadyExists = $.model.pairedDevices.some((d) => d.id === newId)
      return $.evolve({
        pairingStep: "paired",
        pairedDevices: alreadyExists
          ? $.model.pairedDevices
          : [
              {
                id: newId,
                name: `iPad Pro M5 · SAS ${sas}`,
                platform: "iOS" as const,
                enclaveLabel: "Apple Secure Enclave · P-256 Verified",
                fingerprint: `SHA256:7d:20:4f:a9:11:${String($.model.handshakeNonce).padStart(2, "0")}`,
                lastSeen: "Just paired · Mutual E2EE active"
              },
              ...$.model.pairedDevices
            ]
      })
    },

    RotateQrNonce: ($) =>
      $.evolve({
        handshakeNonce: $.model.handshakeNonce + 1,
        pairingStep: "scan"
      }),

    RevokeDevice: ($, { id }) =>
      $.evolve({
        pairedDevices: $.model.pairedDevices.filter((d) => d.id !== id)
      }),

    ToggleRecording: ($) => $.evolve({ recording: !$.model.recording }),

    AudioTick: ($) => $.evolve({ elapsedSeconds: $.model.elapsedSeconds + 1 }),

    SetMicInput: ($, { mic }) => $.evolve({ micInput: mic }),

    SetVadMode: ($, { vad }) => $.evolve({ vadMode: vad }),

    SelectSegment: ($, { id, seconds }) =>
      $.evolve({
        activeSegmentId: id,
        elapsedSeconds: Math.max($.model.elapsedSeconds, seconds)
      }),

    ExtractActionItems: ($) => $.evolve({ extractedSummaryOpen: true }),

    ToggleActionTask: ($, { id }) =>
      $.evolve({
        actionTasks: $.model.actionTasks.map((t) =>
          t.id === id ? { ...t, done: !t.done } : t
        )
      })
  },
  view: (h, model) =>
    CanvasShell(
      h,
      { testId: "worktrees-pairing-audio-screen", minHeight: "760px" },
      // Top Screen Navigation Header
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
                  model.screen === "worktrees"
                    ? "Worktrees & Env"
                    : model.screen === "pairing"
                      ? "HPV3 · E2EE Pairing"
                      : "Audio & Diarization",
                tone:
                  model.screen === "worktrees"
                    ? "info"
                    : model.screen === "pairing"
                      ? "ok"
                      : "alert",
                icon:
                  model.screen === "worktrees"
                    ? "git-branch"
                    : model.screen === "pairing"
                      ? "smartphone"
                      : "mic"
              }),
              h.span
                .style({ color: DL.inkPrimary, fontWeight: "600", fontSize: "13.5px" })
                .children(
                  model.screen === "worktrees"
                    ? "Git Worktrees, Port Leases & Zero-Secret Environment Vault"
                    : model.screen === "pairing"
                      ? "Mobile Companion QR Handshake & 6-Digit SAS Verification"
                      : "Live Meeting Recorder, Speaker Diarization & Task Extraction"
                )
            ),
          SegmentedGroup(h, {
            value: model.screen,
            onSelect: (screen) => WorktreesPairingAndAudioMsg.SetScreen({ screen }),
            testIdPrefix: "suite6-screen",
            items: [
              { value: "worktrees", label: "Worktrees & Vault", icon: "git-branch" },
              { value: "pairing", label: "E2EE QR Pairing", icon: "smartphone" },
              { value: "audio", label: "Audio Recorder", icon: "mic" }
            ]
          })
        ),

      model.screen === "worktrees"
        ? renderWorktreesScreen(h, model)
        : model.screen === "pairing"
          ? renderQrPairingScreen(h, model)
          : renderAudioRecorderScreen(h, model)
    )
})

const renderWorktreesScreen = (
  h: Html.H<Msg>,
  model: typeof WorktreesPairingAndAudioModel.Type
) =>
  h.div
    .attrs({ "data-testid": "worktrees-manager-view" })
    .style({
      display: "grid",
      gridTemplateColumns: "minmax(0, 1.25fr) minmax(330px, 0.95fr)",
      gap: "18px",
      padding: "18px 20px",
      flex: "1"
    })
    .children(
      // Left: Active Git Worktrees Table / Cards
      h.section
        .style({
          display: "flex",
          flexDirection: "column",
          gap: "12px"
        })
        .children(
          SectionEyebrow(
            h,
            `Active Repository Worktrees (${model.worktrees.length})`,
            ToneBadge(h, { label: "APFS Clonefile · CoW", tone: "neutral", mono: true })
          ),

          model.zedBanner
            ? h.div
                .class("oa-sb-enter")
                .style({
                  padding: "9px 12px",
                  borderRadius: "8px",
                  background: DL.okBg,
                  border: `1px solid ${DL.okBorder}`,
                  color: DL.ok,
                  fontFamily: DL.fontMono,
                  fontSize: "11.5px"
                })
                .children(model.zedBanner)
            : null,

          ...model.worktrees.map((wt) => {
            const selected = wt.id === model.selectedWorktreeId
            const isOrphan = wt.status === "orphan"
            return h.div
              .key(wt.id)
              .attrs({ "data-testid": `worktree-card-${wt.id}` })
              .on("click", WorktreesPairingAndAudioMsg.SelectWorktree({ id: wt.id }))
              .style({
                padding: "14px 16px",
                borderRadius: "10px",
                background: selected ? DL.surface1 : DL.surface0,
                border: `1px solid ${
                  isOrphan
                    ? DL.warnBorder
                    : selected
                      ? DL.hairlineStrong
                      : DL.hairline
                }`,
                display: "flex",
                flexDirection: "column",
                gap: "10px",
                cursor: "pointer"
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
                      .style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" })
                      .children(
                        Icon(h, { name: "git-branch", size: 14 }),
                        h.span
                          .style({
                            fontFamily: DL.fontMono,
                            fontSize: "13px",
                            fontWeight: "600",
                            color: DL.inkPrimary
                          })
                          .children(wt.branch),
                        wt.prBadge
                          ? ToneBadge(h, {
                              label: wt.prBadge,
                              tone: "info",
                              icon: "git-pull-request",
                              mono: true
                            })
                          : null,
                        wt.additions > 0 || wt.deletions > 0
                          ? ToneBadge(h, {
                              label: `+${wt.additions} -${wt.deletions}`,
                              tone: isOrphan ? "warn" : "ok",
                              mono: true
                            })
                          : ToneBadge(h, { label: "clean", tone: "neutral", mono: true })
                      ),
                    ToneBadge(h, {
                      label: wt.lastHeartbeat,
                      tone: isOrphan ? "warn" : "ok",
                      mono: true
                    })
                  ),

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
                      .style({
                        display: "flex",
                        gap: "12px",
                        fontFamily: DL.fontMono,
                        fontSize: "11.5px",
                        color: DL.inkMuted
                      })
                      .children(
                        h.span(wt.path),
                        h.span(`ports ${wt.ports}`)
                      ),
                    h.div
                      .style({ display: "flex", gap: "6px" })
                      .children(
                        PillButton(h, {
                          label: "Open in Zed",
                          compact: true,
                          icon: "external-link",
                          testId: `open-zed-${wt.id}`,
                          onClick: WorktreesPairingAndAudioMsg.OpenInZed({
                            branch: wt.branch,
                            path: wt.path
                          })
                        }),
                        isOrphan
                          ? PillButton(h, {
                              label: "Prune orphan",
                              compact: true,
                              tone: "alert",
                              icon: "trash",
                              testId: "prune-orphan-btn",
                              onClick: WorktreesPairingAndAudioMsg.PruneOrphanWorktree({
                                id: wt.id
                              })
                            })
                          : null
                      )
                  )
              )
          })
        ),

      // Right: Environment Setup Script, Secret Vault & Live Container Log Tail
      h.aside
        .style({
          display: "flex",
          flexDirection: "column",
          gap: "14px"
        })
        .children(
          // Setup Script Card
          h.div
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
                "Environment Setup Script",
                PillButton(h, {
                  label: "Re-run Setup",
                  compact: true,
                  primary: true,
                  icon: "terminal",
                  testId: "rerun-setup-btn",
                  onClick: WorktreesPairingAndAudioMsg.RunSetupScript()
                })
              ),
              h.input
                .attrs({
                  type: "text",
                  "aria-label": "Worktree bootstrap setup command"
                })
                .value(model.setupScript)
                .on("input", ({ value }) =>
                  WorktreesPairingAndAudioMsg.UpdateSetupScript({ value })
                )
                .style({
                  background: DL.void,
                  color: DL.inkPrimary,
                  border: `1px solid ${DL.hairline}`,
                  borderRadius: "7px",
                  padding: "7px 10px",
                  fontFamily: DL.fontMono,
                  fontSize: "11.5px",
                  outline: "none"
                })
            ),

          // Secret Vault Card
          h.div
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
                "Secret Vault (Proxy Handles)",
                ToneBadge(h, { label: "Encrypted", tone: "ok", icon: "key" })
              ),
              ...model.secrets.map((sec) =>
                h.div
                  .key(sec.key)
                  .style({
                    padding: "9px 11px",
                    borderRadius: "8px",
                    background: DL.void,
                    border: `1px solid ${DL.hairline}`,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "8px"
                  })
                  .children(
                    h.div
                      .style({ display: "flex", flexDirection: "column", gap: "2px", minWidth: "0" })
                      .children(
                        h.span
                          .style({
                            fontFamily: DL.fontMono,
                            fontSize: "11.5px",
                            fontWeight: "600",
                            color: DL.inkPrimary
                          })
                          .children(sec.key),
                        h.span
                          .style({
                            fontFamily: DL.fontMono,
                            fontSize: "11px",
                            color: sec.revealed ? DL.warn : DL.inkMuted
                          })
                          .children(sec.revealed ? sec.revealedPreview : sec.maskedPreview)
                      ),
                    PillButton(h, {
                      label: sec.revealed ? "Mask" : "Reveal",
                      compact: true,
                      icon: sec.revealed ? "eye-off" : "eye",
                      onClick: WorktreesPairingAndAudioMsg.ToggleSecretReveal({ key: sec.key })
                    })
                  )
              )
            ),

          // Live Container / Setup Log Tail
          h.div
            .attrs({ "data-testid": "worktree-setup-log-tail" })
            .style({
              padding: "14px 16px",
              borderRadius: "10px",
              background: DL.surface0,
              border: `1px solid ${DL.hairline}`,
              display: "flex",
              flexDirection: "column",
              gap: "8px",
              flex: "1"
            })
            .children(
              SectionEyebrow(h, "Live Container & Setup Log Tail"),
              h.pre
                .style({
                  margin: "0",
                  padding: "10px 12px",
                  borderRadius: "8px",
                  background: DL.void,
                  border: `1px solid ${DL.hairline}`,
                  fontFamily: DL.fontMono,
                  fontSize: "11px",
                  lineHeight: "1.6",
                  color: "#d4d4dc",
                  whiteSpace: "pre-wrap",
                  overflowX: "auto"
                })
                .children(model.setupLogs.join("\n"))
            )
        )
    )

const isFinderCell = (r: number, c: number, r0: number, c0: number): "dark" | "light" | null => {
  const dr = r - r0
  const dc = c - c0
  if (dr < 0 || dr > 6 || dc < 0 || dc > 6) return null
  if (dr === 0 || dr === 6 || dc === 0 || dc === 6) return "dark"
  if (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4) return "dark"
  return "light"
}

const qrModuleDark = (r: number, c: number, nonce: number): boolean => {
  const tl = isFinderCell(r, c, 0, 0)
  if (tl !== null) return tl === "dark"
  const tr = isFinderCell(r, c, 0, 14)
  if (tr !== null) return tr === "dark"
  const bl = isFinderCell(r, c, 14, 0)
  if (bl !== null) return bl === "dark"
  // Quiet separators around 7x7 finders
  if ((r === 7 && c <= 7) || (c === 7 && r <= 7)) return false
  if ((r === 7 && c >= 13) || (c === 13 && r <= 7)) return false
  if ((r === 13 && c <= 7) || (c === 7 && r >= 13)) return false
  // Timing strips
  if (r === 6) return c % 2 === 0
  if (c === 6) return r % 2 === 0
  // Deterministic HPV3 payload hash
  const hash = ((r * 37 + c * 19 + nonce * 53) ^ (r * c + nonce * 11)) & 7
  return hash === 0 || hash === 3 || hash === 5
}

const renderDeterministicQrSvg = <M>(h: Html.H<M>, nonce: number) => {
  const grid = 21
  const pad = 2
  const total = grid + pad * 2

  const rects: Array<ReturnType<typeof h.rect.attrs>> = []
  for (let r = 0; r < grid; r++) {
    for (let c = 0; c < grid; c++) {
      if (qrModuleDark(r, c, nonce)) {
        rects.push(
          h.rect.key(`q-${r}-${c}`).attrs({
            x: String(c + pad),
            y: String(r + pad),
            width: "0.92",
            height: "0.92",
            rx: "0.16",
            fill: "#f4f4f6"
          })
        )
      }
    }
  }

  return h.svg
    .attrs({
      viewBox: `0 0 ${total} ${total}`,
      role: "img",
      "aria-label": `HPV3 Secure Enclave E2EE QR Matrix Nonce ${nonce}`,
      "data-testid": "e2ee-qr-svg"
    })
    .style({
      width: "224px",
      height: "224px",
      background: "#050507",
      borderRadius: "12px",
      border: `1px solid ${DL.hairlineStrong}`,
      display: "block"
    })
    .children(...rects)
}

const renderQrPairingScreen = (
  h: Html.H<Msg>,
  model: typeof WorktreesPairingAndAudioModel.Type
) => {
  const sasCode = computeSasFromNonce(model.handshakeNonce)
  const steps: ReadonlyArray<{ readonly id: PairingStep; readonly label: string }> = [
    { id: "scan", label: "1. Scan QR" },
    { id: "verify_sas", label: "2. Verify SAS" },
    { id: "paired", label: "3. Paired" }
  ]

  return h.div
    .attrs({ "data-testid": "qr-pairing-view" })
    .style({
      display: "grid",
      gridTemplateColumns: "minmax(340px, 460px) minmax(0, 1fr)",
      gap: "20px",
      padding: "20px 22px",
      flex: "1"
    })
    .children(
      // Left: QR Matrix + 6-Digit SAS + Step Progression
      h.section
        .style({
          padding: "20px",
          borderRadius: "12px",
          background: DL.surface0,
          border: `1px solid ${DL.hairline}`,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: "16px"
        })
        .children(
          // Stepper Pills
          h.div
            .style({ display: "flex", gap: "6px", flexWrap: "wrap", justifyContent: "center" })
            .children(
              ...steps.map((st) => {
                const active = model.pairingStep === st.id
                const tone: BadgeTone =
                  st.id === "paired" && active ? "ok" : active ? "info" : "neutral"
                return PillButton(h, {
                  label: st.label,
                  compact: true,
                  mono: true,
                  active,
                  tone: active ? tone : undefined,
                  testId: `pairing-step-${st.id}`,
                  onClick: WorktreesPairingAndAudioMsg.SetPairingStep({ step: st.id })
                })
              })
            ),

          // Deterministic Crisp 21x21 SVG QR Matrix
          renderDeterministicQrSvg(h, model.handshakeNonce),

          h.div
            .style({
              fontFamily: DL.fontMono,
              fontSize: "11px",
              color: DL.inkMuted,
              textAlign: "center"
            })
            .children(
              `oa://hpv3/pair?curve=P-256&enclave=required&nonce=${model.handshakeNonce}`
            ),

          // 6-Digit SAS Verification Box
          h.div
            .attrs({ "data-testid": "sas-verification-card" })
            .style({
              width: "100%",
              padding: "14px 16px",
              borderRadius: "10px",
              background: DL.void,
              border: `1px solid ${
                model.pairingStep === "paired" ? DL.okBorder : DL.infoBorder
              }`,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: "6px"
            })
            .children(
              SectionEyebrow(h, "6-Digit Short Authentication String (SAS)"),
              h.div
                .style({
                  fontFamily: DL.fontMono,
                  fontSize: "28px",
                  fontWeight: "700",
                  letterSpacing: "0.12em",
                  color: model.pairingStep === "paired" ? DL.ok : DL.inkPrimary
                })
                .children(sasCode),
              h.div
                .style({ fontSize: "11.5px", color: DL.inkMuted, textAlign: "center" })
                .children(
                  "Verify this exact 6-digit HKDF transcript code matches on your iOS / Android screen."
                )
            ),

          // Handshake Action Controls
          h.div
            .style({ display: "flex", gap: "8px", flexWrap: "wrap", justifyContent: "center" })
            .children(
              model.pairingStep === "scan"
                ? PillButton(h, {
                    label: "Simulate Camera Scan →",
                    primary: true,
                    icon: "camera",
                    onClick: WorktreesPairingAndAudioMsg.SetPairingStep({
                      step: "verify_sas"
                    })
                  })
                : model.pairingStep === "verify_sas"
                  ? PillButton(h, {
                      label: `Confirm SAS (${sasCode}) Match`,
                      primary: true,
                      icon: "check-circle",
                      testId: "confirm-sas-btn",
                      onClick: WorktreesPairingAndAudioMsg.ConfirmSasAndPair()
                    })
                  : ToneBadge(h, {
                      label: "Mutual E2EE Session Established",
                      tone: "ok",
                      icon: "lock"
                    }),
              PillButton(h, {
                label: "Rotate QR Nonce",
                compact: true,
                icon: "refresh",
                onClick: WorktreesPairingAndAudioMsg.RotateQrNonce()
              })
            )
        ),

      // Right: Active Paired iOS / Android Devices List with Revoke
      h.section
        .style({
          display: "flex",
          flexDirection: "column",
          gap: "12px"
        })
        .children(
          SectionEyebrow(
            h,
            `Paired Mobile Devices (${model.pairedDevices.length})`,
            ToneBadge(h, { label: "Zero-Knowledge Relay", tone: "ok", icon: "shield" })
          ),
          ...model.pairedDevices.map((dev) =>
            h.div
              .key(dev.id)
              .attrs({ "data-testid": `paired-device-${dev.id}` })
              .style({
                padding: "14px 16px",
                borderRadius: "10px",
                background: DL.surface0,
                border: `1px solid ${DL.hairline}`,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "12px",
                flexWrap: "wrap"
              })
              .children(
                h.div
                  .style({ display: "flex", flexDirection: "column", gap: "5px" })
                  .children(
                    h.div
                      .style({ display: "flex", alignItems: "center", gap: "8px" })
                      .children(
                        Icon(h, { name: "smartphone", size: 15 }),
                        h.span
                          .style({ fontSize: "13.5px", fontWeight: "600", color: DL.inkPrimary })
                          .children(dev.name),
                        ToneBadge(h, {
                          label: dev.platform,
                          tone: dev.platform === "iOS" ? "info" : "ok",
                          mono: true
                        })
                      ),
                    h.div
                      .style({ fontFamily: DL.fontMono, fontSize: "11.5px", color: DL.inkBody })
                      .children(`${dev.enclaveLabel} · ${dev.fingerprint}`),
                    h.div
                      .style({ fontSize: "11.5px", color: DL.inkMuted })
                      .children(dev.lastSeen)
                  ),
                PillButton(h, {
                  label: "Revoke",
                  compact: true,
                  tone: "alert",
                  icon: "trash",
                  testId: `revoke-device-${dev.id}`,
                  onClick: WorktreesPairingAndAudioMsg.RevokeDevice({ id: dev.id })
                })
              )
          )
        )
    )
}

const renderAudioRecorderScreen = (
  h: Html.H<Msg>,
  model: typeof WorktreesPairingAndAudioModel.Type
) => {
  const barCount = 44
  const svgW = 760
  const svgH = 92

  return h.div
    .attrs({ "data-testid": "audio-recorder-view" })
    .style({
      display: "grid",
      gridTemplateColumns: model.extractedSummaryOpen
        ? "minmax(0, 1.15fr) minmax(320px, 0.85fr)"
        : "minmax(0, 1fr)",
      gap: "18px",
      padding: "18px 20px",
      flex: "1"
    })
    .children(
      // Left: Live Waveform + Mic/VAD Controls + Diarized Transcript
      h.section
        .style({
          display: "flex",
          flexDirection: "column",
          gap: "14px"
        })
        .children(
          // Live Recorder Header + Waveform Card
          h.div
            .style({
              padding: "16px 18px",
              borderRadius: "11px",
              background: DL.surface0,
              border: `1px solid ${model.recording ? DL.alertBorder : DL.hairline}`,
              display: "flex",
              flexDirection: "column",
              gap: "12px"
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
                    .style({ display: "flex", alignItems: "center", gap: "10px" })
                    .children(
                      PillButton(h, {
                        label: model.recording
                          ? `Recording ${formatClock(model.elapsedSeconds)}`
                          : `Paused ${formatClock(model.elapsedSeconds)}`,
                        tone: model.recording ? "alert" : "neutral",
                        icon: model.recording ? "radio" : "mic-off",
                        mono: true,
                        testId: "toggle-audio-recording",
                        onClick: WorktreesPairingAndAudioMsg.ToggleRecording()
                      }),
                      ToneBadge(h, {
                        label: "48 kHz PCM · Whisper-Large-v3-Turbo + Pyannote",
                        tone: "neutral",
                        mono: true
                      })
                    ),
                  PillButton(h, {
                    label: "Extract Action Items & Tasks",
                    primary: true,
                    icon: "sparkles",
                    testId: "extract-action-items-btn",
                    onClick: WorktreesPairingAndAudioMsg.ExtractActionItems()
                  })
                ),

              // Live Multi-Bar SVG Audio Waveform
              h.svg
                .attrs({
                  viewBox: `0 0 ${svgW} ${svgH}`,
                  role: "img",
                  "aria-label": "Live multi-bar audio waveform"
                })
                .style({
                  width: "100%",
                  height: "88px",
                  background: DL.void,
                  borderRadius: "8px",
                  border: `1px solid ${DL.hairline}`
                })
                .children(
                  ...Array.from({ length: barCount }, (_, idx) => {
                    const phase = model.recording ? model.elapsedSeconds * 3 : 7
                    const wave =
                      Math.abs(Math.sin((idx + phase) * 0.45)) * 0.65 +
                      Math.abs(Math.cos((idx * 1.7 - phase) * 0.3)) * 0.35
                    const barH = model.recording
                      ? Math.max(10, Math.round(wave * (svgH - 18)))
                      : Math.max(6, Math.round(wave * 28))
                    const x = 14 + idx * ((svgW - 24) / barCount)
                    const y = (svgH - barH) / 2
                    const activeColor =
                      idx > barCount - 8 && model.recording ? DL.alert : DL.ok
                    return h.rect.key(`wb-${idx}`).attrs({
                      x: x.toFixed(1),
                      y: y.toFixed(1),
                      width: "9",
                      height: String(barH),
                      rx: "3",
                      fill: model.recording ? activeColor : "#52525b",
                      opacity: model.recording ? "0.9" : "0.55"
                    })
                  })
                ),

              // Mic Input & VAD Mode Pills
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
                    .style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" })
                    .children(
                      h.span
                        .style({ fontSize: "11px", color: DL.inkMuted, fontFamily: DL.fontMono })
                        .children("MIC:"),
                      ...["Studio Display Mic", "AirPods Pro", "Loopback Mix"].map((mic) =>
                        PillButton(h, {
                          label: mic,
                          compact: true,
                          active: model.micInput === mic,
                          onClick: WorktreesPairingAndAudioMsg.SetMicInput({ mic })
                        })
                      )
                    ),
                  h.div
                    .style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" })
                    .children(
                      h.span
                        .style({ fontSize: "11px", color: DL.inkMuted, fontFamily: DL.fontMono })
                        .children("VAD:"),
                      ...["Server VAD", "Semantic Turn", "Push-to-Talk"].map((vad) =>
                        PillButton(h, {
                          label: vad,
                          compact: true,
                          mono: true,
                          active: model.vadMode === vad,
                          onClick: WorktreesPairingAndAudioMsg.SetVadMode({ vad })
                        })
                      )
                    )
                )
            ),

          // Speaker-Diarized Timestamped Transcript Segments
          SectionEyebrow(
            h,
            "Speaker-Diarized Transcript (Click any timestamp to highlight)"
          ),
          h.div
            .style({ display: "flex", flexDirection: "column", gap: "8px" })
            .children(
              ...TRANSCRIPT_SEGMENTS.map((seg) => {
                const active = seg.id === model.activeSegmentId
                return h.div
                  .key(seg.id)
                  .attrs({
                    role: "button",
                    tabindex: "0",
                    "aria-pressed": `${active}`,
                    "data-testid": `transcript-segment-${seg.id}`
                  })
                  .on(
                    "click",
                    WorktreesPairingAndAudioMsg.SelectSegment({
                      id: seg.id,
                      seconds: seg.seconds
                    })
                  )
                  .style({
                    padding: "12px 14px",
                    borderRadius: "9px",
                    background: active ? DL.surface1 : DL.surface0,
                    border: `1px solid ${active ? seg.speakerColor : DL.hairline}`,
                    display: "flex",
                    alignItems: "flex-start",
                    gap: "12px",
                    cursor: "pointer"
                  })
                  .children(
                    h.span
                      .style({
                        fontFamily: DL.fontMono,
                        fontSize: "11.5px",
                        fontWeight: "600",
                        padding: "2px 7px",
                        borderRadius: "5px",
                        background: DL.void,
                        border: `1px solid ${DL.hairline}`,
                        color: active ? seg.speakerColor : DL.inkMuted
                      })
                      .children(seg.timestamp),
                    h.div
                      .style({ display: "flex", flexDirection: "column", gap: "3px", flex: "1" })
                      .children(
                        h.span
                          .style({
                            fontSize: "12px",
                            fontWeight: "600",
                            color: seg.speakerColor
                          })
                          .children(seg.speaker),
                        h.span
                          .style({ fontSize: "13px", color: DL.inkPrimary, lineHeight: "1.5" })
                          .children(seg.text)
                      )
                  )
              })
            )
        ),

      // Right: Structured Action Items & Engineering Tasks Summary Card
      model.extractedSummaryOpen
        ? h.aside
            .class("oa-sb-enter")
            .attrs({ "data-testid": "extracted-action-items-card" })
            .style({
              padding: "16px 18px",
              borderRadius: "11px",
              background: DL.surface0,
              border: `1px solid ${DL.violetBorder}`,
              display: "flex",
              flexDirection: "column",
              gap: "12px"
            })
            .children(
              h.div
                .style({
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px"
                })
                .children(
                  ToneBadge(h, {
                    label: "Structured Summary",
                    tone: "violet",
                    icon: "list-checks"
                  }),
                  ToneBadge(h, {
                    label: `${model.actionTasks.filter((t) => t.done).length}/${model.actionTasks.length} done`,
                    tone: "ok",
                    mono: true
                  })
                ),
              h.div
                .style({ fontSize: "14px", fontWeight: "600", color: DL.inkPrimary })
                .children("Extracted Action Items & Tasks"),
              h.div
                .style({ fontSize: "12px", color: DL.inkBody, lineHeight: "1.5" })
                .children(
                  "Decision summary: Proceed with 24-hour EU-Central B200 canary soak once 92% HBM eviction alert and orphan dirty-diff guardrails are checked off."
                ),
              ...model.actionTasks.map((task) =>
                h.button
                  .key(task.id)
                  .attrs({
                    type: "button",
                    "aria-pressed": `${task.done}`,
                    "data-testid": `action-task-${task.id}`
                  })
                  .on(
                    "click",
                    WorktreesPairingAndAudioMsg.ToggleActionTask({ id: task.id })
                  )
                  .style({
                    textAlign: "left",
                    padding: "11px 12px",
                    borderRadius: "9px",
                    background: DL.void,
                    border: `1px solid ${task.done ? DL.okBorder : DL.hairline}`,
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
                          .style({
                            fontFamily: DL.fontMono,
                            fontSize: "11.5px",
                            color: task.done ? DL.ok : DL.inkPrimary,
                            fontWeight: "600"
                          })
                          .children(`${task.done ? "[x]" : "[ ]"} ${task.owner}`),
                        ToneBadge(h, { label: task.refBadge, tone: "neutral", mono: true })
                      ),
                    h.span
                      .style({
                        fontSize: "12.5px",
                        color: task.done ? DL.inkMuted : DL.inkPrimary,
                        textDecoration: task.done ? "line-through" : "none"
                      })
                      .children(task.title)
                  )
              )
            )
        : null
    )
}

export interface WorktreesPairingAndAudioStoryArgs {
  readonly screen: Suite6Screen
  readonly pairingStep: PairingStep
  readonly recording: boolean
  readonly extractedSummaryOpen: boolean
}

export const makeWorktreesPairingAndAudioStoryTarget = (
  fixed?: Partial<WorktreesPairingAndAudioStoryArgs>
): EffectStoryTarget<WorktreesPairingAndAudioStoryArgs> => ({
  kind: "component",
  component: WorktreesPairingAndAudio,
  propsFromArgs: (args) => ({
    screen: fixed?.screen ?? args.screen ?? "worktrees",
    pairingStep: fixed?.pairingStep ?? args.pairingStep ?? "verify_sas",
    recording: fixed?.recording ?? args.recording ?? true,
    extractedSummaryOpen:
      fixed?.extractedSummaryOpen ?? args.extractedSummaryOpen ?? true
  })
})
