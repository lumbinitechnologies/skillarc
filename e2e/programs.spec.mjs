import { test, expect, signIn } from './roles.mjs';
import { asUser, fixtures, rows } from './local.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

test('program-head-program-only-isolation assign multiple programs and revoke without re-login', async ({
  page, login, browser,
}) => {
  await login('coordinator', '/dashboard/program-head/students');
  const admin = await browser.newPage();
  const head = await asUser('coordinator');
  const outside = await asUser('admin-au');
  const program = fixtureId(102);
  const design = fixtureId(710);
  const headId = process.env.WEB_COORDINATOR;
  const student = process.env.WEB_STUDENT;
  const designer = process.env.WEB_DESIGNER;
  const assignments = 'program_head_assignments';
  const grant = { head_id: headId, institution_id: fixtureId(100), program_id: program };
  const direct = async () => (await rows(head.from('programs').select('id'))).map(r => r.id).sort();
  const home = '/dashboard/program-head';
  const roster = async (computing, art) => {
    await page.goto(home);
    await expect(page.getByText(/No programs assigned/)).toHaveCount(computing || art ? 0 : 1);
    await expect(page.getByText(/B.Tech CSE|Curriculum Compliance/)).toHaveCount(0);
    const listed = await page.request.get('/api/programs');
    expect(listed.status()).toBe(200);
    expect((await listed.json()).map(p => p.id).sort()).toEqual(
      [computing && program, art && design].filter(Boolean).sort(),
    );
    const response = await page.request.get('/api/students');
    expect(response.status()).toBe(200);
    const ids = (await response.json()).students.map(s => s.id);
    expect(ids.includes(student)).toBe(computing);
    expect(ids.includes(designer)).toBe(art);
    expect(ids).not.toContain(process.env.WEB_NEIGHBOR);
    await page.goto(home + '/students');
    await expect(page.getByText('[Synthetic v1] student', { exact: true }).first()).toHaveCount(computing ? 1 : 0);
    await expect(page.getByText('[Synthetic] designer', { exact: true }).first()).toHaveCount(art ? 1 : 0);
    const profile = await page.request.get('/api/students/' + designer + '/profile');
    expect(profile.status()).toBe(art ? 200 : 403);
    const search = await page.request.get('/api/search?q=designer');
    expect(search.status()).toBe(200);
    expect((await search.json()).results.some(r => r.id === designer)).toBe(art);
    await page.goto(home + '/courses');
    await expect(page.getByRole('button', { name: /SYN101/ })).toHaveCount(computing ? 1 : 0);
    await expect(page.getByRole('button', { name: /ART101/ })).toHaveCount(art ? 1 : 0);
  };
  try {
    await roster(false, false);
    expect(await direct()).toEqual([]);
    expect((await head.from(assignments).insert(grant)).error).toBeTruthy();
    expect((await outside.from(assignments).insert(grant)).error).toBeTruthy();
    const campus = await asUser('admin');
    expect((await campus.from(assignments).insert({ ...grant, program_id: fixtureId(202) })).error).toBeTruthy();
    expect((await campus.from(assignments).insert({ ...grant, head_id: student })).error).toBeTruthy();
    await signIn(admin, 'admin', '/dashboard/institution-admin/programs');
    const change = async (label, enabled) => {
      await admin.getByText('Manage program heads', { exact: true }).click();
      await admin.getByLabel('Program head', { exact: true }).selectOption({ label: '[Synthetic] coordinator' });
      const box = admin.getByRole('checkbox', { name: label });
      await expect(box).toBeChecked({ checked: !enabled });
      await box.click();
      await expect(box).toBeChecked({ checked: enabled });
      await expect(admin.getByRole('status').filter({ hasText: /Access granted|Access revoked/ })).toBeVisible();
      await admin.reload();
    };
    await change(/Applied Computing/, true);
    expect(await direct()).toEqual([program]);
    await roster(true, false);
    await change(/Design/, true);
    expect(await direct()).toEqual([program, design].sort());
    await roster(true, true);
    expect(await rows(outside.from(assignments).delete().eq('head_id', headId).select())).toEqual([]);
    await change(/Applied Computing/, false);
    await roster(false, true);
    expect(await direct()).toEqual([design]);
    await change(/Design/, false);
    await roster(false, false);
    expect(await direct()).toEqual([]);
  } finally {
    await admin.close();
  }
});

test('program-head-sections assigned section, advisor and count without other cohorts', async ({ page, login }) => {
  await login('program-head', '/dashboard/program-head/sections');
  const name = 'Section [Synthetic v1] Section A';
  const card = page.getByRole('article', { name, exact:true });
  await expect(card.getByRole('heading', { name, exact:true })).toBeVisible();
  await expect(card.getByText('[Synthetic v1] faculty', { exact: true })).toBeVisible();
  const current = await rows(fixtures().from('students').select('id').eq('section_id',fixtureId(103)));
  expect(current.map(row=>row.id)).toContain(process.env.WEB_STUDENT);
  expect(current.length).toBeGreaterThanOrEqual(4);
  await expect(card.getByText(/students assigned/)).toHaveText(current.length+' students assigned');
  for(const n of [103,711,703,203]) {
    const url = '/api/sections/' + fixtureId(n);
    const stored = () => rows(fixtures().from('sections').select('name,program_id,faculty_advisor_id')
      .eq('id',fixtureId(n)).single());
    const before = await stored();
    const response = await page.request.get(url);
    expect(response.status()).toBe(n === 103 ? 200 : 404);
    if (response.ok()) expect(await response.json()).toMatchObject(before);
    expect((await page.request.put(url,{ data:{ name:'Unauthorized edit' } })).status()).toBe(403);
    expect(await stored()).toEqual(before);
  }
  await expect(page.getByRole('heading', { name: /Design studio|Section B/ })).toHaveCount(0);
});
