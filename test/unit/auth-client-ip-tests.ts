import { describe, it, afterEach, mock } from 'node:test';
import assert from 'node:assert';
import type { IncomingHttpHeaders } from 'http';
import { ApiRouter } from '../../src/api-router.js';
import type { Config } from '../../src/types/sonos.js';
import { initializeDebugManager } from '../../src/utils/debug-manager.js';
import { isIpTrusted } from '../../src/utils/network-utils.js';
import { createMockRequest, createMockResponse } from '../helpers/test-helpers.js';
import {
  createMockConfig,
  createMockDiscovery,
  MockDefaultRoomManager,
  MockPresetLoader,
  MockTTSService
} from '../helpers/mock-factory.js';

const LAN_CLIENT = '192.168.1.50';
const PUBLIC_CLIENT = '203.0.113.7';
const PROXY = '10.9.0.1';
const SECOND_PROXY = '10.9.0.2';
const LOOPBACK = '127.0.0.1';

const basicAuth = (username: string, password: string): string =>
  `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;

function createRouter(): ApiRouter {
  const auth = {
    username: 'admin',
    password: 'secret',
    trustedNetworks: ['192.168.1.0/24'],
    trustedProxies: ['10.9.0.0/24']
  };
  const config: Config = createMockConfig({ auth });
  initializeDebugManager(config);
  return new ApiRouter(
    createMockDiscovery('Bedroom') as any,
    config,
    new MockPresetLoader() as any,
    new MockDefaultRoomManager(config) as any,
    new MockTTSService() as any
  );
}

async function statusFor(peer: string | undefined, headers: IncomingHttpHeaders = {}): Promise<number> {
  const req = createMockRequest('/settings');
  Object.assign(req.headers, headers);
  Object.assign(req.socket, { remoteAddress: peer });
  const res = createMockResponse();
  await createRouter().handleRequest(req, res);
  return res.getResponse().status;
}

interface AuthCase {
  name: string;
  peer: string | undefined;
  headers?: IncomingHttpHeaders;
  expected: 200 | 401;
}

const cases: AuthCase[] = [
  { name: 'untrusted peer fakes loopback in X-Forwarded-For', peer: PUBLIC_CLIENT, headers: { 'x-forwarded-for': LOOPBACK }, expected: 401 },
  { name: 'untrusted peer fakes LAN in X-Forwarded-For', peer: PUBLIC_CLIENT, headers: { 'x-forwarded-for': LAN_CLIENT }, expected: 401 },
  { name: 'untrusted peer fakes loopback in X-Real-IP', peer: PUBLIC_CLIENT, headers: { 'x-real-ip': LOOPBACK }, expected: 401 },
  { name: 'untrusted peer fakes LAN in X-Real-IP', peer: PUBLIC_CLIENT, headers: { 'x-real-ip': LAN_CLIENT }, expected: 401 },
  { name: 'untrusted peer fakes a trusted proxy address', peer: PUBLIC_CLIENT, headers: { 'x-forwarded-for': PROXY }, expected: 401 },
  { name: 'untrusted peer without headers', peer: PUBLIC_CLIENT, expected: 401 },
  { name: 'missing peer address', peer: undefined, headers: { 'x-forwarded-for': LAN_CLIENT }, expected: 401 },

  { name: 'proxy appends real public address after faked LAN', peer: PROXY, headers: { 'x-forwarded-for': `${LAN_CLIENT}, ${PUBLIC_CLIENT}` }, expected: 401 },
  { name: 'proxy appends real public address after faked loopback', peer: LOOPBACK, headers: { 'x-forwarded-for': `${LOOPBACK}, ${PUBLIC_CLIENT}` }, expected: 401 },
  { name: 'proxy forwards a real LAN address', peer: PROXY, headers: { 'x-forwarded-for': LAN_CLIENT }, expected: 200 },
  { name: 'proxy forwards a real LAN address after a faked public one', peer: PROXY, headers: { 'x-forwarded-for': `${PUBLIC_CLIENT}, ${LAN_CLIENT}` }, expected: 200 },
  { name: 'extra whitespace around addresses', peer: PROXY, headers: { 'x-forwarded-for': `  ${PUBLIC_CLIENT} ,\t ${LAN_CLIENT}  ` }, expected: 200 },

  { name: 'proxy chain resolves to a LAN client', peer: PROXY, headers: { 'x-forwarded-for': `${PUBLIC_CLIENT}, ${LAN_CLIENT}, ${SECOND_PROXY}` }, expected: 200 },
  { name: 'proxy chain resolves to a public client', peer: PROXY, headers: { 'x-forwarded-for': `${LAN_CLIENT}, ${PUBLIC_CLIENT}, ${SECOND_PROXY}` }, expected: 401 },
  { name: 'chain containing only trusted proxies', peer: PROXY, headers: { 'x-forwarded-for': `${LOOPBACK}, ${SECOND_PROXY}` }, expected: 401 },

  { name: 'proxy with an empty X-Forwarded-For', peer: PROXY, headers: { 'x-forwarded-for': '' }, expected: 401 },
  { name: 'loopback proxy with a blank X-Forwarded-For', peer: LOOPBACK, headers: { 'x-forwarded-for': '  ' }, expected: 401 },
  { name: 'proxy with garbage in X-Forwarded-For', peer: PROXY, headers: { 'x-forwarded-for': 'not-an-ip' }, expected: 401 },
  { name: 'address with trailing garbage', peer: PROXY, headers: { 'x-forwarded-for': `${LAN_CLIENT}garbage` }, expected: 401 },
  { name: 'garbage to the right of a faked LAN address', peer: PROXY, headers: { 'x-forwarded-for': `${LAN_CLIENT}, garbage` }, expected: 401 },
  { name: 'trailing comma after a LAN address', peer: PROXY, headers: { 'x-forwarded-for': `${LAN_CLIENT},` }, expected: 401 },
  { name: 'empty X-Forwarded-For does not fall through to X-Real-IP', peer: PROXY, headers: { 'x-forwarded-for': '', 'x-real-ip': LAN_CLIENT }, expected: 401 },
  { name: 'proxy with no forwarding headers', peer: PROXY, expected: 401 },

  { name: 'proxy sends only X-Real-IP with a LAN address', peer: PROXY, headers: { 'x-real-ip': LAN_CLIENT }, expected: 200 },
  { name: 'proxy sends only X-Real-IP with a public address', peer: PROXY, headers: { 'x-real-ip': PUBLIC_CLIENT }, expected: 401 },
  { name: 'proxy sends only X-Real-IP naming a trusted proxy', peer: PROXY, headers: { 'x-real-ip': LOOPBACK }, expected: 401 },
  { name: 'X-Forwarded-For wins over X-Real-IP', peer: PROXY, headers: { 'x-forwarded-for': PUBLIC_CLIENT, 'x-real-ip': LAN_CLIENT }, expected: 401 },
  { name: 'repeated X-Real-IP is malformed', peer: PROXY, headers: { 'x-real-ip': `${LAN_CLIENT}, ${PUBLIC_CLIENT}` }, expected: 401 },

  { name: 'direct LAN client', peer: LAN_CLIENT, expected: 200 },
  { name: 'unlisted LAN proxy forwarding a public client', peer: LAN_CLIENT, headers: { 'x-forwarded-for': PUBLIC_CLIENT }, expected: 401 },
  { name: 'unlisted LAN proxy forwarding a LAN client', peer: LAN_CLIENT, headers: { 'x-forwarded-for': '192.168.1.60' }, expected: 401 },
  { name: 'unlisted LAN proxy sending only X-Real-IP', peer: LAN_CLIENT, headers: { 'x-real-ip': PUBLIC_CLIENT }, expected: 401 },
  { name: 'credentials through an unlisted LAN proxy', peer: LAN_CLIENT, headers: { 'x-forwarded-for': PUBLIC_CLIENT, authorization: basicAuth('admin', 'secret') }, expected: 200 },
  { name: 'correct credentials from an untrusted address', peer: PUBLIC_CLIENT, headers: { authorization: basicAuth('admin', 'secret') }, expected: 200 },
  { name: 'wrong credentials from an untrusted address', peer: PUBLIC_CLIENT, headers: { authorization: basicAuth('admin', 'wrong') }, expected: 401 },

  { name: 'mapped untrusted peer fakes mapped loopback', peer: `::ffff:${PUBLIC_CLIENT}`, headers: { 'x-forwarded-for': `::ffff:${LOOPBACK}` }, expected: 401 },
  { name: 'mapped untrusted peer fakes mapped LAN in X-Real-IP', peer: `::ffff:${PUBLIC_CLIENT}`, headers: { 'x-real-ip': `::ffff:${LAN_CLIENT}` }, expected: 401 },
  { name: 'mapped proxy forwards mapped LAN', peer: `::ffff:${PROXY}`, headers: { 'x-forwarded-for': `::ffff:${LAN_CLIENT}` }, expected: 200 },
  { name: 'uppercase mapped LAN address', peer: `::ffff:${PROXY}`, headers: { 'x-forwarded-for': `::FFFF:${LAN_CLIENT}` }, expected: 200 },
  { name: 'mapped proxy forwards faked LAN then mapped public', peer: `::ffff:${PROXY}`, headers: { 'x-forwarded-for': `${LAN_CLIENT}, ::ffff:${PUBLIC_CLIENT}` }, expected: 401 },
  { name: 'mapped proxy chain', peer: `::ffff:${PROXY}`, headers: { 'x-forwarded-for': `${LAN_CLIENT}, ::ffff:${SECOND_PROXY}` }, expected: 200 },
  { name: 'mapped proxy with an empty header', peer: `::ffff:${LOOPBACK}`, headers: { 'x-forwarded-for': '' }, expected: 401 },
  { name: 'mapped direct LAN client', peer: `::ffff:${LAN_CLIENT}`, expected: 200 },
  { name: 'IPv6 loopback proxy forwards a public IPv6 client', peer: '::1', headers: { 'x-forwarded-for': `${LAN_CLIENT}, 2001:db8::7` }, expected: 401 }
];

describe('Client IP resolution for authentication', () => {
  afterEach(() => mock.restoreAll());

  for (const { name, peer, headers, expected } of cases) {
    it(`${expected}: ${name}`, async () => {
      assert.strictEqual(await statusFor(peer, headers), expected);
    });
  }

  it('handles repeated X-Forwarded-For headers in order', async () => {
    const headers = { 'x-forwarded-for': [LAN_CLIENT, PUBLIC_CLIENT] } as unknown as IncomingHttpHeaders;
    assert.strictEqual(await statusFor(PROXY, headers), 401);
  });

  it('logs the resolved address rather than a spoofed one', async () => {
    const router = createRouter();
    const warn = mock.method(initializeDebugManager(createMockConfig()), 'warn', () => {});
    const req = createMockRequest('/settings');
    Object.assign(req.headers, { 'x-forwarded-for': `8.8.8.8, ${PUBLIC_CLIENT}` });
    Object.assign(req.socket, { remoteAddress: PROXY });
    await router.handleRequest(req, createMockResponse());

    const failure = warn.mock.calls.find(call => call.arguments[1] === 'Authentication failed');
    assert.ok(failure, 'expected an authentication failure log entry');
    assert.strictEqual((failure.arguments[2] as { ip: string }).ip, PUBLIC_CLIENT);
  });
});

describe('Trusted network matching', () => {
  it('matches an IPv6 address inside an IPv6 CIDR', () => {
    assert.strictEqual(isIpTrusted('fd00::5', ['fd00::/8']), true);
  });

  it('does not match an IPv6 address outside an IPv6 CIDR', () => {
    assert.strictEqual(isIpTrusted('fe80::1', ['fd00::/8']), false);
  });

  it('does not match an address with trailing garbage', () => {
    assert.strictEqual(isIpTrusted('192.168.1.5x', ['192.168.1.0/24']), false);
  });
});
