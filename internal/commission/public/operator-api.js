'use strict';

// Only time out reads. A lost write acknowledgement cannot tell us whether a change took effect.
async function operatorRequest(url, body) {
  const controller = new AbortController();
  const read = body === undefined;
  const timeout = read ? setTimeout(() => controller.abort(), url.includes('/rdm') ? 120000 : 10000) : null;
  try {
    const response = await fetch(url, read ? {signal:controller.signal, cache:'no-store'} :
      {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.ok === false) throw Error(data?.error || 'Unexpected response (HTTP ' + response.status + ')');
    return data;
  } finally { clearTimeout(timeout); }
}

function deviceMatches(d) {
  const q = document.getElementById('opsDevice').value.toLowerCase().trim();
  const filter = document.getElementById('opsFilter').value;
  if (q && ![d.name,d.ip,d.serial,d.model,d.typeLabel].join(' ').toLowerCase().includes(q)) return false;
  if (filter === 'issue') return !!(d.sharedIp || !d.reachable || d.reachWarning);
  if (filter === 'offline') return !d.reachable;
  return !filter || filter === d.apiKind || filter === d.family;
}

// Two different fixtures on one slot. One fixture found on two ports of a universe does not overlap itself.
function slotConflict(owners) { return owners.some(o => o.f.uid !== owners[0].f.uid); }

// Keep every endpoint, even when a UID is reported on more than one port.
function rigInventory(nodes) {
  const records = [], slots = new Map();
  for (const n of nodes) for (const p of n.ports || []) {
    const u = n.art ? 0 : fxSacnUniverse(p);
    for (const f of n.read[p.port]?.fixtures || []) {
      const x = {n,p,f,u,key:[n.id,p.port,f.uid].join('|'), problems:[],
        url:fxBase(n) + '/rdm/' + p.port + '/fixture/' + encodeURIComponent(f.uid)};
      records.push(x);
      if (f.error) x.problems.push(f.error);
      if (!u) x.problems.push('Unknown sACN universe');
      if (!f.start || !f.footprint) { x.problems.push('Unknown footprint or address'); continue; }
      const end = f.start + f.footprint - 1;
      if (end > 512) x.problems.push('Past 512');
      if (!u) continue;
      if (!slots.has(u)) slots.set(u, Array.from({length:512}, () => []));
      const grid = slots.get(u);
      for (let a = Math.max(1,f.start); a <= Math.min(512,end); a++) grid[a-1].push(x);
    }
  }
  for (const grid of slots.values()) for (const owners of grid) {
    if (slotConflict(owners)) for (const x of owners) if (!x.problems.includes('Overlap')) x.problems.push('Overlap');
  }
  records.sort((a,b) => a.u-b.u || a.f.start-b.f.start);
  return {records,slots};
}

// WKWebView does not provide browser prompts in the tablet shell.
// Keep Cancel as the default on escape, dismissal and unsupported browsers.
function operatorDialog(message, initial) {
  const dialog = document.createElement('dialog');
  if (!dialog.showModal) return Promise.resolve(null);
  dialog.className = 'operator-dialog';
  dialog.setAttribute('aria-labelledby', 'operator-question');
  dialog.innerHTML = '<form method="dialog"><p id="operator-question"></p>' +
    '<input aria-label="New layout name" maxlength="60">' +
    '<div class="modal-actions"><button class="btn" type="button">Cancel</button>' +
    '<button class="btn btn-primary" value="accept">Continue</button></div></form>';
  const input = dialog.querySelector('input');
  dialog.querySelector('p').textContent = message;
  const edit = initial !== undefined;
  input.hidden = !edit;
  input.disabled = !edit;
  input.required = edit;
  input.value = initial || '';
  dialog.querySelector('button').onclick = () => dialog.close();
  if (edit) dialog.querySelector('.btn-primary').textContent = 'Save copy';
  document.body.appendChild(dialog);
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue === 'accept' ? (edit ? input.value : true) : null);
    }, {once:true});
    dialog.showModal();
    if (edit) input.select();
  });
}
