import assert from 'node:assert/strict';
import {test} from 'node:test';

import {BotInput} from '../src/host-api/bots.ts';
import {SettingsUpdate} from '../src/host-api/inputs.ts';
import {invokes} from '../src/host-api/ipc.ts';
import {
  AdapterId,
  APP_TOOLS,
  AppProposal,
  ClientMsg,
  clipDisplayText,
  CoreEvent,
  DEFAULT_BOT_TEAM_MAX_DEPTH,
  describeProposal,
  displayText,
  FeatureFlagId,
  ManagedProfiles,
  MAX_BOT_TEAM_MAX_DEPTH,
  McpCatalog,
  McpCatalogEntry,
  mcpCatalogInfo,
  McpInfisicalConnection,
  McpInfisicalRequest,
  McpInfisicalStatus,
  McpProposalRequest,
  McpRequest,
  mcpSecretRefs,
  MemoryScope,
  memoryScopeKey,
  MIN_BOT_TEAM_MAX_DEPTH,
  PendingAction,
  Profile,
  profileMemoryScopes,
  toolCallSubject,
} from '../src/index.ts';

test('thread project IPC keeps the fourth argument for the parent and the fifth for the group', () => {
  const draft = invokes.newThread.args;
  assert.equal(draft.parse(['p', null, 'local', 'parent'])[3], 'parent');
  // JSON transport encodes omitted intermediate arguments as null.
  assert.equal(draft.parse(['p', null, null, null, 'g'])[4], 'g');
  assert.equal(draft.safeParse(['p', null, null, null, '']).success, false);
  const move = invokes.moveThreadToGroup.args;
  assert.equal(move.safeParse(['p', 'default', 'thread']).success, true);
  assert.equal(move.safeParse(['p', 'bad id', 'thread']).success, false);
});

test('pinThread takes a thread id and an explicit boolean', () => {
  const pin = invokes.pinThread.args;
  assert.deepEqual(pin.parse(['t', true]), ['t', true]);
  assert.equal(pin.safeParse(['t']).success, false);
  assert.equal(pin.safeParse(['t', 1]).success, false);
});

test('workspace group IPC trims names, normalizes issue keys and rejects malformed groups', () => {
  const schema = invokes.saveWorkspaceGroup.args;
  const group = {
    id: 'default',
    name: ' Home ',
    description: '',
    notes: '',
    worktreeIds: [],
    issueIds: ['cet-123'],
    taskIds: ['github:123'],
    linearProjectIds: ['P-ENG-1'],
  };

  assert.deepEqual(schema.parse(['project', group])[1], {
    ...group,
    name: 'Home',
    issueIds: ['CET-123'],
  });

  for (const patch of [
    {name: ' '},
    {id: ''},
    {issueIds: ['bad']},
    {taskIds: [' ']},
    {worktreeIds: ['']},
    {linearProjectIds: [' ']},
  ]) {
    assert.equal(
      schema.safeParse(['project', {...group, ...patch}]).success,
      false,
    );
  }

  assert.deepEqual(
    invokes.groupLinearIssues.args.parse(['project', {query: ' '}]),
    ['project', {query: ''}],
  );
});

test('project task starts accept direct threads or a valid new branch', () => {
  const schema = invokes.startProjectTask.args;

  for (const task of ['local:123', {issueId: 'ENG-123'}]) {
    const direct = ['p', 'g', task, null, 'Task'];
    assert.deepEqual(schema.parse(direct), direct);
  }

  const args = ['p', 'default', 'local:123', 'feat/task', 'Task'];
  assert.deepEqual(schema.parse(args), args);
  assert.equal(
    schema.safeParse(['p', 'g', '', 'branch', 'Task']).success,
    false,
  );

  assert.equal(
    schema.safeParse(['p', 'g', 't', '-bad', 'Task']).success,
    false,
  );
});

test('client messages round-trip and reject empty text', () => {
  const message = ClientMsg.parse({type: 'session.message', text: 'hello'});
  assert.deepEqual(
    ClientMsg.parse(JSON.parse(JSON.stringify(message))),
    message,
  );

  const approval = ClientMsg.parse({
    type: 'approval.respond',
    requestId: 'req-1',
    decision: 'approve',
    note: 'looks fine',
  });

  assert.equal(approval.type, 'approval.respond');
  assert.deepEqual(ClientMsg.parse({type: 'session.cancel'}), {
    type: 'session.cancel',
  });

  assert.equal(
    ClientMsg.safeParse({type: 'session.message', text: ''}).success,
    false,
  );

  assert.equal(ClientMsg.safeParse({type: 'unknown'}).success, false);
});

test("a message may be only attachments, whose ids can't name another path", () => {
  const file = {id: '3f2a.png', name: 'a.png', mediaType: 'image/png', size: 3};
  assert.ok(
    ClientMsg.safeParse({
      type: 'session.message',
      text: '',
      attachments: [file],
    }).success,
  );

  assert.equal(
    ClientMsg.safeParse({type: 'session.message', text: ' ', attachments: []})
      .success,
    false,
  );

  for (const id of ['../x', 'a/b', '', 'x.toolongextension']) {
    const msg = {
      type: 'session.message',
      text: 'hi',
      attachments: [{...file, id}],
    };

    assert.equal(ClientMsg.safeParse(msg).success, false, id);
  }
});

test('core events round-trip with their session stamp', () => {
  const event = CoreEvent.parse({
    sessionId: 's1',
    seq: 2,
    type: 'tool.finished',
    callId: 'call-1',
    ok: true,
    summary: 'Wrote hello.txt',
    output: 'Wrote hello.txt.',
  });

  assert.deepEqual(CoreEvent.parse(JSON.parse(JSON.stringify(event))), event);
  assert.equal(
    CoreEvent.safeParse({sessionId: 's1', seq: -1, type: 'session.cancel'})
      .success,
    false,
  );

  const started = CoreEvent.parse({
    sessionId: 's1',
    seq: 3,
    type: 'tool.started',
    callId: 'call-2',
    tool: 'run_command',
    at: 1_700_000_000_000,
    input: {command: 'echo hi'},
  });

  assert.deepEqual(
    CoreEvent.parse(JSON.parse(JSON.stringify(started))),
    started,
  );

  assert.equal(
    started.type === 'tool.started' ? started.at : undefined,
    1_700_000_000_000,
  );

  const legacyStarted = CoreEvent.parse({
    sessionId: 's1',
    seq: 4,
    type: 'tool.started',
    callId: 'call-3',
    tool: 'read_file',
  });

  assert.equal(
    legacyStarted.type === 'tool.started' ? legacyStarted.at : 'wrong',
    undefined,
  );
});

test('pending actions keep exec and write apart', () => {
  assert.equal(
    PendingAction.parse({kind: 'exec', command: 'pnpm test'}).kind,
    'exec',
  );

  const write = PendingAction.parse({
    kind: 'write',
    path: 'src/main.ts',
    preview: '+ const x = 1;',
  });

  assert.equal(write.kind, 'write');
  assert.equal(
    PendingAction.safeParse({kind: 'write', path: 'src/main.ts'}).success,
    false,
  );
});

test("app proposals carry a domain's own request, and approvals may carry the user's revision", () => {
  const action = {
    kind: 'app',
    proposal: {
      domain: 'mcp',
      request: {
        type: 'mcp.save',
        name: 'langsmith',
        config: {command: 'uvx'},
      },
      missingSecrets: ['LANGSMITH_API_KEY'],
    },
  };

  assert.deepEqual(PendingAction.parse(action), action);
  assert.equal(
    PendingAction.safeParse({
      kind: 'app',
      proposal: {domain: 'nope', request: {}},
    }).success,
    false,
  );

  const bad = {
    ...action,
    proposal: {...action.proposal, request: {type: 'mcp.save', name: 'x'}},
  };

  assert.equal(PendingAction.safeParse(bad).success, false);

  const answer = {
    type: 'approval.respond',
    requestId: 'r',
    decision: 'approve',
    revised: action,
  };

  assert.deepEqual(ClientMsg.parse(answer), answer);
  assert.equal(
    ClientMsg.safeParse({...answer, revised: {kind: 'app'}}).success,
    false,
  );

  assert.equal(APP_TOOLS.mcp, 'werk_mcp');
});

test('repository MCP trust proposals carry the checkout and exact file hashes', () => {
  const action = {
    kind: 'app',
    proposal: {
      domain: 'mcp',
      request: {
        type: 'mcp.trust',
        workspaceId: 'p1',
        worktreeId: 'w1',
        files: [{file: '/repo/.mcp.json', hash: 'a'.repeat(64)}],
      },
    },
  };

  assert.deepEqual(PendingAction.parse(action), action);
  assert.match(
    describeProposal(AppProposal.parse(action.proposal)),
    /Allow MCP servers from \/repo\/\.mcp\.json/,
  );

  assert.equal(
    PendingAction.safeParse({
      ...action,
      proposal: {
        ...action.proposal,
        request: {
          ...action.proposal.request,
          files: [{file: '/repo/.mcp.json', hash: 'stale'}],
        },
      },
    }).success,
    false,
  );
});

test('settings proposals never carry an API key; clients send keys straight to the host', () => {
  const credential = {name: 'OpenAI', providerId: 'openai'};
  const proposal = {
    domain: 'settings',
    request: {type: 'settings.addCredential', credential},
    subject: 'OpenAI',
  };

  assert.deepEqual(PendingAction.parse({kind: 'app', proposal}), {
    kind: 'app',
    proposal,
  });

  assert.equal(
    describeProposal(AppProposal.parse(proposal)),
    'Save an API key for OpenAI',
  );

  const withKey = {
    ...proposal,
    request: {...proposal.request, credential: {...credential, apiKey: 'sk-x'}},
  };

  assert.equal(
    PendingAction.safeParse({kind: 'app', proposal: withKey}).success,
    false,
  );

  const answer = {
    type: 'approval.respond',
    requestId: 'r',
    decision: 'approve',
  };

  assert.equal(
    ClientMsg.safeParse({...answer, revised: {kind: 'app', proposal: withKey}})
      .success,
    false,
  );

  const replaced = {
    type: 'settings.updateCredential',
    credentialId: 'c1',
    update: {apiKey: 'sk-x'},
  };

  assert.equal(
    PendingAction.safeParse({
      kind: 'app',
      proposal: {domain: 'settings', request: replaced},
    }).success,
    false,
  );

  const select = {
    domain: 'settings',
    request: {type: 'settings.selectModel', modelId: 'a/b', effort: 'max'},
    subject: 'Claude Opus 4.5',
  };

  assert.equal(
    describeProposal(AppProposal.parse(select)),
    'Switch to Claude Opus 4.5 (max effort)',
  );

  assert.equal(APP_TOOLS.settings, 'werk_settings');
});

test('secret references are found in every part of a server config', () => {
  assert.deepEqual(
    mcpSecretRefs({
      command: 'run',
      args: ['--token=${TOKEN}', '${TOKEN}'],
      env: {A: '${A_KEY}', B: 'plain'},
      headers: {Authorization: 'Bearer ${API_KEY}'},
    }),
    ['TOKEN', 'A_KEY', 'API_KEY'],
  );

  assert.deepEqual(mcpSecretRefs({url: 'https://x/${bad-name}'}), []);
});

test('an Infisical connection gets its defaults and its limits', () => {
  const base = {
    siteUrl: ' https://secrets.example.com ',
    clientId: 'client-1',
    clientSecret: 'shh',
    projectId: 'project-1',
    environment: 'prod',
  };

  assert.deepEqual(McpInfisicalConnection.parse(base), {
    ...base,
    siteUrl: 'https://secrets.example.com',
    paths: ['/'],
    recursive: false,
    refreshMinutes: 5,
  });

  // The client secret may be left out to keep the saved one, but never sent empty.
  const {clientSecret: _, ...noSecret} = base;
  assert.equal(McpInfisicalConnection.parse(noSecret).clientSecret, undefined);
  const refused = [
    {...base, clientSecret: ''},
    {...base, siteUrl: ' '},
    {...base, projectId: ''},
    {...base, environment: ''},
    {...base, paths: []},
    {...base, paths: ['']},
    {...base, paths: Array.from({length: 21}, () => '/a')},
    {...base, refreshMinutes: 0},
    {...base, refreshMinutes: 1441},
    {...base, refreshMinutes: 1.5},
    {...base, recursive: 'yes'},
  ];

  for (const input of refused)
    assert.equal(
      McpInfisicalConnection.safeParse(input).success,
      false,
      JSON.stringify(input),
    );

  assert.equal(
    McpInfisicalConnection.parse({...base, refreshMinutes: 1440})
      .refreshMinutes,
    1440,
  );
});

test('Infisical requests are their own call, apart from MCP requests and agent proposals', () => {
  const connection = {
    siteUrl: 'https://secrets.example.com',
    clientId: 'client-1',
    clientSecret: 'shh',
    projectId: 'project-1',
    environment: 'prod',
  };

  const requests = [
    {type: 'mcp.infisical.status'},
    {type: 'mcp.infisical.save', connection},
    {type: 'mcp.infisical.test', connection},
    {type: 'mcp.infisical.refresh'},
    {type: 'mcp.infisical.disconnect'},
  ];

  for (const req of requests) {
    assert.equal(McpInfisicalRequest.safeParse(req).success, true, req.type);
    assert.equal(invokes.mcpInfisical.args.safeParse([req]).success, true);
    // Neither the MCP settings call nor an agent's proposal can carry one.
    assert.equal(McpRequest.safeParse(req).success, false, req.type);
    assert.equal(McpProposalRequest.safeParse(req).success, false, req.type);
  }

  assert.equal(
    McpInfisicalRequest.safeParse({type: 'mcp.infisical.save'}).success,
    false,
  );

  assert.equal(
    McpInfisicalRequest.safeParse({type: 'mcp.infisical.delete'}).success,
    false,
  );

  assert.equal(invokes.mcpInfisical.args.safeParse([]).success, false);
});

test('an Infisical status carries names and counts, and has no field for a secret', () => {
  const status = {
    configured: true,
    connected: true,
    hasClientSecret: true,
    siteUrl: 'https://secrets.example.com',
    clientId: 'client-1',
    projectId: 'project-1',
    environment: 'prod',
    paths: ['/'],
    recursive: false,
    refreshMinutes: 5,
    secretCount: 2,
    lastRefreshAt: 1_700_000_000_000,
    lastError: null,
    conflicts: ['SHARED'],
    skipped: 1,
    sources: {SHARED: 'both', LOCAL: 'local', REMOTE: 'infisical'},
  };

  assert.deepEqual(McpInfisicalStatus.parse(status), status);
  // Unknown fields, such as a client secret, are dropped rather than passed on.
  const parsed = McpInfisicalStatus.parse({...status, clientSecret: 'shh'});
  assert.equal('clientSecret' in parsed, false);
  assert.equal(
    McpInfisicalStatus.safeParse({...status, sources: {A: 'elsewhere'}})
      .success,
    false,
  );

  const empty = McpInfisicalStatus.parse({
    configured: false,
    connected: false,
    hasClientSecret: false,
    paths: ['/'],
    recursive: false,
    refreshMinutes: 5,
    secretCount: 0,
    lastRefreshAt: null,
    lastError: null,
    conflicts: [],
    skipped: 0,
    sources: {},
    test: {ok: false, secretCount: 0, conflicts: [], skipped: 0, error: 'no'},
  });

  assert.equal(empty.test?.error, 'no');
});

test('catalog entries describe exactly the secrets their config needs, and proposals carry them without the config', () => {
  const entry = {
    id: 'github',
    server: 'github',
    name: 'GitHub',
    description: 'Repositories.',
    homepage: 'https://github.com/github/github-mcp-server',
    source: 'curated',
    auth: 'secret',
    secrets: [
      {
        name: 'GH_TOKEN',
        label: 'GitHub token',
        help: 'https://github.com/settings/tokens',
      },
    ],
    config: {
      url: 'https://api.githubcopilot.com/mcp/',
      headers: {Authorization: 'Bearer ${GH_TOKEN}'},
    },
  } as const;

  assert.deepEqual(McpCatalogEntry.parse(entry), entry);
  assert.throws(
    () => McpCatalogEntry.parse({...entry, secrets: []}),
    /exactly the secrets/,
  );

  assert.throws(() => McpCatalogEntry.parse({...entry, server: 'not a name'}));
  assert.throws(() =>
    McpCatalogEntry.parse({
      ...entry,
      secrets: [{...entry.secrets[0], help: 'nope'}],
    }),
  );

  assert.doesNotThrow(() =>
    McpCatalog.parse({entries: [entry], registry: 'searching'}),
  );

  const proposal = {
    domain: 'mcp',
    request: {
      type: 'mcp.save',
      name: 'github',
      config: entry.config,
    },
    missingSecrets: ['GH_TOKEN'],
    catalog: mcpCatalogInfo(McpCatalogEntry.parse(entry)),
  } as const;

  assert.deepEqual(AppProposal.parse(proposal), proposal);
  assert.equal('config' in proposal.catalog, false);
});

test('adapter ids are the five supported families', () => {
  assert.deepEqual(AdapterId.options, [
    'anthropic',
    'openai',
    'google',
    'google-vertex',
    'openai-compatible',
  ]);

  assert.equal(AdapterId.safeParse('google').success, true);
  assert.equal(AdapterId.safeParse('google-vertex').success, true);
  assert.equal(AdapterId.safeParse('bedrock').success, false);
});

test('tool call subjects prefer the argument that identifies the call', () => {
  assert.equal(
    toolCallSubject({command: 'pnpm test', cwd: 'apps'}),
    'pnpm test',
  );

  assert.equal(toolCallSubject({path: 'src/main.ts'}), 'src/main.ts');
  assert.equal(toolCallSubject({pattern: 'Session'}), 'Session');
  assert.equal(toolCallSubject({glob: '**/*.ts'}), '**/*.ts');
  assert.equal(toolCallSubject({path: 12}), undefined);
  assert.equal(toolCallSubject(null), undefined);
  assert.equal(toolCallSubject('pnpm test'), undefined);
});

test('displayText trims overly long labels with an ellipsis instead of rejecting them', () => {
  const label = displayText(10, {min: 1});
  assert.equal(label.parse('short'), 'short');
  assert.equal(label.parse('exactly 10'), 'exactly 10');
  assert.equal(label.parse('longer than ten chars'), 'longer th…');
  assert.equal(label.safeParse('').success, false);

  // Never splits a surrogate pair (emoji = 2 UTF-16 code units).
  const withEmoji = `abcd🚀efgh`;
  const clipped = clipDisplayText(withEmoji, 6);
  assert.equal(clipped, 'abcd…');
});

test('moveBot accepts flat and sibling indices, including explicit root moves', () => {
  const {args} = invokes.moveBot;

  for (const input of [
    ['bot', 0],
    ['bot', 1, null],
    ['bot', 2, 'manager'],
  ]) {
    assert.deepEqual(args.parse(input), input);
  }

  assert.equal(args.safeParse(['bot', -1]).success, false);
  assert.equal(args.safeParse(['bot', 1.5]).success, false);
  assert.equal(args.safeParse(['bot', 0, '']).success, false);
});

test('SettingsUpdate validates botTeamMaxDepth bounds', () => {
  assert.equal(DEFAULT_BOT_TEAM_MAX_DEPTH, 4);
  assert.equal(
    SettingsUpdate.parse({botTeamMaxDepth: MIN_BOT_TEAM_MAX_DEPTH})
      .botTeamMaxDepth,
    MIN_BOT_TEAM_MAX_DEPTH,
  );

  assert.equal(
    SettingsUpdate.parse({botTeamMaxDepth: MAX_BOT_TEAM_MAX_DEPTH})
      .botTeamMaxDepth,
    MAX_BOT_TEAM_MAX_DEPTH,
  );

  assert.throws(() =>
    SettingsUpdate.parse({botTeamMaxDepth: MIN_BOT_TEAM_MAX_DEPTH - 1}),
  );

  assert.throws(() =>
    SettingsUpdate.parse({botTeamMaxDepth: MAX_BOT_TEAM_MAX_DEPTH + 1}),
  );

  assert.throws(() => SettingsUpdate.parse({botTeamMaxDepth: 2.5}));
});

test('BotInput distinguishes omitted parentId from explicit null', () => {
  const base = {
    name: 'Helper',
    job: 'Helps out.',
    mcpServers: [],
    policy: 'ask' as const,
    routines: [],
  };

  assert.equal(BotInput.parse(base).parentId, undefined);
  assert.equal(BotInput.parse({...base, parentId: 'mgr-1'}).parentId, 'mgr-1');
  assert.equal(BotInput.parse({...base, parentId: null}).parentId, null);
  assert.equal(BotInput.safeParse({...base, parentId: ''}).success, false);
});

test('memoryApply defaults omitted confidence to observed on add without affecting update', () => {
  const schema = invokes.memoryApply.args;

  const added = schema.parse([
    {kind: 'user'},
    {kind: 'add', fields: {text: 'Use pnpm'}},
  ]);

  assert.equal(added[1].kind, 'add');

  if (added[1].kind === 'add') {
    assert.equal(added[1].fields.confidence, 'observed');
  }

  const inferred = schema.parse([
    {kind: 'user'},
    {
      kind: 'add',
      fields: {text: 'Prefers short replies', confidence: 'inferred'},
    },
  ]);

  if (inferred[1].kind === 'add') {
    assert.equal(inferred[1].fields.confidence, 'inferred');
  }

  assert.equal(
    schema.safeParse([
      {kind: 'user'},
      {kind: 'add', fields: {text: 'Bad', confidence: 'high'}},
    ]).success,
    false,
  );

  const updated = schema.parse([
    {kind: 'user'},
    {kind: 'update', entryId: 'm_1', fields: {text: 'Updated'}},
  ]);

  assert.equal(updated[1].kind, 'update');

  if (updated[1].kind === 'update') {
    assert.equal(updated[1].fields.confidence, undefined);
  }
});

test('a proposal names the project a new thread or worktree goes to, within the limits of its fields', () => {
  const name = 'P'.repeat(200);
  const thread = AppProposal.parse({
    domain: 'thread',
    threadId: 't1',
    title: 'Fix it',
    prompt: 'Fix.',
    workspaceId: 'p1',
    worktreeId: null,
    placement: 'local',
    places: [],
    newWorktree: {branch: 'fix/x', base: 'main'},
    groupName: name,
  });

  assert.equal(
    describeProposal(thread),
    `Start a new thread in a new worktree on fix/x in the project ${name}: Fix it`,
  );

  // The longest branch with the longest project name: `to` carries only the branch.
  const worktree = AppProposal.parse({
    domain: 'worktree',
    action: 'create',
    branch: 'b'.repeat(180),
    base: 'main',
    from: 'main',
    to: `a new worktree on ${'b'.repeat(180)}`,
    changes: [],
    carry: false,
    groupId: 'g1',
    groupName: name,
  });

  assert.match(describeProposal(worktree), /in the project P+$/);
});

test('AppProposal normalizes legacy pre-rename project proposals and places', () => {
  const legacyWs = AppProposal.parse({
    domain: 'project',
    action: 'move',
    projectId: 'ws-1',
    from: 'Alpha',
    to: 'Beta',
    folders: ['/tmp/beta'],
  });

  assert.equal(legacyWs.domain, 'workspace');
  assert.equal(legacyWs.workspaceId, 'ws-1');
  assert.match(
    describeProposal(legacyWs),
    /Move this thread to the Beta workspace/,
  );

  const legacyThread = AppProposal.parse({
    domain: 'thread',
    action: 'start',
    threadId: 't-1',
    title: 'Investigate',
    prompt: 'Check logs',
    projectId: 'ws-1',
    worktreeId: null,
    placement: 'local',
    places: [
      {
        projectId: 'ws-1',
        projectName: 'Alpha',
        worktreeId: null,
        placement: 'local',
        name: 'main',
      },
    ],
  });

  assert.equal(legacyThread.domain, 'thread');
  assert.equal(legacyThread.workspaceId, 'ws-1');
  assert.equal(legacyThread.places[0]?.workspaceId, 'ws-1');
  assert.equal(legacyThread.places[0]?.workspaceName, 'Alpha');

  const legacyMoveGroup = AppProposal.parse({
    domain: 'worktree',
    action: 'move_to_project',
    projectId: 'ws-1',
    worktreeId: 'wt-1',
    worktreeName: 'feat-x',
    branches: ['feat-x'],
    fromGroupId: 'default',
    groupId: 'grp-1',
    from: 'No project',
    to: 'v2 Rewrite',
  });

  assert.equal(legacyMoveGroup.domain, 'worktree');

  if (legacyMoveGroup.action === 'move_to_project') {
    assert.equal(legacyMoveGroup.workspaceId, 'ws-1');
  }
});

test('Profile needs a name and keeps its optional scope lists', () => {
  assert.deepEqual(Profile.parse({id: 'p1', name: ' Support '}), {
    id: 'p1',
    name: 'Support',
  });

  const full = {
    id: 'p2',
    name: 'Orders',
    instructions: 'Answer briefly.',
    skills: [],
    mcpServers: ['orders'],
    labels: ['inbox:orders'],
  };

  assert.deepEqual(Profile.parse(full), full);
  assert.equal(Profile.safeParse({id: 'p3', name: ''}).success, false);
  assert.equal(
    Profile.safeParse({id: 'p3', name: 'x'.repeat(61)}).success,
    false,
  );

  assert.equal(
    Profile.safeParse({id: 'p3', name: 'ok', instructions: 'x'.repeat(20_001)})
      .success,
    false,
  );

  assert.equal(
    Profile.safeParse({id: 'p3', name: 'ok', extra: true}).success,
    false,
  );
});

test('Profile takes a bounded tool list per MCP server, and so does a managed file', () => {
  const scoped = {
    id: 'p1',
    name: 'Sales',
    mcpTools: {crm: ['search_records', 'find_records'], files: []},
  };

  assert.deepEqual(Profile.parse(scoped), scoped);
  assert.deepEqual(
    ManagedProfiles.parse({profiles: [scoped], assigned: 'p1'}).profiles[0],
    scoped,
  );

  const names = (n: number) => Array.from({length: n}, (_, i) => `tool_${i}`);
  const servers = (n: number) =>
    Object.fromEntries(names(n).map(name => [name, []]));

  const ok = (mcpTools: unknown) =>
    Profile.safeParse({id: 'p1', name: 'Sales', mcpTools}).success;

  assert.equal(ok({}), true);
  assert.equal(ok({crm: names(500)}), true);
  assert.equal(ok({crm: names(501)}), false);
  assert.equal(ok(servers(200)), true);
  assert.equal(ok(servers(201)), false);
  assert.equal(ok({crm: ['']}), false);
  assert.equal(ok({crm: ['x'.repeat(201)]}), false);
  assert.equal(ok({['x'.repeat(201)]: []}), false);
  assert.equal(ok({crm: 'search_records'}), false);
  assert.equal(ok(['crm']), false);
});

test('SettingsUpdate takes profiles and a nullable active profile id', () => {
  assert.deepEqual(SettingsUpdate.parse({}), {});
  assert.equal(
    SettingsUpdate.parse({activeProfileId: null}).activeProfileId,
    null,
  );

  assert.equal(
    SettingsUpdate.parse({profiles: [{id: 'p1', name: 'Support'}]}).profiles
      ?.length,
    1,
  );

  assert.throws(() => SettingsUpdate.parse({activeProfileId: ''}));
  assert.throws(() => SettingsUpdate.parse({activeProfileId: 7}));
  assert.throws(() => SettingsUpdate.parse({profiles: [{id: 'p1'}]}));
  assert.equal(FeatureFlagId.safeParse('profiles').success, true);
});

test('Profile takes a project and a mode, and refuses a half project or an unknown mode', () => {
  const orders = {
    id: 'p1',
    name: 'Orders',
    project: {id: 'proj-1', name: 'Orders'},
    mode: 'operator',
  };

  assert.deepEqual(Profile.parse(orders), orders);
  assert.equal(Profile.parse({id: 'p2', name: 'Open'}).mode, undefined);
  assert.equal(
    Profile.parse({id: 'p2', name: 'Open', mode: 'builder'}).mode,
    'builder',
  );

  for (const bad of [
    {mode: 'admin'},
    {project: {id: 'proj-1'}},
    {project: {id: '', name: 'Orders'}},
    {project: {id: 'proj-1', name: 'Orders', role: 'owner'}},
    {project: 'proj-1'},
  ])
    assert.equal(
      Profile.safeParse({id: 'p3', name: 'Bad', ...bad}).success,
      false,
      JSON.stringify(bad),
    );
});

test('ManagedProfiles needs at least one profile and an assigned id that names one', () => {
  const profiles = [
    {id: 'orders', name: 'Orders', mode: 'operator'},
    {id: 'it', name: 'IT operations'},
  ];

  assert.deepEqual(ManagedProfiles.parse({profiles, assigned: 'it'}), {
    profiles,
    assigned: 'it',
  });

  assert.equal(
    ManagedProfiles.parse({profiles, assigned: 'orders', switcher: true})
      .switcher,
    true,
  );

  for (const bad of [
    {profiles, assigned: 'nope'},
    {profiles},
    {profiles: [], assigned: 'orders'},
    {profiles: [{id: 'orders'}], assigned: 'orders'},
    {profiles, assigned: 'orders', switcher: 'yes'},
    {assigned: 'orders'},
  ])
    assert.equal(
      ManagedProfiles.safeParse(bad).success,
      false,
      JSON.stringify(bad),
    );
});

test('Profile takes a list of models, and a default only when it is one of them', () => {
  const held = {
    id: 'p1',
    name: 'Support',
    models: [
      {modelId: 'provider/small', effort: 'low', contextLimit: 50_000},
      {modelId: 'provider/large', fast: true},
    ],
    defaultModel: 'provider/large',
  };

  assert.deepEqual(Profile.parse(held), held);
  assert.equal(Profile.parse({id: 'p2', name: 'Open'}).models, undefined);

  for (const bad of [
    {models: held.models, defaultModel: 'provider/other'},
    {defaultModel: 'provider/large'},
    {models: []},
    {models: [{effort: 'low'}]},
    {models: 'provider/large'},
  ])
    assert.equal(
      Profile.safeParse({id: 'p3', name: 'Bad', ...bad}).success,
      false,
      JSON.stringify(bad),
    );
});

test('Profile takes a memory for an operator role, and refuses unknown keys and bad shared names', () => {
  const desk = {
    id: 'desk',
    name: 'Desk',
    mode: 'operator' as const,
    memory: {own: true, shared: ['house-rules']},
  };

  assert.deepEqual(Profile.parse(desk), desk);
  assert.deepEqual(
    Profile.parse({id: 'p2', name: 'Plain', memory: {own: false}}).memory,
    {own: false},
  );

  assert.equal(Profile.parse({id: 'p2', name: 'Open'}).memory, undefined);
  assert.equal(
    ManagedProfiles.safeParse({profiles: [desk], assigned: 'desk'}).success,
    true,
  );

  for (const memory of [
    {},
    {own: 'yes'},
    {own: true, write: ['house-rules']},
    {own: true, shared: 'house-rules'},
    {own: true, shared: ['House Rules']},
    {own: true, shared: ['']},
    // The start of a role's own memory is not a shared name.
    {own: true, shared: ['role-desk']},
    {own: true, shared: Array.from({length: 10}, (_, i) => `team-${i}`)},
    true,
  ])
    assert.equal(
      Profile.safeParse({id: 'p3', name: 'Bad', memory}).success,
      false,
      JSON.stringify(memory),
    );
});

test("an operator role's memory is a scope of its own, keyed on the profile, with the shared ones beside it", () => {
  const scopes = profileMemoryScopes({
    id: 'desk',
    mode: 'operator',
    memory: {own: true, shared: ['house-rules', 'house-rules', 'prices']},
  });

  assert.deepEqual(scopes, {
    own: {kind: 'team', teamId: 'role-desk'},
    shared: [
      {kind: 'team', teamId: 'house-rules'},
      {kind: 'team', teamId: 'prices'},
    ],
  });

  for (const scope of [scopes!.own, ...scopes!.shared])
    assert.equal(MemoryScope.safeParse(scope).success, true);

  // Two roles never share a scope, and none is the install-wide one.
  const other = profileMemoryScopes({
    id: 'back-office',
    mode: 'operator',
    memory: {own: true},
  });

  assert.notEqual(memoryScopeKey(other!.own), memoryScopeKey(scopes!.own));
  assert.notEqual(memoryScopeKey(scopes!.own), memoryScopeKey({kind: 'user'}));
  assert.deepEqual(other!.shared, []);

  // A form-made profile's id names a scope too.
  assert.ok(
    profileMemoryScopes({
      id: '3f2b8c1e-5d4a-4e6f-9a7b-0c1d2e3f4a5b',
      mode: 'operator',
      memory: {own: true},
    }),
  );

  const none = [
    null,
    undefined,
    {id: 'desk', mode: 'operator' as const},
    {id: 'desk', mode: 'operator' as const, memory: {own: false}},
    {
      id: 'desk',
      mode: 'operator' as const,
      memory: {own: false, shared: ['prices']},
    },
    // A builder keeps the app's memory, not a role's.
    {id: 'desk', memory: {own: true}},
    {id: 'desk', mode: 'builder' as const, memory: {own: true}},
    // An id that cannot name a scope.
    {id: 'Front Desk', mode: 'operator' as const, memory: {own: true}},
    {id: 'x'.repeat(71), mode: 'operator' as const, memory: {own: true}},
  ];

  for (const profile of none)
    assert.equal(
      profileMemoryScopes(profile),
      undefined,
      JSON.stringify(profile),
    );
});

test('Profile links take web addresses and absolute folders, with unique ids', () => {
  const links = [
    {id: 'files', label: 'Files', icon: 'folder', target: '\\\\server\\share'},
    {id: 'crm', label: 'CRM', target: 'https://crm.example.test'},
    {id: 'docs', label: 'Docs', target: 'C:\\Docs'},
  ];

  assert.deepEqual(Profile.parse({id: 'p1', name: 'Desk', links}).links, links);
  for (const target of [
    'crm.example.test',
    'javascript:alert(1)',
    'file:///c:/x',
    'relative\\path',
  ])
    assert.equal(
      Profile.safeParse({
        id: 'p1',
        name: 'Desk',
        links: [{id: 'a', label: 'A', target}],
      }).success,
      false,
      target,
    );
  assert.equal(
    Profile.safeParse({id: 'p1', name: 'Desk', links: [links[0], links[0]]})
      .success,
    false,
  );
});
