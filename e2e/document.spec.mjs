import { test, expect, signIn } from './roles.mjs';
import { createHash } from 'node:crypto';
import { fixtureId } from '../scripts/fixtures/academic.mjs';
import { fixtures, rows } from "./local.mjs";

test('DOC-01 private upload, denial, unchanged list and owner download', async ({ browser }) => {
  const sample = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQD1oKAAGSAQ8ddi+MAAAAAElFTkSuQmCC',
    'base64',
  );
  const path = '/api/students/' + process.env.WEB_STUDENT + '/documents';
  const body = {
    title: 'Synthetic evidence',
    category: 'ACADEMIC_DOCUMENT',
    file: { name: 'pixel.png', mimeType: 'image/png', buffer: sample },
  };
  const contexts = [];
  async function session(name, destination) {
    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage();
    await signIn(page, name, destination);
    return page;
  }
  try {
    const adminPage = await session('admin', '/dashboard/institution-admin/students');
    const admin = adminPage.request;
    const rejected = await admin.post(path, {
      multipart: { ...body, file: { ...body.file, mimeType: 'text/plain' } },
    });
    expect(rejected.status()).toBe(415);
    const before = (await (await admin.get(path)).json()).documents;
    expect(before).toHaveLength(0);
    const email = 'student@skillarc-fixtures.invalid';
    await adminPage.getByPlaceholder('Search by name, email or registration number...').fill(email);
    await adminPage.getByRole('row').filter({ hasText: email }).click();
    await adminPage.getByRole('tab', { name: 'Documents', exact: true }).click();
    const panel = adminPage.getByRole('tabpanel', { name: 'Documents' });
    const form = panel.locator('form');
    const titleInput = form.getByPlaceholder('Document title');
    const fileInput = form.locator('input[type="file"]');
    const categoryInput = form.locator('select');
    await titleInput.fill(body.title);
    await categoryInput.selectOption(body.category);
    await fileInput.setInputFiles(body.file);
    const [upload] = await Promise.all([
      adminPage.waitForResponse((response) => new URL(response.url()).pathname === path && response.request().method() === 'POST'),
      form.getByRole('button', { name: 'Upload document' }).click(),
    ]);
    expect(upload.status()).toBe(201);
    await expect(panel.getByText(body.title, { exact: true })).toBeVisible();
    await expect(titleInput).toHaveValue('');
    await expect(fileInput).toHaveValue('');
    await expect(categoryInput).toHaveValue('OTHER_SUPPORTING_EVIDENCE');
    await expect(panel.getByRole('alert')).toHaveCount(0);
    const { document } = await upload.json();
    expect(document.institution_id).toBe(fixtureId(100));
    expect(document.student_id).toBe(process.env.WEB_STUDENT);
    expect(document.category).toBe(body.category);
    expect(document.checksum_sha256).toBe(createHash('sha256').update(sample).digest('hex'));
    const item = path + '/' + document.id;
    const foreign = (await session('admin-au')).request;
    const denied = await foreign.get(item);
    expect(denied.status()).toBe(403);
    expect((await denied.json()).url).toBeUndefined();
    expect((await foreign.post(path, { multipart: body })).status()).toBe(403);
    const owner = (await session('student')).request;
    const after = (await (await owner.get(path)).json()).documents;
    expect(after.map((d) => d.id)).toEqual([document.id]);
    const response = await owner.get(item);
    expect(response.status()).toBe(200);
    const { url } = await response.json();
    expect(new URL(url).origin).toBe('http://127.0.0.1:58521');
    const file = await fetch(url, { redirect: 'error' });
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer()).equals(sample)).toBe(true);
  } finally {
    await Promise.all(contexts.map((c) => c.close()));
  }
});

test('organization-student-document-scope organization document scope and retained replacement versions', async ({ browser }) => {
  const db = fixtures();
  const storage = db.storage.from('student-documents');
  const title = 'Synthetic organization scope evidence';
  const category = 'OTHER_SUPPORTING_EVIDENCE';
  const ownBytes = Buffer.from('%PDF-1.4\n% own original synthetic evidence\n%%EOF\n');
  const newBytes = Buffer.from('%PDF-1.4\n% own replacement synthetic evidence\n%%EOF\n');
  const foreignBytes = Buffer.from('%PDF-1.4\n% foreign synthetic evidence\n%%EOF\n');
  const multipart = (buffer, evidenceTitle = title) => ({
    title: evidenceTitle, category, file: { name: 'evidence.pdf', mimeType: 'application/pdf', buffer },
  });
  const person = async (name) => (await rows(db.from('users').select('id')
    .eq('email', name + '@skillarc-fixtures.invalid').single())).id;
  const [ownStudent, foreignStudent, orgActor] = await Promise.all(
    ['designer', 'student-au', 'org-admin'].map(person),
  );
  const ownPath = '/api/students/' + ownStudent + '/documents';
  const foreignPath = '/api/students/' + foreignStudent + '/documents';
  const records = (studentId, evidenceTitle = title) => rows(db.from('student_documents').select(
    'id, institution_id, version, status, storage_path, checksum_sha256, superseded_by, superseded_at, archived_at, reviewed_by, reviewed_at, review_feedback, updated_at',
  ).eq('student_id', studentId).eq('title', evidenceTitle).order('version'));
  const objectNames = async (campus, student) =>
    (await rows(storage.list(`${campus}/${student}/${category.toLowerCase()}`))).map(({ name }) => name).sort();
  const contexts = [];
  async function session(name) {
    const context = await browser.newContext();
    contexts.push(context);
    await signIn(await context.newPage(), name);
    return context.request;
  }
  async function expectSignedBytes(request, endpoint, bytes) {
    const signed = await request.get(endpoint);
    expect(signed.status()).toBe(200);
    const { url, expires_in } = await signed.json();
    expect(expires_in).toBe(600);
    expect(new URL(url).origin).toBe('http://127.0.0.1:58521');
    const file = await fetch(url, { redirect: 'error' });
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes);
  }
  try {
    const org = await session('org-admin');
    const sydney = await session('admin-au');
    const foreignUpload = await sydney.post(foreignPath, { multipart: multipart(foreignBytes) });
    expect(foreignUpload.status()).toBe(201);
    const { document: foreign } = await foreignUpload.json();
    const foreignItem = foreignPath + '/' + foreign.id;
    const foreignBefore = await records(foreignStudent);
    expect(foreignBefore).toHaveLength(1);
    expect(foreignBefore[0]).toMatchObject({ id: foreign.id, institution_id: fixtureId(200), status: 'PENDING' });
    const foreignObjectsBefore = await objectNames(fixtureId(200), foreignStudent);
    expect(foreignObjectsBefore).toContain(foreignBefore[0].storage_path.split('/').at(-1));

    for (const denied of [
      await org.get(foreignPath),
      await org.get(foreignItem),
      await org.post(foreignPath, { multipart: multipart(newBytes) }),
      await org.patch(foreignItem, { data: { status: 'APPROVED', review_feedback: 'Unauthorized change' } }),
    ]) {
      expect(denied.status()).toBe(403);
      expect(await denied.json()).toEqual({ error: 'Forbidden' });
    }
    expect(await records(foreignStudent)).toEqual(foreignBefore);
    expect(await objectNames(fixtureId(200), foreignStudent)).toEqual(foreignObjectsBefore);
    expect(Buffer.from(await (await rows(storage.download(foreignBefore[0].storage_path))).arrayBuffer())).toEqual(foreignBytes);

    const ownUpload = await org.post(ownPath, { multipart: multipart(ownBytes) });
    expect(ownUpload.status()).toBe(201);
    const { document: own } = await ownUpload.json();
    expect(own).toMatchObject({ version: 1, status: 'PENDING', institution_id: fixtureId(100) });
    expect(own.storage_path).toBeUndefined();
    const ownItem = ownPath + '/' + own.id;
    expect((await org.get(ownPath + '/' + foreign.id)).status()).toBe(404);
    const review = await org.patch(ownItem, { data: { status: 'APPROVED', review_feedback: 'Checked synthetic original' } });
    expect(review.status()).toBe(200);
    expect((await review.json()).document).toMatchObject({ status: 'APPROVED', reviewed_by: orgActor });

    const replacement = await org.post(ownPath, { multipart: multipart(newBytes) });
    expect(replacement.status()).toBe(201);
    const { document: next } = await replacement.json();
    const list = await org.get(ownPath);
    expect(list.status()).toBe(200);
    const listed = (await list.json()).documents.filter((entry) => entry.title === title);
    expect(listed.map(({ id, version, status }) => ({ id, version, status }))).toEqual([
      { id: next.id, version: 2, status: 'PENDING' },
      { id: own.id, version: 1, status: 'ARCHIVED' },
    ]);
    expect(listed.every((entry) => !('storage_path' in entry) && !('storage_bucket' in entry))).toBe(true);

    const reviews = () => rows(db.from('audit_logs').select('id, user_id, metadata')
      .eq('entity_type', 'STUDENT').eq('entity_id', ownStudent).eq('action', 'STUDENT_DOCUMENT_REVIEWED').order('id'));
    const onlyPending = { error: 'Only pending documents can be approved or rejected. Refresh to see the current status.' };
    const beforeStale = await records(ownStudent);
    const reviewsBeforeStale = await reviews();
    expect(reviewsBeforeStale).toEqual([expect.objectContaining({
      user_id: orgActor, metadata: expect.objectContaining({ document_id: own.id, status: 'APPROVED' }),
    })]);
    const stale = await org.patch(ownItem, {
      data: { status: 'APPROVED', review_feedback: 'Stale review must never be recorded' },
    });
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toEqual({ error: 'This document has been replaced. Refresh to review the current version.' });
    expect(await reviews()).toEqual(reviewsBeforeStale);

    await expectSignedBytes(org, ownItem, ownBytes);
    await expectSignedBytes(org, ownPath + '/' + next.id, newBytes);

    const stored = await records(ownStudent);
    expect(stored).toEqual(beforeStale);
    expect(stored).toHaveLength(2);
    expect(stored[0]).toMatchObject({
      id: own.id, version: 1, status: 'ARCHIVED', superseded_by: next.id, reviewed_by: orgActor,
      review_feedback: 'Checked synthetic original', archived_at: expect.any(String),
    });
    expect(stored[1]).toMatchObject({ id: next.id, version: 2, status: 'PENDING', superseded_by: null });
    for (const [record, bytes] of [[stored[0], ownBytes], [stored[1], newBytes]]) {
      expect(record.checksum_sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
      expect(Buffer.from(await (await rows(storage.download(record.storage_path))).arrayBuffer())).toEqual(bytes);
    }

    const rejectedTitle = 'Synthetic rejected evidence replacement';
    const firstUpload = await org.post(ownPath, { multipart: multipart(ownBytes, rejectedTitle) });
    expect(firstUpload.status()).toBe(201);
    const { document: first } = await firstUpload.json();
    const firstItem = ownPath + '/' + first.id;
    const rejected = await org.patch(firstItem, { data: { status: 'REJECTED', review_feedback: 'Synthetic rejection' } });
    expect(rejected.status()).toBe(200);
    const secondUpload = await org.post(ownPath, { multipart: multipart(newBytes, rejectedTitle) });
    expect(secondUpload.status()).toBe(201);
    const { document: second } = await secondUpload.json();
    const secondItem = ownPath + '/' + second.id;
    const rejectedHistory = await records(ownStudent, rejectedTitle);
    expect(rejectedHistory).toEqual([
      expect.objectContaining({
        id: first.id, version: 1, status: 'REJECTED', superseded_by: null, superseded_at: null,
        reviewed_by: orgActor, review_feedback: 'Synthetic rejection',
      }),
      expect.objectContaining({ id: second.id, version: 2, status: 'PENDING' }),
    ]);
    const rejectionAudits = await reviews();
    const staleApproval = await org.patch(firstItem, { data: { status: 'APPROVED' } });
    expect(staleApproval.status()).toBe(409);
    expect(await staleApproval.json()).toEqual(onlyPending);
    expect(await records(ownStudent, rejectedTitle)).toEqual(rejectedHistory);
    expect(await reviews()).toEqual(rejectionAudits);
    for (const [record, bytes] of [[rejectedHistory[0], ownBytes], [rejectedHistory[1], newBytes]]) {
      expect(Buffer.from(await (await rows(storage.download(record.storage_path))).arrayBuffer())).toEqual(bytes);
    }

    const decisions = await Promise.all(['APPROVED', 'REJECTED'].map((status) => org.patch(secondItem, { data: { status } })));
    expect(decisions.map((response) => response.status()).sort()).toEqual([200, 409]);
    const { document: decided } = await decisions.find((response) => response.ok()).json();
    expect(await decisions.find((response) => response.status() === 409).json()).toEqual(onlyPending);
    const finalHistory = await records(ownStudent, rejectedTitle);
    expect(finalHistory[0]).toEqual(rejectedHistory[0]);
    expect(finalHistory[1]).toMatchObject({ id: second.id, status: decided.status, reviewed_by: orgActor });
    const decisionAudits = await reviews();
    expect(decisionAudits).toHaveLength(rejectionAudits.length + 1);
    expect(decisionAudits.filter((entry) => entry.metadata.document_id === second.id)).toEqual([
      expect.objectContaining({ user_id: orgActor, metadata: expect.objectContaining({ status: decided.status }) }),
    ]);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
