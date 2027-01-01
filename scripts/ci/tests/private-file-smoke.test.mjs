import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { fixtureId, fixtureVersion } from '../../fixtures/academic.mjs';
import { verifyPrivateFileSmoke } from '../private-file-smoke.mjs';

const origin = 'https://staging.theskillarc.com';
const authOrigin = 'https://kzbplqwcammuytqjwdge.supabase.co';
const studentId = fixtureId(1);
const adminId = fixtureId(2);
const foreignId = fixtureId(3);
const documentId = fixtureId(4);
const documentsPath = '/api/students/' + studentId + '/documents';
const itemPath = documentsPath + '/' + documentId;
const signedPath = '/storage/v1/object/sign/student-documents/' + fixtureId(100) + '/' + studentId + '/file.png';
const ids = new Map([
  ['student@skillarc-fixtures.invalid', studentId],
  ['admin@skillarc-fixtures.invalid', adminId],
  ['admin-au@skillarc-fixtures.invalid', foreignId],
]);
const tokenFor = (id) => 'synthetic-session-' + id;

test('private-file smoke uploads once and reuses the redacted document list', async (t) => {
  let bytes;
  let document;
  let downloads = 0;
  let denials = 0;
  const revoked = [];
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    const url = new URL(target);
    const headers = new Headers(options.headers);
    assert.equal(options.redirect, 'error');
    if (url.origin === authOrigin && url.pathname === '/auth/v1/token') {
      assert.equal(options.method, 'POST');
      assert.equal(url.searchParams.get('grant_type'), 'password');
      const { email, password } = JSON.parse(options.body);
      assert.equal(password, 'synthetic-test-password');
      const id = ids.get(email);
      assert.ok(id);
      return Response.json({
        access_token: tokenFor(id), refresh_token: 'synthetic-refresh-' + id, expires_in: 3600,
        user: { id, email, app_metadata: { fixture_version: fixtureVersion } },
      });
    }
    if (url.origin === authOrigin && url.pathname === '/auth/v1/logout') {
      assert.equal(url.searchParams.get('scope'), 'local');
      revoked.push(headers.get('authorization'));
      return new Response(null, { status: 204 });
    }
    if (url.origin === authOrigin && url.pathname === signedPath) {
      assert.equal(url.searchParams.get('token'), 'synthetic-download');
      downloads++;
      return new Response(bytes);
    }
    assert.equal(url.origin, origin);
    const cookie = headers.get('cookie')?.split('; ')[0].split('=')[1];
    assert.ok(cookie?.startsWith('base64-'));
    const { access_token: session } = JSON.parse(Buffer.from(cookie.slice('base64-'.length), 'base64url'));
    if (url.pathname === documentsPath) {
      assert.equal(session, tokenFor(adminId));
      if (options.method !== 'POST') return Response.json({ documents: document ? [document] : [] });
      assert.equal(document, undefined, 'repeat smoke should reuse the retained document');
      const body = options.body;
      const file = body.get('file');
      assert.equal(file.type, 'image/png');
      bytes = await file.arrayBuffer();
      document = {
        id: documentId, student_id: studentId, institution_id: fixtureId(100), uploaded_by: adminId,
        checksum_sha256: createHash('sha256').update(Buffer.from(bytes)).digest('hex'),
        title: body.get('title'), category: body.get('category'),
      };
      return Response.json({ document }, { status: 201 });
    }
    assert.equal(url.pathname, itemPath);
    if (session === tokenFor(foreignId)) {
      denials++;
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }
    assert.equal(session, tokenFor(studentId));
    return Response.json({ url: authOrigin + signedPath + '?token=synthetic-download' });
  });

  const settings = { origin, authOrigin, publicKey: 'synthetic-public-key', password: 'synthetic-test-password' };
  await verifyPrivateFileSmoke(settings);
  await verifyPrivateFileSmoke(settings);
  assert.equal(downloads, 2);
  assert.equal(denials, 2);
  const expectedRevocations = [adminId, foreignId, studentId].map((id) => 'Bearer ' + tokenFor(id));
  assert.deepEqual(revoked, [...expectedRevocations, ...expectedRevocations]);
});
