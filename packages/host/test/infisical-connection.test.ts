import assert from 'node:assert/strict';
import {mkdtempSync, readdirSync, readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';

import type {McpInfisicalConnection} from '@n8n-werk/protocol';

import type {AppContext} from '../src/app-context.ts';
import {openStorage} from '../src/data/pg/open-storage.ts';
import {
  exportSyncMeta,
  importSyncMeta,
  mergeAuthJson,
  withoutDeviceLocalAuth,
} from '../src/data/sync.ts';
import {mcpHandlers} from '../src/handlers/mcp-handlers.ts';
import {
  INFISICAL_NOT_ALLOWED_ERROR,
  InfisicalSecrets,
} from '../src/secret-sources/infisical-secrets.ts';
import type {InfisicalConfig} from '../src/secret-sources/infisical.ts';
import {SettingsStore} from '../src/stores/settings-store.ts';
import {testEnv} from './host-env.ts';

const CLIENT_SECRET = 'client-secret-do-not-leak';
const closers: (() => Promise<void>)[] = [];
after(() => Promise.all(closers.map(close => close())));

/** A site with one folder of secrets that can be changed, and a switch to make it fail. */
async function fakeSite(secrets: Record<string, string>) {
  const site = {url: '', secrets, down: false, logins: [] as unknown[]};
  const server = createServer((req, res) => {
    let text = '';
    req.on('data', chunk => (text += chunk));
    req.on('end', () => {
      const json = (status: number, body: unknown) => {
        res.writeHead(status, {'content-type': 'application/json'});
        res.end(JSON.stringify(body));
      };

      if (site.down) return json(500, {message: 'down'});

      if (req.url === '/api/v1/auth/universal-auth/login') {
        const body = JSON.parse(text) as {clientSecret?: string};
        site.logins.push(body);

        return body.clientSecret === CLIENT_SECRET
          ? json(200, {accessToken: 't', expiresIn: 3600, tokenType: 'Bearer'})
          : json(401, {message: 'no'});
      }

      return json(200, {
        secrets: Object.entries(site.secrets).map(
          ([secretKey, secretValue]) => ({secretKey, secretValue}),
        ),
      });
    });
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  site.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  closers.push(
    () =>
      new Promise(resolve => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );

  return site;
}

const connection = (
  siteUrl: string,
  extra: Partial<McpInfisicalConnection> = {},
): McpInfisicalConnection => ({
  siteUrl,
  clientId: 'client-1',
  clientSecret: CLIENT_SECRET,
  projectId: 'project-1',
  environment: 'prod',
  paths: ['/'],
  recursive: false,
  refreshMinutes: 5,
  ...extra,
});

function memorySettings(saved: Record<string, string> = {}) {
  const local = new Map(Object.entries(saved));
  let stored: InfisicalConfig | null = null;

  return {
    mcpSecrets: {
      names: () => [...local.keys()].sort(),
      get: (n: string) => local.get(n),
      set: (n: string, v: string | null) =>
        void (v === null ? local.delete(n) : local.set(n, v)),
    },
    get infisicalConnection() {
      return stored;
    },
    setInfisicalConnection(config: InfisicalConfig | null) {
      stored = config;
    },
  };
}

function manager(saved: Record<string, string> = {}) {
  const settings = memorySettings(saved);
  const changes: string[][] = [];
  let statusEvents = 0;
  const infisical = new InfisicalSecrets({
    settings,
    onChange: names => changes.push(names),
    onStatus: () => statusEvents++,
  });

  closers.push(async () => infisical.dispose());

  return {settings, infisical, changes, statusEvents: () => statusEvents};
}

test('saving a connection reads from it and reports names, never values or the client secret', async () => {
  const site = await fakeSite({API_TOKEN: 'remote-value', 'not-a-name': 'x'});
  const {infisical, changes, settings} = manager({
    API_TOKEN: 'typed-value',
    LOCAL_ONLY: 'local-value',
  });

  assert.equal(infisical.status().configured, false);
  assert.deepEqual(infisical.status().sources, {
    API_TOKEN: 'local',
    LOCAL_ONLY: 'local',
  });

  const status = await infisical.save(connection(site.url));
  assert.equal(status.configured, true);
  assert.equal(status.connected, true);
  assert.equal(status.hasClientSecret, true);
  assert.equal(status.siteUrl, site.url);
  assert.equal(status.projectId, 'project-1');
  assert.equal(status.environment, 'prod');
  assert.deepEqual(status.paths, ['/']);
  assert.equal(status.secretCount, 1);
  assert.equal(status.skipped, 1);
  assert.equal(status.lastError, null);
  assert.deepEqual(status.sources, {API_TOKEN: 'both', LOCAL_ONLY: 'local'});
  assert.deepEqual(changes, [['API_TOKEN']]);

  const text = JSON.stringify(status);
  assert.ok(!text.includes(CLIENT_SECRET));
  assert.ok(!text.includes('remote-value'));
  assert.ok(!text.includes('typed-value'));

  assert.equal(infisical.store.get('API_TOKEN'), 'remote-value');
  assert.equal(infisical.store.get('LOCAL_ONLY'), 'local-value');
  assert.deepEqual(infisical.secretValues(), ['remote-value']);
  assert.equal(settings.infisicalConnection?.clientSecret, CLIENT_SECRET);
});

test('a rotated value is picked up by refresh, and a failed refresh keeps it', async () => {
  const site = await fakeSite({API_TOKEN: 'v1'});
  const {infisical, changes} = manager();
  await infisical.save(connection(site.url));

  site.secrets = {API_TOKEN: 'v2'};
  const rotated = await infisical.refresh();
  assert.equal(infisical.store.get('API_TOKEN'), 'v2');
  assert.equal(rotated.connected, true);
  assert.deepEqual(changes, [['API_TOKEN'], ['API_TOKEN']]);

  site.down = true;
  const failed = await infisical.refresh();
  assert.equal(failed.connected, false);
  assert.match(failed.lastError ?? '', /HTTP 500/);
  assert.equal(failed.secretCount, 1);
  assert.equal(infisical.store.get('API_TOKEN'), 'v2');
  assert.equal(changes.length, 2);
});

test('testing a connection saves nothing and keeps no values', async () => {
  const site = await fakeSite({API_TOKEN: 'remote-value'});
  const {infisical, changes, settings} = manager();

  const good = await infisical.test(connection(site.url));
  assert.deepEqual(good.test, {
    ok: true,
    secretCount: 1,
    conflicts: [],
    skipped: 0,
  });

  assert.equal(good.configured, false);
  assert.equal(settings.infisicalConnection, null);
  assert.equal(infisical.store.get('API_TOKEN'), undefined);
  assert.deepEqual(changes, []);

  const bad = await infisical.test(
    connection(site.url, {clientSecret: 'wrong-secret-value'}),
  );

  assert.equal(bad.test?.ok, false);
  assert.match(bad.test?.error ?? '', /HTTP 401/);
  assert.ok(!JSON.stringify(bad).includes('wrong-secret-value'));

  const plainHttp = await infisical.test(
    connection('http://secrets.example.com'),
  );

  assert.match(plainHttp.test?.error ?? '', /must use https/);
});

test('a blank client secret reuses the saved one only for the same site and client ID', async () => {
  const site = await fakeSite({A: '1'});
  const other = await fakeSite({A: '1'});
  const {infisical} = manager();

  await assert.rejects(
    infisical.save(connection(site.url, {clientSecret: undefined})),
    /Enter the Infisical client secret/,
  );

  await infisical.save(connection(site.url));
  const kept = await infisical.save(
    connection(site.url, {clientSecret: undefined, refreshMinutes: 30}),
  );

  assert.equal(kept.connected, true);
  assert.equal(kept.refreshMinutes, 30);

  const elsewhere = await infisical.test(
    connection(other.url, {clientSecret: undefined}),
  );

  assert.match(
    elsewhere.test?.error ?? '',
    /Enter the Infisical client secret/,
  );

  assert.deepEqual(other.logins, []);

  await assert.rejects(
    infisical.save(
      connection(site.url, {clientSecret: undefined, clientId: 'client-2'}),
    ),
    /Enter the Infisical client secret/,
  );
});

test('disconnecting forgets the connection and its values, and names them as changed', async () => {
  const site = await fakeSite({API_TOKEN: 'remote-value', OTHER: 'x'});
  const {infisical, changes, settings} = manager({API_TOKEN: 'typed-value'});
  await infisical.save(connection(site.url));
  changes.length = 0;

  const status = infisical.disconnect();
  assert.equal(status.configured, false);
  assert.equal(status.connected, false);
  assert.equal(status.secretCount, 0);
  assert.deepEqual(status.sources, {API_TOKEN: 'local'});
  assert.deepEqual(changes, [['API_TOKEN', 'OTHER']]);
  assert.equal(settings.infisicalConnection, null);
  assert.equal(infisical.store.get('API_TOKEN'), 'typed-value');
  assert.deepEqual(infisical.secretValues(), []);
  await assert.rejects(infisical.refresh(), /No Infisical connection/);
});

test('on start the saved connection is read, and its names are reported once they arrive', async () => {
  const site = await fakeSite({API_TOKEN: 'remote-value'});
  const first = manager();
  await first.infisical.save(connection(site.url));
  first.infisical.dispose();

  const changes: string[][] = [];
  const again = new InfisicalSecrets({
    settings: first.settings,
    onChange: names => changes.push(names),
  });

  closers.push(async () => again.dispose());
  assert.equal(again.store.get('API_TOKEN'), undefined);
  again.start();
  while (changes.length === 0) await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(changes, [['API_TOKEN']]);
  assert.equal(again.store.get('API_TOKEN'), 'remote-value');
});

test('the settings store keeps the connection with its client secret encrypted, and redacts with it', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'werk-infisical-'));
  const store = await SettingsStore.open(testEnv(dir));
  const config: InfisicalConfig = {
    siteUrl: 'https://secrets.example.com',
    clientId: 'client-1',
    clientSecret: CLIENT_SECRET,
    projectId: 'project-1',
    environment: 'prod',
    paths: ['/', '/mcp'],
    recursive: true,
    refreshMinutes: 15,
  };

  assert.equal(store.infisicalConnection, null);
  store.setInfisicalConnection(config);
  store.addSecretValues(() => ['value-from-infisical']);
  await store.flush();

  // No file in the data folder holds the client secret in plain text.
  for (const name of readdirSync(dir, {recursive: true}) as string[]) {
    const file = path.join(dir, name);
    let text: string;

    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }

    assert.ok(!text.includes(CLIENT_SECRET), name);
    assert.ok(!text.includes('value-from-infisical'), name);
  }

  const saved = JSON.parse(readFileSync(path.join(dir, 'auth.json'), 'utf8'));
  assert.equal(saved.infisical.siteUrl, 'https://secrets.example.com');
  assert.notEqual(saved.infisical.clientSecret, CLIENT_SECRET);
  assert.ok(saved.infisical.clientSecret.length > 0);
  assert.ok(
    !readFileSync(path.join(dir, 'settings.json'), 'utf8').includes(
      'secrets.example.com',
    ),
  );

  const values = [...store.secretValues()];
  assert.ok(values.includes(CLIENT_SECRET));
  assert.ok(values.includes('value-from-infisical'));

  const reopened = await SettingsStore.open(testEnv(dir));
  assert.deepEqual(reopened.infisicalConnection, config);
  assert.ok([...reopened.secretValues()].includes(CLIENT_SECRET));

  reopened.setInfisicalConnection(null);
  await reopened.flush();
  assert.equal(reopened.infisicalConnection, null);
  assert.equal(
    JSON.parse(readFileSync(path.join(dir, 'auth.json'), 'utf8')).infisical,
    undefined,
  );
});

test('the connection stays on the device: left out of export, sync and merge', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'werk-infisical-sync-'));
  const store = await SettingsStore.open(testEnv(dir));
  store.mcpSecrets.set?.('LOCAL_TOKEN', 'typed-value');
  store.setInfisicalConnection({
    siteUrl: 'https://secrets.example.com',
    clientId: 'client-1',
    clientSecret: CLIENT_SECRET,
    projectId: 'project-1',
    environment: 'prod',
    paths: ['/'],
    recursive: false,
    refreshMinutes: 5,
  });

  await store.flush();
  const onDisk = readFileSync(path.join(dir, 'auth.json'), 'utf8');
  assert.ok(onDisk.includes('secrets.example.com'));

  const {storage} = await openStorage(dir, false);

  // With and without a cipher to decrypt for the receiving host.
  for (const decrypt of [undefined, testEnv(dir).cipher]) {
    const meta = await exportSyncMeta(storage, decrypt);
    const exported = meta.documents['auth.json'] ?? '';
    const parsed = JSON.parse(exported);
    assert.equal(parsed.infisical, undefined);
    assert.ok(parsed.mcpSecrets.LOCAL_TOKEN);
    assert.ok(!exported.includes('secrets.example.com'));
    assert.ok(!exported.includes('client-1'));
    assert.ok(!exported.includes(CLIENT_SECRET));
  }

  const stripped = JSON.parse(withoutDeviceLocalAuth(onDisk));
  assert.equal(stripped.infisical, undefined);
  assert.ok(stripped.mcpSecrets.LOCAL_TOKEN);
  assert.equal(withoutDeviceLocalAuth('not json'), 'not json');

  // An incoming copy that still carries a connection never adds it to this device.
  assert.equal(mergeAuthJson('{}', JSON.stringify({infisical: {a: 1}})), null);
  const merged = mergeAuthJson(
    JSON.stringify({mcpSecrets: {}}),
    JSON.stringify({infisical: {a: 1}, mcpSecrets: {NEW: 'v'}}),
  );

  assert.deepEqual(JSON.parse(merged ?? '{}'), {mcpSecrets: {NEW: 'v'}});

  // Importing over this device keeps its own connection and ignores an incoming one.
  const incoming = {
    collections: {},
    logs: {},
    documents: {
      'auth.json': JSON.stringify({
        mcpSecrets: {FROM_CLOUD: 'v'},
        infisical: {siteUrl: 'https://other.example.com'},
      }),
    },
  } as unknown as Parameters<typeof importSyncMeta>[1];

  for (const mode of ['merge', 'replace'] as const) {
    await importSyncMeta(storage, incoming, mode);
    const now = JSON.parse(readFileSync(path.join(dir, 'auth.json'), 'utf8'));
    assert.equal(now.infisical.siteUrl, 'https://secrets.example.com', mode);
    assert.equal(now.mcpSecrets.FROM_CLOUD, 'v', mode);
  }
});

test('an operator profile can neither read nor change the connection', async () => {
  const site = await fakeSite({API_TOKEN: 'remote-value'});
  const {infisical, settings} = manager();
  let mode: 'operator' | 'builder' | null = 'operator';
  const handlers = mcpHandlers({
    infisical,
    settings: {
      get activeProfile() {
        return mode ? {mode} : null;
      },
    },
  } as unknown as AppContext);

  for (const req of [
    {type: 'mcp.infisical.status'},
    {type: 'mcp.infisical.save', connection: connection(site.url)},
    {type: 'mcp.infisical.test', connection: connection(site.url)},
    {type: 'mcp.infisical.refresh'},
    {type: 'mcp.infisical.disconnect'},
  ] as const)
    await assert.rejects(
      async () => handlers.mcpInfisical(req),
      new RegExp(INFISICAL_NOT_ALLOWED_ERROR),
      req.type,
    );

  assert.equal(settings.infisicalConnection, null);
  assert.deepEqual(site.logins, []);

  for (const allowed of ['builder', null] as const) {
    mode = allowed;
    const saved = await handlers.mcpInfisical({
      type: 'mcp.infisical.save',
      connection: connection(site.url),
    });

    assert.equal(saved.connected, true);
    const gone = await handlers.mcpInfisical({
      type: 'mcp.infisical.disconnect',
    });

    assert.equal(gone.configured, false);
  }

  const off = mcpHandlers({
    settings: {activeProfile: null},
  } as unknown as AppContext);

  await assert.rejects(
    async () => off.mcpInfisical({type: 'mcp.infisical.status'}),
    /MCP management is disabled/,
  );
});
