#!/usr/bin/env bash
# OnAir A2A Load Sheet Bridge — Linux uninstaller.
# Removes the bridge, the wrapper/config, the EFB package from Community, and
# restores the pre-install SimConnect.xml if the installer backed it up.
set -uo pipefail
INSTALL_DIR="$HOME/.local/share/onair-loadsheet"
CFG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/onair-loadsheet"
pkill -f "onair-loadsheet/onair-a2a-bridge" 2>/dev/null || true

PKG="$(cat "$INSTALL_DIR/efb-package-path.txt" 2>/dev/null || true)"
[ -n "$PKG" ] && rm -rf "$PKG" && echo "removed EFB package: $PKG"

PREFIX="$(cat "$CFG_DIR/prefix.txt" 2>/dev/null || true)"
if [ -n "$PREFIX" ]; then
  for f in \
    "$PREFIX/drive_c/users/steamuser/AppData/Roaming/Microsoft Flight Simulator 2024/SimConnect.xml.onair-backup" \
    "$PREFIX/drive_c/users/steamuser/AppData/Local/Packages/Microsoft.Limitless_8wekyb3d8bbwe/LocalCache/SimConnect.xml.onair-backup"; do
    if [ -f "$f" ]; then mv -f "$f" "${f%.onair-backup}" && echo "restored ${f%.onair-backup}"; fi
  done
fi

rm -rf "$CFG_DIR" "$INSTALL_DIR"
echo "Removed bridge + config. If MSFS 2024 still has the Steam Launch Option line, delete it by hand."
