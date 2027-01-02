import { test, expect, signIn } from './roles.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

test('faculty-create-assignment validate and publish to one section', async ({
  page,
  login,
  browser,
}) => {
  const path = '/subjects/' + fixtureId(304);
  const name = 'Workshop reflection';
  const brief = 'Describe the tradeoffs between two different queues.';
  await login('faculty-unconfigured', '/dashboard/faculty' + path);
  await page.getByRole('button', { name: 'Assignments', exact: true }).click();
  await page.getByRole('button', { name: 'Create Assignment', exact: true }).hover();
  await page.getByRole('button', { name: 'Assignment', exact: true }).click();
  const title = page.getByPlaceholder(/Worksheet 1/);
  await title.fill(name);
  const create = page.getByRole('button', { name: 'Create coursework', exact: true });
  await create.click();
  await expect(page.getByText(/Please provide instructions or attach/)).toBeVisible();
  await page.getByPlaceholder(/Paste homework guidelines/).fill(brief);
  await create.click();
  // The button switches to Saving while the action is still pending. Only
  // the successful close removes the form, so wait for that before reloading.
  await expect(title).toHaveCount(0);
  await expect(create).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: 'Assignments', exact: true }).click();
  await expect(page.getByText(name, { exact: true })).toHaveCount(1);
  const student = await browser.newPage();
  try {
    await signIn(student, 'student-unconfigured', '/dashboard/student/todo');
    const entry = student.getByRole('link', { name: new RegExp(name) });
    await expect(entry).toHaveCount(1);
    await entry.click();
    await expect(student.getByText(brief, { exact: true }).first()).toBeVisible();
  } finally {
    await student.close();
  }
});
