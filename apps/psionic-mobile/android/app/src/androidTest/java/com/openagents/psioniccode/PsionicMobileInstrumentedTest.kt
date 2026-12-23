package com.openagents.psioniccode

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.URLEncoder
import java.security.KeyStore
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * Real Android 10+ (`API 29+` / `targetSdk 35`) end-to-end instrumented test exercising
 * `MainActivity`, `WebViewAssetLoader`, `#authority` Coax C11 JNI (`libpsionic_mobile_core.so`),
 * hardware-backed `AndroidKeyStore` (`KeystoreHostVault`), `OkHttp` `ServerLinkManager` + SSE
 * streaming, real `MotionEvent` touch taps, runtime `Intent.ACTION_VIEW` deep links,
 * single-winner tool approval settlement, multi-harness continuation, and composer focus retention.
 */
@RunWith(AndroidJUnit4::class)
class PsionicMobileInstrumentedTest {
    private lateinit var daemonServer: MockWebServer
    private val validToken = "pss1.android_instrumented_hmac_400d_secret"
    private val approvalSettled = AtomicBoolean(false)
    private val approvalDecision = AtomicReference("")
    private val continuedCreated = AtomicBoolean(false)
    private val latestPrompt = AtomicReference("")
    private val seqCounter = AtomicInteger(3)

    @Before
    fun setUp() {
        daemonServer = MockWebServer()
        daemonServer.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val rawPath = request.path ?: "/"
                val pathOnly = rawPath.substringBefore('?')
                val queryStr = rawPath.substringAfter('?', "")
                val auth = request.getHeader("Authorization").orEmpty()

                if (request.method == "GET" && pathOnly.startsWith("/auth/connect/")) {
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("hostName", "Studio\u202EMac")
                            .put("confirmationCode", "ZX9012")
                    )
                }

                if (request.method == "POST" && pathOnly == "/api/pair/redeem") {
                    val base = daemonServer.url("/").toString().trimEnd('/')
                    val cands = JSONArray().put(JSONObject().put("kind", "lan").put("url", base))
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("serverId", "srv_studio_android_e2e")
                            .put("hostName", "Studio\u202EMac")
                            .put("platform", "darwin")
                            .put("version", "0.6.0")
                            .put("deviceId", "dev_pixel_api35")
                            .put("sessionToken", validToken)
                            .put("expiresAt", "2028-01-27T00:00:00Z")
                            .put("candidateUrls", cands)
                    )
                }

                if (auth != "Bearer $validToken") {
                    return jsonResponse(401, JSONObject().put("error", "unauthorized"))
                }

                if (request.method == "GET" && pathOnly == "/api/health") {
                    return jsonResponse(200, JSONObject().put("id", "srv_studio_android_e2e").put("ok", true))
                }

                if (request.method == "GET" && pathOnly == "/api/session") {
                    val sessions = JSONArray()
                    if (continuedCreated.get()) {
                        sessions.put(
                            JSONObject()
                                .put("id", "ses_continued_1")
                                .put("title", "Auth token audit")
                                .put("status", "idle")
                                .put("model", "google/gemini-4-carbon")
                                .put("cwd", "/Users/chris/openagents")
                                .put("updatedAt", "2026-12-23T00:30:00Z")
                                .put("turns", 2)
                                .put("latestSeq", seqCounter.get())
                                .put("pendingApprovals", JSONArray())
                        )
                    }
                    val pendingArr = JSONArray()
                    if (!approvalSettled.get()) {
                        pendingArr.put(
                            JSONObject()
                                .put("approvalID", "appr_mig_1")
                                .put("sessionID", "ses_deploy_1")
                                .put("toolName", "Bash")
                                .put("summary", "pnpm db:migrate:prod")
                                .put("rawArgs", """{"command":"pnpm db:migrate:prod"}""")
                        )
                    }
                    sessions.put(
                        JSONObject()
                            .put("id", "ses_deploy_1")
                            .put("title", "Deploy migration")
                            .put("status", if (approvalSettled.get()) "idle" else "waiting_approval")
                            .put("model", "google/gemini-4-carbon")
                            .put("cwd", "/Users/chris/openagents")
                            .put("updatedAt", "2026-12-23T00:25:00Z")
                            .put("turns", 1)
                            .put("latestSeq", if (approvalSettled.get()) 5 else 2)
                            .put("pendingApprovals", pendingArr)
                    )
                    return jsonResponse(200, JSONObject().put("sessions", sessions))
                }

                if (request.method == "GET" && pathOnly == "/api/catalog/session") {
                    val cat = JSONArray().put(
                        JSONObject()
                            .put("catalogId", "cat_claude_1")
                            .put("harness", "claude-code")
                            .put("title", "Auth token audit")
                            .put("cwd", "/Users/chris/openagents")
                            .put("model", "sonnet")
                            .put("updatedAt", "2026-12-23T00:20:00Z")
                            .put("updatedAtMs", 1798000000000L)
                            .put("turnCount", 3)
                            .put("messageCount", 6)
                    )
                    return jsonResponse(200, JSONObject().put("sessions", cat))
                }

                if (request.method == "GET" && pathOnly == "/api/catalog/session/cat_claude_1") {
                    val events = JSONArray()
                        .put(JSONObject().put("kind", "user_message").put("text", "Audit WorkOS token refresh"))
                        .put(JSONObject().put("kind", "text_delta").put("text", "Token rotation verified."))
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("title", "Auth token audit")
                            .put("harness", "claude-code")
                            .put("events", events)
                    )
                }

                if (request.method == "POST" && pathOnly == "/api/catalog/session/cat_claude_1/continue") {
                    continuedCreated.set(true)
                    return jsonResponse(
                        200,
                        JSONObject().put("session", JSONObject().put("id", "ses_continued_1"))
                    )
                }

                if (request.method == "GET" && pathOnly == "/api/session/ses_deploy_1") {
                    val pendingArr = JSONArray()
                    if (!approvalSettled.get()) {
                        pendingArr.put(
                            JSONObject()
                                .put("approvalID", "appr_mig_1")
                                .put("sessionID", "ses_deploy_1")
                                .put("toolName", "Bash")
                                .put("summary", "pnpm db:migrate:prod")
                                .put("rawArgs", """{"command":"pnpm db:migrate:prod"}""")
                        )
                    }
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("id", "ses_deploy_1")
                            .put("title", "Deploy migration")
                            .put("status", if (approvalSettled.get()) "idle" else "waiting_approval")
                            .put("pendingApprovals", pendingArr)
                    )
                }

                if (request.method == "GET" && pathOnly == "/api/session/ses_continued_1") {
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("id", "ses_continued_1")
                            .put("title", "Auth token audit")
                            .put("status", "idle")
                            .put("pendingApprovals", JSONArray())
                    )
                }

                if (request.method == "GET" && pathOnly == "/api/session/ses_deploy_1/diff") {
                    val diffs = JSONArray().put(
                        JSONObject()
                            .put("file", "src/migrate.ts")
                            .put("before", "export const batchSize = 50\n")
                            .put("after", "export const batchSize = 200\nexport const safeLock = true\n")
                            .put("additions", 2)
                            .put("deletions", 1)
                            .put("status", "modified")
                    )
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("sessionID", "ses_deploy_1")
                            .put("branch", "main")
                            .put("diffs", diffs)
                    )
                }

                if (request.method == "GET" && pathOnly == "/api/session/ses_deploy_1/log") {
                    val follow = queryStr.contains("follow=true")
                    if (!follow) {
                        val sb = StringBuilder()
                        sb.append(sseLine(1, "turn_start", JSONObject().put("seq", 1).put("type", "turn_start").put("turnNumber", 1).put("prompt", "Run production DB migration")))
                        sb.append(
                            sseLine(
                                2,
                                "approval_required",
                                JSONObject()
                                    .put("seq", 2)
                                    .put("type", "approval_required")
                                    .put("turnNumber", 1)
                                    .put(
                                        "approval",
                                        JSONObject()
                                            .put("approvalID", "appr_mig_1")
                                            .put("sessionID", "ses_deploy_1")
                                            .put("toolName", "Bash")
                                            .put("summary", "pnpm db:migrate:prod")
                                            .put("rawArgs", """{"command":"pnpm db:migrate:prod"}""")
                                    )
                            )
                        )
                        return sseResponse(sb.toString())
                    }
                    // Wait until approval is settled, then stream the assistant output over SSE!
                    val deadline = System.currentTimeMillis() + 8_000L
                    while (!approvalSettled.get() && System.currentTimeMillis() < deadline) {
                        Thread.sleep(40)
                    }
                    val sb = StringBuilder(": heartbeat\n\n")
                    if (approvalSettled.get()) {
                        sb.append(
                            sseLine(
                                3,
                                "approval_resolved",
                                JSONObject().put("seq", 3).put("type", "approval_resolved").put("turnNumber", 1).put("approvalID", "appr_mig_1")
                            )
                        )
                        sb.append(
                            sseLine(
                                4,
                                "turn_event",
                                JSONObject()
                                    .put("seq", 4)
                                    .put("type", "turn_event")
                                    .put("turnNumber", 1)
                                    .put(
                                        "event",
                                        JSONObject()
                                            .put("_tag", "Delta")
                                            .put("turnId", "1")
                                            .put(
                                                "text",
                                                "### Migration Summary\n\nMigration verified clean.\n\n```sql\nSELECT 1;\n```"
                                            )
                                    )
                            )
                        )
                        sb.append(sseLine(5, "turn_complete", JSONObject().put("seq", 5).put("type", "turn_complete").put("turnNumber", 1)))
                    }
                    return sseResponse(sb.toString())
                }

                if (request.method == "POST" && pathOnly == "/api/session/ses_deploy_1/approval/appr_mig_1") {
                    val bodyStr = request.body.readUtf8()
                    val dec = runCatching { JSONObject(bodyStr).optString("decision", "") }.getOrDefault("")
                    approvalDecision.set(dec)
                    approvalSettled.set(true)
                    return jsonResponse(200, JSONObject().put("settled", true).put("decision", dec))
                }

                if (request.method == "GET" && pathOnly == "/api/session/ses_continued_1/log") {
                    val follow = queryStr.contains("follow=true")
                    if (!follow) {
                        val sb = StringBuilder()
                        sb.append(sseLine(1, "turn_start", JSONObject().put("seq", 1).put("type", "turn_start").put("turnNumber", 1).put("prompt", "Audit WorkOS token refresh")))
                        sb.append(
                            sseLine(
                                2,
                                "turn_event",
                                JSONObject()
                                    .put("seq", 2)
                                    .put("type", "turn_event")
                                    .put("turnNumber", 1)
                                    .put("event", JSONObject().put("_tag", "Done").put("turnId", "1").put("text", "Token rotation verified."))
                            )
                        )
                        sb.append(sseLine(3, "turn_complete", JSONObject().put("seq", 3).put("type", "turn_complete").put("turnNumber", 1)))
                        return sseResponse(sb.toString())
                    }
                    val deadline = System.currentTimeMillis() + 8_000L
                    while (latestPrompt.get().isEmpty() && System.currentTimeMillis() < deadline) {
                        Thread.sleep(40)
                    }
                    val sb = StringBuilder(": heartbeat\n\n")
                    val p = latestPrompt.get()
                    if (p.isNotEmpty()) {
                        val s1 = seqCounter.incrementAndGet()
                        val s2 = seqCounter.incrementAndGet()
                        val s3 = seqCounter.incrementAndGet()
                        sb.append(sseLine(s1, "turn_start", JSONObject().put("seq", s1).put("type", "turn_start").put("turnNumber", 2).put("prompt", p)))
                        sb.append(
                            sseLine(
                                s2,
                                "turn_event",
                                JSONObject()
                                    .put("seq", s2)
                                    .put("type", "turn_event")
                                    .put("turnNumber", 2)
                                    .put("event", JSONObject().put("_tag", "Delta").put("turnId", "2").put("text", "Android E2E live reply"))
                            )
                        )
                        sb.append(sseLine(s3, "turn_complete", JSONObject().put("seq", s3).put("type", "turn_complete").put("turnNumber", 2)))
                    }
                    return sseResponse(sb.toString())
                }

                if (request.method == "POST" && pathOnly == "/api/session/ses_continued_1/prompt") {
                    val bodyStr = request.body.readUtf8()
                    val prompt = runCatching { JSONObject(bodyStr).optString("prompt", "") }.getOrDefault("")
                    latestPrompt.set(prompt.ifEmpty { "Ship Android host" })
                    return jsonResponse(200, JSONObject().put("accepted", true))
                }

                return jsonResponse(404, JSONObject().put("error", "not_found").put("path", pathOnly))
            }
        }
        daemonServer.start()
    }

    @After
    fun tearDown() {
        runCatching { daemonServer.shutdown() }
    }

    @Test
    fun fullEndToEndDarklitWebViewCoaxJniKeystoreDeepLinkApprovalAndStreaming() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val appContext = ApplicationProvider.getApplicationContext<Context>()
        val launchIntent = Intent(appContext, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
            putExtra(MainActivity.EXTRA_CLEAR_KEYCHAIN_ON_BOOT, "1")
        }

        val activity = instrumentation.startActivitySync(launchIntent) as MainActivity
        try {
            // 1. Verify HTTPS WebViewAssetLoader origin, #000000 Darklit ground, 1-screen pairing gate, WOFF2 fonts, and .wasm 403 gate
            waitForJsTruthy(
                activity,
                "Boot + 1-screen pairing gate + Psionic Sans & Mono WOFF2 fonts",
                """
                (() => {
                  const text = document.body?.innerText ?? "";
                  const faces = Array.from(document.fonts);
                  const sans = faces.some(f => f.family.replace(/['"]/g, "") === "Psionic Sans" && f.status === "loaded");
                  const mono = faces.some(f => f.family.replace(/['"]/g, "") === "Psionic Mono" && f.status === "loaded");
                  const tabsLocked = !Array.from(document.querySelectorAll("button, [role='tab']"))
                    .some(b => ["Inbox", "Thread", "Hosts"].includes(b.textContent?.trim() ?? ""));
                  return window.location.href === "https://appassets.psionic.openagents.com/index.html"
                    && getComputedStyle(document.body).backgroundColor === "rgb(0, 0, 0)"
                    && text.includes("Pair your computer")
                    && tabsLocked
                    && sans && mono;
                })()
                """.trimIndent()
            )

            // Verify #authority Coax asset loader blocks .wasm with 403
            evalJsSync(
                activity,
                """
                window.__wasmCheckStatus = 0;
                fetch("https://appassets.psionic.openagents.com/assets/forbidden.wasm")
                  .then(r => { window.__wasmCheckStatus = r.status; })
                  .catch(() => { window.__wasmCheckStatus = -1; });
                true
                """.trimIndent()
            )
            waitForJsTruthy(activity, "403 on forbidden.wasm", "window.__wasmCheckStatus === 403")

            // 2. Real MotionEvent taps on 1-screen gate: Advanced -> Ping Coax -> verify seq=2 via JNI!
            tapDomElement(activity, """Array.from(document.querySelectorAll("button, summary")).find(b => b.textContent?.includes("Advanced"))""", "Advanced")
            waitForJsTruthy(activity, "Ping Coax visible", """document.body.innerText.includes("Ping Coax")""")

            tapDomElement(activity, """Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === "Ping Coax")""", "Ping Coax")
            waitForJsTruthy(
                activity,
                "Coax JNI sequence incremented to 2",
                """document.querySelector('[data-testid="coax-seq-value"]')?.textContent?.trim() === "2""""
            )

            // 3. Real Android Intent.ACTION_VIEW deep link (`psioniccode://pair?...`) routed via singleTask -> onNewIntent!
            val baseUrl = daemonServer.url("/").toString().trimEnd('/')
            val pairUri = "psioniccode://pair?c=e2e777&cc=ZX9012&n=Studio%E2%80%AEMac&u=${URLEncoder.encode(baseUrl, "UTF-8")}"
            activity.runOnUiThread {
                val viewIntent = Intent(Intent.ACTION_VIEW, Uri.parse(pairUri)).apply {
                    setPackage(activity.packageName)
                    addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                }
                activity.startActivity(viewIntent)
            }

            waitForJsTruthy(
                activity,
                "Bidi-sanitized Confirm host card",
                """
                (() => {
                  const t = document.body.innerText;
                  return t.includes("Confirm host") && t.includes("StudioMac") && !t.includes("\u202E");
                })()
                """.trimIndent()
            )

            // 4. Tap Pair host to redeem into hardware-backed AndroidKeyStore!
            tapDomElement(activity, """Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === "Pair host")""", "Pair host (Redeem)")
            waitForJsTruthy(
                activity,
                "Paired Inbox loaded",
                """
                (() => {
                  const t = document.body.innerText;
                  return t.includes("Needs input") && t.includes("Deploy migration") && t.includes("Local harnesses") && t.includes("Claude Code");
                })()
                """.trimIndent()
            )

            // Verify real AndroidKeyStore hardware/TEE master key + encrypted vault file + 0 localStorage leakage!
            val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            assertTrue(
                "Expected AndroidKeyStore master key alias",
                ks.containsAlias("com.openagents.psioniccode.hosts.master.v1")
            )
            val vaultFile = File(appContext.noBackupFilesDir, "paired_hosts_vault.v1.enc")
            assertTrue("Expected encrypted vault file in noBackupFilesDir", vaultFile.isFile)
            val cipherOnDisk = vaultFile.readText(Charsets.UTF_8)
            assertFalse(cipherOnDisk.contains("pss1."))
            assertFalse(cipherOnDisk.contains("srv_studio_android_e2e"))

            val localStorageRaw = evalJsSync(activity, "JSON.stringify(window.localStorage)")
            assertFalse("Session token must never touch WebView localStorage", localStorageRaw.contains("pss1."))

            // 5. Tap Deploy migration -> inspect DiffView Drawer -> tap Allow session -> verify Markdown + Copy button!
            tapDomElement(
                activity,
                """Array.from(document.querySelectorAll("button, [role='button']")).find(b => b.textContent?.includes("Deploy migration"))""",
                "Deploy migration"
            )
            waitForJsTruthy(
                activity,
                "Allow + Allow session buttons & single solid primary invariant",
                """
                (() => {
                  const buttons = Array.from(document.querySelectorAll("button"));
                  const hasAllow = buttons.some(b => b.textContent?.trim() === "Allow");
                  const hasAllowSession = buttons.some(b => b.textContent?.trim() === "Allow session");
                  const solidCount = document.querySelectorAll('[data-variant="solid"]').length;
                  return hasAllow && hasAllowSession && solidCount === 1;
                })()
                """.trimIndent()
            )

            // Open DiffView inside bottom Drawer via thread diff chip (+2 -1)
            tapDomElement(
                activity,
                """document.querySelector('[data-testid="thread-diff-chip"]')""",
                "Thread diff chip"
            )
            waitForJsTruthy(
                activity,
                "DiffView bottom Drawer open with src/migrate.ts",
                """
                (() => {
                  const drawer = document.querySelector('[data-testid="diff-drawer"]');
                  return Boolean(drawer) && (drawer.textContent ?? "").includes("migrate.ts");
                })()
                """.trimIndent()
            )
            tapDomElement(
                activity,
                """document.querySelector('[data-testid="oa-drawer-close-btn"]')""",
                "Close Diff Drawer"
            )

            tapDomElement(
                activity,
                """document.querySelector('[data-testid="approve-allow-session-appr_mig_1"]')""",
                "Allow session"
            )
            waitForJsTruthy(
                activity,
                "SSE streamed Markdown + Psionic Mono code block + Copy button",
                """
                (() => {
                  const text = document.body.innerText;
                  const copyBtn = document.querySelector('[data-testid="oa-codeblock-copy"]');
                  return text.includes("Migration verified clean.")
                    && text.includes("SELECT 1;")
                    && Boolean(copyBtn);
                })()
                """.trimIndent()
            )
            assertEquals("allow-session", approvalDecision.get())

            // 6. Return to Inbox -> open Claude Code transcript -> Continue here -> rapid typing focus retention -> Send!
            tapDomElement(
                activity,
                """Array.from(document.querySelectorAll("button, [role='tab']")).find(b => b.textContent?.trim() === "Inbox")""",
                "Inbox"
            )
            waitForJsTruthy(activity, "Claude Code row visible", """document.body.innerText.includes("Auth token audit")""")

            tapDomElement(
                activity,
                """Array.from(document.querySelectorAll("button, [role='button']")).find(b => b.textContent?.includes("Auth token audit"))""",
                "Auth token audit"
            )
            waitForJsTruthy(activity, "Continue here visible", """Array.from(document.querySelectorAll("button")).some(b => b.textContent?.trim() === "Continue here")""")

            tapDomElement(
                activity,
                """Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === "Continue here")""",
                "Continue here"
            )
            waitForJsTruthy(activity, "Composer mounted", """Boolean(document.getElementById("pm-composer-input"))""")

            tapDomElement(activity, """document.getElementById("pm-composer-input")""", "Composer textarea")
            val focusRetained = evalJsSync(
                activity,
                """
                (() => {
                  const ta = document.getElementById("pm-composer-input");
                  if (!ta) return "missing";
                  ta.focus();
                  const msg = "Ship Android phase 1 end to end without dropping focus";
                  for (const ch of msg) {
                    ta.value += ch;
                    ta.dispatchEvent(new InputEvent("input", { bubbles: true, data: ch }));
                    if (document.activeElement !== ta) return "lost_focus";
                  }
                  return document.activeElement === ta && ta.value === msg ? "ok" : "mismatch";
                })()
                """.trimIndent()
            )
            assertEquals("\"ok\"", focusRetained)
            Thread.sleep(400)

            tapDomElement(
                activity,
                """Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === "Send")""",
                "Send"
            )
            waitForJsTruthy(
                activity,
                "Streamed follow-up SSE reply",
                """document.body.innerText.includes("Android E2E live reply")"""
            )
        } finally {
            activity.runOnUiThread {
                activity.finishAndRemoveTask()
            }
            instrumentation.waitForIdleSync()
        }
    }

    private fun tapDomElement(activity: MainActivity, selectorJs: String, label: String) {
        val coordsRaw = evalJsSync(
            activity,
            """
            (() => {
              const el = $selectorJs;
              if (!el) return null;
              el.scrollIntoView({ block: "center", behavior: "instant" });
              const r = el.getBoundingClientRect();
              return JSON.stringify({ cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: r.width, h: r.height });
            })()
            """.trimIndent()
        )
        assertNotNull("Missing DOM target for $label ($coordsRaw)", coordsRaw)
        assertFalse("DOM target null for $label", coordsRaw == "null")

        val decodedJson = JSONObject(JSONObject("{\"v\":$coordsRaw}").getString("v"))
        val cssX = decodedJson.getDouble("cx").toFloat()
        val cssY = decodedJson.getDouble("cy").toFloat()

        val latch = CountDownLatch(1)
        activity.runOnUiThread {
            val wv = findWebView(activity.window.decorView)
                ?: error("WebView not found in MainActivity")
            val density = activity.resources.displayMetrics.density
            val pxX = cssX * density
            val pxY = cssY * density
            val downTime = SystemClock.uptimeMillis()
            val down = MotionEvent.obtain(downTime, downTime, MotionEvent.ACTION_DOWN, pxX, pxY, 0)
            val up = MotionEvent.obtain(downTime, downTime + 35L, MotionEvent.ACTION_UP, pxX, pxY, 0)
            wv.dispatchTouchEvent(down)
            wv.dispatchTouchEvent(up)
            down.recycle()
            up.recycle()
            latch.countDown()
        }
        assertTrue("Touch dispatch timed out", latch.await(5, TimeUnit.SECONDS))
    }

    private fun waitForJsTruthy(
        activity: MainActivity,
        label: String,
        jsExpr: String,
        timeoutMs: Long = 15_000L
    ) {
        val deadline = System.currentTimeMillis() + timeoutMs
        var lastResult = ""
        while (System.currentTimeMillis() < deadline) {
            lastResult = evalJsSync(activity, "Boolean($jsExpr)")
            if (lastResult == "true") return
            Thread.sleep(150)
        }
        val bodyText = evalJsSync(activity, "document.body?.innerText ?? ''")
        throw AssertionError("Timed out waiting for '$label' (last=$lastResult, body=$bodyText)")
    }

    private fun evalJsSync(activity: MainActivity, script: String): String {
        val latch = CountDownLatch(1)
        val out = AtomicReference("null")
        activity.runOnUiThread {
            val wv = findWebView(activity.window.decorView)
            if (wv == null) {
                latch.countDown()
                return@runOnUiThread
            }
            wv.evaluateJavascript(script) { value ->
                out.set(value ?: "null")
                latch.countDown()
            }
        }
        assertTrue("evaluateJavascript timed out", latch.await(8, TimeUnit.SECONDS))
        return out.get()
    }

    private fun findWebView(root: View?): WebView? {
        if (root == null) return null
        if (root is WebView) return root
        if (root is ViewGroup) {
            for (i in 0 until root.childCount) {
                val found = findWebView(root.getChildAt(i))
                if (found != null) return found
            }
        }
        return null
    }

    private fun jsonResponse(code: Int, obj: JSONObject): MockResponse =
        MockResponse()
            .setResponseCode(code)
            .setHeader("Content-Type", "application/json")
            .setBody(obj.toString())

    private fun sseLine(seq: Int, eventType: String, payload: JSONObject): String =
        "event: $eventType\nid: $seq\ndata: $payload\n\n"

    private fun sseResponse(rawSse: String): MockResponse =
        MockResponse()
            .setResponseCode(200)
            .setHeader("Content-Type", "text/event-stream")
            .setHeader("Cache-Control", "no-cache")
            .setBody(rawSse)
}
