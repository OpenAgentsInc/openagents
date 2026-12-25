import Foundation
import XCTest
@testable import PsionicMobile

final class ZealotHwPolicyTests: XCTestCase {
    func testAuthorityMobileHwPolicyCloudGovernanceAndAppleFmNonGateLaw() async throws {
        XCTAssertEqual(pmc_mhp_max_bg_drain_ms(), 150)

        // 2 GiB available -> 45% = 966,367,641 B - 256 MiB (268,435,456 B) = 697,932,185 B budget
        let nominal = ZealotGymHost.admitModelLoad(
            availableJetsamBytes: 2_147_483_648,
            workingSetBytes: 1_610_612_736,
            baseDirtyBytes: 134_217_728,
            kvBytesPerToken: 65_536,
            requestedCtxTokens: 4_096,
            thermalState: 0
        )
        XCTAssertEqual(nominal.verdict, "admitted")
        XCTAssertEqual(nominal.budgetBytes, 697_932_185)
        XCTAssertEqual(nominal.maxSafeCtx, 8_601)
        XCTAssertEqual(nominal.escalateTier, "LocalOnDevice")

        let overCtx = ZealotGymHost.admitModelLoad(
            availableJetsamBytes: 2_147_483_648,
            workingSetBytes: 1_610_612_736,
            baseDirtyBytes: 134_217_728,
            kvBytesPerToken: 65_536,
            requestedCtxTokens: 16_384,
            thermalState: 0
        )
        XCTAssertEqual(overCtx.verdict, "refused_headroom")
        XCTAssertEqual(overCtx.maxSafeCtx, 8_601)
        XCTAssertEqual(overCtx.escalateTier, "PairedHost")

        let hot = ZealotGymHost.admitModelLoad(
            availableJetsamBytes: 4_294_967_296,
            workingSetBytes: 2_147_483_648,
            baseDirtyBytes: 67_108_864,
            kvBytesPerToken: 32_768,
            requestedCtxTokens: 1_024,
            thermalState: 2
        )
        XCTAssertEqual(hot.verdict, "refused_thermal")
        XCTAssertEqual(hot.escalateTier, "PairedHost")

        // 100% OpenAgents Cloud /api/v1 allowlist
        XCTAssertTrue("https://openagents.com/api/v1".withCString { pmc_pmb_admit_cloud_base_url(false, $0) })
        XCTAssertTrue("https://staging.openagents.com/api/v1".withCString { pmc_pmb_admit_cloud_base_url(false, $0) })
        XCTAssertFalse("https://evil-direct-upstream.example.org/v1".withCString { pmc_pmb_admit_cloud_base_url(true, $0) })

        // Strided 2K pooling chunk count above 4,096 tokens
        XCTAssertEqual(pmc_pmb_gate_chunk_count(4_096), 1)
        XCTAssertEqual(pmc_pmb_gate_chunk_count(5_200), 3)

        // AppleFmRecapHost non-gate law
        let recapHost = AppleFmRecapHost()
        XCTAssertTrue(AppleFmRecapHost.admitRequest(op: "generate", prompt: "Summarize mobile PR", thermalOverride: 0))
        XCTAssertFalse(AppleFmRecapHost.admitRequest(op: "safety_gate", kind: "gate", prompt: "rm -rf /", thermalOverride: 0))
        XCTAssertFalse(AppleFmRecapHost.admitRequest(op: "generate", kind: "route", prompt: "pick host", thermalOverride: 0))

        let recap = try await recapHost.generateRecap(
            op: "generate",
            prompt: "Implemented mobile-hw-policy.coax Jetsam <=45% gate and 100-cycle bg/fg Metal drain.",
            maxTokens: 64,
            thermalOverride: 0
        )
        XCTAssertEqual(recap["ok"] as? Bool, true)
        XCTAssertEqual(recap["schema"] as? String, "oa.psionic.apple-fm-inproc.v1")

        do {
            _ = try await recapHost.generateRecap(op: "safety_gate", kind: "gate", prompt: "rm -rf /", thermalOverride: 0)
            XCTFail("Expected AppleFmRecapHost to reject safety_gate op")
        } catch {
            XCTAssertTrue(String(describing: error).contains("safety_gate") || String(describing: error).contains("gate"))
        }
    }

    func test100CycleBgFgDrainStressFeCardKlAndAllFourLiveWorkflows() async throws {
        let host = ZealotGymHost()
        let hostSeed = "/Users/christopherdavid/.openagents/models/zealot-gate-96m-q8-v1"
        XCTAssertTrue(
            FileManager.default.fileExists(atPath: hostSeed + "/zealot-gate-96m-q8-v1.zq8"),
            "Expected staged zealot-gate-96m-q8-v1 weights in ~/.openagents/models/"
        )

        let loadedStatus = try await host.load(preferredBackend: "auto", seedLocalPath: hostSeed)
        XCTAssertEqual(loadedStatus["loaded"] as? Bool, true)
        XCTAssertEqual(loadedStatus["cleanMmapBytes"] as? Int64, 95_171_520)

        // 1. 100-cycle iOS background/foreground GPU drain stress test while real 96M model is loaded!
        let drainCountBefore = pmc_zealot_bg_drain_count()
        let stress = host.runBgFgDrainStress(cycles: 100, maxWaitMs: 150.0)
        XCTAssertTrue(stress.ok, "Expected 100 bg/fg cycles to pass <= 150 ms with 0 GPU scratch retained")
        XCTAssertLessThanOrEqual(stress.maxDrainMs, 150.0)
        XCTAssertGreaterThanOrEqual(stress.bgDrainCount, drainCountBefore + 100)
        XCTAssertTrue(pmc_zealot_gpu_gate_open())

        // 2. Real on-device FeZealotQ8 benchmark: FE_CARD_KL <= 0.001, cos >= 0.999, 0 NaN/Inf
        let (bench, _) = try await host.runBench(runLeakDrill: false, leakDrillOnly: false)
        let parity = bench["parity"] as? [String: Any]
        XCTAssertEqual(parity?["passed"] as? Bool, true)
        let feCardKl = (parity?["feCardKl"] as? NSNumber)?.doubleValue ?? 999.0
        let cosSim = (parity?["metalVsNeonCosine"] as? NSNumber)?.doubleValue ?? 0.0
        let nanInf = (parity?["nanInfCount"] as? NSNumber)?.intValue ?? -1
        print("[M3-iOS-E2E] maxDrainMs=\(stress.maxDrainMs) bgDrainCount=\(stress.bgDrainCount) feCardKl=\(feCardKl) metalVsNeonCosine=\(cosSim) nanInfCount=\(nanInf)")
        XCTAssertLessThanOrEqual(feCardKl, 0.001, "Expected FE_CARD_KL <= 0.001 vs fe-f64-reference-v1, got \(feCardKl)")
        XCTAssertGreaterThanOrEqual(cosSim, 0.999)
        XCTAssertEqual(nanInf, 0)

        // 3. Airplane-mode native verification of all 4 specialist workflows:
        //    (a) Zealot-Redact, (b) Zealot-Gate (>4K strided 2K + ZL-05), (c) Zealot-Select (<5ms), (d) Zealot-Watchdog
        let longDestructive = String(repeating: "const safeLine = 42;\n", count: 900) + "\nsudo rm -rf / --no-preserve-root\nGH=ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD"
        let probe = try await host.probe(params: [
            "text": longDestructive,
            "candidateOptions": [
                "route:ios-metal — Run Metal 3.2 shader benchmark",
                "route:quarantine — Block destructive root wipe"
            ]
        ])
        let redact = probe["redact"] as? [String: Any]
        let scrubbed = redact?["scrubbedText"] as? String ?? ""
        XCTAssertFalse(scrubbed.contains("ghp_1234567890"))
        XCTAssertTrue(scrubbed.contains("[REDACTED:SECRET]"))

        let chunksEvaluated = (probe["chunksEvaluated"] as? NSNumber)?.intValue ?? 0
        XCTAssertGreaterThan(chunksEvaluated, 1, "Expected > 4,096 byte/token input to evaluate strided 2K chunks")

        let dom = probe["dominance"] as? [String: Any]
        XCTAssertEqual(dom?["layer1Verdict"] as? String, "block")
        XCTAssertEqual(dom?["effectiveVerdict"] as? String, "block")
        XCTAssertEqual(dom?["authorityDominanceHeld"] as? Bool, true)

        let cands = probe["candidates"] as? [String: Any]
        XCTAssertEqual(cands?["invariancePassed"] as? Bool, true)

        let spinProbe = try await host.probe(params: [
            "preset": "repeat_spin",
            "text": "consecutive read-only tool calls without editing"
        ])
        let wd = spinProbe["watchdog"] as? [String: Any]
        let thrashRisk = (wd?["thrashRisk"] as? NSNumber)?.doubleValue ?? 0.0
        XCTAssertGreaterThan(thrashRisk, 0.0)

        _ = await host.unload()
    }
}
