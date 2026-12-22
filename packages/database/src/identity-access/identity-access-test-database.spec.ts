import {
  assertSafeIdentityAccessTestDatabaseUrl,
  assertVerifiedIdentityAccessTestDatabase,
  isVerifiedLoopbackAddress,
} from './identity-access-test-database';

describe('identity access test database safety', () => {
  it('accepts only the dedicated loopback PostgreSQL database', () => {
    expect(
      assertSafeIdentityAccessTestDatabaseUrl(
        'postgres://user:pass@127.0.0.1:5432/solvia_identity_access_test',
        'test',
      ).hostname,
    ).toBe('127.0.0.1');
  });

  it.each([
    'postgres://user:pass@example.com:5432/solvia_identity_access_test',
    'postgres://user:pass@localhost:5432/solvia_core',
    'postgres://user:pass@localhost:5432/solvia_identity_access_test?host=remote',
    'mysql://user:pass@localhost:3306/solvia_identity_access_test',
    'not a URL',
  ])('rejects unsafe database URL %s', (url) => {
    expect(() =>
      assertSafeIdentityAccessTestDatabaseUrl(url, 'test'),
    ).toThrow();
  });

  it('requires the test runtime environment', () => {
    expect(() =>
      assertSafeIdentityAccessTestDatabaseUrl(
        'postgres://user:pass@127.0.0.1:5432/solvia_identity_access_test',
        'production',
      ),
    ).toThrow('NODE_ENV=test');
  });

  it.each([
    '127.0.0.1',
    '127.0.0.1/32',
    '::1',
    '::1/128',
    '0:0:0:0:0:0:0:1/128',
    '::ffff:127.0.0.1',
    '::ffff:127.0.0.1/128',
    '::ffff:7f00:1/128',
    '::ffff:127.0.0.1/96',
    '::1/64',
  ])('accepts verified loopback address %s', (address) => {
    expect(isVerifiedLoopbackAddress(address)).toBe(true);
    expect(() =>
      assertVerifiedIdentityAccessTestDatabase({
        name: 'solvia_identity_access_test',
        serverAddress: address,
        clientAddress: '127.0.0.1/32',
      }),
    ).not.toThrow();
  });

  it.each([
    '192.168.1.10',
    '192.168.1.10/32',
    '8.8.8.8',
    '2001:4860:4860::8888',
    '::ffff:192.168.1.10',
    '::ffff:8.8.8.8/128',
    '127.0.0.1/33',
    '::1/129',
    '127.0.0.1/32/1',
    '127.0.0.999',
    'not-an-ip',
    ' ::1',
    '::1%lo0',
  ])('rejects non-loopback or invalid address %s', (address) => {
    expect(isVerifiedLoopbackAddress(address)).toBe(false);
    expect(() =>
      assertVerifiedIdentityAccessTestDatabase({
        name: 'solvia_identity_access_test',
        serverAddress: address,
        clientAddress: '127.0.0.1/32',
      }),
    ).toThrow();
  });

  it('keeps database-name verification independent from address normalization', () => {
    expect(() =>
      assertVerifiedIdentityAccessTestDatabase({
        name: 'solvia_core',
        serverAddress: '127.0.0.1',
        clientAddress: '127.0.0.1',
      }),
    ).toThrow();
  });
});
