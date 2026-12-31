import { afterEach, describe, expect, it, vi } from 'vitest';
import { localPath } from '../../src/core/local-path.ts';
import { isOwnHost } from '../../src/server/host.ts';

describe('names that the app answers to', () => {
  afterEach(() => void vi.unstubAllEnvs());

  it.each([null, 'localhost', 'localhost:3000', '127.0.0.1:3000', '[::1]:3000', '192.168.1.20:3000', 'masaustu', 'masaustu.local:3000', 'nas.lan', 'studyo.home.arpa'])(
    'include %s, which nobody else can own',
    (host) => expect(isOwnHost(host)).toBe(true),
  );

  it.each(['evil.example', 'localhost.evil.example', '127.0.0.1.evil.example', 'x@evil.example', 'evil.example#.local', 'a b', ''])(
    'do not include “%s”',
    (host) => expect(isOwnHost(host)).toBe(false),
  );

  it('include the public address from the settings', () => {
    vi.stubEnv('APP_URL', 'https://Video.example.com/');
    expect(isOwnHost('video.example.com')).toBe(true);
    expect(isOwnHost('video.example.com:8443')).toBe(true);
    expect(isOwnHost('other.example.com')).toBe(false);
    // Not a complete address, so nobody knows what is meant.
    vi.stubEnv('APP_URL', 'video.example.com');
    expect(isOwnHost('video.example.com')).toBe(false);
  });
});

describe('addresses to return to', () => {
  it.each([
    ['/', '/'],
    ['/projects/abc?x=1#y', '/projects/abc?x=1#y'],
    ['/a/../b', '/b'],
  ])('%s stays in the app', (value, expected) => expect(localPath(value)).toBe(expected));

  it.each([null, undefined, '', 'https://evil.example', '//evil.example', '/\\evil.example', '/.//evil.example', '/x/..//evil.example', '/\t/evil.example', 'javascript:alert(1)'])(
    '%s does not lead anywhere else',
    (value) => expect(localPath(value)).toBeNull(),
  );
});
