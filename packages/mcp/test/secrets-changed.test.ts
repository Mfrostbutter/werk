import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';

import {McpService, type SecretStore} from '../src/index.ts';
import {callTool, type Connection} from '../src/manager.ts';
import {FileAuthStore} from '../src/oauth.ts';

const fixture = path.join(import.meta.dirname, 'fixture-server.mjs');
const server = (prefix: string) => ({
  command: process.execPath,
  args: [fixture],
  env: {FIXTURE_PREFIX: prefix},
});

const services: McpService[] = [];
after(() => Promise.all(services.map(s => s.close())));

function setup(values: Map<string, string>, autoStart = false) {
  const base = mkdtempSync(path.join(tmpdir(), 'werk-mcp-rotate-'));
  const globalFile = path.join(base, 'home', 'mcp.json');
  mkdirSync(path.dirname(globalFile), {recursive: true});
  const secrets: SecretStore = {
    names: () => [...values.keys()],
    get: n => values.get(n),
  };

  const service = new McpService({
    globalFile,
    auth: new FileAuthStore(path.join(base, 'home', 'auth.json')),
    secrets,
    autoStart,
  });

  services.push(service);

  return {globalFile, service};
}

const echo = async (conn: Connection) =>
  (await callTool(conn, 'echo', {text: 'hi'}, AbortSignal.timeout(10_000)))
    .output;

const byName = (conns: Connection[], name: string) =>
  conns.find(c => c.server === name)!;

test('a changed secret restarts only the servers that refer to it', async () => {
  const values = new Map([
    ['WERK_TEST_A', 'a1 '],
    ['WERK_TEST_B', 'b1 '],
  ]);

  const {globalFile, service} = setup(values);
  writeFileSync(
    globalFile,
    JSON.stringify({
      mcpServers: {
        a: server('${WERK_TEST_A}'),
        b: server('${WERK_TEST_B}'),
        plain: server('p '),
      },
    }),
  );

  const before = await service.connections();
  assert.equal(before.length, 3);
  assert.equal(await echo(byName(before, 'a')), 'a1 hi');

  values.set('WERK_TEST_A', 'a2 ');
  await service.secretsChanged(['WERK_TEST_A']);

  const after = await service.connections();
  assert.equal(after.length, 3);
  assert.notEqual(byName(after, 'a'), byName(before, 'a'));
  assert.equal(await echo(byName(after, 'a')), 'a2 hi');
  assert.equal(byName(after, 'b'), byName(before, 'b'));
  assert.equal(byName(after, 'plain'), byName(before, 'plain'));
  assert.equal(await echo(byName(after, 'b')), 'b1 hi');
});

test('a server waiting for a secret starts once the secret arrives', async () => {
  const values = new Map<string, string>();
  const {globalFile, service} = setup(values, true);
  writeFileSync(
    globalFile,
    JSON.stringify({mcpServers: {late: server('${WERK_TEST_LATE}')}}),
  );

  await service.start();
  assert.deepEqual(service.server('late')?.missingSecrets, ['WERK_TEST_LATE']);

  values.set('WERK_TEST_LATE', 'late ');
  await service.secretsChanged(['WERK_TEST_LATE']);
  const status = await service.settle('late', 10_000);
  assert.equal(status?.state, 'connected');
  const [conn] = await service.connections(['late']);
  assert.equal(await echo(conn!), 'late hi');
});

test('before servers have ever started, a changed secret starts nothing', async () => {
  const values = new Map([['WERK_TEST_EARLY', 'x ']]);
  const {globalFile, service} = setup(values, true);
  writeFileSync(
    globalFile,
    JSON.stringify({mcpServers: {early: server('${WERK_TEST_EARLY}')}}),
  );

  await service.secretsChanged(['WERK_TEST_EARLY']);
  assert.equal(service.server('early')?.state, 'idle');
});

test('a secret no server refers to changes nothing', async () => {
  const values = new Map([['WERK_TEST_A', 'a1 ']]);
  const {globalFile, service} = setup(values);
  writeFileSync(
    globalFile,
    JSON.stringify({mcpServers: {a: server('${WERK_TEST_A}')}}),
  );

  const [before] = await service.connections();
  await service.secretsChanged(['WERK_TEST_UNUSED']);
  const [after] = await service.connections();
  assert.equal(after, before);
});
