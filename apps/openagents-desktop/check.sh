#!/usr/bin/env bash
# Firm reason: 5 (a thin wrapper around build.sh, account-check.sh and sign-check.sh; holds no logic)
# Verifies OpenAgents.app builds, account auth/NIP-98/push checks pass, code signing checks pass (#13785),
# and the Windows command-line rules hold (#13782).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
coax="${COAX:-$repo/coax/bin/coax}"
work="${CODER_BUILD:-$here/build}"
export BROWSER=/usr/bin/true
"$coax" test "$here/v1-bundle-policy.coax" --library
"$here/build.sh"
COAX="$coax" "$repo/coax/web/tool.sh" "$here/v1-bundle-check.coax" --platform macos --stage 2 "$work/OpenAgents.app"
"$here/tests/account-check.sh"
"$here/tests/sign-check.sh"
args_bin="$(mktemp -t oa-win-args)"
/usr/bin/clang -std=c11 -Wall -Wextra -Werror -I"$here/../../coax/platform" "$here/windows/args-test.c" -o "$args_bin"
"$args_bin"
rm -f "$args_bin"
local_bin="$(mktemp -t oa-local-models)"
xcrun -sdk macosx swiftc -O -swift-version 5 -suppress-warnings -parse-as-library -target arm64-apple-macos14.0 \
  "$here/LocalModels.swift" "$here/tests/local-models-check.swift" -framework CryptoKit -o "$local_bin"
"$local_bin"
rm -f "$local_bin"
title_bin="$(mktemp -t oa-title-gen)"
xcrun -sdk macosx swiftc -O -swift-version 5 -suppress-warnings -parse-as-library -target arm64-apple-macos14.0 \
  "$here/TitleGenerator.swift" "$here/tests/title-generator-check.swift" -o "$title_bin"
"$title_bin"
rm -f "$title_bin"
mcp_oauth_bin="$(mktemp -t oa-mcp-oauth)"
xcrun -sdk macosx swiftc -O -swift-version 5 -suppress-warnings -parse-as-library -target arm64-apple-macos14.0 \
  "$here/McpOAuthClient.swift" "$here/tests/mcp-oauth-check.swift" -framework CryptoKit -framework Security -o "$mcp_oauth_bin"
"$mcp_oauth_bin"
rm -f "$mcp_oauth_bin"
updater_bin="$(mktemp -t oa-updater-sync)"
xcrun -sdk macosx swiftc -O -swift-version 5 -suppress-warnings -parse-as-library -target arm64-apple-macos14.0 \
  -import-objc-header "$here/desktop-core-mac.h" \
  "$here/DesktopCore.swift" "$here/Updater.swift" "$here/tests/updater-sync-check.swift" \
  "$work/c/desktop-core.o" -framework CryptoKit -o "$updater_bin"
"$updater_bin"
rm -f "$updater_bin"
cloud_sync_bin="$(mktemp -t oa-cloud-chat-sync)"
xcrun -sdk macosx swiftc -O -swift-version 5 -suppress-warnings -parse-as-library -target arm64-apple-macos14.0 \
  -import-objc-header "$here/cloud-chat-wire-mac.h" \
  "$here/OfflineSyncOutbox.swift" "$here/CloudChatSync.swift" "$here/tests/cloud-chat-sync-check.swift" \
  "$work/c/cloud-chat-wire.o" -framework CryptoKit -o "$cloud_sync_bin"
"$cloud_sync_bin"
rm -f "$cloud_sync_bin"
convex_swift_dir="${OA_CONVEX_SWIFT_DIR:-}"
if [[ -z "$convex_swift_dir" || ! -f "$convex_swift_dir/libconvexmobile-rs.xcframework/macos-arm64/libconvexmobile.a" ]]; then
  if [[ -f "$HOME/work/projects/repos/convex/convex-swift/libconvexmobile-rs.xcframework/macos-arm64/libconvexmobile.a" ]]; then
    convex_swift_dir="$HOME/work/projects/repos/convex/convex-swift"
  else
    convex_swift_dir="$work/convex-swift"
  fi
fi
convex_sync_bin="$(mktemp -t oa-convex-desktop-sync)"
xcrun -sdk macosx swiftc -O -swift-version 5 -suppress-warnings -parse-as-library -target arm64-apple-macos14.0 \
  -I "$work/convex-build" -I "$convex_swift_dir/libconvexmobile-rs.xcframework/macos-arm64/Headers" \
  -import-objc-header "$here/cloud-chat-wire-mac.h" \
  "$here/OfflineSyncOutbox.swift" "$here/CloudChatSync.swift" "$here/ConvexDesktopSync.swift" \
  "$here/Account.swift" "$repo/apps/shared/host/apple/AppAuth.swift" "$repo/apps/shared/host/apple/DeviceKey.swift" "$repo/apps/shared/native/KitPasskey.swift" \
  "$here/tests/convex-desktop-sync-check.swift" \
  "$work/c/cloud-chat-wire.o" "$work/convex-build/ConvexMobile.o" "$work/convex-build/UniFFI.o" \
  "$convex_swift_dir/libconvexmobile-rs.xcframework/macos-arm64/libconvexmobile.a" \
  -framework AppKit -framework CryptoKit -framework Security -framework AuthenticationServices \
  -framework UserNotifications -framework SystemConfiguration -framework CoreFoundation \
  -Xlinker -dead_strip -Xlinker -w -o "$convex_sync_bin"
"$convex_sync_bin"
rm -f "$convex_sync_bin"
echo "openagents-desktop check: ok"
