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
  if (ruReading || ruRun) return;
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
  if (ruRun || !items.length) return;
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
  if (ruRun || !items.length) return;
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
    for (const f of r.fixtures) all.push({ f, n, p });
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

function ruFixtureTable(list) {
  if (!list.length) return '';
  return `<div class="fx-port ru-fx"><table class="fx-table cards"><thead><tr><th>Addr</th><th>Ch</th><th>Personality</th><th>Manufacturer</th><th>Model</th><th>Label</th><th>Node · port</th></tr></thead><tbody>` +
    list.map(({ f, n, p, why }) => {
      const end = f.start != null && f.footprint ? f.start + f.footprint - 1 : null;
      const pers = f.personality ? (f.personalityName ? `${esc(f.personalityName)} <span class="muted">${f.personality}/${f.personalities}</span>` : `${f.personality} of ${f.personalities}`) : '—';
      const cls = f.error ? 'fx-err' : why.length ? 'fx-clash' : '';
      return `<tr class="${cls}${why.length ? ' fx-has-why' : ''}" title="UID ${esc(f.uid)}">
        <td class="fx-num fx-addr">${f.start != null ? f.start + (end > f.start ? `<span class="muted">–${end}</span>` : '') : '—'}</td>
        <td class="fx-num" data-l="Ch">${f.error && !f.footprint ? '—' : f.footprint}</td><td class="fx-pers">${pers}</td>
        <td class="fx-maker">${esc(f.manufacturer) || '—'}</td><td class="fx-model">${esc(f.model) || '—'}</td>
        <td data-l="Label">${esc(f.label) || (f.error ? esc(f.uid) : '—')}</td><td data-l="Node">${esc(n.name)} · ${esc(p.name && n.art ? p.name : 'port ' + p.port)}</td></tr>` +
        (why.length ? `<tr class="${cls} fx-why-row"><td></td><td colspan="6" class="fx-why">${esc(why.join('. '))}</td></tr>` : '');
    }).join('') + '</tbody></table></div>';
}

function renderRdmUni() {
  if (!ruEls.view || ruEls.view.classList.contains('hidden')) return;
  const nodes = fixtureNodeList();
  ruEls.read.disabled = ruReading || !!ruRun || !nodes.length;
  ruEls.read.title = ruReading ? 'Reading…' : ruRun ? ruRun : nodes.length ? 'Read which universe each node port outputs (changes nothing)' : 'No LumiNodes or RDM Art-Net nodes found yet. Scan on Devices.';
  ruEls.read.textContent = ruReading ? 'Reading…' : ruNodes.length ? '⟳ Read ports again' : '⟳ Read ports';
  const unis = ruUniverses();
  if (!ruReading) ruStatus(ruNodes.length ? `— ${unis.length} universe(s) on ${ruNodes.filter(n => n.ports.length).length} node(s)` : '');

  if (!ruNodes.length) {
    ruEls.chips.innerHTML = '';
    ruEls.body.innerHTML = `<div class="empty-state">${nodes.length ? `${nodes.length} node(s) found. Click <strong>Read ports</strong> to see the universes they output.` : 'No LumiNodes found yet. Scan on the Devices view.'}</div>`;
    return;
  }
  const skipped = ruNodes.filter(n => n.error);
  ruEls.chips.innerHTML = unis.map(u => {
    const on = u.ports.filter(x => x.p.rdm).length;
    return `<button class="uni-chip${u.key === ruPick ? ' active' : ''}" data-ru-pick="${esc(u.key)}" ${ruRun ? `disabled title="${esc(ruRun)}"` : `title="${esc(u.label)}: ${u.ports.length} port(s), RDM on for ${on}"`}>${esc(u.label)} <small>${u.ports.length} port${u.ports.length === 1 ? '' : 's'} · RDM ${on}</small></button>`;
  }).join('') || '<span class="muted">No port outputs a universe.</span>';

  const u = unis.find(x => x.key === ruPick);
  const skipNote = skipped.length ? `<div class="fx-note">Not read: ${skipped.map(n => `${esc(n.name)} (${esc(n.error)})`).join('; ')}</div>` : '';
  if (!u) { ruEls.body.innerHTML = skipNote; return; }

  const offOk = u.ports.filter(({ n, p }) => !p.rdm && !ruWhyNotOn(n, p));
  const onPorts = u.ports.filter(({ p }) => p.rdm);
  const mine = onPorts.filter(({ n, p }) => ruTurnedOn.has(ruKeyOf(n, p)) && !ruWhyNotOn(n, p));
  const busy = ruRun || ruReading ? `disabled title="${esc(ruRun || 'Reading…')}"` : '';
  const btnOn = `<button class="btn btn-warn" data-ru-act="on" ${busy || (offOk.length ? `title="Turn RDM on for ${offOk.length} port(s) outputting ${esc(u.label)}, then read their fixtures. Each port's frame counters reset, and the node's search can make older fixtures flicker."` : `disabled title="${onPorts.length === u.ports.length ? 'RDM is on for every port' : 'No port here can be turned on from this page'}"`)}>RDM on for ${offOk.length} port${offOk.length === 1 ? '' : 's'}</button>`;
  const btnRead = `<button class="btn" data-ru-act="read" ${busy || (onPorts.length ? 'title="Ask every fixture on the ports with RDM on (changes nothing)"' : 'disabled title="RDM is off on every port"')}>⟳ Read fixtures</button>`;
  const btnOff = `<button class="btn" data-ru-act="off" ${busy || (mine.length ? `title="Turn RDM off on the ${mine.length} port(s) this page turned on"` : 'disabled title="This page has turned RDM on for none of these ports"')}>Turn back off (${mine.length})</button>`;

  const rows = u.ports.map(({ n, p }) => {
    const s = ruSlot(n, p), why = !p.rdm ? ruWhyNotOn(n, p) : '';
    const r = s.read, count = r && !r.error ? `${r.fixtures.length} fixture${r.fixtures.length === 1 ? '' : 's'}` : '';
    const st = s.busy ? `<span class="spin">${esc(s.busy)}</span>` : r && r.error ? `<span class="fx-bad">${esc(r.error)}</span>` : s.note ? `<span class="fx-warn">${esc(s.note)}</span>` : count || (p.rdm ? (p.count >= 0 ? `node lists ${p.count}` : '') : why ? `<span class="muted">${esc(why)}</span>` : '');
    return `<tr><td><b>${esc(n.name)}</b> <span class="mono muted">${esc(n.ip)}</span></td><td>${esc(n.art && p.name ? p.name : 'Port ' + p.port)}</td>
      <td class="muted">${esc(p.source || '—')}</td><td>${p.rdm ? '<span class="ru-on">On</span>' : '<span class="muted">Off</span>'}${ruTurnedOn.has(ruKeyOf(n, p)) && p.rdm ? ' <small class="muted">by this page</small>' : ''}</td><td>${st}</td></tr>`;
  }).join('');
  const list = ruFixtures(u);
  const problems = list.filter(x => x.why.length).length;
  ruEls.body.innerHTML = `<div class="btn-row">${btnOn}${btnRead}${btnOff}</div>
    <div class="ru-wrap"><table class="scheme-table ru-ports"><thead><tr><th>Node</th><th>Port</th><th>Fed by</th><th>RDM</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>${skipNote}
    <div class="fx-port-head ru-head">${esc(u.label)}: ${list.length} fixture${list.length === 1 ? '' : 's'}${problems ? ` · <span class="fx-bad">${problems} with a problem</span>` : ''}</div>
    ${ruFixtureTable(list) || `<div class="fx-note">${onPorts.length ? 'No fixtures read yet. Click Read fixtures.' : 'RDM is off on every port of this universe.'}</div>`}`;
}

ruEls.read.addEventListener('click', ruReadPorts);
ruEls.chips.addEventListener('click', ev => {
  const b = ev.target.closest('[data-ru-pick]');
  if (!b || b.disabled) return;
  ruPick = b.dataset.ruPick; save('rdmUni.pick', ruPick);
  renderRdmUni();
});
ruEls.body.addEventListener('click', ev => {
  const b = ev.target.closest('[data-ru-act]');
  if (!b || b.disabled) return;
  const u = ruUniverses().find(x => x.key === ruPick);
  if (!u) return;
  if (b.dataset.ruAct === 'on') ruSetRDM(u.ports.filter(({ n, p }) => !p.rdm && !ruWhyNotOn(n, p)), true);
  if (b.dataset.ruAct === 'off') ruSetRDM(u.ports.filter(({ n, p }) => p.rdm && ruTurnedOn.has(ruKeyOf(n, p)) && !ruWhyNotOn(n, p)), false);
  if (b.dataset.ruAct === 'read') ruReadAll(u.ports.filter(({ p }) => p.rdm));
});
