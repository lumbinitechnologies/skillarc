import { createServer } from 'node:http';
import { simulate } from './simulation.mjs';
import { randomUUID } from 'node:crypto';
import { assistantSimulation } from './assistant-simulator.mjs';

// Process memory only. Never relay a message or log its contents.
let rejectedFirstOfficeInvite = false
const endpoint = 'http://127.0.0.1:38524';
const key = process.env.RESEND_API_KEY;
if (!key?.startsWith('re_fixture_') || process.env.RESEND_BASE_URL !== endpoint ||
    process.env.NEXT_PUBLIC_SUPABASE_URL !== 'http://127.0.0.1:58521')
  throw new Error('Mail capture requires the disposable website runner');

const inbox = new Map();
createServer(async (req, res) => {
  const send = (status, value) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
  };
  if (req.url === '/health') return send(200, {});
  try {
    if (req.url.startsWith('/assistant/')) return await assistantSimulation(req, res, send);
    if (req.url.startsWith('/simulation/')) return await simulate(req,send);
    if (req.headers.authorization !== 'Bearer ' + key) return send(403, {});
    const url = new URL(req.url, endpoint);
    if (req.method === 'GET' && url.pathname === '/inbox')
      return send(200, inbox.get(url.searchParams.get('to')) ?? []);
    if (req.method !== 'POST' || url.pathname !== '/emails') return send(404, {});
    let body = '';
    for await (const part of req) {
      body += part;
      if (body.length > 262144) return send(413, {});
    }
    const { to, subject, text, html } = JSON.parse(body);
    const recipients = [to].flat();
    if (recipients.some(email => typeof email !== 'string' || !/^[^@\s]+@[^@\s]+\.invalid$/i.test(email)))
      return send(400, {});
    if (!rejectedFirstOfficeInvite && recipients.includes('registry-outage@skillarc-fixtures.invalid')) {
      rejectedFirstOfficeInvite = true;
      return send(422, { name: 'validation_error', message: 'Simulated local delivery failure.' });
    }
    for (const email of recipients) {
      const messages = inbox.get(email) ?? [];
      messages.push({ subject, text, html });
      inbox.set(email, messages);
    }
    send(200, { id: randomUUID() });
  } catch {
    send(400, {});
  }
}).listen(38524, '127.0.0.1');
