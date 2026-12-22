import { isIP } from 'node:net';

import {
  assertVerifiedPostgresTestConnection,
  hasPostgresRoutingOverride,
  isVerifiedLoopbackPostgresAddress,
} from '../test-database-safety';

const EXPECTED_DATABASE_NAME = 'solvia_authentication_test';

export function assertSafeAuthenticationTestDatabaseUrl(
  value: string | undefined,
): URL {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('Authentication PostgreSQL tests require NODE_ENV=test');
  }
  if (!value) {
    throw new Error('AUTHENTICATION_TEST_DATABASE_URL is required');
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Authentication test database URL is invalid');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('Authentication test database URL must use PostgreSQL');
  }
  if (decodeURIComponent(url.pathname.slice(1)) !== EXPECTED_DATABASE_NAME) {
    throw new Error(
      `Authentication tests require the dedicated ${EXPECTED_DATABASE_NAME} database`,
    );
  }

  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!isAllowedLoopbackAddress(host)) {
    throw new Error(
      'Authentication test database must use a numeric loopback host',
    );
  }
  if (hasPostgresRoutingOverride(url)) {
    throw new Error(
      'Authentication test URL may not override its loopback connection target',
    );
  }
  return url;
}

export function isAllowedLoopbackAddress(value: string): boolean {
  return isIP(value) !== 0 && isVerifiedLoopbackPostgresAddress(value);
}

export function assertVerifiedAuthenticationTestConnection(identity: {
  databaseName: string;
  serverAddress: string | null;
  clientAddress: string | null;
}): void {
  assertVerifiedPostgresTestConnection(
    identity,
    EXPECTED_DATABASE_NAME,
    'Authentication connection',
  );
}
