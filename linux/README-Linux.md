# OnAir A2A Load Sheet — Linux (Steam / Proton) · EXPERIMENTAL

The same bridge and the same **OnAir Loadsheet** EFB app as the Windows release,
packaged for Linux where **MSFS 2024 runs through Steam/Proton** and OnAir's
Companion runs natively.

> **Test status:** built and smoke-tested on Linux (config/port handling, the
> bridge starting, EFB package copying) but **not yet flown in a real
> Proton-hosted MSFS 2024 session** by the author. Please report anything that
> doesn't work — details at the bottom.

## What is different on Linux

| Piece | Windows | Linux (this package) |
|---|---|---|
| Bridge binary | `onair-a2a-bridge.exe` | `onair-a2a-bridge` (one ELF, Node embedded — no Node install) |
| SimConnect | MSFS named pipe (auto) | **TCP**: `SimConnect.xml` gets its local IPv4 port moved from `500` (privileged, can't bind under Proton) to `5111`; the bridge connects to `127.0.0.1:5111` (written to `~/.config/onair-loadsheet/simconnect.json`) |
| OnAir Companion token | `%APPDATA%\onair-companion\minimap-panel-token.txt` | discovered in `~/.config/onair-companion`, `~/.config/OnAir Companion`, Wine/Proton prefixes (`compatdata/*/…/AppData/Roaming/onair-companion`), … — override with `ONAIR_COMPANION_DIR=/path` |
| EFB package | `…\Packages\Community\onair-loadsheet-efb` | `<proton-prefix>/drive_c/users/steamuser/AppData/Roaming/Microsoft Flight Simulator 2024/Packages/Community/onair-loadsheet-efb` (read from `InstalledPackagesPath` in `UserCfg.opt`) |
| Auto-start | `EXE.xml` `<Launch.Addon>` (Windows MSFS) | **Steam Launch Options** wrapper `launch-with-bridge.sh %command%` (Starts the bridge, then the sim; the bridge exits ~1 min after the sim closes) |
| Dashboard | `http://127.0.0.1:8791/` | identical |
| Logs | `%LOCALAPPDATA%\OnAirLoadSheet\bridge.log` | `~/.local/state/onair-loadsheet/bridge.log` |

The EFB app itself is unchanged: it polls `http://127.0.0.1:8791/api/state` from
inside the sim's Coherent GT browser, which works the same under Proton.

## Requirements

- Linux x86_64 (glibc; built on Debian bookworm / Node 22 — Arch/Fedora/Ubuntu 24.04+ fine)
- **MSFS 2024 on Steam**, launched at least once through Proton so the
  `compatdata/2537590` prefix, `UserCfg.opt` and `SimConnect.xml` exist
- OnAir Company Companion **Linux** app (`.deb` or AppImage from
  <https://onair.company/downloads/>) running and signed in
- A2A Piper PA-24-250 Comanche or PA-60-600 Aerostar installed in the sim

## Install

```bash
tar -xzf OnAirLoadSheet-Linux-0.2.1.tar.gz
cd OnAirLoadSheet-Linux-0.2.1
./install.sh
```

The installer:

1. finds the MSFS 2024 Proton prefix (`…/steamapps/compatdata/2537590/pfx`),
2. copies `onair-loadsheet-efb` into the sim's `…/Packages/Community`,
3. installs the bridge to `~/.local/share/onair-loadsheet/onair-a2a-bridge`,
4. runs `onair-a2a-bridge --linux-setup <prefix>`:
   - edits the sim's `SimConnect.xml`: if the local IPv4 `SimConnect.Comm`
     entry uses a port below 1024 (the default is `500`) it changes it to
     `5111` (original kept as `SimConnect.xml.onair-backup`; entries for global
     IPv4/IPv6 and pipes are untouched). If there is no local IPv4 entry at all
     it adds one on `5111`.
   - writes `~/.config/onair-loadsheet/simconnect.json` (`{ "host": "127.0.0.1", "port": 5111 }`)
5. writes `~/.config/onair-loadsheet/launch-with-bridge.sh` and prints the
   Steam Launch Options line.

**Then, in Steam:** MSFS 2024 → Properties → Launch Options →

```
~/.config/onair-loadsheet/launch-with-bridge.sh %command%
```

**Restart MSFS.** That's it: the bridge starts with the sim; open the EFB →
**OnAir Loadsheet**; the dashboard is at <http://127.0.0.1:8791/>.

If SimConnect.xml didn't exist yet (the sim writes it on its first run), the
installer says so — start MSFS once, quit, then run:

```bash
~/.local/share/onair-loadsheet/onair-a2a-bridge --linux-setup \
  ~/.local/share/Steam/steamapps/compatdata/2537590/pfx
```

## Running without the Steam wrapper

```bash
~/.local/share/onair-loadsheet/onair-a2a-bridge --log      # tee to the log file
~/.local/share/onair-loadsheet/onair-a2a-bridge --autostart --log
```

Options: `--version`, `--log`, `--autostart` (as the wrapper uses; exits after
the sim is gone), `--linux-setup <prefix>`. (`--add-autostart`/`--remove-autostart`
are Windows EXE.xml only and refuse on Linux.)

## Troubleshooting

| Symptom | Check |
|---|---|
| dashboard `/api/state` → `sim.connected:false`, `sim.error` = connect ECONNREFUSED | Is MSFS running? Is the port in `~/.config/onair-loadsheet/simconnect.json` the same as the local IPv4 `<Port>` in the sim's `SimConnect.xml`? Re-run `--linux-setup <prefix>` and restart MSFS (it reads SimConnect.xml at start). |
| `onair.connected:false`, error mentions token | Find the Companion's data dir: `ls ~/.config/onair-companion/`. If the token is somewhere else, export `ONAIR_COMPANION_DIR=/that/dir` before launching Steam (or add the export to `launch-with-bridge.sh`). |
| EFB app missing in the sim | Confirm `<prefix>/drive_c/users/steamuser/AppData/Roaming/Microsoft Flight Simulator 2024/Packages/Community/onair-loadsheet-efb` exists; the app is only read at sim startup. |
| `--linux-setup` says SimConnect.xml not found | Launch MSFS 2024 once via Steam/Proton (so it generates the file), quit it, re-run the command. |
| Unsure the bridge started from Steam | Look at `~/.local/state/onair-loadsheet/bridge.log` (`[sim] connected` line) and `pgrep -af onair-a2a-bridge`. |

## Uninstall

```bash
~/.local/share/onair-loadsheet/uninstall.sh
```

Removes the bridge, config, the EFB package from Community and restores the
pre-install `SimConnect.xml` backup if one was made. Delete the Steam Launch
Option line by hand.

## Known unknowns / feedback wanted

- The OnAir Companion loopback WebSocket is expected to behave exactly as on
  Windows (`ws://127.0.0.1:11010/?t=<token>`, `Origin: coui://html_ui`). If the
  Linux Companion differs (port, origin check), the bridge will show
  `OnAir offline` with an error in `bridge.log` — report what it says.
- The Proton prefix layout assumes the Steam layout (`compatdata/2537590`, user
  `steamuser`, `AppData/Roaming/Microsoft Flight Simulator 2024`). Custom Steam
  library paths are handled from `libraryfolders.vdf`; non-Steam wrappers are not.
- Known external reference for the SimConnect-over-TCP fix under Proton:
  <https://brunofgmag.github.io/flightsim-on-linux/simconnect-tcp.html>
  (same diagnosis: the default IPv4 port 500 can't bind in the Linux container).

Please open an issue at <https://github.com/LinuxGamerUK/a2a-onair-bridge/issues>
with the relevant lines from `~/.local/state/onair-loadsheet/bridge.log`.
