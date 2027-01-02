import { createClient } from '@supabase/supabase-js';
import assert from 'node:assert/strict';
import { accounts } from './accounts.mjs';

// Fixtures and independent persistence checks only. Browser actions use the
// signed-in user, never the seed client. No hosted URL or fallback key.
function localClient(key) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  assert.equal(url, 'http://127.0.0.1:58521');
  assert.ok(process.env.WEB_TEST_PASSWORD && key);
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}
export function fixtures() {
  return localClient(process.env.SUPABASE_SERVICE_ROLE_KEY);
}
export async function asUser(name) {
  const client = localClient(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  const { email } = accounts.find((a) => a.name === name);
  const { error } = await client.auth.signInWithPassword({
    email, password: process.env.WEB_TEST_PASSWORD,
  });
  assert.equal(error, null);
  return client;
}
export async function rows(query) {
  const { data, error } = await query;
  assert.equal(error, null, error?.message);
  return data;
}
