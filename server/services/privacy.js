// Thailand PDPA: consent log, data export, erasure and automatic retention.
import fs from 'node:fs';
import path from 'node:path';
import { all, get, run, tx, setting, audit, db } from '../db.js';
import { DATA_DIR } from '../config.js';
import { dec } from '../crypto.js';
import { view } from './contacts.js';
import { broadcast, fireHooks } from './realtime.js';

export const recordingPath = f => path.join(DATA_DIR, 'recordings', path.basename(f));
/** Removes everything that identifies a person. Closed deals stay as anonymous sales figures. */
export function eraseContact(id, actor, reason) {
  const files = all('SELECT recording FROM calls WHERE contact_id=? AND recording IS NOT NULL', id).map(r => r.recording);
  const ok = tx(() => {
    const c = get('SELECT * FROM contacts WHERE id=? AND erased_at IS NULL', id); if (!c) return false;
    for (const t of ['messages', 'events', 'identities', 'calls', 'visitors', 'assignments', 'tasks', 'consents']) run(`DELETE FROM ${t} WHERE contact_id=?`, id);
    run(`UPDATE deals SET stage='lost', closed_at=?, updated_at=? WHERE contact_id=? AND closed_at IS NULL`, Date.now(), Date.now(), id);
    run(`UPDATE units SET status='available' WHERE status='reserved' AND id IN (SELECT unit_id FROM deals WHERE contact_id=? AND stage='lost')`, id);
    run(`UPDATE deals SET contact_id=NULL, title='Erased customer' WHERE contact_id=?`, id);
    run('UPDATE sends SET contact_id=NULL WHERE contact_id=?', id);
    run('DELETE FROM notifications WHERE link=?', `/contacts/${id}`);
    run(`UPDATE contacts SET name_enc=NULL,phone_enc=NULL,phone_idx=NULL,email_enc=NULL,email_idx=NULL,owner_id=NULL,score=0,sentiment='neutral',needs_routing=0,mode='human',erased_at=? WHERE id=?`, Date.now(), id);
    audit(actor, 'erase', 'contact', id, { reason, recordings: files.length });
    return true;
  });
  if (!ok) return false;
  for (const f of files) fs.rmSync(recordingPath(f), { force: true });
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); // clears the erased values from the write-ahead log too
  fireHooks('contact.erased', { contact_id: id }); broadcast({ type: 'refresh', what: 'contacts' });
  return true;
}
export function exportContact(id) {
  const c = view(get('SELECT * FROM contacts WHERE id=? AND erased_at IS NULL', id)); if (!c) return null;
  const d = (rows, k) => rows.map(({ [k]: v, ...r }) => ({ ...r, text: dec(v) }));
  return { exported_at: new Date().toISOString(), contact: c, channels: all('SELECT channel, ext_enc FROM identities WHERE contact_id=?', id).map(r => ({ channel: r.channel, id: dec(r.ext_enc) })),
    consents: all('SELECT purpose,granted,policy,source,created_at FROM consents WHERE contact_id=? ORDER BY id', id), messages: d(all('SELECT channel,direction,sender,body_enc,created_at FROM messages WHERE contact_id=? ORDER BY id', id), 'body_enc'),
    timeline: d(all('SELECT type,body_enc,created_at FROM events WHERE contact_id=? ORDER BY id', id), 'body_enc'), calls: all('SELECT direction,status,started_at,duration,recording IS NOT NULL recorded FROM calls WHERE contact_id=?', id),
    deals: all('SELECT title,stage,value,created_at FROM deals WHERE contact_id=?', id), tasks: all('SELECT title,due_at,done_at FROM tasks WHERE contact_id=?', id),
    website_visits: all('SELECT p.path,p.seconds,p.created_at FROM page_views p JOIN visitors v ON v.id=p.visitor_id WHERE v.contact_id=?', id) };
}
const expired = () => all(`SELECT id FROM contacts c WHERE erased_at IS NULL AND last_activity_at<? AND NOT EXISTS(SELECT 1 FROM deals d WHERE d.contact_id=c.id AND (d.stage='won' OR d.closed_at IS NULL))`, Date.now() - setting('retention_days') * 864e5);
const oldCalls = () => all('SELECT id, recording FROM calls WHERE recording IS NOT NULL AND created_at<?', Date.now() - setting('recording_days') * 864e5);
export const retentionPreview = () => ({ contacts: expired().length, recordings: oldCalls().length });
export function runRetention(actor = 'system') {
  const c = expired(), r = oldCalls();
  c.forEach(x => eraseContact(x.id, actor, 'retention period ended'));
  r.forEach(x => { fs.rmSync(recordingPath(x.recording), { force: true }); run('UPDATE calls SET recording=NULL WHERE id=?', x.id); });
  run('DELETE FROM visitors WHERE contact_id IS NULL AND created_at<?', Date.now() - setting('retention_days') * 864e5);
  if (r.length) audit(actor, 'purge', 'recordings', null, { count: r.length });
  return { contacts: c.length, recordings: r.length };
}
