import { api, showToast } from './api.js';

const $ = (id) => document.getElementById(id);
const STORAGE_KEY = 'ahub_recent_working_folders';
let renderVersion = 0, clearVersion = 0;

function storedFolders() {
  try {
    const val = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(val) ? val.filter((f) => typeof f === 'string').slice(0, 8) : [];
  } catch { return []; }
}

const checkFolders = async (folders) =>
  (await api('/api/runner/recent-folders/check', { method: 'POST', body: JSON.stringify({ folders }) })).folders;

export function nextFolderHistory(stored, checked) {
  if (!Array.isArray(checked)) return { history: stored, show: [], changed: false };
  const history = checked.filter((f) => typeof f === 'string').slice(0, 8);
  return { history, show: history, changed: history.length !== stored.length || history.some((f, i) => f !== stored[i]) };
}

export async function refreshRecentFolders() {
  const version = ++renderVersion, select = $('acRecentFolders'), stored = storedFolders();
  select.classList.add('hidden');
  select.replaceChildren(new Option('Recent folders…', ''));
  if (!stored.length) return;
  let folders = null;
  try { folders = await checkFolders(stored); } catch { folders = null; }
  if (version !== renderVersion) return;
  const next = nextFolderHistory(stored, folders);
  if (next.changed) {
    try {
      if (next.history.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(next.history));
      else localStorage.removeItem(STORAGE_KEY);
    } catch { /* storage unavailable */ }
  }
  if (!next.show.length) return;
  for (const folder of next.show) select.add(new Option(folder, folder));
  select.add(new Option('Clear recent folders', 'clear'));
  select.classList.remove('hidden');
}

export async function rememberWorkingFolder(folder) {
  if (!folder) return;
  const version = clearVersion;
  try {
    const [resolved] = await checkFolders([folder]);
    if (!resolved || version !== clearVersion) return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify([resolved, ...storedFolders().filter((f) => f !== resolved)].slice(0, 8)));
    await refreshRecentFolders();
  } catch { /* saving an agent does not depend on recent-folder suggestions */ }
}

export function bindRecentFolders() {
  const input = $('acCwd'), select = $('acRecentFolders');
  let selection = 0;
  $('acHubFolder').addEventListener('click', () => { ++selection; input.value = ''; input.focus(); });
  select.addEventListener('change', async () => {
    const request = ++selection, choice = select.value;
    select.selectedIndex = 0;
    if (!choice) return;
    if (choice === 'clear') {
      ++clearVersion;
      try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
      await refreshRecentFolders();
      return input.focus();
    }
    const version = renderVersion, before = input.value;
    try {
      const [folder] = await checkFolders([choice]);
      if (folder && version === renderVersion && request === selection && input.value === before) {
        input.value = folder;
        return input.focus();
      }
    } catch { /* revalidate on reopen */ }
    if (version !== renderVersion || request !== selection || input.value !== before) return;
    showToast('That working folder is unavailable.', 'info');
    await refreshRecentFolders();
  });
  window.addEventListener('storage', (e) => {
    if (e.key !== null && e.key !== STORAGE_KEY) return;
    if (!e.newValue) ++clearVersion;
    if ($('agentConfigForm').offsetParent) refreshRecentFolders();
  });
}
