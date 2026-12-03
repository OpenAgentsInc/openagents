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
        val parser = BareSSEFrameParser()
        val raw = "event: snapshot\ndata: {\"sessionId\":\"s1\",\"seq\":1}\n\n: keepalive\n\ndata: line1\ndata: line2\n\n"
        val bytes = raw.toByteArray(StandardCharsets.UTF_8)
        val frames = mutableListOf<BareSSEFrame>()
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
        val snap1 = BareSessionSnapshot.parseJson(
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
        val differ = BareSessionSnapshotDiffer(targetTurn = 1, baselineAssistantCount = 0)
        val ev1 = differ.apply(snap1)
        assertFalse(differ.isFinished)
        assertEquals(2, ev1.size)
        assertEquals("thought", ev1[0].getString("kind"))
        assertEquals("Checking", ev1[0].getString("text"))
        assertEquals("reply", ev1[1].getString("kind"))
        assertEquals("Hello", ev1[1].getString("text"))

        val snap2 = BareSessionSnapshot.parseJson(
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
        val snap = BareSessionSnapshot.parse(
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
}
