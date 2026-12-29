import { test, expect, signIn } from './roles.mjs';
import { createHash } from 'node:crypto';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

test('DOC-01 private upload, denial, unchanged list and owner download', async ({ browser }) => {
  const sample = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQD1oKAAGSAQ8ddi+MAAAAAElFTkSuQmCC',
    'base64',
  );
  const path = '/api/students/' + process.env.WEB_STUDENT + '/documents';
  const body = {
    title: 'Synthetic evidence',
    category: 'OTHER_SUPPORTING_EVIDENCE',
    file: { name: 'pixel.png', mimeType: 'image/png', buffer: sample },
  };
  const contexts = [];
  async function session(name) {
    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage();
    await signIn(page, name);
    return context.request;
  }
  try {
    const admin = await session('admin');
    const rejected = await admin.post(path, {
      multipart: { ...body, file: { ...body.file, mimeType: 'text/plain' } },
    });
    expect(rejected.status()).toBe(415);
    const before = (await (await admin.get(path)).json()).documents;
    expect(before).toHaveLength(0);
    const upload = await admin.post(path, { multipart: body });
    expect(upload.status()).toBe(201);
    const { document } = await upload.json();
    expect(document.institution_id).toBe(fixtureId(100));
    expect(document.student_id).toBe(process.env.WEB_STUDENT);
    expect(document.checksum_sha256).toBe(createHash('sha256').update(sample).digest('hex'));
    const item = path + '/' + document.id;
    const foreign = await session('admin-au');
    const denied = await foreign.get(item);
    expect(denied.status()).toBe(403);
    expect((await denied.json()).url).toBeUndefined();
    expect((await foreign.post(path, { multipart: body })).status()).toBe(403);
    const owner = await session('student');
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
