// Logo theme integration. Works with the existing setTheme() buttons.
(function () {
  const themes = ['default', 'dark', 'purple', 'green', 'orange'];
  function applyLogoTheme(theme) {
    if (!themes.includes(theme)) return;
    document.body.dataset.logoTheme = theme;
    try { localStorage.setItem('studentLogoTheme', theme); } catch (_) {}
  }
  document.addEventListener('DOMContentLoaded', function () {
    const rows = document.querySelectorAll('.theme-row');
    rows.forEach(function (row) {
      const onclick = row.getAttribute('onclick') || '';
      const match = onclick.match(/setTheme\(['"]([^'"]+)/);
      if (match) row.addEventListener('click', function () { applyLogoTheme(match[1]); });
    });
    let stored = 'default';
    try { stored = localStorage.getItem('studentLogoTheme') || 'default'; } catch (_) {}
    applyLogoTheme(stored);
  });
})();
