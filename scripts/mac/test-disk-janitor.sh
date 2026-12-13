#!/usr/bin/env bash
# Firm reason: 5 (deterministic regression test for scripts/mac/disk-janitor.sh LaunchAgent script)
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd -P)"
w="$(mktemp -d "${TMPDIR:-/tmp}/disk-janitor-test.XXXXXX")"
trap 'rm -rf "$w"' EXIT

mkdir -p "$w/home/work" "$w/remote.git" "$w/empty-lsof"
: > "$w/lsof"
git init --bare -q "$w/remote.git"

repo="$w/home/work/openagents"
git init -q -b main "$repo"
git -C "$repo" config user.email "test@openagents.com"
git -C "$repo" config user.name "Test"
echo "root" > "$repo/README.md"
git -C "$repo" add README.md
git -C "$repo" commit -q -m "init"
git -C "$repo" remote add origin "$w/remote.git"
git -C "$repo" push -q -u origin main

# 1. Clean idle worktree with benign .metadata_never_index & build/ noise -> MUST BE REMOVED
wt_noise="$w/home/work/oa-noise"
git -C "$repo" worktree add -q --detach "$wt_noise" origin/main
mkdir -p "$wt_noise/build"
touch "$wt_noise/.metadata_never_index" "$wt_noise/build/out.o"

# 2. Squash/cherry-merged idle worktree -> MUST BE REMOVED
wt_cherry="$w/home/work/oa-cherry"
git -C "$repo" worktree add -q -b feat-cherry "$wt_cherry" origin/main
echo "feature" > "$wt_cherry/feat.txt"
git -C "$wt_cherry" add feat.txt
git -C "$wt_cherry" commit -q -m "add feat"
# Land equivalent patch on main and push to origin/main
git -C "$repo" cherry-pick -n feat-cherry
git -C "$repo" commit -q -m "squash land feat"
git -C "$repo" push -q origin main
git -C "$wt_cherry" fetch -q origin main

# 3. Worktree with real uncommitted tracked edit -> MUST BE KEPT
wt_dirty="$w/home/work/oa-dirty"
git -C "$repo" worktree add -q --detach "$wt_dirty" origin/main
echo "uncommitted edit" >> "$wt_dirty/README.md"

# 4. Worktree with unpushed unique commit -> MUST BE KEPT
wt_unpushed="$w/home/work/oa-unpushed"
git -C "$repo" worktree add -q -b feat-unpushed "$wt_unpushed" origin/main
echo "secret wip" > "$wt_unpushed/wip.txt"
git -C "$wt_unpushed" add wip.txt
git -C "$wt_unpushed" commit -q -m "wip"

JANITOR_HOME="$w/home" \
JANITOR_FREE_GB=60 \
JANITOR_WORKTREE_IDLE_HOURS=0 \
JANITOR_LSOF_FILE="$w/lsof" \
bash "$here/disk-janitor.sh" --now

[ ! -d "$wt_noise" ]    || { echo "FAIL: noise-only worktree was not removed"; exit 1; }
[ ! -d "$wt_cherry" ]   || { echo "FAIL: cherry-merged worktree was not removed"; exit 1; }
[ -d "$wt_dirty" ]      || { echo "FAIL: dirty worktree was wrongly removed"; exit 1; }
[ -d "$wt_unpushed" ]   || { echo "FAIL: unpushed worktree was wrongly removed"; exit 1; }

echo "test-disk-janitor.sh: every case passed"
