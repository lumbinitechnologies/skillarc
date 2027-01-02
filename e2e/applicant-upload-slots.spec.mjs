import { createClient } from '@supabase/supabase-js';
import { test, expect } from './roles.mjs';
import { fixtures, rows } from './local.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

const campus = fixtureId(200);
const endpoint = '/api/admissions/public-apply/uploads';
const type = 'application/pdf';

function anonymousStorage() {
  expect(process.env.NEXT_PUBLIC_SUPABASE_URL).toBe('http://127.0.0.1:58521');
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } }).storage.from('student-documents');
}

test('applicant-upload-maximum four maximum-size private files submit once and retry returns the same application', async ({ request }) => {
  test.setTimeout(180000);
  const db = fixtures();
  const intake = fixtureId(1715);
  const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  await rows(db.from('intakes').insert({
    id: intake, institution_id: campus, name: 'Upload boundary intake',
    start_date: day(-2), end_date: day(30), capacity: 4, admissions_open: true,
  }));
  let slot;
  try {
    const meta = await (await request.get('/api/admissions/public-apply?institution_id=' + campus)).json();
    expect(meta.intakes.map(row => row.id)).toContain(intake);
    const files = Array.from({ length: 4 }, (_, i) => ({ name: `fixture-${i}.pdf`, label: 'Synthetic', type, size: 15 * 1024 * 1024 }));
    const prepared = await request.post(endpoint, { data: { institution_id: campus, files } });
    expect(prepared.status()).toBe(201);
    slot = await prepared.json();
    const storage = anonymousStorage();
    const bytes = Buffer.alloc(files[0].size, 32);
    bytes.write('%PDF-', 0);
    bytes.write('%%EOF', bytes.length - 5);
    for (const grant of slot.grants) {
      expect((await storage.uploadToSignedUrl(grant.path, grant.token, bytes, { contentType: type })).error).toBeNull();
      expect((await storage.download(grant.path)).error).not.toBeNull();
    }
    const body = { institution_id: campus, program_id: meta.programs[0].id,
      intake_id: intake, first_name: 'Boundary', last_name: 'Applicant',
      email: 'boundary-upload@example.invalid', documents: [], upload_slot: { id: slot.id, secret: slot.secret } };
    const first = await request.post('/api/admissions/public-apply', { data: body });
    expect(first.status()).toBe(201);
    expect((await first.json()).applicationId).toBe(slot.id);
    expect((await db.from('intakes').update({ admissions_open: false }).eq('id', intake)).error).toBeNull();
    const second = await request.post('/api/admissions/public-apply', { data: body });
    expect(second.status()).toBe(201);
    expect((await second.json()).applicationId).toBe(slot.id);
    expect(await rows(db.from('admission_documents').select('id').eq('application_id', slot.id))).toHaveLength(4);
  } finally {
    if (slot) {
      const removed = await db.storage.from('student-documents').remove(slot.grants.map(grant => grant.path));
      expect(removed.error).toBeNull();
      await rows(db.from('admission_documents').delete().eq('application_id', slot.id));
      await rows(db.from('admissions_applications').delete().eq('id', slot.id));
      await rows(db.from('applicant_upload_slots').delete().eq('id', slot.id));
    }
    await rows(db.from('intakes').delete().eq('id', intake));
  }
});

test('applicant-upload-slot-cancel slots reject over-limit declarations and cancellation prevents finalization', async ({ request }) => {
  const invalid = await request.post(endpoint, { data: { institution_id: campus,
    files: [{ name: 'large.pdf', label: 'Synthetic', type, size: 15 * 1024 * 1024 + 1 }] } });
  expect(invalid.status()).toBe(400);
  const prepared = await request.post(endpoint, { data: { institution_id: campus,
    files: [{ name: 'bad.pdf', label: 'Synthetic', type, size: 7 }] } });
  expect(prepared.status()).toBe(201);
  const slot = await prepared.json();
  expect((await anonymousStorage().uploadToSignedUrl(slot.grants[0].path, slot.grants[0].token, Buffer.from('invalid'), { contentType: type })).error).toBeNull();
  const meta = await (await request.get('/api/admissions/public-apply?institution_id=' + campus)).json();
  const body = { institution_id: campus, program_id: meta.programs[0].id, intake_id: meta.intakes[0]?.id,
    first_name: 'Invalid', last_name: 'Upload', email: 'invalid-upload@example.invalid',
    upload_slot: { id: slot.id, secret: slot.secret } };
  const rejected = await request.post('/api/admissions/public-apply', { data: body });
  expect(rejected.status()).toBe(422);
  expect((await rejected.json()).error).toMatch(/selected file type/);
  expect((await request.delete(endpoint, { data: body.upload_slot })).status()).toBe(200);
  expect((await request.post('/api/admissions/public-apply', { data: body })).status()).toBe(409);
  expect(await rows(fixtures().from('admissions_applications').select('id').eq('id', slot.id))).toHaveLength(0);
});
