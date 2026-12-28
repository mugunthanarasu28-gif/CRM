// Outbound requests to addresses typed in by users. Refuses private networks (SSRF).
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { config } from '../config.js';

const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['2002::', 16]]) blocked.addSubnet(a, p, 'ipv6');
export const isPrivate = ip => {
  const m = /^::ffff:(.+)$/i.exec(ip);
  if (m) return net.isIPv4(m[1]) ? blocked.check(m[1], 'ipv4') : true;
  return blocked.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4');
};
// Checked at connection time, so a name cannot resolve to a safe address first and a private one later.
const lookup = (host, opts, cb) => dns.lookup(host, { ...opts, all: true }, (e, list) => {
  if (e) return cb(e);
  if (!list.length || list.some(a => isPrivate(a.address))) return cb(new Error('address is on a private network'));
  opts.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
});

export async function safeFetch(url, { method = 'GET', headers = {}, body, maxBytes = 2e6, timeout = 12000, redirects = 3 } = {}) {
  const u = new URL(url);
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('only http and https addresses are allowed');
  // Our own demo pages are the one local address that is allowed.
  const own = u.origin === new URL(config.publicUrl).origin && u.pathname.startsWith('/demo/') || config.scrapeAllowHosts.includes(u.host);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!own && net.isIP(host) && isPrivate(host)) throw new Error('address is on a private network');
  const res = await new Promise((resolve, reject) => {
    // agent: false opens a new connection each time; a reused one would skip the address check above.
    const req = (u.protocol === 'https:' ? https : http).request(u, { agent: false, method, headers: { 'user-agent': 'RealEstateCRM-MarketMonitor/1.0', ...headers }, ...(own ? {} : { lookup }), signal: AbortSignal.timeout(timeout) }, r => {
      const chunks = []; let n = 0;
      r.on('data', c => { n += c.length; if (n > maxBytes) { req.destroy(new Error('page is too large')); } else chunks.push(c); });
      r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, text: Buffer.concat(chunks).toString('utf8'), url }));
      r.on('error', reject);
    });
    req.on('error', reject); req.end(body);
  });
  if (method === 'GET' && [301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
    if (!redirects) throw new Error('too many redirects');
    return safeFetch(new URL(res.headers.location, u).href, { method, headers, maxBytes, timeout, redirects: redirects - 1 });
  }
  return res;
}
