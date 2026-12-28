import AppKit
import CoreGraphics
import Foundation

// MARK: - OpenAgents Desktop Slash Command Preview Box Above Composer
// Strictly filtered through `PureGpuPluginRegistryState` (`04-zero-core-all-plugins-audit.md`):
// only `/plugins` and `/exit` are irreducible kernel commands; every other command appears
// strictly when its owning `psionic/*` plugin is enabled.

struct ComposerSlashCommandDescriptor: Equatable {
    let id: String
    let label: String
    let usage: String
    let description: String
    let icon: ZeronIconId
    let insertsWithSpace: Bool
    /// `nil` = irreducible host kernel command (always reachable even in Bare Model Mode).
    let ownerPluginId: String?
}

@MainActor
final class PureGpuSlashMenuState {
    static let catalog: [ComposerSlashCommandDescriptor] = [
        // Irreducible Host Kernel Commands (always visible, even with 0 plugins enabled)
        ComposerSlashCommandDescriptor(
            id: "plugins",
            label: "/plugins",
            usage: "",
            description: "Open Plugins Control Center to enable or disable features",
            icon: .sparkle,
            insertsWithSpace: false,
            ownerPluginId: nil
        ),
        ComposerSlashCommandDescriptor(
            id: "exit",
            label: "/exit",
            usage: "",
            description: "Quit Psionic Code",
            icon: .closeX,
            insertsWithSpace: false,
            ownerPluginId: nil
        ),

        // Plugin-Owned Commands (only shown when owning plugin is enabled)
        ComposerSlashCommandDescriptor(
            id: "tbench",
            label: "/tbench",
            usage: "[task | verify | stop]",
            description: "Load a Terminal-Bench container task with live status & verifier",
            icon: .terminal,
            insertsWithSpace: false,
            ownerPluginId: DesktopPluginId.tbench
        ),
        ComposerSlashCommandDescriptor(
            id: "plan",
            label: "/plan",
            usage: "[task]",
            description: "Switch to Plan mode for read-only exploration and step-by-step planning",
            icon: .checklist,
            insertsWithSpace: true,
            ownerPluginId: DesktopPluginId.coreCodingHarness
        ),
        ComposerSlashCommandDescriptor(
            id: "compact",
            label: "/compact",
            usage: "[focus]",
            description: "Summarize and compact conversation context",
            icon: .wrapText,
            insertsWithSpace: true,
            ownerPluginId: DesktopPluginId.coreCodingHarness
        ),
        ComposerSlashCommandDescriptor(
            id: "model",
            label: "/model",
            usage: "[name]",
            description: "Switch the active model (Local Metal PQ4A or Cloud TEE)",
            icon: .sparkle,
            insertsWithSpace: false,
            ownerPluginId: DesktopPluginId.coreSessionCommands
        ),
        ComposerSlashCommandDescriptor(
            id: "diff",
            label: "/diff",
            usage: "",
            description: "Open unified or split workspace diff viewer",
            icon: .document,
            insertsWithSpace: false,
            ownerPluginId: DesktopPluginId.files
        ),
        ComposerSlashCommandDescriptor(
            id: "split",
            label: "/split",
            usage: "",
            description: "Toggle binary split chat panes",
            icon: .panelLeft,
            insertsWithSpace: false,
            ownerPluginId: DesktopPluginId.split
        ),
        ComposerSlashCommandDescriptor(
            id: "files",
            label: "/files",
            usage: "",
            description: "Toggle workspace file tree in sidebar",
            icon: .folder,
            insertsWithSpace: false,
            ownerPluginId: DesktopPluginId.files
        ),
        ComposerSlashCommandDescriptor(
            id: "settings",
            label: "/settings",
            usage: "",
            description: "Open desktop settings and sidebar preferences",
            icon: .infoCircle,
            insertsWithSpace: false,
            ownerPluginId: DesktopPluginId.coreSessionCommands
        ),
        ComposerSlashCommandDescriptor(
            id: "fenix",
            label: "/fenix",
            usage: "[status | diff | reset]",
            description: "Inspect or reset the Fenix CoW sandbox overlay",
            icon: .gitBranch,
            insertsWithSpace: true,
            ownerPluginId: DesktopPluginId.fenixSandbox
        ),
        ComposerSlashCommandDescriptor(
            id: "rsi",
            label: "/rsi",
            usage: "[goal | status]",
            description: "Recursively self-improve a repo, agent, or workflow",
            icon: .terminal,
            insertsWithSpace: true,
            ownerPluginId: DesktopPluginId.goalsRsi
        ),
        ComposerSlashCommandDescriptor(
            id: "clear",
            label: "/clear",
            usage: "",
            description: "Clear draft and start a fresh conversation",
            icon: .closeX,
            insertsWithSpace: false,
            ownerPluginId: DesktopPluginId.coreSessionCommands
        ),
        ComposerSlashCommandDescriptor(
            id: "remember",
            label: "/remember",
            usage: "<instruction>",
            description: "Save a standing instruction across sessions or project memory",
            icon: .pen,
            insertsWithSpace: true,
            ownerPluginId: DesktopPluginId.coreMemory
        ),
        ComposerSlashCommandDescriptor(
            id: "help",
            label: "/help",
            usage: "",
            description: "Open command palette and keyboard shortcuts",
            icon: .search,
            insertsWithSpace: false,
            ownerPluginId: DesktopPluginId.coreSessionCommands
        )
    ]

    var isOpen: Bool = false
    var query: String = ""
    var selectedIndex: Int = 0
    var dismissedForDraft: String? = nil
    var popoverRect: CGRect = .zero
    var lastFiltered: [ComposerSlashCommandDescriptor] = []

    /// Detects an active leading `/` slash command prefix (mirrors `packages/shared/src/composer.ts`).
    static func detectSlashTrigger(_ text: String, tbenchEnabled: Bool) -> String? {
        guard !text.contains("\n") else { return nil }
        let trimmedLeft = text.drop(while: { $0 == " " || $0 == "\t" })
        guard trimmedLeft.hasPrefix("/") else { return nil }
        if trimmedLeft.contains(" ") || trimmedLeft.contains("\t") {
            return nil
        }
        let lower = String(trimmedLeft).lowercased()
        if tbenchEnabled && (lower == "/tbench" || lower == "/bench") {
            return nil
        }
        return String(trimmedLeft.dropFirst())
    }

    var filteredCommands: [ComposerSlashCommandDescriptor] {
        lastFiltered
    }

    func recomputeFiltered(registry: PureGpuPluginRegistryState) -> [ComposerSlashCommandDescriptor] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        var prefixMatches: [ComposerSlashCommandDescriptor] = []
        var subMatches: [ComposerSlashCommandDescriptor] = []
        for cmd in Self.catalog {
            if let owner = cmd.ownerPluginId, !registry.isEnabled(owner) {
                continue
            }
            if q.isEmpty {
                prefixMatches.append(cmd)
                continue
            }
            let idLower = cmd.id.lowercased()
            if idLower.hasPrefix(q) {
                prefixMatches.append(cmd)
            } else if idLower.contains(q) || cmd.description.lowercased().contains(q) {
                subMatches.append(cmd)
            }
        }
        lastFiltered = prefixMatches + subMatches
        return lastFiltered
    }

    func moveSelection(delta: Int) {
        let list = lastFiltered
        guard !list.isEmpty else {
            selectedIndex = 0
            return
        }
        let count = list.count
        selectedIndex = ((selectedIndex + delta) % count + count) % count
    }

    func close(dismissDraft: String? = nil) {
        isOpen = false
        popoverRect = .zero
        if let dismissDraft {
            dismissedForDraft = dismissDraft
        }
    }
}

// MARK: - PureGpuDesktopEngine Slash Command Preview Popover Extension

extension PureGpuDesktopEngine {
    static let slashPopoverMaxVisibleRows: Int = 7
    static let slashPopoverHeaderH: Float = 30.0
    static let slashPopoverRowH: Float = 34.0
    static let slashPopoverFooterH: Float = 6.0

    func updateSlashMenuForComposerText() {
        guard activeScreen == .minimalChat else {
            slashMenu.close()
            return
        }
        if tbenchWorkbench.isOpen || zeronSuite.cmdOpen || pluginRegistry.isControlCenterOpen {
            slashMenu.close()
            return
        }
        if let dismissed = slashMenu.dismissedForDraft, dismissed != composerText {
            slashMenu.dismissedForDraft = nil
        }
        guard let q = PureGpuSlashMenuState.detectSlashTrigger(
            composerText,
            tbenchEnabled: isPluginEnabled(DesktopPluginId.tbench)
        ) else {
            slashMenu.isOpen = false
            slashMenu.popoverRect = .zero
            return
        }
        if slashMenu.dismissedForDraft == composerText {
            slashMenu.isOpen = false
            slashMenu.popoverRect = .zero
            return
        }
        let changed = (slashMenu.query != q || !slashMenu.isOpen)
        slashMenu.query = q
        let matches = slashMenu.recomputeFiltered(registry: pluginRegistry)
        if matches.isEmpty {
            slashMenu.isOpen = false
            slashMenu.popoverRect = .zero
            return
        }
        slashMenu.isOpen = true
        if changed {
            slashMenu.selectedIndex = 0
        } else {
            slashMenu.selectedIndex = min(max(0, slashMenu.selectedIndex), matches.count - 1)
        }
    }

    func computeSlashPopoverHeight(vh: Float) -> Float {
        let count = min(max(slashMenu.filteredCommands.count, 1), Self.slashPopoverMaxVisibleRows)
        let rawH = Self.slashPopoverHeaderH + Float(count) * Self.slashPopoverRowH + Self.slashPopoverFooterH
        let maxAvail = max(120.0, vh - Self.windowDragBarHeightPt - minimalChat.zeronComposerH - 80.0)
        return min(rawH, maxAvail)
    }

    @discardableResult
    func applySlashCommandSelection(at index: Int, fillOnly: Bool) -> (nextText: String?, didExecute: Bool) {
        let list = slashMenu.recomputeFiltered(registry: pluginRegistry)
        guard index >= 0 && index < list.count else { return (nil, false) }
        let cmd = list[index]
        slashMenu.close()

        if fillOnly {
            if cmd.id == "tbench" && isPluginEnabled(DesktopPluginId.tbench) {
                let next = "/tbench "
                composerText = next
                openTBenchWorkbenchPicker(query: "")
                return (next, false)
            }
            let next = cmd.label + " "
            composerText = next
            return (next, false)
        }

        if cmd.insertsWithSpace {
            if cmd.id == "plan" {
                permissionMode = .plan
                if liveZeratulEnabled, let sid = activeSessionId {
                    Task { @MainActor [weak self] in
                        await self?.daemonClient.updatePermissionMode(sessionId: sid, permissionMode: PermissionMode.plan.rawValue)
                    }
                }
            }
            let next = cmd.label + " "
            composerText = next
            return (next, false)
        }

        composerText = ""
        switch cmd.id {
        case "plugins":
            openPluginsControlCenter()
        case "exit":
            if pluginRegistry.ledgerPathOverride == nil {
                NSApp.terminate(nil)
            }
        case "tbench":
            if isPluginEnabled(DesktopPluginId.tbench) {
                openTBenchWorkbenchPicker(query: "")
            }
        case "model":
            minimalChat.zeronAddMenuOpen = false
            minimalChat.zeronContextHoverOpen = false
            minimalChat.zeronRepoMenuOpen = false
            minimalChat.zeronModelMenuOpen = true
        case "diff":
            if isPluginEnabled(DesktopPluginId.files) {
                openZeronDiffViewer()
            }
        case "split":
            if isPluginEnabled(DesktopPluginId.split) {
                toggleZeronSplitPanes()
            }
        case "files":
            if isPluginEnabled(DesktopPluginId.files) {
                minimalChatSidebar.isOpen = true
                minimalChatSidebar.activeTab = .files
                ensureZeronFileTreePopulated(force: false)
            }
        case "settings":
            sidebarErgo.settingsOpen = true
        case "clear":
            startNewLiveMinimalChatSession()
        case "help":
            openCommandPalette(query: "")
        default:
            submitMinimalChatPrompt(cmd.label)
        }
        return ("", true)
    }

    func tryHandleDesktopSlashCommand(_ trimmed: String) -> Bool {
        let lower = trimmed.lowercased()
        switch lower {
        case "/plugins", "/plugin":
            openPluginsControlCenter()
            return true
        case "/exit", "/quit", "/q":
            if pluginRegistry.ledgerPathOverride == nil {
                NSApp.terminate(nil)
            }
            return true
        case "/clear":
            guard isPluginEnabled(DesktopPluginId.coreSessionCommands) else { return false }
            startNewLiveMinimalChatSession()
            return true
        case "/diff":
            guard isPluginEnabled(DesktopPluginId.files) else { return false }
            openZeronDiffViewer()
            return true
        case "/split":
            guard isPluginEnabled(DesktopPluginId.split) else { return false }
            toggleZeronSplitPanes()
            return true
        case "/files":
            guard isPluginEnabled(DesktopPluginId.files) else { return false }
            minimalChatSidebar.isOpen = true
            minimalChatSidebar.activeTab = .files
            ensureZeronFileTreePopulated(force: false)
            return true
        case "/settings":
            guard isPluginEnabled(DesktopPluginId.coreSessionCommands) else { return false }
            sidebarErgo.settingsOpen = true
            return true
        case "/model":
            guard isPluginEnabled(DesktopPluginId.coreSessionCommands) else { return false }
            minimalChat.zeronModelMenuOpen = true
            return true
        case "/help":
            guard isPluginEnabled(DesktopPluginId.coreSessionCommands) else { return false }
            openCommandPalette(query: "")
            return true
        case "/plan":
            guard isPluginEnabled(DesktopPluginId.coreCodingHarness) else { return false }
            permissionMode = .plan
            if liveZeratulEnabled, let sid = activeSessionId {
                Task { @MainActor [weak self] in
                    await self?.daemonClient.updatePermissionMode(sessionId: sid, permissionMode: PermissionMode.plan.rawValue)
                }
            }
            return true
        default:
            if lower.hasPrefix("/plan ") && isPluginEnabled(DesktopPluginId.coreCodingHarness) {
                permissionMode = .plan
                if liveZeratulEnabled, let sid = activeSessionId {
                    Task { @MainActor [weak self] in
                        await self?.daemonClient.updatePermissionMode(sessionId: sid, permissionMode: PermissionMode.plan.rawValue)
                    }
                }
            }
            return false
        }
    }

    func renderZeronSlashCommandPreviewPopover(
        colX: Float,
        colW: Float,
        anchorBottomY: Float,
        vh: Float,
        fadeA: Float,
        fullClip: SIMD4<Float>,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        let list = slashMenu.recomputeFiltered(registry: pluginRegistry)
        guard slashMenu.isOpen && !list.isEmpty else {
            slashMenu.popoverRect = .zero
            return
        }

        let maxVis = Self.slashPopoverMaxVisibleRows
        let visCount = min(list.count, maxVis)
        let headerH = Self.slashPopoverHeaderH
        let rowH = Self.slashPopoverRowH
        let popH = computeSlashPopoverHeight(vh: vh)
        let popW = colW
        let popX = colX
        let popY = anchorBottomY - popH
        let rect = CGRect(x: CGFloat(popX), y: CGFloat(popY), width: CGFloat(popW), height: CGFloat(popH))
        slashMenu.popoverRect = rect
        minimalChat.zeronActivePopoverRect = rect

        let solidCard = SIMD4<Float>(0.024, 0.048, 0.092, fadeA)
        pushSlab(popX, popY, popW, popH, fullClip, solidCard, ZeronDark.withAlpha(ZeronDark.borderStrong, fadeA), 10, 24, 0, 12, 1.0, 0, 0.92, 0)

        let hdrLeft = slashMenu.query.isEmpty ? "Commands" : "Commands · \(list.count)"
        pushText(hdrLeft, popX + 14, popY + 19.5, .sansBold, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), fullClip, 0)
        let hdrHint = "↑↓ move · Tab fill · Enter pick"
        let hintW = atlas.measureWidth(hdrHint, style: .monoStat)
        if popW > hintW + 140 {
            pushText(hdrHint, popX + popW - 14 - hintW, popY + 19.5, .monoStat, ZeronDark.withAlpha(ZeronDark.textTertiary, fadeA), fullClip, 0)
        }
        pushSlab(popX + 10, popY + headerH - 1, popW - 20, 1, fullClip, ZeronDark.withAlpha(ZeronDark.borderSubtle, fadeA), .zero, 0, 0, 0, 6, 0, 0, 0, 0)

        let sel = min(max(0, slashMenu.selectedIndex), list.count - 1)
        let startIdx: Int
        if list.count <= maxVis {
            startIdx = 0
        } else {
            let half = maxVis / 2
            startIdx = min(max(0, sel - half), list.count - maxVis)
        }

        let listTopY = popY + headerH + 2.0
        let listBottomY = popY + popH - 4.0
        let listClip = SIMD4<Float>(popX + 6, listTopY, popX + popW - 8, listBottomY)

        for offset in 0..<visCount {
            let idx = startIdx + offset
            let cmd = list[idx]
            let ry = listTopY + Float(offset) * rowH
            if ry + rowH > listBottomY + 2 { break }

            let isSel = (idx == sel)
            let isHov = (currentHoveredHit == .zeronSlashCommandRow(idx))
            if isSel || isHov {
                pushSlab(
                    popX + 8, ry + 1, popW - 16, rowH - 2,
                    listClip,
                    ZeronDark.withAlpha(isSel ? ZeronDark.selectedWash : ZeronDark.hoverWash, fadeA),
                    ZeronDark.withAlpha(isSel ? ZeronDark.accentBright : ZeronDark.border, fadeA),
                    5, 0, 0, 12, 2.0, isSel ? 1.0 : 0.0, isSel ? 0.78 : 0.40, 0
                )
            }

            let iconCol = isSel ? ZeronDark.accentBright : ZeronDark.textTertiary
            pushSlab(popX + 16, ry + 9.5, 15, 15, listClip, .zero, ZeronDark.withAlpha(iconCol, fadeA), 0, 0, 0, 15, cmd.icon.rawValue, 0, 0, 0)

            let lblX = popX + 38
            let lblW = atlas.measureWidth(cmd.label, style: .sansBold)
            pushText(cmd.label, lblX, ry + 21.5, .sansBold, ZeronDark.withAlpha(isSel ? ZeronDark.accentBright : ZeronDark.textPrimary, fadeA), listClip, 0)

            var detailStartX = lblX + lblW + 8
            if !cmd.usage.isEmpty {
                let uw = atlas.measureWidth(cmd.usage, style: .monoStat)
                let usageClip = SIMD4<Float>(detailStartX, ry, min(popX + popW * 0.56, detailStartX + uw + 4), ry + rowH)
                if usageClip.z > usageClip.x + 12 {
                    pushText(cmd.usage, detailStartX, ry + 21.0, .monoStat, ZeronDark.withAlpha(ZeronDark.textTertiary, fadeA), usageClip, 0)
                    detailStartX = usageClip.z + 10
                }
            } else {
                detailStartX = max(detailStartX, popX + 132)
            }

            let descClip = SIMD4<Float>(detailStartX, ry, popX + popW - 18, ry + rowH)
            if descClip.z > descClip.x + 30 {
                pushText(cmd.description, detailStartX, ry + 21.5, .sansSmall, ZeronDark.withAlpha(isSel ? ZeronDark.textPrimary : ZeronDark.textSecondary, fadeA), descClip, 0)
            }

            registerHit(.zeronSlashCommandRow(idx), popX + 8, ry + 1, popW - 16, rowH - 2, .button, "\(cmd.label) — \(cmd.description)")
        }

        if list.count > maxVis {
            let trackH = max(24.0, (listBottomY - listTopY) - 8.0)
            let thumbH = max(20.0, trackH * (Float(maxVis) / Float(list.count)))
            let frac = Float(startIdx) / Float(max(list.count - maxVis, 1))
            let thumbY = listTopY + 4.0 + frac * (trackH - thumbH)
            pushSlab(popX + popW - 5.0, thumbY, 3.0, thumbH, fullClip, ZeronDark.withAlpha(ZeronDark.accent, 0.58 * fadeA), .zero, 1.5, 0, 0, 6, 0, 0, 0, 0)
        }
    }
}
