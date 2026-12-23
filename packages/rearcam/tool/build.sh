#!/usr/bin/env bash
# Rear Camera Recorder: builds bin/<arch>/ida-rearcap (ida-rearcap.c) for x86_64 and aarch64, against glibc 2.17 so it
# runs on any head unit's glibc from 2013 on. Needs python3 with zig (pip install ziglang); PYTHON picks another python.
#   packages/rearcam/tool/build.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ZIG="$("${PYTHON:-python3}" -c 'import ziglang, os; print(os.path.join(os.path.dirname(ziglang.__file__), "zig"))')"
for ARCH in x86_64 aarch64; do
    mkdir -p "$HERE/bin/$ARCH"
    "$ZIG" cc -target "$ARCH-linux-gnu.2.17" -O2 -Wall -s -o "$HERE/bin/$ARCH/ida-rearcap" "$HERE/ida-rearcap.c" -lm
    echo "built bin/$ARCH/ida-rearcap"
done
