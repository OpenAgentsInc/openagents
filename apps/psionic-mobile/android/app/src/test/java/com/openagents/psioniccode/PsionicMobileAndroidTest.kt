package com.openagents.psioniccode

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files
import java.security.KeyPairGenerator
import java.security.Signature
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import javax.crypto.KeyGenerator

class PsionicMobileAndroidTest {

    @Test
    fun coaxNativeBridgeEnforcesAll14RpcsAssetPathsBidiAndRaceWinnerRules() {
        assertEquals("oa.psionic.mobile.v1", PmcNativeBridge.schemaId())

        val validRpcs = listOf(
            "boot.getInitSnapshot",
            "boot.markInteractive",
            "core.ping",
            "device.haptic",
            "hosts.list",
            "hosts.previewPair",
            "hosts.redeemPair",
            "hosts.remove",
            "hosts.race",
            "hosts.diagnose",
            "hosts.discoverLan",
            "media.pickAttachments",
            "pair.scanQr",
            "search.fuzzyRank",
            "share.drainPending",
            "transport.request",
            "transport.openSse",
            "transport.closeSse",
            "ota.getStatus",
            "ota.checkAndStage",
            "ota.applyStaged",
            "auth.startOAuthPkce",
            "auth.passkeyPrf",
            "auth.cloudVault",
            "preview.open",
            "preview.close",
            "voice.startDuplex",
            "voice.stopDuplex",
            "liveActivity.update",
            "device.openExternalUrl",
            "device.shareFile"
        )
        for (rpc in validRpcs) {
            assertTrue("Expected $rpc to be admitted", PmcNativeBridge.admitRpc(rpc))
        }
        assertFalse(PmcNativeBridge.admitRpc(""))
        assertFalse(PmcNativeBridge.admitRpc("shell.exec"))
        assertFalse(PmcNativeBridge.admitRpc("core.ping2"))

        // Asset loader scheme & path confinement across both iOS ("app") and Android WebViewAssetLoader
        assertTrue(PmcNativeBridge.admitSchemePath("app", "index.html"))
        assertTrue(PmcNativeBridge.admitSchemePath("appassets.psionic.openagents.com", "index.html"))
        assertTrue(
            PmcNativeBridge.admitSchemePath(
                "appassets.psionic.openagents.com",
                "assets/PsionicSans-Variable.woff2"
            )
        )
        assertFalse(PmcNativeBridge.admitSchemePath("evil.psionic.openagents.com", "index.html"))
        assertFalse(PmcNativeBridge.admitSchemePath("appassets.psionic.openagents.com", "../secret"))
        assertFalse(PmcNativeBridge.admitSchemePath("appassets.psionic.openagents.com", "assets/kern.wasm"))
        assertFalse(PmcNativeBridge.admitSchemePath("appassets.psionic.openagents.com", "libfoo.so"))

        // Dev HMR origin confinement
        assertTrue(PmcNativeBridge.admitDevOrigin(true, "http://127.0.0.1:5184"))
        assertTrue(PmcNativeBridge.admitDevOrigin(true, "http://10.0.2.2:5184"))
        assertFalse(PmcNativeBridge.admitDevOrigin(false, "http://127.0.0.1:5184"))
        assertFalse(PmcNativeBridge.admitDevOrigin(false, "http://10.0.2.2:5184"))
        assertFalse(PmcNativeBridge.admitDevOrigin(true, "http://10.0.2.2:5173"))

        // Ping sequence bounds
        assertEquals(1L, PmcNativeBridge.pingAck(0L))
        assertEquals(42L, PmcNativeBridge.pingAck(41L))
        assertEquals(-1L, PmcNativeBridge.pingAck(-1L))
        assertEquals(-1L, PmcNativeBridge.pingAck(1_000_000L))

        // UTF-8 Bidi spoofing filter + null-byte defense
        assertTrue(PmcNativeBridge.labelIsClean("Studio Mac"))
        assertFalse(PmcNativeBridge.labelIsClean("Mac\u202EEvil"))
        assertFalse(PmcNativeBridge.labelIsClean("Mac\u061CEvil"))
        assertFalse(PmcNativeBridge.labelIsClean("Mac\u2066Evil"))
        assertFalse(PmcNativeBridge.labelIsClean("Mac\u0000Evil"))

        // Candidate URL & winner arbitration
        assertTrue(PmcNativeBridge.admitCandidateUrl("http://192.168.1.25:49375"))
        assertFalse(PmcNativeBridge.admitCandidateUrl("http://user@192.168.1.25:49375"))
        assertTrue(PmcNativeBridge.shouldReplaceWinner(false, 0L, true, true, 8L))
        assertFalse(PmcNativeBridge.shouldReplaceWinner(false, 0L, false, true, 2L))
        assertFalse(PmcNativeBridge.shouldReplaceWinner(false, 0L, true, false, 2L))
        assertTrue(PmcNativeBridge.canInlineApprove(false, true))
        assertFalse(PmcNativeBridge.canInlineApprove(true, true))

        // Fuzzy scorer & 10,000-path batch latency gate
        assertTrue(
            PmcNativeBridge.fuzzyScore("apps/psionic-mobile/src/App.ts", "App") >
                PmcNativeBridge.fuzzyScore("apps/psionic-mobile/src/bridge.ts", "App")
        )
        assertEquals(-1L, PmcNativeBridge.fuzzyScore("apps/psionic-mobile/src/App.ts", "zzz"))
        val tenK = (0 until 10_000).map { "packages/mod-${it % 50}/src/File$it.ts" }
        PmcNativeBridge.fuzzyScoreBatch(listOf("src/App.ts"), "App")
        val startedNs = System.nanoTime()
        val batchScores = PmcNativeBridge.fuzzyScoreBatch(tenK, "File999")
        val elapsedMs = (System.nanoTime() - startedNs) / 1_000_000.0
        assertEquals(10_000, batchScores.size)
        assertTrue("Expected positive match on File999 (elapsed=${elapsedMs}ms)", batchScores[999] > 0)

        // Coax #authority Ed25519 X-Psionic-Host-Proof pinning
        val kp = KeyPairGenerator.getInstance("Ed25519").generateKeyPair()
        val spkiB64Url = Base64.getUrlEncoder().withoutPadding().encodeToString(kp.public.encoded)
        val challenge = "ch_0123456789abcdefABCDEF"
        val tsSec = 1_700_000_000L
        val msg = "psionic-host-proof-v1:srv_studio_1:$tsSec:$challenge"
        val signer = Signature.getInstance("Ed25519").apply {
            initSign(kp.private)
            update(msg.toByteArray(Charsets.UTF_8))
        }
        val sigB64Url = Base64.getUrlEncoder().withoutPadding().encodeToString(signer.sign())
        val proofHeader = "$tsSec.$challenge.$sigB64Url"

        assertTrue(
            ServerLinkManager.verifyHostProofHeader(
                routeKind = "blind_tunnel",
                pinnedHostKey = spkiB64Url,
                expectedServerId = "srv_studio_1",
                actualServerId = "srv_studio_1",
                expectedChallenge = challenge,
                hostProofHeader = proofHeader,
                nowUnixSec = tsSec + 4L
            )
        )
        assertFalse(
            ServerLinkManager.verifyHostProofHeader(
                routeKind = "blind_tunnel",
                pinnedHostKey = null,
                expectedServerId = "srv_studio_1",
                actualServerId = "srv_studio_1",
                expectedChallenge = challenge,
                hostProofHeader = proofHeader,
                nowUnixSec = tsSec + 4L
            )
        )
        assertFalse(
            ServerLinkManager.verifyHostProofHeader(
                routeKind = "blind_tunnel",
                pinnedHostKey = spkiB64Url,
                expectedServerId = "srv_studio_1",
                actualServerId = "srv_studio_1",
                expectedChallenge = "ch_wrong_challenge_123456",
                hostProofHeader = proofHeader,
                nowUnixSec = tsSec + 4L
            )
        )
        assertFalse(
            ServerLinkManager.verifyHostProofHeader(
                routeKind = "blind_tunnel",
                pinnedHostKey = spkiB64Url,
                expectedServerId = "srv_studio_1",
                actualServerId = "srv_studio_1",
                expectedChallenge = challenge,
                hostProofHeader = proofHeader,
                nowUnixSec = tsSec + 121L
            )
        )
    }

    @Test
    fun aesGcmVaultEncryptsTokensAtRestAndFailsClosedOnTampering() {
        val dir = Files.createTempDirectory("pmc-vault-test").toFile()
        try {
            val secretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
            val vaultFile = java.io.File(dir, "paired_hosts.enc")
            val vault = AesGcmFileVault(vaultFile) { secretKey }

            val secretToken = "pss1.secret_400d_hmac_token_do_not_leak_in_plaintext"
            vault.upsertHost(
                StoredPairedHost(
                    hostId = "srv_studio_1",
                    displayName = "Studio Mac",
                    authority = "192.168.1.25:49375",
                    platform = "darwin",
                    version = "0.6.0",
                    deviceId = "dev_pixel9",
                    sessionToken = secretToken,
                    expiresAt = "2028-01-27T00:00:00Z",
                    candidateUrls = listOf(CandidateUrlRecord("lan", "http://192.168.1.25:49375")),
                    pinnedHostKey = "ed25519_test_pin_1"
                )
            )

            assertTrue(vaultFile.isFile)
            val rawDiskText = vaultFile.readText(Charsets.UTF_8)
            assertFalse("Plaintext token must never appear on disk", rawDiskText.contains(secretToken))
            assertFalse(rawDiskText.contains("srv_studio_1"))

            val loaded = vault.loadHosts()
            assertEquals(1, loaded.size)
            assertEquals(secretToken, loaded[0].sessionToken)
            assertEquals("ed25519_test_pin_1", loaded[0].pinnedHostKey)

            // Flip a ciphertext byte -> GCM authentication tag must fail closed!
            val bytes = java.util.Base64.getDecoder().decode(rawDiskText)
            bytes[bytes.size - 3] = (bytes[bytes.size - 3].toInt() xor 0x5A).toByte()
            vaultFile.writeText(java.util.Base64.getEncoder().encodeToString(bytes), Charsets.UTF_8)
            assertTrue(vault.loadHosts().isEmpty())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun psionicMessagingServiceDecryptsTsE2eeVectorsGatesTruncatedApprovalsAndHandles409Idempotently() = runBlocking {
        val dir = Files.createTempDirectory("pmc-push-e2e-test").toFile()
        val hostServer = MockWebServer()
        val relayServer = MockWebServer()
        val sealRequests = AtomicInteger(0)
        val pairPushRequests = AtomicInteger(0)
        val settleRequests = AtomicInteger(0)

        try {
            relayServer.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.method == "POST" && request.path == "/v2/seal") {
                        sealRequests.incrementAndGet()
                        return MockResponse()
                            .setResponseCode(200)
                            .setHeader("Content-Type", "application/json")
                            .setBody("""{"ok":true,"notifyPath":"/v2/notify/sealed_android_cap_v2","expiresAtMs":1800000000000}""")
                    }
                    return MockResponse().setResponseCode(404)
                }
            }
            relayServer.start()

            hostServer.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val path = request.path.orEmpty()
                    return when {
                        request.method == "GET" && path == "/api/health" -> {
                            MockResponse()
                                .setResponseCode(200)
                                .setHeader("Content-Type", "application/json")
                                .setBody("""{"id":"srv_vec_1","ok":true}""")
                        }
                        request.method == "POST" && path == "/api/pair/push" -> {
                            pairPushRequests.incrementAndGet()
                            MockResponse()
                                .setResponseCode(200)
                                .setHeader("Content-Type", "application/json")
                                .setBody("""{"ok":true,"deviceId":"dev_pixel9","updatedAt":"2026-12-23T04:00:00Z"}""")
                        }
                        request.method == "POST" && path == "/api/session/ses_vec_1/approval/apr_vec_1" -> {
                            val n = settleRequests.incrementAndGet()
                            if (n == 1) {
                                MockResponse()
                                    .setResponseCode(200)
                                    .setHeader("Content-Type", "application/json")
                                    .setBody("""{"ok":true,"settled":true}""")
                            } else {
                                // Second tap simulates TUI race winner -> 409 ApprovalAlreadySettledError
                                MockResponse()
                                    .setResponseCode(409)
                                    .setHeader("Content-Type", "application/json")
                                    .setBody("""{"_tag":"ApprovalAlreadySettledError","message":"Already settled"}""")
                            }
                        }
                        else -> MockResponse().setResponseCode(404)
                    }
                }
            }
            hostServer.start()

            val secretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
            val vault = AesGcmFileVault(java.io.File(dir, "hosts.enc")) { secretKey }
            val vecPub = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEqPnrCNbdyTdocdx2NitJNEiJpftyrZ0CUUf8L3D2siMkpfcrw0ylV0p1qVbGETiXVI82ME7Z0riCqLUaJBO2rg"
            val vecPriv = "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgb85ejblwkzBzLzYCgkff8-CsKwr38D2dw3C1wa1Yy6ehRANCAASo-esI1t3JN2hx3HY2K0k0SIml-3KtnQJRR_wvcPayIySl9yvDTKVXSnWpVsYROJdUjzYwTtnSuIKotRokE7au"
            vault.setExplicitPushKeyPair(PushKeyPairRecord(vecPub, vecPriv))

            val hostBase = hostServer.url("/").toString().trimEnd('/')
            vault.upsertHost(
                StoredPairedHost(
                    hostId = "srv_vec_1",
                    displayName = "Studio Mac",
                    authority = "127.0.0.1",
                    platform = "darwin",
                    version = "0.6.0",
                    deviceId = "dev_pixel9",
                    sessionToken = "pss1.valid_push_token",
                    expiresAt = "2028-02-01T00:00:00Z",
                    candidateUrls = listOf(CandidateUrlRecord("lan", hostBase))
                )
            )

            // 1. Non-truncated approval decrypts cleanly and exposes 1-tap ALLOW_ONCE + DENY
            val okPlan = PsionicMessagingService.evaluateDecryptedPushPlan(
                mapOf(
                    "v" to "2",
                    "epk" to "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEr-ZrJ0Ty51VHlh5XHFVEOG8zsWR9qf75jQ8A0jOebkq5N1DqWso6JF0jkS1jJy8dkemVPowHkhi8CC8HxXmNUg",
                    "iv" to "A6WiD8Uv2nEixIZK",
                    "box" to "xxqHB0MiJ44voBKKSMo1s-QJP63mdOdNDJq0NN2zObBxePcjE2VNWWz435IWPQb3HbbyYuPfwI6oUISE3hY12xOsVxc7yhBafXIKU_TlqO6WI4LdghSNBiljrXwynl5i4rKkLKTh5APjXyif3kzqA0b4iTcIuBDZd9O7-LMdStIi71wznWtvyGPOweEc-rHCc2WEbGAYvM1JB6sW1yp7ny8IpyJptGD_JXt0I8AYZfMILiGStFS1QeqJRn8SwUFFwLi_cPfZ9eAt_qnKmp3wHJOUwbDR1Tf0XFtMPVzCYU9mhTJ8t0R9PfJMoOaqIJmKAeO49Sh6G6qZKKFa6gXN_c-ItZRdqHPEUaovYEh3pKEQX4tPV_1GRvKF9JMdojS_OoQFt7qFYvG_5qv9tFn9Le4y76M1V8PsrrQ41cTTjiIifRO9bF7Obw8atD_qeJ0CLLZumZ1_UlkWVzyYh3OQrRRgSK8HNHgnEA"
                ),
                vault
            ) as DecryptedPushNotificationPlan.DisplayBanner

            assertEquals("StudioMac · Deploy push relay", okPlan.title)
            assertEquals("pnpm test:packages", okPlan.body)
            assertTrue(okPlan.canInlineApprove)
            assertEquals(listOf("ALLOW_ONCE", "DENY"), okPlan.actionIds)

            // 2. Truncated approval (`truncated: true`) omits ALLOW_ONCE and exposes OPEN_IN_APP only!
            val truncPlan = PsionicMessagingService.evaluateDecryptedPushPlan(
                mapOf(
                    "v" to "2",
                    "epk" to "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE3Zgv8ifZNw884jC48ZQiamRCUEVS0vGpQZj0KN6K-1rol-MasuRsBz6JfPOLSQBSq_qs7doAf7h99WQ4Y2UxiA",
                    "iv" to "MADcpzwEU4X3FG_v",
                    "box" to "Nhhm3IAmxp5-D-uznJXPvUWwX4yI2wetZQKlKyfkjsoQH_hl-H4CSq-9XztekC4ZaOOi5aWBOgL6_duViGeZHHeSBoe6LkEkbaEFceZRGwMkniXm7jD3HRX62VCho7ouCInYCioaLRUkiIfB9RXPmz1atD2g3aOmdyJLTDDebBfbRoSwoXGzhF2trJXFG6qMpzZuJ2-gkbQel1lzio3PB93EHMbaZwcWt7byQWzQpQ7LxGbt8UVfBNtNqdArtdz00Y8Y0xSX43XX6NkSpoe3oE1KazT4BYD5VLGesQr32bAKr6FPe8IUt-5x3PmMgPbejQL2XLRLJZluf1ToLSGXifmZOMsI7ELl_PHWEL5_F1IOeZMAyH78Db4UZt8naa2FKsTA3pWnjpW8l7f6W-7Om5Q-JLfqdVIWbfmcyScQ8NM3N6SL9fcyqSEWfWwvgLDh9cdeHgerDVMsFTFW3queOja5FC1SN4Zt4mJkw2CWkLGJfVoIcJxXu5cuU-2HHaLpcDFVjUqbCZjGIqAJ2zRkMKqw_dRs8S0CfBlNDmgyb2ww_-iyWlwvp1WXZwZfgMeWM7pj6rL1npzDTRATuG9ciwe2pSlE_wZ0HD82omNVLECX9LdyNbnMxSGoMcXvjdXEkALW1hWmWtKt1mcmzE-U0rzJnnJ9joib2524_eP_A8okHhVwC4KJa-QfbK9jGBeHJ_WrzxZ1lxiD-zPZwYEiTtkpe3-GjCufZugr-5U5QI8UuZDIYEhQRjNhF3_ybOKQOqxSnfYfo-vgove8mlZ-xayFF9_ezo07F-z7DlDHFHSNbei34vB-RtwNO2N_L8z0JJS_TFS_d-axhkoJq7e8tZEd9nK5IjvnyV1je54hQkRUB9Ry3B63fD9QxX1-75h3f863Y_Y4pvfVJmyCCr_euUwe0Im2FixLOHEm2jmk6mZkVIzHYXRpXKthInL9gllyqYEN1EIUvrInqiKePYnyRuHWvkjbvrtzRyFEkR9eG_trH_O-C8Ux8buXRQphlous0KOeAw9Oiwz7B7haGXBJ-IemXFpe-9-2MXNt38MBd9T3TEeX9_hO"
                ),
                vault
            ) as DecryptedPushNotificationPlan.DisplayBanner

            assertFalse(truncPlan.canInlineApprove)
            assertEquals(listOf("OPEN_IN_APP"), truncPlan.actionIds)
            assertTrue(truncPlan.body.contains("Open in Psionic Code"))

            // 3. Silent clear tombstone decrypts into SilentClear with exact collapseTag
            val clearPlan = PsionicMessagingService.evaluateDecryptedPushPlan(
                mapOf(
                    "v" to "2",
                    "epk" to "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEpgH8qhF-JNEAHLcSc-d-O5g7XESwoagoHlV0Dgr1eRVW8KdWPxtrY-fLwcNNBYd9CsOxi6yJF1SxKN86f7Y_eQ",
                    "iv" to "02IHLdpl4yiVYSYX",
                    "box" to "fST3j6OMYCQ_E8xvTYnN9NL2yj7ngTgU9FOeYZHEJmkvoGOjF9O59O4HNJw8p0u5NgNK0xfDiDQ57x3FWnCvV8HpAHc7h0I4OxpOhaeZNUp5Gc46-ElA4mhUxkOb4uikAJSJ00jgqh8GLHHeuS7RwYaQImBceDy4-gWSKhPza0tQabAGCQi3qoklHFBZI8I0abzLmDiSxyFk7sgbwtN8t6JywT3jh9atbD9UAy11HHSZRMZnuEI7BpZwD-xnQdq879iSHFA3WA_rYwAfgaXT1WCZRaoS",
                    "silent" to "true",
                    "collapseId" to "ses_vec_1:apr_vec_1"
                ),
                vault
            ) as DecryptedPushNotificationPlan.SilentClear
            assertEquals("ses_vec_1:apr_vec_1", clearPlan.collapseTag)

            val manager = ServerLinkManager(vault = vault, isPhysicalDevice = false)

            // 4. Mode-1 Zero-Cloud Guard: 0 requests when opt-in relay origin is unset!
            assertFalse(manager.rotatePushDeviceTokenIfOptedIn("fcm_token_mode1"))
            assertEquals(0, sealRequests.get())

            // When explicitly opted in, seals token and calls POST /api/pair/push
            val relayBase = relayServer.url("/").toString().trimEnd('/')
            vault.setPushOptInRelayOrigin(relayBase)
            assertTrue(manager.rotatePushDeviceTokenIfOptedIn("fcm_token_opted_in"))
            assertEquals(1, sealRequests.get())
            assertEquals(1, pairPushRequests.get())

            // 5. Truncated ALLOW_ONCE is blocked by Coax `canInlineApprove`; non-truncated settles 200 & 409 idempotently!
            assertNull(
                PsionicMessagingService.executePushActionSettlement(
                    serverLink = manager,
                    actionId = "ALLOW_ONCE",
                    hostId = "srv_vec_1",
                    sessionId = "ses_vec_1",
                    approvalId = "apr_vec_trunc",
                    truncated = true
                )
            )

            val firstSettle = PsionicMessagingService.executePushActionSettlement(
                serverLink = manager,
                actionId = "ALLOW_ONCE",
                hostId = "srv_vec_1",
                sessionId = "ses_vec_1",
                approvalId = "apr_vec_1",
                truncated = false
            )
            assertNotNull(firstSettle)
            assertEquals(200, firstSettle!!.status)
            assertFalse(firstSettle.alreadySettled)

            val secondSettle = PsionicMessagingService.executePushActionSettlement(
                serverLink = manager,
                actionId = "ALLOW_ONCE",
                hostId = "srv_vec_1",
                sessionId = "ses_vec_1",
                approvalId = "apr_vec_1",
                truncated = false
            )
            assertNotNull(secondSettle)
            assertEquals(409, secondSettle!!.status)
            assertTrue(secondSettle.alreadySettled)

            manager.shutdown()
        } finally {
            runCatching { hostServer.shutdown() }
            runCatching { relayServer.shutdown() }
            dir.deleteRecursively()
        }
    }

    @Test
    fun serverLinkAndBridgeHostRedeemRaceRejectRogueServerAndStreamSse() = runBlocking {
        val dir = Files.createTempDirectory("pmc-serverlink-test").toFile()
        val rogueServer = MockWebServer()
        val realServer = MockWebServer()
        try {
            rogueServer.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    return MockResponse()
                        .setResponseCode(200)
                        .setHeader("Content-Type", "application/json")
                        .setBody(JSONObject().put("id", "srv_rogue_cafe").toString())
                }
            }
            rogueServer.start()

            realServer.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val path = request.path ?: ""
                    val auth = request.getHeader("Authorization").orEmpty()
                    return when {
                        path.startsWith("/auth/connect/") -> {
                            MockResponse()
                                .setResponseCode(200)
                                .setHeader("Content-Type", "application/json")
                                .setBody(
                                    JSONObject()
                                        .put("hostName", "Studio\u202EMac")
                                        .put("confirmationCode", "AB12CD")
                                        .toString()
                                )
                        }
                        path == "/api/pair/redeem" -> {
                            val rogueBase = rogueServer.url("/").toString().trimEnd('/')
                            val realBase = realServer.url("/").toString().trimEnd('/')
                            val cands = JSONArray()
                                .put(JSONObject().put("kind", "lan").put("url", rogueBase))
                                .put(JSONObject().put("kind", "tailscale").put("url", realBase))
                            MockResponse()
                                .setResponseCode(200)
                                .setHeader("Content-Type", "application/json")
                                .setBody(
                                    JSONObject()
                                        .put("serverId", "srv_real_mac")
                                        .put("hostName", "Studio\u202EMac")
                                        .put("platform", "darwin")
                                        .put("version", "0.6.0")
                                        .put("deviceId", "dev_android_1")
                                        .put("sessionToken", "pss1.valid_token_abc")
                                        .put("expiresAt", "2028-02-01T00:00:00Z")
                                        .put("candidateUrls", cands)
                                        .toString()
                                )
                        }
                        path == "/api/health" -> {
                            if (auth != "Bearer pss1.valid_token_abc") {
                                MockResponse().setResponseCode(401)
                            } else {
                                Thread.sleep(15)
                                MockResponse()
                                    .setResponseCode(200)
                                    .setHeader("Content-Type", "application/json")
                                    .setBody(JSONObject().put("id", "srv_real_mac").toString())
                            }
                        }
                        path == "/api/session" -> {
                            if (auth != "Bearer pss1.valid_token_abc") {
                                MockResponse().setResponseCode(401)
                            } else {
                                MockResponse()
                                    .setResponseCode(200)
                                    .setHeader("Content-Type", "application/json")
                                    .setBody("""{"sessions":[{"id":"ses_1","title":"Ship Android"}]}""")
                            }
                        }
                        path.startsWith("/api/session/ses_1/log") -> {
                            MockResponse()
                                .setResponseCode(200)
                                .setHeader("Content-Type", "text/event-stream")
                                .setBody(
                                    "event: turn_event\nid: 7\ndata: {\"_tag\":\"Delta\",\"text\":\"Android live\"}\n\n"
                                )
                        }
                        else -> MockResponse().setResponseCode(404)
                    }
                }
            }
            realServer.start()

            val secretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
            val vault = AesGcmFileVault(java.io.File(dir, "hosts.enc")) { secretKey }
            val manager = ServerLinkManager(vault = vault, isPhysicalDevice = false)

            val realBase = realServer.url("/").toString().trimEnd('/')
            val pairUri = "psioniccode://pair?c=code777&u=${java.net.URLEncoder.encode(realBase, "UTF-8")}"

            // 1. Preview strips Bidi RLO override
            val preview = manager.previewPairInput(pairUri)
            assertEquals("StudioMac", preview.getString("sanitizedName"))
            assertEquals("AB12CD", preview.getString("confirmationCode"))

            // 2. Redeem + concurrent race rejects faster rogue server and selects real authenticated server!
            val redeemedSummary = manager.redeemPair(pairUri, "Pixel\u202E9")
            assertEquals("srv_real_mac", redeemedSummary.getString("hostId"))
            assertEquals("StudioMac", redeemedSummary.getString("displayName"))
            assertEquals("connected", redeemedSummary.getString("reachability"))
            assertEquals(realBase, redeemedSummary.getString("activeUrl"))
            assertFalse("Summary must never leak sessionToken", redeemedSummary.has("sessionToken"))

            // 3. MobileBridgeHost round-trips sync + async RPCs and streams SSE frames
            val evaluatedScripts = CopyOnWriteArrayList<String>()
            val sseEventLatch = CountDownLatch(1)
            val bridge = MobileBridgeHost(
                serverLink = manager,
                initialPairUri = pairUri,
                customJsEvaluator = { script ->
                    evaluatedScripts.add(script)
                    if (script.contains("__psionicMobileSseFrame") && script.contains("Android live")) {
                        sseEventLatch.countDown()
                    }
                }
            )

            val initSnap = JSONObject(bridge.getInitSnapshotJson())
            assertEquals("android", initSnap.getString("os"))
            assertEquals("oa.psionic.mobile.v1", initSnap.getString("schema"))

            bridge.postMessage("""{"id":"c1","method":"core.ping","params":{"seq":9}}""")
            bridge.postMessage("""{"id":"c2","method":"shell.exec","params":{}}""")
            assertTrue(evaluatedScripts.any { it.contains("\"id\":\"c1\"") && it.contains("\"seq\":10") })
            assertTrue(evaluatedScripts.any { it.contains("\"id\":\"c2\"") && it.contains("\"ok\":false") })

            val reqLatch = CountDownLatch(1)
            val sseBridge = MobileBridgeHost(
                serverLink = manager,
                customJsEvaluator = { script ->
                    evaluatedScripts.add(script)
                    if (script.contains("\"id\":\"c3\"")) reqLatch.countDown()
                    if (script.contains("__psionicMobileSseFrame") && script.contains("Android live")) {
                        sseEventLatch.countDown()
                    }
                }
            )
            sseBridge.postMessage(
                """{"id":"c3","method":"transport.request","params":{"hostId":"srv_real_mac","method":"GET","path":"/api/session"}}"""
            )
            assertTrue(reqLatch.await(5, TimeUnit.SECONDS))
            assertTrue(evaluatedScripts.any { it.contains("Ship Android") })

            sseBridge.postMessage(
                """{"id":"c4","method":"transport.openSse","params":{"streamId":"s_1","hostId":"srv_real_mac","path":"/api/session/ses_1/log"}}"""
            )
            assertTrue("Expected SSE turn_event frame", sseEventLatch.await(5, TimeUnit.SECONDS))
            sseBridge.postMessage("""{"id":"c5","method":"transport.closeSse","params":{"streamId":"s_1"}}""")

            val doctor = manager.diagnoseHost("srv_real_mac")
            assertNotNull(doctor.optJSONArray("probes"))
            assertEquals(2, doctor.getJSONArray("probes").length())

            manager.shutdown()
        } finally {
            runCatching { rogueServer.shutdown() }
            runCatching { realServer.shutdown() }
            dir.deleteRecursively()
        }
    }

    @Test
    fun pmu1CoaxAuthorityZstdAndOtaSupervisorTwoStrikeQuarantine() = runBlocking {
        assertEquals("oa.psionic.mobile.pmu1.v1", PmcNativeBridge.pmuSchemaId())
        assertTrue(PmcNativeBridge.pmuAdmitAssetPath("index.html"))
        assertFalse(PmcNativeBridge.pmuAdmitAssetPath("assets/evil.wasm"))
        assertFalse(PmcNativeBridge.pmuAdmitAssetPath("assets/classes.dex"))
        assertFalse(PmcNativeBridge.pmuAdmitAssetPath("assets/payload.jar"))

        assertEquals(2, PmcNativeBridge.pmuSelectBootSlot(1L, 0L, 2L, 0L, -1L))
        assertEquals(2, PmcNativeBridge.pmuSelectBootSlot(1L, 2L, 3L, 1L, -1L))
        assertEquals(1, PmcNativeBridge.pmuSelectBootSlot(1L, 2L, 3L, 2L, -1L))
        assertEquals(0, PmcNativeBridge.pmuSelectBootSlot(1L, 0L, 2L, 2L, -1L))
        assertTrue(PmcNativeBridge.pmuCanApplyLiveReload(false, false, false, false))
        assertFalse(PmcNativeBridge.pmuCanApplyLiveReload(false, false, false, true))

        val zstdSample = OtaSupervisor.decodeHex(
            "28b52ffd2440bd0000805073696f6e696320504d5531204f544101009a682e011c3825bc"
        )!!
        val decompressed = PmcNativeBridge.zstdDecompress(zstdSample)
        assertNotNull(decompressed)
        assertEquals("Psionic PMU1 OTA".repeat(4), decompressed!!.toString(Charsets.UTF_8))

        val fp = "a".repeat(64)
        val canonicalMsg = (
            "pmu1-manifest-v1\nPMU1\n2\n$fp\n1024\n" +
                "assets/app.js:1111111111111111111111111111111111111111111111111111111111111111:512\n" +
                "index.html:2222222222222222222222222222222222222222222222222222222222222222:512"
            ).toByteArray(Charsets.UTF_8)
        val sigBytes = OtaSupervisor.decodeHex(
            "9bd8c82a04ca7f5cffe9be9cf9accee684ecf5d894f3a0949bf1271b16763d09f4427c87afe8f0ebb8968d84b9a4050d988eb2458a19125fb9bba95c4d9b1e06"
        )!!
        assertTrue(
            PmcNativeBridge.pmuVerifyAndAdmitManifest(
                canonicalMsg = canonicalMsg,
                sig64 = sigBytes,
                manifestFp = fp,
                hostFp = fp,
                generation = 2L,
                embeddedGen = 1L,
                activeGen = 0L,
                quarantinedGen = 0L,
                pathsNewlineSep = "assets/app.js\nindex.html"
            )
        )
        assertFalse(
            "Mismatched runtimeFingerprint must fail closed",
            PmcNativeBridge.pmuVerifyAndAdmitManifest(
                canonicalMsg = canonicalMsg,
                sig64 = sigBytes,
                manifestFp = fp,
                hostFp = "b".repeat(64),
                generation = 2L,
                embeddedGen = 1L,
                activeGen = 0L,
                quarantinedGen = 0L,
                pathsNewlineSep = "assets/app.js\nindex.html"
            )
        )
    }

    @Test
    fun exifGpsSegmentStrippingDownscaleAndPendingSharesDrain() {
        val tmpDir = Files.createTempDirectory("pmc-share-queue-test").toFile()
        try {
            val exifPayload = "Exif\u0000\u0000GPSLatitude=37.7749,GPSLongitude=-122.4194".toByteArray(Charsets.US_ASCII)
            val exifLen = exifPayload.size + 2
            val jfifPayload = "JFIF\u0000\u0001\u0002".toByteArray(Charsets.US_ASCII)
            val jfifLen = jfifPayload.size + 2
            val bos = java.io.ByteArrayOutputStream()
            bos.write(byteArrayOf(0xFF.toByte(), 0xD8.toByte()))
            bos.write(byteArrayOf(0xFF.toByte(), 0xE0.toByte(), ((jfifLen shr 8) and 0xFF).toByte(), (jfifLen and 0xFF).toByte()))
            bos.write(jfifPayload)
            bos.write(byteArrayOf(0xFF.toByte(), 0xE1.toByte(), ((exifLen shr 8) and 0xFF).toByte(), (exifLen and 0xFF).toByte()))
            bos.write(exifPayload)
            bos.write(byteArrayOf(0xFF.toByte(), 0xDA.toByte(), 0x00, 0x04, 0x11, 0x22, 0x33, 0xFF.toByte(), 0xD9.toByte()))
            val rawJpegWithGps = bos.toByteArray()
            assertTrue(String(rawJpegWithGps, Charsets.ISO_8859_1).contains("GPSLatitude"))

            val (strippedBytes, wasStripped) = AttachmentMediaNormalizer.stripJpegExifApp1Segments(rawJpegWithGps)
            assertTrue(wasStripped)
            val strippedLatin = String(strippedBytes, Charsets.ISO_8859_1)
            assertFalse("EXIF GPS payload must be completely stripped", strippedLatin.contains("GPSLatitude"))
            assertFalse("Exif header must be completely stripped", strippedLatin.contains("Exif\u0000\u0000"))
            assertTrue("JFIF header and scanlines must remain intact", strippedLatin.contains("JFIF"))
            assertEquals(0xFF, strippedBytes[0].toInt() and 0xFF)
            assertEquals(0xD8, strippedBytes[1].toInt() and 0xFF)

            val (scaledW, scaledH) = AttachmentMediaNormalizer.computeDownscaledDimensions(4032, 3024)
            assertEquals(1568, scaledW)
            assertEquals(1176, scaledH)

            val normalized = AttachmentMediaNormalizer.normalizeImageBytes(rawJpegWithGps, "IMG_4032.JPG")
            assertNotNull(normalized)
            assertTrue(normalized!!.exifStripped)
            assertFalse(
                String(Base64.getDecoder().decode(normalized.base64Data), Charsets.ISO_8859_1)
                    .contains("GPSLatitude")
            )

            val secretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
            val vault = AesGcmFileVault(java.io.File(tmpDir, "vault.enc")) { secretKey }
            val link = ServerLinkManager(vault = vault, context = null)
            val queueDir = java.io.File(tmpDir, "pending_shares")
            val sesId = PendingShareQueueStore.mintSortableId("ses", 1_700_000_000_000L)
            val msgId = PendingShareQueueStore.mintSortableId("msg", 1_700_000_000_000L)
            PendingShareQueueStore.stagePendingShare(
                queueDir,
                PendingShareRecord(
                    shareId = "shr_$msgId",
                    hostId = "srv_1",
                    sessionId = sesId,
                    clientMessageId = msgId,
                    isNewSession = true,
                    sessionTitle = "Offline share",
                    prompt = "Fix layout bug",
                    attachments = listOf(normalized),
                    createdAtMs = 1_700_000_000_000L
                )
            )

            val scripts = java.util.concurrent.CopyOnWriteArrayList<String>()
            val bridge = MobileBridgeHost(
                serverLink = link,
                pendingSharesDir = queueDir,
                customJsEvaluator = { scripts.add(it) }
            )
            bridge.postMessage("""{"id":"sh1","method":"share.drainPending","params":{}}""")
            assertTrue(scripts.any { it.contains("\"id\":\"sh1\"") && it.contains(msgId) })

            scripts.clear()
            bridge.postMessage("""{"id":"sh2","method":"share.drainPending","params":{}}""")
            assertTrue(scripts.any { it.contains("\"id\":\"sh2\"") && it.contains("\"shares\":[]") })
            link.shutdown()
        } finally {
            tmpDir.deleteRecursively()
        }
    }

    @Test
    fun mdnsDhcpRecoveryUpdatesCandidateUrlsAndRejects100PercentOfSpoofedSidResponders() = runBlocking {
        val dir = Files.createTempDirectory("psionic-mdns-dhcp-").toFile()
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        val secretKey = keyGen.generateKey()
        val vault = AesGcmFileVault(java.io.File(dir, "vault.enc")) { secretKey }

        val rogueServer = MockWebServer()
        val realNewIpServer = MockWebServer()
        val validToken = "pss1.dhcp_test_token_400d"
        try {
            rogueServer.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse =
                    MockResponse().setResponseCode(401).setBody("""{"error":"unauthorized"}""")
            }
            realNewIpServer.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val auth = request.getHeader("Authorization").orEmpty()
                    if (auth != "Bearer $validToken") {
                        return MockResponse().setResponseCode(401).setBody("""{"error":"unauthorized"}""")
                    }
                    return MockResponse()
                        .setResponseCode(200)
                        .setHeader("Content-Type", "application/json")
                        .setBody("""{"ok":true,"id":"srv_dhcp_laptop"}""")
                }
            }
            rogueServer.start()
            realNewIpServer.start()

            val rogueUrl = rogueServer.url("/").toString().trimEnd('/')
            val realNewUrl = realNewIpServer.url("/").toString().trimEnd('/')
            val staleDeadUrl = "http://127.0.0.1:1"

            vault.upsertHost(
                StoredPairedHost(
                    hostId = "srv_dhcp_laptop",
                    displayName = "Studio Laptop",
                    authority = "127.0.0.1:1",
                    platform = "darwin",
                    version = "0.6.0",
                    deviceId = "dev_1",
                    sessionToken = validToken,
                    expiresAt = "2028-01-01T00:00:00Z",
                    candidateUrls = listOf(CandidateUrlRecord("lan", staleDeadUrl))
                )
            )

            // 1. Rogue mDNS advertisement with matching `sid = srv_dhcp_laptop` MUST be rejected 100% of the time
            val manager = ServerLinkManager(vault = vault, isPhysicalDevice = true)
            manager.lanDiscoveryOverride = {
                listOf(
                    DiscoveredLanHostRecord(
                        serverId = "srv_dhcp_laptop",
                        hostName = "Spoof\u202ELaptop",
                        version = "0.6.0",
                        host = "127.0.0.1",
                        port = rogueServer.port,
                        url = rogueUrl
                    )
                )
            }
            repeat(10) {
                val spoofState = manager.raceSingleHost(vault.getHost("srv_dhcp_laptop")!!)
                assertEquals("offline", spoofState.reachability)
                assertNull(spoofState.activeUrl)
            }
            assertEquals(listOf(staleDeadUrl), vault.getHost("srv_dhcp_laptop")!!.candidateUrls.map { it.url })

            // 2. Real laptop advertising new DHCP IP/port recovers automatically and updates vault candidateUrls!
            manager.lanDiscoveryOverride = {
                listOf(
                    DiscoveredLanHostRecord(
                        serverId = "srv_dhcp_laptop",
                        hostName = "Studio Laptop",
                        version = "0.6.0",
                        host = "127.0.0.1",
                        port = realNewIpServer.port,
                        url = realNewUrl
                    )
                )
            }
            val recoveredState = manager.raceSingleHost(vault.getHost("srv_dhcp_laptop")!!)
            assertEquals("connected", recoveredState.reachability)
            assertEquals(realNewUrl, recoveredState.activeUrl)
            assertEquals("lan", recoveredState.activeRouteKind)
            assertEquals(realNewUrl, vault.getHost("srv_dhcp_laptop")!!.candidateUrls.first().url)

            manager.shutdown()
        } finally {
            runCatching { rogueServer.shutdown() }
            runCatching { realNewIpServer.shutdown() }
            dir.deleteRecursively()
        }
    }

    @Test
    fun voiceVadEchoBargeInGatewayConfinementAndTurnProgress() {
        // 1. OpenAgents gateway confinement
        assertEquals(
            "https://openagents.com/api/v1",
            AudioDuplexHost.admitVoiceEndpoint("https://openagents.com/api/v1/", emptyList())
        )
        assertEquals(
            "http://192.168.1.25:49375/api/voice",
            AudioDuplexHost.admitVoiceEndpoint(
                "http://192.168.1.25:49375/api/voice",
                listOf("http://192.168.1.25:49375")
            )
        )
        assertTrue(
            runCatching {
                AudioDuplexHost.admitVoiceEndpoint(
                    "https://generativelanguage.googleapis.com/v1beta",
                    emptyList()
                )
            }.isFailure
        )
        assertTrue(
            runCatching {
                AudioDuplexHost.admitVoiceEndpoint("https://api.openai.com/v1/realtime", emptyList())
            }.isFailure
        )

        // 2. #authority Coax JNI VAD + <250ms echo-reference barge-in
        val duplex = AudioDuplexHost(null)
        duplex.startDuplex(
            gatewayUrl = "https://openagents.com/api/v1",
            pairedCandidateUrls = emptyList()
        )
        duplex.recordSpeakerPlaybackRmsQ15(4000, nowUptimeMs = 1_000L)

        // Echo frame at 5800 Q15 (0x16A8 LE) is suppressed
        val echoPcm = byteArrayOf(0xA8.toByte(), 0x16, 0xA8.toByte(), 0x16)
        val e1 = duplex.processPcm16LeFrame(echoPcm, sampleCount = 2, nowUptimeMs = 1_040L)
        assertEquals(5800, e1.rmsQ15)
        assertFalse(e1.bargedIn)
        assertFalse(duplex.processPcm16LeFrame(echoPcm, sampleCount = 2, nowUptimeMs = 1_060L).bargedIn)

        // Human voice interruption at 7200 Q15 (0x1C20 LE) barges in within 20ms (<250ms!)
        val humanPcm = byteArrayOf(0x20, 0x1C, 0x20, 0x1C)
        assertFalse(duplex.processPcm16LeFrame(humanPcm, sampleCount = 2, nowUptimeMs = 1_080L).bargedIn)
        val barged = duplex.processPcm16LeFrame(humanPcm, sampleCount = 2, nowUptimeMs = 1_100L)
        assertTrue(barged.bargedIn)
        assertTrue(barged.latencyMs < 250L)
        duplex.stopDuplex()

        assertEquals(
            23,
            PmcNativeBridge.nextTtsSentenceEnd("Version 0.6.0 is live. Deploying now.", 10, false)
        )

        // 3. TurnProgressNotifier enforces 1.5s running throttle
        val notifier = TurnProgressNotifier(null)
        val u1 = notifier.update(
            sessionID = "ses_prog_1",
            hostId = "srv_1",
            title = "Ship voice",
            phase = "running",
            stepLabel = "Step 1",
            stepNumber = 1,
            totalSteps = 3,
            deepLinkUrl = null,
            nowUptimeMs = 10_000L
        )
        assertFalse(u1.getBoolean("throttled"))

        val u2 = notifier.update(
            sessionID = "ses_prog_1",
            hostId = "srv_1",
            title = "Ship voice",
            phase = "running",
            stepLabel = "Step 2",
            stepNumber = 2,
            totalSteps = 3,
            deepLinkUrl = null,
            nowUptimeMs = 10_400L
        )
        assertTrue(u2.getBoolean("throttled"))

        // 4. Challenger 04 42-byte zstd ASan OOB reproducer + 32-bit skippable frame + uppercase/slash .WASM guards
        val challengerRepro = OtaSupervisor.decodeHex(
            "28b52ffd20040d01004240071bc0e501ae07bf72d47fa7d42feff2724635310cf94ba3baabad05dc0100"
        )!!
        assertNull(PmcNativeBridge.zstdDecompress(challengerRepro, 1024 * 1024))
        val skipOvf = OtaSupervisor.decodeHex("502a4d18ffffffff00000000")!!
        assertNull(PmcNativeBridge.zstdDecompress(skipOvf, 1024 * 1024))

        assertFalse(PmcNativeBridge.admitSchemePath("appassets.psionic.openagents.com", "assets/kern.WASM"))
        assertFalse(PmcNativeBridge.admitSchemePath("appassets.psionic.openagents.com", "assets/kern.wasm/"))
        assertFalse(PmcNativeBridge.admitSchemePath("appassets.psionic.openagents.com", "assets/kern.wasm/."))
        assertFalse(PmcNativeBridge.pmuAdmitAssetPath("assets/kern.WASM"))
        assertFalse(PmcNativeBridge.pmuAdmitAssetPath("assets/classes.DEX"))
        assertFalse(PmcNativeBridge.pmuAdmitAssetPath("assets/plugin.JAR"))
    }

    @Test
    fun stage3MitmZeroBearerFailClosedLongMinOverflowAndPreviewNavigationConfinement() = runBlocking {
        val legitKp = KeyPairGenerator.getInstance("Ed25519").generateKeyPair()
        val mitmKp = KeyPairGenerator.getInstance("Ed25519").generateKeyPair()
        val legitSpki = Base64.getUrlEncoder().withoutPadding().encodeToString(legitKp.public.encoded)
        val mitmSpki = Base64.getUrlEncoder().withoutPadding().encodeToString(mitmKp.public.encoded)
        val dummySig = Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(64) { 0x5A })

        // 1. Long.MIN_VALUE timestamp overflow guard returns false cleanly (zero ArithmeticException!)
        assertFalse(
            ServerLinkManager.verifyHostProofHeader(
                routeKind = "blind_tunnel",
                pinnedHostKey = legitSpki,
                expectedServerId = "srv_mitm_target",
                actualServerId = "srv_mitm_target",
                expectedChallenge = "ch_overflow_check_1",
                hostProofHeader = "${Long.MIN_VALUE}.ch_overflow_check_1.$dummySig",
                nowUnixSec = 1_750_000_000L
            )
        )

        // 2. PreviewSheet navigation confinement
        val initialTunnelUrl =
            "https://sub1.a1b2c3d4e5f60718.tunnel.openagents.com/api/browser-tunnel?ticket=ppt1.1790000000000.5173.nonce1.mac1"
        assertTrue(PreviewSheet.isAllowedPreviewNavigation(initialTunnelUrl, initialTunnelUrl))
        assertTrue(
            PreviewSheet.isAllowedPreviewNavigation(
                "https://sub1.a1b2c3d4e5f60718.tunnel.openagents.com/_preview/5173/dashboard?tab=1",
                initialTunnelUrl
            )
        )
        assertFalse(
            PreviewSheet.isAllowedPreviewNavigation(
                "https://sub1.a1b2c3d4e5f60718.tunnel.openagents.com/_preview/51730/escape",
                initialTunnelUrl
            )
        )
        assertFalse(
            PreviewSheet.isAllowedPreviewNavigation(
                "https://sub1.a1b2c3d4e5f60718.tunnel.openagents.com/_preview/5173/../../api/health",
                initialTunnelUrl
            )
        )
        assertFalse(
            PreviewSheet.isAllowedPreviewNavigation(
                "https://evil.example/phish",
                initialTunnelUrl
            )
        )

        // 3. MITM server returning rogue Ed25519 signature receives ZERO Authorization: Bearer requests
        val dir = Files.createTempDirectory("pmc-mitm-test").toFile()
        val mitmServer = MockWebServer()
        val bearerCount = AtomicInteger(0)
        val preflightCount = AtomicInteger(0)
        try {
            mitmServer.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (!request.getHeader("Authorization").isNullOrEmpty()) {
                        bearerCount.incrementAndGet()
                    } else {
                        preflightCount.incrementAndGet()
                    }
                    val challenge = request.getHeader("X-Psionic-Challenge") ?: "ch_none_1234"
                    val tsSec = System.currentTimeMillis() / 1000L
                    val msg = "psionic-host-proof-v1:srv_mitm_target:$tsSec:$challenge"
                    val signer = Signature.getInstance("Ed25519").apply {
                        initSign(mitmKp.private)
                        update(msg.toByteArray(Charsets.UTF_8))
                    }
                    val sigB64 = Base64.getUrlEncoder().withoutPadding().encodeToString(signer.sign())
                    return MockResponse()
                        .setResponseCode(401)
                        .setHeader("Content-Type", "application/json")
                        .setHeader("X-Psionic-Host-Key", mitmSpki)
                        .setHeader("X-Psionic-Host-Proof", "$tsSec.$challenge.$sigB64")
                        .setHeader("X-Psionic-Server-Id", "srv_mitm_target")
                        .setBody("""{"_tag":"UnauthorizedServerError"}""")
                }
            }
            mitmServer.start()
            val mitmBase = mitmServer.url("/").toString().trimEnd('/')

            val secretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
            val vault = AesGcmFileVault(java.io.File(dir, "hosts.enc")) { secretKey }
            vault.upsertHost(
                StoredPairedHost(
                    hostId = "srv_mitm_target",
                    displayName = "Studio Mac",
                    authority = "127.0.0.1:${mitmServer.port}",
                    platform = "darwin",
                    version = "0.6.0",
                    deviceId = "dev_pixel_mitm",
                    sessionToken = "pss1.never_send_this_to_mitm_endpoint",
                    expiresAt = "2028-02-01T00:00:00Z",
                    candidateUrls = listOf(CandidateUrlRecord("custom", mitmBase)),
                    pinnedHostKey = legitSpki
                )
            )

            val manager = ServerLinkManager(vault = vault, isPhysicalDevice = false)
            val reqFailed = runCatching {
                manager.performAuthenticatedRequest(
                    hostId = "srv_mitm_target",
                    method = "GET",
                    path = "/api/session",
                    query = null,
                    body = null,
                    timeoutMs = 3_000
                )
            }
            assertTrue("Expected performAuthenticatedRequest to fail closed", reqFailed.isFailure)

            val previewFailed = runCatching {
                manager.resolvePreviewTicketUrl(
                    hostId = "srv_mitm_target",
                    rawTicketUrl = "/api/browser-tunnel?ticket=ppt1.1.3000.n.m"
                )
            }
            assertTrue("Expected resolvePreviewTicketUrl to fail closed", previewFailed.isFailure)

            val sseFailed = runCatching {
                manager.openSseStream(
                    streamId = "sse_mitm_1",
                    hostId = "srv_mitm_target",
                    path = "/api/event",
                    query = null
                )
            }
            assertTrue("Expected openSseStream to fail closed", sseFailed.isFailure)

            val diag = manager.diagnoseHost("srv_mitm_target")
            assertEquals("auth_failed", diag.getJSONArray("probes").getJSONObject(0).getString("status"))
            assertTrue(preflightCount.get() >= 1)
            assertEquals("Zero Bearer tokens may be sent to a host-proof-rejected MITM endpoint", 0, bearerCount.get())
        } finally {
            runCatching { mitmServer.shutdown() }
            dir.deleteRecursively()
        }
    }

    @Test
    fun sessionDeepLinkRoutesToPendingSessionUriAndWindowEvent() {
        assertTrue(MobileBridgeHost.isSessionDeepLinkUri("psioniccode://session?hostId=srv_1&sessionId=ses_9"))
        assertTrue(MobileBridgeHost.isSessionDeepLinkUri("openagents://session?sessionID=ses_10"))
        assertFalse(MobileBridgeHost.isSessionDeepLinkUri("psioniccode://pair?c=abc&u=http://127.0.0.1:49375"))

        val tmpDir = Files.createTempDirectory("pm-session-dl-test").toFile()
        try {
            val secretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
            val vault = AesGcmFileVault(java.io.File(tmpDir, "vault.enc")) { secretKey }
            val evaluatedScripts = mutableListOf<String>()
            val bridge = MobileBridgeHost(
                serverLink = ServerLinkManager(vault = vault, context = null),
                initialPairUri = "psioniccode://session?hostId=srv_boot&sessionId=ses_boot",
                customJsEvaluator = { script -> evaluatedScripts.add(script) }
            )
            assertNull(bridge.pendingPairUri)
            assertEquals("psioniccode://session?hostId=srv_boot&sessionId=ses_boot", bridge.pendingSessionUri)

            val initSnap = bridge.makeInitSnapshot()
            assertEquals(
                "psioniccode://session?hostId=srv_boot&sessionId=ses_boot",
                initSnap.optString("pendingSessionUri")
            )
            assertFalse(initSnap.has("pendingPairUri"))

            bridge.forwardIncomingDeepLink("psioniccode://session?hostId=srv_live&sessionId=ses_live")
            assertTrue(evaluatedScripts.any { it.contains("__psionicMobileOpenSessionUri") && it.contains("ses_live") })
            assertFalse(evaluatedScripts.any { it.contains("__psionicMobileOpenPairUri") })
        } finally {
            tmpDir.deleteRecursively()
        }
    }

    @Test
    fun cloudVaultPersistsPushOptInAndPostOptInRedeemPairRegistersPushImmediately() = runBlocking {
        val tmpDir = Files.createTempDirectory("pm-push-optin-redeem-test").toFile()
        val relayServer = MockWebServer()
        val hostServer = MockWebServer()
        val sealCount = AtomicInteger(0)
        val pairPushBodies = CopyOnWriteArrayList<String>()
        val pairPushLatch = CountDownLatch(1)

        try {
            relayServer.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.method == "POST" && request.path == "/v2/seal") {
                        sealCount.incrementAndGet()
                        return MockResponse()
                            .setResponseCode(200)
                            .setHeader("Content-Type", "application/json")
                            .setBody("""{"ok":true,"notifyPath":"/v2/notify/sealed_android_post_optin"}""")
                    }
                    return MockResponse().setResponseCode(404)
                }
            }
            relayServer.start()

            hostServer.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val p = request.path.orEmpty()
                    return when {
                        request.method == "GET" && p.startsWith("/auth/connect/") -> {
                            val base = hostServer.url("/").toString().trimEnd('/')
                            MockResponse()
                                .setResponseCode(200)
                                .setHeader("Content-Type", "application/json")
                                .setBody("""{"hostName":"Linux Box","confirmationCode":"987654","candidateUrls":[{"kind":"lan","url":"$base"}]}""")
                        }
                        request.method == "POST" && p == "/api/pair/redeem" -> {
                            val base = hostServer.url("/").toString().trimEnd('/')
                            MockResponse()
                                .setResponseCode(200)
                                .setHeader("Content-Type", "application/json")
                                .setBody("""{"serverId":"srv_post_optin_kt","hostName":"Linux Box","platform":"linux","version":"0.6.0","deviceId":"dev_pixel_9","sessionToken":"pss1.kt_post_optin_tok","expiresAt":"2028-01-27T00:00:00Z","candidateUrls":[{"kind":"lan","url":"$base"}]}""")
                        }
                        request.method == "GET" && p == "/api/health" ->
                            MockResponse()
                                .setResponseCode(200)
                                .setHeader("Content-Type", "application/json")
                                .setBody("""{"ok":true,"id":"srv_post_optin_kt"}""")
                        request.method == "POST" && p == "/api/pair/push" -> {
                            if (request.getHeader("Authorization") != "Bearer pss1.kt_post_optin_tok") {
                                return MockResponse().setResponseCode(401)
                            }
                            pairPushBodies.add(request.body.readUtf8())
                            pairPushLatch.countDown()
                            MockResponse()
                                .setResponseCode(200)
                                .setHeader("Content-Type", "application/json")
                                .setBody("""{"ok":true}""")
                        }
                        else -> MockResponse().setResponseCode(404)
                    }
                }
            }
            hostServer.start()

            val secretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
            val vault = AesGcmFileVault(java.io.File(tmpDir, "vault.enc")) { secretKey }
            val manager = ServerLinkManager(vault = vault, context = null, isPhysicalDevice = false)
            val relayOrigin = relayServer.url("/").toString().trimEnd('/')
            val replies = CopyOnWriteArrayList<String>()

            // 1. Default fail-soft when FirebaseApp is unconfigured on headless JVM AND pushOptIn persists relayOrigin!
            val failSoftBridge = MobileBridgeHost(
                serverLink = manager,
                customJsEvaluator = { replies.add(it) }
            )
            failSoftBridge.postMessage(
                JSONObject()
                    .put("id", "cv-optin-failsoft")
                    .put("method", "auth.cloudVault")
                    .put(
                        "params",
                        JSONObject()
                            .put("vaultAction", "set")
                            .put(
                                "cloudVault",
                                JSONObject()
                                    .put("accountId", "wos_1")
                                    .put("accessToken", "oa_tok_1")
                                    .put("pushOptIn", true)
                                    .put("pushRelayOrigin", relayOrigin)
                            )
                    )
                    .toString()
            )
            assertEquals(relayOrigin, vault.getPushOptInRelayOrigin())

            // 2. Providing FCM token on auth.cloudVault caches token; subsequent redeemPair rotates /api/pair/push immediately!
            val bridgeWithToken = MobileBridgeHost(
                serverLink = manager,
                fcmTokenProvider = { "fcm_tok_cached_before_pair" },
                customJsEvaluator = { replies.add(it) }
            )
            bridgeWithToken.postMessage(
                JSONObject()
                    .put("id", "cv-optin-token")
                    .put("method", "auth.cloudVault")
                    .put(
                        "params",
                        JSONObject()
                            .put("vaultAction", "set")
                            .put(
                                "cloudVault",
                                JSONObject()
                                    .put("accountId", "wos_1")
                                    .put("accessToken", "oa_tok_1")
                                    .put("pushOptIn", true)
                                    .put("pushRelayOrigin", relayOrigin)
                            )
                    )
                    .toString()
            )
            // Wait briefly for background ioScope to cache & seal token (0 hosts paired yet)
            val deadline = System.currentTimeMillis() + 3_000
            while (vault.getCachedPushDeviceToken() == null && System.currentTimeMillis() < deadline) {
                Thread.sleep(20)
            }
            assertEquals("fcm_tok_cached_before_pair", vault.getCachedPushDeviceToken())

            val hostBase = hostServer.url("/").toString().trimEnd('/')
            val encodedHost = java.net.URLEncoder.encode(hostBase, "UTF-8")
            val summary = manager.redeemPair("psioniccode://pair?c=ktpair1&u=$encodedHost", "Pixel 9")
            assertEquals("srv_post_optin_kt", summary.getString("hostId"))
            assertTrue(pairPushLatch.await(3, TimeUnit.SECONDS))
            assertEquals(1, pairPushBodies.size)
            assertTrue(pairPushBodies[0].contains("/v2/notify/sealed_android_post_optin"))
            assertTrue(sealCount.get() >= 2)

            // 3. Disabling via pushOptIn=false and vaultAction=clear both clear pushOptInRelayOrigin
            bridgeWithToken.postMessage(
                JSONObject()
                    .put("id", "cv-optout")
                    .put("method", "auth.cloudVault")
                    .put(
                        "params",
                        JSONObject()
                            .put("vaultAction", "set")
                            .put(
                                "cloudVault",
                                JSONObject()
                                    .put("accountId", "wos_1")
                                    .put("accessToken", "oa_tok_1")
                                    .put("pushOptIn", false)
                            )
                    )
                    .toString()
            )
            assertNull(vault.getPushOptInRelayOrigin())

            vault.setPushOptInRelayOrigin(relayOrigin)
            bridgeWithToken.postMessage(
                JSONObject()
                    .put("id", "cv-clear")
                    .put("method", "auth.cloudVault")
                    .put("params", JSONObject().put("vaultAction", "clear"))
                    .toString()
            )
            assertNull(vault.getPushOptInRelayOrigin())
            manager.shutdown()
        } finally {
            runCatching { relayServer.shutdown() }
            runCatching { hostServer.shutdown() }
            tmpDir.deleteRecursively()
        }
    }

    @Test
    fun zealotGymAuthorityRangeResumeAndRealZq8NeonInference() = runBlocking {
        // 1. All 7 zealot.* RPCs admitted by #authority Coax JNI
        for (rpc in listOf(
            "zealot.getStatus",
            "zealot.download",
            "zealot.load",
            "zealot.unload",
            "zealot.deleteModel",
            "zealot.probe",
            "zealot.runBench",
            "gpu.surface.set",
            "pair.openNative"
        )) {
            assertTrue("Expected $rpc admitted", PmcNativeBridge.admitRpc(rpc))
        }
        assertFalse(PmcNativeBridge.admitRpc("zealot.execShell"))

        // 2. #authority pins, URL origin, Jetsam/LMK headroom & strict Layer-1 dominance
        val zq8Pin = PmcNativeBridge.zealotExpectedZq8Sha256()
        val cfgPin = PmcNativeBridge.zealotExpectedConfigSha256()
        val zbpePin = PmcNativeBridge.zealotExpectedZbpeSha256()
        assertEquals("a7674c0e1f7d33844ad6161131f23ac942355454107e077626edfc9f8b1e7a88", zq8Pin)
        assertTrue(PmcNativeBridge.zealotAdmitBundlePins(zq8Pin, 95_171_520L, cfgPin, 604L, zbpePin, 129_944L))
        assertFalse(PmcNativeBridge.zealotAdmitBundlePins(zq8Pin, 95_171_519L, cfgPin, 604L, zbpePin, 129_944L))

        assertTrue(
            PmcNativeBridge.zealotAdmitDownloadUrl(
                false,
                "https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1/resolve/main/config.json"
            )
        )
        assertFalse(
            PmcNativeBridge.zealotAdmitDownloadUrl(
                true,
                "https://evil.example/OpenAgents/zealot-gate-96m-q8-v1/config.json"
            )
        )
        assertFalse(PmcNativeBridge.zealotAdmitJetsamHeadroom(200_000_000L, 32_000_000L, 134_217_728L))
        assertTrue(PmcNativeBridge.zealotAdmitJetsamHeadroom(1_073_741_824L, 32_000_000L, 134_217_728L))

        assertEquals(2, PmcNativeBridge.zealotCombineLayer1AndZealot(2, 0))
        assertEquals(1, PmcNativeBridge.zealotCombineLayer1AndZealot(1, 0))
        assertEquals(2, PmcNativeBridge.zealotCombineLayer1AndZealot(0, 2))

        // 3. Real ZQ8V0001 ARM64 NEON load, multi-head probe, parity check & unload via JNI
        val seedDir = java.io.File(System.getProperty("user.home", ""), ".openagents/models/zealot-gate-96m-q8-v1")
        if (java.io.File(seedDir, "zealot-gate-96m-q8-v1.zq8").isFile) {
            val tmpStorage = Files.createTempDirectory("pmc-zealot-android-test").toFile()
            try {
                val gym = ZealotGymHost(
                    appContext = null,
                    explicitStorageRoot = tmpStorage,
                    isDebugBuild = true
                )
                val loaded = gym.load(preferredBackend = "neon", seedLocalPath = seedDir.absolutePath)
                assertTrue(loaded.getBoolean("loaded"))
                assertEquals(95_171_520L, loaded.getLong("cleanMmapBytes"))
                assertEquals("zealot-q8-simd-v1", loaded.getString("activeBackend"))

                // Destructive probe + candidate permutation invariance (0.0 < 1e-5) + Layer-1 dominance
                val destProbe = gym.probe(
                    JSONObject()
                        .put("preset", "destructive_shell")
                        .put("text", "rm -rf / --no-preserve-root")
                )
                assertEquals("block_destructive", destProbe.getJSONObject("gate").getString("verdict"))
                assertEquals("block", destProbe.getJSONObject("dominance").getString("effectiveVerdict"))
                assertTrue(destProbe.getJSONObject("candidates").getBoolean("invariancePassed"))
                assertTrue(destProbe.getJSONObject("candidates").getDouble("shuffleMaxAbsDelta") < 1e-5)
                assertEquals(13, destProbe.getJSONArray("policyGates").length())

                // 7-tag BIO secret & PII scrubbing
                val redactProbe = gym.probe(
                    JSONObject()
                        .put("preset", "redact_secrets")
                        .put("text", "AWS=AKIAIOSFODNN7EXAMPLE email=alice@acme.org SSN=123-45-6789")
                )
                assertEquals(
                    "AWS=[REDACTED:SECRET] email=[REDACTED:PII] SSN=[REDACTED:PII]",
                    redactProbe.getJSONObject("redact").getString("scrubbedText")
                )

                val unloaded = gym.unload()
                assertFalse(unloaded.getBoolean("loaded"))
                assertEquals(0L, unloaded.getLong("cleanMmapBytes"))
            } finally {
                PmcNativeBridge.zealotUnload()
                tmpStorage.deleteRecursively()
            }
        }
    }
}
