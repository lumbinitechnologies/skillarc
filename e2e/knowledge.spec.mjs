import { randomUUID } from 'node:crypto'
import { fixtureId } from '../scripts/fixtures/academic.mjs'
import { test, expect, signIn } from './roles.mjs'
import { fixtures, rows } from './local.mjs'

test('shared-knowledge-documents real upload and worker recover after a failed source', async ({ page, login, request, browser }) => {
  const db = fixtures()
  const bucket = await db.storage.createBucket('knowledge-documents', { public: false })
  expect(bucket.error?.message ?? null).toBe(null)
  await login('faculty')
  const originals = Buffer.from('Synthetic knowledge recovery and retrieval.');
  const upload = await page.request.post('/api/knowledge/documents', { multipart: {
    file: { name: 'synthetic-recovery.txt', mimeType: 'text/plain', buffer: originals },
    visibility: 'private',
  } })
  expect(upload.status()).toBe(202)
  const { documentId, jobId } = await upload.json()
  const [document] = await rows(db.from('knowledge_documents').select('*').eq('id', documentId));
  const overwritten = await db.storage.from('knowledge-documents').update(document.storage_path,
    Buffer.from('Synthetic damaged source'), { contentType: 'text/plain' });
  expect(overwritten.error).toBeNull();
  const expedite = async id => {
    expect((await db.from('knowledge_ingestion_jobs').update({
      available_at: new Date(0).toISOString(),
    }).eq('id', id)).error).toBeNull();
  };
  await expedite(jobId);
  const status = async () => (await (await page.request.get(`/api/knowledge/documents/${documentId}/status`)).json())
  expect((await status()).job.status).toBe('queued')
  const workerPath = '/api/internal/knowledge/worker';
  const cron = { authorization: 'Bearer ' + process.env.CRON_SECRET };
  expect((await request.get(workerPath, { maxRedirects: 0 })).status()).toBe(401);
  expect((await request.get(workerPath, { headers: { authorization: 'Bearer invalid-fixture' }, maxRedirects: 0 })).status()).toBe(401);
  expect((await page.request.head(workerPath, { headers: cron, maxRedirects: 0 })).status()).toBe(405);
  expect((await status()).job).toMatchObject({ status: 'queued', attempts: 0 });
  const worker = () => request.get(workerPath, { headers: cron, maxRedirects: 0 });
  const first = await worker()
  expect(first.status()).toBe(200)
  expect((await first.json()).failed).toBeGreaterThanOrEqual(1)
  const failed = await status()
  expect(failed.document.status).toBe('pending')
  expect(failed.job).toMatchObject({ status: 'queued', attempts: 1 })
  expect(failed.document.failure_reason).toMatch(/no longer matches the uploaded document/i)
  expect(await rows(db.from('knowledge_chunks').select('id').eq('document_id', documentId))).toHaveLength(0)
  // Advance only this disposable job's retry schedule. Its altered source
  // fails integrity verification before embedding.
  await expedite(jobId)
  const retry = await worker()
  expect((await retry.json()).failed).toBeGreaterThanOrEqual(1)
  expect((await status()).job).toMatchObject({ status: 'queued', attempts: 2 })

  // Repair the disposable storage object, then exercise the actual worker and
  // database matching with an inert 384-dimensional test vector.
  const repaired = await db.storage.from('knowledge-documents').update(document.storage_path,
    originals, { contentType: 'text/plain' })
  expect(repaired.error).toBeNull()
  await expedite(jobId)
  const success = await worker()
  expect((await success.json()).completed).toBeGreaterThanOrEqual(1)
  const ready = await status()
  expect(ready.document.status).toBe('ready')
  expect(ready.job).toMatchObject({ status: 'completed', attempts: 3 })
  const chunks = await rows(db.from('knowledge_chunks').select('content,document_version').eq('document_id', documentId))
  expect(chunks).toEqual([{ content: 'Synthetic knowledge recovery and retrieval.', document_version: 1 }])
  const [owner] = await rows(db.from('users').select('id,organization_id,institution_id,department_id,role').eq('id', document.owner_id))
  const match = async (overrides = {}) => {
    const { data, error } = await db.rpc('match_knowledge_chunks', {
      query_embedding: [1, ...Array(383).fill(0)], match_threshold: 0.9, match_count: 10,
      p_user_id: owner.id, p_organization_id: owner.organization_id, p_institution_id: owner.institution_id,
      p_department_id: owner.department_id, p_role: owner.role, p_subject_ids: [], p_section_ids: [],
      p_embedding_profile: 'huggingface-local:Xenova/all-MiniLM-L6-v2:751bff3:384:v2', ...overrides,
    })
    expect(error).toBeNull()
    return data
  }
  expect((await match()).map(row => row.document_id)).toContain(documentId)
  expect((await match({ p_user_id: process.env.WEB_NEIGHBOR, p_role: 'STUDENT' })).map(row => row.document_id)).not.toContain(documentId)
  expect((await match({ p_embedding_profile: 'synthetic-wrong-profile' })).map(row => row.document_id)).not.toContain(documentId)

  const scopedText = 'Synthetic course recovery SI-725 keeps applied projects scoped.';
  const courseFile = { name: 'scope-syllabus.txt', mimeType: 'text/plain', buffer: Buffer.from(scopedText) };
  const makeUpload = (target, subject, section) => target.request.post('/api/knowledge/documents', {
    multipart: { file: courseFile, visibility: 'institution', subject_id: subject, section_id: section },
  });
  expect((await makeUpload(page, fixtureId(104), fixtureId(711))).status()).toBe(403);
  expect((await makeUpload(page, fixtureId(104), '')).status()).toBe(403);
  expect((await makeUpload(page, '', fixtureId(103))).status()).toBe(403);
  const published = await makeUpload(page, fixtureId(104), fixtureId(103));
  expect(published.status()).toBe(202);
  const course = await published.json();
  await expedite(course.jobId);
  expect((await worker()).status()).toBe(200);
  expect(await rows(db.from('knowledge_chunks').select('content').eq('document_id', course.documentId)))
    .toEqual([{ content: scopedText }]);
  const question = 'SKILLARC_SYNTHETIC_KNOWLEDGE_QUERY';
  for (const [role, allowed] of [['student', true], ['family', true], ['neighbor', false]]) {
    const actor = await browser.newPage();
    try {
      await signIn(actor, role);
      const response = await actor.request.post('/api/assistant/chat', { data: {
        clientTurnId: randomUUID(), messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text: question }] }],
      } });
      expect(response.status()).toBe(200);
      const stream = await response.text();
      expect(stream).toContain('SIMULATED_ASSISTANT_RESPONSE');
      expect(stream).toContain('search_permitted_documents');
      if (allowed) expect(stream).toContain(scopedText);
      else expect(stream).not.toContain(scopedText);
      expect((await actor.request.get('/api/knowledge/documents/' + documentId + '/status')).status()).toBe(404);
    } finally { await actor.close(); }
  }

})
