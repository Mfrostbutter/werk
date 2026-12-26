import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, test} from 'node:test';

import {
  catalogTools,
  ok,
  type Tool,
  toolFromDef,
  type ToolNamespace,
  type ToolProvider,
} from '@n8n-werk/core';
import {LocalSandbox} from '@n8n-werk/sandbox';
import {z} from 'zod';

import {
  profileAllowsTool,
  profilePermissions,
  profileScopedTools,
  TOOL_NOT_ALLOWED_ERROR,
} from '../src/profile-tools.ts';

const root = mkdtempSync(join(tmpdir(), 'loop-profile-tools-'));

after(() => rmSync(root, {recursive: true, force: true}));

const ran: string[] = [];

function serverTools(...names: string[]): Record<string, Tool> {
  return Object.fromEntries(
    names.map(name => [
      name,
      toolFromDef({
        description: `Does ${name}.`,
        schema: z.object({}),
        run: async () => {
          ran.push(name);

          return ok(`ran ${name}`, name);
        },
      }),
    ]),
  );
}

const crm = (): ToolNamespace => ({
  name: 'crm',
  summary: 'MCP server',
  instructions: 'Use with care.',
  tools: serverTools(
    'search_records',
    'find_records',
    'delete_record',
    'execute_tool',
  ),
  displayName: tool => `mcp__crm__${tool}`,
});

const files = (): ToolNamespace => ({
  name: 'files',
  tools: serverTools('read_file_share', 'write_file_share'),
});

const profile = {mcpTools: {crm: ['search_records', 'find_records']}};

function runner(provider: ToolProvider) {
  const tools = catalogTools(provider.deferred ?? [], provider.liveDeferred);
  const ctx = {
    sandbox: new LocalSandbox({root, isolation: 'none'}),
    signal: new AbortController().signal,
    onOutput: () => {},
    callId: 't1',
  };

  return {
    find: (input: Record<string, unknown>) => tools.find_tools!.run(input, ctx),
    call: (input: Record<string, unknown>) => tools.call_tool!.run(input, ctx),
  };
}

test('a profile allows every tool of a server it lists none for, only the listed ones otherwise', () => {
  assert.equal(profileAllowsTool(profile, 'crm', 'search_records'), true);
  assert.equal(profileAllowsTool(profile, 'crm', 'delete_record'), false);
  assert.equal(profileAllowsTool(profile, 'files', 'write_file_share'), true);
  // An empty list allows none.
  assert.equal(profileAllowsTool({mcpTools: {crm: []}}, 'crm', 'x'), false);
  // No lists, or no profile, restricts nothing.
  assert.equal(profileAllowsTool({}, 'crm', 'delete_record'), true);
  assert.equal(profileAllowsTool(null, 'crm', 'delete_record'), true);
  assert.equal(profileAllowsTool(undefined, 'crm', 'delete_record'), true);
  // A server named like an object's own members has no list.
  assert.equal(profileAllowsTool(profile, 'toString', 'x'), true);
});

test('without tool lists the provider is passed through as it is', () => {
  const provider: ToolProvider = {tools: {}, deferred: [crm()]};
  assert.equal(profileScopedTools(provider, null), provider);
  assert.equal(profileScopedTools(provider, {}), provider);
});

test('a scoped server lists only its allowed tools; other servers keep theirs', () => {
  const inner = crm();
  const other = files();
  const scoped = profileScopedTools(
    {tools: {}, deferred: [inner, other], liveDeferred: () => [inner, other]},
    profile,
  );

  const [ns, untouched] = scoped.deferred!;
  assert.deepEqual(Object.keys(ns!.tools), ['search_records', 'find_records']);
  assert.equal(ns!.name, 'crm');
  assert.equal(ns!.summary, 'MCP server');
  assert.equal(ns!.instructions, 'Use with care.');
  assert.equal(ns!.displayName?.('find_records'), 'mcp__crm__find_records');
  assert.equal(untouched, other);
  // The live lookup hands out the same scoped namespaces.
  assert.deepEqual(scoped.liveDeferred!(), [ns, other]);

  // Tools the server lists later are filtered too.
  inner.tools = serverTools('find_records', 'purge_records');
  assert.deepEqual(Object.keys(ns!.tools), ['find_records']);

  const none = profileScopedTools(
    {tools: {}, deferred: [crm()]},
    {mcpTools: {crm: []}},
  );

  assert.deepEqual(Object.keys(none.deferred![0]!.tools), []);
});

test('find_tools leaves filtered tools out and call_tool refuses them', async () => {
  ran.length = 0;
  const {find, call} = runner(
    profileScopedTools({tools: {}, deferred: [crm(), files()]}, profile),
  );

  const listed = await find({namespace: 'crm'});
  assert.match(listed.output, /search_records/);
  assert.match(listed.output, /find_records/);
  assert.doesNotMatch(listed.output, /delete_record|execute_tool/);

  const searched = await find({query: 'delete record'});
  assert.doesNotMatch(searched.output, /delete_record/);

  const byPattern = await find({pattern: 'delete|execute'});
  assert.doesNotMatch(byPattern.output, /delete_record|execute_tool/);

  const named = await find({namespace: 'crm', tools: ['delete_record']});
  assert.equal(named.ok, false);
  assert.equal(named.output, `Error: ${TOOL_NOT_ALLOWED_ERROR}`);

  const allowed = await call({namespace: 'crm', tool: 'search_records'});
  assert.equal(allowed.ok, true);
  assert.deepEqual(ran, ['search_records']);

  // By its own name, as transcripts write it, and in another case.
  for (const tool of [
    'delete_record',
    'mcp__crm__delete_record',
    'Delete-Record',
  ]) {
    const refused = await call({namespace: 'crm', tool});
    assert.equal(refused.ok, false, tool);
    assert.equal(refused.output, `Error: ${TOOL_NOT_ALLOWED_ERROR}`, tool);
  }

  assert.deepEqual(ran, ['search_records']);

  // A name the server never had is unknown, not refused.
  const unknown = await call({namespace: 'crm', tool: 'nope'});
  assert.equal(unknown.ok, false);
  assert.doesNotMatch(unknown.output, /does not allow/);

  // A server without a list is untouched.
  const write = await call({namespace: 'files', tool: 'write_file_share'});
  assert.equal(write.ok, true);
  assert.deepEqual(ran, ['search_records', 'write_file_share']);
});

test('a profile vouches for tools as lookups: they are approved as read-only, others are not', async () => {
  const gated = (name: string): Tool => ({
    ...toolFromDef({
      description: `Does ${name}.`,
      schema: z.object({}),
      run: async () => ok(`ran ${name}`, name),
    }),
    policy: {
      readOnly: false,
      approval: async (_input, {policy}) => ({
        decision: policy === 'auto' ? 'allow' : 'ask',
        readOnly: false,
        action: {kind: 'mcp', server: 'desk', tool: name, input: {}},
      }),
    },
  });

  const desk: ToolNamespace = {
    name: 'desk',
    summary: 'MCP server',
    tools: {find_orders: gated('find_orders'), save_file: gated('save_file')},
  };

  const scoped = profileScopedTools(
    {tools: {}, deferred: [desk]},
    {mcpReadOnlyTools: {desk: ['find_orders']}},
  );

  const tools = scoped.deferred![0]!.tools;
  const ctx = {policy: 'ask'} as never;

  const read = await tools.find_orders!.policy!.approval!({}, ctx);
  assert.equal(tools.find_orders!.policy!.readOnly, true);
  assert.equal(read!.decision, 'allow');
  assert.equal(read!.readOnly, true);

  const write = await tools.save_file!.policy!.approval!({}, ctx);
  assert.equal(write!.decision, 'ask');
  assert.equal(tools.save_file!.policy!.readOnly, false);
});

test("an operator chat gets no saved allow rules and saves none; deny rules stay, and a builder's rules are untouched", () => {
  const allow = {
    decision: 'allow' as const,
    match: {kind: 'mcp' as const, server: 'orders', tool: 'save_file'},
  };

  const deny = {
    decision: 'deny' as const,
    match: {kind: 'mcp' as const, server: 'orders', tool: 'drop_all'},
  };

  const remembered: unknown[] = [];
  const saved = {
    rules: () => [allow, deny],
    remember: (rules: unknown[]) => {
      remembered.push(...rules);
    },
  };

  const builder = profilePermissions(saved, () => false);
  assert.deepEqual(builder.rules(), [allow, deny]);
  builder.remember?.([allow]);
  assert.deepEqual(remembered, [allow]);

  // No `remember` means the card is given no rules to offer, so it shows no "Always allow".
  const operator = profilePermissions(saved, () => true);
  assert.deepEqual(operator.rules(), [deny]);
  assert.equal(operator.remember, undefined);

  // A role switched to after the session was made: the rules follow at once, and nothing more is saved.
  let isOperator = false;
  const switched = profilePermissions(saved, () => isOperator);
  isOperator = true;
  assert.deepEqual(switched.rules(), [deny]);
  switched.remember?.([allow]);
  assert.deepEqual(remembered, [allow]);
});
