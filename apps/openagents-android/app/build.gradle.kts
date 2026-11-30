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
        versionCode = 1
        versionName = "1.0.0"

        buildConfigField("String", "OA_API_ORIGIN", "\"https://openagents.com\"")
        buildConfigField("String", "OA_COMMIT", "\"$oaCommitSha\"")
        buildConfigField("String", "OA_CHANNEL", "\"dev\"")
    }

    buildTypes {
        debug {
            buildConfigField("String", "OA_CHANNEL", "\"dev\"")
        }
        release {
            isMinifyEnabled = false
            buildConfigField("String", "OA_CHANNEL", "\"production\"")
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
    implementation("androidx.browser:browser:1.8.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
