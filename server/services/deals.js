import { all, get, insert, run, update, tx, audit } from '../db.js';
import { bad } from '../auth.js';
import { STAGES } from './analytics.js';
import { addEvent } from './contacts.js';
import { broadcast, fireHooks } from './realtime.js';

export function tierFor(brokerId) {
  const y = +new Date(new Date().getFullYear(), 0, 1), n = get(`SELECT count(*) n FROM deals WHERE broker_id=? AND stage='won' AND closed_at>=?`, brokerId, y).n;
  const tiers = all('SELECT * FROM commission_tiers ORDER BY min_sales');
  const tier = tiers.filter(t => t.min_sales <= n).at(-1) || tiers[0];
  return { sales: n, tier, next: tiers.find(t => t.min_sales > n) || null };
}
/** Moves a deal and keeps unit availability and broker commission in step with it. */
export function moveDeal(id, stage, actor) {
  if (!STAGES.includes(stage)) throw bad('Unknown stage.');
  tx(() => {
    const d = get('SELECT * FROM deals WHERE id=?', id), now = Date.now();
    if (d.stage === stage) return;
    const com = get('SELECT * FROM commissions WHERE deal_id=?', id);
    if (com?.status === 'paid' && stage !== 'won') throw bad('The commission for this deal is already paid, so it cannot be reopened.');
    const holds = s => s === 'reserved' || s === 'won';
    if (holds(stage) && !d.unit_id) throw bad('Choose a unit for this deal first.');
    if (d.unit_id) {
      const unit = get('SELECT * FROM units WHERE id=?', d.unit_id);
      if (holds(stage)) {
        if (!holds(d.stage) && unit.status !== 'available') throw bad(`Unit ${unit.code} is already ${unit.status}.`);
        update('units', unit.id, { status: stage === 'won' ? 'sold' : 'reserved' });
      } else if (holds(d.stage)) update('units', unit.id, { status: 'available' });
    }
    const closed = stage === 'won' || stage === 'lost';
    const tier = stage === 'won' && d.broker_id ? tierFor(d.broker_id).tier : null; // before this sale is counted
    update('deals', id, { stage, updated_at: now, closed_at: closed ? now : null });
    if (tier) {
      const row = { tier: tier.name, rate: tier.rate, amount: Math.round(d.value * tier.rate / 100), status: 'pending', updated_at: now };
      com ? update('commissions', com.id, row) : insert('commissions', { deal_id: id, broker_id: d.broker_id, ...row, created_at: now });
    } else if (com) update('commissions', com.id, { status: 'cancelled', updated_at: now });
    if (d.contact_id) addEvent(d.contact_id, 'deal', `${d.title}: ${d.stage} to ${stage}`, typeof actor === 'number' ? actor : null);
    audit(actor, 'move', 'deal', id, { from: d.stage, to: stage });
  });
  fireHooks('deal.updated', { deal_id: id, stage }); broadcast({ type: 'refresh', what: 'deals' });
}
