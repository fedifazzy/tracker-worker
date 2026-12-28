# feditracker worker

The Telegram bot [@feditracker_bot](https://t.me/feditracker_bot) finds films, series, music and
the rest on torrent trackers. The downloading happens on your own computer: this worker takes what
you pick in the bot, downloads it with qBittorrent and can play it on your TV.

There are two ways to run it:

- **[The macOS app](#macos-app)**: an icon in the menu bar with qBittorrent inside. Nothing else to
  install, no settings.
- **[Docker](#docker-linux-nas-raspberry-pi)** on Linux, a NAS or a Raspberry Pi.

## macOS app

For Macs with Apple Silicon (M1 or later) and macOS 14.4 or later.

### Install

Paste this line into Terminal and press Return:

```sh
curl -fsSL https://raw.githubusercontent.com/fedifazzy/tracker-worker/main/app/install.sh | sh
```

The app goes to `~/Applications`, and its icon appears in the menu bar at the top right. It is
installed from Terminal rather than downloaded in a browser because it has no Apple Developer
signature: macOS blocks such an app when a browser has downloaded it, and runs it when `curl` has.

### Connect

At the first start a window opens with **Connect** and a QR code for your phone. Either one opens
the bot: press **Start** there, and the bot answers that the Mac is connected. From then on what
you download in the bot goes to this Mac, into `~/feditracker`.

### What is in the menu

| Item | What it does |
| --- | --- |
| Search and downloads… | A window with the same app as in Telegram: search, this Mac's downloads, settings. Until the Mac is connected, **Connect…** is here instead |
| Open downloads folder | `~/feditracker`, or the folder you chose |
| Choose folder… | Where new downloads go. Those already there stay where they are |
| Open the bot | The bot in Telegram |
| TV → Find TVs… | Finds the TVs on your network and lets you choose one to play films on |
| Start at login | Starts the app when you log in |
| Disconnect this Mac… | The bot stops sending downloads here, and everyone you shared the Mac with loses access |
| Show log | `~/Library/Logs/feditracker/app.log` |
| Quit | Stops the app and qBittorrent. Downloads carry on at the next start |

### Search and downloads

The window is the bot's own app, the same as in Telegram, with three tabs:

- **Search** finds things as a message to the bot would.
- **Downloads** shows this Mac's downloads. Each one can be given a priority, played on the TV,
  shown in Finder or deleted.
- **Settings** has the language, weekly recommendations and the history of your downloads.

It is in English unless you choose Russian in Settings. ⌘Q closes the window rather than quitting,
so that downloads go on.

### TV

Choose your TV once in **TV → Find TVs…**. After that, **Play on TV** for a download plays it there
from this Mac, even before it has finished downloading. The TV has to be on the same network. On
macOS 15 and later the first search makes macOS ask whether the app may find devices on your local
network: allow it, then choose **Find TVs…** again.

### Updates

From version 0.4.1 the app updates itself. When it starts, and every six hours after that, it
checks for a new release on GitHub and downloads it. It installs the update once nothing is
downloading, nothing is playing on the TV and its window is closed, and then restarts in a few
seconds. The menu shows what is going on, and **Restart to update** does it right away.

If an update cannot be installed, the menu offers the install line instead. Paste it into
Terminal: it installs the latest version over the old one and keeps your downloads and the
connection to the bot. Versions before 0.4.1 are updated the same way, once.

### Uninstall

1. Choose **Disconnect this Mac…** in the menu, so that the bot stops sending downloads to it.
2. Choose **Quit**.
3. Paste into Terminal:

   ```sh
   rm -rf ~/Applications/feditracker.app \
     ~/Library/"Application Support"/feditracker \
     ~/Library/Logs/feditracker \
     ~/Library/LaunchAgents/download.fedifazzy.feditracker.plist
   ```

What you downloaded stays in `~/feditracker`.

## Docker (Linux, NAS, Raspberry Pi)

### Start

```sh
mkdir feditracker && cd feditracker
curl -fsSLO https://raw.githubusercontent.com/fedifazzy/tracker-worker/main/docker-compose.yml
echo "WORKER_NAME=$(hostname)" > .env
docker compose up -d
```

This starts the worker with qBittorrent, and [watchtower](https://containrrr.dev/watchtower/),
which installs new versions of the worker as they come out. Downloads go to `./downloads`.

### Connect

At its first start the worker prints a link to the bot:

```sh
docker compose logs tracker-worker | grep t.me
```

Open the link and press **Start**, and the bot answers that the computer is connected. The worker
keeps its key and qBittorrent's list of torrents in the `transmission-state` volume, so they
survive updates. Keep that volume: without the key the worker has to be connected again.

### Settings

All of them are optional and go into `.env`:

| Variable | What it is |
| --- | --- |
| `WORKER_NAME` | The name the computer gets in the bot. Without it, the container's own name, which is random |
| `QBT_PASSWORD`, `QBT_USERNAME` | The password of qBittorrent's web interface, which is published on port 8080. **Set it**: the qBittorrent in the image comes with a password everyone knows. The worker applies it itself |
| `TORRENT_CLIENT` | `transmission` to use Transmission instead of qBittorrent. The image has both |
| `SEQUENTIAL_DOWNLOAD` | `false` to have qBittorrent download in the usual order instead of from the start, which is what lets a film play before it has finished |
| `STREAM_PORT` | The port of the stream server, below |
| `STREAM_HOST`, `DLNA_RENDERER_URL`, `DLNA_RENDERER_UDN` | Playing on a TV, below |
| `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET`, `S3_REGION` | Uploads finished downloads to S3 and deletes them from the computer |
| `TRACKER_API_URL` | The bot's server, if not `https://api.fedifazzy.download/worker` |

### Playing on a TV

With `STREAM_PORT`, `STREAM_HOST` and `DLNA_RENDERER_URL` set, **Play on TV** in the bot's app
plays a download on a UPnP/DLNA TV on your network. The worker gives the TV a link to its own
stream server, and the TV takes the film from there.

- `STREAM_HOST` is the address the TV should connect to, which is this machine's address on the
  local network. Inside a container the worker cannot find it out: it sees only the container's
  own address, which nothing else can reach.
- `DLNA_RENDERER_URL` is the TV's device description, something like `http://192.168.0.23:16150/`.
  If the TV stops answering there after a restart, it has probably moved to another port.
- `DLNA_RENDERER_UDN` is the TV's identity, such as `uuid:…`. With it the worker finds the TV again
  when its address moves, if it can reach the TV's network.

### Streaming to a player

With `STREAM_PORT` set (say `8765`), the worker serves the files of every torrent it has over HTTP,
at `http://<worker>:8765/t/<torrent-hash>/<file-index>`. Open that in VLC, Kodi or any DLNA player
on the same network.

A torrent that is still downloading works too. The final size is known from the torrent's
metadata, so a player treats it as an ordinary file it can seek in, and a read that reaches bytes
that have not arrived yet waits for them.

There is no password on the stream server: keep the port on your local network.

## Development

- `src/` is the worker, in TypeScript. Run the tests with `npx vitest run`. A push to `main` that
  changes `src/`, `docker/` or the npm files builds the Docker image, and watchtower installs it
  on every worker within five minutes.
- `app/` is the macOS app: Electron around the same worker, with qBittorrent built without a window.
  It is built on a Mac by `.github/workflows/app.yaml`. A tag `app-v<version>`, the same version as
  in `app/package.json`, publishes a release, which is what the install line and the app's own
  updates take.

If you build your own image, keep `LANG` set to a UTF-8 locale. qBittorrent is a Qt application
and passes file names through the locale, so without one it writes non-ASCII names as question
marks and then cannot find the files it has just written.

## (Not so) important notice

I wouldn't mind being invited for a beer.
