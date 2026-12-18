'use strict';
// The layout view of Fixtures › By universe: the picked universe's fixtures as
// squares on a grid, where the operator puts them as they hang in the rig. It is
// a third way to show the same list as the tiles and the table (rdm-universe.js),
// so selection, the batch bar, Follow ID and the fixture page all work as there.
//
//  - Drag a square to move it (every selected square moves with a selected one).
//    Squares not placed yet wait in a tray above the grid; PLACE ALL puts them
//    down in address order.
//  - Tap a square to select it. The order of selecting is kept and numbered.
//    With a mouse, drag on empty grid to select what the box touches.
//  - Double-tap for the fixture page.
//  - READDRESS… can then take its order from the layout: across the rows, down
//    the columns, or snaking, from any corner, or in the order selected. The
//    squares show old → new and the cable route before anything is sent.
//
// Positions are kept by the tool, by RDM UID (/api/fixture-layout), one layout
// for the whole rig. With ALL UNIVERSES on, the fixtures of every universe read
// on this page are on it together, each marked with its universe, and READDRESS
// numbers each universe on its own. With it off, the other universes' fixtures
// show dimmed, so a cell is never used twice. Moving a square sends nothing to
// any fixture.

const RL_CELL = 68;          // px per grid cell
let rlPos = {};              // uid → { x, y }
let rlCols = 200, rlRows = 200;
let rlLoaded = false, rlLoading = false;
let rlRoute = load('rdmUni.route', true) !== false;
let rlPerRow = Number(load('rdmUni.perRow', 8)) || 8;
let rlDrag = null;           // { key, id, x0, y0, moved, cell: {x,y} | null, keys }
let rlBox = null;            // { id, x0, y0, x1, y1, add }: a mouse box on empty grid
let rlTap = null;            // { key, t }: for the double-tap

const RL_ORDERS = [
  ['patch', 'Patch order (addresses now)'], ['selected', 'As selected'],
  ['snake-rows', 'Layout: snake along the rows'], ['rows', 'Layout: across the rows'],
  ['snake-cols', 'Layout: snake along the columns'], ['cols', 'Layout: down the columns'],
];
const RL_CORNERS = [['tl', 'from top left'], ['tr', 'from top right'], ['bl', 'from bottom left'], ['br', 'from bottom right']];
function rlOrderLabel(o) { return (RL_ORDERS.find(x => x[0] === o) || RL_ORDERS[0])[1]; }
function rlIsLayoutOrder(o) { return /rows|cols/.test(o || ''); }

async function rlFetch() {
  if (rlLoading) return;
  rlLoading = true;
  try { rlTake(await ruCall('/api/fixture-layout')); rlLoaded = true; }
  catch (e) { ruNote('The layout could not be read: ' + e.message); }
  rlLoading = false;
  renderRdmUni(true);
}
function rlTake(d) { rlPos = d.positions || {}; rlCols = d.cols || 200; rlRows = d.rows || 200; }
async function rlChange(set, remove) {
  try { rlTake(await ruCall('/api/fixture-layout', 'POST', { set, remove })); }
  catch (e) { ruNote('Layout not changed: ' + e.message); }
  renderRdmUni(true);
}

// rlSort puts fixtures in the order a layout numbering gives: line by line (rows or
// columns) from a corner, every other line backwards when snaking. Answers the
// sorted list and how many had no place on the layout (left out).
function rlSort(items, order, corner) {
  const placed = items.filter(x => rlPos[x.f.uid]);
  const cols = /cols/.test(order), snake = /snake/.test(order);
  const fx = /r/.test(corner || 'tl') ? -1 : 1, fy = /b/.test(corner || 'tl') ? -1 : 1;
  const major = x => cols ? rlPos[x.f.uid].x * fx : rlPos[x.f.uid].y * fy;
  const minor = x => cols ? rlPos[x.f.uid].y * fy : rlPos[x.f.uid].x * fx;
  const lines = [...new Set(placed.map(major))].sort((a, b) => a - b);
  const sorted = [];
  lines.forEach((m, i) => {
    const line = placed.filter(x => major(x) === m).sort((a, b) => minor(a) - minor(b));
    sorted.push(...(snake && i % 2 ? line.reverse() : line));
  });
  return { sorted, unplaced: items.length - placed.length };
}

// Every fixture read on the page's other universes, for the dimmed squares.
function rlOthers(list) {
  if (ruAllUni) return [];
  const mine = new Set(list.map(x => x.f.uid)), out = [];
  for (const u of ruUniverses()) {
    if (u.key === ruPick) continue;
    for (const x of ruFixtures(u)) if (!mine.has(x.f.uid) && rlPos[x.f.uid]) { mine.add(x.f.uid); out.push({ x, u }); }
  }
  return out;
}

// A universe's short tag and colour on the layout (U5 for sACN 5, A5 for Art-Net 5).
const RL_COLOURS = ['#22c55e', '#60a5fa', '#f59e0b', '#e879f9', '#2dd4bf', '#f87171', '#a3e635', '#c4b5fd'];
function rlUniTag(u) { return (u.kind === 'sacn' ? 'U' : 'A') + u.n; }
function rlColour(u) { const i = ruUniverses().findIndex(o => o.key === u.key); return RL_COLOURS[(i < 0 ? 0 : i) % RL_COLOURS.length]; }

function rlSquare(x, o) {
  const { f, why, key } = x, on = ruSel.has(key), st = ruFxStatus[key];
  const cls = ['rl-sq', f.error ? 'err' : why.length ? 'clash' : '', on ? 'sel' : '', ruPanel && ruPanel.key === key ? 'open' : '', o.moving ? 'moving' : ''].filter(Boolean).join(' ');
  const addr = o.plan ? `<span class="rl-was">${f.start ?? '—'}→</span>${o.plan.start}` : f.start != null ? f.start : '—';
  const title = `${f.model || f.uid}${f.label ? ' · ' + f.label : ''} · ${f.footprint || 0} ch · ${ruWhere(x)} · UID ${f.uid}${why.length ? ' · ' + why.join('. ') : ''} · tap to select, drag to move, double-tap for the fixture page`;
  return `<div class="${cls}" data-rl-sq="${esc(key)}" title="${esc(title)}"${o.at ? ` style="left:${o.at.x * RL_CELL}px;top:${o.at.y * RL_CELL}px"` : ''}>
    ${o.n ? `<span class="rl-n">${o.n}</span>` : ''}${ruAllUni ? `<span class="rl-u" style="color:${rlColour(x.u)}">${esc(rlUniTag(x.u))}</span>` : ''}${f.identify ? '<span class="rl-id">ID</span>' : ''}
    <b>${addr}</b><span>${esc(f.label || f.model || f.uid)}</span>
    ${st ? `<i class="rl-st rl-st-${st.state}">${esc(st.state === 'busy' ? '…' : st.text)}</i>` : ''}</div>`;
}

function ruLayoutHtml(list) {
  if (!rlLoaded) { if (!rlLoading) rlFetch(); return '<div class="fx-note">Reading the layout…</div>'; }
  const busy = ruBusy(), bz = busy ? `disabled title="${esc(busy)}"` : '';
  // A fixture found on two ports is one square.
  const seen = new Set(), mine = list.filter(x => !seen.has(x.f.uid) && seen.add(x.f.uid));
  const placed = mine.filter(x => rlPos[x.f.uid]), tray = mine.filter(x => !rlPos[x.f.uid]);
  const others = rlOthers(list);
  const b = ruBatch && ruBatch.kind === 'readdress' ? ruBatch : null;
  const plan = b ? ruReaddressPlan(list, b) : null;
  const planBy = new Map(plan ? plan.rows.map((r, i) => [r.x.key, { start: r.start, n: i + 1 }]) : []);
  const selOrder = new Map([...ruSel].map((k, i) => [k, i + 1]));
  const opt = x => ({ plan: planBy.get(x.key), n: plan ? (planBy.get(x.key) || {}).n : selOrder.get(x.key), moving: rlDrag && rlDrag.moved && rlDrag.keys.includes(x.key) });

  const all = [...placed.map(x => rlPos[x.f.uid]), ...others.map(o => rlPos[o.x.f.uid])];
  const cols = Math.min(rlCols, Math.max(12, ...all.map(p => p.x + 3))), rows = Math.min(rlRows, Math.max(5, ...all.map(p => p.y + 3)));

  // The cable route, one per universe: the planned order while READDRESS is open, else the addresses as they are.
  let route = '';
  if (rlRoute) {
    const seq = (plan ? plan.rows.map(r => r.x) : placed.filter(x => x.f.start != null && !x.f.error).sort((a, c) => a.f.start - c.f.start)).filter(x => rlPos[x.f.uid]);
    const pt = x => [rlPos[x.f.uid].x * RL_CELL + RL_CELL / 2, rlPos[x.f.uid].y * RL_CELL + RL_CELL / 2];
    const lines = [...new Set(seq.map(x => x.u.key))].map(k => seq.filter(x => x.u.key === k)).filter(l => l.length > 1).map(l => {
      const [sx, sy] = pt(l[0]), [ex, ey] = pt(l[l.length - 1]), c = ruAllUni ? rlColour(l[0].u) : plan ? 'var(--accent)' : 'var(--ok)';
      return `<g stroke="${c}" fill="${c}"><polyline points="${l.map(x => pt(x).join(',')).join(' ')}"/><circle cx="${sx}" cy="${sy}" r="6"/><rect x="${ex - 5}" y="${ey - 5}" width="10" height="10"/></g>`;
    });
    if (lines.length) route = `<svg class="rl-route${plan ? ' plan' : ''}" width="${cols * RL_CELL}" height="${rows * RL_CELL}">${lines.join('')}</svg>`;
  }
  const sel = ruSelected(list).filter(x => rlPos[x.f.uid]);
  const bar = `<div class="rl-bar">
    <button class="btn btn-small" data-rl-act="place" ${bz || (tray.length ? `title="Put the ${tray.length} unplaced fixture${tray.length === 1 ? '' : 's'} on the grid in address order, under what is there already. Nothing is sent to them."` : 'disabled title="Every fixture on this universe is on the layout"')}>PLACE ALL ${tray.length}</button>
    <label class="muted">per row <input class="ru-num" type="number" inputmode="numeric" min="1" max="${rlCols}" value="${rlPerRow}" data-rl-in="perrow" title="How many PLACE ALL puts in a row"></label>
    <button class="btn btn-small" data-rl-act="unplace" ${bz || (sel.length ? `title="Take the ${sel.length} selected fixture${sel.length === 1 ? '' : 's'} off the grid, back to the tray, at once. Nothing is sent to them."` : 'disabled title="Select fixtures on the grid first"')}>UNPLACE ${sel.length}</button>
    <button type="button" class="sel-chip${rlRoute ? ' on' : ''}" data-rl-act="route" title="Draw the DMX cable through the fixtures in address order, from ● to ■. While READDRESS is open it shows the new order.">${rlRoute ? '☑' : '☐'} ROUTING</button>
    <button type="button" class="sel-chip${ruAllUni ? ' on' : ''}" data-rl-act="all" ${bz || `title="${ruAllUni ? 'Back to the picked universe only' : 'Work on the fixtures of every universe read on this page at once: move and select them together. READDRESS then numbers each universe on its own, from the same start address.'}"`}>${ruAllUni ? '☑' : '☐'} ALL UNIVERSES</button>
    <span class="muted">${placed.length} of ${mine.length} placed${others.length ? ` · ${others.length} from other universes, dimmed` : ''}</span></div>`;
  const trayHtml = tray.length ? `<div class="rl-tray"><span class="muted">Not placed: drag onto the grid</span>${tray.map(x => rlSquare(x, opt(x))).join('')}</div>` : '';
  const dim = others.map(({ x, u }) => `<div class="rl-sq other" style="left:${rlPos[x.f.uid].x * RL_CELL}px;top:${rlPos[x.f.uid].y * RL_CELL}px" title="${esc(`${x.f.model || x.f.uid}${x.f.label ? ' · ' + x.f.label : ''} · on ${u.label}: pick that universe to move or address it`)}"><b>${x.f.start ?? '—'}</b><span>${esc(u.label)}</span></div>`).join('');
  return `${bar}${trayHtml}<div class="rl-scroll"><div class="rl-grid" style="width:${cols * RL_CELL}px;height:${rows * RL_CELL}px;background-size:${RL_CELL}px ${RL_CELL}px">
    ${route}${dim}${placed.map(x => rlSquare(x, { ...opt(x), at: rlPos[x.f.uid] })).join('')}</div></div>
    ${mine.length ? '' : '<div class="fx-note">No fixtures read yet. Click Read fixtures.</div>'}`;
}

// PLACE ALL: the unplaced, in address order, into the free cells of new rows under everything placed.
function rlPlaceAll() {
  const list = ruList(), seen = new Set();
  const tray = list.filter(x => !rlPos[x.f.uid] && !seen.has(x.f.uid) && seen.add(x.f.uid));
  if (!tray.length) return;
  const taken = Object.values(rlPos);
  let y = taken.length ? Math.max(...taken.map(p => p.y)) + 1 : 0, x = 0;
  const per = Math.max(1, Math.min(rlCols, rlPerRow)), set = {};
  for (const t of tray) {
    if (y >= rlRows) { ruNote(`The layout is full at ${rlRows} rows: not every fixture was placed.`); break; }
    set[t.f.uid] = { x, y };
    if (++x >= per) { x = 0; y++; }
  }
  rlChange(set, []);
}

// ── Pointer: tap, drag and the mouse box ────────────────────────────────────
function rlGrid() { return ruEls.body.querySelector('.rl-grid'); }
function rlCellAt(ev) {
  const g = rlGrid();
  if (!g) return null;
  const r = g.getBoundingClientRect(), x = Math.floor((ev.clientX - r.left) / RL_CELL), y = Math.floor((ev.clientY - r.top) / RL_CELL);
  return ev.clientX >= r.left && ev.clientY >= r.top && x < rlCols && y < rlRows ? { x, y } : null;
}
// Where a drag would put each moving fixture: null when off the grid or onto a square that stays.
function rlDropPlan(d) {
  if (!d.cell) return null;
  const list = ruList(), moving = list.filter(x => d.keys.includes(x.key)), lead = list.find(x => x.key === d.key);
  if (!lead) return null;
  const from = rlPos[lead.f.uid], set = {};
  for (const x of moving) {
    const p = rlPos[x.f.uid];
    const to = from && p ? { x: p.x + d.cell.x - from.x, y: p.y + d.cell.y - from.y } : x === lead ? d.cell : null;
    if (!to) continue;
    if (to.x < 0 || to.y < 0 || to.x >= rlCols || to.y >= rlRows) return null;
    set[x.f.uid] = to;
  }
  const stay = Object.entries(rlPos).filter(([uid]) => !(uid in set));
  for (const to of Object.values(set)) if (stay.some(([, p]) => p.x === to.x && p.y === to.y)) return null;
  return set;
}
function rlGhosts() {
  const g = rlGrid();
  if (!g) return;
  g.querySelectorAll('.rl-ghost').forEach(e => e.remove());
  if (!rlDrag || !rlDrag.moved || !rlDrag.cell) return;
  const set = rlDropPlan(rlDrag);
  const cells = set ? Object.values(set) : [rlDrag.cell];
  for (const c of cells) {
    const e = document.createElement('div');
    e.className = 'rl-ghost' + (set ? '' : ' bad');
    e.style.left = c.x * RL_CELL + 'px'; e.style.top = c.y * RL_CELL + 'px';
    g.appendChild(e);
  }
}
function rlBoxDraw() {
  const g = rlGrid();
  if (!g) return;
  let e = g.querySelector('.rl-box');
  if (!rlBox) { if (e) e.remove(); return; }
  if (!e) { e = document.createElement('div'); e.className = 'rl-box'; g.appendChild(e); }
  const r = g.getBoundingClientRect(), b = rlBox;
  e.style.left = Math.min(b.x0, b.x1) - r.left + 'px'; e.style.top = Math.min(b.y0, b.y1) - r.top + 'px';
  e.style.width = Math.abs(b.x1 - b.x0) + 'px'; e.style.height = Math.abs(b.y1 - b.y0) + 'px';
}

ruEls.body.addEventListener('pointerdown', ev => {
  if (ruView !== 'layout' || ev.button > 0 || ruTyping) return;
  const sq = ev.target.closest('[data-rl-sq]');
  if (sq) {
    const key = sq.dataset.rlSq, x = ruFind(key);
    if (!x) return;
    // A selected square on the grid takes every selected square on the grid with it.
    const group = ruSel.has(key) && rlPos[x.f.uid] ? ruSelected(ruList()).filter(o => rlPos[o.f.uid]).map(o => o.key) : [key];
    rlDrag = { key, id: ev.pointerId, x0: ev.clientX, y0: ev.clientY, moved: false, cell: null, keys: group };
    try { ruEls.body.setPointerCapture(ev.pointerId); } catch { /* the pointer has gone already */ }
    ev.preventDefault();
    return;
  }
  if (ev.pointerType === 'mouse' && ev.target.closest('.rl-grid') && !ev.target.closest('.rl-sq')) {
    rlBox = { id: ev.pointerId, x0: ev.clientX, y0: ev.clientY, x1: ev.clientX, y1: ev.clientY, add: ev.shiftKey || ev.ctrlKey || ev.metaKey };
    try { ruEls.body.setPointerCapture(ev.pointerId); } catch { /* the pointer has gone already */ }
    ev.preventDefault();
  }
});
ruEls.body.addEventListener('pointermove', ev => {
  if (rlDrag && ev.pointerId === rlDrag.id) {
    const d = rlDrag;
    if (!d.moved && Math.hypot(ev.clientX - d.x0, ev.clientY - d.y0) > 8) {
      if (ruBusy()) return;                      // nothing moves while a batch runs
      d.moved = true; renderRdmUni(true);
    }
    if (d.moved) { d.cell = rlCellAt(ev); rlGhosts(); }
  } else if (rlBox && ev.pointerId === rlBox.id) { rlBox.x1 = ev.clientX; rlBox.y1 = ev.clientY; rlBoxDraw(); }
});
function rlEnd(ev, cancelled) {
  if (rlDrag && ev.pointerId === rlDrag.id) {
    const d = rlDrag;
    rlDrag = null;
    if (cancelled) { renderRdmUni(true); return; }
    if (!d.moved) { rlTapped(d.key); return; }
    const set = rlDropPlan(d);
    if (set && Object.keys(set).length) rlChange(set, []);
    else { ruNote(d.cell ? 'Not moved: a fixture is already there, or it would go off the grid.' : 'Not moved: drop it on the grid.'); renderRdmUni(true); }
  } else if (rlBox && ev.pointerId === rlBox.id) {
    const b = rlBox, g = rlGrid();
    rlBox = null;
    if (g && !cancelled && Math.hypot(b.x1 - b.x0, b.y1 - b.y0) > 8 && !ruBusy()) {
      const r = g.getBoundingClientRect();
      const x0 = Math.min(b.x0, b.x1) - r.left, x1 = Math.max(b.x0, b.x1) - r.left, y0 = Math.min(b.y0, b.y1) - r.top, y1 = Math.max(b.y0, b.y1) - r.top;
      // Row by row from the top left, so "As selected" after a box is the plain reading order.
      const hit = ruList().filter(x => { const p = rlPos[x.f.uid]; return p && !x.f.error && p.x * RL_CELL < x1 && (p.x + 1) * RL_CELL > x0 && p.y * RL_CELL < y1 && (p.y + 1) * RL_CELL > y0; })
        .sort((a, c) => rlPos[a.f.uid].y - rlPos[c.f.uid].y || rlPos[a.f.uid].x - rlPos[c.f.uid].x);
      if (!b.add) ruSel = new Set();
      for (const x of hit) ruSel.add(x.key);
      ruBatch = null;
    } else if (!cancelled && !b.add && !ruBusy() && ruSel.size) { ruSel = new Set(); ruBatch = null; }   // a click on empty grid unselects
    renderRdmUni(true);
  }
}
ruEls.body.addEventListener('pointerup', ev => rlEnd(ev, false));
ruEls.body.addEventListener('pointercancel', ev => rlEnd(ev, true));

function rlTapped(key) {
  const x = ruFind(key), now = Date.now();
  if (!x) return;
  const dbl = rlTap && rlTap.key === key && now - rlTap.t < 400;
  rlTap = dbl ? null : { key, t: now, was: ruSel.has(key) };
  if (dbl) {
    // The first tap of the pair changed the selection: put it back, then open or close the page.
    if (!x.f.error && !ruBusy()) { rlTap = null; ruSel.has(key) ? ruSel.delete(key) : ruSel.add(key); }
    if (ruPanel && ruPanel.key === key) { ruPanel = null; renderRdmUni(true); } else if (!x.f.error) ruOpenPanel(key); else renderRdmUni(true);
    return;
  }
  if (x.f.error || ruBusy()) return;
  ruSel.has(key) ? ruSel.delete(key) : ruSel.add(key);
  ruBatch = null;
  renderRdmUni(true);
}

ruEls.body.addEventListener('click', ev => {
  const b = ev.target.closest('[data-rl-act]');
  if (!b || b.disabled) return;
  const act = b.dataset.rlAct;
  if (act === 'all') { ruAllUni = !ruAllUni; save('rdmUni.allUni', ruAllUni); ruBatch = null; renderRdmUni(true); }
  else if (act === 'route') { rlRoute = !rlRoute; save('rdmUni.route', rlRoute); renderRdmUni(true); }
  else if (act === 'place') rlPlaceAll();
  else if (act === 'unplace') {
    const uids = ruSelected(ruList()).map(x => x.f.uid).filter(u => rlPos[u]);
    if (uids.length) rlChange({}, uids);
  }
});
ruEls.body.addEventListener('change', ev => {
  if (ev.target.dataset.rlIn !== 'perrow') return;
  const v = Math.round(Number(ev.target.value));
  if (v >= 1 && v <= rlCols) { rlPerRow = v; save('rdmUni.perRow', v); }
  renderRdmUni(true);
});
