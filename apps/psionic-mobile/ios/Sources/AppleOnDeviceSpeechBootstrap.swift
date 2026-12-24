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

/// Zero-download Day-0 iOS Speech wrapper (`#15073`) strictly locked to on-device
/// execution (`supportsOnDeviceRecognition == true` AND `requiresOnDeviceRecognition = true`).
/// Hard-refuses whenever on-device recognition is unavailable so zero audio ever leaves
/// the iPhone to Apple servers.
final class AppleOnDeviceSpeechBootstrap: @unchecked Sendable {
    private let lock = NSLock()
    private var liveRecognizer: SFSpeechRecognizer?
    private var liveRequest: SFSpeechAudioBufferRecognitionRequest?
    private var liveTask: SFSpeechRecognitionTask?
    private var latestPartialText: String = ""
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

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        if !contextualStrings.isEmpty {
            request.contextualStrings = Array(contextualStrings.prefix(100))
        }

        lock.lock()
        liveRecognizer = recognizer
        liveRequest = request
        latestPartialText = ""
        liveFinished = false
        liveError = nil
        finalWaiters.removeAll()

        liveTask = recognizer.recognitionTask(with: request) { [weak self] result, error in
            guard let self else { return }
            var callbacksToResume: [CheckedContinuation<String, Error>] = []
            var resolvedText = ""
            var resolvedErr: Error?
            var emitPartial: String?

            self.lock.lock()
            if let result {
                let text = result.bestTranscription.formattedString
                self.latestPartialText = text
                emitPartial = text
                if result.isFinal {
                    self.liveFinished = true
                    resolvedText = text
                    callbacksToResume = self.finalWaiters
                    self.finalWaiters.removeAll()
                }
            }
            if let error, !self.liveFinished {
                self.liveFinished = true
                if !self.latestPartialText.isEmpty {
                    resolvedText = self.latestPartialText
                } else {
                    self.liveError = error
                    resolvedErr = error
                }
                callbacksToResume = self.finalWaiters
                self.finalWaiters.removeAll()
            }
            self.lock.unlock()

            if let emitPartial {
                onPartial(emitPartial)
            }
            for waiter in callbacksToResume {
                if let resolvedErr {
                    waiter.resume(throwing: resolvedErr)
                } else {
                    waiter.resume(returning: resolvedText)
                }
            }
        }
        lock.unlock()
    }

    func appendAudioBuffer(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        let req = liveRequest
        lock.unlock()
        req?.append(buffer)
    }

    func finishLiveSession(timeoutMs: UInt64 = 1_800) async throws -> String {
        lock.lock()
        guard let req = liveRequest else {
            let fallback = latestPartialText
            lock.unlock()
            return fallback
        }
        req.endAudio()
        if liveFinished {
            let text = latestPartialText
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
                let text = self.latestPartialText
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
            text = latestPartialText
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
        let req = liveRequest
        let task = liveTask
        liveRequest = nil
        liveTask = nil
        liveRecognizer = nil
        latestPartialText = ""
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
        request.shouldReportPartialResults = false
        if !contextualStrings.isEmpty {
            request.contextualStrings = Array(contextualStrings.prefix(100))
        }

        return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<String, Error>) in
            let settledLock = NSLock()
            var settled = false
            var bestText = ""

            _ = recognizer.recognitionTask(with: request) { result, error in
                settledLock.lock()
                if settled {
                    settledLock.unlock()
                    return
                }
                if let result {
                    bestText = result.bestTranscription.formattedString
                    if result.isFinal {
                        settled = true
                        settledLock.unlock()
                        cont.resume(returning: bestText)
                        return
                    }
                }
                if let error {
                    settled = true
                    let fallback = bestText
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
