#!/bin/sh
# FediTracker for macOS, installed with one line in Terminal:
#
#   curl -fsSL https://raw.githubusercontent.com/fedifazzy/tracker-worker/main/app/install.sh | sh
#
# Downloaded by curl rather than by a browser, the app carries no quarantine
# flag, so macOS runs it with the free signature it has, without a warning.
set -eu

REPO=fedifazzy/tracker-worker
APP="$HOME/Applications/FediTracker.app"

if [ "$(uname -s)" != Darwin ]; then
  echo "FediTracker — приложение для macOS."
  exit 1
fi
if [ "$(uname -m)" != arm64 ]; then
  echo "Пока есть сборка только для маков на Apple Silicon (M1 и новее)."
  exit 1
fi
# Qt inside qBittorrent starts on 14.4 and later.
version=$(sw_vers -productVersion)
major=$(echo "$version" | cut -d. -f1)
minor=$(echo "$version" | cut -d. -f2)
if [ "$major" -lt 14 ] || { [ "$major" -eq 14 ] && [ "${minor:-0}" -lt 4 ]; }; then
  echo "Нужна macOS 14.4 или новее, а здесь $version. Обновить её можно в Системных настройках."
  exit 1
fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

echo "Скачиваю FediTracker…"
curl -fL --progress-bar "https://github.com/$REPO/releases/latest/download/FediTracker-arm64.zip" -o "$TMP/FediTracker.zip"

# A copy that is running is asked to quit, so that it stops its qBittorrent
# properly before the new one starts.
if pgrep -xq FediTracker; then
  osascript -e 'tell application "FediTracker" to quit' >/dev/null 2>&1 || true
  i=0
  while pgrep -xq FediTracker && [ "$i" -lt 20 ]; do
    sleep 1
    i=$((i + 1))
  done
fi

mkdir -p "$HOME/Applications"
rm -rf "$APP"
ditto -x -k "$TMP/FediTracker.zip" "$HOME/Applications"
open "$APP"

echo "Готово. FediTracker лежит в ~/Applications, его значок — в строке меню вверху справа."
