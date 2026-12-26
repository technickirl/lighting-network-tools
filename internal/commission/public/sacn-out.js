'use strict';
// sACN control: this tool as a small sACN source (internal/sacn, /api/sacn/out).
// The server holds the patch, the profiles and every level, and does the sending;
// this page asks for its state twice a second and posts changes. A fader being
// dragged posts its level at most 25 times a second and ignores the server's
// value for that channel until it is let go, so it does not jump back.
// Fixture and profile names can come from RDM or an imported file: esc() them.

const soEls = {
  status: $('soStatus'), bar: $('soBar'), state: $('soState'), sendTo: $('soSendTo'), dest: $('soDest'), iface: $('soIface'), priority: $('soPriority'), name: $('soName'), over: $('soOver'), overLabel: $('soOverLabel'),
  start: $('btnSoStart'), stop: $('btnSoStop'), clear: $('btnSoClear'), banner: $('soBanner'),
  fixtures: $('soFixtures'), channels: $('soChannels'), profiles: $('soProfiles'),
  addName: $('soAddName'), addProfile: $('soAddProfile'), addUniverse: $('soAddUniverse'), addAddress: $('soAddAddress'), addCount: $('soAddCount'),
  add: $('btnSoAdd'), addNote: $('soAddNote'), tiles: $('soTiles'),
  rawUniverse: $('soRawUniverse'), rawInfo: $('soRawInfo'), release: $('btnSoRelease'), rawSel: $('soRawSel'), rawLevel: $('soRawLevel'), rawValue: $('soRawValue'),
  rawZero: $('btnSoRawZero'), rawHalf: $('btnSoRawHalf'), rawFull: $('btnSoRawFull'), rawNone: $('btnSoRawNone'), rawNote: $('soRawNote'), grid: $('soGrid'),
  uniInfo: $('soUniInfo'), uniChips: $('soUniChips'), sendAll: $('btnSoSendAll'), sendNone: $('btnSoSendNone'), uniAdd: $('soUniAdd'), uniAddBtn: $('btnSoUniAdd'), uniNote: $('soUniNote'),
  newProfile: $('btnSoNewProfile'), importBtn: $('btnSoImport'), importFile: $('soImportFile'), profileNote: $('soProfileNote'), editor: $('soEditor'), profileList: $('soProfileList'),
};

let soOn = false, soTimer = null, soBusy = false;
let so = null;                 // the last /api/sacn/out answer
const soLevelErrors = new Map(); // universe → last refused level write
let soError = '';              // why the last Start, Stop or Clear failed
let soTab = load('commission.soTab', 'fixtures');
let soFilled = false;          // the bar's inputs were filled from the server once
const soLevels = {};           // universe → Uint8Array(512), this page's copy
const soHold = new Map();      // "universe:address" → time until which the server's level is ignored
const soQueue = new Map();     // universe → Map(address → level) waiting to be posted
let soFlushTimer = null;
const soOpen = new Set();      // fixture ids whose other channels are shown
const soPick = new Set();      // selected fixture ids: the one at the lowest address is their master
let soTilesSig = '', soProfilesSig = '', soIfaceSig = '', soProfileOptsSig = '', soGridSig = '';
const soSel = new Set();       // selected addresses on the Channels tab
let soSelLast = null;
let soDragging = null;          // the fader being dragged
let soUni = 'all';              // the universe chip that is picked: its fixtures are the ones shown
let soUniSig = '';
let soDraft = null;            // the profile being edited: { was, name, channels: [{name,type,default}] }

function sacnOutShown(on) {
  if (on === soOn) return;
  soOn = on;
  clearInterval(soTimer);
  if (!on) { soEls.over.checked = false; return; }
  soPoll();
  soTimer = setInterval(soPoll, 500);
}

// Every post carries the "Send over other sources" tick: the server refuses to begin
// sending a universe another source is on without it (start, send, levels, fixtures/add).
const SO_CANCELLED = 'Cancelled by Stop output';
let soWrites = Promise.resolve();
let soEpoch = 0, soStopGeneration = 0;
function soPost(path, body = {}) {
  // Capture permission at gesture time, never after a slow request.
  const payload = {...body, overOthers:soEls.over.checked && soOn};
  const generation = soStopGeneration;
  const send = () => {
    if (generation !== soStopGeneration && ['start','levels','fixtures/highlight'].includes(path)) {
      throw Error(SO_CANCELLED);
    }
    return operatorRequest('/api/sacn/out/' + path, payload);
  };
  ++soEpoch;
  if (path === 'stop') {
    ++soStopGeneration;
    soEls.over.checked = false;
    soQueue.clear();
    soHold.clear();
    return send(); // Stop must never wait for a fader.
  }
  if (path === 'release') {
    soQueue.delete(body.universe);
    for (const key of soHold.keys()) if (key.startsWith(body.universe + ':')) soHold.delete(key);
  } else if (path === 'fixtures/remove' || path === 'profiles/save' || path === 'start') {
    if (soQueue.size) soFlush();
    soHold.clear();
  }
  const run = soWrites.then(send);
  soWrites = run.catch(() => {});
  return run;
}

async function soPoll() {
  if (soBusy || document.hidden) return;
  soBusy = true;
  const epoch = soEpoch;
  try {
    const snapshot = await fxCall('/api/sacn/out');
    if (epoch === soEpoch) {
      if (soError.startsWith('This page cannot reach')) soError = '';
      soApply(snapshot);
    }
  } catch (e) { soError = 'This page cannot reach the tool: ' + e.message; soRender(); }
  soBusy = false;
}

function soApply(state) {
  if (!state || !state.universes) return;
  if (so && so.running && !state.running) soEls.over.checked = false;
  const refreshProfiles = state.profiles && typeof flProfs !== 'undefined' && currentView() === 'fxlayout' && JSON.stringify(so?.profiles) !== JSON.stringify(state.profiles);
  so = state;
  if (refreshProfiles) { flHtml = null; renderFxLayout(true); }
  const now = Date.now(), seen = new Set();
  for (const u of so.universes) {
    seen.add(String(u.universe));
    const mine = soLevels[u.universe] || (soLevels[u.universe] = new Uint8Array(512));
    const s = atob(u.levels);
    for (let i = 0; i < 512; i++) {
      const key = u.universe + ':' + (i + 1);
      if (soHold.has(key)) { if (soHold.get(key) > now) continue; soHold.delete(key); }
      mine[i] = s.charCodeAt(i);
    }
  }
  for (const u of Object.keys(soLevels)) if (!seen.has(u)) delete soLevels[u];
  soRender();
}

function soLevel(u, a) { const l = soLevels[u]; return l ? l[a - 1] : 0; }

// Set levels here and queue them for the server.
function soSet(u, pairs) {
  const mine = soLevels[u] || (soLevels[u] = new Uint8Array(512));
  let q = soQueue.get(u);
  if (!q) soQueue.set(u, q = new Map());
  const until = Date.now() + 900;
  for (const [a, v] of pairs) { mine[a - 1] = v; q.set(a, v); soHold.set(u + ':' + a, until); }
  if (!soFlushTimer) soFlushTimer = setTimeout(soFlush, 40);
  soDrawLevels();
}

function soFlush() {
  clearTimeout(soFlushTimer);
  soFlushTimer = null;
  const batches = [...soQueue];
  soQueue.clear();
  for (const [universe,q] of batches) {
    soPost('levels', {universe, set:[...q]}).then(() => {
      if (soLevelErrors.delete(universe)) soRender();
    }, e => {
      if (e.message === SO_CANCELLED) return; // Stop did that on purpose
      soLevelErrors.set(universe, 'Could not set levels on universe ' + universe + ': ' + e.message);
      soRender();
    });
  }
}
function soClear() {
  clearTimeout(soFlushTimer);
  soFlushTimer = null;
  soQueue.clear();
  soHold.clear();
  return soCommand('clear');
}

// ─── The output bar ─────────────────────────────────────────────────────────
// Unicast sends every universe to each LumiNode and LumiCore in the device list that
// answers (a node ignores the universes it does not use), with no multicast at all.
// The device list is app.js's state; the server checks the addresses again.
function soNodeIPs() {
  const ips = new Set(((typeof state !== 'undefined' && state && state.devices) || [])
    .filter(d => d.apiKind === 'luminode' && d.reachable && /^\d+\.\d+\.\d+\.\d+$/.test(d.ip || '')).map(d => d.ip));
  const key = ip => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);
  return [...ips].sort((a, b) => key(a) - key(b));
}
function soUnicast() { return soEls.sendTo.value === 'unicast'; }

function soStartWhyNot() {
  if (!so) return 'Not connected to the tool yet';
  if (so.running) return 'Already sending';
  if (soUnicast()) {
    if (!soNodeIPs().length) return 'No LumiNode or LumiCore that answers is in the device list: scan on the Devices view first';
  } else {
    if (!so.interfaces.length) return 'This computer has no network connection to send from';
    if (!soEls.iface.value) return 'Choose the network connection to send from first';
  }
  if (!so.universes.length) return 'Nothing to send yet: patch a fixture or set a channel first';
  if (!so.universes.some(u => u.sending)) return 'No universe is ticked to send';
  const p = Number(soEls.priority.value);
  if (!/^\d+$/.test(soEls.priority.value.trim()) || p > 200) return 'Priority runs from 0 to 200';
  const o = soInTheWay(p);
  if (o) return `${o.name || 'Another source'} (${o.ip}, priority ${o.priority}) is sending universe ${o.universe}: tick "Send over other sources" to start anyway`;
  return '';
}
// The first other source that this tool, at this priority, would mix with or take over on a
// ticked universe; none once "Send over other sources" is ticked. The server checks the same.
function soInTheWay(priority) {
  if (soEls.over.checked) return null;
  for (const u of so.universes) {
    if (!u.sending) continue;
    for (const o of u.others) if (o.priority <= priority || o.perAddress) return Object.assign({ universe: u.universe }, o);
  }
  return null;
}

function soRender() {
  if (!so) return;
  const running = so.running;
  if (!soFilled || running) {
    if (document.activeElement !== soEls.priority) soEls.priority.value = so.priority;
    if (document.activeElement !== soEls.name) soEls.name.value = so.name;
    if (document.activeElement !== soEls.sendTo) soEls.sendTo.value = so.sendTo === 'unicast' ? 'unicast' : 'multicast';
    soFilled = true;
  }
  const sig = JSON.stringify(so.interfaces) + so.interface + running;
  if (sig !== soIfaceSig && document.activeElement !== soEls.iface) {
    const keep = running ? so.interface : (soEls.iface.value || so.interface);
    // No connection is picked for the operator: a laptop's first one is often its Wi-Fi.
    soEls.iface.innerHTML = `<option value="">${so.interfaces.length ? 'choose…' : 'no network'}</option>` +
      so.interfaces.map(i => `<option value="${esc(i.name)}">${esc(i.name)} · ${esc(i.address)}</option>`).join('');
    soEls.iface.value = so.interfaces.some(i => i.name === keep) ? keep : '';
    soIfaceSig = sig;
  }
  for (const el of [soEls.sendTo, soEls.iface, soEls.priority, soEls.name]) { el.disabled = running; el.title = running ? 'Stop the output to change this' : ''; }
  if (!running) soEls.sendTo.title = 'Multicast is the normal sACN way. Luminex nodes (unicast) sends every universe straight to each LumiNode and LumiCore in the device list, for where multicast cannot be sent (an iPad)';
  const uni = running ? so.sendTo === 'unicast' : soUnicast();
  if (uni && !running) { soEls.iface.disabled = true; soEls.iface.title = 'Unicast goes to each node by its address, so this computer picks the connection itself'; }

  // Where unicast sends: the nodes it was started with, or, stopped, the ones it would start with.
  const nodes = soNodeIPs(), sentTo = so.destinations || [];
  soEls.dest.classList.toggle('hidden', !uni);
  if (uni) {
    const list = running ? sentTo : nodes;
    const missing = running ? nodes.filter(ip => !sentTo.includes(ip)) : [];
    soEls.dest.innerHTML = (running ? 'Sending to ' : 'Will send to ') +
      (list.length ? `${list.length} node${list.length === 1 ? '' : 's'}: ${list.map(esc).join(', ')}.` : 'no node yet: scan on the Devices view.') +
      (missing.length ? ` Not to ${missing.map(esc).join(', ')}, found since it started: Stop and Start output to include ${missing.length === 1 ? 'it' : 'them'}.` : '');
  }

  soEls.bar.classList.toggle('so-live', running);
  soEls.state.textContent = running ? (so.dry ? 'DRY RUN' : 'SENDING') : 'OUTPUT OFF';
  const us = so.universes.filter(u => u.sending).map(u => u.universe); // the ticked ones
  const how = so.sendTo === 'unicast' ? ` to ${sentTo.length} node${sentTo.length === 1 ? '' : 's'} (unicast)` : '';
  soEls.status.textContent = !running ? '— off' : us.length ? `— sending universe${us.length === 1 ? '' : 's'} ${us.join(', ')} at priority ${so.priority}${how}` : '— on, but no universe is ticked to send';

  soEls.overLabel.classList.toggle('so-over-on', soEls.over.checked);
  const why = soStartWhyNot();
  soEls.start.disabled = !!why;
  soEls.start.title = why || `Start sending ${us.length} universe${us.length === 1 ? '' : 's'} (${us.join(', ')}) ` + (uni ? `to ${nodes.length} node${nodes.length === 1 ? '' : 's'}` : 'onto the network');
  soEls.stop.disabled = !running;
  soEls.stop.title = running ? 'Stop sending. Levels are kept; nodes go back to their other sources' : 'The output is off';
  soEls.clear.disabled = !so.universes.length;
  soEls.clear.title = so.universes.length ? 'Every fixture to its defaults, every other channel to zero' : 'No levels set';

  const lines = [];
  let cls = 'banner';
  if (soError) { lines.push(esc(soError)); cls = 'banner err'; }
  for (const message of soLevelErrors.values()) {
    lines.push(esc(message));
    cls = 'banner err';
  }
  if (so.error) { lines.push(esc(so.error)); cls = 'banner err'; }
  if (running && so.dry) lines.push('DRY RUN: the output is running but nothing is sent to the network.');
  if (so.rxError) { lines.push(`Cannot listen for other sACN sources (${esc(so.rxError)}), so a console sending to these universes would not be shown here.`); cls = 'banner err'; }
  for (const u of so.universes) {
    for (const o of u.others) {
      lines.push(`Universe ${u.universe}: <strong>${esc(o.name || 'another source')}</strong> (${esc(o.ip)}, priority ${o.priority}) is sending too. ` +
        (o.priority > so.priority ? 'It has the higher priority, so nodes follow it and ignore this tool.' :
          o.priority < so.priority ? `This tool has the higher priority, so nodes follow this tool${running ? '' : ' once it starts'}.` :
            'At the same priority a node takes the higher of the two levels on each channel.'));
    }
  }
  soEls.banner.className = lines.length ? cls : 'banner hidden';
  soEls.banner.innerHTML = lines.join('<br>');

  for (const t of document.querySelectorAll('.so-tab')) t.classList.toggle('active', t.dataset.so === soTab);
  soEls.fixtures.classList.toggle('hidden', soTab !== 'fixtures');
  soEls.channels.classList.toggle('hidden', soTab !== 'channels');
  soEls.profiles.classList.toggle('hidden', soTab !== 'profiles');

  const opts = JSON.stringify(so.profiles.map(p => [p.name, p.channels.length]));
  if (opts !== soProfileOptsSig && document.activeElement !== soEls.addProfile) {
    const keep = soEls.addProfile.value;
    soEls.addProfile.innerHTML = so.profiles.map(p => `<option value="${esc(p.name)}">${esc(p.name)} · ${p.channels.length} ch</option>`).join('');
    if (so.profiles.some(p => p.name === keep)) soEls.addProfile.value = keep;
    soProfileOptsSig = opts;
  }
  soRenderUni();
  soRenderTiles();
  soRenderGrid();
  soRenderProfiles();
  soDrawLevels();
}

// ─── Universes ──────────────────────────────────────────────────────────────
// The fixtures the Fixtures tab shows: all of them, or the picked universe's.
function soShown() { return soUni === 'all' ? so.fixtures : so.fixtures.filter(f => f.universe === soUni); }

function soRenderUni() {
  if (soUni !== 'all' && !so.universes.some(u => u.universe === soUni)) soUni = 'all';
  const n = so.universes.length, sent = so.universes.filter(u => u.sending).length;
  soEls.uniInfo.textContent = n ? `${sent} of ${n} universe${n === 1 ? '' : 's'} ticked to send.` + (so.running ? '' : ' Nothing goes out until Start output.')
    : 'No universes yet: patch a fixture, set a channel, or add one here.';
  soEls.sendAll.disabled = !n || sent === n;
  soEls.sendAll.title = !n ? 'No universes yet' : sent === n ? 'Every universe is already ticked' : 'Tick every universe here, empty ones too';
  soEls.sendNone.disabled = !sent;
  soEls.sendNone.title = sent ? 'Untick every universe: nothing is sent, and patch and levels are kept' : 'No universe is ticked';
  const add = soNum(soEls.uniAdd), addWhy = !soEls.uniAdd.value.trim() ? 'Type a universe first' : !(add >= 1 && add <= 63999) ? 'Universes run from 1 to 63999'
    : so.universes.some(u => u.universe === add) ? `Universe ${add} is already here` : n >= so.maxOutput ? `This tool sends at most ${so.maxOutput} universes at once` : '';
  soEls.uniAddBtn.disabled = !!addWhy;
  soEls.uniAddBtn.title = addWhy || `Add universe ${add}, ticked, with every channel at zero`;

  const rows = so.universes.map(u => [u.universe, u.fixtures, u.sending, !!(soLevels[u.universe] && soLevels[u.universe].some(v => v))]);
  const sig = JSON.stringify([rows, soUni, so.running, so.fixtures.length]);
  if (sig === soUniSig) return;
  soUniSig = sig;
  soEls.uniChips.innerHTML = !n ? '' :
    `<button class="uni-chip${soUni === 'all' ? ' active' : ''}" data-uni="all" title="Show every patched fixture">All <small>${so.fixtures.length}</small></button>` +
    rows.map(([u, fixtures, sending, levels]) => {
      const what = fixtures ? `${fixtures} fixture${fixtures === 1 ? '' : 's'} patched` : levels ? 'Levels set on its channels' : 'Nothing on it: every channel at zero';
      const how = !sending ? 'Not ticked: not sent' : so.running ? 'Being sent now' : 'Ticked: sent once the output starts';
      return `<span class="uni-chip has-tick${soUni === u ? ' active' : ''}" title="Universe ${u}. ${what}. ${how}.">
        <label><input type="checkbox" data-send="${u}" ${sending ? 'checked' : ''} aria-label="Send universe ${u}"></label>
        <button data-uni="${u}">U${u}${fixtures ? ` <small>${fixtures}</small>` : ''}</button></span>`;
    }).join('');
}
soEls.uniChips.addEventListener('change', ev => {
  const b = ev.target.closest('[data-send]');
  if (b) soCommand('send', { universe: Number(b.dataset.send), on: b.checked });
});
soEls.uniChips.addEventListener('click', ev => {
  const b = ev.target.closest('[data-uni]');
  if (!b) return;
  soUni = b.dataset.uni === 'all' ? 'all' : Number(b.dataset.uni);
  if (soUni !== 'all') { // the Channels tab and the patch form follow the chip
    soEls.rawUniverse.value = soUni;
    soEls.addUniverse.value = soUni;
    soSel.clear(); soSelLast = null; soEls.rawNote.textContent = '';
  }
  for (const f of so.fixtures) if (soUni !== 'all' && f.universe !== soUni) soPick.delete(f.id); // nothing stays selected out of sight
  soRender();
});
soEls.sendAll.addEventListener('click', () => { if (!soEls.sendAll.disabled) soCommand('send', { universe: 0, on: true }); });
soEls.sendNone.addEventListener('click', () => { if (!soEls.sendNone.disabled) soCommand('send', { universe: 0, on: false }); });
async function soUniAdd() {
  if (soEls.uniAddBtn.disabled) return;
  const u = soNum(soEls.uniAdd);
  try { soApply(await soPost('send', { universe: u, on: true })); soEls.uniAdd.value = ''; soEls.uniNote.textContent = `› Universe ${u} added, at zero.`; }
  catch (e) { soEls.uniNote.textContent = '› ' + e.message; }
  soRender();
}
soEls.uniAddBtn.addEventListener('click', soUniAdd);
soEls.uniAdd.addEventListener('input', () => { soEls.uniNote.textContent = ''; soRender(); });
soEls.uniAdd.addEventListener('keydown', ev => { if (ev.key === 'Enter') soUniAdd(); });

// ─── Fixtures ───────────────────────────────────────────────────────────────
const SO_INTENSITY = ['red', 'green', 'blue', 'white', 'amber', 'lime', 'warm', 'cool', 'uv'];
const SO_TINT = { red: [255, 0, 0], green: [0, 255, 0], blue: [0, 0, 255], white: [255, 255, 255], amber: [255, 170, 0], lime: [170, 255, 0], warm: [255, 190, 120], cool: [190, 215, 255], uv: [110, 0, 255] };

// A fine channel is the low half of a 16-bit pair with the channel before it: the
// pair is one fader, on the coarse channel, so a fine channel never has its own.
function soFaders(f) { return f.channels.map((c, i) => i).filter(i => !f.channels[i].fine); }
function soIs16(f, i) { return !!(f.channels[i + 1] && f.channels[i + 1].fine); }
function soMain(f) { // the faders a tile always shows: its dimmers, or everything when it has none
  const d = soFaders(f).filter(i => f.channels[i].type === 'dimmer');
  return d.length ? d : soFaders(f);
}

// The selected fixtures in patch order (universe, then address), and their master:
// the first of them, once two or more are selected.
function soPicked() { return so.fixtures.filter(f => soPick.has(f.id)).sort((a, b) => a.universe - b.universe || a.address - b.address); }
function soMaster() { const p = soPicked(); return p.length > 1 ? p[0] : null; }

// "Starting from M select every N": the Mth fixture along the patch (universe, then address) and
// every Nth after it. why says what stops it, for the button's tooltip.
function soNth(n) { const t = n % 100; return n + (t > 10 && t < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'); }
function soEvery() {
  const num = id => { const s = $(id).value.trim(); return /^\d+$/.test(s) ? parseInt(s, 10) : 0; };
  const n = num('soEveryN'), from = num('soEveryFrom'), out = { n, from, ids: [], why: '' }, shown = soShown();
  if (!shown.length) out.why = so.fixtures.length ? `No fixtures on universe ${soUni}` : 'No fixtures patched';
  else if (n < 1) out.why = 'Select every needs a whole number, 1 or more';
  else if (from < 1) out.why = 'Starting from needs a whole number, 1 or more';
  else if (from > shown.length) out.why = `There are only ${shown.length} fixtures, so none is the ${soNth(from)}`;
  else out.ids = [...shown].sort((a, b) => a.universe - b.universe || a.address - b.address).filter((f, i) => i + 1 >= from && (i + 1 - from) % n === 0).map(f => f.id);
  return out;
}

// The channel of fixture g that goes with channel i of fixture f: the same type,
// counted the same way (the second "white" with the second "white"), so fixtures
// of different profiles follow each other where they have the same kind of channel.
// A fine channel goes with the fine channel of the match, if that one is 16 bit too;
// an 8-bit follower takes the coarse half only.
function soMatch(f, i, g) {
  if (f.channels[i].fine) { const j = soMatch(f, i - 1, g); return j >= 0 && soIs16(g, j) ? j + 1 : -1; }
  const type = f.channels[i].type;
  const nth = f.channels.slice(0, i).filter(c => c.type === type && !c.fine).length;
  let seen = 0;
  for (let j = 0; j < g.channels.length; j++) if (g.channels[j].type === type && !g.channels[j].fine && seen++ === nth) return j;
  return -1;
}

// Levels for a fixture, and for the others selected when it is their master.
function soSetFixture(f, pairs) { // pairs: [channel index, level]
  const master = soMaster(), byU = new Map();
  const put = (g, i, v) => { if (!byU.has(g.universe)) byU.set(g.universe, []); byU.get(g.universe).push([g.address + i, v]); };
  for (const [i, v] of pairs) {
    put(f, i, v);
    if (master && master.id === f.id) for (const g of soPicked()) { if (g.id === f.id) continue; const j = soMatch(f, i, g); if (j >= 0) put(g, j, v); }
  }
  for (const [u, list] of byU) soSet(u, list);
}

function soFader(f, i) {
  const c = f.channels[i], a = f.address + i;
  if (soIs16(f, i)) return `<label class="so-ch so-ch16 so-t-${esc(c.type)}"><span title="Addresses ${a} and ${a + 1}: 16 bit, coarse then fine">${esc(c.name)}</span>
    <input type="range" min="0" max="65535" value="0" data-u="${f.universe}" data-a="${a}" data-i="${i}" data-fine="1"><output>0%</output></label>`;
  return `<label class="so-ch so-t-${esc(c.type)}"><span title="Address ${a}">${esc(c.name)}</span>
    <input type="range" min="0" max="255" value="0" data-u="${f.universe}" data-a="${a}" data-i="${i}"><output>0</output></label>`;
}

function soRenderTiles() {
  for (const id of [...soPick]) if (!so.fixtures.some(f => f.id === id)) soPick.delete(id);
  const master = soMaster(), picked = soPicked(), shown = soShown();
  $('soPickInfo').textContent = !so.fixtures.length ? '' : master ? `${picked.length} selected. ${master.name} has the lowest address, so its faders and buttons move them all.` :
    picked.length ? '1 selected. Select another to move them together.' : 'Click a fixture\'s name to select it. With several selected, the one at the lowest address moves them all.';
  for (const [id, off, why] of [['btnSoPickAll', !shown.length || picked.length === shown.length, shown.length ? 'Every fixture shown is selected' : 'No fixtures to select'], ['btnSoPickNone', !picked.length, 'Nothing is selected']]) {
    $(id).disabled = off; $(id).title = off ? why : '';
  }
  const ev = soEvery(), evBtn = $('btnSoPickEvery');
  evBtn.disabled = !ev.ids.length;
  evBtn.title = ev.why || `Select ${ev.ids.length} of the ${shown.length} fixtures${soUni === 'all' ? '' : ' on universe ' + soUni}: starting from the ${soNth(ev.from)}, every ${soNth(ev.n)} one, in address order. This replaces the selection`;
  const rm = $('btnSoPickRemove');
  rm.disabled = !picked.length;
  rm.textContent = picked.length ? `Remove ${picked.length} selected` : 'Remove selected';
  rm.title = picked.length ? `Take the ${picked.length} selected fixture${picked.length === 1 ? '' : 's'} off the patch at once; their channels go to zero` : 'Select the fixtures to remove first (click their names, or Select all)';
  const sig = JSON.stringify([so.fixtures, [...soOpen], [...soPick], soUni]);
  if (sig === soTilesSig) return;
  soTilesSig = sig;
  if (!so.fixtures.length) {
    soEls.tiles.innerHTML = `<div class="empty-state small">No fixtures patched. Pick a profile, a universe and an address above, or use <strong>Patch</strong> on a fixture in the Fixtures view.</div>`;
    return;
  }
  if (!shown.length) {
    soEls.tiles.innerHTML = `<div class="empty-state small">Nothing is patched on universe ${soUni}. <strong>All</strong> shows every fixture.</div>`;
    return;
  }
  soEls.tiles.innerHTML = `<div class="so-tiles">` + shown.map(f => {
    const main = soMain(f), rest = soFaders(f).filter(i => !main.includes(i));
    const open = soOpen.has(f.id);
    const end = f.address + Math.max(1, f.channels.length) - 1;
    const sel = soPick.has(f.id), isMaster = master && master.id === f.id;
    return `<div class="so-fx${f.problem ? ' so-fx-bad' : ''}${sel ? ' so-picked' : ''}${isMaster ? ' so-master' : ''}" data-id="${f.id}">
      <div class="so-fx-head" data-act="pick" title="${sel ? 'Selected. Click to take it out of the selection' : 'Click to select'}"><span class="so-swatch"></span><b>${esc(f.name)}</b>
        ${isMaster ? '<span class="so-badge">MASTER</span>' : sel && master ? `<span class="so-badge so-follow">follows ${esc(master.name)}</span>` : ''}
        <span class="muted">U${f.universe} · ${f.address}${end > f.address ? '–' + end : ''} · ${esc(f.profile)}</span></div>
      ${f.problem ? `<div class="so-fx-why">${esc(f.problem)}</div>` : ''}
      <div class="so-faders">${main.map(i => soFader(f, i)).join('')}${open ? rest.map(i => soFader(f, i)).join('') : ''}</div>
      <div class="so-fx-foot">
        <button class="btn btn-small" data-act="off" ${f.channels.length ? '' : 'disabled title="No profile"'}>Off</button>
        <button class="btn btn-small" data-act="full" ${f.channels.length ? '' : 'disabled title="No profile"'}>Full</button>
        <button class="btn btn-small so-hl${f.highlight ? ' active' : ''}" data-act="highlight" ${f.canHighlight ? `title="${f.highlight ? 'Fade back to the levels it had before' : 'Fade to its highlight levels over half a second, to find it on the rig. Click again to put it back'}"` : 'disabled title="Its profile has no highlight levels: set them on Profiles"'}>Highlight</button>
        <span class="spacer"></span>
        <button class="btn btn-small" data-act="more" ${rest.length ? `title="${open ? 'Hide' : 'Show'} its other channels"` : 'disabled title="All its channels are shown"'}>${open ? 'Less ▴' : (rest.length ? `${rest.length} more ▾` : 'More ▾')}</button>
        <button class="btn btn-small btn-danger" data-act="remove" title="Take this fixture off the patch at once; its channels go to zero">Remove</button>
      </div></div>`;
  }).join('') + `</div>`;
}

function soSwatch(f) {
  let dim = 1, any = false, rgb = [0, 0, 0], hasDim = false;
  f.channels.forEach((c, i) => {
    if (c.fine) return;
    const v = soLevel(f.universe, f.address + i) / 255;
    if (c.type === 'dimmer' && !hasDim) { dim = v; hasDim = true; }
    const t = SO_TINT[c.type];
    if (t) { any = true; for (let k = 0; k < 3; k++) rgb[k] += t[k] * v; }
  });
  if (!any) rgb = [255, 235, 200];
  return `rgb(${rgb.map(x => Math.round(Math.min(255, x) * dim)).join(',')})`;
}

// Levels into whatever is on screen, without rebuilding it.
function soDrawLevels() {
  if (!so) return;
  if (soTab === 'fixtures') {
    for (const el of soEls.tiles.querySelectorAll('input[type=range]')) {
      const u = Number(el.dataset.u), a = Number(el.dataset.a), fine = !!el.dataset.fine;
      const v = fine ? soLevel(u, a) * 256 + soLevel(u, a + 1) : soLevel(u, a);
      // Only the fader under the finger is left alone, so the ones following a master move with it.
      if (Number(el.value) !== v && el !== soDragging) el.value = v;
      el.nextElementSibling.textContent = fine ? (Number(el.value) / 655.35).toFixed(1) + '%' : el.value;
    }
    for (const tile of soEls.tiles.querySelectorAll('.so-fx')) {
      const f = so.fixtures.find(x => x.id === Number(tile.dataset.id));
      if (f) tile.querySelector('.so-swatch').style.background = soSwatch(f);
    }
  } else if (soTab === 'channels') {
    const u = soRawU(), cells = soEls.grid.children;
    for (let i = 0; i < cells.length; i++) {
      const v = u ? soLevel(u, i + 1) : 0, c = cells[i];
      if (c._v !== v) { c._v = v; c.lastChild.textContent = v; c.style.setProperty('--l', (v / 2.55).toFixed(1) + '%'); c.classList.toggle('on', v > 0); }
      c.classList.toggle('sel', soSel.has(i + 1));
    }
  }
}

soEls.tiles.addEventListener('input', ev => {
  const el = ev.target;
  if (el.type !== 'range') return;
  soDragging = el;
  const f = so.fixtures.find(x => x.id === Number(el.closest('.so-fx').dataset.id));
  const i = Number(el.dataset.i), v = Number(el.value);
  if (f) soSetFixture(f, el.dataset.fine ? [[i, v >> 8], [i + 1, v & 255]] : [[i, v]]);
});
soEls.tiles.addEventListener('change', () => { soDragging = null; });
soEls.tiles.addEventListener('click', async ev => {
  const b = ev.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const id = Number(b.closest('.so-fx').dataset.id), f = so.fixtures.find(x => x.id === id);
  if (!f) return;
  const act = b.dataset.act;
  if (act === 'pick') { soPick.has(id) ? soPick.delete(id) : soPick.add(id); soRender(); return; }
  if (act === 'more') { soOpen.has(id) ? soOpen.delete(id) : soOpen.add(id); soRender(); return; }
  if (act === 'remove') {
    try { soOpen.delete(id); soApply(await soPost('fixtures/remove', { ids: [id] })); soEls.addNote.textContent = `› Removed ${f.name}.`; }
    catch (e) { soEls.addNote.textContent = '› ' + e.message; }
    return;
  }
  if (act === 'highlight') {
    // The server does the fade; look more often while it runs so the faders follow.
    try {
      const m = soMaster(), on = !f.highlight;
      for (const g of m && m.id === id ? soPicked() : [f]) if (g.canHighlight) soApply(await soPost('fixtures/highlight', { id: g.id, on }));
      for (const ms of [150, 300, 450, 650]) setTimeout(soPoll, ms);
    }
    catch (e) { soEls.addNote.textContent = '› ' + e.message; }
    return;
  }
  // Full and Off move the dimmer; a fixture without one moves its colours.
  // Each fixture by its own channels, so a master with a dimmer still turns off one without.
  const m = soMaster();
  for (const g of m && m.id === id ? soPicked() : [f]) {
    let idx = g.channels.map((c, i) => i).filter(i => g.channels[i].type === 'dimmer');
    if (!idx.length) idx = g.channels.map((c, i) => i).filter(i => SO_INTENSITY.includes(g.channels[i].type));
    if (!idx.length) idx = g.channels.map((c, i) => i);
    soSet(g.universe, idx.map(i => [g.address + i, act === 'full' ? 255 : 0]));
  }
});
$('btnSoPickAll').addEventListener('click', () => { for (const f of soShown()) soPick.add(f.id); soRender(); });
$('btnSoPickNone').addEventListener('click', () => { soPick.clear(); soRender(); });
$('btnSoPickEvery').addEventListener('click', () => { const ev = soEvery(); if (!ev.ids.length) return; soPick.clear(); for (const id of ev.ids) soPick.add(id); soRender(); });
for (const id of ['soEveryN', 'soEveryFrom']) $(id).addEventListener('input', () => soRender());
$('btnSoPickRemove').addEventListener('click', async () => {
  const picked = soPicked();
  if (!picked.length) return;
  try {
    for (const f of picked) soOpen.delete(f.id);
    soApply(await soPost('fixtures/remove', { ids: picked.map(f => f.id) }));
    soEls.addNote.textContent = `› Removed ${picked.length} fixture${picked.length === 1 ? '' : 's'}: ${picked.map(f => f.name).join(', ')}.`;
  } catch (e) { soEls.addNote.textContent = '› ' + e.message; }
});

function soNum(el) { const s = el.value.trim(); return /^\d+$/.test(s) ? Number(s) : NaN; }

async function soAdd() {
  const profile = soEls.addProfile.value, universe = soNum(soEls.addUniverse), address = soNum(soEls.addAddress), count = soNum(soEls.addCount);
  if ([universe, address, count].some(Number.isNaN)) { soEls.addNote.textContent = '› Universe, address and how many must be numbers.'; return; }
  try {
    soApply(await soPost('fixtures/add', { name: soEls.addName.value, profile, universe, address, count }));
    const p = so.profiles.find(x => x.name === profile), next = address + count * (p ? p.channels.length : 1);
    soEls.addNote.textContent = `› Added ${count} × ${profile} at universe ${universe}, address ${address}.` + (so.running ? ' It is being sent now.' : '');
    soEls.addAddress.value = next <= 512 ? next : address;
    const m = soEls.addName.value.trim().match(/^(.*?)(\d+)$/);
    if (m) soEls.addName.value = m[1] + (Number(m[2]) + count);
  } catch (e) { soEls.addNote.textContent = '› Not added: ' + e.message; }
}
soEls.add.addEventListener('click', soAdd);

// Called by the Fixtures view's Patch and Patch all buttons: patch a fixture that
// RDM has read, without making a second copy of anything.
//  - A fixture already in the patch at that universe and address is left alone.
//  - A profile imported from a GDTF file whose RDM details are this model and
//    personality is used.
//  - A profile saved for its model and personality is used again.
//  - Otherwise the fixture is asked what its channels are (slotsUrl, its /slots
//    address on its node), and a profile with those same channels is used if there
//    is one (a one-channel dimmer takes the built-in Dimmer).
//  - Only then is a profile made. Channels the fixture describes get their type's
//    usual highlight level from the server (dimmer 50%, red, green and blue full,
//    cyan, magenta and yellow zero).
// Answers { status: 'patched' | 'already', name, profile, made, text }.
function soSameChannels(a, b) {
  return a.length === b.length && a.every((c, i) => c.type !== 'other' && c.type === b[i].type && !!c.fine === !!b[i].fine && (c.default || 0) === (b[i].default || 0));
}

// Which imported profile a fixture read over RDM is, by the RDM details its GDTF
// file gave (maker ID, model ID and which personality is which mode). Answers null
// when no imported profile is for that model, else { profile, by } for a match
// ('personality', or 'channels' when the file names no personality for the mode and
// only one of its modes has that many channels), or { known, wrong } when the model
// is known but no mode fits: wrong is the mode the file gives for the personality,
// with another channel count than the fixture reports.
function sacnRdmProfile(f) {
  if (!so || !f || !f.manufacturerId) return null;
  const same = so.profiles.filter(p => p.rdm && p.rdm.manufacturerId === f.manufacturerId && p.rdm.modelId === f.modelId);
  if (!same.length) return null;
  const pers = same.filter(p => p.rdm.personalities.includes(f.personality));
  const fits = pers.filter(p => p.channels.length === f.footprint);
  if (fits.length === 1) return { profile: fits[0], by: 'personality' };
  const open = pers.length ? [] : same.filter(p => !p.rdm.personalities.length && p.channels.length === f.footprint);
  if (open.length === 1) return { profile: open[0], by: 'channels' };
  return { known: same.length, wrong: pers[0] || null };
}
// The GDTF file's name for a personality of that fixture's model, '' when not known.
function sacnRdmModeName(f, number) {
  if (!so || !f || !f.manufacturerId) return '';
  const p = so.profiles.find(x => x.rdm && x.rdm.manufacturerId === f.manufacturerId && x.rdm.modelId === f.modelId && x.rdm.personalities.includes(number));
  return p ? p.rdm.mode : '';
}
// The RDM pages ask for the profiles once, so they can name a match before sACN control is opened.
let soAsked = false;
function sacnProfilesWanted(then) {
  if (so || soAsked) return;
  soAsked = true;
  fxCall('/api/sacn/out').then(d => { if (!so) soApply(d); then(); }).catch(() => { soAsked = false; });
}

function fixtureIdentity(f) {
  return JSON.stringify([f.uid || '', f.manufacturerId || 0, f.modelId || f.model || '', f.personality || f.personalityName || '', f.footprint]);
}
// The "Send over other sources" tick counts only while Control is open, so a refusal met on
// another view says what to do there, after which Patch works from anywhere.
async function soPatchAdd(body) {
  try { return await soPost('fixtures/add', body); }
  catch (e) {
    if (soOn || !/Send over other sources/.test(e.message)) throw e;
    throw Error(e.message.replace(/ Tick "Send over other sources".*$/, '') + ` To patch it anyway, open Control, tick "Send over other sources" and add or tick universe ${body.universe} there, then press Patch again.`);
  }
}
async function sacnPatchOne(f, universe, slotsUrl) {
  const rdmKey = fixtureIdentity(f);
  if (!so || (!soOn && !fxPatching)) soApply(await fxCall('/api/sacn/out'));
  const name = (f.label || f.model || f.uid).slice(0, 60);
  const there = so.fixtures.find(x => x.universe === universe && x.address === f.start && x.channels.length === f.footprint);
  if (there && (!f.uid || there.rdmKey !== rdmKey)) throw Error('Address occupied by ' + there.name + ' (' + there.profile + '). Fixture identity or mode differs or is unverified. Review the patch.');
  if (there) return { status: 'already', name, profile: there.profile, made: false, text: `${name} is already in the patch at universe ${universe}, address ${f.start}${there.name === name ? '' : `, as ${there.name}`}.` };
  // What the server would refuse, said before a profile is made for a fixture that then cannot be patched.
  const end = f.start + f.footprint - 1;
  if (end > 512) throw new Error(`its ${f.footprint} channels from address ${f.start} would run to ${end}, past 512`);
  const clash = so.fixtures.find(x => x.universe === universe && f.start < x.address + Math.max(1, x.channels.length) && x.address <= end);
  if (clash) throw new Error(`universe ${universe}, channels ${f.start}-${end}: "${clash.name}" is already patched there`);
  // An imported GDTF profile that is this model and personality comes before anything made from what the fixture says.
  const g = sacnRdmProfile(f);
  if (g && g.profile) {
    soApply(await soPatchAdd({ name, profile: g.profile.name, universe, address: f.start, count: 1, rdmKey }));
    return { status: 'patched', name, profile: g.profile.name, made: false, text: `Patched ${name} at universe ${universe}, address ${f.start} with the profile "${g.profile.name}", matched from its GDTF file by RDM model and ${g.by === 'personality' ? 'personality' : 'channel count'}.` };
  }
  // Named after the model and the personality, by number when the fixture gives it no name, so two modes never share a profile.
  const mode = f.personalityName || (f.personality ? `mode ${f.personality}` : '');
  let profile = ([f.model, mode].filter(Boolean).join(' ') || `RDM fixture ${f.footprint} ch`).slice(0, 80);
  const saved = n => so.profiles.find(p => p.name.toLowerCase() === n.toLowerCase());
  // A profile of that name with another channel count is some other fixture's: leave it be.
  if (saved(profile) && saved(profile).channels.length !== f.footprint) profile = `${profile.slice(0, 70)} (${f.footprint} ch)`;
  let how = `the profile "${profile}", which was already saved`, made = false;
  if (!saved(profile) || saved(profile).channels.length !== f.footprint) {
    let channels = null;
    try {
      const d = slotsUrl ? await fxCall(slotsUrl) : null;
      if (d && d.slots && d.slots.length === f.footprint) channels = d.slots.map(s => ({ name: s.name, type: so.types.includes(s.type) ? s.type : 'other', default: s.default || 0, fine: !!s.fine }));
    } catch { /* the fixture does not describe its channels */ }
    const same = channels && so.profiles.find(p => soSameChannels(channels, p.channels));
    if (same) {
      profile = same.name;
      how = `the profile "${profile}", which has the same channels`;
    } else {
      how = channels ? `a new profile "${profile}", with its channels as the fixture describes them`
        : `a new profile "${profile}". The fixture does not say what its channels are, so they are numbered and Highlight is off until you set them on sACN control, Profiles`;
      channels = channels || Array.from({ length: f.footprint }, (x, i) => ({ name: `Ch ${i + 1}`, type: 'other', default: 0, highlight: -1 }));
      soApply(await soPost('profiles/save', { name: profile, channels }));
      made = true;
    }
  }
  soApply(await soPatchAdd({ name, profile, universe, address: f.start, count: 1, rdmKey }));
  return { status: 'patched', name, profile, made, text: `Patched ${name} at universe ${universe}, address ${f.start} with ${how}.` };
}

// ─── Channels ───────────────────────────────────────────────────────────────
function soRawU() { const u = soNum(soEls.rawUniverse); return u >= 1 && u <= 63999 ? u : 0; }

function soRenderGrid() {
  if (!soEls.grid.children.length) {
    let cells = '';
    for (let i = 1; i <= 512; i++) cells += `<div class="sacn-cell" data-a="${i}"><i>${i}</i><b>0</b></div>`;
    soEls.grid.innerHTML = cells;
  }
  const u = soRawU(), row = so.universes.find(x => x.universe === u);
  const here = so.fixtures.filter(f => f.universe === u);
  soEls.rawInfo.textContent = !u ? 'Universes run from 1 to 63999.' : !row ? 'Not in the output. Setting a level adds this universe, ticked to send.' :
    `${here.length} fixture${here.length === 1 ? '' : 's'} patched here.` + (!row.sending ? ' Not ticked, so not sent.' : so.running ? ' Being sent now.' : '');
  const why = !row ? 'This universe is not in the output' : here.length ? 'Fixtures are patched here: remove them first' : '';
  soEls.release.disabled = !!why;
  soEls.release.title = why || 'Take this universe out of the output (receivers are told it stopped)';
  const n = soSel.size, off = !u || !n;
  soEls.rawSel.textContent = n ? `${n} channel${n === 1 ? '' : 's'} selected.` : 'Click channels to select them (Shift-click for a range).';
  for (const el of [soEls.rawLevel, soEls.rawZero, soEls.rawHalf, soEls.rawFull, soEls.rawNone]) { el.disabled = off; el.title = off ? 'Select channels first' : ''; }
  if (n && document.activeElement !== soEls.rawLevel) soEls.rawLevel.value = soLevel(u, Math.min(...soSel));
  soEls.rawValue.textContent = soEls.rawLevel.value;

  const sig = JSON.stringify([u, here]);
  if (sig === soGridSig) return;
  soGridSig = sig;
  const owner = {};
  for (const f of here) f.channels.forEach((c, i) => { owner[f.address + i] = `${f.name}: ${c.name}`; });
  for (const c of soEls.grid.children) {
    const o = owner[c.dataset.a];
    c.classList.toggle('patched', !!o);
    c.title = o || '';
  }
}

function soRawSet(v) {
  const u = soRawU();
  if (!u || !soSel.size) return;
  soEls.rawLevel.value = v;
  soEls.rawValue.textContent = v;
  soSet(u, [...soSel].map(a => [a, v]));
}
soEls.grid.addEventListener('click', ev => {
  const c = ev.target.closest('.sacn-cell');
  if (!c) return;
  const a = Number(c.dataset.a);
  if (ev.shiftKey && soSelLast) for (let i = Math.min(a, soSelLast); i <= Math.max(a, soSelLast); i++) soSel.add(i);
  else soSel.has(a) ? soSel.delete(a) : soSel.add(a);
  soSelLast = a;
  soRender();
});
soEls.rawLevel.addEventListener('input', () => soRawSet(Number(soEls.rawLevel.value)));
soEls.rawZero.addEventListener('click', () => soRawSet(0));
soEls.rawHalf.addEventListener('click', () => soRawSet(128));
soEls.rawFull.addEventListener('click', () => soRawSet(255));
soEls.rawNone.addEventListener('click', () => { soSel.clear(); soSelLast = null; soRender(); });
soEls.rawUniverse.addEventListener('input', () => { soSel.clear(); soSelLast = null; soEls.rawNote.textContent = ''; soRender(); });
soEls.release.addEventListener('click', async () => {
  if (soEls.release.disabled) return;
  const universe = soRawU();
  try { soApply(await soPost('release', { universe })); soEls.rawNote.textContent = `› Universe ${universe} is out of the output.`; }
  catch (e) { soEls.rawNote.textContent = '› ' + e.message; }
});

// ─── Profiles ───────────────────────────────────────────────────────────────
function soRenderProfiles() {
  const sig = JSON.stringify([so.profiles, so.fixtures.map(f => f.profile), so.folder]);
  if (sig === soProfilesSig) return;
  soProfilesSig = sig;
  const used = new Set(so.fixtures.map(f => f.profile.toLowerCase()));
  soEls.profileList.innerHTML = `<table class="fx-table so-profiles"><thead><tr><th>Profile</th><th>Ch</th><th>Channels</th><th></th></tr></thead><tbody>` +
    so.profiles.map((p, i) => {
      const inUse = used.has(p.name.toLowerCase());
      const del = p.builtIn ? 'Built-in profiles cannot be deleted' : inUse ? 'Patched fixtures use it: remove them first' : '';
      const hex = n => n.toString(16).toUpperCase().padStart(4, '0');
      const rdm = p.rdm ? ` <span class="muted" title="From its GDTF file: a fixture read over RDM with this maker and model ID${p.rdm.personalities.length ? ' on this personality' : ' and this many channels'} is patched with this profile">RDM ${hex(p.rdm.manufacturerId)}:${hex(p.rdm.modelId)}${p.rdm.personalities.length ? ' · personality ' + p.rdm.personalities.join(', ') : ''}</span>` : '';
      return `<tr><td><b>${esc(p.name)}</b>${p.builtIn ? ' <span class="muted">built in</span>' : ''}${rdm}</td><td class="fx-num">${p.channels.length}</td>
        <td class="so-chlist">${p.channels.slice(0, 24).map(c => `<span class="so-chip so-t-${esc(c.type)}${c.fine ? ' so-chip-fine' : ''}"${c.fine ? ' title="Fine: the low half of a 16-bit pair with the channel before it"' : ''}>${esc(c.name)}</span>`).join('')}${p.channels.length > 24 ? ` <span class="muted">+${p.channels.length - 24}</span>` : ''}</td>
        <td class="so-actions">
          <button class="btn btn-small" data-p="${i}" data-act="${p.builtIn ? 'copy' : 'edit'}" title="${p.builtIn ? 'Start a new profile from this one' : 'Change this profile'}">${p.builtIn ? 'Copy' : 'Edit'}</button>
          <button class="btn btn-small" data-p="${i}" data-act="export" title="Save this profile as a file, to load on another computer">Export</button>
          <button class="btn btn-small btn-danger" data-p="${i}" data-act="delete" ${del ? `disabled title="${del}"` : 'title="Delete this profile at once"'}>Delete</button>
        </td></tr>`;
    }).join('') + `</tbody></table><div class="muted so-folder">Your own profiles and the patch are kept in ${esc(so.folder)}.</div>`;
}

function soDrawEditor() {
  const d = soDraft;
  if (!d) { soEls.editor.innerHTML = ''; return; }
  soEls.editor.innerHTML = `<div class="so-editor">
    <div class="so-form"><label>Profile name <input type="text" id="soDraftName" value="${esc(d.name)}" maxlength="80" autocomplete="off"></label>
      <span class="muted">${d.was ? `Editing “${esc(d.was)}”. A new name saves a copy.` : 'New profile.'} Channels are in DMX order.</span></div>
    <table class="fx-table so-edit-table"><thead><tr><th>#</th><th>Name</th><th title="Tick for the low half of a 16-bit pair: this channel and the one before it become one fader">Fine</th><th>Type</th><th>Default</th><th title="The level Highlight fades this channel to. Empty leaves the channel where it is.">Highlight</th><th></th></tr></thead><tbody>` +
    d.channels.map((c, i) => {
      const noFine = !i ? 'The first channel cannot be fine: a fine channel comes straight after its coarse one' : d.channels[i - 1].fine ? 'The channel before it is fine already' : d.channels[i + 1] && d.channels[i + 1].fine && !c.fine ? 'The next channel is this one\'s fine half' : '';
      return `<tr data-i="${i}"><td class="fx-num">${i + 1}</td>
      <td><input type="text" data-f="name" value="${esc(c.name)}" maxlength="40" autocomplete="off"></td>
      <td><input type="checkbox" data-f="fine" ${c.fine ? 'checked' : ''} ${noFine ? `disabled title="${noFine}"` : `title="The low half of a 16-bit pair with channel ${i}: the two are one fader"`}></td>
      <td><select data-f="type" ${c.fine ? 'disabled title="A fine channel has its coarse channel\'s type"' : ''}>${so.types.map(t => `<option${t === c.type ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></td>
      <td><input type="text" inputmode="numeric" data-f="default" value="${c.default}" class="so-num" autocomplete="off"></td>
      <td><input type="text" inputmode="numeric" data-f="highlight" value="${c.highlight >= 0 ? c.highlight : ''}" placeholder="—" class="so-num" autocomplete="off" ${c.fine ? 'disabled title="Follows its coarse channel: full with it, otherwise zero"' : 'title="0-255, or empty to leave this channel alone"'}></td>
      <td class="so-actions"><button class="btn btn-small" data-act="up" ${i ? '' : 'disabled title="Already first"'}>↑</button>
        <button class="btn btn-small" data-act="down" ${i < d.channels.length - 1 ? '' : 'disabled title="Already last"'}>↓</button>
        <button class="btn btn-small" data-act="drop" ${d.channels.length > 1 ? '' : 'disabled title="A profile needs a channel"'}>Remove</button></td></tr>`;
    }).join('') +
    `</tbody></table>
    <div class="btn-row"><button class="btn" data-act="addch">Add a channel</button><span class="spacer"></span>
      <button class="btn" data-act="cancel">Cancel</button><button class="btn btn-primary" data-act="save">Save profile</button></div></div>`;
}

function soTypeHighlight(t) { return t === 'dimmer' ? 128 : ['red', 'green', 'blue'].includes(t) ? 255 : -1; }
// Fine channels follow the channel before them, as the server will save them.
function soDraftFine() {
  soDraft.channels.forEach((c, i) => {
    if (!i || soDraft.channels[i - 1].fine) c.fine = false;
    if (!c.fine) return;
    const co = soDraft.channels[i - 1];
    c.type = co.type;
    c.highlight = co.highlight < 0 ? -1 : co.highlight === 255 ? 255 : 0;
  });
}

function soEdit(p, copy) {
  soDraft = p ? { was: copy ? '' : p.name, name: copy ? p.name + ' copy' : p.name, channels: p.channels.map(c => ({ ...c })) }
    : { was: '', name: '', channels: [{ name: 'Dimmer', type: 'dimmer', default: 0, highlight: 128 }] };
  soEls.profileNote.textContent = '';
  soDrawEditor();
}

soEls.editor.addEventListener('input', ev => {
  if (!soDraft) return;
  if (ev.target.id === 'soDraftName') { soDraft.name = ev.target.value; return; }
  const tr = ev.target.closest('tr[data-i]'), f = ev.target.dataset.f;
  if (!tr || !f) return;
  const c = soDraft.channels[Number(tr.dataset.i)];
  if (f === 'fine') {
    c.fine = ev.target.checked;
    const co = soDraft.channels[Number(tr.dataset.i) - 1];
    if (c.fine && co && (/^Ch \d+$/.test(c.name) || !c.name)) c.name = (co.name + ' fine').slice(0, 40);
    soDraftFine(); soDrawEditor();
    return;
  }
  if (f === 'default') c.default = /^\d+$/.test(ev.target.value.trim()) ? Number(ev.target.value) : -1;
  else if (f === 'highlight') { const v = ev.target.value.trim(); c.highlight = v === '' ? -1 : /^\d+$/.test(v) ? Number(v) : 999; }
  else {
    // Picking a type names a channel still called by its old type or its number.
    if (f === 'type' && (!c.name || /^Ch \d+$/.test(c.name) || c.name.toLowerCase() === c.type)) {
      c.name = ev.target.value[0].toUpperCase() + ev.target.value.slice(1);
      tr.querySelector('[data-f=name]').value = c.name;
    }
    if (f === 'type') {
      // The usual highlight level for the new type: dimmer at 50%, red, green and blue at full.
      c.highlight = soTypeHighlight(ev.target.value);
      tr.querySelector('[data-f=highlight]').value = c.highlight >= 0 ? c.highlight : '';
      // Pan and tilt sit at half, so a moving light starts centred; other types at zero.
      const centred = ['pan', 'tilt'].includes(ev.target.value), was = ['pan', 'tilt'].includes(c.type);
      if (centred && c.default === 0) c.default = 128; else if (!centred && was && c.default === 128) c.default = 0;
      tr.querySelector('[data-f=default]').value = c.default;
    }
    c[f] = ev.target.value;
    if (f === 'type' && soIs16(soDraft, Number(tr.dataset.i))) { soDraftFine(); soDrawEditor(); }
  }
});
soEls.editor.addEventListener('click', async ev => {
  const b = ev.target.closest('[data-act]');
  if (!b || b.disabled || !soDraft) return;
  const tr = b.closest('tr[data-i]'), i = tr ? Number(tr.dataset.i) : -1, ch = soDraft.channels, act = b.dataset.act;
  if (act === 'addch') ch.push({ name: `Ch ${ch.length + 1}`, type: 'other', default: 0, highlight: -1 });
  else if (act === 'drop') ch.splice(i, 1);
  else if (act === 'up') [ch[i - 1], ch[i]] = [ch[i], ch[i - 1]];
  else if (act === 'down') [ch[i + 1], ch[i]] = [ch[i], ch[i + 1]];
  else if (act === 'cancel') soDraft = null;
  if (soDraft && act !== 'save') soDraftFine();
  if (act === 'save') {
    try {
      const name = soDraft.name.trim();
      soApply(await soPost('profiles/save', { name, channels: ch }));
      soDraft = null;
      soEls.profileNote.textContent = `› Saved “${name}”.`;
    } catch (e) { soEls.profileNote.textContent = '› Not saved: ' + e.message; return; }
  }
  soDrawEditor();
});

soEls.profileList.addEventListener('click', async ev => {
  const b = ev.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const p = so.profiles[Number(b.dataset.p)];
  if (!p) return;
  if (b.dataset.act === 'edit') soEdit(p, false);
  else if (b.dataset.act === 'copy') soEdit(p, true);
  else if (b.dataset.act === 'export') {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ name: p.name, channels: p.channels }, null, 2) + '\n'], { type: 'application/json' }));
    a.download = p.name.replace(/[^\w .+-]+/g, '_') + '.sacn-profile.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } else if (b.dataset.act === 'delete') {
    try { soApply(await soPost('profiles/delete', { name: p.name })); soEls.profileNote.textContent = `› Deleted “${p.name}”.`; }
    catch (e) { soEls.profileNote.textContent = '› Not deleted: ' + e.message; }
  }
});
soEls.newProfile.addEventListener('click', () => soEdit(null));
soEls.importBtn.addEventListener('click', () => soEls.importFile.click());
soEls.importFile.addEventListener('change', async () => {
  const file = soEls.importFile.files[0];
  soEls.importFile.value = '';
  if (!file) return;
  try {
    const p = JSON.parse(await file.text());
    soApply(await soPost('profiles/save', { name: p.name, channels: p.channels }));
    soEls.profileNote.textContent = `› Imported “${String(p.name).trim()}” (${p.channels.length} channels).`;
  } catch (e) { soEls.profileNote.textContent = `› ${file.name} was not imported: ${e.message}`; }
});

// GDTF: the file goes to the server as it is, which makes a profile for each DMX mode.
// Its fixture, mode and channel names are text from the file: they go into textContent only.
$('btnSoGdtf').addEventListener('click', () => $('soGdtfFile').click());
$('soGdtfFile').addEventListener('change', async () => {
  const input = $('soGdtfFile'), files = [...input.files], lines = [];
  input.value = '';
  for (const file of files) {
    try {
      const r = await fetch('/api/sacn/out/profiles/gdtf', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      soApply(d.out);
      lines.push(`› ${d.fixture}: ${d.saved.length} profile(s) added` + (d.saved.length ? ` (${d.saved.map(n => n.slice(d.fixture.length).trim() || n).join(', ')})` : '') +
        (d.skipped.length ? `. Left out: ${d.skipped.join('; ')}` : '') + (d.rdm ? `. RDM ${d.rdm}` : '. The file has no RDM details, so fixtures are not matched to it') + '.');
    } catch (e) { lines.push(`› ${file.name} was not imported: ${e.message}`); }
  }
  soEls.profileNote.textContent = lines.join('\n');
});

// ─── Bar buttons and tabs ───────────────────────────────────────────────────
async function soCommand(path, body) {
  soError = '';
  try { soApply(await soPost(path, body)); } catch (e) { soError = e.message; soRender(); }
}
soEls.start.addEventListener('click', () => {
  if (soEls.start.disabled) return;
  const uni = soUnicast();
  soCommand('start', { sendTo: uni ? 'unicast' : 'multicast', destinations: uni ? soNodeIPs() : [], interface: uni ? '' : soEls.iface.value, priority: Number(soEls.priority.value), name: soEls.name.value });
});
soEls.stop.addEventListener('click', () => { if (!soEls.stop.disabled) soCommand('stop'); });
soEls.clear.addEventListener('click', () => { if (!soEls.clear.disabled) soClear(); });
soEls.priority.addEventListener('input', soRender);
soEls.over.addEventListener('change', soRender);
soEls.iface.addEventListener('change', soRender);
soEls.sendTo.addEventListener('change', soRender);
document.querySelector('.so-tabs').addEventListener('click', ev => {
  const t = ev.target.closest('.so-tab');
  if (!t) return;
  soTab = t.dataset.so;
  save('commission.soTab', soTab);
  soRender();
});
