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
// Turning RDM on resets a port's frame counters, and the node's search of the line
// can make older fixtures flicker. The page remembers the ports it turned on (for
// this browser tab) and Turn back off switches off those, and only those.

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
    for (const f of r.fixtures) all.push({ f, n, p, key: ruFxKey(n, p, f.uid) });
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
function ruValueInput(s) {
  if (s.kind === 'bool') return `<select id="ru-b-val"><option value="1" ${s.value === 1 ? 'selected' : ''}>On</option><option value="0" ${s.value === 0 ? 'selected' : ''}>Off</option></select>`;
  if (s.kind === 'choice') return `<select id="ru-b-val">${(s.choices || []).map((c, i) => `<option value="${s.min + i}" ${s.value === s.min + i ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>`;
  if (s.kind === 'text') return `<input id="ru-b-val" type="text" maxlength="${s.maxLen || 32}" value="${esc(s.text || '')}">`;
  return `<input id="ru-b-val" type="number" min="${s.min}" max="${s.max}" value="${s.value ?? s.default ?? s.min}" title="${s.min}-${s.max}">`;
}
function ruReadValue(s) {
  const el = $('ru-b-val'), raw = el ? el.value : '';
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
  const sel = ruSelected(list).filter(x => !x.f.error && x.f.start != null)
    .sort((x, y) => x.f.start - y.f.start || x.f.uid.localeCompare(y.f.uid));
  const mode = b.mode && b.options ? b.options.find(o => o.number === b.mode) : null;
  const rows = [];
  let at = b.start, block = '';
  for (const x of sel) {
    const footprint = mode ? mode.footprint : x.f.footprint;
    rows.push({ x, start: at, footprint, personality: mode ? mode.number : 0 });
    if (b.gap && b.gap < footprint && !block) block = `Spacing ${b.gap} is less than the ${footprint} channels each one takes`;
    at += b.gap || footprint;
  }
  const last = rows[rows.length - 1], end = last ? last.start + Math.max(last.footprint, 1) - 1 : 0;
  if (!Number.isInteger(b.start) || b.start < 1 || b.start > 512) block = 'Start at an address from 1 to 512';
  else if (b.gap != null && (!Number.isInteger(b.gap) || b.gap < 1 || b.gap > 512)) block = 'Spacing takes 1 to 512 channels';
  else if (end > 512) block = `The last one would end at ${end}, past channel 512`;
  const others = list.filter(o => !ruSel.has(o.key) && o.f.start != null && o.f.footprint);
  const hits = others.filter(o => rows.some(r => r.footprint && r.start <= o.f.start + o.f.footprint - 1 && o.f.start <= r.start + r.footprint - 1));
  return { rows, end, block, hits, skipped: ruSelected(list).length - rows.length };
}
function ruReaddressPreview(list, b) {
  const p = ruReaddressPlan(list, b);
  if (!p.rows.length) return '<span class="fx-warn">None of them has a DMX address.</span>';
  const warn = [p.block,
    p.hits.length ? `Would share channels with ${p.hits.map(o => `${o.f.label || o.f.model || o.f.uid} (${o.f.start}–${o.f.start + o.f.footprint - 1}, ${o.n.name} port ${o.p.port})`).join(', ')}, not selected.` : '',
    p.skipped ? `${p.skipped} without an address left as they are.` : ''].filter(Boolean).join(' ');
  return `<span>${p.rows.length} in patch order, ${p.rows[0].start}–${p.end}: ${p.rows.map(r => `${r.x.f.start}→${r.start}`).join(' · ')}</span>${warn ? ` <span class="fx-warn">${esc(warn)}</span>` : ''}`;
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
  const u = ruPicked(), list = u ? ruFixtures(u) : [], sel = ruSelected(list);
  if (!sel.length || ruBusy()) return;
  ruBatch = { kind };
  const b = ruBatch, first = sel[0];
  if (kind === 'readdress') {
    const addressed = sel.filter(x => x.f.start != null && !x.f.error);
    Object.assign(b, { mode: 0, start: addressed.length ? Math.min(...addressed.map(x => x.f.start)) : 1, gap: null, options: null });
  }
  if (kind === 'factory') b.keepAddr = true;
  renderRdmUni(true);
  if (kind === 'readdress' && !ruSameModel(sel)) return;   // mixed models: each keeps its own mode
  if (kind === 'factory') return;
  try {
    if (kind === 'personality' || kind === 'readdress') {
      const d = await ruCall(ruFxUrl(first, '/personalities'));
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
  const items = only || ruSelected(ruFixtures(u)).filter(x => !x.f.error);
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
  const list = ruFixtures(u);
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

function ruFixtureTable(list) {
  if (!list.length) return '';
  const busy = ruBusy();
  return `<div class="fx-port ru-fx"><table class="fx-table cards"><thead><tr><th></th><th>Addr</th><th>Ch</th><th>Personality</th><th>Manufacturer</th><th>Model</th><th>Label</th><th>Node · port</th></tr></thead><tbody>` +
    list.map(({ f, n, p, why, key }) => {
      const end = f.start != null && f.footprint ? f.start + f.footprint - 1 : null;
      const pers = f.personality ? (f.personalityName ? `${esc(f.personalityName)} <span class="muted">${f.personality}/${f.personalities}</span>` : `${f.personality} of ${f.personalities}`) : '—';
      const cls = f.error ? 'fx-err' : why.length ? 'fx-clash' : '';
      const st = ruFxStatus[key];
      const tick = `<input type="checkbox" data-ru-fx="${esc(key)}" ${ruSel.has(key) ? 'checked' : ''} ${f.error ? 'disabled title="This fixture did not answer"' : busy ? `disabled title="${esc(busy)}"` : 'title="Select for the actions above"'}>`;
      return `<tr class="${cls}${why.length ? ' fx-has-why' : ''}${ruSel.has(key) ? ' ru-picked' : ''}" title="UID ${esc(f.uid)}">
        <td class="ru-tick">${tick}</td>
        <td class="fx-num fx-addr">${f.start != null ? f.start + (end > f.start ? `<span class="muted">–${end}</span>` : '') : '—'}${f.identify ? ' <span class="ru-id" title="Identifying">ID</span>' : ''}</td>
        <td class="fx-num" data-l="Ch">${f.error && !f.footprint ? '—' : f.footprint}</td><td class="fx-pers">${pers}</td>
        <td class="fx-maker">${esc(f.manufacturer) || '—'}</td><td class="fx-model">${esc(f.model) || '—'}</td>
        <td data-l="Label">${esc(f.label) || (f.error ? esc(f.uid) : '—')}${st ? `<div class="ru-st ru-st-${st.state}">${st.state === 'busy' ? '<span class="spin">' + esc(st.text) + '</span>' : esc(st.text)}</div>` : ''}</td>
        <td data-l="Node">${esc(n.name)} · ${esc(p.name && n.art ? p.name : 'port ' + p.port)}</td></tr>` +
        (why.length ? `<tr class="${cls} fx-why-row"><td></td><td colspan="7" class="fx-why">${esc(why.join('. '))}</td></tr>` : '');
    }).join('') + '</tbody></table></div>';
}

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

  const rows = u.ports.map(({ n, p }) => {
    const s = ruSlot(n, p), why = !p.rdm ? ruWhyNotOn(n, p) : '';
    const r = s.read, count = r && !r.error ? `${r.fixtures.length} fixture${r.fixtures.length === 1 ? '' : 's'}` : '';
    const st = s.busy ? `<span class="spin">${esc(s.busy)}</span>` : r && r.error ? `<span class="fx-bad">${esc(r.error)}</span>` : s.note ? `<span class="fx-warn">${esc(s.note)}</span>` : count || (p.rdm ? (p.count >= 0 ? `node lists ${p.count}` : '') : why ? `<span class="muted">${esc(why)}</span>` : '');
    return `<tr><td><b>${esc(n.name)}</b> <span class="mono muted">${esc(n.ip)}</span></td><td>${esc(n.art && p.name ? p.name : 'Port ' + p.port)}</td>
      <td class="muted">${esc(p.source || '—')}</td><td>${p.rdm ? '<span class="ru-on">On</span>' : '<span class="muted">Off</span>'}${ruTurnedOn.has(ruKeyOf(n, p)) && p.rdm ? ' <small class="muted">by this page</small>' : ''}</td><td>${st}</td></tr>`;
  }).join('');
  const list = ruFixtures(u);
  // A fixture no longer read is no longer selected.
  const present = new Set(list.map(x => x.key));
  for (const k of [...ruSel]) if (!present.has(k)) ruSel.delete(k);
  const problems = list.filter(x => x.why.length).length;
  ruSetBody(`<div class="btn-row">${btnOn}${btnRead}${btnDisc}${btnOff}</div>
    <div class="ru-wrap"><table class="scheme-table ru-ports"><thead><tr><th>Node</th><th>Port</th><th>Fed by</th><th>RDM</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>${skipNote}
    <div class="fx-port-head ru-head">${esc(u.label)}: ${list.length} fixture${list.length === 1 ? '' : 's'}${problems ? ` · <span class="fx-bad">${problems} with a problem</span>` : ''}</div>
    ${ruSelectRow(list)}${ruBatchBar(list)}
    ${ruFixtureTable(list) || `<div class="fx-note">${onPorts.length ? 'No fixtures read yet. Click Read fixtures.' : 'RDM is off on every port of this universe.'}</div>`}`, force);
}

ruEls.read.addEventListener('click', ruReadPorts);
ruEls.chips.addEventListener('click', ev => {
  const b = ev.target.closest('[data-ru-pick]');
  if (!b || b.disabled) return;
  if (b.dataset.ruPick !== ruPick) { ruSel = new Set(); ruBatch = null; }
  ruPick = b.dataset.ruPick; save('rdmUni.pick', ruPick);
  renderRdmUni(true);
});
ruEls.body.addEventListener('click', ev => {
  const s = ev.target.closest('[data-ru-sel]');
  if (s && !s.disabled) {
    const u = ruPicked(), list = u ? ruFixtures(u).filter(x => !x.f.error) : [];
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
  const b = ev.target.closest('[data-ru-act]');
  if (!b || b.disabled) return;
  const u = ruPicked();
  if (!u) return;
  const act = b.dataset.ruAct;
  if (act === 'on') ruSetRDM(u.ports.filter(({ n, p }) => !p.rdm && !ruWhyNotOn(n, p)), true);
  else if (act === 'off') ruSetRDM(u.ports.filter(({ n, p }) => p.rdm && ruTurnedOn.has(ruKeyOf(n, p)) && !ruWhyNotOn(n, p)), false);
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
  if (!k || !ruBatch) return;
  if (k === 'pers') ruBatch.pers = +t.value;
  if (k === 'pid') { ruBatch.pid = +t.value; renderRdmUni(true); }
  if (k === 'mode') { ruBatch.mode = +t.value; renderRdmUni(true); }
});
// Typing in from / every updates the preview and the button in place: a full
// redraw would replace the field under the cursor.
ruEls.body.addEventListener('input', ev => {
  const k = ev.target.dataset.ruIn, b = ruBatch;
  if ((k !== 'start' && k !== 'gap') || !b || b.kind !== 'readdress') return;
  b[k] = ev.target.value === '' ? null : Number(ev.target.value);
  const u = ruPicked(), list = u ? ruFixtures(u) : [];
  $('ru-ra-preview').innerHTML = ruReaddressPreview(list, b);
  $('ru-ra-go-slot').innerHTML = ruReaddressGo(ruReaddressPlan(list, b), b.running ? 'disabled title="Running…"' : '');
});
