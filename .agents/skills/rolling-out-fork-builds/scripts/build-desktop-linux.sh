#!/bin/bash
# Build the Linux x64 desktop AppImage from a throwaway checkout. Run it before build-runtime.sh in the same
# checkout, never at the same time. Touches nothing live. Prints the AppImage path last.
# Usage: T3_VER=<version> build-desktop-linux.sh <checkout>
set -euo pipefail
unset T3_SERVICE_LAUNCHER_CONTEXT T3_BOOT_SERVICE_UNIT T3CODE_HOME
cd "$1"; TV="${T3_VER:?set T3_VER to the installed runtime version}"
export PATH="$(cd "$(dirname "$0")" && pwd)/fedora-shims:$HOME/.cargo/bin:$PATH"
export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-1.100.1}"
echo "[$(date +%T)] commit $(git rev-parse --short HEAD)"
# Release builds target Ubuntu 24.04 (glibc 2.39) and also make a .deb. This AppImage only runs on the
# host that builds it, and fpm can't make the .deb on Fedora, so lift the ceiling and build the AppImage only.
trap 'git checkout -- scripts/linux-glibc.ts scripts/build-desktop-artifact.ts' EXIT
GLIBC=$(getconf GNU_LIBC_VERSION | awk '{print $2}')
sed -i "s/^const GLIBC_BUILD_CEILING = \"[0-9.]*\";/const GLIBC_BUILD_CEILING = \"$GLIBC\";/" scripts/linux-glibc.ts
grep -q "GLIBC_BUILD_CEILING = \"$GLIBC\"" scripts/linux-glibc.ts
sed -i 's/target: target === "AppImage" ? \[target, "deb"\] : \[target\],/target: [target],/' scripts/build-desktop-artifact.ts
grep -q 'target: \[target\],' scripts/build-desktop-artifact.ts
rm -rf release
echo "[$(date +%T)] vp i"; vp i
echo "[$(date +%T)] dist:desktop:linux"; T3CODE_DESKTOP_VERSION="$TV" vp run dist:desktop:linux
ls "$PWD"/release/*-x86_64.AppImage
