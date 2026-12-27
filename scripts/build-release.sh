#!/usr/bin/env bash
# Builds everything for a GitHub Release:
#   efb-app -> dist-package/onair-loadsheet-efb   (devtools: the house build container)
#   bridge  -> dist-exe/onair-a2a-bridge.exe       (single-file Windows exe, Node SEA)
#   installer -> dist-release/OnAirLoadSheet-Setup-<ver>.exe  (NSIS via nixpkgs)
# Run on the aiserver:  bash scripts/build-release.sh
set -euo pipefail
cd "$(dirname "$0")/.."
VER=$(node -p "require('./package.json').version")
echo "== version $VER"

echo "== 1/3 EFB package"
(cd efb-app && devtools node build.mjs && devtools node build-package.mjs)

echo "== 2/3 bridge exe (Node SEA)"
devtools node scripts/build-exe.mjs

echo "== 3/3 NSIS installer"
mkdir -p installer/stage dist-release
cp -f dist-exe/onair-a2a-bridge.exe installer/stage/
rm -rf installer/stage/onair-loadsheet-efb
cp -r efb-app/dist-package/onair-loadsheet-efb installer/stage/
nix shell nixpkgs#nsis -c makensis -V2 -DAPPVER="$VER" -DSTAGE="$PWD/installer/stage" -DOUTFILE="$PWD/dist-release/OnAirLoadSheet-Setup-${VER}.exe" installer/installer.nsi

ls -la "dist-release/OnAirLoadSheet-Setup-$VER.exe"
sha256sum "dist-release/OnAirLoadSheet-Setup-$VER.exe" dist-exe/onair-a2a-bridge.exe
