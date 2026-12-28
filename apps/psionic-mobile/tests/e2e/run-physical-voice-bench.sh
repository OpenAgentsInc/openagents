#!/usr/bin/env bash
set -euo pipefail

# Turnkey Physical-Device Voice Benchmark & 13-Case Nemotron Causal Parity Runner
# (`OpenAgentsInc/openagents#15074` Box 3, `#15076` Box 3, Epic `#15077`).
#
# Usage:
#   apps/psionic-mobile/tests/e2e/run-physical-voice-bench.sh --ios-device [CORE_DEVICE_ID]
#   apps/psionic-mobile/tests/e2e/run-physical-voice-bench.sh --ios-sim [SIM_UDID_OR_BOOTED]
#   apps/psionic-mobile/tests/e2e/run-physical-voice-bench.sh --android [ADB_SERIAL]

script_dir="$(cd "$(dirname "$0")" && pwd -P)"
app_dir="$(cd "$script_dir/../.." && pwd -P)"
repo_dir="$(cd "$app_dir/../.." && pwd -P)"
ios_dir="$app_dir/ios"
receipts_dir="$script_dir/receipts"
mkdir -p "$receipts_dir"

PARAKEET_110M_SHA="6f85c0e80b10be76b7762e4bc5a670cf6ff17f0b3281c2db298129ed11bb3b66"
PARAKEET_110M_BYTES="122847232"
NEMOTRON_Q8_SHA="65c7bcc5bfebb7a48161fd6c5cbedc1eb70d5d47f0658f8c136c78d2f6b598b9"
NEMOTRON_Q8_BYTES="658898944"

models_cache="${PSIONIC_VOICE_MODELS_DIR:-$HOME/.openagents/models}"
p110_src="$models_cache/psionic-parakeet-tdt-110m-q8.pq8"
nem_src="$models_cache/psionic-nemotron-streaming-en-q8.pq8"
clip5s_src="$repo_dir/vendor/psionic/psionic/fixtures/parakeet/6930-75918-0002.pcm"
stages_tar="${PSIONIC_NEMOTRON_STAGES_TAR:-$HOME/.openagents/verification/docs/verification/incremental-asr-2026-11-03/reference-stages.tar.gz}"

ensure_pinned_pack() {
  local path="$1"
  local fname="$2"
  local exp_bytes="$3"
  local exp_sha="$4"
  mkdir -p "$(dirname "$path")"
  if [[ -f "$path" ]]; then
    local sz sha
    sz="$(stat -f%z "$path" 2>/dev/null || stat -c%s "$path")"
    sha="$(shasum -a 256 "$path" | awk '{print $1}')"
    if [[ "$sz" == "$exp_bytes" && "$sha" == "$exp_sha" ]]; then
      return 0
    fi
  fi
  echo "==> Downloading $fname ($exp_bytes B) from OpenAgents/psionic-voice..."
  timeout 300 curl -fSL --retry 3 -o "${path}.part" \
    "https://huggingface.co/OpenAgents/psionic-voice/resolve/main/$fname"
  local sz sha
  sz="$(stat -f%z "${path}.part" 2>/dev/null || stat -c%s "${path}.part")"
  sha="$(shasum -a 256 "${path}.part" | awk '{print $1}')"
  if [[ "$sz" != "$exp_bytes" || "$sha" != "$exp_sha" ]]; then
    rm -f "${path}.part"
    echo "ERROR: SHA-256 or byte mismatch for $fname (got $sz / $sha)" >&2
    exit 1
  fi
  mv "${path}.part" "$path"
}

stage_bench_bundle() {
  local dst_dir="$1"
  rm -rf "$dst_dir"
  mkdir -p "$dst_dir/stages"
  ensure_pinned_pack "$p110_src" "psionic-parakeet-tdt-110m-q8.pq8" "$PARAKEET_110M_BYTES" "$PARAKEET_110M_SHA"
  ensure_pinned_pack "$nem_src" "psionic-nemotron-streaming-en-q8.pq8" "$NEMOTRON_Q8_BYTES" "$NEMOTRON_Q8_SHA"
  [[ -f "$clip5s_src" ]] || { echo "ERROR: Missing 5s English fixture $clip5s_src" >&2; exit 1; }
  [[ -f "$stages_tar" ]] || { echo "ERROR: Missing 13-case reference archive $stages_tar" >&2; exit 1; }

  cp -c "$p110_src" "$dst_dir/psionic-parakeet-tdt-110m-q8.pq8" 2>/dev/null || cp "$p110_src" "$dst_dir/psionic-parakeet-tdt-110m-q8.pq8"
  cp -c "$nem_src" "$dst_dir/psionic-nemotron-streaming-en-q8.pq8" 2>/dev/null || cp "$nem_src" "$dst_dir/psionic-nemotron-streaming-en-q8.pq8"
  cp "$clip5s_src" "$dst_dir/6930-75918-0002.pcm"

  local tmp_extract
  tmp_extract="$(mktemp -d "${TMPDIR:-/tmp}/psionic-nem-stages.XXXXXX")"
  tar -xzf "$stages_tar" -C "$tmp_extract"
  for c in \
    original/6930-75918-0000 \
    original/6930-75918-0002 \
    original/6930-75918-0006 \
    original/6930-75918-0011 \
    expanded/clean-78 \
    expanded/clean-137 \
    expanded/other-0 \
    expanded/other-135 \
    expanded/clean-55 \
    expanded/clean-180 \
    expanded/long \
    expanded/silence-1s \
    expanded/noise-1s
  do
    mkdir -p "$dst_dir/stages/$c"
    cp "$tmp_extract/$c/features.f32" "$dst_dir/stages/$c/features.f32"
    cp "$tmp_extract/$c/result.json" "$dst_dir/stages/$c/result.json"
  done
  rm -rf "$tmp_extract"
}

mode="${1:---ios-device}"
target_id="${2:-}"

case "$mode" in
  --ios-device)
    device_id="${target_id:-328CFB16-95E2-5759-ADB0-3B7A21EEBB55}"
    xcode_dest_id="$device_id"
    # Resolve hardware UDID for xcodebuild if a CoreDevice UUID was passed
    udid_probe="$(xcrun devicectl list devices --columns Identifier --columns UDID 2>/dev/null | awk -v id="$device_id" '$0 ~ id {print $NF}' | head -n 1 || true)"
    if [[ -z "$udid_probe" ]]; then
      udid_probe="$(xcodebuild -project "$ios_dir/PsionicMobile.xcodeproj" -scheme PsionicMobileTests -showdestinations 2>/dev/null | sed -n 's/.*platform:iOS, arch:arm64, id:\([^, ]*\).*/\1/p' | head -n 1 || true)"
    fi
    if [[ -n "$udid_probe" && "$device_id" == *-* && "${#device_id}" -eq 36 ]]; then
      xcode_dest_id="$udid_probe"
    fi

    stage_dir="$(mktemp -d "${TMPDIR:-/tmp}/psionic-ios-voice-bench.XXXXXX")"
    build_device_dir="${PSIONIC_IOS_DERIVED_DATA:-$(mktemp -d "${TMPDIR:-/tmp}/psionic-ios-build-device.XXXXXX")}"
    cleanup_ios_device() {
      rm -rf "$stage_dir"
      if [[ -z "${PSIONIC_IOS_DERIVED_DATA:-}" ]]; then
        rm -rf "$build_device_dir"
      fi
    }
    trap cleanup_ios_device EXIT
    echo "==> [1/5] Staging verified .pq8 packs + 5s clip + 13 Nemotron reference cases..."
    stage_bench_bundle "$stage_dir/voice-bench"

    if [[ ! -d "$ios_dir/PsionicMobile.xcodeproj" || ! -f "$ios_dir/Generated/parakeet-metal-source.h" ]]; then
      echo "==> [2/5] Generating Coax C11 / Metal sources & PsionicMobile.xcodeproj..."
      "$ios_dir/build.sh"
    fi

    echo "==> [3/5] Building & code-signing PsionicMobile + PsionicMobileTests for physical iphoneos arm64..."
    mkdir -p "$build_device_dir"
    empty_ent="$build_device_dir/Empty.entitlements"
    cat > "$empty_ent" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict/>
</plist>
EOF
    timeout 600 xcodebuild build-for-testing \
      -project "$ios_dir/PsionicMobile.xcodeproj" \
      -scheme PsionicMobileTests \
      -destination "generic/platform=iOS" \
      -derivedDataPath "$build_device_dir" \
      PSIONIC_APP_ENTITLEMENTS="$empty_ent" \
      PSIONIC_NOTIFY_EXT_ENTITLEMENTS="$empty_ent" \
      PSIONIC_SHARE_EXT_ENTITLEMENTS="$empty_ent" \
      PSIONIC_LIVE_ACTIVITY_ENTITLEMENTS="$empty_ent"

    dev_app="$build_device_dir/Build/Products/Debug-iphoneos/PsionicMobile.app"
    if [[ -d "$dev_app/PlugIns" ]]; then
      for appex in "$dev_app/PlugIns"/*.appex; do
        [[ -d "$appex" ]] || continue
        ext_name="$(basename "$appex" .appex)"
        ext_bin="$appex/$ext_name"
        if [[ -f "$ext_bin" ]] && nm "$ext_bin" | grep -Eq 'pmc_zealot|pmc_zg_metal|zgp_|fe_zealot|pmc_dragoon|dq8_validate|pmc_qwen3|pmc_voice|psionic_whisper|pk_pq8|psionic_parakeet|psionic_incremental|vdf_|dcl_|vmp_|vcmd_|vcp_'; then
          echo "ERROR: Forbidden Zealot/Voice symbol linked into iphoneos app extension $ext_name!" >&2
          exit 1
        fi
      done
    fi
    echo "==> [4/5] Installing host app & copying voice-bench bundle into appDataContainer..."
    timeout 120 xcrun devicectl device install app --device "$device_id" "$dev_app"
    timeout 240 xcrun devicectl device copy to \
      --device "$device_id" \
      --domain-type appDataContainer \
      --domain-identifier com.openagents.psioniccode \
      --source "$stage_dir/voice-bench" \
      --destination Documents/voice-bench \
      --remove-existing-content true

    echo "==> [5/5] Executing physical iPhone Metal Wave V2 + Wave V4 benchmark..."
    timeout 300 xcodebuild test-without-building \
      -project "$ios_dir/PsionicMobile.xcodeproj" \
      -scheme PsionicMobileTests \
      -destination "id=$xcode_dest_id" \
      -derivedDataPath "$build_device_dir" \
      PSIONIC_APP_ENTITLEMENTS="$empty_ent" \
      PSIONIC_NOTIFY_EXT_ENTITLEMENTS="$empty_ent" \
      PSIONIC_SHARE_EXT_ENTITLEMENTS="$empty_ent" \
      PSIONIC_LIVE_ACTIVITY_ENTITLEMENTS="$empty_ent" \
      -only-testing:PsionicMobileTests/VoiceWavesV2ToV4Tests/testPhysicalHardwareWaveV2AndWaveV4MetalLatencyLeakAndNemotron13CaseParity

    out_receipt="$receipts_dir/physical-voice-bench-ios-device.json"
    timeout 60 xcrun devicectl device copy from \
      --device "$device_id" \
      --domain-type appDataContainer \
      --domain-identifier com.openagents.psioniccode \
      --source Documents/voice-bench-receipt.json \
      --destination "$out_receipt"
    echo "PHYSICAL_IOS_BENCH_RECEIPT=$out_receipt"
    ;;

  --ios-sim)
    sim_id="${target_id:-booted}"
    if [[ "$sim_id" == "booted" ]]; then
      sim_id="$(xcrun simctl list devices booted | grep -Eo '[0-9A-F]{8}-([0-9A-F]{4}-){3}[0-9A-F]{12}' | head -n 1 || true)"
      if [[ -z "$sim_id" ]]; then
        sim_id="$(xcrun simctl list devices available | grep -E 'iPhone 1[67]' | grep -Eo '[0-9A-F]{8}-([0-9A-F]{4}-){3}[0-9A-F]{12}' | head -n 1)"
      fi
    fi
    xcrun simctl boot "$sim_id" 2>/dev/null || true
    xcrun simctl bootstatus "$sim_id" -b
    stage_dir="$(mktemp -d "${TMPDIR:-/tmp}/psionic-sim-voice-bench.XXXXXX")"
    trap 'rm -rf "$stage_dir"' EXIT
    echo "==> [1/4] Staging verified .pq8 packs + 5s clip + 13 Nemotron reference cases..."
    stage_bench_bundle "$stage_dir/voice-bench"

    if [[ ! -d "$ios_dir/PsionicMobile.xcodeproj" || ! -f "$ios_dir/Generated/parakeet-metal-source.h" ]]; then
      echo "==> [2/4] Building PsionicMobile Simulator target..."
      "$ios_dir/build.sh"
    fi

    echo "==> [3/4] Installing PsionicMobile.app on Simulator ($sim_id) & staging Documents/voice-bench..."
    xcrun simctl install "$sim_id" "$ios_dir/build/Build/Products/Debug-iphonesimulator/PsionicMobile.app"
    data_container="$(xcrun simctl get_app_container "$sim_id" com.openagents.psioniccode data)"
    rm -rf "$data_container/Documents/voice-bench" "$data_container/Documents/voice-bench-receipt.json"
    mkdir -p "$data_container/Documents"
    cp -c -R "$stage_dir/voice-bench" "$data_container/Documents/voice-bench" 2>/dev/null || cp -R "$stage_dir/voice-bench" "$data_container/Documents/voice-bench"

    echo "==> [4/4] Running Wave V2 + Wave V4 Metal .pq8 benchmark on Simulator ($sim_id)..."
    timeout 300 xcodebuild test \
      -project "$ios_dir/PsionicMobile.xcodeproj" \
      -scheme PsionicMobileTests \
      -destination "platform=iOS Simulator,id=$sim_id" \
      -derivedDataPath "$ios_dir/build" \
      CODE_SIGNING_ALLOWED=NO \
      -only-testing:PsionicMobileTests/VoiceWavesV2ToV4Tests

    data_container="$(xcrun simctl get_app_container "$sim_id" com.openagents.psioniccode data)"
    out_receipt="$receipts_dir/sim-voice-bench-harness-verify.json"
    cp "$data_container/Documents/voice-bench-receipt.json" "$out_receipt"
    echo "SIM_VOICE_BENCH_RECEIPT=$out_receipt"
    ;;

  --android)
    adb_bin="${ADB:-adb}"
    if ! command -v "$adb_bin" >/dev/null 2>&1 && [[ -x "$HOME/Library/Android/sdk/platform-tools/adb" ]]; then
      adb_bin="$HOME/Library/Android/sdk/platform-tools/adb"
    fi
    adb_args=()
    [[ -n "$target_id" ]] && adb_args=(-s "$target_id")

    ensure_pinned_pack "$p110_src" "psionic-parakeet-tdt-110m-q8.pq8" "$PARAKEET_110M_BYTES" "$PARAKEET_110M_SHA"
    ensure_pinned_pack "$nem_src" "psionic-nemotron-streaming-en-q8.pq8" "$NEMOTRON_Q8_BYTES" "$NEMOTRON_Q8_SHA"

    echo "==> [1/3] Pushing pinned .pq8 packs + 5s English clip to Android device..."
    timeout 180 "$adb_bin" "${adb_args[@]}" push "$p110_src" /data/local/tmp/psionic-parakeet-tdt-110m-q8.pq8
    timeout 300 "$adb_bin" "${adb_args[@]}" push "$nem_src" /data/local/tmp/psionic-nemotron-streaming-en-q8.pq8
    timeout 30 "$adb_bin" "${adb_args[@]}" push "$clip5s_src" /data/local/tmp/6930-75918-0002.pcm

    echo "==> [2/3] Building & installing PsionicMobile Android debug + androidTest APKs..."
    (cd "$app_dir/android" && ./build.sh && ./gradlew installDebug installDebugAndroidTest)

    echo "==> [3/3] Running physicalHardwareLatencyMemoryAndNemotronStreamingBenchmark..."
    timeout 300 "$adb_bin" "${adb_args[@]}" shell am instrument -w \
      -e class com.openagents.psioniccode.VoiceWavesV2ToV4InstrumentedTest#physicalHardwareLatencyMemoryAndNemotronStreamingBenchmark \
      -e requirePhysicalBench true \
      com.openagents.psioniccode.test/androidx.test.runner.AndroidJUnitRunner

    out_receipt="$receipts_dir/physical-voice-bench-android.json"
    timeout 30 "$adb_bin" "${adb_args[@]}" pull \
      /sdcard/Android/data/com.openagents.psioniccode/files/voice-shots/android-physical-voice-bench.json \
      "$out_receipt"
    echo "PHYSICAL_ANDROID_BENCH_RECEIPT=$out_receipt"
    ;;

  *)
    echo "Usage: $0 [--ios-device [ID] | --ios-sim [UDID] | --android [SERIAL]]" >&2
    exit 2
    ;;
esac
