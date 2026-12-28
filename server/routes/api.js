import express, { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { all, get, insert, run, update, tx, setting, setSetting, settings, audit } from '../db.js';
import { config, DATA_DIR } from '../config.js';
import { dec, enc, encryptBuf, decryptBuf, hashPassword, checkPassword, sha, token } from '../crypto.js';
import { requireUser, need, can, scope, publicUser, login, logout, HttpError, bad } from '../auth.js';
import * as C from '../services/contacts.js';
import * as M from '../services/marketing.js';
import * as A from '../services/analytics.js';
import * as P from '../services/privacy.js';
import * as I from '../services/intel.js';
import { sendMessage, channelStatus, receive, canReply } from '../services/channels.js';
import { moveDeal, tierFor } from '../services/deals.js';
import { notify, vapidKeys, HOOK_EVENTS, broadcast } from '../services/realtime.js';
import { aiStatus } from '../services/llm.js';
import { searchKnowledge, baht } from '../services/assistant.js';

export const api = Router();
const str = (v, label, max = 500) => { const s = String(v ?? '').trim(); if (!s) throw bad(`${label} is required.`); if (s.length > max) throw bad(`${label} is too long.`); return s; };
const num = (v, label, min = 0, max = 1e12) => { const n = Number(v); if (v === '' || v == null || !Number.isFinite(n) || n < min || n > max) throw bad(`${label} must be a number from ${min} to ${max}.`); return n; };
const pick = (v, list, label) => { if (!list.includes(v)) throw bad(`${label} is not valid.`); return v; };
const picks = (v, list, label) => { if (!Array.isArray(v) || v.some(x => !list.includes(x))) throw bad(`${label} is not valid.`); return v; };
const row = (table, id, cols = '*') => get(`SELECT ${cols} FROM ${table} WHERE id=?`, Number(id)) || (() => { throw new HttpError(404, 'Not found.'); })();
const optional = (table, id) => (id ? row(table, id).id : null);
function mine(u, table, id, col) {
  const [s, a] = scope(u, `t.${col}`); const r = get(`SELECT t.* FROM ${table} t WHERE t.id=? AND ${s}`, Number(id), ...a);
  if (!r) throw new HttpError(404, 'Not found, or it belongs to someone else.'); return r;
}
const contactOf = (u, id) => { const c = mine(u, 'contacts', id, 'owner_id'); if (c.erased_at) throw new HttpError(410, 'This contact was erased.'); return c; };
const names = () => new Map(all('SELECT id,name FROM users').map(u => [u.id, u.name]));

/* ---------- session ---------- */
api.post('/login', async (req, res) => res.json(await login(req, res)));
api.get('/public-config', (_q, res) => res.json({ demo: config.demo ? all(`SELECT name,email,role FROM users WHERE active=1 ORDER BY CASE role WHEN 'executive' THEN 0 WHEN 'manager' THEN 1 WHEN 'agent' THEN 2 ELSE 3 END, id`).filter((u, i, l) => l.findIndex(x => x.role === u.role) === i).map(u => ({ ...u, password: setting('demo_password') })).filter(u => u.password) : [] }));
api.use(requireUser);
api.post('/logout', (req, res) => { logout(req, res); res.json({}); });
api.get('/me', (req, res) => res.json({ ...publicUser(req.user), ai: { engine: aiStatus.engine, model: aiStatus.model, lastError: aiStatus.lastError }, iceServers: config.iceServers, sla: setting('sla_minutes'), vapid: vapidKeys().publicKey, channels: C.CHANNELS, languages: C.LANGUAGES, inquiries: C.INQUIRIES, stages: A.STAGES }));
api.post('/me/password', async (req, res) => {
  if (!await checkPassword(String(req.body.current || ''), req.user.pass_hash)) throw bad('The current password is not right.');
  const p = str(req.body.next, 'New password', 200); if (p.length < 10) throw bad('Use at least 10 characters.');
  run('UPDATE users SET pass_hash=? WHERE id=?', await hashPassword(p), req.user.id); run('DELETE FROM sessions WHERE user_id=? AND token_hash!=?', req.user.id, req.user.tokenHash); audit(req.user.id, 'password_change', 'user', req.user.id); res.json({});
});
api.post('/me/available', (req, res) => { update('users', req.user.id, { available: req.body.available ? 1 : 0 }); if (req.body.available) C.escalate(); res.json({}); });
api.post('/me/push', (req, res) => { const s = req.body; if (!/^https:\/\//.test(s?.endpoint || '')) throw bad('Bad subscription.'); run('INSERT INTO push_subs VALUES(?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, sub=excluded.sub', s.endpoint, req.user.id, JSON.stringify(s)); res.json({}); });
api.get('/notifications', (req, res) => res.json(all('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 40', req.user.id)));
api.post('/notifications/read', (req, res) => { run('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL', Date.now(), req.user.id); res.json({}); });

/* ---------- broker portal: a broker only ever reaches these ---------- */
const portal = Router(); api.use('/portal', need('portal'), portal);
portal.use((req, _s, next) => { req.broker = get(`SELECT * FROM brokers WHERE id=? AND status='active'`, req.user.broker_id); next(req.broker ? undefined : new HttpError(403, 'This broker account is paused.')); });
portal.get('/summary', (req, res) => {
  const b = req.broker.id, totals = Object.fromEntries(all('SELECT status, sum(amount) n FROM commissions WHERE broker_id=? GROUP BY status', b).map(r => [r.status, r.n]));
  res.json({ broker: { name: req.broker.name, type: req.broker.type }, ...tierFor(b), tiers: all('SELECT * FROM commission_tiers ORDER BY min_sales'), totals,
    commissions: all(`SELECT c.id,c.tier,c.rate,c.amount,c.status,c.updated_at,d.value,u.code,p.name project FROM commissions c JOIN deals d ON d.id=c.deal_id LEFT JOIN units u ON u.id=d.unit_id LEFT JOIN projects p ON p.id=u.project_id WHERE c.broker_id=? ORDER BY c.id DESC`, b),
    deals: all(`SELECT d.id,d.stage,d.value,d.updated_at,c.name_enc,u.code,p.name project FROM deals d LEFT JOIN contacts c ON c.id=d.contact_id LEFT JOIN units u ON u.id=d.unit_id LEFT JOIN projects p ON p.id=u.project_id WHERE d.broker_id=? ORDER BY d.updated_at DESC`, b).map(({ name_enc, ...d }) => ({ ...d, client: dec(name_enc) || 'Client' })) });
});
portal.post('/leads', (req, res) => {
  const phone = C.normPhone(req.body.phone), email = C.normEmail(req.body.email), name = str(req.body.name, 'Client name', 120);
  if (!phone && !email) throw bad('Enter a valid phone number or email.');
  if (!req.body.consent) throw bad('Confirm that your client agreed to share their details.');
  const dup = [['phone', phone], ['email', email]].some(([k, v]) => v && C.findBy(k, v));
  if (dup) { audit(req.user.id, 'broker_duplicate', 'broker', req.broker.id); throw new HttpError(409, 'This client is already registered with us. Contact your partner manager if you think that is wrong.'); }
  const { id } = C.upsertContact({ channel: 'broker', name, phone, email, language: req.body.language, inquiry_type: 'buy', broker_id: req.broker.id });
  C.logConsent(id, 'service', true, `broker ${req.broker.id}`);
  const now = Date.now();
  insert('deals', { contact_id: id, title: `Referral from ${req.broker.name}`, stage: 'new', broker_id: req.broker.id, source: 'broker', created_at: now, updated_at: now });
  if (req.body.note) C.addEvent(id, 'note', String(req.body.note).slice(0, 1000));
  C.route(id, 'Broker referral'); res.json({});
});
const vaultList = shared => all(`SELECT v.id,v.kind,v.title,v.filename,v.size,v.version,v.shared,v.created_at,p.name project FROM vault v LEFT JOIN projects p ON p.id=v.project_id ${shared ? 'WHERE v.shared=1' : ''} ORDER BY p.name,v.kind`);
const sendFile = (req, res, f) => { audit(req.user.id, 'download', 'vault', f.id); res.set({ 'content-type': f.mime, 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.filename)}` }).send(decryptBuf(fs.readFileSync(path.join(DATA_DIR, 'vault', f.path)))); };
const cell = v => { let s = String(v ?? ''); if (/^[=+\-@\t]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
const priceList = (req, res) => { audit(req.user.id, 'download', 'pricelist'); res.set({ 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="price-list-${new Date().toISOString().slice(0, 10)}.csv"` }).send('\uFEFF' + [['Project', 'Unit', 'Layout', 'Bedrooms', 'Size sqm', 'Floor', 'Price THB', 'Status'], ...all('SELECT p.name,u.code,u.layout,u.bedrooms,u.size_sqm,u.floor,u.price,u.status FROM units u JOIN projects p ON p.id=u.project_id ORDER BY p.name,u.code').map(Object.values)].map(r => r.map(cell).join(',')).join('\r\n')); };
portal.get('/vault', (_q, res) => res.json(vaultList(true)));
portal.get('/vault/:id', (req, res) => { const f = row('vault', req.params.id); if (!f.shared) throw new HttpError(404, 'Not found.'); sendFile(req, res, f); });
portal.get('/pricelist.csv', priceList);
api.use((req, _s, next) => next(req.user.role === 'broker' ? new HttpError(403, 'Not available to partners.') : undefined));

/* ---------- dashboard ---------- */
api.get('/dashboard', (req, res) => res.json({ ...A.dashboard(req.user, 30), tasks: all('SELECT * FROM tasks WHERE user_id=? AND done_at IS NULL ORDER BY due_at LIMIT 6', req.user.id),
  hot: contactList(req.user, `AND c.score>=60 AND NOT EXISTS(SELECT 1 FROM deals d WHERE d.contact_id=c.id AND d.closed_at IS NOT NULL) ORDER BY c.score DESC, c.last_activity_at DESC LIMIT 6`), insights: can(req.user, 'intel') ? all('SELECT * FROM insights ORDER BY id DESC LIMIT 3') : [] }));

/* ---------- contacts ---------- */
function contactList(u, tail, args = []) {
  const [s, a] = scope(u, 'c.owner_id'), n = names();
  return all(`SELECT c.*, (SELECT respond_by FROM assignments x WHERE x.contact_id=c.id AND x.status='waiting' ORDER BY id DESC LIMIT 1) respond_by FROM contacts c WHERE ${s} AND c.erased_at IS NULL ${tail}`, ...a, ...args).map(c => ({ ...C.view(c), owner: n.get(c.owner_id) }));
}
api.get('/contacts', (req, res) => {
  const w = [], a = []; for (const k of ['source', 'language', 'inquiry_type']) if (req.query[k]) { w.push(`AND c.${k}=?`); a.push(String(req.query[k])); }
  let l = contactList(req.user, `${w.join(' ')} ORDER BY c.last_activity_at DESC`, a);
  const q = String(req.query.q || '').toLowerCase().trim(), d = q.replace(/\D/g, '').replace(/^0/, '');
  if (q) l = l.filter(c => c.name.toLowerCase().includes(q) || c.email?.includes(q) || (d.length > 3 && c.phone?.includes(d)));
  res.json({ total: l.length, rows: l.slice(0, 300) });
});
api.post('/contacts', (req, res) => {
  const b = req.body; if (!C.normPhone(b.phone) && !C.normEmail(b.email)) throw bad('Enter a valid phone number or email.');
  const r = C.upsertContact({ channel: 'manual', name: str(b.name, 'Name', 120), phone: b.phone, email: b.email, language: b.language, inquiry_type: b.inquiry_type });
  if (r.created) { C.logConsent(r.id, 'service', !!b.consent, `entered by ${req.user.id}`); if (b.marketing) C.logConsent(r.id, 'marketing', true, `entered by ${req.user.id}`); if (req.user.role === 'agent') { update('contacts', r.id, { owner_id: req.user.id }); C.addEvent(r.id, 'assigned', `Added by ${req.user.name}`, req.user.id); } else C.route(r.id, 'New lead'); }
  else { const [s, a] = scope(req.user, 'owner_id'); if (!get(`SELECT 1 FROM contacts WHERE id=? AND ${s}`, r.id, ...a)) throw new HttpError(409, 'This person already exists and belongs to a colleague. Ask your manager to reassign them.'); }
  res.json(r);
});
api.get('/contacts/:id', (req, res) => {
  const c = contactOf(req.user, req.params.id), id = c.id, n = names();
  const T = (rows, f) => rows.map(r => ({ at: r.created_at, ...f(r) }));
  const calls = all('SELECT * FROM calls WHERE contact_id=?', id);
  const timeline = [
    ...T(all('SELECT * FROM messages WHERE contact_id=? ORDER BY id DESC LIMIT 200', id), m => ({ kind: 'message', id: m.id, channel: m.channel, direction: m.direction, sender: m.sender, who: n.get(m.user_id), text: dec(m.body_enc), status: m.status, error: m.error, sources: m.sources && JSON.parse(m.sources) })),
    ...T(all('SELECT * FROM events WHERE contact_id=? ORDER BY id DESC LIMIT 200', id), e => ({ kind: e.type, id: e.id, text: dec(e.body_enc), who: n.get(e.user_id) })),
    ...T(calls, k => ({ kind: 'call', id: k.id, direction: k.direction, who: n.get(k.user_id), status: k.status, duration: k.duration, recorded: !!k.recording })),
    ...T(all('SELECT p.*, j.name project FROM page_views p JOIN visitors v ON v.id=p.visitor_id LEFT JOIN projects j ON j.id=p.project_id WHERE v.contact_id=? ORDER BY p.id DESC LIMIT 60', id), p => ({ kind: 'visit', id: p.id, text: `Viewed ${p.project || p.path}`, seconds: p.seconds })),
  ].sort((a, b) => b.at - a.at || b.id - a.id);
  audit(req.user.id, 'view', 'contact', id);
  res.json({ ...C.view(c), owner: n.get(c.owner_id), broker: c.broker_id ? get('SELECT name FROM brokers WHERE id=?', c.broker_id)?.name : null, channels: all('SELECT DISTINCT channel FROM identities WHERE contact_id=?', id).map(r => r.channel), timeline,
    reply_channels: [...new Set([...all(`SELECT channel FROM messages WHERE contact_id=? ORDER BY direction='in' DESC, id DESC`, id).map(r => r.channel), ...all('SELECT channel FROM identities WHERE contact_id=?', id).map(r => r.channel), ...(c.phone_enc ? ['whatsapp'] : []), ...(c.email_enc ? ['email'] : [])])].filter(canReply),
    assignment: get(`SELECT * FROM assignments WHERE contact_id=? AND status='waiting' ORDER BY id DESC`, id) || null, deals: all('SELECT d.*, u.code FROM deals d LEFT JOIN units u ON u.id=d.unit_id WHERE d.contact_id=? ORDER BY d.id DESC', id), tasks: all('SELECT * FROM tasks WHERE contact_id=? ORDER BY done_at IS NOT NULL, due_at', id), consents: all('SELECT * FROM consents WHERE contact_id=? ORDER BY id DESC', id) });
});
api.patch('/contacts/:id', (req, res) => {
  const c = contactOf(req.user, req.params.id), b = req.body, f = {};
  if ('name' in b) f.name_enc = enc(str(b.name, 'Name', 120));
  for (const [k, norm] of [['phone', C.normPhone], ['email', C.normEmail]]) if (k in b) {
    const v = b[k] ? norm(b[k]) : null; if (b[k] && !v) throw bad(`That ${k} is not valid.`);
    const other = v && C.findBy(k, v); if (other && other !== c.id) throw new HttpError(409, `Another contact already has this ${k}.`);
    Object.assign(f, { [`${k}_enc`]: enc(v), [`${k}_idx`]: C.index(v) });
  }
  if ('language' in b) f.language = pick(b.language, C.LANGUAGES, 'Language');
  if ('inquiry_type' in b) f.inquiry_type = pick(b.inquiry_type, C.INQUIRIES, 'Inquiry type');
  if ('mode' in b) { f.mode = pick(b.mode, ['ai', 'human'], 'Mode'); if (b.mode === 'ai') run(`UPDATE assignments SET status='responded', responded_at=? WHERE contact_id=? AND status='waiting'`, Date.now(), c.id); C.addEvent(c.id, 'handoff', b.mode === 'ai' ? 'Handed back to the assistant' : 'Taken over from the assistant', req.user.id); }
  update('contacts', c.id, f); audit(req.user.id, 'update', 'contact', c.id, { fields: Object.keys(b) }); broadcast({ type: 'refresh', what: 'contacts' }); res.json({});
});
api.post('/contacts/:id/messages', async (req, res) => {
  const c = contactOf(req.user, req.params.id), body = str(req.body.body, 'Message', 4000); if (!canReply(req.body.channel)) throw bad('Choose a channel that can receive replies.');
  if (c.mode === 'ai') update('contacts', c.id, { mode: 'human' });
  const r = await sendMessage({ contactId: c.id, channel: req.body.channel, body, sender: 'agent', userId: req.user.id });
  if (r.status !== 'failed') C.markResponded(c.id, req.user.id);
  res.json(r);
});
api.post('/contacts/:id/notes', (req, res) => { const c = contactOf(req.user, req.params.id); C.addEvent(c.id, 'note', str(req.body.text, 'Note', 2000), req.user.id); C.touch(c.id); res.json({}); });
api.post('/contacts/:id/consent', (req, res) => { const c = contactOf(req.user, req.params.id); C.logConsent(c.id, pick(req.body.purpose, ['service', 'marketing', 'analytics', 'recording'], 'Purpose'), !!req.body.granted, `recorded by ${req.user.id}`); audit(req.user.id, 'consent', 'contact', c.id, { purpose: req.body.purpose, granted: !!req.body.granted }); res.json({}); });
api.post('/contacts/:id/assign', need('routing'), (req, res) => { const c = contactOf(req.user, req.params.id), u = row('users', req.body.user_id); if (u.role !== 'agent' || !u.active) throw bad('Choose an active sales agent.'); C.assign(c.id, u.id, `Assigned by ${req.user.name}`, 1, req.user.id); res.json({}); });
api.post('/contacts/:id/merge', need('routing'), (req, res) => { const a = contactOf(req.user, req.params.id), b = contactOf(req.user, req.body.from); res.json({ id: C.mergeContacts(a.id, b.id, req.user.id) }); });
api.get('/contacts/:id/pitch', async (req, res) => res.json(await M.pitch(contactOf(req.user, req.params.id))));
api.get('/contacts/:id/export', need('privacy'), (req, res) => { audit(req.user.id, 'export', 'contact', req.params.id); const d = P.exportContact(Number(req.params.id)); if (!d) throw new HttpError(404, 'Not found.'); res.set('content-disposition', `attachment; filename="contact-${Number(req.params.id)}.json"`).json(d); });
api.post('/contacts/:id/erase', need('privacy'), (req, res) => { if (req.body.confirm !== 'ERASE') throw bad('Type ERASE to confirm.'); if (!P.eraseContact(Number(req.params.id), req.user.id, 'customer request')) throw new HttpError(404, 'Not found or already erased.'); res.json({}); });
api.get('/inbox', (req, res) => {
  const last = new Map(all('SELECT m.* FROM messages m JOIN (SELECT max(id) id FROM messages GROUP BY contact_id) x ON x.id=m.id').map(m => [m.contact_id, m]));
  res.json(contactList(req.user, 'ORDER BY c.last_activity_at DESC').filter(c => last.has(c.id)).slice(0, 150).map(c => { const m = last.get(c.id); return { ...c, last: { text: dec(m.body_enc).slice(0, 120), at: m.created_at, direction: m.direction, channel: m.channel, sender: m.sender } }; }));
});

/* ---------- deals, tasks, units ---------- */
api.get('/deals', (req, res) => { const [s, a] = scope(req.user, 'd.owner_id'), n = names(); res.json(all(`SELECT d.*, c.name_enc, u.code, p.name project, b.name broker FROM deals d LEFT JOIN contacts c ON c.id=d.contact_id LEFT JOIN units u ON u.id=d.unit_id LEFT JOIN projects p ON p.id=u.project_id LEFT JOIN brokers b ON b.id=d.broker_id WHERE ${s} AND (d.closed_at IS NULL OR d.closed_at>?) ORDER BY d.updated_at DESC`, ...a, Date.now() - 90 * 864e5).map(({ name_enc, ...d }) => ({ ...d, contact: dec(name_enc) || (d.contact_id ? `Visitor ${d.contact_id}` : 'Erased customer'), owner: n.get(d.owner_id) }))); });
const unitValue = b => (b.unit_id ? row('units', b.unit_id).price : 0);
api.post('/deals', (req, res) => {
  const c = contactOf(req.user, req.body.contact_id), now = Date.now(), unit_id = optional('units', req.body.unit_id);
  const id = insert('deals', { contact_id: c.id, unit_id, title: str(req.body.title, 'Title', 150), stage: 'new', value: req.body.value ? num(req.body.value, 'Value') : unitValue(req.body), owner_id: c.owner_id || (req.user.role === 'agent' ? req.user.id : null), broker_id: c.broker_id, source: c.source, ad_id: c.ad_id, created_at: now, updated_at: now });
  C.addEvent(c.id, 'deal', `Deal opened: ${req.body.title}`, req.user.id); audit(req.user.id, 'create', 'deal', id); broadcast({ type: 'refresh', what: 'deals' }); res.json({ id });
});
api.patch('/deals/:id', (req, res) => {
  const d = mine(req.user, 'deals', req.params.id, 'owner_id'), b = req.body, f = {};
  if ('unit_id' in b && Number(b.unit_id || 0) !== (d.unit_id || 0)) { if (['reserved', 'won'].includes(d.stage)) throw bad('Move the deal out of Reserved or Won before changing its unit.'); f.unit_id = optional('units', b.unit_id); if (f.unit_id && !b.value) f.value = unitValue(b); }
  if (b.title) f.title = str(b.title, 'Title', 150);
  if (b.value) { if (d.stage === 'won') throw bad('A won deal keeps its value.'); f.value = num(b.value, 'Value'); }
  if (Object.keys(f).length) update('deals', d.id, { ...f, updated_at: Date.now() });
  if (b.stage) moveDeal(d.id, b.stage, req.user.id); else broadcast({ type: 'refresh', what: 'deals' });
  res.json({});
});
api.get('/tasks', (req, res) => { const [s, a] = scope(req.user, 't.user_id'), n = names(); res.json(all(`SELECT t.*, c.name_enc FROM tasks t LEFT JOIN contacts c ON c.id=t.contact_id WHERE ${s} AND (t.done_at IS NULL OR t.done_at>?) ORDER BY t.done_at IS NOT NULL, t.due_at LIMIT 300`, ...a, Date.now() - 7 * 864e5).map(({ name_enc, ...t }) => ({ ...t, contact: dec(name_enc), user: n.get(t.user_id) }))); });
api.post('/tasks', (req, res) => {
  const b = req.body, contact_id = b.contact_id ? contactOf(req.user, b.contact_id).id : null; let user_id = req.user.id;
  if (b.user_id && +b.user_id !== req.user.id) { if (!can(req.user, 'routing')) throw new HttpError(403, 'Only managers can give tasks to others.'); user_id = row('users', b.user_id).id; }
  const due_at = num(b.due_at, 'Due date', 1); const id = insert('tasks', { contact_id, user_id, title: str(b.title, 'Task', 200), due_at, created_at: Date.now() });
  if (user_id !== req.user.id) notify(user_id, 'New task for you', 'A manager gave you a task.', '/tasks'); res.json({ id });
});
api.patch('/tasks/:id', (req, res) => { const t = mine(req.user, 'tasks', req.params.id, 'user_id'), f = {}; if ('done' in req.body) f.done_at = req.body.done ? Date.now() : null; if (req.body.due_at) Object.assign(f, { due_at: num(req.body.due_at, 'Due date', 1), reminded: 0 }); if (req.body.title) f.title = str(req.body.title, 'Task', 200); update('tasks', t.id, f); res.json({}); });
api.get('/projects', (_q, res) => res.json(all(`SELECT p.*, count(u.id) units, sum(u.status='available') available, min(CASE WHEN u.status='available' THEN u.price END) from_price FROM projects p LEFT JOIN units u ON u.project_id=p.id GROUP BY p.id ORDER BY p.name`)));
const projectRow = b => ({ name: str(b.name, 'Name', 120), site: +b.site === 2 ? 2 : 1, type: str(b.type, 'Type', 80), location: str(b.location, 'Location', 150), description: str(b.description, 'Description', 1500), facilities: str(b.facilities, 'Facilities', 800), completion: str(b.completion, 'Completion', 60) });
api.post('/projects', need('units.edit'), (req, res) => { const id = insert('projects', { ...projectRow(req.body), hue: Math.floor(Math.random() * 360) }); audit(req.user.id, 'create', 'project', id); res.json({ id }); });
api.post('/units', need('units.edit'), (req, res) => { const b = req.body, project_id = row('projects', b.project_id).id, code = str(b.code, 'Unit code', 20).toUpperCase(); if (get('SELECT 1 FROM units WHERE project_id=? AND code=?', project_id, code)) throw new HttpError(409, 'This project already has that unit code.'); const id = insert('units', { project_id, code, layout: str(b.layout, 'Layout', 60), bedrooms: num(b.bedrooms, 'Bedrooms', 0, 20), bathrooms: num(b.bathrooms, 'Bathrooms', 0, 20), size_sqm: num(b.size_sqm, 'Size', 1, 1e5), floor: b.floor === '' || b.floor == null ? null : num(b.floor, 'Floor', -5, 200), price: Math.round(num(b.price, 'Price', 1)) }); audit(req.user.id, 'create', 'unit', id); res.json({ id }); });
api.post('/teams', need('users'), (req, res) => { const name = str(req.body.name, 'Team name', 80); if (get('SELECT 1 FROM teams WHERE name=?', name)) throw new HttpError(409, 'That team already exists.'); res.json({ id: insert('teams', { name }) }); });
api.get('/units', (req, res) => res.json(all(`SELECT u.*, p.name project FROM units u JOIN projects p ON p.id=u.project_id ${req.query.project ? 'WHERE p.id=?' : ''} ORDER BY p.name,u.code`, ...(req.query.project ? [+req.query.project] : []))));
api.patch('/units/:id', need('units.edit'), (req, res) => {
  const u = row('units', req.params.id), f = {}; if ('price' in req.body) f.price = num(req.body.price, 'Price', 1);
  if ('status' in req.body) { if (get(`SELECT 1 FROM deals WHERE unit_id=? AND stage IN('reserved','won')`, u.id)) throw bad('This unit is held by a deal. Change the deal instead.'); f.status = pick(req.body.status, ['available', 'reserved', 'sold'], 'Status'); }
  update('units', u.id, f); audit(req.user.id, 'update', 'unit', u.id, f); res.json({});
});
api.get('/knowledge', (_q, res) => res.json(all('SELECT k.*, p.name project FROM knowledge k LEFT JOIN projects p ON p.id=k.project_id ORDER BY p.name,k.title')));
api.post('/knowledge', need('units.edit'), (req, res) => { const d = { project_id: optional('projects', req.body.project_id), title: str(req.body.title, 'Title', 150), body: str(req.body.body, 'Text', 4000), updated_at: Date.now() }; if (req.body.id) { update('knowledge', row('knowledge', req.body.id).id, d); res.json({ id: +req.body.id }); } else res.json({ id: insert('knowledge', d) }); });
api.delete('/knowledge/:id', need('units.edit'), (req, res) => { run('DELETE FROM knowledge WHERE id=?', +req.params.id); audit(req.user.id, 'delete', 'knowledge', req.params.id); res.json({}); });
api.get('/knowledge/search', (req, res) => res.json(searchKnowledge(String(req.query.q || ''))));

/* ---------- calls ---------- */
api.post('/calls', (req, res) => { const c = contactOf(req.user, req.body.contact_id), t = token(18); const id = insert('calls', { contact_id: c.id, user_id: req.user.id, token_hash: sha(t), created_at: Date.now() }); audit(req.user.id, 'call', 'contact', c.id); res.json({ id, link: `${config.publicUrl}/call/${t}` }); });
const callOf = (u, id) => { const k = row('calls', id); contactOf(u, k.contact_id); return k; };
api.put('/calls/:id/recording', express.raw({ type: () => true, limit: '200mb' }), (req, res) => {
  const k = row('calls', req.params.id); if (k.user_id !== req.user.id || !k.consented_at || k.recording) throw new HttpError(403, 'This recording cannot be saved.');
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw bad('The recording is empty.');
  const f = `${k.id}-${crypto.randomUUID()}.enc`; fs.writeFileSync(P.recordingPath(f), encryptBuf(req.body)); update('calls', k.id, { recording: f }); audit(req.user.id, 'record', 'call', k.id); broadcast({ type: 'refresh', what: 'messages', contactId: k.contact_id }); res.json({});
});
api.get('/calls/:id/recording', (req, res) => { const k = callOf(req.user, req.params.id); if (!k.recording) throw new HttpError(404, 'There is no recording.'); audit(req.user.id, 'listen', 'call', k.id); res.set({ 'content-type': 'audio/webm', 'cache-control': 'no-store' }).send(decryptBuf(fs.readFileSync(P.recordingPath(k.recording)))); });

/* ---------- marketing ---------- */
api.get('/adcopy/platforms', (_q, res) => res.json(M.PLATFORMS));
api.post('/adcopy', need('adcopy'), async (req, res) => { const b = req.body; pick(b.platform, Object.keys(M.PLATFORMS), 'Platform'); row('projects', b.project_id); res.json(await M.adCopy({ platform: b.platform, project_id: +b.project_id, language: b.language === 'th' ? 'th' : 'en', tone: String(b.tone || '').slice(0, 60), audience: String(b.audience || '').slice(0, 120), existing: String(b.existing || '').slice(0, 2500) })); });
const mk = Router(); api.use('/marketing', need('marketing'), mk);
const cleanRules = r => { const o = {}; if (r?.languages?.length) o.languages = picks(r.languages, C.LANGUAGES, 'Language'); if (r?.sources?.length) o.sources = picks(r.sources, C.CHANNELS, 'Source'); if (r?.inquiry_types?.length) o.inquiry_types = picks(r.inquiry_types, C.INQUIRIES, 'Inquiry'); for (const k of ['min_score', 'inactive_days', 'active_days', 'project_id']) if (r?.[k]) o[k] = num(r[k], k, 0, 1e5); if (r?.no_open_deal) o.no_open_deal = true; return o; };
mk.get('/', (_q, res) => res.json({ segments: all('SELECT * FROM segments ORDER BY id').map(s => ({ ...s, rules: JSON.parse(s.rules), ...M.segmentSize(JSON.parse(s.rules)) })), campaigns: all('SELECT c.*, s.name segment FROM campaigns c JOIN segments s ON s.id=c.segment_id ORDER BY c.id DESC').map(c => ({ ...c, variants: M.variantStats(c.id) })), ads: M.adStats(30), bids: all('SELECT b.*, a.name ad FROM bid_changes b JOIN ads a ON a.id=b.ad_id ORDER BY b.id DESC LIMIT 20'), channels: channelStatus() }));
mk.post('/segments/preview', (req, res) => res.json(M.segmentSize(cleanRules(req.body.rules))));
mk.post('/segments', (req, res) => res.json({ id: insert('segments', { name: str(req.body.name, 'Name', 100), rules: JSON.stringify(cleanRules(req.body.rules)), created_at: Date.now() }) }));
mk.post('/campaigns', (req, res) => {
  const b = req.body, vs = Array.isArray(b.variants) ? b.variants.filter(v => v?.body?.trim()) : []; if (!vs.length || vs.length > 4) throw bad('Write one to four message versions.');
  for (const v of vs) if (v.url && !/^https?:\/\//.test(v.url)) throw bad('Links must start with http:// or https://');
  const id = tx(() => { const id = insert('campaigns', { name: str(b.name, 'Name', 100), segment_id: row('segments', b.segment_id).id, channel: pick(b.channel, ['line', 'whatsapp', 'telegram', 'email'], 'Channel'), status: 'draft', start_at: b.start_at ? num(b.start_at, 'Start', 1) : Date.now(), created_at: Date.now() }); vs.forEach((v, i) => insert('variants', { campaign_id: id, label: 'ABCD'[i], subject: v.subject?.slice(0, 200), body: str(v.body, 'Message', 2000), url: v.url })); return id; });
  audit(req.user.id, 'create', 'campaign', id); res.json({ id });
});
mk.patch('/campaigns/:id', async (req, res) => { const c = row('campaigns', req.params.id); update('campaigns', c.id, { status: pick(req.body.status, ['running', 'paused', 'finished'], 'Status') }); audit(req.user.id, req.body.status, 'campaign', c.id); if (req.body.status === 'running') M.runCampaigns().catch(e => console.error('[campaigns]', e)); res.json({}); });
mk.patch('/ads/:id', (req, res) => { const a = row('ads', req.params.id), f = {}, b = req.body; if ('auto_bid' in b) f.auto_bid = b.auto_bid ? 1 : 0; if (b.target_cpl) f.target_cpl = num(b.target_cpl, 'Target', 1, 1e6); if (b.bid) f.bid = num(b.bid, 'Bid', 1, 1e5); if (b.status) f.status = pick(b.status, ['active', 'paused'], 'Status'); update('ads', a.id, f); audit(req.user.id, 'update', 'ad', a.id, f); res.json({}); });
mk.post('/ads/optimize', (_q, res) => res.json(M.optimizeBids()));

/* ---------- analytics and market intelligence ---------- */
const days = q => Math.min(365, Math.max(1, parseInt(q.days) || 30));
api.get('/analytics/team', need('analytics'), (req, res) => res.json(A.team(req.user, days(req.query))));
api.get('/analytics/cross', need('analytics'), (req, res) => res.json(A.crossFunctional(days(req.query))));
const intel = Router(); api.use('/intel', need('intel'), intel);
intel.get('/', (_q, res) => res.json({ market: I.marketView(), insights: all('SELECT * FROM insights ORDER BY id DESC LIMIT 12') }));
intel.post('/run', async (_q, res) => res.json(await I.runIntel()));
intel.post('/competitors', (req, res) => { const u = str(req.body.url, 'Address', 500); if (!URL.canParse(u) || !/^https?:/.test(u)) throw bad('Enter a full web address, starting with https://'); res.json({ id: insert('competitors', { name: str(req.body.name, 'Name', 100), url: u, own: req.body.own ? 1 : 0 }) }); });
intel.delete('/competitors/:id', (req, res) => { update('competitors', row('competitors', req.params.id).id, { active: 0 }); res.json({}); });

/* ---------- brokers (internal side) ---------- */
const bk = Router(); api.use('/brokers', need('brokers'), bk);
bk.get('/', (_q, res) => res.json({ brokers: all('SELECT * FROM brokers ORDER BY name').map(b => ({ ...b, ...tierFor(b.id), open: get('SELECT count(*) n FROM deals WHERE broker_id=? AND closed_at IS NULL', b.id).n, owed: get(`SELECT coalesce(sum(amount),0) n FROM commissions WHERE broker_id=? AND status IN('pending','approved')`, b.id).n })), tiers: all('SELECT * FROM commission_tiers ORDER BY min_sales'),
  commissions: all('SELECT c.*, b.name broker, d.value, u.code FROM commissions c JOIN brokers b ON b.id=c.broker_id JOIN deals d ON d.id=c.deal_id LEFT JOIN units u ON u.id=d.unit_id ORDER BY c.id DESC'), vault: vaultList(false) }));
bk.post('/', async (req, res) => { const b = req.body, email = C.normEmail(b.email); if (!email) throw bad('Enter a valid sign-in email.'); if (get('SELECT 1 FROM users WHERE email=?', email)) throw new HttpError(409, 'That email already has an account.'); const pw = str(b.password, 'First password', 200); if (pw.length < 10) throw bad('Use at least 10 characters for the password.'); const hash = await hashPassword(pw);
  const id = tx(() => { const id = insert('brokers', { name: str(b.name, 'Name', 120), type: pick(b.type, ['agency', 'independent'], 'Type'), created_at: Date.now() }); insert('users', { name: str(b.contact || b.name, 'Contact', 120), email, pass_hash: hash, role: 'broker', broker_id: id }); return id; }); audit(req.user.id, 'create', 'broker', id); res.json({ id }); });
bk.patch('/:id', (req, res) => { update('brokers', row('brokers', req.params.id).id, { status: pick(req.body.status, ['active', 'paused'], 'Status') }); audit(req.user.id, req.body.status, 'broker', req.params.id); res.json({}); });
bk.put('/tiers', (req, res) => { const t = req.body.tiers; if (!Array.isArray(t) || !t.length || !t.some(x => +x.min_sales === 0)) throw bad('Keep one tier that starts at 0 sales.'); tx(() => { run('DELETE FROM commission_tiers'); t.forEach(x => insert('commission_tiers', { name: str(x.name, 'Tier name', 60), min_sales: num(x.min_sales, 'Sales', 0, 1e4), rate: num(x.rate, 'Rate', 0, 20) })); }); audit(req.user.id, 'update', 'tiers', null, t); res.json({}); });
bk.patch('/commissions/:id', (req, res) => { const c = row('commissions', req.params.id), next = { pending: ['approved'], approved: ['paid', 'pending'] }[c.status] || []; if (!next.includes(req.body.status)) throw bad(`A ${c.status} commission cannot become ${req.body.status}.`); update('commissions', c.id, { status: req.body.status, updated_at: Date.now() }); audit(req.user.id, req.body.status, 'commission', c.id, { amount: c.amount }); all('SELECT id FROM users WHERE broker_id=? AND active=1', c.broker_id).forEach(u => notify(u.id, 'Commission update', `${baht(c.amount)} is now ${req.body.status}.`, '/portal')); res.json({}); });
const MIME = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', csv: 'text/csv', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', zip: 'application/zip', txt: 'text/plain' };
bk.post('/vault', express.raw({ type: () => true, limit: '100mb' }), (req, res) => {
  const q = req.query, filename = path.basename(str(q.filename, 'File name', 200)), mime = MIME[filename.split('.').pop().toLowerCase()]; if (!mime) throw bad(`Allowed files: ${Object.keys(MIME).join(', ')}.`); if (!Buffer.isBuffer(req.body) || !req.body.length) throw bad('The file is empty.');
  const kind = pick(q.kind, ['brochure', 'floor plan', 'rendering', 'price list'], 'Kind'), project_id = optional('projects', q.project_id), title = str(q.title, 'Title', 150), p = `${crypto.randomUUID()}.enc`;
  const old = get('SELECT * FROM vault WHERE title=? AND project_id IS ? AND kind=?', title, project_id, kind); fs.writeFileSync(path.join(DATA_DIR, 'vault', p), encryptBuf(req.body));
  const f = { filename, mime, path: p, size: req.body.length, created_at: Date.now() }; let id;
  if (old) { update('vault', id = old.id, { ...f, version: old.version + 1 }); fs.rmSync(path.join(DATA_DIR, 'vault', old.path), { force: true }); } else id = insert('vault', { project_id, kind, title, ...f });
  audit(req.user.id, 'upload', 'vault', id); res.json({ id });
});
bk.patch('/vault/:id', (req, res) => { update('vault', row('vault', req.params.id).id, { shared: req.body.shared ? 1 : 0 }); audit(req.user.id, req.body.shared ? 'share' : 'unshare', 'vault', req.params.id); res.json({}); });
bk.get('/vault/:id', (req, res) => sendFile(req, res, row('vault', req.params.id)));

/* ---------- routing, users, integrations, privacy ---------- */
api.get('/routing', need('routing'), (req, res) => res.json({ settings: settings(), teams: all('SELECT * FROM teams'), agents: all(`SELECT u.id,u.name,u.role,u.email,u.active,u.team_id,u.languages,u.specialties,u.available,u.max_open,t.name team,(SELECT count(*) FROM assignments a WHERE a.user_id=u.id AND a.status='waiting') waiting FROM users u LEFT JOIN teams t ON t.id=u.team_id WHERE u.role!='broker' ORDER BY u.role,t.name,u.name`).map(u => ({ ...u, languages: JSON.parse(u.languages), specialties: JSON.parse(u.specialties), editable: req.user.role === 'executive' || (u.role === 'agent' && u.team_id === req.user.team_id) })),
  log: all(`SELECT a.*, u.name agent FROM assignments a JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 40`) }));
api.patch('/routing/agents/:id', need('routing'), (req, res) => { const u = row('users', req.params.id), b = req.body, f = {}; if (req.user.role !== 'executive' && (u.role !== 'agent' || u.team_id !== req.user.team_id)) throw new HttpError(403, 'You can only edit agents in your own team.'); if (b.languages) f.languages = JSON.stringify(picks(b.languages, C.LANGUAGES, 'Language')); if (b.specialties) f.specialties = JSON.stringify(picks(b.specialties, C.INQUIRIES, 'Inquiry type')); if ('available' in b) f.available = b.available ? 1 : 0; if (b.max_open) f.max_open = num(b.max_open, 'Maximum', 1, 500); update('users', u.id, f); audit(req.user.id, 'update', 'user', u.id, f); C.escalate(); res.json({}); });
const LIMITS = { sla_minutes: [1, 1440], retention_days: [30, 3650], recording_days: [1, 3650], bid_step_pct: [1, 50] };
api.patch('/settings', need('routing'), (req, res) => { for (const [k, v] of Object.entries(req.body)) { if (['retention_days', 'recording_days', 'policy_version'].includes(k) && !can(req.user, 'privacy')) throw new HttpError(403, 'Only executives can change privacy settings.'); if (LIMITS[k]) setSetting(k, num(v, k, ...LIMITS[k])); else if (k === 'ai_enabled') setSetting(k, !!v); else if (k === 'policy_version') setSetting(k, str(v, 'Version', 30)); else throw bad('Unknown setting.'); } audit(req.user.id, 'update', 'settings', null, req.body); res.json(settings()); });
api.post('/users', need('users'), async (req, res) => { const b = req.body, email = C.normEmail(b.email); if (!email) throw bad('Enter a valid email.'); if (get('SELECT 1 FROM users WHERE email=?', email)) throw new HttpError(409, 'That email already has an account.'); const pw = str(b.password, 'First password', 200); if (pw.length < 10) throw bad('Use at least 10 characters for the password.'); const id = insert('users', { name: str(b.name, 'Name', 120), email, pass_hash: await hashPassword(pw), role: pick(b.role, ['agent', 'manager', 'executive'], 'Role'), team_id: optional('teams', b.team_id), languages: '["en"]' }); audit(req.user.id, 'create', 'user', id); res.json({ id }); });
api.patch('/users/:id', need('users'), (req, res) => { const u = row('users', req.params.id); if (u.id === req.user.id) throw bad('You cannot change your own access.'); const f = {}; if ('active' in req.body) { f.active = req.body.active ? 1 : 0; if (!f.active) run('DELETE FROM sessions WHERE user_id=?', u.id); } if (req.body.role && u.role !== 'broker') f.role = pick(req.body.role, ['agent', 'manager', 'executive'], 'Role'); update('users', u.id, f); audit(req.user.id, 'update', 'user', u.id, f); res.json({}); });
api.get('/integrations', need('integrations'), (req, res) => res.json({ channels: channelStatus(), ai: aiStatus, publicUrl: config.publicUrl, hook_events: HOOK_EVENTS, ...(can(req.user, 'apikeys') ? { keys: all('SELECT id,name,hint,scopes,last_used_at,revoked_at,created_at FROM api_keys ORDER BY id DESC'), hooks: all('SELECT id,url,events,active,last_status FROM hooks ORDER BY id DESC') } : {}) }));
api.post('/integrations/simulate', need('integrations'), async (req, res) => { const b = req.body; pick(b.channel, C.CHANNELS.filter(c => !['api', 'manual', 'broker'].includes(c)), 'Channel'); const form = ['tiktok', 'google_ads'].includes(b.channel) || !!b.form; const r = await receive({ channel: b.channel, externalId: `sim:${str(b.sender, 'Customer name', 80).toLowerCase()}`, name: b.sender, phone: b.phone, text: str(b.text, 'Message', 2000), form, inquiry_type: b.inquiry_type }); if (r.created) C.logConsent(r.contactId, 'service', true, 'simulator'); res.json(r); });
export const SCOPES = ['contacts:read', 'contacts:write', 'units:read', 'units:write', 'deals:read'];
api.post('/integrations/keys', need('apikeys'), (req, res) => { const k = 'crm_' + token(24); const id = insert('api_keys', { name: str(req.body.name, 'Name', 80), key_hash: sha(k), hint: k.slice(0, 8) + '…', scopes: JSON.stringify(picks(req.body.scopes, SCOPES, 'Permission')), created_at: Date.now() }); audit(req.user.id, 'create', 'api_key', id); res.json({ id, key: k }); });
api.delete('/integrations/keys/:id', need('apikeys'), (req, res) => { update('api_keys', row('api_keys', req.params.id).id, { revoked_at: Date.now() }); audit(req.user.id, 'revoke', 'api_key', req.params.id); res.json({}); });
api.post('/integrations/hooks', need('apikeys'), (req, res) => { const url = str(req.body.url, 'Address', 500); if (!URL.canParse(url) || !/^https?:/.test(url)) throw bad('Enter a full web address.'); const secret = token(24); const id = insert('hooks', { url, events: JSON.stringify(picks(req.body.events, HOOK_EVENTS, 'Event')), secret_enc: enc(secret), created_at: Date.now() }); audit(req.user.id, 'create', 'hook', id); res.json({ id, secret }); });
api.delete('/integrations/hooks/:id', need('apikeys'), (req, res) => { run('DELETE FROM hooks WHERE id=?', +req.params.id); audit(req.user.id, 'delete', 'hook', req.params.id); res.json({}); });
api.get('/privacy', need('privacy'), (_q, res) => { const n = names(); res.json({ settings: settings(), due: P.retentionPreview(), consents: all(`SELECT purpose, sum(granted) yes, sum(1-granted) no FROM consents c WHERE id=(SELECT max(id) FROM consents x WHERE x.contact_id=c.contact_id AND x.purpose=c.purpose) GROUP BY purpose`), erased: get('SELECT count(*) n FROM contacts WHERE erased_at IS NOT NULL').n, audit: all('SELECT * FROM audit ORDER BY id DESC LIMIT 100').map(a => ({ ...a, actor: n.get(+a.actor) || a.actor })) }); });
api.post('/privacy/retention', need('privacy'), (req, res) => { if (req.body.confirm !== 'ERASE') throw bad('Type ERASE to confirm.'); res.json(P.runRetention(req.user.id)); });
