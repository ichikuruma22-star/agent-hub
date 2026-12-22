// What an invited teammate receives. Every JSON answer and every live event for a teammate passes through here,
// so no route has to remember which rooms are closed to that person. Approvals belong to the room owner.

const OWNER_LISTS = new Set(['approvals', 'runner_approvals', 'computer_approvals', 'recent_logs']);
const OWNER_EVENTS = new Set(['approval_requested', 'approval_resolved', 'mcp_trace']);
const ROOM_LINKS = new Set(['parent_channel', 'merged_into']);

const isObj = (v) => Boolean(v) && typeof v === 'object';
const roomName = (v) => (isObj(v) ? v.name : v);
const active = (rooms) => rooms.filter((c) => !c.archived).length;
const messages = (rooms) => rooms.reduce((n, c) => n + c.message_count, 0);

/** The room a live event is about, if any. `roomOfRun` finds it for events that name only their run. */
export function roomOfEvent(event, data, roomOfRun) {
  if (!isObj(data)) return null;
  if (event === 'channel_renamed') return data.to;
  if (event === 'channel_deleted') return data.name;
  const room = [data, data.message, data.run, data.channel_roster].map((r) => roomName(r?.channel)).find(Boolean);
  if (room) return room;
  const runId = data.run_id || data.approval?.run_id;
  return runId ? roomOfRun(runId) : null;
}

export const isOwnerEvent = (event) => OWNER_EVENTS.has(event);

/**
 * `data` without the records, names and counts of the rooms in `closed`. Returns `data` itself when nothing was taken out.
 * `closedRooms` lists those rooms with their session and message count, `roomExists` tells an old room name from a current one.
 */
export function teammateView(data, { closed, closedRooms, roomExists, roomOfRun }) {
  const isClosed = (v) => isObj(v) && !Array.isArray(v) && closed.has(roomName(v.channel));
  const walk = (value, key) => {
    if (!isObj(value)) return ROOM_LINKS.has(key) && closed.has(value) ? '' : value;
    if (Array.isArray(value)) {
      const kept = (OWNER_LISTS.has(key) ? [] : value)
        .filter((v) => !isClosed(v) && !(key === 'channels' && closed.has(roomName(v))))
        // This list keeps the names of rooms that were renamed or deleted since.
        .filter((v) => key !== 'excluded_channels' || (!closed.has(v) && roomExists(v)))
        .map((v) => walk(v));
      return kept.length === value.length && kept.every((v, i) => v === value[i]) ? value : kept;
    }
    const patch = {};
    for (const [k, v] of Object.entries(value)) {
      const next = isClosed(v) ? null : walk(v, k);
      if (next !== v) patch[k] = next;
    }
    if (closed.size) {
      // An agent that listens only in closed rooms would otherwise look like one that listens everywhere.
      if (patch.channels && !patch.channels.length && 'noChannels' in value) patch.noChannels = true;
      if (value.last_error && closed.has(roomOfRun(value.last_failed_run_id))) Object.assign(patch, { last_error: '', last_error_kind: '' });
      if ('total_messages' in value) patch.total_messages = value.total_messages - messages(closedRooms());
      if (key === 'counts' && 'channels' in value) {
        Object.assign(patch, { channels: value.channels - active(closedRooms()), messages: value.messages - messages(closedRooms()) });
      }
      if ('channel_count' in value) {
        const rooms = closedRooms().filter((c) => c.workspace_id === value.id);
        Object.assign(patch, { channel_count: value.channel_count - active(rooms), message_count: value.message_count - messages(rooms) });
      }
    }
    return Object.keys(patch).length ? { ...value, ...patch } : value;
  };
  return walk(data);
}

