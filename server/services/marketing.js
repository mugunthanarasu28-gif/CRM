// Segments, scheduled campaigns, self-adjusting A/B tests, ad bidding, ad copy and personal recommendations.
import { all, get, insert, run, update, tx, setting } from '../db.js';
import { config } from '../config.js';
import { dec, token } from '../crypto.js';
import { hasConsent } from './contacts.js';
import { sendMessage } from './channels.js';
import { askJson, obj } from './llm.js';
import { baht } from './assistant.js';
import { broadcast } from './realtime.js';

/* ---------- segments ---------- */
export function segmentWhere(r) {
  const w = ['c.erased_at IS NULL'], a = [];
  const list = (k, col) => { if (r[k]?.length) { w.push(`${col} IN (${r[k].map(() => '?').join(',')})`); a.push(...r[k].map(String)); } };
  list('languages', 'c.language'); list('sources', 'c.source'); list('inquiry_types', 'c.inquiry_type');
  if (r.min_score) { w.push('c.score>=?'); a.push(+r.min_score); }
  if (r.inactive_days) { w.push('c.last_activity_at<?'); a.push(Date.now() - r.inactive_days * 864e5); }
  if (r.active_days) { w.push('c.last_activity_at>?'); a.push(Date.now() - r.active_days * 864e5); }
  if (r.project_id) { w.push('EXISTS(SELECT 1 FROM visitors v JOIN page_views p ON p.visitor_id=v.id WHERE v.contact_id=c.id AND p.project_id=?)'); a.push(+r.project_id); }
  if (r.no_open_deal) w.push(`NOT EXISTS(SELECT 1 FROM deals d WHERE d.contact_id=c.id AND d.closed_at IS NULL)`);
  return [w.join(' AND '), a];
}
export const segmentContacts = rules => { const [w, a] = segmentWhere(rules); return all(`SELECT c.* FROM contacts c WHERE ${w} ORDER BY c.id`, ...a); };
export const segmentSize = rules => { const m = segmentContacts(rules); return { total: m.length, reachable: m.filter(c => hasConsent(c.id, 'marketing')).length }; };

/* ---------- campaigns ---------- */
export function variantStats(campaignId) {
  return all(`SELECT v.*, count(s.id) sent, count(s.clicked_at) clicks, count(s.replied_at) replies, sum(s.clicked_at IS NOT NULL OR s.replied_at IS NOT NULL) hits FROM variants v LEFT JOIN sends s ON s.variant_id=v.id AND s.status!='failed' WHERE v.campaign_id=? GROUP BY v.id ORDER BY v.id`, campaignId)
    .map(v => ({ ...v, hits: v.hits || 0, rate: v.sent ? (v.hits || 0) / v.sent : 0 }));
}
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
/** Thompson sampling: better variants automatically get more traffic, weaker ones still get some. */
export function pickVariant(stats) {
  return stats.map(v => { const a = v.hits + 1, b = v.sent - v.hits + 1, m = a / (a + b); return { v, s: m + gauss() * Math.sqrt(m * (1 - m) / (a + b + 1)) }; }).sort((x, y) => y.s - x.s)[0].v;
}
let busy = false;
export async function runCampaigns() {
  if (busy) return 0; busy = true; let n = 0;
  try {
    for (const c of all(`SELECT * FROM campaigns WHERE status='running' AND start_at<=?`, Date.now())) {
      const seg = get('SELECT * FROM segments WHERE id=?', c.segment_id);
      const todo = segmentContacts(JSON.parse(seg.rules)).filter(x => !get('SELECT 1 FROM sends WHERE campaign_id=? AND contact_id=?', c.id, x.id) && hasConsent(x.id, 'marketing') && reachable(x, c.channel)).slice(0, 50);
      for (const x of todo) {
        const v = pickVariant(variantStats(c.id)), tk = token(12);
        // Recorded first, so a crash can never send the same person twice.
        const id = insert('sends', { campaign_id: c.id, variant_id: v.id, contact_id: x.id, token: tk, status: 'sending', sent_at: Date.now() });
        const body = v.body.replaceAll('{name}', dec(x.name_enc)?.split(' ')[0] || 'there') + (v.url ? `\n${config.publicUrl}/t/${tk}` : '') + `\nStop messages: ${config.publicUrl}/u/${tk}`;
        const r = await sendMessage({ contactId: x.id, channel: c.channel, body, sender: 'campaign', subject: v.subject });
        run('UPDATE sends SET status=? WHERE id=?', r.status, id); n++;
      }
    }
  } finally { busy = false; }
  if (n) broadcast({ type: 'refresh', what: 'campaigns' });
  return n;
}
const reachable = (c, ch) => ch === 'email' ? !!c.email_enc : !!get('SELECT 1 FROM identities WHERE contact_id=? AND channel=?', c.id, ch) || (ch === 'whatsapp' && !!c.phone_enc);

/* ---------- ads ---------- */
export function adStats(days = 30) {
  const from = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  return all(`SELECT a.*, p.name project, coalesce(sum(m.impressions),0) impressions, coalesce(sum(m.clicks),0) clicks, coalesce(sum(m.spend),0) spend, coalesce(sum(m.leads),0) leads,
      (SELECT coalesce(sum(d.value),0) FROM deals d WHERE d.ad_id=a.id AND d.stage='won' AND d.closed_at>?) revenue
    FROM ads a LEFT JOIN projects p ON p.id=a.project_id LEFT JOIN ad_metrics m ON m.ad_id=a.id AND m.day>=? GROUP BY a.id ORDER BY a.id`, Date.now() - days * 864e5, from)
    .map(a => ({ ...a, cpl: a.leads ? a.spend / a.leads : null, ctr: a.impressions ? a.clicks / a.impressions : 0, roi: a.spend ? (a.revenue - a.spend) / a.spend : null }));
}
export function optimizeBids() {
  const step = setting('bid_step_pct') / 100, out = [];
  tx(() => {
    for (const a of adStats(7).filter(x => x.status === 'active' && x.auto_bid)) {
      if (get('SELECT 1 FROM bid_changes WHERE ad_id=? AND created_at>?', a.id, Date.now() - 20 * 36e5)) continue; // at most once a day
      let f = 0, why;
      if (a.leads >= 3) { const r = a.cpl / a.target_cpl; f = Math.max(-step, Math.min(step, 1 / r - 1)); why = `Cost per lead ${baht(Math.round(a.cpl))} vs target ${baht(a.target_cpl)}`; }
      else if (a.spend > a.target_cpl * 3) { f = -step; why = `${baht(Math.round(a.spend))} spent for ${a.leads} leads`; }
      if (Math.abs(f) < .03) continue;
      const bid = Math.max(1, Math.round(a.bid * (1 + f) * 100) / 100);
      update('ads', a.id, { bid });
      insert('bid_changes', { ad_id: a.id, old_bid: a.bid, new_bid: bid, reason: why, created_at: Date.now() });
      out.push({ ad: a.name, from: a.bid, to: bid, why });
    }
  });
  return out;
}

/* ---------- ad copy ---------- */
export const PLATFORMS = { tiktok: { label: 'TikTok', max: 100 }, instagram: { label: 'Instagram', max: 2200 }, facebook: { label: 'Facebook Ads', max: 500 } };
export async function adCopy({ platform, project_id, audience = '', tone = 'warm', language = 'en', existing = '' }) {
  const p = get('SELECT * FROM projects WHERE id=?', project_id), rule = PLATFORMS[platform];
  const from = get(`SELECT min(price) p, min(size_sqm) s, max(size_sqm) l, count(*) n FROM units WHERE project_id=? AND status='available'`, p.id);
  const facts = { project: p.name, type: p.type, location: p.location, description: p.description, facilities: p.facilities, completion: p.completion, starting_price: from.p && baht(from.p), sizes_sqm: [from.s, from.l], units_left: from.n };
  const ai = await askJson({
    system: `You write property ads for the Thai market. Use only the facts given; never invent prices, discounts, yields, distances or guarantees. The ad text must fit within ${rule.max} characters. Write three clearly different variants.`,
    user: JSON.stringify({ platform: rule.label, language, tone, audience, facts, ...(existing ? { improve_this_ad: existing } : {}) }), effort: 'medium',
    schema: obj({ variants: { type: 'array', items: obj({ angle: { type: 'string' }, headline: { type: 'string' }, text: { type: 'string' }, cta: { type: 'string' } }) } }),
  });
  let variants = ai?.variants, engine = 'claude';
  if (!variants?.length) {
    engine = 'offline';
    const place = p.location.split(',')[0], price = from.p ? baht(from.p) : null, who = audience ? ` for ${audience}` : '', perk = p.facilities.split(',')[0].trim();
    const short = platform === 'tiktok';
    variants = language === 'th' ? [
      { angle: 'ราคา', headline: `${p.name}${price ? ` เริ่ม ${price}` : ''}`, text: short ? `${p.name} ${place}${price ? ` เริ่มเพียง ${price}` : ''}` : `${p.name} ทำเล ${place}${price ? ` ราคาเริ่มต้น ${price}` : ''} ขนาด ${from.s}-${from.l} ตร.ม.\nเหลือ ${from.n} ยูนิต`, cta: 'นัดชมโครงการ' },
      { angle: 'ทำเล', headline: `ใช้ชีวิตที่ ${place}`, text: short ? `ทำเล ${place} ที่ ${p.name}` : `บ้านใหม่ของคุณที่ ${place}\n${p.name}`, cta: 'ดูแบบห้อง' },
      { angle: 'จำนวนจำกัด', headline: `เหลือ ${from.n} ยูนิต`, text: `${p.name} เหลือ ${from.n} ยูนิต`, cta: 'เช็กห้องว่าง' }] : [
      { angle: 'Price', headline: price ? `${p.name} from ${price}` : p.name, text: short ? `${p.name}, ${place}${price ? `. From ${price}` : ''}` : `${p.name} in ${place}${who}.${price ? ` From ${price}` : ''}, ${from.s} to ${from.l} sqm.\n${p.description}`, cta: 'Book a visit' },
      { angle: 'Lifestyle', headline: `Come home to ${place}`, text: short ? `${perk}, right where you live. ${p.name}` : `Your day at ${p.name}: ${p.facilities}.\n${place}, ready ${p.completion}.`, cta: 'See the layouts' },
      { angle: 'Availability', headline: `${from.n} homes left`, text: short ? `${from.n} homes left at ${p.name}` : `${from.n} homes are still available at ${p.name}, ${place}.${price ? ` Prices start at ${price}.` : ''}`, cta: 'Check availability' }];
  }
  return { engine, limit: rule.max, variants: variants.slice(0, 3).map(v => { const len = [...v.text].length; return { ...v, length: len, checks: [{ ok: len <= rule.max, text: `${len} of ${rule.max} characters` }, { ok: !/guarantee|risk.?free|100%|การันตี/i.test(v.text + v.headline), text: 'No guaranteed-return claims' }, { ok: !!v.cta, text: 'Has a call to action' }] }; }) };
}

/* ---------- personal recommendations ---------- */
export function browsingProfile({ contactId, visitorId }) {
  const v = all(`SELECT p.* FROM page_views p JOIN visitors v ON v.id=p.visitor_id WHERE v.analytics=1 AND ${contactId ? 'v.contact_id=?' : 'v.id=?'} ORDER BY p.id DESC LIMIT 300`, contactId || visitorId);
  const weight = (key) => { const m = new Map(); for (const x of v) if (x[key] != null) m.set(x[key], (m.get(x[key]) || 0) + 1 + Math.min(x.seconds, 300) / 60); return [...m].sort((a, b) => b[1] - a[1]); };
  return { views: v.length, seconds: v.reduce((s, x) => s + x.seconds, 0), projects: weight('project_id'), bedrooms: weight('bedrooms') };
}
export function recommend(who, limit = 3) {
  const prof = browsingProfile(who); if (!prof.projects.length && !prof.bedrooms.length) return { profile: prof, units: [] };
  const pw = new Map(prof.projects), bw = new Map(prof.bedrooms), top = v => Math.max(1, ...v.map(x => x[1]));
  const seen = all(`SELECT u.price FROM units u WHERE u.project_id=?`, prof.projects[0]?.[0] ?? 0).map(x => x.price), mid = seen.length ? seen.reduce((a, b) => a + b, 0) / seen.length : null;
  const ranked = all(`SELECT u.*, p.name project, p.location, p.facilities, p.hue, p.site FROM units u JOIN projects p ON p.id=u.project_id WHERE u.status='available' ${who.site ? 'AND p.site=?' : ''}`, ...(who.site ? [who.site] : []))
    .map(u => ({ ...u, match: (pw.get(u.project_id) || 0) / top(prof.projects) * 50 + (bw.get(u.bedrooms) || 0) / top(prof.bedrooms) * 35 + (mid ? Math.max(0, 15 - Math.abs(u.price - mid) / mid * 15) : 0) })).sort((a, b) => b.match - a.match || a.price - b.price);
  const units = [], perProject = {};
  for (const u of ranked) { if ((perProject[u.project_id] = (perProject[u.project_id] || 0) + 1) > 2) continue; units.push({ ...u, match: Math.round(u.match) }); if (units.length === limit) break; }
  return { profile: prof, units };
}
export async function pitch(contact) {
  const { profile, units } = recommend({ contactId: contact.id });
  if (!units.length) return { text: null, units: [], reason: 'This customer has no tracked website visits, or did not allow visit tracking.' };
  const names = profile.projects.map(([id]) => get('SELECT name FROM projects WHERE id=?', id).name), beds = profile.bedrooms[0]?.[0];
  const facts = { most_viewed: names.slice(0, 3), preferred_bedrooms: beds, pages_viewed: profile.views, minutes: Math.round(profile.seconds / 60), suggestions: units.map(u => ({ project: u.project, code: u.code, layout: u.layout, size_sqm: u.size_sqm, price: baht(u.price), location: u.location, facilities: u.facilities })) };
  const ai = await askJson({ system: 'Write a short, personal property message a sales agent can send. Use only the given facts. Do not say the customer was tracked or list their browsing; simply lead with what suits them. At most 80 words, plain text, with [name] where the name goes.', user: JSON.stringify({ language: contact.language, facts }), schema: obj({ text: { type: 'string' } }) });
  const u = units[0];
  const text = ai?.text || (contact.language === 'th' ? `สวัสดีค่ะคุณ [name] ขอแนะนำ ${u.project} ${u.code} แบบ ${u.layout} ขนาด ${u.size_sqm} ตร.ม. ราคา ${baht(u.price)} ${units[1] ? `และ ${units[1].project} ${units[1].code} ราคา ${baht(units[1].price)} ` : ''}สนใจนัดชมวันไหนดีคะ` :
    `Hi [name], if ${beds === 0 ? 'a studio' : beds ? `a ${beds}-bedroom home` : 'a new home'} is on your mind, ${u.project} ${u.code} is worth a look: ${u.layout}, ${u.size_sqm} sqm in ${u.location} at ${baht(u.price)}. ${units[1] ? `${units[1].project} ${units[1].code} is another good fit at ${baht(units[1].price)}. ` : ''}Would you like to see ${units[1] ? 'them' : 'it'} this week?`);
  return { text: text.replaceAll('[name]', dec(contact.name_enc)?.split(' ')[0] || 'there'), units, profile: { ...profile, projects: names, bedrooms: beds }, engine: ai ? 'claude' : 'offline' };
}
