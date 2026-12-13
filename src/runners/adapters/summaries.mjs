// One-line, human-readable summaries of tool calls for the activity list and approval cards.
import { SHELL_TOOLS } from '../protected.mjs';

const FILE_PATH_TOOLS = new Set(['Read', 'Edit', 'Write', 'NotebookEdit']);

function clip(s, n = 160) {
  const str = String(s ?? '').replace(/\s+/g, ' ').trim();
  return str.length > n ? `${str.slice(0, n - 1)}…` : str;
}

export function summarizeToolInput(name, input = {}) {
  const i = input && typeof input === 'object' ? input : {};
  if (SHELL_TOOLS.has(name)) {
    const cmd = i.command ?? i.cmd ?? i.description;
    return clip(Array.isArray(cmd) ? cmd.join(' ') : cmd);
  }
  if (FILE_PATH_TOOLS.has(name)) return clip(i.file_path || i.notebook_path || i.path);
  if (name === 'file_change') {
    const paths = Array.isArray(i.paths) ? i.paths.join(', ') : '';
    return clip(paths || i.grantRoot || i.file_path || i.path || 'File changes');
  }
  if (name === 'Glob' || name === 'Grep') return clip(`${i.pattern || ''}${i.path ? ` in ${i.path}` : ''}`);
  if (name === 'WebFetch') return clip(i.url);
  if (name === 'WebSearch') return clip(i.query);
  if (name === 'ExitPlanMode') return 'Plan ready for review';
  if (name === 'AskUserQuestion') return clip((i.questions || []).map((q) => q.question).join(' / ') || 'Question for you');
  if (name === 'Task' || name === 'Agent') return clip(i.description || i.prompt);
  return clip(Object.values(i).find((v) => typeof v === 'string') || '');
}
