<div align="center">

<img src="docs/banner.png" alt="ninjarr" width="420">

**Your own streaming service, built by one command.**
Ask for a show, and a minute later it plays in Emby. Nothing is downloaded.

[![License: MIT](https://img.shields.io/badge/license-MIT-f0621a.svg?style=for-the-badge)](LICENSE)
[![Shell](https://img.shields.io/badge/shell-bash-f0621a.svg?style=for-the-badge&logo=gnubash&logoColor=white)](bootstrap.sh)
[![Docker](https://img.shields.io/badge/docker-compose-f0621a.svg?style=for-the-badge&logo=docker&logoColor=white)](compose/stack.yml)

</div>

---

ninjarr turns a fresh Debian or Ubuntu VM into a complete home media server. You answer a few questions in your browser. ninjarr installs the apps, connects each one to the others, checks that the whole chain works, and then keeps it working.

Films and series come from **usenet** and are **streamed as you watch** instead of downloaded, so a library of thousands of episodes fits on a 40 GB disk.

<p align="center"><img src="docs/dojo.png" alt="Dojo's Home page: four things that need you, each with its buttons, one click to every app, and what's playing now" width="860"></p>

## What you get

- **Emby** to watch on your TV, phone or browser, and **Seerr** to ask for new films and series.
- **Dojo**, one calm control panel for the whole stack. It tells you what needs you, and stays quiet when nothing does.
- **Your language first.** Releases in your audio language win, then the best picture.
- **It heals itself.** Damaged or vanished releases are found and replaced without you.
- **Safe updates.** New app versions are tested every night before they reach you, and every update backs up first.
- **Optional:** live TV from your IPTV provider, HTTPS from outside your home, hardware transcoding, encrypted backups on Google Drive, and a page where the people who watch can report a broken file.

## How it works

```
 You ask in Seerr ─▶ Sonarr / Radarr find a release through Prowlarr and your indexer
                                   │
                                   ▼
                 AIOStreams checks it on your usenet provider
                 and puts a link to it in the library
                                   │
                                   ▼
                 Emby plays it; AIOStreams streams the bytes as you watch
```

Every part is a well-known open-source app. ninjarr is the glue: it sets them up, keeps them connected, and Dojo shows the chain as one thing.

> **Indexer rules:** some indexers forbid streaming tools. In ninjarr only Sonarr and Radarr talk to your indexer, exactly as in a normal download setup. Whether streaming is allowed is still between you and your indexer.

## What you need

- **A usenet provider** (Eweka, Newshosting, Easynews, …) and **an NZB indexer**.
- **A VM** with Debian 12/13 or Ubuntu 22.04+: 2 cores, 4 GB RAM, 40 GB disk. It must be a VM, not an LXC container, because AIOStreams needs FUSE.

## Install

**On Proxmox**, run this on the Proxmox host. It creates the VM for you:

```bash
curl -fsSLO https://raw.githubusercontent.com/DBCooperX/ninjarr/main/proxmox/create-vm.sh
chmod +x create-vm.sh && ./create-vm.sh
```

**On any other Debian or Ubuntu VM**, as root:

```bash
git clone https://github.com/DBCooperX/ninjarr.git /opt/ninjarr-src
cd /opt/ninjarr-src && ./bootstrap.sh
```

The terminal shows a link and a six-digit code. Open the link, enter the code, and answer the questions: your login, usenet provider, indexer and language. Every login is tested before anything is built. Press **Build** and watch it set itself up.

<p align="center"><img src="docs/demo.gif" alt="a first ninjarr run: a few questions, then the whole stack builds and wires itself" width="720"></p>

<p align="center"><img src="docs/setup.png" alt="ninjarr's setup in the browser: picking the usenet provider" width="640"></p>

When it's done:

| Open | Address | For |
|---|---|---|
| **Emby** | `http://<vm>:8096` | Watching |
| **Seerr** | `http://<vm>:5055` | Asking for films and series |
| **Dojo** | `http://<vm>:1337` | Everything else |

One username and password works everywhere. The other apps (Sonarr, Radarr, Prowlarr, Bazarr, AIOStreams) are one click away on Dojo's Home. The only thing left for you is Emby accounts for the rest of the household.

## Dojo

Dojo has five pages. Each one starts with at most three numbers, then only what needs you, and folds everything else away under a one-line summary. A small number on the menu tells you which page has something waiting.

| Page | Answers |
|---|---|
| **Home** | Does anything need me? One list from every app, each item with its button. Below it: every app one click away, who's watching now, the week in three numbers, and the chain from request to play. |
| **Library** | Are the files healthy and complete? Every damaged copy and what became of it in one list, plus what's still missing, requests, indexers and the checks that run in the background. |
| **Watching** | Who watched what, and how it played. |
| **Server** | Updates, backups, each app's address and memory, the VM itself, and the tools. |
| **Settings** | Every setup answer, editable and tested. *Save and apply* re-wires the apps. Under *Account* you change the password, for every app at once. |

<p align="center"><img src="docs/library.png" alt="Dojo's Library page: three numbers, the things that need you, and the list of what ninjarr did" width="860"></p>

**Every title has a story.** Tap a film or series anywhere in Dojo, or press *Find a title* (the magnifier, or `/` on a keyboard) and type any name it goes by. You see what happened to it across all the apps, in order: who asked for it, which release was picked, when it arrived, who reported a problem, what was replaced, and who watched it. Every such page has its own address, so you can bookmark it.

<p align="center">
<img src="docs/title.png" alt="A title's story: requested, release picked, in the library, a report, replaced, and watched to the end" width="620">
<img src="docs/home-phone.png" alt="Dojo's Home page on a phone" width="230">
</p>

**On your phone,** add Dojo to the home screen and it opens like an app. Under Settings → Notifications, turn on push notifications for things like *something broke*, *your request is ready* or *someone started watching*. They arrive even away from home. Both need [Dojo over HTTPS](#access-from-outside).

**Dojo is home-network only.** It can change settings, so it's never exposed to the internet. Treat its login like the VM's root password.

## It heals itself

Some copies on usenet are damaged: they skip, stop early or jump to the end. ninjarr finds them in three ways and has Sonarr or Radarr fetch a working copy:

- **AIOStreams' full check** asks your usenet provider for every part of each release, before Sonarr or Radarr takes it and again later: new releases often, older ones once a month, whatever is playing first. Missing parts are rebuilt from the release's recovery files where possible (`REPAIR_DAMAGED='no'` turns that off).
- **While someone plays,** ninjarr reads AIOStreams' log every 5 minutes. A file that broke there is then read **whole**, through Emby's own player, one file at a time and only while nobody watches. Only damage found in that read gets the release replaced (at most 10 a day); a file that plays through stays. A file that can't be settled waits on Home with *Replace* and *Keep*. Under Settings → Damaged copies you can have every one wait for you instead.
- **The people who watch** can report a problem themselves (below).

Dojo → Library lists every one of these in a single list, *What ninjarr did*, and *Check whole library* there has every release checked again right away.

Releases with file names in an old encoding (an umlaut shows as `�`) get stuck at "Downloaded - Importing" in Sonarr or Radarr. After 15 minutes ninjarr imports them itself under a cleaned name; Home has *Fix now* to skip the wait.

Episodes of a season pack posted as plain `.mkv` files (no RAR) come out of AIOStreams listed some 3% bigger than they are. A TV that asks for that missing end waits, then gives up playing the file as is and has Emby convert it. Every 5 minutes ninjarr reads the header of each such file in the library, which says where the video really ends, and sets AIOStreams' size to that.

A player that goes away without saying it stopped (a phone locked mid-episode, a browser tab left open) can stay on Emby's dashboard as *playing* for hours, its clock stuck at the end. Emby can't end it on its own, so after 30 minutes without a word from that player, ninjarr reports it stopped the way the player would have. The viewer's resume point stays where it was. A TV left on the last seconds of an episode keeps saying it plays; after 30 minutes there without moving, ninjarr sends it Emby's own Stop. A paused player is left alone while it still checks in; one silent for 2 hours (a TV switched off while paused) is ended too, its resume point kept.

## A page for the people who watch

Turn it on in Dojo → Settings → Report a problem. The people in your household sign in with their Emby login at port 1338 (or `https://help.<your domain>`), see what they played last, and report that it stops or hangs, has the wrong language, or is the wrong film or episode.

The host checks the file the same way as above. A damaged copy or a missing language comes with a *Replace* button; otherwise they're told the file is fine and what likely went wrong on their side, and can still *Replace anyway*. For an episode they choose what goes: just it, its season or the whole series. A wrong film or episode waits for you in Dojo unless they replace it themselves. The page runs in its own container, with no ninjarr settings or API keys.

## Access from outside

Give ninjarr a domain in Dojo → Settings → Away from home. Emby and Seerr then get HTTPS addresses with free certificates: `emby.` and `request.<domain>`, the page for the people who watch `help.<domain>`. AIOStreams can have `stream.<domain>` too, but like Dojo it only answers devices on your home network: its dashboard takes your admin login, and nothing outside needs it.

1. Add **DNS records** for those names, pointing at your home's public IP.
2. **Forward TCP 80 and 443** on your router to the VM.
3. Optionally, at home, point the same names at the VM in AdGuard, Pi-hole or your router.

*Check DNS* in Settings tests it. Switch on *Dojo too* for `https://dojo.<domain>`; it still only answers devices on your home network, which is all a phone needs to install it and get notifications.

Every port is published on IPv4 only, so "home network only" can't be slipped past over IPv6. Browsers are told to stay on HTTPS, and Caddy logs each visit to `appdata/caddy/data/logs/access.log` (the last 50 MB, players' keys blanked), so you can see if someone guesses at a login. Your admin password is the login for Emby and Seerr from anywhere: make it long (12+ characters) and use it nowhere else.

**Other web apps** in your home can use the same Caddy: in Settings → Other web apps, enter the address (`wiki.example.org`) and where the app runs (`10.0.0.50:8080`, or `https://…` for an app that only speaks HTTPS). *Home network only* turns away visits from the internet.

<details>
<summary>No certificate? (<code>ERR_SSL_PROTOCOL_ERROR</code>)</summary>

`sudo docker logs caddy 2>&1 | grep -i error` says why. Usually the ports still point at another machine or a DNS record is missing. Fix it, then `sudo docker restart caddy`.
</details>

## Live TV

Turn on live TV in the setup or in Dojo → Settings. ninjarr adds [Dispatcharr](https://github.com/Dispatcharr/Dispatcharr) with your IPTV provider and its guide, and makes it Emby's tuner. Then pick your channels in Dispatcharr → **Channels**. Emby needs **Emby Premiere** to show live TV.

## Hardware transcoding

When a device can't play a file directly, Emby converts it. On the CPU that can take a whole core per stream; on an Intel or AMD GPU, only a few percent.

1. **On Proxmox:** enable VT-d (Intel) or AMD-Vi in the BIOS, add `intel_iommu=on iommu=pt` to the host's kernel options, and give the GPU to the VM (Hardware → Add → PCI Device).
2. **In Dojo:** press *Update*. ninjarr installs the drivers and asks for one restart.

Dojo → Watching → *How it plays* shows how much Emby had to convert, and why.

## Updates

- **ninjarr:** Dojo → Server shows when a new version is out and what's in it. *Update* backs up first, then moves every app to the versions tested for that release.
- **Tested app versions:** every night a bot builds the whole stack with the newest app images and runs every check, including a simulated AIOStreams outage that must not cost the library anything. What passes becomes a new ninjarr release by itself.
- **Can't wait?** Server → App versions lists newer versions. *Try it* upgrades one app and checks everything; if anything fails it rolls back on its own, and *Go back* undoes it later.
- **The VM** installs security updates every night and offers *Restart now* when one needs it.

## Backups

Every night ninjarr backs up the settings, every app's data and the watch history (usually a few MB) and keeps the last 7. Download one now and then, set `BACKUP_DIR` to a network share, or let ninjarr copy them to Google Drive.

To restore, on a fresh VM or the same one (nothing is downloaded again):

```bash
git clone https://github.com/DBCooperX/ninjarr.git /opt/ninjarr-src && cd /opt/ninjarr-src
./bootstrap.sh restore /path/to/ninjarr-20261022-043012.tar.gz
```

**Google Drive (optional).** Dojo → Server → Backups → *Connect* links your Drive once. From then on every backup is **encrypted** and copied to a `ninjarr-backups` folder; ninjarr only sees the files it creates there. Drive keeps as many as the VM (`DRIVE_KEEP` to change that), and deleting one in Dojo deletes its copy. When Google turns an upload away, ninjarr tries again after 1, 3 and 10 minutes, then every hour until the next backup, and tells you once if it still fails.

**Your own Google app.** ninjarr signs in to Drive through a Google app you make once (free, about 10 minutes). Without one it uses rclone's app, which every rclone user shares, so Google often turns copies away. Dojo shows these steps when you press *Connect*:

1. In [Google Cloud](https://console.cloud.google.com/projectcreate), create a project (for example *ninjarr*).
2. Enable the [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com).
3. In [Google Auth Platform](https://console.cloud.google.com/auth/overview), press *Get started*: name *ninjarr*, your email, audience *External*.
4. *Data Access* → *Add or remove scopes*: tick `…/auth/drive.file`, *Update*, *Save*.
5. *Branding*: a home page and a privacy policy link (any page of yours; a free GitHub Pages site works), and its domain under *Authorized domains*.
6. *Audience* → *Publish app*. Left in testing, Google signs ninjarr out every 7 days.
7. *Clients* → *Create client*, type *Desktop app*. Paste the Client ID and secret into Dojo (or `DRIVE_CLIENT_ID` / `DRIVE_CLIENT_SECRET` in ninjarr.env).

At the sign-in Google may say it hasn't verified the app: it's yours, so press *Advanced* → *Go to ninjarr*. ninjarr only sees the files the app it signed in with put there, so after switching apps the older copies stay in the folder until you delete them on drive.google.com, and restoring on a new machine needs the same Client ID and secret.

**Keep the passphrase** (Server → Backups → *Passphrase*) and your Google app's Client ID and secret in your password manager. Without them the copies can't be opened. On a fresh VM, run `./bootstrap.sh` and choose *Restore a backup from Google Drive* on the setup page.

<details>
<summary>Google Drive from the terminal</summary>

In Dojo, *Connect* shows Google's sign-in; afterwards the browser ends on a `127.0.0.1` page that doesn't load, and you paste its address back into Dojo. In the terminal, the sign-in opens on your PC through an SSH tunnel instead:

```bash
ssh -L 53682:127.0.0.1:53682 you@ninjarr.lan     # from your PC
cd /opt/ninjarr-src && sudo ./bootstrap.sh drive-setup
```

Open the `http://127.0.0.1:53682/auth…` link it shows, sign in and allow access. No SSH? Install rclone on a PC, run the `rclone authorize "drive" "…"` line drive-setup shows and pass what it prints: `sudo ./bootstrap.sh drive-setup '<that>'`.

To restore a copy by hand, download it from the `ninjarr-backups` folder and run `./bootstrap.sh restore ninjarr-20261022-043012.tar.gz.gpg`; it asks for the passphrase. To stop the copies, press *Disconnect* in Dojo or set `DRIVE_BACKUP='no'` in ninjarr.env.
</details>

## Reference

<details>
<summary>Terminal commands</summary>

```bash
./bootstrap.sh              # build, or repair anything that drifted
./bootstrap.sh doctor       # check the whole chain (safe to paste into bug reports)
./bootstrap.sh debug "Show S01E02"   # every app's logs on one title, last 24h (safe to paste)
./bootstrap.sh update       # back up, then update
./bootstrap.sh wire         # re-apply all settings
./bootstrap.sh backup       # back up now
./bootstrap.sh restore F    # restore a backup (a path, or a name from the backup folder)
./bootstrap.sh drive-setup  # copy every backup, encrypted, to Google Drive
./bootstrap.sh try-version sonarr 4.0.20.3014-ls329   # try a newer app, roll back if it fails
./bootstrap.sh revert-version sonarr                  # undo the try
./bootstrap.sh reconfigure  # answer the setup questions again
./bootstrap.sh status       # what's running
./bootstrap.sh down         # stop everything (data stays)
./bootstrap.sh --terminal   # set up in the terminal instead of the browser
```

`./create-vm.sh --env ninjarr.env` on Proxmox builds a whole VM unattended from a settings file; `ninjarr.env.example` lists every setting.
</details>

<details>
<summary>Quality rules</summary>

| | Score |
|---|---|
| Audio in your language | **+1000** |
| 4K | **+200** |
| AV1 (Apple TV, Nvidia Shield and older TVs can't play it directly) | **−300** |
| Dolby Vision without HDR, upscales, bad dubs, disc images, 3D | **never** |

So *German 4K* beats *German 1080p*, which beats *English 4K*. An English file is replaced as soon as one in your language appears. With a wait time set, other languages are only taken after the wait.

These rules are a quality profile called *ninjarr* in Sonarr and Radarr, which takes the place of the ones they come with. Profiles you make yourself stay, and so do the titles you put on them.
</details>

<details>
<summary>Good to know</summary>

- **It depends on usenet.** A rare title with no complete copy left can't be replaced.
- **Settings ninjarr manages are locked** in AIOStreams' dashboard. Change them in Dojo.
- **Every app has a memory ceiling.** One that runs away is stopped at its ceiling instead of freezing the VM, and Dojo tells you which. Raise one with e.g. `EMBY_MEM='8g'` in `ninjarr.env`.
- **Old app versions are cleared once a day.** The one each app ran before stays, so going back needs no download.
- **Sonarr and Radarr always ask for the login** in the browser, even at home.
- **Coming from SABnzbd and a NAS?** There's nothing to carry over. Build fresh and re-add series in batches.
- **Security:** Dojo has no Docker access and can't change ninjarr's files. It asks the host to run a fixed list of jobs, and the host checks every setting it hands over. `ninjarr.env` is read as plain settings, never run.
</details>

<details>
<summary>What's in the repo</summary>

```
bootstrap.sh              entry point: questions → host → containers → wiring → report
lib/                      the steps (setup, host, wiring, backup, updates, doctor, …)
compose/stack.yml         the containers
versions.env              the app versions this release was tested with
dojo/                     Dojo (Flask, no build step) and the setup's provider and indexer lists
proxmox/                  create-vm.sh and the new VM's first boot
ci/                       the nightly app-version bot
tests/                    the tests; tests/browser/serve.py shows Dojo with made-up data
docs/                     README images and the terminal demo
```
</details>

## Credit

ninjarr is just the glue. Support the people who built the parts:
[AIOStreams](https://github.com/Viren070/AIOStreams) ·
[Sonarr](https://github.com/Sonarr/Sonarr) ·
[Radarr](https://github.com/Radarr/Radarr) ·
[Prowlarr](https://github.com/Prowlarr/Prowlarr) ·
[Bazarr](https://github.com/morpheus65535/bazarr) ·
[Seerr](https://github.com/seerr-team/seerr) ·
[Emby](https://emby.media) ·
[Dispatcharr](https://github.com/Dispatcharr/Dispatcharr) ·
[Caddy](https://caddyserver.com) ·
[LinuxServer.io](https://www.linuxserver.io/)

MIT licensed, see [LICENSE](LICENSE).
