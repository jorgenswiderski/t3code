#!/bin/bash
# Build the macOS desktop app DMG from a checkout. Run it before build-runtime.sh in the same checkout,
# never at the same time. Touches nothing live. Prints the DMG path last.
# Usage: build-desktop.sh <checkout>
set -euo pipefail
unset T3_SERVICE_LAUNCHER_CONTEXT T3_BOOT_SERVICE_UNIT T3CODE_HOME
cd "$1"
echo "[$(date +%T)] commit $(git rev-parse --short HEAD)"
rm -rf release
echo "[$(date +%T)] vp i"; vp i
echo "[$(date +%T)] dist:desktop:dmg"; vp run dist:desktop:dmg
ls "$PWD"/release/*-arm64.dmg
