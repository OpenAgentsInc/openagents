import AppKit
import Foundation
import Metal

// MARK: - Minimal Single-Column Pure-GPU Chat UI (Zero Sidebar, Auto-Start, Syntax Code Blocks)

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
    case code(filename: String, rawCode: String, lines: [MinimalCodeLine])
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

    // Cached layout metrics
    var layoutWidth: Float = 0
    var computedHeight: Float = 64
    var proseLines: [[(text: String, style: Cui3dGlyphAtlas.Style, color: PureGpuDesktopEngine.TokenColorKind, isPill: Bool, x: Float, y: Float, unitIndex: Int)]] = []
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
    var mode: DesktopRunMode = .demo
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
    var activeLiveTurn: Bool = false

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
        self.activeLiveTurn = false
        self.stageEnteredAt = now
        self.nextStreamUnitAt = now + 0.35
        self.nextSimKeyAt = now
        self.demoStage = startDemoScript ? .fadeIn : .complete
    }
}

// MARK: - TypeScript / Code Syntax Tokenizer (Pure Swift, Zero Dependencies)

enum MinimalSyntaxHighlighter {
    private static let keywords: Set<String> = [
        "export", "import", "from", "class", "interface", "type", "struct", "enum", "func", "fn",
        "private", "public", "protected", "readonly", "static", "async", "await", "function",
        "const", "let", "var", "return", "if", "else", "while", "for", "of", "in", "new",
        "throw", "try", "catch", "get", "set", "this", "true", "false", "null", "constructor"
    ]

    private static let typeNames: Set<String> = [
        "RingBuffer", "Promise", "Array", "Error", "Float32Array", "Uint8Array",
        "number", "string", "boolean", "void", "undefined", "T", "K", "V", "Result"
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
            c.isLetter || c == "_" || c == "$"
        }
        func isIdentCont(_ c: Character) -> Bool {
            c.isLetter || c.isNumber || c == "_" || c == "$"
        }

        while i < n {
            let c = chars[i]

            // Line comment
            if c == "/" && i + 1 < n && chars[i + 1] == "/" {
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
                if keywords.contains(word) {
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
        isComposerFocused = false
        minimalChat.reset(now: simClock, mode: mode, startDemoScript: startDemoScript)

        if !startDemoScript {
            // Immediate Zeratul greeting when jumping in manually
            appendZeratulIntroMessage(streamed: true)
            if mode == .live && !liveZeratulEnabled {
                enableLiveZeratul()
            }
        } else if mode == .live && !liveZeratulEnabled {
            // Live mode still streams Zeratul's intro at top immediately, without simulated user typing
            minimalChat.userTookOver = true
            minimalChat.demoStage = .streamingIntro
            appendZeratulIntroMessage(streamed: true)
            enableLiveZeratul()
        }
    }

    func replayFullOnboardingToMinimalChat() {
        composerText = ""
        composerSuggestion = ""
        startOnboarding(mode: minimalChat.mode, autoAdvance: true)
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

        appendMinimalUserMessage(trimmed)

        if minimalChat.mode == .live && liveZeratulEnabled {
            // Stream real live reply if connected; fallback cleanly to code response if daemon offline
            if stackStatus.daemonConnected {
                minimalChat.activeLiveTurn = true
                Task { @MainActor [weak self] in
                    await self?.sendPromptToZeratul(trimmed)
                }
                return
            }
        }

        // Demo / offline reply with crisp syntax-highlighted code block
        appendZeratulCodeShowcaseReply(forPrompt: trimmed)
        minimalChat.demoStage = .streamingCodeReply
        minimalChat.nextStreamUnitAt = simClock + 0.14
    }

    private func makeProseTokens(_ text: String) -> [PureGpuDesktopEngine.StyledToken] {
        var out: [PureGpuDesktopEngine.StyledToken] = []
        // Simple lightweight inline **bold** and `code` parser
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

        let chars = Array(text)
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
            if chars[i] == "\n" {
                flushWords()
                out.append(PureGpuDesktopEngine.StyledToken(text: "", style: .sansBody, colorKind: .ink, isPill: false, isNewline: true))
                i += 1
                continue
            }
            buf.append(chars[i])
            i += 1
        }
        flushWords()
        return out
    }

    private func countBlockUnits(_ blocks: [MinimalChatBlock]) -> Int {
        var total = 0
        for b in blocks {
            switch b {
            case .prose(let toks):
                total += toks.count
            case .code(_, _, let lines):
                for line in lines {
                    total += max(line.tokens.count, 1)
                }
            }
        }
        return total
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
            .code(filename: "ring-buffer.ts", rawCode: Self.demoRingBufferCode, lines: highlighted),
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

    func copyMinimalChatCodeBlock(messageIndex: Int) {
        guard messageIndex >= 0 && messageIndex < minimalChat.messages.count else { return }
        for block in minimalChat.messages[messageIndex].blocks {
            if case .code(_, let rawCode, _) = block {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(rawCode, forType: .string)
                minimalChat.messages[messageIndex].copiedAt = simClock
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

        // Advance any active streaming message in minimalChat
        var anyMessageStreaming = false
        for i in minimalChat.messages.indices where minimalChat.messages[i].isStreaming {
            anyMessageStreaming = true
            while simClock >= minimalChat.nextStreamUnitAt && minimalChat.messages[i].revealedUnits < minimalChat.messages[i].totalUnits {
                minimalChat.messages[i].revealedUnits += 1
                minimalChat.messages[i].unitTimes.append(simClock)
                let step: Double = (minimalChat.messages[i].totalUnits > 60) ? 0.014 : 0.036
                minimalChat.nextStreamUnitAt += step
            }
            if minimalChat.messages[i].revealedUnits >= minimalChat.messages[i].totalUnits {
                minimalChat.messages[i].isStreaming = false
            }
        }

        guard !minimalChat.userTookOver else { return }

        // Choreographed demo state machine:
        // fadeIn -> streamingIntro -> waitBeforeTyping -> simTyping -> pauseBeforeSend -> waitingBeforeCodeReply -> streamingCodeReply -> complete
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
                // Simulated Enter key press!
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
        cWell: SIMD4<Float>,
        cBtn: SIMD4<Float>,
        cBtnPrim: SIMD4<Float>,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        let reveal = minimalChat.revealAnim
        let fadeA = reveal

        // ---- Ultra-Minimal Top Chrome (brand left, subtle Replay right, ZERO sidebar) ----
        let topH: Float = 52
        let brandX: Float = windowTrafficLightsInsetPt + 14
        pushSlab(brandX, 15, 22, 22, fullClip, SIMD4<Float>(0.01, 0.03, 0.08, fadeA), SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, fadeA), 6, 0.6, 0, 9, 0, 0, 0.35, 0)
        pushText("Psionic Code", brandX + 32, 31.5, .sansTitle, SIMD4<Float>(cIce.x, cIce.y, cIce.z, fadeA), fullClip, 0)

        let repLbl = "Replay"
        let repW = atlas.measureWidth(repLbl, style: .sansSmall) + 20
        let repX = vw - 20 - repW
        let repHov: Float = currentHoveredHit == .minimalChatReplay ? 0.30 : 0.0
        pushSlab(repX, 14, repW, 24, fullClip, SIMD4<Float>(cBtn.x, cBtn.y, cBtn.z, 0.65 * fadeA), SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, fadeA), 7, 0.45, repHov, 2, 0, 0, 0.28, 0)
        pushText(repLbl, repX + 10, 30.0, .sansSmall, SIMD4<Float>(cMuted.x, cMuted.y, cMuted.z, fadeA), fullClip, 0)
        registerHit(.minimalChatReplay, repX, 14, repW, 24, .button, "Replay onboarding and chat demo")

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
            case .keyword:      return SIMD4<Float>(0.30, 0.78, 0.99, alpha) // electric cyan
            case .typeName:     return SIMD4<Float>(0.68, 0.74, 0.99, alpha) // cool lavender-ice
            case .functionName: return SIMD4<Float>(0.72, 0.91, 0.99, alpha) // bright ice
            case .stringLit:    return SIMD4<Float>(0.34, 0.88, 0.54, alpha) // emerald green
            case .numberLit:    return SIMD4<Float>(0.98, 0.76, 0.30, alpha) // warm amber
            case .comment:      return SIMD4<Float>(0.44, 0.50, 0.58, alpha) // muted slate
            case .punct:        return SIMD4<Float>(0.62, 0.68, 0.78, alpha) // crisp steel
            case .plain:        return SIMD4<Float>(0.91, 0.94, 0.98, alpha) // off-white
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

        // Helper: measure height of each message at current revealedUnits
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

        // Pass A: compute total content height so tail-following scroll stays rock-solid
        var totalContentH: Float = 8
        let msgGap: Float = 22
        var measuredHeights: [Float] = []
        measuredHeights.reserveCapacity(minimalChat.messages.count)

        for msg in minimalChat.messages {
            if msg.isUser {
                let maxBubbleW = floor(colW * 0.76) - 32
                var h: Float = 24
                if case .prose(let toks) = msg.blocks.first {
                    let res = layoutProse(toks, maxW: maxBubbleW, revealedLimit: msg.revealedUnits, startUnit: 0)
                    h = res.height + 20
                }
                measuredHeights.append(h)
                totalContentH += h + msgGap
            } else {
                var h: Float = 24 // header ("Zeratul" + RingGlyph)
                var unitCursor = 0
                for block in msg.blocks {
                    if unitCursor >= msg.revealedUnits { break }
                    switch block {
                    case .prose(let toks):
                        let res = layoutProse(toks, maxW: colW - 8, revealedLimit: msg.revealedUnits, startUnit: unitCursor)
                        h += res.height + 6
                        unitCursor += toks.count
                    case .code(_, _, let lines):
                        var visibleLines = 0
                        var cursor = unitCursor
                        for line in lines {
                            if cursor >= msg.revealedUnits { break }
                            visibleLines += 1
                            cursor += max(line.tokens.count, 1)
                        }
                        if visibleLines > 0 {
                            let codeH: Float = 36 + Float(visibleLines) * 19.0 + 18
                            h += codeH + 12
                        }
                        unitCursor += lines.reduce(0) { $0 + max($1.tokens.count, 1) }
                    }
                }
                measuredHeights.append(h)
                totalContentH += h + msgGap
            }
        }

        // Include small pulsing "Thinking" indicator height while waiting for Zeratul's code reply
        let showThinkingPulse = (minimalChat.demoStage == .waitingBeforeCodeReply)
        if showThinkingPulse {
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

        // Pass B: render messages in centered column
        var curY: Float = streamTop + 8 - minimalChat.scrollY + (1.0 - reveal) * 14.0
        for (mi, msg) in minimalChat.messages.enumerated() {
            let msgH = measuredHeights[mi]
            if curY + msgH < streamTop - 60 || curY > streamBottom + 60 {
                curY += msgH + msgGap
                continue
            }

            if msg.isUser {
                // Right-aligned elevated graphite user bubble
                if case .prose(let toks) = msg.blocks.first {
                    let maxInnerW = floor(colW * 0.76) - 32
                    let res = layoutProse(toks, maxW: maxInnerW, revealedLimit: msg.revealedUnits, startUnit: 0)
                    var actualMaxLineW: Float = 0
                    for line in res.lines {
                        if let last = line.last {
                            let w = last.x + atlas.measureWidth(last.tok.text, style: last.tok.style)
                            actualMaxLineW = max(actualMaxLineW, w)
                        }
                    }
                    let bubbleW = min(floor(colW * 0.76), max(actualMaxLineW + 32, 88))
                    let bubbleX = colX + colW - bubbleW
                    let bubbleFill = SIMD4<Float>(0.070, 0.075, 0.090, 0.94 * fadeA)
                    pushSlab(bubbleX, curY, bubbleW, msgH, streamClip, bubbleFill, SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, fadeA), 14, 0.65, 0, 0, 0, 0, 0.28, 0)

                    for line in res.lines {
                        for item in line {
                            pushText(
                                item.tok.text,
                                bubbleX + 16 + item.x,
                                curY + 12 + item.y,
                                item.tok.style,
                                proseColor(item.tok.colorKind, alpha: fadeA),
                                streamClip,
                                0
                            )
                        }
                    }
                }
            } else {
                // Clean open Zeratul turn (no outer box noise)
                let ringPhase: Float = msg.isStreaming ? Float(simClock) * 5.2 : 0.0
                let ringProg: Float = msg.isStreaming ? 0.68 : 1.0
                let ringCol = msg.isStreaming ? cAccent : SIMD4<Float>(0.24, 0.78, 0.96, 0.85)
                pushSlab(colX, curY + 2, 14, 14, streamClip, SIMD4<Float>(0.10, 0.14, 0.18, fadeA), SIMD4<Float>(ringCol.x, ringCol.y, ringCol.z, fadeA), 0, 0, 0, 3, ringPhase, 0, 0, ringProg)
                pushText("Zeratul", colX + 22, curY + 13.5, .sansBold, SIMD4<Float>(cMuted.x, cMuted.y, cMuted.z, fadeA), streamClip, 0)

                var blockY = curY + 24
                var unitCursor = 0

                for block in msg.blocks {
                    if unitCursor >= msg.revealedUnits { break }
                    switch block {
                    case .prose(let toks):
                        let res = layoutProse(toks, maxW: colW - 8, revealedLimit: msg.revealedUnits, startUnit: unitCursor)
                        for line in res.lines {
                            for item in line {
                                let arrival = item.unitIdx < msg.unitTimes.count ? msg.unitTimes[item.unitIdx] : msg.streamStart
                                let ageMs = Float(max(0, (simClock - arrival) * 1000.0))
                                let tokA = reducedMotion ? 1.0 : cui3d_bridge_stream_token_alpha(ageMs)
                                let lift = reducedMotion ? 0.0 : cui3d_bridge_stream_token_lift_pt(ageMs, dpr)
                                let alpha = tokA * fadeA
                                if item.tok.isPill {
                                    let pw = atlas.measureWidth(item.tok.text, style: item.tok.style) + 10
                                    pushSlab(colX + item.x - 5, blockY + item.y - 13.5 + lift, pw, 18.5, streamClip, SIMD4<Float>(0.05, 0.08, 0.12, 0.88 * alpha), SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, alpha), 5, 0, 0, 6, 0, 0, 0.28, 0)
                                }
                                pushText(
                                    item.tok.text,
                                    colX + item.x,
                                    blockY + item.y,
                                    item.tok.style,
                                    proseColor(item.tok.colorKind, alpha: alpha),
                                    streamClip,
                                    lift
                                )
                            }
                        }
                        blockY += res.height + 6
                        unitCursor += toks.count

                    case .code(let filename, _, let lines):
                        var visibleLines = 0
                        var cursor = unitCursor
                        for line in lines {
                            if cursor >= msg.revealedUnits { break }
                            visibleLines += 1
                            cursor += max(line.tokens.count, 1)
                        }
                        guard visibleLines > 0 else {
                            unitCursor += lines.reduce(0) { $0 + max($1.tokens.count, 1) }
                            continue
                        }

                        let headerStripH: Float = 34
                        let lineH: Float = 19.0
                        let codeH: Float = headerStripH + Float(visibleLines) * lineH + 18
                        let codeY = blockY + 4

                        // Recessed deep obsidian code well with crisp specular rim
                        pushSlab(colX, codeY, colW, codeH, streamClip, SIMD4<Float>(0.024, 0.028, 0.038, 0.96 * fadeA), SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, fadeA), 12, 0.72, 0, 1, 0, 0, 0.36, 0)
                        // Header strip fill & hairline
                        pushSlab(colX + 1, codeY + 1, colW - 2, headerStripH, streamClip, SIMD4<Float>(0.042, 0.048, 0.062, 0.88 * fadeA), cAccent, 0, 0, 0, 6, 0, 0, 0, 0)
                        pushSlab(colX + 1, codeY + headerStripH, colW - 2, 1, streamClip, SIMD4<Float>(1, 1, 1, 0.08 * fadeA), cAccent, 0, 0, 0, 6, 0, 0, 0, 0)

                        // Filename label
                        pushText(filename, colX + 14, codeY + 21.5, .monoStat, SIMD4<Float>(cMuted.x, cMuted.y, cMuted.z, fadeA), streamClip, 0)

                        // Copy button with SDF morph
                        let copiedRecent = (msg.copiedAt != nil && (simClock - (msg.copiedAt ?? 0)) < 1.8)
                        let copyLbl = copiedRecent ? "Copied" : "Copy"
                        let copyW: Float = copiedRecent ? 74 : 64
                        let copyX = colX + colW - copyW - 10
                        let copyY = codeY + 6
                        let copyHov: Float = currentHoveredHit == .minimalChatCopyCode(mi) ? 0.32 : 0.0
                        let copyAccent = copiedRecent ? cOk : cAccent
                        pushSlab(copyX, copyY, copyW, 22, streamClip, SIMD4<Float>(cBtn.x, cBtn.y, cBtn.z, 0.92 * fadeA), SIMD4<Float>(copyAccent.x, copyAccent.y, copyAccent.z, fadeA), 6, 0.45, copyHov, 2, 0, 0, copiedRecent ? 0.62 : 0.28, 0)
                        pushSlab(copyX + 7, copyY + 4, 14, 14, streamClip, SIMD4<Float>(cMuted.x, cMuted.y, cMuted.z, fadeA), SIMD4<Float>(copyAccent.x, copyAccent.y, copyAccent.z, fadeA), 0, 0, 0, 4, copiedRecent ? 1.0 : 0.0, 0, 0, 0)
                        pushText(copyLbl, copyX + 24, copyY + 15.0, .sansSmall, SIMD4<Float>(copiedRecent ? cOk.x : cIce.x, copiedRecent ? cOk.y : cIce.y, copiedRecent ? cOk.z : cIce.z, fadeA), streamClip, 0)
                        registerHit(.minimalChatCopyCode(mi), copyX, copyY, copyW, 22, .button, "Copy \(filename)")

                        // Gutter vertical hairline
                        let gutterW: Float = 38
                        pushSlab(colX + gutterW, codeY + headerStripH + 1, 1, codeH - headerStripH - 2, streamClip, SIMD4<Float>(1, 1, 1, 0.055 * fadeA), cAccent, 0, 0, 0, 6, 0, 0, 0, 0)

                        // Syntax-highlighted lines streaming smoothly
                        var lineUnitCursor = unitCursor
                        let codeClip = SIMD4<Float>(colX + 4, max(streamClip.y, codeY + headerStripH + 2), colX + colW - 8, min(streamClip.w, codeY + codeH - 4))
                        for li in 0..<visibleLines {
                            let line = lines[li]
                            let ly = codeY + headerStripH + 20.0 + Float(li) * lineH
                            let numStr = "\(line.number)"
                            let numW = atlas.measureWidth(numStr, style: .monoStat)
                            pushText(numStr, colX + gutterW - 10 - numW, ly, .monoStat, SIMD4<Float>(0.36, 0.41, 0.50, 0.85 * fadeA), codeClip, 0)

                            var cx = colX + gutterW + 12
                            if line.tokens.isEmpty {
                                lineUnitCursor += 1
                            } else {
                                for tok in line.tokens {
                                    if lineUnitCursor >= msg.revealedUnits { break }
                                    let arrival = lineUnitCursor < msg.unitTimes.count ? msg.unitTimes[lineUnitCursor] : msg.streamStart
                                    let ageMs = Float(max(0, (simClock - arrival) * 1000.0))
                                    let tokA = (reducedMotion ? 1.0 : cui3d_bridge_stream_token_alpha(ageMs)) * fadeA
                                    pushText(tok.text, cx, ly, .monoCode, syntaxColor(tok.color, alpha: tokA), codeClip, 0)
                                    cx += atlas.measureWidth(tok.text, style: .monoCode)
                                    lineUnitCursor += 1
                                }
                            }
                        }

                        blockY = codeY + codeH + 8
                        unitCursor += lines.reduce(0) { $0 + max($1.tokens.count, 1) }
                    }
                }
            }
            curY += msgH + msgGap
        }

        // Subtle thinking pulse between user submit and Zeratul code stream
        if showThinkingPulse {
            let phase = Float(simClock) * 5.6
            pushSlab(colX, curY + 2, 14, 14, streamClip, SIMD4<Float>(0.10, 0.14, 0.18, fadeA), SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, fadeA), 0, 0, 0, 3, phase, 0, 0, 0.65)
            pushText("Zeratul", colX + 22, curY + 13.5, .sansBold, SIMD4<Float>(cMuted.x, cMuted.y, cMuted.z, fadeA), streamClip, 0)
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

        // Elevated frosted obsidian floating text box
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
            pushText(
                "Ask Zeratul…",
                textOriginX,
                composerBaselineY,
                .sansBody,
                SIMD4<Float>(cMuted.x, cMuted.y, cMuted.z, 0.72 * fadeA),
                textClip,
                0
            )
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

        // Pixel-snapped cyan caret inside text box
        if isComposerFocused && selLen == 0 {
            let caretX = min(max(((textOriginX + caretAdvancePt - scrollOffset) * dpr).rounded() / dpr, textOriginX), sendX - 10)
            let blinkVisible = reducedMotion || (sin(Float(simClock) * 6.0) >= -0.20)
            if blinkVisible {
                pushSlab(caretX, caretY, 1.8, caretH, textClip, SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, fadeA), cIce, 0.9, 0, 0, 6, 0, 0, 0, 0)
            }
        }

        // Integrated Send button inside right side of text box
        let hasText = !composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let sendHov: Float = currentHoveredHit == .sendButton ? 0.30 : 0.0
        let sendPress = max(minimalChat.sendFlashAnim, sendHov)
        let sendFill = (hasText || minimalChat.sendFlashAnim > 0.1) ? cBtnPrim : cBtn
        pushSlab(
            sendX, sendY, sendSize, sendSize,
            fullClip,
            SIMD4<Float>(sendFill.x, sendFill.y, sendFill.z, fadeA),
            SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, fadeA),
            9, 0.65, sendPress, 2, 0, 0, (hasText || minimalChat.sendFlashAnim > 0.1) ? 0.72 : 0.28, 0
        )
        let arrowStr = "↑"
        pushText(
            arrowStr,
            sendX + (sendSize - atlas.measureWidth(arrowStr, style: .sansBold)) * 0.5,
            sendY + 22.0,
            .sansBold,
            SIMD4<Float>(hasText ? cIce.x : cMuted.x, hasText ? cIce.y : cMuted.y, hasText ? cIce.z : cMuted.z, fadeA),
            fullClip,
            0
        )

        // Register hit targets & native AppKit InputAirlock geometry
        registerHit(.composerInput, inputX, inputY, sendX - inputX - 4, inputH, .textField, "Ask Zeratul")
        registerHit(.sendButton, sendX, sendY, sendSize, sendSize, .button, "Send")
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
