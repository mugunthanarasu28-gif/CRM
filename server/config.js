import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (!process.env.CRM_SKIP_DOTENV && fs.existsSync(path.join(ROOT, '.env'))) process.loadEnvFile(path.join(ROOT, '.env'));

const env = process.env;
export const PROD = env.NODE_ENV === 'production';
export const DATA_DIR = path.resolve(ROOT, env.DATA_DIR || 'data');
for (const d of ['', 'recordings', 'vault']) fs.mkdirSync(path.join(DATA_DIR, d), { recursive: true });

function masterKey() {
  if (env.DATA_KEY) {
    if (!/^[0-9a-f]{64}$/i.test(env.DATA_KEY)) throw new Error('DATA_KEY must be 64 hex characters');
    return Buffer.from(env.DATA_KEY, 'hex');
  }
  if (PROD) throw new Error('DATA_KEY is required in production (64 hex characters, kept away from the database)');
  const f = path.join(DATA_DIR, 'dev-secret.key');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return Buffer.from(fs.readFileSync(f, 'utf8').trim(), 'hex');
}

export const config = {
  port: Number(env.PORT || 4000),
  host: env.HOST || (PROD ? '0.0.0.0' : '127.0.0.1'),
  publicUrl: (env.PUBLIC_URL || `http://localhost:${env.PORT || 4000}`).replace(/\/$/, ''),
  demo: env.DEMO_MODE ? env.DEMO_MODE === '1' : !PROD,
  trustProxy: env.TRUST_PROXY || '',
  key: masterKey(),
  tls: { cert: env.TLS_CERT, key: env.TLS_KEY },
  ai: {
    enabled: env.AI_PROVIDER !== 'offline' && !!(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.AI_PROVIDER === 'claude'),
    model: env.AI_MODEL || 'claude-opus-5-6',
  },
  line: { secret: env.LINE_CHANNEL_SECRET, token: env.LINE_ACCESS_TOKEN, api: env.LINE_API_BASE || 'https://api.line.me' },
  meta: { secret: env.META_APP_SECRET, verify: env.META_VERIFY_TOKEN, pageToken: env.META_PAGE_TOKEN, waToken: env.WHATSAPP_TOKEN, waPhoneId: env.WHATSAPP_PHONE_ID, version: env.META_GRAPH_VERSION || 'v23.0' },
  telegram: { token: env.TELEGRAM_BOT_TOKEN, secret: env.TELEGRAM_WEBHOOK_SECRET },
  tiktok: { secret: env.TIKTOK_CLIENT_SECRET },
  google: { leadKey: env.GOOGLE_LEAD_KEY },
  voice: { twilioToken: env.TWILIO_AUTH_TOKEN },
  smtp: { url: env.SMTP_URL, from: env.SMTP_FROM },
  iceServers: env.ICE_SERVERS ? JSON.parse(env.ICE_SERVERS) : [],
  scrapeAllowHosts: (env.SCRAPE_ALLOW_HOSTS || '').split(',').filter(Boolean),
};
