package com.openagents.psioniccode

import android.os.Build
import android.os.Bundle
import android.view.View
import androidx.core.view.WindowCompat
import com.margelo.nitroui.runtime.NitroActivity

class MainActivity : NitroActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // Preload libghostty-vt.so ahead of NitroUIRuntime so Android's linker resolves its SONAME.
    System.loadLibrary("ghostty-vt")
    super.onCreate(savedInstanceState)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      window.decorView.importantForContentCapture =
        View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS
    }
    WindowCompat.setDecorFitsSystemWindows(window, false)
  }
}
