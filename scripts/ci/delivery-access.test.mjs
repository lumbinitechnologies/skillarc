import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { probe, inspect, report, expiry } from './delivery-access.mjs';
import { readConfig } from './deployment-policy.mjs';
const config = readConfig(process.cwd());
const wait = async () => {};
const ok = () => true;
const sample = { apikey: 'synthetic-only' };
const check = (request, predicate = ok) =>
  probe('https://example.invalid', sample, predicate, { request, wait });
const reply = (status, headers = {}, value = {}) => new Response(JSON.stringify(value), { status, headers });
test('missing, rejected, permissions, rate, ambiguous target and invalid binding are distinct', async () => {
  assert.equal(await probe('https://example.invalid', { apikey: '' }, ok), 'missing');
  for (const [status, wanted] of [
    [401, 'rejected'],
    [403, 'denied'],
    [404, 'unknown'],
    [429, 'limited'],
    [500, 'unknown'],
  ]) {
    assert.equal(await check(() => reply(status)), wanted);
  }
  assert.equal(await check(() => reply(403, { 'x-ratelimit-remaining': '0' })), 'limited');
  assert.equal(
    await check(
      () => reply(200),
      () => false,
    ),
    'config',
  );
  assert.equal(await check(() => reply(200, {}, { secret: 'synthetic-only' })), 'ok');
});
test('bounded retries, redirects refused and no error disclosure', async () => {
  let calls = 0;
  assert.equal(
    await check((_, o) => {
      assert.equal(o.redirect, 'error');
      calls++;
      throw Error('synthetic-only');
    }),
    'unknown',
  );
  assert.equal(calls, 3);
  calls = 0;
  assert.equal(
    await check(() =>
      ++calls === 1 ? reply(429, { 'retry-after': '1' }) : calls === 2 ? reply(503) : reply(200),
    ),
    'ok',
  );
  assert.equal(calls, 3);
  assert.throws(() => report({ policy: 'synthetic-only' }, true), /Invalid probe outcome/);
});
test('expiry aware without assuming that no header implies no expiry', () => {
  const now = Date.parse('2027-01-01T00:00:00Z');
  for (const days of [1, 3, 7, 14, 30])
    assert.equal(expiry(new Date(now + days * 86400000).toUTCString(), now), 'due' + days);
  assert.equal(expiry('2026-12-31T19:00:00-05:00', now), 'expired');
  assert.equal(expiry('invalid', now), 'unknown');
  assert.equal(expiry(null, now), 'ok');
  assert.equal(report({ policy: 'due7' }, true).failed, false);
  assert.equal(report({ android: 'missing' }, false).failed, false);
  assert.equal(report({ android: 'missing' }, true).failed, true);
});
test('staging checks use fixed target and never write or submit fixture passwords', async () => {
  const env = {
    SUPABASE_PROJECT_ID: 'other',
    SUPABASE_SERVICE_ROLE_KEY: 'test-key',
    SUPABASE_PUBLISHABLE_KEY: 'test-public',
    SUPABASE_ACCESS_TOKEN: 'test-pat',
    FIXTURE_PASSWORD: 'not-a-real-credential-value',
  };
  let urls = [];
  const request = (url, options) => {
    assert.equal(options.method, undefined);
    assert.ok(!JSON.stringify(options).includes(env.FIXTURE_PASSWORD));
    urls.push(url);
    if (url.endsWith('/settings')) return reply(200, {}, { external: { email: true } });
    if (url.endsWith('/branches'))
      return reply(200, {}, [
        {
          name: 'staging',
          project_ref: config.staging.projectRef,
          parent_project_ref: config.activeParentProjectRef,
          persistent: true,
        },
      ]);
    if (url.endsWith('/migrations')) return reply(200, {}, [{ version: '20261010094633' }]);
    return reply(200, {}, [{ id: 'student-documents', public: false, file_size_limit: 20971520 }]);
  };
  assert.equal((await inspect('staging', env, config, { request, wait })).management, 'config');
  assert.equal(urls.length, 0);
  env.SUPABASE_PROJECT_ID = config.staging.projectRef;
  const result = await inspect('staging', env, config, { request, wait });
  assert.equal(result.storage, 'ok');
  assert.equal(result.management, 'ok');
  assert.equal(result.publishable, 'ok');
  assert.equal(urls.length, 4);
  assert.ok(!report(result, true).summary.includes('test-key'));
});
test('monitor and dispatch exclude PR triggers and the production environment', () => {
  const y = readFileSync('.github/workflows/delivery-access.yml', 'utf8');
  assert.doesNotMatch(y, /pull_request|skillarc-production|id-token:|issues:|secrets: inherit/);
  assert.equal(y.match(/deployment: false/g).length, 3);
  assert.equal(y.match(/actions: write/g).length, 1);
  assert.ok(y.includes('--ref staging') && y.includes('refs/heads/main'));
  const release = readFileSync('.github/workflows/netlify-prelaunch.yml', 'utf8');
  assert.ok(release.includes('environment: skillarc-production') && release.includes('--before-migrations'));
  assert.ok(release.indexOf('delivery-access.mjs candidate') < release.indexOf('npm ci'));
  assert.ok(release.indexOf('delivery-access.mjs production') < release.indexOf('migrate.mjs'));
});

import { checkIdentity } from './vercel-identity.mjs';
test('isolated OIDC issuance, independent reissue, failed exchange and untrusted ref', async () => {
  const env = {
    GITHUB_REPOSITORY: 'lumbinitechnologies/skillarc',
    GITHUB_REF: 'refs/heads/staging',
    GITHUB_WORKFLOW_REF:
      'lumbinitechnologies/skillarc/.github/workflows/vercel-identity.yml@refs/heads/staging',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://example.actions.githubusercontent.com/test',
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'synthetic',
  };
  let calls = 0;
  const request = async (url, opts) => {
    assert.equal(opts.redirect, 'error');
    calls++;
    if (String(url).includes('actions.githubusercontent.com'))
      return reply(200, {}, { value: 'test-subject' });
    if (String(url).endsWith('/token'))
      return reply(200, {}, { access_token: 'test-short', expires_in: 600 });
    return reply(200, {}, { gitBranch: 'staging', name: config.staging.hostname });
  };
  assert.deepEqual(
    await Promise.all([checkIdentity(env, config, request), checkIdentity(env, config, request)]),
    ['ok', 'ok'],
  );
  assert.equal(calls, 6);
  assert.equal(
    await checkIdentity({ ...env, GITHUB_EVENT_NAME: 'pull_request' }, config, request),
    'context',
  );
  assert.equal(calls, 6);
  assert.equal(
    await checkIdentity(env, config, async (u) =>
      String(u).endsWith('/token') ? reply(401) : reply(200, {}, { value: 'fake' }),
    ),
    'exchange',
  );
  assert.equal(
    await checkIdentity(env, config, async () => {
      throw Error('canary');
    }),
    'issuer',
  );
});
