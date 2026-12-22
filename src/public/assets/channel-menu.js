// Context menu for sidebar channels (right-click, ⋯ button, Shift+F10 / ContextMenu key).

export function buildChannelMenuItems(channel, { unread = 0, muted = false, callbacks = {}, owner = true } = {}) {
  const isObj = Boolean(channel && typeof channel === 'object');
  const name = typeof channel === 'string' ? channel : channel?.name;
  if (!name || name === 'all') return [];
  const wsId = isObj && channel.workspace_id ? String(channel.workspace_id) : 'default';
  const isGeneral = name === 'general' || (wsId !== 'default' && name === `${wsId}__general`);
  const archived = Boolean(isObj && channel.archived);
  const isTemp = Boolean(isObj && channel.kind === 'temp' && !isGeneral);
  const rawParent = isObj && channel.parent_channel ? String(channel.parent_channel) : '';
  const parentLabel = rawParent
    ? (wsId !== 'default' && rawParent.startsWith(`${wsId}__`) ? rawParent.slice(wsId.length + 2) : rawParent)
    : 'general';

  const items = [
    [unread > 0 && callbacks.onMarkRead, 'mark-read', 'Mark as read', callbacks.onMarkRead],
    [!archived && !isTemp && callbacks.onStartSubthread, 'start-subthread', 'Start sub-thread…', callbacks.onStartSubthread],
    [!isGeneral && !archived && callbacks.onMergeBack, 'merge-back', `Pull back to #${parentLabel}…`, callbacks.onMergeBack],
    [owner && !isGeneral && !archived && callbacks.onToggleKind, isTemp ? 'promote-main' : 'move-temp', isTemp ? 'Make it a main room' : `Make it a sub-thread of #${parentLabel}`, callbacks.onToggleKind],
    [callbacks.onToggleMute, muted ? 'unmute' : 'mute', muted ? 'Unmute' : 'Mute', callbacks.onToggleMute],
    // The owner changes name and topic in the room settings. A teammate may only change the topic.
    [!owner && callbacks.onEditTopic, 'topic', 'Edit topic…', callbacks.onEditTopic],
    [owner && !isGeneral && callbacks.onToggleArchive, archived ? 'unarchive' : 'archive', archived ? 'Unarchive' : 'Archive…', callbacks.onToggleArchive],
    [callbacks.onCopyName, 'copy-name', `Copy #${(isObj && channel.display_name) || name}`, callbacks.onCopyName],
    [callbacks.onExport, 'export-transcript', 'Export transcript…', callbacks.onExport],
    [owner && callbacks.onSettings, 'settings', 'Room settings…', callbacks.onSettings],
  ].filter(([ok]) => ok).map(([, id, label, action]) => ({ id, label, action }));
  if (owner && !isGeneral && callbacks.onDelete) {
    items.push({ id: 'delete', label: 'Delete…', danger: true, separatorBefore: items.length > 0, action: callbacks.onDelete });
  }
  return items;
}

const mk = (tag, props, role) => { const el = Object.assign(document.createElement(tag), props); el.setAttribute('role', role); return el; };
const clamp = (v, max) => Math.max(6, Math.min(v, max - 6));

/** A popup menu shared by many rows: placement, arrow keys, and focus back to the button that opened it. */
function createMenu() {
  const el = mk('div', { popover: 'auto', className: 'channel-context-menu' }, 'menu');
  document.body.append(el);
  let invoker = null;
  let closedAt = 0;
  const close = () => { el.hidePopover(); invoker?.focus?.(); };
  el.addEventListener('beforetoggle', (e) => { if (e.newState === 'closed') closedAt = performance.now(); });
  el.addEventListener('keydown', (e) => {
    const items = [...el.querySelectorAll('[role="menuitem"]')].filter((b) => b.offsetWidth);
    if (!items.length) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return close(); } // the panel behind stays open
    if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); items[e.key === 'Home' ? 0 : items.length - 1].focus(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const idx = items.indexOf(document.activeElement);
      items[idx < 0 ? 0 : (idx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
    }
  });
  function open(anchor, label, { x = null, y = null, alignEnd = false } = {}) {
    // A click on the button of an open menu has already dismissed it: leave it closed.
    if (anchor === invoker && performance.now() - closedAt < 200) return;
    invoker = anchor;
    el.setAttribute('aria-label', label);
    el.showPopover();
    const rect = anchor.getBoundingClientRect();
    const below = rect.bottom + 4;
    const top = below + el.offsetHeight > window.innerHeight && rect.top > el.offsetHeight + 8 ? rect.top - el.offsetHeight - 4 : below;
    el.style.left = `${clamp(x ?? (alignEnd ? rect.right - el.offsetWidth : rect.left), window.innerWidth - el.offsetWidth)}px`;
    el.style.top = `${clamp(y ?? top, window.innerHeight - el.offsetHeight)}px`;
    [...el.querySelectorAll('[role="menuitem"]')].find((b) => b.offsetWidth)?.focus();
  }
  return { el, open, close };
}

/** A row's "…" menu. It closes before the action runs, so dialogs hand focus back to the row; a button that asks "Sure?" keeps it open. */
export function createActionMenu() {
  const menu = createMenu();
  menu.el.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b && (!b.classList.contains('danger') || b.dataset.confirmArmed === '1')) menu.close();
  }, true);
  return menu;
}

export function bindChannelMenu(list, callbacks) {
  const { getChannel, getUnread, isMuted, isOwner, getPinItem } = callbacks;
  const chOf = (el) => el?.dataset.ch || el?.dataset.chMenu;
  const menu = createMenu();

  function openFor(row, anchorEl, { x = null, y = null } = {}) {
    const name = chOf(row);
    if (!name || name === 'all') return false;
    const ch = (typeof getChannel === 'function' ? getChannel(name) : null) || { name, archived: false };
    const unread = typeof getUnread === 'function' ? Number(getUnread(name) || 0) : 0;
    const muted = typeof isMuted === 'function' ? Boolean(isMuted(name)) : false;
    const descriptors = buildChannelMenuItems(ch, { unread, muted, callbacks, owner: isOwner ? isOwner() : true });
    if (!descriptors.length) return false;
    const pin = getPinItem?.(ch);
    if (pin) descriptors.splice(descriptors[0].id === 'mark-read' ? 1 : 0, 0, pin);

    const nodes = [];
    for (const d of descriptors) {
      if (d.separatorBefore) nodes.push(mk('div', { className: 'channel-menu-sep' }, 'separator'));
      const btn = mk('button', { type: 'button', textContent: d.label, className: d.danger ? 'danger' : '' }, 'menuitem');
      btn.dataset.menuAction = d.id;
      btn.addEventListener('click', () => { menu.close(); d.action(name, ch); });
      nodes.push(btn);
    }

    menu.el.replaceChildren(...nodes);
    menu.open(anchorEl || row, `Actions for #${name}`, { x, y });
    return true;
  }

  list.addEventListener('contextmenu', (e) => {
    const row = e.target.closest('[data-ch], [data-ch-menu]'), name = chOf(row);
    if (!name || name === 'all') return;
    e.preventDefault();
    openFor(row, row, !e.clientX && !e.clientY ? {} : { x: e.clientX, y: e.clientY });
  });
  list.addEventListener('click', (e) => {
    const more = e.target.closest('[data-ch-menu]');
    if (!more) return;
    e.preventDefault();
    e.stopPropagation();
    openFor(more, more);
  });
  list.addEventListener('keydown', (e) => {
    const row = (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) ? e.target.closest('[data-ch], [data-ch-menu]') : null;
    if (!row || row.dataset.ch === 'all') return;
    e.preventDefault();
    openFor(row, row);
  });
  return { openFor };
}
