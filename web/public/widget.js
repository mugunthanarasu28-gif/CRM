/* Drop-in website widget: consent, visit tracking, lead form, chat, browser calls.
   <script src="https://YOUR-CRM/widget.js" data-site="1" data-project="3" defer></script> */
(() => {
  const me = document.currentScript, base = new URL(me.src).origin, site = +me.dataset.site || 1, project = +me.dataset.project || null, accent = me.dataset.accent || '#0f5257';
  const K = `crm-${site}`, st = JSON.parse(localStorage.getItem(K) || '{}'), save = () => localStorage.setItem(K, JSON.stringify(st));
  const q = new URLSearchParams(location.search);
  const from = () => ({ site, visitor: st.visitor, analytics: st.analytics, utm_source: q.get('utm_source'), ad: q.get('utm_content'), gclid: q.get('gclid'), referrer: document.referrer });
  const post = async (p, b) => { const r = await fetch(base + '/public/' + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...from(), ...b }), keepalive: p === 'time' }); const j = await r.json(); if (!r.ok) throw new Error(j.error); if (j.visitor) { st.visitor = j.visitor; save(); } return j; };
  const el = (t, p = {}, ...c) => { const e = Object.assign(document.createElement(t), p); e.append(...c); return e; };

  let view, start = Date.now();
  const bedrooms = () => { const c = {}; document.querySelectorAll('tr[data-bedrooms]').forEach(r => { if (r.dataset.seen) c[r.dataset.bedrooms] = (c[r.dataset.bedrooms] || 0) + 1; }); return Object.keys(c).sort((a, b) => c[b] - c[a])[0]; };
  async function track(b) { if (!st.analytics) return; view = (await post('visit', { path: location.pathname, project_id: project, bedrooms: b })).view; start = Date.now(); }
  addEventListener('pagehide', () => { if (view) post('time', { view, seconds: (Date.now() - start) / 1000 }).catch(() => {}); });
  document.querySelectorAll('tr[data-bedrooms]').forEach(r => r.addEventListener('click', () => { r.dataset.seen = 1; track(+bedrooms()); }));
  async function suggest() {
    const box = document.querySelector('[data-recommend]'); if (!box || !st.analytics || !st.visitor) return;
    const l = await (await fetch(`${base}/public/recommend?visitor=${encodeURIComponent(st.visitor)}`)).json(); if (!l.length) return;
    box.replaceChildren(el('h2', { textContent: 'Picked for you' }), el('div', { className: 'grid', style: 'margin-bottom:24px' }, ...l.map(u => el('a', { className: 'card', href: `/site/${u.site}/project/${u.project_id}` }, el('div', {}, el('h3', { textContent: `${u.project} ${u.code}` }), `${u.layout}, ${u.size_sqm} sqm`, el('br'), el('span', { className: 'price', textContent: '฿' + u.price.toLocaleString('en-US') }))))));
  }
  document.querySelectorAll('form[data-lead]').forEach(f => f.addEventListener('submit', async e => {
    e.preventDefault(); const out = f.querySelector('[data-status]'), d = Object.fromEntries(new FormData(f)); out.textContent = 'Sending…';
    try { await post('lead', { ...d, consent: !!d.consent, marketing: !!d.marketing }); f.reset(); out.textContent = 'Thank you. Our team will contact you shortly.'; } catch (x) { out.textContent = x.message; }
  }));

  const host = el('div'), root = host.attachShadow({ mode: 'open' }); document.body.append(host);
  root.innerHTML = `<style>*{box-sizing:border-box;font:15px/1.5 system-ui,"Noto Sans Thai",sans-serif}button{cursor:pointer}.b{position:fixed;right:18px;bottom:18px;background:${accent};color:#fff;border:0;border-radius:24px;padding:12px 20px;font-weight:600;z-index:9}.p{position:fixed;right:18px;bottom:76px;width:min(370px,calc(100vw - 36px));height:min(520px,calc(100vh - 110px));background:#fff;color:#1c2b2d;border-radius:10px;box-shadow:0 8px 32px #0004;display:none;flex-direction:column;overflow:hidden;z-index:9}.p.o{display:flex}.h{background:${accent};color:#fff;padding:12px 16px;display:flex;justify-content:space-between;align-items:center;gap:8px}.h button{background:#fff2;color:#fff;border:1px solid #fff8;border-radius:4px;padding:5px 10px}.m{flex:1;overflow:auto;padding:14px;display:flex;flex-direction:column;gap:8px}.m div{max-width:85%;padding:8px 12px;border-radius:10px;background:#eef2f1;white-space:pre-wrap;overflow-wrap:anywhere;align-self:start}.m .c{background:${accent};color:#fff;align-self:end}.m small{display:block;opacity:.7;font-size:12px}form{display:flex;gap:8px;padding:10px;border-top:1px solid #d5dddc}input{flex:1;min-width:0;padding:9px;border:1px solid #9aa;border-radius:4px}form button,.k button{background:${accent};color:#fff;border:0;border-radius:4px;padding:9px 14px}.k{position:fixed;left:18px;bottom:18px;right:18px;max-width:480px;background:#fff;color:#1c2b2d;padding:16px;border-radius:8px;box-shadow:0 6px 28px #0004;z-index:10}.k p{margin:0 0 12px}.k .n{background:none;color:inherit;border:1px solid #9aa;margin-left:8px}[hidden]{display:none!important}:focus-visible{outline:3px solid #000;outline-offset:2px}</style>
  <div class="k" role="dialog" aria-label="Privacy choice" hidden><p>May we remember which homes you look at, so we can suggest suitable ones? You can change this at any time.</p><button data-y>Yes, that is fine</button><button class="n" data-n>No thanks</button></div>
  <section class="p" aria-label="Chat"><div class="h"><b>Chat with us</b><button data-call>Call us</button></div><div class="m" role="log"><div>Hello! Ask me about layouts, prices or what is available. I am an automated assistant, and a person can join at any time.</div></div><form><input aria-label="Your message" placeholder="Type a message" maxlength="1000"><button>Send</button></form></section><button class="b" aria-expanded="false">Chat</button>`;
  const $ = s => root.querySelector(s), log = $('.m'), panel = $('.p'); let last = 0, timer;
  const add = (t, c, who) => { const d = el('div', { className: c || '' }); if (who) d.append(el('small', { textContent: who })); d.append(t); log.append(d); log.scrollTop = log.scrollHeight; return d; };
  async function poll() { if (!st.visitor) return; try { for (const m of await (await fetch(`${base}/public/chat?visitor=${encodeURIComponent(st.visitor)}&after=${last}`)).json()) { if (m.id <= last) continue; last = m.id; add(m.text, m.from === 'customer' ? 'c' : '', m.from === 'customer' ? '' : m.from === 'ai' ? 'Assistant' : 'Our team'); } } catch {} }
  $('.b').onclick = e => { const o = panel.classList.toggle('o'); e.target.textContent = o ? 'Close' : 'Chat'; e.target.setAttribute('aria-expanded', o); clearInterval(timer); if (o) { poll(); timer = setInterval(poll, 4000); $('input').focus(); } };
  $('form').onsubmit = async e => { e.preventDefault(); const i = $('input'), text = i.value.trim(); if (!text) return; i.value = ''; const w = add('…'); try { await post('chat', { text, project_id: project }); w.remove(); await poll(); } catch (x) { w.textContent = x.message; } };
  $('[data-call]').onclick = async () => { if (!confirm('Start a call from your browser? The call will be recorded.')) return; const w = open('about:blank'); try { const r = await post('call', { consent: true }); if (r.busy) { w.close(); add('Everyone is busy right now. Leave a message and we will call you back.'); } else w.location = base + r.url + '?agreed=1'; } catch (x) { w.close(); add(x.message); } };
  const ask = () => { $('.k').hidden = false; }, choose = v => { st.analytics = v; save(); $('.k').hidden = true; if (v) track().then(suggest); else if (st.visitor) post('visit', {}).catch(() => {}); };
  $('[data-y]').onclick = () => choose(true); $('[data-n]').onclick = () => choose(false);
  document.querySelector('[data-privacy]')?.addEventListener('click', ask);
  st.analytics == null ? ask() : track().then(suggest);
})();
