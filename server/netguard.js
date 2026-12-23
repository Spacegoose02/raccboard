// @ts-check
// Outgoing webhooks and chat hooks must not reach the server's own network (SSRF).
// Set ALLOW_PRIVATE_WEBHOOKS=true to allow LAN targets on purpose.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const fail = (message) => { throw Object.assign(new Error(message), { status: 400 }); };

/** True for loopback, private, link-local, CGNAT, multicast and other non-public addresses. */
export function isPrivateAddress(ip) {
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  const v = ip.toLowerCase();
  return v === '::' || v === '::1' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || v.startsWith('ff');
}

export const allowPrivate = () => process.env.ALLOW_PRIVATE_WEBHOOKS === 'true';

/** Throws (status 400) unless the URL is http(s) and every address it resolves to is public. */
export async function assertPublicUrl(raw, resolve = lookup) {
  let url;
  try { url = new URL(String(raw)); } catch { fail('Enter a valid URL'); }
  if (!['http:', 'https:'].includes(url.protocol)) fail('URLs must be http or https');
  if (allowPrivate()) return url;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addrs = isIP(host) ? [{ address: host }] : await resolve(host, { all: true }).catch(() => fail(`Couldn't find ${host}`));
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) {
    fail('That address is on a private network. Set ALLOW_PRIVATE_WEBHOOKS=true on the server to allow it.');
  }
  return url;
}
