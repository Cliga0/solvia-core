import {
  assertSafeRecordApiTestDatabaseUrl,
  assertSafeRecordTestDatabaseUrl,
} from './record-test-database';

describe('assertSafeRecordTestDatabaseUrl', () => {
  it('accepts only the dedicated loopback PostgreSQL database', () => {
    expect(
      assertSafeRecordTestDatabaseUrl(
        'postgresql://postgres@127.0.0.1:5432/solvia_record_test',
      ).hostname,
    ).toBe('127.0.0.1');
  });

  it('rejects remote hosts and connection target overrides', () => {
    expect(() =>
      assertSafeRecordTestDatabaseUrl(
        'postgresql://postgres@example.com/solvia_record_test',
      ),
    ).toThrow('loopback PostgreSQL host');
    expect(() =>
      assertSafeRecordTestDatabaseUrl(
        'postgresql://postgres@127.0.0.1/solvia_record_test?host=remote.example.com',
      ),
    ).toThrow('override');
  });

  it('rejects development database names', () => {
    expect(() =>
      assertSafeRecordTestDatabaseUrl('postgresql://postgres@localhost/solvia'),
    ).toThrow('solvia_record_test');
  });

  it('requires NODE_ENV=test for record and HTTP database URLs', () => {
    expect(() =>
      assertSafeRecordTestDatabaseUrl(
        'postgresql://postgres@localhost/solvia_record_test',
        'production',
      ),
    ).toThrow('NODE_ENV=test');
    expect(() =>
      assertSafeRecordApiTestDatabaseUrl(
        'postgresql://postgres@localhost/solvia_record_api_test',
        'development',
      ),
    ).toThrow('NODE_ENV=test');
  });

  it('accepts the dedicated loopback API test database', () => {
    expect(
      assertSafeRecordApiTestDatabaseUrl(
        'postgresql://postgres@127.0.0.1:5432/solvia_record_api_test',
      ).hostname,
    ).toBe('127.0.0.1');
    expect(() =>
      assertSafeRecordApiTestDatabaseUrl(
        'postgresql://postgres@127.0.0.1:5432/solvia_record_test',
      ),
    ).toThrow('solvia_record_api_test');
  });
});
