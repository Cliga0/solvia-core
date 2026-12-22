import ipaddr = require('ipaddr.js');

const VERIFIED_LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1']);
const ROUTING_PARAMETERS = new Set([
  'host',
  'hostaddr',
  'service',
  'servicefile',
]);

export type VerifiedPostgresConnection = {
  databaseName: unknown;
  serverAddress: unknown;
  clientAddress: unknown;
};

export function assertTestDatabaseEnvironment(
  nodeEnvironment: string | undefined,
  label: string,
): void {
  if (nodeEnvironment !== 'test') {
    throw new Error(`${label} PostgreSQL tests require NODE_ENV=test`);
  }
}

export function hasPostgresRoutingOverride(url: URL): boolean {
  return [...url.searchParams.keys()].some((parameter) =>
    ROUTING_PARAMETERS.has(parameter.toLowerCase()),
  );
}

export function isVerifiedLoopbackPostgresAddress(value: unknown): boolean {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.trim() !== value ||
    value.includes('%')
  ) {
    return false;
  }

  try {
    let address: ipaddr.IPv4 | ipaddr.IPv6;
    if (value.includes('/')) {
      const slashIndex = value.indexOf('/');
      if (
        slashIndex !== value.lastIndexOf('/') ||
        !/^(0|[1-9][0-9]*)$/.test(value.slice(slashIndex + 1))
      ) {
        return false;
      }
      [address] = ipaddr.parseCIDR(value);
    } else {
      address = ipaddr.parse(value);
    }

    if (address instanceof ipaddr.IPv6 && address.isIPv4MappedAddress()) {
      address = address.toIPv4Address();
    }

    return VERIFIED_LOOPBACK_ADDRESSES.has(address.toString());
  } catch {
    return false;
  }
}

export function assertVerifiedPostgresTestConnection(
  connection: VerifiedPostgresConnection | undefined,
  expectedDatabaseName: string,
  label: string,
): void {
  if (
    connection?.databaseName !== expectedDatabaseName ||
    !isVerifiedLoopbackPostgresAddress(connection.serverAddress) ||
    !isVerifiedLoopbackPostgresAddress(connection.clientAddress)
  ) {
    throw new Error(
      `${label} is not the verified loopback ${expectedDatabaseName} database`,
    );
  }
}
