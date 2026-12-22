import {
  assertSafeMetadataTestDatabaseUrl,
  assertVerifiedMetadataTestConnection,
} from './metadata-test-database';

describe('assertSafeMetadataTestDatabaseUrl', () => {
  it('accepts the dedicated local integration database', () => {
    expect(
      assertSafeMetadataTestDatabaseUrl(
        'postgresql://postgres@127.0.0.1:5432/solvia_metadata_test',
        'integration',
      ).hostname,
    ).toBe('127.0.0.1');
  });

  it('rejects a remote host even when the database name contains test', () => {
    expect(() =>
      assertSafeMetadataTestDatabaseUrl(
        'postgresql://postgres@example.com/production_test',
        'integration',
      ),
    ).toThrow('loopback PostgreSQL host');
  });

  it('rejects query parameters that override a loopback URL host', () => {
    expect(() =>
      assertSafeMetadataTestDatabaseUrl(
        'postgresql://postgres@127.0.0.1/solvia_metadata_test?host=remote.example.com',
        'integration',
      ),
    ).toThrow('may not override the loopback connection target');
  });

  it('rejects a local development database without the dedicated name', () => {
    expect(() =>
      assertSafeMetadataTestDatabaseUrl(
        'postgresql://postgres@localhost/solvia',
        'integration',
      ),
    ).toThrow('solvia_metadata_test');
  });

  it('requires the separate benchmark database', () => {
    expect(() =>
      assertSafeMetadataTestDatabaseUrl(
        'postgresql://postgres@localhost/solvia_metadata_test',
        'benchmark',
      ),
    ).toThrow('solvia_metadata_benchmark_test');
  });

  it('requires NODE_ENV=test for integration and benchmark databases', () => {
    expect(() =>
      assertSafeMetadataTestDatabaseUrl(
        'postgresql://postgres@localhost/solvia_metadata_test',
        'integration',
        'production',
      ),
    ).toThrow('NODE_ENV=test');
  });

  it('verifies the exact database and both connected loopback addresses', () => {
    expect(() =>
      assertVerifiedMetadataTestConnection({
        databaseName: 'solvia_metadata_test',
        serverAddress: '127.0.0.1/32',
        clientAddress: '::ffff:127.0.0.1/128',
      }),
    ).not.toThrow();
    expect(() =>
      assertVerifiedMetadataTestConnection({
        databaseName: 'solvia_metadata_test',
        serverAddress: '192.168.1.10',
        clientAddress: '127.0.0.1',
      }),
    ).toThrow();
  });
});
