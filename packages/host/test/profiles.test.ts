import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, test} from 'node:test';

import {ok, requestPreamble, toolFromDef} from '@n8n-werk/core';
import {type MemoryScope, SettingsRequest} from '@n8n-werk/protocol';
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
import {profileSeesThread} from '../src/profile-threads.ts';
import {TOOL_NOT_ALLOWED_ERROR} from '../src/profile-tools.ts';
import {
  nextManagedProfiles,
  PROFILES_MANAGED_ERROR,
  readManagedProfiles,
  UNREADABLE_PROFILE,
} from '../src/stores/settings-store.ts';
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
    // Script mode: shell and file work goes through run_script.
    assert.ok(builder.offered.includes('run_script'));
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

test("an operator profile with a memory gets its own notes and the shared ones it reads, asked first; others get today's", async () => {
  const {host, ctx, project, thread} = await profileHost('role-memory');

  try {
    const add = (scope: MemoryScope, text: string) =>
      ctx.memory.apply(
        scope,
        {kind: 'add', fields: {text, confidence: 'observed'}},
        'user',
      );

    await add({kind: 'user'}, 'Prefers small commits');
    await add({kind: 'workspace', workspaceId: project.id}, 'Run tests first');
    await add({kind: 'system', name: 'crm'}, 'Orders sync hourly');
    await add({kind: 'team', teamId: 'house-rules'}, 'Refunds need a look');
    await add({kind: 'team', teamId: 'role-desk'}, 'Desk checks orders first');
    await add({kind: 'team', teamId: 'role-back'}, 'Back files the returns');

    host.handlers.updateSettings({
      // Saved at once for a builder; a role is asked all the same.
      memoryAskFirst: false,
      profiles: [
        {
          id: 'desk',
          name: 'Desk',
          mode: 'operator',
          memory: {own: true, shared: ['house-rules']},
        },
        {id: 'back', name: 'Back', mode: 'operator', memory: {own: true}},
        {id: 'plain', name: 'Plain', mode: 'operator'},
        {
          id: 'off',
          name: 'Off',
          mode: 'operator',
          memory: {own: false, shared: ['house-rules']},
        },
        {id: 'build', name: 'Automation', memory: {own: true}},
      ],
      activeProfileId: 'desk',
    });

    const chat = async (profileId: string) => {
      host.handlers.updateSettings({activeProfileId: profileId});
      const provider = await sessionTools(ctx)(project.id, thread.id);

      return {
        provider,
        offered: requestPreamble(provider).tools.map(t => t.name),
        memory: provider.sections?.find(s => s.slot === 'memory')?.context,
        tool: provider.tools.memory,
      };
    };

    const desk = await chat('desk');
    assert.equal(desk.provider.omitBuiltins, true);
    assert.ok(desk.offered.includes('memory'));
    for (const tool of CODING_TOOLS)
      assert.ok(!desk.offered.includes(tool), `${tool} is offered`);
    assert.ok(!desk.offered.includes('query_memory'));
    assert.match(desk.memory!, /Desk checks orders first/);
    assert.match(desk.memory!, /Refunds need a look/);
    assert.doesNotMatch(
      desk.memory!,
      /small commits|Run tests first|Orders sync|Back files/,
    );

    const everything = await desk.tool!.run({action: 'search'}, {} as never);
    assert.match(everything.output, /Desk checks orders first/);
    assert.match(everything.output, /Refunds need a look/);
    assert.doesNotMatch(
      everything.output,
      /small commits|Run tests first|Orders sync|Back files|Past threads/,
    );

    // A new note waits for the person, and lands in the role's own memory.
    const input = {action: 'remember', text: 'Desk calls the supplier'};
    const approval = await desk.tool!.policy.approval!(input, {} as never);
    assert.equal(approval?.decision, 'ask');
    assert.equal(approval.needsUser, true);
    await desk.tool!.run(input, {approved: approval.action} as never);
    const saved = await ctx.memory.find({
      scopes: [{kind: 'user'}, {kind: 'team', teamId: 'role-desk'}],
      text: 'supplier',
    });

    assert.deepEqual(
      saved.map(e => e.scope),
      [{kind: 'team', teamId: 'role-desk'}],
    );

    // Another role has its own notes and none of the first one's, nor a shared memory it was not given.
    const back = await chat('back');
    assert.match(back.memory!, /Back files the returns/);
    assert.doesNotMatch(
      back.memory!,
      /Desk|Refunds|small commits|Run tests first|Orders sync/,
    );

    const theirs = await back.tool!.run(
      {action: 'search', query: 'Desk'},
      {} as never,
    );

    assert.doesNotMatch(theirs.output, /Desk/);

    // Without `memory`, or with `own` off, an operator has no memory at all.
    for (const id of ['plain', 'off']) {
      const none = await chat(id);
      assert.ok(!none.offered.includes('memory'), id);
      assert.equal(none.memory, undefined, id);
    }

    // A builder keeps the app's memory, whatever its profile says of a role's.
    const builder = await chat('build');
    assert.ok(builder.offered.includes('memory'));
    assert.match(builder.memory!, /Prefers small commits/);
    assert.match(builder.memory!, /Run tests first/);
    assert.doesNotMatch(builder.memory!, /Desk|Back files|Refunds/);
    const direct = await builder.tool!.policy.approval!(
      {action: 'remember', text: 'Builds run nightly'},
      {} as never,
    );

    assert.equal(direct?.decision, 'allow');
  } finally {
    await host.dispose();
  }
});

const desks = {
  profiles: [
    {id: 'desk', name: 'Desk', mode: 'operator'},
    {id: 'back', name: 'Back office', mode: 'operator'},
    {id: 'it', name: 'IT operations'},
  ],
  assigned: 'desk',
  switcher: true,
};

test('a managed file that cannot be used reads as an error with its reason; no file reads as nothing', () => {
  assert.equal(readManagedProfiles(undefined), null);
  assert.deepEqual(readManagedProfiles('{ bad'), {
    error: 'The file is not valid JSON.',
  });

  const unknownField = readManagedProfiles(
    JSON.stringify({
      ...desks,
      profiles: [{id: 'desk', name: 'Desk', extra: 1}],
    }),
  );

  assert.ok(unknownField && 'error' in unknownField);
  assert.match(unknownField.error, /^profiles\.0: /);

  const wrongId = readManagedProfiles(
    JSON.stringify({...desks, assigned: 'nobody'}),
  );

  assert.deepEqual(wrongId, {
    error: '`assigned` must be the id of one of the profiles.',
  });

  const good = readManagedProfiles(JSON.stringify(desks));
  assert.ok(good && 'profiles' in good);
  assert.equal(good.profiles.assigned, 'desk');
});

test('a bad managed file keeps the last good one; with none it holds everyone to a profile with no tools', () => {
  const good = readManagedProfiles(JSON.stringify(desks));
  assert.ok(good && 'profiles' in good);
  const none = {managed: null, error: null};
  const bad = {error: 'The file is not valid JSON.'};

  // At start, nothing was read before.
  const blocked = nextManagedProfiles(bad, none);
  assert.equal(blocked.error, bad.error);
  assert.deepEqual(blocked.managed, {
    profiles: [UNREADABLE_PROFILE],
    assigned: UNREADABLE_PROFILE.id,
  });

  assert.equal(UNREADABLE_PROFILE.mode, 'operator');
  assert.deepEqual(UNREADABLE_PROFILE.mcpServers, []);
  assert.deepEqual(UNREADABLE_PROFILE.skills, []);

  // A live reload that fails changes nothing.
  const loaded = nextManagedProfiles(good, none);
  assert.deepEqual(loaded, {managed: good.profiles, error: null});
  assert.equal(nextManagedProfiles(bad, loaded), loaded);

  // Still bad while blocked: blocked with the new reason. A good file ends it.
  assert.equal(nextManagedProfiles({error: 'other'}, blocked).error, 'other');
  assert.deepEqual(nextManagedProfiles(good, blocked), loaded);
  // A missing file turns the feature off, as before.
  assert.deepEqual(nextManagedProfiles(null, loaded), none);
  assert.deepEqual(nextManagedProfiles(null, blocked), none);
});

test('a managed file that is there and unusable never gives the builder app, at start or on a reload', async () => {
  const {host, ctx, thread, dataDir} = await profileHost(
    'unreadable',
    dataDir => writeFileSync(join(dataDir, 'managed-profiles.json'), '{ bad'),
    {},
  );

  const file = join(dataDir, 'managed-profiles.json');

  try {
    const view = await host.handlers.getSettings();
    assert.deepEqual(view.profilesError, {
      file,
      reason: 'The file is not valid JSON.',
    });

    assert.equal(view.profilesManaged, true);
    assert.equal(view.profileSwitcher, false);
    assert.equal(view.featureFlags.profiles, true);
    assert.deepEqual(view.profiles, [UNREADABLE_PROFILE]);
    assert.equal(view.activeProfileId, UNREADABLE_PROFILE.id);
    assert.equal(ctx.settings.activeProfile?.mode, 'operator');
    assert.equal(forcedPolicy(ctx, thread.id), 'ask');
    assert.throws(
      () => host.handlers.updateSettings({activeProfileId: null}),
      new Error(PROFILES_MANAGED_ERROR),
    );

    // The wrong assigned id is no better.
    writeFileSync(file, JSON.stringify({...desks, assigned: 'nobody'}));
    await ctx.syncFromDisk();
    assert.match(
      (await host.handlers.getSettings()).profilesError?.reason ?? '',
      /assigned/,
    );

    // A good file ends it.
    writeFileSync(file, JSON.stringify(desks));
    await ctx.syncFromDisk();
    const fixed = await host.handlers.getSettings();
    assert.equal(fixed.profilesError, undefined);
    assert.equal(fixed.activeProfileId, 'desk');

    // A later bad edit keeps what was read: the same roles, and no blocking page.
    writeFileSync(file, '{ "profiles": [');
    await ctx.syncFromDisk();
    const kept = await host.handlers.getSettings();
    assert.equal(kept.profilesError, undefined);
    assert.equal(kept.activeProfileId, 'desk');
    assert.deepEqual(
      kept.profiles.map(p => p.id),
      ['desk', 'back', 'it'],
    );

    // Removing the file turns the feature off, as before.
    rmSync(file);
    await ctx.syncFromDisk();
    const off = await host.handlers.getSettings();
    assert.equal(off.profilesManaged, false);
    assert.equal(off.profilesError, undefined);
    assert.equal(ctx.settings.activeProfile, null);
  } finally {
    await host.dispose();
  }
});

test("an operator sees only threads made under its own profile; other profiles see untagged ones and each other's", () => {
  const [desk, back, it] = desks.profiles as {id: string; mode?: 'operator'}[];
  const all = [desk!, back!, it!];

  assert.equal(profileSeesThread(desk, all, 'desk'), true);
  assert.equal(profileSeesThread(desk, all, 'back'), false);
  assert.equal(profileSeesThread(desk, all, 'it'), false);
  assert.equal(profileSeesThread(desk, all, undefined), false);

  for (const builder of [it, {id: 'dev', mode: 'builder' as const}, null]) {
    assert.equal(profileSeesThread(builder, all, undefined), true);
    assert.equal(profileSeesThread(builder, all, 'it'), true);
    assert.equal(profileSeesThread(builder, all, 'desk'), false);
    assert.equal(profileSeesThread(builder, all, 'back'), false);
  }
});

test('chats are per role: a new thread keeps the profile it was made under, and another role neither lists nor opens it', async () => {
  const {host, ctx, project, thread} = await profileHost(
    'role-chats',
    dataDir =>
      writeFileSync(
        join(dataDir, 'managed-profiles.json'),
        JSON.stringify(desks),
      ),
    {},
  );

  const listed = () => ctx.appState().threads.map(t => t.id);
  const found = async (query: string) =>
    (await host.handlers.searchThreads(query)).map(t => t.id);

  try {
    // Made under the desk role.
    assert.equal(ctx.store.thread(thread.id)?.profileId, 'desk');
    // One from before threads kept their profile.
    const old = ctx.store.createThread(project.id, 'Older');
    ctx.store.updateThread(old.id, {profileId: undefined});

    assert.deepEqual(listed(), [thread.id]);
    host.handlers.openThread(thread.id);
    assert.equal(ctx.store.activeThreadId, thread.id);
    assert.throws(() => host.handlers.openThread(old.id), /Thread not found/);

    // Another operator: the open chat closes, and it is neither listed, found nor opened.
    host.handlers.updateSettings({activeProfileId: 'back'});
    assert.equal(ctx.store.activeThreadId, null);
    assert.deepEqual(listed(), []);
    assert.deepEqual(await found('Ordinary'), []);
    assert.throws(
      () => host.handlers.openThread(thread.id),
      /Thread not found/,
    );

    // A builder role sees the untagged thread and its own, never an operator's.
    host.handlers.updateSettings({activeProfileId: 'it'});
    const mine = ctx.store.createThread(project.id, 'Runbook');
    assert.equal(ctx.store.thread(mine.id)?.profileId, 'it');
    assert.deepEqual(listed().sort(), [old.id, mine.id].sort());
    assert.throws(
      () => host.handlers.openThread(thread.id),
      /Thread not found/,
    );

    host.handlers.openThread(mine.id);
    host.handlers.updateSettings({activeProfileId: 'desk'});
    assert.equal(ctx.store.activeThreadId, null);
    assert.deepEqual(listed(), [thread.id]);
  } finally {
    await host.dispose();
  }
});

test('with profiles off every thread is listed, tagged or not', async () => {
  const {host, ctx, thread} = await profileHost(
    'role-chats-off',
    undefined,
    {},
  );

  try {
    ctx.store.updateThread(thread.id, {profileId: 'desk'});
    assert.equal(ctx.profileHidden({profileId: 'desk'}), false);
    assert.deepEqual(
      ctx.appState().threads.map(t => t.id),
      [thread.id],
    );
  } finally {
    await host.dispose();
  }
});

test("an operator thread's cards save no rules and saved allow rules do not apply to it", async () => {
  const {host, ctx, thread} = await profileHost('operator-rules');

  try {
    host.handlers.updateSettings({
      profiles: [
        {id: 'desk', name: 'Desk', mode: 'operator'},
        {id: 'it', name: 'IT operations'},
      ],
      activeProfileId: 'desk',
    });

    const operatorThread = (
      ctx.threads as unknown as {
        deps: {operatorThread(threadId: string): boolean};
      }
    ).deps.operatorThread;

    assert.equal(operatorThread(thread.id), true);
    host.handlers.updateSettings({activeProfileId: 'it'});
    assert.equal(operatorThread(thread.id), false);
  } finally {
    await host.dispose();
  }
});

test("a new chat under a profile starts on the profile's default model, and a pick on the blank page is used once", async t => {
  const {host, ctx, project} = await profileHost('default-model');

  try {
    const first = ctx.settings.models[0]!.id;
    const credentialId = ctx.settings.models[0]!.credentialId!;
    const [second] = ctx.settings.addModels(
      [
        {
          kind: 'custom',
          name: 'Second',
          modelId: 'second-model',
          credentialId,
          contextWindow: 8000,
          reasoning: [],
        },
      ],
      {},
    );

    assert.ok(second);
    host.handlers.updateSettings({
      profiles: [
        {
          id: 'desk',
          name: 'Desk',
          models: [{modelId: first}, {modelId: second}],
          defaultModel: second,
        },
      ],
      activeProfileId: 'desk',
    });

    // The app last started threads on the other model.
    ctx.settings.update({defaultModelId: first});

    const held = () => {
      const model = ctx.heldModel(null, project.id);

      return model && model !== 'app-default' ? model.modelId : model;
    };

    assert.equal(held(), second);

    t.mock.method(ctx, 'runtime', () => ({}));
    t.mock.method(ctx, 'startTurn', async () => {});
    host.handlers.newThread(project.id);
    await host.handlers.sendMessage({text: 'First chat', attachments: []});
    const made = ctx.store.thread(ctx.store.activeThreadId);
    assert.equal(made?.title, 'First chat');
    assert.equal(made?.modelId, second);

    // Picked on the blank page: the next chat starts on it, and the one after on the default again.
    host.handlers.newThread(project.id);
    ctx.settingsHost.handle({type: 'settings.selectModel', modelId: first});
    assert.equal(held(), first);
    await host.handlers.sendMessage({text: 'Second chat', attachments: []});
    assert.equal(ctx.store.thread(ctx.store.activeThreadId)?.modelId, first);
    host.handlers.newThread(project.id);
    assert.equal(held(), second);

    // An existing chat keeps its own model.
    const stored = ctx.heldModel(made!.id, project.id);
    assert.equal(stored && stored !== 'app-default' && stored.modelId, second);
  } finally {
    await host.dispose();
  }
});
