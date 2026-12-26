'use strict';
// Apply before the page paints. Storage may be unavailable in a private browser.
(() => {
  const key = 'commission.colourScheme';
  const root = document.documentElement;
  function apply(value) {
    root.dataset.theme = ['Graphite', 'Daylight'].includes(value) ? value : 'Original';
  }
  let saved;
  try { saved = localStorage.getItem(key) || localStorage.getItem('lnt.preview.theme'); } catch {}
  apply(saved);
  document.addEventListener('DOMContentLoaded', () => {
    const picker = document.getElementById('colourScheme');
    picker.value = root.dataset.theme;
    picker.addEventListener('change', () => {
      apply(picker.value);
      try { localStorage.setItem(key, root.dataset.theme); } catch {}
    });
    window.addEventListener('storage', event => {
      if (event.key !== key) return;
      apply(event.newValue);
      picker.value = root.dataset.theme;
    });
  });
})();
