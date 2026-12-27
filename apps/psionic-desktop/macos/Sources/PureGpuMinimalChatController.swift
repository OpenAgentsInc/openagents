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

    // Zeron ZGX composer & popover state
    var zeronAddMenuOpen: Bool = false
    var zeronModelMenuOpen: Bool = false
    var zeronContextHoverOpen: Bool = false
    var zeronComposerH: Float = 49.0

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
        self.revealAnim = 0.0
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
        self.tableLayoutCache.removeAll(keepingCapacity: true)
        self.zeronAddMenuOpen = false
        self.zeronModelMenuOpen = false
        self.zeronContextHoverOpen = false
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
            // Live Local Zeratul mode: stream real stack-aware greeting at top & ensure live daemon session is ready
            appendLiveZeratulGreeting(streamed: true)
            if !liveZeratulEnabled {
                enableLiveZeratul()
            }
            ensureTBenchCatalogPopulated()
            refreshTBenchWorkbenchCatalogAsync(refresh: false)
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
        composerText = ""
        composerSuggestion = ""
        minimalChat.messages.removeAll(keepingCapacity: true)
        minimalChat.parsedLiveCache.removeAll(keepingCapacity: true)
        minimalChat.tableLayoutCache.removeAll(keepingCapacity: true)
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
            if lower == "/tbench" || lower == "/bench" || lower == "tbench" {
                openTBenchWorkbenchPicker(query: "")
                return
            }
            tbenchWorkbench.close()
            minimalChat.zeronAddMenuOpen = false
            minimalChat.zeronModelMenuOpen = false
            minimalChat.zeronContextHoverOpen = false
            if tryHandleFenixSandboxCommand(trimmed) {
                return
            }
            let isTBenchCmd = lower.hasPrefix("/tbench ") || lower.hasPrefix("/bench ") || lower.hasPrefix("tbench ")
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
            if line.hasPrefix("### ") {
                line = String(line.dropFirst(4))
                forceBoldLine = true
            } else if line.hasPrefix("## ") {
                line = String(line.dropFirst(3))
                forceBoldLine = true
            } else if line.hasPrefix("# ") {
                line = String(line.dropFirst(2))
                forceBoldLine = true
            } else if line.hasPrefix("- ") {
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

    private func appendLiveZeratulGreeting(streamed: Bool) {
        let greeting: String
        if stackStatus.qwen4WarmOn8093 && !stackStatus.qwen4Contested {
            greeting = "I'm **Zeratul** — local Metal stack online. What are we building?"
        } else if stackStatus.daemonConnected {
            greeting = "I'm **Zeratul** — Cloud PQ4A with local Zealot & Dragoon online. What are we building?"
        } else {
            greeting = "I'm **Zeratul** — local stack ready. What are we building?"
        }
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
        if composerSuggestion.isEmpty && composerText.isEmpty {
            let shortRepo = fenixSandbox.summary.repo.split(separator: "/").last.map(String.init) ?? "openagents"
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

        // Smooth reveal fade & upward slide of chat canvas + composer text box
        if reducedMotion {
            minimalChat.revealAnim = 1.0
        } else {
            let elapsed = Float(max(0, simClock - minimalChat.revealStartAt))
            let t = min(1.0, elapsed / 0.56)
            let eased = 1.0 - pow(1.0 - t, 3.0)
            minimalChat.revealAnim = eased
        }

        if minimalChat.sendFlashAnim > 0 {
            minimalChat.sendFlashAnim = max(0, minimalChat.sendFlashAnim - dt * 4.5)
        }

        // Advance any active greeting / demo streaming message
        var anyMessageStreaming = false
        for i in minimalChat.messages.indices where minimalChat.messages[i].isStreaming {
            anyMessageStreaming = true
            while simClock >= minimalChat.nextStreamUnitAt && minimalChat.messages[i].revealedUnits < minimalChat.messages[i].totalUnits {
                minimalChat.messages[i].revealedUnits += 1
                minimalChat.messages[i].unitTimes.append(simClock)
                let step: Double = (minimalChat.messages[i].totalUnits > 60) ? 0.014 : 0.032
                minimalChat.nextStreamUnitAt += step
            }
            if minimalChat.messages[i].revealedUnits >= minimalChat.messages[i].totalUnits {
                minimalChat.messages[i].isStreaming = false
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
        var nextCopySlot = 0

        // ---- Quiet Zeron Dark macOS Window Drag Bar (#0e0e10 + hairline + centered grab pill) ----
        let topH: Float = Self.windowDragBarHeightPt
        pushSlab(0, 0, vw, topH, fullClip, ZeronDark.withAlpha(ZeronDark.window, 0.94), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
        pushSlab(0, topH - 1, vw, 1, fullClip, ZeronDark.withAlpha(ZeronDark.borderSubtle, isHoveringDragBar ? 1.8 : 1.0), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
        let grabW: Float = 42
        let grabH: Float = 3.5
        let grabAlpha: Float = isHoveringDragBar ? 0.36 : 0.16
        pushSlab(floor((vw - grabW) * 0.5), floor((topH - grabH) * 0.5), grabW, grabH, fullClip, SIMD4<Float>(0.93, 0.93, 0.94, grabAlpha), .zero, 1.75, 0, 0, 6, 0, 0, 0, 0)

        if minimalChat.mode == .live {
            let newLbl = "+ New"
            let newW = atlas.measureWidth(newLbl, style: .sansSmall) + 18
            let newX = vw - 14 - newW
            let newHov: Float = currentHoveredHit == .newSessionButton ? 0.45 : 0.0
            pushSlab(newX, 7, newW, 24, fullClip, ZeronDark.withAlpha(newHov > 0.1 ? ZeronDark.hoverWash : ZeronDark.surfaceBase, fadeA), ZeronDark.withAlpha(ZeronDark.border, fadeA), 7, 0, newHov, 12, 0, 0, 0.8, 0)
            pushText(newLbl, newX + 9, 22.5, .sansSmall, ZeronDark.withAlpha(newHov > 0.1 ? ZeronDark.textPrimary : ZeronDark.textSecondary, fadeA), fullClip, 0)
            registerHit(.newSessionButton, newX, 7, newW, 24, .button, "New Zeratul session")

            let safeRightOfGrab: Float = floor((vw + grabW) * 0.5) + 18
            var rightCursorX = newX - 8
            if fenixSandbox.hasDirtyOverlay {
                let rstLbl = "Reset"
                let rstW = atlas.measureWidth(rstLbl, style: .sansSmall) + 16
                let rstX = rightCursorX - rstW
                if rstX >= safeRightOfGrab {
                    let rstHov: Float = currentHoveredHit == .fenixResetButton ? 0.35 : 0.0
                    pushSlab(rstX, 7, rstW, 24, fullClip, ZeronDark.withAlpha(ZeronDark.dangerWash, fadeA), ZeronDark.withAlpha(ZeronDark.danger, 0.45 * fadeA), 7, 0, rstHov, 12, 0, 0, 0.75, 0)
                    pushText(rstLbl, rstX + 8, 22.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.danger, fadeA), fullClip, 0)
                    registerHit(.fenixResetButton, rstX, 7, rstW, 24, .button, "Reset Fenix CoW overlay")
                    rightCursorX = rstX - 6
                }

                let difLbl = "Diff"
                let difW = atlas.measureWidth(difLbl, style: .sansSmall) + 16
                let difX = rightCursorX - difW
                if difX >= safeRightOfGrab {
                    let difHov: Float = currentHoveredHit == .fenixDiffButton ? 0.35 : 0.0
                    pushSlab(difX, 7, difW, 24, fullClip, ZeronDark.withAlpha(ZeronDark.successWash, fadeA), ZeronDark.withAlpha(ZeronDark.success, 0.45 * fadeA), 7, 0, difHov, 12, 0, 0, 0.75, 0)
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
                pushSlab(badgeX, 7, badgeW, 24, fullClip, ZeronDark.withAlpha(badgeHov > 0.1 ? ZeronDark.hoverWash : ZeronDark.surfaceBase, fadeA), ZeronDark.withAlpha(fenixSandbox.hasDirtyOverlay ? ZeronDark.warning : ZeronDark.border, fadeA), 7, 0, badgeHov, 12, 0, 0, 0.75, 0)
                let badgeClip = SIMD4<Float>(badgeX + 4, 7, badgeX + badgeW - 4, 31)
                pushText(badgeLbl, badgeX + 10, 22.5, .monoStat, ZeronDark.withAlpha(bInk, fadeA), badgeClip, 0)
                registerHit(.fenixRepoBadge, badgeX, 7, badgeW, 24, .button, "Fenix OARP1 repo sandbox status")
            }
        } else {
            let repLbl = "Replay"
            let repW = atlas.measureWidth(repLbl, style: .sansSmall) + 18
            let repX = vw - 14 - repW
            let repHov: Float = currentHoveredHit == .minimalChatReplay ? 0.45 : 0.0
            pushSlab(repX, 7, repW, 24, fullClip, ZeronDark.withAlpha(repHov > 0.1 ? ZeronDark.hoverWash : ZeronDark.surfaceBase, fadeA), ZeronDark.withAlpha(ZeronDark.border, fadeA), 7, 0, repHov, 12, 0, 0, 0.8, 0)
            pushText(repLbl, repX + 9, 22.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), fullClip, 0)
            registerHit(.minimalChatReplay, repX, 7, repW, 24, .button, "Replay onboarding and chat demo")
        }

        // ---- Centered Single Column Geometry (Zeron 740pt prose measure + floating pill composer) ----
        let colW: Float = min(740, max(vw - 80, 360))
        let colX: Float = floor((vw - colW) * 0.5)
        let activeTelemetry = tbenchWorkbench.sessionTelemetry
        let hasActiveTelemetryBar = (minimalChat.mode == .live && activeTelemetry?.activeTaskSlug != nil && activeTelemetry?.containerState != "idle")
        let telemetryBarH: Float = hasActiveTelemetryBar ? 38 : 0
        let composerAreaH: Float = max(96, minimalChat.zeronComposerH + 48)
        let streamTop: Float = topH + 10 + telemetryBarH
        let streamBottom: Float = vh - composerAreaH
        let streamH: Float = max(streamBottom - streamTop, 120)
        let activePopoverTopY = computeZeronActivePopoverTopY(vh: vh, colW: colW)
        let effectiveStreamClipBottom = activePopoverTopY.map { min(streamBottom, max(streamTop, $0 - 6)) } ?? streamBottom
        let streamClip = SIMD4<Float>(colX - 14, streamTop, colX + colW + 14, effectiveStreamClipBottom)

        // Inline Active Terminal-Bench Telemetry Strip (Criteria X/Y, S1/S2, GA $, Compact, Dupes, Cache %, Verify/Stop)
        if hasActiveTelemetryBar, let tel = activeTelemetry, let slug = tel.activeTaskSlug {
            let barY = topH + 6
            let barH: Float = 32
            let statusCol: SIMD4<Float> = (tel.passed == true) ? ZeronDark.success : (tel.passed == false ? ZeronDark.danger : ZeronDark.accent)
            pushSlab(colX, barY, colW, barH, fullClip, ZeronDark.withAlpha(ZeronDark.cardBg, fadeA), ZeronDark.withAlpha(statusCol, 0.36 * fadeA), 9, 0, 0, 12, 0, 0, 0.85, 0)
            pushSlab(colX + 10, barY + 9, 14, 14, fullClip, .zero, ZeronDark.withAlpha(statusCol, fadeA), 0, 0, 0, 15, ZeronIconId.terminal.rawValue, 0, 0, 0)

            let stopW: Float = 44
            let verW: Float = 50
            let stopX = colX + colW - 8 - stopW
            let verX = stopX - 6 - verW
            pushSlab(verX, barY + 5, verW, 22, fullClip, ZeronDark.withAlpha(ZeronDark.surfaceBase, fadeA), ZeronDark.withAlpha(ZeronDark.border, fadeA), 6, 0, currentHoveredHit == .tbenchQuickVerify ? 0.35 : 0, 12, 0, 0, 0.75, 0)
            pushText("Verify", verX + (verW - atlas.measureWidth("Verify", style: .sansSmall)) * 0.5, barY + 19.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), fullClip, 0)
            registerHit(.tbenchQuickVerify, verX, barY + 5, verW, 22, .button, "Verify Terminal-Bench container")

            pushSlab(stopX, barY + 5, stopW, 22, fullClip, ZeronDark.withAlpha(ZeronDark.dangerWash, fadeA), ZeronDark.withAlpha(ZeronDark.danger, 0.45 * fadeA), 6, 0, currentHoveredHit == .tbenchQuickStop ? 0.35 : 0, 12, 0, 0, 0.75, 0)
            pushText("Stop", stopX + (stopW - atlas.measureWidth("Stop", style: .sansSmall)) * 0.5, barY + 19.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.danger, fadeA), fullClip, 0)
            registerHit(.tbenchQuickStop, stopX, barY + 5, stopW, 22, .button, "Stop Terminal-Bench container")

            var statParts: [String] = [slug]
            if tel.criteriaTotal > 0 {
                statParts.append("\(tel.passed == true ? "PASS" : "FAIL") \(tel.criteriaPassed)/\(tel.criteriaTotal)")
            } else {
                statParts.append(tel.containerState)
            }
            statParts.append("S1:\(tel.s1Rounds) S2:\(tel.s2Escalations)")
            statParts.append(String(format: "$%.3f", tel.gaListCostUsd))
            if tel.dragoonCompactAccepted + tel.dragoonCompactFallback > 0 {
                statParts.append("Cmp \(tel.dragoonCompactAccepted)/\(tel.dragoonCompactAccepted + tel.dragoonCompactFallback)")
            }
            if tel.duplicateProbesBlocked > 0 {
                statParts.append("Dedup:\(tel.duplicateProbesBlocked)")
            }
            if let cache = tel.prefixCacheHitPct {
                statParts.append(String(format: "Cache %.0f%%", cache))
            }
            let statLine = statParts.joined(separator: " · ")
            let statClip = SIMD4<Float>(colX + 28, barY, verX - 8, barY + barH)
            pushText(statLine, colX + 28, barY + 20, .monoStat, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), statClip, 0)
        }

        func syntaxColor(_ c: MinimalCodeColor, alpha: Float) -> SIMD4<Float> {
            ZeronDark.syntax(c, alpha: alpha)
        }

        func proseColor(_ k: TokenColorKind, alpha: Float) -> SIMD4<Float> {
            switch k {
            case .ink:    return ZeronDark.withAlpha(ZeronDark.textPrimary, alpha)
            case .muted:  return ZeronDark.withAlpha(ZeronDark.textSecondary, alpha)
            case .accent: return ZeronDark.withAlpha(ZeronDark.accent, alpha)
            case .ice:    return ZeronDark.withAlpha(ZeronDark.info, alpha)
            case .ok:     return ZeronDark.withAlpha(ZeronDark.success, alpha)
            case .warn:   return ZeronDark.withAlpha(ZeronDark.warning, alpha)
            }
        }

        func layoutProse(_ tokens: [StyledToken], maxW: Float, revealedLimit: Int, startUnit: Int) -> (lines: [[(tok: StyledToken, x: Float, y: Float, unitIdx: Int)]], height: Float) {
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

        func wrapHighlightedCodeLines(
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
                        // Break extra-long unspaced paths/tokens cleanly across visual lines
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
            case collapsibleActivity(
                itemIndex: Int,
                kind: ZeratulNodeKind,
                title: String,
                bodyLines: [String],
                isWorking: Bool,
                isOk: Bool,
                expanded: Bool,
                expandAnim: Float
            )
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
            for (zIdx, item) in zeratulItems.enumerated() {
                switch item.kind {
                case .user:
                    nodes.append(.userBubble(tokens: makeProseTokens(item.text)))
                case .assistant:
                    let blocks = parseLiveMarkdownIntoMinimalBlocks(itemId: item.id, text: item.text)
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
                case .thinking:
                    let lbl = item.isStreaming ? "Reasoning…" : "Reasoned"
                    let lines = item.expandAnim > 0.005 ? wrapDrawerLines(detailText(for: item), maxW: colW - 28, style: .sansSmall) : []
                    nodes.append(.collapsibleActivity(
                        itemIndex: zIdx,
                        kind: .thinking,
                        title: lbl,
                        bodyLines: lines,
                        isWorking: item.isStreaming,
                        isOk: !item.isStreaming,
                        expanded: item.expanded,
                        expandAnim: item.expandAnim
                    ))
                case .tool:
                    let summary = item.toolSummary.isEmpty ? item.toolName : "\(item.toolName) · \(item.toolSummary)"
                    let clipped = summary.count > 68 ? String(summary.prefix(67)) + "…" : summary
                    let lines = item.expandAnim > 0.005 ? wrapDrawerLines(detailText(for: item), maxW: colW - 28, style: .monoStat) : []
                    nodes.append(.collapsibleActivity(
                        itemIndex: zIdx,
                        kind: .tool,
                        title: clipped,
                        bodyLines: lines,
                        isWorking: item.isStreaming,
                        isOk: item.toolStatus == "ok",
                        expanded: item.expanded,
                        expandAnim: item.expandAnim
                    ))
                case .diff:
                    let fname = (item.diffFilePath as NSString).lastPathComponent
                    let lbl = "Edited \(fname)  +\(item.diffAdded) -\(item.diffRemoved)"
                    let lines = item.expandAnim > 0.005 ? wrapDrawerLines(detailText(for: item), maxW: colW - 28, style: .monoStat) : []
                    nodes.append(.collapsibleActivity(
                        itemIndex: zIdx,
                        kind: .diff,
                        title: lbl,
                        bodyLines: lines,
                        isWorking: false,
                        isOk: true,
                        expanded: item.expanded,
                        expandAnim: item.expandAnim
                    ))
                case .error:
                    nodes.append(.errorLine(text: item.text))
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
            case .assistantTurn(let msgId, _, let blocks, let revealedUnits, _, _, _, _, let infoExpandAnim, _, _):
                var h: Float = 26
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
                if infoExpandAnim > 0.005 {
                    h += 38.0 * infoExpandAnim
                }
                measuredHeights.append(h)
                totalContentH += h + msgGap
            case .collapsibleActivity(_, _, _, let bodyLines, _, _, _, let expandAnim):
                let hdrH: Float = 30
                let fullBodyH: Float = bodyLines.isEmpty ? 0 : (Float(bodyLines.count) * 17.5 + 22.0)
                let h = hdrH + fullBodyH * expandAnim
                measuredHeights.append(h)
                totalContentH += h + 10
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

        let showFenixStarterChips = (minimalChat.mode == .live && zeratulItems.isEmpty && fenixSandbox.summary.fileCount > 0)
        if showFenixStarterChips {
            totalContentH += 94
        }

        let showLiveWorkingPulse =
            (minimalChat.mode == .demo && minimalChat.demoStage == .waitingBeforeCodeReply) ||
            (minimalChat.mode == .live && zeratulTurnStatus == "running" && zeratulItems.last?.isStreaming != true)
        if showLiveWorkingPulse {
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

        // Render every node in the centered column
        var curY: Float = streamTop + 8 - minimalChat.scrollY + (1.0 - reveal) * 14.0
        for (ni, node) in nodes.enumerated() {
            let nodeH = measuredHeights[ni]
            let stepGap: Float
            switch node {
            case .collapsibleActivity: stepGap = 10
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
                pushSlab(bubbleX, curY, bubbleW, nodeH, streamClip, ZeronDark.withAlpha(ZeronDark.bubbleBg, fadeA), ZeronDark.withAlpha(ZeronDark.border, fadeA), 16, 0, 0, 12, 0, 0, 0.85, 0)
                for line in res.lines {
                    for item in line {
                        pushText(item.tok.text, bubbleX + 14 + item.x, curY + 10 + item.y, item.tok.style, proseColor(item.tok.colorKind, alpha: fadeA), streamClip, 0)
                    }
                }

            case .assistantTurn(let msgId, let itemIndex, let blocks, let revealedUnits, let unitTimes, let streamStart, let isStreaming, let infoExpanded, let infoExpandAnim, let metricsSummary, let copiedAt):
                if isStreaming {
                    pushSlab(colX, curY + 2, 16, 16, streamClip, .zero, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), 0, 0, 0, 13, 0, 0, 0, 0)
                } else {
                    pushSlab(colX + 1, curY + 3, 14, 14, streamClip, .zero, ZeronDark.withAlpha(ZeronDark.accent, fadeA), 0, 0, 0, 15, ZeronIconId.sparkle.rawValue, 0, 0, 0)
                }
                pushText("Zeratul", colX + 22, curY + 14.5, .sansBold, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), streamClip, 0)

                // Clean Zeron icon buttons for Info & Copy on completed assistant turns
                if let zIdx = itemIndex, !isStreaming {
                    let copiedRecent = (copiedAt != nil && (simClock - (copiedAt ?? 0)) < 1.8)
                    let copyW: Float = 24
                    let copyX = colX + colW - copyW
                    let copyY = curY
                    let copyHov = currentHoveredHit == .zeratulCopy(zIdx)
                    if copyHov || copiedRecent {
                        pushSlab(copyX, copyY, copyW, 22, streamClip, ZeronDark.withAlpha(copiedRecent ? ZeronDark.successWash : ZeronDark.hoverWash, fadeA), .zero, 6, 0, 0, 12, 0, 0, 0, 0)
                    }
                    pushSlab(copyX + 5, copyY + 4, 14, 14, streamClip, .zero, ZeronDark.withAlpha(copiedRecent ? ZeronDark.success : (copyHov ? ZeronDark.textPrimary : ZeronDark.textTertiary), fadeA), 0, 0, 0, 15, ZeronIconId.copyCheck.rawValue, copiedRecent ? 1.0 : 0.0, 0, 0)
                    registerHit(.zeratulCopy(zIdx), copyX, copyY, copyW, 22, .button, "Copy response")

                    let infoW: Float = 24
                    let infoX = copyX - infoW - 4
                    let infoHov = currentHoveredHit == .zeratulInfo(zIdx)
                    if infoHov || infoExpanded {
                        pushSlab(infoX, copyY, infoW, 22, streamClip, ZeronDark.withAlpha(infoExpanded ? ZeronDark.selectedWash : ZeronDark.hoverWash, fadeA), .zero, 6, 0, 0, 12, 0, 0, 0, 0)
                    }
                    pushSlab(infoX + 5, copyY + 4, 14, 14, streamClip, .zero, ZeronDark.withAlpha(infoExpanded ? ZeronDark.textPrimary : (infoHov ? ZeronDark.textPrimary : ZeronDark.textTertiary), fadeA), 0, 0, 0, 15, ZeronIconId.infoCircle.rawValue, 0, 0, 0)
                    registerHit(.zeratulInfo(zIdx), infoX, copyY, infoW, 22, .button, "Toggle message telemetry info")
                }

                var blockY = curY + 26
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
                                pushText(item.tok.text, colX + item.x, blockY + item.y, item.tok.style, proseColor(item.tok.colorKind, alpha: alpha), streamClip, lift)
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

                        // Zeron CodeBlock flat-glass container (#141417, r=10, 1px hairline)
                        pushSlab(colX, codeY, colW, codeH, streamClip, ZeronDark.withAlpha(ZeronDark.cardBg, fadeA), ZeronDark.withAlpha(ZeronDark.border, fadeA), 10, 0, 0, 12, 0, 0, 0.9, 0)
                        pushSlab(colX + 1, codeY + headerStripH, colW - 2, 1, streamClip, ZeronDark.withAlpha(ZeronDark.borderSubtle, fadeA), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
                        pushText(filename, colX + 14, codeY + 21.5, .monoStat, ZeronDark.withAlpha(ZeronDark.textTertiary, fadeA), streamClip, 0)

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
                                pushText(numStr, colX + gutterW - 10 - numW, ly, .monoStat, ZeronDark.withAlpha(ZeronDark.textDisabled, fadeA), codeClip, 0)
                            }
                            var cx = colX + gutterW + 12
                            for entry in row.tokens {
                                let hasStamp = entry.unitIdx < unitTimes.count
                                let arrival = hasStamp ? unitTimes[entry.unitIdx] : streamStart
                                let ageMs = Float(max(0, (simClock - arrival) * 1000.0))
                                let tokA = ((reducedMotion || !hasStamp) ? 1.0 : cui3d_bridge_stream_token_alpha(ageMs)) * fadeA
                                pushText(entry.tok.text, cx, ly, .monoCode, syntaxColor(entry.tok.color, alpha: tokA), codeClip, 0)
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
                            cAccent: ZeronDark.border,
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
                            pushText(String(g.scalar), colX + g.x, tableY + g.y, g.style, proseColor(g.colorKind, alpha: a), streamClip, 0)
                        }
                        blockY = tableY + laid.height + 10
                        unitCursor += tokenCount
                    }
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
                        pushText(metricsSummary, colX + 12, infoY + 19.0, .monoStat, ZeronDark.withAlpha(ZeronDark.textSecondary, ia), infoClip, 0)
                    }
                }

            case .collapsibleActivity(let itemIndex, let kind, let title, let bodyLines, let isWorking, let isOk, let expanded, let expandAnim):
                // Zeron ZGX Activity Tree (`activity.luau` + `tree_line.luau` Kind 14 + `tool_detail.luau` Kind 12)
                let nextIsActivity: Bool = (ni + 1 < nodes.count) && {
                    if case .collapsibleActivity = nodes[ni + 1] { return true }
                    return false
                }()
                let prevIsActivity: Bool = (ni > 0) && {
                    if case .collapsibleActivity = nodes[ni - 1] { return true }
                    return false
                }()
                let inTree = prevIsActivity || nextIsActivity
                let treeIndent: Float = inTree ? 22.0 : 0.0
                let rowX = colX + treeIndent
                let rowMaxW = colW - treeIndent
                let hdrH: Float = 30
                let isHov = (currentHoveredHit == .zeratulToggle(itemIndex))

                if inTree {
                    let branchMode: Float = nextIsActivity ? 1.0 : 0.0
                    pushSlab(colX, curY, 22, nodeH + (nextIsActivity ? stepGap : 0), streamClip, .zero, ZeronDark.withAlpha(ZeronDark.treeLine, fadeA), 0, 0, 0, 14, branchMode, 15.0, 0, 0)
                }

                let collapsedW = min(rowMaxW, atlas.measureWidth(title, style: .sansSmall) + 56)
                let cardW = collapsedW + (rowMaxW - collapsedW) * expandAnim

                if expandAnim > 0.01 {
                    pushSlab(rowX, curY, cardW, nodeH, streamClip, ZeronDark.withAlpha(ZeronDark.cardBg, fadeA), ZeronDark.withAlpha(ZeronDark.border, fadeA), 10, 0, isHov ? 0.12 : 0, 12, 0, 0, 0.9, 0)
                } else if isHov {
                    pushSlab(rowX, curY, cardW, hdrH, streamClip, ZeronDark.withAlpha(ZeronDark.hoverWash, fadeA), .zero, 7, 0, 0, 12, 0, 0, 0, 0)
                }

                if isWorking {
                    pushSlab(rowX + 8, curY + 7, 16, 16, streamClip, .zero, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), 0, 0, 0, 13, 0, 0, 0, 0)
                } else {
                    let icon: ZeronIconId
                    let iconCol: SIMD4<Float>
                    switch kind {
                    case .thinking: icon = .sparkle; iconCol = ZeronDark.accent
                    case .diff:     icon = .pen; iconCol = ZeronDark.success
                    default:
                        let lowerTitle = title.lowercased()
                        if lowerTitle.hasPrefix("read") { icon = .document }
                        else if lowerTitle.hasPrefix("grep") || lowerTitle.hasPrefix("glob") || lowerTitle.hasPrefix("search") { icon = .search }
                        else if lowerTitle.hasPrefix("edit") || lowerTitle.hasPrefix("write") { icon = .pen }
                        else { icon = .terminal }
                        iconCol = isOk ? ZeronDark.textSecondary : ZeronDark.danger
                    }
                    pushSlab(rowX + 9, curY + 8, 14, 14, streamClip, .zero, ZeronDark.withAlpha(iconCol, fadeA), 0, 0, 0, 15, icon.rawValue, 0, 0, 0)
                }

                let titleClip = SIMD4<Float>(rowX + 28, curY, rowX + cardW - 26, curY + hdrH)
                pushText(title, rowX + 28, curY + 19.0, .sansSmall, ZeronDark.withAlpha(isHov || expanded ? ZeronDark.textPrimary : ZeronDark.textSecondary, fadeA), titleClip, 0)
                let chevAngle: Float = expandAnim * (Float.pi * 0.5)
                pushSlab(rowX + cardW - 20, curY + 9, 12, 12, streamClip, .zero, ZeronDark.withAlpha(ZeronDark.textTertiary, fadeA), 0, 0, 0, 15, ZeronIconId.chevron.rawValue, chevAngle, 0, 0)
                registerHit(.zeratulToggle(itemIndex), rowX, curY, cardW, hdrH, .button, "Toggle \(title)")

                if expandAnim > 0.005 && !bodyLines.isEmpty {
                    let bodyTop = curY + hdrH
                    let bodyH = max(0, nodeH - hdrH)
                    let bodyClip = SIMD4<Float>(
                        max(streamClip.x, rowX + 6),
                        max(streamClip.y, bodyTop + 2),
                        min(streamClip.z, rowX + cardW - 6),
                        min(streamClip.w, curY + nodeH - 4)
                    )
                    if bodyClip.w > bodyClip.y && bodyH > 6 {
                        let ba = expandAnim * fadeA
                        pushSlab(rowX + 6, bodyTop + 2, cardW - 12, max(1, bodyH - 8), streamClip, ZeronDark.withAlpha(ZeronDark.wellSunken, ba), ZeronDark.withAlpha(ZeronDark.borderSubtle, ba), 7, 0, 0, 12, 0, 0, 0.85, 0)
                        let lineStyle: Cui3dGlyphAtlas.Style = (kind == .thinking) ? .sansSmall : .monoStat
                        for (li, line) in bodyLines.enumerated() {
                            let ly = bodyTop + 19.0 + Float(li) * 17.5
                            if ly - 14 > bodyClip.w { break }
                            let lCol: SIMD4<Float>
                            if kind == .diff && line.hasPrefix("+") {
                                pushSlab(rowX + 8, ly - 12.5, cardW - 16, 16.5, bodyClip, ZeronDark.withAlpha(ZeronDark.successWash, ba), .zero, 3, 0, 0, 6, 0, 0, 0, 0)
                                lCol = ZeronDark.withAlpha(ZeronDark.success, 0.94 * ba)
                            } else if kind == .diff && line.hasPrefix("-") {
                                pushSlab(rowX + 8, ly - 12.5, cardW - 16, 16.5, bodyClip, ZeronDark.withAlpha(ZeronDark.dangerWash, ba), .zero, 3, 0, 0, 6, 0, 0, 0, 0)
                                lCol = ZeronDark.withAlpha(ZeronDark.danger, 0.94 * ba)
                            } else {
                                lCol = ZeronDark.withAlpha(ZeronDark.textSecondary, 0.92 * ba)
                            }
                            pushText(line, rowX + 14, ly, lineStyle, lCol, bodyClip, 0)
                        }
                    }
                }

            case .errorLine(let txt):
                pushSlab(colX, curY, colW, nodeH, streamClip, ZeronDark.withAlpha(ZeronDark.dangerWash, fadeA), ZeronDark.withAlpha(ZeronDark.danger, 0.45 * fadeA), 10, 0, 0, 12, 0, 0, 0.85, 0)
                let toks = makeProseTokens(txt)
                let res = layoutProse(toks, maxW: colW - 28, revealedLimit: toks.count, startUnit: 0)
                for line in res.lines {
                    for item in line {
                        pushText(item.tok.text, colX + 14 + item.x, curY + 8 + item.y, item.tok.style, ZeronDark.withAlpha(ZeronDark.danger, fadeA), streamClip, 0)
                    }
                }

            case .lockPrompt(let lp):
                pushSlab(colX, curY, colW, nodeH, streamClip, ZeronDark.withAlpha(ZeronDark.cardBg, fadeA), ZeronDark.withAlpha(ZeronDark.warning, 0.55 * fadeA), 12, 0, 0, 12, 0, 0, 0.85, 0)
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
                    pushText(title, colX + 38, curY + 24, .sansBold, ZeronDark.withAlpha(ZeronDark.warning, fadeA), cardTextClip, 0)
                } else {
                    pushText(title, colX + 16, curY + 24, .sansBold, ZeronDark.withAlpha(ZeronDark.warning, fadeA), cardTextClip, 0)
                }
                let subtitle = lp.inProgress && !lp.progressLabel.isEmpty ? lp.progressLabel : lp.reason
                pushText(subtitle, colX + 16, curY + 44, .sansSmall, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), cardTextClip, 0)
                let bw = floor((colW - 48) / 3.0)
                let by = curY + 62
                pushSlab(colX + 16, by, bw, 30, streamClip, ZeronDark.withAlpha(ZeronDark.primaryBg, fadeA), .zero, 8, 0, currentHoveredHit == .lockUseCloud ? 0.3 : 0, 12, 0, 0, 0, 0)
                pushText("Use Cloud PQ4A", colX + 16 + (bw - atlas.measureWidth("Use Cloud PQ4A", style: .sansSmall)) * 0.5, by + 19.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.primaryInk, fadeA), streamClip, 0)
                registerHit(.lockUseCloud, colX + 16, by, bw, 30, .button, "Use Cloud PQ4A")

                let wx = colX + 24 + bw
                pushSlab(wx, by, bw, 30, streamClip, ZeronDark.withAlpha(ZeronDark.surfaceBase, fadeA), ZeronDark.withAlpha(ZeronDark.border, fadeA), 8, 0, currentHoveredHit == .lockWaitLocal ? 0.3 : 0, 12, 0, 0, 0.8, 0)
                pushText("Wait", wx + (bw - atlas.measureWidth("Wait", style: .sansSmall)) * 0.5, by + 19.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), streamClip, 0)
                registerHit(.lockWaitLocal, wx, by, bw, 30, .button, "Wait for local Metal")

                let tx = wx + bw + 8
                let takeLbl = lp.inProgress ? "Taking Over…" : "Take Over"
                let takeAlpha: Float = lp.inProgress ? 0.55 * fadeA : fadeA
                pushSlab(tx, by, bw, 30, streamClip, ZeronDark.withAlpha(ZeronDark.dangerWash, takeAlpha), ZeronDark.withAlpha(ZeronDark.danger, 0.5 * takeAlpha), 8, 0, (!lp.inProgress && currentHoveredHit == .lockTakeOver) ? 0.3 : 0, 12, 0, 0, 0.8, 0)
                pushText(takeLbl, tx + (bw - atlas.measureWidth(takeLbl, style: .sansSmall)) * 0.5, by + 19.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.danger, takeAlpha), streamClip, 0)
                registerHit(.lockTakeOver, tx, by, bw, 30, .button, "Take over local Metal lock")

            case .approvalCard(let ai, let appr):
                pushSlab(colX, curY, colW, nodeH, streamClip, ZeronDark.withAlpha(ZeronDark.cardBg, fadeA), ZeronDark.withAlpha(ZeronDark.warning, 0.55 * fadeA), 12, 0, 0, 12, 0, 0, 0.85, 0)
                pushText("Allow \(appr.toolName)?", colX + 16, curY + 24, .sansBold, ZeronDark.withAlpha(ZeronDark.warning, fadeA), streamClip, 0)
                pushText(appr.summary, colX + 16, curY + 44, .monoStat, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), streamClip, 0)
                let bw = floor((colW - 40) * 0.5)
                let by = curY + 60
                pushSlab(colX + 16, by, bw, 30, streamClip, ZeronDark.withAlpha(ZeronDark.primaryBg, fadeA), .zero, 8, 0, 0, 12, 0, 0, 0, 0)
                pushText("Allow", colX + 16 + (bw - atlas.measureWidth("Allow", style: .sansButton)) * 0.5, by + 19.5, .sansButton, ZeronDark.withAlpha(ZeronDark.primaryInk, fadeA), streamClip, 0)
                registerHit(.liveApprove(ai), colX + 16, by, bw, 30, .button, "Allow \(appr.toolName)")
                let dx = colX + 24 + bw
                pushSlab(dx, by, bw, 30, streamClip, ZeronDark.withAlpha(ZeronDark.dangerWash, fadeA), ZeronDark.withAlpha(ZeronDark.danger, 0.5 * fadeA), 8, 0, 0, 12, 0, 0, 0.8, 0)
                pushText("Deny", dx + (bw - atlas.measureWidth("Deny", style: .sansButton)) * 0.5, by + 19.5, .sansButton, ZeronDark.withAlpha(ZeronDark.danger, fadeA), streamClip, 0)
                registerHit(.liveDeny(ai), dx, by, bw, 30, .button, "Deny \(appr.toolName)")
            }

            curY += nodeH + stepGap
        }

        if showFenixStarterChips {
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
                    ZeronDark.withAlpha(isHov ? ZeronDark.hoverWash : ZeronDark.surfaceBase, fadeA),
                    ZeronDark.withAlpha(isHov ? ZeronDark.borderStrong : ZeronDark.border, fadeA),
                    10, 0, 0, 12, 0, 0, 0.85, 0
                )
                pushText(chip.label, cx + 14, cy + 22.5, .sansSmall, ZeronDark.withAlpha(isHov ? ZeronDark.textPrimary : ZeronDark.textSecondary, fadeA), streamClip, 0)
                let arrow = "→"
                let aw = atlas.measureWidth(arrow, style: .sansSmall)
                pushText(arrow, cx + chipW - 14 - aw, cy + 22.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.textTertiary, fadeA), streamClip, 0)
                registerHit(.fenixDemoChip(ci), cx, cy, chipW, chipH, .button, chip.label)
            }
            curY += 86
        }

        if showLiveWorkingPulse {
            pushSlab(colX, curY + 2, 16, 16, streamClip, .zero, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), 0, 0, 0, 13, 0, 0, 0, 0)
            let actLbl = (minimalChat.mode == .live && !zeratulActivity.isEmpty) ? zeratulActivity : "Thinking…"
            pushText(actLbl, colX + 24, curY + 14.0, .sansSmall, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), streamClip, 0)
        }

        // ---- Zeron ZGX Floating Unified Composer, Footer Toolbar, Popovers & /tbench Task Picker ----
        renderZeronComposerAndOverlays(
            vw: vw,
            vh: vh,
            dpr: dpr,
            colX: colX,
            colW: colW,
            streamBottom: streamBottom,
            fadeA: fadeA,
            fullClip: fullClip,
            pushSlab: pushSlab,
            pushText: pushText,
            registerHit: registerHit
        )
    }
}
