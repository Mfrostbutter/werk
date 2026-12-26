import assert from 'node:assert/strict';
import {test} from 'node:test';

import {stackPickButtons} from '../src/renderer/src/features/mods/mod-prompt-layout';
import {
  brokenProfileServers,
  chatHomeProject,
  operatorKeepsCommand,
  operatorMemoryProfile,
  OPERATOR_RAIL_ITEMS,
  type RailItem,
  railItemShown,
  railPageAllowed,
} from '../src/renderer/src/features/settings/operator-mode';

const RAIL: RailItem[] = [
  'bots',
  'chats',
  'workspaces',
  'new-workspace',
  'tasks',
  'memory',
  'scratchpad',
  'keep-awake',
  'settings',
  'account',
];

test('a builder keeps every rail item; an operator keeps chats, settings and the account', () => {
  assert.deepEqual(
    RAIL.filter(item => railItemShown(item, false)),
    RAIL,
  );

  assert.deepEqual(
    RAIL.filter(item => railItemShown(item, true)),
    ['chats', 'settings', 'account'],
  );

  assert.deepEqual([...OPERATOR_RAIL_ITEMS], ['chats', 'settings', 'account']);
});

test('an operator has no Bots, Tasks, Memory or Scratchpad page; Settings stays, and a builder keeps all', () => {
  for (const page of ['bots', 'todos', 'memory', 'scratchpad']) {
    assert.equal(railPageAllowed(page, true), false);
    assert.equal(railPageAllowed(page, false), true);
  }

  assert.equal(railPageAllowed('settings', true), true);
});

test('the palette drops workspace, worktree, model and builder page commands for an operator', () => {
  const hidden = [
    {id: 'project', group: 'Actions'},
    {id: 'project:p1', group: 'Workspaces'},
    {id: 'worktree', group: 'Actions'},
    {id: 'manage-worktrees', group: 'Actions'},
    {id: 'new-sub-thread', group: 'Actions'},
    {id: 'voice-control', group: 'Actions'},
    {id: 'terminal', group: 'Actions'},
    {id: 'changes', group: 'Go to'},
    {id: 'import', group: 'Actions'},
    {id: 'bots', group: 'Go to'},
    {id: 'todos', group: 'Go to'},
    {id: 'memory', group: 'Go to'},
    {id: 'scratchpad', group: 'Go to'},
    {id: 'mcp', group: 'Go to'},
    {id: 'model', group: 'Thread'},
    {id: 'subagent', group: 'Thread'},
  ];

  for (const command of hidden)
    assert.equal(operatorKeepsCommand(command), false, command.id);

  const kept = [
    {id: 'new', group: 'Actions'},
    {id: 'archive-thread', group: 'Actions'},
    {id: 'next-needy', group: 'Actions'},
    {id: 'sidebar', group: 'Actions'},
    {id: 'thread:t1', group: 'Chats'},
    {id: 'find-thread:t1', group: 'Chats'},
    {id: 'settings', group: 'Go to'},
    {id: 'settings:editor', group: 'Settings'},
    {id: 'mod-cmd:inbox:open', group: 'Mods'},
    {id: 'mod-rail:inbox:main', group: 'Mods'},
  ];

  for (const command of kept)
    assert.equal(operatorKeepsCommand(command), true, command.id);
});

test('the place chats start in is the Personal workspace, found by its folder on any platform', () => {
  const repo = {
    id: 'a',
    sources: [{kind: 'folder', path: '/home/sam/code/shop'}],
  };

  const remote = {id: 'b', sources: [{kind: 'repo'}]};
  const posix = {
    id: 'c',
    sources: [{kind: 'folder', path: '/home/sam/n8n Werk/Personal'}],
  };

  const windows = {
    id: 'd',
    sources: [{kind: 'folder', path: 'C:\\Users\\sam\\n8n Werk\\Personal\\'}],
  };

  const legacy = {
    id: 'e',
    sources: [{kind: 'folder', path: '/home/sam/n8n Loop/Personal'}],
  };

  // A folder only named Personal elsewhere is not it.
  const lookalike = {
    id: 'f',
    sources: [{kind: 'folder', path: '/home/sam/Personal'}],
  };

  assert.equal(chatHomeProject([repo, remote, posix])?.id, 'c');
  assert.equal(chatHomeProject([repo, windows])?.id, 'd');
  assert.equal(chatHomeProject([legacy])?.id, 'e');
  assert.equal(chatHomeProject([repo, remote, lookalike]), undefined);
  assert.equal(chatHomeProject([]), undefined);
});

const settingsWith = (
  profile: Record<string, unknown>,
  profiles = true,
): Parameters<typeof operatorMemoryProfile>[0] =>
  ({
    featureFlags: {profiles},
    profiles: [{id: 'desk', name: 'Desk', ...profile}],
    activeProfileId: 'desk',
  }) as Parameters<typeof operatorMemoryProfile>[0];

test('only an operator profile with a memory of its own counts as having one', () => {
  const memory = {own: true, shared: ['house-rules']};

  assert.equal(
    operatorMemoryProfile(settingsWith({mode: 'operator', memory}))?.id,
    'desk',
  );

  for (const none of [
    settingsWith({mode: 'operator'}),
    settingsWith({mode: 'operator', memory: {own: false}}),
    settingsWith({mode: 'builder', memory}),
    settingsWith({memory}),
    // The profiles feature is off.
    settingsWith({mode: 'operator', memory}, false),
    {
      ...settingsWith({mode: 'operator', memory})!,
      activeProfileId: null,
    },
    null,
    undefined,
  ])
    assert.equal(operatorMemoryProfile(none), undefined);
});

test('an operator with a memory keeps the Memory rail item, page and command, and nothing else of a builder', () => {
  assert.deepEqual(
    RAIL.filter(item => railItemShown(item, true, true)),
    ['chats', 'memory', 'settings', 'account'],
  );

  assert.equal(railItemShown('memory', true, false), false);
  assert.equal(railItemShown('memory', false, false), true);

  assert.equal(railPageAllowed('memory', true, true), true);
  assert.equal(railPageAllowed('memory', true, false), false);
  for (const page of ['bots', 'todos', 'scratchpad'])
    assert.equal(railPageAllowed(page, true, true), false, page);

  assert.equal(
    operatorKeepsCommand({id: 'memory', group: 'Go to'}, true),
    true,
  );

  assert.equal(
    operatorKeepsCommand({id: 'memory', group: 'Go to'}, false),
    false,
  );

  for (const id of ['scratchpad', 'todos', 'bots', 'terminal', 'project:p1'])
    assert.equal(operatorKeepsCommand({id, group: 'Go to'}, true), false, id);
});

test("an operator is told of the profile's connections that are not working, and of no others", () => {
  const servers = [
    {name: 'orders', state: 'error'},
    {name: 'accounts', state: 'needs-auth'},
    {name: 'stock', state: 'connected'},
    {name: 'files', state: 'idle', missingSecrets: ['FILES_TOKEN']},
    {name: 'old', state: 'disabled'},
    {name: 'mail', state: 'starting'},
    {name: 'other', state: 'error'},
  ];

  assert.deepEqual(
    brokenProfileServers(
      {mcpServers: ['orders', 'accounts', 'stock', 'files', 'old', 'mail']},
      servers,
    ),
    ['orders', 'accounts', 'files'],
  );

  // A profile that lists no servers gets every enabled one.
  assert.deepEqual(brokenProfileServers({}, servers), [
    'orders',
    'accounts',
    'files',
    'other',
  ]);

  assert.deepEqual(brokenProfileServers({mcpServers: ['stock']}, servers), []);
  assert.deepEqual(brokenProfileServers(null, servers), []);
});

test('long pick labels stack the dialog buttons; short ones share a row', () => {
  assert.equal(
    stackPickButtons([
      'Approve this order and send it to the supplier',
      'Send back for changes',
      'Decline',
    ]),
    true,
  );

  assert.equal(stackPickButtons(['Approve', 'Send back', 'Decline']), false);
  assert.equal(stackPickButtons(['Yes', 'No']), false);
  // Several middling labels do not fit one row either.
  assert.equal(
    stackPickButtons(['Approve the order', 'Send it back', 'Decline it']),
    true,
  );
});
