import Foundation
import UIKit

/// Thread-safe native Swift coordinator around `pmc_qwen3` (Metal Q8_0 GGUF Qwen3 engine).
///
/// Discovers bundled `zeratul-edge.gguf` inside `Bundle.main` (staged at build/release time),
/// mmaps weights read-only (`PROT_READ, MAP_PRIVATE`), compiles Metal Q8_0 shaders on a
/// background queue while publishing live load progress, drains GPU work cleanly on
/// `willResignActive` (`0` `0xdead10cc` kills), and streams live tokens + `<think>` reasoning.
final class OnDeviceQwen3Host: @unchecked Sendable {
    static let shared = OnDeviceQwen3Host()

    struct ModelInfo: Equatable {
        let modelName: String
        let deviceName: String
        let fileBytes: Int64
        let kvBytes: Int64
        let maxCtx: Int32
        let nLayers: Int32
        let vocabSize: Int32
        let metalActive: Bool
    }

    struct GenerationResult {
        let text: String
        let reasoning: String
        let promptTokens: Int
        let generatedTokens: Int
        let ttftMs: Double
        let totalMs: Double
        let tokensPerSecond: Double
        let modelName: String
        let deviceName: String
        let aborted: Bool
    }

    private let stateLock = NSLock()
    private let inferQueue = DispatchQueue(label: "com.openagents.psionic.qwen3.metal", qos: .userInitiated)
    private var ctx: OpaquePointer?
    private var cachedInfo: ModelInfo?
    private var isLoading: Bool = false
    private var lastLoadError: String?
    private var lifecycleObservers: [NSObjectProtocol] = []

    init() {
        let nc = NotificationCenter.default
        let resignObs = nc.addObserver(
            forName: UIApplication.willResignActiveNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            self?.suspendGpuForBackground()
        }
        let activeObs = nc.addObserver(
            forName: UIApplication.didBecomeActiveNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            self?.resumeGpuAfterForeground()
        }
        lifecycleObservers = [resignObs, activeObs]
    }

    deinit {
        for obs in lifecycleObservers {
            NotificationCenter.default.removeObserver(obs)
        }
        unload()
    }

    /// Resolves the bundled or locally staged `zeratul-edge.gguf` model pack.
    static func bundledModelURL() -> URL? {
        if let res = Bundle.main.url(forResource: "zeratul-edge", withExtension: "gguf"),
           FileManager.default.fileExists(atPath: res.path)
        {
            return res
        }
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        if let cached = appSupport?
            .appendingPathComponent("PsionicEdgeModels", isDirectory: true)
            .appendingPathComponent("zeratul-edge.gguf"),
           FileManager.default.fileExists(atPath: cached.path)
        {
            return cached
        }
        return nil
    }

    var isBundledModelPresent: Bool {
        Self.bundledModelURL() != nil
    }

    var isLoaded: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return ctx != nil
    }

    var info: ModelInfo? {
        stateLock.lock()
        defer { stateLock.unlock() }
        return cachedInfo
    }

    var lastError: String? {
        stateLock.lock()
        defer { stateLock.unlock() }
        return lastLoadError
    }

    func suspendGpuForBackground() {
        stateLock.lock()
        let c = ctx
        stateLock.unlock()
        if let c {
            pmc_qwen3_suspend_gpu(c)
        }
    }

    func resumeGpuAfterForeground() {
        stateLock.lock()
        let c = ctx
        stateLock.unlock()
        if let c {
            pmc_qwen3_resume_gpu(c)
        }
    }

    func requestAbort() {
        stateLock.lock()
        let c = ctx
        stateLock.unlock()
        if let c {
            pmc_qwen3_request_abort(c)
        }
    }

    func unload() {
        inferQueue.sync {
            self.stateLock.lock()
            let c = self.ctx
            self.ctx = nil
            self.cachedInfo = nil
            self.stateLock.unlock()
            if let c {
                pmc_qwen3_free(c)
            }
        }
    }

    /// Loads the bundled Qwen3-0.6B-Q8_0 model into read-only mmap + Metal GPU compute pipelines.
    func ensureLoaded(
        onProgress: (@Sendable (String, Int) -> Void)? = nil
    ) async -> Result<ModelInfo, Error> {
        stateLock.lock()
        if let info = cachedInfo, ctx != nil {
            stateLock.unlock()
            return .success(info)
        }
        stateLock.unlock()

        guard let modelUrl = Self.bundledModelURL() else {
            let err = NSError(
                domain: "PsionicQwen3",
                code: 404,
                userInfo: [NSLocalizedDescriptionKey: "Bundled zeratul-edge.gguf missing from app bundle."]
            )
            return .failure(err)
        }

        // Dynamic Jetsam-aware context window so even 4 GB RAM iPhones stay well below Jetsam kill.
        let jetsamBytes = coalesce_edge_sample_available_jetsam_bytes()
        let jetsamMb = jetsamBytes / (1024 * 1024)
        let maxCtx: Int32 = jetsamMb >= 1200 ? 2048 : (jetsamMb >= 700 ? 1024 : 512)

        return await withCheckedContinuation { cont in
            inferQueue.async {
                self.stateLock.lock()
                if let existing = self.cachedInfo, self.ctx != nil {
                    self.stateLock.unlock()
                    cont.resume(returning: .success(existing))
                    return
                }
                self.isLoading = true
                self.lastLoadError = nil
                self.stateLock.unlock()

                final class ProgressBox {
                    let fn: (@Sendable (String, Int) -> Void)?
                    init(_ fn: (@Sendable (String, Int) -> Void)?) { self.fn = fn }
                }
                let pbox = ProgressBox(onProgress)
                let pboxPtr = Unmanaged.passRetained(pbox).toOpaque()
                defer { Unmanaged<ProgressBox>.fromOpaque(pboxPtr).release() }

                let cProgress: pmc_qwen3_progress_cb = { stagePtr, pct, ud in
                    guard let ud, let stagePtr else { return }
                    let box = Unmanaged<ProgressBox>.fromOpaque(ud).takeUnretainedValue()
                    let stage = String(cString: stagePtr)
                    box.fn?(stage, Int(pct))
                }

                var errBuf = [CChar](repeating: 0, count: 256)
                let loadedCtx: OpaquePointer? = modelUrl.path.withCString { cPath in
                    pmc_qwen3_load(cPath, maxCtx, cProgress, pboxPtr, &errBuf, errBuf.count)
                }

                guard let loadedCtx else {
                    let errMsg = String(cString: errBuf)
                    self.stateLock.lock()
                    self.isLoading = false
                    self.lastLoadError = errMsg.isEmpty ? "Failed to initialize Qwen3 Metal runtime" : errMsg
                    self.stateLock.unlock()
                    cont.resume(returning: .failure(NSError(
                        domain: "PsionicQwen3",
                        code: 500,
                        userInfo: [NSLocalizedDescriptionKey: self.lastLoadError ?? "Failed to load model"]
                    )))
                    return
                }

                var rawInfo = pmc_qwen3_info_t()
                pmc_qwen3_get_info(loadedCtx, &rawInfo)
                let modelName = withUnsafePointer(to: &rawInfo.model_name) {
                    $0.withMemoryRebound(to: CChar.self, capacity: 128) { String(cString: $0) }
                }
                let deviceName = withUnsafePointer(to: &rawInfo.device_name) {
                    $0.withMemoryRebound(to: CChar.self, capacity: 128) { String(cString: $0) }
                }
                let info = ModelInfo(
                    modelName: modelName.isEmpty ? "Qwen3-1.7B-Q4_0" : modelName,
                    deviceName: deviceName.isEmpty ? "Apple Metal GPU" : deviceName,
                    fileBytes: rawInfo.file_bytes,
                    kvBytes: rawInfo.kv_bytes,
                    maxCtx: rawInfo.max_ctx,
                    nLayers: rawInfo.n_layers,
                    vocabSize: rawInfo.vocab_size,
                    metalActive: rawInfo.metal_active
                )

                self.stateLock.lock()
                self.ctx = loadedCtx
                self.cachedInfo = info
                self.isLoading = false
                self.stateLock.unlock()
                cont.resume(returning: .success(info))
            }
        }
    }

    /// Formats multi-turn ChatML and streams tokens live from the bundled Metal Qwen3 model.
    func generateTurn(
        systemPrompt: String,
        history: [(role: String, content: String)],
        userPrompt: String,
        enableThinking: Bool = false,
        maxTokens: Int32 = 384,
        temperature: Float = 0.6,
        onLoadProgress: (@Sendable (String, Int) -> Void)? = nil,
        onToken: @escaping @Sendable (String, Bool) -> Void
    ) async -> Result<GenerationResult, Error> {
        var chatml = "<|im_start|>system\n\(systemPrompt)<|im_end|>\n"
        for turn in history.suffix(10) {
            let clipped = String(turn.content.prefix(1200))
            chatml += "<|im_start|>\(turn.role)\n\(clipped)<|im_end|>\n"
        }
        chatml += "<|im_start|>user\n\(userPrompt)<|im_end|>\n"
        if enableThinking {
            chatml += "<|im_start|>assistant\n<think>\n"
        } else {
            chatml += "<|im_start|>assistant\n<think>\n\n</think>\n\n"
        }
        return await generateChatML(
            chatml: chatml,
            enableThinking: enableThinking,
            maxTokens: maxTokens,
            temperature: temperature,
            onLoadProgress: onLoadProgress,
            onToken: onToken
        )
    }

    /// Streams tokens from a pre-formatted ChatML prompt (used by the multi-round `<tool_call>` Zeratul loop).
    func generateChatML(
        chatml: String,
        enableThinking: Bool = false,
        maxTokens: Int32 = 384,
        temperature: Float = 0.3,
        onLoadProgress: (@Sendable (String, Int) -> Void)? = nil,
        onToken: @escaping @Sendable (String, Bool) -> Void
    ) async -> Result<GenerationResult, Error> {
        let loadRes = await ensureLoaded(onProgress: onLoadProgress)
        let modelInfo: ModelInfo
        switch loadRes {
        case .success(let info):
            modelInfo = info
        case .failure(let err):
            return .failure(err)
        }

        return await withCheckedContinuation { cont in
            inferQueue.async {
                self.stateLock.lock()
                let activeCtx = self.ctx
                self.stateLock.unlock()
                guard let activeCtx else {
                    cont.resume(returning: .failure(NSError(
                        domain: "PsionicQwen3",
                        code: 503,
                        userInfo: [NSLocalizedDescriptionKey: "On-device Qwen3 model unloaded"]
                    )))
                    return
                }

                final class StreamCollector {
                    var answer: String = ""
                    var reasoning: String = ""
                    let cb: @Sendable (String, Bool) -> Void
                    init(_ cb: @escaping @Sendable (String, Bool) -> Void) { self.cb = cb }
                }
                let collector = StreamCollector(onToken)
                let colPtr = Unmanaged.passRetained(collector).toOpaque()
                defer { Unmanaged<StreamCollector>.fromOpaque(colPtr).release() }

                let cTokCb: pmc_qwen3_token_cb = { piecePtr, isThinking, ud in
                    guard let piecePtr, let ud else { return true }
                    let col = Unmanaged<StreamCollector>.fromOpaque(ud).takeUnretainedValue()
                    let s = String(cString: piecePtr)
                    if isThinking {
                        col.reasoning += s
                    } else {
                        col.answer += s
                    }
                    col.cb(s, isThinking)
                    return true
                }

                var opts = pmc_qwen3_gen_opts_t(
                    max_tokens: maxTokens,
                    temperature: temperature,
                    top_p: 0.9,
                    repeat_penalty: 1.08,
                    enable_thinking: enableThinking
                )
                var stats = pmc_qwen3_gen_stats_t()
                var errBuf = [CChar](repeating: 0, count: 256)

                let ok: Bool = chatml.withCString { cPrompt in
                    pmc_qwen3_generate_chatml(
                        activeCtx,
                        cPrompt,
                        &opts,
                        cTokCb,
                        colPtr,
                        &stats,
                        &errBuf,
                        errBuf.count
                    )
                }

                if !ok {
                    let msg = String(cString: errBuf)
                    cont.resume(returning: .failure(NSError(
                        domain: "PsionicQwen3",
                        code: 500,
                        userInfo: [NSLocalizedDescriptionKey: msg.isEmpty ? "On-device generation failed" : msg]
                    )))
                    return
                }

                let res = GenerationResult(
                    text: collector.answer.trimmingCharacters(in: .whitespacesAndNewlines),
                    reasoning: collector.reasoning.trimmingCharacters(in: .whitespacesAndNewlines),
                    promptTokens: Int(stats.prompt_tokens),
                    generatedTokens: Int(stats.generated_tokens),
                    ttftMs: stats.ttft_ms,
                    totalMs: stats.total_ms,
                    tokensPerSecond: stats.tokens_per_sec,
                    modelName: modelInfo.modelName,
                    deviceName: modelInfo.deviceName,
                    aborted: stats.aborted
                )
                cont.resume(returning: .success(res))
            }
        }
    }
}
