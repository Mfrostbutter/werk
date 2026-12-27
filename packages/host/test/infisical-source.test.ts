import assert from 'node:assert/strict';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type {AddressInfo} from 'node:net';
import {after, test} from 'node:test';

import {compositeSecrets} from '../src/secret-sources/composite.ts';
import {
  checkInfisicalSiteUrl,
  type InfisicalConfig,
  InfisicalSource,
  normalizeInfisicalConfig,
} from '../src/secret-sources/infisical.ts';

interface Seen {
  method: string;
  path: string;
  query: Record<string, string>;
  auth?: string;
  body?: unknown;
}

interface Folder {
  secrets: [string, string][];
  imports?: [string, string][][];
}

interface Fake {
  url: string;
  seen: Seen[];
  /** Secrets by folder path. */
  folders: Map<string, Folder>;
  /** Tokens the site accepts. */
  tokens: Set<string>;
  logins: number;
  expiresIn: number;
  /** Replaces the answer of a list call when it returns true. */
  override?: (req: Seen, res: ServerResponse) => boolean;
  /** Whether the site has the current list endpoint. */
  v4: boolean;
}

const closers: (() => Promise<void>)[] = [];
after(() => Promise.all(closers.map(close => close())));

const CLIENT_SECRET = 'client-secret-do-not-leak';

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise(resolve => {
    let text = '';
    req.on('data', chunk => (text += chunk));
    req.on('end', () => resolve(text));
  });
}

const item = ([secretKey, secretValue]: [string, string]) => ({
  secretKey,
  secretValue,
});

async function fakeInfisical(): Promise<Fake> {
  const fake: Fake = {
    url: '',
    seen: [],
    folders: new Map(),
    tokens: new Set(),
    logins: 0,
    expiresIn: 3600,
    v4: true,
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const text = await readBody(req);
    const seen: Seen = {
      method: req.method ?? '',
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      ...(req.headers.authorization ? {auth: req.headers.authorization} : {}),
      ...(text ? {body: JSON.parse(text)} : {}),
    };

    fake.seen.push(seen);

    const json = (status: number, body: unknown) => {
      res.writeHead(status, {'content-type': 'application/json'});
      res.end(JSON.stringify(body));
    };

    if (
      seen.method === 'POST' &&
      seen.path === '/api/v1/auth/universal-auth/login'
    ) {
      const body = seen.body as {clientId?: string; clientSecret?: string};
      if (body.clientId !== 'client-1' || body.clientSecret !== CLIENT_SECRET)
        return json(401, {message: `bad secret ${body.clientSecret}`});
      const token = `token-${++fake.logins}`;
      fake.tokens.add(token);

      return json(200, {
        accessToken: token,
        expiresIn: fake.expiresIn,
        accessTokenMaxTTL: 7200,
        tokenType: 'Bearer',
      });
    }

    const current = seen.path === '/api/v4/secrets' && fake.v4;
    const legacy = seen.path === '/api/v3/secrets/raw';
    if (seen.method !== 'GET' || (!current && !legacy))
      return json(404, {message: 'no such route'});
    if (fake.override?.(seen, res)) return;
    if (!fake.tokens.has((seen.auth ?? '').replace('Bearer ', '')))
      return json(401, {message: 'token expired'});
    const folder = fake.folders.get(seen.query.secretPath ?? '/');
    if (!folder) return json(404, {message: 'folder not found'});

    return json(200, {
      secrets: folder.secrets.map(item),
      imports: (folder.imports ?? []).map(list => ({
        secretPath: '/imported',
        environment: 'prod',
        secrets: list.map(item),
      })),
    });
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  closers.push(
    () =>
      new Promise(resolve => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );

  return fake;
}

const config = (
  fake: Fake,
  extra: Partial<InfisicalConfig> = {},
): InfisicalConfig => ({
  siteUrl: fake.url,
  clientId: 'client-1',
  clientSecret: CLIENT_SECRET,
  projectId: 'project-1',
  environment: 'prod',
  paths: ['/'],
  recursive: false,
  refreshMinutes: 5,
  ...extra,
});

test('signs in with universal auth and lists every configured path', async () => {
  const fake = await fakeInfisical();
  fake.folders.set('/', {secrets: [['API_TOKEN', 'root-value']]});
  fake.folders.set('/mcp', {secrets: [['OTHER_TOKEN', 'mcp-value']]});
  const source = new InfisicalSource(config(fake, {paths: ['/', '/mcp/']}));

  assert.equal(await source.refresh(), true);
  assert.deepEqual(source.names(), ['API_TOKEN', 'OTHER_TOKEN']);
  assert.equal(source.get('API_TOKEN'), 'root-value');
  assert.equal(source.get('OTHER_TOKEN'), 'mcp-value');
  assert.equal(source.get('MISSING'), undefined);

  const [login, first, second] = fake.seen;
  assert.equal(login?.method, 'POST');
  assert.equal(login?.path, '/api/v1/auth/universal-auth/login');
  assert.deepEqual(login?.body, {
    clientId: 'client-1',
    clientSecret: CLIENT_SECRET,
  });

  assert.equal(first?.path, '/api/v4/secrets');
  assert.equal(first?.auth, 'Bearer token-1');
  assert.deepEqual(first?.query, {
    projectId: 'project-1',
    environment: 'prod',
    secretPath: '/',
    viewSecretValue: 'true',
    expandSecretReferences: 'true',
    recursive: 'false',
    includeImports: 'true',
  });

  assert.equal(second?.query.secretPath, '/mcp');
  assert.equal(fake.seen.length, 3);
  assert.equal(fake.logins, 1);

  const status = source.status();
  assert.equal(status.secretCount, 2);
  assert.equal(status.lastError, null);
  assert.equal(typeof status.lastRefreshAt, 'number');
});

test('the earlier path wins a name found twice, and the name is reported', async () => {
  const fake = await fakeInfisical();
  fake.folders.set('/first', {
    secrets: [
      ['SHARED', 'from-first'],
      ['ONLY_FIRST', 'a'],
    ],
  });

  fake.folders.set('/second', {
    secrets: [
      ['SHARED', 'from-second'],
      ['ONLY_SECOND', 'b'],
    ],
  });

  const source = new InfisicalSource(
    config(fake, {paths: ['/first', '/second']}),
  );

  await source.refresh();
  assert.equal(source.get('SHARED'), 'from-first');
  assert.equal(source.get('ONLY_SECOND'), 'b');
  assert.deepEqual(source.status().conflicts, ['SHARED']);
});

test('keys that are not ${NAME} names are skipped and counted', async () => {
  const fake = await fakeInfisical();
  fake.folders.set('/', {
    secrets: [
      ['GOOD_NAME', 'kept'],
      ['bad-name', 'dropped'],
      ['1LEADING_DIGIT', 'dropped'],
      ['has space', 'dropped'],
    ],
  });

  const source = new InfisicalSource(config(fake));
  await source.refresh();
  assert.deepEqual(source.names(), ['GOOD_NAME']);
  assert.equal(source.status().skipped, 3);
});

test("a folder's own secret beats an imported one, and the last import beats earlier ones", async () => {
  const fake = await fakeInfisical();
  fake.folders.set('/', {
    secrets: [['OWN', 'own']],
    imports: [
      [
        ['OWN', 'import-one'],
        ['IMPORTED', 'import-one'],
      ],
      [['IMPORTED', 'import-two']],
    ],
  });

  const source = new InfisicalSource(config(fake));
  await source.refresh();
  assert.equal(source.get('OWN'), 'own');
  assert.equal(source.get('IMPORTED'), 'import-two');
  assert.deepEqual(source.status().conflicts, []);
});

test('signs in again when the token is about to expire', async () => {
  const fake = await fakeInfisical();
  fake.folders.set('/', {secrets: [['A', '1']]});
  fake.expiresIn = 600;
  let now = 1_000_000;
  const source = new InfisicalSource(config(fake), {now: () => now});

  await source.refresh();
  now += 60_000;
  await source.refresh();
  assert.equal(fake.logins, 1);

  now += 600_000;
  assert.equal(await source.refresh(), true);
  assert.equal(fake.logins, 2);
  assert.equal(fake.seen.at(-1)?.auth, 'Bearer token-2');
});

test('signs in again and retries once when the site answers 401', async () => {
  const fake = await fakeInfisical();
  fake.folders.set('/', {secrets: [['A', '1']]});
  const source = new InfisicalSource(config(fake));

  await source.refresh();
  fake.tokens.clear();
  fake.folders.set('/', {secrets: [['A', '2']]});
  assert.equal(await source.refresh(), true);
  assert.equal(source.get('A'), '2');
  assert.equal(fake.logins, 2);
});

test('a failed refresh keeps the last good values and records the error', async () => {
  const fake = await fakeInfisical();
  fake.folders.set('/', {secrets: [['A', 'good-value']]});
  const changes: string[][] = [];
  let refreshes = 0;
  const source = new InfisicalSource(config(fake), {
    onChange: names => changes.push(names),
    onRefresh: () => refreshes++,
  });

  await source.refresh();
  const at = source.status().lastRefreshAt;

  fake.override = (_req, res) => {
    res.writeHead(500, {'content-type': 'application/json'});
    res.end(JSON.stringify({message: 'boom good-value'}));

    return true;
  };

  assert.equal(await source.refresh(), false);
  assert.equal(source.get('A'), 'good-value');
  assert.equal(source.status().secretCount, 1);
  assert.equal(source.status().lastRefreshAt, at);
  assert.match(source.status().lastError ?? '', /HTTP 500/);
  assert.doesNotMatch(source.status().lastError ?? '', /good-value|boom/);
  assert.deepEqual(changes, [['A']]);
  assert.equal(refreshes, 2);

  fake.override = undefined;
  assert.equal(await source.refresh(), true);
  assert.equal(source.status().lastError, null);
});

test('the change event names what changed, appeared or disappeared', async () => {
  const fake = await fakeInfisical();
  fake.folders.set('/', {
    secrets: [
      ['KEPT', 'same'],
      ['ROTATED', 'old'],
      ['REMOVED', 'x'],
    ],
  });

  const changes: string[][] = [];
  const source = new InfisicalSource(config(fake), {
    onChange: names => changes.push(names),
  });

  await source.refresh();
  assert.deepEqual(changes, [['KEPT', 'REMOVED', 'ROTATED']]);

  fake.folders.set('/', {
    secrets: [
      ['KEPT', 'same'],
      ['ROTATED', 'new'],
      ['ADDED', 'y'],
    ],
  });

  await source.refresh();
  assert.deepEqual(changes[1], ['ADDED', 'REMOVED', 'ROTATED']);

  await source.refresh();
  assert.equal(changes.length, 2);
});

test('falls back to the legacy list endpoint on a site without the current one', async () => {
  const fake = await fakeInfisical();
  fake.v4 = false;
  fake.folders.set('/', {secrets: [['A', '1']]});
  const source = new InfisicalSource(config(fake, {recursive: true}));

  assert.equal(await source.refresh(), true);
  assert.equal(source.get('A'), '1');
  const legacy = fake.seen.at(-1);
  assert.equal(legacy?.path, '/api/v3/secrets/raw');
  assert.deepEqual(legacy?.query, {
    workspaceId: 'project-1',
    environment: 'prod',
    secretPath: '/',
    viewSecretValue: 'true',
    expandSecretReferences: 'true',
    recursive: 'true',
    include_imports: 'true',
  });

  const before = fake.seen.length;
  await source.refresh();
  assert.deepEqual(
    fake.seen.slice(before).map(s => s.path),
    ['/api/v3/secrets/raw'],
  );
});

test('a request that gets no answer times out', async () => {
  const fake = await fakeInfisical();
  fake.folders.set('/', {secrets: [['A', '1']]});
  fake.override = () => true;
  const source = new InfisicalSource(config(fake), {timeoutMs: 200});

  assert.equal(await source.refresh(), false);
  assert.match(source.status().lastError ?? '', /no answer within/);
});

test('the site URL must be https unless it is this computer or a private address', () => {
  const allowed = [
    'https://secrets.example.com',
    'https://secrets.example.com/infisical/',
    'http://localhost:8080',
    'http://127.0.0.1:8080',
    'http://[::1]:8080',
    'http://10.1.2.3',
    'http://172.16.0.1',
    'http://172.31.255.255:8080',
    'http://192.168.1.10:8080',
    'http://[fd12:3456::1]',
    'http://vault.local',
    'http://vault.lan:8080',
    'http://vault.internal',
  ];

  for (const url of allowed)
    assert.doesNotThrow(() => checkInfisicalSiteUrl(url));
  assert.equal(
    checkInfisicalSiteUrl('https://secrets.example.com/infisical/'),
    'https://secrets.example.com/infisical',
  );

  const refused = [
    'http://secrets.example.com',
    'http://8.8.8.8',
    'http://172.32.0.1',
    'http://192.169.1.1',
    'http://11.0.0.1',
    'http://[2001:db8::1]',
    'http://10.0.0.1.example.com',
    'http://notlocalhost',
  ];

  for (const url of refused)
    assert.throws(() => checkInfisicalSiteUrl(url), /must use https/, url);

  assert.throws(() => checkInfisicalSiteUrl('ftp://secrets.example.com'));
  assert.throws(() => checkInfisicalSiteUrl('secrets.example.com'));
  assert.throws(() =>
    checkInfisicalSiteUrl('https://user:pw@secrets.example.com'),
  );

  assert.throws(() =>
    checkInfisicalSiteUrl('https://secrets.example.com/?a=1'),
  );
});

test('a config is tidied: default path, limits on the interval, required fields', () => {
  const base: InfisicalConfig = {
    siteUrl: 'https://secrets.example.com/',
    clientId: ' client-1 ',
    clientSecret: 's',
    projectId: 'p',
    environment: 'prod',
    paths: [],
    recursive: false,
    refreshMinutes: 0,
  };

  const tidy = normalizeInfisicalConfig(base);
  assert.equal(tidy.siteUrl, 'https://secrets.example.com');
  assert.equal(tidy.clientId, 'client-1');
  assert.deepEqual(tidy.paths, ['/']);
  assert.equal(tidy.refreshMinutes, 1);
  assert.equal(
    normalizeInfisicalConfig({...base, refreshMinutes: 99_999}).refreshMinutes,
    1440,
  );

  assert.deepEqual(
    normalizeInfisicalConfig({...base, paths: ['mcp/', '/mcp', ' /a//b ']})
      .paths,
    ['/mcp', '/a/b'],
  );

  assert.throws(
    () => normalizeInfisicalConfig({...base, projectId: ' '}),
    /project ID/,
  );
});

test('no thrown error or recorded error repeats a secret value or the client secret', async () => {
  const fake = await fakeInfisical();
  const VALUE = 'super-secret-value-123';
  fake.folders.set('/', {secrets: [['A', VALUE]]});
  const messages: string[] = [];

  const attempt = async (source: InfisicalSource) => {
    try {
      await source.read();
      assert.fail('expected the read to fail');
    } catch (err) {
      messages.push(String((err as Error).message), String(err));
    }

    await source.refresh();
    messages.push(source.status().lastError ?? '');
  };

  // Error statuses whose body holds a value.
  for (const status of [400, 401, 403, 404, 422, 429, 500, 503]) {
    fake.override = (_req, res) => {
      res.writeHead(status, {'content-type': 'application/json'});
      res.end(JSON.stringify({message: `${VALUE} ${CLIENT_SECRET}`}));

      return true;
    };

    await attempt(new InfisicalSource(config(fake)));
  }

  // A success whose body is not JSON.
  fake.override = (_req, res) => {
    res.writeHead(200, {'content-type': 'application/json'});
    res.end(`{"secrets": [{"secretKey": "A", "secretValue": "${VALUE}"`);

    return true;
  };

  await attempt(new InfisicalSource(config(fake)));

  // A refused sign-in, whose answer repeats the secret it was sent.
  fake.override = undefined;
  await attempt(
    new InfisicalSource(config(fake, {clientSecret: `${CLIENT_SECRET}-wrong`})),
  );

  // A site that is not there.
  await attempt(
    new InfisicalSource(config(fake, {siteUrl: 'http://127.0.0.1:1'})),
  );

  assert.ok(messages.length >= 30);

  for (const message of messages) {
    assert.ok(message.length > 0);
    assert.ok(!message.includes(VALUE), message);
    assert.ok(!message.includes(CLIENT_SECRET), message);
  }
});

test('the timer refreshes on its own and dispose stops it', async () => {
  const fake = await fakeInfisical();
  fake.folders.set('/', {secrets: [['A', '1']]});
  let refreshed = 0;
  const source = new InfisicalSource(config(fake), {
    onRefresh: () => refreshed++,
  });

  source.start();
  while (refreshed === 0) await new Promise(r => setTimeout(r, 10));
  assert.equal(source.get('A'), '1');
  source.dispose();
  const seen = fake.seen.length;
  source.start();
  await new Promise(r => setTimeout(r, 50));
  assert.equal(fake.seen.length, seen);
});

test('the composite store answers from Infisical first and says where a name comes from', () => {
  const saved = new Map([
    ['LOCAL_ONLY', 'local'],
    ['IN_BOTH', 'local-copy'],
  ]);

  const remote = new Map([
    ['IN_BOTH', 'remote-copy'],
    ['REMOTE_ONLY', 'remote'],
  ]);

  let connected = true;
  const store = compositeSecrets(
    {
      names: () => [...saved.keys()],
      get: n => saved.get(n),
      set: (n, v) => void (v === null ? saved.delete(n) : saved.set(n, v)),
    },
    () =>
      connected
        ? {names: () => [...remote.keys()], get: n => remote.get(n)}
        : null,
  );

  assert.deepEqual(store.names(), ['IN_BOTH', 'LOCAL_ONLY', 'REMOTE_ONLY']);
  assert.equal(store.get('IN_BOTH'), 'remote-copy');
  assert.equal(store.get('LOCAL_ONLY'), 'local');
  assert.equal(store.get('REMOTE_ONLY'), 'remote');
  assert.equal(store.get('NOWHERE'), undefined);
  assert.equal(store.source('IN_BOTH'), 'both');
  assert.equal(store.source('LOCAL_ONLY'), 'local');
  assert.equal(store.source('REMOTE_ONLY'), 'infisical');
  assert.equal(store.source('NOWHERE'), undefined);

  // Saving and deleting only touch the saved secrets.
  store.set?.('REMOTE_ONLY', 'typed');
  assert.equal(saved.get('REMOTE_ONLY'), 'typed');
  assert.equal(remote.get('REMOTE_ONLY'), 'remote');
  assert.equal(store.get('REMOTE_ONLY'), 'remote');
  assert.equal(store.source('REMOTE_ONLY'), 'both');
  store.set?.('IN_BOTH', null);
  assert.equal(store.source('IN_BOTH'), 'infisical');
  assert.equal(remote.get('IN_BOTH'), 'remote-copy');

  connected = false;
  assert.deepEqual(store.names(), ['LOCAL_ONLY', 'REMOTE_ONLY']);
  assert.equal(store.get('REMOTE_ONLY'), 'typed');
  assert.equal(store.source('IN_BOTH'), undefined);

  // A host that can't save secrets stays that way.
  const readOnly = compositeSecrets(
    {names: () => [], get: () => undefined},
    () => null,
  );

  assert.equal(readOnly.set, undefined);
});
