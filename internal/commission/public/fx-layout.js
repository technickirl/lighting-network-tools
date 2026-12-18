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
let flHidePlaced = load('fxLayout.hidePlaced', false) === true;
let flIdentify = load('fxLayout.identify', true) !== false;
let flRoute = load('fxLayout.route', false) === true;
let flBusy = '';             // what is being saved or sent, '' when nothing
let flIdentOn = null;        // the fixture this page has identifying: { key, url }
let flDrag = null, flBox = null, flHtml = null;

function flNote(t) { flEls.note.textContent = '› ' + t; }
async function flCall(url, method = 'GET', body) {
  const r = await fetch(url, method === 'GET' ? undefined : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.ok === false) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}
function flTake(d) {
  flLayouts = d.layouts || []; flPlaced = d.placed || {}; flCols = d.cols || 200; flRows = d.rows || 200;
  if (!flLayouts.some(l => l.id === flId)) { flId = flLayouts.length ? flLayouts[0].id : ''; save('fxLayout.id', flId); }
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
  } catch (e) { flNote('Not saved: ' + e.message); flBusy = ''; return false; }
  finally { renderFxLayout(true); }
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
  if (x.f.overlaps && x.f.overlaps.length) why.push('it shares channels with another fixture');
  if (x.f.pastEnd) why.push('it runs past channel 512');
  if (st && st.state === 'warn') why.push(st.text);
  return why.length ? { state: 'warn', text: `${flName(x)}: ${why.join(', ')}`, x } : { state: 'ok', text: `${flName(x)} is on this address`, x };
}

// ── Identify: one fixture at a time, sent one after another ─────────────────
let flIdentQueue = Promise.resolve();
function flIdent(x) {
  const want = x ? { key: x.key, url: x.url, x } : null;
  flIdentQueue = flIdentQueue.then(async () => {
    const was = flIdentOn;
    if (was && (!want || was.key !== want.key)) {
      flIdentOn = null;
      try { flReplace(was.x, (await flCall(was.url, 'POST', { identify: false })).fixture); } catch (e) { flNote(`Identify could not be turned off on ${flName(was.x)}: ${e.message}`); }
    }
    if (want && (!was || was.key !== want.key)) {
      try { const d = await flCall(want.url, 'POST', { identify: true }); if (!d.dryRun) { flReplace(want.x, d.fixture); flIdentOn = want; } }
      catch (e) { flNote(`Identify not sent to ${flName(want.x)}: ${e.message}`); }
    }
    renderFxLayout();
  });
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
  try { flTake(await flCall('/api/fixture-layouts/place', 'POST', { universe: s.universe, address: s.address, uid: '' })); flNote(`Universe ${s.universe}, address ${s.address} is empty again. Nothing was sent to the fixture.`); }
  catch (e) { flNote('Not unlinked: ' + e.message); }
  flSqPick = '';
  renderFxLayout(true);
}
// Link fixtures already on the right address: an empty square takes the one fixture read on its universe and address.
async function flLinkMatching() {
  const l = flLayout(), all = flFixtures();
  if (!l || flBusy) return;
  const placed = new Set(Object.values(flPlaced));
  flBusy = 'Linking…'; renderFxLayout(true);
  let n = 0;
  try {
    for (const s of l.squares) {
      if (flPlaced[flSqKey(s)]) continue;
      const hit = all.filter(x => x.universe === s.universe && x.f.start === s.address && !placed.has(x.f.uid));
      if (hit.length !== 1) continue;
      flTake(await flCall('/api/fixture-layouts/place', 'POST', { universe: s.universe, address: s.address, uid: hit[0].f.uid }));
      placed.add(hit[0].f.uid); n++;
    }
    flNote(`Linked ${n} fixture${n === 1 ? '' : 's'} already on a square's universe and address. Nothing was sent.`);
  } catch (e) { flNote(`Linked ${n}, then stopped: ${e.message}`); }
  flBusy = ''; renderFxLayout(true);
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
  const shown = all.filter(x => (!flFilter || x.universe === flFilter) && !(flHidePlaced && where.has(x.f.uid)));
  const chip = (u, label) => `<button type="button" class="sel-chip${flFilter === u ? ' on' : ''}" data-fl-act="filter" data-u="${u}">${label}</button>`;
  const cards = shown.map(x => {
    const at = where.get(x.f.uid), want = flWant[flModelKey(x.f)] || 0, wrong = want && x.f.personality !== want;
    const cls = ['fl-card', at ? 'placed' : '', wrong ? 'wrong' : '', flPick === x.key ? 'picked' : '', x.f.identify ? 'ident' : ''].filter(Boolean).join(' ');
    return `<div class="${cls}" data-fl-card="${esc(x.key)}" title="${esc(`${x.f.manufacturer || ''} ${x.f.model || ''} · UID ${x.f.uid} · ${x.n.name} port ${x.p.port}${at ? ` · placed on universe ${at.replace('.', ', address ')}` : ''}${wrong ? ` · not in the Mode on drop mode` : ''} · tap, then tap its square; or drag it there`)}">
      <b>${x.universe || '?'} · ${x.f.start ?? '—'}</b><span>${esc(flName(x))}</span>
      <small>${esc(x.f.model || '')}${x.f.personalityName ? ' · ' + esc(x.f.personalityName) : x.f.personality ? ` · mode ${x.f.personality}` : ''}</small>
      <small class="fl-card-at">${at ? '✓ ' + esc(at) : 'not placed'}</small></div>`;
  }).join('');
  return `<div class="fl-side"><div class="fl-side-head">${all.length} fixture${all.length === 1 ? '' : 's'} read · ${all.filter(x => where.has(x.f.uid)).length} placed</div>
    <div class="fl-filter">${chip(0, 'All')}${unis.map(u => chip(u, 'U' + (u || '?'))).join('')}
      <button type="button" class="sel-chip${flHidePlaced ? ' on' : ''}" data-fl-act="hide-placed" title="Leave the placed fixtures out of this list">${flHidePlaced ? '☑' : '☐'} Hide placed</button></div>
    <div class="fl-cards">${cards || `<div class="fx-note">${all.length ? 'None to show: every fixture here is placed, or on another universe.' : 'No fixtures read yet. Press Read fixtures; a port needs RDM on (Fixtures › By universe, or the node\'s RDM tab).'}</div>`}</div></div>`;
}

function flGrid(l, byUid) {
  const unis = [...new Set(l.squares.map(s => s.universe))].sort((a, b) => a - b);
  const cols = Math.min(flCols, Math.max(12, ...l.squares.map(s => s.x + (flEdit ? 4 : 2)))), rows = Math.min(flRows, Math.max(6, ...l.squares.map(s => s.y + (flEdit ? 4 : 2))));
  const picked = flPick && flFixtures().find(x => x.key === flPick);
  const sq = l.squares.map(s => {
    const k = flSqKey(s), st = flEdit ? { state: 'plan', text: '' } : flSquareState(s, byUid), sel = flEdit && flSel.indexOf(`${s.x},${s.y}`) + 1;
    const cls = ['fl-sq', st.state, sel ? 'sel' : '', flSqPick === k ? 'picked' : '', st.x && st.x.f.identify ? 'ident' : '', !flEdit && picked && !flPlaced[k] ? 'target' : ''].filter(Boolean).join(' ');
    const sub = st.x ? flName(st.x) : s.label || (flPlaced[k] && !flEdit ? flPlaced[k] : s.footprint ? s.footprint + ' ch' : '');
    const title = `Universe ${s.universe}, address ${s.address}${s.footprint ? `, ${s.footprint} channels` : ''}${s.label ? ' · ' + s.label : ''}${st.text ? ' · ' + st.text : ''}${flEdit ? ' · tap to select, drag to move' : picked ? ` · tap to put ${flName(picked)} here` : flPlaced[k] ? ' · tap to identify its fixture' : ' · tap a fixture card, then here'}`;
    return `<div class="${cls}" data-fl-sq="${esc(k)}" data-x="${s.x}" data-y="${s.y}" style="left:${s.x * FL_CELL}px;top:${s.y * FL_CELL}px" title="${esc(title)}">
      <span class="fl-u" style="color:${flColour(s.universe, unis)}">U${s.universe}</span>${sel ? `<span class="fl-n">${sel}</span>` : ''}
      <b>${s.address}</b><span class="fl-sub">${esc(sub)}</span>${st.state === 'busy' ? '<i class="spin">…</i>' : ''}</div>`;
  }).join('');
  let route = '';
  if (flRoute) {
    const lines = unis.map(u => {
      const seq = l.squares.filter(s => s.universe === u).sort((a, b) => a.address - b.address);
      if (seq.length < 2) return '';
      const pt = s => [s.x * FL_CELL + FL_CELL / 2, s.y * FL_CELL + FL_CELL / 2], [sx, sy] = pt(seq[0]), [ex, ey] = pt(seq[seq.length - 1]), c = flColour(u, unis);
      return `<g stroke="${c}" fill="${c}"><polyline points="${seq.map(s => pt(s).join(',')).join(' ')}"/><circle cx="${sx}" cy="${sy}" r="6"/><rect x="${ex - 5}" y="${ey - 5}" width="10" height="10"/></g>`;
    }).join('');
    route = `<svg class="fl-route" width="${cols * FL_CELL}" height="${rows * FL_CELL}">${lines}</svg>`;
  }
  return `<div class="fl-scroll"><div class="fl-grid${flEdit ? ' editing' : ''}" style="width:${cols * FL_CELL}px;height:${rows * FL_CELL}px;background-size:${FL_CELL}px ${FL_CELL}px">${route}${sq}</div></div>`;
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
function flGridPlan(l, f) {
  let bad = flFormCheck(f);
  const cols = Number(f.cols), rows = Number(f.rows);
  if (!bad && !(Number.isInteger(cols) && cols >= 1 && cols <= flCols && Number.isInteger(rows) && rows >= 1 && rows <= flRows)) bad = `Columns and rows: 1 to ${flCols}`;
  if (!bad && !Number(f.footprint)) bad = 'Say how many channels each fixture takes';
  if (bad) return { bad };
  // Under everything on the layout, with one empty row between.
  const top = l.squares.length ? Math.max(...l.squares.map(s => s.y)) + 2 : 0;
  if (top + rows > flRows) return { bad: 'There is no room under the squares already on the layout' };
  const cells = [];
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) cells.push({ x, y: top + y });
  const squares = flNumber(flOrder(cells, f.order, f.corner), f);
  return { squares };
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
      <span id="fl-form-plan">${flImportText(f)}</span>${go('IMPORT', flImportPlan(f).bad)}`;
  else {
    const grid = f.kind === 'grid', p = grid ? flGridPlan(l, f) : flRenumberPlan(l, f);
    h = `<b>${grid ? 'Grid' : `Renumber ${flSel.length} selected`}</b>
      ${grid ? `<label>${flNum('cols', f.cols, 1, flCols)} across</label><label>${flNum('rows', f.rows, 1, flRows)} down</label>` : ''}
      <label>from universe ${flNum('universe', f.universe, 1, 63999)}</label><label>address ${flNum('address', f.address, 1, 512)}</label>
      <label title="${grid ? 'The channels each fixture takes' : 'Empty: each square keeps its own channel count'}">${flNum('footprint', f.footprint, 1, 512, grid ? '' : 'placeholder="keep"')} ch each</label>
      ${flPickOne('order', grid ? FL_ORDERS : [['selected', 'As selected'], ...FL_ORDERS], f.order)}${f.order === 'selected' ? '' : flPickOne('corner', FL_CORNERS, f.corner)}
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
  const reading = typeof fixturesReading !== 'undefined' && fixturesReading, bz = flBusy ? `disabled title="${esc(flBusy)}"` : '';
  flEls.status.textContent = l ? `— ${l.squares.length} square${l.squares.length === 1 ? '' : 's'}, ${l.squares.filter(s => flPlaced[flSqKey(s)]).length} placed` : '';
  const tabs = `<div class="fl-tabs">${flLayouts.map(o => `<button class="uni-chip${o.id === flId ? ' active' : ''}" data-fl-layout="${esc(o.id)}">${esc(o.name)} <small>${o.squares.length}</small></button>`).join('')}
    <button class="btn btn-small" data-fl-act="new" ${bz} title="Start a new, empty layout">＋ NEW</button>
    <button class="btn btn-small" data-fl-act="import" ${bz} title="Make a layout from a grandMA2 layout: on the console, Export Layout 1 &quot;name&quot;, and pick the XML from its importexport folder">⇧ IMPORT grandMA2…</button>
    ${l ? `<button class="btn btn-small" data-fl-act="rename" ${bz}>RENAME…</button><button class="btn btn-small btn-danger" data-fl-act="delete" ${bz} title="Delete this layout (asks first)">DELETE…</button>` : ''}</div>`;
  let body = '';
  if (!l) body = `${flFormHtml(l)}<div class="empty-state">No layout yet. <strong>＋ NEW</strong> starts one to draw here; <strong>IMPORT grandMA2…</strong> takes one from the console.</div>`;
  else if (flEdit) {
    const n = flSel.length;
    body = `<div class="fl-bar"><button class="btn btn-small btn-primary" data-fl-act="edit" title="Back to placing fixtures">✓ DONE EDITING</button>
      <button class="btn btn-small" data-fl-act="grid" ${bz} title="Add rows × columns of squares, numbered in the order the cable runs">▦ GRID…</button>
      <button class="btn btn-small" data-fl-act="renumber" ${bz || (n ? 'title="Give the selected squares new universes and addresses, in the order selected or by where they are"' : 'disabled title="Select squares first"')}># RENUMBER ${n}…</button>
      <button class="btn btn-small btn-danger" data-fl-act="del-sq" ${bz || (n ? 'title="Delete the selected squares at once. Nothing is sent to any fixture."' : 'disabled title="Select squares first"')}>DELETE ${n}</button>
      <button type="button" class="sel-chip" data-fl-act="sel-all" ${l.squares.length ? '' : 'disabled'}>${n && n === l.squares.length ? '☑' : '☐'} All</button>
      <span class="fl-next muted" title="A tap on an empty cell adds one square with this universe, address and channel count, and the address moves on">Tap an empty cell to add: U ${flNum('next-universe', flNext.universe, 1, 63999)} A ${flNum('next-address', flNext.address, 1, 512)} ${flNum('next-footprint', flNext.footprint, 1, 512)} ch</span>
      <button type="button" class="sel-chip${flRoute ? ' on' : ''}" data-fl-act="route">${flRoute ? '☑' : '☐'} ROUTING</button></div>
      ${flFormHtml(l)}${flGrid(l, byUid)}`;
  } else {
    const sqp = flSqPick && l.squares.find(s => flSqKey(s) === flSqPick), st = sqp && flSquareState(sqp, byUid);
    const picked = flPick && all.find(x => x.key === flPick);
    const free = l.squares.filter(s => !flPlaced[flSqKey(s)]), placedUids = new Set(Object.values(flPlaced));
    const matching = free.filter(s => all.filter(x => x.universe === s.universe && x.f.start === s.address && !placedUids.has(x.f.uid)).length === 1).length;
    body = `<div class="fl-bar">
      <button class="btn btn-small" data-fl-act="read" ${reading ? 'disabled title="Reading…"' : bz || 'title="Ask every node for the fixtures on its ports with RDM on (changes nothing)"'}>${reading ? 'Reading…' : '⟳ Read fixtures'}</button>
      <button class="btn btn-small" data-fl-act="edit" ${bz} title="Add, move, renumber and delete squares">✎ EDIT LAYOUT</button>
      <button class="btn btn-small" data-fl-act="link" ${bz || (matching ? `title="Mark the ${matching} fixture${matching === 1 ? '' : 's'} already on an empty square's universe and address as placed there. Nothing is sent."` : 'disabled title="No unplaced fixture is already on an empty square\'s address"')}>LINK MATCHING ${matching}</button>
      <button type="button" class="sel-chip${flIdentify ? ' on' : ''}" data-fl-act="identify" title="A picked card, and a placed square you tap, identifies its fixture">${flIdentify ? '☑' : '☐'} IDENTIFY ON SELECT</button>
      <button type="button" class="sel-chip${flRoute ? ' on' : ''}" data-fl-act="route" title="Draw each universe's DMX cable through its squares in address order, from ● to ■">${flRoute ? '☑' : '☐'} ROUTING</button>
      <button class="btn btn-small" data-fl-act="plan" ${l.squares.length ? 'title="Show this layout as a plan to print or save as a PDF: the drawing, and a table of every square"' : 'disabled title="This layout has no squares yet"'}>⎙ PRINT PLAN</button></div>
      ${flModeBar(all)}${flFormHtml(l)}
      ${picked ? `<div class="banner info fl-placing">Placing <b>${esc(flName(picked))}</b> (universe ${picked.universe || '?'}, address ${picked.f.start ?? '—'}): tap the square where it hangs. <button class="btn btn-small" data-fl-act="unpick">Cancel</button></div>` : ''}
      ${sqp && st ? `<div class="fl-sqinfo"><b>U${sqp.universe} · ${sqp.address}</b> <span class="${st.state === 'ok' ? 'fl-ok' : st.state === 'empty' || st.state === 'away' ? 'muted' : 'fx-warn'}">${esc(st.text)}</span>
        <button class="btn btn-small" data-fl-act="resend" ${bz || (st.x ? 'title="Send this square\'s address (and the Mode on drop mode) to the fixture again"' : 'disabled title="The fixture placed here was not found by this read"')}>SEND AGAIN</button>
        <button class="btn btn-small" data-fl-act="unlink" ${bz} title="Take the fixture off this square at once. Nothing is sent to it.">UNLINK</button></div>` : ''}
      <div class="fl-work">${flCards(all, byUid, l)}${l.squares.length ? flGrid(l, byUid) : '<div class="empty-state">This layout has no squares yet. Press <strong>EDIT LAYOUT</strong>, then <strong>GRID…</strong>.</div>'}</div>`;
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
    if (!Number.isNaN(id)) cells.push({ id, x: cx, y: cy, w: size('size_w'), h: size('size_h') });
  }
  if (!cells.length) throw new Error('no fixtures were found in it. On the console use Export Layout <number> "<name>" and pick the XML from the importexport folder');
  const spots = new Map();
  for (const c of cells) { const k = `${c.x},${c.y}`; if (!spots.has(k)) spots.set(k, new Set()); spots.get(k).add(c.id); }
  const by = new Map();
  for (const c of cells) { if (!by.has(c.id)) by.set(c.id, []); by.get(c.id).push(c); }
  const tiles = [...by].map(([id, list]) => {
    const own = list.filter(c => spots.get(`${c.x},${c.y}`).size === 1), use = own.length ? own : list.slice(0, 1);
    const l = Math.min(...use.map(c => c.x - c.w / 2)), r = Math.max(...use.map(c => c.x + c.w / 2)), t = Math.min(...use.map(c => c.y - c.h / 2)), b = Math.max(...use.map(c => c.y + c.h / 2));
    return { id, x: (l + r) / 2, y: (t + b) / 2, w: r - l, h: b - t };
  });
  let name = '';
  for (const el of doc.getElementsByTagName('*')) if (/layout|^group$/i.test(el.localName) && (el.getAttribute('name') || '').trim()) { name = el.getAttribute('name').trim(); break; }
  return { tiles, name };
}
function flImportPlan(f) {
  const mult = Number(f.mult);
  if (!Number.isInteger(mult) || mult < 513 || mult > 100000) return { bad: 'The multiplier is a whole number above 512' };
  // One cell of the grid is the smaller of a fixture's own size and the smallest step between two, so gaps on the console stay gaps here.
  const step = (vals, sizes) => { const s = [...new Set(vals)].sort((a, b) => a - b); let m = Math.min(...sizes); for (let i = 1; i < s.length; i++) m = Math.min(m, s[i] - s[i - 1]); return m < 0.01 ? 1 : m; };
  const sx = step(f.tiles.map(t => t.x), f.tiles.map(t => t.w)), sy = step(f.tiles.map(t => t.y), f.tiles.map(t => t.h)), x0 = Math.min(...f.tiles.map(t => t.x)), y0 = Math.min(...f.tiles.map(t => t.y));
  const squares = [], taken = new Set(), addrs = new Set();
  let skipped = 0;
  for (const t of [...f.tiles].sort((a, b) => a.id - b.id)) {
    const universe = Math.floor(t.id / mult), address = t.id % mult;
    let x = Math.round((t.x - x0) / sx);
    const y = Math.round((t.y - y0) / sy);
    while (taken.has(`${x},${y}`)) x++;
    if (universe < 1 || universe > 63999 || address < 1 || address > 512 || addrs.has(t.id) || x >= flCols || y >= flRows) { skipped++; continue; }
    taken.add(`${x},${y}`); addrs.add(t.id);
    squares.push({ x, y, universe, address, footprint: 0, label: '' });
  }
  if (!squares.length) return { bad: 'No fixture number gives a universe and an address from 1 to 512 with that multiplier', skipped };
  return { squares, skipped };
}
function flImportText(f) {
  const p = flImportPlan(f);
  if (p.bad) return `<span class="fx-warn">${esc(p.bad)}</span>`;
  const us = [...new Set(p.squares.map(s => s.universe))].sort((a, b) => a - b);
  return `<span class="muted">${p.squares.length} fixtures on universe${us.length === 1 ? '' : 's'} ${us.length > 6 ? `${us[0]} to ${us[us.length - 1]}` : us.join(', ')}${p.skipped ? ` · ${p.skipped} left out (no address from 1 to 512, or off the grid)` : ''}</span>`;
}
flEls.file.addEventListener('change', async () => {
  const file = flEls.file.files[0];
  flEls.file.value = '';
  if (!file) return;
  try {
    const { tiles, name } = flParseMa2(await file.text());
    flForm = { kind: 'import', file: file.name, name: (name || file.name.replace(/\.xml$/i, '')).slice(0, 60), mult: 1000, tiles };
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
  else if (f.kind === 'delete') {
    flBusy = 'Deleting…';
    try { flTake(await flCall('/api/fixture-layouts/delete', 'POST', { id: l.id })); flNote(`Deleted the layout “${l.name}”.`); ok = true; flEdit = false; } catch (e) { flNote('Not deleted: ' + e.message); }
    flBusy = '';
  } else if (f.kind === 'grid') { const p = flGridPlan(l, f); if (p.bad) return; ok = await flSave({ ...l, squares: [...l.squares, ...p.squares.map(s => ({ ...s, label: '' }))] }, `Added ${p.squares.length} squares.`); }
  else if (f.kind === 'renumber') {
    const p = flRenumberPlan(l, f);
    if (p.bad) return;
    const by = new Map(p.squares.map(s => [`${s.x},${s.y}`, s]));
    ok = await flSave({ ...l, squares: l.squares.map(s => by.get(`${s.x},${s.y}`) || s) }, `Renumbered ${p.squares.length} squares. A fixture placed on an old address stays with that address.`);
  }
  if (ok) flForm = null;
  renderFxLayout(true);
}

// ── Taps, forms ─────────────────────────────────────────────────────────────
flEls.body.addEventListener('click', ev => {
  const tab = ev.target.closest('[data-fl-layout]');
  if (tab) { flId = tab.dataset.flLayout; save('fxLayout.id', flId); flSel = []; flSqPick = ''; flForm = null; renderFxLayout(true); return; }
  const b = ev.target.closest('[data-fl-act]');
  if (b) {
    if (b.disabled) return;
    const act = b.dataset.flAct, l = flLayout();
    if (act === 'new') flForm = { kind: 'new', name: '' };
    else if (act === 'rename') flForm = { kind: 'rename', name: l.name };
    else if (act === 'delete') flForm = { kind: 'delete' };
    else if (act === 'import') { flEls.file.click(); return; }
    else if (act === 'form-cancel') flForm = null;
    else if (act === 'form-go') { flFormGo(); return; }
    else if (act === 'edit') { flEdit = !flEdit; flSel = []; flForm = null; flSqPick = ''; if (flPick) { flPick = ''; flIdent(null); } }
    else if (act === 'grid') flForm = { kind: 'grid', cols: 8, rows: 2, universe: flNext.universe, address: flNext.address, footprint: flNext.footprint, order: 'snake-rows', corner: 'tl' };
    else if (act === 'renumber') flForm = { kind: 'renumber', universe: flNext.universe, address: flNext.address, footprint: '', order: 'selected', corner: 'tl' };
    else if (act === 'del-sq') { const gone = new Set(flSel); flSel = []; flSave({ ...l, squares: l.squares.filter(s => !gone.has(`${s.x},${s.y}`)) }, `Deleted ${gone.size} square${gone.size === 1 ? '' : 's'}.`); return; }
    else if (act === 'sel-all') flSel = flSel.length === l.squares.length ? [] : flOrder(l.squares, 'rows', 'tl').map(s => `${s.x},${s.y}`);
    else if (act === 'route') { flRoute = !flRoute; save('fxLayout.route', flRoute); }
    else if (act === 'plan') { flPlanOpen(); return; }
    else if (act === 'identify') { flIdentify = !flIdentify; save('fxLayout.identify', flIdentify); if (!flIdentify) flIdent(null); }
    else if (act === 'hide-placed') { flHidePlaced = !flHidePlaced; save('fxLayout.hidePlaced', flHidePlaced); }
    else if (act === 'filter') flFilter = Number(b.dataset.u);
    else if (act === 'read') { readAllFixtures().then(() => renderFxLayout(true)); }
    else if (act === 'link') { flLinkMatching(); return; }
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
  if (t.dataset.flIn && flForm && t.tagName === 'SELECT') { flForm[t.dataset.flIn] = t.value; renderFxLayout(true); }
});
// Typing in a form updates what it would do in place: a redraw would take the field from under the cursor.
flEls.body.addEventListener('input', ev => {
  const k = ev.target.dataset.flIn;
  if (!k) return;
  if (k.startsWith('next-')) { flNext[k.slice(5)] = Number(ev.target.value) || 1; save('fxLayout.next', flNext); return; }
  if (!flForm) return;
  flForm[k] = ev.target.value;
  const l = flLayout(), slot = document.getElementById('fl-form-plan'), go = document.getElementById('fl-form-go');
  const p = flForm.kind === 'grid' ? flGridPlan(l, flForm) : flForm.kind === 'renumber' ? flRenumberPlan(l, flForm) : flForm.kind === 'import' ? flImportPlan(flForm) : null;
  if (p && slot) slot.innerHTML = flForm.kind === 'import' ? flImportText(flForm) : flPlanText(p);
  if (p && go) { go.disabled = !!p.bad; go.title = p.bad || ''; }
});
flEls.body.addEventListener('keydown', ev => { if (ev.key === 'Enter' && ev.target.dataset.flIn && flForm) { ev.preventDefault(); flFormGo(); } });

// ── Pointer: card taps and drags; in edit mode square taps, moves, the mouse box and new squares ──
function flGridEl() { return flEls.body.querySelector('.fl-grid'); }
function flCellAt(ev) {
  const g = flGridEl();
  if (!g) return null;
  const r = g.getBoundingClientRect(), x = Math.floor((ev.clientX - r.left) / FL_CELL), y = Math.floor((ev.clientY - r.top) / FL_CELL);
  return ev.clientX >= r.left && ev.clientY >= r.top && ev.clientX < r.right && ev.clientY < r.bottom && x < flCols && y < flRows ? { x, y } : null;
}
function flMovePlan(d) {
  const l = flLayout();
  if (!l || !d.cell) return null;
  const dx = d.cell.x - d.from.x, dy = d.cell.y - d.from.y, moving = new Set(d.keys);
  const stay = new Set(l.squares.filter(s => !moving.has(`${s.x},${s.y}`)).map(s => `${s.x},${s.y}`));
  const squares = [];
  for (const s of l.squares) {
    if (!moving.has(`${s.x},${s.y}`)) { squares.push(s); continue; }
    const x = s.x + dx, y = s.y + dy;
    if (x < 0 || y < 0 || x >= flCols || y >= flRows || stay.has(`${x},${y}`)) return null;
    squares.push({ ...s, x, y });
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
  if (!g || !d.cell) return;
  const plan = flMovePlan(d), l = flLayout();
  for (const k of d.keys) {
    const [x, y] = k.split(',').map(Number), e = document.createElement('div');
    e.className = 'fl-ghost' + (plan ? '' : ' bad');
    e.style.left = (x + d.cell.x - d.from.x) * FL_CELL + 'px'; e.style.top = (y + d.cell.y - d.from.y) * FL_CELL + 'px';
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
  const sq = ev.target.closest('[data-fl-sq]');
  if (sq) {
    const key = `${sq.dataset.x},${sq.dataset.y}`;
    flDrag = { sq: key, id: ev.pointerId, x0: ev.clientX, y0: ev.clientY, moved: false, from: { x: +sq.dataset.x, y: +sq.dataset.y }, keys: flSel.includes(key) ? [...flSel] : [key], cell: null };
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
    e.style.left = Math.min(b.x0, b.x1) - r.left + 'px'; e.style.top = Math.min(b.y0, b.y1) - r.top + 'px';
    e.style.width = Math.abs(b.x1 - b.x0) + 'px'; e.style.height = Math.abs(b.y1 - b.y0) + 'px';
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
      const hit = flOrder(l.squares.filter(s => s.x * FL_CELL < x1 && (s.x + 1) * FL_CELL > x0 && s.y * FL_CELL < y1 && (s.y + 1) * FL_CELL > y0), 'rows', 'tl').map(s => `${s.x},${s.y}`);
      flSel = b.add ? [...flSel, ...hit.filter(k => !flSel.includes(k))] : hit;
      renderFxLayout(true);
    } else if (!far && b.cell && !l.squares.some(s => s.x === b.cell.x && s.y === b.cell.y)) {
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
  const C = 100, x0 = Math.min(...l.squares.map(s => s.x)), y0 = Math.min(...l.squares.map(s => s.y));
  const w = (Math.max(...l.squares.map(s => s.x)) - x0 + 1) * C, h = (Math.max(...l.squares.map(s => s.y)) - y0 + 1) * C;
  const cut = (t, n) => t.length > n ? t.slice(0, n - 1) + '…' : t;
  const rows = [...l.squares].sort((a, b) => a.universe - b.universe || a.address - b.address).map(s => {
    const uid = flPlaced[flSqKey(s)] || '', st = flSquareState(s, byUid), x = st.x;
    return { s, uid, x, state: st.state, name: x ? flName(x) : '', text: st.state === 'ok' ? 'On address' : st.state === 'empty' ? '' : st.state === 'away' ? 'Placed, not in this read' : st.text };
  });
  const sq = rows.map(({ s, x, uid }) => {
    const px = (s.x - x0) * C, py = (s.y - y0) * C, c = col(s.universe);
    return `<g><rect x="${px + 5}" y="${py + 5}" width="${C - 10}" height="${C - 10}" rx="6" fill="${uid ? '#eef6ee' : '#fff'}" fill-opacity=".85" stroke="${c}" stroke-width="${uid ? 3 : 1.5}"/>
      <text x="${px + 11}" y="${py + 23}" font-size="14" font-weight="700" fill="${c}">U${s.universe}</text>
      <text x="${px + C / 2}" y="${py + 58}" font-size="30" font-weight="700" text-anchor="middle" fill="#111">${s.address}</text>
      <text x="${px + C / 2}" y="${py + 80}" font-size="11" text-anchor="middle" fill="#444">${esc(cut(x ? flName(x) : s.label || (s.footprint ? s.footprint + ' ch' : ''), 15))}</text></g>`;
  }).join('');
  const route = !flRoute ? '' : unis.map(u => {
    const seq = l.squares.filter(s => s.universe === u).sort((a, b) => a.address - b.address);
    if (seq.length < 2) return '';
    const pt = s => [(s.x - x0) * C + C / 2, (s.y - y0) * C + C / 2];
    return `<polyline points="${seq.map(s => pt(s).join(',')).join(' ')}" fill="none" stroke="${col(u)}" stroke-opacity=".55" stroke-width="5" stroke-linejoin="round"/>`;
  }).join('');
  const ends = !flRoute ? '' : unis.map(u => {
    const seq = l.squares.filter(s => s.universe === u).sort((a, b) => a.address - b.address);
    if (seq.length < 2) return '';
    const at = s => [(s.x - x0) * C + C - 18, (s.y - y0) * C + 18], [sx, sy] = at(seq[0]), [ex, ey] = at(seq[seq.length - 1]);
    return `<g fill="${col(u)}"><circle cx="${sx}" cy="${sy}" r="6"/><rect x="${ex - 5}" y="${ey - 5}" width="10" height="10"/></g>`;
  }).join('');
  const placed = rows.filter(r => r.uid).length;
  const legend = unis.map(u => { const n = l.squares.filter(s => s.universe === u); return `<span><i style="background:${col(u)}"></i>Universe ${u}: ${n.length} fixture${n.length === 1 ? '' : 's'}, to channel ${Math.max(...n.map(s => s.address + Math.max(s.footprint, 1) - 1))}</span>`; }).join('');
  const table = rows.map(({ s, x, uid, name, text, state }) => `<tr><td style="color:${col(s.universe)}"><b>${s.universe}</b></td><td><b>${s.address}</b></td>
    <td>${s.footprint ? `${s.address}–${s.address + s.footprint - 1}` : ''}</td><td>${s.footprint || ''}</td><td>${esc(s.label || '')}</td>
    <td>${esc(name)}</td><td>${esc(x ? x.f.model || '' : '')}</td><td>${esc(x ? x.f.personalityName || (x.f.personality ? 'mode ' + x.f.personality : '') : '')}</td>
    <td class="mono">${esc(uid)}</td><td class="${state === 'ok' ? 'ok' : ''}">${esc(text)}</td></tr>`).join('');
  const when = new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return `<div class="fl-plan-bar"><button class="btn btn-primary" data-fl-plan="print" title="Opens the print dialog: choose Save as PDF there for a file">⎙ PRINT / SAVE AS PDF</button><button class="btn" data-fl-plan="close">✕ CLOSE</button>
      <span>Landscape paper suits most layouts. The plan shows fixtures as of the last Read fixtures.</span></div>
    <div class="fl-plan-sheet"><div class="fl-plan-head"><h1>${esc(l.name)}</h1><div>${l.squares.length} fixture position${l.squares.length === 1 ? '' : 's'} · ${placed} placed · ${esc(when)} · Lighting Network Tools</div></div>
    <div class="fl-plan-legend">${legend}${flRoute ? '<span>● first address on a universe, ■ last</span>' : ''}</div>
    <svg class="fl-plan-svg" viewBox="0 0 ${w} ${h}" style="max-width:${w * 1.1}px" font-family="Helvetica, Arial, sans-serif">${route}${sq}${ends}</svg>
    <table><thead><tr><th>Universe</th><th>Address</th><th>Channels</th><th>Ch</th><th>Label</th><th>Fixture</th><th>Model</th><th>Mode</th><th>RDM UID</th><th>Status</th></tr></thead><tbody>${table}</tbody></table></div>`;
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
