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

test('faculty-scheduled-classroom campus scheduling and host start preserve one room', async ({ page, login, browser }) => {
  const db = fixtures();
  const campus = fixtureId(100);
  const before = await rows(db.from('institutions').select('academic_time_zone').eq('id', campus).single());
  const title = 'Synthetic scheduled teaching';
  const localTime = (date, zone) => {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
    const part = type => parts.find(item => item.type === type).value;
    return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`;
  };
  // Use a fixed synthetic campus zone that differs from UTC and has no DST.
  await rows(db.from('institutions').update({ academic_time_zone: 'Asia/Kolkata' }).eq('id', campus));
  const student = await browser.newPage();
  try {
    await isolate(page.context());
    await isolate(student.context());
    await login('faculty', '/dashboard/faculty' + course);
    await page.getByRole('button', { name: /Video Classroom/ }).click();
    await page.getByRole('button', { name: 'Schedule New Lecture' }).click();
    await expect(page.getByText('Campus time zone: Asia/Kolkata')).toBeVisible();
    await page.getByPlaceholder('e.g. Operating Systems - Threading').fill(title);
    const startInstant = new Date(Math.floor(Date.now() / 60000) * 60000 - 60000);
    const endInstant = new Date(startInstant.getTime() + 15 * 60000);
    const inputs = page.locator('input[type="datetime-local"]');
    await inputs.nth(0).fill(localTime(startInstant, 'Asia/Kolkata'));
    await inputs.nth(1).fill(localTime(endInstant, 'Asia/Kolkata'));
    await page.getByRole('button', { name: 'Schedule Slot' }).click();
    const card = page.getByRole('article', { name: title, exact: true });
    await expect(card.getByText('Scheduled', { exact: true })).toBeVisible();
    const read = () => rows(rooms().select('*').eq('title', title).single());
    const scheduled = await read();
    expect(scheduled).toMatchObject({ is_active: false, faculty_id: process.env.WEB_FACULTY, section_id: fixtureId(103), started_at: null });
    expect(Date.parse(scheduled.scheduled_start)).toBe(startInstant.getTime());
    expect(Date.parse(scheduled.scheduled_end)).toBe(endInstant.getTime());
    await signIn(student, 'student', '/meetings/' + scheduled.meeting_code);
    await expect(student).toHaveURL('/dashboard/student/subjects');
    await card.getByRole('button', { name: 'Start Scheduled Class' }).click();
    await expect(card.getByText('Live', { exact: true })).toBeVisible();
    const live = await read();
    expect(live).toMatchObject({ id: scheduled.id, is_active: true });
    expect(Date.parse(live.started_at)).toBeGreaterThan(0);
    const roomPromise = page.waitForEvent('popup');
    await card.getByRole('link', { name: 'Join Live Class' }).click();
    const room = await roomPromise;
    await expect(room.getByRole('heading', { name: title })).toBeVisible();
    await expect(room.getByText(/Local conference skillarc-lecture/)).toBeVisible();
    await room.close();
    page.once('dialog', dialog => dialog.accept());
    await card.getByRole('button', { name: 'End Class' }).click();
    await expect.poll(async () => (await read()).is_active).toBe(false);
    await page.reload();
    await page.getByRole('button', { name: /Video Classroom/ }).click();
    await expect(card.getByText('Class Concluded', { exact: true })).toBeVisible();
  } finally {
    await student.close();
    await rows(rooms().delete().eq('title', title));
    await rows(db.from('institutions').update({ academic_time_zone: before.academic_time_zone }).eq('id', campus));
  }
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
  const org = fixtureId(2);
  const flags = await rows(fixtures().from('organizations').select('features').eq('id', org).single());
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
    // Plant a previously present host so message denial is not just a missing participant.
    await rows(fixtures().from('meeting_participants').insert({
      meeting_id: disabled.id, user_id: teacher, is_present: true,
    }));
    const retainedRoom = () => rows(rooms().select('is_active,ended_at').eq('id', disabled.id).single());
    const retainedParticipants = () => rows(fixtures().from('meeting_participants')
      .select('user_id,is_present,left_at').eq('meeting_id', disabled.id));
    const savedRoom = await retainedRoom();
    const savedParticipants = await retainedParticipants();
    const createdTitle = 'Disabled creation attempt';
    const created = await host.from('meetings').insert({
      institution_id: disabled.institution_id, subject_id: disabled.subject_id,
      section_id: disabled.section_id, faculty_id: teacher, meeting_code: 'disabled-create-attempt',
      title: createdTitle, meeting_provider: 'jitsi', meeting_type: 'instant', is_active: true,
    }).select();
    expect(created.error).toBeTruthy();
    expect((await host.from('meeting_messages').insert({
      meeting_id: disabled.id, message: 'Denied synthetic message',
    })).error).toBeTruthy();
    const ended = await host.from('meetings').update({ is_active: false }).eq('id', disabled.id).select('id');
    expect(ended.error).toBeNull();
    expect(ended.data).toEqual([]);
    expect(await rows(rooms().select('id').eq('title', createdTitle))).toEqual([]);
    expect(await rows(fixtures().from('meeting_messages').select('id').eq('meeting_id', disabled.id))).toEqual([]);
    expect(await retainedRoom()).toEqual(savedRoom);
    expect(await retainedParticipants()).toEqual(savedParticipants);

    await rows(fixtures().from('organizations').update({ features: [...flags.features, 'video_call'] }).eq('id', org));
    const restored = await browser.newPage();
    try {
      await isolate(restored.context());
      await signIn(restored, 'faculty-au', '/meetings/' + disabled.meeting_code);
      await expect(restored.getByRole('heading', { name: disabled.title })).toBeVisible();
      await expect(restored.getByText(/Local conference skillarc-lecture/)).toBeVisible();
      await restored.getByRole('button', { name: /^(Chat|Live Lecture Chat)$/ }).click();
      const input = restored.getByPlaceholder('Type a message...');
      await input.fill('Restored synthetic message');
      await input.press('Enter');
      await expect(restored.getByText('Restored synthetic message', { exact: true })).toBeVisible();
      await expect.poll(() => rows(fixtures().from('meeting_messages').select('message')
        .eq('meeting_id', disabled.id))).toEqual([{ message: 'Restored synthetic message' }]);
      await restored.locator('[title="Leave Class"]:visible, [title="Leave Meeting Room"]:visible').first().click();
      await expect(restored).toHaveURL('/dashboard/faculty/subjects/' + disabled.subject_id);
      expect((await retainedRoom()).is_active).toBe(false);
    } finally {
      await restored.close();
    }
  } finally {
    await rows(fixtures().from('organizations').update(flags).eq('id', org));
    await rows(rooms().delete().eq('id', disabled.id));
  }
});

test('classroom-provider-recovery retry a failed video connection without duplicating participation', async ({ page, login }) => {
  const meeting = {
    id: fixtureId(1760), institution_id: fixtureId(100), subject_id: fixtureId(104),
    section_id: fixtureId(103), faculty_id: process.env.WEB_FACULTY,
    meeting_code: 'room-video-recovery', title: 'Synthetic video recovery', is_active: true,
  };
  await rows(rooms().insert(meeting));
  const db = fixtures();
  const participation = () => rows(db.from('meeting_participants').select('id,user_id,is_present').eq('meeting_id', meeting.id));
  let videoAttempts = 0;
  try {
    await page.context().route('https://**/*', route => {
      if (!new URL(route.request().url()).pathname.endsWith('/external_api.js')) return route.abort();
      videoAttempts++;
      if (videoAttempts === 1) return route.abort();
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: `
        window.JitsiMeetExternalAPI = class {
          constructor(domain, options) {
            this.frame = document.createElement('div');
            this.frame.textContent = 'Recovered local video';
            options.parentNode.appendChild(this.frame);
          }
          addEventListener() {}
          executeCommand() {}
          dispose() { this.frame.remove() }
        };
      ` });
    });
    await login('student', '/meetings/' + meeting.meeting_code);
    await expect(page.getByRole('heading', { name: meeting.title })).toBeVisible();
    const unavailable = page.getByRole('alert').filter({ hasText: 'Video is unavailable.' });
    await expect(unavailable).toBeVisible();
    await expect.poll(participation).toMatchObject([{ user_id: process.env.WEB_STUDENT, is_present: true }]);
    const initial = await participation();
    await page.getByRole('button', { name: 'Retry video' }).click();
    await expect(page.getByText('Recovered local video', { exact: true })).toBeVisible();
    await expect(unavailable).toHaveCount(0);
    expect(videoAttempts).toBe(2);
    expect(await participation()).toEqual(initial);
    expect((await rows(rooms().select('is_active').eq('id', meeting.id).single())).is_active).toBe(true);
  } finally {
    await rows(rooms().delete().eq('id', meeting.id));
  }
});
