'use strict';

let opsSelection = '', opsStatus = null, opsLast = 0, opsPollBusy = false;
let opsError = '', opsReadAt = 0, opsStatusVersion = 0;
let opsRecords = [];

function opsGo(v) {
  setView(v);
  render();
  window.scrollTo(0,0);
}
function refreshIdentify() {
  const b = $('opsIdentify');
  const lost = [...flLost.values()];
  b.classList.toggle('hidden', !flIdentOn && !lost.length);
  b.textContent = [flIdentOn && (flUnconfirmed ? 'Retry off · ' : 'Stop Identify · ') + flName(flIdentOn.x),
    lost.length && 'Retry off · ' + lost.map(w => flName(w.x)).join(', ')].filter(Boolean).join(' · ');
  b.title = lost.length ? 'These did not confirm that Identify is off, so they may still be flashing' : '';
  if (state && ['inventory','patch'].includes(currentView())) renderInventory();
}
function opsPaint() {
  const s = Date.now() - opsLast < 3500 ? opsStatus : null;
  const tx = $('opsTX');
  tx.textContent = !s ? 'Output unknown' : !s.running ? 'Output off' :
    (s.dry ? 'Dry run' : s.universes.length ? 'Sending' : 'Armed') + ' · ' + s.universes.length + ' U · P' + s.priority;
  tx.dataset.status = !s || s.error ? 'unknown' : !s.running ? 'off' : s.dry ? 'dry' : s.universes.length ? 'live' : 'armed';
  tx.title = s ? [s.interface || s.sendTo, s.universes.join(', ')].join(' · ') : 'Output state unavailable. Stop is still available.';
  $('opsStop').classList.toggle('hidden', !!s && !s.running);
  const warnings = [opsError, s?.error, ...(opsStatus?.unsaved || []).map(t => 'Unsaved ' + t)].filter(Boolean);
  $('opsAlert').textContent = warnings.join(' · ');
  $('opsAlert').classList.toggle('hidden', !warnings.length);
  const age = lastLevelResponse ? Math.floor((Date.now()-lastLevelResponse)/1000) : null;
  $('opsAge').textContent = sacnUniverse == null ? '' : age == null ? 'Waiting for levels…' :
    age >= 2 ? 'Stale levels · last response ' + age + ' seconds ago' : '';
}
async function opsPoll() {
  if (!state?.configureUrl || document.hidden || opsPollBusy) return;
  opsPollBusy = true;
  const version = opsStatusVersion;
  try {
    const s = await operatorRequest('/api/sacn/out/status');
    if (!Array.isArray(s.universes) || typeof s.running !== 'boolean') throw Error('Invalid output status');
    if (version !== opsStatusVersion) return;
    if (opsStatus?.running && !s.running) soEls.over.checked = false;
    opsStatus = s;
    if (!s.running) opsError = ''; // the output is off, whatever became of the Stop's own answer
    opsLast = Date.now();
  } catch { opsLast = 0; }
  finally { opsPollBusy = false; opsPaint(); }
}
$('opsStop').onclick = async () => {
  ++opsStatusVersion;
  try {
    soApply(await soPost('stop'));
    opsError = '';
  } catch (e) { opsError = 'Stop unconfirmed. Check output. ' + e.message; }
  opsLast = 0;
  opsPaint();
  opsPoll();
};
$('opsIdentify').onclick = () => { flPick = ''; flSqPick = ''; flIdent(null, true); };
setInterval(() => { if (state?.configureUrl) { opsPaint(); opsPoll(); } }, 1000);
document.addEventListener('visibilitychange', () => { opsPaint(); opsPoll(); });

function overview() {
  const ds = state.devices || [];
  const {records,slots} = rigInventory(fixtureNodes);
  const problems = records.filter(x => x.problems.length);
  const issues = [];
  if (state.scanError) issue('configure',state.scanError,'Review scan');
  function issue(work,label,action) {
    issues.push('<div class="opsIssue"><span>' + esc(label) + '</span><button class="btn" data-work="' + work + '">' + action + '</button></div>');
  }
  for (const d of ds) {
    const reason = d.sharedIp ? 'Duplicate IP' : !d.reachable ? 'Unreachable' : d.reachWarning;
    if (reason) issue(d.sharedIp ? 'address' : 'configure', [d.name,d.ip,reason].join(' · '),d.sharedIp ? 'Review addressing' : 'Inspect devices');
  }
  if (problems.length) issue('inventory',problems.length + ' fixtures need review','Show problems');
  if (fixtureNodes.some(n => n.error || n.skipped || Object.values(n.read).some(r => r.error))) issue('fixtures','Some nodes or ports could not be read','Review ports');
  const metric = (work,value,label) => '<button data-work="' + work + '"><strong>' + value + '</strong>' + label + '</button>';
  const time = t => t ? new Date(t).toLocaleTimeString() : 'Not read';
  const html = '<div class="opsTools"><h2>Rig overview</h2><span class="spacer"></span><button id="opsScan" class="btn" ' +
    (jobActive() || state.scanning ? 'disabled' : '') + '>' + (state.scanning ? 'Scanning…' : 'Scan network') + '</button></div>' +
    '<div class="opsMetrics">' + metric('configure',ds.length,'Devices') + metric('inventory',records.length,'RDM fixtures') +
    metric('patch',slots.size,'Patch universes') + metric('sacn',sacnState?.universes?.length ?? '–','Last watched') + '</div>' +
    '<div class="step-card"><div class="step-head">Requires attention</div><div class="step-body">' +
    (issues.join('') || (!state.lastScanAt ? 'Scan the network to discover devices.' : 'No problems in the data collected so far.')) +
    '</div></div><div class="opsTools"><span>Scan · ' + time(state.lastScanAt) + '</span><span>Fixtures · ' + (fixturesReading ? 'Reading…' : time(opsReadAt)) +
    '</span><button data-work="inventory" class="btn">Open inventory</button></div><p class="muted">' +
    (state.interfaces || []).map(i => esc(i.name + ' · ' + i.address + '/' + i.prefix)).join(' &nbsp; ') + '</p>';
  if ($('opsOverview')._html !== html) {
    $('opsOverview').innerHTML = html;
    $('opsOverview')._html = html;
  }
}
function renderOperators(v) {
  const active = !!state.configureUrl;
  if (active && !$('opsPrefs').dataset.ready) {
    $('opsPrefs').dataset.ready = '1';
    showPreferences(load('commission.preferencesOpen',false));
  }
  $('opsBar').classList.toggle('hidden', !active);
  $('opsOverview').classList.toggle('hidden', v !== 'overview');
  $('opsInventory').classList.toggle('hidden', !['inventory','patch'].includes(v));
  if (v === 'overview') overview();
  $('opsActivity').textContent = [state.scanning && 'Scanning', jobActive() && 'Device job active',
    fixturesReading && 'Reading RDM', ruRun || (ruReading && 'Reading ports')].filter(Boolean).join(' · ');
  if (v === 'inventory' || v === 'patch') {
    if (v === 'patch' && $('opsUniverse').value === '' && opsSelection) {
      const picked = opsRecords.find(x => x.key === opsSelection);
      if (picked?.u) $('opsUniverse').value = String(picked.u);
    }
    renderInventory();
  }
  if (active && !opsLast && !opsPollBusy) opsPoll();
}

function renderInventory() {
  const patch = currentView() === 'patch';
  const {records,slots} = rigInventory(fixtureNodes);
  opsRecords = records;
  const selector = $('opsUniverse'), query = $('opsFind').value.trim().toLowerCase();
  const universes = [...new Set(records.map(x => x.u).filter(Boolean))];
  const options = (patch ? '' : '<option value="">All universes</option>') +
    universes.map(u => '<option value="' + u + '">U' + u + '</option>').join('');
  if (selector._options !== options) {
    const old = Number(selector.value);
    selector.innerHTML = options;
    if (universes.includes(old)) selector.value = String(old);
    selector._options = options;
  }
  const u = Number(selector.value);
  const selected = records.find(x => x.key === opsSelection);
  const indices = new Map(records.map((x,i) => [x,i]));
  const filtered = records.filter(x => (!u || u === x.u) && (!$('opsProblems').checked || x.problems.length) &&
    [flName(x),x.f.model,x.f.uid,x.n.name,x.n.ip,x.f.personalityName].join(' ').toLowerCase().includes(query));
  $('opsRead').disabled = fixturesReading || !fixtureNodeList().length;
  $('opsRead').textContent = fixturesReading ? 'Reading…' : 'Read all nodes';
  $('opsCount').textContent = filtered.length + ' of ' + records.length;
  const grid = slots.get(u);
  const draw = (id,html) => {
    const el = $(id);
    if (html !== el._ops) { el.innerHTML = html; el._ops = html; }
  };
  let map = '';
  if (patch && grid) {
    const free = grid.filter(c => !c.length).length;
    const width = selected?.f.footprint || 1;
    let run = 0, gap = 0;
    for (const [i,c] of grid.entries()) {
      run = c.length ? 0 : run+1;
      if (run === width) { gap = i+2-width; break; }
    }
    map = '<p>U' + u + ' · ' + free + ' free · First gap for ' + width + ' ch · ' + (gap || 'None') +
      '</p><p class="muted">Discovered addresses only. Blue occupied · green selected · red overlap. Filters apply to the table.</p><div class="opsChannels">' +
      grid.map((c,i) => {
        const cls = slotConflict(c) ? 'conflict' : c.includes(selected) ? 'picked' : c.length ? 'occupied' : '';
        const title = (i+1) + ' · ' + (c.map(flName).join(' / ') || 'Free');
        return '<button class="' + cls + '" title="' + esc(title) + '" aria-label="' + esc(title) + '" ' +
          (c.length ? 'data-slot="' + i + '"' : 'disabled') + '>' + (i+1) + '</button>';
      }).join('') + '</div>';
  }
  draw('opsGrid',map);
  const active = selected && filtered.includes(selected);
  const detail = active ? '<div class="opsTools"><strong>' + esc(flName(selected)) + '</strong><code>' + esc(selected.f.uid) +
    '</code><span>' + esc(selected.f.personalityName || selected.f.model) + '</span>' +
    '<button class="btn" id="opsRDM" ' + (!ruUniverse(selected.n,selected.p) || ruBusy() || fixturesReading ? 'disabled' : '') + '>RDM &amp; addressing</button>' +
    '<button class="btn" id="opsMonitor"  ' + (!selected.u ? 'disabled' : '') + '>Monitor</button>' +
    '<button class="btn" id="opsNode">Open node</button><button class="btn" id="opsID" ' +
    (selected.f.error || fixturesReading ? 'disabled' : '') + '>' + (flIdentOn?.key === selected.key ? 'Stop Identify' : 'Identify') +
    '</button><button class="btn" id="opsControl" ' + (!selected.u ? 'disabled' : '') + '>View channels</button>' +
    '<button class="btn" id="opsPatchOne" ' + (fxNoPatch(selected.f,selected.u) || fixturesReading || fxPatching ? 'disabled' : '') +
    '>Patch for control</button></div>' : '';
  draw('opsDetail',detail);
  const rows = filtered.map(x => '<tr class="' + (x === selected ? 'picked' : '') + '" data-record="' + indices.get(x) +
    '"><td><button>' + esc(flName(x)) + '</button></td><td>' + esc(x.f.uid) + '</td><td>' + esc(x.n.name || x.n.ip) +
    '</td><td>' + esc(x.p.port) + '</td><td>' + (x.u || '–') + '</td><td>' + esc(x.f.start) + '</td><td>' +
    esc(x.f.footprint) + '</td><td class="opsIssueText">' + esc(x.problems.join(', ')) + '</td></tr>').join('');
  draw('opsTable',rows ? '<table><thead><tr><th>Fixture</th><th>UID</th><th>Node</th><th>Port</th><th>U</th><th>Address</th><th>Ch</th><th>Issues</th></tr></thead><tbody>' + rows + '</tbody></table>' :
    fixturesReading ? 'Reading fixtures…' : records.length ? 'No matching fixtures.' : 'Scan the network, then read nodes with RDM enabled. See By node for port details.');
}
$('opsInventory').addEventListener('click', async ev => {
  const row = ev.target.closest('[data-record]'), slot = ev.target.closest('[data-slot]');
  if (row || slot) {
    let x;
    if (row) x = opsRecords[Number(row.dataset.record)];
    else {
      const owners = rigInventory(fixtureNodes).slots.get(Number($('opsUniverse').value))[Number(slot.dataset.slot)];
      x = owners[(owners.findIndex(o => o.key === opsSelection)+1)%owners.length];
      $('opsFind').value = '';
      $('opsProblems').checked = false;
    }
    opsSelection = x.key;
    $('opsNote').textContent = '';
    renderInventory();
    return;
  }
  const x = opsRecords.find(o => o.key === opsSelection);
  if (!x) return;
  switch (ev.target.id) {
    case 'opsRDM': {
      const u = ruUniverse(x.n,x.p);
      if (!u || ruBusy() || fixturesReading) return;
      if (ruBatch && !await operatorDialog('Discard the unfinished RDM selection and open this fixture?')) return;
      ruDropFixtureState();
      ruBatch = null;
      ruTakeInventory();
      ruPick = u.key;
      ruSel = new Set([x.key]);
      save('rdmUni.pick',ruPick);
      opsGo('rdmuni');
      renderRdmUni(true);
      return;
    }
    case 'opsMonitor':
      sacnRequestedUniverse = x.u;
      opsGo('sacn');
      return;
    case 'opsNode': return x.n.art ? openArtNode(x.n.ip) : openNode(x.n.ip,x.n.id);
    case 'opsID': return flIdent(flIdentOn?.key === x.key ? null : x);
    case 'opsControl':
      soTab = 'channels';
      soUni = x.u;
      soEls.rawUniverse.value = String(x.u);
      soSel.clear(); soSelLast = null;
      opsGo('sacnout');
      return;
    case 'opsPatchOne':
      if (!await operatorDialog('Patch ' + flName(x) + ' at U' + x.u + '.' + x.f.start + '? Running output can send new levels immediately.')) return;
      try {
        $('opsNote').textContent = (await sacnPatchOne(x.f,x.u,x.url + '/slots')).text;
      } catch (e) { $('opsNote').textContent = e.message; }
  }
});
$('opsRead').onclick = async () => { await readAllFixtures(); renderInventory(); };
for (const id of ['opsFind','opsUniverse','opsProblems']) $(id).oninput = renderInventory;
for (const id of ['opsDevice','opsFilter','opsCompact']) $(id).oninput = () => {
  $('configureList').classList.toggle('opsCompact',$('opsCompact').checked);
  renderConfigureList();
};
$('opsExpand').onclick = () => {
  const dock = $('configureList').classList.toggle('opsDock');
  $('opsExpand').textContent = dock ? 'Expand inspector' : 'Show device list';
  renderView();
};
document.addEventListener('click', ev => {
  if (ev.target.id === 'opsScan') viewEls.scan.click();
  const b = ev.target.closest('[data-work]');
  if (!b) return;
  if (b.dataset.work === 'inventory') $('opsProblems').checked = !!b.closest('.opsIssue');
  opsGo(b.dataset.work);
});
function showPreferences(open) {
  document.querySelector('.shell').classList.toggle('opsWide', !open);
  $('opsPrefs').setAttribute('aria-expanded',String(open));
}
$('opsPrefs').onclick = () => {
  const open = $('opsPrefs').getAttribute('aria-expanded') !== 'true';
  showPreferences(open);
  save('commission.preferencesOpen',open);
  if (open && window.innerWidth <= 1000) $('opsSettings').scrollIntoView({block:'center'});
};
if (state) render();
