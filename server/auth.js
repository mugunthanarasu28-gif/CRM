import { all, get, insert, run, audit } from './db.js';
import { checkPassword, sha, token } from './crypto.js';
import { config, PROD } from './config.js';

/** Who may use what. Record-level limits (own / team / all) are in scope() below. */
export const PERMISSIONS = {
  agent: ['contacts', 'inbox', 'deals', 'tasks', 'calls', 'adcopy', 'units', 'dashboard'],
  manager: ['contacts', 'inbox', 'deals', 'tasks', 'calls', 'adcopy', 'units', 'units.edit', 'dashboard', 'analytics', 'marketing', 'brokers', 'routing', 'integrations'],
  executive: ['contacts', 'inbox', 'deals', 'tasks', 'calls', 'adcopy', 'units', 'units.edit', 'dashboard', 'analytics', 'marketing', 'brokers', 'routing', 'integrations', 'intel', 'privacy', 'users', 'apikeys'],
  broker: ['portal'],
};
export class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
export const bad = msg => new HttpError(400, msg);
export const can = (u, p) => PERMISSIONS[u.role].includes(p);

/** SQL limiting rows to what this user may see. `col` is the owner column. */
export function scope(u, col) {
  if (u.role === 'executive') return ['1=1', []];
  if (u.role === 'manager') return [`(${col} IS NULL OR ${col} IN (SELECT id FROM users WHERE team_id IS ?))`, [u.team_id]];
  return [`${col}=?`, [u.id]];
}

const DAY = 864e5, COOKIE = 'crm_session';
export function sessionUser(cookieHeader) {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`).exec(cookieHeader || '');
  if (!m) return null;
  const u = get(`SELECT u.*, t.name team FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN teams t ON t.id=u.team_id WHERE s.token_hash=? AND s.expires_at>? AND u.active=1`, sha(m[1]), Date.now());
  return u ? { ...u, tokenHash: sha(m[1]) } : null;
}
export const publicUser = u => ({ id: u.id, name: u.name, email: u.email, role: u.role, team: u.team, team_id: u.team_id, broker_id: u.broker_id, available: !!u.available, languages: JSON.parse(u.languages), specialties: JSON.parse(u.specialties), permissions: PERMISSIONS[u.role] });

const fails = new Map();
const DUMMY = '00000000000000000000000000000000:' + '00'.repeat(64);
export async function login(req, res) {
  const email = String(req.body?.email || '').trim().toLowerCase(), pw = String(req.body?.password || '');
  const key = `${req.ip}|${email}`, f = fails.get(key);
  if (f && f.n >= 8 && f.until > Date.now()) throw new HttpError(429, 'Too many attempts. Wait 15 minutes and try again.');
  const u = get('SELECT * FROM users WHERE email=? AND active=1', email);
  const ok = await checkPassword(pw, u?.pass_hash || DUMMY); // same work either way, so timing does not reveal accounts
  if (!u || !ok) {
    fails.set(key, { n: (f && f.until > Date.now() ? f.n : 0) + 1, until: Date.now() + 9e5 });
    if (fails.size > 5000) fails.clear();
    audit('anonymous', 'login_failed', 'user', u?.id);
    throw new HttpError(401, 'That email and password do not match.');
  }
  fails.delete(key);
  const t = token();
  insert('sessions', { token_hash: sha(t), user_id: u.id, expires_at: Date.now() + DAY });
  run('DELETE FROM sessions WHERE expires_at<?', Date.now());
  audit(u.id, 'login', 'user', u.id);
  res.cookie(COOKIE, t, { httpOnly: true, sameSite: 'lax', secure: PROD || config.publicUrl.startsWith('https'), maxAge: DAY, path: '/' });
  return publicUser({ ...u, team: get('SELECT name FROM teams WHERE id=?', u.team_id)?.name });
}
export function logout(req, res) { run('DELETE FROM sessions WHERE token_hash=?', req.user.tokenHash); res.clearCookie(COOKIE, { path: '/' }); }

export function requireUser(req, _res, next) {
  const u = sessionUser(req.headers.cookie);
  if (!u) return next(new HttpError(401, 'Please sign in.'));
  // A custom header cannot be added by another site's form, which blocks CSRF.
  if (!['GET', 'HEAD'].includes(req.method) && req.get('x-crm') !== '1') return next(new HttpError(403, 'Missing X-CRM header.'));
  req.user = u; next();
}
export const need = p => (req, _res, next) => next(can(req.user, p) ? undefined : new HttpError(403, 'Your role does not have access to this.'));
export const managers = teamId => all(`SELECT id FROM users WHERE role='manager' AND active=1 AND (team_id IS ? OR ? IS NULL)`, teamId ?? null, teamId ?? null).map(r => r.id);
