#!/usr/bin/env bash
# Firm reason: 5 (a thin wrapper: coax c, coax header and cc, with tls-env.sh's flags)
# Builds the Coax relay (R1) to OUT (default nostr/relay/bin/relay).
#   protocols/nostr/relay/build.sh [OUT] [--sanitize]     ASan+UBSan with --sanitize
# Links tls-native.c for --tls-cert/--tls-key (OpenSSL from Nix on Linux,
# through vendor/coax/coax/platform/tls-env.sh). -O2 with Coax's checked arithmetic (an
# overflow stops the relay rather than wrapping): replay re-verifies every
# stored signature at about 0.4 ms an event this way, against about 22 ms
# at -O1 with the reference verifier (chapter 35). --sanitize builds -O1.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd -P)"
root="$(cd "$here/../../.." && pwd -P)"
out="${1:-$here/bin/relay}"
. "$root/vendor/coax/coax/platform/tls-env.sh"
flags=(-std=c11 -O2 -g)
if [[ "${2:-}" == "--sanitize" ]]; then flags=(-std=c11 -O1 -g -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer); fi
mkdir -p "$(dirname "$out")"
work="$(mktemp -d "${TMPDIR:-/tmp}/coax-relay-build.XXXXXX")"
trap 'rm -rf "$work"' EXIT
"${COAX:-$root/vendor/coax/coax/bin/coax}" c "$here/relay.coax" > "$work/relay.c"
# relay.h: the #export_c entry (ry_main) and the store types the host allocates
"${COAX:-$root/vendor/coax/coax/bin/coax}" header "$here/relay.coax" -o "$work/relay.h"
cc "${flags[@]}" -Dmain=coax_relay_main -c "$work/relay.c" -o "$work/relay.o"
# shellcheck disable=SC2086
cc "${flags[@]}" -Wall -Wextra -Werror $CXTLS_CFLAGS -I"$root/vendor/coax/coax/platform" -I"$work" "$here/relay-host.c" "$root/vendor/coax/coax/platform/socket-server-native.c" \
  "$root/vendor/coax/coax/platform/store-file-native.c" "$root/vendor/coax/coax/platform/tls-native.c" "$root/vendor/coax/coax/platform/socket-native.c" \
  "$work/relay.o" $CXTLS_LIBS -lm -lpthread -o "$out"
echo "built $out"
