import type { IncomingMessage } from 'http';
import { BlockList, isIP } from 'net';

const LOOPBACK_PROXIES = ['127.0.0.0/8', '::1'];
const FORWARDING_HEADERS = ['x-forwarded-for', 'x-real-ip', 'forwarded'];

export interface ClientIdentity {
  /** Resolved client address, or the socket peer when the client is unknown. For logs. */
  ip: string;
  /** Whether the address is reliable enough to be matched against trusted networks. */
  verified: boolean;
}

interface ParsedNetwork {
  address: string;
  prefix: number;
  family: 'ipv4' | 'ipv6';
}

/**
 * Validates an address and returns it in canonical form, with IPv4-mapped IPv6
 * reduced to plain IPv4. Returns null for anything that is not an IP address.
 */
function normalizeIp(raw: string): string | null {
  const address = raw.trim().split('%')[0] || '';
  const version = isIP(address);
  if (version === 0) return null;
  if (version === 4) return address;

  const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
  if (!mapped) return canonical;

  const high = parseInt(mapped[1] as string, 16);
  const low = parseInt(mapped[2] as string, 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

function parseNetwork(network: string): ParsedNetwork | null {
  const [rawAddress = '', rawPrefix, ...rest] = network.trim().split('/');
  const address = normalizeIp(rawAddress);
  if (!address || rest.length > 0) return null;

  const family = isIP(address) === 4 ? 'ipv4' : 'ipv6';
  const maxPrefix = family === 'ipv4' ? 32 : 128;
  if (rawPrefix === undefined) return { address, prefix: maxPrefix, family };
  if (!/^\d{1,3}$/.test(rawPrefix)) return null;

  const prefix = parseInt(rawPrefix, 10);
  return prefix <= maxPrefix ? { address, prefix, family } : null;
}

/** Returns the entries that are neither an IP address nor a valid CIDR range. */
export function findInvalidNetworks(networks: string[]): string[] {
  return networks.filter(network => parseNetwork(network) === null);
}

/** Checks whether an IP address falls inside any of the given addresses or CIDR ranges. */
export function isIpTrusted(ip: string, networks: string[]): boolean {
  const address = normalizeIp(ip);
  if (!address) return false;
  const family = isIP(address) === 4 ? 'ipv4' : 'ipv6';

  return networks.some(entry => {
    const network = parseNetwork(entry);
    if (!network || network.family !== family) return false;
    const range = new BlockList();
    range.addSubnet(network.address, network.prefix, network.family);
    return range.check(address, family);
  });
}

function headerValue(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value.join(',') : value;
}

/**
 * Finds the client named by a trusted proxy. Reads X-Forwarded-For from the right,
 * because only the entries appended by trusted proxies can be believed. Returns null
 * when the headers do not identify a client.
 */
function readForwardedClient(req: IncomingMessage, proxies: string[]): string | null {
  const forwardedFor = headerValue(req, 'x-forwarded-for');
  const hops = forwardedFor === undefined
    ? [headerValue(req, 'x-real-ip') ?? '']
    : forwardedFor.split(',').reverse();

  for (const hop of hops) {
    const address = normalizeIp(hop);
    if (!address) return null;
    if (!isIpTrusted(address, proxies)) return address;
  }
  return null;
}

/**
 * Resolves the client behind a request. Loopback is always treated as a proxy, so a
 * proxy on the same host that omits its headers can never pass for a local client.
 * A peer that is not a trusted proxy but sends forwarding headers is left unverified:
 * it may be a proxy missing from the configuration, whose own address says nothing
 * about the real client.
 */
export function resolveClient(req: IncomingMessage, trustedProxies: string[] = []): ClientIdentity {
  const peer = normalizeIp(req.socket.remoteAddress || '');
  if (!peer) return { ip: 'unknown', verified: false };

  const proxies = [...LOOPBACK_PROXIES, ...trustedProxies];
  if (!isIpTrusted(peer, proxies)) {
    const isForwarded = FORWARDING_HEADERS.some(name => req.headers[name] !== undefined);
    return { ip: peer, verified: !isForwarded };
  }

  const client = readForwardedClient(req, proxies);
  return client ? { ip: client, verified: true } : { ip: peer, verified: false };
}
