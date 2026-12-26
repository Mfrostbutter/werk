import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, test} from 'node:test';

import {ok, requestPreamble, toolFromDef} from '@n8n-werk/core';
import {SettingsRequest} from '@n8n-werk/protocol';
import {z} from 'zod';

import {toModProfileInfo} from '../src/composition/mods.ts';
import {
  forcedPolicy,
  operatorTools,
  profileContext,
  sessionTools,
  threadMcpServers,
} from '../src/composition/tools.ts';
import {createHost} from '../src/index.ts';
import {TOOL_NOT_ALLOWED_ERROR} from '../src/profile-tools.ts';
import {PROFILES_MANAGED_ERROR} from '../src/stores/settings-store.ts';
import {testEnv} from './host-env.ts';

const tempDirs: string[] = [];

after(() => {
  for (const d of tempDirs) rmSync(d, {recursive: true, force: true});
});

function skill(dir: string, name: string) {
  mkdirSync(join(dir, name), {recursive: true});
  writeFileSync(
    join(dir, name, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Does ${name}.\n---\n\n${name} body.\n`,
  );
}

test("a thread's own MCP list wins over the profile's, and neither means every server", () => {
  const profile = {mcpServers: ['orders']};
  assert.deepEqual(threadMcpServers({}, profile), ['orders']);
  assert.deepEqual(threadMcpServers({mcpServers: ['crm']}, profile), ['crm']);
  // A bot given no apps keeps none.
  assert.deepEqual(threadMcpServers({mcpServers: []}, profile), []);
  assert.equal(threadMcpServers({}, null), undefined);
  assert.equal(threadMcpServers({}, {}), undefined);
  assert.equal(threadMcpServers(undefined, undefined), undefined);
});

test('the profile block names the profile and gives its instructions, or is empty', () => {
  assert.equal(
    profileContext({name: 'Support', instructions: ' Be brief. '}),
    'Active profile: Support\nBe brief.',
  );

  assert.equal(profileContext({name: 'Support'}), '');
  assert.equal(profileContext({name: 'Support', instructions: '  '}), '');
  assert.equal(profileContext(null), '');
});

test('the active profile scopes an ordinary thread, not a bot, and nothing with the flag off', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-profiles-'));
  tempDirs.push(dir);

  const appSkillsDir = join(dir, 'app-skills');
  const projectDir = join(dir, 'project');
  skill(appSkillsDir, 'canvas');
  skill(appSkillsDir, 'prototype');
  skill(join(projectDir, '.agents', 'skills'), 'deploy');
  skill(join(projectDir, '.agents', 'skills'), 'review');

  const host = await createHost({
    env: {
      ...testEnv(join(dir, 'data')),
      globalSkills: false,
      appSkillsDir,
      mcp: 'disabled',
      featureFlags: {profiles: true},
    },
    loadCatalog: false,
  });

  try {
    const ctx = host.context;
    const credentialId = ctx.settings.addCredential(
      {
        name: 'Test',
        providerId: 'custom',
        adapter: 'anthropic',
        baseURL: 'https://provider.test/v1',
        apiKey: 'test-key',
      },
      [],
    );

    ctx.settings.addModels(
      [
        {
          kind: 'custom',
          name: 'Test',
          modelId: 'test-model',
          credentialId,
          contextWindow: 8000,
          reasoning: [],
        },
      ],
      {},
    );

    // Records the server list each session asks for.
    const asked: Array<readonly string[] | undefined> = [];
    const forSession = ctx.mcp.forSession.bind(ctx.mcp);

    ctx.mcp.forSession = (only, ...rest) => {
      asked.push(only);

      return forSession(only, ...rest);
    };

    // Counts what mods are told.
    let notified = 0;
    const onProfileChanged = ctx.mods.onProfileChanged.bind(ctx.mods);

    ctx.mods.onProfileChanged = () => {
      notified++;
      onProfileChanged();
    };

    const project = ctx.store.createWorkspace({
      name: 'Shop',
      sources: [{kind: 'folder', path: projectDir}],
    });

    const thread = ctx.store.createThread(project.id, 'Ordinary');

    const sections = async (projectId: string, threadId: string) => {
      const provider = await sessionTools(ctx)(projectId, threadId);

      return {
        skills: provider.sections?.find(s => s.slot === 'skills')?.context,
        profile: provider.sections?.find(s => s.title === 'Profile')?.context,
      };
    };

    // No profile: everything, as before.
    const before = await sections(project.id, thread.id);
    assert.match(before.skills ?? '', /- deploy:/);
    assert.match(before.skills ?? '', /- review:/);
    assert.equal(before.profile, undefined);
    assert.equal(asked.pop(), undefined);

    host.handlers.updateSettings({
      profiles: [
        {
          id: 'orders',
          name: 'Orders',
          instructions: 'Only handle order questions.',
          skills: ['deploy'],
          mcpServers: ['orders'],
        },
        {id: 'open', name: 'Open'},
      ],
      activeProfileId: 'orders',
    });

    const scoped = await sections(project.id, thread.id);
    assert.match(scoped.skills ?? '', /- deploy:/);
    assert.doesNotMatch(scoped.skills ?? '', /- review:/);
    // Built-ins the app's page tools point to stay.
    assert.match(scoped.skills ?? '', /- canvas:/);
    assert.match(scoped.skills ?? '', /- prototype:/);
    assert.equal(
      scoped.profile,
      'Active profile: Orders\nOnly handle order questions.',
    );

    assert.deepEqual(asked.pop(), ['orders']);
    assert.equal(notified, 1);
    // Another setting leaves mods alone.
    host.handlers.updateSettings({maxSteps: 100});
    assert.equal(notified, 1);

    // A bot keeps its own apps and every skill, and gets no profile block.
    const bot = ctx.bots.save(null, {
      name: 'Helper',
      job: 'Answer questions.',
      mcpServers: [],
      access: {},
      policy: 'read-only',
      routines: [],
    });

    const botSections = await sections(bot.workspaceId, bot.threadId);
    assert.equal(botSections.profile, undefined);
    assert.deepEqual(asked.pop(), []);
    assert.doesNotMatch(botSections.skills ?? '', /No skills saved/);
    assert.match(botSections.skills ?? '', /- canvas:/);

    // A profile without lists restricts nothing.
    host.handlers.updateSettings({activeProfileId: 'open'});
    const open = await sections(project.id, thread.id);
    assert.match(open.skills ?? '', /- review:/);
    assert.equal(open.profile, undefined);
    assert.equal(asked.pop(), undefined);
    assert.equal(notified, 2);

    // With the flag off the picked profile does nothing.
    host.handlers.updateSettings({
      activeProfileId: 'orders',
      featureFlags: {profiles: false},
    });

    const off = await sections(project.id, thread.id);
    assert.match(off.skills ?? '', /- review:/);
    assert.equal(off.profile, undefined);
    assert.equal(asked.pop(), undefined);
    assert.equal(notified, 3);
  } finally {
    await host.dispose();
  }
});

/** A host on a fresh data folder with one model, a project and an ordinary thread in it. */
async function profileHost(
  name: string,
  before?: (dataDir: string) => void,
  flags: Record<string, boolean> = {profiles: true},
) {
  const dir = mkdtempSync(join(tmpdir(), `loop-profiles-${name}-`));
  tempDirs.push(dir);
  const dataDir = join(dir, 'data');
  const projectDir = join(dir, 'project');
  const appSkillsDir = join(dir, 'app-skills');
  mkdirSync(dataDir, {recursive: true});
  mkdirSync(projectDir, {recursive: true});
  skill(appSkillsDir, 'canvas');
  skill(join(projectDir, '.agents', 'skills'), 'deploy');
  before?.(dataDir);

  const host = await createHost({
    env: {
      ...testEnv(dataDir),
      globalSkills: false,
      appSkillsDir,
      mcp: 'disabled',
      featureFlags: flags,
    },
    loadCatalog: false,
  });

  const ctx = host.context;
  const credentialId = ctx.settings.addCredential(
    {
      name: 'Test',
      providerId: 'custom',
      adapter: 'anthropic',
      baseURL: 'https://provider.test/v1',
      apiKey: 'test-key',
    },
    [],
  );

  ctx.settings.addModels(
    [
      {
        kind: 'custom',
        name: 'Test',
        modelId: 'test-model',
        credentialId,
        contextWindow: 8000,
        reasoning: [],
      },
    ],
    {},
  );

  const project = ctx.store.createWorkspace({
    name: 'Shop',
    sources: [{kind: 'folder', path: projectDir}],
  });

  const thread = ctx.store.createThread(project.id, 'Ordinary');

  return {host, ctx, project, thread, dataDir};
}

const CODING_TOOLS = [
  'run_command',
  'command_output',
  'command_stop',
  'write_file',
  'edit_file',
  'multi_edit',
  'read_file',
  'list_files',
  'search',
  'run_script',
];

test('an operator chat gets no shell, file or code tools and is held to the ask policy; a builder chat keeps them', async () => {
  const {host, ctx, project, thread} = await profileHost('operator');

  try {
    const names = async (projectId: string, threadId: string) => {
      const provider = await sessionTools(ctx)(projectId, threadId);

      return {
        provider,
        offered: requestPreamble(provider).tools.map(t => t.name),
        namespaces: (provider.deferred ?? []).map(n => n.name),
      };
    };

    host.handlers.updateSettings({
      policy: 'yolo',
      profiles: [
        {
          id: 'orders',
          name: 'Orders',
          mode: 'operator',
          instructions: 'Approve or reject orders.',
          mcpServers: ['orders'],
        },
        {id: 'build', name: 'Automation', mode: 'builder'},
      ],
      activeProfileId: 'build',
    });

    // A builder profile is today's app: the coding tools, agents and the app's own tools.
    const builder = await names(project.id, thread.id);
    assert.equal(builder.provider.omitBuiltins, undefined);
    assert.equal(builder.provider.omitWorkspace, undefined);
    assert.ok(builder.offered.includes('run_command'));
    assert.ok(builder.offered.includes('write_file'));
    assert.ok(builder.namespaces.includes('display'));
    assert.ok(builder.offered.includes('spawn_agent'));
    assert.equal(forcedPolicy(ctx, thread.id), undefined);
    assert.equal(ctx.settingsHost.policyFor(thread.id), 'yolo');

    host.handlers.updateSettings({activeProfileId: 'orders'});
    const operator = await names(project.id, thread.id);
    assert.equal(operator.provider.omitBuiltins, true);
    // Its context leaves out the working folder, the file list and git.
    assert.equal(operator.provider.omitWorkspace, true);

    for (const tool of CODING_TOOLS)
      assert.ok(!operator.offered.includes(tool), `${tool} is offered`);

    // With no MCP server or mod here, all that is left: asking the person, reading a skill, and the catalog's
    // two tools that reach MCP and mod tools. No agents, memory, pages or app tools.
    assert.deepEqual(operator.offered.toSorted(), [
      'ask_user',
      'call_tool',
      'find_tools',
      'load_skill',
    ]);

    assert.deepEqual(operator.namespaces, []);
    assert.equal(
      operator.provider.sections?.find(s => s.title === 'Profile')?.context,
      'Active profile: Orders\nApprove or reject orders.',
    );

    // Whatever the app or the thread picked, the chat asks first.
    assert.equal(forcedPolicy(ctx, thread.id), 'ask');
    assert.equal(ctx.settingsHost.policyFor(thread.id), 'ask');
    ctx.store.updateThread(thread.id, {policy: 'yolo'});
    assert.equal(ctx.settingsHost.policyFor(thread.id), 'ask');
    // The live session is built with it, and keeps it when policies are handed out again.
    const session = await ctx.threads.session(thread.id);
    const sessionPolicy = () =>
      (session as unknown as {opts: {policy: string}}).opts.policy;

    assert.equal(sessionPolicy(), 'ask');
    ctx.threads.applyPolicy();
    assert.equal(sessionPolicy(), 'ask');

    // A bot's conversation is not the person's chat: it keeps its tools and its policy.
    const bot = ctx.bots.save(null, {
      name: 'Helper',
      job: 'Answer questions.',
      mcpServers: [],
      access: {},
      policy: 'read-only',
      routines: [],
    });

    const botTools = await names(bot.workspaceId, bot.threadId);
    assert.equal(botTools.provider.omitBuiltins, undefined);
    assert.equal(botTools.provider.omitWorkspace, undefined);
    assert.equal(forcedPolicy(ctx, bot.threadId), undefined);
    assert.equal(ctx.settingsHost.policyFor(bot.threadId), 'read-only');
  } finally {
    await host.dispose();
  }
});

test("a profile's tool list scopes the person's chat, in builder and operator mode, and leaves a bot alone", async () => {
  const {host, ctx, project, thread} = await profileHost('tools');

  try {
    const tool = (name: string) =>
      toolFromDef({
        description: `Does ${name}.`,
        schema: z.object({}),
        run: async () => ok(`ran ${name}`, name),
      });

    // One connected server with three tools, whoever asks.
    ctx.mcp.forSession = async () => ({
      tools: {},
      deferred: [
        {
          name: 'crm',
          summary: 'MCP server',
          tools: {
            search_records: tool('search_records'),
            find_records: tool('find_records'),
            delete_record: tool('delete_record'),
          },
        },
      ],
    });

    const crmTools = async (projectId: string, threadId: string) => {
      const provider = await sessionTools(ctx)(projectId, threadId);
      const crm = provider.deferred?.find(n => n.name === 'crm');

      return {
        listed: Object.keys(crm?.tools ?? {}),
        catalog:
          requestPreamble(provider)
            .catalog.find(n => n.name === 'crm')
            ?.tools.map(t => t.name) ?? [],
        refusal: crm?.refusal?.('delete_record'),
      };
    };

    const all = ['search_records', 'find_records', 'delete_record'];
    const two = ['search_records', 'find_records'];

    host.handlers.updateSettings({
      profiles: [
        {id: 'sales', name: 'Sales', mcpTools: {crm: two}},
        {id: 'desk', name: 'Desk', mode: 'operator', mcpTools: {crm: two}},
        {id: 'open', name: 'Open', mcpTools: {other: []}},
      ],
      activeProfileId: 'open',
    });

    // No list for the server: every tool.
    const open = await crmTools(project.id, thread.id);
    assert.deepEqual(open.listed, all);
    assert.equal(open.refusal, undefined);

    for (const id of ['sales', 'desk']) {
      host.handlers.updateSettings({activeProfileId: id});
      const scoped = await crmTools(project.id, thread.id);
      assert.deepEqual(scoped.listed, two, id);
      assert.deepEqual(scoped.catalog, two, id);
      assert.equal(scoped.refusal, TOOL_NOT_ALLOWED_ERROR, id);
    }

    // A bot's conversation keeps every tool of the apps it was given.
    const bot = ctx.bots.save(null, {
      name: 'Helper',
      job: 'Answer questions.',
      mcpServers: ['crm'],
      access: {},
      policy: 'read-only',
      routines: [],
    });

    const botTools = await crmTools(bot.workspaceId, bot.threadId);
    assert.deepEqual(botTools.listed, all);
    assert.equal(botTools.refusal, undefined);
  } finally {
    await host.dispose();
  }
});

test('operatorTools merges what it is given and always omits the built-in tools', () => {
  const merged = operatorTools(
    {tools: {}, deferred: [{name: 'orders', summary: 'Orders', tools: {}}]},
    {tools: {}, sections: [{slot: 'app', title: 'Profile', context: 'x'}]},
  );

  assert.equal(merged.omitBuiltins, true);
  assert.deepEqual(
    merged.deferred?.map(n => n.name),
    ['orders'],
  );

  assert.equal(operatorTools().omitBuiltins, true);
  // The context of an operator chat says nothing of the working folder.
  assert.equal(merged.omitWorkspace, true);
  assert.equal(operatorTools().omitWorkspace, true);
});

test('a managed file assigns the profile: it wins over settings, and the app and the agent cannot change it', async () => {
  const managed = {
    profiles: [
      {
        id: 'orders',
        name: 'Orders',
        mode: 'operator',
        project: {id: 'proj-1', name: 'Orders'},
      },
      {id: 'it', name: 'IT operations'},
    ],
    assigned: 'orders',
  };

  // The flag is off and the person saved profiles of their own: the managed file still decides.
  const {host, ctx, thread, dataDir} = await profileHost(
    'managed',
    dataDir => {
      writeFileSync(
        join(dataDir, 'settings.json'),
        JSON.stringify({
          version: 5,
          policy: 'auto',
          credentials: [],
          models: [],
          defaultModelId: null,
          profiles: [{id: 'mine', name: 'Mine'}],
          activeProfileId: 'mine',
        }),
      );

      writeFileSync(
        join(dataDir, 'managed-profiles.json'),
        JSON.stringify(managed),
      );
    },
    {},
  );

  try {
    const view = await host.handlers.getSettings();
    assert.equal(view.profilesManaged, true);
    assert.equal(view.profileSwitcher, false);
    assert.deepEqual(
      view.profiles.map(p => p.id),
      ['orders', 'it'],
    );

    assert.equal(view.activeProfileId, 'orders');
    assert.equal(view.featureFlags.profiles, true);
    assert.equal(ctx.settings.activeProfile?.id, 'orders');
    assert.equal(forcedPolicy(ctx, thread.id), 'ask');

    // The settings page: every change to the profiles or the active one is refused, and nothing is half-applied.
    const refused = [
      {profiles: []},
      {profiles: [{id: 'mine', name: 'Mine'}]},
      {activeProfileId: null},
      {activeProfileId: 'it'},
      {activeProfileId: 'mine'},
      {maxSteps: 7, activeProfileId: 'it'},
    ];

    for (const update of refused)
      assert.throws(
        () => host.handlers.updateSettings(update),
        new Error(PROFILES_MANAGED_ERROR),
      );

    assert.equal(ctx.settings.activeProfile?.id, 'orders');
    assert.notEqual(ctx.settings.maxSteps, 7);
    // Turning the flag off is no way out.
    host.handlers.updateSettings({featureFlags: {profiles: false}});
    assert.equal(ctx.settings.activeProfile?.id, 'orders');
    // Other settings still save.
    host.handlers.updateSettings({maxSteps: 120});
    assert.equal(ctx.settings.maxSteps, 120);

    // The agent: no settings request carries the fields, and what it can send leaves the profile alone.
    for (const forged of [
      {type: 'settings.update', activeProfileId: 'it'},
      {type: 'settings.setProfile', profileId: 'it'},
    ])
      assert.equal(SettingsRequest.safeParse(forged).success, false);

    assert.deepEqual(
      SettingsRequest.parse({
        type: 'settings.setPolicy',
        policy: 'yolo',
        activeProfileId: 'it',
        profiles: [],
      }),
      {type: 'settings.setPolicy', policy: 'yolo'},
    );

    ctx.settingsHost.handle({type: 'settings.setPolicy', policy: 'yolo'});
    ctx.settingsHost.handle({
      type: 'settings.setThreadAccess',
      threadId: thread.id,
      policy: 'yolo',
    });

    assert.equal(ctx.settings.activeProfile?.id, 'orders');
    assert.equal(ctx.settingsHost.policyFor(thread.id), 'ask');
    assert.equal(ctx.settingsHost.view().profilesManaged, true);

    // Mods see the assigned profile with its project.
    assert.deepEqual(toModProfileInfo(ctx.settings.activeProfile), {
      id: 'orders',
      name: 'Orders',
      labels: [],
      project: {id: 'proj-1', name: 'Orders'},
    });

    // A new assignment is picked up on the refresh path, and mods are told.
    let notified = 0;

    ctx.mods.onProfileChanged = () => {
      notified++;
    };

    writeFileSync(
      join(dataDir, 'managed-profiles.json'),
      JSON.stringify({...managed, assigned: 'it', switcher: true}),
    );

    await ctx.syncFromDisk();
    assert.equal(ctx.settings.activeProfile?.id, 'it');
    assert.equal(notified, 1);
    assert.equal(forcedPolicy(ctx, thread.id), undefined);
    assert.equal((await host.handlers.getSettings()).profileSwitcher, true);
  } finally {
    await host.dispose();
  }
});

test('mods get the profile project when there is one, and no key when there is none', () => {
  assert.equal(toModProfileInfo(null), null);
  assert.deepEqual(toModProfileInfo({id: 'p1', name: 'Support'}), {
    id: 'p1',
    name: 'Support',
    labels: [],
  });

  assert.deepEqual(
    toModProfileInfo({
      id: 'p2',
      name: 'Orders',
      labels: ['inbox:orders'],
      project: {id: 'proj-1', name: 'Orders'},
      mode: 'operator',
      mcpServers: ['orders'],
    }),
    {
      id: 'p2',
      name: 'Orders',
      labels: ['inbox:orders'],
      project: {id: 'proj-1', name: 'Orders'},
    },
  );
});
