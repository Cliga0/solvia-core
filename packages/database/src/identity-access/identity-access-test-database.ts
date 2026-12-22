import {
  assertTestDatabaseEnvironment,
  assertVerifiedPostgresTestConnection,
  hasPostgresRoutingOverride,
  isVerifiedLoopbackPostgresAddress,
} from '../test-database-safety';

const TEST_DATABASE_NAME = 'solvia_identity_access_test';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

export function assertSafeIdentityAccessTestDatabaseUrl(
  value: string,
  nodeEnvironment: string | undefined = process.env.NODE_ENV,
): URL {
  assertTestDatabaseEnvironment(nodeEnvironment, 'Identity access');

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Identity access test database URL is invalid');
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  let databaseName: string;
  try {
    databaseName = decodeURIComponent(url.pathname.replace(/^\//, ''));
  } catch {
    throw new Error('Identity access test database URL is invalid');
  }

  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('Identity access tests require PostgreSQL');
  }
  if (!LOOPBACK_HOSTS.has(hostname)) {
    throw new Error(
      'Identity access tests may only use a loopback PostgreSQL host',
    );
  }
  if (hasPostgresRoutingOverride(url)) {
    throw new Error(
      'Identity access test URL may not override its loopback connection target',
    );
  }
  if (databaseName !== TEST_DATABASE_NAME) {
    throw new Error(
      `Identity access tests require the dedicated ${TEST_DATABASE_NAME} database`,
    );
  }

  return url;
}

export function assertVerifiedIdentityAccessTestDatabase(
  row:
    | {
        name?: unknown;
        serverAddress?: unknown;
        clientAddress?: unknown;
      }
    | undefined,
): void {
  assertVerifiedPostgresTestConnection(
    {
      databaseName: row?.name,
      serverAddress: row?.serverAddress,
      clientAddress: row?.clientAddress,
    },
    TEST_DATABASE_NAME,
    'Identity access connection',
  );
}

export function isVerifiedLoopbackAddress(value: unknown): boolean {
  return isVerifiedLoopbackPostgresAddress(value);
}
