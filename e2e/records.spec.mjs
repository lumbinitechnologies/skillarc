import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { fixtureId } from '../scripts/fixtures/academic.mjs';
import { accounts } from './accounts.mjs';

async function asStudent(name) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  expect(url).toBe('http://127.0.0.1:58521');
  const client = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await client.auth.signInWithPassword({
    email: accounts.find((account) => account.name === name).email,
    password: process.env.WEB_TEST_PASSWORD,
  });
  expect(error).toBeNull();
  return client;
}

for (const [id, table, key, field, saved, changed] of [
  ['RLS-01', 'grade_entries', 154, 'score', 85, 99],
  ['RLS-02', 'attendance_records', 151, 'status', 'PRESENT', 'ABSENT'],
]) {
  test(id + ' student read and protected ' + table, async () => {
    const owner = await asStudent('student');
    const other = await asStudent('student-au');
    try {
      const record = fixtureId(key);
      const read = async (client) => {
        const { data, error } = await client.from(table).select(field).eq('id', record);
        expect(error).toBeNull();
        return data;
      };
      expect(await read(owner)).toEqual([{ [field]: saved }]);
      expect(await read(other)).toEqual([]);
      const result = await owner
        .from(table)
        .update({ [field]: changed })
        .eq('id', record)
        .select(field);
      if (result.error) expect(result.error.code).toBe('42501');
      else expect(result.data).toEqual([]);
      expect(await read(owner)).toEqual([{ [field]: saved }]);
    } finally {
      await Promise.all([owner, other].map((client) => client.auth.signOut({ scope: 'local' })));
    }
  });
}
