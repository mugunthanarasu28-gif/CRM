// Everything reachable without signing in: website widget, tracking links, webhooks, partner API.
import express, { Router } from 'express';
import { all, get, insert, run, update, setting, audit } from '../db.js';
import { config, PROD } from '../config.js';
import { dec, sha, token } from '../crypto.js';
import { HttpError, bad } from '../auth.js';
import * as C from '../services/contacts.js';
import { receive, webhooks, voice } from '../services/channels.js';
import { recommend } from '../services/marketing.js';
import { emit } from '../services/realtime.js';
import { sitePage, competitorPage, simplePage, developersPage, esc } from './sites.js';

export function limiter(max, ms = 60000) {
  const hits = new Map(); setInterval(() => hits.clear(), ms).unref();
  return (req, _r, next) => { const k = req.ip, n = (hits.get(k) || 0) + 1; hits.set(k, n); next(n > max ? new HttpError(429, 'Too many requests. Please slow down.') : undefined); };
}
export const pub = Router();
pub.use('/public', (req, res, next) => { res.set({ 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' }); req.method === 'OPTIONS' ? res.sendStatus(204) : next(); }, limiter(240));

const REF = [[/google_business|gmb/, 'google_business'], [/tiktok/, 'tiktok'], [/instagram/, 'instagram'], [/facebook|fb/, 'facebook'], [/line/, 'line']];
export function attribution(b) {
  const utm = String(b.utm_source || '').toLowerCase(), ref = String(b.referrer || ''), ad = b.ad ? get('SELECT id FROM ads WHERE id=?', Number(b.ad) || 0)?.id : null;
  let source = REF.find(([r]) => r.test(utm))?.[1] || (b.gclid ? 'google_ads' : null);
  if (!source && URL.canParse(ref)) { const h = new URL(ref).hostname; source = /(^|\.)google\./.test(h) ? 'google_seo' : REF.find(([r]) => r.test(h))?.[1]; }
  return { source: source || null, ad_id: ad ?? null };
}
const siteNo = v => (Number(v) === 2 ? 2 : 1);
function visitor(b, create = true) {
  let v = b.visitor && get('SELECT * FROM visitors WHERE id=?', String(b.visitor));
  if (!v && create) { const id = token(18); insert('visitors', { id, site: siteNo(b.site), ...attribution(b), analytics: b.analytics ? 1 : 0, created_at: Date.now() }); v = get('SELECT * FROM visitors WHERE id=?', id); }
  if (v && b.analytics != null && !!b.analytics !== !!v.analytics) {
    update('visitors', v.id, { analytics: v.analytics = b.analytics ? 1 : 0 }); // the primary key is text, update() works on it as well
    if (!v.analytics) run('DELETE FROM page_views WHERE visitor_id=?', v.id);
    if (v.contact_id) C.logConsent(v.contact_id, 'analytics', !!v.analytics, `website ${v.site}`);
  }
  return v;
}
/** Page tracking only happens after the visitor accepts it. */
pub.post('/public/visit', (req, res) => {
  const v = visitor(req.body, !!req.body.analytics); if (!v) return res.json({});
  if (!v.analytics) return res.json({ visitor: v.id });
  const p = get('SELECT id FROM projects WHERE id=?', Number(req.body.project_id) || 0), beds = Number.isInteger(req.body.bedrooms) && req.body.bedrooms < 10 ? req.body.bedrooms : null;
  res.json({ visitor: v.id, view: insert('page_views', { visitor_id: v.id, project_id: p?.id, bedrooms: beds, path: String(req.body.path || '/').split('?')[0].slice(0, 200), created_at: Date.now() }) });
});
pub.post('/public/time', (req, res) => { const s = Math.min(1800, Math.max(0, Math.round(Number(req.body.seconds) || 0))); run('UPDATE page_views SET seconds=max(seconds,?) WHERE id=? AND visitor_id=?', s, Number(req.body.view) || 0, String(req.body.visitor || '')); res.json({}); });
const consentFromVisitor = (id, v) => { if (v.analytics) C.logConsent(id, 'analytics', true, `website ${v.site}`); };
pub.post('/public/lead', limiter(10), async (req, res) => {
  const b = req.body, v0 = b.visitor && get('SELECT * FROM visitors WHERE id=?', String(b.visitor));
  if (b.company_website) return res.json({ ok: true }); // hidden field only bots fill in
  if (!b.consent) throw bad('Please agree to the privacy notice so we can contact you.');
  if (!C.normPhone(b.phone) && !C.normEmail(b.email)) throw bad('Enter a valid phone number or email.');
  const v = v0 || visitor(b), ch = `website_${v.site}`;
  const r = await receive({ channel: ch, visitorId: v.id, source: v.source, ad_id: v.ad_id, name: String(b.name || '').slice(0, 120), phone: b.phone, email: b.email, inquiry_type: b.inquiry_type, language: b.language, text: b.message, form: true });
  C.logConsent(r.contactId, 'service', true, ch); C.logConsent(r.contactId, 'marketing', !!b.marketing, ch); if (r.created) consentFromVisitor(r.contactId, v);
  res.json({ ok: true, visitor: v.id });
});
pub.post('/public/chat', limiter(20), async (req, res) => {
  const text = String(req.body.text || '').trim(); if (!text) throw bad('Type a message first.');
  const v = visitor(req.body), r = await receive({ channel: `website_${v.site}`, visitorId: v.id, source: v.source, ad_id: v.ad_id, text, project_id: Number(req.body.project_id) || null });
  if (r.created) { C.logConsent(r.contactId, 'service', true, `website ${v.site} chat`); consentFromVisitor(r.contactId, v); }
  res.json({ visitor: v.id, handoff: !!r.handoff });
});
// The random visitor id is the key to a chat, and only that browser's own messages are returned.
pub.get('/public/chat', (req, res) => res.json(all('SELECT id,sender,body_enc,created_at FROM messages WHERE thread=? AND id>? ORDER BY id LIMIT 100', String(req.query.visitor || '-'), Number(req.query.after) || 0).map(m => ({ id: m.id, from: m.sender, text: dec(m.body_enc), at: m.created_at }))));
pub.get('/public/recommend', (req, res) => { const v = get('SELECT * FROM visitors WHERE id=? AND analytics=1', String(req.query.visitor || '-')); res.json(v ? recommend({ visitorId: v.id, site: v.site }).units.map(u => ({ id: u.id, code: u.code, project_id: u.project_id, project: u.project, layout: u.layout, size_sqm: u.size_sqm, price: u.price, location: u.location, hue: u.hue, site: u.site })) : []); });
/** "Call us" button: rings the best matching agent in their browser. */
pub.post('/public/call', limiter(5), (req, res) => {
  if (!req.body.consent) throw bad('Please agree to the call being recorded.');
  const v = visitor(req.body), { id } = C.upsertContact({ channel: `website_${v.site}`, visitorId: v.id, source: v.source, ad_id: v.ad_id, mode: 'human' });
  const c = get('SELECT * FROM contacts WHERE id=?', id);
  if (!get(`SELECT 1 FROM assignments WHERE contact_id=? AND status='waiting'`, id)) C.route(id, 'Incoming call');
  const agent = get('SELECT owner_id FROM contacts WHERE id=?', c.id).owner_id; if (!agent) return res.json({ busy: true });
  const t = token(18), call = insert('calls', { contact_id: id, user_id: agent, direction: 'in', token_hash: sha(t), created_at: Date.now() });
  C.logConsent(id, 'recording', true, `website ${v.site}`); emit(agent, { type: 'ring', callId: call, contactId: id }); res.json({ visitor: v.id, url: `/call/${t}` });
});
pub.get('/public/call/:token', (req, res) => { const k = get('SELECT status FROM calls WHERE token_hash=?', sha(req.params.token)); if (!k || ['ended', 'missed'].includes(k.status)) throw new HttpError(404, 'This call link has ended.'); res.json({ iceServers: config.iceServers }); });

/* ---------- campaign links ---------- */
pub.get('/t/:token', (req, res) => { const s = get('SELECT s.*, v.url FROM sends s JOIN variants v ON v.id=s.variant_id WHERE s.token=?', req.params.token); if (!s?.url) throw new HttpError(404, 'This link is no longer active.'); run('UPDATE sends SET clicked_at=coalesce(clicked_at,?) WHERE id=?', Date.now(), s.id); res.redirect(s.url); });
pub.get('/u/:token', (req, res) => res.send(simplePage('Stop messages', `<p>Stop receiving marketing messages from us?</p><form method="post"><button>Yes, stop messages</button></form>`)));
pub.post('/u/:token', (req, res) => { const s = get('SELECT * FROM sends WHERE token=?', req.params.token); if (s?.contact_id) C.logConsent(s.contact_id, 'marketing', false, 'unsubscribe link'); res.send(simplePage('Done', '<p>You will not receive marketing messages from us any more.</p>')); });

/* ---------- platform webhooks ---------- */
pub.get('/webhooks/meta', (req, res) => { if (config.meta.verify && req.query['hub.verify_token'] === config.meta.verify) res.type('text').send(String(req.query['hub.challenge'])); else res.sendStatus(403); });
pub.post('/webhooks/voice', express.urlencoded({ extended: false }), async (req, res) => res.type('text/xml').send(await voice(req)));
for (const [name, read] of Object.entries(webhooks)) pub.post(`/webhooks/${name}`, async (req, res) => {
  const items = await read(req); res.sendStatus(200); // answer at once: platforms retry if the reply is slow
  for (const m of items) try { await receive(m); } catch (e) { console.error(`[${name}]`, e.message); }
});

/* ---------- partner REST API ---------- */
const v1 = Router(); pub.get('/api/v1/openapi.json', (_q, res) => res.json(openapi)); pub.get('/developers', (_q, res) => res.send(developersPage(openapi))); pub.use('/api/v1', limiter(300), v1);
const key = scope => (req, _r, next) => {
  const k = get('SELECT * FROM api_keys WHERE key_hash=? AND revoked_at IS NULL', sha(/^Bearer (.+)$/.exec(req.get('authorization') || '')?.[1] || ''));
  if (!k) return next(new HttpError(401, 'Send a valid API key as "Authorization: Bearer <key>".')); if (!JSON.parse(k.scopes).includes(scope)) return next(new HttpError(403, `This key does not have ${scope}.`));
  run('UPDATE api_keys SET last_used_at=? WHERE id=?', Date.now(), k.id); req.apiKey = k; next();
};
const page = q => [Math.min(200, Math.max(1, +q.limit || 50)), Math.max(0, +q.offset || 0)];
const outC = c => { const x = C.view(c); return { id: x.id, name: x.name, phone: x.phone, email: x.email, language: x.language, inquiry_type: x.inquiry_type, source: x.source, score: x.score, owner_id: x.owner_id, created_at: x.created_at, last_activity_at: x.last_activity_at }; };
v1.get('/contacts', key('contacts:read'), (req, res) => { audit(`key:${req.apiKey.id}`, 'list', 'contact'); res.json({ data: all('SELECT * FROM contacts WHERE erased_at IS NULL ORDER BY id LIMIT ? OFFSET ?', ...page(req.query)).map(outC) }); });
v1.get('/contacts/:id', key('contacts:read'), (req, res) => { const c = get('SELECT * FROM contacts WHERE id=? AND erased_at IS NULL', Number(req.params.id) || 0); if (!c) throw new HttpError(404, 'Contact not found.'); audit(`key:${req.apiKey.id}`, 'view', 'contact', c.id); res.json(outC(c)); });
v1.post('/contacts', key('contacts:write'), async (req, res) => { const b = req.body || {}; if (!C.normPhone(b.phone) && !C.normEmail(b.email)) throw bad('phone or email is required.'); if (typeof b.consent !== 'boolean') throw bad('consent (true or false) is required.'); if (!b.consent) throw bad('A person who has not consented cannot be stored.'); const r = await receive({ channel: 'api', externalId: b.external_id && `${req.apiKey.id}:${b.external_id}`, name: b.name, phone: b.phone, email: b.email, language: b.language, inquiry_type: b.inquiry_type, text: b.message, form: true }); C.logConsent(r.contactId, 'service', true, `api key ${req.apiKey.id}`); res.status(r.created ? 201 : 200).json({ id: r.contactId, created: r.created }); });
v1.get('/projects', key('units:read'), (_q, res) => res.json({ data: all('SELECT id,name,type,location,description,facilities,completion FROM projects') }));
v1.get('/units', key('units:read'), (req, res) => { const s = req.query.status; res.json({ data: all(`SELECT u.*, p.name project FROM units u JOIN projects p ON p.id=u.project_id ${s ? 'WHERE u.status=?' : ''} ORDER BY u.id LIMIT ? OFFSET ?`, ...(s ? [String(s)] : []), ...page(req.query)) }); });
v1.patch('/units/:id', key('units:write'), (req, res) => { const u = get('SELECT * FROM units WHERE id=?', Number(req.params.id) || 0); if (!u) throw new HttpError(404, 'Unit not found.'); const f = {}, b = req.body || {}; if ('price' in b) { if (!(Number.isInteger(b.price) && b.price > 0)) throw bad('price must be a whole number above 0.'); f.price = b.price; } if ('status' in b) { if (!['available', 'reserved', 'sold'].includes(b.status)) throw bad('status is not valid.'); if (get(`SELECT 1 FROM deals WHERE unit_id=? AND stage IN('reserved','won')`, u.id)) throw new HttpError(409, 'This unit is held by a deal.'); f.status = b.status; } update('units', u.id, f); audit(`key:${req.apiKey.id}`, 'update', 'unit', u.id, f); res.json(get('SELECT * FROM units WHERE id=?', u.id)); });
v1.get('/deals', key('deals:read'), (req, res) => res.json({ data: all('SELECT id,contact_id,unit_id,title,stage,value,owner_id,broker_id,created_at,updated_at,closed_at FROM deals ORDER BY id LIMIT ? OFFSET ?', ...page(req.query)) }));
v1.use((_q, _r, next) => next(new HttpError(404, 'No such endpoint.')));
const op = (summary, scope, extra = {}) => ({ summary, description: `Needs permission: ${scope}`, security: [{ key: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Missing or revoked key' }, 403: { description: 'Key lacks the permission' } }, ...extra });
const q = (...n) => n.map(name => ({ name, in: 'query', schema: { type: name === 'status' ? 'string' : 'integer' } })), idP = [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }];
const json = (props, required) => ({ requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required, properties: Object.fromEntries(Object.entries(props).map(([k, type]) => [k, { type }])) } } } } });
export const openapi = { openapi: '3.1.0', info: { title: 'Real Estate CRM API', version: '1.0' }, servers: [{ url: `${config.publicUrl}/api/v1` }], components: { securitySchemes: { key: { type: 'http', scheme: 'bearer' } } }, paths: {
  '/contacts': { get: op('List contacts', 'contacts:read', { parameters: q('limit', 'offset') }), post: op('Add a lead. Duplicates are joined automatically and the lead is routed to an agent.', 'contacts:write', json({ name: 'string', phone: 'string', email: 'string', language: 'string', inquiry_type: 'string', message: 'string', external_id: 'string', consent: 'boolean' }, ['consent'])) },
  '/contacts/{id}': { get: op('Read one contact', 'contacts:read', { parameters: idP }) }, '/projects': { get: op('List projects', 'units:read') }, '/units': { get: op('List units with live prices and availability', 'units:read', { parameters: q('status', 'limit', 'offset') }) },
  '/units/{id}': { patch: op('Change the price or status of a unit', 'units:write', { parameters: idP, ...json({ price: 'integer', status: 'string' }) }) }, '/deals': { get: op('List deals', 'deals:read', { parameters: q('limit', 'offset') }) } } };

/* ---------- the two company websites, and pretend competitor pages for trying the market monitor ---------- */
pub.get(['/site/:n', '/site/:n/project/:id'], (req, res) => { const html = sitePage(siteNo(req.params.n), req.params.id && Number(req.params.id)); if (!html) throw new HttpError(404, 'Page not found.'); res.send(html); });
if (config.demo) pub.get('/demo/competitor/:n', (req, res) => { const h = competitorPage(req.params.n); if (!h) throw new HttpError(404, 'Page not found.'); res.send(h); });
