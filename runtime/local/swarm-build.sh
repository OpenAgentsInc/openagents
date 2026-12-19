#!/usr/bin/env bash
# Firm reason: 5 (thin build wrapper compiling runtime/local/torrent-swarm-agent.coax to native or cross-compiled Linux openagents-swarm binary)
# Usage:
#   runtime/local/swarm-build.sh [OUT_DIR]
#   OA_SWARM_TARGET=linux-x64|linux-arm64 runtime/local/swarm-build.sh [OUT_DIR]
# Produces:
#   <OUT_DIR>/openagents-swarm (defaults to runtime/local/build/openagents-swarm)
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
p="$repo/vendor/coax/coax/platform"
out_dir="${1:-$here/build}"
coax="${COAX:-$repo/vendor/coax/coax/bin/coax}"
target="${OA_SWARM_TARGET:-}"
cache="${COAX_TOOL_CACHE:-$HOME/.cache/coax-tools}"

if [[ "$coax" != "skip" && ! -x "$coax" ]]; then
  COAX_MUTATION=0 "$repo/vendor/coax/coax/build.sh"
fi

use_linux_glibc_compat=0
if [[ "$target" == "linux-x64" || "$target" == "linux-arm64" ]]; then
  command -v zig >/dev/null 2>&1 || {
    echo "swarm-build.sh: zig is required to cross-compile OA_SWARM_TARGET=$target" >&2
    exit 1
  }
  if [[ "$target" == "linux-x64" ]]; then
    zig_triple="x86_64-linux-gnu.2.34"
    deb_arch="amd64"
    multi="x86_64-linux-gnu"
  else
    zig_triple="aarch64-linux-gnu.2.34"
    deb_arch="arm64"
    multi="aarch64-linux-gnu"
  fi
  sroot="${OA_LINUX_OPENSSL_SYSROOT:-$cache/openssl3-sysroot-$deb_arch}"
  if [[ ! -f "$sroot/usr/include/openssl/ssl.h" || ! -e "$sroot/usr/lib/$multi/libssl.so.3" ]]; then
    mkdir -p "$sroot"
    dl_tmp="$(mktemp -d)"
    base_url="https://deb.debian.org/debian/pool/main/o/openssl"
    idx="$(curl -fsSL "$base_url/")"
    ssl3="$(printf '%s\n' "$idx" | grep -oE "libssl3_3\.0\.[0-9]+-[0-9a-zA-Z.~+-]+_${deb_arch}\.deb" | sort -Vu | tail -n 1)"
    dev="$(printf '%s\n' "$idx" | grep -oE "libssl-dev_3\.0\.[0-9]+-[0-9a-zA-Z.~+-]+_${deb_arch}\.deb" | sort -Vu | tail -n 1)"
    for deb in "$ssl3" "$dev"; do
      curl -fsSL "$base_url/$deb" -o "$dl_tmp/$deb"
      (cd "$sroot" && ar x "$dl_tmp/$deb" && tar -xf data.tar.* && rm -f debian-binary control.tar.* data.tar.*)
    done
    rm -rf "$dl_tmp"
  fi
  cc=(zig cc -target "$zig_triple" -s -D_DEFAULT_SOURCE)
  libs=(-lpthread)
  CXTLS_CFLAGS="-I$sroot/usr/include -I$sroot/usr/include/$multi"
  CXTLS_LIBS="-L$sroot/usr/lib/$multi -lssl -lcrypto"
elif [[ "$(uname -s)" == Darwin ]]; then
  cc=(/usr/bin/clang -D_DARWIN_C_SOURCE)
  libs=(-framework Security -framework CoreFoundation)
  # shellcheck source=/dev/null
  . "$p/tls-env.sh"
else
  cc=("${CC:-gcc}" -D_DEFAULT_SOURCE)
  libs=(-lpthread)
  if [[ "$(uname -s)" == Linux ]]; then
    use_linux_glibc_compat=1
    libs+=(-Wl,--wrap=fmod -Wl,--wrap=fmodf -Wl,--wrap=hypot -Wl,--wrap=hypotf)
  fi
  # shellcheck source=/dev/null
  . "$p/tls-env.sh"
fi

units=(
  "$here/swarm-native.c"
  "$p/tool-native.c"
  "$p/process-native.c"
  "$p/store-file-native.c"
  "$p/read-file-native.c"
  "$p/file-io-native.c"
  "$p/socket-native.c"
  "$p/sha256-fast.c"
  "$p/entropy-native.c"
  "$p/entropy-foreign.c"
  "$p/agent-signer-none.c"
  "$p/tls-native.c"
)

mkdir -p "$out_dir"
bin_out="$out_dir/openagents-swarm"
key=""

if [[ "$coax" != "skip" && "$cache" != 0 ]] && loads="$(cd "$repo" && COAX="$coax" vendor/coax/coax/web/tool.sh wasm-size sources runtime/local/torrent-swarm-agent.coax 2>/dev/null)" && [[ -n "$loads" ]]; then
  # shellcheck disable=SC2086
  key="$({
    echo openagents-swarm-3
    echo "target=${target:-native}"
    shasum -a 256 < "$coax"
    (cd "$repo" && shasum -a 256 $loads) || echo unreadable "$RANDOM$RANDOM"
    shasum -a 256 "$here/swarm-native.c" "$here/swarm-native.h" "$here/linux-glibc-compat.c" "$p"/*.c "$p"/*.h "$p"/*.inc "$p/tls-env.sh" | sed "s|  $repo/|  |"
    "${cc[0]}" --version
    uname -sm
    printf '%s\n' "${cc[@]}" "${libs[@]}" "$CXTLS_CFLAGS" "$CXTLS_LIBS"
  } 2>/dev/null | shasum -a 256 | cut -c1-64)"
fi

if [[ -n "$key" && -x "$cache/swarm-$key" ]] && cp "$cache/swarm-$key" "$bin_out.tmp.$$" 2>/dev/null; then
  chmod +x "$bin_out.tmp.$$"
  mv -f "$bin_out.tmp.$$" "$bin_out"
  echo "$bin_out"
  exit 0
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

if [[ "$coax" == "skip" ]]; then
  [[ -s "$out_dir/obj/entropy.c" && -s "$out_dir/obj/entropy-policy.h" && -s "$out_dir/obj/swarm.c" ]] || {
    echo "swarm-build.sh: COAX=skip requires pre-emitted $out_dir/obj/{entropy.c,entropy-policy.h,swarm.c}" >&2
    exit 1
  }
  cp "$out_dir/obj/entropy.c" "$out_dir/obj/entropy-policy.h" "$out_dir/obj/swarm.c" "$work/"
else
  "$coax" c "$repo/vendor/coax/coax/lib/crypto/entropy.coax" --library --header "$work/entropy-policy.h" > "$work/entropy.c"
  (cd "$repo" && "$coax" c runtime/local/torrent-swarm-agent.coax --library --run-steps 250000000) > "$work/swarm.c"
  if [[ "${EMIT_ONLY:-0}" == "1" ]]; then
    mkdir -p "$out_dir/obj"
    cp "$work/entropy.c" "$work/entropy-policy.h" "$work/swarm.c" "$out_dir/obj/"
    echo "$out_dir/obj"
    exit 0
  fi
fi

compat_objs=()
if [[ "$use_linux_glibc_compat" == "1" ]]; then
  "${cc[0]}" -std=gnu17 -U_GNU_SOURCE -O2 -Wall -Wextra -c "$here/linux-glibc-compat.c" -o "$work/linux-glibc-compat.o"
  compat_objs+=("$work/linux-glibc-compat.o")
fi

# shellcheck disable=SC2086
"${cc[@]}" -std=c11 -O2 $CXTLS_CFLAGS -I"$work" -I"$p" -I"$here" \
  -o "$work/openagents-swarm" \
  "$work/swarm.c" "${units[@]}" "$work/entropy.c" "${compat_objs[@]}" \
  "${libs[@]}" $CXTLS_LIBS -lm

if [[ -n "$key" && "$cache" != 0 ]]; then
  mkdir -p "$cache" 2>/dev/null || true
  cp "$work/openagents-swarm" "$cache/swarm-$key.$$" 2>/dev/null && mv -f "$cache/swarm-$key.$$" "$cache/swarm-$key" 2>/dev/null || true
fi

cp "$work/openagents-swarm" "$bin_out.tmp.$$"
chmod +x "$bin_out.tmp.$$"
mv -f "$bin_out.tmp.$$" "$bin_out"
echo "$bin_out"
