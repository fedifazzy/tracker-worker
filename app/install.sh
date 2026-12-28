#!/bin/sh
# feditracker for macOS, installed with one line in Terminal:
#
#   curl -fsSL https://raw.githubusercontent.com/fedifazzy/tracker-worker/main/app/install.sh | sh
#
# Downloaded by curl rather than by a browser, the app carries no quarantine
# flag, so macOS runs it with the free signature it has, without a warning.
set -eu

REPO=fedifazzy/tracker-worker
APPS="$HOME/Applications"

if [ "$(uname -s)" != Darwin ]; then
  echo "feditracker is an app for macOS."
  exit 1
fi
if [ "$(uname -m)" != arm64 ]; then
  echo "feditracker needs a Mac with Apple Silicon (M1 or later)."
  exit 1
fi
# Qt inside qBittorrent starts on 14.4 and later.
version=$(sw_vers -productVersion)
major=$(echo "$version" | cut -d. -f1)
minor=$(echo "$version" | cut -d. -f2)
if [ "$major" -lt 14 ] || { [ "$major" -eq 14 ] && [ "${minor:-0}" -lt 4 ]; }; then
  echo "feditracker needs macOS 14.4 or later, and this Mac has $version. It can be updated in System Settings."
  exit 1
fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# Releases before 0.1.2 called the file FediTracker-arm64.zip.
base="https://github.com/$REPO/releases/latest/download"
file=feditracker-arm64.zip
curl -fsIL "$base/$file" >/dev/null 2>&1 || file=FediTracker-arm64.zip

echo "Downloading feditracker…"
curl -fL --progress-bar "$base/$file" -o "$TMP/feditracker.zip"

# A copy that is running is asked to quit, so that it stops its qBittorrent
# properly before the new one starts. Before 0.1.2 it was called FediTracker.
for name in feditracker FediTracker; do
  if pgrep -xq "$name"; then
    osascript -e "tell application \"$name\" to quit" >/dev/null 2>&1 || true
  fi
done
i=0
while { pgrep -xq feditracker || pgrep -xq FediTracker; } && [ "$i" -lt 20 ]; do
  sleep 1
  i=$((i + 1))
done

mkdir -p "$APPS"
rm -rf "$APPS/FediTracker.app" "$APPS/feditracker.app"
ditto -x -k "$TMP/feditracker.zip" "$APPS"
for name in feditracker FediTracker; do
  if [ -d "$APPS/$name.app" ]; then
    open "$APPS/$name.app"
    break
  fi
done

echo "Done. feditracker is in ~/Applications, and its icon is in the menu bar at the top right."
