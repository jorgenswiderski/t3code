#!/bin/bash
# Build a T3 server runtime archive, stamped 0.0.45, from a checkout. Touches nothing live.
# Usage: build-runtime.sh <checkout> <mac|linux> <resource-monitor-dir> <output-dir>
set -euo pipefail
unset T3_SERVICE_LAUNCHER_CONTEXT T3_BOOT_SERVICE_UNIT T3CODE_HOME
WT="$1"; PLATFORM="$2"; RM="$3"; OUT="$4"
cd "$WT"
echo "[$(date +%T)] commit $(git rev-parse --short HEAD)"
# The service launcher runs versions/0.0.45 and the server refuses to start unless its own version matches.
trap 'git checkout -- apps/server/package.json' EXIT
sed -i.bak 's/^  "version": "[^"]*"/  "version": "0.0.45"/' apps/server/package.json && rm apps/server/package.json.bak
grep -q '"version": "0.0.45"' apps/server/package.json
echo "[$(date +%T)] vp i"; vp i
echo "[$(date +%T)] build web + server"; vp run --filter t3 build
echo "[$(date +%T)] build-exe"; vp node apps/server/scripts/cli.ts build-exe --verbose
echo "[$(date +%T)] archive"
vp node scripts/build-cli-archive.ts --platform "$PLATFORM" --arch arm64 --version 0.0.45 \
  --resource-monitor-dir "$RM" --output-dir "$OUT"
ls -la "$OUT"
echo "[$(date +%T)] BUILD OK"
