import {
  assertTestDatabaseEnvironment,
  assertVerifiedPostgresTestConnection,
  hasPostgresRoutingOverride,
  VerifiedPostgresConnection,
} from '../test-database-safety';

export type MetadataTestDatabasePurpose = 'integration' | 'benchmark';

const TEST_DATABASE_NAMES: Record<MetadataTestDatabasePurpose, string> = {
  integration: 'solvia_metadata_test',
  benchmark: 'solvia_metadata_benchmark_test',
};

const LOCAL_DATABASE_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

export function assertSafeMetadataTestDatabaseUrl(
  value: string,
  purpose: MetadataTestDatabasePurpose,
  nodeEnvironment: string | undefined = process.env.NODE_ENV,
): URL {
  assertTestDatabaseEnvironment(nodeEnvironment, 'Metadata');
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new Error('Metadata test database URL is invalid');
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  let databaseName: string;

  try {
    databaseName = decodeURIComponent(url.pathname.replace(/^\//, ''));
  } catch {
    throw new Error('Metadata test database URL is invalid');
  }

  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('Metadata test database URL must use PostgreSQL');
  }

  if (!LOCAL_DATABASE_HOSTS.has(hostname)) {
    throw new Error(
      'Metadata tests and benchmarks may only use a loopback PostgreSQL host',
    );
  }

  if (hasPostgresRoutingOverride(url)) {
    throw new Error(
      'Metadata test database URLs may not override the loopback connection target',
    );
  }

  if (databaseName !== TEST_DATABASE_NAMES[purpose]) {
    throw new Error(
      `Use the dedicated ${TEST_DATABASE_NAMES[purpose]} database for this operation`,
    );
  }

  return url;
}

export function assertVerifiedMetadataTestConnection(
  connection: VerifiedPostgresConnection | undefined,
  purpose: MetadataTestDatabasePurpose = 'integration',
): void {
  assertVerifiedPostgresTestConnection(
    connection,
    TEST_DATABASE_NAMES[purpose],
    'Metadata connection',
  );
}
