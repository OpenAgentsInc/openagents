/**
 * OpenAgents GameBuilder HUD & Interactive Sheets built natively with `effect/ui`
 * (`Html.component` + `BrowserHost.mountEffect` + `UiSchema.TaggedEnum`).
 */

import { UiSchema, type View } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Schema, Scope } from "effect"
import {
  Advanced,
  GlyphTile,
  PanelHeader,
  RingGlyph,
  type IconName,
  type RingGlyphOptions
} from "@openagentsinc/ui"
import {
  DEFAULT_ACCESS_GATE_POLICY,
  DEFAULT_WARNING_LEAD_MINUTES,
  ParentPermissionScopeSchema,
  evaluateWorldSchedule,
  getModPack,
  isAdminRole,
  isValidIanaTimeZone,
  parseTimeToMinute,
  type AccessGateMode,
  type CommunityProvider
} from "@openagentsinc/worlds"
import { renderCommunityGateSection } from "./CommunityGateSection.ts"
import {
  BUILD_HOTBAR,
  type GameBuilderClientSession,
  type HudPanelId
} from "../client-session.ts"
import type { UnifiedControls } from "../controls.ts"
import { renderBackupsSection } from "./BackupsSection.ts"
import { shareInviteViaHost } from "../native-bridge.ts"
import { renderScheduleSection } from "./ScheduleSection.ts"
import {
  ChildParentContactField,
  FamilyPermissionsSection,
  ParentApprovalModal
} from "./FamilySection.ts"
import {
  DEFAULT_CUSTOM_MOD_SCRIPT,
  renderCustomModsSection,
  triggerCustomModScriptApi,
  uploadCustomModPackApi,
  uploadCustomModScriptApi
} from "./CustomModsSection.ts"

const HudModelSchema = Schema.Struct({
  rev: Schema.Number,
  seedInput: Schema.String,
  worldNameInput: Schema.String,
  guestNameInput: Schema.String,
  inviteCodeInput: Schema.String,
  classCodeInput: Schema.String,
  claimLabelInput: Schema.String,
  gateTargetInput: Schema.String,
  gateTierInput: Schema.String,
  gateHandlesInput: Schema.String,
  twitchInput: Schema.String,
  chatSenderInput: Schema.String,
  chatInput: Schema.String,
  parentContactInput: Schema.String,
  parentScope: ParentPermissionScopeSchema,
  childChecked: Schema.Boolean,
  showTouchControls: Schema.Boolean,
  advancedOpen: Schema.Boolean,
  scheduleDays: Schema.Array(Schema.Number),
  scheduleStartInput: Schema.String,
  scheduleEndInput: Schema.String,
  scheduleTzInput: Schema.String,
  scheduleLeadInput: Schema.String,
  customPackNameInput: Schema.String,
  customPackGravityInput: Schema.String,
  customScriptNameInput: Schema.String,
  customScriptSourceInput: Schema.String
})

const HudMsg = UiSchema.TaggedEnum({
  Sync: {},
  SetSeedInput: { value: Schema.String },
  SetWorldNameInput: { value: Schema.String },
  SetGuestNameInput: { value: Schema.String },
  SetInviteCodeInput: { value: Schema.String },
  SetClassCodeInput: { value: Schema.String },
  SetClaimLabelInput: { value: Schema.String },
  SetGateTargetInput: { value: Schema.String },
  SetGateTierInput: { value: Schema.String },
  SetGateHandlesInput: { value: Schema.String },
  SetGateMode: { mode: Schema.String },
  SetGateProvider: { provider: Schema.String },
  SaveGatePolicy: {},
  RotateClassCode: {},
  EndClassSession: {},
  SetTwitchInput: { value: Schema.String },
  SetChatSenderInput: { value: Schema.String },
  SetChatInput: { value: Schema.String },
  SetParentContactInput: { value: Schema.String },
  SetParentScope: { scope: ParentPermissionScopeSchema },
  ToggleChildChecked: {},
  ToggleTouchControls: {},
  SetAdvanced: { open: Schema.Boolean },
  OpenPanel: { panel: Schema.String },
  CreateOffline: {},
  CloneStarter: { templateId: Schema.String },
  OpenLocalWorld: { worldId: Schema.String },
  DownloadZip: {},
  TriggerImportZip: {},
  ShareToCloud: {},
  HostOnLan: {},
  RefreshLan: {},
  JoinLanWorld: {
    worldId: Schema.String,
    wsUrl: Schema.String,
    lanUrl: Schema.String,
    worldName: Schema.String
  },
  PromoteLanToCloud: {},
  JoinInviteCode: {},
  SubmitGuestJoin: {},
  ParentDecision: { decision: Schema.Literals(["approved", "denied"]) },
  RevokeParentGrant: { grantId: Schema.String },
  RefreshFamily: {},
  CopyText: { text: Schema.String, label: Schema.String },
  SelectSlot: { slot: Schema.Number },
  PlacePiece: {},
  BreakPiece: {},
  OpenChest: {},
  InspectTarget: { targetId: Schema.String },
  ChestPut: { pieceId: Schema.String, itemId: Schema.String, itemName: Schema.String },
  ChestTake: { pieceId: Schema.String, itemId: Schema.String },
  ChestToggleLock: { pieceId: Schema.String, locked: Schema.Boolean },
  PromoteCoOwner: { actorId: Schema.String },
  BanAndUndo: { actorId: Schema.String },
  CreateClaim: {},
  ToggleWorldLock: {},
  ToggleScheduleDay: { day: Schema.Number },
  SetScheduleStart: { value: Schema.String },
  SetScheduleEnd: { value: Schema.String },
  SetScheduleTz: { value: Schema.String },
  SetScheduleLead: { value: Schema.String },
  SaveSchedule: {},
  ClearScheduleMode: {},
  ToggleModPack: {},
  SelectModPack: { modPackId: Schema.String },
  SetCustomPackName: { value: Schema.String },
  SetCustomPackGravity: { value: Schema.String },
  SetCustomScriptName: { value: Schema.String },
  SetCustomScriptSource: { value: Schema.String },
  TriggerPickGlb: {},
  UploadCustomPack: {},
  UploadCustomScript: {},
  RunCustomScript: { modId: Schema.String },
  ToggleTriggersPaused: {},
  ConnectTwitch: {},
  SendStreamChat: {},
  QuickTrigger: { cmd: Schema.String },
  ToggleMusic: {},
  ToggleStreamerSafe: {},
  TestUnverifiedAudio: {},
  SimulateDrop: {},
  SaveBackup: {},
  RestoreBackup: { backupId: Schema.String },
  CloneBackup: { backupId: Schema.String },
  DismissKicked: {},
  JumpPulse: {}
})

const pieceName = (kind: string): string => {
  const words = kind.replace(/_/g, " ")
  return words.charAt(0).toUpperCase() + words.slice(1)
}

type HudChild = View.Input<typeof HudMsg.Type, never>
// GlyphTile types its glyph slot with `any` services. A tile with an icon needs none.
type HudElement = Html.Element<typeof HudMsg.Type, never>

export const mountGameBuilderHud = (
  container: HTMLElement,
  session: GameBuilderClientSession,
  controls: UnifiedControls,
  onTriggerZipPicker: () => void,
  scope: Scope.Scope,
  onTriggerGlbPicker?: () => void
) => {
  const isCompactDefault =
    typeof window !== "undefined" &&
    (window.innerWidth <= 820 || "ontouchstart" in window)

  const HudComponent = Html.component({
    name: "GameBuilderHud",
    model: HudModelSchema,
    message: HudMsg
  }).make({
    init: () => ({
      rev: 0,
      seedInput: session.state?.contentPack.defaultSeed || "MARS-42",
      worldNameInput: session.state?.contentPack.defaultWorldName || "My Frontier Outpost",
      guestNameInput: session.state?.identity.displayName || "Explorer",
      inviteCodeInput: "",
      classCodeInput: "",
      claimLabelInput: "Safe Build Zone",
      gateTargetInput: "",
      gateTierInput: "",
      gateHandlesInput: "",
      twitchInput: "",
      chatSenderInput: "MarsViewer99",
      chatInput: "!drop supply crate!",
      parentContactInput: "",
      parentScope: "one_time_world" as const,
      childChecked: false,
      showTouchControls: isCompactDefault,
      advancedOpen: false,
      scheduleDays: [1, 2, 3, 4, 5],
      scheduleStartInput: "15:00",
      scheduleEndInput: "18:00",
      scheduleTzInput:
        typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" : "UTC",
      scheduleLeadInput: String(DEFAULT_WARNING_LEAD_MINUTES),
      customPackNameInput: "Lunar Drift",
      customPackGravityInput: "-8",
      customScriptNameInput: "Beacon Drop",
      customScriptSourceInput: DEFAULT_CUSTOM_MOD_SCRIPT
    }),
    update: ($, msg) =>
      HudMsg.match(msg, {
        Sync: () => $.set({ ...$.model, rev: $.model.rev + 1 }),
        SetSeedInput: ({ value }) => $.set({ ...$.model, seedInput: value }),
        SetWorldNameInput: ({ value }) => $.set({ ...$.model, worldNameInput: value }),
        SetGuestNameInput: ({ value }) => $.set({ ...$.model, guestNameInput: value }),
        SetInviteCodeInput: ({ value }) => $.set({ ...$.model, inviteCodeInput: value }),
        SetClassCodeInput: ({ value }) => $.set({ ...$.model, classCodeInput: value }),
        SetClaimLabelInput: ({ value }) => $.set({ ...$.model, claimLabelInput: value }),
        SetGateTargetInput: ({ value }) => $.set({ ...$.model, gateTargetInput: value }),
        SetGateTierInput: ({ value }) => $.set({ ...$.model, gateTierInput: value }),
        SetGateHandlesInput: ({ value }) => $.set({ ...$.model, gateHandlesInput: value }),
        SetGateMode: ({ mode }) => {
          const cur = session.state.world.manifest.accessGate ?? DEFAULT_ACCESS_GATE_POLICY
          const nextMode = mode as AccessGateMode
          session.setAccessGate({
            ...cur,
            mode: nextMode,
            provider:
              nextMode === "classroom_roster"
                ? (cur.provider ?? "google_classroom")
                : nextMode === "community_role"
                  ? (cur.provider ?? "twitch")
                  : cur.provider
          })
          return $.model
        },
        SetGateProvider: ({ provider }) => {
          const cur = session.state.world.manifest.accessGate ?? DEFAULT_ACCESS_GATE_POLICY
          session.setAccessGate({ ...cur, provider: provider as CommunityProvider })
          return $.model
        },
        SaveGatePolicy: () => {
          const cur = session.state.world.manifest.accessGate ?? DEFAULT_ACCESS_GATE_POLICY
          const handles = $.model.gateHandlesInput
            .split(/[\s,]+/)
            .map((s) => s.trim())
            .filter(Boolean)
          session.setAccessGate({
            ...cur,
            ...( $.model.gateTargetInput.trim() ? { channelOrCourseId: $.model.gateTargetInput.trim() } : {}),
            ...( $.model.gateTierInput.trim() ? { requiredTier: $.model.gateTierInput.trim() } : {}),
            allowedHandles: handles.length > 0 ? handles : [...cur.allowedHandles]
          })
          return $.model
        },
        RotateClassCode: () => {
          void session.rotateClassJoinCode()
          return $.model
        },
        EndClassSession: () => {
          void session.endClassroomSession()
          return $.model
        },
        SetTwitchInput: ({ value }) => $.set({ ...$.model, twitchInput: value }),
        SetChatSenderInput: ({ value }) => $.set({ ...$.model, chatSenderInput: value }),
        SetChatInput: ({ value }) => $.set({ ...$.model, chatInput: value }),
        SetParentContactInput: ({ value }) => $.set({ ...$.model, parentContactInput: value }),
        SetParentScope: ({ scope }) => $.set({ ...$.model, parentScope: scope }),
        ToggleChildChecked: () => $.set({ ...$.model, childChecked: !$.model.childChecked }),
        ToggleTouchControls: () => $.set({ ...$.model, showTouchControls: !$.model.showTouchControls }),
        SetAdvanced: ({ open }) => $.set({ ...$.model, advancedOpen: open }),
        OpenPanel: ({ panel }) => {
          session.setPanel(panel as HudPanelId)
          return $.set({ ...$.model, advancedOpen: false })
        },
        CreateOffline: () => {
          void session.createOfflineWorld($.model.worldNameInput, $.model.seedInput)
          return $.model
        },
        CloneStarter: ({ templateId }) => {
          const tpl = session.state.contentPack.starterTemplates.find((t) => t.id === templateId)
          void session.createOfflineWorld(
            tpl?.name ?? "Starter World",
            tpl?.seed ?? session.state.contentPack.defaultSeed,
            templateId
          )
          return $.model
        },
        OpenLocalWorld: ({ worldId }) => {
          void session.openLocalWorld(worldId)
          return $.model
        },
        DownloadZip: () => {
          session.downloadCurrentWorldZip()
          return $.model
        },
        TriggerImportZip: () => {
          onTriggerZipPicker()
          return $.model
        },
        ShareToCloud: () => {
          void session.shareWorldToCloud()
          return $.model
        },
        HostOnLan: () => {
          void session.hostWorldOnLan()
          return $.model
        },
        RefreshLan: () => {
          void session.refreshLanWorlds()
          return $.model
        },
        JoinLanWorld: ({ worldId, wsUrl, lanUrl, worldName }) => {
          void session.joinLanWorld({ worldId, wsUrl, lanUrl, worldName })
          return $.model
        },
        PromoteLanToCloud: () => {
          void session.promoteLanToCloud()
          return $.model
        },
        JoinInviteCode: () => {
          const raw = $.model.inviteCodeInput.trim()
          if (raw) void session.joinLanOrInvite(raw)
          return $.model
        },
        SubmitGuestJoin: () => {
          void session.submitGuestJoin(
            $.model.guestNameInput,
            $.model.childChecked,
            $.model.parentContactInput,
            $.model.classCodeInput
          )
          return $.model
        },
        ParentDecision: ({ decision }) => {
          void session.submitParentDecision(decision, $.model.parentScope)
          return $.model
        },
        RevokeParentGrant: ({ grantId }) => {
          void session.revokeParentGrant(grantId)
          return $.model
        },
        RefreshFamily: () => {
          void session.refreshFamilyPermissions()
          return $.model
        },
        CopyText: ({ text, label }) => {
          if (label === "link" && text) {
            void shareInviteViaHost({
              title: session.state.world.manifest.name,
              text: `Join ${session.state.world.manifest.name}`,
              url: text
            }).then((res) => {
              if (res.method === "native" || res.method === "web-share") {
                if (!res.cancelled) session.notify("Shared link")
              } else if (res.ok) {
                session.notify(`Copied ${label}`)
              }
            })
            return $.model
          }
          if (navigator.clipboard) {
            void navigator.clipboard.writeText(text).catch(() => undefined)
          }
          session.notify(`Copied ${label}`)
          return $.model
        },
        SelectSlot: ({ slot }) => {
          controls.setSelectedSlot(slot)
          session.selectSlot(slot)
          return $.model
        },
        PlacePiece: () => {
          session.placeSelectedPiece(controls.state.yaw)
          return $.model
        },
        BreakPiece: () => {
          session.breakTargetedPiece()
          return $.model
        },
        OpenChest: () => {
          session.openNearestChest()
          return $.model
        },
        InspectTarget: ({ targetId }) => {
          void session.inspectTarget(targetId || null)
          return $.model
        },
        ChestPut: ({ pieceId, itemId, itemName }) => {
          session.chestPut(pieceId, itemId, itemName, 1)
          return $.model
        },
        ChestTake: ({ pieceId, itemId }) => {
          session.chestTake(pieceId, itemId, 1)
          return $.model
        },
        ChestToggleLock: ({ pieceId, locked }) => {
          session.chestToggleLock(pieceId, locked)
          return $.model
        },
        PromoteCoOwner: ({ actorId }) => {
          session.setMemberRole(actorId, "co_owner")
          return $.model
        },
        BanAndUndo: ({ actorId }) => {
          session.banAndUndoActor(actorId, 10)
          return $.model
        },
        CreateClaim: () => {
          session.createProtectedClaimAroundMe($.model.claimLabelInput)
          return $.model
        },
        ToggleWorldLock: () => {
          session.toggleWorldLock()
          return $.model
        },
        ToggleScheduleDay: ({ day }) => {
          const exists = $.model.scheduleDays.includes(day)
          const next = exists
            ? $.model.scheduleDays.filter((d) => d !== day)
            : [...$.model.scheduleDays, day].sort((a, b) => a - b)
          return $.set({ ...$.model, scheduleDays: next })
        },
        SetScheduleStart: ({ value }) => $.set({ ...$.model, scheduleStartInput: value }),
        SetScheduleEnd: ({ value }) => $.set({ ...$.model, scheduleEndInput: value }),
        SetScheduleTz: ({ value }) => $.set({ ...$.model, scheduleTzInput: value }),
        SetScheduleLead: ({ value }) => $.set({ ...$.model, scheduleLeadInput: value }),
        SaveSchedule: () => {
          const startMin = parseTimeToMinute($.model.scheduleStartInput)
          const endMin = parseTimeToMinute($.model.scheduleEndInput)
          const tz = $.model.scheduleTzInput.trim() || "UTC"
          const lead = Number($.model.scheduleLeadInput)
          if (
            startMin === null ||
            endMin === null ||
            startMin >= endMin ||
            $.model.scheduleDays.length === 0 ||
            !isValidIanaTimeZone(tz) ||
            !Number.isFinite(lead) ||
            lead < 0 ||
            lead > 120
          ) {
            session.notify("Check open hours", "warn")
            return $.model
          }
          session.setWorldSchedule(
            {
              timezone: tz,
              windows: $.model.scheduleDays.map((dayOfWeek) => ({
                dayOfWeek,
                startMinute: startMin,
                endMinute: endMin
              })),
              warningLeadMinutes: Math.round(lead)
            },
            true
          )
          return $.model
        },
        ClearScheduleMode: () => {
          session.setAccessState("open")
          return $.model
        },
        ToggleModPack: () => {
          session.toggleModPack()
          return $.model
        },
        SelectModPack: ({ modPackId }) => {
          session.selectModPack(modPackId)
          return $.model
        },
        SetCustomPackName: ({ value }) => $.set({ ...$.model, customPackNameInput: value }),
        SetCustomPackGravity: ({ value }) => $.set({ ...$.model, customPackGravityInput: value }),
        SetCustomScriptName: ({ value }) => $.set({ ...$.model, customScriptNameInput: value }),
        SetCustomScriptSource: ({ value }) => $.set({ ...$.model, customScriptSourceInput: value }),
        TriggerPickGlb: () => {
          onTriggerGlbPicker?.()
          return $.model
        },
        UploadCustomPack: () => {
          const s = session.state
          void uploadCustomModPackApi(
            s.world.manifest.worldId,
            s.identity.actorId,
            $.model.customPackNameInput,
            Number($.model.customPackGravityInput)
          ).then((res) => {
            if (res.ok && res.snapshot) session.applyCustomContentSnapshot(res.snapshot, res.notice)
            else if (res.error) session.notify(res.error, "warn")
          })
          return $.model
        },
        UploadCustomScript: () => {
          const s = session.state
          void uploadCustomModScriptApi(
            s.world.manifest.worldId,
            s.identity.actorId,
            $.model.customScriptNameInput,
            $.model.customScriptSourceInput
          ).then((res) => {
            if (res.ok && res.snapshot) session.applyCustomContentSnapshot(res.snapshot, res.notice)
            else if (res.error) session.notify(res.error, "warn")
          })
          return $.model
        },
        RunCustomScript: ({ modId }) => {
          const s = session.state
          void triggerCustomModScriptApi(
            s.world.manifest.worldId,
            modId,
            s.streamerSafeMode,
            s.identity.actorId,
            s.identity.displayName
          ).then((res) => {
            if (res.ok && res.snapshot) session.applyCustomContentSnapshot(res.snapshot, res.notice)
            else if (res.error) session.notify(res.error, "warn")
          })
          return $.model
        },
        ToggleTriggersPaused: () => {
          session.toggleTriggersPaused()
          return $.model
        },
        ConnectTwitch: () => {
          void session.connectTwitch($.model.twitchInput)
          return $.model
        },
        SendStreamChat: () => {
          void session.sendDemoStreamChat($.model.chatSenderInput, $.model.chatInput)
          return $.set({ ...$.model, chatInput: "" })
        },
        QuickTrigger: ({ cmd }) => {
          void session.sendDemoStreamChat($.model.chatSenderInput, cmd)
          return $.model
        },
        ToggleMusic: () => {
          session.toggleMusic()
          return $.model
        },
        ToggleStreamerSafe: () => {
          session.toggleStreamerSafeMode()
          return $.model
        },
        TestUnverifiedAudio: () => {
          session.testUnverifiedModAudio()
          return $.model
        },
        SimulateDrop: () => {
          session.simulateDropAndRejoin()
          return $.model
        },
        SaveBackup: () => {
          void session.createManualBackup()
          return $.model
        },
        RestoreBackup: ({ backupId }) => {
          void session.restoreBackup(backupId, false)
          return $.model
        },
        CloneBackup: ({ backupId }) => {
          void session.restoreBackup(backupId, true)
          return $.model
        },
        DismissKicked: () => {
          session.dismissKicked()
          return $.model
        },
        JumpPulse: () => {
          controls.setTouchJump(true)
          setTimeout(() => controls.setTouchJump(false), 180)
          return $.model
        }
      }),
    view: (h, model) => {
      const s = session.state
      if (!s) {
        return h.div.class("gb-boot").children(RingGlyph(h, { state: "working", size: 14, label: "Loading" }))
      }

      const pack = s.contentPack
      const m = s.world.manifest
      const mod = getModPack(m.modPackId, pack, m.customModPacks)
      const me = s.world.players[s.identity.actorId]
      const myRole = me?.role ?? (m.ownerActorId === s.identity.actorId ? "owner" : "builder")
      const amAdmin = isAdminRole(myRole)
      const onlinePlayers = Object.values(s.world.players).filter((p) => p.connected || p.inReconnectHold)
      const targetedPiece = s.targetedPieceId ? s.world.pieces[s.targetedPieceId] : undefined
      const locked = m.accessState === "locked"
      const schedEval = m.accessState === "scheduled" && m.schedule ? evaluateWorldSchedule(m.schedule, Date.now()) : null

      // The HUD's one ring: how the world is connected.
      const modeRing: RingGlyphOptions =
        s.mode === "online"
          ? { state: "semantic", tone: "ok", label: "Online" }
          : s.mode === "reconnecting"
            ? { state: "working", label: "Reconnecting" }
            : s.mode === "outage_offline"
              ? { state: "semantic", tone: "warn", label: "Server unreachable" }
              : { state: "idle", label: "Offline" }
      const modeWord = locked
        ? "Locked"
        : m.accessState === "scheduled" && schedEval && !schedEval.isOpen
          ? "Closed"
          : m.accessState === "scheduled" && schedEval?.inClosingWarning
            ? `Closes ${schedEval.minutesUntilClose}m`
            : s.mode === "online"
              ? `${onlinePlayers.length} online`
              : s.mode === "reconnecting"
                ? "Reconnecting"
                : "Offline"

      const button = (
        label: string,
        msg: typeof HudMsg.Type,
        options?: { readonly primary?: boolean; readonly hint?: string | undefined; readonly pressed?: boolean }
      ) =>
        h.button
          .class("gb-btn")
          .attrs({
            type: "button",
            "data-variant": options?.primary ? "primary" : undefined,
            "aria-pressed": options?.pressed === undefined ? undefined : options.pressed ? "true" : "false",
            title: options?.hint
          })
          .on("click", msg)
          .children(label)

      const tile = (
        icon: IconName,
        label: string,
        msg: typeof HudMsg.Type,
        options?: { readonly active?: boolean; readonly toggle?: boolean; readonly hint?: string | undefined }
      ) =>
        GlyphTile(h, {
          icon,
          label,
          onPress: msg,
          active: options?.active,
          className: options?.toggle ? "gb-tile-toggle" : undefined
        }).attr("title", options?.hint ?? label) as unknown as HudElement

      const empty = (words: string, add?: { readonly label: string; readonly msg: typeof HudMsg.Type }) =>
        h.div.class("gb-empty").children(
          RingGlyph(h, { decorative: true }),
          h.span(words),
          add ? tile("plus", add.label, add.msg) : null
        )

      const section = (title: string, ...children: ReadonlyArray<HudChild>) =>
        h.section.class("gb-section").children(h.h3.class("gb-section-title").children(title), ...children)

      const drawer = (title: string, ...children: ReadonlyArray<HudChild>) =>
        h.aside
          .class("oa-inspector-card gb-drawer gb-auto")
          .attr("aria-label", title)
          .children(
            PanelHeader(h, { title, level: 2, onClose: HudMsg.OpenPanel({ panel: "none" }) }),
            ...children
          )

      const advanced = (...children: ReadonlyArray<HudChild>) =>
        Advanced(h, {
          open: model.advancedOpen,
          onOpenChange: (open) => HudMsg.SetAdvanced({ open }),
          children: h.div.class("gb-fields").children(...children)
        })

      if (s.parentReviewRequest) {
        return ParentApprovalModal(h, {
          request: s.parentReviewRequest,
          selectedScope: model.parentScope,
          doneMessage: s.parentReviewDone,
          activeGrant: s.parentReviewGrant,
          onSelectScope: (scope) => HudMsg.SetParentScope({ scope }),
          onDecision: (decision) => HudMsg.ParentDecision({ decision }),
          onRevoke: (grantId) => HudMsg.RevokeParentGrant({ grantId })
        })
      }

      if (s.pendingInvite) {
        const inv = s.pendingInvite
        const wait = s.waitingParentRequest
        return h.div.class("gb-modal-backdrop gb-auto").children(
          h.div.class("gb-modal").attrs({ role: "dialog", "aria-modal": "true" }).children(
            h.h2.class("gb-modal-title").children(
              wait ? RingGlyph(h, { state: "semantic", tone: "warn", label: "Waiting" }) : null,
              `Join ${inv.name}`
            ),
            h.span.class("gb-muted").children(inv.ownerName),
            wait
              ? h.div.class("gb-fields").children(
                  h.p.class("gb-text").children("Ask a parent to open this link."),
                  h.input
                    .class("gb-input")
                    .attrs({ readonly: "true", "aria-label": "Parent link" })
                    .value(wait.parentApprovalUrl),
                  tile("copy", "Copy link", HudMsg.CopyText({ text: wait.parentApprovalUrl, label: "link" })),
                  h.a
                    .class("gb-btn")
                    .attrs({ href: wait.parentApprovalUrl, target: "_blank", rel: "noopener" })
                    .children("Open link")
                )
              : h.div.class("gb-fields").children(
                  h.input
                    .class("gb-input")
                    .attrs({ placeholder: "Your name", "aria-label": "Your name" })
                    .value(model.guestNameInput)
                    .on("input", ({ value }) => HudMsg.SetGuestNameInput({ value })),
                  h.input
                    .class("gb-input")
                    .attrs({ placeholder: "Class code", "aria-label": "Class code" })
                    .value(model.classCodeInput)
                    .on("input", ({ value }) => HudMsg.SetClassCodeInput({ value })),
                  h.button
                    .class("gb-btn")
                    .attrs({
                      type: "button",
                      role: "switch",
                      "aria-checked": model.childChecked ? "true" : "false",
                      title: "A parent approves first"
                    })
                    .on("click", HudMsg.ToggleChildChecked())
                    .children(
                      RingGlyph(h, { decorative: true, state: model.childChecked ? "active" : "idle" }),
                      "Child account"
                    ),
                  model.childChecked
                    ? ChildParentContactField(h, {
                        value: model.parentContactInput,
                        onInput: (value) => HudMsg.SetParentContactInput({ value })
                      })
                    : null,
                  button("Join", HudMsg.SubmitGuestJoin(), { primary: true })
                )
          )
        )
      }

      let drawerView = null

      if (s.openPanel === "worlds") {
        drawerView = drawer(
          "Worlds",
          h.div.class("gb-fields").children(
            h.input
              .class("gb-input")
              .attrs({ placeholder: "World name", "aria-label": "World name" })
              .value(model.worldNameInput)
              .on("input", ({ value }) => HudMsg.SetWorldNameInput({ value })),
            button("New world", HudMsg.CreateOffline())
          ),
          advanced(
            h.input
              .class("gb-input")
              .attrs({ placeholder: pack.defaultSeed, "aria-label": "Seed", title: "The same seed makes the same terrain" })
              .value(model.seedInput)
              .on("input", ({ value }) => HudMsg.SetSeedInput({ value })),
            tile("download", "Download world", HudMsg.DownloadZip()),
            tile("upload", "Import world", HudMsg.TriggerImportZip())
          ),
          section(
            "Starters",
            h.div.class("gb-list").children(
              pack.starterTemplates.map((tpl) =>
                h.div.key(tpl.id).class("gb-row").attr("title", tpl.description).children(
                  h.span.class("gb-row-label").children(tpl.name),
                  tile("plus", `Use ${tpl.name}`, HudMsg.CloneStarter({ templateId: tpl.id }))
                )
              )
            )
          ),
          section(
            "Join",
            h.div.class("gb-fields").children(
              h.input
                .class("gb-input")
                .attrs({ placeholder: "Invite or LAN IP", "aria-label": "Invite or LAN IP" })
                .value(model.inviteCodeInput)
                .on("input", ({ value }) => HudMsg.SetInviteCodeInput({ value })),
              button("Join", HudMsg.JoinInviteCode())
            )
          ),
          section(
            "LAN",
            h.div.class("gb-fields").children(
              tile("refresh", "Refresh", HudMsg.RefreshLan())
            ),
            s.lanWorlds.length === 0
              ? empty("No LAN worlds")
              : h.div.class("gb-list").children(
                  s.lanWorlds.slice(0, 6).map((w) =>
                    h.div.key(w.worldId).class("gb-row").children(
                      h.span.class("gb-row-label").children(w.worldName),
                      h.span.class("gb-muted").children(String(w.playerCount)),
                      button(
                        "Join",
                        HudMsg.JoinLanWorld({
                          worldId: w.worldId,
                          wsUrl: w.wsUrl,
                          lanUrl: w.lanUrl,
                          worldName: w.worldName
                        })
                      )
                    )
                  )
                )
          ),
          section(
            "Saved",
            s.localWorlds.length === 0
              ? empty("No worlds", { label: "New world", msg: HudMsg.CreateOffline() })
              : h.div.class("gb-list").children(
                  s.localWorlds.slice(0, 6).map((w) =>
                    h.div.key(w.worldId).class("gb-row").children(
                      h.span.class("gb-row-label").children(w.snapshot.manifest.name),
                      button("Open", HudMsg.OpenLocalWorld({ worldId: w.worldId }))
                    )
                  )
                )
          )
        )
      } else if (s.openPanel === "share") {
        const qrDataUri = s.inviteQrSvg
          ? `data:image/svg+xml;utf8,${encodeURIComponent(s.inviteQrSvg)}`
          : null

        drawerView = drawer(
          "Share",
          s.mode !== "online"
            ? h.div.class("gb-fields").children(
                button("Share world", HudMsg.ShareToCloud(), { hint: "Friends join with one link" }),
                button("Host LAN", HudMsg.HostOnLan())
              )
            : h.div.class("gb-fields").children(
                qrDataUri
                  ? h.div.class("gb-qr").children(
                      h.img.attrs({ src: qrDataUri, width: "168", height: "168", alt: "Invite QR code" })
                    )
                  : null,
                h.input
                  .class("gb-input")
                  .attrs({ readonly: "true", "aria-label": "Invite link" })
                  .value(s.inviteUrl ?? ""),
                tile("copy", "Copy link", HudMsg.CopyText({ text: s.inviteUrl ?? "", label: "link" }))
              ),
          s.mode === "online"
            ? advanced(
                s.isLanSession ? button("Move to cloud", HudMsg.PromoteLanToCloud()) : null,
                tile("download", "Download world", HudMsg.DownloadZip()),
                button("Test reconnect", HudMsg.SimulateDrop())
              )
            : null,
          section(
            "Members",
            h.div.class("gb-list").children(
              Object.values(s.world.members).map((mem) => {
                const live = s.world.players[mem.actorId]
                const isOwner = mem.actorId === m.ownerActorId
                const ring: RingGlyphOptions = live?.connected
                  ? { state: "semantic", tone: "ok", label: "Online" }
                  : live?.inReconnectHold
                    ? { state: "working", label: "Reconnecting" }
                    : { state: "idle", label: "Offline" }
                return h.div.key(mem.actorId).class("gb-row").children(
                  RingGlyph(h, ring),
                  h.span.class("gb-row-label").children(mem.displayName),
                  h.span.class("gb-muted").children(mem.role.replace(/_/g, " ")),
                  amAdmin && !isOwner && mem.role !== "co_owner"
                    ? tile("user-plus", "Make co-owner", HudMsg.PromoteCoOwner({ actorId: mem.actorId }))
                    : null,
                  amAdmin && !isOwner
                    ? tile("trash", "Ban and undo", HudMsg.BanAndUndo({ actorId: mem.actorId }), {
                        hint: "Ban, and undo their last 10 minutes"
                      })
                    : null
                )
              })
            )
          ),
          amAdmin
            ? renderCommunityGateSection(h, {
                policy: m.accessGate ?? DEFAULT_ACCESS_GATE_POLICY,
                targetInput: model.gateTargetInput || m.accessGate?.channelOrCourseId || "",
                tierInput: model.gateTierInput || m.accessGate?.requiredTier || "",
                handlesInput: model.gateHandlesInput || (m.accessGate?.allowedHandles.join(", ") ?? ""),
                onSelectMode: (mode) => HudMsg.SetGateMode({ mode }),
                onSelectProvider: (provider) => HudMsg.SetGateProvider({ provider }),
                onTargetInput: (value) => HudMsg.SetGateTargetInput({ value }),
                onTierInput: (value) => HudMsg.SetGateTierInput({ value }),
                onHandlesInput: (value) => HudMsg.SetGateHandlesInput({ value }),
                onSaveGate: () => HudMsg.SaveGatePolicy(),
                onRotateClassCode: () => HudMsg.RotateClassCode(),
                onEndClass: () => HudMsg.EndClassSession(),
                onCopyClassCode: (code) => HudMsg.CopyText({ text: code, label: "code" })
              })
            : null,
          amAdmin
            ? section(
                "Protect",
                h.div.class("gb-fields").children(
                  h.input
                    .class("gb-input")
                    .attrs({ placeholder: "Zone name", "aria-label": "Zone name" })
                    .value(model.claimLabelInput)
                    .on("input", ({ value }) => HudMsg.SetClaimLabelInput({ value })),
                  button("Protect zone", HudMsg.CreateClaim(), { hint: "Protects the area around you" }),
                  button(locked ? "Unlock world" : "Lock world", HudMsg.ToggleWorldLock(), {
                    hint: locked ? "Lets guests in again" : "Removes everyone but owners"
                  })
                )
              )
            : null,
          renderScheduleSection(h, {
            accessState: m.accessState,
            schedule: m.schedule,
            amAdmin,
            days: model.scheduleDays,
            startTime: model.scheduleStartInput,
            endTime: model.scheduleEndInput,
            timezone: model.scheduleTzInput,
            leadMinutes: model.scheduleLeadInput,
            onToggleDay: (day) => HudMsg.ToggleScheduleDay({ day }),
            onStartTime: (value) => HudMsg.SetScheduleStart({ value }),
            onEndTime: (value) => HudMsg.SetScheduleEnd({ value }),
            onTimezone: (value) => HudMsg.SetScheduleTz({ value }),
            onLeadMinutes: (value) => HudMsg.SetScheduleLead({ value }),
            onSave: HudMsg.SaveSchedule(),
            onAlwaysOpen: HudMsg.ClearScheduleMode()
          }),
          FamilyPermissionsSection(h, {
            grants: s.familyGrants,
            auditEvents: s.familyAudit,
            onRefresh: () => HudMsg.RefreshFamily(),
            onRevoke: (grantId) => HudMsg.RevokeParentGrant({ grantId })
          })
        )
      } else if (s.openPanel === "inspect") {
        drawerView = drawer(
          "History",
          h.div.class("gb-fields").children(
            button("Whole world", HudMsg.InspectTarget({ targetId: "" })),
            s.targetedPieceId
              ? button("This piece", HudMsg.InspectTarget({ targetId: s.targetedPieceId }))
              : null
          ),
          s.inspectEntries.length === 0
            ? empty("No history")
            : h.div.class("gb-list").children(
                s.inspectEntries.slice(0, 25).map((entry) =>
                  h.div.key(String(entry.seq)).class("gb-row").children(
                    RingGlyph(
                      h,
                      entry.undone
                        ? { state: "semantic", tone: "warn", label: "Undone" }
                        : { state: "idle", settled: true, label: "Done" }
                    ),
                    h.span.class("gb-row-label").attr("data-wrap", "true").children(entry.summary),
                    amAdmin &&
                      entry.actorId !== m.ownerActorId &&
                      !entry.actorId.startsWith("stream:") &&
                      !entry.undone
                      ? tile("trash", `Ban ${entry.actorName} and undo`, HudMsg.BanAndUndo({ actorId: entry.actorId }), {
                          hint: "Ban, and undo their last 10 minutes"
                        })
                      : null
                  )
                )
              )
          ,
          renderBackupsSection(h, {
            backups: s.worldBackups,
            storagePersisted: s.storagePersisted,
            amAdmin,
            isOnline: s.mode === "online",
            onSaveBackup: HudMsg.SaveBackup(),
            onRestore: (backupId) => HudMsg.RestoreBackup({ backupId }),
            onClone: (backupId) => HudMsg.CloneBackup({ backupId })
          })
        )
      } else if (s.openPanel === "chest") {
        const chest = s.activeChestId ? s.world.chests[s.activeChestId] : undefined
        const store = (itemId: string, itemName: string) =>
          chest ? button(itemName, HudMsg.ChestPut({ pieceId: chest.pieceId, itemId, itemName })) : null
        drawerView = drawer(
          "Chest",
          chest
            ? h.div.class("gb-row").children(
                RingGlyph(
                  h,
                  chest.locked
                    ? { state: "semantic", tone: "warn", label: "Locked" }
                    : { state: "semantic", tone: "ok", label: "Open" }
                ),
                h.span.class("gb-row-label").children(chest.label),
                h.span.class("gb-muted").children(chest.locked ? chest.ownerName : "Open"),
                chest.ownerActorId === s.identity.actorId || amAdmin
                  ? tile(
                      "lock",
                      chest.locked ? "Unlock chest" : "Lock chest",
                      HudMsg.ChestToggleLock({ pieceId: chest.pieceId, locked: !chest.locked }),
                      { active: chest.locked, toggle: true }
                    )
                  : null,
                tile("clock", "History", HudMsg.InspectTarget({ targetId: chest.pieceId }))
              )
            : empty("No chest"),
          chest
            ? section(
                "Items",
                chest.items.length === 0
                  ? empty("No items")
                  : h.div.class("gb-list").children(
                      chest.items.map((item) =>
                        h.div.key(item.itemId).class("gb-row").children(
                          h.span.class("gb-row-label").children(item.name),
                          h.span.class("gb-muted").children(String(item.qty)),
                          button("Take", HudMsg.ChestTake({ pieceId: chest.pieceId, itemId: item.itemId }))
                        )
                      )
                    )
              )
            : null,
          chest
            ? section(
                "Add",
                h.div.class("gb-fields").children(
                  store("battery_cell", "Battery Cell"),
                  store("power_core", "Power Core"),
                  store("solar_shard", "Solar Shard")
                )
              )
            : null
        )
      } else if (s.openPanel === "mods_stream") {
        const trigger = (cmd: string) => button(cmd, HudMsg.QuickTrigger({ cmd }))
        drawerView = drawer(
          "Mods",
          h.div.class("gb-row").attr("title", mod.description).children(
            h.span.class("gb-row-label").children(mod.name),
            button("Switch mod", HudMsg.ToggleModPack())
          ),
          renderCustomModsSection(h, {
            isOnline: s.mode === "online",
            amAdmin,
            activeModPackId: m.modPackId,
            customAssets: m.customAssets ?? [],
            customModPacks: m.customModPacks ?? [],
            modScripts: m.modScripts ?? [],
            packNameInput: model.customPackNameInput,
            packGravityInput: model.customPackGravityInput,
            scriptNameInput: model.customScriptNameInput,
            scriptSourceInput: model.customScriptSourceInput,
            onPackName: (value) => HudMsg.SetCustomPackName({ value }),
            onPackGravity: (value) => HudMsg.SetCustomPackGravity({ value }),
            onScriptName: (value) => HudMsg.SetCustomScriptName({ value }),
            onScriptSource: (value) => HudMsg.SetCustomScriptSource({ value }),
            onPickGlb: HudMsg.TriggerPickGlb(),
            onUploadPack: HudMsg.UploadCustomPack(),
            onUploadScript: HudMsg.UploadCustomScript(),
            onSelectPack: (modPackId) => HudMsg.SelectModPack({ modPackId }),
            onRunScript: (modId) => HudMsg.RunCustomScript({ modId })
          }),
          section(
            "Audio",
            h.div.class("gb-fields").children(
              tile(s.musicPlaying ? "stop" : "play", s.musicPlaying ? "Stop music" : "Play music", HudMsg.ToggleMusic()),
              tile("shield", "Safe audio", HudMsg.ToggleStreamerSafe(), {
                active: s.streamerSafeMode,
                toggle: true,
                hint: "Blocks unverified mod audio"
              })
            )
          ),
          section(
            "Stream",
            h.div.class("gb-fields").children(
              h.input
                .class("gb-input")
                .attrs({ placeholder: "Twitch channel", "aria-label": "Twitch channel" })
                .value(model.twitchInput)
                .on("input", ({ value }) => HudMsg.SetTwitchInput({ value })),
              button("Link", HudMsg.ConnectTwitch())
            ),
            h.div.class("gb-fields").children(
              trigger("!drop"),
              trigger("!lowgrav"),
              trigger("!night"),
              trigger("!solar"),
              tile(
                m.triggersPaused ? "play" : "stop",
                m.triggersPaused ? "Resume triggers" : "Pause triggers",
                HudMsg.ToggleTriggersPaused(),
                { active: m.triggersPaused, toggle: true }
              )
            ),
            s.world.streamChat.length === 0
              ? empty("No chat")
              : h.div.class("gb-feed").children(
                  s.world.streamChat.slice(-12).map((msg) =>
                    h.div.key(msg.id).class("gb-text").children(
                      h.span.class("gb-muted").children(msg.sender),
                      ` ${msg.text}`
                    )
                  )
                )
          ),
          advanced(
            h.input
              .class("gb-input")
              .attrs({ placeholder: "!drop", "aria-label": "Test chat message" })
              .value(model.chatInput)
              .on("input", ({ value }) => HudMsg.SetChatInput({ value })),
            tile("send", "Send test message", HudMsg.SendStreamChat()),
            button("Test mod audio", HudMsg.TestUnverifiedAudio())
          )
        )
      }

      const panelTile = (icon: IconName, label: string, panel: HudPanelId, hint?: string) =>
        tile(icon, label, HudMsg.OpenPanel({ panel }), {
          active: s.openPanel === panel,
          hint
        })

      const toastRing = (tone: "info" | "warn" | "error"): RingGlyphOptions =>
        tone === "error"
          ? { decorative: true, state: "semantic", tone: "alert" }
          : tone === "warn"
            ? { decorative: true, state: "semantic", tone: "warn" }
            : { decorative: true, state: "semantic", tone: "ok" }

      return h.div.class("gb-hud").children(
        s.dragActive ? h.div.class("gb-dropzone").children("Drop world file") : null,

        s.kickedReason
          ? h.div.class("gb-modal-backdrop gb-auto").children(
              h.div.class("gb-modal").attrs({ role: "dialog", "aria-modal": "true" }).children(
                h.h2.class("gb-modal-title").children(
                  RingGlyph(h, { decorative: true, state: "semantic", tone: "alert" }),
                  "Disconnected"
                ),
                h.p.class("gb-text").children(s.kickedReason),
                button("Play offline", HudMsg.DismissKicked(), { primary: true })
              )
            )
          : null,

        h.div.children(
          h.div.class("gb-topbar").children(
            h.div.class("gb-name gb-auto").children(
              RingGlyph(h, modeRing),
              h.h1.class("gb-name-title").children(m.name),
              h.span.class("gb-muted").children(modeWord)
            ),
            h.div.class("gb-tiles gb-auto").children(
              panelTile("globe", "Worlds", "worlds"),
              panelTile("users", "Share", "share"),
              panelTile("clock", "History", "inspect", "History (I)"),
              panelTile("box", "Mods", "mods_stream"),
              tile("hand", "Touch controls", HudMsg.ToggleTouchControls(), {
                active: model.showTouchControls,
                toggle: true
              })
            )
          ),
          h.div.class("gb-toasts").attrs({ role: "status", "aria-live": "polite" }).children(
            s.lockBanner && s.lockBanner !== s.toast?.text
              ? h.div.class("gb-toast").children(RingGlyph(h, toastRing("warn")), h.span(s.lockBanner))
              : null,
            s.toast
              ? h.div.class("gb-toast").children(RingGlyph(h, toastRing(s.toast.tone)), h.span(s.toast.text))
              : null
          )
        ),

        h.div.class("gb-middle").children(drawerView),

        h.div.class("gb-bottom").children(
          model.showTouchControls
            ? h.div
                .class("gb-stick gb-auto")
                .attr("id", "touch-stick-zone")
                .children(h.div.class("gb-knob").attr("id", "touch-stick-knob"))
            : h.div(),

          h.div.class("gb-build gb-auto").children(
            targetedPiece
              ? h.div.class("gb-target").children(
                  h.span(pieceName(targetedPiece.kind)),
                  h.span.class("gb-muted").children(targetedPiece.ownerName)
                )
              : null,
            h.div.class("gb-hotbar").children(
              BUILD_HOTBAR.map((slot, idx) =>
                h.button
                  .key(slot.kind)
                  .class("gb-btn")
                  .attrs({ type: "button", "aria-pressed": s.selectedSlot === idx ? "true" : "false" })
                  .on("click", HudMsg.SelectSlot({ slot: idx }))
                  .children(slot.label)
              ),
              tile("plus", "Place", HudMsg.PlacePiece(), { hint: "Place (E)" }),
              tile("trash", "Break", HudMsg.BreakPiece(), { hint: "Break (X)" }),
              tile("archive", "Chest", HudMsg.OpenChest(), { hint: "Chest (F)" })
            )
          ),

          model.showTouchControls
            ? h.div.class("gb-touch gb-auto").children(
                tile("arrow-up", "Jump", HudMsg.JumpPulse()),
                tile("plus", "Place", HudMsg.PlacePiece()),
                tile("trash", "Break", HudMsg.BreakPiece()),
                tile("archive", "Chest", HudMsg.OpenChest())
              )
            : h.div()
        )
      )
    }
  })

  return BrowserHost.mountEffect(HudComponent, {}, container, { head: false }).pipe(
    Scope.provide(scope)
  )
}
