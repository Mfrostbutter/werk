import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  type MemoryPlace,
  placeView,
  rolePlaces,
  shownMemoryView,
} from '../src/renderer/src/features/memory/memory-places';

test("a role's Memory page lists its own notes, then each shared memory as read-only", () => {
  const places = rolePlaces({
    id: 'desk',
    mode: 'operator',
    memory: {own: true, shared: ['house-rules']},
  });

  assert.deepEqual(places, [
    {
      key: 'team:role-desk',
      scope: {kind: 'team', teamId: 'role-desk'},
      name: 'Your notes',
    },
    {
      key: 'team:house-rules',
      scope: {kind: 'team', teamId: 'house-rules'},
      name: 'house-rules (shared)',
      readOnly: true,
    },
  ]);

  // Nothing of a builder's places: the user's own, a workspace's or an outside system's.
  for (const p of places) assert.equal(p.scope.kind, 'team');

  assert.deepEqual(rolePlaces({id: 'desk', mode: 'operator'}), []);
  assert.deepEqual(rolePlaces({id: 'desk', memory: {own: true}}), []);
  assert.deepEqual(rolePlaces(null), []);
});

test('a role is always shown one of its own places; a builder keeps the view it picked', () => {
  const places = rolePlaces({
    id: 'desk',
    mode: 'operator',
    memory: {own: true, shared: ['house-rules']},
  });

  const own = placeView('team:role-desk');
  const shared = placeView('team:house-rules');

  // No Overview, and no place left over from a builder profile.
  assert.equal(shownMemoryView('pending', places, true), own);
  assert.equal(shownMemoryView('scope:user', places, true), own);
  assert.equal(shownMemoryView('scope:project:p1', places, true), own);
  assert.equal(shownMemoryView(shared, places, true), shared);

  const builder: MemoryPlace[] = [
    {key: 'user', scope: {kind: 'user'}, name: 'You'},
  ];

  assert.equal(shownMemoryView('pending', builder, false), 'pending');
  assert.equal(shownMemoryView('scope:user', builder, false), 'scope:user');
});
