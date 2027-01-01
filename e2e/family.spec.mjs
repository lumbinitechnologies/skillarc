import { fixtures, rows } from './local.mjs';
import { test, expect, signIn } from './roles.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

const relations = '/api/parents/relations';
async function readLinks(page, params) {
  const response = await page.request.get(relations, { params });
  expect(response.status()).toBe(200);
  return response.json();
}

async function readParentDirectory(page, params) {
  const response = await page.request.get('/api/parents', { params });
  expect(response.status()).toBe(200);
  return response.json();
}

test('parent-unrelated-sibling-denial current family links control grades and access', async ({
  page, login, browser,
}) => {
  const { WEB_PAIR: parent, WEB_JUNIOR: junior, WEB_SENIOR: senior,
    WEB_STUDENT: other, WEB_GUARDIAN: guardian } = process.env;
  for (const id of [parent, junior, senior, other, guardian]) expect(id).toBeTruthy();
  const grades = '/dashboard/parent/grades';
  await login('pair', grades);
  const directory = await readParentDirectory(page);
  expect(directory.map((row) => row.id)).toEqual([parent]);
  expect(directory[0].students.map((row) => row.id).sort()).toEqual([junior, senior].sort());
  const picker = page.getByRole('combobox', { name: 'Child' });
  await expect(picker.getByRole('option')).toHaveCount(2);
  for (const [name, mark, hidden] of [['junior', 71, 'senior'], ['senior', 92, 'junior']]) {
    await picker.selectOption({ label: '[Synthetic] ' + name });
    const subject = page.getByRole('button', { name: /SYN101/ });
    await expect(subject).toContainText(mark + '%');
    const feedback = page.getByText('Feedback: Progress for ' + name, { exact: true });
    if (name === 'junior') await subject.click();
    await expect(feedback).toBeVisible();
    await expect(page.getByText(mark + '/100', { exact: true })).toBeVisible();
    await expect(page.getByText('Progress for ' + hidden)).toHaveCount(0);
    await expect(page.getByText(/Reviewed example/)).toHaveCount(0);
  }

  // The router serializes the requested ID. Look for private fields, not that query string.
  // Check the server response too. A hidden child must not reach the browser.
  async function checkViews(target, forbidden) {
    for (const path of ['', '/grades', '/assignments', '/attendance', '/timetable', '/billing']) {
      const url = '/dashboard/parent' + path + '?student_id=' + target;
      const response = await page.goto(url);
      expect(response.status(), path).toBe(200);
      await expect(page).toHaveURL(url);
      const html = await response.text();
      expect(html.includes('[Synthetic] junior'), 'known child on ' + path).toBe(true);
      for (const value of forbidden) expect(html.includes(value), 'excluded on ' + path).toBe(false);
    }
  }
  await checkViews(other, ['[Synthetic v1] student', 'Reviewed example', 'student@skillarc-fixtures.invalid']);
  const admin = await browser.newPage();
  try {
    await signIn(admin, 'admin');
    const original = await readLinks(admin, { parent_id: parent });
    expect(original.map((r) => r.student_id).sort()).toEqual([junior, senior].sort());
    const unrelated = await readLinks(admin, { parent_id: guardian });
    expect(unrelated.map((r) => r.student_id)).toEqual([other]);
    const removed = original.find((r) => r.student_id === senior);
    const params = { id: removed.id };
    expect((await page.request.delete(relations, { params })).status()).toBe(403);
    expect((await readLinks(page, { parent_id: parent })).map((r) => r.student_id).sort())
      .toEqual([junior, senior].sort());
    expect.soft(await readLinks(page, { student_id: other })).toEqual([]);
    expect.soft(await readLinks(page, { parent_id: guardian })).toEqual([]);

    const unlink = await admin.request.delete(relations, { params });
    expect(unlink.status()).toBe(200);
    const remaining = await readLinks(admin, { parent_id: parent });
    expect(remaining.map((r) => r.student_id)).toEqual([junior]);
    expect(await readLinks(admin, { parent_id: guardian })).toEqual(unrelated);
    expect.soft(await readLinks(page, { student_id: senior })).toEqual([]);
    expect((await readLinks(page, { parent_id: parent })).map((r) => r.student_id)).toEqual([junior]);
    const updatedDirectory = await readParentDirectory(page);
    expect(updatedDirectory[0].students.map((row) => row.id)).toEqual([junior]);
    await checkViews(senior, ['senior@skillarc-fixtures.invalid', 'Progress for senior', '[Synthetic] senior', other]);
    await page.goto(grades);
    await page.reload();
    await expect(picker).toHaveCount(0);
    await expect(page.getByRole('button', { name: /SYN101/ })).toContainText('71%');
    await expect(page.getByText(/Progress for senior|Reviewed example/)).toHaveCount(0);
  } finally {
    await admin.close();
  }
});

test('institution-admin-parent-links link, revoke, relink and enforce campus boundaries', async ({
  page, browser, login,
}) => {
  const parent = process.env.WEB_UNLINKED;
  const child = process.env.WEB_NEIGHBOR;
  const data = { parent_id: parent, student_id: child, relationship: 'guardian' };
  const endpoint = '/dashboard/parent/grades';
  const db = fixtures();
  const setChildActive = active => rows(db.from('users').update({ is_active: active }).eq('id', child));
  await login('admin');
  const guardian = await browser.newPage();
  const outside = await browser.newPage();
  const head = await browser.newPage();
  const links = () => readLinks(page, { parent_id: parent });
  try {
    await signIn(guardian, 'unlinked', endpoint);
    await signIn(outside, 'admin-au');
    await signIn(head, 'hod');
    const empty = guardian.getByText('No student linked yet.');
    const name = guardian.getByText('[Synthetic] neighbor', { exact: true });
    await expect(empty).toBeVisible();
    expect(await links()).toEqual([]);
    expect((await readParentDirectory(page)).find((row) => row.id === parent)).toMatchObject({ students: [] });
    expect((await readParentDirectory(outside)).some((row) => row.id === parent)).toBe(false);
    const create = async () => {
      const response = await page.request.post(relations, { data });
      expect(response.ok()).toBe(true);
      const records = await links();
      expect(records).toMatchObject([data]);
      await guardian.reload();
      await expect(name).toBeVisible();
      await expect(empty).toHaveCount(0);
      return records[0].id;
    };
    const first = await create();
    expect((await page.request.post(relations, { data })).status()).toBe(400);
    expect(await links()).toMatchObject([{ id: first }]);
    expect(await readLinks(head, { student_id: process.env.WEB_STUDENT }))
      .toEqual(expect.arrayContaining([expect.objectContaining({ parent_id: process.env.WEB_GUARDIAN })]));
    expect(await readLinks(head, { parent_id: parent })).toEqual([]);
    expect((await readParentDirectory(head)).some((row) => row.id === parent)).toBe(false);
    expect((await readParentDirectory(page, { department_id: fixtureId(701) })).find((row) => row.id === parent))
      .toMatchObject({ students: [{ id: child, relationId: first }] });
    expect((await readParentDirectory(page, { department_id: fixtureId(101) })).some((row) => row.id === parent)).toBe(false);
    const unlink = (who, id) => who.request.delete(relations, { params: { id } });
    const directoryParent = (await readParentDirectory(page)).find((row) => row.id === parent);
    await page.goto('/dashboard/institution-admin/parents');
    await page.getByPlaceholder('Search by name or email…').fill(directoryParent.email);
    await page.getByRole('button', { name: `Linked students for ${directoryParent.name}` }).click();
    await page.getByRole('button', { name: `Unlink [Synthetic] neighbor from ${directoryParent.name}` }).click();
    const confirmation = page.getByRole('dialog', { name: 'Unlink student?' });
    await expect(confirmation).toContainText('This removes the parent’s portal access to this student.');
    await confirmation.getByRole('button', { name: 'Unlink', exact: true }).click();
    await expect(page.getByRole('button', { name: `Linked students for ${directoryParent.name}` })).toBeDisabled();
    expect(await links()).toEqual([]);
    await guardian.reload();
    await expect(empty).toBeVisible();
    await expect(name).toHaveCount(0);
    const second = await create();
    expect(second).not.toBe(first);
    expect.soft((await unlink(outside, second)).status()).toBe(403);
    expect.soft(await links()).toMatchObject([{ id: second }]);
    const foreign = await page.request.post(relations, { data: { ...data, student_id: process.env.WEB_AU } });
    expect.soft(foreign.status()).toBe(403);
    expect.soft(await links()).toMatchObject([{ id: second }]);
    const sibling = process.env.WEB_STUDENT;
    const additional = await page.request.post(relations, {data:{...data,student_id:sibling}});
    expect(additional.ok()).toBe(true);
    await setChildActive(false);
    expect((await readLinks(guardian, { parent_id: parent })).map(link => link.student_id)).toEqual([sibling]);
    expect(await links()).toEqual(expect.arrayContaining([expect.objectContaining({id:second,student_id:child})]));

    await page.reload();
    await page.getByPlaceholder('Search by name or email…').fill(directoryParent.email);
    const children = page.getByRole('button', {name:`Linked students for ${directoryParent.name}`,exact:true});
    await children.click();
    const dormantUnlink = page.getByRole('button', {name:`Unlink [Synthetic] neighbor from ${directoryParent.name}`,exact:true});
    await dormantUnlink.click();
    await page.getByRole('dialog', {name:'Unlink student?'}).getByRole('button', {name:'Unlink',exact:true}).click();
    await expect(dormantUnlink).toHaveCount(0);
    await expect(children).toHaveText('1');

    await setChildActive(true);
    expect((await readLinks(guardian, { parent_id: parent })).map(link => link.student_id)).toEqual([sibling]);
  } finally {
    await setChildActive(true);
    // Only this test uses the otherwise unlinked parent during this run.
    for (const { id } of await links()) await page.request.delete(relations, { params: { id } });
    await Promise.all([guardian.close(), outside.close(), head.close()]);
    expect(await links()).toEqual([]);
  }
});
