// Context menu for sidebar channels (right-click, ⋯ button, Shift+F10 / ContextMenu key).

export function buildChannelMenuItems(channel, { unread = 0, muted = false, callbacks = {} } = {}) {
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
    [!isGeneral && !archived && callbacks.onToggleKind, isTemp ? 'promote-main' : 'move-temp', isTemp ? 'Promote to main' : 'Move to temp sub-thread', callbacks.onToggleKind],
    [callbacks.onToggleMute, muted ? 'unmute' : 'mute', muted ? 'Unmute notifications' : 'Mute channel', callbacks.onToggleMute],
    [!isGeneral && callbacks.onRename, 'rename', 'Rename channel…', callbacks.onRename],
    [callbacks.onEditTopic, 'topic', 'Edit topic…', callbacks.onEditTopic],
    [!isGeneral && callbacks.onToggleArchive, archived ? 'unarchive' : 'archive', archived ? 'Unarchive channel' : 'Archive channel…', callbacks.onToggleArchive],
    [callbacks.onCopyName, 'copy-name', `Copy #${(isObj && channel.display_name) || name}`, callbacks.onCopyName],
    [callbacks.onExport, 'export-transcript', 'Export transcript…', callbacks.onExport],
    [callbacks.onSettings, 'settings', 'Channel settings…', callbacks.onSettings],
  ].filter(([ok]) => ok).map(([, id, label, action]) => ({ id, label, action }));
  if (!isGeneral && callbacks.onDelete) {
    items.push({ id: 'delete', label: 'Delete channel…', danger: true, separatorBefore: items.length > 0, action: callbacks.onDelete });
  }
  return items;
}

export function bindChannelMenu(list, callbacks) {
  const { getChannel, getUnread, isMuted } = callbacks;
  const mk = (tag, props, role) => { const el = Object.assign(document.createElement(tag), props); el.setAttribute('role', role); return el; };
  const chOf = (el) => el?.dataset.ch || el?.dataset.chMenu;
  const clamp = (v, max) => Math.max(6, Math.min(v, max - 6));
  const menu = mk('div', { popover: 'auto', className: 'channel-context-menu' }, 'menu');
  document.body.append(menu);
  let invoker = null;

  function openFor(row, anchorEl, { x = null, y = null } = {}) {
    const name = chOf(row);
    if (!name || name === 'all') return false;
    const ch = (typeof getChannel === 'function' ? getChannel(name) : null) || { name, archived: false };
    const unread = typeof getUnread === 'function' ? Number(getUnread(name) || 0) : 0;
    const muted = typeof isMuted === 'function' ? Boolean(isMuted(name)) : false;
    const descriptors = buildChannelMenuItems(ch, { unread, muted, callbacks });
    if (!descriptors.length) return false;

    invoker = anchorEl || row;
    const nodes = [], buttons = [];
    for (const d of descriptors) {
      if (d.separatorBefore) nodes.push(mk('div', { className: 'channel-menu-sep' }, 'separator'));
      const btn = mk('button', { type: 'button', textContent: d.label, className: d.danger ? 'danger' : '' }, 'menuitem');
      btn.dataset.menuAction = d.id;
      btn.addEventListener('click', () => { menu.hidePopover(); invoker?.focus?.(); d.action(name, ch); });
      nodes.push(btn);
      buttons.push(btn);
    }

    menu.setAttribute('aria-label', `Actions for #${name}`);
    menu.replaceChildren(...nodes);
    menu.showPopover();
    const rect = invoker.getBoundingClientRect();
    menu.style.left = `${clamp(x ?? rect.left, window.innerWidth - menu.offsetWidth)}px`;
    menu.style.top = `${clamp(y ?? rect.bottom + 4, window.innerHeight - menu.offsetHeight)}px`;
    buttons[0]?.focus();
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
  menu.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll('[role="menuitem"]')];
    if (!items.length) return;
    if (e.key === 'Escape') { menu.hidePopover(); invoker?.focus?.(); return; }
    if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); items[e.key === 'Home' ? 0 : items.length - 1].focus(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const idx = items.indexOf(document.activeElement);
      items[idx < 0 ? 0 : (idx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
    }
  });
  return { openFor };
}
