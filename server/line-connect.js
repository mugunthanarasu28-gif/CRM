// Connects a LINE Official Account to this computer for testing: `npm run line`.
// LINE can only deliver to a public https address, so this opens a temporary one (Cloudflare quick tunnel).
// The tunnel leads to a small door that passes on signed LINE messages and nothing else: the CRM itself stays private.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { config } from './config.js';

const PATH = '/webhooks/line', MAX = 1024 * 1024;
/** Accepts only POST /webhooks/line carrying a signature. The CRM then checks that signature. */
export function startDoor(target) {
  const srv = http.createServer((req, res) => {
    const sig = req.headers['x-line-signature'], end = s => { if (!res.headersSent) res.writeHead(s); res.end(); };
    if (req.method !== 'POST' || req.url !== PATH || !sig) { req.resume(); return end(404); }
    const parts = []; let size = 0;
    req.on('error', () => {});
    req.on('data', d => { size += d.length; if (size > MAX) { end(413); req.destroy(); } else parts.push(d); });
    req.on('end', async () => {
      try { end((await fetch(target + PATH, { method: 'POST', headers: { 'content-type': 'application/json', 'x-line-signature': sig }, body: Buffer.concat(parts), signal: AbortSignal.timeout(10000) })).status); }
      catch { end(502); } // LINE shows this as an error: the CRM is not running
    });
  });
  return new Promise((ok, no) => { srv.on('error', no); srv.listen(0, '127.0.0.1', () => ok(srv)); });
}
export async function line(method, p, body) {
  const r = await fetch(config.line.api + p, { method, headers: { authorization: `Bearer ${config.line.token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(r.status === 401 ? 'LINE refused the access token. Issue it again and paste the whole token into .env as LINE_ACCESS_TOKEN.' : `LINE answered ${r.status}: ${j.message || 'no details'}`), { status: r.status });
  return j;
}
const wait = ms => new Promise(r => setTimeout(r, ms));
function findCloudflared() {
  const e = process.env, on = (e.PATH || e.Path || '').split(path.delimiter).flatMap(d => [path.join(d, 'cloudflared.exe'), path.join(d, 'cloudflared')]);
  return [e.CLOUDFLARED, ...on, e['ProgramFiles(x86)'] && path.join(e['ProgramFiles(x86)'], 'cloudflared', 'cloudflared.exe'), e.ProgramFiles && path.join(e.ProgramFiles, 'cloudflared', 'cloudflared.exe'), e.LOCALAPPDATA && path.join(e.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe')].find(f => f && fs.existsSync(f));
}
function openTunnel(exe, port) {
  const p = spawn(exe, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  const url = new Promise((ok, no) => {
    let log = ''; const t = setTimeout(() => no(new Error(`No public address after 40 seconds.\n${log.slice(-600)}`)), 40000);
    p.stderr.on('data', d => { log = (log + d).slice(-20000); const u = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/.exec(log)?.[0]; if (u) { clearTimeout(t); ok(u); } });
    p.on('error', no); p.on('exit', c => { clearTimeout(t); no(new Error(`The tunnel stopped (code ${c}).\n${log.slice(-600)}`)); });
  });
  return { p, url };
}

async function main() {
  const say = console.log, crm = `http://127.0.0.1:${config.port}`;
  if (!config.line.secret || !config.line.token) throw new Error('Put LINE_CHANNEL_SECRET and LINE_ACCESS_TOKEN in the .env file first.');
  const bot = await line('GET', '/v2/bot/info'); say(`1. Access token works: "${bot.displayName}" (${bot.basicId})`);
  const empty = '{"events":[]}', sign = crypto.createHmac('sha256', config.line.secret).update(empty).digest('base64');
  const r = await fetch(crm + PATH, { method: 'POST', headers: { 'content-type': 'application/json', 'x-line-signature': sign }, body: empty }).catch(() => null);
  if (!r) throw new Error(`The CRM is not running at ${crm}. Start it with "npm start" in another window.`);
  if (r.status !== 200) throw new Error('The CRM was started before the keys were saved. Restart it, then run this again.');
  say('2. The CRM is running with the same keys');
  const old = await line('GET', '/v2/bot/channel/webhook/endpoint').catch(e => { if (e.status === 404) return {}; throw e; });
  if (old.endpoint && !/\.trycloudflare\.com\//.test(old.endpoint) && !process.argv.includes('--replace')) throw new Error(`This LINE account already sends its messages to ${old.endpoint}. To replace that, run: npm run line -- --replace`);
  const exe = findCloudflared(); if (!exe) throw new Error('cloudflared is not installed. Install it with: winget install --id Cloudflare.cloudflared');
  const door = await startDoor(crm), { p, url } = openTunnel(exe, door.address().port);
  const stop = () => { p.kill(); door.close(); }; process.on('exit', () => p.kill()); for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { stop(); process.exit(0); });
  try {
    const endpoint = (await url) + PATH; say(`3. Temporary public address: ${endpoint}`);
    let t, err;
    for (let i = 0; i < 12; i++) { // a new address takes a few seconds to become reachable
      await wait(5000);
      try { await line('PUT', '/v2/bot/channel/webhook/endpoint', { endpoint }); t = await line('POST', '/v2/bot/channel/webhook/test', { endpoint }); if (t.success || t.statusCode === 401) break; } catch (e) { if (e.status === 401 || e.status === 429) throw e; err = e; }
    }
    if (t?.statusCode === 401) throw new Error('LINE reached the CRM, but the channel secret does not match. Copy "Channel secret" again from Basic settings (the secret and token must come from the same channel).');
    if (!t?.success) throw new Error(`LINE could not reach this computer: ${t ? `${t.reason || ''} ${t.detail || ''}` : err?.message}`);
    say('4. LINE reached the CRM and the channel secret matches');
    const { active } = await line('GET', '/v2/bot/channel/webhook/endpoint');
    say(active ? '5. "Use webhook" is on' : '5. ACTION NEEDED: turn on "Use webhook" in the LINE Developers Console, Messaging API tab');
    say(`\nReady. Add ${bot.basicId} as a friend in LINE and send it a message.\nKeep this window open. Closing it disconnects LINE.`);
    p.on('exit', () => { console.error('The tunnel stopped. Run "npm run line" again.'); process.exit(1); });
  } catch (e) { stop(); throw e; }
}
if (import.meta.main) main().catch(e => { console.error(`\nNot connected. ${e.message}`); process.exit(1); });
