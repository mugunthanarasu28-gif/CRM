// Checks the LINE connection against a local stand-in. LINE itself is not called.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-line-')), calls = []; let replyStatus = 200;
const api = http.createServer((q, s) => { let b = ''; q.on('data', d => b += d); q.on('end', () => { calls.push({ url: q.url, auth: q.headers.authorization, body: b ? JSON.parse(b) : null }); const st = q.url.endsWith('/reply') ? replyStatus : 200; s.writeHead(st, { 'content-type': 'application/json' }); s.end(JSON.stringify(q.url.includes('/profile/') ? { displayName: 'Nok Line' } : {})); }); });
await new Promise(r => api.listen(0, '127.0.0.1', r));
Object.assign(process.env, { CRM_SKIP_DOTENV: '1', DATA_DIR: dir, PORT: '4873', DEMO_MODE: '1', AI_PROVIDER: 'offline', LINE_CHANNEL_SECRET: 's', LINE_ACCESS_TOKEN: 'tok', LINE_API_BASE: `http://127.0.0.1:${api.address().port}` });
const D = await import('../server/db.js'), { dec } = await import('../server/crypto.js'), { createServer } = await import('../server/app.js'), { startDoor } = await import('../server/line-connect.js'), { sendMessage } = await import('../server/services/channels.js'); await (await import('../server/seed.js')).seed();
const app = createServer(); await new Promise(r => app.listen(4873, '127.0.0.1', r)); const door = await startDoor('http://127.0.0.1:4873'), base = `http://127.0.0.1:${door.address().port}`;
after(() => { for (const s of [app, api, door]) { s.close(); s.closeAllConnections(); } D.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const until = async f => { for (let i = 0; i < 100; i++) { const v = f(); if (v) return v; await new Promise(r => setTimeout(r, 30)); } assert.fail('timed out'); };
const send = (events, secret = 's') => { const body = JSON.stringify({ events }); return fetch(base + '/webhooks/line', { method: 'POST', headers: { 'x-line-signature': crypto.createHmac('sha256', secret).update(body).digest('base64') }, body }); };
const ev = (id, message, source = {}) => ({ type: 'message', mode: 'active', replyToken: `r-${id}`, source: { type: 'user', userId: 'Unok', ...source }, message: { id, ...message } });
const out = kind => calls.filter(c => c.url.endsWith(kind));
const msg = id => D.get('SELECT * FROM messages WHERE external_id=?', id);

test('the public door passes signed LINE messages and nothing else', async () => {
  for (const p of ['/', '/login', '/api/me', '/site/1', '/webhooks/meta', '/webhooks/line?x=1', '/webhooks/line/../../api/me']) assert.equal((await fetch(base + p, { method: p.includes('api') ? 'GET' : 'POST', headers: { 'x-line-signature': 'x' } })).status, 404, p);
  assert.equal((await fetch(base + '/webhooks/line')).status, 404); assert.equal((await fetch(base + '/webhooks/line', { method: 'POST', body: '{}' })).status, 404);
  assert.equal((await send([], 'wrong')).status, 401); assert.equal((await send([])).status, 200, 'LINE\'s Verify button');
});
test('a new customer gets their LINE name and a free reply', async () => {
  assert.equal((await send([ev('a1', { type: 'text', text: 'How much is a 2 bedroom at The Ari Garden?' })])).status, 200);
  const [c] = await until(() => out('/reply').length && out('/reply')); assert.equal(c.body.replyToken, 'r-a1'); assert.match(c.body.messages[0].text, /Ari Garden/); assert.equal(c.auth, 'Bearer tok'); assert.equal(out('/push').length, 0);
  const m = await until(() => D.get(`SELECT * FROM messages WHERE contact_id=? AND sender='ai'`, msg('a1').contact_id)); assert.equal(m.status, 'sent'); assert.equal(dec(D.get('SELECT name_enc FROM contacts WHERE id=?', m.contact_id).name_enc), 'Nok Line');
});
test('an expired reply token falls back to a push; other failures do not send twice', async () => {
  replyStatus = 400; await send([ev('a2', { type: 'text', text: 'And a studio?' })]); const [p] = await until(() => out('/push').length && out('/push')); assert.equal(p.body.to, 'Unok');
  replyStatus = 500; const n = out('/push').length; await send([ev('a3', { type: 'text', text: 'And a 1 bedroom?' })]); await until(() => D.get(`SELECT 1 FROM messages WHERE contact_id=? AND status='failed'`, msg('a1').contact_id)); assert.equal(out('/push').length, n); replyStatus = 200;
});
test('a photo reaches a person; stickers and group chats are left alone', async () => {
  await send([ev('s1', { type: 'sticker' }), ev('g1', { type: 'text', text: 'hi' }, { type: 'group', groupId: 'G' }), ev('p1', { type: 'image' })]);
  const m = await until(() => msg('p1')); assert.match(dec(m.body_enc), /Photo sent in LINE/); await until(() => D.get(`SELECT 1 FROM assignments WHERE contact_id=? AND status='waiting'`, m.contact_id)); assert.ok(!msg('s1') && !msg('g1'));
  assert.equal(out('/profile/Unok').length, 1, 'the name is looked up once');
});
test('an agent reply is delivered as a push', async () => { const n = out('/push').length, r = await sendMessage({ contactId: msg('a1').contact_id, channel: 'line', body: 'Hello from the team', sender: 'agent' }); assert.equal(r.status, 'sent'); assert.equal(out('/push').length, n + 1); });
