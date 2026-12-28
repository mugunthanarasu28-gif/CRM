import express from 'express';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { config, ROOT } from './config.js';
import { all, get, run, update, setting, setSetting } from './db.js';
import { sha } from './crypto.js';
import { sessionUser } from './auth.js';
import { api } from './routes/api.js';
import { pub } from './routes/public.js';
import { sockets, emit, notify, broadcast } from './services/realtime.js';
import { escalate, addEvent, logConsent, markResponded } from './services/contacts.js';
import { runCampaigns, optimizeBids } from './services/marketing.js';
import { runIntel } from './services/intel.js';
import { runRetention } from './services/privacy.js';

export function createServer() {
  const app = express();
  app.disable('x-powered-by'); if (config.trustProxy) app.set('trust proxy', config.trustProxy);
  app.use((_q, res, next) => { res.set({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'strict-origin-when-cross-origin', 'permissions-policy': 'camera=(), geolocation=(), microphone=(self)',
    'content-security-policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`, ...(config.publicUrl.startsWith('https') ? { 'strict-transport-security': 'max-age=31536000' } : {}) }); next(); });
  app.use(express.json({ limit: '1mb', verify: (req, _r, buf) => { req.rawBody = buf; } }));
  app.get('/health', (_q, res) => res.json({ ok: !!get('SELECT 1 ok').ok }));
  app.use((req, _r, next) => { req.body ??= {}; next(); });
  app.use(pub);
  app.use('/api', (_q, res, next) => { res.set('cache-control', 'no-store'); next(); }, api, (_q, res) => res.status(404).json({ error: 'No such endpoint.' }));
  const dist = path.join(ROOT, 'dist');
  app.use(express.static(dist, { index: false }));
  app.get('/{*any}', (_q, res) => { const f = path.join(dist, 'index.html'); fs.existsSync(f) ? res.sendFile(f) : res.status(503).send('The web app is not built yet. Run: npm run build'); });
  app.use((err, req, res, _next) => { const s = err.status || err.statusCode || 500; if (s >= 500) console.error('[error]', req.method, req.path, err); if (!res.headersSent) res.status(s).json({ error: s >= 500 ? 'Something went wrong on our side. Please try again.' : err.message }); });

  const server = config.tls.cert ? https.createServer({ cert: fs.readFileSync(config.tls.cert), key: fs.readFileSync(config.tls.key) }, app) : http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 }), rooms = new Map(); // callId -> customer socket
  server.on('upgrade', (req, sock, head) => {
    const u = new URL(req.url, 'http://x'), origin = req.headers.origin;
    const refuse = () => { sock.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); sock.destroy(); };
    // Only pages from this same site may open a live connection.
    if (!origin || !URL.canParse(origin) || (new URL(origin).host !== req.headers.host && origin !== config.publicUrl)) return refuse();
    if (u.pathname === '/ws') { const user = sessionUser(req.headers.cookie); if (!user) return refuse(); wss.handleUpgrade(req, sock, head, ws => staff(ws, user)); }
    else if (u.pathname === '/ws/call') { const k = get(`SELECT * FROM calls WHERE token_hash=? AND status='ringing' AND created_at>?`, sha(u.searchParams.get('token') || ''), Date.now() - 864e5); if (!k) return refuse(); wss.handleUpgrade(req, sock, head, ws => customer(ws, k)); }
    else refuse();
  });
  const parse = d => { try { return JSON.parse(d); } catch { return null; } };
  const beat = ws => { ws.alive = true; ws.on('pong', () => { ws.alive = true; }); ws.on('error', () => {}); };
  const pulse = setInterval(() => wss.clients.forEach(ws => { if (!ws.alive) return ws.terminate(); ws.alive = false; ws.ping(); }), 30000); pulse.unref();
  function finish(id) {
    const k = get('SELECT * FROM calls WHERE id=?', id); if (!k || ['ended', 'missed'].includes(k.status)) return;
    const now = Date.now(), ok = !!k.started_at; update('calls', id, { status: ok ? 'ended' : 'missed', ended_at: now, duration: ok ? Math.round((now - k.started_at) / 1000) : 0 });
    rooms.get(id)?.send(JSON.stringify({ end: true })); rooms.get(id)?.close(); rooms.delete(id); emit(k.user_id, { type: 'call', callId: id, data: { end: true } }); broadcast({ type: 'refresh', what: 'messages', contactId: k.contact_id });
  }
  function staff(ws, user) {
    beat(ws); if (user.role === 'broker') { ws.on('message', () => {}); }
    if (!sockets.has(user.id)) sockets.set(user.id, new Set()); sockets.get(user.id).add(ws);
    const calls = new Set();
    ws.on('close', () => { const s = sockets.get(user.id); s?.delete(ws); if (!s?.size) sockets.delete(user.id); calls.forEach(finish); });
    ws.on('message', d => {
      const m = parse(d); if (m?.type !== 'call') return;
      const k = get('SELECT * FROM calls WHERE id=? AND user_id=?', Number(m.callId) || 0, user.id); if (!k) return;
      calls.add(k.id);
      if (m.data?.end) return finish(k.id);
      if (m.data?.ready && rooms.has(k.id)) return ws.send(JSON.stringify({ type: 'call', callId: k.id, data: { joined: true } })); // the customer was already waiting
      if (m.data?.connected) { if (!k.started_at) { update('calls', k.id, { status: 'connected', started_at: Date.now() }); markResponded(k.contact_id, user.id); } return; }
      if (rooms.get(k.id)?.readyState === 1) rooms.get(k.id).send(JSON.stringify(m.data));
    });
  }
  function customer(ws, k) {
    beat(ws); rooms.get(k.id)?.close(); rooms.set(k.id, ws);
    // The join page says the call is recorded, and connects only after the customer agrees.
    if (!k.consented_at) { update('calls', k.id, { consented_at: Date.now() }); if (k.direction === 'out') logConsent(k.contact_id, 'recording', true, 'call page'); addEvent(k.contact_id, 'consent', 'Agreed to call recording'); }
    emit(k.user_id, { type: 'call', callId: k.id, data: { joined: true } });
    ws.on('message', d => { const m = parse(d); if (m?.end) finish(k.id); else if (m && (m.sdp || m.ice)) emit(k.user_id, { type: 'call', callId: k.id, data: { sdp: m.sdp, ice: m.ice } }); });
    ws.on('close', () => { if (rooms.get(k.id) === ws) { rooms.delete(k.id); finish(k.id); } });
  }
  server.on('close', () => clearInterval(pulse));
  return server;
}

/** Everything that runs without anyone pressing a button. */
export function startScheduler() {
  const safe = (n, f) => Promise.resolve().then(f).catch(e => console.error(`[${n}]`, e.message));
  const daily = (k, f) => { if (Date.now() - (setting(k) || 0) > 864e5) { setSetting(k, Date.now()); return safe(k, f); } };
  const tick = () => {
    safe('escalate', () => escalate()); safe('campaigns', runCampaigns);
    safe('tasks', () => { for (const t of all('SELECT * FROM tasks WHERE done_at IS NULL AND reminded=0 AND due_at<?', Date.now() + 15 * 6e4)) { run('UPDATE tasks SET reminded=1 WHERE id=?', t.id); notify(t.user_id, 'Task due', 'A task needs your attention.', '/tasks'); } });
    safe('calls', () => run(`UPDATE calls SET status='missed', ended_at=? WHERE status='ringing' AND created_at<?`, Date.now(), Date.now() - 864e5));
    daily('last_bids', optimizeBids); daily('last_retention', () => runRetention()); daily('last_intel', runIntel);
  };
  setTimeout(tick, 1500).unref(); return setInterval(tick, 10000);
}
