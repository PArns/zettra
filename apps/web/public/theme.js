// Applies the saved theme before first paint (the CSP forbids inline scripts, so this is a file).
// Keep in step with applyTheme() in src/lib/theme.ts.
(function () {
  var theme = 'dark';
  try {
    var saved = localStorage.getItem('zettra.theme');
    if (saved === 'light' || saved === 'system') theme = saved;
  } catch (e) {
    /* storage blocked: stay dark */
  }
  var root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme === 'system' ? 'light dark' : theme;
  document.querySelectorAll('meta[name="theme-color"]').forEach(function (m) {
    var dark = theme === 'dark' || (theme === 'system' && m.media.indexOf('dark') >= 0);
    m.content = dark ? '#0b1424' : '#eef6fb';
  });
})();
