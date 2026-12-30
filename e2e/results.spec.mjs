import { test, expect } from './roles.mjs';

test('student-report-card grades and assignment scores', async ({ page, login }) => {
  await login('student', '/dashboard/student/grades');
  await expect(page).toHaveURL('/dashboard/student/report-card');
  for (const name of ['Regular practice', 'Practice result']) {
    const row = page.getByRole('row').filter({ hasText: name });
    await expect(row).toContainText('85/100');
  }
});

test('parent-results linked child marks', async ({ page, login }) => {
  await login('guardian', '/dashboard/parent/grades');
  const subject = page.getByRole('button', { name: /SYN101/ });
  await expect(subject).toContainText('2 published results');
  await subject.click();
  await expect(page.getByText(/Regular practice/)).toBeVisible();
  await expect(page.getByText(/Reviewed example/)).toBeVisible();
  await expect(page.getByText('[Synthetic v1] Practice result', { exact: true })).toBeVisible();
  await expect(page.getByText('85/100', { exact: true })).toHaveCount(2);
});

test('PAR-05 unlinked guardian cannot read results', async ({ page, login }) => {
  await login('unlinked', '/dashboard/parent/grades');
  await expect(page.getByText('No student linked yet.')).toBeVisible();
  await expect(page.getByText(/Regular practice|Reviewed example|SYN101/)).toHaveCount(0);
});

test('parent-switch-linked-children selected child controls the grades', async ({
  page,
  login,
}) => {
  await login('family', '/dashboard/parent/grades');
  const select = page.getByRole('combobox', { name: 'Child' });
  await expect(select.getByRole('option')).toHaveCount(2);
  const graded = page.getByRole('button', { name: /SYN101/ });
  const empty = page.getByText('No graded assignments yet.', { exact: true });
  await select.selectOption({ label: '[Synthetic v1] student' });
  await expect(graded).toBeVisible();
  await graded.click();
  await expect(page.getByText(/Reviewed example/)).toBeVisible();
  await select.selectOption({ label: '[Synthetic v1] empty' });
  await expect(empty).toBeVisible();
  await expect(graded).toHaveCount(0);
  await expect(page.getByText(/Reviewed example/)).toHaveCount(0);
  await select.selectOption({ label: '[Synthetic v1] student' });
  await expect(graded).toBeVisible();
  await expect(empty).toHaveCount(0);
});
