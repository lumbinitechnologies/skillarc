import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { readConfig } from './deployment-policy.mjs';

const config = readConfig(process.cwd());
const ref = config.staging.projectRef;
const branch = {
  project_ref: ref, name: config.staging.branchName, persistent: true,
  is_default: false, parent_project_ref: config.activeParentProjectRef,
};

function runFixture(serviceKey, initialBucket, credentials = {}) {
  // Exercise the real entry point without allowing external requests or writes.
  const transport = `
    import assert from 'node:assert/strict';
    const branch = ${JSON.stringify(branch)};
    let bucket = ${JSON.stringify(initialBucket ?? null)};
    globalThis.fetch = async (target, options) => {
      const url = new URL(target);
      if (url.origin === 'https://api.supabase.com' && url.pathname.endsWith('/branches')) {
        assert.equal(options.headers.Authorization, 'Bearer synthetic-management-key');
        return Response.json([branch]);
      }
      assert.equal(url.origin, 'https://' + branch.project_ref + '.supabase.co');
      assert.equal(options.headers.apikey, 'synthetic-service-key');
      assert.equal(options.headers.Authorization, 'Bearer synthetic-service-key');
      if (url.pathname === '/storage/v1/bucket') {
        if (options.method === 'GET') return Response.json(bucket ? [bucket] : []);
        assert.equal(options.method, 'POST');
        assert.equal(bucket, null);
        bucket = JSON.parse(options.body);
        assert.deepEqual(bucket, { id: 'student-documents', name: 'student-documents', public: false, file_size_limit: 20 * 1024 * 1024 });
        console.log('Created private bucket');
        return Response.json({ name: bucket.name });
      }
      assert.equal(url.pathname, '/auth/v1/admin/users');
      assert.equal(options.method, 'GET');
      assert.equal(bucket.public, false);
      return Response.json({}, { status: 403 });
    };
  `;
  return spawnSync(process.execPath, [
    '--import', 'data:text/javascript,' + encodeURIComponent(transport), 'scripts/ci/fixtures.mjs', 'staging',
  ], {
    encoding: 'utf8',
    env: {
      ...process.env,
      SUPABASE_PROJECT_ID: ref,
      SUPABASE_ACCESS_TOKEN: 'synthetic-management-key',
      SUPABASE_SERVICE_ROLE_KEY: serviceKey,
      SUPABASE_PUBLISHABLE_KEY: 'synthetic-publishable-key',
      FIXTURE_PASSWORD: 'synthetic-test-password',
      ANDROID_SMOKE_FIXTURE_PASSWORD: '',
      ANDROID_SYDNEY_FIXTURE_PASSWORD: '',
      ...credentials,
    },
  });
}

test('staging uses environment Auth keys only against the verified child, without requesting a key inventory', () => {
  const result = runFixture('synthetic-service-key');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Created private bucket/);
  assert.match(result.stderr, /Fixture Auth account inventory failed \(HTTP 403\)/);
  assert.doesNotMatch(result.stderr, /synthetic-service-key|synthetic-management-key/);
});

test('staging reuses a private document bucket and rejects a public one', () => {
  const privateBucket = runFixture('synthetic-service-key', { id: 'student-documents', public: false, file_size_limit: 20 * 1024 * 1024 });
  assert.match(privateBucket.stderr, /Fixture Auth account inventory failed \(HTTP 403\)/);
  assert.doesNotMatch(privateBucket.stdout, /Created private bucket/);
  const publicBucket = runFixture('synthetic-service-key', { id: 'student-documents', public: true });
  assert.equal(publicBucket.status, 1);
  assert.match(publicBucket.stderr, /The student documents Storage bucket must be private/);
  assert.doesNotMatch(publicBucket.stdout, /Created private bucket/);
  const mismatchedCap = runFixture('synthetic-service-key', { id: 'student-documents', public: false, file_size_limit: null });
  assert.equal(mismatchedCap.status, 1);
  assert.match(mismatchedCap.stderr, /The student documents Storage bucket needs the reviewed 20 MiB limit/);
  assert.doesNotMatch(mismatchedCap.stdout, /Created private bucket/);
});

test('staging with a missing Auth key stops without using another credential', () => {
  const result = runFixture('');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Branch-scoped Auth administration\/public keys unavailable/);
});

test('staging rejects shared, short and duplicate Android credentials before provisioning', () => {
  for (const password of ['short', 'synthetic-test-password', 'private-android-test-password']) {
    const result = runFixture('synthetic-service-key', undefined, {
      ANDROID_SMOKE_FIXTURE_PASSWORD: 'private-android-test-password',
      ANDROID_SYDNEY_FIXTURE_PASSWORD: password,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /distinct private credentials of at least 20 characters/);
    assert.equal(result.stdout, '');
    assert.ok(!result.stderr.includes(`'${password}'`));
  }
});

test('optional staging Android credentials create and verify only their dedicated fixtures', () => {
  const transport = `
    import assert from 'node:assert/strict';
    import { accountDefinitions, androidSmokeAccount, androidSydneyAccount, fixtureVersion } from ${JSON.stringify(new URL('../fixtures/academic.mjs', import.meta.url).href)};
    const branch = ${JSON.stringify(branch)};
    const accountId = i => '92000000-0000-4000-8000-' + String(i + 1).padStart(12, '0');
    const existing = accountDefinitions.map((account, index) => ({
      email: account.email, id: accountId(index), app_metadata: { fixture_version: fixtureVersion },
    }));
    const passwordByEmail = {
      [androidSmokeAccount.email]: process.env.ANDROID_SMOKE_FIXTURE_PASSWORD,
      [androidSydneyAccount.email]: process.env.ANDROID_SYDNEY_FIXTURE_PASSWORD,
    };
    const optionalAccounts = [androidSmokeAccount, androidSydneyAccount].filter(a => passwordByEmail[a.email]);
    const optionalUsers = optionalAccounts.map((a, index) => ({
      id: accountId(accountDefinitions.length + index), email: a.email, app_metadata: { fixture_version: fixtureVersion },
    }));
    if (process.env.REPLAY_FIXTURE === 'true') existing.push(...optionalUsers);
    const accounts = [...accountDefinitions, ...optionalAccounts];
    const verified = new Set();
    globalThis.fetch = async (target, options) => {
      const url = new URL(target);
      if (url.pathname.endsWith('/branches')) return Response.json([branch]);
      if (url.pathname === '/storage/v1/bucket') return Response.json([{id: 'student-documents', public: false, file_size_limit: 20 * 1024 * 1024}]);
      if (url.pathname.endsWith('/database/query')) {
        const {query} = JSON.parse(options.body);
        for (const user of optionalUsers) {
          assert.ok(query.includes(user.id));
          assert.ok(query.includes(user.email));
        }
        for (const a of [androidSmokeAccount, androidSydneyAccount]) {
          assert.equal(query.includes(a.email), Boolean(passwordByEmail[a.email]));
        }
        return Response.json([]);
      }
      if (url.pathname === '/auth/v1/admin/users' && options.method === 'GET') {
        return Response.json({users: existing});
      }
      if (url.pathname === '/auth/v1/admin/users' && options.method === 'POST') {
        assert.notEqual(process.env.REPLAY_FIXTURE, 'true');
        const body = JSON.parse(options.body);
        const user = optionalUsers.find(candidate => candidate.email === body.email);
        assert.ok(user);
        assert.equal(body.password, passwordByEmail[user.email]);
        assert.equal(body.email_confirm, true);
        assert.deepEqual(body.app_metadata, user.app_metadata);
        return Response.json(user);
      }
      if (url.pathname === '/auth/v1/token') {
        const { email, password } = JSON.parse(options.body);
        const index = accounts.findIndex(account => account.email === email);
        assert.notEqual(index, -1);
        const id = accountId(index);
        assert.equal(password, passwordByEmail[email] || 'synthetic-test-password');
        verified.add(email);
        return Response.json({user: {id}, access_token: 'session-' + index});
      }
      if (url.pathname === '/rest/v1/users') {
        const index = Number(options.headers.Authorization.replace('Bearer session-', ''));
        assert.equal(url.searchParams.get('id'), 'eq.' + accountId(index));
        return Response.json([{id: accountId(index), role: accounts[index].role}]);
      }
      assert.equal(url.pathname, '/auth/v1/logout');
      return new Response(null, {status: 204});
    };
    process.on('exit', code => {
      if (code === 0) assert.equal(verified.size, accounts.length);
    });
  `;

  for (const [smokePassword, sydneyPassword, replay] of [
    ['private-android-test-password', '', 'false'],
    ['', 'private-sydney-test-password', 'false'],
    ['private-android-test-password', 'private-sydney-test-password', 'false'],
    ['private-android-test-password', 'private-sydney-test-password', 'true'],
  ]) {
    const result = spawnSync(process.execPath, [
      '--import', 'data:text/javascript,' + encodeURIComponent(transport), 'scripts/ci/fixtures.mjs', 'staging',
    ], {
      encoding: 'utf8',
      env: {
        ...process.env,
        SUPABASE_PROJECT_ID: ref,
        SUPABASE_ACCESS_TOKEN: 'synthetic-management-key',
        SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-key',
        SUPABASE_PUBLISHABLE_KEY: 'synthetic-publishable-key',
        FIXTURE_PASSWORD: 'synthetic-test-password',
        ANDROID_SMOKE_FIXTURE_PASSWORD: smokePassword,
        ANDROID_SYDNEY_FIXTURE_PASSWORD: sydneyPassword,
        REPLAY_FIXTURE: replay,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /linked accounts and password login verified/);
    assert.doesNotMatch(result.stdout + result.stderr, /private-(?:android|sydney)-test-password/);
  }
});
