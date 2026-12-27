#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
app_dir="$(pwd -P)"

bash "$app_dir/linux/build-linux.sh"

install_root="${XDG_DATA_HOME:-$HOME/.local/share}/psionic-desktop"
bin_dir="$HOME/.local/bin"
apps_dir="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
icon_dir="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/512x512/apps"

mkdir -p "$install_root/Resources" "$bin_dir" "$apps_dir" "$icon_dir"
cp -f "$app_dir/build/linux/PsionicCodeDesktop" "$install_root/PsionicCodeDesktop"
chmod +x "$install_root/PsionicCodeDesktop"
cp -rf "$app_dir/build/linux/Resources/." "$install_root/Resources/"

ln -sf "$install_root/PsionicCodeDesktop" "$bin_dir/psionic-desktop"

if [[ -f "$install_root/Resources/AppIcon.png" ]]; then
  cp -f "$install_root/Resources/AppIcon.png" "$icon_dir/psionic-code-desktop.png"
fi

cat > "$apps_dir/psionic-code-desktop.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Psionic Code
Comment=Coalesce Tier-3 Pure-GPU Native Coding Agent (OpenGL + FreeType2 + #authority Coax)
Exec=$install_root/PsionicCodeDesktop
Icon=psionic-code-desktop
Terminal=false
Categories=Development;IDE;
StartupWMClass=Psionic Code
EOF

echo "==> Installed Psionic Code Desktop to:"
echo "    Binary:   $install_root/PsionicCodeDesktop"
echo "    Symlink:  $bin_dir/psionic-desktop"
echo "    Launcher: $apps_dir/psionic-code-desktop.desktop"
