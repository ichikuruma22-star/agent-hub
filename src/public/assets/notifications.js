// Opt-in desktop notifications (off by default; never includes message body text).
const STORAGE_KEY = 'ahub_desktop_notify';

export const isDesktopNotifyEnabled = () => { try { return localStorage.getItem(STORAGE_KEY) === '1'; } catch { return false; } };
export const setDesktopNotifyEnabled = (on) => { try { localStorage.setItem(STORAGE_KEY, on ? '1' : '0'); } catch { /* ignore */ } };
export const shouldNotifyDesktop = ({ enabled, permission, hidden, focused }) =>
  Boolean(enabled && permission === 'granted' && (hidden || focused === false));

const seqPart = (p) => { const s = Number(p.seq || 0); return [s ? ` (#${s})` : '', s || Date.now()]; };
const FORMATTERS = {
  owner_mention: (p) => {
    const [tail, id] = seqPart(p);
    return ['You were mentioned', `@${p.sender || 'agent'} mentioned you in #${p.channel || 'general'}${tail}`, `owner-mention-${id}`];
  },
  approval: (p) => ['Approval needed', `@${p.agent_id || 'agent'} is waiting to run ${p.tool_name || 'tool'}`, `approval-${p.id || Date.now()}`],
  desktop_approval: (p) => ['Desktop approval needed', `@${p.agent} is waiting to use your desktop (${p.action})`, `desktop-approval-${p.id}`],
  relay: (p) => ['Relay waiting for approval', `@${p.from_agent} → @${p.target_agent} in #${p.channel}`, `relay-${p.id}`],
  paused: (p) => ['Agent paused', `@${p.target} is on hold in #${p.channel} after ${p.maxHops} agent-to-agent messages in a row`, `paused-${p.channel}-${p.target}`],
  proposal: (p) => {
    const [tail, id] = seqPart(p);
    return ['Proposal waiting for you', `@${p.sender || 'agent'} asks for a decision in #${p.channel || 'general'}${tail}`, `proposal-${id}`];
  },
  budget: (p) => {
    const agent = String(p.agent_id || p.agent || 'agent');
    const cap = Number(p.max_budget_usd ?? p.maxBudgetUsd ?? 0);
    return ['Agent paused', `@${agent} reached its spending cap${cap > 0 ? ` ($${cap.toFixed(2)})` : ''}`, `budget-${agent}-${Date.now()}`];
  },
  run_error: (p) => ['Agent run failed', `@${p.agent || 'agent'} ended with an error`, `run-error-${p.run_id || Date.now()}`],
};

export function formatDesktopNotification(kind, payload = {}) {
  if (!Object.hasOwn(FORMATTERS, kind)) return null;
  const [title, body, tag] = FORMATTERS[kind](payload);
  return { title: `Agent Hub · ${title}`, body, tag };
}

export function sendDesktopNotification(kind, payload, onClick = null) {
  if (typeof Notification === 'undefined') return false;
  const ok = shouldNotifyDesktop({
    enabled: isDesktopNotifyEnabled(),
    permission: Notification.permission,
    hidden: typeof document !== 'undefined' ? document.visibilityState !== 'visible' : true,
    focused: typeof document !== 'undefined' && typeof document.hasFocus === 'function' ? document.hasFocus() : false,
  });
  const note = ok ? formatDesktopNotification(kind, payload) : null;
  if (!note) return false;
  try {
    const n = new Notification(note.title, { body: note.body, tag: note.tag, icon: '/assets/app-icon-192.png' });
    n.onclick = () => { try { window.focus(); } catch { /* ignore */ } onClick?.(); n.close(); };
    return true;
  } catch { return false; }
}

export async function toggleDesktopNotifications() {
  if (typeof Notification === 'undefined') return { enabled: false, message: 'Desktop notifications are not supported in this browser.' };
  if (isDesktopNotifyEnabled()) { setDesktopNotifyEnabled(false); return { enabled: false, message: 'Desktop notifications are off' }; }
  const perm = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
  const enabled = perm === 'granted';
  setDesktopNotifyEnabled(enabled);
  return { enabled, message: enabled ? 'Desktop notifications are on' : 'This browser did not allow notifications.' };
}
