// CI summaries only include counts. Keep source excerpts out of Actions logs.
import { appendFileSync, readFileSync } from 'node:fs';

const path = process.argv[2];
const input = readFileSync(path, 'utf8');
const report = path.endsWith('.lcov') ? coverage(input) : quality(input);
console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + '\n');

function quality(json) {
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error('Missing or invalid Oxlint report');
  }
  const { diagnostics, number_of_files: files, number_of_rules: rules } = data;
  if (!Array.isArray(diagnostics) || !Number.isInteger(files) || files < 1 || !Number.isInteger(rules) || rules < 1) {
    throw new Error('Incomplete Oxlint report');
  }
  // The command and annotation properties must stay on one line even for unusual filenames.
  const escape = (s) => String(s).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
    .replaceAll(':', '%3A').replaceAll(',', '%2C');
  for (const { filename, code, labels } of diagnostics) {
    const { line = 1, column = 1 } = labels?.[0]?.span ?? {};
    console.log(`::error file=${escape(filename)},line=${line},col=${column}::${escape(code || 'JavaScript parse error')}`);
  }
  if (diagnostics.length) process.exitCode = 1;
  return [
    '## JavaScript quality',
    '',
    '| Files checked | Rules | Findings |',
    '| ---: | ---: | ---: |',
    `| ${files} | ${rules} | ${diagnostics.length} |`,
    '',
    'Run `npm run check:quality` locally for details.',
  ].join('\n');
}

function coverage(lcov) {
  const files = lcov.match(/^SF:.+$/gm)?.length;
  if (!files || lcov.match(/^end_of_record$/gm)?.length !== files) throw new Error('Incomplete LCOV report');
  const total = (key) => {
    const counts = [...lcov.matchAll(new RegExp(`^${key}:([0-9]+)$`, 'gm'))];
    if (counts.length !== files) throw new Error(`Missing LCOV counts for ${key}`);
    return counts.reduce((sum, match) => sum + Number(match[1]), 0);
  };
  const row = (name, key) => {
    const hits = total(key + 'H');
    const found = total(key + 'F');
    if (hits > found) throw new Error(`Invalid LCOV totals for ${name}`);
    const percent = found ? (100 * hits / found).toFixed(2) + '%' : '—';
    return `| ${name} | ${hits} | ${found} | ${percent} |`;
  };
  return [
    '## Node test coverage',
    '',
    `Includes only the ${files} source files loaded by the tests.`,
    '',
    '| Metric | Covered | Total | Coverage |',
    '| --- | ---: | ---: | ---: |',
    row('Lines', 'L'),
    row('Branches', 'BR'),
    row('Functions', 'FN'),
  ].join('\n');
}
