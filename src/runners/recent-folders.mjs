import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';

function contains(root, candidate) {
  const rel = path.relative(root, candidate);
  return !rel || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

// Check only names supplied by the owner's picker. Never enumerate the host filesystem.
export async function eligibleRecentFolders(candidates, protectedFolders = []) {
  const roots = new Set(protectedFolders);
  await Promise.all(protectedFolders.map((f) => realpath(f).then((r) => roots.add(r), () => {})));
  const isProtected = (folder) => [...roots].some((root) => contains(root, folder));
  const result = [];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.trim() || candidate.length > 4096) continue;
    const trimmed = candidate.trim();
    if (process.platform === 'win32' && /^[\\/]{2}/.test(trimmed)) continue;
    const folder = path.resolve(trimmed);
    if (isProtected(folder)) continue;
    try {
      const resolved = await realpath(folder);
      if (isProtected(resolved) || !(await stat(resolved)).isDirectory()) continue;
      if (!result.some((other) => path.relative(other, resolved) === '')) result.push(resolved);
      if (result.length === 8) break;
    } catch {
      /* folder moved, disconnected, or private */
    }
  }
  return result;
}
