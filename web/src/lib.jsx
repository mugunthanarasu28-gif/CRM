import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

export async function api(path, { method, body, raw } = {}) {
  const r = await fetch('/api' + path, { method: method || (body !== undefined || raw ? 'POST' : 'GET'), headers: { 'x-crm': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: raw || (body !== undefined ? JSON.stringify(body) : undefined) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/login' && path !== '/me') location.reload();
  if (!r.ok) throw Object.assign(new Error(j.error || `Request failed (${r.status})`), { status: r.status });
  return j;
}
export const App = createContext(null);
export const useApp = () => useContext(App);

/** Loads data and reloads it when the server says something relevant changed. */
export function useData(path, watch = []) {
  const [s, set] = useState({ data: null, error: null }), { bus } = useApp(), latest = useRef(path);
  latest.current = path;
  const load = useCallback(() => path ? api(path).then(data => latest.current === path && set({ data, error: null }), e => latest.current === path && set(o => ({ ...o, error: e.message }))) : Promise.resolve(), [path]);
  useEffect(() => { set({ data: null, error: null }); load(); }, [load]);
  const key = watch.join();
  useEffect(() => { let t; const f = e => { if (key.split(',').includes(e.detail.what)) { clearTimeout(t); t = setTimeout(load, 250); } }; bus.addEventListener('refresh', f); return () => { clearTimeout(t); bus.removeEventListener('refresh', f); }; }, [load, key, bus]);
  return { ...s, reload: load };
}
export const go = p => { history.pushState(null, '', p); dispatchEvent(new Event('popstate')); };
export const Link = ({ to, ...p }) => <a href={to} {...p} onClick={e => { if (e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); p.onClick?.(e); go(to); }} />;

export const baht = n => '฿' + Math.round(n || 0).toLocaleString('en-US');
export const short = n => { n = n || 0; const a = Math.abs(n); return a >= 1e6 ? (n / 1e6).toFixed(a >= 1e8 ? 0 : 1) + 'M' : a >= 1e4 ? (n / 1e3).toFixed(0) + 'K' : Math.round(n).toLocaleString('en-US'); };
export const nice = s => { const m = { line: 'LINE', whatsapp: 'WhatsApp', website_1: 'Website 1', website_2: 'Website 2', tiktok: 'TikTok', google_ads: 'Google Ads', google_seo: 'Google search', google_business: 'Google Business', api: 'API' }; return m[s] || (s ? s[0].toUpperCase() + s.slice(1).replace(/_/g, ' ') : ''); };
export const LANG = { en: 'English', th: 'Thai', zh: 'Chinese', ru: 'Russian', ja: 'Japanese' };
export const ago = t => { const s = (Date.now() - t) / 1000; return s < 60 ? 'now' : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : s < 2592000 ? `${Math.floor(s / 86400)}d` : new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); };
export const when = t => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const dur = ms => ms == null ? 'No data' : ms < 6e4 ? `${Math.round(ms / 1000)}s` : ms < 36e5 ? `${(ms / 6e4).toFixed(1)} min` : `${(ms / 36e5).toFixed(1)} h`;

/* ---------- building blocks ---------- */
export const Page = ({ title, sub, actions, children }) => <><div className="head"><div><h1>{title}</h1>{sub && <p>{sub}</p>}</div>{actions && <div className="row">{actions}</div>}</div>{children}</>;
export const Panel = ({ title, note, actions, children, className = '' }) => <section className={'panel ' + className}>{title && <div className="ph"><div><h2>{title}</h2>{note && <p>{note}</p>}</div>{actions}</div>}{children}</section>;
export const Load = ({ q, children }) => q.error && !q.data ? <p className="empty">{q.error} <button className="ghost" onClick={q.reload}>Try again</button></p> : !q.data ? <p className="empty">Loading…</p> : children(q.data);
export const Tag = ({ kind = '', children }) => <span className={'tag ' + kind}>{children}</span>;
export const Field = ({ label, hint, children }) => <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
export const Tabs = ({ tabs, value, onChange }) => <div className="tabs" role="tablist">{Object.entries(tabs).map(([k, l]) => <button key={k} role="tab" aria-selected={k === value} onClick={() => onChange(k)}>{l}</button>)}</div>;
export const Table = ({ head, rows, empty = 'Nothing here yet.' }) => rows.length ? <div className="scroll"><table><thead><tr>{head.map((h, i) => <th key={i} className={h?.num ? 'num' : ''}>{h?.num || h}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={r.key ?? i} onClick={r.onClick} className={r.onClick ? 'click' : ''}>{r.cells.map((c, j) => <td key={j} className={head[j]?.num ? 'num' : ''}>{c}</td>)}</tr>)}</tbody></table></div> : <p className="empty">{empty}</p>;
export function Modal({ title, onClose, children }) {
  const ref = useRef(); useEffect(() => { ref.current.showModal(); }, []);
  return <dialog ref={ref} onClose={onClose} onCancel={onClose}><div className="ph"><h2>{title}</h2><button className="ghost" onClick={onClose} aria-label="Close">Close</button></div>{children}</dialog>;
}
/** A button that shows progress and reports problems. */
export function Act({ run, done, className, confirm: ask, children, ...p }) {
  const [busy, set] = useState(false), { toast } = useApp();
  return <button {...p} type="button" className={className} disabled={busy || p.disabled} onClick={async e => { e.stopPropagation(); if (ask && !confirm(ask)) return; set(true); try { const r = await run(); if (done) toast(typeof done === 'function' ? done(r) : done); } catch (x) { toast(x.message, true); } finally { set(false); } }}>{busy ? 'Working…' : children}</button>;
}
export function Form({ onSubmit, submit = 'Save', children, className = 'form' }) {
  const [busy, set] = useState(false), [err, setErr] = useState('');
  return <form className={className} onSubmit={async e => { e.preventDefault(); const f = e.currentTarget, fd = new FormData(f), d = Object.fromEntries(fd); f.querySelectorAll('input[type=checkbox]').forEach(c => { if (c.dataset.list) d[c.name] = fd.getAll(c.name); else d[c.name] = c.checked; }); set(true); setErr(''); try { await onSubmit(d, f); } catch (x) { setErr(x.message); } finally { set(false); } }}>{children}{err && <p className="err" role="alert">{err}</p>}<div><button disabled={busy}>{busy ? 'Working…' : submit}</button></div></form>;
}
export const Checks = ({ name, options, label = nice, value = [] }) => <div className="checks">{options.map(o => <label key={o}><input type="checkbox" data-list="1" name={name} value={o} defaultChecked={value.includes(o)} /> {label(o)}</label>)}</div>;
export const toLocal = t => { const d = new Date(t - new Date(t).getTimezoneOffset() * 6e4); return d.toISOString().slice(0, 16); };

/* ---------- charts ---------- */
const AsTable = ({ rows, cols }) => <details className="astable"><summary>Show as table</summary><Table head={[cols[0], { num: cols[1] }]} rows={rows.map(r => ({ cells: r }))} /></details>;
export function Bars({ data, format = short, unit = 'Value', label = nice, detail }) {
  const max = Math.max(1, ...data.map(d => d.value)); const [on, set] = useState(null);
  if (!data.length) return <p className="empty">No data for this period.</p>;
  return <div><div className="bars">{data.map((d, i) => <div key={d.label} className="bar" tabIndex={0} onMouseEnter={() => set(i)} onMouseLeave={() => set(null)} onFocus={() => set(i)} onBlur={() => set(null)}><span>{label(d.label)}</span><div><i style={{ width: `calc(${d.value / max * 100}% * .82)` }} hidden={!d.value} /><b>{format(d.value)}</b></div>{on === i && <div className="tip" role="tooltip"><b>{label(d.label)}</b>{unit}: {format(d.value)}{detail && <><br />{detail(d)}</>}</div>}</div>)}</div><AsTable cols={['Name', unit]} rows={data.map(d => [label(d.label), format(d.value)])} /></div>;
}
export function Line({ data, unit }) {
  const [on, set] = useState(null), W = 600, H = 170, L = 34, B = 22, max = Math.max(4, ...data.map(d => d.value)), step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find(s => max / s <= 4) || Math.ceil(max / 4), top = Math.ceil(max / step) * step;
  const x = i => L + i / Math.max(1, data.length - 1) * (W - L - 12), y = v => 8 + (1 - v / top) * (H - B - 8), day = d => new Date(d + 'T00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const pts = data.map((d, i) => `${x(i)},${y(d.value)}`).join(' '), sel = on != null && data[on];
  const move = e => { const r = e.currentTarget.getBoundingClientRect(); set(Math.max(0, Math.min(data.length - 1, Math.round(((e.clientX - r.left) / r.width * W - L) / (W - L - 12) * (data.length - 1))))); };
  return <div className="line"><svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${unit} per day`} tabIndex={0} onMouseMove={move} onMouseLeave={() => set(null)} onKeyDown={e => { if (e.key === 'ArrowRight') set(i => Math.min(data.length - 1, (i ?? -1) + 1)); if (e.key === 'ArrowLeft') set(i => Math.max(0, (i ?? data.length) - 1)); }} onBlur={() => set(null)}>
    {Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step).map(v => <g key={v}><line x1={L} x2={W - 12} y1={y(v)} y2={y(v)} className={v ? 'grid' : 'axis'} /><text x={L - 8} y={y(v) + 4} textAnchor="end">{v}</text></g>)}
    {[0, Math.floor((data.length - 1) / 2), data.length - 1].map((i, k) => <text key={k} x={x(i)} y={H - 5} textAnchor={['start', 'middle', 'end'][k]}>{day(data[i].day)}</text>)}
    <polygon points={`${x(0)},${y(0)} ${pts} ${x(data.length - 1)},${y(0)}`} className="area" /><polyline points={pts} className="ln" />
    {sel && <><line x1={x(on)} x2={x(on)} y1={8} y2={y(0)} className="axis" /><circle cx={x(on)} cy={y(sel.value)} r="5" className="dot" /></>}
  </svg>{sel && <div className="tip" style={{ left: `${Math.min(80, x(on) / W * 100)}%`, top: 0 }}><b>{day(sel.day)}</b>{unit}: {sel.value}</div>}<AsTable cols={['Day', unit]} rows={data.map(d => [day(d.day), d.value])} /></div>;
}
export function Stat({ label, value, now, before, good = 1 }) {
  const ch = before ? (now - before) / before : null;
  return <div className="stat"><span>{label}</span><b>{value}</b>{before !== undefined && <small className={ch == null ? '' : ch * good >= 0 ? 'up' : 'down'}>{ch == null ? 'No earlier data' : `${ch >= 0 ? '▲' : '▼'} ${Math.abs(ch * 100).toFixed(0)}% vs previous 30 days`}</small>}</div>;
}
