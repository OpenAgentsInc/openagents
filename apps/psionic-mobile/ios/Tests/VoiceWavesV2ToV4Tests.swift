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
}
