import type { IncomingMessage, ServerResponse } from 'http';
import { createHash, timingSafeEqual } from 'crypto';
import type { Config } from '../types/sonos.js';
import { debugManager } from './debug-manager.js';
import { isIpTrusted, type ClientIdentity } from './network-utils.js';

const AUTH_EXEMPT_PATHS = ['/spotify/callback', '/health'];

interface AuthFailure {
  reason: 'missing' | 'invalid-header' | 'invalid-credentials';
  message: string;
  user?: string;
}

function constantTimeEquals(actual: string, expected: string): boolean {
  const digest = (value: string): Buffer => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(actual), digest(expected));
}

function checkCredentials(header: string | undefined, username: string, password: string): AuthFailure | null {
  if (!header || !header.startsWith('Basic ')) {
    return { reason: 'missing', message: 'Authentication required' };
  }

  const credentials = Buffer.from(header.slice('Basic '.length).trim(), 'base64').toString('utf-8');
  const separator = credentials.indexOf(':');
  if (separator === -1) {
    return { reason: 'invalid-header', message: 'Invalid authorization header' };
  }

  const user = credentials.slice(0, separator);
  const userMatches = constantTimeEquals(user, username);
  const passwordMatches = constantTimeEquals(credentials.slice(separator + 1), password);
  return userMatches && passwordMatches
    ? null
    : { reason: 'invalid-credentials', message: 'Invalid credentials', user };
}

/**
 * Applies the configured Basic auth policy. Returns true when the request may proceed;
 * otherwise sends the 401 response and returns false.
 */
export function authorizeRequest(
  req: IncomingMessage,
  res: ServerResponse,
  client: ClientIdentity,
  auth: Config['auth']
): boolean {
  const path = (req.url || '/').split('?')[0] || '/';
  if (!auth?.username || !auth.password || AUTH_EXEMPT_PATHS.includes(path)) return true;

  if (auth.rejectUnauthorized === false) {
    debugManager.debug('api', 'Auth configured but rejectUnauthorized=false, skipping auth check');
    return true;
  }
  if (client.verified && isIpTrusted(client.ip, auth.trustedNetworks || [])) {
    debugManager.debug('api', `Skipping auth for trusted IP: ${client.ip}`);
    return true;
  }

  const failure = checkCredentials(req.headers.authorization, auth.username, auth.password);
  if (!failure) return true;

  debugManager.warn('api', 'Authentication failed', {
    ip: client.ip,
    ...(failure.user !== undefined && { user: failure.user }),
    auth: failure.reason,
    path
  });
  res.statusCode = 401;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('WWW-Authenticate', 'Basic realm="Sonos API"');
  res.end(JSON.stringify({ status: 'error', error: failure.message }));
  return false;
}
