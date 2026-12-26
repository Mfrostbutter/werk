import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {PermissionRule} from '@n8n-werk/protocol';

import {
  approvalReply,
  initialPicks,
  plainArgumentLines,
  plainToolName,
} from '../src/renderer/src/features/transcript/approval-answers.ts';

const exec = (command: string): PermissionRule => ({
  decision: 'allow',
  match: {kind: 'exec', command},
});

const external: PermissionRule = {
  decision: 'allow',
  match: {kind: 'external', directory: '/Users/me/other'},
};

test('Allow says yes this once and saves nothing, whatever is ticked or written', () => {
  const rules = [exec('pnpm test *')];
  assert.deepEqual(
    approvalReply('allow', {rules, picked: [true], note: 'careful'}),
    {approved: true},
  );
});

test('Reject says no, with the note when there is one', () => {
  const rules = [exec('pnpm test *')];
  assert.deepEqual(approvalReply('reject', {rules, picked: [true], note: ''}), {
    approved: false,
  });

  assert.deepEqual(
    approvalReply('reject', {rules, picked: [true], note: '  use npm  '}),
    {approved: false, note: 'use npm'},
  );

  assert.deepEqual(
    approvalReply('reject', {rules, picked: [true], note: '   '}),
    {approved: false},
  );
});

test("Always allow with one rule saves that rule, as ticking the card's one box did", () => {
  for (const rule of [exec('pnpm test *'), external]) {
    const rules = [rule];
    assert.deepEqual(
      approvalReply('always', {rules, picked: initialPicks(rules), note: ''}),
      {approved: true, remember: [rule]},
    );
  }
});

test('Always allow with several rules saves the ones kept ticked, in their order', () => {
  const rules = [exec('pnpm build *'), exec('git push'), exec('pnpm test *')];
  assert.deepEqual(initialPicks(rules), [true, true, true]);
  assert.deepEqual(
    approvalReply('always', {rules, picked: initialPicks(rules), note: ''}),
    {approved: true, remember: rules},
  );

  assert.deepEqual(
    approvalReply('always', {rules, picked: [true, false, true], note: 'x'}),
    {approved: true, remember: [rules[0], rules[2]]},
  );
});

test('an operator card names the tool in words and lists its arguments as short lines', () => {
  assert.equal(plainToolName('save_file'), 'save file');
  assert.equal(plainToolName('check-stock'), 'check stock');
  assert.equal(plainToolName('lookup'), 'lookup');

  assert.deepEqual(
    plainArgumentLines({
      file_name: 'Order 1042.txt',
      copies: 2,
      urgent: false,
      tags: ['a', 'b'],
      note: '',
      folder: null,
    }),
    [
      'file name: Order 1042.txt',
      'copies: 2',
      'urgent: false',
      'tags: ["a","b"]',
    ],
  );

  const [long] = plainArgumentLines({content: 'x'.repeat(500)});
  assert.equal(long, `content: ${'x'.repeat(200)}…`);

  for (const none of [undefined, null, 'text', 7, ['a'], {}])
    assert.deepEqual(plainArgumentLines(none), []);
});
