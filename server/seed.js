// Fictional demo data. Every name, number and company here is made up.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { all, get, insert, run, update, tx, setSetting } from './db.js';
import { enc, blind, encryptBuf, hashPassword } from './crypto.js';
import { DATA_DIR, config } from './config.js';
import { moveDeal } from './services/deals.js';

export const DEMO_PASSWORD = 'demo-crm-2026';
const DAY = 864e5;
let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647, between = (a, b) => a + rnd() * (b - a), one = l => l[Math.floor(rnd() * l.length)];

/** Small one-page PDF, so the vault has real files to download. */
function pdf(title, lines) {
  const t = x => x.replace(/[^\x20-\x7e]/g, '').replace(/[()\\]/g, '\\$&');
  const body = `BT /F1 24 Tf 56 770 Td (${t(title)}) Tj /F1 11 Tf 0 -34 Td ${lines.map(l => `(${t(l)}) Tj 0 -17 Td`).join(' ')} ET`;
  const o = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>', `<</Length ${body.length}>>stream\n${body}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  let out = '%PDF-1.4\n'; const at = o.map((x, i) => { const p = out.length; out += `${i + 1} 0 obj${x}endobj\n`; return p; }), x = out.length;
  return Buffer.from(out + `xref\n0 6\n0000000000 65535 f \n${at.map(p => String(p).padStart(10, '0') + ' 00000 n \n').join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${x}\n%%EOF`);
}

export async function seed() {
  if (get('SELECT 1 FROM users')) throw new Error('The database already has data. Nothing was changed.');
  const pass = await hashPassword(DEMO_PASSWORD), now = Date.now();
  tx(() => {
    setSetting('demo_password', DEMO_PASSWORD);
    for (const k of ['last_bids', 'last_intel']) setSetting(k, 0);
    const bkk = insert('teams', { name: 'Bangkok Sales' }), hkt = insert('teams', { name: 'Coastal Sales' });
    [['Silver', 0, 2.5], ['Gold', 2, 3], ['Platinum', 5, 3.5]].forEach(([name, min_sales, rate]) => insert('commission_tiers', { name, min_sales, rate }));
    const br = [['Lotus Property Agency', 'agency'], ['Harbour & Co Realty', 'agency'], ['Niran Freelance Realty', 'independent']].map(([name, type]) => insert('brokers', { name, type, created_at: now - 200 * DAY }));
    const user = (name, email, role, team_id, languages = ['en', 'th'], specialties = [], broker_id) => insert('users', { name, email: `${email}@demo.example`, pass_hash: pass, role, team_id, broker_id, languages: JSON.stringify(languages), specialties: JSON.stringify(specialties) });
    user('Araya Suksan', 'executive', 'executive', null);
    user('Krit Boonmee', 'manager', 'manager', bkk); user('Dao Rattana', 'manager2', 'manager', hkt);
    const ag = [user('Mali Chaiyo', 'agent', 'agent', bkk, ['th', 'en'], ['buy', 'support']), user('Lin Wei', 'agent2', 'agent', bkk, ['zh', 'en'], ['invest', 'buy']), user('Somchai Prasert', 'agent3', 'agent', bkk, ['th'], ['rent', 'support']),
      user('Anya Petrova', 'agent4', 'agent', hkt, ['ru', 'en'], ['buy', 'invest']), user('Ken Tanaka', 'agent5', 'agent', hkt, ['ja', 'en', 'th'], ['buy', 'rent'])];
    user('Ploy (Lotus)', 'broker', 'broker', null, ['en'], [], br[0]); user('Harbour Desk', 'broker2', 'broker', null, ['en'], [], br[1]); user('Niran', 'broker3', 'broker', null, ['en'], [], br[2]);

    const P = [
      ['Baan Chaophraya', 1, 'High-rise condominium', 'Rama 3, Bangkok', 'River-view homes ten minutes from the Sathorn business district.', 'Sky pool, gym, co-working floor, river garden, EV chargers', 'Q4 2027', 200, 3.2, [[0, 28], [1, 38], [2, 62], [3, 98]], 'A'],
      ['The Ari Garden', 1, 'Low-rise condominium', 'Ari, Bangkok', 'Quiet homes around a large garden, a short walk from BTS Ari.', 'Garden courtyard, saltwater pool, pet park, library', 'Ready to move in', 130, 4.4, [[1, 34], [1, 45], [2, 68]], 'B'],
      ['Sukhumvit Vista', 1, 'High-rise condominium', 'Thong Lo, Bangkok', 'Corner homes with tall windows above Thong Lo.', 'Infinity pool, onsen, private dining, concierge', 'Q2 2028', 280, 6.9, [[1, 42], [2, 74], [3, 120]], 'C'],
      ['Andaman Villas', 2, 'Pool villas', 'Bang Tao, Phuket', 'Private pool villas five minutes from Bang Tao beach.', 'Private pools, clubhouse, beach shuttle, 24-hour security', 'Q1 2027', 190, 15, [[3, 280], [4, 360]], 'V'],
      ['Hua Hin Breeze', 2, 'Low-rise condominium', 'Khao Takiab, Hua Hin', 'Beachside homes with sea-facing balconies.', 'Lagoon pool, kids club, beach access, bicycle paths', 'Ready to move in', 25, 2.6, [[0, 27], [1, 36], [2, 58]], 'H']];
    const pid = [], units = [];
    for (const [name, site, type, location, description, facilities, completion, hue, base, sizes, L] of P) {
      const id = insert('projects', { name, site, type, location, description, facilities, completion, hue }); pid.push(id); const villa = L === 'V';
      for (let i = 0; i < (villa ? 8 : 18); i++) { const [b, sz] = sizes[i % sizes.length], floor = villa ? null : 3 + Math.floor(i / 2) * 2, size = Math.round(sz * (1 + (i % 3) * .03));
        const price = Math.round(base * 1e6 * (size / sizes[0][1]) * (villa ? 1 : .92 + floor * .008) / 1e4) * 1e4;
        const u = { project_id: id, code: `${L}${villa ? '-' : ''}${villa ? 101 + i : floor * 100 + 1 + i % 4}`, layout: b ? `${b} bedroom` : 'Studio', bedrooms: b, bathrooms: Math.max(1, b), size_sqm: size, floor, price, status: i % 7 === 6 ? 'sold' : 'available' }; units.push({ id: insert('units', u), ...u }); }
    }
    const K = [[0, 'Payment plan', 'Reserve with ฿50,000, pay 15% during construction in 18 monthly instalments, and the balance at transfer.'], [0, 'Pets', 'One cat or dog up to 10 kg is allowed per unit on floors 3 to 8.'], [0, 'Common fee', 'The common fee is ฿65 per sqm per month and the one-time sinking fund is ฿600 per sqm.'],
      [1, 'Pets', 'Pets are welcome in every unit, with up to two pets per home.'], [1, 'Common fee', 'The common fee is ฿58 per sqm per month.'], [1, 'Getting there', 'BTS Ari is a 6-minute walk. A shuttle runs every 15 minutes in the morning and evening.'], [2, 'Parking', 'Each unit has one parking space; three-bedroom homes have two.'], [2, 'Payment plan', 'Reserve with ฿100,000, pay 20% during construction, and the balance at transfer.'],
      [3, 'Ownership', 'Villas are offered on a registered 30-year lease or through a Thai company. Our legal team can explain both options.'], [3, 'Rental programme', 'Owners may join an optional rental programme run by the clubhouse team. Returns are not guaranteed.'], [4, 'Pets', 'Pets are not allowed at Hua Hin Breeze.'], [4, 'Common fee', 'The common fee is ฿50 per sqm per month.'],
      [null, 'Foreign ownership', 'Foreign buyers can own a condominium unit freehold while foreign ownership in the building is at or under 49%. We confirm the current quota for each building before reservation.'], [null, 'Mortgage', 'We help Thai buyers apply with partner banks. Foreign buyers usually pay from funds transferred into Thailand.'], [null, 'Office hours', 'Our sales galleries are open every day from 9:00 to 18:00. Online chat is answered at any time.'],
      [0, 'การชำระเงิน', 'จอง 50,000 บาท ผ่อนดาวน์ 15% จำนวน 18 งวด ส่วนที่เหลือชำระวันโอนกรรมสิทธิ์'], [1, 'สัตว์เลี้ยง', 'เลี้ยงสัตว์ได้ทุกยูนิต ไม่เกิน 2 ตัวต่อห้อง']];
    K.forEach(([p, title, body]) => insert('knowledge', { project_id: p == null ? null : pid[p], title, body, updated_at: now }));

    const ads = [['facebook', 'River view launch', 0, 1500, 18, 400], ['instagram', 'Thong Lo corner homes', 2, 1200, 22, 600], ['tiktok', 'Ari garden tour', 1, 900, 9, 300], ['google_ads', 'Condo near BTS', 1, 1800, 31, 500], ['facebook', 'Phuket villas', 3, 2000, 26, 900]].map(([platform, name, p, daily_budget, bid, target_cpl], i) => {
      const id = insert('ads', { platform, name, project_id: pid[p], daily_budget, bid, target_cpl });
      for (let d = 60; d >= 0; d--) { const spend = Math.round(daily_budget * between(.7, 1)), clicks = Math.round(spend / bid * between(.8, 1.1)), eff = [1.25, .7, 1.4, .95, .5][i]; insert('ad_metrics', { ad_id: id, day: new Date(now - d * DAY).toISOString().slice(0, 10), clicks, impressions: Math.round(clicks / between(.012, .03)), spend, leads: Math.round(spend / target_cpl * eff * between(.6, 1.3)) }); } return id; });

    const people = `Napat Wongsa|th;Chen Hao|zh;Emily Carter|en;Ivan Sokolov|ru;Yuki Mori|ja;Siriporn Dee|th;James Holt|en;Liu Yan|zh;Pimchanok Sae|th;Olga Smirnova|ru;Daniel Reed|en;Wang Fang|zh;Thanawat Kong|th;Sophie Martin|en;Haruto Abe|ja;Kanya Phrom|th;Zhang Min|zh;Oliver Grant|en;Nattaya Srisuk|th;Dmitry Orlov|ru;Laura Bennett|en;Anucha Rak|th;Zhao Lei|zh;Hannah Weiss|en;Prasit Jan|th;Aiko Sato|ja;Marcus Lee|en;Suda Thong|th;Elena Volkova|ru;Tom Fisher|en;Wichai Nam|th;Huang Jie|zh;Grace Kim|en;Rung Arun|th;Peter Novak|en;Mei Ling|zh`.split(';').map(x => x.split('|'));
    const ch = ['line', 'whatsapp', 'website_1', 'facebook', 'instagram', 'website_2', 'tiktok', 'telegram', 'google_seo', 'google_business', 'google_ads', 'phone'];
    const Q = { th: ['สนใจห้อง 1 ห้องนอน ราคาเท่าไหร่คะ', 'ห้องว่างเหลือกี่ห้องคะ', 'ขอนัดเข้าชมโครงการวันเสาร์ได้ไหม'], zh: ['你好，两卧室多少钱？', '还有现房吗？', '我想预约看房'], ru: ['Здравствуйте, сколько стоит вилла?', 'Есть ли свободные виллы?', 'Хочу посмотреть квартиру'], ja: ['1ベッドルームの価格を教えてください', '空室はありますか', '見学を予約したいです'], en: ['Hi, how much is a 2 bedroom?', 'Is anything available under 6 million?', 'Can I book a viewing this weekend?'] };
    const cids = people.map(([name, lang], i) => {
      const age = i < 8 ? between(0, 2) : between(2, 58), at = now - age * DAY, src = ch[i % ch.length], fromAd = ads[{ facebook: 0, instagram: 1, tiktok: 2, google_ads: 3 }[src]] ?? null, phone = `+669${String(10000000 + i * 137911).slice(0, 8)}`, email = `${name.toLowerCase().replace(/ /g, '.')}@mail.example`;
      const owner = ag[{ th: i % 3 ? 0 : 2, zh: 1, ru: 3, ja: 4, en: [0, 1, 3, 4][i % 4] }[lang]], msgCh = /google/.test(src) ? 'website_1' : src;
      const id = insert('contacts', { name_enc: enc(name), phone_enc: enc(phone), phone_idx: blind(phone), email_enc: enc(email), email_idx: blind(email), language: lang, inquiry_type: one(['buy', 'buy', 'invest', 'rent', 'support']), source: src, ad_id: fromAd, owner_id: owner, score: Math.round(between(15, 95)), sentiment: i % 13 === 5 ? 'negative' : 'neutral', last_channel: msgCh, created_at: at, last_activity_at: at + 9e5 });
      insert('identities', { channel: msgCh, ext_idx: blind(`${msgCh}:demo-${i}`), ext_enc: enc(`demo-${i}`), contact_id: id });
      const ev = (type, t, body, u) => insert('events', { contact_id: id, type, body_enc: enc(body), user_id: u, created_at: t });
      ev('created', at, `New lead from ${src.replace('_', ' ')}`); ev('assigned', at + 6e4, `Assigned to ${get('SELECT name FROM users WHERE id=?', owner).name} (language match)`);
      const msg = (t, direction, sender, body, u, status) => insert('messages', { contact_id: id, channel: msgCh, direction, sender, user_id: u, body_enc: enc(body), status, created_at: t });
      msg(at, 'in', 'customer', Q[lang][i % 3], null, 'received');
      const wait = Math.round(between(.6, 7) * 6e4);
      if (i % 9 === 4) insert('assignments', { contact_id: id, user_id: ag[(ag.indexOf(owner) + 1) % 5], reason: 'New lead: next available', round: 1, assigned_at: at, respond_by: at + 3e5, status: 'missed' });
      insert('assignments', { contact_id: id, user_id: owner, reason: 'New lead: language match', round: i % 9 === 4 ? 2 : 1, assigned_at: at, respond_by: at + 3e5, responded_at: at + wait, status: 'responded' });
      msg(at + wait, 'out', i % 4 ? 'agent' : 'ai', lang === 'th' ? 'สวัสดีค่ะ ขอบคุณที่สนใจ เดี๋ยวส่งรายละเอียดให้นะคะ' : 'Hello, thank you for your interest. I am sending you the details now.', i % 4 ? owner : null, /^website/.test(msgCh) ? 'sent' : 'simulated');
      insert('consents', { contact_id: id, purpose: 'service', granted: 1, policy: '2026-01', source: msgCh, created_at: at }); insert('consents', { contact_id: id, purpose: 'marketing', granted: i % 4 === 3 ? 0 : 1, policy: '2026-01', source: msgCh, created_at: at });
      if (i % 2 === 0) { const site = i % 4 ? 2 : 1, v = crypto.randomBytes(18).toString('base64url'); insert('visitors', { id: v, contact_id: id, site, source: src, ad_id: fromAd, analytics: 1, created_at: at }); const fav = site === 1 ? pid[i % 3] : pid[3 + i % 2]; for (let k = 0; k < 4; k++) insert('page_views', { visitor_id: v, project_id: k === 3 ? pid[site === 1 ? 0 : 3] : fav, path: `/site/${site}/project/${fav}`, bedrooms: site === 2 && i % 2 === 0 ? 3 : 1 + (i % 2), seconds: Math.round(between(20, 200)), created_at: at - (4 - k) * 3e5 }); }
      return id;
    });
    run(`INSERT INTO consents(contact_id,purpose,granted,policy,source,created_at) SELECT contact_id,'analytics',1,'2026-01','website '||site,created_at FROM visitors`);
    // Deals at every stage; the last six are closed sales, some from brokers.
    const free = units.filter(u => u.status === 'available'), stages = ['new', 'new', 'contacted', 'contacted', 'viewing', 'viewing', 'viewing', 'negotiation', 'negotiation', 'reserved', 'lost', 'won', 'won', 'won', 'won', 'won'];
    stages.forEach((st, i) => {
      const cid = cids[i * 2 + 1], c = get('SELECT * FROM contacts WHERE id=?', cid), u = free[(i * 5 + 2) % free.length], at = Math.max(c.created_at + 36e5, now - 50 * DAY), broker = i > 11 ? br[i % 2] : i % 5 === 4 ? br[2] : null;
      if (broker) update('contacts', cid, { broker_id: broker });
      const id = insert('deals', { contact_id: cid, unit_id: u.id, title: `${P[pid.indexOf(u.project_id)][0]} ${u.code}`, stage: 'new', value: u.price, owner_id: c.owner_id, broker_id: broker, source: c.source, ad_id: c.ad_id, created_at: at, updated_at: at });
      if (st !== 'new') moveDeal(id, st, 'demo');
      if (['won', 'lost'].includes(st)) run('UPDATE deals SET closed_at=?, updated_at=? WHERE id=?', now - (i - 10) * 4 * DAY, now - (i - 10) * 4 * DAY, id);
    });
    all('SELECT id FROM commissions ORDER BY id').forEach((c, i) => update('commissions', c.id, { status: ['paid', 'approved', 'pending', 'pending'][i % 4] }));
    [['Send payment plan', 0, 2], ['Call back about viewing', 1, 5], ['Prepare reservation form', 7, 26], ['Follow up after visit', 12, -20]].forEach(([title, i, h]) => { const c = get('SELECT * FROM contacts WHERE id=?', cids[i]); insert('tasks', { contact_id: c.id, user_id: c.owner_id, title, due_at: now + h * 36e5, created_at: now }); });
    insert('tasks', { contact_id: cids[0], user_id: ag[0], title: 'Confirm Saturday visit', due_at: now + 4 * 36e5, created_at: now });

    const seg = [['Warm leads without a deal', { min_score: 50, no_open_deal: true }], ['Thai speakers', { languages: ['th'] }], ['Quiet for 14 days', { inactive_days: 14 }]].map(([name, r]) => insert('segments', { name, rules: JSON.stringify(r), created_at: now }));
    const camp = insert('campaigns', { name: 'Weekend open house', segment_id: seg[0], channel: 'email', status: 'draft', start_at: now, created_at: now - DAY });
    insert('variants', { campaign_id: camp, label: 'A', subject: 'Open house this weekend', body: 'Hi {name}, our sales galleries are open this weekend. Would you like us to save you a time?', url: `${config.publicUrl}/site/1` });
    insert('variants', { campaign_id: camp, label: 'B', subject: 'See the river view in person', body: 'Hi {name}, come and see the river view from Baan Chaophraya on Saturday or Sunday. Which day suits you?', url: `${config.publicUrl}/site/1/project/${pid[0]}` });

    [['Riverside Condo Group', 1, [2990000, 5450000], []], ['Skyline Property', 2, [4100000, 5900000], ['Special offer: 5% discount for cash buyers.']], ['Bayfront Homes', 3, [14900000, 21500000], ['Free airport transfer for site visits.']]].forEach(([name, n, prices, promos]) => { const id = insert('competitors', { name: `${name} (fictional)`, url: `${config.publicUrl}/demo/competitor/${n}` }); insert('snapshots', { competitor_id: id, status: 'ok', prices: JSON.stringify(prices), promos: JSON.stringify(promos), changes: '[]', created_at: now - 7 * DAY }); });

    const store = (project, kind, title, filename, lines) => { const buf = pdf(title, lines), f = `${crypto.randomUUID()}.enc`; fs.writeFileSync(path.join(DATA_DIR, 'vault', f), encryptBuf(buf)); insert('vault', { project_id: project, kind, title, filename, mime: 'application/pdf', path: f, size: buf.length, created_at: now }); };
    P.forEach((p, i) => { const mine = units.filter(u => u.project_id === pid[i]); store(pid[i], 'brochure', `${p[0]} brochure`, `${p[0]} brochure.pdf`, [p[2] + ' in ' + p[3], '', p[4], '', 'Facilities: ' + p[5], 'Completion: ' + p[6], '', 'Demo file']); store(pid[i], 'floor plan', `${p[0]} layouts`, `${p[0]} layouts.pdf`, [...new Map(mine.map(u => [u.layout, `${u.layout}: from ${u.size_sqm} sqm, ${u.bathrooms} bathroom(s)`])).values(), '', 'Demo file']); });
  });
}
if (process.argv[1]?.endsWith('seed.js')) { await seed(); console.log('Demo data added.'); }
