import { parseEnvironment } from './environment.schema';

describe('parseEnvironment', () => {
  it('uses local development defaults without infrastructure', () => {
    expect(parseEnvironment({})).toMatchObject({
      NODE_ENV: 'development',
      PORT: 3000,
      DATABASE_ENABLED: false,
      REDIS_ENABLED: false,
    });
  });

  it('requires a database URL when the database is enabled', () => {
    expect(() => parseEnvironment({ DATABASE_ENABLED: 'true' })).toThrow(
      'DATABASE_URL is required when DATABASE_ENABLED=true',
    );
  });

  it('rejects a malformed port and a Redis URL with the wrong protocol', () => {
    expect(() => parseEnvironment({ PORT: '70000' })).toThrow('PORT');
    expect(() =>
      parseEnvironment({
        REDIS_ENABLED: 'true',
        REDIS_URL: 'http://localhost:6379',
      }),
    ).toThrow('REDIS_URL');
  });

  it('requires PostgreSQL and a private rate-limit key when authentication is enabled', () => {
    expect(() => parseEnvironment({ AUTHENTICATION_ENABLED: 'true' })).toThrow(
      'Authentication requires DATABASE_ENABLED=true',
    );
    expect(() =>
      parseEnvironment({
        DATABASE_ENABLED: 'true',
        DATABASE_URL: 'postgresql://solvia:solvia@127.0.0.1:5432/solvia',
        AUTHENTICATION_ENABLED: 'true',
      }),
    ).toThrow('AUTHENTICATION_RATE_LIMIT_HMAC_KEY');
  });

  it('requires a versioned outbox key ring and complete HTTPS provider configuration', () => {
    const authenticationEnvironment = {
      DATABASE_ENABLED: 'true',
      DATABASE_URL: 'postgresql://solvia:solvia@127.0.0.1:5432/solvia',
      AUTHENTICATION_ENABLED: 'true',
      AUTHENTICATION_RATE_LIMIT_HMAC_KEY:
        'test-authentication-rate-limit-key-with-over-32-bytes',
    };
    expect(() => parseEnvironment(authenticationEnvironment)).toThrow(
      'AUTHENTICATION_OUTBOX_ENCRYPTION_KEYS',
    );
    expect(() =>
      parseEnvironment({
        ...authenticationEnvironment,
        AUTHENTICATION_OUTBOX_ENCRYPTION_KEYS:
          '{"test":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}',
        AUTHENTICATION_OUTBOX_ACTIVE_KEY_ID: 'test',
        AUTHENTICATION_EMAIL_PROVIDER_ENDPOINT:
          'http://mailer.example.test/send',
      }),
    ).toThrow('HTTPS');
    expect(
      parseEnvironment({
        ...authenticationEnvironment,
        AUTHENTICATION_OUTBOX_ENCRYPTION_KEYS:
          '{"test":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}',
        AUTHENTICATION_OUTBOX_ACTIVE_KEY_ID: 'test',
      }),
    ).toMatchObject({ AUTHENTICATION_ENABLED: true });
  });

  it('validates bounded Argon2id configuration', () => {
    expect(() =>
      parseEnvironment({ AUTHENTICATION_ARGON2_MEMORY_KIB: '1024' }),
    ).toThrow('AUTHENTICATION_ARGON2_MEMORY_KIB');
    expect(
      parseEnvironment({
        AUTHENTICATION_ARGON2_MEMORY_KIB: '65536',
        AUTHENTICATION_ARGON2_TIME_COST: '3',
        AUTHENTICATION_ARGON2_PARALLELISM: '4',
      }),
    ).toMatchObject({ AUTHENTICATION_ARGON2_MEMORY_KIB: 65_536 });
  });
});
