import AppKit
import CoreGraphics
import Foundation

// MARK: - OpenAgents Desktop Slash Command Preview Box Above Composer
// Mirrors `packages/shared/src/composer-slash.ts` + `packages/ui/src/ai/composer/mentionPopover.ts`
// rendered in Psionic × UNN pure-GPU switchglass directly above the floating composer deck.

struct ComposerSlashCommandDescriptor: Equatable {
    let id: String
    let label: String
    let usage: String
    let description: String
    let icon: ZeronIconId
    let insertsWithSpace: Bool
}

@MainActor
final class PureGpuSlashMenuState {
    static let catalog: [ComposerSlashCommandDescriptor] = [
        ComposerSlashCommandDescriptor(
            id: "tbench",
            label: "/tbench",
            usage: "[task | verify | stop]",
            description: "Load a Terminal-Bench container task with live status & verifier",
            icon: .terminal,
            insertsWithSpace: false
        ),
        ComposerSlashCommandDescriptor(
            id: "plan",
            label: "/plan",
            usage: "[task]",
            description: "Switch to Plan mode for read-only exploration and step-by-step planning",
            icon: .checklist,
            insertsWithSpace: true
        ),
        ComposerSlashCommandDescriptor(
            id: "compact",
            label: "/compact",
            usage: "[focus]",
            description: "Summarize and compact conversation context",
            icon: .wrapText,
            insertsWithSpace: true
        ),
        ComposerSlashCommandDescriptor(
            id: "model",
            label: "/model",
            usage: "[name]",
            description: "Switch the active model (Local Metal PQ4A or Cloud TEE)",
            icon: .sparkle,
            insertsWithSpace: false
        ),
        ComposerSlashCommandDescriptor(
            id: "diff",
            label: "/diff",
            usage: "",
            description: "Open unified or split workspace diff viewer",
            icon: .document,
            insertsWithSpace: false
        ),
        ComposerSlashCommandDescriptor(
            id: "split",
            label: "/split",
            usage: "",
            description: "Toggle binary split chat panes",
            icon: .panelLeft,
            insertsWithSpace: false
        ),
        ComposerSlashCommandDescriptor(
            id: "files",
            label: "/files",
            usage: "",
            description: "Toggle workspace file tree in sidebar",
            icon: .folder,
            insertsWithSpace: false
        ),
        ComposerSlashCommandDescriptor(
            id: "settings",
            label: "/settings",
            usage: "",
            description: "Open desktop settings and sidebar preferences",
            icon: .infoCircle,
            insertsWithSpace: false
        ),
        ComposerSlashCommandDescriptor(
            id: "fenix",
            label: "/fenix",
            usage: "[status | diff | reset]",
            description: "Inspect or reset the Fenix CoW sandbox overlay",
            icon: .gitBranch,
            insertsWithSpace: true
        ),
        ComposerSlashCommandDescriptor(
            id: "infer",
            label: "/infer",
            usage: "[local | cloud | status]",
            description: "Route inference to Local Metal PQ4A or a connected GPU host",
            icon: .sparkle,
            insertsWithSpace: true
        ),
        ComposerSlashCommandDescriptor(
            id: "rsi",
            label: "/rsi",
            usage: "[goal | status]",
            description: "Recursively self-improve a repo, agent, or workflow",
            icon: .terminal,
            insertsWithSpace: true
        ),
        ComposerSlashCommandDescriptor(
            id: "clear",
            label: "/clear",
            usage: "",
            description: "Clear draft and start a fresh conversation",
            icon: .closeX,
            insertsWithSpace: false
        ),
        ComposerSlashCommandDescriptor(
            id: "docs",
            label: "/docs",
            usage: "[prompt]",
            description: "Open or draft a living team doc alongside this thread",
            icon: .document,
            insertsWithSpace: true
        ),
        ComposerSlashCommandDescriptor(
            id: "remember",
            label: "/remember",
            usage: "<instruction>",
            description: "Save a standing instruction across sessions or project memory",
            icon: .pen,
            insertsWithSpace: true
        ),
        ComposerSlashCommandDescriptor(
            id: "help",
            label: "/help",
            usage: "",
            description: "Open command palette and keyboard shortcuts",
            icon: .search,
            insertsWithSpace: false
        )
    ]

    var isOpen: Bool = false
    var query: String = ""
    var selectedIndex: Int = 0
    var dismissedForDraft: String? = nil
    var popoverRect: CGRect = .zero

    /// Detects an active leading `/` slash command prefix (mirrors `packages/shared/src/composer.ts`).
    /// Yields to `TBenchWorkbenchPickerState` once `/tbench` or `/bench` is complete or followed by args.
    static func detectSlashTrigger(_ text: String) -> String? {
        guard !text.contains("\n") else { return nil }
        let trimmedLeft = text.drop(while: { $0 == " " || $0 == "\t" })
        guard trimmedLeft.hasPrefix("/") else { return nil }
        // Only trigger while typing the slash command token itself (before first space)
        if trimmedLeft.contains(" ") || trimmedLeft.contains("\t") {
            return nil
        }
        let lower = String(trimmedLeft).lowercased()
        if lower == "/tbench" || lower == "/bench" {
            return nil
        }
        return String(trimmedLeft.dropFirst())
    }

    var filteredCommands: [ComposerSlashCommandDescriptor] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if q.isEmpty {
            return Self.catalog
        }
        var prefixMatches: [ComposerSlashCommandDescriptor] = []
        var subMatches: [ComposerSlashCommandDescriptor] = []
        for cmd in Self.catalog {
            let idLower = cmd.id.lowercased()
            if idLower.hasPrefix(q) {
                prefixMatches.append(cmd)
            } else if idLower.contains(q) || cmd.description.lowercased().contains(q) {
                subMatches.append(cmd)
            }
        }
        return prefixMatches + subMatches
    }

    func moveSelection(delta: Int) {
        let list = filteredCommands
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
        if tbenchWorkbench.isOpen || zeronSuite.cmdOpen {
            slashMenu.close()
            return
        }
        if let dismissed = slashMenu.dismissedForDraft, dismissed != composerText {
            slashMenu.dismissedForDraft = nil
        }
        guard let q = PureGpuSlashMenuState.detectSlashTrigger(composerText) else {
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
        let matches = slashMenu.filteredCommands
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

    /// Applies the selected or clicked slash command.
    /// Returns `(nextComposerText, shouldClearComposer)` so the Airlock `NSTextField` stays in sync.
    @discardableResult
    func applySlashCommandSelection(at index: Int, fillOnly: Bool) -> (nextText: String?, didExecute: Bool) {
        let list = slashMenu.filteredCommands
        guard index >= 0 && index < list.count else { return (nil, false) }
        let cmd = list[index]
        slashMenu.close()

        if fillOnly {
            if cmd.id == "tbench" {
                let next = "/tbench "
                composerText = next
                openTBenchWorkbenchPicker(query: "")
                return (next, false)
            }
            let next = cmd.label + " "
            composerText = next
            return (next, false)
        }

        // Enter / Click: immediate local actions execute right away; argument commands prefill `/<cmd> `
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
        case "tbench":
            openTBenchWorkbenchPicker(query: "")
        case "model":
            minimalChat.zeronAddMenuOpen = false
            minimalChat.zeronContextHoverOpen = false
            minimalChat.zeronRepoMenuOpen = false
            minimalChat.zeronModelMenuOpen = true
        case "diff":
            openZeronDiffViewer()
        case "split":
            toggleZeronSplitPanes()
        case "files":
            minimalChatSidebar.isOpen = true
            minimalChatSidebar.activeTab = .files
            ensureZeronFileTreePopulated(force: false)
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

    /// Intercepts standalone slash commands submitted directly by pressing Enter in live mode.
    func tryHandleDesktopSlashCommand(_ trimmed: String) -> Bool {
        let lower = trimmed.lowercased()
        switch lower {
        case "/clear":
            startNewLiveMinimalChatSession()
            return true
        case "/diff":
            openZeronDiffViewer()
            return true
        case "/split":
            toggleZeronSplitPanes()
            return true
        case "/files":
            minimalChatSidebar.isOpen = true
            minimalChatSidebar.activeTab = .files
            ensureZeronFileTreePopulated(force: false)
            return true
        case "/settings":
            sidebarErgo.settingsOpen = true
            return true
        case "/model":
            minimalChat.zeronModelMenuOpen = true
            return true
        case "/help":
            openCommandPalette(query: "")
            return true
        case "/plan":
            permissionMode = .plan
            if liveZeratulEnabled, let sid = activeSessionId {
                Task { @MainActor [weak self] in
                    await self?.daemonClient.updatePermissionMode(sessionId: sid, permissionMode: PermissionMode.plan.rawValue)
                }
            }
            return true
        default:
            if lower.hasPrefix("/plan ") {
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
        let list = slashMenu.filteredCommands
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

        // Solid obsidian Mode-1 corner-bracket switchglass card (100% opaque so zero slabs/text bleed through)
        let solidCard = SIMD4<Float>(0.024, 0.048, 0.092, fadeA)
        pushSlab(popX, popY, popW, popH, fullClip, solidCard, ZeronDark.withAlpha(ZeronDark.borderStrong, fadeA), 10, 24, 0, 12, 1.0, 0, 0.92, 0)

        // Header bar matching OA Desktop `oa-mention-popover-header`
        let hdrLeft = slashMenu.query.isEmpty ? "Commands" : "Commands · \(list.count)"
        pushText(hdrLeft, popX + 14, popY + 19.5, .sansBold, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), fullClip, 0)
        let hdrHint = "↑↓ move · Tab fill · Enter pick"
        let hintW = atlas.measureWidth(hdrHint, style: .monoStat)
        if popW > hintW + 140 {
            pushText(hdrHint, popX + popW - 14 - hintW, popY + 19.5, .monoStat, ZeronDark.withAlpha(ZeronDark.textTertiary, fadeA), fullClip, 0)
        }
        pushSlab(popX + 10, popY + headerH - 1, popW - 20, 1, fullClip, ZeronDark.withAlpha(ZeronDark.borderSubtle, fadeA), .zero, 0, 0, 0, 6, 0, 0, 0, 0)

        // Scrolling window keeping selectedIndex centered when list > maxVis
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

            // Left SDF vector icon
            let iconCol = isSel ? ZeronDark.accentBright : ZeronDark.textTertiary
            pushSlab(popX + 16, ry + 9.5, 15, 15, listClip, .zero, ZeronDark.withAlpha(iconCol, fadeA), 0, 0, 0, 15, cmd.icon.rawValue, 0, 0, 0)

            // Command label (`/plan`, `/model`, ...) + optional argument hint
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

            // Right-side description
            let descClip = SIMD4<Float>(detailStartX, ry, popX + popW - 18, ry + rowH)
            if descClip.z > descClip.x + 30 {
                pushText(cmd.description, detailStartX, ry + 21.5, .sansSmall, ZeronDark.withAlpha(isSel ? ZeronDark.textPrimary : ZeronDark.textSecondary, fadeA), descClip, 0)
            }

            registerHit(.zeronSlashCommandRow(idx), popX + 8, ry + 1, popW - 16, rowH - 2, .button, "\(cmd.label) — \(cmd.description)")
        }

        // Scrollbar thumb when more than maxVis commands exist
        if list.count > maxVis {
            let trackH = max(24.0, (listBottomY - listTopY) - 8.0)
            let thumbH = max(20.0, trackH * (Float(maxVis) / Float(list.count)))
            let frac = Float(startIdx) / Float(max(list.count - maxVis, 1))
            let thumbY = listTopY + 4.0 + frac * (trackH - thumbH)
            pushSlab(popX + popW - 5.0, thumbY, 3.0, thumbH, fullClip, ZeronDark.withAlpha(ZeronDark.accent, 0.58 * fadeA), .zero, 1.5, 0, 0, 6, 0, 0, 0, 0)
        }
    }
}
