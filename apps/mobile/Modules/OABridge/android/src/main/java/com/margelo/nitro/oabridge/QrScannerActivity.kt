package com.margelo.nitro.oabridge

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.util.Size
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.TextView
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.mlkit.vision.barcode.BarcodeScanner
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Lightweight fullscreen camera QR scanner Activity backed by CameraX + bundled ML Kit
 * (`FORMAT_QR_CODE`, zero Google Play Services dependency).
 *
 * Returns [EXTRA_QR_RESULT] with `RESULT_OK` on first detected QR code, or `RESULT_CANCELED`
 * when cancelled, dismissed via back gesture, or camera permission is denied.
 */
class QrScannerActivity : AppCompatActivity() {
  private lateinit var previewView: PreviewView
  private lateinit var hintLabel: TextView
  private lateinit var cancelButton: TextView

  private var cameraProvider: ProcessCameraProvider? = null
  private var imageAnalysis: ImageAnalysis? = null
  private var barcodeScanner: BarcodeScanner? = null
  private val analysisExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
    Thread(r, "oa-qr-analysis").apply { isDaemon = true }
  }
  private val finished = AtomicBoolean(false)

  private val permissionLauncher = registerForActivityResult(
    ActivityResultContracts.RequestPermission(),
  ) { granted ->
    if (granted) {
      startCamera()
    } else {
      finishCancelled()
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()

    val root = FrameLayout(this).apply {
      setBackgroundColor(Color.BLACK)
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT,
      )
    }

    previewView = PreviewView(this).apply {
      implementationMode = PreviewView.ImplementationMode.COMPATIBLE
      scaleType = PreviewView.ScaleType.FILL_CENTER
    }
    root.addView(
      previewView,
      FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT,
      ),
    )

    // Subtle viewfinder reticle centered over the preview.
    val reticleSize = dp(248)
    val reticle = View(this).apply {
      background = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        cornerRadius = dp(20).toFloat()
        setStroke(dp(2), Color.argb(180, 255, 255, 255))
        setColor(Color.TRANSPARENT)
      }
    }
    root.addView(
      reticle,
      FrameLayout.LayoutParams(reticleSize, reticleSize, Gravity.CENTER),
    )

    cancelButton = TextView(this).apply {
      text = "Cancel"
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
      typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
      setPadding(dp(16), dp(8), dp(16), dp(8))
      background = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        cornerRadius = dp(18).toFloat()
        setColor(Color.argb(230, 36, 36, 36))
      }
      setOnClickListener { finishCancelled() }
    }
    val cancelParams = FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT,
      ViewGroup.LayoutParams.WRAP_CONTENT,
      Gravity.TOP or Gravity.START,
    )
    root.addView(cancelButton, cancelParams)

    hintLabel = TextView(this).apply {
      text = "Scan OpenAgents pairing QR code"
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
      typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
      gravity = Gravity.CENTER
      setPadding(dp(16), dp(8), dp(16), dp(8))
      background = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        cornerRadius = dp(14).toFloat()
        setColor(Color.argb(165, 0, 0, 0))
      }
    }
    val hintParams = FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT,
      ViewGroup.LayoutParams.WRAP_CONTENT,
      Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL,
    )
    root.addView(hintLabel, hintParams)

    ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      (cancelButton.layoutParams as FrameLayout.LayoutParams).apply {
        topMargin = bars.top + dp(16)
        marginStart = bars.left + dp(16)
      }
      cancelButton.requestLayout()
      (hintLabel.layoutParams as FrameLayout.LayoutParams).apply {
        bottomMargin = bars.bottom + dp(32)
      }
      hintLabel.requestLayout()
      insets
    }

    setContentView(root)

    if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) ==
      PackageManager.PERMISSION_GRANTED
    ) {
      startCamera()
    } else {
      permissionLauncher.launch(Manifest.permission.CAMERA)
    }
  }

  @SuppressLint("UnsafeOptInUsageError")
  private fun startCamera() {
    val providerFuture = try {
      ProcessCameraProvider.getInstance(this)
    } catch (_: Throwable) {
      showUnavailable()
      return
    }

    providerFuture.addListener(
      {
        if (isFinishing || isDestroyed || finished.get()) return@addListener

        val provider = runCatching { providerFuture.get() }.getOrNull()
        if (provider == null) {
          showUnavailable()
          return@addListener
        }
        cameraProvider = provider

        val selector = when {
          runCatching { provider.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA) }.getOrDefault(false) ->
            CameraSelector.DEFAULT_BACK_CAMERA
          runCatching { provider.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA) }.getOrDefault(false) ->
            CameraSelector.DEFAULT_FRONT_CAMERA
          else -> {
            showUnavailable()
            return@addListener
          }
        }

        val scanner = runCatching {
          val options = BarcodeScannerOptions.Builder()
            .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
            .build()
          BarcodeScanning.getClient(options)
        }.getOrNull()
        if (scanner == null) {
          showUnavailable()
          return@addListener
        }
        barcodeScanner = scanner

        val preview = Preview.Builder().build().also {
          it.surfaceProvider = previewView.surfaceProvider
        }

        val resolutionSelector = ResolutionSelector.Builder()
          .setAspectRatioStrategy(AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY)
          .setResolutionStrategy(
            ResolutionStrategy(
              Size(1280, 720),
              ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER,
            ),
          )
          .build()

        val analysis = ImageAnalysis.Builder()
          .setResolutionSelector(resolutionSelector)
          .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
          .build()
        imageAnalysis = analysis

        analysis.setAnalyzer(analysisExecutor) { imageProxy ->
          val mediaImage = imageProxy.image
          if (mediaImage == null || finished.get()) {
            imageProxy.close()
            return@setAnalyzer
          }
          val input = InputImage.fromMediaImage(mediaImage, imageProxy.imageInfo.rotationDegrees)
          scanner.process(input)
            .addOnSuccessListener { barcodes ->
              val raw = barcodes.firstNotNullOfOrNull { it.rawValue?.takeIf(String::isNotEmpty) }
              if (raw != null && finished.compareAndSet(false, true)) {
                runOnUiThread {
                  runCatching { HybridOABridge.haptic("success") }
                  setResult(RESULT_OK, Intent().putExtra(EXTRA_QR_RESULT, raw))
                  finish()
                }
              }
            }
            .addOnCompleteListener {
              imageProxy.close()
            }
        }

        try {
          provider.unbindAll()
          provider.bindToLifecycle(this, selector, preview, analysis)
        } catch (_: Throwable) {
          showUnavailable()
        }
      },
      ContextCompat.getMainExecutor(this),
    )
  }

  private fun showUnavailable() {
    runOnUiThread {
      hintLabel.text = "Camera unavailable on this device"
    }
  }

  private fun finishCancelled() {
    if (finished.compareAndSet(false, true)) {
      setResult(RESULT_CANCELED)
      finish()
    }
  }

  override fun onDestroy() {
    runCatching { imageAnalysis?.clearAnalyzer() }
    imageAnalysis = null
    runCatching { cameraProvider?.unbindAll() }
    cameraProvider = null
    val toClose = barcodeScanner
    barcodeScanner = null
    if (toClose != null) {
      runCatching { toClose.close() }
    }
    analysisExecutor.shutdownNow()
    super.onDestroy()
  }

  private fun dp(value: Int): Int {
    return TypedValue.applyDimension(
      TypedValue.COMPLEX_UNIT_DIP,
      value.toFloat(),
      resources.displayMetrics,
    ).toInt()
  }

  companion object {
    const val EXTRA_QR_RESULT = "com.openagents.app.QR_RESULT"
  }
}
