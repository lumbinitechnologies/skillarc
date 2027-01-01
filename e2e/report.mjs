import { existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
const rows = JSON.parse(readFileSync('e2e/scenarios.json'));
const ids = new Set(rows.map((r) => r.id));
assert.equal(ids.size, rows.length);
for (const row of rows) {
  assert(existsSync(row.source), 'Review removed source for ' + row.id);
  assert(row.file ? !row.need : ['manual', 'blocked', 'untested'].includes(row.need), row.id);
}
const report = process.argv.includes('--results')
  ? JSON.parse(readFileSync('test-results/results.json'))
  : null;
const results = new Map();
function collect(suites) {
  for (const suite of suites) {
    collect(suite.suites ?? []);
    for (const spec of suite.specs) {
      const id = spec.title.split(' ')[0];
      const row = rows.find((r) => r.id === id);
      assert.equal(row?.file, 'e2e/' + spec.file, 'Unregistered scenario ' + id);
      assert(!results.has(id), 'Duplicate ' + id);
      const attempts = spec.tests.flatMap((t) => t.results);
      const states = attempts.map((a) => a.status);
      const status = states.includes('interrupted')
        ? 'interrupted'
        : !states.length || states.every((s) => s === 'skipped')
          ? 'skipped'
          : states.every((s) => s === 'passed')
            ? 'passed'
            : states.at(-1) === 'passed'
              ? 'flaky'
              : 'failed';
      results.set(id, {
        status,
        attempts: states,
        ms: attempts.reduce((sum, a) => sum + a.duration, 0),
      });
    }
  }
}
if (process.argv.includes('--discover')) {
  const listing = JSON.parse(
    execFileSync(
      process.execPath,
      ['node_modules/@playwright/test/cli.js', 'test', '--list', '--reporter=json'],
      {
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
      },
    ),
  );
  collect(listing.suites);
  assert.deepEqual(new Set(results.keys()), new Set(rows.filter((r) => r.file).map((r) => r.id)));
  results.clear();
}
if (report) collect(report.suites);
for (const r of rows) {
  if (r.file) assert(readFileSync(r.file, 'utf8').includes(r.id), 'Missing reference ' + r.id);
  Object.assign(r, results.get(r.id) ?? { status: r.need ?? 'unexecuted' });
}
const counts = (group) =>
  Object.fromEntries(
    [
      'passed',
      'failed',
      'flaky',
      'interrupted',
      'skipped',
      'unexecuted',
      'blocked',
      'untested',
      'manual',
    ].map((k) => [k, group.filter((r) => r.status === k).length]),
  );
const summary = (group) => ({
  total: group.length,
  registered: group.filter((r) => r.file).length,
  executed: group.filter((r) => ['passed', 'failed', 'flaky'].includes(r.status)).length,
  ...counts(group),
});
const roles = [...new Set(rows.map((r) => r.role))];
const output = {
  environment: 'disposable local Supabase + local Next.js production build',
  browser:
    report?.config?.projects
      ?.map((project) => project.use?.browserName ?? project.name)
      .filter(Boolean)
      .join(', ') || 'chromium',
  started: report?.stats.startTime,
  duration: report?.stats.duration,
  all: summary(rows),
  boundaries: summary(rows.filter((r) => r.boundary)),
  roles: Object.fromEntries(
    roles.map((role) => [role, summary(rows.filter((r) => r.role === role))]),
  ),
  rows,
};
console.log(output.all);
for (const row of rows) {
  if (['failed', 'flaky', 'interrupted', 'skipped'].includes(row.status))
    console.log(row.status, row.id);
}
const table = [
  '| ID | Primary role and scope | Expected outcome or open workflow | Fixture | Layer | Test | Status | Next verification |',
  '|---|---|---|---|---|---|---|---|',
  ...rows.map((r) =>
    [
      '',
      r.id,
      r.role + ' (' + r.scope + ')',
      '[' + r.outcome + '](../' + r.source + ')',
      r.fixture,
      r.layer,
      r.file ? '[' + r.file + '](../' + r.file + ')' : '—',
      r.status,
      r.next,
      '',
    ]
      .join(' | ')
      .trim(),
  ),
].join('\n');
if (report) {
  writeFileSync('test-results/coverage.json', JSON.stringify(output, null, 2));
  writeFileSync('test-results/coverage.md', '# Local workflow results\n\n' + table + '\n');
} else {
  const file = 'docs/FIXTURE_COVERAGE.md';
  const marker = '\n## Workflow register\n';
  const expected =
    readFileSync(file, 'utf8').split(marker)[0] +
    marker +
    '\nGenerated from [scenarios](../e2e/scenarios.json). Unexecuted means this source inventory carries no run result. See the [runner](../e2e/README.md) for local evidence.\n\n' +
    table +
    '\n';
  if (process.argv.includes('--write')) writeFileSync(file, expected);
  else
    assert(
      readFileSync(file, 'utf8') === expected,
      'Regenerate workflow register with node e2e/report.mjs --write',
    );
}
const routes = readdirSync('src/app', { recursive: true })
  .filter((f) => /(^|\/)(page\.tsx|route\.ts)$/.test(f))
  .sort();
if (process.argv.includes('--write')) writeFileSync('e2e/routes.txt', routes.join('\n') + '\n');
const known = new Set(readFileSync('e2e/routes.txt', 'utf8').trim().split('\n'));
for (const path of routes) if (!known.has(path)) console.warn('Review new route:', path);
if (process.env.WEB_DIFF_BASE) {
  const changed = execFileSync(
    'git',
    ['diff', '--name-only', process.env.WEB_DIFF_BASE, 'HEAD', '--', 'src', 'supabase/migrations'],
    { encoding: 'utf8' },
  );
  if (changed)
    console.warn('Review changed behavior against #100, including existing routes:\n' + changed);
  // Inventory candidate handlers only: a name match does not prove assertions or coverage.
  for (const path of changed.trim().split('\n').filter(p => /^src\/app\/.*\/route\.ts$/.test(p))) {
    const methods = (source) => [...source.matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)].map(m => m[1]);
    let before = '';
    try { before = execFileSync('git', ['show', `${process.env.WEB_DIFF_BASE}:${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { /* added route */ }
    const current = existsSync(path) ? readFileSync(path, 'utf8') : '';
    const candidates = rows.filter(row => row.source === path || path.startsWith(row.source + '/') || row.source.startsWith(path.replace(/\/route\.ts$/, '') + '/')).map(row => row.id);
    console.warn(`Route review candidate ${path}: base direct exports [${methods(before)}]; current direct exports [${methods(current)}]; scenario candidates [${candidates}]. Inspect changed behavior and re-exports manually; this is not coverage evidence.`);
  }

}
