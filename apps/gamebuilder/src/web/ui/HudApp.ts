/**
 * OpenAgents GameBuilder HUD & Interactive Sheets built natively with `effect/ui`
 * (`Html.component` + `BrowserHost.mountEffect` + `UiSchema.TaggedEnum`).
 */

import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Schema, Scope } from "effect"
import { getModPack, isAdminRole } from "@openagentsinc/worlds"
import {
  BUILD_HOTBAR,
  type GameBuilderClientSession,
  type HudPanelId
} from "../client-session.ts"
import type { UnifiedControls } from "../controls.ts"

const HudModelSchema = Schema.Struct({
  rev: Schema.Number,
  seedInput: Schema.String,
  worldNameInput: Schema.String,
  guestNameInput: Schema.String,
  inviteCodeInput: Schema.String,
  claimLabelInput: Schema.String,
  twitchInput: Schema.String,
  chatSenderInput: Schema.String,
  chatInput: Schema.String,
  childChecked: Schema.Boolean,
  showTouchControls: Schema.Boolean
})

const HudMsg = UiSchema.TaggedEnum({
  Sync: {},
  SetSeedInput: { value: Schema.String },
  SetWorldNameInput: { value: Schema.String },
  SetGuestNameInput: { value: Schema.String },
  SetInviteCodeInput: { value: Schema.String },
  SetClaimLabelInput: { value: Schema.String },
  SetTwitchInput: { value: Schema.String },
  SetChatSenderInput: { value: Schema.String },
  SetChatInput: { value: Schema.String },
  ToggleChildChecked: {},
  ToggleTouchControls: {},
  OpenPanel: { panel: Schema.String },
  CreateOffline: {},
  CloneStarter: { templateId: Schema.String },
  OpenLocalWorld: { worldId: Schema.String },
  DownloadZip: {},
  TriggerImportZip: {},
  ShareToCloud: {},
  JoinInviteCode: {},
  SubmitGuestJoin: {},
  ParentDecision: { decision: Schema.Literals(["approved", "denied"]) },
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
  ToggleModPack: {},
  ToggleTriggersPaused: {},
  ConnectTwitch: {},
  SendStreamChat: {},
  QuickTrigger: { cmd: Schema.String },
  ToggleMusic: {},
  ToggleStreamerSafe: {},
  TestUnverifiedAudio: {},
  SimulateDrop: {},
  DismissKicked: {},
  JumpPulse: {}
})

export const mountGameBuilderHud = (
  container: HTMLElement,
  session: GameBuilderClientSession,
  controls: UnifiedControls,
  onTriggerZipPicker: () => void,
  scope: Scope.Scope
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
      claimLabelInput: "Safe Build Zone",
      twitchInput: "",
      chatSenderInput: "MarsViewer99",
      chatInput: "!drop supply crate!",
      childChecked: false,
      showTouchControls: isCompactDefault
    }),
    update: ($, msg) =>
      HudMsg.match(msg, {
        Sync: () => $.set({ ...$.model, rev: $.model.rev + 1 }),
        SetSeedInput: ({ value }) => $.set({ ...$.model, seedInput: value }),
        SetWorldNameInput: ({ value }) => $.set({ ...$.model, worldNameInput: value }),
        SetGuestNameInput: ({ value }) => $.set({ ...$.model, guestNameInput: value }),
        SetInviteCodeInput: ({ value }) => $.set({ ...$.model, inviteCodeInput: value }),
        SetClaimLabelInput: ({ value }) => $.set({ ...$.model, claimLabelInput: value }),
        SetTwitchInput: ({ value }) => $.set({ ...$.model, twitchInput: value }),
        SetChatSenderInput: ({ value }) => $.set({ ...$.model, chatSenderInput: value }),
        SetChatInput: ({ value }) => $.set({ ...$.model, chatInput: value }),
        ToggleChildChecked: () => $.set({ ...$.model, childChecked: !$.model.childChecked }),
        ToggleTouchControls: () => $.set({ ...$.model, showTouchControls: !$.model.showTouchControls }),
        OpenPanel: ({ panel }) => {
          session.setPanel(panel as HudPanelId)
          return $.model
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
        JoinInviteCode: () => {
          const raw = $.model.inviteCodeInput.trim()
          const match = /\/j\/([A-Za-z0-9_-]+)/.exec(raw)
          const code = match ? match[1]! : raw
          if (code) void session.loadInviteCode(code)
          return $.model
        },
        SubmitGuestJoin: () => {
          void session.submitGuestJoin($.model.guestNameInput, $.model.childChecked)
          return $.model
        },
        ParentDecision: ({ decision }) => {
          void session.submitParentDecision(decision)
          return $.model
        },
        CopyText: ({ text, label }) => {
          if (navigator.clipboard) {
            void navigator.clipboard.writeText(text).catch(() => undefined)
          }
          session.notify(`Copied ${label}!`)
          return $.model
        },
        SelectSlot: ({ slot }) => {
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
        ToggleModPack: () => {
          session.toggleModPack()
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
      if (!s) return h.div("Booting OpenAgents GameBuilder...")

      const pack = s.contentPack
      const m = s.world.manifest
      const mod = getModPack(m.modPackId, pack)
      const altMod = getModPack(pack.alternateModPackId, pack)
      const me = s.world.players[s.identity.actorId]
      const myRole = me?.role ?? (m.ownerActorId === s.identity.actorId ? "owner" : "builder")
      const amAdmin = isAdminRole(myRole)
      const onlinePlayers = Object.values(s.world.players).filter((p) => p.connected || p.inReconnectHold)
      const targetedPiece = s.targetedPieceId ? s.world.pieces[s.targetedPieceId] : undefined

      const modeBadgeClass =
        s.mode === "online"
          ? "pill pill-green"
          : s.mode === "reconnecting" || s.mode === "outage_offline"
            ? "pill pill-amber"
            : "pill pill-cyan"
      const modeLabel =
        s.mode === "online"
          ? `CLOUD LIVE · ${onlinePlayers.length} online`
          : s.mode === "reconnecting"
            ? "RECONNECTING (60s HOLD)..."
            : s.mode === "outage_offline"
              ? "CLOUD UNREACHABLE · OFFLINE MIRROR"
              : "OFFLINE LOCAL"

      if (s.parentReviewRequest) {
        const req = s.parentReviewRequest
        return h.div.class("modal-backdrop pointer-auto").children(
          h.div.class("modal-card").children(
            h.h2("Parent 1-Tap World Approval"),
            h.p
              .class("muted")
              .children(
                `${req.childName} wants to join "${req.worldName}" (invite ${req.inviteCode}). Approving unlocks their screen immediately.`
              ),
            s.parentReviewDone
              ? h.div.class("pill pill-green").children(s.parentReviewDone)
              : h.div.class("field-row").children(
                  h.button
                    .class("btn btn-primary")
                    .on("click", HudMsg.ParentDecision({ decision: "approved" }))
                    .children(`Allow ${req.worldName}`),
                  h.button
                    .class("btn btn-danger")
                    .on("click", HudMsg.ParentDecision({ decision: "denied" }))
                    .children("Decline")
                )
          )
        )
      }

      if (s.pendingInvite) {
        const inv = s.pendingInvite
        const wait = s.waitingParentRequest
        return h.div.class("modal-backdrop pointer-auto").children(
          h.div.class("modal-card").children(
            h.h2(`Join "${inv.name}"`),
            h.div.class("field-row").children(
              h.span.class("pill pill-cyan").children(`SEED: ${inv.seed}`),
              h.span.class("pill").children(`HOST: ${inv.ownerName}`)
            ),
            wait
              ? h.div.class("section").children(
                  h.div.class("pill pill-amber").children("ASK MOM / DAD TO UNLOCK"),
                  h.p
                    .class("muted")
                    .children(
                      "Open this 1-tap parent link in another tab or phone. This waiting screen unlocks automatically in <1 second via live SSE!"
                    ),
                  h.div.class("field-row").children(
                    h.input
                      .class("input mono")
                      .attr("readonly", "true")
                      .value(wait.parentApprovalUrl),
                    h.button
                      .class("btn btn-primary")
                      .on(
                        "click",
                        HudMsg.CopyText({ text: wait.parentApprovalUrl, label: "Parent Approval Link" })
                      )
                      .children("Copy")
                  ),
                  h.a
                    .class("btn btn-amber")
                    .attrs({ href: wait.parentApprovalUrl, target: "_blank", rel: "noopener" })
                    .children("Open Parent Approval Tab ->")
                )
              : h.div.class("section").children(
                  h.p
                    .class("muted")
                    .children("No account or password needed — your local Ed25519 guest key is ready."),
                  h.div.class("field-row").children(
                    h.input
                      .class("input")
                      .attr("placeholder", "Your display name")
                      .value(model.guestNameInput)
                      .on("input", ({ value }) => HudMsg.SetGuestNameInput({ value }))
                  ),
                  h.div.class("field-row").children(
                    h.button
                      .class(model.childChecked ? "btn btn-amber" : "btn")
                      .on("click", HudMsg.ToggleChildChecked())
                      .children(
                        model.childChecked
                          ? "[x] Child Account Mode (Requires 1-Tap Parent Approval)"
                          : "[ ] Child Account Mode (Parent Approval)"
                      )
                  ),
                  h.div.class("field-row").children(
                    h.button
                      .class("btn btn-primary")
                      .on("click", HudMsg.SubmitGuestJoin())
                      .children("Spawn in World Now (<3s)")
                  )
                )
          )
        )
      }

      let drawerView = null

      if (s.openPanel === "worlds") {
        drawerView = h.div.class("drawer pointer-auto").children(
          h.h3(
            "Worlds, Seeds & Backups",
            h.button.class("btn").on("click", HudMsg.OpenPanel({ panel: "none" })).children("Close")
          ),
          h.div.class("muted").children("Same seed produces the identical terrain offline on every device."),
          h.div.class("section").children(
            h.div.class("field-row").children(
              h.input
                .class("input")
                .attr("placeholder", "World Name")
                .value(model.worldNameInput)
                .on("input", ({ value }) => HudMsg.SetWorldNameInput({ value })),
              h.input
                .class("input mono")
                .attr("placeholder", `Seed (${pack.defaultSeed})`)
                .value(model.seedInput)
                .on("input", ({ value }) => HudMsg.SetSeedInput({ value }))
            ),
            h.div.class("field-row").children(
              h.button.class("btn btn-primary").on("click", HudMsg.CreateOffline()).children("New Offline Seed World"),
              h.button.class("btn").on("click", HudMsg.DownloadZip()).children("Download .e3dworld.zip"),
              h.button.class("btn").on("click", HudMsg.TriggerImportZip()).children("Import .zip")
            )
          ),
          h.div.class("section").children(
            h.h3("1-Click Starter Worlds"),
            h.div.class("card-list").children(
              pack.starterTemplates.map((tpl) =>
                h.div.key(tpl.id).class("card-item").children(
                  h.div.class("card-header").children(
                    h.strong(tpl.name),
                    h.button
                      .class("btn btn-primary")
                      .on("click", HudMsg.CloneStarter({ templateId: tpl.id }))
                      .children("Clone Starter")
                  ),
                  h.div.class("muted").children(`${tpl.description} (Seed: ${tpl.seed})`)
                )
              )
            )
          ),
          h.div.class("section").children(
            h.h3("Join by Invite Code"),
            h.div.class("field-row").children(
              h.input
                .class("input mono")
                .attr("placeholder", "Paste invite URL or code")
                .value(model.inviteCodeInput)
                .on("input", ({ value }) => HudMsg.SetInviteCodeInput({ value })),
              h.button.class("btn btn-primary").on("click", HudMsg.JoinInviteCode()).children("Join")
            )
          ),
          h.div.class("section").children(
            h.h3(`Saved Offline Worlds (${s.localWorlds.length})`),
            h.div.class("card-list").children(
              s.localWorlds.slice(0, 6).map((w) =>
                h.div.key(w.worldId).class("card-item").children(
                  h.div.class("card-header").children(
                    h.span(`${w.snapshot.manifest.name} (${w.snapshot.manifest.seed})`),
                    h.button
                      .class("btn")
                      .on("click", HudMsg.OpenLocalWorld({ worldId: w.worldId }))
                      .children("Open")
                  )
                )
              )
            )
          )
        )
      } else if (s.openPanel === "share") {
        const qrDataUri = s.inviteQrSvg
          ? `data:image/svg+xml;utf8,${encodeURIComponent(s.inviteQrSvg)}`
          : null

        drawerView = h.div.class("drawer pointer-auto").children(
          h.h3(
            "Share, Players & Safety",
            h.button.class("btn").on("click", HudMsg.OpenPanel({ panel: "none" })).children("Close")
          ),
          s.mode !== "online"
            ? h.div.class("card-item").children(
                h.p
                  .class("muted")
                  .children("Publish your offline world to Cloud Run (min=0). Friends join via 1 link or QR with zero signup — and can keep playing even when you close your tab!"),
                h.button.class("btn btn-primary").on("click", HudMsg.ShareToCloud()).children("Share World Live on Cloud Run")
              )
            : h.div.class("qr-wrap").children(
                qrDataUri
                  ? h.div.class("qr-box").children(
                      h.img.attrs({ src: qrDataUri, width: "168", height: "168", alt: "Invite QR Code" })
                    )
                  : null,
                h.div.class("field-row").children(
                  h.input.class("input mono").attr("readonly", "true").value(s.inviteUrl ?? ""),
                  h.button
                    .class("btn btn-primary")
                    .on("click", HudMsg.CopyText({ text: s.inviteUrl ?? "", label: "Invite Link" }))
                    .children("Copy")
                ),
                h.div.class("field-row").children(
                  h.button.class("btn").on("click", HudMsg.SimulateDrop()).children("Test Drop / Auto-Rejoin"),
                  h.button.class("btn").on("click", HudMsg.DownloadZip()).children("Download .e3dworld.zip")
                )
              ),
          h.div.class("section").children(
            h.h3(`Members (${Object.keys(s.world.members).length})`),
            h.div.class("card-list").children(
              Object.values(s.world.members).map((mem) => {
                const live = s.world.players[mem.actorId]
                const statusLabel = live?.connected
                  ? "ONLINE"
                  : live?.inReconnectHold
                    ? "RECONNECT HOLD"
                    : "OFFLINE"
                const isOwner = mem.actorId === m.ownerActorId
                return h.div.key(mem.actorId).class("card-item").children(
                  h.div.class("card-header").children(
                    h.strong(`${mem.displayName} (${mem.role})`),
                    h.span.class(live?.connected ? "pill pill-green" : "pill").children(statusLabel)
                  ),
                  amAdmin && !isOwner
                    ? h.div.class("field-row").children(
                        mem.role !== "co_owner"
                          ? h.button
                              .class("btn btn-amber")
                              .on("click", HudMsg.PromoteCoOwner({ actorId: mem.actorId }))
                              .children("Make Co-Owner")
                          : null,
                        h.button
                          .class("btn btn-danger")
                          .on("click", HudMsg.BanAndUndo({ actorId: mem.actorId }))
                          .children("Ban + Undo Last 10m")
                      )
                    : null
                )
              })
            )
          ),
          amAdmin
            ? h.div.class("section").children(
                h.h3("World Protection & Lock"),
                h.div.class("field-row").children(
                  h.input
                    .class("input")
                    .attr("placeholder", "Protected Claim Name")
                    .value(model.claimLabelInput)
                    .on("input", ({ value }) => HudMsg.SetClaimLabelInput({ value })),
                  h.button.class("btn").on("click", HudMsg.CreateClaim()).children("Protect 10m Zone")
                ),
                h.div.class("field-row").children(
                  h.button
                    .class(m.accessState === "locked" ? "btn btn-primary" : "btn btn-danger")
                    .on("click", HudMsg.ToggleWorldLock())
                    .children(
                      m.accessState === "locked"
                        ? "Unlock World (Open to Guests)"
                        : "Lock World Now (Kick Non-Owners)"
                    )
                )
              )
            : null
        )
      } else if (s.openPanel === "inspect") {
        drawerView = h.div.class("drawer pointer-auto").children(
          h.h3(
            "Inspect — Who Did What (Audit Log)",
            h.button.class("btn").on("click", HudMsg.OpenPanel({ panel: "none" })).children("Close")
          ),
          h.div.class("field-row").children(
            h.button
              .class("btn")
              .on("click", HudMsg.InspectTarget({ targetId: "" }))
              .children("Show Entire World History"),
            s.targetedPieceId
              ? h.button
                  .class("btn btn-primary")
                  .on("click", HudMsg.InspectTarget({ targetId: s.targetedPieceId }))
                  .children("Inspect Nearest Piece")
              : null
          ),
          h.div.class("card-list").children(
            s.inspectEntries.length === 0
              ? h.div.class("muted").children("No audit records yet. Place a block or open a chest!")
              : s.inspectEntries.slice(0, 25).map((entry) =>
                  h.div.key(String(entry.seq)).class("card-item").children(
                    h.div.class("card-header").children(
                      h.span.class("mono").children(`#${entry.seq} ${entry.action}`),
                      entry.undone
                        ? h.span.class("pill pill-amber").children("UNDONE")
                        : h.span.class("pill").children(entry.actorName)
                    ),
                    h.div.class("muted").children(entry.summary),
                    amAdmin &&
                      entry.actorId !== m.ownerActorId &&
                      !entry.actorId.startsWith("stream:") &&
                      !entry.undone
                      ? h.button
                          .class("btn btn-danger")
                          .on("click", HudMsg.BanAndUndo({ actorId: entry.actorId }))
                          .children(`Ban + Undo ${entry.actorName} (Last 10m)`)
                      : null
                  )
                )
          )
        )
      } else if (s.openPanel === "chest") {
        const chest = s.activeChestId ? s.world.chests[s.activeChestId] : undefined
        drawerView = h.div.class("drawer pointer-auto").children(
          h.h3(
            chest ? chest.label : "Chest",
            h.button.class("btn").on("click", HudMsg.OpenPanel({ panel: "none" })).children("Close")
          ),
          chest
            ? h.div.children(
                h.div.class("field-row").children(
                  h.span
                    .class(chest.locked ? "pill pill-amber" : "pill pill-green")
                    .children(chest.locked ? `LOCKED (${chest.ownerName})` : "UNLOCKED (PUBLIC)"),
                  chest.ownerActorId === s.identity.actorId || amAdmin
                    ? h.button
                        .class("btn")
                        .on("click", HudMsg.ChestToggleLock({ pieceId: chest.pieceId, locked: !chest.locked }))
                        .children(chest.locked ? "Unlock Chest" : "Lock Chest")
                    : null,
                  h.button
                    .class("btn")
                    .on("click", HudMsg.InspectTarget({ targetId: chest.pieceId }))
                    .children("Inspect History")
                ),
                h.div.class("section").children(
                  h.h3("Contents"),
                  h.div.class("card-list").children(
                    chest.items.length === 0
                      ? h.div.class("muted").children("Chest is empty.")
                      : chest.items.map((item) =>
                          h.div.key(item.itemId).class("card-item").children(
                            h.div.class("card-header").children(
                              h.span(`${item.name} ×${item.qty}`),
                              h.button
                                .class("btn btn-primary")
                                .on("click", HudMsg.ChestTake({ pieceId: chest.pieceId, itemId: item.itemId }))
                                .children("Take 1")
                            )
                          )
                        )
                  )
                ),
                h.div.class("section").children(
                  h.h3("Store Item"),
                  h.div.class("field-row").children(
                    h.button
                      .class("btn")
                      .on(
                        "click",
                        HudMsg.ChestPut({
                          pieceId: chest.pieceId,
                          itemId: "battery_cell",
                          itemName: "Battery Cell"
                        })
                      )
                      .children("+ Battery Cell"),
                    h.button
                      .class("btn")
                      .on(
                        "click",
                        HudMsg.ChestPut({
                          pieceId: chest.pieceId,
                          itemId: "power_core",
                          itemName: "Power Core"
                        })
                      )
                      .children("+ Power Core"),
                    h.button
                      .class("btn")
                      .on(
                        "click",
                        HudMsg.ChestPut({
                          pieceId: chest.pieceId,
                          itemId: "solar_shard",
                          itemName: "Solar Shard"
                        })
                      )
                      .children("+ Solar Shard")
                  )
                )
              )
            : h.div.class("muted").children("Select or place a chest first.")
        )
      } else if (s.openPanel === "mods_stream") {
        drawerView = h.div.class("drawer pointer-auto").children(
          h.h3(
            "Data-Pack Mods, Stream Chat & Audio",
            h.button.class("btn").on("click", HudMsg.OpenPanel({ panel: "none" })).children("Close")
          ),
          h.div.class("card-item").children(
            h.div.class("card-header").children(
              h.strong(`Active Mod: ${mod.name}`),
              h.button
                .class("btn btn-primary")
                .on("click", HudMsg.ToggleModPack())
                .children(
                  m.modPackId === pack.alternateModPackId
                    ? "Switch to Default"
                    : `Enable ${altMod.name}`
                )
            ),
            h.div.class("muted").children(mod.description)
          ),
          h.div.class("section").children(
            h.h3("Copyright-Safe 4-Bus Audio"),
            h.div.class("field-row").children(
              h.button
                .class(s.musicPlaying ? "btn btn-active" : "btn")
                .on("click", HudMsg.ToggleMusic())
                .children(s.musicPlaying ? "Stop Synth Loop" : "Play Synth Loop"),
              h.button
                .class(s.streamerSafeMode ? "btn btn-primary" : "btn btn-amber")
                .on("click", HudMsg.ToggleStreamerSafe())
                .children(s.streamerSafeMode ? "Streamer Safe: ON" : "Streamer Safe: OFF")
            ),
            h.button
              .class("btn")
              .on("click", HudMsg.TestUnverifiedAudio())
              .children("Test Unverified Mod Audio (Blocked in Safe Mode)")
          ),
          h.div.class("section").children(
            h.h3("Twitch IRC + Demo Stream Triggers"),
            h.div.class("field-row").children(
              h.input
                .class("input")
                .attr("placeholder", "Twitch channel name")
                .value(model.twitchInput)
                .on("input", ({ value }) => HudMsg.SetTwitchInput({ value })),
              h.button.class("btn").on("click", HudMsg.ConnectTwitch()).children("Link Twitch")
            ),
            h.div.class("field-row").children(
              h.button.class("btn btn-primary").on("click", HudMsg.QuickTrigger({ cmd: "!drop" })).children("!drop"),
              h.button.class("btn").on("click", HudMsg.QuickTrigger({ cmd: "!lowgrav" })).children("!lowgrav"),
              h.button.class("btn").on("click", HudMsg.QuickTrigger({ cmd: "!night" })).children("!night"),
              h.button.class("btn").on("click", HudMsg.QuickTrigger({ cmd: "!solar" })).children("!solar"),
              h.button
                .class(m.triggersPaused ? "btn btn-danger" : "btn")
                .on("click", HudMsg.ToggleTriggersPaused())
                .children(m.triggersPaused ? "Unpause" : "Panic Pause")
            ),
            h.div.class("field-row").children(
              h.input
                .class("input")
                .attr("placeholder", "Send demo stream chat (!drop)...")
                .value(model.chatInput)
                .on("input", ({ value }) => HudMsg.SetChatInput({ value })),
              h.button.class("btn btn-primary").on("click", HudMsg.SendStreamChat()).children("Send")
            ),
            h.div.class("chat-feed").children(
              s.world.streamChat.length === 0
                ? h.div.class("muted").children("Stream chat triggers (!drop, !lowgrav, !night, !solar) appear here.")
                : s.world.streamChat.slice(-12).map((msg) =>
                    h.div.key(msg.id).children(
                      h.span.class("pill pill-cyan").children(msg.badge ?? msg.source.toUpperCase()),
                      ` ${msg.sender}: ${msg.text}`
                    )
                  )
            )
          )
        )
      }

      return h.div.class("hud-layer").children(
        s.dragActive
          ? h.div.class("dropzone-overlay").children("Drop .e3dworld.zip to Play Offline Immediately")
          : null,

        s.kickedReason
          ? h.div.class("modal-backdrop pointer-auto").children(
              h.div.class("modal-card").children(
                h.h2("Disconnected from World"),
                h.p.class("muted").children(s.kickedReason),
                h.button.class("btn btn-primary").on("click", HudMsg.DismissKicked()).children("Return to Offline Mirror")
              )
            )
          : null,

        h.div.children(
          h.div.class("topbar pointer-auto").children(
            h.div.class("topbar-left").children(
              h.span.class("brand-title").children(`${pack.brandTitle} · ${m.name}`),
              h.span.class("pill pill-cyan").children(`SEED ${m.seed} · #${s.terrainDigest}`),
              h.span.class(modeBadgeClass).children(modeLabel),
              h.span
                .class("pill")
                .children(
                  `${s.rendererStatus.backend.toUpperCase()} · ${pack.botAssetLabel} ${s.rendererStatus.botTriangles}△`
                ),
              m.modPackId === pack.alternateModPackId
                ? h.span.class("pill pill-amber").children(`MOD: ${mod.name.toUpperCase()}`)
                : null,
              m.accessState === "locked"
                ? h.span.class("pill pill-red").children("WORLD LOCKED")
                : null
            ),
            h.div.class("topbar-right").children(
              h.button
                .class(s.openPanel === "worlds" ? "btn btn-active" : "btn")
                .on("click", HudMsg.OpenPanel({ panel: "worlds" }))
                .children("Worlds & Starters"),
              h.button
                .class(s.openPanel === "share" ? "btn btn-active" : "btn btn-primary")
                .on("click", HudMsg.OpenPanel({ panel: "share" }))
                .children(s.mode === "online" ? "Invite & Safety" : "Share World"),
              h.button
                .class(s.openPanel === "inspect" ? "btn btn-active" : "btn")
                .on("click", HudMsg.OpenPanel({ panel: "inspect" }))
                .children("Inspect"),
              h.button
                .class(s.openPanel === "mods_stream" ? "btn btn-active" : "btn")
                .on("click", HudMsg.OpenPanel({ panel: "mods_stream" }))
                .children("Mods & Stream"),
              h.button
                .class(s.streamerSafeMode ? "btn btn-active" : "btn")
                .on("click", HudMsg.ToggleStreamerSafe())
                .children(s.streamerSafeMode ? "Safe Audio: ON" : "Safe Audio: OFF"),
              h.button
                .class("btn")
                .on("click", HudMsg.ToggleTouchControls())
                .children(model.showTouchControls ? "Hide Touch" : "Touch UI")
            )
          ),
          h.div.class("banner-stack").children(
            s.lockBanner ? h.div.class("toast toast-warn").children(s.lockBanner) : null,
            s.toast
              ? h.div
                  .class(
                    s.toast.tone === "error"
                      ? "toast toast-error"
                      : s.toast.tone === "warn"
                        ? "toast toast-warn"
                        : "toast"
                  )
                  .children(s.toast.text)
              : null
          )
        ),

        h.div.class("middle-row").children(drawerView, h.div()),

        h.div.class("bottom-bar").children(
          model.showTouchControls
            ? h.div
                .class("touch-stick pointer-auto")
                .attr("id", "touch-stick-zone")
                .children(h.div.class("touch-knob").attr("id", "touch-stick-knob"))
            : h.div(),

          h.div.class("hotbar-wrap pointer-auto").children(
            h.div
              .class("target-chip")
              .children(
                targetedPiece
                  ? `Target: ${targetedPiece.kind} by ${targetedPiece.ownerName} · [X] Break · [F] Chest · [I] Inspect`
                  : `WASD Move · Space Jump · Drag Orbit · [E] Place ${BUILD_HOTBAR[s.selectedSlot]?.label ?? ""}`
              ),
            h.div.class("hotbar").children(
              BUILD_HOTBAR.map((slot, idx) =>
                h.button
                  .key(slot.kind)
                  .class(s.selectedSlot === idx ? "btn btn-active" : "btn")
                  .on("click", HudMsg.SelectSlot({ slot: idx }))
                  .children(slot.label)
              ),
              h.button.class("btn btn-primary").on("click", HudMsg.PlacePiece()).children("Place"),
              h.button.class("btn btn-danger").on("click", HudMsg.BreakPiece()).children("Break"),
              h.button.class("btn btn-amber").on("click", HudMsg.OpenChest()).children("Chest")
            )
          ),

          model.showTouchControls
            ? h.div.class("touch-actions pointer-auto").children(
                h.button.class("btn btn-primary touch-btn").on("click", HudMsg.JumpPulse()).children("JUMP"),
                h.button.class("btn btn-primary touch-btn").on("click", HudMsg.PlacePiece()).children("PLACE"),
                h.button.class("btn btn-danger touch-btn").on("click", HudMsg.BreakPiece()).children("BREAK"),
                h.button.class("btn btn-amber touch-btn").on("click", HudMsg.OpenChest()).children("CHEST")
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
