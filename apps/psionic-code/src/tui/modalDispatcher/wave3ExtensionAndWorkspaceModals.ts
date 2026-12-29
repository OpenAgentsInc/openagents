/**
 * Extension, workspace, search, style, wallet, team, and prompt Wave 3 modal mounters
 * plus `createWave3ModalDispatcher`, `promptTrustDialog`, and `promptQuestionModal`.
 */
import * as fs from "node:fs"
import * as path from "node:path"
import type { CliRenderer } from "@opentui/core"
import { walletCapabilities } from "#capabilities/wallet"
import type { MailboxMessage } from "../../agents/mailbox.ts"
import { listSavedSessions } from "../../chat/transcript.ts"
import type { HookConfigSource, HookDefinition } from "../../hooks/schema.ts"
import {
  loadSettingsCascade,
  writeSkillEnableRuleSync,
  type SettingsCascadeResult
} from "../../runtime/settingsCascade.ts"
import type { AskUserQuestionRequest, AskUserQuestionResponse } from "../../tools/askUserQuestionTool.ts"
import { ALLOWED_SESSION_COLORS, type SessionAccentColor } from "../../tools/configTool.ts"
import {
  createSessionAnalysisFix,
  fetchSessionAnalysis,
  fileSessionAnalysisIssue,
  markSessionFuckedRun,
  pinSessionGoldenTrace,
  runSessionAnalysisCritique,
  updateSessionAnalysisConfig
} from "../daemonZeratulClient.ts"
import { getDefaultKeybindingsTemplate, resolveKeybindingsFilePath } from "../keymap.ts"
import type { ModalKeyInput, ModalOverlayDescriptor } from "../modalPrimitives.ts"
import type { TeamMemberView } from "../modals/teamModal.ts"
import { copyToClipboardUnified } from "../terminalProtocol.ts"
import type { TrustDialogResult, createTrustDialogDescriptor } from "../trustDialog.ts"
import { createUiEffectRunner } from "../uiEffectRunner.ts"
import {
  createSearchablePickerModalDescriptor,
  isSafeCustomAgentMarkdownPath,
  loadModalModule,
  loadModalModuleSync,
  modalIdToLazyKey,
  persistHooksToSettingsByScope,
  persistSettingsPatchToScope,
  type ChatAppModalCoordinator,
  type ChatSessionRc09Seam,
  type ModalCustomRenderer,
  type OpenModalOptions,
  type SafetyGuardId,
  type Wave3ModalDispatcher,
  type Wave3ModalDispatcherDeps,
  type Wave3MountHelpers
} from "./lazyModalRegistryAndCoordinator.ts"
import { mountCoreWave3Modal, mountSafetyGuardWithMod } from "./wave3ConfigModelAndCoreModals.ts"

export function mountExtensionWave3Modal(
  ctx: Wave3MountHelpers,
  id: string,
  modalOpts: OpenModalOptions
): boolean {
  const { deps, effectRunner, redraw, pushWithRedraw, openModal, openSafetyGuard } = ctx
  const session = deps.getSession()
  const mcpManager = deps.getMcpManager()
  const cwd = deps.getCwd()
  const homeDir = deps.getHomeDir?.()

  switch (id) {
    case "shortcuts": {
      const mod = loadModalModuleSync("helpOverlay")
      if (!mod) return false
      const { descriptor } = mod.createShortcutOverlayDescriptor({
        dispatcher: deps.getKeymapDispatcher(), onChange: redraw,
        onClose: (res) => { if (res.action === "open-help") { openModal("help"); return } redraw() }
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderShortcutOverlay(r, c, th, descriptor.getState()))
      return true
    }

    case "keybindings": {
      const kbPath = resolveKeybindingsFilePath(homeDir)
      if (modalOpts.args?.trim().toLowerCase() === "edit" && deps.onOpenFileInEditor) {
        try {
          if (!fs.existsSync(kbPath)) {
            fs.mkdirSync(path.dirname(kbPath), { recursive: true, mode: 0o700 })
            fs.writeFileSync(kbPath, getDefaultKeybindingsTemplate(), { encoding: "utf8", mode: 0o600 })
          }
        } catch { /* ignore */ }
        void Promise.resolve(deps.onOpenFileInEditor(kbPath))
          .then(() => { deps.getKeymapDispatcher().reloadKeybindings(); redraw() })
          .catch(() => {})
        return true
      }
      const mod = loadModalModuleSync("helpOverlay")
      if (!mod) return false
      const { descriptor } = mod.createHelpModalDescriptor({
        initialTab: "general", dispatcher: deps.getKeymapDispatcher(), keybindingsPath: kbPath,
        commands: session ? session.getCommandRegistry().listDescriptors() : [],
        skills: session?.getSkills() ?? [], onChange: redraw,
        onClose: (res) => {
          if (res.action === "run-command" && res.commandName) deps.onInsertPrompt?.(`/${res.commandName.replace(/^\/+/, "")}`, false)
          redraw()
        }
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderHelpModal(r, c, th, descriptor.getState()))
      return true
    }

    case "help": {
      const mod = loadModalModuleSync("helpOverlay")
      if (!mod) return false
      const { descriptor } = mod.createHelpModalDescriptor({
        dispatcher: deps.getKeymapDispatcher(),
        commands: session ? session.getCommandRegistry().listDescriptors() : [],
        skills: session?.getSkills() ?? [], onChange: redraw,
        onClose: (res) => {
          if (res.action === "run-command" && res.commandName) deps.onInsertPrompt?.(`/${res.commandName.replace(/^\/+/, "")}`, false)
          redraw()
        }
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderHelpModal(r, c, th, descriptor.getState()))
      return true
    }

    case "btw": {
      const mod = loadModalModuleSync("btw")
      if (!mod) return false
      const runner = session
        ? mod.createBtwStreamRunner((q, opts) => session.runEphemeralSideQuery(q, { signal: opts?.signal }), effectRunner)
        : async () => "No active session connected for /btw side query."
      const { descriptor } = mod.createBtwModalDescriptor({
        initialQuestion: modalOpts.args?.trim() || undefined, runQuery: runner, onChange: redraw, onClose: redraw
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderBtwModal(r, c, th, descriptor.getState()))
      return true
    }

    case "mcp": {
      const mod = loadModalModuleSync("mcp")
      if (!mod) return false
      const { descriptor } = mod.createMcpManagerModalDescriptor({
        manager: mcpManager, cwd, homeDir, onChange: redraw,
        onClose: () => { deps.onUpdateChrome?.(); redraw() }
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderMcpManagerModal(r, c, th, descriptor.getState()))
      return true
    }

    case "plugins": {
      const mod = loadModalModuleSync("plugins")
      if (!mod) return false
      const initialPluginId = modalOpts.args?.trim() || undefined
      const { descriptor } = mod.createPluginsControlCenterModalDescriptor({
        cwd,
        homeDir,
        ...(initialPluginId ? { initialPluginId } : {}),
        onChange: redraw,
        onClose: (res) => {
          if (res.mutated) {
            session?.reloadPlugins?.()
            session?.reloadSettingsCascade?.()
            deps.onUpdateChrome?.()
          }
          redraw()
        }
      })
      pushWithRedraw(descriptor, (r, c, th) =>
        mod.renderPluginsControlCenterModal(r, c, th, descriptor.getState())
      )
      return true
    }

    case "hooks": {
      const mod = loadModalModuleSync("hooks")
      if (!mod) return false
      const persistAndReload = (hooks: ReadonlyArray<HookDefinition>, touchedSource?: HookConfigSource): void => {
        persistHooksToSettingsByScope(hooks, { cwd, homeDir, ...(touchedSource ? { touchedSource } : {}) })
        session?.reloadHooks()
        session?.reloadSettingsCascade()
        redraw()
      }
      const { controller, descriptor } = mod.createHooksModalDescriptor({
        hooks: session?.getHookRunner?.()?.getSnapshot() ?? [], cwd, sessionId: session?.getSessionId(),
        onAddHook: (added) => persistAndReload(controller.getState().hooks, added.source),
        onUpdateHook: (_idx, updated) => persistAndReload(controller.getState().hooks, updated.source),
        onDeleteHook: (_idx, removed) => persistAndReload(controller.getState().hooks, removed.source),
        onClose: (result) => {
          if (result?.changed) persistAndReload(result.hooks)
          else redraw()
        }
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderHooksModal(r, c, th, descriptor.getState()))
      return true
    }

    case "agents": {
      const mod = loadModalModuleSync("agents")
      if (!mod) return false
      const seam = session as unknown as ChatSessionRc09Seam | undefined
      const { descriptor } = mod.createAgentsModalDescriptor({
        customProfiles: session?.getCustomAgentProfiles?.() ?? [], cwd, homeDir,
        onCreateAgent: (payload) => {
          const targetPath = isSafeCustomAgentMarkdownPath(payload.filePath, cwd, homeDir)
            ? path.resolve(payload.filePath)
            : payload.scope === "user" && homeDir
              ? path.join(homeDir, ".openagents", "psionic-code", "agents", `${payload.name}.md`)
              : path.join(cwd, ".psionic", "agents", `${payload.name}.md`)
          try {
            fs.mkdirSync(path.dirname(targetPath), { recursive: true })
            fs.writeFileSync(targetPath, payload.markdown, { encoding: "utf8", mode: 0o600 })
            seam?.reloadCustomAgentProfiles?.()
            deps.onNotice?.(`Created custom agent '${payload.name}' (${targetPath}).`)
          } catch (err) {
            deps.onNotice?.(`Failed to write agent '${payload.name}': ${err instanceof Error ? err.message : String(err)}`)
          }
          redraw()
        },
        onDeleteAgent: (profile) => {
          if (profile.tier !== "managed" && isSafeCustomAgentMarkdownPath(profile.filePath, cwd, homeDir)) {
            try { if (fs.existsSync(profile.filePath)) fs.unlinkSync(profile.filePath) } catch { /* ignore */ }
          }
          seam?.reloadCustomAgentProfiles?.()
          redraw()
        },
        onClose: redraw
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderAgentsModal(r, c, th, descriptor.getState()))
      return true
    }

    case "skills": {
      const mod = loadModalModuleSync("skills")
      if (!mod) return false
      const seam = session as unknown as ChatSessionRc09Seam | undefined

      const collectAllDiscoveredSkills = (
        cascade: SettingsCascadeResult
      ): ReadonlyArray<import("../../skills/discovery.ts").DiscoveredSkillEntry> => {
        const effectiveSettings =
          cascade.skillsLayers.length > 0 ? cascade.skillsLayers : cascade.settings.skills
        const discovered = mod.discoverSkillsForModal(cwd, {
          homeDir,
          extraDirs: cascade.settings.skills?.extraDirs,
          settings: effectiveSettings
        })
        const seenNames = new Set(discovered.map((s) => s.name.toLowerCase()))
        const extraSessionSkills: Array<import("../../skills/discovery.ts").DiscoveredSkillEntry> = []
        for (const entry of session?.getSkills?.() ?? []) {
          const key = entry.name.toLowerCase()
          if (seenNames.has(key)) continue
          seenNames.add(key)
          const enabled = mod.resolveSkillEnabled(entry, effectiveSettings, { homeDir })
          extraSessionSkills.push({ ...entry, enabled })
        }
        return extraSessionSkills.length > 0 ? [...discovered, ...extraSessionSkills] : discovered
      }

      const initialCascade =
        session?.getSettingsCascade?.() ?? loadSettingsCascade({ cwd, homeDir })
      const initialAllSkills = collectAllDiscoveredSkills(initialCascade)
      session?.getCommandRegistry?.().setSkills(initialAllSkills)

      const { descriptor } = mod.createSkillsModalDescriptor({
        skills: initialAllSkills.map((entry) => mod.discoveredSkillToModalItem(entry)),
        onChange: redraw,
        onToggleSkill: (toggledItem, nextEnabled, scope) => {
          const writeRes = writeSkillEnableRuleSync(
            { name: toggledItem.name, enabled: nextEnabled },
            { scope, cwd, homeDir }
          )
          const refreshedCascade =
            session?.reloadSettingsCascade?.() ?? loadSettingsCascade({ cwd, homeDir })
          seam?.reloadSkills?.()
          const nextAllSkills = collectAllDiscoveredSkills(refreshedCascade)
          session?.getCommandRegistry?.().setSkills(nextAllSkills)
          const nextModalItems = nextAllSkills.map((entry) =>
            mod.discoveredSkillToModalItem(entry)
          )
          const resolved = nextModalItems.find(
            (s) => s.name.toLowerCase() === toggledItem.name.toLowerCase()
          )
          const effectiveEnabled = resolved ? resolved.enabled !== false : nextEnabled
          const notice =
            effectiveEnabled !== nextEnabled
              ? `Saved to ${scope} (${writeRes.filePath}), but /${toggledItem.name} remains [${effectiveEnabled ? "on" : "off"}] due to a higher-precedence settings layer.`
              : `/${toggledItem.name} ${nextEnabled ? "enabled [on]" : "disabled [off]"} in ${scope} (${writeRes.filePath}).`
          deps.onUpdateChrome?.()
          deps.onNotice?.(notice)
          redraw()
          return {
            ok: true,
            filePath: writeRes.filePath,
            skills: nextModalItems,
            notice
          }
        },
        onInvoke: (skill, args) => {
          if (skill.enabled === false) return
          const suffix = args.trim().length > 0 ? ` ${args.trim()}` : " "
          deps.onInsertPrompt?.(`/${skill.name.replace(/^\/+/, "")}${suffix}`, false)
        },
        onClose: redraw
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderSkillsModal(r, c, th, descriptor.getState()))
      return true
    }

    case "earn": {
      if (typeof __PSIONIC_FEATURE_EARN__ === "undefined" || !__PSIONIC_FEATURE_EARN__) {
        return false
      }
      if (deps.onEnterEarnMode) {
        deps.onEnterEarnMode(modalOpts.args?.trim() || undefined)
        return true
      }
      return false
    }

    case "wallet": {
      if (typeof __PSIONIC_FEATURE_WALLET__ === "undefined" || !__PSIONIC_FEATURE_WALLET__) {
        return false
      }
      const mod = loadModalModuleSync("wallet")
      if (!mod) return false
      const payloadTab =
        modalOpts.payload &&
        typeof modalOpts.payload === "object" &&
        "initialTab" in modalOpts.payload &&
        typeof (modalOpts.payload as { readonly initialTab?: unknown }).initialTab === "string"
          ? (modalOpts.payload as { readonly initialTab: string }).initialTab
          : undefined
      const rawTab = (payloadTab ?? modalOpts.args ?? "").trim().toLowerCase()
      const initialTab =
        rawTab === "receive" || rawTab === "send" || rawTab === "history" || rawTab === "policy"
          ? rawTab
          : "overview"
      let runtimeRef: import("../../wallet/walletRuntime.ts").PsionicWalletRuntime | undefined
      let unsubscribe: (() => void) | undefined
      const initialState = mod.createWalletModalState(
        mod.createInitialWalletModalSnapshot(),
        initialTab
      )
      const ensureRuntime = async () => {
        if (!runtimeRef) {
          const rt = (await walletCapabilities.getRuntime()) as
            | import("../../wallet/walletRuntime.ts").PsionicWalletRuntime
            | undefined
          if (!rt) throw new Error("Wallet feature is disabled in this build.")
          runtimeRef = rt
        }
        return runtimeRef
      }
      const { descriptor, updateState } = mod.createWalletModalDescriptor({
        initialState,
        onChange: redraw,
        onClose: () => {
          unsubscribe?.()
          unsubscribe = undefined
          redraw()
        },
        onAction: (action, setState) => {
          void (async () => {
            try {
              const rt = await ensureRuntime()
              if (action.type === "refresh") {
                const snapshot = await rt.refresh()
                const unclaimedDeposits = snapshot.initialized
                  ? await rt.listUnclaimedDeposits().catch(() => [])
                  : []
                setState((prev) => ({
                  ...prev,
                  snapshot,
                  unclaimedDeposits,
                  busyMessage: undefined,
                  errorMessage: undefined
                }))
                return
              }
              if (action.type === "init_create") {
                const created = await rt.createWallet()
                setState((prev) => ({
                  ...prev,
                  snapshot: created.snapshot,
                  unclaimedDeposits: [],
                  pendingOverwrite: undefined,
                  revealedMnemonic: created.mnemonic,
                  busyMessage: undefined,
                  statusMessage: "Wallet created! Back up the 12-word recovery phrase above.",
                  errorMessage: undefined
                }))
                return
              }
              if (action.type === "init_import") {
                const snapshot = await rt.importWallet(action.mnemonic, action.force)
                const unclaimedDeposits = await rt.listUnclaimedDeposits().catch(() => [])
                setState((prev) => ({
                  ...prev,
                  snapshot,
                  unclaimedDeposits,
                  pendingOverwrite: undefined,
                  busyMessage: undefined,
                  statusMessage: "Wallet imported and connected.",
                  errorMessage: undefined
                }))
                return
              }
              if (action.type === "reveal_mnemonic") {
                const mnemonic = await rt.revealMnemonic()
                setState((prev) => ({
                  ...prev,
                  revealedMnemonic: mnemonic,
                  busyMessage: undefined,
                  statusMessage: "Recovery phrase revealed. Press [b] again to hide.",
                  errorMessage: undefined
                }))
                return
              }
              if (action.type === "claim_deposits") {
                const res = await rt.claimDeposits()
                const remainingDeposits = await rt.listUnclaimedDeposits().catch(() => [])
                setState((prev) => ({
                  ...prev,
                  snapshot: rt.getSnapshot(),
                  unclaimedDeposits: remainingDeposits,
                  busyMessage: undefined,
                  statusMessage: `Claimed ${res.claimed.length} deposit(s) (+${res.claimedSats.toLocaleString("en-US")} sats).`,
                  errorMessage: undefined
                }))
                return
              }
              if (action.type === "receive") {
                const res = await rt.receive({
                  method: action.method,
                  amountSats: action.amountSats,
                  description: action.description
                })
                setState((prev) => ({
                  ...prev,
                  lastReceive: res,
                  busyMessage: undefined,
                  statusMessage: `Ready to receive via ${action.method}. Press [y] to copy.`,
                  errorMessage: undefined
                }))
                return
              }
              if (action.type === "copy") {
                copyToClipboardUnified(action.text)
                setState((prev) => ({
                  ...prev,
                  statusMessage: `Copied ${action.label} to clipboard.`,
                  errorMessage: undefined
                }))
                return
              }
              if (action.type === "prepare_send") {
                const quote = await rt.prepareSend({
                  destination: action.destination,
                  amountSats: action.amountSats,
                  confirmationSpeed: action.confirmationSpeed
                })
                setState((prev) => ({
                  ...prev,
                  pendingQuote: quote,
                  busyMessage: undefined,
                  statusMessage: `Quote ready (total ${quote.totalSats.toLocaleString("en-US")} sats · fee ${quote.feeSats.toLocaleString("en-US")} sats). Press [Enter] to confirm send.`,
                  errorMessage: undefined
                }))
                return
              }
              if (action.type === "execute_send") {
                const receipt = await rt.send({
                  destination: action.destination,
                  amountSats: action.amountSats,
                  comment: action.memo,
                  confirmationSpeed: action.confirmationSpeed,
                  maxApprovedTotalSats: action.maxApprovedTotalSats,
                  maxApprovedFeeSats: action.maxApprovedFeeSats
                })
                setState((prev) => ({
                  ...prev,
                  snapshot: rt.getSnapshot(),
                  pendingQuote: undefined,
                  lastSend: receipt,
                  sendDestinationDraft: "",
                  sendAmountDraft: "",
                  sendMemoDraft: "",
                  busyMessage: undefined,
                  statusMessage: `Sent ₿ ${receipt.amountSats.toLocaleString("en-US")} sats (fee ${receipt.feeSats.toLocaleString("en-US")} sats).`,
                  errorMessage: undefined
                }))
                return
              }
              if (action.type === "load_history") {
                const payments = await rt.listPayments(25)
                setState((prev) => ({
                  ...prev,
                  payments,
                  busyMessage: undefined,
                  errorMessage: undefined
                }))
                return
              }
              if (action.type === "update_policy") {
                const nextPolicy = rt.updatePolicy(action.patch)
                setState((prev) => ({
                  ...prev,
                  snapshot: { ...prev.snapshot, policy: nextPolicy },
                  busyMessage: undefined,
                  statusMessage: "Agent spend policy updated.",
                  errorMessage: undefined
                }))
                return
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err)
              const errCode =
                err && typeof err === "object" && "code" in err && typeof (err as { code?: unknown }).code === "string"
                  ? (err as { code: string }).code
                  : undefined
              if (
                (errCode === "wallet_already_exists" || msg.includes("wallet_already_exists")) &&
                (action.type === "init_create" || action.type === "init_import") &&
                !action.force
              ) {
                setState((prev) => ({
                  ...prev,
                  pendingOverwrite:
                    action.type === "init_create"
                      ? { kind: "create" }
                      : { kind: "import", mnemonic: action.mnemonic },
                  busyMessage: undefined,
                  errorMessage: undefined
                }))
                return
              }
              if (
                (errCode === "quote_exceeded" || msg.includes("quote_exceeded")) &&
                action.type === "execute_send"
              ) {
                setState((prev) => ({
                  ...prev,
                  pendingQuote: undefined,
                  busyMessage: undefined,
                  errorMessage: "Fee rose above approved quote — press [Enter] to requote."
                }))
                return
              }
              setState((prev) => ({ ...prev, busyMessage: undefined, errorMessage: msg }))
            }
          })()
        }
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderWalletModal(r, c, th, descriptor.getState()))
      void (async () => {
        try {
          const rt = await ensureRuntime()
          unsubscribe = rt.subscribe((snapshot) => {
            updateState((prev) => ({ ...prev, snapshot }))
          })
          const snapshot = await rt.refresh()
          const [payments, unclaimedDeposits] = snapshot.initialized
            ? await Promise.all([
                initialTab === "history" ? rt.listPayments(25).catch(() => []) : Promise.resolve([]),
                rt.listUnclaimedDeposits().catch(() => [])
              ])
            : [[], []]
          updateState((prev) => ({
            ...prev,
            snapshot,
            unclaimedDeposits,
            payments: payments.length > 0 ? payments : prev.payments,
            busyMessage: undefined
          }))
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          updateState((prev) => ({ ...prev, busyMessage: undefined, errorMessage: msg }))
        }
      })()
      return true
    }

    case "memory": {
      const mod = loadModalModuleSync("memory")
      if (!mod) return false
      const { descriptor } = mod.createMemoryModalDescriptor({
        cwd, homeDir, instructionFiles: session?.getWorkspaceInstructionFiles(),
        autoMemoryEnabled: session?.getSettingsCascade().settings.autoMemory !== false,
        onOpenInEditor: (entry) => { if (deps.onOpenFileInEditor) void deps.onOpenFileInEditor(entry.filePath) },
        onToggleAutoMemory: (enabled) => {
          persistSettingsPatchToScope({ autoMemory: enabled }, "userSettings", { cwd, homeDir })
          session?.reloadSettingsCascade(); redraw()
        },
        onReload: () => { session?.reloadSettingsCascade(); redraw() },
        onClose: redraw
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderMemoryModal(r, c, th, descriptor.getState()))
      return true
    }

    case "team": {
      const mod = loadModalModuleSync("team")
      if (!mod) return false
      const teamMgr = session?.getTeamManager?.()
      const dagTasks = session?.getTaskDagStore().list() ?? []
      const ep = session?.getEndpoint()
      const stats = session?.getStats()
      const countUnreadSafe = (agentId: string): number => {
        if (!teamMgr) return 0
        try { return teamMgr.mailbox.readInboxSync(agentId, { teamId: teamMgr.teamId, unreadOnly: true }).length } catch { return 0 }
      }
      const members: Array<TeamMemberView> = []
      const seen = new Set<string>()
      if (session) {
        const leaderId = teamMgr?.leaderId ?? session.getAgentId()
        seen.add(leaderId)
        members.push({
          id: leaderId, name: "leader", role: session.isCoordinatorMode() ? "coordinator" : "leader",
          kind: "leader", status: session.hasActiveTurn() ? "running" : "idle",
          model: ep?.model ?? "local/pq4a", turnCount: stats?.turns ?? 0, toolCount: 0,
          tokenCount: (stats?.totalInputTokens ?? 0) + (stats?.totalOutputTokens ?? 0),
          unreadMessages: countUnreadSafe(leaderId)
        })
      }
      for (const tm of teamMgr?.listTeammates() ?? []) {
        seen.add(tm.id)
        members.push({
          id: tm.id, name: tm.name, role: tm.role, kind: "teammate", status: tm.status, model: tm.model,
          turnCount: tm.turnCount, toolCount: 0, tokenCount: 0, unreadMessages: countUnreadSafe(tm.id), worktreePath: tm.worktreePath
        })
      }
      for (const sub of session?.getSubagentRegistry().listAll() ?? []) {
        if (seen.has(sub.id)) continue
        seen.add(sub.id)
        members.push({
          id: sub.id, name: sub.description || sub.id, role: sub.subagentType, kind: "subagent",
          status: sub.status === "running" ? "running" : sub.status === "failed" ? "failed" : sub.status === "stopped" ? "stopped" : "completed",
          model: sub.model, turnCount: 1, toolCount: sub.toolCount, tokenCount: sub.tokenCount,
          unreadMessages: countUnreadSafe(sub.id), worktreePath: sub.worktreePath
        })
      }
      const mailboxMessages: Array<MailboxMessage> = []
      const seenMsgIds = new Set<string>()
      if (teamMgr) {
        for (const member of members) {
          try {
            for (const m of teamMgr.mailbox.readInboxSync(member.id, { teamId: teamMgr.teamId })) {
              if (!seenMsgIds.has(m.id)) { seenMsgIds.add(m.id); mailboxMessages.push(m) }
            }
          } catch { /* ignore */ }
        }
      }
      const { descriptor } = mod.createTeamModalDescriptor({
        teamName: teamMgr?.teamId ?? session?.getSessionId() ?? "default",
        members, mailboxMessages,
        tasks: dagTasks.map((t) => ({
          id: t.id, title: t.subject,
          status: t.status === "completed" ? "completed" : t.status === "in_progress" ? "in_progress" : "pending",
          owner: t.owner
        })),
        onStopMember: (memberId) => { session?.getSubagentRegistry().stopOrDismiss(memberId); deps.onUpdateChrome?.(); redraw() },
        onStopTask: (taskId) => {
          if (session) void session.getTaskDagStore().update({ taskId, status: "deleted" }).then(redraw).catch(() => {})
          redraw()
        },
        onClose: redraw
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderTeamModal(r, c, th, descriptor.getState()))
      return true
    }

    case "export": {
      const mod = loadModalModuleSync("export")
      if (!mod) return false
      const ep = session?.getEndpoint()
      const stats = session?.getExportStats()
      const { descriptor } = mod.createExportModalDescriptor({
        sessionId: session?.getSessionId() ?? "session", cwd, homeDir,
        model: ep?.model ?? "local/pq4a", provider: ep?.provider,
        history: session?.getExportHistory() ?? [], startedAt: session?.getStartedAt(),
        totalInputTokens: stats?.totalInputTokens, totalOutputTokens: stats?.totalOutputTokens,
        subagents: session?.getSubagentRegistry().listAll(),
        onExport: (res) => {
          if (res.destination === "clipboard" && res.content) {
            copyToClipboardUnified(res.content)
            deps.onNotice?.("Copied exported session to clipboard.")
          } else if (res.destination === "file" && res.content && res.filePath) {
            try {
              const resolvedPath = path.resolve(cwd, res.filePath)
              fs.mkdirSync(path.dirname(resolvedPath), { recursive: true })
              fs.writeFileSync(resolvedPath, res.content, "utf8")
              deps.onNotice?.(`Exported session to ${resolvedPath}.`)
            } catch (err) {
              deps.onNotice?.(`Export failed: ${err instanceof Error ? err.message : String(err)}`)
            }
          }
        },
        onClose: redraw
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderExportModal(r, c, th, descriptor.getState()))
      return true
    }

    case "stats": {
      const mod = loadModalModuleSync("stats")
      if (!mod) return false
      const controller = new mod.StatsModalController({ aggregateOptions: { homeDir }, onChange: redraw, onClose: redraw })
      pushWithRedraw(controller.toOverlayDescriptor(), (r, c, th) => {
        c.add(mod.mountStatsModal(r, controller, th).root)
      })
      return true
    }

    case "terminal-setup": {
      const mod = loadModalModuleSync("terminalSetup")
      if (!mod) return false
      const controller = new mod.TerminalSetupModalController({ onChange: redraw, onClose: redraw })
      pushWithRedraw(controller.toOverlayDescriptor(), (r, c, th) => {
        c.add(mod.mountTerminalSetupModal(r, controller, th).root)
      })
      return true
    }

    case "search": {
      const mod = loadModalModuleSync("globalSearch")
      if (!mod) return false
      const savedSessions = listSavedSessions({ cwd, homeDir, limit: 50 }).map((s) => ({
        id: s.sessionId, title: s.firstPrompt || s.sessionId,
        summary: `${s.turns} turn${s.turns === 1 ? "" : "s"} · ${s.model}`,
        updatedAt: s.updatedAt, turnCount: s.turns
      }))
      const mcpPrompts = mcpManager.listServers()
        .filter((s) => s.status === "connected" && s.prompts && s.prompts.length > 0)
        .flatMap((s) => (s.prompts ?? []).map((p) => ({ server: s.spec.name, name: p.name, description: p.description, arguments: p.arguments })))
      const controller = mod.createGlobalSearchModal({
        commands: session ? session.getCommandRegistry().listDescriptors().map((d) => ({ name: d.name, description: d.description, argsHint: d.argumentHint })) : [],
        files: deps.getWorkspaceFiles?.() ?? [], sessions: savedSessions,
        skills: session?.getSkills() ?? [], mcpPrompts, initialQuery: modalOpts.args ?? "",
        onSelect: (item) => {
          if (item.category === "commands") deps.onInsertPrompt?.(`/${item.title.replace(/^\/+/, "")}`, false)
          else if (item.category === "files") deps.onInsertPrompt?.(`@${item.title.replace(/^@+/, "")} `, false)
          else if (item.category === "skills" || item.category === "mcp") deps.onInsertPrompt?.(`/${item.title.replace(/^\/+/, "")} `, false)
          else if (item.category === "sessions") deps.onInsertPrompt?.(`/resume ${item.id}`, true)
        },
        onChange: redraw, onClose: redraw
      })
      const descriptor = controller.toOverlayDescriptor()
      pushWithRedraw(descriptor, (r, c, th) => {
        c.add(mod.renderGlobalSearchModal(r, descriptor.getState(), th))
      })
      return true
    }

    case "history-search": {
      const mod = loadModalModuleSync("historySearch")
      if (!mod) return false
      const controller = mod.createHistorySearchModal({
        records: deps.getPromptHistoryRecords?.() ?? [], initialQuery: modalOpts.args ?? "",
        onAccept: (res) => deps.onInsertPrompt?.(res.text, res.acceptMode === "submit", res.entry.pastedContents),
        onChange: redraw, onClose: redraw
      })
      const descriptor = controller.toOverlayDescriptor()
      pushWithRedraw(descriptor, (r, c, th) => {
        c.add(mod.renderHistorySearchModal(r, descriptor.getState(), th))
      })
      return true
    }

    case "theme":
      deps.onOpenThemePicker?.()
      return Boolean(deps.onOpenThemePicker)

    case "output-style": {
      if (deps.onOpenOutputStylePicker) { deps.onOpenOutputStylePicker(); return true }
      const styles = session?.getOutputStyles() ?? []
      const activeStyle = session?.getActiveOutputStyle() ?? "default"
      const { descriptor, customRender } = createSearchablePickerModalDescriptor<string>({
        id: "output-style-picker", title: "Output Style", initialSelectedId: activeStyle,
        items: styles.map((s) => ({
          id: s.name, title: s.name, subtitle: s.description || "Output style", badge: s.source,
          active: s.name.toLowerCase() === activeStyle.toLowerCase(),
          previewLines: [s.description || `Output style '${s.name}'`, ...(s.instructions ? s.instructions.split(/\r?\n/).slice(0, 5) : [])],
          searchText: `${s.name} ${s.description} ${s.source}`, payload: s.name
        })),
        onSelect: (chosenName) => {
          if (session) { deps.onNotice?.(session.setOutputStyle(chosenName).message); deps.onUpdateChrome?.() }
          redraw()
        },
        onCancel: redraw, onChange: redraw
      })
      pushWithRedraw(descriptor, customRender)
      return true
    }

    case "color": {
      if (deps.onOpenColorPicker) { deps.onOpenColorPicker(); return true }
      const currentColor = session?.getSessionColor() ?? "default"
      const { descriptor, customRender } = createSearchablePickerModalDescriptor<SessionAccentColor>({
        id: "session-color-picker", title: "Session Accent Color", initialSelectedId: currentColor,
        items: ALLOWED_SESSION_COLORS.map((colorName) => ({
          id: colorName, title: colorName,
          subtitle: colorName === "default" ? "Default Psionic composer border" : `Tint composer border with ${colorName} accent`,
          active: colorName === currentColor,
          previewLines: [
            `Session accent color: ${colorName}`,
            colorName === "default" ? "Uses standard Psionic theme prompt border." : "Highlights the composer border to distinguish parallel terminal sessions."
          ],
          searchText: `color ${colorName} accent border`, payload: colorName
        })),
        onSelect: (chosenColor) => {
          session?.setSessionColor(chosenColor)
          deps.onNotice?.(`Session accent color switched to '${chosenColor}'.`)
          deps.onUpdateChrome?.()
          redraw()
        },
        onCancel: redraw, onChange: redraw
      })
      pushWithRedraw(descriptor, customRender)
      return true
    }

    case "rewind":
      deps.onOpenRewindModal?.()
      return Boolean(deps.onOpenRewindModal)

    case "analysis": {
      const mod = loadModalModuleSync("analysis")
      if (!mod) return false
      const daemonSessionId =
        session?.getDaemonSessionId?.() ?? String(session?.getSessionId() ?? "active")
      const clientOpts = { homeDir: deps.getHomeDir?.() }
      let unsubAnalysis: (() => void) | undefined
      const { controller, descriptor } = mod.createAnalysisModalDescriptor({
        sessionId: daemonSessionId,
        initialReport: session?.getLatestAnalysisReport?.(),
        actions: {
          refresh: () => fetchSessionAnalysis(daemonSessionId, clientOpts),
          runCritique: (model) => runSessionAnalysisCritique(daemonSessionId, model, clientOpts),
          toggleEnabled: (enabled) =>
            updateSessionAnalysisConfig(daemonSessionId, { enabled }, clientOpts),
          setModel: (model) =>
            updateSessionAnalysisConfig(daemonSessionId, { enabled: true, model }, clientOpts),
          pinGolden: () => pinSessionGoldenTrace(daemonSessionId, undefined, clientOpts),
          markFucked: () => markSessionFuckedRun(daemonSessionId, undefined, clientOpts),
          createFixSession: () => createSessionAnalysisFix(daemonSessionId, clientOpts),
          fileIssue: () => fileSessionAnalysisIssue(daemonSessionId, clientOpts)
        },
        onChange: () => {
          deps.onUpdateChrome?.()
          redraw()
        },
        onClose: () => {
          unsubAnalysis?.()
          unsubAnalysis = undefined
          redraw()
        }
      })
      unsubAnalysis = session?.subscribeAnalysis?.((nextReport) => {
        controller.applyExternalReport(nextReport)
      })
      void fetchSessionAnalysis(daemonSessionId, clientOpts).then((res) => {
        if (res.ok && res.report) {
          controller.applyExternalReport(res.report)
        }
      })
      pushWithRedraw(descriptor)
      return true
    }

    case "bypass-permissions":
    case "invalid-settings":
    case "mcp-multiselect":
    case "worktree-exit":
      return openSafetyGuard(id, modalOpts.payload)

    default:
      return false
  }
}

/** Pure, testable Wave 3 modal dispatcher with lazy `await import(...)` modal loading. */
export function createWave3ModalDispatcher(deps: Wave3ModalDispatcherDeps): Wave3ModalDispatcher {
  const effectRunner = deps.effectRunner ?? createUiEffectRunner()
  const redraw = (): void => { deps.onRedraw?.() }
  const vp = (r: CliRenderer) => ({ viewportWidth: Math.max(40, r.width - 4), viewportHeight: Math.max(8, r.height - 6) })

  const pushWithRedraw = <TState, TResult>(
    descriptor: ModalOverlayDescriptor<TState, TResult>,
    customRender?: ModalCustomRenderer | undefined
  ): void => {
    deps.modalCoordinator.pushDescriptor(descriptor, customRender)
    redraw()
  }

  const openSafetyGuardAsync: Wave3ModalDispatcher["openSafetyGuardAsync"] = async (guard, payload) => {
    const mod = await loadModalModule("safetyGuards")
    return mountSafetyGuardWithMod({ deps, redraw, pushWithRedraw }, mod, guard, payload)
  }

  let pendingProxySeq = 0
  const pushPendingLazyModal = (
    id: string,
    priority: "modal" | "blocking",
    loadAndMount: () => Promise<boolean>
  ): void => {
    const pendingId = `lazy-pending-${id}-${++pendingProxySeq}`
    const bufferedKeys: Array<ModalKeyInput> = []
    let cancelled = false
    const placeholder: ModalOverlayDescriptor<{ readonly loading: true }, undefined> = {
      id: pendingId,
      kind: id,
      title: id,
      priority,
      dismissible: priority !== "blocking",
      getState: () => ({ loading: true }),
      handleKey: (key) => {
        if (key.name === "escape" && priority !== "blocking") {
          cancelled = true
          return { handled: true, close: true, result: undefined }
        }
        bufferedKeys.push(key)
        return { handled: true }
      }
    }
    pushWithRedraw(placeholder)
    void loadAndMount().then(() => {
      if (cancelled) {
        deps.modalCoordinator.stack.closeById(pendingId)
        return
      }
      deps.modalCoordinator.stack.closeById(pendingId)
      for (const buffered of bufferedKeys) {
        deps.modalCoordinator.dispatchKey(buffered)
      }
      redraw()
    })
  }

  const openSafetyGuard: Wave3ModalDispatcher["openSafetyGuard"] = (guard: SafetyGuardId, payload?: unknown) => {
    const mod = loadModalModuleSync("safetyGuards")
    if (mod) return mountSafetyGuardWithMod({ deps, redraw, pushWithRedraw }, mod, guard, payload)
    pushPendingLazyModal(guard, "blocking", () => openSafetyGuardAsync(guard, payload))
    return true
  }

  const mountLoadedModal = (id: string, modalOpts: OpenModalOptions): boolean => {
    const helpers: Wave3MountHelpers = {
      deps,
      effectRunner,
      redraw,
      vp,
      pushWithRedraw,
      openModal,
      openSafetyGuard,
      remountLoadedModal: mountLoadedModal
    }
    const coreHandled = mountCoreWave3Modal(helpers, id, modalOpts)
    if (coreHandled !== undefined) return coreHandled
    return mountExtensionWave3Modal(helpers, id, modalOpts)
  }

  const openModalAsync: Wave3ModalDispatcher["openModalAsync"] = async (rawModalId, modalOpts = {}) => {
    const id = rawModalId.trim().toLowerCase()
    if (
      id === "bypass-permissions" ||
      id === "invalid-settings" ||
      id === "mcp-multiselect" ||
      id === "worktree-exit"
    ) {
      return openSafetyGuardAsync(id, modalOpts.payload)
    }
    if (id === "models" || id === "model-upgrade") {
      await loadModalModule(id === "models" ? "modelsManager" : "modelUpgrade")
      const mgr = await import("../../chat/modelManager.ts")
      const snap =
        (modalOpts.payload as import("../../chat/modelManager.ts").LocalModelsCatalogSnapshot | undefined) ??
        (await mgr.inspectLocalModelsCatalog({
          homeDir: deps.getHomeDir?.(),
          activeModelId: deps.getSession()?.getEndpoint().model
        }))
      return mountLoadedModal(id, { ...modalOpts, payload: snap })
    }
    const lazyKey = modalIdToLazyKey(id)
    if (lazyKey) {
      await loadModalModule(lazyKey)
    }
    return mountLoadedModal(id, modalOpts)
  }

  const openModal: Wave3ModalDispatcher["openModal"] = (rawModalId, modalOpts = {}) => {
    const id = rawModalId.trim().toLowerCase()
    const mounted = mountLoadedModal(id, modalOpts)
    if (mounted) return true
    const lazyKey = modalIdToLazyKey(id)
    if (lazyKey) {
      const priority = lazyKey === "safetyGuards" ? "blocking" : "modal"
      pushPendingLazyModal(id, priority, () => openModalAsync(id, modalOpts))
      return true
    }
    return false
  }

  return { openModal, openModalAsync, openSafetyGuard, openSafetyGuardAsync }
}

export async function promptTrustDialog(options: {
  readonly modalCoordinator: ChatAppModalCoordinator
  readonly cwd: string
  readonly canonicalPath: string
  readonly artifacts: Parameters<typeof createTrustDialogDescriptor>[0]["artifacts"]
}): Promise<TrustDialogResult | undefined> {
  const mod = await loadModalModule("trustDialog")
  return new Promise<TrustDialogResult | undefined>((resolve) => {
    let settled = false
    const { descriptor } = mod.createTrustDialogDescriptor({
      cwd: options.cwd, canonicalPath: options.canonicalPath, artifacts: options.artifacts, allowSafeMode: true,
      onResolve: (result) => { if (!settled) { settled = true; resolve(result) } }
    })
    options.modalCoordinator.pushDescriptor(descriptor, (r, c, th) =>
      mod.renderTrustDialog(r, c, th, descriptor.getState())
    )
  })
}

export async function promptQuestionModal(options: {
  readonly modalCoordinator: ChatAppModalCoordinator
  readonly request: AskUserQuestionRequest
  readonly previewViewportLines: number
  readonly onOpenInEditor: (currentText: string) => Promise<string | undefined>
  readonly onChange: () => void
  readonly onFocusInput: () => void
}): Promise<AskUserQuestionResponse> {
  const mod = await loadModalModule("question")
  return new Promise<AskUserQuestionResponse>((resolve) => {
    let settled = false
    const { descriptor } = mod.createQuestionModalDescriptor({
      request: options.request, previewViewportLines: options.previewViewportLines,
      onOpenInEditor: options.onOpenInEditor, onChange: options.onChange,
      onResolve: (response) => {
        if (settled) return
        settled = true
        options.onFocusInput()
        resolve(response)
      }
    })
    options.modalCoordinator.pushDescriptor(descriptor, (r, c, th) =>
      mod.renderQuestionModal(r, c, th, descriptor.getState())
    )
  })
}
