import { FSComponent, DisplayComponent } from '@microsoft/msfs-sdk';
import { App, AppView, AppBootMode, AppSuspendMode, Efb } from '@microsoft/msfs-efb-api';

const BASE_URL = 'coui://html_ui/efb_ui/efb_apps/OnAirLoadsheetApp';
const API_URL = 'http://127.0.0.1:8791/api/state';

// diagnostic beacon -> local bridge log (/api/efb-log)
function efbLog(stage, msg) {
  try {
    var x = new XMLHttpRequest();
    x.open('GET', 'http://127.0.0.1:8791/api/efb-log?s=' + encodeURIComponent(stage) + '&m=' + encodeURIComponent(String(msg == null ? '' : msg)), true);
    x.send();
  } catch (e) { /* ignore */ }
}
efbLog('module', 'loaded');

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (v, d = 1) => (v == null || Number.isNaN(Number(v))) ? '—' : Number(v).toLocaleString('en-GB', { minimumFractionDigits: d, maximumFractionDigits: d });
const round1 = (x) => Math.round(x * 10) / 10;

function getJson(url, cb) {
  let done = false;
  const fin = (err, text) => { if (done) return; done = true; cb(err, text); };
  try {
    if (typeof XMLHttpRequest !== 'undefined') {
      const x = new XMLHttpRequest();
      x.open('GET', url, true);
      x.timeout = 4000;
      x.onreadystatechange = () => {
        if (x.readyState !== 4) return;
        if (x.status >= 200 && x.status < 300) fin(null, x.responseText);
        else fin('HTTP ' + x.status + (x.status === 0 ? ' (blocked or bridge down)' : ''));
      };
      x.onerror = () => fin('network error');
      x.ontimeout = () => fin('timeout');
      x.send();
      return;
    }
  } catch (e) { /* fall through to fetch */ }
  try {
    if (typeof fetch === 'function') {
      fetch(url).then((r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.text();
      }).then((t) => fin(null, t), (e) => fin(String(e && e.message || e)));
      return;
    }
  } catch (e) { /* no fetch */ }
  fin('no XMLHttpRequest or fetch in this runtime');
}

function pill(label, cls) { return `<span class="ls-pill ${cls || ''}">${esc(label)}</span>`; }

function htmlForError(err) {
  return `<div class="ls-err">
    <b>Bridge not reachable</b><br>
    ${esc(err)}<br>
    <small>Start the bridge on this PC (<code>start-bridge.cmd</code> in the bridge folder), then wait a couple of seconds.</small>
  </div>`;
}

function htmlForState(st) {
  const s = st.sim || {}, o = st.onair || {}, sb = st.simbrief || {}, d = st.derived || {}, rp = st.report || {};
  const P = o.payload;
  const rec = d.recommended;
  const fuel = d.fuel;
  const com = st.comanche || {};

  const pills = [];
  pills.push(pill('SimConnect ' + (s.connected ? 'on' : 'off'), s.connected ? 'ok' : 'bad'));
  pills.push(pill('OnAir ' + (o.connected ? 'live' : 'offline'), o.connected ? 'ok' : 'bad'));
  pills.push(pill('SimBrief ' + (sb.ofp ? (sb.match ? 'match' : 'mismatch') : 'none'), sb.ofp && sb.match ? 'ok' : (sb.ofp ? 'warn' : '')));
  if (rp.accuDirty) pills.push(pill('Accusim WASM was Dirty', 'warn'));
  pills.push(pill('ts ' + new Date(st.now).toLocaleTimeString(), ''));

  let body = '';

  const issues = (d.issues || []).map((i) => `<div class="ls-issue">${esc(i.text)}</div>`).join('');

  if (rec && fuel && fuel.split) {
    const f = fuel.split;
    const src = fuel.source === 'simbrief' ? 'SimBrief OFP block fuel'
      : fuel.source === 'estimate' ? ('estimate ' + (fuel.estimate ? fuel.estimate.distanceNm + ' NM + ' + com.reserveMin + ' min' : ''))
      : '';
    let fp = o.flightPlan || {};
    const route = (fp.departure && fp.departure.icao ? fp.departure.icao : '?') + ' → ' + (fp.destination && fp.destination.icao ? fp.destination.icao : '?');

    body += `<div class="ls-route">${esc(route)} <span class="ls-dim">· ${esc(s.title || '')}</span></div>`;

    body += `<div class="ls-sec">FUEL — enter in the A2A tablet <span class="ls-tag">${esc(src)}</span></div>`;
    body += `<div class="ls-g4">
      <div class="ls-cell"><div class="ls-lbl">LEFT TIP</div><div class="ls-val">${fmt(f.leftTip, 1)}<span>gal</span></div></div>
      <div class="ls-cell"><div class="ls-lbl">LEFT WING</div><div class="ls-val">${fmt(f.leftWing, 1)}<span>gal</span></div></div>
      <div class="ls-cell"><div class="ls-lbl">RIGHT WING</div><div class="ls-val">${fmt(f.rightWing, 1)}<span>gal</span></div></div>
      <div class="ls-cell"><div class="ls-lbl">RIGHT TIP</div><div class="ls-val">${fmt(f.rightTip, 1)}<span>gal</span></div></div>
    </div>`;
    body += `<div class="ls-line">total <b>${fmt(f.total, 1)} gal</b>${fuel.source !== 'simbrief' ? ' · no matching SimBrief OFP: this is a “enough for the leg” estimate — OnAir\'s own fuel field / W&amp;B helper has the exact planned figure' : ''}</div>`;

    body += `<div class="ls-sec">PAYLOAD — enter in the A2A tablet <span class="ls-tag">${fmt(rec.sumLbs, 0)} lb</span></div>`;
    body += `<div class="ls-g5">
      <div class="ls-cell"><div class="ls-lbl">PILOT</div><div class="ls-val">${fmt(rec.seats.pilot, 0)}<span>lb</span></div></div>
      <div class="ls-cell"><div class="ls-lbl">CO-PILOT</div><div class="ls-val">${fmt(rec.seats.copilot, 0)}<span>lb</span></div></div>
      <div class="ls-cell"><div class="ls-lbl">REAR L</div><div class="ls-val">${fmt(rec.seats.rearL, 0)}<span>lb</span></div></div>
      <div class="ls-cell"><div class="ls-lbl">REAR R</div><div class="ls-val">${fmt(rec.seats.rearR, 0)}<span>lb</span></div></div>
      <div class="ls-cell"><div class="ls-lbl">BAGGAGE</div><div class="ls-val">${fmt(rec.baggageLbs, 0)}<span>lb</span></div></div>
    </div>`;
    body += `<div class="ls-line">controllable target <b>${fmt(rec.targetLbs, 0)} lb</b> = OnAir due ${fmt(P.dueLbs, 0)} − hidden stations ${fmt(d.controllable ? d.controllable.hiddenLbs : 0, 0)} lb (oil, tip tanks…)${rec.people.unseatedPeople ? ' · <b>⚠ ' + rec.people.unseatedPeople + " pax don't fit 4 seats</b>" : ''}</div>`;
    if (rec.overCapacity) body += `<div class="ls-issue">That load doesn't fit the comfortable tablet limits (baggage ${com.baggageMaxLbs || 200} lb / seat ${com.seatMaxLbs || 250} lb). Check the distribution + CG on the tablet.</div>`;

    if (issues) body += issues;

    const ok = P && P.ok;
    body += `<div class="ls-check ${ok ? 'ls-ok' : 'ls-bad'}">
      <div class="ls-check-main">${ok ? '✓' : '✗'} OnAir sees <b>${fmt(P.simLbs, 0)} lb</b> of <b>${fmt(P.dueLbs, 0)} lb</b> due ${ok ? '— within tolerance' : '— not matching yet'}</div>
      ${P && typeof P.simLbs === 'number' && typeof P.dueLbs === 'number' ? `<div class="ls-line">difference ${P.simLbs - P.dueLbs >= 0 ? '+' : ''}${fmt(P.simLbs - P.dueLbs, 0)} lb · crew ${fmt(P.crewLbs, 0)} · pax ${fmt(P.paxLbs, 0)} · cargo ${fmt(P.cargoLbs, 0)} lb</div>` : ''}
      ${o.tracking && o.tracking.hint ? `<div class="ls-line">${esc(o.tracking.hint)}</div>` : ''}
    </div>`;
  } else if (P && P.dueLbs) {
    body += `<div class="ls-wait">OnAir plan is present, but the simulator data is not ready yet.</div>`;
  } else {
    body += `<div class="ls-wait">No OnAir flight is prepared.<br><small>In OnAir: take a job → Flight Dispatch → <b>Dispatch</b> (not Start Tracking). This page fills in as soon as the flight exists in the Companion.</small></div>`;
    if (s.connected) {
      body += `<div class="ls-simline">SIM now: ${esc(s.title || '—')} · fuel ${fmt(s.fuelTotalGal, 1)} gal · payload ${fmt(d.simPayload, 0)} lb · CG ${s.cgPct != null ? fmt(s.cgPct * 100, 1) + '%' : '—'}</div>`;
    }
  }

  if (!rec && issues) body += issues;

  return `<div class="ls-top">
      <div class="ls-title">ONAIR → COMANCHE LOAD SHEET</div>
      <div class="ls-pills">${pills.join('')}</div>
    </div>
    <div class="ls-body">${body}</div>
    <div class="ls-foot">read-only bridge · 127.0.0.1:8791 · refresh 2 s</div>`;
}

class LoadsheetPage extends DisplayComponent {
  constructor(props) {
    super(props);
    this._root = FSComponent.createRef();
    this._timer = null;
    this._last = '';
    this._inFlight = false;
  }

  // EFB AppViewService lifecycle hooks — it calls entry.ref.onOpen()/onResume()/
  // onPause()/onClose() unconditionally when a page opens/closes. Without these
  // the view stack threw "entry.ref.onOpen is not a function": black page + dead EFB.
  onOpen() {}
  onClose() {}
  onResume() {}
  onPause() {}
  onUpdate() {}

  onAfterRender(node) {
    super.onAfterRender(node);
    if (this._timer) clearInterval(this._timer);
    this._tick();
    this._timer = setInterval(() => this._tick(), 2000);
  }

  _set(html) {
    const el = this._root.instance;
    if (!el) return;
    if (this._last !== html) {
      this._last = html;
      el.innerHTML = html;
    }
  }

  _tick() {
    if (this._inFlight) return;
    this._inFlight = true;
    getJson(API_URL, (err, txt) => {
      this._inFlight = false;
      if (err) { this._set(htmlForError(err)); return; }
      try { this._set(htmlForState(JSON.parse(txt))); }
      catch (e) { this._set(htmlForError('bad state: ' + (e && e.message || e))); }
    });
  }

  destroy() {
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
    super.destroy();
  }

  render() {
    return FSComponent.buildComponent('div', { class: 'ls-app', ref: this._root });
  }
}

class OnAirLoadsheetView extends AppView {
  constructor(props) {
    super(props);
    this.defaultView = 'Main';
  }

  registerViews() {
    this.appViewService.registerPage('Main', () =>
      FSComponent.buildComponent(LoadsheetPage, { appViewService: this.appViewService }));
  }

  render() {
    return FSComponent.buildComponent('div', { class: 'ls-view' }, super.render());
  }
}

class OnAirLoadsheetApp extends App {
  constructor() {
    super();
    this.BootMode = AppBootMode.COLD;
    this.SuspendMode = AppSuspendMode.SLEEP;
    efbLog('ctor', 'new app');
  }

  get name() { return 'OnAir Loadsheet'; }

  get icon() { return `${BASE_URL}/Assets/app-icon.svg`; }

  async install() {
    efbLog('install', 'start');
    try {
      await Promise.race([
        Efb.loadCss(`${BASE_URL}/OnAirLoadsheetApp.css`),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
      efbLog('install', 'css done');
    } catch (e) {
      // stylesheet already loaded or loadCss rejected — the app still works unstyled
      efbLog('install', 'css err ' + (e && e.message || e));
    }
  }

  render() {
    return FSComponent.buildComponent(OnAirLoadsheetView, { bus: this.bus });
  }
}

function registerLoadsheetApp() {
  try {
    efbLog('use', 'attempt efb=' + (typeof Efb) + ' bus=' + !!(Efb && Efb.bus));
    Efb.use(OnAirLoadsheetApp);
    efbLog('use', 'ok');
    return true;
  } catch (e) {
    efbLog('use-err', e && (e.stack || e.message || String(e)));
    return false;
  }
}

if (!registerLoadsheetApp()) {
  let tries = 0;
  const timer = setInterval(() => {
    tries += 1;
    if (registerLoadsheetApp() || tries >= 40) clearInterval(timer);
  }, 500);
}
