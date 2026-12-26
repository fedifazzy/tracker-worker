#!/usr/bin/bash

if [ "$TORRENT_CLIENT" != "transmission" ]; then
  # The profile lives on the state volume, next to the worker's key. It used to
  # be in /config, which docker-compose.yml never put on a volume, so every
  # update of the image could lose the list of torrents. What is still in
  # /config is carried over once.
  PROFILE=/var/lib/transmission-daemon/qbittorrent
  if [ ! -d "$PROFILE/qBittorrent" ] && [ -d /config/qBittorrent ]; then
    mkdir -p "$PROFILE" && cp -a /config/qBittorrent "$PROFILE/"
  fi

  mkdir -p "$PROFILE/qBittorrent/config"
  # Copied rather than mounted so a restart does not undo qBittorrent's own
  # edits to the file, and so the container starts with sane defaults once.
  [ -f "$PROFILE/qBittorrent/config/qBittorrent.conf" ] ||
    cp /etc/qBittorrent.conf "$PROFILE/qBittorrent/config/qBittorrent.conf"
  qbittorrent-nox --profile="$PROFILE" --webui-port=8080 &
else
  service transmission-daemon start
fi

node /app/express/dist/index.js
