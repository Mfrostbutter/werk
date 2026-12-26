import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  chatHomeProject,
  operatorKeepsCommand,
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
    {id: 'settings:profiles', group: 'Settings'},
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
