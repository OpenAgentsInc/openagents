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
        val appCtxForSetup = ApplicationProvider.getApplicationContext<Context>()
        runCatching { File(appCtxForSetup.filesDir, "PsionicOTA").deleteRecursively() }
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
            runCatching {
                InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(
                    appCtxForSetup.packageName,
                    android.Manifest.permission.POST_NOTIFICATIONS
                )
            }
        }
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
                            .put("updatedAtMs", System.currentTimeMillis() - 3_600_000L)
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
                    if (!approvalSettled.compareAndSet(false, true)) {
                        return jsonResponse(
                            409,
                            JSONObject().put("_tag", "ApprovalAlreadySettledError").put("message", "Already settled")
                        )
                    }
                    approvalDecision.set(dec)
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

                if (request.method == "GET" && pathOnly == "/api/workspace/recent") {
                    val ws = JSONArray().put(
                        JSONObject()
                            .put("path", "/Users/chris/openagents")
                            .put("name", "openagents")
                            .put("branch", "main")
                            .put("isWorktree", false)
                            .put("updatedAt", "2026-12-23T00:30:00Z")
                    )
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("defaultCwd", "/Users/chris/openagents")
                            .put("workspaces", ws)
                    )
                }

                if (request.method == "GET" && pathOnly.endsWith("/fs/list")) {
                    if (queryStr.contains("recursive=true")) {
                        val files = JSONArray()
                            .put("apps/psionic-mobile/src/App.ts")
                            .put("apps/psionic-mobile/src/workspaceControls.ts")
                            .put("packages/agent/src/server/mobileWorkspaceRoutes.ts")
                            .put("src/migrate.ts")
                        return jsonResponse(
                            200,
                            JSONObject()
                                .put("sessionID", "ses_continued_1")
                                .put("files", files)
                                .put("truncated", false)
                        )
                    }
                    val entries = JSONArray()
                        .put(JSONObject().put("name", "src").put("path", "src").put("kind", "dir"))
                        .put(JSONObject().put("name", "App.ts").put("path", "App.ts").put("kind", "file").put("size", 2048))
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("sessionID", "ses_continued_1")
                            .put("path", "")
                            .put("entries", entries)
                    )
                }

                if (request.method == "GET" && pathOnly.endsWith("/git/status")) {
                    val entries = JSONArray().put(
                        JSONObject()
                            .put("path", "src/migrate.ts")
                            .put("indexStatus", ".")
                            .put("worktreeStatus", "M")
                    )
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("sessionID", "ses_continued_1")
                            .put("isRepo", true)
                            .put("branch", "main")
                            .put("ahead", 1)
                            .put("behind", 0)
                            .put("entries", entries)
                    )
                }

                if (request.method == "POST" && pathOnly.endsWith("/config")) {
                    val bodyObj = runCatching { JSONObject(request.body.readUtf8()) }.getOrDefault(JSONObject())
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("id", "ses_continued_1")
                            .put("model", bodyObj.optString("model", "google/gemini-4-carbon"))
                            .put("reasoningEffort", bodyObj.optString("reasoningEffort", "medium"))
                            .put("permissionMode", bodyObj.optString("permissionMode", "ask"))
                    )
                }

                if (request.method == "GET" && pathOnly == "/api/event") {
                    return sseResponse(": heartbeat\n\n")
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
                    && ["rgb(0, 0, 0)", "rgb(3, 3, 3)"].includes(getComputedStyle(document.body).backgroundColor)
                    && text.includes("Pair")
                    && text.includes("psi pair")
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

            // 2. Verify Coax JNI bridge responds directly (`coax.ping` seq 1 -> 2) with zero debug UI clutter!
            evalJsSync(
                activity,
                """
                (() => {
                  window.__jniPingSeq = 0;
                  const origRecv = window.__psionicMobileRecv;
                  window.__psionicMobileRecv = (env) => {
                    if (env && env.id === "e2e-jni-ping-1") {
                      window.__jniPingSeq = env.result?.ackSeq ?? env.result?.seq ?? -1;
                    }
                    if (typeof origRecv === "function") origRecv(env);
                  };
                  window.psionicMobileAndroid.postMessage(JSON.stringify({
                    id: "e2e-jni-ping-1",
                    method: "core.ping",
                    params: { seq: 1 }
                  }));
                  return true;
                })()
                """.trimIndent()
            )
            waitForJsTruthy(
                activity,
                "Coax JNI sequence incremented to 2",
                "window.__jniPingSeq === 2"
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
                  return t.includes("Needs input") && t.includes("Deploy migration") && t.includes("Settled") && t.includes("Auth token audit");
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
            waitForJsTruthy(
                activity,
                "Resume or Continue here visible",
                """Boolean(document.querySelector('[data-testid="external-resume-btn"]')) || Array.from(document.querySelectorAll("button")).some(b => b.textContent?.trim() === "Continue here" || b.textContent?.trim() === "Resume")"""
            )

            tapDomElement(
                activity,
                """document.querySelector('[data-testid="external-resume-btn"]') || Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === "Continue here" || b.textContent?.trim() === "Resume")""",
                "Resume catalog session"
            )
            waitForJsTruthy(
                activity,
                "Continued live session controls mounted",
                """Boolean(document.querySelector('[data-testid="thread-controls-btn"]'))"""
            )

            // 6b. Open Thread Options drawer -> inspect Config + Files + Git tabs -> close sheet
            tapDomElement(
                activity,
                """document.querySelector('[data-testid="thread-controls-btn"]')""",
                "Thread options"
            )
            waitForJsTruthy(
                activity,
                "Thread controls drawer open with Config/Files/Git/Terminal",
                """
                (() => {
                  const d = document.querySelector('[data-testid="thread-controls-drawer"]');
                  const t = d?.textContent ?? "";
                  return Boolean(d) && t.includes("Config") && t.includes("Files") && t.includes("Git") && t.includes("Terminal");
                })()
                """.trimIndent()
            )
            tapDomElement(
                activity,
                """document.querySelector('[data-testid="thread-panel-tab-files"]')""",
                "Files tab"
            )
            waitForJsTruthy(
                activity,
                "Confined workspace files loaded",
                """(document.querySelector('[data-testid="thread-controls-drawer"]')?.textContent ?? "").includes("App.ts")"""
            )
            tapDomElement(
                activity,
                """document.querySelector('[data-testid="oa-drawer-close-btn"]')""",
                "Close Thread Controls Drawer"
            )

            // 6c. Exercise live '@App' composer autocomplete + Coax JNI search.fuzzyRank while preserving composer focus!
            tapDomElement(activity, """document.getElementById("pm-composer-input")""", "Composer textarea")
            evalJsSync(
                activity,
                """
                (() => {
                  const ta = document.getElementById("pm-composer-input");
                  if (!ta) return "missing";
                  ta.focus();
                  ta.value = "@App";
                  try { ta.setSelectionRange(4, 4); } catch (_) {}
                  ta.dispatchEvent(new Event("input", { bubbles: true }));
                  window.__fuzzyTopMatch = "";
                  const origRecv = window.__psionicMobileRecv;
                  window.__psionicMobileRecv = (env) => {
                    if (env && env.id === "e2e-fuzzy-rank-1") {
                      window.__fuzzyTopMatch = env.result?.matches?.[0]?.value ?? "none";
                    }
                    if (typeof origRecv === "function") origRecv(env);
                  };
                  window.psionicMobileAndroid.postMessage(JSON.stringify({
                    id: "e2e-fuzzy-rank-1",
                    method: "search.fuzzyRank",
                    params: {
                      candidates: ["src/index.ts", "apps/psionic-mobile/src/App.ts", "README.md"],
                      query: "App",
                      limit: 5
                    }
                  }));
                  return document.activeElement === ta ? "focused" : "blurred";
                })()
                """.trimIndent()
            )
            waitForJsTruthy(
                activity,
                "Live '@App' composer-autocomplete popover + Coax JNI fuzzyRank without dropping focus",
                """
                (() => {
                  const ta = document.getElementById("pm-composer-input");
                  const pop = document.querySelector('[data-testid="composer-autocomplete"]');
                  return document.activeElement === ta &&
                    Boolean(pop) &&
                    (pop.textContent || "").includes("@App.ts") &&
                    window.__fuzzyTopMatch === "apps/psionic-mobile/src/App.ts";
                })()
                """.trimIndent()
            )

            val focusRetained = evalJsSync(
                activity,
                """
                (() => {
                  const ta = document.getElementById("pm-composer-input");
                  if (!ta) return "missing";
                  ta.value = "";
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
                """document.querySelector('[data-testid="composer-send-btn"]')""",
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

    @Test
    fun pushE2eeMessagingServiceAndAndroidKeystoreVaultOnApi35() {
        val appCtx = ApplicationProvider.getApplicationContext<Context>()
        val vault = KeystoreHostVault.getInstance(appCtx)
        vault.clearAll()

        val vecPub = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEqPnrCNbdyTdocdx2NitJNEiJpftyrZ0CUUf8L3D2siMkpfcrw0ylV0p1qVbGETiXVI82ME7Z0riCqLUaJBO2rg"
        val vecPriv = "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgb85ejblwkzBzLzYCgkff8-CsKwr38D2dw3C1wa1Yy6ehRANCAASo-esI1t3JN2hx3HY2K0k0SIml-3KtnQJRR_wvcPayIySl9yvDTKVXSnWpVsYROJdUjzYwTtnSuIKotRokE7au"
        vault.setExplicitPushKeyPair(PushKeyPairRecord(vecPub, vecPriv))
        assertEquals(vecPub, vault.getOrCreatePushKeyPair().publicKeySpkiBase64Url)

        // 1. Non-truncated E2EE wake -> ALLOW_ONCE + DENY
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
        assertTrue(okPlan.canInlineApprove)
        assertEquals(listOf("ALLOW_ONCE", "DENY"), okPlan.actionIds)

        // 2. Truncated >2600B E2EE wake -> #authority Coax pmc_bridge_can_inline_approve(true, true) == false -> OPEN_IN_APP only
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

        // 3. Notification channels + 409 idempotent settlement on paired host
        PsionicMessagingService.ensureChannels(appCtx)
        val base = daemonServer.url("/").toString().trimEnd('/')
        vault.upsertHost(
            StoredPairedHost(
                hostId = "srv_studio_android_e2e",
                displayName = "StudioMac",
                authority = "127.0.0.1",
                platform = "darwin",
                version = "0.6.0",
                deviceId = "dev_pixel_api35",
                sessionToken = validToken,
                expiresAt = "2028-01-27T00:00:00Z",
                candidateUrls = listOf(CandidateUrlRecord("lan", base))
            )
        )
        val link = ServerLinkManager(vault = vault, context = appCtx)
        try {
            kotlinx.coroutines.runBlocking {
                val first = PsionicMessagingService.executePushActionSettlement(
                    serverLink = link,
                    actionId = "ALLOW_ONCE",
                    hostId = "srv_studio_android_e2e",
                    sessionId = "ses_deploy_1",
                    approvalId = "appr_mig_1",
                    truncated = false
                )
                assertNotNull(first)
                assertEquals(200, first!!.status)
                assertFalse(first.alreadySettled)

                // Second settle hits 409 ApprovalAlreadySettledError -> idempotent alreadySettled=true
                val second = PsionicMessagingService.executePushActionSettlement(
                    serverLink = link,
                    actionId = "ALLOW_ONCE",
                    hostId = "srv_studio_android_e2e",
                    sessionId = "ses_deploy_1",
                    approvalId = "appr_mig_1",
                    truncated = false
                )
                assertNotNull(second)
                assertEquals(409, second!!.status)
                assertTrue(second.alreadySettled)
            }
        } finally {
            link.shutdown()
            vault.clearAll()
        }
    }

    @Test
    fun liveBlindTunnelPairingHostProofStreamingAndApproval() {
        val rawTunnelUri = InstrumentationRegistry.getArguments()
            .getString("psionicE2ePairUri")
            ?.trim()
            .orEmpty()
        org.junit.Assume.assumeTrue(
            "psionicE2ePairUri not set; skipping live blind tunnel E2E",
            rawTunnelUri.isNotEmpty()
        )

        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val appContext = ApplicationProvider.getApplicationContext<Context>()
        val launchIntent = Intent(appContext, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
            putExtra(MainActivity.EXTRA_CLEAR_KEYCHAIN_ON_BOOT, "1")
        }

        val activity = instrumentation.startActivitySync(launchIntent) as MainActivity
        try {
            waitForJsTruthy(
                activity,
                "Unpaired 1-screen gate ready",
                """(document.body?.innerText ?? "").includes("psi pair")"""
            )

            activity.runOnUiThread {
                val viewIntent = Intent(Intent.ACTION_VIEW, Uri.parse(rawTunnelUri)).apply {
                    setPackage(activity.packageName)
                    addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                }
                activity.startActivity(viewIntent)
            }

            waitForJsTruthy(
                activity,
                "Confirm host card over blind tunnel",
                """(document.body?.innerText ?? "").includes("Confirm host") && (document.body?.innerText ?? "").includes("Studio Mac")"""
            )

            tapDomElement(
                activity,
                """Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === "Pair host")""",
                "Pair host (Blind Tunnel Redeem)"
            )

            waitForJsTruthy(
                activity,
                "Paired Inbox loaded over *.tunnel.openagents.com",
                """
                (() => {
                  const t = document.body?.innerText ?? "";
                  return t.includes("Needs input") && t.includes("Deploy migration");
                })()
                """.trimIndent(),
                timeoutMs = 25_000L
            )

            val savedHosts = KeystoreHostVault.getInstance(appContext).loadHosts()
            assertEquals("Expected 1 paired tunnel host", 1, savedHosts.size)
            val tunnelHost = savedHosts.first()
            assertNotNull("Expected pinned Ed25519 host key in KeystoreHostVault", tunnelHost.pinnedHostKey)
            assertTrue(
                "Expected blind_tunnel route only (cellular / Wi-Fi-off proof)",
                tunnelHost.candidateUrls.all { it.kind == "blind_tunnel" && it.url.contains(".tunnel.openagents.com") }
            )

            tapDomElement(
                activity,
                """Array.from(document.querySelectorAll("button, [role='button']")).find(b => b.textContent?.includes("Deploy migration"))""",
                "Deploy migration"
            )
            waitForJsTruthy(
                activity,
                "Allow button visible over blind tunnel",
                """Array.from(document.querySelectorAll("button")).some(b => b.textContent?.trim() === "Allow")""",
                timeoutMs = 20_000L
            )
            tapDomElement(
                activity,
                """Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === "Allow")""",
                "Allow"
            )
            waitForJsTruthy(
                activity,
                "SSE streamed approval settlement over blind tunnel",
                """(document.body?.innerText ?? "").includes("Migration verified clean.")""",
                timeoutMs = 20_000L
            )

            tapDomElement(
                activity,
                """Array.from(document.querySelectorAll("button, [role='tab']")).find(b => b.textContent?.trim() === "Inbox")""",
                "Inbox"
            )
            waitForJsTruthy(
                activity,
                "External catalog row visible",
                """(document.body?.innerText ?? "").includes("Auth token audit")""",
                timeoutMs = 15_000L
            )
            tapDomElement(
                activity,
                """Array.from(document.querySelectorAll("button, [role='button']")).find(b => b.textContent?.includes("Auth token audit"))""",
                "Auth token audit"
            )
            waitForJsTruthy(
                activity,
                "Resume or Continue here visible",
                """Boolean(document.querySelector('[data-testid="external-resume-btn"]')) || Array.from(document.querySelectorAll("button")).some(b => b.textContent?.trim() === "Continue here" || b.textContent?.trim() === "Resume")""",
                timeoutMs = 15_000L
            )
            tapDomElement(
                activity,
                """document.querySelector('[data-testid="external-resume-btn"]') || Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === "Continue here" || b.textContent?.trim() === "Resume")""",
                "Resume catalog session"
            )
            waitForJsTruthy(
                activity,
                "Composer mounted",
                """Boolean(document.getElementById("pm-composer-input"))""",
                timeoutMs = 15_000L
            )
            evalJsSync(
                activity,
                """
                (() => {
                  const ta = document.getElementById("pm-composer-input");
                  if (!ta) return false;
                  ta.focus();
                  ta.value = "Ship mobile phase 1";
                  ta.dispatchEvent(new InputEvent("input", { bubbles: true, data: "1" }));
                  return true;
                })()
                """.trimIndent()
            )
            Thread.sleep(250)
            tapDomElement(
                activity,
                """document.querySelector('[data-testid="composer-send-btn"]')""",
                "Send"
            )
            waitForJsTruthy(
                activity,
                "Streamed follow-up SSE reply over blind tunnel",
                """(document.body?.innerText ?? "").includes("Phase 1 live reply")""",
                timeoutMs = 20_000L
            )
        } finally {
            activity.runOnUiThread {
                activity.finishAndRemoveTask()
            }
            instrumentation.waitForIdleSync()
        }
    }

    @Test
    fun pmu1OtaStagePromoteAndTwoStrikeRollbackQuarantineOnApi35() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val appCtx = ApplicationProvider.getApplicationContext<Context>()

        // Derive deterministic Ed25519 test keypair via #authority Coax Ed25519 on Android API 35
        val seed32 = ByteArray(32) { idx -> (idx + 41).toByte() }
        val rawPub32 = checkNotNull(PmcNativeBridge.ed25519PublicKey(seed32))
        val pubHex = rawPub32.joinToString("") { String.format("%02x", it) }

        // Read embedded WebUI manifest.json so we match exact runtimeFingerprint + reuse unchanged font hashes
        val embManifest = JSONObject(
            appCtx.assets.open("WebUI/manifest.json").use { it.readBytes().toString(Charsets.UTF_8) }
        )
        val hostFp = embManifest.getString("runtimeFingerprint")
        val embFiles = embManifest.getJSONObject("files")

        // Uncompressed Zstd Raw_Block helper supporting multi-block frames (> 128 KiB fonts)
        fun wrapValidZstdRawFrame(raw: ByteArray): ByteArray {
            val out = java.io.ByteArrayOutputStream(raw.size + 32)
            out.write(byteArrayOf(0x28, 0xB5.toByte(), 0x2F, 0xFD.toByte()))
            out.write(0xA0) // FCS_Flag=2 (4 bytes), Single_Segment=1, Checksum=0, Dict=0
            val len = raw.size
            out.write(byteArrayOf((len and 0xFF).toByte(), ((len shr 8) and 0xFF).toByte(), ((len shr 16) and 0xFF).toByte(), ((len shr 24) and 0xFF).toByte()))
            val maxBlock = 128 * 1024
            var offset = 0
            do {
                val chunkLen = minOf(maxBlock, raw.size - offset)
                val isLast = if (offset + chunkLen >= raw.size) 1 else 0
                val bh = isLast or (0 shl 1) or (chunkLen shl 3)
                out.write(byteArrayOf((bh and 0xFF).toByte(), ((bh shr 8) and 0xFF).toByte(), ((bh shr 16) and 0xFF).toByte()))
                if (chunkLen > 0) {
                    out.write(raw, offset, chunkLen)
                }
                offset += chunkLen
            } while (offset < raw.size)
            return out.toByteArray()
        }

        val casMap = java.util.concurrent.ConcurrentHashMap<String, ByteArray>()
        val casDownloads = AtomicInteger(0)
        val activeManifestJson = AtomicReference("")

        fun signManifest(gen: Long, htmlBody: String, broken: Boolean): String {
            val htmlBytes = htmlBody.toByteArray(Charsets.UTF_8)
            val jsText = if (broken) {
                "window.__OTA_GEN__ = $gen; /* broken: omits boot.markInteractive */"
            } else {
                """
                window.__OTA_GEN__ = $gen;
                if (window.psionicMobileAndroid && window.psionicMobileAndroid.postMessage) {
                  window.psionicMobileAndroid.postMessage(JSON.stringify({ id: "ota-boot-$gen", method: "boot.markInteractive", params: {} }));
                }
                """.trimIndent()
            }
            val jsBytes = jsText.toByteArray(Charsets.UTF_8)

            val filesJson = JSONObject()
            var totalBytes = 0L

            fun addBlob(rel: String, raw: ByteArray) {
                val sha = OtaSupervisor.sha256Hex(raw)
                val zst = wrapValidZstdRawFrame(raw)
                val zSha = OtaSupervisor.sha256Hex(zst)
                casMap[sha] = zst
                totalBytes += raw.size.toLong()
                filesJson.put(
                    rel,
                    JSONObject()
                        .put("sha256", sha)
                        .put("bytes", raw.size)
                        .put("zstdSha256", zSha)
                        .put("zstdBytes", zst.size)
                )
            }

            addBlob("index.html", htmlBytes)
            addBlob("assets/ota-entry.js", jsBytes)

            // Carry forward unchanged embedded font assets to prove 0-network CAS deduplication!
            val embKeys = embFiles.keys()
            while (embKeys.hasNext()) {
                val rel = embKeys.next()
                if (rel.endsWith(".woff2") || rel.endsWith(".otf")) {
                    val raw = appCtx.assets.open("WebUI/$rel").use { it.readBytes() }
                    addBlob(rel, raw)
                }
            }

            val sorted = ArrayList<String>()
            val fk = filesJson.keys()
            while (fk.hasNext()) sorted.add(fk.next())
            sorted.sort()

            val lines = ArrayList<String>()
            lines.add("pmu1-manifest-v1")
            lines.add("PMU1")
            lines.add(gen.toString())
            lines.add(hostFp)
            lines.add(totalBytes.toString())
            for (rel in sorted) {
                val f = filesJson.getJSONObject(rel)
                lines.add("$rel:${f.getString("sha256")}:${f.getLong("bytes")}:${f.getString("zstdSha256")}:${f.getLong("zstdBytes")}")
            }
            val canonical = lines.joinToString("\n").toByteArray(Charsets.UTF_8)
            val sig64 = checkNotNull(PmcNativeBridge.ed25519Sign(seed32, canonical))
            val sigB64Url = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(sig64)

            return JSONObject()
                .put("schema", PmcNativeBridge.pmuSchemaId())
                .put("format", "PMU1")
                .put("generation", gen)
                .put("runtimeFingerprint", hostFp)
                .put("totalBytes", totalBytes)
                .put("ed25519Signature", sigB64Url)
                .put("files", filesJson)
                .toString()
        }

        val otaServer = MockWebServer()
        otaServer.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path.orEmpty()
                if (p == "/latest.pmu1.json") {
                    return MockResponse()
                        .setResponseCode(200)
                        .setHeader("Content-Type", "application/json")
                        .setBody(activeManifestJson.get())
                }
                if (p.startsWith("/cas/") && p.endsWith(".zst")) {
                    val sha = p.removePrefix("/cas/").removeSuffix(".zst")
                    val bytes = casMap[sha] ?: return MockResponse().setResponseCode(404)
                    casDownloads.incrementAndGet()
                    return MockResponse()
                        .setResponseCode(200)
                        .setBody(okio.Buffer().write(bytes))
                }
                return MockResponse().setResponseCode(404)
            }
        }
        otaServer.start()

        fun closeActivityCleanly(act: MainActivity) {
            act.runOnUiThread { act.finishAndRemoveTask() }
            instrumentation.waitForIdleSync()
            val deadline = System.currentTimeMillis() + 5_000L
            while (!act.isDestroyed && System.currentTimeMillis() < deadline) {
                Thread.sleep(40)
            }
        }

        try {
            val feedUrl = otaServer.url("/latest.pmu1.json").toString()
            activeManifestJson.set(
                signManifest(
                    gen = 2L,
                    htmlBody = """<!doctype html><html><body style="background:#000;color:#fff"><h1>OTA Generation 2 Live</h1><script src="/assets/ota-entry.js"></script></body></html>""",
                    broken = false
                )
            )

            // 1. Launch #1: wait for Embedded Gen 1 boot.markInteractive, then stage healthy Gen 2
            //    (downloads ONLY index.html + ota-entry.js = 2 blobs; 0 font downloads!)
            val intent1 = Intent(appCtx, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                putExtra(MainActivity.EXTRA_CLEAR_OTA_ON_BOOT, "1")
                putExtra(MainActivity.EXTRA_OTA_WATCHDOG_MS, 2500L)
                putExtra(MainActivity.EXTRA_OTA_TEST_PUBKEY_HEX, pubHex)
            }
            val act1 = instrumentation.startActivitySync(intent1) as MainActivity
            try {
                waitForJsTruthy(
                    act1,
                    "Embedded Gen 1 ready",
                    """((document.body?.innerText ?? "").includes("Scan QR") || (document.body?.innerText ?? "").includes("Psionic Code"))"""
                )
                val stage2 = kotlinx.coroutines.runBlocking {
                    act1.otaSupervisor.checkAndStage(feedUrl)
                }
                assertTrue(stage2.updated)
                assertEquals(2L, stage2.stagedGeneration)
                assertEquals("Expected only 2 changed blobs downloaded (fonts deduplicated)", 2, stage2.downloadedBlobs)
                assertTrue("Expected >= 3 unchanged fonts deduplicated", stage2.reusedCachedBlobs >= 3)
                assertEquals(2, casDownloads.get())
            } finally {
                closeActivityCleanly(act1)
            }

            // 2. Launch #2: boots staged Gen 2 in WebView -> fires boot.markInteractive -> promotes activeGeneration = 2,
            //    then stages broken Gen 3!
            val intent2 = Intent(appCtx, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                putExtra(MainActivity.EXTRA_OTA_WATCHDOG_MS, 2500L)
                putExtra(MainActivity.EXTRA_OTA_TEST_PUBKEY_HEX, pubHex)
            }
            val act2 = instrumentation.startActivitySync(intent2) as MainActivity
            try {
                waitForJsTruthy(act2, "OTA Gen 2 rendered", """document.body.innerText.includes("OTA Generation 2 Live")""")
                assertEquals(2L, act2.otaSupervisor.statusSnapshot().activeGeneration)

                activeManifestJson.set(
                    signManifest(
                        gen = 3L,
                        htmlBody = """<!doctype html><html><body style="background:#000;color:#fff"><h1>Broken Gen 3</h1><script src="/assets/ota-entry.js"></script></body></html>""",
                        broken = true
                    )
                )
                val stage3 = kotlinx.coroutines.runBlocking {
                    act2.otaSupervisor.checkAndStage(feedUrl)
                }
                assertEquals(3L, stage3.stagedGeneration)
            } finally {
                closeActivityCleanly(act2)
            }

            // 3. Launch #3: boots broken Gen 3 (Strike 1) -> 2.5s watchdog expires -> automatically reloads Gen 2!
            val act3 = instrumentation.startActivitySync(intent2) as MainActivity
            try {
                waitForJsTruthy(act3, "Fallback to Gen 2 after Strike 1", """document.body.innerText.includes("OTA Generation 2 Live")""")
                assertEquals(1L, act3.otaSupervisor.statusSnapshot().stagedStrikes)
            } finally {
                closeActivityCleanly(act3)
            }

            // 4. Launch #4: boots broken Gen 3 (Strike 2) -> 2.5s watchdog expires -> permanently quarantines Gen 3 & reloads Gen 2!
            val act4 = instrumentation.startActivitySync(intent2) as MainActivity
            try {
                waitForJsTruthy(act4, "Fallback to Gen 2 after Strike 2 quarantine", """document.body.innerText.includes("OTA Generation 2 Live")""")
                val finalStatus = act4.otaSupervisor.statusSnapshot()
                assertEquals(2L, finalStatus.activeGeneration)
                assertEquals(0L, finalStatus.stagedGeneration)
                assertEquals(listOf(3L), finalStatus.quarantinedGenerations)
            } finally {
                closeActivityCleanly(act4)
            }
        } finally {
            runCatching { otaServer.shutdown() }
            File(appCtx.filesDir, "PsionicOTA").deleteRecursively()
        }
    }

    @Test
    fun attachmentUploadPsf1PreviewAndShareIntentSendLaterFlush() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val appCtx = ApplicationProvider.getApplicationContext<Context>()
        PendingShareQueueStore.defaultQueueDir(appCtx).deleteRecursively()
        MediaPickerFragment.testMockAttachmentsQueue = null

        // Build a 1x1 PNG + synthetic EXIF-GPS JPEG
        val onePxPng = java.util.Base64.getDecoder().decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
        )
        val exifPayload = "Exif\u0000\u0000GPSLatitude=37.7749,GPSLongitude=-122.4194".toByteArray(Charsets.US_ASCII)
        val exifLen = exifPayload.size + 2
        val bos = java.io.ByteArrayOutputStream()
        bos.write(byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE1.toByte()))
        bos.write(byteArrayOf(((exifLen shr 8) and 0xFF).toByte(), (exifLen and 0xFF).toByte()))
        bos.write(exifPayload)
        bos.write(byteArrayOf(0xFF.toByte(), 0xDA.toByte(), 0x00, 0x04, 0x11, 0x22, 0x33, 0xFF.toByte(), 0xD9.toByte()))
        val normalizedMock = AttachmentMediaNormalizer.normalizeImageBytes(bos.toByteArray(), "IMG_ANDROID_GPS.jpg")!!
        assertTrue(normalizedMock.exifStripped)
        assertFalse(
            String(java.util.Base64.getDecoder().decode(normalizedMock.base64Data), Charsets.ISO_8859_1)
                .contains("GPSLatitude")
        )

        val uploadCount = AtomicInteger(0)
        val visionPromptReceived = AtomicBoolean(false)
        val visionImagesCount = AtomicInteger(0)
        val shareOfflineMode = AtomicBoolean(false)
        val sharedSessionIds = java.util.concurrent.CopyOnWriteArrayList<String>()
        val sharedPromptMsgIds = java.util.concurrent.CopyOnWriteArrayList<String>()

        val attachServer = MockWebServer()
        attachServer.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val rawPath = request.path ?: "/"
                val pathOnly = rawPath.substringBefore('?')
                val queryStr = rawPath.substringAfter('?', "")

                if (shareOfflineMode.get() && pathOnly != "/api/pair/redeem") {
                    return jsonResponse(503, JSONObject().put("message", "Temporary offline"))
                }
                if (pathOnly == "/api/health") {
                    return jsonResponse(200, JSONObject().put("ok", true).put("id", "srv_att_and_1"))
                }
                if (pathOnly == "/api/pair/redeem" && request.method == "POST") {
                    val base = attachServer.url("/").toString().trimEnd('/')
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("sessionToken", validToken)
                            .put("deviceId", "dev_and_att_1")
                            .put("serverId", "srv_att_and_1")
                            .put("hostName", "Android Studio Host")
                            .put("platform", "darwin")
                            .put("version", "0.6.0")
                            .put("expiresAt", "2028-01-01T00:00:00Z")
                            .put(
                                "candidateUrls",
                                JSONArray().put(JSONObject().put("kind", "lan").put("url", base))
                            )
                    )
                }
                if (pathOnly == "/api/session" && request.method == "GET") {
                    val arr = JSONArray().put(
                        JSONObject()
                            .put("id", "ses_vis_1")
                            .put("title", "Vision upload thread")
                            .put("status", "idle")
                            .put("model", "google/gemini-4-carbon")
                            .put("cwd", "/workspace")
                            .put("updatedAt", "2026-12-23T08:00:00Z")
                            .put("turns", 0)
                            .put("latestSeq", 1)
                            .put("pendingApprovals", JSONArray())
                    )
                    return jsonResponse(200, JSONObject().put("sessions", arr))
                }
                if (pathOnly == "/api/catalog/session") {
                    return jsonResponse(200, JSONObject().put("sessions", JSONArray()))
                }
                if (pathOnly == "/api/session/ses_vis_1" && request.method == "GET") {
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("id", "ses_vis_1")
                            .put("title", "Vision upload thread")
                            .put("status", "idle")
                            .put("pendingApprovals", JSONArray())
                    )
                }
                if (pathOnly == "/api/session/ses_vis_1/diff") {
                    return jsonResponse(200, JSONObject().put("sessionID", "ses_vis_1").put("diffs", JSONArray()))
                }
                if (pathOnly == "/api/session/ses_vis_1/upload" && request.method == "GET") {
                    return jsonResponse(200, JSONObject().put("sessionID", "ses_vis_1").put("uploads", JSONArray()))
                }
                if (pathOnly == "/api/session/ses_vis_1/upload" && request.method == "POST") {
                    val bodyObj = JSONObject(request.body.readUtf8())
                    uploadCount.incrementAndGet()
                    val previewUrl = "/api/session/ses_vis_1/file?ticket=psf1.and_img_1"
                    val attObj = JSONObject()
                        .put("kind", "image")
                        .put("sha256", "sha_and_1")
                        .put("fileName", bodyObj.optString("fileName", "IMG_ANDROID_GPS.jpg"))
                        .put("mediaType", "image/png")
                        .put("byteLength", onePxPng.size)
                        .put("storedPath", "/tmp/uploads/ses_vis_1/sha_and_1.png")
                        .put(
                            "image",
                            JSONObject()
                                .put("mediaType", "image/png")
                                .put("base64Data", java.util.Base64.getEncoder().encodeToString(onePxPng))
                        )
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("ok", true)
                            .put("sessionID", "ses_vis_1")
                            .put("attachment", attObj)
                            .put("previewUrl", previewUrl)
                    )
                }
                if (pathOnly == "/api/session/ses_vis_1/file" && queryStr.contains("ticket=psf1.and_img_1")) {
                    return MockResponse()
                        .setResponseCode(200)
                        .setHeader("Content-Type", "image/png")
                        .setHeader("Access-Control-Allow-Origin", "*")
                        .setBody(okio.Buffer().write(onePxPng))
                }
                if (pathOnly == "/api/session/ses_vis_1/prompt" && request.method == "POST") {
                    val bodyObj = JSONObject(request.body.readUtf8())
                    visionImagesCount.set(bodyObj.optJSONArray("images")?.length() ?: 0)
                    visionPromptReceived.set(true)
                    return jsonResponse(200, JSONObject().put("accepted", true))
                }
                if (pathOnly == "/api/session/ses_vis_1/log") {
                    val follow = queryStr.contains("follow=true")
                    if (!follow) return sseResponse(": heartbeat\n\n")
                    val deadline = System.currentTimeMillis() + 8_000L
                    while (!visionPromptReceived.get() && System.currentTimeMillis() < deadline) {
                        Thread.sleep(40)
                    }
                    val sb = StringBuilder(": heartbeat\n\n")
                    if (visionPromptReceived.get()) {
                        sb.append(
                            sseLine(
                                2,
                                "turn_start",
                                JSONObject().put("seq", 2).put("type", "turn_start").put("turnNumber", 1).put("prompt", "Inspect attached image.")
                            )
                        )
                        sb.append(
                            sseLine(
                                3,
                                "turn_event",
                                JSONObject()
                                    .put("seq", 3)
                                    .put("type", "turn_event")
                                    .put("turnNumber", 1)
                                    .put("event", JSONObject().put("_tag", "Done").put("turnId", "1").put("text", "Android diagram verified."))
                            )
                        )
                        sb.append(sseLine(4, "turn_complete", JSONObject().put("seq", 4).put("type", "turn_complete").put("turnNumber", 1)))
                    }
                    return sseResponse(sb.toString())
                }
                if (pathOnly == "/api/session" && request.method == "POST") {
                    val bodyObj = JSONObject(request.body.readUtf8())
                    val sid = bodyObj.optString("sessionID", "ses_new")
                    if (sharedSessionIds.contains(sid)) {
                        return jsonResponse(400, JSONObject().put("message", "Session '$sid' already exists"))
                    }
                    sharedSessionIds.add(sid)
                    return jsonResponse(200, JSONObject().put("id", sid))
                }
                if (pathOnly.startsWith("/api/session/ses_") && pathOnly.endsWith("/upload") && request.method == "POST") {
                    val sid = pathOnly.removePrefix("/api/session/").removeSuffix("/upload")
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("ok", true)
                            .put("sessionID", sid)
                            .put(
                                "attachment",
                                JSONObject()
                                    .put("kind", "image")
                                    .put("sha256", "sha_share_1")
                                    .put("fileName", "shared.png")
                                    .put("mediaType", "image/png")
                                    .put("byteLength", onePxPng.size)
                                    .put("storedPath", "/tmp/uploads/$sid/sha_share_1.png")
                            )
                            .put("previewUrl", "/api/session/$sid/file?ticket=psf1.share_1")
                    )
                }
                if (pathOnly.startsWith("/api/session/ses_") && pathOnly.endsWith("/prompt") && request.method == "POST") {
                    val bodyObj = JSONObject(request.body.readUtf8())
                    val msgId = bodyObj.optJSONObject("metadata")?.optString("clientMessageId").orEmpty()
                    if (!sharedPromptMsgIds.contains(msgId)) {
                        sharedPromptMsgIds.add(msgId)
                    } else {
                        sharedPromptMsgIds.add("DUP:$msgId")
                    }
                    return jsonResponse(200, JSONObject().put("accepted", true))
                }

                return jsonResponse(404, JSONObject().put("message", "Not found: $pathOnly"))
            }
        }
        attachServer.start()

        fun closeAct(act: MainActivity) {
            act.runOnUiThread { act.finishAndRemoveTask() }
            instrumentation.waitForIdleSync()
            val dl = System.currentTimeMillis() + 5_000L
            while (!act.isDestroyed && System.currentTimeMillis() < dl) {
                Thread.sleep(40)
            }
        }

        try {
            val baseOrigin = attachServer.url("/").toString().trimEnd('/')
            val pairUri = "psioniccode://pair?c=pspair_and_att_1&cc=CD5678&n=Android%20Studio%20Host&u=${URLEncoder.encode(baseOrigin, "UTF-8")}"

            // 1. Pair, attach normalized EXIF-stripped image, send, and verify psf1.* inline thumbnail loads!
            MediaPickerFragment.testMockAttachmentsQueue = listOf(normalizedMock)
            val intent1 = Intent(appCtx, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                putExtra(MainActivity.EXTRA_CLEAR_KEYCHAIN_ON_BOOT, "1")
                putExtra(MainActivity.EXTRA_CLEAR_OTA_ON_BOOT, "1")
                putExtra(MainActivity.EXTRA_INITIAL_PAIR_URI, pairUri)
            }
            val act1 = instrumentation.startActivitySync(intent1) as MainActivity
            try {
                waitForJsTruthy(act1, "Pair confirm card", """Boolean(document.querySelector('[data-testid="confirm-pair-btn"]'))""")
                tapDomElement(act1, """document.querySelector('[data-testid="confirm-pair-btn"]')""", "Pair host")
                waitForJsTruthy(act1, "Vision thread row", """document.body.innerText.includes("Vision upload thread")""")
                tapDomElement(act1, """document.querySelector('[data-testid="open-live-ses_vis_1"]')""", "Open Vision thread")

                waitForJsTruthy(
                    act1,
                    "Vision thread loaded and Attach button ready",
                    """document.body.innerText.includes("Ready for your prompt.") && Boolean(document.querySelector('[data-testid="composer-attach-btn"]'))"""
                )
                tapDomElement(act1, """document.querySelector('[data-testid="composer-attach-btn"]')""", "Attach")
                waitForJsTruthy(
                    act1,
                    "Attach source drawer settled in viewport",
                    """(() => { const el = document.querySelector('[data-testid="attach-source-library"]'); if (!el) return false; const r = el.getBoundingClientRect(); return r.height > 10 && r.top > 0 && r.top < window.innerHeight - 20; })()"""
                )
                Thread.sleep(180)
                tapDomElement(act1, """document.querySelector('[data-testid="attach-source-library"]')""", "Photo library")

                waitForJsTruthy(act1, "Attachment preview chip", """Boolean(document.querySelector('[data-testid="composer-attachment-chip-0"]'))""")
                tapDomElement(act1, """document.querySelector('[data-testid="composer-send-btn"]')""", "Send attachment")

                waitForJsTruthy(act1, "Assistant reply", """document.body.innerText.includes("Android diagram verified.")""")
                waitForJsTruthy(
                    act1,
                    "Inline psf1.* thumbnail loaded",
                    """(() => { const img = document.querySelector('[data-testid="transcript-psf1-thumb-0"]'); return Boolean(img && img.src.includes("ticket=psf1.and_img_1") && img.complete && img.naturalWidth > 0); })()"""
                )
                assertEquals(1, uploadCount.get())
                assertEquals(1, visionImagesCount.get())
            } finally {
                closeAct(act1)
            }

            // 2. Launch with ACTION_SEND while host is offline (503) -> ShareIntentSheetDialog stages PendingShares ->
            //    onFinished triggers share.drainPending into PromptOutboxQueue -> restore host -> 0-duplicate flush!
            shareOfflineMode.set(true)
            val shareIntent = Intent(Intent.ACTION_SEND).apply {
                setClass(appCtx, MainActivity::class.java)
                type = "image/png"
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                putExtra(Intent.EXTRA_TEXT, "Shared Android bug screenshot")
                putExtra(MainActivity.EXTRA_TEST_SHARE_IMAGE_BYTES, onePxPng)
                putExtra(MainActivity.EXTRA_TEST_SHARE_FILE_NAME, "shared.png")
            }
            val act2 = instrumentation.startActivitySync(shareIntent) as MainActivity
            try {
                // Wait for ShareIntentSheetDialog and click its native "Send" button
                val dialogDeadline = System.currentTimeMillis() + 6_000L
                var clickedShareSend = false
                while (!clickedShareSend && System.currentTimeMillis() < dialogDeadline) {
                    val latch = CountDownLatch(1)
                    act2.runOnUiThread {
                        val sheet = act2.supportFragmentManager.findFragmentByTag("psionic_share_sheet") as? ShareIntentSheetDialog
                        val btn = sheet?.dialog?.window?.decorView?.findViewWithTag<android.widget.Button>("psionic_share_send_btn")
                        if (btn != null && btn.isEnabled) {
                            btn.performClick()
                            clickedShareSend = true
                        }
                        latch.countDown()
                    }
                    latch.await(2, TimeUnit.SECONDS)
                    if (!clickedShareSend) Thread.sleep(100)
                }
                assertTrue("Expected ShareIntentSheetDialog Send button click", clickedShareSend)

                // Wait until offline fallback queues the shared item in WebView UI
                waitForJsTruthy(
                    act2,
                    "Offline share queued in outbox",
                    """document.body.innerText.includes("Queued shared item") || Boolean(document.querySelector('[data-testid="turn-outbox"]'))"""
                )

                // Restore host connectivity and fire online event so PromptOutboxQueue flushes!
                shareOfflineMode.set(false)
                evalJsSync(
                    act2,
                    """window.__PSIONIC_MOBILE_EVENT__ && window.__PSIONIC_MOBILE_EVENT__("network.changed", { networkType: "wifi", vpnActive: false })"""
                )

                val flushDeadline = System.currentTimeMillis() + 8_000L
                while (sharedPromptMsgIds.isEmpty() && System.currentTimeMillis() < flushDeadline) {
                    Thread.sleep(100)
                }
                assertEquals(1, sharedSessionIds.size)
                assertEquals(1, sharedPromptMsgIds.size)
                assertFalse("Must have 0 duplicate prompt turns: $sharedPromptMsgIds", sharedPromptMsgIds.any { it.startsWith("DUP:") })
            } finally {
                closeAct(act2)
            }
        } finally {
            runCatching { attachServer.shutdown() }
            runCatching { KeystoreHostVault.getInstance(appCtx).clearAll() }
            PendingShareQueueStore.defaultQueueDir(appCtx).deleteRecursively()
            MediaPickerFragment.testMockAttachmentsQueue = null
        }
    }

    @Test
    fun externalHarnessObservedActiveLiveTailAndNativeResumeApproval() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val appCtx = ApplicationProvider.getApplicationContext<Context>()
        val extToken = "pss1.android_15038_ext_token"
        val isTerminalIdle = AtomicBoolean(false)
        val tailDelivered = AtomicBoolean(false)
        val resumeModeUsed = AtomicReference("")
        val resumedPrompt = AtomicReference("")
        val resumeApprovalSettled = AtomicBoolean(false)

        val extServer = MockWebServer()
        extServer.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val rawPath = request.path ?: "/"
                val pathOnly = rawPath.substringBefore('?')
                val queryStr = rawPath.substringAfter('?', "")
                val auth = request.getHeader("Authorization").orEmpty()

                if (request.method == "GET" && pathOnly.startsWith("/auth/connect/")) {
                    return jsonResponse(
                        200,
                        JSONObject().put("hostName", "Dev Workstation").put("confirmationCode", "EX3815")
                    )
                }
                if (request.method == "POST" && pathOnly == "/api/pair/redeem") {
                    val base = extServer.url("/").toString().trimEnd('/')
                    val cands = JSONArray().put(JSONObject().put("kind", "lan").put("url", base))
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("serverId", "srv_android_15038")
                            .put("hostName", "Dev Workstation")
                            .put("platform", "darwin")
                            .put("version", "0.6.0")
                            .put("deviceId", "dev_android_15038")
                            .put("sessionToken", extToken)
                            .put("expiresAt", "2028-01-27T00:00:00Z")
                            .put("candidateUrls", cands)
                    )
                }
                if (auth != "Bearer $extToken") {
                    return jsonResponse(401, JSONObject().put("error", "unauthorized"))
                }
                if (request.method == "GET" && pathOnly == "/api/health") {
                    return jsonResponse(200, JSONObject().put("id", "srv_android_15038").put("ok", true))
                }
                if (request.method == "GET" && pathOnly == "/api/session") {
                    return jsonResponse(200, JSONObject().put("sessions", JSONArray()))
                }
                if (request.method == "GET" && pathOnly == "/api/catalog/session") {
                    val mode = if (isTerminalIdle.get()) "handoff_ready" else "observed_active"
                    val cat = JSONArray().put(
                        JSONObject()
                            .put("catalogId", "cat_claude_live_1")
                            .put("harness", "claude-code")
                            .put("externalSessionId", "cl_android_38")
                            .put("title", "External Terminal Audit")
                            .put("cwd", "/Users/chris/openagents")
                            .put("model", "claude-code")
                            .put("updatedAt", "2026-12-23T01:00:00Z")
                            .put("updatedAtMs", 1798000100000L)
                            .put("turnCount", 2)
                            .put("messageCount", 4)
                            .put("controlMode", mode)
                    )
                    return jsonResponse(200, JSONObject().put("sessions", cat))
                }
                if (request.method == "GET" && pathOnly == "/api/catalog/session/cat_claude_live_1") {
                    val mode = if (isTerminalIdle.get()) "handoff_ready" else "observed_active"
                    val events = JSONArray()
                        .put(JSONObject().put("kind", "user_message").put("text", "Inspect SQLite FTS5"))
                        .put(JSONObject().put("kind", "text_delta").put("text", "Initial terminal output."))
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("catalogId", "cat_claude_live_1")
                            .put("title", "External Terminal Audit")
                            .put("harness", "claude-code")
                            .put("controlMode", mode)
                            .put("events", events)
                    )
                }
                if (request.method == "GET" && pathOnly == "/api/event") {
                    Thread.sleep(250)
                    tailDelivered.set(true)
                    val deltaArr = JSONArray().put(
                        JSONObject().put("kind", "text_delta").put("text", "Android live fs.watch tail delta!")
                    )
                    val dataObj = JSONObject()
                        .put("catalogId", "cat_claude_live_1")
                        .put("harness", "claude-code")
                        .put("externalSessionId", "cl_android_38")
                        .put("title", "External Terminal Audit")
                        .put("cwd", "/Users/chris/openagents")
                        .put("model", "claude-code")
                        .put("controlMode", "observed_active")
                        .put("updatedAtMs", System.currentTimeMillis())
                        .put("turnCount", 2)
                        .put("messageCount", 5)
                        .put("deltaEvents", deltaArr)
                    val envelope = JSONObject()
                        .put("id", "ev_cat_1")
                        .put("type", "catalog.updated")
                        .put("createdAt", System.currentTimeMillis())
                        .put("data", dataObj)
                    return sseResponse("id: ev_cat_1\nevent: catalog.updated\ndata: $envelope\n\n")
                }
                if (request.method == "POST" && pathOnly == "/api/catalog/session/cat_claude_live_1/continue") {
                    val bodyObj = runCatching { JSONObject(request.body.readUtf8()) }.getOrDefault(JSONObject())
                    val reqMode = bodyObj.optString("mode", "")
                    if (reqMode == "native_resume" && !isTerminalIdle.get()) {
                        return jsonResponse(
                            409,
                            JSONObject()
                                .put("_tag", "ActiveExternalWriterError")
                                .put("message", "Session is actively running in a desktop terminal")
                        )
                    }
                    resumeModeUsed.set(reqMode.ifEmpty { "native_resume" })
                    resumedPrompt.set(bodyObj.optString("prompt", "").ifEmpty { "Check git status on Android" })
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("ok", true)
                            .put("mode", resumeModeUsed.get())
                            .put("driverKind", "claude")
                            .put("session", JSONObject().put("id", "ses_native_resumed_1"))
                    )
                }
                if (request.method == "GET" && pathOnly == "/api/session/ses_native_resumed_1") {
                    val pending = JSONArray()
                    if (!resumeApprovalSettled.get()) {
                        pending.put(
                            JSONObject()
                                .put("approvalID", "appr_ext_1")
                                .put("sessionID", "ses_native_resumed_1")
                                .put("toolName", "Bash")
                                .put("summary", "git status")
                                .put("rawArgs", """{"command":"git status"}""")
                        )
                    }
                    val status = if (!resumeApprovalSettled.get()) "waiting_approval" else "idle"
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("id", "ses_native_resumed_1")
                            .put("title", "External Terminal Audit (claude-code)")
                            .put("status", status)
                            .put("pendingApprovals", pending)
                    )
                }
                if (request.method == "GET" && pathOnly == "/api/session/ses_native_resumed_1/diff") {
                    return jsonResponse(200, JSONObject().put("sessionID", "ses_native_resumed_1").put("diffs", JSONArray()))
                }
                if (request.method == "POST" && pathOnly == "/api/session/ses_native_resumed_1/prompt") {
                    val bodyObj = runCatching { JSONObject(request.body.readUtf8()) }.getOrDefault(JSONObject())
                    resumedPrompt.set(bodyObj.optString("prompt", "Resume from Android"))
                    return jsonResponse(200, JSONObject().put("accepted", true))
                }
                if (request.method == "POST" && pathOnly == "/api/session/ses_native_resumed_1/approval/appr_ext_1") {
                    resumeApprovalSettled.set(true)
                    return jsonResponse(200, JSONObject().put("settled", true).put("decision", "allow"))
                }
                if (request.method == "GET" && pathOnly == "/api/session/ses_native_resumed_1/log") {
                    val follow = queryStr.contains("follow=true")
                    if (!follow) {
                        val sb = StringBuilder()
                        sb.append(
                            sseLine(
                                1,
                                "turn_start",
                                JSONObject().put("seq", 1).put("type", "turn_start").put("turnNumber", 1).put("prompt", resumedPrompt.get())
                            )
                        )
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
                                            .put("approvalID", "appr_ext_1")
                                            .put("sessionID", "ses_native_resumed_1")
                                            .put("toolName", "Bash")
                                            .put("summary", "git status")
                                            .put("rawArgs", """{"command":"git status"}""")
                                    )
                            )
                        )
                        return sseResponse(sb.toString())
                    }
                    val waitAppr = System.currentTimeMillis() + 8_000L
                    while (!resumeApprovalSettled.get() && System.currentTimeMillis() < waitAppr) {
                        Thread.sleep(40)
                    }
                    val sb = StringBuilder(": heartbeat\n\n")
                    if (resumeApprovalSettled.get()) {
                        sb.append(
                            sseLine(
                                3,
                                "approval_resolved",
                                JSONObject().put("seq", 3).put("type", "approval_resolved").put("turnNumber", 1).put("approvalID", "appr_ext_1")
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
                                    .put("event", JSONObject().put("_tag", "Delta").put("turnId", "1").put("text", "Android native resume approved!"))
                            )
                        )
                        sb.append(sseLine(5, "turn_complete", JSONObject().put("seq", 5).put("type", "turn_complete").put("turnNumber", 1)))
                    }
                    return sseResponse(sb.toString())
                }
                return jsonResponse(404, JSONObject().put("error", "not_found"))
            }
        }
        extServer.start()

        val base = extServer.url("/").toString().trimEnd('/')
        val pairUri = "psioniccode://pair?c=ext15038&u=" + URLEncoder.encode(base, "UTF-8")
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(pairUri)).apply {
            setClass(appCtx, MainActivity::class.java)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
            putExtra(MainActivity.EXTRA_CLEAR_KEYCHAIN_ON_BOOT, "1")
        }

        val act = instrumentation.startActivitySync(intent) as MainActivity
        try {
            waitForJsTruthy(act, "Confirm host card", """document.body.innerText.includes("Confirm host")""")
            tapDomElement(act, """Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === "Pair host")""", "Pair host")

            waitForJsTruthy(act, "External Terminal Audit row", """document.body.innerText.includes("External Terminal Audit")""")
            tapDomElement(
                act,
                """Array.from(document.querySelectorAll("button")).find(b => b.textContent?.includes("External Terminal Audit"))""",
                "Open External Terminal Audit"
            )

            // 1. Verify observed_active banner & live catalog.updated SSE tail delta
            waitForJsTruthy(
                act,
                "observed_active banner with disabled Resume",
                """
                (() => {
                  const banner = document.querySelector('[data-testid="external-session-banner"]');
                  const resumeBtn = document.querySelector('[data-testid="external-resume-btn"]');
                  return banner?.getAttribute("data-control-mode") === "observed_active"
                    && Boolean(resumeBtn && (resumeBtn.disabled === true || resumeBtn.hasAttribute("disabled")));
                })()
                """.trimIndent()
            )

            waitForJsTruthy(
                act,
                "Live fs.watch tail delta streamed on Android",
                """document.body.innerText.includes("Android live fs.watch tail delta!")"""
            )

            // 2. Flip terminal session to idle -> wait for catalog-idle-probe to enable Resume -> tap Resume!
            isTerminalIdle.set(true)
            waitForJsTruthy(
                act,
                "handoff_ready banner with enabled Resume",
                """
                (() => {
                  const banner = document.querySelector('[data-testid="external-session-banner"]');
                  const resumeBtn = document.querySelector('[data-testid="external-resume-btn"]');
                  return banner?.getAttribute("data-control-mode") === "handoff_ready"
                    && Boolean(resumeBtn) && !resumeBtn.hasAttribute("disabled");
                })()
                """.trimIndent()
            )

            // 3. Tap Resume (native_resume) -> settle live Bash approval -> verify streamed native reply!
            tapDomElement(act, """document.querySelector('[data-testid="external-resume-btn"]')""", "Resume native")
            waitForJsTruthy(
                act,
                "Switched to live native_resume session",
                """!document.querySelector('[data-testid="external-session-banner"]')"""
            )
            assertEquals("native_resume", resumeModeUsed.get())

            waitForJsTruthy(act, "Native driver approval card", """document.body.innerText.includes("git status") && document.body.innerText.includes("Allow")""")
            tapDomElement(act, """Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === "Allow")""", "Allow")

            waitForJsTruthy(
                act,
                "Streamed native resume reply after approval",
                """document.body.innerText.includes("Android native resume approved!")"""
            )
        } finally {
            runCatching { act.finish() }
            runCatching { extServer.shutdown() }
            runCatching { KeystoreHostVault.getInstance(appCtx).clearAll() }
        }
    }

    @Test
    fun cloudVaultKeystorePasskeyPrfAndAll23BridgeRpcsAdmitted() {
        val appCtx = ApplicationProvider.getApplicationContext<Context>()
        val vault = KeystoreHostVault.getInstance(appCtx)
        vault.clearAll()

        val all23Rpcs = listOf(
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
            "media.pickAttachments",
            "share.drainPending",
            "search.fuzzyRank",
            "transport.request",
            "transport.openSse",
            "transport.closeSse",
            "ota.getStatus",
            "ota.checkAndStage",
            "ota.applyStaged",
            "auth.startOAuthPkce",
            "auth.passkeyPrf",
            "auth.cloudVault"
        )
        assertEquals(23, all23Rpcs.size)
        for (rpc in all23Rpcs) {
            assertTrue("Expected Coax C11 JNI to admit $rpc", PmcNativeBridge.admitRpc(rpc))
        }
        assertFalse(PmcNativeBridge.admitRpc("auth.signIn"))

        val replies = java.util.concurrent.CopyOnWriteArrayList<JSONObject>()
        val host = MobileBridgeHost(
            serverLink = ServerLinkManager(vault, appCtx),
            customJsEvaluator = { js ->
                val prefix = "window.__psionicMobileRecv("
                val idx = js.indexOf(prefix)
                if (idx >= 0) {
                    val jsonPart = js.substring(idx + prefix.length, js.lastIndexOf(')'))
                    replies.add(JSONObject(jsonPart))
                }
            }
        )

        // 1. Hardware Keystore AES-256-GCM Cloud Vault set -> get -> clear round-trip
        val setPayload = JSONObject()
            .put("id", "cv-set-1")
            .put("method", "auth.cloudVault")
            .put(
                "params",
                JSONObject()
                    .put("vaultAction", "set")
                    .put(
                        "cloudVault",
                        JSONObject()
                            .put("accountId", "wos_android_1")
                            .put("email", "android@openagents.com")
                            .put("label", "Android Dev")
                            .put("origin", "https://openagents.com")
                            .put("accessToken", "oa_at_android_keystore_1")
                            .put("balanceUsdMicros", 15_000_000)
                    )
            )
        host.postMessage(setPayload.toString())
        val setReply = replies.first { it.getString("id") == "cv-set-1" }
        assertTrue(setReply.getBoolean("ok"))

        // Verify encrypted file on disk contains zero plaintext token bytes
        val cloudEncFile = File(appCtx.noBackupFilesDir, "paired_hosts_vault.v1.enc.cloud.enc")
        assertTrue("Encrypted cloud vault file should exist", cloudEncFile.isFile)
        assertFalse(cloudEncFile.readText().contains("oa_at_android_keystore_1"))

        host.postMessage(
            JSONObject()
                .put("id", "cv-get-1")
                .put("method", "auth.cloudVault")
                .put("params", JSONObject().put("vaultAction", "get"))
                .toString()
        )
        val getReply = replies.first { it.getString("id") == "cv-get-1" }
        assertTrue(getReply.getBoolean("ok"))
        assertEquals(
            "android@openagents.com",
            getReply.getJSONObject("result").getJSONObject("cloudVault").getString("email")
        )

        // 2. Zero-knowledge client-only Keystore vault secret PRF derivation for OA3E v3 KEK unwrap
        host.postMessage(
            JSONObject()
                .put("id", "prf-1")
                .put("method", "auth.passkeyPrf")
                .put(
                    "params",
                    JSONObject()
                        .put("accountId", "wos_android_1")
                        .put("prfSaltBase64Url", "YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXoxMjM0NTY")
                        .put("credentialId", "client-vault-secret-v1")
                )
                .toString()
        )
        val prfReply = replies.first { it.getString("id") == "prf-1" }
        assertTrue(prfReply.getBoolean("ok"))
        val prfOut = prfReply.getJSONObject("result").getString("prfOutputBase64Url")
        assertTrue("PRF output must be non-empty base64url", prfOut.length >= 42)
        assertEquals(
            "client-vault-secret-v1",
            prfReply.getJSONObject("result").getString("credentialId")
        )

        // 3. Clear vault wipes ciphertext file
        host.postMessage(
            JSONObject()
                .put("id", "cv-clear-1")
                .put("method", "auth.cloudVault")
                .put("params", JSONObject().put("vaultAction", "clear"))
                .toString()
        )
        val clearReply = replies.first { it.getString("id") == "cv-clear-1" }
        assertTrue(clearReply.getBoolean("ok"))
        assertTrue(clearReply.getJSONObject("result").isNull("cloudVault"))
        assertFalse(cloudEncFile.exists())
    }

    @Test
    fun cloudSyncWebViewDedupeLidClosedDecryptAndContinueInCloud() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val appCtx = ApplicationProvider.getApplicationContext<Context>()
        val vault = KeystoreHostVault.getInstance(appCtx)
        vault.clearAll()

        val laptopOnline = AtomicBoolean(true)
        val laptopServer = MockWebServer()
        laptopServer.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                if (!laptopOnline.get()) {
                    return MockResponse().setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.DISCONNECT_AT_START)
                }
                val p = request.path ?: "/"
                return when {
                    p.startsWith("/auth/connect/") -> jsonResponse(
                        200,
                        JSONObject()
                            .put("hostName", "Studio Mac")
                            .put("confirmationCode", "654321")
                            .put(
                                "candidateUrls",
                                JSONArray().put(
                                    JSONObject()
                                        .put("kind", "lan")
                                        .put("url", laptopServer.url("/").toString().trimEnd('/'))
                                )
                            )
                    )
                    p == "/api/pair/redeem" -> jsonResponse(
                        200,
                        JSONObject()
                            .put("serverId", "srv_android_15046")
                            .put("hostName", "Studio Mac")
                            .put("platform", "darwin")
                            .put("version", "0.6.0")
                            .put("deviceId", "dev_pixel_api35")
                            .put("sessionToken", "pss1.tok_android_15046")
                            .put("expiresAt", "2028-01-27T00:00:00Z")
                            .put(
                                "candidateUrls",
                                JSONArray().put(
                                    JSONObject()
                                        .put("kind", "lan")
                                        .put("url", laptopServer.url("/").toString().trimEnd('/'))
                                )
                            )
                    )
                    p.startsWith("/api/health") -> jsonResponse(
                        200,
                        JSONObject().put("ok", true).put("id", "srv_android_15046")
                    )
                    p == "/api/session" -> jsonResponse(
                        200,
                        JSONObject().put(
                            "sessions",
                            JSONArray().put(
                                JSONObject()
                                    .put("id", "ses_android_15046")
                                    .put("title", "Android Hybrid Sync")
                                    .put("status", "idle")
                                    .put("model", "openagents/pq4a")
                                    .put("cwd", "~/repo")
                                    .put("updatedAt", "2026-12-23T12:00:01.000Z")
                                    .put("turns", 1)
                                    .put("latestSeq", 2)
                                    .put("pendingApprovals", JSONArray())
                            )
                        )
                    )
                    p.startsWith("/api/catalog/session") -> jsonResponse(
                        200,
                        JSONObject().put("sessions", JSONArray())
                    )
                    p.startsWith("/api/event") -> sseResponse(
                        sseLine(1, "server.connected", JSONObject().put("serverId", "srv_android_15046"))
                    )
                    else -> jsonResponse(404, JSONObject().put("error", "not found"))
                }
            }
        }
        laptopServer.start()

        val oa3eSumWire = "T0EzRQMCAAEAAAAAAAAAAXwDPx8bDgaBpkVZ2uh2odcDLvuQC8gNQTWHIg38-yjDA-yRwPZdW083MC4HJMFmB1RmXhJUirO5L3kG_aRVkM_gSXUCbZrXnTPgZIg6Az0h0xo53rZQ2KxraKsSWPh6wBgpuQE7xg_9vsIydJjtutyN3P8eG2Hlnja6AiQc5N77WNl9T9aNqhbJBjCHDFyONGk0zRa9MAqW6r2X7ed5DqqcNkWVqRgEME7UrWoXXGgtDWC2gJrmNaHm6JzaxP1fLUS5-CZXLx6V78pPKw"
        val oa3eTrWire = "T0EzRQMCAAEAAAAAAAAAAmrs8UEVAhrO33t7oCkmWetZbCjEPTCtT3nexwkbc8RfC9v5Zgk19Ag1OKZm8QUjD2qgr-JOpZW9y28zSGigCFlwf5Nh386UCLJERotPC5VHziWiqXHZh583WDg_E29EE1Lz-RX2fvq-v8LC6639-bMWlR6FuLBh-HjVN45ocztA4M8WkBwrCgtkRTfGFUE8SPsAvUtyNnYZ3Dr0lhGdgz6RPYk6iUo3Qxolnguv0aTOD_okBfaszf1uvmmjca34EzUF2qaQeEyV0Hp1_EKOKrZ3S56aWAUZ-4YDte-MYRYas4CRZMInwjt8gknFPErz1sWI6wqvs6fJfaNjG229SbsA8HeJVGFc4xOUSIRnzvPBS-WyQyswQ46-xgF6dJnbpy1GnEc9kE0Q2-p7hh7Y5Yz7nQFFN0k5UpBYlyXC92NCRU8Lv8gkGhlWSdZdQFDws6nGT79_EQSb4xJvDCucMN8g2FrNQ-iSkF0edSRqURtbea9RrmMIxbIfeTq0jLimI8dqrsgGu2NWrD9buA8_vUfIGENPvDz-dhmsR0_PP6PJT05Sfc107iCNtNRvTI1XBsCPtrSSbrQit3ZWvqKZkmc2lRuIZ6YRBnr6TzBVinjvkuPTZuLc0wD8UX1lh8rDwPjS9l1pFgQRZa6-zIdvzsUOeFN8a7n4hQcvDsbfwIv8g_4YmgvvgJ2aISuc0nCubhdcJf5hsAyG"
        val chatRequestsCount = AtomicReference(0)

        val cloudServer = MockWebServer()
        cloudServer.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path ?: "/"
                return when {
                    p.startsWith("/api/auth/me") -> jsonResponse(
                        200,
                        JSONObject()
                            .put("authenticated", true)
                            .put(
                                "principal",
                                JSONObject()
                                    .put("accountId", "wos_android_e2e")
                                    .put("email", "android@openagents.com")
                                    .put("label", "Android Dev")
                            )
                            .put("credits", JSONObject().put("balanceUsdMicros", 25_000_000))
                    )
                    p.startsWith("/api/v1/cloud-mirror/sessions/srv_android_15046/ses_android_15046") -> jsonResponse(
                        200,
                        JSONObject()
                            .put("ok", true)
                            .put(
                                "session",
                                JSONObject()
                                    .put("originHostId", "srv_android_15046")
                                    .put("originSessionId", "ses_android_15046")
                                    .put("hostName", "Studio Mac")
                                    .put("platform", "darwin")
                                    .put("harness", "psionic-code")
                                    .put("keyEpoch", 1)
                                    .put("latestSeq", 2)
                                    .put("updatedAtMs", 1798027200000L)
                                    .put("oa3eSummaryWire", oa3eSumWire)
                                    .put("oa3eTranscriptWire", oa3eTrWire)
                            )
                    )
                    p.startsWith("/api/v1/cloud-mirror/sessions") -> jsonResponse(
                        200,
                        JSONObject()
                            .put("ok", true)
                            .put(
                                "sessions",
                                JSONArray().put(
                                    JSONObject()
                                        .put("originHostId", "srv_android_15046")
                                        .put("originSessionId", "ses_android_15046")
                                        .put("hostName", "Studio Mac")
                                        .put("platform", "darwin")
                                        .put("harness", "psionic-code")
                                        .put("keyEpoch", 1)
                                        .put("latestSeq", 2)
                                        .put("updatedAtMs", 1798027200000L)
                                        .put("oa3eSummaryWire", oa3eSumWire)
                                )
                            )
                    )
                    p.startsWith("/api/v1/conversations") -> jsonResponse(
                        200,
                        JSONObject().put("conversations", JSONArray())
                    )
                    p.startsWith("/api/v1/cloud-mirror/continue") -> jsonResponse(
                        201,
                        JSONObject()
                            .put("ok", true)
                            .put("conversationId", "conv_android_sandbox_1")
                            .put("originHostId", "srv_android_15046")
                            .put("originSessionId", "ses_android_15046")
                            .put("sandboxImage", "oa-sandbox:trixie-coax")
                            .put("hydratedTurns", 1)
                            .put("status", "idle")
                    )
                    p.startsWith("/api/v1/chat/completions") -> {
                        chatRequestsCount.set(chatRequestsCount.get() + 1)
                        jsonResponse(
                            200,
                            JSONObject().put(
                                "choices",
                                JSONArray().put(
                                    JSONObject().put(
                                        "message",
                                        JSONObject()
                                            .put("role", "assistant")
                                            .put("content", "ANDROID_CLOUD_SANDBOX_LIVE_OK")
                                    )
                                )
                            )
                        )
                    }
                    p.startsWith("/api/v1/sync") -> jsonResponse(200, JSONObject().put("ok", true))
                    else -> jsonResponse(404, JSONObject().put("error", "not found"))
                }
            }
        }
        cloudServer.start()

        val cloudOrigin = cloudServer.url("/").toString().trimEnd('/')
        vault.saveCloudVaultJson(
            JSONObject()
                .put("accountId", "wos_android_e2e")
                .put("email", "android@openagents.com")
                .put("label", "Android Dev")
                .put("origin", cloudOrigin)
                .put("accessToken", "oa_at_android_e2e_1")
                .put("mirrorKeyBase64Url", "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA")
                .put("keyEpoch", 1)
                .put("balanceUsdMicros", 25_000_000)
                .toString()
        )

        val laptopBase = laptopServer.url("/").toString().trimEnd('/')
        val pairUri = "psioniccode://pair?c=hyb15046&u=" + URLEncoder.encode(laptopBase, "UTF-8")
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(pairUri)).apply {
            setClass(appCtx, MainActivity::class.java)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
            putExtra(MainActivity.EXTRA_CLEAR_OTA_ON_BOOT, "1")
        }

        val act = instrumentation.startActivitySync(intent) as MainActivity
        try {
            // 1. Pair Studio Mac while online -> verify 1 deduplicated Inbox row (0 duplicates!)
            waitForJsTruthy(act, "Confirm host card", """document.body.innerText.includes("Confirm host")""")
            tapDomElement(
                act,
                """Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === "Pair host")""",
                "Pair host"
            )
            waitForJsTruthy(
                act,
                "Single deduplicated Android Hybrid Sync row while online",
                """Array.from(document.querySelectorAll("button")).filter(b => b.textContent?.includes("Android Hybrid Sync")).length === 1"""
            )

            // 2. Hosts tab -> verify $25.00 USD credits & "Log out" (zero "Sign in")
            tapDomElement(
                act,
                """Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === "Hosts")""",
                "Hosts tab"
            )
            waitForJsTruthy(
                act,
                "Cloud account card with USD credits & Log out",
                """document.body.innerText.includes("$25.00") && document.body.innerText.includes("Log out") && !document.body.innerText.includes("Sign in")"""
            )

            // 3. Stop laptopServer (lid closed) -> Refresh Inbox -> verify Sleeping row -> open decrypted OA3E v3 thread
            laptopOnline.set(false)
            tapDomElement(
                act,
                """Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === "Inbox")""",
                "Inbox tab"
            )
            waitForJsTruthy(
                act,
                "Refresh button visible on Inbox tab",
                """Array.from(document.querySelectorAll("button")).some(b => b.textContent?.trim() === "Refresh")"""
            )
            tapDomElement(
                act,
                """Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === "Refresh")""",
                "Refresh"
            )
            waitForJsTruthy(
                act,
                "Sleeping mirrored row in Inbox",
                """Array.from(document.querySelectorAll("button")).filter(b => b.textContent?.includes("Android Hybrid Sync") && b.textContent?.includes("Sleeping")).length === 1"""
            )
            tapDomElement(
                act,
                """Array.from(document.querySelectorAll("button")).find(b => b.textContent?.includes("Android Hybrid Sync") && b.textContent?.includes("Sleeping"))""",
                "Open sleeping mirrored session"
            )
            waitForJsTruthy(
                act,
                "Decrypted OA3E v3 assistant turn + Continue in Cloud button",
                """document.body.innerText.includes("Android OA3E v3 decrypted cleanly.") && Boolean(document.querySelector('[data-testid="pm-continue-in-cloud-button"]'))"""
            )

            // 4. Tap Continue in Cloud -> type prompt -> Send -> verify Cloud Sandbox reply!
            tapDomElement(
                act,
                """document.querySelector('[data-testid="pm-continue-in-cloud-button"]')""",
                "Continue in Cloud"
            )
            waitForJsTruthy(
                act,
                "Cloud sandbox active subtitle",
                """document.body.innerText.includes("Cloud sandbox")"""
            )
            evalJsSync(
                act,
                """
                (() => {
                  const ta = document.getElementById("pm-composer-input");
                  if (ta) { ta.value = "Ping Android Cloud Sandbox"; ta.dispatchEvent(new Event("input", { bubbles: true })); }
                  return Boolean(ta);
                })()
                """.trimIndent()
            )
            tapDomElement(
                act,
                """document.querySelector('[data-testid="composer-send-btn"]') || Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === "Send")""",
                "Send"
            )
            waitForJsTruthy(
                act,
                "Cloud sandbox live reply rendered",
                """document.body.innerText.includes("ANDROID_CLOUD_SANDBOX_LIVE_OK")"""
            )
            assertEquals(1, chatRequestsCount.get())
        } finally {
            runCatching { act.finish() }
            runCatching { laptopServer.shutdown() }
            runCatching { cloudServer.shutdown() }
            runCatching { vault.clearAll() }
        }
    }

    @Test
    fun mdnsLanDiscoveryCodePairingAndDhcpPortChangeRecoveryEndToEnd() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val vault = KeystoreHostVault.getInstance(context)
        vault.clearAll()

        val mdnsToken = "pss1.android_mdns_dhcp_400d_token"
        val hostA = MockWebServer()
        val rogueHost = MockWebServer()
        val hostB = MockWebServer()

        hostA.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val pathOnly = (request.path ?: "/").substringBefore('?')
                val auth = request.getHeader("Authorization").orEmpty()
                if (request.method == "GET" && pathOnly == "/auth/connect/ZX9012") {
                    val base = "http://127.0.0.1:${hostA.port}"
                    val cands = JSONArray().put(JSONObject().put("kind", "lan").put("url", base))
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("ok", true)
                            .put("hostId", "srv_mdns_android_1")
                            .put("hostName", "Studio\u202EMac")
                            .put("confirmationCode", "ZX9012")
                            .put("candidateUrls", cands)
                    )
                }
                if (request.method == "POST" && pathOnly == "/api/pair/redeem") {
                    val body = JSONObject(request.body.readUtf8().ifEmpty { "{}" })
                    if (body.optString("code") != "ZX9012") {
                        return jsonResponse(404, JSONObject().put("message", "Unknown pairing code"))
                    }
                    val base = "http://127.0.0.1:${hostA.port}"
                    val cands = JSONArray().put(JSONObject().put("kind", "lan").put("url", base))
                    return jsonResponse(
                        200,
                        JSONObject()
                            .put("ok", true)
                            .put("serverId", "srv_mdns_android_1")
                            .put("hostName", "Studio\u202EMac")
                            .put("platform", "darwin")
                            .put("version", "0.6.0")
                            .put("deviceId", "dev_pixel_mdns")
                            .put("sessionToken", mdnsToken)
                            .put("expiresAt", "2028-01-27T00:00:00Z")
                            .put("candidateUrls", cands)
                    )
                }
                if (auth != "Bearer $mdnsToken") {
                    return jsonResponse(401, JSONObject().put("error", "unauthorized"))
                }
                if (pathOnly == "/api/health") {
                    return jsonResponse(200, JSONObject().put("ok", true).put("id", "srv_mdns_android_1"))
                }
                if (pathOnly == "/api/session") {
                    val arr = JSONArray().put(
                        JSONObject()
                            .put("id", "ses_lan_1")
                            .put("title", "LAN initial session")
                            .put("status", "idle")
                            .put("model", "google/gemini-4-carbon")
                            .put("cwd", "/Users/chris/openagents")
                            .put("updatedAt", "2026-12-23T01:00:00Z")
                            .put("turns", 1)
                            .put("latestSeq", 1)
                            .put("pendingApprovals", JSONArray())
                    )
                    return jsonResponse(200, JSONObject().put("sessions", arr))
                }
                if (pathOnly == "/api/catalog/session") {
                    return jsonResponse(200, JSONObject().put("sessions", JSONArray()))
                }
                return jsonResponse(404, JSONObject().put("error", "not_found"))
            }
        }

        rogueHost.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                jsonResponse(401, JSONObject().put("error", "spoofed_host_401"))
        }

        hostB.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val pathOnly = (request.path ?: "/").substringBefore('?')
                val auth = request.getHeader("Authorization").orEmpty()
                if (auth != "Bearer $mdnsToken") {
                    return jsonResponse(401, JSONObject().put("error", "unauthorized"))
                }
                if (pathOnly == "/api/health") {
                    return jsonResponse(200, JSONObject().put("ok", true).put("id", "srv_mdns_android_1"))
                }
                if (pathOnly == "/api/session") {
                    val arr = JSONArray().put(
                        JSONObject()
                            .put("id", "ses_dhcp_2")
                            .put("title", "DHCP recovered session")
                            .put("status", "idle")
                            .put("model", "google/gemini-4-carbon")
                            .put("cwd", "/Users/chris/openagents")
                            .put("updatedAt", "2026-12-23T01:05:00Z")
                            .put("turns", 2)
                            .put("latestSeq", 2)
                            .put("pendingApprovals", JSONArray())
                    )
                    return jsonResponse(200, JSONObject().put("sessions", arr))
                }
                if (pathOnly == "/api/catalog/session") {
                    return jsonResponse(200, JSONObject().put("sessions", JSONArray()))
                }
                return jsonResponse(404, JSONObject().put("error", "not_found"))
            }
        }

        hostA.start()
        rogueHost.start()
        hostB.start()

        val advertisedPort = AtomicInteger(hostA.port)
        val advertisedTtl = AtomicInteger(120)
        val udpSock = java.net.DatagramSocket(0, java.net.InetAddress.getByName("127.0.0.1"))
        val udpResponderRunning = AtomicBoolean(true)
        val udpThread = Thread {
            val buf = ByteArray(1024)
            while (udpResponderRunning.get() && !udpSock.isClosed) {
                try {
                    val pkt = java.net.DatagramPacket(buf, buf.size)
                    udpSock.receive(pkt)
                    val respBytes = buildSynthMdnsResponsePacket(
                        sid = "srv_mdns_android_1",
                        hostName = "Studio\u202EMac",
                        port = advertisedPort.get(),
                        ttl = advertisedTtl.get()
                    )
                    udpSock.send(java.net.DatagramPacket(respBytes, respBytes.size, pkt.address, pkt.port))
                } catch (_: Exception) {
                    break
                }
            }
        }.apply { isDaemon = true; start() }

        lateinit var act: MainActivity
        try {
            val intent = Intent(context, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                putExtra(MainActivity.EXTRA_CLEAR_KEYCHAIN_ON_BOOT, "1")
                putExtra(MainActivity.EXTRA_CLEAR_OTA_ON_BOOT, "1")
            }
            act = InstrumentationRegistry.getInstrumentation().startActivitySync(intent) as MainActivity
            act.serverLink.debugLoopbackMdnsPorts = listOf(udpSock.localPort)

            waitForJsTruthy(act, "unpaired scan network button", """
                Boolean(document.querySelector('[data-testid="discover-lan-btn"]'))
            """.trimIndent())

            // 1. Tap "Scan network" -> real UDP RFC 6762 query discovers Bidi-cleaned StudioMac!
            tapDomElement(act, """document.querySelector('[data-testid="discover-lan-btn"]')""", "Scan network")
            waitForJsTruthy(act, "discovered StudioMac row", """
                (document.body?.innerText ?? '').includes('StudioMac') &&
                !(document.body?.innerText ?? '').includes('\u202E') &&
                Boolean(document.querySelector('[data-testid="lan-pair-code-input"]'))
            """.trimIndent())

            // 2. Enter 6-char Verify code ZX9012 -> tap "Pair" -> tap "Pair host"
            evalJsSync(act, """
                (() => {
                  const el = document.querySelector('[data-testid="lan-pair-code-input"]');
                  if (el) { el.value = 'zx9-012'; el.dispatchEvent(new Event('input', { bubbles: true })); }
                  return true;
                })()
            """.trimIndent())
            tapDomElement(act, """document.querySelector('[data-testid="lan-pair-submit-btn"]')""", "Pair")
            waitForJsTruthy(act, "confirm host card", """
                (document.body?.innerText ?? '').includes('Confirm host') &&
                (document.body?.innerText ?? '').includes('ZX9012')
            """.trimIndent())

            tapDomElement(
                act,
                """Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Pair host')""",
                "Pair host"
            )
            waitForJsTruthy(act, "LAN initial session in Inbox", """
                (document.body?.innerText ?? '').includes('LAN initial session')
            """.trimIndent())

            // 3. Verify TTL=0 goodbye packet drops the host cleanly from UDP query
            advertisedTtl.set(0)
            val goodbyeScan = ServerLinkManager.queryMdnsUdpServices(
                timeoutMs = 250,
                targetPort = udpSock.localPort,
                explicitTargetHosts = listOf("127.0.0.1")
            )
            assertTrue("TTL=0 goodbye must suppress discovered host", goodbyeScan.isEmpty())

            // 4. Shut down hostA (simulate laptop sleep) & advertise ROGUE port spoofing same sid!
            hostA.shutdown()
            advertisedTtl.set(120)
            advertisedPort.set(rogueHost.port)

            val spoofState = kotlinx.coroutines.runBlocking {
                act.serverLink.raceSingleHost(vault.getHost("srv_mdns_android_1")!!)
            }
            assertEquals("Rogue mDNS spoof must be rejected (offline, not auth_expired)", "offline", spoofState.reachability)
            assertFalse(
                "Rogue URL must never be written into candidateUrls",
                vault.getHost("srv_mdns_android_1")!!.candidateUrls.any { it.url.endsWith(":${rogueHost.port}") }
            )

            // 5. Advertise real hostB on new DHCP port -> tap Refresh -> recovers & loads DHCP recovered session!
            advertisedPort.set(hostB.port)
            tapDomElement(
                act,
                """Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Refresh')""",
                "Refresh"
            )
            waitForJsTruthy(act, "DHCP recovered session", """
                (document.body?.innerText ?? '').includes('DHCP recovered session')
            """.trimIndent())
            assertTrue(
                "Recovered port must be persisted in KeystoreHostVault candidateUrls",
                vault.getHost("srv_mdns_android_1")!!.candidateUrls.any { it.url.endsWith(":${hostB.port}") }
            )
        } finally {
            udpResponderRunning.set(false)
            runCatching { udpSock.close() }
            runCatching { udpThread.join(500) }
            runCatching { act.finish() }
            runCatching { hostA.shutdown() }
            runCatching { rogueHost.shutdown() }
            runCatching { hostB.shutdown() }
            runCatching { vault.clearAll() }
        }
    }

    private fun buildSynthMdnsResponsePacket(
        sid: String,
        hostName: String,
        port: Int,
        ttl: Int
    ): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        out.write(byteArrayOf(0x00, 0x00, 0x84.toByte(), 0x00, 0x00, 0x00, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01))
        fun writeName(s: java.io.ByteArrayOutputStream, fqdn: String) {
            for (label in fqdn.split('.')) {
                val b = label.toByteArray(Charsets.UTF_8)
                s.write(b.size)
                s.write(b)
            }
            s.write(0)
        }
        fun writeHdr(rtype: Int, rclass: Int, rdlen: Int) {
            out.write((rtype shr 8) and 0xFF); out.write(rtype and 0xFF)
            out.write((rclass shr 8) and 0xFF); out.write(rclass and 0xFF)
            out.write((ttl shr 24) and 0xFF); out.write((ttl shr 16) and 0xFF)
            out.write((ttl shr 8) and 0xFF); out.write(ttl and 0xFF)
            out.write((rdlen shr 8) and 0xFF); out.write(rdlen and 0xFF)
        }
        val inst = "srv_1._psionic._tcp.local"
        // PTR
        writeName(out, "_psionic._tcp.local")
        val ptrData = java.io.ByteArrayOutputStream().also { writeName(it, inst) }.toByteArray()
        writeHdr(12, 1, ptrData.size); out.write(ptrData)
        // SRV
        writeName(out, inst)
        val srvData = java.io.ByteArrayOutputStream().apply {
            write(byteArrayOf(0, 0, 0, 0, ((port shr 8) and 0xFF).toByte(), (port and 0xFF).toByte()))
            writeName(this, "mac.local")
        }.toByteArray()
        writeHdr(33, 0x8001, srvData.size); out.write(srvData)
        // TXT (zero secrets!)
        writeName(out, inst)
        val txtData = java.io.ByteArrayOutputStream().apply {
            for (kv in listOf("sid=$sid", "v=0.6.0", "name=$hostName")) {
                val b = kv.toByteArray(Charsets.UTF_8)
                write(b.size); write(b)
            }
        }.toByteArray()
        writeHdr(16, 0x8001, txtData.size); out.write(txtData)
        // Additional A: 127.0.0.1
        writeName(out, "mac.local")
        writeHdr(1, 0x8001, 4)
        out.write(byteArrayOf(127, 0, 0, 1))
        return out.toByteArray()
    }

    @Test
    fun localhostDevPreviewSheetHmrReloadAndZeroBearerLeakEndToEnd() {
        val args = InstrumentationRegistry.getArguments()
        val pairUri = args.getString("psionicE2ePreviewPairUri")?.trim().orEmpty()
        val devPort = args.getString("psionicE2ePreviewPort")?.trim().orEmpty()
        org.junit.Assume.assumeTrue(
            "psionicE2ePreviewPairUri not set; skipping live preview tunnel E2E",
            pairUri.isNotEmpty() && devPort.isNotEmpty()
        )

        val context = ApplicationProvider.getApplicationContext<Context>()
        val vault = KeystoreHostVault.getInstance(context)
        vault.clearAll()

        lateinit var act: MainActivity
        try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(pairUri)).apply {
                setClass(context, MainActivity::class.java)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                putExtra(MainActivity.EXTRA_CLEAR_KEYCHAIN_ON_BOOT, "1")
                putExtra(MainActivity.EXTRA_CLEAR_OTA_ON_BOOT, "1")
            }
            act = InstrumentationRegistry.getInstrumentation().startActivitySync(intent) as MainActivity

            // 1. Confirm host -> open live session "Dev server preview"
            waitForJsTruthy(act, "confirm host card", """
                (document.body?.innerText ?? '').includes('Confirm host')
            """.trimIndent())
            tapDomElement(
                act,
                """Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Pair host')""",
                "Pair host"
            )

            waitForJsTruthy(act, "Dev server preview row", """
                (document.body?.innerText ?? '').includes('Dev server preview')
            """.trimIndent())
            tapDomElement(
                act,
                """Array.from(document.querySelectorAll('[data-testid^="open-live-"]')).find(el => el.textContent?.includes('Dev server preview'))""",
                "Dev server preview"
            )

            // 2. Tap "Preview :<devPort>" chip in assistant message
            waitForJsTruthy(act, "Preview chip", """
                Boolean(document.querySelector('[data-testid="open-preview-$devPort"]'))
            """.trimIndent())
            tapDomElement(
                act,
                """document.querySelector('[data-testid="open-preview-$devPort"]')""",
                "Preview :$devPort"
            )

            // 3. Wait for isolated PreviewSheet to open and verify HTML + WebSocket HMR + 0 bridge leak!
            val sheetDeadline = System.currentTimeMillis() + 15_000L
            var sheet: PreviewSheet? = null
            while (System.currentTimeMillis() < sheetDeadline) {
                val found = act.supportFragmentManager.findFragmentByTag("psionic_preview_sheet") as? PreviewSheet
                if (found?.previewWebView != null) {
                    sheet = found
                    break
                }
                Thread.sleep(100)
            }
            assertNotNull("Expected PreviewSheet modal to open", sheet)

            fun evalInPreview(js: String): String {
                val latch = CountDownLatch(1)
                val ref = AtomicReference("null")
                act.runOnUiThread {
                    val pwv = sheet?.previewWebView
                    if (pwv == null) {
                        latch.countDown()
                        return@runOnUiThread
                    }
                    pwv.evaluateJavascript(js) { v ->
                        ref.set(v ?: "null")
                        latch.countDown()
                    }
                }
                assertTrue("Preview evaluateJavascript timed out", latch.await(8, TimeUnit.SECONDS))
                return ref.get()
            }

            fun waitForPreviewText(substr: String) {
                val dl = System.currentTimeMillis() + 12_000L
                var last = ""
                while (System.currentTimeMillis() < dl) {
                    last = evalInPreview("Boolean((document.body?.innerText ?? '').includes('$substr'))")
                    if (last == "true") return
                    Thread.sleep(150)
                }
                val body = evalInPreview("document.body?.innerText ?? ''")
                throw AssertionError("Preview sheet never rendered '$substr' (body=$body)")
            }

            waitForPreviewText("Psionic Dev Server Live")
            waitForPreviewText("ISOLATION_VERIFIED_CLEAN")
            waitForPreviewText("WS_HMR_CONNECTED")

            // 4. Tap native Reload button on PreviewSheet -> verifies HttpOnly cookie persists & increments WS HMR version!
            val reloadLatch = CountDownLatch(1)
            act.runOnUiThread {
                val reloadView = sheet?.view?.findViewWithContentDescription("Reload")
                assertNotNull("Expected native Reload control in PreviewSheet", reloadView)
                reloadView?.performClick()
                reloadLatch.countDown()
            }
            assertTrue(reloadLatch.await(5, TimeUnit.SECONDS))
            waitForPreviewText("WS_HMR_CONNECTED_V")

            // 5. Tap native Close button -> verifies PreviewSheet tears down WebView cleanly
            val closeLatch = CountDownLatch(1)
            act.runOnUiThread {
                val closeView = sheet?.view?.findViewWithContentDescription("Close")
                assertNotNull("Expected native Close control in PreviewSheet", closeView)
                closeView?.performClick()
                closeLatch.countDown()
            }
            assertTrue(closeLatch.await(5, TimeUnit.SECONDS))

            val dismissDeadline = System.currentTimeMillis() + 8_000L
            while (System.currentTimeMillis() < dismissDeadline) {
                if (act.supportFragmentManager.findFragmentByTag("psionic_preview_sheet") == null) break
                Thread.sleep(100)
            }
            assertEquals(null, act.supportFragmentManager.findFragmentByTag("psionic_preview_sheet"))
        } finally {
            runCatching { act.finish() }
            runCatching { vault.clearAll() }
        }
    }

    private fun View.findViewWithContentDescription(desc: String): View? {
        if (contentDescription?.toString() == desc) return this
        if (this is ViewGroup) {
            for (i in 0 until childCount) {
                val found = getChildAt(i).findViewWithContentDescription(desc)
                if (found != null) return found
            }
        }
        return null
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

    @Test
    fun voiceVadEchoBargeInGatewayConfinementAndTurnProgressOnApi35() {
        val appContext = ApplicationProvider.getApplicationContext<Context>()

        // 1. Verify all 5 #15047 RPCs are admitted by #authority Coax JNI on API 35
        for (rpc in listOf(
            "voice.startDuplex",
            "voice.stopDuplex",
            "liveActivity.update",
            "device.openExternalUrl",
            "device.shareFile"
        )) {
            assertTrue("Expected $rpc admitted on API 35", PmcNativeBridge.admitRpc(rpc))
        }

        // 2. Enforce OpenAgents /api/v1 & paired-host voice endpoint confinement on device
        assertEquals(
            "https://openagents.com/api/v1",
            AudioDuplexHost.admitVoiceEndpoint("https://openagents.com/api/v1/", emptyList())
        )
        assertTrue(
            runCatching {
                AudioDuplexHost.admitVoiceEndpoint(
                    "https://generativelanguage.googleapis.com/v1beta/models",
                    emptyList()
                )
            }.isFailure
        )

        // 3. Exercise real AudioDuplexHost RECORD_AUDIO runtime gate + Coax JNI <250ms echo-reference barge-in on API 35
        val uiAuto = InstrumentationRegistry.getInstrumentation().uiAutomation
        runCatching {
            uiAuto.revokeRuntimePermission(
                appContext.packageName,
                android.Manifest.permission.RECORD_AUDIO
            )
        }
        val voiceEvents = java.util.concurrent.CopyOnWriteArrayList<JSONObject>()
        val duplex = AudioDuplexHost(appContext).also { host ->
            host.onVoiceEvent = { ev -> voiceEvents.add(ev) }
        }
        if (androidx.core.content.ContextCompat.checkSelfPermission(
                appContext,
                android.Manifest.permission.RECORD_AUDIO
            ) != android.content.pm.PackageManager.PERMISSION_GRANTED
        ) {
            assertTrue(
                "Expected SecurityException when RECORD_AUDIO is denied",
                runCatching {
                    duplex.startDuplex(
                        gatewayUrl = "https://openagents.com/api/v1",
                        pairedCandidateUrls = emptyList()
                    )
                }.exceptionOrNull() is SecurityException
            )
            assertTrue("Must never emit fake listening state when denied", voiceEvents.isEmpty())
        }

        uiAuto.grantRuntimePermission(
            appContext.packageName,
            android.Manifest.permission.RECORD_AUDIO
        )
        val started = duplex.startDuplex(
            gatewayUrl = "https://openagents.com/api/v1",
            pairedCandidateUrls = emptyList()
        )
        assertTrue(started.getBoolean("ok"))
        assertTrue(started.getBoolean("active"))

        // Verify Challenger 04 42-byte zstd ASan OOB reproducer + uppercase/slash .WASM guards over real Bionic JNI
        val repro42 = OtaSupervisor.decodeHex(
            "28b52ffd20040d01004240071bc0e501ae07bf72d47fa7d42feff2724635310cf94ba3baabad05dc0100"
        )!!
        org.junit.Assert.assertNull(PmcNativeBridge.zstdDecompress(repro42, 1024 * 1024))
        assertFalse(PmcNativeBridge.admitSchemePath("appassets.psionic.openagents.com", "assets/kern.WASM"))
        assertFalse(PmcNativeBridge.admitSchemePath("appassets.psionic.openagents.com", "assets/kern.wasm/"))
        assertFalse(PmcNativeBridge.admitSchemePath("appassets.psionic.openagents.com", "assets/kern.wasm/."))

        duplex.recordSpeakerPlaybackRmsQ15(4000, nowUptimeMs = 2_000L)
        val echoFrame = byteArrayOf(0xA8.toByte(), 0x16, 0xA8.toByte(), 0x16) // 5800 Q15
        assertFalse(duplex.processPcm16LeFrame(echoFrame, 2, 2_040L).bargedIn)
        assertFalse(duplex.processPcm16LeFrame(echoFrame, 2, 2_060L).bargedIn)

        val speechFrame = byteArrayOf(0x20, 0x1C, 0x20, 0x1C) // 7200 Q15
        assertFalse(duplex.processPcm16LeFrame(speechFrame, 2, 2_080L).bargedIn)
        val barge = duplex.processPcm16LeFrame(speechFrame, 2, 2_100L)
        assertTrue(barge.bargedIn)
        assertTrue("Expected <250ms barge-in latency, got ${barge.latencyMs}", barge.latencyMs < 250L)
        assertTrue(voiceEvents.any { it.optString("kind") == "barge_in" })
        duplex.stopDuplex()

        // 4. Exercise TurnProgressNotifier ongoing notification + 1.5s throttle on API 35
        val notifier = TurnProgressNotifier(appContext)
        val first = notifier.update(
            sessionID = "ses_api35_live",
            hostId = "srv_studio_android_e2e",
            title = "Voice & MCP E2E",
            phase = "running",
            stepLabel = "Running Coax checks",
            stepNumber = 1,
            totalSteps = 2,
            deepLinkUrl = null,
            nowUptimeMs = 5_000L
        )
        assertFalse(first.getBoolean("throttled"))
        val second = notifier.update(
            sessionID = "ses_api35_live",
            hostId = "srv_studio_android_e2e",
            title = "Voice & MCP E2E",
            phase = "running",
            stepLabel = "Rapid update",
            stepNumber = 2,
            totalSteps = 2,
            deepLinkUrl = null,
            nowUptimeMs = 5_300L
        )
        assertTrue(second.getBoolean("throttled"))
        notifier.update(
            sessionID = "ses_api35_live",
            hostId = "srv_studio_android_e2e",
            title = "Voice & MCP E2E",
            phase = "dismiss",
            stepLabel = null,
            stepNumber = 2,
            totalSteps = 2,
            deepLinkUrl = null,
            nowUptimeMs = 7_000L
        )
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
