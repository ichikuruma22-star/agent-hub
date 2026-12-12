(() => {
  'use strict';

  const $ = selector => document.querySelector(selector);
  document.documentElement.classList.add('enhanced');
  const menu = $('#menu');
  const theme = $('#theme');
  menu.hidden = theme.hidden = false;

  function setMenu(open) {
    $('#navigation').classList.toggle('open', open);
    menu.setAttribute('aria-expanded', open);
  }

  menu.addEventListener('click', () => setMenu(menu.getAttribute('aria-expanded') !== 'true'));
  $('#navigation').addEventListener('click', () => setMenu(false));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
      setMenu(false);
      menu.focus();
    }
  });

  function setTheme(dark) {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    theme.setAttribute('aria-pressed', dark);
    $('meta[name="theme-color"]').content = dark ? '#101112' : '#f4f4ef';
  }

  try { setTheme(localStorage.getItem('agent-hub-theme') !== 'light'); } catch { setTheme(true); }
  theme.addEventListener('click', () => {
    setTheme(document.documentElement.dataset.theme !== 'dark');
    try { localStorage.setItem('agent-hub-theme', document.documentElement.dataset.theme); } catch { /* Private browsing */ }
  });

  // A missing or rate-limited public count should never block the room.
  async function showStarCount() {
    try {
      const response = await fetch('https://api.github.com/repos/ichikuruma22-star/agent-hub', {
        credentials: 'omit', referrerPolicy: 'no-referrer'
      });
      if (!response.ok) return;
      const { stargazers_count: stars } = await response.json();
      if (Number.isSafeInteger(stars) && stars >= 0) {
        $('#stars span').textContent = stars.toLocaleString();
        $('#stars').hidden = false;
      }
    } catch { /* The GitHub link still works offline. */ }
  }
  showStarCount();
})();
