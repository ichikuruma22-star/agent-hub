(() => {
  'use strict';

  const $ = selector => document.querySelector(selector);
  const all = selector => document.querySelectorAll(selector);

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function select(group, current) {
    for (const button of all(group)) button.setAttribute('aria-pressed', button === current);
  }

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

  // This is a sample conversation. Nothing is sent to a room or a model.
  const names = { you: 'You', claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini' };
  const brief = [
    ['you', '@Claude, add a dark theme to our website.', 'Task assigned to Claude Code'],
    ['claude', 'I’ll add the switch. Can @Codex test it and @Gemini update the guide?', 'Claude Code proposed a plan']
  ];
  const endings = {
    approve: [
      ['claude', 'The theme switch is in Settings. I’ve shared the change with both agents.', 'Plan shared with Codex and Gemini'],
      ['codex', 'The switch works, but reloading the page resets it. @Claude, can you save the choice?', 'Codex found a failing reload test'],
      ['claude', 'Fixed. The site now remembers the choice on this device.', 'Claude Code updated the patch'],
      ['gemini', 'I added the steps for switching themes to the guide.', 'Gemini updated the guide'],
      ['codex', 'All three checks pass, including reload. The patch is ready for your review.', 'Checks passed · ready for review']
    ],
    revise: [
      ['claude', 'I’ll keep the work here. How about starting with the system theme alone?', 'Claude Code suggested a smaller change'],
      ['claude', 'I’ve left the new plan in the room for you to review. Nothing was sent to the other agents.', 'Revised plan waiting for review']
    ],
    reject: [
      ['claude', 'I’ve stopped here. Codex and Gemini won’t receive the plan.', 'Handoff cancelled']
    ]
  };
  const responses = { approve: 'Approved.', revise: 'Please revise the plan.', reject: 'Don’t share this plan.' };
  const log = $('#messages');
  const activity = $('#activity');
  const decision = $('#decision');
  const play = $('#play');
  const range = $('#progress');
  let step = 1;
  let choice = '';
  let note = '';
  let filter = 'all';
  let timer;
  let speed = 1;

  // The first frame shows the brief and the initial answer together.
  const finalStep = () => 2 + endings[choice || 'approve'].length;
  const waiting = () => step === 1 && !choice;

  function conversation() {
    const rows = [...brief];
    if (choice) {
      rows.push(['you', (responses[choice] + ' ' + note).trim(), responses[choice]], ...endings[choice]);
    }
    return rows.slice(0, step + 1);
  }

  function avatar(id) {
    if (id === 'you') return element('span', 'avatar you', 'Y');
    const img = element('img', 'avatar');
    img.src = 'assets/' + id + '.svg';
    img.alt = '';
    return img;
  }

  function message([id, text], index) {
    const row = element('div', 'message');
    const body = element('div');
    const author = element('div', 'author', names[id]);
    author.append(element('small', '', '10:0' + index));
    const content = element('p');
    for (const part of text.split(/(@Claude|@Codex|@Gemini)/g)) {
      content.append(part.startsWith('@') ? element('strong', '', part) : part);
    }
    body.append(author, content);
    row.append(avatar(id), body);
    return row;
  }

  function renderMessages(rows) {
    select('[data-filter]', $('[data-filter="' + filter + '"]'));
    log.replaceChildren();
    $('#events').replaceChildren();
    const last = rows[rows.length - 1][0];
    const lit = filter === 'all' ? [last] : [filter];
    if (filter === 'all' && choice === 'approve' && step === 2) lit.push('codex', 'gemini');
    highlight(lit);
    $('#clear').hidden = filter === 'all';
    rows.forEach((row, index) => {
      if (filter !== 'all' && row[0] !== filter) return;
      log.append(message(row, index));
      $('#events').append(element('li', '', row[2]));
    });
    if (!log.childElementCount) {
      const empty = names[filter] + ' hasn’t replied. Select Agent Hub to see the whole room.';
      log.append(element('p', 'empty', empty));
      $('#events').append(element('li', '', empty));
    }
    log.hidden = !activity.hidden;
    log.scrollTop = waiting() ? 0 : log.scrollHeight;
    activity.scrollTop = activity.scrollHeight;
  }

  function render() {
    const done = step === finalStep();
    decision.hidden = !waiting();
    $('.frame').classList.toggle('playback', !waiting());
    $('.transport').hidden = waiting();
    $('#flag').textContent = waiting() ? 'Your turn' : done ? 'Finished' : timer ? 'Playing' : 'Paused';
    $('#back').disabled = step === 1;
    $('#next').disabled = done || waiting();
    range.max = finalStep();
    range.value = step;
    $('#step').textContent = step + ' / ' + finalStep();
    const label = timer ? 'Pause' : done ? 'Replay' : 'Play';
    play.disabled = waiting();
    play.classList.toggle('playing', Boolean(timer));
    play.querySelector('span').textContent = label;
    play.setAttribute('aria-label', label + ' demo');
    renderMessages(conversation());
  }

  function stop() {
    clearInterval(timer);
    timer = null;
  }

  function seek(target, resume = false) {
    stop();
    if (target <= 1) {
      choice = '';
      note = '';
      $('#note').value = '';
      $('#note').hidden = true;
      $('#add-note').setAttribute('aria-expanded', false);
    }
    step = Math.max(1, Math.min(target, choice ? finalStep() : 1));
    if (waiting()) {
      filter = 'all';
      setActivity(false);
    } else if (resume && step < finalStep()) {
      timer = setInterval(() => seek(step + 1, true), 3200 / speed);
    }
    render();
  }

  function restart() {
    filter = 'all';
    setActivity(false);
    seek(1);
  }

  function setActivity(show) {
    activity.hidden = !show;
    $('#mode').setAttribute('aria-pressed', show);
    $('#mode span').textContent = show ? 'Chat' : 'Activity';
    $('#mode').setAttribute('aria-label', show ? 'Show chat' : 'Show activity');
  }

  for (const button of all('[data-filter]')) {
    button.addEventListener('click', () => {
      filter = filter === button.dataset.filter ? 'all' : button.dataset.filter;
      renderMessages(conversation());
    });
  }
  $('#mode').addEventListener('click', () => {
    setActivity(activity.hidden);
    renderMessages(conversation());
  });
  $('#clear').addEventListener('click', () => {
    filter = 'all';
    renderMessages(conversation());
    $('[data-filter="all"]').focus({ preventScroll: true });
  });
  $('#add-note').addEventListener('click', () => {
    const input = $('#note');
    input.hidden = !input.hidden;
    $('#add-note').setAttribute('aria-expanded', !input.hidden);
    if (input.hidden) input.value = '';
    else input.focus();
  });
  $('#reset').addEventListener('click', () => restart());
  $('#back').addEventListener('click', () => seek(step - 1));
  $('#next').addEventListener('click', () => seek(step + 1));
  range.addEventListener('input', () => seek(Number(range.value)));
  play.addEventListener('click', () => {
    if (step === finalStep()) restart();
    else seek(step, !timer);
  });
  $('#rate').addEventListener('click', () => {
    speed = speed === 4 ? 1 : speed * 2;
    $('#rate').textContent = speed + '×';
    $('#rate').setAttribute('aria-label', 'Playback speed ' + speed + '×');
    if (timer) seek(step, true);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && timer) seek(step);
  });

  function decide(value) {
    choice = value;
    note = $('#note').value.trim();
    filter = 'all';
    setActivity(false);
    seek(2, true);
    play.focus({ preventScroll: true });
  }
  decision.addEventListener('submit', event => {
    event.preventDefault();
    decide('approve');
  });
  for (const button of all('#decision button[type="button"][data-choice]')) {
    button.addEventListener('click', () => decide(button.dataset.choice));
  }
  $('.frame').hidden = false;
  restart();

  function highlight(active) {
    for (const wire of all('[data-line]')) {
      const id = wire.dataset.line;
      const lit = active.includes(id);
      wire.classList.toggle('lit', lit);
      $('[data-filter="' + id + '"]').classList.toggle('working', lit);
    }
  }

  // Sealed sample replies. Both are local examples and the vote is never recorded.
  const answers = [...all('[data-answer]')];
  const labels = ['A', 'B'];
  const authors = ['gemini', 'codex'];
  let selected = null;
  function vote(pick) {
    selected = pick;
    answers.forEach((button, index) => {
      button.disabled = pick !== null;
      button.classList.toggle('picked', pick === index);
      button.firstElementChild.textContent = pick === null ? labels[index] : names[authors[index]];
    });
    $('#vote-again').hidden = pick === null;
    $('#verdict').textContent = pick === null
      ? 'Pick an answer to reveal the agents.'
      : 'You picked ' + names[authors[pick]] + '’s reply.';
    highlight(pick === null ? ['gemini', 'codex'] : [authors[pick]]);
  }
  answers.forEach((button, index) => button.addEventListener('click', () => {
    vote(index);
    $('#vote-again').focus({ preventScroll: true });
  }));
  $('#vote-again').addEventListener('click', () => {
    vote(null);
    answers[0].focus({ preventScroll: true });
  });
  for (const button of all('[data-demo]')) {
    button.addEventListener('click', () => {
      if (button.getAttribute('aria-pressed') === 'true') return;
      select('[data-demo]', button);
      stop();
      const blind = button.dataset.demo === 'blind';
      $('#blind').hidden = !blind;
      $('#handoff').hidden = blind;
      for (const node of all('[data-filter]')) node.disabled = blind;
      if (blind) vote(selected);
      else render();
    });
  }

  // Load only the selected screenshot or video.
  const shot = $('.shot');
  const viewer = $('#viewer');
  for (const button of all('[data-shot]')) {
    button.addEventListener('click', () => {
      select('[data-shot]', button);
      shot.href = 'screenshots/' + button.dataset.shot + '.png';
      shot.querySelector('img').src = shot.href;
      shot.querySelector('img').alt = button.querySelector('span').textContent.trim() + ' in Agent Hub';
    });
  }

  function preview(event) {
    if (!viewer.showModal || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const media = event.currentTarget === shot ? shot.querySelector('img').cloneNode() : element('video');
    if (media.tagName === 'VIDEO') {
      media.src = $('#watch').href;
      media.controls = true;
      media.playsInline = true;
      media.autoplay = true;
    }
    viewer.append(media);
    viewer.showModal();
  }

  shot.addEventListener('click', preview);
  $('#watch').addEventListener('click', preview);
  viewer.addEventListener('close', () => {
    viewer.querySelector('video')?.pause();
    viewer.querySelector('img, video')?.remove();
  });
  viewer.addEventListener('click', event => {
    if (event.target === viewer) viewer.close();
  });

  const command = $('#command');
  const hint = $('#hint');
  const methods = {
    source: [command.textContent, hint.textContent],
    brew: [
      'brew install ichikuruma22-star/tap/agent-hub\nagent-hub start --open',
      'Install the CLI with Homebrew on macOS or Linux.'
    ],
    docker: [
      'docker run --rm -p 127.0.0.1:18790:18790 -e AGENT_HUB_HOST=0.0.0.0 -v agent-hub-data:/data ghcr.io/ichikuruma22-star/agent-hub:4.0.0 src/server.mjs',
      'Open http://127.0.0.1:18790 on this machine. The named volume keeps your room across restarts.'
    ],
    setup: [
      'node --no-warnings cli.mjs setup --list\nnode --no-warnings cli.mjs setup --dry-run',
      'Run in the cloned repository to preview changes. To apply them, run node --no-warnings cli.mjs setup.'
    ],
    demo: [
      'git clone https://github.com/ichikuruma22-star/agent-hub.git\ncd agent-hub\nnpm run demo',
      'Launch a temporary sample room on your computer with Git and Node.js 22.13 or newer.'
    ]
  };

  const copyLabel = $('#copy span');
  let copyTimer;
  for (const button of all('[data-method]')) {
    button.addEventListener('click', () => {
      select('[data-method]', button);
      [command.textContent, hint.textContent] = methods[button.dataset.method];
      copyLabel.textContent = 'Copy';
    });
  }
  $('#copy').addEventListener('click', async () => {
    clearTimeout(copyTimer);
    try {
      await navigator.clipboard.writeText(command.textContent);
      copyLabel.textContent = 'Copied';
    } catch {
      const selection = window.getSelection();
      selection.selectAllChildren(command);
      copyLabel.textContent = 'Select & copy';
    }
    copyTimer = setTimeout(() => { copyLabel.textContent = 'Copy'; }, 2600);
  });

  function revealTarget() {
    const target = document.getElementById(location.hash.slice(1));
    if (target?.tagName === 'DETAILS') target.open = true;
  }
  window.addEventListener('hashchange', revealTarget);
  revealTarget();
})();
