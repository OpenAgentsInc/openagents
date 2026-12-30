plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
  id("com.margelo.nitroui")
}

android {
  namespace = "com.openagents.psioniccode"
  compileSdk = 36
  ndkVersion = "29.0.14206865"

  defaultConfig {
    applicationId = "com.openagents.psioniccode"
    minSdk = 29
    targetSdk = 36
    versionCode = 1
    versionName = "0.1.0"
  }

  sourceSets["main"].jniLibs.srcDir("../vendor-sources/ghostty-vt/android/jniLibs")

  signingConfigs {
    getByName("debug") {
      if (file("debug.keystore").exists()) {
        storeFile = file("debug.keystore")
        storePassword = "android"
        keyAlias = "androiddebugkey"
        keyPassword = "android"
      }
    }
  }

  buildTypes {
    getByName("debug") {
      signingConfig = signingConfigs.getByName("debug")
    }
    getByName("release") {
      signingConfig = signingConfigs.getByName("debug")
    }
  }
}

dependencies {
  implementation(project(":runtime"))
}
