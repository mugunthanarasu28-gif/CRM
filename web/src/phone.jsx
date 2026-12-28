import { useCallback, useEffect, useRef, useState } from 'react';
import { api, useApp, nice, go } from './lib.jsx';

/** Two-way browser audio. `send` passes connection details to the other side. */
export async function connect({ iceServers, send, onState, onRemote }) {
  const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const pc = new RTCPeerConnection({ iceServers }); let queue = [];
  mic.getTracks().forEach(t => pc.addTrack(t, mic));
  pc.onicecandidate = e => e.candidate && send({ ice: e.candidate }); pc.ontrack = e => onRemote(e.streams[0]); pc.onconnectionstatechange = () => onState(pc.connectionState);
  return {
    mic, async offer() { await pc.setLocalDescription(await pc.createOffer()); send({ sdp: pc.localDescription }); },
    async signal(m) {
      if (m.sdp) { await pc.setRemoteDescription(m.sdp); for (const c of queue) await pc.addIceCandidate(c); queue = []; if (m.sdp.type === 'offer') { await pc.setLocalDescription(await pc.createAnswer()); send({ sdp: pc.localDescription }); } }
      else if (m.ice) pc.remoteDescription ? await pc.addIceCandidate(m.ice) : queue.push(m.ice);
    },
    mute: on => mic.getTracks().forEach(t => { t.enabled = !on; }), close() { mic.getTracks().forEach(t => t.stop()); pc.close(); },
  };
}
/** Records both voices into one file. */
export function record(a, b) {
  const ctx = new AudioContext(), out = ctx.createMediaStreamDestination(); [a, b].forEach(s => ctx.createMediaStreamSource(s).connect(out));
  const r = new MediaRecorder(out.stream, { mimeType: 'audio/webm;codecs=opus' }), parts = []; r.ondataavailable = e => e.data.size && parts.push(e.data); r.start(1000);
  return () => new Promise(ok => { r.onstop = () => { ctx.close(); ok(new Blob(parts, { type: 'audio/webm' })); }; r.state === 'inactive' ? r.onstop() : r.stop(); });
}
const Clock = ({ from }) => { const [, t] = useState(0); useEffect(() => { const i = setInterval(() => t(x => x + 1), 1000); return () => clearInterval(i); }, []); const s = Math.floor((Date.now() - from) / 1000); return <span>{Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</span>; };

/** The agent's phone. Lives in the page shell so moving between screens does not end a call. */
export function Softphone() {
  const { bus, me, toast, wsSend } = useApp(), [call, setCall] = useState(null), audio = useRef(), live = useRef({}); const cur = useRef(null); cur.current = call;
  const send = useCallback(data => wsSend({ type: 'call', callId: cur.current?.id, data }), [wsSend]);
  const finish = useCallback(async tell => {
    const c = cur.current, l = live.current; if (!c) return; live.current = {}; if (tell) send({ end: true }); cur.current = null; setCall(null);
    const blob = l.stop && await l.stop(); l.rtc?.close();
    if (blob?.size) try { await api(`/calls/${c.id}/recording`, { method: 'PUT', raw: blob }); toast('Call ended. The recording is on the customer timeline.'); } catch (e) { toast(`Recording was not saved: ${e.message}`, true); } else toast('Call ended.');
  }, [send, toast]);
  const joined = useCallback(async () => {
    if (live.current.rtc || live.current.starting) return; live.current.starting = true; setCall(c => ({ ...c, state: 'connecting' }));
    try {
      const rtc = await connect({ iceServers: me.iceServers, send, onRemote: s => { audio.current.srcObject = s; audio.current.play().catch(() => {}); live.current.remote = s; },
        onState: s => { if (s === 'connected' && !live.current.stop) { send({ connected: true }); setCall(c => ({ ...c, state: 'live', since: Date.now() })); live.current.stop = record(rtc.mic, live.current.remote); } if (s === 'failed') finish(true); } });
      live.current.rtc = rtc; await rtc.offer();
    } catch (e) { toast(e.name === 'NotAllowedError' ? 'Allow the microphone to make calls.' : `Call could not start: ${e.message}`, true); finish(true); }
  }, [me, send, finish, toast]);
  useEffect(() => {
    const start = e => { if (cur.current) return toast('Finish the current call first.', true); live.current = {}; setCall({ ...e.detail, state: 'waiting' }); cur.current = e.detail; send({ ready: true }); };
    const ring = e => { if (!cur.current) setCall({ id: e.detail.callId, contactId: e.detail.contactId, state: 'ringing' }); };
    const sig = e => { const { callId, data } = e.detail; if (callId !== cur.current?.id) return; if (data.end) finish(false); else if (data.joined) { if (cur.current.state !== 'ringing') joined(); } else live.current.rtc?.signal(data).catch(x => toast(x.message, true)); };
    bus.addEventListener('start-call', start); bus.addEventListener('ring', ring); bus.addEventListener('call', sig);
    return () => { bus.removeEventListener('start-call', start); bus.removeEventListener('ring', ring); bus.removeEventListener('call', sig); };
  }, [bus, joined, finish, send, toast]);
  return <><audio ref={audio} autoPlay />{call && <div className="phone" role="dialog" aria-label="Call">
    {call.state === 'ringing' ? <><b>Incoming website call</b><div className="row"><button onClick={() => { setCall(c => ({ ...c, state: 'waiting' })); cur.current = { ...call, state: 'waiting' }; send({ ready: true }); go(`/contacts/${call.contactId}`); }}>Answer</button><button className="danger" onClick={() => finish(true)}>Decline</button></div></>
      : <><b>{call.name || 'Website caller'}</b>{call.state === 'live' ? <p>Recording · <Clock from={call.since} /></p> : call.state === 'connecting' ? <p>Connecting…</p> : call.link ? <><p>Send this link. The call starts when the customer opens it and agrees to recording.</p><input readOnly value={call.link} aria-label="Call link" onFocus={e => e.target.select()} /><div className="row"><button className="small" onClick={() => navigator.clipboard.writeText(call.link).then(() => toast('Link copied.'))}>Copy link</button>{call.channel && <button className="small ghost" onClick={async () => { try { const r = await api(`/contacts/${call.contactId}/messages`, { body: { channel: call.channel, body: `Please tap to talk with us: ${call.link}` } }); toast(r.status === 'failed' ? r.error : r.status === 'simulated' ? `${nice(call.channel)} is not connected yet, so the link was only recorded.` : 'Link sent.', r.status === 'failed'); } catch (e) { toast(e.message, true); } }}>Send by {nice(call.channel)}</button>}</div></> : <p>Connecting…</p>}
        <div className="row">{call.state === 'live' && <button className="ghost" aria-pressed={!!call.muted} onClick={() => { live.current.rtc.mute(!call.muted); setCall(c => ({ ...c, muted: !c.muted })); }}>{call.muted ? 'Unmute' : 'Mute'}</button>}<button className="danger" onClick={() => finish(true)}>End call</button></div></>}
  </div>}</>;
}

/** The page a customer opens to talk. No account needed. */
export function CallPage({ token }) {
  const [s, set] = useState('ready'), [err, setErr] = useState(''), audio = useRef(), l = useRef({});
  const start = async () => {
    set('connecting'); setErr('');
    try {
      const r = await fetch(`/public/call/${token}`), cfg = await r.json(); if (!r.ok) throw new Error(cfg.error);
      (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach(t => t.stop()); // ask for the microphone before ringing
      const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/call?token=${encodeURIComponent(token)}`), send = m => ws.readyState === 1 && ws.send(JSON.stringify(m)); l.current.ws = ws; let chain = Promise.resolve();
      const end = () => { l.current.rtc?.close(); set('ended'); };
      ws.onmessage = e => { const m = JSON.parse(e.data); if (m.end) return end(); chain = chain.then(async () => { l.current.rtc ||= await connect({ iceServers: cfg.iceServers, send, onRemote: x => { audio.current.srcObject = x; audio.current.play().catch(() => {}); }, onState: x => x === 'connected' ? set('live') : x === 'failed' && end() }); await l.current.rtc.signal(m); }).catch(x => setErr(x.message)); };
      ws.onclose = end;
    } catch (e) { setErr(e.name === 'NotAllowedError' ? 'Please allow the microphone so we can hear you.' : e.name === 'NotFoundError' ? 'No microphone was found on this device.' : e.message); set('ready'); }
  };
  return <div className="call"><audio ref={audio} autoPlay /><h1>{{ ready: 'Talk with our team', connecting: 'Calling…', live: 'You are connected', ended: 'The call has ended' }[s]}</h1>
    {s === 'ready' && <><p>This call is recorded so we can follow up correctly. By joining you agree to the recording.</p><div><button onClick={start}>Agree and join</button></div></>}{s === 'connecting' && <p>Waiting for our team to answer.</p>}{s === 'live' && <p>This call is being recorded.</p>}{['live', 'connecting'].includes(s) && <div><button className="danger" onClick={() => l.current.ws?.send('{"end":true}')}>End call</button></div>}{err && <p className="err" role="alert">{err}</p>}</div>;
}
