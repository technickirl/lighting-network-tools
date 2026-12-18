'use strict';
// Port tiles: under each LumiNode on All devices, one tile per DMX port with the
// universe that feeds it, a light for its data, a bar when RDM is on and a stripe
// in its process block's colour. Reads only (GET /api/node/<ip>/porttiles), every
// few seconds while All devices is on show; nothing is asked while a job runs, the
// page is in the background or another view is open.

(function () {
  const EVERY = 5000;        // between reads of a node
  const RETRY = 30000;       // before asking a node that failed again
  const cache = new Map();   // ip → { ports, noLive, error, at, busy }

  function wanted(d) {
    return d.apiKind === 'luminode' && d.ip && d.reachable && !d.sharedIp && !inRunningJob(d.id);
  }
  function onShow() { return !!state && !document.hidden && currentView() === 'configure' && !jobActive(); }

  const COLOUR = /^#[0-9a-f]{3,8}$/i;   // a colour is text from the node: only a plain hex one goes into a style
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

  function inner(d) {
    const c = cache.get(d.ip);
    if (!wanted(d) || !c) return '';
    if (c.error) return c.ports ? '' : `<span class="ptile-note">Ports not read: ${esc(c.error)}</span>`;
    return (c.ports || []).map(tile).join('');
  }

  // html is the strip for one device row; the row is redrawn on every state push
  // and this fills it from what was last read.
  function html(d) {
    if (d.apiKind !== 'luminode' || !d.ip) return '';
    return `<div class="ptiles" data-ptiles="${esc(d.ip)}">${inner(d)}</div>`;
  }

  function paint(d) {
    for (const el of document.querySelectorAll('[data-ptiles]')) {
      if (el.dataset.ptiles !== d.ip) continue;
      const h = inner(d);
      if (el._h !== h) { el.innerHTML = h; el._h = h; }
    }
  }

  async function read(d) {
    const c = cache.get(d.ip) || {};
    if (c.busy || (c.at && Date.now() - c.at < (c.error ? RETRY : EVERY))) return;
    c.busy = true;
    cache.set(d.ip, c);
    try {
      const r = await fetch(`/api/node/${d.ip}/porttiles`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.ok === false) throw new Error(j.needsPassword ? 'it needs a password (open Configure)' : j.error || `HTTP ${r.status}`);
      c.ports = j.ports || [];
      c.noLive = !!j.noLivePorts;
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
    const ips = new Set(devs.map(d => d.ip));
    for (const ip of [...cache.keys()]) if (!ips.has(ip)) cache.delete(ip);   // a node that left, or moved address
    for (const d of devs) if (wanted(d)) read(d);
  }

  setInterval(tick, 1000);
  document.addEventListener('visibilitychange', tick);

  const KEY = `<div class="ptile-key" title="One tile per DMX port: the universe that feeds it (A = Art-Net), with the port number in the corner">
    <span><i class="ptile-led data"></i>data</span><span><i class="ptile-led hold"></i>holding last levels</span>
    <span><i class="ptile-led idle"></i>no data</span><span><i class="ptile-rdm-key"></i>RDM on</span></div>`;

  window.PortTiles = { html, tick, key: () => KEY };
})();
