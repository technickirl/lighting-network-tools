'use strict';
// Page layout: Auto (phone layout on a narrow screen), Phone or Desktop. Each browser
// keeps its own choice. Loaded in <head>, before the page is drawn, so a phone never
// shows the desktop layout first. The phone layout is the .phone class on <html>;
// style.css and nodeconfig.css hold its rules.
(function () {
  const KEY = 'commission.layout';
  const narrow = window.matchMedia('(max-width: 700px)');
  const MODES = ['auto', 'phone', 'desktop'];
  let mode = 'auto';
  try { const v = JSON.parse(localStorage.getItem(KEY)); if (MODES.includes(v)) mode = v; } catch {}

  function apply() {
    const phone = mode === 'phone' || (mode === 'auto' && narrow.matches);
    document.documentElement.classList.toggle('phone', phone);
    for (const b of document.querySelectorAll('#layoutToggle button')) b.classList.toggle('on', b.dataset.layout === mode);
    const note = document.getElementById('layoutNote');
    if (note) note.textContent = mode === 'auto' ? (phone ? 'Phone layout: this screen is narrow.' : 'Desktop layout: this screen is wide.') : '';
  }
  apply();
  if (narrow.addEventListener) narrow.addEventListener('change', apply); else narrow.addListener(apply);

  document.addEventListener('DOMContentLoaded', () => {
    for (const b of document.querySelectorAll('#layoutToggle button')) {
      b.addEventListener('click', () => {
        mode = b.dataset.layout;
        try { localStorage.setItem(KEY, JSON.stringify(mode)); } catch {}
        apply();
      });
    }
    apply();
  });
})();
