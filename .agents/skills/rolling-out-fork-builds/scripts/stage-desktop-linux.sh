#!/bin/bash
# Copy a desktop AppImage to ~/Applications/.T3-Code-Desktop.staging.AppImage and verify it. The running app is untouched.
# Usage: stage-desktop-linux.sh <appimage> [marker]
# <marker> is a string only the new build contains; it must appear in the app's bundled files.
set -euo pipefail
SRC="$1"; MARKER="${2:-}"
STAGE="$HOME/Applications/.T3-Code-Desktop.staging.AppImage"
X=$(mktemp -d); trap 'rm -rf "$X"' EXIT
cp "$SRC" "$STAGE"; chmod +x "$STAGE"
(cd "$X" && "$STAGE" --appimage-extract >/dev/null)
if [ -n "$MARKER" ]; then
  N=$(grep -r -l -a -F -- "$MARKER" "$X/squashfs-root/resources" | wc -l | tr -d ' ')
  echo "marker in app files: $N"
  [ "$N" -gt 0 ] || { rm -f "$STAGE"; echo "MARKER MISSING: this is not the expected build"; exit 1; }
fi
echo "STAGED $STAGE"
