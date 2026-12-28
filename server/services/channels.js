// One inbox for every channel: verifies and reads platform webhooks, sends replies back out.
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { config } from '../config.js';
import { all, get, update, setting } from '../db.js';
import { dec, blind, safeEqual } from '../crypto.js';
import * as C from './contacts.js';
import { answer } from './assistant.js';

export const channelStatus = () => ({
  website_1: [true, 'Built in'], website_2: [true, 'Built in'],
  line: [!!(config.line.secret && config.line.token), 'LINE_CHANNEL_SECRET, LINE_ACCESS_TOKEN'],
  whatsapp: [!!(config.meta.secret && config.meta.waToken && config.meta.waPhoneId), 'META_APP_SECRET, META_VERIFY_TOKEN, WHATSAPP_TOKEN, WHATSAPP_PHONE_ID'],
  telegram: [!!(config.telegram.token && config.telegram.secret), 'TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET'],
  facebook: [!!(config.meta.secret && config.meta.pageToken), 'META_APP_SECRET, META_VERIFY_TOKEN, META_PAGE_TOKEN'],
  instagram: [!!(config.meta.secret && config.meta.pageToken), 'META_APP_SECRET, META_VERIFY_TOKEN, META_PAGE_TOKEN'],
  tiktok: [!!config.tiktok.secret, 'TIKTOK_CLIENT_SECRET'],
  google_ads: [!!config.google.leadKey, 'GOOGLE_LEAD_KEY'],
  google_seo: [true, 'Read from website visits'], google_business: [true, 'Read from website visits (link tagged utm_source=google_business)'],
  phone: [!!config.voice.twilioToken, 'TWILIO_AUTH_TOKEN'], email: [!!config.smtp.url, 'SMTP_URL, SMTP_FROM'],
});
const live = ch => channelStatus()[ch]?.[0];

async function post(url, body, headers = {}) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw Object.assign(new Error(`${new URL(url).hostname} answered ${r.status}: ${(await r.text()).slice(0, 200)}`), { status: r.status });
}
const graph = p => `https://graph.facebook.com/${config.meta.version}/${p}`;
const meta = (to, text) => post(graph('me/messages'), { recipient: { id: to }, messaging_type: 'RESPONSE', message: { text } }, { authorization: `Bearer ${config.meta.pageToken}` });
let mailer;
/** Answers with the free reply token when there is one. It works once, for about a minute; LINE answers 400 after that and the message goes out as a (counted) push. */
async function line(to, text, _subject, replyToken) {
  const messages = [{ type: 'text', text: text.slice(0, 5000) }], go = (kind, body) => post(`${config.line.api}/v2/bot/message/${kind}`, { ...body, messages }, { authorization: `Bearer ${config.line.token}` });
  if (replyToken) try { return await go('reply', { replyToken }); } catch (e) { if (e.status !== 400) throw e; }
  return go('push', { to });
}
async function lineName(id) {
  try { const r = await fetch(`${config.line.api}/v2/bot/profile/${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${config.line.token}` }, signal: AbortSignal.timeout(5000) }); return r.ok ? (await r.json()).displayName : undefined; } catch { return undefined; }
}
const SEND = {
  line,
  whatsapp: (to, text) => post(graph(`${config.meta.waPhoneId}/messages`), { messaging_product: 'whatsapp', to, type: 'text', text: { body: text.slice(0, 4096) } }, { authorization: `Bearer ${config.meta.waToken}` }),
  telegram: (to, text) => post(`https://api.telegram.org/bot${config.telegram.token}/sendMessage`, { chat_id: to, text: text.slice(0, 4096) }),
  facebook: meta, instagram: meta,
  phone: () => { throw new Error('Phone replies are spoken during the call'); },
  email: (to, text, subject) => { mailer ||= nodemailer.createTransport(config.smtp.url); return mailer.sendMail({ from: config.smtp.from, to, subject: subject || 'Message from our team', text }); },
};
export const canReply = ch => (ch in SEND && ch !== 'phone') || /^website_/.test(ch);

/** Sends and records a message. Without platform credentials it is recorded as "simulated", never as sent. */
export async function sendMessage({ contactId, channel, body, sender, userId, subject, sources, replyToken }) {
  const c = get('SELECT * FROM contacts WHERE id=? AND erased_at IS NULL', contactId);
  if (!c) throw new Error('Contact not found');
  let status = 'sent', error = null, thread = null;
  if (/^website_/.test(channel)) thread = get('SELECT thread FROM messages WHERE contact_id=? AND channel=? AND thread IS NOT NULL ORDER BY id DESC LIMIT 1', contactId, channel)?.thread;
  else if (channel === 'phone' && sender === 'ai') status = 'sent'; // spoken on the call itself
  else {
    const to = channel === 'email' ? dec(c.email_enc) : dec(get('SELECT ext_enc FROM identities WHERE contact_id=? AND channel=? LIMIT 1', contactId, channel)?.ext_enc) || (channel === 'whatsapp' ? dec(c.phone_enc)?.slice(1) : null);
    if (!SEND[channel]) { status = 'failed'; error = 'This channel cannot receive replies'; }
    else if (!to) { status = 'failed'; error = 'No address for this customer on this channel'; }
    else if (!live(channel)) status = 'simulated';
    else try { await SEND[channel](to, body, subject, replyToken); } catch (e) { status = 'failed'; error = e.message.slice(0, 300); }
  }
  const id = C.addMessage({ contactId, channel, direction: 'out', sender, userId, body, status, error, thread, sources });
  return { id, status, error };
}

/** Every incoming customer message, from any channel, goes through here. */
export async function receive({ channel, externalId, messageId, text, name, phone, email, language, inquiry_type, ad_id, visitorId, source, project_id, replyToken, form = false }) {
  text = String(text || '').trim().slice(0, 4000);
  if (messageId && get('SELECT 1 FROM messages WHERE channel=? AND external_id=?', channel, messageId)) return { duplicate: true };
  if (channel === 'line' && !name && live('line') && !get('SELECT 1 FROM identities WHERE channel=? AND ext_idx=?', channel, blind(`${channel}:${externalId}`))) name = await lineName(externalId);
  if (!form && !phone) phone = /(?:\+|\b0)\d[\d\s-]{7,14}\d/.exec(text)?.[0];
  if (!form && !email) email = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i.exec(text)?.[0];
  const talk = setting('ai_enabled') && !form;
  const { id, created } = C.upsertContact({ channel, externalId, name, phone, email, language: C.detectLanguage(text) || language, inquiry_type, ad_id, visitorId, source, mode: talk ? 'ai' : 'human' });
  if (text) { const m = C.addMessage({ contactId: id, channel, direction: 'in', sender: 'customer', body: text, externalId: messageId, thread: visitorId }); if (m == null) return { duplicate: true }; }
  const c = get('SELECT * FROM contacts WHERE id=?', id);

  if (form || c.mode === 'human' || !setting('ai_enabled')) { needPerson(c, created || form ? 'New lead' : 'Customer wrote again'); return { contactId: id, created, reply: null }; }
  const history = all(`SELECT direction, body_enc FROM messages WHERE contact_id=? AND channel=? AND thread IS ? ORDER BY id DESC LIMIT 11`, id, channel, visitorId ?? null).reverse().slice(0, -1).map(m => ({ direction: m.direction, body: dec(m.body_enc) }));
  const a = await answer({ text, language: c.language, name: dec(c.name_enc), history, score: c.score, projectId: project_id });
  const now = get('SELECT * FROM contacts WHERE id=? AND erased_at IS NULL', id);
  if (!now) return { contactId: null };
  update('contacts', id, { score: a.score, sentiment: a.sentiment });
  if (now.mode === 'human') return { contactId: id, reply: null }; // a person took over while the reply was being written
  await sendMessage({ contactId: id, channel, body: a.reply, sender: 'ai', sources: a.sources, replyToken });
  if (a.handoff) { C.addEvent(id, 'handoff', `Assistant handed over: ${a.handoff}`); needPerson(get('SELECT * FROM contacts WHERE id=?', id), `Assistant handover (${a.handoff})`); }
  return { contactId: id, created, reply: a.reply, handoff: a.handoff, engine: a.engine };
}
function needPerson(c, why) {
  if (get(`SELECT 1 FROM assignments WHERE contact_id=? AND status='waiting'`, c.id)) return;
  const owner = c.owner_id && get(`SELECT id FROM users WHERE id=? AND role='agent' AND active=1 AND available=1`, c.owner_id);
  owner ? C.assign(c.id, owner.id, why) : C.route(c.id, why);
}

/* ---------- webhook readers. Each checks the platform's signature and refuses anything unsigned. ---------- */
const mac = (alg, key, data, enc) => crypto.createHmac(alg, key).update(data).digest(enc);
const deny = m => Object.assign(new Error(m), { status: 401 });
const lead = f => { const g = (...k) => { for (const n of k) if (f[n]) return f[n]; }; return { name: g('full_name', 'name', 'FULL_NAME') || [f.first_name, f.last_name].filter(Boolean).join(' '), phone: g('phone_number', 'phone', 'PHONE_NUMBER'), email: g('email', 'EMAIL'), text: g('message', 'question', 'comments') }; };

const FILES = { image: 'Photo', video: 'Video', audio: 'Voice message', file: 'File', location: 'Location' };
export const webhooks = {
  line(req) {
    if (!config.line.secret || !safeEqual(req.get('x-line-signature'), mac('sha256', config.line.secret, req.rawBody, 'base64'))) throw deny('bad signature');
    // One-to-one chats only. Files are noted so nobody misses them; the file itself stays in LINE. Stickers are ignored.
    const text = m => m.type === 'text' ? m.text : FILES[m.type] && `[${FILES[m.type]} sent in LINE. Open the LINE app to see it.]`;
    return (req.body.events || []).filter(e => e.type === 'message' && e.mode !== 'standby' && e.source?.userId && !e.source.groupId && !e.source.roomId && text(e.message)).map(e => ({ channel: 'line', externalId: e.source.userId, messageId: e.message.id, text: text(e.message), replyToken: e.replyToken }));
  },
  telegram(req) {
    if (!config.telegram.secret || !safeEqual(req.get('x-telegram-bot-api-secret-token'), config.telegram.secret)) throw deny('bad secret');
    const m = req.body.message;
    return m?.text && m.chat?.type === 'private' ? [{ channel: 'telegram', externalId: String(m.chat.id), messageId: `${m.chat.id}:${m.message_id}`, text: m.text, name: [m.from?.first_name, m.from?.last_name].filter(Boolean).join(' ') }] : [];
  },
  async meta(req) {
    if (!config.meta.secret || !safeEqual(req.get('x-hub-signature-256'), 'sha256=' + mac('sha256', config.meta.secret, req.rawBody, 'hex'))) throw deny('bad signature');
    const out = [], kind = req.body.object;
    for (const e of req.body.entry || []) {
      for (const ch of e.changes || []) {
        if (ch.field === 'messages' && kind === 'whatsapp_business_account') for (const m of ch.value.messages || []) if (m.type === 'text') out.push({ channel: 'whatsapp', externalId: m.from, messageId: m.id, text: m.text.body, phone: '+' + m.from, name: ch.value.contacts?.find(c => c.wa_id === m.from)?.profile?.name });
        if (ch.field === 'leadgen') {
          const r = await fetch(graph(String(ch.value.leadgen_id).replace(/\D/g, '')), { headers: { authorization: `Bearer ${config.meta.pageToken}` }, signal: AbortSignal.timeout(15000) });
          if (!r.ok) throw new Error(`Could not read Facebook lead: ${r.status}`);
          const f = Object.fromEntries((await r.json()).field_data.map(x => [x.name, x.values?.[0]]));
          out.push({ channel: 'facebook', externalId: `lead:${ch.value.leadgen_id}`, form: true, ...lead(f) });
        }
      }
      for (const m of e.messaging || []) if (m.message?.text && !m.message.is_echo) out.push({ channel: kind === 'instagram' ? 'instagram' : 'facebook', externalId: m.sender.id, messageId: m.message.mid, text: m.message.text });
    }
    return out;
  },
  tiktok(req) {
    const p = Object.fromEntries(String(req.get('tiktok-signature') || '').split(',').map(x => x.split('=')));
    if (!config.tiktok.secret || !(Math.abs(Date.now() / 1000 - p.t) < 300) || !safeEqual(p.s, mac('sha256', config.tiktok.secret, `${p.t}.${req.rawBody}`, 'hex'))) throw deny('bad signature');
    const c = typeof req.body.content === 'string' ? JSON.parse(req.body.content) : req.body.content || req.body;
    return [{ channel: 'tiktok', externalId: `lead:${c.lead_id || c.id || crypto.randomUUID()}`, form: true, ...lead(c.fields || c) }];
  },
  google(req) {
    if (!config.google.leadKey || !safeEqual(req.body.google_key, config.google.leadKey)) throw deny('bad key');
    return [{ channel: 'google_ads', externalId: `lead:${req.body.lead_id}`, form: true, ...lead(Object.fromEntries((req.body.user_column_data || []).map(x => [x.column_id, x.string_value]))) }];
  },
};
const xml = s => s.replace(/[<>&"']/g, c => `&#${c.charCodeAt(0)};`);
/** Phone calls answered by the assistant (Twilio-compatible voice webhook). */
export async function voice(req) {
  const signed = config.publicUrl + req.originalUrl + Object.keys(req.body).sort().map(k => k + req.body[k]).join('');
  if (!config.voice.twilioToken || !safeEqual(req.get('x-twilio-signature'), mac('sha1', config.voice.twilioToken, signed, 'base64'))) throw deny('bad signature');
  const gather = t => `<Gather input="speech" language="en-US" speechTimeout="auto" action="/webhooks/voice" method="POST"><Say>${xml(t)}</Say></Gather><Say>Thank you for calling. Goodbye.</Say>`;
  let body;
  if (!req.body.SpeechResult) body = gather('Hello, you have reached our property assistant. This call may be recorded. How can I help?');
  else {
    const r = await receive({ channel: 'phone', externalId: req.body.From, phone: req.body.From, text: req.body.SpeechResult });
    body = r.handoff || !r.reply ? `<Say>${xml(r.reply || 'A member of our team will call you back shortly.')}</Say>` : gather(r.reply.replace(/[•฿]/g, ''));
  }
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`;
}
