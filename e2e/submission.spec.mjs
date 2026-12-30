import { test, expect, signIn } from './roles.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

test('ASG-01 private assignment submission and grading', async ({ page, login, browser }) => {
  const work = Buffer.from('Synthetic answer: a queue processes items in insertion order.');
  const subject = '/subjects/' + fixtureId(204);
  const task = '/dashboard/student' + subject + '/assignments/' + fixtureId(243);
  await login('student-au');
  await page.goto(task);
  const submit = page.getByRole('button', { name: 'Submit Solution', exact: true });
  await submit.click();
  await expect(page.getByText(/Please provide a text response/)).toBeVisible();
  await page
    .getByLabel('Attach your answer')
    .setInputFiles({ name: 'answer.txt', mimeType: 'text/plain', buffer: work });
  await expect(page.getByText(/storage:\/\/assignments.*answer.txt/).first()).toBeVisible();
  await submit.click();
  const attachment = page.getByRole('link', { name: 'View Attached File' });
  const failure = page.getByText(/Error submitting:/);
  await expect(attachment.or(failure)).toBeVisible();
  await expect(failure).toHaveCount(0, { timeout: 500 });
  await expect(attachment).toBeVisible();
  await page.reload();
  await expect(attachment).toBeVisible();
  const path = await attachment.getAttribute('href');
  expect(path).toMatch(/^\/api\/storage\/assignments\?/);
  const other = await browser.newPage();
  const teacher = await browser.newPage();
  try {
    await signIn(other, 'student');
    const denied = await other.request.get(path, { maxRedirects: 0 });
    expect(denied.status()).toBe(404);
    expect(denied.headers().location).toBeUndefined();
    await signIn(teacher, 'faculty-au');
    await teacher.goto('/dashboard/faculty' + subject);
    await teacher.getByRole('button', { name: 'Evaluation', exact: true }).click();
    await teacher.getByRole('heading', { name: /No deadline/ }).click();
    await expect(teacher.getByRole('link', { name: /Download Attachment/ })).toHaveAttribute(
      'href',
      path,
    );
    const response = await teacher.request.get(path, { maxRedirects: 0 });
    expect(response.status()).toBe(302);
    const url = new URL(response.headers().location,teacher.url());
    expect(url.origin).toBe(new URL(teacher.url()).origin);
    expect(url.pathname).toBe('/api/storage/assignments');
    expect(url.searchParams.has('ticket')).toBe(true);
    expect((await other.request.get(url.href,{maxRedirects:0})).status()).toBe(404);
    const file = await teacher.request.get(url.href,{maxRedirects:0});
    expect(file.status()).toBe(200);
    expect((await file.body()).equals(work)).toBe(true);
    expect((await teacher.request.get(url.href,{maxRedirects:0})).status()).toBe(404);
    const score = teacher.getByPlaceholder('Score', { exact: true });
    const save = teacher.getByRole('button', { name: 'Save draft' });
    await score.fill('101');
    await save.click();
    await expect(teacher.getByText(/valid score between 0 and 100/)).toBeVisible();
    await score.fill('87');
    await teacher.getByPlaceholder(/evaluation remarks/).fill('Synthetic queue feedback');
    await save.click();
    await expect(teacher.getByRole('button', { name: 'Graded (1)' })).toBeVisible();
    await page.reload();
    await expect(page.getByText(/Synthetic queue feedback|Graded \(87/)).toHaveCount(0);
    await teacher.getByRole('button', { name: 'Graded (1)' }).click();
    await teacher.getByRole('button', { name: 'Publish result', exact:true }).click();
    await expect(teacher.getByRole('button',{name:'Unpublish result'})).toBeVisible();
    await page.reload();
    await expect(page.getByText(/Synthetic queue feedback/).first()).toBeVisible();
    await expect(page.getByText(/Graded \(87\/100\)/).first()).toBeVisible();
  } finally {
    await Promise.all([other.close(), teacher.close()]);
  }
});
