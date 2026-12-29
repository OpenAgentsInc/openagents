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
    val ui3dJniC = File(cppDir, "coalesce-ui3d-jni.c")
    val underlayJniC = File(cppDir, "coalesce-underlay-jni.c")
    val edgeJniC = File(cppDir, "coalesce-edge-jni.c")
    val zllJniC = File(cppDir, "zeratul-local-loop-jni.c")
    val zstdDir = file("../../native-zstd")
    val zstdC = File(zstdDir, "pmc_zstd.c")
    val zealotDir = file("../../native-zealot")
    val zealotC = File(zealotDir, "pmc_zealot.c")
    val voiceDir = file("../../native-voice")
    val voiceC = File(voiceDir, "pmc_voice.c")
    val psionicPlatformDir = file("../../../../vendor/psionic/psionic/platform")
    val parakeetPq8C = File(psionicPlatformDir, "parakeet-pq8.c")
    val incrementalNativeC = File(psionicPlatformDir, "incremental-native.c")
    val generatedC = File(cppDir, "Generated/psionic_mobile_core.c")
    val generatedCoalesceC = File(cppDir, "Generated/coalesce_core.c")
    val generatedEdgeC = File(cppDir, "Generated/edge_decoder_policy.c")
    val generatedUi3dC = File(cppDir, "Generated/coalesce_ui3d_demo.c")
    val generatedZealotC = File(cppDir, "Generated/zealot_gym_bundle.c")
    val generatedVoiceC = File(cppDir, "Generated/voice_whisper_bundle.c")
    val generatedVoiceCallC = File(cppDir, "Generated/voice_call_policy.c")
    val generatedZllC = File(cppDir, "Generated/zeratul_local_loop.c")
    val generatedParakeetC = File(cppDir, "Generated/parakeet_rescore_gen.c")
    val generatedIncrementalC = File(cppDir, "Generated/incremental_runtime_gen.c")
    val javaHome = System.getProperty("java.home")
    val isMac = System.getProperty("os.name").lowercase().contains("mac")
    val libName = if (isMac) "libpsionic_mobile_core.dylib" else "libpsionic_mobile_core.so"
    val osInclude = if (isMac) "darwin" else "linux"
    val outDirFile = hostJniOutDir.get().asFile
    val outLib = File(outDirFile, libName)
    val zealotBundleObj = File(outDirFile, "zealot_gym_bundle.o")
    val voiceBundleObj = File(outDirFile, "voice_whisper_bundle.o")
    val voiceCallObj = File(outDirFile, "voice_call_policy.o")
    val parakeetObj = File(outDirFile, "parakeet_rescore_gen.o")
    val incrementalObj = File(outDirFile, "incremental_runtime_gen.o")
    val coalesceCoreObj = File(outDirFile, "coalesce_core.o")
    val edgePolicyObj = File(outDirFile, "edge_decoder_policy.o")
    val ui3dDemoObj = File(outDirFile, "coalesce_ui3d_demo.o")
    val zllObj = File(outDirFile, "zeratul_local_loop.o")

    onlyIf {
        generatedC.isFile &&
            generatedCoalesceC.isFile &&
            generatedEdgeC.isFile &&
            generatedUi3dC.isFile &&
            generatedZealotC.isFile &&
            generatedVoiceC.isFile &&
            generatedVoiceCallC.isFile &&
            generatedZllC.isFile &&
            generatedParakeetC.isFile &&
            generatedIncrementalC.isFile &&
            voiceC.isFile
    }

    inputs.files(jniC, ui3dJniC, underlayJniC, edgeJniC, zllJniC, zstdC, zealotC, parakeetPq8C, incrementalNativeC)
    if (voiceC.isFile) inputs.file(voiceC)
    if (generatedC.isFile) inputs.file(generatedC)
    if (generatedCoalesceC.isFile) inputs.file(generatedCoalesceC)
    if (generatedEdgeC.isFile) inputs.file(generatedEdgeC)
    if (generatedUi3dC.isFile) inputs.file(generatedUi3dC)
    if (generatedZealotC.isFile) inputs.file(generatedZealotC)
    if (generatedVoiceC.isFile) inputs.file(generatedVoiceC)
    if (generatedVoiceCallC.isFile) inputs.file(generatedVoiceCallC)
    if (generatedZllC.isFile) inputs.file(generatedZllC)
    if (generatedParakeetC.isFile) inputs.file(generatedParakeetC)
    if (generatedIncrementalC.isFile) inputs.file(generatedIncrementalC)
    outputs.file(outLib)

    doFirst {
        outDirFile.mkdirs()
    }

    val cc = if (isMac) "clang" else "cc"
    val sharedFlag = if (isMac) "-dynamiclib" else "-shared"
    val genInc = File(cppDir, "Generated").absolutePath
    fun prefixFlags(p: String): String =
        listOf(
            "cb_load_be32", "cb_load_be64", "cb_load_le32", "cb_load_le64",
            "cb_store_be32", "cb_store_be64", "cb_store_le32", "cb_store_le64",
            "cb_ct_equal", "cb_ct_select32", "cb_ct_select64", "cb_mask", "cb_span",
            "cb_copy", "cb_ct_select_bytes",
            "ed25519_public_key_ok", "ed25519_public_key", "ed25519_sign", "ed25519_verify",
            "ed25519ctx_sign", "ed25519ctx_verify", "ed25519ph_sign", "ed25519ph_verify",
            "sha512_state_size", "sha512_update_limit", "sha512_init", "sha512_info",
            "sha512_two", "sha512", "sha384", "sha512_224", "sha512_256",
            "hmac_sha512", "pbkdf2_hmac_sha512", "sha512_update", "sha512_final", "sha512_hash",
            "S512_hash", "S_hash", "S_hex",
            "sha256_update", "sha256_final", "sha256_hash", "sha256_tagged", "sha256_bip340", "sha256",
            "sha224", "sha256_info", "sha256_init", "sha256_state_size", "sha256_update_limit"
        ).joinToString(" ") { "-D$it=${p}_$it" }
    val zgbDefines = prefixFlags("zgb")
    val ccDefines = prefixFlags("cc")
    val edpDefines = prefixFlags("edp") +
        " -Dpsionic_ops_admit=edp_psionic_ops_admit -Dpsionic_ops_checked=edp_psionic_ops_checked -Dpsionic_ops_plan=edp_psionic_ops_plan -Dpsionic_tensor_copy_checked=edp_psionic_tensor_copy_checked -Dpsionic_tensor_index=edp_psionic_tensor_index -Dpsionic_tensor_layout=edp_psionic_tensor_layout"
    val vwbDefines = prefixFlags("vwb") +
        " -Dpsionic_ops_admit=vwb_psionic_ops_admit -Dpsionic_ops_checked=vwb_psionic_ops_checked -Dpsionic_ops_plan=vwb_psionic_ops_plan -Dpsionic_tensor_copy_checked=vwb_psionic_tensor_copy_checked -Dpsionic_tensor_index=vwb_psionic_tensor_index -Dpsionic_tensor_layout=vwb_psionic_tensor_layout"
    val vcpDefines =
        "-Dpsionic_ops_admit=vcp_psionic_ops_admit -Dpsionic_ops_checked=vcp_psionic_ops_checked -Dpsionic_ops_plan=vcp_psionic_ops_plan -Dpsionic_tensor_copy_checked=vcp_psionic_tensor_copy_checked -Dpsionic_tensor_index=vcp_psionic_tensor_index -Dpsionic_tensor_layout=vcp_psionic_tensor_layout"
    val pkrDefines = listOf(
        "S_hash", "S_hex", "coax_default_t_ToRequest",
        "psionic_ops_admit", "psionic_ops_checked", "psionic_ops_plan",
        "psionic_tensor_copy_checked", "psionic_tensor_index", "psionic_tensor_layout",
        "to_arity", "to_differentiable", "to_forward_checked", "to_known_tag", "to_name", "to_plan",
        "tv_alias", "tv_broadcast", "tv_contiguous", "tv_elements", "tv_gather_checked",
        "tv_index", "tv_layout", "tv_owner", "tv_retire", "tv_save", "tv_saved_status",
        "tv_scatter_checked", "tv_slice", "tv_transpose",
        "sha224", "sha256", "sha256_bip340", "sha256_final", "sha256_hash",
        "sha256_info", "sha256_init", "sha256_state_size", "sha256_tagged", "sha256_update", "sha256_update_limit"
    ).joinToString(" ") { "-D$it=pkr_$it" }
    val iasDefines = listOf(
        "S_hash", "S_hex", "coax_default_t_ToRequest",
        "pq8_admit_header", "pq8_admit_vocab_table", "pq8_align_page", "pq8_arch_matches", "pq8_arch_of",
        "pq8_chunk_count", "pq8_chunk_end", "pq8_chunk_match", "pq8_counts",
        "pq8_dot_row_w8a32", "pq8_dot_row_w8a8", "pq8_f16_to_f32", "pq8_f16_valid", "pq8_f32_to_f16",
        "pq8_parakeet_dec_at", "pq8_parakeet_layer_at", "pq8_parakeet_sub_at", "pq8_plan_file",
        "pq8_quantize_act_blocks", "pq8_quantize_blocks", "pq8_sdot4", "pq8_validate_blocks", "pq8_write_header",
        "psionic_ops_admit", "psionic_ops_checked", "psionic_ops_plan",
        "psionic_tensor_copy_checked", "psionic_tensor_index", "psionic_tensor_layout",
        "to_arity", "to_differentiable", "to_forward_checked", "to_known_tag", "to_name", "to_plan",
        "tv_alias", "tv_broadcast", "tv_contiguous", "tv_elements", "tv_gather_checked",
        "tv_index", "tv_layout", "tv_owner", "tv_retire", "tv_save", "tv_saved_status",
        "tv_scatter_checked", "tv_slice", "tv_transpose",
        "sha224", "sha256", "sha256_bip340", "sha256_final", "sha256_hash",
        "sha256_info", "sha256_init", "sha256_state_size", "sha256_tagged", "sha256_update", "sha256_update_limit"
    ).joinToString(" ") { "-D$it=ias_$it" }
    val coaxCommonFlags = "-std=c11 -O2 -fPIC -Wno-unused-function -Wno-unused-variable -Wno-unknown-attributes -Wno-unknown-pragmas -ffp-contract=off -fno-fast-math"
    commandLine(
        "sh",
        "-c",
        "$cc $coaxCommonFlags -Wframe-larger-than=1048576 -Werror=frame-larger-than $zgbDefines -c '${generatedZealotC.absolutePath}' -o '${zealotBundleObj.absolutePath}' && " +
            "$cc $coaxCommonFlags -Wframe-larger-than=262144 -Werror=frame-larger-than $vwbDefines -c '${generatedVoiceC.absolutePath}' -o '${voiceBundleObj.absolutePath}' && " +
            "$cc $coaxCommonFlags -Wframe-larger-than=262144 -Werror=frame-larger-than $vcpDefines -c '${generatedVoiceCallC.absolutePath}' -o '${voiceCallObj.absolutePath}' && " +
            "$cc $coaxCommonFlags -Wframe-larger-than=262144 -Werror=frame-larger-than $pkrDefines -c '${generatedParakeetC.absolutePath}' -o '${parakeetObj.absolutePath}' && " +
            "$cc $coaxCommonFlags -Wframe-larger-than=262144 -Werror=frame-larger-than $iasDefines -c '${generatedIncrementalC.absolutePath}' -o '${incrementalObj.absolutePath}' && " +
            "$cc $coaxCommonFlags -Wframe-larger-than=262144 -Werror=frame-larger-than $ccDefines -c '${generatedCoalesceC.absolutePath}' -o '${coalesceCoreObj.absolutePath}' && " +
            "$cc $coaxCommonFlags -Wframe-larger-than=262144 -Werror=frame-larger-than $edpDefines -c '${generatedEdgeC.absolutePath}' -o '${edgePolicyObj.absolutePath}' && " +
            "$cc $coaxCommonFlags -Wframe-larger-than=262144 -Werror=frame-larger-than -c '${generatedUi3dC.absolutePath}' -o '${ui3dDemoObj.absolutePath}' && " +
            "$cc $coaxCommonFlags -Wframe-larger-than=262144 -Werror=frame-larger-than -c '${generatedZllC.absolutePath}' -o '${zllObj.absolutePath}' && " +
            "$cc $sharedFlag -std=c11 -O2 -fPIC -Wno-unused-function -Wno-unused-variable -Wno-unknown-attributes -Wno-unknown-pragmas -ffp-contract=off -fno-fast-math -Wframe-larger-than=262144 -Werror=frame-larger-than " +
            "-I '$javaHome/include' -I '$javaHome/include/$osInclude' -I '$genInc' -I '${zstdDir.absolutePath}' -I '${zealotDir.absolutePath}' -I '${voiceDir.absolutePath}' -I '${psionicPlatformDir.absolutePath}' " +
            "'${jniC.absolutePath}' '${ui3dJniC.absolutePath}' '${underlayJniC.absolutePath}' '${edgeJniC.absolutePath}' '${zllJniC.absolutePath}' '${zstdC.absolutePath}' '${zealotC.absolutePath}' '${voiceC.absolutePath}' '${parakeetPq8C.absolutePath}' '${incrementalNativeC.absolutePath}' '${generatedC.absolutePath}' '${coalesceCoreObj.absolutePath}' '${edgePolicyObj.absolutePath}' '${ui3dDemoObj.absolutePath}' '${zllObj.absolutePath}' '${zealotBundleObj.absolutePath}' '${voiceBundleObj.absolutePath}' '${voiceCallObj.absolutePath}' '${parakeetObj.absolutePath}' '${incrementalObj.absolutePath}' -lm -lpthread -o '${outLib.absolutePath}'"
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
