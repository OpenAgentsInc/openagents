// Firm reason: 6 (Native macOS DesktopBridge RPC router binding shared @effect/ui frontend to CoderStore, CoderWorker, CoderDaemonClient, LocalModelStore/Psionic, ChatWorktree, AgentSettings, and MacAccount; GitHub #14167).
import AppKit
import Foundation

private struct DesktopBridgeError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

/// Active local agent worker run managed on behalf of one chat session in DesktopWebWindow.
private final class DesktopLocalRun {
    let sessionId: String
    let worker = CoderWorker()
    var workerSession = "oa-desktop-" + UUID().uuidString.lowercased()
    var folder: URL
    var worktree: ChatWorktree?
    var model: String = "google/gemini-4-neon"
    var gated: Bool = false
    var running: Bool = false
    var starting: Bool = false
    var startGen: Int = 0
    var stopGen: UInt64 = 0
    var phase: String? = nil
    var phaseDetail: String? = nil
    var liveLines: [String] = []
    var pendingTurnAsk: String = ""
    var accumulatedReply: String = ""
    var accumulatedThought: String = ""
    var accumulatedCmds: [[String: Any]] = []

    init(sessionId: String, folder: URL) {
        self.sessionId = sessionId
        self.folder = folder
    }

    func resetTurnAccumulators(ask: String) {
        pendingTurnAsk = ask
        accumulatedReply = ""
        accumulatedThought = ""
        accumulatedCmds = []
    }
}

/// Native host implementation of `oa.desktop.bridge.v1` powering the shared `@effect/ui` frontend
/// inside macOS `OpenAgents.app`.
final class DesktopBridgeHost {
    weak var ownerWindow: DesktopWebWindow?
    var onPushEvent: ((String, [String: Any]) -> Void)?
    var onUpdateDockBadge: ((Int) -> Void)?

    private let store = CoderStore()
    private let daemonClient = CoderDaemonClient()
    private var folder: URL = FileManager.default.homeDirectoryForCurrentUser
    private var activeRuns: [String: DesktopLocalRun] = [:]
    private var psionicObserver: NSObjectProtocol?
    private let bgQueue = DispatchQueue(label: "openagents.desktop.bridge.bg", qos: .userInitiated)
    private var pickingFolder = false

    // Native macOS Voice Dictation & Bi-Directional Duplex engines (#14177)
    private let voiceController = CoderVoiceController()
    private let speechSynth = CoderSpeechSynthesizer()
    private var voiceState: String = "off"
    private var voiceDuplexActive: Bool = false
    private var voicePartial: String = ""
    private var voiceError: String? = nil
    private var voiceAutoSpeak: Bool = UserDefaults.standard.bool(forKey: "voice.autoSpeak")
    private var voiceSpeechRate: Double = UserDefaults.standard.object(forKey: "voice.speechRate") as? Double ?? 1.0
    private var voiceVadSilenceMs: Int = UserDefaults.standard.object(forKey: "voice.vadSilenceCommitMs") as? Int ?? 1200
    private var voiceVadTimer: DispatchWorkItem?
    private var lastVoiceStreamItemId: String = ""
    private var lastVoiceStreamConsumed: Int = 0
    private var bargeInFrames: Int = 0

    var runningCount: Int {
        activeRuns.values.filter { $0.running || $0.starting }.count
    }

    var runsOutliveQuit: Bool {
        CoderWorker.daemon?.ownsRuns == true
    }

    func start() {
        AgentInstructions.seed()
        _ = WorkerVersionSync.syncAll(from: Bundle.main.bundleURL, socketPath: daemonClient.socketPath)
        CoderWorker.daemon = daemonClient
        bgQueue.async { [weak self] in
            self?.daemonClient.ensureDaemon()
        }

        // Restore working folder from --folder arg or persisted UserDefaults.
        var isDir: ObjCBool = false
        if let at = CommandLine.arguments.firstIndex(of: "--folder"),
           at + 1 < CommandLine.arguments.count,
           FileManager.default.fileExists(atPath: CommandLine.arguments[at + 1], isDirectory: &isDir),
           isDir.boolValue {
            folder = URL(fileURLWithPath: CommandLine.arguments[at + 1], isDirectory: true).standardizedFileURL
        } else if let saved = UserDefaults.standard.string(forKey: "folder"),
                  FileManager.default.fileExists(atPath: saved, isDirectory: &isDir),
                  isDir.boolValue {
            folder = URL(fileURLWithPath: saved, isDirectory: true).standardizedFileURL
        }

        psionicObserver = NotificationCenter.default.addObserver(
            forName: LocalModelServer.stateChangedNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.onPushEvent?("psionic.updated", [:])
        }

        setupNativeVoiceBridge()
        SessionControlBus.shared.attach(bridgeHost: self)
        SessionControlBus.shared.start()
    }

    func retire() {
        teardownNativeVoiceBridge()
        if let obs = psionicObserver {
            NotificationCenter.default.removeObserver(obs)
            psionicObserver = nil
        }
        for run in activeRuns.values {
            if runsOutliveQuit && run.worker.isDaemonRun {
                run.worker.gone = nil
                run.worker.line = nil
                run.worker.detach()
            } else {
                run.worker.gone = nil
                run.worker.line = nil
                run.worker.stop()
            }
        }
        activeRuns.removeAll()
    }

    func setFolder(_ url: URL, persist: Bool) {
        let std = url.standardizedFileURL
        folder = std
        if persist {
            UserDefaults.standard.set(std.path, forKey: "folder")
        }
        onPushEvent?("workspace.folderChanged", [
            "folder": std.path,
            "branch": ChatWorktree.shown(CoderWindow.gitBranch(std))
        ])
    }

    func presentFolderPicker(completion: @escaping ([String: Any]) -> Void) {
        DispatchQueue.main.async { [weak self] in
            guard let self, let win = self.ownerWindow?.window else {
                completion(["cancelled": true])
                return
            }
            if self.pickingFolder || win.attachedSheet != nil {
                completion(["cancelled": true])
                return
            }
            self.pickingFolder = true
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.allowsMultipleSelection = false
            panel.canCreateDirectories = true
            var isDir: ObjCBool = false
            if FileManager.default.fileExists(atPath: self.folder.path, isDirectory: &isDir), isDir.boolValue {
                panel.directoryURL = self.folder
            } else {
                panel.directoryURL = FileManager.default.homeDirectoryForCurrentUser
            }
            panel.prompt = "Choose"
            panel.message = "Choose the working folder for local coding agents."
            panel.beginSheetModal(for: win) { [weak self] resp in
                guard let self else { return }
                self.pickingFolder = false
                if resp == .OK, let url = panel.url {
                    self.setFolder(url, persist: true)
                    let branch = ChatWorktree.shown(CoderWindow.gitBranch(url))
                    completion(["cancelled": false, "folder": url.path, "branch": branch])
                } else {
                    completion(["cancelled": true])
                }
            }
        }
    }

    func stopAllRuns() {
        for sid in Array(activeRuns.keys) {
            stopRun(sessionId: sid)
        }
    }

    func submitQuickAccessPrompt(_ prompt: String) {
        let clean = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        let newId = UUID().uuidString.lowercased()
        let title = CoderStore.cleanTitle(clean)
        store.keep(id: newId, title: title, folder: folder.path, text: "{\"v\":1,\"model\":\"google/gemini-4-neon\",\"turns\":[]}")
        onPushEvent?("sessions.updated", ["sessionId": newId])
        startTurn(sessionId: newId, task: clean, model: "google/gemini-4-neon", effort: "low", gated: false, mode: "auto")
    }

    // MARK: - Main RPC Router

    private var didLogHydration = false

    func handleRPC(
        method: String,
        params: [String: Any],
        isFullscreen: Bool,
        completion: @escaping (Result<Any, Error>) -> Void
    ) {
        switch method {
        case "app.logError":
            let msg = (params["message"] as? String) ?? "unknown"
            let file = (params["filename"] as? String) ?? ""
            let line = (params["lineno"] as? Int) ?? 0
            NSLog("OpenAgents WebUI JS error: %@ (%@:%d)", msg, file, line)
            completion(.success(["ok": true]))

        case "app.getState":
            if !didLogHydration {
                didLogHydration = true
                NSLog("OpenAgents DesktopBridge: WebUI hydrated (app.getState ok, folder=%@, chats=%d)", folder.path, store.orderedList.count)
            }
            completion(.success(buildHostState(isFullscreen: isFullscreen)))

        case "window.action":
            let action = (params["action"] as? String) ?? ""
            switch action {
            case "start-drag":
                ownerWindow?.performStartWindowDrag()
            case "double-click-titlebar":
                ownerWindow?.performTitlebarDoubleClick()
            case "check-updates":
                NSWorkspace.shared.open(URL(string: "https://openagents.com")!)
            default:
                break
            }
            completion(.success(["ok": true]))

        case "account.getStatus":
            completion(.success(buildAccountStatus()))

        case "account.oauthLogin":
            let provider = (params["provider"] as? String) ?? "GoogleOAuth"
            let emailHint = (params["emailHint"] as? String) ?? ""
            Task { @MainActor in
                let res = await MacAccount.shared.performWebUIOAuthLogin(provider: provider, emailHint: emailHint)
                self.onPushEvent?("account.changed", [:])
                completion(.success(res))
            }

        case "account.magicStart":
            let email = (params["email"] as? String) ?? ""
            Task { @MainActor in
                let res = await MacAccount.shared.performWebUIMagicStart(email: email)
                completion(.success(res))
            }

        case "account.magicVerify":
            let email = (params["email"] as? String) ?? ""
            let code = (params["code"] as? String) ?? ""
            Task { @MainActor in
                let res = await MacAccount.shared.performWebUIMagicVerify(email: email, code: code)
                self.onPushEvent?("account.changed", [:])
                completion(.success(res))
            }

        case "account.selectOrg":
            let pending = (params["pending"] as? String) ?? ""
            let organizationId = (params["organizationId"] as? String) ?? ""
            Task { @MainActor in
                let res = await MacAccount.shared.performWebUISelectOrg(pending: pending, organizationId: organizationId)
                self.onPushEvent?("account.changed", [:])
                completion(.success(res))
            }

        case "account.action":
            let action = (params["action"] as? String) ?? ""
            switch action {
            case "login":
                ownerWindow?.openLogin()
                completion(.success(["ok": true]))
            case "logout":
                Task.detached {
                    await MacAccount.shared.logout()
                    DispatchQueue.main.async {
                        self.onPushEvent?("account.changed", [:])
                        completion(.success(["ok": true]))
                    }
                }
            case "switch-org":
                Task { @MainActor in
                    await MacAccount.shared.switchOrganization()
                    self.onPushEvent?("account.changed", [:])
                    completion(.success(["ok": true]))
                }
            default:
                completion(.success(["ok": true]))
            }

        case "sessions.list":
            completion(.success(["conversations": buildConversationList()]))

        case "sessions.get":
            let sid = (params["sessionId"] as? String) ?? ""
            completion(.success(buildSessionPayload(sessionId: sid)))

        case "sessions.create":
            let id = UUID().uuidString.lowercased()
            let title = (params["title"] as? String) ?? ""
            let initialJSON = "{\"v\":1,\"model\":\"google/gemini-4-neon\",\"turns\":[]}"
            store.keep(id: id, title: title.isEmpty ? "New chat" : title, folder: folder.path, text: initialJSON)
            onPushEvent?("sessions.updated", ["sessionId": id])
            completion(.success(["id": id, "title": title]))

        case "sessions.updateMeta":
            let id = (params["id"] as? String) ?? ""
            if let title = params["title"] as? String, !title.isEmpty {
                store.rename(id, to: title)
            }
            if let pinned = params["pinned"] as? Bool {
                if store.isPinned(id) != pinned {
                    store.togglePin(id)
                }
            }
            if let archived = params["archived"] as? Bool {
                store.setArchived(id, archived)
            }
            onPushEvent?("sessions.updated", ["sessionId": id])
            completion(.success(["ok": true]))

        case "runs.startTurn":
            let sid = (params["sessionId"] as? String) ?? ""
            let task = (params["task"] as? String) ?? ""
            let rawAttachments = (params["attachments"] as? [[String: Any]]) ?? []
            let model = (params["model"] as? String) ?? "google/gemini-4-neon"
            let effort = (params["effort"] as? String) ?? "low"
            let gated = (params["gated"] as? Bool) ?? false
            let mode = (params["mode"] as? String) ?? (gated ? "ask" : "auto")
            guard !sid.isEmpty, (!task.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !rawAttachments.isEmpty) else {
                completion(.failure(DesktopBridgeError(message: "Missing sessionId or task")))
                return
            }
            startTurn(sessionId: sid, task: task, attachments: rawAttachments, model: model, effort: effort, gated: gated, mode: mode)
            completion(.success(["ok": true]))

        case "runs.steer":
            let sid = (params["sessionId"] as? String) ?? ""
            let steer = (params["steer"] as? String) ?? ""
            let turn = (params["turn"] as? Int) ?? 1
            steerRun(sessionId: sid, text: steer, turn: turn)
            completion(.success(["ok": true]))

        case "runs.stop":
            let sid = (params["sessionId"] as? String) ?? ""
            stopRun(sessionId: sid)
            completion(.success(["ok": true]))

        case "runs.answerPermit":
            let sid = (params["sessionId"] as? String) ?? ""
            let ticket = (params["ticket"] as? Int) ?? 0
            let answer = (params["answer"] as? Bool) ?? false
            let option = params["option"] as? String
            let why = params["why"] as? String
            answerPermit(sessionId: sid, ticket: ticket, answer: answer, option: option, why: why)
            completion(.success(["ok": true]))

        case "runs.stopDaemonRun":
            let runId = (params["runId"] as? String) ?? ""
            if !runId.isEmpty {
                CoderWorker.daemon?.stopRun(runId) { [weak self] in
                    self?.onPushEvent?("runs.listChanged", [:])
                }
            }
            completion(.success(["ok": true]))

        case "psionic.getCatalog":
            completion(.success(buildPsionicCatalog()))

        case "psionic.selectVariant":
            let variantId = (params["variantId"] as? String) ?? ""
            if LocalModelStore.setActiveVariant(variantId) {
                LocalModelServer.shared.restartForVariantChange()
                onPushEvent?("psionic.updated", [:])
                completion(.success(["ok": true]))
            } else {
                completion(.failure(DesktopBridgeError(message: "Could not switch local model variant while downloading or verifying.")))
            }

        case "psionic.action":
            handlePsionicAction(params: params, completion: completion)

        case "providers.getAgentsState":
            bgQueue.async { [weak self] in
                guard let self else { return }
                let state = self.buildLocalAgentsState()
                DispatchQueue.main.async { completion(.success(state)) }
            }

        case "providers.saveSettings":
            if let perm = params["permissionMode"] as? Int { AgentSettings.permissionMode = perm }
            if let gg = params["gitGuardEnabled"] as? Bool { AgentSettings.gitGuard = gg }
            if let ext = params["allowLocalHarnesses"] as? Bool { AgentSettings.allowLocalHarnesses = ext }
            if let eff = params["effort"] as? Int { AgentSettings.effort = eff }
            onPushEvent?("runs.listChanged", [:])
            completion(.success(["ok": true]))

        case "workspace.pickFolder":
            presentFolderPicker { res in completion(.success(res)) }

        case "workspace.setWorktreeMode":
            let enabled = (params["enabled"] as? Bool) ?? false
            ChatWorktree.enabled = enabled
            onPushEvent?("workspace.folderChanged", ["worktreeEnabled": enabled])
            completion(.success(["ok": true]))

        case "workspace.tree":
            let relDir = (params["dir"] as? String) ?? ""
            bgQueue.async { [weak self] in
                guard let self else { return }
                let payload = self.readWorkspaceTree(relDir: relDir)
                DispatchQueue.main.async { completion(.success(payload)) }
            }

        case "workspace.file":
            let relPath = (params["path"] as? String) ?? ""
            bgQueue.async { [weak self] in
                guard let self else { return }
                let result = self.readWorkspaceFile(relPath: relPath)
                DispatchQueue.main.async { completion(result) }
            }

        case "workspace.diff":
            bgQueue.async { [weak self] in
                guard let self else { return }
                let payload = self.readWorkspaceDiff()
                DispatchQueue.main.async { completion(.success(payload)) }
            }

        case "voice.getState":
            completion(.success(buildVoiceStatePayload()))

        case "voice.startDictation":
            startVoiceDictation()
            completion(.success(buildVoiceStatePayload()))

        case "voice.stopDictation":
            stopVoiceDictation()
            completion(.success(buildVoiceStatePayload()))

        case "voice.startDuplex":
            if let rate = params["speechRate"] as? Double {
                voiceSpeechRate = max(0.65, min(1.8, rate))
                speechSynth.setRateMultiplier(voiceSpeechRate)
            }
            if let vadMs = params["vadSilenceCommitMs"] as? Int {
                voiceVadSilenceMs = max(400, min(3500, vadMs))
            }
            startVoiceDuplex()
            completion(.success(buildVoiceStatePayload()))

        case "voice.stopDuplex":
            stopVoiceDuplex()
            completion(.success(buildVoiceStatePayload()))

        case "voice.speakText":
            let text = (params["text"] as? String) ?? ""
            let rate = (params["rate"] as? Double) ?? voiceSpeechRate
            speakVoiceText(text, rateMultiplier: rate)
            completion(.success(["ok": true]))

        case "voice.feedAssistantStream":
            let itemId = (params["itemId"] as? String) ?? ""
            let fullText = (params["fullText"] as? String) ?? ""
            let complete = (params["complete"] as? Bool) ?? false
            feedVoiceAssistantStream(itemId: itemId, fullText: fullText, complete: complete)
            completion(.success(["ok": true]))

        case "voice.stopSpeaking":
            stopVoiceSpeaking()
            completion(.success(buildVoiceStatePayload()))

        case "voice.saveSettings":
            if let auto = params["autoSpeak"] as? Bool {
                voiceAutoSpeak = auto
                UserDefaults.standard.set(auto, forKey: "voice.autoSpeak")
            }
            if let rate = params["speechRate"] as? Double {
                voiceSpeechRate = max(0.65, min(1.8, rate))
                UserDefaults.standard.set(voiceSpeechRate, forKey: "voice.speechRate")
                speechSynth.setRateMultiplier(voiceSpeechRate)
            }
            if let vadMs = params["vadSilenceCommitMs"] as? Int {
                voiceVadSilenceMs = max(400, min(3500, vadMs))
                UserDefaults.standard.set(voiceVadSilenceMs, forKey: "voice.vadSilenceCommitMs")
            }
            completion(.success(buildVoiceStatePayload()))

        case "usage.getSummary", "usage.refresh":
            let active = runningCount
            let fetchCloud = (method == "usage.refresh") || MacAccount.shared.store.load() != nil
            bgQueue.async { [weak self] in
                let summary = DesktopUsageService.buildSummary(activeRuns: active, includeCloudFetch: fetchCloud)
                DispatchQueue.main.async {
                    if method == "usage.refresh" {
                        self?.onPushEvent?("usage.updated", [:])
                    }
                    completion(.success(summary))
                }
            }

        case "sessions.introspectList":
            let kind = ((params["kind"] as? String) ?? "all").lowercased()
            bgQueue.async {
                let res = SessionControlBus.shared.listSessions(kindFilter: kind)
                DispatchQueue.main.async { completion(.success(res)) }
            }

        case "sessions.introspectRead":
            let sid = (params["sessionId"] as? String) ?? (params["session_id"] as? String) ?? ""
            let tail = (params["tail"] as? Int) ?? 200
            bgQueue.async {
                let (_, body) = SessionControlBus.shared.readSession(sessionId: sid, tail: tail)
                DispatchQueue.main.async { completion(.success(body)) }
            }

        case "sessions.introspectSend":
            let sid = (params["sessionId"] as? String) ?? (params["session_id"] as? String) ?? ""
            let prompt = (params["prompt"] as? String) ?? ""
            let mode = (params["mode"] as? String) ?? "prompt"
            let submit = (params["submit"] as? Bool) ?? true
            bgQueue.async {
                let (_, body) = SessionControlBus.shared.sendToSession(sessionId: sid, prompt: prompt, mode: mode, submit: submit)
                DispatchQueue.main.async { completion(.success(body)) }
            }

        case "sessions.introspectSpawn":
            let prompt = (params["prompt"] as? String) ?? ""
            let title = (params["title"] as? String) ?? ""
            let cwd = (params["cwd"] as? String) ?? ""
            let harness = (params["harness"] as? String) ?? "openagents"
            bgQueue.async {
                let (_, body) = SessionControlBus.shared.spawnSession(prompt: prompt, title: title, cwd: cwd, harness: harness)
                DispatchQueue.main.async { completion(.success(body)) }
            }

        case "sessions.introspectStop":
            let sid = (params["sessionId"] as? String) ?? (params["session_id"] as? String) ?? ""
            bgQueue.async {
                let (_, body) = SessionControlBus.shared.stopSession(sessionId: sid)
                DispatchQueue.main.async { completion(.success(body)) }
            }

        case "vault.getSummary":
            let fullAuto = AgentSettings.permissionMode == 0
            bgQueue.async {
                let body = VaultService.shared.getSummary(fullAutoEnabled: fullAuto)
                DispatchQueue.main.async { completion(.success(body)) }
            }

        case "vault.upsertEntry":
            let fullAuto = AgentSettings.permissionMode == 0
            let id = params["id"] as? String
            let category = (params["category"] as? String) ?? "tokens"
            let key = (params["key"] as? String) ?? ""
            let label = (params["label"] as? String) ?? key
            let value = (params["value"] as? String) ?? ""
            let secret = (params["secret"] as? Bool) ?? (category != "identity")
            bgQueue.async {
                let body = VaultService.shared.upsertEntry(
                    id: id,
                    category: category,
                    key: key,
                    label: label,
                    value: value,
                    secret: secret,
                    fullAutoEnabled: fullAuto
                )
                DispatchQueue.main.async {
                    self.onPushEvent?("vault.updated", [:])
                    completion(.success(body))
                }
            }

        case "vault.deleteEntry":
            let fullAuto = AgentSettings.permissionMode == 0
            let id = (params["id"] as? String) ?? ""
            bgQueue.async {
                let body = VaultService.shared.deleteEntry(id: id, fullAutoEnabled: fullAuto)
                DispatchQueue.main.async {
                    self.onPushEvent?("vault.updated", [:])
                    completion(.success(body))
                }
            }

        case "settings.setFullAuto":
            let enabled = (params["enabled"] as? Bool) ?? true
            AgentSettings.permissionMode = enabled ? 0 : 1
            onPushEvent?("runs.listChanged", [:])
            onPushEvent?("vault.updated", ["fullAutoEnabled": enabled])
            completion(.success(["ok": true, "fullAutoEnabled": enabled, "permissionMode": AgentSettings.permissionMode]))

        case "scheduled.list":
            bgQueue.async { [weak self] in
                guard let self else { return }
                let payload = self.buildScheduledTasksList()
                DispatchQueue.main.async { completion(.success(payload)) }
            }

        case "scheduled.create":
            let name = (params["name"] as? String) ?? ""
            let cron = (params["cron"] as? String) ?? ""
            let taskFolder = (params["folder"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? folder.path
            let prompt = (params["prompt"] as? String) ?? ""
            let model = (params["model"] as? String) ?? ""
            let enabled = (params["enabled"] as? Bool) ?? true
            let misfireWindowMin = (params["misfireWindowMin"] as? Int) ?? (params["misfire_window_min"] as? Int) ?? 15
            let tzOffsetMin = (params["tzOffsetMin"] as? Int) ?? (params["tz_offset_min"] as? Int) ?? (TimeZone.current.secondsFromGMT() / 60)
            let overlapPolicy = (params["overlapPolicy"] as? String) ?? (params["overlap_policy"] as? String) ?? "skip_if_running"
            let explicitId = params["id"] as? String
            guard let created = ScheduledTaskManager.shared.createTask(
                id: explicitId,
                name: name,
                cron: cron,
                folder: taskFolder,
                prompt: prompt,
                model: model,
                enabled: enabled,
                misfireWindowMin: misfireWindowMin,
                tzOffsetMin: tzOffsetMin,
                overlapPolicy: overlapPolicy
            ) else {
                completion(.failure(DesktopBridgeError(message: "Invalid 5-field cron expression or empty prompt.")))
                return
            }
            bgQueue.async { [weak self] in _ = self?.daemonClient.ensureDaemon() }
            onPushEvent?("scheduled.updated", ["id": created.id])
            completion(.success(["ok": true, "task": created.toBridgeDict()]))

        case "scheduled.update":
            let id = (params["id"] as? String) ?? ""
            guard !id.isEmpty,
                  let updated = ScheduledTaskManager.shared.updateTask(
                      id: id,
                      name: params["name"] as? String,
                      cron: params["cron"] as? String,
                      folder: params["folder"] as? String,
                      prompt: params["prompt"] as? String,
                      model: params["model"] as? String,
                      enabled: params["enabled"] as? Bool,
                      misfireWindowMin: (params["misfireWindowMin"] as? Int) ?? (params["misfire_window_min"] as? Int),
                      tzOffsetMin: (params["tzOffsetMin"] as? Int) ?? (params["tz_offset_min"] as? Int),
                      overlapPolicy: (params["overlapPolicy"] as? String) ?? (params["overlap_policy"] as? String)
                  ) else {
                completion(.failure(DesktopBridgeError(message: "Scheduled task not found or invalid fields.")))
                return
            }
            onPushEvent?("scheduled.updated", ["id": updated.id])
            completion(.success(["ok": true, "task": updated.toBridgeDict()]))

        case "scheduled.toggle":
            let id = (params["id"] as? String) ?? ""
            let enabled = params["enabled"] as? Bool
            guard !id.isEmpty, let updated = ScheduledTaskManager.shared.toggleTask(id: id, enabled: enabled) else {
                completion(.failure(DesktopBridgeError(message: "Scheduled task not found: \(id)")))
                return
            }
            onPushEvent?("scheduled.updated", ["id": updated.id, "enabled": updated.enabled])
            completion(.success(["ok": true, "task": updated.toBridgeDict()]))

        case "scheduled.delete":
            let id = (params["id"] as? String) ?? ""
            guard !id.isEmpty, ScheduledTaskManager.shared.deleteTask(id: id) else {
                completion(.failure(DesktopBridgeError(message: "Scheduled task not found: \(id)")))
                return
            }
            onPushEvent?("scheduled.updated", ["id": id, "deleted": true])
            completion(.success(["ok": true, "id": id]))

        case "scheduled.runNow":
            let id = (params["id"] as? String) ?? ""
            guard !id.isEmpty, let task = ScheduledTaskManager.shared.loadTasks().first(where: { $0.id == id }) else {
                completion(.failure(DesktopBridgeError(message: "Scheduled task not found: \(id)")))
                return
            }
            triggerScheduledTaskNow(task, completion: completion)

        case "scheduled.history":
            let taskId = params["taskId"] as? String ?? params["id"] as? String
            let limit = (params["limit"] as? Int) ?? 100
            bgQueue.async {
                let receipts = ScheduledTaskManager.shared.loadReceipts(taskID: taskId, limit: limit)
                DispatchQueue.main.async {
                    completion(.success([
                        "receipts": receipts.map { $0.toBridgeDict() },
                        "receiptsPath": ScheduledTaskManager.receiptsURL.path
                    ]))
                }
            }

        case "scheduled.setWebhookSecret":
            let secret = (params["secret"] as? String) ?? ""
            ScheduledTaskManager.shared.saveWebhookSecret(secret)
            onPushEvent?("scheduled.updated", [:])
            completion(.success([
                "ok": true,
                "webhookConfigured": !ScheduledTaskManager.shared.loadWebhookSecret().isEmpty
            ]))

        default:
            completion(.failure(DesktopBridgeError(message: "Unknown DesktopBridge method: \(method)")))
        }
    }

    // MARK: - State Builders

    private func buildHostState(isFullscreen: Bool) -> [String: Any] {
        let folderPath = folder.path
        let folderLabel = folder.lastPathComponent.isEmpty ? folderPath : folder.lastPathComponent
        let branch = ChatWorktree.shown(CoderWindow.gitBranch(folder))
        let localReady = LocalModelStore.isSelectable
        let psionicServerStr: String
        switch LocalModelServer.shared.state {
        case .idle: psionicServerStr = "idle"
        case .starting: psionicServerStr = "starting"
        case .ready: psionicServerStr = "ready"
        case .failed: psionicServerStr = "failed"
        }

        var models: [[String: Any]] = [
            [
                "id": "google/gemini-4-neon",
                "label": "Gemini 4 Neon",
                "provider": "OpenAgents",
                "badge": "Default"
            ],
            [
                "id": "google/gemini-4-carbon",
                "label": "Gemini 4 Carbon",
                "provider": "OpenAgents",
                "badge": "Reasoning"
            ],
            [
                "id": "local",
                "label": LocalModelStore.pickerModelLabel,
                "provider": "Psionic Metal",
                "badge": localReady ? "Local" : "Download",
                "local": true
            ]
        ]
        if CoderWorker.hasClaude {
            models.append([
                "id": "claude-sonnet-4-6",
                "label": "Claude Code (Sonnet)",
                "provider": "Anthropic Local",
                "badge": "CLI"
            ])
        }

        return [
            "os": "macos",
            "appVersion": BundleMetadata.currentUpdateIdentifier,
            "fullscreen": isFullscreen,
            "folder": folderPath,
            "folderLabel": folderLabel,
            "gitBranch": branch,
            "gitDirty": false,
            "worktreeEnabled": ChatWorktree.enabled,
            "defaultModel": localReady && !MacAccount.shared.loggedIn ? "local" : "google/gemini-4-neon",
            "activeLocalModelId": LocalModelStore.entry.id,
            "activeLocalModelLabel": LocalModelStore.entry.shortLabel,
            "localModelReady": localReady,
            "psionicServerState": psionicServerStr,
            "runningCount": runningCount,
            "models": models,
            "capabilities": [
                "psionicLocalModels": true,
                "localCodingAgents": true,
                "localFilesystem": true,
                "gitWorktreesAndDiff": true,
                "nativeWindowChrome": true,
                "nativeUpdater": true,
                "cloudSync": true,
                "scheduledTasks": true
            ]
        ]
    }

    private func buildAccountStatus() -> [String: Any] {
        let acct = MacAccount.shared
        let gh = acct.githubStatus
        let ghConnected = gh.lowercased().hasPrefix("connected")
        return [
            "signedIn": acct.loggedIn,
            "email": acct.email.isEmpty ? NSNull() : acct.email,
            "label": acct.email.isEmpty ? (acct.loggedIn ? "OpenAgents Account" : "Local Workspace") : acct.email,
            "orgName": acct.orgName,
            "paidMsat": acct.creditMsat ?? 0,
            "promoMicros": acct.promoMicros,
            "githubConnected": ghConnected,
            "githubLogin": NSNull()
        ]
    }

    private func buildConversationList() -> [[String: Any]] {
        var out: [[String: Any]] = []
        for chat in store.orderedList {
            if chat.archived == true { continue }
            let updatedMs = Int64((chat.updated > 0 ? chat.updated : (chat.created ?? Date().timeIntervalSince1970)) * 1000.0)
            let createdMs = Int64((chat.created ?? chat.updated) * 1000.0)
            let activeRun = activeRuns[chat.id]
            let isRunning = activeRun?.running == true || activeRun?.starting == true
            out.append([
                "id": chat.id,
                "account": "local",
                "revision": 1,
                "title": chat.title,
                "sourceDevice": "mac-desktop",
                "workspace": chat.folder,
                "pinned": chat.pinned != nil,
                "archived": chat.archived ?? false,
                "lastEventId": 1,
                "running": isRunning,
                "createdAtMs": createdMs,
                "updatedAtMs": updatedMs
            ])
        }
        return out
    }

    private func buildSessionPayload(sessionId: String) -> [String: Any] {
        let meta = store.meta(sessionId)
        let rawText = sessionId.isEmpty ? nil : store.text(sessionId)
        let run = activeRuns[sessionId]
        return [
            "sessionId": sessionId,
            "title": meta?.title ?? "",
            "cwd": run?.folder.path ?? meta?.folder ?? folder.path,
            "model": run?.model ?? "google/gemini-4-neon",
            "running": run?.running ?? false,
            "phase": run?.phase ?? NSNull(),
            "phaseDetail": run?.phaseDetail ?? NSNull(),
            "rawChatJson": rawText ?? NSNull(),
            "liveLines": run?.liveLines ?? []
        ]
    }

    private func buildPsionicCatalog() -> [String: Any] {
        let serverStateStr: String
        var serverError: Any = NSNull()
        switch LocalModelServer.shared.state {
        case .idle: serverStateStr = "idle"
        case .starting: serverStateStr = "starting"
        case .ready: serverStateStr = "ready"
        case .failed(let msg):
            serverStateStr = "failed"
            serverError = msg
        }

        let stateStr: String
        switch LocalModelStore.state {
        case .unsupportedHardware: stateStr = "unsupportedHardware"
        case .notInstalled: stateStr = "notInstalled"
        case .downloading: stateStr = "downloading"
        case .paused: stateStr = "paused"
        case .verifying: stateStr = "verifying"
        case .installed: stateStr = "installed"
        }

        let defId = LocalModelStore.defaultVariantId()
        let variants: [[String: Any]] = LocalModelStore.catalog.map { v in
            [
                "id": v.id,
                "name": v.name,
                "shortLabel": v.shortLabel,
                "architecture": v.architecture,
                "quantization": v.quantization,
                "sourceLabel": v.sourceLabel,
                "expectedBytes": v.expectedBytes,
                "minRamGB": v.minRamGB,
                "requiresHFToken": v.requiresHFToken,
                "isCustom": v.isCustom,
                "isLoraOverlay": v.isLoraOverlay,
                "isDefault": v.id == defId,
                "hardwareSupported": LocalModelStore.hardwareSupported(for: v),
                "installed": LocalModelStore.isInstalled(for: v),
                "selectable": LocalModelStore.isSelectable(for: v),
                "hasPartial": LocalModelStore.partialBytes(for: v) > 0,
                "partialBytes": LocalModelStore.partialBytes(for: v),
                "weightsBytes": LocalModelStore.weightsBytes(for: v)
            ]
        }

        return [
            "isAppleSilicon": LocalModelStore.isAppleSilicon,
            "physicalMemoryGB": LocalModelStore.physicalMemoryGB,
            "recommendedContextTokens": LocalModelStore.recommendedContextTokens,
            "availableDiskBytes": LocalModelStore.availableDiskBytes(),
            "totalCacheDiskUsageBytes": LocalModelStore.totalCacheDiskUsageBytes,
            "activeVariantId": LocalModelStore.activeVariantId,
            "state": stateStr,
            "downloadPct": LocalModelStore.downloadPct,
            "verifyPct": LocalModelStore.verifyPct,
            "bytesPerSec": LocalModelStore.bytesPerSec,
            "etaSeconds": LocalModelStore.etaSeconds,
            "statusSummary": LocalModelStore.statusSummary(),
            "serverState": serverStateStr,
            "serverPort": LocalModelServer.shared.currentPort,
            "serverError": serverError,
            "lastError": LocalModelStore.lastError ?? NSNull(),
            "variants": variants
        ]
    }

    private func handlePsionicAction(
        params: [String: Any],
        completion: @escaping (Result<Any, Error>) -> Void
    ) {
        let action = (params["action"] as? String) ?? ""
        if let vid = params["variantId"] as? String, !vid.isEmpty, vid != LocalModelStore.activeVariantId {
            _ = LocalModelStore.setActiveVariant(vid)
        }
        switch action {
        case "download":
            LocalModelStore.startDownload { [weak self] in
                self?.onPushEvent?("psionic.updated", [:])
            }
            completion(.success(["ok": true]))
        case "pause":
            LocalModelStore.pauseDownload { [weak self] in
                self?.onPushEvent?("psionic.updated", [:])
            }
            completion(.success(["ok": true]))
        case "cancel":
            LocalModelStore.cancelDownload { [weak self] in
                self?.onPushEvent?("psionic.updated", [:])
            }
            completion(.success(["ok": true]))
        case "remove":
            LocalModelStore.removeInkling { LocalModelServer.shared.stop() }
            onPushEvent?("psionic.updated", [:])
            completion(.success(["ok": true]))
        case "warmup":
            LocalModelServer.shared.ensureRunning(onLoading: { [weak self] in
                self?.onPushEvent?("psionic.updated", [:])
            }) { [weak self] err in
                self?.onPushEvent?("psionic.updated", [:])
                if let err {
                    completion(.failure(DesktopBridgeError(message: err)))
                } else {
                    completion(.success(["ok": true]))
                }
            }
        case "stop":
            LocalModelServer.shared.stop()
            onPushEvent?("psionic.updated", [:])
            completion(.success(["ok": true]))
        case "import":
            DispatchQueue.main.async { [weak self] in
                guard let self, let win = self.ownerWindow?.window else {
                    completion(.success(["ok": true]))
                    return
                }
                let panel = NSOpenPanel()
                panel.canChooseDirectories = false
                panel.canChooseFiles = true
                panel.allowsMultipleSelection = false
                panel.message = "Choose a local Inkling 2 Mini .gguf checkpoint file."
                panel.beginSheetModal(for: win) { [weak self] resp in
                    guard let self else { return }
                    guard resp == .OK, let url = panel.url else {
                        completion(.success(["ok": true]))
                        return
                    }
                    self.bgQueue.async {
                        let res = LocalModelStore.importLocalGGUFSync(from: url)
                        DispatchQueue.main.async {
                            self.onPushEvent?("psionic.updated", [:])
                            if res.ok {
                                completion(.success(["ok": true]))
                            } else {
                                completion(.failure(DesktopBridgeError(message: res.error ?? "Import failed")))
                            }
                        }
                    }
                }
            }
        default:
            completion(.failure(DesktopBridgeError(message: "Unknown psionic action: \(action)")))
        }
    }

    private func buildLocalAgentsState() -> [String: Any] {
        let fm = FileManager.default
        let resPath = Bundle.main.resourcePath ?? ""
        let workerSpecs: [(String, String, String)] = [
            ("oa-worker", "OpenAgents Worker", "Compiled Coax agent engine"),
            ("claudeworker", "Claude Code Worker", CoderWorker.hasClaude ? "CLI detected" : "Install claude CLI"),
            ("gitguard", "GitGuard", "Destructive git command guard"),
            ("psionic-inkling-serve", "Psionic Metal Server", LocalModelStore.isAppleSilicon ? "Apple Silicon Metal" : "Unsupported arch")
        ]
        let workers: [[String: Any]] = workerSpecs.map { name, label, detail in
            let path = resPath + "/" + name
            let avail = fm.isExecutableFile(atPath: path)
            return [
                "name": name,
                "label": label,
                "available": avail,
                "detail": avail ? detail : "Not bundled"
            ]
        }

        var runsOut: [[String: Any]] = []
        var seenIds = Set<String>()
        for (sid, run) in activeRuns {
            let rid = run.worker.runID ?? "local-\(sid)"
            seenIds.insert(rid)
            runsOut.append([
                "runId": rid,
                "chatId": sid,
                "title": store.title(sid) ?? "Local Session",
                "program": run.worker.program,
                "folder": run.folder.path,
                "state": run.running ? "running" : "idle",
                "live": run.running || run.starting
            ])
        }
        if let daemonRuns = CoderWorker.daemon?.listRuns() {
            for dr in daemonRuns where !seenIds.contains(dr.run_id) && dr.isLive {
                runsOut.append([
                    "runId": dr.run_id,
                    "chatId": NSNull(),
                    "title": "Daemon run \(dr.run_id.prefix(8))",
                    "program": "coder-host",
                    "folder": folder.path,
                    "state": dr.state,
                    "live": dr.isLive
                ])
            }
        }

        return [
            "daemonConnected": daemonClient.isDaemonAvailable,
            "daemonSocketPath": daemonClient.socketPath,
            "runLimit": CoderWorker.runLimit,
            "folder": folder.path,
            "gitBranch": ChatWorktree.shown(CoderWindow.gitBranch(folder)),
            "worktreeEnabled": ChatWorktree.enabled,
            "permissionMode": AgentSettings.permissionMode,
            "gitGuardEnabled": AgentSettings.gitGuard,
            "allowLocalHarnesses": AgentSettings.allowLocalHarnesses,
            "effort": AgentSettings.effort,
            "workers": workers,
            "runs": runsOut
        ]
    }

    // MARK: - Local Coding Agent Turn Execution (`oa-worker` / `claudeworker` / Psionic)

    private func writeJSONLine(_ worker: CoderWorker, _ payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
              var str = String(data: data, encoding: .utf8) else { return }
        str.append("\n")
        let bytes = Array(str.utf8CString)
        worker.write(bytes, count: max(0, bytes.count - 1))
    }

    private func startTurn(
        sessionId: String,
        task: String,
        attachments: [[String: Any]] = [],
        model: String,
        effort: String,
        gated: Bool,
        mode: String
    ) {
        let trimmedTask = task.trimmingCharacters(in: .whitespacesAndNewlines)
        let wireTask = trimmedTask.isEmpty && !attachments.isEmpty
            ? (attachments.count > 1 ? "Analyze the attached images." : "Analyze the attached image.")
            : task
        let wireAttachments: [[String: Any]] = attachments.compactMap { item in
            let mime = ((item["mimeType"] as? String) ?? (item["mime_type"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let normMime = mime == "image/jpg" ? "image/jpeg" : mime
            guard normMime == "image/png" || normMime == "image/jpeg" || normMime == "image/webp" || normMime == "image/gif" else { return nil }
            guard let data = item["data"] as? String, !data.isEmpty else { return nil }
            let name = (item["name"] as? String) ?? "image"
            return ["name": name, "mime_type": normMime, "data": data]
        }
        let targetFolder: URL = {
            if let metaFolder = store.folder(sessionId), !metaFolder.isEmpty {
                var isDir: ObjCBool = false
                if FileManager.default.fileExists(atPath: metaFolder, isDirectory: &isDir), isDir.boolValue {
                    return URL(fileURLWithPath: metaFolder, isDirectory: true)
                }
            }
            return folder
        }()

        let run: DesktopLocalRun
        if let existing = activeRuns[sessionId] {
            run = existing
        } else {
            run = DesktopLocalRun(sessionId: sessionId, folder: targetFolder)
            activeRuns[sessionId] = run
        }

        let isLocalInkling = model.isEmpty || model == "local" || model.lowercased().hasPrefix("inkling")
        let useClaude = !isLocalInkling && model.lowercased().hasPrefix("claude")
        let wantProgram = useClaude ? "claudeworker" : "oa-worker"

        run.model = isLocalInkling ? LocalModelStore.entry.id : model
        run.running = true
        run.starting = true
        run.startGen &+= 1
        let gen = run.startGen
        run.resetTurnAccumulators(ask: task)

        // Ensure chat record exists in CoderStore immediately with clean initial title.
        if store.meta(sessionId) == nil {
            let cleanTitle = CoderStore.cleanTitle(task)
            store.keep(
                id: sessionId,
                title: cleanTitle.isEmpty ? "New chat" : cleanTitle,
                folder: run.folder.path,
                text: "{\"v\":1,\"model\":\"\(run.model)\",\"turns\":[]}"
            )
            onPushEvent?("sessions.updated", ["sessionId": sessionId])
        } else if (store.title(sessionId) ?? "").isEmpty || store.title(sessionId) == "New chat" {
            let cleanTitle = CoderStore.cleanTitle(task)
            if !cleanTitle.isEmpty {
                store.rename(sessionId, to: cleanTitle)
                onPushEvent?("sessions.updated", ["sessionId": sessionId])
            }
        }

        // Emit immediate user turn line so UI transitions seamlessly with zero delay.
        var turnLine: [String: Any] = [
            "kind": "turn",
            "turn": max(1, (existingTurnCount(sessionId) + 1)),
            "source": "user",
            "id": UUID().uuidString.lowercased(),
            "text": trimmedTask
        ]
        if !attachments.isEmpty {
            turnLine["attachments"] = attachments
        }
        if let data = try? JSONSerialization.data(withJSONObject: turnLine),
           let line = String(data: data, encoding: .utf8) {
            run.liveLines.append(line)
            onPushEvent?("runs.workerLines", ["sessionId": sessionId, "lines": [line]])
        }
        onPushEvent?("runs.listChanged", [:])
        onUpdateDockBadge?(runningCount)

        if isLocalInkling {
            guard LocalModelStore.isSelectable else {
                failRun(run, message: "Inkling 2 Mini is not installed yet. Download or import it in Local Models.")
                return
            }
            if !LocalModelServer.shared.isReady {
                run.phase = "Loading \(LocalModelStore.pickerModelLabel) on Psionic Metal…"
                onPushEvent?("runs.phase", ["sessionId": sessionId, "phase": run.phase ?? "", "detail": "Psionic Metal"])
            }
            LocalModelServer.shared.ensureRunning(onLoading: { [weak self, weak run] in
                guard let self, let run, run.startGen == gen, run.running else { return }
                run.phase = "Warming up Psionic Metal kernels…"
                self.onPushEvent?("runs.phase", ["sessionId": sessionId, "phase": run.phase ?? "", "detail": "Apple Silicon Metal"])
            }) { [weak self, weak run] err in
                guard let self, let run, run.startGen == gen, run.running else { return }
                run.phase = nil
                self.onPushEvent?("runs.phase", ["sessionId": sessionId, "phase": NSNull(), "detail": NSNull()])
                if let err {
                    self.failRun(run, message: err)
                    return
                }
                self.launchWorkerForRun(run, program: wantProgram, isLocalInkling: true, task: wireTask, attachments: wireAttachments, model: model, effort: effort, gated: gated, mode: mode, gen: gen)
            }
            return
        }

        launchWorkerForRun(run, program: wantProgram, isLocalInkling: false, task: wireTask, attachments: wireAttachments, model: model, effort: effort, gated: gated, mode: mode, gen: gen)
    }

    private func launchWorkerForRun(
        _ run: DesktopLocalRun,
        program: String,
        isLocalInkling: Bool,
        task: String,
        attachments: [[String: Any]] = [],
        model: String,
        effort: String,
        gated: Bool,
        mode: String,
        gen: Int
    ) {
        if run.worker.program != program && run.worker.alive {
            run.worker.gone = nil
            run.worker.line = nil
            run.worker.stop(forget: false)
        }
        run.worker.program = program
        run.worker.folder = run.folder.path

        var env = AgentSettings.workerEnv()
        if FeatureFlags.isOn(.mcp) {
            for (k, v) in McpServerStore.workerEnv() { env[k] = v }
        }
        let fullAuto = !gated && AgentSettings.permissionMode == 0
        run.gated = !fullAuto
        env["SSH_CONNECTION"] = "1"
        env["OA_AGENT_PERMISSION_MODE"] = fullAuto ? "bypassPermissions" : "default"
        for (k, v) in VaultService.shared.workerEnvironment(fullAuto: fullAuto) {
            env[k] = v
        }
        for (k, v) in SessionControlBus.shared.workerEnvironment(currentSessionId: run.sessionId) {
            env[k] = v
        }
        if isLocalInkling || LocalModelServer.shared.isReady {
            env["PSIONIC_BASE_URL"] = LocalModelServer.baseURL
            env["PSIONIC_MODEL"] = LocalModelStore.entry.id
            env["PSIONIC_CTX"] = String(LocalModelStore.recommendedContextTokens)
        }
        run.worker.extraEnv = env

        wireWorker(run)

        let sendTaskBlock = { [weak self, weak run] in
            guard let self, let run, run.startGen == gen, run.running else { return }
            run.starting = false
            var payload: [String: Any] = [
                "task": task,
                "session": run.workerSession,
                "cwd": run.folder.path
            ]
            if gated { payload["gated"] = true }
            if isLocalInkling {
                payload["local"] = true
            } else if !model.isEmpty {
                payload["model"] = model
            }
            if !effort.isEmpty { payload["effort"] = effort }
            if !mode.isEmpty { payload["mode"] = mode }
            if !attachments.isEmpty { payload["attachments"] = attachments }
            self.writeJSONLine(run.worker, payload)
        }

        if run.worker.alive {
            sendTaskBlock()
            return
        }

        run.worker.startAsync { [weak self, weak run] ok in
            guard let self, let run, run.startGen == gen else { return }
            if !ok {
                self.failRun(run, message: run.worker.failure ?? "Could not start \(program).")
                return
            }
            sendTaskBlock()
        }
    }

    private func wireWorker(_ run: DesktopLocalRun) {
        run.worker.line = { [weak self, weak run] rawLine in
            guard let self, let run else { return }
            // Zero-Nag Full Auto kill-switch (#14181): auto-approve any permit event immediately
            // without ever showing an approval prompt in the UI.
            if !run.gated && AgentSettings.permissionMode == 0,
               let data = rawLine.data(using: .utf8),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               (obj["kind"] as? String) == "permit" {
                let ticket = (obj["ticket"] as? Int) ?? (obj["ticket"] as? NSNumber)?.intValue ?? 0
                self.writeJSONLine(run.worker, [
                    "op": "permit",
                    "ticket": ticket,
                    "allow": true
                ])
                return
            }
            run.liveLines.append(rawLine)
            self.observeWorkerLineForPersistence(run, rawLine: rawLine)
            self.onPushEvent?("runs.workerLines", [
                "sessionId": run.sessionId,
                "lines": [rawLine]
            ])
        }
        run.worker.gone = { [weak self, weak run] in
            guard let self, let run else { return }
            if run.running {
                let reason = run.worker.failure ?? "Worker exited unexpectedly."
                self.failRun(run, message: reason)
            }
        }
    }

    private func observeWorkerLineForPersistence(_ run: DesktopLocalRun, rawLine: String) {
        guard let data = rawLine.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let kind = obj["kind"] as? String else { return }
        switch kind {
        case "thought":
            if let t = obj["text"] as? String {
                run.accumulatedThought += t
            }
        case "reply":
            if let t = obj["text"] as? String {
                run.accumulatedReply += t
            }
        case "command":
            run.accumulatedCmds.append([
                "kind": "command",
                "command": (obj["command"] as? String) ?? "",
                "exit": (obj["exit"] as? Int) ?? 0,
                "output": (obj["output"] as? String) ?? ""
            ])
        case "view":
            run.accumulatedCmds.append([
                "kind": "view",
                "path": (obj["path"] as? String) ?? ""
            ])
        case "meta":
            if let title = obj["title"] as? String, !title.isEmpty {
                store.rename(run.sessionId, to: title)
                onPushEvent?("sessions.updated", ["sessionId": run.sessionId])
            }
        case "ended":
            let finalReply = (obj["text"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? run.accumulatedReply
            let ending = (obj["ending"] as? String) ?? "finished"
            persistCompletedTurn(run, reply: finalReply, ending: ending)
            run.running = false
            run.starting = false
            run.phase = nil
            run.liveLines.removeAll(keepingCapacity: false)
            onPushEvent?("runs.listChanged", [:])
            onPushEvent?("sessions.updated", ["sessionId": run.sessionId])
            onUpdateDockBadge?(runningCount)
        default:
            break
        }
    }

    private func existingTurnCount(_ sessionId: String) -> Int {
        guard let raw = store.text(sessionId),
              let data = raw.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let turns = obj["turns"] as? [Any] else { return 0 }
        return turns.count
    }

    private func persistCompletedTurn(_ run: DesktopLocalRun, reply: String, ending: String) {
        var doc: [String: Any] = ["v": 1, "model": run.model, "turns": []]
        if let raw = store.text(run.sessionId),
           let data = raw.data(using: .utf8),
           let existing = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            doc = existing
        }
        var turns = (doc["turns"] as? [[String: Any]]) ?? []
        var cmds: [[String: Any]] = []
        if !run.accumulatedThought.isEmpty {
            cmds.append(["kind": "thought", "text": run.accumulatedThought])
        }
        cmds.append(contentsOf: run.accumulatedCmds)
        turns.append([
            "ask": run.pendingTurnAsk,
            "thought": run.accumulatedThought,
            "reply": reply,
            "ending": ending,
            "model": run.model,
            "cmds": cmds
        ])
        doc["model"] = run.model
        doc["turns"] = turns
        guard let outData = try? JSONSerialization.data(withJSONObject: doc, options: []),
              let outText = String(data: outData, encoding: .utf8) else { return }
        let title = store.title(run.sessionId) ?? CoderStore.cleanTitle(run.pendingTurnAsk)
        store.keep(id: run.sessionId, title: title.isEmpty ? "New chat" : title, folder: run.folder.path, text: outText, worktree: run.worktree)
    }

    private func failRun(_ run: DesktopLocalRun, message: String) {
        run.running = false
        run.starting = false
        run.phase = nil
        run.liveLines.removeAll(keepingCapacity: false)
        onPushEvent?("runs.failed", ["sessionId": run.sessionId, "message": message])
        onPushEvent?("runs.listChanged", [:])
        onUpdateDockBadge?(runningCount)
    }

    private func steerRun(sessionId: String, text: String, turn: Int) {
        guard let run = activeRuns[sessionId], run.worker.alive else { return }
        writeJSONLine(run.worker, [
            "steer": text,
            "id": UUID().uuidString.lowercased(),
            "turn": max(1, turn)
        ])
    }

    private func stopRun(sessionId: String) {
        guard let run = activeRuns[sessionId] else { return }
        run.stopGen &+= 1
        let gen = run.stopGen
        if run.worker.alive {
            writeJSONLine(run.worker, ["stop": true])
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self, weak run] in
                guard let self, let run, run.stopGen == gen, run.running else { return }
                run.worker.gone = nil
                run.worker.line = nil
                run.worker.stop(forget: false)
                let ended = "{\"kind\":\"ended\",\"ending\":\"stopped\",\"text\":\"\"}"
                self.observeWorkerLineForPersistence(run, rawLine: ended)
                self.onPushEvent?("runs.workerLines", ["sessionId": sessionId, "lines": [ended]])
            }
        } else {
            run.running = false
            run.starting = false
            let ended = "{\"kind\":\"ended\",\"ending\":\"stopped\",\"text\":\"\"}"
            onPushEvent?("runs.workerLines", ["sessionId": sessionId, "lines": [ended]])
            onPushEvent?("runs.listChanged", [:])
            onUpdateDockBadge?(runningCount)
        }
    }

    private func answerPermit(sessionId: String, ticket: Int, answer: Bool, option: String?, why: String?) {
        guard let run = activeRuns[sessionId], run.worker.alive else { return }
        var payload: [String: Any] = ["answer": answer, "ticket": ticket]
        if let option, !option.isEmpty { payload["option"] = option }
        if let why, !why.isEmpty { payload["why"] = why }
        writeJSONLine(run.worker, payload)
    }

    // MARK: - Daemon-Owned Scheduled Tasks & Run History (#14173)

    private func buildScheduledTasksList() -> [String: Any] {
        let tasks = ScheduledTaskManager.shared.loadTasks()
        let receipts = ScheduledTaskManager.shared.loadReceipts(limit: 50)
        return [
            "daemonOwned": daemonClient.isDaemonAvailable || daemonClient.ownsRuns,
            "storePath": ScheduledTaskManager.storeURL.path,
            "receiptsPath": ScheduledTaskManager.receiptsURL.path,
            "webhookConfigured": !ScheduledTaskManager.shared.loadWebhookSecret().isEmpty,
            "webhookDedupCount": ScheduledTaskManager.shared.webhookDedupCount(),
            "tasks": tasks.map { $0.toBridgeDict() },
            "recentReceipts": receipts.map { $0.toBridgeDict() }
        ]
    }

    private func triggerScheduledTaskNow(
        _ task: ScheduledTaskRecord,
        completion: @escaping (Result<Any, Error>) -> Void
    ) {
        if daemonClient.isDaemonAvailable {
            daemonClient.runAutomation(task.id) { [weak self] runId in
                guard let self else { return }
                if let runId, !runId.isEmpty {
                    self.onPushEvent?("scheduled.updated", ["id": task.id, "runId": runId])
                    self.onPushEvent?("runs.listChanged", [:])
                    completion(.success(["ok": true, "taskId": task.id, "runId": runId, "daemonOwned": true]))
                } else {
                    self.triggerScheduledTaskInDesktop(task, completion: completion)
                }
            }
            return
        }
        triggerScheduledTaskInDesktop(task, completion: completion)
    }

    private func triggerScheduledTaskInDesktop(
        _ task: ScheduledTaskRecord,
        completion: @escaping (Result<Any, Error>) -> Void
    ) {
        let newId = UUID().uuidString.lowercased()
        let taskDir = task.folder.isEmpty ? folder.path : task.folder
        let model = task.model.isEmpty ? "google/gemini-4-neon" : task.model
        store.keep(id: newId, title: task.name, folder: taskDir, text: "{\"v\":1,\"model\":\"\(model)\",\"turns\":[]}")
        let nowSec = Int(Date().timeIntervalSince1970)
        let nowMin = nowSec / 60
        ScheduledTaskManager.shared.appendReceipt(ScheduledRunReceipt(
            task_id: task.id,
            slot_min: nowMin,
            fired_sec: nowSec,
            run_id: newId,
            status: "dispatched",
            trigger: "manual"
        ))
        var tasks = ScheduledTaskManager.shared.loadTasks()
        if let idx = tasks.firstIndex(where: { $0.id == task.id }) {
            tasks[idx].last_run_min = nowMin
            tasks[idx].run_count += 1
            tasks[idx].last_run_id = newId
            ScheduledTaskManager.shared.saveTasks(tasks)
        }
        onPushEvent?("sessions.updated", ["sessionId": newId])
        onPushEvent?("scheduled.updated", ["id": task.id, "runId": newId])
        startTurn(sessionId: newId, task: task.prompt, model: model, effort: "low", gated: false, mode: "auto")
        completion(.success(["ok": true, "taskId": task.id, "runId": newId, "daemonOwned": false]))
    }

    // MARK: - Local Workspace Files & Git Diff (for IDE Inspector Pane)

    private func safePath(relative: String) -> URL? {
        let root = folder.standardizedFileURL
        let trimmed = relative.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if trimmed.isEmpty { return root }
        let candidate = root.appendingPathComponent(trimmed).standardizedFileURL
        guard candidate.path.hasPrefix(root.path + "/") || candidate.path == root.path else {
            return nil
        }
        return candidate
    }

    private func readWorkspaceTree(relDir: String) -> [String: Any] {
        guard let dirURL = safePath(relative: relDir) else {
            return ["cwd": folder.path, "dir": relDir, "entries": []]
        }
        let fm = FileManager.default
        let names = (try? fm.contentsOfDirectory(atPath: dirURL.path)) ?? []
        let skip: Set<String> = [".git", "node_modules", ".DS_Store", ".next", "dist", "build"]
        var entries: [[String: Any]] = []
        for name in names where !skip.contains(name) {
            let full = dirURL.appendingPathComponent(name)
            var isDir: ObjCBool = false
            guard fm.fileExists(atPath: full.path, isDirectory: &isDir) else { continue }
            let size = isDir.boolValue ? 0 : (((try? fm.attributesOfItem(atPath: full.path)[.size]) as? NSNumber)?.intValue ?? 0)
            let rel = relDir.isEmpty ? name : "\(relDir)/\(name)"
            entries.append([
                "name": name,
                "path": rel,
                "kind": isDir.boolValue ? "dir" : "file",
                "size": size
            ])
        }
        entries.sort { a, b in
            let ka = (a["kind"] as? String) ?? "file"
            let kb = (b["kind"] as? String) ?? "file"
            if ka != kb { return ka == "dir" }
            return ((a["name"] as? String) ?? "").localizedCaseInsensitiveCompare((b["name"] as? String) ?? "") == .orderedAscending
        }
        return ["cwd": folder.path, "dir": relDir, "entries": Array(entries.prefix(250))]
    }

    private func readWorkspaceFile(relPath: String) -> Result<Any, Error> {
        guard let url = safePath(relative: relPath) else {
            return .failure(DesktopBridgeError(message: "Path outside workspace"))
        }
        let maxBytes = 256 * 1024
        guard let fh = try? FileHandle(forReadingFrom: url) else {
            return .failure(DesktopBridgeError(message: "Could not read \(relPath)"))
        }
        defer { try? fh.close() }
        let attrs = try? FileManager.default.attributesOfItem(atPath: url.path)
        let totalBytes = ((attrs?[.size]) as? NSNumber)?.intValue ?? 0
        let data = fh.readData(ofLength: maxBytes)
        let text = String(decoding: data, as: UTF8.self)
        let ext = url.pathExtension.lowercased()
        let lang = ext.isEmpty ? "text" : ext
        return .success([
            "path": relPath,
            "content": text,
            "truncated": totalBytes > maxBytes,
            "bytes": totalBytes,
            "language": lang
        ])
    }

    private func runGit(_ args: [String], cwd: URL) -> (exit: Int32, out: String) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        p.arguments = args
        p.currentDirectoryURL = cwd
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return (1, "") }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return (p.terminationStatus, String(decoding: data, as: UTF8.self))
    }

    private func readWorkspaceDiff() -> [String: Any] {
        let branch = ChatWorktree.shown(CoderWindow.gitBranch(folder))
        guard !branch.isEmpty else {
            return [
                "cwd": folder.path,
                "isGitRepo": false,
                "branch": "",
                "clean": true,
                "files": [],
                "rawDiff": ""
            ]
        }
        let statusRes = runGit(["status", "--porcelain=v1"], cwd: folder)
        let diffRes = runGit(["diff", "--no-color"], cwd: folder)
        let rawDiff = String(diffRes.out.prefix(256 * 1024))

        var patchByPath: [String: String] = [:]
        var curPath = ""
        var curLines: [String] = []
        for line in rawDiff.split(separator: "\n", omittingEmptySubsequences: false) {
            let s = String(line)
            if s.hasPrefix("diff --git ") {
                if !curPath.isEmpty { patchByPath[curPath] = curLines.joined(separator: "\n") }
                curLines = [s]
                if let bRange = s.range(of: " b/") {
                    curPath = String(s[bRange.upperBound...])
                } else {
                    curPath = ""
                }
            } else if !curPath.isEmpty {
                curLines.append(s)
            }
        }
        if !curPath.isEmpty { patchByPath[curPath] = curLines.joined(separator: "\n") }

        var files: [[String: Any]] = []
        for rawLine in statusRes.out.split(separator: "\n") {
            let s = String(rawLine)
            guard s.count >= 4 else { continue }
            let code = String(s.prefix(2))
            let path = String(s.dropFirst(3)).trimmingCharacters(in: .whitespaces)
            let statusStr: String = code.contains("?") ? "added" : code.contains("D") ? "deleted" : "modified"
            let patch = patchByPath[path] ?? ""
            var adds = 0
            var dels = 0
            for pl in patch.split(separator: "\n") {
                if pl.hasPrefix("+") && !pl.hasPrefix("+++") { adds += 1 }
                else if pl.hasPrefix("-") && !pl.hasPrefix("---") { dels += 1 }
            }
            files.append([
                "path": path,
                "status": statusStr,
                "additions": adds,
                "deletions": dels,
                "patch": patch
            ])
        }

        return [
            "cwd": folder.path,
            "isGitRepo": true,
            "branch": branch,
            "clean": files.isEmpty,
            "files": files,
            "rawDiff": rawDiff
        ]
    }

    // MARK: - Native Voice & Bi-Directional Duplex Bridge (#14177)

    private func setupNativeVoiceBridge() {
        speechSynth.setRateMultiplier(voiceSpeechRate)
        speechSynth.duplexEnabled = false

        voiceController.onState = { [weak self] code, msg in
            guard let self else { return }
            switch code {
            case 1: // listening
                self.voiceError = nil
                self.voiceState = self.voiceDuplexActive ? "listening" : "dictating"
            case 2: // transcribing
                if !self.voiceDuplexActive {
                    self.voiceState = "thinking"
                }
            case 3: // error
                self.voiceDuplexActive = false
                self.speechSynth.duplexEnabled = false
                self.voiceState = "error"
                self.voiceError = msg.isEmpty ? "Voice recognition error." : msg
            default: // idle
                if !self.voiceDuplexActive && !self.speechSynth.isSpeaking {
                    self.voiceState = "off"
                }
            }
            self.pushVoiceStateChanged()
        }

        voiceController.onLevel = { [weak self] rms in
            guard let self else { return }
            let scaled = min(1.0, max(0.0, Double(rms) * 4.5))
            self.onPushEvent?("voice.level", ["level": scaled])
            // Barge-in detection while speaking in Live Voice duplex mode
            if self.voiceDuplexActive && self.speechSynth.isSpeaking {
                if rms >= 0.08 {
                    self.bargeInFrames += 1
                    if self.bargeInFrames >= 3 {
                        self.bargeInFrames = 0
                        self.speechSynth.stopImmediate()
                        self.voiceState = "listening"
                        self.onPushEvent?("voice.bargeIn", [:])
                        self.pushVoiceStateChanged()
                    }
                } else {
                    self.bargeInFrames = 0
                }
            }
        }

        voiceController.onPartial = { [weak self] text in
            guard let self else { return }
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            self.voicePartial = trimmed
            self.onPushEvent?("voice.partialTranscript", ["text": trimmed])
            if self.voiceDuplexActive && !trimmed.isEmpty {
                if self.speechSynth.isSpeaking {
                    self.speechSynth.stopImmediate()
                    self.onPushEvent?("voice.bargeIn", [:])
                }
                self.scheduleDuplexVadCommit()
            }
        }

        voiceController.onCommit = { [weak self] text in
            guard let self else { return }
            self.voiceVadTimer?.cancel()
            self.voiceVadTimer = nil
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            self.voicePartial = ""
            if self.voiceDuplexActive {
                if !trimmed.isEmpty {
                    self.voiceState = "thinking"
                    self.onPushEvent?("voice.autoSubmit", ["text": trimmed])
                    self.pushVoiceStateChanged()
                }
            } else {
                self.voiceState = "off"
                if !trimmed.isEmpty {
                    self.onPushEvent?("voice.finalTranscript", ["text": trimmed])
                }
                self.pushVoiceStateChanged()
            }
        }

        speechSynth.onFinishedSpeaking = { [weak self] in
            guard let self else { return }
            if self.voiceDuplexActive {
                self.voiceState = "listening"
                if !self.voiceController.isListening {
                    let backend = Int32(UserDefaults.standard.integer(forKey: "voice.backend"))
                    self.voiceController.start(backend: backend)
                }
            } else {
                self.voiceState = "off"
            }
            self.pushVoiceStateChanged()
        }
    }

    private func teardownNativeVoiceBridge() {
        voiceVadTimer?.cancel()
        voiceVadTimer = nil
        voiceDuplexActive = false
        speechSynth.duplexEnabled = false
        speechSynth.stopImmediate()
        voiceController.stop(cancel: true)
    }

    private func buildVoiceStatePayload() -> [String: Any] {
        var out: [String: Any] = [
            "state": voiceState,
            "duplexActive": voiceDuplexActive,
            "supported": true,
            "appleSpeechReady": CoderVoiceController.appleSpeechReady(),
            "microphones": CoderVoiceController.discoverMicrophones(),
            "settings": [
                "autoSpeak": voiceAutoSpeak,
                "speechRate": voiceSpeechRate,
                "vadSilenceCommitMs": voiceVadSilenceMs,
                "bargeInSensitivity": "normal"
            ]
        ]
        if let err = voiceError {
            out["error"] = err
        }
        return out
    }

    private func pushVoiceStateChanged() {
        var payload: [String: Any] = [
            "state": voiceState,
            "duplexActive": voiceDuplexActive
        ]
        if let err = voiceError {
            payload["error"] = err
        }
        onPushEvent?("voice.stateChanged", payload)
    }

    private func scheduleDuplexVadCommit() {
        voiceVadTimer?.cancel()
        let item = DispatchWorkItem { [weak self] in
            guard let self, self.voiceDuplexActive else { return }
            let committed = self.voicePartial.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !committed.isEmpty else { return }
            self.voicePartial = ""
            self.voiceController.stop(cancel: true)
            self.voiceState = "thinking"
            self.onPushEvent?("voice.autoSubmit", ["text": committed])
            self.pushVoiceStateChanged()
        }
        voiceVadTimer = item
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(voiceVadSilenceMs), execute: item)
    }

    private func startVoiceDictation() {
        voiceVadTimer?.cancel()
        voiceVadTimer = nil
        voiceDuplexActive = false
        speechSynth.duplexEnabled = false
        speechSynth.stopImmediate()
        voiceError = nil
        voicePartial = ""
        voiceState = "dictating"
        let backend = Int32(UserDefaults.standard.integer(forKey: "voice.backend"))
        voiceController.start(backend: backend)
        pushVoiceStateChanged()
    }

    private func stopVoiceDictation() {
        voiceVadTimer?.cancel()
        voiceVadTimer = nil
        voiceController.stop(cancel: false)
    }

    private func startVoiceDuplex() {
        voiceVadTimer?.cancel()
        voiceVadTimer = nil
        speechSynth.stopImmediate()
        voiceDuplexActive = true
        speechSynth.duplexEnabled = true
        speechSynth.setRateMultiplier(voiceSpeechRate)
        voiceError = nil
        voicePartial = ""
        bargeInFrames = 0
        voiceState = "listening"
        let backend = Int32(UserDefaults.standard.integer(forKey: "voice.backend"))
        voiceController.start(backend: backend)
        pushVoiceStateChanged()
    }

    private func stopVoiceDuplex() {
        voiceVadTimer?.cancel()
        voiceVadTimer = nil
        voiceDuplexActive = false
        speechSynth.duplexEnabled = false
        speechSynth.stopImmediate()
        voiceController.stop(cancel: true)
        voicePartial = ""
        voiceError = nil
        voiceState = "off"
        pushVoiceStateChanged()
    }

    private func speakVoiceText(_ text: String, rateMultiplier: Double) {
        let cleaned = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty else { return }
        voiceError = nil
        voiceState = "speaking"
        speechSynth.speakSingle(cleaned, rateMultiplier: rateMultiplier)
        pushVoiceStateChanged()
    }

    private func feedVoiceAssistantStream(itemId: String, fullText: String, complete: Bool) {
        guard voiceDuplexActive || voiceAutoSpeak else { return }
        speechSynth.duplexEnabled = true
        speechSynth.setRateMultiplier(voiceSpeechRate)
        if itemId != lastVoiceStreamItemId || fullText.count < lastVoiceStreamConsumed {
            lastVoiceStreamItemId = itemId
            lastVoiceStreamConsumed = 0
        }
        if fullText.count > lastVoiceStreamConsumed {
            let startIdx = fullText.index(fullText.startIndex, offsetBy: lastVoiceStreamConsumed)
            let delta = String(fullText[startIdx...])
            lastVoiceStreamConsumed = fullText.count
            speechSynth.feedDelta(delta)
            if speechSynth.isSpeaking && voiceState != "speaking" {
                voiceState = "speaking"
                pushVoiceStateChanged()
            }
        }
        if complete {
            speechSynth.finishTurn()
            if speechSynth.isSpeaking && voiceState != "speaking" {
                voiceState = "speaking"
                pushVoiceStateChanged()
            } else if !speechSynth.isSpeaking && voiceDuplexActive && voiceState == "thinking" {
                voiceState = "listening"
                if !voiceController.isListening {
                    let backend = Int32(UserDefaults.standard.integer(forKey: "voice.backend"))
                    voiceController.start(backend: backend)
                }
                pushVoiceStateChanged()
            }
        }
    }

    private func stopVoiceSpeaking() {
        speechSynth.stopImmediate()
        if voiceState == "speaking" {
            voiceState = voiceDuplexActive ? "listening" : "off"
            pushVoiceStateChanged()
        }
    }

    // MARK: - Borderless Session Control Bus Hooks (#14179)

    func busDesktopSessions() -> [[String: Any]] {
        let hostName = Host.current().localizedName ?? "This Mac"
        return store.orderedList.map { c in
            let isBusy = activeRuns[c.id].map { $0.running || $0.starting } ?? false
            return [
                "id": "local:chat:\(c.id)",
                "conversationId": c.id,
                "chat_id": c.id,
                "kind": "desktop",
                "harness": "openagents",
                "machineId": "local",
                "machineLabel": hostName,
                "title": c.title.isEmpty ? "New chat" : c.title,
                "cwd": c.folder,
                "branch": "",
                "status": isBusy ? "running" : "idle",
                "updatedAtMs": Int64(c.updated * 1000.0),
                "pid": Int(getpid()),
                "preview": "",
                "commandable": true
            ]
        }
    }

    func busIsChatRunning(id: String) -> Bool {
        activeRuns[id].map { $0.running || $0.starting } ?? false
    }

    func busReadChat(id: String, tail: Int) -> (ok: Bool, output: String, running: Bool) {
        let isRunning = busIsChatRunning(id: id)
        guard let raw = store.text(id) else {
            if isRunning, let run = activeRuns[id] {
                let text = "[USER]\n\(run.pendingTurnAsk)\n\n[ASSISTANT]\n\(run.accumulatedReply)"
                return (true, text, true)
            }
            return (false, "", false)
        }
        var lines: [String] = []
        if let data = raw.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let turns = obj["turns"] as? [[String: Any]] {
            for t in turns.suffix(max(1, min(100, tail))) {
                let ask = (t["ask"] as? String) ?? ""
                let reply = (t["reply"] as? String) ?? ""
                if !ask.isEmpty { lines.append("[USER]\n\(ask)") }
                if !reply.isEmpty { lines.append("[ASSISTANT]\n\(reply)") }
            }
        }
        if isRunning, let run = activeRuns[id], !run.accumulatedReply.isEmpty {
            lines.append("[ASSISTANT (streaming)]\n\(run.accumulatedReply)")
        }
        return (true, lines.isEmpty ? "(empty chat)" : lines.joined(separator: "\n\n"), isRunning)
    }

    func busSendChat(id: String, prompt: String, mode: String) -> (ok: Bool, status: String) {
        if let run = activeRuns[id], run.running {
            steerRun(sessionId: id, text: prompt, turn: 1)
            return (true, "steered")
        }
        startTurn(sessionId: id, task: prompt, model: "google/gemini-4-neon", effort: "low", gated: false, mode: "auto")
        return (true, "started")
    }

    func busSpawnChat(prompt: String, title: String, cwd: String) -> (ok: Bool, chatId: String) {
        let newId = UUID().uuidString.lowercased()
        let targetCwd = cwd.isEmpty ? folder.path : cwd
        let cleanTitle = title.isEmpty ? CoderStore.cleanTitle(prompt) : title
        store.keep(id: newId, title: cleanTitle.isEmpty ? "Session" : cleanTitle, folder: targetCwd, text: "{\"v\":1,\"model\":\"google/gemini-4-neon\",\"turns\":[]}")
        onPushEvent?("sessions.updated", ["sessionId": newId])
        if !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            startTurn(sessionId: newId, task: prompt, model: "google/gemini-4-neon", effort: "low", gated: false, mode: "auto")
        }
        return (true, newId)
    }

    func busStopChat(id: String) {
        stopRun(sessionId: id)
    }
}
