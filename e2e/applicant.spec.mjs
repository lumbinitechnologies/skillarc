import { test, expect, signIn } from './roles.mjs';
import { fixtures, rows } from './local.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

async function start(page) {
  await page.goto('/apply/' + fixtureId(200));
  await expect(page.getByText(/Applied Computing/).first()).toBeVisible();
  const next = page.getByRole('button', { name: 'Continue' });
  await next.click();
  await expect(page.getByPlaceholder('e.g. Alex')).toBeVisible();
  return next;
}

test('visitor-application-form-and-file-validation required contacts', async ({ page }) => {
  const next = await start(page);
  await next.click();
  const first = page.getByPlaceholder('e.g. Alex');
  await expect(first).toBeFocused();
  await first.fill('Example');
  await page.getByPlaceholder('e.g. Morgan').fill('Student');
  const email = page.getByPlaceholder('alex.morgan@example.com');
  await email.fill('not-an-address');
  await next.click();
  await expect(email).toBeFocused();
  await expect(page.getByPlaceholder('e.g. PA1234567')).toHaveCount(0);
});

test('PUB-03 application wizard with synthetic documents', async ({ page, login, request, browser }) => {
  const next = await start(page);
  let submissions = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/admissions/public-apply'))
      submissions++;
  });
  const email = 'wizard@skillarc-fixtures.invalid';
  for (const [label, value] of [
    ['e.g. Alex', 'Example'],
    ['e.g. Morgan', 'Student'],
    ['alex.morgan@example.com', email],
    ['+61 400 000 000', '+61 400 000 000'],
    ['Street Address, City, State, Postcode', 'Synthetic campus'],
  ])
    await page.getByPlaceholder(label).fill(value);
  await page.locator('input[type=date]').fill('2000-01-01');
  await next.click();
  await page.getByPlaceholder('e.g. PA1234567').fill('FIXTURE-ONLY');
  await next.click();
  const image = {
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQD1oKAAGSAQ8ddi+MAAAAAElFTkSuQmCC',
      'base64',
    ),
  };
  const id = page.locator('#file-input-doc-1');
  await id.setInputFiles({ mimeType: 'text/plain', name: 'invalid.txt', buffer: Buffer.from('test') });
  await expect(page.getByRole('alert').filter({ hasText: /non-empty PDF/ })).toBeVisible();
  await id.setInputFiles({ mimeType: 'image/png', name: 'too-large.png', buffer: Buffer.alloc(15 * 1024 * 1024 + 1) });
  await expect(page.getByRole('alert').filter({ hasText: /15 MiB/ })).toBeVisible();
  await expect(page.getByText(/too-large.png/)).toHaveCount(0);
  await id.setInputFiles({ ...image, name: 'removed.png' });
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.getByText(/removed.png/)).toHaveCount(0);
  await next.click();
  await expect(page.getByRole('alert').filter({ hasText: /Attach Passport/ })).toBeVisible();
  await id.setInputFiles({ ...image, name: 'identity.png' });
  await page.locator('#file-input-doc-2').setInputFiles({ ...image, name: 'transcript.png' });
  await expect(page.getByText(/transcript.png/)).toBeVisible();
  await next.click();
  await expect(page.getByRole('heading', { name: /Review Summary/ })).toBeVisible();
  await expect(page.getByText(/identity.png/)).toBeVisible();
  await expect(page.getByText(/transcript.png/)).toBeVisible();
  expect(submissions).toBe(0);
  const submitted = page.waitForResponse(
    (r) => r.url().endsWith('/api/admissions/public-apply') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: /Submit Official Application/ }).click();
  const response = await submitted;
  expect(response.status()).toBe(201);
  expect(submissions).toBe(1);
  const { applicationId, referenceCode } = await response.json();
  await expect(page.getByText(referenceCode, { exact: true }).first()).toBeVisible();
  await login('admin-au');
  const queue = await page.request.get('/api/admissions');
  expect(queue.status()).toBe(200);
  const { applications } = await queue.json();
  const submittedRows = applications.filter(row => row.id === applicationId);
  expect(submittedRows).toHaveLength(1);
  const [submittedRow] = submittedRows;
  const docs = submittedRow.admission_documents;
  expect(docs).toHaveLength(2);
  expect(JSON.stringify(submittedRow)).not.toMatch(/base64|removed\.png|applications\//);
  const read = doc => '/api/admissions/' + applicationId + '/documents/' + doc.id;
  const identity = docs.find(doc => doc.document_name.includes('identity.png'));
  const document = await page.request.get(read(identity));
  expect(document.status()).toBe(200);
  expect(document.headers()['cache-control']).toContain('no-store');
  expect((await document.body()).equals(image.buffer)).toBe(true);
  expect((await request.get(read(identity))).status()).toBe(401);
  const primary = await browser.newPage();
  try {
    await signIn(primary, 'admin');
    expect((await primary.request.get(read(identity))).status()).toBe(404);
  } finally {
    await primary.close();
  }
  expect(submittedRow).toMatchObject({
    id: applicationId,
    email,
    institution_id: fixtureId(200),
    status: 'APPLIED',
  });
});

test('applicant-attachment-rejections invalid files, unsafe links and contacts do not persist an application', async ({ request }) => {
  const email = 'bad-file@skillarc-fixtures.invalid';
  const fields = { institution_id: fixtureId(100), program_id: fixtureId(102), email,
    first_name: 'Invalid', last_name: 'File' };
  const file = { name: 'Identity', document_type: 'ID_DOCUMENT', file_name: 'identity.png',
    file_url: 'data:image/png;base64,bm90IGFuIGltYWdl' };
  const before = await rows(fixtures().from('admissions_applications').select('id').eq('last_name', fields.last_name));
  for (const invalid of [
    { email: 'not-an-email' }, { first_name: '  ' }, { documents: 'invalid' }, { documents: [file] },
    { documents: [{ ...file, file_url: 'https://example.invalid/not-a-file' }] },
    { documents: [{ ...file, file_name: 'identity.html', file_url: 'data:text/html;base64,SGVsbG8=' }] },
  ]) {
    const result = await request.post('/api/admissions/public-apply', { data: { ...fields, ...invalid } });
    expect.soft(result.status()).toBe(400);
  }
  expect(await rows(fixtures().from('admissions_applications').select('id').eq('last_name', fields.last_name))).toEqual(before);
});
