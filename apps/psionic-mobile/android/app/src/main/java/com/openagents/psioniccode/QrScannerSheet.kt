package com.openagents.psioniccode

import android.Manifest
import android.content.DialogInterface
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import com.google.android.material.bottomsheet.BottomSheetBehavior
import com.google.android.material.bottomsheet.BottomSheetDialog
import com.google.android.material.bottomsheet.BottomSheetDialogFragment
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.InvertedLuminanceSource
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import java.util.EnumMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Darklit `#000000` CameraX + ZXing QR bottom sheet scanning `psioniccode://pair`,
 * `openagents://pair`, `openagents://remote-control`, and `/auth/connect/` QR codes
 * (including white-on-black terminal QR codes via `InvertedLuminanceSource`).
 */
class QrScannerSheet : BottomSheetDialogFragment() {
    var onResult: ((Result<String>) -> Unit)? = null

    private var previewView: PreviewView? = null
    private var cameraProvider: ProcessCameraProvider? = null
    private var analysisExecutor: ExecutorService? = null
    private val didFinish = AtomicBoolean(false)

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            startCamera()
        } else {
            finishWith(Result.failure(IllegalStateException("Camera access denied in Settings.")))
        }
    }

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?
    ): View {
        val ctx = requireContext()
        val dp = { v: Int ->
            TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP,
                v.toFloat(),
                ctx.resources.displayMetrics
            ).toInt()
        }

        val root = FrameLayout(ctx).apply {
            setBackgroundColor(Color.BLACK)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(520)
            )
            minimumHeight = dp(520)
        }

        val pv = PreviewView(ctx).apply {
            setBackgroundColor(Color.BLACK)
            implementationMode = PreviewView.ImplementationMode.COMPATIBLE
            scaleType = PreviewView.ScaleType.FILL_CENTER
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        }
        previewView = pv
        root.addView(pv)

        val header = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.argb(180, 0, 0, 0))
            setPadding(dp(20), dp(12), dp(20), dp(12))
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                dp(52),
                Gravity.TOP
            )
        }

        val titleView = TextView(ctx).apply {
            text = "Scan QR"
            setTextColor(Color.rgb(245, 245, 247))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }

        val cancelView = TextView(ctx).apply {
            text = "Cancel"
            setTextColor(Color.rgb(184, 184, 184))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setPadding(dp(12), dp(6), 0, dp(6))
            setOnClickListener {
                finishWith(Result.failure(IllegalStateException("Cancelled")))
            }
        }

        header.addView(titleView)
        header.addView(cancelView)
        root.addView(header)
        return root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        (dialog as? BottomSheetDialog)?.behavior?.apply {
            state = BottomSheetBehavior.STATE_EXPANDED
            skipCollapsed = true
        }
        analysisExecutor = Executors.newSingleThreadExecutor()

        val ctx = requireContext()
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED
        ) {
            startCamera()
        } else {
            permissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    private fun startCamera() {
        val ctx = context ?: return
        val future = ProcessCameraProvider.getInstance(ctx)
        future.addListener({
            val provider = runCatching { future.get() }.getOrElse { err ->
                finishWith(Result.failure(IllegalStateException("Camera unavailable: ${err.message}")))
                return@addListener
            }
            cameraProvider = provider
            val pv = previewView ?: return@addListener

            val selector = when {
                runCatching { provider.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA) }.getOrDefault(false) ->
                    CameraSelector.DEFAULT_BACK_CAMERA
                runCatching { provider.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA) }.getOrDefault(false) ->
                    CameraSelector.DEFAULT_FRONT_CAMERA
                else -> {
                    finishWith(
                        Result.failure(
                            IllegalStateException("Camera input unavailable. Paste pairing link instead.")
                        )
                    )
                    return@addListener
                }
            }

            val preview = Preview.Builder().build().also {
                it.surfaceProvider = pv.surfaceProvider
            }

            val qrReader = MultiFormatReader().apply {
                val hints = EnumMap<DecodeHintType, Any>(DecodeHintType::class.java)
                hints[DecodeHintType.POSSIBLE_FORMATS] = listOf(BarcodeFormat.QR_CODE)
                hints[DecodeHintType.TRY_HARDER] = java.lang.Boolean.TRUE
                hints[DecodeHintType.CHARACTER_SET] = "UTF-8"
                setHints(hints)
            }

            val analysis = ImageAnalysis.Builder()
                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                .build()

            val exec = analysisExecutor
            if (exec != null) {
                analysis.setAnalyzer(exec) { imageProxy ->
                    analyzeFrame(imageProxy, qrReader)
                }
            }

            try {
                provider.unbindAll()
                provider.bindToLifecycle(viewLifecycleOwner, selector, preview, analysis)
            } catch (e: Exception) {
                finishWith(Result.failure(IllegalStateException("Unable to bind camera: ${e.message}")))
            }
        }, ContextCompat.getMainExecutor(ctx))
    }

    private fun analyzeFrame(imageProxy: ImageProxy, reader: MultiFormatReader) {
        try {
            if (didFinish.get()) return
            val plane = imageProxy.planes.firstOrNull() ?: return
            val buffer = plane.buffer
            val rowStride = plane.rowStride
            val width = imageProxy.width
            val height = imageProxy.height
            val yBytes = ByteArray(buffer.remaining())
            buffer.get(yBytes)

            val dataWidth = if (rowStride >= width) rowStride else width
            if (yBytes.size < dataWidth * (height - 1) + width) return

            val source = PlanarYUVLuminanceSource(
                yBytes,
                dataWidth,
                height,
                0,
                0,
                width,
                height,
                false
            )
            val decoded = decodeSource(reader, source)
                ?: decodeSource(reader, InvertedLuminanceSource(source))
            val trimmed = decoded?.trim().orEmpty()
            if (trimmed.isNotEmpty() && isSupportedPairingQr(trimmed)) {
                view?.post {
                    view?.performHapticFeedback(HapticFeedbackConstants.CONFIRM)
                    finishWith(Result.success(trimmed))
                }
            }
        } finally {
            imageProxy.close()
        }
    }

    private fun decodeSource(
        reader: MultiFormatReader,
        source: com.google.zxing.LuminanceSource
    ): String? {
        return try {
            reader.decodeWithState(BinaryBitmap(HybridBinarizer(source))).text
        } catch (_: Exception) {
            null
        } finally {
            reader.reset()
        }
    }

    private fun isSupportedPairingQr(value: String): Boolean {
        val lower = value.lowercase()
        return lower.startsWith("psioniccode://") ||
            lower.startsWith("openagents://") ||
            ((lower.startsWith("http://") || lower.startsWith("https://")) &&
                (lower.contains("/auth/connect/") || lower.contains("pair=") || lower.contains("code=")))
    }

    override fun onCancel(dialog: DialogInterface) {
        super.onCancel(dialog)
        if (didFinish.compareAndSet(false, true)) {
            cleanupCamera()
            onResult?.invoke(Result.failure(IllegalStateException("Cancelled")))
        }
    }

    override fun onDestroyView() {
        cleanupCamera()
        previewView = null
        super.onDestroyView()
    }

    private fun cleanupCamera() {
        runCatching { cameraProvider?.unbindAll() }
        cameraProvider = null
        analysisExecutor?.shutdownNow()
        analysisExecutor = null
    }

    private fun finishWith(result: Result<String>) {
        if (!didFinish.compareAndSet(false, true)) return
        cleanupCamera()
        runCatching { dismissAllowingStateLoss() }
        onResult?.invoke(result)
    }
}
