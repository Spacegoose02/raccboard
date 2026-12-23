import { describe, it, expect, afterEach } from 'vitest';
import { isPrivateAddress, assertPublicUrl } from '../../server/netguard.js';

describe('webhook SSRF guard', () => {
  afterEach(() => { delete process.env.ALLOW_PRIVATE_WEBHOOKS; });

  it('flags private, loopback and link-local addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.50', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:192.168.0.1']) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ['1.1.1.1', '172.32.0.1', '8.8.8.8', '2606:4700::1111']) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it('refuses URLs that resolve to a private address', async () => {
    await expect(assertPublicUrl('http://192.168.1.10/hook')).rejects.toThrow(/private network/);
    const fakeDns = async () => [{ address: '10.0.0.5' }];
    await expect(assertPublicUrl('https://sneaky.example/hook', fakeDns)).rejects.toThrow(/private network/);
    await expect(assertPublicUrl('ftp://example.com')).rejects.toThrow(/http or https/);
  });

  it('allows public addresses, and LAN targets when opted in', async () => {
    const publicDns = async () => [{ address: '93.184.216.34' }];
    expect((await assertPublicUrl('https://example.com/hook', publicDns)).host).toBe('example.com');
    process.env.ALLOW_PRIVATE_WEBHOOKS = 'true';
    expect((await assertPublicUrl('http://192.168.1.10/hook')).hostname).toBe('192.168.1.10');
  });
});
