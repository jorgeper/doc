#!/bin/sh
# Makes build/doc.dmg on a Mac: a disk image with doc.app in it and a shortcut to Applications to drag it to.
set -eu
cd "$(dirname "$0")/.."

mac/build.sh

rm -rf build/dmg build/doc.dmg
mkdir -p build/dmg
cp -R build/doc.app build/dmg/doc.app
ln -s /Applications build/dmg/Applications

hdiutil create -volname doc -srcfolder build/dmg -ov -format UDZO build/doc.dmg >/dev/null
rm -rf build/dmg

echo "Made build/doc.dmg"
