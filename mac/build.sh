#!/bin/sh
# Builds build/doc.app on a Mac: the pages (with Bun), the Swift around them, and the icon.
# Needs Bun and Xcode's command line tools (`xcode-select --install`).
set -eu
cd "$(dirname "$0")/.."

bun install
bun run build

rm -rf build/doc.app build/doc.iconset
mkdir -p build/doc.app/Contents/MacOS build/doc.app/Contents/Resources build/doc.iconset

# One program for both kinds of Mac, Apple silicon and Intel.
swiftc -O -target arm64-apple-macos13.0 mac/Sources/*.swift -o build/doc-arm64
swiftc -O -target x86_64-apple-macos13.0 mac/Sources/*.swift -o build/doc-x86_64
lipo -create build/doc-arm64 build/doc-x86_64 -output build/doc.app/Contents/MacOS/doc
rm build/doc-arm64 build/doc-x86_64
cp mac/Info.plist build/doc.app/Contents/Info.plist
cp -R dist/web build/doc.app/Contents/Resources/web

for size in 16 32 128 256 512; do
  sips -z "$size" "$size" mac/icon.png --out "build/doc.iconset/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  sips -z "$double" "$double" mac/icon.png --out "build/doc.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns build/doc.iconset -o build/doc.app/Contents/Resources/doc.icns

# Signed for this Mac only, which is enough to run it here.
codesign --force --sign - build/doc.app

echo "Built build/doc.app. Run it with: open build/doc.app"
