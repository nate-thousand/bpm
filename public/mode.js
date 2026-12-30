// Light, dark or system. Bootstrap's color mode pattern: data-bs-theme on <html>.
// Load this in <head>, without defer, so the page never flashes the wrong mode.
(() => {
  const KEY = 'theme';
  const read = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
  const save = (v) => { try { localStorage.setItem(KEY, v); } catch { /* private window: the choice lasts for this page */ } };
  const system = matchMedia('(prefers-color-scheme: light)');
  // No saved choice: use data-default-mode on <html>, or dark, which is the base look.
  let choice = read() || document.documentElement.dataset.defaultMode || 'dark';

  const apply = () => {
    document.documentElement.dataset.bsTheme = choice === 'auto' ? (system.matches ? 'light' : 'dark') : choice;
    document.querySelectorAll('[data-bs-theme-value]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.bsThemeValue === choice)));
  };
  // For your own switch: designMode.set('light' | 'dark' | 'auto'). Pass false second to not remember it.
  window.designMode = { get: () => choice, set: (v, keep = true) => { choice = v; if (keep) save(v); apply(); } };
  apply();
  system.addEventListener('change', () => { if (choice === 'auto') apply(); });
  document.addEventListener('DOMContentLoaded', apply);
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-bs-theme-value]');
    if (b) window.designMode.set(b.dataset.bsThemeValue);
  });
})();
