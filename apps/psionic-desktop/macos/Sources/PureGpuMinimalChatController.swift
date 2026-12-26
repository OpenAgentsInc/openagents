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
        wanixPendingContextForDaemon.removeAll(keepingCapacity: true)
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
            if tryHandleWanixSandboxCommand(trimmed) {
                return
            }
            if !liveZeratulEnabled {
                enableLiveZeratul()
            }
            Task { @MainActor [weak self] in
                await self?.sendPromptToZeratul(trimmed)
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
            let shortRepo = wanixSandbox.summary.repo.split(separator: "/").last.map(String.init) ?? "openagents"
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

        // ---- Clear macOS Window Drag Bar (no top-left logo; distinct surface + hairline + centered grab pill) ----
        let topH: Float = Self.windowDragBarHeightPt
        pushSlab(0, 0, vw, topH, fullClip, SIMD4<Float>(0.042, 0.046, 0.056, 0.92), cAccent, 0, 0, 0, 6, 0, 0, 0, 0)
        pushSlab(0, topH - 1, vw, 1, fullClip, SIMD4<Float>(1, 1, 1, isHoveringDragBar ? 0.18 : 0.10), cAccent, 0, 0, 0, 6, 0, 0, 0, 0)
        let grabW: Float = 44
        let grabH: Float = 4
        let grabAlpha: Float = isHoveringDragBar ? 0.42 : 0.22
        pushSlab(floor((vw - grabW) * 0.5), floor((topH - grabH) * 0.5), grabW, grabH, fullClip, SIMD4<Float>(0.85, 0.90, 0.96, grabAlpha), cAccent, 2, 0, 0, 6, 0, 0, 0, 0)

        if minimalChat.mode == .live {
            let newLbl = "+ New"
            let newW = atlas.measureWidth(newLbl, style: .sansSmall) + 18
            let newX = vw - 14 - newW
            let newHov: Float = currentHoveredHit == .newSessionButton ? 0.30 : 0.0
            pushSlab(newX, 7, newW, 24, fullClip, SIMD4<Float>(cBtn.x, cBtn.y, cBtn.z, 0.72 * fadeA), SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, fadeA), 7, 0.45, newHov, 2, 0, 0, 0.28, 0)
            pushText(newLbl, newX + 9, 23.0, .sansSmall, SIMD4<Float>(cMuted.x, cMuted.y, cMuted.z, fadeA), fullClip, 0)
            registerHit(.newSessionButton, newX, 7, newW, 24, .button, "New Zeratul session")

            // Compact Wanix OARP1 CoW Repo Sandbox Pill (+ Diff / Reset when overlay has edits)
            let safeRightOfGrab: Float = floor((vw + grabW) * 0.5) + 18
            var rightCursorX = newX - 8
            if wanixSandbox.hasDirtyOverlay {
                let rstLbl = "Reset"
                let rstW = atlas.measureWidth(rstLbl, style: .sansSmall) + 16
                let rstX = rightCursorX - rstW
                if rstX >= safeRightOfGrab {
                    let rstHov: Float = currentHoveredHit == .wanixResetButton ? 0.30 : 0.0
                    pushSlab(rstX, 7, rstW, 24, fullClip, SIMD4<Float>(0.16, 0.05, 0.06, 0.78 * fadeA), SIMD4<Float>(cAlert.x, cAlert.y, cAlert.z, fadeA), 7, 0.4, rstHov, 2, 0, 0, 0.34, 0)
                    pushText(rstLbl, rstX + 8, 23.0, .sansSmall, SIMD4<Float>(cAlert.x, cAlert.y, cAlert.z, fadeA), fullClip, 0)
                    registerHit(.wanixResetButton, rstX, 7, rstW, 24, .button, "Reset Wanix CoW overlay")
                    rightCursorX = rstX - 6
                }

                let difLbl = "Diff"
                let difW = atlas.measureWidth(difLbl, style: .sansSmall) + 16
                let difX = rightCursorX - difW
                if difX >= safeRightOfGrab {
                    let difHov: Float = currentHoveredHit == .wanixDiffButton ? 0.30 : 0.0
                    pushSlab(difX, 7, difW, 24, fullClip, SIMD4<Float>(cBtnPrim.x, cBtnPrim.y, cBtnPrim.z, 0.78 * fadeA), SIMD4<Float>(cOk.x, cOk.y, cOk.z, fadeA), 7, 0.4, difHov, 2, 0, 0, 0.42, 0)
                    pushText(difLbl, difX + 8, 23.0, .sansSmall, SIMD4<Float>(cOk.x, cOk.y, cOk.z, fadeA), fullClip, 0)
                    registerHit(.wanixDiffButton, difX, 7, difW, 24, .button, "Show Wanix CoW diff")
                    rightCursorX = difX - 6
                }
            }
            let badgeLbl = wanixSandbox.compactBadgeLabel
            let badgeW = min(max(atlas.measureWidth(badgeLbl, style: .monoStat) + 22, 92), max(92, rightCursorX - safeRightOfGrab))
            let badgeX = rightCursorX - badgeW
            if badgeX >= safeRightOfGrab && wanixSandbox.summary.fileCount > 0 {
                let badgeHov: Float = currentHoveredHit == .wanixRepoBadge ? 0.26 : 0.0
                let bAccent = wanixSandbox.hasDirtyOverlay ? cWarn : cAccent
                pushSlab(badgeX, 7, badgeW, 24, fullClip, SIMD4<Float>(cBtn.x, cBtn.y, cBtn.z, 0.74 * fadeA), SIMD4<Float>(bAccent.x, bAccent.y, bAccent.z, fadeA), 7, 0.4, badgeHov, 2, 0, 0, wanixSandbox.hasDirtyOverlay ? 0.50 : 0.26, 0)
                let badgeClip = SIMD4<Float>(badgeX + 4, 7, badgeX + badgeW - 4, 31)
                pushText(badgeLbl, badgeX + 10, 22.5, .monoStat, SIMD4<Float>(wanixSandbox.hasDirtyOverlay ? cWarn.x : cIce.x, wanixSandbox.hasDirtyOverlay ? cWarn.y : cIce.y, wanixSandbox.hasDirtyOverlay ? cWarn.z : cIce.z, 0.88 * fadeA), badgeClip, 0)
                registerHit(.wanixRepoBadge, badgeX, 7, badgeW, 24, .button, "Wanix OARP1 repo sandbox status")
            }
        } else {
            let repLbl = "Replay"
            let repW = atlas.measureWidth(repLbl, style: .sansSmall) + 18
            let repX = vw - 14 - repW
            let repHov: Float = currentHoveredHit == .minimalChatReplay ? 0.30 : 0.0
            pushSlab(repX, 7, repW, 24, fullClip, SIMD4<Float>(cBtn.x, cBtn.y, cBtn.z, 0.72 * fadeA), SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, fadeA), 7, 0.45, repHov, 2, 0, 0, 0.28, 0)
            pushText(repLbl, repX + 9, 23.0, .sansSmall, SIMD4<Float>(cMuted.x, cMuted.y, cMuted.z, fadeA), fullClip, 0)
            registerHit(.minimalChatReplay, repX, 7, repW, 24, .button, "Replay onboarding and chat demo")
        }

        // ---- Centered Single Column Geometry (NO sidebar!) ----
        let colW: Float = min(740, max(vw - 80, 360))
        let colX: Float = floor((vw - colW) * 0.5)
        let composerAreaH: Float = 86
        let streamTop: Float = topH + 14
        let streamBottom: Float = vh - composerAreaH - 6
        let streamH: Float = max(streamBottom - streamTop, 120)
        let streamClip = SIMD4<Float>(colX - 12, streamTop, colX + colW + 12, streamBottom)

        func syntaxColor(_ c: MinimalCodeColor, alpha: Float) -> SIMD4<Float> {
            switch c {
            case .keyword:      return SIMD4<Float>(0.30, 0.78, 0.99, alpha)
            case .typeName:     return SIMD4<Float>(0.68, 0.74, 0.99, alpha)
            case .functionName: return SIMD4<Float>(0.72, 0.91, 0.99, alpha)
            case .stringLit:    return SIMD4<Float>(0.34, 0.88, 0.54, alpha)
            case .numberLit:    return SIMD4<Float>(0.98, 0.76, 0.30, alpha)
            case .comment:      return SIMD4<Float>(0.44, 0.50, 0.58, alpha)
            case .punct:        return SIMD4<Float>(0.62, 0.68, 0.78, alpha)
            case .plain:        return SIMD4<Float>(0.91, 0.94, 0.98, alpha)
            }
        }

        func proseColor(_ k: TokenColorKind, alpha: Float) -> SIMD4<Float> {
            switch k {
            case .ink:    return SIMD4<Float>(cInk.x, cInk.y, cInk.z, alpha)
            case .muted:  return SIMD4<Float>(cMuted.x, cMuted.y, cMuted.z, alpha)
            case .accent: return SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, alpha)
            case .ice:    return SIMD4<Float>(cIce.x, cIce.y, cIce.z, alpha)
            case .ok:     return SIMD4<Float>(cOk.x, cOk.y, cOk.z, alpha)
            case .warn:   return SIMD4<Float>(cWarn.x, cWarn.y, cWarn.z, alpha)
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
            for (ai, appr) in liveApprovals.enumerated() {
                nodes.append(.approvalCard(index: ai, approval: appr))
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

        let showWanixStarterChips = (minimalChat.mode == .live && zeratulItems.isEmpty && wanixSandbox.summary.fileCount > 0)
        if showWanixStarterChips {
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
                let maxInnerW = floor(colW * 0.76) - 32
                let res = layoutProse(toks, maxW: maxInnerW, revealedLimit: toks.count, startUnit: 0)
                var actualMaxLineW: Float = 0
                for line in res.lines {
                    if let last = line.last {
                        let w = last.x + atlas.measureWidth(last.tok.text, style: last.tok.style)
                        actualMaxLineW = max(actualMaxLineW, w)
                    }
                }
                let bubbleW = min(floor(colW * 0.76), max(actualMaxLineW + 32, 84))
                let bubbleX = colX + colW - bubbleW
                let bubbleFill = SIMD4<Float>(0.070, 0.075, 0.090, 0.94 * fadeA)
                pushSlab(bubbleX, curY, bubbleW, nodeH, streamClip, bubbleFill, SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, fadeA), 14, 0.65, 0, 0, 0, 0, 0.28, 0)
                for line in res.lines {
                    for item in line {
                        pushText(item.tok.text, bubbleX + 16 + item.x, curY + 12 + item.y, item.tok.style, proseColor(item.tok.colorKind, alpha: fadeA), streamClip, 0)
                    }
                }

            case .assistantTurn(let msgId, let itemIndex, let blocks, let revealedUnits, let unitTimes, let streamStart, let isStreaming, let infoExpanded, let infoExpandAnim, let metricsSummary, let copiedAt):
                let ringPhase: Float = isStreaming ? Float(simClock) * 5.2 : 0.0
                let ringProg: Float = isStreaming ? 0.68 : 1.0
                let ringCol = isStreaming ? cAccent : SIMD4<Float>(0.24, 0.78, 0.96, 0.85)
                pushSlab(colX, curY + 3, 14, 14, streamClip, SIMD4<Float>(0.10, 0.14, 0.18, fadeA), SIMD4<Float>(ringCol.x, ringCol.y, ringCol.z, fadeA), 0, 0, 0, 3, ringPhase, 0, 0, ringProg)
                pushText("Zeratul", colX + 22, curY + 14.5, .sansBold, SIMD4<Float>(cMuted.x, cMuted.y, cMuted.z, fadeA), streamClip, 0)

                // Per-message Info & Copy controls on real Zeratul assistant turns (matching previous UI)
                if let zIdx = itemIndex, !isStreaming {
                    let copiedRecent = (copiedAt != nil && (simClock - (copiedAt ?? 0)) < 1.8)
                    let copyLbl = copiedRecent ? "Copied" : "Copy"
                    let copyW: Float = copiedRecent ? 56 : 48
                    let copyX = colX + colW - copyW
                    let copyY = curY
                    let copyHov: Float = currentHoveredHit == .zeratulCopy(zIdx) ? 0.30 : 0.0
                    let copyAccent = copiedRecent ? cOk : cAccent
                    pushSlab(copyX, copyY, copyW, 21, streamClip, SIMD4<Float>(cBtn.x, cBtn.y, cBtn.z, 0.76 * fadeA), SIMD4<Float>(copyAccent.x, copyAccent.y, copyAccent.z, fadeA), 6, 0.4, copyHov, 2, 0, 0, copiedRecent ? 0.58 : 0.24, 0)
                    pushText(copyLbl, copyX + (copyW - atlas.measureWidth(copyLbl, style: .sansSmall)) * 0.5, copyY + 14.0, .sansSmall, SIMD4<Float>(copiedRecent ? cOk.x : cMuted.x, copiedRecent ? cOk.y : cMuted.y, copiedRecent ? cOk.z : cMuted.z, fadeA), streamClip, 0)
                    registerHit(.zeratulCopy(zIdx), copyX, copyY, copyW, 21, .button, "Copy response")

                    let infoW: Float = 44
                    let infoX = copyX - infoW - 6
                    let infoHov: Float = currentHoveredHit == .zeratulInfo(zIdx) ? 0.30 : 0.0
                    pushSlab(infoX, copyY, infoW, 21, streamClip, SIMD4<Float>(infoExpanded ? cBtnPrim.x : cBtn.x, infoExpanded ? cBtnPrim.y : cBtn.y, infoExpanded ? cBtnPrim.z : cBtn.z, 0.80 * fadeA), SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, fadeA), 6, 0.4, infoHov, 2, 0, 0, infoExpanded ? 0.65 : 0.24, 0)
                    pushText("Info", infoX + (infoW - atlas.measureWidth("Info", style: .sansSmall)) * 0.5, copyY + 14.0, .sansSmall, SIMD4<Float>(infoExpanded ? cIce.x : cMuted.x, infoExpanded ? cIce.y : cMuted.y, infoExpanded ? cIce.z : cMuted.z, fadeA), streamClip, 0)
                    registerHit(.zeratulInfo(zIdx), infoX, copyY, infoW, 21, .button, "Toggle message telemetry info")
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
                                    pushSlab(colX + item.x - 5, blockY + item.y - 13.5 + lift, pw, 18.5, streamClip, SIMD4<Float>(0.05, 0.08, 0.12, 0.88 * alpha), SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, alpha), 5, 0, 0, 6, 0, 0, 0.28, 0)
                                }
                                pushText(item.tok.text, colX + item.x, blockY + item.y, item.tok.style, proseColor(item.tok.colorKind, alpha: alpha), streamClip, lift)
                            }
                        }
                        blockY += res.height + 6
                        unitCursor += toks.count

                    case .code(let codeId, let filename, let rawCode, let lines):
                        let gutterW: Float = 38
                        let wrappedCode = wrapHighlightedCodeLines(lines, maxCodeW: max(colW - gutterW - 26, 120), revealedLimit: revealedUnits, startUnit: unitCursor)
                        guard !wrappedCode.isEmpty else {
                            unitCursor += lines.reduce(0) { $0 + max($1.tokens.count, 1) }
                            continue
                        }

                        let headerStripH: Float = 34
                        let lineH: Float = 19.0
                        let codeH: Float = headerStripH + Float(wrappedCode.count) * lineH + 18
                        let codeY = blockY + 4

                        pushSlab(colX, codeY, colW, codeH, streamClip, SIMD4<Float>(0.024, 0.028, 0.038, 0.96 * fadeA), SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, fadeA), 12, 0.72, 0, 1, 0, 0, 0.36, 0)
                        pushSlab(colX + 1, codeY + 1, colW - 2, headerStripH, streamClip, SIMD4<Float>(0.042, 0.048, 0.062, 0.88 * fadeA), cAccent, 0, 0, 0, 6, 0, 0, 0, 0)
                        pushSlab(colX + 1, codeY + headerStripH, colW - 2, 1, streamClip, SIMD4<Float>(1, 1, 1, 0.08 * fadeA), cAccent, 0, 0, 0, 6, 0, 0, 0, 0)

                        pushText(filename, colX + 14, codeY + 21.5, .monoStat, SIMD4<Float>(cMuted.x, cMuted.y, cMuted.z, fadeA), streamClip, 0)

                        let copySlot = nextCopySlot
                        nextCopySlot += 1
                        minimalChat.liveCopyPayloads[copySlot] = (codeId: codeId, rawCode: rawCode)

                        let copiedAt = minimalChat.copiedCodeAt[codeId]
                        let copiedRecent = (copiedAt != nil && (simClock - (copiedAt ?? 0)) < 1.8)
                        let copyLbl = copiedRecent ? "Copied" : "Copy"
                        let copyW: Float = copiedRecent ? 74 : 64
                        let copyX = colX + colW - copyW - 10
                        let copyY = codeY + 6
                        let copyHov: Float = currentHoveredHit == .minimalChatCopyCode(copySlot) ? 0.32 : 0.0
                        let copyAccent = copiedRecent ? cOk : cAccent
                        pushSlab(copyX, copyY, copyW, 22, streamClip, SIMD4<Float>(cBtn.x, cBtn.y, cBtn.z, 0.92 * fadeA), SIMD4<Float>(copyAccent.x, copyAccent.y, copyAccent.z, fadeA), 6, 0.45, copyHov, 2, 0, 0, copiedRecent ? 0.62 : 0.28, 0)
                        pushSlab(copyX + 7, copyY + 4, 14, 14, streamClip, SIMD4<Float>(cMuted.x, cMuted.y, cMuted.z, fadeA), SIMD4<Float>(copyAccent.x, copyAccent.y, copyAccent.z, fadeA), 0, 0, 0, 4, copiedRecent ? 1.0 : 0.0, 0, 0, 0)
                        pushText(copyLbl, copyX + 24, copyY + 15.0, .sansSmall, SIMD4<Float>(copiedRecent ? cOk.x : cIce.x, copiedRecent ? cOk.y : cIce.y, copiedRecent ? cOk.z : cIce.z, fadeA), streamClip, 0)
                        registerHit(.minimalChatCopyCode(copySlot), copyX, copyY, copyW, 22, .button, "Copy \(filename)")

                        pushSlab(colX + gutterW, codeY + headerStripH + 1, 1, codeH - headerStripH - 2, streamClip, SIMD4<Float>(1, 1, 1, 0.055 * fadeA), cAccent, 0, 0, 0, 6, 0, 0, 0, 0)

                        let codeClip = SIMD4<Float>(colX + 4, max(streamClip.y, codeY + headerStripH + 2), colX + colW - 8, min(streamClip.w, codeY + codeH - 4))
                        for (li, row) in wrappedCode.enumerated() {
                            let ly = codeY + headerStripH + 20.0 + Float(li) * lineH
                            if let lineNum = row.number {
                                let numStr = "\(lineNum)"
                                let numW = atlas.measureWidth(numStr, style: .monoStat)
                                pushText(numStr, colX + gutterW - 10 - numW, ly, .monoStat, SIMD4<Float>(0.36, 0.41, 0.50, 0.85 * fadeA), codeClip, 0)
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
                            cAccent: cAccent,
                            alphaForToken: alphaForTok,
                            pushSlab: pushSlab
                        )
                        for pr in laid.pillRects {
                            let a = alphaForTok(pr.tokenIndex)
                            guard a > 0.004 else { continue }
                            let pf = PureGpuTableTheme.codePillFill
                            let pa = PureGpuTableTheme.codePillAccent
                            pushSlab(
                                colX + pr.rect.x, tableY + pr.rect.y, pr.rect.z, pr.rect.w,
                                streamClip,
                                SIMD4<Float>(pf.x, pf.y, pf.z, pf.w * a),
                                SIMD4<Float>(pa.x, pa.y, pa.z, a),
                                PureGpuTableTheme.codePillRadius, 0, 0, 6, 0, 0, PureGpuTableTheme.codePillBorder * a, 0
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

                // Smooth Coax-spring collapsible Info metadata drawer (TTFT, tok/s, model, tokens, elapsed)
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
                        pushSlab(colX, infoY, colW, max(infoH, 1), streamClip, SIMD4<Float>(0.025, 0.030, 0.042, 0.92 * ia), SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, ia), 8, 0.4, 0, 1, 0, 0, 0.34, 0)
                        pushText(metricsSummary, colX + 12, infoY + 19.0, .monoStat, SIMD4<Float>(cIce.x, cIce.y, cIce.z, 0.88 * ia), infoClip, 0)
                    }
                }

            case .collapsibleActivity(let itemIndex, let kind, let title, let bodyLines, let isWorking, let isOk, let expanded, let expandAnim):
                let hdrH: Float = 30
                let col = isWorking ? cAccent : (isOk ? cOk : cWarn)
                let toggleSym = expanded ? "[-]" : "[+]"
                let symW = atlas.measureWidth(toggleSym, style: .monoStat)
                let collapsedW = min(colW, atlas.measureWidth(title, style: .monoStat) + symW + 52)
                let cardW = collapsedW + (colW - collapsedW) * expandAnim
                let isHov = (currentHoveredHit == .zeratulToggle(itemIndex))
                let borderA: Float = isHov ? 0.54 : (expanded ? 0.38 : 0.24)

                // Outer collapsible container slab
                pushSlab(colX, curY, cardW, nodeH, streamClip, SIMD4<Float>(0.036, 0.041, 0.054, 0.90 * fadeA), SIMD4<Float>(col.x, col.y, col.z, fadeA), 9, 0.45, isHov ? 0.14 : 0, 0, 0, 0, borderA, 0)

                // Header row (RingGlyph + title + [+] / [-])
                pushSlab(colX + 9, curY + 9, 12, 12, streamClip, SIMD4<Float>(0.10, 0.14, 0.18, fadeA), SIMD4<Float>(col.x, col.y, col.z, fadeA), 0, 0, 0, 3, isWorking ? Float(simClock) * 5.2 : 0, 0, 0, isWorking ? 0.65 : 1.0)
                pushText(title, colX + 27, curY + 19.0, .monoStat, SIMD4<Float>(isHov || expanded ? cIce.x : cMuted.x, isHov || expanded ? cIce.y : cMuted.y, isHov || expanded ? cIce.z : cMuted.z, fadeA), streamClip, 0)
                pushText(toggleSym, colX + cardW - symW - 10, curY + 19.0, .monoStat, SIMD4<Float>(cMuted.x, cMuted.y, cMuted.z, 0.80 * fadeA), streamClip, 0)
                registerHit(.zeratulToggle(itemIndex), colX, curY, cardW, hdrH, .button, "Toggle \(title)")

                // Smooth Coax-spring expanded drawer body (Reasoning prose, Tool output, or Diff lines)
                if expandAnim > 0.005 && !bodyLines.isEmpty {
                    let bodyTop = curY + hdrH
                    let bodyH = max(0, nodeH - hdrH)
                    let bodyClip = SIMD4<Float>(
                        max(streamClip.x, colX + 4),
                        max(streamClip.y, bodyTop),
                        min(streamClip.z, colX + cardW - 6),
                        min(streamClip.w, curY + nodeH - 4)
                    )
                    if bodyClip.w > bodyClip.y && bodyH > 2 {
                        let ba = expandAnim * fadeA
                        pushSlab(colX + 10, bodyTop, cardW - 20, 1, streamClip, SIMD4<Float>(1, 1, 1, 0.08 * ba), cAccent, 0, 0, 0, 6, 0, 0, 0, 0)
                        let lineStyle: Cui3dGlyphAtlas.Style = (kind == .thinking) ? .sansSmall : .monoStat
                        for (li, line) in bodyLines.enumerated() {
                            let ly = bodyTop + 18.0 + Float(li) * 17.5
                            if ly - 14 > bodyClip.w { break }
                            let lCol: SIMD4<Float>
                            if kind == .diff && line.hasPrefix("+") {
                                lCol = SIMD4<Float>(cOk.x, cOk.y, cOk.z, 0.92 * ba)
                            } else if kind == .diff && line.hasPrefix("-") {
                                lCol = SIMD4<Float>(cAlert.x, cAlert.y, cAlert.z, 0.92 * ba)
                            } else {
                                lCol = SIMD4<Float>(cInk.x, cInk.y, cInk.z, 0.80 * ba)
                            }
                            pushText(line, colX + 14, ly, lineStyle, lCol, bodyClip, 0)
                        }
                    }
                }

            case .errorLine(let txt):
                pushSlab(colX, curY, colW, nodeH, streamClip, SIMD4<Float>(0.16, 0.04, 0.05, 0.86 * fadeA), SIMD4<Float>(cAlert.x, cAlert.y, cAlert.z, fadeA), 10, 0, 0, 6, 0, 0, 0.45, 0)
                let toks = makeProseTokens(txt)
                let res = layoutProse(toks, maxW: colW - 28, revealedLimit: toks.count, startUnit: 0)
                for line in res.lines {
                    for item in line {
                        pushText(item.tok.text, colX + 14 + item.x, curY + 8 + item.y, item.tok.style, SIMD4<Float>(cAlert.x, cAlert.y, cAlert.z, fadeA), streamClip, 0)
                    }
                }

            case .lockPrompt(let lp):
                pushSlab(colX, curY, colW, nodeH, streamClip, SIMD4<Float>(0.07, 0.06, 0.03, 0.92 * fadeA), SIMD4<Float>(cWarn.x, cWarn.y, cWarn.z, fadeA), 12, 0.7, 0, 0, 0, 0, 0.56, 0)
                let title = "Local Metal GPU Busy (pid \(lp.holderPid))"
                pushText(title, colX + 16, curY + 24, .sansBold, SIMD4<Float>(cWarn.x, cWarn.y, cWarn.z, fadeA), streamClip, 0)
                pushText(lp.reason, colX + 16, curY + 44, .sansSmall, SIMD4<Float>(cMuted.x, cMuted.y, cMuted.z, fadeA), streamClip, 0)
                let bw = floor((colW - 48) / 3.0)
                let by = curY + 62
                pushSlab(colX + 16, by, bw, 30, streamClip, cBtnPrim, cAccent, 8, 0.6, currentHoveredHit == .lockUseCloud ? 0.3 : 0, 2, 0, 0, 0.62, 0)
                pushText("Use Cloud PQ4A", colX + 16 + (bw - atlas.measureWidth("Use Cloud PQ4A", style: .sansSmall)) * 0.5, by + 19.5, .sansSmall, cIce, streamClip, 0)
                registerHit(.lockUseCloud, colX + 16, by, bw, 30, .button, "Use Cloud PQ4A")

                let wx = colX + 24 + bw
                pushSlab(wx, by, bw, 30, streamClip, cBtn, cOk, 8, 0.6, currentHoveredHit == .lockWaitLocal ? 0.3 : 0, 2, 0, 0, 0.42, 0)
                pushText("Wait", wx + (bw - atlas.measureWidth("Wait", style: .sansSmall)) * 0.5, by + 19.5, .sansSmall, cIce, streamClip, 0)
                registerHit(.lockWaitLocal, wx, by, bw, 30, .button, "Wait for local Metal")

                let tx = wx + bw + 8
                pushSlab(tx, by, bw, 30, streamClip, SIMD4<Float>(0.18, 0.05, 0.06, 0.92), cAlert, 8, 0.6, currentHoveredHit == .lockTakeOver ? 0.3 : 0, 2, 0, 0, 0.48, 0)
                pushText("Take Over", tx + (bw - atlas.measureWidth("Take Over", style: .sansSmall)) * 0.5, by + 19.5, .sansSmall, cAlert, streamClip, 0)
                registerHit(.lockTakeOver, tx, by, bw, 30, .button, "Take over local Metal lock")

            case .approvalCard(let ai, let appr):
                pushSlab(colX, curY, colW, nodeH, streamClip, SIMD4<Float>(0.07, 0.06, 0.03, 0.92 * fadeA), SIMD4<Float>(cWarn.x, cWarn.y, cWarn.z, fadeA), 12, 0.7, 0, 0, 0, 0, 0.56, 0)
                pushText("Allow \(appr.toolName)?", colX + 16, curY + 24, .sansBold, cWarn, streamClip, 0)
                pushText(appr.summary, colX + 16, curY + 44, .monoStat, cMuted, streamClip, 0)
                let bw = floor((colW - 40) * 0.5)
                let by = curY + 60
                pushSlab(colX + 16, by, bw, 30, streamClip, cBtnPrim, cOk, 8, 0.6, 0, 2, 0, 0, 0.62, 0)
                pushText("Allow", colX + 16 + (bw - atlas.measureWidth("Allow", style: .sansButton)) * 0.5, by + 19.5, .sansButton, cOk, streamClip, 0)
                registerHit(.liveApprove(ai), colX + 16, by, bw, 30, .button, "Allow \(appr.toolName)")
                let dx = colX + 24 + bw
                pushSlab(dx, by, bw, 30, streamClip, SIMD4<Float>(0.18, 0.05, 0.06, 0.92), cAlert, 8, 0.6, 0, 2, 0, 0, 0.52, 0)
                pushText("Deny", dx + (bw - atlas.measureWidth("Deny", style: .sansButton)) * 0.5, by + 19.5, .sansButton, cAlert, streamClip, 0)
                registerHit(.liveDeny(ai), dx, by, bw, 30, .button, "Deny \(appr.toolName)")
            }

            curY += nodeH + stepGap
        }

        if showWanixStarterChips {
            let chipGapX: Float = 10
            let chipGapY: Float = 10
            let chipW: Float = floor((colW - chipGapX) * 0.5)
            let chipH: Float = 36
            for (ci, chip) in Self.wanixDemoChips.enumerated() {
                let col = ci % 2
                let row = ci / 2
                let cx = colX + Float(col) * (chipW + chipGapX)
                let cy = curY + Float(row) * (chipH + chipGapY)
                let isHov = (currentHoveredHit == .wanixDemoChip(ci))
                pushSlab(
                    cx, cy, chipW, chipH,
                    streamClip,
                    SIMD4<Float>(0.036, 0.041, 0.054, (isHov ? 0.96 : 0.86) * fadeA),
                    SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, fadeA),
                    10, 0.45, isHov ? 0.16 : 0, 0, 0, 0, isHov ? 0.56 : 0.24, 0
                )
                pushText(chip.label, cx + 14, cy + 22.5, .sansSmall, SIMD4<Float>(isHov ? cIce.x : cInk.x, isHov ? cIce.y : cInk.y, isHov ? cIce.z : cInk.z, fadeA), streamClip, 0)
                let arrow = "→"
                let aw = atlas.measureWidth(arrow, style: .sansSmall)
                pushText(arrow, cx + chipW - 14 - aw, cy + 22.5, .sansSmall, SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, (isHov ? 0.95 : 0.68) * fadeA), streamClip, 0)
                registerHit(.wanixDemoChip(ci), cx, cy, chipW, chipH, .button, chip.label)
            }
            curY += 86
        }

        if showLiveWorkingPulse {
            let phase = Float(simClock) * 5.6
            pushSlab(colX, curY + 2, 14, 14, streamClip, SIMD4<Float>(0.10, 0.14, 0.18, fadeA), SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, fadeA), 0, 0, 0, 3, phase, 0, 0, 0.65)
            let actLbl = (minimalChat.mode == .live && !zeratulActivity.isEmpty) ? zeratulActivity : "Zeratul"
            pushText(actLbl, colX + 22, curY + 13.5, .sansSmall, SIMD4<Float>(cMuted.x, cMuted.y, cMuted.z, fadeA), streamClip, 0)
        }

        // ---- Centered Floating Minimal Composer Text Box (glides up smoothly on reveal!) ----
        let riseOffset: Float = (1.0 - reveal) * 28.0
        let inputH: Float = 48
        let inputX: Float = colX
        let inputW: Float = colW
        let inputY: Float = vh - inputH - 22 + riseOffset

        let sendSize: Float = 34
        let sendX: Float = inputX + inputW - sendSize - 7
        let sendY: Float = inputY + (inputH - sendSize) * 0.5
        let textPadX: Float = 16
        let textOriginX: Float = inputX + textPadX
        let usableTextW: Float = max(sendX - textOriginX - 10, 80)

        let bodyMetrics = atlas.verticalMetrics(for: .sansBody)
        let composerBaselineY: Float = ((inputY + (inputH + bodyMetrics.capHeight) * 0.5) * dpr).rounded() / dpr
        let caretH: Float = ((bodyMetrics.ascent + bodyMetrics.descent + 2.0) * dpr).rounded() / dpr
        let caretY: Float = ((composerBaselineY - bodyMetrics.ascent - 1.0) * dpr).rounded() / dpr

        let boxBorder: Float = isComposerFocused ? 0.72 : 0.34
        pushSlab(
            inputX, inputY, inputW, inputH,
            fullClip,
            SIMD4<Float>(cWell.x, cWell.y, cWell.z, 0.96 * fadeA),
            SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, fadeA),
            14, 0.80, 0, 1, 0, 0, boxBorder, 0
        )

        let textClip = SIMD4<Float>(textOriginX - 2, inputY + 2, sendX - 8, inputY + inputH - 2)
        let nsDraftLen = (composerText as NSString).length
        let selLoc = min(max(0, composerSelectionUtf16.location), nsDraftLen)
        let selLen = min(max(0, composerSelectionUtf16.length), nsDraftLen - selLoc)
        let caretUtf16 = selLoc + selLen
        let caretAdvancePt = composerText.isEmpty ? 0 : atlas.measureUtf16Prefix(composerText, utf16Count: caretUtf16, style: .sansBody)
        let totalDraftW = composerText.isEmpty ? 0 : atlas.measureWidth(composerText, style: .sansBody)

        let scrollOffset: Float = max(0, totalDraftW - (usableTextW - 6))
        if composerText.isEmpty {
            let hasGhost = (minimalChat.mode == .live && !composerSuggestion.isEmpty)
            let ghostText = hasGhost ? composerSuggestion : "Ask Zeratul…"
            let tabBadgeW: Float = hasGhost ? 46 : 0
            let ghostClip = hasGhost
                ? SIMD4<Float>(textClip.x, textClip.y, max(textClip.x + 20, sendX - tabBadgeW - 14), textClip.w)
                : textClip
            pushText(
                ghostText,
                textOriginX,
                composerBaselineY,
                .sansBody,
                SIMD4<Float>(cMuted.x, cMuted.y, cMuted.z, (hasGhost ? 0.78 : 0.68) * fadeA),
                ghostClip,
                0
            )
            if hasGhost {
                let bx = sendX - tabBadgeW - 8
                let by = inputY + (inputH - 22) * 0.5
                pushSlab(bx, by, tabBadgeW, 22, fullClip, SIMD4<Float>(cBtn.x, cBtn.y, cBtn.z, fadeA), SIMD4<Float>(0.50, 0.54, 0.62, fadeA), 6, 0, 0, 6, 0, 0, 0.24, 0)
                pushText("Tab ⇥", bx + (tabBadgeW - atlas.measureWidth("Tab ⇥", style: .monoStat)) * 0.5, by + 14.5, .monoStat, SIMD4<Float>(cMuted.x, cMuted.y, cMuted.z, fadeA), fullClip, 0)
            }
        } else {
            pushText(
                composerText,
                textOriginX - scrollOffset,
                composerBaselineY,
                .sansBody,
                SIMD4<Float>(cInk.x, cInk.y, cInk.z, fadeA),
                textClip,
                0
            )
        }

        if isComposerFocused && selLen == 0 {
            let caretX = min(max(((textOriginX + caretAdvancePt - scrollOffset) * dpr).rounded() / dpr, textOriginX), sendX - 10)
            let blinkVisible = reducedMotion || (sin(Float(simClock) * 6.0) >= -0.20)
            if blinkVisible {
                pushSlab(caretX, caretY, 1.8, caretH, textClip, SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, fadeA), cIce, 0.9, 0, 0, 6, 0, 0, 0, 0)
            }
        }

        // Integrated Send / Stop button inside right side of text box
        let hasText = !composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let showStop = (minimalChat.mode == .live && zeratulTurnStatus == "running" && !hasText)
        let sendHov: Float = currentHoveredHit == .sendButton ? 0.30 : 0.0
        let sendPress = max(minimalChat.sendFlashAnim, sendHov)
        let sendFill = showStop
            ? SIMD4<Float>(0.22, 0.05, 0.06, 0.96)
            : ((hasText || minimalChat.sendFlashAnim > 0.1) ? cBtnPrim : cBtn)
        let sendAccent = showStop ? cAlert : cAccent
        pushSlab(
            sendX, sendY, sendSize, sendSize,
            fullClip,
            SIMD4<Float>(sendFill.x, sendFill.y, sendFill.z, fadeA),
            SIMD4<Float>(sendAccent.x, sendAccent.y, sendAccent.z, fadeA),
            9, 0.65, sendPress, 2, 0, 0, (showStop || hasText || minimalChat.sendFlashAnim > 0.1) ? 0.72 : 0.28, 0
        )
        let btnGlyph = showStop ? "■" : "↑"
        pushText(
            btnGlyph,
            sendX + (sendSize - atlas.measureWidth(btnGlyph, style: .sansBold)) * 0.5,
            sendY + 22.0,
            .sansBold,
            SIMD4<Float>(showStop ? cAlert.x : (hasText ? cIce.x : cMuted.x), showStop ? cAlert.y : (hasText ? cIce.y : cMuted.y), showStop ? cAlert.z : (hasText ? cIce.z : cMuted.z), fadeA),
            fullClip,
            0
        )

        registerHit(.composerInput, inputX, inputY, sendX - inputX - 4, inputH, .textField, "Ask Zeratul")
        registerHit(.sendButton, sendX, sendY, sendSize, sendSize, .button, showStop ? "Stop" : "Send")
        hitComposerInputRect = CGRect(x: CGFloat(inputX), y: CGFloat(inputY), width: CGFloat(sendX - inputX - 4), height: CGFloat(inputH))
        let editorHeight: Float = max(ceil(bodyMetrics.ascent + bodyMetrics.descent + 4.0), 20.0)
        let editorY: Float = inputY + (inputH - editorHeight) * 0.5
        hitComposerTextInnerRect = CGRect(
            x: CGFloat(textOriginX),
            y: CGFloat(editorY),
            width: CGFloat(usableTextW),
            height: CGFloat(editorHeight)
        )
    }
}
