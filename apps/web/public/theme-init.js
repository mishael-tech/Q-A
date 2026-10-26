// Applies the saved/OS theme before first paint (kept as a file so CSP needs no inline scripts).
(function () {
  try {
    var t = localStorage.getItem('askbox.theme');
    var dark = t ? t === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
    if (dark) document.documentElement.classList.add('dark');
  } catch {
    /* storage blocked: keep the default theme */
  }
})();
