#!/usr/bin/env bash
# Firm reason: 5 (OS service manager glue: installs, inspects, and uninstalls macOS launchd LaunchAgent or Linux systemd user/system unit for native openagents-environment fleet daemon).
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: install-host-service.sh [install|uninstall|status] [options]

Options:
  --bin PATH            Path to openagents-host / coder-host binary (default: ~/.openagents/environment/bin/current/openagents-host)
  --port PORT           Tailscale direct port (default: 47109)
  --infer-port PORT     Tailscale authenticated inference gateway port (default: 47110)
  --with-psionic-cuda   Enable Tailscale-only Agent Q inference gateway on Linux CUDA host (#14390)
  --origin URL          OpenAgents control plane origin (e.g. https://openagents.com)
  --token TOKEN         Enrolled host Bearer token (written mode 600 to ~/.openagents/environment/fleet.json)
  --workspace DIR       Admitted NIP-WS workspace root (repeatable or comma-separated)
  --label NAME          Display label for this enrolled computer (default: hostname)
  --os macos|linux      Override OS target (useful with --dry-run)
  --mode user|system    Linux systemd unit scope (default: user)
  --dry-run             Print generated OS service unit/plist without modifying system or loading services
  --skip-load           Write unit/plist without calling launchctl/systemctl
  -h, --help            Show this help
EOF
}

ACTION="install"
if [[ $# -gt 0 && "$1" != -* ]]; then
  ACTION="$1"
  shift
fi

ENV_DIR="${CODER_HOME:-$HOME}/.openagents/environment"
BIN="${OPENAGENTS_HOST_BIN:-$ENV_DIR/bin/current/openagents-host}"
PORT="${OPENAGENTS_TAILNET_PORT:-47109}"
INFER_PORT="${OA_INFER_PORT:-47110}"
WITH_PSIONIC_CUDA=0
ORIGIN="${OA_DESKTOP_ORIGIN:-}"
TOKEN="${OA_DESKTOP_TOKEN:-}"
LABEL="${OA_DESKTOP_LABEL:-$(hostname 2>/dev/null || echo openagents-host)}"
WORKSPACES="${OA_DESKTOP_WORKSPACES:-}"
TARGET_OS=""
SYSTEMD_MODE="user"
DRY_RUN=0
SKIP_LOAD="${OPENAGENTS_SKIP_LOAD:-0}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --bin) BIN="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --infer-port) INFER_PORT="$2"; shift 2 ;;
    --with-psionic-cuda) WITH_PSIONIC_CUDA=1; shift ;;
    --origin) ORIGIN="$2"; shift 2 ;;
    --token) TOKEN="$2"; shift 2 ;;
    --label) LABEL="$2"; shift 2 ;;
    --workspace|-w)
      if [[ -n "$WORKSPACES" ]]; then WORKSPACES="${WORKSPACES},$2"; else WORKSPACES="$2"; fi
      shift 2
      ;;
    --os) TARGET_OS="$2"; shift 2 ;;
    --mode) SYSTEMD_MODE="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --skip-load) SKIP_LOAD=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "install-host-service.sh: unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -z "$TARGET_OS" ]]; then
  case "$(uname -s)" in
    Darwin) TARGET_OS="macos" ;;
    Linux) TARGET_OS="linux" ;;
    *) echo "Unsupported OS for bash service installer: $(uname -s) (use install-host-service.ps1 on Windows)" >&2; exit 1 ;;
  esac
fi

LOG_DIR="${ENV_DIR}/logs"
SERVICE_USER="${USER:-$(id -un)}"

# Seed current slot from fallback binary if --bin points to current slot and it doesn't exist yet.
ensure_binary_or_dry() {
  if [[ "$DRY_RUN" == "1" ]]; then
    return 0
  fi
  if [[ ! -x "$BIN" ]]; then
    for cand in "$HOME/.openagents/bin/openagents-host" "$HOME/.openagents/bin/coder-host"; do
      if [[ -x "$cand" ]]; then
        mkdir -p "$ENV_DIR/bin/0.2.0"
        cp "$cand" "$ENV_DIR/bin/0.2.0/openagents-host"
        chmod 755 "$ENV_DIR/bin/0.2.0/openagents-host"
        printf '0.2.0\n' > "$ENV_DIR/bin/0.2.0/version"
        ln -sfn "0.2.0" "$ENV_DIR/bin/current"
        BIN="$ENV_DIR/bin/current/openagents-host"
        break
      fi
    done
  fi
  if [[ ! -x "$BIN" ]]; then
    echo "openagents-host binary not found or not executable at: $BIN" >&2
    exit 1
  fi
}

write_fleet_config_if_provided() {
  if [[ -z "$ORIGIN" && -z "$TOKEN" && -z "$WORKSPACES" ]]; then
    return 0
  fi
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "# [dry-run] Would persist fleet configuration to ${ENV_DIR}/fleet.json (mode 0600)"
    return 0
  fi
  mkdir -p "$ENV_DIR"
  chmod 700 "$ENV_DIR"
  local tmp="${ENV_DIR}/fleet.json.tmp.$$"
  umask 077
  {
    printf '{\n'
    printf '  "origin": "%s",\n' "${ORIGIN:-https://openagents.com}"
    printf '  "token": "%s",\n' "${TOKEN}"
    printf '  "label": "%s",\n' "${LABEL}"
    printf '  "workspaces": ['
    local first=1
    IFS=',' read -ra ws_arr <<< "${WORKSPACES:-$HOME}"
    for w in "${ws_arr[@]}"; do
      [[ -z "$w" ]] && continue
      if [[ "$first" == "0" ]]; then printf ', '; fi
      printf '"%s"' "$w"
      first=0
    done
    printf ']\n}\n'
  } > "$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "${ENV_DIR}/fleet.json"
}

emit_macos_plist() {
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.openagents.environment-host</string>
  <key>ProgramArguments</key>
  <array>
    <string>${BIN}</string>
    <string>supervise</string>
    <string>--no-relay</string>
    <string>--tailnet-listen</string>
    <string>--tailnet-port</string>
    <string>${PORT}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>2</integer>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${ENV_DIR}/bin/current:${HOME}/.openagents/bin:${HOME}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
    <key>OA_HOST_LOG_FILE</key>
    <string>${LOG_DIR}/host.log</string>
    <key>SSH_CONNECTION</key>
    <string>1</string>
  </dict>
  <key>StandardOutPath</key>
  <string>${LOG_DIR}/host.out.log</string>
  <key>StandardErrorPath</key>
  <string>${LOG_DIR}/host.err.log</string>
</dict>
</plist>
EOF
}

emit_linux_systemd() {
  local service_path="${ENV_DIR}/bin/current:${HOME}/.openagents/bin:${HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin"
  for extra in /run/wrappers/bin "${HOME}/.nix-profile/bin" "/etc/profiles/per-user/${SERVICE_USER}/bin" /nix/var/nix/profiles/default/bin /run/current-system/sw/bin; do
    if [[ -d "$extra" ]]; then service_path="${service_path}:${extra}"; fi
  done
  local wanted="default.target"
  local user_line=""
  if [[ "$SYSTEMD_MODE" == "system" ]]; then
    wanted="multi-user.target"
    user_line="User=${SERVICE_USER}"
  fi
  local infer_flags=""
  if [[ "$WITH_PSIONIC_CUDA" == "1" ]]; then
    infer_flags=" --infer-enable --infer-port ${INFER_PORT}"
  fi
  cat <<EOF
[Unit]
Description=OpenAgents Zero-VNC Fleet Environment Host Daemon
After=network-online.target tailscaled.service
Wants=network-online.target

[Service]
Type=simple
${user_line:+${user_line}
}ExecStart=${BIN} supervise --no-relay --tailnet-listen --tailnet-port ${PORT}${infer_flags}
Restart=always
RestartSec=2
Environment=PATH=${service_path}
Environment=OA_HOST_LOG_FILE=${LOG_DIR}/host.log
Environment=SSH_CONNECTION=1
StandardOutput=append:${LOG_DIR}/host.out.log
StandardError=append:${LOG_DIR}/host.err.log

[Install]
WantedBy=${wanted}
EOF
}

if [[ "$TARGET_OS" == "macos" ]]; then
  PLIST_DIR="$HOME/Library/LaunchAgents"
  PLIST="$PLIST_DIR/com.openagents.environment-host.plist"
  case "$ACTION" in
    install)
      ensure_binary_or_dry
      write_fleet_config_if_provided
      if [[ "$DRY_RUN" == "1" ]]; then
        echo "# [dry-run] macOS launchd plist: $PLIST"
        emit_macos_plist
        exit 0
      fi
      mkdir -p "$LOG_DIR" "$PLIST_DIR"
      emit_macos_plist > "$PLIST"
      if [[ "$SKIP_LOAD" != "1" ]]; then
        launchctl bootout "gui/$(id -u)" "$PLIST" >/dev/null 2>&1 || true
        launchctl bootstrap "gui/$(id -u)" "$PLIST"
      fi
      echo "Installed macOS LaunchAgent: $PLIST (port $PORT)"
      ;;
    uninstall)
      if [[ "$DRY_RUN" == "1" ]]; then
        echo "# [dry-run] Would bootout and remove $PLIST"
        exit 0
      fi
      if [[ "$SKIP_LOAD" != "1" ]]; then
        launchctl bootout "gui/$(id -u)" "$PLIST" >/dev/null 2>&1 || true
      fi
      rm -f "$PLIST"
      echo "Uninstalled macOS LaunchAgent: $PLIST"
      ;;
    status)
      if [[ -f "$PLIST" ]]; then
        echo "plist: $PLIST (installed)"
        launchctl print "gui/$(id -u)/com.openagents.environment-host" 2>/dev/null | head -n 20 || true
      else
        echo "plist: $PLIST (not installed)"
      fi
      ;;
    *) echo "Unknown action: $ACTION" >&2; usage >&2; exit 2 ;;
  esac
elif [[ "$TARGET_OS" == "linux" ]]; then
  if [[ "$SYSTEMD_MODE" == "system" ]]; then
    UNIT_DIR="/etc/systemd/system"
  else
    UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  fi
  UNIT="$UNIT_DIR/openagents-environment-host.service"
  case "$ACTION" in
    install)
      ensure_binary_or_dry
      write_fleet_config_if_provided
      if [[ "$DRY_RUN" == "1" ]]; then
        echo "# [dry-run] Linux systemd (${SYSTEMD_MODE}) unit: $UNIT"
        emit_linux_systemd
        exit 0
      fi
      mkdir -p "$LOG_DIR" "$UNIT_DIR"
      emit_linux_systemd > "$UNIT"
      if [[ "$SKIP_LOAD" != "1" ]] && command -v systemctl >/dev/null 2>&1; then
        if [[ "$SYSTEMD_MODE" == "system" ]]; then
          systemctl daemon-reload
          systemctl enable --now openagents-environment-host.service
        else
          systemctl --user daemon-reload
          systemctl --user enable --now openagents-environment-host.service
        fi
      fi
      echo "Installed Linux systemd (${SYSTEMD_MODE}) unit: $UNIT (port $PORT)"
      ;;
    uninstall)
      if [[ "$DRY_RUN" == "1" ]]; then
        echo "# [dry-run] Would disable and remove $UNIT"
        exit 0
      fi
      if [[ "$SKIP_LOAD" != "1" ]] && command -v systemctl >/dev/null 2>&1; then
        if [[ "$SYSTEMD_MODE" == "system" ]]; then
          systemctl disable --now openagents-environment-host.service >/dev/null 2>&1 || true
          systemctl daemon-reload
        else
          systemctl --user disable --now openagents-environment-host.service >/dev/null 2>&1 || true
          systemctl --user daemon-reload
        fi
      fi
      rm -f "$UNIT"
      echo "Uninstalled Linux systemd unit: $UNIT"
      ;;
    status)
      if [[ -f "$UNIT" ]]; then
        echo "unit: $UNIT (installed)"
        if command -v systemctl >/dev/null 2>&1; then
          if [[ "$SYSTEMD_MODE" == "system" ]]; then
            systemctl status openagents-environment-host.service --no-pager || true
          else
            systemctl --user status openagents-environment-host.service --no-pager || true
          fi
        fi
      else
        echo "unit: $UNIT (not installed)"
      fi
      ;;
    *) echo "Unknown action: $ACTION" >&2; usage >&2; exit 2 ;;
  esac
else
  echo "install-host-service.sh: unsupported --os '$TARGET_OS' (expected macos or linux)" >&2
  exit 2
fi
