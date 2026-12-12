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

  // Share the public count between the homepage and comparison guide.
  async function showStarCount() {
    const key = 'agent-hub-stars';
    const label = $('#stars span');
    const valid = count => Number.isSafeInteger(count) && count >= 0;
    label.textContent = 'Star';
    $('#stars').hidden = false;
    try {
      const cached = JSON.parse(localStorage.getItem(key));
      const age = Date.now() - cached?.at;
      if (age >= 0 && age < 3600000 && valid(cached.count)) {
        label.textContent = cached.count.toLocaleString();
        return;
      }
    } catch { /* Storage can be disabled in private browsing. */ }
    try {
      const response = await fetch('https://api.github.com/repos/ichikuruma22-star/agent-hub', {
        credentials: 'omit', referrerPolicy: 'no-referrer'
      });
      if (!response.ok) return;
      const { stargazers_count: stars } = await response.json();
      if (valid(stars)) {
        label.textContent = stars.toLocaleString();
        localStorage.setItem(key, JSON.stringify({ at: Date.now(), count: stars }));
      }
    } catch { /* The GitHub link still works offline. */ }
  }
  showStarCount();
})();
