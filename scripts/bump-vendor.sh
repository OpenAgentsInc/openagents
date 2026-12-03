#!/usr/bin/env bash
# Firm reason: 5 (thin git-submodule bump helper orchestrating git fetch/checkout and existing repo checkers)
# Updates a vendored submodule pin (vendor/coax or vendor/psionic), prints the
# upstream commit summary, and runs affected repo verification gates.
#
# Usage:
#   scripts/bump-vendor.sh coax [SHA|main] [--dry-run] [--no-check]
#   scripts/bump-vendor.sh psionic [SHA|main] [--dry-run] [--no-check]
#   scripts/bump-vendor.sh --help
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: scripts/bump-vendor.sh <coax|psionic> [SHA|main] [--dry-run] [--no-check]

Updates vendor/<name> to the requested upstream commit (default: origin/main),
prints the upstream commit summary since the previous pin, and runs affected
sanity checks (vendor/coax/coax/build.sh, tools-check, layer-check, wire-check, check-books.sh).

Options:
  --dry-run    Show target commit and upstream log without modifying the checkout
  --no-check   Skip post-bump verification checks
  -h, --help   Show this help text
EOF
}

if [[ $# -eq 0 || "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

name="$1"; shift
case "$name" in
  coax)    sub="vendor/coax" ;;
  psionic) sub="vendor/psionic" ;;
  *) echo "bump-vendor.sh: unknown vendor '$name' (expected coax or psionic)" >&2; exit 2 ;;
esac

target="origin/main"
dry_run=0
run_checks=1

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)  dry_run=1 ;;
    --no-check) run_checks=0 ;;
    -h|--help)  usage; exit 0 ;;
    -*)         echo "bump-vendor.sh: unknown flag '$1'" >&2; exit 2 ;;
    *)          target="$1" ;;
  esac
  shift
done

repo="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo"

if [[ ! -d "$sub/.git" && ! -f "$sub/.git" ]]; then
  echo "bump-vendor.sh: initializing submodule $sub..." >&2
  git submodule update --init "$sub"
fi

old_sha="$(git -C "$sub" rev-parse HEAD)"
git -C "$sub" fetch origin main --tags >/dev/null 2>&1 || git -C "$sub" fetch origin >/dev/null 2>&1

if [[ "$target" == "main" ]]; then
  target="origin/main"
fi
new_sha="$(git -C "$sub" rev-parse --verify "${target}^{commit}")"

echo "bump-vendor.sh: $sub $old_sha -> $new_sha"
if [[ "$old_sha" == "$new_sha" ]]; then
  echo "bump-vendor.sh: already at $new_sha"
else
  echo "Upstream commits:"
  git -C "$sub" log --oneline "${old_sha}..${new_sha}" | head -n 40
fi

if [[ "$dry_run" -eq 1 ]]; then
  echo "bump-vendor.sh: dry-run complete (no files modified)"
  exit 0
fi

git -C "$sub" checkout --quiet "$new_sha"

if [[ "$run_checks" -eq 1 ]]; then
  if [[ "$name" == "coax" ]]; then
    ./vendor/coax/coax/build.sh
  fi
  vendor/coax/coax/web/tool.sh tools-check
  vendor/coax/coax/web/tool.sh layer-check
  vendor/coax/coax/web/tool.sh wire-check
  bash scripts/check-books.sh --check
fi

echo "bump-vendor.sh: updated $sub to $new_sha (stage with: git add $sub)"
