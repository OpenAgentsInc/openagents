// Firm reason: 6 (AppKit lifecycle, the window, the platform editor and the worker process over the compiled page).
// Chats: opening, keeping, renaming, deleting, the working folder and text size.
import AppKit

enum SidebarUndoSnapshot {
    case archive(ids: [String])
    case delete(items: [(meta: CoderChat, text: String)])
}

extension CoderWindow {
    var canFolder: Bool { cd_running(page) == 0 }
    /// View > Bigger Text, Smaller Text, Actual Size: by is a row up or down, nil the usual size.
    func zoom(_ by: Int32?) {
        let row = by.map { cd_zoom(page, $0) } ?? cd_zoom_set(page, 2)
        UserDefaults.standard.set(Int(row), forKey: "zoom")
        wake()
    }
    func setFolder(_ url: URL, keep: Bool) {
        folder = url.standardizedFileURL
        if keep { UserDefaults.standard.set(folder.path, forKey: "folder") }
        let home = FileManager.default.homeDirectoryForCurrentUser.path, path = folder.path
        cd_folder(page, path == home ? "~" : path.hasPrefix(home + "/") ? "~" + path.dropFirst(home.count) : path)
        if FeatureFlags.isOn(.git) {
            refreshBranch()
            refreshGitDiff()
        } else {
            cd_branch(page, "")
        }
        prewarmWorktree(for: folder)
        if cd_filetree_shown(page) != 0 { refreshFileTree() }
        if convexSync.isEnrolled {
            let roots = currentAdmittedWorkspaceRoots()
            Task.detached { [weak self] in await self?.convexSync.updateAdmittedWorkspaceRoots(roots) }
        }
        wake()
    }
    /// The working folder's Git branch for the composer's foot (#13743): HEAD's branch, a detached
    /// HEAD's short commit, "" outside a repository. Read again when a reply ends.
    func refreshBranch() {
        cd_branch(page, ChatWorktree.shown(CoderWindow.gitBranch(folder)))
        refreshGitStatus()
    }
    static func gitBranch(_ folder: URL) -> String {
        var dir = folder.standardizedFileURL
        let fm = FileManager.default
        // At most 256 folders up: past "/" a directory URL's parent is "/../", whose path never
        // repeats, and an unbounded walk on the main thread hung launch and grew without end (#13752).
        for _ in 0..<256 {
            let dot = dir.appendingPathComponent(".git")
            var isDir: ObjCBool = false
            if fm.fileExists(atPath: dot.path, isDirectory: &isDir) {
                var gitDir = dot
                if !isDir.boolValue {   // a worktree's or a submodule's .git file: "gitdir: <path>"
                    guard let line = try? String(contentsOf: dot, encoding: .utf8), line.hasPrefix("gitdir:") else { return "" }
                    let p = line.dropFirst(7).trimmingCharacters(in: .whitespacesAndNewlines)
                    gitDir = p.hasPrefix("/") ? URL(fileURLWithPath: p) : dir.appendingPathComponent(p)
                }
                guard let head = try? String(contentsOf: gitDir.appendingPathComponent("HEAD"), encoding: .utf8) else { return "" }
                let h = head.trimmingCharacters(in: .whitespacesAndNewlines)
                if h.hasPrefix("ref: refs/heads/") { return String(h.dropFirst(16)) }
                return String(h.prefix(7))
            }
            if dir.path == "/" || dir.path.isEmpty { return "" }
            let up = dir.deletingLastPathComponent().standardizedFileURL
            if up.path == dir.path { return "" }
            dir = up
        }
        return ""
    }
    struct BinaryIdentity: Equatable {
        let path: String
        let dev: dev_t
        let ino: ino_t
    }
    /// The running executable's path and inode on disk, or nil if the bundle was moved or deleted.
    /// macOS's out-of-process NSOpenPanel (openAndSavePanelService) validates the host binary on disk via
    /// SecCodeCopyGuestWithAttributes; if the bundle was replaced or removed while running, ViewBridge faults
    /// and blocks the main thread for ~10s (spinning beachball) before failing to display the panel.
    static func currentBinaryIdentity() -> BinaryIdentity? {
        var buf = [CChar](repeating: 0, count: Int(MAXPATHLEN) * 4)
        let n = proc_pidpath(getpid(), &buf, UInt32(buf.count))
        guard n > 0 else { return nil }
        let path = String(cString: buf)
        var st = stat()
        guard stat(path, &st) == 0 else { return nil }
        return BinaryIdentity(path: path, dev: st.st_dev, ino: st.st_ino)
    }
    func canPresentOpenPanel() -> Bool {
        guard let initial = launchBinary, let current = CoderWindow.currentBinaryIdentity() else { return false }
        return initial == current
    }
    private func chooseFolderFallback() {
        var d = CoderDialog(size: .md, title: "Choose Working Folder",
                            body: "Enter the path to the working folder (commands start there). Restart Coder to restore the Finder folder picker after an app update.")
        d.fields = [.init(value: folder.path, hint: FileManager.default.homeDirectoryForCurrentUser.path)]
        d.buttons = [.init(title: "Cancel"), .init(title: "Choose", kind: .primary)]
        d.confirm = 1; d.cancel = 0
        present(d) { [weak self] answer, values in
            guard let self else { return }
            self.choosingFolder = false
            defer { self.refocus() }
            guard answer == 1 else { return }
            let raw = (values.first ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !raw.isEmpty else { return }
            let expanded = (raw as NSString).expandingTildeInPath
            var isDir: ObjCBool = false
            if FileManager.default.fileExists(atPath: expanded, isDirectory: &isDir), isDir.boolValue {
                self.setFolder(URL(fileURLWithPath: expanded, isDirectory: true), keep: true)
            }
        }
    }
    func chooseFolder() {
        guard cd_running(page) == 0, !choosingFolder, window.attachedSheet == nil else { return }
        choosingFolder = true
        // Defer presentation out of the display link's .common run loop tick.
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            guard cd_running(self.page) == 0, self.window.attachedSheet == nil else { self.choosingFolder = false; return }
            guard self.canPresentOpenPanel() else { self.chooseFolderFallback(); return }
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true; panel.canChooseFiles = false; panel.allowsMultipleSelection = false; panel.canCreateDirectories = true
            var isDir: ObjCBool = false
            panel.directoryURL = (FileManager.default.fileExists(atPath: self.folder.path, isDirectory: &isDir) && isDir.boolValue)
                ? self.folder : FileManager.default.homeDirectoryForCurrentUser
            panel.prompt = "Choose"; panel.message = "Choose the working folder. Commands start there."
            panel.beginSheetModal(for: self.window) { [weak self] answer in
                guard let self else { return }
                self.choosingFolder = false
                if answer == .OK, let url = panel.url { self.setFolder(url, keep: true) }
                self.refocus()
            }
        }
    }
    /// File > New Chat (Command-N): what the New chat button does.
    func newChat() {
        if settingsOpen { closeSettings() }
        if let prev = chat { chatDrafts[prev] = draft }
        if cd_new(page) != 0 { _ = cd_set_text(page, ""); focusComposer() }
        convexSync.setActiveConversation(nil)
        wake()
    }
    /// Handoff from global Quick Access panel (Tap Option twice, #14146) into the main window.
    func submitQuickAccessPrompt(_ prompt: String) {
        if settingsOpen { closeSettings() }
        if cd_running(page) != 0 { newChat() }
        if cd_set_text(page, prompt) != 0 {
            _ = cd_submit(page)
            act(cd_action(page))
        }
        wake()
    }
    /// File > Dashboard (Command-D / Control-D): empty home screen listing active running chats.
    func openDashboard() {
        if settingsOpen { closeSettings() }
        cd_dashboard_open(page, 1)
        syncDashboard()
        wake()
    }
    /// File > Projects (Command-P / Control-P): opens Projects screen.
    func openProjects() {
        if settingsOpen { closeSettings() }
        cd_projects_open(page)
        wake()
    }
    /// Opens the Nth chat from the top of the sidebar list (1 is the first), matching the sidebar's
    /// live visual order (Working, Pinned, Recents, expanded Snoozed, or Archived view) and ⌘1..9 badges.
    func openChat(at index: Int) {
        guard index >= 1 else { return }
        cd_sb_now_ms(page, Int64(Date().timeIntervalSince1970 * 1000))
        var out = [CChar](repeating: 0, count: 128)
        let n = cd_chat_slot(page, Int32(index), &out, Int32(out.count))
        guard n > 0 else { return }
        open(String(cString: out))
    }
    /// Opens a kept chat: it becomes the chat that is shown, with the working folder it had. A reply
    /// running in the shown chat goes on out of view; a chat whose reply runs out of view comes back
    /// with its run.
    func open(_ id: String) {
        cd_dashboard_open(page, 0)
        if id == chat {
            clearViewedChatBadges(id); focusComposer(); wake(); return
        }
        let prevKey = chat ?? ""
        chatDrafts[prevKey] = draft
        guard detach() else { return }
        if let back = runs[id] {
            guard cd_take(page, back.page) != 0 else { return }
            runs[id] = nil; cd_close(back.page); back.page = page
            run.stop()   // the window's idle worker: a message in a chat opened later starts another
            run = back
            run.lastGoalStatus = cd_goal_status(page)
            run.lastPermitOpen = cd_permit_open(page) != 0
            unread.remove(id)
            if !run.lastPermitOpen { needsAttention.remove(id) }
            chat = id; recallDue = false; cd_current(page, id)
            _ = cd_set_text(page, chatDrafts[id] ?? "")
            setFolder(back.folder, keep: false)
            refreshCheckpoints(for: id, in: back.folder.path)
            configureWorkerEnv(run, isForeman: false)
            syncSkillsNote(for: page, isForeman: false)
            cd_chats(page, chatLines)
            updateDockBadge()
            convexSync.setActiveConversation(CloudChatSync.conversationID(for: id))
            focusComposer(); wake()
            return
        }
        guard let text = store.text(id), cd_load(page, text) != 0 else {
            present(.notice("This chat could not be opened.", "“" + (store.title(id) ?? "Chat") + "” could not be read."))
            return
        }
        run.lastGoalStatus = cd_goal_status(page)
        run.lastPermitOpen = cd_permit_open(page) != 0
        let clearedUnread = unread.remove(id) != nil
        needsAttention.remove(id)
        chat = id; recallDue = true; cd_current(page, id)
        _ = cd_set_text(page, chatDrafts[id] ?? "")
        configureWorkerEnv(run, isForeman: false)
        syncSkillsNote(for: page, isForeman: false)
        if clearedUnread { cd_chats(page, chatLines) }
        updateDockBadge()
        var isFolder: ObjCBool = false
        if let kept = store.folder(id), FileManager.default.fileExists(atPath: kept, isDirectory: &isFolder), isFolder.boolValue { setFolder(URL(fileURLWithPath: kept), keep: false) }
        else { restoreWorktree(id) }
        refreshCheckpoints(for: id, in: folder.path)
        showKeptQueue(id)
        convexSync.setActiveConversation(CloudChatSync.conversationID(for: id))
        focusComposer()
        wake()
    }
    /// The chat that is shown, when it is kept: File > Rename Chat acts on it.
    var canRename: Bool { chat != nil }
    func renameShown() { if let id = chat { rename(id) } }
    /// Whether the shown chat has a kept ID/path that can be copied for another agent to reference.
    var canCopyChatReference: Bool { chat != nil }
    func copyShownChatID() { if let id = chat { copyChatID(id) } }
    func copyShownChatPath() { if let id = chat { copyChatPath(id) } }
    func copyChatID(_ id: String) {
        guard !id.isEmpty else { return }
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString(id, forType: .string)
        cd_toast(page, "Copied chat ID", 0)
        wake()
    }
    func copyChatPath(_ id: String) {
        guard let path = store.chatFilePath(id) else { return }
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString(path, forType: .string)
        cd_toast(page, "Copied chat path", 0)
        wake()
    }
    var canFork: Bool { chat != nil || savedText(of: page) != nil }
    func forkShown() { guard canFork else { return }; fork(chat) }
    /// Forks a chat (the shown chat when `id == nil` or `id == chat`, or a sidebar chat by id) into a
    /// new independent chat with the same transcript and working folder, then opens it.
    func fork(_ id: String?) {
        let text: String
        let baseTitle: String
        let baseFolder: String
        if id == nil || id == chat {
            guard let saved = savedText(of: page) else { return }
            text = saved
            baseTitle = (chat.flatMap { store.title($0) }) ?? titleFromFirstTurn(saved) ?? "New chat"
            baseFolder = (chat.flatMap { store.folder($0) }) ?? folder.path
        } else if let id, let saved = store.text(id) {
            text = saved
            baseTitle = store.title(id) ?? "New chat"
            baseFolder = store.folder(id) ?? folder.path
        } else {
            return
        }
        let newID = UUID().uuidString.lowercased()
        let newTitle = baseTitle.hasSuffix(" (fork)") ? baseTitle : baseTitle + " (fork)"
        store.keep(id: newID, title: newTitle, folder: baseFolder, text: text)
        if let extracted = ThreadTitlePrompts.extractConversation(fromChatJSON: text) {
            pendingForkSource[newID] = (
                source: ThreadTitleForkSource(title: baseTitle, history: extracted.transcript),
                baseTurns: extracted.turnCount
            )
        }
        cd_chats(page, chatLines)
        open(newID)
    }
    private func savedText(of p: UnsafeMutableRawPointer) -> String? {
        var cap = 262144
        while cap <= 128_000_000 {
            var buf = [CChar](repeating: 0, count: cap)
            let n = cd_save(p, &buf, Int32(buf.count))
            if n <= 0 { return nil }
            if n < Int32(cap) { return String(cString: buf) }
            cap *= 2
        }
        return nil
    }
    private func titleFromFirstTurn(_ saved: String) -> String? {
        guard let data = saved.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let turns = obj["turns"] as? [[String: Any]],
              let first = turns.first?["ask"] as? String,
              !first.isEmpty else { return nil }
        return first
    }
    /// The chat that is shown, when it is kept and no reply is running: File > Delete Chat acts on it.
    var canDelete: Bool { chat != nil && cd_running(page) == 0 }
    func deleteShown() { if let id = chat { delete(id) } }
    /// Asks for a new title, then renames a kept chat.
    func rename(_ id: String) {
        guard let current = store.title(id) else { return }
        var d = CoderDialog(title: "Rename Chat", body: "Enter a new title for this chat.")
        d.fields = [.init(value: current, hint: "Chat title")]
        d.buttons = [.init(title: "Cancel"), .init(title: "Rename", kind: .primary)]
        d.confirm = 1; d.cancel = 0; d.selectAll = true
        present(d) { [weak self] answer, values in
            guard let self else { return }
            defer { self.refocus() }
            guard answer == 1 else { return }
            let title = CoderStore.cleanTitle(values.first ?? "")
            guard !title.isEmpty else { return }
            self.manuallyRenamedChats.insert(id)
            self.titleNeedsRefinement.removeValue(forKey: id)
            self.pendingForkSource.removeValue(forKey: id)
            self.titleGenVersion[id, default: 0] += 1
            self.store.rename(id, to: title)
            self.daemonClient.updateSessionMeta(sessionID: id, title: title)
            self.cloudSync.syncMeta(chatID: id, title: title)
            cd_chats(self.page, self.chatLines)
            self.wake()
        }
    }
    /// Whether a reply is running in a chat, shown or out of view: it can't be deleted then.
    func busy(_ id: String) -> Bool { runs[id] != nil || (id == chat && cd_running(page) != 0) }
    /// Deletes a kept chat (with Undo toast restore). Deleting the one that is shown starts a new
    /// chat. Not while a reply is running in it.
    func delete(_ id: String) {
        if busy(id) { return }
        let title = store.title(id) ?? "New chat"
        // destructive: Return stays on Cancel
        var d = CoderDialog(title: "Delete this chat?", body: "“" + title + "” will be deleted from this Mac. You can undo right after deleting.")
        d.buttons = [.init(title: "Cancel"), .init(title: "Delete", kind: .danger)]
        d.confirm = 0; d.cancel = 0
        present(d) { [weak self] answer, _ in
            guard let self else { return }
            guard answer == 1 else { self.refocus(); return }
            if id == self.chat {
                guard cd_running(self.page) == 0 else { return }
                self.chat = nil; _ = cd_new(self.page); cd_current(self.page, "")
            }
            guard !self.busy(id) else { return }
            let snapMeta = self.store.meta(id)
            let snapText = self.store.text(id)
            self.unread.remove(id)
            self.needsAttention.remove(id)
            let delFolder = self.store.folder(id) ?? self.store.worktree(id)?.source
            self.cleanupCheckpoints(for: id, in: delFolder)
            if let w = self.store.worktree(id) { self.removeWorktree(w, title: title) }
            if let runID = CoderWorker.hexRunID(from: id), CoderWorker.isPhoneRun(runID) { self.store.markPhoneRunDeleted(runID, true) }
            self.forgetTitleState(for: id)
            self.store.remove(id)
            self.daemonClient.updateSessionMeta(sessionID: id, archived: true)
            if let snapMeta, let snapText {
                self.sidebarUndo = .delete(items: [(meta: snapMeta, text: snapText)])
                cd_sb_undo_show(self.page, "Deleted “" + title + "”", 2, 6.0)
            }
            cd_chats(self.page, self.chatLines)
            self.updateDockBadge()
            self.refocus(); self.wake()
        }
    }

    // ---- Sidebar grouping, archiving, snoozing, bulk actions & undo (#13875)

    func archiveChat(_ id: String) {
        guard !busy(id) else { return }
        let title = store.title(id) ?? "Chat"
        if id == chat {
            guard cd_running(page) == 0 else { return }
            chat = nil; _ = cd_new(page); cd_current(page, "")
        }
        store.setArchived(id, true)
        daemonClient.updateSessionMeta(sessionID: id, archived: true)
        cloudSync.syncMeta(chatID: id, archived: true)
        sidebarUndo = .archive(ids: [id])
        cd_sb_undo_show(page, "Archived “" + title + "”", 1, 6.0)
        cd_chats(page, chatLines)
        wake()
    }

    func unarchiveChat(_ id: String) {
        store.setArchived(id, false)
        daemonClient.updateSessionMeta(sessionID: id, archived: false)
        cloudSync.syncMeta(chatID: id, archived: false)
        cd_chats(page, chatLines)
        wake()
    }

    func snoozeChat(_ id: String, durationSeconds: TimeInterval) {
        guard durationSeconds > 0 else { return }
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        let wakeMs = nowMs + Int64(durationSeconds * 1000)
        store.setSnoozed(id, untilMs: wakeMs)
        cd_sb_now_ms(page, nowMs)
        if id == chat && cd_running(page) == 0 {
            chat = nil; _ = cd_new(page); cd_current(page, "")
        }
        cd_chats(page, chatLines)
        cd_toast(page, "Snoozed “" + (store.title(id) ?? "Chat") + "”", 0)
        wake()
    }

    func snoozeChatUntilTomorrow(_ id: String) {
        let cal = Calendar.current
        let now = Date()
        let tomorrow = cal.date(byAdding: .day, value: 1, to: now) ?? now.addingTimeInterval(86400)
        let nineAM = cal.date(bySettingHour: 9, minute: 0, second: 0, of: tomorrow) ?? tomorrow
        snoozeChat(id, durationSeconds: max(60, nineAM.timeIntervalSince(now)))
    }

    func snoozeChatCustom(_ id: String) {
        var d = CoderDialog(title: "Snooze Chat", body: "Enter how long to snooze (e.g. 30m, 2h, 1d).")
        d.fields = [.init(value: "2h", hint: "30m, 2h, 1d")]
        d.buttons = [.init(title: "Cancel"), .init(title: "Snooze", kind: .primary)]
        d.confirm = 1; d.cancel = 0; d.selectAll = true
        present(d) { [weak self] answer, values in
            guard let self else { return }
            defer { self.refocus() }
            guard answer == 1 else { return }
            let raw = (values.first ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard let secs = CoderWindow.parseSnoozeDuration(raw), secs > 0 else { return }
            self.snoozeChat(id, durationSeconds: secs)
        }
    }

    static func parseSnoozeDuration(_ raw: String) -> TimeInterval? {
        guard !raw.isEmpty else { return nil }
        let unit = raw.last!
        let numStr: String
        let mult: Double
        if unit == "m" { numStr = String(raw.dropLast()); mult = 60 }
        else if unit == "h" { numStr = String(raw.dropLast()); mult = 3600 }
        else if unit == "d" { numStr = String(raw.dropLast()); mult = 86400 }
        else if unit == "s" { numStr = String(raw.dropLast()); mult = 1 }
        else { numStr = raw; mult = 60 }
        guard let v = Double(numStr), v > 0 else { return nil }
        return v * mult
    }

    func unsnoozeChat(_ id: String) {
        store.setSnoozed(id, untilMs: 0)
        cd_chats(page, chatLines)
        wake()
    }

    private func readSelectedSidebarIDs() -> [String] {
        var buf = [CChar](repeating: 0, count: 65536)
        guard cd_sb_selected_ids(page, &buf, Int32(buf.count)) > 0 else { return [] }
        return String(cString: buf).split(separator: "\n", omittingEmptySubsequences: true).map(String.init)
    }

    func performSidebarUndo() {
        guard let snap = sidebarUndo else { return }
        sidebarUndo = nil
        switch snap {
        case .archive(let ids):
            for id in ids {
                store.setArchived(id, false)
                daemonClient.updateSessionMeta(sessionID: id, archived: false)
            }
        case .delete(let items):
            for item in items {
                store.restoreDeleted(meta: item.meta, text: item.text)
                daemonClient.updateSessionMeta(sessionID: item.meta.id, archived: false)
            }
        }
        cd_chats(page, chatLines)
        wake()
    }

    func sidebarAsked() {
        let op = cd_sb_op(page)
        switch op {
        case 3: // CP_SB_OP_BULK_ARCHIVE
            let ids = readSelectedSidebarIDs().filter { !busy($0) }
            guard !ids.isEmpty else { return }
            for id in ids {
                if id == chat && cd_running(page) == 0 {
                    chat = nil; _ = cd_new(page); cd_current(page, "")
                }
                store.setArchived(id, true)
                daemonClient.updateSessionMeta(sessionID: id, archived: true)
            }
            sidebarUndo = .archive(ids: ids)
            let msg = ids.count == 1 ? "Archived 1 chat" : "Archived \(ids.count) chats"
            cd_sb_undo_show(page, msg, 1, 6.0)
            cd_chats(page, chatLines)
            wake()
        case 4: // CP_SB_OP_BULK_RESTORE
            let ids = readSelectedSidebarIDs()
            guard !ids.isEmpty else { return }
            for id in ids {
                store.setArchived(id, false)
                daemonClient.updateSessionMeta(sessionID: id, archived: false)
            }
            cd_chats(page, chatLines)
            wake()
        case 5: // CP_SB_OP_BULK_DELETE
            let ids = readSelectedSidebarIDs().filter { !busy($0) }
            guard !ids.isEmpty else { return }
            var snaps: [(meta: CoderChat, text: String)] = []
            for id in ids {
                if id == chat && cd_running(page) == 0 {
                    chat = nil; _ = cd_new(page); cd_current(page, "")
                }
                if let m = store.meta(id), let t = store.text(id) { snaps.append((meta: m, text: t)) }
                unread.remove(id)
                let delFolder = store.folder(id) ?? store.worktree(id)?.source
                cleanupCheckpoints(for: id, in: delFolder)
                if let w = store.worktree(id) { removeWorktree(w, title: store.title(id) ?? "Chat") }
                if let runID = CoderWorker.hexRunID(from: id), CoderWorker.isPhoneRun(runID) { store.markPhoneRunDeleted(runID, true) }
                forgetTitleState(for: id)
                store.remove(id)
                daemonClient.updateSessionMeta(sessionID: id, archived: true)
            }
            if !snaps.isEmpty {
                sidebarUndo = .delete(items: snaps)
                let msg = snaps.count == 1 ? "Deleted 1 chat" : "Deleted \(snaps.count) chats"
                cd_sb_undo_show(page, msg, 2, 6.0)
            }
            cd_chats(page, chatLines)
            wake()
        case 6: // CP_SB_OP_BULK_PIN
            let ids = readSelectedSidebarIDs()
            guard !ids.isEmpty else { return }
            for id in ids {
                store.togglePin(id)
                daemonClient.updateSessionMeta(sessionID: id, pinned: store.isPinned(id))
            }
            cd_chats(page, chatLines)
            wake()
        case 7: // CP_SB_OP_UNDO
            performSidebarUndo()
        default:
            break
        }
    }
    /// A page's chat as the text the store keeps (cd_save). The buffer grows until the chat fits:
    /// a chat has no message cap (#13745), so it can outgrow any one size. Nil when it never fits.
    func savedChat(_ p: UnsafeMutableRawPointer, from size: Int = 32_000_000) -> String? {
        var cap = size
        while cap <= 1_536_000_000 {
            var out = [CChar](repeating: 0, count: cap)
            if cd_save(p, &out, Int32(cap)) > 0 { return String(cString: out) }
            cap *= 2
        }
        return nil
    }
    /// Keeps a chat: its file, and its entry in the list (at the top when new, in place when updated).
    /// The shown one, or one whose reply runs out of view.
    func keep(_ which: CoderRun? = nil, closing: Bool = false, touchUpdated: Bool = true) {
        guard closing || !retired else { return }
        let r = which ?? run, shown = r === run
        let id = (shown ? chat : r.chat) ?? pendingChatID(r) ?? UUID().uuidString.lowercased()
        guard let text = savedChat(r.page) else { return }
        let existingMeta = store.meta(id)
        let chatFolder = (shown ? folder : r.folder).path
        var name = [CChar](repeating: 0, count: 256)
        let title = cd_title(r.page, &name, Int32(name.count)) > 0 ? String(cString: name) : "New chat"
        store.keep(id: id, title: title, folder: chatFolder, text: text, worktree: madeWorktree(r, for: id), touchUpdated: touchUpdated && !closing)
        cloudSync.syncSavedChat(
            chatID: id,
                title: title,
                folder: chatFolder,
                chatJSON: text,
                pinned: store.isPinned(id),
                archived: store.isArchived(id)
            )
        if shown {
            chat = id
            cd_current(page, id)
            convexSync.setActiveConversation(CloudChatSync.conversationID(for: id))
        } else { r.chat = id; if id != chat { unread.insert(id) } }
        // the worker's queue binds to the chat once it is kept, so its run names the chat: a new
        // chat's first message and a Foreman chat start before they have an id (#13755)
        if r.bound != id { r.bound = id; bindQueue(r) }
        cd_chats(page, chatLines)
        if !closing {
            if existingMeta == nil && !autoTitledChats.contains(id) {
                let firstAsk = ThreadTitlePrompts.extractConversation(fromChatJSON: text)?.firstAsk ?? title
                maybeGenerateInitialTitle(chatID: id, firstMessage: firstAsk, folderPath: chatFolder)
            } else if let pending = pendingForkSource[id],
                      let extracted = ThreadTitlePrompts.extractConversation(fromChatJSON: text),
                      extracted.turnCount > pending.baseTurns {
                pendingForkSource.removeValue(forKey: id)
                maybeGenerateInitialTitle(
                    chatID: id,
                    firstMessage: extracted.lastAsk,
                    folderPath: chatFolder,
                    forkSource: pending.source,
                    allowOverwriteRenamed: true
                )
            }
        }
    }

    // MARK: - Automatic & Manual Conversation Title Generation (T3-parity, Gemini-credits-first)

    func configureTitleGenerator() {
        ChatTitleGenerator.shared.localServerProvider = {
            guard LocalModelServer.shared.isReady else { return nil }
            return (LocalModelServer.baseURL, LocalModelStore.entry.id)
        }
        ChatTitleGenerator.shared.hostedGatewayProvider = { _, _ in
            guard FeatureFlags.isOn(.account),
                  MacAccount.shared.loggedIn,
                  let tok = MacAccount.shared.store.load()?.access, !tok.isEmpty else {
                return nil
            }
            return "Bearer " + tok
        }
    }

    func forgetTitleState(for id: String) {
        autoTitledChats.remove(id)
        titleNeedsRefinement.removeValue(forKey: id)
        manuallyRenamedChats.remove(id)
        pendingForkSource.removeValue(forKey: id)
        titleGenVersion[id, default: 0] += 1
    }

    func maybeGenerateInitialTitle(
        chatID: String,
        firstMessage: String,
        folderPath: String,
        forkSource: ThreadTitleForkSource? = nil,
        allowOverwriteRenamed: Bool = false
    ) {
        guard !manuallyRenamedChats.contains(chatID),
              !firstMessage.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return
        }
        if !allowOverwriteRenamed, store.meta(chatID)?.renamed == true {
            return
        }
        autoTitledChats.insert(chatID)
        let version = titleGenVersion[chatID, default: 0] + 1
        titleGenVersion[chatID] = version
        ChatTitleGenerator.shared.generateInitialTitle(
            message: firstMessage,
            folderPath: folderPath,
            forkSource: forkSource
        ) { [weak self] result in
            guard let self, let result else { return }
            self.applyGeneratedTitle(
                chatID: chatID,
                result: result,
                expectedVersion: version,
                expectedCurrentTitle: nil,
                allowOverwriteRenamed: allowOverwriteRenamed
            )
        }
    }

    func maybeRefineTitleAfterTurn(chatID: String) {
        guard !manuallyRenamedChats.contains(chatID),
              let previousAutoTitle = titleNeedsRefinement.removeValue(forKey: chatID),
              let meta = store.meta(chatID),
              meta.title == previousAutoTitle,
              let chatJSON = store.text(chatID) else {
            return
        }
        let version = titleGenVersion[chatID, default: 0] + 1
        titleGenVersion[chatID] = version
        ChatTitleGenerator.shared.regenerateTitle(
            previousTitle: previousAutoTitle,
            chatJSON: chatJSON,
            folderPath: meta.folder
        ) { [weak self] result in
            guard let self, let result else { return }
            self.applyGeneratedTitle(
                chatID: chatID,
                result: result,
                expectedVersion: version,
                expectedCurrentTitle: previousAutoTitle,
                allowOverwriteRenamed: true
            )
        }
    }

    /// Sidebar right-click > Regenerate Title: regenerates the title from the full conversation.
    func regenerateTitle(_ id: String) {
        guard let meta = store.meta(id),
              let chatJSON = store.text(id) else {
            return
        }
        manuallyRenamedChats.remove(id)
        titleNeedsRefinement.removeValue(forKey: id)
        autoTitledChats.insert(id)
        let version = titleGenVersion[id, default: 0] + 1
        titleGenVersion[id] = version
        cd_toast(page, "Generating title…", 0)
        wake()
        ChatTitleGenerator.shared.regenerateTitle(
            previousTitle: meta.title,
            chatJSON: chatJSON,
            folderPath: meta.folder
        ) { [weak self] result in
            guard let self else { return }
            guard let result else {
                cd_toast(self.page, "Couldn’t generate title (no Gemini or local model available)", 0)
                self.wake()
                return
            }
            self.applyGeneratedTitle(
                chatID: id,
                result: result,
                expectedVersion: version,
                expectedCurrentTitle: nil,
                allowOverwriteRenamed: true,
                trackRefinement: false
            )
        }
    }

    private func applyGeneratedTitle(
        chatID: String,
        result: TitleGenerationResult,
        expectedVersion: Int,
        expectedCurrentTitle: String?,
        allowOverwriteRenamed: Bool,
        trackRefinement: Bool = true
    ) {
        guard titleGenVersion[chatID] == expectedVersion,
              !manuallyRenamedChats.contains(chatID),
              let meta = store.meta(chatID) else {
            return
        }
        if !allowOverwriteRenamed && meta.renamed == true { return }
        if let expectedCurrentTitle, meta.title != expectedCurrentTitle { return }
        let cleaned = CoderStore.cleanTitle(result.title)
        guard !cleaned.isEmpty else { return }
        if trackRefinement && result.needsRefinement {
            titleNeedsRefinement[chatID] = cleaned
        } else {
            titleNeedsRefinement.removeValue(forKey: chatID)
        }
        if cleaned != meta.title {
            store.rename(chatID, to: cleaned)
            daemonClient.updateSessionMeta(sessionID: chatID, title: cleaned)
            cloudSync.syncMeta(chatID: chatID, title: cleaned)
            cd_chats(page, chatLines)
            wake()
        }
    }

    // MARK: - Unified Cloud Chat Sync (#14093) & Convex Multi-Device Sync (#14159)

    private func applyRemoteConversation(_ remote: RemoteCloudConversation) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            let id = self.cloudSync.localChatID(for: remote.conversationID)
            // Never overwrite an actively streaming local Desktop worker turn in place.
            if (id == self.chat && cd_running(self.page) != 0) || self.runs[id] != nil {
                return
            }
            let ws = remote.workspace.isEmpty ? self.folder.path : remote.workspace
            self.store.keep(id: id, title: remote.title, folder: ws, text: remote.chatJSON)
            if self.store.isArchived(id) != remote.archived {
                self.store.setArchived(id, remote.archived)
            }
            if self.store.isPinned(id) != remote.pinned {
                self.store.togglePin(id)
            }
            cd_chats(self.page, self.chatLines)
            self.wake()
        }
    }

    func setupCloudChatSync() {
        // Zero-spinner cold-start hydration from ConvexDesktopSync disk cache.
        if let bal = convexSync.cachedBalance {
            MacAccount.shared.applySyncedBalance(
                paidMsat: Int64(bal.paidMsat),
                promoMicros: Int64(bal.promoMicros),
                promoNearestExpiryMs: bal.promoNearestExpiryMs.map { Int64($0) }
            )
        }
        if !convexSync.cachedProjects.isEmpty {
            MacAccount.shared.applySyncedProjects(count: convexSync.cachedProjects.count)
        }
        if let ref = convexSync.cachedReferralStats {
            MacAccount.shared.applySyncedReferralStats(code: ref.code, activatedCount: Int(ref.activatedCount))
        }

        cloudSync.onRemoteConversation = { [weak self] remote in
            self?.applyRemoteConversation(remote)
        }
        // Always record deterministic SHA-256 sync:applySync payloads in ~/.openagents/desktop/sync-outbox.jsonl
        // so $0 offline Inkling 2 Mini and oa-worker turns replay idempotently on reconnect.
        cloudSync.onApplySyncPayload = { [weak self] payload in
            self?.convexSync.enqueueApplySync(payload)
        }
        cloudSync.preferConvexSync = { [weak self] in
            self?.convexSync.isStarted == true
        }

        convexSync.onRemoteConversation = { [weak self] remote in
            self?.applyRemoteConversation(remote)
        }
        convexSync.onBalanceUpdated = { bal in
            MacAccount.shared.applySyncedBalance(
                paidMsat: Int64(bal.paidMsat),
                promoMicros: Int64(bal.promoMicros),
                promoNearestExpiryMs: bal.promoNearestExpiryMs.map { Int64($0) }
            )
        }
        convexSync.onProjectsUpdated = { projects in
            MacAccount.shared.applySyncedProjects(count: projects.count)
        }
        convexSync.onReferralStatsUpdated = { stats in
            MacAccount.shared.applySyncedReferralStats(code: stats.code, activatedCount: Int(stats.activatedCount))
        }

        NotificationCenter.default.addObserver(forName: AppAuth.didChangeSession, object: nil, queue: .main) { [weak self] _ in
            self?.refreshCloudChatSync()
        }
        refreshCloudChatSync()
    }

    func refreshCloudChatSync() {
        if FeatureFlags.isOn(.account) && MacAccount.shared.loggedIn {
            let enrolledName = UserDefaults.standard.string(forKey: Self.enrolledComputerKey) ?? ""
            let shouldEnroll = !enrolledName.isEmpty
            let admittedRoots = shouldEnroll ? currentAdmittedWorkspaceRoots() : []
            if let currentChat = chat {
                convexSync.setActiveConversation(CloudChatSync.conversationID(for: currentChat))
            }
            convexSync.startInBackground { [weak self] started in
                guard let self else { return }
                if started {
                    self.cloudSync.stopLiveStream()
                    if shouldEnroll {
                        Task.detached { [weak self] in
                            await self?.convexSync.setEnrolled(true, workspaceRoots: admittedRoots, label: enrolledName)
                        }
                    }
                } else {
                    // Fallback to legacy HTTP/SSE sync when server has not advertised a Convex deployment URL.
                    self.cloudSync.startLiveStream()
                    Task.detached { [weak self] in
                        _ = await self?.cloudSync.flushOutbox(ignoreBackoff: false)
                    }
                }
            }
        } else {
            cloudSync.stopLiveStream()
            let syncToStop = convexSync
            Task.detached { await syncToStop.stop() }
        }
    }
}
