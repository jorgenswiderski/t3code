#!/bin/bash
# Unpack a runtime archive into ~/.t3/runtime/staging-$T3_VER-<ts> and verify it. Touches nothing live.
# Usage: [T3_VER=<version>] stage-runtime.sh <archive> <commit> [marker]
# T3_VER defaults to the version this host runs.
# <marker> is a string only the new build contains; it must appear in the server binary and the web client.
set -euo pipefail
ARCHIVE="$1"; COMMIT="$2"; MARKER="${3:-}"
TV="${T3_VER:-$(sed -n 's/.*"activeVersion": *"\([^"]*\)".*/\1/p' "$HOME/.t3/runtime/service-state.json")}"
[ -n "$TV" ] || { echo "no activeVersion in service-state.json; set T3_VER"; exit 1; }
ST="$HOME/.t3/runtime/staging-$TV-$(date +%Y%m%d-%H%M%S)"
TMP="$ST.unpack"
trap '[ $? -eq 0 ] || rm -rf "$ST" "$TMP"' EXIT
mkdir -p "$TMP"
tar -xzf "$ARCHIVE" -C "$TMP"
mv "$TMP"/t3-"$TV"-* "$ST"
rmdir "$TMP"
printf '%s' "$TV" > "$ST/.install-complete"
printf '%s' "$COMMIT" > "$ST/.build-commit"
chmod 700 "$ST"
for p in t3 .install-complete client node_modules resource-monitor; do
  [ -e "$ST/$p" ] || { echo "MISSING $p"; exit 1; }
done
echo "version: $("$ST/t3" --version)"
if [ -n "$MARKER" ]; then
  S=$(grep -c -a -F -- "$MARKER" "$ST/t3" || true)
  C=$(grep -r -l -F -- "$MARKER" "$ST/client" | wc -l | tr -d ' ')
  echo "marker in server: $S, in client files: $C"
  [ "$S" -gt 0 ] && [ "$C" -gt 0 ] || { echo "MARKER MISSING: this is not the expected build"; exit 1; }
fi
echo "STAGED $ST"
