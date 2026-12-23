package com.openagents.psioniccode

import android.app.Dialog
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.fragment.app.DialogFragment
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.ByteArrayOutputStream

class MediaPickerFragment : Fragment() {
    var pickSource: String = "library"
    var maxItems: Int = 4
    var onPicked: ((List<PickedAttachmentRecord>) -> Unit)? = null

    private val libraryLauncher = registerForActivityResult(
        ActivityResultContracts.GetMultipleContents()
    ) { uris ->
        handlePickedUris(uris)
    }

    private val cameraLauncher = registerForActivityResult(
        ActivityResultContracts.TakePicturePreview()
    ) { bitmap: Bitmap? ->
        if (bitmap == null) {
            finishWith(emptyList())
            return@registerForActivityResult
        }
        lifecycleScope.launch {
            val item = withContext(Dispatchers.IO) {
                val bos = ByteArrayOutputStream()
                bitmap.compress(Bitmap.CompressFormat.JPEG, 92, bos)
                AttachmentMediaNormalizer.normalizeImageBytes(bos.toByteArray(), "camera.jpg")
            }
            finishWith(listOfNotNull(item))
        }
    }

    private val documentLauncher = registerForActivityResult(
        ActivityResultContracts.OpenMultipleDocuments()
    ) { uris ->
        handlePickedUris(uris)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val mockOverride = consumeTestMockAttachments()
        if (mockOverride != null) {
            finishWith(mockOverride)
            return
        }
        when (pickSource) {
            "camera" -> cameraLauncher.launch(null)
            "files" -> documentLauncher.launch(
                arrayOf(
                    "image/*",
                    "application/pdf",
                    "text/plain",
                    "text/markdown",
                    "text/csv",
                    "application/json"
                )
            )
            else -> libraryLauncher.launch("image/*")
        }
    }

    private fun handlePickedUris(uris: List<Uri>) {
        val ctx = context?.applicationContext
        if (ctx == null || uris.isEmpty()) {
            finishWith(emptyList())
            return
        }
        val capped = uris.take(maxItems.coerceIn(1, 8))
        lifecycleScope.launch {
            val items = withContext(Dispatchers.IO) {
                capped.mapNotNull { uri -> readAndNormalizeUri(ctx, uri) }
            }
            finishWith(items)
        }
    }

    private fun finishWith(items: List<PickedAttachmentRecord>) {
        val cb = onPicked
        onPicked = null
        cb?.invoke(items)
        if (isAdded) {
            parentFragmentManager.beginTransaction().remove(this).commitAllowingStateLoss()
        }
    }

    companion object {
        @Volatile
        var testMockAttachmentsQueue: List<PickedAttachmentRecord>? = null

        private fun consumeTestMockAttachments(): List<PickedAttachmentRecord>? {
            val next = testMockAttachmentsQueue
            testMockAttachmentsQueue = null
            return next
        }

        fun readAndNormalizeUri(context: Context, uri: Uri): PickedAttachmentRecord? {
            val resolver = context.contentResolver
            val mime = resolver.getType(uri)
            var displayName = "attachment"
            runCatching {
                resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        if (idx >= 0) {
                            displayName = cursor.getString(idx) ?: displayName
                        }
                    }
                }
            }
            val bytes = runCatching {
                resolver.openInputStream(uri)?.use { it.readBytes() }
            }.getOrNull() ?: return null

            return AttachmentMediaNormalizer.normalizeFileBytes(
                rawBytes = bytes,
                fileName = displayName,
                explicitMimeType = mime
            )
        }

        fun launch(
            activity: FragmentActivity,
            source: String,
            maxItems: Int,
            callback: (List<PickedAttachmentRecord>) -> Unit
        ) {
            val frag = MediaPickerFragment().apply {
                this.pickSource = source
                this.maxItems = maxItems
                this.onPicked = callback
            }
            activity.supportFragmentManager
                .beginTransaction()
                .add(frag, "psionic_media_picker_${System.nanoTime()}")
                .commitAllowingStateLoss()
        }
    }
}

/**
 * Zero-JS native Android Share Sheet receiver dialog (`Intent.ACTION_SEND` / `ACTION_SEND_MULTIPLE`).
 * Lets the user pick a paired computer + recent thread (or `New thread`) + optional note,
 * sends online within `3.5 s`, or stages into `pending_shares/` (`Send Later`) on timeout/offline.
 */
class ShareIntentSheetDialog : DialogFragment() {
    data class RemoteSessionRow(val id: String, val title: String)

    var serverLink: ServerLinkManager? = null
    var sharedText: String = ""
    var sharedAttachments: List<PickedAttachmentRecord> = emptyList()
    var onFinished: ((deliveredOnline: Boolean) -> Unit)? = null

    private var hosts: List<StoredPairedHost> = emptyList()
    private var selectedHostIdx = 0
    private var sessions: List<RemoteSessionRow> = emptyList()
    private var selectedSessionIdx = 0 // 0 == New thread
    private var submitting = false

    override fun onCreateDialog(savedInstanceState: Bundle?): Dialog {
        val ctx = requireContext()
        val vault = KeystoreHostVault.getInstance(ctx.applicationContext)
        hosts = vault.loadHosts()

        val root = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            val pad = dp(ctx, 18)
            setPadding(pad, pad, pad, pad)
            background = GradientDrawable().apply {
                setColor(Color.rgb(10, 10, 10))
                cornerRadius = dp(ctx, 14).toFloat()
                setStroke(dp(ctx, 1), Color.rgb(48, 48, 48))
            }
        }

        val header = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val titleView = TextView(ctx).apply {
            text = "Psionic Code"
            textSize = 18f
            setTextColor(Color.WHITE)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        val cancelBtn = Button(ctx).apply {
            text = "Cancel"
            isAllCaps = false
            setTextColor(Color.rgb(190, 190, 190))
            setBackgroundColor(Color.TRANSPARENT)
            setOnClickListener { dismissAllowingStateLoss() }
        }
        header.addView(titleView)
        header.addView(cancelBtn)
        root.addView(header)

        val summaryView = TextView(ctx).apply {
            text = when {
                sharedAttachments.isNotEmpty() -> "${sharedAttachments.size} attachment(s) ready"
                sharedText.isNotEmpty() -> sharedText.take(80)
                else -> "Ready to share"
            }
            textSize = 13f
            setTextColor(Color.rgb(168, 168, 168))
            setPadding(0, dp(ctx, 6), 0, dp(ctx, 12))
        }
        root.addView(summaryView)

        val hostBtn = makeSelectorButton(ctx, hosts.firstOrNull()?.displayName ?: "No paired computer")
        val threadBtn = makeSelectorButton(ctx, "New thread")

        hostBtn.setOnClickListener {
            if (hosts.size > 1) {
                selectedHostIdx = (selectedHostIdx + 1) % hosts.size
                selectedSessionIdx = 0
                hostBtn.text = hosts[selectedHostIdx].displayName
                threadBtn.text = "New thread"
                refreshSessions(threadBtn)
            }
        }
        threadBtn.setOnClickListener {
            val total = 1 + sessions.size
            selectedSessionIdx = (selectedSessionIdx + 1) % total
            threadBtn.text = if (selectedSessionIdx == 0) {
                "New thread"
            } else {
                sessions[selectedSessionIdx - 1].title
            }
        }

        root.addView(hostBtn, marginBottomParams(ctx, 10))
        root.addView(threadBtn, marginBottomParams(ctx, 10))

        val noteInput = EditText(ctx).apply {
            hint = "Add note"
            setHintTextColor(Color.rgb(120, 120, 120))
            setTextColor(Color.WHITE)
            textSize = 15f
            val hPad = dp(ctx, 12)
            val vPad = dp(ctx, 10)
            setPadding(hPad, vPad, hPad, vPad)
            background = GradientDrawable().apply {
                setColor(Color.rgb(22, 22, 22))
                cornerRadius = dp(ctx, 8).toFloat()
                setStroke(dp(ctx, 1), Color.rgb(56, 56, 56))
            }
        }
        root.addView(noteInput, marginBottomParams(ctx, 14))

        val sendBtn = Button(ctx).apply {
            tag = "psionic_share_send_btn"
            text = "Send"
            isAllCaps = false
            isEnabled = hosts.isNotEmpty()
            setTextColor(Color.BLACK)
            background = GradientDrawable().apply {
                setColor(if (hosts.isNotEmpty()) Color.WHITE else Color.rgb(90, 90, 90))
                cornerRadius = dp(ctx, 8).toFloat()
            }
        }
        sendBtn.setOnClickListener {
            if (submitting || hosts.isEmpty()) return@setOnClickListener
            submitting = true
            sendBtn.isEnabled = false
            sendBtn.text = "Sending"

            val host = hosts[selectedHostIdx]
            val note = noteInput.text?.toString()?.trim().orEmpty()
            val combined = listOf(note, sharedText).filter { it.isNotEmpty() }.joinToString("\n\n")
            val finalPrompt = combined.ifEmpty {
                if (sharedAttachments.isEmpty()) "Shared from Android" else "Attached ${sharedAttachments.size} file(s)"
            }
            val nowMs = System.currentTimeMillis()
            val isNew = selectedSessionIdx == 0
            val sesId = if (isNew) {
                PendingShareQueueStore.mintSortableId("ses", nowMs)
            } else {
                sessions[selectedSessionIdx - 1].id
            }
            val msgId = PendingShareQueueStore.mintSortableId("msg", nowMs)
            val record = PendingShareRecord(
                shareId = "shr_$msgId",
                hostId = host.hostId,
                sessionId = sesId,
                clientMessageId = msgId,
                isNewSession = isNew,
                sessionTitle = finalPrompt.take(48),
                prompt = finalPrompt,
                attachments = sharedAttachments,
                createdAtMs = nowMs
            )

            val link = serverLink ?: ServerLinkManager(vault = vault, context = ctx.applicationContext)
            val queueDir = PendingShareQueueStore.defaultQueueDir(ctx.applicationContext)
            lifecycleScope.launch {
                val delivered = PendingShareQueueStore.deliverOrStageWithinDeadline(
                    queueDir = queueDir,
                    serverLink = link,
                    share = record,
                    deadlineMs = 3_500L
                )
                onFinished?.invoke(delivered)
                dismissAllowingStateLoss()
            }
        }
        root.addView(sendBtn)

        refreshSessions(threadBtn)

        return Dialog(ctx).apply {
            setContentView(root)
            window?.setBackgroundDrawableResource(android.R.color.transparent)
            window?.setLayout(
                (ctx.resources.displayMetrics.widthPixels * 0.92).toInt(),
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
    }

    private fun refreshSessions(threadBtn: Button) {
        val link = serverLink ?: return
        if (hosts.isEmpty() || selectedHostIdx >= hosts.size) return
        val hostId = hosts[selectedHostIdx].hostId
        lifecycleScope.launch {
            val loaded: List<RemoteSessionRow> = withContext(Dispatchers.IO) {
                runCatching {
                    val (status, body) = link.performAuthenticatedRequest(
                        hostId = hostId,
                        method = "GET",
                        path = "/api/session",
                        query = null,
                        body = null,
                        timeoutMs = 2_000
                    )
                    if (status != 200) return@runCatching emptyList<RemoteSessionRow>()
                    val arr = JSONObject(body).optJSONArray("sessions")
                        ?: return@runCatching emptyList<RemoteSessionRow>()
                    val rows = ArrayList<RemoteSessionRow>()
                    for (i in 0 until minOf(8, arr.length())) {
                        val o = arr.optJSONObject(i) ?: continue
                        val id = o.optString("id", "")
                        if (id.isNotEmpty()) {
                            rows.add(RemoteSessionRow(id = id, title = o.optString("title", "Thread")))
                        }
                    }
                    rows
                }.getOrDefault(emptyList())
            }
            sessions = loaded
            if (selectedSessionIdx == 0) {
                threadBtn.text = "New thread"
            }
        }
    }

    private fun makeSelectorButton(ctx: Context, label: String): Button =
        Button(ctx).apply {
            text = label
            isAllCaps = false
            gravity = Gravity.START or Gravity.CENTER_VERTICAL
            setTextColor(Color.WHITE)
            val hPad = dp(ctx, 12)
            val vPad = dp(ctx, 10)
            setPadding(hPad, vPad, hPad, vPad)
            background = GradientDrawable().apply {
                setColor(Color.rgb(22, 22, 22))
                cornerRadius = dp(ctx, 8).toFloat()
                setStroke(dp(ctx, 1), Color.rgb(56, 56, 56))
            }
        }

    private fun marginBottomParams(ctx: Context, bottomDp: Int): LinearLayout.LayoutParams =
        LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply {
            bottomMargin = dp(ctx, bottomDp)
        }

    private fun dp(ctx: Context, value: Int): Int =
        (value * ctx.resources.displayMetrics.density).toInt()
}
