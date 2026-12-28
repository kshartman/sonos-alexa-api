import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ApiRouter } from '../../src/api-router.js';
import { TTSService } from '../../src/services/tts-service.js';
import { loadConfiguration } from '../../src/utils/config-loader.js';
import { initializeDebugManager } from '../../src/utils/debug-manager.js';
import { findInvalidNetworks } from '../../src/utils/network-utils.js';
import { createMockRequest, createMockResponse } from '../helpers/test-helpers.js';
import {
  createMockConfig,
  createMockDiscovery,
  MockDefaultRoomManager,
  MockPresetLoader,
  MockTTSService
} from '../helpers/mock-factory.js';

const PASSWORD = 'pass:with:colons';

async function request(url: string, peer: string, authorization?: string) {
  const config = createMockConfig({
    auth: { username: 'admin', password: PASSWORD, trustedNetworks: ['192.168.1.0/24'] },
    pandora: { username: 'listener', password: 'pandora-pw' },
    spotify: { clientId: 'client-id', clientSecret: 'spotify-secret', refreshToken: 'refresh-me' },
    voicerss: 'voice-key',
    tts: { provider: 'google', apiKey: 'tts-key' },
    webhooks: [{ url: 'http://hook.example', headers: { Authorization: 'hook-secret' } }]
  });
  initializeDebugManager(config);
  const router = new ApiRouter(
    createMockDiscovery('Bedroom') as any,
    config,
    new MockPresetLoader() as any,
    new MockDefaultRoomManager(config) as any,
    new MockTTSService() as any
  );
  const req = createMockRequest(url);
  Object.assign(req.socket, { remoteAddress: peer });
  if (authorization) req.headers.authorization = authorization;
  const res = createMockResponse();
  await router.handleRequest(req, res);
  return res.getResponse();
}

const basic = (credentials: string): string => `Basic ${Buffer.from(credentials).toString('base64')}`;

describe('Credential checks', () => {
  it('accepts a password containing colons', async () => {
    assert.strictEqual((await request('/settings', '203.0.113.7', basic(`admin:${PASSWORD}`))).status, 200);
  });

  it('rejects a password truncated at the first colon', async () => {
    assert.strictEqual((await request('/settings', '203.0.113.7', basic('admin:pass'))).status, 401);
  });

  it('rejects credentials without a separator', async () => {
    assert.strictEqual((await request('/settings', '203.0.113.7', basic('admin'))).status, 401);
  });

  it('leaves /health open', async () => {
    assert.strictEqual((await request('/health', '203.0.113.7')).status, 200);
  });

  it('requires authentication for /events', async () => {
    assert.strictEqual((await request('/events', '203.0.113.7')).status, 401);
  });
});

describe('Startup information', () => {
  for (const url of ['/debug/startup', '/debug/startup/config']) {
    it(`redacts secrets in ${url}`, async () => {
      const { status, body } = await request(url, '192.168.1.50');
      assert.strictEqual(status, 200);
      for (const secret of [PASSWORD, 'pandora-pw', 'spotify-secret', 'refresh-me', 'voice-key', 'tts-key', 'hook-secret']) {
        assert.ok(!body.includes(secret), `${secret} must not be returned`);
      }
      assert.ok(body.includes('listener'), 'non-secret settings are still returned');
    });
  }
});

describe('TTS file serving', () => {
  const cached = `${'a'.repeat(32)}.mp3`;
  let dataDir: string;
  let service: TTSService;

  before(async () => {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sonos-tts-'));
    await fs.mkdir(path.join(dataDir, 'tts-cache'));
    await fs.writeFile(path.join(dataDir, 'tts-cache', cached), 'audio');
    await fs.writeFile(path.join(dataDir, 'secret.json'), 'token');
    service = new TTSService(createMockConfig({ dataDir }));
  });

  after(() => fs.rm(dataDir, { recursive: true }));

  it('serves a cached file', async () => {
    assert.strictEqual((await service.serveTTSFile(cached))?.toString(), 'audio');
  });

  it('refuses to leave the cache directory', async () => {
    assert.strictEqual(await service.serveTTSFile('../secret.json'), null);
  });
});

describe('Trusted proxy configuration', () => {
  it('reads AUTH_TRUSTED_PROXIES', () => {
    const saved = { ...process.env };
    Object.assign(process.env, {
      AUTH_USERNAME: 'admin',
      AUTH_PASSWORD: 'secret',
      AUTH_TRUSTED_PROXIES: '172.17.0.1, 10.9.0.0/24'
    });
    try {
      assert.deepStrictEqual(loadConfiguration().config.auth?.trustedProxies, ['172.17.0.1', '10.9.0.0/24']);
    } finally {
      process.env = saved;
    }
  });

  it('identifies invalid entries', () => {
    const entries = ['10.0.0.0/8', 'fd00::/8', 'localhost', '10.0.0.0/33', '10.0.0.0/'];
    assert.deepStrictEqual(findInvalidNetworks(entries), ['localhost', '10.0.0.0/33', '10.0.0.0/']);
  });
});
