import { test, expect } from './roles.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

test('QZ-01 partial credit survives reload', async ({ page, login }) => {
  await login('student-au');
  await page.goto('/dashboard/student/subjects/' + fixtureId(204) + '/assignments/' + fixtureId(241));
  await page.getByRole('button', { name: /Start Quiz/ }).click();
  await page.getByRole('button', { name: /Queue/ }).click();
  await page.getByRole('button', { name: /Four/ }).click();
  await page.getByRole('button', { name: 'Submit Exam Answers' }).click();
  await page.getByRole('button', { name: 'Submit Quiz', exact: true }).click();
  const completed = page.getByRole('heading', { name: 'Quiz Evaluation Completed' });
  await expect(completed).toBeVisible();
  await page.reload();
  await expect(completed).toBeVisible();
  await expect(page.getByText('2 questions submitted')).toBeVisible();
  await expect(page.getByText(/^50\s*\/\s*100$/).first()).toBeVisible();
});
