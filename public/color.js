// The looks: one color on black, or that color flipped to the background.
// White, paper and neon come from Nah DJ. Purple, crimson and cream are
// from record covers. A theme is a font set with the looks it allows.
// Both are chosen in app/settings.tsx, which also saves them.
// Load this in <head>, without defer, so the page never flashes the wrong one.
(() => {
  const LIGHT = ['paper', 'splash', 'blood', 'cream'];
  // The first look of each is where it starts.
  const THEMES = {
    default: ['white', 'paper', 'aqua', 'splash', 'neon', 'purple', 'grape', 'crimson', 'blood', 'cream', 'brown'],
    sabbath: ['purple', 'grape'],
    paranoid: ['crimson', 'blood'],
    goodfoot: ['cream', 'brown'],
  };
  const read = (key) => {
    try { return localStorage.getItem(key); } catch { return null; }
  };
  const oldLook = () => {
    // Splash took the place of the first red.
    if (read('color') === 'red') return 'splash';
    // Before the looks there was only light and dark.
    return read('color') || (read('theme') === 'light' ? 'paper' : null);
  };
  const root = document.documentElement;
  const saved = read('font');
  const theme = Object.hasOwn(THEMES, saved ?? '') ? saved : 'default';
  const look = theme === 'default' ? oldLook() : read(`color.${theme}`);
  const looks = THEMES[theme];

  // The design system knows light and dark. The rest is in globals.css.
  root.dataset.font = theme;
  root.dataset.color = looks[Math.max(0, looks.indexOf(look))];
  root.dataset.bsTheme = LIGHT.includes(root.dataset.color) ? 'light' : 'dark';
  // Dark or light from the very first frame, before the styles are here.
  root.style.colorScheme = root.dataset.bsTheme;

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
