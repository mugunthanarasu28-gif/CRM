// Live updates to open browsers, web push to closed ones, and signed outbound webhooks.
import * as webpush from 'web-push';
import crypto from 'node:crypto';
import { all, get, insert, run, setting, setSetting } from '../db.js';
import { enc, dec } from '../crypto.js';
import { safeFetch } from './net.js';

export const sockets = new Map(); // userId -> Set<ws>
export const emit = (userId, msg) => { for (const ws of sockets.get(userId) || []) if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
/** Staff only: partners never receive internal activity. */
export const broadcast = msg => { for (const id of sockets.keys()) if (get(`SELECT role FROM users WHERE id=?`, id)?.role !== 'broker') emit(id, msg); };

let vapid;
export function vapidKeys() {
  if (vapid) return vapid;
  const saved = setting('vapid');
  if (saved) vapid = JSON.parse(dec(saved));
  else { vapid = webpush.generateVAPIDKeys(); setSetting('vapid', enc(JSON.stringify(vapid))); }
  return vapid;
}
/** Keep customer details out of title/body: push travels through the browser vendor's service. */
export function notify(userId, title, body, link) {
  const id = insert('notifications', { user_id: userId, title, body, link, created_at: Date.now() });
  emit(userId, { type: 'notification', id, title, body, link });
  for (const s of all('SELECT * FROM push_subs WHERE user_id=?', userId)) {
    const k = vapidKeys();
    webpush.sendNotification(JSON.parse(s.sub), JSON.stringify({ title, body, link }), { vapidDetails: { subject: 'mailto:admin@example.com', publicKey: k.publicKey, privateKey: k.privateKey } })
      .catch(e => { if ([404, 410].includes(e.statusCode)) run('DELETE FROM push_subs WHERE endpoint=?', s.endpoint); });
  }
}

export const HOOK_EVENTS = ['lead.created', 'lead.assigned', 'message.received', 'deal.updated', 'contact.erased'];
/** Payloads carry ids only; the receiver reads details through the API with its own key. */
export async function fireHooks(event, data) {
  for (const h of all('SELECT * FROM hooks WHERE active=1')) {
    if (!JSON.parse(h.events).includes(event)) continue;
    const body = JSON.stringify({ event, data, sent_at: new Date().toISOString() });
    const sig = crypto.createHmac('sha256', dec(h.secret_enc)).update(body).digest('hex');
    let status;
    try { status = String((await safeFetch(h.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-crm-signature': `sha256=${sig}` }, body })).status); }
    catch (e) { status = `failed: ${e.message}`.slice(0, 120); }
    if (get('SELECT 1 FROM hooks WHERE id=?', h.id)) run('UPDATE hooks SET last_status=? WHERE id=?', status, h.id);
  }
}
