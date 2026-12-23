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
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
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
            "pair.scanQr",
            "transport.request",
            "transport.openSse",
            "transport.closeSse"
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
                    candidateUrls = listOf(CandidateUrlRecord("lan", "http://192.168.1.25:49375"))
                )
            )

            assertTrue(vaultFile.isFile)
            val rawDiskText = vaultFile.readText(Charsets.UTF_8)
            assertFalse("Plaintext token must never appear on disk", rawDiskText.contains(secretToken))
            assertFalse(rawDiskText.contains("srv_studio_1"))

            val loaded = vault.loadHosts()
            assertEquals(1, loaded.size)
            assertEquals(secretToken, loaded[0].sessionToken)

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
}
