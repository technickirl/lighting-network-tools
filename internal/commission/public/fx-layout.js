'use strict';
// Fixtures › Layout: address a rig from a drawing of it.
//
// A layout is a grid of squares made before the fixtures are addressed: each
// square is a place a fixture hangs, and carries the universe and DMX address the
// fixture there is to have. The fixtures found over RDM (the same read as
// Fixtures › All nodes) show as cards beside it. Tap a card (the fixture
// identifies, so you can see which light it is), then tap the square where that
// light hangs; or drag the card onto it. The drop sends the square's address to
// the fixture over RDM, and its mode too when one is chosen for its type under
// Mode on drop, reads it back, and colours the square: green when the fixture is
// on the square's address, orange when something does not match (the fixture is
// on another universe, another address, another footprint, or shares channels),
// red when the send failed.
//
// Layouts are made here: ＋ NEW, then EDIT LAYOUT for the grid wizard (rows ×
// columns, numbered across, down or snaking from any corner), single squares,
// moving, renumbering and deleting. Or imported from a grandMA2 "Export Layout"
// XML, where a fixture number is universe × 1000 + address.
//
// The tool keeps the layouts and which fixture is on which square
// (/api/fixture-layouts). A placement is by universe and address, so a fixture
// placed on one layout shows as placed on every layout with that square. The only
// thing sent to a fixture is the address and mode on a drop, SEND AGAIN, and
// identify: the Configure page's own per-fixture write, with its guards and
// DRY_RUN.

const flEls = { view: $('fxLayoutView'), status: $('fxLayoutStatus'), body: $('fxLayoutBody'), note: $('fxLayoutNote'), file: $('fxLayoutFile') };
const FL_CELL = 68;
const FL_COLOURS = ['#22c55e', '#60a5fa', '#f59e0b', '#e879f9', '#2dd4bf', '#f87171', '#a3e635', '#c4b5fd'];
const FL_ORDERS = [['snake-rows', 'Snake along the rows'], ['rows', 'Across the rows'], ['snake-cols', 'Snake along the columns'], ['cols', 'Down the columns']];
const FL_CORNERS = [['tl', 'from top left'], ['tr', 'from top right'], ['bl', 'from bottom left'], ['br', 'from bottom right']];

let flLayouts = [], flPlaced = {}, flCols = 200, flRows = 200;
let flLoaded = false, flLoading = false;
let flId = load('fxLayout.id', '');
let flEdit = false;
let flPick = '';             // the fixture card picked for placing (fixture key)
let flSqPick = '';           // the placed square tapped: 'universe.address'
let flSel = [];              // edit mode: the squares selected, as 'x,y', in the order selected
let flForm = null;           // the open form: { kind: 'new' | 'rename' | 'delete' | 'grid' | 'renumber' | 'import', ...its fields }
let flNext = load('fxLayout.next', { universe: 1, address: 1, footprint: 1 });
const flStatus = {};         // 'universe.address' → { state: 'busy' | 'ok' | 'warn' | 'err', text }
const flModes = {};          // model key → { options, error, loading }
let flWant = load('fxLayout.modes', {});   // model key → the personality to set on a drop (0: don't change)
let flFilter = 0;            // cards: only this universe (0: all)
let flHidePlaced = load('fxLayout.hideMatched', true) !== false;   // cards: leave out fixtures that are placed and on their square's address
let flIdentify = load('fxLayout.identify', true) !== false;
let flRoute = load('fxLayout.route', false) === true;
let flBusy = '';             // what is being saved or sent, '' when nothing
let flIdentOn = null;        // the fixture this page has identifying: { key, url }
let flDrag = null, flBox = null, flHtml = null;
let flU = FL_CELL;           // the size of one grid cell on screen: smaller on a layout that has fixtures with cells
let flZoom = Math.min(2, Math.max(0.05, Number(load('fxLayout.zoom', 1)) || 1));   // the grid's zoom: − / + / FIT, a pinch, or ctrl and the wheel
let flCtlGroup = load('fxLayout.ctlGroup', false) === true;   // control cells: gathered in one strip, not drawn at each fixture
let flCellView = load('fxLayout.cells', true) !== false;   // draw a fixture with cells as its cells, not as one block

// A square is one grid cell, or for a fixture with cells (a panel's zones, a batten's
// pixels) a block w cells wide and h high holding them.
const flW = s => s.w || 1, flH = s => s.h || 1;
const flHasCells = l => !!l && l.squares.some(s => flW(s) * flH(s) > 1);
// A fixture's cells that have a place in its block, and its control cells (the console's cell for the whole fixture), which do not.
const flPix = s => (s.cells || []).filter(c => !c.control), flCtl = s => (s.cells || []).filter(c => c.control);
const flHasCtl = l => !!l && l.squares.some(s => flCtl(s).length);
const flCovers = (s, x, y) => x >= s.x && y >= s.y && x < s.x + flW(s) && y < s.y + flH(s);
function flTaken(squares) {
  const t = new Set();
  for (const s of squares) for (let y = 0; y < flH(s); y++) for (let x = 0; x < flW(s); x++) t.add(`${s.x + x},${s.y + y}`);
  return t;
}
// Profiles imported from GDTF files that say how the fixture's cells are laid out (sACN control keeps them).
// The fixture profiles sACN › Control keeps. That tab loads them when it is opened; until then the Layout tab
// reads them itself (a GET, which starts nothing).
let flProfs = null, flProfsAsked = false;
function flProfiles() {
  if (typeof so !== 'undefined' && so && so.profiles) return so.profiles;
  if (!flProfsAsked) { flProfsAsked = true; flCall('/api/sacn/out').then(d => { flProfs = d.profiles || []; flHtml = null; renderFxLayout(true); }).catch(() => { flProfsAsked = false; }); }
  return flProfs || [];
}
const flProfile = name => name ? flProfiles().find(p => p.name === name) : null;
// A square made the fixture type a profile describes: its name and channel count, and each cell's first
// channel. A square whose cells are already that type's (the same cell numbers) keeps where they are, since a
// console's layout knows how each fixture hangs (turned, flipped) and the profile does not. Otherwise the
// cells become the profile's own arrangement, unless keepOnly (an import never resizes a fixture).
function flApplyProfile(s, prof, keepOnly) {
  const pc = prof.cells && prof.cells.length > 1 ? prof.cells : [], pix = flPix(s), out = { ...s, profile: prof.name, footprint: prof.channels.length };
  const same = pc.length && pix.length === pc.length && pix.every(c => pc.some(q => q.n === c.n));
  if (same) out.cells = [...pix.map(c => ({ ...c, channel: pc.find(q => q.n === c.n).channel || 0 })), ...flCtl(s)];
  else if (pc.length && !keepOnly) { out.w = Math.max(...pc.map(c => c.x)) + 1; out.h = Math.max(...pc.map(c => c.y)) + 1; out.cells = [...pc.map(c => ({ x: c.x, y: c.y, n: c.n, channel: c.channel || 0 })), ...flCtl(s)]; }
  out.kept = !!same; out.fits = !!same || !pix.length === !pc.length && (!pc.length || !keepOnly);
  return out;
}
const flClean = s => { const { kept, fits, ...o } = s; return o; };

function flNote(t) { flEls.note.textContent = '› ' + t; }
function flCall(url, method = 'GET', body) {
  return operatorRequest(url, method === 'GET' ? undefined : body || {});
}
// A form always belongs to the drawing it was opened on. Never carry it
// across a conflict reload or an automatic switch to another drawing.
function flResetEdit() {
  flForm = null;
  flSel = [];
  flSqPick = '';
  flPick = '';
}
function flTake(d) {
  flLayouts = d.layouts || []; flPlaced = d.placed || {}; flCols = d.cols || 200; flRows = d.rows || 200;
  if (!flLayouts.some(l => l.id === flId)) { flResetEdit(); flId = flLayouts.length ? flLayouts[0].id : ''; save('fxLayout.id', flId); }
}
async function flFetch() {
  if (flLoading) return;
  flLoading = true;
  try { flTake(await flCall('/api/fixture-layouts')); flLoaded = true; }
  catch (e) { flNote('The layouts could not be read: ' + e.message); }
  flLoading = false;
  renderFxLayout(true);
}
function flLayout() { return flLayouts.find(l => l.id === flId) || null; }
// flSave replaces a layout on the server; on a refusal nothing changes here and the note says why.
async function flSave(layout, done) {
  flBusy = 'Saving…';
  try {
    const d = await flCall('/api/fixture-layouts/save', 'POST', layout);
    flTake(d);
    if (d.id) { flId = d.id; save('fxLayout.id', flId); }
    if (done) flNote(done);
    flBusy = '';
    return true;
  } catch (e) {
    flBusy = '';
    if (/another screen/.test(e.message)) return await flConflict(layout, e.message);
    flNote('Not saved: ' + e.message);
    return false;
  }
  finally { renderFxLayout(true); }
}

// The layout changed on another screen: takes the layouts as they are now, so the next edit starts
// from them, and offers to keep this edit as a layout of its own.
async function flConflict(layout, why) {
  flResetEdit();
  try { flTake(await flCall('/api/fixture-layouts')); } catch { /* the next edit is refused again, and reads them again */ }
  renderFxLayout(true);
  let name = (layout.name + ' copy').slice(0, 60);
  for (;;) {
    name = await operatorDialog(why + '. Enter a name to save your version as a separate layout, or Cancel to drop this change and use the layout from the other screen.', name);
    if (!name || !name.trim()) { flNote('Your change was dropped. This is the layout from the other screen.'); return false; }
    flBusy = 'Saving…';
    try {
      const d = await flCall('/api/fixture-layouts/save', 'POST', { name: name.trim(), squares: layout.squares });
      flTake(d);
      if (d.id) { flId = d.id; save('fxLayout.id', flId); }
      flNote('Saved a separate copy.');
      return true;
    } catch (e) { why = 'Not saved: ' + e.message; }
    finally { flBusy = ''; }
  }
}

// ── The fixtures read (Fixtures › All nodes' own data) ──────────────────────
// The universe a port's fixtures are on: what feeds the port, sACN or Art-Net (the
// same number on a LumiNode), else the port's own Art-Net number.
function flUniverse(p) {
  const m = /(?:sACN U|Art-Net U?)(\d+)/.exec(p.source || '');
  return m ? Number(m[1]) : p.universe >= 1 ? p.universe : 0;
}
function flFixtures() {
  const out = [], seen = new Set();
  for (const n of fixtureNodes) for (const p of n.ports.filter(p => p.rdm)) {
    const res = n.read[p.port];
    if (!res || res.error) continue;
    for (const f of res.fixtures) {
      if (f.error || seen.has(f.uid)) continue;
      seen.add(f.uid);
      out.push({ f, n, p, universe: flUniverse(p), key: `${n.id}|${p.port}|${f.uid}`, url: `${fxBase(n)}/rdm/${p.port}/fixture/${encodeURIComponent(f.uid)}` });
    }
  }
  return out.sort((a, b) => a.universe - b.universe || (a.f.start ?? 999) - (b.f.start ?? 999) || a.f.uid.localeCompare(b.f.uid));
}
function flModelKey(f) { return `${f.manufacturerId}:${f.modelId}`; }
function flName(x) { return x.f.label || x.f.model || x.f.uid; }
function flSqKey(s) { return `${s.universe}.${s.address}`; }
function flColour(u, all) { const i = all.indexOf(u); return FL_COLOURS[(i < 0 ? 0 : i) % FL_COLOURS.length]; }
// A fixture as just written or read back goes into the list it was read into.
function flReplace(x, fixture) {
  const r = x.n.read[x.p.port];
  if (!r || !fixture) return;
  const i = r.fixtures.findIndex(f => f.uid === fixture.uid);
  if (i >= 0) r.fixtures[i] = fixture.partial ? { ...r.fixtures[i], identify: fixture.identify } : fixture;
}

// What a square shows: { state, text, x } where x is the fixture placed on it, when it was read.
function flSquareState(s, byUid) {
  const k = flSqKey(s), uid = flPlaced[k], st = flStatus[k];
  if (!uid) return { state: 'empty', text: 'No fixture placed here yet' };
  const x = byUid.get(uid);
  if (st && (st.state === 'busy' || st.state === 'err')) return { state: st.state, text: st.text, x };
  if (!x) return { state: 'away', text: `Placed: ${uid}, which this read did not find` };
  const why = [];
  if (x.universe !== s.universe) why.push(`it is plugged into universe ${x.universe || '?'}`);
  if (x.f.start !== s.address) why.push(`it is on address ${x.f.start ?? '—'}`);
  if (s.footprint && x.f.footprint && x.f.footprint !== s.footprint) why.push(`it takes ${x.f.footprint} channels, the square ${s.footprint}`);
  const rdm = (flProfile(s.profile) || {}).rdm;
  if (rdm && x.f.manufacturerId && (x.f.manufacturerId !== rdm.manufacturerId || x.f.modelId !== rdm.modelId)) why.push(`it is a ${x.f.model || 'different model'}, the square is for ${s.profile}`);
  else if (rdm && rdm.personalities && rdm.personalities.length && x.f.personality && !rdm.personalities.includes(x.f.personality)) why.push(`it is in mode ${x.f.personality}${x.f.personalityName ? ' (' + x.f.personalityName + ')' : ''}, the square is for ${s.profile}`);
  if (x.f.overlaps && x.f.overlaps.length) why.push('it shares channels with another fixture');
  if (x.f.pastEnd) why.push('it runs past channel 512');
  if (st && st.state === 'warn') why.push(st.text);
  return why.length ? { state: 'warn', text: `${flName(x)}: ${why.join(', ')}`, x } : { state: 'ok', text: `${flName(x)} is on this address`, x };
}

// ── Identify: one fixture at a time, sent one after another ─────────────────
let flIdentQueue = Promise.resolve();
let flUnconfirmed = false;
let flIntent = 0;
const flLost = new Map();    // key → a fixture whose Identify off was never confirmed; the header offers to retry
// Asks for off, twice if need be. A fixture that does not confirm goes on the lost list, so that
// one that has dropped off the line does not hold up Identify on the rest.
async function flIdentOff(was) {
  let failure;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const d = await flCall(was.url, 'POST', {identify:false});
      if (d.dryRun || !d.fixture || d.fixture.identify) throw Error('Off was not confirmed');
      flReplace(was.x, d.fixture);
      flLost.delete(was.key);
      return;
    } catch (e) { failure = e; }
  }
  flLost.set(was.key, was);
  flNote('Identify off unconfirmed for ' + flName(was.x) + ': ' + failure.message);
}
// After a read: a fixture that now says it is not identifying needs no retry.
function flLostRead() {
  for (const x of flFixtures()) if (flLost.has(x.key) && x.f.identify === false) flLost.delete(x.key);
  refreshIdentify();
}
function flIdent(x, retry) {
  const intent = ++flIntent;
  const want = x ? {key:x.key, url:x.url, x} : null;
  flIdentQueue = flIdentQueue.catch(reportPageError).then(async () => {
    if (intent !== flIntent) return;
    const was = flIdentOn;
    if (was && (!want || was.key !== want.key || flUnconfirmed)) {
      await flIdentOff(was);
      flIdentOn = null;
      flUnconfirmed = false;
    }
    if (retry) for (const w of [...flLost.values()]) if (w !== was) await flIdentOff(w);
    if (want && !flIdentOn && intent === flIntent) {
      flIdentOn = want;
      flUnconfirmed = true;
      try {
        const d = await flCall(want.url, 'POST', {identify:true});
        if (d.dryRun) flIdentOn = null;
        else { flReplace(want.x, d.fixture); flLost.delete(want.key); }
        flUnconfirmed = false;
      } catch (e) { flNote('Identify unconfirmed for ' + flName(want.x) + ': ' + e.message); }
    }
  }).finally(() => { renderFxLayout(); refreshIdentify(); });
  return flIdentQueue;
}

// ── Placing ─────────────────────────────────────────────────────────────────
async function flPlace(x, s) {
  const k = flSqKey(s);
  if (flBusy || (flStatus[k] && flStatus[k].state === 'busy')) return;
  const body = {}, want = flWant[flModelKey(x.f)] || 0;
  if (want && want !== x.f.personality) body.personality = want;
  if (x.f.start !== s.address) body.start = s.address;
  flStatus[k] = { state: 'busy', text: 'Sending…' };
  flPick = ''; flSqPick = '';
  // The square takes the fixture first, so the grid shows where it is going while it is sent.
  const had = flPlaced[k];
  for (const o of Object.keys(flPlaced)) if (flPlaced[o] === x.f.uid) delete flPlaced[o];
  flPlaced[k] = x.f.uid;
  renderFxLayout(true);
  let note = '';
  try {
    if (Object.keys(body).length) {
      const d = await flCall(x.url, 'POST', body);
      if (d.dryRun) { flStatus[k] = { state: 'warn', text: 'DRY RUN: the address was not sent' }; note = `DRY RUN: ${flName(x)} was not sent address ${s.address}. It is marked as placed.`; }
      else { flReplace(x, d.fixture); delete flStatus[k]; note = `${flName(x)} is on address ${s.address}${body.personality ? `, mode ${body.personality}` : ''}, read back.`; }
    } else { delete flStatus[k]; note = `${flName(x)} was already on address ${s.address}: placed, nothing sent.`; }
    flTake(await flCall('/api/fixture-layouts/place', 'POST', { universe: s.universe, address: s.address, uid: x.f.uid }));
    if (x.universe !== s.universe) note += ` It is plugged into universe ${x.universe || '?'}, not ${s.universe}.`;
    flNote(note);
  } catch (e) {
    flStatus[k] = { state: 'err', text: `Not sent: ${e.message}` };
    if (had) flPlaced[k] = had; else delete flPlaced[k];
    flNote(`${flName(x)} was not placed: ${e.message}`);
    try { flTake(await flCall('/api/fixture-layouts')); } catch { /* the next change reads it again */ }
  }
  if (flIdentOn && flIdentOn.key === x.key) flIdent(null);
  renderFxLayout(true);
}
async function flUnlink(s) {
  delete flStatus[flSqKey(s)];
  if (flPlaced[flSqKey(s)]) flNoAuto.add(`${flSqKey(s)}|${flPlaced[flSqKey(s)]}`);
  try { flTake(await flCall('/api/fixture-layouts/place', 'POST', { universe: s.universe, address: s.address, uid: '' })); flNote(`Universe ${s.universe}, address ${s.address} is empty again. Nothing was sent to the fixture.`); }
  catch (e) { flNote('Not unlinked: ' + e.message); }
  flSqPick = '';
  renderFxLayout(true);
}
// Matching: a fixture that RDM already shows on a square's universe and address is that
// square's fixture. An empty square takes it when exactly one unplaced fixture is there,
// on any layout. AUTO MATCH does this by itself after each read and each change to a
// layout, so only the fixtures that are not yet on a planned address are left to place;
// LINK MATCHING does it once. Nothing is sent to any fixture. A square the operator
// unlinked is left alone by AUTO MATCH until the page is reloaded.
const flNoAuto = new Set();        // 'universe.address|UID' pairs unlinked by hand
function flMatches(auto) {
  const all = flFixtures(), placed = new Set(Object.values(flPlaced)), at = new Map();
  for (const x of all) {
    if (placed.has(x.f.uid) || !x.universe || x.f.start == null) continue;
    const k = `${x.universe}.${x.f.start}`;
    at.set(k, at.has(k) ? null : x);          // two fixtures on one address: neither is matched
  }
  const out = [], seen = new Set();
  for (const l of flLayouts) for (const s of l.squares) {
    const k = flSqKey(s), x = at.get(k);
    if (!x || seen.has(k) || flPlaced[k] || (auto && flNoAuto.has(`${k}|${x.f.uid}`))) continue;
    seen.add(k);
    out.push({ universe: s.universe, address: s.address, uid: x.f.uid });
  }
  return out;
}
async function flLinkMatching(auto) {
  const places = flMatches(auto);
  if (flBusy || !places.length) return;
  flBusy = 'Matching…'; renderFxLayout(true);
  try {
    flTake(await flCall('/api/fixture-layouts/place', 'POST', { places }));
    flNote(`${auto ? 'Auto match: ' : ''}${places.length} fixture${places.length === 1 ? ' is' : 's are'} already on a square's universe and address, and now placed there. Nothing was sent.`);
  } catch (e) { flNote(`Not matched: ${e.message}`); }
  flBusy = ''; renderFxLayout(true);
}
let flAutoMatch = load('fxLayout.auto', true) !== false, flAutoSeen = '';
// Runs AUTO MATCH when the fixtures read or the layouts have changed since it last looked.
function flAutoCheck(all) {
  if (!flAutoMatch || flBusy || (typeof fixturesReading !== 'undefined' && fixturesReading)) return;
  const sig = all.map(x => `${x.f.uid}@${x.universe}.${x.f.start}`).join(' ') + '|' + flLayouts.map(l => l.squares.length + ':' + l.squares.map(flSqKey).join(',')).join(';') + '|' + Object.keys(flPlaced).length;
  if (sig === flAutoSeen) return;
  flAutoSeen = sig;
  if (flMatches(true).length) flLinkMatching(true);
}

// ── Mode on drop ────────────────────────────────────────────────────────────
function flLoadModes(all) {
  for (const x of all) {
    const k = flModelKey(x.f);
    if (flModes[k]) continue;
    const m = flModes[k] = { loading: true, options: null, error: '' };
    flCall(x.url + '/personalities').then(d => { m.options = d.personalities || []; }, e => { m.error = e.message; }).then(() => { m.loading = false; renderFxLayout(); });
  }
}
function flModeBar(all) {
  const types = new Map();
  for (const x of all) { const k = flModelKey(x.f); if (!types.has(k)) types.set(k, []); types.get(k).push(x); }
  if (!types.size) return '';
  return `<div class="fl-modes"><span class="muted" title="The mode (personality) each type of fixture is put into when it is dropped on a square">Mode on drop</span>${[...types].map(([k, items]) => {
    const m = flModes[k] || {}, want = flWant[k] || 0, wrong = want ? items.filter(x => x.f.personality !== want).length : 0;
    const opts = (m.options || []).map(o => `<option value="${o.number}" ${o.number === want ? 'selected' : ''}>${o.number}: ${esc(o.name || 'mode ' + o.number)} (${o.footprint} ch)</option>`).join('');
    return `<label>${esc(items[0].f.model || k)} <select data-fl-mode="${esc(k)}" ${m.options ? '' : `disabled title="${esc(m.error || 'Reading its modes…')}"`}><option value="0">Don't change</option>${opts}</select>${wrong ? `<span class="fl-dot" title="${wrong} of ${items.length} are not in this mode"></span>` : ''}</label>`;
  }).join('')}</div>`;
}

// ── Drawing ─────────────────────────────────────────────────────────────────
function flCards(all, byUid, l) {
  const where = new Map(Object.entries(flPlaced).map(([k, uid]) => [uid, k]));
  const unis = [...new Set(all.map(x => x.universe))].sort((a, b) => a - b);
  const done = x => where.get(x.f.uid) === `${x.universe}.${x.f.start}`;       // placed, and on that square's universe and address
  const shown = all.filter(x => (!flFilter || x.universe === flFilter) && !(flHidePlaced && done(x)));
  const chip = (u, label) => `<button type="button" class="sel-chip${flFilter === u ? ' on' : ''}" data-fl-act="filter" data-u="${u}">${label}</button>`;
  const cards = shown.map(x => {
    const at = where.get(x.f.uid), want = flWant[flModelKey(x.f)] || 0, wrong = want && x.f.personality !== want;
    const cls = ['fl-card', at ? (done(x) ? 'placed' : 'off') : '', wrong ? 'wrong' : '', flPick === x.key ? 'picked' : '', x.f.identify ? 'ident' : ''].filter(Boolean).join(' ');
    return `<div class="${cls}" data-fl-card="${esc(x.key)}" title="${esc(`${x.f.manufacturer || ''} ${x.f.model || ''} · UID ${x.f.uid} · ${x.n.name} port ${x.p.port}${at ? ` · placed on universe ${at.replace('.', ', address ')}` : ''}${wrong ? ` · not in the Mode on drop mode` : ''} · tap, then tap its square; or drag it there`)}">
      <b>${x.universe || '?'} · ${x.f.start ?? '—'}</b><span>${esc(flName(x))}</span>
      <small>${esc(x.f.model || '')}${x.f.personalityName ? ' · ' + esc(x.f.personalityName) : x.f.personality ? ` · mode ${x.f.personality}` : ''}</small>
      <small class="fl-card-at">${at ? (done(x) ? '✓ ' : '≠ placed on ') + esc(at) : 'not placed'}</small></div>`;
  }).join('');
  return `<div class="fl-side"><div class="fl-side-head">${all.length} fixture${all.length === 1 ? '' : 's'} read · ${all.filter(done).length} matched · ${all.filter(x => !done(x)).length} to do</div>
    <div class="fl-filter">${chip(0, 'All')}${unis.map(u => chip(u, 'U' + (u || '?'))).join('')}
      <button type="button" class="sel-chip${flHidePlaced ? ' on' : ''}" data-fl-act="hide-placed" title="Leave out the fixtures that are placed and on their square's address, so the list is what is still to do">${flHidePlaced ? '☑' : '☐'} Hide matched</button></div>
    <div class="fl-cards">${cards || `<div class="fx-note">${all.length ? 'None to show: every fixture here is on its square\'s address, or on another universe.' : 'No fixtures read yet. Press Read fixtures; a port needs RDM on (Fixtures › By universe, or the node\'s RDM tab).'}</div>`}</div></div>`;
}

function flGrid(l, byUid) {
  const unis = [...new Set(l.squares.map(s => s.universe))].sort((a, b) => a - b);
  const U = flU = flHasCells(l) ? 36 : FL_CELL, pad = flEdit ? 4 : 2, cellView = flCellView && U !== FL_CELL;
  const cols = Math.min(flCols, Math.max(Math.ceil(816 / U), ...l.squares.map(s => s.x + flW(s) + pad))), rows = Math.min(flRows, Math.max(Math.ceil(408 / U), ...l.squares.map(s => s.y + flH(s) + pad)));
  const picked = flPick && flFixtures().find(x => x.key === flPick);
  const sq = l.squares.map(s => {
    const k = flSqKey(s), st = flEdit ? { state: 'plan', text: '' } : flSquareState(s, byUid), sel = flEdit && flSel.indexOf(`${s.x},${s.y}`) + 1;
    const w = flW(s), h = flH(s), pix = flPix(s), ctl = flCtl(s), asCells = cellView && pix.length, c = flColour(s.universe, unis);
    const cls = ['fl-sq', st.state, sel ? 'sel' : '', flSqPick === k ? 'picked' : '', st.x && st.x.f.identify ? 'ident' : '', !flEdit && picked && !flPlaced[k] ? 'target' : '', asCells ? 'cells' : '', U < FL_CELL && w * h === 1 ? 'tiny' : ''].filter(Boolean).join(' ');
    const sub = st.x ? flName(st.x) : s.label || (flPlaced[k] && !flEdit ? flPlaced[k] : s.footprint ? s.footprint + ' ch' : '');
    const title = `Universe ${s.universe}, address ${s.address}${s.footprint ? `, ${s.footprint} channels` : ''}${pix.length ? `, ${pix.length} cells` : ''}${ctl.length ? ' and a control cell' : ''}${s.profile ? ' · ' + s.profile + (flProfile(s.profile) ? '' : ' (no such profile now)') : ''}${s.label ? ' · ' + s.label : ''}${st.text ? ' · ' + st.text : ''}${flEdit ? ' · tap to select, drag to move' : picked ? ` · tap to put ${flName(picked)} here` : flPlaced[k] ? ' · tap to identify its fixture' : ' · tap a fixture card, then here'}`;
    const inner = asCells
      ? `<span class="fl-badge" style="color:${c}">U${s.universe}·${s.address}${sel ? ` <em>${sel}</em>` : ''}</span>${pix.map(p => `<i class="fl-px${p.n === 1 ? ' first' : ''}" style="left:${p.x * U + 2}px;top:${p.y * U + 2}px;width:${U - 12}px;height:${U - 12}px">${p.n}</i>`).join('')}${flCtlGroup ? '' : ctl.map((p, i) => `<i class="fl-px ctl" style="left:${Math.max(1, Math.floor(w / 2)) * U - 12 + i * 20}px;top:${h > 1 ? Math.floor(h / 2) * U - 12 : h * U - 18}px" title="Control cell ${p.n}: the whole fixture">${p.n}</i>`).join('')}`
      : `<span class="fl-u" style="color:${c}">U${s.universe}</span>${sel ? `<span class="fl-n">${sel}</span>` : ''}<b>${s.address}</b><span class="fl-sub">${esc(sub)}</span>`;
    return `<div class="${cls}" data-fl-sq="${esc(k)}" data-x="${s.x}" data-y="${s.y}" style="left:${s.x * U}px;top:${s.y * U}px;width:${w * U - 6}px;height:${h * U - 6}px" title="${esc(title)}">${inner}${st.state === 'busy' ? '<i class="spin">…</i>' : ''}</div>`;
  }).join('');
  let route = '';
  if (flRoute) {
    const lines = unis.map(u => {
      const seq = l.squares.filter(s => s.universe === u).sort((a, b) => a.address - b.address);
      if (seq.length < 2) return '';
      const pt = s => [(s.x + flW(s) / 2) * U, (s.y + flH(s) / 2) * U], [sx, sy] = pt(seq[0]), [ex, ey] = pt(seq[seq.length - 1]), c = flColour(u, unis);
      return `<g stroke="${c}" fill="${c}"><polyline points="${seq.map(s => pt(s).join(',')).join(' ')}"/><circle cx="${sx}" cy="${sy}" r="6"/><rect x="${ex - 5}" y="${ey - 5}" width="10" height="10"/></g>`;
    }).join('');
    route = `<svg class="fl-route" width="${cols * U}" height="${rows * U}">${lines}</svg>`;
  }
  return `<div class="fl-scroll"><div class="fl-grid${flEdit ? ' editing' : ''}" style="width:${cols * U}px;height:${rows * U}px;background-size:${U}px ${U}px;zoom:${flZoom}">${route}${sq}</div></div>`;
}
// Zoom: the grid is drawn at flZoom times its size. FIT shows every square at once.
function flZoomChips() {
  return `<span class="fl-zoom"><button type="button" class="sel-chip" data-fl-act="zoom-out" ${flZoom <= 0.05 ? 'disabled' : ''} title="Zoom out (or pinch, or ctrl and the wheel)">−</button><button type="button" class="sel-chip" data-fl-act="zoom-1" title="Back to full size">${Math.round(flZoom * 100)}%</button><button type="button" class="sel-chip" data-fl-act="zoom-in" ${flZoom >= 2 ? 'disabled' : ''} title="Zoom in">＋</button><button type="button" class="sel-chip" data-fl-act="zoom-fit" title="Show the whole layout">FIT</button></span>`;
}
function flSetZoom(z, at) {
  z = Math.min(2, Math.max(0.05, Math.round(z * 100) / 100));
  if (z === flZoom) return;
  const sc = flEls.body.querySelector('.fl-scroll'), old = flZoom;
  // Keep the point under the pointer (or the middle of the view) where it is.
  const r = sc && sc.getBoundingClientRect(), ax = sc ? (at ? at.clientX - r.left : sc.clientWidth / 2) : 0, ay = sc ? (at ? at.clientY - r.top : sc.clientHeight / 2) : 0;
  const cx = sc ? (sc.scrollLeft + ax) / old : 0, cy = sc ? (sc.scrollTop + ay) / old : 0;
  flZoom = z; save('fxLayout.zoom', z);
  renderFxLayout(true);
  const now = flEls.body.querySelector('.fl-scroll');
  if (now) { now.scrollLeft = cx * z - ax; now.scrollTop = cy * z - ay; }
}
function flZoomFit() {
  const l = flLayout(), sc = flEls.body.querySelector('.fl-scroll');
  if (!l || !l.squares.length || !sc) return;
  const x0 = Math.min(...l.squares.map(s => s.x)), y0 = Math.min(...l.squares.map(s => s.y)), x1 = Math.max(...l.squares.map(s => s.x + flW(s))), y1 = Math.max(...l.squares.map(s => s.y + flH(s)));
  const z = Math.min(2, Math.max(0.05, Math.floor(Math.min((sc.clientWidth - 16) / ((x1 - x0) * flU), (Math.max(sc.clientHeight, 360) - 16) / ((y1 - y0) * flU)) * 100) / 100));
  flZoom = z; save('fxLayout.zoom', z);
  renderFxLayout(true);
  const now = flEls.body.querySelector('.fl-scroll');
  if (now) { now.scrollLeft = x0 * flU * z - 8; now.scrollTop = y0 * flU * z - 8; }
}
flEls.body.addEventListener('wheel', ev => {
  if (!ev.ctrlKey && !ev.metaKey) return;          // a trackpad pinch arrives as ctrl and the wheel
  if (!ev.target.closest('.fl-scroll')) return;
  ev.preventDefault();
  flSetZoom(flZoom * Math.exp(-ev.deltaY / 200), ev);
}, { passive: false });
// CONTROLS GROUPED: every fixture's control cell in one strip over the drawing, as a console piles them, in
// universe and address order. A tap on one is a tap on its fixture's square.
function flCtlStrip(l, byUid) {
  if (!flCtlGroup || !flHasCtl(l)) return '';
  const unis = [...new Set(l.squares.map(s => s.universe))].sort((a, b) => a - b);
  return `<div class="fl-ctl-group"><span class="muted" title="Each fixture's control cell (the console's cell for the whole fixture). Tap one as you would its square.">Control cells</span>${l.squares.filter(s => flCtl(s).length).sort((a, b) => a.universe - b.universe || a.address - b.address).map(s => {
    const k = flSqKey(s), st = flEdit ? { state: 'plan' } : flSquareState(s, byUid);
    return `<button type="button" class="fl-ctl-chip ${st.state}${flSqPick === k ? ' picked' : ''}" data-fl-sq="${esc(k)}" style="border-left-color:${flColour(s.universe, unis)}" title="Control cell ${flCtl(s).map(c => c.n).join(', ')} of universe ${s.universe}, address ${s.address}${st.text ? ' · ' + esc(st.text) : ''}">${s.universe}·${s.address}</button>`;
  }).join('')}</div>`;
}
// The two ways to draw fixtures that have cells: each as one block, or as its cells.
function flViewChips(l) {
  const has = flHasCells(l), off = has ? '' : 'disabled title="No fixture on this layout has cells: add them with GRID… or CELLS… in EDIT LAYOUT, or import a grandMA2 layout that has them"';
  return `<button type="button" class="sel-chip${!flCellView || !has ? ' on' : ''}" data-fl-act="view-fx" ${off || 'title="Draw each fixture as one block with its universe and address"'}>BY FIXTURE</button><button type="button" class="sel-chip${flCellView && has ? ' on' : ''}" data-fl-act="view-cell" ${off || 'title="Draw each fixture as its cells, numbered in the fixture\'s own order"'}>BY CELL</button><button type="button" class="sel-chip${flCtlGroup && flHasCtl(l) ? ' on' : ''}" data-fl-act="ctl-group" ${flHasCtl(l) ? 'title="Gather every fixture\'s control cell in one strip over the drawing, instead of drawing each at its fixture"' : 'disabled title="No fixture on this layout has a control cell: a grandMA2 layout import brings them"'}>${flCtlGroup && flHasCtl(l) ? '☑' : '☐'} CONTROLS GROUPED</button>`;
}

const flIn = (name, value, extra = '') => `<input data-fl-in="${name}" value="${esc(value ?? '')}" ${extra}>`;
const flNum = (name, value, min, max, extra = '') => flIn(name, value, `class="ru-num" type="number" inputmode="numeric" min="${min}" max="${max}" ${extra}`);
const flPickOne = (name, list, value) => `<select data-fl-in="${name}">${list.map(([k, t]) => `<option value="${k}" ${k === value ? 'selected' : ''}>${t}</option>`).join('')}</select>`;

// The squares a numbering gives, in order: each takes `footprint` channels after the last, and a
// universe that is full hands over to the next one at address 1.
function flNumber(cells, f) {
  let u = Number(f.universe), a = Number(f.address);
  const out = [];
  for (const c of cells) {
    const fp = Number(f.footprint) || c.footprint || 0, n = Math.max(fp, 1);
    if (a + n - 1 > 512) { u++; a = 1; }
    out.push({ ...c, universe: u, address: a, footprint: fp });
    a += n;
  }
  return out;
}
// Cells in a layout order: line by line from a corner, every other line backwards when snaking.
function flOrder(cells, order, corner) {
  const cols = /cols/.test(order), snake = /snake/.test(order), fx = /r/.test(corner) ? -1 : 1, fy = /b/.test(corner) ? -1 : 1;
  const major = c => cols ? c.x * fx : c.y * fy, minor = c => cols ? c.y * fy : c.x * fx;
  const out = [];
  [...new Set(cells.map(major))].sort((a, b) => a - b).forEach((m, i) => {
    const line = cells.filter(c => major(c) === m).sort((a, b) => minor(a) - minor(b));
    out.push(...(snake && i % 2 ? line.reverse() : line));
  });
  return out;
}
function flFormCheck(f) {
  const int = (v, lo, hi) => Number.isInteger(Number(v)) && Number(v) >= lo && Number(v) <= hi && String(v).trim() !== '';
  if (!int(f.universe, 1, 63999)) return 'The universe runs from 1 to 63999';
  if (!int(f.address, 1, 512)) return 'The address runs from 1 to 512';
  if (f.footprint !== '' && f.footprint != null && !int(f.footprint, 1, 512)) return 'Channels each: 1 to 512';
  return '';
}
// The cells a form asks for: a GDTF profile's own layout, or so many across and down
// numbered along the rows from a corner. { w, h, cells, footprint } or { bad }.
function flCellSpec(f) {
  const prof = flProfile(f.profile);
  if (prof) { const pc = prof.cells && prof.cells.length > 1 ? prof.cells : []; return { prof, profile: prof.name, w: Math.max(1, ...pc.map(c => c.x + 1)), h: Math.max(1, ...pc.map(c => c.y + 1)), footprint: prof.channels.length, cells: pc.map(c => ({ x: c.x, y: c.y, n: c.n, channel: c.channel || 0 })) }; }
  const w = Number(f.cw), h = Number(f.ch);
  if (!(Number.isInteger(w) && Number.isInteger(h) && w >= 1 && h >= 1 && w <= 64 && h <= 64 && w * h <= 256)) return { bad: 'Cells: up to 64 a side and 256 in all' };
  const all = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) all.push({ x, y });
  return { w, h, cells: w * h > 1 ? flOrder(all, 'rows', f.cellCorner || 'tl').map((c, i) => ({ x: c.x, y: c.y, n: i + 1 })) : [] };
}
function flCellFields(f) {
  const profs = flProfiles();
  return `${profs.length ? `<select data-fl-in="profile" title="The fixture type: a profile from sACN › Control (import a GDTF file there). It gives the channel count, the cells and each cell's first channel"><option value="">No type: cells by hand</option>${profs.map(p => `<option value="${esc(p.name)}" ${p.name === f.profile ? 'selected' : ''}>${esc(p.name)} (${p.cells.length} cells)</option>`).join('')}</select>` : ''}
    ${f.profile ? '' : `<label title="How many cells each fixture has across and down; 1 × 1 for a fixture that is one light">cells ${flNum('cw', f.cw, 1, 64)} × ${flNum('ch', f.ch, 1, 64)}</label>${Number(f.cw) * Number(f.ch) > 1 ? `<label>cell 1 ${flPickOne('cellCorner', [['tl', 'top left'], ['tr', 'top right'], ['bl', 'bottom left'], ['br', 'bottom right']], f.cellCorner)}</label>` : ''}`}`;
}
function flGridPlan(l, f) {
  let bad = flFormCheck(f);
  const cols = Number(f.cols), rows = Number(f.rows), spec = flCellSpec(f);
  if (!bad && !(Number.isInteger(cols) && cols >= 1 && cols <= flCols && Number.isInteger(rows) && rows >= 1 && rows <= flRows)) bad = `Columns and rows: 1 to ${flCols}`;
  if (!bad && spec.bad) bad = spec.bad;
  if (!bad && !spec.footprint && !Number(f.footprint)) bad = 'Say how many channels each fixture takes';
  if (bad) return { bad };
  // Under everything on the layout, with one empty row between; fixtures with cells get a cell's gap between them.
  const gap = spec.w * spec.h > 1 ? 1 : 0, top = l.squares.length ? Math.max(...l.squares.map(s => s.y + flH(s))) + 1 : 0;
  if (top + rows * (spec.h + gap) - gap > flRows || cols * (spec.w + gap) - gap > flCols) return { bad: 'That does not fit on the layout under the squares already there' };
  const cells = [];
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) cells.push({ x, y });
  const squares = flNumber(flOrder(cells, f.order, f.corner), spec.footprint ? { ...f, footprint: spec.footprint } : f)
    .map(s => ({ ...s, x: s.x * (spec.w + gap), y: top + s.y * (spec.h + gap), w: spec.w, h: spec.h, cells: spec.cells, profile: spec.profile || '' }));
  return { squares };
}
// CELLS…: give the selected squares cells (or take them away with 1 × 1).
function flCellsPlan(l, f) {
  const spec = flCellSpec(f);
  if (spec.bad) return { bad: spec.bad };
  const sel = new Set(flSel);
  if (!sel.size) return { bad: 'Select the squares first' };
  let kept = 0;
  const squares = l.squares.map(s => {
    if (!sel.has(`${s.x},${s.y}`)) return s;
    if (spec.prof) { const o = flApplyProfile(s, spec.prof, false); if (o.kept) kept++; return flClean(o); }
    return { ...s, w: spec.w, h: spec.h, cells: [...spec.cells, ...(spec.cells.length ? flCtl(s) : [])], footprint: spec.footprint || s.footprint, profile: '' };
  });
  if (flTaken(squares).size !== squares.reduce((n, s) => n + flW(s) * flH(s), 0)) return { bad: 'There is no room: at that size a fixture would sit on its neighbour. Move them apart first.' };
  if (squares.some(s => s.x + flW(s) > flCols || s.y + flH(s) > flRows)) return { bad: 'At that size a fixture would run off the layout' };
  return { squares, n: sel.size, spec, kept };
}
function flRenumberPlan(l, f) {
  const bad = flFormCheck(f);
  if (bad) return { bad };
  const sel = flSel.map(k => l.squares.find(s => `${s.x},${s.y}` === k)).filter(Boolean);
  if (!sel.length) return { bad: 'Select the squares to renumber first' };
  if (!Number(f.footprint) && sel.some(s => !s.footprint)) return { bad: 'Some of them have no channel count: say how many channels each takes' };
  return { squares: flNumber(f.order === 'selected' ? sel : flOrder(sel, f.order, f.corner), f) };
}
function flPlanText(p) {
  if (p.bad) return `<span class="fx-warn">${esc(p.bad)}</span>`;
  const a = p.squares[0], z = p.squares[p.squares.length - 1];
  return `<span class="muted">${p.squares.length} square${p.squares.length === 1 ? '' : 's'}: universe ${a.universe}, address ${a.address} to universe ${z.universe}, address ${z.address}${z.footprint > 1 ? '–' + (z.address + z.footprint - 1) : ''}</span>`;
}

function flFormHtml(l) {
  const f = flForm;
  if (!f) return '';
  const go = (label, bad, cls = 'btn-primary') => `<button class="btn btn-small ${cls}" data-fl-act="form-go" id="fl-form-go" ${flBusy ? `disabled title="${esc(flBusy)}"` : bad ? `disabled title="${esc(bad)}"` : ''}>${label}</button><button class="btn btn-small" data-fl-act="form-cancel">Cancel</button>`;
  let h = '';
  if (f.kind === 'new' || f.kind === 'rename') h = `<label>${f.kind === 'new' ? 'New layout' : 'Rename'}: name ${flIn('name', f.name, 'maxlength="60" size="28"')}</label>${go(f.kind === 'new' ? 'CREATE' : 'RENAME', '')}`;
  else if (f.kind === 'delete') h = `<span class="fx-warn">Delete the layout “${esc(l.name)}” and its ${l.squares.length} square${l.squares.length === 1 ? '' : 's'}? Nothing is sent to any fixture, and which fixture is on which address is kept.</span>${go('DELETE LAYOUT', '', 'btn-danger')}`;
  else if (f.kind === 'import') h = `<label>Import “${esc(f.file)}” as ${flIn('name', f.name, 'maxlength="60" size="24"')}</label>
      <label title="A grandMA2 fixture number is universe × this + address: 2033 is universe 2, address 33">fixture number = universe × ${flNum('mult', f.mult, 513, 100000)} + address</label>
      <label title="What the fixtures are: the console's file does not say. A profile from sACN › Control (import the fixture's GDTF file there) gives the channel count and each cell's first channel; the cells stay where the console has them, turned or flipped as they hang. For a rig of several types, pick the commonest and set the others with CELLS… in EDIT LAYOUT.">type <select data-fl-in="profile"><option value="">Not said</option>${flProfiles().map(p => `<option value="${esc(p.name)}" ${p.name === f.profile ? 'selected' : ''}>${esc(p.name)} (${p.channels.length} ch${p.cells && p.cells.length > 1 ? `, ${p.cells.length} cells` : ''})</option>`).join('')}</select></label>
      ${flProfile(f.profile) ? '' : `<label title="How many channels each fixture takes, when you know it: the file does not say">${flNum('footprint', f.footprint, 1, 512, 'placeholder="?"')} ch each</label>`}
      <span id="fl-form-plan">${flImportText(f)}</span>${go('IMPORT', flImportPlan(f).bad)}`;
  else if (f.kind === 'show') return `<div class="fl-form">${flShowFormHtml(f, go)}</div>`;
  else if (f.kind === 'cells') {
    const p = flCellsPlan(l, f);
    h = `<b>Cells of ${flSel.length} selected</b>${flCellFields(f)}<span id="fl-form-plan">${p.bad ? `<span class="fx-warn">${esc(p.bad)}</span>` : `<span class="muted">${p.spec.cells.length ? `${p.spec.cells.length} cells each, ${p.spec.w} × ${p.spec.h}` : 'One light each, no cells'}${p.spec.footprint ? `, ${p.spec.footprint} channels` : ''}${p.kept ? ` · ${p.kept} already ha${p.kept === 1 ? 's' : 've'} this type's cells and keep${p.kept === 1 ? 's' : ''} where they are` : ''}</span>`}</span>${go(f.profile ? 'SET TYPE' : 'SET CELLS', p.bad)}`;
  } else {
    const grid = f.kind === 'grid', p = grid ? flGridPlan(l, f) : flRenumberPlan(l, f);
    h = `<b>${grid ? 'Grid' : `Renumber ${flSel.length} selected`}</b>
      ${grid ? `<label>${flNum('cols', f.cols, 1, flCols)} across</label><label>${flNum('rows', f.rows, 1, flRows)} down</label>` : ''}
      <label>from universe ${flNum('universe', f.universe, 1, 63999)}</label><label>address ${flNum('address', f.address, 1, 512)}</label>
      ${grid && f.profile ? '' : `<label title="${grid ? 'The channels each fixture takes' : 'Empty: each square keeps its own channel count'}">${flNum('footprint', f.footprint, 1, 512, grid ? '' : 'placeholder="keep"')} ch each</label>`}
      ${flPickOne('order', grid ? FL_ORDERS : [['selected', 'As selected'], ...FL_ORDERS], f.order)}${f.order === 'selected' ? '' : flPickOne('corner', FL_CORNERS, f.corner)}
      ${grid ? flCellFields(f) : ''}
      <span id="fl-form-plan">${flPlanText(p)}</span>${go(grid ? 'ADD GRID' : 'RENUMBER', p.bad)}`;
  }
  return `<div class="fl-form">${h}</div>`;
}

function renderFxLayout(force) {
  if (!flEls.view || flEls.view.classList.contains('hidden')) return;
  if (!flLoaded) { if (!flLoading) flFetch(); return; }
  const l = flLayout(), all = flFixtures(), byUid = new Map(all.map(x => [x.f.uid, x]));
  if (flPick && !all.some(x => x.key === flPick)) flPick = '';
  if (!flEdit) flLoadModes(all);
  flAutoCheck(all);
  const reading = typeof fixturesReading !== 'undefined' && fixturesReading, bz = flBusy ? `disabled title="${esc(flBusy)}"` : '';
  flEls.status.textContent = l ? `— ${l.squares.length} square${l.squares.length === 1 ? '' : 's'}, ${l.squares.filter(s => flPlaced[flSqKey(s)]).length} placed` : '';
  const tabs = `<div class="fl-tabs">${flLayouts.map(o => `<button class="uni-chip${o.id === flId ? ' active' : ''}" data-fl-layout="${esc(o.id)}">${esc(o.name)} <small>${o.squares.length}</small></button>`).join('')}
    <button class="btn btn-small" data-fl-act="new" ${bz} title="Start a new, empty layout">＋ NEW</button>
    <button class="btn btn-small" data-fl-act="import" ${bz} title="Make layouts from grandMA2: pick a show file (.show.gz) to choose from its layouts, with addresses from its patch; or one layout as XML (on the console, Export Layout 1 &quot;name&quot;, from its importexport folder)">⇧ IMPORT grandMA2…</button>
    ${l ? `<button class="btn btn-small" data-fl-act="rename" ${bz}>RENAME…</button><button class="btn btn-small btn-danger" data-fl-act="delete" ${bz} title="Delete this layout (asks first)">DELETE…</button>` : ''}</div>`;
  let body = '';
  if (!l) body = `${flFormHtml(l)}<div class="empty-state">No layout yet. <strong>＋ NEW</strong> starts one to draw here; <strong>IMPORT grandMA2…</strong> takes them from a console's show file, or one from its layout XML.</div>`;
  else if (flEdit) {
    const n = flSel.length;
    body = `<div class="fl-bar"><button class="btn btn-small btn-primary" data-fl-act="edit" title="Back to placing fixtures">✓ DONE EDITING</button>
      <button class="btn btn-small" data-fl-act="grid" ${bz} title="Add rows × columns of squares, numbered in the order the cable runs">▦ GRID…</button>
      <button class="btn btn-small" data-fl-act="renumber" ${bz || (n ? 'title="Give the selected squares new universes and addresses, in the order selected or by where they are"' : 'disabled title="Select squares first"')}># RENUMBER ${n}…</button>
      <button class="btn btn-small" data-fl-act="cells" ${bz || (n ? 'title="Say how many cells the selected fixtures have and how they are numbered, by hand or from a GDTF profile"' : 'disabled title="Select squares first"')}>▦ CELLS ${n}…</button>
      <button class="btn btn-small btn-danger" data-fl-act="del-sq" ${bz || (n ? 'title="Delete the selected squares at once. Nothing is sent to any fixture."' : 'disabled title="Select squares first"')}>DELETE ${n}</button>
      <button type="button" class="sel-chip" data-fl-act="sel-all" ${l.squares.length ? '' : 'disabled'}>${n && n === l.squares.length ? '☑' : '☐'} All</button>
      <span class="fl-next muted" title="A tap on an empty cell adds one square with this universe, address and channel count, and the address moves on">Tap an empty cell to add: U ${flNum('next-universe', flNext.universe, 1, 63999)} A ${flNum('next-address', flNext.address, 1, 512)} ${flNum('next-footprint', flNext.footprint, 1, 512)} ch</span>
      <button type="button" class="sel-chip${flRoute ? ' on' : ''}" data-fl-act="route">${flRoute ? '☑' : '☐'} ROUTING</button>${flViewChips(l)}${flZoomChips()}</div>
      ${flFormHtml(l)}${flCtlStrip(l, byUid)}${flGrid(l, byUid)}`;
  } else {
    const sqp = flSqPick && l.squares.find(s => flSqKey(s) === flSqPick), st = sqp && flSquareState(sqp, byUid);
    const picked = flPick && all.find(x => x.key === flPick);
    const matching = flMatches(false).length;
    body = `<div class="fl-bar">
      <button class="btn btn-small" data-fl-act="read" ${reading ? 'disabled title="Reading…"' : bz || 'title="Ask every node for the fixtures on its ports with RDM on (changes nothing)"'}>${reading ? 'Reading…' : '⟳ Read fixtures'}</button>
      <button class="btn btn-small" data-fl-act="edit" ${bz} title="Add, move, renumber and delete squares">✎ EDIT LAYOUT</button>
      <button type="button" class="sel-chip${flAutoMatch ? ' on' : ''}" data-fl-act="auto" title="After each read, place every fixture that is already on a square's universe and address by itself, so only the ones still to address are left. Nothing is sent.">${flAutoMatch ? '☑' : '☐'} AUTO MATCH</button>
      <button class="btn btn-small" data-fl-act="link" ${bz || (matching ? `title="Place the ${matching} fixture${matching === 1 ? '' : 's'} already on an empty square's universe and address there. Nothing is sent."` : 'disabled title="No unplaced fixture is already on an empty square\'s address"')}>LINK MATCHING ${matching}</button>
      <button type="button" class="sel-chip${flIdentify ? ' on' : ''}" data-fl-act="identify" title="A picked card, and a placed square you tap, identifies its fixture">${flIdentify ? '☑' : '☐'} IDENTIFY ON SELECT</button>
      <button type="button" class="sel-chip${flRoute ? ' on' : ''}" data-fl-act="route" title="Draw each universe's DMX cable through its squares in address order, from ● to ■">${flRoute ? '☑' : '☐'} ROUTING</button>${flViewChips(l)}${flZoomChips()}
      <button class="btn btn-small" data-fl-act="plan" ${l.squares.length ? 'title="Show this layout as a plan to print or save as a PDF: the drawing, and a table of every square"' : 'disabled title="This layout has no squares yet"'}>⎙ PRINT PLAN</button></div>
      ${flModeBar(all)}${flFormHtml(l)}
      ${picked ? `<div class="banner info fl-placing">Placing <b>${esc(flName(picked))}</b> (universe ${picked.universe || '?'}, address ${picked.f.start ?? '—'}): tap the square where it hangs. <button class="btn btn-small" data-fl-act="unpick">Cancel</button></div>` : ''}
      ${sqp && st ? `<div class="fl-sqinfo"><b>U${sqp.universe} · ${sqp.address}</b> <span class="${st.state === 'ok' ? 'fl-ok' : st.state === 'empty' || st.state === 'away' ? 'muted' : 'fx-warn'}">${esc(st.text)}</span>
        <button class="btn btn-small" data-fl-act="resend" ${bz || (st.x ? 'title="Send this square\'s address (and the Mode on drop mode) to the fixture again"' : 'disabled title="The fixture placed here was not found by this read"')}>SEND AGAIN</button>
        <button class="btn btn-small" data-fl-act="unlink" ${bz} title="Take the fixture off this square at once. Nothing is sent to it.">UNLINK</button></div>` : ''}
      ${flCtlStrip(l, byUid)}<div class="fl-work">${flCards(all, byUid, l)}${l.squares.length ? flGrid(l, byUid) : '<div class="empty-state">This layout has no squares yet. Press <strong>EDIT LAYOUT</strong>, then <strong>GRID…</strong>.</div>'}</div>`;
  }
  const html = tabs + body;
  if (html === flHtml) return;
  const a = document.activeElement;
  if (!force && a && flEls.body.contains(a) && /^(INPUT|SELECT)$/.test(a.tagName)) return;
  flHtml = html;
  flEls.body.innerHTML = html;
}

// ── grandMA2 layout import ──────────────────────────────────────────────────
// grandMA2 writes one element per cell with center_x / center_y and, inside it, the
// fixture's fix_id. A fixture's cells become one square at their middle; spots where
// several fixtures are piled (MA "Control" cells) are left out.
function flParseMa2(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('it is not XML');
  const cells = [];
  for (const el of doc.getElementsByTagName('*')) {
    const cx = parseFloat(el.getAttribute('center_x')), cy = parseFloat(el.getAttribute('center_y'));
    if (Number.isNaN(cx) || Number.isNaN(cy)) continue;
    const sub = el.hasAttribute('fix_id') ? el : [...el.getElementsByTagName('*')].find(e => e.hasAttribute('fix_id'));
    const id = sub ? parseInt(sub.getAttribute('fix_id'), 10) : NaN;
    const size = n => { const v = parseFloat(el.getAttribute(n)); return v > 0 ? v : 1; };
    if (!Number.isNaN(id)) cells.push({ id, x: cx, y: cy, w: size('size_w'), h: size('size_h'), sub: parseInt(sub.getAttribute('sub_index'), 10) || 0, sized: el.hasAttribute('size_w') && el.hasAttribute('size_h') });
  }
  if (!cells.length) throw new Error('no fixtures were found in it. On the console use Export Layout <number> "<name>" and pick the XML from the importexport folder');
  let name = '';
  for (const el of doc.getElementsByTagName('*')) if (/layout|^group$/i.test(el.localName) && (el.getAttribute('name') || '').trim()) { name = el.getAttribute('name').trim(); break; }
  return { tiles: flMa2Tiles(cells), name };
}
// One tile per fixture from a console layout's cells ({ id, x, y, w, h, sub }). A show file says which
// cell is a fixture's control cell (control true or false); a layout XML does not, and there it is
// worked out from where cells are piled.
function flMa2Tiles(cells) {
  const spots = new Map();
  for (const c of cells) { const k = `${c.x},${c.y}`; if (!spots.has(k)) spots.set(k, new Set()); spots.get(k).add(c.id); }
  const by = new Map();
  for (const c of cells) { if (!by.has(c.id)) by.set(c.id, []); by.get(c.id).push(c); }
  // A fixture's own cells are the ones no other fixture is piled on; one square for the fixture, at their bounding box.
  const tiles = [...by].map(([id, list]) => {
    const own = list.some(c => c.control !== undefined) ? list.filter(c => !c.control) : list.filter(c => spots.get(`${c.x},${c.y}`).size === 1), use = own.length ? own : list.slice(0, 1);
    const l = Math.min(...use.map(c => c.x - c.w / 2)), r = Math.max(...use.map(c => c.x + c.w / 2)), t = Math.min(...use.map(c => c.y - c.h / 2)), b = Math.max(...use.map(c => c.y + c.h / 2));
    return { id, x: (l + r) / 2, y: (t + b) / 2, w: r - l, h: b - t, cells: use.map(c => ({ x: c.x, y: c.y, w: c.sized ? c.w : 0, h: c.sized ? c.h : 0, sub: c.sub, channel: c.channel || 0 })), piled: own.length ? list.filter(c => !own.includes(c)).map(c => c.sub) : [] };
  });
  return tiles;
}
function flImportPlan(f) {
  const mult = Number(f.mult), prof = flProfile(f.profile), fp = prof ? prof.channels.length : f.footprint === '' || f.footprint == null ? 0 : Number(f.footprint);
  if (!Number.isInteger(mult) || mult < 513 || mult > 100000) return { bad: 'The multiplier is a whole number above 512' };
  if (!Number.isInteger(fp) || fp < 0 || fp > 512) return { bad: 'Channels each: 1 to 512, or empty' };
  const p = flTilePlan(f.tiles, { mult, fp, profOf: () => prof });
  return p.squares.length ? { ...p, prof } : { bad: 'No fixture number gives a universe and an address from 1 to 512 with that multiplier', skipped: p.skipped };
}
// The squares a console layout's tiles make. A tile from a layout XML has only its fixture number, which
// gives the address by the multiplier; one from a show file has its universe and address from the show's
// patch, its name, and its channel count where the patch tells it. profOf answers a tile's profile, if any.
function flTilePlan(tiles, { mult, fp, profOf }) {
  const f = { tiles };
  // Two cells nearer than tol are in one column (or row): cells drawn by hand on a console are not quite in line.
  const gaps = (vals, m, tol = 0) => { const v = [...new Set(vals)].sort((a, b) => a - b); for (let i = 1; i < v.length; i++) if (v[i] - v[i - 1] > tol) m = Math.min(m, v[i] - v[i - 1]); return m; };
  const tolOf = (t, k) => Math.max(0.01, 0.25 * Math.min(...t.cells.map(c => c[k] > 0 ? c[k] : Infinity).filter(Number.isFinite), Infinity) || 0.01);
  const multi = f.tiles.some(t => t.cells.length > 1);
  // One grid cell: where fixtures have cells, the step from one cell to the next inside a fixture; else the
  // smaller of a fixture's size and the step between two, so gaps on the console stay gaps here.
  let sx, sy;
  if (multi) {
    sx = Math.min(...f.tiles.map(t => gaps(t.cells.map(c => c.x), Infinity, tolOf(t, 'w')))); sy = Math.min(...f.tiles.map(t => gaps(t.cells.map(c => c.y), Infinity, tolOf(t, 'h'))));
    if (sx === Infinity) sx = sy;
    if (sy === Infinity) sy = sx;
  } else { sx = gaps(f.tiles.map(t => t.x), Math.min(...f.tiles.map(t => t.w))); sy = gaps(f.tiles.map(t => t.y), Math.min(...f.tiles.map(t => t.h))); }
  if (!(sx >= 0.01)) sx = 1;
  if (!(sy >= 0.01)) sy = 1;
  const blocks = f.tiles.map(t => {
    const l = Math.min(...t.cells.map(c => c.x)), top = Math.min(...t.cells.map(c => c.y)), seen = new Set();
    // A cell's column and row are its rank among the fixture's own cells, not its distance: a fixture turned on
    // its side on the console has cells of another shape, and still makes a block with no holes.
    const rank = (vals, tol) => { const v = [...new Set(vals)].sort((a, b) => a - b), r = new Map(); let i = 0; v.forEach((x, k) => { if (k && x - v[k - 1] > tol) i++; r.set(x, i); }); return r; };
    const rx = rank(t.cells.map(c => c.x), tolOf(t, 'w')), ry = rank(t.cells.map(c => c.y), tolOf(t, 'h'));
    let cells = multi ? t.cells.map(c => ({ x: rx.get(c.x), y: ry.get(c.y), n: c.sub, ...(c.channel ? { channel: c.channel } : {}) })).filter(c => !seen.has(`${c.x},${c.y}`) && seen.add(`${c.x},${c.y}`)) : [];
    let w = Math.max(1, ...cells.map(c => c.x + 1)), h = Math.max(1, ...cells.map(c => c.y + 1));
    // Cells spread wide across the layout are not one block: the fixture becomes one square where its first cell is.
    if (cells.length < 2 || w > 64 || h > 64 || w * h > 256 || cells.some(c => !(c.n >= 1 && c.n <= 256))) { cells = []; w = 1; h = 1; }
    // Cells piled on one spot with other fixtures' are the fixture's control cells.
    if (cells.length) cells.push(...[...new Set(t.piled)].filter(n => n >= 1 && n <= 256).slice(0, 8).map(n => ({ x: 0, y: 0, n, control: true })));
    return { id: t.id, t, l: multi ? l : t.x, top: multi ? top : t.y, w, h, cells };
  });
  const x0 = Math.min(...blocks.map(b => b.l)), y0 = Math.min(...blocks.map(b => b.top));
  const squares = [], taken = new Set(), addrs = new Set();
  let skipped = 0, misfit = 0;
  for (const b of blocks.sort((a, c) => a.id - c.id)) {
    const patched = b.t.universe != null, universe = patched ? b.t.universe : Math.floor(b.id / mult), address = patched ? b.t.address : b.id % mult, y = Math.round((b.top - y0) / sy);
    const prof = profOf(b.t), n = prof ? prof.channels.length : b.t.footprint || fp, at = `${universe}/${address}`;
    let x = Math.round((b.l - x0) / sx);
    const sq = () => { const o = { x, y, w: b.w, h: b.h, universe, address, footprint: n, label: b.t.label || '', cells: b.cells }; return prof ? flApplyProfile(o, prof, true) : o; };
    while (x + b.w <= flCols && [...flTaken([sq()])].some(k => taken.has(k))) x++;
    if (universe < 1 || universe > 63999 || address < 1 || address + Math.max(n, 1) - 1 > 512 || addrs.has(at) || x + b.w > flCols || y + b.h > flRows) { skipped++; continue; }
    for (const k of flTaken([sq()])) taken.add(k);
    addrs.add(at);
    const o = sq();
    if (prof && !o.fits) misfit++;
    squares.push(flClean(o));
  }
  return { squares, skipped, misfit };
}
function flImportText(f) {
  const p = flImportPlan(f);
  if (p.bad) return `<span class="fx-warn">${esc(p.bad)}</span>`;
  const us = [...new Set(p.squares.map(s => s.universe))].sort((a, b) => a - b);
  const withCells = p.squares.filter(s => s.cells.length), a = withCells[0], ctl = p.squares.filter(s => flCtl(s).length).length;
  return `<span class="muted">${p.squares.length} fixtures on universe${us.length === 1 ? '' : 's'} ${us.length > 6 ? `${us[0]} to ${us[us.length - 1]}` : us.join(', ')}${withCells.length ? ` · ${withCells.length} with cells (${flPix(a).length} each, ${a.w} × ${a.h})` : ''}${ctl ? ` · ${ctl} with a control cell (piled on one spot on the console)` : ''}${p.prof ? ` · ${p.prof.channels.length} channels each` : ''}${p.skipped ? ` · ${p.skipped} left out (no address from 1 to 512, a number used twice, or off the grid)` : ''}</span>${p.misfit ? `<span class="fx-warn"> ${p.misfit} do${p.misfit === 1 ? 'es' : ''} not have this type's cells in the console's layout: ${p.misfit === 1 ? 'it gets' : 'they get'} the type's name and channel count, and no cell channels</span>` : ''}`;
}
// ── grandMA2 show file import ───────────────────────────────────────────────
// A show file (.show.gz) is read by the tool itself (POST /api/fixture-layouts/ma2show): the answer is
// the show's patch and every layout in it. The operator ticks the layouts to bring in; each fixture's
// universe and address come from the patch, not from its fixture number, and its name becomes the
// square's label. Everything in the answer is text from a file: it is escaped wherever it is shown.
const flShowPicked = f => f.show.layouts.map((l, i) => ({ l, i })).filter(o => f.picked[o.i] && o.l.cells.length);
// The console's fixture types on the picked layouts, most used first.
function flShowTypes(f) {
  const n = new Map();
  for (const { l } of flShowPicked(f)) for (const id of new Set(l.cells.map(c => c.f))) { const t = flShowTypeName(f.show.fixtures[id]); if (t) n.set(t, (n.get(t) || 0) + 1); }
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, count]) => ({ name, count }));
}
const flShowTypeName = fx => fx && fx.type ? fx.type + (fx.mode ? ' · ' + fx.mode : '') : '';
// The profile a console type is taken to be: the one picked, else the only profile whose name has every
// word of the console's type name in it.
function flShowProfile(f, type) {
  if (type in f.types) return flProfile(f.types[type]);
  const words = s => String(s).toLowerCase().match(/[a-z0-9]+/g) || [], want = words(type.split(' · ')[0]);
  const hit = want.length ? flProfiles().filter(p => { const have = words(p.name); return want.every(w => have.includes(w)); }) : [];
  return hit.length === 1 ? hit[0] : null;
}
function flShowPlan(f) {
  const picked = flShowPicked(f);
  if (!picked.length) return { bad: 'Tick the layouts to import' };
  if (flLayouts.length + picked.length > 50) return { bad: `The tool keeps 50 layouts at most and has ${flLayouts.length}: tick ${Math.max(0, 50 - flLayouts.length)} at most, or delete some first` };
  const names = new Set(flLayouts.map(l => l.name.toLowerCase())), out = [];
  for (const { l } of picked) {
    const tiles = flMa2Tiles(l.cells.map(c => ({ id: c.f, x: c.x, y: c.y, w: c.w > 0 ? c.w : 1, h: c.h > 0 ? c.h : 1, sub: c.sub || 0, control: !!c.control, channel: c.channel || 0, sized: c.w > 0 && c.h > 0 })));
    for (const t of tiles) { const fx = f.show.fixtures[t.id] || {}; Object.assign(t, { universe: fx.universe || 0, address: fx.address || 0, label: String(fx.name || '').slice(0, 40), type: flShowTypeName(fx), footprint: fx.channels || 0 }); }
    const p = flTilePlan(tiles, { mult: 1000, fp: 0, profOf: t => t.type ? flShowProfile(f, t.type) : null });
    // A name the tool already has, or two layouts of one name in the show, gets a number after it.
    let name = l.name.slice(0, 60), k = 1;
    while (names.has(name.toLowerCase())) { const tail = ` (${++k})`; name = l.name.slice(0, 60 - tail.length) + tail; }
    names.add(name.toLowerCase());
    out.push({ name, squares: p.squares, skipped: p.skipped, misfit: p.misfit, partial: !!l.partial });
  }
  if (!out.some(o => o.squares.length)) return { bad: 'None of the fixtures on the ticked layouts is patched to an address' };
  return { layouts: out.filter(o => o.squares.length), empty: out.filter(o => !o.squares.length).length };
}
function flShowText(f) {
  const p = flShowPlan(f);
  if (p.bad) return `<span class="fx-warn">${esc(p.bad)}</span>`;
  const n = p.layouts.reduce((a, o) => a + o.squares.length, 0), skipped = p.layouts.reduce((a, o) => a + o.skipped, 0), misfit = p.layouts.reduce((a, o) => a + o.misfit, 0);
  const us = [...new Set(p.layouts.flatMap(o => o.squares.map(s => s.universe)))].sort((a, b) => a - b);
  return `<span class="muted">${p.layouts.length} layout${p.layouts.length === 1 ? '' : 's'}, ${n} fixture${n === 1 ? '' : 's'} on universe${us.length === 1 ? '' : 's'} ${us.length > 6 ? `${us[0]} to ${us[us.length - 1]}` : us.join(', ')}, addressed from the show's patch${skipped ? ` · ${skipped} left out (not patched, an address used twice on one layout, or off the grid)` : ''}${p.empty ? ` · ${p.empty} layout${p.empty === 1 ? ' has' : 's have'} no patched fixture and ${p.empty === 1 ? 'is' : 'are'} left out` : ''}</span>${misfit ? `<span class="fx-warn"> ${misfit} do${misfit === 1 ? 'es' : ''} not have the cells of the type picked for ${misfit === 1 ? 'it' : 'them'}: ${misfit === 1 ? 'it gets' : 'they get'} the type's channel count only</span>` : ''}`;
}
function flShowFormHtml(f, go) {
  const s = f.show, types = flShowTypes(f), profs = flProfiles();
  const rows = s.layouts.map((l, i) => {
    const fx = new Set(l.cells.map(c => c.f)).size, none = !l.cells.length;
    return `<label class="fl-show-row${none ? ' muted' : ''}" title="${none ? 'No fixture on this layout could be read' : l.partial ? `Only ${l.cells.length} of its ${l.listed} cells could be read: the rest are left out` : `${l.cells.length} cells on the console`}"><input type="checkbox" data-fl-show="${i}" ${f.picked[i] && !none ? 'checked' : ''} ${none ? 'disabled' : ''}> ${esc(l.name)} <small>${fx} fixture${fx === 1 ? '' : 's'}${l.partial && !none ? ' · part read' : ''}</small></label>`;
  }).join('');
  const typeRows = types.map((t, i) => { const cur = flShowProfile(f, t.name); return `<label class="fl-show-row" title="What this console type is here: a profile from sACN › Control (import the fixture's GDTF file there) gives the channel count and each cell's first channel. Not said: the channel count comes from the show's patch where it can be told, and the cells stay as the console has them">${esc(t.name)} <small>× ${t.count}</small> <select data-fl-type="${i}"><option value="">Not said</option>${profs.map(p => `<option value="${esc(p.name)}" ${cur && cur.name === p.name ? 'selected' : ''}>${esc(p.name)} (${p.channels.length} ch)</option>`).join('')}</select></label>`; }).join('');
  return `<div class="fl-show"><div><b>“${esc(f.file)}”</b> <span class="muted">${s.layouts.length} layout${s.layouts.length === 1 ? '' : 's'}, ${s.fixtures.length} fixtures in its patch. Tick the layouts to bring in.</span>
      <button class="btn btn-small" data-fl-act="show-all">ALL</button><button class="btn btn-small" data-fl-act="show-none">NONE</button></div>
    <div class="fl-show-list">${rows}</div>
    ${types.length ? `<div><b>Fixture types on them</b> <span class="muted">${profs.length ? 'as the console names them, and the profile each is here' : 'as the console names them. Import the fixtures’ GDTF files on sACN › Control to say what each is here'}</span></div><div class="fl-show-list">${typeRows}</div>` : ''}
    <div class="fl-show-go"><span id="fl-form-plan">${flShowText(f)}</span>${go('IMPORT', flShowPlan(f).bad)}</div></div>`;
}
async function flReadShow(file) {
  flBusy = 'Reading the show file…';
  flNote(`Reading ${file.name}…`);
  renderFxLayout(true);
  try {
    const r = await fetch('/api/fixture-layouts/ma2show', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    flForm = { kind: 'show', file: file.name, show: { fixtures: d.fixtures || [], layouts: (d.layouts || []).map(l => ({ ...l, name: String(l.name || '').trim() || 'Layout', cells: l.cells || [] })) }, picked: {}, types: {} };
    flNote(`Read ${file.name}: ${flForm.show.layouts.length} layouts.`);
    if (typeof sacnProfilesWanted === 'function') sacnProfilesWanted(() => renderFxLayout(true));
  } catch (e) { flNote(`${file.name} was not read: ${e.message}`); }
  flBusy = '';
  renderFxLayout(true);
}

flEls.file.addEventListener('change', async () => {
  const file = flEls.file.files[0];
  flEls.file.value = '';
  if (!file) return;
  // A layout the console exported is XML; anything else is taken to be a show file.
  if (!/\.xml$/i.test(file.name)) { flReadShow(file); return; }
  try {
    const { tiles, name } = flParseMa2(await file.text());
    flForm = { kind: 'import', file: file.name, name: (name || file.name.replace(/\.xml$/i, '')).slice(0, 60), mult: 1000, footprint: '', tiles, profile: '' };
  } catch (e) { flNote(`${file.name} was not imported: ${e.message}`); }
  renderFxLayout(true);
});

async function flFormGo() {
  const f = flForm, l = flLayout();
  if (!f || flBusy) return;
  let ok = false;
  if (f.kind === 'new') { ok = await flSave({ name: f.name, squares: [] }, `Made the layout “${String(f.name).trim()}”. Press GRID… to add its squares.`); if (ok) { flEdit = true; flSel = []; } }
  else if (f.kind === 'rename') ok = await flSave({ ...l, name: f.name }, 'Renamed.');
  else if (f.kind === 'import') { const p = flImportPlan(f); if (p.bad) return; ok = await flSave({ name: f.name, squares: p.squares }, `Imported ${p.squares.length} fixtures from ${f.file}.${p.skipped ? ` ${p.skipped} left out.` : ''}`); if (ok) flEdit = false; }
  else if (f.kind === 'show') {
    const p = flShowPlan(f);
    if (p.bad) return;
    let done = 0, fixtures = 0, skipped = 0;
    for (const o of p.layouts) {
      if (!await flSave({ name: o.name, squares: o.squares })) break;
      done++; fixtures += o.squares.length; skipped += o.skipped;
    }
    // A save that failed has said why; say how far it got as well.
    if (done) flNote(`Imported ${done} of ${p.layouts.length} layout${p.layouts.length === 1 ? '' : 's'} (${fixtures} fixtures) from ${f.file}.${skipped ? ` ${skipped} fixtures left out.` : ''}${done < p.layouts.length ? ' The rest were not saved.' : ''}`);
    ok = done === p.layouts.length;
    if (done) flEdit = false;
  }
  else if (f.kind === 'delete') {
    flBusy = 'Deleting…';
    try { flTake(await flCall('/api/fixture-layouts/delete', 'POST', { id: l.id, revision: l.revision || 0 })); flNote(`Deleted the layout “${l.name}”.`); ok = true; flEdit = false; } catch (e) {
      flNote('Not deleted: ' + e.message);
      if (/another screen/.test(e.message)) {
        flResetEdit();
        try { flTake(await flCall('/api/fixture-layouts')); } catch { /* the next change reads it again */ }
      }
    }
    flBusy = '';
  } else if (f.kind === 'grid') { const p = flGridPlan(l, f); if (p.bad) return; ok = await flSave({ ...l, squares: [...l.squares, ...p.squares.map(s => ({ ...s, label: '' }))] }, `Added ${p.squares.length} squares.`); }
  else if (f.kind === 'renumber') {
    const p = flRenumberPlan(l, f);
    if (p.bad) return;
    const by = new Map(p.squares.map(s => [`${s.x},${s.y}`, s]));
    ok = await flSave({ ...l, squares: l.squares.map(s => by.get(`${s.x},${s.y}`) || s) }, `Renumbered ${p.squares.length} squares. A fixture placed on an old address stays with that address.`);
  } else if (f.kind === 'cells') { const p = flCellsPlan(l, f); if (p.bad) return; ok = await flSave({ ...l, squares: p.squares }, `Set the cells of ${p.n} fixture${p.n === 1 ? '' : 's'}.`); }
  if (ok) flForm = null;
  renderFxLayout(true);
}

// ── Taps, forms ─────────────────────────────────────────────────────────────
flEls.body.addEventListener('click', ev => {
  const tab = ev.target.closest('[data-fl-layout]');
  if (tab) { flIdent(null); flPick = ''; flId = tab.dataset.flLayout; save('fxLayout.id', flId); flSel = []; flSqPick = ''; flForm = null; renderFxLayout(true); return; }
  const b = ev.target.closest('[data-fl-act]');
  if (b) {
    if (b.disabled) return;
    const act = b.dataset.flAct, l = flLayout();
    if (act === 'new') flForm = { kind: 'new', name: '' };
    else if (act === 'rename') flForm = { kind: 'rename', name: l.name };
    else if (act === 'delete') flForm = { kind: 'delete' };
    else if (act === 'import') { flEls.file.click(); return; }
    else if (act === 'form-cancel') flForm = null;
    else if ((act === 'show-all' || act === 'show-none') && flForm && flForm.kind === 'show') flForm.picked = act === 'show-all' ? Object.fromEntries(flForm.show.layouts.map((_, i) => [i, true])) : {};
    else if (act === 'form-go') { flFormGo(); return; }
    else if (act === 'edit') { flEdit = !flEdit; flSel = []; flForm = null; flSqPick = ''; flPick = ''; flIdent(null); }
    else if (act === 'grid' || act === 'cells') {
      flForm = act === 'grid' ? { kind: 'grid', cols: 8, rows: 2, universe: flNext.universe, address: flNext.address, footprint: flNext.footprint, order: 'snake-rows', corner: 'tl', cw: 1, ch: 1, cellCorner: 'tl', profile: '' } : { kind: 'cells', cw: 4, ch: 2, cellCorner: 'tl', profile: '' };
      if (typeof sacnProfilesWanted === 'function') sacnProfilesWanted(() => renderFxLayout(true));
    }
    else if (act === 'zoom-fit') { flZoomFit(); return; }
    else if (/^zoom-/.test(act)) { flSetZoom(act === 'zoom-1' ? 1 : flZoom * (act === 'zoom-in' ? 1.25 : 0.8)); return; }
    else if (act === 'ctl-group') { flCtlGroup = !flCtlGroup; save('fxLayout.ctlGroup', flCtlGroup); }
    else if (act === 'view-fx' || act === 'view-cell') { flCellView = act === 'view-cell'; save('fxLayout.cells', flCellView); }
    else if (act === 'renumber') flForm = { kind: 'renumber', universe: flNext.universe, address: flNext.address, footprint: '', order: 'selected', corner: 'tl' };
    else if (act === 'del-sq') { const gone = new Set(flSel); flSel = []; flSave({ ...l, squares: l.squares.filter(s => !gone.has(`${s.x},${s.y}`)) }, `Deleted ${gone.size} square${gone.size === 1 ? '' : 's'}.`); return; }
    else if (act === 'sel-all') flSel = flSel.length === l.squares.length ? [] : flOrder(l.squares, 'rows', 'tl').map(s => `${s.x},${s.y}`);
    else if (act === 'route') { flRoute = !flRoute; save('fxLayout.route', flRoute); }
    else if (act === 'plan') { flPlanOpen(); return; }
    else if (act === 'identify') { flIdentify = !flIdentify; save('fxLayout.identify', flIdentify); if (!flIdentify) flIdent(null); }
    else if (act === 'hide-placed') { flHidePlaced = !flHidePlaced; save('fxLayout.hideMatched', flHidePlaced); }
    else if (act === 'filter') flFilter = Number(b.dataset.u);
    else if (act === 'read') { readAllFixtures().then(() => renderFxLayout(true)); }
    else if (act === 'link') { flLinkMatching(false); return; }
    else if (act === 'auto') { flAutoMatch = !flAutoMatch; save('fxLayout.auto', flAutoMatch); flAutoSeen = ''; }
    else if (act === 'unpick') { flPick = ''; flIdent(null); }
    else if (act === 'unlink' || act === 'resend') {
      const s = l && l.squares.find(o => flSqKey(o) === flSqPick);
      if (!s) return;
      if (act === 'unlink') { flUnlink(s); return; }
      const x = flFixtures().find(o => o.f.uid === flPlaced[flSqKey(s)]);
      if (x) flPlace(x, s);
      return;
    }
    renderFxLayout(true);
    return;
  }
  // A tap on a square while placing (edit mode taps are handled with the drags below).
  const sq = ev.target.closest('[data-fl-sq]');
  if (sq && !flEdit) {
    const l = flLayout(), s = l && l.squares.find(o => flSqKey(o) === sq.dataset.flSq);
    if (!s) return;
    const picked = flPick && flFixtures().find(x => x.key === flPick);
    if (picked) { flPlace(picked, s); return; }
    const k = flSqKey(s), x = flFixtures().find(o => o.f.uid === flPlaced[k]);
    flSqPick = flSqPick === k ? '' : k;
    if (flIdentify) flIdent(flSqPick && x ? x : null);
    renderFxLayout(true);
  }
});
flEls.body.addEventListener('change', ev => {
  const t = ev.target;
  if (t.dataset.flMode) { flWant[t.dataset.flMode] = Number(t.value); save('fxLayout.modes', flWant); renderFxLayout(true); return; }
  if (flForm && flForm.kind === 'show' && t.dataset.flShow) { flForm.picked[t.dataset.flShow] = t.checked; renderFxLayout(true); return; }
  if (flForm && flForm.kind === 'show' && t.dataset.flType) { const ty = flShowTypes(flForm)[Number(t.dataset.flType)]; if (ty) flForm.types[ty.name] = t.value; renderFxLayout(true); return; }
  if (t.dataset.flIn && flForm && (t.tagName === 'SELECT' || /^c[wh]$/.test(t.dataset.flIn))) { flForm[t.dataset.flIn] = t.value; renderFxLayout(true); }
});
// Typing in a form updates what it would do in place: a redraw would take the field from under the cursor.
flEls.body.addEventListener('input', ev => {
  const k = ev.target.dataset.flIn;
  if (!k) return;
  if (k.startsWith('next-')) { flNext[k.slice(5)] = Number(ev.target.value) || 1; save('fxLayout.next', flNext); return; }
  if (!flForm) return;
  flForm[k] = ev.target.value;
  const l = flLayout(), slot = document.getElementById('fl-form-plan'), go = document.getElementById('fl-form-go');
  const p = flForm.kind === 'grid' ? flGridPlan(l, flForm) : flForm.kind === 'renumber' ? flRenumberPlan(l, flForm) : flForm.kind === 'import' ? flImportPlan(flForm) : flForm.kind === 'cells' ? flCellsPlan(l, flForm) : null;
  if (p && slot) slot.innerHTML = flForm.kind === 'import' ? flImportText(flForm) : p.bad ? `<span class="fx-warn">${esc(p.bad)}</span>` : flForm.kind === 'cells' ? '' : flPlanText(p);
  if (p && go) { go.disabled = !!p.bad; go.title = p.bad || ''; }
});
flEls.body.addEventListener('keydown', ev => { if (ev.key === 'Enter' && ev.target.dataset.flIn && flForm) { ev.preventDefault(); flFormGo(); } });

// ── Pointer: card taps and drags; in edit mode square taps, moves, the mouse box and new squares ──
function flGridEl() { return flEls.body.querySelector('.fl-grid'); }
function flCellAt(ev) {
  const g = flGridEl();
  if (!g) return null;
  const r = g.getBoundingClientRect(), x = Math.floor((ev.clientX - r.left) / (flU * flZoom)), y = Math.floor((ev.clientY - r.top) / (flU * flZoom));
  return ev.clientX >= r.left && ev.clientY >= r.top && ev.clientX < r.right && ev.clientY < r.bottom && x < flCols && y < flRows ? { x, y } : null;
}
function flMovePlan(d) {
  const l = flLayout();
  if (!l || !d.cell) return null;
  const dx = d.cell.x - d.from.x, dy = d.cell.y - d.from.y, moving = new Set(d.keys);
  const stay = flTaken(l.squares.filter(s => !moving.has(`${s.x},${s.y}`)));
  const squares = [];
  for (const s of l.squares) {
    if (!moving.has(`${s.x},${s.y}`)) { squares.push(s); continue; }
    const m = { ...s, x: s.x + dx, y: s.y + dy };
    if (m.x < 0 || m.y < 0 || m.x + flW(m) > flCols || m.y + flH(m) > flRows || [...flTaken([m])].some(k => stay.has(k))) return null;
    squares.push(m);
  }
  return { squares, dx, dy };
}
function flGhosts() {
  const g = flGridEl(), d = flDrag;
  document.querySelectorAll('.fl-ghost, .fl-float').forEach(e => e.remove());
  if (!d || !d.moved) return;
  if (d.card) {
    const e = document.createElement('div');
    e.className = 'fl-float'; e.textContent = d.name;
    e.style.left = d.px + 12 + 'px'; e.style.top = d.py + 12 + 'px';
    document.body.appendChild(e);
    return;
  }
  const l = flLayout();
  if (!g || !d.cell || !l) return;
  const plan = flMovePlan(d);
  for (const k of d.keys) {
    const s = l.squares.find(o => `${o.x},${o.y}` === k), e = document.createElement('div');
    if (!s) continue;
    e.className = 'fl-ghost' + (plan ? '' : ' bad');
    e.style.left = (s.x + d.cell.x - d.from.x) * flU + 'px'; e.style.top = (s.y + d.cell.y - d.from.y) * flU + 'px';
    e.style.width = flW(s) * flU - 6 + 'px'; e.style.height = flH(s) * flU - 6 + 'px';
    g.appendChild(e);
  }
}
flEls.body.addEventListener('pointerdown', ev => {
  if (ev.button > 0 || flBusy) return;
  const card = ev.target.closest('[data-fl-card]');
  if (card && !flEdit) {
    const x = flFixtures().find(o => o.key === card.dataset.flCard);
    if (!x) return;
    flDrag = { card: x.key, name: flName(x), id: ev.pointerId, x0: ev.clientX, y0: ev.clientY, moved: false, touch: ev.pointerType !== 'mouse' };
    if (!flDrag.touch) { try { flEls.body.setPointerCapture(ev.pointerId); } catch { /* the pointer has gone already */ } ev.preventDefault(); }
    return;
  }
  if (!flEdit) return;
  const sq = ev.target.closest('.fl-grid [data-fl-sq]');
  if (sq) {
    const key = `${sq.dataset.x},${sq.dataset.y}`;
    flDrag = { sq: key, id: ev.pointerId, x0: ev.clientX, y0: ev.clientY, moved: false, from: flCellAt(ev) || { x: +sq.dataset.x, y: +sq.dataset.y }, keys: flSel.includes(key) ? [...flSel] : [key], cell: null };
    try { flEls.body.setPointerCapture(ev.pointerId); } catch { /* the pointer has gone already */ }
    ev.preventDefault();
  } else if (ev.target.closest('.fl-grid')) {
    flBox = { id: ev.pointerId, x0: ev.clientX, y0: ev.clientY, x1: ev.clientX, y1: ev.clientY, add: ev.shiftKey || ev.ctrlKey || ev.metaKey, mouse: ev.pointerType === 'mouse', cell: flCellAt(ev) };
    if (flBox.mouse) { try { flEls.body.setPointerCapture(ev.pointerId); } catch { /* the pointer has gone already */ } ev.preventDefault(); }
  }
});
flEls.body.addEventListener('pointermove', ev => {
  const d = flDrag;
  if (d && ev.pointerId === d.id) {
    if (d.touch) return;                       // a finger scrolls the cards; it places by tap, then tap
    if (!d.moved && Math.hypot(ev.clientX - d.x0, ev.clientY - d.y0) > 8) d.moved = true;
    if (d.moved) { d.px = ev.clientX; d.py = ev.clientY; if (d.sq) d.cell = flCellAt(ev); flGhosts(); }
  } else if (flBox && ev.pointerId === flBox.id && flBox.mouse) {
    const b = flBox, g = flGridEl();
    b.x1 = ev.clientX; b.y1 = ev.clientY;
    if (!g) return;
    let e = g.querySelector('.fl-box');
    if (!e) { e = document.createElement('div'); e.className = 'fl-box'; g.appendChild(e); }
    const r = g.getBoundingClientRect();
    e.style.left = (Math.min(b.x0, b.x1) - r.left) / flZoom + 'px'; e.style.top = (Math.min(b.y0, b.y1) - r.top) / flZoom + 'px';
    e.style.width = Math.abs(b.x1 - b.x0) / flZoom + 'px'; e.style.height = Math.abs(b.y1 - b.y0) / flZoom + 'px';
  }
});
function flPointerEnd(ev, cancelled) {
  const d = flDrag, l = flLayout();
  if (d && ev.pointerId === d.id) {
    flDrag = null; flGhosts();
    if (cancelled || !l) { renderFxLayout(true); return; }
    // A quick drag can end before a move was seen: where it ended decides.
    if (!d.touch && Math.hypot(ev.clientX - d.x0, ev.clientY - d.y0) > 8) { d.moved = true; if (d.sq) d.cell = flCellAt(ev); }
    if (d.card) {
      const x = flFixtures().find(o => o.key === d.card);
      if (!x) return;
      if (d.moved) {
        const el = document.elementFromPoint(ev.clientX, ev.clientY), sq = el && el.closest('[data-fl-sq]');
        const s = sq && l.squares.find(o => flSqKey(o) === sq.dataset.flSq);
        if (s) flPlace(x, s); else flNote('Not placed: drop the card on a square.');
        return;
      }
      if (d.touch && Math.hypot(ev.clientX - d.x0, ev.clientY - d.y0) > 8) return;   // that was a scroll
      flSqPick = '';
      if (flPick === x.key) { flPick = ''; flIdent(null); } else { flPick = x.key; if (flIdentify) flIdent(x); }
      renderFxLayout(true);
      return;
    }
    if (!d.moved) { const i = flSel.indexOf(d.sq); i >= 0 ? flSel.splice(i, 1) : flSel.push(d.sq); renderFxLayout(true); return; }
    const plan = flMovePlan(d);
    if (!plan) { flNote(d.cell ? 'Not moved: a square is already there, or it would go off the grid.' : 'Not moved: drop it on the grid.'); renderFxLayout(true); return; }
    const moved = new Map(d.keys.map(k => { const [x, y] = k.split(',').map(Number); return [k, `${x + plan.dx},${y + plan.dy}`]; }));
    flSel = flSel.map(k => moved.get(k) || k);
    flSave({ ...l, squares: plan.squares });
  } else if (flBox && ev.pointerId === flBox.id) {
    const b = flBox, g = flGridEl();
    flBox = null;
    if (cancelled || !l || !g) { renderFxLayout(true); return; }
    const far = Math.hypot(b.x1 - b.x0, b.y1 - b.y0) > 8 || Math.hypot(ev.clientX - b.x0, ev.clientY - b.y0) > 8;
    if (far && b.mouse) {
      const r = g.getBoundingClientRect(), x0 = Math.min(b.x0, b.x1) - r.left, x1 = Math.max(b.x0, b.x1) - r.left, y0 = Math.min(b.y0, b.y1) - r.top, y1 = Math.max(b.y0, b.y1) - r.top;
      const hit = flOrder(l.squares.filter(s => s.x * flU * flZoom < x1 && (s.x + flW(s)) * flU * flZoom > x0 && s.y * flU * flZoom < y1 && (s.y + flH(s)) * flU * flZoom > y0), 'rows', 'tl').map(s => `${s.x},${s.y}`);
      flSel = b.add ? [...flSel, ...hit.filter(k => !flSel.includes(k))] : hit;
      renderFxLayout(true);
    } else if (!far && b.cell && !l.squares.some(s => flCovers(s, b.cell.x, b.cell.y))) {
      // A tap on an empty cell adds one square, and the address moves on by its channels.
      const bad = flFormCheck(flNext);
      if (bad) { flNote(bad); return; }
      const [s] = flNumber([b.cell], flNext);
      flSave({ ...l, squares: [...l.squares, { ...s, label: '' }] }, `Added universe ${s.universe}, address ${s.address}.`).then(ok => {
        if (!ok) return;
        let a = s.address + Math.max(s.footprint, 1), u = s.universe;
        if (a + Math.max(s.footprint, 1) - 1 > 512) { u++; a = 1; }
        flNext = { universe: u, address: a, footprint: s.footprint || 1 }; save('fxLayout.next', flNext);
        renderFxLayout(true);
      });
    } else renderFxLayout(true);
  }
}
flEls.body.addEventListener('pointerup', ev => flPointerEnd(ev, false));
flEls.body.addEventListener('pointercancel', ev => flPointerEnd(ev, true));

// ── The plan: the layout as a sheet to print or save as a PDF ───────────────
// A white sheet over the page: the drawing (cropped to its squares, scaled to the
// paper), then a table of every square in universe and address order with the
// fixture placed on it. PRINT hands it to the browser's print dialog, where "Save
// as PDF" makes the file; the print styles leave everything but the sheet out.
// Nothing is sent to any device.
const FL_PRINT_COLOURS = ['#15803d', '#1d4ed8', '#b45309', '#a21caf', '#0f766e', '#b91c1c', '#4d7c0f', '#6d28d9'];
function flPlanHtml(l) {
  const all = flFixtures(), byUid = new Map(all.map(x => [x.f.uid, x]));
  const unis = [...new Set(l.squares.map(s => s.universe))].sort((a, b) => a - b);
  const col = u => FL_PRINT_COLOURS[unis.indexOf(u) % FL_PRINT_COLOURS.length];
  const C = flHasCells(l) ? 50 : 100, cellView = flCellView && C === 50;
  const x0 = Math.min(...l.squares.map(s => s.x)), y0 = Math.min(...l.squares.map(s => s.y));
  const w = (Math.max(...l.squares.map(s => s.x + flW(s))) - x0) * C, h = (Math.max(...l.squares.map(s => s.y + flH(s))) - y0) * C;
  const cut = (t, n) => t.length > n ? t.slice(0, n - 1) + '…' : t;
  const rows = [...l.squares].sort((a, b) => a.universe - b.universe || a.address - b.address).map(s => {
    const uid = flPlaced[flSqKey(s)] || '', st = flSquareState(s, byUid), x = st.x;
    return { s, uid, x, state: st.state, name: x ? flName(x) : '', text: st.state === 'ok' ? 'On address' : st.state === 'empty' ? '' : st.state === 'away' ? 'Placed, not in this read' : st.text };
  });
  const sq = rows.map(({ s, x, uid }) => {
    const px = (s.x - x0) * C, py = (s.y - y0) * C, bw = flW(s) * C, bh = flH(s) * C, c = col(s.universe), k = Math.min(1, bw / 100, bh / 100);
    const box = `<rect x="${px + 3}" y="${py + 3}" width="${bw - 6}" height="${bh - 6}" rx="${6 * k}" fill="${uid ? '#eef6ee' : '#fff'}" fill-opacity=".85" stroke="${c}" stroke-width="${uid ? 2.5 : 1.2}"/>`;
    if (cellView && flPix(s).length) {
      // A strip along the top for the fixture's universe and address, the cells under it.
      const head = 13, cw = (bw - 10) / flW(s), chh = (bh - 10 - head) / flH(s);
      return `<g>${box}<text x="${px + 7}" y="${py + 13}" font-size="9" font-weight="700" fill="${c}">U${s.universe} · ${s.address}${x ? ' · ' + esc(cut(flName(x), Math.max(4, Math.floor(bw / 6) - 10))) : ''}</text>${flCtl(s).map((p, i) => `<text x="${px + bw - 7 - i * 16}" y="${py + 13}" font-size="8" font-weight="700" text-anchor="end" fill="#555">◆${p.n}</text>`).join('')}${flPix(s).map(p => {
        const cx = px + 5 + p.x * cw, cy = py + 5 + head + p.y * chh;
        return `<rect x="${cx + 1}" y="${cy + 1}" width="${cw - 2}" height="${chh - 2}" rx="2" fill="#fff" stroke="${p.n === 1 ? c : '#999'}" stroke-width="${p.n === 1 ? 1.5 : .7}"/><text x="${cx + cw / 2}" y="${cy + chh / 2 + (p.channel ? 1 : 4)}" font-size="11" font-weight="700" text-anchor="middle" fill="#111">${p.n}</text>${p.channel ? `<text x="${cx + cw / 2}" y="${cy + chh - 4}" font-size="6.5" text-anchor="middle" fill="#555">${s.address + p.channel - 1}</text>` : ''}`;
      }).join('')}</g>`;
    }
    return `<g>${box}
      <text x="${px + 3 + 8 * k}" y="${py + 3 + 20 * k}" font-size="${14 * k}" font-weight="700" fill="${c}">U${s.universe}</text>
      <text x="${px + bw / 2}" y="${py + bh / 2 + 8 * k}" font-size="${30 * k}" font-weight="700" text-anchor="middle" fill="#111">${s.address}</text>
      <text x="${px + bw / 2}" y="${py + bh - 3 - 12 * k}" font-size="${11 * k}" text-anchor="middle" fill="#444">${esc(cut(x ? flName(x) : s.label || (s.footprint ? s.footprint + ' ch' : ''), Math.max(15, Math.floor(bw / 7))))}</text></g>`;
  }).join('');
  const mid = s => [(s.x - x0 + flW(s) / 2) * C, (s.y - y0 + flH(s) / 2) * C];
  const route = !flRoute ? '' : unis.map(u => {
    const seq = l.squares.filter(s => s.universe === u).sort((a, b) => a.address - b.address);
    if (seq.length < 2) return '';
    return `<polyline points="${seq.map(s => mid(s).join(',')).join(' ')}" fill="none" stroke="${col(u)}" stroke-opacity=".55" stroke-width="${C / 20}" stroke-linejoin="round"/>`;
  }).join('');
  const ends = !flRoute ? '' : unis.map(u => {
    const seq = l.squares.filter(s => s.universe === u).sort((a, b) => a.address - b.address);
    if (seq.length < 2) return '';
    const r = C / 16, at = s => [(s.x - x0 + flW(s)) * C - 3 - 2 * r, (s.y - y0) * C + 3 + 2 * r], [sx, sy] = at(seq[0]), [ex, ey] = at(seq[seq.length - 1]);
    return `<g fill="${col(u)}"><circle cx="${sx}" cy="${sy}" r="${r}"/><rect x="${ex - r}" y="${ey - r}" width="${2 * r}" height="${2 * r}"/></g>`;
  }).join('');
  const placed = rows.filter(r => r.uid).length;
  const legend = unis.map(u => { const n = l.squares.filter(s => s.universe === u); return `<span><i style="background:${col(u)}"></i>Universe ${u}: ${n.length} fixture${n.length === 1 ? '' : 's'}, to channel ${Math.max(...n.map(s => s.address + Math.max(s.footprint, 1) - 1))}</span>`; }).join('');
  const table = rows.map(({ s, x, uid, name, text, state }) => `<tr><td style="color:${col(s.universe)}"><b>${s.universe}</b></td><td><b>${s.address}</b></td>
    <td>${s.footprint ? `${s.address}–${s.address + s.footprint - 1}` : ''}</td><td>${s.footprint || ''}</td><td>${flPix(s).length ? `${flPix(s).length} (${flW(s)} × ${flH(s)})${flCtl(s).length ? ' + control' : ''}` : ''}</td><td>${esc(s.profile || '')}</td><td>${esc(s.label || '')}</td>
    <td>${esc(name)}</td><td>${esc(x ? x.f.model || '' : '')}</td><td>${esc(x ? x.f.personalityName || (x.f.personality ? 'mode ' + x.f.personality : '') : '')}</td>
    <td class="mono">${esc(uid)}</td><td class="${state === 'ok' ? 'ok' : ''}">${esc(text)}</td></tr>`).join('');
  const when = new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return `<div class="fl-plan-bar"><button class="btn btn-primary" data-fl-plan="print" title="Opens the print dialog: choose Save as PDF there for a file">⎙ PRINT / SAVE AS PDF</button><button class="btn" data-fl-plan="close">✕ CLOSE</button>
      <span>Landscape paper suits most layouts. The plan shows fixtures as of the last Read fixtures.</span></div>
    <div class="fl-plan-sheet"><div class="fl-plan-head"><h1>${esc(l.name)}</h1><div>${l.squares.length} fixture position${l.squares.length === 1 ? '' : 's'} · ${placed} placed · ${esc(when)} · Lighting Network Tools</div></div>
    <div class="fl-plan-legend">${legend}${flRoute ? '<span>● first address on a universe, ■ last</span>' : ''}${cellView ? '<span>Cells are numbered in each fixture\'s own order; the small number is the cell\'s first DMX channel; ◆ is the fixture\'s control cell</span>' : ''}</div>
    <svg class="fl-plan-svg" viewBox="0 0 ${w} ${h}" style="max-width:${w * (C === 50 ? 2.6 : 1.1)}px" font-family="Helvetica, Arial, sans-serif">${route}${sq}${ends}</svg>
    <table><thead><tr><th>Universe</th><th>Address</th><th>Channels</th><th>Ch</th><th>Cells</th><th>Type</th><th>Label</th><th>Fixture</th><th>Model</th><th>Mode</th><th>RDM UID</th><th>Status</th></tr></thead><tbody>${table}</tbody></table></div>`;
}
function flPlanClose() { const e = document.getElementById('flPlan'); if (e) e.remove(); document.body.classList.remove('fl-plan-open'); }
function flPlanOpen() {
  const l = flLayout();
  if (!l || !l.squares.length) return;
  flPlanClose();
  const e = document.createElement('div');
  e.id = 'flPlan';
  e.innerHTML = flPlanHtml(l);
  e.addEventListener('click', ev => {
    const b = ev.target.closest('[data-fl-plan]');
    if (!b) return;
    if (b.dataset.flPlan === 'close') flPlanClose();
    else if (typeof window.print === 'function') window.print();
    else flNote('This browser cannot print from the page.');
  });
  document.body.appendChild(e);
  document.body.classList.add('fl-plan-open');
  e.scrollTop = 0;
}
document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && document.getElementById('flPlan')) flPlanClose(); });
