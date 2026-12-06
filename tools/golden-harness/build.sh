#!/bin/sh
# Builds a headless harness from the ORIGINAL Primrose C++ sources, with
# GL/sound/UI/settings stubbed out, to generate golden test fixtures.
# Usage: tools/golden-harness/build.sh && ./build/harness 40 7 > src/shared/__tests__/golden.json
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
SRC="$HERE/../../Primrose_V6_1_UnixSource"
G="$SRC/PrimroseSource/gameSource"
MG="$SRC/minorGems"
B="$HERE/build"
rm -rf "$B" && mkdir -p "$B"
for f in game.cpp game.h gameControl.h GridSpace.cpp GridSpace.h ColorPool.cpp ColorPool.h \
         NextPieceDisplay.cpp NextPieceDisplay.h Button.cpp Button.h Panel.cpp Panel.h \
         ScoreBundle.cpp ScoreBundle.h secureSalt.h spriteBank.h numeral.h sound.h; do
  cp "$G/$f" "$B/"
done
cp -r "$HERE/stubs/." "$B/"
cp "$HERE/driver.cpp" "$B/"
# expose NextPieceDisplay internals to the driver (peek next color)
sed -i "s/    private:/    public:/" "$B/NextPieceDisplay.h"
# original logs level changes to stdout; keep stdout clean for JSON
sed -i "s/\\bprintf( \"/fprintf( stderr, \"/" "$B/ColorPool.cpp" "$B/game.cpp"
cd "$B"
g++ -O1 -w -I. -I"$SRC" -o harness \
  driver.cpp game.cpp GridSpace.cpp ColorPool.cpp NextPieceDisplay.cpp Button.cpp \
  Panel.cpp ScoreBundle.cpp stubs.cpp \
  "$MG/util/stringUtils.cpp" "$MG/system/FinishedSignalThread.cpp" \
  "$MG/system/StopSignalThread.cpp" "$MG/system/linux/ThreadLinux.cpp" \
  "$MG/system/linux/MutexLockLinux.cpp" "$MG/system/linux/BinarySemaphoreLinux.cpp" "$MG/system/unix/TimeUnix.cpp" -lpthread
echo "built $B/harness"
