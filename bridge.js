#!/usr/bin/env node
'use strict';
/*
 * A2A Comanche <-> OnAir Company load-sheet bridge
 * -------------------------------------------------
 * Read-only helper for the native-Windows MSFS 2024 install (OnAir Company's
 * Companion and the A2A Piper PA-24-250 Comanche).
 *
 *   OnAir Companion (loopback WS :11010)  ──┐
 *                                            ├─►  http://127.0.0.1:8791/  (dashboard + /api/state)
 *   MSFS 2024 (SimConnect)                 ──┤
 *   SimBrief OFP (optional, public XML)    ──┘
 *
 * It reads what OnAir wants loaded (payload due, crew/pax/cargo), what the
 * simulator actually has (fuel per tank, payload stations, weights) and
 * renders the exact values to enter in the A2A Comanche tablet's FUEL and
 * PAYLOAD pages. Nothing is written to the simulator or to OnAir.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');
const sc = require('node-simconnect');
const { open, Protocol, SimConnectDataType, SimConnectPeriod, SimConnectConstants } = sc;

// The packaged Windows exe is built as a GUI-subsystem binary (no console
// window): console writes then have nowhere to go — make them safe no-ops.
for (const k of ['log', 'error', 'warn', 'info']) {
  const orig = console[k].bind(console);
  console[k] = (...a) => { try { orig(...a); } catch (_) {} };
}

const PORT = Number(process.env.BRIDGE_PORT || 8791);
const IS_WIN = process.platform === 'win32';
const HOME = os.homedir();
const APPDATA = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');
const XDG_CONFIG = process.env.XDG_CONFIG_HOME || path.join(HOME, '.config');
const XDG_STATE = process.env.XDG_STATE_HOME || path.join(HOME, '.local', 'state');
// Windows: %LOCALAPPDATA%\OnAirLoadSheet for logs/config; Linux: XDG state/config
function appStateDir() {
  return IS_WIN ? path.join(process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local'), 'OnAirLoadSheet') : path.join(XDG_STATE, 'onair-loadsheet');
}
function appConfigDir() {
  return IS_WIN ? path.join(process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local'), 'OnAirLoadSheet') : path.join(XDG_CONFIG, 'onair-loadsheet');
}
const COMPANION_DIR = IS_WIN ? path.join(APPDATA, 'onair-companion') : path.join(XDG_CONFIG, 'onair-companion');
const SIM_REPORT = path.join(APPDATA, 'Microsoft Flight Simulator 2024', 'AsoboReport-RunningSession.txt');
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---- OnAir Companion data folder: native Linux app, or Windows / Wine / Proton
function companionCandidates() {
  const out = [];
  if (process.env.ONAIR_COMPANION_DIR) out.push(process.env.ONAIR_COMPANION_DIR);
  if (IS_WIN) {
    out.push(path.join(APPDATA, 'onair-companion'));
    return out;
  }
  const data = process.env.XDG_DATA_HOME || path.join(HOME, '.local', 'share');
  out.push(path.join(XDG_CONFIG, 'onair-companion'), path.join(XDG_CONFIG, 'OnAir Companion'), path.join(XDG_CONFIG, 'OnAir-Companion'),
    path.join(data, 'onair-companion'), path.join(HOME, '.onair-companion'));
  // Companion run under Wine/Proton (own prefix, or a Steam non-Steam shortcut)
  const steamRoots = [path.join(HOME, '.local', 'share', 'Steam'), path.join(HOME, '.steam', 'steam'), path.join(HOME, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam')];
  for (const sr of steamRoots) {
    const cd = path.join(sr, 'steamapps', 'compatdata');
    try {
      for (const app of fs.readdirSync(cd)) {
        const users = path.join(cd, app, 'pfx', 'drive_c', 'users');
        try { for (const u of fs.readdirSync(users)) out.push(path.join(users, u, 'AppData', 'Roaming', 'onair-companion')); } catch (_) {}
      }
    } catch (_) {}
  }
  try { for (const u of fs.readdirSync(path.join(HOME, '.wine', 'drive_c', 'users'))) out.push(path.join(HOME, '.wine', 'drive_c', 'users', u, 'AppData', 'Roaming', 'onair-companion')); } catch (_) {}
  return out;
}
let _companionDir = null;
function companionDir() {
  const hasTok = (c) => { try { fs.accessSync(path.join(c, 'minimap-panel-token.txt')); return true; } catch (_) { return false; } };
  if (_companionDir && hasTok(_companionDir)) return _companionDir;
  const cands = companionCandidates();
  for (const c of cands) if (hasTok(c)) { _companionDir = c; return c; }
  for (const c of cands) { try { if (fs.statSync(c).isDirectory()) return c; } catch (_) {} }
  return cands[0] || COMPANION_DIR;
}

// ---- AsoboReport-RunningSession.txt (Accusim WASM crash marker; optional)
function simReportFile() {
  if (IS_WIN) return SIM_REPORT;
  const cands = [];
  for (const c of companionCandidates()) if (/compatdata/.test(c)) {
    const pfx = c.slice(0, c.indexOf('/drive_c/'));
    cands.push(path.join(pfx, 'drive_c/users/steamuser/AppData/Roaming/Microsoft Flight Simulator 2024/AsoboReport-RunningSession.txt'));
  }
  cands.push(path.join(os.homedir(), '.steam/steam/steamapps/compatdata/2537590/pfx/drive_c/users/steamuser/AppData/Roaming/Microsoft Flight Simulator 2024/AsoboReport-RunningSession.txt'));
  for (const c of cands) { try { if (fs.existsSync(c)) return c; } catch (_) {} }
  return null;
}

// ---- SimConnect transport for this platform
// Windows: node-simconnect autodetects the MSFS named pipe.
// Linux: MSFS runs under Proton and can only be reached over TCP, so we read
// host/port from ~/.config/onair-loadsheet/simconnect.json (written by
// --linux-setup from the sim's own SimConnect.xml) or SIMCONNECT_HOST/PORT.
function simConnectOptions() {
  if (!IS_WIN) {
    try {
      const f = path.join(appConfigDir(), 'simconnect.json');
      if (fs.existsSync(f)) {
        const j = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (j && j.host && j.port) return { host: String(j.host), port: Number(j.port) };
      }
    } catch (_) {}
    if (process.env.SIMCONNECT_HOST && process.env.SIMCONNECT_PORT) return { host: process.env.SIMCONNECT_HOST, port: Number(process.env.SIMCONNECT_PORT) };
  }
  return undefined;
}

// ---- Linux setup: make SimConnect reachable over TCP from a native process
// (MSFS under Proton can't bind port 500 as a non-root process, so the local
// IPv4 SimConnect.Comm entry has to use an unprivileged port). Also writes
// simconnect.json for the bridge to connect with.
function linuxSetup(prefix) {
  if (!prefix) { console.error('usage: onair-a2a-bridge --linux-setup <.../compatdata/2537590/pfx>'); process.exit(2); }
  const xmlCands = [
    path.join(prefix, 'drive_c/users/steamuser/AppData/Roaming/Microsoft Flight Simulator 2024/SimConnect.xml'),
    path.join(prefix, 'drive_c/users/steamuser/AppData/Local/Packages/Microsoft.Limitless_8wekyb3d8bbwe/LocalCache/SimConnect.xml'),
  ];
  const xmlPath = xmlCands.find((f) => fs.existsSync(f));
  if (!xmlPath) {
    console.error('[linux-setup] SimConnect.xml not found under ' + prefix);
    console.error('  Start MSFS 2024 once (Steam/Proton), then quit it so it writes SimConnect.xml, and run this setup again.');
    process.exit(2);
  }
  let xml = fs.readFileSync(xmlPath, 'utf8');
  const WANT = 5111;
  let port = null;
  const addrRe = /<SimConnect\.Comm>[\s\S]*?<\/SimConnect\.Comm>/g;
  xml = xml.replace(addrRe, (b) => {
    if (!/<Protocol>\s*IPv4\s*<\/Protocol>/i.test(b)) return b;
    if (/<Scope>\s*(global|link-local|unrestricted)\s*<\/Scope>/i.test(b)) return b;
    const m = /<Port>\s*(\d+)\s*<\/Port>/i.exec(b);
    if (m && Number(m[1]) >= 1024) { if (port == null) port = Number(m[1]); return b; }
    if (port == null) port = WANT;
    return b.replace(/(<Port>)\s*\d+\s*(<\/Port>)/i, '$1' + WANT + '$2');
  });
  if (port == null) {
    port = WANT;
    const block = '  <SimConnect.Comm>\n    <Disabled>False</Disabled>\n    <Descr>OnAir Load Sheet Bridge (local IPv4)</Descr>\n    <Protocol>IPv4</Protocol>\n    <Scope>local</Scope>\n    <Address>127.0.0.1</Address>\n    <Port>' + WANT + '</Port>\n    <MaxClients>64</MaxClients>\n    <MaxRecvSize>41088</MaxRecvSize>\n  </SimConnect.Comm>\n';
    xml = xml.includes('</SimBase.Document>') ? xml.replace('</SimBase.Document>', block + '</SimBase.Document>') : xml + '\n' + block;
  }
  const before = fs.readFileSync(xmlPath, 'utf8');
  if (xml !== before) {
    const bak = xmlPath + '.onair-backup';
    if (!fs.existsSync(bak)) fs.writeFileSync(bak, before);
    fs.writeFileSync(xmlPath, xml, 'utf8');
    console.log('[linux-setup] updated ' + xmlPath + ' (backup: ' + bak + ')');
  } else {
    console.log('[linux-setup] SimConnect.xml already usable: ' + xmlPath);
  }
  fs.mkdirSync(appConfigDir(), { recursive: true });
  const cfg = path.join(appConfigDir(), 'simconnect.json');
  fs.writeFileSync(cfg, JSON.stringify({ host: '127.0.0.1', port }, null, 2) + '\n');
  console.log('[linux-setup] SimConnect local IPv4 port ' + port + ' -> ' + cfg);
  console.log('[linux-setup] restart MSFS so it re-reads SimConnect.xml');
  process.exit(0);
}

// ---------------------------------------------------------------- packaging / CLI
// The release build is a single exe (Node SEA): the dashboard is embedded
// (esbuild --define) and the installer uses --add-autostart / --remove-autostart
// to register a <Launch.Addon> in MSFS' EXE.xml so the sim starts the bridge.
const VERSION = '0.2.2';
const APP_NAME = 'OnAir A2A Load Sheet Bridge';
// eslint-disable-next-line no-undef
const EMBEDDED_DASHBOARD = typeof __EMBEDDED_DASHBOARD__ !== 'undefined' ? __EMBEDDED_DASHBOARD__ : null;
const ARGV = process.argv.slice(2);
const EXE_PATH = process.execPath;
const AUTOSTART = ARGV.includes('--autostart');
if (ARGV.includes('--log') || AUTOSTART) {
  try {
    const logDir = appStateDir();
    fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, 'bridge.log');
    const tee = (fn) => (...a) => {
      try { fs.appendFileSync(logFile, `${new Date().toISOString()} ${a.map((x) => (typeof x === 'string' ? x : (x && x.stack) || JSON.stringify(x))).join(' ')}\n`); } catch (_) {}
      fn(...a);
    };
    console.log = tee(console.log.bind(console));
    console.error = tee(console.error.bind(console));
  } catch (_) {}
}
function exeXmlFile() { return path.join(APPDATA, 'Microsoft Flight Simulator 2024', 'EXE.xml'); }
function autostartXml() {
  return `  <Launch.Addon>\n    <Name>${APP_NAME}</Name>\n    <Disabled>False</Disabled>\n    <Path>${EXE_PATH}</Path>\n    <CommandLine>--autostart</CommandLine>\n    <NewConsole>False</NewConsole>\n  </Launch.Addon>\n`;
}
function stripAutostart(xml) {
  return xml.replace(/[ \t]*<Launch\.Addon>[\s\S]*?<\/Launch\.Addon>\s*/g, (m) => (m.includes(`<Name>${APP_NAME}</Name>`) ? '' : m));
}
if (ARGV.includes('--add-autostart') || ARGV.includes('--remove-autostart')) {
  if (!IS_WIN) {
    console.error('[autostart] EXE.xml auto-start is Windows/MSFS only.');
    console.error('  On Linux/Proton use the Steam Launch Options wrapper (see the Linux README):');
    console.error('  ~/.config/onair-loadsheet/launch-with-bridge.sh %command%');
    process.exit(1);
  }
  const f = exeXmlFile();
  if (ARGV.includes('--add-autostart')) {
    let xml;
    try { xml = fs.readFileSync(f, 'utf8'); } catch (_) {
      xml = '<?xml version="1.0" encoding="windows-1252"?>\r\n<SimBase.Document Type="SimConnect" version="1,0">\r\n  <Descr>SimConnect</Descr>\r\n  <Filename>SimConnect.xml</Filename>\r\n  <Disabled>False</Disabled>\r\n</SimBase.Document>\r\n';
    }
    xml = stripAutostart(xml);
    const out = xml.includes('</SimBase.Document>') ? xml.replace('</SimBase.Document>', autostartXml() + '</SimBase.Document>') : xml + '\n' + autostartXml();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, out, 'utf8');
    const back = fs.readFileSync(f, 'utf8');
    const ok = back.includes(`<Name>${APP_NAME}</Name>`) && back.includes(EXE_PATH);
    console.log(`[autostart] ${ok ? 'added' : 'FAILED'} -> ${f}`);
    process.exit(ok ? 0 : 1);
  } else {
    try {
      const before = fs.readFileSync(f, 'utf8');
      const after = stripAutostart(before);
      if (after !== before) fs.writeFileSync(f, after, 'utf8');
      console.log(`[autostart] removed from ${f}`);
    } catch (e) { console.log('[autostart] nothing to remove: ' + e.message); }
    process.exit(0);
  }
}
if (ARGV.includes('--linux-setup')) {
  linuxSetup(ARGV[ARGV.indexOf('--linux-setup') + 1]);
}
if (ARGV.includes('--version')) { console.log(`onair-a2a-bridge ${VERSION} (${process.platform}/${process.arch})`); process.exit(0); }

// ---------------------------------------------------------------- airframe profiles
// Supported A2A (Accu-Sim) aircraft. Station names + tank names come from each
// aircraft's flight_model.cfg and were verified live through SimConnect (2026-12-27).
const PROFILES = {
  comanche: {
    id: 'comanche',
    name: 'PA-24-250 Comanche',
    match: /pa-?24|comanche/i,
    seats: [
      { key: 'pilot',   label: 'PILOT',    station: 'Pilot' },
      { key: 'copilot', label: 'CO-PILOT', station: 'Co-Pilot' },
      { key: 'rearL',   label: 'REAR L',   station: 'Rear Passenger' },
      { key: 'rearR',   label: 'REAR R',   station: 'Rear Passenger' },
    ],
    baggage: { label: 'BAGGAGE', station: 'Baggage' },
    seatMaxLbs: 250,          // practical ceiling for a tablet seat weight
    baggageMaxLbs: 200,       // manual limit (tablet alert weight)
    baggageHardMaxLbs: 400,   // sim station accepted 400 lb in the loaded Comanche (2026-12-27 probe)
    // tanks in page order; fill = fill group (1 fills first); capGal = usable tank capacity
    tanks: [
      { key: 'leftTip',   label: 'LEFT TIP',   sim: 'LEFT TIP',   capGal: 15, fill: 2 },
      { key: 'leftWing',  label: 'LEFT WING',  sim: 'LEFT MAIN',  capGal: 30, fill: 1 },
      { key: 'rightWing', label: 'RIGHT WING', sim: 'RIGHT MAIN', capGal: 30, fill: 1 },
      { key: 'rightTip',  label: 'RIGHT TIP',  sim: 'RIGHT TIP',  capGal: 15, fill: 2 },
    ],
    usableGal: 86, lbsPerGal: 6.0, reserveMin: 30, taxiGal: 1, defaultFFPph: 63,
  },
  aerostar: {
    id: 'aerostar',
    name: 'PA-60-600 Aerostar',
    match: /aerostar/i,
    seats: [
      { key: 'pilot',   label: 'PILOT',   station: 'Pilot' },
      { key: 'copilot', label: 'CO-PILOT', station: 'Co-Pilot' },
      { key: 'fwdL',    label: 'FWD L',   station: 'Passenger LF' },
      { key: 'fwdR',    label: 'FWD R',   station: 'Passenger RF' },
      { key: 'aftL',    label: 'AFT L',   station: 'Passenger LR' },
      { key: 'aftR',    label: 'AFT R',   station: 'passenger RR' },
    ],
    baggage: { label: 'BAGGAGE', station: 'Baggages' },
    seatMaxLbs: 250,
    baggageMaxLbs: 200,
    baggageHardMaxLbs: 400,
    // A2A usable capacities: L:FuelWingTankCapacity 62 each, L:FuelFuselageTankCapacity 41.5
    tanks: [
      { key: 'leftWing',  label: 'LEFT WING', sim: 'LEFT MAIN', capGal: 62,   fill: 1 },
      { key: 'rightWing', label: 'RIGHT WING', sim: 'RIGHT MAIN', capGal: 62,  fill: 1 },
      { key: 'fuselage',  label: 'FUSELAGE',  sim: 'CENTER',    capGal: 41.5, fill: 2 },
    ],
    usableGal: 165.5, lbsPerGal: 6.0, reserveMin: 30, taxiGal: 1, defaultFFPph: 126,
  },
};
function profileFor(title) {
  const t = String(title || '');
  for (const p of Object.values(PROFILES)) if (p.match.test(t)) return p;
  return null;
}
const PROFILE_LIST = Object.values(PROFILES);

// all standard SimConnect fuel tanks: quantity + capacity are read for every
// aircraft, then mapped per profile (Comanche 4 tanks, Aerostar 3 tanks)
const TANK_NAMES = ['CENTER', 'CENTER2', 'CENTER3', 'LEFT MAIN', 'RIGHT MAIN', 'LEFT AUX', 'RIGHT AUX', 'LEFT TIP', 'RIGHT TIP', 'EXTERNAL1', 'EXTERNAL2'];

// ---------------------------------------------------------------- shared state
const state = {
  startedAt: Date.now(),
  now: Date.now(),
  sim: {
    connected: false, error: null, updatedAt: 0,
    title: null, atcId: null, onGround: null,
    payloadCount: 0, stations: [],
    emptyLbs: null, totalLbs: null,
    fuelTotalGal: null, fuelCapGal: null,
    tanks: {},
    lbsPerGal: null, cgPct: null, designSpeedKt: null, estFuelFlowPph: null,
    cog: { in: null, pct: null, min: null, max: null },
    optionalErrors: [],
  },
  onair: { connected: false, error: null, updatedAt: 0, payload: null, tracking: null, flightPlan: null, briefing: null },
  simbrief: { checkedAt: 0, alias: null, ofp: null, error: null, match: false, why: null },
  report: { accuDirty: false, mtime: 0, dirtyEntries: [] },
  derived: null,
};

// ============================================================ OnAir Companion WS
// In --autostart mode the Companion link is gated: only on while a supported
// A2A aircraft is loaded (see the gate at the bottom of this file).
let companionEnabled = !AUTOSTART;
let companionWs = null;
function connectCompanion() {
  if (!companionEnabled) return;
  let token = '';
  try {
    token = fs.readFileSync(path.join(companionDir(), 'minimap-panel-token.txt'), 'utf8').trim();
  } catch (e) {
    state.onair.connected = false;
    state.onair.error = 'minimap-panel-token.txt not readable in ' + companionDir() + ': ' + e.message;
    return setTimeout(() => { if (companionEnabled) connectCompanion(); }, 5000);
  }
  try { companionWs && companionWs.close(); } catch (_) {}
  companionWs = new WebSocket('ws://127.0.0.1:11010/?t=' + encodeURIComponent(token), { origin: 'coui://html_ui' });
  companionWs.on('open', () => { state.onair.connected = true; state.onair.error = null; });
  companionWs.on('message', (data) => {
    try {
      const msg = JSON.parse(data.toString());
      if (msg.type !== 'state' || !msg.payload) return;
      const p = msg.payload;
      state.onair.updatedAt = Date.now();
      state.onair.payload = p.payload || null;          // {dueLbs, simLbs, ok, crewLbs, paxLbs, cargoLbs}
      state.onair.tracking = p.tracking || null;          // {label, blocked, hint}
      state.onair.flightPlan = p.flightPlan || null;
      state.onair.briefing = typeof p.briefing === 'string' ? p.briefing.slice(0, 1200) : null;
    } catch (_) {}
  });
  companionWs.on('close', () => { state.onair.connected = false; setTimeout(() => { if (companionEnabled) connectCompanion(); }, 3000); });
  companionWs.on('error', (e) => { state.onair.error = String(e.message || e); });
}
function setCompanionEnabled(on) {
  if (on === companionEnabled) return;
  companionEnabled = on;
  if (on) connectCompanion();
  else {
    try { companionWs && companionWs.close(); } catch (_) {}
    companionWs = null;
    state.onair.connected = false;
  }
}
if (!AUTOSTART) connectCompanion();

// ============================================================ SimConnect
let simConn = null;
let simReconnectTimer = null;

const DEF_STATION = 1;   // count + (name, weight) × 20, PERIOD.SECOND
const DEF_MAIN = 2;      // numeric totals, PERIOD.SECOND
const DEF_OPT = 3;       // optional extras, PERIOD.SECOND
const DEF_TANKS = 4;     // 11 tank quantities + 11 tank capacities, PERIOD.SECOND
const REQ_STATION = 101;
const REQ_MAIN = 102;
const REQ_OPT = 103;
const REQ_TANKS = 104;
// A2A CG telemetry (L: vars are readable through SimConnect as named vars; own def each)
const COG_LVARS = [['in', 'L:CoG'], ['pct', 'L:CoGpct'], ['min', 'L:CoGmin'], ['max', 'L:CoGmax']];

function f64(handle, def, name, unit) {
  handle.addToDataDefinition(def, name, unit, SimConnectDataType.FLOAT64, 0, SimConnectConstants.UNUSED);
}

async function connectSim() {
  try {
    const simOpts = simConnectOptions();
    const { recvOpen, handle } = await open('OnAirA2A Bridge', Protocol.FSX_SP2, simOpts);
    simConn = handle;
    state.sim.connected = true;
    state.sim.error = null;
    console.log('[sim] connected:', recvOpen && recvOpen.applicationName);

    // station names + weights (20 stations; A2A Comanche uses 20)
    handle.addToDataDefinition(DEF_STATION, 'PAYLOAD STATION COUNT', 'number', SimConnectDataType.INT32, 0, SimConnectConstants.UNUSED);
    for (let i = 1; i <= 20; i++) {
      handle.addToDataDefinition(DEF_STATION, `PAYLOAD STATION NAME:${i}`, null, SimConnectDataType.STRING256, 0, SimConnectConstants.UNUSED);
      handle.addToDataDefinition(DEF_STATION, `PAYLOAD STATION WEIGHT:${i}`, 'pounds', SimConnectDataType.FLOAT64, 0, SimConnectConstants.UNUSED);
    }
    handle.requestDataOnSimObject(REQ_STATION, DEF_STATION, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.SECOND, 0, 0, 0, 0);

    // numeric totals (verified names)
    f64(handle, DEF_MAIN, 'EMPTY WEIGHT', 'pounds');
    f64(handle, DEF_MAIN, 'TOTAL WEIGHT', 'pounds');
    f64(handle, DEF_MAIN, 'FUEL TOTAL QUANTITY', 'gallons');
    f64(handle, DEF_MAIN, 'FUEL TOTAL CAPACITY', 'gallons');
    handle.requestDataOnSimObject(REQ_MAIN, DEF_MAIN, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.SECOND, 0, 0, 0, 0);

    // every standard tank's quantity + capacity (gallons) — profile maps what it needs
    for (const t of TANK_NAMES) f64(handle, DEF_TANKS, `FUEL TANK ${t} QUANTITY`, 'gallons');
    for (const t of TANK_NAMES) f64(handle, DEF_TANKS, `FUEL TANK ${t} CAPACITY`, 'gallons');
    handle.requestDataOnSimObject(REQ_TANKS, DEF_TANKS, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.SECOND, 0, 0, 0, 0);

    // A2A CG telemetry L: vars, own definition each (a missing one can't shift others)
    COG_LVARS.forEach(([, name], i) => {
      try {
        f64(handle, 200 + i, name, 'number');
        handle.requestDataOnSimObject(300 + i, 200 + i, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.SECOND, 0, 0, 0, 0);
      } catch (_) {}
    });

    // optional extras (each its own define id inside DEF_OPT group keep simple: one def)
    f64(handle, DEF_OPT, 'FUEL WEIGHT PER GALLON', 'pounds');
    f64(handle, DEF_OPT, 'Design Speed VC', 'knots');
    handle.addToDataDefinition(DEF_OPT, 'ESTIMATED FUEL FLOW', 'pounds per hour', SimConnectDataType.FLOAT64, 0, SimConnectConstants.UNUSED);
    f64(handle, DEF_OPT, 'CG Percent', 'percent over 100');
    handle.addToDataDefinition(DEF_OPT, 'Sim On Ground', 'bool', SimConnectDataType.INT32, 0, SimConnectConstants.UNUSED);
    handle.addToDataDefinition(DEF_OPT, 'TITLE', null, SimConnectDataType.STRING256, 0, SimConnectConstants.UNUSED);
    handle.addToDataDefinition(DEF_OPT, 'ATC ID', null, SimConnectDataType.STRING256, 0, SimConnectConstants.UNUSED);
    handle.requestDataOnSimObject(REQ_OPT, DEF_OPT, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.SECOND, 0, 0, 0, 0);

    handle.on('simObjectData', (r) => {
      try {
        if (r.requestID === REQ_STATION) {
          const d = r.data;
          const count = d.readInt32();
          const stations = [];
          for (let i = 1; i <= 20; i++) {
            let name = '';
            try { name = d.readString256(); } catch (_) { name = ''; }
            let weight = 0;
            try { weight = d.readFloat64(); } catch (_) {}
            stations.push({ index: i, name: String(name).trim(), weight: Math.round(weight * 100) / 100 });
          }
          state.sim.payloadCount = count;
          state.sim.stations = stations;
          state.sim.updatedAt = Date.now();
        } else if (r.requestID === REQ_MAIN) {
          const d = r.data;
          state.sim.emptyLbs = d.readFloat64();
          state.sim.totalLbs = d.readFloat64();
          state.sim.fuelTotalGal = d.readFloat64();
          state.sim.fuelCapGal = d.readFloat64();
          state.sim.updatedAt = Date.now();
        } else if (r.requestID === REQ_TANKS) {
          const d = r.data;
          const q = {}, c = {};
          for (const t of TANK_NAMES) q[t] = d.readFloat64();
          for (const t of TANK_NAMES) c[t] = d.readFloat64();
          const tanks = {};
          for (const t of TANK_NAMES) tanks[t] = { q: q[t], cap: c[t] };
          state.sim.tanks = tanks;
          state.sim.updatedAt = Date.now();
        } else if (r.requestID >= 300 && r.requestID < 300 + COG_LVARS.length) {
          const key = COG_LVARS[r.requestID - 300][0];
          state.sim.cog[key] = r.data.readFloat64();
        } else if (r.requestID === REQ_OPT) {
          const d = r.data;
          state.sim.lbsPerGal = d.readFloat64();
          state.sim.designSpeedKt = d.readFloat64();
          state.sim.estFuelFlowPph = d.readFloat64();
          state.sim.cgPct = d.readFloat64();
          state.sim.onGround = !!d.readInt32();
          state.sim.title = String(d.readString256() || '').trim();
          state.sim.atcId = String(d.readString256() || '').trim();
          state.sim.updatedAt = Date.now();
        }
      } catch (e) {
        state.sim.error = 'read: ' + e.message;
      }
    });
    handle.on('exception', (e) => {
      const name = e && e.exceptionName || 'unknown';
      state.sim.optionalErrors.push(name);
      if (state.sim.optionalErrors.length > 20) state.sim.optionalErrors.shift();
    });
    handle.on('quit', () => { state.sim.connected = false; simConn = null; });
  } catch (e) {
    state.sim.connected = false;
    state.sim.error = String(e && e.message || e) + (!IS_WIN ? ' (Linux: run "onair-a2a-bridge --linux-setup <…/compatdata/2537590/pfx>" or set SIMCONNECT_HOST/SIMCONNECT_PORT)' : '');
  }
  clearTimeout(simReconnectTimer);
  simReconnectTimer = setTimeout(() => { if (!state.sim.connected) connectSim(); }, 5000);
}
connectSim();
setInterval(() => { if (!state.sim.connected) { clearTimeout(simReconnectTimer); connectSim(); } }, 15000);

// ============================================================ SimBrief OFP (optional)
function readSimbriefAlias() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(companionDir(), 'onair-config.json'), 'utf8'));
    return cfg.simbriefAlias || null;
  } catch (_) { return null; }
}

function haversineNm(a, b) {
  const R = 3440.065;
  const toRad = (x) => x * Math.PI / 180;
  const dLat = toRad(b.lat - a.lat), dLon = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}
function xmlTag(text, tag) {
  const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text);
  return m ? m[1].trim() : null;
}
async function refreshSimbrief(force) {
  const alias = readSimbriefAlias();
  state.simbrief.alias = alias;
  if (!alias) { state.simbrief.error = 'no simbriefAlias in OnAir config'; return; }
  if (!force && Date.now() - state.simbrief.checkedAt < 60000) return;
  state.simbrief.checkedAt = Date.now();
  try {
    const res = await fetch('https://www.simbrief.com/api/xml.fetcher.php?username=' + encodeURIComponent(alias), { headers: { 'User-Agent': 'a2a-onair-bridge/0.1' } });
    const xml = await res.text();
    const fp = state.onair.flightPlan;
    const dep = xmlTag(xml, 'origin');
    const originIcao = xmlTag(xml, 'icao_code'); // first is origin
    const destBlock = /<destination>([\s\S]*?)<\/destination>/.exec(xml);
    const destIcao = destBlock ? (xmlTag(destBlock[1], 'icao_code') || '') : '';
    const planRampRaw = xmlTag(xml.slice(xml.indexOf('<fuel>'), xml.indexOf('</fuel>') + 7), 'plan_ramp');
    const planTakeoffRaw = xmlTag(xml.slice(xml.indexOf('<fuel>'), xml.indexOf('</fuel>') + 7), 'plan_takeoff');
    const units = xmlTag(xml, 'units') || 'kgs';
    const generated = Number(xmlTag(xml, 'time_generated')) || 0;
    const acBlock = /<aircraft>([\s\S]*?)<\/aircraft>/.exec(xml);
    const acName = acBlock ? (xmlTag(acBlock[1], 'name') || xmlTag(acBlock[1], 'icaocode') || null) : null;
    const toLbs = (v) => (v == null ? null : (String(units).toLowerCase().startsWith('kg') ? v * 2.20462 : v));
    const ofp = {
      alias, units, generated, generatedAt: generated ? new Date(generated * 1000).toISOString() : null,
      origin: originIcao, destination: destIcao, aircraft: acName,
      planRampLbs: toLbs(Number(planRampRaw) || null),
      planTakeoffLbs: toLbs(Number(planTakeoffRaw) || null),
    };
    state.simbrief.ofp = ofp;
    state.simbrief.error = null;
    const depMatch = fp && fp.departure && fp.departure.icao && originIcao
      ? String(fp.departure.icao).toUpperCase() === String(originIcao).toUpperCase() : false;
    const destMatch = fp && fp.destination && fp.destination.icao && destIcao
      ? String(fp.destination.icao).toUpperCase() === String(destIcao).toUpperCase() : false;
    state.simbrief.match = !!(depMatch && destMatch);
    state.simbrief.why = state.simbrief.match ? 'route matches current OnAir flight plan'
      : (fp ? `OFP is ${originIcao}->${destIcao}; OnAir flight is ${fp.departure && fp.departure.icao}->${fp.destination && fp.destination.icao}` : 'no flight plan from OnAir yet');
  } catch (e) {
    state.simbrief.error = String(e && e.message || e);
  }
}
setInterval(() => refreshSimbrief(false), 60000);
refreshSimbrief(false);

// ============================================================ Asobo wasm crash report scan
function scanAsoboReport() {
  try {
    const rep = simReportFile();
    if (!rep) throw new Error('no report file');
    const st = fs.statSync(rep);
    state.report.mtime = st.mtimeMs;
    const txt = fs.readFileSync(rep, 'utf8');
    const lines = txt.split(/\r?\n/);
    const dirty = [];
    for (const l of lines) {
      if (/Accusim\.wasm/i.test(l) && /Dirty/i.test(l)) dirty.push(l.trim().slice(0, 400));
    }
    state.report.accuDirty = dirty.length > 0;
    state.report.dirtyEntries = dirty.slice(0, 3);
  } catch (e) {
    state.report.mtime = 0;
    state.report.accuDirty = false;
    state.report.dirtyEntries = [];
  }
}
setInterval(scanAsoboReport, 5000);
scanAsoboReport();

// ============================================================ calculations
const round1 = (x) => Math.round(x * 10) / 10;

function matchStations(stations, profile) {
  // profile seat order (duplicate station names allowed — first unused match wins);
  // every station that is neither a seat nor the baggage station is 'hidden'
  // (A2A oil / tank weights etc.), which OnAir still counts in the payload sum.
  const used = new Array(stations.length).fill(false);
  const norm = (s) => String(s || '').trim().toLowerCase();
  const seats = profile.seats.map((st) => {
    let idx = -1;
    for (let i = 0; i < stations.length; i++) {
      if (!used[i] && norm(stations[i].name) === norm(st.station)) { idx = i; break; }
    }
    if (idx >= 0) used[idx] = true;
    return { key: st.key, label: st.label, w: idx >= 0 ? (stations[idx].weight || 0) : 0 };
  });
  let bag = 0;
  for (let i = 0; i < stations.length; i++) {
    if (!used[i] && norm(stations[i].name) === norm(profile.baggage.station)) { used[i] = true; bag += stations[i].weight || 0; break; }
  }
  let hiddenLbs = 0; const hiddenNames = [];
  for (let i = 0; i < stations.length; i++) {
    if (used[i]) continue;
    const w = stations[i].weight || 0;
    if (w) { hiddenLbs += w; hiddenNames.push(`${stations[i].name}=${w}`); }
  }
  return { seats, baggage: bag, hiddenLbs: round1(hiddenLbs), hiddenNames };
}

function splitFuel(totalGal, profile) {
  // fill fill=1 tanks first (balanced across the group), then fill=2, per profile
  const t = Math.max(0, Math.min(profile.usableGal, totalGal));
  const gal = profile.tanks.map(() => 0);
  const groups = [...new Set(profile.tanks.map((tk) => tk.fill))].sort((a, b) => a - b);
  let left = t;
  for (const g of groups) {
    const idxs = profile.tanks.map((tk, i) => ({ tk, i })).filter((x) => x.tk.fill === g);
    let guard = 0;
    while (left > 0.01 && guard++ < 25) {
      const open = idxs.filter((x) => gal[x.i] < x.tk.capGal - 0.01);
      if (!open.length) break;
      let step = left / open.length;
      for (const x of open) step = Math.min(step, x.tk.capGal - gal[x.i]);
      if (step <= 0.005) break;
      for (const x of open) { gal[x.i] += step; left -= step; }
    }
  }
  const cells = profile.tanks.map((tk, i) => ({ label: tk.label, gal: round1(gal[i]) }));
  return { cells, total: round1(gal.reduce((a, b) => a + b, 0)) };
}

function recommendPayload(dueLbs, hiddenLbs, crewLbs, paxLbs, cargoLbs, profile) {
  // Target: controllable stations (seats + baggage) must sum to due - hidden, because
  // OnAir counts every payload station (incl. A2A's hidden oil / tip-tank weights).
  const target = Math.max(0, dueLbs - hiddenLbs);
  const crewCount = crewLbs > 0 ? Math.max(1, Math.round(crewLbs / 190)) : 0;
  const paxCount = paxLbs > 0 ? Math.round(paxLbs / 190) : 0;
  const people = crewCount + paxCount;             // every person weighed 190 lb, like OnAir
  const n = profile.seats.length;
  const seats = new Array(n).fill(0);
  for (let i = 0; i < Math.min(n, people); i++) seats[i] = 190;
  const seatMax = profile.seatMaxLbs, bagSoft = profile.baggageMaxLbs, bagHard = profile.baggageHardMaxLbs;
  let bag = 0;

  // water-fill seats (lightest first) with `amount`, capped at seatMax
  const waterSeats = (amount, cap) => {
    let left = amount;
    while (left > 0.05) {
      const order = seats.map((w, i) => ({ w, i })).sort((a, b) => a.w - b.w);
      const minW = order[0].w;
      if (minW >= cap - 0.05) break;
      const atMin = order.filter((x) => x.w <= minW + 0.05);
      const next = order.find((x) => x.w > minW + 0.05);
      const ceiling = Math.min(cap, next ? next.w : cap);
      const step = Math.min((ceiling - minW), left / atMin.length);
      if (step <= 0.001) break;
      for (const x of atMin) seats[x.i] += step;
      left -= step * atMin.length;
    }
    return left;
  };
  const drainSeats = (amount) => {
    let left = amount;
    while (left > 0.05) {
      const order = seats.map((w, i) => ({ w, i })).sort((a, b) => b.w - a.w);
      const maxW = order[0].w;
      if (maxW <= 0.05) break;
      const atMax = order.filter((x) => x.w >= maxW - 0.05);
      const next = order.find((x) => x.w < maxW - 0.05);
      const floor = Math.max(0, next ? next.w : 0);
      const step = Math.min(maxW - floor, left / atMax.length);
      if (step <= 0.001) break;
      for (const x of atMax) seats[x.i] -= step;
      left -= step * atMax.length;
    }
    return left;
  };

  // 1. people are seated; cargo goes to baggage (up to the tablet's soft limit)
  bag = Math.min(bagSoft, Math.max(0, cargoLbs + Math.max(0, people - n) * 190));
  // 2. close the gap to target: seats first (closer to the centre of gravity), then baggage, then baggage past soft limit
  let diff = target - (seats.reduce((a, b) => a + b, 0) + bag);
  if (diff > 0) {
    diff = waterSeats(diff, seatMax);
    if (diff > 0) {
      const addBag = Math.min(diff, Math.max(0, bagSoft - bag));
      bag += addBag; diff -= addBag;
    }
    if (diff > 0) { // baggage past the soft limit if the load needs it
      const addBag = Math.min(diff, Math.max(0, bagHard - bag));
      bag += addBag; diff -= addBag;
    }
  } else if (diff < 0) {
    let take = -diff;
    const fromBag = Math.min(take, bag); bag -= fromBag; take -= fromBag;
    drainSeats(take);
  }

  // round (integers) and put the residual into baggage, or the heaviest seat if baggage would be out of range
  let rounded = seats.map((v) => Math.max(0, Math.round(v)));
  let bagR = Math.max(0, Math.round(bag));
  let residual = Math.round(target - (rounded.reduce((a, b) => a + b, 0) + bagR));
  if (bagR + residual >= 0 && bagR + residual <= bagHard) bagR += residual;
  else if (residual > 0) rounded[n - 1] += residual;
  else { const i = rounded.indexOf(Math.max(...rounded)); rounded[i] = Math.max(0, rounded[i] + residual); }

  const sumLbs = rounded.reduce((a, b) => a + b, 0) + bagR;
  // tablet cells in page order: every seat then baggage
  const cells = profile.seats.map((st, i) => ({ label: st.label, lbs: rounded[i] }));
  cells.push({ label: profile.baggage.label, lbs: bagR });
  return {
    targetLbs: round1(target),
    seats: rounded,                                 // same order as profile.seats
    cells,
    baggageLbs: bagR,
    sumLbs,
    projectedSimPayloadLbs: round1(sumLbs + hiddenLbs),
    overCapacity: (bagR > bagHard) || rounded.some((v) => v > seatMax),
    people: { crewCount, paxCount, personLbs: 190, seated: Math.min(n, people), seats: n, unseatedPeople: Math.max(0, people - n) },
    cargoLbs,
  };
}

function estimateTripFuelGal(fp, sim, profile) {
  try {
    if (!fp || !fp.departure || !fp.destination) return null;
    const dep = { lat: Number(fp.departure.lat), lng: Number(fp.departure.lng) };
    const dest = { lat: Number(fp.destination.lat), lng: Number(fp.destination.lng) };
    if (!(dep.lat || dep.lng) || !(dest.lat || dest.lng)) return null;
    const dist = haversineNm(dep, dest);
    const speed = Number(sim.designSpeedKt) || 140;
    const ff = Number(sim.estFuelFlowPph) || profile.defaultFFPph || 60;
    const tripH = dist / speed;
    const reserveH = profile.reserveMin / 60;
    const lbs = ff * (tripH + reserveH);
    const lpg = Number(sim.lbsPerGal) > 4 ? Number(sim.lbsPerGal) : profile.lbsPerGal;
    const gal = Math.min(profile.usableGal, Math.ceil((lbs / lpg + profile.taxiGal) * 2) / 2);
    return { distanceNm: round1(dist), speedKt: speed, ffPph: ff, reserveMin: profile.reserveMin, gal, lbs: Math.round(lbs) };
  } catch (_) { return null; }
}

function profileSummary(p) {
  if (!p) return null;
  return {
    id: p.id, name: p.name,
    seatCount: p.seats.length,
    seatLabels: p.seats.map((s) => s.label),
    baggageLabel: p.baggage.label,
    seatMaxLbs: p.seatMaxLbs, baggageMaxLbs: p.baggageMaxLbs, baggageHardMaxLbs: p.baggageHardMaxLbs,
    usableGal: p.usableGal, reserveMin: p.reserveMin,
    tanks: p.tanks.map((t) => ({ key: t.key, label: t.label, capGal: t.capGal })),
  };
}

function computeDerived() {
  const s = state.sim, o = state.onair, sb = state.simbrief;
  const profile = profileFor(s.title);
  const d = {
    aircraft: profile ? profile.id : null,
    supported: !!profile,
    profile: profileSummary(profile),
    simPayload: null, controllable: null, recommended: null, fuel: null, cg: null, issues: [],
  };
  if (s.connected && s.stations.length) {
    d.simPayload = round1(s.stations.reduce((a, x) => a + (x.weight || 0), 0));
    if (profile) {
      const m = matchStations(s.stations, profile);
      d.controllable = m;
      const p = o.payload;
      const fp = o.flightPlan;
      if (p && typeof p.dueLbs === 'number' && p.dueLbs > 0) {
        d.recommended = recommendPayload(p.dueLbs, m.hiddenLbs, Number(p.crewLbs) || 0, Number(p.paxLbs) || 0, Number(p.cargoLbs) || 0, profile);
      }
      // fuel plan
      let fuelTarget = null, source = null, sbFuel = null;
      if (sb.ofp && sb.ofp.planRampLbs && sb.match) {
        const lpg = Number(s.lbsPerGal) > 4 ? Number(s.lbsPerGal) : profile.lbsPerGal;
        sbFuel = round1(Math.min(profile.usableGal, sb.ofp.planRampLbs / lpg));
        fuelTarget = sbFuel; source = 'simbrief';
      }
      const est = estimateTripFuelGal(fp, s, profile);
      if (fuelTarget == null && est) { fuelTarget = est.gal; source = 'estimate'; }
      d.fuel = { targetGal: fuelTarget, source, simbriefGal: sbFuel, estimate: est, split: fuelTarget != null ? splitFuel(fuelTarget, profile) : null };
      // CG from the A2A Accu-Sim telemetry (L:CoG …)
      const c = s.cog || {};
      if (c.in != null && c.min != null && c.max != null && c.min > 0 && c.max > c.min) {
        d.cg = { in: c.in, pct: c.pct, min: c.min, max: c.max, inside: c.in >= c.min && c.in <= c.max };
        if (!d.cg.inside) d.issues.push({ level: 'warn', text: `A2A CG ${c.in.toFixed(2)} in is OUTSIDE the envelope (${c.min.toFixed(2)}–${c.max.toFixed(2)} in). Fix the load distribution before flight.` });
      }
    } else {
      d.issues.push({ level: 'info', text: `Loaded aircraft "${s.title || '?'}" is not a supported A2A type (Comanche / Aerostar) — load sheet unavailable.` });
    }
    if (state.report.accuDirty) {
      d.issues.push({ level: 'warn', text: 'Asobo crash report shows Accusim.wasm Dirty (an earlier WASM fault). If the tablet shows numbers that OnAir does not see, exit to menu and reload the flight.' });
    }
  }
  if (o.tracking && o.tracking.blocked && o.tracking.hint) {
    d.issues.push({ level: 'warn', text: 'OnAir: ' + o.tracking.hint });
  }
  state.derived = d;
  state.now = Date.now();
}

setInterval(computeDerived, 500);

// ============================================================ HTTP dashboard
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
  res.end(body);
}
let httpServer = null;
function createHttpServer() {
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/state') {
      computeDerived();
      return sendJson(res, 200, { now: state.now, sim: state.sim, onair: state.onair, simbrief: state.simbrief, report: state.report, derived: state.derived, profiles: PROFILE_LIST.map((p) => p.id) });
    }
    if (url.pathname === '/api/refresh-simbrief') { refreshSimbrief(true).finally(() => sendJson(res, 200, { ok: true, simbrief: state.simbrief })); return; }
    if (url.pathname === '/api/efb-log') {
      console.log(`[efb] ${url.searchParams.get('s') || ''} ${url.searchParams.get('m') || ''}`.trim());
      return sendJson(res, 200, { ok: true });
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      let html = null;
      try { html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html')); }
      catch (_) { if (EMBEDDED_DASHBOARD) html = Buffer.from(EMBEDDED_DASHBOARD); }
      if (html) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(html); }
      else { res.writeHead(500); res.end('missing dashboard'); }
      return;
    }
    res.writeHead(404); res.end('not found');
  });
  srv.on('error', (e) => {
    if (e && e.code === 'EADDRINUSE') { console.log(`[bridge] port ${PORT} already in use — a bridge is already running; exiting`); process.exit(0); }
    console.error('[bridge] server error:', e && e.stack || e);
  });
  return srv;
}
function startHttp() {
  if (httpServer) return;
  httpServer = createHttpServer();
  httpServer.listen(PORT, '127.0.0.1', () => {
    console.log(`[bridge] dashboard http://127.0.0.1:${PORT}/  (state /api/state)`);
  });
}
function stopHttp() {
  if (!httpServer) return;
  const s = httpServer;
  httpServer = null;
  try { if (typeof s.closeAllConnections === 'function') s.closeAllConnections(); s.close(); } catch (_) {}
  console.log('[bridge] dashboard stopped (no supported aircraft loaded)');
}

process.on('uncaughtException', (e) => { console.error('[bridge] uncaught:', e && e.stack || e); });
process.on('unhandledRejection', (e) => { console.error('[bridge] unhandled:', e && e.stack || e); });

if (AUTOSTART) {
  // Launched by MSFS via EXE.xml (invisible: GUI subsystem, no console window).
  // Exits ~1 min after the sim closes...
  let everConnected = false, lastSeen = Date.now();
  setInterval(() => {
    if (state.sim.connected) { everConnected = true; lastSeen = Date.now(); return; }
    const idle = Date.now() - lastSeen;
    if ((everConnected && idle > 60000) || (!everConnected && idle > 20 * 60000)) {
      console.log('[bridge] sim gone — autostart instance exiting');
      process.exit(0);
    }
  }, 5000);

  // ...and stays dormant until a supported A2A aircraft is loaded: only then
  // does the dashboard/API server and the OnAir Companion link come up. Switch
  // to another aircraft (or the menu) and they are shut down again.
  let gateActive = null;
  const gateTick = () => {
    const active = !!(state.sim.connected && profileFor(state.sim.title));
    if (active === gateActive) return;
    gateActive = active;
    if (active) {
      console.log(`[bridge] supported aircraft loaded: ${state.sim.title} — starting dashboard + OnAir link`);
      startHttp();
      setCompanionEnabled(true);
    } else {
      console.log(`[bridge] dormant — waiting for an A2A Comanche/Aerostar (current: ${state.sim.title || 'none'})`);
      stopHttp();
      setCompanionEnabled(false);
    }
  };
  setInterval(gateTick, 2000);
  gateTick();
} else {
  // Manual run (node bridge.js / double-click): always serve.
  startHttp();
}
