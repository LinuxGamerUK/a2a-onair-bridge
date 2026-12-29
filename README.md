# a2a-onair-bridge

Read-only helper for MSFS 2024 that turns an **OnAir Company** flight dispatch
into the exact numbers to enter in the **A2A EFB tablet** (FUEL page + PAYLOAD
page), then shows what OnAir itself sees. Supports the **A2A Piper PA-24-250
Comanche** and the **A2A Piper PA-60-600 Aerostar**.

It exists because OnAir blocks auto-load for these A2A types
(`disableAutoSet`, `disableAutoSetFuel`, `disableAutoSetPayload` are set for
those add-ons), so OnAir only *reads* the simulator's payload and fuel and the
load has to be entered by hand in the A2A tablet. When `Accusim.wasm` fails
(`Accusim.logic` / AsoboReport shows `Dirty`), the tablet can show numbers
while the simulator keeps stale station weights — this tool shows the real sim
state next to the plan.

Two pieces:

1. **The bridge** — a small process on the same Windows PC as MSFS. Reads
   OnAir's plan and the simulator state, serves a dashboard at
   `http://127.0.0.1:8791/` (and JSON at `/api/state`). Shipped as a
   single-file exe (Node SEA) for the installer, or run from source with Node.
2. **The EFB app** (`OnAir Loadsheet`) — a native MSFS 2024 default-EFB app that
   displays the same load sheet inside the sim's EFB tablet and picks up the
   bridge's output every 2 seconds.

Nothing is written to MSFS, OnAir or SimBrief.

## Install (Windows — no Node needed)

> **Platform support:**
> - **Windows** — tested with the **Steam (PC) version** of Microsoft Flight
>   Simulator 2024. The **Microsoft Store / Xbox Game Pass (PC)** version is
>   not tested yet — support is planned / coming soon (the installer already
>   tries the Store paths, but it hasn't been verified against a Store install).
> - **Linux (Steam/Proton)** — an **experimental** build is in the Releases
>   (`OnAirLoadSheet-Linux-<version>.tar.gz`); see
>   [Install (Linux — experimental)](#install-linux--experimental) and
>   [`linux/README-Linux.md`](linux/README-Linux.md).

1. Download `OnAirLoadSheet-Setup-<version>.exe` from **Releases**.
2. Run it. Per-user, no admin needed. It:
   - copies the **OnAir Loadsheet** EFB package into the sim's Community
     folder (found from `InstalledPackagesPath` in `UserCfg.opt`);
   - installs `onair-a2a-bridge.exe` (single file, Node runtime embedded) to
     `%LOCALAPPDATA%\Programs\OnAirLoadSheet`;
   - adds a `<Launch.Addon>` entry to
     `%APPDATA%\Microsoft Flight Simulator 2024\EXE.xml`, so MSFS starts the
     bridge with the sim and the bridge exits shortly after the sim closes.
3. Restart MSFS. EFB → app list → **OnAir Loadsheet** (fuel-drop icon).
   Dashboard while it runs: <http://127.0.0.1:8791/>.

The bridge exe is built as a **GUI-subsystem binary — no console window ever
appears**. The copy MSFS launches via EXE.xml is **dormant until a Comanche or
Aerostar is loaded**: it only opens the dashboard/API server and the OnAir
Companion link once a supported aircraft is active, shuts them down again if
you switch to another aircraft, and exits ~1 min after the sim closes. (It has
to exist during the sim session to notice the aircraft change — that's the
SimConnect watch — but with no window and nothing running until an A2A type is
loaded.)

Uninstall from Settings → Apps → *OnAir A2A Load Sheet Bridge* (removes the
exe, the EFB package and the EXE.xml entry). Bridge log:
`%LOCALAPPDATA%\OnAirLoadSheet\bridge.log`.

Requirements at run time: **Steam (PC) version** of MSFS 2024 (the Microsoft
Store / Xbox Game Pass PC version is untested — coming soon) with an A2A
Comanche 250 or Aerostar 600 installed; OnAir Company + its Companion running
on the same PC (the bridge reads the Companion's loopback WebSocket
`127.0.0.1:11010` using the token in
`%APPDATA%\onair-companion\minimap-panel-token.txt`). SimBrief is optional.
The bridge from source needs Node 20+; the installed exe embeds Node.

## Install (Linux — experimental)

For **MSFS 2024 on Steam running through Proton** (Steam appid 2537590) with
the Linux **OnAir Companion** app. Same bridge code, same EFB app; the
differences are paths and transport:

```bash
tar -xzf OnAirLoadSheet-Linux-<version>.tar.gz
cd OnAirLoadSheet-Linux-<version>
./install.sh
```

The installer finds the MSFS Proton prefix, copies the EFB package into the
sim's `Packages/Community`, installs the ELF bridge to
`~/.local/share/onair-loadsheet/`, switches the sim's local IPv4 SimConnect
port off privileged 500 to **5111** (backup kept) and writes
`~/.config/onair-loadsheet/simconnect.json`. Then paste the printed line into
Steam → MSFS 2024 → Properties → Launch Options:

```
~/.config/onair-loadsheet/launch-with-bridge.sh %command%
```

That auto-starts the bridge with the sim (it exits ~1 min after the sim
closes) and — as on Windows — keeps it dormant until a Comanche/Aerostar is
loaded. The dashboard is still `http://127.0.0.1:8791/`; log is
`~/.local/state/onair-loadsheet/bridge.log`. OnAir's token is discovered in
`~/.config/onair-companion` (or Wine/Proton prefixes; override with
`ONAIR_COMPANION_DIR`). Full detail, troubleshooting and the "known unknowns"
list are in [`linux/README-Linux.md`](linux/README-Linux.md).

**Status: experimental** — built and smoke-tested on Linux, not yet flown in a
real Proton MSFS session by the author. Please report issues.

## Supported aircraft

| | A2A PA-24-250 Comanche | A2A PA-60-600 Aerostar |
|---|---|---|
| Tablet seats | `PILOT`, `CO-PILOT`, `REAR L`, `REAR R` | `PILOT`, `CO-PILOT`, `FWD L`, `FWD R`, `AFT L`, `AFT R` |
| Tablet baggage | `BAGGAGE` (`Baggage` station) | `BAGGAGE` (`Baggages` station) |
| Tablet fuel tanks | `LEFT TIP` 15 · `LEFT WING` 30 · `RIGHT WING` 30 · `RIGHT TIP` 15 (usable 86 gal) | `LEFT WING` 62 · `RIGHT WING` 62 · `FUSELAGE` 41.5 (usable 165.5 gal; sim capacities 66.5/66.5/44) |
| Hidden stations (counted by OnAir, not in the tablet) | `Lubr. oil` ≈ 14 lb, `Left/Right tip tank` 12 lb each | `Eng1 Lubr. oil` ≈ 16.4 lb, `Eng2 Lubr. oil` ≈ 16.4 lb |
| CG telemetry | Accu-Sim `L:CoG` / `L:CoGmin` / `L:CoGmax` (shown with ✓ / ✗ envelope check) | same |

An aircraft that matches neither type shows an "unsupported aircraft" note
instead of the load sheet.

## What the bridge reads

| Source | Data |
|---|---|
| **SimConnect** (read-only) | payload stations (names + weights), every standard fuel tank (quantity + capacity), totals, empty weight, design speed, estimated fuel flow, plus A2A's CG telemetry (`L:CoG*` through SimConnect) |
| **OnAir Companion** loopback WS | OnAir's own view: `payload.dueLbs / simLbs / ok / crewLbs / paxLbs / cargoLbs`, flight plan, tracking button state + blocked hint |
| **SimBrief** (optional) | public OFP XML by the Companion's `simbriefAlias`; its block fuel is used only when its origin/destination match the OnAir flight plan |

## Reading the load sheet

- **FUEL**: target is SimBrief's OFP block fuel (matching route) or, without
  one, a leg + 30 min reserve estimate from the sim's cruise speed and fuel
  flow. It is split wings-first (balanced), overflow into the second fill
  group (tip tanks on the Comanche, fuselage tank on the Aerostar), clamped to
  the aircraft's usable capacity.
- **PAYLOAD**: the controllable target is `duePayloadLbs − hiddenStationsLbs`,
  because OnAir's payload measurement sums **every** payload station
  (including A2A's hidden oil and tank-weight stations). People are seated at
  190 lb each (the constant OnAir uses); cargo goes to baggage up to the soft
  200 lb limit; any gap is water-filled across the seats (lightest first, up to
  250 lb) and then baggage. The projected "OnAir will see" payload is shown
  alongside.

### What OnAir actually checks (from Companion 1.0.517)

- Payload at Start Tracking: `simPayload + max(5% · simPayload, 10 lb) ≥ duePayloadLbs`.
  The free-load margin is ±max(10 % of plan, 100 lb) (or ±30 % with "wide
  margin" enabled) — being short is what blocks.
- Fuel: the free-load fuel row is ±max(10 %/30 %, 100 gal) — for GA tank sizes
  that row effectively cannot fail. The binding check is "enough fuel for the
  route" (leg distance + reserve; SimBrief plan fuel when available).
- The optional Weight & Balance helper dialog has a stricter Validate
  (fuel ≤ dueFuel + 0.05 gal, payload within the pilot allowance window).

## EFB app

`efb-app/` builds **OnAir Loadsheet** — a native MSFS 2024 EFB app
(`html_ui/efb_ui/efb_apps/OnAirLoadsheetApp`). It shows up in the default EFB's
app list and polls the bridge every 2 s.

<p><img src="docs/efb-app-screenshot.png" width="400" alt="OnAir Loadsheet in the MSFS 2024 EFB"></p>

*OnAir Loadsheet inside the default EFB (A2A Comanche): exact tank/baggage
numbers to type into the A2A tablet, and OnAir's own view — here the warning
state where the simulator's payload does not yet match the plan.*

The installer handles the Community folder copy. Manual install: copy
`efb-app/dist-package/onair-loadsheet-efb/` (prebuilt in the repo) into
`%APPDATA%\Microsoft Flight Simulator 2024\Packages\Community\` and restart
MSFS.

To rebuild the EFB package from source:

```
cd efb-app
npm install          # @microsoft/msfs-efb-api, @microsoft/msfs-sdk, esbuild
npm run build        # esbuild -> dist/OnAirLoadsheetApp.js (+ css, icon)
npm run package      # -> dist-package/onair-loadsheet-efb
```

Notes:

- `@microsoft/msfs-sdk` is aliased to `src/msfs-sdk-shim.js`
  (`module.exports = globalThis.msfssdk;`) — the EFB runtime exposes the
  avionics SDK as the global `msfssdk`; the bundle only carries the MIT-licensed
  `@microsoft/msfs-efb-api` code, not the SDK.
- The app class name, its folder name and the output JS name must all match
  (`OnAirLoadsheetApp`); CSS selectors are scoped under
  `.efb-view.OnAirLoadsheetApp`. esbuild runs with `keepNames: true` (the class
  name is the EFB's internal id), and the page component provides the
  `onOpen/onClose/onResume/onPause/onUpdate` lifecycle hooks the EFB's
  `AppViewService` calls unconditionally.
- The manifest uses `package_order_hint: "UI_PATCH"` and `layout.json` lists
  each content file with its exact byte size.

## Running from source / building a release

```
npm install
npm start                 # node bridge.js  (dashboard http://127.0.0.1:8791/)
```

The bridge accepts `--version`, `--add-autostart` / `--remove-autostart`
(merge/remove its `<Launch.Addon>` in EXE.xml), `--log` (tee to
`%LOCALAPPDATA%\OnAirLoadSheet\bridge.log`) and `--autostart` (as EXE.xml
passes it: also logs, and exits when the sim goes away).

Release build (Linux host with Node 22, Docker-based `devtools`, and Nix for
NSIS):

```
bash scripts/build-release.sh
```

which runs `efb-app` packaging, `scripts/build-exe.mjs` (esbuild bundle →
Node SEA blob → injected into the matching Windows `node.exe` from nodejs.org
via `postject`) and compiles `installer/installer.nsi` with `makensis` into
`dist-release/OnAirLoadSheet-Setup-<version>.exe`.

## Repository layout

| Path | Purpose |
|---|---|
| `bridge.js` | Node process: SimConnect + Companion WS + SimBrief fetch + HTTP server |
| `public/index.html` | dashboard (polls `/api/state`; embedded into the exe at build time) |
| `efb-app/` | MSFS 2024 EFB app (source, build scripts, prebuilt package) |
| `scripts/build-exe.mjs` | single-file exe build (Node SEA + postject; Windows exe and `--linux` ELF) |
| `scripts/build-release.sh` | full release build (EFB package + both exes + NSIS installer + Linux tarball) |
| `installer/installer.nsi` | NSIS installer (Community package, exe, EXE.xml entry) |
| `linux/install.sh`, `linux/uninstall.sh`, `linux/README-Linux.md` | Linux (Steam/Proton) installer, uninstaller and guide |
| `start-bridge.cmd` | Windows launcher for running from source |

## Changelog

- **0.2.2** — no console window (Windows exe built as GUI-subsystem PE; console
  output goes to the log file); the EXE.xml auto-start instance is now dormant
  until a Comanche/Aerostar is loaded — dashboard/API + OnAir link only run
  while a supported aircraft is active; same gating on the Linux wrapper.
- **0.2.1** — **experimental Linux (Steam/Proton) build**: ELF single-file
  bridge, Linux installer script, SimConnect over TCP (edits `SimConnect.xml`
  port 5111), OnAir token autodiscovery on Linux, Steam Launch Options
  auto-start wrapper, `--linux-setup`; EFB manifest title now "OnAir Loadsheet"
  and package version 0.2.1. Windows build rebuilt from the same source.
- **0.2.0** — A2A Piper Aerostar 600 support (6 seats, 3 tanks, CG check);
  single-file Windows exe (Node SEA, no Node install); NSIS installer that
  installs the EFB package and auto-starts the bridge with MSFS via EXE.xml.
- **0.1.0** — initial release: Comanche load sheet bridge + dashboard +
  native default-EFB app.

## Licence

MIT — see [LICENSE](LICENSE).

Third-party packages: `node-simconnect` (LGPL-3.0), `ws` (MIT),
`@microsoft/msfs-efb-api` (MIT), `esbuild` (MIT), `postject` (MIT),
NSIS (zlib/libpng licence) for the installer.
