#!/usr/bin/env bash
# OnAir A2A Load Sheet Bridge — Linux installer (MSFS 2024 via Steam/Proton).
# EXPERIMENTAL: built from the same bridge + EFB app as the Windows release;
# tested against a real Steam Proton prefix layout only by its author (no MSFS
# on Linux dev box) — see README-Linux.md.
#
# What it does:
#   1. finds the MSFS 2024 Proton prefix (Steam appid 2537590)
#   2. copies the OnAir Loadsheet EFB package into the sim's Community folder
#   3. installs the single-file bridge to ~/.local/share/onair-loadsheet
#   4. edits SimConnect.xml to use an unprivileged local IPv4 port (+ writes
#      ~/.config/onair-loadsheet/simconnect.json)
#   5. writes a launch wrapper for Steam Launch Options (auto-start)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
APP_ID=2537590
say() { printf '%s\n' "$*"; }
err() { printf 'error: %s\n' "$*" >&2; }

# 1. locate the MSFS 2024 Proton prefix
find_prefix() {
  local roots=("$HOME/.local/share/Steam" "$HOME/.steam/steam" "$HOME/.var/app/com.valvesoftware.Steam/.local/share/Steam")
  local r cand p
  for r in "${roots[@]}"; do
    cand="$r/steamapps/compatdata/$APP_ID/pfx"
    if [ -d "$cand/drive_c" ]; then printf '%s\n' "$cand"; return 0; fi
  done
  for r in "${roots[@]}"; do
    [ -f "$r/steamapps/libraryfolders.vdf" ] || continue
    while IFS= read -r line; do
      p="$(printf '%s' "$line" | sed -nE 's/.*"path"[[:space:]]+"([^"]+)".*/\1/p')"
      [ -n "$p" ] || continue
      cand="$p/steamapps/compatdata/$APP_ID/pfx"
      if [ -d "$cand/drive_c" ]; then printf '%s\n' "$cand"; return 0; fi
    done < "$r/steamapps/libraryfolders.vdf"
  done
  return 1
}
PREFIX="$(find_prefix || true)"
if [ -z "$PREFIX" ]; then
  err "MSFS 2024 Proton prefix not found (Steam appid $APP_ID)."
  err "Start Microsoft Flight Simulator 2024 once via Steam/Proton, then run this installer again."
  exit 1
fi
say "MSFS Proton prefix: $PREFIX"

# 2. the sim's Packages folder (InstalledPackagesPath in UserCfg.opt)
cfg="$PREFIX/drive_c/users/steamuser/AppData/Local/Packages/Microsoft.Limitless_8wekyb3d8bbwe/LocalCache/UserCfg.opt"
PKG_WIN=""
if [ -f "$cfg" ]; then
  PKG_WIN="$(grep -m1 '^InstalledPackagesPath' "$cfg" | sed -E 's/^InstalledPackagesPath[[:space:]]+"([^"]+)".*/\1/' | tr -d '\r')"
fi
if [ -n "$PKG_WIN" ]; then
  rel="${PKG_WIN#C:}"; rel="${rel#c:}"; rel="${rel//\\//}"
  PKGDIR="$PREFIX/drive_c$rel"
else
  PKGDIR="$PREFIX/drive_c/users/steamuser/AppData/Roaming/Microsoft Flight Simulator 2024/Packages"
fi
COMMUNITY="$PKGDIR/Community"
say "Community folder:   $COMMUNITY"

# 3. install files
INSTALL_DIR="$HOME/.local/share/onair-loadsheet"
CFG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/onair-loadsheet"
mkdir -p "$INSTALL_DIR" "$CFG_DIR" "$COMMUNITY"
pkill -f "onair-loadsheet/onair-a2a-bridge" 2>/dev/null || true
cp -f "$HERE/onair-a2a-bridge" "$INSTALL_DIR/onair-a2a-bridge"
chmod +x "$INSTALL_DIR/onair-a2a-bridge"
rm -rf "$COMMUNITY/onair-loadsheet-efb"
cp -r "$HERE/onair-loadsheet-efb" "$COMMUNITY/onair-loadsheet-efb"
say "EFB package:        $COMMUNITY/onair-loadsheet-efb"

# 4. SimConnect over TCP (edit SimConnect.xml port if it's privileged; write simconnect.json)
if ! "$INSTALL_DIR/onair-a2a-bridge" --linux-setup "$PREFIX"; then
  say "NOTE: SimConnect setup did not complete. Start MSFS 2024 once (it writes SimConnect.xml),"
  say "      quit it, then run:  $INSTALL_DIR/onair-a2a-bridge --linux-setup \"$PREFIX\""
fi

# 5. Steam Launch Options wrapper (auto-start with the sim)
WRAP="$CFG_DIR/launch-with-bridge.sh"
cat > "$WRAP" <<'EOF'
#!/usr/bin/env bash
# Steam Launch Options for MSFS 2024:
#   ~/.config/onair-loadsheet/launch-with-bridge.sh %command%
# Starts the OnAir Load Sheet bridge (if it isn't already running) and runs the sim.
BIN="$HOME/.local/share/onair-loadsheet/onair-a2a-bridge"
if ! pgrep -f "onair-loadsheet/onair-a2a-bridge" >/dev/null 2>&1; then
  "$BIN" --autostart --log >/dev/null 2>&1 &
  sleep 1
fi
exec "$@"
EOF
chmod +x "$WRAP"

# 6. uninstaller bookkeeping
cp -f "$HERE/uninstall.sh" "$INSTALL_DIR/uninstall.sh"
chmod +x "$INSTALL_DIR/uninstall.sh"
printf '%s\n' "$PREFIX" > "$CFG_DIR/prefix.txt"
printf '%s\n' "$COMMUNITY/onair-loadsheet-efb" > "$INSTALL_DIR/efb-package-path.txt"

cat <<EOF

Installed.

  bridge:    $INSTALL_DIR/onair-a2a-bridge   (dashboard while running: http://127.0.0.1:8791/)
  EFB app:   $COMMUNITY/onair-loadsheet-efb
  config:    $CFG_DIR  (simconnect.json, launch-with-bridge.sh)
  log:       ${XDG_STATE_HOME:-$HOME/.local/state}/onair-loadsheet/bridge.log

Last manual step — in Steam, MSFS 2024 → Properties → Launch Options, paste:

    $WRAP %command%

That starts the bridge on every sim launch (it exits after the sim closes).
Then restart MSFS so it loads the EFB app and the SimConnect.xml change.

Uninstall: $INSTALL_DIR/uninstall.sh
EOF
