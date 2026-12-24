import AVFoundation
import Foundation
import Speech

enum AppleSpeechBootstrapError: LocalizedError {
    case permissionDenied
    case recognizerUnavailable(String)
    case onDeviceRecognitionUnsupported(String)
    case recognitionFailed(String)

    var errorDescription: String? {
        switch self {
        case .permissionDenied:
            return "Speech recognition permission is required for Apple on-device dictation"
        case let .recognizerUnavailable(localeId):
            return "Apple Speech recognizer is unavailable for locale \(localeId)"
        case let .onDeviceRecognitionUnsupported(localeId):
            return "On-device speech recognition is unavailable for \(localeId); refusing cloud upload"
        case let .recognitionFailed(reason):
            return reason
        }
    }
}

/// Pure multi-sentence accumulator for iOS `SFSpeechRecognizer` (`requiresOnDeviceRecognition = true`).
///
/// On iOS 18+/26+, on-device `SFSpeechAudioBufferRecognitionRequest` resets
/// `result.bestTranscription.formattedString` across inter-sentence pauses (emitting a fresh
/// post-pause segment window, an empty boundary string, or an early `isFinal` callback).
/// `AppleSpeechUtteranceAccumulator` banks completed sentences across segment resets and
/// task rotations while allowing normal in-utterance ASR revisions without duplication.
struct AppleSpeechUtteranceAccumulator: Sendable {
    private static let stopWords: Set<String> = [
        "the", "and", "for", "with", "that", "this", "from", "into", "then", "also", "are", "was", "were", "you", "can"
    ]

    private(set) var committedParts: [String] = []
    private(set) var activeText: String = ""
    private var activeStartTs: TimeInterval?
    private var activeEndTs: TimeInterval?
    private var lastObservedAt: TimeInterval?

    var fullTranscript: String {
        var all = committedParts
        let trimmedActive = activeText.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedActive.isEmpty {
            all.append(trimmedActive)
        }
        return all.joined(separator: " ")
    }

    mutating func reset() {
        committedParts.removeAll()
        activeText = ""
        activeStartTs = nil
        activeEndTs = nil
        lastObservedAt = nil
    }

    mutating func commitActiveIfNeeded() {
        let trimmed = activeText.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            appendCommittedDeduplicated(trimmed)
        }
        activeText = ""
        activeStartTs = nil
        activeEndTs = nil
    }

    @discardableResult
    mutating func observe(
        formattedString: String,
        firstSegmentTimestamp: TimeInterval?,
        lastSegmentEndTimestamp: TimeInterval?,
        isFinal: Bool,
        observedAt: TimeInterval? = nil
    ) -> String {
        let trimmed = formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            // Pause-boundary empty reset callback: bank prior sentence rather than wiping it!
            commitActiveIfNeeded()
            if let observedAt { lastObservedAt = observedAt }
            return fullTranscript
        }

        // If recognizer delivered a cumulative string that already includes committedParts, absorb cleanly
        if !committedParts.isEmpty {
            let joinedCommitted = committedParts.joined(separator: " ")
            if Self.normalizedPrefixMatch(full: trimmed, prefix: joinedCommitted) {
                committedParts.removeAll()
                activeText = trimmed
                activeStartTs = firstSegmentTimestamp
                activeEndTs = lastSegmentEndTimestamp
                if let observedAt { lastObservedAt = observedAt }
                if isFinal {
                    commitActiveIfNeeded()
                }
                return fullTranscript
            }
            if activeText.isEmpty,
               let lastCommitted = committedParts.last,
               Self.normalizedEquals(lastCommitted, trimmed)
            {
                if let observedAt { lastObservedAt = observedAt }
                return fullTranscript
            }
        }

        let pauseGapSec: TimeInterval? = {
            guard let observedAt, let prevObs = lastObservedAt, observedAt >= prevObs else { return nil }
            return observedAt - prevObs
        }()

        if !activeText.isEmpty && shouldCommitPreviousBeforeApplying(
            previous: activeText,
            prevStart: activeStartTs,
            prevEnd: activeEndTs,
            incoming: trimmed,
            incomingStart: firstSegmentTimestamp,
            incomingEnd: lastSegmentEndTimestamp,
            isFinal: isFinal,
            pauseGapSec: pauseGapSec
        ) {
            commitActiveIfNeeded()
        }

        activeText = trimmed
        if let firstSegmentTimestamp, firstSegmentTimestamp > 0 || activeStartTs == nil {
            if let existingStart = activeStartTs, existingStart > 0, firstSegmentTimestamp > 0 {
                activeStartTs = min(existingStart, firstSegmentTimestamp)
            } else {
                activeStartTs = firstSegmentTimestamp
            }
        }
        if let lastSegmentEndTimestamp, lastSegmentEndTimestamp > 0 {
            activeEndTs = max(activeEndTs ?? 0, lastSegmentEndTimestamp)
        }
        if let observedAt {
            lastObservedAt = observedAt
        }

        if isFinal {
            commitActiveIfNeeded()
        }
        return fullTranscript
    }

    private mutating func appendCommittedDeduplicated(_ candidate: String) {
        if let last = committedParts.last {
            if Self.normalizedEquals(last, candidate) {
                return
            }
            if Self.normalizedPrefixMatch(full: candidate, prefix: last) {
                committedParts[committedParts.count - 1] = candidate
                return
            }
        }
        committedParts.append(candidate)
    }

    private func shouldCommitPreviousBeforeApplying(
        previous: String,
        prevStart: TimeInterval?,
        prevEnd: TimeInterval?,
        incoming: String,
        incomingStart: TimeInterval?,
        incomingEnd: TimeInterval?,
        isFinal: Bool,
        pauseGapSec: TimeInterval?
    ) -> Bool {
        // 0. If incoming cumulatively extends (or equals) previous, it is the SAME growing utterance.
        if Self.normalizedPrefixMatch(full: incoming, prefix: previous) {
            return false
        }

        let prevWords = Self.normalizedWords(previous)
        let newWords = Self.normalizedWords(incoming)
        guard !prevWords.isEmpty, !newWords.isEmpty else {
            return false
        }

        // 1a. Forward stream-timestamp jump: incoming's first segment starts at/after previous ended.
        if let pStart = prevStart,
           let pEnd = prevEnd,
           let iStart = incomingStart,
           (pEnd - pStart) >= 0.18,
           iStart >= (pEnd - 0.12),
           iStart > (pStart + 0.30)
        {
            return true
        }

        // 1b. Backward segment-clock reset: recognizer reset segment timestamps near 0 for a new utterance.
        if let pEnd = prevEnd,
           pEnd >= 0.65,
           let iEnd = incomingEnd,
           iEnd > 0,
           iEnd < (pEnd - 0.40)
        {
            return true
        }
        if let pEnd = prevEnd,
           pEnd >= 0.65,
           let iStart = incomingStart,
           iStart == 0,
           (incomingEnd ?? 0) == 0,
           !isFinal
        {
            let sharedPrefix = Self.commonPrefixWordCount(prevWords, newWords)
            if !(sharedPrefix >= prevWords.count - 1 && newWords.count >= prevWords.count - 1) {
                return true
            }
        }

        // 2. Utterance word-count collapse:
        //    In continuous speech, ASR only revises the tail (at most N -> N-1 words for compound merges).
        //    Dropping >= 2 words (e.g. "This is sentence one." [4] -> "This" [1], or "Check the logs" [3] -> "Restart" [1])
        //    is an utterance-window reset, even when both sentences start with the same word!
        if prevWords.count >= 3 && newWords.count <= prevWords.count - 2 {
            return true
        }

        // 3. Preserve normal in-utterance ASR tail revisions (no inter-sentence pause):
        //    e.g. "first check the surfer" -> "first check the server", or "test won" -> "test one" on isFinal.
        let sharedPrefix = Self.commonPrefixWordCount(prevWords, newWords)
        let sharedSuffix = Self.commonSuffixWordCount(prevWords, newWords)
        let hadPause = (pauseGapSec ?? 0) >= 0.45 && !isFinal

        if !hadPause {
            if prevWords.count == 1 {
                return false
            }
            if sharedPrefix >= prevWords.count - 1 && newWords.count >= prevWords.count - 1 {
                return false
            }
            if prevWords.count == 2 && newWords.count == 2 && (sharedPrefix >= 1 || sharedSuffix >= 1) {
                return false
            }
        }

        // 4. Live non-final partial arrived after >= 450 ms of silence without extending `previous`:
        //    even for 1- or 2-word sentences ("Test one" -> pause -> "Test two", "Yes" -> pause -> "Ship it"),
        //    a post-pause partial that doesn't extend `previous` means new speech reset the window.
        if hadPause {
            return true
        }

        // 5. Lexical replacement with disjoint content words (handles zero-timestamp partials without wall-clock).
        if prevWords.count >= 2 {
            let prevContent = Set(prevWords.filter { $0.count >= 3 && !Self.stopWords.contains($0) })
            let newContent = Set(newWords.filter { $0.count >= 3 && !Self.stopWords.contains($0) })
            if !prevContent.isEmpty && !newContent.isEmpty && prevContent.isDisjoint(with: newContent) && sharedPrefix == 0 {
                return true
            }
            if Set(prevWords).isDisjoint(with: Set(newWords)) {
                return true
            }
        }

        return false
    }

    private static func commonPrefixWordCount(_ a: [String], _ b: [String]) -> Int {
        let limit = min(a.count, b.count)
        var n = 0
        while n < limit && a[n] == b[n] {
            n += 1
        }
        return n
    }

    private static func commonSuffixWordCount(_ a: [String], _ b: [String]) -> Int {
        let limit = min(a.count, b.count)
        var n = 0
        while n < limit && a[a.count - 1 - n] == b[b.count - 1 - n] {
            n += 1
        }
        return n
    }

    private static func normalizedWords(_ s: String) -> [String] {
        s.lowercased()
            .split(whereSeparator: { !$0.isLetter && !$0.isNumber && $0 != "'" })
            .map(String.init)
            .filter { !$0.isEmpty }
    }

    private static func normalizedEquals(_ a: String, _ b: String) -> Bool {
        normalizedWords(a) == normalizedWords(b)
    }

    private static func normalizedPrefixMatch(full: String, prefix: String) -> Bool {
        let fw = normalizedWords(full)
        let pw = normalizedWords(prefix)
        guard !pw.isEmpty, fw.count >= pw.count else { return false }
        return Array(fw.prefix(pw.count)) == pw
    }
}

/// Zero-download Day-0 iOS Speech wrapper (`#15073`) strictly locked to on-device
/// execution (`supportsOnDeviceRecognition == true` AND `requiresOnDeviceRecognition = true`).
/// Hard-refuses whenever on-device recognition is unavailable so zero audio ever leaves
/// the iPhone to Apple servers.
final class AppleOnDeviceSpeechBootstrap: @unchecked Sendable {
    private let lock = NSLock()
    private var liveRecognizer: SFSpeechRecognizer?
    private var liveRequest: SFSpeechAudioBufferRecognitionRequest?
    private var liveTask: SFSpeechRecognitionTask?
    private var liveContextualStrings: [String] = []
    private var liveOnPartial: (@Sendable (String) -> Void)?
    private var liveGeneration: UInt64 = 0
    private var taskSegmentId: UInt64 = 0
    private var accumulator = AppleSpeechUtteranceAccumulator()
    private var closingRequested: Bool = false
    private var finalWaiters: [CheckedContinuation<String, Error>] = []
    private var liveFinished: Bool = false
    private var liveError: Error?

    static func normalizedLocale(from languageCode: String?) -> Locale {
        let trimmed = (languageCode ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty || trimmed.lowercased() == "auto" || trimmed.lowercased() == "en" {
            return Locale(identifier: "en-US")
        }
        return Locale(identifier: trimmed)
    }

    static func isAvailable(languageCode: String? = nil) -> Bool {
        #if targetEnvironment(simulator)
        if ProcessInfo.processInfo.environment["PSIONIC_ENABLE_SIM_APPLE_SPEECH"] != "1" {
            return false
        }
        #endif
        let auth = SFSpeechRecognizer.authorizationStatus()
        if auth == .denied || auth == .restricted {
            return false
        }
        let locale = normalizedLocale(from: languageCode)
        guard let recognizer = SFSpeechRecognizer(locale: locale) else {
            return false
        }
        return recognizer.isAvailable && recognizer.supportsOnDeviceRecognition
    }

    static func requestAuthorizationIfNeeded() async -> Bool {
        let current = SFSpeechRecognizer.authorizationStatus()
        switch current {
        case .authorized:
            return true
        case .denied, .restricted:
            return false
        case .notDetermined:
            return await withCheckedContinuation { cont in
                SFSpeechRecognizer.requestAuthorization { status in
                    cont.resume(returning: status == .authorized)
                }
            }
        @unknown default:
            return false
        }
    }

    private static func makeStrictOnDeviceRecognizer(languageCode: String?) throws -> SFSpeechRecognizer {
        let locale = normalizedLocale(from: languageCode)
        guard let recognizer = SFSpeechRecognizer(locale: locale) else {
            throw AppleSpeechBootstrapError.recognizerUnavailable(locale.identifier)
        }
        guard recognizer.supportsOnDeviceRecognition else {
            throw AppleSpeechBootstrapError.onDeviceRecognitionUnsupported(locale.identifier)
        }
        guard recognizer.isAvailable else {
            throw AppleSpeechBootstrapError.recognizerUnavailable(locale.identifier)
        }
        return recognizer
    }

    // MARK: - Live Buffer Recognition (`SFSpeechAudioBufferRecognitionRequest`)

    func startLiveSession(
        languageCode: String?,
        contextualStrings: [String],
        onPartial: @escaping @Sendable (String) -> Void
    ) async throws {
        let authorized = await Self.requestAuthorizationIfNeeded()
        guard authorized else {
            throw AppleSpeechBootstrapError.permissionDenied
        }
        let recognizer = try Self.makeStrictOnDeviceRecognizer(languageCode: languageCode)
        cancel()

        lock.lock()
        liveGeneration &+= 1
        let gen = liveGeneration
        liveRecognizer = recognizer
        liveContextualStrings = Array(contextualStrings.prefix(100))
        liveOnPartial = onPartial
        accumulator.reset()
        closingRequested = false
        liveFinished = false
        liveError = nil
        finalWaiters.removeAll()
        startNewTaskSegmentLocked(generation: gen)
        lock.unlock()
    }

    private func startNewTaskSegmentLocked(generation: UInt64) {
        guard let recognizer = liveRecognizer, liveGeneration == generation, !liveFinished else { return }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        request.taskHint = .dictation
        if !liveContextualStrings.isEmpty {
            request.contextualStrings = liveContextualStrings
        }

        taskSegmentId &+= 1
        let segId = taskSegmentId
        liveRequest = request
        let partialCb = liveOnPartial

        liveTask = recognizer.recognitionTask(with: request) { [weak self] result, error in
            guard let self else { return }
            var callbacksToResume: [CheckedContinuation<String, Error>] = []
            var resolvedText = ""
            var resolvedErr: Error?
            var emitPartial: String?

            self.lock.lock()
            guard self.liveGeneration == generation, self.taskSegmentId == segId, !self.liveFinished else {
                self.lock.unlock()
                return
            }

            if let result {
                let raw = result.bestTranscription.formattedString
                let segs = result.bestTranscription.segments
                let firstTs = segs.first?.timestamp
                let lastEndTs = segs.last.map { $0.timestamp + $0.duration }
                let combined = self.accumulator.observe(
                    formattedString: raw,
                    firstSegmentTimestamp: firstTs,
                    lastSegmentEndTimestamp: lastEndTs,
                    isFinal: result.isFinal,
                    observedAt: ProcessInfo.processInfo.systemUptime
                )
                emitPartial = combined

                if result.isFinal {
                    if self.closingRequested {
                        self.liveFinished = true
                        resolvedText = combined
                        callbacksToResume = self.finalWaiters
                        self.finalWaiters.removeAll()
                    } else {
                        // Pause finalized this underlying SFSpeechRecognitionTask while user is still speaking:
                        // bank all sentences so far and seamlessly spin up the next buffer request!
                        self.liveRequest?.endAudio()
                        self.liveTask = nil
                        self.liveRequest = nil
                        self.startNewTaskSegmentLocked(generation: generation)
                    }
                }
            }

            if let error, !self.liveFinished {
                self.accumulator.commitActiveIfNeeded()
                let banked = self.accumulator.fullTranscript
                if !self.closingRequested {
                    // Underlying recognizer timed out on silence mid-recording: rotate cleanly without dropping prior sentences!
                    self.liveRequest?.endAudio()
                    self.liveTask = nil
                    self.liveRequest = nil
                    self.startNewTaskSegmentLocked(generation: generation)
                } else {
                    self.liveFinished = true
                    if !banked.isEmpty {
                        resolvedText = banked
                    } else {
                        self.liveError = error
                        resolvedErr = error
                    }
                    callbacksToResume = self.finalWaiters
                    self.finalWaiters.removeAll()
                }
            }
            self.lock.unlock()

            if let emitPartial, let partialCb {
                partialCb(emitPartial)
            }
            for waiter in callbacksToResume {
                if let resolvedErr {
                    waiter.resume(throwing: resolvedErr)
                } else {
                    waiter.resume(returning: resolvedText)
                }
            }
        }
    }

    func appendAudioBuffer(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        let req = liveRequest
        lock.unlock()
        req?.append(buffer)
    }

    func finishLiveSession(timeoutMs: UInt64 = 1_800) async throws -> String {
        lock.lock()
        closingRequested = true
        guard let req = liveRequest else {
            accumulator.commitActiveIfNeeded()
            let fallback = accumulator.fullTranscript
            lock.unlock()
            cancel()
            return fallback
        }
        req.endAudio()
        if liveFinished {
            accumulator.commitActiveIfNeeded()
            let text = accumulator.fullTranscript
            let err = liveError
            lock.unlock()
            cancel()
            if let err, text.isEmpty {
                throw err
            }
            return text
        }
        lock.unlock()

        let timeoutTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: timeoutMs * 1_000_000)
            self?.forceResolveTimeout()
        }
        defer {
            timeoutTask.cancel()
            cancel()
        }

        return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<String, Error>) in
            self.lock.lock()
            if self.liveFinished {
                self.accumulator.commitActiveIfNeeded()
                let text = self.accumulator.fullTranscript
                let err = self.liveError
                self.lock.unlock()
                if let err, text.isEmpty {
                    cont.resume(throwing: err)
                } else {
                    cont.resume(returning: text)
                }
            } else {
                self.finalWaiters.append(cont)
                self.lock.unlock()
            }
        }
    }

    private func forceResolveTimeout() {
        var waiters: [CheckedContinuation<String, Error>] = []
        var text = ""
        lock.lock()
        if !liveFinished {
            liveFinished = true
            accumulator.commitActiveIfNeeded()
            text = accumulator.fullTranscript
            waiters = finalWaiters
            finalWaiters.removeAll()
        }
        lock.unlock()
        for w in waiters {
            w.resume(returning: text)
        }
    }

    func cancel() {
        var waiters: [CheckedContinuation<String, Error>] = []
        lock.lock()
        liveGeneration &+= 1
        let req = liveRequest
        let task = liveTask
        liveRequest = nil
        liveTask = nil
        liveRecognizer = nil
        liveContextualStrings = []
        liveOnPartial = nil
        accumulator.reset()
        closingRequested = false
        liveFinished = true
        liveError = nil
        waiters = finalWaiters
        finalWaiters.removeAll()
        lock.unlock()

        req?.endAudio()
        task?.cancel()
        for w in waiters {
            w.resume(returning: "")
        }
    }

    // MARK: - Deterministic WAV Fixture Recognition (`SFSpeechURLRecognitionRequest`)

    func transcribeAudioFile(
        url: URL,
        languageCode: String?,
        contextualStrings: [String]
    ) async throws -> String {
        let authorized = await Self.requestAuthorizationIfNeeded()
        guard authorized else {
            throw AppleSpeechBootstrapError.permissionDenied
        }
        let recognizer = try Self.makeStrictOnDeviceRecognizer(languageCode: languageCode)
        let request = SFSpeechURLRecognitionRequest(url: url)
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        request.taskHint = .dictation
        if !contextualStrings.isEmpty {
            request.contextualStrings = Array(contextualStrings.prefix(100))
        }

        return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<String, Error>) in
            let settledLock = NSLock()
            var settled = false
            var fileAcc = AppleSpeechUtteranceAccumulator()

            _ = recognizer.recognitionTask(with: request) { result, error in
                settledLock.lock()
                if settled {
                    settledLock.unlock()
                    return
                }
                if let result {
                    let segs = result.bestTranscription.segments
                    let combined = fileAcc.observe(
                        formattedString: result.bestTranscription.formattedString,
                        firstSegmentTimestamp: segs.first?.timestamp,
                        lastSegmentEndTimestamp: segs.last.map { $0.timestamp + $0.duration },
                        isFinal: result.isFinal
                    )
                    if result.isFinal {
                        settled = true
                        settledLock.unlock()
                        cont.resume(returning: combined)
                        return
                    }
                }
                if let error {
                    settled = true
                    fileAcc.commitActiveIfNeeded()
                    let fallback = fileAcc.fullTranscript
                    settledLock.unlock()
                    if !fallback.isEmpty {
                        cont.resume(returning: fallback)
                    } else {
                        cont.resume(throwing: AppleSpeechBootstrapError.recognitionFailed(error.localizedDescription))
                    }
                    return
                }
                settledLock.unlock()
            }
        }
    }
}
