import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  isInternalIp,
  setWebhookDnsResolverForTests,
  validateWebhookUrl,
} from './urlSafety';

afterEach(() => {
  setWebhookDnsResolverForTests();
});

test('isInternalIp blocks IPv6 unique-local fc00::/7 and fd00::/8 addresses', () => {
  assert.equal(isInternalIp('fc00::1'), true);
  assert.equal(isInternalIp('fcff:ffff::1'), true);
  assert.equal(isInternalIp('fd00::1'), true);
  assert.equal(isInternalIp('fd12:3456:789a::1'), true);
  assert.equal(isInternalIp('fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'), true);
});

test('isInternalIp blocks IPv6 link-local fe80::/10 addresses', () => {
  assert.equal(isInternalIp('fe80::1'), true);
  assert.equal(isInternalIp('fe80::1%eth0'), true);
  assert.equal(isInternalIp('fe9f:1234::1'), true);
  assert.equal(isInternalIp('febf:ffff::1'), true);
});

test('isInternalIp allows public IPv6 addresses', () => {
  assert.equal(isInternalIp('2606:4700:4700::1111'), false);
  assert.equal(isInternalIp('2001:4860:4860::8888'), false);
  // fe00::/12 and fec0:: are outside fe80::/10 (fec0..feff has bit 0x0040 set)
  assert.equal(isInternalIp('fe00::1'), false);
});

test('validateWebhookUrl rejects fc00::/7 and fe80::/10 literal and DNS-resolved URLs', async () => {
  assert.equal((await validateWebhookUrl('https://[fc00::1]/hook')).ok, false);
  assert.equal((await validateWebhookUrl('https://[fd12:3456::1]/hook')).ok, false);
  assert.equal((await validateWebhookUrl('https://[fe80::1]/hook')).ok, false);

  setWebhookDnsResolverForTests(async () => [{ address: 'fd00::42', family: 6 }]);
  assert.equal((await validateWebhookUrl('https://rebind.example.test/hook')).ok, false);

  setWebhookDnsResolverForTests(async () => [{ address: '2606:4700:4700::1111', family: 6 }]);
  assert.equal((await validateWebhookUrl('https://public.example.test/hook')).ok, true);
});
