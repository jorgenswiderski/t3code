#!/bin/bash
# DISRUPTIVE: quits the desktop app, swaps in /Applications/.T3-staging.app and relaunches it.
# Agent sessions keep running (they belong to the server service, not the app); only the window closes.
# Usage: swap-desktop.sh
set -euo pipefail
APP="/Applications/T3 Code (Beta).app"; STAGE="/Applications/.T3-staging.app"
BK="$HOME/.t3/runtime/backups/desktop-$(date +%Y%m%d-%H%M%S)"
[ -d "$STAGE" ] || { echo "nothing staged at $STAGE; nothing changed"; exit 1; }
# pgrep -x never matches this app's name on macOS; match the main executable's full path instead.
running() { pgrep -f '/Applications/T3 Code \(Beta\)\.app/Contents/MacOS/T3 Code \(Beta\)$' >/dev/null; }
osascript -e 'tell application id "com.t3tools.t3code" to quit' || true
for _ in $(seq 1 30); do running || break; sleep 1; done
running && { echo "app did not quit; nothing changed"; exit 1; }
mkdir -p "$BK"
mv "$APP" "$BK/" || { open "$APP"; echo "could not move old app aside; nothing changed"; exit 1; }
if ! mv "$STAGE" "$APP"; then
  mv "$BK/$(basename "$APP")" "$APP"; open "$APP"; echo "swap failed; restored old app"; exit 1
fi
echo "installed $(defaults read "$APP/Contents/Info" CFBundleShortVersionString); old app at $BK"
# The first launch of a freshly copied app can take a while or drop the first open (macOS checks it once).
for _ in 1 2; do
  open "$APP"
  for _ in $(seq 1 30); do running && break; sleep 1; done
  running && break
done
running || { echo "app did NOT relaunch; old app at $BK"; exit 1; }
echo "app relaunched"
# Keep only this swap's backup of the old app.
for d in "$HOME"/.t3/runtime/backups/desktop-*; do
  [ "$d" = "$BK" ] || rm -rf "$d" || echo "could not remove older app backup $d"
done
