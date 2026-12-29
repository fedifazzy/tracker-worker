#!/bin/sh
# Draws the app icon and the menu bar icon from their SVG sources in assets/.
# Needs rsvg-convert: `brew install librsvg` on a Mac, `librsvg2-bin` on Debian.
#
#   sh app/scripts/make-icons.sh
set -eu
cd "$(dirname "$0")/../assets"
rsvg-convert -w 1024 -h 1024 icon.svg -o icon.png
rsvg-convert -w 16 -h 16 trayTemplate.svg -o trayTemplate.png
rsvg-convert -w 32 -h 32 trayTemplate.svg -o trayTemplate@2x.png
