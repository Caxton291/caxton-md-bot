// Safe outgoing web requests for admin-created commands.
// Blocks private/internal addresses so a command can never be used to poke at the server's own network.
const dns = require('dns').promises;
const net = require('net');

// Expand any IPv6 text form (including "::" and a dotted IPv4 tail) into 8 numeric groups.
function expandIPv6(ip) {
  let x = ip.toLowerCase().split('%')[0];
  const tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(x);
  if (tail) {
    const [p, q, r, t] = tail.slice(1).map(Number);
    x = x.slice(0, tail.index) + ((p << 8) | q).toString(16) + ':' + ((r << 8) | t).toString(16);
  }
  const [head, rest] = x.split('::');
  const h1 = head ? head.split(':') : [];
  const h2 = rest !== undefined && rest ? rest.split(':') : [];
  const fill = rest === undefined ? [] : Array(8 - h1.length - h2.length).fill('0');
  return [...h1, ...fill, ...h2].map((g) => parseInt(g || '0', 16));
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const g = expandIPv6(ip);
    const embedded = `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
    if (g.slice(0, 5).every((n) => n === 0) && g[5] === 0xffff) return isPrivateIp(embedded); // ::ffff:a.b.c.d
    if (g.slice(0, 6).every((n) => n === 0)) return true;                                     // ::, ::1, ::a.b.c.d
    if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((n) => n === 0)) return isPrivateIp(embedded); // NAT64
    if ((g[0] & 0xfe00) === 0xfc00) return true;   // fc00::/7 unique local
    if ((g[0] & 0xffc0) === 0xfe80) return true;   // fe80::/10 link-local
    if ((g[0] & 0xff00) === 0xff00) return true;   // multicast
    return false;
  }
  return true;
}

async function assertPublicUrl(raw, { allowPrivate = false } = {}) {
  let u;
  try { u = new URL(raw); } catch { throw new Error('That is not a valid web address.'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Only http and https addresses are allowed.');
  if (u.username || u.password) throw new Error('Addresses containing a username or password are not allowed.');
  if (allowPrivate) return u;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  let addrs;
  try { addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }); }
  catch { throw new Error('That web address could not be found.'); }
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
    throw new Error('That address is not allowed (it points to a private or internal network).');
  }
  return u;
}

// GET a URL and return the body as text (max 200 KB, 8 s, up to 3 redirects, every hop checked).
async function fetchText(raw, { timeoutMs = 8000, maxBytes = 200_000, allowPrivate = false } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    let current = raw;
    for (let hop = 0; hop <= 3; hop++) {
      await assertPublicUrl(current, { allowPrivate });
      const res = await fetch(current, {
        signal: ctrl.signal,
        redirect: 'manual',
        headers: { 'user-agent': 'CaxtonMDBot/1.0', accept: 'application/json,text/plain,*/*' },
      });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get('location');
        if (!loc) throw new Error('The service sent a bad redirect.');
        current = new URL(loc, current).toString();
        continue;
      }
      if (!res.ok) throw new Error(`The service answered with status ${res.status}.`);
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > maxBytes) { ctrl.abort(); throw new Error('The response was too large.'); }
        chunks.push(value);
      }
      return Buffer.concat(chunks).toString('utf8');
    }
    throw new Error('Too many redirects.');
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('The service took too long to answer.');
    if (e instanceof TypeError) throw new Error('Could not reach that service.');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { assertPublicUrl, fetchText, isPrivateIp };
