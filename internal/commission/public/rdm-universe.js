'use strict';
// By universe (under Fixtures): pick a DMX universe and see every node port that
// outputs it, turn RDM on for all of them at once, and read their fixtures into
// one list for the universe. It goes through the same node configure API as the
// Fixtures view and a node's RDM tab (/api/node/<ip>/rdm..., /api/artnode/<ip>/rdm...),
// so the server's guards apply: no RDM switch on a node a job has, nor on another
// maker's node (turned on at the node itself).
//
// A port's universe is what feeds it, as the node names it ("sACN U5", "Art-Net 5"),
// since the node's own RDM universe is only reliable once RDM is on. Another maker's
// node gives only its Art-Net port-address, so its ports go under Art-Net.
//
// The fixtures show as tiles (or a table), as on a node's RDM tab: tap a tile to
// identify, double-tap for the fixture page, tap an address for the keypad.
//
// Turning RDM on resets a port's frame counters, and the node's search of the line
// can make older fixtures flicker. The page remembers the ports it turned on (for
// this browser tab) and Turn back off switches off those, and only those. RDM off
// for all switches off every port on the universe that has it on, whoever turned it on.

const ruEls = {
  view: $('rdmUniView'), status: $('rdmUniStatus'), read: $('btnRdmUniRead'), chips: $('rdmUniChips'),
  body: $('rdmUniBody'), note: $('rdmUniNote'),
};

let ruNodes = [];          // { id, ip, name, art, maker, ports, error, skipped }
let ruReading = false;     // reading every node's ports
let ruPick = load('rdmUni.pick', '');   // the universe key picked: 'sacn:5' or 'artnet:5'
let ruRun = '';            // what a running action is doing, '' when none
const ruPort = {};         // `${nodeId}|${port}` → { busy, read: { fixtures, error }, note }
let ruTurnedOn = new Set();
try { ruTurnedOn = new Set(JSON.parse(sessionStorage.getItem('rdmUni.turnedOn') || '[]')); } catch {}
function ruSaveTurnedOn() { try { sessionStorage.setItem('rdmUni.turnedOn', JSON.stringify([...ruTurnedOn])); } catch {} }

const ruKeyOf = (n, p) => `${n.id}|${p.port}`;
function ruSlot(n, p) { return ruPort[ruKeyOf(n, p)] || (ruPort[ruKeyOf(n, p)] = {}); }

// ruUniverse is the universe a port outputs: { key, kind, n, label }, or null when
// nothing feeds it (an output with no input, or an input port).
function ruUniverse(n, p) {
  if (p.ioType && p.ioType !== 'output') return null;
  if (n.art) return p.universe >= 0 ? { key: 'artnet:' + p.universe, kind: 'artnet', n: p.universe, label: `Art-Net ${p.universe}` } : null;
  let m = /^sACN U(\d+)/.exec(p.source || '');
  if (m) return { key: 'sacn:' + m[1], kind: 'sacn', n: +m[1], label: `sACN ${m[1]}` };
  m = /^Art-Net U?(\d+)/.exec(p.source || '');
  if (m) return { key: 'artnet:' + m[1], kind: 'artnet', n: +m[1], label: `Art-Net ${m[1]}` };
  return null;
}

async function ruCall(url, method = 'GET', body) {
  const r = await fetch(url, method === 'GET' ? undefined : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.ok === false) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

// Reads which ports every node has and what feeds them. GETs only.
async function ruReadPorts() {
  if (ruBusy()) return;
  ruReading = true;
  ruNodes = fixtureNodeList().map(d => ({ id: d.id, ip: d.ip, name: d.name || d.serial || d.ip, art: !!d.art, maker: d.maker, ports: [], error: fixtureWhyNot(d), skipped: !!fixtureWhyNot(d) }));
  renderRdmUni();
  const queue = ruNodes.filter(n => !n.skipped);
  let done = 0;
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (queue.length) {
      const n = queue.shift();
      try { n.ports = (await ruCall(`${fxBase(n)}/rdm`)).ports || []; n.error = ''; }
      catch (e) { n.error = e.message; }
      ruStatus(`— reading ${++done} of ${ruNodes.filter(x => !x.skipped).length} nodes…`);
      renderRdmUni();
    }
  }));
  ruReading = false;
  if (!ruPick || !ruUniverses().some(u => u.key === ruPick)) ruPick = (ruUniverses()[0] || {}).key || '';
  renderRdmUni();
}

function ruStatus(t) { ruEls.status.textContent = t; }

// Every universe some port outputs, with its ports.
function ruUniverses() {
  const by = new Map();
  for (const n of ruNodes) for (const p of n.ports) {
    const u = ruUniverse(n, p);
    if (!u) continue;
    if (!by.has(u.key)) by.set(u.key, { ...u, ports: [] });
    by.get(u.key).ports.push({ n, p });
  }
  return [...by.values()].sort((a, b) => a.kind.localeCompare(b.kind) * -1 || a.n - b.n);   // sACN first, then Art-Net
}

// Why this page cannot turn RDM on for a port, or '' when it can.
function ruWhyNotOn(n, p) {
  const live = fixtureNodeList().find(d => d.id === n.id);
  if (n.art) return 'Another maker\'s node: turn RDM on at the node itself';
  if (!live) return 'No longer in the device list';
  return fixtureWhyNot(live);
}

// The node searches the line once RDM goes on and lists nothing until it is done
// (9-14 s on a real line): wait for the found count to settle, as the RDM tab does.
async function ruWaitFound(n, p) {
  const s = ruSlot(n, p), start = Date.now();
  let last = -1, steady = 0;
  while (Date.now() - start < 30000) {
    await new Promise(r => setTimeout(r, 1500));
    let c = null;
    try { c = (await ruCall(`${fxBase(n)}/rdm/${p.port}/found`)).count; } catch {}
    if (c == null) continue;
    s.busy = c ? `Searching… ${c} found` : 'Searching…';
    renderRdmUni();
    steady = c === last ? steady + 1 : 0;
    last = c;
    if (steady >= 1 && c > 0 && Date.now() - start >= 2000) break;
  }
}

async function ruReadPort(n, p) {
  const s = ruSlot(n, p);
  s.busy = 'Reading fixtures…';
  renderRdmUni();
  try { s.read = await ruCall(`${fxBase(n)}/rdm/${p.port}/fixtures`); }
  catch (e) { s.read = { error: e.message, fixtures: [] }; }
  s.busy = '';
  renderRdmUni();
}

// ruEachNode runs fn on the given ports: nodes in parallel, one node's ports one
// after another (the server does one RDM request at a time per node).
async function ruEachNode(items, fn) {
  const byNode = new Map();
  for (const it of items) { if (!byNode.has(it.n.id)) byNode.set(it.n.id, []); byNode.get(it.n.id).push(it); }
  await Promise.all([...byNode.values()].map(async list => { for (const it of list) await fn(it.n, it.p); }));
}

// Puts a port's new state (from the PUT's answer) into the node's list.
function ruTakePorts(n, ports) { if (Array.isArray(ports)) n.ports = ports; }

async function ruSetRDM(items, on) {
  if (ruBusy() || !items.length) return;
  ruRun = on ? 'Turning RDM on…' : 'Turning RDM off…';
  let sent = 0, dry = 0; const failed = [];
  renderRdmUni();
  // Every switch first (a node's ports one after another), so the nodes all search
  // their lines at the same time; then wait for each search and read.
  const switched = [];
  await ruEachNode(items, async (n, p) => {
    const s = ruSlot(n, p), port = p.port;
    s.busy = ruRun; s.note = '';
    renderRdmUni();
    try {
      const d = await ruCall(`${fxBase(n)}/rdm/${port}`, 'PUT', { on });
      ruTakePorts(n, d.ports);
      if (d.dryRun) { dry++; s.busy = ''; s.note = `DRY RUN: RDM ${on ? 'on' : 'off'} not sent`; return; }
      sent++;
      if (on) ruTurnedOn.add(ruKeyOf(n, p)); else { ruTurnedOn.delete(ruKeyOf(n, p)); delete s.read; }
      ruSaveTurnedOn();
      s.busy = on ? 'Searching…' : '';
      if (on) switched.push({ n, p: n.ports.find(x => x.port === port) || p });
    } catch (e) { s.busy = ''; s.note = e.message; failed.push(`${n.name} port ${port}`); }
    renderRdmUni();
  });
  if (switched.length) {
    await Promise.all(switched.map(({ n, p }) => ruWaitFound(n, p)));
    await ruEachNode(switched, ruReadPort);
  }
  ruRun = '';
  const w = on ? 'on' : 'off';
  ruEls.note.textContent = '› ' + [sent ? `RDM ${w} for ${sent} port${sent === 1 ? '' : 's'}` : '', dry ? `DRY RUN: ${dry} not sent` : '', failed.length ? `Not done: ${failed.join(', ')}` : ''].filter(Boolean).join('. ') + '.';
  renderRdmUni();
}

async function ruReadAll(items) {
  if (ruBusy() || !items.length) return;
  ruRun = 'Reading fixtures…';
  renderRdmUni();
  await ruEachNode(items, ruReadPort);
  ruRun = '';
  const total = items.reduce((m, { n, p }) => m + (((ruSlot(n, p).read || {}).fixtures) || []).length, 0);
  ruEls.note.textContent = `› Read ${items.length} port${items.length === 1 ? '' : 's'}: ${total} fixture${total === 1 ? '' : 's'}.`;
  renderRdmUni();
}

// Every fixture read on the universe, with where it was found, and the problems
// seen across the whole universe: channel overlaps between fixtures on any node,
// past channel 512, a UID found on more than one node port.
function ruFixtures(u) {
  const all = [];
  for (const { n, p } of u.ports) {
    const r = ruSlot(n, p).read;
    if (!p.rdm || !r || r.error) continue;
    for (const f of r.fixtures) all.push({ f, n, p, u, key: ruFxKey(n, p, f.uid) });
  }
  const seen = new Map();
  for (const x of all) { if (!seen.has(x.f.uid)) seen.set(x.f.uid, []); seen.get(x.f.uid).push(x); }
  for (const x of all) {
    const f = x.f, why = [];
    if (f.error) why.push(f.error);
    const end = f.start != null && f.footprint ? f.start + f.footprint - 1 : null;
    if (end != null) {
      const over = all.filter(o => o !== x && o.f.uid !== f.uid && o.f.start != null && o.f.footprint && o.f.start <= end && f.start <= o.f.start + o.f.footprint - 1);
      if (over.length) why.push('Shares channels with ' + over.map(o => `${o.f.label || o.f.model || o.f.uid} (${o.f.start}, ${o.n.name} port ${o.p.port})`).join(', '));
      if (end > 512) why.push('Runs past channel 512');
    }
    const twins = seen.get(f.uid).filter(o => o !== x);
    if (twins.length) why.push('Also found on ' + twins.map(o => `${o.n.name} port ${o.p.port}`).join(', '));
    x.why = why;
  }
  return all.sort((a, b) => (a.f.start ?? 999) - (b.f.start ?? 999) || a.n.name.localeCompare(b.n.name));
}

// ── Selection and batch actions across nodes ────────────────────────────────
// Like the RDM tab's, but over every fixture on the universe, whichever node and
// port it is on. Each action is the same request per fixture as the RDM tab
// sends; a node's fixtures go one after another (the server does one RDM request
// at a time per node) and nodes run side by side.

let ruSel = new Set();     // fixture keys ticked on the picked universe
let ruBatch = null;        // { kind, options, error, pers, pid, mode, start, gap, keepAddr, running, stop }
const ruFxStatus = {};     // fixture key → { state: 'busy' | 'ok' | 'err', text }
let ruBodyHtml = null, ruChipsHtml = null;

function ruFxKey(n, p, uid) { return `${n.id}|${p.port}|${uid}`; }
function ruModelKey(f) { return `${f.manufacturerId}:${f.modelId}`; }
function ruSameModel(items) { return items.length > 0 && items.every(x => !x.f.error && ruModelKey(x.f) === ruModelKey(items[0].f)); }
function ruBusy() { return ruRun || (ruBatch && ruBatch.running ? 'Running…' : '') || (ruReading ? 'Reading…' : ''); }
function ruPicked() { return ruUniverses().find(x => x.key === ruPick); }
function ruSelected(list) { return list.filter(x => ruSel.has(x.key)); }
function ruFxUrl(x, tail = '') { return `${fxBase(x.n)}/rdm/${x.p.port}/fixture/${encodeURIComponent(x.f.uid)}${tail}`; }

function ruSelectRow(list) {
  const pickable = list.filter(x => !x.f.error);
  if (!pickable.length) return '';
  const busy = ruBusy(), sel = ruSelected(list), types = new Map();
  for (const x of pickable) {
    const k = ruModelKey(x.f);
    if (!types.has(k)) types.set(k, { name: x.f.model || x.f.uid, keys: [] });
    types.get(k).keys.push(x.key);
  }
  const chip = (key, label, keys, what) => {
    const on = keys.every(k => ruSel.has(k));
    return `<button type="button" class="sel-chip${on ? ' on' : ''}" data-ru-sel="${esc(key)}" ${busy ? `disabled title="${esc(busy)}"` : `title="${on ? 'Unselect' : 'Select'} ${esc(what)}"`}>${on ? '☑' : '☐'} ${esc(label)} <small>${keys.length}</small></button>`;
  };
  return `<div class="select-row"><span class="muted">Select</span>` +
    chip('all', 'All', pickable.map(x => x.key), 'every fixture that answered on this universe') +
    (types.size > 1 ? [...types].map(([k, t]) => chip('model:' + k, t.name, t.keys, `every ${t.name} on this universe`)).join('') : '') +
    `<button type="button" class="sel-chip" data-ru-sel="none" ${busy ? `disabled title="${esc(busy)}"` : sel.length ? 'title="Unselect every fixture"' : 'disabled title="Nothing is selected"'}>None</button></div>`;
}

function ruValueText(s) {
  if (s.kind === 'text' || s.kind === 'raw') return s.text || '—';
  if (s.value == null) return '—';
  if (s.kind === 'bool') return s.value ? 'On' : 'Off';
  if (s.kind === 'choice' && s.choices) return s.choices[s.value - s.min] || String(s.value);
  return `${s.value}${s.unit ? ' ' + s.unit : ''}${s.text ? ` (${s.text})` : ''}`;
}
function ruValueInput(s, id = 'ru-b-val') {
  if (s.kind === 'bool') return `<select id="${id}"><option value="1" ${s.value === 1 ? 'selected' : ''}>On</option><option value="0" ${s.value === 0 ? 'selected' : ''}>Off</option></select>`;
  if (s.kind === 'choice') return `<select id="${id}">${(s.choices || []).map((c, i) => `<option value="${s.min + i}" ${s.value === s.min + i ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>`;
  if (s.kind === 'text') return `<input id="${id}" type="text" maxlength="${s.maxLen || 32}" value="${esc(s.text || '')}">`;
  return `<input id="${id}" type="number" min="${s.min}" max="${s.max}" value="${s.value ?? s.default ?? s.min}" title="${s.min}-${s.max}">`;
}
function ruReadValue(s, id = 'ru-b-val') {
  const el = $(id), raw = el ? el.value : '';
  if (s.kind === 'text') return { value: raw };
  const v = Number(raw);
  if (raw === '' || !Number.isInteger(v) || v < s.min || v > s.max) return { error: `${s.name} takes ${s.min}-${s.max}` };
  return { value: v };
}

// Readdress: the selected fixtures in the order they are patched now (by address,
// across every node), from a start address, each the new mode's footprint after the
// last (or its own, keeping its mode), or every N channels. Unselected fixtures on
// the universe that the new patch would overlap are a warning, not a stop.
function ruReaddressPlan(list, b) {
  // Fixtures of several universes (the layout view, ALL UNIVERSES): each universe is numbered on
  // its own from the start address, in the same order.
  const uniAt = new Map(ruUniverses().map((u, i) => [u.key, i]));
  let sel = ruSelected(list).filter(x => !x.f.error && x.f.start != null)
    .sort((x, y) => uniAt.get(x.u.key) - uniAt.get(y.u.key) || x.f.start - y.f.start || x.f.uid.localeCompare(y.f.uid));
  // The order they are numbered in: as patched now, as selected, or from where they sit on the layout.
  const order = b.order || 'patch';
  let unplaced = 0;
  if (order === 'selected') { const at = new Map([...ruSel].map((k, i) => [k, i])); sel.sort((x, y) => at.get(x.key) - at.get(y.key)); }
  else if (rlIsLayoutOrder(order)) ({ sorted: sel, unplaced } = rlSort(sel, order, b.corner));
  const mode = b.mode && b.options ? b.options.find(o => o.number === b.mode) : null;
  const rows = [];
  let block = '';
  const next = new Map(), ends = new Map();   // per universe
  for (const x of sel) {
    const footprint = mode ? mode.footprint : x.f.footprint, at = next.has(x.u.key) ? next.get(x.u.key) : b.start;
    rows.push({ x, start: at, footprint, personality: mode ? mode.number : 0 });
    if (b.gap && b.gap < footprint && !block) block = `Spacing ${b.gap} is less than the ${footprint} channels each one takes`;
    next.set(x.u.key, at + (b.gap || footprint));
    ends.set(x.u.key, at + Math.max(footprint, 1) - 1);
  }
  const end = Math.max(0, ...ends.values());
  if (!Number.isInteger(b.start) || b.start < 1 || b.start > 512) block = 'Start at an address from 1 to 512';
  else if (b.gap != null && (!Number.isInteger(b.gap) || b.gap < 1 || b.gap > 512)) block = 'Spacing takes 1 to 512 channels';
  else if (end > 512) block = `The last one would end at ${end}, past channel 512`;
  if (unplaced) block = `${unplaced} of the selected ${unplaced === 1 ? 'is' : 'are'} not on the layout: place ${unplaced === 1 ? 'it' : 'them'}, or pick another order`;
  const others = list.filter(o => !ruSel.has(o.key) && o.f.start != null && o.f.footprint);
  const hits = others.filter(o => rows.some(r => r.x.u.key === o.u.key && r.footprint && r.start <= o.f.start + o.f.footprint - 1 && o.f.start <= r.start + r.footprint - 1));
  return { rows, end, block, hits, unis: ends.size, skipped: ruSelected(list).length - rows.length - unplaced };
}
function ruReaddressPreview(list, b) {
  const p = ruReaddressPlan(list, b);
  if (!p.rows.length) return `<span class="fx-warn">${esc(p.block || 'None of them has a DMX address.')}</span>`;
  const warn = [p.block,
    p.hits.length ? `Would share channels with ${p.hits.map(o => `${o.f.label || o.f.model || o.f.uid} (${o.f.start}–${o.f.start + o.f.footprint - 1}, ${o.n.name} port ${o.p.port})`).join(', ')}, not selected.` : '',
    p.skipped ? `${p.skipped} without an address left as they are.` : ''].filter(Boolean).join(' ');
  return `<span>${p.rows.length} ${esc({ patch: 'in patch order', selected: 'as selected' }[b.order || 'patch'] || rlOrderLabel(b.order).replace('Layout: ', 'by layout, ') + ' ' + (RL_CORNERS.find(c => c[0] === (b.corner || 'tl')) || RL_CORNERS[0])[1])}, ${p.unis > 1 ? `${p.unis} universes each from ${p.rows[0].start}: ${ruUniverses().filter(u => p.rows.some(r => r.x.u.key === u.key)).map(u => `${esc(u.label)}: ${p.rows.filter(r => r.x.u.key === u.key).map(r => `${r.x.f.start}→${r.start}`).join(' · ')}`).join(' | ')}` : `${p.rows[0].start}–${p.end}: ${p.rows.map(r => `${r.x.f.start}→${r.start}`).join(' · ')}`}</span>${warn ? ` <span class="fx-warn">${esc(warn)}</span>` : ''}`;
}
function ruReaddressGo(plan, dis) {
  return `<button id="ru-ra-go" class="btn btn-primary btn-small" data-ru-act="b-run" ${dis || (plan.block || !plan.rows.length ? `disabled title="${esc(plan.block || 'Nothing to readdress')}"` : `title="Set the new patch on ${plan.rows.length} fixture${plan.rows.length === 1 ? '' : 's'}"`)}>READDRESS ${plan.rows.length}</button>`;
}

function ruBatchBar(list) {
  if (!list.length) return '';
  const sel = ruSelected(list), b = ruBatch, running = !!(b && b.running);
  const busy = ruRun || (ruReading ? 'Reading…' : '') || (running ? 'Running…' : '');
  const why = busy || (!sel.length ? 'Select fixtures first' : '');
  const dis = w => w ? `disabled title="${esc(w)}"` : '';
  const same = ruSameModel(sel), notSame = 'Select fixtures of one model only';
  const on = k => b && b.kind === k ? ' active' : '';
  const btn = (act, label, title, w, cls = '') => `<button class="btn btn-small${cls}${on(act)}" data-ru-act="b-open" data-kind="${act}" ${dis(w) || `title="${esc(title)}"`}>${label}</button>`;
  const n = sel.length, many = `${n} fixture${n === 1 ? '' : 's'}`;
  const bdis = running ? 'disabled title="Running…"' : '';
  let extra = '';
  if (b && b.kind === 'personality') {
    extra = b.options ? `<select data-ru-in="pers" ${bdis}>${b.options.map(o => `<option value="${o.number}" ${o.number === b.pers ? 'selected' : ''}>${o.number}: ${esc(o.name || 'personality ' + o.number)} (${o.footprint} ch)</option>`).join('')}</select>
      <button class="btn btn-primary btn-small" data-ru-act="b-run" ${bdis || `title="Set this personality on the ${many}"`}>SET ${n}</button>` : `<span class="muted">${esc(b.error || 'Reading personalities…')}</span>`;
  } else if (b && b.kind === 'setting') {
    if (!b.options) extra = `<span class="muted">${esc(b.error || 'Reading settings…')}</span>`;
    else {
      const st = b.options.find(o => o.pid === b.pid) || b.options[0];
      extra = `<select data-ru-in="pid" ${bdis}>${b.options.map(o => `<option value="${o.pid}" ${o === st ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select> ${ruValueInput(st)}
        <button class="btn btn-primary btn-small" data-ru-act="b-run" ${bdis || `title="Set ${esc(st.name)} on the ${many}"`}>SET ${n}</button>`;
    }
  } else if (b && b.kind === 'factory') {
    const keep = b.keepAddr !== false;
    extra = `<button class="sel-chip${keep ? ' on' : ''}" data-ru-act="b-keep" ${bdis || `title="${keep ? 'The address is read first and set back after the reset' : 'The address goes to the factory one too'}"`}>${keep ? '☑' : '☐'} KEEP ADDRESS</button>
      <span class="fx-warn">Factory reset ${many}: ${keep ? 'personality, label and settings go back to factory defaults, then each goes back to its own address' : 'address, personality, label and settings go back to factory defaults'}. They may restart.</span>
      <button class="btn btn-danger btn-small" data-ru-act="b-run" ${bdis}>RESET ${n}</button>`;
  } else if (b && b.kind === 'readdress') {
    const plan = ruReaddressPlan(list, b), addressed = sel.filter(x => x.f.start != null && !x.f.error);
    const mode = b.mode && b.options ? b.options.find(o => o.number === b.mode) : null;
    const fit = mode ? mode.footprint : addressed.length && addressed.every(x => x.f.footprint === addressed[0].f.footprint) ? addressed[0].f.footprint : 'each';
    extra = `<select data-ru-in="mode" ${bdis} title="${b.options ? 'The mode (personality) to set on all of them' : 'Mixed models, or still reading: each keeps its own mode'}"><option value="0">Keep each one's mode</option>
        ${(b.options || []).map(o => `<option value="${o.number}" ${o.number === b.mode ? 'selected' : ''}>${o.number}: ${esc(o.name || 'personality ' + o.number)} (${o.footprint} ch)</option>`).join('')}</select>
      <select data-ru-in="order" ${bdis} title="The order they are numbered in. The layout orders go by where each fixture sits on the LAYOUT view">${RL_ORDERS.map(([k, t]) => `<option value="${k}" ${k === (b.order || 'patch') ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <select data-ru-in="corner" ${running ? bdis : rlIsLayoutOrder(b.order) ? 'title="The corner the numbering starts in"' : 'disabled title="For the layout orders"'}>${RL_CORNERS.map(([k, t]) => `<option value="${k}" ${k === (b.corner || 'tl') ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <label class="muted">from <input class="ru-num" type="number" inputmode="numeric" min="1" max="512" value="${b.start ?? ''}" data-ru-in="start" ${bdis}></label>
      <label class="muted">every <input class="ru-num" type="number" inputmode="numeric" min="1" max="512" placeholder="${fit === 'each' ? 'fit' : fit + ' (fit)'}" value="${b.gap ?? ''}" data-ru-in="gap" ${bdis} title="Channels from one start address to the next. Empty: each takes its footprint, no gaps"> ch</label>
      <span id="ru-ra-go-slot">${ruReaddressGo(plan, bdis)}</span>${b.error ? ` <span class="muted">${esc(b.error)}</span>` : ''}
      <div id="ru-ra-preview" class="ru-preview">${ruReaddressPreview(list, b)}</div>`;
  }
  return `<div class="ru-batch"><b>${n} selected</b>
    <button class="btn btn-small" data-ru-act="b-id" data-on="1" ${dis(why) || `title="Identify the ${many}"`}>ID ON</button>
    <button class="btn btn-small" data-ru-act="b-id" data-on="0" ${dis(why) || `title="Stop the ${many} identifying"`}>ID OFF</button>
    ${btn('personality', 'PERSONALITY…', 'Set one personality on all of them', why || (same ? '' : notSame))}
    ${btn('setting', 'SETTING…', 'Set one of the fixture\'s own settings on all of them', why || (same ? '' : notSame))}
    ${btn('readdress', 'READDRESS…', `Readdress them in the order they are patched now, across every node${same ? '' : ' (mixed models: each keeps its mode)'}`, why || (sel.some(x => x.f.start != null && !x.f.error) ? '' : 'None of them has a DMX address'))}
    ${btn('factory', 'FACTORY RESET…', 'Factory reset the selected fixtures (shows what it does first)', why, ' btn-danger')}
    <button class="btn btn-small btn-danger" data-ru-act="b-stop" ${running ? (b.stop ? 'disabled title="Stopping after the fixtures being changed now"' : 'title="Stop after the fixture each node is changing now. The rest are not sent"') : 'disabled title="Nothing is running"'}>STOP</button>
    ${extra ? `<div class="ru-batch-extra">${extra}${!running ? ' <button class="btn btn-small" data-ru-act="b-cancel">Cancel</button>' : ''}</div>` : ''}
  </div>`;
}

async function ruBatchOpen(kind) {
  const u = ruPicked(), list = ruList(), sel = ruSelected(list);
  if (!sel.length || ruBusy()) return;
  ruBatch = { kind };
  const b = ruBatch, first = sel[0];
  if (kind === 'readdress') {
    const addressed = sel.filter(x => x.f.start != null && !x.f.error);
    Object.assign(b, { mode: 0, start: addressed.length ? Math.min(...addressed.map(x => x.f.start)) : 1, gap: null, options: null,
      order: ruView === 'layout' ? 'snake-rows' : 'patch', corner: 'tl' });
  }
  if (kind === 'factory') b.keepAddr = true;
  renderRdmUni(true);
  if (kind === 'readdress' && !ruSameModel(sel)) return;   // mixed models: each keeps its own mode
  if (kind === 'factory') return;
  try {
    if (kind === 'personality' || kind === 'readdress') {
      const d = await ruCall(ruFxUrl(first, '/personalities'));
      ruGdtfNames(first.f, d.personalities);
      if (ruBatch === b) { b.options = d.personalities; b.pers = first.f.personality || (d.personalities[0] || {}).number; }
    } else if (kind === 'setting') {
      const d = await ruCall(ruFxUrl(first, '/details'));
      // Not SET-only ones: nothing says what they do, so they go one fixture at a time from its page.
      const opts = d.settings.filter(st => !st.readOnly && !st.error && st.kind !== 'action');
      if (ruBatch === b) {
        if (opts.length) { b.options = opts; b.pid = opts[0].pid; } else b.error = 'This model has no settings this page can change.';
      }
    }
  } catch (e) {
    if (ruBatch === b) b.error = kind === 'readdress' ? `Cannot read the modes (each keeps its own): ${e.message}` : e.message;
  }
  renderRdmUni(true);
}

// ruReplace puts a fixture as read back into its port's list. A partial one (an
// identify change: only uid and identify) is merged into what is there.
function ruReplace(x, fixture) {
  const r = ruSlot(x.n, x.p).read;
  if (!r || !r.fixtures) return;
  const i = r.fixtures.findIndex(f => f.uid === fixture.uid);
  if (i >= 0) r.fixtures[i] = fixture.partial ? { ...r.fixtures[i], identify: fixture.identify } : fixture;
}

// ruBatchEach runs fn on every selected fixture and shows how each went in its row.
async function ruBatchEach(label, fn, only) {
  const u = ruPicked();
  if (!u || ruRun || ruReading || (ruBatch && ruBatch.running)) return;
  const items = only || ruSelected(ruList()).filter(x => !x.f.error);
  if (!items.length) return;
  if (!ruBatch) ruBatch = {};
  const mine = ruBatch;
  mine.running = true;
  for (const k of Object.keys(ruFxStatus)) delete ruFxStatus[k];   // the last action's results
  let good = 0, tried = 0;
  renderRdmUni(true);
  const byNode = new Map();
  for (const x of items) { if (!byNode.has(x.n.id)) byNode.set(x.n.id, []); byNode.get(x.n.id).push(x); }
  await Promise.all([...byNode.values()].map(async list => {
    for (const x of list) {
      if (mine.stop) return;
      ruFxStatus[x.key] = { state: 'busy', text: label + '…' };
      tried++;
      renderRdmUni();
      try {
        const d = await fn(x);
        if (d && d.fixture) ruReplace(x, d.fixture);
        ruFxStatus[x.key] = { state: 'ok', text: d && d.dryRun ? 'DRY RUN: not sent' : (d && d.note) || label + ' ✓' };
        good++;
      } catch (e) {
        ruFxStatus[x.key] = { state: 'err', text: e.message };
      }
      renderRdmUni();
    }
  }));
  if (ruBatch === mine) ruBatch = null;
  const left = items.length - tried;
  ruEls.note.textContent = `› ${label}: ` + (mine.stop ? `stopped after ${good} of ${items.length}. ${left} not sent${left ? ', so the rig is part changed' : ''}.` : `${good} of ${items.length} done.`);
  renderRdmUni(true);
  setTimeout(() => { for (const x of items) if (ruFxStatus[x.key] && ruFxStatus[x.key].state !== 'err') delete ruFxStatus[x.key]; renderRdmUni(); }, 6000);
}

function ruBatchIdentify(on) {
  ruBatch = null;
  ruBatchEach(on ? 'Identify on' : 'Identify off', x => ruCall(ruFxUrl(x), 'POST', { identify: on }));
}

function ruBatchRun() {
  const b = ruBatch, u = ruPicked();
  if (!b || !u || b.running) return;
  const list = ruList();
  if (b.kind === 'personality') {
    const v = b.pers;
    ruBatchEach(`Personality ${v}`, x => ruCall(ruFxUrl(x), 'POST', { personality: v }));
  } else if (b.kind === 'setting') {
    const st = b.options.find(o => o.pid === b.pid) || b.options[0];
    const v = ruReadValue(st);
    if (v.error) { ruEls.note.textContent = '› ' + v.error; return; }
    ruBatchEach(st.name, async x => {
      const d = await ruCall(ruFxUrl(x, '/param'), 'POST', { pid: st.pid, value: v.value });
      return { dryRun: d.dryRun, note: `${st.name}: ${ruValueText(d.setting)}` };
    });
  } else if (b.kind === 'factory') {
    const keep = b.keepAddr !== false;
    ruBatchEach('Factory reset', async x => {
      const d = await ruCall(ruFxUrl(x, '/factory-reset'), 'POST', keep ? { keepAddress: true } : {});
      return d.dryRun ? d : { ...d, note: d.note ? `Reset, ${d.note}` : 'Reset ✓' };
    });
  } else if (b.kind === 'readdress') {
    const plan = ruReaddressPlan(list, b);
    if (plan.block) { ruEls.note.textContent = '› ' + plan.block; return; }
    const by = new Map(plan.rows.map(r => [r.x.key, r]));
    ruBatchEach('Readdress', async x => {
      const r = by.get(x.key);
      if (!r) return { note: 'Skipped: no address' };
      const body = {};
      if (r.personality && r.personality !== x.f.personality) body.personality = r.personality;
      if (r.start !== x.f.start) body.start = r.start;
      if (!Object.keys(body).length) return { note: `Already at ${r.start}` };
      const d = await ruCall(ruFxUrl(x), 'POST', body);
      return d.dryRun ? d : { ...d, note: `${x.f.start} → ${r.start}${body.personality ? ', mode ' + body.personality : ''}` };
    }, plan.rows.map(r => r.x));
  }
}

// Rediscover all: every port on the universe with RDM on searches its line again
// (fixtures that were still powering up when RDM went on are missed). A node keeps
// its old list until its search is done, so the page waits for the list to change
// and settle, or 25 s if it never changes, and then reads.
async function ruRediscover(items) {
  if (ruBusy() || !items.length) return;
  ruRun = 'Searching again…';
  renderRdmUni(true);
  const searching = [], failed = [];
  await ruEachNode(items, async (n, p) => {
    const s = ruSlot(n, p);
    s.busy = 'Searching…'; s.note = '';
    renderRdmUni();
    try {
      const before = (await ruCall(`${fxBase(n)}/rdm/${p.port}/found`)).uids || [];
      await ruCall(`${fxBase(n)}/rdm/${p.port}/discovery`, 'POST', {});
      searching.push({ n, p, before });
    } catch (e) { s.busy = ''; s.note = e.message; failed.push(`${n.name} port ${p.port}`); renderRdmUni(); }
  });
  await Promise.all(searching.map(async ({ n, p, before }) => {
    const s = ruSlot(n, p), start = Date.now(), was = before.join(',');
    let last = null, changed = false;
    while (Date.now() - start < 25000) {
      await new Promise(r => setTimeout(r, 1500));
      let d = null;
      try { d = await ruCall(`${fxBase(n)}/rdm/${p.port}/found`); } catch {}
      if (!d) continue;
      const now = (d.uids || []).join(',');
      if (now !== was) changed = true;
      s.busy = changed ? `Searching… ${d.count} found` : `Searching… up to ${Math.max(0, Math.ceil((25000 - (Date.now() - start)) / 1000))} s`;
      renderRdmUni();
      if (changed && d.count > 0 && now === last) break;
      last = now;
    }
  }));
  await ruEachNode(searching, ruReadPort);
  ruRun = '';
  ruEls.note.textContent = `› Searched ${searching.length} port${searching.length === 1 ? '' : 's'} again` + (failed.length ? `. Not done: ${failed.join(', ')}` : '') + '.';
  renderRdmUni(true);
}

// ── Tiles, the fixture page and the keypad ──────────────────────────────────
// The same as a node's RDM tab, over every fixture on the universe: a tap on a
// tile identifies the fixture (a tap on another moves it there), a double tap
// opens its page beside the tiles, and a tap on its address opens the keypad.

let ruView = ['table', 'layout'].includes(load('rdmUni.view', 'tiles')) ? load('rdmUni.view', 'tiles') : 'tiles';
let ruPickFx = '';         // the fixture a tap picked: it identifies
let ruPanel = null;        // { key, details, error, loading, confirm, confirmParam, keepAddr, edit }
let ruTyping = null;       // { key, value, fresh, order, sending, error }: the keypad
let ruFollow = false;      // Follow ID: the keypad's fixture and every ticked one identify
let ruStep = load('rdmUni.step', '');
const ruOwned = new Map(); // fixture key → its URL, for every identify this page turned on
const ruFxBusy = {};       // fixture key → what is being sent to it

// The fixtures the page is working on: the picked universe's, or on the layout view with
// ALL UNIVERSES on, those of every universe read. Each carries its universe (x.u).
let ruAllUni = load('rdmUni.allUni', false) === true;
function ruList() {
  const u = ruPicked();
  if (!u) return [];
  return ruView === 'layout' && ruAllUni ? ruUniverses().flatMap(ruFixtures) : ruFixtures(u);
}
function ruFind(key) { return ruList().find(x => x.key === key); }
function ruNote(t) { ruEls.note.textContent = '› ' + t; }
function ruWhere(x) { return `${x.n.name} · ${x.p.name && x.n.art ? x.p.name : 'port ' + x.p.port}`; }
function ruEnd(f) { return f.start != null && f.footprint ? f.start + f.footprint - 1 : null; }
// Other fixtures on the universe whose channels start…start+footprint-1 would share.
function ruHits(list, x, start, footprint) {
  const last = start + footprint - 1;
  return list.filter(o => o.key !== x.key && o.u.key === x.u.key && o.f.uid !== x.f.uid && o.f.start != null && o.f.footprint && start <= o.f.start + o.f.footprint - 1 && o.f.start <= last);
}
function ruHitText(hits) { return hits.map(o => `${o.f.label || o.f.model || o.f.uid} (${o.f.start}–${o.f.start + o.f.footprint - 1}, ${ruWhere(o)})`).join(', '); }

function ruTileAddr(x) {
  const f = x.f, end = ruEnd(f), t = ruTyping;
  const id = f.identify ? ' <span class="ru-id" title="Identifying">ID</span>' : '';
  if (t && t.key === x.key) {
    return `<div class="ru-tile-addr typing"><span class="ru-typing-val">${esc(t.value === '' ? '—' : t.value)}</span>${f.footprint ? `<span class="rng">${f.footprint} ch</span>` : ''}${id}</div>
      <div class="ru-tile-hint">${t.sending ? 'Sending…' : 'Entering on the keypad'}</div>`;
  }
  const tap = f.error ? '' : ` class="ru-addr-tap" data-ru-addr="${esc(x.key)}" title="Set a new address with the keypad"`;
  return `<div class="ru-tile-addr"><span${tap}>${f.start != null ? f.start : '—'}${end > f.start ? `<span class="rng">–${end}</span>` : ''}</span>${id}</div>`;
}

function ruTiles(list) {
  const busy = ruBusy();
  return `<div class="ru-tiles">${list.map(x => {
    const { f, why, key } = x, st = ruFxStatus[key], on = ruSel.has(key);
    const cls = ['ru-tile', f.error ? 'err' : why.length ? 'clash' : '', on ? 'sel' : '', ruPanel && ruPanel.key === key ? 'open' : '', ruPickFx === key ? 'picked' : ''].filter(Boolean).join(' ');
    const pers = f.personalityName || (f.personality ? `Personality ${f.personality}` : '');
    return `<div class="${cls}" data-ru-tile="${esc(key)}" title="UID ${esc(f.uid)}${f.category ? ' · ' + esc(f.category) : ''} · tap to identify, double-tap for the fixture page">
      <button type="button" class="ru-check" data-ru-check="${esc(key)}" aria-pressed="${on}" ${f.error ? 'disabled title="This fixture did not answer"' : busy ? `disabled title="${esc(busy)}"` : `title="${on ? 'Unselect' : 'Select'} for a batch action"`}>${on ? '☑' : '☐'}</button>
      ${ruTileAddr(x)}
      <div class="ru-tile-model">${esc(f.model || f.uid)}</div>
      <div class="ru-tile-sub">${esc(pers)}${f.footprint ? ` · ${f.footprint} ch` : ''}</div>
      <div class="ru-tile-sub">${esc(f.label) || '&nbsp;'}</div>
      <div class="ru-tile-where">${esc(ruWhere(x))}</div>
      ${why.length ? `<div class="ru-tile-why">${esc(why.join('. '))}</div>` : ''}
      ${st ? `<div class="ru-st ru-st-${st.state}">${st.state === 'busy' ? '<span class="spin">' + esc(st.text) + '</span>' : esc(st.text)}</div>` : ''}
    </div>`;
  }).join('')}</div>`;
}

function ruFixtureTable(list) {
  const busy = ruBusy();
  return `<div class="fx-port ru-fx"><table class="fx-table cards"><thead><tr><th></th><th>Addr</th><th>Ch</th><th>Personality</th><th>Manufacturer</th><th>Model</th><th>Label</th><th>Node · port</th><th></th></tr></thead><tbody>` +
    list.map(x => {
      const { f, why, key } = x, end = ruEnd(f);
      const pers = f.personality ? (f.personalityName ? `${esc(f.personalityName)} <span class="muted">${f.personality}/${f.personalities}</span>` : `${f.personality} of ${f.personalities}`) : '—';
      const cls = f.error ? 'fx-err' : why.length ? 'fx-clash' : '';
      const st = ruFxStatus[key];
      const dis = f.error ? 'disabled title="This fixture did not answer"' : ruFxBusy[key] ? `disabled title="${esc(ruFxBusy[key])}"` : '';
      const tick = `<input type="checkbox" data-ru-fx="${esc(key)}" ${ruSel.has(key) ? 'checked' : ''} ${f.error ? 'disabled title="This fixture did not answer"' : busy ? `disabled title="${esc(busy)}"` : 'title="Select for the actions above"'}>`;
      return `<tr class="${cls}${why.length ? ' fx-has-why' : ''}${ruSel.has(key) ? ' ru-picked' : ''}" title="UID ${esc(f.uid)}">
        <td class="ru-tick">${tick}</td>
        <td class="fx-num fx-addr">${f.start != null ? f.start + (end > f.start ? `<span class="muted">–${end}</span>` : '') : '—'}${f.identify ? ' <span class="ru-id" title="Identifying">ID</span>' : ''}</td>
        <td class="fx-num" data-l="Ch">${f.error && !f.footprint ? '—' : f.footprint}</td><td class="fx-pers">${pers}</td>
        <td class="fx-maker">${esc(f.manufacturer) || '—'}</td><td class="fx-model">${esc(f.model) || '—'}</td>
        <td data-l="Label">${esc(f.label) || (f.error ? esc(f.uid) : '—')}${st ? `<div class="ru-st ru-st-${st.state}">${st.state === 'busy' ? '<span class="spin">' + esc(st.text) + '</span>' : esc(st.text)}</div>` : ''}</td>
        <td data-l="Node">${esc(ruWhere(x))}</td>
        <td class="ru-row-act"><button class="btn btn-small${f.identify ? ' btn-warn' : ''}" data-ru-act="row-id" data-key="${esc(key)}" ${dis || `title="${f.identify ? 'Stop identifying' : 'Make the fixture identify itself (it flashes or moves)'}"`}>${f.identify ? 'ID ON' : 'ID'}</button>
          <button class="btn btn-small" data-ru-act="row-open" data-key="${esc(key)}" ${f.error ? dis : `title="${ruPanel && ruPanel.key === key ? 'Close' : 'Open'} the fixture page: address, label, personality, settings, sensors"`}>${ruPanel && ruPanel.key === key ? 'CLOSE' : 'OPEN'}</button></td></tr>` +
        (why.length ? `<tr class="${cls} fx-why-row"><td></td><td colspan="8" class="fx-why">${esc(why.join('. '))}</td></tr>` : '');
    }).join('') + '</tbody></table></div>';
}

// The row above the fixtures: tiles or table, Follow ID, and identify off for all.
function ruViewRow(list) {
  if (!list.length) return '';
  const busy = ruBusy(), bz = busy ? `disabled title="${esc(busy)}"` : '';
  const v = (k, label) => `<button type="button" class="sel-chip${ruView === k ? ' on' : ''}" data-ru-act="view" data-view="${k}" title="${k === 'layout' ? 'Show the fixtures on a grid, placed as they hang, to address them by position' : `Show the fixtures as ${k === 'tiles' ? 'tiles' : 'a table'}`}">${label}</button>`;
  return `<span class="ru-view">${v('tiles', 'TILES')}${v('table', 'TABLE')}${v('layout', 'LAYOUT')}
    <button type="button" class="sel-chip${ruFollow ? ' on' : ''}" data-ru-act="follow" title="${ruFollow ? 'Stop Follow ID: fixtures it turned on stop identifying' : 'Identify whatever is picked: the address being typed on the keypad, and every ticked fixture'}">${ruFollow ? '◉' : '○'} FOLLOW ID</button>
    <button type="button" class="sel-chip" data-ru-act="id-off-all" ${bz || `title="Turn identify off on all ${list.length} fixtures on this universe, whatever turned it on, and stop Follow ID"`}>ID OFF</button></span>`;
}

// ── Tile taps and identify ──────────────────────────────────────────────────

let ruLastTap = null;
function ruTileTap(key) {
  const now = Date.now();
  const dbl = ruLastTap && ruLastTap.key === key && now - ruLastTap.t < 400;
  const panelWas = dbl ? ruLastTap.panelWas : ruPanel && ruPanel.key;
  ruLastTap = dbl ? null : { key, t: now, panelWas };
  // With the keypad open, a tap on another tile moves the keypad there.
  if (ruTyping) { ruTypeStart(key); return; }
  const x = ruFind(key);
  if (!x || x.f.error) return;
  if (dbl) {
    ruPickFx = key;
    if (panelWas === key) ruPanel = null;
    else if (!ruPanel || ruPanel.key !== key) { ruOpenPanel(key); return; }
    renderRdmUni(true);
    return;
  }
  const on = ruPickFx !== key;
  ruPickFx = on ? key : '';
  // An open fixture page follows the pick, so only one fixture identifies.
  if (on && ruPanel && ruPanel.key !== key) ruOpenPanel(key); else renderRdmUni(true);
}

// What should identify now: the picked tile's fixture, or under Follow ID the
// keypad's instead (never both), and under Follow ID every ticked one.
function ruIdWanted() {
  const s = new Set();
  if (ruTyping) { if (ruFollow) s.add(ruTyping.key); }
  else if (ruPickFx) s.add(ruPickFx);
  if (ruFollow) for (const k of ruSel) s.add(k);
  return s;
}

let ruIdRunning = false, ruIdAgain = false;
const ruIdFails = {};      // fixture key → failed offs in a row
async function ruIdSync() {
  if (ruIdRunning) { ruIdAgain = true; return; }
  if (ruRun || ruReading || (ruBatch && ruBatch.running)) return;   // it runs again from the render when that ends
  ruIdRunning = true;
  try {
    do {
      ruIdAgain = false;
      const want = ruIdWanted();
      for (const x of ruList()) {
        if (x.f.error) continue;
        let on = null;
        if (want.has(x.key) && !x.f.identify) on = true;
        // One this page turned on always gets an explicit off: the identify shown can be stale.
        else if (!want.has(x.key) && ruOwned.has(x.key)) on = false;
        if (on === null) continue;
        if (on) ruOwned.set(x.key, ruFxUrl(x));   // before sending: if the reply is lost it may still be on
        try {
          const d = await ruCall(ruFxUrl(x), 'POST', { identify: on });
          if (d.fixture) { if (d.dryRun) d.fixture.identify = on; ruReplace(x, d.fixture); }   // not sent: carry on as if it had been, so this settles
          if (!on) ruOwned.delete(x.key);
          delete ruIdFails[x.key];
        } catch (e) {
          const name = x.f.label || x.f.model || x.f.uid;
          if (on) {
            ruOwned.delete(x.key);
            if (ruPickFx === x.key) { ruPickFx = ''; ruNote(`${name}: identify failed: ${e.message}`); }
            else { ruFollow = false; ruNote(`Follow ID stopped: ${name}: ${e.message}`); }
          } else if ((ruIdFails[x.key] = (ruIdFails[x.key] || 0) + 1) >= 3) {
            delete ruIdFails[x.key];
            ruOwned.delete(x.key);
            ruNote(`Could not turn identify off on ${name}: ${e.message}. Try ID OFF.`);
          }
        }
        renderRdmUni();
        if (ruIdAgain) break;
      }
    } while (ruIdAgain);
  } finally { ruIdRunning = false; }
}

// Turns off, without waiting, every identify this page turned on: when another
// universe is picked or the page closes, so nothing is left identifying.
function ruIdRelease() {
  for (const url of ruOwned.values()) {
    fetch(url, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identify: false }) }).catch(() => {});
  }
  ruOwned.clear();
}
window.addEventListener('pagehide', ruIdRelease);

// Leaves the fixture being looked at: on another universe, or a new read of the ports.
function ruDropFixtureState() {
  ruIdRelease();
  ruPickFx = ''; ruPanel = null; ruTyping = null; ruFollow = false;
}

function ruIdOffAll() {
  const all = ruList().filter(x => !x.f.error);
  if (!all.length || ruBusy()) return;
  ruFollow = false; ruPickFx = ''; ruOwned.clear(); ruBatch = null;
  ruBatchEach('Identify off', async x => {
    const d = await ruCall(ruFxUrl(x), 'POST', { identify: false });
    if (d.dryRun && d.fixture) d.fixture.identify = false;
    return d;
  }, all);
}

// ruSend sends one edit to a fixture and puts it, as read back, into the list.
async function ruSend(x, body) {
  ruFxBusy[x.key] = 'Sending…';
  renderRdmUni(true);
  let sent = '';
  try {
    const d = await ruCall(ruFxUrl(x), 'POST', body);
    if (d.fixture) ruReplace(x, d.fixture);
    const what = Object.keys(body).map(k => k === 'identify' ? `identify ${body.identify ? 'on' : 'off'}` : k === 'start' ? `address ${body.start}` : `${k} ${body[k]}`).join(', ');
    ruNote(d.dryRun ? `DRY RUN: ${what} not sent` : `${(d.fixture && d.fixture.label) || x.f.label || x.f.uid}: ${what}`);
    sent = 'ok';
  } catch (e) {
    ruNote(`${x.f.label || x.f.uid}: ${e.message}`);
    ruSendError = e.message;
  }
  delete ruFxBusy[x.key];
  renderRdmUni(true);
  return sent === 'ok';
}
let ruSendError = '';

// ── Fixture page (beside the tiles) ─────────────────────────────────────────

async function ruOpenPanel(key) {
  if (ruTyping) { ruTypeStart(key); return; }
  if (ruPanel && ruPanel.key === key) return;
  ruPanel = { key, details: null, error: null, confirm: null, confirmParam: null, edit: null };
  renderRdmUni(true);
  await ruLoadPanel();
}

async function ruLoadPanel() {
  const p = ruPanel, x = p && ruFind(p.key);
  if (!p || !x) return;
  p.loading = true;
  renderRdmUni(true);
  try {
    const d = await ruCall(ruFxUrl(x, '/details'));
    if (ruPanel !== p) return;
    p.details = d; p.error = null;
    if (d.fixture) ruReplace(x, d.fixture);
  } catch (e) {
    if (ruPanel === p) p.error = e.message;
  }
  if (ruPanel === p) { p.loading = false; renderRdmUni(true); }
}

// What an edit would do: the channels it takes and what is wrong with it.
function ruEditCheck(x, e, list) {
  const pers = e.personalities;
  const footprint = pers ? ((pers.find(o => o.number === e.personality) || {}).footprint ?? x.f.footprint) : x.f.footprint;
  const start = Number(e.start), blank = e.start === '';
  const bad = !blank && (!Number.isInteger(start) || start < 1 || start > 512);
  let clash = '';
  if (bad) clash = 'Address must be 1-512.';
  else if (!blank && footprint) {
    const last = start + footprint - 1, hits = ruHits(list, x, start, footprint);
    clash = [hits.length ? `Would share channels with ${ruHitText(hits)}.` : '', last > 512 ? `Would run past channel 512 (to ${last}).` : ''].filter(Boolean).join(' ');
  }
  return { bad, clash, range: !blank && !bad && footprint ? `channels ${start}–${start + footprint - 1}` : '' };
}

function ruEditForm(x, list) {
  const e = ruPanel.edit, c = ruEditCheck(x, e, list), pers = e.personalities;
  const persSel = pers
    ? `<select data-ru-in="e-pers">${pers.map(o => `<option value="${o.number}" ${o.number === e.personality ? 'selected' : ''}>${o.number}: ${esc(o.name || 'personality ' + o.number)} (${o.footprint} ch)</option>`).join('')}</select>`
    : `<select disabled><option>${esc(e.persError || 'Reading personalities…')}</option></select>`;
  return `<div class="ru-edit">
      <label>ADDRESS <input type="number" inputmode="numeric" min="1" max="512" value="${esc(e.start)}" data-ru-in="e-start"></label>
      <label>LABEL <input type="text" maxlength="32" value="${esc(e.label)}" data-ru-in="e-label"></label>
      <label>PERSONALITY ${persSel}</label>
      <span id="ru-e-range" class="ru-edit-range">${esc(c.range)}</span>
      <span class="ru-edit-actions">
        <button class="btn btn-primary btn-small" id="ru-e-save" data-ru-act="p-save" ${ruFxBusy[x.key] ? 'disabled title="Saving…"' : c.bad ? 'disabled title="The address must be 1-512"' : 'title="Send the changes to the fixture"'}>SAVE</button>
        <button class="btn btn-small" data-ru-act="p-edit-cancel">CANCEL</button></span>
      <div id="ru-e-warn" class="fx-bad ru-edit-warn">${esc(c.clash)}</div></div>`;
}

async function ruEditOpen() {
  const p = ruPanel, x = p && ruFind(p.key);
  if (!x) return;
  const e = p.edit = { start: x.f.start ?? '', label: x.f.label || '', personality: x.f.personality, personalities: null };
  renderRdmUni(true);
  try { e.personalities = ruGdtfNames(x.f, (await ruCall(ruFxUrl(x, '/personalities'))).personalities); }
  catch (err) { e.persError = err.message; }
  if (ruPanel === p && p.edit === e) renderRdmUni(true);
}

async function ruEditSave() {
  const p = ruPanel, e = p && p.edit, x = p && ruFind(p.key);
  if (!e || !x || ruEditCheck(x, e, ruList()).bad) return;
  const body = {}, start = Number(e.start);
  if (e.start !== '' && start !== x.f.start) body.start = start;
  if (e.label !== (x.f.label || '')) body.label = e.label;
  if (e.personalities && e.personality !== x.f.personality) body.personality = e.personality;
  if (Object.keys(body).length && !(await ruSend(x, body))) return;
  if (ruPanel === p && p.edit === e) { p.edit = null; renderRdmUni(true); }
}

// A personality the fixture gives no name for takes its mode's name from an imported GDTF file.
function ruGdtfNames(f, personalities) {
  if (typeof sacnRdmModeName === 'function') for (const o of personalities || []) if (!o.name) o.name = sacnRdmModeName(f, o.number);
  return personalities;
}
// The fixture page's line on which imported GDTF profile the fixture is: '' when no file for its model is imported.
function ruGdtfRow(f, row) {
  if (typeof sacnRdmProfile !== 'function') return '';
  sacnProfilesWanted(() => renderRdmUni(true));
  const g = sacnRdmProfile(f);
  if (!g) return '';
  if (g.profile) return row('GDTF profile', `<span title="Matched by RDM model and ${g.by === 'personality' ? 'personality' : 'channel count'}: Patch uses this profile">${esc(g.profile.name)}</span>`);
  if (g.wrong) return row('GDTF profile', `<span title="The fixture's software may be newer or older than the file">${esc(g.wrong.rdm.mode)} has ${g.wrong.channels.length} ch in its GDTF file, the fixture reports ${f.footprint}</span>`, 'bad');
  return row('GDTF profile', `<span class="muted" title="A GDTF file for this model is imported, but none of its modes is known to be this personality">no mode matches</span>`);
}

function ruPanelHtml() {
  const p = ruPanel;
  if (!p) return '';
  const list = ruList(), x = list.find(o => o.key === p.key);
  if (!x) return '';
  const f = x.f, d = p.details;
  const head = `<div class="ru-side-head">
      <div><div class="ru-side-title">${esc(f.model || f.uid)}</div>
      <div class="ru-side-sub">${esc(f.manufacturer || '')}${f.software ? ' · fw ' + esc(f.software) : ''} · ${esc(ruWhere(x))} · ${esc(f.uid)}</div></div>
      <button class="btn btn-small" data-ru-act="p-close" title="Close the fixture page">✕</button></div>`;
  if (!d) return `<aside class="ru-side">${head}<div class="fx-note${p.error ? ' fx-warn' : ''}">${esc(p.error || 'Reading the fixture…')}</div>${p.error ? '<button class="btn btn-small" data-ru-act="p-reload">↻ TRY AGAIN</button>' : ''}</aside>`;
  const busy = ruFxBusy[p.key] || (p.loading ? 'Reading…' : '') || ruBusy();
  const dis = busy ? `disabled title="${esc(busy)}"` : '';
  const end = ruEnd(f);
  const row = (k, v, cls = '') => `<div class="ru-kv ${cls}"><span>${esc(k)}</span><span>${v}</span></div>`;

  const basics = `<div class="ru-side-sec">PATCH
      <button class="btn btn-small${f.identify ? ' btn-warn' : ''}" data-ru-act="p-id" ${dis}>${f.identify ? '◉ ID ON' : '○ ID'}</button>
      <button class="btn btn-small" data-ru-act="p-edit" ${dis || (p.edit ? 'disabled title="Being edited below"' : 'title="Change address, label or personality"')}>✎ EDIT</button></div>
    ${p.edit ? ruEditForm(x, list) : `
    ${row('Address', f.start != null ? `${f.start}${end > f.start ? '–' + end : ''}` : '—')}
    ${row('Personality', f.personality ? `${esc(f.personalityName || '')} <span class="muted">${f.personality}/${f.personalities}</span>` : '—')}
    ${row('Label', esc(f.label) || '—')}`}
    ${ruGdtfRow(f, row)}
    ${d.hours != null ? row('Hours', `${d.hours}${d.lampHours != null ? ` <span class="muted">· lamp ${d.lampHours}</span>` : ''}`) : ''}`;

  const settings = (d.settings || []).length ? '<div class="ru-side-sec">SETTINGS</div>' + d.settings.map(s => {
    const id = `ru-p-${s.pid}`;
    if (s.error) return row(s.name, `<span class="muted">${esc(s.error)}</span>`);
    if (s.readOnly) return row(s.name, esc(ruValueText(s)));
    if (s.kind === 'bool') return row(s.name, `<button class="btn btn-small${s.value ? ' ru-bool-on' : ''}" data-ru-act="p-set" data-pid="${s.pid}" data-val="${s.value ? 0 : 1}" ${dis || `title="Turn ${esc(s.name)} ${s.value ? 'off' : 'on'}"`}>${s.value ? 'ON' : 'OFF'}</button>`);
    if (s.kind === 'action') {
      // A setting the fixture takes but cannot report: nothing says what it does
      // (it could be a reset), so it asks first, in the page.
      const ask = p.confirmParam && p.confirmParam.pid === s.pid ? p.confirmParam : null;
      return row(s.name, `${ruValueInput(s, id)} <button class="btn btn-small btn-warn" data-ru-act="p-ask" data-pid="${s.pid}" ${dis || 'title="Send this to the fixture (asks first)"'}>SEND…</button>`, 'edit') +
        (ask ? `<div class="ru-confirm"><span>Send ${esc(s.name)} = ${esc(String(ask.value))}? The fixture does not say what this does, and it cannot be read back. It may act at once (a reset, a restart, a mode change).</span>
          <button class="btn btn-small btn-warn" data-ru-act="p-send" ${dis}>SEND</button>
          <button class="btn btn-small" data-ru-act="p-ask-cancel">CANCEL</button></div>` : '');
    }
    return row(s.name, `<span class="muted">${esc(ruValueText(s))}</span> ${ruValueInput(s, id)} <button class="btn btn-small" data-ru-act="p-setfrom" data-pid="${s.pid}" ${dis}>SET</button>`, 'edit');
  }).join('') : '';

  const sensors = (d.sensors || []).length ? '<div class="ru-side-sec">SENSORS</div>' + d.sensors.map(sn => {
    const out = sn.value != null && (sn.value < sn.normalMin || sn.value > sn.normalMax);
    return row(sn.name, sn.value == null ? `<span class="muted">${esc(sn.error || '—')}</span>` : `${sn.value}${sn.unit ? ' ' + esc(sn.unit) : ''}`, out ? 'bad' : '');
  }).join('') : '';

  const c = p.confirm, keep = p.keepAddr !== false;
  const actions = `<div class="ru-side-sec">FIXTURE</div><div class="ru-side-actions">
      ${d.canRestart ? `<button class="btn btn-small btn-warn" data-ru-act="p-confirm" data-kind="restart" ${dis}>RESTART…</button>` : ''}
      ${d.canFactoryReset ? `<button class="btn btn-small btn-danger" data-ru-act="p-confirm" data-kind="factory-reset" ${dis}>FACTORY RESET…</button>` : ''}
      <button class="btn btn-small" data-ru-act="p-reload" ${dis}>↻ READ AGAIN</button></div>
    ${c ? `<div class="ru-confirm">${c === 'factory-reset' ? (f.start != null ? `<button class="sel-chip${keep ? ' on' : ''}" data-ru-act="p-keep" title="${keep ? 'The address is read first and set back after the reset' : 'The address goes to the factory one too'}">${keep ? '☑' : '☐'} KEEP ADDRESS ${f.start}</button>` : '<button class="sel-chip" disabled title="This fixture has no DMX address">☐ KEEP ADDRESS</button>') : ''}<span>${c === 'restart' ? 'Restart the fixture: it goes dark and drops off the line for a moment.' : keep && f.start != null ? `Factory reset: personality, label and every setting go back to factory defaults, and the fixture may restart. Then the address goes back to ${f.start}.` : 'Factory reset: address, personality, label and every setting go back to factory defaults, and the fixture may restart.'}</span>
      <button class="btn btn-small ${c === 'restart' ? 'btn-warn' : 'btn-danger'}" data-ru-act="p-do" ${dis}>${c === 'restart' ? 'RESTART' : 'FACTORY RESET'}</button>
      <button class="btn btn-small" data-ru-act="p-confirm-cancel">CANCEL</button></div>` : ''}`;

  return `<aside class="ru-side">${head}${basics}${settings}${sensors}${actions}</aside>`;
}

async function ruPanelSet(pid, value) {
  const p = ruPanel, x = p && ruFind(p.key);
  const s = x && p.details && p.details.settings.find(o => o.pid === pid);
  if (!s || ruFxBusy[p.key]) return;
  ruFxBusy[p.key] = 'Sending…';
  renderRdmUni(true);
  try {
    const d = await ruCall(ruFxUrl(x, '/param'), 'POST', { pid, value });
    if (ruPanel === p && d.setting) {
      const i = p.details.settings.findIndex(o => o.pid === pid);
      if (i >= 0) p.details.settings[i] = { ...d.setting, text: d.setting.text || (s.kind === 'number' ? '' : s.text) };
    }
    ruNote(d.dryRun ? `DRY RUN: ${s.name} not sent` : `${s.name}: ${ruValueText(d.setting)}`);
  } catch (e) { ruNote(`${s.name}: ${e.message}`); }
  delete ruFxBusy[p.key];
  renderRdmUni(true);
}

function ruPanelValue(pid) {
  const s = ruPanel.details.settings.find(o => o.pid === pid);
  const v = s ? ruReadValue(s, `ru-p-${pid}`) : { error: 'That setting is gone' };
  if (v.error) { ruNote(v.error); return null; }
  return v;
}

async function ruPanelAction() {
  const p = ruPanel, x = p && ruFind(p.key), action = p && p.confirm;
  if (!x || !action || ruFxBusy[p.key]) return;
  p.confirm = null;
  ruFxBusy[p.key] = action === 'restart' ? 'Restarting…' : 'Factory reset…';
  renderRdmUni(true);
  try {
    const keep = action === 'factory-reset' && p.keepAddr !== false && x.f.start != null;
    const d = await ruCall(ruFxUrl(x, '/' + action), 'POST', keep ? { keepAddress: true } : {});
    if (d.fixture) ruReplace(x, d.fixture);
    ruNote(d.dryRun ? `DRY RUN: ${action} not sent${d.note ? ' (' + d.note + ')' : ''}` : `${(d.fixture && d.fixture.model) || x.f.uid}: ${action === 'restart' ? 'restarted' : 'factory reset'}${d.note ? ', ' + d.note : ''}, read back`);
  } catch (e) { ruNote(e.message); }
  delete ruFxBusy[p.key];
  if (ruPanel === p) await ruLoadPanel(); else renderRdmUni(true);
}

// ── Keypad for addresses (no text field, so the iPad keyboard never opens) ──
// Tap a tile's address: the keypad opens at the bottom of the screen. SEND & NEXT
// sends it, reads it back and moves to the next fixture on the universe, in the
// order they were in when this started, whichever node each is on.

function ruTypeStart(key) {
  const list = ruList(), x = list.find(o => o.key === key);
  if (!x || x.f.error) return;
  if (ruTyping && (ruTyping.sending || ruTyping.key === key)) return;
  if (ruPanel && ruPanel.key !== key) ruPanel = null;   // one fixture at a time: the one on the keypad
  ruPickFx = '';
  ruTyping = { key, value: x.f.start != null ? String(x.f.start) : '', fresh: true, order: (ruTyping && ruTyping.order) || list.filter(o => !o.f.error).map(o => o.key) };
  renderRdmUni(true);
}
function ruTypeMove(t, key, value) {
  const x = ruFind(key);
  ruTyping = { ...t, key, value: value !== '' && value != null ? String(value) : (x && x.f.start != null ? String(x.f.start) : ''), fresh: true, sending: false, error: '' };
  renderRdmUni(true);
}
function ruStepValue() {
  const n = Number(ruStep);
  return ruStep !== '' && Number.isInteger(n) && n >= 1 && n <= 511 ? n : null;
}
function ruSetStep(v) {
  ruStep = v === '' ? '' : String(Math.min(511, Math.max(1, v)));
  save('rdmUni.step', ruStep);
  renderRdmUni(true);
}
// Moves to the next fixture, suggesting `from` plus the step (or this fixture's
// footprint), else the next one's own address.
function ruTypeNext(t, from) {
  const i = t.order.indexOf(t.key), next = t.order.slice(i + 1).find(k => ruFind(k));
  if (!next) { ruTyping = null; ruNote('That was the last fixture on this universe.'); renderRdmUni(true); return; }
  const cur = ruFind(t.key), nx = ruFind(next);
  const step = ruStepValue() || (cur && cur.f.footprint) || null;
  let s = from != null && step ? from + step : (nx.f.start != null ? nx.f.start : '');
  if (s !== '' && (s < 1 || s > 512)) s = nx.f.start != null ? nx.f.start : '';
  ruTypeMove(t, next, s);
}
async function ruTypeCommit(done) {
  const t = ruTyping;
  if (!t || t.sending) return;
  const x = ruFind(t.key), v = Number(t.value);
  if (!x) { ruTyping = null; renderRdmUni(true); return; }
  if (t.value === '' || !Number.isInteger(v) || v < 1 || v > 512) { t.error = 'The address must be 1-512.'; renderRdmUni(true); return; }
  if (v !== x.f.start) {
    t.sending = true; t.error = '';
    const ok = await ruSend(x, { start: v });
    t.sending = false;
    if (ruTyping !== t) return;
    if (!ok) { t.fresh = true; t.error = `Not set: ${ruSendError}`; renderRdmUni(true); return; }   // stay on this one
  }
  if (done) { ruTyping = null; renderRdmUni(true); return; }
  ruTypeNext(t, v);
}
function ruKey(k) {
  const t = ruTyping;
  if (!t) return;
  if (k === 'close') { ruTyping = null; renderRdmUni(true); return; }
  if (t.sending || ruBusy()) return;
  const x = ruFind(t.key);
  if (/^\d$/.test(k)) {
    const v = t.fresh ? k : (t.value + k).replace(/^0+/, '');
    if (v.length > 3) return;
    t.value = v; t.fresh = false; t.error = '';
  } else if (k === 'back') { t.value = t.fresh ? '' : t.value.slice(0, -1); t.fresh = false; t.error = ''; }
  else if (k === 'clear') { t.value = ''; t.fresh = false; t.error = ''; }
  else if (k === 'commit') { ruTypeCommit(false); return; }
  else if (k === 'commit-done') { ruTypeCommit(true); return; }
  else if (k === 'skip') { ruTypeNext(t, x ? x.f.start : null); return; }
  else if (k === 'prev') { const i = t.order.indexOf(t.key), prev = t.order.slice(0, Math.max(i, 0)).reverse().find(o => ruFind(o)); if (prev) ruTypeMove(t, prev, ''); return; }
  else if (k === 'step-' || k === 'step+') { ruSetStep(Math.max(1, (ruStepValue() || (x && x.f.footprint) || 0) + (k === 'step+' ? 1 : -1))); return; }
  else if (k === 'step-ch') { ruSetStep(''); return; }
  renderRdmUni(true);
}

function ruStepInfo(t, x, from, step) {
  const fp = x.f.footprint || 0, use = step || fp;
  if (!use) return '<div class="ru-kp-fp"></div>';   // kept, so the keypad keeps its height
  const parts = [];
  if (step && fp) parts.push(step > fp ? `Each takes ${step} ch: ${fp} used, ${step - fp} spare` : step === fp ? `Each takes ${step} ch, none spare` : `<span class="fx-bad">Overlaps: ${fp} ch in a ${step} ch step</span>`);
  const nx = ruFind(t.order.slice(t.order.indexOf(t.key) + 1).find(k => ruFind(k)));
  if (nx && from != null) {
    const ns = from + use, ne = ns + (nx.f.footprint || 1) - 1;
    parts.push(ns > 512 ? '<span class="fx-bad">Next would start past 512</span>' : `Next: ${ns}${nx.f.footprint > 1 ? '–' + ne : ''}${ne > 512 ? ' <span class="fx-bad">(past 512)</span>' : ''} · ${esc(ruWhere(nx))}`);
  } else if (!nx) parts.push('Last fixture on this universe');
  return `<div class="ru-kp-fp">${parts.map(s => `<div>${s}</div>`).join('')}</div>`;
}

function ruKeypadHtml() {
  const t = ruTyping, list = ruList(), x = t && list.find(o => o.key === t.key);
  if (!x) return '';
  const f = x.f, v = Number(t.value);
  const valid = t.value !== '' && Number.isInteger(v) && v >= 1 && v <= 512;
  let warn = t.error || '';
  if (!warn && t.value !== '' && !valid) warn = 'The address must be 1-512.';
  else if (!warn && valid && f.footprint) {
    const last = v + f.footprint - 1, hits = ruHits(list, x, v, f.footprint);
    warn = [hits.length ? `Would share channels with ${ruHitText(hits)}.` : '', last > 512 ? `Would run past 512 (to ${last}).` : ''].filter(Boolean).join(' ');
  }
  const at = t.order.indexOf(t.key), busy = t.sending || !!ruBusy();
  const dis = busy ? 'disabled' : '';
  const step = ruStepValue();
  const key = (label, k, cls = '', off = dis) => `<button type="button" class="ru-key ${cls}" data-ru-kp="${k}" ${off}>${label}</button>`;
  return `<div class="ru-keypad" role="dialog" aria-label="Set the address">
    <div class="ru-kp-info">
      <div class="ru-kp-name">${esc(f.model || f.uid)} <span>${esc(f.label || '')}</span></div>
      <div class="ru-kp-sub">${esc(ruWhere(x))} · fixture ${at + 1} of ${t.order.length} · now ${f.start != null ? f.start + (f.footprint ? '–' + (f.start + f.footprint - 1) : '') : '—'} · ${f.footprint || 0} ch${ruFollow ? ' · identifying' : ''}</div>
      <div class="ru-kp-val${t.fresh ? ' fresh' : ''}">${esc(t.value === '' ? '—' : t.value)}<span>${valid && f.footprint ? `${v}–${v + f.footprint - 1}` : ''}</span></div>
      <div class="ru-kp-warn" title="${esc(warn)}">${t.sending ? 'Sending…' : esc(warn)}</div>
      <div class="ru-kp-step">Next = this + ${key('−', 'step-', 'sm')}<b>${step ? step : `its ${f.footprint || ''} ch`}</b>${key('+', 'step+', 'sm')}${key('CH', 'step-ch', 'sm' + (step ? '' : ' on'))}</div>
      ${ruStepInfo(t, x, valid ? v : f.start, step)}
    </div>
    <div class="ru-kp-pad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(d => key(d, d)).join('')}${key('C', 'clear', 'fn')}${key('0', '0')}${key('⌫', 'back', 'fn')}</div>
    <div class="ru-kp-act">
      ${key(t.sending ? 'SENDING…' : 'SEND &amp; NEXT', 'commit', 'go wide')}
      ${key('SEND &amp; DONE', 'commit-done', 'go2')}
      ${key('SKIP ▶', 'skip')}
      ${key('◀ BACK', 'prev', at > 0 ? '' : 'off')}
      ${key('CLOSE', 'close', '', t.sending ? 'disabled' : '')}
    </div></div>`;
}

const ruKpHost = document.createElement('div');
ruEls.body.insertAdjacentElement('afterend', ruKpHost);
let ruKpHtml = '';
ruKpHost.addEventListener('click', ev => {
  const b = ev.target.closest('[data-ru-kp]');
  if (b && !b.disabled) ruKey(b.dataset.ruKp);
});
// A real keyboard, when there is one.
document.addEventListener('keydown', e => {
  if (!ruTyping || ruEls.view.classList.contains('hidden') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (/^(INPUT|SELECT|TEXTAREA)$/.test((document.activeElement && document.activeElement.tagName) || '')) return;
  const k = /^[0-9]$/.test(e.key) ? e.key : { Backspace: 'back', Enter: 'commit', Tab: 'skip', Escape: 'close' }[e.key];
  if (k) { e.preventDefault(); ruKey(k); }
});

// ruSetBody redraws the page body, but not under a field being typed in (a page
// state push redraws often), unless the redraw is the page's own (force).
function ruSetBody(html, force) {
  if (html === ruBodyHtml) return;
  const a = document.activeElement;
  if (!force && a && ruEls.body.contains(a) && /^(INPUT|SELECT)$/.test(a.tagName) && a.type !== 'checkbox') return;
  ruBodyHtml = html;
  ruEls.body.innerHTML = html;
}
function ruSetChips(html) { if (html !== ruChipsHtml) { ruChipsHtml = html; ruEls.chips.innerHTML = html; } }

function renderRdmUni(force) {
  if (!ruEls.view || ruEls.view.classList.contains('hidden')) return;
  const nodes = fixtureNodeList(), busy = ruBusy();
  ruEls.read.disabled = !!busy || !nodes.length;
  ruEls.read.title = busy || (nodes.length ? 'Read which universe each node port outputs (changes nothing)' : 'No LumiNodes or RDM Art-Net nodes found yet. Scan on Devices.');
  ruEls.read.textContent = ruReading ? 'Reading…' : ruNodes.length ? '⟳ Read ports again' : '⟳ Read ports';
  const unis = ruUniverses();
  if (!ruReading) ruStatus(ruNodes.length ? `— ${unis.length} universe(s) on ${ruNodes.filter(n => n.ports.length).length} node(s)` : '');

  if (!ruNodes.length) {
    ruSetChips('');
    ruSetBody(`<div class="empty-state">${nodes.length ? `${nodes.length} node(s) found. Click <strong>Read ports</strong> to see the universes they output.` : 'No LumiNodes found yet. Scan on the Devices view.'}</div>`, true);
    return;
  }
  const skipped = ruNodes.filter(n => n.error);
  ruSetChips(unis.map(u => {
    const on = u.ports.filter(x => x.p.rdm).length;
    return `<button class="uni-chip${u.key === ruPick ? ' active' : ''}" data-ru-pick="${esc(u.key)}" ${busy ? `disabled title="${esc(busy)}"` : `title="${esc(u.label)}: ${u.ports.length} port(s), RDM on for ${on}"`}>${esc(u.label)} <small>${u.ports.length} port${u.ports.length === 1 ? '' : 's'} · RDM ${on}</small></button>`;
  }).join('') || '<span class="muted">No port outputs a universe.</span>');

  const u = unis.find(x => x.key === ruPick);
  const skipNote = skipped.length ? `<div class="fx-note">Not read: ${skipped.map(n => `${esc(n.name)} (${esc(n.error)})`).join('; ')}</div>` : '';
  if (!u) { ruSetBody(skipNote, force); return; }

  const offOk = u.ports.filter(({ n, p }) => !p.rdm && !ruWhyNotOn(n, p));
  const onPorts = u.ports.filter(({ p }) => p.rdm);
  const mine = onPorts.filter(({ n, p }) => ruTurnedOn.has(ruKeyOf(n, p)) && !ruWhyNotOn(n, p));
  const bz = busy ? `disabled title="${esc(busy)}"` : '';
  const btnOn = `<button class="btn btn-warn" data-ru-act="on" ${bz || (offOk.length ? `title="Turn RDM on for ${offOk.length} port(s) outputting ${esc(u.label)}, then read their fixtures. Each port's frame counters reset, and the node's search can make older fixtures flicker."` : `disabled title="${onPorts.length === u.ports.length ? 'RDM is on for every port' : 'No port here can be turned on from this page'}"`)}>RDM on for ${offOk.length} port${offOk.length === 1 ? '' : 's'}</button>`;
  const btnRead = `<button class="btn" data-ru-act="read" ${bz || (onPorts.length ? 'title="Ask every fixture on the ports with RDM on (changes nothing)"' : 'disabled title="RDM is off on every port"')}>⟳ Read fixtures</button>`;
  const btnDisc = `<button class="btn" data-ru-act="rediscover" ${bz || (onPorts.length ? `title="Search the ${onPorts.length} line(s) with RDM on again, for fixtures that were missed (still powering up), then read"` : 'disabled title="RDM is off on every port"')}>Rediscover all</button>`;
  const btnOff = `<button class="btn" data-ru-act="off" ${bz || (mine.length ? `title="Turn RDM off on the ${mine.length} port(s) this page turned on"` : 'disabled title="This page has turned RDM on for none of these ports"')}>Turn back off (${mine.length})</button>`;
  const allOff = onPorts.filter(({ n, p }) => !ruWhyNotOn(n, p));
  const btnAllOff = `<button class="btn" data-ru-act="off-all" ${bz || (allOff.length ? `title="Turn RDM off on all ${allOff.length} port(s) outputting ${esc(u.label)} that have it on, whoever turned it on. Each port's frame counters reset."` : `disabled title="${onPorts.length ? 'The ports with RDM on cannot be switched from this page' : 'RDM is off on every port'}"`)}>RDM off for all (${allOff.length})</button>`;

  const rows = u.ports.map(({ n, p }) => {
    const s = ruSlot(n, p), why = !p.rdm ? ruWhyNotOn(n, p) : '';
    const r = s.read, count = r && !r.error ? `${r.fixtures.length} fixture${r.fixtures.length === 1 ? '' : 's'}` : '';
    const st = s.busy ? `<span class="spin">${esc(s.busy)}</span>` : r && r.error ? `<span class="fx-bad">${esc(r.error)}</span>` : s.note ? `<span class="fx-warn">${esc(s.note)}</span>` : count || (p.rdm ? (p.count >= 0 ? `node lists ${p.count}` : '') : why ? `<span class="muted">${esc(why)}</span>` : '');
    return `<tr><td><b>${esc(n.name)}</b> <span class="mono muted">${esc(n.ip)}</span></td><td>${esc(n.art && p.name ? p.name : 'Port ' + p.port)}</td>
      <td class="muted">${esc(p.source || '—')}</td><td>${p.rdm ? '<span class="ru-on">On</span>' : '<span class="muted">Off</span>'}${ruTurnedOn.has(ruKeyOf(n, p)) && p.rdm ? ' <small class="muted">by this page</small>' : ''}</td><td>${st}</td></tr>`;
  }).join('');
  const list = ruList();
  // A fixture no longer read is no longer selected.
  const present = new Set(list.map(x => x.key));
  for (const k of [...ruSel]) if (!present.has(k)) ruSel.delete(k);
  if (ruPickFx && !present.has(ruPickFx)) ruPickFx = '';
  if (ruPanel && !present.has(ruPanel.key)) ruPanel = null;
  if (ruTyping && !present.has(ruTyping.key)) ruTyping = null;
  const problems = list.filter(x => x.why.length).length;
  ruSetBody(`<div class="btn-row">${btnOn}${btnRead}${btnDisc}${btnOff}${btnAllOff}</div>
    <div class="ru-wrap"><table class="scheme-table ru-ports"><thead><tr><th>Node</th><th>Port</th><th>Fed by</th><th>RDM</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>${skipNote}
    <div class="ru-layout${ruPanel ? ' with-side' : ''}"><div class="ru-main">
    <div class="fx-port-head ru-head"><span>${ruView === 'layout' && ruAllUni ? `All universes read (${new Set(list.map(x => x.u.key)).size})` : esc(u.label)}: ${list.length} fixture${list.length === 1 ? '' : 's'}${problems ? ` · <span class="fx-bad">${problems} with a problem</span>` : ''}</span>${ruViewRow(list)}</div>
    ${ruSelectRow(list)}${ruBatchBar(list)}
    ${ruView === 'layout' && list.length ? `<div id="rl-wrap">${ruLayoutHtml(list)}</div>` : list.length ? (ruView === 'tiles' ? ruTiles(list) : ruFixtureTable(list)) : `<div class="fx-note">${onPorts.length ? 'No fixtures read yet. Click Read fixtures.' : 'RDM is off on every port of this universe.'}</div>`}
    </div>${ruPanelHtml()}</div>`, force);
  const kp = ruKeypadHtml();
  if (kp !== ruKpHtml) { ruKpHtml = kp; ruKpHost.innerHTML = kp; }
  ruEls.view.classList.toggle('ru-has-keypad', !!kp);
  if (ruFollow || ruOwned.size || ruPickFx) ruIdSync();
}

ruEls.read.addEventListener('click', ruReadPorts);
ruEls.chips.addEventListener('click', ev => {
  const b = ev.target.closest('[data-ru-pick]');
  if (!b || b.disabled) return;
  if (b.dataset.ruPick !== ruPick) { ruSel = new Set(); ruBatch = null; ruDropFixtureState(); }
  ruPick = b.dataset.ruPick; save('rdmUni.pick', ruPick);
  renderRdmUni(true);
});
ruEls.body.addEventListener('click', ev => {
  const s = ev.target.closest('[data-ru-sel]');
  if (s && !s.disabled) {
    const list = ruList().filter(x => !x.f.error);
    const key = s.dataset.ruSel;
    if (key === 'none') ruSel = new Set();
    else {
      const keys = (key === 'all' ? list : list.filter(x => 'model:' + ruModelKey(x.f) === key)).map(x => x.key);
      const allIn = keys.every(k => ruSel.has(k));
      for (const k of keys) allIn ? ruSel.delete(k) : ruSel.add(k);
    }
    ruBatch = null;
    renderRdmUni(true);
    return;
  }
  const chk = ev.target.closest('[data-ru-check]');
  if (chk) {
    if (chk.disabled) return;
    const k = chk.dataset.ruCheck;
    ruSel.has(k) ? ruSel.delete(k) : ruSel.add(k);
    ruBatch = null;
    renderRdmUni(true);
    return;
  }
  const addr = ev.target.closest('[data-ru-addr]');
  if (addr) { ruTypeStart(addr.dataset.ruAddr); return; }
  const b = ev.target.closest('[data-ru-act]');
  if (!b) {
    const tile = ev.target.closest('[data-ru-tile]');
    if (tile) ruTileTap(tile.dataset.ruTile);
    return;
  }
  if (b.disabled) return;
  const u = ruPicked();
  if (!u) return;
  const act = b.dataset.ruAct, p = ruPanel, px = p && ruFind(p.key);
  if (act === 'view') { ruView = b.dataset.view; save('rdmUni.view', ruView); renderRdmUni(true); return; }
  if (act === 'follow') { ruFollow = !ruFollow; renderRdmUni(true); return; }
  if (act === 'id-off-all') { ruIdOffAll(); return; }
  if (act === 'row-id') { const x = ruFind(b.dataset.key); if (x) ruSend(x, { identify: !x.f.identify }); return; }
  if (act === 'row-open') { if (p && p.key === b.dataset.key) { ruPanel = null; renderRdmUni(true); } else ruOpenPanel(b.dataset.key); return; }
  if (act.startsWith('p-')) {
    if (!p) return;
    const pid = +b.dataset.pid;
    if (act === 'p-close') ruPanel = null;
    else if (act === 'p-reload') { ruLoadPanel(); return; }
    else if (act === 'p-id') { if (px) ruSend(px, { identify: !px.f.identify }); return; }
    else if (act === 'p-edit') { ruEditOpen(); return; }
    else if (act === 'p-save') { ruEditSave(); return; }
    else if (act === 'p-edit-cancel') p.edit = null;
    else if (act === 'p-set') { ruPanelSet(pid, +b.dataset.val); return; }
    else if (act === 'p-setfrom') { const v = ruPanelValue(pid); if (v) ruPanelSet(pid, v.value); return; }
    else if (act === 'p-ask') { const v = ruPanelValue(pid); if (!v) return; p.confirmParam = { pid, value: v.value }; }
    else if (act === 'p-send') { const c = p.confirmParam; p.confirmParam = null; if (c) { ruPanelSet(c.pid, c.value); return; } }
    else if (act === 'p-ask-cancel') p.confirmParam = null;
    else if (act === 'p-confirm') p.confirm = b.dataset.kind;
    else if (act === 'p-confirm-cancel') p.confirm = null;
    else if (act === 'p-keep') p.keepAddr = p.keepAddr === false;
    else if (act === 'p-do') { ruPanelAction(); return; }
    renderRdmUni(true);
    return;
  }
  if (act === 'on') ruSetRDM(u.ports.filter(({ n, p }) => !p.rdm && !ruWhyNotOn(n, p)), true);
  else if (act === 'off') ruSetRDM(u.ports.filter(({ n, p }) => p.rdm && ruTurnedOn.has(ruKeyOf(n, p)) && !ruWhyNotOn(n, p)), false);
  else if (act === 'off-all') ruSetRDM(u.ports.filter(({ n, p }) => p.rdm && !ruWhyNotOn(n, p)), false);
  else if (act === 'read') ruReadAll(u.ports.filter(({ p }) => p.rdm));
  else if (act === 'rediscover') ruRediscover(u.ports.filter(({ p }) => p.rdm));
  else if (act === 'b-id') ruBatchIdentify(b.dataset.on === '1');
  else if (act === 'b-open') { if (ruBatch && ruBatch.kind === b.dataset.kind) { ruBatch = null; renderRdmUni(true); } else ruBatchOpen(b.dataset.kind); }
  else if (act === 'b-cancel') { ruBatch = null; renderRdmUni(true); }
  else if (act === 'b-stop') { if (ruBatch) ruBatch.stop = true; renderRdmUni(true); }
  else if (act === 'b-keep') { ruBatch.keepAddr = ruBatch.keepAddr === false; renderRdmUni(true); }
  else if (act === 'b-run') ruBatchRun();
});
ruEls.body.addEventListener('change', ev => {
  const t = ev.target;
  if (t.dataset.ruFx) { t.checked ? ruSel.add(t.dataset.ruFx) : ruSel.delete(t.dataset.ruFx); ruBatch = null; renderRdmUni(true); return; }
  const k = t.dataset.ruIn;
  if (k === 'e-pers' && ruPanel && ruPanel.edit) { ruPanel.edit.personality = +t.value; renderRdmUni(true); return; }
  if (!k || !ruBatch) return;
  if (k === 'pers') ruBatch.pers = +t.value;
  if (k === 'pid') { ruBatch.pid = +t.value; renderRdmUni(true); }
  if (k === 'mode') { ruBatch.mode = +t.value; renderRdmUni(true); }
  if (k === 'order' || k === 'corner') { ruBatch[k] = t.value; renderRdmUni(true); }
});
// Typing in from / every updates the preview and the button in place: a full
// redraw would replace the field under the cursor.
ruEls.body.addEventListener('input', ev => {
  const k = ev.target.dataset.ruIn, b = ruBatch;
  // The fixture page's edit form: the range, warning and Save follow the typing in place.
  if ((k === 'e-start' || k === 'e-label') && ruPanel && ruPanel.edit) {
    ruPanel.edit[k === 'e-start' ? 'start' : 'label'] = ev.target.value;
    const x = ruFind(ruPanel.key), c = x && ruEditCheck(x, ruPanel.edit, ruList());
    if (c && $('ru-e-warn')) {
      $('ru-e-warn').textContent = c.clash; $('ru-e-range').textContent = c.range;
      $('ru-e-save').disabled = c.bad; $('ru-e-save').title = c.bad ? 'The address must be 1-512' : 'Send the changes to the fixture';
    }
    return;
  }
  if ((k !== 'start' && k !== 'gap') || !b || b.kind !== 'readdress') return;
  b[k] = ev.target.value === '' ? null : Number(ev.target.value);
  const list = ruList();
  $('ru-ra-preview').innerHTML = ruReaddressPreview(list, b);
  if ($('rl-wrap')) $('rl-wrap').innerHTML = ruLayoutHtml(list);   // the squares show old → new
  $('ru-ra-go-slot').innerHTML = ruReaddressGo(ruReaddressPlan(list, b), b.running ? 'disabled title="Running…"' : '');
});
