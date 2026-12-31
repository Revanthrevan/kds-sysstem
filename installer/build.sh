#!/usr/bin/env bash
# Builds dist/SmashBoard-Setup.exe on Linux. Needs: nsis, gcc-mingw-w64-x86-64, curl.
set -euo pipefail
NODE=v24.24.0
NODE_SHA=48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e   # win-x64/node.exe, from nodejs.org SHASUMS256.txt
here=$(cd "$(dirname "$0")" && pwd); root=$(dirname "$here"); cache=${CACHE_DIR:-$root/dist/cache}
version=${VERSION:-$(sed -n 's/.*"version": *"\([0-9.]*\)".*/\1/p' "$root/package.json")}      # VERSION and OUT: only for the update tests
out=${OUT:-$root/dist/SmashBoard-Setup.exe}
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
stage=$work/app; mkdir -p "$stage/installer" "$cache" "$root/dist"

[ -f "$cache/node.exe" ] || curl -fsSL -o "$cache/node.exe" "https://nodejs.org/dist/$NODE/win-x64/node.exe"
[ -f "$cache/LICENSE" ] || curl -fsSL -o "$cache/LICENSE" "https://raw.githubusercontent.com/nodejs/node/$NODE/LICENSE"
echo "$NODE_SHA  $cache/node.exe" | sha256sum -c -

cp -r "$root/src" "$root/public" "$root/server.js" "$root/reset-pin.js" "$root/package.json" "$root/README.md" "$root/setup-printer.bat" "$root/setup-printer.ps1" "$root/check-connection.bat" "$stage"
sed -i "s/\"version\": *\"[0-9.]*\"/\"version\": \"$version\"/" "$stage/package.json"
cp "$here/first-run.js" "$here/tasks.ps1" "$here/update.ps1" "$stage/installer"; cp "$here/reset-pin-installed.bat" "$stage/reset-pin.bat"
cp "$cache/node.exe" "$stage"; cp "$cache/LICENSE" "$stage/NODE-LICENSE.txt"

x86_64-w64-mingw32-windres -I "$here" "$here/launcher.rc" -O coff -o "$work/launcher.o"
x86_64-w64-mingw32-gcc -O2 -Wall -Wextra -Werror -mwindows -static -s "$here/launcher.c" "$work/launcher.o" -o "$stage/SmashBoard.exe" -lws2_32 -lshell32 -lole32 -ladvapi32

cd "$here"
makensis -V2 -WX -DVERSION="$version" -DSTAGE="$stage" -DOUT="$out" setup.nsi
ls -l "$out"
