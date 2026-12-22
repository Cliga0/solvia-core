import {
  assertTestDatabaseEnvironment,
  assertVerifiedPostgresTestConnection,
  hasPostgresRoutingOverride,
  type VerifiedPostgresConnection,
} from '../test-database-safety';

const TEST_DATABASE_NAME = 'solvia_authorization_test';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

export function assertSafeAuthorizationTestDatabaseUrl(
  value: string,
  nodeEnvironment: string | undefined = process.env.NODE_ENV,
): URL {
  assertTestDatabaseEnvironment(nodeEnvironment, 'Authorization');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Authorization test database URL is invalid');
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  let databaseName: string;
  try {
    databaseName = decodeURIComponent(url.pathname.replace(/^\//, ''));
  } catch {
    throw new Error('Authorization test database URL is invalid');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('Authorization tests require PostgreSQL');
  }
  if (!LOOPBACK_HOSTS.has(hostname) || hasPostgresRoutingOverride(url)) {
    throw new Error(
      'Authorization tests require a direct loopback PostgreSQL connection',
    );
  }
  if (databaseName !== TEST_DATABASE_NAME) {
    throw new Error(
      `Authorization tests require the dedicated ${TEST_DATABASE_NAME} database`,
    );
  }
  return url;
}

export function assertVerifiedAuthorizationTestConnection(
  row: VerifiedPostgresConnection | undefined,
): void {
  assertVerifiedPostgresTestConnection(
    row,
    TEST_DATABASE_NAME,
    'Authorization integration connection',
  );
}
