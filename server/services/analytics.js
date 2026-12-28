import { all, get } from '../db.js';
import { adStats } from './marketing.js';
import { scope } from '../auth.js';

export const STAGES = ['new', 'contacted', 'viewing', 'negotiation', 'reserved', 'won', 'lost'];
const start = days => { const d = new Date(); d.setHours(0, 0, 0, 0); return +d - (days - 1) * 864e5; };
const dayKey = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const spread = (rows, days) => { const m = new Map(); for (let i = 0; i < days; i++) { const d = new Date(start(days)); d.setDate(d.getDate() + i); m.set(dayKey(d), 0); } for (const r of rows) { const k = dayKey(r.t); if (m.has(k)) m.set(k, m.get(k) + 1); } return [...m].map(([day, value]) => ({ day, value })); };

export function dashboard(u, days = 30) {
  const from = start(days), prev = from - days * 864e5, [cs, ca] = scope(u, 'c.owner_id'), [ds, da] = scope(u, 'd.owner_id');
  const n = (sql, ...p) => get(sql, ...p).n || 0;
  const leads = (a, b) => n(`SELECT count(*) n FROM contacts c WHERE ${cs} AND created_at>=? AND created_at<?`, ...ca, a, b);
  const won = (a, b) => n(`SELECT sum(value) n FROM deals d WHERE ${ds} AND stage='won' AND closed_at>=? AND closed_at<?`, ...da, a, b);
  const now = Date.now();
  return {
    leads: [leads(from, now), leads(prev, from)], won: [won(from, now), won(prev, from)],
    pipeline: n(`SELECT sum(value) n FROM deals d WHERE ${ds} AND closed_at IS NULL`, ...da), open: n(`SELECT count(*) n FROM deals d WHERE ${ds} AND closed_at IS NULL`, ...da),
    waiting: n(`SELECT count(*) n FROM assignments a JOIN contacts c ON c.id=a.contact_id WHERE ${cs} AND a.status='waiting'`, ...ca),
    response: response(`AND ${cs}`, ca, from), leadsByDay: spread(all(`SELECT created_at t FROM contacts c WHERE ${cs} AND created_at>=?`, ...ca, from), days),
    sources: all(`SELECT source label, count(*) value FROM contacts c WHERE ${cs} AND created_at>=? GROUP BY source ORDER BY value DESC`, ...ca, from),
    stages: STAGES.slice(0, 6).map(s => ({ label: s, ...get(`SELECT count(*) count, coalesce(sum(value),0) value FROM deals d WHERE ${ds} AND stage=?`, ...da, s) })),
  };
}
function response(w, a, from) {
  const r = all(`SELECT a.responded_at-a.assigned_at ms FROM assignments a JOIN contacts c ON c.id=a.contact_id WHERE a.status='responded' AND a.assigned_at>=? ${w} ORDER BY ms`, from, ...a);
  return r.length ? r[Math.floor(r.length / 2)].ms : null;
}
export function team(u, days = 1) {
  const from = start(days), exec = u.role === 'executive';
  const members = all(`SELECT u.id,u.name,u.role,u.available,t.name team FROM users u LEFT JOIN teams t ON t.id=u.team_id WHERE u.active=1 AND u.role!='broker' ${exec ? '' : 'AND u.team_id IS ?'} ORDER BY t.name,u.name`, ...(exec ? [] : [u.team_id])).map(m => {
    const n = (sql, ...p) => get(sql, m.id, from, ...p).n || 0;
    return { ...m, messages: n(`SELECT count(*) n FROM messages WHERE user_id=? AND created_at>=?`), calls: n('SELECT count(*) n FROM calls WHERE user_id=? AND created_at>=?'), tasks: n('SELECT count(*) n FROM tasks WHERE user_id=? AND done_at>=?'),
      leads: n('SELECT count(*) n FROM assignments WHERE user_id=? AND assigned_at>=?'), missed: n(`SELECT count(*) n FROM assignments WHERE user_id=? AND assigned_at>=? AND status='missed'`), won: n(`SELECT sum(value) n FROM deals WHERE owner_id=? AND closed_at>=? AND stage='won'`), response: response('AND a.user_id=?', [m.id], from) };
  });
  const roll = key => Object.values(members.reduce((o, m) => { const k = m[key] || 'No team', r = o[k] ||= { label: k, people: 0, messages: 0, calls: 0, tasks: 0, leads: 0, missed: 0, won: 0 }; r.people++; for (const f of ['messages', 'calls', 'tasks', 'leads', 'missed', 'won']) r[f] += m[f]; return o; }, {}));
  return { members, teams: roll('team'), roles: roll('role') };
}
export function crossFunctional(days = 30) {
  const from = start(days), ads = adStats(days), sum = k => ads.reduce((s, a) => s + a[k], 0), n = (sql, ...p) => get(sql, ...p).n || 0;
  const by = {}; for (const a of ads) { const r = by[a.platform] ||= { label: a.platform, spend: 0, leads: 0, clicks: 0, revenue: 0 }; for (const k of ['spend', 'leads', 'clicks', 'revenue']) r[k] += a[k]; }
  const handled = n(`SELECT count(DISTINCT contact_id) n FROM messages WHERE sender='ai' AND created_at>=?`, from), handed = n(`SELECT count(DISTINCT contact_id) n FROM events WHERE type='handoff' AND created_at>=?`, from);
  return {
    marketing: { visits: n('SELECT count(*) n FROM page_views WHERE created_at>=?', from), visitors: n('SELECT count(*) n FROM visitors WHERE created_at>=?', from), sent: n(`SELECT count(*) n FROM sends WHERE sent_at>=? AND status!='failed'`, from), clicks: n('SELECT count(*) n FROM sends WHERE sent_at>=? AND clicked_at IS NOT NULL', from), replies: n('SELECT count(*) n FROM sends WHERE sent_at>=? AND replied_at IS NOT NULL', from) },
    ads: { spend: sum('spend'), leads: sum('leads'), revenue: sum('revenue'), platforms: Object.values(by) },
    organic: { leads: n(`SELECT count(*) n FROM contacts WHERE ad_id IS NULL AND created_at>=?`, from), pipeline: n('SELECT sum(value) n FROM deals WHERE ad_id IS NULL AND closed_at IS NULL'), won: n(`SELECT sum(value) n FROM deals WHERE ad_id IS NULL AND stage='won' AND closed_at>=?`, from) },
    support: { inbound: n(`SELECT count(*) n FROM messages WHERE direction='in' AND created_at>=?`, from), ai_people: handled, ai_solved: Math.max(0, handled - handed), handed, missed: n(`SELECT count(*) n FROM assignments WHERE status='missed' AND assigned_at>=?`, from), response: response('', [], from), unhappy: n(`SELECT count(*) n FROM contacts WHERE sentiment='negative' AND erased_at IS NULL`) },
    inboundByDay: spread(all(`SELECT created_at t FROM messages WHERE direction='in' AND created_at>=?`, from), days),
  };
}
