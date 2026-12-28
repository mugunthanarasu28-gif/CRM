import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { api, App, Link, go, ago, Form, Field, Act } from './lib.jsx';
import { Softphone, CallPage } from './phone.jsx';
import { Dashboard, Inbox, Contacts, Contact, Pipeline, Tasks } from './pages/sales.jsx';
import { Units, AdCopy, Marketing, Intel, Analytics } from './pages/growth.jsx';
import { Brokers, Routing, Integrations, Privacy, Portal } from './pages/admin.jsx';

const NAV = [['/', 'Dashboard', 'dashboard', Dashboard], ['/inbox', 'Inbox', 'inbox', Inbox], ['/contacts', 'Contacts', 'contacts', Contacts], ['/pipeline', 'Pipeline', 'deals', Pipeline], ['/tasks', 'Tasks', 'tasks', Tasks], ['/units', 'Projects and units', 'units', Units], ['/adcopy', 'Ad writer', 'adcopy', AdCopy], ['/marketing', 'Marketing', 'marketing', Marketing], ['/market', 'Market watch', 'intel', Intel], ['/analytics', 'Reports', 'analytics', Analytics], ['/brokers', 'Brokers', 'brokers', Brokers], ['/routing', 'Team and routing', 'routing', Routing], ['/integrations', 'Integrations', 'integrations', Integrations], ['/privacy', 'Privacy (PDPA)', 'privacy', Privacy]];

function Login({ onDone }) {
  const [demo, set] = useState([]); const f = useRef(); useEffect(() => { api('/public-config').then(c => set(c.demo)); }, []);
  return <div className="login"><div className="panel"><h1 style={{ marginBottom: 16 }}>Sign in</h1><div ref={f}><Form submit="Sign in" onSubmit={async d => onDone(await api('/login', { body: d }))}><Field label="Email"><input name="email" type="email" autoComplete="username" required /></Field><Field label="Password"><input name="password" type="password" autoComplete="current-password" required /></Field></Form></div>
    {demo.length > 0 && <div className="demo"><p className="mute">Demo accounts, one for each role:</p>{demo.map(u => <button key={u.email} className="ghost" onClick={() => { const i = f.current.querySelectorAll('input'); i[0].value = u.email; i[1].value = u.password; f.current.querySelector('form').requestSubmit(); }}>{u.role[0].toUpperCase() + u.role.slice(1)}: {u.name}</button>)}</div>}</div></div>;
}
function Bell() {
  const [l, set] = useState([]), [open, setOpen] = useState(false); const load = () => api('/notifications').then(set).catch(() => {});
  useEffect(() => { load(); addEventListener('crm-note', load); return () => removeEventListener('crm-note', load); }, []); const n = l.filter(x => !x.read_at).length;
  return <div className="bell"><button className="ghost" aria-expanded={open} onClick={() => { setOpen(!open); if (!open && n) api('/notifications/read', { body: {} }).then(load); }}>Alerts{n ? ` (${n})` : ''}</button>{open && <div className="pop list">{l.length ? l.map(x => <Link key={x.id} className="item" to={x.link || '/'} onClick={() => setOpen(false)}><div><b>{x.title}</b><span className="mute">{ago(x.created_at)}</span></div><p>{x.body}</p></Link>) : <p className="empty">No alerts yet.</p>}</div>}</div>;
}
async function enablePush(key) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('This browser does not support alerts.');
  if (await Notification.requestPermission() !== 'granted') throw new Error('Alerts are blocked in this browser.');
  const reg = await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready;
  const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/')); await api('/me/push', { body: (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, c => c.charCodeAt(0)) })).toJSON() });
}
function Root() {
  const [me, setMe] = useState(undefined), [path, setPath] = useState(location.pathname), [note, setNote] = useState(null), [menu, setMenu] = useState(false), ws = useRef(), queue = useRef([]), bus = useMemo(() => new EventTarget(), []);
  const refresh = useCallback(() => api('/me').then(setMe, () => setMe(null)), []);
  useEffect(() => { if (!location.pathname.startsWith('/call/')) refresh(); const f = () => { setPath(location.pathname); setMenu(false); }; addEventListener('popstate', f); return () => removeEventListener('popstate', f); }, [refresh]);
  const toast = useCallback((text, bad) => { const id = Date.now(); setNote({ text, bad, id }); setTimeout(() => setNote(n => n?.id === id ? null : n), bad ? 7000 : 4000); }, []);
  const wsSend = useCallback(m => { const s = JSON.stringify(m); ws.current?.readyState === 1 ? ws.current.send(s) : queue.current.push(s); }, []);
  const id = me?.id;
  useEffect(() => {
    if (!id) return; let stop = false, timer, first = true;
    const open = () => {
      const s = ws.current = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      s.onopen = () => { queue.current.splice(0).forEach(m => s.send(m)); if (!first) for (const what of ['contacts', 'messages', 'deals']) bus.dispatchEvent(new CustomEvent('refresh', { detail: { what } })); first = false; };
      s.onmessage = e => { const m = JSON.parse(e.data); if (m.type === 'notification') { toast(m.title); dispatchEvent(new Event('crm-note')); } else if (m.type === 'call') bus.dispatchEvent(new CustomEvent('call', { detail: m })); else bus.dispatchEvent(new CustomEvent(m.type, { detail: m })); };
      s.onclose = () => { if (!stop) timer = setTimeout(open, 2500); };
    }; open(); return () => { stop = true; clearTimeout(timer); ws.current?.close(); };
  }, [id, bus, toast]);
  const ctx = useMemo(() => ({ me, bus, toast, wsSend, refresh, can: p => me?.permissions.includes(p) }), [me, bus, toast, wsSend, refresh]);
  if (path.startsWith('/call/')) return <CallPage token={path.slice(6)} />;
  if (me === undefined) return null; if (!me) return <Login onDone={refresh} />;
  const out = async () => { await api('/logout', { body: {} }); go('/'); setMe(null); };
  const extras = <>{note && <div className={'toast' + (note.bad ? ' bad' : '')} role="status">{note.text}</div>}</>;
  if (me.role === 'broker') return <App.Provider value={ctx}><Portal logout={out} bell={<Bell />} />{extras}</App.Provider>;
  const items = NAV.filter(n => me.permissions.includes(n[2])), contact = /^\/contacts\/(\d+)$/.exec(path), hit = contact ? NAV[2] : items.find(n => n[0] === path), View = hit?.[3];
  return <App.Provider value={ctx}><div className="shell"><nav className={'side' + (menu ? ' open' : '')} aria-label="Main"><div className="brand">Estate CRM</div>{items.map(n => <Link key={n[0]} to={n[0]} aria-current={hit === n ? 'page' : undefined}>{n[1]}</Link>)}<div className="who"><b>{me.name}</b>{me.role[0].toUpperCase() + me.role.slice(1)}{me.team ? `, ${me.team}` : ''}<br /><button className="ghost small" onClick={out}>Sign out</button></div></nav>
    <main><div className="top"><button className="ghost burger" onClick={() => setMenu(!menu)}>Menu</button>{me.role === 'agent' && <label><input type="checkbox" checked={me.available} onChange={async e => { await api('/me/available', { body: { available: e.target.checked } }); refresh(); }} /> Available for new leads</label>}{'Notification' in window && Notification.permission === 'default' && <Act className="ghost" run={() => enablePush(me.vapid)} done="Alerts are on for this device.">Turn on device alerts</Act>}<Bell /></div>{contact ? <Contact id={contact[1]} key={contact[1]} /> : View ? <View /> : <p className="empty">This page does not exist, or your role cannot open it.</p>}</main></div><Softphone />{extras}</App.Provider>;
}
createRoot(document.getElementById('root')).render(<Root />);
