import { redactSecrets } from './redact.js';

const ISSUE_URL = 'https://github.com/ichikuruma22-star/agent-hub/issues/new';
const KIND_COPY = {
  bug: ['What went wrong?', 'What happened?', 'Which steps led to the problem? What did you see?', 'What did you expect? (optional)'],
  idea: ['What would help?', 'What slows you down?', 'Describe a task that is hard to complete today.', 'How could it work? (optional)'],
};

// Best effort for user-pasted text. Review is mandatory even when nothing matches.
const scrub = (text) => redactSecrets(text
  .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[private key removed]')
  .replace(/\bBearer\s+[^\s,]+/gi, 'Bearer [removed]')
  .replace(/\b(?:github_pat_|ahub_)[\w-]{12,}/gi, '[token removed]')
  .replace(/\b(?:password|api[_-]?key|token|secret)\s*[:=]\s*("[^"\n]*"|'[^'\n]*'|[^\s,&]+)/gi, '[credential removed]')
  .replace(/(?:[A-Z]:[\\/]Users[\\/]|\/(?:home|Users)\/)[^\\/\s]+/gi, '~')
  .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '[email removed]'));

// Explicitly allow only version numbers and platform identifiers. Never serialize /api/about.
export function feedbackEnvironment({ version, node, platform, arch } = {}) {
  const rel = (s) => (/^v?\d+\.\d+\.\d+$/.test(s) ? `v${s.replace(/^v/, '')}` : '');
  return [
    rel(version) && `Agent Hub ${rel(version)}`, rel(node) && `Node ${rel(node)}`,
    ['darwin', 'linux', 'win32', 'freebsd'].includes(platform) && platform,
    ['x64', 'arm64', 'arm', 'ia32', 'riscv64'].includes(arch) && arch,
  ].filter(Boolean).join(' · ');
}

export function buildFeedbackDraft({ kind, summary, details, outcome = '', environment }, info) {
  const bug = kind === 'bug', env = environment && feedbackEnvironment(info);
  const rawTitle = `${bug ? '[Bug]' : '[Feature]'} ${summary.trim().replace(/\s+/g, ' ')}`;
  const rawBody = [
    `${bug ? '## Steps and observed behavior' : '## Workflow problem'}\n\n${details.trim()}`,
    outcome.trim() && `${bug ? '## Expected behavior' : '## Proposed change'}\n\n${outcome.trim()}`,
    env && `## Environment\n\n${env}`,
  ].filter(Boolean).join('\n\n');
  const title = scrub(rawTitle), body = scrub(rawBody), link = new URL(ISSUE_URL);
  link.searchParams.set('title', title);
  link.searchParams.set('body', body);
  const copyOnly = link.href.length > 2000;
  return { markdown: `# ${title}\n\n${body}`, url: copyOnly ? ISSUE_URL : link.href, redacted: title !== rawTitle || body !== rawBody, copyOnly };
}

export function openFeedback(info) {
  const dialog = document.getElementById('feedbackDialog');
  if (dialog.open) return;
  const q = (sel) => dialog.querySelector(sel);
  const form = q('form'), fields = form.elements, review = q('#feedbackReview');
  const preview = review.querySelector('pre'), status = review.querySelector('[role="status"]'), link = review.querySelector('[data-open-issue]');
  const kindBtns = [...form.querySelectorAll('[data-kind-choice]')], env = feedbackEnvironment(info);
  fields.environment.parentElement.classList.toggle('hidden', !env);
  form.querySelector('[data-environment]').textContent = `Include ${env}`;

  let kind = 'bug';
  const clearPreview = () => { preview.textContent = ''; link.removeAttribute('href'); };
  const setKind = (next) => {
    kind = next;
    for (const btn of kindBtns) {
      const active = btn.dataset.kindChoice === kind;
      btn.setAttribute('aria-pressed', String(active));
      btn.classList.toggle('active', active);
    }
    const [sumPh, detLbl, detPh, outLbl] = kind === 'bug' ? KIND_COPY.bug : KIND_COPY.idea;
    fields.summary.placeholder = sumPh;
    form.querySelector('[data-detail-label]').textContent = detLbl;
    fields.details.placeholder = detPh;
    form.querySelector('[data-outcome-label]').textContent = outLbl;
  };
  const edit = () => { review.classList.add('hidden'); form.classList.remove('hidden'); clearPreview(); fields.summary.focus(); };

  kindBtns.forEach((btn) => { btn.onclick = () => setKind(btn.dataset.kindChoice); });
  q('[data-close-feedback]').onclick = () => dialog.close();
  review.querySelector('[data-edit]').onclick = edit;
  form.onsubmit = (e) => {
    e.preventDefault();
    for (const f of [fields.summary, fields.details]) if (!f.value.trim()) { f.value = ''; f.reportValidity(); return; }
    const draft = buildFeedbackDraft({ kind, ...Object.fromEntries(new FormData(form)) }, info);
    preview.textContent = draft.markdown;
    link.href = draft.url;
    link.firstChild.textContent = draft.copyOnly ? 'Open blank issue ' : 'Open on GitHub ';
    status.textContent = draft.redacted ? 'Some private details were removed. Check the text for anything else you want to omit.' : '';
    review.querySelector('[data-destination]').textContent = draft.copyOnly
      ? 'This draft is too long for a link. Copy the Markdown, open a blank issue and paste it into GitHub for review.'
      : 'Opening GitHub sends this draft to GitHub in the URL. It may appear in browser history. Only you can submit the public issue.';
    form.classList.add('hidden');
    review.classList.remove('hidden');
    preview.focus();
    preview.scrollTop = 0;
  };
  review.querySelector('[data-copy]').onclick = async () => {
    try { await navigator.clipboard.writeText(preview.textContent); status.textContent = 'Markdown copied.'; }
    catch {
      const range = document.createRange(), sel = window.getSelection();
      range.selectNodeContents(preview);
      sel.removeAllRanges();
      sel.addRange(range);
      status.textContent = 'Clipboard unavailable. Copy the selected text manually.';
    }
  };
  dialog.onclose = () => { form.reset(); clearPreview(); };
  setKind('bug');
  dialog.showModal();
  edit();
}
