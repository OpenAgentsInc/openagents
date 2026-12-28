import UIKit
import WebKit
import XCTest
@testable import PsionicMobile

final class VoiceWavesV2ToV4Tests: XCTestCase {
    func testWaveV2Pq8PinsChunkDigestsHeadroomAndRtfDowngrade() {
        XCTAssertTrue(
            pmc_voice_admit_model_pin(
                "psionic-parakeet-tdt-110m-q8",
                "6f85c0e80b10be76b7762e4bc5a670cf6ff17f0b3281c2db298129ed11bb3b66",
                122_847_232
            )
        )
        XCTAssertTrue(
            pmc_voice_admit_model_pin(
                "psionic-parakeet-tdt-0.6b-v3-q8",
                "69f988655dcbe6e20f69754d3b0b4b83ac1980478669fdac303ca14bcc135cc1",
                670_416_896
            )
        )
        XCTAssertTrue(
            pmc_voice_admit_model_pin(
                "psionic-nemotron-streaming-en-q8",
                "65c7bcc5bfebb7a48161fd6c5cbedc1eb70d5d47f0658f8c136c78d2f6b598b9",
                658_898_944
            )
        )
        XCTAssertEqual(pmc_voice_chunk_64m_count("psionic-parakeet-tdt-110m-q8"), 2)
        XCTAssertTrue(
            pmc_voice_admit_chunk_64m(
                "psionic-parakeet-tdt-110m-q8",
                0,
                "f46f17a1da211bf984e1b0d351e9a6b299462925d2a4ae29f54b262d0a6cee15"
            )
        )
        XCTAssertFalse(
            pmc_voice_admit_pack_headroom("psionic-parakeet-tdt-0.6b-v3-q8", 1_199_999_999, 250_000_000, 450_000_000)
        )
        XCTAssertTrue(
            pmc_voice_admit_pack_headroom("psionic-parakeet-tdt-0.6b-v3-q8", 1_500_000_000, 250_000_000, 450_000_000)
        )
        XCTAssertTrue(pmc_voice_is_parakeet_25_lang("de"))
        XCTAssertFalse(pmc_voice_is_parakeet_25_lang("ja"))
        XCTAssertTrue(pmc_voice_recommend_downgrade_110m("psionic-parakeet-tdt-0.6b-v3-q8", 510, 520, 530, 490, 550))
        XCTAssertTrue(pmc_voice_recommend_downgrade_110m("psionic-whisper-small-q5_1", 510, 520, 530, 490, 550))
        XCTAssertTrue(pmc_voice_recommend_downgrade_110m("apple-speech-ondevice", 510, 520, 530, 490, 550))
        XCTAssertFalse(pmc_voice_recommend_downgrade_110m("psionic-parakeet-tdt-110m-q8", 900, 900, 900, 900, 900))
        let cycle = PureGpuZeratulViewController.voiceModelCycleOrder(appleSpeechAvailable: true)
        XCTAssertEqual(cycle.count, 6)
        XCTAssertTrue(cycle.contains("psionic-parakeet-tdt-110m-q8"))
        XCTAssertTrue(cycle.contains("psionic-parakeet-tdt-0.6b-v3-q8"))
        XCTAssertTrue(cycle.contains("psionic-whisper-small-q5_1"))
        XCTAssertTrue(cycle.contains("psionic-nemotron-streaming-en-q8"))
    }

    func testWaveV3RewriteSplitRemoteOriginGateLearnerAndQuickEntryUrl() {
        var ts: Int64 = 0, te: Int64 = 0, insS: Int64 = 0, insE: Int64 = 0
        XCTAssertTrue(
            pmc_voice_split_rewrite_this(
                "Update login retry handler rewrite this as a concise commit message",
                &ts, &te, &insS, &insE
            )
        )
        XCTAssertGreaterThan(te, ts)
        XCTAssertGreaterThan(insE, insS)
        XCTAssertFalse(pmc_voice_split_rewrite_this("rewrite this", &ts, &te, &insS, &insE))

        XCTAssertTrue(pmc_voice_admit_remote_asr_url(true, "https://openagents.com/api/v1/audio/transcriptions", ""))
        XCTAssertFalse(pmc_voice_admit_remote_asr_url(false, "https://openagents.com/api/v1/audio/transcriptions", ""))
        XCTAssertFalse(pmc_voice_admit_remote_asr_url(true, "https://api.openai.com/v1/audio/transcriptions", ""))
        XCTAssertFalse(
            PsionicVoiceHost.admitRemoteAsrEndpoint(
                optedIn: true,
                url: "https://api.openai.com/v1/audio/transcriptions#/api/voice/transcribe",
                pairedHostOrigin: "https://api.openai.com/v1/audio/transcriptions#"
            )
        )
        XCTAssertFalse(
            PsionicVoiceHost.admitRemoteAsrEndpoint(
                optedIn: true,
                url: "https://generativelanguage.googleapis.com/api/voice/transcribe",
                pairedHostOrigin: "https://generativelanguage.googleapis.com"
            )
        )
        XCTAssertFalse(
            PsionicVoiceHost.admitRemoteAsrEndpoint(
                optedIn: true,
                url: "https://api.anthropic.com/api/voice/transcribe",
                pairedHostOrigin: "https://api.anthropic.com"
            )
        )
        XCTAssertFalse(pmc_voice_admit_learner_promotion(true, true, 5_000, 2, 8, 8))
        XCTAssertFalse(pmc_voice_admit_learner_promotion(true, false, 5_000, 1, 8, 8))
        XCTAssertTrue(pmc_voice_admit_learner_promotion(true, false, 5_000, 2, 8, 8))

        let parsed = PsionicVoiceQuickEntry.parseVoiceURL(URL(string: "psionic://voice?autostart=1")!)
        XCTAssertTrue(parsed.isVoice && parsed.autostart && !parsed.callMode)
        let callParsed = PsionicVoiceQuickEntry.parseVoiceURL(URL(string: "psionic://voice?mode=call")!)
        XCTAssertTrue(callParsed.isVoice && callParsed.autostart && callParsed.callMode)
    }

    @MainActor
    func testWaveV4VoiceCallPolicyAndPureGpuZeratulCallLifecycle() {
        XCTAssertFalse(pmc_voice_admit_long_press_call_ms(649))
        XCTAssertTrue(pmc_voice_admit_long_press_call_ms(650))
        XCTAssertTrue(pmc_voice_admit_realtime_gateway_url("wss://openagents.com/api/v1/realtime", ""))
        XCTAssertFalse(pmc_voice_admit_realtime_gateway_url("wss://generativelanguage.googleapis.com/ws", ""))
        XCTAssertFalse(
            pmc_voice_admit_realtime_gateway_url(
                "wss://generativelanguage.googleapis.com/api/voice/realtime",
                "wss://generativelanguage.googleapis.com"
            )
        )
        XCTAssertThrowsError(
            try AudioDuplexHost.admitVoiceEndpoint(
                rawUrl: "https://api.anthropic.com/api/voice/realtime",
                pairedCandidateUrls: ["https://api.anthropic.com"]
            )
        )

        var allowTools = true
        var wasted: Int32 = 0
        let specAct = pmc_voice_speculative_prefill_decide(360, 5, true, true, 0, false, &allowTools, &wasted)
        XCTAssertEqual(specAct, 1)
        XCTAssertFalse(allowTools)

        XCTAssertTrue(pmc_voice_barge_cutoff_admit(140, 2, true))
        XCTAssertFalse(pmc_voice_barge_cutoff_admit(250, 2, true))
        XCTAssertTrue(pmc_voice_admit_visual_share_once(true, false, 3, 3))
        XCTAssertFalse(pmc_voice_admit_visual_share_once(true, true, 3, 3))
        XCTAssertTrue(pmc_voice_admit_nemotron_chunk_budget(2560, 24, 1_500_000_000))

        let vc = PureGpuZeratulViewController()
        vc.loadViewIfNeeded()
        vc.view.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        vc.startZeratulVoiceCall(trigger: "menu_voice_call", heldMs: 700)
        XCTAssertTrue(vc.voiceCallOpen)
        XCTAssertEqual(vc.voiceCallPhase, "listening")
        vc.requestZeratulVisualConsent(kind: "screen")
        XCTAssertEqual(vc.voiceCallVisualConsentKind, "screen")
        vc.respondZeratulVisualConsent(shareOnce: true)
        XCTAssertNil(vc.voiceCallVisualConsentKind)
        XCTAssertTrue(vc.voiceCallApprovedConsumed)
        XCTAssertGreaterThan(vc.voiceCallLastVisualPngBytes, 64)
        XCTAssertEqual(vc.voiceCallUserCaption, "Shared screen once")
        vc.endZeratulVoiceCall()
        XCTAssertFalse(vc.voiceCallOpen)
    }

    @MainActor
    func testBargeInBlocksLateSseDeltaAndDoneFromResurrectingSpeakingPhase() {
        let vc = PureGpuZeratulViewController()
        vc.loadViewIfNeeded()
        vc.startZeratulVoiceCall(trigger: "menu_voice_call", heldMs: 700)
        vc.handleDuplexVoiceCallEvent(["type": "final_transcript", "text": "Inspect CoalesceGpuCompositor"])
        XCTAssertEqual(vc.voiceCallPhase, "thinking")
        XCTAssertTrue(vc.voiceCallAwaitingReply)

        // First real SSE Delta transitions to Speaking
        let baseSeq = vc.lastSeq + 10
        vc.applyLogEntries([
            ["seq": baseSeq, "type": "turn_event", "event": ["_tag": "Delta", "text": "Working on it..."]]
        ], isInitialHydration: false)
        XCTAssertEqual(vc.voiceCallPhase, "speaking")
        XCTAssertEqual(vc.voiceCallAssistantCaption, "Working on it...")

        // Mid-reply barge-in cancels Speaking and clears awaitingReply + caption
        vc.handleDuplexVoiceCallEvent(["kind": "barge_in"])
        XCTAssertEqual(vc.voiceCallPhase, "listening")
        XCTAssertEqual(vc.voiceCallAssistantCaption, "")
        XCTAssertFalse(vc.voiceCallAwaitingReply)

        // Late in-flight SSE Delta and Done arriving right after barge-in MUST NOT resurrect Speaking or caption
        vc.applyLogEntries([
            ["seq": baseSeq + 1, "type": "turn_event", "event": ["_tag": "Delta", "text": " stale delta"]],
            ["seq": baseSeq + 2, "type": "turn_event", "event": ["_tag": "Done", "text": "Stale cancelled reply."]]
        ], isInitialHydration: false)
        XCTAssertEqual(vc.voiceCallPhase, "listening")
        XCTAssertEqual(vc.voiceCallAssistantCaption, "")
        XCTAssertFalse(vc.voiceCallAwaitingReply)
        vc.endZeratulVoiceCall()
    }

    func testVocabularySanitizationStripsNewlinesCommentsEnforcesCapsAndClearsEmpty() {
        let oversized = String(repeating: "a", count: 70_000)
        let built = PsionicVoiceHost.buildSanitizedVocabularyTsv(
            customLines: ["#comment line", "Coax\tcokes\n#injected\r\n"],
            repoTerms: [
                "\n#sneakyComment",
                "Psionic\tsionic\0\nbar",
                oversized + "\t" + oversized
            ]
        )
        XCTAssertEqual(built.terms.count, 3)
        XCTAssertFalse(built.tsv.contains("#sneakyComment"))
        XCTAssertEqual(built.tsv.components(separatedBy: "\n").count, 3)
        XCTAssertLessThanOrEqual(built.tsv.utf8.count, 65_536)
        for term in built.terms {
            XCTAssertLessThanOrEqual(term.count, 64)
            XCTAssertFalse(term.hasPrefix("#"))
            XCTAssertFalse(term.contains("\n"))
            XCTAssertFalse(term.contains("\r"))
            XCTAssertFalse(term.contains("\0"))
        }

        // Empty list produces "" and clears native g_raw_vocab_tsv cleanly
        let empty = PsionicVoiceHost.buildSanitizedVocabularyTsv(customLines: [], repoTerms: [])
        XCTAssertTrue(empty.terms.isEmpty)
        XCTAssertEqual(empty.tsv, "")
        var dropped: Int32 = 0
        let clearRc = "".withCString { pmc_voice_set_vocabulary_tsv($0, &dropped) }
        XCTAssertGreaterThanOrEqual(clearRc, 0)
    }

    @MainActor
    func testCancelDictationClearsPartialPreviewAndSkipsNilEpochKillWhenEpochIsZero() async {
        let vc = PureGpuZeratulViewController()
        vc.loadViewIfNeeded()
        vc.voicePartialPreview = "stale partial text"
        vc.voiceEpoch = 0
        let genBefore = vc.voiceStartGen

        // Rapid cancel while voiceEpoch == 0 must clear partial preview, bump voiceStartGen,
        // and NOT issue a wildcard dictationCancel(epoch: nil) that could kill a newly started epoch.
        vc.cancelDictation(reason: "rapid_release")
        XCTAssertEqual(vc.voicePartialPreview, "")
        XCTAssertEqual(vc.voiceState, "idle")
        XCTAssertEqual(vc.voiceStartGen, genBefore &+ 1)

        // Immediately simulating epoch N+1 starting right after cancel must remain untouched
        vc.voiceEpoch = 42
        vc.voiceState = "listening"
        try? await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(vc.voiceEpoch, 42)
        XCTAssertEqual(vc.voiceState, "listening")
    }

    func testBackgroundDrainPreservesActiveEpochAndDeterministicForegroundResume() {
        let ep: UInt64 = 1
        XCTAssertEqual(pmc_voice_begin_utterance(ep, 16_000, false, 0, "en", "", ""), 0)
        var speech = [Float](repeating: 0, count: 4_800)
        for i in 0..<speech.count {
            speech[i] = 0.20 * sinf(Float(i) * 0.13)
        }
        var bars = [UInt8](repeating: 0, count: 16)
        var rms: Int64 = 0
        let pushed = speech.withUnsafeBufferPointer { ptr in
            pmc_voice_push_pcm_f32(ep, ptr.baseAddress, ptr.count, 16_000, &bars, &rms)
        }
        XCTAssertEqual(pushed, 4_800)

        // Background drain must close GPU gate and increment bgDrainCount WITHOUT cancelling active epoch!
        let beforeDrain = pmc_voice_bg_drain_count()
        let afterDrain = pmc_voice_notify_background_drain(150.0)
        XCTAssertEqual(afterDrain, beforeDrain + 1)

        // Pushing additional PCM on the same active epoch after background drain must still succeed
        let pushedAfterDrain = speech.withUnsafeBufferPointer { ptr in
            pmc_voice_push_pcm_f32(ep, ptr.baseAddress, ptr.count, 16_000, &bars, &rms)
        }
        XCTAssertEqual(pushedAfterDrain, 9_600)

        pmc_voice_notify_foreground_resume()
        pmc_voice_clear()
    }

    func testPhysicalHardwareWaveV2AndWaveV4MetalLatencyLeakAndNemotron13CaseParity() throws {
        let env = ProcessInfo.processInfo.environment
        guard let paths = PsionicVoiceHost.resolveHardwareBenchPaths() else {
            #if targetEnvironment(simulator)
            if env["PSIONIC_RUN_VOICE_HW_BENCH"] != "1" {
                throw XCTSkip("Voice hardware .pq8 bench skipped on Simulator unless PSIONIC_RUN_VOICE_HW_BENCH=1 or Documents/voice-bench is staged")
            }
            #endif
            XCTFail(
                "Missing staged .pq8 packs or 13-case reference fixtures in Documents/voice-bench/ " +
                "(expected psionic-parakeet-tdt-110m-q8.pq8, psionic-nemotron-streaming-en-q8.pq8, 6930-75918-0002.pcm, stages/)"
            )
            return
        }

        #if targetEnvironment(simulator)
        // SimMTLBuffer does not expose Metal 3 raw gpuAddress pointers (gpuAddress == 0);
        // physical iPhone (iphoneos arm64) MUST execute on Metal (< 100 ms / < 40 ms).
        let backendPref: Int32 = PMC_VOICE_BACKEND_AUTO
        let v2CeilingMs: Double = 200.0
        let v4ChunkCeilingMs: Double = 85.0
        #else
        let backendPref: Int32 = PMC_VOICE_BACKEND_METAL
        let v2CeilingMs: Double = 100.0
        let v4ChunkCeilingMs: Double = 40.0
        #endif

        let result = try PsionicVoiceHost.runHardwareBenchmarkJson(
            paths: paths,
            preferredBackend: backendPref
        )
        let json = result.parsed
        XCTAssertEqual(json["schema"] as? String, "openagents.psionic-mobile.physical-voice-bench.v1")

        // 1. Wave V2 (#15074 Box 3): 5s English clip < 100 ms Metal, 10x RSS leak < 8 MiB, <= 150 ms bg drain
        guard let v2 = json["waveV2_15074_box3"] as? [String: Any] else {
            XCTFail("Missing waveV2_15074_box3 in receipt: \(result.rawJson)")
            return
        }
        #if !targetEnvironment(simulator)
        XCTAssertEqual(v2["backend"] as? String, "metal")
        XCTAssertGreaterThanOrEqual((v2["metalBatchesExecuted"] as? NSNumber)?.int64Value ?? 0, 10)
        #endif
        XCTAssertEqual((v2["cleanMmapBytesLoaded"] as? NSNumber)?.int64Value, 122_847_232)
        XCTAssertEqual((v2["cleanMmapBytesUnloaded"] as? NSNumber)?.int64Value, 0)
        XCTAssertEqual((v2["falseProseReplacements"] as? NSNumber)?.int64Value, 0)
        XCTAssertEqual((v2["gpuErrorCount"] as? NSNumber)?.int64Value, 0)
        let v2P50 = (v2["p50Ms"] as? NSNumber)?.doubleValue ?? 999.0
        let v2P95 = (v2["p95Ms"] as? NSNumber)?.doubleValue ?? 999.0
        XCTAssertLessThan(v2P50, v2CeilingMs, "Expected Parakeet 110M 5s p50 < \(v2CeilingMs) ms, got \(v2P50) ms")
        XCTAssertLessThan(v2P95, v2CeilingMs, "Expected Parakeet 110M 5s p95 < \(v2CeilingMs) ms, got \(v2P95) ms")

        let bg = v2["backgroundDrain"] as? [String: Any]
        XCTAssertEqual(bg?["passed"] as? Bool, true, "Background Metal drain failed: \(String(describing: bg))")
        XCTAssertLessThanOrEqual((bg?["drainMs"] as? NSNumber)?.doubleValue ?? 999.0, 150.0)
        XCTAssertEqual((bg?["metalBatchesDuringBgNeon"] as? NSNumber)?.int64Value, 0)

        let leak = v2["rssLeakDrill10x"] as? [String: Any]
        XCTAssertEqual(leak?["passed"] as? Bool, true, "10x load/unload RSS leak drill failed: \(String(describing: leak))")
        XCTAssertLessThan((leak?["dirtyRssDriftBytes"] as? NSNumber)?.int64Value ?? Int64.max, 8 * 1024 * 1024)
        XCTAssertEqual(v2["passed"] as? Bool, true)

        // 2. Wave V4 (#15076 Box 3): Nemotron 13-case causal streaming parity + < 40 ms / 160 ms chunk + drain continuity
        guard let v4 = json["waveV4_15076_box3"] as? [String: Any] else {
            XCTFail("Missing waveV4_15076_box3 in receipt: \(result.rawJson)")
            return
        }
        #if !targetEnvironment(simulator)
        XCTAssertEqual(v4["backend"] as? String, "metal")
        XCTAssertGreaterThan((v4["metalBatchesExecuted"] as? NSNumber)?.int64Value ?? 0, 100)
        #endif
        XCTAssertEqual((v4["cleanMmapBytesLoaded"] as? NSNumber)?.int64Value, 658_898_944)
        XCTAssertEqual((v4["cleanMmapBytesUnloaded"] as? NSNumber)?.int64Value, 0)
        XCTAssertEqual((v4["casesTotal"] as? NSNumber)?.intValue, 13)
        XCTAssertEqual((v4["noSpeechFalsePositives"] as? NSNumber)?.intValue, 0)
        XCTAssertEqual((v4["gpuErrorCount"] as? NSNumber)?.int64Value, 0)
        XCTAssertLessThanOrEqual((v4["vsF32WerPct"] as? NSNumber)?.doubleValue ?? 999.0, 2.0)
        XCTAssertLessThanOrEqual((v4["vsF32CerPct"] as? NSNumber)?.doubleValue ?? 999.0, 1.0)
        let chunkP50 = (v4["chunk160msP50Ms"] as? NSNumber)?.doubleValue ?? 999.0
        let chunkP95 = (v4["chunk160msP95Ms"] as? NSNumber)?.doubleValue ?? 999.0
        XCTAssertLessThan(chunkP50, v4ChunkCeilingMs, "Expected Nemotron 160ms chunk p50 < \(v4ChunkCeilingMs) ms, got \(chunkP50) ms")
        XCTAssertLessThan(chunkP95, v4ChunkCeilingMs, "Expected Nemotron 160ms chunk p95 < \(v4ChunkCeilingMs) ms, got \(chunkP95) ms")

        let mid = v4["midStreamDrainContinuity"] as? [String: Any]
        XCTAssertEqual(mid?["passed"] as? Bool, true, "Mid-stream causal drain continuity failed: \(String(describing: mid))")
        XCTAssertEqual((mid?["droppedOrCorruptedTokens"] as? NSNumber)?.int64Value, 0)
        XCTAssertEqual((mid?["metalBatchesDuringBgNeon"] as? NSNumber)?.int64Value, 0)
        XCTAssertEqual(v4["passed"] as? Bool, true)

        XCTAssertEqual(json["overallPassed"] as? Bool, true)
        XCTAssertEqual(result.exitCode, 0)
    }
}
