# Keep Android WebView JavascriptInterface methods intact in release builds.
-keepclassmembers class com.openagents.app.MainActivity$AndroidBridgeJsInterface {
    @android.webkit.JavascriptInterface <methods>;
}
