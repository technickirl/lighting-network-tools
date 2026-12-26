'use strict';
// Port tiles and port strips on All devices.
//
// Under each LumiNode: one tile per DMX port with the universe that feeds it, a
// light for its data, a bar when RDM is on and a stripe in its process block's
// colour (GET /api/node/<ip>/porttiles, every 5 s).
//
// Under each GigaCore: one square per port, lit when it has link, red when it is
// disabled, with the port's group colour along the top and a mark when PoE is
// powering something (GET /api/switch/<id>/ports, every 10 s).
//
// Reads only, and only while All devices is on show: nothing is asked while a job
// runs, the page is in the background or another view is open.

(function () {
  const NODE_EVERY = 5000, SWITCH_EVERY = 10000;
  const RETRY = 30000;       // before asking a device that failed again
  const cache = new Map();   // key → { ports, error, at, busy }

  const isNode = d => d.apiKind === 'luminode' && !!d.ip;
  const isSwitch = d => d.family === 'gigacore' && (d.apiKind === 'gen1' || d.apiKind === 'gen2') && !!d.ip;
  const keyOf = d => (isNode(d) ? 'n:' + d.ip : 's:' + d.id);
  function wanted(d) {
    return (isNode(d) || isSwitch(d)) && d.reachable && !d.sharedIp && !inRunningJob(d.id);
  }
  // The list is also on show above an open node, docked there by setView.
  function listShown() { const v = currentView(); return v === 'configure' || (v === 'node' && $('configureList').classList.contains('opsDock')); }
  function onShow() { return !!state && !document.hidden && listShown() && !jobActive(); }

  const COLOUR = /^#[0-9a-f]{3,8}$/i;   // a colour is text from the device: only a plain hex one goes into a style
  function stripe(colors) {
    const c = (colors || []).filter(x => COLOUR.test(x));
    if (!c.length) return '';
    return `background:linear-gradient(${c[0]} 50%, ${c[1] || c[0]} 50%)`;
  }

  const LIGHT = {
    streaming: ['data', 'data coming in'],
    streaming_continues: ['hold', 'data stopped: holding the last levels'],
    idle: ['idle', 'no data'],
  };

  function tile(p) {
    const [cls, what] = p.broken ? ['broken', 'port reported broken'] : LIGHT[p.state] || ['unknown', p.state ? p.state : 'data state not known'];
    const patched = !!p.short;
    const tip = [`Port ${p.port}`, p.dir && p.dir !== 'output' ? p.dir : '', patched ? p.source : 'nothing patched', p.block,
      p.rdm ? 'RDM on' : '', what].filter(Boolean).join(' · ');
    return `<span class="ptile${patched ? '' : ' empty'}${p.rdm ? ' rdm' : ''}" title="${esc(tip)}">
      <i class="ptile-stripe" style="${stripe(p.colors)}"></i><i class="ptile-led ${cls}"></i>
      <b>${esc(patched ? p.short : '–')}</b><small>${p.port}</small></span>`;
  }

  function square(p) {
    const cls = p.disabled ? 'off' : p.link === 'up' ? 'up' : p.link === 'down' ? 'down' : 'unknown';
    const what = p.disabled ? 'disabled' : p.link === 'up' ? `link${p.speed ? ' ' + p.speed : ''}` : p.link === 'down' ? 'no link' : 'link not known';
    const tip = [`Port ${p.port}`, p.legend, p.group, what, p.poe === 'sourcing' ? 'PoE powering a device' : p.poe === 'error' ? 'PoE error' : ''].filter(Boolean).join(' · ');
    const top = COLOUR.test(p.color || '') ? `background:${p.color}` : '';
    return `<span class="pport ${cls}${p.trunk ? ' trunk' : ''}${p.poe ? ' poe-' + esc(p.poe) : ''}" title="${esc(tip)}"><i style="${top}"></i><b>${p.port}</b></span>`;
  }

  function strip(ports) {
    const up = ports.filter(p => p.link === 'up' && !p.disabled).length, off = ports.filter(p => p.disabled).length;
    const poe = ports.filter(p => p.poe === 'sourcing').length, known = ports.some(p => p.link);
    const sum = [known ? `${up} of ${ports.length} linked` : `${ports.length} ports, link not read`, off ? `${off} disabled` : '', poe ? `${poe} PoE` : ''].filter(Boolean).join(' · ');
    return ports.map(square).join('') + `<span class="ptile-note">${esc(sum)}</span>`;
  }

  function inner(d) {
    const c = cache.get(keyOf(d));
    if (!wanted(d) || !c) return '';
    if (c.error) return c.ports ? '' : `<span class="ptile-note">Ports not read: ${esc(c.error)}</span>`;
    if (!c.ports) return '';
    return isNode(d) ? c.ports.map(tile).join('') : c.ports.length ? strip(c.ports) : '';
  }

  // html is the strip for one device row; the row is redrawn on every state push
  // and this fills it from what was last read.
  function html(d) {
    if (!isNode(d) && !isSwitch(d)) return '';
    return `<div class="ptiles${isSwitch(d) ? ' pports' : ''}" data-ptiles="${esc(keyOf(d))}">${inner(d)}</div>`;
  }

  function paint(d) {
    const k = keyOf(d);
    for (const el of document.querySelectorAll('[data-ptiles]')) {
      if (el.dataset.ptiles !== k) continue;
      const h = inner(d);
      if (el._h !== h) { el.innerHTML = h; el._h = h; }
    }
  }

  async function read(d) {
    const k = keyOf(d), c = cache.get(k) || {};
    const every = isNode(d) ? NODE_EVERY : SWITCH_EVERY;
    if (c.busy || (c.at && Date.now() - c.at < (c.error ? RETRY : every))) return;
    c.busy = true;
    cache.set(k, c);
    try {
      const r = await fetch(isNode(d) ? `/api/node/${d.ip}/porttiles` : `/api/switch/${encodeURIComponent(d.id)}/ports`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.ok === false) throw new Error(j.needsPassword ? 'it needs a password (open Configure)' : j.error || `HTTP ${r.status}`);
      c.ports = j.ports || [];
      c.error = '';
    } catch (e) {
      c.error = e.message;
      c.ports = null;
    }
    c.at = Date.now();
    c.busy = false;
    paint(d);
  }

  function tick() {
    if (!onShow()) return;
    const devs = state.devices || [];
    const keys = new Set(devs.map(keyOf));
    for (const k of [...cache.keys()]) if (!keys.has(k)) cache.delete(k);   // a device that left, or a node that moved address
    for (const d of devs) if (wanted(d)) read(d);
  }

  setInterval(tick, 1000);
  document.addEventListener('visibilitychange', tick);

  function key(list) {
    const nodes = list.some(isNode), switches = list.some(isSwitch);
    if (!nodes && !switches) return '';
    return `<div class="ptile-key">` +
      (nodes ? `<span title="One tile per DMX port: the universe that feeds it (A = Art-Net), with the port number in the corner"><b>Node ports</b></span>
        <span><i class="ptile-led data"></i>data</span><span><i class="ptile-led hold"></i>holding last levels</span>
        <span><i class="ptile-led idle"></i>no data</span><span><i class="ptile-rdm-key"></i>RDM on</span>` : '') +
      (switches ? `<span title="One square per switch port, with its group's colour along the top"><b>Switch ports</b></span>
        <span><i class="pport-key up"></i>link</span><span><i class="pport-key down"></i>no link</span>
        <span><i class="pport-key off"></i>disabled</span><span><i class="pport-key up poe"></i>PoE</span>` : '') + `</div>`;
  }

  window.PortTiles = { html, tick, key };
})();
