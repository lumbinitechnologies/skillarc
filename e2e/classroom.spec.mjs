import { test, expect, signIn } from './roles.mjs';
import { asUser, fixtures, rows } from './local.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

const course = '/subjects/' + fixtureId(104);
const rooms = () => fixtures().from('meetings');
async function isolate(context) {
  // No script, iframe, microphone or video traffic reaches the provider.
  await context.route('https://**/*', route => route.abort());
  await context.addInitScript(() => {
    window.JitsiMeetExternalAPI = class {
      constructor(domain, options) {
        const room = document.createElement('div');
        room.textContent = 'Local conference ' + options.roomName.split('/').pop();
        options.parentNode.appendChild(room);
        this.room = room;
      }
      addEventListener() {}
      executeCommand() {}
      dispose() { this.room.remove(); }
    };
  });
}

test('shared-meeting-access authorized class, unrelated student denial, exit and closed room', async ({
  page, browser, login,
}) => {
  const meeting = {
    id: fixtureId(760), institution_id: fixtureId(100), subject_id: fixtureId(104),
    section_id: fixtureId(103), faculty_id: process.env.WEB_FACULTY,
    meeting_code: 'meet-locals', title: 'Local computing lab', is_active: true,
  };
  await rows(rooms().insert(meeting));
  const url = '/meetings/' + meeting.meeting_code;
  const other = await browser.newPage();
  try {
    await isolate(page.context());
    await isolate(other.context());
    await signIn(other, 'neighbor', url);
    await expect(other).toHaveURL('/dashboard/student/subjects');
    await expect(other.getByText(meeting.title)).toHaveCount(0);
    const outsider = await asUser('neighbor');
    expect(await rows(outsider.from('meetings').select('id').eq('id', meeting.id))).toEqual([]);
    await login('student', '/dashboard/student' + course);
    const join = page.getByRole('link', { name: 'Join Live Lecture' }).first();
    await expect(join).toHaveAttribute('href', url);
    const [room] = await Promise.all([page.waitForEvent('popup'), join.click()]);
    await expect(room.getByRole('heading', { name: meeting.title })).toBeVisible();
    await expect(room.getByText(/Local conference skillarc-lecture-meet-locals/)).toBeVisible();
    const participant = () => rows(fixtures().from('meeting_participants')
      .select('user_id,is_present,left_at,joined_at').eq('meeting_id', meeting.id));
    await expect.poll(participant).toMatchObject([{ user_id: process.env.WEB_STUDENT, is_present: true }]);
    await expect(room.getByAltText('Open Arca AI')).toHaveCount(0);
    await room.getByRole('button', { name: /^(Chat|Live Lecture Chat)$/ }).click();
    const message = 'Local class discussion';
    const input = room.getByPlaceholder('Type a message...');
    await input.fill(message);
    await input.press('Enter');
    await expect(room.getByText(message, { exact: true })).toBeVisible();
    const messages = db => rows(db.from('meeting_messages').select('sender_id,message').eq('meeting_id', meeting.id));
    await expect.poll(() => messages(fixtures())).toEqual([{ sender_id: process.env.WEB_STUDENT, message }]);
    expect(await messages(outsider)).toEqual([]);
    await room.locator('[title="Leave Class"]:visible, [title="Leave Meeting Room"]:visible').first().click();
    await expect(room).toHaveURL('/dashboard/student' + course);
    const [attendance] = await participant();
    expect(attendance.is_present).toBe(false);
    expect(Date.parse(attendance.left_at)).toBeGreaterThanOrEqual(Date.parse(attendance.joined_at));
    const member = await asUser('student');
    expect(await messages(member)).toEqual([]);
    expect((await member.from('meeting_messages').insert({ meeting_id: meeting.id, message: 'No longer present' })).error).toBeTruthy();
    expect(await messages(fixtures())).toHaveLength(1);
    await room.close();
    // Ended-room fixture. Real faculty termination is exercised independently.
    await rows(rooms().update({ is_active: false, ended_at: new Date().toISOString() }).eq('id', meeting.id));
    await page.goto(url);
    await expect(page).toHaveURL('/dashboard/student/subjects');
    await expect(page.getByText(meeting.title)).toHaveCount(0);
  } finally {
    await other.close();
    await rows(rooms().delete().eq('id', meeting.id));
  }
});

test('faculty-video-classroom assigned faculty starts and ends an isolated lecture', async ({
  page, login,
}) => {
  await isolate(page.context());
  await login('faculty', '/dashboard/faculty' + course);
  await page.getByRole('button', { name: /Video Classroom/ }).click();
  const title = 'Synthetic interaction design';
  await page.getByPlaceholder(/Enter lecture title/).fill(title);
  const failures = [];
  page.on('dialog', async dialog => { failures.push(dialog.message()); await dialog.dismiss(); });
  const popup = page.waitForEvent('popup', { timeout: 12000 }).catch(() => null);
  await page.getByRole('button', { name: 'Start Class', exact: true }).click();
  const room = await popup;
  expect(failures).toEqual([]);
  expect(room).not.toBeNull();
  await expect(room.getByRole('heading', { name: title })).toBeVisible();
  await expect(room.getByText(/Local conference skillarc-lecture/)).toBeVisible();
  const read = () => rows(rooms().select('is_active,ended_at,faculty_id,section_id').eq('title', title).single());
  expect(await read()).toMatchObject({
    is_active: true, faculty_id: process.env.WEB_FACULTY, section_id: fixtureId(103),
  });
  await room.locator('[title="Leave Class"]:visible, [title="Leave Meeting Room"]:visible').first().click();
  await expect(room).toHaveURL('/dashboard/faculty' + course);
  const saved = await read();
  expect(saved.is_active).toBe(false);
  expect(Date.parse(saved.ended_at)).toBeGreaterThan(0);
  await room.close();
  await rows(rooms().delete().eq('title', title));
});

test('classroom-disabled no video classroom or direct join when video is off', async ({ browser }) => {
  const host = await asUser('faculty-au');
  const teacher = (await host.auth.getUser()).data.user.id;
  const disabled = {
    id: fixtureId(761), institution_id: fixtureId(200), subject_id: fixtureId(204),
    section_id: fixtureId(203), faculty_id: teacher, meeting_code: 'disabled-synthetic',
    title: 'Disabled synthetic classroom', is_active: true,
  };
  await rows(rooms().insert(disabled));
  try {
    for (const role of ['faculty', 'student']) {
      const tab = await browser.newPage();
      try {
        await isolate(tab.context());
        const subjects = '/dashboard/' + role + '/subjects';
        await signIn(tab, role + '-au', subjects + '/' + disabled.subject_id);
        await expect(tab).toHaveURL(subjects + '/' + disabled.subject_id);
        await expect(tab.getByRole('button', { name: /Video Classroom/ })).toHaveCount(0);
        await expect(tab.getByRole('link', { name: /Join Live Lecture/ })).toHaveCount(0);
        await tab.goto('/meetings/' + disabled.meeting_code);
        await expect(tab).toHaveURL(subjects);
      } finally {
        await tab.close();
      }
    }
    expect(await rows(fixtures().from('meeting_participants').select('id').eq('meeting_id', disabled.id))).toEqual([]);
    expect(await rows(host.from('meetings').select('id').eq('id', disabled.id))).toEqual([]);
  } finally {
    await rows(rooms().delete().eq('id', disabled.id));
  }
});
