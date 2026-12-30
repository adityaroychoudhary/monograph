# Monograph

A local-first screen time tracker. Monograph records which apps you use and for how long, lets you sort them into **personal** and **work** groups, and charts the result over days, weeks, months and years.

All data stays on your machine in a single SQLite file. Nothing is sent anywhere.

The live database is stored at `~/.local/share/com.adi.monograph/tracker.db` on Linux. In the app's **Database** settings, **Export backup** saves a portable SQLite snapshot to your Downloads folder. Move that `.sqlite` file to another machine and choose **Import backup** there. Import merges the apps, groups, tracking choices, and usage history into that machine's database; importing the same backup again skips duplicate sessions.

## Features

- Tracks the focused app in the background, as a session with a start and end time
- Choose exactly which apps are tracked with a checkbox; everything else is ignored
- Assign tracked apps to **personal** or **work**. Groups are applied when the chart is drawn, so reassigning an app also updates its history
- Step chart with two lines (work solid, personal dashed) and Day / Week / Month / Year views with back/forward navigation
- Runs in the background: closing the window hides it, and an optional "Start at login" setting launches it hidden
- Single instance: launching Monograph again just brings up the running one
- Records only the app identifier, never window titles or page contents

## Platform support

The installable package currently targets 64-bit Arch Linux. Niri Wayland is tested. An X11 watcher is included but has not been tested on other machines. Other Wayland compositors (including GNOME, KDE, Sway, and Hyprland) are not supported yet because they do not expose the focused app through the current watcher.

The X11 watcher uses `active-win-pos-rs`; Niri uses `niri msg`. These implementations live in [`src-tauri/src/watcher.rs`](src-tauri/src/watcher.rs).

## Tech stack

- [Tauri v2](https://tauri.app) (Rust backend, system webview)
- React + TypeScript + Vite
- SQLite via [rusqlite](https://github.com/rusqlite/rusqlite)
- [Recharts](https://recharts.org) for the chart

## Install on Arch Linux

Install Monograph from this repository with `makepkg`. It builds a native Arch package, installs a launcher in your application menu, and adds the app icon:

```bash
sudo pacman -S --needed git base-devel
git clone https://github.com/adityaroychoudhary/monograph.git
cd monograph/packaging/arch
makepkg -si
```

Launch **Monograph** from your application menu. Open the app, enable the apps you want to track, and assign each to Work or Personal. Monograph discovers apps as they become focused and begins recording an app after you enable it. Use **Launch at login** if you want it to start automatically. Closing the window leaves it running in the tray; choose **Quit Monograph** from the tray menu to stop it completely.

The package uses the system WebKitGTK runtime, which pacman installs as a package dependency. Focused-app detection on Wayland currently requires Niri; X11 support is included but untested.

## Build and run from source

### Prerequisites

Arch Linux:

```bash
sudo pacman -S --needed webkit2gtk-4.1 base-devel curl wget file openssl \
  appmenu-gtk-module libappindicator-gtk3 librsvg xdotool rustup nodejs npm
rustup default stable
```

Other platforms: follow the [Tauri prerequisites guide](https://v2.tauri.app/start/prerequisites/).

### Run in development

```bash
git clone https://github.com/adityaroychoudhary/monograph.git
cd monograph
npm install
npm run tauri dev
```

### Build a release binary

```bash
npm run tauri build -- --no-bundle
```

To build an installable Arch package, use the `makepkg -si` steps above. For local development, use `npm run tauri dev`.

### Tray and window access

Closing the window keeps Monograph running in the background. If your desktop has no system tray (for example niri without a bar), run `monograph` again to bring the window back, and bind it to a key. In niri:

```kdl
binds {
    Mod+Shift+M { spawn "/home/<you>/.local/bin/monograph"; }
}
```

To quit completely, use the tray menu or `pkill monograph`.

## Your data

The database is a normal SQLite file:

| OS | Location |
|---|---|
| Linux | `~/.local/share/com.adi.monograph/tracker.db` |

Use the in-app backup actions to move history between machines. The export is a standalone snapshot, so it can be copied while Monograph is running. Keep the original backup somewhere safe before moving or reinstalling the app.

Schema:

```sql
apps(name TEXT PRIMARY KEY, grp TEXT, tracked INTEGER)
sessions(id INTEGER PRIMARY KEY, app TEXT, started_at INTEGER, ended_at INTEGER)  -- unix ms
```

Because raw sessions are stored, you can analyse them with anything that reads SQLite:

```bash
# export to CSV
sqlite3 -header -csv ~/.local/share/com.adi.monograph/tracker.db \
  "SELECT s.started_at, s.ended_at, s.app, a.grp
   FROM sessions s JOIN apps a ON a.name = s.app" > sessions.csv

# safe backup while the app is running
sqlite3 ~/.local/share/com.adi.monograph/tracker.db ".backup monograph-backup.db"
```

## Known limitations

- Browser profiles cannot be told apart, so a browser is tracked as one app
- There is no idle detection yet, so time while you are away from the keyboard still counts
- Only Niri is supported on Wayland for now

## Roadmap

- [ ] Idle detection
- [ ] Watchers for Hyprland, Sway, GNOME and KDE
- [ ] In-app export and quit button
- [ ] Per-app breakdown charts
- [ ] Testing and fixes on Windows and macOS
- [ ] AUR package

## License

MIT. See [LICENSE](LICENSE).
