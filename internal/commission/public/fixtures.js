'use strict';
// Fixtures view: every RDM fixture on every LumiNode in the device list, and on
// every other maker's Art-Net node found by an ArtPoll that does RDM, read
// through the node configure API (/api/node/<ip>/rdm..., /api/artnode/<ip>/rdm...),
// which only exists in a tool that mounts the configure page. Reading asks each
// fixture over Art-Net RDM and changes nothing; RDM is turned on per port on a
// LumiNode's RDM tab, and at another maker's node itself.

const fxEls = {
  view: $('fixturesView'), status: $('fixturesStatus'), body: $('fixturesList'), banner: $('fixturesBanner'),
  read: $('btnReadFixtures'), note: $('fixturesNote'), patchAll: $('fixturesPatchAll'), csv: $('btnFixturesCsv'), clashes: $('fixturesClashesOnly'),
};

// Per node: { name, ip, id, ports: [...], read: { port: result }, error, at }
let fixtureNodes = [];
let fixturesReading = false;
let fxPatching = 0;            // the universe Patch all is working on, or 0

function fixtureNodeList() {
  const lumi = (state && state.devices || []).filter(d => d.apiKind === 'luminode' && d.ip);
  const art = (state && state.artnet && state.artnet.nodes || [])
    .filter(n => !n.listed && n.rdm && n.ports.some(p => p.output))
    .map(n => ({ id: 'artnet:' + n.ip, ip: n.ip, name: n.shortName || n.ip, maker: n.maker, sharedIp: n.sharedIp, art: true }));
  return [...lumi, ...art];
}

// fxBase is where a node's RDM requests go.
function fxBase(n) { return (n.art ? '/api/artnode/' : '/api/node/') + n.ip; }

function fixtureWhyNot(d) {
  if (d.art) return d.sharedIp ? `Another node answers at ${d.ip} too, so this computer cannot tell them apart` : '';
  if (inRunningJob(d.id)) return 'An address or reset job has this node';
  if (d.sharedIp) return d.otherOnIp ? `Another device answers at ${d.ip}` : `Shares ${d.ip} with another device`;
  if (!d.reachable) return 'This computer cannot reach it';
  return '';
}

async function readAllFixtures() {
  if (fixturesReading) return;
  const devs = fixtureNodeList();
  fixturesReading = true;
  fixtureNodes = devs.map(d => ({ name: d.name || d.serial, ip: d.ip, id: d.id, art: !!d.art, maker: d.maker, ports: [], read: {}, error: fixtureWhyNot(d), skipped: !!fixtureWhyNot(d) }));
  renderFixtures();
  let done = 0;
  const one = async n => {
    if (n.skipped) return;
    try {
      const d = await fxCall(`${fxBase(n)}/rdm`);
      n.ports = d.ports || [];
      n.artnet = d.artnet;
      for (const p of n.ports.filter(p => p.rdm)) {
        try {
          n.read[p.port] = await fxCall(`${fxBase(n)}/rdm/${p.port}/fixtures`);
        } catch (e) {
          n.read[p.port] = { error: e.message, fixtures: [] };
        }
        const other = ruNodes.find(o => o.id === n.id && o.ip === n.ip);
        if (other && other.ports.some(q => q.port === p.port && q.source === p.source && q.universe === p.universe)) {
          ruSlot(other,p).read = n.read[p.port];
        }
        renderFixtures();
      }
    } catch (e) {
      n.error = e.message;
    }
    n.at = new Date();
    done++;
    fxEls.status.textContent = `— reading ${done} of ${fixtureNodes.filter(x => !x.skipped).length} nodes…`;
    renderFixtures();
  };
  // Nodes in parallel, a few at a time; each node's ports one after another (the server does one RDM request at a time per node).
  const queue = [...fixtureNodes];
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => { while (queue.length) await one(queue.shift()); }));
  fixturesReading = false;
  opsReadAt = Date.now();
  flLostRead();
  renderFixtures();
}

function fxCall(url) { return operatorRequest(url); }

function fxProblems(f, all) {
  const out = [];
  if (f.error) out.push(f.error);
  if (f.overlaps && f.overlaps.length) {
    out.push('Shares channels with ' + f.overlaps.map(u => {
      const o = all.find(x => x.uid === u);
      return o ? `${o.label || o.model || u} (${o.start})` : u;
    }).join(', '));
  }
  if (f.pastEnd) out.push('Runs past channel 512');
  return out;
}

function fxUniverse(u) { return u >= 0 ? `${u >> 8 & 0x7f}:${u >> 4 & 0xf}:${u & 0xf} (${u})` : 'none'; }

// The sACN universe a port outputs, for patching a fixture on sACN control: what
// feeds the port when that is sACN, else the port's Art-Net number (the two match
// on a LumiNode). 0 when there is none, and for another maker's node, which does
// not say which sACN universe feeds a port.
function fxSacnUniverse(p) {
  if (/^Art-Net /.test(p.source || '')) return 0;
  const m = /sACN U(\d+)/.exec(p.source || '');
  return m ? Number(m[1]) : p.universe >= 1 ? p.universe : 0;
}

// Why a fixture cannot be patched on sACN control, or '' when it can.
function fxNoPatch(f, universe) {
  return f.error ? 'This fixture did not answer' : f.start == null || !f.footprint ? 'It has no DMX address' : !universe ? 'This port has no known sACN universe' : '';
}

// Every fixture read, by the sACN universe its port outputs: what Patch all works
// through. A universe on two ports, or on two nodes, is one entry.
function fxByUniverse() {
  const by = new Map();
  for (const n of fixtureNodes) for (const p of n.ports.filter(p => p.rdm)) {
    const res = n.read[p.port], u = fxSacnUniverse(p);
    if (!u || !res || res.error) continue;
    if (!by.has(u)) by.set(u, []);
    for (const f of res.fixtures) by.get(u).push({ f, n, p });
  }
  return [...by].sort((a, b) => a[0] - b[0]);
}

// Patch every fixture read on one universe, in address order, one after another:
// the first of a model makes (or finds) its profile and the rest use it.
async function fxPatchAll(universe) {
  if (fxPatching || typeof sacnPatchOne !== 'function') return;
  const entry = fxByUniverse().find(([u]) => u === universe);
  if (!entry) return;
  const items = [...entry[1]].sort((a, b) => (a.f.start ?? 999) - (b.f.start ?? 999));
  if (!await operatorDialog('Patch ' + items.length + ' discovered fixtures on U' + universe + '? Running output can send new levels immediately.')) return;
  fxPatching = universe;
  try { soApply(await fxCall('/api/sacn/out')); }
  catch (e) { fxPatching = 0; fxEls.note.textContent = e.message; renderFixtures(); return; }
  renderFixtures();
  let patched = 0, already = 0; const made = new Set(), not = [];
  for (let i = 0; i < items.length; i++) {
    const { f, n, p } = items[i], who = f.label || f.model || f.uid;
    fxEls.note.textContent = `› Universe ${universe}: patching ${i + 1} of ${items.length}…`;
    const why = fxNoPatch(f, universe);
    if (why) { not.push(`${who} (${why[0].toLowerCase() + why.slice(1)})`); continue; }
    try {
      const r = await sacnPatchOne(f, universe, `${fxBase(n)}/rdm/${p.port}/fixture/${encodeURIComponent(f.uid)}/slots`);
      if (r.status === 'already') already++; else patched++;
      if (r.made) made.add(r.profile);
    } catch (e) { not.push(`${who} (${e.message})`); }
  }
  const s = k => k === 1 ? '' : 's';
  fxEls.note.textContent = `› Universe ${universe}: patched ${patched} fixture${s(patched)}` +
    (already ? `, ${already} already in the patch` : '') +
    (made.size ? `. New profile${s(made.size)}: ${[...made].join(', ')}` : patched ? '. No new profile was needed' : '') +
    (not.length ? `. Not patched: ${not.join('; ')}` : '') + '.';
  fxPatching = 0;
  renderFixtures();
}

function fxRenderPatchAll() {
  const groups = fxByUniverse(), can = typeof sacnPatchOne === 'function';
  const sig = JSON.stringify([groups.map(([u, items]) => [u, items.length, items.filter(x => !fxNoPatch(x.f, u)).length]), fxPatching, fixturesReading]);
  if (sig === fxRenderPatchAll.sig) return;
  fxRenderPatchAll.sig = sig;
  if (!groups.length) {
    fxEls.patchAll.innerHTML = `<span class="muted">Patch all on sACN control:</span> <button class="btn btn-small" disabled title="${fixtureNodes.length ? 'No fixtures were read on a port with an sACN universe' : 'Read the fixtures first'}">Patch all</button>`;
    return;
  }
  fxEls.patchAll.innerHTML = `<span class="muted">Patch all on sACN control:</span> ` + groups.map(([u, items]) => {
    const ok = items.filter(x => !fxNoPatch(x.f, u)).length;
    const why = !can ? 'sACN control is not part of this tool' : fixturesReading ? 'Reading…' : fxPatching ? `Patching universe ${fxPatching}…` : !ok ? 'None of its fixtures has a DMX address' : '';
    return `<button class="btn btn-small" data-patch-all="${u}" ${why ? `disabled title="${why}"` : `title="Add the ${ok} fixture${ok === 1 ? '' : 's'} read on universe ${u} to the sACN control patch, each at its own address. Fixtures already there are left alone, and a profile is only made when none fits. Running output can send new levels immediately."`}>${fxPatching === u ? 'Patching…' : `Universe ${u} · ${items.length} fixture${items.length === 1 ? '' : 's'}`}</button>`;
  }).join(' ');
}

function fxTable(fixtures, clashesOnly, n, p) {
  const p0 = p, universe = p0 ? fxSacnUniverse(p0) : 0;
  const problems = fixtures.map(f => fxProblems(f, fixtures));
  const shown = fixtures.map((f, i) => [f, problems[i]]).filter(([, p]) => !clashesOnly || p.length);
  if (!shown.length) return '';
  // A problem goes on its own line under the fixture: the view is too narrow for a note column.
  return `<table class="fx-table cards"><thead><tr><th>Addr</th><th>Ch</th><th>Personality</th><th>Manufacturer</th><th>Model</th><th>Label</th>
    <th>Software</th><th>Sensors</th><th></th></tr></thead><tbody>` + shown.map(([f, p]) => {
    const noPatch = !n ? 'Read the fixtures first' : fxPatching ? `Patching universe ${fxPatching}…` : fxNoPatch(f, universe);
    const end = f.start != null && f.footprint ? f.start + f.footprint - 1 : null;
    const pers = f.personality ? (f.personalityName ? `${esc(f.personalityName)} <span class="muted">${f.personality}/${f.personalities}</span>` : `${f.personality} of ${f.personalities}`) : '—';
    const cls = f.error ? 'fx-err' : p.length ? 'fx-clash' : '';
    return `<tr class="${cls}${p.length ? ' fx-has-why' : ''}" title="UID ${esc(f.uid)}${f.category ? ' · ' + esc(f.category) : ''}">
      <td class="fx-num fx-addr">${f.start != null ? f.start + (end > f.start ? `<span class="muted">–${end}</span>` : '') : '—'}</td>
      <td class="fx-num" data-l="Ch">${f.error && !f.footprint ? '—' : f.footprint}</td><td class="fx-pers">${pers}</td>
      <td class="fx-maker">${esc(f.manufacturer) || '—'}</td><td class="fx-model">${esc(f.model) || '—'}</td><td data-l="Label">${esc(f.label) || (f.error ? esc(f.uid) : '—')}</td>
      <td data-l="Software">${esc(f.software) || '—'}</td><td class="fx-num" data-l="Sensors">${f.error ? '—' : f.sensors}</td>
      <td class="card-act"><button class="btn fx-patch" data-patch-uid="${esc(f.uid)}" data-patch-node="${n ? esc(n.id) : ''}" data-patch-port="${p0 ? p0.port : ''}" ${noPatch ? `disabled title="${noPatch}"` : `title="Add it to the sACN control patch at universe ${universe}, address ${f.start} (${f.footprint} channels). Running output can send new levels immediately."`}>Patch</button></td></tr>` +
      (p.length ? `<tr class="${cls} fx-why-row"><td></td><td colspan="8" class="fx-why">${esc(p.join('. '))}</td></tr>` : '');
  }).join('') + '</tbody></table>';
}

function renderFixtures() {
  if (typeof renderOperators === 'function' && state) renderOperators(currentView());
  if (!fxEls.view || fxEls.view.classList.contains('hidden')) return;
  const nodes = fixtureNodeList();
  fxEls.read.disabled = fixturesReading || !nodes.length;
  fxEls.read.title = fixturesReading ? 'Reading…' : nodes.length ? 'Ask every fixture on every node with RDM on (changes nothing)' : 'No LumiNodes or RDM Art-Net nodes found yet. Scan on Devices.';
  fxEls.read.textContent = fixturesReading ? 'Reading…' : '⟳ Read all nodes';
  const total = fixtureNodes.reduce((n, x) => n + Object.values(x.read).reduce((m, r) => m + r.fixtures.length, 0), 0);
  fxEls.csv.disabled = !total;
  fxRenderPatchAll();
  fxEls.csv.title = total ? 'Save every fixture as a CSV file' : 'Read the fixtures first';
  if (!fixturesReading) fxEls.status.textContent = fixtureNodes.length ? `— ${total} fixture(s) on ${fixtureNodes.length} node(s)` : '';

  const artErr = fixtureNodes.map(n => n.artnet).find(a => a && !a.ok);
  fxEls.banner.textContent = artErr ? `${artErr.error}. Fixtures come from what each node has overheard instead, which can be incomplete.` : '';
  fxEls.banner.classList.toggle('hidden', !artErr);

  if (!fixtureNodes.length) {
    fxEls.body.innerHTML = `<div class="empty-state">${nodes.length ? `${nodes.length} node(s) with RDM found. Click <strong>Read all nodes</strong>.` : 'No LumiNodes found yet. Scan on the Devices view; other makers\' nodes are listed there once you find Art-Net nodes.'}</div>`;
    return;
  }
  const clashesOnly = fxEls.clashes.checked;
  fxEls.body.innerHTML = fixtureNodes.map(n => {
    const on = n.ports.filter(p => p.rdm), off = n.ports.filter(p => !p.rdm && p.ioType === 'output');
    const live = fixtureNodeList().find(d => d.id === n.id) || n;
    let summary;
    if (n.skipped) summary = `Skipped: ${esc(n.error)}`;
    else if (n.error) summary = `<span class="fx-bad">${esc(n.error)}</span>`;
    else if (!n.at && !n.ports.length) summary = '<span class="spin">reading</span>';
    else summary = on.length ? `RDM on: port ${on.map(p => p.port).join(', ')}` + (off.length ? ` · off on ${off.length} output port(s)` : '')
      : n.art ? 'The node says RDM is off on every port. Turn it on at the node itself.' : `RDM is off on every port. Turn it on per port on the node's RDM tab.`;
    const ports = on.map(p => {
      const res = n.read[p.port];
      let inner;
      if (!res) inner = '<div class="fx-note"><span class="spin">reading</span></div>';
      else if (res.error) inner = `<div class="fx-note fx-bad">${esc(res.error)}</div>`;
      else {
        const t = fxTable(res.fixtures, clashesOnly, n, p);
        if (clashesOnly && !t) return '';
        inner = (t || '<div class="fx-note">No fixtures answered on this port.</div>') +
          (res.source === 'overheard' ? `<div class="fx-note fx-warn">${esc(res.note)}</div>` : '');
      }
      const count = res && !res.error ? ` · ${res.fixtures.length} fixture${res.fixtures.length === 1 ? '' : 's'}` : '';
      return `<div class="fx-port"><div class="fx-port-head">${esc(n.art && p.name ? p.name : 'Port ' + p.port)} <span class="muted">${esc(p.source)}${/^Art-Net /.test(p.source || '') ? '' : ` · Art-Net ${esc(fxUniverse(p.universe))}`}${count}</span></div>${inner}</div>`;
    }).join('');
    return `<div class="fx-node">
      <div class="fx-node-head"><b>${esc(n.name)}</b> <span class="mono muted">${esc(n.ip)}${n.art && n.maker ? ' · ' + esc(n.maker) : ''}</span>
        <span class="fx-summary muted">${summary}</span>${n.art ? `<button class="btn btn-configure" data-artnode-ip="${esc(n.ip)}" title="Open the node's RDM page">RDM</button>` : configureButton(n.id, live.ip, configureWhyNot('luminode', n.id, live.ip))}</div>
      ${ports}</div>`;
  }).join('');
}

function fixturesCsv() {
  const cell = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [['Node', 'Node IP', 'Port', 'Art-Net', 'Address', 'Channels', 'Personality', 'Personality name', 'Manufacturer',
    'Model', 'Label', 'Software', 'Sensors', 'Category', 'UID', 'Note']];
  for (const n of fixtureNodes) {
    for (const port of Object.keys(n.read).map(Number).sort((a, b) => a - b)) {
      const res = n.read[port];
      for (const f of res.fixtures) lines.push([n.name, n.ip, port, res.universe, f.start ?? '', f.footprint, f.personality || '', f.personalityName,
        f.manufacturer, f.model, f.label, f.software, f.sensors, f.category, f.uid, fxProblems(f, res.fixtures).join('. ')]);
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([lines.map(l => l.map(cell).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv' }));
  a.download = `RDM fixtures ${new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '.')}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

fxEls.read.addEventListener('click', readAllFixtures);
fxEls.csv.addEventListener('click', fixturesCsv);
fxEls.clashes.addEventListener('change', renderFixtures);
fxEls.body.addEventListener('click', onConfigureClick);
fxEls.body.addEventListener('click', ev => {
  const b = ev.target.closest('[data-artnode-ip]');
  if (b && !b.disabled && typeof openArtNode === 'function') openArtNode(b.dataset.artnodeIp);
});
fxEls.body.addEventListener('click', async ev => {
  const b = ev.target.closest('[data-patch-uid]');
  if (!b || b.disabled || fxPatching || typeof sacnPatchOne !== 'function') return;
  const n = fixtureNodes.find(x => x.id === b.dataset.patchNode);
  const port = n && n.ports.find(x => String(x.port) === b.dataset.patchPort);
  const f = n && port && n.read[port.port] && n.read[port.port].fixtures.find(x => x.uid === b.dataset.patchUid);
  if (!f) return;
  if (!await operatorDialog('Patch ' + (f.label || f.uid) + ' at U' + fxSacnUniverse(port) + '.' + f.start + '? Running output can send new levels immediately.')) return;
  try { fxEls.note.textContent = '› ' + (await sacnPatchOne(f, fxSacnUniverse(port), `${fxBase(n)}/rdm/${port.port}/fixture/${encodeURIComponent(f.uid)}/slots`)).text; }
  catch (e) { fxEls.note.textContent = '› Not patched: ' + e.message; }
});
fxEls.patchAll.addEventListener('click', ev => {
  const b = ev.target.closest('[data-patch-all]');
  if (b && !b.disabled) fxPatchAll(Number(b.dataset.patchAll));
});
