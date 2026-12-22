import {
  assertTestDatabaseEnvironment,
  assertVerifiedPostgresTestConnection,
  hasPostgresRoutingOverride,
  isVerifiedLoopbackPostgresAddress,
} from './test-database-safety';

describe('PostgreSQL test database safety', () => {
  it.each([
    '127.0.0.1',
    '127.0.0.1/32',
    '::1',
    '::1/128',
    '::1/64',
    '::ffff:127.0.0.1',
    '::ffff:127.0.0.1/128',
    '::ffff:7f00:1/128',
  ])('accepts loopback PostgreSQL address %s', (address) => {
    expect(isVerifiedLoopbackPostgresAddress(address)).toBe(true);
  });

  it.each([
    '192.168.1.10',
    '192.168.1.10/32',
    '10.0.0.1',
    '8.8.8.8',
    '2001:4860:4860::8888',
    '::ffff:192.168.1.10',
    '127.0.0.1/33',
    '::1/129',
    '127.0.0.1/32/1',
    '127.0.0.999',
    'not-an-ip',
    ' ::1',
    '::1%lo0',
  ])('rejects non-loopback or invalid PostgreSQL address %s', (address) => {
    expect(isVerifiedLoopbackPostgresAddress(address)).toBe(false);
  });

  it('requires NODE_ENV=test', () => {
    expect(() => assertTestDatabaseEnvironment('production', 'Record')).toThrow(
      'NODE_ENV=test',
    );
  });

  it('rejects routing overrides regardless of query parameter casing', () => {
    expect(
      hasPostgresRoutingOverride(
        new URL('postgres://127.0.0.1/solvia_record_test?HOST=remote.example'),
      ),
    ).toBe(true);
  });

  it('requires exact database identity and verified server and client loopback addresses', () => {
    expect(() =>
      assertVerifiedPostgresTestConnection(
        {
          databaseName: 'solvia_record_test',
          serverAddress: '127.0.0.1/32',
          clientAddress: '::1/128',
        },
        'solvia_record_test',
        'Record integration test connection',
      ),
    ).not.toThrow();

    for (const connection of [
      {
        databaseName: 'solvia',
        serverAddress: '127.0.0.1',
        clientAddress: '127.0.0.1',
      },
      {
        databaseName: 'solvia_record_test',
        serverAddress: '192.168.1.10',
        clientAddress: '127.0.0.1',
      },
      {
        databaseName: 'solvia_record_test',
        serverAddress: '127.0.0.1',
        clientAddress: null,
      },
    ]) {
      expect(() =>
        assertVerifiedPostgresTestConnection(
          connection,
          'solvia_record_test',
          'Record integration test connection',
        ),
      ).toThrow();
    }
  });
});
