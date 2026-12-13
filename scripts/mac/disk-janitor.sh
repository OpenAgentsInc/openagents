#!/usr/bin/env bash
# Firm reason: 5 (launchd runs this every 10 minutes to prevent macOS APFS swap exhaustion; must execute directly over POSIX sh/git/df without compiling binaries)
# disk-janitor: keeps a Mac shared by many coding agents from filling its APFS
# volume (/System/Volumes/Data) and triggering XNU swap exhaustion (openagents#14688).
#
# Usage:
#   scripts/mac/disk-janitor.sh [--now] [--dry-run] [--low] [--install]
set -uo pipefail

label="com.openagents.disk-janitor"
H=${JANITOR_HOME:-$HOME}
OA=$H/.openagents

if [ "${1:-}" = "--install" ]; then
  mkdir -p "$OA/bin" "$OA/logs"
  cp "$0" "$OA/bin/disk-janitor" && chmod 755 "$OA/bin/disk-janitor"
  plist="$H/Library/LaunchAgents/$label.plist"
  cat >"$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$OA/bin/disk-janitor</string></array>
  <key>StartInterval</key><integer>600</integer>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>Nice</key><integer>10</integer>
  <key>StandardOutPath</key><string>$OA/logs/disk-janitor.launchd.log</string>
  <key>StandardErrorPath</key><string>$OA/logs/disk-janitor.launchd.log</string>
</dict></plist>
EOF
  launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$plist"
  echo "disk-janitor: installed to $OA/bin/disk-janitor (runs every 10m)"
  exit 0
fi

LOW_GB=${JANITOR_LOW_GB:-150}
EMERGENCY_GB=${JANITOR_EMERGENCY_GB:-80}
EVERY_MIN=${JANITOR_EVERY_MIN:-60}
TARGET_IDLE_HOURS=${JANITOR_TARGET_IDLE_HOURS:-12}
DEPS_DAYS=${JANITOR_DEPS_DAYS:-2}
WORKTREE_IDLE_HOURS=${JANITOR_WORKTREE_IDLE_HOURS:-24}
SCRATCH_DAYS=${JANITOR_SCRATCH_DAYS:-2}
EXPORT_CAP_MB=${JANITOR_EXPORT_CAP_MB:-2048}
LOG=${JANITOR_LOG:-$OA/logs/disk-janitor.log}
KEEP_FILE=${JANITOR_KEEP_FILE:-$OA/disk-janitor.keep}
OFF_FILE=$OA/disk-janitor.off
STAMP=$OA/logs/disk-janitor.last
EXTRA_REPOS=${JANITOR_REPOS:-}
FREE_GB_OVERRIDE=${JANITOR_FREE_GB:-}

DRY=0
NOW=0
FORCE_LOW=0
for arg in "$@"; do
  case $arg in
    --dry-run) DRY=1 ;;
    --now) NOW=1 ;;
    --low) FORCE_LOW=1 ;;
    *)
      echo "disk-janitor: unknown argument $arg" >&2
      exit 2
      ;;
  esac
done

mkdir -p "$(dirname "$LOG")" "$OA/locks"
[ -e "$OFF_FILE" ] && exit 0

log() { printf '%s %s\n' "$(date '+%Y-%m-%dT%H:%M:%S')" "$*" >>"$LOG"; }

free_gb() {
  if [ -n "$FREE_GB_OVERRIDE" ]; then
    echo "$FREE_GB_OVERRIDE"
    return
  fi
  local vol="$H"
  [ -d /System/Volumes/Data ] && vol="/System/Volumes/Data"
  df -k "$vol" | awk 'NR==2 {printf "%d", $4/1048576}'
}

LOCK=$OA/locks/disk-janitor.lock
if ! mkdir "$LOCK" 2>/dev/null; then
  holder=$(cat "$LOCK/pid" 2>/dev/null || true)
  if [ -n "$holder" ] && kill -0 "$holder" 2>/dev/null; then
    exit 0
  fi
  rm -rf "$LOCK"
  mkdir "$LOCK" 2>/dev/null || exit 0
fi
echo $$ >"$LOCK/pid"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/disk-janitor.XXXXXX")
trap 'rm -rf "$LOCK" "$WORK"' EXIT

FREE_START=$(free_gb)
LOW=0
EMERGENCY=0
{ [ "$FORCE_LOW" = 1 ] || [ "$FREE_START" -lt "$LOW_GB" ]; } && LOW=1
[ "$FREE_START" -lt "$EMERGENCY_GB" ] && EMERGENCY=1

if [ "$NOW" = 0 ] && [ "$LOW" = 0 ] && [ -e "$STAMP" ] &&
  [ -z "$(find "$STAMP" -mmin +"$EVERY_MIN" 2>/dev/null)" ]; then
  exit 0
fi

if [ "$EMERGENCY" = 1 ]; then
  [ "$TARGET_IDLE_HOURS" -gt 1 ] && TARGET_IDLE_HOURS=1
  [ "$WORKTREE_IDLE_HOURS" -gt 4 ] && WORKTREE_IDLE_HOURS=4
  [ "$SCRATCH_DAYS" -gt 1 ] && SCRATCH_DAYS=1
elif [ "$LOW" = 1 ]; then
  [ "$TARGET_IDLE_HOURS" -gt 3 ] && TARGET_IDLE_HOURS=3
  [ "$WORKTREE_IDLE_HOURS" -gt 12 ] && WORKTREE_IDLE_HOURS=12
fi

log "start free=${FREE_START}GB low=$LOW emergency=$EMERGENCY dry=$DRY"
FREED_KB=0

ps -axww -o pid=,command= 2>/dev/null | awk -v me=$$ '$1 != me {$1=""; print}' >"$WORK/ps"
if [ -n "${JANITOR_LSOF_FILE:-}" ]; then
  cp "$JANITOR_LSOF_FILE" "$WORK/lsof"
else
  lsof -nP -w -Fn 2>/dev/null | sed -n 's/^n//p' | grep -E "^$H/|^/private/tmp/|^/tmp/" | sort -u >"$WORK/lsof"
fi

in_use() {
  local p=$1
  grep -qF -- "$p" "$WORK/ps" && return 0
  grep -qE -- "^$(printf '%s' "$p" | sed 's/[][\.*^$+?(){}|]/\\&/g')(/|$)" "$WORK/lsof" && return 0
  return 1
}

kept_by_file() {
  local p=$1 line
  [ -f "$KEEP_FILE" ] || return 1
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%%#*}
    line=$(printf '%s' "$line" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
    [ -z "$line" ] && continue
    line=${line/#\~/$H}
    case $p/ in "$line"/*) return 0 ;; esac
    case $line/ in "$p"/*) return 0 ;; esac
  done <"$KEEP_FILE"
  return 1
}

protected() {
  case $1/ in
    "$H"/ | "$OA"/ | "$H/work"/ | "$H/code"/) return 0 ;;
    "$H/work/.secrets"/* | "$H/.codex"/* | "$H/work/android-apks"/*) return 0 ;;
    */sessions/*.atif.json/) return 0 ;;
  esac
  kept_by_file "$1"
}

recent() {
  [ -n "$(find "$1" -maxdepth "${3:-3}" -mmin -"$2" -print -quit 2>/dev/null)" ]
}

remove() {
  local kind=$1 path=$2 kb
  protected "$path" && {
    log "keep $kind $path (protected)"
    return 1
  }
  kb=$(du -sk "$path" 2>/dev/null | awk '{print $1}')
  kb=${kb:-0}
  if [ "$DRY" = 1 ]; then
    log "would-remove $kind ${kb}KB $path"
  else
    rm -rf "$path" && log "removed $kind ${kb}KB $path"
  fi
  FREED_KB=$((FREED_KB + kb))
}

# git_saved DIR: nothing uncommitted (ignoring submodule checkout drift and
# benign build/Spotlight noise) and every commit on HEAD is either reachable on
# a remote or patch-equivalent ('-' in git cherry origin/main HEAD).
git_saved() {
  local dir=$1 status ahead unmerged
  status=$(GIT_OPTIONAL_LOCKS=0 git -C "$dir" status --porcelain --ignore-submodules=all --untracked-files=normal 2>/dev/null \
    | grep -vE '^\?\? (.*/)?(\.metadata_never_index|build/|coax/bin/?|node_modules/|\.DS_Store)$' || true) || return 1
  [ -n "$status" ] && return 1
  ahead=$(git -C "$dir" log --oneline -1 HEAD --not --remotes 2>/dev/null) || return 1
  if [ -n "$ahead" ]; then
    if git -C "$dir" rev-parse --verify -q origin/main >/dev/null 2>&1; then
      unmerged=$(git -C "$dir" cherry origin/main HEAD 2>/dev/null | grep '^+' || true)
      [ -n "$unmerged" ] && return 1
    else
      return 1
    fi
  fi
  return 0
}

# --- 1. git worktrees (openagents, psionic, .claude/worktrees, ~/.openagents/worktrees) ---
repos=()
add_repo() {
  local common top r
  common=$(git -C "$1" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || return
  top=$(dirname "$common")
  [ "$(basename "$common")" = ".git" ] || return
  for r in "${repos[@]:-}"; do [ "$r" = "$top" ] && return; done
  repos+=("$top")
}
for r in "$H/work/openagents" "$H/work/psionic" "$H/code/openagents" "$H/code/psionic" $EXTRA_REPOS; do
  [ -d "$r" ] && add_repo "$r"
done
for d in "$H"/work/* "$H"/code/*; do
  [ -f "$d/.git" ] && add_repo "$d"
done

for repo in "${repos[@]:-}"; do
  [ -n "$repo" ] || continue
  # Unlock ghost worktrees whose checkout folder is already gone so git worktree prune cleans them.
  for lk in "$repo"/.git/worktrees/*/locked; do
    [ -f "$lk" ] || continue
    gd_file="$(dirname "$lk")/gitdir"
    if [ -f "$gd_file" ]; then
      wt_target=$(dirname "$(cat "$gd_file" 2>/dev/null || true)")
      if [ ! -d "$wt_target" ]; then
        [ "$DRY" = 1 ] || rm -f "$lk"
      fi
    fi
  done

  git -C "$repo" worktree list --porcelain 2>/dev/null | awk '
    /^worktree / {if (path != "") print path "\t" flags; path = substr($0, 10); flags = ""}
    /^locked/ {flags = flags "locked "}
    /^prunable/ {flags = flags "prunable "}
    END {if (path != "") print path "\t" flags}
  ' | tail -n +2 >"$WORK/worktrees"

  while IFS=$'\t' read -r wt flags; do
    [ -d "$wt" ] || continue
    case $flags in *locked*) [ "$EMERGENCY" = 1 ] || continue ;; esac
    protected "$wt" && continue
    in_use "$wt" && continue
    gitdir=$(git -C "$wt" rev-parse --path-format=absolute --git-dir 2>/dev/null) || continue
    mins=$((WORKTREE_IDLE_HOURS * 60))
    if [ "$mins" -gt 0 ]; then
      recent "$wt" "$mins" 2 && continue
      [ -n "$(find "$gitdir" -maxdepth 1 \( -name HEAD -o -name index \) -mmin -"$mins" 2>/dev/null)" ] && continue
    fi
    git_saved "$wt" || {
      log "keep worktree $wt (unsaved work)"
      continue
    }
    kb=$(du -sk "$wt" 2>/dev/null | awk '{print $1}')
    if [ "$DRY" = 1 ]; then
      log "would-remove worktree ${kb:-0}KB $wt"
    else
      rm -f "$gitdir/locked" 2>/dev/null || true
      (git -C "$repo" worktree remove --force "$wt" 2>>"$LOG" || rm -rf "$wt") && log "removed worktree ${kb:-0}KB $wt"
    fi
    FREED_KB=$((FREED_KB + ${kb:-0}))
  done <"$WORK/worktrees"
  [ "$DRY" = 1 ] || git -C "$repo" worktree prune 2>/dev/null
done

# --- 2. exports, traces, and low-disk caches ------------------------------
for dir in "$OA/exports" "$OA/traces"; do
  [ -d "$dir" ] || continue
  mb=$(du -sm "$dir" 2>/dev/null | awk '{print $1}')
  [ "${mb:-0}" -gt "$EXPORT_CAP_MB" ] || continue
  while IFS= read -r f; do
    remove export "$f"
  done < <(find "$dir" -type f -mtime +7 ! -name '*.atif.json' 2>/dev/null)
done

if [ "$LOW" = 1 ]; then
  dd=$H/Library/Developer/Xcode/DerivedData
  if [ -d "$dd" ]; then
    while IFS= read -r d; do
      in_use "$d" || remove derived-data "$d"
    done < <(find "$dd" -mindepth 1 -maxdepth 1 -type d -mtime +3 2>/dev/null)
  fi
  for f in /cores/core.*; do
    [ -f "$f" ] && [ -O "$f" ] && remove core-dump "$f"
  done
fi

[ "$DRY" = 1 ] || touch "$STAMP"
log "done freed~$((FREED_KB / 1048576))GB free=$(free_gb)GB"
exit 0
