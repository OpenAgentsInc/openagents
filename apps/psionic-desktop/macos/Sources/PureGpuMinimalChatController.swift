import AppKit
import Foundation
import Metal

// MARK: - Minimal Single-Column Pure-GPU Chat UI (Live Local Zeratul + Demo Showcase)

enum MinimalCodeColor {
    case plain
    case keyword
    case typeName
    case functionName
    case stringLit
    case numberLit
    case comment
    case punct
}

struct MinimalCodeToken {
    let text: String
    let color: MinimalCodeColor
}

struct MinimalCodeLine {
    let number: Int
    let tokens: [MinimalCodeToken]
}

enum MinimalChatBlock {
    case prose([PureGpuDesktopEngine.StyledToken])
    case code(id: String, filename: String, rawCode: String, lines: [MinimalCodeLine])
    case table(GpuMarkdownTable, tokenCount: Int)
}

struct MinimalChatMessage {
    let id: String
    let isUser: Bool
    var blocks: [MinimalChatBlock]
    var revealedUnits: Int
    var unitTimes: [Double]
    var totalUnits: Int
    var isStreaming: Bool
    var streamStart: Double
    var copiedAt: Double? = nil
}

enum MinimalChatDemoStage: Int {
    case idle = 0
    case fadeIn = 1
    case streamingIntro = 2
    case waitBeforeTyping = 3
    case simTyping = 4
    case pauseBeforeSend = 5
    case waitingBeforeCodeReply = 6
    case streamingCodeReply = 7
    case complete = 8
}

@MainActor
final class PureGpuMinimalChatState {
    var mode: DesktopRunMode = .live
    var messages: [MinimalChatMessage] = []
    var revealAnim: Float = 0.0
    var revealStartAt: Double = 0.0
    var scrollY: Float = 0.0
    var maxScrollY: Float = 0.0
    var isFollowingTail: Bool = true
    var demoStage: MinimalChatDemoStage = .idle
    var stageEnteredAt: Double = 0.0
    var nextStreamUnitAt: Double = 0.0
    var simTypedChars: Int = 0
    var nextSimKeyAt: Double = 0.0
    var simPromptText: String = "Test your code abilities — write a lock-free ring buffer in TypeScript with backpressure."
    var sendFlashAnim: Float = 0.0
    var userTookOver: Bool = false
    var needsInitialFocus: Bool = false

    // Live-mode code block copy registry & raw text cache per copy button index
    var liveCopyPayloads: [Int: (codeId: String, rawCode: String)] = [:]
    var copiedCodeAt: [String: Double] = [:]
    var codeWrapDisabled: Set<String> = []

    struct ZeronInnerScrollState {
        var scrollY: Float = 0
        var maxScrollY: Float = 0
        var isFollowingTail: Bool = true
        var rect: CGRect = .zero
    }

    // Zeron ZGX composer, popover & Activity Group fold/scroll state (`activity.luau`)
    var zeronAddMenuOpen: Bool = false
    var zeronModelMenuOpen: Bool = false
    var zeronContextHoverOpen: Bool = false
    var zeronRepoMenuOpen: Bool = false
    var zeronActivePopoverRect: CGRect = .zero
    var zeronComposerH: Float = 49.0
    var zeronActivityGroupOpen: [String: Bool] = [:]
    var zeronActivityGroupAnim: [String: Float] = [:]
    var zeronInnerScrolls: [String: ZeronInnerScrollState] = [:]
    var zeronWrappedLineCache: [String: (len: Int, width: Float, lines: [String])] = [:]

    func toggleCodeWrap(slot: Int) {
        guard let entry = liveCopyPayloads[slot] else { return }
        if codeWrapDisabled.contains(entry.codeId) {
            codeWrapDisabled.remove(entry.codeId)
        } else {
            codeWrapDisabled.insert(entry.codeId)
        }
    }

    // Cached markdown -> MinimalChatBlock parses keyed by ZeratulTranscriptItem.id + text length
    var parsedLiveCache: [String: (len: Int, blocks: [MinimalChatBlock])] = [:]

    // Cached laid-out GFM markdown tables keyed by (msgId, blockIndex, widthPx)
    var tableLayoutCache: [String: (width: Float, layout: LaidOutGpuMarkdownTable)] = [:]

    func reset(now: Double, mode: DesktopRunMode, startDemoScript: Bool) {
        self.mode = mode
        self.messages.removeAll(keepingCapacity: true)
        // Live mode opens at full opacity on Frame 0 (zero 560ms fade-in delay, #15119).
        self.revealAnim = (mode == .live && !startDemoScript) ? 1.0 : 0.0
        self.revealStartAt = now
        self.scrollY = 0.0
        self.maxScrollY = 0.0
        self.isFollowingTail = true
        self.simTypedChars = 0
        self.sendFlashAnim = 0.0
        self.userTookOver = !startDemoScript
        self.needsInitialFocus = (mode == .live)
        self.stageEnteredAt = now
        self.nextStreamUnitAt = now + 0.30
        self.nextSimKeyAt = now
        self.demoStage = startDemoScript ? .fadeIn : .complete
        self.liveCopyPayloads.removeAll(keepingCapacity: true)
        self.parsedLiveCache.removeAll(keepingCapacity: true)
        self.zeronActivityGroupOpen.removeAll(keepingCapacity: true)
        self.zeronActivityGroupAnim.removeAll(keepingCapacity: true)
        self.zeronInnerScrolls.removeAll(keepingCapacity: true)
        self.zeronWrappedLineCache.removeAll(keepingCapacity: true)
        self.tableLayoutCache.removeAll(keepingCapacity: true)
        self.zeronAddMenuOpen = false
        self.zeronModelMenuOpen = false
        self.zeronContextHoverOpen = false
        self.zeronRepoMenuOpen = false
        self.zeronActivePopoverRect = .zero
        self.zeronComposerH = 49.0
    }
}

// MARK: - Multi-Language Syntax Tokenizer (Pure Swift, Zero Dependencies)

enum MinimalSyntaxHighlighter {
    private static let keywords: Set<String> = [
        "export", "import", "from", "class", "interface", "type", "struct", "enum", "func", "fn",
        "private", "public", "protected", "internal", "readonly", "static", "async", "await", "function",
        "const", "let", "var", "mut", "return", "if", "else", "elif", "while", "for", "of", "in", "new",
        "throw", "throws", "try", "catch", "guard", "switch", "case", "default", "break", "continue",
        "get", "set", "this", "self", "Self", "true", "false", "null", "nil", "None", "True", "False",
        "constructor", "def", "pass", "yield", "match", "pub", "impl", "trait", "use", "mod", "where"
    ]

    private static let typeNames: Set<String> = [
        "RingBuffer", "Promise", "Array", "Error", "Float32Array", "Uint8Array", "String", "Int",
        "Float", "Double", "Bool", "Data", "URL", "Task", "Result", "Option", "Vec", "Box",
        "number", "string", "boolean", "void", "undefined", "any", "unknown", "never",
        "u8", "u16", "u32", "u64", "i32", "i64", "f32", "f64", "usize", "T", "K", "V"
    ]

    static func highlight(_ source: String) -> [MinimalCodeLine] {
        let rawLines = source.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var out: [MinimalCodeLine] = []
        out.reserveCapacity(rawLines.count)

        for (idx, line) in rawLines.enumerated() {
            out.append(MinimalCodeLine(number: idx + 1, tokens: tokenizeLine(line)))
        }
        return out
    }

    private static func tokenizeLine(_ line: String) -> [MinimalCodeToken] {
        var tokens: [MinimalCodeToken] = []
        let chars = Array(line)
        let n = chars.count
        var i = 0

        func isIdentStart(_ c: Character) -> Bool {
            c.isLetter || c == "_" || c == "$" || c == "#"
        }
        func isIdentCont(_ c: Character) -> Bool {
            c.isLetter || c.isNumber || c == "_" || c == "$"
        }

        while i < n {
            let c = chars[i]

            // Line comment (// or # at start of token for python/bash, except #authority)
            if c == "/" && i + 1 < n && chars[i + 1] == "/" {
                tokens.append(MinimalCodeToken(text: String(chars[i..<n]), color: .comment))
                break
            }
            if c == "#" && (i + 1 >= n || chars[i + 1] == " ") {
                tokens.append(MinimalCodeToken(text: String(chars[i..<n]), color: .comment))
                break
            }

            // String literal
            if c == "\"" || c == "'" || c == "`" {
                let quote = c
                var j = i + 1
                while j < n {
                    if chars[j] == "\\" && j + 1 < n {
                        j += 2
                        continue
                    }
                    if chars[j] == quote {
                        j += 1
                        break
                    }
                    j += 1
                }
                tokens.append(MinimalCodeToken(text: String(chars[i..<j]), color: .stringLit))
                i = j
                continue
            }

            // Number literal
            if c.isNumber {
                var j = i + 1
                while j < n && (chars[j].isNumber || chars[j] == "." || chars[j] == "_" || chars[j] == "x") {
                    j += 1
                }
                tokens.append(MinimalCodeToken(text: String(chars[i..<j]), color: .numberLit))
                i = j
                continue
            }

            // Identifier / keyword / type / function call
            if isIdentStart(c) {
                var j = i + 1
                while j < n && isIdentCont(chars[j]) {
                    j += 1
                }
                let word = String(chars[i..<j])
                let nextNonSpace = j < n ? chars[j] : Character(" ")
                let color: MinimalCodeColor
                if keywords.contains(word) || word.hasPrefix("#") {
                    color = .keyword
                } else if typeNames.contains(word) || (word.first?.isUppercase == true) {
                    color = .typeName
                } else if nextNonSpace == "(" {
                    color = .functionName
                } else {
                    color = .plain
                }
                tokens.append(MinimalCodeToken(text: word, color: color))
                i = j
                continue
            }

            // Whitespace run
            if c == " " || c == "\t" {
                var j = i + 1
                while j < n && (chars[j] == " " || chars[j] == "\t") {
                    j += 1
                }
                tokens.append(MinimalCodeToken(text: String(chars[i..<j]), color: .plain))
                i = j
                continue
            }

            // Punctuation / operator
            tokens.append(MinimalCodeToken(text: String(c), color: .punct))
            i += 1
        }
        return tokens
    }
}

// MARK: - Minimal Chat Controller Extension on PureGpuDesktopEngine

extension PureGpuDesktopEngine {
    static let demoRingBufferCode = """
    export class RingBuffer<T> {
      private buf: (T | undefined)[]; private head = 0; private tail = 0
      private mask: number; private waiters: (() => void)[] = []

      constructor(capPow2: number) {
        if ((capPow2 & (capPow2 - 1)) !== 0) throw new Error("Power of 2 required")
        this.buf = new Array(capPow2); this.mask = capPow2 - 1
      }

      async push(item: T): Promise<void> {
        while (this.tail - this.head >= this.buf.length) {
          await new Promise<void>((r) => this.waiters.push(r))
        }
        this.buf[this.tail++ & this.mask] = item
      }

      pop(): T | undefined {
        if (this.head === this.tail) return undefined
        const val = this.buf[this.head & this.mask]
        this.buf[this.head++ & this.mask] = undefined
        this.waiters.shift()?.()
        return val
      }
    }
    """

    func enterMinimalChat(mode: DesktopRunMode, startDemoScript: Bool = true) {
        onboarding.liveProbeTask?.cancel()
        onboarding.liveProbeTask = nil
        activeScreen = .minimalChat
        composerText = ""
        composerSuggestion = ""
        isComposerFocused = (mode == .live)
        minimalChat.reset(now: simClock, mode: mode, startDemoScript: (mode == .demo && startDemoScript))

        if mode == .live {
            // Instant-boot live mode (#15119): render greeting immediately (zero fade/stream delay)
            // and kick off Zeratul daemon + plugin sync + Fenix OARP1 pack asynchronously
            // off the Frame-1 / first-keystroke critical path.
            appendLiveZeratulGreeting(streamed: false)
            syncPluginsFromDaemonAsync()
            scheduleDeferredLiveHydration()
        } else if !startDemoScript {
            appendZeratulIntroMessage(streamed: true)
        }
    }

    func replayFullOnboardingToMinimalChat() {
        composerText = ""
        composerSuggestion = ""
        startOnboarding(mode: minimalChat.mode, autoAdvance: true)
    }

    func startNewLiveMinimalChatSession() {
        guard minimalChat.mode == .live else {
            replayFullOnboardingToMinimalChat()
            return
        }
        tbenchWorkbench.close()
        slashMenu.close()
        pluginRegistry.isControlCenterOpen = false
        zeronSuite.cmdOpen = false
        zeronSuite.diffOpen = false
        minimalChat.zeronAddMenuOpen = false
        minimalChat.zeronModelMenuOpen = false
        minimalChat.zeronContextHoverOpen = false
        minimalChat.zeronRepoMenuOpen = false
        composerText = ""
        composerSelectionUtf16 = NSRange(location: 0, length: 0)
        composerSuggestion = ""
        isComposerFocused = true
        minimalChat.needsInitialFocus = true
        minimalChat.messages.removeAll(keepingCapacity: true)
        minimalChat.parsedLiveCache.removeAll(keepingCapacity: true)
        minimalChat.tableLayoutCache.removeAll(keepingCapacity: true)
        minimalChat.zeronActivityGroupOpen.removeAll(keepingCapacity: true)
        minimalChat.zeronActivityGroupAnim.removeAll(keepingCapacity: true)
        minimalChat.zeronInnerScrolls.removeAll(keepingCapacity: true)
        minimalChat.zeronWrappedLineCache.removeAll(keepingCapacity: true)
        tbenchWorkbench.sessionTelemetry = nil
        tbenchWorkbench.taskBriefExpanded = true
        fenixPendingContextForDaemon.removeAll(keepingCapacity: true)
        minimalChat.scrollY = 0
        minimalChat.isFollowingTail = true
        appendLiveZeratulGreeting(streamed: false)
        Task { @MainActor [weak self] in
            await self?.createFreshZeratulSession(andSendPrompt: nil)
        }
    }

    func takeOverMinimalChatFromDemo() {
        guard activeScreen == .minimalChat, !minimalChat.userTookOver else { return }
        minimalChat.userTookOver = true
        if minimalChat.demoStage == .simTyping || minimalChat.demoStage == .pauseBeforeSend {
            composerText = ""
            minimalChat.demoStage = .complete
        }
    }

    func submitMinimalChatPrompt(_ rawPrompt: String) {
        let trimmed = rawPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }

        minimalChat.userTookOver = true
        minimalChat.sendFlashAnim = 1.0
        minimalChat.isFollowingTail = true

        if minimalChat.mode == .live {
            let lower = trimmed.lowercased()
            if (lower == "/tbench" || lower == "/bench" || lower == "tbench") && isPluginEnabled(DesktopPluginId.tbench) {
                openTBenchWorkbenchPicker(query: "")
                return
            }
            tbenchWorkbench.close()
            slashMenu.close()
            minimalChat.zeronAddMenuOpen = false
            minimalChat.zeronModelMenuOpen = false
            minimalChat.zeronContextHoverOpen = false
            minimalChat.zeronRepoMenuOpen = false
            if tryHandleDesktopSlashCommand(trimmed) {
                return
            }
            if isPluginEnabled(DesktopPluginId.fenixSandbox) && tryHandleFenixSandboxCommand(trimmed) {
                return
            }
            let isTBenchCmd = lower.hasPrefix("/tbench ") || lower.hasPrefix("/bench ") || lower.hasPrefix("tbench ")
            if isTBenchCmd {
                let parts = trimmed.split(whereSeparator: { $0.isWhitespace }).map(String.init)
                let sub = parts.count >= 2 ? parts[1].lowercased() : ""
                let arg = parts.count >= 3 ? parts[2].lowercased() : ""
                let candidateSlug = (sub == "start" || sub == "run" || sub == "open" || sub == "practice") ? arg : sub
                let nonTaskSubs: Set<String> = ["stop", "end", "close", "exit", "verify", "test", "grade", "check", "status", "info", "list", "tasks", "ls", "sync", "update", "pull", "help", "prewarm", "warm", "pick", "picker", "menu"]
                if !candidateSlug.isEmpty && !nonTaskSubs.contains(candidateSlug) {
                    ensureTBenchCatalogPopulated()
                    let curated = tbenchWorkbench.catalog.tasks.first { $0.slug.lowercased() == candidateSlug }
                    tbenchWorkbench.taskBriefExpanded = true
                    minimalChat.zeronInnerScrolls.removeValue(forKey: "tbench_task_brief")
                    minimalChat.zeronInnerScrolls.removeValue(forKey: "tbench_brief:\(curated?.slug ?? candidateSlug)")
                    tbenchWorkbench.sessionTelemetry = TBenchWorkbenchSessionTelemetry(
                        schema: "openagents.tbench.workbench-telemetry.v1",
                        sessionId: activeSessionId ?? "starting",
                        updatedAt: "",
                        activeTaskSlug: curated?.slug ?? candidateSlug,
                        activeTaskSuite: curated?.suite,
                        activeTaskDomain: curated?.domain,
                        activeTaskInstruction: curated.map { "Starting container for \($0.slug)…\n\n\($0.whatItTeaches)" } ?? "Starting container for \(candidateSlug)…",
                        containerId: nil,
                        containerState: "starting",
                        passed: nil,
                        reward: nil,
                        criteriaPassed: 0,
                        criteriaTotal: 0,
                        s1Rounds: 0,
                        s2Escalations: 0,
                        roundCount: 0,
                        activeBackend: activeSessionProvider == "openagents" ? "cloud-tee" : "local",
                        gaListCostUsd: 0,
                        dragoonCompactAccepted: 0,
                        dragoonCompactFallback: 0,
                        duplicateProbesBlocked: 0,
                        prefixCacheHitPct: nil,
                        tSetupSec: nil,
                        tAgentSec: nil,
                        lastVerifySummary: nil
                    )
                }
            }
            if !liveZeratulEnabled {
                enableLiveZeratul()
            }
            Task { @MainActor [weak self] in
                guard let self else { return }
                await self.sendPromptToZeratul(trimmed)
                if isTBenchCmd {
                    self.refreshActiveTBenchSessionTelemetryAsync()
                    self.refreshTBenchWorkbenchCatalogAsync(refresh: true)
                }
            }
            return
        }

        // Demo showcase mode: append user turn and stream syntax-highlighted reply
        appendMinimalUserMessage(trimmed)
        appendZeratulCodeShowcaseReply(forPrompt: trimmed)
        minimalChat.demoStage = .streamingCodeReply
        minimalChat.nextStreamUnitAt = simClock + 0.14
    }

    func makeProseTokens(_ text: String) -> [PureGpuDesktopEngine.StyledToken] {
        var out: [PureGpuDesktopEngine.StyledToken] = []
        var bold = false
        var code = false
        var buf = ""

        func flushWords() {
            guard !buf.isEmpty else { return }
            let parts = buf.split(separator: " ", omittingEmptySubsequences: false)
            for (i, part) in parts.enumerated() {
                if !part.isEmpty {
                    let style: Cui3dGlyphAtlas.Style = code ? .monoCode : (bold ? .sansBold : .sansBody)
                    let col: PureGpuDesktopEngine.TokenColorKind = code ? .accent : (bold ? .ice : .ink)
                    out.append(PureGpuDesktopEngine.StyledToken(
                        text: String(part),
                        style: style,
                        colorKind: col,
                        isPill: code,
                        isNewline: false
                    ))
                }
                if i + 1 < parts.count {
                    out.append(PureGpuDesktopEngine.StyledToken(
                        text: " ",
                        style: .sansBody,
                        colorKind: .ink,
                        isPill: false,
                        isNewline: false
                    ))
                }
            }
            buf = ""
        }

        // Normalize leading markdown headings (e.g. "### Title") into bold lines cleanly
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        for (li, rawLine) in lines.enumerated() {
            var line = rawLine
            var forceBoldLine = false
            if line.hasPrefix("#### ") {
                line = String(line.dropFirst(5))
                forceBoldLine = true
            } else if line.hasPrefix("### ") {
                line = String(line.dropFirst(4))
                forceBoldLine = true
            } else if line.hasPrefix("## ") {
                line = String(line.dropFirst(3))
                forceBoldLine = true
            } else if line.hasPrefix("# ") {
                line = String(line.dropFirst(2))
                forceBoldLine = true
            } else if line.hasPrefix("- ") || line.hasPrefix("* ") {
                line = "• " + String(line.dropFirst(2))
            }

            if forceBoldLine { bold = true }
            let chars = Array(line)
            var i = 0
            while i < chars.count {
                if !code && chars[i] == "*" && i + 1 < chars.count && chars[i + 1] == "*" {
                    flushWords()
                    bold.toggle()
                    i += 2
                    continue
                }
                if chars[i] == "`" {
                    flushWords()
                    code.toggle()
                    i += 1
                    continue
                }
                buf.append(chars[i])
                i += 1
            }
            flushWords()
            if forceBoldLine { bold = false }
            code = false
            if li + 1 < lines.count {
                out.append(PureGpuDesktopEngine.StyledToken(text: "", style: .sansBody, colorKind: .ink, isPill: false, isNewline: true))
            }
        }
        return out
    }

    /// Parses live streaming markdown from real local Zeratul into prose, GFM tables (via shared
    /// `PureGpuMarkdownTableCore`), and syntax-highlighted fenced code blocks.
    func parseLiveMarkdownIntoMinimalBlocks(itemId: String, text: String) -> [MinimalChatBlock] {
        let len = text.utf8.count
        if let cached = minimalChat.parsedLiveCache[itemId], cached.len == len {
            return cached.blocks
        }

        var blocks: [MinimalChatBlock] = []
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var proseBuf: [String] = []
        var codeBuf: [String] = []
        var inCode = false
        var codeLang = "code"
        var codeIdx = 0
        var totalUnits = 0

        func flushProse() {
            let joined = proseBuf.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            if !joined.isEmpty {
                let toks = makeProseTokens(joined)
                blocks.append(.prose(toks))
                totalUnits += toks.count
            }
            proseBuf.removeAll(keepingCapacity: true)
        }

        func flushCode() {
            let raw = codeBuf.joined(separator: "\n")
            if !raw.isEmpty || inCode {
                let label = codeLang.isEmpty ? "code" : codeLang
                let cid = "\(itemId)_c\(codeIdx)"
                codeIdx += 1
                let highlighted = MinimalSyntaxHighlighter.highlight(raw)
                blocks.append(.code(id: cid, filename: label, rawCode: raw, lines: highlighted))
                for l in highlighted { totalUnits += max(l.tokens.count, 1) }
            }
            codeBuf.removeAll(keepingCapacity: true)
        }

        var li = 0
        var justClosedTable = false
        while li < lines.count {
            let line = lines[li]
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("```") {
                justClosedTable = false
                if inCode {
                    flushCode()
                    inCode = false
                    codeLang = "code"
                } else {
                    flushProse()
                    inCode = true
                    let rest = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                    codeLang = rest.isEmpty ? "code" : rest
                }
                li += 1
                continue
            }
            if inCode {
                codeBuf.append(line)
                li += 1
                continue
            }
            if let parsedTable = PureGpuMarkdownTableCore.parseTable(lines: lines, startIndex: li) {
                flushProse()
                let built = Self.makeGpuMarkdownTable(from: parsedTable, firstTokenIndex: totalUnits)
                blocks.append(.table(built.table, tokenCount: built.tokenCount))
                totalUnits += built.tokenCount
                li += parsedTable.consumedLineCount
                justClosedTable = true
                continue
            }
            if justClosedTable && trimmed.isEmpty {
                li += 1
                continue
            }
            justClosedTable = false
            proseBuf.append(line)
            li += 1
        }
        if inCode {
            flushCode()
        } else {
            flushProse()
        }

        // Invalidate cached table layouts for this item when its text changed
        let prefix = "\(itemId)#"
        minimalChat.tableLayoutCache = minimalChat.tableLayoutCache.filter { !$0.key.hasPrefix(prefix) }
        minimalChat.parsedLiveCache[itemId] = (len: len, blocks: blocks)
        return blocks
    }

    private func cachedMinimalTableLayout(
        msgId: String,
        blockIdx: Int,
        table: GpuMarkdownTable,
        width: Float
    ) -> LaidOutGpuMarkdownTable {
        let key = "\(msgId)#t\(blockIdx)"
        if let entry = minimalChat.tableLayoutCache[key], abs(entry.width - width) < 0.5 {
            return entry.layout
        }
        let laid = layoutGpuMarkdownTable(table, originX: 0, tableTop: 0, tableWidth: width)
        minimalChat.tableLayoutCache[key] = (width: width, layout: laid)
        return laid
    }

    private func countBlockUnits(_ blocks: [MinimalChatBlock]) -> Int {
        var total = 0
        for b in blocks {
            switch b {
            case .prose(let toks):
                total += toks.count
            case .code(_, _, _, let lines):
                for line in lines {
                    total += max(line.tokens.count, 1)
                }
            case .table(_, let tokenCount):
                total += tokenCount
            }
        }
        return total
    }

    func appendLiveZeratulGreeting(streamed: Bool) {
        let greeting = "What are we building?"
        let introToks = makeProseTokens(greeting)
        let blocks: [MinimalChatBlock] = [.prose(introToks)]
        let total = countBlockUnits(blocks)
        let msg = MinimalChatMessage(
            id: "mc_live_intro",
            isUser: false,
            blocks: blocks,
            revealedUnits: streamed ? 0 : total,
            unitTimes: streamed ? [] : Array(repeating: max(0, simClock - 1.0), count: total),
            totalUnits: total,
            isStreaming: streamed,
            streamStart: simClock
        )
        minimalChat.messages = [msg]
        minimalChat.nextStreamUnitAt = simClock + 0.04
        if composerSuggestion.isEmpty && composerText.isEmpty && isPluginEnabled(DesktopPluginId.fenixSandbox) {
            let repoName = fenixSandbox.summary.repo
            let shortRepo = (!repoName.isEmpty && repoName != "unmounted" && repoName != "default")
                ? (repoName.split(separator: "/").last.map(String.init) ?? "openagents")
                : "openagents"
            composerSuggestion = "Explain the architecture of \(shortRepo) using a markdown table"
        }
    }

    func appendZeratulIntroMessage(streamed: Bool) {
        let introToks = makeProseTokens("I'm **Zeratul** — local Metal stack online. What do you want to build?")
        let blocks: [MinimalChatBlock] = [.prose(introToks)]
        let total = countBlockUnits(blocks)
        let msg = MinimalChatMessage(
            id: "mc_intro_\(minimalChat.messages.count)",
            isUser: false,
            blocks: blocks,
            revealedUnits: streamed ? 0 : total,
            unitTimes: streamed ? [] : Array(repeating: max(0, simClock - 1.0), count: total),
            totalUnits: total,
            isStreaming: streamed,
            streamStart: simClock
        )
        minimalChat.messages.append(msg)
        minimalChat.nextStreamUnitAt = simClock + 0.04
    }

    func appendMinimalUserMessage(_ text: String) {
        let toks = makeProseTokens(text)
        let blocks: [MinimalChatBlock] = [.prose(toks)]
        let total = countBlockUnits(blocks)
        let msg = MinimalChatMessage(
            id: "mc_u_\(minimalChat.messages.count)",
            isUser: true,
            blocks: blocks,
            revealedUnits: total,
            unitTimes: Array(repeating: max(0, simClock - 1.0), count: total),
            totalUnits: total,
            isStreaming: false,
            streamStart: simClock
        )
        minimalChat.messages.append(msg)
    }

    func appendZeratulCodeShowcaseReply(forPrompt prompt: String? = nil) {
        let lead = makeProseTokens("Here's a zero-allocation power-of-two ring buffer with async backpressure:")
        let highlighted = MinimalSyntaxHighlighter.highlight(Self.demoRingBufferCode)
        let tail = makeProseTokens("`O(1)` push and pop, bitmask wrap-around, zero GC churn under load.")
        let blocks: [MinimalChatBlock] = [
            .prose(lead),
            .code(id: "demo_ring_buf_\(minimalChat.messages.count)", filename: "ring-buffer.ts", rawCode: Self.demoRingBufferCode, lines: highlighted),
            .prose(tail)
        ]
        let total = countBlockUnits(blocks)
        let msg = MinimalChatMessage(
            id: "mc_code_\(minimalChat.messages.count)",
            isUser: false,
            blocks: blocks,
            revealedUnits: 0,
            unitTimes: [],
            totalUnits: total,
            isStreaming: true,
            streamStart: simClock
        )
        minimalChat.messages.append(msg)
    }

    func copyMinimalChatCodeBlock(copyIndex: Int) {
        if let entry = minimalChat.liveCopyPayloads[copyIndex] {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(entry.rawCode, forType: .string)
            minimalChat.copiedCodeAt[entry.codeId] = simClock
            return
        }
        guard copyIndex >= 0 && copyIndex < minimalChat.messages.count else { return }
        for block in minimalChat.messages[copyIndex].blocks {
            if case .code(let cid, _, let rawCode, _) = block {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(rawCode, forType: .string)
                minimalChat.copiedCodeAt[cid] = simClock
                minimalChat.messages[copyIndex].copiedAt = simClock
                break
            }
        }
    }

    /// Instantly reveals the full choreographed demo conversation (used for self-test & deterministic PNG verification).
    func fastForwardMinimalChatDemoForSnapshot() {
        minimalChat.revealAnim = 1.0
        minimalChat.messages.removeAll(keepingCapacity: true)
        appendZeratulIntroMessage(streamed: false)
        appendMinimalUserMessage(minimalChat.simPromptText)
        appendZeratulCodeShowcaseReply()
        if let lastIdx = minimalChat.messages.indices.last {
            let total = minimalChat.messages[lastIdx].totalUnits
            minimalChat.messages[lastIdx].revealedUnits = total
            minimalChat.messages[lastIdx].unitTimes = Array(repeating: max(0, simClock - 1.0), count: total)
            minimalChat.messages[lastIdx].isStreaming = false
        }
        minimalChat.demoStage = .complete
        minimalChat.isFollowingTail = true
        composerText = ""
        isComposerFocused = true
    }

    func tickMinimalChat(dt: Float) {
        guard activeScreen == .minimalChat else { return }

        tickMinimalChatSidebar(dt: dt)

        // Smooth reveal fade & upward slide of chat canvas + composer text box (skipped when already 1.0)
        if minimalChat.revealAnim < 1.0 {
            if reducedMotion {
                minimalChat.revealAnim = 1.0
            } else {
                let elapsed = Float(max(0, simClock - minimalChat.revealStartAt))
                let t = min(1.0, elapsed / 0.56)
                let eased = 1.0 - pow(1.0 - t, 3.0)
                minimalChat.revealAnim = eased
            }
        }

        if minimalChat.sendFlashAnim > 0 {
            minimalChat.sendFlashAnim = max(0, minimalChat.sendFlashAnim - dt * 4.5)
        }

        // Smooth 200ms Zeron Activity Group fold/unfold animation (`activity.luau:78` FOLD = 200ms)
        if minimalChat.mode == .live && !zeratulItems.isEmpty {
            var idx = 0
            while idx < zeratulItems.count {
                let k = zeratulItems[idx].kind
                if k == .thinking || k == .tool || k == .diff {
                    let startIdx = idx
                    var anyRunning = false
                    while idx < zeratulItems.count {
                        let curItem = zeratulItems[idx]
                        let tk = curItem.kind
                        if tk == .assistant && !curItem.isStreaming && curItem.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            idx += 1
                            continue
                        }
                        if tk != .thinking && tk != .tool && tk != .diff { break }
                        if curItem.isStreaming || (tk == .tool && curItem.toolStatus == "running") {
                            anyRunning = true
                        }
                        idx += 1
                    }
                    let isTrailing = (idx == zeratulItems.count)
                    let isLive = (zeratulTurnStatus == "running" && isTrailing) || anyRunning
                    let gKey = zeratulItems[startIdx].id
                    let isOpen = minimalChat.zeronActivityGroupOpen[gKey] ?? isLive
                    let cur = minimalChat.zeronActivityGroupAnim[gKey] ?? (isOpen ? 1.0 : 0.0)
                    minimalChat.zeronActivityGroupAnim[gKey] = cui3d_desktop_bridge_activity_fold_step(
                        cur,
                        isOpen ? 1 : 0,
                        dt,
                        reducedMotion ? 1 : 0
                    )
                } else {
                    idx += 1
                }
            }
        }

        // Advance any active greeting / demo streaming message
        var anyMessageStreaming = false
        for i in minimalChat.messages.indices where minimalChat.messages[i].isStreaming {
            anyMessageStreaming = true
            while simClock >= minimalChat.nextStreamUnitAt && minimalChat.messages[i].revealedUnits < minimalChat.messages[i].totalUnits {
                minimalChat.messages[i].revealedUnits += 1
                minimalChat.messages[i].unitTimes.append(simClock)
                let estH = UInt32(max(40, minimalChat.messages[i].revealedUnits * 2 + 40))
                zeronSuite.appendTailDelta(bytes: 8, lines: 0, draftHeightPx: estH)
                let step: Double = (minimalChat.messages[i].totalUnits > 60) ? 0.014 : 0.032
                minimalChat.nextStreamUnitAt += step
            }
            if minimalChat.messages[i].revealedUnits >= minimalChat.messages[i].totalUnits {
                minimalChat.messages[i].isStreaming = false
                let finalH = UInt32(max(64, minimalChat.messages[i].totalUnits * 2 + 40))
                zeronSuite.commitTailDraft(finalHeightPx: finalH, foldedRowHeightPx: 28)
            }
        }

        guard minimalChat.mode == .demo, !minimalChat.userTookOver else { return }

        // Choreographed demo state machine (only active in --mode demo)
        switch minimalChat.demoStage {
        case .fadeIn:
            if simClock - minimalChat.stageEnteredAt >= 0.32 {
                appendZeratulIntroMessage(streamed: true)
                minimalChat.demoStage = .streamingIntro
                minimalChat.stageEnteredAt = simClock
            }
        case .streamingIntro:
            if !anyMessageStreaming {
                minimalChat.demoStage = .waitBeforeTyping
                minimalChat.stageEnteredAt = simClock
            }
        case .waitBeforeTyping:
            if simClock - minimalChat.stageEnteredAt >= 0.65 {
                isComposerFocused = true
                minimalChat.simTypedChars = 0
                composerText = ""
                minimalChat.demoStage = .simTyping
                minimalChat.stageEnteredAt = simClock
                minimalChat.nextSimKeyAt = simClock + 0.05
            }
        case .simTyping:
            let chars = Array(minimalChat.simPromptText)
            if minimalChat.simTypedChars < chars.count && simClock >= minimalChat.nextSimKeyAt {
                minimalChat.simTypedChars += 1
                let ch = chars[minimalChat.simTypedChars - 1]
                composerText = String(chars[0..<minimalChat.simTypedChars])
                let nsLen = (composerText as NSString).length
                composerSelectionUtf16 = NSRange(location: nsLen, length: 0)
                let delay: Double = (ch == " " || ch == "—") ? 0.045 : 0.028
                minimalChat.nextSimKeyAt = simClock + delay
            } else if minimalChat.simTypedChars >= chars.count {
                minimalChat.demoStage = .pauseBeforeSend
                minimalChat.stageEnteredAt = simClock
            }
        case .pauseBeforeSend:
            if simClock - minimalChat.stageEnteredAt >= 0.42 {
                minimalChat.sendFlashAnim = 1.0
                let sent = minimalChat.simPromptText
                composerText = ""
                composerSelectionUtf16 = NSRange(location: 0, length: 0)
                appendMinimalUserMessage(sent)
                minimalChat.isFollowingTail = true
                minimalChat.demoStage = .waitingBeforeCodeReply
                minimalChat.stageEnteredAt = simClock
            }
        case .waitingBeforeCodeReply:
            if simClock - minimalChat.stageEnteredAt >= 0.42 {
                appendZeratulCodeShowcaseReply()
                minimalChat.demoStage = .streamingCodeReply
                minimalChat.stageEnteredAt = simClock
                minimalChat.nextStreamUnitAt = simClock + 0.03
            }
        case .streamingCodeReply:
            if !anyMessageStreaming {
                minimalChat.demoStage = .complete
                minimalChat.stageEnteredAt = simClock
            }
        case .idle, .complete:
            break
        }
    }

    // MARK: - Minimal Single-Column Chat Render (Metal Pass 2 + Pass 3)

    func renderMinimalChatScreen(
        vw: Float,
        vh: Float,
        dpr: Float,
        fullClip: SIMD4<Float>,
        cAccent: SIMD4<Float>,
        cIce: SIMD4<Float>,
        cInk: SIMD4<Float>,
        cMuted: SIMD4<Float>,
        cOk: SIMD4<Float>,
        cWarn: SIMD4<Float>,
        cAlert: SIMD4<Float>,
        cWell: SIMD4<Float>,
        cBtn: SIMD4<Float>,
        cBtnPrim: SIMD4<Float>,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        let reveal = minimalChat.revealAnim
        let fadeA = reveal
        minimalChat.liveCopyPayloads.removeAll(keepingCapacity: true)
        minimalChat.zeronActivePopoverRect = .zero
        for k in minimalChat.zeronInnerScrolls.keys {
            minimalChat.zeronInnerScrolls[k]?.rect = .zero
        }
        var nextCopySlot = 0

        // ---- Psionic Smart-Glass Top Telemetry Strip (The Silent Sea BG3D-06 + UNN Naval Hairline) ----
        let topH: Float = Self.windowDragBarHeightPt
        pushSlab(0, 0, vw, topH, fullClip, ZeronDark.withAlpha(ZeronDark.cardBg, 0.92), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
        pushSlab(0, topH - 1, vw, 1, fullClip, ZeronDark.withAlpha(ZeronDark.border, isHoveringDragBar ? 1.8 : 1.0), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
        let grabW: Float = 42
        let grabH: Float = 3.0
        let grabAlpha: Float = isHoveringDragBar ? 0.65 : 0.30
        let grabX = floor((vw - grabW) * 0.5)
        let grabY = floor((topH - grabH) * 0.5)
        pushSlab(grabX, grabY, grabW, grabH, fullClip, ZeronDark.withAlpha(ZeronDark.accent, grabAlpha), .zero, 1.5, 0, 0, 6, 0, 0, 0, 0)
        // Symmetrical micro-reticle ticks flanking the drag handle
        pushSlab(grabX - 10, grabY + 1, 5, 1, fullClip, ZeronDark.withAlpha(ZeronDark.accent, grabAlpha * 0.8), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
        pushSlab(grabX + grabW + 5, grabY + 1, 5, 1, fullClip, ZeronDark.withAlpha(ZeronDark.accent, grabAlpha * 0.8), .zero, 0, 0, 0, 6, 0, 0, 0, 0)

        // Top-bar Left Sidebar Toggle Button (x=76pt) + Wave C12 History Arrows (< >) + Mode Switcher ([Chat | Code | Workbench]) + HUD telemetry beacon
        var topLeftCursorX: Float = 76
        if vw > 440 {
            let togX: Float = 76
            let togY: Float = 7
            let togSz: Float = 24
            let togHov: Float = currentHoveredHit == .minimalSidebarToggle ? 0.45 : 0.0
            let sbActive = (sidebarErgo.openMode != .hidden)
            pushSlab(
                togX, togY, togSz, togSz,
                fullClip,
                dimForWindowActive(ZeronDark.withAlpha(togHov > 0.1 ? ZeronDark.hoverWash : (sbActive ? ZeronDark.surfaceBase : SIMD4<Float>(0, 0, 0, 0)), fadeA)),
                dimForWindowActive(ZeronDark.withAlpha(togHov > 0.1 ? ZeronDark.accentBright : (sbActive ? ZeronDark.border : ZeronDark.borderSubtle), fadeA)),
                5, 0, togHov, 12, 0, 0, sbActive || togHov > 0.1 ? 0.80 : 0.45, 0
            )
            pushSlab(
                togX + 5, togY + 5, 14, 14,
                fullClip,
                .zero,
                dimForWindowActive(ZeronDark.withAlpha(sbActive || togHov > 0.1 ? ZeronDark.accentBright : ZeronDark.textSecondary, fadeA)),
                0, 0, 0, 15, ZeronIconId.panelLeft.rawValue, 0, 0, 0
            )
            let togLabel = sidebarErgo.openMode == .expanded ? "Collapse to icon rail" : (sidebarErgo.openMode == .rail ? "Hide sidebar" : "Expand sidebar")
            registerHit(.minimalSidebarToggle, togX, togY, togSz, togSz, .button, togLabel)
            topLeftCursorX = togX + togSz + 6.0
        }

        if isPluginEnabled(DesktopPluginId.files) || isPluginEnabled(DesktopPluginId.tbench) {
            topLeftCursorX = renderErgoTopBarHistoryAndModeSwitcher(
                startX: topLeftCursorX,
                topY: 7,
                vw: vw,
                fadeA: fadeA,
                fullClip: fullClip,
                pushSlab: pushSlab,
                pushText: pushText,
                registerHit: registerHit
            )
        }

        if minimalChat.mode == .live {
            let safeRightOfGrab: Float = floor((vw + grabW) * 0.5) + 18
            var rightCursorX = vw - 14

            // Show top-bar `+ New` only when sidebar is collapsed/hidden so it never duplicates `+ New session`
            let sidebarShowsNew = (sidebarErgo.openMode == .expanded && vw >= CUI3D_SIDEBAR_NARROW_VW_PT)
            if !sidebarShowsNew {
                let newLbl = "+ New"
                let newW = atlas.measureWidth(newLbl, style: .sansSmall) + 18
                let newX = rightCursorX - newW
                let newHov: Float = currentHoveredHit == .newSessionButton ? 0.45 : 0.0
                pushSlab(newX, 7, newW, 24, fullClip, ZeronDark.withAlpha(newHov > 0.1 ? ZeronDark.hoverWash : ZeronDark.surfaceBase, fadeA), ZeronDark.withAlpha(newHov > 0.1 ? ZeronDark.accentBright : ZeronDark.border, fadeA), 5, 0, newHov, 12, 2.0, 0, 0.85, 0)
                pushText(newLbl, newX + 9, 22.5, .sansSmall, ZeronDark.withAlpha(newHov > 0.1 ? ZeronDark.textPrimary : ZeronDark.textSecondary, fadeA), fullClip, 0)
                registerHit(.newSessionButton, newX, 7, newW, 24, .button, "New Zeratul session")
                rightCursorX = newX - 8
            }

            // Plugin-Gated Top-Bar Controls: Split Panes (`psionic/desktop-split`)
            if isPluginEnabled(DesktopPluginId.split) {
                let splitLbl = "Split"
                let splitW = atlas.measureWidth(splitLbl, style: .sansSmall) + 16
                let splitX = rightCursorX - splitW
                if splitX >= safeRightOfGrab {
                    let sActive = zeronSuite.splitEnabled
                    let sHov: Float = currentHoveredHit == .zeronSplitToggleButton ? 0.35 : 0.0
                    pushSlab(splitX, 7, splitW, 24, fullClip, ZeronDark.withAlpha(sActive ? ZeronDark.accentWash : (sHov > 0.1 ? ZeronDark.hoverWash : ZeronDark.surfaceBase), fadeA), ZeronDark.withAlpha(sActive || sHov > 0.1 ? ZeronDark.accent : ZeronDark.border, fadeA), 5, 0, sHov, 12, 2.0, 0, 0.80, 0)
                    pushText(splitLbl, splitX + 8, 22.5, .sansSmall, ZeronDark.withAlpha(sActive ? ZeronDark.accentBright : ZeronDark.textSecondary, fadeA), fullClip, 0)
                    registerHit(.zeronSplitToggleButton, splitX, 7, splitW, 24, .button, "Toggle Split Chat Panes")
                    rightCursorX = splitX - 6
                }
            }

            // Plugin-Gated Diff Viewer (`psionic/desktop-files`)
            if isPluginEnabled(DesktopPluginId.files) && !(isPluginEnabled(DesktopPluginId.fenixSandbox) && fenixSandbox.hasDirtyOverlay) {
                let zDiffLbl = "Diff"
                let zDiffW = atlas.measureWidth(zDiffLbl, style: .sansSmall) + 16
                let zDiffX = rightCursorX - zDiffW
                if zDiffX >= safeRightOfGrab {
                    let dActive = zeronSuite.diffOpen
                    let dHov: Float = currentHoveredHit == .zeronDiffToggleButton ? 0.35 : 0.0
                    pushSlab(zDiffX, 7, zDiffW, 24, fullClip, ZeronDark.withAlpha(dActive ? ZeronDark.accentWash : (dHov > 0.1 ? ZeronDark.hoverWash : ZeronDark.surfaceBase), fadeA), ZeronDark.withAlpha(dActive || dHov > 0.1 ? ZeronDark.accent : ZeronDark.border, fadeA), 5, 0, dHov, 12, 2.0, 0, 0.80, 0)
                    pushText(zDiffLbl, zDiffX + 8, 22.5, .sansSmall, ZeronDark.withAlpha(dActive ? ZeronDark.accentBright : ZeronDark.textSecondary, fadeA), fullClip, 0)
                    registerHit(.zeronDiffToggleButton, zDiffX, 7, zDiffW, 24, .button, "Toggle Diff Viewer")
                    rightCursorX = zDiffX - 6
                }
            }

            // Plugin-Gated Fenix CoW Sandbox Badge + Diff/Reset (`psionic/oa-fenix-sandbox`)
            if isPluginEnabled(DesktopPluginId.fenixSandbox) {
                if fenixSandbox.hasDirtyOverlay {
                    let rstLbl = "Reset"
                    let rstW = atlas.measureWidth(rstLbl, style: .sansSmall) + 16
                    let rstX = rightCursorX - rstW
                    if rstX >= safeRightOfGrab {
                        let rstHov: Float = currentHoveredHit == .fenixResetButton ? 0.35 : 0.0
                        pushSlab(rstX, 7, rstW, 24, fullClip, ZeronDark.withAlpha(ZeronDark.dangerWash, fadeA), ZeronDark.withAlpha(ZeronDark.danger, 0.55 * fadeA), 5, 0, rstHov, 12, 2.0, 0, 0.80, 0)
                        pushText(rstLbl, rstX + 8, 22.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.danger, fadeA), fullClip, 0)
                        registerHit(.fenixResetButton, rstX, 7, rstW, 24, .button, "Reset Fenix CoW overlay")
                        rightCursorX = rstX - 6
                    }

                    let difLbl = "Diff"
                    let difW = atlas.measureWidth(difLbl, style: .sansSmall) + 16
                    let difX = rightCursorX - difW
                    if difX >= safeRightOfGrab {
                        let difHov: Float = currentHoveredHit == .fenixDiffButton ? 0.35 : 0.0
                        pushSlab(difX, 7, difW, 24, fullClip, ZeronDark.withAlpha(ZeronDark.successWash, fadeA), ZeronDark.withAlpha(ZeronDark.success, 0.55 * fadeA), 5, 0, difHov, 12, 2.0, 0, 0.80, 0)
                        pushText(difLbl, difX + 8, 22.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.success, fadeA), fullClip, 0)
                        registerHit(.fenixDiffButton, difX, 7, difW, 24, .button, "Show Fenix CoW diff")
                        rightCursorX = difX - 6
                    }
                }
                let badgeLbl = fenixSandbox.compactBadgeLabel
                let badgeW = min(max(atlas.measureWidth(badgeLbl, style: .monoStat) + 22, 92), max(92, rightCursorX - safeRightOfGrab))
                let badgeX = rightCursorX - badgeW
                if badgeX >= safeRightOfGrab && fenixSandbox.summary.fileCount > 0 {
                    let badgeHov: Float = currentHoveredHit == .fenixRepoBadge ? 0.35 : 0.0
                    let bInk = fenixSandbox.hasDirtyOverlay ? ZeronDark.warning : ZeronDark.textSecondary
                    pushSlab(badgeX, 7, badgeW, 24, fullClip, ZeronDark.withAlpha(badgeHov > 0.1 ? ZeronDark.hoverWash : ZeronDark.surfaceBase, fadeA), ZeronDark.withAlpha(fenixSandbox.hasDirtyOverlay ? ZeronDark.warning : ZeronDark.border, fadeA), 5, 0, badgeHov, 12, 2.0, 0, 0.82, 0)
                    let badgeClip = SIMD4<Float>(badgeX + 4, 7, badgeX + badgeW - 4, 31)
                    pushText(badgeLbl, badgeX + 10, 22.5, .monoStat, ZeronDark.withAlpha(bInk, fadeA), badgeClip, 0)
                    registerHit(.fenixRepoBadge, badgeX, 7, badgeW, 24, .button, "Fenix OARP1 repo sandbox status")
                }
            }
        } else {
            let repLbl = "Replay"
            let repW = atlas.measureWidth(repLbl, style: .sansSmall) + 18
            let repX = vw - 14 - repW
            let repHov: Float = currentHoveredHit == .minimalChatReplay ? 0.45 : 0.0
            pushSlab(repX, 7, repW, 24, fullClip, ZeronDark.withAlpha(repHov > 0.1 ? ZeronDark.hoverWash : ZeronDark.surfaceBase, fadeA), ZeronDark.withAlpha(ZeronDark.border, fadeA), 5, 0, repHov, 12, 2.0, 0, 0.85, 0)
            pushText(repLbl, repX + 9, 22.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), fullClip, 0)
            registerHit(.minimalChatReplay, repX, 7, repW, 24, .button, "Replay onboarding and chat demo")

            let safeRightOfGrabDemo: Float = floor((vw + grabW) * 0.5) + 18
            var demoRightX = repX - 8
            let splitLbl = "Split"
            let splitW = atlas.measureWidth(splitLbl, style: .sansSmall) + 16
            let splitX = demoRightX - splitW
            if splitX >= safeRightOfGrabDemo {
                let sActive = zeronSuite.splitEnabled
                let sHov: Float = currentHoveredHit == .zeronSplitToggleButton ? 0.35 : 0.0
                pushSlab(splitX, 7, splitW, 24, fullClip, ZeronDark.withAlpha(sActive ? ZeronDark.accentWash : (sHov > 0.1 ? ZeronDark.hoverWash : ZeronDark.surfaceBase), fadeA), ZeronDark.withAlpha(sActive || sHov > 0.1 ? ZeronDark.accent : ZeronDark.border, fadeA), 5, 0, sHov, 12, 2.0, 0, 0.80, 0)
                pushText(splitLbl, splitX + 8, 22.5, .sansSmall, ZeronDark.withAlpha(sActive ? ZeronDark.accentBright : ZeronDark.textSecondary, fadeA), fullClip, 0)
                registerHit(.zeronSplitToggleButton, splitX, 7, splitW, 24, .button, "Toggle Split Chat Panes")
                demoRightX = splitX - 6
            }
            let diffLbl = "Diff"
            let diffW = atlas.measureWidth(diffLbl, style: .sansSmall) + 16
            let diffX = demoRightX - diffW
            if diffX >= safeRightOfGrabDemo {
                let dActive = zeronSuite.diffOpen
                let dHov: Float = currentHoveredHit == .zeronDiffToggleButton ? 0.35 : 0.0
                pushSlab(diffX, 7, diffW, 24, fullClip, ZeronDark.withAlpha(dActive ? ZeronDark.accentWash : (dHov > 0.1 ? ZeronDark.hoverWash : ZeronDark.surfaceBase), fadeA), ZeronDark.withAlpha(dActive || dHov > 0.1 ? ZeronDark.accent : ZeronDark.border, fadeA), 5, 0, dHov, 12, 2.0, 0, 0.80, 0)
                pushText(diffLbl, diffX + 8, 22.5, .sansSmall, ZeronDark.withAlpha(dActive ? ZeronDark.accentBright : ZeronDark.textSecondary, fadeA), fullClip, 0)
                registerHit(.zeronDiffToggleButton, diffX, 7, diffW, 24, .button, "Toggle Diff Viewer")
            }
        }

        // ---- Left Floating Switchglass Sidebar + Centered Chat Canvas Geometry via Coax C11 `sidebar_ergonomics.coax` ----
        let canvasCol = cui3d_desktop_bridge_ergo_canvas_col(
            vw,
            sidebarErgo.openMode.rawValue,
            minimalChatSidebar.widthPt,
            effectiveSidebarOpenAnimForReservation(),
            740.0
        )
        // Secondary Settings 220pt inner sub-nav replaces main chat canvas cleanly beside primary sidebar
        if sidebarErgo.settingsOpen {
            renderMinimalChatSidebar(
                vw: vw, vh: vh, topH: topH, fadeA: fadeA, fullClip: fullClip,
                pushSlab: pushSlab, pushText: pushText, registerHit: registerHit
            )
            renderErgoSettingsSubnavOverlay(
                canvasLeft: canvasCol.canvas_left,
                topH: topH, vw: vw, vh: vh, fadeA: fadeA,
                pushSlab: pushSlab, pushText: pushText, registerHit: registerHit
            )
            if sidebarErgo.overflowSessionId != nil {
                renderErgoRowOverflowMenu(
                    vw: vw, vh: vh,
                    pushSlab: pushSlab, pushText: pushText, registerHit: registerHit
                )
            }
            if zeronSuite.cmdOpen {
                renderZeronCommandPaletteOverlay(
                    vw: vw, vh: vh,
                    pushSlab: pushSlab, pushText: pushText, registerHit: registerHit
                )
            }
            return
        }
        let activeTelemetry = tbenchWorkbench.sessionTelemetry
        let hasActiveTelemetryBar = (isPluginEnabled(DesktopPluginId.tbench) && minimalChat.mode == .live && activeTelemetry?.activeTaskSlug != nil && activeTelemetry?.containerState != "idle")
        let telemetryBarH: Float = hasActiveTelemetryBar ? 38.0 : 0
        let composerAreaH: Float = max(106, minimalChat.zeronComposerH + 56)
        let streamTop: Float = topH + 10 + telemetryBarH
        let streamBottom: Float = vh - composerAreaH
        let streamH: Float = max(streamBottom - streamTop, 120)

        var colW: Float = canvasCol.col_w
        var colX: Float = canvasCol.col_x
        var effectiveStreamTop: Float = streamTop
        if zeronSuite.splitEnabled && !zeronSuite.diffOpen {
            let splitVp = cui3d_core_v4_t(
                x: canvasCol.canvas_left + 12.0,
                y: streamTop,
                z: max(200.0, canvasCol.canvas_w - 24.0),
                w: streamH
            )
            let pCount = computeZeronSplitLayout(viewport: splitVp)
            if pCount >= 2 {
                let p0 = zeronSuite.splitOutPanes[0].rect
                colX = p0.x + 12.0
                colW = max(180.0, p0.z - 24.0)
                effectiveStreamTop = p0.y + 38.0
            }
        }

        // Precompute overlay occlusion boxes so Pass 3 background glyphs never bleed over Pass 2 modals/peek drawers/menus
        var occludeBoxes: [SIMD4<Float>] = []
        var dimBgForCmd = false
        if zeronSuite.cmdOpen {
            refreshCommandPaletteResults()
            let visU32 = UInt32(max(min(zeronSuite.cmdFilteredItems.count, 8), 1))
            let mv = cui3d_zeron_bridge_cmd_modal_rect(vw, vh, visU32)
            occludeBoxes.append(SIMD4<Float>(mv.x - 2.0, mv.y - 2.0, mv.x + mv.z + 2.0, mv.y + mv.w + 2.0))
            dimBgForCmd = true
        }
        if pluginRegistry.isControlCenterOpen {
            let pm = computePluginsControlCenterModalRect(vw: vw, vh: vh)
            occludeBoxes.append(SIMD4<Float>(pm.x - 2.0, pm.y - 2.0, pm.x + pm.z + 2.0, pm.y + pm.w + 2.0))
            dimBgForCmd = true
        }
        if sidebarErgo.openMode == .hidden && sidebarErgo.peekAnim > 0.01 && vw >= CUI3D_SIDEBAR_NARROW_VW_PT {
            let pm = cui3d_desktop_bridge_sidebar_layout(minimalChatSidebar.widthPt, sidebarErgo.peekAnim, vw, vh, topH, fadeA)
            if pm.panel_w > 0 {
                occludeBoxes.append(SIMD4<Float>(pm.panel_x - 2, pm.panel_y - 2, pm.panel_x + pm.panel_w + 4, pm.panel_y + pm.panel_h + 4))
            }
        }
        if vw < CUI3D_SIDEBAR_NARROW_VW_PT && sidebarErgo.narrowDrawerAnim > 0.01 {
            let dr = cui3d_desktop_bridge_ergo_narrow_drawer_rect(vw, vh, topH, sidebarErgo.narrowDrawerAnim)
            occludeBoxes.append(SIMD4<Float>(dr.x, dr.y, dr.x + dr.z + 2, dr.y + dr.w))
        }
        if sidebarErgo.overflowSessionId != nil {
            let om = cui3d_desktop_bridge_ergo_overflow_menu_rect(Float(sidebarErgo.overflowAnchorPt.x), Float(sidebarErgo.overflowAnchorPt.y), vw, vh)
            occludeBoxes.append(SIMD4<Float>(om.x - 2, om.y - 2, om.x + om.z + 2, om.y + om.w + 2))
        }
        func bgPushText(_ str: String, _ x: Float, _ y: Float, _ style: Cui3dGlyphAtlas.Style, _ col: SIMD4<Float>, _ clip: SIMD4<Float>, _ lift: Float) {
            if occludeBoxes.isEmpty {
                pushText(str, x, y, style, col, clip, lift)
                return
            }
            let drawCol = dimBgForCmd ? SIMD4<Float>(col.x, col.y, col.z, col.w * 0.34) : col
            var curClip = clip
            let lineTop = y - 18.0
            let lineBot = y + 6.0
            for oc in occludeBoxes {
                if lineBot <= oc.y || lineTop >= oc.w { continue }
                if curClip.z <= oc.x || curClip.x >= oc.z { continue }
                if x >= oc.x && x < oc.z {
                    curClip.x = max(curClip.x, oc.z + 2.0)
                } else if x < oc.x {
                    curClip.z = min(curClip.z, oc.x - 2.0)
                }
            }
            if curClip.z > curClip.x + 1.0 {
                pushText(str, x, y, style, drawCol, curClip, lift)
            }
        }

        let resolvedBriefText: String = {
            guard hasActiveTelemetryBar, let tel = activeTelemetry else { return "" }
            if let inst = tel.activeTaskInstruction?.trimmingCharacters(in: .whitespacesAndNewlines), !inst.isEmpty {
                return inst
            }
            if let slug = tel.activeTaskSlug,
               let curated = tbenchWorkbench.catalog.tasks.first(where: { $0.slug == slug }) {
                return "\(curated.headline)\n\(curated.whatItTeaches)"
            }
            return ""
        }()
        let briefSlugForParse = activeTelemetry?.activeTaskSlug ?? "task"
        let briefBlocks: [MinimalChatBlock] = (hasActiveTelemetryBar && !resolvedBriefText.isEmpty)
            ? parseLiveMarkdownIntoMinimalBlocks(itemId: "tbench_brief:\(briefSlugForParse)", text: resolvedBriefText)
            : []
        let briefRawLineCount: Int = resolvedBriefText.isEmpty
            ? 0
            : resolvedBriefText.split(separator: "\n", omittingEmptySubsequences: false).count
        let briefMaxViewportH: Float = 240.0
        let briefInnerW: Float = max(colW - 30.0, 160.0)
        let activePopoverTopY = computeZeronActivePopoverTopY(vh: vh, colW: colW)
        let effectiveStreamClipBottom = cui3d_desktop_bridge_composer_stream_clip_bottom(
            streamTop,
            streamBottom,
            activePopoverTopY ?? -1.0
        )
        let streamClip = SIMD4<Float>(colX - 14, effectiveStreamTop, colX + colW + 14, effectiveStreamClipBottom)

        // Slim 32pt Active Terminal-Bench Tactical Telemetry Strip (Chamfered UNN Deck + Andor S2 Segmented Tick-Bar)
        if hasActiveTelemetryBar, let tel = activeTelemetry, let slug = tel.activeTaskSlug {
            let barY = topH + 6
            let hdrH: Float = 32
            let statusCol: SIMD4<Float> = (tel.passed == true) ? ZeronDark.success : (tel.passed == false ? ZeronDark.danger : ZeronDark.accentBright)
            pushSlab(colX, barY, colW, hdrH, fullClip, ZeronDark.withAlpha(ZeronDark.cardBg, fadeA), ZeronDark.withAlpha(statusCol, 0.58 * fadeA), 7, 0, 0, 12, 2.0, 1.0, 0.90, 0)
            pushSlab(colX + 12, barY + 9, 14, 14, fullClip, .zero, ZeronDark.withAlpha(statusCol, fadeA), 0, 0, 0, 15, ZeronIconId.terminal.rawValue, 0, 0, 0)

            let stopW: Float = 44
            let verW: Float = 50
            let stopX = colX + colW - 8 - stopW
            let verX = stopX - 6 - verW

            pushSlab(verX, barY + 5, verW, 22, fullClip, ZeronDark.withAlpha(ZeronDark.primaryBg, fadeA), ZeronDark.withAlpha(ZeronDark.accent, 0.65 * fadeA), 4, 0, currentHoveredHit == .tbenchQuickVerify ? 0.35 : 0, 12, 2.0, 0, 0.85, 0)
            bgPushText("Verify", verX + (verW - atlas.measureWidth("Verify", style: .sansSmall)) * 0.5, barY + 19.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.primaryInk, fadeA), fullClip, 0)
            registerHit(.tbenchQuickVerify, verX, barY + 5, verW, 22, .button, "Verify Terminal-Bench container")

            pushSlab(stopX, barY + 5, stopW, 22, fullClip, ZeronDark.withAlpha(ZeronDark.dangerWash, fadeA), ZeronDark.withAlpha(ZeronDark.danger, 0.55 * fadeA), 4, 0, currentHoveredHit == .tbenchQuickStop ? 0.35 : 0, 12, 2.0, 0, 0.85, 0)
            bgPushText("Stop", stopX + (stopW - atlas.measureWidth("Stop", style: .sansSmall)) * 0.5, barY + 19.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.danger, fadeA), fullClip, 0)
            registerHit(.tbenchQuickStop, stopX, barY + 5, stopW, 22, .button, "Stop Terminal-Bench container")

            // Compact Andor S2 Segmented Tick-Bar Meter right of telemetry readout
            let meterW: Float = 52
            let meterX = verX - 8 - meterW
            let meterFrac: Float = tel.criteriaTotal > 0
                ? Float(tel.criteriaPassed) / Float(max(tel.criteriaTotal, 1))
                : (reducedMotion ? 0.45 : (0.28 + 0.38 * (0.5 + 0.5 * sin(Float(simClock) * 2.2))))
            pushSlab(meterX, barY + 10, meterW, 12, fullClip, ZeronDark.withAlpha(ZeronDark.surfaceBase, fadeA), ZeronDark.withAlpha(statusCol, fadeA), 2, 0, 0, 12, 3.0, meterFrac, 0.7, 0)

            var statParts: [String] = [slug]
            if tel.criteriaTotal > 0 {
                statParts.append("\(tel.passed == true ? "PASS" : "FAIL") \(tel.criteriaPassed)/\(tel.criteriaTotal)")
            } else {
                statParts.append(tel.containerState)
            }
            statParts.append("S1:\(tel.s1Rounds) S2:\(tel.s2Escalations)")
            if let rc = tel.roundCount, rc > 0 {
                statParts.append("R\(rc)")
            }
            if let backend = tel.activeBackend, !backend.isEmpty {
                statParts.append(backend == "cloud-tee" ? "CLOUD TEE" : "LOCAL")
            }
            statParts.append(String(format: "$%.3f", tel.gaListCostUsd))
            if tel.dragoonCompactAccepted + tel.dragoonCompactFallback > 0 {
                statParts.append("C:\(tel.dragoonCompactAccepted)/\(tel.dragoonCompactAccepted + tel.dragoonCompactFallback)")
            }
            if tel.duplicateProbesBlocked > 0 {
                statParts.append("Dedup:\(tel.duplicateProbesBlocked)")
            }
            if let cache = tel.prefixCacheHitPct {
                statParts.append(String(format: "Cache %.0f%%", cache))
            }
            let statLine = statParts.joined(separator: " · ")
            let statClip = SIMD4<Float>(colX + 30, barY, meterX - 6, barY + hdrH)
            bgPushText(statLine, colX + 30, barY + 20, .monoStat, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), statClip, 0)
        }

        func syntaxColor(_ c: MinimalCodeColor, alpha: Float) -> SIMD4<Float> {
            minimalSyntaxColor(c, alpha: alpha)
        }

        func proseColor(_ k: TokenColorKind, alpha: Float) -> SIMD4<Float> {
            minimalProseColor(k, alpha: alpha)
        }

        func layoutProse(_ tokens: [StyledToken], maxW: Float, revealedLimit: Int, startUnit: Int) -> (lines: [[(tok: StyledToken, x: Float, y: Float, unitIdx: Int)]], height: Float) {
            minimalLayoutProse(tokens, maxW: maxW, revealedLimit: revealedLimit, startUnit: startUnit)
        }

        func wrapHighlightedCodeLines(
            _ lines: [MinimalCodeLine],
            maxCodeW: Float,
            revealedLimit: Int,
            startUnit: Int
        ) -> [(number: Int?, tokens: [(tok: MinimalCodeToken, unitIdx: Int)])] {
            minimalWrapHighlightedCodeLines(lines, maxCodeW: maxCodeW, revealedLimit: revealedLimit, startUnit: startUnit)
        }

        // Helper to build readable body text for collapsible Thinking / Tool / Diff items
        func detailText(for item: ZeratulTranscriptItem) -> String {
            switch item.kind {
            case .thinking:
                let t = item.text.trimmingCharacters(in: .whitespacesAndNewlines)
                return t.isEmpty ? "(No reasoning text captured)" : t
            case .tool:
                var parts: [String] = []
                if !item.burstSteps.isEmpty {
                    parts.append(item.burstSteps.joined(separator: "\n"))
                } else if !item.toolSummary.isEmpty {
                    parts.append("$ \(item.toolSummary)")
                }
                let out = item.toolOutput.trimmingCharacters(in: .whitespacesAndNewlines)
                if !out.isEmpty {
                    parts.append(out)
                }
                return parts.isEmpty ? item.toolName : parts.joined(separator: "\n\n")
            case .diff:
                let t = item.text.trimmingCharacters(in: .whitespacesAndNewlines)
                return t.isEmpty ? item.diffFilePath : t
            default:
                return item.text
            }
        }

        // Helper to wrap plain monospace/small lines inside expandable Reasoning / Tool / Diff drawers
        func wrapDrawerLines(_ text: String, maxW: Float, style: Cui3dGlyphAtlas.Style) -> [String] {
            var out: [String] = []
            let rawLines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
            for raw in rawLines {
                if raw.isEmpty {
                    out.append("")
                    continue
                }
                if atlas.measureWidth(raw, style: style) <= maxW {
                    out.append(raw)
                    continue
                }
                var cur = ""
                for word in raw.split(separator: " ", omittingEmptySubsequences: false) {
                    let wStr = String(word)
                    let cand = cur.isEmpty ? wStr : "\(cur) \(wStr)"
                    if !cur.isEmpty && atlas.measureWidth(cand, style: style) > maxW {
                        out.append(cur)
                        cur = wStr
                    } else {
                        cur = cand
                    }
                }
                if !cur.isEmpty { out.append(cur) }
            }
            if out.count > 48 {
                out = Array(out.prefix(47)) + ["… (\(out.count - 47) more lines)"]
            }
            return out
        }

        // Build unified render nodes:
        enum RenderNode {
            case userBubble(tokens: [StyledToken])
            case assistantTurn(
                id: String,
                itemIndex: Int?,
                blocks: [MinimalChatBlock],
                revealedUnits: Int,
                unitTimes: [Double],
                streamStart: Double,
                isStreaming: Bool,
                infoExpanded: Bool,
                infoExpandAnim: Float,
                metricsSummary: String,
                copiedAt: Double?
            )
            case activityGroup(ZeronActivityGroupData)
            case tbenchTaskBrief(slug: String, domain: String?, blocks: [MinimalChatBlock], rawLineCount: Int, contentH: Float, expanded: Bool)
            case errorLine(text: String)
            case lockPrompt(ZeratulLockConflictPrompt)
            case approvalCard(index: Int, approval: ZeratulLiveApproval)
        }

        var nodes: [RenderNode] = []
        if minimalChat.mode == .demo {
            for msg in minimalChat.messages {
                if msg.isUser, case .prose(let toks) = msg.blocks.first {
                    nodes.append(.userBubble(tokens: toks))
                } else {
                    nodes.append(.assistantTurn(
                        id: msg.id,
                        itemIndex: nil,
                        blocks: msg.blocks,
                        revealedUnits: msg.revealedUnits,
                        unitTimes: msg.unitTimes,
                        streamStart: msg.streamStart,
                        isStreaming: msg.isStreaming,
                        infoExpanded: false,
                        infoExpandAnim: 0,
                        metricsSummary: "",
                        copiedAt: nil
                    ))
                }
            }
        } else {
            // Live Local Zeratul mode!
            if let intro = minimalChat.messages.first {
                nodes.append(.assistantTurn(
                    id: intro.id,
                    itemIndex: nil,
                    blocks: intro.blocks,
                    revealedUnits: intro.revealedUnits,
                    unitTimes: intro.unitTimes,
                    streamStart: intro.streamStart,
                    isStreaming: intro.isStreaming,
                    infoExpanded: false,
                    infoExpandAnim: 0,
                    metricsSummary: "",
                    copiedAt: nil
                ))
            }
            if let lp = lockConflictPrompt {
                nodes.append(.lockPrompt(lp))
            }
            var insertedTaskBrief = false
            let canInsertTaskBrief = (hasActiveTelemetryBar && !briefBlocks.isEmpty && activeTelemetry?.activeTaskSlug != nil)
            let briefSlug = activeTelemetry?.activeTaskSlug ?? ""
            let briefDomain = activeTelemetry?.activeTaskDomain
            let briefContentH: Float = canInsertTaskBrief
                ? measureTBenchBriefContentHeight(slug: briefSlugForParse, blocks: briefBlocks, innerW: briefInnerW)
                : 0.0
            let lastTBenchUserIdx: Int? = canInsertTaskBrief ? zeratulItems.lastIndex(where: {
                guard $0.kind == .user else { return false }
                let lt = $0.text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                return lt.hasPrefix("/tbench ") || lt.hasPrefix("/bench ") || lt.hasPrefix("tbench ")
            }) : nil
            if canInsertTaskBrief && lastTBenchUserIdx == nil {
                nodes.append(.tbenchTaskBrief(slug: briefSlug, domain: briefDomain, blocks: briefBlocks, rawLineCount: briefRawLineCount, contentH: briefContentH, expanded: tbenchWorkbench.taskBriefExpanded))
                insertedTaskBrief = true
            }

            var zIdx = 0
            while zIdx < zeratulItems.count {
                let item = zeratulItems[zIdx]
                switch item.kind {
                case .user:
                    nodes.append(.userBubble(tokens: makeProseTokens(item.text)))
                    if canInsertTaskBrief && !insertedTaskBrief && zIdx == lastTBenchUserIdx {
                        nodes.append(.tbenchTaskBrief(slug: briefSlug, domain: briefDomain, blocks: briefBlocks, rawLineCount: briefRawLineCount, contentH: briefContentH, expanded: tbenchWorkbench.taskBriefExpanded))
                        insertedTaskBrief = true
                    }
                    zIdx += 1
                case .assistant:
                    // Skip whitespace-only intermediate assistant chunks (e.g. "\n\n" emitted before a tool call)
                    // so they never render empty "✦ Zeratul" ghost rows or fragment an Activity Group.
                    if !item.isStreaming && item.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        zIdx += 1
                        continue
                    }
                    let blocks = parseLiveMarkdownIntoMinimalBlocks(itemId: item.id, text: item.text)
                    if !item.isStreaming && blocks.isEmpty {
                        zIdx += 1
                        continue
                    }
                    let total = countBlockUnits(blocks)
                    var summary = item.metrics.formattedSummary()
                    if summary == "No telemetry recorded" {
                        let modelLabel = activeSessionModel.isEmpty ? "psionic/zeratul" : activeSessionModel
                        summary = "\(modelLabel) · \(activeSessionProvider)"
                    }
                    nodes.append(.assistantTurn(
                        id: item.id,
                        itemIndex: zIdx,
                        blocks: blocks,
                        revealedUnits: total,
                        unitTimes: [],
                        streamStart: item.startedAt,
                        isStreaming: item.isStreaming,
                        infoExpanded: item.infoExpanded,
                        infoExpandAnim: item.infoExpandAnim,
                        metricsSummary: summary,
                        copiedAt: item.copiedAt
                    ))
                    zIdx += 1
                case .thinking, .tool, .diff:
                    var slice: [(index: Int, item: ZeratulTranscriptItem)] = []
                    while zIdx < zeratulItems.count {
                        let curItem = zeratulItems[zIdx]
                        let ak = curItem.kind
                        if ak == .assistant && !curItem.isStreaming && curItem.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            zIdx += 1
                            continue
                        }
                        if ak != .thinking && ak != .tool && ak != .diff { break }
                        slice.append((index: zIdx, item: curItem))
                        zIdx += 1
                    }
                    let isTrailing = (zIdx == zeratulItems.count)
                    let group = buildZeronActivityGroup(slice: slice, isTrailing: isTrailing, colW: colW)
                    nodes.append(.activityGroup(group))
                case .error:
                    nodes.append(.errorLine(text: item.text))
                    zIdx += 1
                }
            }
            // Live approvals are docked directly into the Zeron composer header (only overflow >1 renders in stream)
            if liveApprovals.count > 1 {
                for ai in 1..<liveApprovals.count {
                    nodes.append(.approvalCard(index: ai, approval: liveApprovals[ai]))
                }
            }
        }

        // Measure total height for smooth tail-following scroll
        var totalContentH: Float = 8
        let msgGap: Float = 20
        var measuredHeights: [Float] = []
        measuredHeights.reserveCapacity(nodes.count)

        for node in nodes {
            switch node {
            case .userBubble(let toks):
                let maxInnerW = floor(colW * 0.76) - 32
                let res = layoutProse(toks, maxW: maxInnerW, revealedLimit: toks.count, startUnit: 0)
                let h = res.height + 20
                measuredHeights.append(h)
                totalContentH += h + msgGap
            case .assistantTurn(let msgId, let itemIndex, let blocks, let revealedUnits, _, _, let isStreaming, _, let infoExpandAnim, _, _):
                var h: Float = 0
                var unitCursor = 0
                for (bi, block) in blocks.enumerated() {
                    if unitCursor >= revealedUnits { break }
                    switch block {
                    case .prose(let toks):
                        let res = layoutProse(toks, maxW: colW - 8, revealedLimit: revealedUnits, startUnit: unitCursor)
                        h += res.height + 6
                        unitCursor += toks.count
                    case .code(_, _, _, let lines):
                        let wrappedCode = wrapHighlightedCodeLines(lines, maxCodeW: max(colW - 64, 120), revealedLimit: revealedUnits, startUnit: unitCursor)
                        if !wrappedCode.isEmpty {
                            h += (34 + Float(wrappedCode.count) * 19.0 + 18) + 12
                        }
                        unitCursor += lines.reduce(0) { $0 + max($1.tokens.count, 1) }
                    case .table(let table, let tokenCount):
                        let laid = cachedMinimalTableLayout(msgId: msgId, blockIdx: bi, table: table, width: colW)
                        h += laid.height + 16
                        unitCursor += tokenCount
                    }
                }
                if itemIndex != nil && !isStreaming {
                    h += 24.0
                }
                if infoExpandAnim > 0.005 {
                    h += 38.0 * infoExpandAnim
                }
                measuredHeights.append(h)
                totalContentH += h + msgGap
            case .activityGroup(let group):
                let h = measureZeronActivityGroup(group)
                measuredHeights.append(h)
                totalContentH += h + 12
            case .tbenchTaskBrief(_, _, let blocks, _, let contentH, let expanded):
                let hdrH: Float = 32.0
                let viewportH: Float = (expanded && !blocks.isEmpty) ? min(contentH, briefMaxViewportH) : 0.0
                let bodyH: Float = viewportH > 0 ? (1.0 + viewportH) : 0.0
                let h = hdrH + bodyH
                measuredHeights.append(h)
                totalContentH += h + 14
            case .errorLine(let txt):
                let toks = makeProseTokens(txt)
                let res = layoutProse(toks, maxW: colW - 28, revealedLimit: toks.count, startUnit: 0)
                let h = res.height + 16
                measuredHeights.append(h)
                totalContentH += h + 14
            case .lockPrompt:
                measuredHeights.append(108)
                totalContentH += 108 + msgGap
            case .approvalCard:
                measuredHeights.append(106)
                totalContentH += 106 + msgGap
            }
        }

        let showFenixStarterChips = (isPluginEnabled(DesktopPluginId.fenixSandbox) && minimalChat.mode == .live && zeratulItems.isEmpty && fenixSandbox.summary.fileCount > 0)
        if showFenixStarterChips && !zeronSuite.diffOpen {
            totalContentH += 94
        }

        let trailingIsLiveActivity: Bool = {
            if case .activityGroup(let g) = nodes.last, g.isLive { return true }
            return false
        }()
        let showLiveWorkingPulse =
            (minimalChat.mode == .demo && minimalChat.demoStage == .waitingBeforeCodeReply) ||
            (minimalChat.mode == .live && zeratulTurnStatus == "running" && zeratulItems.last?.isStreaming != true && !trailingIsLiveActivity)
        if showLiveWorkingPulse && !zeronSuite.diffOpen {
            totalContentH += 34
        }

        minimalChat.maxScrollY = max(0, totalContentH - streamH + 12)
        if minimalChat.isFollowingTail {
            minimalChat.scrollY += (minimalChat.maxScrollY - minimalChat.scrollY) * 0.28
            if abs(minimalChat.maxScrollY - minimalChat.scrollY) < 0.8 {
                minimalChat.scrollY = minimalChat.maxScrollY
            }
        } else {
            minimalChat.scrollY = max(0, min(minimalChat.maxScrollY, minimalChat.scrollY))
        }

        // Render every node in the centered column (suppressed when full-canvas Diff Viewer overlay is open)
        var curY: Float = effectiveStreamTop + 8 - minimalChat.scrollY + (1.0 - reveal) * 14.0
        for (ni, node) in nodes.enumerated() where !zeronSuite.diffOpen {
            let nodeH = measuredHeights[ni]
            let stepGap: Float
            switch node {
            case .activityGroup: stepGap = 12
            case .tbenchTaskBrief: stepGap = 14
            case .errorLine: stepGap = 14
            default: stepGap = msgGap
            }

            if curY + nodeH < streamTop - 60 || curY > streamBottom + 60 {
                curY += nodeH + stepGap
                continue
            }

            switch node {
            case .userBubble(let toks):
                let maxInnerW = floor(colW * 0.78) - 28
                let res = layoutProse(toks, maxW: maxInnerW, revealedLimit: toks.count, startUnit: 0)
                var actualMaxLineW: Float = 0
                for line in res.lines {
                    if let last = line.last {
                        let w = last.x + atlas.measureWidth(last.tok.text, style: last.tok.style)
                        actualMaxLineW = max(actualMaxLineW, w)
                    }
                }
                let bubbleW = min(floor(colW * 0.78), max(actualMaxLineW + 28, 76))
                let bubbleX = colX + colW - bubbleW
                // Chamfered UNN blue-glass operator prompt slate with luminous right ice-cyan edge bar (Kind 12 Mode 2, extra.y = 2.0)
                pushSlab(bubbleX, curY, bubbleW, nodeH, streamClip, ZeronDark.withAlpha(ZeronDark.bubbleBg, fadeA), ZeronDark.withAlpha(ZeronDark.accent, 0.55 * fadeA), 9, 0, 0, 12, 2.0, 2.0, 0.85, 0)
                for line in res.lines {
                    for item in line {
                        bgPushText(item.tok.text, bubbleX + 14 + item.x, curY + 10 + item.y, item.tok.style, proseColor(item.tok.colorKind, alpha: fadeA), streamClip, 0)
                    }
                }

            case .assistantTurn(let msgId, let itemIndex, let blocks, let revealedUnits, let unitTimes, let streamStart, let isStreaming, let infoExpanded, let infoExpandAnim, let metricsSummary, let copiedAt):
                // Zeron ZGX `transcript.luau`: clean assistant prose with ZERO repeated "✦ Zeratul" header spam
                var blockY = curY
                var unitCursor = 0

                for (bi, block) in blocks.enumerated() {
                    if unitCursor >= revealedUnits { break }
                    switch block {
                    case .prose(let toks):
                        let res = layoutProse(toks, maxW: colW - 8, revealedLimit: revealedUnits, startUnit: unitCursor)
                        for line in res.lines {
                            for item in line {
                                let hasStamp = item.unitIdx < unitTimes.count
                                let arrival = hasStamp ? unitTimes[item.unitIdx] : max(0, simClock - 1.0)
                                let ageMs = Float(max(0, (simClock - arrival) * 1000.0))
                                let tokA = (reducedMotion || !hasStamp) ? 1.0 : cui3d_bridge_stream_token_alpha(ageMs)
                                let lift = (reducedMotion || !hasStamp) ? 0.0 : cui3d_bridge_stream_token_lift_pt(ageMs, dpr)
                                let alpha = tokA * fadeA
                                if item.tok.isPill {
                                    let pw = atlas.measureWidth(item.tok.text, style: item.tok.style) + 10
                                    pushSlab(colX + item.x - 5, blockY + item.y - 13.5 + lift, pw, 18.5, streamClip, ZeronDark.withAlpha(ZeronDark.surfaceBase, alpha), ZeronDark.withAlpha(ZeronDark.border, alpha), 5, 0, 0, 12, 0, 0, 0.75, 0)
                                }
                                bgPushText(item.tok.text, colX + item.x, blockY + item.y, item.tok.style, proseColor(item.tok.colorKind, alpha: alpha), streamClip, lift)
                            }
                        }
                        blockY += res.height + 6
                        unitCursor += toks.count

                    case .code(let codeId, let filename, let rawCode, let lines):
                        let gutterW: Float = 38
                        let isWrapDisabled = minimalChat.codeWrapDisabled.contains(codeId)
                        let wrappedCode = wrapHighlightedCodeLines(lines, maxCodeW: isWrapDisabled ? 10000 : max(colW - gutterW - 26, 120), revealedLimit: revealedUnits, startUnit: unitCursor)
                        guard !wrappedCode.isEmpty else {
                            unitCursor += lines.reduce(0) { $0 + max($1.tokens.count, 1) }
                            continue
                        }

                        let headerStripH: Float = 34
                        let lineH: Float = 19.0
                        let codeH: Float = headerStripH + Float(wrappedCode.count) * lineH + 18
                        let codeY = blockY + 4

                        // Psionic HUD Corner-Bracket Switchglass Code Container (Kind 12 Mode 1)
                        pushSlab(colX, codeY, colW, codeH, streamClip, ZeronDark.withAlpha(ZeronDark.cardBg, fadeA), ZeronDark.withAlpha(ZeronDark.border, fadeA), 8, 0, 0, 12, 1.0, 0, 0.90, 0)
                        pushSlab(colX + 1, codeY + 1, colW - 2, headerStripH - 1, streamClip, ZeronDark.withAlpha(ZeronDark.surfaceBase, fadeA), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
                        pushSlab(colX + 1, codeY + headerStripH, colW - 2, 1, streamClip, ZeronDark.withAlpha(ZeronDark.borderSubtle, fadeA), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
                        bgPushText(filename, colX + 14, codeY + 21.5, .monoStat, ZeronDark.withAlpha(ZeronDark.accent, fadeA), streamClip, 0)

                        let copySlot = nextCopySlot
                        nextCopySlot += 1
                        minimalChat.liveCopyPayloads[copySlot] = (codeId: codeId, rawCode: rawCode)

                        let copiedAt = minimalChat.copiedCodeAt[codeId]
                        let copiedRecent = (copiedAt != nil && (simClock - (copiedAt ?? 0)) < 1.8)
                        let copyW: Float = 26
                        let copyX = colX + colW - copyW - 8
                        let copyY = codeY + 5
                        let copyHov = currentHoveredHit == .minimalChatCopyCode(copySlot)
                        if copyHov || copiedRecent {
                            pushSlab(copyX, copyY, copyW, 24, streamClip, ZeronDark.withAlpha(copiedRecent ? ZeronDark.successWash : ZeronDark.hoverWash, fadeA), .zero, 6, 0, 0, 12, 0, 0, 0, 0)
                        }
                        pushSlab(copyX + 6, copyY + 5, 14, 14, streamClip, .zero, ZeronDark.withAlpha(copiedRecent ? ZeronDark.success : (copyHov ? ZeronDark.textPrimary : ZeronDark.textTertiary), fadeA), 0, 0, 0, 15, ZeronIconId.copyCheck.rawValue, copiedRecent ? 1.0 : 0.0, 0, 0)
                        registerHit(.minimalChatCopyCode(copySlot), copyX, copyY, copyW, 24, .button, "Copy \(filename)")

                        let wrapW: Float = 26
                        let wrapX = copyX - wrapW - 4
                        let wrapHov = currentHoveredHit == .zeronCodeWrap(copySlot)
                        if wrapHov || !isWrapDisabled {
                            pushSlab(wrapX, copyY, wrapW, 24, streamClip, ZeronDark.withAlpha(wrapHov ? ZeronDark.hoverWash : ZeronDark.surfaceBase, fadeA), .zero, 6, 0, 0, 12, 0, 0, 0, 0)
                        }
                        pushSlab(wrapX + 6, copyY + 5, 14, 14, streamClip, .zero, ZeronDark.withAlpha(!isWrapDisabled ? ZeronDark.textSecondary : ZeronDark.textDisabled, fadeA), 0, 0, 0, 15, ZeronIconId.wrapText.rawValue, 0, 0, 0)
                        registerHit(.zeronCodeWrap(copySlot), wrapX, copyY, wrapW, 24, .button, "Toggle line wrap")

                        pushSlab(colX + gutterW, codeY + headerStripH + 1, 1, codeH - headerStripH - 2, streamClip, ZeronDark.withAlpha(ZeronDark.borderSubtle, fadeA), .zero, 0, 0, 0, 6, 0, 0, 0, 0)

                        let codeClip = SIMD4<Float>(colX + 4, max(streamClip.y, codeY + headerStripH + 2), colX + colW - 8, min(streamClip.w, codeY + codeH - 4))
                        for (li, row) in wrappedCode.enumerated() {
                            let ly = codeY + headerStripH + 20.0 + Float(li) * lineH
                            if let lineNum = row.number {
                                let numStr = "\(lineNum)"
                                let numW = atlas.measureWidth(numStr, style: .monoStat)
                                bgPushText(numStr, colX + gutterW - 10 - numW, ly, .monoStat, ZeronDark.withAlpha(ZeronDark.textDisabled, fadeA), codeClip, 0)
                            }
                            var cx = colX + gutterW + 12
                            for entry in row.tokens {
                                let hasStamp = entry.unitIdx < unitTimes.count
                                let arrival = hasStamp ? unitTimes[entry.unitIdx] : streamStart
                                let ageMs = Float(max(0, (simClock - arrival) * 1000.0))
                                let tokA = ((reducedMotion || !hasStamp) ? 1.0 : cui3d_bridge_stream_token_alpha(ageMs)) * fadeA
                                bgPushText(entry.tok.text, cx, ly, .monoCode, syntaxColor(entry.tok.color, alpha: tokA), codeClip, 0)
                                cx += atlas.measureWidth(entry.tok.text, style: .monoCode)
                            }
                        }

                        blockY = codeY + codeH + 8
                        unitCursor += lines.reduce(0) { $0 + max($1.tokens.count, 1) }

                    case .table(let table, let tokenCount):
                        let laid = cachedMinimalTableLayout(msgId: msgId, blockIdx: bi, table: table, width: colW)
                        let tableY = blockY + 6
                        let nowClock = simClock
                        let isReducedMotion = reducedMotion
                        let alphaForTok: (Int) -> Float = { tokIdx in
                            let hasStamp = tokIdx < unitTimes.count
                            let arrival = hasStamp ? unitTimes[tokIdx] : max(0, nowClock - 1.0)
                            let ageMs = Float(max(0, (nowClock - arrival) * 1000.0))
                            let tokA = (isReducedMotion || !hasStamp) ? 1.0 : cui3d_bridge_stream_token_alpha(ageMs)
                            return tokA * fadeA
                        }
                        emitGpuMarkdownTableSlabs(
                            laid.decorRects,
                            offsetX: colX,
                            offsetY: tableY,
                            clip: streamClip,
                            cAccent: ZeronDark.accent,
                            psionicHud: true,
                            alphaForToken: alphaForTok,
                            pushSlab: pushSlab
                        )
                        for pr in laid.pillRects {
                            let a = alphaForTok(pr.tokenIndex)
                            guard a > 0.004 else { continue }
                            pushSlab(
                                colX + pr.rect.x, tableY + pr.rect.y, pr.rect.z, pr.rect.w,
                                streamClip,
                                ZeronDark.withAlpha(ZeronDark.surfaceBase, a),
                                ZeronDark.withAlpha(ZeronDark.border, a),
                                PureGpuTableTheme.codePillRadius, 0, 0, 12, 0, 0, 0.75 * a, 0
                            )
                        }
                        for g in laid.placed {
                            let a = alphaForTok(g.tokenIndex)
                            guard a > 0.004 else { continue }
                            bgPushText(String(g.scalar), colX + g.x, tableY + g.y, g.style, proseColor(g.colorKind, alpha: a), streamClip, 0)
                        }
                        blockY = tableY + laid.height + 10
                        unitCursor += tokenCount
                    }
                }

                // Subtle Zeron bottom-left Copy & Info icon row on completed assistant turns
                if let zIdx = itemIndex, !isStreaming {
                    let actY = blockY + 2
                    let copiedRecent = (copiedAt != nil && (simClock - (copiedAt ?? 0)) < 1.8)
                    let copyW: Float = 24
                    let copyX = colX
                    let copyHov = currentHoveredHit == .zeratulCopy(zIdx)
                    if copyHov || copiedRecent {
                        pushSlab(copyX, actY, copyW, 22, streamClip, ZeronDark.withAlpha(copiedRecent ? ZeronDark.successWash : ZeronDark.hoverWash, fadeA), .zero, 6, 0, 0, 12, 0, 0, 0, 0)
                    }
                    pushSlab(copyX + 5, actY + 4, 14, 14, streamClip, .zero, ZeronDark.withAlpha(copiedRecent ? ZeronDark.success : (copyHov ? ZeronDark.textPrimary : ZeronDark.textDisabled), fadeA), 0, 0, 0, 15, ZeronIconId.copyCheck.rawValue, copiedRecent ? 1.0 : 0.0, 0, 0)
                    registerHit(.zeratulCopy(zIdx), copyX, actY, copyW, 22, .button, "Copy response")

                    let infoW: Float = 24
                    let infoX = copyX + copyW + 4
                    let infoHov = currentHoveredHit == .zeratulInfo(zIdx)
                    if infoHov || infoExpanded {
                        pushSlab(infoX, actY, infoW, 22, streamClip, ZeronDark.withAlpha(infoExpanded ? ZeronDark.selectedWash : ZeronDark.hoverWash, fadeA), .zero, 6, 0, 0, 12, 0, 0, 0, 0)
                    }
                    pushSlab(infoX + 5, actY + 4, 14, 14, streamClip, .zero, ZeronDark.withAlpha(infoExpanded ? ZeronDark.textPrimary : (infoHov ? ZeronDark.textPrimary : ZeronDark.textDisabled), fadeA), 0, 0, 0, 15, ZeronIconId.infoCircle.rawValue, 0, 0, 0)
                    registerHit(.zeratulInfo(zIdx), infoX, actY, infoW, 22, .button, "Toggle message telemetry info")
                    blockY = actY + 22
                }

                // Zeron flat-glass collapsible Info telemetry drawer
                if infoExpandAnim > 0.005 && !metricsSummary.isEmpty {
                    let infoH: Float = 30.0 * infoExpandAnim
                    let infoY = blockY + 4
                    let infoClip = SIMD4<Float>(
                        max(streamClip.x, colX),
                        max(streamClip.y, infoY),
                        min(streamClip.z, colX + colW),
                        min(streamClip.w, infoY + infoH)
                    )
                    if infoClip.w > infoClip.y {
                        let ia = infoExpandAnim * fadeA
                        pushSlab(colX, infoY, colW, max(infoH, 1), streamClip, ZeronDark.withAlpha(ZeronDark.cardBg, ia), ZeronDark.withAlpha(ZeronDark.border, ia), 8, 0, 0, 12, 0, 0, 0.85, 0)
                        bgPushText(metricsSummary, colX + 12, infoY + 19.0, .monoStat, ZeronDark.withAlpha(ZeronDark.textSecondary, ia), infoClip, 0)
                    }
                }

            case .activityGroup(let group):
                renderZeronActivityGroup(
                    group,
                    colX: colX,
                    colW: colW,
                    curY: curY,
                    fadeA: fadeA,
                    streamClip: streamClip,
                    pushSlab: pushSlab,
                    pushText: bgPushText,
                    registerHit: registerHit
                )

            case .tbenchTaskBrief(let slug, let domain, let blocks, let rawLineCount, let contentH, let expanded):
                renderTBenchBriefCard(
                    slug: slug,
                    domain: domain,
                    blocks: blocks,
                    rawLineCount: rawLineCount,
                    contentH: contentH,
                    expanded: expanded,
                    maxViewportH: briefMaxViewportH,
                    innerW: briefInnerW,
                    colX: colX,
                    colW: colW,
                    curY: curY,
                    nodeH: nodeH,
                    fadeA: fadeA,
                    streamClip: streamClip,
                    nextCopySlot: &nextCopySlot,
                    pushSlab: pushSlab,
                    pushText: bgPushText,
                    registerHit: registerHit
                )

            case .errorLine(let txt):
                pushSlab(colX, curY, colW, nodeH, streamClip, ZeronDark.withAlpha(ZeronDark.dangerWash, fadeA), ZeronDark.withAlpha(ZeronDark.danger, 0.65 * fadeA), 8, 0, 0, 12, 2.0, 1.0, 0.88, 0)
                let toks = makeProseTokens(txt)
                let res = layoutProse(toks, maxW: colW - 28, revealedLimit: toks.count, startUnit: 0)
                for line in res.lines {
                    for item in line {
                        bgPushText(item.tok.text, colX + 14 + item.x, curY + 8 + item.y, item.tok.style, ZeronDark.withAlpha(ZeronDark.danger, fadeA), streamClip, 0)
                    }
                }

            case .lockPrompt(let lp):
                pushSlab(colX, curY, colW, nodeH, streamClip, ZeronDark.withAlpha(ZeronDark.cardBg, fadeA), ZeronDark.withAlpha(ZeronDark.warning, 0.72 * fadeA), 8, 0, 0, 12, 1.0, 0, 0.90, 0)
                let cardTextClip = SIMD4<Float>(colX + 16, max(streamClip.y, curY + 4), colX + colW - 16, min(streamClip.w, curY + nodeH - 4))
                let title: String
                if lp.inProgress {
                    title = "Taking Over Local Metal GPU…"
                } else if lp.holderPid > 0 {
                    title = "Local Metal GPU Busy (pid \(lp.holderPid))"
                } else {
                    title = "Local Metal GPU Busy"
                }
                if lp.inProgress {
                    pushSlab(colX + 16, curY + 11, 15, 15, cardTextClip, .zero, ZeronDark.withAlpha(ZeronDark.warning, fadeA), 0, 0, 0, 13, 0, 0, 0, 0)
                    bgPushText(title, colX + 38, curY + 24, .sansBold, ZeronDark.withAlpha(ZeronDark.warning, fadeA), cardTextClip, 0)
                } else {
                    bgPushText(title, colX + 16, curY + 24, .sansBold, ZeronDark.withAlpha(ZeronDark.warning, fadeA), cardTextClip, 0)
                }
                let subtitle = lp.inProgress && !lp.progressLabel.isEmpty ? lp.progressLabel : lp.reason
                bgPushText(subtitle, colX + 16, curY + 44, .sansSmall, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), cardTextClip, 0)
                let bw = floor((colW - 48) / 3.0)
                let by = curY + 62
                pushSlab(colX + 16, by, bw, 30, streamClip, ZeronDark.withAlpha(ZeronDark.primaryBg, fadeA), ZeronDark.withAlpha(ZeronDark.accentBright, fadeA), 6, 0, currentHoveredHit == .lockUseCloud ? 0.3 : 0, 12, 2.0, 0, 0.90, 0)
                bgPushText("Use Cloud PQ4A", colX + 16 + (bw - atlas.measureWidth("Use Cloud PQ4A", style: .sansSmall)) * 0.5, by + 19.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.primaryInk, fadeA), streamClip, 0)
                registerHit(.lockUseCloud, colX + 16, by, bw, 30, .button, "Use Cloud PQ4A")

                let wx = colX + 24 + bw
                pushSlab(wx, by, bw, 30, streamClip, ZeronDark.withAlpha(ZeronDark.surfaceBase, fadeA), ZeronDark.withAlpha(ZeronDark.border, fadeA), 6, 0, currentHoveredHit == .lockWaitLocal ? 0.3 : 0, 12, 2.0, 0, 0.80, 0)
                bgPushText("Wait", wx + (bw - atlas.measureWidth("Wait", style: .sansSmall)) * 0.5, by + 19.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), streamClip, 0)
                registerHit(.lockWaitLocal, wx, by, bw, 30, .button, "Wait for local Metal")

                let tx = wx + bw + 8
                let takeLbl = lp.inProgress ? "Taking Over…" : "Take Over"
                let takeAlpha: Float = lp.inProgress ? 0.55 * fadeA : fadeA
                pushSlab(tx, by, bw, 30, streamClip, ZeronDark.withAlpha(ZeronDark.dangerWash, takeAlpha), ZeronDark.withAlpha(ZeronDark.danger, 0.60 * takeAlpha), 6, 0, (!lp.inProgress && currentHoveredHit == .lockTakeOver) ? 0.3 : 0, 12, 2.0, 0, 0.85, 0)
                bgPushText(takeLbl, tx + (bw - atlas.measureWidth(takeLbl, style: .sansSmall)) * 0.5, by + 19.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.danger, takeAlpha), streamClip, 0)
                registerHit(.lockTakeOver, tx, by, bw, 30, .button, "Take over local Metal lock")

            case .approvalCard(let ai, let appr):
                pushSlab(colX, curY, colW, nodeH, streamClip, ZeronDark.withAlpha(ZeronDark.cardBg, fadeA), ZeronDark.withAlpha(ZeronDark.warning, 0.72 * fadeA), 8, 0, 0, 12, 1.0, 0, 0.90, 0)
                bgPushText("Allow \(appr.toolName)?", colX + 16, curY + 24, .sansBold, ZeronDark.withAlpha(ZeronDark.warning, fadeA), streamClip, 0)
                bgPushText(appr.summary, colX + 16, curY + 44, .monoStat, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), streamClip, 0)
                let bw = floor((colW - 40) * 0.5)
                let by = curY + 60
                pushSlab(colX + 16, by, bw, 30, streamClip, ZeronDark.withAlpha(ZeronDark.primaryBg, fadeA), .zero, 8, 0, 0, 12, 0, 0, 0, 0)
                bgPushText("Allow", colX + 16 + (bw - atlas.measureWidth("Allow", style: .sansButton)) * 0.5, by + 19.5, .sansButton, ZeronDark.withAlpha(ZeronDark.primaryInk, fadeA), streamClip, 0)
                registerHit(.liveApprove(ai), colX + 16, by, bw, 30, .button, "Allow \(appr.toolName)")
                let dx = colX + 24 + bw
                pushSlab(dx, by, bw, 30, streamClip, ZeronDark.withAlpha(ZeronDark.dangerWash, fadeA), ZeronDark.withAlpha(ZeronDark.danger, 0.5 * fadeA), 8, 0, 0, 12, 0, 0, 0.8, 0)
                bgPushText("Deny", dx + (bw - atlas.measureWidth("Deny", style: .sansButton)) * 0.5, by + 19.5, .sansButton, ZeronDark.withAlpha(ZeronDark.danger, fadeA), streamClip, 0)
                registerHit(.liveDeny(ai), dx, by, bw, 30, .button, "Deny \(appr.toolName)")
            }

            curY += nodeH + stepGap
        }

        if showFenixStarterChips && !zeronSuite.diffOpen {
            let chipGapX: Float = 10
            let chipGapY: Float = 10
            let chipW: Float = floor((colW - chipGapX) * 0.5)
            let chipH: Float = 36
            for (ci, chip) in Self.fenixDemoChips.enumerated() {
                let col = ci % 2
                let row = ci / 2
                let cx = colX + Float(col) * (chipW + chipGapX)
                let cy = curY + Float(row) * (chipH + chipGapY)
                let isHov = (currentHoveredHit == .fenixDemoChip(ci))
                pushSlab(
                    cx, cy, chipW, chipH,
                    streamClip,
                    ZeronDark.withAlpha(isHov ? ZeronDark.hoverWash : ZeronDark.cardBg, fadeA),
                    ZeronDark.withAlpha(isHov ? ZeronDark.borderStrong : ZeronDark.border, fadeA),
                    7, 0, isHov ? 0.20 : 0.0, 12, 2.0, isHov ? 1.0 : 0.0, 0.85, 0
                )
                bgPushText(chip.label, cx + 14, cy + 22.5, .sansSmall, ZeronDark.withAlpha(isHov ? ZeronDark.textPrimary : ZeronDark.textSecondary, fadeA), streamClip, 0)
                let arrow = "→"
                let aw = atlas.measureWidth(arrow, style: .sansSmall)
                bgPushText(arrow, cx + chipW - 14 - aw, cy + 22.5, .sansSmall, ZeronDark.withAlpha(isHov ? ZeronDark.accentBright : ZeronDark.accent, fadeA), streamClip, 0)
                registerHit(.fenixDemoChip(ci), cx, cy, chipW, chipH, .button, chip.label)
            }
            curY += 86
        }

        if showLiveWorkingPulse && !zeronSuite.diffOpen {
            pushSlab(colX, curY + 2, 16, 16, streamClip, .zero, ZeronDark.withAlpha(ZeronDark.accentBright, fadeA), 0, 0, 0, 13, 0, 0, 0, 0)
            let actLbl = (minimalChat.mode == .live && !zeratulActivity.isEmpty) ? zeratulActivity : "Thinking…"
            bgPushText(actLbl, colX + 24, curY + 14.0, .sansSmall, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), streamClip, 0)
        }

        // ---- Wave C11: Binary Split Chat Secondary Pane + Coax Sash Chrome ----
        if zeronSuite.splitEnabled && !zeronSuite.diffOpen {
            renderZeronSplitSecondaryPaneAndChrome(
                fadeA: fadeA,
                fullClip: fullClip,
                pushSlab: pushSlab,
                pushText: bgPushText,
                registerHit: registerHit
            )
        }

        // ---- Wave C11: Unified & Side-by-Side Split Diff Viewer Overlay ----
        if zeronSuite.diffOpen {
            renderZeronDiffViewerPane(
                canvasLeft: canvasCol.canvas_left,
                canvasW: canvasCol.canvas_w,
                topY: topH + 6.0,
                bottomY: streamBottom + 6.0,
                fadeA: fadeA,
                fullClip: fullClip,
                pushSlab: pushSlab,
                pushText: bgPushText,
                registerHit: registerHit
            )
        }

        // ---- Left Floating Pure-GPU Sidebar (Zeron `sidebar.luau` + UNN Switchglass Card) ----
        let overflowOcclude: SIMD4<Float>? = sidebarErgo.overflowSessionId != nil
            ? {
                let om = cui3d_desktop_bridge_ergo_overflow_menu_rect(Float(sidebarErgo.overflowAnchorPt.x), Float(sidebarErgo.overflowAnchorPt.y), vw, vh)
                return SIMD4<Float>(om.x - 2, om.y - 2, om.x + om.z + 2, om.y + om.w + 2)
            }()
            : nil
        let cmdOccludeForSidebar: SIMD4<Float>? = zeronSuite.cmdOpen ? occludeBoxes.first : nil
        func sbPushText(_ str: String, _ x: Float, _ y: Float, _ st: Cui3dGlyphAtlas.Style, _ col: SIMD4<Float>, _ cl: SIMD4<Float>, _ lift: Float) {
            var c = cl
            let lineTop = y - 18.0
            let lineBot = y + 6.0
            if let om = overflowOcclude, lineBot > om.y && lineTop < om.w && c.z > om.x && c.x < om.z {
                if x < om.x { c.z = min(c.z, om.x - 2.0) } else { c.x = max(c.x, om.z + 2.0) }
            }
            if let cm = cmdOccludeForSidebar, lineBot > cm.y && lineTop < cm.w && c.z > cm.x && c.x < cm.z {
                if x < cm.x { c.z = min(c.z, cm.x - 2.0) } else { c.x = max(c.x, cm.z + 2.0) }
            }
            let drawCol = dimBgForCmd ? SIMD4<Float>(col.x, col.y, col.z, col.w * 0.34) : col
            if c.z > c.x + 1.0 {
                pushText(str, x, y, st, drawCol, c, lift)
            }
        }
        renderMinimalChatSidebar(
            vw: vw,
            vh: vh,
            topH: topH,
            fadeA: fadeA,
            fullClip: fullClip,
            pushSlab: pushSlab,
            pushText: sbPushText,
            registerHit: registerHit
        )

        // ---- Zeron ZGX Floating Unified Composer, Footer Toolbar, Popovers & /tbench Task Picker ----
        renderZeronComposerAndOverlays(
            vw: vw,
            vh: vh,
            dpr: dpr,
            colX: canvasCol.col_x,
            colW: canvasCol.col_w,
            streamBottom: streamBottom,
            fadeA: fadeA,
            fullClip: fullClip,
            pushSlab: pushSlab,
            pushText: bgPushText,
            registerHit: registerHit
        )

        // ---- Wave C12: Per-Row Overflow Menu (`...`) Popover (Above Sidebar & Composer) ----
        if sidebarErgo.overflowSessionId != nil {
            renderErgoRowOverflowMenu(
                vw: vw,
                vh: vh,
                pushSlab: pushSlab,
                pushText: pushText,
                registerHit: registerHit
            )
        }

        // ---- Wave C11: Centered Coax Command Palette Modal (`⌘K`) ----
        if zeronSuite.cmdOpen {
            renderZeronCommandPaletteOverlay(
                vw: vw,
                vh: vh,
                pushSlab: pushSlab,
                pushText: pushText,
                registerHit: registerHit
            )
        }

        // ---- Wave P3: Zero-Core Plugins Control Center Modal (`Cmd+Shift+P` / `/plugins`) ----
        if pluginRegistry.isControlCenterOpen {
            renderPluginsControlCenterModal(
                vw: vw,
                vh: vh,
                pushSlab: pushSlab,
                pushText: pushText,
                registerHit: registerHit
            )
        }

        // ---- Plugin-Gated Corner GPU FPS & Frame-Time Micro-HUD Pill (`psionic/desktop-perf-hud`) ----
        if isPluginEnabled(DesktopPluginId.perfHud) {
            renderCornerGpuFpsBadge(
                vw: vw,
                vh: vh,
                topH: topH,
                colRight: canvasCol.col_x + canvasCol.col_w,
                fadeA: fadeA,
                fullClip: fullClip,
                pushSlab: pushSlab,
                pushText: pushText
            )
        }
    }

    /// Renders a subtle compact Metal GPU FPS & GPU frame-time indicator in the bottom-right corner
    /// (auto-tucking to top-right below the drag bar on very narrow viewports so it never overlaps the composer).
    func renderCornerGpuFpsBadge(
        vw: Float,
        vh: Float,
        topH: Float,
        colRight: Float,
        fadeA: Float,
        fullClip: SIMD4<Float>,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void
    ) {
        let fpsInt = Int(min(displayMaxFps, max(1.0, smoothedFps.rounded())))
        let label: String
        let dotCol: SIMD4<Float>
        let txtCol: SIMD4<Float>
        if isMetalIdlePaused {
            label = "0 FPS · IDLE"
            dotCol = ZeronDark.textTertiary
            txtCol = ZeronDark.textTertiary
        } else {
            if smoothedGpuFrameMs >= 0.05 {
                label = String(format: "%d FPS · %.1fms", fpsInt, smoothedGpuFrameMs)
            } else {
                label = "\(fpsInt) FPS"
            }
            if fpsInt >= 90 {
                dotCol = ZeronDark.success
                txtCol = ZeronDark.textSecondary
            } else if fpsInt >= 55 {
                dotCol = ZeronDark.accent
                txtCol = ZeronDark.textSecondary
            } else {
                dotCol = ZeronDark.warning
                txtCol = ZeronDark.warning
            }
        }
        let pillH: Float = 20.0
        let txtW = atlas.measureWidth(label, style: .monoStat)
        let pillW = ceil(txtW + 24.0)
        let px = vw - pillW - 12.0
        // Bottom-right corner when clear of the centered composer; otherwise tuck neatly under the top bar.
        let fitsBottomRight = (px > colRight + 10.0)
        let py: Float = fitsBottomRight ? (vh - pillH - 10.0) : (topH + 8.0)
        let a = fadeA * (windowIsActive ? 0.90 : 0.60)
        pushSlab(
            px, py, pillW, pillH,
            fullClip,
            ZeronDark.withAlpha(ZeronDark.wellSunken, 0.86 * a),
            ZeronDark.withAlpha(ZeronDark.borderSubtle, 0.90 * a),
            6.0, 0, 0, 12, 0, 0, 0.72, 0
        )
        // Tiny GPU activity dot
        pushSlab(
            px + 7.5, py + (pillH - 5.0) * 0.5, 5.0, 5.0,
            fullClip,
            ZeronDark.withAlpha(dotCol, a),
            .zero,
            2.5, 0, 0, 6, 0, 0, 0, 0
        )
        pushText(label, px + 16.5, py + 13.5, .monoStat, ZeronDark.withAlpha(txtCol, a), fullClip, 0)
    }

    // MARK: - Extracted Markdown Layout & Capped Scrollable TBench Brief Helpers (fast swiftc -O)

    private func minimalSyntaxColor(_ c: MinimalCodeColor, alpha: Float) -> SIMD4<Float> {
        ZeronDark.syntax(c, alpha: alpha)
    }

    private func minimalProseColor(_ k: TokenColorKind, alpha: Float) -> SIMD4<Float> {
        switch k {
        case .ink:    return ZeronDark.withAlpha(ZeronDark.textPrimary, alpha)
        case .muted:  return ZeronDark.withAlpha(ZeronDark.textSecondary, alpha)
        case .accent: return ZeronDark.withAlpha(ZeronDark.accent, alpha)
        case .ice:    return ZeronDark.withAlpha(ZeronDark.info, alpha)
        case .ok:     return ZeronDark.withAlpha(ZeronDark.success, alpha)
        case .warn:   return ZeronDark.withAlpha(ZeronDark.warning, alpha)
        }
    }

    private func minimalLayoutProse(
        _ tokens: [StyledToken],
        maxW: Float,
        revealedLimit: Int,
        startUnit: Int
    ) -> (lines: [[(tok: StyledToken, x: Float, y: Float, unitIdx: Int)]], height: Float) {
        var lines: [[(tok: StyledToken, x: Float, y: Float, unitIdx: Int)]] = [[]]
        var x: Float = 0
        var y: Float = 16
        let lineH: Float = 22.0
        let limit = min(tokens.count, max(0, revealedLimit - startUnit))

        for ti in 0..<limit {
            let tok = tokens[ti]
            if tok.isNewline {
                x = 0
                y += lineH
                lines.append([])
                continue
            }
            let tw = atlas.measureWidth(tok.text, style: tok.style)
            let padX: Float = tok.isPill ? 5.0 : 0.0
            let isSpace = tok.text.trimmingCharacters(in: .whitespaces).isEmpty
            if !isSpace && x > 0 && (x + tw + padX * 2) > maxW {
                x = 0
                y += lineH
                lines.append([])
            }
            if isSpace && x == 0 { continue }
            let drawX = x + padX
            lines[lines.count - 1].append((tok: tok, x: drawX, y: y, unitIdx: startUnit + ti))
            x += tw + padX * 2
        }
        return (lines, y + 6)
    }

    private func minimalWrapHighlightedCodeLines(
        _ lines: [MinimalCodeLine],
        maxCodeW: Float,
        revealedLimit: Int,
        startUnit: Int
    ) -> [(number: Int?, tokens: [(tok: MinimalCodeToken, unitIdx: Int)])] {
        var out: [(number: Int?, tokens: [(tok: MinimalCodeToken, unitIdx: Int)])] = []
        var cursor = startUnit
        for line in lines {
            if cursor >= revealedLimit { break }
            if line.tokens.isEmpty {
                out.append((number: line.number, tokens: []))
                cursor += 1
                continue
            }
            var curRow: [(tok: MinimalCodeToken, unitIdx: Int)] = []
            var curW: Float = 0
            var isFirstVisualRow = true
            for tok in line.tokens {
                if cursor >= revealedLimit { break }
                let tw = atlas.measureWidth(tok.text, style: .monoCode)
                if !curRow.isEmpty && curW + tw > maxCodeW {
                    out.append((number: isFirstVisualRow ? line.number : nil, tokens: curRow))
                    curRow = []
                    curW = 0
                    isFirstVisualRow = false
                }
                if tw > maxCodeW {
                    var chunk = ""
                    var chunkW: Float = 0
                    for ch in tok.text {
                        let chStr = String(ch)
                        let cw = atlas.measureWidth(chStr, style: .monoCode)
                        if !chunk.isEmpty && curW + chunkW + cw > maxCodeW {
                            curRow.append((tok: MinimalCodeToken(text: chunk, color: tok.color), unitIdx: cursor))
                            out.append((number: isFirstVisualRow ? line.number : nil, tokens: curRow))
                            curRow = []
                            curW = 0
                            isFirstVisualRow = false
                            chunk = chStr
                            chunkW = cw
                        } else {
                            chunk.append(ch)
                            chunkW += cw
                        }
                    }
                    if !chunk.isEmpty {
                        curRow.append((tok: MinimalCodeToken(text: chunk, color: tok.color), unitIdx: cursor))
                        curW += chunkW
                    }
                } else {
                    curRow.append((tok: tok, unitIdx: cursor))
                    curW += tw
                }
                cursor += 1
            }
            if !curRow.isEmpty || isFirstVisualRow {
                out.append((number: isFirstVisualRow ? line.number : nil, tokens: curRow))
            }
        }
        return out
    }

    private func measureTBenchBriefContentHeight(slug: String, blocks: [MinimalChatBlock], innerW: Float) -> Float {
        var bh: Float = 10.0
        for (bi, block) in blocks.enumerated() {
            switch block {
            case .prose(let toks):
                let res = minimalLayoutProse(toks, maxW: innerW, revealedLimit: toks.count, startUnit: 0)
                bh += res.height + 6.0
            case .code(let codeId, _, _, let lines):
                let isWrapDisabled = minimalChat.codeWrapDisabled.contains(codeId)
                let wrappedCode = minimalWrapHighlightedCodeLines(
                    lines,
                    maxCodeW: isWrapDisabled ? 10000 : max(innerW - 58.0, 100.0),
                    revealedLimit: Int.max / 4,
                    startUnit: 0
                )
                if !wrappedCode.isEmpty {
                    bh += (30.0 + Float(wrappedCode.count) * 18.0 + 14.0) + 10.0
                }
            case .table(let table, _):
                let laid = cachedMinimalTableLayout(msgId: "tbench_brief:\(slug)", blockIdx: bi, table: table, width: innerW)
                bh += laid.height + 12.0
            }
        }
        return bh + 6.0
    }

    private func renderTBenchBriefCard(
        slug: String,
        domain: String?,
        blocks: [MinimalChatBlock],
        rawLineCount: Int,
        contentH: Float,
        expanded: Bool,
        maxViewportH: Float,
        innerW: Float,
        colX: Float,
        colW: Float,
        curY: Float,
        nodeH: Float,
        fadeA: Float,
        streamClip: SIMD4<Float>,
        nextCopySlot: inout Int,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        let hdrH: Float = 32.0
        let isHov = (currentHoveredHit == .tbenchTaskBriefToggle)
        let viewportH: Float = (expanded && !blocks.isEmpty) ? min(contentH, maxViewportH) : 0.0
        let briefScrollKey = "tbench_brief:\(slug)"
        let briefMaxScroll = max(0.0, contentH - viewportH)

        pushSlab(colX, curY, colW, nodeH, streamClip, ZeronDark.withAlpha(ZeronDark.cardBg, fadeA), ZeronDark.withAlpha(isHov ? ZeronDark.borderStrong : ZeronDark.border, fadeA), 8, 0, isHov ? 0.12 : 0, 12, 1.0, 0, 0.88, 0)
        if expanded {
            pushSlab(colX + 1, curY + 1, colW - 2, hdrH - 1, streamClip, ZeronDark.withAlpha(ZeronDark.surfaceBase, fadeA), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
        }
        pushSlab(colX + 10, curY + 9, 14, 14, streamClip, .zero, ZeronDark.withAlpha(ZeronDark.accent, fadeA), 0, 0, 0, 15, ZeronIconId.document.rawValue, 0, 0, 0)

        let domSuffix = domain.map { " · \($0)" } ?? ""
        let hdrTitle = "Task prompt · \(slug)\(domSuffix)"
        let lineCountLbl = briefMaxScroll > 2.0 ? "\(rawLineCount) lines · scroll" : "\(rawLineCount) lines"
        let countW = atlas.measureWidth(lineCountLbl, style: .monoStat)
        let chevX = colX + colW - 20.0
        let countX = chevX - 8.0 - countW
        let hdrClip = SIMD4<Float>(max(streamClip.x, colX + 28), max(streamClip.y, curY), min(streamClip.z, countX - 8), min(streamClip.w, curY + hdrH))
        pushText(hdrTitle, colX + 30, curY + 20.0, .sansSmall, ZeronDark.withAlpha(isHov || expanded ? ZeronDark.textPrimary : ZeronDark.textSecondary, fadeA), hdrClip, 0)
        let countClip = SIMD4<Float>(max(streamClip.x, countX - 2), max(streamClip.y, curY), min(streamClip.z, chevX - 4), min(streamClip.w, curY + hdrH))
        pushText(lineCountLbl, countX, curY + 20.0, .monoStat, ZeronDark.withAlpha(ZeronDark.textTertiary, fadeA), countClip, 0)
        pushSlab(chevX, curY + 10, 12, 12, streamClip, .zero, ZeronDark.withAlpha(isHov ? ZeronDark.textPrimary : ZeronDark.textTertiary, fadeA), 0, 0, 0, 15, ZeronIconId.chevron.rawValue, expanded ? (Float.pi * 0.5) : 0, 0, 0)
        registerHit(.tbenchTaskBriefToggle, colX, curY, colW, hdrH, .button, "Toggle task prompt brief")

        guard expanded && !blocks.isEmpty && viewportH > 4.0 else { return }

        let divY = curY + hdrH
        pushSlab(colX + 1, divY, colW - 2, 1, streamClip, ZeronDark.withAlpha(ZeronDark.borderSubtle, fadeA), .zero, 0, 0, 0, 6, 0, 0, 0, 0)

        var inner = minimalChat.zeronInnerScrolls[briefScrollKey] ?? PureGpuMinimalChatState.ZeronInnerScrollState(
            scrollY: 0,
            maxScrollY: briefMaxScroll,
            isFollowingTail: false,
            rect: .zero
        )
        inner.maxScrollY = briefMaxScroll
        inner.scrollY = max(0, min(briefMaxScroll, inner.scrollY))

        let bodyTop = divY + 1.0
        let bodyBottom = curY + nodeH - 1.0
        let bodyClip = SIMD4<Float>(
            max(streamClip.x, colX + 8.0),
            max(streamClip.y, bodyTop),
            min(streamClip.z, colX + colW - 10.0),
            min(streamClip.w, bodyBottom)
        )
        if bodyClip.w > bodyClip.y + 4.0 {
            inner.rect = CGRect(
                x: CGFloat(colX),
                y: CGFloat(bodyClip.y),
                width: CGFloat(colW),
                height: CGFloat(bodyClip.w - bodyClip.y)
            )
        } else {
            inner.rect = .zero
        }
        minimalChat.zeronInnerScrolls[briefScrollKey] = inner

        let innerX = colX + 14.0
        var blockY = bodyTop + 10.0 - inner.scrollY

        for (bi, block) in blocks.enumerated() {
            switch block {
            case .prose(let toks):
                let res = minimalLayoutProse(toks, maxW: innerW, revealedLimit: toks.count, startUnit: 0)
                if blockY + res.height >= bodyClip.y - 4.0 && blockY <= bodyClip.w + 4.0 {
                    for line in res.lines {
                        for item in line {
                            let py = blockY + item.y
                            if py < bodyClip.y - 18.0 || py - 18.0 > bodyClip.w { continue }
                            if item.tok.isPill {
                                let pw = atlas.measureWidth(item.tok.text, style: item.tok.style) + 10.0
                                pushSlab(innerX + item.x - 5.0, py - 13.5, pw, 18.5, bodyClip, ZeronDark.withAlpha(ZeronDark.surfaceBase, fadeA), ZeronDark.withAlpha(ZeronDark.border, fadeA), 5, 0, 0, 12, 0, 0, 0.75, 0)
                            }
                            pushText(item.tok.text, innerX + item.x, py, item.tok.style, minimalProseColor(item.tok.colorKind, alpha: fadeA), bodyClip, 0)
                        }
                    }
                }
                blockY += res.height + 6.0

            case .code(let codeId, let filename, let rawCode, let lines):
                let gutterW: Float = 34.0
                let isWrapDisabled = minimalChat.codeWrapDisabled.contains(codeId)
                let wrappedCode = minimalWrapHighlightedCodeLines(
                    lines,
                    maxCodeW: isWrapDisabled ? 10000 : max(innerW - gutterW - 24.0, 100.0),
                    revealedLimit: Int.max / 4,
                    startUnit: 0
                )
                guard !wrappedCode.isEmpty else { continue }

                let headerStripH: Float = 30.0
                let lineH: Float = 18.0
                let codeH: Float = headerStripH + Float(wrappedCode.count) * lineH + 14.0
                let codeY = blockY + 2.0

                if codeY + codeH >= bodyClip.y - 4.0 && codeY <= bodyClip.w + 4.0 {
                    pushSlab(innerX, codeY, innerW, codeH, bodyClip, ZeronDark.withAlpha(ZeronDark.wellSunken, fadeA), ZeronDark.withAlpha(ZeronDark.border, fadeA), 7, 0, 0, 12, 1.0, 0, 0.85, 0)
                    pushSlab(innerX + 1, codeY + 1, innerW - 2, headerStripH - 1, bodyClip, ZeronDark.withAlpha(ZeronDark.surfaceBase, fadeA), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
                    pushSlab(innerX + 1, codeY + headerStripH, innerW - 2, 1, bodyClip, ZeronDark.withAlpha(ZeronDark.borderSubtle, fadeA), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
                    pushText(filename, innerX + 12, codeY + 19.5, .monoStat, ZeronDark.withAlpha(ZeronDark.accent, fadeA), bodyClip, 0)

                    let copySlot = nextCopySlot
                    nextCopySlot += 1
                    minimalChat.liveCopyPayloads[copySlot] = (codeId: codeId, rawCode: rawCode)

                    let copiedAt = minimalChat.copiedCodeAt[codeId]
                    let copiedRecent = (copiedAt != nil && (simClock - (copiedAt ?? 0)) < 1.8)
                    let copyW: Float = 24
                    let copyX = innerX + innerW - copyW - 6
                    let copyY = codeY + 3
                    let copyHov = currentHoveredHit == .minimalChatCopyCode(copySlot)
                    if copyHov || copiedRecent {
                        pushSlab(copyX, copyY, copyW, 24, bodyClip, ZeronDark.withAlpha(copiedRecent ? ZeronDark.successWash : ZeronDark.hoverWash, fadeA), .zero, 5, 0, 0, 12, 0, 0, 0, 0)
                    }
                    pushSlab(copyX + 5, copyY + 5, 14, 14, bodyClip, .zero, ZeronDark.withAlpha(copiedRecent ? ZeronDark.success : (copyHov ? ZeronDark.textPrimary : ZeronDark.textTertiary), fadeA), 0, 0, 0, 15, ZeronIconId.copyCheck.rawValue, copiedRecent ? 1.0 : 0.0, 0, 0)
                    if copyY >= bodyClip.y && copyY + 24 <= bodyClip.w {
                        registerHit(.minimalChatCopyCode(copySlot), copyX, copyY, copyW, 24, .button, "Copy \(filename)")
                    }

                    pushSlab(innerX + gutterW, codeY + headerStripH + 1, 1, codeH - headerStripH - 2, bodyClip, ZeronDark.withAlpha(ZeronDark.borderSubtle, fadeA), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
                    let codeClip = SIMD4<Float>(max(bodyClip.x, innerX + 4), max(bodyClip.y, codeY + headerStripH + 2), min(bodyClip.z, innerX + innerW - 6), min(bodyClip.w, codeY + codeH - 4))
                    for (li, row) in wrappedCode.enumerated() {
                        let ly = codeY + headerStripH + 18.0 + Float(li) * lineH
                        if ly < codeClip.y - 18.0 || ly - 18.0 > codeClip.w { continue }
                        if let lineNum = row.number {
                            let numStr = "\(lineNum)"
                            let numW = atlas.measureWidth(numStr, style: .monoStat)
                            pushText(numStr, innerX + gutterW - 8 - numW, ly, .monoStat, ZeronDark.withAlpha(ZeronDark.textDisabled, fadeA), codeClip, 0)
                        }
                        var cx = innerX + gutterW + 10
                        for entry in row.tokens {
                            pushText(entry.tok.text, cx, ly, .monoCode, minimalSyntaxColor(entry.tok.color, alpha: fadeA), codeClip, 0)
                            cx += atlas.measureWidth(entry.tok.text, style: .monoCode)
                        }
                    }
                }
                blockY = codeY + codeH + 8.0

            case .table(let table, _):
                let laid = cachedMinimalTableLayout(msgId: briefScrollKey, blockIdx: bi, table: table, width: innerW)
                let tableY = blockY + 4.0
                if tableY + laid.height >= bodyClip.y - 4.0 && tableY <= bodyClip.w + 4.0 {
                    emitGpuMarkdownTableSlabs(
                        laid.decorRects,
                        offsetX: innerX,
                        offsetY: tableY,
                        clip: bodyClip,
                        cAccent: ZeronDark.accent,
                        psionicHud: true,
                        alphaForToken: { _ in fadeA },
                        pushSlab: pushSlab
                    )
                    for pr in laid.pillRects {
                        pushSlab(innerX + pr.rect.x, tableY + pr.rect.y, pr.rect.z, pr.rect.w, bodyClip, ZeronDark.withAlpha(ZeronDark.surfaceBase, fadeA), ZeronDark.withAlpha(ZeronDark.border, fadeA), PureGpuTableTheme.codePillRadius, 0, 0, 12, 0, 0, 0.75 * fadeA, 0)
                    }
                    for g in laid.placed {
                        pushText(String(g.scalar), innerX + g.x, tableY + g.y, g.style, minimalProseColor(g.colorKind, alpha: fadeA), bodyClip, 0)
                    }
                }
                blockY = tableY + laid.height + 8.0
            }
        }

        let chromeClip = SIMD4<Float>(max(streamClip.x, colX + 1), max(streamClip.y, bodyTop), min(streamClip.z, colX + colW - 1), min(streamClip.w, bodyBottom))
        if inner.scrollY > 2.0 {
            pushSlab(colX + 2, bodyTop, colW - 4, 22, chromeClip, ZeronDark.withAlpha(ZeronDark.cardBg, 0.98 * fadeA), .zero, 0, 0, 0, 12, 0, 0, 0, 1.0)
        }
        if briefMaxScroll - inner.scrollY > 2.0 {
            pushSlab(colX + 2, bodyBottom - 26, colW - 4, 26, chromeClip, ZeronDark.withAlpha(ZeronDark.cardBg, 0.98 * fadeA), .zero, 0, 0, 0, 12, 0, 0, 0, 2.0)
        }
        if briefMaxScroll > 2.0 && viewportH > 32.0 {
            let trackH = viewportH - 12.0
            let thumbH = max(24.0, trackH * (viewportH / max(contentH, viewportH + 1.0)))
            let thumbFrac = inner.scrollY / max(briefMaxScroll, 1.0)
            let thumbY = bodyTop + 6.0 + thumbFrac * (trackH - thumbH)
            pushSlab(colX + colW - 6.0, thumbY, 3.0, thumbH, chromeClip, ZeronDark.withAlpha(ZeronDark.accent, 0.58 * fadeA), .zero, 1.5, 0, 0, 6, 0, 0, 0, 0)
        }
    }
}
