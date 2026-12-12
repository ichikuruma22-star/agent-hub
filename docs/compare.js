(() => {
  'use strict';

  const project = document.getElementById('project');
  const index = document.getElementById('index-links');
  const comparisons = [...document.querySelectorAll('#comparisons article')];

  function show(id) {
    const selected = comparisons.find(item => item.id === id);
    if (!selected) return;
    for (const item of comparisons) item.hidden = item !== selected;
    project.value = selected.id;
  }

  for (const item of comparisons) {
    project.add(new Option(item.dataset.title, item.id));
    const link = document.createElement('a');
    link.href = '#' + item.id;
    const text = [item.dataset.title, item.querySelector('h2').textContent, item.dataset.stars];
    for (const label of text) {
      const span = document.createElement('span');
      span.textContent = label;
      link.append(span);
    }
    link.lastElementChild.setAttribute('aria-label', item.dataset.stars + ' stars');
    link.addEventListener('click', event => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      history.pushState(null, '', link.hash);
      show(item.id);
      project.focus({ preventScroll: true });
      document.querySelector('.chooser').scrollIntoView();
    });
    index.append(link);
  }
  project.addEventListener('change', () => {
    show(project.value);
    history.replaceState(null, '', '#' + project.value);
  });
  document.querySelector('.chooser').hidden = false;
  document.getElementById('directory').hidden = false;
  show(comparisons[0].id);
  function followLink() {
    show(location.hash.slice(1) || comparisons[0].id);
  }
  window.addEventListener('hashchange', followLink);
  followLink();
})();
