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

const PORT = Number(process.env.BRIDGE_PORT || 8791);
const APPDATA = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const COMPANION_DIR = path.join(APPDATA, 'onair-companion');
const SIM_REPORT = path.join(APPDATA, 'Microsoft Flight Simulator 2024', 'AsoboReport-RunningSession.txt');
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---------------------------------------------------------------- airframe facts
// PA-24-250 Comanche (A2A native MSFS 2024): from SimObjects/.../flight_model.cfg
const COMANCHE = {
  match: /pa-?24|comanche/i,
  emptyWeightLbs: 1700,
  maxGrossLbs: 3000,
  wingTankMaxGal: 30,      // LeftMain 30 + RightMain 30
  tipTankMaxGal: 15,       // LeftTip 15 + RightTip 15
  usableGal: 86,           // manual: 56 usable main + 30 tip
  totalCapGal: 90,
  baggageMaxLbs: 200,      // manual limit (tablet alert weight)
  baggageHardMaxLbs: 400,  // sim station accepted 400 lb in the loaded Comanche (2026-12-27 probe)
  seatMaxLbs: 250,         // practical ceiling for a tablet seat weight
  seatNames: ['Pilot', 'Co-Pilot', 'Rear Passenger', 'Rear Passenger'],
  baggageName: 'Baggage',
  lbsPerGal: 6.0,          // 100LL
  reserveMin: 30,
  taxiGal: 1,
};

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
    tanks: { leftMain: null, rightMain: null, leftTip: null, rightTip: null },
    lbsPerGal: null, cgPct: null, designSpeedKt: null, estFuelFlowPph: null,
    optionalErrors: [],
  },
  onair: { connected: false, error: null, updatedAt: 0, payload: null, tracking: null, flightPlan: null, briefing: null },
  simbrief: { checkedAt: 0, alias: null, ofp: null, error: null, match: false, why: null },
  report: { accuDirty: false, mtime: 0, dirtyEntries: [] },
  derived: null,
};

// ============================================================ OnAir Companion WS
let companionWs = null;
function connectCompanion() {
  let token = '';
  try {
    token = fs.readFileSync(path.join(COMPANION_DIR, 'minimap-panel-token.txt'), 'utf8').trim();
  } catch (e) {
    state.onair.connected = false;
    state.onair.error = 'minimap-panel-token.txt not readable: ' + e.message;
    return setTimeout(connectCompanion, 5000);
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
  companionWs.on('close', () => { state.onair.connected = false; setTimeout(connectCompanion, 3000); });
  companionWs.on('error', (e) => { state.onair.error = String(e.message || e); });
}
connectCompanion();

// ============================================================ SimConnect
let simConn = null;
let simReconnectTimer = null;

const DEF_STATION = 1;   // count + (name, weight) × 20, PERIOD.SECOND
const DEF_MAIN = 2;      // numeric totals, PERIOD.SECOND
const DEF_OPT = 3;       // optional extras, PERIOD.SECOND
const REQ_STATION = 101;
const REQ_MAIN = 102;
const REQ_OPT = 103;

function f64(handle, def, name, unit) {
  handle.addToDataDefinition(def, name, unit, SimConnectDataType.FLOAT64, 0, SimConnectConstants.UNUSED);
}

async function connectSim() {
  try {
    const { recvOpen, handle } = await open('OnAirA2A Bridge', Protocol.FSX_SP2);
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
    f64(handle, DEF_MAIN, 'FUEL TANK LEFT MAIN QUANTITY', 'gallons');
    f64(handle, DEF_MAIN, 'FUEL TANK RIGHT MAIN QUANTITY', 'gallons');
    f64(handle, DEF_MAIN, 'FUEL TANK LEFT TIP QUANTITY', 'gallons');
    f64(handle, DEF_MAIN, 'FUEL TANK RIGHT TIP QUANTITY', 'gallons');
    handle.requestDataOnSimObject(REQ_MAIN, DEF_MAIN, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.SECOND, 0, 0, 0, 0);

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
          state.sim.tanks.leftMain = d.readFloat64();
          state.sim.tanks.rightMain = d.readFloat64();
          state.sim.tanks.leftTip = d.readFloat64();
          state.sim.tanks.rightTip = d.readFloat64();
          state.sim.updatedAt = Date.now();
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
    state.sim.error = String(e && e.message || e);
  }
  clearTimeout(simReconnectTimer);
  simReconnectTimer = setTimeout(() => { if (!state.sim.connected) connectSim(); }, 5000);
}
connectSim();
setInterval(() => { if (!state.sim.connected) { clearTimeout(simReconnectTimer); connectSim(); } }, 15000);

// ============================================================ SimBrief OFP (optional)
function readSimbriefAlias() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(COMPANION_DIR, 'onair-config.json'), 'utf8'));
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
    const st = fs.statSync(SIM_REPORT);
    state.report.mtime = st.mtimeMs;
    const txt = fs.readFileSync(SIM_REPORT, 'utf8');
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

function controllableSplit(stations) {
  // returns { seats: {pilot, copilot, rearL, rearR}, baggage, hiddenLbs }
  const out = { pilot: { w: 0 }, copilot: { w: 0 }, rearL: { w: 0 }, rearR: { w: 0 }, baggage: 0, hiddenLbs: 0, hiddenNames: [] };
  let rearSeen = 0;
  for (const s of stations) {
    const n = s.name.trim().toLowerCase();
    if (n === 'pilot') out.pilot.w += s.weight;
    else if (n === 'co-pilot' || n === 'copilot') out.copilot.w += s.weight;
    else if (n === 'rear passenger') {
      if (rearSeen === 0) out.rearL.w += s.weight; else out.rearR.w += s.weight;
      rearSeen++;
    } else if (n === 'baggage') out.baggage += s.weight;
    else { out.hiddenLbs += s.weight; if (s.weight) out.hiddenNames.push(`${s.name}=${s.weight}`); }
  }
  return out;
}

function splitFuel(totalGal) {
  const t = Math.max(0, Math.min(COMANCHE.totalCapGal, totalGal));
  const wingEach = Math.min(COMANCHE.wingTankMaxGal, t / 2);
  const rem = Math.max(0, t - 2 * wingEach);
  const tipEach = Math.min(COMANCHE.tipTankMaxGal, rem / 2);
  return {
    leftWing: round1(wingEach), rightWing: round1(wingEach),
    leftTip: round1(tipEach), rightTip: round1(tipEach),
    total: round1(2 * wingEach + 2 * tipEach),
  };
}

function recommendPayload(dueLbs, hiddenLbs, crewLbs, paxLbs, cargoLbs) {
  // Target: controllable stations (4 seats + baggage) must sum to due - hidden, because
  // OnAir counts every payload station (incl. oil + tip-tank weights it never wrote).
  const target = Math.max(0, dueLbs - hiddenLbs);
  const crewCount = crewLbs > 0 ? Math.max(1, Math.round(crewLbs / 190)) : 0;
  const paxCount = paxLbs > 0 ? Math.round(paxLbs / 190) : 0;
  const people = crewCount + paxCount;             // every person weighed 190 lb, like OnAir
  const seats = [0, 0, 0, 0];                       // pilot, copilot, rearL, rearR
  for (let i = 0; i < Math.min(4, people); i++) seats[i] = 190;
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

  // 1. people are seated; cargo goes to baggage (up to the tablet's 200 lb alert limit)
  bag = Math.min(COMANCHE.baggageMaxLbs, Math.max(0, cargoLbs + Math.max(0, people - 4) * 190));
  // 2. close the gap to target: seats first (closer to the centre of gravity), then baggage, then seats again
  let diff = target - (seats.reduce((a, b) => a + b, 0) + bag);
  if (diff > 0) {
    diff = waterSeats(diff, COMANCHE.seatMaxLbs);
    if (diff > 0) {
      const addBag = Math.min(diff, Math.max(0, COMANCHE.baggageMaxLbs - bag));
      bag += addBag; diff -= addBag;
    }
    if (diff > 0) { // baggage past the 200 lb alert limit if the load needs it
      const addBag = Math.min(diff, Math.max(0, COMANCHE.baggageHardMaxLbs - bag));
      bag += addBag; diff -= addBag;
    }
  } else if (diff < 0) {
    let take = -diff;
    const fromBag = Math.min(take, bag); bag -= fromBag; take -= fromBag;
    drainSeats(take);
  }

  // round (integers) and put the residual into baggage, or the heaviest seat if baggage would go negative
  let rounded = seats.map((v) => Math.max(0, Math.round(v)));
  let bagR = Math.max(0, Math.round(bag));
  let residual = Math.round(target - (rounded.reduce((a, b) => a + b, 0) + bagR));
  if (bagR + residual >= 0 && bagR + residual <= COMANCHE.baggageHardMaxLbs) bagR += residual;
  else if (residual > 0) rounded[3] += residual;
  else { const i = rounded.indexOf(Math.max(...rounded)); rounded[i] = Math.max(0, rounded[i] + residual); }

  const sumLbs = rounded.reduce((a, b) => a + b, 0) + bagR;
  return {
    targetLbs: round1(target),
    seats: { pilot: rounded[0], copilot: rounded[1], rearL: rounded[2], rearR: rounded[3] },
    baggageLbs: bagR,
    sumLbs,
    projectedSimPayloadLbs: round1(sumLbs + hiddenLbs),
    overCapacity: (bagR > COMANCHE.baggageHardMaxLbs) || rounded.some((v) => v > COMANCHE.seatMaxLbs),
    people: { crewCount, paxCount, personLbs: 190, seated: Math.min(4, people), unseatedPeople: Math.max(0, people - 4) },
    cargoLbs,
  };
}

function estimateTripFuelGal(fp, sim) {
  try {
    if (!fp || !fp.departure || !fp.destination) return null;
    const dep = { lat: Number(fp.departure.lat), lng: Number(fp.departure.lng) };
    const dest = { lat: Number(fp.destination.lat), lng: Number(fp.destination.lng) };
    if (!(dep.lat || dep.lng) || !(dest.lat || dest.lng)) return null;
    const dist = haversineNm(dep, dest);
    const speed = Number(sim.designSpeedKt) || 140;
    const ff = Number(sim.estFuelFlowPph) || 60;
    const tripH = dist / speed;
    const reserveH = COMANCHE.reserveMin / 60;
    const lbs = ff * (tripH + reserveH);
    const lpg = Number(sim.lbsPerGal) > 4 ? Number(sim.lbsPerGal) : COMANCHE.lbsPerGal;
    const gal = Math.min(COMANCHE.usableGal, Math.ceil((lbs / lpg + COMANCHE.taxiGal) * 2) / 2);
    return { distanceNm: round1(dist), speedKt: speed, ffPph: ff, reserveMin: COMANCHE.reserveMin, gal, lbs: Math.round(lbs) };
  } catch (_) { return null; }
}

function computeDerived() {
  const s = state.sim, o = state.onair, sb = state.simbrief;
  const d = { simPayload: null, controllable: null, recommended: null, fuel: null, issues: [], isComanche: null };
  if (s.connected && s.stations.length) {
    const split = controllableSplit(s.stations);
    d.controllable = split;
    d.simPayload = round1(s.stations.reduce((a, x) => a + (x.weight || 0), 0));
    d.isComanche = COMANCHE.match.test(s.title || '');
    const p = o.payload;
    const fp = o.flightPlan;
    if (p && typeof p.dueLbs === 'number' && p.dueLbs > 0) {
      d.recommended = recommendPayload(p.dueLbs, split.hiddenLbs, Number(p.crewLbs) || 0, Number(p.paxLbs) || 0, Number(p.cargoLbs) || 0);
    }
    // fuel plan
    let fuelTarget = null, source = null, sbFuel = null;
    if (sb.ofp && sb.ofp.planRampLbs && sb.match) {
      const lpg = Number(s.lbsPerGal) > 4 ? Number(s.lbsPerGal) : COMANCHE.lbsPerGal;
      sbFuel = round1(Math.min(COMANCHE.totalCapGal, sb.ofp.planRampLbs / lpg));
      fuelTarget = sbFuel; source = 'simbrief';
    }
    const est = estimateTripFuelGal(fp, s);
    if (fuelTarget == null && est) { fuelTarget = est.gal; source = 'estimate'; }
    d.fuel = { targetGal: fuelTarget, source, simbriefGal: sbFuel, estimate: est, split: fuelTarget != null ? splitFuel(fuelTarget) : null };
    // issue flags
    const onGround = s.onGround === true;
    if (state.report.accuDirty) {
      d.issues.push({ level: 'warn', text: 'Asobo crash report shows Accusim.wasm Dirty (an earlier WASM fault). If the tablet shows numbers that OnAir does not see, exit to menu and reload the flight.' });
    }
    if (d.isComanche === false) d.issues.push({ level: 'info', text: `Loaded aircraft title does not look like the Comanche: "${s.title}"` });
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
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/api/state') {
    computeDerived();
    return sendJson(res, 200, { now: state.now, sim: state.sim, onair: state.onair, simbrief: state.simbrief, report: state.report, derived: state.derived, comanche: COMANCHE });
  }
  if (url.pathname === '/api/refresh-simbrief') { refreshSimbrief(true).finally(() => sendJson(res, 200, { ok: true, simbrief: state.simbrief })); return; }
  if (url.pathname === '/api/efb-log') {
    console.log(`[efb] ${url.searchParams.get('s') || ''} ${url.searchParams.get('m') || ''}`.trim());
    return sendJson(res, 200, { ok: true });
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    try {
      const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
    } catch (e) { res.writeHead(500); res.end('missing dashboard'); }
    return;
  }
  res.writeHead(404); res.end('not found');
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`[bridge] dashboard http://127.0.0.1:${PORT}/  (state /api/state)`);
});

process.on('uncaughtException', (e) => { console.error('[bridge] uncaught:', e && e.stack || e); });
process.on('unhandledRejection', (e) => { console.error('[bridge] unhandled:', e && e.stack || e); });
