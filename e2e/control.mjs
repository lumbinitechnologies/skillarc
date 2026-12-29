// Exercise the real period tests in a private, disposable source tree.
import { mkdtempSync, readFileSync, writeFileSync, cpSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const directory = mkdtempSync(join(tmpdir(), 'period-control-'));
const file = 'src/modules/attendance/period-picker.ts';
const suite = 'src/modules/attendance/period-picker.test.ts';
try {
  for (const source of [file, suite, 'src/modules/mobile/student/academic-time.ts'])
    cpSync(source, join(directory, source));
  const original = readFileSync(file, 'utf8');
  const run = () =>
    spawnSync(process.execPath, ['--import', 'tsx', join(directory, suite)], {
      encoding: 'utf8',
      timeout: 30000,
    });
  assert.equal(run().status, 0);
  const target = 'scheduled: scheduled.has(period)';
  assert.ok(original.includes(target));
  writeFileSync(join(directory, file), original.replace(target, 'scheduled: false'));
  const broken = run();
  assert.equal(broken.status, 1);
  assert.match(broken.stdout, /scheduled and extra periods/);
  assert.match(broken.stdout, /scheduled: true/);
  assert.match(broken.stdout, /scheduled: false/);
  writeFileSync(join(directory, file), original);
  assert.equal(run().status, 0);
  console.log('PASS: baseline green, missing scheduled periods detected, restored copy green');
} finally {
  rmSync(directory, { recursive: true, force: true });
}
