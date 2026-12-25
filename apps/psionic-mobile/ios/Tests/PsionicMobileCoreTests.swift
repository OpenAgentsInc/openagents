import CryptoKit
import ImageIO
import UniformTypeIdentifiers
import UserNotifications
import XCTest
@testable import PsionicMobile

final class PsionicMobileCoreTests: XCTestCase {
    func testCoaxRpcAdmission() {
        XCTAssertEqual(String(cString: pmc_bridge_schema_id()), "oa.psionic.mobile.v1")
        XCTAssertTrue(pmc_bridge_admit_rpc("boot.getInitSnapshot"))
        XCTAssertTrue(pmc_bridge_admit_rpc("boot.markInteractive"))
        XCTAssertTrue(pmc_bridge_admit_rpc("core.ping"))
        XCTAssertTrue(pmc_bridge_admit_rpc("device.haptic"))
        XCTAssertTrue(pmc_bridge_admit_rpc("hosts.list"))
        XCTAssertTrue(pmc_bridge_admit_rpc("hosts.previewPair"))
        XCTAssertTrue(pmc_bridge_admit_rpc("hosts.redeemPair"))
        XCTAssertTrue(pmc_bridge_admit_rpc("hosts.remove"))
        XCTAssertTrue(pmc_bridge_admit_rpc("hosts.race"))
        XCTAssertTrue(pmc_bridge_admit_rpc("hosts.diagnose"))
        XCTAssertTrue(pmc_bridge_admit_rpc("hosts.discoverLan"))
        XCTAssertTrue(pmc_bridge_admit_rpc("pair.scanQr"))
        XCTAssertTrue(pmc_bridge_admit_rpc("media.pickAttachments"))
        XCTAssertTrue(pmc_bridge_admit_rpc("search.fuzzyRank"))
        XCTAssertTrue(pmc_bridge_admit_rpc("share.drainPending"))
        XCTAssertTrue(pmc_bridge_admit_rpc("transport.request"))
        XCTAssertTrue(pmc_bridge_admit_rpc("transport.openSse"))
        XCTAssertTrue(pmc_bridge_admit_rpc("transport.closeSse"))
        XCTAssertTrue(pmc_bridge_admit_rpc("ota.getStatus"))
        XCTAssertTrue(pmc_bridge_admit_rpc("ota.checkAndStage"))
        XCTAssertTrue(pmc_bridge_admit_rpc("ota.applyStaged"))
        XCTAssertTrue(pmc_bridge_admit_rpc("auth.startOAuthPkce"))
        XCTAssertTrue(pmc_bridge_admit_rpc("auth.passkeyPrf"))
        XCTAssertTrue(pmc_bridge_admit_rpc("auth.cloudVault"))
        XCTAssertTrue(pmc_bridge_admit_rpc("preview.open"))
        XCTAssertTrue(pmc_bridge_admit_rpc("preview.close"))
        XCTAssertTrue(pmc_bridge_admit_rpc("voice.startDuplex"))
        XCTAssertTrue(pmc_bridge_admit_rpc("voice.stopDuplex"))
        XCTAssertTrue(pmc_bridge_admit_rpc("liveActivity.update"))
        XCTAssertTrue(pmc_bridge_admit_rpc("device.openExternalUrl"))
        XCTAssertTrue(pmc_bridge_admit_rpc("device.shareFile"))
        XCTAssertFalse(pmc_bridge_admit_rpc("shell.exec"))
        XCTAssertFalse(pmc_bridge_admit_rpc(""))
    }

    func testCoaxSchemePathSafety() {
        XCTAssertTrue(pmc_bridge_admit_scheme_path("app", "index.html"))
        XCTAssertTrue(pmc_bridge_admit_scheme_path("app", "assets/PsionicSans-Variable.woff2"))
        XCTAssertFalse(pmc_bridge_admit_scheme_path("evil", "index.html"))
        XCTAssertFalse(pmc_bridge_admit_scheme_path("app", "../secret"))
        XCTAssertFalse(pmc_bridge_admit_scheme_path("app", "assets/kernel.wasm"))
    }

    func testCoaxBidiCandidateUrlAndWinnerGates() {
        XCTAssertTrue(pmc_bridge_label_is_clean("Mac Studio"))
        XCTAssertFalse(pmc_bridge_label_is_clean("Mac\u{202E}Evil"))
        XCTAssertTrue(pmc_bridge_admit_candidate_url("http://192.168.1.10:49375"))
        XCTAssertFalse(pmc_bridge_admit_candidate_url("http://user@192.168.1.10:49375"))
        XCTAssertTrue(pmc_bridge_should_replace_winner(false, 0, true, true, 4))
        XCTAssertFalse(pmc_bridge_should_replace_winner(false, 0, false, true, 4))
        XCTAssertFalse(pmc_bridge_should_replace_winner(false, 0, true, false, 4))
        XCTAssertTrue(pmc_bridge_can_inline_approve(false, true))
        XCTAssertFalse(pmc_bridge_can_inline_approve(true, true))
    }

    func testCoaxFuzzyScoreAndTenThousandPathBudget() {
        XCTAssertGreaterThan(
            pmc_bridge_fuzzy_score("apps/psionic-mobile/src/App.ts", "App"),
            pmc_bridge_fuzzy_score("apps/psionic-mobile/src/bridge.ts", "App")
        )
        XCTAssertLessThan(pmc_bridge_fuzzy_score("apps/psionic-mobile/src/App.ts", "zzz"), 0)

        let candidates = (0..<10_000).map { "packages/module-\($0 % 50)/src/Component\($0).ts" }
        let startNs = DispatchTime.now().uptimeNanoseconds
        var matchCount = 0
        "Comp999".withCString { qPtr in
            for path in candidates {
                let s = path.withCString { cPtr in pmc_bridge_fuzzy_score(cPtr, qPtr) }
                if s >= 0 { matchCount += 1 }
            }
        }
        let elapsedMs = Double(DispatchTime.now().uptimeNanoseconds - startNs) / 1_000_000.0
        XCTAssertGreaterThan(matchCount, 0)
        XCTAssertLessThan(elapsedMs, 15.0)
    }

    func testPushE2eeCrossLanguageVectorAndNotificationServiceTruncationGate() throws {
        let testVault = KeychainHostVault(explicitAccessGroup: "HQWSG26L43.com.openagents.psioniccode")
        XCTAssertEqual(testVault.sharedAccessGroup, "HQWSG26L43.com.openagents.psioniccode")

        let vecPub = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEqPnrCNbdyTdocdx2NitJNEiJpftyrZ0CUUf8L3D2siMkpfcrw0ylV0p1qVbGETiXVI82ME7Z0riCqLUaJBO2rg"
        let vecPriv = "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgb85ejblwkzBzLzYCgkff8-CsKwr38D2dw3C1wa1Yy6ehRANCAASo-esI1t3JN2hx3HY2K0k0SIml-3KtnQJRR_wvcPayIySl9yvDTKVXSnWpVsYROJdUjzYwTtnSuIKotRokE7au"
        testVault.setExplicitPushKeyPair(
            PushKeyPairRecord(publicKeySpkiBase64Url: vecPub, privateKeyPkcs8Base64Url: vecPriv)
        )

        // 1. Non-truncated approval vector from TypeScript `encryptPushPayloadV2`:
        //    Enables 1-tap `PSIONIC_APPROVAL_INLINE` (`ALLOW_ONCE` / `DENY`) and strips Bidi RLO.
        let nonTruncContent = UNMutableNotificationContent()
        nonTruncContent.userInfo = [
            "psionic": [
                "v": 2,
                "epk": "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEr-ZrJ0Ty51VHlh5XHFVEOG8zsWR9qf75jQ8A0jOebkq5N1DqWso6JF0jkS1jJy8dkemVPowHkhi8CC8HxXmNUg",
                "iv": "A6WiD8Uv2nEixIZK",
                "box": "xxqHB0MiJ44voBKKSMo1s-QJP63mdOdNDJq0NN2zObBxePcjE2VNWWz435IWPQb3HbbyYuPfwI6oUISE3hY12xOsVxc7yhBafXIKU_TlqO6WI4LdghSNBiljrXwynl5i4rKkLKTh5APjXyif3kzqA0b4iTcIuBDZd9O7-LMdStIi71wznWtvyGPOweEc-rHCc2WEbGAYvM1JB6sW1yp7ny8IpyJptGD_JXt0I8AYZfMILiGStFS1QeqJRn8SwUFFwLi_cPfZ9eAt_qnKmp3wHJOUwbDR1Tf0XFtMPVzCYU9mhTJ8t0R9PfJMoOaqIJmKAeO49Sh6G6qZKKFa6gXN_c-ItZRdqHPEUaovYEh3pKEQX4tPV_1GRvKF9JMdojS_OoQFt7qFYvG_5qv9tFn9Le4y76M1V8PsrrQ41cTTjiIifRO9bF7Obw8atD_qeJ0CLLZumZ1_UlkWVzyYh3OQrRRgSK8HNHgnEA"
            ]
        ]
        let mutatedOk = PsionicNotificationMutator.decryptAndMutateNotification(
            content: nonTruncContent,
            vault: testVault
        )
        XCTAssertEqual(mutatedOk.title, "StudioMac · Deploy push relay")
        XCTAssertEqual(mutatedOk.subtitle, "Approval · Bash")
        XCTAssertEqual(mutatedOk.body, "pnpm test:packages")
        XCTAssertEqual(mutatedOk.categoryIdentifier, PsionicPushCategory.approvalInline)

        // 2. Truncated > 2,600 B approval vector from TypeScript `encryptPushPayloadV2`:
        //    `pmc_bridge_can_inline_approve(true, true) == false` -> strictly `PSIONIC_OPEN_ONLY`!
        let truncContent = UNMutableNotificationContent()
        truncContent.userInfo = [
            "psionic": [
                "v": 2,
                "epk": "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE3Zgv8ifZNw884jC48ZQiamRCUEVS0vGpQZj0KN6K-1rol-MasuRsBz6JfPOLSQBSq_qs7doAf7h99WQ4Y2UxiA",
                "iv": "MADcpzwEU4X3FG_v",
                "box": "Nhhm3IAmxp5-D-uznJXPvUWwX4yI2wetZQKlKyfkjsoQH_hl-H4CSq-9XztekC4ZaOOi5aWBOgL6_duViGeZHHeSBoe6LkEkbaEFceZRGwMkniXm7jD3HRX62VCho7ouCInYCioaLRUkiIfB9RXPmz1atD2g3aOmdyJLTDDebBfbRoSwoXGzhF2trJXFG6qMpzZuJ2-gkbQel1lzio3PB93EHMbaZwcWt7byQWzQpQ7LxGbt8UVfBNtNqdArtdz00Y8Y0xSX43XX6NkSpoe3oE1KazT4BYD5VLGesQr32bAKr6FPe8IUt-5x3PmMgPbejQL2XLRLJZluf1ToLSGXifmZOMsI7ELl_PHWEL5_F1IOeZMAyH78Db4UZt8naa2FKsTA3pWnjpW8l7f6W-7Om5Q-JLfqdVIWbfmcyScQ8NM3N6SL9fcyqSEWfWwvgLDh9cdeHgerDVMsFTFW3queOja5FC1SN4Zt4mJkw2CWkLGJfVoIcJxXu5cuU-2HHaLpcDFVjUqbCZjGIqAJ2zRkMKqw_dRs8S0CfBlNDmgyb2ww_-iyWlwvp1WXZwZfgMeWM7pj6rL1npzDTRATuG9ciwe2pSlE_wZ0HD82omNVLECX9LdyNbnMxSGoMcXvjdXEkALW1hWmWtKt1mcmzE-U0rzJnnJ9joib2524_eP_A8okHhVwC4KJa-QfbK9jGBeHJ_WrzxZ1lxiD-zPZwYEiTtkpe3-GjCufZugr-5U5QI8UuZDIYEhQRjNhF3_ybOKQOqxSnfYfo-vgove8mlZ-xayFF9_ezo07F-z7DlDHFHSNbei34vB-RtwNO2N_L8z0JJS_TFS_d-axhkoJq7e8tZEd9nK5IjvnyV1je54hQkRUB9Ry3B63fD9QxX1-75h3f863Y_Y4pvfVJmyCCr_euUwe0Im2FixLOHEm2jmk6mZkVIzHYXRpXKthInL9gllyqYEN1EIUvrInqiKePYnyRuHWvkjbvrtzRyFEkR9eG_trH_O-C8Ux8buXRQphlous0KOeAw9Oiwz7B7haGXBJ-IemXFpe-9-2MXNt38MBd9T3TEeX9_hO"
            ]
        ]
        let mutatedTrunc = PsionicNotificationMutator.decryptAndMutateNotification(
            content: truncContent,
            vault: testVault
        )
        XCTAssertEqual(mutatedTrunc.categoryIdentifier, PsionicPushCategory.openOnly)
        XCTAssertTrue(mutatedTrunc.body.contains("Open in Psionic Code"))
    }

    func testCoaxEd25519HostProofPinning() throws {
        let priv = Curve25519.Signing.PrivateKey()
        let rawPk = [UInt8](priv.publicKey.rawRepresentation)
        let spkiPrefix: [UInt8] = [0x30, 0x2A, 0x30, 0x05, 0x06, 0x03, 0x2B, 0x65, 0x70, 0x03, 0x21, 0x00]
        let spkiB64Url = Data(spkiPrefix + rawPk).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")

        let challenge = "ch_0123456789abcdefABCDEF"
        let tsSec: Int64 = 1_700_000_000
        let msg = "psionic-host-proof-v1:srv_studio_1:\(tsSec):\(challenge)"
        let sig = try priv.signature(for: Data(msg.utf8))
        let sigB64Url = sig.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        let proofHeader = "\(tsSec).\(challenge).\(sigB64Url)"

        // Valid remote blind_tunnel proof passes
        XCTAssertTrue(
            ServerLinkManager.verifyHostProofHeader(
                routeKind: "blind_tunnel",
                pinnedHostKey: spkiB64Url,
                expectedServerId: "srv_studio_1",
                actualServerId: "srv_studio_1",
                expectedChallenge: challenge,
                hostProofHeader: proofHeader,
                nowUnixSec: tsSec + 5
            )
        )

        // Remote blind_tunnel without pinnedHostKey MUST fail closed
        XCTAssertFalse(
            ServerLinkManager.verifyHostProofHeader(
                routeKind: "blind_tunnel",
                pinnedHostKey: nil,
                expectedServerId: "srv_studio_1",
                actualServerId: "srv_studio_1",
                expectedChallenge: challenge,
                hostProofHeader: proofHeader,
                nowUnixSec: tsSec + 5
            )
        )

        // Wrong challenge nonce or expired timestamp MUST fail closed
        XCTAssertFalse(
            ServerLinkManager.verifyHostProofHeader(
                routeKind: "blind_tunnel",
                pinnedHostKey: spkiB64Url,
                expectedServerId: "srv_studio_1",
                actualServerId: "srv_studio_1",
                expectedChallenge: "ch_wrong_challenge_123456",
                hostProofHeader: proofHeader,
                nowUnixSec: tsSec + 5
            )
        )
        XCTAssertFalse(
            ServerLinkManager.verifyHostProofHeader(
                routeKind: "blind_tunnel",
                pinnedHostKey: spkiB64Url,
                expectedServerId: "srv_studio_1",
                actualServerId: "srv_studio_1",
                expectedChallenge: challenge,
                hostProofHeader: proofHeader,
                nowUnixSec: tsSec + 121
            )
        )
    }

    func testPmu1CoaxAuthorityZstdAndTwoStrikeRollbackQuarantine() throws {
        XCTAssertEqual(String(cString: pmc_bridge_pmu_schema_id()), "oa.psionic.mobile.pmu1.v1")
        XCTAssertTrue(pmc_bridge_pmu_admit_asset_path("index.html"))
        XCTAssertFalse(pmc_bridge_pmu_admit_asset_path("assets/evil.wasm"))
        XCTAssertFalse(pmc_bridge_pmu_admit_asset_path("assets/classes.dex"))
        XCTAssertFalse(pmc_bridge_pmu_admit_asset_path("assets/payload.jar"))

        XCTAssertEqual(pmc_bridge_pmu_select_boot_slot(1, 0, 2, 0, -1), 2)
        XCTAssertEqual(pmc_bridge_pmu_select_boot_slot(1, 2, 3, 1, -1), 2)
        XCTAssertEqual(pmc_bridge_pmu_select_boot_slot(1, 2, 3, 2, -1), 1)
        XCTAssertEqual(pmc_bridge_pmu_select_boot_slot(1, 0, 2, 2, -1), 0)
        XCTAssertTrue(pmc_bridge_pmu_can_apply_live_reload(false, false, false, false))
        XCTAssertFalse(pmc_bridge_pmu_can_apply_live_reload(false, false, false, true))

        // Verify C11 RFC 8878 zstd decompressor against real zstd frame ("Psionic PMU1 OTA" * 4)
        let zstdHex = "28b52ffd2440bd0000805073696f6e696320504d5531204f544101009a682e011c3825bc"
        var zstdBytes = [UInt8]()
        var idx = zstdHex.startIndex
        while idx < zstdHex.endIndex {
            let nxt = zstdHex.index(idx, offsetBy: 2)
            zstdBytes.append(UInt8(zstdHex[idx..<nxt], radix: 16)!)
            idx = nxt
        }
        var outPtr: UnsafeMutablePointer<UInt8>?
        var outLen: Int = 0
        let st = pmc_zstd_decompress(zstdBytes, zstdBytes.count, 1024 * 1024, &outPtr, &outLen)
        XCTAssertEqual(st, PMC_ZSTD_OK)
        XCTAssertNotNil(outPtr)
        if let valid = outPtr {
            let text = String(bytes: UnsafeBufferPointer(start: valid, count: outLen), encoding: .utf8)
            XCTAssertEqual(text, String(repeating: "Psionic PMU1 OTA", count: 4))
            pmc_zstd_free(valid)
        }
    }

    func testExifGpsStrippingDownscaleAndPendingShareQueue() throws {
        // 1. Synthesize a 2400x1800 JPEG carrying real ImageIO EXIF GPS coordinates
        let width = 2400
        let height = 1800
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ),
            let cgImg = ctx.makeImage()
        else {
            XCTFail("Failed to allocate test CGImage")
            return
        }

        let rawWithGps = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(
            rawWithGps as CFMutableData,
            UTType.jpeg.identifier as CFString,
            1,
            nil
        ) else {
            XCTFail("Failed to create CGImageDestination")
            return
        }
        let gpsProps: [CFString: Any] = [
            kCGImagePropertyGPSDictionary: [
                kCGImagePropertyGPSLatitude: 37.7749,
                kCGImagePropertyGPSLatitudeRef: "N",
                kCGImagePropertyGPSLongitude: 122.4194,
                kCGImagePropertyGPSLongitudeRef: "W"
            ]
        ]
        CGImageDestinationAddImage(dest, cgImg, gpsProps as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(dest))
        XCTAssertTrue(AttachmentMediaNormalizer.hasExifGpsMetadata(rawWithGps as Data))

        // 2. Normalize via AttachmentMediaNormalizer -> <= 1568 px long edge & ZERO EXIF GPS!
        guard let normalized = AttachmentMediaNormalizer.normalizeImageData(
            rawWithGps as Data,
            fileName: "IMG_9001.JPG"
        ),
            let decodedBytes = Data(base64Encoded: normalized.base64Data)
        else {
            XCTFail("Expected normalized JPEG output")
            return
        }
        XCTAssertEqual(normalized.mediaType, "image/jpeg")
        XCTAssertEqual(normalized.width, 1568)
        XCTAssertEqual(normalized.height, 1176)
        XCTAssertTrue(normalized.exifStripped)
        XCTAssertFalse(AttachmentMediaNormalizer.hasExifGpsMetadata(decodedBytes))

        // 3. Stage & atomically drain PendingShareQueueStore (idempotent 0-duplicate drain)
        let tmpRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("psionic-share-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tmpRoot) }

        let sesId = PendingShareQueueStore.mintSortableId(prefix: "ses", nowMs: 1_700_000_000_000)
        let msgId = PendingShareQueueStore.mintSortableId(prefix: "msg", nowMs: 1_700_000_000_000)
        let share = PendingShareRecord(
            shareId: "shr_\(msgId)",
            hostId: "srv_test_1",
            sessionId: sesId,
            clientMessageId: msgId,
            isNewSession: true,
            sessionTitle: "Offline share",
            prompt: "Inspect screenshot",
            attachments: [normalized],
            createdAtMs: 1_700_000_000_000
        )
        try PendingShareQueueStore.stagePendingShare(share, overrideRoot: tmpRoot)

        let firstDrain = PendingShareQueueStore.drainPendingShares(overrideRoot: tmpRoot)
        XCTAssertEqual(firstDrain.count, 1)
        XCTAssertEqual(firstDrain.first?.clientMessageId, msgId)
        XCTAssertEqual(firstDrain.first?.attachments.count, 1)

        let secondDrain = PendingShareQueueStore.drainPendingShares(overrideRoot: tmpRoot)
        XCTAssertTrue(secondDrain.isEmpty)
    }

    func testMdnsPacketParserRejectsGoodbyeAndSanitizesBidiHostLabel() {
        // Minimal valid RFC 6762 mDNS response for _psionic._tcp.local -> srv1._psionic._tcp.local
        var pkt = Data([
            0x00, 0x00, 0x84, 0x00, 0x00, 0x00, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01
        ])
        func appendName(_ fqdn: String) {
            for label in fqdn.split(separator: ".") {
                let utf = [UInt8](label.utf8)
                pkt.append(UInt8(utf.count))
                pkt.append(contentsOf: utf)
            }
            pkt.append(0)
        }
        func appendRRHeader(rtype: UInt16, rclass: UInt16, ttl: UInt32, rdlen: UInt16) {
            pkt.append(UInt8(rtype >> 8)); pkt.append(UInt8(rtype & 0xFF))
            pkt.append(UInt8(rclass >> 8)); pkt.append(UInt8(rclass & 0xFF))
            pkt.append(UInt8((ttl >> 24) & 0xFF)); pkt.append(UInt8((ttl >> 16) & 0xFF))
            pkt.append(UInt8((ttl >> 8) & 0xFF)); pkt.append(UInt8(ttl & 0xFF))
            pkt.append(UInt8(rdlen >> 8)); pkt.append(UInt8(rdlen & 0xFF))
        }

        // 1. PTR: _psionic._tcp.local -> srv_1._psionic._tcp.local
        appendName("_psionic._tcp.local")
        var ptrRdata = Data()
        for label in "srv_1._psionic._tcp.local".split(separator: ".") {
            let utf = [UInt8](label.utf8)
            ptrRdata.append(UInt8(utf.count)); ptrRdata.append(contentsOf: utf)
        }
        ptrRdata.append(0)
        appendRRHeader(rtype: 12, rclass: 1, ttl: 120, rdlen: UInt16(ptrRdata.count))
        pkt.append(ptrRdata)

        // 2. SRV: srv_1._psionic._tcp.local -> port 49375, mac.local
        appendName("srv_1._psionic._tcp.local")
        var srvRdata = Data([0x00, 0x00, 0x00, 0x00, 0xC0, 0xDF])
        for label in "mac.local".split(separator: ".") {
            let utf = [UInt8](label.utf8)
            srvRdata.append(UInt8(utf.count)); srvRdata.append(contentsOf: utf)
        }
        srvRdata.append(0)
        appendRRHeader(rtype: 33, rclass: 0x8001, ttl: 120, rdlen: UInt16(srvRdata.count))
        pkt.append(srvRdata)

        // 3. TXT: sid=srv_1, v=0.6.0, name=Mac<RLO>Studio
        appendName("srv_1._psionic._tcp.local")
        var txtRdata = Data()
        for entry in ["sid=srv_1", "v=0.6.0", "name=Mac\u{202E}Studio"] {
            let utf = [UInt8](entry.utf8)
            txtRdata.append(UInt8(utf.count)); txtRdata.append(contentsOf: utf)
        }
        appendRRHeader(rtype: 16, rclass: 0x8001, ttl: 120, rdlen: UInt16(txtRdata.count))
        pkt.append(txtRdata)

        // 4. Additional A: mac.local -> 192.168.1.88
        appendName("mac.local")
        appendRRHeader(rtype: 1, rclass: 0x8001, ttl: 120, rdlen: 4)
        pkt.append(contentsOf: [192, 168, 1, 88])

        let parsed = ServerLinkManager.parsePsionicMdnsPacket(pkt, senderAddress: "192.168.1.88")
        XCTAssertNotNil(parsed)
        XCTAssertEqual(parsed?.goodbye, false)
        XCTAssertEqual(parsed?.record.serverId, "srv_1")
        XCTAssertEqual(parsed?.record.hostName, "MacStudio")
        XCTAssertEqual(parsed?.record.url, "http://192.168.1.88:49375")
    }

    @MainActor
    func testVoiceVadEchoBargeInGatewayConfinementAndLiveActivityThrottle() async throws {
        // 1. OpenAgents gateway confinement: admits /api/v1 & paired host; blocks direct upstream
        XCTAssertNotNil(
            try? AudioDuplexHost.admitVoiceEndpoint(
                rawUrl: "https://openagents.com/api/v1",
                pairedCandidateUrls: []
            )
        )
        XCTAssertNotNil(
            try? AudioDuplexHost.admitVoiceEndpoint(
                rawUrl: "http://192.168.1.40:49375/api/voice",
                pairedCandidateUrls: ["http://192.168.1.40:49375"]
            )
        )
        XCTAssertNil(
            try? AudioDuplexHost.admitVoiceEndpoint(
                rawUrl: "https://generativelanguage.googleapis.com/v1beta/models",
                pairedCandidateUrls: []
            )
        )
        XCTAssertNil(
            try? AudioDuplexHost.admitVoiceEndpoint(
                rawUrl: "https://api.openai.com/v1/realtime",
                pairedCandidateUrls: []
            )
        )

        // 2. #authority Coax VAD + <250ms echo-reference barge-in via AudioDuplexHost
        let duplex = AudioDuplexHost()
        duplex.recordSpeakerPlaybackRmsQ15(4000, nowUptimeMs: 1_000)

        // Echo frame at 5800 Q15 (0x16A8 LE = 0xA8, 0x16) is suppressed as speaker echo
        let echoPcm: [UInt8] = [0xA8, 0x16, 0xA8, 0x16]
        echoPcm.withUnsafeBufferPointer { ptr in
            let f1 = duplex.processPcm16LeFrame(ptr, sampleCount: 2, nowUptimeMs: 1_040)
            XCTAssertEqual(f1.rmsQ15, 5800)
            XCTAssertFalse(f1.bargedIn)
            let f2 = duplex.processPcm16LeFrame(ptr, sampleCount: 2, nowUptimeMs: 1_060)
            XCTAssertFalse(f2.bargedIn)
        }

        // Human voice interruption at 7200 Q15 (0x1C20 LE = 0x20, 0x1C) barges in within 20ms (<250ms!)
        let humanPcm: [UInt8] = [0x20, 0x1C, 0x20, 0x1C]
        humanPcm.withUnsafeBufferPointer { ptr in
            let first = duplex.processPcm16LeFrame(ptr, sampleCount: 2, nowUptimeMs: 1_080)
            XCTAssertFalse(first.bargedIn)
            let second = duplex.processPcm16LeFrame(ptr, sampleCount: 2, nowUptimeMs: 1_100)
            XCTAssertTrue(second.bargedIn)
            XCTAssertLessThan(second.latencyMs, 250)
        }

        // Sentence boundary framing skips decimal points
        XCTAssertEqual(
            pmc_bridge_next_tts_sentence_end("Version 0.6.0 is live. Deploying now.", 10, false),
            23
        )

        // 3. LiveActivityCoordinator enforces 1.5s running throttle and thread deep link
        let live = LiveActivityCoordinator()
        let firstUpdate = await live.update(
            sessionID: "ses_live_1",
            hostId: "srv_mac_1",
            title: "Ship voice mode",
            phase: "running",
            stepLabel: "Compiling Coax",
            stepNumber: 1,
            totalSteps: 3,
            deepLinkUrl: nil
        )
        XCTAssertEqual(firstUpdate["throttled"] as? Bool, false)

        let rapidSecond = await live.update(
            sessionID: "ses_live_1",
            hostId: "srv_mac_1",
            title: "Ship voice mode",
            phase: "running",
            stepLabel: "Running tests",
            stepNumber: 2,
            totalSteps: 3,
            deepLinkUrl: nil
        )
        XCTAssertEqual(rapidSecond["throttled"] as? Bool, true)
        XCTAssertEqual(
            LiveActivityCoordinator.makeDeepLink(sessionID: "ses_live_1", hostId: "srv_mac_1"),
            "psioniccode://session?sessionID=ses_live_1&hostId=srv_mac_1"
        )

        // 4. Challenger 04 42-byte zstd ASan OOB reproducer + uppercase/slash .WASM guards
        let reproHex = "28b52ffd20040d01004240071bc0e501ae07bf72d47fa7d42feff2724635310cf94ba3baabad05dc0100"
        var reproBytes: [UInt8] = []
        var idx = reproHex.startIndex
        while idx < reproHex.endIndex {
            let next = reproHex.index(idx, offsetBy: 2)
            reproBytes.append(UInt8(reproHex[idx ..< next], radix: 16)!)
            idx = next
        }
        reproBytes.withUnsafeBufferPointer { ptr in
            var outPtr: UnsafeMutablePointer<UInt8>?
            var outLen: Int = 99
            let st = pmc_zstd_decompress(ptr.baseAddress, ptr.count, 1024 * 1024, &outPtr, &outLen)
            XCTAssertEqual(st, PMC_ZSTD_ERR_CORRUPT)
            XCTAssertNil(outPtr)
            XCTAssertEqual(outLen, 0)
        }
        XCTAssertFalse(pmc_bridge_admit_scheme_path("app", "assets/kern.WASM"))
        XCTAssertFalse(pmc_bridge_admit_scheme_path("app", "assets/kern.wasm/"))
        XCTAssertFalse(pmc_bridge_admit_scheme_path("app", "assets/kern.wasm/."))
        XCTAssertFalse(pmc_bridge_pmu_admit_asset_path("assets/kern.WASM"))
    }

    @MainActor
    func testStage3MitmZeroBearerFailClosedInt64MinOverflowAndPreviewNavigationConfinement() async throws {
        let legitPriv = Curve25519.Signing.PrivateKey()
        let mitmPriv = Curve25519.Signing.PrivateKey()
        let spkiPrefix: [UInt8] = [0x30, 0x2A, 0x30, 0x05, 0x06, 0x03, 0x2B, 0x65, 0x70, 0x03, 0x21, 0x00]
        let legitSpki = Data(spkiPrefix + legitPriv.publicKey.rawRepresentation)
            .base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        let mitmSpki = Data(spkiPrefix + mitmPriv.publicKey.rawRepresentation)
            .base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")

        // 1. Int64.min timestamp overflow guard MUST return false cleanly (zero SIGTRAP!)
        let dummySig = Data(repeating: 0xAA, count: 64)
            .base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        XCTAssertFalse(
            ServerLinkManager.verifyHostProofHeader(
                routeKind: "blind_tunnel",
                pinnedHostKey: legitSpki,
                expectedServerId: "srv_mitm_target",
                actualServerId: "srv_mitm_target",
                expectedChallenge: "ch_overflow_check_1",
                hostProofHeader: "\(Int64.min).ch_overflow_check_1.\(dummySig)",
                nowUnixSec: 1_750_000_000
            )
        )

        // 2. PreviewSheetController navigation confinement
        let initialTunnelUrl = URL(
            string: "https://sub1.a1b2c3d4e5f60718.tunnel.openagents.com/api/browser-tunnel?ticket=ppt1.1790000000000.5173.nonce1.mac1"
        )!
        XCTAssertTrue(
            PreviewSheetController.isAllowedPreviewNavigation(
                candidateUrl: initialTunnelUrl,
                initialUrl: initialTunnelUrl
            )
        )
        XCTAssertTrue(
            PreviewSheetController.isAllowedPreviewNavigation(
                candidateUrl: URL(string: "https://sub1.a1b2c3d4e5f60718.tunnel.openagents.com/_preview/5173/dashboard?tab=1")!,
                initialUrl: initialTunnelUrl
            )
        )
        XCTAssertFalse(
            PreviewSheetController.isAllowedPreviewNavigation(
                candidateUrl: URL(string: "https://sub1.a1b2c3d4e5f60718.tunnel.openagents.com/_preview/51730/escape")!,
                initialUrl: initialTunnelUrl
            )
        )
        XCTAssertFalse(
            PreviewSheetController.isAllowedPreviewNavigation(
                candidateUrl: URL(string: "https://sub1.a1b2c3d4e5f60718.tunnel.openagents.com/_preview/5173/../../api/health")!,
                initialUrl: initialTunnelUrl
            )
        )
        XCTAssertFalse(
            PreviewSheetController.isAllowedPreviewNavigation(
                candidateUrl: URL(string: "https://evil.example/phish")!,
                initialUrl: initialTunnelUrl
            )
        )

        // 3. MITM server returning rogue Ed25519 signature receives ZERO Authorization: Bearer requests
        final class MitmMockProtocol: URLProtocol {
            nonisolated(unsafe) static var bearerCount = 0
            nonisolated(unsafe) static var preflightCount = 0
            nonisolated(unsafe) static var handler: ((URLRequest) throws -> (HTTPURLResponse, Data))?

            override class func canInit(with request: URLRequest) -> Bool { true }
            override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
            override func startLoading() {
                if request.value(forHTTPHeaderField: "Authorization") != nil {
                    Self.bearerCount += 1
                } else {
                    Self.preflightCount += 1
                }
                guard let handler = Self.handler else {
                    client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
                    return
                }
                do {
                    let (resp, data) = try handler(request)
                    client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
                    client?.urlProtocol(self, didLoad: data)
                    client?.urlProtocolDidFinishLoading(self)
                } catch {
                    client?.urlProtocol(self, didFailWithError: error)
                }
            }
            override func stopLoading() {}
        }

        MitmMockProtocol.bearerCount = 0
        MitmMockProtocol.preflightCount = 0
        MitmMockProtocol.handler = { req in
            let challenge = req.value(forHTTPHeaderField: "X-Psionic-Challenge") ?? "ch_none_1234"
            let tsSec = Int64(Date().timeIntervalSince1970)
            let msg = "psionic-host-proof-v1:srv_mitm_target:\(tsSec):\(challenge)"
            let sig = try mitmPriv.signature(for: Data(msg.utf8))
                .base64EncodedString()
                .replacingOccurrences(of: "+", with: "-")
                .replacingOccurrences(of: "/", with: "_")
                .replacingOccurrences(of: "=", with: "")
            let resp = HTTPURLResponse(
                url: req.url!,
                statusCode: 401,
                httpVersion: "HTTP/1.1",
                headerFields: [
                    "Content-Type": "application/json",
                    "X-Psionic-Host-Key": mitmSpki,
                    "X-Psionic-Host-Proof": "\(tsSec).\(challenge).\(sig)",
                    "X-Psionic-Server-Id": "srv_mitm_target"
                ]
            )!
            return (resp, Data("{\"_tag\":\"UnauthorizedServerError\"}".utf8))
        }

        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [MitmMockProtocol.self]
        let mockSession = URLSession(configuration: cfg)
        let vault = KeychainHostVault(explicitAccessGroup: "com.openagents.test.mitm")
        vault.clearAll()
        vault.upsertHost(
            StoredPairedHost(
                hostId: "srv_mitm_target",
                displayName: "Studio Mac",
                authority: "mitm.tunnel.openagents.com",
                platform: "darwin",
                version: "0.6.0",
                deviceId: "dev_iphone_mitm",
                sessionToken: "pss1.never_send_this_to_mitm_endpoint",
                expiresAt: "2028-02-01T00:00:00Z",
                candidateUrls: [
                    CandidateUrlRecord(kind: "blind_tunnel", url: "https://sub1.a1b2c3d4e5f60718.tunnel.openagents.com")
                ],
                pinnedHostKey: legitSpki
            )
        )

        let manager = ServerLinkManager(vault: vault, customUrlSession: mockSession, startMonitoring: false)
        do {
            _ = try await manager.performAuthenticatedRequest(
                hostId: "srv_mitm_target",
                method: "GET",
                path: "/api/session",
                query: nil,
                body: nil,
                timeoutMs: 3_000
            )
            XCTFail("Expected performAuthenticatedRequest to fail closed on MITM host proof rejection")
        } catch {
            XCTAssertEqual((error as NSError).code, 503)
        }

        do {
            _ = try await manager.resolvePreviewTicketUrl(
                hostId: "srv_mitm_target",
                rawTicketUrl: "/api/browser-tunnel?ticket=ppt1.1.3000.n.m"
            )
            XCTFail("Expected resolvePreviewTicketUrl to fail closed on MITM host proof rejection")
        } catch {
            XCTAssertEqual((error as NSError).code, 503)
        }

        let diag = try await manager.diagnoseHost(hostId: "srv_mitm_target")
        let probes = diag["probes"] as? [[String: Any]] ?? []
        XCTAssertEqual(probes.first?["status"] as? String, "auth_failed")
        XCTAssertGreaterThanOrEqual(MitmMockProtocol.preflightCount, 1)
        XCTAssertEqual(MitmMockProtocol.bearerCount, 0)
        vault.clearAll()
    }

    @MainActor
    func testSessionDeepLinkRoutingAndSharedKeychainPendingShareFallback() throws {
        // 1. psioniccode://session deep links route to pendingSessionUri (never pendingPairUri)
        XCTAssertTrue(MobileBridgeHost.isSessionDeepLinkUri("psioniccode://session?hostId=srv_1&sessionId=ses_42"))
        XCTAssertTrue(MobileBridgeHost.isSessionDeepLinkUri("openagents://session?sessionID=ses_99"))
        XCTAssertFalse(MobileBridgeHost.isSessionDeepLinkUri("psioniccode://pair?c=abc&u=http://127.0.0.1:49375"))

        let host = MobileBridgeHost()
        host.forwardIncomingDeepLink("psioniccode://session?hostId=srv_1&sessionId=ses_42")
        XCTAssertEqual(host.pendingSessionUri, "psioniccode://session?hostId=srv_1&sessionId=ses_42")
        XCTAssertNil(host.pendingPairUri)

        let snap = MobileBridgeHost.makeInitSnapshot(
            delivery: "embedded",
            pendingPairUri: host.pendingPairUri,
            pendingSessionUri: host.pendingSessionUri
        )
        XCTAssertEqual(
            snap["pendingSessionUri"] as? String,
            "psioniccode://session?hostId=srv_1&sessionId=ses_42"
        )
        XCTAssertNil(snap["pendingPairUri"])

        // 2. Shared Keychain pending-share queue round-trips cleanly even if App Group container is absent
        _ = KeychainHostVault.shared.drainPendingShares()
        let share = PendingShareRecord(
            shareId: "shr_kc_fallback_1",
            hostId: "srv_1",
            sessionId: "ses_42",
            clientMessageId: "msg_kc_1",
            isNewSession: false,
            sessionTitle: nil,
            prompt: "Fallback share via shared keychain",
            attachments: [],
            createdAtMs: 1_700_000_000_000
        )
        KeychainHostVault.shared.appendPendingShare(share)
        let drained = KeychainHostVault.shared.drainPendingShares()
        XCTAssertEqual(drained.count, 1)
        XCTAssertEqual(drained.first?.shareId, "shr_kc_fallback_1")
        XCTAssertEqual(drained.first?.prompt, "Fallback share via shared keychain")
        XCTAssertTrue(KeychainHostVault.shared.drainPendingShares().isEmpty)
    }

    func testOtaSupervisorResetsStaleStateOnRuntimeFingerprintUpgrade() throws {
        let tmp = FileManager.default.temporaryDirectory
            .appendingPathComponent("ota-fp-upgrade-\(UUID().uuidString)", isDirectory: true)
        let webRoot = tmp.appendingPathComponent("WebUI", isDirectory: true)
        let storageRoot = tmp.appendingPathComponent("PsionicOTA", isDirectory: true)
        let slotsDir = storageRoot.appendingPathComponent("slots", isDirectory: true)
        let staleSlot = slotsDir.appendingPathComponent("gen-3", isDirectory: true)
        try FileManager.default.createDirectory(at: webRoot, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: staleSlot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tmp) }

        let oldFp = String(repeating: "a", count: 64)
        let newFp = String(repeating: "b", count: 64)
        try Data("<html>embedded</html>".utf8).write(to: webRoot.appendingPathComponent("index.html"))
        try Data("<html>stale-slot-3</html>".utf8).write(to: staleSlot.appendingPathComponent("index.html"))
        let embManifest = """
        {"formatVersion":1,"embeddedGeneration":1,"runtimeFingerprint":"\(newFp)","files":{}}
        """
        try Data(embManifest.utf8).write(to: webRoot.appendingPathComponent("manifest.json"))

        // Simulate legacy state.json persisted from an earlier build (gen=3, old fingerprint)
        let staleState = """
        {"runtimeFingerprint":"\(oldFp)","activeGeneration":3,"stagedGeneration":3,"stagedStrikes":0,"inFlightBootGeneration":0,"quarantinedGenerations":[2],"feedUrl":"https://releases.openagents.com/psionic-mobile/ota"}
        """
        try Data(staleState.utf8).write(to: storageRoot.appendingPathComponent("state.json"))

        let sup = OtaSupervisor(embeddedWebRoot: webRoot, storageRoot: storageRoot)
        let bootRoot = sup.selectAndArmBootSlot()
        let snap = sup.statusSnapshot()
        XCTAssertEqual(bootRoot.standardizedFileURL, webRoot.standardizedFileURL)
        XCTAssertEqual(snap.activeGeneration, 0)
        XCTAssertEqual(snap.stagedGeneration, 0)
        XCTAssertEqual(snap.runtimeFingerprint, newFp)
        XCTAssertFalse(FileManager.default.fileExists(atPath: staleSlot.path))
    }

    func testOtaSupervisorLiveProductionGen4CheckAndStage() async throws {
        guard ProcessInfo.processInfo.environment["PSIONIC_VERIFY_LIVE_OTA"] == "1" else {
            return
        }
        let tmp = FileManager.default.temporaryDirectory
            .appendingPathComponent("ota-live-prod-\(UUID().uuidString)", isDirectory: true)
        let webRoot = tmp.appendingPathComponent("WebUI", isDirectory: true)
        let storageRoot = tmp.appendingPathComponent("PsionicOTA", isDirectory: true)
        try FileManager.default.createDirectory(at: webRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tmp) }

        let fp = "66908961f8c51da11b9ef914882c4f16e1bd1e9d66b5a1f08eb9852deaf74380"
        try Data("<html>embedded</html>".utf8).write(to: webRoot.appendingPathComponent("index.html"))
        let embManifest = """
        {"formatVersion":1,"embeddedGeneration":1,"runtimeFingerprint":"\(fp)","files":{}}
        """
        try Data(embManifest.utf8).write(to: webRoot.appendingPathComponent("manifest.json"))

        let sup = OtaSupervisor(
            embeddedWebRoot: webRoot,
            storageRoot: storageRoot,
            enforceHttpsOverride: true
        )
        let outcome = try await sup.checkAndStage()
        XCTAssertTrue(outcome.updated, "Expected live production OTA check to download and stage gen>=4")
        XCTAssertGreaterThanOrEqual(outcome.stagedGeneration, 4)
        let (applyOut, reloadRoot) = sup.applyStagedIfIdle(
            voiceActive: false,
            turnActive: false,
            approvalPending: false,
            hasUnsentDraft: false
        )
        XCTAssertTrue(applyOut.applied)
        XCTAssertNotNil(reloadRoot)
        let jsFiles = try FileManager.default.contentsOfDirectory(
            at: reloadRoot!.appendingPathComponent("assets", isDirectory: true),
            includingPropertiesForKeys: nil
        ).map(\.lastPathComponent)
        XCTAssertTrue(jsFiles.contains("index-DgUMOVlz.js"), "Expected new gen=4 bundle index-DgUMOVlz.js, got \(jsFiles)")
    }

    func testShareExtensionHostProofVerifierRejectsInt64MinWithoutOverflow() throws {
        let priv = Curve25519.Signing.PrivateKey()
        let rawPk = [UInt8](priv.publicKey.rawRepresentation)
        let spkiPrefix: [UInt8] = [0x30, 0x2A, 0x30, 0x05, 0x06, 0x03, 0x2B, 0x65, 0x70, 0x03, 0x21, 0x00]
        let spkiB64Url = Data(spkiPrefix + rawPk).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        let challenge = "ch_int64_min_guard_012345"
        let tsSec: Int64 = 1_700_000_000

        // 1. Int64.min (-9223372036854775808) MUST return false cleanly with zero SIGTRAP!
        let int64MinHeader = "-9223372036854775808.\(challenge).AA"
        XCTAssertFalse(
            HostProofVerifier.verifyHostProofHeader(
                routeKind: "blind_tunnel",
                pinnedHostKey: spkiB64Url,
                expectedServerId: "srv_share_1",
                actualServerId: "srv_share_1",
                expectedChallenge: challenge,
                hostProofHeader: int64MinHeader,
                nowUnixSec: tsSec
            )
        )
        XCTAssertFalse(
            ServerLinkManager.verifyHostProofHeader(
                routeKind: "blind_tunnel",
                pinnedHostKey: spkiB64Url,
                expectedServerId: "srv_share_1",
                actualServerId: "srv_share_1",
                expectedChallenge: challenge,
                hostProofHeader: int64MinHeader,
                nowUnixSec: tsSec
            )
        )

        // 2. Zero/negative timestamps & non-ASCII base64url MUST return false cleanly
        XCTAssertFalse(
            HostProofVerifier.verifyHostProofHeader(
                routeKind: "blind_tunnel",
                pinnedHostKey: spkiB64Url,
                expectedServerId: "srv_share_1",
                actualServerId: "srv_share_1",
                expectedChallenge: challenge,
                hostProofHeader: "0.\(challenge).AA",
                nowUnixSec: tsSec
            )
        )
        XCTAssertNil(HostProofVerifier.decodeBase64Url("ab\u{00E9}d"))
        XCTAssertNil(HostProofVerifier.decodeBase64Url("a"))

        // 3. Valid Ed25519 proof succeeds in HostProofVerifier
        let msg = "psionic-host-proof-v1:srv_share_1:\(tsSec):\(challenge)"
        let sig = try priv.signature(for: Data(msg.utf8))
        let sigB64Url = sig.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        XCTAssertTrue(
            HostProofVerifier.verifyHostProofHeader(
                routeKind: "blind_tunnel",
                pinnedHostKey: spkiB64Url,
                expectedServerId: "srv_share_1",
                actualServerId: "srv_share_1",
                expectedChallenge: challenge,
                hostProofHeader: "\(tsSec).\(challenge).\(sigB64Url)",
                nowUnixSec: tsSec + 3
            )
        )
    }

    @MainActor
    func testPostOptInRedeemPairRotatesPushRegistrationImmediately() async throws {
        final class PostOptInRedeemProtocol: URLProtocol {
            nonisolated(unsafe) static var sealHits = 0
            nonisolated(unsafe) static var pairPushBodies: [String] = []
            nonisolated(unsafe) static var pairPushAuths: [String] = []

            override class func canInit(with request: URLRequest) -> Bool { true }
            override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

            override func startLoading() {
                let url = request.url!
                let path = url.path
                let bodyText: String = {
                    if let body = request.httpBody {
                        return String(data: body, encoding: .utf8) ?? ""
                    }
                    if let stream = request.httpBodyStream {
                        stream.open()
                        defer { stream.close() }
                        var buf = [UInt8](repeating: 0, count: 4096)
                        let n = stream.read(&buf, maxLength: buf.count)
                        if n > 0 { return String(bytes: buf.prefix(n), encoding: .utf8) ?? "" }
                    }
                    return ""
                }()

                let status: Int
                let respDict: [String: Any]
                if path.hasPrefix("/auth/connect/") {
                    status = 200
                    respDict = [
                        "hostName": "Studio Mac",
                        "confirmationCode": "424242",
                        "candidateUrls": [
                            ["kind": "lan", "url": "http://192.168.1.77:49375"]
                        ]
                    ]
                } else if path == "/api/pair/redeem" {
                    status = 200
                    respDict = [
                        "serverId": "srv_post_optin_1",
                        "hostName": "Studio Mac",
                        "platform": "darwin",
                        "version": "0.6.0",
                        "deviceId": "dev_iphone_16",
                        "sessionToken": "pss1.post_optin_session_token",
                        "expiresAt": "2028-01-27T00:00:00Z",
                        "candidateUrls": [
                            ["kind": "lan", "url": "http://192.168.1.77:49375"]
                        ]
                    ]
                } else if path == "/api/health" {
                    status = 200
                    respDict = ["ok": true, "id": "srv_post_optin_1"]
                } else if path == "/v2/seal" {
                    Self.sealHits += 1
                    status = 200
                    respDict = ["ok": true, "notifyPath": "/v2/notify/sealed_ios_post_optin_cap"]
                } else if path == "/api/pair/push" {
                    Self.pairPushBodies.append(bodyText)
                    Self.pairPushAuths.append(request.value(forHTTPHeaderField: "Authorization") ?? "")
                    status = 200
                    respDict = ["ok": true]
                } else {
                    status = 404
                    respDict = ["error": "not found"]
                }

                let data = (try? JSONSerialization.data(withJSONObject: respDict)) ?? Data()
                let httpResp = HTTPURLResponse(
                    url: url,
                    statusCode: status,
                    httpVersion: "HTTP/1.1",
                    headerFields: ["Content-Type": "application/json"]
                )!
                client?.urlProtocol(self, didReceive: httpResp, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: data)
                client?.urlProtocolDidFinishLoading(self)
            }

            override func stopLoading() {}
        }

        PostOptInRedeemProtocol.sealHits = 0
        PostOptInRedeemProtocol.pairPushBodies = []
        PostOptInRedeemProtocol.pairPushAuths = []

        let vault = KeychainHostVault(explicitAccessGroup: "HQWSG26L43.com.openagents.psioniccode")
        vault.clearAll()
        defer { vault.clearAll() }

        // User opts in to push & APNs token is cached BEFORE pairing a workstation
        vault.setPushOptInRelayOrigin("https://notify.openagents.com")
        vault.setCachedPushDeviceToken(tokenHex: "deadbeefcafebabe0123456789abcdef", env: "sandbox")

        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [PostOptInRedeemProtocol.self]
        let mockSession = URLSession(configuration: cfg)
        let manager = ServerLinkManager(
            vault: vault,
            customUrlSession: mockSession,
            startMonitoring: false
        )

        let summary = try await manager.redeemPair(
            rawInput: "psioniccode://pair?c=paircode123&u=http%3A%2F%2F192.168.1.77%3A49375",
            deviceName: "Chris iPhone"
        )
        XCTAssertEqual(summary["hostId"] as? String, "srv_post_optin_1")
        XCTAssertEqual(PostOptInRedeemProtocol.sealHits, 1)
        XCTAssertEqual(PostOptInRedeemProtocol.pairPushBodies.count, 1)
        XCTAssertEqual(
            PostOptInRedeemProtocol.pairPushAuths.first,
            "Bearer pss1.post_optin_session_token"
        )
        let parsedPushBody = (try? JSONSerialization.jsonObject(
            with: Data((PostOptInRedeemProtocol.pairPushBodies.first ?? "{}").utf8)
        )) as? [String: Any]
        XCTAssertEqual(
            parsedPushBody?["pushNotifyUrl"] as? String,
            "https://notify.openagents.com/v2/notify/sealed_ios_post_optin_cap"
        )
        XCTAssertEqual((parsedPushBody?["pushPublicKey"] as? String)?.isEmpty, false)
    }

    func testRotatingUrlSessionPoolConcurrentRotateAndRequestsNeverCrashes() async {
        // Regression test for TestFlight 0.7.0 (2) SIGABRT in ServerLinkManager.raceSingleHost:
        // rotating URLSession via `finishTasksAndInvalidate()` concurrently with detached probes
        // must never invoke `dataTask(with:)` on an invalidated session.
        let pool = RotatingUrlSessionPool {
            let cfg = URLSessionConfiguration.ephemeral
            cfg.timeoutIntervalForRequest = 0.25
            cfg.timeoutIntervalForResource = 0.5
            cfg.waitsForConnectivity = false
            return URLSession(configuration: cfg)
        }
        let targetUrl = URL(string: "http://127.0.0.1:1/api/health")!
        await withTaskGroup(of: Void.self) { group in
            for _ in 0..<8 {
                group.addTask {
                    for _ in 0..<25 {
                        pool.rotate()
                        try? await Task.sleep(nanoseconds: 500_000)
                    }
                }
            }
            for _ in 0..<40 {
                group.addTask {
                    var req = URLRequest(url: targetUrl)
                    req.timeoutInterval = 0.25
                    _ = try? await pool.data(for: req)
                }
            }
        }
        // Surviving without NSGenericException ("Task created in a session that has been invalidated")
        // proves lock-synchronized task creation + rotation is race-free.
        XCTAssertTrue(true)
    }

    func testZealotGymAuthorityPolicyBackupExclusionBgDrainAndRealZq8Inference() async throws {
        // 1. All 7 zealot.* RPCs admitted by #authority pmc_admit_rpc
        for rpc in [
            "zealot.getStatus",
            "zealot.download",
            "zealot.load",
            "zealot.unload",
            "zealot.deleteModel",
            "zealot.probe",
            "zealot.runBench",
            "gpu.surface.set",
            "pair.openNative"
        ] {
            XCTAssertTrue(rpc.withCString { pmc_bridge_admit_rpc($0) }, "Expected \(rpc) admitted")
        }
        XCTAssertFalse("zealot.execArbitrary".withCString { pmc_bridge_admit_rpc($0) })

        // 2. #authority SHA-256 pins, URL origin, Jetsam headroom & Layer-1 dominance
        let zq8Sha = String(cString: pmc_zealot_expected_zq8_sha256())
        let cfgSha = String(cString: pmc_zealot_expected_config_sha256())
        let zbpeSha = String(cString: pmc_zealot_expected_zbpe_sha256())
        XCTAssertEqual(zq8Sha, "a7674c0e1f7d33844ad6161131f23ac942355454107e077626edfc9f8b1e7a88")
        XCTAssertTrue(pmc_zealot_admit_bundle_pins(zq8Sha, 95_171_520, cfgSha, 604, zbpeSha, 129_944))
        XCTAssertFalse(pmc_zealot_admit_bundle_pins(zq8Sha, 95_171_519, cfgSha, 604, zbpeSha, 129_944))

        XCTAssertTrue(
            pmc_zealot_admit_download_url(
                false,
                "https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1/resolve/main/config.json"
            )
        )
        XCTAssertFalse(
            pmc_zealot_admit_download_url(
                true,
                "https://evil.example/OpenAgents/zealot-gate-96m-q8-v1/config.json"
            )
        )
        XCTAssertFalse(pmc_zealot_admit_jetsam_headroom(200_000_000, 32_000_000, 134_217_728))
        XCTAssertTrue(pmc_zealot_admit_jetsam_headroom(1_073_741_824, 112_000_000, 134_217_728))

        // Layer-1 block (2) strictly dominates Zealot allow (0) and prompt (1)
        XCTAssertEqual(pmc_zealot_combine_layer1_and_zealot(2, 0), 2)
        XCTAssertEqual(pmc_zealot_combine_layer1_and_zealot(1, 0), 1)
        XCTAssertEqual(pmc_zealot_combine_layer1_and_zealot(0, 2), 2)

        // 3. Non-backed-up Application Support/PsionicModels directory
        let host = ZealotGymHost()
        let dir = try host.modelDirectoryURL(createIfNeeded: true)
        let rv = try dir.resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(rv.isExcludedFromBackup, true)

        // 4. Background Metal drain increments bgDrainCount and closes GPU gate
        let drainBefore = pmc_zealot_bg_drain_count()
        let drainAfter = pmc_zealot_notify_background_drain(150.0)
        XCTAssertEqual(drainAfter, drainBefore + 1)
        XCTAssertFalse(pmc_zealot_gpu_gate_open())
        pmc_zealot_notify_foreground_resume()
        XCTAssertTrue(pmc_zealot_gpu_gate_open())

        // 5. Real ZQ8V0001 inference when host bundle is available
        let hostSeed = "/Users/christopherdavid/.openagents/models/zealot-gate-96m-q8-v1"
        if FileManager.default.fileExists(atPath: hostSeed + "/zealot-gate-96m-q8-v1.zq8") {
            let loadedStatus = try await host.load(preferredBackend: "auto", seedLocalPath: hostSeed)
            XCTAssertEqual(loadedStatus["loaded"] as? Bool, true)
            XCTAssertEqual(loadedStatus["cleanMmapBytes"] as? Int64, 95_171_520)

            let probe = try await host.probe(params: [
                "preset": "redact_secrets",
                "text": "AWS=AKIAIOSFODNN7EXAMPLE email=alice@acme.org"
            ])
            let cands = probe["candidates"] as? [String: Any]
            XCTAssertEqual(cands?["invariancePassed"] as? Bool, true)
            let gates = probe["policyGates"] as? [[String: Any]]
            XCTAssertEqual(gates?.count, 13)
            let redact = probe["redact"] as? [String: Any]
            XCTAssertEqual(redact?["scrubbedText"] as? String, "AWS=[REDACTED:SECRET] email=[REDACTED:PII]")

            let unloaded = await host.unload()
            XCTAssertEqual(unloaded["loaded"] as? Bool, false)
        }
    }

    func testPsionicVoiceAuthorityCleanupZeroizationAndRealWhisperTranscription() async throws {
        // 1. All 7 voice.* dictation RPCs admitted by #authority pmc_admit_rpc
        for rpc in [
            "voice.getStatus",
            "voice.prepareModel",
            "voice.deleteModel",
            "voice.dictationStart",
            "voice.dictationFinish",
            "voice.dictationCancel",
            "voice.setVocabulary"
        ] {
            XCTAssertTrue(rpc.withCString { pmc_bridge_admit_rpc($0) }, "Expected \(rpc) admitted")
        }
        XCTAssertFalse("voice.streamCloudRawAudio".withCString { pmc_bridge_admit_rpc($0) })

        // 2. #authority download URL confinement & exact SHA-256 + byte-size model pins
        XCTAssertTrue(
            pmc_voice_admit_download_url(
                false,
                "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny-q5_1.bin"
            )
        )
        XCTAssertFalse(
            pmc_voice_admit_download_url(
                true,
                "https://api.openai.com/v1/audio/transcriptions"
            )
        )
        XCTAssertTrue(
            pmc_voice_admit_model_pin(
                "psionic-whisper-tiny-q5_1",
                "818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7",
                32_152_673
            )
        )
        XCTAssertTrue(
            pmc_voice_admit_model_pin(
                "psionic-whisper-tiny-en",
                "921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f",
                77_704_715
            )
        )
        XCTAssertFalse(
            pmc_voice_admit_model_pin(
                "psionic-whisper-tiny-en",
                "921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f",
                77_704_714
            )
        )
        XCTAssertTrue(pmc_voice_admit_jetsam_headroom(512_000_000, 194_000_000, 67_108_864))
        XCTAssertFalse(pmc_voice_admit_jetsam_headroom(100_000_000, 50_000_000, 67_108_864))

        // 3. #authority release gesture disambiguation, sample windows, LevelGate, and epoch fence
        XCTAssertEqual(pmc_voice_classify_release(-1), PMC_VOICE_RELEASE_INVALID)
        XCTAssertEqual(pmc_voice_classify_release(0), PMC_VOICE_RELEASE_TAP)
        XCTAssertEqual(pmc_voice_classify_release(299), PMC_VOICE_RELEASE_TAP)
        XCTAssertEqual(pmc_voice_classify_release(300), PMC_VOICE_RELEASE_HOLD)
        XCTAssertEqual(pmc_voice_preroll_samples(16_000), 7_200)
        XCTAssertEqual(pmc_voice_release_tail_samples(16_000), 3_200)
        XCTAssertEqual(pmc_voice_chime_zero_samples(false, 85, 16_000), 0)
        XCTAssertEqual(pmc_voice_chime_zero_samples(true, 80, 16_000), 3_200)
        XCTAssertEqual(pmc_voice_max_utterance_samples(16_000), 960_000)
        XCTAssertFalse(pmc_voice_is_capped_at_60s(59_999))
        XCTAssertTrue(pmc_voice_is_capped_at_60s(60_000))
        XCTAssertFalse(pmc_voice_level_gate_admit(250, 120))
        XCTAssertTrue(pmc_voice_level_gate_admit(600, 120))
        XCTAssertTrue(pmc_voice_epoch_admit(3, 3, 2))
        XCTAssertFalse(pmc_voice_epoch_admit(3, 3, 3))

        // 4. #authority surface_locked negations/symbols & deterministic dcl_clean_dictation code grammar
        for locked in [
            "MobileBridgeHost",
            "user_id",
            "--port",
            "v0.7.0",
            "@bridge.ts",
            "`setRangeText`",
            "no",
            "not",
            "never",
            "don't,",
            "won't;",
            "WITHOUT"
        ] {
            XCTAssertTrue(locked.withCString { pmc_voice_surface_locked($0) }, "Expected \(locked) surface-locked")
        }
        XCTAssertFalse("uh".withCString { pmc_voice_surface_locked($0) })

        func clean(_ raw: String, style: Int32, ws: String = "apps/psionic-mobile/src/bridge.ts\napps/psionic-mobile/src/zeratulMode.ts") -> String? {
            var outPtr: UnsafeMutablePointer<CChar>?
            var outLen: Int = 0
            let rc = raw.withCString { rawC in
                ws.withCString { wsC in
                    pmc_voice_clean_text(rawC, style, wsC, &outPtr, &outLen)
                }
            }
            guard rc == 0, let valid = outPtr else { return nil }
            defer { pmc_voice_free_string(valid) }
            return String(bytes: UnsafeBufferPointer(start: UnsafeRawPointer(valid).assumingMemoryBound(to: UInt8.self), count: outLen), encoding: .utf8)
        }

        XCTAssertEqual(
            clean("uh slash plan open at bridge dot ts dash dash port 8080", style: PMC_VOICE_STYLE_CODE),
            "/plan open @apps/psionic-mobile/src/bridge.ts --port 8080"
        )
        XCTAssertEqual(
            clean("camel case HOST ID and snake case User ID and backtick Status.", style: PMC_VOICE_STYLE_CODE),
            "hostId and user_id and `Status`."
        )
        XCTAssertEqual(
            clean("Do NOT touch MobileBridgeHost v0.7.0 or don't delete!", style: PMC_VOICE_STYLE_CODE),
            "Do NOT touch MobileBridgeHost v0.7.0 or don't delete!"
        )
        XCTAssertEqual(clean("  uh  ", style: PMC_VOICE_STYLE_CODE), "uh")

        // 5. Ring-buffer 48 kHz -> 16 kHz resampling, pre-roll, cancel epoch fence & pmc_voice_clear zeroization
        pmc_voice_clear()
        let preroll48k = (0 ..< 4_800).map { i in Float(0.25 * sin(2.0 * Double.pi * 440.0 * Double(i) / 48_000.0)) }
        preroll48k.withUnsafeBufferPointer { ptr in
            pmc_voice_feed_preroll_f32(ptr.baseAddress, ptr.count, 48_000)
        }
        XCTAssertEqual(pmc_voice_begin_utterance(10, 48_000, false, 0, "en", "Zeratul,Coax", ""), 0)

        var bars = [UInt8](repeating: 0, count: 16)
        var rms: Int64 = 0
        let captured = preroll48k.withUnsafeBufferPointer { ptr in
            bars.withUnsafeMutableBufferPointer { bPtr in
                pmc_voice_push_pcm_f32(10, ptr.baseAddress, ptr.count, 48_000, bPtr.baseAddress, &rms)
            }
        }
        // 100 ms pre-roll (1,600 samples @ 16 kHz) + 100 ms push (1,600 samples @ 16 kHz) == 3,200 samples
        XCTAssertEqual(captured, 3_200)
        XCTAssertGreaterThan(rms, 1_000)
        XCTAssertGreaterThan(bars[15], 0)

        // Cancel epoch 10 -> subsequent push returns -1 and finish_json returns cancelled:true & zeroizes state
        pmc_voice_cancel(10)
        let afterCancelPush = preroll48k.withUnsafeBufferPointer { ptr in
            pmc_voice_push_pcm_f32(10, ptr.baseAddress, ptr.count, 48_000, nil, nil)
        }
        XCTAssertEqual(afterCancelPush, -1)

        var cancelJsonPtr: UnsafeMutablePointer<CChar>?
        var cancelJsonLen: Int = 0
        XCTAssertEqual(
            pmc_voice_finish_json(10, PMC_VOICE_STYLE_CODE, 120, nil, nil, nil, &cancelJsonPtr, &cancelJsonLen, nil, 0),
            0
        )
        if let validCancel = cancelJsonPtr {
            defer { pmc_voice_free_string(validCancel) }
            let data = Data(bytes: validCancel, count: cancelJsonLen)
            let parsed = try JSONSerialization.jsonObject(with: data) as? [String: Any]
            XCTAssertEqual(parsed?["cancelled"] as? Bool, true)
            XCTAssertEqual(parsed?["text"] as? String, "")
        }

        // 6. Non-backed-up storage & real @psionic/whisper transcription with host ggml-tiny.en.bin
        let voiceHost = PsionicVoiceHost()
        let voiceDir = try voiceHost.voiceRootDirectoryURL(createIfNeeded: true)
        let rv = try voiceDir.resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(rv.isExcludedFromBackup, true)

        let drain1 = pmc_voice_notify_background_drain(50.0)
        let drain2 = pmc_voice_notify_background_drain(50.0)
        XCTAssertEqual(drain2, drain1 + 1)

        let tinyEnPath = "/Users/christopherdavid/.openagents/models/whisper/ggml-tiny.en.bin"
        if FileManager.default.fileExists(atPath: tinyEnPath) {
            let status = try await voiceHost.prepareModel(
                modelId: "psionic-whisper-tiny-en",
                preferredBackendOverride: "auto",
                seedLocalPath: tinyEnPath,
                baseUrlOverride: nil,
                allowCellular: false
            )
            XCTAssertEqual(status["activeModelId"] as? String, "psionic-whisper-tiny-en")
            XCTAssertEqual(status["cleanMmapBytes"] as? Int64, 77_704_715)
            XCTAssertEqual(status["excludedFromBackup"] as? Bool, true)

            // Silent LevelGate check: near-zero samples skip Whisper decode cleanly (`silentSkipped: true`)
            XCTAssertEqual(pmc_voice_begin_utterance(21, 16_000, false, 0, "en", "", ""), 0)
            let quiet = [Float](repeating: 0.0001, count: 8_000)
            _ = quiet.withUnsafeBufferPointer { ptr in
                pmc_voice_push_pcm_f32(21, ptr.baseAddress, ptr.count, 16_000, nil, nil)
            }
            var quietPtr: UnsafeMutablePointer<CChar>?
            var quietLen: Int = 0
            XCTAssertEqual(
                pmc_voice_finish_json(21, PMC_VOICE_STYLE_CODE, 120, nil, nil, nil, &quietPtr, &quietLen, nil, 0),
                0
            )
            if let qValid = quietPtr {
                defer { pmc_voice_free_string(qValid) }
                let qJson = try JSONSerialization.jsonObject(with: Data(bytes: qValid, count: quietLen)) as? [String: Any]
                XCTAssertEqual(qJson?["silentSkipped"] as? Bool, true)
                XCTAssertEqual(qJson?["decodeMs"] as? Double, 0.0)
            }

            // Real speech WAV fixture transcription if staged on host (/private/tmp/psionic-voice-e2e-speech.wav)
            let fixtureCandidates = [
                ProcessInfo.processInfo.environment["PSIONIC_VOICE_FIXTURE_WAV"],
                "/private/tmp/psionic-voice-e2e-speech.wav"
            ].compactMap { $0 }.filter { !$0.isEmpty && FileManager.default.fileExists(atPath: $0) }

            if let speechWav = fixtureCandidates.first {
                XCTAssertEqual(
                    pmc_voice_begin_utterance(
                        22,
                        16_000,
                        false,
                        0,
                        "en",
                        "Zeratul,Coax,bridge",
                        "apps/psionic-mobile/src/bridge.ts"
                    ),
                    0
                )
                var wavBars = [UInt8](repeating: 0, count: 16)
                var wavRms: Int64 = 0
                var wavDur: Int64 = 0
                let loadRc = speechWav.withCString { p in
                    wavBars.withUnsafeMutableBufferPointer { bPtr in
                        pmc_voice_load_wav_fixture_into_utterance(22, p, bPtr.baseAddress, &wavRms, &wavDur, nil, 0)
                    }
                }
                XCTAssertEqual(loadRc, 0)
                XCTAssertGreaterThan(wavDur, 500)
                XCTAssertGreaterThan(wavRms, 500)

                var outPtr: UnsafeMutablePointer<CChar>?
                var outLen: Int = 0
                XCTAssertEqual(
                    pmc_voice_finish_json(22, PMC_VOICE_STYLE_CODE, 120, nil, nil, nil, &outPtr, &outLen, nil, 0),
                    0
                )
                if let valid = outPtr {
                    defer { pmc_voice_free_string(valid) }
                    let res = try JSONSerialization.jsonObject(with: Data(bytes: valid, count: outLen)) as? [String: Any]
                    let cleaned = ((res?["cleanedText"] as? String) ?? "").lowercased()
                    XCTAssertEqual(res?["cancelled"] as? Bool, false)
                    XCTAssertEqual(res?["silentSkipped"] as? Bool, false)
                    XCTAssertTrue(cleaned.contains("/plan"), "Expected '/plan' in cleaned transcript, got: \(cleaned)")
                    XCTAssertTrue(cleaned.contains("bridge"), "Expected 'bridge' in cleaned transcript, got: \(cleaned)")
                }
            }

            pmc_voice_unload_model()
            XCTAssertFalse(pmc_voice_is_model_loaded())
        }
    }

    func testMultiSentenceSpeechAccumulatorAndTwoSentenceSilenceGapWhisper() async throws {
        // 1. Forward stream-timestamp jump across 3 sentences (iOS SFSpeechRecognizer pause reset)
        var acc1 = AppleSpeechUtteranceAccumulator()
        XCTAssertEqual(
            acc1.observe(formattedString: "First check", firstSegmentTimestamp: 0.20, lastSegmentEndTimestamp: 0.75, isFinal: false),
            "First check"
        )
        XCTAssertEqual(
            acc1.observe(formattedString: "First check the server logs.", firstSegmentTimestamp: 0.20, lastSegmentEndTimestamp: 1.85, isFinal: false),
            "First check the server logs."
        )
        // Pause -> SFSpeechRecognizer resets formattedString to Sentence 2 starting at 2.65s
        XCTAssertEqual(
            acc1.observe(formattedString: "Second", firstSegmentTimestamp: 2.65, lastSegmentEndTimestamp: 2.95, isFinal: false),
            "First check the server logs. Second"
        )
        XCTAssertEqual(
            acc1.observe(formattedString: "Second restart the worker.", firstSegmentTimestamp: 2.65, lastSegmentEndTimestamp: 4.10, isFinal: false),
            "First check the server logs. Second restart the worker."
        )
        // Pause -> Sentence 3 starting at 5.00s + final
        XCTAssertEqual(
            acc1.observe(formattedString: "Third run all tests.", firstSegmentTimestamp: 5.00, lastSegmentEndTimestamp: 6.40, isFinal: true),
            "First check the server logs. Second restart the worker. Third run all tests."
        )

        // 2. Backward segment-clock reset (when iOS resets segment timestamp near 0.0 on new sentence)
        var acc2 = AppleSpeechUtteranceAccumulator()
        _ = acc2.observe(formattedString: "Fix the header layout.", firstSegmentTimestamp: 0.15, lastSegmentEndTimestamp: 1.75, isFinal: false)
        _ = acc2.observe(formattedString: "Then", firstSegmentTimestamp: 0.04, lastSegmentEndTimestamp: 0.28, isFinal: false)
        let res2 = acc2.observe(formattedString: "Then push it to main.", firstSegmentTimestamp: 0.04, lastSegmentEndTimestamp: 1.40, isFinal: true)
        XCTAssertEqual(res2, "Fix the header layout. Then push it to main.")

        // 3. Zero-timestamp lexical reset + empty boundary reset + mid-sentence revision (no false duplication!)
        var acc3 = AppleSpeechUtteranceAccumulator()
        _ = acc3.observe(formattedString: "Fix the login", firstSegmentTimestamp: nil, lastSegmentEndTimestamp: nil, isFinal: false)
        // Normal revision of first word within same sentence must NOT duplicate:
        _ = acc3.observe(formattedString: "Check the login screen.", firstSegmentTimestamp: nil, lastSegmentEndTimestamp: nil, isFinal: false)
        XCTAssertEqual(acc3.fullTranscript, "Check the login screen.")
        // Empty boundary reset banks Sentence 1 instead of wiping it:
        _ = acc3.observe(formattedString: "", firstSegmentTimestamp: nil, lastSegmentEndTimestamp: nil, isFinal: false)
        XCTAssertEqual(acc3.fullTranscript, "Check the login screen.")
        // Sentence 2 arrives:
        let res3 = acc3.observe(formattedString: "Also add unit tests.", firstSegmentTimestamp: nil, lastSegmentEndTimestamp: nil, isFinal: true)
        XCTAssertEqual(res3, "Check the login screen. Also add unit tests.")

        // 4. Cumulative prefix deduplication (if recognizer later emits full cumulative string)
        var acc4 = AppleSpeechUtteranceAccumulator()
        _ = acc4.observe(formattedString: "Open the config file.", firstSegmentTimestamp: 0.1, lastSegmentEndTimestamp: 1.3, isFinal: true)
        let res4 = acc4.observe(formattedString: "Open the config file. Update the port number.", firstSegmentTimestamp: 0.1, lastSegmentEndTimestamp: 3.1, isFinal: true)
        XCTAssertEqual(res4, "Open the config file. Update the port number.")

        // 5. Repeated starting words across sentences ("This is sentence one." + pause + "This" -> "This is sentence two.")
        //    with zeroed streaming partial timestamps (exact iOS 26 on-device Speech partial behavior!)
        var acc5 = AppleSpeechUtteranceAccumulator()
        _ = acc5.observe(formattedString: "This", firstSegmentTimestamp: 0, lastSegmentEndTimestamp: 0, isFinal: false, observedAt: 10.1)
        _ = acc5.observe(formattedString: "This is", firstSegmentTimestamp: 0, lastSegmentEndTimestamp: 0, isFinal: false, observedAt: 10.3)
        _ = acc5.observe(formattedString: "This is sentence one.", firstSegmentTimestamp: 0, lastSegmentEndTimestamp: 0, isFinal: false, observedAt: 10.9)
        // Pause -> Sentence 2 starts with the SAME prefix word "This"!
        _ = acc5.observe(formattedString: "This", firstSegmentTimestamp: 0, lastSegmentEndTimestamp: 0, isFinal: false, observedAt: 11.7)
        _ = acc5.observe(formattedString: "This is", firstSegmentTimestamp: 0, lastSegmentEndTimestamp: 0, isFinal: false, observedAt: 11.9)
        let res5 = acc5.observe(formattedString: "This is sentence two.", firstSegmentTimestamp: 0, lastSegmentEndTimestamp: 1.1, isFinal: true, observedAt: 12.5)
        XCTAssertEqual(res5, "This is sentence one. This is sentence two.")

        // 6. Short 2-word sentences with pause gap ("Test one" -> 600ms pause -> "Test two")
        //    AND non-duplication of acoustic isFinal refinement ("Test won" -> "Test one")
        var acc6 = AppleSpeechUtteranceAccumulator()
        _ = acc6.observe(formattedString: "Test one", firstSegmentTimestamp: 0, lastSegmentEndTimestamp: 0, isFinal: false, observedAt: 20.0)
        _ = acc6.observe(formattedString: "Test", firstSegmentTimestamp: 0, lastSegmentEndTimestamp: 0, isFinal: false, observedAt: 20.7)
        let res6 = acc6.observe(formattedString: "Test two", firstSegmentTimestamp: 0, lastSegmentEndTimestamp: 0.7, isFinal: true, observedAt: 21.1)
        XCTAssertEqual(res6, "Test one Test two")

        var acc6FinalRefine = AppleSpeechUtteranceAccumulator()
        _ = acc6FinalRefine.observe(formattedString: "Test won", firstSegmentTimestamp: 0, lastSegmentEndTimestamp: 0, isFinal: false, observedAt: 30.0)
        let refined = acc6FinalRefine.observe(formattedString: "Test one", firstSegmentTimestamp: 0.1, lastSegmentEndTimestamp: 0.75, isFinal: true, observedAt: 30.8)
        XCTAssertEqual(refined, "Test one")

        // 7. Unpunctuated short sentences sharing a stopword ("check the logs" -> "restart the server")
        var acc7 = AppleSpeechUtteranceAccumulator()
        _ = acc7.observe(formattedString: "check the logs", firstSegmentTimestamp: 0, lastSegmentEndTimestamp: 0, isFinal: false)
        _ = acc7.observe(formattedString: "restart", firstSegmentTimestamp: 0, lastSegmentEndTimestamp: 0, isFinal: false)
        let res7 = acc7.observe(formattedString: "restart the server", firstSegmentTimestamp: 0, lastSegmentEndTimestamp: 0, isFinal: true)
        XCTAssertEqual(res7, "check the logs restart the server")

        // 8. Real 2-sentence WAV with 1.2s silence gap between sentences through @psionic/whisper
        let tinyEnPath = "/Users/christopherdavid/.openagents/models/whisper/ggml-tiny.en.bin"
        let twoSentWav = "/private/tmp/psionic-voice-two-sentences.wav"
        if FileManager.default.fileExists(atPath: tinyEnPath) && FileManager.default.fileExists(atPath: twoSentWav) {
            let voiceHost = PsionicVoiceHost()
            _ = try await voiceHost.prepareModel(
                modelId: "psionic-whisper-tiny-en",
                preferredBackendOverride: "auto",
                seedLocalPath: tinyEnPath,
                baseUrlOverride: nil,
                allowCellular: false
            )
            XCTAssertEqual(pmc_voice_begin_utterance(33, 16_000, false, 0, "en", "Zeratul,router", ""), 0)
            var wavRms: Int64 = 0
            var wavDur: Int64 = 0
            let loadRc = twoSentWav.withCString { p in
                pmc_voice_load_wav_fixture_into_utterance(33, p, nil, &wavRms, &wavDur, nil, 0)
            }
            XCTAssertEqual(loadRc, 0)
            XCTAssertGreaterThan(wavDur, 2_500)

            var outPtr: UnsafeMutablePointer<CChar>?
            var outLen: Int = 0
            XCTAssertEqual(
                pmc_voice_finish_json(33, PMC_VOICE_STYLE_CODE, 120, nil, nil, nil, &outPtr, &outLen, nil, 0),
                0
            )
            if let valid = outPtr {
                defer { pmc_voice_free_string(valid) }
                let res = try JSONSerialization.jsonObject(with: Data(bytes: valid, count: outLen)) as? [String: Any]
                let cleaned = ((res?["cleanedText"] as? String) ?? "").lowercased()
                XCTAssertTrue(cleaned.contains("first"), "Expected sentence 1 ('first') preserved, got: \(cleaned)")
                XCTAssertTrue(cleaned.contains("second"), "Expected sentence 2 ('second') preserved, got: \(cleaned)")
            }
            pmc_voice_unload_model()
        }
    }

    @MainActor
    func testZeratulCloudPq4aFallbackClassifierAndPayloads() {
        XCTAssertTrue(
            PureGpuZeratulViewController.shouldFallbackLocalToCloudPq4a(
                status: 400,
                detail: "Local Metal GPU busy: psionic-qwen4-serve (pid 77244) is using the single heavy-model slot on :8098."
            )
        )
        XCTAssertTrue(
            PureGpuZeratulViewController.shouldFallbackLocalToCloudPq4a(
                status: 400,
                detail: "No local Psionic model is ready. Run `psionic-code setup`."
            )
        )
        XCTAssertTrue(
            PureGpuZeratulViewController.shouldFallbackLocalToCloudPq4a(
                status: 503,
                detail: "connect ECONNREFUSED 127.0.0.1:8093"
            )
        )
        XCTAssertTrue(
            PureGpuZeratulViewController.shouldFallbackLocalToCloudPq4a(
                status: 0,
                detail: "Request timed out after 25000ms"
            )
        )
        // Must never mask auth, duplicate-session, or ServerShuttingDown responses
        XCTAssertFalse(
            PureGpuZeratulViewController.shouldFallbackLocalToCloudPq4a(status: 401, detail: "Unauthorized")
        )
        XCTAssertFalse(
            PureGpuZeratulViewController.shouldFallbackLocalToCloudPq4a(status: 409, detail: "Session already exists")
        )
        XCTAssertFalse(
            PureGpuZeratulViewController.shouldFallbackLocalToCloudPq4a(status: 503, detail: "ServerShuttingDownError")
        )

        let localPayload = PureGpuZeratulViewController.buildSessionCreatePayload(
            sessionId: "ses_local_1",
            title: "Zeratul thread",
            useCloud: false
        )
        XCTAssertEqual(localPayload["model"] as? String, "psionic/zeratul")
        XCTAssertEqual(localPayload["executionStrategy"] as? String, "zeratul-crafted")
        XCTAssertEqual(localPayload["reasoningEffort"] as? String, "auto")
        XCTAssertNil(localPayload["provider"])

        let cloudFastPayload = PureGpuZeratulViewController.buildSessionCreatePayload(
            sessionId: "ses_cloud_fast_1",
            title: "Zeratul thread",
            useCloud: true
        )
        XCTAssertEqual(cloudFastPayload["model"] as? String, "openagents/pq4a")
        XCTAssertEqual(cloudFastPayload["provider"] as? String, "openagents")
        XCTAssertEqual(cloudFastPayload["executionStrategy"] as? String, "zeratul-crafted")
        XCTAssertEqual(cloudFastPayload["reasoningEffort"] as? String, "auto")

        let cloudTeePayload = PureGpuZeratulViewController.buildSessionCreatePayload(
            sessionId: "ses_cloud_tee_1",
            title: "Zeratul thread",
            useCloud: true,
            cloudModel: PureGpuZeratulViewController.cloudPq4aModelId
        )
        XCTAssertEqual(cloudTeePayload["model"] as? String, "openagents/pq4a-confidential")
        XCTAssertEqual(cloudTeePayload["provider"] as? String, "openagents")
        XCTAssertEqual(cloudTeePayload["executionStrategy"] as? String, "zeratul-crafted")
        XCTAssertEqual(cloudTeePayload["reasoningEffort"] as? String, "auto")

        XCTAssertTrue(PureGpuZeratulViewController.isCloudModelMetadata(["model": "openagents/pq4a-confidential"]))
        XCTAssertTrue(PureGpuZeratulViewController.isCloudModelMetadata(["provider": "openagents", "model": "openagents/pq4a"]))
        XCTAssertFalse(PureGpuZeratulViewController.isCloudModelMetadata(["provider": "psionic-local", "model": "psionic/zeratul"]))
    }

    @MainActor
    func testZeratulStreamingAndHydratedThinkingTrace() {
        let vc = PureGpuZeratulViewController()
        // 1. Live streaming turn: ReasoningDelta expands live -> Delta settles & collapses thinking above assistant
        vc.ingestTestLogEntries([
            ["seq": 1, "type": "turn_start", "prompt": "U there?"],
            ["seq": 2, "type": "turn_event", "event": ["_tag": "ReasoningDelta", "text": "Checking live link... "]],
            ["seq": 3, "type": "turn_event", "event": ["_tag": "ReasoningDelta", "text": "Link healthy."]]
        ], isInitialHydration: false)
        var snap = vc.debugTranscriptSnapshot()
        XCTAssertEqual(snap.count, 2)
        XCTAssertEqual(snap[1].kind, "thinking")
        XCTAssertEqual(snap[1].text, "Checking live link... Link healthy.")
        XCTAssertTrue(snap[1].streaming)
        XCTAssertTrue(snap[1].expanded)

        vc.ingestTestLogEntries([
            ["seq": 4, "type": "turn_event", "event": ["_tag": "Delta", "text": "Yes — I'm here."]],
            ["seq": 5, "type": "turn_event", "event": ["_tag": "Done", "text": "Yes — I'm here.", "reasoning": "Checking live link... Link healthy."]],
            ["seq": 6, "type": "turn_end"]
        ], isInitialHydration: false)
        snap = vc.debugTranscriptSnapshot()
        XCTAssertEqual(snap.count, 3)
        XCTAssertEqual(snap[1].kind, "thinking")
        XCTAssertFalse(snap[1].streaming)
        XCTAssertFalse(snap[1].expanded)
        XCTAssertEqual(snap[2].kind, "assistant")
        XCTAssertEqual(snap[2].text, "Yes — I'm here.")

        // 2. Hydrated historical turn with only Done.reasoning (no prior ReasoningDelta) inserts settled thinking card
        vc.ingestTestLogEntries([
            ["seq": 7, "type": "turn_start", "prompt": "Why fast now?"],
            ["seq": 8, "type": "turn_event", "event": ["_tag": "Done", "text": "Zeratul <4K context on Cloud TPU.", "reasoning": "Hydrated reasoning from Done payload."]],
            ["seq": 9, "type": "turn_end"]
        ], isInitialHydration: true)
        snap = vc.debugTranscriptSnapshot()
        XCTAssertEqual(snap.count, 6)
        XCTAssertEqual(snap[4].kind, "thinking")
        XCTAssertEqual(snap[4].text, "Hydrated reasoning from Done payload.")
        XCTAssertFalse(snap[4].streaming)
        XCTAssertFalse(snap[4].expanded)
        XCTAssertEqual(snap[5].kind, "assistant")
    }
}
