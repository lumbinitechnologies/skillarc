import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  existsSync,
  statSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seed } from './seed.mjs';

process.umask(0o077);
for (const name of [
  '.env',
  '.env.local',
  '.env.development',
  '.env.development.local',
  '.env.production',
  '.env.production.local',
]) {
  if (existsSync(name)) throw new Error('Use a clean checkout without environment files');
}
for (const port of [58520, 58521, 58522, 38521, 38523, 38524]) {
  await new Promise((resolve, reject) => {
    const server = createServer().once('error', reject);
    server.listen(port, '127.0.0.1', () => server.close(resolve));
  });
}
const project = 'skillarc-web-' + randomUUID().slice(0, 12);
const dir = mkdtempSync(join(tmpdir(), project + '-'));
const cli = (...args) =>
  execFileSync('supabase', [...args, '--workdir', dir], {
    stdio: ['ignore', 'pipe', 'ignore'],
    encoding: 'utf8',
    timeout: 600000,
  });
const clean = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  NEXT_TELEMETRY_DISABLED: '1',
  PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
};
mkdirSync(join(dir, 'supabase'));
cpSync('supabase/migrations', join(dir, 'supabase/migrations'), { recursive: true });
writeFileSync(
  join(dir, 'supabase/config.toml'),
  `project_id = "${project}"
[api]
port = 58521
[db]
port = 58522
shadow_port = 58520
major_version = 17
[db.seed]
enabled = false
[studio]
enabled = false
[local_smtp]
enabled = false
[analytics]
enabled = false
[realtime]
enabled = false
[auth]
site_url = "http://127.0.0.1:38521"
additional_redirect_urls = ["http://127.0.0.1:38521/auth/callback"]
enable_signup = false
[auth.rate_limit]
sign_in_sign_ups = 150
`,
);
console.log('Local synthetic project', project, dir);
try {
  cli('start', '-x', 'imgproxy,edge-runtime,postgres-meta,vector,logflare,pooler');
  const env = JSON.parse(cli('status', '-o', 'json'));
  const password = randomUUID();
  const ids = await seed(project, env, password);
  console.log('Fixture replay complete');
  const runtime = {
    ...clean,
    NEXT_PUBLIC_APP_URL: "http://127.0.0.1:38521",
    NEXT_PUBLIC_SUPABASE_URL: env.API_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: env.ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: env.SERVICE_ROLE_KEY,
    RAYON_NUM_THREADS: '3',
  };
  // Compile with the local public configuration, without the sign-in password.
  execFileSync(process.execPath, ['node_modules/next/dist/bin/next', 'build'], {
    env: runtime,
    stdio: 'inherit',
    timeout: 600000,
  });
  const started = Date.now();
  const result = spawnSync('playwright', ['test', ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: {
      ...runtime,
      RESEND_BASE_URL: 'http://127.0.0.1:38524',
      RESEND_API_KEY: 're_fixture_' + randomUUID(),
      RESEND_FROM_EMAIL: 'synthetic@skillarc-fixtures.invalid',
      APPLICATION_VERIFICATION_SECRET: randomUUID() + randomUUID(),
      SKILLARC_SIMULATION_KEY: 'fixture_' + randomUUID(),
      SKILLARC_ASSISTANT_SIMULATION: '1',
      SKILLARC_KNOWLEDGE_SIMULATION: '1',
      SKILLARC_NOTIFICATION_SIMULATION: '1',
      KNOWLEDGE_SEARCH_ENABLED: 'true',
      CRON_SECRET: 'fixture_' + randomUUID(),
      WEB_TEST_PASSWORD: password,
      WEB_FACULTY: ids.faculty,
      WEB_UNASSIGNED: ids.unassigned,
      WEB_COORDINATOR: ids.coordinator,
      WEB_DESIGNER: ids.designer,
      WEB_PAIR: ids.pair,
      WEB_JUNIOR: ids.junior,
      WEB_SENIOR: ids.senior,
      WEB_GUARDIAN: ids.guardian,
      WEB_UNLINKED: ids.unlinked,
      WEB_NEIGHBOR: ids.neighbor,
      WEB_AU: ids["student-au"],
      WEB_STUDENT: ids.student,
    },
  });
  process.exitCode = result.status ?? 1;
  if (
    existsSync('test-results/results.json') &&
    statSync('test-results/results.json').mtimeMs >= started
  ) {
    execFileSync(process.execPath, ['e2e/report.mjs', '--results'], { stdio: 'inherit' });
  }
} finally {
  cli('stop', '--no-backup');
  rmSync(dir, { recursive: true, force: true });
  console.log('Removed disposable project', project);
}
