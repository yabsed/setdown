import { expect, test } from 'vitest';
import { hostNames } from './local-hosts';

test('reads every name of a hosts file, without comments and addresses', () => {
  const names = hostNames(['# Static table', '127.0.0.1   localhost localhost.localdomain', '::1 localhost ip6-loopback # loopback',
    '192.168.0.20\tNAS nas.home', '', '   # 10.0.0.1 commented', '10.0.0.9', '10.0.0.7 bad_name$ ok-name'].join('\r\n'));
  expect([...names].sort()).toEqual(['ip6-loopback', 'localhost', 'localhost.localdomain', 'nas', 'nas.home', 'ok-name']);
  expect(hostNames('').size).toBe(0);
});
