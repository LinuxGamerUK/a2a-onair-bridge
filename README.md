# a2a-onair-bridge

Read-only helper for MSFS 2024 that turns an **OnAir Company** flight dispatch
into the exact numbers to enter in the **A2A Piper PA-24-250 Comanche**'s EFB
tablet (FUEL page + PAYLOAD page), then shows what OnAir itself sees.

It exists because OnAir blocks auto-load for the Comanche
(`disableAutoSet`, `disableAutoSetFuel`, `disableAutoSetPayload` are set for
that add-on), so OnAir only *reads* the simulator's payload and fuel and the
load has to be entered by hand in the A2A tablet. When `Accusim.wasm` fails
(`Accusim.logic` / AsoboReport shows `Dirty`), the tablet can show numbers
while the simulator keeps stale station weights — this tool shows the real sim
state next to the plan.

Two pieces:

1. **The bridge** — a small Node process on the same Windows PC as MSFS.
   Reads OnAir's plan and the simulator state, serves a dashboard at
   `http://127.0.0.1:8791/` (and JSON at `/api/state`).
2. **The EFB app** (`OnAir Loadsheet`) — a native MSFS 2024 default-EFB app that
   displays the same load sheet inside the sim's EFB tablet and picks up the
   bridge's output every 2 seconds.

Nothing is written to MSFS, OnAir or SimBrief.

## Requirements

- Windows, MSFS 2024 with the A2A Comanche 250 installed.
- OnAir Company + its Companion running (loopback WebSocket on `127.0.0.1:11010`,
  which the bridge reads; it finds the Companion's loopback token in
  `%APPDATA%\onair-companion\minimap-panel-token.txt`).
- Node.js 20 or newer.

## What the bridge reads

| Source | Data |
|---|---|
| **SimConnect** (read-only) | payload stations (names + weights), fuel per tank (gallons), totals, empty weight, CG %, design speed, estimated fuel flow |
| **OnAir Companion** loopback WS | OnAir's own view: `payload.dueLbs / simLbs / ok / crewLbs / paxLbs / cargoLbs`, flight plan, tracking button state + blocked hint |
| **SimBrief** (optional) | public OFP XML by the Companion's `simbriefAlias`; its block fuel is used only when its origin/destination match the OnAir flight plan |

## How to run

```
npm install
start-bridge.cmd        (Windows)   or   node bridge.js
```

Open **http://127.0.0.1:8791/** for the dashboard. Start it before or after
MSFS and OnAir — SimConnect retries every 5 s and the Companion WS every 3 s.

## Reading the dashboard / EFB app

**Enter in the A2A tablet**:

| Tablet page | Field | Value |
|---|---|---|
| FUEL | LEFT TIP / LEFT WING / RIGHT WING / RIGHT TIP (gal) | target fuel split wings-first (30 gal each), overflow into the tip tanks (15 gal each), max 86 gal usable |
| PAYLOAD | PILOT / CO-PILOT / REAR LEFT / REAR RIGHT (lb), BAGGAGE (lb) | OnAir's due payload minus the aircraft's hidden station weights (oil, tip tanks), crew/pax at 190 lb each — the same constant OnAir uses |

The target for the controllable stations is
`duePayloadLbs − hiddenStationsLbs`, because OnAir's payload measurement sums
**every** payload station (the Comanche has hidden stations such as
`Lubr. oil` 14.2 lb and `Left/Right tip tank` 12 lb each). The projected
"OnAir will see" payload is shown alongside the plan.

### What OnAir actually checks (from Companion 1.0.517)

- Payload at Start Tracking: `simPayload + max(5% · simPayload, 10 lb) ≥ duePayloadLbs`.
  The free-load margin is ±max(10 % of plan, 100 lb) (or ±30 % with "wide
  margin" enabled) — being short is what blocks.
- Fuel: the free-load fuel row is ±max(10 %/30 %, 100 gal) — for a 90 gal
  aircraft that row cannot fail. The binding check is "enough fuel for the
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

A prebuilt Community package is in `efb-app/dist-package/onair-loadsheet-efb/`
(the repo ships it built from source). To use it:

1. Copy the whole `onair-loadsheet-efb` folder into
   `%APPDATA%\Microsoft Flight Simulator 2024\Packages\Community\`.
2. Restart MSFS (new Community packages are read at startup).
3. Open the EFB → app list → **OnAir Loadsheet** (fuel-drop icon). Keep the
   bridge running; the app shows a "Bridge not reachable" card otherwise.

To rebuild:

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
  `.efb-view.OnAirLoadsheetApp`.
- The manifest uses `package_order_hint: "UI_PATCH"` and `layout.json` lists
  each content file with its exact byte size.

## Repository layout

| Path | Purpose |
|---|---|
| `bridge.js` | Node process: SimConnect + Companion WS + SimBrief fetch + HTTP server |
| `public/index.html` | dashboard (polls `/api/state`) |
| `efb-app/` | MSFS 2024 EFB app (source, build scripts, prebuilt package) |
| `start-bridge.cmd` | Windows launcher |

## Licence

MIT — see [LICENSE](LICENSE).

Third-party packages: `node-simconnect` (LGPL-3.0), `ws` (MIT),
`@microsoft/msfs-efb-api` (MIT), `esbuild` (MIT).
