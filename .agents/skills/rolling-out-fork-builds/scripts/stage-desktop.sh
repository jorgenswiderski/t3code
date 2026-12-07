#!/bin/bash
# Copy the app out of a desktop DMG into /Applications/.T3-staging.app and verify it. The running app is untouched.
# Usage: stage-desktop.sh <dmg> [marker]
# <marker> is a string only the new build contains; it must appear in the app's bundled web client.
set -euo pipefail
DMG="$1"; MARKER="${2:-}"
STAGE="/Applications/.T3-staging.app"
MNT=$(hdiutil attach -nobrowse -readonly "$DMG" | awk -F'\t' '/\/Volumes\//{print $NF}')
trap 'hdiutil detach -quiet "$MNT" || true' EXIT
APP=$(ls -d "$MNT"/*.app | head -1)
rm -rf "$STAGE"
ditto "$APP" "$STAGE"
xattr -dr com.apple.quarantine "$STAGE" 2>/dev/null || true
echo "version: $(defaults read "$STAGE/Contents/Info" CFBundleShortVersionString)"
if [ -n "$MARKER" ]; then
  N=$(grep -r -l -a -F -- "$MARKER" "$STAGE/Contents/Resources" | wc -l | tr -d ' ')
  echo "marker in app files: $N"
  [ "$N" -gt 0 ] || { echo "MARKER MISSING: this is not the expected build"; exit 1; }
fi
echo "STAGED $STAGE"
