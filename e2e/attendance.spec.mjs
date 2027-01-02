import { test, expect, signIn } from './roles.mjs';
test('ATT-01 faculty saves extra period and student sees updated total', async ({
  page,
  login,
  browser,
}) => {
  await login('faculty-au');
  const note = 'Synthetic algorithms seminar';
  const open = async () => {
    await page.goto('/dashboard/faculty/attendance');
    await expect(page.getByText('SYN-student-au', { exact: true })).toBeVisible();
    const extra = page.getByRole('button', { name: /Period 2.*10:15/ });
    const gate = Promise.withResolvers();
    const pending = Promise.withResolvers();
    const hold = async (route) => {
      const request = route.request();
      if (request.method() === 'POST' && request.postData()?.includes('"period":2')) {
        pending.resolve();
        await gate.promise;
      }
      await route.continue();
    };
    await page.route('**/faculty/attendance', hold);
    await extra.click();
    try {
      await pending.promise;
      await expect(page.getByRole('button', { name: 'Mark All Present' })).toBeDisabled({
        timeout: 3000,
      });
      await expect(page.getByRole('button', { name: /Save Attendance & Notes/ })).toBeDisabled();
    } finally {
      gate.resolve();
    }
    await expect(page.getByRole('button', { name: 'Mark All Present' })).toBeEnabled();
    await page.unroute('**/faculty/attendance', hold);
    await expect(extra).toHaveAttribute('aria-pressed', 'true');
  };
  await open();
  await page.getByRole('button', { name: 'Mark All Present' }).click();
  const notes = page.getByPlaceholder(/Log lesson topic/);
  await notes.fill(note);
  await page.getByRole('button', { name: /Save Attendance & Notes/ }).click();
  await expect(page.getByText('Attendance records saved successfully.', { exact: true })).toBeVisible();
  await page.goto('/dashboard/faculty/attendance');
  await expect(notes).toHaveValue(note);
  const student = await browser.newPage();
  try {
    await signIn(student, 'student-au');
    await student.goto('/dashboard/student/attendance');
    await expect(student.getByText('2 of 2 sessions marked')).toBeVisible();
    await expect(student.getByText('2 Attended')).toBeVisible();
  } finally {
    await student.close();
  }
});
