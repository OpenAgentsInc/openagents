import java.io.File
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

fun resolveInstalledNdkVersion(projectRoot: File): String {
    val envVer = System.getenv("ANDROID_NDK_VERSION")?.trim()
    if (!envVer.isNullOrEmpty()) return envVer

    val localProps = Properties()
    val localPropsFile = File(projectRoot, "local.properties")
    if (localPropsFile.isFile) {
        localPropsFile.inputStream().use { localProps.load(it) }
    }
    val sdkRootPath = localProps.getProperty("sdk.dir")
        ?: System.getenv("ANDROID_HOME")
        ?: System.getenv("ANDROID_SDK_ROOT")
    if (!sdkRootPath.isNullOrEmpty()) {
        val ndkRoot = File(sdkRootPath, "ndk")
        val preferred = listOf("27.2.12479018", "27.1.12297006")
        for (ver in preferred) {
            if (File(ndkRoot, ver).isDirectory) return ver
        }
        val highest27 = ndkRoot.listFiles()
            ?.filter { it.isDirectory && it.name.startsWith("27.") }
            ?.map { it.name }
            ?.sorted()
            ?.lastOrNull()
        if (highest27 != null) return highest27
    }
    return "27.2.12479018"
}

android {
    namespace = "com.openagents.psioniccode"
    compileSdk = 35
    ndkVersion = resolveInstalledNdkVersion(rootProject.projectDir)

    defaultConfig {
        applicationId = "com.openagents.psioniccode"
        minSdk = 29
        targetSdk = 35
        versionCode = 8
        versionName = "0.7.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        ndk {
            abiFilters += listOf("arm64-v8a", "x86_64")
        }

        externalNativeBuild {
            cmake {
                arguments += listOf("-DANDROID_STL=none")
            }
        }
    }

    buildFeatures {
        buildConfig = true
    }

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }

    buildTypes {
        debug {
            isDebuggable = true
        }
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    testOptions {
        unitTests {
            isReturnDefaultValues = true
        }
    }
}

// Compile the exact #authority Coax C11 + pmc-jni.c sources into a host JNI library so
// `./gradlew testDebugUnitTest` executes real Coax C11 JNI calls on macOS/Linux JVMs.
val hostJniOutDir = layout.buildDirectory.dir("host-jni")
val compileHostJniForUnitTests by tasks.registering(Exec::class) {
    val cppDir = file("src/main/cpp")
    val jniC = File(cppDir, "pmc-jni.c")
    val zstdDir = file("../../native-zstd")
    val zstdC = File(zstdDir, "pmc_zstd.c")
    val zealotDir = file("../../native-zealot")
    val zealotC = File(zealotDir, "pmc_zealot.c")
    val voiceDir = file("../../native-voice")
    val voiceC = File(voiceDir, "pmc_voice.c")
    val generatedC = File(cppDir, "Generated/psionic_mobile_core.c")
    val generatedZealotC = File(cppDir, "Generated/zealot_gym_bundle.c")
    val generatedVoiceC = File(cppDir, "Generated/voice_whisper_bundle.c")
    val javaHome = System.getProperty("java.home")
    val isMac = System.getProperty("os.name").lowercase().contains("mac")
    val libName = if (isMac) "libpsionic_mobile_core.dylib" else "libpsionic_mobile_core.so"
    val osInclude = if (isMac) "darwin" else "linux"
    val outDirFile = hostJniOutDir.get().asFile
    val outLib = File(outDirFile, libName)
    val zealotBundleObj = File(outDirFile, "zealot_gym_bundle.o")
    val voiceBundleObj = File(outDirFile, "voice_whisper_bundle.o")

    onlyIf {
        generatedC.isFile && generatedZealotC.isFile && generatedVoiceC.isFile && voiceC.isFile
    }

    inputs.files(jniC, zstdC, zealotC)
    if (voiceC.isFile) inputs.file(voiceC)
    if (generatedC.isFile) inputs.file(generatedC)
    if (generatedZealotC.isFile) inputs.file(generatedZealotC)
    if (generatedVoiceC.isFile) inputs.file(generatedVoiceC)
    outputs.file(outLib)

    doFirst {
        outDirFile.mkdirs()
    }

    val cc = if (isMac) "clang" else "cc"
    val sharedFlag = if (isMac) "-dynamiclib" else "-shared"
    val genInc = File(cppDir, "Generated").absolutePath
    val zgbDefs = "-Dcb_load_be32=zgb_cb_load_be32 -Dcb_load_be64=zgb_cb_load_be64 -Dcb_load_le32=zgb_cb_load_le32 -Dcb_load_le64=zgb_cb_load_le64 -Dcb_store_be32=zgb_cb_store_be32 -Dcb_store_be64=zgb_cb_store_be64 -Dcb_store_le32=zgb_cb_store_le32 -Dcb_store_le64=zgb_cb_store_le64 -Dcb_ct_equal=zgb_cb_ct_equal -Dcb_ct_select32=zgb_cb_ct_select32 -Dcb_ct_select64=zgb_cb_ct_select64 -Dcb_mask=zgb_cb_mask -Dcb_span=zgb_cb_span"
    val vwbDefs = "-Dpsionic_ops_admit=vwb_psionic_ops_admit -Dpsionic_ops_checked=vwb_psionic_ops_checked -Dpsionic_ops_plan=vwb_psionic_ops_plan -Dpsionic_tensor_copy_checked=vwb_psionic_tensor_copy_checked -Dpsionic_tensor_index=vwb_psionic_tensor_index -Dpsionic_tensor_layout=vwb_psionic_tensor_layout -Dcb_load_be32=vwb_cb_load_be32 -Dcb_load_be64=vwb_cb_load_be64 -Dcb_load_le32=vwb_cb_load_le32 -Dcb_load_le64=vwb_cb_load_le64 -Dcb_store_be32=vwb_cb_store_be32 -Dcb_store_be64=vwb_cb_store_be64 -Dcb_store_le32=vwb_cb_store_le32 -Dcb_store_le64=vwb_cb_store_le64 -Dcb_ct_equal=vwb_cb_ct_equal -Dcb_ct_select32=vwb_cb_ct_select32 -Dcb_ct_select64=vwb_cb_ct_select64 -Dcb_mask=vwb_cb_mask -Dcb_span=vwb_cb_span"
    commandLine(
        "sh",
        "-c",
        "$cc -std=c11 -O2 -fPIC -Wno-unused-function -Wno-unused-variable -Wno-unknown-attributes -ffp-contract=off -fno-fast-math -Wframe-larger-than=1048576 $zgbDefs -c '${generatedZealotC.absolutePath}' -o '${zealotBundleObj.absolutePath}' && " +
            "$cc -std=c11 -O2 -fPIC -Wno-unused-function -Wno-unused-variable -Wno-unknown-attributes -ffp-contract=off -fno-fast-math -Wframe-larger-than=262144 -Werror=frame-larger-than $vwbDefs -c '${generatedVoiceC.absolutePath}' -o '${voiceBundleObj.absolutePath}' && " +
            "$cc $sharedFlag -std=c11 -O2 -fPIC -Wno-unused-function -Wno-unused-variable -Wno-unknown-attributes -ffp-contract=off -fno-fast-math -Wframe-larger-than=262144 -Werror=frame-larger-than " +
            "-I '$javaHome/include' -I '$javaHome/include/$osInclude' -I '$genInc' -I '${zstdDir.absolutePath}' -I '${zealotDir.absolutePath}' -I '${voiceDir.absolutePath}' " +
            "'${jniC.absolutePath}' '${zstdC.absolutePath}' '${zealotC.absolutePath}' '${voiceC.absolutePath}' '${generatedC.absolutePath}' '${zealotBundleObj.absolutePath}' '${voiceBundleObj.absolutePath}' -lm -lpthread -o '${outLib.absolutePath}'"
    )
}

tasks.withType<Test>().configureEach {
    dependsOn(compileHostJniForUnitTests)
    systemProperty("java.library.path", hostJniOutDir.get().asFile.absolutePath)
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.fragment:fragment-ktx:1.8.5")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.credentials:credentials:1.3.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.3.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.google.firebase:firebase-messaging:24.1.0")

    val cameraXVersion = "1.4.1"
    implementation("androidx.camera:camera-core:$cameraXVersion")
    implementation("androidx.camera:camera-camera2:$cameraXVersion")
    implementation("androidx.camera:camera-lifecycle:$cameraXVersion")
    implementation("androidx.camera:camera-view:$cameraXVersion")
    implementation("com.google.zxing:core:3.5.3")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.9.0")

    androidTestImplementation("androidx.test:core-ktx:1.6.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit-ktx:1.2.1")
    androidTestImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
}
