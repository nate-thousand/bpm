// The four looks of Nah DJ: white, paper, red and neon. Each tap of the color
// button moves to the next, and the phone remembers it.
// Load this in <head>, without defer, so the page never flashes the wrong one.
(() => {
  const KEY = 'color';
  const COLORS = ['white', 'paper', 'red', 'neon'];
  const read = () => {
    try {
      // Before the four looks there was only light and dark.
      return localStorage.getItem(KEY) || (localStorage.getItem('theme') === 'light' ? 'paper' : null);
    } catch { return null; }
  };
  const root = document.documentElement;
  let at = Math.max(0, COLORS.indexOf(read()));

  const apply = () => {
    // The design system knows light and dark. The rest is in globals.css.
    root.dataset.bsTheme = COLORS[at] === 'paper' ? 'light' : 'dark';
    root.dataset.color = COLORS[at];
    // Dark or light from the very first frame, before the styles are here.
    root.style.colorScheme = root.dataset.bsTheme;
  };
  window.nextColor = () => {
    at = (at + 1) % COLORS.length;
    try { localStorage.setItem(KEY, COLORS[at]); } catch { /* private window: the choice lasts for this page */ }
    apply();
  };
  apply();

  // The browser may offer to install the app before React starts. Keep the
  // offer for the Install button, so no bar pops up by itself.
  const offer = (event) => {
    window.installPrompt = event;
    window.dispatchEvent(new Event('installchange'));
  };
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    offer(event);
  });
  window.addEventListener('appinstalled', () => offer(null));
})();
