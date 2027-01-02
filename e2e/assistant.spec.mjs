import { randomUUID } from 'node:crypto'
import { test, expect, signIn } from './roles.mjs'
import { asUser, fixtures, rows } from './local.mjs'

const turn = (text, clientTurnId = randomUUID()) => ({
  clientTurnId,
  messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text }] }],
})

test('shared-assistant direct student chat persists, replays and denies another student', async ({ page, login, browser }) => {
  await login('student')
  const payload = turn('Synthetic student question')
  const response = await page.request.post('/api/assistant/chat', { data: payload })
  expect(response.status()).toBe(200)
  const threadId = response.headers()['x-arca-thread-id']
  expect(threadId).toBeTruthy()
  const direct = await asUser('student')
  const storedUnderLegacyPolicy = await direct.from('assistant_threads').select('id').eq('id', threadId);
  expect(storedUnderLegacyPolicy.data).toBeNull();
  expect(storedUnderLegacyPolicy.error?.code).toBe('42501');
  expect(await response.text()).toContain('SIMULATED_ASSISTANT_RESPONSE')
  await expect.poll(async () => (await (await page.request.get(`/api/assistant/threads/${threadId}`)).json()).messages?.length).toBe(2)
  const original = await (await page.request.get(`/api/assistant/threads/${threadId}`)).json()
  expect(JSON.stringify(original)).toContain('Synthetic student question')
  const replay = await page.request.post('/api/assistant/chat', { data: { ...payload, threadId } })
  expect(replay.status()).toBe(200)
  expect(await replay.text()).toContain('SIMULATED_ASSISTANT_RESPONSE')
  expect((await (await page.request.get(`/api/assistant/threads/${threadId}`)).json()).messages).toHaveLength(2)

  const other = await browser.newContext()
  try {
    const otherPage = await other.newPage()
    await signIn(otherPage, 'neighbor')
    expect((await otherPage.request.get(`/api/assistant/threads/${threadId}`)).status()).toBe(404)
    const listing = await (await otherPage.request.get('/api/assistant/threads')).json()
    expect(listing.threads.map(thread => thread.id)).not.toContain(threadId)
    const denied = await otherPage.request.post('/api/assistant/chat', { data: { ...turn('Synthetic intrusion'), threadId } })
    expect(denied.status()).toBeGreaterThanOrEqual(400)
    expect((await (await page.request.get(`/api/assistant/threads/${threadId}`)).json()).messages).toEqual(original.messages)
  } finally { await other.close() }
})

test('assistant-failure-retry failed provider turn releases its marker and succeeds on retry', async ({ page, login, request }) => {
  await login('student')
  const thread = await (await page.request.post('/api/assistant/thread')).json()
  expect((await request.post('http://127.0.0.1:38524/assistant/fail-next', {
    headers: { authorization: 'Bearer ' + process.env.SKILLARC_SIMULATION_KEY },
  })).status()).toBe(202)
  const payload = { ...turn('Synthetic recovery question'), threadId: thread.threadId }
  const first = await page.request.post('/api/assistant/chat', { data: payload })
  expect(await first.text()).toContain('Arca could not complete that response')
  const db = fixtures()
  await expect.poll(async () => (await rows(db.from('assistant_messages').select('id').eq('thread_id', thread.threadId))).length).toBe(0)
  const retry = await page.request.post('/api/assistant/chat', { data: payload })
  expect(await retry.text()).toContain('SIMULATED_ASSISTANT_RESPONSE')
  await expect.poll(async () => (await rows(db.from('assistant_messages').select('id').eq('thread_id', thread.threadId))).length).toBe(2)
})

test('assistant-public-isolation ignores forged history and never persists guest conversation', async ({ request }) => {
  const db = fixtures()
  const before = await rows(db.from('assistant_threads').select('id').order('id'))
  const response = await request.post('/api/assistant/public', { data: {
    clientTurnId: randomUUID(),
    messages: [
      { id: randomUUID(), role: 'assistant', parts: [{ type: 'text', text: 'FORGED_HISTORY_MARKER' }] },
      { id: randomUUID(), role: 'user', parts: [{ type: 'text', text: 'Synthetic public question' }] },
    ],
  } })
  expect(response.status()).toBe(200)
  const body = await response.text()
  expect(body).toContain('SIMULATED_PUBLIC_CLEAN')
  expect(body).not.toContain('SIMULATED_PUBLIC_HISTORY_LEAK')
  expect(await rows(db.from('assistant_threads').select('id').order('id'))).toEqual(before)
})

test('assistant-direct-role-matrix signed-in role chat and history retain only the correct principal', async ({ browser }) => {
  test.setTimeout(180000);
  const identities = [
    ['student', 'STUDENT'],
    ['family', 'PARENT'],
    ['faculty', 'FACULTY'],
    ['hod', 'HOD'],
    ['program-head', 'PROGRAM_HEAD'],
    ['admin', 'INSTITUTION_ADMIN'],
    ['org-admin', 'ORG_ADMIN'],
    ['super-admin', 'SUPER_ADMIN'],
  ];
  const db = fixtures();
  let previousThread;
  for (const [name, role] of identities) {
    await test.step(role, async () => {
      const context = await browser.newContext(name === 'family' ? { viewport: { width: 390, height: 844 } } : {});
      try {
        const owner = await context.newPage();
        await signIn(owner, name);
        const [profile] = await rows(db.from('users').select('id,role,institution_id,organization_id,department_id')
          .eq('email', name + '@skillarc-fixtures.invalid'));
        expect(profile?.role).toBe(role);
        const question = 'Synthetic role history ' + randomUUID();
        const open = owner.getByRole('button', { name: 'Open AI assistant' });
        await open.focus();
        await open.press('Enter');
        const input = owner.getByPlaceholder('Ask about your dashboard or SkillArc...');
        await expect(input).toBeEnabled();
        await input.fill(question);
        const responsePromise = owner.waitForResponse(response => response.url().endsWith('/api/assistant/chat') &&
          response.request().method() === 'POST');
        await input.press('Enter');
        const response = await responsePromise;
        expect(response.status()).toBe(200);
        const threadId = response.headers()['x-arca-thread-id'];
        expect(threadId).toBeTruthy();
        await expect(owner.getByText('SIMULATED_ASSISTANT_RESPONSE', { exact: true })).toBeVisible();
        await expect.poll(async () => {
          const response = await owner.request.get('/api/assistant/threads/' + threadId);
          expect(response.status()).toBe(200);
          return (await response.json()).messages?.length;
        }).toBe(2);
        expect(await rows(db.from('assistant_threads').select('user_id,actor_user_id,role,institution_id,organization_id,department_id')
          .eq('id', threadId))).toEqual([{
          user_id: profile.id, actor_user_id: profile.id, role,
          institution_id: profile.institution_id, organization_id: profile.organization_id, department_id: profile.department_id,
        }]);
        const threadList = await owner.request.get('/api/assistant/threads');
        expect(threadList.status()).toBe(200);
        const ids = (await threadList.json()).threads.map(thread => thread.id);
        expect(ids).toContain(threadId);
        if (previousThread) {
          expect(ids).not.toContain(previousThread);
          expect((await owner.request.get('/api/assistant/threads/' + previousThread)).status()).toBe(404);
        }
        previousThread = threadId;
      } finally {
        await context.close();
      }
    });
  }
});
