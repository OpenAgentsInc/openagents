package com.openagents.app

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.view.MotionEvent
import android.view.View
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.WindowCompat
import com.margelo.nitro.oabridge.HybridOABridge
import com.margelo.nitro.oabridge.OABridgeActivityHost
import com.margelo.nitro.oabridge.QrScannerActivity
import com.margelo.nitro.oaconnectors.HybridOAConnectors
import com.margelo.nitroui.runtime.NitroActivity

class MainActivity : NitroActivity(), OABridgeActivityHost {
  private val pickVisualMediaLauncher = registerForActivityResult(
    ActivityResultContracts.PickVisualMedia(),
  ) { uri ->
    HybridOABridge.onImagePicked(uri)
  }

  private val legacyImagePickerLauncher = registerForActivityResult(
    ActivityResultContracts.StartActivityForResult(),
  ) { result ->
    val uri = if (result.resultCode == RESULT_OK) result.data?.data else null
    HybridOABridge.onImagePicked(uri)
  }

  private val qrScannerLauncher = registerForActivityResult(
    ActivityResultContracts.StartActivityForResult(),
  ) { result ->
    val scanned = if (result.resultCode == RESULT_OK) {
      result.data?.getStringExtra(QrScannerActivity.EXTRA_QR_RESULT)
    } else {
      null
    }
    HybridOABridge.onQrScanned(scanned)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    HybridOABridge.attachHost(this)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      window.decorView.importantForContentCapture =
        View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS
    }
    WindowCompat.setDecorFitsSystemWindows(window, false)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    val callbackUrl = intent.dataString
    if (!callbackUrl.isNullOrBlank()) {
      val scheme = intent.data?.scheme?.lowercase()
      if (scheme == "openagents" || scheme == "com.openagents.app") {
        HybridOAConnectors.completeOAuthCallback(callbackUrl)
      }
    }
  }

  override fun onResume() {
    super.onResume()
    // If user closed Chrome Custom Tabs without completing OAuth, unblock pending promise cleanly.
    val dataStr = intent?.dataString
    if (dataStr.isNullOrBlank()) {
      HybridOAConnectors.cancelPendingOAuthSession()
    }
  }

  override fun onDestroy() {
    HybridOABridge.detachHost(this, isFinishing && !isChangingConfigurations)
    super.onDestroy()
  }

  /**
   * Globally collapses the soft keyboard whenever the user taps outside the currently
   * focused EditText anywhere in the app, without swallowing the tap for buttons or lists.
   */
  override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
    if (ev.action == MotionEvent.ACTION_DOWN) {
      val focused = currentFocus
      if (focused is EditText) {
        val outRect = Rect()
        focused.getGlobalVisibleRect(outRect)
        if (!outRect.contains(ev.rawX.toInt(), ev.rawY.toInt())) {
          focused.clearFocus()
          val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
          imm?.hideSoftInputFromWindow(focused.windowToken, 0)
        }
      }
    }
    return super.dispatchTouchEvent(ev)
  }

  override fun hostAppContext(): Context = applicationContext

  override fun launchImagePicker() {
    if (isFinishing || isDestroyed) {
      HybridOABridge.onImagePicked(null)
      return
    }
    if (ActivityResultContracts.PickVisualMedia.isPhotoPickerAvailable(this)) {
      try {
        pickVisualMediaLauncher.launch(
          PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
        )
        return
      } catch (_: ActivityNotFoundException) {
        // Fall through to ACTION_GET_CONTENT fallback.
      }
    }
    try {
      val fallback = Intent(Intent.ACTION_GET_CONTENT).apply {
        type = "image/*"
        addCategory(Intent.CATEGORY_OPENABLE)
      }
      legacyImagePickerLauncher.launch(fallback)
    } catch (_: ActivityNotFoundException) {
      HybridOABridge.onImagePicked(null)
    }
  }

  override fun launchQrScanner() {
    if (isFinishing || isDestroyed) {
      HybridOABridge.onQrScanned("")
      return
    }
    try {
      qrScannerLauncher.launch(Intent(this, QrScannerActivity::class.java))
    } catch (_: ActivityNotFoundException) {
      HybridOABridge.onQrScanned("")
    }
  }
}
