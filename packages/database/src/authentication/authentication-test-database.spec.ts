import {
  assertSafeAuthenticationTestDatabaseUrl,
  isAllowedLoopbackAddress,
} from './authentication-test-database';

describe('authentication test database guard', () => {
  it.each(['127.0.0.1', '::1', '::ffff:127.0.0.1'])(
    'accepts loopback host %s',
    (address) => {
      expect(isAllowedLoopbackAddress(address)).toBe(true);
    },
  );

  it.each(['192.168.1.10', '10.0.0.5', '8.8.8.8', 'not-an-ip'])(
    'rejects non-loopback or invalid host %s',
    (address) => {
      expect(isAllowedLoopbackAddress(address)).toBe(false);
    },
  );

  it('requires a test environment, exact database name and numeric loopback URL', () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';
    try {
      expect(() =>
        assertSafeAuthenticationTestDatabaseUrl(
          'postgresql://tester:secret@127.0.0.1:5432/solvia',
        ),
      ).toThrow('dedicated solvia_authentication_test database');
      expect(() =>
        assertSafeAuthenticationTestDatabaseUrl(
          'postgresql://tester:secret@192.168.1.10:5432/solvia_authentication_test',
        ),
      ).toThrow('numeric loopback host');
      expect(
        assertSafeAuthenticationTestDatabaseUrl(
          'postgresql://tester:secret@127.0.0.1:5432/solvia_authentication_test',
        ).pathname,
      ).toBe('/solvia_authentication_test');
      expect(() =>
        assertSafeAuthenticationTestDatabaseUrl(
          'postgresql://tester:secret@127.0.0.1:5432/solvia_authentication_test?HOST=remote.example.com',
        ),
      ).toThrow('override its loopback connection target');
    } finally {
      if (previous === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = previous;
      }
    }
  });
});
