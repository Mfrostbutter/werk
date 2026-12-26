import assert from 'node:assert/strict';
import {test} from 'node:test';

import {visiblePanelTabs} from '../src/renderer/src/app/panel-state';
import {
  draftOf,
  parseList,
  PROFILE_LIMIT_NOTE,
  profileModelLabel,
  profileOf,
  profilePickerModels,
  PROFILES_ASSIGNED_NOTE,
  profileSummary,
  projectIncomplete,
  setDraftModel,
  toggleListItem,
} from '../src/renderer/src/features/profiles/profile-form';
import {operatorMode} from '../src/renderer/src/features/settings/operator-mode';
import {
  OPERATOR_HIDDEN_TABS,
  operatorTabs,
} from '../src/renderer/src/features/settings/shown-tabs';

test('a list field is split on commas and lines, trimmed, without repeats', () => {
  assert.deepEqual(parseList(' deploy, review\nn8n:triage ,, deploy '), [
    'deploy',
    'review',
    'n8n:triage',
  ]);

  assert.deepEqual(parseList('  '), []);
});

test('picking a known name adds it to the field, and again takes it out', () => {
  assert.equal(toggleListItem('', 'deploy'), 'deploy');
  assert.equal(toggleListItem('deploy', 'review'), 'deploy, review');
  assert.equal(toggleListItem('deploy, review', 'deploy'), 'review');
});

test('an empty field saves as no restriction, and a profile round-trips through its draft', () => {
  assert.deepEqual(
    profileOf('p1', {
      name: ' Support ',
      instructions: ' ',
      skills: '',
      mcpServers: ' ',
      labels: '',
      projectId: ' ',
      projectName: '',
      mode: 'builder',
      models: [],
      defaultModel: '',
    }),
    {id: 'p1', name: 'Support'},
  );

  const profile = {
    id: 'p2',
    name: 'Orders',
    instructions: 'Answer briefly.',
    skills: ['deploy'],
    mcpServers: ['orders', 'crm'],
    labels: ['inbox:orders'],
  };

  assert.deepEqual(profileOf('p2', draftOf(profile)), profile);
});

test('the summary says what a profile limits', () => {
  assert.equal(
    profileSummary({id: 'p1', name: 'Open'}),
    'All skills · All MCP servers',
  );

  assert.equal(
    profileSummary({
      id: 'p2',
      name: 'Orders',
      instructions: 'x',
      skills: ['deploy'],
      mcpServers: ['orders', 'crm'],
      labels: ['inbox:orders'],
    }),
    '1 skill · 2 MCP servers · Instructions · inbox:orders',
  );
});

test('a project and operator mode round-trip through the draft, and builder is left out', () => {
  const orders = {
    id: 'p1',
    name: 'Orders',
    project: {id: 'proj-1', name: 'Orders'},
    mode: 'operator' as const,
  };

  assert.deepEqual(profileOf('p1', draftOf(orders)), orders);
  assert.equal(draftOf().mode, 'builder');
  assert.deepEqual(
    profileOf('p2', {...draftOf({id: 'p2', name: 'Open', mode: 'builder'})}),
    {id: 'p2', name: 'Open'},
  );

  // Half a project is not saved, and the form says so before it gets that far.
  const half = {...draftOf(orders), projectName: ' '};
  assert.equal(projectIncomplete(half), true);
  assert.equal(profileOf('p1', half).project, undefined);
  assert.equal(projectIncomplete(draftOf(orders)), false);
  assert.equal(projectIncomplete(draftOf()), false);

  assert.equal(
    profileSummary(orders),
    'Operator · Project Orders · All skills · All MCP servers',
  );
});

test('operator mode follows the active profile and the feature flag', () => {
  const settings = {
    featureFlags: {profiles: true},
    profiles: [
      {id: 'orders', name: 'Orders', mode: 'operator' as const},
      {id: 'build', name: 'Automation'},
    ],
    activeProfileId: 'orders' as string | null,
  };

  assert.equal(operatorMode(settings), true);
  assert.equal(operatorMode({...settings, activeProfileId: 'build'}), false);
  assert.equal(operatorMode({...settings, activeProfileId: null}), false);
  assert.equal(
    operatorMode({...settings, featureFlags: {profiles: false}}),
    false,
  );

  assert.equal(operatorMode(null), false);
});

test('an operator loses the agent, terminal, MCP, mods, models, skills, feature flag, profiles and advanced tabs of Settings, and nothing else', () => {
  const tabs = [
    'editor',
    'accessibility',
    'terminal',
    'models',
    'agent',
    'mcp',
    'skills',
    'mods',
    'profiles',
    'flags',
    'advanced',
  ].map(id => ({id}));

  assert.deepEqual(operatorTabs(tabs, false), tabs);
  assert.deepEqual(
    operatorTabs(tabs, true).map(t => t.id),
    ['editor', 'accessibility'],
  );

  assert.deepEqual([...OPERATOR_HIDDEN_TABS].sort(), [
    'advanced',
    'agent',
    'flags',
    'mcp',
    'models',
    'mods',
    'profiles',
    'skills',
    'terminal',
  ]);
});

test("an operator's right panel keeps mod panels and drops files, changes and the other built-in tabs", () => {
  const modPanel = {modId: 'inbox', id: 'messages'} as NonNullable<
    Parameters<typeof visiblePanelTabs>[3]
  >[number];

  const builder = visiblePanelTabs(true, true, true, [modPanel], true, null);
  assert.ok(builder.includes('files'));
  assert.ok(builder.includes('changes'));
  assert.ok(builder.includes('mod:inbox:messages'));

  assert.deepEqual(
    visiblePanelTabs(true, true, true, [modPanel], true, null, true),
    ['mod:inbox:messages'],
  );

  assert.deepEqual(
    visiblePanelTabs(true, true, true, [], true, null, true),
    [],
  );

  // Asking again as a builder still gets the built-in tabs.
  assert.ok(visiblePanelTabs(true, true, true, [], true).includes('files'));
});

test('the notes on the Profiles tab say what a profile limits and that assigned ones are fixed', () => {
  assert.match(PROFILE_LIMIT_NOTE, /limits what you are offered/);
  assert.match(PROFILE_LIMIT_NOTE, /enforced by the credential/);
  assert.match(PROFILES_ASSIGNED_NOTE, /assigned to you/);
});

const offeredModels = [
  {id: 'provider/small', name: 'Small'},
  {id: 'provider/large', name: 'Large'},
  {id: 'provider/keyless', name: 'Keyless', keySource: 'missing'},
];

test("a profile's tool lists pass through the form untouched when other fields change", () => {
  const profile = {
    id: 'p1',
    name: 'Sales',
    mcpServers: ['crm'],
    mcpTools: {crm: ['search_records', 'find_records'], files: []},
  };

  assert.deepEqual(profileOf('p1', draftOf(profile)), profile);
  assert.deepEqual(
    profileOf('p1', {...draftOf(profile), name: 'Sales team', mcpServers: ''}),
    {id: 'p1', name: 'Sales team', mcpTools: profile.mcpTools},
  );

  // A profile without lists gets no key.
  assert.equal(
    'mcpTools' in profileOf('p2', draftOf({id: 'p2', name: 'Open'})),
    false,
  );
});

test("a role's memory passes through the form untouched when other fields change", () => {
  const profile = {
    id: 'desk',
    name: 'Desk',
    mode: 'operator' as const,
    memory: {own: true, shared: ['house-rules']},
  };

  assert.deepEqual(profileOf('desk', draftOf(profile)), profile);
  assert.deepEqual(
    profileOf('desk', {...draftOf(profile), name: 'Front desk'}).memory,
    profile.memory,
  );

  assert.equal(
    'memory' in profileOf('p2', draftOf({id: 'p2', name: 'Open'})),
    false,
  );
});

test("a profile's models round-trip through its draft, and a default that is no longer listed is dropped", () => {
  const profile = {
    id: 'p1',
    name: 'Support',
    models: [
      {modelId: 'provider/small', effort: 'low', contextLimit: 50_000},
      {modelId: 'provider/large'},
    ],
    defaultModel: 'provider/large',
  };

  assert.deepEqual(profileOf('p1', draftOf(profile)), profile);

  const draft = draftOf(profile);
  const fewer = setDraftModel(draft.models, 'provider/large', null);

  assert.deepEqual(profileOf('p1', {...draft, models: fewer}), {
    id: 'p1',
    name: 'Support',
    models: [profile.models[0]],
  });

  // Unset effort and context limit are left out of what is saved.
  assert.deepEqual(
    profileOf('p1', {
      ...draft,
      models: [{modelId: 'provider/small', effort: null, contextLimit: null}],
      defaultModel: '',
    }).models,
    [{modelId: 'provider/small'}],
  );
});

test('a model is added to the draft once, changed in place, and taken out', () => {
  const one = setDraftModel([], 'a', {modelId: 'a'});

  assert.deepEqual(one, [{modelId: 'a'}]);
  assert.deepEqual(setDraftModel(one, 'a', {modelId: 'a', effort: 'low'}), [
    {modelId: 'a', effort: 'low'},
  ]);

  assert.deepEqual(setDraftModel(one, 'a', null), []);
});

test("the composer offers a profile's models in its order, and every model when it lists none", () => {
  assert.equal(profilePickerModels(null, offeredModels), undefined);
  assert.equal(profilePickerModels({}, offeredModels), undefined);

  assert.deepEqual(
    profilePickerModels(
      {
        models: [
          {modelId: 'provider/large'},
          {modelId: 'provider/gone'},
          {modelId: 'provider/keyless'},
          {modelId: 'provider/small'},
        ],
      },
      offeredModels,
    )?.map(m => m.name),
    ['Large', 'Small'],
  );

  // None of them offered: nothing to pick from, and the host runs the chat on the app's default.
  assert.deepEqual(
    profilePickerModels({models: [{modelId: 'provider/gone'}]}, offeredModels),
    [],
  );
});

test("a profile's model reads as its name with what is fixed for it", () => {
  assert.equal(
    profileModelLabel(
      {modelId: 'provider/small', effort: 'low', contextLimit: 50_000},
      offeredModels,
      true,
    ),
    'Small · low effort · 50k context · default',
  );

  assert.equal(
    profileModelLabel({modelId: 'provider/gone'}, offeredModels),
    'provider/gone (not available here)',
  );
});
