package com.openagents.app

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.charset.StandardCharsets

class MobileCoreTests {

    @Test
    fun sseParserPreservesFramesAcrossChunkBoundaries() {
        val parser = AppSSEFrameParser()
        val raw = "event: snapshot\ndata: {\"sessionId\":\"s1\",\"seq\":1}\n\n: keepalive\n\ndata: line1\ndata: line2\n\n"
        val bytes = raw.toByteArray(StandardCharsets.UTF_8)
        val frames = mutableListOf<AppSSEFrame>()
        // Feed 3 bytes at a time to simulate arbitrary TCP segmentation.
        var offset = 0
        while (offset < bytes.size) {
            val end = minOf(bytes.size, offset + 3)
            frames.addAll(parser.append(bytes.copyOfRange(offset, end)))
            offset = end
        }
        assertEquals(2, frames.size)
        assertEquals("snapshot", frames[0].event)
        assertEquals("{\"sessionId\":\"s1\",\"seq\":1}", frames[0].data)
        assertEquals("", frames[1].event)
        assertEquals("line1\nline2", frames[1].data)
    }

    @Test
    fun snapshotDifferEmitsIncrementalZeroDuplicationEvents() {
        val snap1 = AppSessionSnapshot.parseJson(
            """
            {
              "sessionId": "conv_1",
              "seq": 1,
              "status": "busy",
              "activeTurn": 1,
              "cwd": "/workspace/openagents",
              "model": "google/gemini-4-neon",
              "messages": [
                {
                  "id": "m1",
                  "role": "assistant",
                  "turn": 1,
                  "streaming": true,
                  "text": "Hello",
                  "activity": [
                    {"id": "t1", "kind": "thought", "text": "Checking"}
                  ]
                }
              ]
            }
            """.trimIndent(),
        )!!
        val differ = AppSessionSnapshotDiffer(targetTurn = 1, baselineAssistantCount = 0)
        val ev1 = differ.apply(snap1)
        assertFalse(differ.isFinished)
        assertEquals(2, ev1.size)
        assertEquals("thought", ev1[0].getString("kind"))
        assertEquals("Checking", ev1[0].getString("text"))
        assertEquals("reply", ev1[1].getString("kind"))
        assertEquals("Hello", ev1[1].getString("text"))

        val snap2 = AppSessionSnapshot.parseJson(
            """
            {
              "sessionId": "conv_1",
              "seq": 2,
              "status": "ready",
              "activeTurn": 1,
              "cwd": "/workspace/openagents",
              "model": "google/gemini-4-neon",
              "stats": {"inputTokens": 1200, "outputTokens": 45, "costUsd": 0.0021},
              "messages": [
                {
                  "id": "m1",
                  "role": "assistant",
                  "turn": 1,
                  "streaming": false,
                  "ending": "completed",
                  "text": "Hello world!",
                  "activity": [
                    {"id": "t1", "kind": "thought", "text": "Checking files"},
                    {"id": "c1", "kind": "command", "command": "ls", "exit": 0, "output": "README.md", "running": false}
                  ]
                }
              ]
            }
            """.trimIndent(),
        )!!
        assertNotNull(snap2.stats)
        assertEquals(1200, snap2.stats!!.inputTokens)

        val ev2 = differ.apply(snap2)
        assertTrue(differ.isFinished)
        assertEquals("thought", ev2[0].getString("kind"))
        assertEquals(" files", ev2[0].getString("text"))
        assertEquals("command", ev2[1].getString("kind"))
        assertEquals("ls", ev2[1].getString("command"))
        assertEquals("reply", ev2[2].getString("kind"))
        assertEquals("Hello world!", ev2[2].getString("text"))
        assertEquals("ended", ev2[3].getString("kind"))
        assertEquals("finished", ev2[3].getString("ending"))

        // Subsequent snapshots after completion emit nothing.
        assertTrue(differ.apply(snap2).isEmpty())
    }

    @Test
    fun apiSecurityRejectsTraversalSpoofingAndNonApiPaths() {
        assertEquals("https://openagents.com/api/auth/me", ApiSecurity.validatedApiUrl("/api/auth/me", "https://openagents.com"))
        var threw = false
        try {
            ApiSecurity.validatedApiUrl("https://evil.example/api/auth/me", "https://openagents.com")
        } catch (_: IllegalArgumentException) {
            threw = true
        }
        assertTrue(threw)

        threw = false
        try {
            ApiSecurity.validatedApiUrl("//evil.example/api/auth/me", "https://openagents.com")
        } catch (_: IllegalArgumentException) {
            threw = true
        }
        assertTrue(threw)

        assertTrue(ApiSecurity.isSafeSessionId("conv_abc-123.4"))
        assertFalse(ApiSecurity.isSafeSessionId("../etc/passwd"))
        assertFalse(ApiSecurity.isSafeSessionId(""))
        assertTrue(ApiSecurity.isProtectedHeader("Authorization"))
        assertTrue(ApiSecurity.isProtectedHeader("cookie"))
        assertFalse(ApiSecurity.isProtectedHeader("Content-Type"))
        assertTrue(ApiSecurity.isSafeAssetRelativePath("/assets/index.js"))
        assertFalse(ApiSecurity.isSafeAssetRelativePath("/../../secret"))
        assertTrue(ApiSecurity.isAllowedExternalUrl("https://openagents.com/docs"))
        assertFalse(ApiSecurity.isAllowedExternalUrl("javascript:alert(1)"))

        assertTrue(ApiSecurity.isTrustedWebUiUrl("https://appassets.androidplatform.net/index.html"))
        assertTrue(ApiSecurity.isTrustedWebUiUrl("https://appassets.androidplatform.net/chat/conv_1"))
        assertTrue(ApiSecurity.isTrustedWebUiUrl("https://appassets.androidplatform.net:443/index.html"))
        assertFalse(ApiSecurity.isTrustedWebUiUrl(null))
        assertFalse(ApiSecurity.isTrustedWebUiUrl(""))
        assertFalse(ApiSecurity.isTrustedWebUiUrl("about:blank"))
        assertFalse(ApiSecurity.isTrustedWebUiUrl("http://appassets.androidplatform.net/index.html"))
        assertFalse(ApiSecurity.isTrustedWebUiUrl("https://appassets.androidplatform.net:8443/index.html"))
        assertFalse(ApiSecurity.isTrustedWebUiUrl("https://attacker@appassets.androidplatform.net/index.html"))
        assertFalse(ApiSecurity.isTrustedWebUiUrl("https://evil.appassets.androidplatform.net/index.html"))
        assertFalse(ApiSecurity.isTrustedWebUiUrl("https://evil.example/index.html"))

        assertTrue(
            ApiSecurity.isTrustedBootstrapScriptRequest(
                mapOf(
                    "Sec-Fetch-Site" to "same-origin",
                    "Sec-Fetch-Dest" to "script",
                    "Referer" to "https://appassets.androidplatform.net/index.html",
                ),
            ),
        )
        assertFalse(
            ApiSecurity.isTrustedBootstrapScriptRequest(
                mapOf("Sec-Fetch-Site" to "cross-site", "Sec-Fetch-Dest" to "script"),
            ),
        )
        assertFalse(
            ApiSecurity.isTrustedBootstrapScriptRequest(
                mapOf("Origin" to "null"),
            ),
        )
        assertFalse(
            ApiSecurity.isTrustedBootstrapScriptRequest(
                mapOf("Referer" to "https://evil.example/"),
            ),
        )

        val rawHtml = """<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'" /><script type="module" src="/assets/index.js"></script></head><body></body></html>"""
        val injected = MainActivity.injectBootstrapIntoHtml(rawHtml)
        val cspIdx = injected.indexOf("Content-Security-Policy")
        val bootIdx = injected.indexOf("/__oa_android_bootstrap.js")
        val modIdx = injected.indexOf("/assets/index.js")
        assertTrue(cspIdx >= 0 && bootIdx > cspIdx && modIdx > bootIdx)
        assertEquals(injected, MainActivity.injectBootstrapIntoHtml(injected))

        val bootJs = MainActivity.buildBootstrapScriptForMeta("{\"os\":\"android\"}", "tok_test_123")
        assertTrue(bootJs.contains("window.__OA_ANDROID_BOOTSTRAPPED__"))
        assertTrue(bootJs.contains("tok_test_123"))
        assertFalse(bootJs.contains("__OA_LOCAL_STORAGE_KEY_B64__"))

        val bootJsWithKey = MainActivity.buildBootstrapScriptForMeta(
            "{\"os\":\"android\"}",
            "tok_test_123",
            "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
        )
        assertTrue(
            bootJsWithKey.contains(
                "window.__OA_LOCAL_STORAGE_KEY_B64__ = \"MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=\";",
            ),
        )
        val bootJsBadKey = MainActivity.buildBootstrapScriptForMeta(
            "{\"os\":\"android\"}",
            "tok_test_123",
            "\"; alert(1); //",
        )
        assertFalse(bootJsBadKey.contains("__OA_LOCAL_STORAGE_KEY_B64__"))
    }

    @Test
    fun pkceHelperGeneratesValidS256AndVerifiesState() {
        val pkce = PkceHelper.createPkce(
            clientId = "client_test_123",
            provider = "GoogleOAuth",
            loginHint = "dev@openagents.com",
        )
        assertTrue(pkce.authorizeUrl.startsWith("https://api.workos.com/user_management/authorize?"))
        assertTrue(pkce.authorizeUrl.contains("code_challenge_method=S256"))
        assertTrue(pkce.authorizeUrl.contains("provider=GoogleOAuth"))

        val callback = "openagents://auth/callback?code=auth_code_xyz&state=${pkce.state}"
        assertEquals("auth_code_xyz", PkceHelper.extractCallbackCode(callback, pkce.state))

        var mismatch = false
        try {
            PkceHelper.extractCallbackCode("openagents://auth/callback?code=auth_code_xyz&state=wrong", pkce.state)
        } catch (_: IllegalArgumentException) {
            mismatch = true
        }
        assertTrue(mismatch)
    }

    @Test
    fun snapshotParsesPendingPermitCleanly() {
        val snap = AppSessionSnapshot.parse(
            JSONObject(
                """
                {
                  "sessionId": "s2",
                  "seq": 4,
                  "status": "busy",
                  "activeTurn": 2,
                  "pendingPermit": {
                    "ticket": 7,
                    "kind": "bash",
                    "question": false,
                    "title": "Run tests",
                    "command": "pnpm test",
                    "options": ["allow_once", "deny"]
                  },
                  "messages": []
                }
                """.trimIndent(),
            ),
        )
        assertNotNull(snap)
        assertEquals(7, snap!!.pendingPermit?.ticket)
        assertEquals("pnpm test", snap.pendingPermit?.command)
        assertNull(snap.lastError)
    }

    @Test
    fun cloudApiPathAllowlistAndNetworkErrorNormalizationMatchMobileParity() {
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/projects"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/projects?includeArchived=true"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/projects/proj_1/workspace"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/teams"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/environments"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/chat/environments/v1"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/desktop/hosts"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/desktop/token"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/desktop/pair/approve"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/sessions/conv_1/snapshot"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/sessions/conv_1/handoff-target"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/v1/conversations?limit=50"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/v1/conversations/conv_1"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/sync/promote"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/mesh"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/mesh/overview"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/mesh?tab=earn"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/xp/swarm/claim"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/credits/status"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/v1/credits/ledger?limit=24"))
        assertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/v1/chat/completions"))
        assertFalse(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/admin/secret"))
        assertFalse(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/projects/../secret"))
        assertFalse(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/mesh/../admin"))
        assertFalse(MobileCloudSessionBridge.isAllowedCloudApiPath("//evil.example/api/projects"))

        // Verify conversation creation payloads carry active executionTarget, desktopHostId, or environmentId (#14348).
        val cloudPayload = MobileCloudSessionBridge.buildCreateConversationPayload(
            executionTarget = "cloud",
            desktopHostId = null,
            environmentId = "env_custom_1",
        )
        assertEquals("android", cloudPayload.getString("sourceDevice"))
        assertEquals("cloud", cloudPayload.getString("executionTarget"))
        assertEquals("env_custom_1", cloudPayload.getString("environmentId"))
        assertFalse(cloudPayload.has("desktopHostId"))

        val desktopPayload = MobileCloudSessionBridge.buildCreateConversationPayload(
            executionTarget = "desktop",
            desktopHostId = "host_mac_1",
            environmentId = "env_custom_1",
        )
        assertEquals("android", desktopPayload.getString("sourceDevice"))
        assertEquals("desktop", desktopPayload.getString("executionTarget"))
        assertEquals("host_mac_1", desktopPayload.getString("desktopHostId"))
        assertFalse(desktopPayload.has("environmentId"))

        // Verify Wave T4 Local Direct Pairing origin normalization (#14462).
        assertEquals(
            "http://100.64.0.12:47110",
            MobileCloudSessionBridge.normalizeLocalPairedOrigin("  http://100.64.0.12:47110/ "),
        )
        assertNull(MobileCloudSessionBridge.normalizeLocalPairedOrigin("ftp://100.64.0.12:47110"))
        assertNull(MobileCloudSessionBridge.normalizeLocalPairedOrigin("http://"))

        val dnsEx = java.net.UnknownHostException("Unable to resolve host \"openagents.com\": No address associated with hostname")
        assertTrue(ApiSecurity.isRetryablePreConnectException(dnsEx))
        assertTrue(ApiSecurity.isRetryablePreConnectException(RuntimeException("wrap", dnsEx)))
        assertFalse(ApiSecurity.isRetryablePreConnectException(java.net.SocketTimeoutException("Read timed out")))
        assertEquals(
            "Could not reach OpenAgents Cloud. Check your internet connection and try again.",
            ApiSecurity.friendlyCloudError(dnsEx),
        )

        // Verify UTF-8 safe prefix length never splits a 4-byte emoji (👋 = F0 9F 91 8B).
        val waveBytes = "Hi 👋!".toByteArray(StandardCharsets.UTF_8) // 'H','i',' ', F0,9F,91,8B, '!'
        assertEquals(3, ApiSecurity.utf8SafeFlushPrefixLength(waveBytes.copyOfRange(0, 4)))
        assertEquals(3, ApiSecurity.utf8SafeFlushPrefixLength(waveBytes.copyOfRange(0, 5)))
        assertEquals(3, ApiSecurity.utf8SafeFlushPrefixLength(waveBytes.copyOfRange(0, 6)))
        assertEquals(7, ApiSecurity.utf8SafeFlushPrefixLength(waveBytes.copyOfRange(0, 7)))
        assertEquals(8, ApiSecurity.utf8SafeFlushPrefixLength(waveBytes))

        // Generated Darklit tokens (#14439) & ZXing QR YUV decoder (#14351).
        assertEquals(0xFF000000.toInt(), DarklitTokens.VOID)
        assertEquals(0xFFF5F5F7.toInt(), DarklitTokens.INK_PRIMARY)
        val qrPayload = "openagents://pair?code=482910"
        val matrix = com.google.zxing.qrcode.QRCodeWriter().encode(
            qrPayload,
            com.google.zxing.BarcodeFormat.QR_CODE,
            240,
            240,
        )
        val yuv = ByteArray(240 * 240) { i ->
            val x = i % 240
            val y = i / 240
            if (matrix.get(x, y)) 16.toByte() else 235.toByte()
        }
        assertEquals(qrPayload, PairCodeScanActivity.decodeQrFromYuv(yuv, 240, 240))
    }

    @Test
    fun opaqueWakeHandlerParsesStripsPlaintextAndDispatchesSafely() {
        val rawWithUnexpectedPlaintext = mapOf(
            "mode" to "opaque_wake",
            "conversationId" to "conv_e2ee_42",
            "eventSeq" to "19",
            "triggerKind" to "approval_pending",
            "title" to "LEAKED_TITLE_SHOULD_BE_STRIPPED",
            "body" to "LEAKED_SECRET_BODY",
            "threadTitle" to "Top Secret Plan",
            "toolName" to "bash",
        )

        assertTrue(OpaqueWakeHandler.isOpaqueWake(rawWithUnexpectedPlaintext))
        val sanitized = OpaqueWakeHandler.sanitizePayloadMap(rawWithUnexpectedPlaintext)
        assertEquals(
            setOf("mode", "conversationId", "eventSeq", "triggerKind"),
            sanitized.keys,
        )
        assertFalse(sanitized.containsKey("title"))
        assertFalse(sanitized.containsKey("body"))
        assertFalse(sanitized.containsKey("threadTitle"))
        assertFalse(sanitized.containsKey("toolName"))

        val parsed = OpaqueWakeHandler.parse(rawWithUnexpectedPlaintext)
        assertNotNull(parsed)
        assertEquals("opaque_wake", parsed!!.mode)
        assertEquals("conv_e2ee_42", parsed.conversationId)
        assertEquals(19L, parsed.eventSeq)
        assertEquals("approval_pending", parsed.triggerKind)

        // Default fallback never echoes any unexpected plaintext fields from the FCM payload.
        OpaqueWakeHandler.onWakeReceived = null
        val fallback = OpaqueWakeHandler.handleIncomingData(rawWithUnexpectedPlaintext)
        assertNotNull(fallback)
        assertEquals("OpenAgents", fallback!!.title)
        assertFalse(fallback.body.contains("LEAKED"))
        assertFalse(fallback.body.contains("Top Secret"))
        assertEquals("openagents://chat/conv_e2ee_42", fallback.deepLink)

        // Registered decryptor hook receives sanitized wake payload and can supply decrypted preview.
        var seenWake: OpaqueWakePayload? = null
        try {
            OpaqueWakeHandler.onWakeReceived = { wake ->
                seenWake = wake
                OpaqueWakeNotificationPreview(
                    title = "Decrypted locally",
                    body = "Approve command on device",
                    conversationId = wake.conversationId,
                    eventSeq = wake.eventSeq,
                    deepLink = "openagents://chat/${wake.conversationId}",
                )
            }
            val custom = OpaqueWakeHandler.handleIncomingData(rawWithUnexpectedPlaintext)
            assertEquals(parsed, seenWake)
            assertEquals("Decrypted locally", custom?.title)
            assertEquals("Approve command on device", custom?.body)

            // If decryptor throws, fails closed to generic safe preview.
            OpaqueWakeHandler.onWakeReceived = { throw IllegalStateException("keystore locked") }
            val recovered = OpaqueWakeHandler.handleIncomingData(rawWithUnexpectedPlaintext)
            assertNotNull(recovered)
            assertEquals("OpenAgents", recovered!!.title)
            assertFalse(recovered.body.contains("LEAKED"))
        } finally {
            OpaqueWakeHandler.onWakeReceived = null
        }

        // Reject malformed or unsafe opaque wake payloads.
        assertNull(OpaqueWakeHandler.parse(mapOf("mode" to "standard", "conversationId" to "conv_1", "eventSeq" to "1", "triggerKind" to "turn_completed")))
        assertNull(OpaqueWakeHandler.parse(mapOf("mode" to "opaque_wake", "conversationId" to "../etc/passwd", "eventSeq" to "1", "triggerKind" to "turn_completed")))
        assertNull(OpaqueWakeHandler.parse(mapOf("mode" to "opaque_wake", "conversationId" to "conv_1", "eventSeq" to "-5", "triggerKind" to "turn_completed")))
        assertNull(OpaqueWakeHandler.parse(mapOf("mode" to "opaque_wake", "conversationId" to "conv_1", "eventSeq" to "not_a_num", "triggerKind" to "turn_completed")))
        assertNull(OpaqueWakeHandler.parse(mapOf("mode" to "opaque_wake", "conversationId" to "conv_1", "eventSeq" to "1", "triggerKind" to "bad trigger!")))
    }

    @Test
    fun devSparkWalletBridgeEnforcesFlagAndPolicy() {
        val receiptKey = "a".repeat(64) + "-worker"
        val u1 = SparkBridgeHost.normalizeTransferId(receiptKey)
        val u2 = SparkBridgeHost.normalizeTransferId(receiptKey)
        assertEquals(u1, u2)
        assertEquals(36, u1.length)

        val host = SparkBridgeHost(transport = SimulatedDevSparkAndroidTransport(initialBalanceSats = 10_000L))
        host.setEnabledForTests(false)
        val disabled = host.handle("wallet.status", JSONObject())
        assertFalse(disabled.getBoolean("ok"))
        assertEquals("disabled", disabled.getString("status"))

        host.setEnabledForTests(true)
        val status = host.handle("wallet.status", JSONObject())
        assertTrue(status.getBoolean("ok"))
        assertEquals(10_000L, status.getLong("balanceSats"))

        val dest = "spark1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk"
        val denied = host.handle(
            "wallet.pay",
            JSONObject().put("destination", dest).put("amountSats", 200L).put("approved", false),
        )
        assertFalse(denied.getBoolean("ok"))
        assertEquals("refused_by_user", denied.getString("status"))

        val paid = host.handle(
            "wallet.pay",
            JSONObject()
                .put("destination", dest)
                .put("amountSats", 200L)
                .put("approved", true)
                .put("idempotencyKey", receiptKey),
        )
        assertTrue(paid.getBoolean("ok"))
        assertEquals("sent", paid.getString("status"))
        assertEquals(u1, paid.getString("idempotencyUuid"))

        val p2mrGood = host.handle(
            "wallet.verifyP2mrSweep",
            JSONObject()
                .put("destAddress", "bc1zqypqxpq9qcrsszg2pvxq6rs0zqg3yyc5z5tpwxqergd3c8g7rusqxtka2c")
                .put("balanceSat", 100_000L)
                .put("feeSat", 1000L)
                .put("maxFeeBps", 500L),
        )
        assertTrue(p2mrGood.getBoolean("admitted"))

        val p2mrBad = host.handle(
            "wallet.verifyP2mrSweep",
            JSONObject()
                .put("destAddress", "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4")
                .put("balanceSat", 100_000L)
                .put("feeSat", 1000L)
                .put("maxFeeBps", 500L),
        )
        assertFalse(p2mrBad.getBoolean("admitted"))
    }
}
