import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-test-'));
Object.assign(process.env, { CRM_SKIP_DOTENV: '1', DATA_DIR: dir, PORT: '4871', DEMO_MODE: '1', AI_PROVIDER: 'offline', LINE_CHANNEL_SECRET: 'line-test', META_APP_SECRET: 'meta-test', META_VERIFY_TOKEN: 'verify-test', TELEGRAM_WEBHOOK_SECRET: 'tg-test', TIKTOK_CLIENT_SECRET: 'tt-test', GOOGLE_LEAD_KEY: 'g-test', TWILIO_AUTH_TOKEN: 'tw-test' });
const base = 'http://localhost:4871';
const D = await import('../server/db.js'), C = await import('../server/services/contacts.js'), A = await import('../server/services/assistant.js'), M = await import('../server/services/marketing.js'), I = await import('../server/services/intel.js'), P = await import('../server/services/privacy.js'), N = await import('../server/services/net.js'), L = await import('../server/services/llm.js'), Ch = await import('../server/services/channels.js');
const { seed, DEMO_PASSWORD } = await import('../server/seed.js'), { createServer } = await import('../server/app.js');
let server; const jar = {};
const call = async (who, p, o = {}) => { const r = await fetch(base + p, { method: o.method || (o.body ? 'POST' : 'GET'), headers: { 'x-crm': '1', ...(o.body ? { 'content-type': 'application/json' } : {}), ...(jar[who] ? { cookie: jar[who] } : {}), ...o.headers }, body: o.body && JSON.stringify(o.body), redirect: 'manual' }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, body: j }; };
const uid = e => D.get('SELECT id FROM users WHERE email=?', `${e}@demo.example`).id;
const until = async f => { for (let i = 0; i < 60; i++) { const v = f(); if (v) return v; await new Promise(r => setTimeout(r, 25)); } assert.fail('timed out'); };

before(async () => {
  await seed(); server = createServer(); await new Promise(r => server.listen(4871, '127.0.0.1', r));
  for (const u of ['executive', 'manager', 'manager2', 'agent', 'agent2', 'agent4', 'broker', 'broker2']) { const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `${u}@demo.example`, password: DEMO_PASSWORD }) }); assert.equal(r.status, 200); jar[u] = r.headers.get('set-cookie').split(';')[0]; }
});
after(() => { server.closeAllConnections(); server.close(); D.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('routing prefers language, then moves on when nobody replies', () => {
  const { id } = C.upsertContact({ channel: 'manual', name: 'Router Test', phone: '0811110001', language: 'zh', inquiry_type: 'invest' });
  assert.equal(C.route(id), uid('agent2'));
  assert.equal(C.escalate(Date.now()), 0, 'not moved before the window ends');
  C.escalate(Date.now() + 6 * 6e4);
  const c = D.get('SELECT * FROM contacts WHERE id=?', id); assert.notEqual(c.owner_id, uid('agent2'));
  const rows = D.all('SELECT status FROM assignments WHERE contact_id=? ORDER BY id', id).map(r => r.status); assert.deepEqual(rows, ['missed', 'waiting']);
  for (let i = 0; i < 8; i++) C.escalate(Date.now() + 6e6);
  assert.equal(D.get('SELECT count(DISTINCT user_id) n FROM assignments WHERE contact_id=?', id).n, 5, 'every agent tried once'); assert.equal(D.get('SELECT count(*) n FROM assignments WHERE contact_id=?', id).n, 5);
});
test('same phone or email on another channel becomes one contact, and three-way matches merge', () => {
  const a = C.upsertContact({ channel: 'manual', name: 'Dup One', phone: '081-222-3333' }), b = C.upsertContact({ channel: 'whatsapp', externalId: 'x1', phone: '+66 81 222 3333' }); assert.equal(a.id, b.id); assert.equal(b.created, false);
  const e = C.upsertContact({ channel: 'manual', name: 'Dup Two', email: 'dup@x.example' }); assert.notEqual(e.id, a.id); C.logConsent(e.id, 'marketing', false, 't'); C.logConsent(a.id, 'marketing', true, 't');
  const m = C.upsertContact({ channel: 'manual', phone: '0812223333', email: 'DUP@x.example' }); assert.equal(m.id, a.id); assert.equal(D.get('SELECT 1 FROM contacts WHERE id=?', e.id), undefined); assert.equal(C.hasConsent(a.id, 'marketing'), false, 'a refusal survives the merge');
});
test('personal data is unreadable in the database file', () => {
  C.upsertContact({ channel: 'manual', name: 'Zebediah Uniquename', email: 'zeb.unique@x.example' }); D.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const raw = fs.readFileSync(path.join(dir, 'crm.db')); assert.equal(raw.includes('Uniquename'), false); assert.equal(raw.includes('zeb.unique'), false);
});
test('roles: each person only reaches their own records', async () => {
  const mine = D.get('SELECT id FROM contacts WHERE owner_id=? AND erased_at IS NULL', uid('agent')).id, theirs = D.get('SELECT id FROM contacts WHERE owner_id=? AND erased_at IS NULL', uid('agent4')).id;
  assert.equal((await call('agent', `/api/contacts/${mine}`)).status, 200); assert.equal((await call('agent', `/api/contacts/${theirs}`)).status, 404); assert.equal((await call('manager', `/api/contacts/${theirs}`)).status, 404); assert.equal((await call('manager2', `/api/contacts/${theirs}`)).status, 200); assert.equal((await call('executive', `/api/contacts/${theirs}`)).status, 200);
  for (const p of ['/api/privacy', '/api/intel', '/api/marketing', '/api/analytics/team', '/api/brokers', '/api/routing']) assert.equal((await call('agent', p)).status, 403, p);
  for (const p of ['/api/privacy', '/api/intel']) assert.equal((await call('manager', p)).status, 403, p);
  for (const p of ['/api/contacts', '/api/units', '/api/deals', '/api/inbox', '/api/dashboard', '/api/knowledge']) assert.equal((await call('broker', p)).status, 403, p);
  assert.equal((await call(null, '/api/contacts')).status, 401); assert.equal((await call('agent', '/api/portal/summary')).status, 403);
  assert.equal((await call('executive', '/api/contacts', { body: {}, headers: { 'x-crm': '0' } })).status, 403, 'CSRF header needed');
  assert.equal((await call('manager', '/api/settings', { method: 'PATCH', body: { retention_days: 30 } })).status, 403);
});
test('every read endpoint answers for an executive', async () => {
  for (const p of ['me', 'dashboard', 'contacts', 'inbox', 'deals', 'tasks', 'projects', 'units', 'knowledge', 'marketing', 'intel', 'analytics/team?days=30', 'analytics/cross?days=30', 'brokers', 'routing', 'integrations', 'privacy', 'notifications', 'adcopy/platforms']) assert.equal((await call('executive', '/api/' + p)).status, 200, p);
});
test('assistant answers from live data and hands over', async () => {
  const a = await A.answer({ text: 'Is there a 2 bedroom at Baan Chaophraya under 9 million?' }); assert.match(a.reply, /Baan Chaophraya A\d+/); assert.equal(a.handoff, null);
  const u = D.get(`SELECT u.* FROM units u JOIN projects p ON p.id=u.project_id WHERE p.name='Baan Chaophraya' AND u.bedrooms=2 AND u.status='available' ORDER BY price`); assert.ok(a.reply.includes(u.code)); D.update('units', u.id, { status: 'sold' });
  assert.ok(!(await A.answer({ text: 'Is there a 2 bedroom at Baan Chaophraya under 9 million?' })).reply.includes(`${u.code}:`), 'sold units disappear at once'); D.update('units', u.id, { status: 'available' });
  assert.match((await A.answer({ text: 'Are pets allowed at Hua Hin Breeze?' })).reply, /not allowed/); assert.match((await A.answer({ text: 'ห้อง 1 ห้องนอน ราคาเท่าไหร่' })).reply, /ห้องว่าง/);
  assert.equal((await A.answer({ text: 'This is terrible, nobody helps me' })).handoff, 'frustrated'); assert.equal((await A.answer({ text: 'I want to book a viewing tomorrow' })).handoff, 'qualified'); assert.equal((await A.answer({ text: 'Do you validate zeppelin licences?' })).handoff, 'question not covered');
  assert.equal(A.grounded('It costs ฿5,000,000', 'price 5000000'), true); assert.equal(A.grounded('It costs ฿4,100,000', 'price 5000000'), false); assert.equal(A.grounded('about 4.1 million', 'price 5000000'), false);
  const r = L.redact('I am Somchai Dee, 081-234-5678, a@b.co', 'Somchai Dee'); assert.ok(!/Somchai|5678|a@b/.test(r));
});
const sign = (k, b, e = 'hex', alg = 'sha256') => crypto.createHmac(alg, k).update(b).digest(e);
const hook = (name, body, headers) => fetch(`${base}/webhooks/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
test('webhooks: signed messages come in once, unsigned ones are refused', async () => {
  const line = JSON.stringify({ events: [{ type: 'message', source: { userId: 'U1' }, message: { type: 'text', id: 'm1', text: 'Hello, price of a studio?' } }] });
  assert.equal((await hook('line', line)).status, 401); assert.equal((await hook('line', line, { 'x-line-signature': 'AAAA' })).status, 401);
  for (let i = 0; i < 2; i++) assert.equal((await hook('line', line, { 'x-line-signature': sign('line-test', line, 'base64') })).status, 200);
  await until(() => D.get(`SELECT 1 FROM messages WHERE channel='line' AND sender='ai' AND id>(SELECT id FROM messages WHERE external_id='m1')`)); assert.equal(D.get(`SELECT count(*) n FROM messages WHERE external_id='m1'`).n, 1);
  const wa = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { contacts: [{ wa_id: '66899990000', profile: { name: 'Wa Person' } }], messages: [{ from: '66899990000', id: 'w1', type: 'text', text: { body: 'I want to reserve a unit' } }] } }] }] });
  assert.equal((await hook('meta', wa, { 'x-hub-signature-256': 'sha256=bad' })).status, 401); assert.equal((await hook('meta', wa, { 'x-hub-signature-256': 'sha256=' + sign('meta-test', wa) })).status, 200);
  await until(() => D.get(`SELECT 1 FROM assignments WHERE status='waiting' AND contact_id=(SELECT contact_id FROM messages WHERE external_id='w1')`));
  const tg = JSON.stringify({ message: { message_id: 5, chat: { id: 77, type: 'private' }, from: { first_name: 'T' }, text: 'hi' } }); assert.equal((await hook('telegram', tg)).status, 401); assert.equal((await hook('telegram', tg, { 'x-telegram-bot-api-secret-token': 'tg-test' })).status, 200);
  const tt = JSON.stringify({ lead_id: 'L9', full_name: 'Tik Lead', phone_number: '+66855550000' }), t = Math.floor(Date.now() / 1000); assert.equal((await hook('tiktok', tt, { 'tiktok-signature': `t=${t - 900},s=${sign('tt-test', `${t - 900}.${tt}`)}` })).status, 401, 'old signature'); assert.equal((await hook('tiktok', tt, { 'tiktok-signature': `t=${t},s=${sign('tt-test', `${t}.${tt}`)}` })).status, 200);
  const g = { lead_id: 'G1', user_column_data: [{ column_id: 'FULL_NAME', string_value: 'Goo' }, { column_id: 'EMAIL', string_value: 'goo@x.example' }] }; assert.equal((await hook('google', JSON.stringify({ ...g, google_key: 'no' }))).status, 401); assert.equal((await hook('google', JSON.stringify({ ...g, google_key: 'g-test' }))).status, 200);
  await until(() => C.findBy('email', 'goo@x.example')); await until(() => C.findBy('phone', '+66855550000')); assert.equal((await call(null, '/webhooks/meta?hub.verify_token=verify-test&hub.challenge=42')).body, 42);
  const form = { From: '+66877770000', SpeechResult: 'How much is a studio' }, sig = sign('tw-test', `${base}/webhooks/voice` + Object.keys(form).sort().map(k => k + form[k]).join(''), 'base64', 'sha1');
  const v = await fetch(base + '/webhooks/voice', { method: 'POST', headers: { 'x-twilio-signature': sig }, body: new URLSearchParams(form) }); assert.equal(v.status, 200); assert.match(await v.text(), /<Gather/);
});
test('website: consent, private chat threads, lead form', async () => {
  const no = await call(null, '/public/visit', { body: { site: 1, path: '/', analytics: false } }); assert.equal(no.body.visitor, undefined, 'nothing stored without consent');
  const v = (await call(null, '/public/visit', { body: { site: 1, path: '/x', project_id: 1, bedrooms: 2, analytics: true, referrer: 'https://www.google.com/' } })).body.visitor;
  assert.equal((await call(null, '/public/recommend?visitor=' + v)).body.length, 3); assert.equal((await call(null, '/public/lead', { body: { visitor: v, name: 'Web Lead', phone: '0866660000' } })).status, 400, 'needs consent');
  assert.equal((await call(null, '/public/lead', { body: { visitor: v, name: 'Web Lead', phone: '0866660000', message: 'secret question', consent: true, marketing: true } })).status, 200);
  const id = C.findBy('phone', '+66866660000'); assert.equal(D.get('SELECT source FROM contacts WHERE id=?', id).source, 'google_seo'); assert.ok(C.hasConsent(id, 'marketing'));
  const other = (await call(null, '/public/lead', { body: { site: 1, name: 'Impostor', phone: '0866660000', consent: true } })).body.visitor; assert.equal(C.findBy('phone', '+66866660000'), id); assert.deepEqual((await call(null, '/public/chat?visitor=' + other)).body, [], 'typing someone else\'s number does not reveal their chat');
});
test('a unit cannot be sold twice; winning creates the right commission', async () => {
  const u = D.get(`SELECT * FROM units WHERE status='available'`), c = D.get('SELECT id FROM contacts WHERE owner_id=? AND erased_at IS NULL', uid('agent')).id, b = D.get('SELECT id FROM brokers ORDER BY id DESC').id; D.run('UPDATE contacts SET broker_id=? WHERE id=?', b, c);
  const mk = async () => (await call('agent', '/api/deals', { body: { contact_id: c, unit_id: u.id, title: 'T' } })).body.id, [x, y] = [await mk(), await mk()]; const mv = (id, stage) => call('agent', `/api/deals/${id}`, { method: 'PATCH', body: { stage } });
  assert.equal((await mv(x, 'reserved')).status, 200); assert.equal((await mv(y, 'won')).status, 400); assert.equal((await mv(x, 'won')).status, 200); const com = D.get('SELECT * FROM commissions WHERE deal_id=?', x); assert.equal(com.amount, Math.round(u.price * com.rate / 100)); assert.equal(D.get('SELECT status FROM units WHERE id=?', u.id).status, 'sold');
  assert.equal((await call('manager', `/api/brokers/commissions/${com.id}`, { method: 'PATCH', body: { status: 'paid' } })).status, 400, 'must be approved first'); assert.equal((await mv(x, 'negotiation')).status, 200); assert.equal(D.get('SELECT status FROM commissions WHERE id=?', com.id).status, 'cancelled'); assert.equal(D.get('SELECT status FROM units WHERE id=?', u.id).status, 'available');
});
test('brokers see only their own business', async () => {
  const s = (await call('broker', '/api/portal/summary')).body, s2 = (await call('broker2', '/api/portal/summary')).body; assert.ok(s.deals.length); assert.equal(s.deals.some(d => s2.deals.some(e => e.id === d.id)), false);
  assert.equal((await call('broker', '/api/portal/leads', { body: { name: 'B Client', phone: '0844440000', consent: true } })).status, 200); assert.equal((await call('broker2', '/api/portal/leads', { body: { name: 'B Client', phone: '+66844440000', consent: true } })).status, 409);
  const f = D.get('SELECT id FROM vault'); assert.match((await call('broker', `/api/portal/vault/${f.id}`)).body, /^%PDF/); D.update('vault', f.id, { shared: 0 }); assert.equal((await call('broker', `/api/portal/vault/${f.id}`)).status, 404); assert.match((await call('broker', '/api/portal/pricelist.csv')).body, /Baan Chaophraya/);
});
test('campaigns skip people without consent, send once, and honour the stop link', async () => {
  const seg = D.insert('segments', { name: 's', rules: '{}', created_at: 1 }), c = D.insert('campaigns', { name: 'c', segment_id: seg, channel: 'email', status: 'running', start_at: 0, created_at: 1 }); for (const l of ['A', 'B']) D.insert('variants', { campaign_id: c, label: l, body: 'Hi {name}', url: 'https://example.com/' });
  const n = await M.runCampaigns(); assert.ok(n > 5); assert.equal(D.get(`SELECT count(*) n FROM sends WHERE campaign_id=?`, c).n, n); while (await M.runCampaigns()); const total = D.get(`SELECT count(*) n FROM sends WHERE campaign_id=?`, c).n; assert.equal(await M.runCampaigns(), 0);
  for (const s of D.all('SELECT * FROM sends WHERE campaign_id=?', c)) assert.ok(C.hasConsent(s.contact_id, 'marketing')); const s = D.get('SELECT * FROM sends WHERE campaign_id=?', c);
  assert.equal(s.status, 'simulated', 'never claims delivery without a mail server'); assert.equal((await call(null, '/t/' + s.token)).status, 302); assert.ok(D.get('SELECT clicked_at FROM sends WHERE id=?', s.id).clicked_at); await fetch(`${base}/u/${s.token}`, { method: 'POST' }); assert.equal(C.hasConsent(s.contact_id, 'marketing'), false); assert.ok(total >= n);
  let b = 0; for (let i = 0; i < 400; i++) b += M.pickVariant([{ id: 1, sent: 200, hits: 10 }, { id: 2, sent: 200, hits: 40 }]).id === 2; assert.ok(b > 380, 'traffic moves to the better version');
});
test('bids move toward the target, within the limit, once a day', () => { const before = M.adStats(7), ch = M.optimizeBids(); assert.ok(ch.length); for (const c of ch) { const a = before.find(x => x.name === c.ad); assert.ok(Math.abs(c.to / c.from - 1) <= .1501); assert.equal(c.to < c.from, a.cpl > a.target_cpl); } assert.equal(M.optimizeBids().length, 0); });
test('market monitor reads pages, notices changes and refuses private addresses', async () => {
  const r = await I.runIntel(); assert.equal(r.filter(x => x.status === 'ok').length, 3); const m = I.marketView().find(c => c.name.startsWith('Riverside')); assert.equal(m.prices[0], 2790000); assert.match(m.changes.join(), /Starting price cut from ฿2,990,000 to ฿2,790,000/); assert.ok(D.get('SELECT 1 FROM insights'));
  for (const u of ['http://127.0.0.1:4871/health', 'http://169.254.169.254/', 'http://[::1]/', 'http://[::ffff:10.0.0.1]/', 'http://localhost:4871/health', 'file:///etc/passwd']) await assert.rejects(N.safeFetch(u), undefined, u);
  assert.equal(I.robotsAllow('User-agent: *\nDisallow: /private\nAllow: /private/ok', '/private/x'), false); assert.equal(I.robotsAllow('User-agent: *\nDisallow: /private\nAllow: /private/ok', '/private/ok'), true); assert.equal(I.robotsAllow('User-agent: bad\nDisallow: /', '/a'), true);
});
test('erasure removes the person and keeps the sale as a number', async () => {
  const d = D.get(`SELECT * FROM deals WHERE stage='won' AND contact_id IS NOT NULL`), id = d.contact_id; fs.writeFileSync(P.recordingPath('t.enc'), 'x'); D.insert('calls', { contact_id: id, token_hash: 'h', recording: 't.enc', created_at: 1 });
  assert.equal((await call('manager', `/api/contacts/${id}/erase`, { body: { confirm: 'ERASE' } })).status, 403); assert.equal((await call('executive', `/api/contacts/${id}/export`)).body.contact.id, id); assert.equal((await call('executive', `/api/contacts/${id}/erase`, { body: { confirm: 'no' } })).status, 400); assert.equal((await call('executive', `/api/contacts/${id}/erase`, { body: { confirm: 'ERASE' } })).status, 200);
  const c = D.get('SELECT * FROM contacts WHERE id=?', id); assert.ok(c.erased_at); for (const k of ['name_enc', 'phone_enc', 'phone_idx', 'email_enc', 'email_idx']) assert.equal(c[k], null); for (const t of ['messages', 'events', 'identities', 'calls', 'visitors', 'consents']) assert.equal(D.get(`SELECT count(*) n FROM ${t} WHERE contact_id=?`, id).n, 0, t); assert.equal(fs.existsSync(P.recordingPath('t.enc')), false); assert.equal(D.get('SELECT value FROM deals WHERE id=?', d.id).value, d.value);
  const old = C.upsertContact({ channel: 'manual', name: 'Old', phone: '0833330000' }).id; D.update('contacts', old, { last_activity_at: Date.now() - 800 * 864e5 }); assert.ok(P.runRetention().contacts >= 1); assert.ok(D.get('SELECT erased_at FROM contacts WHERE id=?', old).erased_at);
});
test('partner API needs a key with the right permission', async () => {
  assert.equal((await call(null, '/api/v1/units')).status, 401); const k = (await call('executive', '/api/integrations/keys', { body: { name: 'k', scopes: ['units:read'] } })).body, h = { authorization: `Bearer ${k.key}` }; assert.ok((await call(null, '/api/v1/units?status=available', { headers: h })).body.data.length); assert.equal((await call(null, '/api/v1/contacts', { headers: h })).status, 403);
  const w = (await call('executive', '/api/integrations/keys', { body: { name: 'w', scopes: ['contacts:write'] } })).body, wh = { authorization: `Bearer ${w.key}` }; assert.equal((await call(null, '/api/v1/contacts', { headers: wh, body: { name: 'Api Lead', phone: '0822220000' } })).status, 400); assert.equal((await call(null, '/api/v1/contacts', { headers: wh, body: { name: 'Api Lead', phone: '0822220000', consent: true } })).status, 201);
  await call('executive', `/api/integrations/keys/${k.id}`, { method: 'DELETE' }); assert.equal((await call(null, '/api/v1/units', { headers: h })).status, 401);
});
test('ad writer respects length, pitch uses viewed homes', async () => { for (const platform of Object.keys(M.PLATFORMS)) for (const language of ['en', 'th']) for (let p = 1; p <= 5; p++) { const r = await M.adCopy({ platform, project_id: p, language }); assert.equal(r.variants.length, 3); for (const v of r.variants) assert.ok(v.checks[0].ok, `${platform} ${p}: ${v.length}`); } const v = D.get('SELECT contact_id FROM visitors WHERE contact_id IS NOT NULL AND analytics=1'); assert.ok((await M.pitch(D.get('SELECT * FROM contacts WHERE id=?', v.contact_id))).text); });
test('projects, units and teams can be added; page context is used in chat', async () => {
  const p = (await call('manager', '/api/projects', { body: { name: 'Zenith Park', site: 1, type: 'Condominium', location: 'Bang Na', description: 'd', facilities: 'pool', completion: 'Q1 2029' } })).body.id; const unit = { project_id: p, code: 'z1', layout: '2 bedroom', bedrooms: 2, bathrooms: 2, size_sqm: 60, floor: 3, price: 5150000 };
  assert.equal((await call('agent', '/api/units', { body: unit })).status, 403); assert.equal((await call('manager', '/api/units', { body: unit })).status, 200); assert.equal((await call('manager', '/api/units', { body: unit })).status, 409); assert.equal((await call('executive', '/api/teams', { body: { name: 'New' } })).status, 200);
  const r = (await A.answer({ text: 'How much is a 2 bedroom here?', projectId: p })).reply; assert.match(r, /Zenith Park Z1/); assert.ok(!/Baan|Ari/.test(r)); const h = await A.answer({ text: 'I want to book a viewing', projectId: p }); assert.equal(h.handoff, 'qualified');
});
test('login locks after repeated failures', async () => { let s; for (let i = 0; i < 9; i++) s = (await call(null, '/api/login', { body: { email: 'manager@demo.example', password: 'wrong' } })).status; assert.equal(s, 429); });
