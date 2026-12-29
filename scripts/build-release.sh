#!/usr/bin/env bash
# Builds everything for a GitHub Release:
#   efb-app -> efb-app/dist-package/onair-loadsheet-efb   (devtools: the house build container)
#   bridge  -> dist-exe/onair-a2a-bridge.exe              (single-file Windows exe, Node SEA)
#              dist-exe/onair-a2a-bridge-linux            (single-file Linux ELF, Node SEA)
#   installer-> dist-release/OnAirLoadSheet-Setup-<ver>.exe        (NSIS via nixpkgs)
#   linux    -> dist-release/OnAirLoadSheet-Linux-<ver>.tar.gz     (bridge + EFB pkg + install.sh)
# Run on the aiserver:  bash scripts/build-release.sh
set -euo pipefail
cd "$(dirname "$0")/.."
VER=$(node -p "require('./package.json').version")
echo "== version $VER"

echo "== 1/5 EFB package"
(cd efb-app && devtools node build.mjs && devtools node build-package.mjs)

echo "== 2/5 Windows bridge exe (Node SEA)"
# Windows node.exe base for the SEA injection (same version as the devtools
# Node). Download on the host: the container has no curl.
if [ ! -f .exe-build/win-node/node.exe ]; then
  NODEVER=$(devtools node -p "process.version")
  mkdir -p .exe-build/extract
  curl -fsSL -o ".exe-build/node-$NODEVER-win-x64.zip" "https://nodejs.org/dist/$NODEVER/node-$NODEVER-win-x64.zip"
  python3 -m zipfile -e ".exe-build/node-$NODEVER-win-x64.zip" .exe-build/extract
  mkdir -p .exe-build/win-node
  cp ".exe-build/extract/node-$NODEVER-win-x64/node.exe" .exe-build/win-node/node.exe
fi
devtools node scripts/build-exe.mjs

echo "== 3/5 Linux bridge exe (Node SEA, ELF)"
devtools node scripts/build-exe.mjs --linux
ls -la dist-exe/

echo "== 4/5 NSIS installer (Windows)"
mkdir -p installer/stage dist-release
cp -f dist-exe/onair-a2a-bridge.exe installer/stage/
rm -rf installer/stage/onair-loadsheet-efb
cp -r efb-app/dist-package/onair-loadsheet-efb installer/stage/
nix shell nixpkgs#nsis -c makensis -V2 -DAPPVER="$VER" -DSTAGE="$PWD/installer/stage" -DOUTFILE="$PWD/dist-release/OnAirLoadSheet-Setup-${VER}.exe" installer/installer.nsi

echo "== 5/5 Linux tarball"
LSTAGE="$(mktemp -d)"
DSTAGE="$LSTAGE/OnAirLoadSheet-Linux-$VER"
mkdir -p "$DSTAGE/onair-loadsheet-efb"
cp -f dist-exe/onair-a2a-bridge-linux "$DSTAGE/onair-a2a-bridge"
cp -r efb-app/dist-package/onair-loadsheet-efb/. "$DSTAGE/onair-loadsheet-efb/"
cp -f linux/install.sh linux/uninstall.sh linux/README-Linux.md LICENSE "$DSTAGE/"
chmod +x "$DSTAGE/install.sh" "$DSTAGE/uninstall.sh"
tar -czf "dist-release/OnAirLoadSheet-Linux-${VER}.tar.gz" -C "$LSTAGE" "OnAirLoadSheet-Linux-$VER"
rm -rf "$LSTAGE"

ls -la dist-release/
sha256sum "dist-release/OnAirLoadSheet-Setup-$VER.exe" "dist-release/OnAirLoadSheet-Linux-$VER.tar.gz" dist-exe/onair-a2a-bridge.exe dist-exe/onair-a2a-bridge-linux
