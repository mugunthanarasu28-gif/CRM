import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { DATA_DIR } from './config.js';

export const db = new DatabaseSync(path.join(DATA_DIR, 'crm.db'));
// secure_delete overwrites erased rows, so "forgotten" data is not left in free pages.
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA busy_timeout=5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS teams(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS commission_tiers(id INTEGER PRIMARY KEY, name TEXT NOT NULL, min_sales INTEGER NOT NULL, rate REAL NOT NULL);
CREATE TABLE IF NOT EXISTS brokers(id INTEGER PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL CHECK(type IN('agency','independent')), status TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, pass_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN('agent','manager','executive','broker')), team_id INTEGER REFERENCES teams(id), broker_id INTEGER REFERENCES brokers(id),
  languages TEXT NOT NULL DEFAULT '[]', specialties TEXT NOT NULL DEFAULT '[]', available INTEGER NOT NULL DEFAULT 1, max_open INTEGER NOT NULL DEFAULT 30, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS push_subs(endpoint TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), sub TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY, name TEXT NOT NULL, site INTEGER NOT NULL DEFAULT 1, type TEXT NOT NULL, location TEXT NOT NULL, description TEXT NOT NULL, facilities TEXT NOT NULL, completion TEXT NOT NULL, hue INTEGER NOT NULL DEFAULT 200);
CREATE TABLE IF NOT EXISTS units(id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id), code TEXT NOT NULL, layout TEXT NOT NULL, bedrooms INTEGER NOT NULL, bathrooms INTEGER NOT NULL, size_sqm REAL NOT NULL, floor INTEGER, price INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'available' CHECK(status IN('available','reserved','sold')), UNIQUE(project_id,code));
CREATE TABLE IF NOT EXISTS knowledge(id INTEGER PRIMARY KEY, project_id INTEGER REFERENCES projects(id), title TEXT NOT NULL, body TEXT NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS ads(id INTEGER PRIMARY KEY, platform TEXT NOT NULL, name TEXT NOT NULL, project_id INTEGER REFERENCES projects(id), daily_budget REAL NOT NULL, bid REAL NOT NULL, target_cpl REAL NOT NULL, auto_bid INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'active');
CREATE TABLE IF NOT EXISTS ad_metrics(ad_id INTEGER NOT NULL REFERENCES ads(id), day TEXT NOT NULL, impressions INTEGER NOT NULL, clicks INTEGER NOT NULL, spend REAL NOT NULL, leads INTEGER NOT NULL, PRIMARY KEY(ad_id,day));
CREATE TABLE IF NOT EXISTS bid_changes(id INTEGER PRIMARY KEY, ad_id INTEGER NOT NULL REFERENCES ads(id), old_bid REAL NOT NULL, new_bid REAL NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS contacts(id INTEGER PRIMARY KEY, name_enc TEXT, phone_enc TEXT, email_enc TEXT, phone_idx TEXT, email_idx TEXT,
  language TEXT NOT NULL DEFAULT 'en', inquiry_type TEXT NOT NULL DEFAULT 'buy', source TEXT NOT NULL, ad_id INTEGER REFERENCES ads(id), broker_id INTEGER REFERENCES brokers(id),
  owner_id INTEGER REFERENCES users(id), mode TEXT NOT NULL DEFAULT 'human' CHECK(mode IN('ai','human')), score INTEGER NOT NULL DEFAULT 0, sentiment TEXT NOT NULL DEFAULT 'neutral',
  needs_routing INTEGER NOT NULL DEFAULT 0, last_channel TEXT, created_at INTEGER NOT NULL, last_activity_at INTEGER NOT NULL, erased_at INTEGER);
CREATE INDEX IF NOT EXISTS ix_contact_phone ON contacts(phone_idx); CREATE INDEX IF NOT EXISTS ix_contact_email ON contacts(email_idx); CREATE INDEX IF NOT EXISTS ix_contact_owner ON contacts(owner_id);
CREATE TABLE IF NOT EXISTS identities(channel TEXT NOT NULL, ext_idx TEXT NOT NULL, ext_enc TEXT NOT NULL, contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE, PRIMARY KEY(channel,ext_idx));
CREATE INDEX IF NOT EXISTS ix_ident_contact ON identities(contact_id);
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE, channel TEXT NOT NULL, direction TEXT NOT NULL CHECK(direction IN('in','out')),
  sender TEXT NOT NULL CHECK(sender IN('customer','agent','ai','campaign')), user_id INTEGER REFERENCES users(id), body_enc TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'received', error TEXT, external_id TEXT, thread TEXT, sources TEXT, created_at INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS ux_msg_ext ON messages(channel,external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_msg_contact ON messages(contact_id,created_at);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE, type TEXT NOT NULL, body_enc TEXT NOT NULL, user_id INTEGER REFERENCES users(id), created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ix_event_contact ON events(contact_id,created_at);
CREATE TABLE IF NOT EXISTS assignments(id INTEGER PRIMARY KEY, contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id), reason TEXT NOT NULL, round INTEGER NOT NULL,
  assigned_at INTEGER NOT NULL, respond_by INTEGER NOT NULL, responded_at INTEGER, status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN('waiting','responded','missed','replaced')));
CREATE INDEX IF NOT EXISTS ix_assign ON assignments(status,respond_by); CREATE INDEX IF NOT EXISTS ix_assign_c ON assignments(contact_id);

CREATE TABLE IF NOT EXISTS deals(id INTEGER PRIMARY KEY, contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL, unit_id INTEGER REFERENCES units(id), title TEXT NOT NULL, stage TEXT NOT NULL, value INTEGER NOT NULL DEFAULT 0,
  owner_id INTEGER REFERENCES users(id), broker_id INTEGER REFERENCES brokers(id), source TEXT, ad_id INTEGER REFERENCES ads(id), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, closed_at INTEGER);
CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY, contact_id INTEGER REFERENCES contacts(id) ON DELETE CASCADE, deal_id INTEGER REFERENCES deals(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id), title TEXT NOT NULL, due_at INTEGER NOT NULL, done_at INTEGER, reminded INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), title TEXT NOT NULL, body TEXT NOT NULL, link TEXT, read_at INTEGER, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS calls(id INTEGER PRIMARY KEY, contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE, user_id INTEGER REFERENCES users(id), direction TEXT NOT NULL DEFAULT 'out', token_hash TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'ringing', consented_at INTEGER, started_at INTEGER, ended_at INTEGER, duration INTEGER, recording TEXT, created_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS visitors(id TEXT PRIMARY KEY, contact_id INTEGER REFERENCES contacts(id) ON DELETE CASCADE, site INTEGER NOT NULL, source TEXT, ad_id INTEGER REFERENCES ads(id), analytics INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS page_views(id INTEGER PRIMARY KEY, visitor_id TEXT NOT NULL REFERENCES visitors(id) ON DELETE CASCADE, project_id INTEGER REFERENCES projects(id), path TEXT NOT NULL, bedrooms INTEGER, seconds INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ix_pv ON page_views(visitor_id);

CREATE TABLE IF NOT EXISTS segments(id INTEGER PRIMARY KEY, name TEXT NOT NULL, rules TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS campaigns(id INTEGER PRIMARY KEY, name TEXT NOT NULL, segment_id INTEGER NOT NULL REFERENCES segments(id), channel TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', start_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS variants(id INTEGER PRIMARY KEY, campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE, label TEXT NOT NULL, subject TEXT, body TEXT NOT NULL, url TEXT);
CREATE TABLE IF NOT EXISTS sends(id INTEGER PRIMARY KEY, campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE, variant_id INTEGER NOT NULL REFERENCES variants(id) ON DELETE CASCADE, contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL, token TEXT NOT NULL UNIQUE, status TEXT NOT NULL, sent_at INTEGER NOT NULL, clicked_at INTEGER, replied_at INTEGER, UNIQUE(campaign_id,contact_id));

CREATE TABLE IF NOT EXISTS competitors(id INTEGER PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, own INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS snapshots(id INTEGER PRIMARY KEY, competitor_id INTEGER NOT NULL REFERENCES competitors(id) ON DELETE CASCADE, status TEXT NOT NULL, error TEXT, hash TEXT, title TEXT, prices TEXT, promos TEXT, changes TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS insights(id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, priority TEXT NOT NULL, engine TEXT NOT NULL, created_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS commissions(id INTEGER PRIMARY KEY, deal_id INTEGER NOT NULL UNIQUE REFERENCES deals(id), broker_id INTEGER NOT NULL REFERENCES brokers(id), tier TEXT NOT NULL, rate REAL NOT NULL, amount INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','approved','paid','cancelled')), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS vault(id INTEGER PRIMARY KEY, project_id INTEGER REFERENCES projects(id), kind TEXT NOT NULL, title TEXT NOT NULL, filename TEXT NOT NULL, mime TEXT NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1, shared INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS consents(id INTEGER PRIMARY KEY, contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE, purpose TEXT NOT NULL, granted INTEGER NOT NULL, policy TEXT NOT NULL, source TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ix_consent ON consents(contact_id,purpose,id);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, entity TEXT NOT NULL, entity_id TEXT, detail TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS api_keys(id INTEGER PRIMARY KEY, name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, hint TEXT NOT NULL, scopes TEXT NOT NULL, last_used_at INTEGER, revoked_at INTEGER, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS hooks(id INTEGER PRIMARY KEY, url TEXT NOT NULL, events TEXT NOT NULL, secret_enc TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, last_status TEXT, created_at INTEGER NOT NULL);
`);

const cache = new Map();
const stmt = sql => { let s = cache.get(sql); if (!s) cache.set(sql, s = db.prepare(sql)); return s; };
export const all = (sql, ...p) => stmt(sql).all(...p);
export const get = (sql, ...p) => stmt(sql).get(...p);
export const run = (sql, ...p) => stmt(sql).run(...p);
/** Column names must come from code, never from a request. */
export const insert = (table, row) => {
  const k = Object.keys(row);
  return Number(run(`INSERT INTO ${table}(${k.join(',')}) VALUES(${k.map(() => '?').join(',')})`, ...k.map(x => row[x] ?? null)).lastInsertRowid);
};
export const update = (table, id, row) => {
  const k = Object.keys(row);
  if (k.length) run(`UPDATE ${table} SET ${k.map(x => x + '=?').join(',')} WHERE id=?`, ...k.map(x => row[x] ?? null), id);
};
let depth = 0;
/** fn must be synchronous. */
export function tx(fn) {
  if (depth) return fn();
  db.exec('BEGIN IMMEDIATE'); depth++;
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
  finally { depth--; }
}

const DEFAULTS = { sla_minutes: 5, ai_enabled: true, retention_days: 730, recording_days: 180, policy_version: '2026-01', max_open_default: 30, bid_step_pct: 15 };
export const setting = k => { const r = get('SELECT value FROM settings WHERE key=?', k); return r ? JSON.parse(r.value) : DEFAULTS[k]; };
export const setSetting = (k, v) => run('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, JSON.stringify(v));
export const settings = () => Object.fromEntries(Object.keys(DEFAULTS).map(k => [k, setting(k)]));
export const audit = (actor, action, entity, id, detail) => insert('audit', { actor: String(actor), action, entity, entity_id: id == null ? null : String(id), detail: detail ? JSON.stringify(detail) : null, created_at: Date.now() });
