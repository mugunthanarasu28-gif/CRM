// Lead intake, duplicate matching, smart routing and time-based escalation.
import { all, get, insert, run, update, tx, setting, audit } from '../db.js';
import { enc, dec, blind } from '../crypto.js';
import { managers, bad } from '../auth.js';
import { broadcast, emit, notify, fireHooks } from './realtime.js';

export const CHANNELS = ['website_1', 'website_2', 'line', 'whatsapp', 'telegram', 'tiktok', 'instagram', 'facebook', 'google_ads', 'google_seo', 'google_business', 'phone', 'broker', 'api', 'manual'];
export const LANGUAGES = ['en', 'th', 'zh', 'ru', 'ja'];
export const INQUIRIES = ['buy', 'rent', 'invest', 'support'];

export function normPhone(p) {
  if (!p) return null;
  let d = String(p).replace(/[^\d+]/g, '');
  if (d.startsWith('00')) d = '+' + d.slice(2);
  if (d.startsWith('+')) d = d.slice(1); else if (/^0\d{8,9}$/.test(d)) d = '66' + d.slice(1); // Thai local format
  return d.length >= 8 && d.length <= 15 ? '+' + d : null;
}
export const normEmail = e => { const s = String(e || '').trim().toLowerCase(); return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null; };
export function detectLanguage(t = '') {
  if (/[\u0E00-\u0E7F]/.test(t)) return 'th';
  if (/[\u3040-\u30FF]/.test(t)) return 'ja';
  if (/[\u4E00-\u9FFF]/.test(t)) return 'zh';
  if (/[\u0400-\u04FF]/.test(t)) return 'ru';
  return /[a-z]{2}/i.test(t) ? 'en' : null;
}
export const view = c => c && ({ ...c, name: dec(c.name_enc) || (c.erased_at ? 'Erased contact' : `Visitor ${c.id}`), phone: dec(c.phone_enc), email: dec(c.email_enc), name_enc: undefined, phone_enc: undefined, email_enc: undefined, phone_idx: undefined, email_idx: undefined });
export const addEvent = (contactId, type, body, userId) => insert('events', { contact_id: contactId, type, body_enc: enc(body), user_id: userId, created_at: Date.now() });
export const touch = id => run('UPDATE contacts SET last_activity_at=? WHERE id=?', Date.now(), id);

export function logConsent(contactId, purpose, granted, source) {
  insert('consents', { contact_id: contactId, purpose, granted: granted ? 1 : 0, policy: setting('policy_version'), source, created_at: Date.now() });
}
export const hasConsent = (id, purpose) => !!get('SELECT granted FROM consents WHERE contact_id=? AND purpose=? ORDER BY id DESC LIMIT 1', id, purpose)?.granted;

/** Joins `from` into `into`: every record moves, nothing is lost. */
export function mergeContacts(into, from, actor = 'system') {
  if (into === from) throw bad('Choose two different contacts.');
  return tx(() => {
    const a = get('SELECT * FROM contacts WHERE id=? AND erased_at IS NULL', into), b = get('SELECT * FROM contacts WHERE id=? AND erased_at IS NULL', from);
    if (!a || !b) throw bad('Contact not found.');
    for (const t of ['identities', 'messages', 'events', 'deals', 'tasks', 'calls', 'visitors', 'assignments']) run(`UPDATE ${t} SET contact_id=? WHERE contact_id=?`, into, from);
    // Consent ids keep time order, so the newest answer still wins; where one side refused, refusal is re-stated.
    const denied = [a.id, b.id].some(id => get(`SELECT granted FROM consents WHERE contact_id=? AND purpose='marketing' ORDER BY id DESC LIMIT 1`, id)?.granted === 0);
    run('UPDATE consents SET contact_id=? WHERE contact_id=?', into, from);
    if (denied) logConsent(into, 'marketing', false, 'merge');
    run('UPDATE OR IGNORE sends SET contact_id=? WHERE contact_id=?', into, from);
    const fill = {};
    for (const k of ['name_enc', 'phone_enc', 'phone_idx', 'email_enc', 'email_idx', 'owner_id', 'ad_id', 'broker_id']) if (a[k] == null && b[k] != null) fill[k] = b[k];
    fill.score = Math.max(a.score, b.score); fill.created_at = Math.min(a.created_at, b.created_at); fill.last_activity_at = Math.max(a.last_activity_at, b.last_activity_at);
    if (a.mode === 'human' || b.mode === 'human') fill.mode = 'human';
    update('contacts', into, fill);
    const waiting = all(`SELECT id FROM assignments WHERE contact_id=? AND status='waiting' ORDER BY id DESC`, into);
    waiting.slice(1).forEach(w => run(`UPDATE assignments SET status='replaced' WHERE id=?`, w.id));
    run('DELETE FROM contacts WHERE id=?', from);
    addEvent(into, 'merge', 'Duplicate record joined automatically');
    audit(actor, 'merge', 'contact', into, { from });
    return into;
  });
}

/** Finds the person by channel id, phone or email; creates them only if none match. */
export function upsertContact({ channel, externalId, name, phone, email, language, inquiry_type, ad_id, broker_id, visitorId, source, mode = 'human' }) {
  const ph = normPhone(phone), em = normEmail(email), now = Date.now();
  return tx(() => {
    const ids = new Set();
    const hit = r => r && ids.add(r.id);
    if (externalId) hit(get('SELECT contact_id id FROM identities WHERE channel=? AND ext_idx=?', channel, blind(`${channel}:${externalId}`)));
    if (visitorId) { const v = get('SELECT contact_id id FROM visitors WHERE id=? AND contact_id IS NOT NULL', visitorId); hit(v); }
    if (ph) hit(get('SELECT id FROM contacts WHERE phone_idx=? ORDER BY id LIMIT 1', blind(ph)));
    if (em) hit(get('SELECT id FROM contacts WHERE email_idx=? ORDER BY id LIMIT 1', blind(em)));
    let [id, ...dupes] = [...ids].sort((a, b) => a - b);
    const created = !id;
    if (created) {
      id = insert('contacts', { name_enc: enc(name), phone_enc: enc(ph), phone_idx: blind(ph), email_enc: enc(em), email_idx: blind(em), language: LANGUAGES.includes(language) ? language : 'en',
        inquiry_type: INQUIRIES.includes(inquiry_type) ? inquiry_type : 'buy', source: source || channel, ad_id, broker_id, mode, last_channel: channel, created_at: now, last_activity_at: now });
      addEvent(id, 'created', `New lead from ${(source || channel).replace('_', ' ')}`);
    } else {
      for (const d of dupes) mergeContacts(id, d);
      const c = get('SELECT * FROM contacts WHERE id=?', id), f = { last_activity_at: now, last_channel: channel };
      if (!c.name_enc && name) f.name_enc = enc(name);
      if (!c.phone_enc && ph) Object.assign(f, { phone_enc: enc(ph), phone_idx: blind(ph) });
      if (!c.email_enc && em) Object.assign(f, { email_enc: enc(em), email_idx: blind(em) });
      if (LANGUAGES.includes(language)) f.language = language;
      if (INQUIRIES.includes(inquiry_type)) f.inquiry_type = inquiry_type;
      update('contacts', id, f);
    }
    if (externalId) run('INSERT INTO identities VALUES(?,?,?,?) ON CONFLICT DO UPDATE SET contact_id=excluded.contact_id', channel, blind(`${channel}:${externalId}`), enc(externalId), id);
    if (visitorId) run('UPDATE visitors SET contact_id=? WHERE id=?', id, visitorId);
    if (created) { fireHooks('lead.created', { contact_id: id, source: source || channel }); broadcast({ type: 'refresh', what: 'contacts' }); }
    return { id, created };
  });
}

/* ---------- routing ---------- */
const openLoad = id => get(`SELECT count(*) n FROM assignments WHERE user_id=? AND status='waiting'`, id).n;
/** Every available agent, best first: language match, then inquiry match, then lightest load. */
export function rankAgents(contact, exclude = []) {
  return all(`SELECT * FROM users WHERE role='agent' AND active=1 AND available=1`).filter(u => !exclude.includes(u.id)).map(u => {
    const lang = JSON.parse(u.languages).includes(contact.language), spec = JSON.parse(u.specialties).includes(contact.inquiry_type), load = openLoad(u.id);
    const last = get('SELECT max(assigned_at) t FROM assignments WHERE user_id=?', u.id).t || 0;
    return { user: u, lang, spec, load, last, points: (lang ? 100 : 0) + (spec ? 40 : 0) - load * 5 };
  }).filter(x => x.load < x.user.max_open).sort((a, b) => b.points - a.points || a.last - b.last || a.user.id - b.user.id);
}
export function assign(contactId, userId, reason, round = 1, actor = 'system') {
  tx(() => {
    const now = Date.now();
    run(`UPDATE assignments SET status='replaced' WHERE contact_id=? AND status='waiting'`, contactId);
    insert('assignments', { contact_id: contactId, user_id: userId, reason, round, assigned_at: now, respond_by: now + setting('sla_minutes') * 6e4 });
    update('contacts', contactId, { owner_id: userId, mode: 'human', needs_routing: 0 });
    run(`UPDATE deals SET owner_id=? WHERE contact_id=? AND closed_at IS NULL`, userId, contactId);
    addEvent(contactId, 'assigned', `Assigned to ${get('SELECT name FROM users WHERE id=?', userId).name} (${reason})`);
    audit(actor, 'assign', 'contact', contactId, { to: userId, reason });
  });
  notify(userId, 'New lead for you', `${reason}. Reply within ${setting('sla_minutes')} minutes.`, `/contacts/${contactId}`);
  fireHooks('lead.assigned', { contact_id: contactId, user_id: userId });
  broadcast({ type: 'refresh', what: 'contacts' });
}
export function route(contactId, why = 'New lead', exclude = [], round = 1) {
  const c = get('SELECT * FROM contacts WHERE id=?', contactId);
  const best = rankAgents(c, exclude)[0];
  if (!best) {
    if (!c.needs_routing) {
      update('contacts', contactId, { needs_routing: 1, mode: 'human' });
      managers(null).forEach(m => notify(m, 'A lead is waiting', 'No agent is available to take it.', `/contacts/${contactId}`));
    }
    return null;
  }
  const match = [best.lang && `speaks ${c.language.toUpperCase()}`, best.spec && `handles ${c.inquiry_type}`].filter(Boolean).join(', ') || 'next available';
  assign(contactId, best.user.id, `${why}: ${match}`, round);
  return best.user.id;
}
export function markResponded(contactId, userId) {
  run(`UPDATE assignments SET status='responded', responded_at=? WHERE contact_id=? AND user_id=? AND status='waiting'`, Date.now(), contactId, userId);
}
/** Runs every few seconds: forwards leads nobody answered in time. */
export function escalate(now = Date.now()) {
  let moved = 0;
  for (const a of all(`SELECT * FROM assignments WHERE status='waiting' AND respond_by<?`, now)) {
    const last = get(`SELECT max(id) id FROM assignments WHERE contact_id=? AND round=1`, a.contact_id).id;
    const tried = all('SELECT DISTINCT user_id FROM assignments WHERE contact_id=? AND id>=?', a.contact_id, last ?? 0).map(r => r.user_id);
    const c = get('SELECT * FROM contacts WHERE id=?', a.contact_id);
    run(`UPDATE assignments SET status='missed' WHERE id=?`, a.id);
    addEvent(a.contact_id, 'escalated', `${get('SELECT name FROM users WHERE id=?', a.user_id).name} did not reply in time`);
    if (rankAgents(c, tried).length) { route(a.contact_id, 'Forwarded, no reply', tried, a.round + 1); notify(a.user_id, 'Lead moved to a colleague', 'It was not answered in time.', '/inbox'); }
    else managers(null).forEach(m => notify(m, 'Lead needs a manager', 'Every available agent missed the reply window.', `/contacts/${a.contact_id}`));
    moved++;
  }
  for (const c of all('SELECT * FROM contacts WHERE needs_routing=1 AND erased_at IS NULL')) if (rankAgents(c).length) route(c.id, 'Waiting lead');
  if (moved) broadcast({ type: 'refresh', what: 'contacts' });
  return moved;
}

export function addMessage({ contactId, channel, direction, sender, userId, body, status, externalId, sources, error, thread }) {
  try {
    const id = insert('messages', { contact_id: contactId, channel, direction, sender, user_id: userId, body_enc: enc(body), status: status || (direction === 'in' ? 'received' : 'sent'), external_id: externalId, thread, sources: sources ? JSON.stringify(sources) : null, error, created_at: Date.now() });
    touch(contactId);
    const owner = get('SELECT owner_id FROM contacts WHERE id=?', contactId)?.owner_id;
    broadcast({ type: 'refresh', what: 'messages', contactId });
    if (direction === 'in') {
      run('UPDATE sends SET replied_at=? WHERE contact_id=? AND replied_at IS NULL AND sent_at>?', Date.now(), contactId, Date.now() - 7 * 864e5);
      if (owner) emit(owner, { type: 'message', contactId });
      fireHooks('message.received', { contact_id: contactId, message_id: id, channel });
    }
    return id;
  } catch (e) { if (/UNIQUE/.test(e.message) && externalId) return null; throw e; } // platform re-sent the same message
}
export const index = blind;
export const findBy = (kind, value) => get(`SELECT id FROM contacts WHERE ${kind === 'phone' ? 'phone_idx' : 'email_idx'}=?`, blind(value))?.id;
