plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val oaCommitSha: String = providers.exec {
    commandLine("git", "rev-parse", "--short=12", "HEAD")
    isIgnoreExitValue = true
}.standardOutput.asText.map { it.trim() }.getOrElse("")

android {
    namespace = "com.openagents.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.openagents.app"
        minSdk = 26
        targetSdk = 35
        versionCode = (System.getenv("OA_ANDROID_VERSION_CODE")?.toIntOrNull() ?: 1)
        versionName = (System.getenv("OA_VERSION")?.trim()?.removePrefix("v")?.ifEmpty { null } ?: "1.0.0")

        buildConfigField("String", "OA_API_ORIGIN", "\"https://openagents.com\"")
        buildConfigField("String", "OA_COMMIT", "\"$oaCommitSha\"")
        buildConfigField("String", "OA_CHANNEL", "\"dev\"")
        buildConfigField("boolean", "OA_DEV_WALLET", "false")
    }

    val releaseKeystorePath = System.getenv("OPENAGENTS_ANDROID_KEYSTORE")?.trim().orEmpty()
    val releaseKeyAlias = System.getenv("OPENAGENTS_ANDROID_KEY_ALIAS")?.trim().orEmpty()
    val releaseStorePassword = System.getenv("OPENAGENTS_ANDROID_KEYSTORE_PASSWORD").orEmpty()
    val releaseKeyPassword = System.getenv("OPENAGENTS_ANDROID_KEY_PASSWORD").orEmpty()
    val hasReleaseSigning = releaseKeystorePath.isNotEmpty() &&
        file(releaseKeystorePath).exists() &&
        releaseKeyAlias.isNotEmpty() &&
        releaseStorePassword.isNotEmpty()

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(releaseKeystorePath)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword.ifEmpty { releaseStorePassword }
            }
        }
    }

    buildTypes {
        debug {
            buildConfigField("String", "OA_CHANNEL", "\"dev\"")
            buildConfigField(
                "boolean",
                "OA_DEV_WALLET",
                if (System.getenv("OA_DEV_WALLET") == "1") "true" else "false"
            )
        }
        release {
            isMinifyEnabled = false
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
            buildConfigField("String", "OA_CHANNEL", "\"production\"")
            buildConfigField("boolean", "OA_DEV_WALLET", "false")
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.fragment:fragment:1.8.6")
    implementation("androidx.browser:browser:1.8.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("com.google.zxing:core:3.5.3")
    implementation("com.google.firebase:firebase-messaging:24.1.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
