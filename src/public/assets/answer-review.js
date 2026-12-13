import { api, copyToClipboard } from './api.js';
import { getBlindRound, getCompareTargets } from './ux.js';
import { escHtml } from './markdown.js';

const $ = id => document.getElementById(id);

// Only compare visible, submitted answers. A selection is local to this dialog.
export function reviewAnswers({ root, replies }) {
  if (!root || root.deleted_at || getBlindRound(root)?.status === 'sealed') return [];
  const targets = getCompareTargets(root);
  const answers = new Map();
  for (const reply of replies) {
    if (!targets.includes(reply.sender) || reply.channel !== root.channel || reply.reply_to !== root.seq ||
        reply.deleted_at || reply.meta?.blind_sealed || !reply.body?.trim()) continue;
    answers.set(reply.sender, reply);
  }
  return [...answers.values()];
}

export function shuffledAnswers(answers, random = Math.random) {
  const list = [...answers];
  for (let n = list.length - 1; n > 0; n--) {
    const j = Math.floor(random() * (n + 1));
    [list[n], list[j]] = [list[j], list[n]];
  }
  return list;
}

export function sameReview(first, current) {
  if (first.root?.id !== current.root?.id || first.root?.channel !== current.root?.channel ||
      first.root?.body !== current.root?.body || first.root?.subject !== current.root?.subject) return false;
  const a = reviewAnswers(first);
  const b = reviewAnswers(current);
  return a.length === b.length && a.every((item, n) =>
    item.seq === b[n].seq && item.sender === b[n].sender && item.body === b[n].body);
}

export function reviewCard(answer, index, pick, agents = []) {
  const selected = index === pick;
  const author = pick < 0 ? null : agents.find((a) => a.id === answer.sender);
  const name = author?.display_name && author.display_name !== answer.sender ? author.display_name : '';
  const heading = pick < 0 ? 'Answer ' + String.fromCharCode(65 + index)
    : [name, '@' + answer.sender, author?.role].filter(Boolean).join(' · ');
  return `<article class="answer-option${selected ? ' is-choice' : ''}">
    <div><strong>${escHtml(heading)}</strong>
      <button type="button" class="btn-secondary btn-xs" data-choose="${index}" aria-pressed="${selected}">
        ${selected ? 'Selected' : 'Choose'}
      </button>
    </div>
    <pre tabindex="0">${escHtml(answer.body)}</pre>
  </article>`;
}

export function openAnswerReview({ thread, winner, sender, current, notify, room, agents = [] }) {
  const dialog = $('compareReviewDialog');
  const list = $('compareReviewList');
  const status = $('compareReviewNote');
  const actions = $('compareActions');
  const answers = shuffledAnswers(reviewAnswers(thread));
  const { root } = thread;
  let pick = answers.findIndex(answer => answer.sender === winner);
  if (dialog.open || !answers.length || (winner && pick < 0)) return;
  const drafts = new Map();
  const question = root.body.replace(/^(?:@[\w.-]+[ \t]*)+\r?\n\r?\n/, '');
  $('compareQuestion').textContent = question;

  function render() {
    list.innerHTML = answers.map((a, i) => reviewCard(a, i, pick, agents)).join('');
    status.textContent = pick < 0
      ? 'Names and run details are hidden here. Replies may identify their authors. Choose one to reveal the names.'
      : 'Your choice is private. Posting the instruction below may start an agent run.';
    actions.replaceChildren();
    if (pick < 0) return;
    const target = answers[pick].sender;
    actions.innerHTML = `<label for="reviewInstruction">Reply in #${escHtml(room)} as @${escHtml(sender)}</label>
      <textarea id="reviewInstruction" class="field-textarea" rows="2" maxlength="4000"></textarea>
      <div class="form-actions">
        <button type="button" class="btn-secondary btn-sm" data-copy-choice>Copy answer</button>
        <button type="button" class="btn-primary btn-sm" data-post-choice>Post to room</button>
      </div>`;
    const input = $('reviewInstruction');
    input.value = drafts.get(target) ?? ('@' + target + ' Please go ahead with this approach.');
    input.oninput = () => drafts.set(target, input.value);
    actions.querySelector('[data-copy-choice]').onclick = async () => {
      if (!await copyToClipboard(answers[pick].body, 'Answer copied')) {
        const range = document.createRange();
        range.selectNodeContents(list.querySelector('.is-choice pre'));
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
        status.textContent = 'Clipboard unavailable. Copy the selected answer manually.';
      }
    };
    actions.querySelector('[data-post-choice]').onclick = async () => {
      const body = input.value.trim();
      if (!body) return input.focus();
      const controls = [...dialog.querySelectorAll('[data-choose], [data-post-choice], textarea')];
      controls.forEach(el => { el.disabled = true; });
      try {
        const latest = thread.comparison_revision ? null : await api('/api/messages/' + root.seq + '/thread');
        if (!dialog.open || !input.isConnected) return;
        if (!current() || (latest && !sameReview(thread, latest))) {
          status.textContent = 'This comparison changed. Reopen the thread to review the current replies.';
          return;
        }
        await api('/api/messages', { method: 'POST', body: JSON.stringify({
          channel: root.channel, sender, body, kind: 'decision', reply_to: root.seq,
          comparison_revision: thread.comparison_revision,
        }) });
        if (input.isConnected) dialog.close();
        notify('Decision posted to #' + room, 'success');
      } catch (error) {
        if (input.isConnected) status.textContent = error.message || 'Could not post the decision.';
      } finally {
        controls.forEach(el => { el.disabled = false; });
      }
    };
  }

  list.onclick = event => {
    const button = event.target.closest('[data-choose]');
    if (!button || button.disabled || pick === Number(button.dataset.choose)) return;
    pick = Number(button.dataset.choose);
    render();
    list.querySelector('.is-choice button').focus({ preventScroll: true });
  };
  $('compareReviewClose').onclick = () => dialog.close();
  dialog.onclose = () => {
    list.onclick = null;
    actions.replaceChildren();
    list.replaceChildren();
    status.textContent = '';
    $('compareQuestion').textContent = '';
  };
  render();
  dialog.showModal();
  list.querySelector('.is-choice button')?.scrollIntoView({ block: 'nearest' });
}
