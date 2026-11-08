  // ── Theme toggle ────────────────────────────────────────────────────────────
  const themeToggle = document.getElementById('theme-toggle');

  function updateThemeToggleLabel() {
    const isDark = document.documentElement.classList.contains('dark');
    themeToggle.textContent = isDark ? 'Light mode' : 'Dark mode';
    themeToggle.setAttribute('aria-label', isDark ? 'Switch to light mode' : 'Switch to dark mode');
  }

  themeToggle.addEventListener('click', () => {
    const isDark = document.documentElement.classList.toggle('dark');
    try { localStorage.setItem('theme', isDark ? 'dark' : 'light'); } catch (e) {}
    updateThemeToggleLabel();
  });

  updateThemeToggleLabel();

