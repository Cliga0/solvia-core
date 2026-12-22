import {
  assertTestDatabaseEnvironment,
  assertVerifiedPostgresTestConnection,
  hasPostgresRoutingOverride,
  VerifiedPostgresConnection,
} from '../test-database-safety';

const TEST_DATABASE_NAME = 'solvia_record_test';
const API_TEST_DATABASE_NAME = 'solvia_record_api_test';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

export function assertSafeRecordTestDatabaseUrl(
  value: string,
  nodeEnvironment: string | undefined = process.env.NODE_ENV,
): URL {
  return assertSafeDedicatedDatabaseUrl(
    value,
    TEST_DATABASE_NAME,
    nodeEnvironment,
  );
}

export function assertSafeRecordApiTestDatabaseUrl(
  value: string,
  nodeEnvironment: string | undefined = process.env.NODE_ENV,
): URL {
  return assertSafeDedicatedDatabaseUrl(
    value,
    API_TEST_DATABASE_NAME,
    nodeEnvironment,
  );
}

export function assertVerifiedRecordTestConnection(
  connection: VerifiedPostgresConnection | undefined,
  api = false,
): void {
  const expectedDatabaseName = api
    ? API_TEST_DATABASE_NAME
    : TEST_DATABASE_NAME;
  assertVerifiedPostgresTestConnection(
    connection,
    expectedDatabaseName,
    api ? 'Record API integration connection' : 'Record integration connection',
  );
}

function assertSafeDedicatedDatabaseUrl(
  value: string,
  expectedDatabaseName: string,
  nodeEnvironment: string | undefined,
): URL {
  assertTestDatabaseEnvironment(nodeEnvironment, 'Record');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Record test database URL is invalid');
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  let databaseName: string;
  try {
    databaseName = decodeURIComponent(url.pathname.replace(/^\//, ''));
  } catch {
    throw new Error('Record test database URL is invalid');
  }

  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('Record tests require PostgreSQL');
  }
  if (!LOOPBACK_HOSTS.has(hostname)) {
    throw new Error('Record tests may only use a loopback PostgreSQL host');
  }
  if (hasPostgresRoutingOverride(url)) {
    throw new Error(
      'Record test URL may not override its loopback connection target',
    );
  }
  if (databaseName !== expectedDatabaseName) {
    throw new Error(
      `Record tests require the dedicated ${expectedDatabaseName} database`,
    );
  }

  return url;
}
