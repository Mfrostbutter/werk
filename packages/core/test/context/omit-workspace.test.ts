import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';

import {LocalSandbox} from '@n8n-werk/sandbox';

import {mergeProviders} from '../../src/control/capabilities/providers.ts';
import {
  buildContext,
  renderContext,
} from '../../src/intelligence/context/context-block.ts';

const dirs: string[] = [];

after(() => {
  for (const d of dirs) rmSync(d, {recursive: true, force: true});
});

/** A git folder with a file, an instruction file and an uncommitted change. */
function workspace(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'werk-omit-'));
  dirs.push(dir);
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: dir,
      stdio: 'pipe',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      },
    });

  git('init', '-b', 'main');
  writeFileSync(path.join(dir, 'ledger-secret.txt'), 'a\n');
  writeFileSync(path.join(dir, 'AGENTS.md'), 'Always run the linter.\n');
  git('add', '.');
  git('commit', '-m', 'init');
  writeFileSync(path.join(dir, 'untracked-note.txt'), 'b\n');

  return dir;
}

test('omitWorkspace leaves the folder, its files, git, the platform and instruction files out of the context', async () => {
  const dir = workspace();
  const sandbox = new LocalSandbox({root: dir, isolation: 'none'});
  const sections = [
    {slot: 'app' as const, title: 'Profile', context: 'Active profile: Orders'},
  ];

  const full = renderContext(
    await buildContext({sandbox, policy: 'ask', sections}, {snapshots: true}),
  );

  // The ordinary context does tell all of it, so the check below means something.
  assert.ok(full.includes(dir));
  assert.ok(full.includes('ledger-secret.txt'));
  assert.ok(full.includes('# Git status'));
  assert.ok(full.includes('Always run the linter.'));
  assert.ok(full.includes('Platform:'));

  const built = await buildContext(
    {sandbox, policy: 'ask', sections, omitWorkspace: true},
    {snapshots: true},
  );

  assert.deepEqual(
    built.map(s => s.title),
    ['Environment', 'Profile'],
  );

  const text = renderContext(built);
  assert.ok(!text.includes(dir));
  assert.ok(!text.includes(path.basename(dir)));
  assert.ok(!text.includes('ledger-secret.txt'));
  assert.ok(!text.includes('untracked-note.txt'));
  assert.ok(!text.includes('main'));
  assert.ok(!text.includes('Always run the linter.'));
  assert.ok(!/Platform|Sandbox|Workspace|Approval policy/.test(text));
  assert.match(built[0]!.body, /^- Today's date: .+$/);
  assert.ok(text.includes('Active profile: Orders'));

  // A later turn's context, built without snapshots, says no more.
  const later = await buildContext(
    {sandbox, policy: 'ask', sections, omitWorkspace: true},
    {snapshots: false},
  );

  assert.deepEqual(later, built);
});

test('omitWorkspace keeps the tool catalog and survives a merge of providers', async () => {
  const dir = workspace();
  const sandbox = new LocalSandbox({root: dir, isolation: 'none'});
  const built = await buildContext(
    {sandbox, policy: 'ask', namespaces: [], omitWorkspace: true},
    {snapshots: true},
  );

  assert.deepEqual(
    built.map(s => s.title),
    ['Environment', 'Tool catalog'],
  );

  assert.equal(
    mergeProviders({tools: {}, omitWorkspace: true}, {tools: {}}).omitWorkspace,
    true,
  );

  assert.equal(
    mergeProviders({tools: {}}, {tools: {}}).omitWorkspace,
    undefined,
  );
});
